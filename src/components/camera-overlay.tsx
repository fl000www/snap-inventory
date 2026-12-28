"use client";

import { useEffect, useRef, useState } from "react";
import { Camera, Check, Loader2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { grabFrame } from "@/lib/image";
import { addPhoto, createRoom, ensureJob, getState, selectRoom, useStore } from "@/lib/store";
import { Thumb, useCurrentJob } from "./shared";

export function CameraOverlay({
  onClose,
  onUseNativeCamera,
  capture,
}: {
  onClose: () => void;
  onUseNativeCamera: () => void;
  /**
   * Pre-Start mode: each shot is saved by onShot (which returns an id used for the thumbnail)
   * instead of becoming an inventory item. The room selector is hidden.
   */
  capture?: { onShot: (frame: HTMLCanvasElement) => Promise<string>; label: string; hint: string };
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [flashKey, setFlashKey] = useState(0);
  const [shots, setShots] = useState<string[]>([]);
  const { job, rooms } = useCurrentJob();
  const currentRoomId = useStore((s) => s.currentRoomId);
  const allItems = useStore((s) => s.items);
  const lastShotId = shots[shots.length - 1];
  const lastShot = capture
    ? lastShotId
      ? { photoId: lastShotId as string | null }
      : undefined
    : allItems.find((i) => i.id === lastShotId);
  const busyCount = capture
    ? 0
    : allItems.filter((i) => shots.includes(i.id) && (i.status === "pending" || i.status === "analyzing")).length;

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
            ? "Camera permission was denied. Allow camera access in your browser settings, or use the phone camera."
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
    if (capture) {
      try {
        const id = await capture.onShot(frame);
        setShots((s) => [...s, id]);
      } catch {
        // The caller shows the error; keep the camera open.
      }
      return;
    }
    const item = await addPhoto(frame);
    setShots((s) => [...s, item.id]);
  };

  const changeRoom = async (value: string) => {
    if (value === "__new") {
      const name = window.prompt("Room name");
      const jobId = getState().currentJobId;
      if (name?.trim() && jobId) selectRoom((await createRoom(jobId, name)).id);
      return;
    }
    selectRoom(value || null);
  };

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-black text-white" data-testid="camera-overlay">
      <video ref={videoRef} playsInline muted autoPlay className="absolute inset-0 size-full object-cover" />
      {flashKey > 0 && <div key={flashKey} className="animate-flash pointer-events-none absolute inset-0 bg-white" />}

      <div className="pt-safe relative z-10 bg-gradient-to-b from-black/70 to-transparent">
        <div className="flex items-center gap-2 p-3">
          <Button
            variant="ghost"
            aria-label="Close camera"
            className="size-14 rounded-full bg-black/40 text-white hover:bg-black/60 hover:text-white"
            onClick={onClose}
          >
            <X className="size-7" />
          </Button>
          <div className="min-w-0 flex-1 text-center">
            <p className="truncate text-sm text-white/70">{job?.name ?? "Today's job"}</p>
            {capture && (
              <p className="mx-auto mt-1 inline-block rounded-full bg-sky-600 px-3 py-1 text-sm font-semibold" data-testid="camera-prestart-label">
                {capture.label}
              </p>
            )}
            {!capture && (
            <select
              aria-label="Room"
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
              <option value="__new">+ New room…</option>
            </select>
            )}
          </div>
          <div className="flex size-14 flex-col items-center justify-center rounded-full bg-black/40 text-center leading-none">
            <span className="text-lg font-bold tabular-nums" data-testid="shot-count">
              {shots.length}
            </span>
            <span className="text-[10px] text-white/70">shots</span>
          </div>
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

      <div className="pb-safe relative z-10 bg-gradient-to-t from-black/80 to-transparent">
        <div className="flex items-center justify-between gap-4 px-6 pb-6 pt-4">
          <div className="relative size-16">
            {lastShot && (
              <>
                <Thumb photoId={lastShot.photoId} className="size-16 rounded-xl border-2 border-white/80" />
                {busyCount > 0 && (
                  <span className="absolute -right-2 -top-2 flex h-6 min-w-6 items-center justify-center gap-1 rounded-full bg-primary px-1.5 text-xs font-bold text-primary-foreground">
                    <Loader2 className="size-3 animate-spin" />
                    {busyCount}
                  </span>
                )}
              </>
            )}
          </div>
          <button
            type="button"
            aria-label="Take photo"
            data-testid="shutter"
            disabled={!ready}
            onClick={shoot}
            className="flex size-24 items-center justify-center rounded-full border-[6px] border-white bg-white/20 transition active:scale-90 disabled:opacity-40"
          >
            <span className="size-[72px] rounded-full bg-white" />
          </button>
          <Button
            className="h-16 min-w-16 rounded-full px-5 text-lg font-semibold"
            onClick={onClose}
            aria-label="Done"
          >
            <Check className="size-6" /> Done
          </Button>
        </div>
        <p className="pb-3 text-center text-sm text-white/70">
          {capture ? capture.hint : "Keep shooting — AI fills in each item in the background"}
        </p>
      </div>
    </div>
  );
}
