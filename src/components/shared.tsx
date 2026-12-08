"use client";

import { useMemo, useState } from "react";
import { AlertTriangle, Check, ImageOff, Images, Loader2, Plus, RotateCw, WifiOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { lineUsed, money, todayIso, totals } from "@/lib/format";
import { createJob, createRoom, ensureJob, retryItem, selectRoom, updateJob, useStore } from "@/lib/store";
import { itemDisposition, itemPhotoIds, type Item, type Job } from "@/lib/types";
import { setDisposition } from "@/lib/disposition";
import { cn } from "@/lib/utils";

export function useCurrentJob() {
  const jobs = useStore((s) => s.jobs);
  const currentJobId = useStore((s) => s.currentJobId);
  const allRooms = useStore((s) => s.rooms);
  const allItems = useStore((s) => s.items);
  const job = jobs.find((j) => j.id === currentJobId) ?? null;
  const rooms = useMemo(() => allRooms.filter((r) => r.jobId === currentJobId), [allRooms, currentJobId]);
  const items = useMemo(() => allItems.filter((i) => i.jobId === currentJobId), [allItems, currentJobId]);
  const sums = useMemo(() => totals(items), [items]);
  const pending = items.filter((i) => i.status === "pending" || i.status === "analyzing").length;
  return { job, rooms, items, totals: sums, pending };
}

export function Thumb({ photoId, className, count }: { photoId: string | null; className?: string; count?: number }) {
  const src = useStore((s) => (photoId ? s.thumbs[photoId] : undefined));
  return (
    <div className={cn("relative shrink-0 overflow-hidden rounded-lg bg-muted", className ?? "size-16")}>
      {src ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} alt="" className="size-full object-cover" />
      ) : (
        <ImageOff className="absolute inset-0 m-auto size-6 text-muted-foreground" />
      )}
      {count && count > 1 ? (
        <span
          className="absolute right-0.5 bottom-0.5 flex items-center gap-0.5 rounded-md bg-black/70 px-1 text-[11px] font-semibold text-white"
          data-testid="photo-count"
        >
          <Images className="size-3" />
          {count}
        </span>
      ) : null}
    </div>
  );
}

/** Whether prices are shown for a job (on unless switched off). */
export function useIncludePrices(jobId: string | null | undefined) {
  return useStore((s) => s.jobs.find((j) => j.id === jobId)?.includePrices !== false);
}

export function ItemRow({
  item,
  onOpen,
  roomName,
  selecting,
  selected,
}: {
  item: Item;
  onOpen: () => void;
  roomName?: string;
  /** Multi-select mode: tapping toggles selection instead of opening. */
  selecting?: boolean;
  selected?: boolean;
}) {
  const online = useStore((s) => s.online);
  const priced = useIncludePrices(item.jobId);
  const busy = item.status === "pending" || item.status === "analyzing";
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && onOpen()}
      data-testid="item-row"
      data-status={item.status}
      aria-pressed={selecting ? !!selected : undefined}
      className={cn(
        "flex min-h-20 w-full cursor-pointer items-center gap-3 rounded-2xl border bg-card p-2 pr-3 text-left transition active:scale-[0.99] active:bg-muted",
        selecting && selected && "border-primary ring-2 ring-primary/40",
      )}
    >
      {selecting && (
        <span
          className={cn(
            "flex size-7 shrink-0 items-center justify-center rounded-full border-2",
            selected ? "border-primary bg-primary text-primary-foreground" : "border-muted-foreground/40",
          )}
        >
          {selected && <Check className="size-4" />}
        </span>
      )}
      <Thumb photoId={item.photoId} count={itemPhotoIds(item).length} />

      <div className="min-w-0 flex-1">
        {busy ? (
          <>
            <p className="flex items-center gap-2 font-medium">
              {online ? (
                <Loader2 className="size-4 animate-spin text-primary" />
              ) : (
                <WifiOff className="size-4 text-amber-500" />
              )}
              {online ? "Analyzing photo…" : "Waiting for connection"}
            </p>
            <p className="text-sm text-muted-foreground">
              {online ? "Details will fill in automatically" : "Saved — will analyze when back online"}
            </p>
          </>
        ) : item.status === "error" ? (
          <>
            <p className="flex items-center gap-2 font-medium text-destructive">
              <AlertTriangle className="size-4" /> Couldn&apos;t analyze
            </p>
            <p className="line-clamp-1 text-sm text-muted-foreground">{item.error}</p>
          </>
        ) : (
          <>
            <p className="truncate font-semibold leading-tight">{item.name}</p>
            <p className="truncate text-sm text-muted-foreground">
              {priced ? (
                <>
                  {item.quantity} × {money(item.usedValue)}
                  <span className="mx-1">·</span>new {money(item.newValue)}
                </>
              ) : (
                <>Qty {item.quantity}</>
              )}
              {roomName && (
                <>
                  <span className="mx-1">·</span>
                  {roomName}
                </>
              )}
            </p>
          </>
        )}
      </div>
      {item.status === "error" && !selecting ? (
        <Button
          variant="outline"
          className="h-12 px-4 text-base"
          onClick={(e) => {
            e.stopPropagation();
            retryItem(item.id);
          }}
        >
          <RotateCw className="size-5" /> Retry
        </Button>
      ) : item.status === "done" && priced ? (
        <p className="shrink-0 text-right text-base font-semibold tabular-nums">{money(lineUsed(item))}</p>
      ) : null}
      {!selecting && item.status !== "error" && <DispositionBadge item={item} />}
    </div>
  );
}

export function Stat({ label, value, className }: { label: string; value: string; className?: string }) {
  return (
    <div className={cn("min-w-0 rounded-2xl bg-muted/60 px-3 py-2.5", className)}>
      <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</p>
      <p className="truncate text-lg font-bold tabular-nums" data-testid={`stat-${label.toLowerCase().replace(/\W+/g, "-")}`}>
        {value}
      </p>
    </div>
  );
}

export function TotalsStrip({ items, includePrices = true }: { items: Item[]; includePrices?: boolean }) {
  const t = totals(items);
  if (!includePrices) {
    const photos = items.reduce((s, i) => s + itemPhotoIds(i).length, 0);
    return (
      <div className="grid grid-cols-3 gap-2">
        <Stat label="Units" value={String(t.count)} />
        <Stat label="Lines" value={String(items.length)} />
        <Stat label="Photos" value={String(photos)} />
      </div>
    );
  }
  return (
    <div className="grid grid-cols-3 gap-2">
      <Stat label="Units" value={String(t.count)} />
      <Stat label="Used value" value={money(t.used)} />
      <Stat label="Original" value={money(t.original)} />
    </div>
  );
}

/** "Importing 3 of 12" while files are read, then "Analyzing 3 of 12" until the batch is done. */
export function BatchProgress() {
  const importing = useStore((s) => s.importing);
  const batch = useStore((s) => s.batch);
  const items = useStore((s) => s.items);
  const online = useStore((s) => s.online);
  if (importing) {
    return (
      <ProgressBar
        label={`Importing ${Math.min(importing.done + 1, importing.total)} of ${importing.total}`}
        value={importing.done / importing.total}
      />
    );
  }
  if (!batch.length) return null;
  const finished = batch.filter((id) => {
    const i = items.find((x) => x.id === id);
    return !i || i.status === "done" || i.status === "error";
  }).length;
  if (finished >= batch.length) return null;
  return (
    <ProgressBar
      label={online ? `Analyzing ${finished + 1} of ${batch.length}` : `${batch.length - finished} imported photos waiting for connection`}
      value={finished / batch.length}
    />
  );
}

function ProgressBar({ label, value }: { label: string; value: number }) {
  return (
    <div className="flex w-full flex-col gap-1.5 rounded-2xl border bg-card px-4 py-3" data-testid="batch-progress" role="status">
      <p className="flex items-center gap-2 text-sm font-medium">
        <Loader2 className="size-4 animate-spin text-primary" /> {label}
      </p>
      <div className="h-2 overflow-hidden rounded-full bg-muted">
        <div className="h-full rounded-full bg-primary transition-all" style={{ width: `${Math.round(value * 100)}%` }} />
      </div>
    </div>
  );
}

export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  title: string;
  description: string;
  confirmLabel: string;
  onConfirm: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle className="text-lg">{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <DialogFooter className="gap-2">
          <Button variant="outline" className="h-12 text-base" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            variant="destructive"
            className="h-12 text-base"
            onClick={() => {
              onConfirm();
              onOpenChange(false);
            }}
          >
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function JobFormDialog({
  open,
  onOpenChange,
  job,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  job?: Job | null;
  onSaved?: (job: Job) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        {open && <JobForm job={job} onDone={(j) => (onOpenChange(false), j && onSaved?.(j))} />}
      </DialogContent>
    </Dialog>
  );
}

function JobForm({ job, onDone }: { job?: Job | null; onDone: (j?: Job) => void }) {
  const [name, setName] = useState(job?.name ?? "");
  const [address, setAddress] = useState(job?.address ?? "");
  const [date, setDate] = useState(job?.date ?? todayIso());
  return (
    <form
      className="grid gap-4"
      onSubmit={async (e) => {
        e.preventDefault();
        if (job) {
          await updateJob(job.id, { name: name.trim() || job.name, address: address.trim(), date });
          onDone(job);
        } else {
          onDone(await createJob({ name, address, date }));
        }
      }}
    >
      <DialogHeader>
        <DialogTitle className="text-lg">{job ? "Edit job" : "New job"}</DialogTitle>
        <DialogDescription>All fields are optional — you can fill them in later.</DialogDescription>
      </DialogHeader>
      <div className="grid gap-2">
        <Label htmlFor="job-name">Job name</Label>
        <Input id="job-name" className="h-12" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Smith residence" />
      </div>
      <div className="grid gap-2">
        <Label htmlFor="job-address">Address</Label>
        <Input id="job-address" className="h-12" value={address} onChange={(e) => setAddress(e.target.value)} placeholder="123 Main St, Hamilton ON" autoComplete="street-address" />
      </div>
      <div className="grid gap-2">
        <Label htmlFor="job-date">Date</Label>
        <Input id="job-date" type="date" className="h-12" value={date} onChange={(e) => setDate(e.target.value)} />
      </div>
      <DialogFooter>
        <Button type="submit" className="h-12 w-full text-base">
          {job ? "Save" : "Create job"}
        </Button>
      </DialogFooter>
    </form>
  );
}

export function NewRoomDialog({
  open,
  onOpenChange,
  jobId,
  select = true,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  jobId: string | null;
  select?: boolean;
}) {
  const [name, setName] = useState("");
  const rooms = useStore((s) => s.rooms);
  const existing = new Set(rooms.filter((r) => r.jobId === jobId).map((r) => r.name.toLowerCase()));
  const suggestions = [
    "Basement",
    "Kitchen",
    "Living room",
    "Dining room",
    "Bedroom",
    "Bathroom",
    "Laundry",
    "Office",
    "Garage",
    "Attic",
  ].filter((s) => !existing.has(s.toLowerCase()));
  const save = async (value: string) => {
    if (!value.trim()) return;
    const room = await createRoom(jobId ?? (await ensureJob()).id, value);
    if (select) selectRoom(room.id);
    setName("");
    onOpenChange(false);
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            save(name);
          }}
        >
          <DialogHeader>
            <DialogTitle className="text-lg">Add room</DialogTitle>
          </DialogHeader>
          <div className="flex flex-wrap gap-2">
            {suggestions.map((s) => (
              <Button key={s} type="button" variant="outline" className="h-11 px-4 text-base" onClick={() => save(s)}>
                {s}
              </Button>
            ))}
          </div>
          <Input className="h-12" value={name} onChange={(e) => setName(e.target.value)} placeholder="Or type a room name" />
          <Button type="submit" className="h-12 text-base" disabled={!name.trim()}>
            <Plus className="size-5" /> Add room
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Green "Saved" badge on items the client kept. Tapping it switches Saved / Disposed (except in Select mode). */
export function DispositionBadge({ item, interactive = true }: { item: Item; interactive?: boolean }) {
  const saved = itemDisposition(item) === "saved";
  if (!interactive) {
    return saved ? (
      <span className="shrink-0 rounded-full bg-emerald-600 px-2 py-0.5 text-xs font-semibold text-white" data-testid="saved-badge">
        Saved
      </span>
    ) : null;
  }
  return (
    <button
      type="button"
      data-testid="disposition-badge"
      data-disposition={saved ? "saved" : "disposed"}
      aria-label={saved ? "Saved by client — tap to mark disposed" : "Disposed — tap to mark saved by client"}
      onClick={(e) => {
        e.stopPropagation();
        setDisposition([item.id], saved ? "disposed" : "saved");
      }}
      onKeyDown={(e) => e.stopPropagation()}
      className={cn(
        "shrink-0 rounded-full px-2 py-0.5 text-xs font-semibold",
        saved ? "bg-emerald-600 text-white" : "border border-muted-foreground/30 text-muted-foreground",
      )}
    >
      {saved ? "Saved" : "Disposed"}
    </button>
  );
}
