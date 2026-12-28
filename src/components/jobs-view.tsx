"use client";

import { useState } from "react";
import { toast } from "sonner";
import { shareJob, useSharedJobs } from "@/lib/sync";
import { SharedJobs } from "./office-sync";
import { Briefcase, Check, MoreVertical, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { money, prettyDate, totals } from "@/lib/format";
import { deleteJob, selectJob, useStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import { ConfirmDialog, JobFormDialog } from "./shared";

export function JobsView({ onOpenJob }: { onOpenJob: () => void }) {
  const shared = useSharedJobs();
  const [sharing, setSharing] = useState<string | null>(null);
  const jobs = useStore((s) => s.jobs);
  const items = useStore((s) => s.items);
  const rooms = useStore((s) => s.rooms);
  const currentJobId = useStore((s) => s.currentJobId);
  const [creating, setCreating] = useState(false);
  const [toDelete, setToDelete] = useState<string | null>(null);

  return (
    <div className="mx-auto flex w-full max-w-xl flex-col gap-4 px-4 pt-3 pb-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold">Jobs</h1>
        <Button className="h-12 px-5 text-base" onClick={() => setCreating(true)} data-testid="new-job">
          <Plus className="size-5" /> New job
        </Button>
      </div>

      {jobs.length === 0 ? (
        <div className="flex flex-col items-center gap-3 rounded-2xl border border-dashed p-10 text-center">
          <Briefcase className="size-10 text-muted-foreground" />
          <p className="font-medium">No jobs yet</p>
          <p className="text-sm text-muted-foreground">
            Just start shooting — a job named for today is created for you. Or set one up with an address first.
          </p>
        </div>
      ) : (
        <ul className="flex flex-col gap-3">
          {jobs.map((job) => {
            const jobItems = items.filter((i) => i.jobId === job.id);
            const t = totals(jobItems);
            const roomCount = rooms.filter((r) => r.jobId === job.id).length;
            const current = job.id === currentJobId;
            return (
              <li key={job.id}>
                <div
                  role="button"
                  tabIndex={0}
                  data-testid="job-card"
                  onClick={() => {
                    selectJob(job.id);
                    onOpenJob();
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      selectJob(job.id);
                      onOpenJob();
                    }
                  }}
                  className={cn(
                    "flex cursor-pointer items-start gap-3 rounded-2xl border bg-card p-4 transition active:scale-[0.99]",
                    current && "border-primary ring-2 ring-primary/30",
                  )}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <p className="truncate text-lg font-semibold">{job.name}</p>
                      {shared.has(job.id) && <span data-testid="job-shared-badge" className="rounded-full bg-muted px-2 py-1 text-xs">Shared</span>}
                      {current && (
                        <span className="flex shrink-0 items-center gap-1 rounded-full bg-primary px-2 py-0.5 text-xs font-semibold text-primary-foreground">
                          <Check className="size-3" /> Active
                        </span>
                      )}
                    </div>
                    <p className="truncate text-sm text-muted-foreground">
                      {[job.address, prettyDate(job.date)].filter(Boolean).join(" · ")}
                    </p>
                    <p className="mt-2 text-sm tabular-nums">
                      {jobItems.length} lines · {roomCount} rooms ·{" "}
                      <span className="font-semibold">{money(t.used)}</span> used ·{" "}
                      <span className="font-semibold">{money(t.original)}</span> new
                    </p>
                  </div>
                  <div onClick={(e) => e.stopPropagation()}>
                    <DropdownMenu>
                      <DropdownMenuTrigger render={<Button variant="ghost" className="size-11" aria-label="Job options" />}>
                        <MoreVertical className="size-5" />
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="w-44">
                        {!shared.has(job.id) && <DropdownMenuItem data-testid="share-job" className="h-11 text-base" disabled={sharing !== null} onClick={async () => {
                          setSharing(job.id);
                          const toastId = toast.loading("Sharing to office…");
                          try {
                            await shareJob(job.id, (done, total) => toast.loading(`Sharing photos ${done}/${total}…`, { id: toastId }));
                            toast.success("Job shared to office", { id: toastId });
                          } catch (error) { toast.error(error instanceof Error ? error.message : "Couldn't share job.", { id: toastId }); }
                          finally { setSharing(null); }
                        }}>Share to office</DropdownMenuItem>}
                        <DropdownMenuItem className="h-11 text-base" variant="destructive" onClick={() => setToDelete(job.id)}>
                          <Trash2 className="size-4" /> Delete job
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <SharedJobs onOpenJob={onOpenJob} />

      <JobFormDialog open={creating} onOpenChange={setCreating} onSaved={() => onOpenJob()} />
      <ConfirmDialog
        open={!!toDelete}
        onOpenChange={(o) => !o && setToDelete(null)}
        title="Delete job?"
        description="All rooms, items and photos in this job are permanently removed from this device."
        confirmLabel="Delete job"
        onConfirm={() => toDelete && deleteJob(toDelete)}
      />
    </div>
  );
}
