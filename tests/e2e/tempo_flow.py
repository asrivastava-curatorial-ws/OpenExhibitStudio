"""Tempo from outside:

* Ableton Link between two cores on this computer (two Link participants): a tempo typed on one
  reaches the other, and both put the bar on the same beat;
* beats in the sound input: the Runner's main window hears a drum track (Chromium's fake
  microphone playing a recording made here) and the composition's tempo moves to it;
* the Mixer's tempo source picker and its state.

python3 tests/e2e/tempo_flow.py [outdir]
"""
import sys, time, json, math, random, tempfile, wave, struct
from pathlib import Path
from playwright.sync_api import sync_playwright
sys.path.insert(0, str(Path(__file__).parent))
from harness import Core, browser, watch_console

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/oex-tempo")
OUT.mkdir(parents=True, exist_ok=True)


def exhibit(source, bpm=120):
    layer = {"id": "L1", "name": "Layer 1", "opacity": 1, "blend": "normal", "side": "", "bypass": False, "solo": False, "volume": 1, "effects": [],
             "transition": {"type": "cut", "duration": 0}, "snap": "off", "autopilot": "off", "autopilotLoops": 1}
    comp = {"id": "C1", "name": "Show", "width": 640, "height": 360, "background": "#000000", "bpm": bpm, "beatsPerBar": 4, "layers": [layer],
            "decks": [{"id": "D1", "name": "Deck 1", "columns": [{"id": "M1", "name": "Column 1", "clips": {}}]}], "effects": [], "opacity": 1, "xfade": 0.5,
            "xfadeCurve": "power", "columnClears": True, "volume": 1, "dashboard": [], "sync": {"source": source}}
    doc = {
        "format": "openexhibit", "version": 2, "id": "Xtempo" + source, "title": "Tempo", "languages": ["en"], "assets": {},
        "screens": [{"id": "D1", "name": "Main", "width": 640, "height": 360, "start": "S1", "idleSeconds": 0}],
        "scenes": [{"id": "S1", "name": "Show", "width": 640, "height": 360, "background": "#000000", "transition": {"type": "cut", "duration": 0},
                    "layers": [{"id": "LM", "type": "mixer", "name": "Mixer", "x": 0, "y": 0, "w": 640, "h": 360, "rotation": 0, "opacity": 1, "visible": True, "locked": False, "props": {"comp": "C1"}}]}],
        "variables": [], "rules": [], "timelines": [], "devices": [], "audience": {"decks": []},
        "installation": {"template": "Kiosk", "nodes": [{"id": "pc1", "name": "PC"}], "surfaces": [], "viewer": [0, 1.6, 0],
                         "outputs": [{"id": "O1", "name": "Monitor", "node": "pc1", "kind": "touch", "display": {"monitor": "", "index": 0, "region": []}, "resolution": [640, 360], "rotation": 0, "flipX": False, "flipY": False,
                                      "source": {"type": "screen", "screen": "D1", "view": [0, 0, 1, 1]}, "warp": {"corners": [[0, 0], [1, 0], [1, 1], [0, 1]], "grid": {"cols": 2, "rows": 2, "offsets": [[0, 0]] * 4}},
                                      "blend": {"mode": "off", "group": "", "stack": "", "edges": [0, 0, 0, 0], "feather": 1, "curve": 2, "gamma": 2.2}, "masks": [], "color": {"brightness": 0, "contrast": 1, "saturation": 1, "gamma": 1, "gain": [1, 1, 1], "blackLift": 0}, "touch": True, "audio": True}]},
        "settings": {"idleSeconds": 0, "autoplay": "", "hideCursor": False},
        "plugins": [], "extensions": {}, "compositions": [comp],
    }
    ex = Path(tempfile.mkdtemp(prefix="oex-tempo-ex-"))
    (ex / "exhibit.json").write_text(json.dumps(doc))
    return ex


def drums_wav(path, bpm, beats=32, rate=48000):
    """Kick on every beat, hi-hat between, snare on 2 and 4: a whole number of beats, so it loops."""
    beat = 60.0 / bpm
    n = int(round(beats * beat * rate))
    rnd = random.Random(5)
    s = [rnd.uniform(-0.01, 0.01) for _ in range(n)]

    def hit(t, f, length, amp, noise=0.0):
        i0 = int(round(t * rate))
        for i in range(int(length * rate)):
            if i0 + i >= n:
                break
            tt = i / rate
            env = amp * math.exp(-tt / (length / 4))
            s[i0 + i] += env * ((1 - noise) * math.sin(2 * math.pi * f * tt) + noise * rnd.uniform(-1, 1))
    for k in range(beats):
        t = k * beat
        hit(t, 55, 0.15, 0.8)
        hit(t + beat / 2, 8000, 0.04, 0.15, 1.0)
        if k % 2 == 1:
            hit(t, 200, 0.1, 0.35, 0.7)
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(b"".join(struct.pack("<h", max(-32767, min(32767, int(v * 32767)))) for v in s))


def wait(fn, seconds=8.0, step=0.1):
    end = time.time() + seconds
    last = None
    while time.time() < end:
        last = fn()
        if last:
            return last
        time.sleep(step)
    return last


def tempo(core):
    return core.api("/api/live")["params"].get("C1.bpm") or {}


errors = []

# ---------------------------------------------------------------- Ableton Link between two cores
a = Core(exhibit=exhibit("link", 120), mode="serve", port=8908)
b = Core(exhibit=exhibit("link", 140), mode="serve", port=8909)
try:
    st = wait(lambda: (lambda s: s if s["link"]["peers"] >= 1 else None)(a.api("/api/tempo")), 15, 0.25)
    assert st, a.api("/api/tempo")
    print("link: the cores found each other;", st["link"])
    a.api("/api/live/act", {"actions": [{"type": "mixer", "comp": "C1", "op": "bpm"}], "value": 133})
    tb = wait(lambda: (lambda t: t if abs(t.get("bpm", 0) - 133) < 0.01 else None)(tempo(b)), 5, 0.1)
    assert tb, tempo(b)
    # Same bar on both: compare where each puts the bar's first beat, against its own show clock.
    time.sleep(0.5)
    ta, tb = tempo(a), tempo(b)
    bar = 60000.0 / 133 * 4
    t0 = time.time()
    sa = a.api("/api/live")["now"]
    sb = b.api("/api/live")["now"]
    lag = (time.time() - t0) * 1000
    pa = ((sa - ta["at"]) % bar)
    pb = ((sb - tb["at"]) % bar)
    d = abs(pa - pb) % bar
    d = min(d, bar - d)
    assert d < 15 + lag, (pa, pb, lag)
    print(f"link: 133 BPM typed on one reached the other; bars line up within {d:.1f} ms")
    # A tap on the second changes both.
    for i in range(4):
        b.api("/api/live/act", {"actions": [{"type": "mixer", "comp": "C1", "op": "tap"}], "value": 1})
        time.sleep(0.5)
    ta = wait(lambda: (lambda t: t if abs(t.get("bpm", 0) - 120) < 3 else None)(tempo(a)), 5, 0.1)
    assert ta, (tempo(a), tempo(b))
    print("link: taps on the other core moved both to", round(ta["bpm"], 2))
finally:
    a.stop()
    b.stop()

# ---------------------------------------------------------------- beats in the sound input
wav = OUT / "drums.wav"
drums_wav(wav, 124)
core = Core(exhibit=exhibit("audio", 100), mode="serve", port=8910, monitors="640x360")
try:
    with sync_playwright() as p:
        br = browser(p, args=["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", f"--use-file-for-fake-audio-capture={wav}", "--autoplay-policy=no-user-gesture-required"])
        runner = br.new_page(viewport={"width": 640, "height": 360})
        watch_console(runner, errors)
        runner.goto(core.url("/runner.html?w=out-0"))
        t = wait(lambda: (lambda t: t if abs(t.get("bpm", 0) - 124) < 0.6 else None)(tempo(core)), 40, 0.5)
        heard = core.api("/api/live")["params"].get("C1.heard")
        assert t, (tempo(core), heard)
        print("sound: the main window heard", heard and heard.get("bpm"), "→ tempo", t["bpm"])
        studio = br.new_page(viewport={"width": 1500, "height": 900})
        watch_console(studio, errors)
        studio.goto(core.url("/studio.html"))
        studio.click(".rail button:has-text('Mixer'):not([disabled])", timeout=30000)
        studio.wait_for_selector(".bpm .sync select", timeout=15000)
        assert studio.locator(".bpm .sync select").input_value() == "audio"
        studio.wait_for_selector(".bpm .syncstate.audio", timeout=10000)
        state = studio.locator(".bpm .syncstate.audio").inner_text()
        assert state.startswith("12"), state
        studio.screenshot(path=str(OUT / "01-mixer-sound.png"))
        # Back to its own tempo: the BPM field takes typing again.
        studio.select_option(".bpm .sync select", "internal")
        studio.wait_for_function("() => !document.querySelector('.bpm input[type=number]').disabled", timeout=5000)
        print("mixer: tempo source shows", state)
        br.close()
finally:
    core.stop()
print("errors:", json.dumps(errors, indent=1))
sys.exit(1 if errors else 0)
