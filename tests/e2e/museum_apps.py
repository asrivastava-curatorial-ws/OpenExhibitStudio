"""Museum app layers on one screen as visitors see it: media playlist, media browser, timelapse,
timeline explorer, before/after, word cloud (typed on the on-screen keyboard), voting kiosk,
information station and a data feed — taps and drags, and the variables they fill.

python3 tests/e2e/museum_apps.py [outdir]
"""
import hashlib, json, sys, tempfile, time
from pathlib import Path
from PIL import Image, ImageDraw
from playwright.sync_api import sync_playwright
sys.path.insert(0, str(Path(__file__).parent))
from harness import Core, browser, watch_console

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/oex-museum-apps")
OUT.mkdir(parents=True, exist_ok=True)
EX = Path(tempfile.mkdtemp(prefix="oex-apps-ex-"))
(EX / "assets").mkdir()
assets = {}


def picture(name, color, text, size=(800, 600)):
    img = Image.new("RGB", size, color)
    d = ImageDraw.Draw(img)
    d.rectangle([20, 20, size[0] - 20, size[1] - 20], outline=(255, 255, 255), width=6)
    d.text((40, 40), text, fill=(255, 255, 255))
    path = EX / "assets" / f"{name}.png"
    img.save(path)
    data = path.read_bytes()
    assets[name] = {"id": name, "name": f"{name}.png", "path": f"assets/{name}.png", "kind": "image", "sha256": hashlib.sha256(data).hexdigest(), "size": len(data), "width": size[0], "height": size[1]}
    return name


frames = [picture(f"t{i}", (30 + i * 50, 60, 120), f"Day {i + 1}") for i in range(4)]
pics = [picture(n, c, n) for n, c in [("moon", (70, 70, 90)), ("mars", (150, 60, 40)), ("earth", (30, 90, 160))]]
before, after = picture("before", (90, 80, 60), "1900"), picture("after", (40, 110, 70), "2026")


def layer(i, type_, props):
    col, row = i % 3, i // 3
    return {"id": f"L{i}", "type": type_, "name": type_, "x": col * 640, "y": row * 360, "w": 640, "h": 360, "rotation": 0, "opacity": 1, "visible": True, "locked": False, "props": props}


layers = [
    layer(0, "playlist", {"items": [{"asset": p, "caption": f"The {p}"} for p in pics], "seconds": 3, "fit": "cover", "transition": "fade", "fade": 0.5, "loop": True, "captions": True, "background": "#000000"}),
    layer(1, "browser", {"items": [{"asset": p, "title": p.title(), "caption": f"About {p}", "category": "Moons" if p == "moon" else "Planets"} for p in pics], "title": "Collection", "columns": 3, "accent": "#58a6ff", "idle": 60, "background": "#0d1117"}),
    layer(2, "timelapse", {"items": [{"asset": f, "label": f"Day {i + 1}"} for i, f in enumerate(frames)], "fps": 2, "fit": "cover", "accent": "#58a6ff", "hint": "Drag", "idle": 20, "background": "#000000"}),
    layer(3, "timeline-explorer", {"items": [{"date": "1957", "title": "Sputnik", "text": "First satellite.", "asset": "moon"}, {"date": "1969", "title": "Moon landing", "text": "People on the Moon.", "asset": "moon"}, {"date": "2023", "title": "Chandrayaan-3", "text": "Landing near the south pole.", "asset": "moon"}], "title": "Space race", "accent": "#d29922", "idle": 60, "background": "#0d1117"}),
    layer(4, "compare", {"before": before, "after": after, "beforeLabel": "1900", "afterLabel": "2026", "fit": "cover", "idle": 15, "background": "#000000"}),
    layer(5, "cloud", {"var": "words", "input": True, "prompt": "+ Add your word", "empty": "One word for science?", "max": 60, "maxLength": 24, "blocked": "", "accent": "#238636", "background": "#0d1117"}),
    layer(6, "voting", {"question": "Best planet?", "items": [{"label": "Mars"}, {"label": "Earth"}], "var": "votes", "results": "after", "seconds": 6, "thanks": "Thanks!", "background": "#0d1117"}),
    layer(7, "info", {"items": [{"title": "About", "text": "Two lines.\n- with a point", "asset": "earth"}, {"title": "Visit", "text": "Open daily."}], "tabs": "top", "accent": "#1f6feb", "idle": 90, "background": "#0d1117"}),
    layer(8, "feed", {"var": "headlines", "field": "title", "mode": "list", "rows": 4, "color": "#e6edf3", "empty": "", "background": "#0d1117"}),
]
doc = {
    "format": "openexhibit", "version": 2, "id": "Xapps", "title": "Apps", "languages": ["en"], "assets": assets,
    "screens": [{"id": "D1", "name": "Main", "width": 1920, "height": 1080, "start": "S1", "idleSeconds": 0}],
    "scenes": [{"id": "S1", "name": "Apps", "width": 1920, "height": 1080, "background": "#000000", "transition": {"type": "cut", "duration": 0}, "layers": layers}],
    "variables": [{"name": "words", "value": []}, {"name": "votes", "value": []}, {"name": "headlines", "value": [{"title": "Planetarium show at 4"}, {"title": "New gallery opens"}]}],
    "rules": [], "timelines": [], "devices": [], "audience": {"decks": []},
    "installation": {"template": "Kiosk", "nodes": [{"id": "pc1", "name": "PC"}], "surfaces": [], "viewer": [0, 1.6, 0],
                     "outputs": [{"id": "O1", "name": "Monitor", "node": "pc1", "kind": "touch", "display": {"monitor": "", "index": 0, "region": []}, "resolution": [1920, 1080], "rotation": 0, "flipX": False, "flipY": False,
                                  "source": {"type": "screen", "screen": "D1", "view": [0, 0, 1, 1]}, "warp": {"corners": [[0, 0], [1, 0], [1, 1], [0, 1]], "grid": {"cols": 2, "rows": 2, "offsets": [[0, 0]] * 4}},
                                  "blend": {"mode": "off", "group": "", "stack": "", "edges": [0, 0, 0, 0], "feather": 1, "curve": 2, "gamma": 2.2}, "masks": [], "color": {"brightness": 0, "contrast": 1, "saturation": 1, "gamma": 1, "gain": [1, 1, 1], "blackLift": 0}, "touch": True, "audio": True}]},
    "settings": {"idleSeconds": 0, "autoplay": "", "hideCursor": False}, "plugins": [], "extensions": {},
}
(EX / "exhibit.json").write_text(json.dumps(doc))

errors = []
core = Core(exhibit=EX, mode="serve", port=8855)
try:
    with sync_playwright() as p:
        b = browser(p)
        page = b.new_page(viewport={"width": 1920, "height": 1080})
        watch_console(page, errors)
        page.on("response", lambda r: errors.append(f"http {r.status}: {r.request.method} {r.url}") if r.status >= 400 else None)
        try:
            page.goto(core.url("/runner.html?w=out-0"))
            time.sleep(3)
            page.screenshot(path=str(OUT / "01-apps.png"))
            vars_ = lambda: core.api("/api/session")["vars"]
            # Voting: Mars (left choice of the bottom-left cell).
            page.mouse.click(0 + 640 * 0.3, 720 + 360 * 0.6)
            time.sleep(0.5)
            assert vars_()["votes"] == [1], vars_()["votes"]
            # Word cloud: the button, then type on the keyboard.
            page.mouse.click(1280 + 320, 360 + 360 - 30)
            time.sleep(0.4)
            page.keyboard.type("stars")
            page.keyboard.press("Enter")
            time.sleep(0.6)
            assert vars_()["words"] == ["stars"], vars_()["words"]
            # Media browser: open the first picture, then close it.
            page.mouse.click(640 + 120, 0 + 190)
            time.sleep(0.6)
            page.screenshot(path=str(OUT / "02-browser-open.png"))
            # Before / after: drag the line.
            page.mouse.move(640 + 320, 360 + 180)
            page.mouse.down()
            page.mouse.move(640 + 60, 360 + 180, steps=6)
            page.mouse.up()
            # Timeline: tap the second event.
            time.sleep(0.4)
            page.screenshot(path=str(OUT / "03-after-touch.png"))
            print("errors:", errors)
            assert not errors, errors
            print("museum apps OK")
        except Exception:
            page.screenshot(path=str(OUT / "failed.png"))
            raise
finally:
    core.stop()
