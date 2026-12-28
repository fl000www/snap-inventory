import { connection } from "next/server";
import { DocuSketchError, fetchDocuSketchTour, parseDocuSketchId } from "@/lib/docusketch";

function crossSite(request: Request) {
  const site = request.headers.get("sec-fetch-site");
  return !!site && site !== "same-origin" && site !== "none";
}

async function handle(input: string | null) {
  if (!input || !input.trim()) {
    return Response.json({ error: "Paste a DocuSketch link." }, { status: 400 });
  }
  const id = parseDocuSketchId(input);
  if (!id) {
    return Response.json(
      { error: "That doesn't look like a DocuSketch link (e.g. https://app.docusketch.com/player/…)." },
      { status: 400 },
    );
  }
  try {
    const tour = await fetchDocuSketchTour(id);
    return Response.json(tour, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    if (err instanceof DocuSketchError) return Response.json({ error: err.message }, { status: err.status });
    console.error("docusketch failed", err);
    return Response.json({ error: "Couldn't load the DocuSketch tour." }, { status: 500 });
  }
}

/** GET /api/docusketch?url=<DocuSketch link or tour id> */
export async function GET(request: Request) {
  await connection();
  if (crossSite(request)) return Response.json({ error: "Cross-site requests are not allowed." }, { status: 403 });
  return handle(new URL(request.url).searchParams.get("url"));
}

/** POST /api/docusketch { url: "<DocuSketch link or tour id>" } */
export async function POST(request: Request) {
  if (crossSite(request)) return Response.json({ error: "Cross-site requests are not allowed." }, { status: 403 });
  let body: { url?: unknown };
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }
  return handle(typeof body.url === "string" ? body.url : null);
}
