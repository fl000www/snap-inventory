import json, sys, time, zipfile, os
from playwright.sync_api import sync_playwright

BASE = os.environ.get("BASE", "http://localhost:3127")
results = []
def check(name, cond, detail=""):
    results.append((name, bool(cond)))
    print(("PASS " if cond else "FAIL ") + name + (f" -- {detail}" if detail else ""), flush=True)

SEED = r"""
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
  const cols = {p1:'#c08040', p2:'#d09050', p3:'#4080c0', p4:'#40c080', p5:'#8040c0'};
  const made = {};
  for (const id of Object.keys(cols)) made[id] = await mk(cols[id]);
  const tx = db.transaction(['jobs','rooms','items','photos'], 'readwrite');
  const now = Date.now() - 1000000;
  tx.objectStore('jobs').put({id:'job1', name:'Smith Residence', address:'1 Test St', date:'2026-12-08', createdAt: now, updatedAt: now});
  tx.objectStore('jobs').put({id:'job2', name:'Jones Basement', address:'', date:'2026-12-07', createdAt: now+10, updatedAt: now+10, includePrices:false});
  tx.objectStore('rooms').put({id:'room1', jobId:'job1', name:'Living room', createdAt: now});
  let k = 0;
  for (const [id, job] of [['p1','job1'],['p2','job1'],['p3','job1'],['p4','job1'],['p5','job2']]) {
    const p = made[id];
    tx.objectStore('photos').put({id, jobId:job, blob:p.blob, thumb:p.thumb, createdAt: now + (++k)*1000});
  }
  const base = {description:'seed', category:'Furniture', quantity:1, status:'done', aiSource:'openai'};
  // Sofa photographed twice (p1, p2) -> two lines (duplicate)
  tx.objectStore('items').put({...base, id:'i1', jobId:'job1', roomId:'room1', photoId:'p1', name:'Leather sofa', usedValue:400, newValue:1200, createdAt: now+1000});
  tx.objectStore('items').put({...base, id:'i2', jobId:'job1', roomId:'room1', photoId:'p2', name:'Brown sofa', usedValue:380, newValue:1200, createdAt: now+2000});
  // Cluttered photo p3 -> old AI listed center TV + background lamp
  tx.objectStore('items').put({...base, id:'i3', jobId:'job1', roomId:null, photoId:'p3', name:'Flat-screen TV', usedValue:250, newValue:749, createdAt: now+3000});
  tx.objectStore('items').put({...base, id:'i4', jobId:'job1', roomId:null, photoId:'p3', name:'Floor lamp', usedValue:20, newValue:90, createdAt: now+3001});
  // Hand-edited item
  tx.objectStore('items').put({...base, id:'i5', jobId:'job1', roomId:'room1', photoId:'p4', name:'Grandma rocking chair', usedValue:150, newValue:600, edited:true, createdAt: now+4000});
  // Other job
  tx.objectStore('items').put({...base, id:'i6', jobId:'job2', roomId:null, photoId:'p5', name:'Chest freezer', usedValue:120, newValue:449, createdAt: now+5000});
  await new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = () => rej(tx.error); });
  db.close();
  localStorage.setItem('ri.current', JSON.stringify({jobId:'job1', roomId:null}));
}
"""
DUMP = r"""
async () => {
  const db = await new Promise((res, rej) => { const r = indexedDB.open('room-inventory'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  const all = (s) => new Promise((res) => { if (!db.objectStoreNames.contains(s)) return res(null); const q = db.transaction(s).objectStore(s); const r = q.getAll(); r.onsuccess = () => res(r.result); });
  const photos = (await all('photos')).map(p => ({id:p.id, jobId:p.jobId, size:p.blob.size, createdAt:p.createdAt}));
  const out = {version: db.version, stores: Array.from(db.objectStoreNames), jobs: await all('jobs'), rooms: await all('rooms'), items: await all('items'), photos, backups: await all('backups'), rebuilds: await all('rebuilds')};
  db.close(); return out;
}
"""

def photos_of_items(items):
    s = set()
    for i in items:
        for p in (i.get("photoIds") or ([i["photoId"]] if i.get("photoId") else [])): s.add(p)
    return s

def center_mock(route):
    """Simulate the new prompt: center subject only; sameAsId if a candidate is the sofa and photo is sofa."""
    if route.request.method != "POST" or not route.request.post_data:
        return route.continue_()
    body = json.loads(route.request.post_data)
    img = body["image"]
    # decode tiny: use color via data url length? Use the image bytes' pixel: simpler, hash by length is unreliable.
    import base64, io
    from PIL import Image
    im = Image.open(io.BytesIO(base64.b64decode(img.split(",",1)[1]))).convert("RGB")
    r,g,b = im.getpixel((im.width//2, im.height//2))
    if r > 150 and b < 120: name = "Leather sofa"
    elif b > 150 and r < 120: name = "Flat-screen TV"
    elif g > 150: name = "Rocking chair"
    else: name = "Chest freezer"
    cands = body.get("candidates") or []
    same = next((c["id"] for c in cands if c["name"] == name), None)
    route.fulfill(json={"items":[{"name":name,"description":"center subject","quantity":1,"category":"Furniture","estimatedUsedValueCad":300,"estimatedNewPriceCad":900}], "sameAsId": same, "source":"openai","model":"gpt-4.1-mini"})

with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path="/usr/bin/google-chrome", headless=True)
    ctx = browser.new_context(viewport={"width": 412, "height": 900}, accept_downloads=True)
    page = ctx.new_page()
    page.on("pageerror", lambda e: print("PAGEERROR", e))
    page.route("**/api/analyze", center_mock)
    page.goto(BASE + "/manifest.webmanifest")
    page.evaluate(SEED)
    before = page.evaluate(DUMP)
    page.goto(BASE + "/")
    page.get_by_test_id("tab-list").wait_for()
    time.sleep(1.5)
    up = page.evaluate(DUMP)
    check("v1 -> current upgrade", up["version"] >= 3 and "backups" in up["stores"] and "rebuilds" in up["stores"], str(up["stores"]))
    strip = lambda its: sorted([{k:v for k,v in i.items() if k!="photoIds"} for i in its], key=lambda i:i["id"])
    check("upgrade keeps jobs/rooms/items/photos", up["jobs"]==before["jobs"] and up["rooms"]==before["rooms"] and up["photos"]==before["photos"] and strip(up["items"])==strip(before["items"]))


    page.get_by_test_id("tab-list").click()
    time.sleep(0.5)
    rows = page.get_by_test_id("item-row")
    check("list shows all 5 job1 lines", rows.count() == 5, str(rows.count()))
    badges = page.get_by_test_id("disposition-badge")
    labels = [badges.nth(k).inner_text() for k in range(badges.count())]
    check("old items (no disposition) read as Disposed", len(labels) == 5 and all(l == "Disposed" for l in labels), str(labels))
    f = page.get_by_test_id("disposition-filter").inner_text()
    check("filter counts All 5 / Disposed 5 / Saved 0", "(5)" in f and "(0)" in f, f.replace("\n"," "))

    # Tap badge on "Leather sofa" -> Saved
    sofa = rows.filter(has_text="Leather sofa")
    sofa.get_by_test_id("disposition-badge").click()
    time.sleep(0.6)
    d = page.evaluate(DUMP)
    i1 = next(i for i in d["items"] if i["id"] == "i1")
    check("tap badge marks Saved (stored)", i1.get("disposition") == "saved")
    untouched = [i for i in d["items"] if i["id"] != "i1"]
    check("other items untouched (no disposition written)", all("disposition" not in i for i in untouched) and strip(untouched) == strip([b for b in before["items"] if b["id"] != "i1"]))
    check("badge shows Saved", sofa.get_by_test_id("disposition-badge").inner_text() == "Saved")
    check("no editor opened by badge tap", page.get_by_test_id("disposition-control").count() == 0)
    f = page.get_by_test_id("disposition-filter").inner_text()
    check("filter counts All 5 / Disposed 4 / Saved 1", "(4)" in f and "(1)" in f, f.replace("\n"," "))
    page.get_by_test_id("disposition-filter-saved").click(); time.sleep(0.3)
    check("Saved filter shows 1 line", page.get_by_test_id("item-row").count() == 1)
    page.get_by_test_id("disposition-filter-disposed").click(); time.sleep(0.3)
    check("Disposed filter shows 4 lines", page.get_by_test_id("item-row").count() == 4)
    page.get_by_test_id("disposition-filter-all").click(); time.sleep(0.3)

    # Editor segmented control: Floor lamp -> Saved
    page.get_by_test_id("item-row").filter(has_text="Floor lamp").get_by_text("1 ×", exact=False).first.click()
    page.get_by_test_id("disposition-control").wait_for(state="attached")
    check("editor shows Disposed selected", page.get_by_test_id("disposition-disposed").get_attribute("aria-checked") == "true")
    page.get_by_test_id("disposition-saved").click()
    page.get_by_role("button", name="Save", exact=True).click()
    time.sleep(0.6)
    d = page.evaluate(DUMP)
    check("editor segmented control saves disposition", next(i for i in d["items"] if i["id"] == "i4").get("disposition") == "saved")

    # Select mode bulk
    page.get_by_test_id("select-mode").click()
    page.get_by_test_id("item-row").filter(has_text="Brown sofa").click()
    page.get_by_test_id("item-row").filter(has_text="Flat-screen TV").click()
    page.get_by_test_id("bulk-mark-saved").click()
    time.sleep(0.6)
    d = page.evaluate(DUMP)
    disp = {i["id"]: i.get("disposition", "disposed") for i in d["items"]}
    check("bulk Mark as saved", disp["i2"] == "saved" and disp["i3"] == "saved", str(disp))
    page.get_by_test_id("select-mode").click()
    page.get_by_test_id("item-row").filter(has_text="Flat-screen TV").click()
    page.get_by_test_id("bulk-mark-disposed").click()
    time.sleep(0.6)
    d = page.evaluate(DUMP)
    disp = {i["id"]: i.get("disposition", "disposed") for i in d["items"]}
    check("bulk Mark as disposed", disp["i3"] == "disposed", str(disp))
    # Expected saved: i1 Leather sofa, i2 Brown sofa, i4 Floor lamp; disposed: i3 TV, i5 rocking chair

    # Reload persistence
    page.reload(); page.get_by_test_id("tab-list").click(); time.sleep(1.2)
    saved_badges = page.locator('[data-testid="disposition-badge"][data-disposition="saved"]').count()
    check("disposition persists after reload", saved_badges == 3, str(saved_badges))

    # Gallery captions
    page.get_by_role("button", name="Photos", exact=True).first.click()
    time.sleep(0.8)
    gsaved = page.get_by_test_id("saved-badge").count()
    check("gallery tiles show Saved badge", gsaved >= 3, str(gsaved))
    page.screenshot(path="d1-gallery.png")
    page.keyboard.press("Escape")

    # Exports
    def export(kind):
        with page.expect_download() as dl:
            page.get_by_test_id("export-" + kind).click()
        return dl.value.path()
    import subprocess
    page.get_by_test_id("tab-list").click(); time.sleep(0.5)
    csv_text = open(export("csv"), encoding="utf-8-sig").read()
    lines = csv_text.strip().splitlines()
    check("CSV has Status column", lines[0].endswith("Status"), lines[0])
    row_by = {l.split(",")[1]: l for l in lines[1:]}
    check("CSV rows: Leather sofa Saved by client", row_by["Leather sofa"].endswith("Saved by client"), row_by.get("Leather sofa"))
    check("CSV rows: Flat-screen TV Disposed", row_by["Flat-screen TV"].endswith("Disposed"), row_by.get("Flat-screen TV"))
    check("CSV totals disposed/saved/grand", "TOTAL DISPOSED" in csv_text and "TOTAL SAVED BY CLIENT" in csv_text and "GRAND TOTAL" in csv_text)
    for l in lines:
        if l.startswith(("TOTAL","GRAND")): print("   ", l)
    xlsx_path = export("xlsx")
    import zipfile, re
    z = zipfile.ZipFile(xlsx_path)
    sx = z.read("xl/worksheets/sheet1.xml").decode()
    ss = z.read("xl/sharedStrings.xml").decode() if "xl/sharedStrings.xml" in z.namelist() else ""
    strings = [re.sub("<[^>]+>", "", m) for m in re.findall(r"<si>(.*?)</si>", ss, re.S)]
    vals = []
    for row in re.findall(r"<row[^>]*>(.*?)</row>", sx, re.S):
        r = []
        for attrs, body in re.findall(r"<c([^>]*)>(.*?)</c>", row, re.S):
            v = re.search(r"<v>(.*?)</v>", body)
            if 't="s"' in attrs and v: r.append(strings[int(v.group(1))])
            else: r.append(v.group(1) if v else re.sub("<[^>]+>", "", body))
        vals.append(r)
    hdr = next(r for r in vals if r and r[0] == "Room")
    check("XLSX has Status column", hdr[-1] == "Status", str(hdr))
    check("XLSX totals", any(r[0] == "TOTAL SAVED BY CLIENT" for r in vals) and any(r[0] == "TOTAL DISPOSED" for r in vals))
    pdf_path = export("pdf")
    pdf_text = subprocess.run(["pdftotext", "-layout", pdf_path, "-"], capture_output=True, text=True).stdout
    open("d-report.txt", "w").write(pdf_text)
    check("PDF has Status column", "Status" in pdf_text)
    check("PDF sections Disposed / Saved by client", "Saved by client" in pdf_text and "DISPOSED" in pdf_text.upper())
    check("PDF separate totals", "Disposed: lines / units" in pdf_text and "Saved by client: lines / units" in pdf_text and "Saved by client: est. used / original" in pdf_text)
    check("PDF grand total", "Total est. used value" in pdf_text)
    subprocess.run(["pdftoppm", "-r", "60", "-png", pdf_path, "d-pdf"])

    # job2 prices off
    page.get_by_test_id("tab-jobs").click(); time.sleep(0.5)
    page.get_by_text("Jones Basement").first.click(); time.sleep(1)
    page.get_by_test_id("tab-list").click(); time.sleep(0.5)
    page.get_by_test_id("item-row").first.get_by_test_id("disposition-badge").click(); time.sleep(0.5)
    csv2 = open(export("csv"), encoding="utf-8-sig").read()
    check("job2 CSV Status without prices", csv2.splitlines()[0].endswith("Status") and "$" not in csv2 and "used" not in csv2.lower(), csv2.replace("\n"," | "))
    pdf2 = subprocess.run(["pdftotext", "-layout", export("pdf"), "-"], capture_output=True, text=True).stdout
    check("job2 PDF no prices", "$" not in pdf2 and "used" not in pdf2.lower() and "Saved by client" in pdf2)

    # job1 merge conflict dialog
    page.get_by_test_id("tab-jobs").click(); time.sleep(0.5)
    page.get_by_text("Smith Residence").first.click(); time.sleep(1)
    page.get_by_test_id("tab-list").click(); time.sleep(0.5)
    def select_merge(names):
        page.get_by_test_id("select-mode").click()
        for n in names: page.get_by_test_id("item-row").filter(has_text=n).first.click()
        page.get_by_test_id("merge-selected").click()
        page.get_by_role("button", name="Merge", exact=True).last.click()
        time.sleep(0.6)
    select_merge(["Leather sofa", "Flat-screen TV"])
    check("merge conflict asks", page.get_by_test_id("merge-disposition-dialog").count() == 1)
    page.get_by_test_id("merge-keep-saved").click(); time.sleep(0.8)
    d = page.evaluate(DUMP)
    j1 = [i for i in d["items"] if i["jobId"] == "job1"]
    merged = [i for i in j1 if len(i.get("photoIds") or []) >= 2]
    check("merge kept Saved", any(i.get("disposition") == "saved" and "p3" in (i.get("photoIds") or []) for i in merged), str([(i["name"], i.get("photoIds"), i.get("disposition")) for i in j1]))

    # After merge: saved = merged(i1+i3) p1,p3 ; i2 p2 ; i4 p4
    # Re-analyze job1
    pre = page.evaluate(DUMP)
    saved_photos_before = set()
    for i in pre["items"]:
        if i["jobId"] == "job1" and i.get("disposition") == "saved":
            saved_photos_before |= set(i.get("photoIds") or ([i["photoId"]] if i["photoId"] else []))
    page.get_by_test_id("price-options").click()
    page.get_by_test_id("reanalyze-job").click()
    page.get_by_role("button", name="Re-analyze", exact=True).click()
    for _ in range(60):
        st = page.evaluate(DUMP)
        if not st["rebuilds"] and any(b["kind"] == "reanalyze" for b in st["backups"]): break
        time.sleep(0.5)
    time.sleep(0.5)
    st = page.evaluate(DUMP)
    def saved_photos(st, job="job1"):
        s = set()
        for i in st["items"]:
            if i["jobId"] == job and i.get("disposition") == "saved":
                s |= set(i.get("photoIds") or ([i["photoId"]] if i["photoId"] else []))
        return s
    print("job1 after reanalyze:", [(i["name"], i.get("photoIds"), i.get("disposition")) for i in st["items"] if i["jobId"]=="job1"])
    check("re-analyze keeps Saved on the same photos", all(p in saved_photos(st) for p in saved_photos_before), f"{sorted(saved_photos_before)} -> {sorted(saved_photos(st))}")
    check("re-analyze: photos intact", sorted(p["id"] for p in st["photos"]) == ["p1","p2","p3","p4","p5"])
    page.get_by_test_id("undo-reanalyze").click()
    page.get_by_role("button", name="Undo", exact=True).click()
    time.sleep(1)
    st2 = page.evaluate(DUMP)
    print("job1 after undo:", [(i["name"], i.get("photoIds"), i.get("disposition")) for i in st2["items"] if i["jobId"]=="job1"])
    check("undo re-analyze keeps Saved", saved_photos_before <= saved_photos(st2))

    # clear prices in all jobs + undo
    disp_before = sorted((i["id"], i.get("disposition")) for i in st2["items"])
    page.get_by_role("button", name="Settings").click()
    page.get_by_test_id("clear-all-prices").click()
    page.get_by_role("button", name="Clear prices", exact=True).click()
    time.sleep(1)
    st3 = page.evaluate(DUMP)
    check("clear prices empties prices", all(i["usedValue"] is None and i["newValue"] is None for i in st3["items"]))
    check("clear prices keeps disposition", sorted((i["id"], i.get("disposition")) for i in st3["items"]) == disp_before)
    if not page.get_by_test_id("undo-clear-prices").is_visible():
        page.get_by_role("button", name="Settings").first.click()
    page.get_by_test_id("undo-clear-prices").click()
    page.get_by_role("button", name="Undo", exact=True).click()
    time.sleep(1)
    st4 = page.evaluate(DUMP)
    check("undo clear prices restores prices, keeps disposition", strip(st4["items"]) == strip(st2["items"]))

    # All photos
    page.keyboard.press("Escape")
    page.get_by_test_id("tab-photos").click()
    page.get_by_test_id("all-photos").wait_for()
    n = page.get_by_test_id("saved-badge").count()
    check("All Photos tiles show Saved badge", n >= 3, str(n))
    page.screenshot(path="d2-all-photos.png", full_page=True)
    # SW / storage
    check("DB version unchanged by this flow (no migration rewrite)", st4["version"] == up["version"])
    browser.close()

fails=[r for r in results if not r[1]]
print(f"\n{len(results)-len(fails)}/{len(results)} passed")
sys.exit(1 if fails else 0)
