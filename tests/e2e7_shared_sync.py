"""Two independent coworkers. Run against a configured Next app and office server.

BASE defaults to http://localhost:3127; SNAP_CREW_KEY is required. Optional
SYNC_SERVER + SNAP_SYNC_TOKEN enable direct server checks. No secrets are printed.
"""
import json
import os
from pathlib import Path
import sys
import time
import uuid
import zipfile
from playwright.sync_api import sync_playwright, expect

BASE = os.environ.get("BASE", "http://localhost:3127").rstrip("/")
CREW = os.environ.get("SNAP_CREW_KEY", "")
SYNC_SERVER = os.environ.get("SYNC_SERVER", "").rstrip("/")
TOKEN = os.environ.get("SNAP_SYNC_TOKEN", "")
ROOT = Path(__file__).resolve().parent
RESULTS = []
DUMP = r"""async () => {
 const db = await new Promise((resolve, reject) => { const r = indexedDB.open('room-inventory'); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
 const all = async s => await new Promise(resolve => { const r = db.transaction(s).objectStore(s).getAll(); r.onsuccess = () => resolve(r.result); });
 const out = {version:db.version};
 for (const s of ['jobs','rooms','items','photos','preStartPhotos','backups','rebuilds','sync','tombstones']) {
   out[s] = db.objectStoreNames.contains(s) ? (await all(s)).map(({blob, ...rest}) => ({...rest, ...(blob ? {size:blob.size} : {})})) : [];
 }
 db.close(); return out;
}"""
SEED_V5 = r"""async () => {
 const db = await new Promise((resolve, reject) => {
  const r = indexedDB.open('room-inventory', 5);
  r.onupgradeneeded = () => {
   const d = r.result;
   d.createObjectStore('jobs',{keyPath:'id'});
   for (const name of ['rooms','items','photos','preStartPhotos','backups']) {
    const s = d.createObjectStore(name,{keyPath:'id'}); s.createIndex('jobId','jobId');
    if(name === 'items') s.createIndex('photoId','photoId');
   }
   d.createObjectStore('rebuilds',{keyPath:'jobId'});
  };
  r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error);
 });
 const now = Date.now();
 const c = document.createElement('canvas'); c.width=32; c.height=24;
 c.getContext('2d').fillRect(0,0,32,24);
 const blob = await new Promise(resolve => c.toBlob(resolve,'image/jpeg'));
 const tx = db.transaction(Array.from(db.objectStoreNames), 'readwrite');
 tx.objectStore('jobs').put({id:'migration-job',name:'Keep me',address:'',date:'2026-12-28',createdAt:now,updatedAt:now});
 tx.objectStore('rooms').put({id:'migration-room',jobId:'migration-job',name:'Kitchen',createdAt:now});
 tx.objectStore('items').put({id:'migration-item',jobId:'migration-job',roomId:'migration-room',photoId:'migration-photo',photoIds:['migration-photo'],name:'Chair',description:'Keep',category:'Other',quantity:1,usedValue:12,newValue:20,status:'done',createdAt:now});
 tx.objectStore('photos').put({id:'migration-photo',jobId:'migration-job',blob,thumb:c.toDataURL('image/jpeg'),createdAt:now});
 tx.objectStore('preStartPhotos').put({id:'migration-prestart',jobId:'migration-job',blob,thumb:c.toDataURL('image/jpeg'),createdAt:now,takenAt:now,note:'Keep note',roomId:'migration-room'});
 tx.objectStore('backups').put({id:'migration-backup',jobId:'migration-job',kind:'clear-prices',createdAt:now,prices:[]});
 tx.objectStore('rebuilds').put({jobId:'migration-job',backupId:'migration-backup',startedAt:now,photoIds:['migration-photo'],photoRooms:{},nextIndex:0,staged:[],attempts:0});
 await new Promise((resolve,reject) => {tx.oncomplete=resolve;tx.onerror=reject;}); db.close();
}"""


def check(name, condition, detail=""):
    RESULTS.append((name, bool(condition)))
    print(("PASS " if condition else "FAIL ") + name + (" -- " + detail if detail else ""), flush=True)
    if not condition:
        raise AssertionError(name)


def wait_dump(page, predicate, timeout=45):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        data = page.evaluate(DUMP)
        if predicate(data):
            return data
        page.wait_for_timeout(250)
    raise AssertionError("Timed out waiting for local data")


def own(data, store, job_id):
    return [r for r in data[store] if r.get("jobId") == job_id]


def mock_analysis(route):
    route.fulfill(json={"items": [{"name": "Test chair", "description": "", "quantity": 1, "category": "Furniture", "estimatedUsedValueCad": 10, "estimatedNewPriceCad": 20}], "sameAsId": None, "source": "mock", "model": "test"})


def connect(page, name):
    page.get_by_test_id("tab-jobs").click()
    page.get_by_test_id("crew-name-input").fill(name)
    page.get_by_test_id("crew-key-input").fill(CREW)
    page.get_by_test_id("crew-connect").click()
    expect(page.get_by_test_id("shared-jobs").get_by_role("button", name="Refresh")).to_be_visible(timeout=20000)


def make_job(page, name):
    page.get_by_test_id("tab-jobs").click()
    page.get_by_test_id("new-job").click()
    page.get_by_label("Job name", exact=True).fill(name)
    page.get_by_label("Address", exact=True).fill("123 Sync Street")
    page.get_by_role("button", name="Create job", exact=True).click()
    data = wait_dump(page, lambda d: any(j["name"] == name for j in d["jobs"]))
    return next(j["id"] for j in data["jobs"] if j["name"] == name)


def sync_now(page):
    # Photos dialogs cover the app header; close them before asking for a sync.
    if page.get_by_test_id("prestart-view").count():
        page.get_by_test_id("prestart-back").click()
    button = page.get_by_test_id("sync-now")
    expect(button).to_be_enabled(timeout=45000)
    button.click()
    expect(page.get_by_test_id("sync-status")).to_have_text("Synced", timeout=45000)


def inventory(page, filename, job_id):
    before = len(own(page.evaluate(DUMP), "photos", job_id))
    page.get_by_test_id("tab-shoot").click()
    page.get_by_test_id("gallery-import-input").set_input_files(str(ROOT / filename))
    return wait_dump(page, lambda d: len(own(d, "photos", job_id)) == before + 1)


def prestart(page, filename, job_id):
    before = len(own(page.evaluate(DUMP), "preStartPhotos", job_id))
    page.get_by_test_id("tab-list").click()
    page.get_by_test_id("open-prestart").click()
    page.get_by_test_id("prestart-import-input").set_input_files(str(ROOT / filename))
    return wait_dump(page, lambda d: len(own(d, "preStartPhotos", job_id)) == before + 1)


def caption_and_room(page, note, room_id):
    page.get_by_test_id("prestart-tile").first.click()
    page.get_by_test_id("prestart-note-edit").click()
    page.get_by_test_id("prestart-note-input").fill(note)
    page.get_by_test_id("prestart-note-save").click()
    page.get_by_test_id("prestart-change-room").click()
    page.locator(f'[data-testid="room-pick-option"][data-room-id="{room_id}"]').click()
    page.get_by_test_id("prestart-viewer-close").click()


def main():
    if not CREW:
        print("FAIL SNAP_CREW_KEY must be set for the configured test server.\n\n0/1 passed")
        return 1
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.environ.get("CHROME", "/usr/bin/google-chrome"), headless=True)
        contexts = []
        pages = []
        try:
            for _ in range(2):
                ctx = browser.new_context(viewport={"width": 412, "height": 900}, accept_downloads=True, service_workers="block")
                ctx.route("**/api/analyze", mock_analysis)
                contexts.append(ctx)
                page = ctx.new_page()
                pages.append(page)
                page.goto(BASE + "/")
                page.get_by_test_id("tab-jobs").wait_for()
            a, b = pages
            api = contexts[0].request
            check("Proxy missing crew key rejected", api.get(BASE + "/api/sync/v1/jobs").status == 401)
            check("Proxy wrong crew key rejected", api.get(BASE + "/api/sync/v1/jobs", headers={"X-Snap-Crew-Key": "incorrect-test-key"}).status == 401)
            headers = {"X-Snap-Crew-Key": CREW}
            check("Proxy cross-site request rejected", api.get(BASE + "/api/sync/v1/jobs", headers={**headers, "sec-fetch-site": "cross-site"}).status == 403)
            check("Health via authenticated proxy", api.get(BASE + "/api/sync/health", headers=headers).json()["ok"])
            if SYNC_SERVER:
                check("Direct server missing token rejected", api.get(SYNC_SERVER + "/v1/jobs").status == 401)
                check("Direct server health is public", api.get(SYNC_SERVER + "/health").json()["ok"])
                if TOKEN:
                    check("Direct authenticated listing works", api.get(SYNC_SERVER + "/v1/jobs", headers={"Authorization": "Bearer " + TOKEN}).status == 200)
            connect(a, "Coworker A")
            name = "Shared sync " + uuid.uuid4().hex[:8]
            job_id = make_job(a, name)
            a.get_by_test_id("tab-shoot").click()
            for room in ("Kitchen", "Basement"):
                a.get_by_role("button", name="Room", exact=True).click()
                a.get_by_role("dialog").get_by_role("button", name=room, exact=True).click()
            data = a.evaluate(DUMP)
            kitchen = next(r["id"] for r in own(data, "rooms", job_id) if r["name"] == "Kitchen")
            basement = next(r["id"] for r in own(data, "rooms", job_id) if r["name"] == "Basement")
            inventory(a, "a_red.jpg", job_id)
            prestart(a, "b_green.jpg", job_id)
            caption_and_room(a, "A kitchen wall", kitchen)
            a.get_by_test_id("prestart-back").click()
            wait_dump(a, lambda d: all(i["status"] == "done" for i in own(d, "items", job_id)))
            a.get_by_test_id("tab-jobs").click()
            card = a.get_by_test_id("job-card").filter(has_text=name)
            card.get_by_role("button", name="Job options").click()
            a.get_by_test_id("share-job").click()
            expect(card.get_by_test_id("job-shared-badge")).to_be_visible()
            sync_now(a)
            check("A shared job and photos", any(j["id"] == job_id for j in api.get(BASE + "/api/sync/v1/jobs", headers=headers).json()["jobs"]))
            connect(b, "Coworker B")
            b.get_by_test_id("shared-job-open").filter(has_text=name).click()
            data_b = wait_dump(b, lambda d: len(own(d, "photos", job_id)) == 1 and len(own(d, "preStartPhotos", job_id)) == 1)
            data_a = a.evaluate(DUMP)
            check("B receives identical room/item/photo ids", all({r["id"] for r in own(data_a, s, job_id)} == {r["id"] for r in own(data_b, s, job_id)} for s in ("rooms", "items", "photos", "preStartPhotos")))
            ps = own(data_b, "preStartPhotos", job_id)[0]
            check("B receives Pre-Start caption and room", ps["note"] == "A kitchen wall" and ps["roomId"] == kitchen)
            check("B receives original blob sizes", own(data_a, "photos", job_id)[0]["size"] == own(data_b, "photos", job_id)[0]["size"])
            inventory(b, "c_blue.jpg", job_id)
            prestart(b, "d_gray.jpg", job_id)
            sync_now(b)
            sync_now(a)
            data_a = wait_dump(a, lambda d: len(own(d, "photos", job_id)) == 2 and len(own(d, "preStartPhotos", job_id)) == 2)
            check("A sees B's inventory and Pre-Start photos", True)
            inventory(a, "b_green.jpg", job_id)
            sync_now(a)
            sync_now(b)
            data_b = wait_dump(b, lambda d: len(own(d, "photos", job_id)) == 3)
            check("B sees A's new photo and both uploaders", {p.get("uploadedBy") for p in own(data_b, "photos", job_id)} == {"Coworker A", "Coworker B"})
            b.get_by_test_id("tab-list").click()
            b.get_by_test_id("open-prestart").click()
            caption_and_room(b, "B moved this to basement", basement)
            sync_now(b)
            sync_now(a)
            data_a = wait_dump(a, lambda d: any(p.get("note") == "B moved this to basement" and p.get("roomId") == basement for p in own(d, "preStartPhotos", job_id)))
            check("Pre-Start edits propagate", True)
            # Delete the second Pre-Start photo, preserving the captioned one.
            b.get_by_test_id("tab-list").click()
            b.get_by_test_id("open-prestart").click()
            b.get_by_test_id("prestart-tile").last.click()
            b.get_by_test_id("prestart-photo-delete").click()
            b.get_by_role("button", name="Delete", exact=True).last.click()
            if b.get_by_test_id("prestart-viewer-close").count():
                b.get_by_test_id("prestart-viewer-close").click()
            wait_dump(b, lambda d: len(own(d, "preStartPhotos", job_id)) == 1)
            sync_now(b)
            sync_now(a)
            wait_dump(a, lambda d: len(own(d, "preStartPhotos", job_id)) == 1)
            sync_now(a)
            sync_now(b)
            check("Deleted photo stays deleted on both coworkers", len(own(a.evaluate(DUMP), "preStartPhotos", job_id)) == len(own(b.evaluate(DUMP), "preStartPhotos", job_id)) == 1)
            manifest = api.get(f"{BASE}/api/sync/v1/jobs/{job_id}", headers=headers).json()
            check("Server retains photo tombstone", any(p.get("_deleted") for p in manifest["prestart"].values()))
            a.get_by_test_id("tab-list").click()
            a.get_by_test_id("open-photos").click()
            with a.expect_download() as download:
                a.get_by_test_id("photos-zip").click()
            with zipfile.ZipFile(download.value.path()) as archive:
                entries = [n for n in archive.namelist() if n.endswith(".jpg")]
            check("ZIP contains both coworkers' photos", len(entries) == 4 and sum(n.startswith("Pre-Start/") for n in entries) == 1)
            a.get_by_role("button", name="Back", exact=True).click()
            contexts[1].set_offline(True)
            inventory(b, "a_red.jpg", job_id)
            expect(b.get_by_test_id("sync-status")).to_contain_text("queued")
            check("Offline capture stays local and queued", len(own(b.evaluate(DUMP), "photos", job_id)) == 4)
            contexts[1].set_offline(False)
            sync_now(b)
            sync_now(a)
            wait_dump(a, lambda d: len(own(d, "photos", job_id)) == 4)
            check("Offline photo arrives after reconnection", True)
            local_name = "Local only " + uuid.uuid4().hex[:8]
            local_id = make_job(a, local_name)
            inventory(a, "d_gray.jpg", local_id)
            a.wait_for_timeout(2500)
            listed = api.get(BASE + "/api/sync/v1/jobs", headers=headers).json()["jobs"]
            check("Unshared local job never uploaded", all(j["id"] != local_id for j in listed))
            a.reload()
            a.get_by_test_id("tab-jobs").wait_for()
            data_a = wait_dump(a, lambda d: any(j["id"] == local_id for j in d["jobs"]))
            check("Local and shared jobs survive reload", {local_id, job_id} <= {j["id"] for j in data_a["jobs"]})
            a.screenshot(path=str(ROOT / "e2e7-shared-sync.png"), full_page=True)
            # Strictly additive v5 migration, including backups and interrupted rebuild data.
            migration = browser.new_context(viewport={"width": 412, "height": 900}, service_workers="block")
            contexts.append(migration)
            migration.add_init_script("Object.defineProperty(navigator, 'onLine', {get: () => false})")
            m = migration.new_page()
            m.goto(BASE + "/manifest.webmanifest")
            m.evaluate(SEED_V5)
            before = m.evaluate(DUMP)
            m.goto(BASE + "/")
            m.get_by_test_id("tab-jobs").wait_for()
            after = m.evaluate(DUMP)
            check("v5 migrated to v6", before["version"] == 5 and after["version"] == 6)
            check("Migration preserves every existing store and record", all(before[s] == after[s] for s in ("jobs", "rooms", "items", "photos", "preStartPhotos", "backups", "rebuilds")))
        except Exception as error:
            print("FAIL scenario: " + type(error).__name__ + ": " + str(error).splitlines()[0], flush=True)
            RESULTS.append(("scenario completed", False))
            for i, page in enumerate(pages):
                try:
                    page.screenshot(path=str(ROOT / f"e2e7-failure-{i}.png"), full_page=True)
                except Exception:
                    pass
        finally:
            for ctx in contexts:
                ctx.close()
            browser.close()
    passed = sum(ok for _, ok in RESULTS)
    print(f"\n{passed}/{len(RESULTS)} passed", flush=True)
    return 0 if RESULTS and all(ok for _, ok in RESULTS) else 1


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as error:
        print("FAIL test environment: " + type(error).__name__ + ": " + str(error).splitlines()[0])
        print("\n0/1 passed")
        sys.exit(1)
