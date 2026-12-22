"""The Film workspace from footage to an exhibit:

* Media page: a folder of this computer browsed, a video (H.264 + sound), a ProRes movie and a picture brought into
  the media pool; the ProRes file gets optimised media (the viewer cannot play it) and still plays;
* Edit page: a source marked in and out and inserted (F9), another appended (Shift+F12), the playhead split (Ctrl+B),
  a piece ripple-deleted and undone, a clip's end trimmed by dragging, a dissolve added (Ctrl+T), a title from the
  effects library; playing moves the playhead and the viewer shows the picture;
* Colour page: saturation 0 makes the clip grey in the viewer; a serial node; a still grabbed;
* Sound page: the mix measured (BS.1770);
* Deliver page: a marked part rendered with FFmpeg into the exhibit's media (H.264 + AAC, the right number of frames);
* Interchange: the timeline exported as EDL and OpenTimelineIO, and the OTIO read back as a new timeline;
* a Film layer in a scene plays the timeline on an output (no render needed).

Needs FFmpeg on the PATH (or OEX_FFMPEG). python3 tests/e2e/film_flow.py [outdir]
"""
import io, sys, time, json, shutil, subprocess, tempfile
from pathlib import Path
from playwright.sync_api import sync_playwright
sys.path.insert(0, str(Path(__file__).parent))
from harness import Core, browser, watch_console

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/oex-film-e2e")
OUT.mkdir(parents=True, exist_ok=True)
FF = shutil.which("ffmpeg")
if not FF:
    print("SKIP: FFmpeg not found")
    sys.exit(0)

MEDIA = Path(tempfile.mkdtemp(prefix="oex-film-media-"))
run = lambda *a: subprocess.run([FF, "-hide_banner", "-loglevel", "error", "-y", *a], check=True)
run("-f", "lavfi", "-i", "testsrc2=size=640x360:rate=25:duration=4", "-f", "lavfi", "-i", "sine=frequency=440:duration=4:sample_rate=48000",
    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", str(MEDIA / "harbour.mp4"))
run("-f", "lavfi", "-i", "smptehdbars=size=640x360:rate=25:duration=3", "-f", "lavfi", "-i", "sine=frequency=660:duration=3:sample_rate=48000",
    "-c:v", "prores_ks", "-profile:v", "2", "-c:a", "pcm_s16le", "-shortest", str(MEDIA / "bars.mov"))
run("-f", "lavfi", "-i", "mandelbrot=size=800x600:end_pts=1", "-frames:v", "1", str(MEDIA / "fractal.png"))


def avg(png, box=None):
    from PIL import Image
    im = Image.open(io.BytesIO(png)).convert("RGB")
    if box:
        im = im.crop(box)
    im = im.resize((48, 27))
    px = list(im.get_flattened_data()) if hasattr(im, "get_flattened_data") else list(im.getdata())
    mean = tuple(sum(p[k] for p in px) / len(px) for k in range(3))
    sat = sum(max(p) - min(p) for p in px) / len(px)
    return mean, sat


def wait(fn, seconds=20, page=None, step=0.25):
    end = time.time() + seconds
    last = None
    while time.time() < end:
        try:
            if page:
                page.evaluate("1")
            last = fn()
            if last:
                return last
        except Exception as e:  # noqa: BLE001
            last = e
        time.sleep(step)
    raise AssertionError(f"timed out; last: {last}")


ex = Path(tempfile.mkdtemp(prefix="oex-film-ex-")) / "exhibit"
doc = {
    "format": "openexhibit", "version": 2, "id": "Xfilm", "title": "Film", "languages": ["en"], "assets": {},
    "screens": [{"id": "D1", "name": "Main", "width": 1280, "height": 720, "start": "S1", "idleSeconds": 0}],
    "scenes": [{"id": "S1", "name": "Show", "width": 1280, "height": 720, "background": "#202020", "transition": {"type": "cut", "duration": 0}, "layers": []}],
    "variables": [], "rules": [], "timelines": [], "devices": [], "audience": {"decks": []},
    "installation": {"template": "Kiosk", "nodes": [{"id": "pc1", "name": "PC"}], "surfaces": [], "viewer": [0, 1.6, 0],
                     "outputs": [{"id": "O1", "name": "Monitor", "node": "pc1", "kind": "touch", "display": {"monitor": "", "index": 0, "region": []}, "resolution": [1280, 720], "rotation": 0, "flipX": False, "flipY": False,
                                  "source": {"type": "screen", "screen": "D1", "view": [0, 0, 1, 1]}, "warp": {"corners": [[0, 0], [1, 0], [1, 1], [0, 1]], "grid": {"cols": 2, "rows": 2, "offsets": [[0, 0]] * 4}},
                                  "blend": {"mode": "off", "group": "", "stack": "", "edges": [0, 0, 0, 0], "feather": 1, "curve": 2, "gamma": 2.2}, "masks": [], "color": {"brightness": 0, "contrast": 1, "saturation": 1, "gamma": 1, "gain": [1, 1, 1], "blackLift": 0}, "touch": True, "audio": True}]},
    "settings": {"idleSeconds": 0, "autoplay": "", "hideCursor": False}, "plugins": [], "extensions": {},
}

errors = []
core = Core(mode="serve", port=9041, monitors="1280x720")
TL_VIEW = ".fm-viewer:has(.fm-vname:text-is('Timeline 1')) .fm-hole"
try:
    core.api("/api/project/new", {"doc": doc, "dir": str(ex)})
    with sync_playwright() as p:
        b = browser(p)
        ctx = b.new_context(viewport={"width": 1600, "height": 950}, accept_downloads=True)
        page = ctx.new_page()
        watch_console(page, errors)
        page.goto(core.url("/studio.html"))
        page.click(".rail button:has-text('Film'):not([disabled])", timeout=30000)
        page.click("button:has-text('New film…')", timeout=20000)
        page.click(".modal button.primary:has-text('Create')")
        page.wait_for_selector(".fm-ws", timeout=20000)
        page.wait_for_selector(".fm-top .pill:has-text('FFmpeg')", timeout=20000)

        # ---------------------------------------------------------------- media
        page.click(".fm-pagebar button:has-text('Media')")
        page.wait_for_selector(".fm-storage .fm-place")
        time.sleep(0.5)
        page.fill(".fm-files-bar input.mono", str(MEDIA))
        page.press(".fm-files-bar input.mono", "Enter")
        page.wait_for_selector(".fm-file:has-text('harbour.mp4')")
        page.click(".fm-file:has-text('harbour.mp4')")
        page.click(".fm-file:has-text('bars.mov')", modifiers=["Control"])
        page.click(".fm-file:has-text('fractal.png')", modifiers=["Control"])
        page.click(".fm-files-bar button:has-text('Add to the pool')")
        wait(lambda: page.locator(".fm-pool-tile").count() == 4, 30, page)
        names = page.locator(".fm-pool-tile .fm-tile-name").all_inner_texts()
        print("pool:", names)
        assert {"harbour", "bars", "fractal"} <= set(names), names
        # The ProRes movie gets optimised media.
        wait(lambda: page.locator(".fm-pool-tile:has-text('bars') .fm-tile-badge").count() == 1, 60, page)
        page.dblclick(".fm-pool-tile:has-text('bars')")
        time.sleep(1.5)
        hole = page.locator(".fm-media-view .fm-hole")
        mean, sat = avg(hole.screenshot())
        print("bars in the source viewer:", [round(x) for x in mean], round(sat))
        assert sat > 60, "the optimised ProRes did not show"
        page.screenshot(path=str(OUT / "01-media.png"))

        # ---------------------------------------------------------------- edit
        page.click(".fm-pagebar button:has-text('Edit')")
        page.wait_for_selector(".fm-edit-page")
        page.dblclick(".fm-edit-left .fm-pool-tile:has-text('harbour')")
        page.wait_for_selector(".fm-viewer:has(.fm-vname:text-is('harbour.mp4'))")
        # Marks at 1 s and 3 s (25 fps): seek with the arrows, I and O.
        for _ in range(25):
            page.keyboard.press("ArrowRight")
        page.keyboard.press("i")
        page.keyboard.press("Shift+ArrowRight")
        page.keyboard.press("Shift+ArrowRight")
        page.keyboard.press("o")
        page.keyboard.press("F9")
        wait(lambda: page.locator(".fm-clip.video").count() == 1, 10, page)
        page.dblclick(".fm-edit-left .fm-pool-tile:has-text('bars')")
        time.sleep(0.5)
        page.keyboard.press("Shift+F12")
        wait(lambda: page.locator(".fm-clip.video").count() == 2, 10, page)

        def clips():
            return page.evaluate("""() => { const tl = window.__filmTimeline?.(); return tl ? tl.clips.map((c) => [c.name, c.start, c.length, c.in]).sort((a, b) => a[1] - b[1]) : null; }""")
        print("after insert and append:", clips())
        cl = clips()
        vids = [c for c in cl if c[0] == "harbour"]
        assert vids and vids[0][1] == 0 and vids[0][2] == 51 and abs(vids[0][3] - 1.0) < 1e-6, cl
        # Split at the playhead (frame 20) and ripple-delete the first piece, then undo.
        page.click(".fm-tl-rlane", position={"x": 20 * 3 + 1, "y": 10})
        page.keyboard.press("Control+b")
        wait(lambda: len([c for c in clips() if c[0] == "harbour"]) == 4, 10, page)
        first = page.locator(".fm-clip.video").first
        first.click()
        page.keyboard.press("Delete")
        wait(lambda: min(c[1] for c in clips()) == 0 and len(clips()) == 4, 10, page)
        print("after ripple delete:", clips())
        assert max(c[1] + c[2] for c in clips()) == 51 - 20 + 75, clips()
        page.keyboard.press("Control+z")
        wait(lambda: len(clips()) == 6, 10, page)
        # Trim the bars clip's end by dragging it 10 frames left (3 px a frame).
        bars = page.locator(".fm-clip.video:has-text('bars')")
        bb = bars.bounding_box()
        page.mouse.move(bb["x"] + bb["width"] - 2, bb["y"] + bb["height"] / 2)
        page.mouse.down()
        page.mouse.move(bb["x"] + bb["width"] - 2 - 30, bb["y"] + bb["height"] / 2, steps=5)
        page.mouse.up()
        wait(lambda: [c for c in clips() if c[0] == "bars"][0][2] == 65, 10, page)
        # A dissolve at the cut into bars, and a title.
        bars.click()
        page.keyboard.press("Control+t")
        page.wait_for_selector(".fm-trans")
        page.click(".fm-edit-left .tabs button:has-text('Effects')")
        page.click(".fm-lib-groups button:has-text('Titles')")
        page.dblclick(".fm-lib-item:has-text('Lower third')")
        wait(lambda: page.locator(".fm-clip.title").count() == 1, 10, page)
        page.screenshot(path=str(OUT / "02-edit.png"))
        # Play from the start: the playhead moves and the picture shows.
        page.click(".fm-tl-rlane", position={"x": 2, "y": 10})
        page.keyboard.press("Escape")
        page.keyboard.press("Space")
        time.sleep(2.5)
        page.keyboard.press("Space")
        head = page.evaluate("() => window.__filmHead?.()")
        print("playhead after 2.5 s:", head)
        assert head and head > 25, head
        mean, sat = avg(page.locator(TL_VIEW).screenshot())
        print("timeline viewer:", [round(x) for x in mean], round(sat))
        assert sat > 40, "the timeline viewer is blank"

        # ---------------------------------------------------------------- colour
        page.click(".fm-pagebar button:has-text('Colour')")
        page.wait_for_selector(".fm-colour-page")
        page.click(".fm-clipstrip .fm-cs >> nth=0")
        time.sleep(1)
        inp = page.locator(".fm-palette-body label.field:has(> span:text-is('Saturation')) input")
        inp.fill("0")
        inp.press("Enter")
        time.sleep(1.5)
        mean, sat = avg(page.locator(TL_VIEW).screenshot())
        print("graded viewer:", [round(x) for x in mean], round(sat))
        assert sat < 8, "saturation 0 did not make the picture grey"
        page.click(".fm-nodes-bar button:has-text('Serial')")
        wait(lambda: page.locator(".fm-nodes-svg .fm-node.corrector").count() == 2, 5, page)
        page.click(".fm-gallery button:has-text('Grab still')")
        wait(lambda: page.locator(".fm-still").count() == 1, 5, page)
        page.screenshot(path=str(OUT / "03-colour.png"))

        # ---------------------------------------------------------------- sound
        page.click(".fm-pagebar button:has-text('Sound')")
        page.wait_for_selector(".fm-sound-page")
        page.click("button:has-text('Measure the mix')")
        wait(lambda: page.locator(".fm-loud table.fm-meta").count() > 0, 120, page)
        loud = page.locator(".fm-loud table.fm-meta").inner_text()
        print("loudness:", loud.replace("\n", " | "))
        integrated = float(loud.split("Integrated")[1].split("LUFS")[0].strip().replace("−", "-"))
        assert -26 < integrated < -18, integrated
        page.screenshot(path=str(OUT / "04-sound.png"))

        # ---------------------------------------------------------------- deliver (a short marked part, small)
        page.click(".fm-pagebar button:has-text('Deliver')")
        page.wait_for_selector(".fm-deliver-page")
        page.evaluate("() => window.__filmMarks?.(40, 52)")
        page.click(".fm-presets button:has-text('Exhibit kiosks')")
        name = page.locator(".fm-render-settings label.field:has(> span:text-is('File name')) input")
        name.fill("film-part")
        name.press("Enter")
        page.click(".fm-render-settings button.ghost:text-is('720p')")
        page.locator(".fm-render-settings label.field:has(> span:text-is('Range')) select").select_option("inout")
        page.click("button:has-text('Add to the render queue')")
        page.click(".fm-queue button:has-text('Render all')")
        wait(lambda: page.locator(".fm-job .status-done, .fm-job .status-failed").count() > 0, 600, page, step=1)
        job = page.locator(".fm-job").inner_text()
        print("render:", job.replace("\n", " | "))
        assert "Done" in job, job
        out = next((ex / "assets" / "renders").glob("film-part*.mp4"))
        probe = json.loads(subprocess.run(["ffprobe", "-v", "error", "-show_entries", "stream=codec_type,codec_name,width,height,nb_frames", "-of", "json", str(out)], capture_output=True, text=True).stdout)
        streams = {s["codec_type"]: s for s in probe["streams"]}
        print("rendered:", streams)
        assert streams["video"]["codec_name"] == "h264" and streams["video"]["width"] == 1280 and int(streams["video"]["nb_frames"]) == 12, streams
        assert streams["audio"]["codec_name"] == "aac", streams
        page.screenshot(path=str(OUT / "05-deliver.png"))

        # ---------------------------------------------------------------- interchange
        texts = {}
        for kind, label in [("edl", "EDL…"), ("otio", "OpenTimelineIO…")]:
            page.click(".fm-top button:has-text('Interchange')")
            with page.expect_download() as dl:
                page.click(f".ctxmenu button:has-text('Export this timeline: {label}')")
            texts[kind] = Path(dl.value.path()).read_text()
        print("EDL:", texts["edl"].splitlines()[:6])
        assert "harbour" in texts["edl"].lower() and "* FROM CLIP NAME: bars.mov" in texts["edl"], texts["edl"][:400]
        otio = json.loads(texts["otio"])
        assert otio["OTIO_SCHEMA"] == "Timeline.1" and len(otio["tracks"]["children"]) >= 3
        otio_file = OUT / "back.otio"
        otio_file.write_text(texts["otio"])
        page.click(".fm-top button:has-text('Interchange')")
        with page.expect_file_chooser() as fc:
            page.click(".ctxmenu button:has-text('Import a timeline: OpenTimelineIO')")
        fc.value.set_files(str(otio_file))
        wait(lambda: page.locator(".fm-top select >> nth=1").locator("option").count() == 2, 10, page)
        back = clips()
        print("read back:", back)
        assert len([c for c in back if c[0] == "harbour"]) >= 2 and any(c[0] == "bars" for c in back), back

        # ---------------------------------------------------------------- a Film layer in a scene
        page.keyboard.press("Control+s")
        time.sleep(1.5)
        saved = json.loads((ex / "exhibit.json").read_text())
        film = saved["films"][0]
        first_tl = film["timelines"][0]["id"]
        saved["scenes"][0]["layers"].append({"id": "LF", "type": "film", "name": "Film", "x": 0, "y": 0, "w": 1280, "h": 720, "rotation": 0, "opacity": 1, "visible": True, "locked": False,
                                            "props": {"film": film["id"], "timeline": first_tl, "fit": "contain", "autoplay": True, "loop": True, "sound": False, "volume": 1, "subtitles": "none", "poster": 0}})
        core.api("/api/project/save", {"doc": saved, "dir": str(ex)})
        runner = b.new_page(viewport={"width": 1280, "height": 720})
        watch_console(runner, errors)
        runner.goto(core.url("/runner.html?w=out-0"))

        def film_shows():
            m, s = avg(runner.screenshot())
            return s > 40 and (m, s)
        print("film layer:", wait(film_shows, 30, runner))
        runner.screenshot(path=str(OUT / "06-runner.png"))
        b.close()
    bad = [e for e in errors if "favicon" not in e]
    assert not bad, "console errors:\n" + "\n".join(bad[:20])
    print("FILM FLOW OK")
finally:
    core.stop()
