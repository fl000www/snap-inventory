"use client";

import { useId, useRef, useState } from "react";
import { Download, Loader2, RotateCw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { DocuSketchTour } from "@/lib/docusketch";
import { importDocuSketchRooms, useStore } from "@/lib/store";
import type { Job } from "@/lib/types";
import { cn } from "@/lib/utils";

export function DocuSketchImport({ job, compact = false }: { job: Job; compact?: boolean }) {
  const rooms = useStore((s) => s.rooms);
  const [url, setUrl] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef(false);
  const errorId = useId();

  const importTour = async (input: string) => {
    if (pending.current || !input.trim()) return;
    pending.current = true;
    setLoading(true);
    setError(null);
    try {
      const response = await fetch("/api/docusketch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: input.trim() }),
      });
      const data: DocuSketchTour | { error: string } = await response.json();
      if ("error" in data) throw new Error(data.error);
      if (!response.ok) throw new Error("Couldn't import this DocuSketch tour. Please try again.");
      const result = await importDocuSketchRooms(job.id, data);
      toast.success(`Imported ${result.total} rooms from ${data.title || "DocuSketch"}${result.linked ? ` (${result.linked} linked to existing rooms)` : ""}`);
      setUrl("");
    } catch (err) {
      const message = err instanceof Error ? err.message : "Couldn't import this DocuSketch tour. Please try again.";
      setError(message);
      toast.error(message);
    } finally {
      pending.current = false;
      setLoading(false);
    }
  };

  return (
    <section className={cn("min-w-0 rounded-xl border bg-card", compact ? "mt-3 p-3" : "p-4")} aria-label="DocuSketch import">
      {!compact && <h2 className="mb-2 font-semibold">Import rooms from DocuSketch</h2>}
      <form className="flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); void importTour(url); }}>
        <Input
          type="text"
          aria-label="DocuSketch link or tour ID"
          aria-invalid={!!error}
          aria-describedby={error ? errorId : undefined}
          placeholder="Paste DocuSketch link"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          disabled={loading}
          className="h-12 min-w-0 text-base"
          data-testid="docusketch-url"
        />
        <Button type="submit" variant="outline" className="h-12 w-full text-base" disabled={loading || !url.trim()} data-testid="docusketch-import">
          {loading ? <Loader2 className="size-4 animate-spin" /> : <Download className="size-4" />}
          {loading ? "Importing…" : "Import from DocuSketch"}
        </Button>
      </form>
      {error && <p id={errorId} role="alert" className="mt-2 break-words text-sm text-destructive" data-testid="docusketch-error">{error}</p>}
      {job.docuSketchUrl && (
        <div className="mt-3 space-y-2" data-testid="docusketch-summary">
          <div className="flex items-center gap-2">
            <p className="min-w-0 flex-1 break-words text-sm font-semibold">{job.docuSketchTitle || "DocuSketch tour"}</p>
            <Button variant="ghost" className="h-11 shrink-0" disabled={loading} onClick={() => void importTour(job.docuSketchUrl!)}>
              {loading ? <Loader2 className="size-4 animate-spin" /> : <RotateCw className="size-4" />} Re-sync
            </Button>
          </div>
          <p className="text-sm text-muted-foreground">
            {job.docuSketchFloors?.map((floor) => {
              const count = rooms.filter((room) => room.jobId === job.id && room.docuSketchTourId === job.docuSketchTourId && room.docuSketchKey?.startsWith(`${floor.floor}:`)).length;
              return `${floor.label} (${count} room${count === 1 ? "" : "s"})`;
            }).join(" · ")}
          </p>
          <div className="flex gap-2 overflow-x-auto">
            {job.docuSketchFloors?.filter((floor) => floor.floorPlanUrl).map((floor) => (
              <a key={floor.floor} href={floor.floorPlanUrl!} target="_blank" rel="noopener noreferrer" className="w-24 shrink-0 rounded-lg border p-1 text-center text-xs text-muted-foreground" aria-label={`Open ${floor.label} floor plan in a new tab`}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={floor.floorPlanUrl!} alt={`${floor.label} floor plan`} loading="lazy" className="h-16 w-full rounded bg-white object-contain" />
                <span className="mt-1 block">{floor.label}</span>
              </a>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
