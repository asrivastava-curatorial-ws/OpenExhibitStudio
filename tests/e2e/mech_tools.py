"""Mechanics: sketch editing tools and linkages, on a writable copy of the 32-mechanism-wall example:

* a new part; a sketch: a rectangle and a line across it; Trim cuts the line at the rectangle; Fillet rounds a
  corner (the corner kept as a construction point); a circle offset outwards and mirrored about the vertical axis;
* the Waving arm assembly: its loop-closing joint and solved joints are marked; setting the crank's angle moves
  the arm (the loop stays closed); a solved joint can be unticked;
* no console errors.

python3 tests/e2e/mech_tools.py [outdir]
"""
import sys, time, json, tempfile, shutil
from pathlib import Path
from playwright.sync_api import sync_playwright
sys.path.insert(0, str(Path(__file__).parent))
from harness import Core, browser, watch_console

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/oex-mech-tools")
OUT.mkdir(parents=True, exist_ok=True)
EX = Path(__file__).resolve().parents[2] / "public/examples/32-mechanism-wall"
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
RW = Path(tempfile.mkdtemp(prefix="oex-mech-tools-"))  # a writable copy, removed at the end
core = Core(exhibit=EX, mode="serve", port=9016, monitors="1920x1080")
try:
    core.api("/api/project/save", {"doc": doc, "dir": str(RW / "exhibit")})
    with sync_playwright() as p:
        b = browser(p)
        ctx = b.new_context(viewport={"width": 1600, "height": 960})
        page = ctx.new_page()
        watch_console(page, errors)
        page.goto(core.url("/studio.html"))
        page.click(".rail button:has-text('Mechanics'):not([disabled])", timeout=30000)
        M = "window.__oexMech"
        wait(lambda: page.evaluate(f"() => {M}.part.value && {M}.result.value"), 60, page=page)
        page.click(".mk-top button:has-text('Part')")
        wait(lambda: page.evaluate(f"() => {M}.part.value && {M}.part.value.features.length === 0"), 10, page=page)
        view = page.locator(".mk-view")
        box = view.bounding_box()

        def at(x, y, z=0):
            s = page.evaluate(f"() => window.__mechView.screen([{x}, {y}, {z}])")
            return box["x"] + s[0], box["y"] + s[1]

        def click3(x, y, **kw):
            page.mouse.click(*at(x, y), **kw)

        sketch = lambda: page.evaluate(f"() => {{ const f = {M}.part.value.features.find((x) => x.type === 'sketch'); return f ? {{ geom: f.geom, cons: f.cons }} : null; }}")
        of = lambda t: [g for g in sketch()["geom"] if g["type"] == t]

        page.click(".mk-bitem:has-text('XY plane')")
        page.click(".mk-tool[data-tool='Sketch']")
        wait(lambda: page.evaluate(f"() => {M}.editSketch.value"), 10, page=page)
        time.sleep(0.8)
        page.click(".mk-tool[data-tool='Rectangle']")
        click3(0, 0)
        page.mouse.move(*at(60, 40), steps=4)
        click3(60, 40)
        wait(lambda: len(of("line")) == 4, 5, page=page)
        # A line across the top edge, then trimmed where it leaves the rectangle.
        page.keyboard.press("l")
        click3(20, 20)
        page.mouse.move(*at(20, 55), steps=3)
        click3(20, 55)
        page.keyboard.press("Escape")
        wait(lambda: len(of("line")) == 5, 5, page=page)
        page.click(".mk-tool[data-tool='Trim']")
        click3(20, 50)
        s = wait(lambda: (lambda q: q if q and max(p["y"] for p in q["geom"] if p["type"] == "point") < 41 else None)(sketch()), 5, page=page)
        assert any(c["type"] == "pointOn" for c in s["cons"]), s["cons"]
        print("trimmed: the line now ends on the top edge")

        # Fillet the far corner, radius 6.
        page.click(".mk-tool[data-tool='Fillet']")
        page.fill(".mk-sketchbar label:has-text('Radius') input", "6")
        click3(60, 40)
        arc = wait(lambda: (of("arc") or [None])[0], 5, page=page)
        assert abs(arc["r"] - 6) < 1e-6, arc
        corner = [g for g in of("point") if abs(g["x"] - 60) < 1 and abs(g["y"] - 40) < 1]
        assert corner and corner[0].get("construction"), corner
        print("filleted: R6, corner kept as a construction point")

        # A circle, offset outwards by 3, then both mirrored about the vertical axis.
        page.keyboard.press("Escape")
        page.keyboard.press("c")
        click3(25, 15)
        page.mouse.move(*at(29, 15), steps=3)
        click3(29, 15)
        wait(lambda: len(of("circle")) == 1, 5, page=page)
        page.keyboard.press("Escape")
        page.keyboard.press("Escape")
        click3(25, 19)
        wait(lambda: page.locator(".mk-tool[data-tool='Offset']").is_enabled(), 5, page=page)
        page.fill(".mk-sketchbar label:has-text('Offset') input", "3")
        page.click(".mk-tool[data-tool='Offset']")
        rs = wait(lambda: (lambda c: sorted(round(x["r"], 3) for x in c) if len(c) == 2 else None)(of("circle")), 5, page=page)
        assert rs == [4, 7], rs
        click3(25, 15 + 4)
        page.keyboard.down("Shift")
        click3(25, 15 + 7)
        page.keyboard.up("Shift")
        page.select_option(".mk-sketchbar label:has-text('Mirror about') select", "Y")
        page.click(".mk-tool[data-tool='Mirror']")
        cs = wait(lambda: (lambda c: c if len(c) == 4 else None)(of("circle")), 5, page=page)
        centres = sorted({round(next(g for g in sketch()["geom"] if g["id"] == c["c"])["x"], 3) for c in cs})
        assert centres == [-25, 25], centres
        print("offset and mirrored: circles r", rs, "centres", centres)
        page.screenshot(path=str(OUT / "01-sketch-tools.png"))
        page.click(".mk-sketchbar button:has-text('Finish sketch')")
        wait(lambda: page.evaluate(f"() => !{M}.editSketch.value"), 5, page=page)

        # The waving arm: a linkage whose loop is solved.
        page.select_option(".mk-top select", "MA-linkage")
        wait(lambda: page.evaluate("() => window.__asmView && window.__asmView.groups.size === 4 && [...window.__asmView.groups.values()].every((g) => g.children.length > 0)"), 90, page=page)
        marks = page.locator(".mk-bitem:has-text('Arm pin')").inner_text()
        assert "↺" in marks, marks
        assert "≈" in page.locator(".mk-bitem:has-text('Arm axle')").inner_text()
        hand = lambda: page.evaluate("() => { const e = window.__asmView.groups.get('C-arm').matrix.elements; return [e[0], e[1], e[2]].map((x) => +x.toFixed(3)); }")
        before = hand()
        page.click(".mk-bitem:has-text('Crank axle')")
        page.locator(".mk-asm-panel input[type=number]").first.fill("90")
        wait(lambda: hand() != before, 10, page=page)
        after = hand()
        assert page.locator(".mk-bad").count() == 0, "a loop does not fit"
        print("crank at 90°: the arm turned", before, "→", after)
        page.screenshot(path=str(OUT / "02-linkage.png"))
        page.click(".mk-bitem:has-text('Arm axle')")
        page.locator(".mk-asm-panel label:has-text('Solved')").click()
        wait(lambda: not page.evaluate("() => window.__oexMech.mechDoc.value.joints.find((j) => j.id === 'J-arm').solved"), 5, page=page)
        # Without the arm solved the loop cannot close at this crank angle: the closing joint says so.
        page.click(".mk-bitem:has-text('Arm pin')")
        wait(lambda: page.locator(".mk-asm-panel .mk-bad").count() == 1, 10, page=page)
        print("unsolved: the arm pin reports the open loop")
finally:
    core.stop()
    shutil.rmtree(RW, ignore_errors=True)

bad = [e for e in errors if "favicon" not in e and "ResizeObserver" not in e and "willReadFrequently" not in e]
if bad:
    print("console errors:", *bad, sep="\n  ")
    raise SystemExit(1)
print("MECH TOOLS OK")
