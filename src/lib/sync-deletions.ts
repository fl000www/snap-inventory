import { getDb } from "./db";
import type { SyncKind } from "./types";

/** Persist before removing a record, so an interrupted/offline delete can still propagate. */
export async function recordDeletions(jobId: string, kind: SyncKind, ids: string[]) {
  if (!ids.length) return;
  const db = await getDb();
  if (!db.objectStoreNames.contains("tombstones")) return;
  const tx = db.transaction("tombstones", "readwrite");
  for (const id of ids) await tx.store.put({ key: `${jobId}|${kind}|${id}`, jobId, kind, id, deletedAt: Date.now() });
  await tx.done;
}
