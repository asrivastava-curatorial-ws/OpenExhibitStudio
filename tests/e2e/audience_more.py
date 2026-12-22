"""Live audience, part two:

* a join form (a required school, an age group from a list) and a refused rude name;
* partial credit on a multiple-choice question, a streak bonus, a masked word in the word cloud;
* a quote, a big number and a pie chart on the board;
* the session report (people with their join answers, every slide);
* in Studio: a deck from a template, the PowerPoint file (read back with python-pptx when installed), and questions
  written by a local language model (a stand-in Ollama on this computer).

python3 tests/e2e/audience_more.py [outdir]
"""
import sys, time, json, threading, tempfile, zipfile, subprocess
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from playwright.sync_api import sync_playwright
sys.path.insert(0, str(Path(__file__).parent))
from harness import Core, browser, watch_console

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/oex-aud-more")
OUT.mkdir(parents=True, exist_ok=True)
EX = Path(tempfile.mkdtemp(prefix="oex-aud-more-"))


class FakeOllama(BaseHTTPRequestHandler):
    """Stands in for Ollama: one model, and three questions for any topic."""
    asked = []

    def log_message(self, *a):
        pass

    def reply(self, obj):
        body = json.dumps(obj).encode()
        self.send_response(200)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == "/api/tags":
            return self.reply({"models": [{"name": "tiny-model:latest"}]})
        self.send_response(404)
        self.end_headers()

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["content-length"])))
        FakeOllama.asked.append(body)
        qs = {"questions": [
            {"type": "choice", "question": "What falls as rain?", "options": ["Water", "Sand", "Light"], "answer": 0, "explanation": "Rain is water."},
            {"type": "truefalse", "question": "Clouds are made of tiny drops of water.", "answer": True},
            {"type": "number", "question": "At what °C does pure water boil at sea level?", "answer": 100},
        ]}
        self.reply({"model": body.get("model"), "response": "Here you go:\n" + json.dumps(qs), "done": True})


ollama = ThreadingHTTPServer(("127.0.0.1", 0), FakeOllama)
threading.Thread(target=ollama.serve_forever, daemon=True).start()

deck = {
    "id": "K1", "title": "Monsoon quiz",
    "settings": {"teams": [], "leaderboard": "end", "speedBonus": False, "anonymous": False, "reactions": True, "qa": True, "selfPaced": False, "theme": "ocean",
                 "partial": True, "streak": True, "profanity": "mask",
                 "joinForm": [{"id": "school", "label": "School", "kind": "text", "required": True}, {"id": "age", "label": "Age group", "kind": "choice", "options": ["Under 12", "12–18", "Adult"]}]},
    "slides": [
        {"id": "q", "type": "content", "title": "Rain is the sky saying hello.", "body": "a visitor", "layout": "quote", "seconds": 0, "points": 0},
        {"id": "n", "type": "content", "title": "80 %", "body": "of the year's rain falls in four months", "layout": "number", "seconds": 0, "points": 0},
        {"id": "m", "type": "multi", "title": "Which bring rain?", "options": [{"text": "Clouds", "correct": True}, {"text": "Deserts"}, {"text": "Monsoon winds", "correct": True}, {"text": "Snow"}], "seconds": 0, "points": 1000},
        {"id": "c1", "type": "choice", "title": "Rain comes from…", "options": [{"text": "Clouds", "correct": True}, {"text": "Rocks"}], "seconds": 0, "points": 1000, "chart": "pie"},
        {"id": "c2", "type": "choice", "title": "Puddles dry up by…", "options": [{"text": "Evaporation", "correct": True}, {"text": "Magic"}], "seconds": 0, "points": 1000},
        {"id": "w", "type": "wordcloud", "title": "One word for rain", "limit": 2, "seconds": 0, "points": 0, "live": True},
    ],
}
doc = {
    "format": "openexhibit", "version": 2, "id": "Xaud2", "title": "Audience test 2", "languages": ["en"], "assets": {},
    "screens": [{"id": "D1", "name": "Main", "width": 1920, "height": 1080, "start": "S1", "idleSeconds": 0}],
    "scenes": [{"id": "S1", "name": "Board", "width": 1920, "height": 1080, "background": "#0d1117", "transition": {"type": "cut", "duration": 0}, "layers": []}],
    "variables": [], "rules": [], "timelines": [], "devices": [], "audience": {"decks": [deck]},
    "installation": {"template": "Kiosk", "nodes": [{"id": "pc1", "name": "PC"}], "surfaces": [], "viewer": [0, 1.6, 0], "outputs": []},
    "settings": {"idleSeconds": 0, "autoplay": "", "hideCursor": False}, "plugins": [], "extensions": {},
}
(EX / "exhibit").mkdir()
(EX / "exhibit" / "exhibit.json").write_text(json.dumps(doc))

errors = []
core = Core(exhibit=EX / "exhibit", mode="serve", port=9025, env={"OEX_OLLAMA_URL": f"http://127.0.0.1:{ollama.server_address[1]}"})


def wait(fn, seconds=10, step=0.2):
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
    raise AssertionError(f"timed out; last: {last}")


try:
    r = core.api("/api/aud/start", {"deck": deck, "address": "127.0.0.1"})
    code = r["code"]
    with sync_playwright() as p:
        b = browser(p)
        host = b.new_page(viewport={"width": 1500, "height": 900})
        watch_console(host, errors)
        host.goto(core.url("/present"))
        host.wait_for_selector("text=Monsoon quiz")
        board = b.new_page(viewport={"width": 1280, "height": 720})
        board.goto(f"{core.base}/board")
        phones = []
        for name, school, age in [("Asha", "Hill Top", "12–18"), ("Ravi", "Lake View", "")]:
            ctx = b.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)
            ph = ctx.new_page()
            watch_console(ph, errors)
            ph.goto(f"{core.base}/j/{code}")
            ph.wait_for_selector("text=School *")
            ph.fill("input[placeholder='Name or nickname']", "Sh1t" if name == "Ravi" else name)
            assert ph.locator("button.big:has-text('Join')").is_disabled(), "joining needs the school"
            ph.locator("label.field:has-text('School') input").fill(school)
            if age:
                ph.locator("label.field:has-text('Age group') select").select_option(age)
            ph.click("button.big:has-text('Join')")
            if name == "Ravi":
                ph.wait_for_selector("text=Please choose another name")
                ph.fill("input[placeholder='Name or nickname']", name)
                ph.click("button.big:has-text('Join')")
            ph.wait_for_selector("text=You're in!")
            phones.append(ph)
        phones[0].screenshot(path=str(OUT / "phone-joined.png"))
        print("join form: required school, a rude name refused")

        # Content: a quote, then a big number, on the board.
        host.keyboard.press("Space")
        time.sleep(0.8)
        board.screenshot(path=str(OUT / "board-quote.png"))
        host.keyboard.press("Space")
        time.sleep(0.8)
        board.screenshot(path=str(OUT / "board-number.png"))

        # Partial credit: Asha picks one right and one wrong (none), Ravi both right and one wrong (half).
        host.keyboard.press("Space")
        for ph in phones: ph.wait_for_selector("text=Which bring rain?")
        def multi(ph, labels):
            for l in labels:
                ph.click(f".opt:has-text('{l}')")
            ph.click("button.big:has-text('Send')")
        multi(phones[0], ["Clouds", "Deserts"])
        multi(phones[1], ["Clouds", "Monsoon winds", "Snow"])
        time.sleep(0.5)
        host.keyboard.press("Space")  # reveal
        phones[1].wait_for_selector("text=Partly right: 50 %")
        phones[1].screenshot(path=str(OUT / "phone-partial.png"))
        hv = core.api("/api/aud/host")
        scores = {x["name"]: x["score"] for x in hv["participants"]}
        assert scores == {"Asha": 0, "Ravi": 500}, scores

        # Two right in a row for Asha: a streak bonus on the second.
        for title in ["Rain comes from…", "Puddles dry up by…"]:
            host.keyboard.press("Space")
            for ph in phones: ph.wait_for_selector(f"text={title}")
            phones[0].click(f"button.choice:has-text('{'Clouds' if 'Rain' in title else 'Evaporation'}')")
            phones[1].click(f"button.choice:has-text('{'Rocks' if 'Rain' in title else 'Magic'}')")
            time.sleep(0.5)
            host.keyboard.press("Space")  # reveal
            phones[0].wait_for_selector("text=Correct")
            if "Rain" in title:
                time.sleep(0.6)
                board.screenshot(path=str(OUT / "board-pie.png"))
        phones[0].wait_for_selector("text=2 in a row")
        phones[0].wait_for_selector("text=streak bonus of 100")
        phones[0].screenshot(path=str(OUT / "phone-streak.png"))
        hv = core.api("/api/aud/host")
        assert {x["name"]: x["score"] for x in hv["participants"]}["Asha"] == 2100, hv["participants"]
        print("scoring: half points for a partly right answer, a 100-point streak bonus")

        # A rude word in the cloud is masked.
        host.keyboard.press("Space")
        for ph in phones: ph.wait_for_selector("text=One word for rain")
        phones[1].fill("input[placeholder='A word or two']", "shit")
        phones[1].click("button.big:has-text('Send')")
        time.sleep(0.5)
        words = core.api("/api/aud/host")["results"]["words"]
        assert words[0][0] == "s***", words

        # The report.
        rep = core.api("/api/aud/report")
        assert [x["fields"].get("school") for x in rep["people"]] == ["Hill Top", "Lake View"], rep["people"]
        with host.expect_popup() as pop:
            host.click("button:has-text('Report…')")
        page = pop.value
        page.wait_for_load_state()
        text = page.inner_text("body")
        assert "School" in text and "Hill Top" in text and "Which bring rain?" in text and "Age group" in text, text[:600]
        page.screenshot(path=str(OUT / "report.png"), full_page=True)
        print("report: people with their join answers, every slide")
        core.api("/api/aud/cmd", {"cmd": "stop"}) if False else None

        # ---------------------------------------------------------------- Studio: template, PowerPoint, local AI
        st = b.new_context(viewport={"width": 1500, "height": 950}, accept_downloads=True).new_page()
        watch_console(st, errors)
        st.goto(core.url("/studio.html"))
        st.click(".rail button:has-text('Audience'):not([disabled])", timeout=30000)
        st.click(".aud-top .tabs button:has-text('Edit')") if st.locator(".aud-top .tabs button:has-text('Edit')").count() else None
        st.locator(".aud-top select").first.select_option("+")
        st.click(".modal .aud-type:has-text('Team trivia')")
        st.wait_for_selector(".aud-thumb")
        n0 = st.locator(".aud-thumb").count()
        assert n0 == 6, n0
        with st.expect_download(timeout=60000) as dl:
            st.click(".aud-top button:has-text('PowerPoint')")
        ppt = OUT / "team-trivia.pptx"
        dl.value.save_as(str(ppt))
        names = zipfile.ZipFile(ppt).namelist()
        slides = [x for x in names if x.startswith("ppt/slides/slide") and x.endswith(".xml")]
        assert len(slides) == 6 + 5, len(slides)
        try:
            out = subprocess.run(["python3", "-I", "-c", "import sys, pptx; print(len(pptx.Presentation(sys.argv[1]).slides))", str(ppt)], capture_output=True, text=True, timeout=60)
            if out.returncode == 0:
                assert out.stdout.strip() == "11", out.stdout
        except FileNotFoundError:
            pass
        print("template deck exported:", len(slides), "PowerPoint slides")

        st.click(".aud-top button:has-text('Write questions')")
        st.wait_for_selector(".modal select option:has-text('tiny-model:latest')", state="attached")
        st.locator(".modal textarea").fill("the monsoon")
        st.click(".modal button.primary:has-text('Write them')")
        wait(lambda: st.locator(".aud-thumb").count() == n0 + 3)
        asked = FakeOllama.asked[-1]
        assert asked["model"] == "tiny-model:latest" and "the monsoon" in asked["prompt"] and asked["format"] == "json", asked
        st.screenshot(path=str(OUT / "studio-ai.png"))
        print("local AI: 3 questions added")
        b.close()
finally:
    core.stop()
    ollama.shutdown()

errors = [e for e in errors if "favicon" not in e]
if errors:
    print("console errors:", *errors, sep="\n  ")
    raise SystemExit(1)
print("AUDIENCE MORE OK")
