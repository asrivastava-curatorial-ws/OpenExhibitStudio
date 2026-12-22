"""DMX lighting: a strip on a screen sent over Art-Net and another over sACN by the Runner's main
window (read here as UDP packets), DMX in from a lighting desk moving a mapped parameter, and the
Studio's DMX lights step (adding lights, patching, fixture types).

python3 tests/e2e/dmx_flow.py [outdir]
"""
import sys, time, json, socket, struct, tempfile
from pathlib import Path
from playwright.sync_api import sync_playwright
sys.path.insert(0, str(Path(__file__).parent))
from harness import Core, browser, watch_console

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/oex-dmx")
OUT.mkdir(parents=True, exist_ok=True)
EX = Path(tempfile.mkdtemp(prefix="oex-dmx-ex-"))
ART_PORT, SACN_PORT = 6460, 6461

strip = {"id": "T1", "name": "Strip of 4", "cols": 4, "rows": 1, "color": "rgb", "order": "rows", "start": "tl"}
doc = {
    "format": "openexhibit", "version": 2, "id": "Xdmx", "title": "Lights", "languages": ["en"], "assets": {},
    "screens": [{"id": "D1", "name": "Main", "width": 1280, "height": 720, "start": "S1", "idleSeconds": 0}],
    "scenes": [{"id": "S1", "name": "Half and half", "width": 1280, "height": 720, "background": "#2040d0", "transition": {"type": "cut", "duration": 0},
                "layers": [{"id": "L1", "type": "shape", "name": "Left", "x": 0, "y": 0, "w": 640, "h": 720, "rotation": 0, "opacity": 1, "visible": True, "locked": False, "props": {"shape": "rect", "fill": "#ff0000"}}]}],
    "variables": [], "rules": [], "timelines": [], "devices": [], "audience": {"decks": []},
    "installation": {"template": "Kiosk", "nodes": [{"id": "pc1", "name": "PC"}], "surfaces": [], "viewer": [0, 1.6, 0],
                     "outputs": [{"id": "O1", "name": "Monitor", "node": "pc1", "kind": "touch", "display": {"monitor": "", "index": 0, "region": []}, "resolution": [1280, 720], "rotation": 0, "flipX": False, "flipY": False,
                                  "source": {"type": "screen", "screen": "D1", "view": [0, 0, 1, 1]}, "warp": {"corners": [[0, 0], [1, 0], [1, 1], [0, 1]], "grid": {"cols": 2, "rows": 2, "offsets": [[0, 0]] * 4}},
                                  "blend": {"mode": "off", "group": "", "stack": "", "edges": [0, 0, 0, 0], "feather": 1, "curve": 2, "gamma": 2.2}, "masks": [], "color": {"brightness": 0, "contrast": 1, "saturation": 1, "gamma": 1, "gain": [1, 1, 1], "blackLift": 0}, "touch": True, "audio": True}]},
    "booth": {"enabled": False, "screen": "D1", "photo": True, "video": True, "countdown": 3, "videoSeconds": 6, "keepMinutes": 30, "backgrounds": [], "idleCycle": 8, "title": "Booth"},
    "settings": {"idleSeconds": 0, "autoplay": "", "hideCursor": False, "dmxInput": "artnet", "dmxInputUniverses": "5"},
    "plugins": [], "extensions": {},
    "controls": [{"id": "M1", "input": "dmx:5:7", "target": "param", "param": "L1.opacity", "min": 0, "max": 1}],
    "lighting": {
        "fixtures": [strip],
        "outputs": [
            {"id": "DX1", "name": "Strip out", "on": True, "protocol": "artnet", "host": f"127.0.0.1:{ART_PORT}", "source": {"type": "screen", "screen": "D1"},
             "fps": 20, "master": 1, "gamma": 1, "fixtures": [{"id": "F1", "name": "Strip 1", "type": "T1", "universe": 0, "address": 1, "rect": [0, 0.4, 1, 0.2], "rotation": 0}]},
            {"id": "DX2", "name": "sACN out", "on": True, "protocol": "sacn", "host": f"127.0.0.1:{SACN_PORT}", "priority": 150, "source": {"type": "screen", "screen": "D1"},
             "fps": 20, "master": 0.5, "gamma": 1, "fixtures": [{"id": "F2", "name": "Strip 2", "type": "T1", "universe": 3, "address": 10, "rect": [0, 0.4, 1, 0.2], "rotation": 180}]},
        ],
    },
}
(EX / "exhibit.json").write_text(json.dumps(doc))


def listen(port):
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    s.bind(("127.0.0.1", port))
    s.settimeout(1)
    return s


def wait_packet(sock, parse, want, seconds=30):
    end = time.time() + seconds
    last = None
    while time.time() < end:
        try:
            data, _ = sock.recvfrom(2048)
        except socket.timeout:
            continue
        got = parse(data)
        if got:
            last = got
            if want(got):
                return got
    raise AssertionError(f"no matching packet (last: {last and (last[0], list(last[1][:24]))})")


def artnet(p):
    if p[:8] != b"Art-Net\0" or struct.unpack("<H", p[8:10])[0] != 0x5000:
        return None
    u = struct.unpack("<H", p[14:16])[0]
    n = struct.unpack(">H", p[16:18])[0]
    return u, p[18:18 + n], p[12]


def sacn(p):
    if len(p) < 126 or p[4:13] != b"ASC-E1.17":
        return None
    u = struct.unpack(">H", p[113:115])[0]
    n = struct.unpack(">H", p[123:125])[0]
    return u, p[126:125 + n], p[108]


def artnet_packet(universe, data, seq=1):
    return b"Art-Net\0" + struct.pack("<H", 0x5000) + bytes([0, 14, seq, 0]) + struct.pack("<H", universe) + struct.pack(">H", len(data)) + bytes(data)


def near(a, b, tol=12):
    return all(abs(x - y) <= tol for x, y in zip(a, b))


RED, BLUE = (255, 0, 0), (32, 64, 208)
errors = []
art, sac = listen(ART_PORT), listen(SACN_PORT)
core = Core(exhibit=EX, mode="serve", port=8870, monitors="1280x720")
try:
    with sync_playwright() as p:
        b = browser(p)
        runner = b.new_page(viewport={"width": 1280, "height": 720})
        watch_console(runner, errors)
        runner.goto(core.url("/runner.html?w=out-0"))
        # Art-Net: the strip reads red, red, blue, blue across the middle of the screen.
        u, data, seq = wait_packet(art, artnet, lambda g: g[0] == 0 and g[1][0] > 0)
        px = [tuple(data[i:i + 3]) for i in range(0, 12, 3)]
        assert near(px[0], RED) and near(px[1], RED) and near(px[2], BLUE) and near(px[3], BLUE), px
        assert len(data) == 512 and seq > 0, (len(data), seq)
        print("Art-Net universe 0:", px)
        # sACN: universe 3 from channel 10, turned half a turn (blue first), at half brightness, priority 150.
        u, data, prio = wait_packet(sac, sacn, lambda g: g[0] == 3 and g[1][9] + g[1][11] > 0)
        px = [tuple(data[9 + i:12 + i]) for i in range(0, 12, 3)]
        half = lambda c: tuple(round(x / 2) for x in c)
        assert near(px[0], half(BLUE)) and near(px[3], half(RED)), px
        assert prio == 150 and data[0] == 0, (prio, data[0])
        print("sACN universe 3:", px)
        st = core.api("/api/dmx/status")
        outs = {o["id"]: o for o in st["outputs"]}
        assert outs["DX1"]["live"] and outs["DX1"]["universes"] == [0] and outs["DX1"]["to"] == f"127.0.0.1:{ART_PORT}", st
        assert outs["DX2"]["live"] and outs["DX2"]["protocol"] == "sacn", st
        # DMX input starts once the exhibit's settings ask for it.
        for _ in range(40):
            if st["input"]["mode"] == "artnet" and st["input"]["port"] == 6454:
                break
            time.sleep(0.25)
            st = core.api("/api/dmx/status")
        assert st["input"]["mode"] == "artnet" and st["input"]["port"] == 6454, st["input"]

        # DMX in: a desk on universe 5 moves channel 7, mapped to the layer's opacity.
        tx = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        level = [0] * 512
        tx.sendto(artnet_packet(5, level, 1), ("127.0.0.1", 6454))
        time.sleep(0.3)
        level[6] = 200
        tx.sendto(artnet_packet(5, level, 2), ("127.0.0.1", 6454))
        op = None
        for _ in range(30):
            op = core.api("/api/live")["params"].get("L1.opacity")
            if op is not None:
                break
            time.sleep(0.2)
        assert op is not None and abs(op - 200 / 255) < 0.01, core.api("/api/live")
        st = core.api("/api/dmx/status")["input"]
        assert st["packets"] >= 2 and st["live"], st
        print("DMX in: L1.opacity =", op)

        # Studio: the DMX lights step.
        studio = b.new_page(viewport={"width": 1500, "height": 900})
        watch_console(studio, errors)
        studio.goto(core.url("/studio.html"))
        studio.click(".rail button:has-text('Mapping'):not([disabled])", timeout=30000)
        studio.click(".proj-step:has-text('DMX lights')")
        studio.wait_for_selector(".dmx-list .item:has-text('Strip 1')", timeout=15000)
        assert "0.1–0.12" in studio.locator(".dmx-list .item").first.inner_text()
        studio.wait_for_selector(".mix-top .pill.green:has-text('sending')", timeout=15000)
        studio.click("button:has-text('+ Add lights')")
        studio.locator(".modal select").first.select_option(label="LED matrix 16 × 16, snake (library)")
        studio.click(".modal button.primary:has-text('Add')")
        studio.wait_for_selector(".dmx-list .item:has-text('LED matrix 16 × 16')", timeout=10000)
        items = studio.locator(".dmx-list .item")
        assert items.count() == 2, items.count()
        # 256 pixels × 3 after channel 12: 0.13–0.510, then 1.1–… (whole pixels only).
        second = items.nth(1).inner_text()
        assert "0.13–0.510" in second and "1.1–1." in second, second
        time.sleep(1.0)
        studio.screenshot(path=str(OUT / "01-dmx-step.png"))
        studio.click("button:has-text('Fixture types…')")
        studio.wait_for_selector(".modal svg polyline", state="attached", timeout=10000)
        assert studio.locator(".modal svg rect").count() == 4
        assert studio.locator(".modal .list .item").count() == 2
        studio.screenshot(path=str(OUT / "02-fixture-types.png"))
        b.close()
finally:
    core.stop()
print("errors:", json.dumps(errors, indent=1))
sys.exit(1 if errors else 0)
