"use client";

import { useEffect, useRef, useState } from "react";
import { Camera, Check, CloudUpload, Loader2, PenLine, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { grabFrame } from "@/lib/image";
import { captureJobPhoto, pendingUploads, setStage, useJobPhotos } from "@/lib/job-photos/store";
import { createRoom, ensureJob, getState, selectRoom, useStore } from "@/lib/store";
import { StagePicker } from "./stage-picker";
import { useCurrentJob } from "./shared";

export function JobPhotoCamera({
  onClose,
  onUseNativeCamera,
  onOpenPhoto,
}: {
  onClose: () => void;
  onUseNativeCamera: () => void;
  onOpenPhoto: (id: string) => void;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [flashKey, setFlashKey] = useState(0);
  const [shots, setShots] = useState<string[]>([]);
  const [processing, setProcessing] = useState(0);
  const { job, rooms } = useCurrentJob();
  const currentRoomId = useStore((s) => s.currentRoomId);
  const stage = useJobPhotos((s) => s.stage);
  const lastShot = useJobPhotos((s) => s.photos.find((p) => p.id === shots[shots.length - 1]));
  const pending = useJobPhotos((s) => pendingUploads(s));
  const online = useStore((s) => s.online);

  useEffect(() => {
    let stream: MediaStream | null = null;
    let cancelled = false;
    (async () => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setError("This browser can't open the camera inside the app.");
        return;
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1440 } },
          audio: false,
        });
        if (cancelled) return stream.getTracks().forEach((t) => t.stop());
        const video = videoRef.current!;
        video.srcObject = stream;
        await video.play().catch(() => {});
        setReady(true);
      } catch (e) {
        const name = (e as Error).name;
        setError(
          name === "NotAllowedError"
            ? "Camera permission was denied. Allow camera access in Settings, or use the phone camera."
            : "Couldn't start the camera.",
        );
      }
    })();
    ensureJob();
    return () => {
      cancelled = true;
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  const shoot = async () => {
    const video = videoRef.current;
    if (!video || video.readyState < 2) return;
    const frame = grabFrame(video);
    navigator.vibrate?.(25);
    setFlashKey((k) => k + 1);
    setProcessing((n) => n + 1);
    try {
      const photo = await captureJobPhoto(frame);
      setShots((s) => [...s, photo.id]);
    } catch (e) {
      toast.error((e as Error).message || "Couldn't save that photo");
    } finally {
      setProcessing((n) => n - 1);
    }
  };

  const changeRoom = async (value: string) => {
    if (value === "__new") {
      const name = window.prompt("Room or area name");
      const jobId = getState().currentJobId ?? (await ensureJob()).id;
      if (name?.trim()) selectRoom((await createRoom(jobId, name)).id);
      return;
    }
    selectRoom(value || null);
  };

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-black text-white" data-testid="job-photo-camera">
      <video ref={videoRef} playsInline muted autoPlay className="absolute inset-0 size-full object-cover" />
      {flashKey > 0 && <div key={flashKey} className="animate-flash pointer-events-none absolute inset-0 bg-white" />}

      <div className="pt-safe relative z-10 bg-gradient-to-b from-black/75 to-transparent">
        <div className="flex items-center gap-2 p-3 pb-2">
          <Button
            variant="ghost"
            aria-label="Close camera"
            className="size-14 rounded-full bg-black/40 text-white hover:bg-black/60 hover:text-white"
            onClick={onClose}
          >
            <X className="size-7" />
          </Button>
          <div className="min-w-0 flex-1 text-center">
            <p className="truncate text-sm text-white/75">{job?.address || job?.name || "Today's job"}</p>
            <select
              aria-label="Room or area"
              value={currentRoomId ?? ""}
              onChange={(e) => changeRoom(e.target.value)}
              className="mx-auto mt-0.5 h-10 max-w-full rounded-full border border-white/30 bg-black/50 px-4 text-base font-semibold text-white"
            >
              <option value="">No room</option>
              {rooms.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
              <option value="__new">+ New room / area…</option>
            </select>
          </div>
          <div className="flex size-14 flex-col items-center justify-center rounded-full bg-black/40 text-center leading-none">
            <span className="text-lg font-bold tabular-nums" data-testid="jp-shot-count">
              {shots.length}
            </span>
            <span className="text-[10px] text-white/70">shots</span>
          </div>
        </div>
        <div className="px-3 pb-3">
          <StagePicker value={stage} onChange={setStage} variant="camera" />
        </div>
      </div>

      <div className="relative z-10 flex flex-1 items-center justify-center p-6">
        {error ? (
          <div className="max-w-sm rounded-2xl bg-black/80 p-5 text-center">
            <Camera className="mx-auto mb-3 size-10 text-white/70" />
            <p className="mb-4 text-base">{error}</p>
            <Button className="h-14 w-full text-lg" onClick={onUseNativeCamera}>
              Use phone camera
            </Button>
          </div>
        ) : !ready ? (
          <Loader2 className="size-10 animate-spin text-white/70" />
        ) : null}
      </div>

      <div className="pb-safe relative z-10 bg-gradient-to-t from-black/85 to-transparent">
        <div className="flex items-center justify-between gap-4 px-6 pb-4 pt-4">
          <div className="relative size-16">
            {lastShot && (
              <button
                type="button"
                aria-label="Mark up or add a note to the last photo"
                data-testid="jp-last-shot"
                onClick={() => onOpenPhoto(lastShot.id)}
                className="relative block size-16 overflow-hidden rounded-xl border-2 border-white/80"
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={lastShot.thumb} alt="" className="size-full object-cover" />
                <span className="absolute inset-x-0 bottom-0 flex items-center justify-center bg-black/60 py-0.5">
                  <PenLine className="size-3.5" />
                </span>
              </button>
            )}
            {processing > 0 && <Loader2 className="absolute -right-2 -top-2 size-6 animate-spin rounded-full bg-black/70 p-1" />}
          </div>
          <button
            type="button"
            aria-label="Take job photo"
            data-testid="jp-shutter"
            disabled={!ready}
            onClick={shoot}
            className="flex size-24 items-center justify-center rounded-full border-[6px] border-white bg-white/20 transition active:scale-90 disabled:opacity-40"
          >
            <span className="size-[72px] rounded-full bg-white" />
          </button>
          <Button className="h-16 min-w-16 rounded-full px-5 text-lg font-semibold" onClick={onClose} aria-label="Done">
            <Check className="size-6" /> Done
          </Button>
        </div>
        <p className="flex items-center justify-center gap-1.5 pb-3 text-center text-sm text-white/75" data-testid="jp-camera-status">
          <CloudUpload className="size-4" />
          {pending
            ? online
              ? `Uploading ${pending}…`
              : `${pending} saved, will upload when back online`
            : "Saved to the job, not to your Camera Roll"}
        </p>
      </div>
    </div>
  );
}
