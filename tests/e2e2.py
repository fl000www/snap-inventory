import json, sys, time, zipfile, os
from playwright.sync_api import sync_playwright

BASE = os.environ.get("BASE", "http://localhost:3125")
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
    check("banner shown for old analysis", page.get_by_test_id("reanalyze-banner").count() == 1)
    page.get_by_test_id("price-options").click()
    try: page.get_by_test_id("reanalyze-job").wait_for(timeout=5000)
    except Exception: pass
    check("menu has Re-analyze job", page.get_by_test_id("reanalyze-job").count() == 1)
    page.get_by_test_id("reanalyze-job").click()
    dlg = page.get_by_role("dialog").inner_text()
    check("confirmation explains", "center-focus" in dlg and "never deleted" in dlg and "undo" in dlg)
    # offline refusal
    ctx.set_offline(True)
    page.get_by_role("button", name="Re-analyze", exact=True).click()
    time.sleep(0.8)
    st = page.evaluate(DUMP)
    check("offline: refused, nothing changed", not st["rebuilds"] and strip(st["items"]) == strip(before["items"]) and not st["backups"])
    ctx.set_offline(False)

    page.get_by_test_id("price-options").click()
    page.get_by_test_id("reanalyze-job").click()
    page.get_by_role("button", name="Re-analyze", exact=True).click()
    seen_progress = False
    for _ in range(60):
        if page.get_by_test_id("reanalyze-progress").count():
            t = page.get_by_test_id("reanalyze-progress").inner_text()
            if "Re-analyzing" in t: seen_progress = True
        st = page.evaluate(DUMP)
        if not st["rebuilds"] and st["backups"]: break
        time.sleep(0.5)
    time.sleep(0.5)
    st = page.evaluate(DUMP)
    j1 = [i for i in st["items"] if i["jobId"]=="job1"]
    names = sorted(i["name"] for i in j1)
    print("job1 items after:", [(i["name"], i.get("photoIds"), i["roomId"], i["usedValue"]) for i in j1])
    check("progress shown", seen_progress)
    sofa = [i for i in j1 if i["name"]=="Leather sofa"]
    check("duplicate sofa photos merged into one line", len(sofa)==1 and sorted(sofa[0]["photoIds"])==["p1","p2"])
    check("background-only 'Floor lamp' gone", "Floor lamp" not in names)
    check("no 'Brown sofa' duplicate", "Brown sofa" not in names)
    ed = [i for i in j1 if i["id"]=="i5"]
    check("hand-edited item kept its values", len(ed)==1 and ed[0]["name"]=="Grandma rocking chair" and ed[0]["usedValue"]==150 and ed[0]["newValue"]==600)
    check("all job1 photos still stored", sorted(p["id"] for p in st["photos"]) == ["p1","p2","p3","p4","p5"])
    check("every job1 photo attached to an item", {"p1","p2","p3","p4"} <= photos_of_items(j1))
    check("rooms kept", st["rooms"] == before["rooms"] and sofa[0]["roomId"]=="room1")
    j2 = [i for i in st["items"] if i["jobId"]=="job2"]
    check("other job untouched", j2 == [i for i in before["items"] if i["jobId"]=="job2"] or strip(j2)==strip([i for i in before["items"] if i["jobId"]=="job2"]))
    rb = [b for b in st["backups"] if b["kind"]=="reanalyze"]
    check("backup snapshot saved", len(rb)==1 and len(rb[0]["items"])==5)
    check("items tagged analysisVersion 2", all(i.get("analysisVersion")==2 for i in j1 if i["id"]!="i5"))
    page.screenshot(path="r1-after-reanalyze.png", full_page=True)

    # undo
    page.get_by_test_id("undo-reanalyze").click()
    page.get_by_role("button", name="Undo", exact=True).click()
    time.sleep(1)
    st2 = page.evaluate(DUMP)
    check("undo restores old items exactly", strip([i for i in st2["items"]]) == strip([{**i, "photoIds": i.get("photoIds") or ([i["photoId"]] if i["photoId"] else [])} for i in before["items"]]) or strip(st2["items"]) == strip(up["items"]), f'{len(st2["items"])} vs {len(up["items"])}')
    check("undo keeps all photos", sorted(p["id"] for p in st2["photos"]) == ["p1","p2","p3","p4","p5"])

    # clear prices in all jobs
    page.get_by_role("button", name="Settings").click()
    page.get_by_test_id("clear-all-prices").click()
    txt = page.get_by_role("dialog").last.inner_text()
    check("clear-prices confirmation names counts", "6 items" in txt and "2 jobs" in txt, txt.replace("\n"," | "))
    page.get_by_role("button", name="Clear prices", exact=True).click()
    time.sleep(1)
    st3 = page.evaluate(DUMP)
    check("all prices emptied", all(i["usedValue"] is None and i["newValue"] is None for i in st3["items"]))
    check("clear prices touches nothing else", strip([{k:v for k,v in i.items() if k not in ("usedValue","newValue")} for i in st3["items"]]) == strip([{k:v for k,v in i.items() if k not in ("usedValue","newValue")} for i in st2["items"]]) and st3["photos"]==st2["photos"] and st3["jobs"]==st2["jobs"])
    if not page.get_by_test_id("undo-clear-prices").is_visible():
        page.get_by_role("button", name="Settings").first.click()
    page.get_by_test_id("undo-clear-prices").click()
    page.get_by_role("button", name="Undo", exact=True).click()
    time.sleep(1)
    st4 = page.evaluate(DUMP)
    check("undo clear prices restores prices", strip(st4["items"]) == strip(st2["items"]))

    # All photos overview
    page.keyboard.press("Escape")
    page.get_by_test_id("tab-photos").click()
    page.get_by_test_id("all-photos").wait_for()
    groups = page.get_by_test_id("all-job-group").count()
    tiles = page.get_by_test_id("all-photo-tile").count()
    check("all photos grouped by job", groups == 2 and tiles == 5, f"groups={groups} tiles={tiles}")
    page.screenshot(path="r2-all-photos.png", full_page=True)
    page.get_by_test_id("all-photo-tile").first.click()
    page.get_by_test_id("photo-viewer").wait_for()
    cap = page.get_by_test_id("photo-caption").inner_text()
    check("viewer caption shows job", "Smith Residence" in cap or "Jones" in cap, cap.replace("\n"," | "))
    page.keyboard.press("ArrowRight")
    check("viewer swipe/keys", page.get_by_test_id("photo-counter").inner_text().strip() == "2 / 5")
    page.keyboard.press("Escape")
    page.get_by_test_id("all-select-mode").click()
    page.get_by_test_id("all-select-job").first.click()
    check("select job selects that job's photos", page.get_by_test_id("all-selected-count").inner_text().startswith("1"), page.get_by_test_id("all-selected-count").inner_text())
    page.get_by_test_id("all-select-all").click()
    check("select all count", page.get_by_test_id("all-selected-count").inner_text().startswith("5"))
    with page.expect_download() as d:
        page.get_by_test_id("all-zip").click()
    names = zipfile.ZipFile(d.value.path()).namelist()
    check("zip has folder per job", len(names)==5 and len({n.split('/')[0] for n in names})==2 and all('/' in n for n in names), str(names))
    page.get_by_test_id("all-share").click()
    time.sleep(0.5)
    st5 = page.evaluate(DUMP)
    check("all-photos is read-only", strip(st5["items"]) == strip(st4["items"]) and st5["photos"] == st4["photos"])
    browser.close()

fails=[r for r in results if not r[1]]
print(f"\n{len(results)-len(fails)}/{len(results)} passed")
sys.exit(1 if fails else 0)
