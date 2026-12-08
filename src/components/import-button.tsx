"use client";

import { useRef } from "react";
import { ImagePlus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { importPhotos, useStore } from "@/lib/store";
import { cn } from "@/lib/utils";

/** Pick existing photos from the camera roll (several at once) and queue them for AI analysis. */
export function ImportPhotosButton({
  className,
  label = "Import photos",
  variant = "outline",
  testId = "import-photos",
}: {
  className?: string;
  label?: string;
  variant?: "outline" | "default" | "secondary";
  testId?: string;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const importing = useStore((s) => s.importing);

  const onFiles = async (list: FileList | null) => {
    const files = Array.from(list ?? []);
    if (!files.length) return;
    const { added, failed } = await importPhotos(files);
    if (added) toast.success(`${added} photo${added === 1 ? "" : "s"} imported — analyzing`);
    if (failed.length) {
      toast.error(
        `${failed.length} photo${failed.length === 1 ? "" : "s"} couldn't be opened${
          failed.some((n) => /\.hei[cf]$/i.test(n)) ? " (HEIC isn't supported in this browser)" : ""
        }.`,
      );
    }
  };

  return (
    <>
      <Button
        variant={variant}
        className={cn("h-12 px-5 text-base", className)}
        disabled={!!importing}
        onClick={() => ref.current?.click()}
        data-testid={testId}
      >
        <ImagePlus className="size-5" /> {importing ? `Importing ${importing.done}/${importing.total}…` : label}
      </Button>
      <input
        ref={ref}
        type="file"
        accept="image/*,.heic,.heif"
        multiple
        className="hidden"
        data-testid={`${testId}-input`}
        onChange={(e) => {
          onFiles(e.target.files);
          e.target.value = "";
        }}
      />
    </>
  );
}
