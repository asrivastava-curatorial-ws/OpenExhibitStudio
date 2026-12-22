"""Film: multicam editing and keyboard shortcuts.

* three cameras of one event (red, green and blue pictures; the same clicks, each starting later) become a
  multicam clip lined up by their sound;
* the multicam clip goes onto the timeline from the source viewer (F9); the multicam viewer shows the three angles;
* cuts to other angles at the playhead with 2, and with 3 while the timeline plays; Alt+1 switches a whole piece;
  the timeline viewer shows each angle's colour;
* a keyboard shortcut added in Film settings → Keyboard shortcuts (kept by the core) adds a marker;
* the EDL export lists the cameras' files (and their own times) in place of the multicam clip.

Needs FFmpeg on the PATH (or OEX_FFMPEG). python3 tests/e2e/film_multicam.py [outdir]
"""
import io, sys, time, json, shutil, subprocess, tempfile
from pathlib import Path
from playwright.sync_api import sync_playwright
sys.path.insert(0, str(Path(__file__).parent))
from harness import Core, browser, watch_console

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/oex-film-multicam")
OUT.mkdir(parents=True, exist_ok=True)
FF = shutil.which("ffmpeg")
if not FF:
    print("SKIP: FFmpeg not found")
    sys.exit(0)

MEDIA = Path(tempfile.mkdtemp(prefix="oex-mc-media-"))
run = lambda *a: subprocess.run([FF, "-hide_banner", "-loglevel", "error", "-y", *a], check=True)
CLICKS = "+".join(f"between(t,{a},{a + 0.08})" for a in (0.5, 1.7, 2.2, 3.9, 5.1, 6.6, 7.3))
BEEPS = f"aevalsrc=exprs='0.8*sin(2*PI*880*t)*({CLICKS})':s=48000:d=9"
# Each camera started later than the first: its sound begins that much later in the event.
for name, colour, late in [("red", "0xd03020", 0.0), ("green", "0x30b040", 1.0), ("blue", "0x3050e0", 0.4)]:
    run("-f", "lavfi", "-i", f"color=c={colour}:s=320x180:r=25:d=7", "-f", "lavfi", "-i", BEEPS,
        "-filter_complex", f"[1:a]atrim=start={late},asetpts=PTS-STARTPTS[a]", "-map", "0:v", "-map", "[a]",
        "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", str(MEDIA / f"{name}.mp4"))


def avg(png):
    from PIL import Image
    im = Image.open(io.BytesIO(png)).convert("RGB").resize((32, 18))
    px = list(im.get_flattened_data()) if hasattr(im, "get_flattened_data") else list(im.getdata())
    return tuple(sum(p[k] for p in px) / len(px) for k in range(3))


def colour_of(png):
    r, g, b = avg(png)
    top = max(r, g, b)
    if top < 60:
        return "dark"
    return "red" if top == r else "green" if top == g else "blue"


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


ex = Path(tempfile.mkdtemp(prefix="oex-mc-ex-")) / "exhibit"
doc = {
    "format": "openexhibit", "version": 2, "id": "Xmc", "title": "Multicam", "languages": ["en"], "assets": {},
    "screens": [{"id": "D1", "name": "Main", "width": 1280, "height": 720, "start": "S1", "idleSeconds": 0}],
    "scenes": [{"id": "S1", "name": "Show", "width": 1280, "height": 720, "background": "#202020", "transition": {"type": "cut", "duration": 0}, "layers": []}],
    "variables": [], "rules": [], "timelines": [], "devices": [], "audience": {"decks": []},
    "installation": {"template": "Kiosk", "nodes": [{"id": "pc1", "name": "PC"}], "surfaces": [], "viewer": [0, 1.6, 0], "outputs": []},
    "settings": {"idleSeconds": 0, "autoplay": "", "hideCursor": False}, "plugins": [], "extensions": {},
}

errors = []
core = Core(mode="serve", port=9043)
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

        # ---------------------------------------------------------------- three cameras into the pool
        page.click(".fm-pagebar button:has-text('Media')")
        page.wait_for_selector(".fm-storage .fm-place")
        time.sleep(0.5)
        page.fill(".fm-files-bar input.mono", str(MEDIA))
        page.press(".fm-files-bar input.mono", "Enter")
        page.wait_for_selector(".fm-file:has-text('red.mp4')")
        page.click(".fm-file:has-text('red.mp4')")
        page.click(".fm-file:has-text('green.mp4')", modifiers=["Control"])
        page.click(".fm-file:has-text('blue.mp4')", modifiers=["Control"])
        page.click(".fm-files-bar button:has-text('Add to the pool')")
        wait(lambda: page.locator(".fm-pool-tile").count() == 4, 30, page)

        # ---------------------------------------------------------------- a multicam clip lined up by sound
        page.click(".fm-pool-tile:has-text('red')")
        page.click(".fm-pool-tile:has-text('green')", modifiers=["Control"])
        page.click(".fm-pool-tile:has-text('blue')", modifiers=["Control"])
        page.click(".fm-pool-tile:has-text('blue')", button="right")
        page.click(".ctxmenu button:has-text('New multicam clip from the selected clips')")
        page.click(".modal button.choice:has-text('Lined up by their sound')")
        m = wait(lambda: page.evaluate("() => window.__film?.().multicams[0]"), 30, page)
        offs = {a["name"]: round(a["offset"], 3) for a in m["angles"]}
        print("multicam:", m["name"], offs, "length", round(m["length"], 2))
        assert abs(offs["red"]) < 0.03 and abs(offs["green"] + 1.0) < 0.03 and abs(offs["blue"] + 0.4) < 0.03, offs

        # ---------------------------------------------------------------- onto the timeline from the source viewer
        page.click(".fm-pagebar button:has-text('Edit')")
        page.wait_for_selector(".fm-edit-page")
        page.dblclick(".fm-edit-left .fm-pool-tile:has-text('Multicam 1')")
        page.wait_for_selector(".fm-viewer:has(.fm-vname:text-is('Multicam 1'))")
        page.keyboard.press("F9")
        wait(lambda: page.locator(".fm-clip.multicam").count() == 2, 10, page)

        def pieces(kind="video"):
            return page.evaluate("""(kind) => { const tl = window.__filmTimeline(); const ids = new Set(tl.tracks.filter((t) => t.kind === kind).map((t) => t.id));
                return tl.clips.filter((c) => ids.has(c.track)).sort((a, b) => a.start - b.start)
                  .map((c) => [c.start, c.length, kind === 'audio' ? (c.src.audioAngle ?? c.src.angle) : c.src.angle, c.link]); }""", kind)
        print("placed:", pieces(), pieces("audio"))
        assert pieces()[0][:3] == [0, round(m["length"] * 25), 0], pieces()

        # ---------------------------------------------------------------- the multicam viewer
        page.click(".fm-tl-rlane", position={"x": 25 * 3 + 1, "y": 10})
        page.click(".fm-viewer button[title^='Multicam']")
        page.wait_for_selector(".fm-mc-tile >> nth=2")
        time.sleep(1.5)
        tiles = [colour_of(page.locator(".fm-mc-tile .fm-mc-pic").nth(i).screenshot()) for i in range(3)]
        print("angles:", tiles)
        assert tiles == ["red", "green", "blue"], tiles
        page.screenshot(path=str(OUT / "01-multicam-viewer.png"))

        # Cut to angle 2 at frame 25.
        page.keyboard.press("2")
        wait(lambda: len(pieces()) == 2, 10, page)
        v, a = pieces(), pieces("audio")
        print("after 2:", v, a)
        assert [x[:3] for x in v][:2] == [[0, 25, 0], [25, v[1][1], 1]] and [x[2] for x in a] == [0, 1], (v, a)
        assert v[1][3] == a[1][3] and v[1][3] != v[0][3], "the pieces after the cut are not linked together"
        # While playing: 3 cuts to the third angle.
        page.keyboard.press("Space")
        time.sleep(1.2)
        page.keyboard.press("3")
        time.sleep(0.4)
        page.keyboard.press("Space")
        v = wait(lambda: len(pieces()) == 3 and pieces(), 10, page)
        print("after 3 while playing:", v, pieces("audio"))
        assert v[2][2] == 2 and v[2][0] > 30, v
        third = v[2][0]
        # The timeline viewer shows each angle.
        seen = []
        for f in (10, 28, third + 3):
            page.click(".fm-tl-rlane", position={"x": f * 3 + 1, "y": 10})
            time.sleep(1.2)
            seen.append(colour_of(page.locator(TL_VIEW).screenshot()))
        print("timeline viewer:", seen)
        assert seen == ["red", "green", "blue"], seen
        # Alt+1 switches the whole piece under the playhead (no cut).
        page.keyboard.press("Alt+1")
        wait(lambda: pieces()[2][2] == 0, 10, page)
        assert len(pieces()) == 3

        # ---------------------------------------------------------------- a keyboard shortcut of my own
        page.click(".fm-top button[title='Film settings']")
        page.click(".modal button:has-text('Keyboard shortcuts…')")
        page.wait_for_selector(".fm-keys")
        page.fill(".modal input[placeholder='Find an action or a key']", "marker")
        row = page.locator(".fm-keys-row:has(span:text-is('Add a marker'))")
        row.locator("button[title='Add keys']").click()
        page.keyboard.press("Control+Shift+KeyM")
        wait(lambda: "M" in row.inner_text() and row.locator(".fm-key").count() == 2, 5, page)
        page.click(".modal button.primary:has-text('Save')")
        kept = wait(lambda: core.api("/api/film/keys")["keys"].get("add-marker"), 10, page)
        print("kept:", kept)
        assert kept == ["M", "Ctrl+Shift+M"], kept
        before = page.evaluate("() => window.__filmTimeline().markers.length")
        page.keyboard.press("Control+Shift+KeyM")
        wait(lambda: page.evaluate("() => window.__filmTimeline().markers.length") == before + 1, 10, page)

        # ---------------------------------------------------------------- EDL: the cameras' files
        page.click(".fm-top button:has-text('Interchange')")
        with page.expect_download() as dl:
            page.click(".ctxmenu button:has-text('Export this timeline: EDL…')")
        edl = Path(dl.value.path()).read_text()
        print("EDL:", [l for l in edl.splitlines() if l.startswith("00")])
        events = [l.split()[1] for l in edl.splitlines() if l[:3].isdigit() and l.split()[2] == "V"]
        assert events == ["RED", "GREEN", "RED"], events
        # Green came in at 1 s of the event, which is the start of its own file (it started 1 s late).
        green = next(l.split() for l in edl.splitlines() if l.startswith("002"))
        assert green[4] == "00:00:00:00" and green[6] == "01:00:01:00", green
        page.screenshot(path=str(OUT / "02-edit.png"))
        b.close()
    bad = [e for e in errors if "favicon" not in e]
    assert not bad, "console errors:\n" + "\n".join(bad[:20])
    print("FILM MULTICAM OK")
finally:
    core.stop()
