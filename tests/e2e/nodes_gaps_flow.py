"""Node operators added to close the gaps, end to end in Studio's node editor (real WebGL):

* new TOPs read back through TOP to CHOP (colour tools, blends, filters, generators, projection,
  GLSL Multi, Time Machine, Optical Flow);
* POPs: generator → noise → particles, a flock, trails and a merge counted with POP to CHOP, and
  drawn as sprites by a Geometry COMP into a Render TOP;
* audio: an oscillator through a spectrum to the speakers (the spectrum peaks at its frequency);
* tracking: Hand Track loads its model (no hands in a plain picture), Blob Track finds a disc;
* the Animation COMP plays its keys, and its key editor adds a key.

python3 tests/e2e/nodes_gaps_flow.py [outdir]
"""
import sys, time, json, tempfile, re
from pathlib import Path
from playwright.sync_api import sync_playwright
sys.path.insert(0, str(Path(__file__).parent))
from harness import Core, browser, watch_console

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/oex-nodes-gaps")
OUT.mkdir(parents=True, exist_ok=True)
EX = Path(tempfile.mkdtemp(prefix="oex-nodesgaps-ex-"))
n = 0
ops = {}


def op(net, type_, name, params=None, inputs=(), family=None, **extra):
    global n
    n += 1
    o = {"id": f"G{n}", "name": name, "type": type_, "family": family, "x": (len(net) % 8) * 160, "y": (len(net) // 8) * 130,
         "inputs": [ops[i]["id"] for i in inputs], "params": params or {}}
    o.update(extra)
    net.append(o)
    ops[name] = o
    return o


pic = []
for t, nm, p, ins in [
    ("constant", "red", {"color": "#ff0000", "alpha": 1}, ()),
    ("constant", "blue", {"color": "#0000ff", "alpha": 1}, ()),
    ("constant", "white", {"color": "#ffffff", "alpha": 1}, ()),
    ("constant", "black", {"color": "#000000", "alpha": 1}, ()),
    ("constant", "grey", {"color": "#808080", "alpha": 1}, ()),
    ("constant", "q", {"color": "#ffffff", "alpha": 0.25}, ()),
    ("constant", "map", {"color": "#898900", "alpha": 1}, ()),
    ("ramp", "ramph", {"kind": "horizontal", "a": "#000000", "b": "#ffffff"}, ()),
    ("ramp", "rampv", {"kind": "vertical", "a": "#000000", "b": "#ffffff"}, ()),
    ("channelmix", "cmix", {"rrow": [0, 0, 1], "brow": [1, 0, 0]}, ("red",)),
    ("rgbtohsv", "hsv", {}, ("red",)),
    ("hsvtorgb", "rgb", {}, ("hsv",)),
    ("functiontop", "inv", {"fn": "invert"}, ("white",)),
    ("screen", "scr", {}, ("grey", "grey")),
    ("inside", "ins", {}, ("red", "q")),
    ("layermix", "lmix", {"mode1": "add"}, ("red", "blue")),
    ("posterize", "post", {"levels": 2}, ("grey",)),
    ("convolve", "conv", {"kernel": "outline"}, ("grey",)),
    ("remap", "rmp", {"maskalpha": False}, ("ramph", "map")),
    ("linetop", "line", {"from": [0, 0.5], "to": [1, 0.5], "width": 14, "soft": 0}, ()),
    ("polygontop", "poly", {"sides": 6, "radius": 0.6}, ()),
    ("corners", "four", {}, ()),
    ("projection", "dome", {"mode": "eq2fish"}, ("rampv",)),
    ("glslmulti", "multi", {"a": "void mainImage(out vec4 c, vec2 p){ c = vec4(0.3, 0.0, 0.0, 1.0); }",
                            "image": "void mainImage(out vec4 c, vec2 p){ c = vec4(texture2D(BufferA, p / iResolution.xy).rgb * 2.0, 1.0); }"}, ()),
    ("timemachine", "tm", {"length": 8}, ("red", "black")),
    ("opticalflow", "flow", {}, ("red",)),
    ("vignette", "vig", {"size": 0.5, "soft": 0.3}, ("white",)),
    ("pixelate", "pix", {"size": 8}, ("ramph",)),
    ("patterntop", "pat", {}, ()),
    ("cellstop", "cells", {}, ()),
    ("polygontop", "disc", {"sides": 48, "radius": 0.25, "center": [0.5, 0.5]}, ()),
]:
    op(pic, t, nm, p, ins, family="TOP")
reads = ["cmix", "hsv", "rgb", "inv", "scr", "ins", "lmix", "post", "conv", "rmp", "line", "poly", "four", "dome", "multi", "tm", "flow", "vig", "pix", "pat", "cells"]
for name in reads:
    op(pic, "topto", f"to_{name}", {"top": name, "across": 3, "down": 3, "channels": "rgba"}, family="CHOP")
op(pic, "blobtrack", "blobs", {"threshold": 0.5, "size": 128}, ("disc",), family="CHOP")
op(pic, "handtrack", "hands", {"rate": 5, "size": 256}, ("white",), family="CHOP")
ops["red"]["flags"] = {"display": True}

pops = []
op(pops, "pointgen", "pg", {"shape": "sphere", "count": 1000}, family="POP")
op(pops, "noisepop", "noise", {"amp": [0.1, 0.1, 0.1]}, ("pg",), family="POP")
op(pops, "colorpop", "col", {"by": "height", "ramp": "rainbow"}, ("noise",), family="POP")
op(pops, "particlepop", "parts", {"max": 5000, "rate": 20000, "life": 2}, ("col",), family="POP")
op(pops, "flockpop", "flock", {"count": 64}, family="POP")
op(pops, "trailpop", "trail", {"length": 8}, ("pg",), family="POP")
op(pops, "mergepop", "merged", {}, ("pg", "flock"), family="POP")
op(pops, "glslpop", "glsl", {}, ("pg",), family="POP")
op(pops, "constant", "redtex", {"color": "#ff0000"}, family="TOP")
op(pops, "lookuptexpop", "look", {"top": "redtex"}, ("pg",), family="POP")
for nm in ("pg", "noise", "parts", "flock", "trail", "merged", "glsl", "look"):
    op(pops, "poptochop", f"c_{nm}", {"pop": nm}, family="CHOP")
op(pops, "poptosop", "back", {"pop": "look", "max": 100}, family="SOP")
op(pops, "sopto", "back_c", {"sop": "back"}, family="CHOP")
op(pops, "geo", "geo1", {"popdraw": "sprites", "popsize": 6}, ("parts",), family="COMP")
op(pops, "cam", "cam1", {"t": [0, 0, 4]}, family="COMP")
op(pops, "render", "render1", {"camera": "cam1"}, family="TOP", flags={"display": True})
op(pops, "topto", "to_render", {"top": "render1", "across": 1, "down": 1, "channels": "rgba"}, family="CHOP")

snd = []
op(snd, "audiooscillator", "osc", {"wave": "sine", "freq": 1000, "amp": 0.5}, family="CHOP")
op(snd, "audiospectrum", "spec", {"bins": 64, "log": False, "smooth": 0}, ("osc",), family="CHOP")
op(snd, "audiodeviceout", "out", {"volume": 0.05}, ("spec",), family="CHOP")
op(snd, "animation", "anim1", {"length": 2, "clock": "own"}, family="COMP",
   anim={"channels": [{"name": "x", "keys": [{"t": 0, "v": 0, "ease": "linear"}, {"t": 2, "v": 10, "ease": "linear"}]}]})
op(snd, "constant", "bg", {"color": "#102030"}, family="TOP", flags={"display": True})

doc = {
    "format": "openexhibit", "version": 2, "id": "Xnodesgaps", "title": "Nodes gaps", "languages": ["en"], "assets": {},
    "screens": [{"id": "D1", "name": "Main", "width": 1280, "height": 720, "start": "S1", "idleSeconds": 0}],
    "scenes": [{"id": "S1", "name": "Show", "width": 1280, "height": 720, "background": "#000000", "transition": {"type": "cut", "duration": 0}, "layers": []}],
    "variables": [], "rules": [], "timelines": [], "devices": [], "audience": {"decks": []},
    "installation": {"template": "Kiosk", "nodes": [{"id": "pc1", "name": "PC"}], "surfaces": [], "viewer": [0, 1.6, 0], "outputs": []},
    "settings": {"idleSeconds": 0, "autoplay": "", "hideCursor": False}, "plugins": [], "extensions": {},
    "networks": [
        {"id": "NT", "name": "Pictures", "resolution": [64, 36], "ops": pic},
        {"id": "NP", "name": "Points", "resolution": [160, 90], "ops": pops},
        {"id": "NS", "name": "Sound and keys", "resolution": [64, 36], "ops": snd},
    ],
}
(EX / "exhibit.json").write_text(json.dumps(doc))


seen = []


def wait(fn, seconds=20, step=0.3):
    """Calls fn until it returns something true; on timeout reports the last value tp() read."""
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
    raise AssertionError(f"timed out; last: {last}; last read: {seen[-1] if seen else None}")


errors = []
core = Core(exhibit=EX, mode="serve", port=8916, monitors="1280x720")
close = lambda a, b, tol=0.04: abs(a - b) <= tol
try:
    with sync_playwright() as p:
        b = browser(p)
        page = b.new_page(viewport={"width": 1600, "height": 1000})
        watch_console(page, errors)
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
            seen.append(txt)
            if txt.startswith("✗"):
                raise AssertionError(f"{code}: {txt}")
            return json.loads(txt) if parse else txt

        # ---------------------------------------------------------------- pictures
        show("NT")
        time.sleep(2.0)
        got = wait(lambda: (lambda r: r if all(len(v[0]) == 9 for v in r.values()) else None)(
            tp("JSON.stringify(Object.fromEntries(%s.map((n) => [n, ['r','g','b','a'].map((c) => op('to_' + n).samples(c))])))" % json.dumps(reads))), 30)
        mid = lambda nm: [got[nm][k][4] for k in range(4)]
        print("pictures:", {k: [round(x, 3) for x in mid(k)] for k in reads})
        assert [round(x, 2) for x in mid("cmix")] == [0, 0, 1, 1], mid("cmix")
        assert close(mid("hsv")[0], 0) and close(mid("hsv")[1], 1) and close(mid("hsv")[2], 1), mid("hsv")
        assert [round(x, 2) for x in mid("rgb")][:3] == [1, 0, 0], mid("rgb")
        assert [round(x, 2) for x in mid("inv")] == [0, 0, 0, 1], mid("inv")
        assert close(mid("scr")[0], 1 - (1 - 0.2159) ** 2, 0.06), mid("scr")
        assert close(mid("ins")[0], 0.25) and close(mid("ins")[3], 0.25), mid("ins")
        assert [round(x, 2) for x in mid("lmix")][:3] == [1, 0, 1], mid("lmix")
        assert close(mid("conv")[0], 0, 0.02) and close(mid("conv")[3], 1), mid("conv")
        assert close(mid("rmp")[0], 0.25, 0.06), mid("rmp")
        assert mid("line")[0] > 0.9 and mid("poly")[0] > 0.9, (mid("line"), mid("poly"))
        assert got["line"][0][1] < 0.1, got["line"][0]  # each sample averages a third of the picture: the line edge is 1 px of 12
        assert mid("four")[0] > 0.1 and mid("four")[2] > 0.1, mid("four")
        assert mid("dome")[0] > 0.6, mid("dome")
        assert close(mid("multi")[0], 0.6, 0.03) and close(mid("multi")[1], 0, 0.02), mid("multi")
        assert [round(x, 2) for x in mid("tm")][:3] == [1, 0, 0], mid("tm")
        assert close(mid("flow")[0], 0.5) and close(mid("flow")[1], 0.5), mid("flow")
        assert mid("vig")[0] > 0.8 and got["vig"][0][0] < 0.1, got["vig"][0]
        assert got["pix"][0][0] < got["pix"][0][2], got["pix"][0]
        blobs = wait(lambda: (lambda c: c if c["count"] == 1 else None)(tp("JSON.stringify({count: op('blobs').chan('count'), x: op('blobs').chan('b1_x'), y: op('blobs').chan('b1_y')})")), 15)
        assert close(blobs["x"], 0.5, 0.03) and close(blobs["y"], 0.5, 0.03), blobs
        page.screenshot(path=str(OUT / "01-pictures.png"))
        # Hand tracking loads its model from the app's own files and finds no hands in white.
        hands = wait(lambda: (lambda r: r if r["ready"] else None)(tp(
            "JSON.stringify({ready: op('hands').chan('ready'), hands: op('hands').chan('hands')})")), 120, 1.0)
        print("hand track:", hands)
        assert hands["hands"] == 0, hands

        # ---------------------------------------------------------------- points
        show("NP")
        time.sleep(3.0)
        cnt = lambda nm: tp(f"op('c_{nm}').chan('count')")
        counts = {nm: cnt(nm) for nm in ("pg", "noise", "parts", "flock", "trail", "merged", "glsl", "look")}
        print("POP counts:", counts)
        assert counts["pg"] == 1000 and counts["noise"] == 1000 and counts["glsl"] == 1000 and counts["look"] == 1000, counts
        assert counts["parts"] > 1000, counts
        assert counts["flock"] == 64 and counts["merged"] == 1064 and counts["trail"] == 8000, counts
        assert close(tp("op('c_pg').chan('cx')"), 0, 0.05) and close(tp("op('c_pg').chan('maxy')"), 1, 0.05)
        assert tp("op('back_c').samples('tx').length") == 100
        lit = wait(lambda: (lambda v: v if v > 0.002 else None)(tp("op('to_render').chan('r') + op('to_render').chan('g') + op('to_render').chan('b')")), 15)
        print("rendered particles:", lit)
        page.screenshot(path=str(OUT / "02-points.png"))

        # ---------------------------------------------------------------- sound and keys
        show("NS")
        time.sleep(2.0)
        running = tp("op('out').chan('running')")
        if running:
            spec = wait(lambda: (lambda s: s if max(s) > 0.3 else None)(tp("JSON.stringify(op('spec').samples('spectrum'))")), 15)
            peak = spec.index(max(spec))
            print("spectrum peak band:", peak, "of", len(spec))
            assert peak in (2, 3), spec[:8]
            assert tp("op('spec').chan('level')") > 0.1
        else:
            print("audio context not running in this browser: spectrum not checked")
        x1 = tp("op('anim1').chan('x')")
        time.sleep(0.6)
        x2 = tp("op('anim1').chan('x')")
        assert x1 != x2 and 0 <= x1 <= 10 and 0 <= x2 <= 10, (x1, x2)
        # The key editor: select the Animation COMP, click on the graph to add a key, then drag it down.
        page.click(f".tile[data-op='{ops['anim1']['id']}']", position={"x": 30, "y": 10}, timeout=10000)
        page.wait_for_selector(".nkeys-graph")
        g = page.locator(".nkeys-graph").bounding_box()
        page.mouse.click(g["x"] + g["width"] * 0.5, g["y"] + g["height"] * 0.2)
        keys = wait(lambda: (lambda k: k if len(k) == 3 else None)(tp("JSON.stringify(op('anim1').keys('x'))")), 10)
        print("keys after a click:", keys)
        assert [k["t"] for k in keys] == sorted(k["t"] for k in keys) and close(keys[1]["t"], 1.0, 0.1), keys
        assert close(tp(f"op('anim1').valueAt('x', {keys[1]['t']})"), keys[1]["v"], 1e-3)
        page.mouse.move(g["x"] + g["width"] * 0.5, g["y"] + g["height"] * 0.2)
        page.mouse.down()
        page.mouse.move(g["x"] + g["width"] * 0.5, g["y"] + g["height"] * 0.5, steps=5)
        page.mouse.up()
        moved = wait(lambda: (lambda k: k if len(k) == 3 and k[1]["v"] < keys[1]["v"] - 1 else None)(tp("JSON.stringify(op('anim1').keys('x'))")), 10)
        print("keys after a drag:", moved)
        assert close(moved[1]["t"], keys[1]["t"], 0.05), moved
        tp("op('anim1').seek(0.5)", parse=False)
        page.screenshot(path=str(OUT / "03-keys.png"))

        # The hand tracker's own start-up log lines (glog info and warning levels) are not problems.
        errors = [e for e in errors if not re.match(r"warning: [IW]\d{4} ", e)]
        print("errors:", errors)
        assert not errors, errors
        print("nodes gaps flow OK")
except Exception:
    try:
        page.screenshot(path=str(OUT / "failed.png"))
    except Exception:
        pass
    raise
finally:
    core.stop()
