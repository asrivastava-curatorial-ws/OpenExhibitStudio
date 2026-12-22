"""Mixer additions: a layer group with its own effect (its two layers mixed first), a layer router
clip showing that group with another effect, a bypassed group still feeding its router, new
generators (text animator, code rain, metaballs) and effects on screen, and screen capture from
the Studio (where this browser allows it).

The composition goes out as an output stream, which the test reads back in pixels.

python3 tests/e2e/mixer_more_flow.py [outdir]
"""
import sys, time, json, tempfile
from pathlib import Path
from playwright.sync_api import sync_playwright
sys.path.insert(0, str(Path(__file__).parent))
from harness import Core, browser, watch_console

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/oex-mixer-more")
OUT.mkdir(parents=True, exist_ok=True)
EX = Path(tempfile.mkdtemp(prefix="oex-mixmore-ex-"))


def fx(id_, kind, **params):
    return {"id": id_, "fx": kind, "on": True, "mix": 1, "params": params}


def clip(id_, source, effects=(), duration=10):
    return {"id": id_, "name": id_, "source": source, "trigger": "normal", "snap": "off",
            "transport": {"mode": "time", "loop": "loop", "speed": 1, "dir": 1, "in": 0, "out": 0, "beats": 4, "duration": duration},
            "opacity": 1, "fit": "stretch", "transform": {"x": 0, "y": 0, "scale": 1, "scaleX": 1, "scaleY": 1, "rotation": 0}, "volume": 1, "effects": list(effects)}


def layer(id_, group=None):
    l = {"id": id_, "name": id_, "opacity": 1, "blend": "normal", "side": "", "bypass": False, "solo": False, "volume": 1, "effects": [],
         "transition": {"type": "cut", "duration": 0}, "snap": "off", "autopilot": "off", "autopilotLoops": 1}
    if group:
        l["group"] = group
    return l


solid = lambda color: {"type": "generator", "gen": "solid", "params": {"color": color}}
gen = lambda g, **p: {"type": "generator", "gen": g, "params": p}
right_half = fx("FXm", "shape-mask", shape=0, center=[0.75, 0.5], size=[0.5, 1.0], feather=0, invert=False)
top_half = fx("FXt", "shape-mask", shape=0, center=[0.5, 0.25], size=[1.0, 0.5], feather=0, invert=False)
comp = {
    "id": "C1", "name": "Show", "width": 320, "height": 180, "background": "#000000", "bpm": 120, "beatsPerBar": 4,
    "layers": [layer("L1", "G"), layer("L2", "G"), layer("L3")],
    "groups": [{"id": "G", "name": "Pair", "opacity": 1, "blend": "normal", "side": "", "bypass": False, "solo": False, "effects": [fx("FXg", "invert", amount=1)]}],
    "decks": [{"id": "D1", "name": "Deck 1", "columns": [
        {"id": "M1", "name": "Groups", "clips": {
            "L1": clip("K1", solid("#ff0000")),
            "L2": clip("K2", solid("#0000ff"), [right_half]),
            "L3": clip("K3", {"type": "layer", "layer": "G"}, [fx("FXi", "invert", amount=1), top_half])}},
        {"id": "M2", "name": "New sources", "clips": {
            "L1": clip("K4", gen("code-rain", size=24, speed=1, density=0.7, tail=18, color="#3fb950", head="#e6ffe6", bg="#000000"), [fx("FXc", "crt", curve=0.5, lines=0.5, mask=0.4, vignette=0.6)]),
            "L2": clip("K5", gen("metaballs", count=5, size=0.12, speed=0.4, a="#58a6ff", b="#bc8cff", bg="#0d1117"), [fx("FXh", "hexagons", size=12)]),
            "L3": clip("K6", gen("text-animator", text="HELLO", animation=2, letter=0.3, stagger=0.05, hold=5, out=1, font="Noto Sans", bold=True, size=160, spacing=1.15,
                                  color="#ffffff", outline=4, outlineColor="#000000", bg="#00000000", align=0), [fx("FXa", "chromatic", amount=0.3, center=[0.5, 0.5])])}},
    ]}],
    "effects": [], "opacity": 1, "xfade": 0.5, "xfadeCurve": "power", "columnClears": True, "volume": 1, "dashboard": [],
}
doc = {
    "format": "openexhibit", "version": 2, "id": "Xmix2", "title": "Mixer more", "languages": ["en"], "assets": {},
    "screens": [{"id": "D1", "name": "Main", "width": 1280, "height": 720, "start": "S1", "idleSeconds": 0}],
    "scenes": [{"id": "S1", "name": "Show", "width": 1280, "height": 720, "background": "#000000", "transition": {"type": "cut", "duration": 0},
                "layers": [{"id": "LM", "type": "mixer", "name": "Mixer", "x": 0, "y": 0, "w": 1280, "h": 720, "rotation": 0, "opacity": 1, "visible": True, "locked": False, "props": {"comp": "C1"}}]}],
    "variables": [], "rules": [], "timelines": [], "devices": [], "audience": {"decks": []},
    "installation": {"template": "Kiosk", "nodes": [{"id": "pc1", "name": "PC"}], "surfaces": [], "viewer": [0, 1.6, 0],
                     "outputs": [{"id": "O1", "name": "Monitor", "node": "pc1", "kind": "touch", "display": {"monitor": "", "index": 0, "region": []}, "resolution": [1280, 720], "rotation": 0, "flipX": False, "flipY": False,
                                  "source": {"type": "screen", "screen": "D1", "view": [0, 0, 1, 1]}, "warp": {"corners": [[0, 0], [1, 0], [1, 1], [0, 1]], "grid": {"cols": 2, "rows": 2, "offsets": [[0, 0]] * 4}},
                                  "blend": {"mode": "off", "group": "", "stack": "", "edges": [0, 0, 0, 0], "feather": 1, "curve": 2, "gamma": 2.2}, "masks": [], "color": {"brightness": 0, "contrast": 1, "saturation": 1, "gamma": 1, "gain": [1, 1, 1], "blackLift": 0}, "touch": True, "audio": True}]},
    "settings": {"idleSeconds": 0, "autoplay": "", "hideCursor": False}, "plugins": [], "extensions": {},
    "compositions": [comp],
    "streams": [{"id": "ST1", "name": "Comp", "on": True, "source": {"type": "composition", "comp": "C1"}, "width": 64, "height": 36, "fps": 10, "send": []}],
}
(EX / "exhibit.json").write_text(json.dumps(doc))

SAMPLE = """async (points) => {
  const u = new URL('/ws/video/pull?stream=out:ST1', location.href); u.protocol = 'ws:';
  return await new Promise((resolve) => {
    const ws = new WebSocket(u); ws.binaryType = 'arraybuffer';
    const t = setTimeout(() => { ws.close(); resolve(null); }, 15000);
    let n = 0;
    ws.onmessage = (e) => {
      if (++n < 3) return; // a fresh frame
      const v = new DataView(e.data); const w = v.getUint32(4, true);
      const px = new Uint8Array(e.data, 16);
      clearTimeout(t); ws.close();
      resolve(points.map(([x, y]) => { const i = (y * w + x) * 4; return [px[i], px[i + 1], px[i + 2]]; }));
    };
  });
}"""

errors = []
core = Core(exhibit=EX, mode="serve", port=8890, monitors="1280x720")
near = lambda a, b, tol=40: all(abs(x - y) <= tol for x, y in zip(a, b))
try:
    with sync_playwright() as p:
        b = browser(p, args=["--use-fake-ui-for-media-stream", "--auto-select-desktop-capture-source=Entire screen"])
        runner = b.new_page(viewport={"width": 1280, "height": 720})
        watch_console(runner, errors)
        runner.goto(core.url("/runner.html?w=out-0"))
        for _ in range(40):
            if any(s["id"] == "out:ST1" and s["live"] for s in core.api("/api/video/status")["streams"]):
                break
            time.sleep(0.5)
        core.api("/api/session/actions", {"actions": [{"type": "mixer", "comp": "C1", "op": "column", "column": 1}]})
        time.sleep(1.5)
        pts = [[16, 27], [48, 27], [16, 9], [48, 9]]  # bottom-left, bottom-right, top-left, top-right
        bl, br, tl, tr = runner.evaluate(SAMPLE, pts)
        # The group (red left, blue right) is inverted: cyan and yellow below; the router shows the
        # group inverted again in the top half: red and blue.
        assert near(bl, (0, 255, 255)) and near(br, (255, 255, 0)), (bl, br)
        assert near(tl, (255, 0, 0)) and near(tr, (0, 0, 255)), (tl, tr)
        print("group and router:", bl, br, tl, tr)
        # Bypassing the group hides it, but its router clip still shows it.
        core.api("/api/session/actions", {"actions": [{"type": "mixer", "comp": "C1", "op": "bypass", "layer": "G"}]})
        time.sleep(1.0)
        bl, br, tl, tr = runner.evaluate(SAMPLE, pts)
        assert near(bl, (0, 0, 0)) and near(br, (0, 0, 0)), (bl, br)
        assert near(tl, (255, 0, 0)) and near(tr, (0, 0, 255)), (tl, tr)
        print("bypassed group, router still shows it:", bl, tl)
        core.api("/api/session/actions", {"actions": [{"type": "mixer", "comp": "C1", "op": "bypass", "layer": "G"}, {"type": "mixer", "comp": "C1", "op": "column", "column": 2}]})
        time.sleep(2.0)
        frame = runner.evaluate(SAMPLE, [[x, y] for x in range(4, 64, 8) for y in range(4, 36, 8)])
        assert any(sum(px) > 120 for px in frame), frame
        runner.screenshot(path=str(OUT / "01-new-sources.png"))
        print("new generators and effects draw")

        # Studio: group row in the grid, the group panel, router sources, cue points, screen capture.
        studio = b.new_page(viewport={"width": 1500, "height": 900})
        watch_console(studio, errors)
        studio.goto(core.url("/studio.html"))
        studio.click(".rail button:has-text('Mixer'):not([disabled])", timeout=30000)
        studio.wait_for_selector(".lstrip.gstrip:has-text('Pair')", timeout=15000)
        assert studio.locator("tr.ingroup").count() == 2
        studio.click(".lstrip.gstrip .name")
        studio.wait_for_selector(".tabs button:has-text('Group')", timeout=5000)
        studio.click(".browser .tabs button:has-text('Sources')")
        studio.wait_for_selector(".bitem:has-text('Pair')", timeout=5000)
        studio.screenshot(path=str(OUT / "02-group.png"))
        captured = None
        try:
            studio.click("button:has-text('+ Capture…')", timeout=5000)
            studio.wait_for_selector(".bitem:has-text('screen capture')", timeout=8000)
            for _ in range(20):
                captured = next((s for s in core.api("/api/video/status")["streams"] if s["id"].startswith("capture:") and s["live"]), None)
                if captured:
                    break
                time.sleep(0.5)
        except Exception as e:
            print("screen capture not available in this browser:", str(e).splitlines()[0])
        if captured:
            print("screen capture streams:", captured["id"], captured["size"])
        b.close()
finally:
    core.stop()
errors = [e for e in errors if "getDisplayMedia" not in e and "NotAllowedError" not in e and "NotSupportedError" not in e]
print("errors:", json.dumps(errors, indent=1))
sys.exit(1 if errors else 0)
