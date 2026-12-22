"""Sketches (p5.js) in the studio and in exhibits:

* the Sketch workspace: a new sketch; code that loads exhibit media by name, prints, draws and takes the
  mouse and keys; Play shows it in the preview (pixels), clicks and keys reach it (console);
* errors: a runtime error is listed with its file and line and marked in the gutter; a syntax error is
  marked as it is typed;
* an example with its own shader files (WEBGL, loadShader) runs without errors;
* Download: a .zip with index.html, p5.min.js and the files;
* Runner: a scene with a Sketch layer draws it, a tap on it sets an exhibit variable (exhibit.set).

python3 tests/e2e/sketch_flow.py [outdir]
"""
import sys, time, json, tempfile, hashlib, struct, zlib, io, zipfile
from pathlib import Path
from playwright.sync_api import sync_playwright
sys.path.insert(0, str(Path(__file__).parent))
from harness import Core, browser, watch_console

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/oex-sketch")
OUT.mkdir(parents=True, exist_ok=True)
EX = Path(tempfile.mkdtemp(prefix="oex-sketch-ex-"))
(EX / "assets").mkdir()


def png(w, h, rgb):
    raw = b"".join(b"\x00" + bytes(rgb) * w for _ in range(h))
    chunk = lambda t, d: struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xffffffff)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b"")


logo = png(64, 64, (255, 0, 0))
(EX / "assets/logo.png").write_bytes(logo)

RUNNER_SKETCH = """
function setup() {
  createCanvas(640, 360);
}
function draw() {
  background(255, 136, 0);
  fill(0, 200, 0);
  rect(220, 100, 200, 160);
}
function mousePressed() {
  exhibit.set('taps', (Number(exhibit.get('taps')) || 0) + 1);
}
"""

doc = {
    "format": "openexhibit", "version": 2, "id": "Xsk", "title": "Sketch test", "languages": ["en"],
    "assets": {"A1": {"id": "A1", "name": "logo.png", "path": "assets/logo.png", "kind": "image", "sha256": hashlib.sha256(logo).hexdigest(), "size": len(logo), "width": 64, "height": 64}},
    "screens": [{"id": "D1", "name": "Main", "width": 1280, "height": 720, "start": "S1", "idleSeconds": 0}],
    "scenes": [{"id": "S1", "name": "Show", "width": 1280, "height": 720, "background": "#000000", "transition": {"type": "cut", "duration": 0},
                "layers": [{"id": "LY1", "name": "Sketch", "type": "sketch", "x": 0, "y": 0, "w": 1280, "h": 720, "rotation": 0, "opacity": 1, "visible": True,
                            "props": {"sketch": "SK1", "fit": "contain", "background": True, "interactive": True}}]}],
    "variables": [{"name": "level", "value": 30}, {"name": "taps", "value": 0}], "rules": [], "timelines": [], "devices": [], "audience": {"decks": []},
    "installation": {"template": "Kiosk", "nodes": [{"id": "pc1", "name": "PC"}], "surfaces": [], "viewer": [0, 1.6, 0],
                     "outputs": [{"id": "O1", "name": "Monitor", "node": "pc1", "kind": "touch", "display": {"monitor": "", "index": 0, "region": []}, "resolution": [1280, 720], "rotation": 0, "flipX": False, "flipY": False,
                                  "source": {"type": "screen", "screen": "D1", "view": [0, 0, 1, 1]}, "warp": {"corners": [[0, 0], [1, 0], [1, 1], [0, 1]], "grid": {"cols": 2, "rows": 2, "offsets": [[0, 0]] * 4}},
                                  "blend": {"mode": "off", "group": "", "stack": "", "edges": [0, 0, 0, 0], "feather": 1, "curve": 2, "gamma": 2.2}, "masks": [], "color": {"brightness": 0, "contrast": 1, "saturation": 1, "gamma": 1, "gain": [1, 1, 1], "blackLift": 0}, "touch": True, "audio": True}]},
    "settings": {"idleSeconds": 0, "autoplay": "", "hideCursor": False}, "plugins": [], "extensions": {},
    "sketches": [{"id": "SK1", "name": "Runner sketch", "files": [{"name": "sketch.js", "text": RUNNER_SKETCH}]}],
}
(EX / "exhibit.json").write_text(json.dumps(doc))

CODE = """let img, n = 0;
function preload() { img = loadImage('logo.png'); }
function setup() { createCanvas(400, 300); print('ready', exhibit.get('level')); }
function draw() {
  background(0, 128, 255);
  image(img, 10, 10, 64, 64);
  noStroke();
  fill(255, 255, 0);
  rect(200, 100, 100, 100);
}
function mousePressed() { n++; print('click', round(mouseX), round(mouseY)); }
function keyPressed() { print('key', key); }
"""
BROKEN = CODE.replace("  image(img, 10, 10, 64, 64);", "  image(img, 10, 10, 64, 64);\n  missingThing();")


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


errors = []
core = Core(exhibit=EX, mode="serve", port=8920, monitors="1280x720")
try:
    with sync_playwright() as p:
        b = browser(p)
        ctx = b.new_context(viewport={"width": 1600, "height": 1000}, accept_downloads=True)
        page = ctx.new_page()
        watch_console(page, errors)
        downloads = []
        page.on("download", lambda d: downloads.append(d))
        core.api("/api/project/save", {"doc": doc, "dir": str(Path(tempfile.mkdtemp(prefix="oex-sketch-rw-")) / "exhibit")})
        page.goto(core.url("/studio.html"))
        page.click(".rail button:has-text('Sketch'):not([disabled])", timeout=30000)
        page.wait_for_selector(".sk-ws")
        # The exhibit has one sketch already; make a new one.
        page.click(".sk-top button:text-is('New')")
        wait(lambda: page.locator(".sk-top select option").count() == 2, 5)

        def set_code(text):
            page.evaluate("""(t) => { const a = document.querySelector('.sk-code textarea'); a.focus(); a.value = t; a.dispatchEvent(new Event('input', { bubbles: true })); a.blur(); }""", text)
            time.sleep(0.3)

        def console_text():
            return page.locator(".sk-log").inner_text()

        def preview_px(x, y):
            return page.evaluate("""([x, y]) => {
                const c = document.querySelector('.sk-preview canvas'); const d = c.width / 400;
                const t = document.createElement('canvas'); t.width = c.width; t.height = c.height;
                const g = t.getContext('2d'); g.drawImage(c, 0, 0);
                return Array.from(g.getImageData(Math.round(x * d), Math.round(y * d), 1, 1).data);
            }""", [x, y])

        set_code(CODE)
        page.click(".sk-play")
        wait(lambda: "ready 30" in console_text(), 15)
        page.wait_for_selector(".sk-preview canvas")
        time.sleep(0.5)
        px = {"yellow": preview_px(250, 150), "logo": preview_px(40, 40), "bg": preview_px(150, 250)}
        print("preview pixels:", px)
        assert px["yellow"][0] > 230 and px["yellow"][1] > 230 and px["yellow"][2] < 40, px
        assert px["logo"][0] > 230 and px["logo"][1] < 40, px
        assert px["bg"][2] > 230 and 100 < px["bg"][1] < 160, px
        # A click and a key reach the sketch.
        cv = page.locator(".sk-preview canvas").bounding_box()
        page.mouse.click(cv["x"] + 100 * cv["width"] / 400, cv["y"] + 200 * cv["height"] / 300)
        wait(lambda: any(l.startswith("click 100 200") or l.startswith("click 99 200") or l.startswith("click 100 199") for l in console_text().split("\n")), 5)
        page.keyboard.press("a")
        wait(lambda: "key a" in console_text(), 5)
        page.screenshot(path=str(OUT / "01-preview.png"))

        # ------------------------------------------------------------ errors
        set_code(BROKEN)
        page.click(".sk-play")
        wait(lambda: "missingThing" in console_text(), 10)
        line = next(l for l in console_text().split("\n") if "missingThing" in l)
        assert "sketch.js:7" in line, line
        wait(lambda: page.locator(".an-gutter .bad").count() >= 1, 5)
        assert page.locator(".an-gutter .bad").first.inner_text() == "7"
        set_code(CODE + "\nlet broken = ;\n")
        wait(lambda: page.locator(".an-gutter .bad").count() >= 1 and page.locator(".an-gutter .bad").first.inner_text() == "14", 5)
        page.screenshot(path=str(OUT / "02-errors.png"))
        set_code(CODE)
        print("errors: runtime error at sketch.js:7 and a syntax error marked on line 14")

        # ------------------------------------------------------------ an example with its own shader files
        page.click(".sk-top button:text-is('Examples…')")
        page.click(".modal .card:has-text('Shader colours')")
        wait(lambda: page.locator(".sk-file:has-text('shader.frag')").count() == 1, 5)
        page.click(".sk-play")
        time.sleep(1.5)
        assert "Error" not in console_text(), console_text()
        lit = page.evaluate("""() => {
            const c = document.querySelector('.sk-preview canvas');
            const t = document.createElement('canvas'); t.width = c.width; t.height = c.height;
            const g = t.getContext('2d'); g.drawImage(c, 0, 0);
            const d = g.getImageData(0, 0, t.width, t.height).data; let n = 0;
            for (let i = 0; i < d.length; i += 4 * 97) if (d[i] + d[i + 1] + d[i + 2] > 60) n++;
            return n;
        }""")
        assert lit > 100, lit
        page.screenshot(path=str(OUT / "03-shader.png"))
        print("example: shader sketch lit samples", lit)

        # ------------------------------------------------------------ download
        before = len(downloads)
        page.click(".sk-top button:text-is('Download…')")
        wait(lambda: page.evaluate("1") and len(downloads) > before, 20)
        zpath = OUT / "sketch.zip"
        downloads[-1].save_as(str(zpath))
        names = zipfile.ZipFile(zpath).namelist()
        assert {"index.html", "p5.min.js", "sketch.js", "shader.frag", "shader.vert", "style.css"} <= set(names), names
        print("download:", sorted(names))
        page.click(".sk-stop")

        # ------------------------------------------------------------ in an exhibit (Runner)
        runner = ctx.new_page()
        watch_console(runner, errors)
        runner.goto(core.url("/runner.html?w=out-0"))
        time.sleep(3)
        from PIL import Image
        im = Image.open(io.BytesIO(runner.screenshot())).convert("RGB")
        w, h = im.size
        green = im.getpixel((w // 2, h // 2))
        orange = im.getpixel((w // 8, h // 2))
        print("runner pixels:", green, orange)
        assert green[1] > 150 and green[0] < 60, green
        assert orange[0] > 230 and 100 < orange[1] < 170, orange
        runner.mouse.click(w // 2, h // 2)
        wait(lambda: core.api("/api/session")["vars"].get("taps") == 1, 10)
        runner.screenshot(path=str(OUT / "04-runner.png"))
        print("runner: drawn, a tap set taps = 1")
        runner.close()
        b.close()
finally:
    core.stop()

errors = [e for e in errors if "willReadFrequently" not in e and "missingThing" not in e and "favicon" not in e]
print("errors:", errors)
assert not errors, errors
print("sketch flow OK")
