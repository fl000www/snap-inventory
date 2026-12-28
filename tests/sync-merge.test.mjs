// Node 24's built-in TypeScript support; no test dependencies or network needed.
import test from "node:test";
import assert from "node:assert/strict";
import { wire, same, chooseLocal, withClears } from "../src/lib/sync-merge.ts";

test("local edits use updatedAt, even on a previously downloaded record", () => {
  assert.equal(wire({ _u: 10, updatedAt: 30, createdAt: 1, note: "new" })._u, 30);
  assert.equal(wire({ createdAt: 12 })._u, 12);
});
test("normalization excludes blobs, server-derived fields and object key order", () => {
  assert.ok(same(wire({ id: "a", jobId: "j", blob: new Blob(), thumb: "generated", createdAt: 1 }),
    { _u: 1, createdAt: 1, kind: "inventory", size: 12, thumb: "remote" }));
  assert.ok(same({ _u: 3, roomId: null, note: "" }, { note: "", _u: 3 }));
});
test("unchanged local data never overwrites a remote edit", () => {
  const base = { name: "before", _u: 10 };
  assert.equal(chooseLocal({ ...base }, base, { name: "remote", _u: 20 }), false);
});
test("a local-only change is pushed and a new local record is uploaded", () => {
  const base = { note: "before", _u: 10 };
  assert.equal(chooseLocal({ note: "local", _u: 20 }, base, base), true);
  assert.equal(chooseLocal({ note: "new", _u: 1 }, undefined, undefined), true);
});
test("concurrent changes use last-write-wins including equal clocks", () => {
  const base = { note: "before", _u: 10 };
  assert.equal(chooseLocal({ note: "local", _u: 20 }, base, { note: "remote", _u: 30 }), false);
  assert.equal(chooseLocal({ note: "local", _u: 40 }, base, { note: "remote", _u: 30 }), true);
  assert.equal(chooseLocal({ note: "local", _u: 30 }, base, { note: "remote", _u: 30 }), true);
});
test("deletion clocks survive offline edits and cannot beat a newer remote edit", () => {
  const base = { note: "before", _u: 10 };
  assert.equal(chooseLocal({ _deleted: true, _u: 20 }, base, base), true);
  assert.equal(chooseLocal({ _deleted: true, _u: 20 }, base, { note: "remote", _u: 30 }), false);
  assert.equal(chooseLocal({ note: "stale", _u: 20 }, base, { _deleted: true, _u: 30 }), false);
  assert.equal(chooseLocal({ note: "stale", _u: 30 }, base, { _deleted: true, _u: 30 }), false);
  assert.equal(chooseLocal(undefined, base, { _deleted: true, _u: 30 }), false);
});
test("an acknowledged tombstone is not uploaded again", () => {
  const tomb = { _deleted: true, _u: 30 };
  assert.equal(chooseLocal({ ...tomb }, tomb, tomb), false);
});
test("a stale record cannot acquire a new clock just because a newer baseline was fetched", () => {
  const local = { note: "offline", _u: 10 };
  const base = { note: "remote", _u: 30 };
  chooseLocal(local, base, base);
  assert.equal(local._u, 10);
  assert.equal(chooseLocal(local, base, { _deleted: true, _u: 30 }), false);
});
test("clearing an AI room assignment removes old optional fields through PATCH", () => {
  const patch = withClears({ _u: 20, roomId: null, roomSource: "manual" },
    { _u: 10, roomId: "kitchen", roomSource: "ai", aiRoomReason: "window", aiRoomConfidence: "high", thumb: "keep" });
  assert.equal(patch.roomId, null);
  assert.equal(patch.aiRoomReason, null);
  assert.equal(patch.aiRoomConfidence, null);
  assert.equal(patch.roomSource, "manual");
  assert.equal("thumb" in patch, false);
});
