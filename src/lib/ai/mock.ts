import type { AnalyzedItem } from "../types";

/*
 * Demo responses used when no API key is configured anywhere, so the full
 * capture → analyze → edit → export flow can be tried without credentials.
 * The pick is deterministic per photo so retries give the same result.
 */
const CATALOG: AnalyzedItem[][] = [
  [
    { name: "Microwave oven", description: "Panasonic countertop microwave, stainless steel, ~1.2 cu ft, light wear.", quantity: 1, category: "Appliances", estimatedUsedValueCad: 45, estimatedNewPriceCad: 189 },
    { name: "Toaster", description: "2-slice black plastic toaster, crumbs and minor scuffs.", quantity: 1, category: "Appliances", estimatedUsedValueCad: 10, estimatedNewPriceCad: 39 },
  ],
  [
    { name: "Three-seat sofa", description: "Grey fabric sofa with wooden legs, moderate fading on cushions.", quantity: 1, category: "Furniture", estimatedUsedValueCad: 220, estimatedNewPriceCad: 1099 },
    { name: "Throw pillows", description: "Assorted fabric throw pillows, good condition.", quantity: 3, category: "Bedding & Linens", estimatedUsedValueCad: 5, estimatedNewPriceCad: 25 },
  ],
  [
    { name: "Flat-screen TV", description: "Samsung 55\" LED smart TV, black bezel, screen intact.", quantity: 1, category: "Electronics", estimatedUsedValueCad: 250, estimatedNewPriceCad: 749 },
    { name: "TV stand", description: "Laminate media console, espresso finish, scratched top.", quantity: 1, category: "Furniture", estimatedUsedValueCad: 40, estimatedNewPriceCad: 249 },
    { name: "Blu-ray player", description: "Sony compact Blu-ray player, black.", quantity: 1, category: "Electronics", estimatedUsedValueCad: 30, estimatedNewPriceCad: 129 },
  ],
  [
    { name: "Dining chairs", description: "Solid oak spindle-back dining chairs, worn finish on seats.", quantity: 4, category: "Furniture", estimatedUsedValueCad: 35, estimatedNewPriceCad: 179 },
  ],
  [
    { name: "Cordless drill", description: "DeWalt 20V MAX drill/driver with battery, yellow/black, used.", quantity: 1, category: "Tools & Hardware", estimatedUsedValueCad: 70, estimatedNewPriceCad: 199 },
    { name: "Tool box", description: "Red steel cantilever tool box with assorted hand tools.", quantity: 1, category: "Tools & Hardware", estimatedUsedValueCad: 40, estimatedNewPriceCad: 120 },
  ],
  [
    { name: "Chest freezer", description: "Frigidaire 7 cu ft white chest freezer, surface rust at base.", quantity: 1, category: "Appliances", estimatedUsedValueCad: 120, estimatedNewPriceCad: 449 },
  ],
  [
    { name: "Bookshelf", description: "IKEA Billy-style white 5-shelf bookcase, particleboard.", quantity: 1, category: "Furniture", estimatedUsedValueCad: 30, estimatedNewPriceCad: 99 },
    { name: "Hardcover books", description: "Assorted hardcover fiction and reference books.", quantity: 40, category: "Books & Media", estimatedUsedValueCad: 2, estimatedNewPriceCad: 25 },
  ],
  [
    { name: "Plastic storage bins", description: "Sterilite clear 66 qt latching storage totes with lids.", quantity: 6, category: "Storage & Containers", estimatedUsedValueCad: 5, estimatedNewPriceCad: 18 },
  ],
  [
    { name: "Queen bed frame", description: "Black metal platform bed frame, queen size, minor scratches.", quantity: 1, category: "Furniture", estimatedUsedValueCad: 60, estimatedNewPriceCad: 299 },
    { name: "Queen mattress", description: "Pillow-top queen mattress, staining visible.", quantity: 1, category: "Bedding & Linens", estimatedUsedValueCad: 0, estimatedNewPriceCad: 899 },
    { name: "Nightstand", description: "Two-drawer wooden nightstand, walnut veneer.", quantity: 2, category: "Furniture", estimatedUsedValueCad: 25, estimatedNewPriceCad: 149 },
  ],
  [
    { name: "Cookware set", description: "T-fal non-stick pots and pans, coating worn.", quantity: 1, category: "Kitchenware", estimatedUsedValueCad: 20, estimatedNewPriceCad: 149 },
    { name: "Dinner plates", description: "White ceramic dinner plates, Corelle-style.", quantity: 8, category: "Kitchenware", estimatedUsedValueCad: 2, estimatedNewPriceCad: 12 },
  ],
];

function hash(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i += 97) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** Test hook: demo mode can simulate "same item" answers via ?mockSameAs=1 (first listed candidate). */
export function mockSameAs(candidates: { id: string }[]): string | null {
  if (typeof process === "undefined" || process.env.MOCK_SAME_AS !== "1" || !candidates.length) return null;
  return candidates[0].id;
}

export async function mockAnalyze(dataUrl: string): Promise<AnalyzedItem[]> {
  await new Promise((r) => setTimeout(r, 900 + Math.random() * 1200));
  // Mirrors the real prompt's "main subject only" behaviour: one line per photo.
  return CATALOG[hash(dataUrl) % CATALOG.length].slice(0, 1).map((i) => ({ ...i }));
}
