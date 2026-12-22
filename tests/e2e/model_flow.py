"""The 3D model editor in Studio:

* a new model: a cube and a sphere added, the cube moved with its X field, the sphere cut out of
  it (boolean subtract), its colour changed;
* edit mode: every triangle picked and extruded, then undone with Ctrl+Z (the model's own undo);
* saved into the exhibit as GLB; exported as STL and 3MF (checked as files);
* a model layer that shows the saved file switches to the next saved version.

python3 tests/e2e/model_flow.py [outdir]
"""
import sys, time, json, re, struct, tempfile, zipfile, io
from pathlib import Path
from playwright.sync_api import sync_playwright
sys.path.insert(0, str(Path(__file__).parent))
from harness import Core, browser, watch_console

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/oex-model")
OUT.mkdir(parents=True, exist_ok=True)
EX = Path(tempfile.mkdtemp(prefix="oex-model-ex-"))

doc = {
    "format": "openexhibit", "version": 2, "id": "Xmodel", "title": "Model test", "languages": ["en"], "assets": {},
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
core = Core(mode="serve", port=8901, monitors="1280x720")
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
        page.click(".rail button:has-text('Model'):not([disabled])", timeout=30000)
        page.click("button:has-text('New empty model')")
        page.wait_for_selector(".md-view canvas")

        def stats():
            t = page.locator(".md-status").inner_text()
            m = re.search(r"(\d+) meshes · ([\d,]+) points · ([\d,]+) triangles", t)
            return int(m.group(1)), int(m.group(2).replace(",", "")), int(m.group(3).replace(",", ""))

        def add(label):
            page.click(".md-top button:has-text('Add ▾')")
            page.click(f".md-menu button:text-is('{label}')")
            time.sleep(0.3)

        # ------------------------------------------------------------ shapes, transform, boolean, colour
        add("Cube")
        assert stats() == (1, 24, 12), stats()
        x = page.locator(".md-props .md-axis.a0 input").first
        x.fill("2")
        x.press("Enter")
        time.sleep(0.3)
        add("UV sphere")
        assert stats()[0] == 2
        # Select the cube, then the sphere (Shift): the cube is kept, the sphere cuts.
        page.click(".md-row:has-text('Cube')")
        page.click(".md-row:has-text('Sphere')", modifiers=["Shift"])
        page.wait_for_selector(".md-props button:text-is('Subtract')")
        # Move the sphere onto the cube's corner first: it sits at 0, 0, 0; the cube at x = 2.
        page.click(".md-row:has-text('Sphere')")
        sx = page.locator(".md-props .md-axis.a0 input").first
        sx.fill("1.5")
        sx.press("Enter")
        time.sleep(0.3)
        page.click(".md-row:has-text('Cube')")
        page.click(".md-row:has-text('Sphere')", modifiers=["Shift"])
        page.click(".md-props button:text-is('Subtract')")
        wait(lambda: stats()[0] == 1, 20)
        cut = stats()
        assert cut[2] > 12, (cut, page.evaluate("() => window.__model.session.value.root.children.map(c => [c.name, c.position.x, c.geometry.attributes.position.count])"))
        # The cut cube is still where it was (x 1.5…2.5), with a dent where the sphere was.
        bx = page.evaluate("() => { const c = window.__model.session.value.root.children[0]; c.geometry.computeBoundingBox(); const b = c.geometry.boundingBox; return [b.min.x + c.position.x, b.max.x + c.position.x]; }")
        assert abs(bx[0] - 1.5) < 1e-3 and abs(bx[1] - 2.5) < 1e-3, bx
        print("boolean subtract:", cut, "x from", round(bx[0], 3), "to", round(bx[1], 3))
        # Colour: red.
        col = page.locator(".md-props .field:has-text('Colour') input[type=text]").first
        col.fill("#ff0000")
        col.press("Enter")
        time.sleep(0.4)
        page.screenshot(path=str(OUT / "01-cut.png"))

        # ------------------------------------------------------------ edit mode: extrude, undo
        page.click(".md-view canvas", position={"x": 20, "y": 20})  # nothing there: keeps the selection? (selects none)
        page.click(".md-row:has-text('Cube')")
        page.keyboard.press("Tab")
        page.wait_for_selector(".md-props :text('Edit mode')")
        page.keyboard.press("3")
        page.keyboard.press("a")
        time.sleep(0.2)
        before = stats()
        page.keyboard.press("e")
        time.sleep(0.5)
        after = stats()
        assert after[2] > before[2], (before, after)
        page.screenshot(path=str(OUT / "02-extruded.png"))
        page.keyboard.press("Control+z")
        time.sleep(0.5)
        assert stats() == before, (stats(), before)
        page.keyboard.press("Tab")
        print("extrude:", before[2], "→", after[2], "triangles; undo back to", stats()[2])

        # ------------------------------------------------------------ save into the exhibit
        page.click(".md-top button.primary:has-text('Save into exhibit')")
        page.wait_for_selector(".modal:has-text('Save into the exhibit')")
        page.locator(".modal input[type=text]").first.fill("cut-cube")
        page.click(".modal button.primary:has-text('Save')")
        time.sleep(1.5)
        d = core.api("/api/project")["doc"]
        glbs = [a for a in d["assets"].values() if a["path"].endswith(".glb")]
        assert len(glbs) == 1 and glbs[0]["kind"] == "model", glbs
        data = (EX / "exhibit" / glbs[0]["path"]).read_bytes()
        assert data[:4] == b"glTF", data[:4]
        print("saved:", glbs[0]["path"], len(data), "bytes")

        # ------------------------------------------------------------ export STL and 3MF
        def export(kind):
            page.click(".md-top button:has-text('File ▾')")
            with page.expect_download() as dl:
                page.click(f".md-menu button:has-text('Export {kind}')")
            path = OUT / f"model.{kind.lower()}"
            dl.value.save_as(str(path))
            return path.read_bytes()

        stl = export("STL")
        n = struct.unpack("<I", stl[80:84])[0]
        assert n == cut[2] and len(stl) == 84 + 50 * n, (n, cut, len(stl))
        three = zipfile.ZipFile(io.BytesIO(export("3MF")))
        xml = three.read("3D/3dmodel.model").decode()
        assert 'unit="millimeter"' in xml and xml.count("<triangle ") == cut[2] and "#FF0000FF" in xml
        print("exports: STL", n, "triangles; 3MF ok")

        # ------------------------------------------------------------ a model layer follows the next saved version
        d["scenes"][0]["layers"].append({"id": "LM", "type": "model", "name": "Cut cube", "x": 0, "y": 0, "w": 640, "h": 360, "rotation": 0, "opacity": 1, "visible": True, "locked": False,
                                         "props": {"asset": glbs[0]["id"], "interactive": True, "autoRotate": 12, "background": "", "exposure": 1, "animation": ""}})
        core.api("/api/project/save", {"doc": d})
        page.reload()
        page.click(".rail button:has-text('Model'):not([disabled])", timeout=30000)
        # The session is new after the reload: open the saved file from the exhibit.
        page.click(".md-cards .card:has-text('cut-cube')")
        wait(lambda: stats()[0] == 1, 20)
        assert stats()[2] == cut[2], (stats(), cut)
        add("Torus")
        page.click(".md-top button.primary:has-text('Save into exhibit')")
        page.wait_for_selector(".modal:has-text('model layer')")
        page.click(".modal button.primary:has-text('Save')")
        time.sleep(1.5)
        d2 = core.api("/api/project")["doc"]
        glbs2 = [a for a in d2["assets"].values() if a["path"].endswith(".glb")]
        assert len(glbs2) == 2, glbs2
        layer = d2["scenes"][0]["layers"][0]
        assert layer["props"]["asset"] != glbs[0]["id"] and layer["props"]["asset"] in d2["assets"], layer["props"]
        print("layer now shows:", d2["assets"][layer["props"]["asset"]]["path"])
        page.screenshot(path=str(OUT / "03-saved.png"))

        # ------------------------------------------------------------ Media opens a model in the Model workspace
        page.click(".rail button:has-text('Media')")
        page.click(".tabs button:has-text('3D')")
        newest = d2["assets"][layer["props"]["asset"]]["path"]
        card = page.locator(f".card[title='{newest}']").first
        card.locator("button:has-text('Edit in Model')").click()
        page.wait_for_selector(".md-top")
        wait(lambda: page.evaluate("() => window.__model.session.value?.source?.path || ''") == d2["assets"][layer["props"]["asset"]]["path"], 20)
        print("media edit in model: opened", page.evaluate("() => window.__model.session.value.source.path"))
        b.close()
finally:
    core.stop()

print("failed requests:", failed)
print("errors:", errors)
if errors or failed:
    sys.exit(1)
