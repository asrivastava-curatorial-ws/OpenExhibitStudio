"""4D theatres (5Dx Control Server) as exhibit hardware, against a stand-in Control Server (the REST API of protocol
5dx/1: sign-in, health, programmes, devices, the show's state and its commands):

* a "5Dx 4D theatre" device connects (signing in), and the show's state comes in on its input channels; a rule
  keeps it in a variable;
* a "theatre" exhibit action plays a programme by its code (refused while outputs are disarmed); a 4D-theatre cue
  pauses it; the device's output channel stops it; a sign-in that the server forgot is renewed;
* disarming the outputs stops a running show;
* Studio's Hardware shows the server's programmes and plays one from its remote; the Cues inspector lists them.

python3 tests/e2e/theatre_flow.py [outdir]
"""
import sys, time, json, tempfile, threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from playwright.sync_api import sync_playwright
sys.path.insert(0, str(Path(__file__).parent))
from harness import Core, browser, watch_console

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/oex-theatre")
OUT.mkdir(parents=True, exist_ok=True)
EX = Path(__file__).resolve().parents[2] / "public/examples/20-welcome-kiosk"


class Theatre:
    """The stand-in Control Server's show."""
    def __init__(self):
        self.log, self.token, self.state, self.programme, self.black = [], 0, "IDLE", None, False
        self.programmes = [{"programme_id": 1, "name": "Ocean Ride", "duration_s": 312.5, "projection": "360", "stereo": "mono"},
                           {"programme_id": 2, "name": "Rollercoaster", "duration_s": 182.4, "projection": "360", "stereo": "sbs"}]


T = Theatre()


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def reply(self, code, body):
        data = json.dumps(body).encode()
        self.send_response(code)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def authed(self):
        return self.headers.get("authorization") == f"Bearer tok{T.token}"

    def do_GET(self):
        if self.path == "/api/v1/health":
            return self.reply(200, {"status": "ok", "product": "5Dx Control Server", "version": "1.0.0", "protocol": "5dx/1", "devices_connected": 3})
        if not self.authed():
            return self.reply(401, {"detail": "not signed in"})
        if self.path.startswith("/api/v1/programmes"):
            return self.reply(200, T.programmes)
        if self.path == "/api/v1/devices":
            return self.reply(200, {"vr_players": [{"device_id": "VR-01", "connected": True}, {"device_id": "VR-02", "connected": True}], "motion_platforms": [{"device_id": "PLATFORM-01", "connected": True}]})
        if self.path == "/api/v1/playback/state":
            name = next((p["name"] for p in T.programmes if p["programme_id"] == T.programme), "")
            return self.reply(200, {"server_time": time.time(), "programme_name": name, "position_s": 12.5 if T.state == "PLAYING" else 0, "loop_count": 0,
                                    "black_screen": T.black, "transition_active": False,
                                    "timeline": {"timeline_id": len(T.log), "state": T.state, "programme_id": T.programme, "duration_s": 182.4, "loop": True}})
        self.reply(404, {"detail": "not found"})

    def do_POST(self):
        n = int(self.headers.get("content-length") or 0)
        body = json.loads(self.rfile.read(n) or b"{}")
        if self.path == "/api/v1/auth/login":
            if body.get("password") != "seats-up":
                return self.reply(401, {"detail": "bad credentials"})
            T.token += 1
            T.log.append(f"login {body.get('username')}")
            return self.reply(200, {"token": f"tok{T.token}", "username": body.get("username"), "role": "OPERATOR"})
        if not self.authed():
            return self.reply(401, {"detail": "not signed in"})
        cmd = self.path.rsplit("/", 1)[-1]
        if cmd == "play":
            T.programme, T.state = body.get("programme_id"), "PLAYING"
            T.log.append(f"play {T.programme}")
        elif cmd in ("pause", "resume", "stop", "restart", "sync"):
            T.state = {"pause": "PAUSED", "resume": "PLAYING", "stop": "STOPPED"}.get(cmd, T.state)
            T.log.append(cmd)
        elif cmd == "black_screen":
            T.black = body.get("enabled", not T.black)
            T.log.append(f"black {T.black}")
        else:
            return self.reply(404, {"detail": "not found"})
        self.reply(200, {"result": "accepted", "action": cmd.upper()})


server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
threading.Thread(target=server.serve_forever, daemon=True).start()
URL = f"http://127.0.0.1:{server.server_address[1]}"


def wait(fn, seconds=15, step=0.2, page=None):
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


doc = json.loads((EX / "exhibit.json").read_text())
channels = [{"name": f"4d-{a}", "direction": "out", "min": 0, "max": 9999, "address": a} for a in ("play", "pause", "resume", "stop", "restart", "sync", "black")]
channels += [{"name": n, "direction": "in", "min": 0, "max": 99999, "address": a} for n, a in (("4d-state", "state"), ("4d-programme", "programme"), ("4d-title", "title"), ("4d-position", "position"), ("4d-devices", "devices"))]
node = doc["installation"]["nodes"][0]["id"]
doc["devices"].append({"id": "V-theatre", "name": "Ride theatre", "transport": "5dx", "protocol": "rest", "node": node, "channels": channels, "settings": {"user": "operator", "poll": 200}})
doc["variables"] += [{"name": "show", "value": ""}, {"name": "ride", "value": ""}]
doc["rules"] += [
    {"id": "R-show", "name": "Show state", "enabled": True, "when": {"type": "input", "channel": "4d-state"}, "if": [], "do": [{"type": "set", "var": "show", "value": {"event": True}}]},
    {"id": "R-ride", "name": "Ride title", "enabled": True, "when": {"type": "input", "channel": "4d-title"}, "if": [], "do": [{"type": "set", "var": "ride", "value": {"event": True}}]},
]
doc["cueLists"] = [{"id": "L1", "name": "Ride", "cues": [
    {"id": "Q1", "type": "theatre", "number": "1", "name": "", "preWait": 0, "postWait": 0, "continue": "none", "armed": True, "theatre": {"device": "V-theatre", "command": "pause"}},
]}]

errors = []
core = Core(exhibit=EX, mode="serve", port=8980)
try:
    core.api("/api/project/save", {"doc": doc, "dir": str(Path(tempfile.mkdtemp(prefix="oex-theatre-rw-")) / "exhibit")})
    # The computer's own settings: the server's address and the operator's password.
    core.api("/api/hw/settings", {"device": "V-theatre", "settings": {"url": URL, "user": "operator", "password": "seats-up"}})
    status = lambda: next((d["status"] for d in core.api("/api/hw")["devices"] if d["id"] == "V-theatre"), {})
    wait(lambda: status().get("state") == "connected", 15)
    print("device:", status())
    var = lambda name: core.api("/api/session")["vars"].get(name)
    wait(lambda: var("show") == "IDLE", 10)

    # Disarmed: the action is refused (nothing reaches the theatre).
    core.api("/api/session/actions", {"actions": [{"type": "theatre", "device": "V-theatre", "command": "play", "code": {"value": 2}}]})
    time.sleep(0.6)
    assert not any(l.startswith("play") for l in T.log), T.log
    core.api("/api/hw/arm", {})
    core.api("/api/session/actions", {"actions": [{"type": "theatre", "device": "V-theatre", "command": "play", "code": {"value": 2}}]})
    wait(lambda: var("show") == "PLAYING" and var("ride") == "Rollercoaster", 10)
    # A cue pauses it.
    core.api("/api/cues", {"cmd": "go", "list": "L1"})
    wait(lambda: var("show") == "PAUSED", 10)
    # Its output channel: resume, then black screens by name.
    core.api("/api/session/actions", {"actions": [{"type": "output", "channel": "4d-resume", "value": {"value": 1}}]})
    wait(lambda: var("show") == "PLAYING", 10)
    core.api("/api/session/actions", {"actions": [{"type": "theatre", "device": "Ride theatre", "command": "black", "on": True}]})
    wait(lambda: T.black, 5)
    # The server forgets the session: the device signs in again.
    T.token += 1
    wait(lambda: T.log.count("login operator") >= 2, 10)
    # Disarming stops the running show.
    core.api("/api/hw/disarm", {})
    wait(lambda: var("show") == "STOPPED", 10)
    print("theatre log:", T.log)
    assert T.log[:2] == ["login operator", "play 2"] and "pause" in T.log and "resume" in T.log and "black True" in T.log and T.log[-1] == "stop", T.log

    with sync_playwright() as p:
        b = browser(p)
        page = b.new_page(viewport={"width": 1500, "height": 950})
        watch_console(page, errors)
        page.goto(core.url("/studio.html"))
        page.click(".rail button:has-text('Hardware'):not([disabled])", timeout=30000)
        page.click(".list .item:has-text('Ride theatre')")
        page.click("button:has-text('Ask the Control Server')")
        page.wait_for_selector("td:text-is('Rollercoaster')", timeout=10000)
        page.screenshot(path=str(OUT / "01-hardware.png"), full_page=True)
        core.api("/api/hw/arm", {})
        n = len(T.log)
        page.locator("tr:has(td:text-is('Ocean Ride')) button:has-text('Play')").click(timeout=10000)
        wait(lambda: "play 1" in T.log[n:], 10, page=page)
        page.click(".rail button:has-text('Cues'):not([disabled])")
        page.wait_for_selector(".cq-top", timeout=10000)
        page.screenshot(path=str(OUT / "02a-cues.png"))
        page.locator(".cq-rows .cq-row:has-text('Ride theatre: pause')").click()
        page.screenshot(path=str(OUT / "02b-cue.png"))
        page.click(".tabs button:has-text('Settings')")
        page.locator("label.field:has(> span:text-is('Do')) select").select_option("play")
        page.wait_for_selector("label.field:has(> span:text-is('Programme (its code)')) option:text-is('2 · Rollercoaster (182 s)')", state="attached", timeout=10000)
        page.screenshot(path=str(OUT / "02-cue.png"))
        b.close()
    core.api("/api/hw/disarm", {})
finally:
    core.stop()
    server.shutdown()

errors = [e for e in errors if "favicon" not in e]
print("errors:", errors)
assert not errors, errors
print("theatre flow OK")
