"""The physics sandbox in the studio and in exhibits:

* Sandbox workspace: draw a circle and a box with the sketch tool (recognised loops), a box with the box tool, an
  axle with the axle tool; play: things fall and the axled circle stays; stop: back to the start; saved in the exhibit;
* Gear wall example with the visitors' preview: drag a loose gear onto a peg: it hangs on the peg and the handle
  turns it; the Handle slider changes the speed;
* Runner: the sandbox as a scene layer runs by itself; tapping its play button pauses it.

python3 tests/e2e/sandbox_flow.py [outdir]
"""
import sys, time, json, tempfile, io, math
from pathlib import Path
from playwright.sync_api import sync_playwright
sys.path.insert(0, str(Path(__file__).parent))
from harness import Core, browser, watch_console

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/oex-sandbox")
OUT.mkdir(parents=True, exist_ok=True)
EX = Path(tempfile.mkdtemp(prefix="oex-sb-ex-"))
(EX / "assets").mkdir()
doc = {
    "format": "openexhibit", "version": 2, "id": "Xsb", "title": "Sandbox test", "languages": ["en"], "assets": {},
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


errors = []
core = Core(exhibit=EX, mode="serve", port=8928, monitors="1920x1080")
try:
    with sync_playwright() as p:
        b = browser(p)
        ctx = b.new_context(viewport={"width": 1600, "height": 950})
        page = ctx.new_page()
        watch_console(page, errors)
        core.api("/api/project/save", {"doc": doc, "dir": str(Path(tempfile.mkdtemp(prefix="oex-sb-rw-")) / "exhibit")})
        page.goto(core.url("/studio.html"))
        page.click(".rail button:has-text('Sandbox'):not([disabled])", timeout=30000)
        page.click(".sb-cards .card:has-text('Empty sandbox')")
        page.wait_for_function("window.__sbTest && window.__sbTest.sim()")
        box = page.locator(".sb-canvas").bounding_box()

        def screen(x, y):
            """Page pixels of a world point (m)."""
            v = page.evaluate("window.__sbTest.view()")
            return box["x"] + v["w"] / 2 + (x - v["x"]) * v["zoom"], box["y"] + v["h"] / 2 - (y - v["y"]) * v["zoom"]

        def stroke(pts, steps=4):
            page.mouse.move(*screen(*pts[0]))
            page.mouse.down()
            for a, c in zip(pts, pts[1:]):
                for k in range(1, steps + 1):
                    page.mouse.move(*screen(a[0] + (c[0] - a[0]) * k / steps, a[1] + (c[1] - a[1]) * k / steps))
            page.mouse.up()
            time.sleep(0.25)

        objects = lambda: page.evaluate("window.__sbTest.sim().objects().map(o => ({ id: o.id, kind: o.kind, x: o.x, y: o.y, radius: o.radius, w: o.w, h: o.h, fixed: !!o.fixed }))")

        # ------------------------------------------------------------ sketch: a loop that is round becomes a circle
        circle = [(-3 + math.cos(t / 24 * 2 * math.pi) * 0.8, 4 + math.sin(t / 24 * 2 * math.pi) * 0.8) for t in range(25)]
        stroke(circle, 2)
        # a four-cornered loop becomes a box
        stroke([(1, 3), (3, 3), (3, 4.2), (1, 4.2), (1, 3.02)], 8)
        kinds = sorted(o["kind"] for o in objects())
        print("sketched:", kinds)
        assert kinds == ["box", "circle", "plane"], kinds
        c = next(o for o in objects() if o["kind"] == "circle")
        assert abs(c["radius"] - 0.8) < 0.15, c
        # ------------------------------------------------------------ box tool, then an axle on the circle
        page.keyboard.press("b")
        time.sleep(0.2)
        stroke([(4.5, 6), (6, 7)], 3)
        page.keyboard.press("h")
        time.sleep(0.2)
        # An axle through its middle: it turns there and stays put.
        page.mouse.click(*screen(c["x"], c["y"]))
        time.sleep(0.3)
        joints = page.evaluate("[...window.__sbTest.sim().joints.values()].map(j => j.def)")
        assert len(joints) == 1 and joints[0]["kind"] == "hinge" and joints[0]["a"] == c["id"] and joints[0]["b"] == "", joints
        page.screenshot(path=str(OUT / "01-drawn.png"))
        # ------------------------------------------------------------ play: boxes fall, the axled circle stays
        before = {o["id"]: o for o in objects()}
        page.mouse.move(box["x"] + 5, box["y"] + 5)
        page.keyboard.press("Space")
        time.sleep(2.5)
        after = {o["id"]: o for o in objects()}
        boxes = [i for i, o in before.items() if o["kind"] == "box"]
        for i in boxes:
            assert after[i]["y"] < before[i]["y"] - 1.5, (before[i], after[i])
        assert abs(after[c["id"]]["x"] - c["x"]) < 0.02 and abs(after[c["id"]]["y"] - c["y"]) < 0.02, after[c["id"]]
        page.screenshot(path=str(OUT / "02-running.png"))
        # ------------------------------------------------------------ stop: back to the start; save
        page.click(".sb-play button[title='Back to the start']")
        time.sleep(0.3)
        back = {o["id"]: o for o in objects()}
        for i in boxes:
            assert abs(back[i]["y"] - before[i]["y"]) < 1e-3, (back[i], before[i])
        page.keyboard.press("Control+s")
        time.sleep(1)
        saved = core.api("/api/project")["doc"]["sandboxes"][0]
        assert sorted(o["kind"] for o in saved["objects"]) == ["box", "box", "circle", "plane"], saved["objects"]
        assert saved["joints"][0]["kind"] == "hinge"
        print("design saved:", [o["kind"] for o in saved["objects"]])

        # ------------------------------------------------------------ the gear wall, as visitors get it
        page.click(".sb-top button:text-is('Examples ▾')")
        page.click(".sb-menu-item:text-is('Gear wall')")
        page.wait_for_function("window.__sbTest.sim() && window.__sbTest.sim().def.name.startsWith('Gear wall')")
        page.click(".sb-top button:text-is('Visitors')")
        time.sleep(0.5)
        gears = [o for o in objects() if o["kind"] == "gear" and o["y"] < 2]
        g = gears[0]
        # The visitors' tools: Drag is the one they get.
        page.mouse.move(*screen(g["x"], g["y"]))
        page.mouse.down()
        for k in range(1, 13):
            page.mouse.move(*screen(g["x"] + (-2.0 - g["x"]) * k / 12, g["y"] + (3.5 - g["y"]) * k / 12))
            time.sleep(0.03)
        time.sleep(0.6)
        page.mouse.up()
        time.sleep(0.5)
        pegged = page.evaluate(f"[...window.__sbTest.sim().joints.values()].some(j => j.def.peg && j.def.a === '{g['id']}')")
        assert pegged, "the gear did not hang on the peg"
        assert page.locator(".sb-tool.on").inner_text().endswith("Drag"), "visitors start with their first tool"
        page.mouse.move(box["x"] + 5, box["y"] + 5)
        page.keyboard.press("Space")
        spin = wait(lambda: page.evaluate(f"window.__sbTest.sim().objects().find(o => o.id === '{g['id']}').spin") < -0.8, 8, page=page)
        print("gear on the peg turns:", spin)
        page.screenshot(path=str(OUT / "03-gear-wall.png"))
        # Make it the start, add it to the scene and save.
        page.click(".sb-play button[title='Keep this moment as the start']")
        time.sleep(0.3)
        page.click(".sb-top button:text-is('Add to scene')")
        time.sleep(0.3)
        page.keyboard.press("Control+s")
        time.sleep(1.0)
        saved = core.api("/api/project")["doc"]
        layer = next(l for l in saved["scenes"][0]["layers"] if l["type"] == "sandbox")
        assert any(j.get("peg") for j in saved["sandboxes"][1]["joints"]), "the kept start has the gear on its peg"

        # ------------------------------------------------------------ runner: it runs by itself; play toggles
        runner = ctx.new_page()
        watch_console(runner, errors)
        runner.set_viewport_size({"width": 1920, "height": 1080})
        runner.goto(core.url("/runner.html?w=out-0"))
        time.sleep(3)
        from PIL import Image
        shot = lambda: Image.open(io.BytesIO(runner.screenshot())).convert("RGB")
        im1 = shot()
        bg = im1.getpixel((1200, 150))
        print("runner background:", bg)
        assert abs(bg[0] - 0x2d) < 12 and abs(bg[1] - 0x33) < 12 and abs(bg[2] - 0x3b) < 12, bg
        time.sleep(1)
        im2 = shot()
        # The handle gear turns: its pixels change.
        hx, hy = 440, 455
        diff = sum(abs(a - b) for a, b in zip(im1.crop((hx - 60, hy - 60, hx + 60, hy + 60)).tobytes(), im2.crop((hx - 60, hy - 60, hx + 60, hy + 60)).tobytes()))
        print("handle area change:", diff)
        assert diff > 5000, diff
        runner.screenshot(path=str(OUT / "04-runner.png"))
        # The play/pause button (bottom left) pauses it.
        runner.mouse.click(20 + 48, 1080 - 96 - 24 + 48)
        time.sleep(0.6)
        a = shot()
        time.sleep(0.8)
        c2 = shot()
        still = sum(abs(x - y) for x, y in zip(a.crop((hx - 60, hy - 60, hx + 60, hy + 60)).tobytes(), c2.crop((hx - 60, hy - 60, hx + 60, hy + 60)).tobytes()))
        print("paused change:", still)
        assert still < 2000, still
        runner.close()
        b.close()
finally:
    core.stop()

errors = [e for e in errors if "favicon" not in e]
print("errors:", errors)
assert not errors, errors
print("sandbox flow OK")
