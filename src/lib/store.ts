"use client";

import { useSyncExternalStore } from "react";
import { getDb, hasPreStartStore } from "./db";
import { recordDeletions } from "./sync-deletions";
import { uploadIdentity } from "./sync-settings";
import { ANALYSIS_VERSION, loadBackups, loadRebuilds, pumpRebuilds } from "./rebuild";
import { mergeItemsSafe } from "./disposition";
import { prettyDate, todayIso } from "./format";
import { blobToDataUrl, orderImportFiles, processImage, readExifDate } from "./image";
import { loadAiSettings } from "./settings";
import type { DocuSketchTour } from "./docusketch";
import { itemPhotoIds, type Backup, type RebuildJob, type AnalyzeResponse, type Item, type Job, type MergeCandidate, type Photo, type PreStartPhoto, type PreStartPhotoMeta, type Room } from "./types";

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
  /** Pre-Start jobsite photos of every job (metadata only), oldest first. */
  preStart: PreStartPhotoMeta[];
  /** Pre-Start import in progress. */
  preStartImporting: { done: number; total: number } | null;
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
  preStart: [],
  preStartImporting: null,
};

let state: State = initial;
const listeners = new Set<() => void>();

export function setState(patch: Partial<State> | ((s: State) => Partial<State>)) {
  state = { ...state, ...(typeof patch === "function" ? patch(state) : patch) };
  listeners.forEach((l) => l());
}

export function subscribe(l: () => void) {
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

const uid = () => crypto.randomUUID();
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
      item.updatedAt = Date.now();
      await db.put("items", item);
    }
    // Records from before photoIds existed (or if the DB upgrade could not run): normalize in memory.
    if (!Array.isArray(item.photoIds)) item.photoIds = itemPhotoIds(item);
  }
  // Ask the browser not to evict our data under storage pressure.
  navigator.storage?.persist?.().catch(() => {});

  const [backups, rebuilds] = await Promise.all([loadBackups(), loadRebuilds()]);
  const preStart: PreStartPhotoMeta[] = [];
  if (await hasPreStartStore()) {
    for (const p of await db.getAll("preStartPhotos")) {
      const { blob: _blob, ...meta } = p;
      void _blob;
      preStart.push(meta);
      thumbs[p.id] = p.thumb;
    }
    preStart.sort((a, b) => a.takenAt - b.takenAt || a.createdAt - b.createdAt);
  }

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
    preStart,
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
  if (db.objectStoreNames.contains("sync")) await db.delete("sync", id);
  if (db.objectStoreNames.contains("tombstones")) {
    const tx = db.transaction("tombstones", "readwrite");
    for (const key of await tx.store.index("jobId").getAllKeys(id)) await tx.store.delete(key);
    await tx.done;
  }
  const stores: ("jobs" | "rooms" | "items" | "photos" | "preStartPhotos")[] = ["jobs", "rooms", "items", "photos"];
  if (db.objectStoreNames.contains("preStartPhotos")) stores.push("preStartPhotos");
  const tx = db.transaction(stores, "readwrite");
  await tx.objectStore("jobs").delete(id);
  for (const key of await tx.objectStore("rooms").index("jobId").getAllKeys(id)) await tx.objectStore("rooms").delete(key);
  for (const key of await tx.objectStore("items").index("jobId").getAllKeys(id)) await tx.objectStore("items").delete(key);
  const removedPhotos = await tx.objectStore("photos").index("jobId").getAllKeys(id);
  for (const key of removedPhotos) {
    await tx.objectStore("photos").delete(key);
  }
  if (stores.includes("preStartPhotos")) {
    for (const key of await tx.objectStore("preStartPhotos").index("jobId").getAllKeys(id)) {
      removedPhotos.push(key);
      await tx.objectStore("preStartPhotos").delete(key);
    }
  }
  await tx.done;
  setState((s) => ({
    jobs: s.jobs.filter((j) => j.id !== id),
    thumbs: Object.fromEntries(Object.entries(s.thumbs).filter(([key]) => !removedPhotos.includes(key))),
    rooms: s.rooms.filter((r) => r.jobId !== id),
    items: s.items.filter((i) => i.jobId !== id),
    preStart: s.preStart.filter((p) => p.jobId !== id),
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
  const next = { ...room, name: name.trim(), updatedAt: Date.now() };
  await (await getDb()).put("rooms", next);
  setState((s) => ({ rooms: s.rooms.map((r) => (r.id === id ? next : r)) }));
}

export async function deleteRoom(id: string) {
  const room = state.rooms.find((r) => r.id === id);
  if (room) await recordDeletions(room.jobId, "rooms", [id]);
  const db = await getDb();
  const moved = state.items.filter((i) => i.roomId === id).map((i) => ({ ...i, updatedAt: Date.now(), roomId: null }));
  const hasPs = db.objectStoreNames.contains("preStartPhotos");
  const tx = db.transaction(hasPs ? ["rooms", "items", "preStartPhotos"] : ["rooms", "items"], "readwrite");
  await tx.objectStore("rooms").delete(id);
  for (const i of moved) await tx.objectStore("items").put(i);
  // Pre-Start photos sorted into this room go back to Unsorted (photos themselves are kept).
  const psMoved: string[] = [];
  if (hasPs) {
    const ps = tx.objectStore("preStartPhotos");
    for (const pid of state.preStart.filter((p) => p.roomId === id).map((p) => p.id)) {
      const rec = await ps.get(pid);
      if (rec) {
        await ps.put({ ...rec, updatedAt: Date.now(), roomId: null, aiRoomConfidence: undefined, aiRoomReason: undefined, roomSource: undefined });
        psMoved.push(pid);
      }
    }
  }
  await tx.done;
  const psGone = new Set(psMoved);
  setState((s) => ({
    rooms: s.rooms.filter((r) => r.id !== id),
    preStart: s.preStart.map((p) =>
      psGone.has(p.id) ? { ...p, updatedAt: Date.now(), roomId: null, aiRoomConfidence: undefined, aiRoomReason: undefined, roomSource: undefined } : p,
    ),
    items: s.items.map((i) => (i.roomId === id ? { ...i, updatedAt: Date.now(), roomId: null } : i)),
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
  const photo: Photo = { updatedAt: Date.now(), uploadedBy: uploadIdentity(), id: uid(), jobId: job.id, blob: processed.blob, thumb: processed.thumb, createdAt: now };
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
  item = { ...item, updatedAt: Date.now() };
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
  await recordDeletions(item.jobId, "items", [id]);
  await db.delete("items", id);
  const unused = itemPhotoIds(item).filter(
    (pid) => !state.items.some((i) => i.id !== id && itemPhotoIds(i).includes(pid)),
  );
  await recordDeletions(item.jobId, "photos", unused);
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
  await recordDeletions(keep.jobId, "items", rest.map((r) => r.id));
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
  const next: Item = { ...target, updatedAt: Date.now(), photoIds, photoId: photoIds[0] ?? null };
  const db = await getDb();
  await recordDeletions(target.jobId, "items", sources.map((i) => i.id));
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
  const updated: Item = { ...item, updatedAt: Date.now(), photoIds: rest, photoId: rest[0] };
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
    updatedAt: Date.now(),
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
    .map((i) => ({ ...i, updatedAt: Date.now(), usedValue: null, newValue: null }));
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
  const stores = (["jobs", "rooms", "items", "photos", "backups", "rebuilds", "preStartPhotos", "sync", "tombstones"] as const).filter((n) =>
    db.objectStoreNames.contains(n),
  );
  const tx = db.transaction(stores, "readwrite");
  for (const name of stores) await tx.objectStore(name).clear();
  await tx.done;
  setState({ jobs: [], rooms: [], items: [], thumbs: {}, currentJobId: null, currentRoomId: null, preStart: [] });
  persistCurrent();
}


/* ---------------- Pre-Start photos (jobsite before work starts) ---------------- */

const byTaken = (a: PreStartPhotoMeta, b: PreStartPhotoMeta) => a.takenAt - b.takenAt || a.createdAt - b.createdAt;

async function putPreStart(jobId: string, source: Blob | HTMLCanvasElement, takenAt: number, createdAt: number) {
  if (!(await hasPreStartStore())) throw new Error("Pre-Start storage isn't available. Close other tabs of the app and reload.");
  const processed = await processImage(source);
  const photo: PreStartPhoto = {
    updatedAt: Date.now(), uploadedBy: uploadIdentity(),
    id: uid(),
    jobId,
    blob: processed.blob,
    thumb: processed.thumb,
    createdAt,
    takenAt,
    note: "",
  };
  await (await getDb()).put("preStartPhotos", photo);
  const { blob: _blob, ...meta } = photo;
  void _blob;
  setState((s) => ({ preStart: [...s.preStart, meta].sort(byTaken), thumbs: { ...s.thumbs, [photo.id]: photo.thumb } }));
  return meta;
}

/** Save one camera shot (in-app camera frame or phone camera photo) as a Pre-Start photo of the job. */
export async function addPreStartShot(jobId: string, source: Blob | HTMLCanvasElement) {
  const now = Date.now();
  const exif = source instanceof Blob ? await readExifDate(source) : null;
  return putPreStart(jobId, source, exif ?? now, now);
}

/** Import several photos from the camera roll into Pre-Start, ordered by EXIF capture date like inventory imports. */
export async function importPreStartPhotos(jobId: string, files: File[]) {
  if (!files.length) return { added: 0, failed: [] as string[] };
  const ordered = await orderImportFiles(files);
  const failed: string[] = [];
  let added = 0;
  setState({ preStartImporting: { done: 0, total: ordered.length } });
  const base = Date.now();
  try {
    for (let n = 0; n < ordered.length; n++) {
      const f = ordered[n];
      try {
        const exif = await readExifDate(f);
        await putPreStart(jobId, f, exif ?? f.lastModified ?? base + n, base + n);
        added++;
      } catch (err) {
        console.error("pre-start import failed", f.name, err);
        failed.push(f.name || `photo ${n + 1}`);
      }
      setState({ preStartImporting: { done: n + 1, total: ordered.length } });
    }
  } finally {
    setState({ preStartImporting: null });
  }
  return { added, failed };
}

export async function updatePreStartNote(id: string, note: string) {
  if (!(await hasPreStartStore())) return;
  const db = await getDb();
  const rec = await db.get("preStartPhotos", id);
  if (!rec) return;
  const next = { ...rec, updatedAt: Date.now(), note: note.trim().slice(0, 200) };
  await db.put("preStartPhotos", next);
  setState((s) => ({ preStart: s.preStart.map((p) => (p.id === id ? { ...p, updatedAt: next.updatedAt, note: next.note } : p)) }));
}

export async function deletePreStartPhotos(ids: string[]) {
  if (!ids.length || !(await hasPreStartStore())) return;
  const db = await getDb();
  for (const id of ids) {
    const photo = await db.get("preStartPhotos", id);
    if (photo) await recordDeletions(photo.jobId, "prestart", [id]);
  }
  const tx = db.transaction("preStartPhotos", "readwrite");
  for (const id of ids) await tx.store.delete(id);
  await tx.done;
  const gone = new Set(ids);
  setState((s) => {
    const thumbs = { ...s.thumbs };
    for (const id of ids) delete thumbs[id];
    return { preStart: s.preStart.filter((p) => !gone.has(p.id)), thumbs };
  });
}

export async function getPreStartBlob(id: string) {
  if (!(await hasPreStartStore())) return null;
  return (await (await getDb()).get("preStartPhotos", id))?.blob ?? null;
}

/** Turn a Pre-Start photo into a normal inventory photo (queued for AI) and remove it from Pre-Start. */
export async function movePreStartToInventory(id: string) {
  if (!(await hasPreStartStore())) return null;
  const db = await getDb();
  const rec = await db.get("preStartPhotos", id);
  if (!rec) return null;
  const photo: Photo = { updatedAt: Date.now(), uploadedBy: rec.uploadedBy || uploadIdentity(), id: uid(), jobId: rec.jobId, blob: rec.blob, thumb: rec.thumb, createdAt: Date.now() };
  const item: Item = {
    id: uid(),
    jobId: rec.jobId,
    roomId: null,
    photoId: photo.id,
    photoIds: [photo.id],
    name: rec.note || "",
    description: "",
    category: "Other",
    quantity: 1,
    usedValue: null,
    newValue: null,
    status: "pending",
    createdAt: photo.createdAt,
  };
  await recordDeletions(rec.jobId, "prestart", [id]);
  const tx = db.transaction(["photos", "items", "preStartPhotos"], "readwrite");
  await tx.objectStore("photos").put(photo);
  await tx.objectStore("items").put(item);
  await tx.objectStore("preStartPhotos").delete(id);
  await tx.done;
  setState((s) => {
    const thumbs = { ...s.thumbs, [photo.id]: photo.thumb };
    delete thumbs[id];
    return { items: [...s.items, item], preStart: s.preStart.filter((p) => p.id !== id), thumbs };
  });
  pump();
  return item;
}

/**
 * Move an inventory photo into Pre-Start. Only allowed when exactly one item line uses the photo:
 * a single-photo line is removed, a multi-photo line just loses that photo. Returns false otherwise.
 */
export async function moveItemPhotoToPreStart(photoId: string) {
  if (!(await hasPreStartStore())) return false;
  const owners = state.items.filter((i) => itemPhotoIds(i).includes(photoId));
  if (owners.length !== 1) return false;
  const owner = owners[0];
  const db = await getDb();
  const src = await db.get("photos", photoId);
  if (!src) return false;
  const rec: PreStartPhoto = {
    updatedAt: Date.now(), uploadedBy: src.uploadedBy || uploadIdentity(),
    id: uid(),
    jobId: src.jobId,
    blob: src.blob,
    thumb: src.thumb,
    createdAt: Date.now(),
    takenAt: src.createdAt,
    note: "",
  };
  const ids = itemPhotoIds(owner);
  const rest = ids.filter((p) => p !== photoId);
  await recordDeletions(src.jobId, "photos", [photoId]);
  if (!rest.length) await recordDeletions(owner.jobId, "items", [owner.id]);
  const tx = db.transaction(["photos", "items", "preStartPhotos"], "readwrite");
  await tx.objectStore("preStartPhotos").put(rec);
  await tx.objectStore("photos").delete(photoId);
  if (rest.length) {
    await tx.objectStore("items").put({ ...owner, updatedAt: Date.now(), photoIds: rest, photoId: owner.photoId === photoId ? rest[0] : owner.photoId });
  } else {
    await tx.objectStore("items").delete(owner.id);
  }
  await tx.done;
  const { blob: _blob, ...meta } = rec;
  void _blob;
  setState((s) => {
    const thumbs = { ...s.thumbs, [rec.id]: rec.thumb };
    delete thumbs[photoId];
    const items = rest.length
      ? s.items.map((i) => (i.id === owner.id ? { ...i, updatedAt: Date.now(), photoIds: rest, photoId: i.photoId === photoId ? rest[0] : i.photoId } : i))
      : s.items.filter((i) => i.id !== owner.id);
    return { items, preStart: [...s.preStart, meta].sort(byTaken), thumbs };
  });
  return true;
}


/* ---------------- DocuSketch import + Pre-Start room sorting ---------------- */

const normRoom = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

export interface DocuSketchImportResult {
  added: number;
  linked: number;
  total: number;
}

/**
 * Add the rooms of a DocuSketch tour to a job. Existing rooms and items are never removed or renamed:
 * a tour room that matches an existing room (same DocuSketch key, or same name) is linked to it and
 * gets the tour's reference thumbnails; the others are added as new rooms.
 */
export async function importDocuSketchRooms(jobId: string, tour: DocuSketchTour): Promise<DocuSketchImportResult> {
  const job = state.jobs.find((j) => j.id === jobId);
  if (!job) return { added: 0, linked: 0, total: 0 };
  const db = await getDb();
  const existing = state.rooms.filter((r) => r.jobId === jobId);
  const claimed = new Set<string>();
  const puts: Room[] = [];
  let added = 0;
  let linked = 0;
  const base = Date.now();
  tour.rooms.forEach((tr, i) => {
    const match =
      existing.find((r) => !claimed.has(r.id) && r.docuSketchKey === tr.key && (!r.docuSketchTourId || r.docuSketchTourId === tour.tourId)) ??
      existing.find((r) => !claimed.has(r.id) && normRoom(r.name) === normRoom(tr.displayName)) ??
      existing.find((r) => !claimed.has(r.id) && normRoom(r.name) === normRoom(tr.name) && !r.docuSketchKey);
    const meta = {
      updatedAt: Date.now(),
      docuSketchKey: tr.key,
      docuSketchTourId: tour.tourId,
      floorLabel: tr.floorLabel,
      referenceThumbs: tr.referenceThumbs,
    };
    if (match) {
      claimed.add(match.id);
      puts.push({ ...match, ...meta });
      linked++;
    } else {
      puts.push({ id: uid(), jobId, name: tr.displayName, createdAt: base + i, ...meta });
      added++;
    }
  });
  const nextJob: Job = {
    ...job,
    docuSketchUrl: tour.url,
    docuSketchTourId: tour.tourId,
    docuSketchTitle: tour.title,
    docuSketchImportedAt: Date.now(),
    docuSketchFloors: tour.floors.map((f) => ({ floor: f.floor, label: f.label, floorPlanUrl: f.floorPlanUrl })),
    updatedAt: Date.now(),
  };
  const tx = db.transaction(["rooms", "jobs"], "readwrite");
  for (const r of puts) await tx.objectStore("rooms").put(r);
  await tx.objectStore("jobs").put(nextJob);
  await tx.done;
  const byId = new Map(puts.map((r) => [r.id, r]));
  setState((s) => ({
    rooms: [...s.rooms.map((r) => byId.get(r.id) ?? r), ...puts.filter((r) => !s.rooms.some((x) => x.id === r.id))],
    jobs: s.jobs.map((j) => (j.id === jobId ? nextJob : j)),
  }));
  return { added, linked, total: tour.rooms.length };
}

async function patchPreStart(id: string, patch: Partial<PreStartPhoto>) {
  if (!(await hasPreStartStore())) return;
  const db = await getDb();
  const rec = await db.get("preStartPhotos", id);
  if (!rec) return;
  const next = { ...rec, ...patch, updatedAt: Date.now() };
  await db.put("preStartPhotos", next);
  const { blob: _blob, ...meta } = next;
  void _blob;
  setState((s) => ({ preStart: s.preStart.map((p) => (p.id === id ? meta : p)) }));
}

/** Save the AI's room choice for a Pre-Start photo. */
export async function setPreStartAiRoom(
  id: string,
  roomId: string | null,
  confidence: PreStartPhoto["aiRoomConfidence"],
  reason: string,
) {
  await patchPreStart(id, {
    roomId,
    aiRoomConfidence: roomId ? confidence : "low",
    aiRoomReason: reason.slice(0, 240),
    roomSource: "ai",
  });
}

/** Move a Pre-Start photo to a room by hand (null = Unsorted). Manual choices are kept by later auto-sorts. */
export async function setPreStartRoomManual(id: string, roomId: string | null) {
  await patchPreStart(id, {
    roomId,
    aiRoomConfidence: undefined,
    aiRoomReason: undefined,
    roomSource: "manual",
  });
}

export interface SortProgress {
  jobId: string;
  done: number;
  total: number;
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
