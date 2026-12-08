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
  photoId: string | null;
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
  createdAt: number;
}

export interface Photo {
  id: string;
  jobId: string;
  blob: Blob;
  /** Small JPEG data URL used in lists and reports */
  thumb: string;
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
  source: AiSource;
  model: string;
}
