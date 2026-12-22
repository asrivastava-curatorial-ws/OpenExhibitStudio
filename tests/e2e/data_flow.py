"""Data: outside data into variables (web address, MQTT topic, webhook) and notifying other systems
(web request with a secret, MQTT message, e-mail), through the core API; then the Studio Data
workspace (presets, read now, click-to-map, lists, webhook test call).

python3 tests/e2e/data_flow.py [outdir]
Needs mosquitto (apt install mosquitto mosquitto-clients).
"""
import json, socket, stat, subprocess, sys, threading, time
import urllib.request, urllib.error
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from playwright.sync_api import sync_playwright
sys.path.insert(0, str(Path(__file__).parent))
from harness import Core, browser, watch_console

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/oex-data-shots")
OUT.mkdir(parents=True, exist_ok=True)
errors = []

# ---------------------------------------------------------------- stand-ins for outside systems

state = {"temp": 24.5}
received = []
RSS = ('<?xml version="1.0"?><rss version="2.0"><channel><title>Museum news</title>'
       '<item><title>Planetarium show at 4</title><link>http://x/1</link></item>'
       '<item><title>New gallery opens</title><link>http://x/2</link></item></channel></rss>')
CSV = 'exhibit,visitors\nPendulum,120\n"Engine hall, east",87\n'


class Web(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_GET(self):
        if self.path.startswith("/weather"):
            body, ct = json.dumps({"current": {"time": "2026-12-18T12:00", "temperature_2m": state["temp"], "relative_humidity_2m": 61, "wind_speed_10m": 7.9, "weather_code": 3}}), "application/json"
        elif self.path.startswith("/feed"):
            body, ct = RSS, "application/rss+xml"
        elif self.path.startswith("/sheet"):
            body, ct = CSV, "text/csv"
        else:
            self.send_response(404)
            self.end_headers()
            return
        b = body.encode()
        self.send_response(200)
        self.send_header("content-type", ct)
        self.send_header("content-length", str(len(b)))
        self.end_headers()
        self.wfile.write(b)

    def do_POST(self):
        n = int(self.headers.get("content-length", 0))
        received.append({"path": self.path, "headers": {k.lower(): v for k, v in self.headers.items()}, "body": self.rfile.read(n).decode()})
        self.send_response(200)
        self.end_headers()
        self.wfile.write(b"ok")


web = ThreadingHTTPServer(("127.0.0.1", 0), Web)
threading.Thread(target=web.serve_forever, daemon=True).start()
WEB = f"http://127.0.0.1:{web.server_address[1]}"

mails = []


def smtp_server(sock):
    while True:
        c, _ = sock.accept()
        f = c.makefile("rb")
        send = lambda x: c.sendall(x.encode())
        send("220 fake ESMTP\r\n")
        in_data, msg, log = False, [], []
        while True:
            line = f.readline().decode()
            if not line:
                break
            if in_data:
                if line == ".\r\n":
                    in_data = False
                    mails.append({"log": log, "msg": "".join(msg)})
                    send("250 queued\r\n")
                else:
                    msg.append(line)
                continue
            log.append(line.strip())
            cmd = line.split(" ")[0].strip().upper()
            if cmd == "EHLO":
                send("250-fake\r\n250-AUTH PLAIN LOGIN\r\n250 8BITMIME\r\n")
            elif cmd == "AUTH":
                send("235 ok\r\n")
            elif cmd in ("MAIL", "RCPT"):
                send("250 ok\r\n")
            elif cmd == "DATA":
                in_data = True
                send("354 go on\r\n")
            elif cmd == "QUIT":
                send("221 bye\r\n")
                break
            else:
                send("500 what\r\n")
        c.close()


smtp = socket.socket()
smtp.bind(("127.0.0.1", 0))
smtp.listen(4)
threading.Thread(target=smtp_server, args=(smtp,), daemon=True).start()

MQTT_PORT = 18830
broker = subprocess.Popen(["mosquitto", "-p", str(MQTT_PORT)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def wait(cond, t=10, what=""):
    end = time.time() + t
    while time.time() < end:
        v = cond()
        if v:
            return v
        time.sleep(0.15)
    raise AssertionError(f"timed out: {what}")


core = Core(mode="serve", port=8846)
try:
    with sync_playwright() as p:
        b = browser(p)
        page = b.new_page(viewport={"width": 1600, "height": 1000})
        watch_console(page, errors)
        page.on("response", lambda r: errors.append(f"http {r.status}: {r.request.method} {r.url}") if r.status >= 400 and "/hook/" not in r.url else None)
        page.goto(core.url("/studio.html"))
        page.wait_for_selector("text=OpenExhibit Studio")
        page.click("text=＋ New exhibit")
        page.fill(".modal input[type=text]", "Data test")
        page.click(".modal button.card:has-text('Custom')")
        page.click(".modal button.primary:has-text('Create')")
        page.wait_for_selector(".rail button.active")

        # 1. A web address from a preset, read now, click a value to map it.
        page.click(".rail button:has-text('Data')")
        page.click(".data-preset:has-text('Weather now')")
        url = page.locator("label.field:has(> span:text-is('Web address')) input[type=text]")
        url.fill(WEB + "/weather")
        url.press("Enter")
        page.click("button:has-text('Read now')")
        page.wait_for_selector(".data-tree .k:text-is('weather_code')")
        assert page.locator(".data-tree .leaf.mapped").count() == 3, "the preset's three values are marked"
        page.click(".data-tree .leaf.pick:has(.k:text-is('weather_code'))")
        page.wait_for_function("document.querySelectorAll('.data-maps tbody tr').length === 4")
        assert page.locator(".data-maps tbody tr").last.locator("input").first.input_value() == "weather_code"
        rows = page.locator(".data-maps tbody tr").all_inner_texts()
        assert len(rows) == 4 and "24.5" in rows[0], rows
        page.screenshot(path=str(OUT / "01-weather.png"))

        # 2. A news feed as a list.
        page.click(".data-preset:has-text('News feed')")
        url = page.locator("label.field:has(> span:text-is('Web address')) input[type=text]")
        url.fill(WEB + "/feed")
        url.press("Enter")
        page.click("button:has-text('Read now')")
        page.wait_for_selector(".data-list:has-text('2 items now')")
        assert page.locator(".data-list .chip.on:text-is('title')").count() == 1
        page.screenshot(path=str(OUT / "02-feed.png"))

        # 3. A webhook: the address with this computer's key, and a test call.
        page.click(".data-preset:has-text('Alert from another system')")
        page.wait_for_function("!document.querySelector('.data-code').innerText.includes('…')")
        code = page.locator(".data-code").first.inner_text()
        assert "/hook/alert?key=" in code and "…" not in code, code
        time.sleep(1.0)  # Studio hands the sources being edited to the core
        page.click("button:has-text('Send a test call')")
        page.wait_for_selector(".data-tree .str:has-text('Hello')", timeout=8000)
        page.wait_for_selector(".data-side .item.selected .pill.ok")
        page.screenshot(path=str(OUT / "03-hook.png"))
        assert core.api("/api/session")["vars"].get("alert") == "Hello"
        page.close()
        b.close()

    # ---------------------------------------------------------------- core API

    # 4. Connections stay on this computer; passwords and secrets never come back.
    c = core.api("/api/data/connections", {"smtp": {"host": "127.0.0.1", "port": smtp.getsockname()[1], "security": "none", "user": "kiosk@museum.example", "password": "pw"},
                                          "mqtt": {"host": "127.0.0.1", "port": MQTT_PORT}, "secrets": {"token": "s3cret"}})
    assert c["smtp"]["password"] == "••••••" and c["secrets"]["token"] == "••••••" and len(c["hookKey"]) >= 16, c
    key = c["hookKey"]
    core.api("/api/data/connections", c)
    path = Path(core.data) / "connections.json"
    raw = json.loads(path.read_text())
    assert raw["smtp"]["password"] == "pw" and raw["secrets"]["token"] == "s3cret" and raw["hookKey"] == key, raw
    assert stat.S_IMODE(path.stat().st_mode) == 0o600
    assert "connections" not in json.dumps(core.api("/api/site")), "not in the site profile pages receive"

    # 5. Formats and paths.
    r = core.api("/api/data/test", {"source": {"id": "t", "kind": "http", "url": WEB + "/feed", "format": "rss", "maps": [{"var": "top", "path": "rss.channel.item[0].title"}], "list": {"var": "news", "path": "rss.channel.item", "fields": ["title"], "max": 5}}})
    assert r["values"]["top"] == "Planetarium show at 4" and r["values"]["news"][1] == {"title": "New gallery opens"}, r["values"]
    r = core.api("/api/data/test", {"source": {"id": "c", "kind": "http", "url": WEB + "/sheet", "format": "csv", "maps": [{"var": "v", "path": "rows[1].visitors"}, {"var": "n", "path": "rows[-1].exhibit"}]}})
    assert r["values"] == {"v": 87, "n": "Engine hall, east"}, r["values"]

    # 6. An exhibit whose rules react to outside data and notify other systems.
    doc = core.api("/api/project")["doc"]
    doc["data"] = {"sources": [
        {"id": "Dw", "name": "Weather", "kind": "http", "url": WEB + "/weather", "format": "json", "interval": 1, "maps": [{"var": "temperature", "path": "current.temperature_2m"}]},
        {"id": "Dm", "name": "Tank", "kind": "mqtt", "topic": "museum/hall1/#", "format": "json", "interval": 0, "maps": [{"var": "level", "path": "value.level"}]},
        {"id": "Dh", "name": "Alert", "kind": "hook", "hook": "alert", "format": "json", "interval": 0, "maps": [{"var": "alert", "path": "message"}]},
    ]}
    doc["variables"] = [{"name": "temperature", "value": 0}, {"name": "level", "value": 0}, {"name": "alert", "value": ""}, {"name": "hot", "value": False}]
    doc["rules"] = [
        {"id": "r1", "name": "hot", "enabled": True, "when": {"type": "data", "source": "Dw"}, "if": [{"left": {"var": "temperature"}, "op": ">", "right": {"value": 30}}], "do": [{"type": "set", "var": "hot", "value": {"value": True}}]},
        {"id": "r2", "name": "relay", "enabled": True, "when": {"type": "hook", "name": "alert"}, "if": [],
         "do": [{"type": "webhook", "url": WEB + "/sink", "method": "POST", "body": '{"alert": "{value.message}", "level": {value.level}, "t": "{temperature}"}', "headers": [["Authorization", "Bearer {secret:token}"]]}]},
        {"id": "r3", "name": "tank", "enabled": True, "when": {"type": "data", "source": "Dm"}, "if": [],
         "do": [{"type": "mqtt", "topic": "museum/out", "payload": "level {level}"},
                {"type": "email", "to": "staff@museum.example", "subject": "Tank level {level}", "body": "Level is {level} on {value.topic}.\n.\nEnd"}]},
    ]
    core.api("/api/session/load", {"doc": doc, "keep": False})
    wait(lambda: core.api("/api/session")["vars"].get("temperature") == 24.5, what="weather into a variable")
    state["temp"] = 31.2
    wait(lambda: core.api("/api/session")["vars"].get("hot") is True, what="a rule on new data")

    # 7. Webhooks: a wrong key is refused; the right one sets variables and runs rules.
    def hook(body, k):
        req = urllib.request.Request(f"{core.base}/hook/alert?key={k}", data=json.dumps(body).encode(), headers={"content-type": "application/json"}, method="POST")
        try:
            with urllib.request.urlopen(req, timeout=10) as r:
                return r.status
        except urllib.error.HTTPError as e:
            return e.code
    assert hook({"message": "x"}, "wrong") == 403
    assert hook({"message": "Fire drill at 3", "level": 2}, key) == 200
    sink = wait(lambda: [x for x in received if x["path"] == "/sink"], what="the webhook action")[0]
    assert json.loads(sink["body"]) == {"alert": "Fire drill at 3", "level": 2, "t": "31.2"}, sink["body"]
    assert sink["headers"]["authorization"] == "Bearer s3cret" and sink["headers"]["content-type"] == "application/json"
    assert core.api("/api/session")["vars"]["alert"] == "Fire drill at 3"
    with urllib.request.urlopen(f"{core.base}/hook/alert?key={key}&message=From%20a%20link", timeout=10) as r:
        assert r.status == 200
    assert core.api("/api/session")["vars"]["alert"] == "From a link"

    # 8. MQTT in and out, and an e-mail (dot lines escaped).
    sub = subprocess.Popen(["mosquitto_sub", "-p", str(MQTT_PORT), "-t", "museum/out", "-C", "1", "-W", "15"], stdout=subprocess.PIPE, text=True)
    time.sleep(0.6)  # subscribed before the exhibit publishes
    def publish():
        subprocess.run(["mosquitto_pub", "-p", str(MQTT_PORT), "-t", "museum/hall1/tank", "-m", '{"level": 42}'], check=True)
        return core.api("/api/session")["vars"].get("level") == 42
    wait(lambda: publish() or (time.sleep(0.4) and False), t=12, what="an MQTT message into a variable")
    out, _ = sub.communicate(timeout=15)
    assert out.strip() == "level 42", out
    mail = wait(lambda: mails, what="the e-mail")[0]
    assert "RCPT TO:<staff@museum.example>" in mail["log"] and any(l.startswith("AUTH PLAIN") for l in mail["log"]), mail["log"]
    assert "Subject: Tank level 42" in mail["msg"] and "Level is 42 on museum/hall1/tank." in mail["msg"] and "\r\n..\r\n" in mail["msg"], mail["msg"]
    time.sleep(1.5)
    assert len(mails) == 1, "at most one e-mail a minute per action"

    values = core.api("/api/data/values")
    assert set(values) >= {"Dw", "Dm", "Dh"} and values["Dw"]["error"] is None, values.keys()
    print("errors:", errors)
    assert not errors, errors
    print("data flow OK")
except Exception:
    try:
        page.screenshot(path=str(OUT / "failed.png"))
    except Exception:
        pass
    raise
finally:
    core.stop()
    broker.terminate()
