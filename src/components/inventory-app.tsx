"use client";

import { useEffect, useState } from "react";
import { Briefcase, Camera, ClipboardList, CloudUpload, HardHat, Images, Loader2, Settings, WifiOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { initJobPhotos, pendingUploads, useJobPhotos } from "@/lib/job-photos/store";
import { init, useStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import { AllPhotosView } from "./all-photos-view";
import { CaptureView } from "./capture-view";
import { ItemEditor } from "./item-editor";
import { JobPhotosView } from "./job-photos-view";
import { JobsView } from "./jobs-view";
import { ListView } from "./list-view";
import { SettingsSheet } from "./settings-sheet";
import { useCurrentJob } from "./shared";

type Tab = "shoot" | "list" | "photos" | "site" | "jobs";

import { MergeDispositionDialog } from "./merge-disposition-dialog";

export function InventoryApp() {
  const ready = useStore((s) => s.ready);
  const online = useStore((s) => s.online);
  const { pending } = useCurrentJob();
  const [tab, setTab] = useState<Tab>("shoot");
  const [editing, setEditing] = useState<string | null>(null);
  const [settings, setSettings] = useState(false);
  const [jobsReturn, setJobsReturn] = useState<Tab>("list");
  const sitePending = useJobPhotos((s) => pendingUploads(s));

  useEffect(() => {
    init().then(() => initJobPhotos());
    if ("serviceWorker" in navigator && process.env.NODE_ENV === "production") {
      navigator.serviceWorker.register("/sw.js").catch(() => {});
    }
  }, []);

  useEffect(() => {
    window.scrollTo({ top: 0 });
  }, [tab]);

  return (
    <div className="flex min-h-dvh flex-col">
      <header className="pt-safe sticky top-0 z-30 border-b bg-background/90 backdrop-blur">
        <div className="mx-auto flex h-14 w-full max-w-3xl items-center gap-2 px-4">
          <div className="flex size-8 items-center justify-center rounded-lg bg-primary text-primary-foreground">
            <Camera className="size-5" />
          </div>
          <span className="min-w-0 flex-1 truncate text-lg font-bold tracking-tight">Snap Inventory</span>
          {sitePending > 0 && (
            <button
              type="button"
              onClick={() => setTab("site")}
              className="flex shrink-0 items-center gap-1 rounded-full bg-primary/10 px-2.5 py-1 text-xs font-semibold text-primary"
              data-testid="header-upload-pending"
              aria-label={`${sitePending} job photo${sitePending === 1 ? "" : "s"} waiting to upload`}
            >
              <CloudUpload className="size-3.5" /> {sitePending}
            </button>
          )}
          {!online && (
            <span className="flex shrink-0 items-center gap-1 rounded-full bg-amber-500/15 px-3 py-1 text-xs font-medium text-amber-700 dark:text-amber-400">
              <WifiOff className="size-3.5" /> Offline
            </span>
          )}
          <Button variant="ghost" className="size-12" aria-label="Settings" onClick={() => setSettings(true)}>
            <Settings className="size-6" />
          </Button>
        </div>
      </header>

      <main className="flex-1 pb-[calc(5.5rem+env(safe-area-inset-bottom))]">
        {!ready ? (
          <div className="flex h-[60dvh] items-center justify-center">
            <Loader2 className="size-8 animate-spin text-muted-foreground" />
          </div>
        ) : tab === "shoot" ? (
          <CaptureView onEdit={setEditing} onOpenJobs={() => (setJobsReturn("list"), setTab("jobs"))} />
        ) : tab === "list" ? (
          <ListView onEdit={setEditing} onShoot={() => setTab("shoot")} />
        ) : tab === "photos" ? (
          <AllPhotosView />
        ) : tab === "site" ? (
          <JobPhotosView onOpenJobs={() => (setJobsReturn("site"), setTab("jobs"))} onOpenSettings={() => setSettings(true)} />
        ) : (
          <JobsView onOpenJob={() => setTab(jobsReturn)} />
        )}
      </main>

      <nav className="pb-safe fixed inset-x-0 bottom-0 z-30 border-t bg-background/95 backdrop-blur">
        <div className="mx-auto grid h-20 max-w-xl grid-cols-5">
          {(
            [
              { id: "shoot", label: "Shoot", icon: Camera },
              { id: "list", label: "List", icon: ClipboardList, badge: pending },
              { id: "photos", label: "Photos", icon: Images },
              { id: "site", label: "Job Photos", icon: HardHat, badge: sitePending },
              { id: "jobs", label: "Jobs", icon: Briefcase },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              data-testid={`tab-${t.id}`}
              aria-current={tab === t.id ? "page" : undefined}
              onClick={() => {
                if (t.id === "jobs") setJobsReturn(tab === "site" ? "site" : "list");
                setTab(t.id);
              }}
              className={cn(
                "relative flex flex-col items-center justify-center gap-1 text-xs font-semibold transition",
                tab === t.id ? "text-primary" : "text-muted-foreground",
              )}
            >
              <t.icon className="size-6" strokeWidth={tab === t.id ? 2.4 : 1.8} />
              {t.label}
              {"badge" in t && t.badge ? (
                <span data-testid={`tab-badge-${t.id}`} className="absolute top-2 left-[calc(50%+0.5rem)] flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1 text-xs text-primary-foreground">
                  {t.badge}
                </span>
              ) : null}
            </button>
          ))}
        </div>
      </nav>

      <ItemEditor itemId={editing} onClose={() => setEditing(null)} />
      <MergeDispositionDialog />
      <SettingsSheet open={settings} onOpenChange={setSettings} />
    </div>
  );
}
