import { openDB, type DBSchema, type IDBPDatabase } from "idb";
import type { Backup, Item, Job, Photo, RebuildJob, Room } from "./types";

interface InventoryDB extends DBSchema {
  jobs: { key: string; value: Job };
  rooms: { key: string; value: Room; indexes: { jobId: string } };
  items: { key: string; value: Item; indexes: { jobId: string; photoId: string } };
  photos: { key: string; value: Photo; indexes: { jobId: string } };
  backups: { key: string; value: Backup; indexes: { jobId: string } };
  rebuilds: { key: string; value: RebuildJob };
}

export const DB_NAME = "room-inventory";
export const DB_VERSION = 3;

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
