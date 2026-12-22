"""Planner, end to end, on a writable copy of the 33-science-fair example:

* the floor plan opens clean (no issues); a booth drawn too close to the rows makes an aisle issue; a touch kiosk
  from the catalogue needs data (a service issue); undo takes both away;
* a booth's status changed in the booth list; an exhibitor added and given the selected booth;
* PDF out (plan, booth list, exhibitors); the 3D walk opens, walks forward and closes;
* the visit flowchart grows a joined step (Ctrl+↓) and arranges; SVG out;
* the build-up schedule: a task made longer moves the end;
* the kiosk's stand finder picks an exhibitor from its list and shows the way; saved; no console errors.

python3 tests/e2e/planner_flow.py [outdir]
"""
import sys, time, json, tempfile, shutil
from pathlib import Path
from playwright.sync_api import sync_playwright
sys.path.insert(0, str(Path(__file__).parent))
from harness import Core, browser, watch_console

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/oex-planner-e2e")
OUT.mkdir(parents=True, exist_ok=True)
EX = Path(__file__).resolve().parents[2] / "public/examples/33-science-fair"
doc = json.loads((EX / "exhibit.json").read_text())


def wait(fn, seconds=20, step=0.25, page=None):
    end = time.time() + seconds
    last = None
    while time.time() < end:
        try:
            if page:
                page.evaluate("1")
            last = fn()
            if last:
                return last
        except Exception as e:  # noqa: BLE001
            last = e
        time.sleep(step)
    raise AssertionError(f"timed out; last: {last}")


errors = []
RW = Path(tempfile.mkdtemp(prefix="oex-planner-rw-"))  # a writable copy, removed at the end
core = Core(exhibit=EX, mode="serve", port=9018, monitors="1920x1080")
try:
    core.api("/api/project/save", {"doc": doc, "dir": str(RW / "exhibit")})
    with sync_playwright() as p:
        b = browser(p)
        ctx = b.new_context(viewport={"width": 1600, "height": 960}, accept_downloads=True)
        page = ctx.new_page()
        watch_console(page, errors)
        page.goto(core.url("/studio.html"))
        page.click(".rail button:has-text('Planner'):not([disabled])", timeout=30000)
        page.wait_for_selector(".pl-editor", timeout=20000)
        issues = lambda: page.locator(".pl-checkbtn").inner_text()
        wait(lambda: "Checks" in issues(), 15, page=page)
        print("opens clean:", issues())

        def at(x, y):
            s = page.evaluate(f"() => window.__planView.toScreen([{x}, {y}])")
            r = page.locator(".pl-view").bounding_box()
            return r["x"] + s[0], r["y"] + s[1]

        plan = lambda: next(d for d in core.api("/api/project")["doc"]["planner"] if d["id"] == "PL-fair")
        count = lambda: page.evaluate("() => document.querySelector('.pl-tabs button:nth-child(2)').textContent")

        # A booth 1.5 m below the rows: an aisle too narrow.
        page.click(".pl-tool[data-tool='Booth']")
        page.mouse.move(*at(3000, 20500))
        page.mouse.down()
        page.mouse.move(*at(6000, 22500), steps=6)
        page.mouse.up()
        wait(lambda: "Booths 33" in count(), 5, page=page)
        wait(lambda: issues().startswith("⚠"), 10, page=page)
        page.click(".pl-tabs button:has-text('Checks')")
        texts = page.locator(".pl-issue").all_inner_texts()
        assert any("Aisle" in t and "Booth" in t for t in texts), texts
        # A touch kiosk from the catalogue, with no data point near it.
        page.click(".pl-tabs button:has-text('Catalogue')")
        page.click(".pl-cat:has-text('Touch kiosk')")
        page.mouse.click(*at(10000, 21500))
        wait(lambda: any("needs data" in t for t in (page.click(".pl-tabs button:has-text('Checks')") or page.locator(".pl-issue").all_inner_texts())), 10, page=page)
        print("issues found:", issues())
        page.screenshot(path=str(OUT / "01-plan-issues.png"))
        page.keyboard.press("Escape")
        page.keyboard.press("Control+z")
        page.keyboard.press("Control+z")
        wait(lambda: "Checks" in issues() and "Booths 32" in count(), 10, page=page)
        print("undone:", issues())

        # Booth 105 reserved from the list; a new exhibitor given booth 106.
        page.click(".pl-tabs button:has-text('Booths')")
        page.locator(".pl-table tr:has(td:text-is('105')) select").first.select_option("reserved")
        page.locator(".pl-table tr:has(td:text-is('106'))").click()
        page.click(".pl-tabs button:has-text('Exhibitors')")
        page.click(".pl-actions button:has-text('Exhibitor')")
        page.fill(".modal input[type=text]", "Hilltop Paper Planes")
        page.keyboard.press("Enter")
        page.click(".pl-exh button:has-text('Give booth 106')")
        page.keyboard.press("Control+s")
        saved = wait(lambda: (lambda d: d if any(i.get("number") == "106" and i.get("exhibitor") for i in d["items"]) else None)(plan()), 10, page=page)
        b105 = next(i for i in saved["items"] if i.get("number") == "105")
        b106 = next(i for i in saved["items"] if i.get("number") == "106")
        assert b105["status"] == "reserved" and b106["status"] == "reserved", (b105, b106)
        assert any(e["name"] == "Hilltop Paper Planes" and e["id"] == b106["exhibitor"] for e in saved["exhibitors"])
        print("booths and exhibitors saved")

        # PDF: the plan on A3, then the lists.
        page.click(".pl-menu button:has-text('Export')")
        with page.expect_download(timeout=60000) as dl:
            page.click(".pl-drop button:has-text('PDF')")
        pdf = Path(dl.value.path()).read_bytes()
        print("PDF bytes:", len(pdf))
        assert pdf.startswith(b"%PDF") and len(pdf) > 20000, len(pdf)
        (OUT / "plan.pdf").write_bytes(pdf)

        # The 3D walk: forward with W.
        page.click("button:has-text('3D walk')")
        wait(lambda: page.evaluate("() => !!window.__walk"), 10, page=page)
        p0 = page.evaluate("() => window.__walk.pos")
        page.keyboard.down("w")
        time.sleep(1.2)
        page.keyboard.up("w")
        p1 = page.evaluate("() => window.__walk.pos")
        moved = ((p1[0] - p0[0]) ** 2 + (p1[1] - p0[1]) ** 2) ** 0.5
        print("walked:", round(moved), "mm")
        assert moved > 300, (p0, p1)
        page.screenshot(path=str(OUT / "02-walk.png"))
        page.click(".pl-walk button[data-k='close']")
        wait(lambda: page.evaluate("() => !window.__walk"), 5, page=page)

        # The visit flowchart: a joined step below the last one, then Arrange.
        page.select_option(".pl-top select", "DG-visit")
        page.wait_for_selector(".pl-shape", timeout=10000)
        time.sleep(0.6)
        dg = lambda: next(d for d in page.evaluate("() => window.__diagramView.d && [window.__diagramView.d]") if d)
        last = next(n for n in dg()["nodes"] if n["id"] == "f9")
        s = page.evaluate(f"() => window.__diagramView.toScreen([{last['x'] + last['w'] / 2}, {last['y'] + last['h'] / 2}])")
        r = page.locator(".pl-view").bounding_box()
        page.mouse.click(r["x"] + s[0], r["y"] + s[1])
        wait(lambda: page.evaluate("() => window.__planSel && window.__planSel() .length === 1"), 5, page=page)
        page.keyboard.press("Control+ArrowDown")
        wait(lambda: page.locator(".pl-textedit").count() == 1, 5, page=page)
        page.keyboard.type("Home time")
        page.keyboard.press("Enter")
        d = wait(lambda: (lambda x: x if len(x["nodes"]) == 10 and any(n["text"] == "Home time" for n in x["nodes"]) else None)(dg()), 5, page=page)
        assert any(e["from"] == "f9" for e in d["edges"])
        page.click("button:has-text('Arrange')")
        time.sleep(0.5)
        d = dg()
        home = next(n for n in d["nodes"] if n["text"] == "Home time")
        f9 = next(n for n in d["nodes"] if n["id"] == "f9")
        assert home["y"] > f9["y"] + f9["h"], (home, f9)
        page.click(".pl-menu button:has-text('Export')")
        with page.expect_download(timeout=60000) as dl:
            page.click(".pl-drop button:has-text('SVG')")
        svg = Path(dl.value.path()).read_text()
        assert svg.startswith("<?xml") or svg.startswith("<svg"), svg[:60]
        page.screenshot(path=str(OUT / "03-flowchart.png"))
        print("flowchart grew and arranged; SVG", len(svg))

        # The schedule: Floor marking takes 3 days instead of 1: the end moves 2 working days.
        page.select_option(".pl-top select", "SC-build")
        page.wait_for_selector(".gt-table", timeout=10000)
        end0 = page.locator(".pl-toolbar span:has-text('Ends')").inner_text()
        page.locator(".gt-table tbody tr").nth(1).locator("input[type=number]").first.fill("3")
        wait(lambda: page.locator(".pl-toolbar span:has-text('Ends')").inner_text() != end0, 5, page=page)
        print("schedule:", end0, "→", page.locator(".pl-toolbar span:has-text('Ends')").inner_text())
        page.screenshot(path=str(OUT / "04-gantt.png"))
        page.keyboard.press("Control+s")
        time.sleep(1)

        # The stand finder on the kiosk: an exhibitor from the list, the way there.
        k = b.new_context(viewport={"width": 1920, "height": 1080}).new_page()
        watch_console(k, errors)
        k.goto(core.url("/runner.html?w=out-0"))
        k.wait_for_function("() => window.__engine && [...window.__engine.screens.values()].some((s) => s.scene)", timeout=40000)
        time.sleep(2.5)
        k.mouse.click(1600, 330)
        time.sleep(1.2)
        k.screenshot(path=str(OUT / "05-finder.png"))
        layer = k.evaluate("""() => { for (const [, s] of window.__engine.screens) for (const [, v] of s.scene?.views ?? [])
            if (v.layer && v.layer.type === 'floorplan') return { chosen: v.chosen && v.chosen.title, way: v.way ? v.way.length : 0 }; return null; }""")
        print("finder:", layer)
        assert layer and layer["chosen"] and layer["way"] >= 2, layer
finally:
    core.stop()
    shutil.rmtree(RW, ignore_errors=True)

bad = [e for e in errors if "favicon" not in e and "ResizeObserver" not in e and "willReadFrequently" not in e]
if bad:
    print("console errors:", *bad, sep="\n  ")
    raise SystemExit(1)
print("PLANNER FLOW OK")
