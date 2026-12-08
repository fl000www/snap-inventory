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
  photoFile,
  type GalleryPhoto,
} from "@/lib/photos";
import { getPhotoBlob, useStore } from "@/lib/store";
import { itemDisposition, type Item, type Job, type Room } from "@/lib/types";

export function caption(p: GalleryPhoto, priced: boolean) {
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
  const photos = useMemo(() => galleryPhotos(rooms, items), [rooms, items]);
  const [index, setIndex] = useState<number | null>(null);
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

  const downloadZip = async () => {
    if (!photos.length) return;
    setZipping("Preparing…");
    try {
      const blob = await buildPhotosZip(photos, (d, t) => setZipping(`Packing ${d}/${t}`));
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
      const files = (await Promise.all(photos.map(photoFile))).filter((f): f is File => !!f);
      if (canShareFiles(files)) {
        await navigator.share({ files, title: job.name });
      } else {
        const blob = await buildPhotosZip(photos);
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
              {job.name} · {photos.length} photo{photos.length === 1 ? "" : "s"}
            </p>
          </div>
        </div>
      </header>

      <div className="flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-3 p-3">
          {photos.length > 0 && (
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
            <p className="py-16 text-center text-muted-foreground">No photos in this job yet.</p>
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

      {index !== null && photos[index] && (
        <PhotoViewer photos={photos} index={index} setIndex={setIndex} priced={priced} onClose={() => setIndex(null)} />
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
    getPhotoBlob(photoId).then((b) => {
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
