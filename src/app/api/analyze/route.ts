import { connection } from "next/server";
import { analyzeImage, ProviderError, resolveConfig, serverConfig } from "@/lib/ai/providers";

const MAX_IMAGE_CHARS = 6_000_000;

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

  let body: { image?: unknown; clientKey?: { provider?: string; apiKey?: string; model?: string } };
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
    const items = await analyzeImage(image, cfg);
    return Response.json({ items, source: cfg.provider, model: cfg.model });
  } catch (err) {
    if (err instanceof ProviderError) return Response.json({ error: err.message }, { status: err.status });
    if ((err as Error)?.name === "TimeoutError") {
      return Response.json({ error: "The AI took too long to respond." }, { status: 504 });
    }
    console.error("analyze failed", err);
    return Response.json({ error: "Analysis failed." }, { status: 500 });
  }
}
