export type ItemStatus = "pending" | "analyzing" | "done" | "error";

export type AiSource = "openai" | "xai" | "mock";

export interface Job {
  uploadedBy?: string;
  id: string;
  name: string;
  address: string;
  /** yyyy-mm-dd */
  date: string;
  createdAt: number;
  updatedAt: number;
  /** Show prices in the report and exports. Missing = true (older jobs). */
  includePrices?: boolean;
  /** DocuSketch tour imported into this job (canonical player link). */
  docuSketchUrl?: string;
  docuSketchTourId?: string;
  /** Tour title as shown in DocuSketch, e.g. "HICKS, Twylene". */
  docuSketchTitle?: string;
  docuSketchImportedAt?: number;
  /** Floors of the imported tour, with floor plan Sketch images when DocuSketch has them. */
  docuSketchFloors?: DocuSketchFloorRef[];
}

export interface DocuSketchFloorRef {
  floor: number;
  label: string;
  floorPlanUrl: string | null;
}

export interface Room {
  uploadedBy?: string;
  updatedAt?: number;
  id: string;
  jobId: string;
  name: string;
  createdAt: number;
  /** DocuSketch room this room was imported from / linked to. */
  docuSketchKey?: string;
  docuSketchTourId?: string;
  /** Floor label from DocuSketch, e.g. "2nd Floor". */
  floorLabel?: string;
  /** Public DocuSketch 360° thumbnails of this room, used as references for AI room sorting. */
  referenceThumbs?: string[];
}

export interface Item {
  uploadedBy?: string;
  updatedAt?: number;
  id: string;
  jobId: string;
  roomId: string | null;
  /** Primary photo (always photoIds[0]). Kept for older data and the analysis queue. */
  photoId: string | null;
  /** Every photo of this item, in order. Missing on records saved before v2 (use itemPhotoIds). */
  photoIds?: string[];
  /** Don't try to merge this item into another one when analyzing (split / re-analyze). */
  skipMerge?: boolean;
  name: string;
  description: string;
  category: string;
  quantity: number;
  /** Estimated current/used value per unit, CAD */
  usedValue: number | null;
  /** Estimated original/new retail price per unit, CAD */
  newValue: number | null;
  status: ItemStatus;
  error?: string;
  aiSource?: AiSource;
  edited?: boolean;
  /** Set when the user saves the item editor (name, details, prices or room). Same meaning as `edited`. */
  userEdited?: boolean;
  /** 2 = analyzed with the center-focus + same-item prompt (v2 of the app). Missing = older analysis. */
  analysisVersion?: number;
  /** "saved" = kept by the client instead of thrown out. Missing = "disposed" (older items). */
  disposition?: Disposition;
  createdAt: number;
}

export type Disposition = "disposed" | "saved";

/** Read-time default: items saved before this field existed are Disposed. */
export function itemDisposition(item: Pick<Item, "disposition">): Disposition {
  return item.disposition === "saved" ? "saved" : "disposed";
}

export const DISPOSITION_LABEL: Record<Disposition, string> = {
  disposed: "Disposed",
  saved: "Saved by client",
};

export interface Photo {
  uploadedBy?: string;
  updatedAt?: number;
  id: string;
  jobId: string;
  blob: Blob;
  /** Small JPEG data URL used in lists and reports */
  thumb: string;
  createdAt: number;
}

/* ---------------- Pre-Start photos (jobsite photos before work starts; never inventory items) ---------------- */

export interface PreStartPhoto {
  uploadedBy?: string;
  updatedAt?: number;
  id: string;
  jobId: string;
  blob: Blob;
  /** Small JPEG data URL used in grids and the PDF report */
  thumb: string;
  /** When the photo was added to the app. */
  createdAt: number;
  /** When the photo was taken (EXIF date for imports, capture time for camera shots). */
  takenAt: number;
  /** Optional short caption / room note. */
  note: string;
  /** Room this photo was sorted into (a Room id of the same job). Missing/null = unsorted. */
  roomId?: string | null;
  /** Confidence of the AI room assignment. */
  aiRoomConfidence?: RoomConfidence;
  /** Short explanation from the AI (visual cues it used). */
  aiRoomReason?: string;
  /** Who assigned the room: the AI, or the user by hand (manual choices are kept by later auto-sorts). */
  roomSource?: "ai" | "manual";
}

export type RoomConfidence = "high" | "medium" | "low";

/** Pre-Start photo without its full-size blob (kept in app state). */
export type PreStartPhotoMeta = Omit<PreStartPhoto, "blob">;

export const CATEGORIES = [
  "Furniture",
  "Appliances",
  "Electronics",
  "Kitchenware",
  "Clothing & Textiles",
  "Bedding & Linens",
  "Tools & Hardware",
  "Decor & Art",
  "Lighting",
  "Books & Media",
  "Toys & Recreation",
  "Sporting Goods",
  "Storage & Containers",
  "Personal Items",
  "Building Materials",
  "Other",
] as const;

export interface AnalyzedItem {
  name: string;
  description: string;
  quantity: number;
  category: string;
  estimatedUsedValueCad: number;
  estimatedNewPriceCad: number;
}

export interface AnalyzeResponse {
  items: AnalyzedItem[];
  /** Set when the photo shows an item already in the list (id of that item). */
  sameAsId?: string | null;
  source: AiSource;
  model: string;
}

/** Every photo of an item, tolerant of records saved before photoIds existed. */
export function itemPhotoIds(item: Pick<Item, "photoId" | "photoIds">): string[] {
  if (Array.isArray(item.photoIds) && item.photoIds.length) return item.photoIds;
  return item.photoId ? [item.photoId] : [];
}

export interface MergeCandidate {
  id: string;
  name: string;
  description: string;
  /** Small JPEG data URL of the candidate's main photo, when available. */
  thumb?: string;
}

export type BackupKind = "reanalyze" | "clear-prices";

/** Snapshot kept so a bulk change can be undone. Never holds photos. */
export interface Backup {
  id: string;
  kind: BackupKind;
  /** Job rebuilt (reanalyze). Null for global actions (clear prices). */
  jobId: string | null;
  createdAt: number;
  /** Re-analyze: the job's items before the rebuild. */
  items?: Item[];
  /** Clear prices: previous price values of each item that had one. */
  prices?: { itemId: string; usedValue: number | null; newValue: number | null }[];
}

/** Progress of a job re-analysis. Staged new items stay here until the final swap. */
export interface RebuildJob {
  jobId: string;
  backupId: string;
  startedAt: number;
  /** Photos to process, capture order. */
  photoIds: string[];
  /** Room each photo was assigned to before the rebuild. */
  photoRooms: Record<string, string | null>;
  nextIndex: number;
  /** New item list built so far (in memory/persisted here, not in the live items store). */
  staged: Item[];
  attempts: number;
  error?: string;
}

/** Wire records contain metadata only; blobs stay in their dedicated stores. */
export interface SyncRecord {
  [field: string]: unknown;
  _u: number;
  _deleted?: boolean;
}
export type SyncKind = "rooms" | "items" | "photos" | "prestart";
export interface SyncManifest {
  id: string;
  rev: number;
  createdAt: number;
  updatedAt: number;
  job: SyncRecord;
  rooms: Record<string, SyncRecord>;
  items: Record<string, SyncRecord>;
  photos: Record<string, SyncRecord>;
  prestart: Record<string, SyncRecord>;
}
export interface SyncState {
  jobId: string;
  shared: true;
  lastRev: number;
  lastSyncAt?: number;
  snapshot: SyncManifest;
  error?: string;
}
export interface Tombstone {
  key: string;
  jobId: string;
  kind: SyncKind;
  id: string;
  deletedAt: number;
}
