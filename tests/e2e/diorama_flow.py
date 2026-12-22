"""The Diorama workspace in Studio:

* a modular kit from the open-front stage layout: a tile swapped and removed (Alt), a wall put on
  an edge and turned round, a prop placed, the grid widened, a two-storey layout applied;
* the Print step's parts list and plates; the print pack ZIP (an STL per part, a 3MF per bed,
  the guide) checked as files;
* saved into the exhibit as a 3D model, added to the scene as a 3D model layer, and added to the
  installation as a projection surface;
* a scene diorama: the ground sculpted and painted, props placed and scattered, one selected and
  moved with its fields, water, and its print pack (ground tiles, props).

python3 tests/e2e/diorama_flow.py [outdir]
"""
import io, json, struct, sys, tempfile, time, zipfile
from pathlib import Path
from playwright.sync_api import sync_playwright
sys.path.insert(0, str(Path(__file__).parent))
from harness import Core, browser, watch_console

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/oex-diorama")
OUT.mkdir(parents=True, exist_ok=True)
EX = Path(tempfile.mkdtemp(prefix="oex-diorama-ex-"))

doc = {
    "format": "openexhibit", "version": 2, "id": "Xdio", "title": "Diorama test", "languages": ["en"], "assets": {},
    "screens": [{"id": "D1", "name": "Main", "width": 1280, "height": 720, "start": "S1", "idleSeconds": 0}],
    "scenes": [{"id": "S1", "name": "Show", "width": 1280, "height": 720, "background": "#000000", "transition": {"type": "cut", "duration": 0}, "layers": []}],
    "variables": [], "rules": [], "timelines": [], "devices": [], "audience": {"decks": []},
    "installation": {"template": "Kiosk", "nodes": [{"id": "pc1", "name": "PC"}], "surfaces": [], "viewer": [0, 1.6, 0], "outputs": []},
    "settings": {"idleSeconds": 0, "autoplay": "", "hideCursor": False}, "plugins": [], "extensions": {},
}


def wait(fn, seconds=15, step=0.25):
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
core = Core(mode="serve", port=8903, monitors="1280x720")
try:
    core.api("/api/project/new", {"doc": doc, "dir": str(EX / "exhibit")})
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
            if alt:
                page.keyboard.down("Alt")
            page.mouse.move(x, y)
            page.mouse.down()
            page.mouse.up()
            if alt:
                page.keyboard.up("Alt")
            time.sleep(0.25)

        def cell(x, z):
            return page.evaluate(f"() => window.__dio.cell({x}, {z})")

        def edge(e, x, z):
            return page.evaluate(f"() => window.__dio.edge('{e}', {x}, {z})")

        def pieces(kind=None):
            d = cur()
            return [q for q in d["pieces"] if kind is None or f".{kind}-" in q["part"] or q["part"].startswith(kind)]

        # ------------------------------------------------------------ a kit from a layout
        page.click("button:has-text('New modular kit')")
        page.wait_for_selector(".modal:has-text('New modular kit')")
        page.locator(".modal input[type=text]").first.fill("Market street")
        page.click(".modal .card:has-text('Open-front stage')")
        page.click(".modal button.primary:has-text('Create')")
        page.wait_for_selector(".dio-view canvas")
        time.sleep(1)
        d = cur()
        assert d["kind"] == "kit" and d["grid"] == [4, 3, 1] and d["name"] == "Market street", (d["kind"], d["grid"], d["name"])
        floors0 = len(pieces("floor"))
        walls0 = len(pieces("wall"))
        assert floors0 == 12 and walls0 == 10, (floors0, walls0)
        page.screenshot(path=str(OUT / "01-kit.png"))

        # Parts: swap a tile for flagstones, then remove one with Alt.
        page.click(".dio-step-tabs button:has-text('Parts')")
        page.click(".dio-tools button:has-text('Floor')")
        page.click(".dio-part:has-text('Flagstones')")
        click_at(cell(1, 1))
        assert any(q["part"] == "town.floor-flags" and q["x"] == 1 and q["z"] == 1 for q in pieces()), pieces("floor")
        click_at(cell(2, 2), alt=True)
        assert len(pieces("floor")) == floors0 - 1 and not any(q["x"] == 2 and q["z"] == 2 for q in pieces("floor"))
        click_at(cell(2, 2))
        assert len(pieces("floor")) == floors0

        # A wall on the open front edge faces outwards; clicking it again turns it round.
        page.click(".dio-tools button:has-text('Wall')")
        page.click(".dio-part:has-text('Brick wall, window')")
        click_at(edge("h", 1, 3))
        w = [q for q in pieces("wall") if q["x"] == 1 and q["z"] == 3]
        assert len(w) == 1 and w[0]["rotation"] == 0 and w[0]["part"] == "town.wall-brick-window", w
        click_at(edge("h", 1, 3))
        w = [q for q in pieces("wall") if q["x"] == 1 and q["z"] == 3]
        assert len(w) == 1 and w[0]["rotation"] == 180, w

        # A prop on a free cell.
        page.click(".dio-tools button:has-text('Prop')")
        page.click(".dio-part:has-text('Hand cart')")
        click_at(cell(2, 1))
        assert any(q["part"] == "prop.cart" and q["x"] == 2 and q["z"] == 1 for q in pieces()), pieces("prop")
        page.screenshot(path=str(OUT / "02-edited.png"))

        # Undo goes back one stroke.
        n = len(cur()["pieces"])
        page.keyboard.press("Control+z")
        time.sleep(0.4)
        assert len(cur()["pieces"]) == n - 1
        page.keyboard.press("Control+y")
        time.sleep(0.4)
        assert len(cur()["pieces"]) == n

        # Layout: a wider grid, then the two-storey layout.
        page.click(".dio-step-tabs button:has-text('Layout')")
        page.locator(".dio-stepper:has-text('Width') button:has-text('＋')").click()
        time.sleep(0.3)
        assert cur()["grid"] == [5, 3, 1], cur()["grid"]
        page.click(".dio-tpls button:has-text('Two storeys')")
        page.click(".modal button:has-text('Replace')")
        time.sleep(0.5)
        d = cur()
        assert d["grid"] == [3, 2, 2] and any(q["y"] == 1 for q in d["pieces"]), d["grid"]

        # ------------------------------------------------------------ print
        page.click(".dio-step-tabs button:has-text('Print')")
        page.wait_for_selector(".dio-bill tr")
        rows = page.locator(".dio-bill tr").count()
        plates = page.locator(".dio-plate").count()
        assert rows >= 8 and plates >= 1, (rows, plates)
        page.screenshot(path=str(OUT / "03-print.png"))
        with page.expect_download(timeout=60000) as dl:
            page.click("button:has-text('Print pack (ZIP)')")
        zpath = OUT / "kit-pack.zip"
        dl.value.save_as(str(zpath))
        z = zipfile.ZipFile(zpath)
        names = z.namelist()
        stls = [n for n in names if n.startswith("parts/") and n.endswith(".stl")]
        mfs = [n for n in names if n.startswith("plates/") and n.endswith(".3mf")]
        assert len(stls) == rows and len(mfs) == plates and "guide.html" in names and "parts.csv" in names, (len(stls), rows, len(mfs), plates)
        for n in stls:
            data = z.read(n)
            tri = struct.unpack("<I", data[80:84])[0]
            assert tri > 0 and len(data) == 84 + 50 * tri, n
        plate = zipfile.ZipFile(io.BytesIO(z.read(mfs[0])))
        xml = plate.read("3D/3dmodel.model").decode()
        assert 'unit="millimeter"' in xml and xml.count("<object ") >= 2, xml[:300]
        guide = z.read("guide.html").decode()
        assert "Parts list" in guide and "Step 1" in guide and guide.count("data:image/png") >= 5, len(guide)
        (OUT / "guide.html").write_text(guide)
        print("print pack:", len(stls), "parts,", len(mfs), "plates, guide", len(guide) // 1024, "KB")

        # ------------------------------------------------------------ into the exhibit
        page.click(".dio-top button:has-text('Add to scene')")
        wait(lambda: any(l["type"] == "model" for l in core.api("/api/project")["doc"]["scenes"][0]["layers"]), 30)
        ex = core.api("/api/project")["doc"]
        layer = [l for l in ex["scenes"][0]["layers"] if l["type"] == "model"][0]
        asset = ex["assets"][layer["props"]["asset"]]
        data = (EX / "exhibit" / asset["path"]).read_bytes()
        assert data[:4] == b"glTF" and len(data) > 10000, (asset, len(data))
        print("saved model:", asset["path"], len(data) // 1024, "KB; layer", layer["name"])

        page.click(".dio-top button:has-text('Project onto it')")
        wait(lambda: core.api("/api/project")["doc"]["installation"]["surfaces"], 30)
        surf = core.api("/api/project")["doc"]["installation"]["surfaces"][0]
        assert surf["shape"] == "mesh" and surf["mesh"] in core.api("/api/project")["doc"]["assets"], surf
        page.wait_for_selector(".rail button.active:has-text('Install')", timeout=15000)
        time.sleep(1.5)
        page.screenshot(path=str(OUT / "04-projection.png"))
        print("projection surface:", surf["name"])

        # ------------------------------------------------------------ a scene diorama
        page.click(".rail button:has-text('Diorama')")
        page.click(".dio-top button:has-text('All…')")
        page.click("button:has-text('New scene diorama')")
        page.click(".modal button:has-text('Box 600 × 400')")
        page.click(".modal button.primary:has-text('Create')")
        page.wait_for_selector(".dio-view canvas")
        time.sleep(1)
        d = cur()
        assert d["kind"] == "scene" and d["case"] == [600, 400, 400], d["case"]
        h0 = max(d["terrain"]["heights"])

        def drag(points, alt=False, shift=False):
            sc = [page.evaluate("(p) => window.__dio.screen(p[0], p[1], p[2])", pt) for pt in points]
            if shift:
                page.keyboard.down("Shift")
            page.mouse.move(*sc[0])
            page.mouse.down()
            for a, b2 in zip(sc, sc[1:]):
                for i in range(1, 9):
                    page.mouse.move(a[0] + (b2[0] - a[0]) * i / 8, a[1] + (b2[1] - a[1]) * i / 8)
            page.mouse.up()
            if shift:
                page.keyboard.up("Shift")
            time.sleep(0.4)

        page.click(".dio-step-tabs button:has-text('Ground')")
        page.click(".dio-seg button:has-text('Sculpt')")
        for _ in range(3):
            drag([[-150, 20, 0], [150, 20, 0]])
        h1 = max(cur()["terrain"]["heights"])
        assert h1 > h0 + 2, (h0, h1)
        page.click(".dio-seg button:has-text('Paint')")
        page.click(".dio-paints button[title='Sand']")
        drag([[-100, 20, 100], [100, 20, 100]])
        assert "#d8c48c" in cur()["terrain"]["paint"]
        page.click("label:has-text('Water surface')")
        time.sleep(0.3)
        assert cur()["water"], cur().get("water")

        page.click(".dio-step-tabs button:has-text('Props')")
        page.click(".dio-seg button:has-text('Place')")
        page.click(".dio-part:has-text('Conifer')")
        click_at([150, 20, -100])
        assert len(cur()["pieces"]) == 1
        page.click(".dio-seg button:has-text('Scatter')")
        page.click(".dio-part:has-text('Bush')")
        drag([[-200, 20, -120], [0, 20, -120], [200, 20, -60]])
        n = len(cur()["pieces"])
        assert n >= 3, n
        # The tree's fields move it.
        page.click(".dio-seg button:has-text('Select')")
        tree = [q for q in cur()["pieces"] if q["part"] == "prop.conifer"][0]
        click_at([tree["x"], 40, tree["z"]])
        page.wait_for_selector(".dio-props h3:has-text('Conifer')", timeout=10000)
        xf = page.locator(".dio-props .dio-vec label:has-text('X') input")
        xf.fill("-50")
        xf.press("Enter")
        time.sleep(0.4)
        tree = [q for q in cur()["pieces"] if q["part"] == "prop.conifer"][0]
        assert tree["x"] == -50, tree
        page.screenshot(path=str(OUT / "05-scene.png"))

        page.click(".dio-step-tabs button:has-text('Print')")
        with page.expect_download(timeout=60000) as dl:
            page.click("button:has-text('Print pack (ZIP)')")
        spath = OUT / "scene-pack.zip"
        dl.value.save_as(str(spath))
        names = zipfile.ZipFile(spath).namelist()
        ground = [n for n in names if n.startswith("ground/") and n.endswith(".stl")]
        props = [n for n in names if n.startswith("props/") and n.endswith(".stl")]
        assert len(ground) == 6 and len(props) == 2, (ground, props)
        print("scene:", len(cur()["pieces"]), "props; pack:", len(ground), "ground tiles,", len(props), "props")
        page.screenshot(path=str(OUT / "06-scene-print.png"))
        b.close()
finally:
    core.stop()

print("failed requests:", failed)
print("errors:", errors)
if errors or failed:
    sys.exit(1)
