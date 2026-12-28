"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, ChevronLeft, ChevronRight, Download, Loader2, Share2, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { money, slug } from "@/lib/format";
import {
  buildPhotosZip,
  canShareFiles,
  downloadBlob,
  galleryPhotos,
  isIOS,
  hasRoomAssignments,
  preStartGallery,
  preStartZipFolder,
  photoFile,
  formatTakenAt,
  type GalleryPhoto,
} from "@/lib/photos";
import { getPhotoBlob, getPreStartBlob, useStore } from "@/lib/store";
import { itemDisposition, type Item, type Job, type Room } from "@/lib/types";
import { cn } from "@/lib/utils";
import { PreStartBadge, PreStartViewer } from "./prestart-view";
import { moveItemPhotoToPreStart } from "@/lib/store";

export function caption(p: GalleryPhoto, priced: boolean) {
  if (p.kind === "prestart") {
    return {
      room: formatTakenAt(p.takenAt),
      name: p.note?.trim() || "Pre-Start photo",
      price: null as string | null,
      saved: false,
      prestart: true,
    };
  }
  const names = p.items.map((i: Item) =>
    i.status === "done" ? i.name || "Unnamed item" : i.status === "error" ? "Couldn't analyze" : "Analyzing…",
  );
  const first = p.items[0];
  const price =
    priced && first?.status === "done" && (first.usedValue != null || first.newValue != null)
      ? `${money(first.usedValue)} used · ${money(first.newValue)} new`
      : null;
  return {
    room: p.roomName ?? "No room",
    name: names.join(" + "),
    price,
    saved: p.items.some((i: Item) => itemDisposition(i) === "saved"),
  };
}

export function PhotosGallery({ job, rooms, items, onClose }: { job: Job; rooms: Room[]; items: Item[]; onClose: () => void }) {
  const thumbs = useStore((s) => s.thumbs);
  const priced = job.includePrices !== false;
  const inventory = useMemo(() => galleryPhotos(rooms, items), [rooms, items]);
  const preStartAll = useStore((s) => s.preStart);
  const preStart = useMemo(() => preStartGallery(preStartAll.filter((p) => p.jobId === job.id), rooms), [preStartAll, job.id, rooms]);
  const [category, setCategory] = useState<"inventory" | "prestart">("inventory");
  const photos = category === "prestart" ? preStart : inventory;
  const [index, setIndex] = useState<number | null>(null);
  const [preIndex, setPreIndex] = useState<number | null>(null);
  const [zipping, setZipping] = useState<string | null>(null);

  // Close on browser back (Android back button) instead of leaving the app.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && index === null && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [index, onClose]);

  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);

  const zipName = `${slug(job.name)}-photos.zip`;
  // Download all: inventory photos at the ZIP root (as before) plus Pre-Start photos in Pre-Start/.
  const zipList = category === "prestart" ? preStart : [...inventory, ...preStart];

  const downloadZip = async () => {
    if (!zipList.length) return;
    setZipping("Preparing…");
    try {
      const blob = await buildPhotosZip(
        zipList,
        (d, t) => setZipping(`Packing ${d}/${t}`),
        (p) => (p.kind === "prestart" ? preStartZipFolder(p, hasRoomAssignments(preStart)) : ""),
      );
      downloadBlob(blob, zipName);
    } catch (e) {
      console.error(e);
      toast.error("Couldn't build the ZIP. Try again.");
    } finally {
      setZipping(null);
    }
  };

  const shareAll = async () => {
    setZipping("Preparing…");
    try {
      const files = (await Promise.all(zipList.map(photoFile))).filter((f): f is File => !!f);
      if (canShareFiles(files)) {
        await navigator.share({ files, title: job.name });
      } else {
        const blob = await buildPhotosZip(zipList, undefined, (p) => (p.kind === "prestart" ? preStartZipFolder(p, hasRoomAssignments(preStart)) : ""));
        downloadBlob(blob, zipName);
      }
    } catch (e) {
      if ((e as Error).name !== "AbortError") toast.error("Couldn't share the photos.");
    } finally {
      setZipping(null);
    }
  };

  const ios = isIOS();

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-background" data-testid="photos-gallery" role="dialog" aria-label="Photos">
      <header className="pt-safe border-b">
        <div className="mx-auto flex h-14 w-full max-w-3xl items-center gap-2 px-2">
          <Button variant="ghost" className="size-12" aria-label="Back" onClick={onClose}>
            <ArrowLeft className="size-6" />
          </Button>
          <div className="min-w-0 flex-1">
            <p className="truncate font-bold leading-tight">Photos</p>
            <p className="truncate text-sm text-muted-foreground">
              {job.name} · {category === "prestart" ? "Pre-Start · " : ""}
              {photos.length} photo{photos.length === 1 ? "" : "s"}
            </p>
          </div>
        </div>
      </header>

      <div className="flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-3 p-3">
          <div className="flex gap-1 rounded-xl bg-muted p-1" role="tablist" aria-label="Photo category" data-testid="gallery-category">
            {(
              [
                ["inventory", "Inventory", inventory.length],
                ["prestart", "Pre-Start", preStart.length],
              ] as const
            ).map(([id, label, n]) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={category === id}
                data-testid={"gallery-category-" + id}
                onClick={() => {
                  setCategory(id);
                  setIndex(null);
                }}
                className={cn(
                  "h-11 flex-1 rounded-lg px-2 text-base font-semibold transition",
                  category === id ? "bg-background text-foreground shadow" : "text-muted-foreground",
                )}
              >
                {label} <span className="tabular-nums opacity-70">({n})</span>
              </button>
            ))}
          </div>
          {zipList.length > 0 && (
            <div className="grid grid-cols-2 gap-2">
              {ios && (
                <Button className="h-12 text-base" disabled={!!zipping} onClick={shareAll} data-testid="photos-share-all">
                  <Share2 className="size-5" /> Save all
                </Button>
              )}
              <Button
                variant={ios ? "outline" : "default"}
                className={ios ? "h-12 text-base" : "col-span-2 h-12 text-base"}
                disabled={!!zipping}
                onClick={downloadZip}
                data-testid="photos-zip"
              >
                {zipping ? <Loader2 className="size-5 animate-spin" /> : <Download className="size-5" />}
                {zipping ?? "Download all (ZIP)"}
              </Button>
            </div>
          )}

          {photos.length === 0 ? (
            <p className="py-16 text-center text-muted-foreground" data-testid="gallery-empty">
              {category === "prestart"
                ? "No Pre-Start photos in this job yet. Add them with the Pre-Start photos button on the List."
                : "No photos in this job yet."}
            </p>
          ) : category === "prestart" ? (
            <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-4" data-testid="gallery-prestart-grid">
              {preStart.map((p, i) => (
                <button
                  key={p.photoId}
                  type="button"
                  onClick={() => setPreIndex(i)}
                  className="group relative aspect-square overflow-hidden rounded-lg bg-muted"
                  aria-label={"Pre-Start photo " + (i + 1)}
                  data-testid="gallery-prestart-tile"
                >
                  {thumbs[p.photoId] && (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={thumbs[p.photoId]} alt="" className="size-full object-cover transition group-active:scale-95" loading="lazy" />
                  )}
                  <PreStartBadge />
                  <span className="absolute inset-x-0 bottom-0 truncate bg-gradient-to-t from-black/75 to-transparent px-1.5 pt-4 pb-1 text-left text-[11px] font-medium text-white">
                    {p.note?.trim() || formatTakenAt(p.takenAt)}
                  </span>
                </button>
              ))}
            </div>
          ) : (
            <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-4" data-testid="photos-grid">
              {photos.map((p, i) => {
                const c = caption(p, priced);
                return (
                  <button
                    key={p.photoId}
                    type="button"
                    onClick={() => setIndex(i)}
                    className="group relative aspect-square overflow-hidden rounded-lg bg-muted"
                    aria-label={`Photo ${i + 1}: ${c.name}`}
                    data-testid="photo-tile"
                  >
                    {thumbs[p.photoId] && (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={thumbs[p.photoId]} alt="" className="size-full object-cover transition group-active:scale-95" loading="lazy" />
                    )}
                    <span className="absolute inset-x-0 bottom-0 truncate bg-gradient-to-t from-black/75 to-transparent px-1.5 pt-4 pb-1 text-left text-[11px] font-medium text-white">
                      {p.number} · {c.name}
                    </span>
                    {c.saved && <SavedBadge /> }
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {index !== null && inventory[index] && category === "inventory" && (
        <PhotoViewer
          photos={inventory}
          index={index}
          setIndex={setIndex}
          priced={priced}
          onClose={() => setIndex(null)}
          onMoveToPreStart={async (p) => {
            const ok = await moveItemPhotoToPreStart(p.photoId);
            if (ok) toast.success("Moved to Pre-Start photos");
            else toast.error("This photo is shared by several lines. Split it first.");
            return ok;
          }}
        />
      )}
      {preIndex !== null && preStart[Math.min(preIndex, preStart.length - 1)] && (
        <PreStartViewer
          photos={preStart}
          index={Math.min(preIndex, preStart.length - 1)}
          setIndex={setPreIndex}
          onClose={() => setPreIndex(null)}
        />
      )}
    </div>
  );
}

function useFullPhoto(photoId: string) {
  const thumb = useStore((s) => s.thumbs[photoId]);
  const [full, setFull] = useState<{ id: string; url: string } | null>(null);
  useEffect(() => {
    let url: string | null = null;
    let alive = true;
    // Inventory photo first; Pre-Start photos live in their own store.
    getPhotoBlob(photoId)
      .then((b) => b ?? getPreStartBlob(photoId))
      .then((b) => {
      if (!b || !alive) return;
      url = URL.createObjectURL(b);
      setFull({ id: photoId, url });
      });
    return () => {
      alive = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [photoId]);
  return full?.id === photoId ? full.url : thumb;
}

export function PhotoViewer({
  photos,
  index,
  setIndex,
  priced = true,
  pricedFor,
  extraCaption,
  onClose,
  onMoveToPreStart,
}: {
  photos: GalleryPhoto[];
  index: number;
  setIndex: (i: number) => void;
  priced?: boolean;
  /** Price visibility for one photo (per-job setting); defaults to `priced`. */
  pricedFor?: (p: GalleryPhoto) => boolean;
  /** Extra caption line, e.g. the job name in the All photos view. */
  extraCaption?: (p: GalleryPhoto) => string | null;
  onClose: () => void;
  /** Inventory photos: offer moving this photo into the job's Pre-Start category. */
  onMoveToPreStart?: (p: GalleryPhoto) => Promise<boolean>;
}) {
  const p = photos[index];
  const src = useFullPhoto(p.photoId);
  const c = caption(p, pricedFor ? pricedFor(p) : priced);
  const extra = extraCaption?.(p) ?? null;
  const total = photos.length;
  const touch = useRef<{ x: number; y: number } | null>(null);
  const [dx, setDx] = useState(0);

  const go = useCallback(
    (d: number) => {
      const next = index + d;
      if (next >= 0 && next < total) setIndex(next);
    },
    [index, total, setIndex],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "ArrowRight") go(1);
      else if (e.key === "ArrowLeft") go(-1);
      else if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [go, onClose]);

  const share = async () => {
    try {
      const file = await photoFile(p);
      if (!file) return;
      if (canShareFiles([file])) await navigator.share({ files: [file], title: c.name });
      else downloadBlob(file, p.fileName);
    } catch (e) {
      if ((e as Error).name !== "AbortError") toast.error("Couldn't share this photo.");
    }
  };

  return (
    <div
      className="fixed inset-0 z-[60] flex flex-col bg-black text-white"
      data-testid="photo-viewer"
      role="dialog"
      aria-label="Photo viewer"
      onTouchStart={(e) => {
        touch.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
      }}
      onTouchMove={(e) => {
        if (!touch.current) return;
        const ddx = e.touches[0].clientX - touch.current.x;
        const ddy = e.touches[0].clientY - touch.current.y;
        if (Math.abs(ddx) > Math.abs(ddy)) setDx(ddx);
      }}
      onTouchEnd={() => {
        if (Math.abs(dx) > 60) go(dx < 0 ? 1 : -1);
        touch.current = null;
        setDx(0);
      }}
    >
      <div className="pt-safe flex items-center gap-2 px-2">
        <div className="flex h-14 flex-1 items-center">
          <span className="rounded-full bg-white/15 px-3 py-1 text-sm font-semibold tabular-nums" data-testid="photo-counter">
            {index + 1} / {total}
          </span>
        </div>
        <Button variant="ghost" className="size-12 text-white hover:bg-white/15 hover:text-white" aria-label="Share or save photo" onClick={share} data-testid="photo-share">
          <Share2 className="size-6" />
        </Button>
        <Button variant="ghost" className="size-12 text-white hover:bg-white/15 hover:text-white" aria-label="Close" onClick={onClose}>
          <X className="size-7" />
        </Button>
      </div>

      <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden">
        {src ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={src}
            alt={c.name}
            className="max-h-full max-w-full object-contain select-none"
            style={{ transform: `translateX(${dx}px)`, transition: dx ? "none" : "transform 0.2s" }}
            draggable={false}
          />
        ) : (
          <Loader2 className="size-8 animate-spin" />
        )}
        {index > 0 && (
          <button
            type="button"
            aria-label="Previous photo"
            onClick={() => go(-1)}
            className="absolute top-1/2 left-2 flex size-12 -translate-y-1/2 items-center justify-center rounded-full bg-black/50 hover:bg-black/70"
          >
            <ChevronLeft className="size-7" />
          </button>
        )}
        {index < total - 1 && (
          <button
            type="button"
            aria-label="Next photo"
            onClick={() => go(1)}
            className="absolute top-1/2 right-2 flex size-12 -translate-y-1/2 items-center justify-center rounded-full bg-black/50 hover:bg-black/70"
            data-testid="photo-next"
          >
            <ChevronRight className="size-7" />
          </button>
        )}
      </div>

      <div className="pb-safe px-4 pt-3 pb-4" data-testid="photo-caption">
        {extra && <p className="text-sm font-medium text-white/80">{extra}</p>}
        <p className="text-sm text-white/70">
          {p.number} · {c.room}
          {"prestart" in c && c.prestart && (
            <span className="ml-2 inline-block rounded-full bg-sky-600 px-2 py-0.5 align-middle text-xs font-semibold text-white" data-testid="prestart-badge">
              Pre-Start
            </span>
          )}
        </p>
        <p className="text-lg font-semibold leading-tight">
          {c.name}
          {c.saved && (
            <span className="ml-2 inline-block rounded-full bg-emerald-600 px-2 py-0.5 align-middle text-xs font-semibold text-white" data-testid="saved-badge">
              Saved by client
            </span>
          )}
        </p>
        {c.price && <p className="text-sm text-white/80 tabular-nums">{c.price}</p>}
        {onMoveToPreStart && (
          <button
            type="button"
            className="mt-1 text-sm text-white/80 underline underline-offset-2"
            data-testid="photo-move-prestart"
            onClick={async () => {
              const ok = await onMoveToPreStart(p);
              if (!ok) return;
              if (total <= 1) onClose();
              else if (index >= total - 1) setIndex(index - 1);
            }}
          >
            Move to Pre-Start photos
          </button>
        )}
      </div>
    </div>
  );
}

/** Green "Saved" tag on a photo thumbnail whose item(s) the client kept. */
export function SavedBadge() {
  return (
    <span
      className="absolute right-1 bottom-6 rounded-full bg-emerald-600 px-1.5 py-0.5 text-[10px] font-bold text-white shadow"
      data-testid="saved-badge"
    >
      Saved
    </span>
  );
}
