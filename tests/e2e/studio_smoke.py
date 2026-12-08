"""Studio smoke test: new exhibit from a layout, every workspace, Try it, saving.

python3 tests/e2e/studio_smoke.py [outdir]   (screenshots go to outdir)
"""
import sys, time, json
from pathlib import Path
from playwright.sync_api import sync_playwright
sys.path.insert(0, str(Path(__file__).parent))
from harness import Core, browser, watch_console

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/oex-studio-shots")
OUT.mkdir(parents=True, exist_ok=True)
errors = []
core = Core(mode="serve", port=8811, monitors="1920x1080,1920x1080")
try:
    with sync_playwright() as p:
        b = browser(p)
        page = b.new_page(viewport={"width": 1600, "height": 950})
        watch_console(page, errors)
        page.on("response", lambda r: errors.append(f"http {r.status}: {r.request.method} {r.url}") if r.status >= 400 else None)
        page.goto(core.url("/studio.html"))
        page.wait_for_selector("text=OpenExhibit Studio")
        page.screenshot(path=str(OUT / "00-home.png"))
        page.click("text=＋ New exhibit")
        page.fill(".modal input[type=text]", "Smoke test exhibit")
        page.click(".modal button.card:has-text('Linear panorama')")
        page.click(".modal button.primary:has-text('Create')")
        page.wait_for_selector(".rail button.active")
        time.sleep(1.0)
        page.screenshot(path=str(OUT / "01-installation.png"))
        for tab in ["Picture layout", "3D stage"]:
            page.click(f".tabs button:has-text('{tab}')")
            time.sleep(0.8)
            page.screenshot(path=str(OUT / f"02-installation-{tab.split()[0].lower()}.png"))
        names = ["Screens", "Interact", "Timeline", "Media", "Install", "Hardware", "Audience", "Booth", "Book", "Publish"]
        for i, n in enumerate(names):
            page.click(f".rail button:has-text('{n}')")
            time.sleep(0.8)
            page.screenshot(path=str(OUT / f"1{i}-{n.lower()}.png"))
        # Add a text layer and a button in Screens
        page.click(".rail button:has-text('Screens')")
        page.click("text=＋ Add layer")
        page.click("button[title^='Write {name}']")
        time.sleep(0.4)
        page.click("text=＋ Add layer")
        page.click("button:has-text('Button'):near(h3:has-text('Controls'))")
        time.sleep(0.6)
        page.screenshot(path=str(OUT / "20-screens-layers.png"))
        # Try it
        page.keyboard.press("F5")
        time.sleep(2.0)
        page.screenshot(path=str(OUT / "21-try-it.png"))
        page.keyboard.press("F5")
        # Save
        page.keyboard.press("Control+s")
        time.sleep(0.8)
        doc = core.api("/api/project")
        layers = sum(len(s["layers"]) for s in doc["doc"]["scenes"])
        print("saved layers:", layers, "outputs:", len(doc["doc"]["installation"]["outputs"]))
        # Command palette
        page.keyboard.press("Control+k")
        page.keyboard.type("text")
        time.sleep(0.3)
        page.screenshot(path=str(OUT / "22-palette.png"))
        page.keyboard.press("Escape")
        b.close()
finally:
    core.stop()
bad = [e for e in errors if "favicon" not in e and "DevTools" not in e]
print(f"{len(bad)} console problems")
for e in bad[:40]:
    print("  ", e[:300])
