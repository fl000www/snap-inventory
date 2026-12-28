"use client";

import { useSyncExternalStore } from "react";
import { getDb, hasJobPhotoStores } from "../db";
import { ensureJob, getState as getInventoryState, onLocalDataDeleted } from "../store";
import { PHOTO_STAGES, type JobPhoto, type JobPhotoUpload, type JobPhotoVariant, type MarkupShape, type PhotoStage } from "../types";
import { uid } from "../utils";
import { formatStamp, processJobPhoto, renderAnnotated } from "./image";

export interface ServerStatus {
  storage: "blob" | "disk" | "none";
  tokenRequired: boolean;
  authorized: boolean;
}

export interface JobPhotosState {
  ready: boolean;
  /** False when the browser couldn't upgrade IndexedDB to v4. */
  supported: boolean;
  photos: JobPhoto[];
  /** Variants of each photo still waiting on the phone for upload. */
  queued: Record<string, JobPhotoVariant[]>;
  uploading: boolean;
  server: ServerStatus | null;
  /** Last upload problem that blocks the whole queue (no storage, wrong crew code). */
  blocked: string | null;
  stage: PhotoStage;
  watermark: boolean;
}

const initial: JobPhotosState = {
  ready: false,
  supported: true,
  photos: [],
  queued: {},
  uploading: false,
  server: null,
  blocked: null,
  stage: "before",
  watermark: true,
};

let state = initial;
const listeners = new Set<() => void>();

function setState(patch: Partial<JobPhotosState> | ((s: JobPhotosState) => Partial<JobPhotosState>)) {
  state = { ...state, ...(typeof patch === "function" ? patch(state) : patch) };
  listeners.forEach((l) => l());
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function useJobPhotos<T>(selector: (s: JobPhotosState) => T): T {
  return useSyncExternalStore(subscribe, () => selector(state), () => selector(initial));
}

export const getJobPhotosState = () => state;

/* ---------------- Sticky settings ---------------- */

const STAGE_KEY = "ri.jp.stage";
const WATERMARK_KEY = "ri.jp.watermark";
const TOKEN_KEY = "ri.jp.token";

export function setStage(stage: PhotoStage) {
  localStorage.setItem(STAGE_KEY, stage);
  setState({ stage });
}

export function setWatermark(on: boolean) {
  localStorage.setItem(WATERMARK_KEY, on ? "1" : "0");
  setState({ watermark: on });
}

export function loadCrewToken() {
  return typeof window === "undefined" ? "" : (localStorage.getItem(TOKEN_KEY) ?? "");
}

export async function saveCrewToken(token: string) {
  localStorage.setItem(TOKEN_KEY, token.trim());
  setState({ blocked: null });
  await refreshServerStatus();
  pump();
}

function authHeaders(): Record<string, string> {
  const token = loadCrewToken();
  return token ? { "x-job-photos-token": token } : {};
}

export async function refreshServerStatus() {
  try {
    const res = await fetch("/api/job-photos", { headers: authHeaders(), cache: "no-store" });
    if (res.ok) setState({ server: (await res.json()) as ServerStatus });
  } catch {}
}

/* ---------------- Init ---------------- */

let initStarted = false;

export async function initJobPhotos() {
  if (initStarted) return;
  initStarted = true;
  const savedStage = localStorage.getItem(STAGE_KEY) as PhotoStage | null;
  setState({
    stage: savedStage && PHOTO_STAGES.includes(savedStage) ? savedStage : "before",
    watermark: localStorage.getItem(WATERMARK_KEY) !== "0",
  });
  if (!(await hasJobPhotoStores())) {
    setState({ ready: true, supported: false });
    return;
  }
  const db = await getDb();
  const [photos, uploads] = await Promise.all([db.getAll("jobPhotos"), db.getAll("jobPhotoUploads")]);
  const queued: Record<string, JobPhotoVariant[]> = {};
  for (const u of uploads) (queued[u.photoId] ??= []).push(u.variant);
  setState({ ready: true, photos: photos.sort((a, b) => a.takenAt - b.takenAt), queued });

  onLocalDataDeleted(async (jobId) => {
    if (jobId === null) {
      setState({ photos: [], queued: {} });
      return;
    }
    const gone = state.photos.filter((p) => p.jobId === jobId).map((p) => p.id);
    const tx = (await getDb()).transaction(["jobPhotos", "jobPhotoUploads"], "readwrite");
    for (const id of gone) {
      await tx.objectStore("jobPhotos").delete(id);
      for (const key of await tx.objectStore("jobPhotoUploads").index("photoId").getAllKeys(id)) {
        await tx.objectStore("jobPhotoUploads").delete(key);
      }
    }
    await tx.done;
    setState((s) => {
      const queuedNext = { ...s.queued };
      for (const id of gone) delete queuedNext[id];
      return { photos: s.photos.filter((p) => p.jobId !== jobId), queued: queuedNext };
    });
  });

  window.addEventListener("online", () => pump());
  document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && pump());
  await refreshServerStatus();
  pump();
}

/* ---------------- Capture & edits ---------------- */

const uploadKey = (photoId: string, variant: JobPhotoVariant) => `${photoId}:${variant}`;

async function writePhoto(photo: JobPhoto) {
  await (await getDb()).put("jobPhotos", photo);
  setState((s) => ({
    photos: s.photos.some((p) => p.id === photo.id) ? s.photos.map((p) => (p.id === photo.id ? photo : p)) : [...s.photos, photo],
  }));
}

async function queueUpload(photo: JobPhoto, variant: JobPhotoVariant, blob: Blob) {
  const upload: JobPhotoUpload = { key: uploadKey(photo.id, variant), photoId: photo.id, variant, blob, createdAt: Date.now() };
  const tx = (await getDb()).transaction(["jobPhotos", "jobPhotoUploads"], "readwrite");
  await tx.objectStore("jobPhotos").put(photo);
  await tx.objectStore("jobPhotoUploads").put(upload);
  await tx.done;
  setState((s) => ({
    photos: s.photos.some((p) => p.id === photo.id) ? s.photos.map((p) => (p.id === photo.id ? photo : p)) : [...s.photos, photo],
    queued: { ...s.queued, [photo.id]: [...new Set([...(s.queued[photo.id] ?? []), variant])] },
  }));
}

/** Take one job photo: compress (and stamp) on the phone, keep it in the upload queue, start uploading. */
export async function captureJobPhoto(source: Blob | HTMLCanvasElement) {
  const job = await ensureJob();
  const inv = getInventoryState();
  const takenAt = Date.now();
  const watermark = state.watermark;
  const processed = await processJobPhoto(source, {
    watermark: watermark ? [formatStamp(takenAt), job.address || job.name] : null,
  });
  const photo: JobPhoto = {
    id: uid(),
    jobId: job.id,
    roomId: inv.rooms.some((r) => r.id === inv.currentRoomId && r.jobId === job.id) ? inv.currentRoomId : null,
    stage: state.stage,
    takenAt,
    note: "",
    width: processed.width,
    height: processed.height,
    thumb: processed.thumb,
    watermark,
    uploaded: false,
    rev: 1,
  };
  await queueUpload(photo, "original", processed.blob);
  pump();
  return photo;
}

export async function updateJobPhoto(id: string, patch: Partial<Pick<JobPhoto, "note" | "stage" | "roomId">>) {
  const photo = state.photos.find((p) => p.id === id);
  if (!photo) return;
  const changed = (Object.keys(patch) as (keyof typeof patch)[]).some((k) => patch[k] !== photo[k]);
  if (!changed) return;
  await writePhoto({ ...photo, ...patch, rev: (photo.rev ?? 0) + 1, metaDirty: photo.uploaded || undefined });
  pump();
}

/** The full-size photo: the copy still on the phone if it hasn't uploaded yet, otherwise from the server. */
export async function getJobPhotoBlob(id: string, variant?: JobPhotoVariant): Promise<Blob | null> {
  const db = await getDb();
  const order: JobPhotoVariant[] = variant ? [variant] : ["annotated", "original"];
  for (const v of order) {
    const local = await db.get("jobPhotoUploads", uploadKey(id, v));
    if (local) return local.blob;
  }
  const photo = state.photos.find((p) => p.id === id);
  if (!photo?.uploaded) return null;
  const res = await fetch(`/api/job-photos/${id}${variant === "original" ? "?variant=original" : ""}`, {
    headers: authHeaders(),
    cache: "no-store",
  });
  return res.ok ? await res.blob() : null;
}

/** Save freehand/arrow/circle markup. An empty list removes the marked-up copy. */
export async function saveMarkup(id: string, shapes: MarkupShape[]) {
  const photo = state.photos.find((p) => p.id === id);
  if (!photo) return;
  const db = await getDb();
  const rev = (photo.rev ?? 0) + 1;
  if (!shapes.length) {
    await db.delete("jobPhotoUploads", uploadKey(id, "annotated"));
    setState((s) => ({ queued: { ...s.queued, [id]: (s.queued[id] ?? []).filter((v) => v !== "annotated") } }));
    await writePhoto({
      ...photo,
      markup: undefined,
      thumb: photo.originalThumb ?? photo.thumb,
      annotatedUploaded: false,
      metaDirty: photo.annotatedUploaded || photo.metaDirty || undefined,
      rev,
    });
    pump();
    return;
  }
  const original = await getJobPhotoBlob(id, "original");
  if (!original) throw new Error("Connect to the internet to mark up a photo that's already uploaded.");
  const { blob, thumb } = await renderAnnotated(original, shapes);
  await queueUpload(
    { ...photo, markup: shapes, thumb, originalThumb: photo.originalThumb ?? photo.thumb, annotatedUploaded: false, rev },
    "annotated",
    blob,
  );
  pump();
}

export async function deleteJobPhoto(id: string) {
  const photo = state.photos.find((p) => p.id === id);
  if (!photo) return;
  const db = await getDb();
  const tx = db.transaction(["jobPhotos", "jobPhotoUploads"], "readwrite");
  for (const key of await tx.objectStore("jobPhotoUploads").index("photoId").getAllKeys(id)) {
    await tx.objectStore("jobPhotoUploads").delete(key);
  }
  if (photo.uploaded) await tx.objectStore("jobPhotos").put({ ...photo, deleted: true });
  else await tx.objectStore("jobPhotos").delete(id);
  await tx.done;
  setState((s) => {
    const queued = { ...s.queued };
    delete queued[id];
    return {
      queued,
      photos: photo.uploaded ? s.photos.map((p) => (p.id === id ? { ...p, deleted: true } : p)) : s.photos.filter((p) => p.id !== id),
    };
  });
  pump();
}

/* ---------------- Upload queue ---------------- */

/** Photos whose compressed copy is still on the phone waiting for upload. */
export function pendingUploads(s: JobPhotosState, jobId?: string | null) {
  return s.photos.filter((p) => !p.deleted && s.queued[p.id]?.length && (jobId === undefined || p.jobId === jobId)).length;
}

function metaFor(photo: JobPhoto) {
  const inv = getInventoryState();
  const job = inv.jobs.find((j) => j.id === photo.jobId);
  return {
    id: photo.id,
    jobId: photo.jobId,
    jobName: job?.name ?? "",
    jobAddress: job?.address ?? "",
    roomName: inv.rooms.find((r) => r.id === photo.roomId)?.name ?? "",
    stage: photo.stage,
    takenAt: photo.takenAt,
    note: photo.note,
    width: photo.width,
    height: photo.height,
    watermark: photo.watermark,
    annotated: Boolean(photo.markup?.length),
  };
}

class OfflineError extends Error {}
class BlockedError extends Error {}

async function send(url: string, init: RequestInit) {
  let res: Response;
  try {
    res = await fetch(url, { ...init, headers: { ...authHeaders(), ...(init.headers ?? {}) }, cache: "no-store" });
  } catch {
    throw new OfflineError("Offline");
  }
  if (res.status === 401 || res.status === 503) {
    const data = await res.json().catch(() => ({}));
    throw new BlockedError(data.error || `Upload blocked (${res.status})`);
  }
  return res;
}

const RETRY_MS = 15_000;
const failures = new Map<string, number>();
let pumping = false;
let retryTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleRetry(ms = RETRY_MS) {
  if (retryTimer) return;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    pump();
  }, ms);
}

/** Next piece of work: deletions first, then uploads oldest first, then note/stage/room updates. */
async function nextTask() {
  const now = Date.now();
  const ready = (id: string) => (failures.get(id) ?? 0) <= now;
  const deleted = state.photos.find((p) => p.deleted && ready(p.id));
  if (deleted) return { kind: "delete" as const, photo: deleted };
  const uploads = (await (await getDb()).getAll("jobPhotoUploads")).sort((a, b) => a.createdAt - b.createdAt);
  for (const u of uploads) {
    const photo = state.photos.find((p) => p.id === u.photoId);
    if (!photo || photo.deleted || !ready(u.key)) continue;
    if (u.variant === "annotated" && !photo.uploaded) continue;
    return { kind: "upload" as const, photo, upload: u };
  }
  const dirty = state.photos.find((p) => p.metaDirty && p.uploaded && !p.deleted && ready(p.id));
  if (dirty) return { kind: "meta" as const, photo: dirty };
  return null;
}

async function runTask(task: NonNullable<Awaited<ReturnType<typeof nextTask>>>) {
  const db = await getDb();
  const { photo } = task;
  if (task.kind === "delete") {
    const res = await send(`/api/job-photos/${photo.id}`, { method: "DELETE" });
    if (!res.ok && res.status !== 404) throw new Error(`Delete failed (${res.status})`);
    await db.delete("jobPhotos", photo.id);
    setState((s) => ({ photos: s.photos.filter((p) => p.id !== photo.id) }));
    return;
  }
  if (task.kind === "meta") {
    const rev = photo.rev;
    const res = await send(`/api/job-photos/${photo.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(metaFor(photo)),
    });
    if (res.status === 404) {
      await writePhoto({ ...photo, metaDirty: undefined, error: "Not found on the server" });
      return;
    }
    if (!res.ok) throw new Error(`Update failed (${res.status})`);
    const current = state.photos.find((p) => p.id === photo.id);
    if (current && current.rev === rev) await writePhoto({ ...current, metaDirty: undefined, error: undefined });
    return;
  }
  const { upload } = task;
  const rev = photo.rev;
  const form = new FormData();
  form.append("variant", upload.variant);
  form.append("meta", JSON.stringify(metaFor(photo)));
  form.append("file", upload.blob, `${photo.id}-${upload.variant}.jpg`);
  const res = await send("/api/job-photos", { method: "POST", body: form });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `Upload failed (${res.status})`);
  }
  // Server confirmed: drop the phone's copy straight away so storage stays clean.
  const tx = db.transaction(["jobPhotos", "jobPhotoUploads"], "readwrite");
  const stillQueued = await tx.objectStore("jobPhotoUploads").get(upload.key);
  // A newer markup may have replaced this blob while it was uploading; keep that one queued.
  if (stillQueued && stillQueued.createdAt === upload.createdAt) await tx.objectStore("jobPhotoUploads").delete(upload.key);
  const current = (await tx.objectStore("jobPhotos").get(photo.id)) ?? photo;
  const replaced = Boolean(stillQueued && stillQueued.createdAt !== upload.createdAt);
  const next: JobPhoto = {
    ...current,
    uploaded: true,
    uploadedAt: Date.now(),
    annotatedUploaded: upload.variant === "annotated" ? !replaced : current.annotatedUploaded,
    metaDirty: current.rev === rev ? undefined : current.metaDirty || true,
    error: undefined,
  };
  await tx.objectStore("jobPhotos").put(next);
  await tx.done;
  setState((s) => ({
    photos: s.photos.map((p) => (p.id === next.id ? next : p)),
    queued: replaced ? s.queued : { ...s.queued, [photo.id]: (s.queued[photo.id] ?? []).filter((v) => v !== upload.variant) },
  }));
}

export async function pump() {
  if (pumping || typeof window === "undefined" || !state.ready || !state.supported) return;
  if (!navigator.onLine) return;
  pumping = true;
  setState({ uploading: true });
  try {
    for (let task = await nextTask(); task; task = await nextTask()) {
      const key = task.kind === "upload" ? task.upload.key : task.photo.id;
      try {
        await runTask(task);
        failures.delete(key);
        if (state.blocked) setState({ blocked: null });
      } catch (err) {
        if (err instanceof OfflineError) {
          scheduleRetry();
          return;
        }
        if (err instanceof BlockedError) {
          setState({ blocked: err.message });
          scheduleRetry(RETRY_MS * 2);
          return;
        }
        failures.set(key, Date.now() + RETRY_MS);
        const current = state.photos.find((p) => p.id === task.photo.id);
        if (current) await writePhoto({ ...current, error: (err as Error).message });
        scheduleRetry();
      }
    }
  } finally {
    pumping = false;
    setState({ uploading: false });
  }
}
