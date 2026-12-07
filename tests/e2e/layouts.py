"""Every projection layout: create it in Studio, show the alignment grid and blend weights on all
outputs, and the 3D stage. Screenshots only (inspect them), plus console errors.

python3 tests/e2e/layouts.py [outdir] [layout names…]
"""
import sys, time
from pathlib import Path
from playwright.sync_api import sync_playwright
sys.path.insert(0, str(Path(__file__).parent))
from harness import Core, browser, watch_console

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/oex-layouts")
OUT.mkdir(parents=True, exist_ok=True)
NAMES = sys.argv[2:] or ["Linear panorama", "Projector grid", "Stacked projectors", "Video wall", "Cyclorama", "360° ring", "Earth sphere",
                         "Fulldome, four projectors", "Fulldome, one fisheye projector", "CAVE", "L-shaped room", "Immersive room", "Multiple kiosks", "Projected book"]
errors = []
core = Core(mode="serve", port=8813)
try:
    with sync_playwright() as p:
        b = browser(p)
        page = b.new_page(viewport={"width": 1600, "height": 950})
        watch_console(page, errors)
        page.goto(core.url("/studio.html"))
        page.wait_for_selector("text=OpenExhibit Studio")
        for n, name in enumerate(NAMES):
            page.click(".rail button:has-text('Home')")
            page.click("text=＋ New exhibit")
            page.fill(".modal input[type=text]", f"Layout {n}")
            page.click(f".modal button.card:has-text('{name}')")
            page.click(".modal button.primary:has-text('Create')")
            page.wait_for_selector(".tabs button:has-text('Displays')")
            time.sleep(0.6)
            # Alignment grid on every output, blend weights in a second shot.
            page.locator("div.small[data-ui]").first.click()
            btn = page.locator("button:has-text('Alignment grid')")
            if btn.count():
                btn.first.click()
            time.sleep(1.2)
            slug = "".join(c if c.isalnum() else "-" for c in name.lower())
            page.screenshot(path=str(OUT / f"{n:02d}-{slug}-grid.png"))
            page.click("label:has-text('Blend weights')")
            time.sleep(1.0)
            page.screenshot(path=str(OUT / f"{n:02d}-{slug}-blend.png"))
            page.click("label:has-text('Blend weights')")
            if page.locator(".tabs button:has-text('3D stage')").count():
                page.click(".tabs button:has-text('3D stage')")
                time.sleep(1.0)
                page.screenshot(path=str(OUT / f"{n:02d}-{slug}-3d.png"))
                page.click(".tabs button:has-text('Displays')")
        b.close()
finally:
    core.stop()
bad = [e for e in errors if "favicon" not in e and "GPU stall" not in e and "404" not in e and "400" not in e]
print(f"{len(bad)} console problems")
for e in bad[:30]:
    print("  ", e[:300])
