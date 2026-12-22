"""Data, more: OAuth 2 accounts (client credentials; sign-in in the browser with PKCE, the provider
coming back to this computer, then refresh), a GraphQL API, SPARQL results, a WebSocket feed (with a
subscription message, and messages sent by a rule), databases (a SQLite file in Connections, a
query source and a rule writing rows; PostgreSQL too when OEX_TEST_PG names a server), all through
Studio's Data workspace and then a running exhibit.

python3 tests/e2e/data_more.py [outdir]
Needs the websockets Python package. OEX_TEST_PG=host:port:database:user:password adds PostgreSQL.
"""
import asyncio, base64, hashlib, json, os, sqlite3, stat, sys, tempfile, threading, time, urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlencode, urlparse
from playwright.sync_api import sync_playwright
sys.path.insert(0, str(Path(__file__).parent))
from harness import Core, browser, watch_console

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/oex-data-more")
OUT.mkdir(parents=True, exist_ok=True)
errors = []

# ---------------------------------------------------------------- stand-ins for outside systems

oauth = {"challenges": {}, "grants": [], "issued": 0}
SPARQL = {"head": {"vars": ["museum", "museumLabel", "cityLabel"]}, "results": {"bindings": [
    {"museum": {"type": "uri", "value": "http://example.org/m1"}, "museumLabel": {"type": "literal", "value": "Hall of Engines"}, "cityLabel": {"type": "literal", "value": "Riverton"}},
    {"museum": {"type": "uri", "value": "http://example.org/m2"}, "museumLabel": {"type": "literal", "value": "Lantern House"}, "cityLabel": {"type": "literal", "value": "Ashford"}},
]}}


class Web(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def reply(self, code, body, ct="application/json", headers=None):
        b = (json.dumps(body) if not isinstance(body, (str, bytes)) else body)
        b = b.encode() if isinstance(b, str) else b
        self.send_response(code)
        self.send_header("content-type", ct)
        self.send_header("content-length", str(len(b)))
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(b)

    def do_GET(self):
        u = urlparse(self.path)
        q = parse_qs(u.query)
        auth = self.headers.get("authorization", "")
        if u.path == "/authorize":
            assert q["response_type"] == ["code"] and q["code_challenge_method"] == ["S256"], q
            oauth["challenges"]["code-1"] = (q["code_challenge"][0], q["redirect_uri"][0], q["client_id"][0], q.get("scope", [""])[0])
            self.reply(302, "", headers={"location": q["redirect_uri"][0] + "?" + urlencode({"code": "code-1", "state": q["state"][0]})})
        elif u.path == "/api/exhibits":
            if auth.startswith("Bearer cc-"):
                self.reply(200, {"count": 3, "exhibits": ["Wind tunnel", "Wave tank", "Echo dish"]})
            else:
                self.reply(401, {"error": "token needed"})
        elif u.path == "/api/me":
            if auth.startswith("Bearer user-"):
                self.reply(200, {"name": "Curator", "token": auth[7:]})
            else:
                self.reply(401, {"error": "token needed"})
        elif u.path == "/sparql":
            assert "SELECT" in q["query"][0] and q["format"] == ["json"], q
            self.reply(200, SPARQL, "application/sparql-results+json")
        else:
            self.reply(404, {"error": "no"})

    def do_POST(self):
        n = int(self.headers.get("content-length", 0))
        body = self.rfile.read(n).decode()
        if self.path == "/token":
            form = {k: v[0] for k, v in parse_qs(body).items()}
            grant = form.get("grant_type")
            oauth["grants"].append(grant)
            if grant == "client_credentials":
                if self.headers.get("authorization") != "Basic " + base64.b64encode(b"kiosk-app:app-secret").decode():
                    return self.reply(401, {"error": "invalid_client", "error_description": "wrong client secret"})
                oauth["issued"] += 1
                return self.reply(200, {"access_token": f"cc-{oauth['issued']}", "token_type": "bearer", "expires_in": 3600})
            if grant == "authorization_code":
                ch, redirect, client, scope = oauth["challenges"].pop(form["code"])
                want = base64.urlsafe_b64encode(hashlib.sha256(form["code_verifier"].encode()).digest()).rstrip(b"=").decode()
                if ch != want or form["redirect_uri"] != redirect or form["client_id"] != client or scope != "exhibits.read":
                    return self.reply(400, {"error": "invalid_grant"})
                return self.reply(200, {"access_token": "user-1", "refresh_token": "r-1", "token_type": "bearer", "expires_in": 30})
            if grant == "refresh_token":
                k = int(form["refresh_token"].split("-")[1]) + 1
                return self.reply(200, {"access_token": f"user-{k}", "refresh_token": f"r-{k}", "token_type": "bearer", "expires_in": 30})
            return self.reply(400, {"error": "unsupported_grant_type"})
        if self.path == "/graphql":
            assert self.headers.get("content-type") == "application/json"
            d = json.loads(body)
            if "exhibits" in d["query"] and d.get("variables", {}).get("gallery") == "Hall 1":
                return self.reply(200, {"data": {"exhibits": [{"name": "Wind tunnel", "floor": 1}, {"name": "Wave tank", "floor": 2}]}})
            return self.reply(200, {"errors": [{"message": "Cannot query field \"nothing\""}]})
        self.reply(404, {"error": "no"})


web = ThreadingHTTPServer(("127.0.0.1", 0), Web)
threading.Thread(target=web.serve_forever, daemon=True).start()
WEB = f"http://127.0.0.1:{web.server_address[1]}"

ws_got = []
WS = [0]


def ws_thread():
    from websockets.asyncio.server import serve

    from websockets.exceptions import ConnectionClosed

    async def feed(ws):
        try:
            hello = await ws.recv()
            ws_got.append(hello)
            await ws.send(json.dumps({"visitors": 12, "gallery": json.loads(hello).get("subscribe")}))
            async for m in ws:
                ws_got.append(m)
        except ConnectionClosed:
            pass  # Studio moved on to another source

    async def main():
        async with serve(feed, "127.0.0.1", 0) as server:
            WS[0] = list(server.sockets)[0].getsockname()[1]
            await asyncio.Future()

    asyncio.run(main())


threading.Thread(target=ws_thread, daemon=True).start()
while not WS[0]:
    time.sleep(0.05)

DB = Path(tempfile.mkdtemp(prefix="oex-db-")) / "visits.db"
with sqlite3.connect(DB) as c:
    c.execute("CREATE TABLE visits (exhibit TEXT, n INTEGER)")
    c.executemany("INSERT INTO visits VALUES (?, ?)", [("Wind tunnel", 4), ("Wave tank", 2)])


def wait(cond, t=15, what=""):
    end = time.time() + t
    while time.time() < end:
        v = cond()
        if v:
            return v
        time.sleep(0.2)
    raise AssertionError(f"timed out: {what}")


def field(page, label, scope=""):
    return page.locator(f"{scope} label.field:has(> span:text-is('{label}'))".strip())


core = Core(mode="serve", port=9028)
try:
    with sync_playwright() as p:
        b = browser(p)
        ctx = b.new_context(viewport={"width": 1600, "height": 1000})
        page = ctx.new_page()
        watch_console(page, errors)
        page.on("response", lambda r: errors.append(f"http {r.status}: {r.request.method} {r.url}") if r.status >= 400 else None)
        page.goto(core.url("/studio.html"))
        page.wait_for_selector("text=OpenExhibit Studio")
        page.click("text=＋ New exhibit")
        page.fill(".modal input[type=text]", "Data more")
        page.click(".modal button.card:has-text('Custom')")
        page.click(".modal button.primary:has-text('Create')")
        page.wait_for_selector(".rail button.active")
        page.click(".rail button:has-text('Data')")
        side = ".data-side.right"

        # ---------------------------------------------------------------- OAuth 2: client credentials
        page.click(f"{side} h3:has-text('OAuth 2 accounts')")
        page.click(f"{side} button:has-text('＋ Account')")
        acc = page.locator(f"{side} .data-conn").last
        name = acc.locator("input.mono").first
        name.fill("museum-api")
        name.press("Enter")
        acc = page.locator(f"{side} .data-conn").last
        field(page, "Token address", f"{side} .data-conn").last.locator("input").fill(WEB + "/token")
        field(page, "Client ID", f"{side} .data-conn").last.locator("input").fill("kiosk-app")
        sec = field(page, "Client secret", f"{side} .data-conn").last.locator("input")
        sec.fill("app-secret")
        sec.press("Tab")
        page.click(f"{side} button.primary:has-text('Save')")
        page.wait_for_selector("text=Connections saved on this computer.")
        page.click(f"{side} .data-conn[data-name='museum-api'] button:has-text('Get a token')")
        page.wait_for_selector(f"{side} .data-conn[data-name='museum-api'] span:text-matches('^Signed in')")
        assert oauth["grants"] == ["client_credentials"], oauth

        # ---------------------------------------------------------------- OAuth 2: sign-in in the browser
        page.click(f"{side} button:has-text('＋ Account')")
        acc = page.locator(f"{side} .data-conn").last
        name = acc.locator("input.mono").first
        name.fill("curator")
        name.press("Enter")
        acc = page.locator(f"{side} .data-conn[data-name='curator']")
        acc.locator("label.field:has(> span:text-is('Kind')) select").select_option("code")
        acc.locator("label.field:has(> span:text-is('Sign-in address')) input").fill(WEB + "/authorize")
        acc.locator("label.field:has(> span:text-is('Token address')) input").fill(WEB + "/token")
        acc.locator("label.field:has(> span:text-is('Client ID')) input").fill("curator-app")
        sc = acc.locator("label.field:has(> span:text-is('Scope')) input")
        sc.fill("exhibits.read")
        sc.press("Enter")
        redirect = acc.locator(".data-code").inner_text()
        assert redirect.endswith("/oauth/callback") and "127.0.0.1" in redirect, redirect
        page.screenshot(path=str(OUT / "01-accounts.png"))
        with ctx.expect_page() as pop:
            acc.locator("button:has-text('Sign in…')").click()
        popup = pop.value
        popup.wait_for_selector("h2:text-is('Signed in')")
        assert "curator is ready" in popup.inner_text("body")
        popup.screenshot(path=str(OUT / "02-signed-in.png"))
        popup.close()
        page.wait_for_selector(f"{side} .data-conn[data-name='curator'] :text('refreshes itself')")
        assert oauth["grants"] == ["client_credentials", "authorization_code"], oauth
        print("oauth sign-in OK")

        # ---------------------------------------------------------------- a web address with a token
        page.click(".data-side button:has-text('＋ Source')")
        url = field(page, "Web address").locator("input[type=text]")
        url.fill(WEB + "/api/exhibits")
        url.press("Enter")
        page.click(".data-editor h3:has-text('Headers')")
        page.click("button:has-text('＋ OAuth 2 token')")
        hv = page.locator(".data-editor input[placeholder='Value or {secret:name}']").last
        hv.fill("Bearer {oauth:museum-api}")
        hv.press("Enter")
        page.click("button:has-text('Read now')")
        page.wait_for_selector(".data-tree .k:text-is('count')")
        page.click(".data-tree .leaf.pick:has(.k:text-is('count'))")
        page.wait_for_function("document.querySelectorAll('.data-maps tbody tr').length === 1")

        # ---------------------------------------------------------------- GraphQL
        page.click(".data-preset:has-text('GraphQL API')")
        gq = field(page, "GraphQL address").locator("input")
        gq.fill(WEB + "/graphql")
        gq.press("Enter")
        q = field(page, "Query").locator("textarea")
        q.fill("query($gallery: String) { exhibits(gallery: $gallery) { name floor } }")
        q.press("Tab")
        v = field(page, "Variables (JSON)").locator("textarea")
        v.fill('{"gallery": "Hall 1"}')
        v.press("Tab")
        page.click("button:has-text('Read now')")
        page.wait_for_selector(".data-tree .str:has-text('Wave tank')")
        page.screenshot(path=str(OUT / "03-graphql.png"))

        # ---------------------------------------------------------------- SPARQL results (a stand-in endpoint)
        page.click(".data-side button:has-text('＋ Source')")
        field(page, "Format").locator("select").select_option("sparql")
        url = field(page, "Web address").locator("input[type=text]")
        url.fill(WEB + "/sparql?format=json&query=" + urllib.parse.quote("SELECT ?museum ?museumLabel ?cityLabel WHERE { ?museum ?p ?o }"))
        url.press("Enter")
        page.click("button:has-text('Read now')")
        page.click(".data-tree .branch > .head:has-text('rows') button:has-text('use as list')")
        page.wait_for_selector(".data-list:has-text('2 items now')")
        page.wait_for_selector(".data-list .chip.on:text-is('museumLabel')")

        # ---------------------------------------------------------------- a WebSocket feed
        page.click(".data-preset:has-text('Live feed')")
        wsu = field(page, "WebSocket address").locator("input")
        wsu.fill(f"ws://127.0.0.1:{WS[0]}/feed")
        wsu.press("Enter")
        hello = field(page, "Send when connected").locator("textarea")
        hello.fill('{"subscribe": "hall1"}')
        hello.press("Tab")
        page.wait_for_selector(".data-tree .k:text-is('visitors')", timeout=20000)
        assert json.loads(ws_got[0]) == {"subscribe": "hall1"}, ws_got
        page.screenshot(path=str(OUT / "04-websocket.png"))
        print("graphql, sparql, websocket OK")

        # ---------------------------------------------------------------- databases
        page.click(f"{side} h3:has-text('Databases')")
        page.click(f"{side} button:has-text('＋ Database')")
        db = page.locator(f"{side} .data-conn[data-name='museum-db']")
        db.locator("select").first.select_option("sqlite")
        fp = db.locator("label.field:has(> span:text-is('File on this computer')) input")
        fp.fill(str(DB))
        fp.press("Enter")
        pg = os.environ.get("OEX_TEST_PG")
        if pg:
            host, port, dbname, user, pw = pg.split(":", 4)
            page.click(f"{side} button:has-text('＋ Database')")
            d2 = page.locator(f"{side} .data-conn[data-name='museum-db-2']")
            n2 = d2.locator("input.mono").first
            n2.fill("gallery-pg")
            n2.press("Enter")
            d2 = page.locator(f"{side} .data-conn[data-name='gallery-pg']")
            d2.locator("label.field:has(> span:text-is('Server')) input").fill(host)
            pi = d2.locator("label.field:has(> span:text-is('Port')) input")
            pi.fill(port)
            pi.press("Enter")
            d2.locator("label.field:has(> span:text-is('Database')) input").fill(dbname)
            d2.locator("label.field:has(> span:text-is('User')) input").fill(user)
            pwi = d2.locator("input[type=password]")
            pwi.fill(pw)
            pwi.press("Tab")
        page.click(f"{side} button.primary:has-text('Save')")
        page.wait_for_selector("text=Connections saved on this computer.")
        page.click(f"{side} .data-conn[data-name='museum-db'] button:has-text('Test')")
        page.wait_for_selector("text=museum-db: connected.")
        if pg:
            page.click(f"{side} .data-conn[data-name='gallery-pg'] button:has-text('Test')")
            page.wait_for_selector("text=gallery-pg: connected.")
            print("postgres connection OK")
        page.click(".data-preset:has-text('Database')")
        field(page, "Database").locator("select").first.select_option("museum-db")
        page.click("button:has-text('Read now')")
        try:
            page.wait_for_selector(".data-maps tbody td.mono:text-is('2')", timeout=10000)
        except Exception:
            page.screenshot(path=str(OUT / "failed-db.png"))
            raise
        page.screenshot(path=str(OUT / "05-database.png"))
        print("database source OK")
        page.close()
        b.close()

    # ---------------------------------------------------------------- the running exhibit
    c = core.api("/api/data/connections")
    assert c["oauth"]["museum-api"]["clientSecret"] == "••••••" and "token" not in c["oauth"]["curator"], c["oauth"]
    raw = json.loads((Path(core.data) / "connections.json").read_text())
    assert raw["oauth"]["museum-api"]["clientSecret"] == "app-secret" and raw["oauth"]["curator"]["token"]["refresh"] == "r-1", raw["oauth"]
    assert stat.S_IMODE((Path(core.data) / "connections.json").stat().st_mode) == 0o600
    # Studio sending the masked accounts back keeps the secret and the tokens.
    core.api("/api/data/connections", c)
    raw = json.loads((Path(core.data) / "connections.json").read_text())
    assert raw["oauth"]["museum-api"]["clientSecret"] == "app-secret" and raw["oauth"]["curator"]["token"]["refresh"] == "r-1", raw["oauth"]

    doc = core.api("/api/project")["doc"]
    doc["data"] = {"sources": [
        {"id": "Dq", "name": "Visits", "kind": "sql", "db": "museum-db", "sql": "SELECT COUNT(*) AS visitors, SUM(n) AS total FROM visits", "params": [], "format": "json", "interval": 1, "maps": [{"var": "visitors", "path": "rows[0].visitors"}, {"var": "total", "path": "rows[0].total"}]},
        {"id": "Dw", "name": "Feed", "kind": "ws", "url": f"ws://127.0.0.1:{WS[0]}/feed", "hello": '{"subscribe": "{gallery}"}', "format": "json", "interval": 0, "maps": [{"var": "live", "path": "visitors"}]},
        {"id": "Dg", "name": "Exhibits", "kind": "graphql", "url": WEB + "/graphql", "query": "query($gallery: String) { exhibits(gallery: $gallery) { name } }", "variables": '{"gallery": "Hall 1"}', "format": "json", "interval": 60, "maps": [{"var": "first", "path": "exhibits[0].name"}]},
        {"id": "Dm", "name": "Me", "kind": "http", "url": WEB + "/api/me", "headers": [["Authorization", "Bearer {oauth:curator}"]], "format": "json", "interval": 2, "maps": [{"var": "who", "path": "name"}, {"var": "tok", "path": "token"}]},
    ]}
    doc["variables"] = [{"name": n, "value": v} for n, v in [("visitors", 0), ("total", 0), ("live", 0), ("first", ""), ("who", ""), ("tok", ""), ("gallery", "hall1"), ("count", 5)]]
    doc["rules"] = [{"id": "r1", "name": "log a press", "enabled": True, "when": {"type": "press", "layer": "B1"}, "if": [], "do": [
        {"type": "sql", "db": "museum-db", "sql": "INSERT INTO visits (exhibit, n) VALUES (?, ?)", "params": ["{exhibit}", "{count}"]},
        {"type": "ws", "source": "Dw", "message": '{"pressed": "{event}", "visitors": {visitors}}'},
    ]}]
    core.api("/api/session/load", {"doc": doc, "keep": False})
    vars_ = lambda: core.api("/api/session")["vars"]
    wait(lambda: vars_().get("visitors") == 2 and vars_().get("total") == 6, what="the database source")
    wait(lambda: vars_().get("live") == 12, what="the WebSocket feed")
    wait(lambda: vars_().get("first") == "Wind tunnel", what="the GraphQL source")
    wait(lambda: vars_().get("who") == "Curator", what="the signed-in API")
    # The 30-second token is refreshed (with the refresh token) before use, and each use moves on.
    wait(lambda: vars_().get("tok", "").startswith("user-") and vars_()["tok"] != "user-1", what="a refreshed token")
    assert "refresh_token" in oauth["grants"], oauth["grants"]
    core.api("/api/session/event", {"kind": "press", "source": "B1"})
    wait(lambda: vars_().get("visitors") == 3, what="the row the rule wrote")
    with sqlite3.connect(DB) as cx:
        last = cx.execute("SELECT exhibit, n, typeof(n) FROM visits ORDER BY rowid DESC LIMIT 1").fetchone()
    assert last == ("Data more", 5, "integer"), last
    got = wait(lambda: [m for m in ws_got if "pressed" in m], what="the WebSocket message")
    assert json.loads(got[0]) == {"pressed": "press B1", "visitors": 2}, got
    print("errors:", errors)
    assert not errors, errors
    print("DATA MORE OK")
finally:
    core.stop()
