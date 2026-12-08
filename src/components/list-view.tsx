"use client";

import { useMemo, useState } from "react";
import { Camera, FileSpreadsheet, FileText, MapPin, MoreVertical, Pencil, Plus, Sheet as SheetIcon, Trash2 } from "lucide-react";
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
import { addManualItem, deleteRoom, renameRoom, useStore } from "@/lib/store";
import type { Item } from "@/lib/types";
import { cn } from "@/lib/utils";
import { ConfirmDialog, ItemRow, JobFormDialog, NewRoomDialog, TotalsStrip, useCurrentJob } from "./shared";

type Filter = "all" | "none" | string;

export function ListView({ onEdit, onShoot }: { onEdit: (id: string) => void; onShoot: () => void }) {
  const { job, rooms, items, pending } = useCurrentJob();
  const thumbs = useStore((s) => s.thumbs);
  const [filter, setFilter] = useState<Filter>("all");
  const [editJob, setEditJob] = useState(false);
  const [roomDialog, setRoomDialog] = useState(false);
  const [deleteRoomId, setDeleteRoomId] = useState<string | null>(null);
  const [exporting, setExporting] = useState<string | null>(null);

  const groups = useMemo(() => {
    const g = rooms.map((r) => ({ id: r.id as string | null, name: r.name, items: items.filter((i) => i.roomId === r.id) }));
    const none = items.filter((i) => !i.roomId || !rooms.some((r) => r.id === i.roomId));
    g.push({ id: null, name: rooms.length ? "No room" : "All items", items: none });
    return g.filter((x) => (filter === "all" ? x.items.length || x.id : filter === "none" ? x.id === null : x.id === filter));
  }, [rooms, items, filter]);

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
    if (!items.some((i) => i.status === "done")) {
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
  const data = { job, rooms, items, thumbs };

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
          <TotalsStrip items={items} />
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
      </section>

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
      </div>

      {groups.map((g) => (
        <RoomSection
          key={g.id ?? "none"}
          name={g.name}
          items={g.items}
          onEdit={onEdit}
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
  onRename,
  onDelete,
  onAdd,
}: {
  name: string;
  items: Item[];
  onEdit: (id: string) => void;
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
            {items.length} line{items.length === 1 ? "" : "s"} · {money(used)} used · {money(orig)} new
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
        <ItemRow key={item.id} item={item} onOpen={() => onEdit(item.id)} />
      ))}
      <Button variant="ghost" className="h-12 justify-start text-base text-muted-foreground" onClick={onAdd}>
        <Plus className="size-5" /> Add item without photo
      </Button>
    </section>
  );
}
