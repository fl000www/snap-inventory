"use client";

import { useSyncExternalStore } from "react";
import { getDb } from "./db";
import { ANALYSIS_VERSION, loadBackups, loadRebuilds, pumpRebuilds } from "./rebuild";
import { mergeItemsSafe } from "./disposition";
import { prettyDate, todayIso } from "./format";
import { blobToDataUrl, orderImportFiles, processImage } from "./image";
import { loadAiSettings } from "./settings";
import { uid } from "./utils";
import { itemPhotoIds, type Backup, type RebuildJob, type AnalyzeResponse, type Item, type Job, type MergeCandidate, type Photo, type Room } from "./types";

export interface State {
  ready: boolean;
  jobs: Job[];
  rooms: Room[];
  items: Item[];
  thumbs: Record<string, string>;
  currentJobId: string | null;
  currentRoomId: string | null;
  online: boolean;
  /** Photo import in progress (decoding/resizing files). */
  importing: { done: number; total: number } | null;
  /** Item ids of the latest import batch, to show "Analyzing 3 of 12". */
  batch: string[];
  /** Undo snapshots (re-analyze, clear prices), newest first. */
  backups: Backup[];
  /** Re-analyses in progress. */
  rebuilds: RebuildJob[];
}

const initial: State = {
  ready: false,
  jobs: [],
  rooms: [],
  items: [],
  thumbs: {},
  currentJobId: null,
  currentRoomId: null,
  online: true,
  importing: null,
  batch: [],
  backups: [],
  rebuilds: [],
};

let state: State = initial;
const listeners = new Set<() => void>();

export function setState(patch: Partial<State> | ((s: State) => Partial<State>)) {
  state = { ...state, ...(typeof patch === "function" ? patch(state) : patch) };
  listeners.forEach((l) => l());
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function useStore<T>(selector: (s: State) => T): T {
  return useSyncExternalStore(
    subscribe,
    () => selector(state),
    () => selector(initial),
  );
}

export const getState = () => state;

const CURRENT_KEY = "ri.current";

function persistCurrent() {
  localStorage.setItem(
    CURRENT_KEY,
    JSON.stringify({ jobId: state.currentJobId, roomId: state.currentRoomId }),
  );
}

let initStarted = false;

export async function init() {
  if (initStarted) return;
  initStarted = true;
  const db = await getDb();
  const [jobs, rooms, items, photos] = await Promise.all([
    db.getAll("jobs"),
    db.getAll("rooms"),
    db.getAll("items"),
    db.getAll("photos"),
  ]);
  const thumbs: Record<string, string> = {};
  for (const p of photos) thumbs[p.id] = p.thumb;

  // Anything interrupted mid-request (app closed, tab killed) goes back into the queue.
  for (const item of items) {
    if (item.status === "analyzing") {
      item.status = "pending";
      await db.put("items", item);
    }
    // Records from before photoIds existed (or if the DB upgrade could not run): normalize in memory.
    if (!Array.isArray(item.photoIds)) item.photoIds = itemPhotoIds(item);
  }
  // Ask the browser not to evict our data under storage pressure.
  navigator.storage?.persist?.().catch(() => {});

  const [backups, rebuilds] = await Promise.all([loadBackups(), loadRebuilds()]);

  let current: { jobId: string | null; roomId: string | null } = { jobId: null, roomId: null };
  try {
    current = { ...current, ...JSON.parse(localStorage.getItem(CURRENT_KEY) || "{}") };
  } catch {}
  const jobId = jobs.some((j) => j.id === current.jobId) ? current.jobId : null;
  const roomId = rooms.some((r) => r.id === current.roomId && r.jobId === jobId) ? current.roomId : null;

  setState({
    ready: true,
    jobs: jobs.sort((a, b) => b.createdAt - a.createdAt),
    rooms: rooms.sort((a, b) => a.createdAt - b.createdAt),
    items: items.sort((a, b) => a.createdAt - b.createdAt),
    thumbs,
    currentJobId: jobId,
    currentRoomId: roomId,
    online: navigator.onLine,
    backups,
    rebuilds,
  });

  window.addEventListener("online", () => {
    setState({ online: true });
    backoff.clear();
    pump();
    pumpRebuilds();
  });
  window.addEventListener("offline", () => setState({ online: false }));
  pump();
  pumpRebuilds();
}

/* ---------------- Jobs ---------------- */

type DeleteHook = (jobId: string | null) => Promise<void>;
const deleteHooks = new Set<DeleteHook>();

/** Run extra local cleanup when a job (jobId) or all data (null) is deleted. */
export function onLocalDataDeleted(hook: DeleteHook) {
  deleteHooks.add(hook);
  return () => deleteHooks.delete(hook);
}

export async function createJob(input: { name: string; address?: string; date?: string }) {
  const now = Date.now();
  const job: Job = {
    id: uid(),
    name: input.name.trim() || `Job – ${prettyDate(input.date || todayIso())}`,
    address: input.address?.trim() ?? "",
    date: input.date || todayIso(),
    createdAt: now,
    updatedAt: now,
  };
  await (await getDb()).put("jobs", job);
  setState((s) => ({ jobs: [job, ...s.jobs], currentJobId: job.id, currentRoomId: null }));
  persistCurrent();
  return job;
}

export async function updateJob(id: string, patch: Partial<Omit<Job, "id">>) {
  const job = state.jobs.find((j) => j.id === id);
  if (!job) return;
  const next = { ...job, ...patch, updatedAt: Date.now() };
  await (await getDb()).put("jobs", next);
  setState((s) => ({ jobs: s.jobs.map((j) => (j.id === id ? next : j)) }));
}

export async function deleteJob(id: string) {
  const db = await getDb();
  const tx = db.transaction(["jobs", "rooms", "items", "photos"], "readwrite");
  await tx.objectStore("jobs").delete(id);
  for (const r of state.rooms.filter((r) => r.jobId === id)) await tx.objectStore("rooms").delete(r.id);
  for (const i of state.items.filter((i) => i.jobId === id)) await tx.objectStore("items").delete(i.id);
  for (const key of await tx.objectStore("photos").index("jobId").getAllKeys(id)) {
    await tx.objectStore("photos").delete(key);
  }
  await tx.done;
  for (const hook of deleteHooks) await hook(id).catch((e) => console.error(e));
  setState((s) => ({
    jobs: s.jobs.filter((j) => j.id !== id),
    rooms: s.rooms.filter((r) => r.jobId !== id),
    items: s.items.filter((i) => i.jobId !== id),
    currentJobId: s.currentJobId === id ? null : s.currentJobId,
    currentRoomId: s.currentJobId === id ? null : s.currentRoomId,
  }));
  persistCurrent();
}

export function selectJob(id: string) {
  setState({ currentJobId: id, currentRoomId: null });
  persistCurrent();
}

/** Capture must never be blocked: reuse the current job or start one named for today. */
let ensuring: Promise<Job> | null = null;

export async function ensureJob(): Promise<Job> {
  const current = state.jobs.find((j) => j.id === state.currentJobId);
  if (current) return current;
  const today = todayIso();
  const todays = state.jobs.find((j) => j.date === today);
  if (todays) {
    selectJob(todays.id);
    return todays;
  }
  ensuring ??= createJob({ name: "", date: today }).finally(() => {
    ensuring = null;
  });
  return ensuring;
}

/* ---------------- Rooms ---------------- */

export async function createRoom(jobId: string, name: string) {
  const room: Room = { id: uid(), jobId, name: name.trim() || "Room", createdAt: Date.now() };
  await (await getDb()).put("rooms", room);
  setState((s) => ({ rooms: [...s.rooms, room] }));
  return room;
}

export async function renameRoom(id: string, name: string) {
  const room = state.rooms.find((r) => r.id === id);
  if (!room || !name.trim()) return;
  const next = { ...room, name: name.trim() };
  await (await getDb()).put("rooms", next);
  setState((s) => ({ rooms: s.rooms.map((r) => (r.id === id ? next : r)) }));
}

export async function deleteRoom(id: string) {
  const db = await getDb();
  const moved = state.items.filter((i) => i.roomId === id).map((i) => ({ ...i, roomId: null }));
  const tx = db.transaction(["rooms", "items"], "readwrite");
  await tx.objectStore("rooms").delete(id);
  for (const i of moved) await tx.objectStore("items").put(i);
  await tx.done;
  setState((s) => ({
    rooms: s.rooms.filter((r) => r.id !== id),
    items: s.items.map((i) => (i.roomId === id ? { ...i, roomId: null } : i)),
    currentRoomId: s.currentRoomId === id ? null : s.currentRoomId,
  }));
  persistCurrent();
}

export function selectRoom(id: string | null) {
  setState({ currentRoomId: id });
  persistCurrent();
}

/* ---------------- Items & photos ---------------- */

export async function addPhoto(source: Blob | HTMLCanvasElement, opts: { createdAt?: number } = {}) {
  const job = await ensureJob();
  const processed = await processImage(source);
  const now = opts.createdAt ?? Date.now();
  const photo: Photo = { id: uid(), jobId: job.id, blob: processed.blob, thumb: processed.thumb, createdAt: now };
  const item: Item = {
    id: uid(),
    jobId: job.id,
    roomId: state.currentRoomId,
    photoId: photo.id,
    photoIds: [photo.id],
    name: "",
    description: "",
    category: "Other",
    quantity: 1,
    usedValue: null,
    newValue: null,
    status: "pending",
    createdAt: now,
  };
  const db = await getDb();
  const tx = db.transaction(["photos", "items"], "readwrite");
  await tx.objectStore("photos").put(photo);
  await tx.objectStore("items").put(item);
  await tx.done;
  setState((s) => ({ items: [...s.items, item], thumbs: { ...s.thumbs, [photo.id]: photo.thumb } }));
  pump();
  return item;
}

async function writeItem(item: Item) {
  await (await getDb()).put("items", item);
  setState((s) => ({ items: s.items.map((i) => (i.id === item.id ? item : i)) }));
}

export async function updateItem(id: string, patch: Partial<Item>) {
  const item = state.items.find((i) => i.id === id);
  if (!item) return;
  await writeItem({ ...item, ...patch });
}

export async function addManualItem(jobId: string, roomId: string | null) {
  const item: Item = {
    id: uid(),
    jobId,
    roomId,
    photoId: null,
    photoIds: [],
    name: "New item",
    description: "",
    category: "Other",
    quantity: 1,
    usedValue: 0,
    newValue: 0,
    status: "done",
    edited: true,
    createdAt: Date.now(),
  };
  await (await getDb()).put("items", item);
  setState((s) => ({ items: [...s.items, item] }));
  return item;
}

export async function deleteItem(id: string) {
  const item = state.items.find((i) => i.id === id);
  if (!item) return;
  const db = await getDb();
  await db.delete("items", id);
  const unused = itemPhotoIds(item).filter(
    (pid) => !state.items.some((i) => i.id !== id && itemPhotoIds(i).includes(pid)),
  );
  for (const pid of unused) await db.delete("photos", pid);
  setState((s) => {
    const thumbs = { ...s.thumbs };
    for (const pid of unused) delete thumbs[pid];
    return { items: s.items.filter((i) => i.id !== id), thumbs };
  });
}

export async function getPhotoBlob(photoId: string) {
  return (await (await getDb()).get("photos", photoId))?.blob ?? null;
}

export async function retryItem(id: string) {
  backoff.delete(id);
  await updateItem(id, { status: "pending", error: undefined });
  pump();
}

/** Re-run AI on a photo: collapses its lines back to one placeholder. */
export async function reanalyzePhoto(photoId: string) {
  const siblings = state.items.filter((i) => i.photoId === photoId);
  if (!siblings.length) return;
  const [keep, ...rest] = siblings;
  for (const r of rest) {
    await (await getDb()).delete("items", r.id);
  }
  setState((s) => ({ items: s.items.filter((i) => !rest.some((r) => r.id === i.id)) }));
  await updateItem(keep.id, {
    skipMerge: true,
    status: "pending",
    error: undefined,
    name: "",
    description: "",
    usedValue: null,
    newValue: null,
    quantity: 1,
    edited: false,
  });
  pump();
}

/* ---------------- Merge / split / prices ---------------- */

/** Attach the photos of `sourceIds` to `targetId` and remove the source lines. Nothing is deleted from photos. */
export async function mergeItems(targetId: string, sourceIds: string[]) {
  const target = state.items.find((i) => i.id === targetId);
  const sources = sourceIds
    .filter((id) => id !== targetId)
    .map((id) => state.items.find((i) => i.id === id))
    .filter((i): i is Item => !!i && i.jobId === target?.jobId);
  if (!target || !sources.length) return;
  const photoIds = [...itemPhotoIds(target)];
  for (const src of sources) for (const pid of itemPhotoIds(src)) if (!photoIds.includes(pid)) photoIds.push(pid);
  const next: Item = { ...target, photoIds, photoId: photoIds[0] ?? null };
  const db = await getDb();
  const tx = db.transaction("items", "readwrite");
  await tx.store.put(next);
  for (const src of sources) await tx.store.delete(src.id);
  await tx.done;
  const gone = new Set(sources.map((x) => x.id));
  setState((s) => ({ items: s.items.filter((i) => !gone.has(i.id)).map((i) => (i.id === next.id ? next : i)) }));
  return next;
}

/** Move one photo out of a multi-photo item into its own new line, which is re-analyzed. */
export async function splitPhoto(itemId: string, photoId: string) {
  const item = state.items.find((i) => i.id === itemId);
  if (!item) return;
  const ids = itemPhotoIds(item);
  if (ids.length < 2 || !ids.includes(photoId)) return;
  const rest = ids.filter((p) => p !== photoId);
  const updated: Item = { ...item, photoIds: rest, photoId: rest[0] };
  const created: Item = {
    ...item,
    id: uid(),
    photoId,
    photoIds: [photoId],
    name: "",
    description: "",
    usedValue: null,
    newValue: null,
    quantity: 1,
    status: "pending",
    error: undefined,
    edited: false,
    skipMerge: true,
    createdAt: item.createdAt + 1,
  };
  const db = await getDb();
  const tx = db.transaction("items", "readwrite");
  await tx.store.put(updated);
  await tx.store.put(created);
  await tx.done;
  setState((s) => {
    const items = s.items.map((i) => (i.id === updated.id ? updated : i));
    items.splice(items.findIndex((i) => i.id === updated.id) + 1, 0, created);
    return { items };
  });
  pump();
  return created;
}

export async function setIncludePrices(jobId: string, include: boolean) {
  await updateJob(jobId, { includePrices: include });
}

/** Blank every price in a job (after the user confirms). */
export async function clearJobPrices(jobId: string) {
  const changed = state.items
    .filter((i) => i.jobId === jobId && (i.usedValue != null || i.newValue != null))
    .map((i) => ({ ...i, usedValue: null, newValue: null }));
  if (!changed.length) return 0;
  const db = await getDb();
  const tx = db.transaction("items", "readwrite");
  for (const i of changed) await tx.store.put(i);
  await tx.done;
  const byId = new Map(changed.map((i) => [i.id, i]));
  setState((s) => ({ items: s.items.map((i) => byId.get(i.id) ?? i) }));
  return changed.length;
}

/* ---------------- Import from camera roll ---------------- */

export async function importPhotos(files: File[]) {
  if (!files.length) return { added: 0, failed: [] as string[] };
  const ordered = await orderImportFiles(files);
  const failed: string[] = [];
  const ids: string[] = [];
  setState({ importing: { done: 0, total: ordered.length }, batch: [] });
  const base = Date.now();
  try {
    for (let n = 0; n < ordered.length; n++) {
      const f = ordered[n];
      try {
        const item = await addPhoto(f, { createdAt: base + n });
        ids.push(item.id);
        setState((s) => ({ batch: [...s.batch, item.id] }));
      } catch (err) {
        console.error("import failed", f.name, err);
        failed.push(f.name || `photo ${n + 1}`);
      }
      setState({ importing: { done: n + 1, total: ordered.length } });
    }
  } finally {
    setState({ importing: null });
  }
  return { added: ids.length, failed };
}

export async function deleteAllData() {
  const db = await getDb();
  const stores = (["jobs", "rooms", "items", "photos", "backups", "rebuilds", "jobPhotos", "jobPhotoUploads"] as const).filter((n) =>
    db.objectStoreNames.contains(n),
  );
  await Promise.all(stores.map((s) => db.clear(s)));
  for (const hook of deleteHooks) await hook(null).catch((e) => console.error(e));
  setState({ jobs: [], rooms: [], items: [], thumbs: {}, currentJobId: null, currentRoomId: null });
  persistCurrent();
}

/* ---------------- Background analysis queue ---------------- */

const CONCURRENCY = 2;
let active = 0;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
const backoff = new Map<string, number>();
const inflight = new Set<string>();
const RETRY_MS = 15000;

class NetworkError extends Error {}

function pump() {
  if (typeof window === "undefined") return;
  while (active < CONCURRENCY) {
    if (!navigator.onLine) return;
    const now = Date.now();
    const busyJobs = new Set(state.items.filter((i) => inflight.has(i.id)).map((i) => i.jobId));
    const next = state.items.find(
      (i) =>
        i.status === "pending" &&
        i.photoId &&
        !inflight.has(i.id) &&
        !busyJobs.has(i.jobId) &&
        !state.rebuilds.some((r) => r.jobId === i.jobId) &&
        (backoff.get(i.id) ?? 0) <= now,
    );
    if (!next) return;
    active++;
    inflight.add(next.id);
    analyze(next)
      .catch(() => {})
      .finally(() => {
        inflight.delete(next.id);
        active--;
        pump();
      });
  }
}

const MAX_CANDIDATES = 6;
const MAX_CANDIDATE_THUMBS = 3;

/** Recent analyzed lines in the same job that a new photo could be another angle of. */
function mergeCandidates(item: Item): MergeCandidate[] {
  if (item.skipMerge) return [];
  const own = new Set(itemPhotoIds(item));
  return state.items
    .filter(
      (i) =>
        i.jobId === item.jobId &&
        i.id !== item.id &&
        i.status === "done" &&
        i.createdAt <= item.createdAt &&
        (!item.roomId || !i.roomId || i.roomId === item.roomId) &&
        !itemPhotoIds(i).some((p) => own.has(p)),
    )
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, MAX_CANDIDATES)
    .map((i, idx) => {
      const ids = itemPhotoIds(i);
      const lastPhoto = ids[ids.length - 1];
      return {
        id: i.id,
        name: i.name,
        description: i.description,
        thumb: idx < MAX_CANDIDATE_THUMBS && lastPhoto ? state.thumbs[lastPhoto] : undefined,
      };
    });
}

async function requestAnalysis(photoId: string, candidates: MergeCandidate[]): Promise<AnalyzeResponse> {
  const blob = await getPhotoBlob(photoId);
  if (!blob) throw new Error("Photo is missing");
  const image = await blobToDataUrl(blob);
  const ai = loadAiSettings();
  let res: Response;
  try {
    res = await fetch("/api/analyze", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        image,
        candidates: candidates.length ? candidates : undefined,
        clientKey: ai.apiKey ? { provider: ai.provider, apiKey: ai.apiKey, model: ai.model || undefined } : undefined,
      }),
    });
  } catch {
    throw new NetworkError("Network unavailable");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Analysis failed (${res.status})`);
  return data as AnalyzeResponse;
}

async function analyze(item: Item) {
  await writeItem({ ...(state.items.find((i) => i.id === item.id) ?? item), status: "analyzing" });
  try {
    const candidates = mergeCandidates(item);
    const result = await requestAnalysis(item.photoId!, candidates);
    backoff.delete(item.id);
    const current = state.items.find((i) => i.id === item.id);
    if (!current) return;
    const sameAs =
      result.sameAsId && candidates.some((c) => c.id === result.sameAsId)
        ? state.items.find((i) => i.id === result.sameAsId && i.jobId === current.jobId)
        : undefined;
    if (sameAs) {
      // Another photo of an item already listed: attach it there instead of adding a line.
      await mergeItemsSafe(sameAs.id, [current.id]);
      return;
    }
    const lines = result.items.length
      ? result.items
      : [{ name: "Unidentified item", description: "", quantity: 1, category: "Other", estimatedUsedValueCad: 0, estimatedNewPriceCad: 0 }];
    const toItem = (a: (typeof lines)[number], base: Item): Item => ({
      ...base,
      name: a.name,
      description: a.description,
      quantity: a.quantity,
      category: a.category,
      usedValue: a.estimatedUsedValueCad,
      newValue: a.estimatedNewPriceCad,
      status: "done",
      error: undefined,
      aiSource: result.source,
      analysisVersion: ANALYSIS_VERSION,
    });
    const [first, ...others] = lines;
    // The room may have been changed while the photo was in flight; keep the user's choice.
    await writeItem(toItem(first, current));
    const extras = others.map((a, idx) => toItem(a, { ...current, id: uid(), photoIds: current.photoId ? [current.photoId] : [], createdAt: current.createdAt + idx + 1 }));
    if (extras.length) {
      const db = await getDb();
      const tx = db.transaction("items", "readwrite");
      for (const e of extras) await tx.store.put(e);
      await tx.done;
      setState((s) => {
        const idx = s.items.findIndex((i) => i.id === current.id);
        const items = [...s.items];
        items.splice(idx + 1, 0, ...extras);
        return { items };
      });
    }
  } catch (err) {
    const current = state.items.find((i) => i.id === item.id);
    if (!current) return;
    if (err instanceof NetworkError) {
      backoff.set(item.id, Date.now() + RETRY_MS);
      await writeItem({ ...current, status: "pending" });
      if (!retryTimer) {
        retryTimer = setTimeout(() => {
          retryTimer = null;
          pump();
        }, RETRY_MS + 100);
      }
      throw err;
    }
    await writeItem({ ...current, status: "error", error: (err as Error).message });
  }
}
