"""Circuits: starters, blocks, simulation with inputs, generated code, parts list and wiring
guide, a dial-driven servo, a light sequence, and editing parts on the canvas.

python3 tests/e2e/circuits_flow.py [outdir]
"""
import sys, time
from pathlib import Path
from playwright.sync_api import sync_playwright
sys.path.insert(0, str(Path(__file__).parent))
from harness import Core, browser, watch_console

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/oex-circuits-shots")
OUT.mkdir(parents=True, exist_ok=True)
errors = []
core = Core(mode="serve", port=8842)


def new_circuit(page, starter, board="uno"):
    page.click(".circ-toolbar button[title='New circuit']") if page.locator(".circ-toolbar").count() else page.click("button:has-text('New circuit…')")
    page.select_option(".modal select", board)
    page.click(f".modal button.card:has-text('{starter}')")
    page.wait_for_selector(".circ-canvas")
    time.sleep(1.0)


try:
    with sync_playwright() as p:
        b = browser(p)
        page = b.new_page(viewport={"width": 1600, "height": 1000})
        watch_console(page, errors)
        page.on("response", lambda r: errors.append(f"http {r.status}: {r.request.method} {r.url}") if r.status >= 400 else None)
        page.goto(core.url("/studio.html"))
        page.wait_for_selector("text=OpenExhibit Studio")
        page.click("text=＋ New exhibit")
        page.fill(".modal input[type=text]", "Circuits test")
        page.click(".modal button.card:has-text('Custom')")
        page.click(".modal button.primary:has-text('Create')")
        page.wait_for_selector(".rail button.active")
        page.click(".rail button:has-text('Circuits')")
        page.wait_for_selector("text=Electronics-only exhibits")

        # 1. Button, LED and buzzer from a starter, programmed with blocks.
        new_circuit(page, "Press for light and sound")
        page.wait_for_selector(".circ-blockly .blocklySvg", timeout=15000)
        page.click(".circ-zoom button[title='Show everything']")
        time.sleep(0.8)
        page.screenshot(path=str(OUT / "01-press-design.png"))
        pill = page.locator(".pill-btn").inner_text()
        assert "problem" not in pill, pill
        assert page.locator(".circ-blockly .blocklyDraggable").count() >= 5, page.locator(".circ-blockly .blocklyDraggable").count()

        page.click("button:has-text('▶ Simulate')")
        page.wait_for_selector(".pill.green:has-text('simulating')")
        page.click(".console-tabs button:has-text('Inputs')")
        btn = page.locator(".input-row:has-text('BUTTON1') button")
        btn.hover()
        page.mouse.down()
        time.sleep(0.6)
        glow = page.locator(".circ-canvas circle[filter='url(#circ-glow)']").count()
        page.screenshot(path=str(OUT / "02-pressed.png"))
        page.mouse.up()
        assert glow >= 1, "LED does not light while the button is pressed"
        time.sleep(0.5)
        glow_after = page.locator(".circ-canvas circle[filter='url(#circ-glow)']").count()
        assert glow_after == 0, f"LED still lit after release ({glow_after})"
        page.click(".console-tabs button:has-text('Serial monitor')")
        page.wait_for_selector(".serial .line.emit:has-text('pressed 1')", timeout=5000)
        page.click("button:has-text('■ Stop')")

        # Generated code, parts list and wiring guide.
        page.click("button:has-text('</> Code')")
        code = page.locator(".code-text").inner_text()
        assert "const int LED1 = 9;" in code and "edge(EV" in code, code[:400]
        page.screenshot(path=str(OUT / "03-code.png"))
        page.click("button:has-text('</> Code')")
        page.click("button:has-text('Parts list')")
        assert "Resistor 220" in page.locator(".modal").inner_text()
        page.click(".modal button.primary:has-text('Close')")
        page.click("button:has-text('Wiring guide')")
        guide = page.locator(".modal").inner_text()
        assert "Push LED1" in guide and "UNO R3 pin D9" in guide, guide[:500]
        page.click(".modal button.primary:has-text('Close')")

        # 2. A dial turns a servo.
        new_circuit(page, "Dial turns a servo")
        page.click(".circ-zoom button[title='Show everything']")
        page.click("button:has-text('▶ Simulate')")
        page.wait_for_selector(".pill.green:has-text('simulating')")
        page.click(".console-tabs button:has-text('Inputs')")
        time.sleep(0.6)
        slider = page.locator(".input-row:has-text('DIAL1') input[type=range]")
        slider.fill("80")
        time.sleep(1.0)
        txt = page.locator(".circ-canvas").inner_html()
        page.screenshot(path=str(OUT / "04-servo.png"))
        assert ">144°<" in txt, "servo did not turn to 144°"
        page.click("button:has-text('■ Stop')")

        # 3. A light sequence.
        new_circuit(page, "Traffic light")
        page.click(".circ-zoom button[title='Show everything']")
        assert page.locator(".seq-row").count() == 4, page.locator(".seq-row").count()
        page.click("button:has-text('▶ Simulate')")
        time.sleep(1.5)
        lit_red = page.locator(".circ-canvas circle[filter='url(#circ-glow)']").count()
        page.screenshot(path=str(OUT / "05-traffic.png"))
        assert lit_red >= 1, "no light in the sequence"
        page.click("button:has-text('■ Stop')")

        # 4. Editing: add, rotate and delete parts; an empty circuit on a Pico.
        new_circuit(page, "Empty", board="pico")
        page.click(".bin-item:has-text('Push button')")
        page.click(".bin-item:has-text('LED')")
        assert page.locator(".circ-part").count() == 2
        page.keyboard.press("r")
        time.sleep(0.3)
        page.screenshot(path=str(OUT / "06-pico.png"))
        page.keyboard.press("Delete")
        assert page.locator(".circ-part").count() == 1
        page.click("button:has-text('Upload…')")
        assert "MicroPython" in page.locator(".modal").inner_text()
        page.click(".modal button:has-text('Close')")
        page.select_option(".circ-pane .pane-head select", "flow")
        page.click(".flow-add:has-text('When pressed')")
        page.click(".flow-add:has-text('Turn on / off')")
        assert page.locator(".flow-node").count() == 2
        page.screenshot(path=str(OUT / "07-flow.png"))
finally:
    core.stop()

errors = [e for e in errors if "favicon" not in e]
print("errors:", errors)
sys.exit(1 if errors else 0)
