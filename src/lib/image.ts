const ANALYSIS_MAX = 1280;
const THUMB_MAX = 320;

type Drawable = ImageBitmap | HTMLImageElement | HTMLVideoElement | HTMLCanvasElement;

function sizeOf(src: Drawable) {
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

function toBlob(canvas: HTMLCanvasElement, quality: number) {
  return new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Could not encode image"))), "image/jpeg", quality),
  );
}

async function decode(file: Blob): Promise<Drawable> {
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
