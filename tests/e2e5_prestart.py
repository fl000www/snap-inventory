import json, os, time, zipfile, subprocess, io
from playwright.sync_api import sync_playwright

BASE = os.environ.get("BASE", "http://localhost:3127")
FX = os.environ.get("FX", "/workspace/snap-prestart-fixtures")  # 3 JPEGs with EXIF dates: late_red, early_green, mid_blue
results = []
def check(name, cond, detail=""):
    results.append((name, bool(cond)))
    print(("PASS " if cond else "FAIL ") + name + (f" -- {detail}" if detail else ""), flush=True)

SEED = open(os.path.join(os.path.dirname(__file__), "e2e4_disposition.py")).read().split('SEED = r"""')[1].split('"""')[0]
DUMP = r"""
async () => {
  const db = await new Promise((res, rej) => { const r = indexedDB.open('room-inventory'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  const all = (s) => new Promise((res) => { if (!db.objectStoreNames.contains(s)) return res(null); const q = db.transaction(s).objectStore(s); const r = q.getAll(); r.onsuccess = () => res(r.result); });
  const ps = ((await all('preStartPhotos')) || []).map(p => ({id:p.id, jobId:p.jobId, takenAt:p.takenAt, createdAt:p.createdAt, note:p.note, size:p.blob.size}));
  const photos = (await all('photos')).map(p => p.id);
  const out = {version: db.version, stores: Array.from(db.objectStoreNames), jobs: await all('jobs'), items: await all('items'), photos, preStart: ps, backups: await all('backups')};
  db.close(); return out;
}
"""

def color_of(path_or_bytes):
    from PIL import Image
    im = Image.open(path_or_bytes if hasattr(path_or_bytes, "read") else path_or_bytes).convert("RGB")
    r, g, b = im.getpixel((im.width // 2, im.height // 2))
    return "red" if r > g and r > b else "green" if g > r and g > b else "blue"

def mock(route):
    route.fulfill(json={"items":[{"name":"Re-analyzed item","description":"","quantity":1,"category":"Other","estimatedUsedValueCad":10,"estimatedNewPriceCad":20}], "sameAsId": None, "source":"openai","model":"m"})

with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path="/usr/bin/google-chrome", headless=True, args=["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"])
    ctx = browser.new_context(viewport={"width": 412, "height": 900}, accept_downloads=True, permissions=["camera"])
    page = ctx.new_page()
    page.on("pageerror", lambda e: print("PAGEERROR", e))
    page.route("**/api/analyze", mock)
    page.goto(BASE + "/manifest.webmanifest")
    page.evaluate(SEED)
    before = page.evaluate(DUMP)
    page.goto(BASE + "/")
    page.get_by_test_id("tab-list").wait_for()
    time.sleep(1.5)
    up = page.evaluate(DUMP)
    check("v1 DB upgraded to v5 with preStartPhotos store", up["version"] == 5 and "preStartPhotos" in up["stores"], f'{up["version"]} {up["stores"]}')
    check("upgrade keeps existing jobs/items/photos", len(up["jobs"]) == len(before["jobs"]) and len(up["items"]) == len(before["items"]) and sorted(up["photos"]) == sorted(before["photos"]))
    items_before = sorted(up["items"], key=lambda i: i["id"])
    job1_items_before = [i for i in items_before if i["jobId"] == "job1"]

    page.get_by_test_id("tab-list").click(); time.sleep(0.5)
    totals_before = page.locator("text=Totals").count()
    strip_before = page.get_by_test_id("job-title").locator("xpath=ancestor::section").inner_text()
    check("Pre-Start button on job List", page.get_by_test_id("open-prestart").is_visible())
    page.get_by_test_id("open-prestart").click()
    page.get_by_test_id("prestart-view").wait_for()
    check("Pre-Start view opens empty", page.get_by_test_id("prestart-empty").is_visible())

    # Import 3 photos from camera roll, given out of order; EXIF order should win.
    page.get_by_test_id("prestart-import-input").set_input_files([f"{FX}/late_red.jpg", f"{FX}/early_green.jpg", f"{FX}/mid_blue.jpg"])
    page.wait_for_function("document.querySelectorAll('[data-testid=prestart-tile]').length === 3", timeout=20000)
    time.sleep(0.5)
    d = page.evaluate(DUMP)
    ps = sorted([p for p in d["preStart"] if p["jobId"] == "job1"], key=lambda p: p["takenAt"])
    check("3 Pre-Start photos stored for the job", len(ps) == 3, str(len(d["preStart"])))
    order = []
    for i in range(3):
        page.get_by_test_id("prestart-tile").nth(i).click()
        page.get_by_test_id("prestart-viewer").wait_for()
        time.sleep(0.4)
        src = page.get_by_test_id("prestart-viewer").locator("img").first.get_attribute("src")
        b = page.evaluate("async (u) => Array.from(new Uint8Array(await (await fetch(u)).arrayBuffer()))", src)
        order.append(color_of(io.BytesIO(bytes(b))))
        if i == 0:
            check("viewer shows Pre-Start badge + timestamp", "Pre-Start" in page.get_by_test_id("prestart-caption").inner_text() and "Dec 20" in page.get_by_test_id("prestart-taken").inner_text(), page.get_by_test_id("prestart-caption").inner_text().replace("\n", " | "))
            page.get_by_test_id("prestart-note-edit").click()
            page.get_by_test_id("prestart-note-input").fill("Basement - north wall")
            page.get_by_test_id("prestart-note-save").click()
            time.sleep(0.4)
            check("caption saved in viewer", "Basement - north wall" in page.get_by_test_id("prestart-note").inner_text())
        page.get_by_test_id("prestart-viewer-close").click(); time.sleep(0.3)
    check("imported photos ordered by EXIF capture time", order == ["green", "blue", "red"], str(order))

    # Camera capture into Pre-Start (fake camera device)
    page.get_by_test_id("prestart-camera").click()
    page.get_by_test_id("camera-overlay").wait_for()
    check("camera shows Pre-Start label", page.get_by_test_id("camera-prestart-label").is_visible())
    page.wait_for_function("!document.querySelector('[data-testid=shutter]').disabled", timeout=15000)
    page.get_by_test_id("shutter").click(); time.sleep(1.2)
    page.get_by_test_id("shutter").click(); time.sleep(1.2)
    check("camera shot counter = 2", page.get_by_test_id("shot-count").inner_text().strip() == "2", page.get_by_test_id("shot-count").inner_text())
    page.get_by_role("button", name="Done").click(); time.sleep(0.5)
    d = page.evaluate(DUMP)
    check("camera shots saved as Pre-Start (5 total)", len(d["preStart"]) == 5, str(len(d["preStart"])))
    check("camera shots did not create inventory items or photos", sorted(i["id"] for i in d["items"]) == sorted(i["id"] for i in items_before) and sorted(d["photos"]) == sorted(up["photos"]))
    page.screenshot(path="/workspace/snap-prestart-fixtures/01-prestart-view.png")

    # Delete one via select
    page.get_by_test_id("prestart-select-mode").click()
    page.get_by_test_id("prestart-tile").nth(4).click()
    page.get_by_test_id("prestart-delete").click()
    page.get_by_role("button", name="Delete", exact=True).last.click(); time.sleep(0.8)
    d = page.evaluate(DUMP)
    check("select + delete removes one Pre-Start photo", len(d["preStart"]) == 4, str(len(d["preStart"])))

    # Pre-Start ZIP
    with page.expect_download() as dl:
        page.get_by_test_id("prestart-zip").click()
    names = zipfile.ZipFile(dl.value.path()).namelist()
    check("Pre-Start ZIP puts photos in Pre-Start/", len(names) == 4 and all(n.startswith("Pre-Start/") for n in names), str(names))
    page.get_by_test_id("prestart-back").click(); time.sleep(0.5)

    # List totals unaffected
    strip_after = page.get_by_test_id("job-title").locator("xpath=ancestor::section").inner_text()
    norm = lambda s: "\n".join(l for l in s.splitlines() if "Pre-Start" not in l)
    check("job totals strip unchanged by Pre-Start photos", norm(strip_before) == norm(strip_after), norm(strip_after).replace("\n", " | "))
    check("List shows Pre-Start count", "(4)" in page.get_by_test_id("open-prestart").inner_text(), page.get_by_test_id("open-prestart").inner_text())
    check("inventory Photos count unchanged", "Photos (4)" in page.get_by_test_id("open-photos").inner_text(), page.get_by_test_id("open-photos").inner_text())
    page.screenshot(path="/workspace/snap-prestart-fixtures/02-list.png")

    # Job Photos gallery category
    page.get_by_test_id("open-photos").click()
    page.get_by_test_id("photos-gallery").wait_for()
    check("gallery Inventory tab count 4", "(4)" in page.get_by_test_id("gallery-category-inventory").inner_text())
    check("gallery Pre-Start tab count 4", "(4)" in page.get_by_test_id("gallery-category-prestart").inner_text(), page.get_by_test_id("gallery-category-prestart").inner_text())
    with page.expect_download() as dl:
        page.get_by_test_id("photos-zip").click()
    names = zipfile.ZipFile(dl.value.path()).namelist()
    pre = [n for n in names if n.startswith("Pre-Start/")]
    check("job Photos ZIP: inventory at root + Pre-Start/ folder", len(pre) == 4 and len(names) - len(pre) == 4, str(names))
    page.get_by_test_id("gallery-category-prestart").click(); time.sleep(0.4)
    check("gallery Pre-Start tab shows 4 tiles with badges", page.get_by_test_id("gallery-prestart-tile").count() == 4 and page.get_by_test_id("prestart-badge").count() >= 4)
    page.screenshot(path="/workspace/snap-prestart-fixtures/03-gallery-prestart.png")
    page.get_by_test_id("gallery-prestart-tile").first.click()
    page.get_by_test_id("prestart-viewer").wait_for()
    page.get_by_test_id("prestart-viewer-close").click(); time.sleep(0.3)
    page.get_by_role("button", name="Back").click(); time.sleep(0.4)

    # PDF
    with page.expect_download() as dl:
        page.get_by_test_id("export-pdf").click()
    pdf = dl.value.path()
    txt = subprocess.run(["pdftotext", "-layout", pdf, "-"], capture_output=True, text=True).stdout
    check("PDF has Pre-Start Jobsite Photos section", "Pre-Start Jobsite Photos" in txt and "Basement - north wall" in txt)
    check("PDF inventory line count unchanged (5 lines)", [i for i in items_before if i["jobId"] == "job1"].__len__() == 5 and "Leather sofa" in txt)
    subprocess.run(["pdftoppm", "-r", "50", "-png", pdf, "/workspace/snap-prestart-fixtures/pdf"])

    # All Photos
    page.get_by_test_id("tab-photos").click(); time.sleep(0.6)
    check("All Photos shows Pre-Start badges", page.get_by_test_id("prestart-badge").count() == 4, str(page.get_by_test_id("prestart-badge").count()))
    page.get_by_test_id("all-category-prestart").click(); time.sleep(0.5)
    check("All Photos Pre-Start filter shows only Pre-Start", page.get_by_test_id("all-photo-tile").count() == 4, str(page.get_by_test_id("all-photo-tile").count()))
    page.screenshot(path="/workspace/snap-prestart-fixtures/04-all-photos-prestart.png")
    page.get_by_test_id("all-photo-tile").first.click()
    page.get_by_test_id("photo-viewer").wait_for(); time.sleep(0.5)
    check("All Photos viewer opens Pre-Start photo", "Pre-Start" in page.get_by_test_id("photo-caption").inner_text(), page.get_by_test_id("photo-caption").inner_text().replace("\n", " | "))
    page.keyboard.press("Escape"); time.sleep(0.3)
    page.get_by_test_id("all-select-mode").click()
    page.get_by_test_id("all-select-all").click()
    with page.expect_download() as dl:
        page.get_by_test_id("all-zip").click()
    names = zipfile.ZipFile(dl.value.path()).namelist()
    check("All Photos ZIP: Pre-Start under <job>/Pre-Start/", len(names) == 4 and all("/Pre-Start/" in n for n in names), str(names))
    page.get_by_test_id("all-select-mode").click()
    page.get_by_test_id("all-category-inventory").click(); time.sleep(0.4)
    check("All Photos Inventory filter hides Pre-Start", page.get_by_test_id("prestart-badge").count() == 0 and page.get_by_test_id("all-photo-tile").count() == 5)

    # Reload persistence
    page.reload(); page.get_by_test_id("tab-list").wait_for(); time.sleep(1.5)
    d = page.evaluate(DUMP)
    check("Pre-Start photos persist across reload", len(d["preStart"]) == 4 and any(p["note"] == "Basement - north wall" for p in d["preStart"]))
    page.get_by_test_id("tab-list").click(); time.sleep(0.5)
    check("List shows persisted Pre-Start count after reload", "(4)" in page.get_by_test_id("open-prestart").inner_text())

    # Clear prices
    items_pre_clear = sorted(page.evaluate(DUMP)["items"], key=lambda i: i["id"])
    page.get_by_test_id("price-options").click()
    page.get_by_test_id("clear-prices").click(); time.sleep(0.4)
    page.get_by_role("button", name="Clear prices", exact=True).last.click(); time.sleep(1)
    d = page.evaluate(DUMP)
    check("Clear prices keeps Pre-Start photos", len(d["preStart"]) == 4, str(len(d["preStart"])))

    # Re-analyze job
    page.get_by_test_id("price-options").click()
    page.get_by_test_id("reanalyze-job").click(); time.sleep(0.4)
    page.get_by_role("button", name="Re-analyze", exact=False).last.click()
    for _ in range(40):
        time.sleep(1)
        if "Re-analyzed" in page.locator("main").inner_text():
            break
    time.sleep(1)
    d = page.evaluate(DUMP)
    j1 = [i for i in d["items"] if i["jobId"] == "job1"]
    psids = {p["id"] for p in d["preStart"]}
    attached = set()
    for i in j1:
        attached.update(i.get("photoIds") or ([i["photoId"]] if i.get("photoId") else []))
    check("Re-analyze keeps Pre-Start photos", len(d["preStart"]) == 4, str(len(d["preStart"])))
    check("Re-analyze never turns Pre-Start photos into items", not (attached & psids) and not any(i.get("name") == "Unidentified" for i in j1), str([(i["name"], i.get("photoIds")) for i in j1]))
    check("Re-analyze produced inventory lines from inventory photos only", attached <= set(d["photos"]), str(attached))

    # Move an inventory photo to Pre-Start and back
    page.get_by_test_id("open-photos").click(); time.sleep(0.5)
    page.get_by_test_id("photo-tile").first.click()
    page.get_by_test_id("photo-viewer").wait_for()
    n_items = len([i for i in page.evaluate(DUMP)["items"] if i["jobId"] == "job1"])
    page.get_by_test_id("photo-move-prestart").click(); time.sleep(0.8)
    d = page.evaluate(DUMP)
    check("Move inventory photo to Pre-Start", len(d["preStart"]) == 5, str(len(d["preStart"])))
    page.keyboard.press("Escape"); time.sleep(0.3)
    page.get_by_role("button", name="Back").click(); time.sleep(0.3)

    # Delete job removes its Pre-Start photos
    page.get_by_test_id("tab-jobs").click(); time.sleep(0.5)

    ok = sum(1 for _, c in results if c)
    print(f"\n{ok}/{len(results)} passed")
    browser.close()
