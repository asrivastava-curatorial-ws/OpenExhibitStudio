"""Mixer: composition, clips from the browser, launching clips and columns, effects, tempo,
live values across pages, mappings learned from OSC, a mixer layer on a screen.

python3 tests/e2e/mixer_flow.py [outdir]
"""
import sys, time, json, socket, struct
from pathlib import Path
from playwright.sync_api import sync_playwright
sys.path.insert(0, str(Path(__file__).parent))
from harness import Core, browser, watch_console

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/oex-mixer-shots")
OUT.mkdir(parents=True, exist_ok=True)
errors = []


def osc(port, addr, *args):
    """Minimal OSC message sender (floats and ints)."""
    def pad(b):
        return b + b"\0" * (4 - len(b) % 4)
    tags = "," + "".join("f" if isinstance(a, float) else "i" for a in args)
    data = pad(addr.encode()) + pad(tags.encode())
    for a in args:
        data += struct.pack(">f", a) if isinstance(a, float) else struct.pack(">i", a)
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    s.sendto(data, ("127.0.0.1", port))
    s.close()


def drag(page, source, target):
    page.drag_and_drop(source, target)
    time.sleep(0.3)


core = Core(mode="serve", port=8821)
try:
    with sync_playwright() as p:
        b = browser(p)
        page = b.new_page(viewport={"width": 1600, "height": 1000})
        watch_console(page, errors)
        page.on("response", lambda r: errors.append(f"http {r.status}: {r.request.method} {r.url}") if r.status >= 400 else None)
        page.goto(core.url("/studio.html"))
        page.wait_for_selector("text=OpenExhibit Studio")
        page.click("text=＋ New exhibit")
        page.fill(".modal input[type=text]", "Mixer test")
        page.click(".modal button.card:has-text('Custom')")
        page.click(".modal button.primary:has-text('Create')")
        page.wait_for_selector(".rail button.active")
        page.click(".rail button:has-text('Mixer')")
        page.click("text=Create a composition")
        page.wait_for_selector(".mix-grid .cell")
        page.click(".browser .tabs button:has-text('Sources')")
        # Rows are top layer first: row 0 = layer 3.
        cells = lambda row: page.locator(".mix-grid tbody tr").nth(row).locator(".cell")
        drag(page, ".browser .bitem:has-text('Plasma')", ".mix-grid tbody tr:nth-child(3) td:nth-child(2) .cell")
        drag(page, ".browser .bitem:has-text('Tunnel')", ".mix-grid tbody tr:nth-child(3) td:nth-child(3) .cell")
        drag(page, ".browser .bitem:has-text('Polygon')", ".mix-grid tbody tr:nth-child(2) td:nth-child(2) .cell")
        drag(page, ".browser .bitem:has-text('Text')", ".mix-grid tbody tr:nth-child(1) td:nth-child(3) .cell")
        assert page.locator(".mix-grid .cell:not(.empty)").count() == 4, "four clips"
        page.screenshot(path=str(OUT / "01-clips.png"))
        # Launch the plasma clip (layer 1, column 1).
        page.locator(".mix-grid tbody tr:nth-child(3) td:nth-child(2) .cell").click()
        time.sleep(1.2)
        st = core.api("/api/live")["params"]
        plays = {k: v for k, v in st.items() if k.endswith(".play")}
        assert len(plays) == 1 and list(plays.values())[0]["clip"], plays
        page.screenshot(path=str(OUT / "02-launched.png"))
        # Column 2: tunnel on layer 1, text on layer 3; layer 2 is cleared (column clears).
        page.locator(".colhead").nth(1).click()
        time.sleep(1.0)
        st = core.api("/api/live")["params"]
        plays = {k: v.get("clip") for k, v in st.items() if k.endswith(".play")}
        assert sum(1 for v in plays.values() if v) == 2, plays
        page.screenshot(path=str(OUT / "03-column.png"))
        # Effect on the selected clip: drag Kaleidoscope into the clip panel.
        page.locator(".mix-grid tbody tr:nth-child(3) td:nth-child(3) .cell").click()
        page.click(".browser .tabs button:has-text('Effects')")
        drag(page, ".browser .bitem:has-text('Kaleidoscope')", ".fxdrop")
        assert page.locator(".fxbox:has-text('Kaleidoscope')").count() == 1
        time.sleep(0.8)
        page.screenshot(path=str(OUT / "04-effect.png"))
        # Tempo: set 90 bpm, then tap twice 500 ms apart = 120 bpm.
        page.fill(".bpm input", "90")
        page.press(".bpm input", "Enter")
        time.sleep(0.5)
        comp = core.api("/api/project")["doc"]
        bpm_key = [k for k in core.api("/api/live")["params"] if k.endswith(".bpm")]
        assert bpm_key and abs(core.api("/api/live")["params"][bpm_key[0]]["bpm"] - 90) < 0.01, bpm_key
        # Tap tempo from the page moves the downbeat; exact tempo from taps is checked through the API
        # (software rendering makes page timers too slow for tapping in time here).
        at0 = core.api("/api/live")["params"][bpm_key[0]]["at"]
        page.click(".bpm button:has-text('TAP')")
        time.sleep(0.4)
        assert core.api("/api/live")["params"][bpm_key[0]]["at"] != at0
        cid = bpm_key[0].split(".")[0]
        time.sleep(2.2)
        for _ in range(3):
            core.api("/api/live/act", {"actions": [{"type": "mixer", "comp": cid, "op": "tap"}], "value": 1})
            time.sleep(0.5)
        bpm = core.api("/api/live")["params"][bpm_key[0]]["bpm"]
        assert 110 < bpm < 125, bpm
        # Crossfader as a live value seen by another page.
        other = b.new_page(viewport={"width": 1200, "height": 800})
        watch_console(other, errors)
        other.goto(core.url("/studio.html"))
        other.wait_for_selector(".rail")
        page.locator(".xfader .track").click(position={"x": 5, "y": 8})
        time.sleep(0.5)
        xf = [v for k, v in core.api("/api/live")["params"].items() if k.endswith(".xfade")]
        assert xf and xf[0] < 0.2, xf
        # Learn an OSC mapping for the master fader, then move it by OSC.
        page.click("button:has-text('🎹 Map')")
        page.locator(".mix-top .learnable:has(.fader)").nth(1).click()
        page.wait_for_selector("button:has-text('Move a control for: Master')", timeout=30000)
        osc(7000, "/fader/master", 0.25)
        page.wait_for_selector("button:has-text('Mapping: click a control')", timeout=30000)
        page.keyboard.press("Escape")
        # The mapping reaches the core with the edited document (debounced), then OSC moves the fader.
        time.sleep(1.5)
        osc(7000, "/fader/master", 0.5)
        time.sleep(1.0)
        master = [v for k, v in core.api("/api/live")["params"].items() if k.endswith(".opacity")]
        assert master and abs(master[0] - 0.5) < 0.01, master
        # Built-in OSC: /oex/mixer/launch 2 1 plays layer 2 column 1 (the polygon).
        osc(7000, "/oex/mixer/launch", 2, 1)
        time.sleep(0.6)
        plays = {k: v.get("clip") for k, v in core.api("/api/live")["params"].items() if k.endswith(".play")}
        assert sum(1 for v in plays.values() if v) == 3, plays
        page.screenshot(path=str(OUT / "05-mapped.png"))
        # Show on a screen, then Try it shows the composition through a scene layer.
        page.click("button:has-text('Show on a screen')")
        page.click(".modal button.primary:has-text('Add')")
        time.sleep(0.5)
        page.click(".rail button:has-text('Screens')")
        time.sleep(1.5)
        page.screenshot(path=str(OUT / "06-screens.png"))
        b.close()
finally:
    core.stop()
print("errors:", json.dumps(errors, indent=1))
sys.exit(1 if errors else 0)
