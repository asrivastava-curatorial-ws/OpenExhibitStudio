"""The Diorama workspace, part two:

* a City kit from “House with a roof” (a flat roof with parapets); the same layout in Town gets two rows of slopes;
* the parts panel's roofs and railings; a road tile turned with R before it is placed;
* the Print step with magnets (no keys, magnets to buy) and with dog-bone clips;
* a part made from one of the exhibit's models (an STL), placed and listed;
* a kit file saved and opened again as a new diorama with its model.

python3 tests/e2e/diorama_more.py [outdir]
"""
import struct, sys, tempfile, time, zipfile, json
from pathlib import Path
from playwright.sync_api import sync_playwright
sys.path.insert(0, str(Path(__file__).parent))
from harness import Core, browser, watch_console

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/oex-diorama-more")
OUT.mkdir(parents=True, exist_ok=True)
EX = Path(tempfile.mkdtemp(prefix="oex-diorama-more-ex-"))


def cube_stl(size=1.0):
    # A cube as binary STL (12 triangles), 1 unit = 1 m.
    s = size / 2
    v = [(-s, 0, -s), (s, 0, -s), (s, 0, s), (-s, 0, s), (-s, 2 * s, -s), (s, 2 * s, -s), (s, 2 * s, s), (-s, 2 * s, s)]
    faces = [(0, 2, 1), (0, 3, 2), (4, 5, 6), (4, 6, 7), (0, 1, 5), (0, 5, 4), (1, 2, 6), (1, 6, 5), (2, 3, 7), (2, 7, 6), (3, 0, 4), (3, 4, 7)]
    out = bytearray(b"cube".ljust(80, b" ")) + struct.pack("<I", len(faces))
    for a, b, c in faces:
        out += struct.pack("<3f", 0, 0, 0) + struct.pack("<9f", *v[a], *v[b], *v[c]) + b"\0\0"
    return bytes(out)


stl = cube_stl()
doc = {
    "format": "openexhibit", "version": 2, "id": "Xdio2", "title": "Diorama test 2", "languages": ["en"],
    "assets": {"Acube": {"id": "Acube", "name": "Statue block.stl", "path": "assets/statue-block.stl", "kind": "model", "sha256": "x", "size": len(stl)}},
    "screens": [{"id": "D1", "name": "Main", "width": 1280, "height": 720, "start": "S1", "idleSeconds": 0}],
    "scenes": [{"id": "S1", "name": "Show", "width": 1280, "height": 720, "background": "#000000", "transition": {"type": "cut", "duration": 0}, "layers": []}],
    "variables": [], "rules": [], "timelines": [], "devices": [], "audience": {"decks": []},
    "installation": {"template": "Kiosk", "nodes": [{"id": "pc1", "name": "PC"}], "surfaces": [], "viewer": [0, 1.6, 0], "outputs": []},
    "settings": {"idleSeconds": 0, "autoplay": "", "hideCursor": False}, "plugins": [], "extensions": {},
}


def wait(fn, seconds=15, step=0.25, page=None):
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


errors = []
core = Core(mode="serve", port=9024, monitors="1280x720")
try:
    core.api("/api/project/new", {"doc": doc, "dir": str(EX / "exhibit")})
    (EX / "exhibit" / "assets").mkdir(parents=True, exist_ok=True)
    (EX / "exhibit" / "assets" / "statue-block.stl").write_bytes(stl)
    with sync_playwright() as p:
        b = browser(p)
        ctx = b.new_context(viewport={"width": 1600, "height": 1000}, accept_downloads=True)
        page = ctx.new_page()
        watch_console(page, errors)
        failed = []
        page.on("response", lambda r: failed.append(f"{r.status} {r.request.method} {r.url}") if r.status >= 400 else None)
        page.goto(core.url("/studio.html"))
        page.click(".rail button:has-text('Diorama'):not([disabled])", timeout=30000)

        def cur():
            return page.evaluate("() => window.__dioApi.current()")

        def click_at(point, alt=False):
            x, y = page.evaluate("(p) => window.__dio.screen(p[0], p[1], p[2])", point)
            page.mouse.move(x, y)
            page.mouse.down()
            page.mouse.up()
            time.sleep(0.25)

        def cell(x, z):
            return page.evaluate(f"() => window.__dio.cell({x}, {z})")

        # ------------------------------------------------------------ a house in City, then in Town
        page.click("button:has-text('New modular kit')")
        page.wait_for_selector(".modal:has-text('New modular kit')")
        page.locator(".modal input[type=text]").first.fill("Corner house")
        page.click(".modal .card:has(b:text-is('City'))")
        page.click(".modal .card:has-text('House with a roof')")
        page.click(".modal button.primary:has-text('Create')")
        page.wait_for_selector(".dio-view canvas")
        time.sleep(1)
        d = cur()
        up = [q for q in d["pieces"] if q["y"] == 1]
        assert d["grid"] == [3, 2, 2] and sum(q["part"] == "roof.flat" for q in up) == 6 and sum(q["part"] == "kit.parapet" for q in up) == 10, [q["part"] for q in up]
        page.screenshot(path=str(OUT / "01-city-house.png"))
        page.click(".dio-step-tabs button:has-text('Layout')")
        page.locator("label.field:has-text('Colours') select").select_option("town")
        page.click(".dio-tpls button:has-text('House with a roof')")
        page.click(".modal button:has-text('Replace')")
        time.sleep(0.6)
        up = [q for q in cur()["pieces"] if q["y"] == 1]
        assert all(q["part"] == "roof.slope-tiles" for q in up) and sorted({q["rotation"] for q in up}) == [0, 180], up
        time.sleep(0.6)
        page.screenshot(path=str(OUT / "02-town-house.png"))
        print("house: flat roof + parapets in City, slopes in Town")

        # ------------------------------------------------------------ roofs in the parts panel, a turned road tile
        page.click(".dio-step-tabs button:has-text('Parts')")
        page.click(".dio-tools button:has-text('Floor')")
        page.locator("label.field:has-text('Collection') select").select_option("town")
        assert page.locator(".dio-label:has-text('Roofs and stairwells')").count() == 1
        assert page.locator(".dio-part:has-text('Gable roof, clay tiles')").count() == 1
        page.click(".dio-tools button:has-text('Wall')")
        assert page.locator(".dio-part:has-text('Railing')").count() == 1
        page.click(".dio-tools button:has-text('Floor')")
        page.locator("label.field:has-text('Collection') select").select_option("city")
        page.click(".dio-part:has-text('Road')")
        page.mouse.move(800, 500)
        page.keyboard.press("r")
        click_at(cell(0, 0))
        road = wait(lambda: [q for q in cur()["pieces"] if q["part"] == "city.floor-road"], 5)
        assert road[0]["rotation"] == 90, road
        print("road tile placed turned:", road[0]["rotation"])

        # ------------------------------------------------------------ a part from a model
        page.click("button:has-text('Make a part from a model')")
        page.wait_for_selector(".modal:has-text('Make a part from a model')")
        page.locator(".modal input[type=text]").fill("Plinth")
        page.click(".modal button.primary:has-text('Make the part')")
        wait(lambda: cur().get("custom"), 5)
        page.wait_for_selector(".dio-label:has-text('Your parts')")
        click_at(cell(2, 1))
        placed = wait(lambda: [q for q in cur()["pieces"] if q["part"].startswith("custom:")], 5)
        cp = cur()["custom"][0]
        assert cp["kind"] == "floor" and cp["asset"] == "Acube" and placed[0]["x"] == 2, (cp, placed)
        time.sleep(1.5)
        page.screenshot(path=str(OUT / "03-custom-part.png"))

        # ------------------------------------------------------------ print with magnets and with clips
        page.click(".dio-step-tabs button:has-text('Print')")
        page.wait_for_selector(".dio-bill tr")
        joints = page.locator("label.field:has-text('Tiles join with') select")
        joints.select_option("magnets")
        time.sleep(0.6)
        bill = page.locator(".dio-bill").inner_text()
        assert "Key" not in bill and "Plinth" in bill, bill
        tobuy = page.locator("div.small:has(> div:has-text('To buy:'))").first.inner_text()
        assert "Round magnets 6 × 2 mm" in tobuy, tobuy
        page.screenshot(path=str(OUT / "04-magnets.png"))
        joints.select_option("clips")
        time.sleep(0.6)
        assert "Clip" in page.locator(".dio-bill").inner_text()
        print("print: magnets to buy, clips listed")

        # ------------------------------------------------------------ kit file out and in again
        n0 = len(page.evaluate("() => window.__dioApi.current().pieces"))
        with page.expect_download(timeout=60000) as dl:
            page.click(".dio-top button:has-text('Kit file')")
        kpath = OUT / "corner-house.oexkit"
        dl.value.save_as(str(kpath))
        z = zipfile.ZipFile(kpath)
        meta = json.loads(z.read("diorama.json"))
        assert meta["format"] == "openexhibit-diorama" and [m["id"] for m in meta["models"]] == ["Acube"] and z.read(meta["models"][0]["file"]) == stl, meta["models"]
        page.click(".dio-top button:has-text('All…')")
        page.set_input_files("label:has-text('Open a kit file') input[type=file]", str(kpath))
        wait(lambda: page.evaluate("() => (window.__dioApi.current() || {}).name") == "Corner house 2", 20, page=page)
        d2 = cur()
        assert len(d2["pieces"]) == n0 and d2["custom"][0]["asset"] != "Acube" and d2["joints"] == "clips", (len(d2["pieces"]), n0, d2.get("custom"))
        page.screenshot(path=str(OUT / "05-opened.png"))
        print("kit file: saved and opened as", d2["name"], "with", len(d2["pieces"]), "pieces")
        b.close()
finally:
    core.stop()

print("failed requests:", failed)
print("errors:", errors)
if errors or failed:
    sys.exit(1)
print("DIORAMA MORE OK")
