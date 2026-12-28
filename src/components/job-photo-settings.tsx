"use client";

import { useEffect, useState } from "react";
import { CheckCircle2, AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { loadCrewToken, pendingUploads, refreshServerStatus, saveCrewToken, useJobPhotos } from "@/lib/job-photos/store";

const STORAGE_LABEL = {
  blob: "Vercel Blob (private)",
  disk: "This server's disk",
  none: "Not set up",
} as const;

export function JobPhotoSettings() {
  const server = useJobPhotos((s) => s.server);
  const blocked = useJobPhotos((s) => s.blocked);
  const pending = useJobPhotos((s) => pendingUploads(s));
  const [token, setToken] = useState(() => loadCrewToken());

  useEffect(() => {
    refreshServerStatus();
  }, []);

  return (
    <section className="grid gap-2" data-testid="job-photo-settings">
      <Label className="text-base">Job photo storage</Label>
      {server ? (
        <p className="flex items-center gap-2 text-sm">
          {server.storage === "none" ? (
            <AlertTriangle className="size-4 text-amber-500" />
          ) : (
            <CheckCircle2 className="size-4 text-green-600" />
          )}
          {STORAGE_LABEL[server.storage]}
          {pending ? ` · ${pending} waiting on this phone` : ""}
        </p>
      ) : (
        <p className="text-sm text-muted-foreground">Checking the server…</p>
      )}
      {server?.storage === "none" && (
        <p className="text-sm text-muted-foreground">
          Connect a private Vercel Blob store to this project (Storage → Blob) and redeploy. Until then, job photos stay
          queued on this phone.
        </p>
      )}
      {blocked && <p className="text-sm text-destructive">{blocked}</p>}
      {server?.tokenRequired && (
        <form
          className="grid gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            saveCrewToken(token);
          }}
        >
          <Label htmlFor="crew-code" className="text-sm">
            Crew upload code {server.authorized ? "(accepted)" : ""}
          </Label>
          <Input
            id="crew-code"
            className="h-12"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            autoComplete="off"
            autoCapitalize="off"
            placeholder="Ask your supervisor"
          />
          <Button type="submit" variant="outline" className="h-12 text-base">
            Save code
          </Button>
        </form>
      )}
    </section>
  );
}
