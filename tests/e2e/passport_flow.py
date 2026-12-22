"""Visitor passports on the 28-science-passport example (three kiosks: Space, Energy, Life + a leaderboard):

* Studio's Passport workspace lists the stations and badges, issues cards and saves them to print (QR codes);
* at the Space kiosk an NFC/QR reader (typing the code and Enter) stamps a card: the station welcomes it, the
  passport variables follow, a rule runs; the quiz button there adds points and a value, and a badge comes;
* at the Energy kiosk the camera reads another card's QR code and stamps it;
* a phone makes its own passport and collects the Life stamp by opening the station's (signed) QR address; a made-up
  key is refused;
* with all three stamps the Explorer badge comes; the take-home page shows the visit; the leaderboard ranks it;
  the CSV export has a column per station.

python3 tests/e2e/passport_flow.py [outdir]
"""
import sys, time, json, tempfile, io, subprocess, urllib.request
from pathlib import Path
import numpy as np
from playwright.sync_api import sync_playwright
sys.path.insert(0, str(Path(__file__).parent))
from harness import Core, browser, watch_console
from PIL import Image, ImageFilter

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/oex-passport")
OUT.mkdir(parents=True, exist_ok=True)
EX = Path(__file__).resolve().parents[2] / "public/examples/28-science-passport"
doc = json.loads((EX / "exhibit.json").read_text())


def wait(fn, seconds=15, step=0.25, page=None):
    end = time.time() + seconds
    last = None
    while time.time() < end:
        try:
            for p in (page if isinstance(page, list) else [page] if page else []):
                p.evaluate("1")
            last = fn()
            if last:
                return last
        except Exception as e:  # noqa: BLE001
            last = e
        time.sleep(step)
    raise AssertionError(f"timed out; last: {last}")


def card_video(qr_png, path, seconds=8, fps=10, w=640, h=480):
    """A card with a QR code held in front of the camera (moving a little)."""
    rnd = np.random.default_rng(2)
    table = Image.fromarray((rnd.random((h // 8, w // 8, 3)) * 50 + 70).astype("uint8")).resize((w, h), Image.BICUBIC).filter(ImageFilter.GaussianBlur(3))
    qr = Image.open(qr_png).convert("RGB")
    card = Image.new("RGB", (260, 300), (255, 255, 255))
    card.paste(qr.resize((220, 220), Image.NEAREST), (20, 20))
    proc = subprocess.Popen(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{w}x{h}", "-r", str(fps), "-i", "-",
                             "-pix_fmt", "yuv420p", "-f", "yuv4mpegpipe", str(path)], stdin=subprocess.PIPE)
    for i in range(seconds * fps):
        t = i / fps
        frame = table.copy()
        frame.paste(card.rotate(4 * np.sin(t), expand=True, fillcolor=(80, 80, 80)), (int(190 + 12 * np.sin(t * 1.3)), int(80 + 8 * np.cos(t))))
        proc.stdin.write(np.asarray(frame).tobytes())
    proc.stdin.close()
    proc.wait()


def var(name):
    return core.api("/api/session")["vars"].get(name)


errors = []
core = Core(exhibit=EX, mode="serve", port=8968, monitors="1280x720,1280x720,1280x720")
try:
    core.api("/api/project/save", {"doc": doc, "dir": str(Path(tempfile.mkdtemp(prefix="oex-pass-rw-")) / "exhibit")})
    issued = core.api("/api/passport/admin", {"op": "issue", "count": 2})["issued"]
    code1, code2 = issued[0]["code"], issued[1]["code"]
    print("issued:", issued)
    with sync_playwright() as p:
        # The second card's QR code, drawn by the core, filmed by a (fake) camera.
        b0 = browser(p)
        pg = b0.new_page(viewport={"width": 400, "height": 400})
        pg.goto(f"{core.base}/api/qr?text={urllib.request.quote(core.base + '/p/' + code2)}")
        pg.locator("svg").screenshot(path=str(OUT / "card2-qr.png"))
        b0.close()
        cam = OUT / "card.y4m"
        card_video(OUT / "card2-qr.png", cam)

        b = browser(p, args=[f"--use-file-for-fake-video-capture={cam}", "--use-fake-device-for-media-stream"])
        ctx = b.new_context(viewport={"width": 1600, "height": 950}, accept_downloads=True, permissions=["camera"])
        page = ctx.new_page()
        watch_console(page, errors)
        downloads = []
        page.on("download", lambda d: downloads.append(d))
        page.goto(core.url("/studio.html"))
        page.click(".rail button:has-text('Passport'):not([disabled])", timeout=30000)
        page.wait_for_selector(".pp-top", timeout=20000)
        assert page.locator(".pp-list .pp-row").count() == 3
        page.click(".pp-top button:has-text('Badges')")
        assert page.locator(".pp-badge").count() == 2
        page.click(".pp-top button:has-text('Visitors')")
        wait(lambda: page.locator(".pp-table tbody tr").count() == 2, 15, page=page)
        # Issue three more and save them to print.
        page.click("button:has-text('Issue cards…')")
        page.locator(".modal input").first.fill("3")
        page.locator(".modal button:has-text('OK')").click()
        page.click(".modal button:has-text('Save the cards to print')")
        wait(lambda: len(downloads) >= 1, 20, page=page)
        html = Path(downloads[0].path()).read_text()
        print("cards page:", html.count("<svg"), "QR codes;", html.count('class="card"'), "cards")
        assert html.count("<svg") == 3 and html.count('class="card"') == 3
        page.keyboard.press("Escape")
        page.screenshot(path=str(OUT / "01-visitors.png"))

        # Kiosk 1 (Space): a reader types the card's code and Enter.
        k1 = ctx.new_page()
        watch_console(k1, errors)
        k1.set_viewport_size({"width": 1280, "height": 720})
        k1.goto(core.url("/runner.html?w=out-0"))
        time.sleep(3)
        k1.evaluate("1")
        k1.keyboard.type(code1, delay=15)
        k1.keyboard.press("Enter")
        try:
            wait(lambda: var("passport.code") == code1 and var("passport.station") == "PS-space", 15, page=k1)
        except AssertionError:
            print("vars:", {k: v for k, v in core.api("/api/session")["vars"].items() if k.startswith("passport")})
            print(k1.evaluate("""() => { const e = window.__engine; const out = [];
              for (const [sid, s] of e.screens) for (const [id, v] of s.scene?.views ?? []) out.push([sid, v.layer.type, v.layer.props.station, v.typed, v.object.visible]);
              return out; }"""))
            k1.screenshot(path=str(OUT / "02-fail.png"))
            raise
        print("space stamp:", {k: var(f"passport.{k}") for k in ("nick", "stamps", "points", "first")})
        time.sleep(0.8)
        k1.screenshot(path=str(OUT / "02-space-stamp.png"))
        # The quiz: Yes (right) adds a value and points; the Curious mind badge comes.
        k1.mouse.click(1280 / 2 - 340 / 1920 * 1280 + 150 / 1920 * 1280, 720 - (170 - 55) / 1080 * 720)
        view = wait(lambda: (v := core.api(f"/api/passport/view/{code1}")) and v["points"] == 15 and v, 10, page=k1)
        print("after the quiz:", view["points"], "points;", [(f["name"], f["value"]) for f in view["fields"]], "badges", [b["name"] for b in view["badges"] if b["earned"]])
        assert any(b["id"] == "PB-curious" and b["earned"] for b in view["badges"])
        assert var("answer").startswith("Right!")

        # Kiosk 2 (Energy): its camera reads card 2.
        k2 = ctx.new_page()
        watch_console(k2, errors)
        k2.set_viewport_size({"width": 1280, "height": 720})
        k2.goto(core.url("/runner.html?w=out-1"))
        wait(lambda: var("passport.code") == code2 and var("passport.station") == "PS-energy", 40, step=0.5, page=k2)
        print("energy stamp by camera:", var("passport.nick"))
        k2.screenshot(path=str(OUT / "03-energy-camera.png"))

        # A phone: its own passport, and the Life stamp from the station's QR address.
        phone = b.new_context(viewport={"width": 390, "height": 800}, is_mobile=True)
        ph = phone.new_page()
        watch_console(ph, errors)
        ph.goto(f"{core.base}/passport")
        ph.click("#get")
        ph.wait_for_selector(".nick", timeout=15000)
        mine = ph.evaluate("() => localStorage.getItem('oex-passport')")
        print("phone passport:", mine, ph.locator(".nick").inner_text())
        keys = core.api("/api/passport/admin")["stationKeys"]
        bad = ph.request.post(f"{core.base}/api/passport/station", data={"code": mine, "station": "PS-life", "key": "000000000000"})
        assert bad.status == 403, bad.status
        ph.goto(f"{core.base}/passport?s=PS-life&k={keys['PS-life']}")
        ph.wait_for_selector(".stamp.on", timeout=15000)
        stamped = [s.inner_text().split("\n")[1] for s in ph.locator(".stamp.on").all()]
        print("phone stamps:", stamped)
        assert stamped == ["Life"]
        ph.screenshot(path=str(OUT / "04-phone.png"))

        # Card 1 at the other two stations: the Explorer badge.
        for st in ("PS-energy", "PS-life"):
            core.api("/api/passport/admin", {"op": "checkin", "code": code1, "station": st})
        view = wait(lambda: (v := core.api(f"/api/passport/view/{code1}")) and v["points"] == 35 and v, 10)
        print("card 1:", view["points"], "points; badges", [b["name"] for b in view["badges"] if b["earned"]])
        assert all(b["earned"] for b in view["badges"])
        # Take-home page from the card's QR address.
        th = phone.new_page()
        watch_console(th, errors)
        th.goto(f"{core.base}/p/{code1.lower()}")
        th.wait_for_selector(".stamp", timeout=15000)
        print("take-home:", th.locator(".nick").inner_text(), "·", th.locator(".who .muted").last.inner_text(), "· badges", th.locator(".badge.on").count())
        assert th.locator(".stamp.on").count() == 3 and th.locator(".badge.on").count() == 2
        assert "Quiz answers right" in th.locator(".fields").inner_text()
        th.screenshot(path=str(OUT / "05-take-home.png"), full_page=True)

        # The leaderboard (kiosk 3) and the CSV.
        leaders = core.api("/api/passport/leaders")["leaders"]
        print("leaders:", [(x["nick"], x["points"]) for x in leaders])
        assert leaders[0]["nick"] == view["nick"] and "code" not in leaders[0]
        k3 = ctx.new_page()
        watch_console(k3, errors)
        k3.set_viewport_size({"width": 1280, "height": 720})
        k3.goto(core.url("/runner.html?w=out-2"))
        time.sleep(4)
        k3.evaluate("1")
        k3.screenshot(path=str(OUT / "06-leaders.png"))
        board = k3.evaluate("""() => { const e = window.__engine;
          for (const s of e.screens.values()) for (const v of s.scene?.views?.values() ?? []) if (v.layer.props.mode === 'leaders') return v.leaders.map((x) => x.nick);
          return null; }""")
        print("leaderboard layer:", board)
        assert board and board[0] == view["nick"]
        req = urllib.request.Request(core.base + "/api/passport/admin.csv", headers={"x-oex-token": core.token})
        csv = urllib.request.urlopen(req).read().decode()
        print("csv:", csv.splitlines()[0])
        assert '"Space","Energy","Life","quiz"' in csv.splitlines()[0] and code1 in csv
        b.close()
finally:
    core.stop()

errors = [e for e in errors if "favicon" not in e and "willReadFrequently" not in e]
print("errors:", errors)
assert not errors, errors
print("passport flow OK")
