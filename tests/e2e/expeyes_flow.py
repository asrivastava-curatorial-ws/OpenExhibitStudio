"""ExpEYES: a circuit on the ExpEYES board in the simulator and on the simulated device, an
ExpEYES in Hardware, and an oscilloscope layer on a screen.

python3 tests/e2e/expeyes_flow.py [outdir]
"""
import sys, time
from pathlib import Path
from playwright.sync_api import sync_playwright
sys.path.insert(0, str(Path(__file__).parent))
from harness import Core, browser, watch_console

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/oex-expeyes-shots")
OUT.mkdir(parents=True, exist_ok=True)
errors = []
core = Core(mode="serve", port=8844)
try:
    # The core's simulated ExpEYES answers like the real one.
    r = core.api("/api/expeyes/capture", {"port": "sim", "channels": 2, "samples": 200, "tg": 20})
    assert len(r["t"]) == 200 and set(r["traces"]) == {"A1", "A2"}, r.keys()
    assert max(r["traces"]["A1"]) > 2.5, max(r["traces"]["A1"])
    r = core.api("/api/expeyes/set", {"port": "sim", "set": {"PV1": 1.5}})
    assert abs(core.api("/api/expeyes/read", {"port": "sim", "channels": ["A3"]})["values"]["A3"] - 1.5) < 0.02

    with sync_playwright() as p:
        b = browser(p)
        page = b.new_page(viewport={"width": 1600, "height": 1000})
        watch_console(page, errors)
        page.on("response", lambda r: errors.append(f"http {r.status}: {r.request.method} {r.url}") if r.status >= 400 else None)
        page.goto(core.url("/studio.html"))
        page.wait_for_selector("text=OpenExhibit Studio")
        page.click("text=＋ New exhibit")
        page.fill(".modal input[type=text]", "ExpEYES test")
        page.click(".modal button.card:has-text('Custom')")
        page.click(".modal button.primary:has-text('Create')")
        page.wait_for_selector(".rail button.active")

        # 1. A circuit on the ExpEYES board, in the simulator.
        page.click(".rail button:has-text('Circuits')")
        page.click("button:has-text('New circuit…')")
        page.select_option(".modal select", "expeyes")
        page.click(".modal button.card:has-text('set and measure a voltage')")
        page.wait_for_selector(".circ-blockly .blocklySvg", timeout=15000)
        page.click(".circ-zoom button[title='Show everything']")
        assert "problem" not in page.locator(".pill-btn").inner_text()
        page.click("button:has-text('▶ Simulate')")
        page.click(".console-tabs button:has-text('Serial monitor')")
        page.wait_for_selector(".serial .line:has-text('V → A3')", timeout=6000)
        time.sleep(1.2)
        lines = page.locator(".serial .line.print").all_inner_texts()
        page.screenshot(path=str(OUT / "01-sim.png"))
        assert any(l.startswith("PV1 -2 V → A3 -2") or l.startswith("PV1 -2.5 V → A3 -2.5") for l in lines), lines
        page.click("button:has-text('■ Stop')")

        # 2. The same program on the core's simulated ExpEYES.
        page.click("button:has-text('Run on ExpEYES…')")
        page.select_option(".modal select", "sim")
        page.click(".modal button.primary:has-text('Start')")
        page.wait_for_selector(".pill.green:has-text('live test'), .pill.green:has-text('GPIO'), .pill.green", timeout=5000)
        time.sleep(2.0)
        lines = page.locator(".serial .line.print").all_inner_texts()
        page.screenshot(path=str(OUT / "02-device.png"))
        assert any("→ A3" in l for l in lines), lines
        page.click("button:has-text('■ Stop test')")

        # 3. An ExpEYES in Hardware, on the simulated port.
        page.click(".rail button:has-text('Hardware')")
        page.click("button:has-text('＋ Device')")
        page.click(".modal button.card:has-text('ExpEYES-17 science lab')")
        time.sleep(0.5)
        page.locator("input[placeholder^='/dev/ttyACM0, COM3 or sim']").fill("sim")
        page.click("button:has-text('Connect on this computer')")
        time.sleep(2.0)
        page.screenshot(path=str(OUT / "03-hardware.png"))

        # 4. An oscilloscope on a screen.
        page.click(".rail button:has-text('Screens')")
        page.click("text=＋ Add layer")
        page.click("button:has-text('Oscilloscope (ExpEYES)')")
        time.sleep(0.5)
        dev = page.locator("label.field:has(> span:text-is('ExpEYES')) select")
        dev.select_option(label="ExpEYES-17 science lab")
        time.sleep(2.5)
        page.screenshot(path=str(OUT / "04-scope.png"))
finally:
    core.stop()

errors = [e for e in errors if "favicon" not in e]
print("errors:", errors)
sys.exit(1 if errors else 0)
