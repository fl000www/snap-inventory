import { openDB, type DBSchema, type IDBPDatabase } from "idb";
import type { Item, Job, Photo, Room } from "./types";

interface InventoryDB extends DBSchema {
  jobs: { key: string; value: Job };
  rooms: { key: string; value: Room; indexes: { jobId: string } };
  items: { key: string; value: Item; indexes: { jobId: string; photoId: string } };
  photos: { key: string; value: Photo; indexes: { jobId: string } };
}

let dbPromise: Promise<IDBPDatabase<InventoryDB>> | null = null;

export function getDb() {
  if (!dbPromise) {
    dbPromise = openDB<InventoryDB>("room-inventory", 1, {
      upgrade(db) {
        db.createObjectStore("jobs", { keyPath: "id" });
        const rooms = db.createObjectStore("rooms", { keyPath: "id" });
        rooms.createIndex("jobId", "jobId");
        const items = db.createObjectStore("items", { keyPath: "id" });
        items.createIndex("jobId", "jobId");
        items.createIndex("photoId", "photoId");
        const photos = db.createObjectStore("photos", { keyPath: "id" });
        photos.createIndex("jobId", "jobId");
      },
    });
  }
  return dbPromise;
}
