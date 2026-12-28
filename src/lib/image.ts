const ANALYSIS_MAX = 1280;
const THUMB_MAX = 320;

export type Drawable = ImageBitmap | HTMLImageElement | HTMLVideoElement | HTMLCanvasElement;

export function sizeOf(src: Drawable) {
  if (src instanceof HTMLVideoElement) return { w: src.videoWidth, h: src.videoHeight };
  if (src instanceof HTMLImageElement) return { w: src.naturalWidth, h: src.naturalHeight };
  return { w: src.width, h: src.height };
}

function draw(src: Drawable, max: number) {
  const { w, h } = sizeOf(src);
  const scale = Math.min(1, max / Math.max(w, h));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  const ctx = canvas.getContext("2d")!;
  ctx.drawImage(src, 0, 0, canvas.width, canvas.height);
  return canvas;
}

export function toBlob(canvas: HTMLCanvasElement, quality: number) {
  return new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Could not encode image"))), "image/jpeg", quality),
  );
}

const isHeic = (file: Blob) =>
  /image\/hei[cf]/i.test(file.type) || /\.hei[cf]$/i.test((file as File).name ?? "");

export async function decode(file: Blob): Promise<Drawable> {
  try {
    return await decodeAny(file);
  } catch (err) {
    if (isHeic(file)) {
      throw new Error("HEIC photo can't be opened in this browser. Set the camera to \"Most Compatible\" (JPEG) or import from Safari/Photos.");
    }
    throw err;
  }
}

async function decodeAny(file: Blob): Promise<Drawable> {
  if ("createImageBitmap" in window) {
    try {
      return await createImageBitmap(file, { imageOrientation: "from-image" });
    } catch {
      // Older Safari rejects the options bag or some HEIC files; fall back to <img>.
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

export interface ProcessedImage {
  blob: Blob;
  thumb: string;
}

export async function processImage(source: Blob | HTMLCanvasElement): Promise<ProcessedImage> {
  const drawable = source instanceof Blob ? await decode(source) : source;
  const full = draw(drawable, ANALYSIS_MAX);
  const blob = await toBlob(full, 0.82);
  const thumb = draw(full, THUMB_MAX).toDataURL("image/jpeg", 0.72);
  if (drawable instanceof ImageBitmap) drawable.close();
  return { blob, thumb };
}

export function blobToDataUrl(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/** Grab the current video frame synchronously so the shot matches the moment the shutter was tapped. */
export function grabFrame(video: HTMLVideoElement) {
  return draw(video, 2048);
}

/* ---------------- Import ordering (EXIF capture date) ---------------- */

/** Reads EXIF DateTimeOriginal (or DateTime) from a JPEG. Returns epoch ms or null. */
export async function readExifDate(file: Blob): Promise<number | null> {
  try {
    const buf = new DataView(await file.slice(0, 256 * 1024).arrayBuffer());
    if (buf.byteLength < 4 || buf.getUint16(0) !== 0xffd8) return null;
    let off = 2;
    while (off + 4 <= buf.byteLength) {
      const marker = buf.getUint16(off);
      const len = buf.getUint16(off + 2);
      if (marker === 0xffe1 && off + 10 <= buf.byteLength && buf.getUint32(off + 4) === 0x45786966) {
        return parseTiffDate(buf, off + 10);
      }
      if ((marker & 0xff00) !== 0xff00 || marker === 0xffda) return null;
      off += 2 + len;
    }
  } catch {}
  return null;
}

function parseTiffDate(v: DataView, tiff: number): number | null {
  const little = v.getUint16(tiff) === 0x4949;
  const u16 = (o: number) => v.getUint16(o, little);
  const u32 = (o: number) => v.getUint32(o, little);
  const readAscii = (o: number, n: number) => {
    let s = "";
    for (let i = 0; i < n && o + i < v.byteLength; i++) {
      const c = v.getUint8(o + i);
      if (!c) break;
      s += String.fromCharCode(c);
    }
    return s;
  };
  const scan = (ifd: number) => {
    const out: Record<number, number> = {};
    if (ifd + 2 > v.byteLength) return out;
    const n = u16(ifd);
    for (let i = 0; i < n; i++) {
      const e = ifd + 2 + i * 12;
      if (e + 12 > v.byteLength) break;
      out[u16(e)] = e;
    }
    return out;
  };
  const dateAt = (entry: number | undefined) => {
    if (entry == null) return null;
    const s = readAscii(tiff + u32(entry + 8), 19);
    const m = s.match(/^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})/);
    if (!m) return null;
    const t = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime();
    return Number.isFinite(t) ? t : null;
  };
  const ifd0 = scan(tiff + u32(tiff + 4));
  const exifPtr = ifd0[0x8769];
  if (exifPtr != null) {
    const exif = scan(tiff + u32(exifPtr + 8));
    const d = dateAt(exif[0x9003]) ?? dateAt(exif[0x9004]);
    if (d) return d;
  }
  return dateAt(ifd0[0x0132]);
}

/** Oldest first, by EXIF capture date when present, else the file's modified time. Stable for ties. */
export async function orderImportFiles(files: File[]): Promise<File[]> {
  const keyed = await Promise.all(
    files.map(async (f, idx) => ({ f, idx, t: (await readExifDate(f)) ?? f.lastModified ?? 0 })),
  );
  return keyed.sort((a, b) => a.t - b.t || a.idx - b.idx).map((k) => k.f);
}
