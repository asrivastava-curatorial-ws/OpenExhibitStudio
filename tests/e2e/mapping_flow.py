"""Mapping: slices on an output, input selection and output transformation, the picture an
output shows, and slices kept in the saved exhibit.

python3 tests/e2e/mapping_flow.py [outdir]
"""
import sys, time, json
from pathlib import Path
from playwright.sync_api import sync_playwright
sys.path.insert(0, str(Path(__file__).parent))
from harness import Core, browser, watch_console

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/oex-mapping-shots")
OUT.mkdir(parents=True, exist_ok=True)
errors = []
core = Core(mode="serve", port=8831)
try:
    with sync_playwright() as p:
        b = browser(p)
        page = b.new_page(viewport={"width": 1600, "height": 1000})
        watch_console(page, errors)
        page.on("response", lambda r: errors.append(f"http {r.status}: {r.request.method} {r.url}") if r.status >= 400 else None)
        page.goto(core.url("/studio.html"))
        page.wait_for_selector("text=OpenExhibit Studio")
        page.click("text=＋ New exhibit")
        page.fill(".modal input[type=text]", "Mapping test")
        page.click(".modal button.card:has-text('Custom')")
        page.click(".modal button.primary:has-text('Create')")
        page.wait_for_selector(".rail button.active")
        # Content: a mixer composition with a test card, shown on the screen.
        page.click(".rail button:has-text('Mixer')")
        page.click("text=Create a composition")
        page.click(".browser .tabs button:has-text('Sources')")
        page.drag_and_drop(".browser .bitem:has-text('Test card')", ".mix-grid tbody tr:nth-child(3) td:nth-child(2) .cell")
        time.sleep(0.3)
        page.locator(".mix-grid tbody tr:nth-child(3) td:nth-child(2) .cell").click()
        page.click("button:has-text('Show on a screen')")
        page.click(".modal button.primary:has-text('Add')")
        time.sleep(0.5)
        page.click(".rail button:has-text('Mapping')")
        page.click(".proj-step:has-text('Slices')")
        page.wait_for_selector("text=Slices of")
        time.sleep(1.5)
        page.screenshot(path=str(OUT / "01-no-slices.png"))
        page.click("button:has-text('Grid of slices')")
        page.click(".modal button.primary:has-text('Replace slices')")
        time.sleep(0.5)
        assert page.locator(".list .item").count() == 6, page.locator(".list .item").count()
        # Output transformation: drag the first slice's top-left corner.
        h = page.locator("svg rect[fill='#f0883e']").first
        box = h.bounding_box()
        page.mouse.move(box["x"] + 3, box["y"] + 3)
        page.mouse.down()
        page.mouse.move(box["x"] + 60, box["y"] + 40, steps=5)
        page.mouse.up()
        time.sleep(1.0)
        page.screenshot(path=str(OUT / "02-warped.png"))
        # Smooth patch for the selected slice.
        page.locator("label:has-text('Shape') select").select_option("bezier")
        time.sleep(0.6)
        assert page.locator("svg rect[fill='#58a6ff']").count() == 12, page.locator("svg rect[fill='#58a6ff']").count()
        page.screenshot(path=str(OUT / "03-bezier.png"))
        # Input selection view.
        page.click(".tabs button:has-text('Input selection')")
        time.sleep(1.0)
        page.screenshot(path=str(OUT / "04-input.png"))
        # Saved exhibit keeps the slices.
        page.keyboard.press("Control+s")
        time.sleep(1.0)
        doc = core.api("/api/project")["doc"]
        out = doc["installation"]["outputs"][0]
        assert len(out.get("slices", [])) == 6, out.get("slices")
        s0 = out["slices"][0]
        assert s0["warp"] == "bezier" and len(s0["points"]) == 16, s0
        assert s0["points"][0][0] > 0.01, s0["points"][0]
        b.close()
finally:
    core.stop()
print("errors:", json.dumps(errors, indent=1))
sys.exit(1 if errors else 0)
