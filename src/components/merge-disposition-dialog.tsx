"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { registerMergeDispositionAsk, type MergeConflict } from "@/lib/disposition";
import type { Disposition } from "@/lib/types";

/**
 * When the user merges lines and some are "Saved by client" while others are "Disposed", ask which
 * status the merged line should have. (Background AI merges never ask; they keep Saved if any was Saved.)
 */
export function MergeDispositionDialog() {
  const [conflict, setConflict] = useState<MergeConflict | null>(null);
  const resolveRef = useRef<((d: Disposition | null) => void) | null>(null);

  useEffect(() => {
    registerMergeDispositionAsk(
      (c) =>
        new Promise<Disposition | null>((resolve) => {
          resolveRef.current?.(null);
          resolveRef.current = resolve;
          setConflict(c);
        }),
    );
    return () => registerMergeDispositionAsk(null);
  }, []);

  const finish = (d: Disposition | null) => {
    resolveRef.current?.(d);
    resolveRef.current = null;
    setConflict(null);
  };

  return (
    <Dialog open={!!conflict} onOpenChange={(o) => !o && finish(null)}>
      <DialogContent className="max-w-sm" data-testid="merge-disposition-dialog">
        <DialogHeader>
          <DialogTitle className="text-lg">Saved or disposed?</DialogTitle>
          <DialogDescription>
            Some of the lines you are merging are marked “Saved by client” and others “Disposed”. Which status should the
            merged item have?
          </DialogDescription>
        </DialogHeader>
        <DialogFooter className="flex-col gap-2 sm:flex-col">
          <Button
            className="h-12 bg-emerald-600 text-base text-white hover:bg-emerald-700"
            data-testid="merge-keep-saved"
            onClick={() => finish("saved")}
          >
            Keep “Saved by client”
          </Button>
          <Button variant="outline" className="h-12 text-base" data-testid="merge-keep-disposed" onClick={() => finish("disposed")}>
            Mark as Disposed
          </Button>
          <Button variant="ghost" className="h-11 text-base" data-testid="merge-cancel" onClick={() => finish(null)}>
            Cancel merge
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
