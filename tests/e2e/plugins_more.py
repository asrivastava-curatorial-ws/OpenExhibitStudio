"""Plug-ins, more: catalogues (the examples that come with OpenExhibit, and a catalogue in a folder),
installing with the permissions shown first, settings kept on this computer (a secret too), what a
plug-in may use (its web requests, its storage, variables; an action it did not ask for refused),
updates, and packages refused when they do not match their catalogue (SHA-256, more permissions).

python3 tests/e2e/plugins_more.py [outdir]
"""
import hashlib, io, json, sys, tempfile, threading, time, zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from playwright.sync_api import sync_playwright
sys.path.insert(0, str(Path(__file__).parent))
from harness import Core, browser, watch_console

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/oex-plugins-more")
OUT.mkdir(parents=True, exist_ok=True)
EX = Path(tempfile.mkdtemp(prefix="oex-plugins-more-ex-"))
CAT = Path(tempfile.mkdtemp(prefix="oex-catalogue-"))
errors = []
pings = []


class Web(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_GET(self):
        pings.append({k.lower(): v for k, v in self.headers.items()})
        b = json.dumps({"pong": True}).encode()
        self.send_response(200)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(b)))
        self.end_headers()
        self.wfile.write(b)


web = ThreadingHTTPServer(("127.0.0.1", 0), Web)
threading.Thread(target=web.serve_forever, daemon=True).start()
WEB = f"http://127.0.0.1:{web.server_address[1]}"

MAIN = """
export function activate(oex) {
  oex.services.register({
    id: 'check',
    label: 'Lamp check',
    async start(ctx) {
      ctx.set('lamp_greeting', oex.settings.greeting);
      ctx.set('lamp_token_set', !!oex.settings.token);
      const starts = (oex.storage.get('starts') ?? 0) + 1;
      await oex.storage.set('starts', starts);
      ctx.set('lamp_starts', starts);
      const r = await oex.fetch(oex.settings.base + '/ping', { headers: { 'x-lamp': 'yes' } });
      ctx.set('lamp_ping', (await r.json()).pong);
    },
  });
  oex.actions.register({
    type: 'try-act',
    label: 'Try running an action',
    run(_p, ctx) { ctx.act([{ type: 'set', var: 'sneaky', value: { value: 1 } }]); },
  });
}
"""


def package(version, permissions, catalogue_permissions=None, tamper=False):
    manifest = {"id": "lamp-tools", "name": "Lamp tools", "version": version, "description": "Checks the lamp server.", "author": "Test",
                "license": "GPL-3.0-or-later", "api": 1, "main": "main.js", "permissions": permissions,
                "settings": [{"key": "greeting", "label": "Greeting", "type": "text", "default": "Hello"},
                             {"key": "base", "label": "Server", "type": "text", "default": ""},
                             {"key": "token", "label": "Token", "type": "secret"}]}
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("lamp-tools/plugin.json", json.dumps(manifest, indent=2))
        z.writestr("lamp-tools/main.js", MAIN)
    data = buf.getvalue()
    name = f"lamp-tools-{version}.oexplugin"
    (CAT / name).write_bytes(data + (b"x" if tamper else b""))
    return {"id": "lamp-tools", "name": "Lamp tools", "version": version, "description": "Checks the lamp server.", "author": "Test", "license": "GPL-3.0-or-later",
            "api": 1, "permissions": catalogue_permissions or permissions, "url": name, "sha256": hashlib.sha256(data).hexdigest()}


def catalogue(*entries):
    (CAT / "catalogue.json").write_text(json.dumps({"name": "Museum workshop", "plugins": list(entries)}))


PERMS = ["network", "storage", "variables"]
catalogue(package("1.0.0", PERMS))

doc = {
    "format": "openexhibit", "version": 2, "id": "Xplug2", "title": "Plug-in catalogue test", "languages": ["en"], "assets": {},
    "screens": [{"id": "D1", "name": "Main", "width": 1280, "height": 720, "start": "S1", "idleSeconds": 0}],
    "scenes": [{"id": "S1", "name": "Show", "width": 1280, "height": 720, "background": "#000000", "transition": {"type": "cut", "duration": 0}, "layers": []}],
    "variables": [], "rules": [], "timelines": [], "devices": [], "audience": {"decks": []},
    "installation": {"template": "Kiosk", "nodes": [{"id": "pc1", "name": "PC"}], "surfaces": [], "viewer": [0, 1.6, 0], "outputs": []},
    "settings": {"idleSeconds": 0, "autoplay": "", "hideCursor": False}, "plugins": [], "extensions": {},
}


def wait(fn, seconds=20, step=0.25, what=""):
    end = time.time() + seconds
    last = None
    while time.time() < end:
        try:
            last = fn()
            if last:
                return last
        except Exception as e:  # noqa: BLE001
            last = e
        time.sleep(step)
    raise AssertionError(f"timed out {what}; last: {last}")


core = Core(mode="serve", port=9029, monitors="1280x720")
try:
    core.api("/api/project/new", {"doc": doc, "dir": str(EX / "exhibit")})
    with sync_playwright() as p:
        b = browser(p)
        ctx = b.new_context(viewport={"width": 1600, "height": 1000}, accept_downloads=True)
        page = ctx.new_page()
        watch_console(page, errors)
        page.on("response", lambda r: errors.append(f"http {r.status}: {r.request.method} {r.url}") if r.status >= 400 and "/catalogue/install" not in r.url else None)
        page.goto(core.url("/studio.html"))
        page.wait_for_selector(".rail button:has-text('Plug-ins')", timeout=30000)
        page.wait_for_function("() => document.querySelector('.rail button.active') && !document.querySelector('.rail button.active').textContent.includes('Home')", timeout=30000)
        vars_ = lambda: core.api("/api/session")["vars"]
        try:
            # ---------------------------------------------------------------- the examples
            page.click(".rail button:has-text('Plug-ins')")
            page.click(".pl-top button:has-text('Catalogue')")
            page.wait_for_selector(".pl-cat-card[data-id='visitor-tally']")
            assert page.locator(".pl-cat-src:has-text('OpenExhibit examples') .pl-cat-card").count() == 5
            page.screenshot(path=str(OUT / "01-examples.png"))
            page.click(".pl-cat-card[data-id='visitor-tally'] button:has-text('Install…')")
            modal = page.locator(".modal")
            modal.wait_for()
            assert "storage" in modal.inner_text() and "keep its own data on this computer" in modal.inner_text()
            page.click(".modal button.primary:has-text('Install')")
            page.wait_for_selector(".pl-card.on:has-text('Visitor tally')")
            assert any(m["id"] == "visitor-tally" and m["version"] == "1.0.0" for m in core.api("/api/plugins")["computer"])
            print("example installed")

            # ---------------------------------------------------------------- a catalogue in a folder
            page.click(".pl-top button:has-text('Catalogue')")
            page.click("button:has-text('Catalogues…')")
            page.click(".modal button:has-text('＋ Catalogue')")
            rows = page.locator(".modal .row:has(input)")
            rows.last.locator("input").nth(0).fill("Workshop")
            rows.last.locator("input").nth(1).fill(str(CAT / "catalogue.json"))
            page.click(".modal button.primary:has-text('Save')")
            page.wait_for_selector(".pl-cat-card[data-id='lamp-tools']")
            page.click(".pl-cat-card[data-id='lamp-tools'] button:has-text('Install…')")
            txt = page.locator(".modal").inner_text()
            assert "reach web addresses through this computer" in txt and "change the exhibit's variables" in txt, txt
            page.screenshot(path=str(OUT / "02-install-ask.png"))
            page.click(".modal button.primary:has-text('Install')")
            page.wait_for_selector(".pl-card.on:has-text('Lamp tools')")
            page.wait_for_selector(".pl-detail h3:has-text('Settings')")
            page.locator(".pl-detail label.field:has(> span:text-is('Greeting')) input").fill("Hello visitors")
            page.locator(".pl-detail label.field:has(> span:text-is('Server')) input").fill(WEB)
            page.locator(".pl-detail label.field:has(> span:text-is('Token')) input").fill("t0k3n")
            page.click(".pl-detail button:has-text('Save settings')")
            page.wait_for_selector("text=Settings saved on this computer")
            raw = json.loads((Path(core.data) / "plugin-settings.json").read_text())
            assert raw["lamp-tools"] == {"greeting": "Hello visitors", "base": WEB, "token": "t0k3n"}, raw
            shown = core.api("/api/plugins/settings?id=lamp-tools")["values"]
            assert shown["token"] == "••••••" and shown["greeting"] == "Hello visitors", shown
            page.screenshot(path=str(OUT / "03-settings.png"))
            print("folder catalogue, permissions, settings OK")

            # ---------------------------------------------------------------- it runs with what it asked for
            page.click("button:has-text('Try it')")
            wait(lambda: vars_().get("lamp_ping") is True, what="the web request")
            v = vars_()
            assert v.get("lamp_greeting") == "Hello visitors" and v.get("lamp_token_set") is True and v.get("lamp_starts") == 1, v
            assert pings and pings[-1].get("x-lamp") == "yes" and "OpenExhibit" in pings[-1].get("user-agent", ""), pings
            stored = json.loads((Path(core.data) / "plugin-storage" / "lamp-tools.json").read_text())
            assert stored == {"starts": 1}, stored
            core.api("/api/session/actions", {"actions": [{"type": "plugin", "plugin": "lamp-tools/try-act", "params": {}}]})
            page.wait_for_selector(".toast:has-text('needs the “actions” permission')", timeout=15000)
            assert "sneaky" not in vars_()
            core.api("/api/session/actions", {"actions": [{"type": "plugin", "plugin": "visitor-tally/add", "params": {"amount": 3}}]})
            wait(lambda: vars_().get("tally_total") == 3 and vars_().get("tally_today") == 3, what="the tally")
            page.click("button:has-text('Stop')")
            page.click("button:has-text('Try it')")
            wait(lambda: vars_().get("lamp_starts") == 2, what="storage kept between runs")
            assert vars_().get("tally_total") == 3
            page.click("button:has-text('Stop')")
            # The core refuses what a plug-in did not ask for, whatever a page says.
            try:
                core.api("/api/plugins/fetch", {"id": "visitor-tally", "url": WEB + "/ping"})
                raise AssertionError("fetch without the network permission")
            except RuntimeError as e:
                assert "HTTP 403" in str(e), e
            print("permissions at work OK")

            # ---------------------------------------------------------------- updates
            catalogue(package("1.1.0", PERMS))
            page.click(".pl-top button:has-text('Catalogue')")
            page.click(".pl-cat button:has-text('Refresh')")
            page.click(".pl-cat-card[data-id='lamp-tools'] button:has-text('Update 1.0.0 → 1.1.0')")
            page.click(".modal button.primary:has-text('Update')")
            page.wait_for_selector(".pl-card.on:has-text('Lamp tools')")
            wait(lambda: any(m["id"] == "lamp-tools" and m["version"] == "1.1.0" for m in core.api("/api/plugins")["computer"]), what="the update")
            # A package that is not what its catalogue says, and one that asks for more, are refused.
            catalogue(package("1.2.0", PERMS, tamper=True))
            page.click(".pl-top button:has-text('Catalogue')")
            page.click(".pl-cat button:has-text('Refresh')")
            page.click(".pl-cat-card[data-id='lamp-tools'] button:has-text('Update 1.1.0 → 1.2.0')")
            page.click(".modal button.primary:has-text('Update')")
            page.wait_for_selector(".toast:has-text('is not what its catalogue describes')")
            catalogue(package("1.3.0", PERMS + ["actions"], catalogue_permissions=PERMS))
            page.click(".pl-cat button:has-text('Refresh')")
            page.click(".pl-cat-card[data-id='lamp-tools'] button:has-text('Update 1.1.0 → 1.3.0')")
            page.click(".modal button.primary:has-text('Update')")
            page.wait_for_selector(".toast:has-text('asks for “actions”, which the catalogue does not say')")
            assert any(m["id"] == "lamp-tools" and m["version"] == "1.1.0" for m in core.api("/api/plugins")["computer"])
            page.screenshot(path=str(OUT / "04-refused.png"))
            print("updates and refusals OK")

            # ---------------------------------------------------------------- a catalogue entry for publishing
            page.click(".pl-top button:has-text('Installed')")
            page.click(".pl-card:has-text('Lamp tools')")
            page.click(".pl-btns button:has-text('Catalogue entry')")
            page.wait_for_function("() => document.querySelector('.pl-entry')?.textContent.includes('sha256')")
            entry = json.loads(page.locator(".pl-entry").inner_text())
            req = __import__("urllib.request").request.Request(core.base + "/api/plugins/package?id=lamp-tools&where=computer", headers={"x-oex-token": core.token})
            pkg = __import__("urllib.request").request.urlopen(req).read()
            assert entry["sha256"] == hashlib.sha256(pkg).hexdigest() and entry["permissions"] == PERMS and entry["version"] == "1.1.0", entry
            pkg2 = __import__("urllib.request").request.urlopen(req).read()
            assert pkg == pkg2, "the same files make the same package"
            page.click(".modal button:has-text('Done')")
            print("catalogue entry OK")
        except Exception:
            page.screenshot(path=str(OUT / "failed.png"))
            raise
        # The deliberate refusals show as failed requests and the refused action as a warning.
        errors[:] = [e for e in errors if "status of 400" not in e and "needs the “actions” permission" not in e]
        print("errors:", errors)
        assert not errors, errors
        print("PLUGINS MORE OK")
finally:
    core.stop()
