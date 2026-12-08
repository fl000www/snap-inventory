"use client";

import { useEffect, useRef, useState } from "react";
import { Camera, ChevronDown, ImagePlus, Plus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { loadCameraMode } from "@/lib/settings";
import { addPhoto, selectRoom, useStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import { CameraOverlay } from "./camera-overlay";
import { ItemRow, NewRoomDialog, TotalsStrip, useCurrentJob } from "./shared";

export function CaptureView({ onEdit, onOpenJobs }: { onEdit: (id: string) => void; onOpenJobs: () => void }) {
  const { job, rooms, items, pending } = useCurrentJob();
  const currentRoomId = useStore((s) => s.currentRoomId);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [roomDialog, setRoomDialog] = useState(false);
  const nativeRef = useRef<HTMLInputElement>(null);
  const galleryRef = useRef<HTMLInputElement>(null);
  const recent = items.slice(-15).reverse();
  const roomName = (id: string | null) => rooms.find((r) => r.id === id)?.name;
  const chipsRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    chipsRef.current
      ?.querySelector('[aria-checked="true"]')
      ?.scrollIntoView({ block: "nearest", inline: "center", behavior: "smooth" });
  }, [currentRoomId, rooms.length]);

  const shoot = () => {
    if (loadCameraMode() === "inapp" && "mediaDevices" in navigator) setCameraOpen(true);
    else nativeRef.current?.click();
  };

  const onFiles = async (files: FileList | null) => {
    if (!files?.length) return;
    const list = Array.from(files);
    for (const f of list) {
      try {
        await addPhoto(f);
      } catch {
        toast.error(`Couldn't read ${f.name || "that photo"}`);
      }
    }
    if (list.length > 1) toast.success(`${list.length} photos added — analyzing`);
  };

  return (
    <div className="mx-auto flex w-full max-w-xl flex-col gap-5 px-4 pt-3">
      <section className="flex flex-col gap-3">
        <button
          type="button"
          onClick={onOpenJobs}
          className="flex min-h-12 items-center gap-2 self-start rounded-full bg-muted px-4 py-2 text-left active:bg-muted/70"
        >
          <span className="text-sm text-muted-foreground">Job</span>
          <span className="max-w-[60vw] truncate font-semibold" data-testid="current-job">
            {job?.name ?? "Today's job (auto)"}
          </span>
          <ChevronDown className="size-4 text-muted-foreground" />
        </button>

        <div ref={chipsRef} className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 [scrollbar-width:none]" role="radiogroup" aria-label="Room">
          {[{ id: null as string | null, name: "No room" }, ...rooms].map((r) => (
            <button
              key={r.id ?? "none"}
              type="button"
              role="radio"
              aria-checked={currentRoomId === r.id}
              onClick={() => selectRoom(r.id)}
              className={cn(
                "h-12 shrink-0 rounded-full border px-5 text-base font-medium transition",
                currentRoomId === r.id
                  ? "border-primary bg-primary text-primary-foreground"
                  : "bg-background active:bg-muted",
              )}
            >
              {r.name}
            </button>
          ))}
          <button
            type="button"
            onClick={() => setRoomDialog(true)}
            className="flex h-12 shrink-0 items-center gap-1 rounded-full border border-dashed px-5 text-base font-medium text-muted-foreground disabled:opacity-50"
          >
            <Plus className="size-4" /> Room
          </button>
        </div>
      </section>

      <section className="flex flex-col items-center gap-4 py-2">
        <button
          type="button"
          onClick={shoot}
          data-testid="shoot-button"
          className={cn(
            "flex aspect-square flex-col items-center justify-center gap-2 rounded-full bg-primary text-primary-foreground shadow-2xl shadow-primary/40 ring-8 ring-primary/15 transition active:scale-95",
            items.length ? "w-[min(54vw,13.5rem)]" : "w-[min(66vw,17rem)]",
          )}
        >
          <Camera className="size-20" strokeWidth={1.75} />
          <span className="text-2xl font-bold tracking-tight">Shoot</span>
        </button>
        <p className="text-center text-sm text-muted-foreground">
          Snap photo after photo. AI lists each item, quantity and value for you.
        </p>
        <Button variant="outline" className="h-12 px-5 text-base" onClick={() => galleryRef.current?.click()}>
          <ImagePlus className="size-5" /> Add from photos
        </Button>
        <input
          ref={nativeRef}
          type="file"
          accept="image/*"
          capture="environment"
          className="hidden"
          data-testid="native-input"
          onChange={(e) => {
            onFiles(e.target.files);
            e.target.value = "";
          }}
        />
        <input
          ref={galleryRef}
          type="file"
          accept="image/*"
          multiple
          className="hidden"
          data-testid="gallery-input"
          onChange={(e) => {
            onFiles(e.target.files);
            e.target.value = "";
          }}
        />
      </section>

      {items.length > 0 && (
        <section className="flex flex-col gap-3 pb-4">
          <TotalsStrip items={items} />
          <div className="flex items-baseline justify-between">
            <h2 className="text-lg font-semibold">Recent</h2>
            {pending > 0 && <span className="text-sm text-muted-foreground">{pending} analyzing…</span>}
          </div>
          <div className="flex flex-col gap-2">
            {recent.map((item) => (
              <ItemRow key={item.id} item={item} roomName={roomName(item.roomId)} onOpen={() => onEdit(item.id)} />
            ))}
          </div>
        </section>
      )}

      {cameraOpen && (
        <CameraOverlay
          onClose={() => setCameraOpen(false)}
          onUseNativeCamera={() => {
            setCameraOpen(false);
            nativeRef.current?.click();
          }}
        />
      )}
      <NewRoomDialog open={roomDialog} onOpenChange={setRoomDialog} jobId={job?.id ?? null} />
    </div>
  );
}
