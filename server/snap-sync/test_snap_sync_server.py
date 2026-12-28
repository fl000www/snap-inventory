import base64
import concurrent.futures
import importlib.util
import json
import io
import os
import http.client
from email.message import Message
from types import SimpleNamespace
from pathlib import Path
import secrets
import tempfile
import threading
import unittest
import urllib.error
import urllib.request

spec = importlib.util.spec_from_file_location("snap_sync_server", Path(__file__).with_name("snap_sync_server.py"))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
JPEG = b"\xff\xd8\xff\xe0" + b"test-image-bytes" * 50


class SyncTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.token = secrets.token_urlsafe(32)
        self.start()

    def start(self):
        if os.environ.get("SNAP_SYNC_TEST_TRANSPORT") == "memory":
            self.server = SimpleNamespace(storage=module.Storage(self.temp.name), token=self.token.encode(), origins={"https://allowed.example"})
            self.base = "http://in-process"
            return
        self.server = module.SyncServer(("127.0.0.1", 0), self.token, self.temp.name, ["https://allowed.example"])
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.base = f"http://127.0.0.1:{self.server.server_port}"

    def stop(self):
        if os.environ.get("SNAP_SYNC_TEST_TRANSPORT") == "memory":
            return
        self.server.shutdown()
        self.server.server_close()
        self.thread.join()

    def tearDown(self):
        self.stop()
        self.temp.cleanup()

    def req(self, method="GET", path="/v1/jobs", data=None, auth=True, headers=None):
        hdr = {"Authorization": "Bearer " + self.token} if auth else {}
        hdr.update(headers or {})
        if isinstance(data, dict):
            data = json.dumps(data).encode()
            hdr["Content-Type"] = "application/json"
        if os.environ.get("SNAP_SYNC_TEST_TRANSPORT") == "memory":
            handler = module.Handler.__new__(module.Handler)
            handler.server = self.server
            handler.command = method
            handler.path = path
            handler.request_version = "HTTP/1.1"
            handler.requestline = method + " " + path + " HTTP/1.1"
            handler.connection = SimpleNamespace(settimeout=lambda _: None)
            handler.headers = Message()
            for key, value in hdr.items():
                handler.headers[key] = value
            handler.headers["Content-Length"] = str(len(data or b""))
            handler.rfile = io.BytesIO(data or b"")
            handler.wfile = io.BytesIO()
            handler.handle_request()
            response = http.client.HTTPResponse(SimpleNamespace(makefile=lambda *args: io.BytesIO(handler.wfile.getvalue())))
            response.begin()
            raw = response.read()
            value = json.loads(raw) if response.headers.get_content_type() == "application/json" else raw
            return response.status, value, response.headers
        request = urllib.request.Request(self.base + path, data=data, headers=hdr, method=method)
        try:
            response = urllib.request.urlopen(request)
        except urllib.error.HTTPError as exc:
            response = exc
        with response:
            raw = response.read()
            value = json.loads(raw) if response.headers.get_content_type() == "application/json" else raw
            return response.status, value, response.headers

    def create(self):
        return self.req("POST", data={"id": "job1", "job": {"name": "House", "_u": 10}})[1]

    def upload(self, kind="inventory", stamp=20, raw=JPEG):
        meta = {"createdAt": 12, "takenAt": 11, "note": "entrée", "_u": stamp, "uploadedBy": "Alice", "thumb": "data:image/jpeg;base64,AA=="}
        return self.req("PUT", f"/v1/jobs/job1/photos/p1?kind={kind}", raw,
                        headers={"X-Snap-Meta": base64.b64encode(json.dumps(meta).encode()).decode()})

    def test_health_auth_cors(self):
        status, data, _ = self.req(path="/health", auth=False)
        self.assertEqual(status, 200)
        self.assertEqual(set(data), {"ok", "service", "time"})
        self.assertEqual(self.req(auth=False)[0], 401)
        self.assertEqual(self.req(headers={"Authorization": "Bearer wrong"})[0], 401)
        self.assertEqual(self.req(headers={"Origin": "https://allowed.example"})[2]["Access-Control-Allow-Origin"], "https://allowed.example")
        self.assertIsNone(self.req(headers={"Origin": "http://localhost:3127"})[2].get("Access-Control-Allow-Origin"))
        self.assertEqual(self.req("OPTIONS", headers={"Origin": "https://allowed.example"}, auth=False)[0], 204)
        with self.assertRaises(ValueError):
            module.SyncServer(("127.0.0.1", 0), "short", self.temp.name)

    def test_ids_and_validation(self):
        for value in ("..%2Fsecret", "bad%5Cname", "bad%24", "a" * 81):
            self.assertEqual(self.req(path="/v1/jobs/" + value)[0], 400)
        for value in ("../bad", "bad\\id", "", "$bad"):
            self.assertEqual(self.req("POST", data={"id": value, "job": {}})[0], 400)
        self.create()
        for patch in ({"rooms": {"../bad": {}}}, {"items": {"i1": {"roomId": "../bad"}}}, {"rooms": {"r": {"_u": "bad"}}}):
            self.assertEqual(self.req("PATCH", "/v1/jobs/job1", patch)[0], 400)
        self.assertEqual(self.req("DELETE", "/v1/jobs/job1")[0], 405)
        self.assertEqual(self.req("PATCH", "/v1/jobs/job1", b"x", headers={"Content-Length": str(module.LIMIT + 1)})[0], 413)

    def test_create_lww_tombstones_and_restart(self):
        first = self.create()
        self.assertEqual(first["rev"], 1)
        self.assertEqual(self.create()["rev"], 1)
        patch = {"rooms": {"r1": {"name": "Kitchen", "_u": 10}}, "items": {"i1": {"name": "Chair", "_u": 12}}}
        self.assertEqual(self.req("PATCH", "/v1/jobs/job1", patch)[1]["rev"], 2)
        patch = {"rooms": {"r1": {"name": "Old", "_u": 9}}}
        self.assertEqual(self.req("PATCH", "/v1/jobs/job1", patch)[1]["rooms"]["r1"]["name"], "Kitchen")
        patch["rooms"]["r1"] = {"_deleted": True, "_u": 11}
        self.req("PATCH", "/v1/jobs/job1", patch)
        self.assertTrue(self.req(path="/v1/jobs/job1?since=1")[1]["rooms"]["r1"]["_deleted"])
        jobs = self.req()[1]["jobs"]
        self.assertEqual((jobs[0]["roomCount"], jobs[0]["itemCount"]), (0, 1))
        self.upload()
        before = self.req(path="/v1/jobs/job1")[1]
        self.stop()
        self.start()
        self.assertEqual(self.req(path="/v1/jobs/job1")[1], before)
        self.assertEqual(self.req(path="/v1/jobs/job1/photos/p1")[1], JPEG)
        corrupt = Path(self.temp.name) / "jobs" / "corrupt"
        corrupt.mkdir()
        (corrupt / "job.json").write_text("broken")
        self.assertEqual(len(self.req()[1]["jobs"]), 1)

    def test_photos(self):
        self.create()
        self.assertEqual(self.upload(raw=b"not jpeg")[0], 400)
        self.assertEqual(self.req("PUT", "/v1/jobs/job1/photos/p1", JPEG, headers={"Content-Length": str(module.LIMIT + 1)})[0], 413)
        self.assertFalse(self.upload()[1]["existed"])
        self.assertTrue(self.upload(raw=JPEG + b"different")[1]["existed"])
        response = self.req(path="/v1/jobs/job1/photos/p1")
        self.assertEqual(response[1], JPEG)
        self.assertIn("no-store", response[2]["Cache-Control"])
        self.upload("prestart")
        patch = {"prestart": {"p1": {"roomId": "r1", "note": "Kitchen wall", "_u": 30}}, "photos": {"missing": {"_u": 30}}}
        data = self.req("PATCH", "/v1/jobs/job1", patch)[1]
        self.assertEqual(data["prestart"]["p1"]["roomId"], "r1")
        self.assertEqual(data["prestart"]["p1"]["note"], "Kitchen wall")
        self.assertNotIn("missing", data["photos"])
        self.req("DELETE", "/v1/jobs/job1/photos/p1?kind=prestart")
        self.assertEqual(self.req(path="/v1/jobs/job1/photos/p1?kind=prestart")[0], 404)
        self.assertTrue(self.upload("prestart")[1]["deleted"])
        rev = self.req(path="/v1/jobs/job1")[1]["rev"]
        self.req("DELETE", "/v1/jobs/job1/photos/p1?kind=prestart")
        self.assertEqual(self.req(path="/v1/jobs/job1")[1]["rev"], rev)
        self.req("PATCH", "/v1/jobs/job1", {"photos": {"p1": {"_deleted": True, "_u": 40}}})
        self.assertEqual(self.req(path="/v1/jobs/job1/photos/p1")[0], 404)
        self.assertFalse((Path(self.temp.name) / "jobs/job1/photos/p1.jpg").exists())

    def test_atomic_validation_and_metadata_lww(self):
        self.create()
        self.upload("prestart")
        before = self.req(path="/v1/jobs/job1")[1]
        self.assertEqual(self.req("PATCH", "/v1/jobs/job1", {"rooms": {"r1": {"_u": 30}}, "items": {"../bad": {}}})[0], 400)
        self.assertEqual(self.req(path="/v1/jobs/job1")[1], before)
        self.assertEqual(self.req("PATCH", "/v1/jobs/job1", {"prestart": {"p1": {"_u": 10, "note": "stale"}}})[1], before)
        self.assertEqual(self.req("PUT", "/v1/jobs/job1/photos/p2", JPEG, headers={"X-Snap-Meta": "invalid-base64"})[0], 400)
        self.assertEqual(self.req("PUT", "/v1/jobs/job1/photos/p2?kind=other", JPEG)[0], 400)
        self.assertEqual(self.req(path="/v1/jobs/job1?since=bad")[0], 400)
        self.assertEqual(self.req("PATCH", "/v1/jobs/job1", {"prestart": {"p1": {"_u": 30, "thumb": 42}}})[0], 400)
        self.req("PATCH", "/v1/jobs/job1", {"prestart": {"p1": {"_u": 30, "thumb": "new-thumb", "roomId": None}}})
        self.assertEqual((Path(self.temp.name) / "jobs/job1/thumbs/prestart-p1.txt").read_text(), "new-thumb")
        # Tombstones reject stale metadata and permit a genuinely newer blob upload.
        self.req("PATCH", "/v1/jobs/job1", {"prestart": {"p1": {"_deleted": True, "_u": 40}}})
        self.req("PATCH", "/v1/jobs/job1", {"prestart": {"p1": {"note": "no blob", "_u": 50}}})
        self.assertEqual(self.req(path="/v1/jobs/job1/photos/p1?kind=prestart")[0], 404)
        self.assertEqual(self.upload("prestart", stamp=60)[0], 200)
        self.assertEqual(self.req(path="/v1/jobs/job1/photos/p1?kind=prestart")[1], JPEG)

    def test_concurrent_merges(self):
        self.create()
        with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
            list(pool.map(lambda n: self.req("PATCH", "/v1/jobs/job1", {"items": {f"i{n}": {"_u": n}}}), range(20)))
        self.assertEqual(len(self.req(path="/v1/jobs/job1")[1]["items"]), 20)


if __name__ == "__main__":
    unittest.main()
