import { ProviderError, resolveConfig } from "@/lib/ai/providers";
import { sortRoom, type SortRoomInput } from "@/lib/ai/room-sort";

export const maxDuration = 60;

const MAX_IMAGE_CHARS = 3_000_000;
const MAX_ROOMS = 40;
const MAX_REFS_PER_ROOM = 2;
const MAX_REFS_TOTAL = 30;
const MAX_REF_BYTES = 1_500_000;
/** Reference thumbnails are resized to this width before being sent to the vision model. */
const REF_WIDTH = 512;

/** Only DocuSketch's public image CDNs may be fetched by the server (no SSRF). */
function allowedRefUrl(url: unknown): string | null {
  if (typeof url !== "string" || url.length > 1000) return null;
  try {
    const u = new URL(url);
    if (u.protocol !== "https:") return null;
    if (!/(^|\.)(docusketch\.com|emplanner\.team)$/.test(u.hostname)) return null;
    return u.toString();
  } catch {
    return null;
  }
}

const refCache = new Map<string, Promise<string | null>>();

async function loadReference(url: string): Promise<string | null> {
  let p = refCache.get(url);
  if (!p) {
    p = (async () => {
      try {
        const res = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(10_000) });
        if (!res.ok) return null;
        const buf = Buffer.from(await res.arrayBuffer());
        if (!buf.length || buf.length > MAX_REF_BYTES) return null;
        try {
          const sharp = (await import("sharp")).default;
          const out = await sharp(buf).resize({ width: REF_WIDTH, withoutEnlargement: true }).jpeg({ quality: 62 }).toBuffer();
          return "data:image/jpeg;base64," + out.toString("base64");
        } catch {
          const type = res.headers.get("content-type")?.split(";")[0] || "image/jpeg";
          if (!/^image\/(jpeg|png|webp)$/.test(type)) return null;
          return "data:" + type + ";base64," + buf.toString("base64");
        }
      } catch {
        return null;
      }
    })();
    refCache.set(url, p);
    // Don't cache failures forever.
    p.then((v) => {
      if (!v) refCache.delete(url);
    });
    if (refCache.size > 300) refCache.delete(refCache.keys().next().value as string);
  }
  return p;
}

interface RawRoom {
  id?: unknown;
  name?: unknown;
  floorLabel?: unknown;
  referenceThumbs?: unknown;
}

export async function POST(request: Request) {
  const site = request.headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") {
    return Response.json({ error: "Cross-site requests are not allowed." }, { status: 403 });
  }

  let body: {
    image?: unknown;
    rooms?: unknown;
    hint?: unknown;
    clientKey?: { provider?: string; apiKey?: string; model?: string };
  };
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const image = body.image;
  if (typeof image !== "string" || !/^data:image\/(jpeg|png|webp);base64,/.test(image)) {
    return Response.json({ error: "Expected a base64 image data URL." }, { status: 400 });
  }
  if (image.length > MAX_IMAGE_CHARS) return Response.json({ error: "Image is too large." }, { status: 413 });

  const rawRooms = Array.isArray(body.rooms) ? (body.rooms as RawRoom[]).slice(0, MAX_ROOMS) : [];
  const parsed = rawRooms.flatMap((r) => {
    const id = typeof r?.id === "string" ? r.id.slice(0, 64) : "";
    const name = typeof r?.name === "string" ? r.name.trim().slice(0, 120) : "";
    if (!id || !name) return [];
    const refs = Array.isArray(r.referenceThumbs)
      ? r.referenceThumbs.map(allowedRefUrl).filter((u): u is string => !!u).slice(0, MAX_REFS_PER_ROOM)
      : [];
    return [{ id, name, floorLabel: typeof r.floorLabel === "string" ? r.floorLabel.slice(0, 40) : undefined, refs }];
  });
  if (!parsed.length) return Response.json({ error: "This job has no rooms to sort into." }, { status: 400 });

  // Fetch + shrink reference images (shared budget across rooms).
  let budget = MAX_REFS_TOTAL;
  const wanted = parsed.map((r) => {
    const take = r.refs.slice(0, Math.max(0, budget));
    budget -= take.length;
    return take;
  });
  const loaded = await Promise.all(wanted.map((urls) => Promise.all(urls.map(loadReference))));
  const rooms: SortRoomInput[] = parsed.map((r, i) => ({
    id: r.id,
    name: r.name,
    floorLabel: r.floorLabel,
    references: loaded[i].filter((d): d is string => !!d),
  }));

  const cfg = resolveConfig(body.clientKey);
  try {
    const result = await sortRoom(image, rooms, cfg, typeof body.hint === "string" ? body.hint : "");
    return Response.json({
      ...result,
      source: cfg.provider,
      model: cfg.model,
      referencesUsed: rooms.reduce((n, r) => n + r.references.length, 0),
    });
  } catch (err) {
    if (err instanceof ProviderError) return Response.json({ error: err.message }, { status: err.status });
    if ((err as Error)?.name === "TimeoutError") return Response.json({ error: "The AI took too long to respond." }, { status: 504 });
    console.error("sort-room failed", err);
    return Response.json({ error: "Room sorting failed." }, { status: 500 });
  }
}
