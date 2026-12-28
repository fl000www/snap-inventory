"use client";

import { useMemo, useState } from "react";
import {
  Camera,
  CircleDollarSign,
  FileSpreadsheet,
  FileText,
  Images,
  ListChecks,
  MapPin,
  Merge,
  MoreVertical,
  Pencil,
  Plus,
  RotateCw,
  Sheet as SheetIcon,
  Trash2,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { exportCsv, exportPdf, exportXlsx } from "@/lib/export";
import { lineNew, lineUsed, money, prettyDate } from "@/lib/format";
import { Switch } from "@/components/ui/switch";
import { addManualItem, clearJobPrices, deleteRoom, renameRoom, setIncludePrices, useStore } from "@/lib/store";
import { itemDisposition, type Disposition, type Item } from "@/lib/types";
import { cn } from "@/lib/utils";
import { ImportPhotosButton } from "./import-button";
import { PhotosGallery } from "./photos-gallery";
import { PreStartView } from "./prestart-view";
import { DocuSketchImport } from "./docusketch-import";
import { preStartGallery } from "@/lib/photos";
import { ReanalyzeConfirm, ReanalyzePanel } from "./reanalyze-panel";
import { startReanalyzeJob } from "@/lib/rebuild";
import { mergeItemsSafe, setDisposition } from "@/lib/disposition";
import { BatchProgress, ConfirmDialog, ItemRow, JobFormDialog, NewRoomDialog, TotalsStrip, useCurrentJob } from "./shared";

type Filter = "all" | "none" | string;

export function ListView({ onEdit, onShoot }: { onEdit: (id: string) => void; onShoot: () => void }) {
  const { job, rooms, items, pending } = useCurrentJob();
  const thumbs = useStore((s) => s.thumbs);
  const [filter, setFilter] = useState<Filter>("all");
  const [editJob, setEditJob] = useState(false);
  const [roomDialog, setRoomDialog] = useState(false);
  const [deleteRoomId, setDeleteRoomId] = useState<string | null>(null);
  const [exporting, setExporting] = useState<string | null>(null);
  const [gallery, setGallery] = useState(false);
  const [preStartOpen, setPreStartOpen] = useState(false);
  const preStartAll = useStore((s) => s.preStart);
  const [confirmClear, setConfirmClear] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [confirmMerge, setConfirmMerge] = useState(false);
  const [confirmReanalyze, setConfirmReanalyze] = useState(false);
  const [dispFilter, setDispFilter] = useState<"all" | Disposition>("all");
  const rebuildRunning = useStore((s) => s.rebuilds.some((r) => r.jobId === job?.id));

  const dispCounts = useMemo(() => {
    const saved = items.filter((i) => itemDisposition(i) === "saved").length;
    return { all: items.length, saved, disposed: items.length - saved };
  }, [items]);
  const groups = useMemo(() => {
    const shown = dispFilter === "all" ? items : items.filter((i) => itemDisposition(i) === dispFilter);
    const g = rooms.map((r) => ({ id: r.id as string | null, name: r.name, items: shown.filter((i) => i.roomId === r.id) }));
    const none = shown.filter((i) => !i.roomId || !rooms.some((r) => r.id === i.roomId));
    g.push({ id: null, name: rooms.length ? "No room" : "All items", items: none });
    return g.filter((x) => (filter === "all" ? x.items.length || x.id : filter === "none" ? x.id === null : x.id === filter));
  }, [rooms, items, filter, dispFilter]);

  if (!job) {
    return (
      <div className="mx-auto flex max-w-md flex-col items-center gap-4 px-6 py-20 text-center">
        <Camera className="size-14 text-muted-foreground" />
        <h2 className="text-xl font-semibold">Nothing listed yet</h2>
        <p className="text-muted-foreground">Take your first photo and a job for today is created automatically.</p>
        <Button className="h-14 px-8 text-lg" onClick={onShoot}>
          <Camera className="size-5" /> Start shooting
        </Button>
      </div>
    );
  }

  const run = async (kind: string, fn: () => unknown) => {
    if (!items.some((i) => i.status === "done") && !(kind === "pdf" && preStartPhotos.length)) {
      toast.error("No analyzed items to export yet.");
      return;
    }
    setExporting(kind);
    try {
      await fn();
      if (pending) toast.warning(`${pending} photo(s) still analyzing were left out of the export.`);
    } catch (e) {
      console.error(e);
      toast.error("Export failed. Please try again.");
    } finally {
      setExporting(null);
    }
  };
  const preStartPhotos = preStartGallery(
    preStartAll.filter((p) => p.jobId === job.id),
    rooms,
  ).map((g) => ({
    thumb: thumbs[g.photoId] ?? "",
    takenAt: g.takenAt ?? 0,
    note: g.note ?? "",
    roomName: g.roomName,
  }));
  const preStartCount = preStartPhotos.length;
  const data = { job, rooms, items, thumbs, preStart: preStartPhotos };
  const priced = job.includePrices !== false;
  const photoCount = new Set(items.flatMap((i) => (i.photoIds?.length ? i.photoIds : i.photoId ? [i.photoId] : []))).size;
  const toggleSelect = (id: string) =>
    setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  const exitSelect = () => {
    setSelecting(false);
    setSelected([]);
  };
  const mergeTarget = items.filter((i) => selected.includes(i.id)).sort((a, b) => a.createdAt - b.createdAt)[0];

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-4 pt-3 pb-6">
      <section className="rounded-2xl border bg-card p-4">
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <h1 className="text-xl font-bold leading-tight" data-testid="job-title">
              {job.name}
            </h1>
            <p className="mt-1 flex items-center gap-1 text-sm text-muted-foreground">
              <MapPin className="size-4 shrink-0" />
              <span className="truncate">{job.address || "No address"}</span>
              <span className="mx-1">·</span>
              <span className="shrink-0">{prettyDate(job.date)}</span>
            </p>
          </div>
          <Button variant="outline" className="h-11 px-3" onClick={() => setEditJob(true)}>
            <Pencil className="size-4" /> Edit
          </Button>
        </div>
        <div className="mt-4">
          <TotalsStrip items={items} includePrices={priced} />
        </div>
        {pending > 0 && <p className="mt-2 text-sm text-muted-foreground">{pending} photo(s) still analyzing…</p>}
        <div className="mt-4 grid grid-cols-3 gap-2">
          <Button className="h-14 text-base" disabled={!!exporting} onClick={() => run("pdf", () => exportPdf(data))} data-testid="export-pdf">
            <FileText className="size-5" /> {exporting === "pdf" ? "…" : "PDF"}
          </Button>
          <Button variant="outline" className="h-14 text-base" disabled={!!exporting} onClick={() => run("xlsx", () => exportXlsx(data))} data-testid="export-xlsx">
            <FileSpreadsheet className="size-5" /> Excel
          </Button>
          <Button variant="outline" className="h-14 text-base" disabled={!!exporting} onClick={() => run("csv", () => exportCsv(data))} data-testid="export-csv">
            <SheetIcon className="size-5" /> CSV
          </Button>
        </div>
        <div className="mt-2 grid grid-cols-2 gap-2">
          <Button variant="secondary" className="h-12 text-base" onClick={() => setGallery(true)} data-testid="open-photos">
            <Images className="size-5" /> Photos{photoCount ? ` (${photoCount})` : ""}
          </Button>
          <ImportPhotosButton className="h-12 px-2" label="Import photos" variant="secondary" testId="job-import" />
        </div>
        <Button
          variant="secondary"
          className="mt-2 h-12 w-full text-base"
          onClick={() => setPreStartOpen(true)}
          data-testid="open-prestart"
        >
          <Camera className="size-5" /> Pre-Start photos{preStartCount ? " (" + preStartCount + ")" : ""}
        </Button>
        <DocuSketchImport key={job.id} job={job} compact />
        <div className="mt-3 flex items-center gap-3 rounded-xl bg-muted/50 px-3 py-2">
          <CircleDollarSign className="size-5 shrink-0 text-muted-foreground" />
          <label htmlFor="include-prices" className="flex-1 text-base font-medium">
            Include prices
            <span className="block text-xs font-normal text-muted-foreground">
              {priced ? "Shown in the list and all exports" : "Hidden from the list and all exports"}
            </span>
          </label>
          <Switch
            id="include-prices"
            checked={priced}
            onCheckedChange={(v) => setIncludePrices(job.id, v)}
            data-testid="include-prices"
          />
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button variant="ghost" className="size-10" aria-label="Price options" data-testid="price-options" />}>
              <MoreVertical className="size-5" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-52">
              <DropdownMenuItem
                className="h-11 text-base"
                disabled={rebuildRunning}
                onClick={() => setConfirmReanalyze(true)}
                data-testid="reanalyze-job"
              >
                <RotateCw className="size-4" /> Re-analyze job
              </DropdownMenuItem>
              <DropdownMenuItem className="h-11 text-base" variant="destructive" onClick={() => setConfirmClear(true)} data-testid="clear-prices">
                <Trash2 className="size-4" /> Clear all prices
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        <div className="mt-3">
          <BatchProgress />
        </div>
        <ReanalyzePanel job={job} />
      </section>
      <ReanalyzeConfirm
        job={job}
        open={confirmReanalyze}
        onOpenChange={setConfirmReanalyze}
        onConfirm={async () => {
          const r = await startReanalyzeJob(job.id);
          if (r === "offline") toast.error("You're offline. Connect to the internet to re-analyze this job.");
          else if (r === "analyzing") toast.error("Some photos are still being analyzed. Wait for them to finish first.");
          else if (r === "no-photos") toast.error("This job has no photos to re-analyze.");
        }}
      />

      <div className="-mx-4 flex gap-2 overflow-x-auto px-4 [scrollbar-width:none]">
        {[{ id: "all", name: "All" }, ...rooms, ...(rooms.length ? [{ id: "none", name: "No room" }] : [])].map((r) => (
          <button
            key={r.id}
            type="button"
            onClick={() => setFilter(r.id)}
            className={cn(
              "h-11 shrink-0 rounded-full border px-4 text-base font-medium",
              filter === r.id ? "border-foreground bg-foreground text-background" : "active:bg-muted",
            )}
          >
            {r.name}
          </button>
        ))}
        <button
          type="button"
          onClick={() => setRoomDialog(true)}
          className="flex h-11 shrink-0 items-center gap-1 rounded-full border border-dashed px-4 text-base font-medium text-muted-foreground"
        >
          <Plus className="size-4" /> Room
        </button>
        {items.length > 1 && (
          <button
            type="button"
            onClick={() => (selecting ? exitSelect() : setSelecting(true))}
            className={cn(
              "flex h-11 shrink-0 items-center gap-1 rounded-full border px-4 text-base font-medium",
              selecting ? "border-primary text-primary" : "text-muted-foreground",
            )}
            data-testid="select-mode"
          >
            <ListChecks className="size-4" /> {selecting ? "Done" : "Select"}
          </button>
        )}
      </div>

      {selecting && (
        <div className="sticky top-16 z-20 flex items-center gap-2 rounded-2xl border bg-background/95 p-2 shadow-lg backdrop-blur">
          <Button variant="ghost" className="size-11" aria-label="Cancel selection" onClick={exitSelect}>
            <X className="size-5" />
          </Button>
          <p className="flex-1 text-sm">
            {selected.length === 0 ? "Tap lines to select them" : `${selected.length} selected`}
          </p>
          <Button className="h-11 text-base" disabled={selected.length < 2} onClick={() => setConfirmMerge(true)} data-testid="merge-selected">
            <Merge className="size-4" /> Merge
          </Button>
        </div>
      )}
      {selecting && (
        <div className="grid grid-cols-2 gap-2" data-testid="bulk-disposition">
          <Button
            variant="outline"
            className="h-11 border-emerald-600 text-base text-emerald-700 dark:text-emerald-400"
            disabled={!selected.length}
            data-testid="bulk-mark-saved"
            onClick={async () => {
              const n = await setDisposition(selected, "saved");
              toast.success(`${n} marked Saved by client`);
              exitSelect();
            }}
          >
            Mark as saved
          </Button>
          <Button
            variant="outline"
            className="h-11 text-base"
            disabled={!selected.length}
            data-testid="bulk-mark-disposed"
            onClick={async () => {
              const n = await setDisposition(selected, "disposed");
              toast.success(`${n} marked Disposed`);
              exitSelect();
            }}
          >
            Mark as disposed
          </Button>
        </div>
      )}

      <div className="flex gap-1 rounded-xl bg-muted p-1" role="tablist" aria-label="Filter by status" data-testid="disposition-filter">
        {(["all", "disposed", "saved"] as const).map((d) => (
          <button
            key={d}
            type="button"
            role="tab"
            aria-selected={dispFilter === d}
            data-testid={`disposition-filter-${d}`}
            onClick={() => setDispFilter(d)}
            className={cn(
              "h-10 flex-1 rounded-lg px-2 text-sm font-semibold transition",
              dispFilter === d ? "bg-background text-foreground shadow" : "text-muted-foreground",
            )}
          >
            {d === "all" ? "All" : d === "saved" ? "Saved by client" : "Disposed"}{" "}
            <span className="tabular-nums opacity-70">({dispCounts[d]})</span>
          </button>
        ))}
      </div>

      {groups.map((g) => (
        <RoomSection
          key={g.id ?? "none"}
          name={g.name}
          items={g.items}
          onEdit={selecting ? toggleSelect : onEdit}
          selecting={selecting}
          selected={selected}
          priced={priced}
          onRename={g.id ? () => {
            const name = window.prompt("Rename room", g.name);
            if (name) renameRoom(g.id!, name);
          } : undefined}
          onDelete={g.id ? () => setDeleteRoomId(g.id) : undefined}
          onAdd={async () => onEdit((await addManualItem(job.id, g.id)).id)}
        />
      ))}

      {items.length === 0 && (
        <div className="flex flex-col items-center gap-3 rounded-2xl border border-dashed p-8 text-center">
          <p className="text-muted-foreground">No items in this job yet.</p>
          <Button className="h-14 px-8 text-lg" onClick={onShoot}>
            <Camera className="size-5" /> Shoot photos
          </Button>
        </div>
      )}

      {gallery && <PhotosGallery job={job} rooms={rooms} items={items} onClose={() => setGallery(false)} />}
      {preStartOpen && <PreStartView job={job} onClose={() => setPreStartOpen(false)} />}
      <ConfirmDialog
        open={confirmClear}
        onOpenChange={setConfirmClear}
        title="Clear all prices?"
        description={`Removes the used and original prices from every item in “${job.name}”. Names, descriptions and photos are kept. This can't be undone.`}
        confirmLabel="Clear prices"
        onConfirm={async () => {
          const n = await clearJobPrices(job.id);
          toast.success(n ? `Cleared prices on ${n} item${n === 1 ? "" : "s"}` : "No prices to clear");
        }}
      />
      <ConfirmDialog
        open={confirmMerge}
        onOpenChange={setConfirmMerge}
        title={`Merge ${selected.length} lines?`}
        description={`They become one item${mergeTarget ? ` (“${mergeTarget.name || "first selected"}”)` : ""} with all ${selected.length} lines' photos. Its name, quantity and prices are kept; you can split a photo back out later.`}
        confirmLabel="Merge"
        onConfirm={async () => {
          if (!mergeTarget) return;
          await mergeItemsSafe(mergeTarget.id, selected, { interactive: true });
          toast.success("Merged into one item");
          exitSelect();
        }}
      />
      <JobFormDialog open={editJob} onOpenChange={setEditJob} job={job} />
      <NewRoomDialog open={roomDialog} onOpenChange={setRoomDialog} jobId={job.id} select={false} />
      <ConfirmDialog
        open={!!deleteRoomId}
        onOpenChange={(o) => !o && setDeleteRoomId(null)}
        title="Delete room?"
        description="Items in this room are kept and moved to “No room”."
        confirmLabel="Delete room"
        onConfirm={() => deleteRoomId && deleteRoom(deleteRoomId)}
      />
    </div>
  );
}

function RoomSection({
  name,
  items,
  onEdit,
  selecting,
  selected,
  priced,
  onRename,
  onDelete,
  onAdd,
}: {
  name: string;
  items: Item[];
  onEdit: (id: string) => void;
  selecting: boolean;
  selected: string[];
  priced: boolean;
  onRename?: () => void;
  onDelete?: () => void;
  onAdd: () => void;
}) {
  const done = items.filter((i) => i.status === "done");
  const used = done.reduce((s, i) => s + lineUsed(i), 0);
  const orig = done.reduce((s, i) => s + lineNew(i), 0);
  return (
    <section className="flex flex-col gap-2" data-testid="room-section">
      <div className="flex items-center gap-2 pt-2">
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-lg font-bold">{name}</h2>
          <p className="text-sm text-muted-foreground tabular-nums">
            {items.length} line{items.length === 1 ? "" : "s"}
            {priced && <> · {money(used)} used · {money(orig)} new</>}
          </p>
        </div>
        {(onRename || onDelete) && (
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button variant="ghost" className="size-11" aria-label={`${name} options`} />}>
              <MoreVertical className="size-5" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-44">
              <DropdownMenuItem className="h-11 text-base" onClick={onRename}>
                <Pencil className="size-4" /> Rename
              </DropdownMenuItem>
              <DropdownMenuItem className="h-11 text-base" variant="destructive" onClick={onDelete}>
                <Trash2 className="size-4" /> Delete room
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
      {items.map((item) => (
        <ItemRow
          key={item.id}
          item={item}
          onOpen={() => onEdit(item.id)}
          selecting={selecting}
          selected={selected.includes(item.id)}
        />
      ))}
      <Button variant="ghost" className="h-12 justify-start text-base text-muted-foreground" onClick={onAdd}>
        <Plus className="size-5" /> Add item without photo
      </Button>
    </section>
  );
}
