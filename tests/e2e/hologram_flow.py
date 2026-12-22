"""Holograms in the studio and in exhibits:

* the Hologram workspace: a pyramid of a picture with four coloured quarters; each face shows it with its top
  pointing out and mirrored across (so the glass shows it the right way): pixels checked on three faces;
* Pepper's ghost turned upside down; an LED fan (round, black outside); a 3D model (glTF cube) on a turntable;
* exports: a picture, a WebM video, one video per fan of a fan wall (zip);
* Runner: a Hologram layer filling the scene shows the pyramid.

python3 tests/e2e/hologram_flow.py [outdir]
"""
import sys, time, json, tempfile, hashlib, struct, zlib, io, base64, zipfile
from pathlib import Path
from playwright.sync_api import sync_playwright
sys.path.insert(0, str(Path(__file__).parent))
from harness import Core, browser, watch_console

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/oex-hologram")
OUT.mkdir(parents=True, exist_ok=True)
EX = Path(tempfile.mkdtemp(prefix="oex-holo-ex-"))
(EX / "assets").mkdir()

RED, GREEN, BLUE, YELLOW = (255, 0, 0), (0, 255, 0), (0, 0, 255), (255, 255, 0)


def png_quarters(n=64):
    rows = []
    for y in range(n):
        row = b"\x00"
        for x in range(n):
            c = (RED if x < n // 2 else GREEN) if y < n // 2 else (BLUE if x < n // 2 else YELLOW)
            row += bytes(c)
        rows.append(row)
    chunk = lambda t, d: struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xffffffff)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", n, n, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(b"".join(rows))) + chunk(b"IEND", b"")


def cube_gltf():
    faces = [((1, 0, 0), (0, 1, 0), (0, 0, 1)), ((-1, 0, 0), (0, 1, 0), (0, 0, -1)), ((0, 1, 0), (0, 0, 1), (1, 0, 0)),
             ((0, -1, 0), (0, 0, -1), (1, 0, 0)), ((0, 0, 1), (0, 1, 0), (-1, 0, 0)), ((0, 0, -1), (0, 1, 0), (1, 0, 0))]
    pos, nor, idx = [], [], []
    for n, u, v in faces:
        base = len(pos)
        for su, sv in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
            pos.append(tuple(0.5 * (n[i] + su * u[i] + sv * v[i]) for i in range(3)))
            nor.append(n)
        idx += [base, base + 1, base + 2, base, base + 2, base + 3]
    pb = b"".join(struct.pack("<3f", *p) for p in pos)
    nb = b"".join(struct.pack("<3f", *p) for p in nor)
    ib = b"".join(struct.pack("<H", i) for i in idx)
    buf = pb + nb + ib
    return json.dumps({
        "asset": {"version": "2.0"}, "scene": 0, "scenes": [{"nodes": [0]}], "nodes": [{"mesh": 0, "name": "Cube"}],
        "meshes": [{"primitives": [{"attributes": {"POSITION": 0, "NORMAL": 1}, "indices": 2, "material": 0}]}],
        "materials": [{"pbrMetallicRoughness": {"baseColorFactor": [0.9, 0.6, 0.2, 1], "metallicFactor": 0, "roughnessFactor": 0.6}}],
        "buffers": [{"byteLength": len(buf), "uri": "data:application/octet-stream;base64," + base64.b64encode(buf).decode()}],
        "bufferViews": [{"buffer": 0, "byteOffset": 0, "byteLength": len(pb)}, {"buffer": 0, "byteOffset": len(pb), "byteLength": len(nb)}, {"buffer": 0, "byteOffset": len(pb) + len(nb), "byteLength": len(ib)}],
        "accessors": [{"bufferView": 0, "componentType": 5126, "count": len(pos), "type": "VEC3", "min": [-0.5] * 3, "max": [0.5] * 3},
                      {"bufferView": 1, "componentType": 5126, "count": len(nor), "type": "VEC3"},
                      {"bufferView": 2, "componentType": 5123, "count": len(idx), "type": "SCALAR"}],
    }).encode()


quad = png_quarters()
cube = cube_gltf()
(EX / "assets/quad.png").write_bytes(quad)
(EX / "assets/cube.gltf").write_bytes(cube)
asset = lambda id_, name, kind, data, **kw: {"id": id_, "name": name, "path": f"assets/{name}", "kind": kind, "sha256": hashlib.sha256(data).hexdigest(), "size": len(data), **kw}

doc = {
    "format": "openexhibit", "version": 2, "id": "Xhg", "title": "Hologram test", "languages": ["en"],
    "assets": {"A1": asset("A1", "quad.png", "image", quad, width=64, height=64), "A2": asset("A2", "cube.gltf", "model", cube)},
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


def near(c, want, tol=70):
    return all(abs(c[i] - want[i]) <= tol for i in range(3))


errors = []
core = Core(exhibit=EX, mode="serve", port=8922, monitors="1920x1080")
try:
    with sync_playwright() as p:
        b = browser(p)
        ctx = b.new_context(viewport={"width": 1700, "height": 1000}, accept_downloads=True)
        page = ctx.new_page()
        watch_console(page, errors)
        downloads = []
        page.on("download", lambda d: downloads.append(d))
        core.api("/api/project/save", {"doc": doc, "dir": str(Path(tempfile.mkdtemp(prefix="oex-holo-rw-")) / "exhibit")})
        page.goto(core.url("/studio.html"))
        page.click(".rail button:has-text('Hologram'):not([disabled])", timeout=30000)
        page.click(".hg-cards .card:has-text('Pyramid')")
        page.wait_for_selector(".hg-view canvas")
        page.click(".hg-top label:has-text('Guides') input")  # guides off for pixel checks

        def field_select(label, value):
            page.locator(f".hg-side label.field:has(> span:text-is('{label}')) select").select_option(value)
            time.sleep(0.4)

        def out_px(x, y, W=1920, H=1080):
            """A pixel of the output (output pixels, y down), read from the preview canvas."""
            return page.evaluate("""([x, y, W, H]) => {
                const c = document.querySelector('.hg-view canvas'); const g = c.getContext('2d');
                return Array.from(g.getImageData(Math.round(x * c.width / W), Math.round(y * c.height / H), 1, 1).data);
            }""", [x, y, W, H])

        field_select("Shows", "image")
        field_select("Picture", "A1")
        time.sleep(1.0)
        checks = {
            # bottom face: the picture's top at the outer (bottom) edge, left on the left (flipped upside down)
            "bottom outer left": ((841, 985), RED), "bottom outer right": ((1079, 985), GREEN),
            "bottom inner left": ((841, 700), BLUE), "bottom inner right": ((1079, 700), YELLOW),
            # top face: top at the top edge, mirrored left–right
            "top outer left": ((841, 95), GREEN), "top outer right": ((1079, 95), RED),
            "top inner left": ((841, 380), YELLOW), "top inner right": ((1079, 380), BLUE),
            # right face: top outward (to the right); the picture's right side goes up the screen
            "right outer upper": ((1405, 421), GREEN), "right outer lower": ((1405, 659), RED),
            "middle": ((960, 540), (0, 0, 0)),
        }
        got = {k: out_px(*xy) for k, (xy, _c) in checks.items()}
        print("pyramid pixels:", got)
        for k, (_xy, c) in checks.items():
            assert near(got[k], c), (k, got[k], c)
        page.screenshot(path=str(OUT / "01-pyramid.png"))

        # ------------------------------------------------------------ Pepper's ghost, upside down
        field_select("Kind", "pepper")
        page.locator(".hg-side label:has-text('Flip upside down') input").check()
        time.sleep(0.6)
        tl = out_px(700, 300)
        assert near(tl, BLUE), tl
        page.locator(".hg-side label:has-text('Flip upside down') input").uncheck()
        time.sleep(0.6)
        assert near(out_px(700, 300), RED), out_px(700, 300)
        print("pepper: flip works")

        # ------------------------------------------------------------ LED fan: round, black outside
        field_select("Kind", "fan")
        time.sleep(0.6)
        corner, centre = out_px(30, 30, 1024, 1024), out_px(400, 400, 1024, 1024)
        assert sum(corner[:3]) < 30 and sum(centre[:3]) > 200, (corner, centre)
        page.screenshot(path=str(OUT / "02-fan.png"))

        # ------------------------------------------------------------ a 3D model on a turntable
        field_select("Kind", "gauze")
        field_select("Shows", "model")
        field_select("Model", "A2")
        wait(lambda: sum(out_px(960, 540)[:3]) > 120, 20)
        a = out_px(960, 540)
        time.sleep(0.8)
        print("model centre pixel:", a)
        page.screenshot(path=str(OUT / "03-model.png"))

        # ------------------------------------------------------------ exports
        def export(what, n=1, seconds=None):
            page.click(".hg-top button:text-is('Export…')")
            page.locator(".modal label.field:has(> span:text-is('What')) select").select_option(what)
            if seconds is not None:
                inp = page.locator(".modal label.field:has(> span:text-is('Length (s)')) input")
                inp.fill(str(seconds))
                inp.press("Tab")
            before = len(downloads)
            page.click(".modal .actions button.primary")
            wait(lambda: page.evaluate("1") and len(downloads) >= before + n, 120)
            time.sleep(0.3)
            return downloads[before:before + n]

        d = export("png")[0]
        d.save_as(str(OUT / "still.png"))
        assert (OUT / "still.png").read_bytes()[:4] == b"\x89PNG"
        d = export("webm", seconds=1)[0]
        d.save_as(str(OUT / "turn.webm"))
        assert (OUT / "turn.webm").read_bytes()[:4] == bytes([0x1A, 0x45, 0xDF, 0xA3])
        field_select("Kind", "fanwall")
        # A smaller wall keeps the test quick on a computer without a graphics card.
        for label, v in (("Width (px)", "1536"), ("Height (px)", "1024")):
            inp = page.locator(f".hg-side label.field:has(> span:text-is('{label}')) input")
            inp.fill(v)
            inp.press("Tab")
        time.sleep(0.5)
        d = export("fans", seconds=0.5)[0]
        d.save_as(str(OUT / "fans.zip"))
        names = zipfile.ZipFile(OUT / "fans.zip").namelist()
        assert len(names) == 6 and all(n.endswith(".webm") for n in names), names
        print("exports: picture, video, fans", names)

        # ------------------------------------------------------------ Runner: the pyramid of the picture
        field_select("Kind", "pyramid")
        field_select("Shows", "image")
        field_select("Picture", "A1")
        page.click(".rail button:has-text('Screens')")
        time.sleep(0.8)
        page.click(".rail button:has-text('Hologram')")
        page.click(".hg-top button:text-is('Add to scene')")
        time.sleep(0.3)
        page.keyboard.press("Control+s")
        time.sleep(1.0)
        runner = ctx.new_page()
        watch_console(runner, errors)
        runner.set_viewport_size({"width": 1920, "height": 1080})
        runner.goto(core.url("/runner.html?w=out-0"))
        time.sleep(4)
        from PIL import Image
        im = Image.open(io.BytesIO(runner.screenshot())).convert("RGB")
        rp = {"bottom outer left": im.getpixel((841, 985)), "top outer left": im.getpixel((841, 95))}
        print("runner pixels:", rp)
        assert near(rp["bottom outer left"], RED) and near(rp["top outer left"], GREEN), rp
        runner.screenshot(path=str(OUT / "04-runner.png"))
        runner.close()
        b.close()
finally:
    core.stop()

errors = [e for e in errors if "willReadFrequently" not in e and "favicon" not in e]
print("errors:", errors)
assert not errors, errors
print("hologram flow OK")
