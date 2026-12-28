"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, ChevronDown, Clock, CloudCheck, CloudOff, FileDown, FolderArchive, Loader2, MapPin, PenLine, Plus, StickyNote, HardHat } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { buildJobPhotoPdf, buildJobPhotoZip, groupJobPhotos, reportFileName } from "@/lib/job-photos/export";
import { captureJobPhoto, pendingUploads, setStage, setWatermark, useJobPhotos } from "@/lib/job-photos/store";
import { canShareFiles, downloadBlob } from "@/lib/photos";
import { loadCameraMode } from "@/lib/settings";
import { ensureJob, selectRoom, useStore } from "@/lib/store";
import { STAGE_LABEL, type JobPhoto } from "@/lib/types";
import { cn } from "@/lib/utils";
import { JobPhotoCamera } from "./job-photo-camera";
import { JobPhotoEditor } from "./job-photo-editor";
import { JobFormDialog, NewRoomDialog, useCurrentJob } from "./shared";
import { StagePicker } from "./stage-picker";

export function JobPhotosView({ onOpenJobs, onOpenSettings }: { onOpenJobs: () => void; onOpenSettings: () => void }) {
  const { job, rooms } = useCurrentJob();
  const currentRoomId = useStore((s) => s.currentRoomId);
  const online = useStore((s) => s.online);
  const stage = useJobPhotos((s) => s.stage);
  const watermark = useJobPhotos((s) => s.watermark);
  const supported = useJobPhotos((s) => s.supported);
  const blocked = useJobPhotos((s) => s.blocked);
  const server = useJobPhotos((s) => s.server);
  const uploading = useJobPhotos((s) => s.uploading);
  const queued = useJobPhotos((s) => s.queued);
  const allPhotos = useJobPhotos((s) => s.photos);
  const photos = useMemo(() => allPhotos.filter((p) => p.jobId === job?.id && !p.deleted), [allPhotos, job?.id]);
  const pending = useJobPhotos((s) => pendingUploads(s, job?.id ?? null));
  const groups = useMemo(() => groupJobPhotos(rooms, photos), [rooms, photos]);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [editing, setEditing] = useState<{ id: string; note?: boolean } | null>(null);
  const [roomDialog, setRoomDialog] = useState(false);
  const [jobDialog, setJobDialog] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const nativeRef = useRef<HTMLInputElement>(null);
  const chipsRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    chipsRef.current?.querySelector('[aria-checked="true"]')?.scrollIntoView({ block: "nearest", inline: "center" });
  }, [currentRoomId, rooms.length]);

  const shoot = () => {
    ensureJob();
    if (loadCameraMode() === "inapp" && "mediaDevices" in navigator) setCameraOpen(true);
    else nativeRef.current?.click();
  };

  const onNativeFile = async (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    try {
      const photo = await captureJobPhoto(file);
      toast.success("Photo saved to the job", {
        action: { label: "Add note", onClick: () => setEditing({ id: photo.id, note: true }) },
      });
    } catch (e) {
      toast.error((e as Error).message || "Couldn't read that photo");
    }
  };

  const deliver = async (blob: Blob, name: string) => {
    const file = new File([blob], name, { type: blob.type });
    if (canShareFiles([file])) {
      try {
        await navigator.share({ files: [file], title: name });
        return;
      } catch (e) {
        if ((e as Error).name === "AbortError") return;
      }
    }
    downloadBlob(blob, name);
  };

  const exportPdf = async () => {
    if (!job) return;
    setBusy("Preparing report…");
    try {
      const blob = await buildJobPhotoPdf(job, rooms, photos, (d, t) => setBusy(`Adding photo ${d} of ${t}`));
      await deliver(blob, reportFileName(job, "pdf"));
    } catch (e) {
      console.error(e);
      toast.error("Couldn't build the PDF report.");
    } finally {
      setBusy(null);
    }
  };

  const exportZip = async () => {
    if (!job) return;
    setBusy("Preparing ZIP…");
    try {
      const { blob, missing } = await buildJobPhotoZip(job, rooms, photos, (d, t) => setBusy(`Packing ${d} of ${t}`));
      if (missing.length) toast.warning(`${missing.length} photo${missing.length === 1 ? "" : "s"} couldn't be downloaded (offline?) and are listed as missing.`);
      await deliver(blob, reportFileName(job, "zip"));
    } catch (e) {
      console.error(e);
      toast.error("Couldn't build the ZIP.");
    } finally {
      setBusy(null);
    }
  };

  if (!supported) {
    return (
      <div className="mx-auto max-w-xl px-4 pt-6 text-center text-muted-foreground">
        Job Photos need a newer storage format that this browser couldn&apos;t set up. Reload the app to try again.
      </div>
    );
  }

  return (
    <div className="mx-auto flex w-full max-w-xl flex-col gap-4 px-4 pt-3 pb-4" data-testid="job-photos-view">
      <section className="flex flex-col gap-3">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onOpenJobs}
            className="flex min-h-12 min-w-0 items-center gap-2 rounded-full bg-muted px-4 py-2 text-left active:bg-muted/70"
          >
            <span className="text-sm text-muted-foreground">Job</span>
            <span className="max-w-[50vw] truncate font-semibold" data-testid="jp-current-job">
              {job?.name ?? "Today's job (auto)"}
            </span>
            <ChevronDown className="size-4 shrink-0 text-muted-foreground" />
          </button>
        </div>
        <button
          type="button"
          onClick={() => setJobDialog(true)}
          className="flex items-center gap-1.5 self-start text-left text-sm text-muted-foreground"
          data-testid="jp-address"
        >
          <MapPin className="size-4 shrink-0" />
          {job?.address ? <span className="truncate">{job.address}</span> : <span className="text-primary underline">Add the job address for the photo stamp</span>}
        </button>

        <div ref={chipsRef} className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 [scrollbar-width:none]" role="radiogroup" aria-label="Room or area">
          {[{ id: null as string | null, name: "No room" }, ...rooms].map((r) => (
            <button
              key={r.id ?? "none"}
              type="button"
              role="radio"
              aria-checked={currentRoomId === r.id}
              onClick={() => selectRoom(r.id)}
              className={cn(
                "h-12 shrink-0 rounded-full border px-5 text-base font-medium transition",
                currentRoomId === r.id ? "border-primary bg-primary text-primary-foreground" : "bg-background active:bg-muted",
              )}
            >
              {r.name}
            </button>
          ))}
          <button
            type="button"
            onClick={() => setRoomDialog(true)}
            className="flex h-12 shrink-0 items-center gap-1 rounded-full border border-dashed px-5 text-base font-medium text-muted-foreground"
          >
            <Plus className="size-4" /> Area
          </button>
        </div>

        <div className="grid gap-1.5">
          <StagePicker value={stage} onChange={setStage} />
          <p className="text-center text-xs text-muted-foreground">Stage: {STAGE_LABEL[stage]}. Stays set for every shot until you change it.</p>
        </div>
      </section>

      <section className="flex flex-col items-center gap-3">
        <button
          type="button"
          onClick={shoot}
          data-testid="jp-shoot"
          className="flex h-20 w-full items-center justify-center gap-3 rounded-2xl bg-primary text-2xl font-bold text-primary-foreground shadow-xl shadow-primary/30 transition active:scale-[0.98]"
        >
          <HardHat className="size-8" /> Snap job photos
        </button>
        <label className="flex w-full items-center justify-between gap-3 rounded-2xl border px-4 py-3">
          <span className="min-w-0">
            <span className="block font-medium">Stamp date, time &amp; address</span>
            <span className="block text-xs text-muted-foreground">Bottom-right corner, added on the phone before upload</span>
          </span>
          <Switch checked={watermark} onCheckedChange={(v) => setWatermark(Boolean(v))} aria-label="Stamp date, time and address" data-testid="jp-watermark" />
        </label>
        <input
          ref={nativeRef}
          type="file"
          accept="image/*"
          capture="environment"
          className="hidden"
          data-testid="jp-native-input"
          onChange={(e) => {
            onNativeFile(e.target.files);
            e.target.value = "";
          }}
        />
      </section>

      <SyncBanner
        pending={pending}
        online={online}
        uploading={uploading}
        blocked={blocked}
        storageMissing={server?.storage === "none"}
        total={photos.length}
        onOpenSettings={onOpenSettings}
      />

      {photos.length > 0 && (
        <section className="grid grid-cols-2 gap-2">
          <Button variant="outline" className="h-14 text-base" disabled={!!busy} onClick={exportPdf} data-testid="jp-export-pdf">
            <FileDown className="size-5" /> PDF report
          </Button>
          <Button variant="outline" className="h-14 text-base" disabled={!!busy} onClick={exportZip} data-testid="jp-export-zip">
            <FolderArchive className="size-5" /> ZIP by room
          </Button>
          {busy && (
            <p className="col-span-2 flex items-center justify-center gap-2 text-sm text-muted-foreground" role="status">
              <Loader2 className="size-4 animate-spin" /> {busy}
            </p>
          )}
        </section>
      )}

      {groups.length === 0 ? (
        <p className="rounded-2xl border border-dashed p-6 text-center text-sm text-muted-foreground">
          Pick the room and stage, then snap away. Photos are compressed on the phone, uploaded to the job, and never saved to your Camera Roll.
        </p>
      ) : (
        <section className="flex flex-col gap-5 pb-2" data-testid="jp-gallery">
          {groups.map((g) => (
            <div key={g.roomName} className="flex flex-col gap-2">
              <h2 className="text-lg font-semibold">{g.roomName}</h2>
              {g.stages.map(({ stage: st, photos: list }) => (
                <div key={st} className="flex flex-col gap-1.5">
                  <p className="text-sm font-medium text-muted-foreground">
                    {STAGE_LABEL[st]} · {list.length}
                  </p>
                  <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-4">
                    {list.map((p) => (
                      <PhotoTile key={p.id} photo={p} queued={!!queued[p.id]?.length} onOpen={() => setEditing({ id: p.id })} />
                    ))}
                  </div>
                </div>
              ))}
            </div>
          ))}
        </section>
      )}

      {cameraOpen && (
        <JobPhotoCamera
          onClose={() => setCameraOpen(false)}
          onUseNativeCamera={() => {
            setCameraOpen(false);
            nativeRef.current?.click();
          }}
          onOpenPhoto={(id) => setEditing({ id })}
        />
      )}
      <JobPhotoEditor photoId={editing?.id ?? null} focusNote={editing?.note} onClose={() => setEditing(null)} />
      <NewRoomDialog open={roomDialog} onOpenChange={setRoomDialog} jobId={job?.id ?? null} />
      <JobFormDialog open={jobDialog} onOpenChange={setJobDialog} job={job} />
    </div>
  );
}

function PhotoTile({ photo, queued, onOpen }: { photo: JobPhoto; queued: boolean; onOpen: () => void }) {
  const time = new Date(photo.takenAt).toLocaleTimeString("en-CA", { hour: "numeric", minute: "2-digit" });
  return (
    <button
      type="button"
      onClick={onOpen}
      data-testid="jp-tile"
      data-uploaded={photo.uploaded && !queued ? "true" : "false"}
      className="relative aspect-square overflow-hidden rounded-xl bg-muted active:opacity-80"
      aria-label={`${STAGE_LABEL[photo.stage]} photo at ${time}${photo.note ? `, note: ${photo.note}` : ""}`}
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={photo.thumb} alt="" className="size-full object-cover" />
      <span className="absolute inset-x-0 bottom-0 flex items-center gap-1 bg-gradient-to-t from-black/75 to-transparent px-1.5 pt-4 pb-1 text-[11px] font-medium text-white">
        {photo.error && queued ? (
          <AlertTriangle className="size-3.5 text-amber-300" />
        ) : queued ? (
          <Clock className="size-3.5" />
        ) : (
          <CloudCheck className="size-3.5" />
        )}
        <span className="flex-1 truncate text-left">{time}</span>
        {photo.markup?.length ? <PenLine className="size-3.5" /> : null}
        {photo.note ? <StickyNote className="size-3.5" /> : null}
      </span>
    </button>
  );
}

function SyncBanner({
  pending,
  online,
  uploading,
  blocked,
  storageMissing,
  total,
  onOpenSettings,
}: {
  pending: number;
  online: boolean;
  uploading: boolean;
  blocked: string | null;
  storageMissing: boolean;
  total: number;
  onOpenSettings: () => void;
}) {
  if (!total && !blocked) return null;
  if (blocked || (storageMissing && pending)) {
    return (
      <div className="flex items-start gap-3 rounded-2xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm" role="status" data-testid="jp-sync">
        <AlertTriangle className="mt-0.5 size-5 shrink-0 text-amber-600" />
        <div className="min-w-0 flex-1">
          <p className="font-medium">{pending} photo{pending === 1 ? "" : "s"} kept on this phone</p>
          <p className="text-muted-foreground">{blocked ?? "Photo storage isn't set up on the server."}</p>
          <button type="button" className="mt-1 font-medium text-primary underline" onClick={onOpenSettings}>
            Open settings
          </button>
        </div>
      </div>
    );
  }
  if (pending) {
    return (
      <div className="flex items-center gap-3 rounded-2xl border bg-card px-4 py-3 text-sm" role="status" data-testid="jp-sync">
        {online ? <Loader2 className="size-5 shrink-0 animate-spin text-primary" /> : <CloudOff className="size-5 shrink-0 text-amber-500" />}
        <p className="flex-1">
          <span className="font-semibold" data-testid="jp-pending">
            {pending}
          </span>{" "}
          photo{pending === 1 ? "" : "s"} {online ? (uploading ? "uploading…" : "waiting to upload") : "saved on the phone, will upload when there's signal"}
        </p>
      </div>
    );
  }
  return (
    <p className="flex items-center justify-center gap-2 text-sm text-muted-foreground" role="status" data-testid="jp-sync">
      <CloudCheck className="size-4 text-emerald-600" /> All {total} photo{total === 1 ? "" : "s"} uploaded. Nothing left on the phone.
    </p>
  );
}
