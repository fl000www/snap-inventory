"use client";

import { lineNew, lineUsed, money, prettyDate, slug, totals } from "./format";
import { DISPOSITION_LABEL, itemDisposition, itemPhotoIds, type Disposition, type Item, type Job, type Room } from "./types";

export interface ReportData {
  job: Job;
  rooms: Room[];
  items: Item[];
  thumbs: Record<string, string>;
  /** Defaults to the job's setting (on unless switched off). */
  includePrices?: boolean;
  /** Pre-Start jobsite photos, shown in their own PDF section. Never counted as inventory. */
  preStart?: PreStartReportPhoto[];
}

export interface PreStartReportPhoto {
  thumb: string;
  takenAt: number;
  note: string;
  /** Room the photo was sorted into. Missing/null = unsorted. */
  roomName?: string | null;
}

export const pricesOn = (data: Pick<ReportData, "job" | "includePrices">) =>
  data.includePrices ?? data.job.includePrices !== false;

interface Group {
  name: string;
  items: Item[];
}

/** Rooms in creation order, then items without a room. Only analyzed lines are exported. */
export function groupByRoom({ rooms, items }: Pick<ReportData, "rooms" | "items">): Group[] {
  const done = items.filter((i) => i.status === "done");
  const groups: Group[] = rooms
    .map((r) => ({ name: r.name, items: done.filter((i) => i.roomId === r.id) }))
    .filter((g) => g.items.length);
  const unassigned = done.filter((i) => !i.roomId || !rooms.some((r) => r.id === i.roomId));
  if (unassigned.length) groups.push({ name: rooms.length ? "Unassigned" : "All items", items: unassigned });
  return groups;
}

function download(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

const HEADERS = [
  "Room",
  "Item",
  "Description",
  "Category",
  "Qty",
  "Used value / unit (CAD)",
  "Used value total (CAD)",
  "Original price / unit (CAD)",
  "Original price total (CAD)",
];

function headers(data: ReportData) {
  const base = pricesOn(data) ? HEADERS : HEADERS.slice(0, 5);
  return [...base, "Status"];
}

function statusLabel(i: Item) {
  return DISPOSITION_LABEL[itemDisposition(i)];
}

function dispositionTotals(items: Item[], d: Disposition) {
  const list = items.filter((i) => i.status === "done" && itemDisposition(i) === d);
  const t = totals(list);
  return { lines: list.length, units: t.count, used: t.used, original: t.original };
}

function rows(data: ReportData) {
  const priced = pricesOn(data);
  return groupByRoom(data).flatMap((g) =>
    g.items.map((i) => [
      g.name,
      i.name,
      i.description,
      i.category,
      i.quantity,
      ...(priced ? [i.usedValue ?? 0, lineUsed(i), i.newValue ?? 0, lineNew(i)] : []),
      statusLabel(i),
    ]),
  );
}

function dispositionRows(data: ReportData): (string | number)[][] {
  const priced = pricesOn(data);
  const done = data.items.filter((i) => i.status === "done");
  return (["disposed", "saved"] as Disposition[]).map((d) => {
    const t = dispositionTotals(done, d);
    const label = d === "disposed" ? "TOTAL DISPOSED" : "TOTAL SAVED BY CLIENT";
    return priced ? [label, "", "", "", t.units, "", t.used, "", t.original, `${t.lines} lines`] : [label, "", "", "", t.units, `${t.lines} lines`];
  });
}

function totalRow(data: ReportData) {
  const t = totals(data.items);
  return pricesOn(data) ? ["GRAND TOTAL", "", "", "", t.count, "", t.used, "", t.original, ""] : ["GRAND TOTAL", "", "", "", t.count, ""];
}

function csvCell(v: string | number) {
  const s = String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function buildCsv(data: ReportData) {
  const lines = [headers(data), ...rows(data), totalRow(data), ...dispositionRows(data)];
  return "\uFEFF" + lines.map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

export function exportCsv(data: ReportData) {
  download(new Blob([buildCsv(data)], { type: "text/csv;charset=utf-8" }), `${slug(data.job.name)}-inventory.csv`);
}

export async function exportXlsx(data: ReportData) {
  const XLSX = await import("xlsx");
  const priced = pricesOn(data);
  const aoa: (string | number)[][] = [
    ["Contents Inventory"],
    ["Job", data.job.name],
    ["Address", data.job.address],
    ["Date", data.job.date],
    [],
    headers(data),
    ...rows(data),
    totalRow(data),
    ...dispositionRows(data),
  ];
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws["!cols"] = [...(priced ? [16, 28, 50, 18, 6, 14, 14, 14, 14] : [16, 28, 50, 18, 6]), 16].map((wch) => ({ wch }));
  const firstData = 7;
  const last = aoa.length;
  for (let r = firstData; r <= (priced ? last : 0); r++) {
    for (const c of ["F", "G", "H", "I"]) {
      const cell = ws[`${c}${r}`];
      if (cell && typeof cell.v === "number") cell.z = '"$"#,##0.00';
    }
  }
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Inventory");
  const out = XLSX.write(wb, { type: "array", bookType: "xlsx" });
  download(
    new Blob([out], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }),
    `${slug(data.job.name)}-inventory.xlsx`,
  );
}

export async function buildPdf(data: ReportData) {
  const { jsPDF } = await import("jspdf");
  const { default: autoTable } = await import("jspdf-autotable");
  const doc = new jsPDF({ unit: "pt", format: "letter" });
  const pageW = doc.internal.pageSize.getWidth();
  const margin = 36;
  const t = totals(data.items);
  const priced = pricesOn(data);
  const accent: [number, number, number] = [234, 88, 12];

  doc.setFillColor(...accent);
  doc.rect(0, 0, pageW, 6, "F");
  doc.setFont("helvetica", "bold");
  doc.setFontSize(20);
  doc.text("Contents Inventory Report", margin, 48);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(10);
  doc.setTextColor(90);
  doc.text(`Generated ${new Date().toLocaleString("en-CA")}`, pageW - margin, 48, { align: "right" });

  doc.setTextColor(20);
  doc.setFontSize(11);
  const info: [string, string][] = [
    ["Job", data.job.name],
    ["Address", data.job.address || "—"],
    ["Date", prettyDate(data.job.date)],
  ];
  let y = 74;
  for (const [k, v] of info) {
    doc.setFont("helvetica", "bold");
    doc.text(`${k}:`, margin, y);
    doc.setFont("helvetica", "normal");
    doc.text(v, margin + 60, y);
    y += 16;
  }

  autoTable(doc, {
    startY: y + 4,
    theme: "grid",
    margin: { left: margin, right: margin },
    head: [priced ? ["Line items", "Units", "Est. used value", "Est. original price"] : ["Line items", "Units", "Photos"]],
    body: [
      priced
        ? [String(data.items.filter((i) => i.status === "done").length), String(t.count), money(t.used, true), money(t.original, true)]
        : [
            String(data.items.filter((i) => i.status === "done").length),
            String(t.count),
            String(data.items.filter((i) => i.status === "done").reduce((s, i) => s + itemPhotoIds(i).length, 0)),
          ],
    ],
    headStyles: { fillColor: [40, 40, 40] },
    styles: { fontSize: 10, halign: "center" },
  });

  const roomGroups = groupByRoom(data);
  const doneAll = data.items.filter((i) => i.status === "done");
  const anySaved = doneAll.some((i) => itemDisposition(i) === "saved");
  // With saved items, the report is split into "Disposed" and "Saved by client" sections.
  const sections: { label: string | null; disposition: Disposition | null; groups: Group[] }[] = anySaved
    ? (["disposed", "saved"] as Disposition[])
        .map((d) => ({
          label: DISPOSITION_LABEL[d],
          disposition: d as Disposition | null,
          groups: roomGroups.map((g) => ({ ...g, items: g.items.filter((i) => itemDisposition(i) === d) })).filter((g) => g.items.length),
        }))
        .filter((sec) => sec.groups.length)
    : [{ label: null, disposition: null, groups: roomGroups }];
  const THUMB = 46;
  const nameCells = new WeakMap<object, { lines: string[]; nameLines: number; categoryLines: number }>();

  for (const sec of sections) {
  if (sec.label) {
    const lastY0 = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY;
    let y0 = lastY0 + 36;
    if (y0 > doc.internal.pageSize.getHeight() - 220) {
      doc.addPage();
      y0 = 56;
    }
    const dt = dispositionTotals(doneAll, sec.disposition!);
    doc.setFillColor(...(sec.disposition === "saved" ? ([22, 120, 70] as [number, number, number]) : ([70, 70, 70] as [number, number, number])));
    doc.rect(margin, y0 - 16, pageW - margin * 2, 24, "F");
    doc.setFont("helvetica", "bold");
    doc.setFontSize(13);
    doc.setTextColor(255);
    doc.text(sec.label, margin + 8, y0);
    doc.setFontSize(9.5);
    const secInfo = `${dt.lines} line${dt.lines === 1 ? "" : "s"} · ${dt.units} unit${dt.units === 1 ? "" : "s"}` + (priced ? ` · ${money(dt.used, true)} used · ${money(dt.original, true)} original` : "");
    doc.text(secInfo, pageW - margin - 8, y0, { align: "right" });
    doc.setTextColor(20);
    // Push the next room heading below the section bar.
    autoTable(doc, { startY: y0 + 8, body: [], theme: "plain", margin: { left: margin, right: margin } });
  }
  for (const g of sec.groups) {
    const lastY = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY;
    const used = g.items.reduce((s, i) => s + lineUsed(i), 0);
    const orig = g.items.reduce((s, i) => s + lineNew(i), 0);
    let headY = lastY + 28;
    if (headY > doc.internal.pageSize.getHeight() - 190) {
      doc.addPage();
      headY = 48;
    }
    doc.setFont("helvetica", "bold");
    doc.setFontSize(13);
    doc.setTextColor(20);
    doc.text(g.name, margin, headY);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(10);
    doc.setTextColor(90);
    if (priced) {
      doc.text(`Subtotal: ${money(used, true)} used · ${money(orig, true)} original`, pageW - margin, headY, { align: "right" });
    }

    autoTable(doc, {
      startY: headY + 8,
      theme: "striped",
      rowPageBreak: "avoid",
      showFoot: "lastPage",
      margin: { left: margin, right: margin, top: 40 },
      head: [priced ? ["Photo", "Item", "Qty", "Used / unit", "Used total", "Orig. / unit", "Orig. total", "Status"] : ["Photo", "Item", "Qty", "Status"]],
      body: g.items.map((i) => [
        "",
        `${i.name}\n${i.description}${i.category ? `\n${i.category}` : ""}${itemPhotoIds(i).length > 1 ? `\n${itemPhotoIds(i).length} photos` : ""}`,
        String(i.quantity),
        ...(priced ? [money(i.usedValue, true), money(lineUsed(i), true), money(i.newValue, true), money(lineNew(i), true)] : []),
        itemDisposition(i) === "saved" ? "Saved by client" : "Disposed",
      ]),
      foot: [
        priced
          ? ["", "Room total", String(g.items.reduce((s, i) => s + i.quantity, 0)), "", money(used, true), "", money(orig, true), ""]
          : ["", "Room total", String(g.items.reduce((s, i) => s + i.quantity, 0)), ""],
      ],
      headStyles: { fillColor: accent, fontSize: 9 },
      footStyles: { fillColor: [235, 235, 235], textColor: 20, fontStyle: "bold", fontSize: 9 },
      styles: { fontSize: 8.5, cellPadding: 4, valign: "middle", overflow: "linebreak" },
      columnStyles: {
        0: { cellWidth: THUMB + 8, minCellHeight: THUMB + 8 },
        1: { cellWidth: "auto" },
        2: { cellWidth: priced ? 28 : 40, halign: "center" },
        3: { cellWidth: 54, halign: "right" },
        4: { cellWidth: 56, halign: "right" },
        5: { cellWidth: 54, halign: "right" },
        6: { cellWidth: 56, halign: "right" },
        [priced ? 7 : 3]: { cellWidth: priced ? 50 : 90, halign: "center", fontSize: priced ? 7.5 : 9 },
      },
      willDrawCell: (hook) => {
        if (hook.section !== "body" || hook.column.index !== 1) return;
        const item = g.items[hook.row.index];
        if (!item) return;
        const width = hook.cell.width - hook.cell.padding("horizontal");
        nameCells.set(hook.cell, {
          lines: hook.cell.text,
          nameLines: (doc.splitTextToSize(item.name, width) as string[]).length,
          categoryLines: (item.category ? 1 : 0) + (itemPhotoIds(item).length > 1 ? 1 : 0),
        });
        hook.cell.text = [];
      },
      didDrawCell: (hook) => {
        if (hook.section === "body" && hook.column.index === 1) {
          const info = nameCells.get(hook.cell);
          if (!info) return;
          const size = hook.cell.styles.fontSize;
          const lh = size * doc.getLineHeightFactor();
          let y = hook.cell.y + (hook.cell.height - info.lines.length * lh) / 2;
          const x = hook.cell.x + hook.cell.padding("left");
          info.lines.forEach((line, idx) => {
            const isName = idx < info.nameLines;
            const isCategory = idx >= info.lines.length - info.categoryLines;
            doc.setFont("helvetica", isName ? "bold" : "normal");
            doc.setFontSize(isName ? size + 0.5 : size);
            doc.setTextColor(isCategory ? 130 : isName ? 15 : 60);
            doc.text(line, x, y, { baseline: "top" });
            y += lh;
          });
          doc.setFont("helvetica", "normal");
          doc.setTextColor(20);
          return;
        }
        if (hook.section !== "body" || hook.column.index !== 0) return;
        const item = g.items[hook.row.index];
        if (!item) return;
        const ids = itemPhotoIds(item).filter((p) => data.thumbs[p]);
        if (!ids.length) return;
        // One photo fills the cell; several photos show as a 2x2 grid of the first four.
        const shown = ids.slice(0, ids.length > 1 ? 4 : 1);
        const box = shown.length > 1 ? THUMB / 2 - 1 : THUMB;
        const originX = hook.cell.x + (hook.cell.width - (shown.length > 1 ? THUMB : box)) / 2;
        const originY = hook.cell.y + (hook.cell.height - (shown.length > 2 ? THUMB : box)) / 2;
        shown.forEach((pid, k) => {
          const thumb = data.thumbs[pid];
          const props = doc.getImageProperties(thumb);
          const scale = Math.min(box / props.width, box / props.height);
          const w = props.width * scale;
          const h = props.height * scale;
          const cx = originX + (k % 2) * (box + 2);
          const cy = originY + Math.floor(k / 2) * (box + 2);
          doc.addImage(thumb, "JPEG", cx + (box - w) / 2, cy + (box - h) / 2, w, h, pid, "FAST");
        });
      },
    });
  }
  }

  const finalY = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY;
  autoTable(doc, {
    startY: finalY + 24,
    theme: "plain",
    margin: { left: pageW * 0.42, right: margin },
    body: [
      ["Total units", String(t.count)],
      ...(priced
        ? [
            ["Total est. used value", money(t.used, true)],
            ["Total est. original price", money(t.original, true)],
          ]
        : []),
      ...(["disposed", "saved"] as Disposition[]).flatMap((d) => {
        const dt = dispositionTotals(doneAll, d);
        const label = d === "disposed" ? "Disposed" : "Saved by client";
        return [
          [`${label}: lines / units`, `${dt.lines} / ${dt.units}`],
          ...(priced ? [[`${label}: est. used / original`, `${money(dt.used, true)} / ${money(dt.original, true)}`]] : []),
        ];
      }),
    ],
    styles: { fontSize: 11, fontStyle: "bold" },
    columnStyles: { 1: { halign: "right" } },
  });

  const preStart = data.preStart ?? [];
  if (preStart.length) {
    // Separate section at the end. It doesn't touch the item tables or totals above.
    const pageH = doc.internal.pageSize.getHeight();
    const cols = 3;
    const gap = 10;
    const cellW = (pageW - margin * 2 - gap * (cols - 1)) / cols;
    const imgH = cellW * 0.75;
    const cellH = imgH + 30;
    let y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 40;
    if (y + 24 + cellH > pageH - 40) {
      doc.addPage();
      y = 56;
    }
    doc.setFillColor(2, 132, 199);
    doc.rect(margin, y - 16, pageW - margin * 2, 24, "F");
    doc.setFont("helvetica", "bold");
    doc.setFontSize(13);
    doc.setTextColor(255);
    doc.text("Pre-Start Jobsite Photos", margin + 8, y);
    doc.setFontSize(9.5);
    const info = preStart.length + " photo" + (preStart.length === 1 ? "" : "s") + " taken before work started";
    doc.text(info, pageW - margin - 8, y, { align: "right" });
    doc.setTextColor(20);
    y += 20;
    // Group by room (in the job's room order, Unsorted last) once any photo has a room.
    const grouped = preStart.some((ph) => !!ph.roomName);
    const sections: { name: string | null; photos: { ph: PreStartReportPhoto; k: number }[] }[] = [];
    if (!grouped) {
      sections.push({ name: null, photos: preStart.map((ph, k) => ({ ph, k })) });
    } else {
      const order = [...data.rooms.map((r) => r.name)];
      for (const ph of preStart) if (ph.roomName && !order.includes(ph.roomName)) order.push(ph.roomName);
      for (const name of order) {
        const photos = preStart.map((ph, k) => ({ ph, k })).filter((x) => x.ph.roomName === name);
        if (photos.length) sections.push({ name, photos });
      }
      const unsorted = preStart.map((ph, k) => ({ ph, k })).filter((x) => !x.ph.roomName);
      if (unsorted.length) sections.push({ name: "Unsorted", photos: unsorted });
    }
    for (const section of sections) {
      if (section.name) {
        if (y + 18 + cellH > pageH - 40) {
          doc.addPage();
          y = 48;
        }
        doc.setFont("helvetica", "bold");
        doc.setFontSize(11);
        doc.setTextColor(2, 100, 160);
        doc.text(
          section.name + "  (" + section.photos.length + " photo" + (section.photos.length === 1 ? "" : "s") + ")",
          margin,
          y + 2,
        );
        doc.setTextColor(20);
        y += 18;
      }
      section.photos.forEach(({ ph, k }, j) => {
        const col = j % cols;
        if (col === 0 && j > 0) y += cellH;
        if (y + cellH > pageH - 40) {
          doc.addPage();
          y = 48;
        }
        const x = margin + col * (cellW + gap);
        doc.setFillColor(240, 240, 240);
        doc.rect(x, y, cellW, imgH, "F");
        if (ph.thumb) {
          try {
            const props = doc.getImageProperties(ph.thumb);
            const scale = Math.min(cellW / props.width, imgH / props.height);
            const w = props.width * scale;
            const h = props.height * scale;
            doc.addImage(ph.thumb, "JPEG", x + (cellW - w) / 2, y + (imgH - h) / 2, w, h, "prestart-" + k, "FAST");
          } catch {}
        }
        doc.setFont("helvetica", "bold");
        doc.setFontSize(8.5);
        doc.setTextColor(20);
        const when = ph.takenAt
          ? new Date(ph.takenAt).toLocaleString("en-CA", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" })
          : "";
        doc.text("PS-" + String(k + 1).padStart(3, "0") + (when ? "  ·  " + when : ""), x, y + imgH + 11);
        const caption = [grouped && !section.name ? ph.roomName : null, ph.note?.trim()].filter(Boolean).join(" · ");
        if (caption) {
          doc.setFont("helvetica", "normal");
          doc.setTextColor(70);
          const lines = doc.splitTextToSize(caption, cellW) as string[];
          doc.text(lines.slice(0, 2), x, y + imgH + 21);
        }
      });
      y += cellH;
    }
  }

  const pages = doc.getNumberOfPages();
  for (let p = 1; p <= pages; p++) {
    doc.setPage(p);
    const h = doc.internal.pageSize.getHeight();
    doc.setFontSize(8);
    doc.setTextColor(120);
    doc.text(
      priced
        ? "Values are AI-assisted estimates in Canadian dollars, editable by the inspector. Not a certified appraisal."
        : "Item descriptions are AI-assisted and editable by the inspector.",
      margin,
      h - 20,
    );
    doc.text(`Page ${p} of ${pages}`, pageW - margin, h - 20, { align: "right" });
  }
  return doc;
}

export async function exportPdf(data: ReportData) {
  const doc = await buildPdf(data);
  download(doc.output("blob"), `${slug(data.job.name)}-inventory.pdf`);
}
