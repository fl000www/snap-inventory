import { createHash, timingSafeEqual } from "node:crypto";
import { connection } from "next/server";

const MAX_BODY = 4 * 1024 * 1024;
const allowed = /^(?:health|v1\/jobs(?:\/[A-Za-z0-9_-]{1,80}(?:\/photos\/[A-Za-z0-9_-]{1,80})?)?)$/;
const error = (status: number, message: string) => Response.json({ error: message }, { status, headers: { "Cache-Control": "no-store" } });

type Context = { params: Promise<{ path: string[] }> };
async function proxy(request: Request, context: Context) {
  await connection();
  const { SNAP_SYNC_URL: base, SNAP_SYNC_TOKEN: token, SNAP_CREW_KEY: crew } = process.env;
  if (!base || !token || !crew) return error(503, "Shared jobs are not configured.");
  const site = request.headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") return error(403, "Cross-site requests are not allowed.");
  const supplied = request.headers.get("X-Snap-Crew-Key") || "";
  const digest = (value: string) => createHash("sha256").update(value).digest();
  if (!timingSafeEqual(digest(supplied), digest(crew))) return error(401, "Wrong crew key.");
  const { path } = await context.params;
  const route = path.join("/");
  if (!allowed.test(route) || path.some((part) => part.includes("/"))) return error(404, "Not found.");
  const query = new URL(request.url).searchParams;
  for (const [key, value] of query) {
    if (!((key === "since" && /^\d+$/.test(value)) || (key === "kind" && ["inventory", "prestart"].includes(value)))) return error(404, "Not found.");
  }
  if (Number(request.headers.get("content-length")) > MAX_BODY) return error(413, "Body too large.");
  let body: Uint8Array<ArrayBuffer> | undefined;
  if (request.body) {
    const reader = request.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      while (true) {
        const result = await reader.read();
        if (result.done) break;
        size += result.value.byteLength;
        if (size > MAX_BODY) { await reader.cancel(); return error(413, "Body too large."); }
        chunks.push(result.value);
      }
    } catch { return error(400, "Invalid request body."); }
    body = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.byteLength; }
  }
  const headers = new Headers({ Authorization: `Bearer ${token}` });
  for (const key of ["content-type", "X-Snap-Meta"]) {
    const value = request.headers.get(key);
    if (value) headers.set(key, value);
  }
  try {
    const upstream = await fetch(`${base.replace(/\/$/, "")}/${route}${query.size ? `?${query}` : ""}`, {
      method: request.method, headers, body, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(30_000),
    });
    return new Response(upstream.body, { status: upstream.status, headers: {
      "Content-Type": upstream.headers.get("content-type") || "application/json", "Cache-Control": "no-store",
    } });
  } catch { return error(502, "Office PC storage is unreachable."); }
}

export { proxy as GET, proxy as POST, proxy as PUT, proxy as PATCH, proxy as DELETE };
export const HEAD = () => error(405, "Method not allowed.");
export const OPTIONS = () => error(405, "Method not allowed.");
