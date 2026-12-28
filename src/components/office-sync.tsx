"use client";

import { useEffect, useId, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { selectJob, useStore } from "@/lib/store";
import { checkCrewKey, joinSharedJob, listSharedJobs, loadSyncSettings, saveSyncSettings, syncJob, useSharedJobs, useSyncStatus, type SharedJobSummary } from "@/lib/sync";

export function OfficeConnection({ onConnected }: { onConnected?: () => void }) {
  const [settings, setSettings] = useState(loadSyncSettings);
  const [busy, setBusy] = useState(false);
  const id = useId();
  return (
    <form className="grid gap-3" onSubmit={async (event) => {
      event.preventDefault();
      setBusy(true);
      try {
        const result = await checkCrewKey(settings.crewKey.trim());
        if (result !== "ok") throw new Error(result === "wrong key" ? "That crew key was not accepted." : result === "not configured" ? "Shared jobs are not configured." : "Office PC storage is unreachable.");
        saveSyncSettings({ ...settings, crewKey: settings.crewKey.trim(), name: settings.name.trim() });
        toast.success("Connected to office storage");
        onConnected?.();
      } catch (error) { toast.error(error instanceof Error ? error.message : "Couldn't connect."); }
      finally { setBusy(false); }
    }}>
      <div className="grid gap-1.5">
        <Label htmlFor={`${id}-name`}>Your name</Label>
        <Input id={`${id}-name`} data-testid="crew-name-input" className="h-12" autoComplete="name" maxLength={80} value={settings.name} onChange={(e) => setSettings({ ...settings, name: e.target.value })} placeholder="Name on your uploads" />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor={`${id}-key`}>Crew key</Label>
        <Input id={`${id}-key`} data-testid="crew-key-input" className="h-12" type="password" autoComplete="off" value={settings.crewKey} onChange={(e) => setSettings({ ...settings, crewKey: e.target.value })} />
      </div>
      <div className="flex gap-2">
        <Button data-testid="crew-connect" className="h-12 flex-1" disabled={busy || !settings.crewKey.trim()} type="submit">{busy ? "Connecting…" : "Connect"}</Button>
        <Button type="button" variant="outline" className="h-12" onClick={() => {
          const next = { ...settings, crewKey: "" };
          saveSyncSettings(next); setSettings(next); onConnected?.(); toast.success("Office sync disconnected");
        }}>Disconnect</Button>
      </div>
      <p className="text-xs text-muted-foreground">Only jobs you share or join sync to the office PC. Your key stays on this device.</p>
    </form>
  );
}

export function SharedJobs({ onOpenJob }: { onOpenJob: () => void }) {
  const jobs = useStore((s) => s.jobs);
  const shared = useSharedJobs();
  const [connected, setConnected] = useState(() => !!loadSyncSettings().crewKey);
  const [list, setList] = useState<SharedJobSummary[]>([]);
  const [busy, setBusy] = useState(false);
  const [opening, setOpening] = useState<string | null>(null);
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");
  async function refresh() {
    setConnected(!!loadSyncSettings().crewKey);
    if (!loadSyncSettings().crewKey) { setList([]); return; }
    setBusy(true);
    try { setList(await listSharedJobs()); setError(""); }
    catch (e) { const message = e instanceof Error ? e.message : "Couldn't load shared jobs."; setError(message); toast.error(message); }
    finally { setBusy(false); }
  }
  useEffect(() => {
    const initialRefresh = setTimeout(() => { void refresh(); }, 0);
    const refreshList = () => { void refresh(); };
    window.addEventListener("snap-sync-settings", refreshList);
    return () => { clearTimeout(initialRefresh); window.removeEventListener("snap-sync-settings", refreshList); };
  }, []);
  return (
    <section data-testid="shared-jobs" className="grid gap-3 rounded-2xl border bg-card p-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-semibold">Shared jobs (office PC)</h2>
        {connected && <Button className="h-11" variant="outline" disabled={busy} onClick={() => void refresh()}>Refresh</Button>}
      </div>
      {!connected ? <><p className="text-sm text-muted-foreground">Connect to office storage</p><OfficeConnection onConnected={() => void refresh()} /></> : <>
        {error && <p role="alert" className="text-sm text-muted-foreground">{error}</p>}
        {busy && <p className="text-sm text-muted-foreground">Loading shared jobs…</p>}
        {!busy && !error && !list.length && <p className="text-sm text-muted-foreground">No shared jobs yet. Use a job’s menu to share it to the office.</p>}
        {list.map((job) => <button key={job.id} type="button" data-testid="shared-job-open" disabled={opening !== null} className="grid min-h-20 gap-1 rounded-xl border p-3 text-left active:bg-muted disabled:opacity-60" onClick={async () => {
          setOpening(job.id); setProgress("");
          try {
            await joinSharedJob(job.id, (done, total) => setProgress(`${done}/${total} photos`));
            selectJob(job.id); onOpenJob();
          } catch (e) { toast.error(e instanceof Error ? e.message : "Couldn't open shared job."); }
          finally { setOpening(null); }
        }}>
          <span className="flex flex-wrap items-center gap-2"><span className="font-semibold">{job.name}</span>{jobs.some((j) => j.id === job.id) && <span className="rounded-full bg-muted px-2 py-1 text-xs">On this phone</span>}</span>
          <span className="text-sm text-muted-foreground">{[job.address, job.date].filter(Boolean).join(" · ")}</span>
          <span className="text-xs text-muted-foreground">{job.roomCount} rooms · {job.itemCount} items · {job.photoCount} photos · {job.preStartCount} Pre-Start</span>
          {opening === job.id && <span className="text-sm">{shared.has(job.id) ? "Syncing" : "Joining"}… {progress}</span>}
        </button>)}
      </>}
    </section>
  );
}

export function SyncChip() {
  const jobId = useStore((s) => s.currentJobId);
  const value = useSyncStatus(jobId);
  if (!value || !jobId) return null;
  return <div className="mx-auto flex max-w-3xl items-center justify-between gap-3 px-4 pb-2 text-xs">
    <span data-testid="sync-status" role="status" className="rounded-full bg-muted px-3 py-1.5">{value === "synced" ? "Synced" : value === "syncing" ? "Syncing…" : value === "error" ? "Check crew key" : "Offline – queued"}</span>
    <Button data-testid="sync-now" className="h-11" size="sm" variant="ghost" disabled={value === "syncing"} onClick={() => { void syncJob(jobId).catch((e) => toast.error(e.message)); }}>Sync now</Button>
  </div>;
}
