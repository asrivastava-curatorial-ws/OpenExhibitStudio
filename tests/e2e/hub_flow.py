"""Museum hub: an exhibit computer (a second core paired with the same installation key), a PJLink
projector (pretend, with a password) and a device; status cards, projector power, restarting the
exhibit, maintenance notes, the schedule, an issue and visitor counts.

python3 tests/e2e/hub_flow.py [outdir]
"""
import hashlib, socket, sys, threading, time, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright
sys.path.insert(0, str(Path(__file__).parent))
from harness import Core, browser, watch_console

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/oex-hub-shots")
OUT.mkdir(parents=True, exist_ok=True)
errors = []

# A pretend projector speaking PJLink class 1 with the password "museum".
pj = {"power": "1", "commands": []}


def projector(sock):
    while True:
        c, _ = sock.accept()
        f = c.makefile("rb")
        rand = "1a2b3c4d"
        c.sendall(f"PJLINK 1 {rand}\r".encode())
        first = True
        while True:
            line = b""
            while not line.endswith(b"\r"):
                ch = f.read(1)
                if not ch:
                    break
                line += ch
            if not line:
                break
            cmd = line.decode().strip()
            if first:
                digest = hashlib.md5((rand + "museum").encode()).hexdigest()
                if not cmd.startswith(digest):
                    c.sendall(b"PJLINK ERRA\r")
                    break
                cmd = cmd[32:]
                first = False
            pj["commands"].append(cmd)
            if cmd == "%1POWR ?":
                c.sendall(f"%1POWR={pj['power']}\r".encode())
            elif cmd.startswith("%1POWR "):
                pj["power"] = cmd[-1]
                c.sendall(b"%1POWR=OK\r")
            elif cmd == "%1LAMP ?":
                c.sendall(b"%1LAMP=1234 1\r")
            elif cmd == "%1ERST ?":
                c.sendall(b"%1ERST=000010\r")
            elif cmd == "%1INPT ?":
                c.sendall(b"%1INPT=31\r")
            else:
                c.sendall(b"%1ERR1\r")
        c.close()


pjsock = socket.socket()
pjsock.bind(("127.0.0.1", 0))
pjsock.listen(4)
threading.Thread(target=projector, args=(pjsock,), daemon=True).start()
dev = socket.socket()
dev.bind(("127.0.0.1", 0))
dev.listen(8)
threading.Thread(target=lambda: [dev.accept()[0].close() for _ in iter(int, 1)], daemon=True).start()

# The exhibit computer plays a small exhibit.
import json, tempfile
EX = Path(tempfile.mkdtemp(prefix="oex-hub-ex-"))
(EX / "assets").mkdir()
(EX / "exhibit.json").write_text(json.dumps({
    "format": "openexhibit", "version": 2, "id": "Xhub", "title": "Space gallery", "languages": ["en"], "assets": {},
    "screens": [{"id": "D1", "name": "Main", "width": 1920, "height": 1080, "start": "S1", "idleSeconds": 0}],
    "scenes": [{"id": "S1", "name": "Start", "width": 1920, "height": 1080, "background": "#0d1117", "transition": {"type": "cut", "duration": 0}, "layers": []}],
    "variables": [], "rules": [], "timelines": [], "devices": [], "audience": {"decks": []},
    "installation": {"template": "Kiosk", "nodes": [{"id": "pc1", "name": "PC"}], "surfaces": [], "viewer": [0, 1.6, 0], "outputs": []},
    "settings": {"idleSeconds": 0, "autoplay": "", "hideCursor": True}, "plugins": [], "extensions": {},
}))
hub = Core(mode="serve", port=8852)
runner = Core(exhibit=EX, mode="serve", port=8853)
try:
    for c in (hub, runner):
        c.api("/api/site/node", {"clusterKey": "test-installation-key-0123456789"})
    rport = int(runner.base.rsplit(":", 1)[1])
    with sync_playwright() as p:
        b = browser(p)
        page = b.new_page(viewport={"width": 1500, "height": 950})
        watch_console(page, errors)
        page.on("response", lambda r: errors.append(f"http {r.status}: {r.request.method} {r.url}") if r.status >= 400 else None)
        try:
            page.goto(hub.url("/studio.html"))
            page.wait_for_selector("text=OpenExhibit Studio")
            page.click(".rail button:has-text('Hub')")
            page.wait_for_selector(".hub-top")
            page.click(".hub-top button:has-text('Components')")

            def add(name, group, kind, host, port, password=""):
                page.click("button:has-text('＋ Component')")
                page.fill(".modal label.field:has(> span:text-is('Name')) input", name)
                page.fill(".modal label.field:has(> span:text-is('Group (gallery, floor)')) input", group)
                page.select_option(".modal label.field:has(> span:text-is('Kind')) select", kind)
                page.fill(".modal label.field:has(> span:text-is('Address (IP or name)')) input", host)
                port_input = page.locator(".modal label.field:has(> span:text-matches('port|Port')) input").first
                port_input.fill(str(port))
                port_input.press("Enter")
                if password:
                    page.fill(".modal input[type=password]", password)
                page.click(".modal button.primary:has-text('Save')")
                page.wait_for_selector(f".hub-table td:has-text('{name}')")

            add("Space gallery kiosk", "Space gallery", "runner", "127.0.0.1", rport)
            add("Planetarium projector", "Space gallery", "projector", f"127.0.0.1", pjsock.getsockname()[1], "museum")
            add("Ticket printer", "Entrance", "device", "127.0.0.1", dev.getsockname()[1])
            page.click(".hub-top button:has-text('Overview')")
            page.wait_for_selector(".hub-card.ok:has-text('Space gallery kiosk')", timeout=20000)
            page.wait_for_selector(".hub-card:has-text('Planetarium projector') .line:has-text('lamp 1234 h')", timeout=20000)
            card = page.locator(".hub-card:has-text('Planetarium projector')").inner_text()
            assert "filter warning" in card, card
            page.wait_for_selector(".hub-card.ok:has-text('Ticket printer')", timeout=20000)
            page.screenshot(path=str(OUT / "01-overview.png"))

            # Projector power from its card, the exhibit computer's restart, maintenance notes.
            page.click(".hub-card:has-text('Planetarium projector')")
            page.click(".hub-side button:has-text('Switch off')")
            page.wait_for_selector("text=Switch off: done")
            assert pj["power"] == "0" and "%1POWR 0" in pj["commands"], pj
            page.click(".hub-card:has-text('Space gallery kiosk')")
            page.click(".hub-side button:has-text('Restart exhibit')")
            page.wait_for_selector(".toast:has-text('Restart exhibit')")
            page.select_option(".hub-side select", "attention")
            page.fill(".hub-side input[placeholder^='Add a note']", "Touch frame recalibrated")
            page.click(".hub-side button:has-text('Add')")
            page.wait_for_selector(".hub-log:has-text('Touch frame recalibrated')")
            page.screenshot(path=str(OUT / "02-detail.png"))

            # Schedule with a closed day.
            page.click(".hub-top button:has-text('Schedule')")
            page.click("button:has-text('＋ Opening')")
            page.click("button:has-text('＋ Closing')")
            page.click("button:has-text('Save schedule')")
            page.wait_for_selector("text=Schedule saved")
            sched = hub.api("/api/hub")["schedule"]
            assert [e["action"] for e in sched] == ["on", "off"] and all(e["id"] for e in sched), sched

            # An issue about the projector.
            page.click(".hub-top button:has-text('Issues')")
            page.click("button:has-text('＋ Issue')")
            page.fill(".modal label.field:has(> span:text-is('What is wrong')) input", "Filter warning on the planetarium projector")
            page.click(".modal button.chip:has-text('Planetarium projector')")
            page.click(".modal button.primary:has-text('Save')")
            page.wait_for_selector(".hub-issue:has-text('Filter warning')")

            # Visitor counts.
            page.click(".hub-top button:has-text('Visitors')")
            page.click("button:has-text('Edit counters')")
            page.click("button:has-text('＋ Counter')")
            page.click(".card button.primary:has-text('Save')")
            page.wait_for_selector(".hub-counter")
            page.click(".hub-counter button:has-text('＋1')")
            page.click(".hub-counter button:has-text('＋5')")
            page.wait_for_selector(".hub-counter .big-n:text-is('6')")
            page.screenshot(path=str(OUT / "03-visitors.png"))
            req = urllib.request.Request(hub.base + "/api/hub/counts.csv", headers={"x-oex-token": hub.token})
            csv = urllib.request.urlopen(req).read().decode("utf-8-sig")
            assert csv.splitlines()[1].endswith(",6"), csv
            print("errors:", errors)
            assert not errors, errors
            print("hub flow OK")
        except Exception:
            page.screenshot(path=str(OUT / "failed.png"))
            raise
finally:
    hub.stop()
    runner.stop()
