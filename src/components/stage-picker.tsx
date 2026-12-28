"use client";

import { PHOTO_STAGES, STAGE_LABEL, STAGE_SHORT, type PhotoStage } from "@/lib/types";
import { cn } from "@/lib/utils";

export function StagePicker({
  value,
  onChange,
  variant = "default",
}: {
  value: PhotoStage;
  onChange: (s: PhotoStage) => void;
  /** "camera" = white-on-dark for the camera overlay. */
  variant?: "default" | "camera";
}) {
  return (
    <div className="grid grid-cols-4 gap-1.5" role="radiogroup" aria-label="Stage">
      {PHOTO_STAGES.map((s) => (
        <button
          key={s}
          type="button"
          role="radio"
          aria-checked={value === s}
          aria-label={STAGE_LABEL[s]}
          data-testid={`stage-${s}`}
          onClick={() => onChange(s)}
          className={cn(
            "h-12 rounded-xl px-1 text-sm font-semibold transition active:scale-95",
            variant === "camera"
              ? value === s
                ? "bg-primary text-primary-foreground"
                : "border border-white/30 bg-black/45 text-white"
              : value === s
                ? "bg-primary text-primary-foreground"
                : "border bg-background text-foreground active:bg-muted",
          )}
        >
          {STAGE_SHORT[s]}
        </button>
      ))}
    </div>
  );
}
