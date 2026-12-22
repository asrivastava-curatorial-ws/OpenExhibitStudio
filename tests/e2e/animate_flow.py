"""The animation editor in Studio, used as a person would:

* a new animation; a rectangle drawn with the Rectangle tool, made a movie clip with F8;
* F6 at frame 20, the clip dragged across, a classic tween made from the frame menu;
* text typed with the Text tool; a stop() and an event in a frame script (Actions panel);
* an oval made into a button whose release script sends an event;
* Test: the tween plays to frame 20, the frame script stops it and sends its event, and a
  click on the button sends its event;
* Export HTML: a single page that plays the animation on its own;
* a Flash movie (written by this test) imported: its square and its motion come back as a
  tween, and the original file is kept;
* the animation added to a scene and drawn by a Runner.

python3 tests/e2e/animate_flow.py [outdir]
"""
import sys, time, json, struct, tempfile, base64
from pathlib import Path
from playwright.sync_api import sync_playwright
sys.path.insert(0, str(Path(__file__).parent))
from harness import Core, browser, watch_console

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/oex-animate")
OUT.mkdir(parents=True, exist_ok=True)
EX = Path(tempfile.mkdtemp(prefix="oex-animate-ex-"))

doc = {
    "format": "openexhibit", "version": 2, "id": "Xanim", "title": "Animation test", "languages": ["en"], "assets": {},
    "screens": [{"id": "D1", "name": "Main", "width": 1280, "height": 720, "start": "S1", "idleSeconds": 0}],
    "scenes": [{"id": "S1", "name": "Show", "width": 1280, "height": 720, "background": "#000000", "transition": {"type": "cut", "duration": 0}, "layers": []}],
    "variables": [], "rules": [], "timelines": [], "devices": [], "audience": {"decks": []},
    "installation": {"template": "Kiosk", "nodes": [{"id": "pc1", "name": "PC"}], "surfaces": [], "viewer": [0, 1.6, 0],
                     "outputs": [{"id": "O1", "name": "Monitor", "node": "pc1", "kind": "touch", "display": {"monitor": "", "index": 0, "region": []}, "resolution": [1280, 720], "rotation": 0, "flipX": False, "flipY": False,
                                  "source": {"type": "screen", "screen": "D1", "view": [0, 0, 1, 1]}, "warp": {"corners": [[0, 0], [1, 0], [1, 1], [0, 1]], "grid": {"cols": 2, "rows": 2, "offsets": [[0, 0]] * 4}},
                                  "blend": {"mode": "off", "group": "", "stack": "", "edges": [0, 0, 0, 0], "feather": 1, "curve": 2, "gamma": 2.2}, "masks": [], "color": {"brightness": 0, "contrast": 1, "saturation": 1, "gamma": 1, "gain": [1, 1, 1], "blackLift": 0}, "touch": True, "audio": True}]},
    "settings": {"idleSeconds": 0, "autoplay": "", "hideCursor": False}, "plugins": [], "extensions": {},
}


# ---------------------------------------------------------------- a small Flash movie

class Bits:
    def __init__(self):
        self.b = bytearray()
        self.acc = 0
        self.n = 0

    def ub(self, v, bits):
        for i in range(bits - 1, -1, -1):
            self.acc = (self.acc << 1) | ((v >> i) & 1)
            self.n += 1
            if self.n == 8:
                self.b.append(self.acc)
                self.acc = self.n = 0

    def sb(self, v, bits):
        self.ub(v + (1 << bits) if v < 0 else v, bits)

    def align(self):
        if self.n:
            self.ub(0, 8 - self.n)

    def raw(self, data):
        self.align()
        self.b += data


def tag(code, body):
    body = bytes(body)
    if len(body) < 63:
        return struct.pack("<H", (code << 6) | len(body)) + body
    return struct.pack("<HI", (code << 6) | 63, len(body)) + body


def matrix(tx, ty):
    m = Bits()
    m.ub(0, 1)
    m.ub(0, 1)
    m.ub(16, 5)
    m.sb(tx, 16)
    m.sb(ty, 16)
    m.align()
    return bytes(m.b)


def swf_movie():
    """A green 100 × 100 square moving 300 px right over 13 frames (550 × 400 stage, 12 fps)."""
    s = Bits()
    s.raw(struct.pack("<H", 1))
    r = Bits()
    r.ub(16, 5)
    for v in (0, 2000, 0, 2000):
        r.sb(v, 16)
    r.align()
    s.raw(r.b)
    s.raw(bytes([1, 0x00, 0, 200, 0, 0]))  # one green fill, no lines
    s.ub(1, 4)
    s.ub(0, 4)
    s.ub(0, 1)
    s.ub(0b00101, 5)
    s.ub(1, 5)
    s.sb(0, 1)
    s.sb(0, 1)
    s.ub(1, 1)
    for dx, dy in ((2000, 0), (0, 2000), (-2000, 0), (0, -2000)):
        s.ub(1, 1)
        s.ub(1, 1)
        s.ub(14, 4)
        s.ub(0, 1)
        if dx:
            s.ub(0, 1)
            s.sb(dx, 16)
        else:
            s.ub(1, 1)
            s.sb(dy, 16)
    s.ub(0, 1)
    s.ub(0, 5)
    s.align()
    tags = tag(9, bytes([255, 255, 255])) + tag(2, s.b)
    for f in range(13):
        if f == 0:
            tags += tag(26, bytes([0x06]) + struct.pack("<HH", 1, 1) + matrix(1000, 2000))
        else:
            tags += tag(26, bytes([0x05]) + struct.pack("<H", 1) + matrix(1000 + f * 500, 2000))
        tags += tag(1, b"")
    tags += tag(0, b"")
    head = Bits()
    head.ub(15, 5)
    for v in (0, 11000, 0, 8000):
        head.sb(v, 15)
    head.align()
    body = bytes(head.b) + struct.pack("<HH", 12 << 8, 13) + tags
    return b"FWS" + bytes([8]) + struct.pack("<I", 8 + len(body)) + body


def wait(fn, seconds=15, step=0.25):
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


errors = []
core = Core(mode="serve", port=8899, monitors="1280x720")
try:
    core.api("/api/project/new", {"doc": doc, "dir": str(EX / "exhibit")})
    swf_path = OUT / "square-move.swf"
    swf_path.write_bytes(swf_movie())
    with sync_playwright() as p:
        b = browser(p)
        ctx = b.new_context(viewport={"width": 1600, "height": 1000}, accept_downloads=True)
        page = ctx.new_page()
        watch_console(page, errors)
        failed = []
        page.on("response", lambda r: failed.append(f"{r.status} {r.request.method} {r.url}") if r.status >= 400 else None)
        page.goto(core.url("/studio.html"))
        page.click(".rail button:has-text('Animate'):not([disabled])", timeout=30000)
        page.click("button:has-text('New animation…')")
        page.click(".modal button.primary:has-text('Create')")
        page.wait_for_selector(".an-stage canvas")
        time.sleep(0.5)

        def save_doc():
            page.keyboard.press("Control+s")
            time.sleep(0.8)
            return core.api("/api/project")["doc"]

        def anim(d, i=0):
            return d["animations"][i]

        # Where an animation point is on the screen (the stage fits the view: zoom "Fit").
        def at(x, y, aw=1280, ah=720):
            box = page.locator(".an-stage canvas").bounding_box()
            z = min((box["width"] - 60) / aw, (box["height"] - 60) / ah)
            return box["x"] + box["width"] / 2 + (x - aw / 2) * z, box["y"] + box["height"] / 2 + (y - ah / 2) * z

        def drag(a, b_, steps=8):
            page.mouse.move(*at(*a))
            page.mouse.down()
            page.mouse.move(*at(*b_), steps=steps)
            page.mouse.up()
            time.sleep(0.3)

        def frame_cell(frame, row=0):
            """The timeline cell of a frame (1-based) on a layer row (0 = top)."""
            box = page.locator(".an-frames-canvas").bounding_box()
            return box["x"] + (frame - 1) * 10 + 5, box["y"] + 22 + row * 24 + 12

        def layer_row(name):
            names = [x.strip() for x in page.locator(".an-layer .an-layer-name").all_inner_texts()]
            return names.index(name)

        # ------------------------------------------------------------ draw, convert, keyframe, tween
        page.keyboard.press("r")
        drag((200, 300), (360, 420))
        d = save_doc()
        els = anim(d)["timeline"]["layers"][0]["keyframes"][0]["elements"]
        assert len(els) == 1 and els[0]["kind"] == "shape", els
        assert abs(els[0]["matrix"][4] - 200) < 3 and abs(els[0]["matrix"][5] - 300) < 3, els[0]["matrix"]
        print("rectangle:", els[0]["matrix"], els[0]["paths"][0]["d"][:60])

        page.keyboard.press("v")
        page.mouse.click(*at(280, 360))
        page.keyboard.press("F8")
        page.wait_for_selector(".modal:has-text('Convert to symbol')")
        page.click(".modal button.primary:has-text('OK')")
        time.sleep(0.4)
        d = save_doc()
        a = anim(d)
        assert len(a["library"]) == 1 and a["library"][0]["kind"] == "movieclip", a["library"]
        inst = a["timeline"]["layers"][0]["keyframes"][0]["elements"][0]
        assert inst["kind"] == "instance", inst
        print("symbol:", a["library"][0]["name"], "instance at", inst["matrix"][4:])

        # F6 at frame 20, then move the clip there.
        page.mouse.click(*frame_cell(20))
        page.keyboard.press("F6")
        time.sleep(0.3)
        drag((280, 360), (880, 360), steps=12)
        # Frame menu: Create Classic Tween on frame 5.
        page.mouse.click(*frame_cell(5), button="right")
        page.click(".an-menu button:has-text('Create Classic Tween')")
        time.sleep(0.3)
        d = save_doc()
        keys = anim(d)["timeline"]["layers"][0]["keyframes"]
        assert [(k["at"], k["duration"]) for k in keys] == [(0, 19), (19, 1)], [(k["at"], k["duration"]) for k in keys]
        assert keys[0].get("tween", {}).get("type") == "classic", keys[0]
        x0, x1 = keys[0]["elements"][0]["matrix"][4], keys[1]["elements"][0]["matrix"][4]
        assert abs((x1 - x0) - 600) < 4, (x0, x1)
        assert keys[0]["elements"][0]["id"] == keys[1]["elements"][0]["id"]
        print("tween: frames 1–20, x", round(x0), "→", round(x1))
        page.mouse.click(*frame_cell(10))
        time.sleep(0.4)
        page.screenshot(path=str(OUT / "01-tween.png"))

        # ------------------------------------------------------------ text and a frame script
        page.click(".an-tl-foot button[title='New layer']")
        time.sleep(0.2)
        page.mouse.click(*frame_cell(1, layer_row("Layer 2")))
        page.keyboard.press("t")
        page.mouse.click(*at(500, 120))
        page.wait_for_function("document.activeElement && document.activeElement.classList.contains('an-textedit')", timeout=5000)
        page.keyboard.type("Hello visitors")
        page.keyboard.press("Escape")
        time.sleep(0.4)
        d = save_doc()
        texts = [e for l in anim(d)["timeline"]["layers"] for k in l["keyframes"] for e in k["elements"] if e["kind"] == "text"]
        assert texts and texts[0]["text"] == "Hello visitors", texts
        print("text:", texts[0]["text"], texts[0]["font"], texts[0]["size"])

        # Script on frame 20 of the clip's layer.
        page.keyboard.press("v")
        page.mouse.click(*frame_cell(20, layer_row("Layer 1")))
        page.keyboard.press("F9")
        page.wait_for_selector(".an-code")
        page.click(".an-code")
        page.keyboard.type("this.stop();\nexhibit.emit('arrived', this.currentFrame);")
        time.sleep(0.8)
        page.click(".an-side .tabs button:has-text('Properties')")
        time.sleep(0.3)

        # ------------------------------------------------------------ a button
        page.mouse.click(*frame_cell(1, layer_row("Layer 2")))
        page.keyboard.press("o")
        drag((1000, 520), (1160, 640))
        page.keyboard.press("v")
        page.mouse.click(*at(1080, 580))
        page.keyboard.press("F8")
        page.wait_for_selector(".modal:has-text('Convert to symbol')")
        page.select_option(".modal select", "button")
        page.click(".modal button.primary:has-text('OK')")
        time.sleep(0.4)
        page.keyboard.press("F9")
        page.wait_for_selector(".an-code")
        assert "released" in page.locator(".an-actions").inner_text()
        page.click(".an-code")
        page.keyboard.type("exhibit.emit('pressed');")
        time.sleep(0.8)
        page.click(".an-side .tabs button:has-text('Properties')")
        d = save_doc()
        a = anim(d)
        l1 = next(l for l in a["timeline"]["layers"] if l["name"] == "Layer 1")
        assert "exhibit.emit('arrived'" in (l1["keyframes"][1].get("script") or ""), l1["keyframes"][1]
        btn = next(e for l in a["timeline"]["layers"] for k in l["keyframes"] for e in k["elements"] if e.get("onRelease"))
        assert next(s for s in a["library"] if s["id"] == btn["symbol"])["kind"] == "button"
        print("scripts: frame 20 and button", repr(btn["onRelease"]))

        # ------------------------------------------------------------ Test
        page.keyboard.press("Control+Enter")
        page.wait_for_selector(".an-test canvas")
        wait(lambda: page.evaluate("window.__animTest && window.__animTest.frame === 19 && !window.__animTest.playing"), 10)
        out = page.locator(".an-output").inner_text()
        assert 'exhibit.emit("arrived", 20)' in out, out
        # Click the button (its centre at 1080, 580 of the animation).
        box = page.locator(".an-test canvas").bounding_box()
        s = min(box["width"] / 1280, box["height"] / 720)
        bx = box["x"] + (box["width"] - 1280 * s) / 2 + 1080 * s
        by = box["y"] + (box["height"] - 720 * s) / 2 + 580 * s
        page.mouse.move(bx, by)
        page.mouse.down()
        page.mouse.up()
        wait(lambda: 'exhibit.emit("pressed")' in page.locator(".an-output").inner_text(), 5)
        page.screenshot(path=str(OUT / "02-test.png"))
        print("test output:", page.locator(".an-output").inner_text().split("\n")[1:])
        page.keyboard.press("Escape")
        time.sleep(0.3)

        # ------------------------------------------------------------ Export HTML
        with page.expect_download() as dl:
            page.click(".an-top button:has-text('Export HTML…')")
        path = OUT / "exported.html"
        dl.value.save_as(str(path))
        html = path.read_text()
        assert "__OEX_ANIM__" in html and "<canvas id=\"stage\"" in html, html[:200]
        assert "import " not in html.split("<script>")[-1][:200]
        ex = ctx.new_page()
        watch_console(ex, errors)
        ex.goto(path.as_uri())
        wait(lambda: ex.evaluate("window.animation && window.animation.frame === 19"), 10)
        # The clip stopped with its middle at x = 880 (the rectangle spans 800…960): sample it.
        px = ex.evaluate("""() => {
            const c = document.getElementById('stage'); const g = c.getContext('2d');
            const s = Math.min(c.width / 1280, c.height / 720), ox = (c.width - 1280 * s) / 2, oy = (c.height - 720 * s) / 2;
            return Array.from(g.getImageData(Math.round(ox + 880 * s), Math.round(oy + 360 * s), 1, 1).data);
        }""")
        assert px[2] > 200 and px[0] < 120, px
        ex.screenshot(path=str(OUT / "03-exported.png"))
        ex.close()
        print("exported page:", len(html) // 1024, "KB, clip pixel", px)

        # ------------------------------------------------------------ SWF import
        with page.expect_file_chooser() as fc:
            page.click(".an-top button:has-text('Import SWF…')")
        fc.value.set_files(str(swf_path))
        page.wait_for_selector(".modal:has-text('Imported')", timeout=20000)
        page.click(".modal button.primary:has-text('OK')")
        d = save_doc()
        imp = d["animations"][-1]
        assert imp["name"] == "square-move" and imp["width"] == 550 and imp["height"] == 400 and imp["fps"] == 12, (imp["name"], imp["width"], imp["fps"])
        lk = imp["timeline"]["layers"][0]["keyframes"]
        assert [(k["at"], k["duration"], k.get("tween", {}).get("type")) for k in lk] == [(0, 12, "classic"), (12, 1, None)], lk
        sq = lk[0]["elements"][0]
        assert sq["kind"] == "shape" and sq["paths"][0]["fill"] == "#00c800", sq
        assert abs(lk[1]["elements"][0]["matrix"][4] - lk[0]["elements"][0]["matrix"][4] - 300) < 0.5
        src = d["assets"].get(imp.get("source", ""))
        assert src and src["path"].endswith(".swf"), imp.get("source")
        print("imported SWF:", [(k["at"], k["duration"], k.get("tween", {}).get("type")) for k in lk], "source", src["path"])
        time.sleep(0.5)
        page.screenshot(path=str(OUT / "04-imported.png"))

        # Media's "Edit in Animate" makes another editable copy of the movie.
        n_anims = len(d["animations"])
        page.click(".rail button:has-text('Media')")
        page.click(".tabs button:has-text('SWF')")
        page.locator(".card:has-text('square-move')").first.locator("button:has-text('Edit in Animate')").click()
        page.wait_for_selector(".modal:has-text('Imported')", timeout=20000)
        page.click(".modal button.primary:has-text('OK')")
        d = save_doc()
        assert len(d["animations"]) == n_anims + 1 and d["animations"][-1]["source"] == imp["source"] and d["animations"][-1]["name"] == "square-move 2", [a["name"] for a in d["animations"]]
        print("media edit in animate: animations", [a["name"] for a in d["animations"]])

        # ------------------------------------------------------------ in a scene, drawn by a Runner
        page.select_option(".an-top select", d["animations"][0]["id"])
        time.sleep(0.3)
        page.click(".an-top button:has-text('Add to scene')")
        time.sleep(0.3)
        d = save_doc()
        lay = next(l for l in d["scenes"][0]["layers"] if l["type"] == "animation")
        assert lay["props"]["animation"] == d["animations"][0]["id"]
        runner = ctx.new_page()
        watch_console(runner, errors)
        runner.goto(core.url("/runner.html?w=out-0"))
        time.sleep(4)
        runner.screenshot(path=str(OUT / "05-runner.png"))
        shot = runner.screenshot()
        from PIL import Image
        import io
        im = Image.open(io.BytesIO(shot)).convert("RGB")
        w, h = im.size
        # The text "Hello visitors" area or the clip: something lit in the scene.
        lit = sum(1 for x in range(0, w, 8) for y in range(0, h, 8) if sum(im.getpixel((x, y))) > 300)
        assert lit > 50, lit
        print("runner: lit samples", lit)
        runner.close()
        b.close()
finally:
    core.stop()

bad = [f for f in failed if "/api/dialog" not in f]
print("failed requests:", bad)
print("errors:", errors)
if errors or bad:
    sys.exit(1)
