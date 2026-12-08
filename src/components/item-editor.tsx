"use client";

import { useEffect, useState } from "react";
import { Loader2, Merge, Minus, Plus, RotateCw, Sparkles, Split, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import { money } from "@/lib/format";
import { deleteItem, getPhotoBlob, reanalyzePhoto, splitPhoto, updateItem, useStore } from "@/lib/store";
import { mergeItemsSafe } from "@/lib/disposition";
import { CATEGORIES, itemDisposition, itemPhotoIds, type Disposition, type Item } from "@/lib/types";
import { cn } from "@/lib/utils";
import { ConfirmDialog, Thumb } from "./shared";

export function ItemEditor({ itemId, onClose }: { itemId: string | null; onClose: () => void }) {
  const item = useStore((s) => s.items.find((i) => i.id === itemId) ?? null);
  return (
    <Sheet open={!!itemId && !!item} onOpenChange={(o) => !o && onClose()}>
      <SheetContent
        side="bottom"
        showCloseButton={false}
        className="max-h-[94dvh] overflow-y-auto rounded-t-3xl p-0 sm:mx-auto sm:max-w-xl"
      >
        <SheetClose
          render={
            <Button
              variant="ghost"
              aria-label="Close"
              className="absolute top-3 right-3 z-10 size-12 rounded-full bg-black/60 text-white hover:bg-black/80 hover:text-white"
            />
          }
        >
          <X className="size-6" />
        </SheetClose>
        {item && <EditorBody key={`${item.id}-${item.status}`} item={item} onClose={onClose} />}
      </SheetContent>
    </Sheet>
  );
}

function usePhotoUrl(photoId: string | null) {
  const thumb = useStore((s) => (photoId ? s.thumbs[photoId] : undefined));
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!photoId) return;
    let objectUrl: string | null = null;
    let alive = true;
    getPhotoBlob(photoId).then((b) => {
      if (!b || !alive) return;
      objectUrl = URL.createObjectURL(b);
      setUrl(objectUrl);
    });
    return () => {
      alive = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [photoId]);
  return url ?? thumb ?? null;
}

const toNum = (s: string) => {
  const n = parseFloat(s.replace(/[^0-9.]/g, ""));
  return Number.isFinite(n) ? n : 0;
};

function EditorBody({ item, onClose }: { item: Item; onClose: () => void }) {
  const rooms = useStore((s) => s.rooms);
  const siblings = useStore((s) => (item.photoId ? s.items.filter((i) => i.photoId === item.photoId).length : 1));
  const jobRooms = rooms.filter((r) => r.jobId === item.jobId);
  const photoIds = itemPhotoIds(item);
  const [photoIdx, setPhotoIdx] = useState(0);
  const shownPhotoId = photoIds[Math.min(photoIdx, photoIds.length - 1)] ?? null;
  const photo = usePhotoUrl(shownPhotoId);
  const allItems = useStore((s) => s.items);
  const mergeOptions = allItems.filter((i) => i.jobId === item.jobId && i.id !== item.id && i.status === "done");
  const [mergeTarget, setMergeTarget] = useState<string>("");
  const busy = item.status === "pending" || item.status === "analyzing";
  const [confirmDelete, setConfirmDelete] = useState(false);

  const [name, setName] = useState(item.name);
  const [description, setDescription] = useState(item.description);
  const [category, setCategory] = useState(item.category);
  const [quantity, setQuantity] = useState(item.quantity);
  const [used, setUsed] = useState(item.usedValue != null ? String(item.usedValue) : "");
  const [orig, setOrig] = useState(item.newValue != null ? String(item.newValue) : "");
  const [roomId, setRoomId] = useState(item.roomId ?? "");
  const [disposition, setDispositionState] = useState<Disposition>(itemDisposition(item));

  const save = async () => {
    // Disposition is only written when the user changed it here (no rewrite of old items otherwise).
    const dispPatch = disposition !== itemDisposition(item) ? { disposition } : {};
    if (busy) {
      await updateItem(item.id, { roomId: roomId || null, ...dispPatch });
    } else {
      await updateItem(item.id, {
        name: name.trim() || "Unnamed item",
        description: description.trim(),
        category,
        quantity: Math.max(1, quantity),
        usedValue: used.trim() ? toNum(used) : null,
        newValue: orig.trim() ? toNum(orig) : null,
        roomId: roomId || null,
        ...dispPatch,
        edited: true,
        userEdited: true,
        status: item.status === "error" ? "done" : item.status,
        error: undefined,
      });
    }
    toast.success("Saved");
    onClose();
  };

  return (
    <div className="flex flex-col">
      {photo && (
        <div className="bg-black">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={photo} alt={item.name || "Captured photo"} className="mx-auto max-h-[34dvh] w-full object-contain" />
        </div>
      )}
      {photoIds.length > 1 && (
        <div className="flex items-center gap-2 border-b px-3 py-2" data-testid="item-photos">
          <div className="flex flex-1 gap-2 overflow-x-auto [scrollbar-width:none]">
            {photoIds.map((pid, k) => (
              <button
                key={pid}
                type="button"
                aria-label={`Photo ${k + 1} of ${photoIds.length}`}
                onClick={() => setPhotoIdx(k)}
                className={cn("shrink-0 rounded-lg ring-offset-2 ring-offset-background", k === photoIdx && "ring-2 ring-primary")}
              >
                <Thumb photoId={pid} className="size-12" />
              </button>
            ))}
          </div>
          <Button
            type="button"
            variant="outline"
            className="h-11 shrink-0 text-sm"
            disabled={busy || !shownPhotoId}
            data-testid="split-photo"
            onClick={async () => {
              await splitPhoto(item.id, shownPhotoId!);
              toast.success("Photo moved to its own line — analyzing");
              setPhotoIdx(0);
            }}
          >
            <Split className="size-4" /> Split out
          </Button>
        </div>
      )}
      <SheetHeader className={photo ? "px-5 pt-4 pb-0" : "px-5 pt-5 pr-16 pb-0"}>
        <SheetTitle className="flex items-center gap-2 text-xl">
          {busy ? "Analyzing…" : "Edit item"}
          {item.aiSource && !item.edited && (
            <Badge variant="secondary" className="gap-1">
              <Sparkles className="size-3" /> {item.aiSource === "mock" ? "Demo AI" : "AI estimate"}
            </Badge>
          )}
          {item.edited && <Badge variant="outline">Edited</Badge>}
        </SheetTitle>
        <SheetDescription>
          {busy
            ? "The AI is still working on this photo — fields will fill in automatically. You can set the room now."
            : siblings > 1
              ? `This photo produced ${siblings} lines. Values are per unit, in CAD.`
              : photoIds.length > 1
                ? `${photoIds.length} photos of this item. Values are per unit, in CAD.`
              : "Values are per unit, in CAD."}
        </SheetDescription>
      </SheetHeader>

      {item.status === "error" && (
        <p className="mx-5 mt-3 rounded-xl bg-destructive/10 p-3 text-sm text-destructive">{item.error}</p>
      )}

      <form
        className="grid gap-4 px-5 py-4"
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <fieldset disabled={busy} className="grid gap-4 disabled:opacity-50">
          <div className="grid gap-1.5">
            <Label htmlFor="item-name">Item</Label>
            <Input id="item-name" className="h-12 text-base" value={name} onChange={(e) => setName(e.target.value)} placeholder="What is it?" />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="item-desc">Description</Label>
            <Textarea id="item-desc" rows={2} className="text-base" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Brand, model, material, condition" />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-1.5">
              <Label htmlFor="item-cat">Category</Label>
              <select id="item-cat" value={category} onChange={(e) => setCategory(e.target.value)} className="h-12 w-full rounded-lg border bg-background px-3">
                {CATEGORIES.map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </select>
            </div>
            <div className="grid gap-1.5">
              <Label>Quantity</Label>
              <div className="flex h-12 items-center rounded-lg border">
                <button type="button" aria-label="Decrease quantity" className="flex h-full w-12 items-center justify-center active:bg-muted" onClick={() => setQuantity((q) => Math.max(1, q - 1))}>
                  <Minus className="size-5" />
                </button>
                <input
                  aria-label="Quantity"
                  inputMode="numeric"
                  className="h-full w-full min-w-0 bg-transparent text-center text-lg font-semibold outline-none"
                  value={quantity}
                  onChange={(e) => setQuantity(Math.max(0, parseInt(e.target.value.replace(/\D/g, "") || "0", 10)))}
                />
                <button type="button" aria-label="Increase quantity" className="flex h-full w-12 items-center justify-center active:bg-muted" onClick={() => setQuantity((q) => q + 1)}>
                  <Plus className="size-5" />
                </button>
              </div>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <MoneyField id="item-used" label="Used value / unit" value={used} onChange={setUsed} />
            <MoneyField id="item-orig" label="Original price / unit" value={orig} onChange={setOrig} />
          </div>
          <p className="rounded-xl bg-muted/60 px-3 py-2 text-sm tabular-nums">
            Line total: <strong>{money(toNum(used) * quantity, true)}</strong> used ·{" "}
            <strong>{money(toNum(orig) * quantity, true)}</strong> original
          </p>
        </fieldset>

        <div className="grid gap-1.5">
          <Label htmlFor="item-room">Room</Label>
          <select id="item-room" value={roomId} onChange={(e) => setRoomId(e.target.value)} className="h-12 w-full rounded-lg border bg-background px-3">
            <option value="">No room</option>
            {jobRooms.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
        </div>

        <div className="grid gap-1.5">
          <Label>Status</Label>
          <div className="grid grid-cols-2 gap-1 rounded-xl bg-muted p-1" role="radiogroup" aria-label="Status" data-testid="disposition-control">
            {(["disposed", "saved"] as Disposition[]).map((d) => (
              <button
                key={d}
                type="button"
                role="radio"
                aria-checked={disposition === d}
                data-testid={`disposition-${d}`}
                onClick={() => setDispositionState(d)}
                className={cn(
                  "h-11 rounded-lg text-sm font-semibold transition",
                  disposition === d
                    ? d === "saved"
                      ? "bg-emerald-600 text-white shadow"
                      : "bg-background text-foreground shadow"
                    : "text-muted-foreground",
                )}
              >
                {d === "saved" ? "Saved by client" : "Disposed"}
              </button>
            ))}
          </div>
        </div>

        {mergeOptions.length > 0 && (
          <div className="grid gap-1.5">
            <Label htmlFor="item-merge">Same item as another line?</Label>
            <div className="flex gap-2">
              <select
                id="item-merge"
                value={mergeTarget}
                onChange={(e) => setMergeTarget(e.target.value)}
                className="h-12 min-w-0 flex-1 rounded-lg border bg-background px-3"
                data-testid="merge-into-select"
              >
                <option value="">Merge into…</option>
                {mergeOptions.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name || "Unnamed item"}
                    {itemPhotoIds(o).length > 1 ? ` (${itemPhotoIds(o).length} photos)` : ""}
                  </option>
                ))}
              </select>
              <Button
                type="button"
                variant="outline"
                className="h-12 text-base"
                disabled={!mergeTarget}
                data-testid="merge-into"
                onClick={async () => {
                  await mergeItemsSafe(mergeTarget, [item.id], { interactive: true });
                  toast.success("Merged — photos moved to that item");
                  onClose();
                }}
              >
                <Merge className="size-4" /> Merge
              </Button>
            </div>
          </div>
        )}

        <Button type="submit" className="h-14 text-lg">
          {busy && <Loader2 className="size-5 animate-spin" />} Save
        </Button>
        <div className="grid grid-cols-2 gap-3 pb-[max(env(safe-area-inset-bottom),0.5rem)]">
          <Button type="button" variant="destructive" className="h-12 text-base" onClick={() => setConfirmDelete(true)}>
            <Trash2 className="size-5" /> Delete
          </Button>
          <Button
            type="button"
            variant="outline"
            className="h-12 text-base"
            disabled={!item.photoId || busy}
            onClick={() => {
              reanalyzePhoto(item.photoId!);
              onClose();
            }}
          >
            <RotateCw className="size-5" /> Re-analyze
          </Button>
        </div>
      </form>

      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title="Delete this item?"
        description="The line is removed from the list. This can't be undone."
        confirmLabel="Delete"
        onConfirm={async () => {
          await deleteItem(item.id);
          onClose();
        }}
      />
    </div>
  );
}

function MoneyField({ id, label, value, onChange }: { id: string; label: string; value: string; onChange: (v: string) => void }) {
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <div className="relative">
        <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground">$</span>
        <Input
          id={id}
          inputMode="decimal"
          className="h-12 pl-7 text-base tabular-nums"
          value={value}
          onChange={(e) => onChange(e.target.value.replace(/[^0-9.]/g, ""))}
          placeholder="0"
        />
      </div>
    </div>
  );
}
