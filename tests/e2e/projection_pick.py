"""Mapping → Calibrate → Pick points: aim a projector at a 3D object (the Earth sphere layout) by
picking six spots on the model and placing the projector's crosshair; the projector gets a pose.

python3 tests/e2e/projection_pick.py [outdir]
"""
import sys, time
from pathlib import Path
from playwright.sync_api import sync_playwright
sys.path.insert(0, str(Path(__file__).parent))
from harness import Core, browser, watch_console

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/oex-pick-shots")
OUT.mkdir(parents=True, exist_ok=True)
errors = []
core = Core(mode="serve", port=8850)
try:
    with sync_playwright() as p:
        b = browser(p)
        page = b.new_page(viewport={"width": 1600, "height": 1000})
        watch_console(page, errors)
        page.on("response", lambda r: errors.append(f"http {r.status}: {r.request.method} {r.url}") if r.status >= 400 else None)
        try:
            page.goto(core.url("/studio.html"))
            page.wait_for_selector("text=OpenExhibit Studio")
            page.click("text=＋ New exhibit")
            page.fill(".modal input[type=text]", "Globe test")
            page.click(".modal button.card:has-text('Earth sphere')")
            page.click(".modal button.primary:has-text('Create')")
            page.wait_for_selector(".rail button.active")
            page.click(".rail button:has-text('Mapping')")
            page.click(".proj-step:has-text('Calibrate')")
            page.click(".proj-side button:has-text('Pick points (3D objects)')")
            page.wait_for_selector(".proj-center canvas")
            time.sleep(1.0)
            box = page.locator(".proj-center canvas").first.bounding_box()
            cx, cy = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
            pad = page.locator(".proj-pad").bounding_box()
            spots = [(-40, -30), (35, -25), (0, 0), (-30, 35), (40, 30), (10, -45), (-50, 5)]
            for i, (dx, dy) in enumerate(spots):
                page.mouse.click(cx + dx, cy + dy)
                page.wait_for_selector("text=now place the crosshair")
                page.mouse.click(pad["x"] + pad["width"] * (0.3 + 0.06 * i), pad["y"] + pad["height"] * (0.25 + 0.07 * (i % 4)))
                page.keyboard.press("ArrowRight")
                page.click("button:has-text('Use this pair')")
            assert page.locator(".proj-side .proj-result").count() == len(spots)
            page.click("button:has-text('Aim the projector')")
            page.wait_for_selector("text=Average error")
            page.screenshot(path=str(OUT / "01-picked.png"))
            print("errors:", errors)
            assert not errors, errors
            print("pick flow OK")
        except Exception:
            page.screenshot(path=str(OUT / "failed.png"))
            raise
finally:
    core.stop()
