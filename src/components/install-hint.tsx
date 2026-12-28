"use client";

import { useSyncExternalStore } from "react";
import { CheckCircle2, Ellipsis, Share, SquarePlus } from "lucide-react";
import { detectInstallContext, type InstallPlatform } from "@/lib/install";

function Steps({ children }: { children: React.ReactNode }) {
  return <ol className="list-decimal space-y-1 pl-5 text-sm text-muted-foreground">{children}</ol>;
}

const ShareIcon = () => <Share className="inline size-4 align-text-bottom" aria-label="Share" />;
const AddIcon = () => <SquarePlus className="inline size-4 align-text-bottom" aria-hidden />;

function subscribe(onChange: () => void) {
  const mq = window.matchMedia?.("(display-mode: standalone)");
  mq?.addEventListener("change", onChange);
  return () => mq?.removeEventListener("change", onChange);
}

export function InstallHint() {
  const platform = useSyncExternalStore<InstallPlatform | null>(
    subscribe,
    () => detectInstallContext().platform,
    () => null,
  );
  if (!platform) return null;
  switch (platform) {
    case "standalone":
      return (
        <p className="flex items-center gap-2 text-sm text-muted-foreground" data-testid="install-hint" data-platform={platform}>
          <CheckCircle2 className="size-4 text-green-600" /> Installed. You&apos;re using the Home Screen app.
        </p>
      );
    case "ios-safari-modern":
      return (
        <div className="grid gap-2" data-testid="install-hint" data-platform={platform}>
          <Steps>
            <li>
              Tap <Ellipsis className="inline size-4 align-text-bottom" aria-label="More" /> next to the address bar, then{" "}
              <ShareIcon /> Share.
            </li>
            <li>
              Scroll down and tap <AddIcon /> <b>Add to Home Screen</b>.
            </li>
            <li>
              Keep <b>Open as Web App</b> switched on, then tap <b>Add</b>.
            </li>
          </Steps>
        </div>
      );
    case "ios-safari-legacy":
      return (
        <div className="grid gap-2" data-testid="install-hint" data-platform={platform}>
          <Steps>
            <li>
              Tap the <ShareIcon /> Share button in Safari&apos;s toolbar (at the bottom on iPhone, at the top on iPad).
            </li>
            <li>
              Scroll down and tap <AddIcon /> <b>Add to Home Screen</b>, then tap <b>Add</b>.
            </li>
            <li>Open Snap Inventory from the new Home Screen icon, not from Safari.</li>
          </Steps>
          <p className="text-xs text-muted-foreground">
            If the icon opens in a Safari tab, it was added before full-screen support was turned on. Delete the icon and
            add it again.
          </p>
        </div>
      );
    case "ios-other-browser":
      return (
        <div className="grid gap-2" data-testid="install-hint" data-platform={platform}>
          <Steps>
            <li>
              Tap <ShareIcon /> Share (in the address bar or the ⋯ menu).
            </li>
            <li>
              Tap <AddIcon /> <b>Add to Home Screen</b>, then <b>Add</b>.
            </li>
          </Steps>
          <p className="text-xs text-muted-foreground">If that option is missing, open this page in Safari and add it from there.</p>
        </div>
      );
    case "ios-other-browser-legacy":
    case "ios-in-app":
      return (
        <p className="text-sm text-muted-foreground" data-testid="install-hint" data-platform={platform}>
          On this iPhone, only Safari can add Snap Inventory to the Home Screen. Open this page in Safari, tap{" "}
          <ShareIcon /> Share, then <b>Add to Home Screen</b>.
        </p>
      );
    case "android":
      return (
        <p className="text-sm text-muted-foreground" data-testid="install-hint" data-platform={platform}>
          In Chrome, tap ⋮, then <b>Install app</b> (or <b>Add to Home screen</b>).
        </p>
      );
    default:
      return (
        <p className="text-sm text-muted-foreground" data-testid="install-hint" data-platform={platform}>
          iPhone (Safari): tap Share, then “Add to Home Screen”. Android (Chrome): tap ⋮, then “Install app”.
        </p>
      );
  }
}
