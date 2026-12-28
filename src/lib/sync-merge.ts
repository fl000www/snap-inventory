import type { SyncRecord } from "./types";

/** Stable metadata representation shared by local records and server records. */
export function wire(value: object): SyncRecord {
  const source = value as Record<string, unknown>;
  const result: SyncRecord = { _u: Number(source.updatedAt ?? source._u ?? source.createdAt ?? 0) };
  for (const [key, entry] of Object.entries(source)) {
    if (!["blob", "id", "jobId", "updatedAt", "_u", "kind", "size"].includes(key) && entry !== undefined) result[key] = entry;
  }
  return result;
}
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${JSON.stringify(k)}:${stable(v)}`).join(",")}}`;
  return JSON.stringify(value) ?? "null";
}
export function same(a: SyncRecord | undefined, b: SyncRecord | undefined) {
  const normalize = (r: SyncRecord | undefined) => {
    if (!r || r._deleted) return r?._deleted ? { _deleted: true, _u: r._u } : null;
    const out = wire(r);
    for (const key of Object.keys(out)) if (out[key] === null) delete out[key];
    delete out.thumb; // Derived thumbnails need not match across devices.
    return out;
  };
  return stable(normalize(a)) === stable(normalize(b));
}
/** Resolve changed records using their original clocks, including offline deletions. */
export const chooseLocal = (local: SyncRecord | undefined, base: SyncRecord | undefined, other: SyncRecord | undefined) => {
  if (!local || same(local, base)) return false;
  return !other || (!other._deleted && same(other, base)) || local._u > other._u || (local._u === other._u && !other._deleted);
};

export const withClears = (value: SyncRecord, other?: SyncRecord) => {
  if (value._deleted || !other || other._deleted) return value;
  const result = { ...value };
  for (const key of Object.keys(wire(other))) if (!(key in result) && key !== "thumb" && key !== "uploadedBy") result[key] = null;
  return result;
};
