"""HAP movies (made with ffmpeg here):

* a HAP Q movie as a mixer clip and a HAP Alpha movie as a screen video layer, drawn by the
  Runner's window like ffmpeg decodes them;
* Studio's "Convert to HAP" on an MP4: the copy is a HAP movie (ffprobe), its frames look like the
  original's, and it is marked HAP in Media.

python3 tests/e2e/hap_flow.py [outdir]
Needs ffmpeg with its HAP encoder.
"""
import io, sys, time, json, subprocess, tempfile, shutil
from pathlib import Path
from playwright.sync_api import sync_playwright
sys.path.insert(0, str(Path(__file__).parent))
from harness import Core, browser, watch_console

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/oex-hap")
OUT.mkdir(parents=True, exist_ok=True)


def ff(*args):
    subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", *args], check=True)


def wait(fn, seconds=10.0, step=0.2):
    end = time.time() + seconds
    last = None
    while time.time() < end:
        last = fn()
        if last:
            return last
        time.sleep(step)
    return last


def avg(png, box):
    from PIL import Image
    im = Image.open(io.BytesIO(png)).convert("RGB").crop(box)
    px = list(im.get_flattened_data()) if hasattr(im, 'get_flattened_data') else list(im.getdata())
    return tuple(sum(p[k] for p in px) / len(px) for k in range(3))


ex = Path(tempfile.mkdtemp(prefix="oex-hap-ex-"))
(ex / "assets").mkdir()
# Four colour bars that stay put (easy to check), and a moving test picture.
ff("-f", "lavfi", "-i", "color=c=red:s=160x360,format=rgb24[a];color=c=green:s=160x360[b];color=c=blue:s=160x360[c];color=c=white:s=160x360[d];[a][b][c][d]hstack=inputs=4,fps=25",
   "-t", "2", "-c:v", "hap", "-format", "hap_q", str(ex / "assets" / "bars-q.mov"))
ff("-f", "lavfi", "-i", "color=c=0xffd700@0.5:s=320x180,format=rgba", "-t", "2", "-r", "25", "-pix_fmt", "rgba", "-c:v", "hap", "-format", "hap_alpha", str(ex / "assets" / "gold-alpha.mov"))
ff("-f", "lavfi", "-i", "testsrc2=size=320x180:rate=30", "-t", "1", "-c:v", "libx264", "-pix_fmt", "yuv420p", str(ex / "assets" / "test.mp4"))

layer = {"id": "L1", "name": "Layer 1", "opacity": 1, "blend": "normal", "side": "", "bypass": False, "solo": False, "volume": 1, "effects": [],
         "transition": {"type": "cut", "duration": 0}, "snap": "off", "autopilot": "off", "autopilotLoops": 1}
clip = {"id": "K1", "name": "Bars", "source": {"type": "media", "asset": "AQ"}, "trigger": "normal", "snap": "layer",
        "transport": {"mode": "time", "loop": "loop", "speed": 1, "dir": 1, "in": 0, "out": 0, "beats": 4, "duration": 2},
        "opacity": 1, "fit": "stretch", "transform": {"x": 0, "y": 0, "scale": 1, "scaleX": 1, "scaleY": 1, "rotation": 0}, "volume": 1, "effects": []}
comp = {"id": "C1", "name": "Show", "width": 640, "height": 360, "background": "#000000", "bpm": 120, "beatsPerBar": 4, "layers": [layer],
        "decks": [{"id": "D1", "name": "Deck 1", "columns": [{"id": "M1", "name": "Column 1", "clips": {"L1": clip}}]}], "effects": [], "opacity": 1, "xfade": 0.5,
        "xfadeCurve": "power", "columnClears": True, "volume": 1, "dashboard": []}
doc = {
    "format": "openexhibit", "version": 2, "id": "Xhap", "title": "HAP", "languages": ["en"],
    "assets": {
        "AQ": {"id": "AQ", "name": "bars-q.mov", "path": "assets/bars-q.mov", "kind": "video", "sha256": "", "size": 0, "codec": "hap"},
        "AA": {"id": "AA", "name": "gold-alpha.mov", "path": "assets/gold-alpha.mov", "kind": "video", "sha256": "", "size": 0, "codec": "hap"},
        "AM": {"id": "AM", "name": "test.mp4", "path": "assets/test.mp4", "kind": "video", "sha256": "", "size": 0},
    },
    "screens": [{"id": "D1", "name": "Main", "width": 1280, "height": 360, "start": "S1", "idleSeconds": 0}],
    "scenes": [{"id": "S1", "name": "Show", "width": 1280, "height": 360, "background": "#202020", "transition": {"type": "cut", "duration": 0}, "layers": [
        {"id": "LM", "type": "mixer", "name": "Mixer", "x": 0, "y": 0, "w": 640, "h": 360, "rotation": 0, "opacity": 1, "visible": True, "locked": False, "props": {"comp": "C1"}},
        {"id": "LV", "type": "video", "name": "Gold", "x": 640, "y": 0, "w": 640, "h": 360, "rotation": 0, "opacity": 1, "visible": True, "locked": False,
         "props": {"asset": "AA", "fit": "stretch", "loop": True, "autoplay": True, "volume": 1, "timeline": "", "offset": 0}},
    ]}],
    "variables": [], "rules": [], "timelines": [], "devices": [], "audience": {"decks": []},
    "installation": {"template": "Kiosk", "nodes": [{"id": "pc1", "name": "PC"}], "surfaces": [], "viewer": [0, 1.6, 0],
                     "outputs": [{"id": "O1", "name": "Monitor", "node": "pc1", "kind": "touch", "display": {"monitor": "", "index": 0, "region": []}, "resolution": [1280, 360], "rotation": 0, "flipX": False, "flipY": False,
                                  "source": {"type": "screen", "screen": "D1", "view": [0, 0, 1, 1]}, "warp": {"corners": [[0, 0], [1, 0], [1, 1], [0, 1]], "grid": {"cols": 2, "rows": 2, "offsets": [[0, 0]] * 4}},
                                  "blend": {"mode": "off", "group": "", "stack": "", "edges": [0, 0, 0, 0], "feather": 1, "curve": 2, "gamma": 2.2}, "masks": [], "color": {"brightness": 0, "contrast": 1, "saturation": 1, "gamma": 1, "gain": [1, 1, 1], "blackLift": 0}, "touch": True, "audio": True}]},
    "settings": {"idleSeconds": 0, "autoplay": "", "hideCursor": False},
    "plugins": [], "extensions": {}, "compositions": [comp],
}
errors = []
core = Core(mode="serve", port=8911, monitors="1280x360")
try:
    core.api("/api/project/new", {"doc": doc, "dir": str(ex)})
    with sync_playwright() as p:
        b = browser(p)
        runner = b.new_page(viewport={"width": 1280, "height": 360})
        watch_console(runner, errors)
        runner.goto(core.url("/runner.html?w=out-0"))
        core.api("/api/live/act", {"actions": [{"type": "mixer", "comp": "C1", "op": "launch", "clip": "K1"}], "value": 1})

        def bars():
            png = runner.screenshot()
            # Colour bars across the mixer (left half): red, green, blue, white.
            cs = [avg(png, (40 + 160 * i, 120, 120 + 160 * i, 240)) for i in range(4)]
            ok = cs[0][0] > 200 and cs[0][1] < 60 and cs[1][1] > 90 and cs[1][0] < 60 and cs[2][2] > 200 and cs[2][0] < 60 and min(cs[3]) > 200
            return (png, cs) if ok else None
        got = wait(bars, 20, 0.5)
        if not got:
            runner.screenshot(path=str(OUT / "00-failed.png"))
        assert got, "HAP Q bars do not show"
        png, cs = got
        (OUT / "01-runner.png").write_bytes(png)
        # HAP Alpha gold at half opacity over the scene's dark grey (on the right half), mixed in
        # linear light as everything is: about (188, 159, 19).
        gold = avg(png, (800, 100, 1100, 260))
        assert 175 < gold[0] < 200 and 145 < gold[1] < 172 and gold[2] < 40, gold
        print("runner: HAP Q bars", [tuple(round(v) for v in c) for c in cs], "· HAP Alpha gold over grey", tuple(round(v) for v in gold))

        # ---------------------------------------------------------------- Convert to HAP in Studio
        studio = b.new_page(viewport={"width": 1500, "height": 900})
        watch_console(studio, errors)
        studio.goto(core.url("/studio.html"))
        studio.click(".rail button:has-text('Media'):not([disabled])", timeout=30000)
        card = studio.locator(".card[title='assets/test.mp4']")
        card.locator("button:has-text('Convert to HAP')").click()
        studio.click(".modal button:has-text('Convert')")
        studio.wait_for_selector(".toast:has-text('added')", timeout=60000)
        # The copy is registered, found to be HAP, and marked so on its card.
        studio.wait_for_selector(".card[title$='-hap.mov'] .pill:has-text('HAP')", timeout=20000)
        studio.keyboard.press("Control+s")
        made = wait(lambda: [a for a in core.api("/api/project")["doc"]["assets"].values() if a.get("path", "").endswith("-hap.mov") and a.get("codec") == "hap"], 10)
        assert made, core.api("/api/project")["doc"]["assets"]
        path = ex / made[0]["path"]
        probe = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-count_frames", "-show_entries", "stream=codec_name,width,height,nb_read_frames", "-of", "csv=p=0", str(path)], capture_output=True, text=True).stdout.strip()
        assert probe == "hap,320,180,30", probe
        # Frame 15 of the copy looks like frame 15 of the original (PSNR).
        psnr = subprocess.run(["ffmpeg", "-hide_banner", "-i", str(path), "-i", str(ex / "assets" / "test.mp4"), "-lavfi", "[0:v]trim=start_frame=15:end_frame=16,setpts=PTS-STARTPTS[a];[1:v]trim=start_frame=15:end_frame=16,setpts=PTS-STARTPTS,format=rgb24[b];[a][b]psnr", "-f", "null", "-"], capture_output=True, text=True).stderr
        val = float(psnr.split("average:")[1].split()[0])
        assert val > 24, psnr[-400:]
        studio.screenshot(path=str(OUT / "02-media.png"))
        print(f"convert: {made[0]['path']} is {probe}; PSNR {val:.1f} dB against the MP4")
        b.close()
finally:
    core.stop()
print("errors:", json.dumps(errors, indent=1))
sys.exit(1 if errors else 0)
