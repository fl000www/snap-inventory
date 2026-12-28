"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, ArrowUpRight, Circle, CloudOff, Loader2, Pencil, Trash2, Undo2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { drawShapes, formatStamp } from "@/lib/job-photos/image";
import { deleteJobPhoto, getJobPhotoBlob, saveMarkup, updateJobPhoto, useJobPhotos } from "@/lib/job-photos/store";
import { useStore } from "@/lib/store";
import { STAGE_LABEL, type MarkupShape, type MarkupTool, type PhotoStage } from "@/lib/types";
import { cn } from "@/lib/utils";
import { ConfirmDialog } from "./shared";
import { StagePicker } from "./stage-picker";

const COLORS = ["#ef4444", "#facc15", "#ffffff"];
const TOOLS: { id: MarkupTool; label: string; icon: typeof Pencil }[] = [
  { id: "pen", label: "Draw", icon: Pencil },
  { id: "arrow", label: "Arrow", icon: ArrowUpRight },
  { id: "circle", label: "Circle", icon: Circle },
];

export function JobPhotoEditor({ photoId, onClose, focusNote }: { photoId: string | null; onClose: () => void; focusNote?: boolean }) {
  const photo = useJobPhotos((s) => s.photos.find((p) => p.id === photoId && !p.deleted) ?? null);
  if (!photo) return null;
  return <Editor key={photo.id} photoId={photo.id} onClose={onClose} focusNote={focusNote} />;
}

function Editor({ photoId, onClose, focusNote }: { photoId: string; onClose: () => void; focusNote?: boolean }) {
  const photo = useJobPhotos((s) => s.photos.find((p) => p.id === photoId)!);
  const queued = useJobPhotos((s) => s.queued[photoId] ?? []);
  const allRooms = useStore((s) => s.rooms);
  const rooms = useMemo(() => allRooms.filter((r) => r.jobId === photo.jobId), [allRooms, photo.jobId]);
  const [note, setNote] = useState(photo.note);
  const [stage, setStage] = useState<PhotoStage>(photo.stage);
  const [roomId, setRoomId] = useState<string | null>(photo.roomId);
  const [shapes, setShapes] = useState<MarkupShape[]>(photo.markup ?? []);
  const [tool, setTool] = useState<MarkupTool>("arrow");
  const [color, setColor] = useState(COLORS[0]);
  const [src, setSrc] = useState<string | null>(null);
  const [loadState, setLoadState] = useState<"loading" | "ready" | "unavailable">("loading");
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const drawing = useRef<MarkupShape | null>(null);
  const noteRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    let url: string | null = null;
    let cancelled = false;
    getJobPhotoBlob(photoId, "original")
      .then((blob) => {
        if (cancelled) return;
        if (!blob) return setLoadState("unavailable");
        url = URL.createObjectURL(blob);
        setSrc(url);
        setLoadState("ready");
      })
      .catch(() => !cancelled && setLoadState("unavailable"));
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [photoId]);

  useEffect(() => {
    if (focusNote) setTimeout(() => noteRef.current?.focus(), 250);
  }, [focusNote]);

  const redraw = (list: MarkupShape[]) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d")!;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    drawShapes(ctx, list, canvas.width, canvas.height);
  };

  useEffect(() => {
    redraw(drawing.current ? [...shapes, drawing.current] : shapes);
  }, [shapes, loadState]);

  const point = (e: React.PointerEvent<HTMLCanvasElement>): [number, number] => {
    const r = e.currentTarget.getBoundingClientRect();
    return [Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), Math.min(1, Math.max(0, (e.clientY - r.top) / r.height))];
  };

  const canMark = loadState === "ready";

  const onDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!canMark) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const p = point(e);
    drawing.current = { tool, color, points: [p, p] };
    redraw([...shapes, drawing.current]);
  };
  const onMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const d = drawing.current;
    if (!d) return;
    const p = point(e);
    if (d.tool === "pen") d.points.push(p);
    else d.points[1] = p;
    redraw([...shapes, d]);
  };
  const onUp = () => {
    const d = drawing.current;
    drawing.current = null;
    if (!d) return;
    const [a, b] = [d.points[0], d.points[d.points.length - 1]];
    const tiny = Math.hypot(a[0] - b[0], a[1] - b[1]) < 0.01 && d.points.length < 4;
    if (tiny && d.tool !== "pen") return redraw(shapes);
    setShapes((s) => [...s, d]);
  };

  const markupChanged = JSON.stringify(shapes) !== JSON.stringify(photo.markup ?? []);

  const done = async () => {
    setSaving(true);
    try {
      await updateJobPhoto(photoId, { note: note.trim(), stage, roomId });
      if (markupChanged) await saveMarkup(photoId, shapes);
      onClose();
    } catch (e) {
      toast.error((e as Error).message || "Couldn't save the markup");
    } finally {
      setSaving(false);
    }
  };

  const status = queued.length ? "Waiting to upload" : photo.uploaded ? "Uploaded" : "Saving…";

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-background" role="dialog" aria-label="Photo details" data-testid="job-photo-editor">
      <header className="pt-safe border-b">
        <div className="mx-auto flex h-14 w-full max-w-3xl items-center gap-2 px-2">
          <Button variant="ghost" className="size-12" aria-label="Back" onClick={done} disabled={saving}>
            <ArrowLeft className="size-6" />
          </Button>
          <div className="min-w-0 flex-1">
            <p className="truncate font-bold leading-tight">{STAGE_LABEL[stage]}</p>
            <p className="truncate text-sm text-muted-foreground">
              {formatStamp(photo.takenAt)} · <span data-testid="editor-status">{status}</span>
            </p>
          </div>
          <Button variant="ghost" className="size-12 text-destructive" aria-label="Delete photo" onClick={() => setConfirmDelete(true)}>
            <Trash2 className="size-5" />
          </Button>
        </div>
      </header>

      <div className="flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 p-3">
          <div className="relative overflow-hidden rounded-xl bg-black">
            <div className="relative mx-auto" style={{ aspectRatio: `${photo.width} / ${photo.height}`, maxHeight: "58dvh" }}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={src ?? photo.originalThumb ?? photo.thumb} alt="" className="absolute inset-0 size-full object-contain" draggable={false} />
              <canvas
                ref={canvasRef}
                width={photo.width}
                height={photo.height}
                data-testid="markup-canvas"
                className={cn("absolute inset-0 size-full touch-none", canMark ? "cursor-crosshair" : "pointer-events-none")}
                onPointerDown={onDown}
                onPointerMove={onMove}
                onPointerUp={onUp}
                onPointerCancel={onUp}
              />
              {loadState === "loading" && <Loader2 className="absolute inset-0 m-auto size-8 animate-spin text-white/80" />}
            </div>
          </div>

          {loadState === "unavailable" ? (
            <p className="flex items-center gap-2 rounded-xl bg-amber-500/10 px-3 py-2 text-sm text-amber-800 dark:text-amber-300">
              <CloudOff className="size-4 shrink-0" /> Showing a preview. Connect to the internet to mark up this photo.
            </p>
          ) : (
            <div className="flex flex-wrap items-center gap-2" role="toolbar" aria-label="Markup">
              {TOOLS.map((t) => (
                <Button
                  key={t.id}
                  variant={tool === t.id ? "default" : "outline"}
                  className="h-11 px-3 text-base"
                  aria-pressed={tool === t.id}
                  onClick={() => setTool(t.id)}
                >
                  <t.icon className="size-5" /> {t.label}
                </Button>
              ))}
              <div className="flex items-center gap-1.5 px-1">
                {COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    aria-label={`Color ${c}`}
                    aria-pressed={color === c}
                    onClick={() => setColor(c)}
                    className={cn("size-9 rounded-full border-2", color === c ? "border-foreground ring-2 ring-primary" : "border-muted-foreground/40")}
                    style={{ background: c }}
                  />
                ))}
              </div>
              <Button variant="ghost" className="h-11 px-3 text-base" disabled={!shapes.length} onClick={() => setShapes((s) => s.slice(0, -1))}>
                <Undo2 className="size-5" /> Undo
              </Button>
            </div>
          )}

          <div className="grid gap-2">
            <label htmlFor="jp-note" className="text-sm font-medium">
              Note
            </label>
            <Textarea
              id="jp-note"
              ref={noteRef}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              rows={3}
              autoCapitalize="sentences"
              autoCorrect="on"
              enterKeyHint="done"
              placeholder="e.g. Pre-existing water damage on drywall. Tap the mic on the keyboard to dictate."
              className="min-h-24 text-base"
              data-testid="jp-note"
            />
          </div>

          <div className="grid gap-2">
            <p className="text-sm font-medium">Stage</p>
            <StagePicker value={stage} onChange={setStage} />
          </div>

          <div className="grid gap-2">
            <label htmlFor="jp-room" className="text-sm font-medium">
              Room / area
            </label>
            <select
              id="jp-room"
              value={roomId ?? ""}
              onChange={(e) => setRoomId(e.target.value || null)}
              className="h-12 rounded-lg border bg-background px-3 text-base"
            >
              <option value="">No room</option>
              {rooms.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      <div className="pb-safe border-t bg-background">
        <div className="mx-auto w-full max-w-3xl p-3">
          <Button className="h-14 w-full text-lg" onClick={done} disabled={saving} data-testid="jp-editor-done">
            {saving && <Loader2 className="size-5 animate-spin" />} Done
          </Button>
        </div>
      </div>

      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title="Delete this photo?"
        description="It's removed from this phone and from the server."
        confirmLabel="Delete photo"
        onConfirm={async () => {
          await deleteJobPhoto(photoId);
          onClose();
        }}
      />
    </div>
  );
}
