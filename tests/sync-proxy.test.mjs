import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { randomBytes } from "node:crypto";
import vm from "node:vm";
import ts from "typescript";

// Load the actual route with a stub for Next's request context; fetch stays in-process.
const source = readFileSync(new URL("../src/app/api/sync/[...path]/route.ts", import.meta.url), "utf8");
const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const realRequire = createRequire(import.meta.url);
function setup(overrides = {}) {
  const env = { SNAP_SYNC_URL: "https://office.example", SNAP_SYNC_TOKEN: randomBytes(32).toString("hex"), SNAP_CREW_KEY: randomBytes(16).toString("hex"), ...overrides };
  const calls = [];
  const exports = {};
  let response = () => new Response(JSON.stringify({ ok: true }), { headers: { "Content-Type": "application/json" } });
  vm.runInNewContext(code, { exports, process: { env }, require: (name) => name === "next/server" ? { connection: async () => {} } : realRequire(name),
    Response, Headers, URL, Uint8Array, AbortSignal,
    fetch: async (...args) => { calls.push(args); return response(); },
  });
  return { route: exports, env, calls, upstream: (fn) => { response = fn; },
    request: (path = "v1/jobs", init = {}) => new Request(`https://snap.example/api/sync/${path}`, { ...init, headers: { "X-Snap-Crew-Key": env.SNAP_CREW_KEY, ...init.headers } }),
    context: (path = "v1/jobs") => ({ params: Promise.resolve({ path: path.split("/") }) }),
  };
}

test("configuration, crew auth, and cross-site checks run before upstream access", async () => {
  const s = setup();
  for (const key of ["", "wrong"]) {
    const response = await s.route.GET(s.request("v1/jobs", { headers: { "X-Snap-Crew-Key": key } }), s.context());
    assert.equal(response.status, 401);
    assert.equal(response.headers.get("cache-control"), "no-store");
  }
  for (const site of ["cross-site", "same-site"]) {
    assert.equal((await s.route.GET(s.request("v1/jobs", { headers: { "sec-fetch-site": site } }), s.context())).status, 403);
  }
  assert.equal(s.calls.length, 0);
  for (const variable of ["SNAP_SYNC_URL", "SNAP_SYNC_TOKEN", "SNAP_CREW_KEY"]) {
    const missing = setup({ [variable]: "" });
    assert.equal((await missing.route.GET(missing.request(), missing.context())).status, 503);
  }
});
test("only the exact allowed paths and query fields pass", async () => {
  const s = setup();
  for (const path of ["v1/jobs/../secret", "v1/jobs/a\\b", "v1/jobs/a/photos/b/extra", "v1/other", "health/extra", "v1/jobs/" + "x".repeat(81)]) {
    assert.equal((await s.route.GET(s.request(), s.context(path))).status, 404);
  }
  assert.equal((await s.route.GET(s.request(), { params: Promise.resolve({ path: ["v1", "jobs", "a/photos/b"] }) })).status, 404);
  for (const query of ["kind=other", "since=-1", "redirect=https://other.example"]) {
    assert.equal((await s.route.GET(s.request("v1/jobs?" + query), s.context())).status, 404);
  }
  assert.equal(s.calls.length, 0);
  assert.equal((await s.route.HEAD()).status, 405);
  assert.equal((await s.route.OPTIONS()).status, 405);
});
test("photo body and permitted headers are forwarded unchanged; secrets stay upstream", async () => {
  const s = setup();
  const bytes = Uint8Array.from([255, 216, 255, 1, 2, 3]);
  s.upstream(() => new Response(bytes, { status: 201, headers: { "Content-Type": "image/jpeg", "Authorization": "must-not-forward" } }));
  const response = await s.route.PUT(s.request("v1/jobs/j/photos/p?kind=prestart", { method: "PUT", body: bytes, headers: { "Content-Type": "image/jpeg", "X-Snap-Meta": "e30=", "Cookie": "private-cookie" } }), s.context("v1/jobs/j/photos/p"));
  assert.equal(response.status, 201);
  assert.equal(response.headers.get("content-type"), "image/jpeg");
  assert.equal(response.headers.get("authorization"), null);
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), bytes);
  const [url, init] = s.calls[0];
  assert.equal(url, "https://office.example/v1/jobs/j/photos/p?kind=prestart");
  assert.equal(init.headers.get("authorization"), "Bearer " + s.env.SNAP_SYNC_TOKEN);
  assert.equal(init.headers.get("x-snap-meta"), "e30=");
  assert.equal(init.headers.get("x-snap-crew-key"), null);
  assert.equal(init.headers.get("cookie"), null);
  assert.equal(init.redirect, "error");
  assert.deepEqual(init.body, bytes);
});
test("both declared and streamed body limits reject before forwarding", async () => {
  const s = setup();
  const declared = s.request("v1/jobs", { method: "POST", body: "{}", headers: { "content-length": String(4 * 1024 * 1024 + 1) } });
  assert.equal((await s.route.POST(declared, s.context())).status, 413);
  const stream = new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(4 * 1024 * 1024)); controller.enqueue(new Uint8Array(1)); controller.close(); } });
  const streamed = s.request("v1/jobs", { method: "POST", body: stream, duplex: "half" });
  assert.equal((await s.route.POST(streamed, s.context())).status, 413);
  assert.equal(s.calls.length, 0);
});
test("upstream failures return the specified safe error", async () => {
  const s = setup();
  s.upstream(() => { throw new Error("network internals"); });
  const response = await s.route.GET(s.request(), s.context());
  assert.equal(response.status, 502);
  assert.deepEqual(await response.json(), { error: "Office PC storage is unreachable." });
});
