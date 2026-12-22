"""Virtual tours in the studio, in exhibits and as a web page:

* Tours workspace: two panoramas from Media become two places; the view shows each picture's middle (pan 0) and
  turns right with the arrow key; double-click adds a hotspot that goes to the other place;
* preview (with the skin): tapping the hotspot goes to the other place (its colours);
* export as a web page: the .zip has index.html, the player, tour.json and the media; served by a plain web server
  it shows the tour;
* Runner: a tour layer shows the start place; tapping the hotspot goes to the other place.

python3 tests/e2e/tour_flow.py [outdir]
"""
import sys, time, json, tempfile, hashlib, struct, zlib, io, zipfile, threading, functools, http.server, socketserver
from pathlib import Path
from playwright.sync_api import sync_playwright
sys.path.insert(0, str(Path(__file__).parent))
from harness import Core, browser, watch_console

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/oex-tour")
OUT.mkdir(parents=True, exist_ok=True)
EX = Path(tempfile.mkdtemp(prefix="oex-tour-ex-"))
(EX / "assets").mkdir()

RED, GREEN, BLUE, YELLOW = (220, 40, 40), (40, 200, 60), (40, 70, 220), (230, 210, 40)
MAGENTA, CYAN, ORANGE, GREY = (220, 40, 220), (40, 210, 210), (240, 140, 30), (128, 128, 128)


def png(w, h, pix):
    rows = b"".join(b"\x00" + b"".join(bytes(pix(x, y)) for x in range(w)) for y in range(h))
    chunk = lambda t, d: struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xffffffff)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(rows, 6)) + chunk(b"IEND", b"")


def pano(front, right, back, left, w=512, h=256):
    def pix(x, y):
        if y < h * 0.12:
            return (250, 250, 250)
        u = (x + 0.5) / w
        if 0.375 <= u < 0.625:
            return front
        if 0.625 <= u < 0.875:
            return right
        if 0.125 <= u < 0.375:
            return left
        return back
    return png(w, h, pix)


A = pano(RED, GREEN, BLUE, YELLOW)
B = pano(MAGENTA, CYAN, ORANGE, GREY)
(EX / "assets/a-hall.png").write_bytes(A)
(EX / "assets/b-garden.png").write_bytes(B)
asset = lambda id_, name, kind, data, **kw: {"id": id_, "name": name, "path": f"assets/{name}", "kind": kind, "sha256": hashlib.sha256(data).hexdigest(), "size": len(data), **kw}
doc = {
    "format": "openexhibit", "version": 2, "id": "Xtr", "title": "Tour test", "languages": ["en"],
    "assets": {"A1": asset("A1", "a-hall.png", "image", A, width=512, height=256), "A2": asset("A2", "b-garden.png", "image", B, width=512, height=256)},
    "screens": [{"id": "D1", "name": "Main", "width": 1920, "height": 1080, "start": "S1", "idleSeconds": 0}],
    "scenes": [{"id": "S1", "name": "Show", "width": 1920, "height": 1080, "background": "#000000", "transition": {"type": "cut", "duration": 0}, "layers": []}],
    "variables": [], "rules": [], "timelines": [], "devices": [], "audience": {"decks": []},
    "installation": {"template": "Kiosk", "nodes": [{"id": "pc1", "name": "PC"}], "surfaces": [], "viewer": [0, 1.6, 0],
                     "outputs": [{"id": "O1", "name": "Monitor", "node": "pc1", "kind": "touch", "display": {"monitor": "", "index": 0, "region": []}, "resolution": [1920, 1080], "rotation": 0, "flipX": False, "flipY": False,
                                  "source": {"type": "screen", "screen": "D1", "view": [0, 0, 1, 1]}, "warp": {"corners": [[0, 0], [1, 0], [1, 1], [0, 1]], "grid": {"cols": 2, "rows": 2, "offsets": [[0, 0]] * 4}},
                                  "blend": {"mode": "off", "group": "", "stack": "", "edges": [0, 0, 0, 0], "feather": 1, "curve": 2, "gamma": 2.2}, "masks": [], "color": {"brightness": 0, "contrast": 1, "saturation": 1, "gamma": 1, "gain": [1, 1, 1], "blackLift": 0}, "touch": True, "audio": True}]},
    "settings": {"idleSeconds": 0, "autoplay": "", "hideCursor": False}, "plugins": [], "extensions": {},
}
(EX / "exhibit.json").write_text(json.dumps(doc))


def wait(fn, seconds=15, step=0.2, page=None):
    end = time.time() + seconds
    last = None
    while time.time() < end:
        try:
            if page is not None:
                page.evaluate("1")
            last = fn()
            if last:
                return last
        except Exception as e:  # noqa: BLE001
            last = e
        time.sleep(step)
    raise AssertionError(f"timed out; last: {last}")


def near(c, want, tol=45):
    return all(abs(c[i] - want[i]) <= tol for i in range(3))


errors = []
core = Core(exhibit=EX, mode="serve", port=8934, monitors="1920x1080")
httpd = None
try:
    with sync_playwright() as p:
        b = browser(p)
        ctx = b.new_context(viewport={"width": 1600, "height": 950}, accept_downloads=True)
        page = ctx.new_page()
        watch_console(page, errors)
        downloads = []
        page.on("download", lambda d: downloads.append(d))
        core.api("/api/project/save", {"doc": doc, "dir": str(Path(tempfile.mkdtemp(prefix="oex-tour-rw-")) / "exhibit")})
        page.goto(core.url("/studio.html"))
        page.click(".rail button:has-text('Tours'):not([disabled])", timeout=30000)
        page.click("button:has-text('Use the 2 panoramas in Media')")
        page.wait_for_selector(".tr-canvas")

        def centre():
            return page.evaluate("""() => { const c = document.querySelector('.tr-canvas'); const g = c.getContext('2d');
                return Array.from(g.getImageData((c.width >> 1) + 40, (c.height >> 1) + 40, 1, 1).data); }""")

        try:
            wait(lambda: near(centre(), RED), 15, page=page)
        except AssertionError:
            page.screenshot(path=str(OUT / "00-fail.png"))
            print("centre:", centre(), page.evaluate("() => { const c = document.querySelector('.tr-canvas'); return [c.width, c.height]; }"))
            raise
        print("start place, looking at pan 0:", centre())
        assert page.locator(".tr-node").count() == 2
        # Turn right (arrow keys) to the green side.
        page.mouse.move(800, 500)
        for _ in range(12):
            page.keyboard.press("ArrowRight")
        wait(lambda: near(centre(), GREEN), 5, page=page)
        print("turned right:", centre())
        for _ in range(12):
            page.keyboard.press("ArrowLeft")
        wait(lambda: near(centre(), RED), 5, page=page)
        # A hotspot in the middle: it goes to the other place.
        box = page.locator(".tr-canvas").bounding_box()
        cx, cy = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
        page.mouse.dblclick(cx, cy)
        time.sleep(0.4)
        title = page.locator(".tr-side label.field:has(> span:text-is('Title')) input").input_value()
        assert title == "b garden", title
        page.screenshot(path=str(OUT / "01-hotspot.png"))
        # An area hotspot: three corners, double-click to finish.
        page.click(".tr-tools button:has-text('Area')")
        for dx, dy in [(-260, -200), (-120, -200), (-120, -60)]:
            page.mouse.click(cx + dx, cy + dy)
            time.sleep(0.2)
        page.mouse.dblclick(cx - 260, cy - 60)
        time.sleep(0.4)
        assert page.locator(".tr-side b:text-is('Area hotspot')").count() == 1
        page.keyboard.press("Escape")
        time.sleep(0.2)
        # ------------------------------------------------------------ preview: tap the hotspot
        page.click(".tr-top button:text-is('Preview')")
        time.sleep(0.8)
        page.mouse.click(cx, cy)
        wait(lambda: near(centre(), MAGENTA), 6, page=page)
        print("after the hotspot (preview):", centre())
        page.screenshot(path=str(OUT / "02-preview.png"))
        page.click(".tr-top button:text-is('Editing ✕')")
        time.sleep(0.3)
        # ------------------------------------------------------------ export as a web page
        page.click(".tr-top button:has-text('Export web page')")
        wait(lambda: page.evaluate("1") is not None and len(downloads) >= 1, 60)
        zpath = OUT / "tour.zip"
        downloads[0].save_as(str(zpath))
        z = zipfile.ZipFile(zpath)
        names = z.namelist()
        print("export:", sorted(n for n in names if not n.startswith("app/")), len([n for n in names if n.startswith("app/")]), "player files")
        assert "index.html" in names and "tour.json" in names and any(n.startswith("app/") and n.endswith(".js") for n in names)
        tj = json.loads(z.read("tour.json"))
        assert len(tj["tour"]["nodes"]) == 2 and len(tj["assets"]) == 2
        site = Path(tempfile.mkdtemp(prefix="oex-tour-site-"))
        z.extractall(site)
        handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(site))
        http.server.SimpleHTTPRequestHandler.log_message = lambda *a: None
        httpd = socketserver.TCPServer(("127.0.0.1", 0), handler)
        threading.Thread(target=httpd.serve_forever, daemon=True).start()
        web = ctx.new_page()
        web_errors, missing = [], []
        watch_console(web, web_errors)
        web.on("response", lambda r: r.status >= 400 and missing.append(r.url))
        web.set_viewport_size({"width": 1280, "height": 720})
        web.goto(f"http://127.0.0.1:{httpd.server_address[1]}/index.html")
        def web_centre():
            return web.evaluate("""() => { const c = document.getElementById('view'); const g = c.getContext('2d');
                return Array.from(g.getImageData((c.width >> 1) + 60, (c.height >> 1) + 60, 1, 1).data); }""")
        wait(lambda: near(web_centre(), RED), 20, page=web)
        print("web page shows the tour:", web_centre())
        web.screenshot(path=str(OUT / "03-web.png"))
        web.mouse.click(640, 360)
        wait(lambda: near(web_centre(), MAGENTA), 6, page=web)
        print("web page hotspot:", web_centre())
        missing = [u for u in missing if not u.endswith("/favicon.ico")]
        assert not missing, missing
        errors += [e for e in web_errors if "404" not in e]
        web.close()
        # ------------------------------------------------------------ in an exhibit
        page.click(".tr-top button:text-is('Add to scene')")
        time.sleep(0.3)
        page.keyboard.press("Control+s")
        time.sleep(1.0)
        saved = core.api("/api/project")["doc"]
        hs = saved["tours"][0]["nodes"][0]["hotspots"]
        assert hs[0]["action"]["type"] == "node" and hs[1]["kind"] == "polygon" and len(hs[1]["points"]) == 4, hs
        runner = ctx.new_page()
        watch_console(runner, errors)
        runner.set_viewport_size({"width": 1920, "height": 1080})
        runner.goto(core.url("/runner.html?w=out-0"))
        from PIL import Image
        shot = lambda: Image.open(io.BytesIO(runner.screenshot())).convert("RGB").getpixel((1040, 620))
        wait(lambda: near(shot(), RED), 20, step=0.5, page=runner)
        runner.screenshot(path=str(OUT / "04-runner.png"))
        runner.mouse.click(960, 540)
        wait(lambda: near(shot(), MAGENTA), 8, step=0.4, page=runner)
        print("runner: hotspot went to the other place")
        runner.close()
        b.close()
finally:
    core.stop()
    if httpd:
        httpd.shutdown()

errors = [e for e in errors if "favicon" not in e and "willReadFrequently" not in e]
print("errors:", errors)
assert not errors, errors
print("tour flow OK")
