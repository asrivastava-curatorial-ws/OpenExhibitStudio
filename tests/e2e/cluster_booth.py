"""Two computers (two cores on this machine): pairing, the follower installs the leader's exhibit,
events from the follower run on the leader, state and on-site calibration flow back; then the
green-screen booth takes a photo from a fake camera in a Runner window and serves the download page.

python3 tests/e2e/cluster_booth.py [outdir]
"""
import sys, time, json, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright
sys.path.insert(0, str(Path(__file__).parent))
from harness import Core, browser, watch_console

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/oex-cluster-shots")
OUT.mkdir(parents=True, exist_ok=True)
EX = Path("/tmp/oex-cluster-ex")
(EX / "assets").mkdir(parents=True, exist_ok=True)

def layer(id, type, x, y, w, h, props, actions=None, visible=True):
    l = {"id": id, "type": type, "name": id, "x": x, "y": y, "w": w, "h": h, "rotation": 0, "opacity": 1, "visible": visible, "locked": False, "props": props}
    if actions is not None:
        l["actions"] = actions
    return l

def output(id, node, index, screen):
    return {"id": id, "name": id, "node": node, "kind": "monitor", "display": {"monitor": "", "index": index, "region": []}, "resolution": [1280, 720], "rotation": 0, "flipX": False, "flipY": False,
            "source": {"type": "screen", "screen": screen, "view": [0, 0, 1, 1]}, "warp": {"corners": [[0, 0], [1, 0], [1, 1], [0, 1]], "grid": {"cols": 2, "rows": 2, "offsets": [[0, 0]] * 4}},
            "blend": {"mode": "off", "group": "", "stack": "", "edges": [0, 0, 0, 0], "feather": 1, "curve": 2, "gamma": 2.2}, "masks": [], "color": {"brightness": 0, "contrast": 1, "saturation": 1, "gamma": 1, "gain": [1, 1, 1], "blackLift": 0}, "touch": True, "audio": True}

doc = {
    "format": "openexhibit", "version": 2, "id": "Xclu", "title": "Two computers", "languages": ["en"], "assets": {},
    "screens": [{"id": "D1", "name": "Booth", "width": 1280, "height": 720, "start": "S1", "idleSeconds": 0}],
    "scenes": [{"id": "S1", "name": "Booth", "width": 1280, "height": 720, "background": "#000000", "transition": {"type": "cut", "duration": 0}, "layers": [
        layer("bg1", "shape", 0, 0, 1280, 720, {"shape": "rect", "fill": "#1f6feb"}),
        layer("bg2", "shape", 0, 0, 1280, 720, {"shape": "rect", "fill": "#8957e5"}, visible=False),
        layer("cam", "camera", 0, 0, 1280, 720, {"camera": "", "mode": "none", "key": "#00b140", "tolerance": 0.16, "softness": 0.08, "spill": 0.6, "crop": [0, 0, 0, 0], "mirror": True, "fit": "cover", "scale": 0.6, "offsetX": 0, "offsetY": 0}),
        layer("panel", "booth", 0, 0, 1280, 720, {"prompt": "Step in", "scan": "Scan to take it home", "size": 40, "color": "#ffffff"}),
        layer("btn", "button", 40, 600, 300, 90, {"label": "Count", "size": 30, "color": "#fff", "background": "#238636", "pressed": "#2ea043", "radius": 16, "font": "Noto Sans", "weight": "600", "image": "", "border": ""}, [{"type": "add", "var": "count", "value": {"value": 1}}]),
        layer("txt", "text", 400, 600, 600, 90, {"text": "Count {count}", "font": "Noto Sans", "size": 48, "weight": "600", "color": "#ffffff", "align": "left", "valign": "middle", "lineHeight": 1.2, "background": "", "padding": 0}),
    ]}],
    "variables": [{"name": "count", "value": 0}], "rules": [], "timelines": [], "devices": [], "audience": {"decks": []},
    "installation": {"template": "Custom", "nodes": [{"id": "pc1", "name": "Main"}, {"id": "pc2", "name": "Second"}], "surfaces": [], "viewer": [0, 1.6, 0],
                     "outputs": [output("O1", "pc1", 0, "D1"), output("O2", "pc2", 0, "D1")]},
    "booth": {"enabled": True, "screen": "D1", "photo": True, "video": True, "countdown": 1, "videoSeconds": 2, "keepMinutes": 5, "backgrounds": ["bg1", "bg2"], "idleCycle": 0, "title": "Booth"},
    "settings": {"idleSeconds": 0, "autoplay": "", "hideCursor": False}, "plugins": [], "extensions": {},
}
(EX / "exhibit.json").write_text(json.dumps(doc))

ok = True
def check(cond, msg):
    global ok
    print(("PASS " if cond else "FAIL ") + msg)
    ok = ok and cond

def wait(fn, secs=15):
    end = time.time() + secs
    while time.time() < end:
        try:
            v = fn()
            if v:
                return v
        except Exception:
            pass
        time.sleep(0.3)
    return None

errors = []
A = Core(exhibit=EX, mode="serve", port=8821, monitors="1280x720", env={"OPENEXHIBIT_NODE": "pc1"})
B = Core(mode="serve", port=8822, monitors="1280x720", env={"OPENEXHIBIT_NODE": "pc2"})
try:
    A.api("/api/site/node", {"node": "pc1", "name": "Main"})
    B.api("/api/site/node", {"node": "pc2", "name": "Second"})
    code = A.api("/api/cluster/pairing", {})["code"]
    B.api("/api/cluster/join", {"url": A.base, "code": code})
    got = wait(lambda: B.api("/api/project")["doc"]["id"] == "Xclu", 25)
    check(bool(got), "follower installed the leader's exhibit")
    st = wait(lambda: B.api("/api/cluster")["role"] == "follower" and B.api("/api/cluster"), 10)
    check(bool(st), f"follower role (rtt {st and st.get('rtt')} ms, offset {st and round(st.get('offset') or 0, 1)} ms)")
    # Event on the follower runs on the leader; state comes back.
    B.api("/api/session/event", {"kind": "press", "source": "btn", "screen": "D1", "value": None})
    v = wait(lambda: A.api("/api/session")["vars"].get("count") == 1 and B.api("/api/session")["vars"].get("count") == 1)
    check(bool(v), "press on the follower counted on the leader and synced back")
    # On-site calibration from the follower goes through the leader.
    B.api("/api/site/output", {"id": "O2", "patch": {"color": {"brightness": 0.1, "contrast": 1, "saturation": 1, "gamma": 1, "gain": [1, 1, 1], "blackLift": 0.02}}})
    v = wait(lambda: (A.api("/api/site")["profile"].get("outputs", {}).get("O2", {}).get("color", {}).get("brightness") == 0.1) and
             (B.api("/api/site")["profile"].get("outputs", {}).get("O2", {}).get("color", {}).get("brightness") == 0.1))
    check(bool(v), "calibration saved on the leader and shared with the follower")
    plan = B.api("/api/site")["windows"]
    check(any("O2" in w["outputs"] for w in plan), f"follower plans a window for its own output: {[w['outputs'] for w in plan]}")
    # Booth background actions
    A.api("/api/session/actions", {"actions": [{"type": "booth", "command": "next-background"}]})
    s = A.api("/api/session")
    check(s["layers"].get("bg2", {}).get("visible") is True and s["layers"].get("bg1", {}).get("visible") is False and s["vars"].get("booth_background") == 1, "next background switches layers")

    with sync_playwright() as p:
        b = browser(p, args=["--use-fake-device-for-media-stream"])
        page = b.new_page(viewport={"width": 1280, "height": 720})
        watch_console(page, errors)
        page.goto(A.url("/runner.html?w=out-0"))
        time.sleep(3.0)
        page.screenshot(path=str(OUT / "runner-booth.png"))
        A.api("/api/session/actions", {"actions": [{"type": "booth", "command": "photo"}]})
        items = wait(lambda: A.api("/api/booth/list")["items"], 20)
        check(bool(items), f"photo captured ({items and items[0]['mime']})")
        time.sleep(0.8)
        page.screenshot(path=str(OUT / "runner-qr.png"))
        if items:
            phone = b.new_page(viewport={"width": 390, "height": 844})
            watch_console(phone, errors)
            phone.goto(items[0]["url"].replace(items[0]["url"].split("/d/")[0], A.base))
            phone.wait_for_selector("text=Save to my phone")
            phone.screenshot(path=str(OUT / "download.png"))
            check(True, "download page shows the photo")
        # Follower runner window renders the same scene state
        fpage = b.new_page(viewport={"width": 1280, "height": 720})
        watch_console(fpage, errors)
        fpage.goto(B.url("/runner.html?w=out-0"))
        time.sleep(2.5)
        fpage.screenshot(path=str(OUT / "follower-runner.png"))
        b.close()
finally:
    A.stop()
    B.stop()
bad = [e for e in errors if "favicon" not in e and "GPU stall" not in e]
print(f"{len(bad)} console problems")
for e in bad[:30]:
    print("  ", e[:300])
print("ALL PASS" if ok else "SOME FAILED")
