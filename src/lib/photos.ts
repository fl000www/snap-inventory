"use client";

import { getPhotoBlob, getPreStartBlob } from "./store";
import {
  itemPhotoIds,
  type Item,
  type PreStartPhotoMeta,
  type Room,
  type RoomConfidence,
} from "./types";

export interface GalleryPhoto {
  photoId: string;
  /** Item(s) shown in this photo (a legacy multi-item photo can belong to several lines). */
  items: Item[];
  roomName: string | null;
  /** e.g. "001" or "001-2" */
  number: string;
  fileName: string;
  /** "prestart" for Pre-Start jobsite photos (items is empty). Missing = inventory photo. */
  kind?: "inventory" | "prestart";
  /** Pre-Start: optional caption / room note. */
  note?: string;
  /** Pre-Start: when the photo was taken. */
  takenAt?: number;
  /** Pre-Start: assigned room id (null/missing = unsorted). */
  roomId?: string | null;
  aiRoomConfidence?: RoomConfidence;
  aiRoomReason?: string;
  roomSource?: "ai" | "manual";
}

/** Filename-safe chunk: letters, digits and dashes only. */
export function sanitizeName(s: string, fallback: string) {
  const out = s
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^A-Za-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
  return out || fallback;
}

/**
 * Every photo of a job in report order: rooms in creation order, then items without a room,
 * items by capture time. Items with several photos get 001-1, 001-2, ...
 */
export function galleryPhotos(rooms: Room[], items: Item[]): GalleryPhoto[] {
  const roomName = (id: string | null) => rooms.find((r) => r.id === id)?.name ?? null;
  const order = new Map(rooms.map((r, i) => [r.id, i]));
  const rank = (i: Item) => (i.roomId && order.has(i.roomId) ? order.get(i.roomId)! : rooms.length);
  const sorted = [...items].sort((a, b) => rank(a) - rank(b) || a.createdAt - b.createdAt);

  const out: GalleryPhoto[] = [];
  const seen = new Map<string, GalleryPhoto>();
  let n = 0;
  for (const item of sorted) {
    const ids = itemPhotoIds(item).filter((p) => !seen.has(p));
    // Shared photo already listed under an earlier line: just tag this line onto it.
    for (const p of itemPhotoIds(item)) if (seen.has(p) && !ids.includes(p)) seen.get(p)!.items.push(item);
    if (!ids.length) continue;
    n++;
    const num = String(n).padStart(3, "0");
    const room = roomName(item.roomId);
    const known = item.status === "done" && item.name.trim();
    const base = `${sanitizeName(room ?? "", "NoRoom")}_${known ? sanitizeName(item.name, "photo") : "photo"}`;
    ids.forEach((photoId, k) => {
      const number = ids.length > 1 ? `${num}-${k + 1}` : num;
      const entry: GalleryPhoto = { photoId, items: [item], roomName: room, number, fileName: `${number}_${base}.jpg` };
      seen.set(photoId, entry);
      out.push(entry);
    });
  }
  return out;
}

export function isPreStart(p: Pick<GalleryPhoto, "kind">) {
  return p.kind === "prestart";
}

export function formatTakenAt(t: number | undefined) {
  if (!t) return "";
  return new Date(t).toLocaleString("en-CA", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

/** A job's Pre-Start photos in taken order, numbered PS-001, PS-002, ... Room names come from `rooms`. */
export function preStartGallery(list: PreStartPhotoMeta[], rooms: Room[] = []): GalleryPhoto[] {
  const roomName = (id: string | null | undefined) => (id ? (rooms.find((r) => r.id === id)?.name ?? null) : null);
  return [...list]
    .sort((a, b) => a.takenAt - b.takenAt || a.createdAt - b.createdAt)
    .map((p, i) => {
      const number = `PS-${String(i + 1).padStart(3, "0")}`;
      const room = roomName(p.roomId);
      const label = p.note ? sanitizeName(p.note, "pre-start") : room ? sanitizeName(room, "pre-start") : "pre-start";
      return {
        photoId: p.id,
        items: [],
        roomName: room,
        number,
        fileName: `${number}_${label}.jpg`,
        kind: "prestart" as const,
        note: p.note,
        takenAt: p.takenAt,
        roomId: room ? p.roomId : null,
        aiRoomConfidence: p.aiRoomConfidence,
        aiRoomReason: p.aiRoomReason,
        roomSource: p.roomSource,
      };
    });
}

export const UNSORTED_FOLDER = "Unsorted";

/** True when at least one Pre-Start photo in the list is assigned to a room. */
export function hasRoomAssignments(photos: GalleryPhoto[]) {
  return photos.some((p) => p.kind === "prestart" && !!p.roomName);
}

/**
 * ZIP folder for a Pre-Start photo: `Pre-Start/<Room>` (or `Pre-Start/Unsorted`) once any photo of the
 * job is sorted into a room; plain `Pre-Start` otherwise. `prefix` is an optional job folder.
 */
export function preStartZipFolder(p: GalleryPhoto, grouped: boolean, prefix = "") {
  const base = prefix ? `${prefix}/${PRESTART_FOLDER}` : PRESTART_FOLDER;
  if (!grouped || p.kind !== "prestart") return base;
  return `${base}/${sanitizeName(p.roomName ?? "", UNSORTED_FOLDER)}`;
}

export const PRESTART_FOLDER = "Pre-Start";

export async function photoFile(p: GalleryPhoto): Promise<File | null> {
  const blob = isPreStart(p) ? await getPreStartBlob(p.photoId) : await getPhotoBlob(p.photoId);
  return blob ? new File([blob], p.fileName, { type: blob.type || "image/jpeg" }) : null;
}

export async function buildPhotosZip(
  photos: GalleryPhoto[],
  onProgress?: (done: number, total: number) => void,
  /** Optional folder inside the ZIP for each photo (e.g. the job name). */
  folderFor?: (p: GalleryPhoto) => string,
) {
  const { zipSync } = await import("fflate");
  const entries: Record<string, [Uint8Array, { level: 0 }]> = {};
  let done = 0;
  for (const p of photos) {
    const blob = isPreStart(p) ? await getPreStartBlob(p.photoId) : await getPhotoBlob(p.photoId);
    const folder = folderFor?.(p);
    const path = folder ? `${folder}/${p.fileName}` : p.fileName;
    if (blob) entries[path] = [new Uint8Array(await blob.arrayBuffer()), { level: 0 }];
    onProgress?.(++done, photos.length);
  }
  const zipped = zipSync(entries);
  return new Blob([zipped as BlobPart], { type: "application/zip" });
}

export function isIOS() {
  if (typeof navigator === "undefined") return false;
  return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
}

export function canShareFiles(files: File[]) {
  try {
    return typeof navigator !== "undefined" && !!navigator.canShare && navigator.canShare({ files });
  } catch {
    return false;
  }
}

export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
