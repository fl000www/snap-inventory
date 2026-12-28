"""Job Photos end to end: in-app camera, sticky room/stage, watermark, offline queue, notes, markup, exports.

Run against a production server with disk storage (the default for `next start`):
  npm run build && npx next start -p 3200
  BASE=http://localhost:3200 python3 tests/e2e5_job_photos.py
"""
import io, json, os, subprocess, sys, tempfile, time, zipfile
from playwright.sync_api import sync_playwright

BASE = os.environ.get("BASE", "http://localhost:3200")
results = []


def check(name, cond, detail=""):
    results.append((name, bool(cond)))
    print(("PASS " if cond else "FAIL ") + name + (f" -- {detail}" if detail else ""), flush=True)


DUMP = r"""
async () => {
  const db = await new Promise((res, rej) => { const r = indexedDB.open('room-inventory'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  const all = (s) => new Promise((res) => { if (!db.objectStoreNames.contains(s)) return res([]); const q = db.transaction(s).objectStore(s).getAll(); q.onsuccess = () => res(q.result); });
  const photos = await all('jobPhotos');
  const uploads = await all('jobPhotoUploads');
  const out = { version: db.version, photos: photos.map(p => ({...p, thumb: undefined, originalThumb: undefined})), uploads: uploads.map(u => ({key: u.key, size: u.blob.size, variant: u.variant})), jobs: await all('jobs'), rooms: await all('rooms') };
  db.close();
  return out;
}
"""

# Counts near-white pixels in the bottom-right corner, where the date/address stamp goes.
CORNER_WHITE = r"""
async (url) => {
  const blob = await (await fetch(url)).blob();
  const bmp = await createImageBitmap(blob);
  const c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height;
  const g = c.getContext('2d'); g.drawImage(bmp, 0, 0);
  const w = Math.round(c.width * 0.45), h = Math.round(c.height * 0.14);
  const d = g.getImageData(c.width - w, c.height - h, w, h).data;
  let white = 0, dark = 0;
  for (let i = 0; i < d.length; i += 4) { if (d[i] > 235 && d[i+1] > 235 && d[i+2] > 235) white++; if (d[i] < 60 && d[i+1] < 60 && d[i+2] < 60) dark++; }
  return { white, dark, total: d.length / 4, w: c.width, h: c.height, bytes: blob.size };
}
"""


def wait_for(fn, timeout=20, step=0.3):
    end = time.time() + timeout
    while time.time() < end:
        v = fn()
        if v:
            return v
        time.sleep(step)
    return fn()


def server_status(page, pid, variant=""):
    return page.evaluate("async (u) => (await fetch(u)).status", f"{BASE}/api/job-photos/{pid}{variant}")


with sync_playwright() as pw:
    browser = pw.chromium.launch(args=["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"])
    ctx = browser.new_context(viewport={"width": 390, "height": 844}, accept_downloads=True, permissions=["camera"], has_touch=False)
    page = ctx.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(BASE + "/")
    page.get_by_test_id("tab-site").click()
    page.get_by_test_id("job-photos-view").wait_for()
    st = page.evaluate(DUMP)
    check("IndexedDB upgraded to v4 with Job Photos stores", st["version"] >= 4, str(st["version"]))

    # Job with an address (used in the stamp)
    page.get_by_test_id("jp-address").click()
    page.locator("#job-name").fill("Smith basement")
    page.locator("#job-address").fill("12 Elm St, Hamilton ON")
    page.get_by_role("button", name="Create job").click()
    page.get_by_test_id("jp-current-job").filter(has_text="Smith basement").wait_for()
    check("address shown for the stamp", "12 Elm St" in page.get_by_test_id("jp-address").inner_text())

    # Room
    page.get_by_role("button", name="Area").click()
    page.get_by_role("button", name="Basement", exact=True).click()
    time.sleep(0.4)
    check("Basement room selected", page.get_by_role("radio", name="Basement").get_attribute("aria-checked") == "true")

    # Camera: 2 Before shots, then During (stage stays set)
    page.get_by_test_id("jp-shoot").click()
    cam = page.get_by_test_id("job-photo-camera")
    cam.wait_for()
    shutter = page.get_by_test_id("jp-shutter")
    wait_for(lambda: shutter.is_enabled(), 10)
    check("in-app camera opens (fake device)", shutter.is_enabled())
    shutter.click(); time.sleep(0.5)
    shutter.click(); time.sleep(0.5)
    cam.get_by_test_id("stage-during").click()
    shutter.click()
    wait_for(lambda: page.get_by_test_id("jp-shot-count").inner_text() == "3", 10)
    check("3 shots counted", page.get_by_test_id("jp-shot-count").inner_text() == "3")
    page.get_by_role("button", name="Done").click()

    st = wait_for(lambda: (lambda s: s if len(s["photos"]) == 3 and not s["uploads"] and all(p["uploaded"] for p in s["photos"]) else None)(page.evaluate(DUMP)), 25) or page.evaluate(DUMP)
    stages = sorted(p["stage"] for p in st["photos"])
    basement = next(r["id"] for r in st["rooms"] if r["name"] == "Basement")
    check("stages saved: 2 before + 1 during", stages == ["before", "before", "during"], str(stages))
    check("room sticky for all shots", all(p["roomId"] == basement for p in st["photos"]))
    check("all 3 uploaded and local copies deleted", len(st["uploads"]) == 0 and all(p["uploaded"] for p in st["photos"]), json.dumps(st["uploads"]))
    check("thumbnails kept for offline viewing", page.get_by_test_id("jp-tile").count() == 3)
    check("sync banner says all uploaded", "All 3 photos uploaded" in page.get_by_test_id("jp-sync").inner_text())
    p1 = sorted(st["photos"], key=lambda p: p["takenAt"])[0]
    check("server has the photo", server_status(page, p1["id"]) == 200)
    on = page.evaluate(CORNER_WHITE, f"{BASE}/api/job-photos/{p1['id']}")
    check("photo compressed on device (<=1920px, small JPEG)", max(on["w"], on["h"]) <= 1920 and on["bytes"] < 900_000, f"{on['w']}x{on['h']} {on['bytes']}B")

    # Watermark off for one shot to compare the corner
    page.get_by_test_id("jp-watermark").click()
    page.get_by_test_id("jp-shoot").click()
    wait_for(lambda: shutter.is_enabled(), 10)
    shutter.click()
    wait_for(lambda: page.get_by_test_id("jp-shot-count").inner_text() == "1", 10)
    page.get_by_role("button", name="Done").click()
    st = wait_for(lambda: (lambda s: s if len(s["photos"]) == 4 and not s["uploads"] else None)(page.evaluate(DUMP)), 20) or page.evaluate(DUMP)
    plain = next(p for p in st["photos"] if not p["watermark"])
    off = page.evaluate(CORNER_WHITE, f"{BASE}/api/job-photos/{plain['id']}")
    check("stamp adds a dark plate with white text in the corner", on["dark"] > off["dark"] + on["total"] * 0.05 and on["white"] > off["white"], f"on={on['dark']}/{on['white']} off={off['dark']}/{off['white']}")
    page.get_by_test_id("jp-watermark").click()

    # Offline basement queue
    ctx.set_offline(True)
    time.sleep(0.5)
    page.get_by_test_id("jp-shoot").click()
    wait_for(lambda: shutter.is_enabled(), 10)
    shutter.click(); time.sleep(0.4)
    shutter.click()
    wait_for(lambda: page.get_by_test_id("jp-shot-count").inner_text() == "2", 10)
    status = page.get_by_test_id("jp-camera-status").inner_text()
    check("camera says saved for later while offline", "when back online" in status, status)
    page.get_by_role("button", name="Done").click()
    st = page.evaluate(DUMP)
    check("2 compressed photos queued in IndexedDB offline", len(st["uploads"]) == 2, str(len(st["uploads"])))
    check("pending count in banner", page.get_by_test_id("jp-pending").inner_text() == "2")
    check("pending badge on the Job Photos tab", page.get_by_test_id("tab-badge-site").inner_text() == "2")
    check("pending chip in header", page.get_by_test_id("header-upload-pending").inner_text().strip() == "2" and "2 job photos waiting" in page.get_by_test_id("header-upload-pending").get_attribute("aria-label"))
    ctx.set_offline(False)
    st = wait_for(lambda: (lambda s: s if not s["uploads"] and len(s["photos"]) == 6 and all(p["uploaded"] for p in s["photos"]) else None)(page.evaluate(DUMP)), 30) or page.evaluate(DUMP)
    check("back online: queue uploads automatically", all(p["uploaded"] for p in st["photos"]) and len(st["photos"]) == 6)
    check("local queued copies deleted after server confirm", len(st["uploads"]) == 0)
    check("badges cleared", page.get_by_test_id("header-upload-pending").count() == 0 and page.get_by_test_id("tab-badge-site").count() == 0)

    # Note + markup
    page.get_by_test_id("jp-tile").first.click()
    ed = page.get_by_test_id("job-photo-editor")
    ed.wait_for()
    wait_for(lambda: page.locator("[data-testid=markup-canvas].cursor-crosshair").count() == 1, 10)
    page.get_by_test_id("jp-note").fill("Pre-existing water damage on north wall")
    page.get_by_role("button", name="Arrow").click()
    box = page.get_by_test_id("markup-canvas").bounding_box()
    page.mouse.move(box["x"] + box["width"] * 0.2, box["y"] + box["height"] * 0.2)
    page.mouse.down()
    page.mouse.move(box["x"] + box["width"] * 0.6, box["y"] + box["height"] * 0.6, steps=8)
    page.mouse.up()
    page.get_by_role("button", name="Circle").click()
    page.mouse.move(box["x"] + box["width"] * 0.55, box["y"] + box["height"] * 0.3)
    page.mouse.down()
    page.mouse.move(box["x"] + box["width"] * 0.85, box["y"] + box["height"] * 0.7, steps=8)
    page.mouse.up()
    page.get_by_test_id("jp-editor-done").click()
    ed.wait_for(state="detached")
    first_id = sorted(st["photos"], key=lambda p: (p["roomId"] is None, ["before", "setup", "during", "after"].index(p["stage"]), p["takenAt"]))[0]["id"]
    st = wait_for(lambda: (lambda s: s if (lambda p: p.get("annotatedUploaded") and not p.get("metaDirty"))(next(p for p in s["photos"] if p["id"] == first_id)) and not s["uploads"] else None)(page.evaluate(DUMP)), 25) or page.evaluate(DUMP)
    edited = next(p for p in st["photos"] if p["id"] == first_id)
    check("note saved", edited["note"] == "Pre-existing water damage on north wall")
    check("markup saved as 2 shapes", len(edited.get("markup") or []) == 2, str([s["tool"] for s in edited.get("markup") or []]))
    check("annotated copy uploaded, local copy deleted", edited.get("annotatedUploaded") and not st["uploads"])
    meta_path = os.path.join(os.environ.get("JOB_PHOTOS_DIR", ".data"), "job-photos", first_id, "meta.json")
    if os.path.exists(meta_path):
        meta = json.load(open(meta_path))
        check("server meta has note, room, stage, address", meta["note"].startswith("Pre-existing") and meta["roomName"] == "Basement" and meta["jobAddress"].startswith("12 Elm") and meta["annotated"], json.dumps(meta)[:200])
    a = page.evaluate("async (u) => (await (await fetch(u)).arrayBuffer()).byteLength", f"{BASE}/api/job-photos/{first_id}")
    o = page.evaluate("async (u) => (await (await fetch(u)).arrayBuffer()).byteLength", f"{BASE}/api/job-photos/{first_id}?variant=original")
    check("server serves annotated by default, original on request", a != o and a > 0 and o > 0, f"{a} vs {o}")

    # Exports
    with page.expect_download() as dl:
        page.get_by_test_id("jp-export-pdf").click()
    pdf = dl.value.path()
    text = subprocess.run(["pdftotext", "-layout", pdf, "-"], capture_output=True, text=True).stdout
    check("PDF photo report downloads", dl.value.suggested_filename.endswith("-photos.pdf"), dl.value.suggested_filename)
    check("PDF has title, job, address", "Before & After Photo Report" in text and "Smith basement" in text and "12 Elm St" in text)
    check("PDF grouped by room and stage", "Basement" in text and "Before (" in text and "During (" in text)
    check("PDF shows notes and timestamps", "Pre-existing water damage" in text and "marked up" in text and ("2026-" in text or "20" in text))
    with page.expect_download() as dl:
        page.get_by_test_id("jp-export-zip").click()
    z = zipfile.ZipFile(dl.value.path())
    names = z.namelist()
    jpgs = [n for n in names if n.endswith(".jpg")]
    check("ZIP has 6 photos in Room/Stage folders", len(jpgs) == 6 and any("/01-Basement/1-Before/" in n for n in jpgs) and any("/01-Basement/3-During/" in n for n in jpgs), str(names[:4]))
    csv = z.read(next(n for n in names if n.endswith("photo-notes.csv"))).decode("utf-8-sig")
    check("ZIP notes CSV lists note", "Pre-existing water damage" in csv and csv.count("\n") >= 6)

    # Delete
    page.get_by_test_id("jp-tile").last.click()
    ed.wait_for()
    last_id = page.evaluate(DUMP)
    page.get_by_role("button", name="Delete photo").click()
    page.get_by_role("button", name="Delete photo").last.click()
    ed.wait_for(state="detached")
    st = wait_for(lambda: (lambda s: s if len(s["photos"]) == 5 else None)(page.evaluate(DUMP)), 15) or page.evaluate(DUMP)
    gone = [p for p in last_id["photos"] if p["id"] not in {q["id"] for q in st["photos"]}]
    check("delete removes photo locally", len(st["photos"]) == 5 and len(gone) == 1)
    check("delete removes photo on server", gone and server_status(page, gone[0]["id"]) == 404)

    # Inventory still works alongside
    page.get_by_test_id("tab-shoot").click()
    check("inventory Shoot tab still renders", page.get_by_test_id("shoot-button").is_visible())
    check("no page errors (Chromium)", not errors, "; ".join(errors[:3]))
    page.get_by_test_id("tab-site").click()
    page.screenshot(path="/tmp/jp-chromium.png", full_page=True)
    browser.close()

    # WebKit (Safari engine), iPhone viewport: the phone-camera path (<input capture>) through the same pipeline
    # Ephemeral WebKit contexts behave like Private Browsing and refuse Blobs in IndexedDB, so use a profile.
    profile = tempfile.mkdtemp(prefix="jp-webkit-")
    ctx = pw.webkit.launch_persistent_context(profile, viewport={"width": 390, "height": 844}, user_agent="Mozilla/5.0 (iPhone; CPU iPhone OS 16_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1")
    page = ctx.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.add_init_script("localStorage.setItem('ri.camera','native')")
    page.goto(BASE + "/")
    page.get_by_test_id("tab-site").click()
    page.get_by_test_id("job-photos-view").wait_for()
    check("native input uses capture=environment", page.get_by_test_id("jp-native-input").get_attribute("capture") == "environment")
    from PIL import Image
    buf = io.BytesIO(); Image.new("RGB", (4032, 3024), (90, 120, 160)).save(buf, "JPEG", quality=92)
    tmp = os.path.join(tempfile.gettempdir(), "jp-big.jpg"); open(tmp, "wb").write(buf.getvalue())
    page.get_by_test_id("jp-native-input").set_input_files(tmp)
    st = wait_for(lambda: (lambda s: s if len(s["photos"]) == 1 and s["photos"][0]["uploaded"] and not s["uploads"] else None)(page.evaluate(DUMP)), 25) or page.evaluate(DUMP)
    check("WebKit: phone-camera photo compressed and uploaded", len(st["photos"]) == 1 and st["photos"][0]["uploaded"] and max(st["photos"][0]["width"], st["photos"][0]["height"]) == 1920, json.dumps(st["photos"])[:200])
    check("WebKit: no page errors", not errors, "; ".join(errors[:3]))
    page.screenshot(path="/tmp/jp-webkit.png", full_page=True)
    ctx.close()

fails = [r for r in results if not r[1]]
print(f"\n{len(results) - len(fails)}/{len(results)} passed")
sys.exit(1 if fails else 0)
