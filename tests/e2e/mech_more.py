"""Mechanics: an assembly and a 2D drawing, on a writable copy of the 20-welcome-kiosk example with two parts in it
(a base with a pin, an arm with a hole) and an assembly of them:

* the assembly: both parts built and shown; a joint made by picking the arm's hole and the pin's top; turned to 90°
  (the arm turns about the pin); a parts list (CSV) downloaded;
* a drawing: a rectangle, a circle, a dimension and lines typed on the command line (absolute, relative and polar
  points); a view of the base placed (its front, hidden lines dashed); DXF and PDF downloaded and checked.

python3 tests/e2e/mech_more.py [outdir]
"""
import sys, time, json, tempfile, shutil
from pathlib import Path
from playwright.sync_api import sync_playwright
sys.path.insert(0, str(Path(__file__).parent))
from harness import Core, browser, watch_console

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/oex-mech-more-e2e")
OUT.mkdir(parents=True, exist_ok=True)
EX = Path(__file__).resolve().parents[2] / "public/examples/20-welcome-kiosk"
doc = json.loads((EX / "exhibit.json").read_text())

P = lambda i, x, y: {"id": i, "type": "point", "x": x, "y": y}
Ln = lambda i, a, b: {"id": i, "type": "line", "a": a, "b": b}
rect = lambda w, h: [P("p1", 0, 0), P("p2", w, 0), P("p3", w, h), P("p4", 0, h), Ln("l1", "p1", "p2"), Ln("l2", "p2", "p3"), Ln("l3", "p3", "p4"), Ln("l4", "p4", "p1")]
base = {"id": "MP-base", "kind": "part", "name": "Base", "unit": "mm", "params": [], "material": {"name": "Aluminium", "density": 2700, "color": "#d0d4d9", "metal": True}, "features": [
    {"id": "S1", "name": "Sketch 1", "type": "sketch", "plane": {"kind": "std", "name": "XY"}, "geom": rect(80, 40) + [P("c", 60, 20), {"id": "k", "type": "circle", "c": "c", "r": 6}], "cons": []},
    {"id": "E1", "name": "Extrude 1", "type": "extrude", "sketch": "S1", "extent": {"kind": "distance", "value": "10"}, "op": "new"},
    {"id": "PIN", "name": "Pin", "type": "primitive", "shape": "cylinder", "plane": {"kind": "std", "name": "XY", "offset": "10"}, "at": ["20", "20"], "size": {"diameter": "8", "height": "20"}, "op": "join"}]}
arm = {"id": "MP-arm", "kind": "part", "name": "Arm", "unit": "mm", "params": [], "material": {"name": "PLA", "density": 1240, "color": "#58a6ff"}, "features": [
    {"id": "S1", "name": "Sketch 1", "type": "sketch", "plane": {"kind": "std", "name": "XY"}, "geom": rect(60, 12) + [P("c", 6, 6), {"id": "k", "type": "circle", "c": "c", "r": 4.2}], "cons": []},
    {"id": "E1", "name": "Extrude 1", "type": "extrude", "sketch": "S1", "profiles": [0], "extent": {"kind": "distance", "value": "5"}, "op": "new"}]}
asm = {"id": "MA-1", "kind": "assembly", "name": "Swing arm", "unit": "mm", "params": [], "components": [
    {"id": "C-base", "name": "Base", "part": "MP-base", "place": [0, 0, 0, 0, 0, 0], "grounded": True},
    {"id": "C-arm", "name": "Arm", "part": "MP-arm", "place": [0, 60, 0, 0, 0, 0]}], "joints": []}
doc["mechanics"] = [base, arm, asm]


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
RW = Path(tempfile.mkdtemp(prefix="oex-mech-more-rw-"))  # a writable copy, removed at the end
core = Core(exhibit=EX, mode="serve", port=9014, monitors="1920x1080")
try:
    core.api("/api/project/save", {"doc": doc, "dir": str(RW / "exhibit")})
    with sync_playwright() as p:
        b = browser(p)
        page = b.new_context(viewport={"width": 1600, "height": 960}, accept_downloads=True).new_page()
        watch_console(page, errors)
        page.goto(core.url("/studio.html"))
        page.click(".rail button:has-text('Mechanics'):not([disabled])", timeout=30000)
        page.wait_for_selector(".mk-top select")

        # The assembly: built parts, a joint from two picks, turned.
        page.select_option(".mk-top select", "MA-1")
        wait(lambda: page.evaluate("() => window.__asmView && window.__asmView.groups.size === 2 && [...window.__asmView.groups.values()].every((g) => g.children.length > 0)"), 60, page=page)
        box = page.locator(".mk-view").bounding_box()
        sc = lambda c, x, y, z: (lambda s: (box["x"] + s[0], box["y"] + s[1]))(page.evaluate(f"() => window.__asmView.screenOf('{c}', {x}, {y}, {z})"))
        page.click(".mk-tool[data-tool='Joint']")
        page.mouse.move(*sc("C-arm", 10.2, 6, 0), steps=3)
        page.mouse.click(*sc("C-arm", 10.2, 6, 0))
        page.mouse.move(*sc("C-base", 23.9, 20, 30), steps=3)
        page.mouse.click(*sc("C-base", 23.9, 20, 30))
        j = wait(lambda: page.evaluate("() => { const a = window.__oexMech.mechDoc.value; return a.joints.length ? a.joints[0] : null; }"), 5, page=page)
        assert j["parent"] == "C-base" and j["child"] == "C-arm" and [round(v, 3) for v in j["a"]["at"]] == [20, 20, 30], j
        origin = lambda: page.evaluate("() => { const m = window.__asmView.groups.get('C-arm').matrix.elements; return [m[12], m[13], m[14]].map((v) => +v.toFixed(3)); }")
        xaxis = lambda: page.evaluate("() => { const m = window.__asmView.groups.get('C-arm').matrix.elements; return [m[0], m[1]].map((v) => +v.toFixed(3)); }")
        wait(lambda: origin() == [14, 14, 30], 5, page=page)
        page.locator(".mk-asm-panel input[type=number]").first.fill("90")
        wait(lambda: xaxis() == [0, 1], 5, page=page)
        print("joint:", j["kind"], "arm origin", origin(), "turned x axis", xaxis())
        page.screenshot(path=str(OUT / "01-assembly.png"))
        with page.expect_download(timeout=60000) as dl:
            page.click(".mk-tool[data-tool='Parts list']")
        csv = Path(dl.value.path()).read_text()
        print("parts list:", csv.strip().splitlines())
        assert "Base" in csv and "Arm" in csv and "Aluminium" in csv, csv

        # A drawing from the command line.
        page.click(".mk-top button:has-text('Drawing')")
        page.wait_for_selector(".mk-cmd")

        def cmdline(*vals):
            for v in vals:
                page.fill(".mk-cmd", v)
                page.press(".mk-cmd", "Enter")
                time.sleep(0.1)

        cmdline("REC", "20,20", "120,70")
        cmdline("C", "70,45", "10")
        cmdline("DLI", "20,20", "120,20", "70,10")
        cmdline("L", "20,100", "@40,0", "@40<90", "")
        ents = page.evaluate("() => window.__oexMech.mechDoc.value.entities")
        assert [e["type"] for e in ents] == ["polyline", "circle", "dim", "line", "line"], [e["type"] for e in ents]
        assert ents[4]["b"] == [60, 140] or [round(v, 6) for v in ents[4]["b"]] == [60, 140], ents[4]
        # A view of the base.
        page.locator(".mk-draft-side .mk-row:has-text('Part') select").select_option("MP-base")
        page.click(".mk-draft-side button:has-text('Place the view')")
        dbox = page.locator(".mk-view").bounding_box()
        sp = page.evaluate("() => window.__draftView.toScreen([200, 60])")
        page.mouse.click(dbox["x"] + sp[0], dbox["y"] + sp[1])
        wait(lambda: page.evaluate("() => window.__oexMech.mechDoc.value.entities.some((e) => e.type === 'view')"), 5, page=page)
        time.sleep(3)
        page.screenshot(path=str(OUT / "02-drawing.png"))
        with page.expect_download(timeout=60000) as dl:
            page.click(".mk-tool[data-tool='DXF']")
        dxf = Path(dl.value.path()).read_text()
        print("DXF bytes:", len(dxf), "LINE entities:", dxf.count("\nLINE\n"))
        assert "LWPOLYLINE" in dxf and "CIRCLE" in dxf and dxf.count("\nLINE\n") > 10, "the view's lines go out too"
        with page.expect_download(timeout=60000) as dl:
            page.click(".mk-tool[data-tool='PDF']")
        pdf = Path(dl.value.path()).read_bytes()
        (OUT / "drawing.pdf").write_bytes(pdf)
        print("PDF bytes:", len(pdf))
        assert pdf.startswith(b"%PDF-1.6") and len(pdf) > 5000, len(pdf)
finally:
    core.stop()
    shutil.rmtree(RW, ignore_errors=True)

bad = [e for e in errors if "favicon" not in e and "ResizeObserver" not in e and "willReadFrequently" not in e]
if bad:
    print("console errors:", *bad, sep="\n  ")
    raise SystemExit(1)
print("MECH MORE OK")
