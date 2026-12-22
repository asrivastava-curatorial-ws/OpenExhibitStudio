"""Timecode: the internal generator (play, locate, stop) moving a mixer clip that follows it and
firing a rule while it plays through a time (not when it jumps past it); the Mixer's timecode
display and settings; then LTC from a sound input (Chromium's fake microphone playing an LTC
recording made here) decoded by the Runner's main window and reported to the core.

python3 tests/e2e/timecode_flow.py [outdir]
"""
import sys, time, json, struct, tempfile, wave
from pathlib import Path
from playwright.sync_api import sync_playwright
sys.path.insert(0, str(Path(__file__).parent))
from harness import Core, browser, watch_console

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/oex-timecode")
OUT.mkdir(parents=True, exist_ok=True)


def exhibit(source):
    clip = {"id": "K1", "name": "Follows", "source": {"type": "generator", "gen": "solid", "params": {"color": "#d03020"}}, "trigger": "normal", "snap": "layer",
            "transport": {"mode": "timecode", "loop": "once", "speed": 1, "dir": 1, "in": 0, "out": 0, "beats": 4, "duration": 10, "tcOffset": 5, "tcFollow": True},
            "opacity": 1, "fit": "fit", "transform": {"x": 0, "y": 0, "scale": 1, "scaleX": 1, "scaleY": 1, "rotation": 0}, "volume": 1, "effects": []}
    layer = {"id": "L1", "name": "Layer 1", "opacity": 1, "blend": "normal", "side": "", "bypass": False, "solo": False, "volume": 1, "effects": [],
             "transition": {"type": "cut", "duration": 0}, "snap": "off", "autopilot": "off", "autopilotLoops": 1}
    comp = {"id": "C1", "name": "Show", "width": 1280, "height": 720, "background": "#000000", "bpm": 120, "beatsPerBar": 4, "layers": [layer],
            "decks": [{"id": "D1", "name": "Deck 1", "columns": [{"id": "M1", "name": "Column 1", "clips": {"L1": clip}}]}], "effects": [], "opacity": 1, "xfade": 0.5,
            "xfadeCurve": "power", "columnClears": True, "volume": 1, "dashboard": []}
    doc = {
        "format": "openexhibit", "version": 2, "id": "Xtc", "title": "Timecode", "languages": ["en"], "assets": {},
        "screens": [{"id": "D1", "name": "Main", "width": 1280, "height": 720, "start": "S1", "idleSeconds": 0}],
        "scenes": [{"id": "S1", "name": "Show", "width": 1280, "height": 720, "background": "#000000", "transition": {"type": "cut", "duration": 0},
                    "layers": [{"id": "LM", "type": "mixer", "name": "Mixer", "x": 0, "y": 0, "w": 1280, "h": 720, "rotation": 0, "opacity": 1, "visible": True, "locked": False, "props": {"comp": "C1"}}]}],
        "variables": [{"name": "hits", "value": 0}],
        "rules": [{"id": "R1", "name": "At seven seconds", "enabled": True, "when": {"type": "timecode", "at": 7}, "if": [], "do": [{"type": "add", "var": "hits", "value": {"value": 1}}]}],
        "timelines": [], "devices": [], "audience": {"decks": []},
        "installation": {"template": "Kiosk", "nodes": [{"id": "pc1", "name": "PC"}], "surfaces": [], "viewer": [0, 1.6, 0],
                         "outputs": [{"id": "O1", "name": "Monitor", "node": "pc1", "kind": "touch", "display": {"monitor": "", "index": 0, "region": []}, "resolution": [1280, 720], "rotation": 0, "flipX": False, "flipY": False,
                                      "source": {"type": "screen", "screen": "D1", "view": [0, 0, 1, 1]}, "warp": {"corners": [[0, 0], [1, 0], [1, 1], [0, 1]], "grid": {"cols": 2, "rows": 2, "offsets": [[0, 0]] * 4}},
                                      "blend": {"mode": "off", "group": "", "stack": "", "edges": [0, 0, 0, 0], "feather": 1, "curve": 2, "gamma": 2.2}, "masks": [], "color": {"brightness": 0, "contrast": 1, "saturation": 1, "gamma": 1, "gain": [1, 1, 1], "blackLift": 0}, "touch": True, "audio": True}]},
        "settings": {"idleSeconds": 0, "autoplay": "", "hideCursor": False, "timecode": {"source": source, "fps": 25}},
        "plugins": [], "extensions": {}, "compositions": [comp],
    }
    ex = Path(tempfile.mkdtemp(prefix="oex-tc-ex-"))
    (ex / "exhibit.json").write_text(json.dumps(doc))
    return ex


def ltc_wav(path, first_frame, seconds, fps=25, rate=48000):
    """LTC, 25 fps, as a 16-bit mono WAV (biphase mark: every bit starts with an edge; 1s have one more)."""
    sync = [0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 1]
    per_bit = rate / (fps * 80)
    out, level, t, i = [], 0.5, 0.0, 0

    def fill(until):
        nonlocal i
        while i < round(until):
            out.append(level)
            i += 1
    for n in range(first_frame, first_frame + seconds * fps):
        f, secs = n % fps, n // fps
        h, m, s = secs // 3600, secs // 60 % 60, secs % 60
        bits = [0] * 80
        def put(at, count, v):
            for k in range(count):
                bits[at + k] = (v >> k) & 1
        put(0, 4, f % 10); put(8, 2, f // 10); put(16, 4, s % 10); put(24, 3, s // 10)
        put(32, 4, m % 10); put(40, 3, m // 10); put(48, 4, h % 10); put(56, 2, h // 10)
        bits[64:80] = sync
        for b in bits:
            level = -level
            if b:
                fill(t + per_bit / 2)
                level = -level
            fill(t + per_bit)
            t += per_bit
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(b"".join(struct.pack("<h", int(v * 32767)) for v in out))


def wait(fn, seconds=8.0, step=0.1):
    end = time.time() + seconds
    last = None
    while time.time() < end:
        last = fn()
        if last:
            return last
        time.sleep(step)
    return last


errors = []
core = Core(exhibit=exhibit("internal"), mode="serve", port=8880)
try:
    play = lambda: core.api("/api/live")["params"].get("L1.play", {}).get("clip", "")
    hits = lambda: core.api("/api/session")["vars"].get("hits")
    # Internal timecode from 4 s: the clip starts at 5 s, the rule fires as 7 s passes.
    core.api("/api/timecode", {"op": "locate", "at": 4})
    st = core.api("/api/timecode", {"op": "play"})
    assert st["source"] == "internal" and st["running"] and st["label"].startswith("00:00:04"), st
    assert wait(lambda: play() == "K1", 4), core.api("/api/live")
    tc = core.api("/api/live")["params"]["timecode"]
    assert tc["run"] and tc["fps"] == 25 and tc["src"] == "internal", tc
    assert wait(lambda: hits() == 1, 5), core.api("/api/session")["vars"]
    print("clip followed at", core.api("/api/timecode")["label"], "· rule fired once")
    # Jumping past a clip's end stops it; jumping over 7 s does not fire the rule.
    core.api("/api/timecode", {"op": "locate", "at": 20})
    assert wait(lambda: play() == "", 2), core.api("/api/live")["params"].get("L1.play")
    core.api("/api/timecode", {"op": "locate", "at": 6.5})
    assert wait(lambda: play() == "K1", 2)
    assert wait(lambda: hits() == 2, 3), core.api("/api/session")["vars"]
    core.api("/api/timecode", {"op": "pause"})
    held = core.api("/api/timecode")
    time.sleep(0.5)
    assert not held["running"] and core.api("/api/timecode")["label"] == held["label"], held
    print("jump stops the clip, playing through fires again; paused at", held["label"])

    with sync_playwright() as p:
        b = browser(p)
        studio = b.new_page(viewport={"width": 1500, "height": 900})
        watch_console(studio, errors)
        studio.goto(core.url("/studio.html"))
        studio.click(".rail button:has-text('Mixer'):not([disabled])", timeout=30000)
        studio.wait_for_selector(".tc-show .mono", timeout=15000)
        shown = studio.locator(".tc-show .mono").inner_text()
        assert shown == held["label"], (shown, held)
        studio.click(".tc-bar button[title='Play or pause the internal timecode']")
        studio.wait_for_selector(".tc-dot.run", timeout=5000)
        studio.click(".tc-show")
        studio.wait_for_selector(".modal .pill.green:has-text('running')", timeout=5000)
        studio.screenshot(path=str(OUT / "01-timecode.png"))
        studio.click(".modal button:has-text('Stop')")
        studio.wait_for_selector(".modal .pill:has-text('stopped')", timeout=5000)
        assert core.api("/api/timecode")["label"] == "00:00:00:00"
        b.close()
finally:
    core.stop()

# LTC: the Runner decodes an LTC recording from 10:00:00:00 played as its microphone.
wav = OUT / "ltc.wav"
ltc_wav(wav, 10 * 3600 * 25, 8)
core = Core(exhibit=exhibit("ltc"), mode="serve", port=8881, monitors="1280x720")
try:
    with sync_playwright() as p:
        b = browser(p, args=["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", f"--use-file-for-fake-audio-capture={wav}", "--autoplay-policy=no-user-gesture-required"])
        runner = b.new_page(viewport={"width": 1280, "height": 720})
        watch_console(runner, errors)
        runner.goto(core.url("/runner.html?w=out-0"))
        st = wait(lambda: (lambda s: s if s["running"] else None)(core.api("/api/timecode")), 20, 0.25)
        assert st and st["source"] == "ltc" and 36000 <= st["seconds"] <= 36010 and st["label"].startswith("10:00:0"), st
        print("LTC from the sound input:", st["label"])
        b.close()
finally:
    core.stop()
print("errors:", json.dumps(errors, indent=1))
sys.exit(1 if errors else 0)
