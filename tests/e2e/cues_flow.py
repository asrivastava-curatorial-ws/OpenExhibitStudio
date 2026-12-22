"""Show control (Cues workspace) in the studio, the runner and the phone remote:

* a cue list made in the Cues workspace: a picture (video cue) that auto-continues into a text cue, a fade that
  fades the picture out and stops it, a light cue (Art-Net received on a local port), a looping sound;
* GO (Space) starts Try it and runs the cue standing by; the runner shows the picture over the scene; the fade
  takes it away; the light level arrives; the sound plays in the page;
* Escape fades everything out (panic); a hotkey trigger starts a cue; Ctrl+G groups cues;
* the phone remote's GO runs the cue standing by.

python3 tests/e2e/cues_flow.py [outdir]
"""
import sys, time, json, tempfile, hashlib, struct, zlib, io, math, socket
from pathlib import Path
from playwright.sync_api import sync_playwright
sys.path.insert(0, str(Path(__file__).parent))
from harness import Core, browser, watch_console

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/oex-cues")
OUT.mkdir(parents=True, exist_ok=True)
EX = Path(tempfile.mkdtemp(prefix="oex-cues-ex-"))
(EX / "assets").mkdir()
ARTNET_PORT = 16454


def png_solid(c, n=64):
    rows = b"".join(b"\x00" + bytes(c) * n for _ in range(n))
    chunk = lambda t, d: struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xffffffff)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", n, n, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b"")


def wav_tone(seconds=2.0, rate=22050, hz=440):
    n = int(seconds * rate)
    data = b"".join(struct.pack("<h", int(12000 * math.sin(2 * math.pi * hz * i / rate))) for i in range(n))
    return b"RIFF" + struct.pack("<I", 36 + len(data)) + b"WAVEfmt " + struct.pack("<IHHIIHH", 16, 1, 1, rate, rate * 2, 2, 16) + b"data" + struct.pack("<I", len(data)) + data


MAGENTA = (255, 0, 255)
pic = png_solid(MAGENTA)
tone = wav_tone()
(EX / "assets/pic.png").write_bytes(pic)
(EX / "assets/tone.wav").write_bytes(tone)
asset = lambda id_, name, kind, data, **kw: {"id": id_, "name": name, "path": f"assets/{name}", "kind": kind, "sha256": hashlib.sha256(data).hexdigest(), "size": len(data), **kw}

doc = {
    "format": "openexhibit", "version": 2, "id": "Xcq", "title": "Cues test", "languages": ["en"],
    "assets": {"A1": asset("A1", "pic.png", "image", pic, width=64, height=64), "A2": asset("A2", "tone.wav", "audio", tone, duration=2.0)},
    "screens": [{"id": "D1", "name": "Main", "width": 1920, "height": 1080, "start": "S1", "idleSeconds": 0}],
    "scenes": [{"id": "S1", "name": "Show", "width": 1920, "height": 1080, "background": "#000000", "transition": {"type": "cut", "duration": 0}, "layers": []}],
    "variables": [], "rules": [], "timelines": [], "devices": [], "audience": {"decks": []},
    "lighting": {"fixtures": [], "outputs": [{"id": "L1", "name": "Test node", "on": True, "protocol": "artnet", "host": f"127.0.0.1:{ARTNET_PORT}", "source": {"type": "screen", "screen": "D1"}, "fps": 30, "master": 1, "gamma": 1, "fixtures": []}]},
    "installation": {"template": "Kiosk", "nodes": [{"id": "pc1", "name": "PC"}], "surfaces": [], "viewer": [0, 1.6, 0],
                     "outputs": [{"id": "O1", "name": "Monitor", "node": "pc1", "kind": "touch", "display": {"monitor": "", "index": 0, "region": []}, "resolution": [1920, 1080], "rotation": 0, "flipX": False, "flipY": False,
                                  "source": {"type": "screen", "screen": "D1", "view": [0, 0, 1, 1]}, "warp": {"corners": [[0, 0], [1, 0], [1, 1], [0, 1]], "grid": {"cols": 2, "rows": 2, "offsets": [[0, 0]] * 4}},
                                  "blend": {"mode": "off", "group": "", "stack": "", "edges": [0, 0, 0, 0], "feather": 1, "curve": 2, "gamma": 2.2}, "masks": [], "color": {"brightness": 0, "contrast": 1, "saturation": 1, "gamma": 1, "gain": [1, 1, 1], "blackLift": 0}, "touch": True, "audio": True}]},
    "settings": {"idleSeconds": 0, "autoplay": "", "hideCursor": False}, "plugins": [], "extensions": {},
}
(EX / "exhibit.json").write_text(json.dumps(doc))


def wait(fn, seconds=15, step=0.2, page=None):
    end = time.time() + seconds
    last = None
    while time.time() < end:
        try:
            if page is not None:
                page.evaluate("1")
            last = fn()
            if last:
                return last
        except Exception as e:  # noqa: BLE001
            last = e
        time.sleep(step)
    raise AssertionError(f"timed out; last: {last}")


def near(c, want, tol=60):
    return all(abs(c[i] - want[i]) <= tol for i in range(3))


# Art-Net arriving from light cues.
udp = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
udp.bind(("127.0.0.1", ARTNET_PORT))
udp.setblocking(False)
dmx = {}


def read_artnet():
    while True:
        try:
            pkt = udp.recv(1024)
        except BlockingIOError:
            return
        if pkt[:8] != b"Art-Net\x00" or struct.unpack("<H", pkt[8:10])[0] != 0x5000:
            continue
        uni = struct.unpack("<H", pkt[14:16])[0]
        n = struct.unpack(">H", pkt[16:18])[0]
        dmx[uni] = pkt[18:18 + n]


errors = []
core = Core(exhibit=EX, mode="serve", port=8924, monitors="1920x1080")
try:
    with sync_playwright() as p:
        b = browser(p)
        ctx = b.new_context(viewport={"width": 1600, "height": 1000})
        page = ctx.new_page()
        watch_console(page, errors)
        core.api("/api/project/save", {"doc": doc, "dir": str(Path(tempfile.mkdtemp(prefix="oex-cues-rw-")) / "exhibit")})
        page.goto(core.url("/studio.html"))
        page.click(".rail button:has-text('Cues'):not([disabled])", timeout=30000)
        page.click(".cq-empty button:has-text('New cue list')")

        rows = lambda: page.locator(".cq-rows .cq-row")
        row = lambda i: rows().nth(i)
        state = lambda: core.api("/api/cues", {})

        def insp_select(label, value):
            page.locator(f".cq-insp label.field:has(> span:text-is('{label}')) select").select_option(value)
            time.sleep(0.2)

        def tab(name):
            # Try it's window floats over the Studio: click through it.
            page.locator(f".cq-insp .tabs button:text-is('{name}')").dispatch_event("click")
            time.sleep(0.2)

        def inline_time(i, col, text):
            cell = row(i).locator(".cq-time").nth(col)
            cell.dblclick()
            inp = row(i).locator("input.cq-inline")
            inp.fill(text)
            inp.press("Enter")
            time.sleep(0.2)

        # ------------------------------------------------------------ Q1: a picture that auto-continues
        page.keyboard.press("Control+2")
        assert rows().count() == 1
        tab("Time & Loops")
        insp_select("File", "A1")
        row(0).locator(".cq-cont").click()  # none -> auto-continue
        inline_time(0, 2, "0.5")  # post-wait
        # ------------------------------------------------------------ Q2: text (from the toolbar)
        page.click(".cq-tools button:has(.cq-tool-label:text-is('Text'))")
        tab("Text")
        page.locator(".cq-insp textarea").fill("HELLO CUES")
        time.sleep(0.3)
        # ------------------------------------------------------------ Q3: fade Q1 out (select Q1, add a Fade: it targets Q1)
        row(0).click()
        page.click(".cq-tools button:has(.cq-tool-label:text-is('Fade'))")
        assert rows().count() == 3
        # it goes after Q1; move it to the end by dragging it below Q2
        row(1).drag_to(row(2), target_position={"x": 200, "y": 22})
        time.sleep(0.3)
        names = [rows().nth(i).locator(".cq-name").inner_text() for i in range(3)]
        print("rows:", names)
        assert names[2].startswith("Fade"), names
        inline_time(2, 1, "1")  # fade duration
        # ------------------------------------------------------------ Q4: light channel 1 at 100 %
        row(2).click()
        page.keyboard.press("Control+4")
        tab("Levels")
        page.click(".cq-insp button:text-is('+ Channel')")
        inline_time(3, 1, "0.5")
        # ------------------------------------------------------------ Q5: a sound that loops
        page.keyboard.press("Control+1")
        tab("Time & Loops")
        insp_select("File", "A2")
        plays = page.locator(".cq-insp label.field:has(> span:text-is('Plays')) input")
        plays.fill("0")
        plays.press("Tab")
        time.sleep(0.3)
        nums = [rows().nth(i).locator(".cq-num").inner_text() for i in range(5)]
        assert nums == ["1", "2", "1.5", "3", "4"], nums
        assert page.locator(".cq-row .cq-bad").count() == 0, "a cue is broken"
        page.screenshot(path=str(OUT / "01-list.png"))

        # ------------------------------------------------------------ GO: Try it starts; Q1 then Q2 (auto-continue)
        runner = ctx.new_page()
        watch_console(runner, errors)
        runner.set_viewport_size({"width": 1920, "height": 1080})
        runner.goto(core.url("/runner.html?w=out-0"))
        time.sleep(2)
        row(0).click()
        page.mouse.move(5, 5)
        page.keyboard.press("Space")
        active = lambda: {a["cue"]: a for a in state()["active"]}
        ids = [rows().nth(i).get_attribute("data-cue") for i in range(5)]
        wait(lambda: ids[0] in active(), 20, page=page)
        wait(lambda: ids[1] in active(), 5, page=page)
        st = state()
        list_id = next(iter(st["lists"]))
        assert st["lists"][list_id]["playhead"] == ids[2], st["lists"]
        print("GO ran Q1, auto-continued into Q2; standing by:", st["lists"][list_id]["playhead"])

        def runner_px(x, y):
            from PIL import Image
            im = Image.open(io.BytesIO(runner.screenshot())).convert("RGB")
            return im.getpixel((x, y))

        wait(lambda: near(runner_px(700, 300), MAGENTA), 10, page=runner)
        runner.screenshot(path=str(OUT / "02-runner-picture.png"))
        assert page.locator(".cq-row.live").count() >= 2
        page.screenshot(path=str(OUT / "03-running.png"))

        # ------------------------------------------------------------ GO: the fade takes the picture away and stops Q1
        page.keyboard.press("Space")
        wait(lambda: ids[0] not in active(), 6, page=page)
        wait(lambda: sum(runner_px(700, 300)) < 40, 5, page=runner)
        print("fade: picture faded out and stopped")

        # ------------------------------------------------------------ GO: lights
        page.keyboard.press("Space")

        def lit():
            read_artnet()
            return dmx.get(0, b"\x00")[0] == 255
        wait(lit, 6, page=page)
        print("light cue: universe 0 channel 1 =", dmx[0][0])

        # ------------------------------------------------------------ GO: the looping sound plays in the pages
        page.keyboard.press("Space")
        wait(lambda: ids[4] in active() and active()[ids[4]]["len"] is None, 5, page=page)
        snap = wait(lambda: [s for s in runner.evaluate("globalThis.__oexCueAudio ? globalThis.__oexCueAudio.snapshot() : []") if not s["paused"] and s["time"] > 0.2], 10, page=runner)
        print("sound cue playing in the runner:", snap)
        t0 = snap[0]["time"]
        time.sleep(2.5)
        snap2 = runner.evaluate("globalThis.__oexCueAudio.snapshot()")
        print("after 2.5 s (loops at 2 s):", snap2)
        assert snap2 and not snap2[0]["paused"] and snap2[0]["time"] < 2.0, snap2

        # ------------------------------------------------------------ Escape: panic fades everything out
        page.keyboard.press("Escape")
        wait(lambda: not state()["active"], 5, page=page)

        def dark():
            read_artnet()
            return dmx.get(0, b"\x01")[0] == 0
        wait(dark, 5, page=page)
        print("panic: nothing running; lights out")

        # ------------------------------------------------------------ a hotkey trigger starts Q2
        row(1).click()
        tab("Triggers")
        page.locator(".cq-insp button:text-is('Choose a key')").dispatch_event("click")
        time.sleep(0.2)
        page.keyboard.press("h")
        assert page.locator(".cq-insp .kbd:text-is('h')").count() == 1
        page.mouse.move(5, 5)
        page.locator(".cq-rows").click(position={"x": 400, "y": 400})  # empty space: no selection
        page.keyboard.press("h")
        wait(lambda: ids[1] in active(), 5, page=page)
        print("hotkey h started Q2")
        page.keyboard.press("Escape")
        page.keyboard.press("Escape")
        wait(lambda: not state()["active"], 3, page=page)

        # ------------------------------------------------------------ Ctrl+G groups Q1 and Q2
        row(0).click()
        row(1).click(modifiers=["Shift"])
        page.keyboard.press("Control+g")
        time.sleep(0.4)
        assert rows().count() == 6, rows().count()
        assert row(0).locator(".cq-icon").first.inner_text() == "▣"
        page.keyboard.press("Control+s")
        time.sleep(1.0)
        saved = core.api("/api/project")["doc"]
        cues = saved["cueLists"][0]["cues"]
        assert cues[0]["type"] == "group" and [c["id"] for c in cues[0]["children"]] == ids[:2], cues[0]
        assert cues[0]["children"][1]["triggers"]["hotkey"] == "h"
        print("group saved:", [c["type"] for c in cues])

        # ------------------------------------------------------------ the phone remote: GO
        info = core.api("/api/remote")
        phone = ctx.new_page()
        watch_console(phone, errors)
        phone.set_viewport_size({"width": 390, "height": 800})
        phone.goto(f"{core.base}/remote?k={info['key']}")
        phone.wait_for_selector(".remote.cues .go")
        core.api("/api/cues", {"cmd": "playhead", "cue": ids[3]})
        wait(lambda: phone.locator(".q.head .name").count() == 1, 5, page=phone)
        phone.click(".go")
        wait(lambda: ids[3] in active(), 5, page=phone)
        wait(lambda: phone.locator(".q.live").count() >= 1, 5, page=phone)
        phone.screenshot(path=str(OUT / "04-remote.png"))
        phone.click(".ctl .stop")
        wait(lambda: not state()["active"], 3, page=phone)
        print("remote GO ran the light cue; stop all from the remote")
        phone.close()
        runner.close()
        b.close()
finally:
    core.stop()
    udp.close()

errors = [e for e in errors if "favicon" not in e]
print("errors:", errors)
assert not errors, errors
print("cues flow OK")
