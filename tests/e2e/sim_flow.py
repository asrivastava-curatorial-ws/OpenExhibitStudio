"""Simulation packs (the Simulatorium pack format) in an exhibit, on a copy of 20-welcome-kiosk:

* two packs imported from their folders (each becomes one .simpack): the oscillation lab (2D canvas, controls,
  read-outs, bar, annunciator, table, card, plots, three guided experiments, two scenes, pages, the store and the
  exhibit bridge) and planet orbits (three.js with orbit controls and labels, a console with chips, YAML presets);
* Studio: the Simulations tab shows the packs with their pictures; a Simulation layer's fields offer the packs,
  their scenes and Simulatorium's own simulations;
* the kiosk: the title screen, the picture and plots move, sliders change the model, the timed period reaches
  the exhibit's variables, a guided experiment run to the end raises an event a rule counts, the pages open, the
  store keeps a count across a restart from a rule, the frame cannot reach the network; the 3D pack draws and
  its console runs typed and tapped commands, and its back button runs the layer's actions; a Simulatorium
  Player (a stand-in page) is shown with its options.

python3 tests/e2e/sim_flow.py [outdir]
"""
import sys, time, json, tempfile
from pathlib import Path
from playwright.sync_api import sync_playwright
sys.path.insert(0, str(Path(__file__).parent))
from harness import Core, browser, watch_console

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/oex-sim-e2e")
OUT.mkdir(parents=True, exist_ok=True)
ROOT = Path(__file__).resolve().parents[2]
EX = ROOT / "public/examples/20-welcome-kiosk"
PACKS = ROOT / "scripts/simpacks"
doc = json.loads((EX / "exhibit.json").read_text())


def wait(fn, seconds=15, step=0.25, page=None):
    end = time.time() + seconds
    last = None
    while time.time() < end:
        try:
            for p in (page if isinstance(page, list) else [page] if page else []):
                p.evaluate("1")
            last = fn()
            if last:
                return last
        except Exception as e:  # noqa: BLE001
            last = e
        time.sleep(step)
    raise AssertionError(f"timed out; last: {last}")


# A stand-in for Simulatorium's browser build: its Player page shows what it was asked for.
fake = Path(tempfile.mkdtemp(prefix="oex-simulatorium-"))
(fake / "sims/demo").mkdir(parents=True)
(fake / "player.html").write_text("<!doctype html><title>player</title><body style='background:#123'><h1 id=q></h1>"
                                  "<script>document.getElementById('q').textContent = location.search;</script></body>")
(fake / "sims/order.json").write_text('["demo"]')
(fake / "sims/demo/simulation.json").write_text(json.dumps({"simulatorium": 1, "id": "demo", "name": "Demo plant", "version": "1.0.0", "entry": "main.js",
                                                            "scenes": [{"id": "small", "name": "Small"}, {"id": "large", "name": "Large"}]}))

errors = []
core = Core(exhibit=EX, mode="serve", port=8996, monitors="1920x1080")
try:
    work = Path(tempfile.mkdtemp(prefix="oex-sim-rw-")) / "exhibit"
    core.api("/api/project/save", {"doc": doc, "dir": str(work)})
    raw = core.api("/api/project/assets", {"paths": [str(PACKS / "oscillation-lab"), str(PACKS / "planet-orbits")]})["assets"]
    print("imported:", [(a["name"], a["kind"], a.get("sim", {}).get("name")) for a in raw])
    assert all(a["kind"] == "simpack" for a in raw), raw
    osc, orb = raw
    assert osc["sim"]["scenes"][1]["id"] == "pendulum" and orb["sim"]["uses"] == ["three"]
    doc = core.api("/api/project")["doc"]
    doc["assets"]["A-osc"] = {"id": "A-osc", **{k: osc[k] for k in ("name", "path", "kind", "sha256", "size", "sim")}}
    doc["assets"]["A-orb"] = {"id": "A-orb", **{k: orb[k] for k in ("name", "path", "kind", "sha256", "size", "sim")}}
    base = {"rotation": 0, "opacity": 1, "visible": True, "locked": False}
    defaults = {"scene": "", "chrome": True, "panel": "auto", "dock": "auto", "theme": "dark", "textScale": 1, "sound": False, "volume": 0.8, "idle": 0, "attract": True, "experiment": "", "bridge": True}

    def sim_scene(sid, name, source, extra=None):
        return {"id": sid, "name": name, "width": 1920, "height": 1080, "background": "#0d1117", "transition": {"type": "fade", "duration": 0.2},
                "layers": [{**base, "id": f"L-{sid}", "type": "sim", "name": name, "x": 0, "y": 0, "w": 1920, "h": 1080,
                            "props": {**defaults, "source": source, **(extra or {})}}]}
    welcome_id = doc["scenes"][0]["id"]
    orbits = sim_scene("S-orb", "Planet orbits", "pack:A-orb", {"attract": False, "back": {"en": "‹ Back"}})
    orbits["layers"][0]["actions"] = [{"type": "goto", "scene": welcome_id}]
    doc["scenes"] += [sim_scene("S-osc", "Oscillation lab", "pack:A-osc"), orbits,
                      sim_scene("S-sim", "Simulatorium demo", "simulatorium:demo", {"scene": "large", "idle": 120})]
    doc["variables"] += [{"name": "period", "value": 0}, {"name": "finished", "value": 0}]
    doc["rules"].append({"id": "R-done", "name": "Count finished experiments", "enabled": True, "when": {"type": "event", "name": "experiment-finish"},
                         "if": [], "do": [{"type": "add", "var": "finished", "value": {"value": 1}}]})
    # Saved as a new folder (with the packs), so that the show runs this version.
    core.api("/api/project/save", {"doc": doc, "dir": str(Path(tempfile.mkdtemp(prefix="oex-sim-rw2-")) / "exhibit")})
    screen = doc["screens"][0]["id"]
    vars_ = lambda: core.api("/api/session")["vars"]
    goto = lambda sid: core.api("/api/session/actions", {"actions": [{"type": "goto", "scene": sid, "screen": screen}]})

    with sync_playwright() as p:
        b = browser(p)
        ctx = b.new_context(viewport={"width": 1600, "height": 900})
        page = ctx.new_page()
        watch_console(page, errors)
        core.api("/api/simulatorium", {"folder": str(fake), "url": ""})

        # Studio: the packs and the layer's fields.
        page.goto(core.url("/studio.html"))
        page.click(".rail button:has-text('Media'):not([disabled])", timeout=30000)
        page.click(".tabs button:has-text('Simulations')")
        cards = page.locator(".card:has(button:has-text('Put on a screen'))")
        wait(lambda: cards.count() == 2, 10, page=page)
        wait(lambda: page.locator(".card img[src^='blob:']").count() == 2, 10, page=page)
        print("cards:", [c.split("\n")[0] for c in cards.all_inner_texts()])
        page.screenshot(path=str(OUT / "01-media.png"))
        page.click(".rail button:has-text('Screens')")
        page.click(".list .item:has-text('Oscillation lab')")
        page.locator(".list").nth(1).locator(".item:has-text('Oscillation lab') .grow").click()
        sel = page.locator("label.field:has(> span:text-is('Simulation')) select")
        sel.wait_for()
        wait(lambda: sel.locator("option").count() >= 4, 10, page=page)
        opts = sel.locator("option").all_inner_texts()
        print("simulation choices:", opts)
        assert any("Oscillation lab" in o for o in opts) and any("Planet orbits" in o for o in opts) and any("Demo plant (Simulatorium)" in o for o in opts), opts
        scene_opts = page.locator("label.field:has(> span:text-is('Scene')) select option").all_inner_texts()
        assert scene_opts == ["As it starts", "Mass on a spring", "Pendulum"], scene_opts
        page.screenshot(path=str(OUT / "02-inspector.png"))

        # The kiosk.
        k = ctx.new_page()
        watch_console(k, errors)
        k.set_viewport_size({"width": 1920, "height": 1080})
        k.goto(core.url("/runner.html?w=out-0"))
        k.wait_for_function("() => window.__engine && [...window.__engine.screens.values()].some((s) => s.scene)", timeout=40000)
        r = goto("S-osc")
        print("goto:", r, core.api("/api/session")["screens"])
        frame = k.frame_locator("iframe[src*='simframe']")
        try:
            frame.locator(".sr-attract").wait_for(timeout=20000)
        except Exception:
            k.screenshot(path=str(OUT / "03-fail.png"))
            print("frames:", [fr.url for fr in k.frames])
            for fr in k.frames:
                if "simframe" in fr.url:
                    print("frame html:", fr.evaluate("() => document.documentElement.outerHTML.slice(0, 1500)"))
            print("errors so far:", errors)
            raise
        k.screenshot(path=str(OUT / "03-title.png"))
        frame.locator(".sr-attract").click()
        frame.locator(".sr-ro:has-text('Swings')").wait_for()
        f = next(fr for fr in k.frames if "simframe" in fr.url)
        ro = lambda label: f.evaluate("(l) => [...document.querySelectorAll('.sr-ro')].find((e) => e.querySelector('.sr-ro-l').textContent === l)?.querySelector('.sr-ro-v').textContent", label)
        wait(lambda: (ro("Swings") or "0").isdigit() and int(ro("Swings")) >= 2, 15, page=k)
        print("timed period:", ro("Timed period"), "formula:", ro("Formula"))
        assert abs(float(ro("Timed period")) - 1.405) < 0.01, ro("Timed period")
        wait(lambda: abs(float(vars_().get("period") or 0) - 1.405) < 0.01, 10, page=k)
        print("exhibit variable period:", vars_().get("period"))
        # The CSP keeps the pack off the network.
        net = f.evaluate("() => fetch(location.origin + '/api/info').then(() => 'reached', () => 'blocked')")
        assert net == "blocked", net
        k.screenshot(path=str(OUT / "04-spring.png"))

        # Heavier mass: a longer period (the slider moved as a visitor would).
        mass = frame.locator(".sr-slider:has(.sr-label:text-is('Mass')) input")
        mass.fill("4")
        frame.locator("button:text-is('Let go')").click()
        wait(lambda: (ro("Swings") or "0").isdigit() and int(ro("Swings")) >= 2 and abs(float(ro("Timed period")) - 2.810) < 0.02, 20, page=k)
        print("4 kg period:", ro("Timed period"))

        # A guided experiment to the end: resonance.
        frame.locator("button.sr-barbtn:text-is('Experiments')").click()
        frame.locator(".sr-guide-item:has-text('Push at the right rhythm')").click()
        frame.locator(".sr-guide-card").wait_for()
        frame.locator(".sr-slider:has(.sr-label:text-is('Push')) input").fill("1")
        frame.locator(".sr-guide-text:has-text('push rhythm')").wait_for(timeout=10000)
        frame.locator(".sr-slider:has(.sr-label:text-is('Push rhythm')) input").fill("0.71")
        frame.locator(".sr-guide-outro").wait_for(timeout=40000)
        wait(lambda: vars_().get("finished") == 1, 10, page=k)
        print("resonance experiment finished; ann:", f.evaluate("() => document.querySelector('.sr-ann-tile.alarm, .sr-ann-tile.warn')?.textContent"))
        k.screenshot(path=str(OUT / "05-resonance.png"))
        frame.locator(".sr-guide-card button:text-is('Done')").click()

        # Pages, the pendulum scene, the plots have drawn.
        frame.locator("button.sr-barbtn:text-is('Science and sources')").click()
        frame.locator(".sr-sheet h1:text-is('The model')").wait_for()
        assert frame.locator(".sr-sheet table td:text-is('Jupiter')").count() == 1
        frame.locator(".sr-sheet-head button").click()
        frame.locator(".sr-seg button:text-is('Pendulum')").click()
        frame.locator(".sr-sec-head:text-is('Pendulum')").wait_for()
        wait(lambda: abs(float(ro("Formula")) - 2.006) < 0.002, 5, page=k)
        inked = f.evaluate("""() => [...document.querySelectorAll('.sr-plot canvas')].map((c) => {
            const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0;
            for (let i = 0; i < d.length; i += 16) if (d[i + 3] > 0) n++; return n; })""")
        print("plot pixels drawn:", inked)
        assert all(n > 200 for n in inked), inked
        k.screenshot(path=str(OUT / "06-pendulum.png"))

        # The store across a restart (a rule's media action starts it afresh).
        runs = lambda: json.loads(k.evaluate("() => localStorage.getItem(Object.keys(localStorage).find((x) => x.startsWith('oex.simstore.') && x.endsWith('.oscillation-lab')))") or "{}").get("runs")
        assert runs() == 1, runs()
        core.api("/api/session/actions", {"actions": [{"type": "media", "layer": "L-S-osc", "command": "restart"}]})
        wait(lambda: runs() == 2, 15, page=k)
        print("runs kept across a restart:", runs())

        # Planet orbits: three.js, a console with chips.
        goto("S-orb")
        orbit = k.frame_locator("iframe[src*='simframe']")
        orbit.locator(".sr-term").wait_for(timeout=20000)
        fo = next(fr for fr in k.frames if "simframe" in fr.url and fr != f)
        orbit.locator(".sr-chip:text-is('preset comet')").click()
        orbit.locator(".sr-t-ok:has-text('A comet')").wait_for()
        orbit.locator(".sr-term-line input").fill("speed 0.7")
        orbit.locator(".sr-term-line input").press("Enter")
        orbit.locator(".sr-t-ok:text-is('speed = 0.7')").wait_for()
        orbit.locator(".sr-term-line input").fill("distance 1")
        orbit.locator(".sr-term-line input").press("Enter")
        ro2 = lambda label: fo.evaluate("(l) => [...document.querySelectorAll('.sr-ro')].find((e) => e.querySelector('.sr-ro-l').textContent === l)?.querySelector('.sr-ro-v').textContent", label)
        wait(lambda: ro2("Stretch (e)") == "0.51" and ro2("Its year") == "0.54", 10, page=k)
        print("orbit: e", ro2("Stretch (e)"), "year", ro2("Its year"))
        time.sleep(1.5)
        k.screenshot(path=str(OUT / "07-orbits.png"))
        from PIL import Image
        im = Image.open(OUT / "07-orbits.png").convert("RGB")
        box = fo.evaluate("() => { const r = document.querySelector('.sr-stage').getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; }")
        fr_box = k.locator("iframe[src*='simframe']").bounding_box()
        crop = im.crop((int(fr_box["x"] + box[0]), int(fr_box["y"] + box[1]), int(fr_box["x"] + box[0] + box[2]), int(fr_box["y"] + box[1] + box[3])))
        colours = len(set(crop.resize((160, 90)).getdata()))
        print("3D stage colours:", colours)
        assert colours > 40, colours

        # The back button in the simulation's title bar runs the layer's actions.
        orbit.locator("button.sr-back:text-is('‹ Back')").click()
        wait(lambda: core.api("/api/session")["screens"][screen]["scene"] == welcome_id, 10, page=k)

        # Simulatorium's own Player (the stand-in), with its options.
        goto("S-sim")
        k.wait_for_selector("iframe[src*='/simulatorium/player.html']", timeout=15000)
        src = k.locator("iframe[src*='/simulatorium/player.html']").get_attribute("src")
        print("player:", src)
        assert "sim=demo" in src and "scene=large" in src and "kiosk=1" in src and "idle=120" in src, src
        k.frame_locator("iframe[src*='/simulatorium/player.html']").locator("#q:has-text('sim=demo')").wait_for()
        k.screenshot(path=str(OUT / "08-player.png"))
        b.close()
finally:
    core.stop()

# The pack's own try at the network is refused (on purpose, above); Simulatorium's Player is the user's app and
# runs with its own origin rights, as web interactives do.
bad = [e for e in errors if "favicon" not in e and "/api/info" not in e and "allow-scripts and allow-same-origin" not in e]
print("console errors:", bad)
assert not bad, bad
print("simulation packs flow OK")
