"""The interactive examples made of sketches and drawing pads:

* 35-sketch-lab: the kaleidoscope's slice buttons set the exhibit variable "slices"; the tone figures'
  sliders set "ratio".
* 36-camera-stations (with Chrome's test camera): the stop-motion studio takes three pictures, the jump
  replay records a jump and gives the time in the air once feet off and feet down are marked, the photo
  mosaic adds a photo.
* 37-draw-on-objects: a drawing sent from the touch screen reaches the fish's list, and the projector
  lights the objects only (its "keep inside" masks).

python3 tests/e2e/interactive_examples.py [outdir]
"""
import io
import sys
import time
from pathlib import Path
from PIL import Image
from playwright.sync_api import sync_playwright
sys.path.insert(0, str(Path(__file__).parent))
from harness import Core, browser, watch_console

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/oex-interactive-examples")
OUT.mkdir(parents=True, exist_ok=True)
EXAMPLES = Path(__file__).resolve().parents[2] / "public/examples"
errors = []


def pump(page, seconds):
    end = time.time() + seconds
    while time.time() < end:
        page.evaluate("1")
        time.sleep(0.05)


def wait(fn, seconds=15, step=0.2, page=None):
    end = time.time() + seconds
    last = None
    while time.time() < end:
        if page:
            page.evaluate("1")
        try:
            last = fn()
            if last:
                return last
        except Exception as e:  # noqa: BLE001
            last = e
        time.sleep(step)
    raise AssertionError(f"timed out; last: {last}")


def runner(b, core, window="out-0"):
    page = b.new_page(viewport={"width": 1920, "height": 1080})
    watch_console(page, errors)
    page.goto(core.url(f"/runner.html?w={window}"))
    page.wait_for_function("() => window.__engine && [...window.__engine.screens.values()].some((s) => s.scene)", timeout=40000)
    pump(page, 1.5)
    return page


def drag(page, pts, steps=8):
    page.mouse.move(*pts[0])
    page.mouse.down()
    for a, c in zip(pts, pts[1:]):
        for i in range(1, steps + 1):
            page.mouse.move(a[0] + (c[0] - a[0]) * i / steps, a[1] + (c[1] - a[1]) * i / steps)
            page.evaluate("1")
    page.mouse.up()


def pixel(page, x, y):
    return Image.open(io.BytesIO(page.screenshot())).convert("RGB").getpixel((x, y))


with sync_playwright() as p:
    b = browser(p, args=["--use-fake-device-for-media-stream"])

    # 35: sketch lab
    core = Core(exhibit=EXAMPLES / "35-sketch-lab", mode="serve", port=9030, monitors="1920x1080")
    try:
        var = lambda n: core.api("/api/session").get("vars", {}).get(n)  # noqa: E731
        k = runner(b, core)
        k.mouse.click(400, 500)                       # Kaleidoscope
        pump(k, 2.5)
        drag(k, [(960, 300), (1150, 450), (1020, 640)])
        k.mouse.click(1025, 1020)                     # 8 slices
        wait(lambda: var("slices") == 8, 10, page=k)
        k.screenshot(path=str(OUT / "kaleidoscope.png"))
        k.mouse.click(190, 70)                        # back to the menu
        pump(k, 1.2)
        k.mouse.click(1520, 500)                      # Tone figures
        pump(k, 2.5)
        drag(k, [(1735, 540), (1735, 300)], 10)       # the right slider up
        ratio = wait(lambda: var("ratio") not in (None, "2:3") and var("ratio"), 10, page=k)
        k.screenshot(path=str(OUT / "tone-figures.png"))
        print("sketch lab: slices 8, ratio", ratio)
        k.close()
    finally:
        core.stop()

    # 36: camera stations (Chrome's test camera)
    core = Core(exhibit=EXAMPLES / "36-camera-stations", mode="serve", port=9031, monitors="1920x1080")
    try:
        var = lambda n: core.api("/api/session").get("vars", {}).get(n)  # noqa: E731
        k = runner(b, core)
        k.mouse.click(500, 450)                       # Stop-motion studio
        pump(k, 1)

        def take(n):
            k.mouse.click(1630, 160)
            pump(k, 0.4)
            return (var("frames") or 0) >= n
        wait(lambda: take(1), 20, 0.3, page=k)        # the camera may take a few seconds to start
        for n in (2, 3):
            wait(lambda n=n: take(n), 10, 0.3, page=k)
        k.screenshot(path=str(OUT / "stop-motion.png"))
        k.mouse.click(1630, 1010)                     # back
        pump(k, 1.2)
        k.mouse.click(1420, 450)                      # Jump replay
        pump(k, 1)
        wait(lambda: pixel(k, 700, 540) != (22, 27, 34), 20, 0.5, page=k)   # the camera shows
        k.mouse.click(1630, 145)                      # Jump!
        pump(k, 7)                                    # 3 s countdown, 2.5 s recording
        k.mouse.click(1630, 440)                      # pause
        k.mouse.click(1750, 315)                      # step to picture 2…
        k.mouse.click(1510, 575)                      # feet off
        for _ in range(3):
            k.mouse.click(1750, 315)                  # three pictures on
            pump(k, 0.1)
        k.mouse.click(1750, 575)                      # feet down
        airtime = wait(lambda: (var("airtime") or 0) > 0 and var("airtime"), 10, page=k)
        k.screenshot(path=str(OUT / "jump-replay.png"))
        k.mouse.click(1630, 1010)
        pump(k, 1.2)
        k.mouse.click(500, 800)                       # Photo mosaic
        pump(k, 1)
        wait(lambda: pixel(k, 1630, 470) != (22, 27, 34), 20, 0.5, page=k)
        k.mouse.click(1630, 760)                      # Add my photo (3 s countdown)
        wait(lambda: var("photos") == 1, 15, page=k)
        k.screenshot(path=str(OUT / "photo-mosaic.png"))
        print("camera stations: 3 pictures, air time", airtime, "s, 1 photo")
        k.close()
    finally:
        core.stop()

    # 37: draw on objects (touch screen and wall projector)
    core = Core(exhibit=EXAMPLES / "37-draw-on-objects", mode="serve", port=9032, monitors="1920x1080,1920x1080")
    try:
        var = lambda n: core.api("/api/session").get("vars", {}).get(n)  # noqa: E731
        k = runner(b, core, "out-0")
        w = runner(b, core, "out-1")
        # The projector lights the objects (dimly, until painted) and nothing else.
        inside, outside = pixel(w, 400, 600), pixel(w, 960, 980)
        assert inside[0] > 30 and outside == (0, 0, 0), (inside, outside)
        drag(k, [(900, 300), (1500, 500), (1200, 800)])
        k.mouse.click(1820, 993)                      # Send
        sent = wait(lambda: len(var("fish_drawings") or []) == 1 and var("fish_drawings"), 10, page=k)
        # The fish now shows the white paper with the drawing.
        lit = wait(lambda: (lambda c: c[0] > 200 and c)(pixel(w, 400, 600)), 15, 0.5, page=w)
        assert pixel(w, 960, 980) == (0, 0, 0)
        w.screenshot(path=str(OUT / "wall.png"))
        print("draw on objects: sent", sent[0][:40], "… fish lit", lit)
    finally:
        core.stop()

errors = [e for e in errors if "favicon" not in e and "willReadFrequently" not in e]
if errors:
    print("console errors:", *errors, sep="\n  ")
    raise SystemExit(1)
print("INTERACTIVE EXAMPLES OK")
