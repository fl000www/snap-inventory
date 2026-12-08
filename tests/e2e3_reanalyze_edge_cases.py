import json, time, sys
from playwright.sync_api import sync_playwright
sys.argv=["x"]
src = open("e2e2.py").read()
SEED = src[src.index('SEED = r"""')+len('SEED = r"""'):]
SEED = SEED[:SEED.index('"""')]
DUMP = src[src.index('DUMP = r"""')+len('DUMP = r"""'):]
DUMP = DUMP[:DUMP.index('"""')]
mock_src = src[src.index('def center_mock'):src.index('with sync_playwright')]
exec(mock_src)
res=[]
def check(n,c,d=""):
    res.append(c); print(("PASS " if c else "FAIL ")+n+(f" -- {d}" if d else ""),flush=True)
strip = lambda its: sorted([{k:v for k,v in i.items() if k!="photoIds"} for i in its], key=lambda i:i["id"])
with sync_playwright() as pw:
    b = pw.chromium.launch(executable_path="/usr/bin/google-chrome", headless=True)
    ctx = b.new_context(viewport={"width":412,"height":900}, accept_downloads=True)
    p = ctx.new_page()
    p.on("pageerror", lambda e: print("PAGEERROR", e))
    p.on("console", lambda m: print("CONSOLE", m.type, m.text[:300]) if m.type in ("error","warning") else None)
    p.on("requestfailed", lambda r: print("REQFAIL", r.url, r.failure))
    p.route("**/api/analyze", center_mock)
    p.goto("http://localhost:3125/manifest.webmanifest")
    p.evaluate(SEED)
    p.goto("http://localhost:3125/")
    p.get_by_test_id("tab-list").wait_for(); time.sleep(1.5)
    before = p.evaluate(DUMP)
    p.get_by_test_id("tab-list").click()
    p.evaluate("() => localStorage.setItem('ri.failSwap','1')")

    p.evaluate("""() => {
      const orig = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function(v, ...rest) {
        if (this.name === 'items' && localStorage.getItem('ri.failSwap') === '1' && v && v.analysisVersion === 2) {
          localStorage.removeItem('ri.failSwap');
          throw new DOMException('simulated failure', 'AbortError');
        }
        return orig.call(this, v, ...rest);
      };
    }""")

    def start_from_menu():
        p.get_by_test_id("price-options").click()
        p.get_by_test_id("reanalyze-job").wait_for()
        p.get_by_test_id("reanalyze-job").click()
        p.get_by_role("button", name="Re-analyze", exact=True).click()
    start_from_menu()
    for _ in range(60):
        st = p.evaluate(DUMP)
        if st["rebuilds"] and st["rebuilds"][0].get("error"): break
        time.sleep(0.5)
    st = p.evaluate(DUMP)
    check("swap failure: old items intact", strip(st["items"]) == strip(before["items"]), f'{len(st["items"])} vs {len(before["items"])}')
    check("swap failure: photos intact", st["photos"] == before["photos"])
    check("swap failure: error shown, retry/cancel offered", bool(st["rebuilds"] and st["rebuilds"][0].get("error")), p.get_by_test_id("reanalyze-progress").inner_text().replace("\n"," | "))
    p.screenshot(path="r3-swap-failed.png", full_page=True)
    p.get_by_test_id("reanalyze-cancel").click(); time.sleep(0.8)
    st = p.evaluate(DUMP)
    check("cancel after failure: progress + unused backup removed", not st["rebuilds"] and not [x for x in st["backups"] if x["kind"]=="reanalyze"])

    # Resume across reload / offline queueing: start online, go offline mid-way
    ctx.set_offline(True)
    start_from_menu(); time.sleep(0.8)
    # went offline before start -> refused
    st = p.evaluate(DUMP)
    check("offline before start refused", not st["rebuilds"])
    ctx.set_offline(False)
    # start, then drop connection during run
    slow = {"on": False}
    def slow_mock(route):
        if slow["on"]: time.sleep(3)
        return center_mock(route)
    p.unroute("**/api/analyze"); p.route("**/api/analyze", slow_mock)
    slow["on"] = True
    start_from_menu()
    time.sleep(1)
    ctx.set_offline(True)
    time.sleep(5)
    st = p.evaluate(DUMP)
    r = st["rebuilds"][0] if st["rebuilds"] else None
    check("offline mid-run: progress kept, live list untouched", r is not None and strip(st["items"]) == strip(before["items"]), json.dumps({k: r[k] for k in ("nextIndex",)} if r else {}))
    txt = p.get_by_test_id("reanalyze-progress").inner_text()
    check("offline mid-run: paused message", "offline" in txt, txt.replace("\n"," | "))
    slow["on"] = False
    ctx.set_offline(False)
    time.sleep(2)
    p.reload(); p.get_by_test_id("tab-list").wait_for(); time.sleep(1)
    p.get_by_test_id("tab-list").click()
    st = p.evaluate(DUMP)
    check("progress survives reload (or already finished)", len(st["rebuilds"]) == 1 or any(b["kind"]=="reanalyze" and b["jobId"]=="job1" for b in st["backups"]))
    for _ in range(60):
        st = p.evaluate(DUMP)
        if not st["rebuilds"]: break
        time.sleep(0.5)
    st = p.evaluate(DUMP)
    j1 = [i for i in st["items"] if i["jobId"]=="job1"]
    print("DEBUG online", p.evaluate("() => navigator.onLine"))
    print("DEBUG rebuilds", json.dumps([{k:v for k,v in r.items() if k!="staged"} for r in st["rebuilds"]]), "photos in job1", [p["id"] for p in st["photos"] if p["jobId"]=="job1"])
    check("resumes when back online and finishes", not st["rebuilds"] and any(i["name"]=="Leather sofa" and len(i.get("photoIds",[]))==2 for i in j1), str([(i["name"], i.get("photoIds")) for i in j1]))

    # Include prices OFF: re-analyze job2
    p.evaluate("() => localStorage.setItem('ri.current', JSON.stringify({jobId:'job2', roomId:null}))")
    p.reload(); p.get_by_test_id("tab-list").wait_for(); time.sleep(1)
    p.get_by_test_id("tab-list").click()
    p.get_by_test_id("price-options").click()
    p.get_by_test_id("reanalyze-job").wait_for()
    p.get_by_test_id("reanalyze-job").click()
    p.get_by_role("button", name="Re-analyze", exact=True).click()
    for _ in range(60):
        st = p.evaluate(DUMP)
        if not st["rebuilds"] and any(b["kind"]=="reanalyze" and b["jobId"]=="job2" for b in st["backups"]): break
        time.sleep(0.5)
    j2 = [i for i in st["items"] if i["jobId"]=="job2"]
    job2 = [j for j in st["jobs"] if j["id"]=="job2"][0]
    check("job2 includePrices stays off after re-analyze", job2.get("includePrices") is False)
    body = p.inner_text("main")
    check("prices stay hidden on screen", "$" not in body, body[:300].replace("\n"," | "))
    with p.expect_download() as d:
        p.get_by_test_id("export-csv").click()
    csv = open(d.value.path(), encoding="utf-8-sig").read()
    check("prices stay out of CSV", "CAD" not in csv, csv.splitlines()[0])
    b.close()
print(f"{sum(res)}/{len(res)} passed")
