"use client";

import { useState } from "react";
import { Loader2, RotateCw, Sparkles, Undo2, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { cancelReanalyze, startReanalyzeJob, undoReanalyze } from "@/lib/rebuild";
import { useStore } from "@/lib/store";
import type { Job } from "@/lib/types";
import { ConfirmDialog } from "./shared";

const bannerKey = (jobId: string) => `ri.reanalyzeBannerDismissed.${jobId}`;

export function useReanalyzeState(job: Job) {
  const allItems = useStore((s) => s.items);
  const rebuilds = useStore((s) => s.rebuilds);
  const backups = useStore((s) => s.backups);
  const items = allItems.filter((i) => i.jobId === job.id);
  const rebuild = rebuilds.find((r) => r.jobId === job.id) ?? null;
  const undo = backups.find((b) => b.kind === "reanalyze" && b.jobId === job.id) ?? null;
  const hasOldAnalysis = items.some(
    (i) => (i.photoId || i.photoIds?.length) && i.status !== "pending" && i.status !== "analyzing" && (i.analysisVersion ?? 1) < 2,
  );
  return { items, rebuild, undo: rebuild ? null : undo, hasOldAnalysis };
}

export function ReanalyzePanel({ job }: { job: Job }) {
  const { items, rebuild, undo, hasOldAnalysis } = useReanalyzeState(job);
  const online = useStore((s) => s.online);
  const [confirmStart, setConfirmStart] = useState(false);
  const [confirmUndo, setConfirmUndo] = useState(false);
  const [dismissed, setDismissed] = useState(() => {
    try {
      return localStorage.getItem(bannerKey(job.id)) === "1";
    } catch {
      return false;
    }
  });

  const start = async () => {
    const r = await startReanalyzeJob(job.id);
    if (r === "offline") toast.error("You're offline. Connect to the internet to re-analyze this job.");
    else if (r === "analyzing") toast.error("Some photos are still being analyzed. Wait for them to finish first.");
    else if (r === "no-photos") toast.error("This job has no photos to re-analyze.");
    else if (r === "busy") toast.message("This job is already being re-analyzed.");
  };

  if (rebuild) {
    const done = rebuild.nextIndex;
    const total = rebuild.photoIds.length;
    return (
      <div className="mt-3 flex flex-col gap-2 rounded-xl border border-primary/30 bg-primary/5 px-3 py-3" data-testid="reanalyze-progress" role="status">
        <div className="flex items-center gap-2">
          {online && !rebuild.error ? <Loader2 className="size-4 animate-spin text-primary" /> : null}
          <p className="flex-1 text-sm font-medium">
            {rebuild.error
              ? rebuild.error
              : online
                ? `Re-analyzing ${Math.min(done + 1, total)} of ${total}`
                : `Re-analyzing paused (offline) — ${done} of ${total}`}
          </p>
          <Button variant="ghost" className="h-9 px-3 text-sm" onClick={() => cancelReanalyze(job.id)} data-testid="reanalyze-cancel">
            Cancel
          </Button>
        </div>
        <div className="h-2 overflow-hidden rounded-full bg-muted">
          <div className="h-full rounded-full bg-primary transition-all" style={{ width: `${Math.round((done / Math.max(1, total)) * 100)}%` }} />
        </div>
        <p className="text-xs text-muted-foreground">Your current list stays as it is until the new one is ready.</p>
      </div>
    );
  }

  const showBanner = hasOldAnalysis && !dismissed && items.length > 0;
  if (!showBanner && !undo) return null;

  return (
    <div className="mt-3 flex flex-col gap-2">
      {showBanner && (
        <div className="flex items-start gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2.5" data-testid="reanalyze-banner">
          <Sparkles className="mt-0.5 size-5 shrink-0 text-amber-600" />
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium">Some items were analyzed with the old AI</p>
            <p className="text-xs text-muted-foreground">
              Re-analyze this job to focus on the center item and merge photos of the same item. Your current list is backed up first.
            </p>
            <Button variant="outline" className="mt-2 h-10 text-sm" onClick={() => setConfirmStart(true)} data-testid="reanalyze-banner-button">
              <RotateCw className="size-4" /> Re-analyze job
            </Button>
          </div>
          <button
            type="button"
            aria-label="Dismiss"
            className="flex size-8 items-center justify-center rounded-full text-muted-foreground"
            onClick={() => {
              setDismissed(true);
              try {
                localStorage.setItem(bannerKey(job.id), "1");
              } catch {}
            }}
          >
            <X className="size-4" />
          </button>
        </div>
      )}
      {undo && (
        <div className="flex items-center gap-2 rounded-xl bg-muted/60 px-3 py-2" data-testid="undo-reanalyze-row">
          <p className="flex-1 text-sm text-muted-foreground">
            Re-analyzed {new Date(undo.createdAt).toLocaleString("en-CA", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}
          </p>
          <Button variant="outline" className="h-10 text-sm" onClick={() => setConfirmUndo(true)} data-testid="undo-reanalyze">
            <Undo2 className="size-4" /> Undo re-analyze
          </Button>
        </div>
      )}
      <ReanalyzeConfirm job={job} open={confirmStart} onOpenChange={setConfirmStart} onConfirm={start} />
      <ConfirmDialog
        open={confirmUndo}
        onOpenChange={setConfirmUndo}
        title="Undo re-analyze?"
        description="Brings back this job's list exactly as it was before the re-analysis. Photos added since then are kept. No photos are deleted."
        confirmLabel="Undo"
        onConfirm={async () => {
          if (undo && (await undoReanalyze(undo.id))) toast.success("Restored the list from before re-analysis");
        }}
      />
    </div>
  );
}

export function ReanalyzeConfirm({
  job,
  open,
  onOpenChange,
  onConfirm,
}: {
  job: Job;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onConfirm: () => void;
}) {
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={`Re-analyze “${job.name}”?`}
      description="Every photo in this job is sent to the AI again, oldest first, with the new center-focus and same-item matching. Duplicate photos of one item become one line and background-only items drop off. Photos are never deleted, rooms stay the same, and items you edited by hand keep your changes. Your current list is backed up so you can undo."
      confirmLabel="Re-analyze"
      onConfirm={onConfirm}
    />
  );
}
