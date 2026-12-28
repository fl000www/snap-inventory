import "server-only";
import { ProviderError, type ResolvedConfig } from "./providers";

export type RoomConfidence = "high" | "medium" | "low";

export interface SortRoomInput {
  id: string;
  /** Room name as shown in the job, e.g. "2nd Floor - Bedroom" */
  name: string;
  floorLabel?: string;
  /** Small reference images of this room (data URLs), e.g. DocuSketch 360° thumbnails. */
  references: string[];
}

export interface SortRoomResult {
  roomId: string | null;
  confidence: RoomConfidence;
  reason: string;
}

const ENDPOINTS: Record<"openai" | "xai", string> = {
  openai: "https://api.openai.com/v1/chat/completions",
  xai: "https://api.x.ai/v1/chat/completions",
};

const SYSTEM_PROMPT = [
  "You sort jobsite photos into rooms. You get one photo taken on a jobsite (often before work starts),",
  "then a list of the job's rooms. Some rooms come with reference images: 360° panorama thumbnails from the",
  "property's DocuSketch tour (wide, stretched 2:1 images showing the whole room).",
  "Decide which room the photo was taken in by comparing what is visible: wall and ceiling colours and finishes,",
  "flooring, cabinets, countertops, fixtures, windows, doors, stairs, appliances, furniture and the layout.",
  "Rooms with the same name on different floors (e.g. 1st Floor - Bedroom vs 2nd Floor - Bedroom) must be told",
  "apart by those visual details and the reference images, not by the name.",
  "Close-up photos of damage or materials still belong to the room they were taken in; use whatever background is visible.",
  "Return the room id exactly as listed. If the photo clearly isn't in any listed room, or nothing is recognisable,",
  "return roomId null. confidence: high = clearly this room, medium = likely, low = a guess.",
  "reason: a short phrase (max 20 words) naming the visual cues you used.",
].join(" ");

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    roomId: { type: ["string", "null"] },
    confidence: { type: "string", enum: ["high", "medium", "low"] },
    reason: { type: "string" },
  },
  required: ["roomId", "confidence", "reason"],
};

type Part =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string; detail: "low" | "high" | "auto" } };

function norm(s: string) {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

/** Demo mode (no AI key): match the caption/file hint against room names, else leave unsorted. */
export function mockSortRoom(rooms: SortRoomInput[], hint: string): SortRoomResult {
  const h = norm(hint);
  if (h) {
    const hit = rooms.find((r) => h.includes(norm(r.name))) ?? rooms.find((r) => norm(r.name).split(" ").some((w) => w.length > 3 && h.includes(w)));
    if (hit) return { roomId: hit.id, confidence: "medium", reason: "Demo mode: matched the photo hint to the room name." };
  }
  return { roomId: null, confidence: "low", reason: "Demo mode: no AI key configured." };
}

function clean(parsed: unknown, rooms: SortRoomInput[]): SortRoomResult {
  const o = (parsed ?? {}) as Record<string, unknown>;
  let roomId = typeof o.roomId === "string" ? o.roomId.trim() : null;
  if (roomId && !rooms.some((r) => r.id === roomId)) {
    // Some models answer with the room name instead of the id.
    const byName = rooms.find((r) => norm(r.name) === norm(roomId!));
    roomId = byName ? byName.id : null;
  }
  const confidence: RoomConfidence = o.confidence === "high" || o.confidence === "medium" ? o.confidence : "low";
  const reason = typeof o.reason === "string" ? o.reason.trim().slice(0, 240) : "";
  return { roomId: roomId || null, confidence: roomId ? confidence : "low", reason };
}

export async function sortRoom(
  image: string,
  rooms: SortRoomInput[],
  cfg: ResolvedConfig,
  hint = "",
): Promise<SortRoomResult> {
  if (cfg.provider === "mock") return mockSortRoom(rooms, hint);

  const content: Part[] = [{ type: "text", text: "Jobsite photo to sort:" }, { type: "image_url", image_url: { url: image, detail: "high" } }];
  content.push({ type: "text", text: "Rooms in this job (" + rooms.length + "):" });
  for (const r of rooms) {
    content.push({
      type: "text",
      text:
        "- id: " + r.id + " | " + r.name + (r.floorLabel ? " | floor: " + r.floorLabel : "") +
        (r.references.length ? " | " + r.references.length + " reference image(s) follow" : " | no reference images"),
    });
    for (const ref of r.references) content.push({ type: "image_url", image_url: { url: ref, detail: "low" } });
  }
  if (hint.trim()) content.push({ type: "text", text: "Caption / file hint for the photo (may be empty or wrong): " + hint.trim().slice(0, 200) });
  content.push({ type: "text", text: "Which room is the jobsite photo in? Answer with JSON." });

  const base = process.env.AI_BASE_URL?.replace(/\/+$/, "");
  const endpoint = base ? base + "/chat/completions" : ENDPOINTS[cfg.provider];
  const res = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + cfg.apiKey },
    signal: AbortSignal.timeout(90_000),
    body: JSON.stringify({
      model: cfg.model,
      temperature: 0,
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content },
      ],
      response_format: { type: "json_schema", json_schema: { name: "room_sort", strict: true, schema: SCHEMA } },
    }),
  });

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    let detail = "";
    try {
      detail = JSON.parse(body)?.error?.message ?? "";
    } catch {}
    if (res.status === 401 || res.status === 403) {
      throw new ProviderError("The " + (cfg.provider === "xai" ? "xAI" : "OpenAI") + " API key was rejected.", 502);
    }
    if (res.status === 429) throw new ProviderError("AI provider rate limit reached. Try again shortly.", 503);
    throw new ProviderError("AI provider error (" + res.status + ")" + (detail ? ": " + detail.slice(0, 200) : ""), 502);
  }

  const json = await res.json();
  const msg = json?.choices?.[0]?.message;
  if (msg?.refusal) throw new ProviderError("The AI declined to sort this photo.", 422);
  const text: string = msg?.content ?? "";
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    const match = text.match(/\{[\s\S]*\}/);
    if (!match) throw new ProviderError("AI returned an unreadable response.", 502);
    parsed = JSON.parse(match[0]);
  }
  return clean(parsed, rooms);
}
