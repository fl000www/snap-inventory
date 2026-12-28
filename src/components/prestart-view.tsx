"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  Camera,
  Check,
  ChevronLeft,
  ChevronRight,
  Download,
  ImagePlus,
  ListChecks,
  Loader2,
  Pencil,
  Share2,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { slug } from "@/lib/format";
import { loadCameraMode } from "@/lib/settings";
import {
  buildPhotosZip,
  canShareFiles,
  downloadBlob,
  formatTakenAt,
  hasRoomAssignments,
  isIOS,
  photoFile,
  preStartGallery,
  preStartZipFolder,
  PRESTART_FOLDER,
  type GalleryPhoto,
} from "@/lib/photos";
import {
  addPreStartShot,
  deletePreStartPhotos,
  getPreStartBlob,
  importPreStartPhotos,
  movePreStartToInventory,
  setPreStartRoomManual,
  updatePreStartNote,
  useStore,
} from "@/lib/store";
import type { Job } from "@/lib/types";
import { cn } from "@/lib/utils";
import { autoSortPreStart, queueAutoSort, useSortProgress } from "@/lib/room-sort-client";
import { CameraOverlay } from "./camera-overlay";
import { DocuSketchImport } from "./docusketch-import";
import { RoomPicker } from "./room-picker";
import { ConfirmDialog } from "./shared";

/** Small blue "Pre-Start" tag on a thumbnail. */
export function PreStartBadge({ className }: { className?: string }) {
  return (
    <span
      className={cn("absolute top-1 left-1 rounded-md bg-sky-600 px-1.5 py-0.5 text-[10px] font-bold text-white shadow", className)}
      data-testid="prestart-badge"
    >
      Pre-Start
    </span>
  );
}

function importError(failed: string[]) {
  return (
    failed.length +
    " photo" +
    (failed.length === 1 ? "" : "s") +
    " couldn't be opened" +
    (failed.some((n) => /\.hei[cf]$/i.test(n)) ? " (HEIC isn't supported in this browser)" : "") +
    "."
  );
}

/** Pre-Start jobsite photos of one job: capture, import, caption, view, select, share, ZIP, delete. */
export function PreStartView({ job, onClose }: { job: Job; onClose: () => void }) {
  const all = useStore((s) => s.preStart);
  const thumbs = useStore((s) => s.thumbs);
  const importing = useStore((s) => s.preStartImporting);
  const allRooms = useStore((s) => s.rooms);
  const rooms = useMemo(() => allRooms.filter((r) => r.jobId === job.id).sort((a, b) => a.createdAt - b.createdAt), [allRooms, job.id]);
  const photos = useMemo(() => preStartGallery(all.filter((p) => p.jobId === job.id), rooms), [all, job.id, rooms]);
  const progress = useSortProgress();
  const [sorting, setSorting] = useState(false);
  const [filter, setFilter] = useState("all");
  const [groupOverride, setGroupOverride] = useState<boolean | null>(null);
  const [moveRoomOpen, setMoveRoomOpen] = useState(false);
  const grouped = groupOverride ?? hasRoomAssignments(photos);
  const roomGroups = rooms.map((room) => ({ id: room.id, name: room.name, photos: photos.filter((p) => p.roomId === room.id) }));
  roomGroups.push({ id: "unsorted", name: "Unsorted", photos: photos.filter((p) => !p.roomId) });
  const activeFilter = filter === "all" || filter === "unsorted" || rooms.some((r) => r.id === filter) ? filter : "all";
  const filtered = photos.filter((p) => activeFilter === "all" || (activeFilter === "unsorted" ? !p.roomId : p.roomId === activeFilter));
  const sections = grouped
    ? roomGroups.filter((group) => group.photos.length && (activeFilter === "all" || group.id === activeFilter))
    : [{ id: "all", name: "All photos", photos: filtered }];
  const displayed = sections.flatMap((section) => section.photos);

  // Track the photo itself so background sorting cannot switch the open viewer to another photo.
  const [viewerId, setViewerId] = useState<string | null>(null);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const importRef = useRef<HTMLInputElement>(null);
  const nativeRef = useRef<HTMLInputElement>(null);
  const viewerIndex = displayed.findIndex((p) => p.photoId === viewerId);

  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && viewerIndex < 0 && !cameraOpen && !moveRoomOpen && !confirmDelete && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [viewerIndex, cameraOpen, moveRoomOpen, confirmDelete, onClose]);

  const sortRooms = async () => {
    if (sorting || progress) return;
    setSorting(true);
    try {
      const result = await autoSortPreStart(job.id, photos.every((p) => p.roomId) ? "all" : "unsorted");
      const message = `Sorted ${result.sorted} photos into rooms, ${result.unsorted + result.failed} need review`;
      if (result.error) toast.error(`${message}. ${result.error}`);
      else toast.success(message);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't sort photos. Please try again.");
    } finally {
      setSorting(false);
    }
  };

  const takePhotos = () => {
    if (loadCameraMode() === "inapp" && "mediaDevices" in navigator) setCameraOpen(true);
    else nativeRef.current?.click();
  };

  const onNative = async (list: FileList | null) => {
    const files = Array.from(list ?? []);
    let failed = 0;
    for (const f of files) {
      try {
        await addPreStartShot(job.id, f);
      } catch {
        failed++;
      }
    }
    if (files.length > failed) queueAutoSort(job.id);
    if (failed) toast.error(failed + " photo(s) couldn't be saved.");
    else if (files.length) toast.success(files.length + " Pre-Start photo" + (files.length === 1 ? "" : "s") + " added");
  };

  const onImport = async (list: FileList | null) => {
    const files = Array.from(list ?? []);
    if (!files.length) return;
    const { added, failed } = await importPreStartPhotos(job.id, files);
    if (added) queueAutoSort(job.id);
    if (added) toast.success(added + " Pre-Start photo" + (added === 1 ? "" : "s") + " imported");
    if (failed.length) toast.error(importError(failed));
  };

  const toggle = (id: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const exitSelect = () => {
    setSelecting(false);
    setSelected(new Set());
  };

  const chosen = selecting && selected.size ? photos.filter((p) => selected.has(p.photoId)) : photos;
  const zipName = slug(job.name) + "-pre-start-photos.zip";
  const zipGrouped = hasRoomAssignments(photos);
  const folderFor = (p: GalleryPhoto) => preStartZipFolder(p, zipGrouped);

  const downloadZip = async (list: GalleryPhoto[]) => {
    if (!list.length) return;
    setBusy("Preparing…");
    try {
      const blob = await buildPhotosZip(list, (d, t) => setBusy("Packing " + d + "/" + t), folderFor);
      downloadBlob(blob, zipName);
    } catch (e) {
      console.error(e);
      toast.error("Couldn't build the ZIP. Try again.");
    } finally {
      setBusy(null);
    }
  };

  const share = async (list: GalleryPhoto[]) => {
    if (!list.length) return;
    setBusy("Preparing…");
    try {
      const files = (await Promise.all(list.map(photoFile))).filter((f): f is File => !!f);
      if (canShareFiles(files)) await navigator.share({ files, title: job.name + " – Pre-Start photos" });
      else {
        const blob = await buildPhotosZip(list, undefined, folderFor);
        downloadBlob(blob, zipName);
      }
    } catch (e) {
      if ((e as Error).name !== "AbortError") toast.error("Couldn't share the photos.");
    } finally {
      setBusy(null);
    }
  };

  const ios = isIOS();
  const allSelected = displayed.length > 0 && displayed.every((p) => selected.has(p.photoId));

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-background" data-testid="prestart-view" role="dialog" aria-label="Pre-Start photos">
      <header className="pt-safe border-b">
        <div className="mx-auto flex h-14 w-full max-w-3xl items-center gap-2 px-2">
          <Button variant="ghost" className="size-12" aria-label="Back" onClick={onClose} data-testid="prestart-back">
            <ArrowLeft className="size-6" />
          </Button>
          <div className="min-w-0 flex-1">
            <p className="truncate font-bold leading-tight">Pre-Start photos</p>
            <p className="truncate text-sm text-muted-foreground" data-testid="prestart-count">
              {job.name} · {photos.length} photo{photos.length === 1 ? "" : "s"}
            </p>
          </div>
          {photos.length > 0 && (
            <Button
              variant={selecting ? "default" : "outline"}
              className="h-11 text-base"
              onClick={() => (selecting ? exitSelect() : setSelecting(true))}
              data-testid="prestart-select-mode"
            >
              {selecting ? <X className="size-4" /> : <ListChecks className="size-4" />} {selecting ? "Done" : "Select"}
            </Button>
          )}
        </div>
      </header>

      <div className="flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-3 p-3">
          <p className="px-1 text-sm text-muted-foreground">
            Jobsite photos taken before work starts. Import rooms or use auto-sort to organize them. No item analysis or prices.
          </p>
          <DocuSketchImport job={job} />
          <div className="grid grid-cols-2 gap-2">
            <Button className="h-14 text-base" onClick={takePhotos} data-testid="prestart-camera">
              <Camera className="size-5" /> Take photos
            </Button>
            <Button
              variant="outline"
              className="h-14 text-base"
              disabled={!!importing}
              onClick={() => importRef.current?.click()}
              data-testid="prestart-import"
            >
              {importing ? <Loader2 className="size-5 animate-spin" /> : <ImagePlus className="size-5" />}
              {importing ? "Importing " + importing.done + "/" + importing.total + "…" : "Import photos"}
            </Button>
          </div>
          {rooms.length > 0 && photos.length > 0 && (
            <Button variant="secondary" className="h-12 text-base" disabled={sorting || !!progress} onClick={() => void sortRooms()} data-testid="prestart-autosort">
              {sorting || progress?.jobId === job.id ? <Loader2 className="size-5 animate-spin" /> : <Sparkles className="size-5" />}
              <span role="status">{progress?.jobId === job.id ? `Sorting ${progress.done}/${progress.total}…` : sorting ? "Sorting…" : "Auto-sort rooms"}</span>
            </Button>
          )}
          {rooms.length > 0 && (
            <>
              <div className="-mx-3 flex gap-2 overflow-x-auto px-3 py-1 [scrollbar-width:none]" data-testid="prestart-room-filter" aria-label="Filter photos by room">
                {[{ id: "all", name: "All", photos }, ...roomGroups].map((room) => (
                  <button
                    key={room.id}
                    type="button"
                    className={cn("h-11 shrink-0 rounded-full border px-4 text-base font-medium", activeFilter === room.id ? "border-foreground bg-foreground text-background" : "active:bg-muted")}
                    aria-pressed={activeFilter === room.id}
                    onClick={() => { setFilter(room.id); setSelected(new Set()); }}
                    data-testid="prestart-room-chip"
                    data-room-id={room.id}
                  >
                    {room.name} ({room.photos.length})
                  </button>
                ))}
              </div>
              <label className="flex min-h-12 cursor-pointer items-center justify-between gap-3 rounded-xl bg-muted/50 px-3">
                <span className="text-base font-medium">Group by room</span>
                <Switch checked={grouped} onCheckedChange={setGroupOverride} data-testid="prestart-group-toggle" />
              </label>
            </>
          )}
          <input
            ref={importRef}
            type="file"
            accept="image/*,.heic,.heif"
            multiple
            className="hidden"
            data-testid="prestart-import-input"
            onChange={(e) => {
              onImport(e.target.files);
              e.target.value = "";
            }}
          />
          <input
            ref={nativeRef}
            type="file"
            accept="image/*"
            capture="environment"
            className="hidden"
            data-testid="prestart-native-input"
            onChange={(e) => {
              onNative(e.target.files);
              e.target.value = "";
            }}
          />

          {selecting ? (
            <div className="sticky top-0 z-20 flex flex-col gap-2 rounded-2xl border bg-background/95 p-2 shadow-lg backdrop-blur" data-testid="prestart-select-bar">
              <div className="flex items-center gap-2">
                <p className="flex-1 px-2 text-sm font-medium" data-testid="prestart-selected-count">
                  {selected.size} selected
                </p>
                <Button
                  variant="ghost"
                  className="h-10 text-sm"
                  onClick={() => setSelected(allSelected ? new Set() : new Set(displayed.map((p) => p.photoId)))}
                  data-testid="prestart-select-all"
                >
                  {allSelected ? "Clear all" : "Select all"}
                </Button>
              </div>
              <div className="grid grid-cols-3 gap-2">
                <Button className="h-12 px-2 text-base" disabled={!selected.size || !!busy} onClick={() => share(chosen)} data-testid="prestart-share">
                  <Share2 className="size-5" /> Share
                </Button>
                <Button variant="outline" className="h-12 px-2 text-base" disabled={!selected.size || !!busy} onClick={() => downloadZip(chosen)} data-testid="prestart-zip-selected">
                  <Download className="size-5" /> ZIP
                </Button>
                <Button
                  variant="outline"
                  className="h-12 px-2 text-base text-destructive"
                  disabled={!selected.size || !!busy}
                  onClick={() => setConfirmDelete(true)}
                  data-testid="prestart-delete"
                >
                  <Trash2 className="size-5" /> Delete
                </Button>
              </div>
              <Button variant="outline" className="h-12 text-base" disabled={!selected.size || !!busy} onClick={() => setMoveRoomOpen(true)} data-testid="prestart-move-room">
                <Pencil className="size-4" /> Move to room
              </Button>
            </div>
          ) : (
            photos.length > 0 && (
              <div className="grid grid-cols-2 gap-2">
                {ios && (
                  <Button variant="outline" className="h-12 text-base" disabled={!!busy} onClick={() => share(photos)} data-testid="prestart-share-all">
                    <Share2 className="size-5" /> Save all
                  </Button>
                )}
                <Button
                  variant="secondary"
                  className={cn("h-12 text-base", !ios && "col-span-2")}
                  disabled={!!busy}
                  onClick={() => downloadZip(photos)}
                  data-testid="prestart-zip"
                >
                  {busy ? <Loader2 className="size-5 animate-spin" /> : <Download className="size-5" />}
                  {busy ?? "Download all (ZIP)"}
                </Button>
              </div>
            )
          )}

          {photos.length === 0 ? (
            <div className="flex flex-col items-center gap-2 rounded-2xl border border-dashed p-8 text-center" data-testid="prestart-empty">
              <Camera className="size-10 text-muted-foreground" />
              <p className="font-medium">No Pre-Start photos yet</p>
              <p className="text-sm text-muted-foreground">Take photos of the jobsite before work starts, or import them from the camera roll.</p>
            </div>
          ) : (
            <div className="space-y-4" data-testid="prestart-grid">
              {displayed.length === 0 && <p className="py-8 text-center text-sm text-muted-foreground">No photos in this room yet.</p>}
              {sections.map((section) => (
                <section key={section.id}>
                  {grouped && <h2 className="mb-2 break-words text-base font-semibold">{section.name} ({section.photos.length})</h2>}
                  <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
                    {section.photos.map((p) => {
                      const isSel = selected.has(p.photoId);
                      const needsReview = rooms.length > 0 && (!p.roomId || (p.roomSource === "ai" && p.aiRoomConfidence === "low"));
                      return (
                        <button
                          key={p.photoId}
                          type="button"
                          onClick={() => (selecting ? toggle(p.photoId) : setViewerId(p.photoId))}
                          aria-pressed={selecting ? isSel : undefined}
                          aria-label={"Pre-Start photo " + (displayed.indexOf(p) + 1) + ": " + (p.roomName || "Unsorted") + (p.note ? ": " + p.note : "")}
                          className={cn("group relative aspect-square overflow-hidden rounded-lg bg-muted", needsReview && "ring-2 ring-amber-500", selecting && isSel && "ring-3 ring-primary")}
                          data-testid="prestart-tile"
                        >
                          {thumbs[p.photoId] && (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img src={thumbs[p.photoId]} alt="" className="size-full object-cover transition group-active:scale-95" loading="lazy" />
                          )}
                          <PreStartBadge />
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
                          <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/90 to-transparent px-1.5 pt-4 pb-1 text-left text-[11px] font-medium text-white">
                            {rooms.length > 0 && (
                            <span className={cn("block truncate rounded px-1 py-0.5", needsReview ? "bg-amber-200 text-amber-950" : "bg-black/60")} data-testid="prestart-room-badge" title={p.roomName || "Unsorted"}>
                              {p.roomSource === "ai" && p.aiRoomConfidence === "medium" && <span aria-label="Medium confidence">~ </span>}
                              {p.roomSource === "ai" && p.aiRoomConfidence === "low" && <span aria-label="Low confidence">? </span>}
                              {p.roomName || "Unsorted"}
                            </span>
                            )}
                            <span className="block truncate">{p.note?.trim() || formatTakenAt(p.takenAt)}</span>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </section>
              ))}
            </div>
          )}
        </div>
      </div>

      {viewerIndex >= 0 && displayed[viewerIndex] && (
        <PreStartViewer photos={displayed} index={viewerIndex} setIndex={(i) => setViewerId(displayed[i]?.photoId ?? null)} onClose={() => setViewerId(null)} />
      )}

      <RoomPicker rooms={rooms} open={moveRoomOpen} onOpenChange={setMoveRoomOpen} onPick={async (roomId) => {
        for (const photoId of selected) await setPreStartRoomManual(photoId, roomId);
        toast.success(`Moved ${selected.size} photos to ${rooms.find((room) => room.id === roomId)?.name || "Unsorted"}`);
        exitSelect();
      }} />

      {cameraOpen && (
        <CameraOverlay
          onClose={() => setCameraOpen(false)}
          onUseNativeCamera={() => {
            setCameraOpen(false);
            nativeRef.current?.click();
          }}
          capture={{
            label: "Pre-Start",
            hint: rooms.length ? "Keep shooting — Pre-Start photos are saved and sorted into rooms" : "Keep shooting — Pre-Start photos are saved without item analysis",
            onShot: async (frame) => {
              try {
                const photo = await addPreStartShot(job.id, frame);
                queueAutoSort(job.id);
                return photo.id;
              } catch (e) {
                toast.error("Couldn't save that photo.");
                throw e;
              }
            },
          }}
        />
      )}

      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title={"Delete " + selected.size + " Pre-Start photo" + (selected.size === 1 ? "" : "s") + "?"}
        description="This removes them from this job. Inventory items aren't affected."
        confirmLabel="Delete"
        onConfirm={async () => {
          await deletePreStartPhotos([...selected]);
          toast.success("Pre-Start photos deleted");
          exitSelect();
        }}
      />
    </div>
  );
}

function useFullPreStart(photoId: string) {
  const thumb = useStore((s) => s.thumbs[photoId]);
  const [full, setFull] = useState<{ id: string; url: string } | null>(null);
  useEffect(() => {
    let url: string | null = null;
    let alive = true;
    getPreStartBlob(photoId).then((b) => {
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

/** Fullscreen viewer for Pre-Start photos with caption editing, share, move to inventory and delete. */
export function PreStartViewer({
  photos,
  index,
  setIndex,
  extraCaption,
  onClose,
}: {
  photos: GalleryPhoto[];
  index: number;
  setIndex: (i: number) => void;
  extraCaption?: (p: GalleryPhoto) => string | null;
  onClose: () => void;
}) {
  const p = photos[index];
  const src = useFullPreStart(p.photoId);
  const total = photos.length;
  const touch = useRef<{ x: number; y: number } | null>(null);
  const [dx, setDx] = useState(0);
  const [editingNote, setEditingNote] = useState(false);
  const [note, setNote] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);

  const [roomPickerOpen, setRoomPickerOpen] = useState(false);
  const jobId = useStore((s) => s.preStart.find((photo) => photo.id === p.photoId)?.jobId);
  const allRooms = useStore((s) => s.rooms);
  const rooms = useMemo(() => allRooms.filter((room) => room.jobId === jobId).sort((a, b) => a.createdAt - b.createdAt), [allRooms, jobId]);

  const go = (d: number) => {
    const next = index + d;
    if (next >= 0 && next < total) {
      setEditingNote(false);
      setIndex(next);
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (editingNote || roomPickerOpen || confirmDelete) return;
      if (e.key === "ArrowRight") go(1);
      else if (e.key === "ArrowLeft") go(-1);
      else if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const share = async () => {
    try {
      const file = await photoFile(p);
      if (!file) return;
      if (canShareFiles([file])) await navigator.share({ files: [file], title: p.note || "Pre-Start photo" });
      else downloadBlob(file, PRESTART_FOLDER + "-" + p.fileName);
    } catch (e) {
      if ((e as Error).name !== "AbortError") toast.error("Couldn't share this photo.");
    }
  };

  const saveNote = async () => {
    await updatePreStartNote(p.photoId, note);
    setEditingNote(false);
  };

  const extra = extraCaption?.(p) ?? null;

  return (
    <div
      className="fixed inset-0 z-[60] flex flex-col bg-black text-white"
      data-testid="prestart-viewer"
      role="dialog"
      aria-label="Pre-Start photo viewer"
      onTouchStart={(e) => {
        if (roomPickerOpen || confirmDelete || editingNote) return;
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
          <span className="rounded-full bg-white/15 px-3 py-1 text-sm font-semibold tabular-nums" data-testid="prestart-counter">
            {index + 1} / {total}
          </span>
        </div>
        <Button variant="ghost" className="size-12 text-white hover:bg-white/15 hover:text-white" aria-label="Share or save photo" onClick={share} data-testid="prestart-photo-share">
          <Share2 className="size-6" />
        </Button>
        <Button
          variant="ghost"
          className="size-12 text-white hover:bg-white/15 hover:text-white"
          aria-label="Delete photo"
          onClick={() => setConfirmDelete(true)}
          data-testid="prestart-photo-delete"
        >
          <Trash2 className="size-6" />
        </Button>
        <Button variant="ghost" className="size-12 text-white hover:bg-white/15 hover:text-white" aria-label="Close" onClick={onClose} data-testid="prestart-viewer-close">
          <X className="size-7" />
        </Button>
      </div>

      <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden">
        {src ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={src}
            alt={p.note || "Pre-Start photo"}
            className="max-h-full max-w-full object-contain select-none"
            style={{ transform: "translateX(" + dx + "px)", transition: dx ? "none" : "transform 0.2s" }}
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
            data-testid="prestart-next"
          >
            <ChevronRight className="size-7" />
          </button>
        )}
      </div>

      <div className="pb-safe max-h-[50dvh] overflow-y-auto px-4 pt-3 pb-4" data-testid="prestart-caption">
        {extra && <p className="text-sm font-medium text-white/80">{extra}</p>}
        <p className="text-sm text-white/70">
          {p.number}
          <span className="ml-2 inline-block rounded-full bg-sky-600 px-2 py-0.5 align-middle text-xs font-semibold text-white">Pre-Start</span>
        </p>
        <p className="text-lg font-semibold leading-tight" data-testid="prestart-taken">
          {formatTakenAt(p.takenAt)}
        </p>
        <div className="mt-2 rounded-xl bg-white/10 p-3" data-testid="prestart-viewer-room">
          <div className="flex items-center gap-2">
            <div className="min-w-0 flex-1">
              <p className={cn("break-words font-semibold", (!p.roomId || (p.roomSource === "ai" && p.aiRoomConfidence === "low")) && "text-amber-300")}>{p.roomName || "Unsorted"}</p>
              {p.roomSource === "ai" && p.aiRoomConfidence && <p className="text-sm text-white/70">AI · {p.aiRoomConfidence} confidence</p>}
              {p.roomSource === "manual" && <p className="text-sm text-white/70">Manually assigned</p>}
            </div>
            <Button variant="ghost" className="h-12 shrink-0 text-white hover:bg-white/15 hover:text-white" onClick={() => setRoomPickerOpen(true)} data-testid="prestart-change-room">
              <Pencil className="size-4" /> Change room
            </Button>
          </div>
          {p.roomSource === "ai" && p.aiRoomReason && <p className="mt-1 break-words text-sm text-white/80">{p.aiRoomReason}</p>}
        </div>
        {editingNote ? (
          <form
            className="mt-2 flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              saveNote();
            }}
          >
            <Input
              autoFocus
              value={note}
              maxLength={200}
              placeholder="Caption or room, e.g. Basement – north wall"
              onChange={(e) => setNote(e.target.value)}
              className="h-12 flex-1 bg-white text-base text-black"
              data-testid="prestart-note-input"
            />
            <Button type="submit" className="h-12 px-4 text-base" data-testid="prestart-note-save">
              <Check className="size-5" /> Save
            </Button>
          </form>
        ) : (
          <div className="mt-1 flex items-center gap-2">
            <p className={cn("min-w-0 flex-1 text-base", p.note?.trim() ? "text-white" : "text-white/60")} data-testid="prestart-note">
              {p.note?.trim() || "No caption"}
            </p>
            <Button
              variant="ghost"
              className="h-11 text-white hover:bg-white/15 hover:text-white"
              onClick={() => {
                setNote(p.note ?? "");
                setEditingNote(true);
              }}
              data-testid="prestart-note-edit"
            >
              <Pencil className="size-4" /> {p.note?.trim() ? "Edit caption" : "Add caption"}
            </Button>
          </div>
        )}
        <Button
          variant="ghost"
          className="mt-1 h-10 px-0 text-sm text-white/80 hover:bg-transparent hover:text-white"
          data-testid="prestart-move-inventory"
          onClick={async () => {
            const item = await movePreStartToInventory(p.photoId);
            if (item) toast.success("Moved to inventory — analyzing");
            if (total <= 1) onClose();
            else if (index >= total - 1) setIndex(index - 1);
          }}
        >
          Move to inventory (analyze as an item)
        </Button>
      </div>

      <RoomPicker rooms={rooms} open={roomPickerOpen} onOpenChange={setRoomPickerOpen} onPick={async (roomId) => {
        await setPreStartRoomManual(p.photoId, roomId);
      }} />

      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title="Delete this Pre-Start photo?"
        description="This removes it from this job. Inventory items aren't affected."
        confirmLabel="Delete"
        onConfirm={async () => {
          await deletePreStartPhotos([p.photoId]);
          if (total <= 1) onClose();
          else if (index >= total - 1) setIndex(index - 1);
        }}
      />
    </div>
  );
}
