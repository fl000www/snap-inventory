"use client";

import { useSyncExternalStore } from "react";
import { getDb } from "./db";
import { prettyDate, todayIso } from "./format";
import { blobToDataUrl, processImage } from "./image";
import { loadAiSettings } from "./settings";
import type { AnalyzeResponse, Item, Job, Photo, Room } from "./types";

export interface State {
  ready: boolean;
  jobs: Job[];
  rooms: Room[];
  items: Item[];
  thumbs: Record<string, string>;
  currentJobId: string | null;
  currentRoomId: string | null;
  online: boolean;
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
};

let state: State = initial;
const listeners = new Set<() => void>();

function set(patch: Partial<State> | ((s: State) => Partial<State>)) {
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
      await db.put("items", item);
    }
  }

  let current: { jobId: string | null; roomId: string | null } = { jobId: null, roomId: null };
  try {
    current = { ...current, ...JSON.parse(localStorage.getItem(CURRENT_KEY) || "{}") };
  } catch {}
  const jobId = jobs.some((j) => j.id === current.jobId) ? current.jobId : null;
  const roomId = rooms.some((r) => r.id === current.roomId && r.jobId === jobId) ? current.roomId : null;

  set({
    ready: true,
    jobs: jobs.sort((a, b) => b.createdAt - a.createdAt),
    rooms: rooms.sort((a, b) => a.createdAt - b.createdAt),
    items: items.sort((a, b) => a.createdAt - b.createdAt),
    thumbs,
    currentJobId: jobId,
    currentRoomId: roomId,
    online: navigator.onLine,
  });

  window.addEventListener("online", () => {
    set({ online: true });
    backoff.clear();
    pump();
  });
  window.addEventListener("offline", () => set({ online: false }));
  pump();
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
  set((s) => ({ jobs: [job, ...s.jobs], currentJobId: job.id, currentRoomId: null }));
  persistCurrent();
  return job;
}

export async function updateJob(id: string, patch: Partial<Omit<Job, "id">>) {
  const job = state.jobs.find((j) => j.id === id);
  if (!job) return;
  const next = { ...job, ...patch, updatedAt: Date.now() };
  await (await getDb()).put("jobs", next);
  set((s) => ({ jobs: s.jobs.map((j) => (j.id === id ? next : j)) }));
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
  set((s) => ({
    jobs: s.jobs.filter((j) => j.id !== id),
    rooms: s.rooms.filter((r) => r.jobId !== id),
    items: s.items.filter((i) => i.jobId !== id),
    currentJobId: s.currentJobId === id ? null : s.currentJobId,
    currentRoomId: s.currentJobId === id ? null : s.currentRoomId,
  }));
  persistCurrent();
}

export function selectJob(id: string) {
  set({ currentJobId: id, currentRoomId: null });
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
  set((s) => ({ rooms: [...s.rooms, room] }));
  return room;
}

export async function renameRoom(id: string, name: string) {
  const room = state.rooms.find((r) => r.id === id);
  if (!room || !name.trim()) return;
  const next = { ...room, name: name.trim() };
  await (await getDb()).put("rooms", next);
  set((s) => ({ rooms: s.rooms.map((r) => (r.id === id ? next : r)) }));
}

export async function deleteRoom(id: string) {
  const db = await getDb();
  const moved = state.items.filter((i) => i.roomId === id).map((i) => ({ ...i, roomId: null }));
  const tx = db.transaction(["rooms", "items"], "readwrite");
  await tx.objectStore("rooms").delete(id);
  for (const i of moved) await tx.objectStore("items").put(i);
  await tx.done;
  set((s) => ({
    rooms: s.rooms.filter((r) => r.id !== id),
    items: s.items.map((i) => (i.roomId === id ? { ...i, roomId: null } : i)),
    currentRoomId: s.currentRoomId === id ? null : s.currentRoomId,
  }));
  persistCurrent();
}

export function selectRoom(id: string | null) {
  set({ currentRoomId: id });
  persistCurrent();
}

/* ---------------- Items & photos ---------------- */

export async function addPhoto(source: Blob | HTMLCanvasElement) {
  const job = await ensureJob();
  const processed = await processImage(source);
  const now = Date.now();
  const photo: Photo = { id: uid(), jobId: job.id, blob: processed.blob, thumb: processed.thumb, createdAt: now };
  const item: Item = {
    id: uid(),
    jobId: job.id,
    roomId: state.currentRoomId,
    photoId: photo.id,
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
  set((s) => ({ items: [...s.items, item], thumbs: { ...s.thumbs, [photo.id]: photo.thumb } }));
  pump();
  return item;
}

async function writeItem(item: Item) {
  await (await getDb()).put("items", item);
  set((s) => ({ items: s.items.map((i) => (i.id === item.id ? item : i)) }));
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
  set((s) => ({ items: [...s.items, item] }));
  return item;
}

export async function deleteItem(id: string) {
  const item = state.items.find((i) => i.id === id);
  if (!item) return;
  const db = await getDb();
  await db.delete("items", id);
  const photoStillUsed = item.photoId && state.items.some((i) => i.id !== id && i.photoId === item.photoId);
  if (item.photoId && !photoStillUsed) await db.delete("photos", item.photoId);
  set((s) => {
    const thumbs = { ...s.thumbs };
    if (item.photoId && !photoStillUsed) delete thumbs[item.photoId];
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
  set((s) => ({ items: s.items.filter((i) => !rest.some((r) => r.id === i.id)) }));
  await updateItem(keep.id, {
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

export async function deleteAllData() {
  const db = await getDb();
  await Promise.all((["jobs", "rooms", "items", "photos"] as const).map((s) => db.clear(s)));
  set({ jobs: [], rooms: [], items: [], thumbs: {}, currentJobId: null, currentRoomId: null });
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
    const next = state.items.find(
      (i) => i.status === "pending" && i.photoId && !inflight.has(i.id) && (backoff.get(i.id) ?? 0) <= now,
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

async function requestAnalysis(photoId: string): Promise<AnalyzeResponse> {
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
    const result = await requestAnalysis(item.photoId!);
    backoff.delete(item.id);
    const current = state.items.find((i) => i.id === item.id);
    if (!current) return;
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
    });
    const [first, ...others] = lines;
    // The room may have been changed while the photo was in flight; keep the user's choice.
    await writeItem(toItem(first, current));
    const extras = others.map((a, idx) => toItem(a, { ...current, id: uid(), createdAt: current.createdAt + idx + 1 }));
    if (extras.length) {
      const db = await getDb();
      const tx = db.transaction("items", "readwrite");
      for (const e of extras) await tx.store.put(e);
      await tx.done;
      set((s) => {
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
