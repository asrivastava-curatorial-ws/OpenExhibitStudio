"""Hardware gateway (UDP, TCP and OSC with stand-in devices written in Python) and camera vision
(a printed book marker seen by a simulated camera turns the book to that page).

python3 tests/e2e/hardware_vision.py [outdir]
"""
import sys, time, json, socket, struct, threading
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw
from playwright.sync_api import sync_playwright
sys.path.insert(0, str(Path(__file__).parent))
from harness import Core, browser, watch_console
from camera_align_util import write_y4m, marker_image

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/oex-hw")
OUT.mkdir(parents=True, exist_ok=True)
EX = Path("/tmp/oex-hw-ex")
(EX / "assets").mkdir(parents=True, exist_ok=True)

def scene(i):
    return {"id": f"P{i}", "name": f"Page {i}", "width": 1280, "height": 720, "background": ["#1f6feb", "#8957e5", "#238636", "#d29922"][i - 1], "transition": {"type": "cut", "duration": 0}, "layers": []}

doc = {
    "format": "openexhibit", "version": 2, "id": "Xhw", "title": "Hardware and vision", "languages": ["en"], "assets": {},
    "screens": [{"id": "D1", "name": "Book", "width": 1280, "height": 720, "start": "P1", "idleSeconds": 0}],
    "scenes": [scene(i) for i in range(1, 5)],
    "variables": [{"name": "dial", "value": 0}, {"name": "pressed", "value": 0}, {"name": "fader", "value": 0}],
    "rules": [
        {"id": "R1", "name": "", "enabled": True, "when": {"type": "input", "channel": "dial"}, "if": [], "do": [{"type": "set", "var": "dial", "value": {"event": True}}, {"type": "output", "channel": "lamp", "value": {"value": 1}}]},
        {"id": "R2", "name": "", "enabled": True, "when": {"type": "input", "channel": "button"}, "if": [], "do": [{"type": "add", "var": "pressed", "value": {"value": 1}}, {"type": "output", "channel": "relay", "value": {"event": True}}]},
        {"id": "R3", "name": "", "enabled": True, "when": {"type": "input", "channel": "fader"}, "if": [], "do": [{"type": "set", "var": "fader", "value": {"event": True}}]},
        {"id": "R4", "name": "Book pages", "enabled": True, "when": {"type": "page"}, "if": [], "do": [{"type": "page", "delta": 0, "screen": "D1"}]},
    ],
    "timelines": [], "audience": {"decks": []},
    "devices": [
        {"id": "Vudp", "name": "UDP box", "transport": "udp", "protocol": "lines", "node": "pc1", "settings": {"listen": 7101, "host": "127.0.0.1", "port": 7102}, "channels": [{"name": "dial", "direction": "in", "min": 0, "max": 1023}, {"name": "lamp", "direction": "out", "min": 0, "max": 1}]},
        {"id": "Vtcp", "name": "TCP box", "transport": "tcp", "protocol": "lines", "node": "pc1", "settings": {"host": "127.0.0.1", "port": 7103}, "channels": [{"name": "button", "direction": "in", "min": 0, "max": 1}, {"name": "relay", "direction": "out", "min": 0, "max": 1}]},
        {"id": "Vosc", "name": "OSC desk", "transport": "osc", "protocol": "binary", "node": "pc1", "settings": {"listen": 7104, "host": "127.0.0.1", "port": 7105}, "channels": [{"name": "fader", "direction": "in", "min": 0, "max": 1, "address": "/1/fader1"}]},
        {"id": "Vcam", "name": "Book camera", "transport": "vision", "protocol": "binary", "node": "pc1", "settings": {"mode": "markers", "pageOffset": 0}, "channels": [{"name": "page", "direction": "in", "min": 1, "max": 99, "address": "page"}]},
    ],
    "installation": {"template": "Custom", "nodes": [{"id": "pc1", "name": "PC"}], "surfaces": [], "viewer": [0, 1.6, 0],
                     "outputs": [{"id": "O1", "name": "Screen", "node": "pc1", "kind": "monitor", "display": {"monitor": "", "index": 0, "region": []}, "resolution": [1280, 720], "rotation": 0, "flipX": False, "flipY": False,
                                  "source": {"type": "screen", "screen": "D1", "view": [0, 0, 1, 1]}, "warp": {"corners": [[0, 0], [1, 0], [1, 1], [0, 1]], "grid": {"cols": 2, "rows": 2, "offsets": [[0, 0]] * 4}},
                                  "blend": {"mode": "off", "group": "", "stack": "", "edges": [0, 0, 0, 0], "feather": 1, "curve": 2, "gamma": 2.2}, "masks": [], "color": {"brightness": 0, "contrast": 1, "saturation": 1, "gamma": 1, "gain": [1, 1, 1], "blackLift": 0}, "touch": True, "audio": True}]},
    "booth": {"enabled": False, "screen": "D1", "photo": True, "video": True, "countdown": 3, "videoSeconds": 6, "keepMinutes": 30, "backgrounds": [], "idleCycle": 0, "title": "Booth"},
    "settings": {"idleSeconds": 0, "autoplay": "", "hideCursor": False}, "plugins": [], "extensions": {},
}
(EX / "exhibit.json").write_text(json.dumps(doc))

ok = True
def check(cond, msg):
    global ok
    print(("PASS " if cond else "FAIL ") + msg)
    ok = ok and cond

def wait(fn, secs=10):
    end = time.time() + secs
    while time.time() < end:
        try:
            v = fn()
            if v:
                return v
        except Exception:
            pass
        time.sleep(0.2)
    return None

def osc_message(addr, value):
    def pad(b):
        return b + b"\0" * (4 - len(b) % 4)
    return pad(addr.encode()) + pad(b",f") + struct.pack(">f", value)

# Stand-in devices: a UDP receiver for lamp, a TCP server for the button box.
udp_in = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); udp_in.bind(("127.0.0.1", 7102)); udp_in.settimeout(0.2)
tcp_srv = socket.socket(); tcp_srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1); tcp_srv.bind(("127.0.0.1", 7103)); tcp_srv.listen(1)
tcp_lines = []
tcp_conn = {}
def serve_tcp():
    c, _ = tcp_srv.accept()
    tcp_conn["c"] = c
    buf = b""
    while True:
        try:
            d = c.recv(1024)
        except OSError:
            return
        if not d:
            return
        buf += d
        while b"\n" in buf:
            line, buf = buf.split(b"\n", 1)
            tcp_lines.append(line.decode().strip())
threading.Thread(target=serve_tcp, daemon=True).start()

# Simulated camera: a printed page with marker 3 on it.
cam = marker_image(3, (1280, 720))
cam.save(OUT / "book-camera.png")
write_y4m(OUT / "book.y4m", np.array(cam))

errors = []
core = Core(exhibit=EX, mode="serve", port=8841, monitors="1280x720")
try:
    hw = wait(lambda: all(d["status"]["state"] == "connected" for d in core.api("/api/hw")["devices"] if d["transport"] in ("udp", "tcp", "osc")) and core.api("/api/hw"), 15)
    check(bool(hw), f"UDP, TCP and OSC devices connect: {[(d['name'], d['status']['state']) for d in core.api('/api/hw')['devices']]}")
    tx = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    tx.sendto(b"dial 512\n", ("127.0.0.1", 7101))
    check(bool(wait(lambda: core.api("/api/session")["vars"].get("dial") == 512)), "UDP input sets a variable through a rule")
    got = None
    try:
        got = udp_in.recv(100)
    except socket.timeout:
        pass
    check(got is None, "outputs stay silent while disarmed")
    core.api("/api/hw/arm", {})
    tx.sendto(b"dial 600\n", ("127.0.0.1", 7101))
    data = wait(lambda: udp_in.recv(100), 5)
    check(bool(data) and data.decode().strip() == "lamp 1", f"armed output reaches the UDP device: {data}")
    wait(lambda: "c" in tcp_conn, 5)
    tcp_conn["c"].sendall(b"button 1\n")
    check(bool(wait(lambda: core.api("/api/session")["vars"].get("pressed") == 1)), "TCP input counted")
    check(bool(wait(lambda: "relay 1" in tcp_lines)), f"TCP output written back: {tcp_lines}")
    tx.sendto(osc_message("/1/fader1", 0.75), ("127.0.0.1", 7104))
    check(bool(wait(lambda: abs((core.api("/api/session")["vars"].get("fader") or 0) - 0.75) < 1e-6)), "OSC fader arrives on its channel")
    core.api("/api/hw/disarm", {})
    # Vision: the Runner window runs the book camera.
    with sync_playwright() as p:
        b = browser(p, args=["--use-fake-device-for-media-stream", f"--use-file-for-fake-video-capture={OUT / 'book.y4m'}"])
        page = b.new_page(viewport={"width": 1280, "height": 720})
        watch_console(page, errors)
        page.goto(core.url("/runner.html?w=out-0"))
        turned = wait(lambda: core.api("/api/session")["screens"]["D1"]["scene"] == "P3", 20)
        check(bool(turned), f"printed marker 3 turns the book to page 3 (now {core.api('/api/session')['screens']['D1']['scene']})")
        time.sleep(0.5)
        page.screenshot(path=str(OUT / "book-page3.png"))
        b.close()
finally:
    core.stop()
    try:
        tcp_conn.get("c") and tcp_conn["c"].close()
    except Exception:
        pass
bad = [e for e in errors if "favicon" not in e and "GPU stall" not in e]
print(f"{len(bad)} console problems")
for e in bad[:20]:
    print("  ", e[:300])
print("ALL PASS" if ok else "SOME FAILED")
