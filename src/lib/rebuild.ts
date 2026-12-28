"use client";

import { getDb } from "./db";
import { recordDeletions } from "./sync-deletions";
import { loadAiSettings } from "./settings";
import { blobToDataUrl } from "./image";
import { getPhotoBlob, getState, setState } from "./store";
import { itemDisposition, itemPhotoIds, type AnalyzeResponse, type Backup, type Item, type MergeCandidate, type RebuildJob } from "./types";

/** Analysis prompt version. 2 = center-subject focus + same-item matching. */
export const ANALYSIS_VERSION = 2;
const MAX_CANDIDATES = 6;
const MAX_CANDIDATE_THUMBS = 3;
const MAX_ATTEMPTS = 3;

const uid = () => crypto.randomUUID();
const isUserEdited = (i: Item) => Boolean(i.edited || i.userEdited);

class OfflineError extends Error {}

/* ---------------- Backups (undo) ---------------- */

export async function loadBackups(): Promise<Backup[]> {
  const db = await getDb();
  if (!db.objectStoreNames.contains("backups")) return [];
  return (await db.getAll("backups")).sort((a, b) => b.createdAt - a.createdAt);
}

async function putBackup(b: Backup) {
  const db = await getDb();
  await db.put("backups", b);
  setState((s) => ({ backups: [b, ...s.backups.filter((x) => x.id !== b.id)].sort((a, c) => c.createdAt - a.createdAt) }));
}

async function removeBackup(id: string) {
  const db = await getDb();
  await db.delete("backups", id);
  setState((s) => ({ backups: s.backups.filter((b) => b.id !== id) }));
}

/** Keep only the newest backup of each kind per job, so undo storage stays small. */
async function pruneBackups(kind: Backup["kind"], jobId: string | null, keepId: string) {
  for (const b of getState().backups) {
    if (b.kind === kind && b.jobId === jobId && b.id !== keepId) await removeBackup(b.id);
  }
}

/* ---------------- Re-analyze a job ---------------- */

async function saveRebuild(r: RebuildJob) {
  const db = await getDb();
  await db.put("rebuilds", r);
  setState((s) => ({ rebuilds: [...s.rebuilds.filter((x) => x.jobId !== r.jobId), r] }));
}

async function dropRebuild(jobId: string) {
  const db = await getDb();
  await db.delete("rebuilds", jobId);
  setState((s) => ({ rebuilds: s.rebuilds.filter((x) => x.jobId !== jobId) }));
}

export async function loadRebuilds(): Promise<RebuildJob[]> {
  const db = await getDb();
  if (!db.objectStoreNames.contains("rebuilds")) return [];
  return db.getAll("rebuilds");
}

/** Every photo of the job, oldest first, with the room of the item it belongs to. */
async function jobPhotosInOrder(jobId: string) {
  const db = await getDb();
  const photos = await db.getAllFromIndex("photos", "jobId", jobId);
  const items = getState().items.filter((i) => i.jobId === jobId);
  const roomOf = new Map<string, string | null>();
  for (const i of [...items].sort((a, b) => a.createdAt - b.createdAt)) {
    for (const p of itemPhotoIds(i)) if (!roomOf.has(p) || roomOf.get(p) == null) roomOf.set(p, i.roomId ?? roomOf.get(p) ?? null);
  }
  photos.sort((a, b) => a.createdAt - b.createdAt);
  return {
    photoIds: photos.map((p) => p.id),
    photoRooms: Object.fromEntries(photos.map((p) => [p.id, roomOf.get(p.id) ?? null])) as Record<string, string | null>,
    photoTimes: Object.fromEntries(photos.map((p) => [p.id, p.createdAt])) as Record<string, number>,
  };
}

export type StartResult = "started" | "offline" | "busy" | "no-photos" | "analyzing";

export async function startReanalyzeJob(jobId: string): Promise<StartResult> {
  const s = getState();
  if (s.rebuilds.some((r) => r.jobId === jobId)) return "busy";
  if (!navigator.onLine) return "offline";
  const jobItems = s.items.filter((i) => i.jobId === jobId);
  if (jobItems.some((i) => i.status === "pending" || i.status === "analyzing")) return "analyzing";
  const { photoIds, photoRooms } = await jobPhotosInOrder(jobId);
  if (!photoIds.length) return "no-photos";

  const backup: Backup = {
    id: uid(),
    kind: "reanalyze",
    jobId,
    createdAt: Date.now(),
    items: jobItems.map((i) => ({ ...i })),
  };
  await putBackup(backup);
  await saveRebuild({
    jobId,
    backupId: backup.id,
    startedAt: Date.now(),
    photoIds,
    photoRooms,
    nextIndex: 0,
    staged: [],
    attempts: 0,
  });
  pumpRebuilds();
  return "started";
}

/** Stop a running re-analysis. The live list was never touched; the unused snapshot is discarded. */
export async function cancelReanalyze(jobId: string) {
  const r = getState().rebuilds.find((x) => x.jobId === jobId);
  if (!r) return;
  running.delete(jobId);
  await dropRebuild(jobId);
  await removeBackup(r.backupId);
}

function stagedCandidates(staged: Item[], roomId: string | null, photoId: string): MergeCandidate[] {
  return staged
    .filter(
      (i) =>
        i.status === "done" &&
        (!roomId || !i.roomId || i.roomId === roomId) &&
        !itemPhotoIds(i).includes(photoId),
    )
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, MAX_CANDIDATES)
    .map((i, idx) => {
      const ids = itemPhotoIds(i);
      const last = ids[ids.length - 1];
      return { id: i.id, name: i.name, description: i.description, thumb: idx < MAX_CANDIDATE_THUMBS && last ? getState().thumbs[last] : undefined };
    });
}

async function analyzeForRebuild(photoId: string, candidates: MergeCandidate[]): Promise<AnalyzeResponse> {
  const blob = await getPhotoBlob(photoId);
  if (!blob) throw new Error("Photo is missing");
  const image = await blobToDataUrl(blob);
  const ai = loadAiSettings();
  let res: Response;
  try {
    res = await fetch("/api/analyze", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        image,
        candidates: candidates.length ? candidates : undefined,
        clientKey: ai.apiKey ? { provider: ai.provider, apiKey: ai.apiKey, model: ai.model || undefined } : undefined,
      }),
    });
  } catch {
    throw new OfflineError("Network unavailable");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Analysis failed (${res.status})`);
  return data as AnalyzeResponse;
}

function newStagedItem(jobId: string, photoId: string, roomId: string | null, createdAt: number): Item & { photoIds: string[] } {
  return {
    id: uid(),
    jobId,
    roomId,
    photoId,
    photoIds: [photoId],
    name: "",
    description: "",
    category: "Other",
    quantity: 1,
    usedValue: null,
    newValue: null,
    status: "done",
    createdAt,
    analysisVersion: ANALYSIS_VERSION,
  };
}

/** Apply one photo's AI result to the staged list. The photo is always attached somewhere. */
function applyResult(r: RebuildJob, photoId: string, result: AnalyzeResponse | null, photoTime: number) {
  const staged: (Item & { photoIds: string[] })[] = r.staged.map((i) => ({ ...i, photoIds: [...itemPhotoIds(i)] }));
  const roomId = r.photoRooms[photoId] ?? null;
  const already = staged.some((i) => itemPhotoIds(i).includes(photoId));
  if (already) return staged;

  const sameAs = result?.sameAsId ? staged.find((i) => i.id === result.sameAsId) : undefined;
  if (sameAs) {
    sameAs.photoIds = [...itemPhotoIds(sameAs), photoId];
    sameAs.photoId = sameAs.photoIds[0];
    return staged;
  }
  const lines = result?.items ?? [];
  if (!lines.length) {
    staged.push({ ...newStagedItem(r.jobId, photoId, roomId, photoTime), name: "Unidentified" });
    return staged;
  }
  lines.forEach((a, idx) => {
    staged.push({
      ...newStagedItem(r.jobId, photoId, roomId, photoTime + idx),
      name: a.name,
      description: a.description,
      quantity: a.quantity,
      category: a.category,
      usedValue: a.estimatedUsedValueCad,
      newValue: a.estimatedNewPriceCad,
      aiSource: result!.source,
    });
  });
  return staged;
}

/**
 * Swap the staged list in for the job's items in one transaction.
 * - Items edited by hand keep their own values; only their extra photos from merging are kept if any.
 * - Photos on the live list that were added after the rebuild started are kept as they are.
 * - Any job photo not attached to a resulting item gets an "Unidentified" line.
 */
async function finishRebuild(r: RebuildJob) {
  const s = getState();
  const live = s.items.filter((i) => i.jobId === r.jobId);
  const rebuilt = new Set(r.photoIds);
  const oldJobItems = (s.backups.find((b) => b.id === r.backupId)?.items ?? live).filter((i) => i.jobId === r.jobId);

  const final: Item[] = [];
  const keptIds = new Set<string>();
  // 1. Hand-edited items and anything created after the rebuild started: keep as they are now.
  for (const i of live) {
    const ids = itemPhotoIds(i);
    const isNew = ids.length ? ids.some((p) => !rebuilt.has(p)) : i.createdAt >= r.startedAt;
    if (isUserEdited(i) || isNew) {
      final.push({ ...i, photoIds: itemPhotoIds(i) });
      keptIds.add(i.id);
    }
  }
  // 2. AI-rebuilt lines. A staged line whose photos all belong to kept hand-edited items is folded into
  //    that edited item only when the photo had exactly one old line (so it is the same item).
  //    Otherwise it is kept as its own line if its name differs from the edited lines on those photos.
  const norm = (x: string) => x.trim().toLowerCase();
  const photoToOld = new Map<string, Item[]>();
  for (const o of oldJobItems) for (const p of itemPhotoIds(o)) photoToOld.set(p, [...(photoToOld.get(p) ?? []), o]);
  // Disposition can be changed by the user while the rebuild runs: look it up on the live lines too.
  const liveById = new Map(live.map((i) => [i.id, i]));
  const isSavedNow = (o: Item) => itemDisposition(o) === "saved" || itemDisposition(liveById.get(o.id) ?? o) === "saved";
  const keptPhotos = new Set(final.flatMap((i) => itemPhotoIds(i)));
  for (const st of r.staged) {
    const stIds = itemPhotoIds(st);
    const oldOnPhotos = new Map<string, Item>();
    for (const p of stIds) for (const o of photoToOld.get(p) ?? []) oldOnPhotos.set(o.id, o);
    const keptOwners = [...oldOnPhotos.values()].filter((o) => keptIds.has(o.id) && isUserEdited(o));
    const uncovered = stIds.filter((p) => !keptPhotos.has(p));
    if (!uncovered.length && keptOwners.length) {
      if (oldOnPhotos.size === 1 && keptOwners.length === 1) continue; // same line, edited values kept
      if (keptOwners.some((o) => norm(o.name) === norm(st.name))) continue;
      final.push({ ...st });
      continue;
    }
    if (uncovered.length && uncovered.length < stIds.length && oldOnPhotos.size === 1 && keptOwners.length === 1) {
      const fold = final.find((f) => f.id === keptOwners[0].id)!;
      fold.photoIds = [...itemPhotoIds(fold), ...uncovered];
      fold.photoId = fold.photoIds[0];
      uncovered.forEach((p) => keptPhotos.add(p));
      continue;
    }
    final.push({ ...st });
  }

  // 2b. Disposition (Disposed / Saved by client) is a user field: carry it over from the old lines
  //     that held each photo. If any old line on those photos was Saved, the rebuilt line is Saved.
  for (const f of final) {
    if (keptIds.has(f.id)) continue;
    const olds = new Map<string, Item>();
    for (const p of itemPhotoIds(f)) for (const o of photoToOld.get(p) ?? []) olds.set(o.id, o);
    const saved = [...olds.values()].some(isSavedNow);
    if (saved) f.disposition = "saved";
    else if (f.disposition !== undefined) delete f.disposition;
  }

  // 3. Safety net: every photo in the job is attached to some item.
  const db = await getDb();
  const allPhotos = await db.getAllFromIndex("photos", "jobId", r.jobId);
  const attached = new Set(final.flatMap((i) => itemPhotoIds(i)));
  for (const p of allPhotos) {
    if (!attached.has(p.id)) {
      final.push({ ...newStagedItem(r.jobId, p.id, r.photoRooms[p.id] ?? null, p.createdAt), name: "Unidentified" });
      attached.add(p.id);
    }
  }
  final.sort((a, b) => a.createdAt - b.createdAt);

  // One transaction: remove the job's old lines, write the new ones, clear the progress record.
  await recordDeletions(r.jobId, "items", live.filter((i) => !keptIds.has(i.id) && !final.some((f) => f.id === i.id)).map((i) => i.id));
  for (const item of final) if (!keptIds.has(item.id)) item.updatedAt = Date.now();
  const liveIds = new Set(live.map((i) => i.id));
  const tx = db.transaction(["items", "rebuilds"], "readwrite");
  try {
    const store = tx.objectStore("items");
    for (const i of live) if (!keptIds.has(i.id)) await store.delete(i.id);
    for (const i of final) if (!keptIds.has(i.id)) await store.put(i);
    await tx.objectStore("rebuilds").delete(r.jobId);
    await tx.done;
  } catch (err) {
    // Roll the whole swap back so the old list stays exactly as it was.
    try {
      tx.abort();
    } catch {}
    await tx.done.catch(() => {});
    throw err;
  }

  const finalIds = new Set(final.map((i) => i.id));
  setState((st) => ({
    items: [...st.items.filter((i) => !liveIds.has(i.id) || finalIds.has(i.id)).map((i) => final.find((f) => f.id === i.id) ?? i), ...final.filter((f) => !liveIds.has(f.id))],
    rebuilds: st.rebuilds.filter((x) => x.jobId !== r.jobId),
  }));
  await pruneBackups("reanalyze", r.jobId, r.backupId);
}

/** Restore the job's items from a re-analyze snapshot. Photos are never touched. */
export async function undoReanalyze(backupId: string) {
  const backup = getState().backups.find((b) => b.id === backupId && b.kind === "reanalyze");
  if (!backup || !backup.jobId || !backup.items) return false;
  const jobId = backup.jobId;
  const snap = backup.items;
  const db = await getDb();
  const snapPhotoIds = new Set(snap.flatMap((i) => itemPhotoIds(i)));
  const live = getState().items.filter((i) => i.jobId === jobId);
  // Keep items added after the snapshot (new photos or manual lines).
  const keep = live.filter((i) => {
    const ids = itemPhotoIds(i);
    return ids.length ? ids.some((p) => !snapPhotoIds.has(p)) : i.createdAt > backup.createdAt;
  });
  const restored = snap.map((i) => ({ ...i, updatedAt: Date.now(), photoIds: itemPhotoIds(i) }));
  // Disposition (Disposed / Saved by client) is a user field set after the snapshot too: if the live
  // line with the same id is Saved, or any live line sharing a photo is Saved, the restored line stays Saved.
  const liveById2 = new Map(live.map((i) => [i.id, i]));
  const liveSavedPhotos = new Set(live.filter((i) => itemDisposition(i) === "saved").flatMap((i) => itemPhotoIds(i)));
  for (const r2 of restored) {
    const same = liveById2.get(r2.id);
    const savedNow =
      itemDisposition(r2) === "saved" ||
      (same && itemDisposition(same) === "saved") ||
      itemPhotoIds(r2).some((p) => liveSavedPhotos.has(p));
    if (savedNow) r2.disposition = "saved";
  }

  await recordDeletions(jobId, "items", live.filter((i) => !keep.some((k) => k.id === i.id) && !restored.some((r) => r.id === i.id)).map((i) => i.id));
  const tx = db.transaction(["items", "backups", "rebuilds"], "readwrite");
  const store = tx.objectStore("items");
  const keepIds = new Set(keep.map((i) => i.id));
  for (const i of live) if (!keepIds.has(i.id)) await store.delete(i.id);
  for (const i of restored) await store.put(i);
  await tx.objectStore("backups").delete(backup.id);
  await tx.objectStore("rebuilds").delete(jobId);
  await tx.done;

  setState((st) => {
    const others = st.items.filter((i) => i.jobId !== jobId);
    return {
      items: [...others, ...restored, ...keep].sort((a, b) => a.createdAt - b.createdAt),
      backups: st.backups.filter((b) => b.id !== backup.id),
      rebuilds: st.rebuilds.filter((x) => x.jobId !== jobId),
    };
  });
  return true;
}

/* ---------------- Runner ---------------- */

const running = new Set<string>();
let retryTimer: ReturnType<typeof setTimeout> | null = null;

export function pumpRebuilds() {
  if (typeof window === "undefined") return;
  for (const r of getState().rebuilds) {
    if (running.has(r.jobId) || r.error) continue;
    if (!navigator.onLine) {
      scheduleRebuildRetry();
      return;
    }
    running.add(r.jobId);
    step(r.jobId).finally(() => {
      running.delete(r.jobId);
    });
  }
}

async function step(jobId: string) {
  let r = getState().rebuilds.find((x) => x.jobId === jobId);
  const db = await getDb();
  while (r && r.nextIndex < r.photoIds.length) {
    if (!navigator.onLine) {
      scheduleRebuildRetry(); // resumed by the online listener or this retry
      return;
    }
    const photoId = r.photoIds[r.nextIndex];
    const photo = await db.get("photos", photoId);
    let result: AnalyzeResponse | null = null;
    if (photo) {
      try {
        const candidates = stagedCandidates(r.staged, r.photoRooms[photoId] ?? null, photoId);
        result = await analyzeForRebuild(photoId, candidates);
      } catch (err) {
        if (err instanceof OfflineError || !navigator.onLine) {
          scheduleRebuildRetry();
          return;
        }
        const attempts = r.attempts + 1;
        if (attempts < MAX_ATTEMPTS) {
          r = { ...r, attempts };
          await saveRebuild(r);
          await new Promise((res) => setTimeout(res, 2000 * attempts));
          continue;
        }
        // Give up on this photo: keep it as Unidentified rather than losing it.
        result = null;
      }
    }
    const staged = applyResult(r, photoId, result, photo?.createdAt ?? Date.now());
    r = { ...r, staged, nextIndex: r.nextIndex + 1, attempts: 0 };
    await saveRebuild(r);
    r = getState().rebuilds.find((x) => x.jobId === jobId) ?? undefined; // cancelled meanwhile?
  }
  if (r && r.nextIndex >= r.photoIds.length) {
    try {
      await finishRebuild(r);
    } catch (err) {
      console.error("re-analyze swap failed", err);
      await saveRebuild({ ...r, error: "Couldn't save the new list. Your old list is unchanged." });
    }
  }
}

export function scheduleRebuildRetry() {
  if (retryTimer) return;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    pumpRebuilds();
  }, 15000);
}

/* ---------------- Clear prices in all jobs ---------------- */

export function priceClearStats() {
  const s = getState();
  const priced = s.items.filter((i) => i.usedValue != null || i.newValue != null);
  const jobIds = new Set(priced.map((i) => i.jobId).filter((id) => s.jobs.some((j) => j.id === id)));
  return { jobs: jobIds.size, items: priced.length };
}

/** Blank used/new prices on every item in every job, after saving them to a backup. Nothing else changes. */
export async function clearAllPrices() {
  const s = getState();
  const priced = s.items.filter((i) => i.usedValue != null || i.newValue != null);
  if (!priced.length) return { jobs: 0, items: 0 };
  const backup: Backup = {
    id: uid(),
    kind: "clear-prices",
    jobId: null,
    createdAt: Date.now(),
    prices: priced.map((i) => ({ itemId: i.id, usedValue: i.usedValue, newValue: i.newValue })),
  };
  const cleared = priced.map((i) => ({ ...i, updatedAt: Date.now(), usedValue: null, newValue: null }));
  const db = await getDb();
  const tx = db.transaction(["items", "backups"], "readwrite");
  await tx.objectStore("backups").put(backup);
  for (const i of cleared) await tx.objectStore("items").put(i);
  await tx.done;
  const byId = new Map(cleared.map((i) => [i.id, i]));
  setState((st) => ({
    items: st.items.map((i) => byId.get(i.id) ?? i),
    backups: [backup, ...st.backups].sort((a, b) => b.createdAt - a.createdAt),
  }));
  const stats = { jobs: new Set(priced.map((i) => i.jobId)).size, items: priced.length };
  await pruneBackups("clear-prices", null, backup.id);
  return stats;
}

/** Put back the prices saved before the last "Clear prices in all jobs". Only fills prices that are still empty. */
export async function undoClearPrices(backupId: string) {
  const backup = getState().backups.find((b) => b.id === backupId && b.kind === "clear-prices");
  if (!backup?.prices) return 0;
  const saved = new Map(backup.prices.map((p) => [p.itemId, p]));
  const restored: Item[] = [];
  for (const i of getState().items) {
    const p = saved.get(i.id);
    if (!p) continue;
    if (i.usedValue != null || i.newValue != null) continue; // re-priced since; don't overwrite
    restored.push({ ...i, updatedAt: Date.now(), usedValue: p.usedValue, newValue: p.newValue });
  }
  const db = await getDb();
  const tx = db.transaction(["items", "backups"], "readwrite");
  for (const i of restored) await tx.objectStore("items").put(i);
  await tx.objectStore("backups").delete(backup.id);
  await tx.done;
  const byId = new Map(restored.map((i) => [i.id, i]));
  setState((st) => ({ items: st.items.map((i) => byId.get(i.id) ?? i), backups: st.backups.filter((b) => b.id !== backup.id) }));
  return restored.length;
}
