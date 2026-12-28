export type ItemStatus = "pending" | "analyzing" | "done" | "error";

export type AiSource = "openai" | "xai" | "mock";

export interface Job {
  id: string;
  name: string;
  address: string;
  /** yyyy-mm-dd */
  date: string;
  createdAt: number;
  updatedAt: number;
  /** Show prices in the report and exports. Missing = true (older jobs). */
  includePrices?: boolean;
}

export interface Room {
  id: string;
  jobId: string;
  name: string;
  createdAt: number;
}

export interface Item {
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
  id: string;
  jobId: string;
  blob: Blob;
  /** Small JPEG data URL used in lists and reports */
  thumb: string;
  createdAt: number;
}

/* ---------------- Job Photos (site documentation, separate from inventory items) ---------------- */

export const PHOTO_STAGES = ["before", "setup", "during", "after"] as const;
export type PhotoStage = (typeof PHOTO_STAGES)[number];

export const STAGE_LABEL: Record<PhotoStage, string> = {
  before: "Before",
  setup: "Containment / Setup",
  during: "During",
  after: "After / Clearance",
};

export const STAGE_SHORT: Record<PhotoStage, string> = {
  before: "Before",
  setup: "Setup",
  during: "During",
  after: "After",
};

export type MarkupTool = "pen" | "arrow" | "circle";

/** One annotation, in coordinates normalized to the image (0–1), so it renders at any size. */
export interface MarkupShape {
  tool: MarkupTool;
  color: string;
  /** Pen: every point. Arrow / circle: [start, end]. */
  points: [number, number][];
}

export type JobPhotoVariant = "original" | "annotated";

export interface JobPhoto {
  id: string;
  jobId: string;
  roomId: string | null;
  stage: PhotoStage;
  takenAt: number;
  note: string;
  width: number;
  height: number;
  /** Small JPEG data URL. Kept on the device after upload so lists work offline. */
  thumb: string;
  watermark: boolean;
  markup?: MarkupShape[];
  /** Thumbnail without markup, so clearing the markup restores it. */
  originalThumb?: string;
  /** Bumped on every local change, so an upload only clears metaDirty if nothing changed meanwhile. */
  rev?: number;
  /** The server has confirmed the original. */
  uploaded: boolean;
  /** The server has the annotated version for the current markup. */
  annotatedUploaded?: boolean;
  uploadedAt?: number;
  /** Note, stage or room changed after upload and the server copy needs updating. */
  metaDirty?: boolean;
  /** Deleted by the user; removed locally once the server copy is gone. */
  deleted?: boolean;
  error?: string;
}

/** Compressed JPEG waiting to be uploaded. Deleted as soon as the server confirms it. */
export interface JobPhotoUpload {
  key: string;
  photoId: string;
  variant: JobPhotoVariant;
  blob: Blob;
  createdAt: number;
}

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
