"""The 34-machine-hall example: its circuits open in Circuits without problems, and simulated machines
reach the exhibit's rules — breaking the wind tunnel's beam counts a fan run, the heartbeat drum counts
beats — so the scoreboard's variables change.

python3 tests/e2e/machine_hall.py [outdir]
"""
import sys, time
from pathlib import Path
from playwright.sync_api import sync_playwright
sys.path.insert(0, str(Path(__file__).parent))
from harness import Core, browser, watch_console

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/oex-machine-hall")
OUT.mkdir(parents=True, exist_ok=True)
EX = Path(__file__).resolve().parents[2] / "public/examples/34-machine-hall"
errors = []
core = Core(exhibit=EX, mode="serve", port=9023)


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


def var(name):
    return core.api("/api/session").get("vars", {}).get(name)


try:
    with sync_playwright() as p:
        b = browser(p)
        page = b.new_page(viewport={"width": 1600, "height": 1000})
        watch_console(page, errors)
        page.goto(core.url("/studio.html"))
        page.click(".rail button:has-text('Circuits'):not([disabled])", timeout=30000)
        page.wait_for_selector(".circ-canvas")
        names = page.locator(".circ-toolbar select").first.locator("option").all_text_contents()
        assert names == ["Spinning table", "Wind tunnel", "Touch wall", "Heartbeat drum", "Air rocket", "Buzz seat"], names
        for n in names:
            page.locator(".circ-toolbar select").first.select_option(label=n)
            time.sleep(0.6)
            pill = page.locator(".pill-btn").inner_text()
            assert "problem" not in pill, (n, pill)
        print("circuits:", names)

        # The wind tunnel: break the beam; the fans run and the exhibit counts it.
        page.locator(".circ-toolbar select").first.select_option(label="Wind tunnel")
        page.click(".circ-zoom button[title='Show everything']")
        before = var("fanRuns") or 0
        page.click("button:has-text('▶ Simulate')")
        page.wait_for_selector(".pill.green:has-text('simulating')")
        page.click(".console-tabs button:has-text('Inputs')")
        page.click(".input-row:has-text('BEAM1') button:has-text('beam clear')")
        runs = wait(lambda: (var("fanRuns") or 0) > before and var("fanRuns"), 10, page=page)
        time.sleep(1.0)
        page.screenshot(path=str(OUT / "wind-tunnel.png"))
        spinning = page.locator(".circ-canvas animateTransform").count()
        assert spinning >= 2, f"fans not turning ({spinning})"
        page.click("button:has-text('■ Stop')")
        print("wind tunnel: fan runs", before, "→", runs)

        # The heartbeat drum: a finger on the sensor; the drum counts beats.
        page.locator(".circ-toolbar select").first.select_option(label="Heartbeat drum")
        page.click(".circ-zoom button[title='Show everything']")
        before = var("beats") or 0
        page.click("button:has-text('▶ Simulate')")
        page.wait_for_selector(".pill.green:has-text('simulating')")
        page.click(".console-tabs button:has-text('Inputs')")
        page.click(".input-row:has-text('PULSE1') button:has-text('no finger')")
        beats = wait(lambda: (var("beats") or 0) >= before + 3 and var("beats"), 15, page=page)
        page.screenshot(path=str(OUT / "heartbeat.png"))
        page.click("button:has-text('■ Stop')")
        print("heartbeat drum: beats", before, "→", beats)
finally:
    core.stop()

errors = [e for e in errors if "favicon" not in e]
if errors:
    print("console errors:", *errors, sep="\n  ")
    raise SystemExit(1)
print("MACHINE HALL OK")
