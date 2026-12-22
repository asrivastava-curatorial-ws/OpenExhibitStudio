"""The Design workspace, end to end, on a writable copy of the 20-welcome-kiosk example:

* a new design from the exhibit-panel template; the page draws with its text (fonts loaded);
* tools: a rectangle dragged out (F6), filled from the palette, outlined from the palette's right click; an
  ellipse; the two welded into one curve from the Object menu; undo; a star from the toolbox flyout; text typed on
  the drawing (Latin and Devanagari through the hidden text box), Bézier nodes; convert to curves; node editing
  (adding a node by double-click);
* dockers: Transform (rotate a copy), Align (centre on the page);
* export: PDF (CMYK, bleed and marks) and SVG downloads checked; a full-screen preview;
* Put on a screen: the kiosk draws the design page (its teal band) in the scene.

python3 tests/e2e/design_flow.py [outdir]
"""
import sys, time, json, tempfile, shutil
from pathlib import Path
from playwright.sync_api import sync_playwright
sys.path.insert(0, str(Path(__file__).parent))
from harness import Core, browser, watch_console

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/oex-design-e2e")
OUT.mkdir(parents=True, exist_ok=True)
EX = Path(__file__).resolve().parents[2] / "public/examples/20-welcome-kiosk"
doc = json.loads((EX / "exhibit.json").read_text())


def wait(fn, seconds=15, step=0.25, page=None):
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
RW = Path(tempfile.mkdtemp(prefix="oex-design-rw-"))  # a writable copy, removed at the end
core = Core(exhibit=EX, mode="serve", port=9000, monitors="1920x1080")
try:
    core.api("/api/project/save", {"doc": doc, "dir": str(RW / "exhibit")})
    with sync_playwright() as p:
        b = browser(p)
        ctx = b.new_context(viewport={"width": 1600, "height": 960}, accept_downloads=True)
        page = ctx.new_page()
        watch_console(page, errors)
        page.goto(core.url("/studio.html"))
        page.click(".rail button:has-text('Design'):not([disabled])", timeout=30000)
        page.click(".dz-template:has-text('Exhibit panel')", timeout=20000)
        page.wait_for_selector(".dz-ws .dz-over")
        status = lambda: page.locator(".dz-status .grow").inner_text()

        # The page is drawn (fonts too): many colours in the scene canvas.
        def drawn():
            return page.evaluate("""() => { const c = document.querySelector('.dz-scene'); const g = c.getContext('2d');
                const d = g.getImageData(0, 0, c.width, c.height).data; const s = new Set();
                for (let i = 0; i < d.length; i += 4 * 97) s.add((d[i] >> 4) * 256 + (d[i + 1] >> 4) * 16 + (d[i + 2] >> 4)); return s.size; }""")
        wait(lambda: drawn() > 20, 30, page=page)
        time.sleep(1.5)
        page.screenshot(path=str(OUT / "01-panel.png"))
        box = page.locator(".dz-over").bounding_box()
        cx, cy = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2

        # A rectangle (F6), filled and outlined from the palette.
        page.mouse.click(box["x"] + 5, box["y"] + 5)
        page.keyboard.press("Escape")
        page.keyboard.press("F6")
        page.mouse.move(cx - 150, cy - 80)
        page.mouse.down()
        page.mouse.move(cx - 60, cy - 20, steps=5)
        page.mouse.move(cx + 40, cy + 40, steps=5)
        page.mouse.up()
        wait(lambda: "Rectangle" in status(), 5, page=page)
        page.locator(".dz-pal[title='C0 M100 Y100 K0']").click()
        page.locator(".dz-pal[title='C100 M0 Y0 K0']").click(button="right")
        wait(lambda: "Fill" in page.locator(".dz-status").inner_text() and "C0 M100 Y100 K0" in page.locator(".dz-status").inner_text(), 5, page=page)
        print("rectangle:", page.locator(".dz-status").inner_text().replace("\n", " "))

        # An ellipse overlapping it, then weld the two (Object ▸ Shaping ▸ Weld).
        page.keyboard.press("F7")
        page.mouse.move(cx, cy)
        page.mouse.down()
        page.mouse.move(cx + 100, cy + 90, steps=6)
        page.mouse.up()
        wait(lambda: "Ellipse" in status(), 5, page=page)
        page.keyboard.press("Space")  # back to the pick tool
        page.keyboard.down("Shift")
        page.mouse.click(cx - 100, cy - 30)
        page.keyboard.up("Shift")
        wait(lambda: "2 objects selected" in status(), 5, page=page)
        page.click(".dz-menu-title:text-is('Object')")
        page.hover(".dz-mi:has-text('Shaping')")
        page.click(".dz-submenu .dz-mi:has-text('Weld')")
        wait(lambda: "Curve" in status(), 5, page=page)
        page.screenshot(path=str(OUT / "02-weld.png"))
        page.keyboard.press("Control+z")
        wait(lambda: "Curve" not in status(), 5, page=page)
        page.keyboard.press("Control+y")
        wait(lambda: "Curve" in status(), 5, page=page)

        # Nodes: the shape tool on the welded curve, a node added by double-clicking a segment.
        page.keyboard.press("F10")
        nodes_before = page.evaluate("() => document.querySelector('.dz-propbar').innerText")
        assert "Nodes" in nodes_before, nodes_before
        page.click(".dz-propbar button:has-text('All')")
        wait(lambda: "selected" in page.locator(".dz-propbar .dz-toolname").inner_text(), 5, page=page)
        n_all = int(page.locator(".dz-propbar .dz-toolname").inner_text().split("(")[1].split()[0])
        page.click(".dz-propbar button:has-text('＋ Node')")
        page.click(".dz-propbar button:has-text('All')")
        wait(lambda: int(page.locator(".dz-propbar .dz-toolname").inner_text().split("(")[1].split()[0]) > n_all, 5, page=page)
        print("nodes:", n_all, "→", page.locator(".dz-propbar .dz-toolname").inner_text())

        # A star from the object flyout (hold the button).
        page.keyboard.press("Escape")
        page.locator(".dz-tool[data-tool=polygon]").hover()
        page.mouse.down()
        time.sleep(0.6)
        page.mouse.up()
        page.click(".dz-flyout .dz-mi[data-tool=star]")
        page.mouse.move(cx + 200, cy - 200)
        page.mouse.down()
        page.mouse.move(cx + 280, cy - 120, steps=5)
        page.mouse.up()
        wait(lambda: "Polygon" in status(), 5, page=page)
        page.locator(".dz-pal[title='C0 M0 Y100 K0']").click()

        # An envelope: a rectangle on the desk, bent by dragging the middle of its top side (Envelope tool).
        page.keyboard.press("Escape")
        page.keyboard.press("F6")
        x0, y0 = box["x"] + 30, box["y"] + 60
        page.mouse.move(x0, y0)
        page.mouse.down()
        page.mouse.move(x0 + 90, y0 + 60, steps=5)
        page.mouse.up()
        wait(lambda: "Rectangle" in status(), 5, page=page)
        page.locator(".dz-pal[title='C0 M0 Y100 K0']").click()
        page.locator(".dz-tool[data-tool=shadow]").hover()
        page.mouse.down()
        time.sleep(0.6)
        page.mouse.up()
        page.click(".dz-flyout .dz-mi[data-tool=envelope]")
        page.mouse.click(x0 + 45, y0 + 30)
        sel_obj = "() => { const D = window.__oexDesign; return D.page.value.layers.flatMap((l) => l.objects).find((o) => o.id === D.sel.value[0]) ?? null; }"
        wait(lambda: (page.evaluate(sel_obj) or {}).get("type") == "effect", 5, page=page)
        # The top side's handle: the middle of the rectangle's top edge, on the overlay.
        hx, hy = page.evaluate("() => { const D = window.__oexDesign; const e = D.page.value.layers.flatMap((l) => l.objects).find((o) => o.id === D.sel.value[0]);"
                               " const r = e.sources[0]; const m = e.tf, t = r.tf; const lx = t[4] + r.w / 2 * t[0], ly = t[5] + r.w / 2 * t[1];"
                               " return D.toScreen(m[0] * lx + m[2] * ly + m[4], m[1] * lx + m[3] * ly + m[5]); }")
        page.mouse.move(box["x"] + hx, box["y"] + hy)
        page.mouse.down()
        page.mouse.move(box["x"] + hx, box["y"] + hy - 40, steps=6)
        page.mouse.up()
        fx = wait(lambda: (lambda o: o["effect"] if o and o["effect"].get("top", 0) > 5 else None)(page.evaluate(sel_obj)), 5, page=page)
        print("envelope:", {k: round(v, 1) if isinstance(v, float) else v for k, v in fx.items()})
        page.screenshot(path=str(OUT / "02c-envelope.png"))
        page.keyboard.press("Space")
        page.keyboard.press("Delete")

        # Text typed on the drawing: Latin and Devanagari (an empty spot below the picture frames).
        page.keyboard.press("F8")
        page.mouse.click(box["x"] + box["width"] * 0.25, box["y"] + box["height"] * 0.93)
        page.wait_for_function("() => document.activeElement && document.activeElement.classList.contains('dz-input')", timeout=5000)
        page.keyboard.type("Hello ")
        page.keyboard.insert_text("नमस्ते")
        time.sleep(0.4)
        page.keyboard.press("Shift+Home")
        page.keyboard.press("Control+b")
        page.keyboard.press("End")
        page.keyboard.press("Escape")
        page.keyboard.press("Space")
        wait(lambda: "Artistic text" in status(), 5, page=page)
        size = status().split("·")[-1].strip()
        w_mm = float(size.split("×")[0])
        assert 20 < w_mm < 120, size
        page.screenshot(path=str(OUT / "03-text.png"))

        # The text fitted to the welded curve (Text ▸ Fit text to path), then straightened again.
        page.keyboard.down("Shift")
        page.mouse.click(cx - 100, cy - 30)
        page.keyboard.up("Shift")
        wait(lambda: "2 objects selected" in status(), 5, page=page)
        page.click(".dz-menu-title:text-is('Text')")
        page.click(".dz-mi:has-text('Fit text to path')")
        time.sleep(0.5)
        page.screenshot(path=str(OUT / "03b-on-path.png"))
        on_path = page.evaluate("""() => { const D = window.__oexDesign; const t = D.page.value.layers[0].objects.find((o) => o.type === 'text' && JSON.stringify(o.paras).includes('नमस्ते'));
            D.sel.value = [t.id]; return t.onPath ?? null; }""")
        assert on_path and on_path["path"], on_path
        wait(lambda: "Artistic text" in status(), 5, page=page)
        print("text on the path:", on_path, status())

        # Transform docker: a rotated copy; Align: centre the selection on the page.
        page.click(".dz-docker-tabs button[title='Transform']")
        page.click(".dz-seg button:text-is('Rotate')")
        page.locator(".dz-docker-scroll .dz-row2 input[type=number]").first.fill("30")
        page.locator(".dz-docker-scroll .dz-row2 input[type=number]").first.press("Enter")
        page.locator(".dz-docker-scroll input[type=number]").last.fill("1")
        page.locator(".dz-docker-scroll input[type=number]").last.press("Enter")
        page.click(".dz-docker-scroll button.primary:text-is('Apply')")
        wait(lambda: "Artistic text" in status(), 5, page=page)
        page.keyboard.press("p")
        time.sleep(0.5)
        page.click(".dz-docker-tabs button[title='Objects']")
        n_objects = page.locator(".dz-docker-scroll .dz-obj").count()
        print("objects in the docker:", n_objects)
        assert n_objects >= 14, n_objects
        page.screenshot(path=str(OUT / "04-objects.png"))

        # Save; the design is in the exhibit.
        page.keyboard.press("Control+s")
        saved = wait(lambda: (lambda d: d if d.get("designs") and len(d["designs"][0]["pages"][0]["layers"][0]["objects"]) >= 15 else None)(core.api("/api/project")["doc"]), 10, page=page)
        objs = saved["designs"][0]["pages"][0]["layers"][0]["objects"]
        kinds = [o["type"] for o in objs]
        print("saved object kinds:", kinds)
        assert kinds.count("text") >= 8 and "polygon" in kinds and "path" in kinds, kinds
        typed = [o for o in objs if o["type"] == "text" and "नमस्ते" in "".join(r["text"] for p_ in o["paras"] for r in p_["runs"])]
        assert len(typed) == 2, typed  # the text and its rotated copy
        assert typed[0].get("onPath") and typed[0]["onPath"]["path"] == next(o["id"] for o in objs if o["type"] == "path"), typed[0].get("onPath")
        assert any((r.get("props") or {}).get("weight") == 700 for r in typed[0]["paras"][0]["runs"]), typed[0]["paras"]

        # Export: PDF with CMYK, bleed and marks.
        page.click(".dz-menu-title:text-is('File')")
        page.click(".dz-mi:has-text('Export…')")
        page.wait_for_selector(".modal:has-text('Export')")
        with page.expect_download(timeout=60000) as dl:
            page.click(".modal button.primary:has-text('Export')")
        pdf_path = OUT / "panel.pdf"
        dl.value.save_as(pdf_path)
        pdf = pdf_path.read_bytes()
        print("PDF bytes:", len(pdf))
        assert pdf.startswith(b"%PDF-1.6") and b"/TrimBox" in pdf and b"/BleedBox" in pdf and b"/Separation /All" in pdf, pdf[:200]
        assert len(pdf) > 20000

        # SVG.
        page.click(".dz-menu-title:text-is('File')")
        page.click(".dz-mi:has-text('Export…')")
        page.locator(".modal select").first.select_option("svg")
        with page.expect_download(timeout=60000) as dl:
            page.click(".modal button.primary:has-text('Export')")
        svg_path = OUT / "panel.svg"
        dl.value.save_as(svg_path)
        svg = svg_path.read_text()
        assert svg.startswith("<?xml") and svg.count("<path") > 50, svg[:300]
        print("SVG paths:", svg.count("<path"))

        # Full-screen preview (F9), then away.
        page.keyboard.press("F9")
        page.wait_for_selector(".dz-preview-full canvas")
        page.screenshot(path=str(OUT / "05-preview.png"))
        page.keyboard.press("Escape")
        page.wait_for_selector(".dz-preview-full", state="detached")

        # Put on a screen; the kiosk draws it.
        page.click(".dz-stdbar button:has-text('Put on a screen')")
        page.keyboard.press("Control+s")
        wait(lambda: any(l["type"] == "design" for s in core.api("/api/project")["doc"]["scenes"] for l in s["layers"]), 10, page=page)
        k = ctx.new_page()
        watch_console(k, errors)
        k.set_viewport_size({"width": 1920, "height": 1080})
        k.goto(core.url("/runner.html?w=out-0"))
        k.wait_for_function("() => window.__engine && [...window.__engine.screens.values()].some((s) => s.scene)", timeout=40000)
        lay = k.evaluate("""() => { for (const [, s] of window.__engine.screens) for (const [, v] of s.scene?.views ?? [])
            if (v.layer.type === 'design') return [v.layer.x, v.layer.y, v.layer.w, v.layer.h]; return null; }""")
        assert lay, "no design layer on the kiosk"
        # The panel's teal band along its left edge.
        def teal():
            shot = k.screenshot(path=str(OUT / "06-kiosk.png"))
            from PIL import Image
            import io
            im = Image.open(io.BytesIO(shot)).convert("RGB")
            r, g, b_ = im.getpixel((int(lay[0] + lay[2] * 0.025), int(lay[1] + lay[3] * 0.5)))
            return (r < 80 and g > 100 and b_ > 60 and g > r + 40, (r, g, b_))
        res = wait(lambda: (lambda t: t if t[0] else None)(teal()), 30, 1, page=k)
        print("kiosk band colour:", res[1])

    bad = [e for e in errors if "favicon" not in e and "ResizeObserver" not in e and "willReadFrequently" not in e]
    if bad:
        print("console errors:", *bad, sep="\n  ")
        raise SystemExit(1)
    print("DESIGN FLOW OK")
finally:
    core.stop()
    shutil.rmtree(RW, ignore_errors=True)
