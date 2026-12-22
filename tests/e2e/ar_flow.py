"""Augmented reality (AR workspace, visitors' page, AR layer) on the 27-ar-panels example, with a fake camera that films
the panels on a table (the monsoon panel for 6 s, then the wind panel, moving a little):

* Studio: both pictures are rated as good targets; content is dragged on the picture in the 3D editor; the camera
  test finds the panel in view and draws its content over the camera picture;
* the visitors' page (/ar?ar=…) starts, finds the panels and draws their content; a tap on the button opens its link;
  the wind panel's turbine model loads with its animation;
* the exported web site has the page, ar.json and the media;
* the kiosk's AR layer (magic window) finds a panel in the Runner.

python3 tests/e2e/ar_flow.py [outdir]
"""
import sys, time, json, tempfile, io, subprocess, zipfile
from pathlib import Path
import numpy as np
from playwright.sync_api import sync_playwright
sys.path.insert(0, str(Path(__file__).parent))
from harness import Core, browser, watch_console
from PIL import Image, ImageFilter, ImageStat

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/oex-ar")
OUT.mkdir(parents=True, exist_ok=True)
EX = Path(__file__).resolve().parents[2] / "public/examples/27-ar-panels"
doc = json.loads((EX / "exhibit.json").read_text())


def homography(src, dst):
    a = []
    for (x, y), (u, v) in zip(src, dst):
        a.append([x, y, 1, 0, 0, 0, -u * x, -u * y, -u])
        a.append([0, 0, 0, x, y, 1, -v * x, -v * y, -v])
    _, _, vt = np.linalg.svd(np.array(a, dtype=float))
    h = vt[-1].reshape(3, 3)
    return h / h[2, 2]


def camera_video(path, seconds=12, fps=15, w=640, h=480):
    """The panels on a table, as a camera films them (the first, then the second), written as y4m."""
    rnd = np.random.default_rng(4)
    table = Image.fromarray((rnd.random((h // 8, w // 8, 3)) * 60 + 90).astype("uint8")).resize((w, h), Image.BICUBIC).filter(ImageFilter.GaussianBlur(3))
    panels = [Image.open(EX / "assets/panel-monsoon.jpg").convert("RGBA"), Image.open(EX / "assets/panel-wind.jpg").convert("RGBA")]
    proc = subprocess.Popen(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{w}x{h}", "-r", str(fps), "-i", "-",
                             "-pix_fmt", "yuv420p", "-f", "yuv4mpegpipe", str(path)], stdin=subprocess.PIPE)
    n = seconds * fps
    for i in range(n):
        t = i / fps
        p = panels[0] if t < seconds / 2 else panels[1]
        pw, ph = p.size
        k = 2 * np.pi * t / 6
        cx, cy, s = 320 + 18 * np.sin(k), 235 + 10 * np.cos(k * 1.3), 360 + 20 * np.sin(k * 0.7)
        hw, hh = s / 2, s * 0.75 / 2
        tilt = 0.12 * np.sin(k * 0.5)
        quad = [(cx - hw * (1 - tilt), cy - hh), (cx + hw * (1 + tilt), cy - hh * 1.03), (cx + hw * (1 + tilt), cy + hh * 1.02), (cx - hw * (1 - tilt), cy + hh)]
        H = homography(quad, [(0, 0), (pw, 0), (pw, ph), (0, ph)])
        coeffs = (H / H[2, 2]).flatten()[:8]
        warped = p.transform((w, h), Image.PERSPECTIVE, tuple(coeffs), Image.BILINEAR, fillcolor=(0, 0, 0, 0))
        frame = table.copy().convert("RGBA")
        frame.alpha_composite(warped)
        arr = np.asarray(frame.convert("RGB")).astype(np.int16)
        arr = np.clip(arr * 0.85 + 18 + rnd.normal(0, 3, arr.shape), 0, 255).astype("uint8")
        proc.stdin.write(arr.tobytes())
    proc.stdin.close()
    proc.wait()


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


cam = OUT / "camera.y4m"
camera_video(cam)
errors = []
core = Core(exhibit=EX, mode="serve", port=8964, monitors="1280x720")
try:
    with sync_playwright() as p:
        b = browser(p, args=[f"--use-file-for-fake-video-capture={cam}", "--use-fake-device-for-media-stream"])
        ctx = b.new_context(viewport={"width": 1600, "height": 950}, accept_downloads=True, permissions=["camera"])
        page = ctx.new_page()
        watch_console(page, errors)
        downloads = []
        page.on("download", lambda d: downloads.append(d))
        core.api("/api/project/save", {"doc": doc, "dir": str(Path(tempfile.mkdtemp(prefix="oex-ar-rw-")) / "exhibit")})
        page.goto(core.url("/studio.html"))
        page.click(".rail button:has-text('AR'):not([disabled])", timeout=30000)
        page.wait_for_selector(".ar-top", timeout=20000)
        # Ratings of the two pictures.
        wait(lambda: page.locator(".ar-target .ar-stars").count() == 2, 40, page=page)
        stars = [s.inner_text().count("★") - s.locator("span").inner_text().count("★") for s in page.locator(".ar-target .ar-stars").all()]
        print("target ratings:", stars)
        assert all(s >= 3 for s in stars), stars
        # The 3D editor: drag the caption on the picture.
        page.click(".ar-item:has-text('Caption')")
        time.sleep(1.5)
        page.evaluate("1")
        box = page.locator(".ar-centre").bounding_box()
        page.screenshot(path=str(OUT / "01-editor.png"))
        before = next(i for i in doc["arExperiences"][0]["targets"][0]["items"] if i["id"] == "ARI-caption")
        # Where the caption is on screen: its centre through the editor's camera.
        cx, cy = page.evaluate("""() => {
          const s = window.__arEditor; const o = s.view.itemObject(s.target, 'ARI-caption');
          o.updateMatrixWorld(true); const p = o.getWorldPosition(new (o.position.constructor)()).project(s.camera);
          const c = document.querySelector('.ar-centre canvas'); const r = c.getBoundingClientRect();
          return [r.left + (p.x + 1) / 2 * r.width, r.top + (1 - p.y) / 2 * r.height];
        }""")
        page.mouse.move(cx, cy)
        page.mouse.down()
        page.mouse.move(cx + 60, cy - 40, steps=5)
        page.mouse.up()
        page.keyboard.press("Control+s")
        time.sleep(0.8)
        after = next(i for i in core.api("/api/project")["doc"]["arExperiences"][0]["targets"][0]["items"] if i["id"] == "ARI-caption")
        print("caption moved from", (before["x"], before["y"]), "to", (after["x"], after["y"]))
        assert after["x"] > before["x"] + 0.03 and after["y"] > before["y"] + 0.02
        # Features shown on the picture.
        page.click(".ar-top button:has-text('Features')")
        time.sleep(1)
        page.screenshot(path=str(OUT / "02-features.png"))

        # The camera test: the panel in view is found and its content drawn.
        page.click(".ar-top button:has-text('Test with camera')")
        found = wait(lambda: page.evaluate("() => (window.__arTest?.client.found ?? []).map((f) => f.id)"), 40, step=0.5, page=page)
        print("camera test found:", found, page.locator(".ar-tip").inner_text())
        assert found and found[0] in ("ART-monsoon", "ART-wind")
        time.sleep(1.0)
        page.screenshot(path=str(OUT / "03-camera-test.png"))
        page.click(".ar-top button:has-text('Place content')")

        # Export the web site.
        page.click(".ar-top button:has-text('Export web site')")
        wait(lambda: len(downloads) >= 1, 60, page=page)
        zpath = OUT / "ar-site.zip"
        downloads[0].save_as(str(zpath))
        names = zipfile.ZipFile(zpath).namelist()
        print("site:", [n for n in names if not n.startswith("app/")], len([n for n in names if n.startswith("app/")]), "app files")
        assert "index.html" in names and "ar.json" in names and any(n.startswith("media/") and n.endswith(".glb") for n in names)

        # The visitors' page.
        vp = ctx.new_page()
        watch_console(vp, errors)
        vp.set_viewport_size({"width": 480, "height": 800})
        vp.goto(f"{core.base}/ar?ar=AR-panels")
        vp.wait_for_selector("#go:not([disabled])", timeout=60000)
        vp.click("#go")
        seen = set()
        def look():
            ids = vp.evaluate("() => (window.__ar?.client.found ?? []).map((f) => f.id)")
            seen.update(ids)
            return len(seen) == 2
        wait(look, 60, step=0.3, page=vp)
        print("visitors' page found:", sorted(seen))
        # Wait for the monsoon panel again, then tap its button (its link opens).
        vp.evaluate("() => { window.__links = []; window.__ar.view.onLink = (u) => window.__links.push(u); }")
        wait(lambda: vp.evaluate("() => window.__ar.client.found.some((f) => f.id === 'ART-monsoon')"), 30, step=0.2, page=vp)
        time.sleep(0.6)
        vp.screenshot(path=str(OUT / "04-visitor-monsoon.png"))
        # Tap the button where it is (project its centre with the page's camera); the panel moves, so try again if
        # the tap came as it went out of view.
        links = []
        for attempt in range(12):
            wait(lambda: vp.evaluate("() => window.__ar.client.found.some((f) => f.id === 'ART-monsoon')"), 30, step=0.1, page=vp)
            xy = vp.evaluate("""() => {
              const v = window.__ar.view; const a = v.anchors.get('ART-monsoon'); const it = a.items.find((x) => x.item.id === 'ARI-link');
              a.group.updateMatrixWorld(true); const p = it.obj.getWorldPosition(new (it.obj.position.constructor)()).project(v.camera);
              const c = document.getElementById('view'); return [(p.x + 1) / 2 * c.clientWidth, (1 - p.y) / 2 * c.clientHeight];
            }""")
            vp.mouse.click(xy[0], xy[1])
            time.sleep(0.3)
            links = vp.evaluate("() => window.__links")
            if links:
                break
        print("button opened:", links)
        assert links == ["https://en.wikipedia.org/wiki/Monsoon_of_South_Asia"]
        wait(lambda: vp.evaluate("() => window.__ar.client.found.some((f) => f.id === 'ART-wind')"), 30, step=0.2, page=vp)
        time.sleep(1.0)
        vp.screenshot(path=str(OUT / "05-visitor-wind.png"))
        anim = vp.evaluate("() => { const a = window.__ar.view.anchors.get('ART-wind'); const t = a.items.find((x) => x.item.kind === 'model'); return !!t.mixer && !!t.fit; }")
        print("turbine loaded with its animation:", anim)
        assert anim
        vp.close()

        # The kiosk's magic window (AR layer) in the Runner.
        rp = ctx.new_page()
        watch_console(rp, errors)
        rp.set_viewport_size({"width": 1280, "height": 720})
        rp.goto(core.url("/runner.html?w=out-0"))
        def runner_found():
            r = rp.evaluate("""() => { const e = window.__engine; if (!e) return null;
              for (const s of e.screens?.values?.() ?? []) for (const v of s.scene?.views?.values?.() ?? []) if (v.client) return v.client.found.map((f) => f.id);
              return null; }""")
            return r
        got = wait(lambda: runner_found(), 60, step=0.5, page=rp)
        print("magic window found:", got)
        rp.screenshot(path=str(OUT / "06-runner.png"))
        b.close()
finally:
    core.stop()

errors = [e for e in errors if "favicon" not in e and "willReadFrequently" not in e]
print("errors:", errors)
assert not errors, errors
print("ar flow OK")
