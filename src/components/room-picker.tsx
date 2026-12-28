"use client";

import { useRef, useState } from "react";
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { Loader2, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogDescription, DialogHeader, DialogOverlay, DialogPortal, DialogTitle } from "@/components/ui/dialog";
import type { Room } from "@/lib/types";

export function RoomPicker({ rooms, open, onOpenChange, onPick }: {
  rooms: Room[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onPick: (roomId: string | null) => Promise<void>;
}) {
  const [saving, setSaving] = useState(false);
  const pending = useRef(false);
  const pick = async (roomId: string | null) => {
    if (pending.current) return;
    pending.current = true;
    setSaving(true);
    try {
      await onPick(roomId);
      onOpenChange(false);
    } catch {
      toast.error("Couldn't save the room assignment. Please try again.");
    } finally {
      pending.current = false;
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(value) => { if (!pending.current) onOpenChange(value); }}>
      <DialogPortal>
        <DialogOverlay className="z-[70]" />
        <DialogPrimitive.Popup className="fixed top-1/2 left-1/2 z-[80] flex max-h-[85dvh] w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 flex-col gap-4 rounded-xl bg-popover p-4 text-popover-foreground shadow-xl ring-1 ring-foreground/10 outline-none">
          <DialogHeader className="pr-12">
            <DialogTitle>Move to room</DialogTitle>
            <DialogDescription>Tap a room to assign it. Manual placements are kept when auto-sorting.</DialogDescription>
          </DialogHeader>
          <DialogClose render={<Button variant="ghost" className="absolute top-2 right-2 size-11" aria-label="Close room picker" disabled={saving} />}>
            <X className="size-5" />
          </DialogClose>
          <div className="flex min-h-0 flex-col gap-2 overflow-y-auto" aria-busy={saving}>
            {[{ id: "none", name: "Unsorted" }, ...rooms].map((room) => (
              <Button key={room.id} variant="outline" className="h-auto min-h-14 shrink-0 justify-start whitespace-normal px-4 py-3 text-left text-base" disabled={saving} onClick={() => void pick(room.id === "none" ? null : room.id)} data-testid="room-pick-option" data-room-id={room.id}>
                {room.name}
              </Button>
            ))}
          </div>
          {saving && <p role="status" className="flex items-center gap-2 text-sm"><Loader2 className="size-4 animate-spin" /> Saving room…</p>}
        </DialogPrimitive.Popup>
      </DialogPortal>
    </Dialog>
  );
}
