"""Nodes: starter networks, adding operators with Tab, parameters, expressions, perform mode,
a network on a screen, and a script talking to the exhibit.

python3 tests/e2e/nodes_flow.py [outdir]
"""
import sys, time, json
from pathlib import Path
from playwright.sync_api import sync_playwright
sys.path.insert(0, str(Path(__file__).parent))
from harness import Core, browser, watch_console

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/oex-nodes-shots")
OUT.mkdir(parents=True, exist_ok=True)
errors = []
core = Core(mode="serve", port=8841)
try:
    with sync_playwright() as p:
        b = browser(p)
        page = b.new_page(viewport={"width": 1600, "height": 1000})
        watch_console(page, errors)
        page.on("response", lambda r: errors.append(f"http {r.status}: {r.request.method} {r.url}") if r.status >= 400 else None)
        page.goto(core.url("/studio.html"))
        page.wait_for_selector("text=OpenExhibit Studio")
        page.click("text=＋ New exhibit")
        page.fill(".modal input[type=text]", "Nodes test")
        page.click(".modal button.card:has-text('Custom')")
        page.click(".modal button.primary:has-text('Create')")
        page.wait_for_selector(".rail button.active")
        page.click(".rail button:has-text('Nodes')")
        page.click(".modal button.card:has-text('Feedback trails')")
        page.wait_for_selector(".tile")
        time.sleep(2.0)
        assert page.locator(".tile").count() == 8, page.locator(".tile").count()
        page.click(".net-pane", position={"x": 600, "y": 600})
        page.keyboard.press("h")
        time.sleep(1.5)
        page.screenshot(path=str(OUT / "01-feedback.png"))
        # Tab adds an operator where the mouse is.
        page.mouse.move(700, 650)
        page.keyboard.press("Tab")
        page.wait_for_selector(".opcreate")
        page.fill(".opcreate input[type=search]", "kaleido")
        page.keyboard.press("Enter")
        time.sleep(0.5)
        assert page.locator(".tile").count() == 9
        # Parameters of the new operator; an expression on one.
        assert page.locator(".nparams-head").count() == 1
        page.locator(".nprow:has(.nplabel:text-is('Segments')) input[type=number]").fill("12")
        page.keyboard.press("Enter")
        lab = page.locator(".nplabel:text-is('Rotate')")
        lab.click(button="right")
        page.click(".ctxmenu button:has-text('Expression')")
        page.locator("input.expr").fill("absTime.seconds * 30")
        page.keyboard.press("Enter")
        time.sleep(1.0)
        page.screenshot(path=str(OUT / "02-added.png"))
        # Shader starter.
        page.click(".nodes-top button[title='New network']")
        page.click(".modal button.card:has-text('Shader')")
        time.sleep(2.0)
        page.screenshot(path=str(OUT / "03-shader.png"))
        # 3D instancing starter.
        page.click(".nodes-top button[title='New network']")
        page.click(".modal button.card:has-text('Audio-reactive spheres')")
        time.sleep(3.0)
        page.click(".net-pane", position={"x": 600, "y": 700})
        page.keyboard.press("h")
        time.sleep(1.5)
        page.screenshot(path=str(OUT / "04-instancing.png"))
        errs = page.locator(".tile-err:visible").count()
        assert errs == 0, f"{errs} operators with errors"
        # Perform mode.
        page.click("button:has-text('▶ Perform')")
        time.sleep(2.0)
        page.screenshot(path=str(OUT / "05-perform.png"))
        page.keyboard.press("Escape")
        time.sleep(0.5)
        # Exhibit logic: a script emits an event the core sees.
        page.click(".nodes-top button[title='New network']")
        page.click(".modal button.card:has-text('Empty network')")
        time.sleep(0.5)
        page.mouse.move(500, 400)
        page.click(".net-pane", position={"x": 300, "y": 500})
        page.keyboard.press("Tab")
        page.fill(".opcreate input[type=search]", "Execute")
        page.click(".opcreate .opbtn:text-is('Execute')")
        time.sleep(0.3)
        page.locator(".nparams textarea.code").fill("function onStart() { exhibit.emit('nodes-ready', 42); print('sent'); }\n")
        page.locator(".nparams textarea.code").blur()
        time.sleep(2.0)
        page.click(".nodes-top button:has-text('Textport')")
        time.sleep(0.5)
        page.screenshot(path=str(OUT / "06-script.png"))
        assert page.locator(".tlog:has-text('sent')").count() == 1, "script ran"
        # A network on a screen.
        page.click("button:has-text('Show on a screen')")
        page.click(".modal button.primary:has-text('Add')")
        page.keyboard.press("Control+s")
        time.sleep(1.0)
        doc = core.api("/api/project")["doc"]
        assert len(doc["networks"]) == 4, len(doc["networks"])
        assert any(l["type"] == "nodes" for s in doc["scenes"] for l in s["layers"]), "node layer"
        b.close()
finally:
    core.stop()
print("errors:", json.dumps(errors, indent=1))
sys.exit(1 if errors else 0)
