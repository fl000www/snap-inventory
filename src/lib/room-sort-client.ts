"use client";

import { useSyncExternalStore } from "react";
import { blobToDataUrl } from "./image";
import { loadAiSettings } from "./settings";
import { getPreStartBlob, getState, setPreStartAiRoom, type SortProgress } from "./store";
import type { PreStartPhotoMeta, Room } from "./types";

/* Progress of the running auto-sort (separate tiny store so the main store stays unchanged). */
let progress: SortProgress | null = null;
const listeners = new Set<() => void>();
function setProgress(p: SortProgress | null) {
  progress = p;
  listeners.forEach((l) => l());
}
export function useSortProgress(): SortProgress | null {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => progress,
    () => null,
  );
}

export interface SortRoomResponse {
  roomId: string | null;
  confidence: "high" | "medium" | "low";
  reason: string;
  source: string;
  referencesUsed?: number;
}

/** Rooms of a job in the order they were created (DocuSketch imports keep tour order). */
export function jobRooms(jobId: string): Room[] {
  return getState()
    .rooms.filter((r) => r.jobId === jobId)
    .sort((a, b) => a.createdAt - b.createdAt);
}

async function askSort(photo: PreStartPhotoMeta, rooms: Room[]): Promise<SortRoomResponse> {
  const blob = await getPreStartBlob(photo.id);
  if (!blob) throw new Error("Photo is missing");
  const image = await blobToDataUrl(blob);
  const ai = loadAiSettings();
  const res = await fetch("/api/sort-room", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      image,
      hint: photo.note || undefined,
      rooms: rooms.map((r) => ({
        id: r.id,
        name: r.name,
        floorLabel: r.floorLabel,
        referenceThumbs: r.referenceThumbs?.length ? r.referenceThumbs.slice(0, 2) : undefined,
      })),
      clientKey: ai.apiKey ? { provider: ai.provider, apiKey: ai.apiKey, model: ai.model || undefined } : undefined,
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || "Room sorting failed (" + res.status + ")"), { status: res.status });
  return data as SortRoomResponse;
}

export interface AutoSortResult {
  sorted: number;
  unsorted: number;
  failed: number;
  error?: string;
}

/**
 * Auto-sort a job's Pre-Start photos into its rooms with the vision AI.
 * By default only photos without a room are sorted; photos the user placed by hand are never changed.
 * mode "all" re-sorts every photo except manual placements.
 */
export async function autoSortPreStart(jobId: string, mode: "unsorted" | "all" = "unsorted"): Promise<AutoSortResult> {
  const out: AutoSortResult = { sorted: 0, unsorted: 0, failed: 0 };
  if (progress) return { ...out, error: "Auto-sort is already running." };
  const rooms = jobRooms(jobId);
  if (!rooms.length) return { ...out, error: "Add rooms first (import a DocuSketch link or add rooms to the job)." };
  const roomIds = new Set(rooms.map((r) => r.id));
  const photos = getState()
    .preStart.filter((p) => p.jobId === jobId)
    .filter((p) => p.roomSource !== "manual")
    .filter((p) => mode === "all" || !p.roomId || !roomIds.has(p.roomId))
    .sort((a, b) => a.takenAt - b.takenAt || a.createdAt - b.createdAt);
  if (!photos.length) return out;

  setProgress({ jobId, done: 0, total: photos.length });
  let next = 0;
  const worker = async () => {
    while (next < photos.length) {
      const p = photos[next++];
      try {
        const r = await askSort(p, rooms);
        // The user may have moved it by hand while the request was in flight.
        const now = getState().preStart.find((x) => x.id === p.id);
        if (!now || now.roomSource === "manual") continue;
        const roomId = r.roomId && roomIds.has(r.roomId) ? r.roomId : null;
        await setPreStartAiRoom(p.id, roomId, r.confidence, r.reason || "");
        if (roomId) out.sorted++;
        else out.unsorted++;
      } catch (err) {
        out.failed++;
        out.error ??= (err as Error).message;
        // A rejected key or missing rooms won't fix itself: stop early.
        if ([400, 401, 403, 502].includes((err as { status?: number }).status ?? 0)) next = photos.length;
      } finally {
        setProgress(progress ? { ...progress, done: Math.min(progress.total, progress.done + 1) } : null);
      }
    }
  };
  try {
    await Promise.all([worker(), worker()]);
  } finally {
    setProgress(null);
  }
  return out;
}

const autoQueue = new Set<string>();
let autoTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * Queue newly added Pre-Start photos for auto-sort when the job has rooms.
 * Debounced so a batch import becomes one run. Failures are silent (the user can tap Auto-sort rooms).
 */
export function queueAutoSort(jobId: string) {
  if (typeof window === "undefined" || !navigator.onLine) return;
  // Only auto-sort in the background for jobs whose rooms came from a DocuSketch tour (those rooms have
  // reference images to match against). Other jobs sort only when the user taps "Auto-sort rooms".
  if (!getState().jobs.find((j) => j.id === jobId)?.docuSketchTourId) return;
  if (!getState().rooms.some((r) => r.jobId === jobId)) return;
  autoQueue.add(jobId);
  if (autoTimer) clearTimeout(autoTimer);
  autoTimer = setTimeout(async () => {
    autoTimer = null;
    const ids = [...autoQueue];
    autoQueue.clear();
    for (const id of ids) {
      if (progress) {
        autoQueue.add(id);
        continue;
      }
      try {
        await autoSortPreStart(id, "unsorted");
      } catch {}
    }
    if (autoQueue.size) queueAutoSort([...autoQueue][0]);
  }, 1500);
}
