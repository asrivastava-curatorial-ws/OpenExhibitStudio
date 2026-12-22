"""Animatronics (Motion workspace and the core's player):

* a talking head: 7 channels; a slider poses the jaw, K keys it, a second key 2 s later; playing moves the figure;
* Live on a board on a pseudo-terminal: moving the jaw sends the servo command (Maestro compact protocol);
* a DMX controller: a channel goes out over Art-Net;
* lip-sync from a sound makes keys; the export has the sketch with the animation baked in;
* the exhibit plays an animation (as a motion action would): the core sends it to the board.

python3 tests/e2e/motion_flow.py [outdir]
"""
import sys, time, json, tempfile, hashlib, struct, io, os, tty, select, socket, zipfile, math
from pathlib import Path
from playwright.sync_api import sync_playwright
sys.path.insert(0, str(Path(__file__).parent))
from harness import Core, browser, watch_console
from PIL import Image, ImageChops

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/oex-motion")
OUT.mkdir(parents=True, exist_ok=True)
EX = Path(tempfile.mkdtemp(prefix="oex-mo-ex-"))
(EX / "assets").mkdir()
ARTNET = 16455


def wav(seconds=2.0, rate=16000):
    n = int(seconds * rate)
    data = bytearray()
    for i in range(n):
        t = i / rate
        on = (t % 0.5) < 0.25 and 0.2 < t < 1.8
        v = (0.6 * math.sin(2 * math.pi * 180 * t) + 0.3 * math.sin(2 * math.pi * 540 * t)) if on else 0.0
        data += struct.pack("<h", int(v * 20000))
    head = b"RIFF" + struct.pack("<I", 36 + len(data)) + b"WAVEfmt " + struct.pack("<IHHIIHH", 16, 1, 1, rate, rate * 2, 2, 16) + b"data" + struct.pack("<I", len(data))
    return head + bytes(data)


voice = wav()
(EX / "assets/voice.wav").write_bytes(voice)
doc = {
    "format": "openexhibit", "version": 2, "id": "Xmo", "title": "Motion test", "languages": ["en"],
    "assets": {"A1": {"id": "A1", "name": "voice.wav", "path": "assets/voice.wav", "kind": "audio", "sha256": hashlib.sha256(voice).hexdigest(), "size": len(voice), "duration": 2}},
    "screens": [{"id": "D1", "name": "Main", "width": 1920, "height": 1080, "start": "S1", "idleSeconds": 0}],
    "scenes": [{"id": "S1", "name": "Show", "width": 1920, "height": 1080, "background": "#000000", "transition": {"type": "cut", "duration": 0}, "layers": []}],
    "variables": [], "rules": [], "timelines": [], "devices": [], "audience": {"decks": []},
    "installation": {"template": "Kiosk", "nodes": [{"id": "pc1", "name": "PC"}], "surfaces": [], "viewer": [0, 1.6, 0], "outputs": []},
    "settings": {"idleSeconds": 0, "autoplay": "", "hideCursor": False}, "plugins": [], "extensions": {},
}
(EX / "exhibit.json").write_text(json.dumps(doc))

# A pretend board: a pseudo-terminal pair (the core opens the board end).
master, slave = os.openpty()
tty.setraw(master)
board_port = os.ttyname(slave)
received = bytearray()


def read_board(seconds=0.5):
    end = time.time() + seconds
    while time.time() < end:
        r, _, _ = select.select([master], [], [], 0.05)
        if r:
            received.extend(os.read(master, 4096))
    return received


def servo_targets(buf):
    out = []
    i = 0
    while i + 3 < len(buf):
        if buf[i] == 0x84:
            out.append((buf[i + 1], (buf[i + 2] | (buf[i + 3] << 7)) / 4))
            i += 4
        else:
            i += 1
    return out


udp = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
udp.bind(("127.0.0.1", ARTNET))
udp.settimeout(0.2)


def read_artnet(seconds=2.0):
    end = time.time() + seconds
    last = None
    while time.time() < end:
        try:
            pkt, _ = udp.recvfrom(1024)
        except socket.timeout:
            continue
        if pkt[:8] == b"Art-Net\x00" and len(pkt) > 18:
            last = pkt[18:]
    return last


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


def set_slider(page, nth, value):
    page.locator(".mo-ch").nth(nth).locator("input[type=range]").evaluate(
        "(el, v) => { el.value = String(v); el.dispatchEvent(new Event('input', { bubbles: true })); }", value)


errors = []
core = Core(exhibit=EX, mode="serve", port=8948, monitors="1920x1080")
try:
    with sync_playwright() as p:
        b = browser(p)
        ctx = b.new_context(viewport={"width": 1600, "height": 950}, accept_downloads=True)
        page = ctx.new_page()
        watch_console(page, errors)
        downloads = []
        page.on("download", lambda d: downloads.append(d))
        core.api("/api/project/save", {"doc": doc, "dir": str(Path(tempfile.mkdtemp(prefix="oex-mo-rw-")) / "exhibit")})
        page.goto(core.url("/studio.html"))
        page.click(".rail button:has-text('Motion'):not([disabled])", timeout=30000)
        page.click("button:has-text('A talking head')")
        page.wait_for_selector(".mo-ch")
        assert page.locator(".mo-ch").count() == 7
        time.sleep(1.0)
        fig0 = Image.open(io.BytesIO(page.locator(".mo-figure").screenshot())).convert("RGB")
        # Key the jaw open at 0 s, nearly shut at 2 s.
        set_slider(page, 2, 0.9)
        page.mouse.move(800, 300)
        page.keyboard.press("k")
        page.keyboard.press("Shift+ArrowRight")
        page.keyboard.press("Shift+ArrowRight")
        set_slider(page, 2, 0.1)
        page.keyboard.press("k")
        time.sleep(0.3)
        page.screenshot(path=str(OUT / "01-keys.png"))
        page.keyboard.press("Control+s")
        time.sleep(0.8)
        saved = core.api("/api/project")["doc"]
        rig = saved["motions"][0]
        jaw = next(c for c in rig["channels"] if c["name"] == "Jaw")
        keys = next(t for t in rig["clips"][0]["tracks"] if t["channel"] == jaw["id"])["keys"]
        print("jaw keys:", keys)
        assert [round(k["t"], 2) for k in keys] == [0, 2] and abs(keys[0]["v"] - 0.9) < 1e-3 and abs(keys[1]["v"] - 0.1) < 1e-3
        # Playing moves the figure.
        page.keyboard.press("Home")
        page.keyboard.press("Space")
        time.sleep(1.2)
        page.keyboard.press("Space")
        fig1 = Image.open(io.BytesIO(page.locator(".mo-figure").screenshot())).convert("RGB")
        changed = sum(1 for v in ImageChops.difference(fig0, fig1).convert("L").get_flattened_data() if v > 30)
        print("figure pixels changed by playing:", changed)
        assert changed > 200, changed
        # Live on the pretend board.
        page.click(".mo-ctl")
        page.locator(".mo-pane label:has-text('Or type it') input").fill(board_port)
        page.locator(".mo-pane label:has-text('Or type it') input").press("Enter")
        time.sleep(0.3)
        page.click(".mo-live")
        time.sleep(0.5)
        received.clear()
        set_slider(page, 2, 0.5)
        read_board(1.5)
        targets = servo_targets(received)
        jaw_t = [us for ch, us in targets if ch == jaw["channel"]]
        print("board got (jaw pin %d):" % jaw["channel"], jaw_t[-3:], "of", len(targets), "commands")
        assert jaw_t and abs(jaw_t[-1] - 1500) < 1, jaw_t[-5:]
        # A DMX controller: the brows on address 10 of universe 1.
        page.click("button:has-text('+ Controller')")
        page.locator(".mo-pane label:has-text('Kind') select").select_option("dmx")
        page.locator(".mo-pane label:has-text('To (IP') input").fill(f"127.0.0.1:{ARTNET}")
        page.locator(".mo-pane label:has-text('To (IP') input").press("Enter")
        page.locator(".mo-ch").nth(6).click(position={"x": 30, "y": 8})
        page.locator(".mo-pane label.field:has(> span:text-is('Controller')) select").select_option(label="Controller 2")
        page.locator(".mo-pane label:has-text('Kind') select").select_option("dmx")
        num = page.locator(".mo-pane label:has-text('DMX address') input")
        num.fill("10")
        num.press("Enter")
        time.sleep(0.4)
        set_slider(page, 6, 1.0)
        data = wait(lambda: (lambda d: d if d and d[9] > 200 else None)(read_artnet(1.0)), 10)
        print("Art-Net channel 10:", data[9])
        page.click(".mo-live")
        # Lip-sync from the sound.
        page.click("button:has-text('Animation…')")
        page.locator(".mo-pane label:has-text('Plays with it') select").select_option("A1")
        time.sleep(0.3)
        page.click("button:has-text('Lip-sync…')")
        page.click(".modal button:has-text('Make the keys')")
        time.sleep(1.5)
        page.keyboard.press("Control+s")
        time.sleep(0.8)
        saved = core.api("/api/project")["doc"]
        rig = saved["motions"][0]
        jk = next(t for t in rig["clips"][0]["tracks"] if t["channel"] == jaw["id"])["keys"]
        print("jaw keys after lip-sync:", len(jk))
        assert len(jk) > 6
        page.screenshot(path=str(OUT / "02-lipsync.png"))
        # Export for the board.
        page.click("button:has-text('Export…')")
        page.click(".modal button:has-text('Sketch and SD card')")
        wait(lambda: len(downloads) >= 1, 30, page=page)
        zpath = OUT / "board.zip"
        downloads[0].save_as(str(zpath))
        z = zipfile.ZipFile(zpath)
        ino = z.read("ExhibitMotion/ExhibitMotion.ino").decode()
        print("export:", z.namelist(), len(ino), "bytes of sketch")
        assert "emClips" in ino and "EmKey emKeys" in ino
        # The exhibit plays the animation (like a motion action): the core drives the board.
        received.clear()
        core.api("/api/motion", {"cmd": "play", "rig": rig["id"], "clip": rig["clips"][0]["id"]})
        read_board(1.0)
        st = core.api("/api/motion")
        print("core playing:", st["rigs"][0]["playing"], "ports", st["ports"])
        assert st["rigs"][0]["playing"] == rig["clips"][0]["id"]
        assert len([1 for ch, us in servo_targets(received) if ch == jaw["channel"]]) > 3
        core.api("/api/motion", {"cmd": "relax", "rig": rig["id"]})
        b.close()
finally:
    core.stop()
    os.close(master)
    os.close(slave)

errors = [e for e in errors if "favicon" not in e and "willReadFrequently" not in e]
print("errors:", errors)
assert not errors, errors
print("motion flow OK")
