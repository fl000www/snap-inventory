"""Small, authenticated office storage service. Python 3.12, standard library only."""
import base64
import binascii
import hmac
import json
import math
import os
from pathlib import Path
import re
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, unquote, urlsplit

LIMIT = 8 * 1024 * 1024
ID = re.compile(r"^[A-Za-z0-9_-]{1,80}$")
KINDS = ("rooms", "items", "photos", "prestart")


def now():
    return int(time.time() * 1000)


def safe_id(value):
    if not isinstance(value, str) or not ID.fullmatch(value):
        raise APIError(400, "Invalid id.")
    return value


class APIError(Exception):
    def __init__(self, status, message):
        self.status, self.message = status, message


def config():
    values = {}
    source = Path(__file__).with_name("snap-sync.env")
    if source.exists():
        for line in source.read_text(encoding="utf-8").splitlines():
            if line.strip() and not line.lstrip().startswith("#") and "=" in line:
                key, value = line.split("=", 1)
                values[key.strip()] = value.strip().strip('\"\'')
    values.update(os.environ)
    return values


class Storage:
    def __init__(self, root):
        self.root = Path(root).resolve()
        self.root.mkdir(parents=True, exist_ok=True)
        self.guard = threading.Lock()
        self.locks = {}

    def path(self, *parts):
        path = self.root.joinpath(*parts).resolve()
        if not path.is_relative_to(self.root):
            raise APIError(400, "Invalid path.")
        return path

    def lock(self, job_id):
        with self.guard:
            return self.locks.setdefault(job_id, threading.RLock())

    def atomic(self, path, data):
        # Revalidate even paths produced internally, including existing symlinks.
        path = self.path(path)
        path.parent.mkdir(parents=True, exist_ok=True)
        name = None
        try:
            with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as stream:
                name = stream.name
                stream.write(data)
                stream.flush()
                os.fsync(stream.fileno())
            os.replace(name, path)
        finally:
            if name and os.path.exists(name):
                os.unlink(name)

    def read(self, job_id, create=False):
        path = self.path("jobs", safe_id(job_id), "job.json")
        if not path.exists():
            if not create:
                raise APIError(404, "Job not found.")
            stamp = now()
            return {"id": job_id, "rev": 0, "createdAt": stamp, "updatedAt": stamp,
                    "job": {}, **{kind: {} for kind in KINDS}}
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
            if data["id"] != job_id or not isinstance(data["rev"], int) or not isinstance(data["job"], dict):
                raise ValueError()
            for kind in KINDS:
                if not isinstance(data[kind], dict):
                    raise ValueError()
            return data
        except (ValueError, KeyError, TypeError):
            raise APIError(500, "Job data is unavailable.") from None

    def save(self, data):
        data["rev"] += 1
        data["updatedAt"] = now()
        self.atomic(self.path("jobs", data["id"], "job.json"),
                    json.dumps(data, ensure_ascii=False, allow_nan=False).encode("utf-8"))

    def blob(self, job_id, kind, photo_id):
        return self.path("jobs", safe_id(job_id), "photos" if kind == "inventory" else "prestart", safe_id(photo_id) + ".jpg")

    def remove_blob(self, job_id, kind, photo_id):
        self.blob(job_id, kind, photo_id).unlink(missing_ok=True)
        self.path("jobs", job_id, "thumbs", f"{kind}-{photo_id}.txt").unlink(missing_ok=True)


def record(value):
    if not isinstance(value, dict):
        raise APIError(400, "Invalid record.")
    stamp = value.get("_u", 0)
    if isinstance(stamp, bool) or not isinstance(stamp, (int, float)) or not math.isfinite(stamp) or stamp < 0:
        raise APIError(400, "Invalid timestamp.")
    for key in ("id", "jobId", "roomId", "photoId"):
        if value.get(key) is not None:
            safe_id(value[key])
    if "photoIds" in value:
        if not isinstance(value["photoIds"], list):
            raise APIError(400, "Invalid photo ids.")
        for pid in value["photoIds"]:
            safe_id(pid)
    if "thumb" in value and value["thumb"] is not None and (not isinstance(value["thumb"], str) or len(value["thumb"]) > LIMIT):
        raise APIError(400, "Invalid thumbnail.")
    return {"_deleted": True, "_u": stamp} if value.get("_deleted") else {**value, "_u": stamp}


def merged(old, incoming, partial=False):
    if old is not None and incoming["_u"] < old.get("_u", 0):
        return old
    if incoming.get("_deleted"):
        return incoming
    # Metadata PATCH cannot resurrect a deleted blob.
    if partial and old and old.get("_deleted"):
        return old
    return {**(old or {}), **incoming} if partial else incoming


class SyncServer(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, address, token, data, origins=()):
        if not token or len(token) < 24:
            raise ValueError("SNAP_SYNC_TOKEN must contain at least 24 characters.")
        self.token = token.encode("utf-8")
        self.storage = Storage(data)
        self.origins = set(origins)
        super().__init__(address, Handler)

    def handle_error(self, request, client_address):
        # A peer can disappear while BaseHTTPRequestHandler is reading its headers.
        # Do not dump tracebacks or request data from background threads.
        print("Request connection closed.", flush=True)


class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        # Do not print headers, query strings, or request bodies.
        print(f"{getattr(self, 'command', 'REQUEST')} {getattr(self, 'response_status', '-')}", flush=True)

    def send(self, status, data, mime="application/json"):
        self.response_status = status
        payload = json.dumps(data, ensure_ascii=False).encode("utf-8") if mime == "application/json" else data
        self.send_response(status)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("Cache-Control", "private, no-store")
        self.send_header("Vary", "Origin")
        origin = getattr(self, "headers", {}).get("Origin")
        if origin in self.server.origins:
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Access-Control-Allow-Methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type, X-Snap-Meta, X-Snap-Thumb")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(payload)

    def send_error(self, code, message=None, explain=None):
        self.send(code, {"error": "Invalid HTTP request."})

    def body(self, as_json=False):
        if self.headers.get("Transfer-Encoding"):
            raise APIError(400, "Content-Length required.")
        try:
            size = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            raise APIError(400, "Invalid body length.") from None
        if size < 0:
            raise APIError(400, "Invalid body length.")
        if size > LIMIT:
            raise APIError(413, "Body too large.")
        raw = self.rfile.read(size)
        if len(raw) != size:
            raise APIError(400, "Incomplete body.")
        if not as_json:
            return raw
        try:
            result = json.loads(raw)
            if not isinstance(result, dict):
                raise ValueError()
            return result
        except (ValueError, UnicodeError):
            raise APIError(400, "Invalid JSON.") from None

    def dispatch(self):
        url = urlsplit(self.path)
        path = unquote(url.path)
        if self.command == "GET" and path == "/health":
            return self.send(200, {"ok": True, "service": "snap-sync", "time": now()})
        # Preflight has no bearer credential; it grants no access to data.
        if self.command == "OPTIONS":
            return self.send(204, b"", "text/plain")
        auth = self.headers.get("Authorization", "").encode("utf-8")
        if not hmac.compare_digest(auth, b"Bearer " + self.server.token):
            raise APIError(401, "Unauthorized.")
        parts = path.strip("/").split("/")
        if parts[:2] != ["v1", "jobs"]:
            raise APIError(404, "Not found.")
        if len(parts) not in (2, 3, 5):
            raise APIError(400, "Invalid path.")
        store = self.server.storage
        if len(parts) == 2:
            if self.command == "GET":
                jobs = []
                root = store.path("jobs")
                for folder in root.iterdir() if root.exists() else []:
                    try:
                        safe_id(folder.name)
                        with store.lock(folder.name):
                            data = store.read(folder.name)
                        meta = data["job"]
                        photos = [r for k in ("photos", "prestart") for r in data[k].values() if not r.get("_deleted")]
                        latest = max((r for r in photos if r.get("uploadedBy")), key=lambda r: r.get("_u", 0), default={})
                        jobs.append({"id": data["id"], "name": meta.get("name", "Shared job"), "address": meta.get("address", ""),
                                     "date": meta.get("date", ""), "rev": data["rev"], "updatedAt": data["updatedAt"],
                                     **{label: sum(not r.get("_deleted", False) for r in data[k].values()) for k, label in
                                        (("rooms", "roomCount"), ("items", "itemCount"), ("photos", "photoCount"), ("prestart", "preStartCount"))},
                                     **({"lastUploader": latest["uploadedBy"]} if latest else {})})
                    except (APIError, OSError, KeyError, TypeError, AttributeError):
                        continue
                return self.send(200, {"jobs": sorted(jobs, key=lambda j: j["updatedAt"], reverse=True)})
            if self.command != "POST":
                raise APIError(405, "Method not allowed.")
            body = self.body(True)
            job_id = safe_id(body.get("id"))
            patch = {"job": body.get("job", {})}
        else:
            job_id = safe_id(parts[2])
            patch = None
        with store.lock(job_id):
            if len(parts) == 5:
                if parts[3] != "photos":
                    raise APIError(404, "Not found.")
                return self.photo(job_id, safe_id(parts[4]), parse_qs(url.query))
            if self.command == "GET":
                data = store.read(job_id)
                since = parse_qs(url.query).get("since")
                if since:
                    try:
                        data["changedSince"] = int(since[0])
                    except ValueError:
                        raise APIError(400, "Invalid revision.") from None
                return self.send(200, data)
            if self.command not in ("PATCH", "POST") or (self.command == "POST" and len(parts) != 2):
                raise APIError(405, "Method not allowed.")
            patch = patch if patch is not None else self.body(True)
            # Validate the entire request before mutating files.
            clean = {}
            for kind, values in patch.items():
                if kind == "job":
                    clean[kind] = record(values)
                    if clean[kind].get("_deleted"):
                        raise APIError(400, "Job deletion is not supported.")
                elif kind in KINDS and isinstance(values, dict):
                    clean[kind] = {safe_id(k): record(v) for k, v in values.items()}
                else:
                    raise APIError(400, "Invalid patch.")
            data = store.read(job_id, True)
            changed = data["rev"] == 0
            deletes = []
            thumbs = []
            for kind, values in clean.items():
                if kind == "job":
                    value = merged(data["job"], {**values, "id": job_id}, True)
                    changed |= value != data["job"]
                    data["job"] = value
                    continue
                for rid, incoming in values.items():
                    old = data[kind].get(rid)
                    photo = kind in ("photos", "prestart")
                    if photo and old is None:
                        continue
                    value = merged(old, incoming, photo)
                    if value != old:
                        data[kind][rid] = value
                        changed = True
                        if photo and not value.get("_deleted") and isinstance(value.get("thumb"), str):
                            thumbs.append(("inventory" if kind == "photos" else "prestart", rid, value["thumb"]))
                        if photo and value.get("_deleted"):
                            deletes.append(("inventory" if kind == "photos" else "prestart", rid))
            if changed:
                store.save(data)
                for kind, rid in deletes:
                    store.remove_blob(job_id, kind, rid)
                for kind, rid, thumb in thumbs:
                    store.atomic(store.path("jobs", job_id, "thumbs", f"{kind}-{rid}.txt"), thumb.encode("utf-8"))
            return self.send(200, data)

    def photo(self, job_id, photo_id, query):
        kind = query.get("kind", ["inventory"])[0]
        if kind not in ("inventory", "prestart"):
            raise APIError(400, "Invalid photo kind.")
        store = self.server.storage
        data = store.read(job_id, self.command == "PUT")
        bucket = data["photos" if kind == "inventory" else "prestart"]
        old = bucket.get(photo_id)
        path = store.blob(job_id, kind, photo_id)
        if self.command == "GET":
            if not old or old.get("_deleted") or not path.exists():
                raise APIError(404, "Photo not found.")
            return self.send(200, path.read_bytes(), "image/jpeg")
        if self.command == "DELETE":
            if not old or not old.get("_deleted"):
                bucket[photo_id] = {"_deleted": True, "_u": max(now(), (old or {}).get("_u", 0) + 1)}
                store.save(data)
            store.remove_blob(job_id, kind, photo_id)
            return self.send(200, {"ok": True, "rev": data["rev"]})
        if self.command != "PUT":
            raise APIError(405, "Method not allowed.")
        raw = self.body()
        if not raw.startswith(b"\xff\xd8\xff"):
            raise APIError(400, "Only JPEG photos are accepted.")
        try:
            meta = record(json.loads(base64.b64decode(self.headers.get("X-Snap-Meta", "e30="), validate=True).decode("utf-8")))
        except (ValueError, UnicodeError, binascii.Error):
            raise APIError(400, "Invalid photo metadata.") from None
        if meta.get("_deleted"):
            raise APIError(400, "Invalid upload metadata.")
        if old and old.get("_deleted") and old["_u"] > meta["_u"]:
            return self.send(200, {"deleted": True})
        fallback_thumb = self.headers.get("X-Snap-Thumb")
        if fallback_thumb is not None and "thumb" not in meta:
            meta = record({**meta, "thumb": fallback_thumb})
        existed = path.exists()
        value = merged(None if old and old.get("_deleted") else old, {**meta, "kind": kind}, True)
        if not existed:
            store.atomic(path, raw)
        value["size"] = path.stat().st_size
        thumb = value.get("thumb", self.headers.get("X-Snap-Thumb"))
        if thumb is not None:
            if not isinstance(thumb, str) or len(thumb) > LIMIT:
                raise APIError(400, "Invalid thumbnail.")
            value["thumb"] = thumb
            store.atomic(store.path("jobs", job_id, "thumbs", f"{kind}-{photo_id}.txt"), thumb.encode("utf-8"))
        if value != old or not existed:
            bucket[photo_id] = value
            store.save(data)
        return self.send(200, {"ok": True, "rev": data["rev"], "existed": existed})

    def handle_request(self):
        self.connection.settimeout(30)
        try:
            self.dispatch()
        except (BrokenPipeError, ConnectionResetError, TimeoutError):
            pass
        except APIError as exc:
            try:
                self.send(exc.status, {"error": exc.message})
            except (BrokenPipeError, ConnectionResetError):
                pass
        except Exception:
            try:
                self.send(500, {"error": "Storage request failed."})
            except (BrokenPipeError, ConnectionResetError):
                pass

    do_GET = do_POST = do_PATCH = do_PUT = do_DELETE = do_OPTIONS = do_HEAD = do_TRACE = handle_request


def main():
    env = config()
    try:
        server = SyncServer((env.get("SNAP_SYNC_HOST", "127.0.0.1"), int(env.get("SNAP_SYNC_PORT", "8796"))),
                            env.get("SNAP_SYNC_TOKEN", ""), env.get("SNAP_SYNC_DATA", str(Path(__file__).with_name("data"))),
                            [s.strip() for s in env.get("SNAP_SYNC_ORIGINS", "https://snap.casdashboard.ca,https://snap-inventory-six.vercel.app").split(",")])
    except (ValueError, OSError):
        raise SystemExit("Unable to start: check the sync token (24+ characters), bind address, port and data directory.") from None
    print("Snap sync storage started.", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
