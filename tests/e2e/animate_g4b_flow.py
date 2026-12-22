"""Animation editor gaps, through the studio:

* bones: the Bone tool links three instances into an arm; dragging the hand with the Selection tool
  turns the chain (inverse kinematics) and the joints stay joined;
* the brush with tapered ends makes a filled outline;
* shape hints: Ctrl+Shift+H adds hint a on a shape tween; dragging it near the shape's edge snaps it;
* custom ease: a named ease and an edited curve from the Custom ease dialog;
* the camera: Insert → Camera, zoom from the camera bar, a layer attached to the camera; Test shows
  the zoomed stage with the attached title still in place; dragging the stage moves the camera;
* File → Export Movie: animated GIF, WebM video, sprite sheet with JSON; Export Image: PNG.

python3 tests/e2e/animate_g4b_flow.py [outdir]
"""
import sys, time, json, tempfile, math
from pathlib import Path
from playwright.sync_api import sync_playwright
sys.path.insert(0, str(Path(__file__).parent))
from harness import Core, browser, watch_console

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/oex-animate-g4b")
OUT.mkdir(parents=True, exist_ok=True)
EX = Path(tempfile.mkdtemp(prefix="oex-g4b-ex-"))
AW, AH = 960, 540


def rect(id_, x, y, w, h, fill):
    return {"id": id_, "kind": "shape", "paths": [{"d": f"M{x} {y} L{x + w} {y} L{x + w} {y + h} L{x} {y + h} Z", "fill": fill}]}


def inst(id_, x, y):
    return {"id": id_, "kind": "instance", "symbol": "SB", "matrix": [1, 0, 0, 1, x, y], "alpha": 1}


layer = lambda id_, name, keys: {"id": id_, "name": name, "kind": "normal", "visible": True, "locked": False, "keyframes": keys}
anim = {
    "id": "AN1", "name": "Gaps", "width": AW, "height": AH, "fps": 24, "background": "#ffffff",
    "library": [{"id": "SB", "name": "Bar", "kind": "movieclip", "timeline": {"layers": [layer("BL", "Art", [{"at": 0, "duration": 1, "elements": [rect("bar", 0, -10, 100, 20, "#3355ff")]}])]}}],
    "timeline": {"layers": [
        layer("LT", "Title", [{"at": 0, "duration": 13, "elements": [rect("title", 20, 20, 200, 60, "#ff8800")]}]),
        layer("LS", "Shapes", [{"at": 0, "duration": 12, "elements": [rect("s1", 600, 100, 100, 100, "#00aa00")], "tween": {"type": "shape", "ease": 0}},
                               {"at": 12, "duration": 1, "elements": [rect("s2", 750, 300, 100, 100, "#00aa00")]}]),
        layer("LR", "Arm", [{"at": 0, "duration": 13, "elements": [inst("up", 200, 300), inst("fore", 300, 300), inst("hand", 400, 300)]}]),
    ]},
}
doc = {
    "format": "openexhibit", "version": 2, "id": "Xg4b", "title": "Animate gaps", "languages": ["en"], "assets": {},
    "screens": [{"id": "D1", "name": "Main", "width": 1280, "height": 720, "start": "S1", "idleSeconds": 0}],
    "scenes": [{"id": "S1", "name": "Show", "width": 1280, "height": 720, "background": "#000000", "transition": {"type": "cut", "duration": 0}, "layers": []}],
    "variables": [], "rules": [], "timelines": [], "devices": [], "audience": {"decks": []},
    "installation": {"template": "Kiosk", "nodes": [{"id": "pc1", "name": "PC"}], "surfaces": [], "viewer": [0, 1.6, 0], "outputs": []},
    "settings": {"idleSeconds": 0, "autoplay": "", "hideCursor": False}, "plugins": [], "extensions": {}, "animations": [anim],
}
(EX / "exhibit.json").write_text(json.dumps(doc))


def wait(fn, seconds=15, step=0.2):
    end = time.time() + seconds
    last = None
    while time.time() < end:
        try:
            last = fn()
            if last:
                return last
        except Exception as e:  # noqa: BLE001
            last = e
        time.sleep(step)
    raise AssertionError(f"timed out; last: {last}")


def ap(m, x, y):
    return m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]


errors = []
core = Core(exhibit=EX, mode="serve", port=8918, monitors="1280x720")
try:
    with sync_playwright() as p:
        b = browser(p)
        ctx = b.new_context(viewport={"width": 1600, "height": 1000}, accept_downloads=True)
        page = ctx.new_page()
        watch_console(page, errors)
        downloads = []
        page.on("download", lambda d: downloads.append(d))
        # A writable copy (an exhibit opened by `serve` is read-only).
        core.api("/api/project/save", {"doc": doc, "dir": str(Path(tempfile.mkdtemp(prefix="oex-g4b-rw-")) / "exhibit")})
        page.goto(core.url("/studio.html"))
        page.click(".rail button:has-text('Animate'):not([disabled])", timeout=30000)
        page.wait_for_selector(".an-stage canvas")
        time.sleep(0.5)

        def save_doc():
            page.keyboard.press("Escape")
            page.keyboard.press("Control+s")
            time.sleep(0.8)
            return core.api("/api/project")["doc"]["animations"][0]

        def lay(a, name):
            return next(l for l in a["timeline"]["layers"] if l["name"] == name)

        def at(x, y):
            box = page.locator(".an-stage canvas").bounding_box()
            z = min((box["width"] - 60) / AW, (box["height"] - 60) / AH)
            return box["x"] + box["width"] / 2 + (x - AW / 2) * z, box["y"] + box["height"] / 2 + (y - AH / 2) * z

        def drag(a, b_, steps=10):
            page.mouse.move(*at(*a))
            page.mouse.down()
            page.mouse.move(*at(*b_), steps=steps)
            page.mouse.up()
            time.sleep(0.3)

        def click_layer(name):
            page.locator(f".an-layer .an-layer-name:text-is('{name}')").click()
            time.sleep(0.2)

        def frame_cell(frame, name):
            names = [x.strip() for x in page.locator(".an-layer .an-layer-name").all_inner_texts()]
            row = names.index(name)
            box = page.locator(".an-frames-canvas").bounding_box()
            return box["x"] + (frame - 1) * 10 + 5, box["y"] + 22 + row * 24 + 12

        def menu(top, item):
            page.click(f".an-menubar button:text-is('{top}')")
            page.locator(f".an-menu button:has(span:text-is('{item}'))").first.click()
            time.sleep(0.3)

        # ------------------------------------------------------------ bones
        page.keyboard.press("m")
        drag((210, 300), (305, 300))
        drag((310, 300), (405, 300))
        a = save_doc()
        arm = lay(a, "Arm")["armature"]
        assert [(bn["el"], bn["parent"]) for bn in arm["bones"]] == [("fore", "up"), ("hand", "fore")], arm
        J = arm["joints"]
        assert math.dist(J["up"], (10, 0)) < 0.5 and math.dist(J["fore"], (5, 0)) < 0.5 and math.dist(J["hand"], (5, 0)) < 0.5, J
        page.screenshot(path=str(OUT / "01-bones.png"))
        page.keyboard.press("v")
        drag((450, 300), (380, 200), steps=16)
        a = save_doc()
        els = {e["id"]: e["matrix"] for e in lay(a, "Arm")["keyframes"][0]["elements"]}
        up, fore, hand = els["up"], els["fore"], els["hand"]
        assert abs(up[1]) > 0.05, up
        # The elbow stays on the upper arm and the wrist on the forearm.
        e1, e2 = ap(fore, *J["fore"]), ap(up, 100 + J["fore"][0], J["fore"][1])
        w1, w2 = ap(hand, *J["hand"]), ap(fore, 100 + J["hand"][0], J["hand"][1])
        assert math.dist(e1, e2) < 0.01 and math.dist(w1, w2) < 0.01, (e1, e2, w1, w2)
        grab = ap(hand, 50, 0)
        assert math.dist(grab, (380, 200)) < 2, grab
        print("bones: arm posed by IK; hand grab at", [round(v, 1) for v in grab])
        page.screenshot(path=str(OUT / "02-ik.png"))

        # ------------------------------------------------------------ tapered brush
        click_layer("Title")
        page.mouse.click(*at(900, 520))  # nothing there: deselects
        page.keyboard.press("b")
        page.evaluate("""() => {
            const f = [...document.querySelectorAll('.an-side-body label.field')].find((l) => l.textContent.startsWith('Taper'));
            const r = f.querySelector('input[type=range]'); r.value = '30'; r.dispatchEvent(new Event('input', { bubbles: true }));
        }""")
        drag((100, 470), (500, 470), steps=30)
        a = save_doc()
        strokes = [e for e in lay(a, "Title")["keyframes"][0]["elements"] if e["kind"] == "shape" and e["id"] != "title"]
        assert strokes and strokes[-1]["paths"][0].get("fill") and not strokes[-1]["paths"][0].get("stroke"), strokes
        print("brush: tapered stroke is a filled outline")

        # ------------------------------------------------------------ shape hints
        page.keyboard.press("v")
        click_layer("Shapes")
        page.mouse.click(*frame_cell(1, "Shapes"))
        page.keyboard.press("Control+Shift+H")
        a = save_doc()
        ks = lay(a, "Shapes")["keyframes"]
        assert ks[0]["hints"] == [[650, 150]] and ks[1]["hints"] == [[800, 350]], (ks[0].get("hints"), ks[1].get("hints"))
        drag((650, 150), (603, 102))
        a = save_doc()
        h = lay(a, "Shapes")["keyframes"][0]["hints"][0]
        assert abs(h[0] - 603) < 1.5 and abs(h[1] - 100) < 0.5, h
        print("hints: a at", h)

        # ------------------------------------------------------------ custom ease
        page.mouse.click(*frame_cell(1, "Shapes"))
        page.click(".an-side .tabs button:has-text('Properties')")
        page.click("button:has-text('Custom ease…')")
        page.click(".modal button[title='Bounce out']")
        page.click(".modal .actions button.primary")
        a = save_doc()
        tw = lay(a, "Shapes")["keyframes"][0]["tween"]
        assert tw.get("preset") == "bounce-out" and "curve" not in tw, tw
        page.click("button:has-text('Custom ease…')")
        page.click(".modal button:has-text('Custom curve')")
        page.screenshot(path=str(OUT / "03-ease.png"))
        page.click(".modal .actions button.primary")
        a = save_doc()
        tw = lay(a, "Shapes")["keyframes"][0]["tween"]
        assert "preset" not in tw and len(tw["curve"]) == 4 + 6 * 5, tw
        print("ease: bounce out, then a 6-piece curve")

        # ------------------------------------------------------------ camera
        menu("Insert", "Camera")
        a = save_doc()
        cam = a["timeline"]["layers"][0]
        assert cam["kind"] == "camera" and cam["keyframes"][0]["camera"] == {"x": 480, "y": 270, "zoom": 1, "rotation": 0}, cam
        page.wait_for_selector(".an-cambar")
        page.evaluate("""() => { const r = document.querySelector('.an-cambar input[type=range]'); r.value = '69'; r.dispatchEvent(new Event('input', { bubbles: true })); }""")
        page.locator(".an-layer:has(.an-layer-name:text-is('Title')) button[title^='Attach to the camera']").click()
        a = save_doc()
        assert abs(a["timeline"]["layers"][0]["keyframes"][0]["camera"]["zoom"] - 2) < 0.01
        assert lay(a, "Title").get("attached") is True
        page.screenshot(path=str(OUT / "04-camera.png"))
        page.keyboard.press("Control+Enter")
        page.wait_for_selector(".an-test canvas")
        wait(lambda: page.evaluate("!!window.__animTest"), 10)
        # Stop on frame 1 (the shape tween moves the square away later).
        page.evaluate("window.__animTest.goto(1, false)")
        time.sleep(0.5)
        px = page.evaluate("""() => {
            const c = document.querySelector('.an-test canvas'); const g = c.getContext('2d');
            const s = Math.min(c.width / 960, c.height / 540), ox = (c.width - 960 * s) / 2, oy = (c.height - 540 * s) / 2;
            const at = (x, y) => Array.from(g.getImageData(Math.round(ox + x * s), Math.round(oy + y * s), 1, 1).data);
            return { title: at(100, 50), green: at(800, 60), plain: at(650, 150) };
        }""")
        print("test pixels:", px)
        assert px["title"][0] > 230 and 100 < px["title"][1] < 170 and px["title"][2] < 60, px
        assert px["green"][1] > 140 and px["green"][0] < 60, px
        page.screenshot(path=str(OUT / "05-test.png"))
        page.keyboard.press("Escape")
        time.sleep(0.3)
        # Dragging with the camera layer current moves the camera (what it sees follows the pointer).
        click_layer("Camera")
        page.keyboard.press("v")
        p0 = at(480, 270)
        page.mouse.move(*p0)
        page.mouse.down()
        page.mouse.move(p0[0] + 100, p0[1], steps=8)
        page.mouse.up()
        a = save_doc()
        cx = a["timeline"]["layers"][0]["keyframes"][0]["camera"]["x"]
        assert cx < 480 - 10, cx
        print("camera: zoom 2, title attached, dragged to x", round(cx, 1))

        # ------------------------------------------------------------ export
        def export_movie(kind, n=1):
            menu("File", "Export Movie…")
            page.select_option(".modal select", kind)
            before = len(downloads)
            page.click(".modal .actions button.primary")
            wait(lambda: page.evaluate("1") and len(downloads) >= before + n, 60)
            time.sleep(0.3)
            return downloads[before:before + n]

        d = export_movie("gif")[0]
        gif = OUT / "movie.gif"
        d.save_as(str(gif))
        data = gif.read_bytes()
        assert data[:6] == b"GIF89a" and len(data) > 2000, len(data)
        d = export_movie("webm")[0]
        webm = OUT / "movie.webm"
        d.save_as(str(webm))
        data = webm.read_bytes()
        assert data[:4] == bytes([0x1A, 0x45, 0xDF, 0xA3]) and len(data) > 2000, data[:8]
        png_d, json_d = export_movie("sheet", 2)
        png_d.save_as(str(OUT / "sheet.png"))
        json_d.save_as(str(OUT / "sheet.json"))
        sheet = json.loads((OUT / "sheet.json").read_text())
        assert len(sheet["frames"]) == 13 and (OUT / "sheet.png").read_bytes()[:4] == b"\x89PNG", sheet["meta"]
        menu("File", "Export Image…")
        before = len(downloads)
        page.click(".modal .actions button.primary")
        wait(lambda: page.evaluate("1") and len(downloads) > before, 20)
        downloads[-1].save_as(str(OUT / "frame.png"))
        assert (OUT / "frame.png").read_bytes()[:4] == b"\x89PNG"
        print("export: gif", gif.stat().st_size, "webm", webm.stat().st_size, "sheet", sheet["meta"]["size"], "frames", len(sheet["frames"]))
        page.screenshot(path=str(OUT / "06-done.png"))
        b.close()
finally:
    core.stop()

bad = [e for e in errors if "favicon" not in e and "willReadFrequently" not in e]
print("console errors:", bad)
assert not bad, bad
print("OK")
