import { openDB, type DBSchema, type IDBPDatabase } from "idb";
import type { Backup, Item, Job, Photo, PreStartPhoto, RebuildJob, Room, SyncState, Tombstone } from "./types";

interface InventoryDB extends DBSchema {
  sync: { key: string; value: SyncState };
  tombstones: { key: string; value: Tombstone; indexes: { jobId: string } };
  jobs: { key: string; value: Job };
  rooms: { key: string; value: Room; indexes: { jobId: string } };
  items: { key: string; value: Item; indexes: { jobId: string; photoId: string } };
  photos: { key: string; value: Photo; indexes: { jobId: string } };
  backups: { key: string; value: Backup; indexes: { jobId: string } };
  rebuilds: { key: string; value: RebuildJob };
  preStartPhotos: { key: string; value: PreStartPhoto; indexes: { jobId: string } };
}

export const DB_NAME = "room-inventory";
export const DB_VERSION = 6;

let dbPromise: Promise<IDBPDatabase<InventoryDB>> | null = null;

/*
 * Migrations are strictly additive: stores are never cleared or deleted, and no
 * field is removed. v2 copies each item's single photoId into a new photoIds
 * array (photoId stays in place). The whole upgrade runs in one versionchange
 * transaction, so if anything throws the browser rolls back to the v1 data.
 */
function open(version?: number) {
  return openDB<InventoryDB>(DB_NAME, version, {
    async upgrade(db, oldVersion, _newVersion, tx) {
      if (oldVersion < 1) {
        db.createObjectStore("jobs", { keyPath: "id" });
        const rooms = db.createObjectStore("rooms", { keyPath: "id" });
        rooms.createIndex("jobId", "jobId");
        const items = db.createObjectStore("items", { keyPath: "id" });
        items.createIndex("jobId", "jobId");
        items.createIndex("photoId", "photoId");
        const photos = db.createObjectStore("photos", { keyPath: "id" });
        photos.createIndex("jobId", "jobId");
      }
      if (oldVersion < 3) {
        // v3 adds undo snapshots and re-analysis progress. Existing stores are untouched.
        if (!db.objectStoreNames.contains("backups")) {
          const backups = db.createObjectStore("backups", { keyPath: "id" });
          backups.createIndex("jobId", "jobId");
        }
        if (!db.objectStoreNames.contains("rebuilds")) db.createObjectStore("rebuilds", { keyPath: "jobId" });
      }
      if (oldVersion < 4) {
        // v4 adds Pre-Start jobsite photos in their own store, so they never mix with inventory photos
        // (re-analysis reads every record of the "photos" store). Existing stores are untouched.
        if (!db.objectStoreNames.contains("preStartPhotos")) {
          db.createObjectStore("preStartPhotos", { keyPath: "id" }).createIndex("jobId", "jobId");
        }
      }
      if (oldVersion < 6) {
        db.createObjectStore("sync", { keyPath: "jobId" });
        db.createObjectStore("tombstones", { keyPath: "key" }).createIndex("jobId", "jobId");
      }
      if (oldVersion < 5) {
        // v5 (DocuSketch import + Pre-Start room sorting) only adds optional fields to existing
        // jobs, rooms and preStartPhotos records. No store or index changes, no records rewritten.
      }
      if (oldVersion >= 1 && oldVersion < 2) {
        let cursor = await tx.objectStore("items").openCursor();
        while (cursor) {
          const item = cursor.value;
          if (!Array.isArray(item.photoIds)) {
            await cursor.update({ ...item, photoIds: item.photoId ? [item.photoId] : [] });
          }
          cursor = await cursor.continue();
        }
      }
    },
    blocking() {
      // A newer version of the app opened in another tab: let it upgrade, then reload into it.
      dbPromise?.then((db) => db.close());
      dbPromise = null;
      if (typeof location !== "undefined") setTimeout(() => location.reload(), 300);
    },
  });
}

export function getDb() {
  if (!dbPromise) {
    dbPromise = open(DB_VERSION).catch((err) => {
      // Never lose access to existing data: if the upgrade fails, open whatever version is
      // on disk as-is. Items are normalized in memory (itemPhotoIds) so the app still works.
      console.error("IndexedDB upgrade failed, opening existing version", err);
      return open();
    });
  }
  return dbPromise;
}

/** Pre-Start photos need the v4 store; false when the upgrade could not run and an older DB was opened. */
export async function hasPreStartStore() {
  const db = await getDb();
  return db.objectStoreNames.contains("preStartPhotos");
}
