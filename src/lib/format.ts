import type { Item } from "./types";

const cad = new Intl.NumberFormat("en-CA", { style: "currency", currency: "CAD", maximumFractionDigits: 0 });
const cadCents = new Intl.NumberFormat("en-CA", { style: "currency", currency: "CAD" });

export function money(value: number | null | undefined, cents = false) {
  if (value == null || Number.isNaN(value)) return "—";
  return (cents ? cadCents : cad).format(value);
}

export function lineUsed(item: Item) {
  return (item.usedValue ?? 0) * (item.quantity || 0);
}

export function lineNew(item: Item) {
  return (item.newValue ?? 0) * (item.quantity || 0);
}

export function totals(items: Item[]) {
  let used = 0;
  let original = 0;
  let count = 0;
  for (const item of items) {
    if (item.status !== "done") continue;
    used += lineUsed(item);
    original += lineNew(item);
    count += item.quantity || 0;
  }
  return { used, original, count, lines: items.length };
}

export function todayIso() {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function prettyDate(iso: string) {
  if (!iso) return "";
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString("en-CA", { month: "short", day: "numeric", year: "numeric" });
}

export function slug(s: string) {
  return (
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 60) || "job"
  );
}
