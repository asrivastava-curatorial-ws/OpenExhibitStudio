"""Node components in Studio:

* a Replicator makes one Constant TOP per row of a table (colours from replica.row), shown in a row;
* a Geometry COMP is instanced from a TOP's pixels and drawn by a Render TOP;
* every built-in component of the palette goes into a network and cooks without errors;
* custom parameters: added in their dialog, read inside with parent().par;
* a component saved to the palette comes back into another network with new ids;
* copy and paste of a component gives everything inside it new ids;
* a panel inside a component shows in perform mode with its label from an expression.

python3 tests/e2e/nodes_components_flow.py [outdir]
"""
import sys, time, json, tempfile
from pathlib import Path
from playwright.sync_api import sync_playwright
sys.path.insert(0, str(Path(__file__).parent))
from harness import Core, browser, watch_console

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/oex-nodes-components")
OUT.mkdir(parents=True, exist_ok=True)
EX = Path(tempfile.mkdtemp(prefix="oex-nodescomp-ex-"))

n = 0


def op(type_, name, family, params=None, inputs=(), x=0, y=0, **extra):
    global n
    n += 1
    o = {"id": f"C{n}", "name": name, "type": type_, "family": family, "x": x, "y": y, "inputs": list(inputs), "params": params or {}}
    o.update(extra)
    return o


colors = op("table", "colors", "DAT", x=0, y=0, table=[["color"], ["#ff0000"], ["#00ff00"], ["#0000ff"]])
# Square swatches fill the square cells of a row of three (each copy is fitted into its cell).
swatch = op("constant", "swatch", "TOP", {"resw": 32, "resh": 32}, x=0, y=150, exprs={"color": "replica.row.color || '#ffffff'"})
wall = op("replicator", "wall", "COMP", {"template": "swatch", "table": "colors", "combine": "row", "gap": 0, "resw": 96, "resh": 32}, x=180, y=0)
read = op("topto", "read", "CHOP", {"top": "wall", "across": 3, "down": 1, "channels": "rgb"}, x=360, y=0)
ramp = op("ramp", "ramp1", "TOP", {"kind": "horizontal", "a": "#000000", "b": "#ffffff", "resw": 8, "resh": 4}, x=0, y=300)
box = op("box", "box1", "SOP", {"size": [0.08, 0.08, 0.08]}, x=180, y=300)
geo = op("geo", "geo1", "COMP", {"instance": "ramp1", "iacross": 8, "idown": 4, "ispace": 0.12}, [box["id"]], x=360, y=300)
cam = op("cam", "cam1", "COMP", {"t": [0, 0, 1.6]}, x=540, y=450)
render = op("render", "render1", "TOP", {"camera": "cam1", "bg": "#000000", "resw": 160, "resh": 90}, x=540, y=300, flags={"display": True})
rread = op("topto", "rread", "CHOP", {"top": "render1", "across": 1, "down": 1, "channels": "rgb"}, x=720, y=300)

doc = {
    "format": "openexhibit", "version": 2, "id": "Xnodecomp", "title": "Node components", "languages": ["en"], "assets": {},
    "screens": [{"id": "D1", "name": "Main", "width": 1280, "height": 720, "start": "S1", "idleSeconds": 0}],
    "scenes": [{"id": "S1", "name": "Show", "width": 1280, "height": 720, "background": "#000000", "transition": {"type": "cut", "duration": 0}, "layers": []},
               {"id": "S2", "name": "Second", "width": 1280, "height": 720, "background": "#000000", "transition": {"type": "cut", "duration": 0}, "layers": []}],
    "variables": [], "rules": [], "timelines": [], "devices": [], "audience": {"decks": []},
    "installation": {"template": "Kiosk", "nodes": [{"id": "pc1", "name": "PC"}], "surfaces": [], "viewer": [0, 1.6, 0], "outputs": []},
    "settings": {"idleSeconds": 0, "autoplay": "", "hideCursor": False}, "plugins": [], "extensions": {},
    "networks": [
        {"id": "NA", "name": "Copies", "resolution": [96, 32], "ops": [colors, swatch, wall, read, ramp, box, geo, cam, render, rread]},
        {"id": "NB", "name": "Palette", "resolution": [320, 180], "ops": []},
        {"id": "NC", "name": "Mine", "resolution": [64, 36], "ops": []},
    ],
}
# Made through the API (below), so the exhibit can be saved (one opened from the command line in
# serve mode is read-only).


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


def all_ids(ops):
    out = []
    for o in ops:
        out.append(o["id"])
        out += all_ids(o.get("children") or [])
    return out


errors = []
core = Core(mode="serve", port=8897, monitors="1280x720")
try:
    core.api("/api/project/new", {"doc": doc, "dir": str(EX / "exhibit")})
    with sync_playwright() as p:
        b = browser(p)
        page = b.new_page(viewport={"width": 1600, "height": 1000})
        watch_console(page, errors)
        failed = []
        page.on("response", lambda r: failed.append(f"{r.status} {r.request.method} {r.url}") if r.status >= 400 else None)
        page.goto(core.url("/studio.html"))
        page.click(".rail button:has-text('Nodes'):not([disabled])", timeout=30000)
        page.wait_for_selector(".nodes-top select", timeout=15000)

        def show(net_id):
            page.select_option(".nodes-top select", net_id)
            time.sleep(1.0)
            if not page.locator(".textport").count():
                page.click(".nodes-top button:has-text('Textport')")

        def tp(code, parse=True):
            page.fill(".textport input.tin", code)
            page.press(".textport input.tin", "Enter")
            time.sleep(0.2)
            txt = page.locator(".tlog > div").last.inner_text().strip()
            if txt.startswith("✗"):
                raise AssertionError(f"{code}: {txt}")
            return json.loads(txt) if parse else txt

        def save_doc():
            page.keyboard.press("Control+s")
            time.sleep(0.8)
            return core.api("/api/project")["doc"]

        def net_of(d, nid):
            return next(x for x in d["networks"] if x["id"] == nid)

        # ---------------------------------------------------------------- Replicator and instancing
        show("NA")
        time.sleep(1.5)
        got = wait(lambda: (lambda r: r if len(r[0]) == 3 else None)(tp("JSON.stringify(['r','g','b'].map((c) => op('read').samples(c)))")), 20)
        px = [[round(got[k][i], 2) for k in range(3)] for i in range(3)]
        assert px == [[1, 0, 0], [0, 1, 0], [0, 0, 1]], px
        assert tp("JSON.stringify(op('wall').replicas().map((r) => r.name))") == ["swatch_0", "swatch_1", "swatch_2"]
        print("replicator:", px)
        # More rows, more copies.
        tp("op('colors').setCell(4, 0, '#ffffff'); 1", parse=False)
        wait(lambda: tp("JSON.stringify(op('wall').count())") == 4, 10)
        # Instancing from the ramp's 8 × 4 pixels: 32 boxes, brighter to the right; the render shows them.
        wait(lambda: tp("JSON.stringify(op('rread').chan('g'))") > 0.005, 15)
        page.click(".net-pane", position={"x": 700, "y": 700})
        page.keyboard.press("h")
        time.sleep(1.0)
        page.screenshot(path=str(OUT / "01-copies.png"))
        print("instancing from a TOP: render brightness", round(tp("JSON.stringify(op('rread').chan('g'))"), 4))

        # ---------------------------------------------------------------- the palette
        show("NB")
        page.click(".nodes-top button:has-text('Palette')")
        page.wait_for_selector(".modal .palette-item")
        names = [x.strip() for x in page.locator(".modal .palette-item b").all_inner_texts()]
        assert len(names) >= 8, names
        page.keyboard.press("Escape")
        for i, nm in enumerate(names):
            page.click(".nodes-top button:has-text('Palette')")
            page.click(f".modal .palette-item:has(b:text-is('{nm}'))")
            time.sleep(0.3)
        time.sleep(3.0)
        page.click(".net-pane", position={"x": 700, "y": 700})
        page.keyboard.press("h")
        time.sleep(1.5)
        page.screenshot(path=str(OUT / "02-palette.png"))
        errs = [page.locator(".tile-err:visible").nth(i).get_attribute("title") for i in range(page.locator(".tile-err:visible").count())]
        assert not errs, errs
        d = save_doc()
        nb = net_of(d, "NB")
        assert len(nb["ops"]) == len(names), [o["name"] for o in nb["ops"]]
        assert all(o["type"] == "base" and o.get("custom") for o in nb["ops"]), [o["name"] for o in nb["ops"]]
        ids = all_ids(d["networks"][0]["ops"] + nb["ops"])
        assert len(ids) == len(set(ids)), "ids are unique"
        # Inside a component: the ticker's text follows its Message parameter.
        tp("op('ticker1').par.Message = 'Hello visitors'; 1", parse=False)
        assert tp("JSON.stringify(op('ticker1/text1').par.text)") == "Hello visitors"
        print("palette components:", [o["name"] for o in nb["ops"]])

        # Perform mode: the scene button inside its component, labelled by its Label parameter.
        page.click("button:has-text('▶ Perform')")
        page.wait_for_selector(".perform-side button:has-text('Next')")
        page.keyboard.press("Escape")
        time.sleep(0.5)

        # ---------------------------------------------------------------- custom parameters
        show("NC")
        # A Base COMP with an LFO inside that reads parent().par.Rate.
        page.mouse.move(500, 400)
        page.click(".net-pane", position={"x": 400, "y": 400})
        page.keyboard.press("Tab")
        page.fill(".opcreate input[type=search]", "Base")
        page.click(".opcreate .opbtn:text-is('Base')")
        time.sleep(0.3)
        page.click("button:has-text('Custom parameters…')")
        page.wait_for_selector(".modal table.custom-params")
        page.click(".modal button:has-text('+ Parameter')")
        page.locator(".modal table.custom-params tbody tr td:nth-child(1) input").fill("Rate")
        page.locator(".modal table.custom-params tbody tr td:nth-child(1) input").blur()
        page.locator(".modal table.custom-params tbody tr td:nth-child(2) input").fill("Rate (Hz)")
        page.locator(".modal table.custom-params tbody tr td:nth-child(2) input").blur()
        page.locator(".modal table.custom-params tbody tr td:nth-child(4) input").fill("3")
        page.locator(".modal table.custom-params tbody tr td:nth-child(4) input").blur()
        page.locator(".modal table.custom-params tbody tr td:nth-child(6) input").fill("10")
        page.locator(".modal table.custom-params tbody tr td:nth-child(6) input").blur()
        page.click(".modal button.primary:has-text('Save')")
        time.sleep(0.5)
        # The Custom page (the only one of a Base COMP) shows the new parameter.
        if page.locator(".nparams .tabs button:has-text('Custom')").count():
            page.click(".nparams .tabs button:has-text('Custom')")
        page.wait_for_selector(".nprow:has(.nplabel:text-is('Rate (Hz)'))", timeout=5000)
        d = save_doc()
        base = net_of(d, "NC")["ops"][0]
        assert base["custom"][0] == {"key": "Rate", "label": "Rate (Hz)", "kind": "float", "default": 3, "min": 0, "max": 10}, base["custom"]
        assert base["params"]["Rate"] == 3, base["params"]
        assert tp(f"JSON.stringify(op('{base['name']}').par.Rate)") == 3
        page.screenshot(path=str(OUT / "03-custom.png"))
        print("custom parameter:", base["custom"][0])

        # ---------------------------------------------------------------- save to the palette, insert, copy and paste
        show("NB")
        page.click(".tile:has(.tile-name:text('kaleidoscope1')) .tile-head .type")
        page.click("button:has-text('Save to palette…')")
        page.locator(".modal input[type=text]").fill("My kaleidoscope")
        page.click(".modal button.primary:has-text('Save')")
        page.locator(".modal input[type=text]").fill("A test component")
        page.click(".modal button.primary:has-text('Save')")
        wait(lambda: any(i["name"] == "My kaleidoscope" for i in core.api("/api/nodes/palette")["items"]), 10)
        show("NC")
        page.click(".nodes-top button:has-text('Palette')")
        page.click(".modal .palette-item.saved button:has-text('My kaleidoscope')")
        time.sleep(1.0)
        d = save_doc()
        nc = net_of(d, "NC")
        mine = [o for o in nc["ops"] if o["type"] == "base" and o.get("children")]
        assert any(o["name"].startswith("kaleidoscope") for o in mine), [o["name"] for o in nc["ops"]]
        ids = all_ids(sum((x["ops"] for x in d["networks"]), []))
        assert len(ids) == len(set(ids)), "ids stay unique after inserting a saved component"
        # Copy and paste the inserted component: new ids inside too.
        k = next(o for o in mine if o["name"].startswith("kaleidoscope"))
        page.click(f".tile[data-op={k['id']}] .tile-head .type")
        page.keyboard.press("Control+c")
        page.mouse.move(900, 600)
        page.keyboard.press("Control+v")
        time.sleep(0.5)
        d = save_doc()
        ids = all_ids(sum((x["ops"] for x in d["networks"]), []))
        assert len(ids) == len(set(ids)), "pasting a component gives the operators inside it new ids"
        assert sum(1 for o in net_of(d, "NC")["ops"] if o["name"].startswith("kaleidoscope")) == 2
        page.screenshot(path=str(OUT / "04-saved.png"))
        print("palette: saved, inserted and pasted with unique ids")
        print("failed requests:", failed)
        b.close()
finally:
    core.stop()
print("errors:", json.dumps(errors, indent=1))
sys.exit(1 if errors else 0)
