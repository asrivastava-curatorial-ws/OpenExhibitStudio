"""The planetarium (Sky workspace, sky and dome layers), on the 24-planetarium example:

* a night sky draws stars; C switches constellation lines (the picture changes); search goes to the Moon and
  describes it; the clock runs faster with L;
* the show plays its first step (caption, view) and moves on;
* a dome preview is a circle (black corners); a dome master exports as a square PNG;
* in the Runner the kiosk sky draws with its visitors' buttons, and a tap on a button switches the lines.

python3 tests/e2e/sky_flow.py [outdir]
"""
import sys, time, json, tempfile, io
from pathlib import Path
from playwright.sync_api import sync_playwright
sys.path.insert(0, str(Path(__file__).parent))
from harness import Core, browser, watch_console
from PIL import Image, ImageChops, ImageStat

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/oex-sky")
OUT.mkdir(parents=True, exist_ok=True)
EX = Path(__file__).resolve().parents[2] / "public/examples/24-planetarium"
doc = json.loads((EX / "exhibit.json").read_text())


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


def pump(page, n=8):
    for _ in range(n):
        page.evaluate("1")
        time.sleep(0.25)


def canvas_png(page, sel):
    return Image.open(io.BytesIO(page.locator(sel).screenshot())).convert("RGB")


errors = []
core = Core(exhibit=EX, mode="serve", port=8944, monitors="1920x1080")
try:
    with sync_playwright() as p:
        b = browser(p)
        ctx = b.new_context(viewport={"width": 1600, "height": 950}, accept_downloads=True)
        page = ctx.new_page()
        watch_console(page, errors)
        downloads = []
        page.on("download", lambda d: downloads.append(d))
        core.api("/api/project/save", {"doc": doc, "dir": str(Path(tempfile.mkdtemp(prefix="oex-sky-rw-")) / "exhibit")})
        page.goto(core.url("/studio.html"))
        page.click(".rail button:has-text('Sky'):not([disabled])", timeout=30000)
        page.wait_for_selector(".sk-canvas")
        # Night in Bengaluru, looking south-east, the clock stopped.
        page.evaluate("() => { const p = window.__skyTest(); p.dateMs = Date.parse('2026-12-19T16:00:00Z'); p.rate = 0; p.view = { az: 110, alt: 35, fov: 100 }; }")
        wait(lambda: page.evaluate("() => !!window.__skyTest().data"), 20, page=page)
        pump(page, 10)
        night = canvas_png(page, ".sk-canvas")
        night.save(OUT / "01-night.png")
        st = ImageStat.Stat(night.crop((200, 100, 900, 400)))
        bright = sum(1 for px in night.crop((200, 100, 900, 400)).get_flattened_data() if sum(px) > 400)
        print("night sky: mean", [round(x) for x in st.mean], "bright pixels", bright)
        assert max(st.mean) < 60 and bright > 30, (st.mean, bright)
        # C: constellation lines off; the picture changes.
        lines_on = page.evaluate("() => window.__skyTest().look.constellationLines")
        page.mouse.move(700, 300)
        page.keyboard.press("c")
        pump(page, 4)
        assert page.evaluate("() => window.__skyTest().look.constellationLines") != lines_on
        after = canvas_png(page, ".sk-canvas")
        diff = ImageChops.difference(night, after).convert("L")
        changed = sum(1 for v in diff.get_flattened_data() if v > 40)
        print("pixels changed by C:", changed)
        assert changed > 500, changed
        page.keyboard.press("c")
        # Search: the Moon.
        page.keyboard.press("Control+f")
        page.fill(".sk-search", "Moon")
        page.keyboard.press("Enter")
        wait(lambda: page.evaluate("() => { const s = window.__skyTest().sel; return s && s.kind === 'body' && s.id === 'Moon'; }"), 5, page=page)
        info = page.evaluate("() => window.__skyTest().info()")
        print("Moon:", info[:4])
        assert info[0] == "Moon" and "Distance" in " ".join(info)
        page.keyboard.press("Escape")
        # L: faster.
        page.keyboard.press("l")
        page.keyboard.press("l")
        assert page.evaluate("() => window.__skyTest().rate") > 1
        # The show: the second sky.
        page.select_option(".sk-top select", label="Evening show")
        page.wait_for_function("() => window.__skyTest() && window.__skyTest().sky.name === 'Evening show'")
        page.click(".sk-win[title='Show']")
        page.click(".sk-pane button:has-text('Play')")
        wait(lambda: page.evaluate("() => window.__skyTest().caption") == "The Sun sets in the south-west", 5, page=page)
        pump(page, 6)
        canvas_png(page, ".sk-canvas").save(OUT / "02-show.png")
        page.click(".sk-pane button:has-text('⏭')")
        assert page.evaluate("() => window.__skyTest().show.index") == 1
        # Fulldome: preview (a circle) and a PNG master.
        page.click(".sk-win[title='Fulldome']")
        page.click(".sk-item:has-text('Evening show dome')")
        pump(page, 12)
        dome = canvas_png(page, ".sk-canvas")
        dome.save(OUT / "03-dome.png")
        w, h = dome.size
        side = min(w, h)
        x0, y0 = (w - side) // 2, (h - side) // 2
        corner = dome.getpixel((x0 + 6, y0 + 6))
        inner = ImageStat.Stat(dome.crop((x0 + side // 4, y0 + side // 4, x0 + 3 * side // 4, y0 + 3 * side // 4))).mean
        print("dome corner", corner, "inside", [round(v) for v in inner])
        assert sum(corner) < 20 and sum(inner) > 3
        page.click(".sk-pane button:has-text('Export video')")
        page.select_option(".modal select >> nth=0", "png")
        page.select_option(".modal select >> nth=1", "1024")
        page.click(".modal button:has-text('Export…')")
        wait(lambda: len(downloads) >= 1, 90, step=0.5, page=page)
        f = OUT / "dome.png"
        downloads[0].save_as(str(f))
        im = Image.open(f)
        print("dome master:", im.size)
        assert im.size == (1024, 1024)
        assert sum(im.convert("RGB").getpixel((3, 3))) < 20
        # The Runner: the kiosk sky with its buttons.
        runner = ctx.new_page()
        watch_console(runner, errors)
        runner.set_viewport_size({"width": 1920, "height": 1080})
        runner.goto(core.url("/runner.html?w=out-0"))
        shot = lambda: Image.open(io.BytesIO(runner.screenshot())).convert("RGB")
        # The “Lines” button (first of the bar of eight, 124 px wide with 10 px gaps, centred).
        x_lines = (1920 - (8 * 124 + 7 * 10)) / 2 + 62

        def button_shown():
            # Its frame and label are bright whatever the time of day behind the bar.
            box = shot().crop((int(x_lines - 62), 1080 - 24 - 64, int(x_lines + 62), 1080 - 24)).resize((31, 16))
            return max(sum(px) for px in box.getdata()) > 300
        wait(button_shown, 30, step=1, page=runner)
        r1 = shot()
        r1.save(OUT / "04-runner.png")
        runner.mouse.click(x_lines, 1080 - 24 - 32)
        time.sleep(2)
        r2 = shot()
        d = ImageChops.difference(r1.crop((0, 0, 1920, 880)), r2.crop((0, 0, 1920, 880))).convert("L")
        changed = sum(1 for v in d.get_flattened_data() if v > 25)
        print("runner: pixels changed by the Lines button", changed)
        assert changed > 300, changed
        runner.close()
        b.close()
finally:
    core.stop()

errors = [e for e in errors if "favicon" not in e and "willReadFrequently" not in e]
print("errors:", errors)
assert not errors, errors
print("sky flow OK")
