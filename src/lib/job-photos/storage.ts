import "server-only";
import { mkdir, readFile, rm, rmdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { PHOTO_STAGES } from "@/lib/types";

/*
 * Server-side storage for Job Photos. Objects live under job-photos/<photoId>/:
 *   original.jpg   compressed photo as captured (with watermark if enabled)
 *   annotated.jpg  same photo with markup drawn on, when the crew marked it up
 *   meta.json      job, room, stage, time and note
 *
 * Vercel Blob (private store) is used when the project has a Blob store connected. Otherwise files
 * go to the local disk (JOB_PHOTOS_DIR, default .data/job-photos), which suits `next start` on a
 * server you control. Vercel's filesystem is read-only and ephemeral, so there it reports "none".
 */

export type StorageKind = "blob" | "disk" | "none";

export interface StoredObject {
  body: ReadableStream<Uint8Array> | Uint8Array;
  contentType: string;
}

export interface PhotoStorage {
  kind: StorageKind;
  put(key: string, body: Blob | string, contentType: string): Promise<void>;
  get(key: string): Promise<StoredObject | null>;
  del(keys: string[]): Promise<void>;
}

export function storageKind(): StorageKind {
  const forced = process.env.JOB_PHOTOS_STORAGE;
  if (forced === "blob" || forced === "disk") return forced;
  if (process.env.BLOB_READ_WRITE_TOKEN || process.env.BLOB_STORE_ID) return "blob";
  if (process.env.VERCEL) return "none";
  return "disk";
}

const blobStorage: PhotoStorage = {
  kind: "blob",
  async put(key, body, contentType) {
    const { put } = await import("@vercel/blob");
    await put(key, body, { access: "private", contentType, addRandomSuffix: false, allowOverwrite: true });
  },
  async get(key) {
    const { get } = await import("@vercel/blob");
    const res = await get(key, { access: "private", useCache: false }).catch(() => null);
    if (!res || res.statusCode !== 200) return null;
    return { body: res.stream, contentType: res.blob.contentType };
  },
  async del(keys) {
    const { del } = await import("@vercel/blob");
    await del(keys).catch(() => {});
  },
};

function diskRoot() {
  // Runtime data, not source: keep Turbopack from tracing the project into the function bundle.
  return path.resolve(/* turbopackIgnore: true */ process.env.JOB_PHOTOS_DIR || path.join(process.cwd(), ".data"));
}

function diskPath(key: string) {
  const root = diskRoot();
  const full = path.resolve(/* turbopackIgnore: true */ root, key);
  if (!full.startsWith(root + path.sep)) throw new Error("Invalid key");
  return full;
}

const CONTENT_TYPES: Record<string, string> = { ".jpg": "image/jpeg", ".json": "application/json" };

const diskStorage: PhotoStorage = {
  kind: "disk",
  async put(key, body) {
    const file = diskPath(key);
    await mkdir(/* turbopackIgnore: true */ path.dirname(file), { recursive: true });
    const data = typeof body === "string" ? body : new Uint8Array(await body.arrayBuffer());
    await writeFile(/* turbopackIgnore: true */ file, data);
  },
  async get(key) {
    try {
      const data = await readFile(/* turbopackIgnore: true */ diskPath(key));
      return { body: new Uint8Array(data), contentType: CONTENT_TYPES[path.extname(key)] ?? "application/octet-stream" };
    } catch {
      return null;
    }
  },
  async del(keys) {
    await Promise.all(keys.map((k) => rm(/* turbopackIgnore: true */ diskPath(k), { force: true })));
    const dirs = new Set(keys.map((k) => path.dirname(diskPath(k))));
    // rmdir only succeeds on an empty folder, so a photo's other files are never touched.
    await Promise.all([...dirs].map((d) => rmdir(/* turbopackIgnore: true */ d).catch(() => {})));
  },
};

export function getStorage(): PhotoStorage | null {
  const kind = storageKind();
  if (kind === "blob") return blobStorage;
  if (kind === "disk") return diskStorage;
  return null;
}

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isPhotoId(id: string) {
  return ID.test(id);
}

export const photoKey = (id: string, file: "original.jpg" | "annotated.jpg" | "meta.json") => `job-photos/${id}/${file}`;

/** When JOB_PHOTOS_TOKEN is set, every request must send it in the x-job-photos-token header. */
export function authorized(req: Request) {
  const token = process.env.JOB_PHOTOS_TOKEN;
  if (!token) return true;
  const sent = req.headers.get("x-job-photos-token") ?? "";
  if (sent.length !== token.length) return false;
  let diff = 0;
  for (let i = 0; i < token.length; i++) diff |= token.charCodeAt(i) ^ sent.charCodeAt(i);
  return diff === 0;
}

export const tokenRequired = () => Boolean(process.env.JOB_PHOTOS_TOKEN);

/** Whitelists and bounds the metadata saved next to each photo. */
export function cleanMeta(meta: Record<string, unknown>, variant?: string) {
  const stage = PHOTO_STAGES.includes(meta.stage as (typeof PHOTO_STAGES)[number]) ? meta.stage : "before";
  return {
    id: String(meta.id),
    jobId: String(meta.jobId ?? "").slice(0, 64),
    jobName: String(meta.jobName ?? "").slice(0, 200),
    jobAddress: String(meta.jobAddress ?? "").slice(0, 300),
    roomName: String(meta.roomName ?? "").slice(0, 120),
    stage,
    takenAt: Number(meta.takenAt) || Date.now(),
    note: String(meta.note ?? "").slice(0, 4000),
    width: Number(meta.width) || null,
    height: Number(meta.height) || null,
    watermark: Boolean(meta.watermark),
    annotated: variant === "annotated" || Boolean(meta.annotated),
    updatedAt: Date.now(),
  };
}
