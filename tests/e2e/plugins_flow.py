"""Plug-in packages in Studio and the Runner:

* a new plug-in from the template loads and lists what it adds;
* its layer is added from Screens (fields in the inspector) and draws; the exhibit gets its own
  copy of the plug-in automatically; the Runner draws the layer from that copy;
* its action runs through the core (while trying the exhibit), its background service sets a
  variable, its node operator, mixer source and ISF effect are registered;
* its Studio workspace keeps notes in the exhibit; its command runs from Find;
* a file edited in the Plug-ins workspace reloads it; Export gives a .oexplugin that installs
  again; the exhibit's package (.oex) carries the plug-in folder.

python3 tests/e2e/plugins_flow.py [outdir]
"""
import io, json, sys, tempfile, time, zipfile
from pathlib import Path
from playwright.sync_api import sync_playwright
sys.path.insert(0, str(Path(__file__).parent))
from harness import Core, browser, watch_console

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/oex-plugins")
OUT.mkdir(parents=True, exist_ok=True)
EX = Path(tempfile.mkdtemp(prefix="oex-plugins-ex-"))

doc = {
    "format": "openexhibit", "version": 2, "id": "Xplug", "title": "Plug-in test", "languages": ["en"], "assets": {},
    "screens": [{"id": "D1", "name": "Main", "width": 1280, "height": 720, "start": "S1", "idleSeconds": 0}],
    "scenes": [{"id": "S1", "name": "Show", "width": 1280, "height": 720, "background": "#000000", "transition": {"type": "cut", "duration": 0}, "layers": []}],
    "variables": [], "rules": [], "timelines": [], "devices": [], "audience": {"decks": []},
    "installation": {"template": "Kiosk", "nodes": [{"id": "pc1", "name": "PC"}], "surfaces": [], "viewer": [0, 1.6, 0],
                     "outputs": [{"id": "O1", "name": "Monitor", "node": "pc1", "kind": "touch", "display": {"monitor": "", "index": 0, "region": []}, "resolution": [1280, 720], "rotation": 0, "flipX": False, "flipY": False,
                                  "source": {"type": "screen", "screen": "D1", "view": [0, 0, 1, 1]}, "warp": {"corners": [[0, 0], [1, 0], [1, 1], [0, 1]], "grid": {"cols": 2, "rows": 2, "offsets": [[0, 0]] * 4}},
                                  "blend": {"mode": "off", "group": "", "stack": "", "edges": [0, 0, 0, 0], "feather": 1, "curve": 2, "gamma": 2.2}, "masks": [], "color": {"brightness": 0, "contrast": 1, "saturation": 1, "gamma": 1, "gain": [1, 1, 1], "blackLift": 0}, "touch": True, "audio": True}]},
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


def lit(png_bytes, box=None):
    from PIL import Image
    im = Image.open(io.BytesIO(png_bytes)).convert("RGB")
    if box:
        im = im.crop(box)
    w, h = im.size
    return sum(1 for x in range(0, w, 4) for y in range(0, h, 4) if sum(im.getpixel((x, y))) > 600)


errors = []
core = Core(mode="serve", port=8905, monitors="1280x720")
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
        page.wait_for_selector(".rail button:has-text('Plug-ins')", timeout=30000)
        page.wait_for_function("() => document.querySelector('.rail button.active') && !document.querySelector('.rail button.active').textContent.includes('Home')", timeout=30000)

        def status():
            return page.evaluate("() => window.__plugins.status().map((s) => ({ id: s.id, status: s.status, error: s.error, where: s.where, adds: s.adds }))")

        # ------------------------------------------------------------ a new plug-in from the template
        page.click(".rail button:has-text('Plug-ins')")
        page.click("button:has-text('New plug-in')")
        page.locator(".modal input[type=text]").first.fill("Museum tools")
        page.click(".modal button:has-text('Create')")
        st = wait(lambda: [s for s in status() if s["id"] == "museum-tools" and s["status"] != "loading"], 20)[0]
        assert st["status"] == "ready", st
        adds = st["adds"]
        assert adds["layers"] == ["clock"] and adds["sources"] == ["stars"] and adds["effects"] == ["scanlines"] and adds["nodes"] == ["daytime"], adds
        assert adds["actions"] == ["stamp"] and adds["services"] == ["hour"] and adds["workspaces"] == ["notes"] and adds["commands"] == ["count-layers"], adds
        page.wait_for_selector(".pl-detail .pl-adds td:has-text('node operators')")
        page.screenshot(path=str(OUT / "01-plugins.png"))
        print("plug-in adds:", {k: v for k, v in adds.items() if v})

        # ------------------------------------------------------------ its layer in a scene
        page.click(".rail button:has-text('Screens')")
        page.click("button:has-text('Add layer')")
        page.click(".card div:has(> h3:text-is('Plug-ins')) button:has-text('Analogue clock')")
        # The exhibit copies the plug-in as soon as it uses it.
        wait(lambda: (EX / "exhibit" / "plugins" / "museum-tools" / "plugin.json").is_file(), 20)
        page.wait_for_selector("text=Hours ahead of this computer")
        hours = page.locator(".field:has-text('Hours ahead of this computer') input").first
        hours.fill("5")
        hours.press("Enter")
        time.sleep(0.5)
        page.keyboard.press("Control+s")
        time.sleep(1)
        d = core.api("/api/project")["doc"]
        lay = d["scenes"][0]["layers"][0]
        assert lay["type"] == "plugin" and lay["props"]["plugin"] == "pkg:museum-tools/clock" and lay["props"]["config"]["offset"] == 5, lay
        pk = [x for x in d["plugins"] if x["kind"] == "package"]
        assert len(pk) == 1 and pk[0]["manifest"]["id"] == "museum-tools" and pk[0]["manifest"]["main"] == "main.js", pk
        time.sleep(1)
        shot = page.locator("main canvas").first.screenshot()
        (OUT / "02-clock.png").write_bytes(shot)
        assert lit(shot) > 40, "the clock face draws"
        print("layer: config", lay["props"]["config"], "lit", lit(shot))

        # ------------------------------------------------------------ action, service (while trying)
        page.click("button:has-text('Try it')")
        wait(lambda: core.api("/api/session")["vars"].get("hour") == time.localtime().tm_hour, 20)
        core.api("/api/session/actions", {"actions": [{"type": "plugin", "plugin": "museum-tools/stamp", "params": {"var": "stamped"}}]})
        v = wait(lambda: core.api("/api/session")["vars"].get("stamped"), 15)
        assert ":" in str(v), v
        page.click("button:has-text('Stop')")
        print("service hour:", core.api("/api/session")["vars"].get("hour"), "action stamped:", v)

        # ------------------------------------------------------------ Studio workspace and command
        page.click(".rail button:has-text('Notes')")
        box = page.locator(".plugin-ws textarea")
        box.fill("Check the lamp every Monday.")
        box.dispatch_event("change")
        time.sleep(0.4)
        page.keyboard.press("Control+s")
        time.sleep(0.8)
        d = core.api("/api/project")["doc"]
        assert d["extensions"]["museum-tools"]["text"] == "Check the lamp every Monday.", d["extensions"]
        page.click(".topbar button:has-text('Find')")
        page.wait_for_selector(".palette input")
        page.fill(".palette input", "Count the layers")
        page.wait_for_selector(".palette .res:has-text('Count the layers')")
        page.press(".palette input", "Enter")
        page.wait_for_selector(".toast:has-text('1 layers in 1 scenes')", timeout=10000)
        print("workspace notes saved; command ran")

        # ------------------------------------------------------------ edit, reload
        page.click(".rail button:has-text('Plug-ins')")
        page.click(".pl-card:has-text('Museum tools')")
        page.click(".pl-files button:has-text('main.js')")
        code = page.locator(".pl-code")
        wait(lambda: "Analogue clock" in code.input_value(), 10)
        code.fill(code.input_value().replace("label: 'Analogue clock'", "label: 'Station clock'"))
        page.click("button:has-text('Save and reload')")
        wait(lambda: page.evaluate("() => [...window.__plugins.layers.values()].map((x) => x.def.label).join()").find("Station clock") >= 0, 15)
        print("edited and reloaded: layer label is now Station clock")

        # ------------------------------------------------------------ export and install again
        with page.expect_download() as dl:
            page.click(".pl-btns button:has-text('Export')")
        pkg = OUT / "museum-tools.oexplugin"
        dl.value.save_as(str(pkg))
        names = zipfile.ZipFile(pkg).namelist()
        assert "museum-tools/plugin.json" in names and "museum-tools/shaders/scanlines.fs" in names, names
        page.click(".pl-btns button:has-text('Remove from this computer')")
        page.click(".modal button:has-text('Remove')")
        wait(lambda: not any(m["id"] == "museum-tools" for m in core.api("/api/plugins")["computer"]), 10)
        page.set_input_files("input[type=file][accept*='oexplugin']", str(pkg))
        wait(lambda: any(m["id"] == "museum-tools" for m in core.api("/api/plugins")["computer"]), 15)
        print("exported", len(names), "files; reinstalled")

        # ------------------------------------------------------------ the exhibit package carries it; the Runner draws it
        out = OUT / "exhibit.oex"
        core.api("/api/project/export", {"out": str(out)})
        oex = zipfile.ZipFile(out).namelist()
        assert "plugins/museum-tools/main.js" in oex and "plugins/museum-tools/plugin.json" in oex, oex
        runner = ctx.new_page()
        watch_console(runner, errors)
        runner.goto(core.url("/runner.html?w=out-0"))
        time.sleep(5)
        rs = runner.screenshot()
        (OUT / "03-runner.png").write_bytes(rs)
        assert lit(rs) > 40, "the Runner draws the plug-in layer"
        runner.close()
        print("exhibit package has the plug-in; Runner lit", lit(rs))
        b.close()
finally:
    core.stop()

print("failed requests:", failed)
print("errors:", errors)
if errors or failed:
    sys.exit(1)
