"use client";

import { decode, sizeOf, toBlob, type Drawable } from "../image";
import type { MarkupShape } from "../types";

/** Long edge of an uploaded job photo. Sharp enough for reports, ~250–500 KB as JPEG. */
const PHOTO_MAX = 1920;
const PHOTO_QUALITY = 0.78;
const THUMB_MAX = 320;

export interface ProcessedJobPhoto {
  blob: Blob;
  thumb: string;
  width: number;
  height: number;
}

export function formatStamp(ts: number) {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function scaled(src: Drawable, max: number) {
  const { w, h } = sizeOf(src);
  const scale = Math.min(1, max / Math.max(w, h));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  const ctx = canvas.getContext("2d")!;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(src, 0, 0, canvas.width, canvas.height);
  return canvas;
}

/** Date/time and address in the bottom-right corner, on a translucent plate so it reads on any photo. */
export function drawWatermark(canvas: HTMLCanvasElement, lines: string[]) {
  const text = lines.map((l) => l.trim()).filter(Boolean);
  if (!text.length) return;
  const ctx = canvas.getContext("2d")!;
  const size = Math.max(14, Math.round(Math.min(canvas.width, canvas.height) * 0.032));
  const pad = Math.round(size * 0.55);
  const lineH = Math.round(size * 1.25);
  ctx.font = `600 ${size}px -apple-system, "Helvetica Neue", Helvetica, Arial, sans-serif`;
  const maxW = canvas.width * 0.9 - pad * 2;
  const fit = text.map((l) => {
    if (ctx.measureText(l).width <= maxW) return l;
    let s = l;
    while (s.length > 1 && ctx.measureText(s + "…").width > maxW) s = s.slice(0, -1);
    return s + "…";
  });
  const boxW = Math.max(...fit.map((l) => ctx.measureText(l).width)) + pad * 2;
  const boxH = lineH * fit.length + pad * 2 - (lineH - size);
  const margin = Math.round(size * 0.6);
  const x = canvas.width - boxW - margin;
  const y = canvas.height - boxH - margin;
  ctx.fillStyle = "rgba(0,0,0,0.55)";
  ctx.beginPath();
  const r = Math.round(size * 0.35);
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + boxW, y, x + boxW, y + boxH, r);
  ctx.arcTo(x + boxW, y + boxH, x, y + boxH, r);
  ctx.arcTo(x, y + boxH, x, y, r);
  ctx.arcTo(x, y, x + boxW, y, r);
  ctx.fill();
  ctx.fillStyle = "#fff";
  ctx.textBaseline = "top";
  ctx.textAlign = "right";
  fit.forEach((l, i) => ctx.fillText(l, canvas.width - margin - pad, y + pad + i * lineH));
}

/** Resize, optionally stamp, and compress on the phone. Nothing is written to the camera roll. */
export async function processJobPhoto(
  source: Blob | HTMLCanvasElement,
  opts: { watermark: string[] | null },
): Promise<ProcessedJobPhoto> {
  const drawable = source instanceof Blob ? await decode(source) : source;
  const canvas = scaled(drawable, PHOTO_MAX);
  if (drawable instanceof ImageBitmap) drawable.close();
  if (opts.watermark) drawWatermark(canvas, opts.watermark);
  const blob = await toBlob(canvas, PHOTO_QUALITY);
  const thumb = scaled(canvas, THUMB_MAX).toDataURL("image/jpeg", 0.7);
  return { blob, thumb, width: canvas.width, height: canvas.height };
}

export function drawShapes(ctx: CanvasRenderingContext2D, shapes: MarkupShape[], w: number, h: number) {
  const lw = Math.max(3, Math.round(Math.min(w, h) * 0.008));
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  for (const s of shapes) {
    ctx.strokeStyle = s.color;
    ctx.fillStyle = s.color;
    ctx.lineWidth = lw;
    // Dark halo keeps yellow/white marks visible on bright surfaces.
    ctx.shadowColor = "rgba(0,0,0,0.45)";
    ctx.shadowBlur = lw;
    const pts = s.points.map(([px, py]) => [px * w, py * h] as const);
    if (!pts.length) continue;
    if (s.tool === "pen") {
      ctx.beginPath();
      ctx.moveTo(pts[0][0], pts[0][1]);
      for (const [x, y] of pts.slice(1)) ctx.lineTo(x, y);
      if (pts.length === 1) ctx.lineTo(pts[0][0] + 0.1, pts[0][1]);
      ctx.stroke();
    } else if (s.tool === "circle" && pts.length > 1) {
      const [[x1, y1], [x2, y2]] = [pts[0], pts[pts.length - 1]];
      ctx.beginPath();
      ctx.ellipse((x1 + x2) / 2, (y1 + y2) / 2, Math.max(2, Math.abs(x2 - x1) / 2), Math.max(2, Math.abs(y2 - y1) / 2), 0, 0, Math.PI * 2);
      ctx.stroke();
    } else if (s.tool === "arrow" && pts.length > 1) {
      const [[x1, y1], [x2, y2]] = [pts[0], pts[pts.length - 1]];
      const angle = Math.atan2(y2 - y1, x2 - x1);
      const head = lw * 5;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(x2, y2);
      ctx.lineTo(x2 - head * Math.cos(angle - Math.PI / 7), y2 - head * Math.sin(angle - Math.PI / 7));
      ctx.lineTo(x2 - head * Math.cos(angle + Math.PI / 7), y2 - head * Math.sin(angle + Math.PI / 7));
      ctx.closePath();
      ctx.fill();
    }
  }
  ctx.shadowBlur = 0;
  ctx.shadowColor = "transparent";
}

/** Draw the markup onto a copy of the original photo and compress it for upload. */
export async function renderAnnotated(original: Blob, shapes: MarkupShape[]) {
  const img = await decode(original);
  const canvas = scaled(img, PHOTO_MAX);
  if (img instanceof ImageBitmap) img.close();
  drawShapes(canvas.getContext("2d")!, shapes, canvas.width, canvas.height);
  const blob = await toBlob(canvas, PHOTO_QUALITY);
  const thumb = scaled(canvas, THUMB_MAX).toDataURL("image/jpeg", 0.7);
  return { blob, thumb };
}
