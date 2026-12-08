"use client";

import { useEffect, useState } from "react";
import { CheckCircle2, Eye, EyeOff, Monitor, Moon, Sun, X } from "lucide-react";
import { useTheme } from "next-themes";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import {
  loadAiSettings,
  loadCameraMode,
  saveAiSettings,
  saveCameraMode,
  type CameraMode,
  type ClientAiSettings,
} from "@/lib/settings";
import { deleteAllData } from "@/lib/store";
import { cn } from "@/lib/utils";
import { ConfirmDialog } from "./shared";

interface ServerStatus {
  serverConfigured: boolean;
  provider: string | null;
  model: string | null;
}

export function SettingsSheet({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        showCloseButton={false}
        className="overflow-y-auto data-[side=right]:w-full sm:data-[side=right]:max-w-md"
      >
        <SheetClose render={<Button variant="ghost" aria-label="Close settings" className="absolute top-3 right-3 size-12" />}>
          <X className="size-6" />
        </SheetClose>
        {open && <SettingsBody />}
      </SheetContent>
    </Sheet>
  );
}

function Segmented<T extends string>({
  value,
  onChange,
  options,
}: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: string; icon?: React.ReactNode }[];
}) {
  return (
    <div className="grid gap-1 rounded-xl bg-muted p-1" style={{ gridTemplateColumns: `repeat(${options.length}, 1fr)` }}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          onClick={() => onChange(o.value)}
          className={cn(
            "flex h-12 items-center justify-center gap-2 rounded-lg text-base font-medium",
            value === o.value ? "bg-background shadow-sm" : "text-muted-foreground",
          )}
        >
          {o.icon}
          {o.label}
        </button>
      ))}
    </div>
  );
}

function SettingsBody() {
  const { theme, setTheme } = useTheme();
  const [camera, setCamera] = useState<CameraMode>(() => loadCameraMode());
  const [ai, setAi] = useState<ClientAiSettings>(() => loadAiSettings());
  const [showKey, setShowKey] = useState(false);
  const [status, setStatus] = useState<ServerStatus | null>(null);
  const [usage, setUsage] = useState<string | null>(null);
  const [confirmWipe, setConfirmWipe] = useState(false);

  useEffect(() => {
    fetch("/api/analyze")
      .then((r) => r.json())
      .then(setStatus)
      .catch(() => setStatus(null));
    navigator.storage?.estimate?.().then((e) => {
      if (e.usage != null) setUsage(`${(e.usage / 1024 / 1024).toFixed(1)} MB used on this device`);
    });
  }, []);

  const providerLabel = (p: string | null) => (p === "xai" ? "xAI Grok" : p === "openai" ? "OpenAI" : p ?? "");

  return (
    <div className="flex flex-col gap-6 px-5 pb-10">
      <SheetHeader className="px-0 pt-5">
        <SheetTitle className="text-2xl">Settings</SheetTitle>
        <SheetDescription>Everything is stored on this device. No account needed.</SheetDescription>
      </SheetHeader>

      <section className="grid gap-2">
        <Label className="text-base">Appearance</Label>
        <Segmented
          value={(theme as "light" | "dark" | "system") ?? "system"}
          onChange={setTheme}
          options={[
            { value: "light", label: "Light", icon: <Sun className="size-4" /> },
            { value: "dark", label: "Dark", icon: <Moon className="size-4" /> },
            { value: "system", label: "Auto", icon: <Monitor className="size-4" /> },
          ]}
        />
      </section>

      <section className="grid gap-2">
        <Label className="text-base">Camera</Label>
        <Segmented
          value={camera}
          onChange={(v) => {
            setCamera(v);
            saveCameraMode(v);
          }}
          options={[
            { value: "inapp", label: "Rapid (in-app)" },
            { value: "native", label: "Phone camera" },
          ]}
        />
        <p className="text-sm text-muted-foreground">
          Rapid keeps the viewfinder open so you can tap the shutter again and again. Phone camera opens the
          system camera for each shot.
        </p>
      </section>

      <section className="grid gap-3">
        <Label className="text-base">AI analysis</Label>
        {status?.serverConfigured ? (
          <div className="flex items-start gap-2 rounded-xl bg-emerald-500/10 p-3 text-sm">
            <CheckCircle2 className="mt-0.5 size-5 shrink-0 text-emerald-600" />
            <p>
              Using the server&apos;s {providerLabel(status.provider)} key ({status.model}). No personal key needed.
            </p>
          </div>
        ) : (
          <>
            <p className={cn("rounded-xl p-3 text-sm", ai.apiKey ? "bg-muted" : "bg-amber-500/15")} data-testid="ai-mode">
              {ai.apiKey
                ? `No server key is set, so your own ${providerLabel(ai.provider)} key is used.`
                : "Demo mode: no AI key is configured, so photos get sample results. Add your own key below for real analysis."}
            </p>
            <form
              className="grid gap-3"
              onSubmit={(e) => {
                e.preventDefault();
                saveAiSettings(ai);
                toast.success(ai.apiKey ? "API key saved on this device" : "API key removed");
              }}
            >
              <Segmented
                value={ai.provider}
                onChange={(provider) => setAi({ ...ai, provider })}
                options={[
                  { value: "openai", label: "OpenAI" },
                  { value: "xai", label: "xAI Grok" },
                ]}
              />
              <div className="grid gap-1.5">
                <Label htmlFor="api-key">Your API key</Label>
                <div className="relative">
                  <Input
                    id="api-key"
                    type={showKey ? "text" : "password"}
                    autoComplete="off"
                    className="h-12 pr-12"
                    value={ai.apiKey}
                    onChange={(e) => setAi({ ...ai, apiKey: e.target.value.trim() })}
                    placeholder={ai.provider === "xai" ? "xai-…" : "sk-…"}
                  />
                  <button
                    type="button"
                    aria-label={showKey ? "Hide key" : "Show key"}
                    className="absolute right-1 top-1 flex size-10 items-center justify-center text-muted-foreground"
                    onClick={() => setShowKey((s) => !s)}
                  >
                    {showKey ? <EyeOff className="size-5" /> : <Eye className="size-5" />}
                  </button>
                </div>
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="api-model">Model (optional)</Label>
                <Input
                  id="api-model"
                  className="h-12"
                  value={ai.model}
                  onChange={(e) => setAi({ ...ai, model: e.target.value.trim() })}
                  placeholder={ai.provider === "xai" ? "grok-4" : "gpt-4.1-mini"}
                />
              </div>
              <p className="text-xs text-muted-foreground">
                The key stays in this browser and is only sent to this app&apos;s server, which forwards it to the AI
                provider for each photo. It is never stored on the server.
              </p>
              <Button type="submit" className="h-12 text-base">
                Save key
              </Button>
            </form>
          </>
        )}
      </section>

      <section className="grid gap-2">
        <Label className="text-base">Install on your phone</Label>
        <p className="text-sm text-muted-foreground">
          iPhone (Safari): tap Share, then “Add to Home Screen”. Android (Chrome): tap ⋮, then “Install app”.
        </p>
      </section>

      <section className="grid gap-2">
        <Label className="text-base">Data</Label>
        {usage && <p className="text-sm text-muted-foreground">{usage}</p>}
        <Button variant="destructive" className="h-12 text-base" onClick={() => setConfirmWipe(true)}>
          Delete all jobs and photos
        </Button>
      </section>

      <ConfirmDialog
        open={confirmWipe}
        onOpenChange={setConfirmWipe}
        title="Delete everything?"
        description="All jobs, rooms, items and photos on this device are permanently erased. Export anything you need first."
        confirmLabel="Delete everything"
        onConfirm={async () => {
          await deleteAllData();
          toast.success("All data deleted");
        }}
      />
    </div>
  );
}
