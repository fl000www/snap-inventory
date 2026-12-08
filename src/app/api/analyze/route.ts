import { connection } from "next/server";
import { analyzeImage, ProviderError, resolveConfig, serverConfig } from "@/lib/ai/providers";
import type { MergeCandidate } from "@/lib/types";

const MAX_IMAGE_CHARS = 6_000_000;
const MAX_CANDIDATES = 8;
const MAX_THUMB_CHARS = 200_000;

function parseCandidates(raw: unknown): MergeCandidate[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, MAX_CANDIDATES).flatMap((c) => {
    const o = (c ?? {}) as Record<string, unknown>;
    const id = typeof o.id === "string" ? o.id.slice(0, 64) : "";
    if (!id) return [];
    const thumb =
      typeof o.thumb === "string" && o.thumb.length <= MAX_THUMB_CHARS && /^data:image\/(jpeg|png|webp);base64,/.test(o.thumb)
        ? o.thumb
        : undefined;
    return [{ id, name: String(o.name ?? "").slice(0, 120), description: String(o.description ?? "").slice(0, 300), thumb }];
  });
}

export async function GET() {
  await connection();
  const cfg = serverConfig();
  return Response.json({
    serverConfigured: Boolean(cfg && cfg.provider !== "mock"),
    provider: cfg?.provider ?? null,
    model: cfg?.model ?? null,
  });
}

export async function POST(request: Request) {
  const site = request.headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") {
    return Response.json({ error: "Cross-site requests are not allowed." }, { status: 403 });
  }

  let body: { image?: unknown; candidates?: unknown; clientKey?: { provider?: string; apiKey?: string; model?: string } };
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const image = body.image;
  if (typeof image !== "string" || !/^data:image\/(jpeg|png|webp|gif);base64,/.test(image)) {
    return Response.json({ error: "Expected a base64 image data URL." }, { status: 400 });
  }
  if (image.length > MAX_IMAGE_CHARS) {
    return Response.json({ error: "Image is too large." }, { status: 413 });
  }

  const cfg = resolveConfig(body.clientKey);
  try {
    const { items, sameAsId } = await analyzeImage(image, cfg, parseCandidates(body.candidates));
    return Response.json({ items, sameAsId, source: cfg.provider, model: cfg.model });
  } catch (err) {
    if (err instanceof ProviderError) return Response.json({ error: err.message }, { status: err.status });
    if ((err as Error)?.name === "TimeoutError") {
      return Response.json({ error: "The AI took too long to respond." }, { status: 504 });
    }
    console.error("analyze failed", err);
    return Response.json({ error: "Analysis failed." }, { status: 500 });
  }
}
