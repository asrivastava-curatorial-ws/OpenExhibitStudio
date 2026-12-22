"""ActionScript 3 movies in the animation editor and in exhibits:

* an animation with a document class (Main.as), a symbol exported for ActionScript (Ball, with a
  class file), a button symbol placed on the stage, and frame scripts;
* the editor: the Errors tab says it compiles; a typo in a frame script is marked on its line and
  listed (clicking the error goes back to it); fixing it clears the error; the Classes tab shows
  the class files;
* Test: the document class draws with Graphics, makes a TextField, parses XML, uses a GlowFilter,
  a mask and a Tween; the ball (a linked symbol made with new) moves every frame; a click on the
  button and a key press reach their listeners; an uncaught error names Main.as and its line;
* Export HTML: the page plays the movie (traces in the console, drawing on the canvas);
* the animation as an exhibit layer drawn by a Runner sets an exhibit variable from ActionScript.

python3 tests/e2e/animate_as3_flow.py [outdir]
"""
import sys, time, json, tempfile
from pathlib import Path
from playwright.sync_api import sync_playwright
sys.path.insert(0, str(Path(__file__).parent))
from harness import Core, browser, watch_console

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/oex-animate-as3")
OUT.mkdir(parents=True, exist_ok=True)
EX = Path(tempfile.mkdtemp(prefix="oex-as3-ex-"))

MAIN = """package {
  import flash.display.*;
  import flash.events.*;
  import flash.text.*;
  import flash.filters.GlowFilter;
  import flash.geom.Rectangle;
  import fl.transitions.Tween;
  import fl.transitions.easing.*;

  public class Main extends MovieClip {
    public var ball:Ball;
    private var label:TextField;
    private var frames:int = 0;
    public var slider:Sprite;

    public function Main() {
      // A yellow panel drawn with code (top left).
      var panel:Shape = new Shape();
      panel.graphics.beginFill(0xFFD23F);
      panel.graphics.drawRect(20, 20, 200, 120);
      panel.graphics.endFill();
      addChildAt(panel, 0);
      label = new TextField();
      label.defaultTextFormat = new TextFormat("_sans", 28, 0x0D1117, true);
      label.autoSize = TextFieldAutoSize.LEFT;
      label.text = "AS3";
      label.x = 40; label.y = 40;
      addChild(label);
      var data:XML = new XML("<museum><hall name='Engines'/><hall name='Space'/></museum>");
      trace("halls", data.hall.length(), data.hall[1].@name);
      ball = new Ball();
      ball.x = 100; ball.y = 300;
      ball.filters = [new GlowFilter(0x00FF00, 1, 8, 8)];
      addChild(ball);
      // A masked green strip: only its left half shows.
      var strip:Shape = new Shape();
      strip.graphics.beginFill(0x00AA00); strip.graphics.drawRect(300, 20, 200, 60); strip.graphics.endFill();
      var m:Shape = new Shape();
      m.graphics.beginFill(0); m.graphics.drawRect(300, 20, 100, 60); m.graphics.endFill();
      addChild(strip); addChild(m); strip.mask = m;
      slider = new Sprite();
      slider.graphics.beginFill(0x8800FF); slider.graphics.drawRect(0, 0, 40, 40); slider.graphics.endFill();
      slider.y = 400;
      addChild(slider);
      new Tween(slider, "x", Regular.easeOut, 0, 400, 1, true);
      addEventListener(Event.ENTER_FRAME, tick);
      stage.addEventListener(KeyboardEvent.KEY_DOWN, function(e:KeyboardEvent):void { trace("key", e.keyCode); });
      trace("main ready", stage.stageWidth, numChildren > 4);
    }

    private function tick(e:Event):void {
      frames++;
      ball.step();
      if (frames == 30) {
        var o:Object = null;
        o.boom();
      }
    }
  }
}
"""

BALL = """package {
  import flash.display.MovieClip;
  public class Ball extends MovieClip {
    public var speed:Number = 6;
    public function step():void { x += speed; if (x > 900) x = 100; }
  }
}
"""

FRAME1 = """exhibit.set("as3", "running");
go.addEventListener(MouseEvent.CLICK, function(e:MouseEvent):void { trace("clicked", e.target.name); exhibit.emit("pressed", 1); });
stop();
"""

shape = lambda id_, w, h, fill: {"id": id_, "kind": "shape", "paths": [{"d": f"M0 0 L{w} 0 L{w} {h} L0 {h} Z", "fill": fill}]}
anim = {
    "id": "AN1", "name": "AS3 movie", "width": 960, "height": 540, "fps": 30, "background": "#1f2a44", "script": "as3", "docClass": "Main",
    "classes": [{"path": "Main.as", "source": MAIN}, {"path": "Ball.as", "source": BALL}],
    "library": [
        {"id": "SB", "name": "Ball", "kind": "movieclip", "linkage": "Ball",
         "timeline": {"layers": [{"id": "BL", "name": "Art", "kind": "normal", "visible": True, "locked": False, "keyframes": [{"at": 0, "duration": 1, "elements": [shape("bs", 40, 40, "#ff3355")]}]}]}},
        {"id": "SG", "name": "Go button", "kind": "button",
         "timeline": {"layers": [{"id": "GL", "name": "Art", "kind": "normal", "visible": True, "locked": False, "keyframes": [
             {"at": 0, "duration": 1, "elements": [shape("g1", 120, 60, "#3355ff")]}, {"at": 1, "duration": 1, "elements": [shape("g2", 120, 60, "#5577ff")]},
             {"at": 2, "duration": 1, "elements": [shape("g3", 120, 60, "#2244cc")]}, {"at": 3, "duration": 1, "elements": [shape("g4", 120, 60, "#000000")]}]}]}},
    ],
    "timeline": {"layers": [
        {"id": "LA", "name": "Actions", "kind": "normal", "visible": True, "locked": False, "keyframes": [{"at": 0, "duration": 1, "elements": [], "script": FRAME1}]},
        {"id": "LB", "name": "Buttons", "kind": "normal", "visible": True, "locked": False, "keyframes": [{"at": 0, "duration": 1, "elements": [
            {"id": "gb", "kind": "instance", "symbol": "SG", "matrix": [1, 0, 0, 1, 780, 420], "alpha": 1, "name": "go"}]}]},
    ]},
}

doc = {
    "format": "openexhibit", "version": 2, "id": "Xas3", "title": "AS3 test", "languages": ["en"], "assets": {},
    "screens": [{"id": "D1", "name": "Main", "width": 1280, "height": 720, "start": "S1", "idleSeconds": 0}],
    "scenes": [{"id": "S1", "name": "Show", "width": 1280, "height": 720, "background": "#000000", "transition": {"type": "cut", "duration": 0},
                "layers": [{"id": "LY1", "name": "Movie", "type": "animation", "x": 0, "y": 0, "w": 1280, "h": 720, "rotation": 0, "opacity": 1, "visible": True,
                            "props": {"animation": "AN1", "fit": "contain", "loop": True, "autoplay": True}}]}],
    "variables": [{"name": "as3", "value": ""}], "rules": [], "timelines": [], "devices": [], "audience": {"decks": []},
    "installation": {"template": "Kiosk", "nodes": [{"id": "pc1", "name": "PC"}], "surfaces": [], "viewer": [0, 1.6, 0],
                     "outputs": [{"id": "O1", "name": "Monitor", "node": "pc1", "kind": "touch", "display": {"monitor": "", "index": 0, "region": []}, "resolution": [1280, 720], "rotation": 0, "flipX": False, "flipY": False,
                                  "source": {"type": "screen", "screen": "D1", "view": [0, 0, 1, 1]}, "warp": {"corners": [[0, 0], [1, 0], [1, 1], [0, 1]], "grid": {"cols": 2, "rows": 2, "offsets": [[0, 0]] * 4}},
                                  "blend": {"mode": "off", "group": "", "stack": "", "edges": [0, 0, 0, 0], "feather": 1, "curve": 2, "gamma": 2.2}, "masks": [], "color": {"brightness": 0, "contrast": 1, "saturation": 1, "gamma": 1, "gain": [1, 1, 1], "blackLift": 0}, "touch": True, "audio": True}]},
    "settings": {"idleSeconds": 0, "autoplay": "", "hideCursor": False}, "plugins": [], "extensions": {}, "animations": [anim],
}
(EX / "exhibit.json").write_text(json.dumps(doc))


def wait(fn, seconds=15, step=0.2):
    end = time.time() + seconds
    last = None
    while time.time() < end:
        try:
            last = fn()
            if last:
                return last
        except Exception as e:  # noqa: BLE001
            last = e
        time.sleep(step)
    raise AssertionError(f"timed out; last: {last}")


errors = []
core = Core(exhibit=EX, mode="serve", port=8917, monitors="1280x720")
try:
    with sync_playwright() as p:
        b = browser(p)
        ctx = b.new_context(viewport={"width": 1600, "height": 1000}, accept_downloads=True)
        page = ctx.new_page()
        watch_console(page, errors)
        page.goto(core.url("/studio.html"))
        page.click(".rail button:has-text('Animate'):not([disabled])", timeout=30000)
        page.wait_for_selector(".an-stage canvas")
        time.sleep(0.5)

        # ------------------------------------------------------------ editor: errors and classes
        page.click(".an-side .tabs button:has-text('Errors')")
        wait(lambda: "compiles" in page.locator(".an-side-body").inner_text(), 10)
        page.click(".an-side .tabs button:has-text('Classes')")
        files = page.locator(".an-classlist button").all_inner_texts()
        assert any("Main.as" in f for f in files) and any("Ball.as" in f for f in files), files
        # A typo in the frame script: marked on its line, listed, and clicking it goes back there.
        page.click(".an-side .tabs button:has-text('Actions')")
        ta = page.locator(".an-actions textarea.an-code")
        ta.click()
        page.keyboard.press("Control+End")
        page.keyboard.type("\ntrace(missingName);")
        page.locator(".an-actions").click(position={"x": 5, "y": 5})
        wait(lambda: page.locator(".an-gutter .bad").count() == 1, 10)
        bad_line = page.locator(".an-gutter .bad").inner_text()
        assert bad_line == "5", bad_line
        err = page.locator(".an-actions .an-errors").inner_text()
        assert "1120" in err and "missingName" in err, err
        page.click(".an-side .tabs button:has-text('Errors')")
        page.locator(".an-errors > div:has-text('missingName')").click()
        wait(lambda: page.locator(".an-actions textarea.an-code").count() == 1, 5)
        sel = wait(lambda: page.evaluate("() => { const t = document.querySelector('.an-actions textarea.an-code'); return t.value.slice(t.selectionStart, t.selectionEnd); }"), 5)
        assert sel.strip() == "trace(missingName);", repr(sel)
        page.screenshot(path=str(OUT / "01-error.png"))
        # Fix it (remove the line).
        page.evaluate("""() => { const t = document.querySelector('.an-actions textarea.an-code'); t.setRangeText('', t.selectionStart - 1, t.selectionEnd, 'end'); t.dispatchEvent(new Event('input', {bubbles: true})); t.blur(); }""")
        wait(lambda: page.locator(".an-gutter .bad").count() == 0, 10)
        page.click(".an-side .tabs button:has-text('Errors')")
        wait(lambda: "compiles" in page.locator(".an-side-body").inner_text(), 10)
        print("editor: errors marked and cleared; classes", files)

        # ------------------------------------------------------------ Test
        page.keyboard.press("Control+Enter")
        page.wait_for_selector(".an-test canvas")
        wait(lambda: "main ready 960 true" in page.locator(".an-output").inner_text(), 10)
        out = page.locator(".an-output").inner_text()
        assert "halls 2 Space" in out, out
        x0 = page.evaluate("window.__animTest.root.ball.x")
        time.sleep(0.6)
        x1 = page.evaluate("window.__animTest.root.ball.x")
        assert x1 != x0, (x0, x1)
        assert page.evaluate("window.__animTest.root.ball.speed") == 6
        # The uncaught error at frame 30 names Main.as and its line.
        wait(lambda: "Main.as, line" in page.locator(".an-output").inner_text(), 10)
        out = page.locator(".an-output").inner_text()
        line = next(l for l in out.split("\n") if "Error #1009" in l)
        expected_line = next(i + 1 for i, l in enumerate(MAIN.split("\n")) if "o.boom()" in l)
        assert f"Main.as, line {expected_line}" in line, line
        # Pixels: the yellow panel, the masked strip (left half only), the tween done.
        time.sleep(1.2)
        px = page.evaluate("""() => {
            const c = document.querySelector('.an-test canvas'); const g = c.getContext('2d');
            const s = Math.min(c.width / 960, c.height / 540), ox = (c.width - 960 * s) / 2, oy = (c.height - 540 * s) / 2;
            const at = (x, y) => Array.from(g.getImageData(Math.round(ox + x * s), Math.round(oy + y * s), 1, 1).data);
            return { panel: at(200, 120), stripL: at(320, 50), stripR: at(460, 50), slider: at(420, 420), button: at(840, 450), bg: at(600, 200) };
        }""")
        print("test pixels:", px)
        assert px["panel"][0] > 230 and px["panel"][1] > 180 and px["panel"][2] < 100, px["panel"]
        assert px["stripL"][1] > 140 and px["stripL"][0] < 60, px["stripL"]
        assert px["stripR"][1] < 80, px["stripR"]
        assert px["slider"][0] > 100 and px["slider"][2] > 200 and px["slider"][1] < 60, px["slider"]
        assert px["button"][2] > 200, px["button"]
        # Click the button and press a key.
        box = page.locator(".an-test canvas").bounding_box()
        s = min(box["width"] / 960, box["height"] / 540)
        bx = box["x"] + (box["width"] - 960 * s) / 2 + 840 * s
        by = box["y"] + (box["height"] - 540 * s) / 2 + 450 * s
        page.mouse.move(bx, by)
        page.mouse.down()
        page.mouse.up()
        wait(lambda: "clicked go" in page.locator(".an-output").inner_text(), 5)
        assert 'exhibit.emit("pressed", 1)' in page.locator(".an-output").inner_text()
        page.keyboard.press("ArrowLeft")
        wait(lambda: "key 37" in page.locator(".an-output").inner_text(), 5)
        page.screenshot(path=str(OUT / "02-test.png"))
        print("test output:", page.locator(".an-output").inner_text().split("\n")[1:8])
        page.keyboard.press("Escape")
        time.sleep(0.3)

        # ------------------------------------------------------------ Export HTML
        with page.expect_download() as dl:
            page.click(".an-top button:has-text('Export HTML…')")
        path = OUT / "exported-as3.html"
        dl.value.save_as(str(path))
        ex = ctx.new_page()
        logs = []
        ex.on("console", lambda m: logs.append(m.text))
        ex.on("pageerror", lambda e: errors.append(f"export pageerror: {e}"))
        ex.goto(path.as_uri())
        # Console events reach Python during Playwright calls: evaluate something while waiting.
        wait(lambda: ex.evaluate("1") and any("main ready" in l for l in logs), 10)
        wait(lambda: ex.evaluate("window.animation && window.animation.root && window.animation.root.ball.x > 100"), 10)
        epx = ex.evaluate("""() => {
            const c = document.getElementById('stage'); const g = c.getContext('2d');
            const s = Math.min(c.width / 960, c.height / 540), ox = (c.width - 960 * s) / 2, oy = (c.height - 540 * s) / 2;
            return Array.from(g.getImageData(Math.round(ox + 200 * s), Math.round(oy + 120 * s), 1, 1).data);
        }""")
        assert epx[0] > 230 and epx[2] < 100, epx
        assert any("halls 2 Space" in l for l in logs), logs[:5]
        ex.screenshot(path=str(OUT / "03-exported.png"))
        ex.close()
        print("exported page: console", [l for l in logs if "ready" in l or "halls" in l])

        # ------------------------------------------------------------ in an exhibit (Runner)
        runner = ctx.new_page()
        watch_console(runner, errors)
        runner.goto(core.url("/runner.html?w=out-0"))
        wait(lambda: core.api("/api/session")["vars"].get("as3") == "running", 20)
        time.sleep(1.5)
        runner.screenshot(path=str(OUT / "04-runner.png"))
        from PIL import Image
        import io
        im = Image.open(io.BytesIO(runner.screenshot())).convert("RGB")
        w, h = im.size
        yellow = sum(1 for x in range(0, w, 6) for y in range(0, h, 6) if (lambda c: c[0] > 230 and c[1] > 180 and c[2] < 100)(im.getpixel((x, y))))
        assert yellow > 20, yellow
        print("runner: exhibit variable set, yellow samples", yellow)
        runner.close()
        b.close()
finally:
    core.stop()

# The movie's deliberate error (frame 30) is reported to the console by the exhibit layer: not a failure.
# (and the browser's note about this test reading pixels back several times).
errors = [e for e in errors if "Error #1009" not in e and "Main.as" not in e and "willReadFrequently" not in e]
print("errors:", errors)
if errors:
    sys.exit(1)
print("animate as3 flow OK")
