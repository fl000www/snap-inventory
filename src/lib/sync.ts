"use client";

import { useSyncExternalStore } from "react";
import { getDb } from "./db";
import { wire, same, chooseLocal, withClears } from "./sync-merge";
import { processImage } from "./image";
import { getState, setState, subscribe } from "./store";
import { loadSyncSettings } from "./sync-settings";
import type { Item, Job, Photo, PreStartPhoto, Room, SyncKind, SyncManifest, SyncRecord, SyncState, Tombstone } from "./types";
export { loadSyncSettings, saveSyncSettings } from "./sync-settings";

export type SyncStatus = "synced" | "syncing" | "queued" | "error";
export interface SharedJobSummary {
  id: string; name: string; address: string; date: string; rev: number; updatedAt: number;
  roomCount: number; itemCount: number; photoCount: number; preStartCount: number; lastUploader?: string;
}
export type SyncProgress = (done: number, total: number) => void;
const kinds = ["rooms", "items", "photos", "prestart"] as const;
const stores = { rooms: "rooms", items: "items", photos: "photos", prestart: "preStartPhotos" } as const;
const states = new Map<string, SyncState>();
const statuses = new Map<string, SyncStatus>();
const listeners = new Set<() => void>();
let revision = 0;
function emit() { revision++; listeners.forEach((listener) => listener()); }
function observe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }
export function useSharedJobs() {
  useSyncExternalStore(observe, () => revision, () => 0);
  return states;
}
export function useSyncStatus(jobId: string | null) {
  useSyncExternalStore(observe, () => revision, () => 0);
  return jobId && states.has(jobId) ? statuses.get(jobId) || "queued" : null;
}
function status(id: string, value: SyncStatus) { statuses.set(id, value); emit(); }
class SyncError extends Error { constructor(message: string, public code: number) { super(message); } }
async function request(path: string, init: RequestInit = {}, key = loadSyncSettings().crewKey) {
  if (!key) throw new SyncError("Connect to office storage with your crew key first.", 401);
  const headers = new Headers(init.headers);
  headers.set("X-Snap-Crew-Key", key);
  let response: Response;
  try { response = await fetch(`/api/sync/${path}`, { ...init, headers, cache: "no-store", signal: AbortSignal.timeout(45_000) }); }
  catch { throw new SyncError("Office PC storage is unreachable. Changes are queued.", 502); }
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new SyncError(data.error || "Office sync failed.", response.status);
  }
  return response;
}
function json(method: string, body: unknown): RequestInit { return { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }; }
export async function checkCrewKey(key: string): Promise<"ok" | "wrong key" | "not configured" | "unreachable"> {
  try { await request("v1/jobs", {}, key); return "ok"; }
  catch (error) { return error instanceof SyncError && error.code === 401 ? "wrong key" : error instanceof SyncError && error.code === 503 ? "not configured" : "unreachable"; }
}
export async function listSharedJobs(): Promise<SharedJobSummary[]> { return (await (await request("v1/jobs")).json()).jobs; }
function empty(id: string): SyncManifest { return { id, rev: 0, createdAt: 0, updatedAt: 0, job: { _u: 0 }, rooms: {}, items: {}, photos: {}, prestart: {} }; }

interface Local {
  manifest: SyncManifest;
  photos: Map<string, Photo>;
  prestart: Map<string, PreStartPhoto>;
  tombstones: Tombstone[];
  job?: Job;
}
async function readLocal(id: string): Promise<Local> {
  const db = await getDb();
  const tx = db.transaction(["jobs", "rooms", "items", "photos", "preStartPhotos", "tombstones"]);
  const [job, rooms, items, photos, prestart, tombstones] = await Promise.all([
    tx.objectStore("jobs").get(id), tx.objectStore("rooms").index("jobId").getAll(id),
    tx.objectStore("items").index("jobId").getAll(id), tx.objectStore("photos").index("jobId").getAll(id),
    tx.objectStore("preStartPhotos").index("jobId").getAll(id), tx.objectStore("tombstones").index("jobId").getAll(id),
  ]);
  const manifest = empty(id);
  if (job) manifest.job = wire(job);
  for (const [kind, records] of [["rooms", rooms], ["items", items], ["photos", photos], ["prestart", prestart]] as const) {
    for (const rec of records) manifest[kind][rec.id] = wire(rec);
  }
  return { job, manifest, photos: new Map(photos.map((p) => [p.id, p])), prestart: new Map(prestart.map((p) => [p.id, p])), tombstones };
}
function localRecord(local: Local, kind: SyncKind, id: string): SyncRecord | undefined {
  const rec = local.manifest[kind][id];
  if (rec) return rec;
  const tomb = local.tombstones.find((t) => t.kind === kind && t.id === id);
  return tomb ? { _deleted: true, _u: tomb.deletedAt } : undefined;
}
async function parallel(tasks: (() => Promise<void>)[]) {
  let index = 0;
  const results = await Promise.allSettled(Array.from({ length: Math.min(3, tasks.length) }, async () => {
    while (index < tasks.length) await tasks[index++]();
  }));
  const failed = results.find((result) => result.status === "rejected");
  if (failed?.status === "rejected") throw failed.reason;
}
function base64Json(value: unknown) {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text);
}
const running = new Map<string, Promise<void>>();
const dirty = new Set<string>();

export function syncJob(jobId: string, progress?: SyncProgress): Promise<void> {
  const existing = running.get(jobId);
  if (existing) return existing;
  const task = runSync(jobId, progress).finally(() => {
    running.delete(jobId);
    if (dirty.has(jobId) && getState().currentJobId === jobId && states.has(jobId)) {
      setTimeout(() => {
        if (loadSyncSettings().crewKey && navigator.onLine && document.visibilityState === "visible") void syncJob(jobId).catch(() => {});
      }, 2000);
    }
  });
  running.set(jobId, task);
  return task;
}
async function runSync(jobId: string, progress?: SyncProgress) {
  const db = await getDb();
  const saved = await db.get("sync", jobId);
  if (!saved) return; // Never upload an unshared local job.
  states.set(jobId, saved);
  status(jobId, "syncing");
  dirty.delete(jobId);
  try {
    if (!navigator.onLine) throw new SyncError("Offline – queued", 502);
    const start = await readLocal(jobId);
    const path = `v1/jobs/${encodeURIComponent(jobId)}`;
    let remote: SyncManifest;
    try { remote = await (await request(`${path}?since=${saved.lastRev}`)).json(); }
    catch (error) {
      if (!(error instanceof SyncError && error.code === 404 && start.job)) throw error;
      remote = await (await request("v1/jobs", json("POST", { id: jobId, job: start.manifest.job }))).json();
    }
    const patch: Partial<SyncManifest> = {};
    const tasks: (() => Promise<void>)[] = [];
    let done = 0;
    let total = 0;
    const localJob = { ...start.manifest.job };
    if (start.job && chooseLocal(localJob, saved.snapshot.job, remote.job)) patch.job = withClears(localJob, remote.job);
    for (const kind of kinds) {
      const ids = new Set([...Object.keys(start.manifest[kind]), ...Object.keys(saved.snapshot[kind]), ...start.tombstones.filter((t) => t.kind === kind).map((t) => t.id)]);
      for (const id of ids) {
        const base = saved.snapshot[kind][id];
        const other = remote[kind][id];
        let local = localRecord(start, kind, id);
        if (!local && base && !base._deleted) {
          // Fallback for older mutation paths; normal deletions carry their original timestamp.
          // Without a recorded deletion time, do not claim to be newer than a
          // coworker's intervening edit. Normal paths use persisted tombstones.
          local = { _deleted: true, _u: other && !same(other, base) ? base._u : Math.max(Date.now(), base._u + 1) };
        }
        if (local) local = { ...local };
        if (!chooseLocal(local, base, other) || !local) continue;
        const value = withClears(local, other);
        if ((kind === "photos" || kind === "prestart") && !value._deleted && (!other || other._deleted)) {
          const photo = start[kind].get(id);
          if (!photo) continue;
          value.uploadedBy ||= loadSyncSettings().name.trim() || undefined;
          // Keep request headers comfortably below browser/proxy header limits. Send
          // large derived thumbnails in the metadata PATCH after the blob exists.
          const uploadMeta = { ...value };
          if (base64Json(uploadMeta).length > 6000) {
            delete uploadMeta.thumb;
            (patch[kind] ??= {})[id] = value;
          }
          tasks.push(async () => {
            await request(`${path}/photos/${id}?kind=${kind === "photos" ? "inventory" : "prestart"}`, {
              method: "PUT", headers: { "Content-Type": "image/jpeg", "X-Snap-Meta": base64Json(uploadMeta) }, body: photo.blob,
            });
            progress?.(++done, total);
          });
        } else {
          (patch[kind] ??= {})[id] = value;
        }
      }
    }
    total = tasks.length;
    progress?.(0, total);
    await parallel(tasks);
    if (Object.keys(patch).length) await request(path, json("PATCH", patch));
    const final: SyncManifest = await (await request(path)).json();
    const downloads = new Map<string, { blob: Blob; thumb: string }>();
    const fetches: (() => Promise<void>)[] = [];
    for (const kind of ["photos", "prestart"] as const) {
      for (const [id, rec] of Object.entries(final[kind])) {
        if (rec._deleted || start[kind].has(id)) continue;
        // Applying below checks for local edits or deletions made during this download.
        fetches.push(async () => {
          const blob = await (await request(`${path}/photos/${id}?kind=${kind === "photos" ? "inventory" : "prestart"}`)).blob();
          const thumb = typeof rec.thumb === "string" && rec.thumb ? rec.thumb : (await processImage(blob)).thumb;
          downloads.set(`${kind}|${id}`, { blob, thumb });
          progress?.(++done, total);
        });
      }
    }
    total += fetches.length;
    await parallel(fetches);
    // A single transaction compares again before applying. Edits/captures during the network
    // roundtrip are left untouched and will be pushed by the next cycle.
    const tx = db.transaction(["jobs", "rooms", "items", "photos", "preStartPhotos", "tombstones", "sync"], "readwrite");
    try {
      if (!(await tx.objectStore("sync").get(jobId))) { await tx.done; states.delete(jobId); emit(); return; }
      const currentJob = await tx.objectStore("jobs").get(jobId);
      if ((!currentJob && !start.job) || (currentJob && start.job && same(wire(currentJob), start.manifest.job))) {
        await tx.objectStore("jobs").put({ ...final.job, id: jobId, updatedAt: final.job._u } as unknown as Job);
      } else dirty.add(jobId);
      for (const kind of kinds) {
        const store = tx.objectStore(stores[kind]);
        for (const [id, value] of Object.entries(final[kind])) {
          const current = await store.get(id);
          if (current && current.jobId !== jobId) throw new Error("A shared record id belongs to another local job.");
          const tomb = await tx.objectStore("tombstones").get(`${jobId}|${kind}|${id}`);
          const before = localRecord(start, kind, id);
          const currentWire = current ? wire(current) : tomb ? { _deleted: true, _u: tomb.deletedAt } : undefined;
          if (!same(currentWire, before)) { dirty.add(jobId); continue; }
          if (value._deleted) {
            await store.delete(id);
          } else {
            const data = { ...value, id, jobId, updatedAt: value._u };
            if (kind === "photos" || kind === "prestart") {
              const file = current as Photo | PreStartPhoto | undefined;
              const download = downloads.get(`${kind}|${id}`);
              if (!file && !download) { dirty.add(jobId); continue; }
              const photo = { ...data, blob: file?.blob || download!.blob, thumb: typeof value.thumb === "string" && value.thumb ? value.thumb : file?.thumb || download?.thumb || "" };
              if (kind === "photos") await tx.objectStore("photos").put(photo as unknown as Photo);
              else await tx.objectStore("preStartPhotos").put(photo as unknown as PreStartPhoto);
            } else if (kind === "rooms") await tx.objectStore("rooms").put(data as unknown as Room);
            else await tx.objectStore("items").put(data as unknown as Item);
          }
          if (tomb && tomb.deletedAt <= value._u) await tx.objectStore("tombstones").delete(tomb.key);
        }
      }
      const next: SyncState = { jobId, shared: true, lastRev: final.rev, lastSyncAt: Date.now(), snapshot: final };
      await tx.objectStore("sync").put(next);
      // Read all UI collections from this same transaction, so state and persisted records agree.
      const [jobs, rooms, items, photos, prestart] = await Promise.all([
        tx.objectStore("jobs").getAll(), tx.objectStore("rooms").getAll(), tx.objectStore("items").getAll(),
        tx.objectStore("photos").getAll(), tx.objectStore("preStartPhotos").getAll(),
      ]);
      await tx.done;
      applying = true;
      try {
        const thumbs: Record<string, string> = {};
        for (const photo of [...photos, ...prestart]) thumbs[photo.id] = photo.thumb;
        setState({ jobs: jobs.sort((a, b) => b.createdAt - a.createdAt), rooms: rooms.sort((a, b) => a.createdAt - b.createdAt),
          items: items.sort((a, b) => a.createdAt - b.createdAt), thumbs,
          preStart: prestart.map(({ blob, ...meta }) => { void blob; return meta; }).sort((a, b) => a.takenAt - b.takenAt || a.createdAt - b.createdAt),
          currentRoomId: rooms.some((r) => r.id === getState().currentRoomId) ? getState().currentRoomId : null,
        });
      } finally { applying = false; }
      states.set(jobId, next);
      status(jobId, dirty.has(jobId) ? "queued" : "synced");
    } catch (error) {
      try { tx.abort(); } catch {}
      await tx.done.catch(() => {});
      throw error;
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "Office sync failed.";
    const current = await db.get("sync", jobId);
    if (current) {
      await db.put("sync", { ...current, error: message });
      status(jobId, error instanceof SyncError && error.code === 401 ? "error" : "queued");
    }
    throw error;
  }
}
async function markShared(jobId: string) {
  const db = await getDb();
  let saved = await db.get("sync", jobId);
  if (!saved) {
    saved = { jobId, shared: true, lastRev: 0, snapshot: empty(jobId) };
    await db.put("sync", saved);
  }
  states.set(jobId, saved);
  status(jobId, "queued");
}
export async function shareJob(jobId: string, progress?: SyncProgress) {
  if (!loadSyncSettings().crewKey) throw new Error("Connect to office storage first.");
  if (!(await (await getDb()).get("jobs", jobId))) throw new Error("Job not found on this phone.");
  await markShared(jobId);
  await syncJob(jobId, progress);
}
export async function joinSharedJob(jobId: string, progress?: SyncProgress) {
  // Verify availability before marking a new local membership.
  await request(`v1/jobs/${encodeURIComponent(jobId)}`);
  await markShared(jobId);
  await syncJob(jobId, progress);
}
let applying = false;
let started = false;
export async function startAutoSync() {
  if (started) return;
  started = true;
  const db = await getDb();
  if (!db.objectStoreNames.contains("sync")) return;
  for (const state of await db.getAll("sync")) states.set(state.jobId, state);
  emit();
  let previous = getState();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const run = () => {
    const id = getState().currentJobId;
    if (id && states.has(id) && loadSyncSettings().crewKey && document.visibilityState === "visible") void syncJob(id).catch(() => {});
  };
  subscribe(() => {
    const next = getState();
    const changed = previous.jobs !== next.jobs || previous.rooms !== next.rooms || previous.items !== next.items || previous.preStart !== next.preStart || previous.thumbs !== next.thumbs;
    const switched = previous.currentJobId !== next.currentJobId;
    for (const job of previous.jobs) if (!next.jobs.some((j) => j.id === job.id)) { states.delete(job.id); statuses.delete(job.id); emit(); }
    previous = next;
    if (applying) return;
    const id = next.currentJobId;
    if (id && states.has(id) && (changed || !next.online)) { dirty.add(id); status(id, "queued"); }
    if (changed || switched) { clearTimeout(timer); timer = setTimeout(run, 2000); }
  });
  window.addEventListener("focus", run);
  window.addEventListener("online", run);
  window.addEventListener("snap-sync-settings", () => {
    for (const id of states.keys()) status(id, "queued");
    run();
  });
  document.addEventListener("visibilitychange", run);
  setInterval(run, 15_000);
  run();
}
