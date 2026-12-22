"""The Show workspace and show timelines (WATCHOUT-style), on the 26-monsoon-show example (three blended projectors):

Studio
* the stage shows the three displays and their two blend zones; at 6 s the title shows on the stage;
* media dragged from the Media list onto the stage becomes a cue at the playhead (on a free layer), where it was dropped;
  dragging it on the stage moves it; with Keys on, moving it makes keys at the playhead (a tween);
* Space plays the preview and pauses it; a pause cue stops the preview where it is.

Runner (three output windows)
* the show plays with the exhibit; paused at 6 s, the title is on the middle projector and the parts of the stage two
  projectors share (the blend zone) show the same picture — the same video frame — in both windows;
* the L key starts the auxiliary lightning timeline (its trigger); held at its flash, every projector is brighter;
* online, Studio plays the real session from its playhead, and the control cue at 20 s starts the lightning.

python3 tests/e2e/show_flow.py [outdir]
"""
import sys, time, json, tempfile, io
from pathlib import Path
from playwright.sync_api import sync_playwright
sys.path.insert(0, str(Path(__file__).parent))
from harness import Core, browser, watch_console
from PIL import Image, ImageChops, ImageStat

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/oex-show")
OUT.mkdir(parents=True, exist_ok=True)
EX = Path(__file__).resolve().parents[2] / "public/examples/26-monsoon-show"
doc = json.loads((EX / "exhibit.json").read_text())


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


def pump(pages, n=6):
    for _ in range(n):
        for p in pages:
            p.evaluate("1")
        time.sleep(0.2)


def shot(page, clip=None):
    return Image.open(io.BytesIO(page.screenshot(clip=clip) if clip else page.screenshot())).convert("RGB")


def mean(img):
    return sum(ImageStat.Stat(img).mean) / 3


def act(*actions):
    core.api("/api/session/actions", {"actions": list(actions)})


errors = []
core = Core(exhibit=EX, mode="serve", port=8956, monitors="1920x1080,1920x1080,1920x1080")


try:
    with sync_playwright() as p:
        b = browser(p)
        ctx = b.new_context(viewport={"width": 1600, "height": 950})
        page = ctx.new_page()
        watch_console(page, errors)
        core.api("/api/project/save", {"doc": doc, "dir": str(Path(tempfile.mkdtemp(prefix="oex-show-rw-")) / "exhibit")})
        page.goto(core.url("/studio.html"))
        page.click(".rail button:has-text('Show'):not([disabled])", timeout=30000)
        page.wait_for_selector(".sh-top", timeout=20000)
        opts = page.locator(".sh-top select").first.locator("option").all_inner_texts()
        print("timelines:", opts)
        assert opts == ["Monsoon", "Lightning (aux)"], opts
        assert page.locator(".sh-display").count() == 3
        assert page.locator(".sh-zone").count() == 2

        # Where the stage is on the page.
        edge = page.locator(".sh-stage-edge")
        sb = page.locator(".sh-stage").bounding_box()
        ex, ey, ew = (float(edge.get_attribute(a)) for a in ("x", "y", "width"))
        W = doc["screens"][0]["width"]
        zoom = ew / W
        to_page = lambda x, y: (sb["x"] + ex + x * zoom, sb["y"] + ey + y * zoom)

        def set_time(t):
            page.click(".sh-time")
            page.fill("input.sh-time", str(t))
            page.keyboard.press("Enter")
            pump([page], 4)

        def stage_crop(cx, cy, hw, hh):
            x0, y0 = to_page(cx - hw, cy - hh)
            x1, y1 = to_page(cx + hw, cy + hh)
            return shot(page, {"x": x0, "y": y0, "width": x1 - x0, "height": y1 - y0})

        title = next(c for l in doc["timelines"][0]["layers"] for c in l["cues"] if c["id"] == "MC-title")
        set_time(1)
        pump([page], 6)
        before = stage_crop(title["x"], title["y"], 900, 110)
        set_time(6)
        pump([page], 10)
        after = stage_crop(title["x"], title["y"], 900, 110)
        print("title area brightness at 1 s / 6 s:", round(mean(before), 1), round(mean(after), 1))
        assert mean(after) > mean(before) + 12
        page.screenshot(path=str(OUT / "01-stage.png"))

        # Media onto the stage: a cue at the playhead where it was dropped.
        px, py = to_page(W * 0.8, 700)
        page.drag_and_drop(".sh-item:has-text('clouds.png')", ".sh-stage", target_position={"x": px - sb["x"], "y": py - sb["y"]})
        pump([page], 4)
        page.keyboard.press("Control+s")
        time.sleep(0.8)
        saved = core.api("/api/project")["doc"]
        layers = saved["timelines"][0]["layers"]
        new = [c for l in layers for c in l["cues"] if c["id"] not in {x["id"] for L in doc["timelines"][0]["layers"] for x in L["cues"]}]
        print("dropped:", [(c["name"], c["start"], round(c["x"]), round(c["y"])) for c in new], "layers", len(layers))
        assert len(new) == 1 and abs(new[0]["start"] - 6) < 0.05
        assert abs(new[0]["x"] - W * 0.8) < 30 and abs(new[0]["y"] - 700) < 30
        cue = new[0]
        # Drag it on the stage: it moves.
        sx, sy = to_page(cue["x"], cue["y"])
        page.mouse.move(sx, sy)
        page.mouse.down()
        page.mouse.move(sx - 40, sy - 20, steps=4)
        page.mouse.up()
        page.keyboard.press("Control+s")
        time.sleep(0.8)
        moved = next(c for l in core.api("/api/project")["doc"]["timelines"][0]["layers"] for c in l["cues"] if c["id"] == cue["id"])
        print("moved to:", round(moved["x"]), round(moved["y"]))
        assert abs(moved["x"] - (cue["x"] - 40 / zoom)) < 12 and abs(moved["y"] - (cue["y"] - 20 / zoom)) < 12
        # Keys on: a move at another time makes a tween.
        page.keyboard.press("k")
        set_time(10)
        sx, sy = to_page(moved["x"], moved["y"])
        page.mouse.move(sx, sy)
        page.mouse.down()
        page.mouse.move(sx + 60, sy, steps=4)
        page.mouse.up()
        page.keyboard.press("k")
        page.keyboard.press("Control+s")
        time.sleep(0.8)
        keyed = next(c for l in core.api("/api/project")["doc"]["timelines"][0]["layers"] for c in l["cues"] if c["id"] == cue["id"])
        tw = next(t for t in keyed["tweens"] if t["prop"] == "x")
        print("x tween keys:", [(k["at"], round(k["value"])) for k in tw["keys"]])
        assert len(tw["keys"]) == 2 and abs(tw["keys"][1]["at"] - 4) < 0.05 and tw["keys"][1]["value"] > tw["keys"][0]["value"] + 60 / zoom - 15
        page.screenshot(path=str(OUT / "02-dropped.png"))

        # Preview: Space plays and pauses; a pause cue stops it.
        set_time(2)
        page.locator(".sh-stage").click(position={"x": 5, "y": 5})
        page.keyboard.press(" ")
        time.sleep(1.5)
        page.keyboard.press(" ")
        pump([page], 2)
        ph = float(page.locator(".sh-time").inner_text().split(":")[2])
        print("preview played to:", ph)
        assert 2.8 < ph < 4.6, ph
        set_time(5)
        page.keyboard.press("p")
        set_time(4.2)
        page.keyboard.press(" ")
        time.sleep(2.0)
        pump([page], 2)
        ph = float(page.locator(".sh-time").inner_text().split(":")[2])
        print("stopped by the pause cue at:", ph)
        assert abs(ph - 5) < 0.05, ph
        page.keyboard.press("Control+s")
        time.sleep(0.8)

        # The Runner: three projectors.
        wins = []
        for i in range(3):
            w = ctx.new_page()
            watch_console(w, errors)
            w.set_viewport_size({"width": 960, "height": 540})
            w.goto(core.url(f"/runner.html?w=out-{i}"))
            wins.append(w)
        st = wait(lambda: (s := core.api("/api/session")) and s["timelines"].get("T-monsoon", {}).get("playing") and s, 20, page=wins)
        print("show plays with the exhibit:", st["timelines"]["T-monsoon"])
        act({"type": "seek", "timeline": "T-monsoon", "at": 6}, {"type": "pause", "timeline": "T-monsoon"})
        pump(wins, 12)
        time.sleep(1.5)
        pump(wins, 6)
        imgs = [shot(w) for w in wins]
        for i, im in enumerate(imgs):
            im.save(OUT / f"03-out-{i}.png")
        # The title: bright in the middle projector's centre, not in the first's.
        cen = lambda im: im.crop((300, 180, 660, 290))
        print("centre brightness out-0 / out-1:", round(mean(cen(imgs[0])), 1), round(mean(cen(imgs[1])), 1))
        assert mean(cen(imgs[1])) > mean(cen(imgs[0])) + 15
        # Shared part of the stage (blend zone 1–2): edge blending ramps it down in one window and up in the other; at
        # the middle of the overlap both are at the same level, so the two windows match there (the same video frame).
        outs = doc["installation"]["outputs"]
        v0, v1 = outs[0]["source"]["view"], outs[1]["source"]["view"]
        mid = (v1[0] + v0[0] + v0[2]) / 2
        c0 = int(round((mid - v0[0]) / v0[2] * 960)), int(round((mid - v1[0]) / v1[2] * 960))
        a = imgs[0].crop((c0[0] - 2, 20, c0[0] + 2, 520)).resize((1, 50))
        bimg = imgs[1].crop((c0[1] - 2, 20, c0[1] + 2, 520)).resize((1, 50))
        diff = ImageStat.Stat(ImageChops.difference(a, bimg)).mean
        print("blend zone middle: difference between projectors", [round(x, 1) for x in diff], "brightness", round(mean(a), 1), round(mean(bimg), 1))
        assert max(diff) < 8 and mean(a) > 15
        # Elsewhere in the zone the ramps differ (edge blending is on).
        e0 = imgs[0].crop((c0[0] + 30, 20, c0[0] + 34, 520)).resize((1, 50))
        e1 = imgs[1].crop((c0[1] + 30, 20, c0[1] + 34, 520)).resize((1, 50))
        print("blend ramps: towards the edge of projector 1 / into projector 2:", round(mean(e0), 1), round(mean(e1), 1))
        assert mean(e1) > mean(e0) + 3

        # L: the lightning timeline (its trigger).
        wins[2].keyboard.press("l")
        st = wait(lambda: (s := core.api("/api/session"))["timelines"].get("T-lightning", {}).get("shown") and s, 10, page=wins)
        print("L starts the lightning:", st["timelines"]["T-lightning"])
        dark = [mean(shot(w)) for w in wins]
        act({"type": "seek", "timeline": "T-lightning", "at": 0.05}, {"type": "pause", "timeline": "T-lightning"})
        pump(wins, 10)
        lit = [mean(shot(w)) for w in wins]
        print("brightness before / during the flash:", [round(x) for x in dark], [round(x) for x in lit])
        assert all(l > d + 40 for d, l in zip(dark, lit))
        shot(wins[1]).save(OUT / "04-flash.png")
        act({"type": "stop", "timeline": "T-lightning"})

        # Online: Studio plays the real session from its playhead; the 20 s cue starts the lightning. (The Runner
        # windows close first: this computer has no graphics card to spare.)
        for w in wins:
            w.close()
        wins = []
        page.bring_to_front()
        page.click(".sh-online")
        wait(lambda: page.locator(".sh-online.on").count() == 1, 20, page=page)
        page.screenshot(path=str(OUT / "05a-online.png"))
        set_time(19.4)
        wait(lambda: abs(core.api("/api/session")["timelines"]["T-monsoon"]["pos"] - 19.4) < 0.05, 10, page=page)
        page.locator(".sh-stage").click(position={"x": 5, "y": 5})
        page.keyboard.press(" ")
        st = wait(lambda: (s := core.api("/api/session"))["timelines"].get("T-lightning", {}).get("playing") and s, 10, page=[page] + wins)
        print("online: show", st["timelines"]["T-monsoon"]["playing"], "lightning", st["timelines"]["T-lightning"])
        assert st["timelines"]["T-monsoon"]["playing"]
        page.screenshot(path=str(OUT / "05-online.png"))
        b.close()
finally:
    core.stop()

errors = [e for e in errors if "favicon" not in e and "willReadFrequently" not in e]
print("errors:", errors)
assert not errors, errors
print("show flow OK")
