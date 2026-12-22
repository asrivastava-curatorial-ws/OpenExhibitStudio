"""Masks from a camera: light only the objects, or only the visitors.

* Mapping → Masks → Objects with the simulator camera: the empty scene, then two objects; their outlines become
  masks and the projector's window is lit on the objects and black around them;
* everything but the objects; removing the masks; a mask drawn by hand stays;
* Live with the simulated visitor: measured, started, and the light follows it in the Runner; "everything but them";
* a real camera stream (Chrome's fake camera playing a film with a bright patch): light only on the patch;
  the person model loads and finds nobody; without a camera the output shows everything, or nothing.

python3 tests/e2e/camera_masks.py [outdir]
"""
import base64, io, struct, subprocess, shutil, sys, tempfile, time
from pathlib import Path
from PIL import Image
from playwright.sync_api import sync_playwright
sys.path.insert(0, str(Path(__file__).parent))
from harness import Core, browser, watch_console

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/oex-camera-masks")
OUT.mkdir(parents=True, exist_ok=True)
errors = []
tmp = Path(tempfile.mkdtemp(prefix="oex-masks-"))
warp = {"corners": [[0, 0], [1, 0], [1, 1], [0, 1]], "grid": {"cols": 2, "rows": 2, "offsets": [[0, 0]] * 4}}
DRAWN = {"id": "Mdrawn", "points": [[0, 0], [0.04, 0], [0.04, 0.04], [0, 0.04]], "feather": 0, "invert": False}
doc = {
    "format": "openexhibit", "version": 2, "id": "Xmasks", "title": "Camera masks", "languages": ["en"], "assets": {},
    "screens": [{"id": "D1", "name": "Main", "width": 1280, "height": 720, "start": "S1", "idleSeconds": 0}],
    "scenes": [{"id": "S1", "name": "White", "width": 1280, "height": 720, "background": "#ffffff", "transition": {"type": "cut", "duration": 0}, "layers": []}],
    "variables": [], "rules": [], "timelines": [], "devices": [], "audience": {"decks": []},
    "installation": {"template": "Projector", "nodes": [{"id": "pc1", "name": "PC"}], "surfaces": [], "viewer": [0, 1.6, 0], "outputs": [
        {"id": "O1", "name": "Projector", "node": "pc1", "kind": "projector", "display": {"monitor": "", "index": -1, "region": []}, "resolution": [1280, 720], "rotation": 0,
         "flipX": False, "flipY": False, "source": {"type": "screen", "screen": "D1", "view": [0, 0, 1, 1]}, "warp": warp,
         "blend": {"mode": "off", "group": "", "stack": "", "edges": [0, 0, 0, 0], "feather": 1, "curve": 2, "gamma": 2.2}, "masks": [DRAWN],
         "color": {"brightness": 0, "contrast": 1, "saturation": 1, "gamma": 1, "gain": [1, 1, 1], "blackLift": 0}, "touch": False, "audio": False}]},
    "settings": {"idleSeconds": 0, "autoplay": "", "hideCursor": False}, "plugins": [], "extensions": {},
}


def wait(fn, page, seconds=20, what=""):
    end, last = time.time() + seconds, None
    while time.time() < end:
        last = fn()
        if last:
            return last
        page.wait_for_timeout(250)
    raise AssertionError(f"timed out: {what} (last: {last})")


def lit(page, *points):
    """Brightness (0..255) of the output at points given as fractions."""
    im = Image.open(io.BytesIO(page.screenshot())).convert("L")
    return [im.getpixel((min(im.width - 1, int(x * im.width)), min(im.height - 1, int(y * im.height)))) for x, y in points]


core = Core(mode="serve", port=9047, monitors="1280x720")
try:
    core.api("/api/project/new", {"doc": doc, "dir": str(tmp / "exhibit")})
    with sync_playwright() as p:
        b = browser(p)
        ctx = b.new_context(viewport={"width": 1600, "height": 950})
        runner = b.new_page(viewport={"width": 1280, "height": 720})
        runner.add_init_script("globalThis.__oexSimVisitor = 0.3")
        watch_console(runner, errors)
        runner.goto(core.url("/runner.html?w=out-0"))
        wait(lambda: lit(runner, (0.5, 0.5))[0] > 250, runner, 30, "white output")

        page = ctx.new_page()
        watch_console(page, errors)
        page.goto(core.url("/studio.html"))
        page.click(".rail button:has-text('Mapping')", timeout=30000)
        page.click(".proj-step:has-text('Masks')")
        page.select_option(".proj-side select >> nth=1", "sim")

        # ---------------------------------------------------------------- objects, once
        assert page.locator("button:has-text('Find the objects')").is_disabled(), "the empty scene comes first"
        page.click("button:has-text('Take the empty scene')")
        page.wait_for_selector("button:has-text('taken ✓')", timeout=60000)
        page.click("button:has-text('Find the objects')")
        page.wait_for_selector(".mask-count", timeout=120000)
        text = page.inner_text(".mask-count")
        print("found:", text)
        assert text.startswith("2 objects"), text
        page.screenshot(path=str(OUT / "01-objects.png"))
        page.click("button:has-text('Use as masks')")
        VASE, BOX, WALL, ABOVE = (0.308, 0.62), (0.68, 0.64), (0.5, 0.62), (0.308, 0.15)
        wait(lambda: lit(runner, WALL)[0] < 5, runner, 20, "masks in the Runner")
        v = lit(runner, VASE, BOX, WALL, ABOVE)
        print("vase, box, wall, above:", v)
        assert v[0] > 250 and v[1] > 250 and v[2] < 5 and v[3] < 5, v
        runner.screenshot(path=str(OUT / "02-objects-output.png"))
        site = core.api("/api/site")["installation"]["outputs"][0]["masks"]
        assert [m["id"] for m in site if m["id"] == "Mdrawn"] and len(site) == 3, [m["id"] for m in site]
        # The other way round, then without.
        page.select_option(".proj-side.right select", "around")
        page.click("button:has-text('Use as masks')")
        wait(lambda: lit(runner, WALL)[0] > 250, runner, 20, "around")
        v = lit(runner, VASE, BOX, WALL)
        assert v[0] < 5 and v[1] < 5, v
        page.click("button:has-text('found before')")
        wait(lambda: lit(runner, VASE)[0] > 250, runner, 20, "masks removed")
        assert lit(runner, (0.02, 0.02))[0] < 5, "the drawn mask is still there"

        # ---------------------------------------------------------------- live, simulated visitor
        page.click(".tabs button:has-text('Live')")
        page.select_option(".proj-side.right select >> nth=0", "bright")
        # Settings changed before starting must not lose the camera (it reopens after 3 s without pictures).
        page.wait_for_timeout(3500)
        assert not page.locator(".mask-state").count(), page.inner_text(".mask-state")
        page.click("button:has-text('Measure again'), button:has-text('Measure this output')")
        page.wait_for_selector("text=Measured. Check the preview", timeout=120000)
        page.click("button:has-text('Start on Projector')")
        page.wait_for_selector("button:has-text('Stop the live mask')")
        # The visitor stands at 0.3 of the camera's picture; the projector covers 0.08 … 0.92 of it.
        at = lambda x: ((x - 0.08) / 0.84, 0.72)
        wait(lambda: lit(runner, at(0.7))[0] < 5, runner, 20, "live mask in the Runner")
        v = lit(runner, at(0.3), at(0.7))
        print("visitor left:", v)
        assert v[0] > 240, v
        runner.evaluate("globalThis.__oexSimVisitor = 0.7")
        wait(lambda: lit(runner, at(0.7))[0] > 240 and lit(runner, at(0.3))[0] < 5, runner, 15, "the light follows")
        runner.screenshot(path=str(OUT / "03-live-output.png"))
        page.screenshot(path=str(OUT / "04-live.png"))
        page.select_option(".proj-side.right select >> nth=1", "rest")
        wait(lambda: lit(runner, at(0.7))[0] < 5 and lit(runner, at(0.3))[0] > 240, runner, 15, "everything but them")
        page.click("button:has-text('Stop the live mask')")
        wait(lambda: lit(runner, at(0.7))[0] > 250, runner, 15, "stopped")
        b.close()

        # ---------------------------------------------------------------- a real camera stream
        ff = shutil.which("ffmpeg")
        if ff:
            film = tmp / "cam.mjpeg"
            subprocess.run([ff, "-loglevel", "error", "-y", "-f", "lavfi", "-i", "color=c=0x202020:s=640x360:r=10:d=2,drawbox=x=64:y=72:w=192:h=216:c=0xe0e0e0:t=fill",
                            "-c:v", "mjpeg", "-q:v", "3", str(film)], check=True)
            uv = b"".join(struct.pack("<HH", round(i / 2 * 65534), round(j / 2 * 65534)) for j in range(3) for i in range(3))
            live = {"on": True, "camera": "gone", "cameraLabel": "", "detect": "bright", "light": "found", "threshold": 0.5, "grow": 0, "feather": 0.004, "smallest": 0.004, "hold": 0,
                    "learn": 0, "shift": [0, 0], "floor": 0, "lost": "all", "map": {"cols": 3, "rows": 3, "uv": base64.b64encode(uv).decode()}}
            put = lambda **k: core.api("/api/site/output", {"id": "O1", "patch": {"liveMask": {**live, **k}}})
            b = browser(p, args=["--use-fake-device-for-media-stream", f"--use-file-for-fake-video-capture={film}"])
            runner = b.new_page(viewport={"width": 1280, "height": 720})
            watch_console(runner, errors)
            put()
            runner.goto(core.url("/runner.html?w=out-0"))
            IN, OUTSIDE = (0.25, 0.5), (0.7, 0.5)
            wait(lambda: lit(runner, OUTSIDE)[0] < 5, runner, 40, "mask from the camera stream")
            v = lit(runner, IN, OUTSIDE, (0.12, 0.5), (0.08, 0.5), (0.38, 0.5), (0.42, 0.5))
            print("patch, outside, edges:", v)
            assert v[0] > 250 and v[2] > 240 and v[3] < 10 and v[4] > 240 and v[5] < 10, v
            put(floor=0.5, shift=[0.4, 0])
            wait(lambda: 100 < lit(runner, IN)[0] < 150 and lit(runner, (0.65, 0.5))[0] > 250, runner, 20, "moved, half dark")
            put(detect="people")
            wait(lambda: lit(runner, IN, OUTSIDE) == [0, 0], runner, 60, "person model finds nobody")
            b.close()
        # No camera at all.
        b = browser(p)
        runner = b.new_page(viewport={"width": 1280, "height": 720})
        core.api("/api/site/output", {"id": "O1", "patch": {"liveMask": {**live, "lost": "none"}}}) if ff else None
        runner.goto(core.url("/runner.html?w=out-0"))
        if ff:
            runner.wait_for_timeout(4000)
            assert lit(runner, (0.5, 0.5))[0] < 5, "nothing without a camera"
            core.api("/api/site/output", {"id": "O1", "patch": {"liveMask": live}})
            wait(lambda: lit(runner, (0.5, 0.5))[0] > 250, runner, 20, "everything without a camera")
        b.close()
    # The person model reports its start-up as warnings.
    bad = [e for e in errors if "favicon" not in e and "gl_context" not in e]
    assert not bad, "console errors:\n" + "\n".join(bad[:20])
    print("CAMERA MASKS OK")
finally:
    core.stop()
    shutil.rmtree(tmp, ignore_errors=True)
