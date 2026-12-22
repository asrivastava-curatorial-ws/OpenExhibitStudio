"""Typing Indian languages, on the 20-welcome-kiosk example (English, Hindi, Kannada):

* Studio: the welcome title's Hindi field is spelled in Roman letters ("vij~naan kendra" → विज्ञान केंद्र);
  the Kannada field takes the Hindi text over into Kannada script; the English field writes the Hindi out in
  Roman letters; all saved;
* the kiosk: a text box set to the visitor's language spells "namaste" into नमस्ते once Hindi is chosen; one set
  to Kannada spells "bengaLUru" into ಬೆಂಗಳೂರು; the ABC key types letters as they are; the word cloud takes a
  word spelled into Kannada.

python3 tests/e2e/translit_flow.py [outdir]
"""
import sys, time, json, tempfile, unicodedata
from pathlib import Path
from playwright.sync_api import sync_playwright
sys.path.insert(0, str(Path(__file__).parent))
from harness import Core, browser, watch_console

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/oex-translit-e2e")
OUT.mkdir(parents=True, exist_ok=True)
EX = Path(__file__).resolve().parents[2] / "public/examples/20-welcome-kiosk"
doc = json.loads((EX / "exhibit.json").read_text())
nfc = lambda s: unicodedata.normalize("NFC", s or "")


def wait(fn, seconds=15, step=0.25, page=None):
    end = time.time() + seconds
    last = None
    while time.time() < end:
        try:
            for p in (page if isinstance(page, list) else [page] if page else []):
                p.evaluate("1")
            last = fn()
            if last:
                return last
        except Exception as e:  # noqa: BLE001
            last = e
        time.sleep(step)
    raise AssertionError(f"timed out; last: {last}")


welcome = next(s for s in doc["scenes"] if s["name"] == "Welcome")
lid = lambda n: f"L-tl-{n}"
base = {"rotation": 0, "opacity": 1, "visible": True, "locked": False}
welcome["layers"] += [
    {**base, "id": lid("name"), "type": "input", "name": "Your name", "x": 160, "y": 700, "w": 760, "h": 96,
     "props": {"var": "name", "placeholder": "Your name", "size": 36, "color": "#e6edf3", "background": "#0d1117", "maxLength": 40, "script": "auto"}},
    {**base, "id": lid("town"), "type": "input", "name": "Your town", "x": 1000, "y": 700, "w": 760, "h": 96,
     "props": {"var": "town", "placeholder": "Town", "size": 36, "color": "#e6edf3", "background": "#0d1117", "maxLength": 40, "script": "knda"}},
]
doc["variables"] += [{"name": "name", "value": ""}, {"name": "town", "value": ""}]
cloud_scene = {"id": "S-tl-cloud", "name": "Words", "width": 1920, "height": 1080, "background": "#0d1117", "transition": {"type": "fade", "duration": 0.2}, "layers": [
    {**base, "id": lid("cloud"), "type": "cloud", "name": "Words", "x": 0, "y": 0, "w": 1920, "h": 1080,
     "props": {"var": "words", "input": True, "prompt": "＋ Add your word", "empty": "One word about science?", "max": 60, "maxLength": 24, "blocked": "", "accent": "#238636", "background": "#0d1117", "script": "knda"}}]}
doc["scenes"].append(cloud_scene)
doc["variables"].append({"name": "words", "value": []})

errors = []
core = Core(exhibit=EX, mode="serve", port=8992, monitors="1920x1080")
try:
    core.api("/api/project/save", {"doc": doc, "dir": str(Path(tempfile.mkdtemp(prefix="oex-translit-rw-")) / "exhibit")})
    with sync_playwright() as p:
        b = browser(p)
        ctx = b.new_context(viewport={"width": 1600, "height": 900})
        page = ctx.new_page()
        watch_console(page, errors)
        page.goto(core.url("/studio.html"))
        page.click(".rail button:has-text('Screens'):not([disabled])", timeout=30000)
        page.click(".list .item:has-text('Welcome to the museum') .grow")
        field = page.locator("label.field:has(> span:text-is('Text'))").first
        field.wait_for()
        assert field.locator(".tl-btn").count() == 3, field.locator(".tl-btn").count()

        # Hindi, spelled in Roman letters.
        hi_row = lambda: field.locator("[data-lang=hi]")
        hi_row().locator(".tl-btn").click()
        panel = field.locator(".tl-panel")
        panel.locator(".tl-typed").fill("vij~naan kendra")
        wait(lambda: nfc(panel.locator(".tl-preview").first.inner_text()) == nfc("विज्ञान केंद्र"), 5, page=page)
        page.screenshot(path=str(OUT / "01-hindi.png"))
        panel.locator("button:text-is('Use')").click()
        wait(lambda: nfc(hi_row().locator(".grow").first.locator("textarea, input").first.input_value()) == nfc("विज्ञान केंद्र"), 5, page=page)

        # Kannada, brought over from the Hindi.
        kn_row = lambda: field.locator("[data-lang=kn]")
        kn_row().locator(".tl-btn").click()
        panel = field.locator(".tl-panel")
        panel.locator("select").first.select_option("hi")
        wait(lambda: nfc(panel.locator(".tl-preview.small").inner_text()) == nfc("ವಿಜ್ಞಾನ ಕೇಂದ್ರ"), 5, page=page)
        panel.locator("button:text-is('Use this')").click()
        wait(lambda: nfc(kn_row().locator(".grow").first.locator("textarea, input").first.input_value()) == nfc("ವಿಜ್ಞಾನ ಕೇಂದ್ರ"), 5, page=page)

        # English: the Hindi written out in Roman letters.
        en_row = lambda: field.locator("[data-lang=en]")
        en_row().locator(".tl-btn").click()
        panel = field.locator(".tl-panel")
        panel.locator("select").first.select_option("hi")
        wait(lambda: panel.locator(".tl-preview.small").inner_text() == "vigyaan kendra", 5, page=page)
        panel.locator("select").nth(1).select_option("iast")
        wait(lambda: panel.locator(".tl-preview.small").inner_text() == "vijñāna keṃdra", 5, page=page)
        panel.locator("button:text-is('Use this')").click()
        wait(lambda: en_row().locator(".grow").first.locator("textarea, input").first.input_value() == "vijñāna keṃdra", 5, page=page)
        page.screenshot(path=str(OUT / "02-fields.png"))
        page.keyboard.press("Control+s")
        saved = wait(lambda: (lambda d: d if nfc(next(l for s in d["scenes"] for l in s["layers"] if l["name"] == "Welcome to the museum")["props"]["text"].get("kn")) == nfc("ವಿಜ್ಞಾನ ಕೇಂದ್ರ") else None)(core.api("/api/project")["doc"]), 10, page=page)
        t = next(l for s in saved["scenes"] for l in s["layers"] if l["name"] == "Welcome to the museum")["props"]["text"]
        print("saved title:", t)
        assert nfc(t["hi"]) == nfc("विज्ञान केंद्र") and t["en"] == "vijñāna keṃdra"

        # The text box's typing option in the inspector.
        page.click(".list .item:has-text('Your town') .grow")
        sel = page.locator("label.field:has(> span:text-is('Typing')) select")
        assert sel.input_value() == "knda", sel.input_value()

        # The kiosk.
        k = ctx.new_page()
        watch_console(k, errors)
        k.set_viewport_size({"width": 1920, "height": 1080})
        k.goto(core.url("/runner.html?w=out-0"))
        k.wait_for_function("() => window.__engine && [...window.__engine.screens.values()].some((s) => s.scene)", timeout=40000)
        time.sleep(1)
        vars_ = lambda: core.api("/api/session")["vars"]

        # Hindi chosen: the name box spells into Devanagari.
        k.mouse.click(*[v for v in k.evaluate("""() => { for (const [, s] of window.__engine.screens) for (const [, v] of s.scene?.views ?? [])
            if (v.layer.name === 'हिन्दी') return [v.layer.x + v.layer.w / 2, v.layer.y + v.layer.h / 2]; return null; }""")])
        wait(lambda: core.api("/api/session").get("lang") == "hi", 5, page=k)
        time.sleep(0.5)
        k.mouse.click(160 + 380, 700 + 48)
        k.wait_for_selector(".kb-field", timeout=5000)
        k.keyboard.type("namaste")
        wait(lambda: nfc(k.locator(".kb-field").inner_text()).startswith(nfc("नमस्ते")), 5, page=k)
        print("keyboard:", k.locator(".kb-field").inner_text().replace("\n", " | "))
        k.screenshot(path=str(OUT / "03-kiosk-hindi.png"))
        k.keyboard.press("Enter")
        wait(lambda: nfc(vars_().get("name")) == nfc("नमस्ते"), 5, page=k)

        # The town box spells into Kannada; ABC types letters as they are.
        k.mouse.click(1000 + 380, 700 + 48)
        k.wait_for_selector(".kb-field", timeout=5000)
        k.keyboard.type("bengaLUru")
        wait(lambda: nfc(k.locator(".kb-field").inner_text()).startswith(nfc("ಬೆಂಗಳೂರು")), 5, page=k)
        k.screenshot(path=str(OUT / "04-kiosk-kannada.png"))
        k.keyboard.press("Enter")
        wait(lambda: nfc(vars_().get("town")) == nfc("ಬೆಂಗಳೂರು"), 5, page=k)
        time.sleep(1)
        k.mouse.click(1000 + 380, 700 + 48)
        k.wait_for_selector(".kb-field", timeout=5000)
        typed = k.locator(".kb-typed").inner_text()
        print("reopened, spelled again as:", typed)
        assert nfc(typed) == nfc("beṃgaḷūru"), typed
        assert nfc(k.locator(".kb-field").inner_text()).startswith(nfc("ಬೆಂಗಳೂರು"))
        k.click("button:text-is('ABC')")
        for _ in range(12):
            k.keyboard.press("Backspace")
        k.keyboard.type("Mysuru")
        k.keyboard.press("Enter")
        wait(lambda: vars_().get("town") == "Mysuru", 5, page=k)

        # The word cloud spells into Kannada.
        core.api("/api/session/actions", {"actions": [{"type": "goto", "scene": "S-tl-cloud", "screen": doc["screens"][0]["id"]}]})
        wait(lambda: core.api("/api/session")["screens"][doc["screens"][0]["id"]]["scene"] == "S-tl-cloud", 5, page=k)
        time.sleep(1.5)
        k.mouse.click(960, 1080 - 60)
        k.wait_for_selector(".kb-field", timeout=5000)
        k.keyboard.type("vij~naana")
        k.keyboard.press("Enter")
        wait(lambda: any(nfc("ವಿಜ್ಞಾನ") in nfc(str(w)) for w in (vars_().get("words") or [])), 5, page=k)
        time.sleep(0.5)
        k.screenshot(path=str(OUT / "05-kiosk-cloud.png"))
        print("words:", vars_().get("words"))
        b.close()
finally:
    core.stop()

bad = [e for e in errors if "favicon" not in e]
print("console errors:", bad)
assert not bad, bad
print("translit flow OK")
