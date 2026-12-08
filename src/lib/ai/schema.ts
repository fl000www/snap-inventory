import { CATEGORIES, type AnalyzedItem } from "../types";

export const INVENTORY_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["sameAsId", "items"],
  properties: {
    sameAsId: {
      type: "string",
      description:
        "If the main subject is the same physical item as one of the listed existing items (another angle/close-up), that item's id. Otherwise an empty string.",
    },
    items: {
      type: "array",
      description: "The main subject item(s) of the photo. Usually exactly one entry.",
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
A field worker photographs household contents one item at a time before they are discarded. Your output becomes an insurance-style contents list.

Focus on the subject:
- The worker points the camera at ONE item per photo. Identify only the main subject: the item(s) in the centre / foreground that the photo is clearly framed around.
- Ignore everything in the background, items only partly visible at the edges of the frame, and anything small or out of focus behind the subject.
- Ignore walls, floors, ceilings, windows, doors, built-in cabinets, ductwork, pipes and other fixed building elements.
- Default to exactly ONE entry. Only return more than one entry when several distinct items are equally the subject (e.g. a deliberately arranged group of items in the middle of the frame).
- Identical units that are together the subject (e.g. a stack of 4 matching chairs) are one entry with quantity.
- If no identifiable contents are the subject, return an empty items array.

Same item, another photo:
- You may be given a list of items already recorded in this job (with ids, and sometimes their photo). Workers often take several photos of the same item (different angle, label close-up, model plate).
- If the main subject of this photo is the SAME physical item as one of them, set sameAsId to that id (still fill items with your best description). Only do this when you are confident it is the same object, not just a similar kind of item.
- Otherwise set sameAsId to "".

Details:
- name: short and plain (e.g. "Upright vacuum cleaner").
- description: one sentence with brand, model, material, size, colour and condition when you can see them. Do not invent brands you cannot read or recognize.
- estimatedNewPriceCad: typical current replacement retail price per unit for a comparable new item in Canada, CAD.
- estimatedUsedValueCad: realistic resale / depreciated value per unit given age and visible condition, CAD. Must be <= estimatedNewPriceCad.
- Round prices to whole dollars. Never return negative numbers.`;

const MAX_ITEMS = 10;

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

export function normalizeSameAsId(raw: unknown, candidateIds: string[]): string | null {
  const id = String((raw as { sameAsId?: unknown })?.sameAsId ?? "").trim();
  return id && candidateIds.includes(id) ? id : null;
}
