"use client";

import { useEffect, useState } from "react";
import { Briefcase, Camera, ClipboardList, Images, Loader2, Settings, WifiOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { startAutoSync } from "@/lib/sync";
import { SyncChip } from "./office-sync";
import { init, useStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import { AllPhotosView } from "./all-photos-view";
import { CaptureView } from "./capture-view";
import { ItemEditor } from "./item-editor";
import { JobsView } from "./jobs-view";
import { ListView } from "./list-view";
import { SettingsSheet } from "./settings-sheet";
import { useCurrentJob } from "./shared";

type Tab = "shoot" | "list" | "photos" | "jobs";

import { MergeDispositionDialog } from "./merge-disposition-dialog";

export function InventoryApp() {
  const ready = useStore((s) => s.ready);
  const online = useStore((s) => s.online);
  const { pending } = useCurrentJob();
  const [tab, setTab] = useState<Tab>("shoot");
  const [editing, setEditing] = useState<string | null>(null);
  const [settings, setSettings] = useState(false);

  useEffect(() => {
    void init().then(startAutoSync);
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
          <span className="flex-1 text-lg font-bold tracking-tight">Snap Inventory</span>
          {!online && (
            <span className="flex items-center gap-1 rounded-full bg-amber-500/15 px-3 py-1 text-xs font-medium text-amber-700 dark:text-amber-400">
              <WifiOff className="size-3.5" /> Offline
            </span>
          )}
          <Button variant="ghost" className="size-12" aria-label="Settings" onClick={() => setSettings(true)}>
            <Settings className="size-6" />
          </Button>
        </div>
        <SyncChip />
      </header>

      <main className="flex-1 pb-[calc(5.5rem+env(safe-area-inset-bottom))]">
        {!ready ? (
          <div className="flex h-[60dvh] items-center justify-center">
            <Loader2 className="size-8 animate-spin text-muted-foreground" />
          </div>
        ) : tab === "shoot" ? (
          <CaptureView onEdit={setEditing} onOpenJobs={() => setTab("jobs")} />
        ) : tab === "list" ? (
          <ListView onEdit={setEditing} onShoot={() => setTab("shoot")} />
        ) : tab === "photos" ? (
          <AllPhotosView />
        ) : (
          <JobsView onOpenJob={() => setTab("list")} />
        )}
      </main>

      <nav className="pb-safe fixed inset-x-0 bottom-0 z-30 border-t bg-background/95 backdrop-blur">
        <div className="mx-auto grid h-20 max-w-xl grid-cols-4">
          {(
            [
              { id: "shoot", label: "Shoot", icon: Camera },
              { id: "list", label: "List", icon: ClipboardList, badge: pending },
              { id: "photos", label: "Photos", icon: Images },
              { id: "jobs", label: "Jobs", icon: Briefcase },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              data-testid={`tab-${t.id}`}
              aria-current={tab === t.id ? "page" : undefined}
              onClick={() => setTab(t.id)}
              className={cn(
                "relative flex flex-col items-center justify-center gap-1 text-sm font-semibold transition",
                tab === t.id ? "text-primary" : "text-muted-foreground",
              )}
            >
              <t.icon className="size-7" strokeWidth={tab === t.id ? 2.4 : 1.8} />
              {t.label}
              {"badge" in t && t.badge ? (
                <span className="absolute top-2 left-[calc(50%+0.5rem)] flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1 text-xs text-primary-foreground">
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
