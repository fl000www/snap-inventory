import json, os, time, zipfile, subprocess, io
from playwright.sync_api import sync_playwright

BASE = os.environ.get("BASE", "http://localhost:3127")
FX = "/workspace/snap-docusketch-fixtures"
LINK = "https://app.docusketch.com/player/RdBfDDKR"
OUT = "/workspace/snap-docusketch-fixtures"
results = []
def check(name, cond, detail=""):
    results.append((name, bool(cond)))
    print(("PASS " if cond else "FAIL ") + name + (f" -- {detail}" if detail else ""), flush=True)

# Seed a v4 database (previous app version) with a job, a room, items and 2 Pre-Start photos.
SEED_V4 = r"""
async () => {
  const mk = async (color) => {
    const c = new OffscreenCanvas(640, 480); const g = c.getContext('2d'); g.fillStyle = color; g.fillRect(0,0,640,480);
    const blob = await c.convertToBlob({type:'image/jpeg', quality:0.8});
    return {blob, thumb: c.convertToBlob ? undefined : undefined};
  };
  const db = await new Promise((res, rej) => {
    const r = indexedDB.open('room-inventory', 4);
    r.onupgradeneeded = () => {
      const d = r.result;
      d.createObjectStore('jobs', {keyPath:'id'});
      d.createObjectStore('rooms', {keyPath:'id'}).createIndex('jobId','jobId');
      const it = d.createObjectStore('items', {keyPath:'id'}); it.createIndex('jobId','jobId'); it.createIndex('photoId','photoId');
      d.createObjectStore('photos', {keyPath:'id'}).createIndex('jobId','jobId');
      const b = d.createObjectStore('backups', {keyPath:'id'}); b.createIndex('jobId','jobId');
      d.createObjectStore('rebuilds', {keyPath:'jobId'});
      d.createObjectStore('preStartPhotos', {keyPath:'id'}).createIndex('jobId','jobId');
    };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
  const now = Date.now() - 1000000;
  const c = new OffscreenCanvas(64, 48); const g = c.getContext('2d'); g.fillStyle = '#888'; g.fillRect(0,0,64,48);
  const blob = await c.convertToBlob({type:'image/jpeg'});
  const psBlobs = [];
  for (const [id, col] of [['ps1','#aa3333'],['ps2','#33aa33']]) {
    const cc = new OffscreenCanvas(64, 48); const gg = cc.getContext('2d'); gg.fillStyle = col; gg.fillRect(0,0,64,48);
    psBlobs.push([id, await cc.convertToBlob({type:'image/jpeg'}), (() => { const t = document.createElement('canvas'); t.width = 64; t.height = 48; t.getContext('2d').drawImage(cc, 0, 0); return t.toDataURL('image/jpeg', 0.7); })()]);
  }
  const tx = db.transaction(['jobs','rooms','items','photos','preStartPhotos'], 'readwrite');
  tx.objectStore('jobs').put({id:'job1', name:'Hicks', address:'Hicks house', date:'2026-12-28', createdAt: now, updatedAt: now});
  tx.objectStore('rooms').put({id:'roomK', jobId:'job1', name:'Kitchen', createdAt: now});
  tx.objectStore('photos').put({id:'p1', jobId:'job1', blob, thumb: (() => { const t = document.createElement('canvas'); t.width = 64; t.height = 48; t.getContext('2d').drawImage(c, 0, 0); return t.toDataURL('image/jpeg', 0.7); })(), createdAt: now});
  tx.objectStore('items').put({id:'i1', jobId:'job1', roomId:'roomK', photoId:'p1', photoIds:['p1'], name:'Fridge', description:'', category:'Appliances', quantity:1, usedValue:100, newValue:500, status:'done', createdAt: now});
  for (const [id, b2, th] of psBlobs) {
    tx.objectStore('preStartPhotos').put({id, jobId:'job1', blob:b2, thumb: th, createdAt: now, takenAt: now, note:''});
  }
  await new Promise((res) => { tx.oncomplete = res; });
  db.close();
  return true;
}
"""

DUMP = r"""
async () => {
  const db = await new Promise((res, rej) => { const r = indexedDB.open('room-inventory'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  const all = (s) => new Promise((res) => { if (!db.objectStoreNames.contains(s)) return res(null); const q = db.transaction(s).objectStore(s); const r = q.getAll(); r.onsuccess = () => res(r.result); });
  const ps = ((await all('preStartPhotos')) || []).map(p => ({id:p.id, jobId:p.jobId, note:p.note, roomId:p.roomId ?? null, conf:p.aiRoomConfidence ?? null, reason:p.aiRoomReason ?? null, src:p.roomSource ?? null, size:p.blob.size}));
  const out = {version: db.version, stores: Array.from(db.objectStoreNames), jobs: await all('jobs'), rooms: await all('rooms'), items: await all('items'), photos: (await all('photos')).map(p => p.id), preStart: ps};
  db.close(); return out;
}
"""

# Mock sorter: picks a room from the uploaded file name hint we stash in the caption ("note"), else first room.
def mock_sort(route):
    body = json.loads(route.request.post_data)
    rooms = body["rooms"]
    hint = (body.get("hint") or "").lower()
    pick = next((r for r in rooms if r["name"].lower() == hint), None)
    conf = "high"
    if not pick and hint.startswith("low:"):
        pick = next((r for r in rooms if r["name"].lower() == hint[4:]), None); conf = "low"
    if hint == "none":
        route.fulfill(json={"roomId": None, "confidence": "low", "reason": "mock: not in any room", "source": "mock"}); return
    if not pick:
        pick = rooms[0]
    route.fulfill(json={"roomId": pick["id"], "confidence": conf, "reason": "mock match", "source": "mock", "referencesUsed": sum(len(r.get("referenceThumbs") or []) for r in rooms)})

def set_note(page, idx, text):
    page.get_by_test_id("prestart-tile").nth(idx).click()
    page.get_by_test_id("prestart-viewer").wait_for()
    page.get_by_test_id("prestart-note-edit").click()
    page.get_by_test_id("prestart-note-input").fill(text)
    page.get_by_test_id("prestart-note-save").click()
    time.sleep(0.3)
    page.get_by_test_id("prestart-viewer-close").click(); time.sleep(0.3)

with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path="/usr/bin/google-chrome", headless=True)
    ctx = browser.new_context(viewport={"width": 412, "height": 900}, accept_downloads=True)
    page = ctx.new_page()
    page.on("pageerror", lambda e: print("PAGEERROR", e))
    page.route("**/api/sort-room", mock_sort)

    # --- API checks (real DocuSketch) ---
    api = ctx.request
    r = api.post(BASE + "/api/docusketch", data={"url": LINK})
    d = r.json()
    check("API: player link returns tour HICKS, Twylene", r.status == 200 and d.get("title") == "HICKS, Twylene", str(r.status))
    check("API: 2 floors, 15 grouped rooms from 32 stops", len(d["floors"]) == 2 and len(d["rooms"]) == 15 and d["shotCount"] == 32, f'{len(d["floors"])} {len(d["rooms"])} {d.get("shotCount")}')
    names = [x["displayName"] for x in d["rooms"]]
    check("API: same room name on different floors kept separate", "1st Floor - Bedroom" in names and "2nd Floor - Bedroom" in names and "1st Floor - Living Room" in names and "2nd Floor - Living room" in names, str(names))
    lr = next(x for x in d["rooms"] if x["displayName"] == "1st Floor - Living Room")
    check("API: multi-shot stops grouped (Living Room + #2 #3 #4)", [s["name"] for s in lr["shots"]] == ["Living Room", "Living Room #2", "Living Room #3", "Living Room #4"], str([s["name"] for s in lr["shots"]]))
    check("API: rooms carry public reference thumbnails", all(x["referenceThumbs"] and x["referenceThumbs"][0].startswith("https://img.docusketch.com/") for x in d["rooms"]))
    check("API: 1st floor plan Sketch image present, 2nd floor none", bool(d["floors"][0]["floorPlanUrl"]) and d["floors"][1]["floorPlanUrl"] is None, str(d["floors"]))
    r2 = api.get(BASE + "/api/docusketch?url=https://app.docusketch.com/portal/tour/RdBfDDKR")
    check("API: portal/tour link works via GET", r2.status == 200 and len(r2.json()["rooms"]) == 15)
    check("API: foreign host rejected", api.post(BASE + "/api/docusketch", data={"url": "https://evil.example/player/RdBfDDKR"}).status == 400)
    check("API: path traversal / junk rejected", api.get(BASE + "/api/docusketch?url=..%2F..%2Fetc").status == 400)
    check("API: unknown tour -> 404", api.get(BASE + "/api/docusketch?url=QqQqQqQq").status == 404)

    # --- Upgrade from v4 keeps data ---
    page.goto(BASE + "/manifest.webmanifest")
    page.evaluate("indexedDB.deleteDatabase('room-inventory')")
    page.evaluate(SEED_V4)
    page.evaluate("localStorage.setItem('ri.current', JSON.stringify({jobId:'job1', roomId:null}))")
    before = page.evaluate(DUMP)
    page.goto(BASE + "/")
    page.get_by_test_id("tab-list").wait_for(); time.sleep(1.5)
    up = page.evaluate(DUMP)
    check("v4 DB upgraded to v6", before["version"] == 4 and up["version"] == 6, f'{before["version"]} -> {up["version"]}')
    check("upgrade keeps jobs, rooms, items, photos, Pre-Start photos", len(up["jobs"]) == 1 and len(up["rooms"]) == 1 and len(up["items"]) == 1 and up["photos"] == ["p1"] and len(up["preStart"]) == 2, str({k: len(up[k]) for k in ["jobs","rooms","items","photos","preStart"]}))

    # --- Import DocuSketch link from the job header ---
    page.get_by_test_id("tab-list").click(); time.sleep(0.5)
    check("DocuSketch input on job header", page.get_by_test_id("docusketch-url").first.is_visible())
    page.get_by_test_id("docusketch-url").first.fill("https://example.com/not-docusketch")
    page.get_by_test_id("docusketch-import").first.click(); time.sleep(1)
    check("invalid link shows an error", page.get_by_test_id("docusketch-error").count() >= 1)
    page.get_by_test_id("docusketch-url").first.fill(LINK)
    page.get_by_test_id("docusketch-import").first.click()
    page.get_by_test_id("docusketch-summary").first.wait_for(timeout=30000); time.sleep(0.8)
    d = page.evaluate(DUMP)
    rooms = sorted([x for x in d["rooms"] if x["jobId"] == "job1"], key=lambda x: x["createdAt"])
    rnames = [x["name"] for x in rooms]
    check("import adds DocuSketch rooms (existing 'Kitchen' linked, 14 added -> 15)", len(rooms) == 15 and "Kitchen" in rnames and "2nd Floor - Kitchen" not in rnames, str(rnames))
    check("existing room keeps its item", d["items"][0]["roomId"] == "roomK" and any(x["id"] == "roomK" and x.get("docuSketchKey") for x in rooms))
    job = d["jobs"][0]
    check("job stores docuSketchUrl + floors", job.get("docuSketchUrl") == LINK and len(job.get("docuSketchFloors") or []) == 2, str(job.get("docuSketchUrl")))
    check("rooms store reference thumbnails", sum(1 for x in rooms if x.get("referenceThumbs")) == 15)
    summ = page.get_by_test_id("docusketch-summary").first.inner_text()
    check("summary shows tour title and floors", "HICKS, Twylene" in summ and "1st Floor" in summ and "2nd Floor" in summ, summ.replace("\n", " | "))
    page.screenshot(path=OUT + "/01-job-header-docusketch.png", full_page=True)

    # re-sync doesn't duplicate
    page.get_by_role("button", name="Re-sync").first.click(); time.sleep(3)
    d = page.evaluate(DUMP)
    check("re-sync keeps 15 rooms (no duplicates)", len([x for x in d["rooms"] if x["jobId"] == "job1"]) == 15, str(len(d["rooms"])))

    # --- Pre-Start photos ---
    page.get_by_test_id("open-prestart").click()
    page.get_by_test_id("prestart-view").wait_for()
    files = [
        FX + "/crop_p2_16_Kitchen_1.jpg",
        FX + "/crop_p1_12_Bedroom_1.jpg",
        FX + "/crop_p2_27_Bedroom_1.jpg",
        FX + "/crop_p1_04_Utility_Room_1.jpg",
    ]
    page.get_by_test_id("prestart-import-input").set_input_files(files)
    page.wait_for_function("document.querySelectorAll('[data-testid=prestart-tile]').length === 6", timeout=30000)
    def wait_sorted(pred, timeout=40):
        t0 = time.time()
        while time.time() - t0 < timeout:
            dd = page.evaluate(DUMP)
            if pred(dd["preStart"]):
                return dd
            time.sleep(0.5)
        return page.evaluate(DUMP)
    d = wait_sorted(lambda ps: len(ps) == 6 and all(p["src"] == "ai" for p in ps))
    check("newly imported photos auto-sorted in background (DocuSketch job)", len(d["preStart"]) == 6 and all(p["roomId"] and p["src"] == "ai" for p in d["preStart"]), str([(p["roomId"], p["src"]) for p in d["preStart"]]))

    # Bulk manual move to Unsorted
    page.get_by_test_id("prestart-select-mode").click()
    page.get_by_test_id("prestart-select-all").click()
    page.get_by_test_id("prestart-move-room").click()
    page.locator('[data-testid=room-pick-option][data-room-id=none]').click(); time.sleep(0.8)
    d = page.evaluate(DUMP)
    check("bulk 'Move to room' -> Unsorted marks manual", all(p["roomId"] is None and p["src"] == "manual" for p in d["preStart"]), str([(p["roomId"], p["src"]) for p in d["preStart"]]))

    page.get_by_test_id("prestart-autosort").click()
    time.sleep(3)
    d = page.evaluate(DUMP)
    check("'Auto-sort rooms' keeps manual placements", all(p["src"] == "manual" and p["roomId"] is None for p in d["preStart"]), str([(p["roomId"], p["src"]) for p in d["preStart"]]))

    # Two more photos: background auto-sort should sort them but leave the manual ones alone.
    page.get_by_test_id("prestart-import-input").set_input_files([FX + "/crop_p2_30_Bathroom_1.jpg", FX + "/crop_p2_31_Sunroom_1.jpg"])
    page.wait_for_function("document.querySelectorAll('[data-testid=prestart-tile]').length === 8", timeout=30000)
    d = wait_sorted(lambda ps: len(ps) == 8 and sum(1 for p in ps if p["src"] == "ai") == 2)
    auto = [p for p in d["preStart"] if p["src"] == "ai"]
    manual = [p for p in d["preStart"] if p["src"] == "manual"]
    check("background auto-sort assigned the 2 new photos (AI)", len(auto) == 2 and all(p["roomId"] for p in auto), str([(p["roomId"], p["src"]) for p in d["preStart"]]))
    check("background auto-sort left the 6 manual photos unsorted", len(manual) == 6 and all(p["roomId"] is None for p in manual))

    badges = page.get_by_test_id("prestart-room-badge").all_inner_texts()
    check("tiles show room badges", len(badges) == 8 and any(b.strip() != "Unsorted" for b in badges), str(badges))
    page.screenshot(path=OUT + "/02-prestart-rooms.png", full_page=True)

    # Filter chips
    chips = page.get_by_test_id("prestart-room-chip")
    check("room filter chips shown", chips.count() >= 3, str(chips.count()))
    page.locator('[data-testid=prestart-room-chip][data-room-id=unsorted]').click(); time.sleep(0.4)
    n_uns = page.get_by_test_id("prestart-tile").count()
    d = page.evaluate(DUMP)
    check("Unsorted filter shows only unsorted photos", n_uns == sum(1 for p in d["preStart"] if not p["roomId"]), f"{n_uns}")
    page.locator('[data-testid=prestart-room-chip][data-room-id=all]').click(); time.sleep(0.4)
    check("All filter shows all 8", page.get_by_test_id("prestart-tile").count() == 8)

    # Manual reassignment in viewer
    page.get_by_test_id("prestart-tile").nth(0).click()
    page.get_by_test_id("prestart-viewer").wait_for()
    page.get_by_test_id("prestart-change-room").click()
    target = [x for x in d["rooms"] if x["name"] == "2nd Floor - Sunroom"][0]["id"]
    page.locator(f'[data-testid=room-pick-option][data-room-id="{target}"]').click(); time.sleep(0.6)
    check("viewer shows reassigned room", "2nd Floor - Sunroom" in page.get_by_test_id("prestart-viewer-room").inner_text(), page.get_by_test_id("prestart-viewer-room").inner_text())
    page.screenshot(path=OUT + "/03-viewer-room.png")
    page.get_by_test_id("prestart-viewer-close").click(); time.sleep(0.3)
    d = page.evaluate(DUMP)
    check("manual reassignment saved", sum(1 for p in d["preStart"] if p["roomId"] == target and p["src"] == "manual") >= 1)

    # Group toggle
    check("group by room toggle present", page.get_by_test_id("prestart-group-toggle").count() == 1)

    # ZIP grouped by room
    with page.expect_download() as dl:
        page.get_by_test_id("prestart-zip").click()
    names = zipfile.ZipFile(dl.value.path()).namelist()
    check("Pre-Start ZIP groups into Pre-Start/<Room>/ and Pre-Start/Unsorted/", len(names) == 8 and all(n.count("/") == 2 for n in names) and any("/Unsorted/" in n for n in names) and any("/2nd-Floor-Sunroom/" in n for n in names), str(names))
    page.get_by_test_id("prestart-back").click(); time.sleep(0.5)

    # job photos ZIP
    page.get_by_test_id("open-photos").click(); time.sleep(0.6)
    with page.expect_download() as dl:
        page.get_by_test_id("photos-zip").click()
    names = zipfile.ZipFile(dl.value.path()).namelist()
    check("job Photos ZIP: Pre-Start/<Room>/ folders", any(n.startswith("Pre-Start/") and n.count("/") == 2 for n in names), str(names))
    page.get_by_role("button", name="Back", exact=True).click(); time.sleep(0.4)

    # PDF
    page.get_by_test_id("tab-list").click(); time.sleep(0.5)
    with page.expect_download() as dl:
        page.get_by_test_id("export-pdf").click()
    pdf = dl.value.path()
    txt = subprocess.run(["pdftotext", "-layout", pdf, "-"], capture_output=True, text=True).stdout
    check("PDF Pre-Start section labels rooms", "Pre-Start Jobsite Photos" in txt and "2nd Floor - Sunroom" in txt and "Unsorted" in txt, txt[-900:].replace("\n", " | "))
    subprocess.run(["pdftoppm", "-r", "50", "-png", pdf, OUT + "/pdf"])

    # persistence
    page.reload(); page.get_by_test_id("tab-list").wait_for(); time.sleep(1.5)
    d = page.evaluate(DUMP)
    check("rooms + assignments persist after reload", len(d["rooms"]) == 15 and any(p["roomId"] == target for p in d["preStart"]) and d["jobs"][0].get("docuSketchTourId") == "RdBfDDKR")

    # Real AI sort through the UI (unroute mock), on the two AI photos after resetting? Just call API via page fetch with references
    page.unroute("**/api/sort-room")

    ok = sum(1 for _, c in results if c)
    print(f"\n{ok}/{len(results)} passed")
    browser.close()
