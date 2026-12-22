"""The animatronic example (25-talking-guide) in the Runner and in Studio:

* with nobody there the core plays the idle animation and the figure on screen looks around (its picture changes);
* the "Say hello" button plays the greeting (the core says so, the figure moves, its sound starts), then the idle
  animation comes back by itself;
* Studio's Motion workspace opens the guide with its three animations and plays the greeting.

python3 tests/e2e/motion_example.py [outdir]
"""
import sys, time, json, io
from pathlib import Path
from playwright.sync_api import sync_playwright
sys.path.insert(0, str(Path(__file__).parent))
from harness import Core, browser, watch_console
from PIL import Image, ImageChops

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/oex-motion-example")
OUT.mkdir(parents=True, exist_ok=True)
EX = Path(__file__).resolve().parents[2] / "public/examples/25-talking-guide"
doc = json.loads((EX / "exhibit.json").read_text())
rig = doc["motions"][0]


def wait(fn, seconds=15, step=0.25, page=None):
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


def changed(a, b):
    d = ImageChops.difference(a, b).convert("L").point(lambda v: 255 if v > 24 else 0)
    return d.histogram()[255]


def playing():
    return core.api("/api/motion")["rigs"][0]["playing"]


errors = []
core = Core(exhibit=EX, mode="serve", port=8952, monitors="1920x1080")
try:
    with sync_playwright() as p:
        b = browser(p)
        ctx = b.new_context(viewport={"width": 1920, "height": 1080})
        runner = ctx.new_page()
        watch_console(runner, errors)
        sounds = []
        runner.expose_function("__heard", lambda src: sounds.append(src))
        runner.add_init_script("""(() => {
          const play = HTMLMediaElement.prototype.play;
          HTMLMediaElement.prototype.play = function () { window.__heard(String(this.src)); return play.call(this); };
        })()""")
        runner.goto(core.url("/runner.html?w=out-0"))
        box = (100, 80, 960, 1000)
        fig = lambda: Image.open(io.BytesIO(runner.screenshot(clip={"x": box[0], "y": box[1], "width": box[2] - box[0], "height": box[3] - box[1]}))).convert("RGB")
        # The figure is drawn (a lit head over the dark background).
        wait(lambda: max(fig().convert("L").getextrema()) > 120, 40, step=1, page=runner)
        assert wait(lambda: playing() == "K-look", 10, page=runner)
        print("idle animation:", playing())
        a = fig()
        a.save(OUT / "01-idle.png")
        time.sleep(1.6)
        runner.evaluate("1")
        bb = fig()
        n = changed(a, bb)
        print("figure pixels changed while looking around:", n)
        assert n > 150, n
        # A visitor presses "Say hello".
        runner.mouse.click(1060 + 310, 600 + 65)
        assert wait(lambda: playing() == "K-hello", 10, page=runner)
        st = core.api("/api/motion")["rigs"][0]
        print("after the button:", st["playing"], "t", round(st["t"], 2))
        time.sleep(1.2)
        runner.evaluate("1")
        h1 = fig()
        h1.save(OUT / "02-hello.png")
        time.sleep(0.5)
        runner.evaluate("1")
        h2 = fig()
        n = changed(h1, h2)
        print("figure pixels changed while greeting:", n)
        assert n > 150, n
        wait(lambda: any("guide-hello" in s for s in sounds), 10, page=runner)
        print("sounds started:", [s.rsplit('/', 1)[-1] for s in sounds])
        # The greeting ends; the idle animation comes back.
        clip = next(c for c in rig["clips"] if c["id"] == "K-hello")
        assert wait(lambda: playing() == "K-look", clip["duration"] + 6, page=runner)
        print("back to:", playing())
        # Stopping a clip stops its sound.
        runner.mouse.click(1060 + 310, 770 + 65)
        assert wait(lambda: playing() == "K-surprise", 10, page=runner)
        runner.close()

        # Studio: the guide in the Motion workspace.
        ctx2 = b.new_context(viewport={"width": 1600, "height": 950})
        page = ctx2.new_page()
        watch_console(page, errors)
        page.goto(core.url("/studio.html"))
        page.wait_for_selector(".rail")
        page.click(".rail button:has-text('Motion'):not([disabled])", timeout=30000)
        page.wait_for_selector(".mo-top")
        clips = page.locator(".mo-top select").nth(1).locator("option").all_inner_texts()
        print("animations:", clips)
        assert clips == ["Look around (idle)", "Hello", "Surprise"], clips
        page.locator(".mo-top select").nth(1).select_option(label="Hello")
        page.keyboard.press("Escape")
        page.click(".mo-top button[title^='Play']")
        time.sleep(1.4)
        page.evaluate("1")
        page.screenshot(path=str(OUT / "03-studio.png"))
        ph = float(page.locator(".mo-time").inner_text().split("/")[0])
        print("Studio playhead:", ph)
        assert ph > 0.5, ph
        b.close()
finally:
    core.stop()

errors = [e for e in errors if "favicon" not in e and "willReadFrequently" not in e]
print("errors:", errors)
assert not errors, errors
print("motion example OK")
