"""Imported shaders in the mixer: new ISF effect and Shadertoy source in the shader library (live
preview, compile errors shown), a pasted multi-pass Shadertoy JSON, then the source as a clip
with the ISF effect on it, and the picture checked on the output monitor.

python3 tests/e2e/shaders_flow.py [outdir]
"""
import sys, time, json
from pathlib import Path
from playwright.sync_api import sync_playwright
from PIL import Image
sys.path.insert(0, str(Path(__file__).parent))
from harness import Core, browser, watch_console

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/oex-shaders")
OUT.mkdir(parents=True, exist_ok=True)
errors = []

TRAILS = {
    "Shader": {
        "info": {"id": "test01", "name": "Trails", "username": "tester"},
        "renderpass": [
            {"type": "buffer", "name": "Buffer A", "outputs": [{"id": "257"}], "inputs": [{"channel": 0, "ctype": "buffer", "id": "257"}],
             "code": "void mainImage(out vec4 o, in vec2 f){ vec2 uv = f / iResolution.xy; vec2 p = vec2(0.5 + 0.35 * cos(iTime * 2.0), 0.5 + 0.35 * sin(iTime * 2.0));"
                     " float d = length((uv - p) * vec2(iResolution.x / iResolution.y, 1.0)); vec4 last = texture(iChannel0, uv) * 0.96;"
                     " o = max(last, vec4(smoothstep(0.08, 0.0, d) * vec3(1.0, 0.6, 0.1), 1.0)); }"},
            {"type": "image", "name": "Image", "outputs": [], "inputs": [{"channel": 0, "ctype": "buffer", "id": "257"}],
             "code": "void mainImage(out vec4 o, in vec2 f){ o = texture(iChannel0, f / iResolution.xy); }"},
        ],
    }
}


def drag(page, source, target):
    page.drag_and_drop(source, target)
    time.sleep(0.3)


def colourful(path, box=None):
    im = Image.open(path).convert("RGB")
    if box:
        im = im.crop(box)
    px = list(im.getdata())
    lit = [p for p in px if max(p) > 60]
    return len(lit) / max(1, len(px)), len({(p[0] // 32, p[1] // 32, p[2] // 32) for p in px})


core = Core(mode="serve", port=8822)
try:
    with sync_playwright() as p:
        b = browser(p)
        page = b.new_page(viewport={"width": 1600, "height": 1000})
        watch_console(page, errors)
        page.on("response", lambda r: errors.append(f"http {r.status}: {r.request.method} {r.url}") if r.status >= 400 else None)
        page.goto(core.url("/studio.html"))
        page.wait_for_selector("text=OpenExhibit Studio")
        page.click("text=＋ New exhibit")
        page.fill(".modal input[type=text]", "Shader test")
        page.click(".modal button.card:has-text('Custom')")
        page.click(".modal button.primary:has-text('Create')")
        page.wait_for_selector(".rail button.active")
        page.click(".rail button:has-text('Mixer')")
        page.click("text=Create a composition")
        page.wait_for_selector(".mix-grid .cell")
        page.click(".browser .tabs button:has-text('Sources')")

        # Library: a new Shadertoy source compiles and previews.
        page.click(".browser button[title='Imported ISF and Shadertoy shaders']")
        page.click(".modal button:has-text('New Shadertoy')")
        page.wait_for_selector(".shader-editor")
        page.wait_for_selector("text=Compiles and runs.", timeout=20000)
        time.sleep(0.8)
        page.screenshot(path=str(OUT / "01-toy-editor.png"))
        page.locator(".modal:has(.shader-editor) button.primary:has-text('Save')").click()

        # A new ISF effect: break it, see the error, fix it.
        page.click(".modal button:has-text('New ISF effect')")
        page.wait_for_selector("text=Compiles and runs.", timeout=20000)
        code = page.locator(".shader-code textarea.code")
        good = code.input_value()
        code.fill(good.replace("gl_FragColor = vec4", "gl_FragColor = vec5"))
        page.wait_for_selector(".shader-error", timeout=20000)
        err = page.locator(".shader-error").inner_text()
        assert "vec5" in err or "ERROR" in err.upper(), err
        page.screenshot(path=str(OUT / "02-isf-error.png"))
        code.fill(good)
        page.wait_for_selector("text=Compiles and runs.", timeout=20000)
        page.locator(".modal:has(.shader-editor) button.primary:has-text('Save')").click()

        # Paste a multi-pass Shadertoy shader (Buffer A feeding back into itself).
        page.click(".modal button:has-text('Paste Shadertoy…')")
        page.locator(".modal textarea.code").last.fill(json.dumps(TRAILS))
        page.locator(".modal button.primary:has-text('Add')").last.click()
        page.wait_for_selector(".shader-editor")
        page.wait_for_selector("text=Compiles and runs.", timeout=20000)
        assert page.locator(".shader-code button:has-text('Buffer A')").count() == 1
        time.sleep(1.0)
        page.screenshot(path=str(OUT / "03-trails-editor.png"))
        page.locator(".modal:has(.shader-editor) button.primary:has-text('Save')").click()
        assert page.locator(".shader-row").count() == 3, page.locator(".shader-row").count()
        page.locator(".modal button:has-text('Close')").last.click()

        # Saved with the exhibit (the core keeps the shader library as written).
        page.keyboard.press("Control+s")
        time.sleep(1.5)
        doc = core.api("/api/project")["doc"]
        assert len(doc.get("shaders", [])) == 3, doc.get("shaders")
        assert {s["format"] for s in doc["shaders"]} == {"isf", "shadertoy"}

        # The Shadertoy source as a clip, with the ISF effect on it.
        page.wait_for_selector(".browser .bitem:has-text('New Shadertoy')")
        drag(page, ".browser .bitem:has-text('New Shadertoy')", ".mix-grid tbody tr:nth-child(3) td:nth-child(2) .cell")
        drag(page, ".browser .bitem:has-text('Trails')", ".mix-grid tbody tr:nth-child(3) td:nth-child(3) .cell")
        page.locator(".mix-grid tbody tr:nth-child(3) td:nth-child(2) .cell").click()
        page.click(".browser .tabs button:has-text('Effects')")
        page.wait_for_selector(".browser .bitem:has-text('New effect')")
        drag(page, ".browser .bitem:has-text('New effect')", ".fxdrop")
        assert page.locator(".fxbox:has-text('New effect')").count() == 1
        time.sleep(2.0)
        page.locator(".monitor-box").nth(1).screenshot(path=str(OUT / "04-output.png"))
        lit, colours = colourful(OUT / "04-output.png")
        assert lit > 0.3 and colours > 6, (lit, colours)
        # The effect's parameters are in the clip panel.
        assert page.locator(".fxbox:has-text('New effect') >> text=amount").count() >= 1 or page.locator(".fxbox:has-text('New effect')").inner_text().lower().find("amount") >= 0
        # Trails (two passes, feedback) as the playing clip.
        page.locator(".mix-grid tbody tr:nth-child(3) td:nth-child(3) .cell").click()
        time.sleep(2.0)
        page.locator(".monitor-box").nth(1).screenshot(path=str(OUT / "05-trails.png"))
        lit2, _ = colourful(OUT / "05-trails.png")
        assert lit2 > 0.005, lit2
        page.screenshot(path=str(OUT / "06-mixer.png"))
        b.close()
finally:
    core.stop()
print("errors:", json.dumps(errors, indent=1))
sys.exit(1 if errors else 0)
