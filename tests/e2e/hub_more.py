"""Museum hub, more: serial projectors (cabled to this computer and to an exhibit computer, on pretend
serial ports), exhibit use, the lights (patch, levels set live, a recorded look and a fader, sent over
Art-Net), visitor forms, staff accounts, and the staff page — an operator's phone (power, an issue with a
photo, counting, a form, the lights), a viewer limited to one gallery, a technician, and a lighting panel
on a wall tablet — then photos and notes in Studio and Analytics.

python3 tests/e2e/hub_more.py [outdir]
"""
import json, os, select, socket, struct, sys, tempfile, threading, time, urllib.request, urllib.error, zlib
from pathlib import Path
from playwright.sync_api import sync_playwright
sys.path.insert(0, str(Path(__file__).parent))
from harness import Core, browser, watch_console

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/oex-hub-more")
OUT.mkdir(parents=True, exist_ok=True)
errors = []

# Two pretend serial ports: what a projector on each would receive.
ports = {}
for k in ("dome", "lobby"):
    master, slave = os.openpty()
    ports[k] = {"master": master, "slave": slave, "name": os.ttyname(slave), "got": bytearray()}


def read_ports():
    while True:
        fds = [p["master"] for p in ports.values()]
        r, _, _ = select.select(fds, [], [], 0.2)
        for p in ports.values():
            if p["master"] in r:
                try:
                    p["got"] += os.read(p["master"], 1024)
                except OSError:
                    pass


threading.Thread(target=read_ports, daemon=True).start()


def wait_bytes(k, want, seconds=10):
    end = time.time() + seconds
    while time.time() < end:
        if want in bytes(ports[k]["got"]):
            return
        time.sleep(0.1)
    raise AssertionError(f"{k} port got {bytes(ports[k]['got'])!r}, not {want!r}")


# Art-Net from the hub's lights.
art = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
art.bind(("127.0.0.1", 6454))
art.settimeout(0.5)


def wait_dmx(want, seconds=15):
    end = time.time() + seconds
    last = None
    while time.time() < end:
        try:
            p, _ = art.recvfrom(2048)
        except socket.timeout:
            continue
        if p[:8] != b"Art-Net\0" or struct.unpack("<H", p[8:10])[0] != 0x5000:
            continue
        u = struct.unpack("<H", p[14:16])[0]
        data = p[18:18 + struct.unpack(">H", p[16:18])[0]]
        last = (u, list(data[:12]))
        if u == 0 and want(data):
            return data
    raise AssertionError(f"no matching Art-Net (last {last})")


def png(w=64, h=48):
    raw = b"".join(b"\0" + bytes([200, 60, 40]) * w for _ in range(h))
    chunk = lambda t, d: struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xffffffff)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b"")


PHOTO = Path(tempfile.mkdtemp(prefix="oex-hub-photo-")) / "broken lamp.png"
PHOTO.write_bytes(png())

EX = Path(tempfile.mkdtemp(prefix="oex-hub-ex-"))
(EX / "assets").mkdir()
(EX / "exhibit.json").write_text(json.dumps({
    "format": "openexhibit", "version": 2, "id": "Xlobby", "title": "Lobby welcome", "languages": ["en"], "assets": {},
    "screens": [{"id": "D1", "name": "Main", "width": 1920, "height": 1080, "start": "S1", "idleSeconds": 0}],
    "scenes": [{"id": "S1", "name": "Start", "width": 1920, "height": 1080, "background": "#0d1117", "transition": {"type": "cut", "duration": 0}, "layers": []}],
    "variables": [], "rules": [], "timelines": [], "devices": [], "audience": {"decks": []},
    "installation": {"template": "Kiosk", "nodes": [{"id": "pc1", "name": "PC"}], "surfaces": [], "viewer": [0, 1.6, 0], "outputs": []},
    "settings": {"idleSeconds": 0, "autoplay": "", "hideCursor": True}, "plugins": [], "extensions": {},
}))


def staff_api(core, path, token, body=None, raw=None, headers=None):
    h = {"x-oex-staff": token, **(headers or {})}
    data = raw if raw is not None else (None if body is None else json.dumps(body).encode())
    if body is not None:
        h["content-type"] = "application/json"
    req = urllib.request.Request(core.base + path, data=data, headers=h, method="POST" if data is not None else "GET")
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            return r.status, r.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()


def set_range(loc, value):
    loc.evaluate("(el, v) => { el.value = String(v); el.dispatchEvent(new Event('input', { bubbles: true })); }", value)


def field(page, label):
    return page.locator(f".modal label.field:has(> span:text-is('{label}'))")


hub = Core(mode="serve", port=9026)
runner = Core(exhibit=EX, mode="serve", port=9027)
expected_http = []  # refusals the test asks for on purpose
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

            # ---------------------------------------------------------------- components
            page.click(".hub-top button:has-text('Components')")
            page.click("button:has-text('＋ Component')")
            field(page, "Name").locator("input").fill("Lobby kiosk")
            field(page, "Group (gallery, floor)").locator("input").fill("Lobby")
            field(page, "Address (IP or name)").locator("input").fill("127.0.0.1")
            port_input = page.locator(".modal label.field:has(> span:text-is('Port')) input")
            port_input.fill(str(rport))
            port_input.press("Enter")
            page.click(".modal button.primary:has-text('Save')")
            page.wait_for_selector(".hub-table td:has-text('Lobby kiosk')")

            def add_serial(name, group, via, port, protocol, cmd_on=""):
                page.click("button:has-text('＋ Component')")
                field(page, "Name").locator("input").fill(name)
                field(page, "Group (gallery, floor)").locator("input").fill(group)
                field(page, "Kind").locator("select").select_option("serial")
                field(page, "Cabled to").locator("select").select_option(label=via)
                field(page, "Serial port").locator("input").fill(port)
                field(page, "Commands").locator("select").select_option(protocol)
                if cmd_on:
                    field(page, "Switch on").locator("input").fill(cmd_on)
                page.screenshot(path=str(OUT / f"00-serial-{group}.png"))
                page.click(".modal button.primary:has-text('Save')")
                page.wait_for_selector(f".hub-table td:has-text('{name}')")

            add_serial("Dome projector", "Dome", "This computer", ports["dome"]["name"], "epson")
            add_serial("Lobby projector", "Lobby", "Lobby kiosk", ports["lobby"]["name"], "custom", r"\x02PON\x03")
            comps = {c["name"]: c for c in hub.api("/api/hub")["components"]}
            assert comps["Lobby projector"]["via"] == comps["Lobby kiosk"]["id"] and comps["Lobby projector"]["cmdOn"] == r"\x02PON\x03", comps
            page.screenshot(path=str(OUT / "01-components.png"))

            page.click(".hub-top button:has-text('Overview')")
            page.wait_for_selector(".hub-card.ok:has-text('Lobby kiosk')", timeout=25000)
            page.click(".hub-card:has-text('Dome projector')")
            page.click(".hub-side button:has-text('Switch on')")
            page.wait_for_selector(".toast:has-text('Switch on: done')")
            wait_bytes("dome", b"PWR ON\r")
            page.click(".hub-card:has-text('Lobby projector')")
            page.wait_for_selector(".hub-side:has-text('on Lobby kiosk')")
            page.click(".hub-side button:has-text('Switch on')")
            wait_bytes("lobby", b"\x02PON\x03")
            print("serial projectors OK")

            # Exhibit use on the exhibit computer reaches the hub.
            runner.api("/api/session/event", {"kind": "visit"})
            for _ in range(3):
                runner.api("/api/session/event", {"kind": "press", "source": "B1"})
            rid = comps["Lobby kiosk"]["id"]
            end = time.time() + 30
            use = {}
            while time.time() < end:
                use = hub.api("/api/hub")["usage"].get(rid, {})
                if any(v == {"visits": 1, "presses": 3} for v in use.values()):
                    break
                time.sleep(1)
            assert any(v == {"visits": 1, "presses": 3} for v in use.values()), use
            print("exhibit use OK")

            # ---------------------------------------------------------------- lighting
            page.click(".hub-top button:has-text('Lighting')")
            page.locator(".hub-narrow label.field:has(> span:text-is('To (DMX node address)')) input").fill("127.0.0.1")
            page.locator(".hub-narrow label.field:has(> span:text-is('To (DMX node address)')) input").press("Enter")

            def add_light(name, kind, address):
                page.click("button:has-text('＋ Light')")
                field(page, "Name").locator("input").fill(name)
                field(page, "Kind").locator("select").select_option(kind)
                a = field(page, "First channel (address)").locator("input")
                a.fill(str(address))
                a.press("Enter")
                page.click(".modal button.primary:has-text('Add')")
                page.wait_for_selector(f".hub-table a:has-text('{name}')")

            add_light("Lobby wash", "drgb", 1)
            add_light("Spot", "i", 10)
            page.click(".hub-narrow button.primary:has-text('Save')")
            page.wait_for_selector("text=Lighting saved")
            page.click("button:has-text('Set live…')")
            wash = page.locator(".hub-table tr:has-text('Lobby wash') .hub-level input[type=range]")
            for k, v in enumerate([255, 255, 128, 0]):
                set_range(wash.nth(k), v)
            set_range(page.locator(".hub-table tr:has-text('Spot') .hub-level input[type=range]").first, 200)
            wait_dmx(lambda d: list(d[:4]) == [255, 255, 128, 0] and d[9] == 200)
            page.screenshot(path=str(OUT / "02-lights-live.png"))
            page.click("button:has-text('● Record as a new look')")
            page.wait_for_selector("text=Look recorded")
            page.click(".hub-look:has-text('Look 1') button[title='Edit']")
            field(page, "Name").locator("input").fill("Open")
            fade = field(page, "Fade in (seconds)").locator("input")
            fade.fill("0")
            fade.press("Enter")
            page.click(".modal button.primary:has-text('Save')")
            page.wait_for_selector(".hub-look:has-text('Open')")
            page.click("button:has-text('Stop setting live')")
            wait_dmx(lambda d: list(d[:4]) == [0, 0, 0, 0] and d[9] == 0)
            page.click(".hub-look-run:has-text('Open')")
            wait_dmx(lambda d: list(d[:4]) == [255, 255, 128, 0] and d[9] == 200)
            page.click("button:has-text('＋ Fader')")
            page.locator(".hub-fader input:not([type=range])").first.fill("House lights")
            page.click(".hub-narrow button.primary:has-text('Save')")
            page.wait_for_selector("text=Lighting saved")
            set_range(page.locator(".hub-fader input[type=range]"), 50)
            wait_dmx(lambda d: d[0] == 128 and list(d[1:4]) == [255, 128, 0] and d[9] == 100)
            page.screenshot(path=str(OUT / "03-lights.png"))
            print("lights OK")

            # ---------------------------------------------------------------- visitor forms and counters
            page.click(".hub-top button:has-text('Visitors')")
            page.click("button:has-text('Edit counters')")
            page.click("button:has-text('＋ Counter')")
            page.locator(".card .row input").first.fill("Main door")
            page.click(".card button.primary:has-text('Save')")
            page.wait_for_selector(".hub-counter:has-text('Main door')")
            page.click(".hub-narrow .tabs button:has-text('Forms'), .hub-narrow button:has-text('Forms')")
            page.click("button:has-text('＋ Form')")
            field(page, "Name").locator("input").fill("Exit survey")
            page.click(".modal button:has-text('＋ Question')")
            q = page.locator(".modal .hub-field-edit")
            q.nth(1).locator("input").first.fill("Group")
            q.nth(1).locator("textarea").fill("Family\nSchool\nSolo")
            q.nth(1).locator("label:has-text('Must be filled in') input").check()
            page.click(".modal button:has-text('＋ Question')")
            q.nth(2).locator("input").first.fill("Time at the exhibit")
            q.nth(2).locator("select").select_option("timer")
            page.click(".modal button:has-text('＋ Question')")
            q.nth(3).locator("input").first.fill("Rating")
            q.nth(3).locator("select").select_option("scale")
            page.screenshot(path=str(OUT / "04-form-editor.png"))
            page.click(".modal button.primary:has-text('Save form')")
            page.wait_for_selector(".hub-form-item:has-text('Exit survey')")
            page.click(".hf button.hf-go:has-text('＋')")
            page.click(".hf button.hf-go:has-text('＋')")
            page.click(".hf .hf-chip:has-text('School')")
            page.click(".hf .hf-chip:text-is('4')")
            page.click(".hf-save")
            page.wait_for_selector("text=Answer saved")
            page.wait_for_selector(".hub-form-main td:has-text('School')")
            tr = hub.api("/api/hub")
            entry = tr["entries"][0]
            names = {f["label"]: f["id"] for f in tr["trackers"][0]["fields"]}
            assert entry["values"][names["How many in the group"]] == 2 and entry["values"][names["Group"]] == "School" and entry["values"][names["Rating"]] == 4, entry
            page.screenshot(path=str(OUT / "05-forms.png"))

            # ---------------------------------------------------------------- staff accounts
            page.click(".hub-top button:has-text('Staff')")
            page.wait_for_selector(".hub-qr")

            def account(name, role, pin, groups=()):
                page.click("button:has-text('＋ Account')")
                field(page, "Name (they sign in with it)").locator("input").fill(name)
                field(page, "Role").locator("select").select_option(role)
                page.fill(".modal input[type=password]", pin)
                for g in groups:
                    page.click(f".modal button.chip:has-text('{g}')")
                page.click(".modal button.primary:has-text('Save')")
                page.wait_for_selector(f".hub-table td:has-text('{name}')")

            account("Asha", "operator", "2468")
            account("Meena", "viewer", "1122", ["Lobby"])
            account("Ravi", "technician", "1357")
            account("Wall panel", "lights", "9999")
            users = hub.api("/api/hub")["users"]
            assert all("hash" not in u and "salt" not in u and u["pin"] for u in users), users
            meena = next(u for u in users if u["name"] == "Meena")
            assert meena["groups"] == ["Lobby"], meena
            page.screenshot(path=str(OUT / "06-staff.png"))

            # ---------------------------------------------------------------- the operator's phone
            phone_ctx = b.new_context(viewport={"width": 390, "height": 844}, has_touch=True, is_mobile=True)
            phone = phone_ctx.new_page()
            watch_console(phone, errors)
            phone.on("response", lambda r: (expected_http.append(r.url) if r.status == 401 and r.url.endswith("/api/staff/login") else errors.append(f"phone http {r.status}: {r.url}")) if r.status >= 400 else None)
            phone.goto(hub.base + "/staff")
            phone.fill(".signin input:not([type=password])", "asha")
            phone.fill(".signin input[type=password]", "0000")
            phone.click(".signin button.primary")
            phone.wait_for_selector(".signin .err:has-text('wrong name or PIN')")
            phone.fill(".signin input[type=password]", "2468")
            phone.click(".signin button.primary")
            phone.wait_for_selector(".staff header:has-text('Asha')")
            phone.wait_for_selector(".card.ok:has-text('Lobby kiosk')")
            phone.screenshot(path=str(OUT / "07-phone-status.png"))
            phone.click(".card-head:has-text('Dome projector')")
            phone.click(".detail button:has-text('Switch off')")
            phone.click(".sheet button:has-text('Yes')")
            wait_bytes("dome", b"PWR OFF\r")
            phone.wait_for_selector(".toast:has-text('Switch off: done')")

            # An issue with a photo, from the kiosk's card.
            phone.click(".card-head:has-text('Lobby kiosk')")
            phone.click(".detail button:has-text('Report an issue with Lobby kiosk')")
            phone.wait_for_selector(".form h2:has-text('Report an issue')")
            phone.fill(".form label:has-text('What is wrong') input", "Touch screen does not answer")
            phone.fill(".form textarea", "Left half of the screen ignores touches.")
            phone.click(".form .chip:has-text('Now')")
            phone.set_input_files(".form input[type=file]", str(PHOTO))
            phone.wait_for_selector(".form .chip:has-text('broken lamp.png')")
            phone.screenshot(path=str(OUT / "08-phone-report.png"))
            phone.click(".form button.primary:has-text('Send')")
            phone.wait_for_selector(".toast:has-text('Issue reported')")
            phone.click(".card-head:has-text('Touch screen does not answer')")
            phone.wait_for_selector(".photos img.photo")
            phone.wait_for_function("() => { const i = document.querySelector('.photos img.photo'); return i && i.naturalWidth === 64; }")
            issue = next(i for i in hub.api("/api/hub")["issues"] if i["title"] == "Touch screen does not answer")
            assert issue["by"] == "Asha" and issue["priority"] == "high" and issue["components"] == [rid] and issue["files"][0]["name"] == "broken lamp.png", issue
            phone.screenshot(path=str(OUT / "09-phone-issue.png"))

            # Counting and a form.
            phone.click("nav button:has-text('Visitors')")
            phone.click(".counter:has-text('Main door') button:has-text('＋1')")
            phone.wait_for_selector(".counter:has-text('Main door') .n:text-is('1')")
            phone.click("button.wide:has-text('Exit survey')")
            phone.click(".hf .hf-chip:has-text('Family')")
            phone.click(".hf-field:has-text('Time at the exhibit') .hf-go")
            phone.wait_for_timeout(1300)
            phone.click(".hf-field:has-text('Time at the exhibit') .hf-stop")
            phone.click(".hf-save")
            phone.wait_for_selector(".toast:has-text('Saved')")
            ent = [e for e in hub.api("/api/hub")["entries"] if e["by"] == "Asha"]
            assert len(ent) == 1 and ent[0]["values"][names["Group"]] == "Family" and ent[0]["values"][names["Time at the exhibit"]] >= 1, ent

            # The lights from the phone.
            phone.click("nav button:has-text('Lights')")
            phone.wait_for_selector(".look.on:has-text('Open')")
            phone.screenshot(path=str(OUT / "10-phone-lights.png"))
            set_range(phone.locator(".fader input[type=range]"), 100)
            wait_dmx(lambda d: d[0] == 255 and d[9] == 200)
            print("operator phone OK")

            # ---------------------------------------------------------------- a viewer limited to the lobby
            v_ctx = b.new_context(viewport={"width": 390, "height": 844}, is_mobile=True)
            viewer = v_ctx.new_page()
            watch_console(viewer, errors)
            viewer.goto(hub.base + "/staff")
            viewer.fill(".signin input:not([type=password])", "Meena")
            viewer.fill(".signin input[type=password]", "1122")
            viewer.click(".signin button.primary")
            viewer.wait_for_selector(".staff header:has-text('Meena')")
            viewer.wait_for_selector(".card:has-text('Lobby kiosk')")
            assert viewer.locator(".card:has-text('Dome projector')").count() == 0
            assert viewer.locator("nav button:has-text('Lights')").count() == 0
            viewer.click(".card-head:has-text('Lobby projector')")
            assert viewer.locator(".detail button:has-text('Switch on')").count() == 0
            viewer.screenshot(path=str(OUT / "11-viewer.png"))
            token = viewer.evaluate("() => localStorage.getItem('oex-staff-token')")
            code, _ = staff_api(hub, "/api/staff/act", token, {"target": comps["Lobby projector"]["id"], "action": "on"})
            assert code == 403, code
            code, _ = staff_api(hub, "/api/staff/light", token, {"off": True})
            assert code == 403, code
            st = json.loads(staff_api(hub, "/api/staff/state", token)[1])
            assert [c["name"] for c in st["components"]] == ["Lobby kiosk", "Lobby projector"] and st["lighting"] is None, st
            assert all("host" not in c and "password" not in c for c in st["components"]), st["components"]
            code, _ = staff_api(hub, "/api/staff/state", "not-a-token")
            assert code == 401, code
            code, _ = staff_api(hub, f"/api/staff/issues/{issue['id']}/files/broken%20lamp.png", "")
            assert code == 401, code
            code, _ = staff_api(hub, f"/api/staff/issues/{issue['id']}/files/..%2Fhub.json", token)
            assert code == 404, code
            print("viewer limits OK")

            # ---------------------------------------------------------------- the technician
            t_ctx = b.new_context(viewport={"width": 390, "height": 844}, is_mobile=True)
            tech = t_ctx.new_page()
            watch_console(tech, errors)
            tech.goto(hub.base + "/staff")
            tech.fill(".signin input:not([type=password])", "Ravi")
            tech.fill(".signin input[type=password]", "1357")
            tech.click(".signin button.primary")
            tech.wait_for_selector(".staff header:has-text('Ravi')")
            tech.click("nav button:has-text('Issues')")
            tech.click(".card-head:has-text('Touch screen does not answer')")
            tech.click(".detail .chip:has-text('Being fixed')")
            tech.wait_for_selector(".toast:has-text('Marked being fixed')")
            tech.fill(".detail input[placeholder='Add a note']", "Recalibrated; new cable ordered")
            tech.click(".detail button:has-text('Add')")
            tech.wait_for_selector(".log:has-text('Recalibrated; new cable ordered')")
            tech.click("nav button:has-text('Status')")
            tech.click(".card-head:has-text('Lobby kiosk')")
            tech.click(".maint .chip:has-text('Needs attention')")
            tech.wait_for_selector(".card:has-text('Lobby kiosk') .pill:has-text('Needs attention')")
            issue = next(i for i in hub.api("/api/hub")["issues"] if i["id"] == issue["id"])
            assert issue["status"] == "working" and issue["notes"][-1]["by"] == "Ravi", issue
            tech.screenshot(path=str(OUT / "12-technician.png"))
            print("technician OK")

            # ---------------------------------------------------------------- the lighting panel
            w_ctx = b.new_context(viewport={"width": 1024, "height": 768}, has_touch=True)
            wall = w_ctx.new_page()
            watch_console(wall, errors)
            wall.goto(hub.base + "/staff")
            wall.fill(".signin input:not([type=password])", "Wall panel")
            wall.fill(".signin input[type=password]", "9999")
            wall.click(".signin button.primary")
            wall.wait_for_selector(".staff.panel .look:has-text('Open')")
            assert wall.locator("nav").count() == 0 and wall.locator(".card").count() == 0
            wall.screenshot(path=str(OUT / "13-wall-panel.png"))
            wall.click("button:has-text('All off')")
            wall.click(".sheet button:has-text('Yes')")
            wait_dmx(lambda d: list(d[:4]) == [0, 0, 0, 0] and d[9] == 0)
            wall.click(".look:has-text('Open')")
            wait_dmx(lambda d: d[0] == 255 and d[9] == 200)
            print("lighting panel OK")

            # ---------------------------------------------------------------- Studio: photos, notes, figures
            page.click(".hub-top button:has-text('Issues')")
            page.click(".hub-issue:has-text('Touch screen does not answer')")
            page.wait_for_function("() => { const i = document.querySelector('.hub-file img'); return i && i.naturalWidth === 64; }")
            page.wait_for_selector(".modal .hub-log:has-text('Recalibrated; new cable ordered')")
            page.fill(".modal input[placeholder^='Add a note']", "Cable fitted")
            page.locator(".modal label.field:has(> span:text-is('Status')) select").select_option("done")
            page.click(".modal button.primary:has-text('Save')")
            page.wait_for_selector(".hub-issue:has-text('Touch screen') ", state="detached")
            issue = next(i for i in hub.api("/api/hub")["issues"] if i["id"] == issue["id"])
            assert issue["status"] == "done" and issue.get("closedAt") and issue["notes"][-1]["text"] == "Cable fitted" and len(issue["files"]) == 1, issue

            page.click(".hub-top button:has-text('Analytics')")
            page.wait_for_selector(".hub-tile:has-text('Visitors')")
            tiles = page.locator(".hub-tile").all_inner_texts()
            assert any("Visitors" in t and "\n1\n" in f"\n{t}\n" for t in tiles), tiles
            assert any("Exhibit visits" in t and "\n1\n" in f"\n{t}\n" for t in tiles), tiles
            assert any("Issues fixed" in t and "1 of 1" in t for t in tiles), tiles
            page.wait_for_selector(".hub-chart:has-text('Share of the time online') .hub-hbar:has-text('Lobby kiosk')")
            page.wait_for_selector(".hub-form-sum:has-text('Exit survey') .hub-hbar:has-text('Family')")
            page.screenshot(path=str(OUT / "14-analytics.png"), full_page=True)
            page.click("button:has-text('Tables')")
            page.wait_for_selector(".hub-chart table td:has-text('Lobby kiosk')")
            page.click(".hub-top button:has-text('Visitors')")
            page.click(".hub-narrow button:has-text('Forms')")
            csv_req = urllib.request.Request(hub.base + f"/api/hub/trackers/{tr['trackers'][0]['id']}/csv", headers={"x-oex-token": hub.token})
            rows = urllib.request.urlopen(csv_req).read().decode("utf-8-sig").splitlines()
            assert rows[0] == "date,time,by,How many in the group,Group,Time at the exhibit,Rating" and len(rows) == 3, rows
            # The wrong PIN on purpose shows as a refused request in the phone's console.
            for _ in expected_http:
                msg = "error: Failed to load resource: the server responded with a status of 401 (Unauthorized)"
                if msg in errors:
                    errors.remove(msg)
            print("errors:", errors)
            assert not errors, errors
            print("HUB MORE OK")
        except Exception:
            page.screenshot(path=str(OUT / "failed.png"))
            raise
finally:
    hub.stop()
    runner.stop()
