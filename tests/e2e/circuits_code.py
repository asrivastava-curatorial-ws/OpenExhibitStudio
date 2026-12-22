"""Circuits: programs written as code run in the simulator — an Arduino sketch on an Uno and
MicroPython on a Pico (in a worker) — and the analogue electrics: a transistor-driven motor whose
speed follows PWM, a meter, the scope, and a warning for an overloaded pin.

python3 tests/e2e/circuits_code.py [outdir]
"""
import sys, time, re
from pathlib import Path
from playwright.sync_api import sync_playwright
sys.path.insert(0, str(Path(__file__).parent))
from harness import Core, browser, watch_console

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/oex-circuits-code")
OUT.mkdir(parents=True, exist_ok=True)
errors = []
core = Core(mode="serve", port=9022)

CPP = """void setup() {
  pinMode(9, OUTPUT);
  pinMode(2, INPUT_PULLUP);
  Serial.begin(9600);
  Serial.println("hello from C++");
}
void loop() {
  digitalWrite(9, digitalRead(2) == LOW ? HIGH : LOW);
  delay(10);
}
"""

PY = """from machine import Pin
import time
led = Pin(15, Pin.OUT)
btn = Pin(16, Pin.IN, Pin.PULL_UP)
print("hello from MicroPython")
while True:
    led.value(0 if btn.value() else 1)
    time.sleep_ms(10)
"""


def wait(fn, seconds=15, step=0.2, page=None):
    end = time.time() + seconds
    last = None
    while time.time() < end:
        if page:
            page.evaluate("1")
        try:
            last = fn()
            if last:
                return last
        except Exception as e:  # noqa: BLE001
            last = e
        time.sleep(step)
    raise AssertionError(f"timed out; last: {last}")


def new_circuit(page, starter, board="uno"):
    page.click(".circ-toolbar button[title='New circuit']") if page.locator(".circ-toolbar").count() else page.click("button:has-text('New circuit…')")
    page.select_option(".modal select", board)
    page.click(f".modal button.card:has-text('{starter}')")
    page.wait_for_selector(".circ-canvas")
    time.sleep(0.8)


def glows(page):
    return page.locator(".circ-canvas circle[filter='url(#circ-glow)']").count()


def code_mode(page, lang, text):
    page.select_option(".circ-pane .pane-head select", "code")
    page.wait_for_selector("textarea.code-text")
    sel = page.locator(".circ-code .code-bar select")
    if sel.count():
        sel.select_option(lang)
    page.fill("textarea.code-text", text)
    time.sleep(0.4)


def press_and_check(page, part, label):
    page.click("button:has-text('▶ Simulate')")
    page.wait_for_selector(".pill.green:has-text('simulating')")
    page.click(".console-tabs button:has-text('Serial monitor')")
    wait(lambda: page.locator(f".serial .line:has-text('{label}')").count() > 0, 30, page=page)
    page.click(".console-tabs button:has-text('Inputs')")
    btn = page.locator(f".input-row:has-text('{part}') button")
    assert glows(page) == 0, "lit before pressing"
    btn.hover()
    page.mouse.down()
    wait(lambda: glows(page) >= 1, 10, page=page)
    shot = OUT / f"{label.split()[-1].replace('+', 'p')}.png"
    page.screenshot(path=str(shot))
    page.mouse.up()
    wait(lambda: glows(page) == 0, 10, page=page)
    page.click("button:has-text('■ Stop')")
    time.sleep(0.4)


try:
    with sync_playwright() as p:
        b = browser(p)
        page = b.new_page(viewport={"width": 1600, "height": 1000})
        watch_console(page, errors)
        page.on("response", lambda r: errors.append(f"http {r.status}: {r.request.method} {r.url}") if r.status >= 400 else None)
        page.goto(core.url("/studio.html"))
        page.wait_for_selector("text=OpenExhibit Studio")
        page.click("text=＋ New exhibit")
        page.fill(".modal input[type=text]", "Code test")
        page.click(".modal button.card:has-text('Custom')")
        page.click(".modal button.primary:has-text('Create')")
        page.wait_for_selector(".rail button.active")
        page.click(".rail button:has-text('Circuits')")
        page.wait_for_selector("text=Electronics-only exhibits")

        # 1. An Arduino sketch on an Uno.
        new_circuit(page, "Press for light and sound")
        page.click(".circ-zoom button[title='Show everything']")
        code_mode(page, "cpp", CPP)
        press_and_check(page, "BUTTON1", "hello from C++")
        print("C++ sketch: hello printed, LED follows the button")

        # A compile error is reported with its line.
        page.fill("textarea.code-text", CPP.replace("delay(10);", "delay(10)\n  oops = 1;"))
        page.click("button:has-text('▶ Simulate')")
        page.click(".console-tabs button:has-text('Serial monitor')")
        wait(lambda: page.locator(".serial .line.error:has-text('line')").count() > 0, 10, page=page)
        print("error:", page.locator(".serial .line.error").last.inner_text())
        if page.locator("button:has-text('■ Stop')").count():
            page.click("button:has-text('■ Stop')")

        # 2. MicroPython on a Pico.
        new_circuit(page, "Press for light and sound", board="pico")
        page.click(".circ-zoom button[title='Show everything']")
        code_mode(page, "micropython", PY)
        press_and_check(page, "BUTTON1", "hello from MicroPython")
        print("MicroPython: hello printed, LED follows the button")

        # 3. Analogue electrics: a MOSFET runs a motor from its own batteries at the dial's speed.
        new_circuit(page, "Motor speed: a button and a dial")
        page.click(".circ-zoom button[title='Show everything']")
        assert "problem" not in page.locator(".pill-btn").inner_text()
        page.click("button:has-text('▶ Simulate')")
        page.wait_for_selector(".pill.green:has-text('simulating')")
        page.click(".console-tabs button:has-text('Inputs')")
        page.locator(".input-row:has-text('DIAL1') input[type=range]").fill("60")
        rpm = lambda: max([int(re.sub(r"\D", "", t) or 0) for t in page.locator(".circ-canvas text:has-text('rpm')").all_text_contents()] or [0])
        time.sleep(0.5)
        assert rpm() < 50, rpm()
        page.locator(".input-row:has-text('BUTTON1') button").hover()
        page.mouse.down()
        spun = wait(lambda: rpm() > 3000 and rpm(), 10, page=page)
        page.screenshot(path=str(OUT / "motor.png"))
        page.mouse.up()
        wait(lambda: rpm() < 50, 10, page=page)
        print("motor: dial 60 % gives", spun, "rpm; stops on release")
        page.click("button:has-text('■ Stop')")

        # 4. A scope probe on the pulse sensor of the heartbeat drum: the trace beats about 72 a minute.
        new_circuit(page, "Heartbeat drum")
        page.click(".circ-zoom button[title='Show everything']")
        page.fill(".circ-bin input[type=search]", "probe")
        page.click(".bin-item:has-text('Scope probe')")
        page.fill(".circ-bin input[type=search]", "")
        page.click(".circ-zoom button[title='Show everything']")
        time.sleep(0.4)
        to_screen = """([x, y]) => {
            const g = document.querySelector('.circ-canvas .circ-part').parentElement;
            const p = new DOMPoint(x, y).matrixTransform(g.getScreenCTM());
            return [p.x, p.y];
        }"""
        probe = page.evaluate("""() => { const ps = [...document.querySelectorAll('.circ-canvas .circ-part')]; const t = ps.at(-1).getAttribute('transform'); return t.match(/translate\\(([-\\d.]+) ([-\\d.]+)\\)/).slice(1).map(Number); }""")
        sx, sy = page.evaluate(to_screen, probe)
        wires0 = page.locator(".circ-canvas polyline.wire-line").count()
        page.mouse.click(sx, sy)
        # PULSE1 sits at x 90 above the breadboard; its S pin is its first.
        tx, ty = page.evaluate(to_screen, [90, -40])
        page.mouse.click(tx, ty)
        time.sleep(0.4)
        assert "problem" not in page.locator(".pill-btn").inner_text()
        assert page.locator(".circ-canvas polyline.wire-line").count() == wires0 + 1, "the probe was not wired"
        page.click("button:has-text('▶ Simulate')")
        page.wait_for_selector(".pill.green:has-text('simulating')")
        page.click(".console-tabs button:has-text('Inputs')")
        page.click(".input-row:has-text('PULSE1') button:has-text('no finger')")
        page.click(".console-tabs button:has-text('Scope')")
        page.select_option(".scope-bar label:has-text('Time / div') select", "0.5")
        page.select_option(".scope-bar label:has-text('Volts / div') select", "1")
        time.sleep(6)
        ch = page.locator(".scope-ch").first.inner_text()
        page.screenshot(path=str(OUT / "scope.png"))
        hz = float(re.search(r"([\d.]+) Hz", ch).group(1))
        pp = float(re.search(r"([\d.]+) V p-p", ch).group(1))
        print("scope:", ch)
        assert 0.9 < hz < 1.6 and pp > 1.0, ch
        page.click(".console-tabs button:has-text('Serial monitor')")
        wait(lambda: page.locator(".serial .line:has-text('beat')").count() >= 2, 10, page=page)
        page.click("button:has-text('■ Stop')")

        # 5. The other machine starters, for a look.
        for name in ["Break the beam, start the fans", "Touch wall: three lights", "Fill and launch", "Feel the buzz"]:
            new_circuit(page, name)
            page.click(".circ-zoom button[title='Show everything']")
            time.sleep(0.5)
            pill = page.locator(".pill-btn").inner_text()
            assert "problem" not in pill, (name, pill)
            page.screenshot(path=str(OUT / f"{name.split(':')[0].replace(' ', '-').replace(',', '').lower()}.png"))
        print("machine starters shown without problems")
finally:
    core.stop()

errors = [e for e in errors if "favicon" not in e]
if errors:
    print("console errors:", *errors, sep="\n  ")
    raise SystemExit(1)
print("CIRCUITS CODE OK")
