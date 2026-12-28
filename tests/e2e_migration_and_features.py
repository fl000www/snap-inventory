import json, sys, time, zipfile, io, os
from playwright.sync_api import sync_playwright, expect

BASE = os.environ.get("BASE", "http://localhost:3123")
results = []
def check(name, cond, detail=""):
    results.append((name, bool(cond), detail))
    print(("PASS " if cond else "FAIL ") + name + (f" -- {detail}" if detail else ""), flush=True)

SEED_V1 = r"""
async () => {
  const mk = async (color) => {
    const c = new OffscreenCanvas(640, 480); const g = c.getContext('2d'); g.fillStyle = color; g.fillRect(0,0,640,480);
    const blob = await c.convertToBlob({type:'image/jpeg', quality:0.8});
    const t = document.createElement('canvas'); t.width=64; t.height=48; const tg=t.getContext('2d'); tg.fillStyle=color; tg.fillRect(0,0,64,48);
    return {blob, thumb: t.toDataURL('image/jpeg', 0.7)};
  };
  const db = await new Promise((res, rej) => {
    const r = indexedDB.open('room-inventory', 1);
    r.onupgradeneeded = () => {
      const d = r.result;
      d.createObjectStore('jobs', {keyPath:'id'});
      d.createObjectStore('rooms', {keyPath:'id'}).createIndex('jobId','jobId');
      const it = d.createObjectStore('items', {keyPath:'id'}); it.createIndex('jobId','jobId'); it.createIndex('photoId','photoId');
      d.createObjectStore('photos', {keyPath:'id'}).createIndex('jobId','jobId');
    };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
  const p1 = await mk('#c08040'), p2 = await mk('#4080c0');
  const now = Date.now() - 100000;
  const tx = db.transaction(['jobs','rooms','items','photos'], 'readwrite');
  tx.objectStore('jobs').put({id:'job1', name:'Smith Residence', address:'1 Test St', date:'2026-12-08', createdAt: now, updatedAt: now});
  tx.objectStore('rooms').put({id:'room1', jobId:'job1', name:'Kitchen', createdAt: now});
  tx.objectStore('photos').put({id:'ph1', jobId:'job1', blob:p1.blob, thumb:p1.thumb, createdAt: now});
  tx.objectStore('photos').put({id:'ph2', jobId:'job1', blob:p2.blob, thumb:p2.thumb, createdAt: now+1});
  const base = {jobId:'job1', description:'seed', category:'Furniture', quantity:1, status:'done', aiSource:'openai'};
  tx.objectStore('items').put({...base, id:'it1', roomId:'room1', photoId:'ph1', name:'Leather sofa', usedValue:400, newValue:1200, createdAt: now});
  tx.objectStore('items').put({...base, id:'it2', roomId:'room1', photoId:'ph1', name:'Throw pillow', quantity:3, usedValue:5, newValue:25, createdAt: now+1});
  tx.objectStore('items').put({...base, id:'it3', roomId:null, photoId:'ph2', name:'Alphabet wall art', usedValue:30, newValue:80, createdAt: now+2});
  tx.objectStore('items').put({...base, id:'it4', roomId:null, photoId:null, name:'Manual item', usedValue:10, newValue:20, createdAt: now+3});
  await new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = () => rej(tx.error); });
  db.close();
  localStorage.setItem('ri.current', JSON.stringify({jobId:'job1', roomId:null}));
  return 'seeded';
}
"""

DUMP = r"""
async () => {
  const db = await new Promise((res, rej) => { const r = indexedDB.open('room-inventory'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  const all = (s) => new Promise((res) => { const q = db.transaction(s).objectStore(s).getAll(); q.onsuccess = () => res(q.result); });
  const out = {version: db.version, jobs: await all('jobs'), rooms: await all('rooms'), items: await all('items'), photos: (await all('photos')).map(p => ({id:p.id, size:p.blob && p.blob.size, thumb: p.thumb}))};
  db.close();
  out.items = out.items.map(({...i}) => i);
  return out;
}
"""

COLOR = r"""
async (thumb) => { const img = new Image(); img.src = thumb; await img.decode(); const c = document.createElement('canvas'); c.width=1;c.height=1; const g=c.getContext('2d'); g.drawImage(img,0,0,1,1); return Array.from(g.getImageData(0,0,1,1).data).slice(0,3); }
"""

with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path="/usr/bin/google-chrome", headless=True)
    ctx = browser.new_context(viewport={"width": 412, "height": 900}, accept_downloads=True)
    page = ctx.new_page()
    page.on("pageerror", lambda e: print("PAGEERROR", e))

    # 1. Seed an old-format (v1) database, exactly as the live app stores it today.
    page.goto(BASE + "/manifest.webmanifest")
    print(page.evaluate(SEED_V1))
    before = page.evaluate(DUMP)
    check("seed is v1", before["version"] == 1, str(before["version"]))

    # 2. Load the new app: it upgrades to v2.
    page.goto(BASE + "/")
    page.get_by_test_id("tab-list").wait_for()
    time.sleep(1.5)
    after = page.evaluate(DUMP)
    check("db upgraded (v2+)", after["version"] >= 2, str(after["version"]))
    check("jobs preserved", after["jobs"] == before["jobs"])
    check("rooms preserved", after["rooms"] == before["rooms"])
    check("photos preserved", [(p["id"], p["size"], p["thumb"]) for p in after["photos"]] == [(p["id"], p["size"], p["thumb"]) for p in before["photos"]])
    bi = {i["id"]: i for i in before["items"]}
    ok = len(after["items"]) == len(before["items"])
    for i in after["items"]:
        o = bi.get(i["id"])
        if not o: ok = False; continue
        rest = {k: v for k, v in i.items() if k != "photoIds"}
        if rest != o: ok = False; print("DIFF", o, rest)
        if i.get("photoIds") != ([o["photoId"]] if o["photoId"] else []): ok = False; print("BAD photoIds", i)
    check("items preserved + photoIds added (photoId kept)", ok)

    # 3. Job screen buttons
    page.get_by_test_id("tab-list").click()
    for tid in ["open-photos", "job-import", "include-prices", "export-pdf", "export-csv", "export-xlsx", "select-mode"]:
        check(f"button {tid} renders", page.get_by_test_id(tid).count() > 0)
    page.screenshot(path="01-list.png", full_page=True)

    # 4. Existing exports still work with prices on
    with page.expect_download() as d:
        page.get_by_test_id("export-csv").click()
    csv = open(d.value.path(), encoding="utf-8-sig").read()
    check("CSV with prices has price columns", "Used value / unit (CAD)" in csv and "400" in csv, csv.splitlines()[0])
    with page.expect_download() as d:
        page.get_by_test_id("export-pdf").click()
    check("PDF export works", os.path.getsize(d.value.path()) > 5000)
    with page.expect_download() as d:
        page.get_by_test_id("export-xlsx").click()
    check("XLSX export works", os.path.getsize(d.value.path()) > 3000)

    # 5. Gallery
    page.get_by_test_id("open-photos").click()
    page.get_by_test_id("photos-gallery").wait_for()
    tiles = page.get_by_test_id("photo-tile").count()
    check("gallery shows 2 photos (shared photo de-duped)", tiles == 2, str(tiles))
    page.screenshot(path="02-gallery.png")
    page.get_by_test_id("photo-tile").first.click()
    page.get_by_test_id("photo-viewer").wait_for()
    check("viewer counter 1 / 2", page.get_by_test_id("photo-counter").inner_text().strip() == "1 / 2", page.get_by_test_id("photo-counter").inner_text())
    cap = page.get_by_test_id("photo-caption").inner_text()
    check("caption has room, item, price", "Kitchen" in cap and "Leather sofa" in cap and "$400" in cap, cap.replace("\n", " | "))
    page.screenshot(path="03-viewer.png")
    page.keyboard.press("ArrowRight")
    check("keyboard next -> 2 / 2", page.get_by_test_id("photo-counter").inner_text().strip() == "2 / 2")
    page.keyboard.press("ArrowLeft")
    page.get_by_test_id("photo-next").click()
    check("arrow next -> 2 / 2", page.get_by_test_id("photo-counter").inner_text().strip() == "2 / 2")
    page.keyboard.press("Escape")
    with page.expect_download() as d:
        page.get_by_test_id("photos-zip").click()
    z = zipfile.ZipFile(d.value.path())
    names = z.namelist()
    check("zip names", names == ["001_Kitchen_Leather-sofa.jpg", "002_NoRoom_Alphabet-wall-art.jpg"], str(names))
    check("zip entries are JPEGs", all(z.read(n)[:2] == b"\xff\xd8" for n in names))
    page.keyboard.press("Escape")
    if page.get_by_test_id("photos-gallery").count():
        page.get_by_role("button", name="Back").click()

    # 6. Prices toggle off -> exports omit prices
    page.get_by_test_id("include-prices").click()
    time.sleep(0.3)
    with page.expect_download() as d:
        page.get_by_test_id("export-csv").click()
    csv2 = open(d.value.path(), encoding="utf-8-sig").read()
    check("CSV without prices", "CAD" not in csv2 and "400" not in csv2, csv2.splitlines()[0])
    with page.expect_download() as d:
        page.get_by_test_id("export-pdf").click()
    check("PDF without prices exports", os.path.getsize(d.value.path()) > 5000)
    with page.expect_download() as d:
        page.get_by_test_id("export-xlsx").click()
    xz = zipfile.ZipFile(d.value.path())
    sheet = xz.read("xl/worksheets/sheet1.xml").decode()
    shared = xz.read("xl/sharedStrings.xml").decode() if "xl/sharedStrings.xml" in xz.namelist() else ""
    check("XLSX without prices", "CAD" not in sheet + shared and "<c r=\"F6\"" not in sheet and ("Qty" in sheet + shared), sheet[:200])
    page.screenshot(path="04-no-prices.png", full_page=True)
    check("list hides $ when prices off", "$400" not in page.inner_text("main"))
    page.get_by_test_id("include-prices").click()
    time.sleep(0.3)

    # 7. Import from camera roll (EXIF ordering, progress, mock AI = one item per photo)
    analyze_bodies = []
    def on_req(req):
        if req.url.endswith("/api/analyze") and req.method == "POST":
            analyze_bodies.append(json.loads(req.post_data))
    page.on("request", on_req)
    page.get_by_test_id("job-import-input").set_input_files(["a_red.jpg", "b_green.jpg", "c_blue.jpg"])
    time.sleep(0.3)
    try:
        page.get_by_test_id("batch-progress").wait_for(timeout=5000)
        check("progress shown", True, page.get_by_test_id("batch-progress").inner_text())
    except Exception as e:
        check("progress shown", False, str(e))
    page.wait_for_function("() => !document.querySelector('[data-testid=batch-progress]') && !document.querySelector('[data-testid=job-import]').disabled && document.querySelectorAll('[data-testid=item-row][data-status=pending],[data-testid=item-row][data-status=analyzing]').length === 0", polling=500, timeout=60000)
    st = page.evaluate(DUMP)
    new = sorted([i for i in st["items"] if i["id"] not in bi], key=lambda i: i["createdAt"])
    check("3 imported lines", len(new) == 3, str(len(new)))
    thumbs = {p["id"]: p["thumb"] for p in st["photos"]}
    cols = [page.evaluate(COLOR, thumbs[i["photoId"]]) for i in new]
    order = ["green" if c[1] > 150 else "blue" if c[2] > 150 else "red" for c in cols]
    check("imported in EXIF order (green, blue, red)", order == ["green", "blue", "red"], f"{order} {cols}")
    check("candidates sent for merge check", any(b.get("candidates") for b in analyze_bodies), str([len(b.get("candidates") or []) for b in analyze_bodies]))
    check("candidates include thumbs", any(c.get("thumb") for b in analyze_bodies for c in (b.get("candidates") or [])))

    # 8. AI says "same item" -> photo attached to existing line
    target = new[-1]
    def same_handler(route):
        body = json.loads(route.request.post_data)
        cands = body.get("candidates") or []
        route.fulfill(json=dict(items=[dict(name="Dup", description="", quantity=1, category="Other", estimatedUsedValueCad=1, estimatedNewPriceCad=2)], sameAsId=cands[0]["id"] if cands else None, source="mock", model="demo"))
    page.route("**/api/analyze", same_handler)
    page.get_by_test_id("job-import-input").set_input_files(["d_gray.jpg"])
    time.sleep(1)
    page.wait_for_function("() => !document.querySelector('[data-testid=batch-progress]') && !document.querySelector('[data-testid=job-import]').disabled && document.querySelectorAll('[data-testid=item-row][data-status=pending],[data-testid=item-row][data-status=analyzing]').length === 0", polling=500, timeout=30000)
    st = page.evaluate(DUMP)
    t = next(i for i in st["items"] if i["id"] == target["id"])
    check("sameAsId merges photo into existing item", len(t["photoIds"]) == 2 and len(st["items"]) == 7, f"{t['photoIds']} items={len(st['items'])}")
    page.unroute("**/api/analyze")

    # 9. Split that photo back out
    page.locator("[data-testid=item-row]:has([data-testid=photo-count])").first.click()
    page.get_by_test_id("item-photos").wait_for()
    page.screenshot(path="05-item-multi.png")
    page.get_by_role("button", name="Photo 2 of 2").click()
    page.get_by_test_id("split-photo").click()
    time.sleep(0.5)
    st = page.evaluate(DUMP)
    t2 = next(i for i in st["items"] if i["id"] == t["id"])
    check("split photo out", len(t2["photoIds"]) == 1 and len(st["items"]) == 8, f"{t2['photoIds']} items={len(st['items'])}")
    page.keyboard.press("Escape")
    page.wait_for_function("() => !document.querySelector('[data-testid=batch-progress]') && !document.querySelector('[data-testid=job-import]').disabled && document.querySelectorAll('[data-testid=item-row][data-status=pending],[data-testid=item-row][data-status=analyzing]').length === 0", polling=500, timeout=30000)
    time.sleep(0.5)

    # 10. Multi-select merge
    page.get_by_test_id("select-mode").click()
    rows = page.get_by_test_id("item-row")
    rows.nth(4).click(); rows.nth(5).click()
    page.get_by_test_id("merge-selected").click()
    page.get_by_role("button", name="Merge", exact=True).last.click()
    time.sleep(0.6)
    st = page.evaluate(DUMP)
    check("multi-select merge", len(st["items"]) == 7 and any(len(i.get("photoIds", [])) == 2 for i in st["items"]), f"items={len(st['items'])}")
    page.screenshot(path="06-after-merge.png", full_page=True)

    # 11. Merge into (editor)
    page.get_by_test_id("item-row").nth(3).click()
    sel = page.get_by_test_id("merge-into-select")
    sel.select_option(index=1)
    page.get_by_test_id("merge-into").click()
    time.sleep(0.6)
    st = page.evaluate(DUMP)
    check("merge into another item", len(st["items"]) == 6, f"items={len(st['items'])}")

    # 12. Clear all prices
    page.get_by_test_id("price-options").click()
    page.get_by_test_id("clear-prices").click()
    page.get_by_role("button", name="Clear prices").click()
    time.sleep(0.6)
    st = page.evaluate(DUMP)
    check("clear all prices", all(i["usedValue"] is None and i["newValue"] is None for i in st["items"]) and len(st["photos"]) == 6, f"photos={len(st['photos'])}")

    # 13. Home screen import button + reload keeps data
    page.get_by_test_id("tab-shoot").click()
    check("home import button", page.get_by_test_id("gallery-import").count() == 1)
    page.screenshot(path="07-home.png")
    page.reload()
    page.get_by_test_id("tab-list").wait_for()
    time.sleep(1)
    st2 = page.evaluate(DUMP)
    check("data survives reload", len(st2["items"]) == 6 and st2["version"] >= 2)
    browser.close()

fails = [r for r in results if not r[1]]
print(f"\n{len(results)-len(fails)}/{len(results)} passed")
sys.exit(1 if fails else 0)
