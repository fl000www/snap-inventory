"use client";

import { decode, sizeOf } from "../image";
import { prettyDate, slug } from "../format";
import { sanitizeName } from "../photos";
import { PHOTO_STAGES, STAGE_LABEL, type Job, type JobPhoto, type PhotoStage, type Room } from "../types";
import { formatStamp } from "./image";
import { getJobPhotoBlob } from "./store";

export interface JobPhotoGroup {
  roomName: string;
  stages: { stage: PhotoStage; photos: JobPhoto[] }[];
}

/** Rooms in creation order (photos without a room last), stages Before → After, photos by time. */
export function groupJobPhotos(rooms: Room[], photos: JobPhoto[]): JobPhotoGroup[] {
  const live = photos.filter((p) => !p.deleted);
  const buckets: { roomId: string | null; roomName: string }[] = [
    ...rooms.map((r) => ({ roomId: r.id as string | null, roomName: r.name })),
    { roomId: null, roomName: rooms.length ? "No room" : "All photos" },
  ];
  const known = new Set(rooms.map((r) => r.id));
  return buckets
    .map(({ roomId, roomName }) => {
      const inRoom = live.filter((p) => (roomId === null ? !p.roomId || !known.has(p.roomId) : p.roomId === roomId));
      return {
        roomName,
        stages: PHOTO_STAGES.map((stage) => ({
          stage,
          photos: inRoom.filter((p) => p.stage === stage).sort((a, b) => a.takenAt - b.takenAt),
        })).filter((s) => s.photos.length),
      };
    })
    .filter((g) => g.stages.length);
}

async function pdfImage(photo: JobPhoto): Promise<{ data: string; w: number; h: number; preview: boolean }> {
  const blob = await getJobPhotoBlob(photo.id).catch(() => null);
  if (blob) {
    try {
      const img = await decode(blob);
      const { w, h } = sizeOf(img);
      const scale = Math.min(1, 1400 / Math.max(w, h));
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(w * scale);
      canvas.height = Math.round(h * scale);
      canvas.getContext("2d")!.drawImage(img, 0, 0, canvas.width, canvas.height);
      if (img instanceof ImageBitmap) img.close();
      return { data: canvas.toDataURL("image/jpeg", 0.8), w: canvas.width, h: canvas.height, preview: false };
    } catch {}
  }
  return { data: photo.thumb, w: photo.width, h: photo.height, preview: true };
}

export async function buildJobPhotoPdf(
  job: Job,
  rooms: Room[],
  photos: JobPhoto[],
  onProgress?: (done: number, total: number) => void,
) {
  const { jsPDF } = await import("jspdf");
  const doc = new jsPDF({ unit: "pt", format: "letter" });
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const margin = 36;
  const gap = 16;
  const colW = (pageW - margin * 2 - gap) / 2;
  const imgH = colW * 0.75;
  const accent: [number, number, number] = [234, 88, 12];
  const groups = groupJobPhotos(rooms, photos);
  const total = groups.reduce((n, g) => n + g.stages.reduce((m, s) => m + s.photos.length, 0), 0);
  const all = groups.flatMap((g) => g.stages.flatMap((s) => s.photos));
  const first = all.length ? Math.min(...all.map((p) => p.takenAt)) : null;
  const last = all.length ? Math.max(...all.map((p) => p.takenAt)) : null;

  doc.setFillColor(...accent);
  doc.rect(0, 0, pageW, 6, "F");
  doc.setFont("helvetica", "bold");
  doc.setFontSize(20);
  doc.setTextColor(20);
  doc.text("Before & After Photo Report", margin, 48);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(10);
  doc.setTextColor(90);
  doc.text(`Generated ${new Date().toLocaleString("en-CA")}`, pageW - margin, 48, { align: "right" });
  doc.setTextColor(20);
  doc.setFontSize(11);
  const info: [string, string][] = [
    ["Job", job.name],
    ["Address", job.address || "—"],
    ["Job date", prettyDate(job.date)],
    ["Photos", first && last ? `${total} · ${formatStamp(first)} to ${formatStamp(last)}` : String(total)],
  ];
  let y = 74;
  for (const [k, v] of info) {
    doc.setFont("helvetica", "bold");
    doc.text(`${k}:`, margin, y);
    doc.setFont("helvetica", "normal");
    doc.text(doc.splitTextToSize(v, pageW - margin * 2 - 70)[0] ?? "", margin + 70, y);
    y += 16;
  }
  y += 8;

  const ensure = (need: number) => {
    if (y + need > pageH - 40) {
      doc.addPage();
      y = 48;
      return true;
    }
    return false;
  };

  let done = 0;
  let number = 0;
  for (const group of groups) {
    ensure(28 + 18 + imgH + 40);
    doc.setFillColor(40, 40, 40);
    doc.rect(margin, y, pageW - margin * 2, 24, "F");
    doc.setFont("helvetica", "bold");
    doc.setFontSize(13);
    doc.setTextColor(255);
    doc.text(group.roomName, margin + 8, y + 16);
    doc.setTextColor(20);
    y += 34;
    for (const { stage, photos: list } of group.stages) {
      ensure(18 + imgH + 40);
      doc.setFont("helvetica", "bold");
      doc.setFontSize(11.5);
      doc.setTextColor(...accent);
      doc.text(`${STAGE_LABEL[stage]} (${list.length})`, margin, y + 10);
      doc.setTextColor(20);
      y += 20;
      for (let i = 0; i < list.length; i += 2) {
        const row = list.slice(i, i + 2);
        const cells = await Promise.all(row.map(pdfImage));
        const captions = row.map((p) => {
          doc.setFontSize(9);
          const note = p.note.trim() ? (doc.splitTextToSize(`Note: ${p.note.trim()}`, colW) as string[]).slice(0, 8) : [];
          return { note };
        });
        const capH = 14 + Math.max(...captions.map((c) => c.note.length)) * 11;
        if (ensure(imgH + capH + 12)) {
          doc.setFont("helvetica", "bold");
          doc.setFontSize(9);
          doc.setTextColor(120);
          doc.text(`${group.roomName} · ${STAGE_LABEL[stage]} (continued)`, margin, y);
          doc.setTextColor(20);
          y += 12;
        }
        row.forEach((p, k) => {
          number++;
          const x = margin + k * (colW + gap);
          const c = cells[k];
          const fit = Math.min(colW / c.w, imgH / c.h);
          const w = c.w * fit;
          const h = c.h * fit;
          doc.setFillColor(242, 242, 242);
          doc.rect(x, y, colW, imgH, "F");
          doc.addImage(c.data, "JPEG", x + (colW - w) / 2, y + (imgH - h) / 2, w, h);
          doc.setFont("helvetica", "bold");
          doc.setFontSize(9);
          const flags = [p.markup?.length ? "marked up" : "", c.preview ? "preview only" : ""].filter(Boolean).join(", ");
          doc.text(`#${number} · ${formatStamp(p.takenAt)}${flags ? ` · ${flags}` : ""}`, x, y + imgH + 12);
          doc.setFont("helvetica", "normal");
          doc.text(captions[k].note, x, y + imgH + 24);
          onProgress?.(++done, total);
        });
        y += imgH + capH + 14;
      }
      y += 4;
    }
    y += 6;
  }
  if (!total) {
    doc.setFontSize(11);
    doc.text("No photos in this job yet.", margin, y + 10);
  }

  const pages = doc.getNumberOfPages();
  for (let p = 1; p <= pages; p++) {
    doc.setPage(p);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.setTextColor(120);
    doc.text(`${job.name}${job.address ? ` · ${job.address}` : ""}`, margin, pageH - 20);
    doc.text(`Page ${p} of ${pages}`, pageW - margin, pageH - 20, { align: "right" });
  }
  return doc.output("blob");
}

function csvCell(v: string | number) {
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** ZIP with Room/Stage folders and a notes CSV. Photos that can't be fetched (offline) are listed as missing. */
export async function buildJobPhotoZip(
  job: Job,
  rooms: Room[],
  photos: JobPhoto[],
  onProgress?: (done: number, total: number) => void,
) {
  const { zipSync, strToU8 } = await import("fflate");
  const root = sanitizeName(job.name, "Job");
  const entries: Record<string, [Uint8Array, { level: 0 | 6 }]> = {};
  const rows: (string | number)[][] = [["File", "Room", "Stage", "Taken", "Note", "Marked up"]];
  const missing: string[] = [];
  const groups = groupJobPhotos(rooms, photos);
  const total = groups.reduce((n, g) => n + g.stages.reduce((m, s) => m + s.photos.length, 0), 0);
  let done = 0;
  for (const [gi, g] of groups.entries()) {
    const roomDir = `${String(gi + 1).padStart(2, "0")}-${sanitizeName(g.roomName, "Room")}`;
    for (const { stage, photos: list } of g.stages) {
      const stageDir = `${PHOTO_STAGES.indexOf(stage) + 1}-${sanitizeName(STAGE_LABEL[stage], stage)}`;
      for (const [i, p] of list.entries()) {
        const stamp = formatStamp(p.takenAt).replace(/[: ]/g, (c) => (c === " " ? "_" : ""));
        const file = `${roomDir}/${stageDir}/${String(i + 1).padStart(3, "0")}_${stamp}.jpg`;
        const blob = await getJobPhotoBlob(p.id).catch(() => null);
        if (blob) entries[`${root}/${file}`] = [new Uint8Array(await blob.arrayBuffer()), { level: 0 }];
        else missing.push(file);
        rows.push([blob ? file : `${file} (missing)`, g.roomName, STAGE_LABEL[stage], formatStamp(p.takenAt), p.note, p.markup?.length ? "yes" : ""]);
        onProgress?.(++done, total);
      }
    }
  }
  entries[`${root}/photo-notes.csv`] = [strToU8("\ufeff" + rows.map((r) => r.map(csvCell).join(",")).join("\r\n")), { level: 6 }];
  const zipped = zipSync(entries);
  return { blob: new Blob([zipped as BlobPart], { type: "application/zip" }), missing };
}

export const reportFileName = (job: Job, ext: "pdf" | "zip") => `${slug(job.name)}-photos.${ext}`;
