"use client";

import { getDb } from "./db";
import { getState, mergeItems, setState } from "./store";
import { itemDisposition, type Disposition } from "./types";

/** Set Disposed / Saved by client on one or more items. Touches nothing else. */
export async function setDisposition(ids: string[], disposition: Disposition) {
  const idSet = new Set(ids);
  const changed = getState()
    .items.filter((i) => idSet.has(i.id) && itemDisposition(i) !== disposition)
    .map((i) => ({ ...i, updatedAt: Date.now(), disposition }));
  if (!changed.length) return 0;
  const db = await getDb();
  const tx = db.transaction("items", "readwrite");
  for (const i of changed) await tx.store.put(i);
  await tx.done;
  const byId = new Map(changed.map((i) => [i.id, i]));
  setState((s) => ({ items: s.items.map((i) => byId.get(i.id) ?? i) }));
  return changed.length;
}

export interface MergeConflict {
  targetId: string;
  sourceIds: string[];
  targetDisposition: Disposition;
  anySourceSaved: boolean;
}

type Ask = (c: MergeConflict) => Promise<Disposition | null>;
let ask: Ask | null = null;

/** The app registers a dialog here so conflicting merges can ask the user. */
export function registerMergeDispositionAsk(fn: Ask | null) {
  ask = fn;
}

/**
 * Merge with disposition safety. If the lines disagree (some saved, some disposed) and a dialog is
 * registered, the user picks. Otherwise the merged line is Saved if any merged line was Saved,
 * so a "Saved by client" mark is never silently lost.
 */
export async function mergeItemsSafe(targetId: string, sourceIds: string[], opts: { interactive?: boolean } = {}) {
  const s = getState();
  const target = s.items.find((i) => i.id === targetId);
  if (!target) return;
  const sources = sourceIds.filter((id) => id !== targetId).map((id) => s.items.find((i) => i.id === id)).filter((i) => !!i);
  const targetDisposition = itemDisposition(target);
  const anySourceSaved = sources.some((i) => itemDisposition(i) === "saved");
  const all = [target, ...sources].map(itemDisposition);
  const conflict = all.includes("saved") && all.includes("disposed");
  let chosen: Disposition | null = targetDisposition === "saved" || anySourceSaved ? "saved" : "disposed";
  if (conflict && ask && opts.interactive) {
    chosen = await ask({ targetId, sourceIds, targetDisposition, anySourceSaved });
    if (!chosen) return; // cancelled
  }
  const merged = await mergeItems(targetId, sourceIds);
  if (merged && itemDisposition(merged) !== chosen) await setDisposition([merged.id], chosen);
  return merged;
}
