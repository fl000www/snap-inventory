"use client";

import { useMemo, useState } from "react";
import { Check, Download, ListChecks, Loader2, Share2, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { prettyDate, slug } from "@/lib/format";
import { buildPhotosZip, canShareFiles, downloadBlob, galleryPhotos, photoFile, hasRoomAssignments, preStartGallery, preStartZipFolder, type GalleryPhoto } from "@/lib/photos";
import { PreStartBadge } from "./prestart-view";
import { useStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import { caption, PhotoViewer, SavedBadge } from "./photos-gallery";

interface Entry extends GalleryPhoto {
  jobId: string;
  jobName: string;
  jobDate: string;
  priced: boolean;
}

interface JobGroup {
  jobId: string;
  name: string;
  date: string;
  photos: Entry[];
}

const SHARE_CHUNK = 20;

/** Read-only overview of every photo in every job. Nothing here writes to the database. */
export function AllPhotosView() {
  const jobs = useStore((s) => s.jobs);
  const rooms = useStore((s) => s.rooms);
  const items = useStore((s) => s.items);
  const thumbs = useStore((s) => s.thumbs);
  const preStartAll = useStore((s) => s.preStart);
  const [category, setCategory] = useState<"all" | "inventory" | "prestart">("all");
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [viewer, setViewer] = useState<number | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [shareQueue, setShareQueue] = useState<File[][] | null>(null);

  const groups = useMemo<JobGroup[]>(() => {
    const sortedJobs = [...jobs].sort((a, b) => b.createdAt - a.createdAt);
    return sortedJobs
      .map((job) => {
        const jobRooms = rooms.filter((r) => r.jobId === job.id);
        const jobItems = items.filter((i) => i.jobId === job.id);
        const inventory = galleryPhotos(jobRooms, jobItems);
        const pre = preStartGallery(preStartAll.filter((p) => p.jobId === job.id), jobRooms);
        const photos = [...(category === "prestart" ? [] : inventory), ...(category === "inventory" ? [] : pre)].map((p) => ({
          ...p,
          jobId: job.id,
          jobName: job.name,
          jobDate: job.date,
          priced: job.includePrices !== false,
        }));
        return { jobId: job.id, name: job.name, date: job.date, photos };
      })
      .filter((g) => g.photos.length);
  }, [jobs, rooms, items, preStartAll, category]);

  const all = useMemo(() => groups.flatMap((g) => g.photos), [groups]);
  const selectedEntries = all.filter((p) => selected.has(p.photoId));
  const preStartCount = preStartAll.length;
  const inventoryCount = useMemo(() => jobs.reduce((n, j) => n + galleryPhotos(rooms.filter((r) => r.jobId === j.id), items.filter((i) => i.jobId === j.id)).length, 0), [jobs, rooms, items]);

  const toggle = (id: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const setMany = (ids: string[], on: boolean) =>
    setSelected((s) => {
      const n = new Set(s);
      for (const id of ids) {
        if (on) n.add(id);
        else n.delete(id);
      }
      return n;
    });
  const exitSelect = () => {
    setSelecting(false);
    setSelected(new Set());
    setShareQueue(null);
  };

  const folderName = (g: { name: string; date: string }, used: Map<string, number>) => {
    const base = `${slug(g.name)}_${g.date || "no-date"}`;
    const k = used.get(base) ?? 0;
    used.set(base, k + 1);
    return k ? `${base}-${k + 1}` : base;
  };

  const downloadZip = async () => {
    if (!selectedEntries.length) return;
    setBusy("Preparing…");
    try {
      const used = new Map<string, number>();
      const folders = new Map<string, string>();
      for (const g of groups) if (g.photos.some((p) => selected.has(p.photoId))) folders.set(g.jobId, folderName(g, used));
      const blob = await buildPhotosZip(selectedEntries, (d, t) => setBusy(`Packing ${d}/${t}`), (p) => {
        const jobFolder = folders.get((p as Entry).jobId) ?? "job";
        if (p.kind !== "prestart") return jobFolder;
        const jobPre = groups.find((g) => g.jobId === (p as Entry).jobId)?.photos.filter((x) => x.kind === "prestart") ?? [];
        return preStartZipFolder(p, hasRoomAssignments(jobPre), jobFolder);
      });
      downloadBlob(blob, `snap-inventory-photos-${new Date().toISOString().slice(0, 10)}.zip`);
    } catch (e) {
      console.error(e);
      toast.error("Couldn't build the ZIP. Try again.");
    } finally {
      setBusy(null);
    }
  };

  const share = async () => {
    if (!selectedEntries.length) return;
    setBusy("Preparing…");
    try {
      const files = (await Promise.all(selectedEntries.map(photoFile))).filter((f): f is File => !!f);
      if (typeof navigator.share !== "function") {
        toast.message("Sharing isn't available in this browser. Use Download ZIP instead.");
        return;
      }
      // Some phones limit how many files one share can carry; split into chunks.
      const chunks: File[][] = [];
      let rest = files;
      while (rest.length) {
        let n = Math.min(SHARE_CHUNK, rest.length);
        while (n > 1 && !canShareFiles(rest.slice(0, n))) n = Math.floor(n / 2);
        if (!canShareFiles(rest.slice(0, n))) {
          toast.message("This browser can't share photo files. Use Download ZIP instead.");
          return;
        }
        chunks.push(rest.slice(0, n));
        rest = rest.slice(n);
      }
      if (chunks.length === 1) {
        await navigator.share({ files: chunks[0], title: "Snap Inventory photos" });
      } else {
        setShareQueue(chunks);
        toast.message(`${files.length} photos — share them in ${chunks.length} batches.`);
      }
    } catch (e) {
      if ((e as Error).name !== "AbortError") toast.error("Couldn't share the photos.");
    } finally {
      setBusy(null);
    }
  };

  const shareNext = async () => {
    if (!shareQueue?.length) return;
    try {
      await navigator.share({ files: shareQueue[0], title: "Snap Inventory photos" });
      setShareQueue((q) => (q && q.length > 1 ? q.slice(1) : null));
    } catch (e) {
      if ((e as Error).name !== "AbortError") toast.error("Couldn't share this batch.");
    }
  };


  const allSelected = all.length > 0 && selectedEntries.length === all.length;

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-3 pt-3 pb-6" data-testid="all-photos">
      <div className="flex items-center gap-2 px-1">
        <div className="min-w-0 flex-1">
          <h1 className="text-xl font-bold">All photos</h1>
          <p className="text-sm text-muted-foreground">
            {all.length} photo{all.length === 1 ? "" : "s"} in {groups.length} job{groups.length === 1 ? "" : "s"}
          </p>
        </div>
        {all.length > 0 && (
          <Button
            variant={selecting ? "default" : "outline"}
            className="h-11 text-base"
            onClick={() => (selecting ? exitSelect() : setSelecting(true))}
            data-testid="all-select-mode"
          >
            {selecting ? <X className="size-4" /> : <ListChecks className="size-4" />} {selecting ? "Done" : "Select"}
          </Button>
        )}
      </div>

      <div className="flex gap-1 rounded-xl bg-muted p-1" role="tablist" aria-label="Photo category" data-testid="all-category">
        {(
          [
            ["all", "All", inventoryCount + preStartCount],
            ["inventory", "Inventory", inventoryCount],
            ["prestart", "Pre-Start", preStartCount],
          ] as const
        ).map(([id, label, n]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={category === id}
            data-testid={"all-category-" + id}
            onClick={() => {
              setCategory(id);
              setViewer(null);
            }}
            className={cn(
              "h-11 flex-1 rounded-lg px-2 text-sm font-semibold transition",
              category === id ? "bg-background text-foreground shadow" : "text-muted-foreground",
            )}
          >
            {label} <span className="tabular-nums opacity-70">({n})</span>
          </button>
        ))}
      </div>

      {selecting && (
        <div className="sticky top-16 z-20 flex flex-col gap-2 rounded-2xl border bg-background/95 p-2 shadow-lg backdrop-blur" data-testid="all-select-bar">
          <div className="flex items-center gap-2">
            <p className="flex-1 px-2 text-sm font-medium" data-testid="all-selected-count">
              {selectedEntries.length} selected
            </p>
            <Button variant="ghost" className="h-10 text-sm" onClick={() => setMany(all.map((p) => p.photoId), !allSelected)} data-testid="all-select-all">
              {allSelected ? "Clear all" : "Select all"}
            </Button>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <Button className="h-12 text-base" disabled={!selectedEntries.length || !!busy} onClick={share} data-testid="all-share">
              <Share2 className="size-5" /> Share
            </Button>
            <Button variant="outline" className="h-12 text-base" disabled={!selectedEntries.length || !!busy} onClick={downloadZip} data-testid="all-zip">
              {busy ? <Loader2 className="size-5 animate-spin" /> : <Download className="size-5" />} {busy ?? "Download ZIP"}
            </Button>
          </div>
          {shareQueue && shareQueue.length > 0 && (
            <Button className="h-12 text-base" onClick={shareNext} data-testid="all-share-next">
              <Share2 className="size-5" /> Share next batch ({shareQueue[0].length} photos, {shareQueue.length} left)
            </Button>
          )}
        </div>
      )}

      {groups.length === 0 && (
        <p className="py-16 text-center text-muted-foreground">
          {category === "prestart" ? "No Pre-Start photos yet." : "No photos yet. Take or import photos first."}
        </p>
      )}

      {groups.map((g) => {
        const ids = g.photos.map((p) => p.photoId);
        const jobAll = ids.every((id) => selected.has(id));
        return (
          <section key={g.jobId} className="flex flex-col gap-2" data-testid="all-job-group">
            <div className="flex items-center gap-2 px-1 pt-2">
              <div className="min-w-0 flex-1">
                <h2 className="truncate text-lg font-bold">{g.name}</h2>
                <p className="text-sm text-muted-foreground">
                  {prettyDate(g.date)} · {g.photos.length} photo{g.photos.length === 1 ? "" : "s"}
                </p>
              </div>
              {selecting && (
                <Button variant="outline" className="h-10 text-sm" onClick={() => setMany(ids, !jobAll)} data-testid="all-select-job">
                  {jobAll ? "Clear job" : "Select job"}
                </Button>
              )}
            </div>
            <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-4">
              {g.photos.map((p) => {
                const idx = all.indexOf(p);
                const isSel = selected.has(p.photoId);
                return (
                  <button
                    key={p.photoId}
                    type="button"
                    onClick={() => (selecting ? toggle(p.photoId) : setViewer(idx))}
                    aria-pressed={selecting ? isSel : undefined}
                    aria-label={`Photo ${p.number}, ${p.roomName ?? "No room"}`}
                    className={cn("relative aspect-square overflow-hidden rounded-lg bg-muted", selecting && isSel && "ring-3 ring-primary")}
                    data-testid="all-photo-tile"
                  >
                    {thumbs[p.photoId] && (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={thumbs[p.photoId]} alt="" className="size-full object-cover" loading="lazy" />
                    )}
                    {p.kind === "prestart" ? (
                      <PreStartBadge />
                    ) : (
                      <span className="absolute top-1 left-1 max-w-[80%] truncate rounded-md bg-black/65 px-1.5 py-0.5 text-[11px] font-medium text-white">
                        {p.roomName ?? "No room"}
                      </span>
                    )}
                    {selecting && (
                      <span
                        className={cn(
                          "absolute top-1 right-1 flex size-6 items-center justify-center rounded-full border-2",
                          isSel ? "border-primary bg-primary text-primary-foreground" : "border-white bg-black/30",
                        )}
                      >
                        {isSel && <Check className="size-4" />}
                      </span>
                    )}
                    <span className="absolute inset-x-0 bottom-0 truncate bg-gradient-to-t from-black/75 to-transparent px-1.5 pt-4 pb-1 text-left text-[11px] font-medium text-white">
                      {p.kind === "prestart" && p.note?.trim() ? p.note : p.number}
                    </span>
                    {caption(p, false).saved && <SavedBadge />}
                  </button>
                );
              })}
            </div>
          </section>
        );
      })}

      {viewer !== null && all[viewer] && (
        <PhotoViewer
          photos={all}
          index={viewer}
          setIndex={(i) => setViewer(i)}
          pricedFor={(p) => (p as Entry).priced}
          extraCaption={(p) => (p as Entry).jobName}
          onClose={() => setViewer(null)}
        />
      )}
    </div>
  );
}
