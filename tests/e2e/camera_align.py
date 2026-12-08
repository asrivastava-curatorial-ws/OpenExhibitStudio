"""Camera alignment in the real pages with a simulated camera.

1. A Runner window shows the marker pattern; its screenshot is "photographed" through a known
   perspective into a Y4M file that Chrome plays as its camera.
2. The Runner's Setup → Camera alignment wizard: click the screen corners on the camera picture,
   measure every output, apply.
3. The site profile must hold the measured warp; the content must land where the camera saw it.

python3 tests/e2e/camera_align.py [outdir]
"""
import sys, time, json
from pathlib import Path
import numpy as np
from PIL import Image
from playwright.sync_api import sync_playwright
sys.path.insert(0, str(Path(__file__).parent))
from harness import Core, browser, watch_console

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/oex-align")
OUT.mkdir(parents=True, exist_ok=True)
EX = Path("/tmp/oex-align-ex")
(EX / "assets").mkdir(parents=True, exist_ok=True)

def output(id, index):
    return {"id": id, "name": id, "node": "pc1", "kind": "projector", "display": {"monitor": "", "index": index, "region": []}, "resolution": [1280, 720], "rotation": 0, "flipX": False, "flipY": False,
            "source": {"type": "screen", "screen": "D1", "view": [0, 0, 1, 1]}, "warp": {"corners": [[0, 0], [1, 0], [1, 1], [0, 1]], "grid": {"cols": 2, "rows": 2, "offsets": [[0, 0]] * 4}},
            "blend": {"mode": "auto", "group": "", "stack": "", "edges": [0, 0, 0, 0], "feather": 1, "curve": 2, "gamma": 2.2}, "masks": [], "color": {"brightness": 0, "contrast": 1, "saturation": 1, "gamma": 1, "gain": [1, 1, 1], "blackLift": 0}, "touch": False, "audio": True}

doc = {
    "format": "openexhibit", "version": 2, "id": "Xalign", "title": "Alignment", "languages": ["en"], "assets": {},
    "screens": [{"id": "D1", "name": "Wall", "width": 1920, "height": 1080, "start": "S1", "idleSeconds": 0}],
    "scenes": [{"id": "S1", "name": "Wall", "width": 1920, "height": 1080, "background": "#203040", "transition": {"type": "cut", "duration": 0}, "layers": []}],
    "variables": [], "rules": [], "timelines": [], "devices": [], "audience": {"decks": []},
    "installation": {"template": "Custom", "nodes": [{"id": "pc1", "name": "PC"}], "surfaces": [], "viewer": [0, 1.6, 0], "outputs": [output("O1", 0), output("O2", 1)]},
    "booth": {"enabled": False, "screen": "D1", "photo": True, "video": True, "countdown": 3, "videoSeconds": 6, "keepMinutes": 30, "backgrounds": [], "idleCycle": 0, "title": "Booth"},
    "settings": {"idleSeconds": 0, "autoplay": "", "hideCursor": False}, "plugins": [], "extensions": {},
}
(EX / "exhibit.json").write_text(json.dumps(doc))

def homography(src, dst):
    A = []
    for (x, y), (u, v) in zip(src, dst):
        A.append([x, y, 1, 0, 0, 0, -u * x, -u * y, -u])
        A.append([0, 0, 0, x, y, 1, -v * x, -v * y, -v])
    _, _, vt = np.linalg.svd(np.array(A, float))
    h = vt[-1].reshape(3, 3)
    return h / h[2, 2]

def write_y4m(path, rgb):
    h, w, _ = rgb.shape
    r, g, b = [rgb[..., i].astype(np.float32) for i in range(3)]
    y = (0.257 * r + 0.504 * g + 0.098 * b + 16).clip(0, 255).astype(np.uint8)
    u = (-0.148 * r - 0.291 * g + 0.439 * b + 128)
    v = (0.439 * r - 0.368 * g - 0.071 * b + 128)
    u = u.reshape(h // 2, 2, w // 2, 2).mean((1, 3)).clip(0, 255).astype(np.uint8)
    v = v.reshape(h // 2, 2, w // 2, 2).mean((1, 3)).clip(0, 255).astype(np.uint8)
    with open(path, "wb") as f:
        f.write(f"YUV4MPEG2 W{w} H{h} F30:1 Ip A1:1 C420jpeg\n".encode())
        for _ in range(3):
            f.write(b"FRAME\n")
            f.write(y.tobytes()); f.write(u.tobytes()); f.write(v.tobytes())

ok = True
def check(cond, msg):
    global ok
    print(("PASS " if cond else "FAIL ") + msg)
    ok = ok and cond

errors = []
core = Core(exhibit=EX, mode="serve", port=8831, monitors="1280x720,1280x720")
CAM = (1280, 720)
# Where the projector raster lands in the camera picture (TL, TR, BR, BL), and the screen's corners.
LAND = [(240, 130), (1020, 160), (1000, 600), (260, 570)]
SCREEN = [(300, 170), (980, 195), (965, 565), (315, 540)]
try:
    with sync_playwright() as p:
        b = browser(p)
        page = b.new_page(viewport={"width": 1280, "height": 720})
        watch_console(page, errors)
        page.goto(core.url("/runner.html?w=out-0"))
        time.sleep(2.0)
        core.api("/api/windows/command", {"cmd": "pattern", "scope": "raster", "pattern": "markers", "target": "O1"})
        time.sleep(1.0)
        page.screenshot(path=str(OUT / "markers-raster.png"))
        core.api("/api/windows/command", {"cmd": "pattern", "scope": "raster", "pattern": None, "target": "*"})
        b.close()
    # Photograph the raster: perspective onto the camera frame, in a dim room.
    raster = Image.open(OUT / "markers-raster.png").convert("RGB")
    H = homography([(0, 0), (1280, 0), (1280, 720), (0, 720)], LAND)
    Hi = np.linalg.inv(H)
    coeffs = (Hi / Hi[2, 2]).flatten()[:8]
    cam = raster.transform(CAM, Image.PERSPECTIVE, tuple(coeffs), resample=Image.BILINEAR, fillcolor=(14, 14, 16))
    arr = np.array(cam).astype(np.float32) * 0.85 + 8
    cam = Image.fromarray(arr.clip(0, 255).astype(np.uint8))
    cam.save(OUT / "camera.png")
    write_y4m(OUT / "camera.y4m", np.array(cam))

    with sync_playwright() as p:
        b = browser(p, args=["--use-fake-device-for-media-stream", f"--use-file-for-fake-video-capture={OUT / 'camera.y4m'}"])
        page = b.new_page(viewport={"width": 1280, "height": 720})
        watch_console(page, errors)
        page.goto(core.url("/runner.html?w=out-0&setup=1"))
        page.wait_for_selector("text=Camera alignment…")
        page.click("text=Camera alignment…")
        page.wait_for_selector(".modal .video video")
        time.sleep(1.5)
        svg = page.locator(".modal svg").first
        box = svg.bounding_box()
        for (x, y) in SCREEN:
            page.mouse.click(box["x"] + x / CAM[0] * box["width"], box["y"] + y / CAM[1] * box["height"])
        page.screenshot(path=str(OUT / "wizard-corners.png"))
        page.click(".modal button.primary:has-text('Measure')")
        page.wait_for_selector("text=Apply", timeout=30000)
        page.screenshot(path=str(OUT / "wizard-results.png"))
        page.click(".modal button.primary:has-text('Apply')")
        time.sleep(1.0)
        site = core.api("/api/site")["profile"].get("outputs", {})
        o1 = site.get("O1")
        check(bool(o1 and o1.get("warp")), "measured warp saved for this site")
        if o1:
            corners = o1["warp"]["corners"]
            view = o1["source"]["view"]
            # Expected: screen corners seen in camera → raster coordinates (the projector overfills the screen).
            Hc = np.linalg.inv(H)
            expect = []
            for (x, y) in SCREEN:
                q = Hc @ np.array([x, y, 1.0]); expect.append((q[0] / q[2] / 1280, q[1] / q[2] / 720))
            err = max(abs(c[0] - e[0]) + abs(c[1] - e[1]) for c, e in zip(corners, expect))
            print("view", [round(v, 3) for v in view], "corners", [[round(a, 3) for a in c] for c in corners])
            print("expected", [[round(a, 3) for a in e] for e in expect])
            check(err < 0.02 and abs(view[0]) < 0.01 and abs(view[2] - 1) < 0.01, f"warp matches the simulated camera (max error {err:.4f})")
        time.sleep(0.5)
        page.screenshot(path=str(OUT / "after-apply.png"))
        b.close()
finally:
    core.stop()
bad = [e for e in errors if "favicon" not in e and "GPU stall" not in e]
print(f"{len(bad)} console problems")
for e in bad[:20]:
    print("  ", e[:300])
print("ALL PASS" if ok else "SOME FAILED")
