import { connection } from "next/server";
import { authorized, cleanMeta, getStorage, isPhotoId, photoKey } from "@/lib/job-photos/storage";

async function setup(req: Request, ctx: RouteContext<"/api/job-photos/[id]">) {
  await connection();
  const { id } = await ctx.params;
  if (!authorized(req)) return { error: Response.json({ error: "Wrong or missing crew upload code" }, { status: 401 }) };
  if (!isPhotoId(id)) return { error: Response.json({ error: "Invalid photo id" }, { status: 400 }) };
  const storage = getStorage();
  if (!storage) return { error: Response.json({ error: "Photo storage isn't set up on the server" }, { status: 503 }) };
  return { id, storage };
}

/** The photo itself: the annotated version when there is one, unless ?variant=original. */
export async function GET(req: Request, ctx: RouteContext<"/api/job-photos/[id]">) {
  const s = await setup(req, ctx);
  if ("error" in s) return s.error;
  const wantOriginal = new URL(req.url).searchParams.get("variant") === "original";
  const obj =
    (!wantOriginal && (await s.storage.get(photoKey(s.id, "annotated.jpg")))) || (await s.storage.get(photoKey(s.id, "original.jpg")));
  if (!obj) return Response.json({ error: "Not found" }, { status: 404 });
  return new Response(obj.body as BodyInit, {
    headers: { "Content-Type": "image/jpeg", "Cache-Control": "private, no-store" },
  });
}

/** Update the note, stage or room after upload. `annotated: false` removes the marked-up copy. */
export async function PATCH(req: Request, ctx: RouteContext<"/api/job-photos/[id]">) {
  const s = await setup(req, ctx);
  if ("error" in s) return s.error;
  const patch = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!patch) return Response.json({ error: "Invalid metadata" }, { status: 400 });
  const existing = await s.storage.get(photoKey(s.id, "meta.json"));
  if (!existing) return Response.json({ error: "Not found" }, { status: 404 });
  const prev = JSON.parse(await new Response(existing.body as BodyInit).text()) as Record<string, unknown>;
  const next = cleanMeta({ ...prev, ...patch, id: s.id });
  if (patch.annotated === false) await s.storage.del([photoKey(s.id, "annotated.jpg")]).catch(() => {});
  await s.storage.put(photoKey(s.id, "meta.json"), JSON.stringify(next), "application/json");
  return Response.json({ ok: true });
}

export async function DELETE(req: Request, ctx: RouteContext<"/api/job-photos/[id]">) {
  const s = await setup(req, ctx);
  if ("error" in s) return s.error;
  await s.storage.del([photoKey(s.id, "original.jpg"), photoKey(s.id, "annotated.jpg"), photoKey(s.id, "meta.json")]);
  return Response.json({ ok: true });
}
