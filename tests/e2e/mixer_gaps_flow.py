"""Mixer additions for closing the gap with VJ software:

* a node network as a layer effect (Effect In → Level invert → Out): a red clip comes out cyan;
* new effects (exposure, black & white, tiles, bloom, beat flash …) and sources (grid, Mandelbrot,
  retro grid, sound waveform …) draw without errors;
* the phone remote: its page with a key launches a clip, moves a layer fader and taps the tempo;
  a wrong key is refused and a new link stops the old one.

python3 tests/e2e/mixer_gaps_flow.py [outdir]
"""
import io, sys, time, json, tempfile, urllib.request, urllib.error
from pathlib import Path
from playwright.sync_api import sync_playwright
sys.path.insert(0, str(Path(__file__).parent))
from harness import Core, browser, watch_console

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/oex-mixer-gaps")
OUT.mkdir(parents=True, exist_ok=True)


def wait(fn, seconds=10.0, step=0.2):
    end = time.time() + seconds
    last = None
    while time.time() < end:
        last = fn()
        if last:
            return last
        time.sleep(step)
    return last


def avg(png, box):
    from PIL import Image
    im = Image.open(io.BytesIO(png)).convert("RGB").crop(box)
    px = list(im.get_flattened_data()) if hasattr(im, "get_flattened_data") else list(im.getdata())
    return tuple(sum(p[k] for p in px) / len(px) for k in range(3))


def clip(cid, name, gen, params=None, effects=None):
    return {"id": cid, "name": name, "source": {"type": "generator", "gen": gen, "params": params or {}}, "trigger": "normal", "snap": "layer",
            "transport": {"mode": "time", "loop": "loop", "speed": 1, "dir": 1, "in": 0, "out": 0, "beats": 4, "duration": 10},
            "opacity": 1, "fit": "stretch", "transform": {"x": 0, "y": 0, "scale": 1, "scaleX": 1, "scaleY": 1, "rotation": 0}, "volume": 1, "effects": effects or []}


def layer(lid, name, effects=None):
    return {"id": lid, "name": name, "opacity": 1, "blend": "normal", "side": "", "bypass": False, "solo": False, "volume": 1, "effects": effects or [],
            "transition": {"type": "cut", "duration": 0}, "snap": "off", "autopilot": "off", "autopilotLoops": 1}


net = {"id": "NW1", "name": "Invert patch", "resolution": [640, 360], "ops": [
    {"id": "o1", "type": "fxin", "family": "TOP", "name": "fxin1", "x": 0, "y": 0, "inputs": [], "params": {}},
    {"id": "o2", "type": "level", "family": "TOP", "name": "level1", "x": 200, "y": 0, "inputs": ["o1"], "params": {"invert": 1}},
    {"id": "o3", "type": "out", "family": "TOP", "name": "out1", "x": 400, "y": 0, "inputs": ["o2"], "params": {}, "flags": {"display": True}},
]}
new_fx = ["exposure", "black-white", "tiles", "bloom", "beat-flash", "fisheye", "pencil", "stained-glass", "wipe", "color-trails", "zoom-blur", "curves"]
fx_stack = [{"id": f"E{i}", "fx": fx, "on": True, "mix": 1, "params": {}} for i, fx in enumerate(new_fx)]
cols = [
    {"id": "M1", "name": "Red", "clips": {"L1": clip("K1", "Red", "solid", {"color": "#ff0000"})}},
    {"id": "M2", "name": "New FX", "clips": {"L1": clip("K2", "Plasma FX", "plasma", {}, fx_stack)}},
    {"id": "M3", "name": "Grid", "clips": {"L1": clip("K3", "Grid", "grid", {})}},
    {"id": "M4", "name": "Fractal", "clips": {"L1": clip("K4", "Fractal", "mandelbrot", {})}},
    {"id": "M5", "name": "Sunset", "clips": {"L1": clip("K5", "Sunset", "retro-grid", {})}},
    {"id": "M6", "name": "Wave", "clips": {"L1": clip("K6", "Wave", "waveform", {})}},
]
comp = {"id": "C1", "name": "Show", "width": 640, "height": 360, "background": "#000000", "bpm": 120, "beatsPerBar": 4,
        "layers": [layer("L1", "Layer 1", [{"id": "NF", "fx": "network", "on": False, "mix": 1, "params": {"network": "NW1"}}])],
        "decks": [{"id": "D1", "name": "Deck 1", "columns": cols}], "effects": [], "opacity": 1, "xfade": 0.5,
        "xfadeCurve": "power", "columnClears": True, "volume": 1, "dashboard": []}
doc = {
    "format": "openexhibit", "version": 2, "id": "Xgaps", "title": "Mixer gaps", "languages": ["en"], "assets": {},
    "screens": [{"id": "D1", "name": "Main", "width": 640, "height": 360, "start": "S1", "idleSeconds": 0}],
    "scenes": [{"id": "S1", "name": "Show", "width": 640, "height": 360, "background": "#000000", "transition": {"type": "cut", "duration": 0},
                "layers": [{"id": "LM", "type": "mixer", "name": "Mixer", "x": 0, "y": 0, "w": 640, "h": 360, "rotation": 0, "opacity": 1, "visible": True, "locked": False, "props": {"comp": "C1"}}]}],
    "variables": [], "rules": [], "timelines": [], "devices": [], "audience": {"decks": []},
    "installation": {"template": "Kiosk", "nodes": [{"id": "pc1", "name": "PC"}], "surfaces": [], "viewer": [0, 1.6, 0],
                     "outputs": [{"id": "O1", "name": "Monitor", "node": "pc1", "kind": "touch", "display": {"monitor": "", "index": 0, "region": []}, "resolution": [640, 360], "rotation": 0, "flipX": False, "flipY": False,
                                  "source": {"type": "screen", "screen": "D1", "view": [0, 0, 1, 1]}, "warp": {"corners": [[0, 0], [1, 0], [1, 1], [0, 1]], "grid": {"cols": 2, "rows": 2, "offsets": [[0, 0]] * 4}},
                                  "blend": {"mode": "off", "group": "", "stack": "", "edges": [0, 0, 0, 0], "feather": 1, "curve": 2, "gamma": 2.2}, "masks": [], "color": {"brightness": 0, "contrast": 1, "saturation": 1, "gamma": 1, "gain": [1, 1, 1], "blackLift": 0}, "touch": True, "audio": True}]},
    "settings": {"idleSeconds": 0, "autoplay": "", "hideCursor": False},
    "plugins": [], "extensions": {}, "compositions": [comp], "networks": [net],
}

errors = []
core = Core(mode="serve", port=8913, monitors="640x360")
try:
    core.api("/api/project/new", {"doc": doc, "dir": tempfile.mkdtemp(prefix="oex-gaps-ex-")})
    with sync_playwright() as p:
        b = browser(p)
        runner = b.new_page(viewport={"width": 640, "height": 360})
        watch_console(runner, errors)
        runner.goto(core.url("/runner.html?w=out-0"))
        launch = lambda k: core.api("/api/live/act", {"actions": [{"type": "mixer", "comp": "C1", "op": "launch", "clip": k}], "value": 1})
        launch("K1")
        red = wait(lambda: (lambda c: c if c[0] > 200 and c[1] < 40 else None)(avg(runner.screenshot(), (100, 100, 540, 260))), 15, 0.5)
        assert red, "red clip"
        # The network effect on: the picture goes through the patch and comes out inverted.
        d = core.api("/api/project")["doc"]
        d["compositions"][0]["layers"][0]["effects"][0]["on"] = True
        core.api("/api/session/load", {"doc": d, "keep": True})
        cyan = wait(lambda: (lambda c: c if c[0] < 40 and c[1] > 200 and c[2] > 200 else None)(avg(runner.screenshot(), (100, 100, 540, 260))), 15, 0.5)
        assert cyan, avg(runner.screenshot(), (100, 100, 540, 260))
        runner.screenshot(path=str(OUT / "01-network-effect.png"))
        print("network effect: red", tuple(round(v) for v in red), "→", tuple(round(v) for v in cyan))
        d["compositions"][0]["layers"][0]["effects"][0]["on"] = False
        core.api("/api/session/load", {"doc": d, "keep": True})
        # New effects and sources: each draws something (not black) without errors.
        for k, name in [("K2", "twelve new effects"), ("K3", "grid"), ("K4", "Mandelbrot"), ("K5", "retro grid"), ("K6", "waveform")]:
            launch(k)
            time.sleep(1.5)
            png = runner.screenshot()
            (OUT / f"02-{k}.png").write_bytes(png)
            lit = avg(png, (0, 0, 640, 360))
            if k != "K6":  # no sound here: the waveform is a flat line
                assert sum(lit) > 15, (name, lit)
            print(f"{name}: mean colour", tuple(round(v) for v in lit))

        # ---------------------------------------------------------------- phone remote
        info = core.api("/api/remote")
        assert info["url"].endswith(info["key"]) and "/remote?k=" in info["url"]
        # A phone has no admin cookie: a separate browser context, the plain address.
        pctx = b.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)
        phone = pctx.new_page()
        watch_console(phone, errors)
        phone.goto(core.base + f"/remote?k={info['key']}")
        phone.wait_for_selector(".clip", timeout=15000)
        phone.locator(".clip", has_text="Grid").dispatch_event("pointerdown")
        assert wait(lambda: core.api("/api/live")["params"].get("L1.play", {}).get("clip") == "K3", 5), core.api("/api/live")["params"].get("L1.play")
        phone.wait_for_selector(".clip.on:has-text('Grid')", timeout=5000)
        fader = phone.locator(".layer input[type=range]").first
        fader.evaluate("(el) => { el.value = '0.25'; el.dispatchEvent(new Event('input', { bubbles: true })); }")
        assert wait(lambda: abs(core.api("/api/live")["params"].get("L1.opacity", 1) - 0.25) < 1e-6, 5)
        for _ in range(4):
            phone.locator("button.tap").dispatch_event("pointerdown")
            time.sleep(0.4)
        bpm = core.api("/api/live")["params"].get("C1.bpm", {}).get("bpm")
        assert bpm and 130 < bpm < 170, bpm
        phone.screenshot(path=str(OUT / "03-remote.png"))
        print("remote: clip launched, fader 0.25, tapped tempo", bpm)
        # Faders only: other live values and other ops are refused.
        req = urllib.request.Request(core.base + f"/api/remote/act?k={info['key']}", data=json.dumps({"op": "launch-anything"}).encode(), headers={"Content-Type": "application/json"}, method="POST")
        try:
            urllib.request.urlopen(req)
            raise AssertionError("an unknown op was accepted")
        except urllib.error.HTTPError as e:
            assert e.code == 400
        bad = urllib.request.Request(core.base + "/api/remote/state?k=wrong")
        try:
            urllib.request.urlopen(bad)
            raise AssertionError("a wrong key was accepted")
        except urllib.error.HTTPError as e:
            assert e.code == 403
        fresh = core.api("/api/remote?new=1")
        assert fresh["key"] != info["key"]
        phone.reload()
        phone.wait_for_selector(".msg:has-text('no longer valid')", timeout=10000)
        print("remote: wrong keys and unknown controls refused; a new link stops the old one")

        # Studio's mixer shows the QR code.
        studio = b.new_page(viewport={"width": 1500, "height": 900})
        watch_console(studio, errors)
        studio.goto(core.url("/studio.html"))
        studio.click(".rail button:has-text('Mixer'):not([disabled])", timeout=30000)
        studio.click("button:has-text('Remote')")
        studio.wait_for_selector(f".modal img[alt='QR code of the remote link']", timeout=10000)
        studio.wait_for_selector(f".modal .mono:has-text('{fresh['key']}')", timeout=5000)
        studio.screenshot(path=str(OUT / "04-studio-remote.png"))
        b.close()
finally:
    core.stop()
# The phone with the old link is refused once (its socket and one state request): expected.
refused = [e for e in errors if "403" in e]
assert len(refused) <= 2, refused
errors = [e for e in errors if "favicon" not in e and "403" not in e]
print("errors:", json.dumps(errors, indent=1))
sys.exit(1 if errors else 0)
