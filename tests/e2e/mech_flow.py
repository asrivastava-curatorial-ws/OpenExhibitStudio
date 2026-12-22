"""Mechanics, a part end to end, on a writable copy of the 20-welcome-kiosk example:

* a new part; a sketch on the XY plane: a rectangle from the origin, two dimensions typed in (fully constrained),
  a circle inside;
* the sketch finished; the plate's region picked and extruded through the feature dialog (volume checked);
* an edge clicked and filleted; the extrusion edited from the timeline (thicker): the fillet follows its edge;
* STEP export downloaded; no console errors.

python3 tests/e2e/mech_flow.py [outdir]
"""
import sys, time, json, tempfile, shutil, math
from pathlib import Path
from playwright.sync_api import sync_playwright
sys.path.insert(0, str(Path(__file__).parent))
from harness import Core, browser, watch_console

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/oex-mech-e2e")
OUT.mkdir(parents=True, exist_ok=True)
EX = Path(__file__).resolve().parents[2] / "public/examples/20-welcome-kiosk"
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
RW = Path(tempfile.mkdtemp(prefix="oex-mech-rw-"))  # a writable copy, removed at the end
core = Core(exhibit=EX, mode="serve", port=9012, monitors="1920x1080")
try:
    core.api("/api/project/save", {"doc": doc, "dir": str(RW / "exhibit")})
    with sync_playwright() as p:
        b = browser(p)
        ctx = b.new_context(viewport={"width": 1600, "height": 960}, accept_downloads=True)
        page = ctx.new_page()
        watch_console(page, errors)
        page.goto(core.url("/studio.html"))
        page.click(".rail button:has-text('Mechanics'):not([disabled])", timeout=30000)
        page.click("button:has-text('New part')", timeout=20000)
        M = "window.__oexMech"
        view = page.locator(".mk-view")
        box = view.bounding_box()

        def at(x, y, z=0):
            s = page.evaluate(f"() => window.__mechView.screen([{x}, {y}, {z}])")
            return box["x"] + s[0], box["y"] + s[1]

        def click3(x, y, z=0, **kw):
            page.mouse.click(*at(x, y, z), **kw)

        sketch = lambda: page.evaluate(f"() => {{ const p = {M}.part.value; const f = p.features.find((x) => x.type === 'sketch'); return f ? {{ geom: f.geom, cons: f.cons }} : null; }}")

        # A sketch on XY: a rectangle from the origin.
        page.click(".mk-bitem:has-text('XY plane')")
        page.click(".mk-tool[data-tool='Sketch']")
        wait(lambda: page.evaluate(f"() => {M}.editSketch.value"), 10, page=page)
        time.sleep(0.8)
        page.click(".mk-tool[data-tool='Rectangle']")
        click3(0, 0)
        page.mouse.move(*at(60, 40), steps=4)
        click3(60, 40)
        s = wait(lambda: (lambda q: q if q and len(q["geom"]) == 8 else None)(sketch()), 5, page=page)
        assert [c["type"] for c in s["cons"]].count("horizontal") == 2, s["cons"]

        # Dimensions typed in: width 50, height 30 → fully constrained.
        page.keyboard.press("d")
        for (x0, y0), value in (((30, 0), "50"), ((50, 20), "30")):  # the right side moved to 50
            pt = at(x0, y0)
            page.mouse.click(*pt)
            page.mouse.click(pt[0], pt[1] + 30)
            page.wait_for_selector(".mk-dimbox", timeout=5000)
            page.fill(".mk-dimbox", value)
            page.keyboard.press("Enter")
            time.sleep(0.3)
        wait(lambda: "Fully constrained" in page.locator(".mk-sketchbar").inner_text(), 5, page=page)
        s = sketch()
        xs = sorted({round(g["x"], 6) for g in s["geom"] if g["type"] == "point"})
        ys = sorted({round(g["y"], 6) for g in s["geom"] if g["type"] == "point"})
        assert xs == [0, 50] and ys == [0, 30], (xs, ys)
        # A circle in it.
        page.keyboard.press("c")
        click3(25, 15)
        page.mouse.move(*at(30, 15), steps=3)
        click3(30, 15)
        wait(lambda: any(g["type"] == "circle" for g in sketch()["geom"]), 5, page=page)
        page.screenshot(path=str(OUT / "01-sketch.png"))
        page.click(".mk-sketchbar button:has-text('Finish sketch')")
        wait(lambda: page.evaluate(f"() => {{ const r = {M}.result.value; return r && r.sketches[0] && r.sketches[0].regions.length === 2; }}"), 20, page=page)

        # The plate (not the circle) extruded 10.
        time.sleep(0.5)
        click3(5, 25)
        wait(lambda: page.evaluate(f"() => {M}.sel.value.length === 1 && {M}.sel.value[0].kind === 'profile'"), 5, page=page)
        page.keyboard.press("e")
        page.wait_for_selector(".mk-dialog")
        page.locator(".mk-dialog .mk-expr").first.fill("10")
        page.click(".mk-dialog button.primary")
        vol = wait(lambda: page.evaluate(f"() => {{ const r = {M}.result.value; return r && r.bodies.length && !{M}.dialog.value ? r.volume : 0; }}"), 30, page=page)
        print("extruded:", round(vol, 1))
        assert abs(vol - (50 * 30 * 10 - math.pi * 25 * 10)) < 1, vol
        page.screenshot(path=str(OUT / "02-extrude.png"))

        # A fillet on the top front edge (clicked).
        page.evaluate("() => window.__mechView.command('iso')")
        time.sleep(0.6)
        click3(25, 0, 10)
        wait(lambda: page.evaluate(f"() => {M}.sel.value.length === 1 && {M}.sel.value[0].kind === 'edge'"), 5, page=page)
        page.click(".mk-tool[data-tool='Fillet']")
        page.wait_for_selector(".mk-dialog")
        page.locator(".mk-dialog .mk-expr").first.fill("2")
        page.click(".mk-dialog button.primary")
        vol2 = wait(lambda: (lambda v: v if v and v < vol - 1 else None)(page.evaluate(f"() => {{ const r = {M}.result.value; return r && !{M}.dialog.value && {M}.part.value.features.length === 3 ? r.volume : 0; }}")), 30, page=page)
        print("filleted:", round(vol2, 1))
        assert abs((vol - vol2) - (4 - math.pi) * 50) < 1, vol2

        # The extrusion made thicker from the timeline: the fillet still finds its edge.
        page.dblclick(".mk-tl-item:has-text('Extrude 1')")
        page.wait_for_selector(".mk-dialog")
        page.locator(".mk-dialog .mk-expr").first.fill("12")
        page.click(".mk-dialog button.primary")
        vol3 = wait(lambda: (lambda v: v if v and v > vol2 + 100 else None)(page.evaluate(f"() => {{ const r = {M}.result.value; return r && !{M}.dialog.value ? r.volume : 0; }}")), 30, page=page)
        errs = page.evaluate(f"() => {M}.result.value.errors")
        print("thicker:", round(vol3, 1), errs)
        assert not errs and abs(vol3 - ((50 * 30 * 12 - math.pi * 25 * 12) - (4 - math.pi) * 50)) < 1, vol3
        page.screenshot(path=str(OUT / "03-fillet.png"))

        # STEP out.
        page.click(".mk-tabs button:has-text('MAKE')")
        with page.expect_download(timeout=60000) as dl:
            page.click(".mk-tool[data-tool='STEP']")
        step = Path(dl.value.path()).read_bytes()
        print("STEP bytes:", len(step))
        assert step.startswith(b"ISO-10303-21"), step[:40]

        page.keyboard.press("Control+s")
        saved = wait(lambda: (lambda d: d if d.get("mechanics") else None)(core.api("/api/project")["doc"]), 10, page=page)
        assert [f["type"] for f in saved["mechanics"][0]["features"]] == ["sketch", "extrude", "fillet"], saved["mechanics"][0]["features"]
finally:
    core.stop()
    shutil.rmtree(RW, ignore_errors=True)

bad = [e for e in errors if "favicon" not in e and "ResizeObserver" not in e and "willReadFrequently" not in e]
if bad:
    print("console errors:", *bad, sep="\n  ")
    raise SystemExit(1)
print("MECH FLOW OK")
