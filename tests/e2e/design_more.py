"""More of the Design workspace: print merge, bitmaps, tracing, importing SVG and printing.

* the object-label template with a CSV of three objects (Print merge dialog, file chooser, preview row);
* PDF export with merge: one page per row; 2-up imposition on A4 sheets;
* the QR code converted to a bitmap, then traced back into shapes (line art);
* an SVG drawing imported (shapes, gradient, text);
* printing: the print page lays the labels out on sheets.

python3 tests/e2e/design_more.py [outdir]
"""
import sys, time, json, tempfile, shutil, re
from pathlib import Path
from playwright.sync_api import sync_playwright
sys.path.insert(0, str(Path(__file__).parent))
from harness import Core, browser, watch_console

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/oex-design-more-e2e")
OUT.mkdir(parents=True, exist_ok=True)
EX = Path(__file__).resolve().parents[2] / "public/examples/20-welcome-kiosk"
doc = json.loads((EX / "exhibit.json").read_text())
TMP = Path(tempfile.mkdtemp(prefix="oex-design-files-"))
CSV = TMP / "labels.csv"
CSV.write_text(
    "title,maker,year,text,url,number\n"
    "Steam engine model,Museum workshop,1925,\"A working model with a brass boiler, shown cut open.\",https://example.org/o/1,VITM-001\n"
    "Telegraph key,Unknown maker,1890,Morse code was tapped out on keys like this one.,https://example.org/o/2,VITM-002\n"
    "Slide rule,Drawing office,1950,Engineers multiplied with sliding scales before calculators.,https://example.org/o/3,VITM-003\n")
SVG = TMP / "logo.svg"
SVG.write_text("""<svg xmlns="http://www.w3.org/2000/svg" width="80mm" height="40mm" viewBox="0 0 160 80">
  <defs><linearGradient id="g"><stop offset="0" stop-color="#1f6feb"/><stop offset="1" stop-color="#3fb950"/></linearGradient></defs>
  <rect x="2" y="2" width="156" height="76" rx="10" fill="url(#g)"/>
  <circle cx="40" cy="40" r="22" fill="#ffffff" stroke="#0d1117" stroke-width="3"/>
  <text x="70" y="48" font-size="22" font-weight="bold" fill="#ffffff">Logo</text>
</svg>""")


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


def menu(page, title, item, sub=None):
    page.click(f".dz-menu-title:text-is('{title}')")
    if sub:
        page.hover(f".dz-mi:has-text('{item}')")
        page.click(f".dz-submenu .dz-mi:has-text('{sub}')")
    else:
        page.click(f".dz-mi:has-text('{item}')")


errors = []
RW = Path(tempfile.mkdtemp(prefix="oex-design-more-rw-"))  # a writable copy, removed at the end
core = Core(exhibit=EX, mode="serve", port=9004, monitors="1920x1080")
try:
    core.api("/api/project/save", {"doc": doc, "dir": str(RW / "exhibit")})
    with sync_playwright() as p:
        b = browser(p)
        ctx = b.new_context(viewport={"width": 1600, "height": 960}, accept_downloads=True)
        page = ctx.new_page()
        watch_console(page, errors)
        page.goto(core.url("/studio.html"))
        page.click(".rail button:has-text('Design'):not([disabled])", timeout=30000)
        page.click(".dz-template:has-text('Object label')", timeout=20000)
        page.wait_for_function("() => window.__oexDesign && window.__oexDesign.fontsReady.value", timeout=30000)
        status = lambda: page.locator(".dz-status .grow").inner_text()

        # Print merge: the CSV, three rows, a preview of the second.
        menu(page, "File", "Print merge…")
        page.wait_for_selector(".modal:has-text('Print merge')")
        with page.expect_file_chooser() as fc:
            page.click(".modal button:has-text('Add a CSV file…')")
        fc.value.set_files(str(CSV))
        wait(lambda: page.locator(".modal p:has-text('rows')").count() and "3" in page.locator(".modal p:has-text('rows') b").inner_text(), 15, page=page)
        fields = page.locator(".modal button.small:has-text('{{')").all_inner_texts()
        print("merge fields:", fields)
        assert "{{title}}" in fields and "{{url}}" in fields, fields
        page.locator(".modal input[type=number]").last.fill("2")
        page.locator(".modal input[type=number]").last.press("Enter")
        page.wait_for_selector(".dz-mergeprev canvas")
        time.sleep(0.5)
        page.screenshot(path=str(OUT / "01-merge.png"))
        page.click(".modal button.primary:has-text('Done')")

        # PDF with merge: a page per row; then two up on A4.
        def export_pdf(name, setup):
            menu(page, "File", "Export…")
            page.wait_for_selector(".modal:has-text('Export')")
            setup()
            with page.expect_download(timeout=60000) as dl:
                page.click(".modal button.primary:has-text('Export')")
            path = OUT / name
            dl.value.save_as(path)
            return path.read_bytes()

        def merge_on():
            page.locator(".modal label:has-text('Print merge') input").check()
        pdf = export_pdf("labels.pdf", merge_on)
        pages = len(re.findall(rb"/Type /Page /Parent", pdf))
        print("merged PDF pages:", pages, len(pdf), "bytes")
        assert pages == 3, pages

        def two_up():
            merge_on()
            page.locator(".modal label:has-text('Imposition') select").select_option("2x1")
        pdf2 = export_pdf("labels-2up.pdf", two_up)
        sheets = len(re.findall(rb"/Type /Page /Parent", pdf2))
        print("2-up sheets:", sheets)
        assert sheets == 2, sheets

        # The QR code to a bitmap, then traced back to shapes.
        page.evaluate("""() => { const D = window.__oexDesign; const q = D.page.value.layers[0].objects.find((o) => o.type === 'barcode'); D.sel.value = [q.id]; }""")
        wait(lambda: "Barcode" in status(), 5, page=page)
        menu(page, "Bitmaps", "Convert to bitmap…")
        page.click(".modal button.primary:has-text('Convert')")
        wait(lambda: "Picture" in status(), 20, page=page)
        menu(page, "Bitmaps", "Trace bitmap…")
        page.locator(".modal select").first.select_option("lineart")
        page.click(".modal button.primary:has-text('Trace')")
        wait(lambda: "Group" in status(), 30, page=page)
        page.screenshot(path=str(OUT / "02-traced.png"))
        traced = page.evaluate("""() => { const D = window.__oexDesign; const g = D.page.value.layers[0].objects.find((o) => o.type === 'group' && o.name === 'Traced picture'); return g ? g.children.length : 0; }""")
        print("traced shapes:", traced)
        assert traced >= 1, traced

        # An SVG drawing imported.
        page.keyboard.press("Escape")
        with page.expect_file_chooser() as fc:
            menu(page, "File", "Import…")
        fc.value.set_files(str(SVG))
        wait(lambda: page.evaluate("""() => { const D = window.__oexDesign; const g = D.page.value.layers[0].objects.find((o) => o.type === 'group' && o.name === 'logo'); return g ? g.children.map((c) => c.type).join(',') : ''; }"""), 15, page=page)
        kinds = page.evaluate("""() => { const D = window.__oexDesign; const g = D.page.value.layers[0].objects.find((o) => o.type === 'group' && o.name === 'logo'); return g.children.map((c) => [c.type, c.fill && c.fill.kind]); }""")
        print("imported:", kinds)
        assert ["rect", "fountain"] in kinds and ["ellipse", "solid"] in kinds and any(k[0] == "text" for k in kinds), kinds
        time.sleep(0.5)
        page.screenshot(path=str(OUT / "03-import.png"))

        # A PDF read back as vectors: the merged labels, a page each.
        before = page.evaluate("() => window.__oexDesign.design.value.pages.length")
        with page.expect_file_chooser() as fc:
            menu(page, "File", "Import…")
        fc.value.set_files(str(OUT / "labels.pdf"))
        wait(lambda: page.evaluate("() => window.__oexDesign.design.value.pages.length") == before + 3, 60, page=page)
        info = page.evaluate("""() => { const D = window.__oexDesign; const pg = D.design.value.pages[D.design.value.pages.length - 2]; const count = {};
            const walk = (l) => l.forEach((o) => { count[o.type] = (count[o.type] || 0) + 1; if (o.type === 'group') walk(o.children); if (o.type === 'clip') walk(o.contents); });
            walk(pg.layers[0].objects); return [pg.w, pg.h, count]; }""")
        print("PDF page read back:", info)
        assert info[2].get("path", 0) > 30, info
        page.evaluate("() => { const D = window.__oexDesign; D.view.value = { zoom: 0, x: 0, y: 0 }; }")
        time.sleep(0.5)
        page.screenshot(path=str(OUT / "04-pdf-in.png"))

        # PowerClip: a circle placed inside a square, then its contents edited in place (double-click) and finished.
        sel_ids = lambda: page.evaluate("() => window.__oexDesign.sel.value")
        page.keyboard.press("Escape")
        page.keyboard.press("F6")
        bx = page.locator(".dz-over").bounding_box()
        x1, y1 = bx["x"] + 40, bx["y"] + bx["height"] - 160
        page.mouse.move(x1, y1)
        page.mouse.down()
        page.mouse.move(x1 + 80, y1 + 80, steps=4)
        page.mouse.up()
        page.locator(".dz-pal[title='C0 M0 Y100 K0']").click()
        square_id = wait(lambda: (sel_ids() or [None])[0], 5, page=page)
        page.keyboard.press("F7")
        page.mouse.move(x1 + 40, y1 + 40)
        page.mouse.down()
        page.mouse.move(x1 + 120, y1 + 120, steps=4)
        page.mouse.up()
        page.locator(".dz-pal[title='C100 M0 Y0 K0']").click()
        circle_id = wait(lambda: (lambda s: s[0] if s and s[0] != square_id else None)(sel_ids()), 5, page=page)
        page.keyboard.press("Space")
        page.evaluate(f"() => {{ window.__oexDesign.sel.value = ['{circle_id}', '{square_id}']; }}")
        menu(page, "Object", "PowerClip", "Place inside the last selected")
        clip = wait(lambda: page.evaluate("() => { const D = window.__oexDesign; const o = D.page.value.layers.flatMap((l) => l.objects).find((o) => o.type === 'clip'); return o ? [o.id, o.contents.map((k) => [k.id, k.tf])] : null; }"), 5, page=page)
        clip_id, contents = clip
        assert contents[0][0] == circle_id, clip
        page.mouse.dblclick(x1 + 20, y1 + 20)
        page.wait_for_selector(".dz-clipbar", timeout=5000)
        # The circle's part outside the square can be picked now, and nudged.
        page.mouse.click(x1 + 110, y1 + 110)
        wait(lambda: sel_ids() == [circle_id], 5, page=page)
        page.keyboard.press("ArrowRight")
        moved_tf = wait(lambda: (lambda o: o if o and o[0][1] != contents[0][1] else None)(page.evaluate(f"() => {{ const D = window.__oexDesign; const o = D.page.value.layers.flatMap((l) => l.objects).find((o) => o.id === '{clip_id}'); return o.contents.map((k) => [k.id, k.tf]); }}")), 5, page=page)
        print("PowerClip contents moved:", contents[0][1][4:], "→", moved_tf[0][1][4:])
        page.screenshot(path=str(OUT / "03b-powerclip-edit.png"))
        page.keyboard.press("Escape")
        page.keyboard.press("Escape")
        wait(lambda: page.locator(".dz-clipbar").count() == 0 and sel_ids() == [clip_id], 5, page=page)
        page.keyboard.press("Delete")

        # Symbols: a rectangle made a symbol, a second copy inserted from the docker; the first copy changed and the
        # symbol updated from it changes the second one too.
        page.keyboard.press("Escape")
        page.keyboard.press("F6")
        x2, y2 = x1, y1 - 130
        page.mouse.move(x2, y2)
        page.mouse.down()
        page.mouse.move(x2 + 60, y2 + 50, steps=4)
        page.mouse.up()
        page.locator(".dz-pal[title='C0 M100 Y0 K0']").click()
        rect_id = wait(lambda: (sel_ids() or [None])[0], 5, page=page)
        page.keyboard.press("Space")
        menu(page, "Object", "Symbols", "New symbol from the selection")
        page.wait_for_selector(".modal input")
        page.fill(".modal input", "Marker")
        page.keyboard.press("Enter")
        obj_js = "(id) => { const D = window.__oexDesign; const all = []; const walk = (l) => l.forEach((o) => { all.push(o); if (o.type === 'group') walk(o.children); }); D.page.value.layers.forEach((l) => walk(l.objects)); return all.find((o) => o.id === id) ?? null; }"
        inst1 = wait(lambda: (lambda o: o if o and o.get("symbol") else None)(page.evaluate(obj_js, (sel_ids() or [""])[0])), 5, page=page)
        assert inst1["children"][0]["id"] == rect_id, inst1
        page.click(".dz-docker-tabs button[title='Symbols']")
        page.click(".dz-symbol button:text-is('Insert')")
        inst2 = wait(lambda: (lambda o: o if o and o.get("symbol") and o["id"] != inst1["id"] else None)(page.evaluate(obj_js, (sel_ids() or [""])[0])), 5, page=page)
        page.evaluate(f"() => {{ window.__oexDesign.sel.value = ['{rect_id}']; }}")
        page.locator(".dz-pal[title='C100 M0 Y0 K0']").click()
        page.evaluate(f"() => {{ window.__oexDesign.sel.value = ['{inst1['id']}']; }}")
        page.click(".dz-symbols button:text-is('Update the symbol')")
        fill2 = wait(lambda: (lambda o: o["children"][0]["fill"] if o and o["children"][0]["fill"].get("color", {}).get("cmyk") == [100, 0, 0, 0] else None)(page.evaluate(obj_js, inst2["id"])), 5, page=page)
        uses = page.locator(".dz-symbol .small.muted").first.inner_text()
        print("symbol copies:", uses, "· the second copy now", fill2["color"]["cmyk"])
        assert uses.startswith("2 "), uses
        page.evaluate(f"() => {{ window.__oexDesign.sel.value = ['{inst1['id']}', '{inst2['id']}']; }}")
        page.keyboard.press("Delete")

        # The Objects docker: pages and objects change order by drag and drop.
        page.click(".dz-docker-tabs button[title='Objects']")
        order0 = page.evaluate("() => window.__oexDesign.design.value.pages.map((p) => p.id)")
        page.locator(".dz-pages .dz-obj").nth(0).drag_to(page.locator(".dz-pages .dz-obj").nth(1), target_position={"x": 20, "y": 14})
        order1 = wait(lambda: (lambda o: o if o != order0 else None)(page.evaluate("() => window.__oexDesign.design.value.pages.map((p) => p.id)")), 10, page=page)
        assert order1[:2] == [order0[1], order0[0]] and order1[2:] == order0[2:], (order0, order1)
        page.keyboard.press("Control+z")
        wait(lambda: page.evaluate("() => window.__oexDesign.design.value.pages.map((p) => p.id)") == order0, 10, page=page)
        page.locator(".dz-pages .dz-obj").nth(0).click()
        objs0 = page.evaluate("() => window.__oexDesign.page.value.layers[0].objects.map((o) => o.id)")
        rows = page.locator(".dz-layer .dz-obj[style*='padding-left: 8px']")  # top-level objects only
        rows.nth(rows.count() - 1).drag_to(rows.nth(0), target_position={"x": 20, "y": 2})
        objs1 = wait(lambda: (lambda o: o if o != objs0 else None)(page.evaluate("() => window.__oexDesign.page.value.layers[0].objects.map((o) => o.id)")), 10, page=page)
        assert objs1[-1] == objs0[0] and objs1[:-1] == objs0[1:], ("the backmost object went to the front", objs0, objs1)
        page.keyboard.press("Control+z")
        wait(lambda: page.evaluate("() => window.__oexDesign.page.value.layers[0].objects.map((o) => o.id)") == objs0, 10, page=page)

        # Printing: a page of sheets in a new window.
        menu(page, "File", "Print…")
        page.wait_for_selector(".modal:has-text('Print')")
        page.locator(".modal label:has-text('Pages per sheet') select").select_option("2x2")
        with ctx.expect_page(timeout=60000) as pp:
            page.click(".modal button.primary:has-text('Print…')")
        pw = pp.value
        pw.wait_for_load_state()
        n_imgs = wait(lambda: pw.evaluate("() => document.querySelectorAll('.sheet img').length"), 20, page=pw)
        n_sheets = pw.evaluate("() => document.querySelectorAll('.sheet').length")
        print("print: sheets", n_sheets, "pages", n_imgs)
        assert n_sheets == 1 and n_imgs == 4, (n_sheets, n_imgs)  # 4 pages, 4 to a sheet
        pw.close()

        page.keyboard.press("Control+s")
        saved = wait(lambda: (lambda d: d if d.get("designs") and d["designs"][0].get("merge") else None)(core.api("/api/project")["doc"]), 10, page=page)
        assert any(a["name"].endswith(".csv") for a in saved["assets"].values()), "the CSV is an asset"

    bad = [e for e in errors if "favicon" not in e and "ResizeObserver" not in e and "willReadFrequently" not in e]
    if bad:
        print("console errors:", *bad, sep="\n  ")
        raise SystemExit(1)
    print("DESIGN MORE OK")
finally:
    core.stop()
    shutil.rmtree(RW, ignore_errors=True)
    shutil.rmtree(TMP, ignore_errors=True)
