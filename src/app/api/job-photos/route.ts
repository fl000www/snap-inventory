import { connection } from "next/server";
import { authorized, cleanMeta, getStorage, isPhotoId, photoKey, storageKind, tokenRequired } from "@/lib/job-photos/storage";

/** Vercel Functions accept request bodies up to 4.5 MB; photos are compressed on the phone well below this. */
const MAX_PHOTO_BYTES = 4_000_000;

export async function GET(req: Request) {
  await connection();
  return Response.json({
    storage: storageKind(),
    tokenRequired: tokenRequired(),
    authorized: authorized(req),
  });
}

function text(v: FormDataEntryValue | null, max: number) {
  return typeof v === "string" ? v.slice(0, max) : "";
}

/**
 * Upload one photo (multipart: `file`, `variant`, `meta`). Idempotent per photo id and variant, so the
 * phone can safely retry after a dropped connection. Responds only after the file is stored.
 */
export async function POST(req: Request) {
  if (!authorized(req)) return Response.json({ error: "Wrong or missing crew upload code" }, { status: 401 });
  const storage = getStorage();
  if (!storage) {
    return Response.json({ error: "Photo storage isn't set up on the server. Connect a Vercel Blob store." }, { status: 503 });
  }
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return Response.json({ error: "Invalid upload" }, { status: 400 });
  }
  const file = form.get("file");
  const variant = form.get("variant") === "annotated" ? "annotated" : "original";
  let meta: Record<string, unknown>;
  try {
    meta = JSON.parse(text(form.get("meta"), 20_000) || "{}");
  } catch {
    return Response.json({ error: "Invalid metadata" }, { status: 400 });
  }
  const id = String(meta.id ?? "");
  if (!isPhotoId(id)) return Response.json({ error: "Invalid photo id" }, { status: 400 });
  if (!(file instanceof Blob) || file.size === 0) return Response.json({ error: "Missing photo" }, { status: 400 });
  if (file.size > MAX_PHOTO_BYTES) return Response.json({ error: "Photo is too large" }, { status: 413 });
  if (file.type && file.type !== "image/jpeg") return Response.json({ error: "Photos must be JPEG" }, { status: 415 });

  try {
    await storage.put(photoKey(id, `${variant}.jpg`), file, "image/jpeg");
    await storage.put(photoKey(id, "meta.json"), JSON.stringify(cleanMeta(meta, variant)), "application/json");
  } catch (err) {
    console.error("job photo upload failed", err);
    return Response.json({ error: "Couldn't store the photo. Try again." }, { status: 502 });
  }
  return Response.json({ ok: true, id, variant, storage: storage.kind });
}
