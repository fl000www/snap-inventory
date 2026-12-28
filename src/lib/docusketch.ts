/**
 * DocuSketch public tour data: link parsing, fetching and room grouping.
 * Shared by the server route (/api/docusketch) — no secrets, no login.
 */

export const DOCUSKETCH_ID_RE = /^[A-Za-z0-9]{6,16}$/;

/** Hosts a DocuSketch link may point at. Anything else is rejected (no SSRF). */
const LINK_HOSTS = new Set(["app.docusketch.com", "docusketch.com", "www.docusketch.com"]);

/** Public player data API (the player at app.docusketch.com loads tours from here). */
export const DOCUSKETCH_API = "https://app.v2docusketch.com/tour/rest/v1/tour";

/**
 * Extract the tour id from a DocuSketch link or a bare id:
 *   https://app.docusketch.com/player/RdBfDDKR
 *   https://app.docusketch.com/portal/tour/RdBfDDKR
 *   RdBfDDKR
 * Returns null when the input isn't a DocuSketch link or the id isn't strictly alphanumeric.
 */
export function parseDocuSketchId(input: string): string | null {
  const raw = (input ?? "").trim();
  if (!raw || raw.length > 500) return null;
  if (DOCUSKETCH_ID_RE.test(raw)) return raw;
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(raw) ? raw : "https://" + raw);
  } catch {
    return null;
  }
  if (!LINK_HOSTS.has(url.hostname.toLowerCase())) return null;
  const parts = url.pathname.split("/").filter(Boolean);
  let id: string | undefined;
  if (parts[0] === "player" && parts.length >= 2) id = parts[1];
  else if (parts[0] === "portal" && parts[1] === "tour" && parts.length >= 3) id = parts[2];
  else if (parts[0] === "tour" && parts.length >= 2) id = parts[1];
  if (!id) return null;
  try {
    id = decodeURIComponent(id);
  } catch {
    return null;
  }
  return DOCUSKETCH_ID_RE.test(id) ? id : null;
}

export function docuSketchPlayerUrl(id: string) {
  return "https://app.docusketch.com/player/" + id;
}

/* ---------------- Raw API shapes (only the fields we read) ---------------- */

interface RawPano {
  id?: string;
  index?: number;
  name?: string;
  plan?: number;
  thumbnail?: string;
  originalImage?: string;
  limitedAccess?: boolean;
}

interface RawMap {
  id?: number | string;
  url?: string;
  svgUrl?: string;
}

interface RawPlayerData {
  type?: string;
  details?: {
    mainTour?: {
      name?: string;
      publicId?: string;
      maps?: Record<string, RawMap>;
      panos?: RawPano[];
    };
  };
}

/* ---------------- Output shapes ---------------- */

export interface DocuSketchShot {
  /** DocuSketch pano id */
  id: string;
  /** Name as labelled in DocuSketch, e.g. "Living Room #2" */
  name: string;
  /** Public equirectangular thumbnail (about 720x360, ~35 KB) */
  thumbnail: string | null;
}

export interface DocuSketchRoom {
  /** Stable key within the tour: "<floor>:<base name lower-case>" */
  key: string;
  /** Clean room name without the "#2" multi-shot suffix, e.g. "Living Room" */
  name: string;
  floor: number;
  floorLabel: string;
  /** Name to use in the job: "<floor label> - <name>" when the tour has several floors, else <name>. */
  displayName: string;
  /** Every 360° stop in this room (the room itself plus "Room #2", "Room #3", ...). */
  shots: DocuSketchShot[];
  /** Reference thumbnails for visual matching (subset of shots, in order). */
  referenceThumbs: string[];
}

export interface DocuSketchFloor {
  floor: number;
  label: string;
  /** Floor plan Sketch image (PNG), when DocuSketch provides one. */
  floorPlanUrl: string | null;
  floorPlanSvgUrl: string | null;
  roomCount: number;
}

export interface DocuSketchTour {
  tourId: string;
  url: string;
  title: string;
  floors: DocuSketchFloor[];
  rooms: DocuSketchRoom[];
  /** Number of 360° stops before grouping. */
  shotCount: number;
}

export function floorLabel(plan: number): string {
  if (plan === -100) return "Outside";
  if (plan === -1) return "Basement";
  if (plan < -1) return "Basement " + Math.abs(plan);
  if (plan === 0) return "Ground Floor";
  const mod100 = plan % 100;
  const mod10 = plan % 10;
  const suffix = mod100 >= 11 && mod100 <= 13 ? "th" : mod10 === 1 ? "st" : mod10 === 2 ? "nd" : mod10 === 3 ? "rd" : "th";
  return plan + suffix + " Floor";
}

const floorRank = (plan: number) => (plan === -100 ? 1000 : plan);

/** "Living Room #2" -> "Living Room"; trims and collapses whitespace. */
export function baseRoomName(name: string): string {
  return name
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\s*#\s*\d+$/, "")
    .trim();
}

function publicImage(url: unknown): string | null {
  if (typeof url !== "string" || !url) return null;
  try {
    const u = new URL(url);
    if (u.protocol !== "https:") return null;
    if (!/(^|\.)(docusketch\.com|emplanner\.team)$/.test(u.hostname)) return null;
    return u.toString();
  } catch {
    return null;
  }
}

const MAX_REFS_PER_ROOM = 3;

/** Turn the raw playerData JSON into floors and grouped rooms. */
export function normalizeTour(id: string, raw: RawPlayerData): DocuSketchTour | null {
  const tour = raw?.details?.mainTour;
  if (!tour) return null;
  const panos = Array.isArray(tour.panos) ? [...tour.panos] : [];
  panos.sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
  const maps = tour.maps ?? {};

  const floorIds = new Set<number>();
  for (const k of Object.keys(maps)) if (Number.isFinite(Number(k))) floorIds.add(Number(k));
  for (const p of panos) if (typeof p.plan === "number") floorIds.add(p.plan);
  const multiFloor = [...floorIds].filter((f) => panos.some((p) => (p.plan ?? 1) === f)).length > 1;

  const groups = new Map<string, DocuSketchRoom>();
  let shotCount = 0;
  for (const p of panos) {
    if (p.limitedAccess) continue;
    const label = typeof p.name === "string" ? p.name.replace(/\s+/g, " ").trim() : "";
    const base = baseRoomName(label) || "Unnamed room";
    const floor = typeof p.plan === "number" ? p.plan : 1;
    const key = floor + ":" + base.toLowerCase();
    shotCount++;
    let room = groups.get(key);
    if (!room) {
      const fl = floorLabel(floor);
      room = {
        key,
        name: base,
        floor,
        floorLabel: fl,
        displayName: multiFloor ? fl + " - " + base : base,
        shots: [],
        referenceThumbs: [],
      };
      groups.set(key, room);
    }
    const thumb = publicImage(p.thumbnail);
    room.shots.push({ id: String(p.id ?? ""), name: label || base, thumbnail: thumb });
    if (thumb && room.referenceThumbs.length < MAX_REFS_PER_ROOM) room.referenceThumbs.push(thumb);
  }

  const rooms = [...groups.values()].sort((a, b) => floorRank(a.floor) - floorRank(b.floor));
  const floors: DocuSketchFloor[] = [...floorIds]
    .sort((a, b) => floorRank(a) - floorRank(b))
    .map((f) => {
      const m = maps[String(f)];
      return {
        floor: f,
        label: floorLabel(f),
        floorPlanUrl: publicImage(m?.url),
        floorPlanSvgUrl: publicImage(m?.svgUrl),
        roomCount: rooms.filter((r) => r.floor === f).length,
      };
    })
    .filter((f) => f.roomCount > 0 || f.floorPlanUrl);

  return {
    tourId: id,
    url: docuSketchPlayerUrl(id),
    title: typeof tour.name === "string" ? tour.name.trim() : "",
    floors,
    rooms,
    shotCount,
  };
}

export class DocuSketchError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

/** Fetch and normalize a public tour. Throws DocuSketchError with an HTTP status for the client. */
export async function fetchDocuSketchTour(id: string): Promise<DocuSketchTour> {
  if (!DOCUSKETCH_ID_RE.test(id)) throw new DocuSketchError("Invalid DocuSketch tour id.", 400);
  let res: Response;
  try {
    res = await fetch(DOCUSKETCH_API + "/" + encodeURIComponent(id) + "/playerData", {
      headers: { Accept: "application/json" },
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });
  } catch (err) {
    if ((err as Error)?.name === "TimeoutError") throw new DocuSketchError("DocuSketch took too long to respond.", 504);
    throw new DocuSketchError("Couldn't reach DocuSketch.", 502);
  }
  if (res.status === 404 || res.status === 400) throw new DocuSketchError("DocuSketch tour not found. Check the link.", 404);
  if (res.status === 401 || res.status === 403) throw new DocuSketchError("This DocuSketch tour isn't shared publicly.", 403);
  if (!res.ok) throw new DocuSketchError("DocuSketch returned an error (" + res.status + ").", 502);
  let json: RawPlayerData;
  try {
    json = (await res.json()) as RawPlayerData;
  } catch {
    throw new DocuSketchError("DocuSketch returned an unreadable response.", 502);
  }
  const tour = normalizeTour(id, json);
  if (!tour) throw new DocuSketchError("DocuSketch tour not found or not shared publicly.", 404);
  if (!tour.rooms.length) throw new DocuSketchError("This DocuSketch tour has no rooms.", 422);
  return tour;
}
