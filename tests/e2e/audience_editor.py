"""Audience editor: slide list with pictures, live preview with the audience's phone, Content and
Design tabs (theme, slide background), points like a slide editor, New slide, then Present.

python3 tests/e2e/audience_editor.py [outdir]
"""
import sys, time
from pathlib import Path
from playwright.sync_api import sync_playwright
sys.path.insert(0, str(Path(__file__).parent))
from harness import Core, browser, watch_console

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/oex-aud-editor")
OUT.mkdir(parents=True, exist_ok=True)
errors = []
core = Core(mode="serve", port=8851)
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
            page.fill(".modal input[type=text]", "Quiz test")
            page.click(".modal button.card:has-text('Custom')")
            page.click(".modal button.primary:has-text('Create')")
            page.wait_for_selector(".rail button.active")
            page.click(".rail button:has-text('Audience')")
            page.click(".aud-top select >> nth=0")
            page.select_option(".aud-top select >> nth=0", "+")
            page.click(".modal .aud-type:has-text('Blank')")
            page.wait_for_selector(".aud-thumb")
            assert page.locator(".aud-thumb").count() == 4, page.locator(".aud-thumb").count()
            assert page.locator(".aud-thumb-canvas").count() == 4
            # The quiz slide: points like a slide editor's.
            page.click(".aud-thumb >> nth=1")
            page.wait_for_selector(".aud-phone .opt")
            assert page.locator(".aud-phone .opt").count() == 4
            assert page.locator("label.field:has(> span:text-is('Min points'))").count() == 1
            page.click(".aud-props label:has-text('Faster answers get more points')")
            assert page.locator("label.field:has(> span:text-is('Min points'))").count() == 0
            page.click(".aud-stage button:has-text('Results')")
            time.sleep(0.4)
            page.screenshot(path=str(OUT / "01-results.png"))
            # Design: a theme for every slide, a background for this one.
            page.click(".aud-props button:has-text('Design')")
            page.click(".aud-theme:has-text('Ocean')")
            page.wait_for_selector(".aud-phone.theme-ocean")
            page.click(".aud-stage button:has-text('Question')")
            time.sleep(0.4)
            page.screenshot(path=str(OUT / "02-design.png"))
            # New slide from the type picker.
            page.click("button:has-text('New slide')")
            page.click(".aud-type:has-text('Word cloud')")
            assert page.locator(".aud-thumb").count() == 5
            page.click(".aud-stage button:has-text('Leaderboard')")
            time.sleep(0.4)
            page.screenshot(path=str(OUT / "03-leaderboard.png"))
            # Present starts a live session.
            page.click(".aud-top button:has-text('Present')")
            page.wait_for_selector(".aud-top .pill:has-text('Live')", timeout=10000)
            time.sleep(0.6)
            page.screenshot(path=str(OUT / "04-live.png"))
            print("errors:", errors)
            assert not errors, errors
            print("audience editor OK")
        except Exception:
            page.screenshot(path=str(OUT / "failed.png"))
            raise
finally:
    core.stop()
