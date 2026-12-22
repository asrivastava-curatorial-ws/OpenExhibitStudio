"""Live audience end to end: a deck with every scored type and polls, two phones, the presenter
console, scoring, leaderboard, Q&A and CSV export.

python3 tests/e2e/audience_flow.py [outdir]
"""
import sys, time, json, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright
sys.path.insert(0, str(Path(__file__).parent))
from harness import Core, browser, watch_console

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/oex-aud-shots")
OUT.mkdir(parents=True, exist_ok=True)
EX = Path("/tmp/oex-aud-ex")
EX.mkdir(exist_ok=True)
(EX / "assets").mkdir(exist_ok=True)

deck = {
    "id": "K1", "title": "Science quiz",
    "settings": {"teams": ["Raman", "Bose"], "leaderboard": "each", "speedBonus": True, "anonymous": False, "reactions": True, "qa": True, "selfPaced": False, "theme": "dark"},
    "slides": [
        {"id": "s1", "type": "choice", "title": "Largest planet?", "options": [{"text": "Earth"}, {"text": "Jupiter", "correct": True}, {"text": "Mars"}], "seconds": 20, "points": 1000},
        {"id": "s2", "type": "poll", "title": "Favourite gallery?", "options": [{"text": "Robots"}, {"text": "Space"}], "seconds": 0, "points": 0, "live": True},
        {"id": "s3", "type": "type", "title": "Gas plants take in?", "accepted": ["carbon dioxide", "co2"], "seconds": 20, "points": 1000},
        {"id": "s4", "type": "wordcloud", "title": "One word for science", "limit": 2, "seconds": 0, "points": 0, "live": True},
        {"id": "s5", "type": "order", "title": "Order from the Sun", "options": [{"text": "Mercury"}, {"text": "Venus"}, {"text": "Earth"}], "seconds": 30, "points": 1000},
    ],
}
doc = {
    "format": "openexhibit", "version": 2, "id": "Xaud", "title": "Audience test", "languages": ["en"], "assets": {},
    "screens": [{"id": "D1", "name": "Main", "width": 1920, "height": 1080, "start": "S1", "idleSeconds": 0}],
    "scenes": [{"id": "S1", "name": "Board", "width": 1920, "height": 1080, "background": "#0d1117", "transition": {"type": "cut", "duration": 0},
                "layers": [{"id": "Lb", "type": "audience", "name": "Board", "x": 0, "y": 0, "w": 1920, "h": 1080, "rotation": 0, "opacity": 1, "visible": True, "locked": False, "props": {"view": "auto", "theme": "dark"}}]}],
    "variables": [], "rules": [{"id": "R1", "name": "", "enabled": True, "when": {"type": "audience", "what": "join"}, "if": [], "do": [{"type": "add", "var": "joins", "value": {"value": 1}}]}],
    "timelines": [], "devices": [], "audience": {"decks": [deck]},
    "installation": {"template": "Kiosk", "nodes": [{"id": "pc1", "name": "PC"}], "surfaces": [], "viewer": [0, 1.6, 0],
                     "outputs": [{"id": "O1", "name": "Monitor", "node": "pc1", "kind": "monitor", "display": {"monitor": "", "index": 0, "region": []}, "resolution": [1920, 1080], "rotation": 0, "flipX": False, "flipY": False,
                                  "source": {"type": "screen", "screen": "D1", "view": [0, 0, 1, 1]}, "warp": {"corners": [[0, 0], [1, 0], [1, 1], [0, 1]], "grid": {"cols": 2, "rows": 2, "offsets": [[0, 0]] * 4}},
                                  "blend": {"mode": "off", "group": "", "stack": "", "edges": [0, 0, 0, 0], "feather": 1, "curve": 2, "gamma": 2.2}, "masks": [], "color": {"brightness": 0, "contrast": 1, "saturation": 1, "gamma": 1, "gain": [1, 1, 1], "blackLift": 0}, "touch": False, "audio": True}]},
    "booth": {"enabled": False, "screen": "D1", "photo": True, "video": True, "countdown": 3, "videoSeconds": 6, "keepMinutes": 30, "backgrounds": [], "idleCycle": 0, "title": "Booth"},
    "settings": {"idleSeconds": 0, "autoplay": "", "hideCursor": True}, "plugins": [], "extensions": {},
}
(EX / "exhibit.json").write_text(json.dumps(doc))

errors = []
core = Core(exhibit=EX, mode="serve", port=8812)
ok = True
def check(cond, msg):
    global ok
    print(("PASS " if cond else "FAIL ") + msg)
    ok = ok and cond

try:
    r = core.api("/api/aud/start", {"deck": deck, "address": "127.0.0.1"})
    code = r["code"]
    print("session", code, r["join"])
    with sync_playwright() as p:
        b = browser(p)
        host = b.new_page(viewport={"width": 1500, "height": 900})
        watch_console(host, errors)
        host.goto(core.url("/present"))
        host.wait_for_selector("text=Science quiz")
        phones = []
        for i, (name, team) in enumerate([("Asha", "Raman"), ("Ravi", "Bose")]):
            ctx = b.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)
            ph = ctx.new_page()
            watch_console(ph, errors)
            ph.goto(f"{core.base}/j/{code}")
            ph.wait_for_selector("text=Pick an avatar")
            ph.fill("input[placeholder='Name or nickname']", name)
            ph.click(f"button:has-text('{team}')")
            ph.click("button.big:has-text('Join')")
            ph.wait_for_selector("text=You're in!")
            phones.append(ph)
        phones[0].screenshot(path=str(OUT / "phone-lobby.png"))
        time.sleep(0.5)
        host.screenshot(path=str(OUT / "host-lobby.png"))
        check(core.api("/api/session")["vars"].get("joins") == 2, "join rule fired twice")
        # Q1 choice: Asha right, Ravi wrong
        host.keyboard.press("Space")
        for ph in phones: ph.wait_for_selector("text=Largest planet?")
        phones[0].click("button.choice:has-text('Jupiter')")
        phones[1].click("button.choice:has-text('Mars')")
        time.sleep(0.6)
        phones[0].screenshot(path=str(OUT / "phone-q1.png"))
        host.screenshot(path=str(OUT / "host-q1.png"))
        hv = core.api("/api/aud/host")
        check(hv["phase"] == "closed", f"everyone answered closes the question (phase {hv['phase']})")
        host.keyboard.press("Space")  # reveal
        phones[0].wait_for_selector("text=Correct")
        phones[1].wait_for_selector("text=Incorrect")
        phones[0].screenshot(path=str(OUT / "phone-q1-reveal.png"))
        hv = core.api("/api/aud/host")
        scores = {p["name"]: p["score"] for p in hv["participants"]}
        check(scores["Asha"] > 500 and scores["Ravi"] == 0, f"scores {scores}")
        host.keyboard.press("Space")  # leaderboard (each)
        phones[0].wait_for_selector("text=Leaderboard")
        host.screenshot(path=str(OUT / "host-leaderboard.png"))
        # Q2 poll
        host.keyboard.press("Space")
        for ph in phones: ph.wait_for_selector("text=Favourite gallery?")
        phones[0].click("button.choice:has-text('Space')")
        phones[1].click("button.choice:has-text('Space')")
        time.sleep(0.5)
        hv = core.api("/api/aud/host")
        check(hv["results"]["counts"] == [0, 2], f"poll counts {hv['results'].get('counts')}")
        phones[1].screenshot(path=str(OUT / "phone-poll.png"))
        # Q3 typed answer with a typo
        host.keyboard.press("Space"); host.keyboard.press("Space")
        for ph in phones: ph.wait_for_selector("text=Gas plants take in?")
        phones[0].fill("input[placeholder='Your answer']", "Carbon dioxyde")
        phones[0].click("button.big:has-text('Send')")
        phones[1].fill("input[placeholder='Your answer']", "oxygen")
        phones[1].click("button.big:has-text('Send')")
        time.sleep(0.5)
        host.keyboard.press("Space")
        phones[0].wait_for_selector("text=Correct")
        check(True, "typo accepted for typed answer")
        # Q4 word cloud
        host.keyboard.press("Space"); host.keyboard.press("Space")
        for ph in phones: ph.wait_for_selector("text=One word for science")
        for ph, w in zip(phones, ["Curiosity", "curiosity"]):
            ph.fill("input[placeholder='A word or two']", w)
            ph.click("button.big:has-text('Send')")
        time.sleep(0.5)
        hv = core.api("/api/aud/host")
        check(hv["results"]["words"][0][1] == 2, f"word cloud merges words {hv['results'].get('words')}")
        host.screenshot(path=str(OUT / "host-cloud.png"))
        # Reactions and Q&A
        phones[1].click(".reactbar button:has-text('👏')")
        phones[1].click(".reactbar button.qa")
        phones[1].fill(".card textarea", "How hot is the Sun?")
        phones[1].click(".card button.primary:has-text('Ask')")
        time.sleep(0.5)
        hv = core.api("/api/aud/host")
        check(len(hv["qa"]) == 1 and len(hv["reactions"]) >= 1, "question and reaction arrive")
        # Q5 order: Asha sends the right order using the arrows
        host.keyboard.press("Space"); host.keyboard.press("Space")
        phones[0].wait_for_selector("text=Order from the Sun")
        def current(ph):
            return [t.strip() for t in ph.locator(".opt span.grow").all_inner_texts()]
        target = ["Mercury", "Venus", "Earth"]
        for _ in range(6):
            cur = current(phones[0])
            if cur == target:
                break
            for k in range(len(cur) - 1):
                if target.index(cur[k]) > target.index(cur[k + 1]):
                    phones[0].locator(".opt").nth(k).locator("button:has-text('▼')").click()
                    break
        phones[0].click("button.big:has-text('Send')")
        time.sleep(0.4)
        host.keyboard.press("Space")
        phones[0].wait_for_selector("text=Correct")
        check(True, "order question scored")
        # CSV export
        req = urllib.request.Request(core.base + "/api/aud/export/answers", headers={"x-oex-token": core.token})
        csv = urllib.request.urlopen(req).read().decode("utf-8-sig")
        check(csv.count("\n") >= 8 and "Asha" in csv, f"answers CSV has {csv.count(chr(10))} lines")
        host.keyboard.press("Space"); host.keyboard.press("Space")
        phones[0].wait_for_selector("text=Finished!")
        phones[0].screenshot(path=str(OUT / "phone-end.png"))
        # Board page
        board = b.new_page(viewport={"width": 1280, "height": 720})
        watch_console(board, errors)
        board.goto(f"{core.base}/board")
        time.sleep(1.0)
        board.screenshot(path=str(OUT / "board.png"))
        b.close()
finally:
    core.stop()
bad = [e for e in errors if "favicon" not in e and "GPU stall" not in e]
print(f"{len(bad)} console problems")
for e in bad[:30]:
    print("  ", e[:300])
print("ALL PASS" if ok else "SOME FAILED")
