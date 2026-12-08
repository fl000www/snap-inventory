import { CATEGORIES, type AnalyzedItem } from "../types";

export const INVENTORY_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["items"],
  properties: {
    items: {
      type: "array",
      description: "One entry per distinct item (or group of identical items) visible in the photo.",
      items: {
        type: "object",
        additionalProperties: false,
        required: [
          "name",
          "description",
          "quantity",
          "category",
          "estimatedUsedValueCad",
          "estimatedNewPriceCad",
        ],
        properties: {
          name: { type: "string", description: "Short item name, e.g. 'Microwave oven'." },
          description: {
            type: "string",
            description: "One sentence: brand, model, material, size, colour and condition when visible.",
          },
          quantity: { type: "integer", description: "How many identical units are visible (>= 1)." },
          category: { type: "string", enum: [...CATEGORIES] },
          estimatedUsedValueCad: {
            type: "number",
            description: "Estimated current fair market (used/resale) value per unit in Canadian dollars.",
          },
          estimatedNewPriceCad: {
            type: "number",
            description: "Estimated original / new replacement retail price per unit in Canadian dollars.",
          },
        },
      },
    },
  },
} as const;

export const SYSTEM_PROMPT = `You are a contents inventory assistant for a Canadian asbestos abatement / restoration company.
A field worker photographs household contents before they are discarded. Your output becomes an insurance-style contents list.

Rules:
- List every distinct, identifiable household item or group of identical items in the photo. Return one entry per item type; use quantity for identical units (e.g. 4 matching dining chairs = one entry, quantity 4).
- Ignore fixed building elements (walls, floors, ceilings, windows, built-in cabinets, ductwork, pipes) unless they are clearly loose contents.
- Skip tiny clutter that has no meaningful value unless it is the main subject of the photo.
- name: short and plain (e.g. "Upright vacuum cleaner").
- description: one sentence with brand, model, material, size, colour and condition when you can see them. Do not invent brands you cannot read or recognize.
- estimatedNewPriceCad: typical current replacement retail price per unit for a comparable new item in Canada, CAD.
- estimatedUsedValueCad: realistic resale / depreciated value per unit given age and visible condition, CAD. Must be <= estimatedNewPriceCad.
- Round prices to whole dollars. Never return negative numbers.
- If the photo shows no identifiable contents, return an empty items array.`;

const MAX_ITEMS = 25;

export function normalizeItems(raw: unknown): AnalyzedItem[] {
  const list = (raw as { items?: unknown[] })?.items;
  if (!Array.isArray(list)) return [];
  return list.slice(0, MAX_ITEMS).map((r) => {
    const o = (r ?? {}) as Record<string, unknown>;
    const num = (v: unknown) => {
      const n = typeof v === "number" ? v : parseFloat(String(v ?? "").replace(/[^0-9.]/g, ""));
      return Number.isFinite(n) && n >= 0 ? Math.round(n) : 0;
    };
    const newPrice = num(o.estimatedNewPriceCad);
    let used = num(o.estimatedUsedValueCad);
    if (newPrice && used > newPrice) used = newPrice;
    const category = String(o.category ?? "Other");
    return {
      name: String(o.name ?? "").trim().slice(0, 120) || "Unidentified item",
      description: String(o.description ?? "").trim().slice(0, 500),
      quantity: Math.max(1, Math.min(999, Math.round(Number(o.quantity) || 1))),
      category: (CATEGORIES as readonly string[]).includes(category) ? category : "Other",
      estimatedUsedValueCad: used,
      estimatedNewPriceCad: newPrice,
    };
  });
}
