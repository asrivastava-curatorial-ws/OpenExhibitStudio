"""Live video in and out: an output stream of a screen sent by the Runner's main window to the
core and on by OMT (read back by a raw OMT client and by the core's own receiver), a second one
sent upside down, a WebRTC publisher (WHIP) received as a stream, a WebRTC player (WHEP) watching
the output stream, and the Studio's Streams dialog.

python3 tests/e2e/video_flow.py [outdir]
"""
import sys, time, json, socket, struct, tempfile
from pathlib import Path
from playwright.sync_api import sync_playwright
sys.path.insert(0, str(Path(__file__).parent))
from harness import Core, browser, watch_console

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/oex-video")
OUT.mkdir(parents=True, exist_ok=True)
EX = Path(tempfile.mkdtemp(prefix="oex-video-ex-"))

doc = {
    "format": "openexhibit", "version": 2, "id": "Xvideo", "title": "Video", "languages": ["en"], "assets": {},
    "screens": [{"id": "D1", "name": "Main", "width": 1280, "height": 720, "start": "S1", "idleSeconds": 0}],
    "scenes": [{"id": "S1", "name": "Red", "width": 1280, "height": 720, "background": "#d03020", "transition": {"type": "cut", "duration": 0},
                "layers": [{"id": "L1", "type": "shape", "name": "Top band", "x": 0, "y": 0, "w": 1280, "h": 200, "rotation": 0, "opacity": 1, "visible": True, "locked": False, "props": {"shape": "rect", "fill": "#2050e0"}}]}],
    "variables": [], "rules": [], "timelines": [], "devices": [], "audience": {"decks": []},
    "installation": {"template": "Kiosk", "nodes": [{"id": "pc1", "name": "PC"}], "surfaces": [], "viewer": [0, 1.6, 0],
                     "outputs": [{"id": "O1", "name": "Monitor", "node": "pc1", "kind": "touch", "display": {"monitor": "", "index": 0, "region": []}, "resolution": [1280, 720], "rotation": 0, "flipX": False, "flipY": False,
                                  "source": {"type": "screen", "screen": "D1", "view": [0, 0, 1, 1]}, "warp": {"corners": [[0, 0], [1, 0], [1, 1], [0, 1]], "grid": {"cols": 2, "rows": 2, "offsets": [[0, 0]] * 4}},
                                  "blend": {"mode": "off", "group": "", "stack": "", "edges": [0, 0, 0, 0], "feather": 1, "curve": 2, "gamma": 2.2}, "masks": [], "color": {"brightness": 0, "contrast": 1, "saturation": 1, "gamma": 1, "gain": [1, 1, 1], "blackLift": 0}, "touch": True, "audio": True}]},
    "settings": {"idleSeconds": 0, "autoplay": "", "hideCursor": False}, "plugins": [], "extensions": {},
    "streams": [{"id": "ST1", "name": "Test out", "on": True, "source": {"type": "screen", "screen": "D1"}, "width": 640, "height": 360, "fps": 15, "send": ["omt"]},
                {"id": "ST2", "name": "Test flip", "on": True, "source": {"type": "screen", "screen": "D1"}, "width": 320, "height": 180, "fps": 10, "send": [], "flip": True}],
}
(EX / "exhibit.json").write_text(json.dumps(doc))


def omt_frame(xml):
    data = xml.encode()
    return struct.pack("<BBqHi", 1, 1, 0, 0, len(data)) + data


def read_exact(s, n):
    b = b""
    while len(b) < n:
        c = s.recv(n - len(b))
        if not c:
            raise RuntimeError("closed")
        b += c
    return b


def omt_video_header(port):
    """A raw OMT client: subscribe to video, return the first video frame's codec and size."""
    s = socket.create_connection(("127.0.0.1", port), timeout=5)
    s.sendall(omt_frame('<OMTSubscribe Video="true" />'))
    for _ in range(50):
        h = read_exact(s, 16)
        ver, kind, ts, meta, length = struct.unpack("<BBqHi", h)
        data = read_exact(s, length)
        if kind == 2:
            codec, w, hh = struct.unpack("<iii", data[:12])
            s.close()
            return codec, w, hh, length
    s.close()
    raise RuntimeError("no video frame")


PULL = """async (id) => {
  const u = new URL('/ws/video/pull?stream=' + encodeURIComponent(id), location.href); u.protocol = 'ws:';
  return await new Promise((resolve) => {
    const ws = new WebSocket(u); ws.binaryType = 'arraybuffer';
    const t = setTimeout(() => { ws.close(); resolve(null); }, 15000);
    ws.onmessage = (e) => {
      const v = new DataView(e.data); const w = v.getUint32(4, true), h = v.getUint32(8, true);
      const px = new Uint8Array(e.data, 16);
      const at = (y) => { const i = (y * w + (w >> 1)) * 4; return [px[i], px[i + 1], px[i + 2], px[i + 3]]; };
      clearTimeout(t); ws.close(); resolve({ w, h, px: at(h >> 1), top: at(h >> 3), bottom: at(h - 1 - (h >> 3)) });
    };
  });
}"""

PUBLISH = """async (key) => {
  const c = document.createElement('canvas'); c.width = 320; c.height = 240;
  const g = c.getContext('2d');
  const paint = () => { g.fillStyle = '#20c040'; g.fillRect(0, 0, 320, 240); g.fillStyle = '#ffffff'; g.fillRect(10 + (Date.now() / 20) % 200, 10, 20, 20); requestAnimationFrame(paint); };
  paint();
  const stream = c.captureStream(15);
  const pc = new RTCPeerConnection();
  pc.addTransceiver(stream.getVideoTracks()[0], { direction: 'sendonly', streams: [stream] });
  await pc.setLocalDescription(await pc.createOffer());
  await new Promise((r) => { if (pc.iceGatheringState === 'complete') r(); pc.onicegatheringstatechange = () => pc.iceGatheringState === 'complete' && r(); setTimeout(r, 3000); });
  const res = await fetch('/whip/testcam', { method: 'POST', headers: { 'Content-Type': 'application/sdp', Authorization: 'Bearer ' + key }, body: pc.localDescription.sdp });
  if (res.status !== 201) return 'HTTP ' + res.status + ' ' + await res.text();
  window.__pub = pc;
  await pc.setRemoteDescription({ type: 'answer', sdp: await res.text() });
  return res.headers.get('location');
}"""

WATCH = """async (key) => {
  const pc = new RTCPeerConnection();
  pc.addTransceiver('video', { direction: 'recvonly' });
  await pc.setLocalDescription(await pc.createOffer());
  await new Promise((r) => { if (pc.iceGatheringState === 'complete') r(); pc.onicegatheringstatechange = () => pc.iceGatheringState === 'complete' && r(); setTimeout(r, 3000); });
  const got = new Promise((resolve) => { pc.ontrack = (e) => resolve(e.streams[0] || new MediaStream([e.track])); });
  const res = await fetch('/whep/' + encodeURIComponent('Test out'), { method: 'POST', headers: { 'Content-Type': 'application/sdp', Authorization: 'Bearer ' + key }, body: pc.localDescription.sdp });
  if (res.status !== 201) return 'HTTP ' + res.status + ' ' + await res.text();
  await pc.setRemoteDescription({ type: 'answer', sdp: await res.text() });
  const v = document.createElement('video'); v.muted = true; v.playsInline = true; v.srcObject = await got; await v.play();
  for (let i = 0; i < 100 && !v.videoWidth; i++) await new Promise((r) => setTimeout(r, 100));
  await new Promise((r) => setTimeout(r, 1500));
  const c = document.createElement('canvas'); c.width = v.videoWidth; c.height = v.videoHeight;
  const g = c.getContext('2d'); g.drawImage(v, 0, 0);
  const p = g.getImageData(c.width >> 1, c.height >> 1, 1, 1).data;
  window.__watch = pc;
  return { w: v.videoWidth, h: v.videoHeight, px: [p[0], p[1], p[2]] };
}"""

errors = []
core = Core(exhibit=EX, mode="serve", port=8860, monitors="1280x720")
try:
    with sync_playwright() as p:
        b = browser(p, args=["--disable-features=WebRtcHideLocalIpsWithMdns"])
        runner = b.new_page(viewport={"width": 1280, "height": 720})
        watch_console(runner, errors)
        runner.goto(core.url("/runner.html?w=out-0"))
        # The main window sends the output stream; the core sends it on by OMT.
        live = None
        for _ in range(40):
            st = core.api("/api/video/status")
            live = next((s for s in st["streams"] if s["id"] == "out:ST1" and s["live"]), None)
            if live:
                break
            time.sleep(0.5)
        assert live and live["size"] == [640, 360], core.api("/api/video/status")
        assert st["gateway"], st
        omt = next(b_ for b_ in st["backends"] if b_["id"] == "omt")
        assert omt["problem"] == "", omt
        port = None
        for cand in range(6400, 6420):
            try:
                socket.create_connection(("127.0.0.1", cand), timeout=0.5).close()
                port = cand
                break
            except OSError:
                pass
        assert port, "OMT sender listening"
        codec, w, h, length = omt_video_header(port)
        assert codec == 0x31584D56 and (w, h) == (640, 360), (hex(codec), w, h)
        assert length < 640 * 360 * 4 // 2, f"compressed ({length} bytes)"
        # The core's OMT receiver reads it back (by address) into a stream any page can show.
        got = runner.evaluate(PULL, f"omt:omt://127.0.0.1:{port}")
        assert got and (got["w"], got["h"]) == (640, 360), got
        r, g, bl, a = got["px"]
        assert r > 150 and g < 110 and bl < 90 and a == 255, got
        r, g, bl, a = got["top"]
        assert bl > 170 and r < 80, got
        print("OMT out and in:", got)
        # The second stream is sent upside down: the band is at the bottom.
        flip = runner.evaluate(PULL, "out:ST2")
        assert flip and (flip["w"], flip["h"]) == (320, 180), flip
        assert flip["top"][0] > 150 and flip["top"][2] < 90, flip
        assert flip["bottom"][2] > 170 and flip["bottom"][0] < 80, flip
        print("Flipped:", flip)

        # WebRTC: a publisher page sends by WHIP; the picture becomes the stream webrtc:testcam.
        key = core.api("/api/video/key")["key"]
        pub = b.new_page(viewport={"width": 800, "height": 600})
        watch_console(pub, errors)
        pub.on("response", lambda r: errors.append(f"http {r.status}: {r.url}") if r.status == 404 else None)
        runner.on("response", lambda r: errors.append(f"http {r.status}: {r.url}") if r.status == 404 else None)
        pub.goto(core.url("/api/info"))
        loc = pub.evaluate(PUBLISH, key)
        assert loc and loc.startswith("/whip/testcam/"), loc
        cam = None
        for _ in range(40):
            cam = next((s for s in core.api("/api/video/status")["streams"] if s["id"] == "webrtc:testcam" and s["live"]), None)
            if cam and cam["frames"] > 5:
                break
            time.sleep(0.5)
        assert cam and cam["size"] == [320, 240], core.api("/api/video/status")
        got = runner.evaluate(PULL, "webrtc:testcam")
        r, g, bl, _ = got["px"]
        assert g > 150 and r < 90 and bl < 110, got
        print("WHIP in:", got)
        srcs = core.api("/api/video/sources")["sources"]
        assert any(s["id"] == "webrtc:testcam" for s in srcs) and any(s["id"] == "out:ST1" for s in srcs), srcs

        # WHEP: a player watches the output stream.
        seen = pub.evaluate(WATCH, key)
        assert isinstance(seen, dict) and seen["w"] == 640 and seen["h"] == 360, seen
        r, g, bl = seen["px"]
        assert r > 150 and g < 110 and bl < 90, seen
        print("WHEP out:", seen)
        # Without the key: refused.
        bad = pub.evaluate("async () => (await fetch('/whip/x', { method: 'POST', headers: { 'Content-Type': 'application/sdp' }, body: 'v=0' })).status")
        assert bad == 401, bad
        runner.screenshot(path=str(OUT / "01-runner.png"))

        # The Studio's Streams dialog: both streams, their state, protocols this system lacks.
        studio = b.new_page(viewport={"width": 1400, "height": 900})
        watch_console(studio, errors)
        studio.goto(core.url("/studio.html"))
        studio.click(".rail button:has-text('Mixer'):not([disabled])", timeout=30000)
        studio.click("text=Create a composition")
        studio.click(".browser .tabs button:has-text('Sources')")
        studio.click("button:has-text('Streams…')")
        rows = studio.locator(".modal .stream-row")
        rows.first.wait_for(timeout=10000)
        assert rows.count() == 2, rows.count()
        assert rows.nth(1).locator("label:has-text('Flip') input").is_checked()
        assert not rows.nth(0).locator("label:has-text('Flip') input").is_checked()
        studio.wait_for_selector(".modal .stream-row .pill.green:has-text('640×360')", timeout=15000)
        assert studio.locator(".modal label[title='Spout works in the Windows app']").count() == 2
        assert studio.locator(".modal label[title='Syphon works in the macOS app']").count() == 2
        studio.screenshot(path=str(OUT / "02-streams-dialog.png"))
        b.close()
finally:
    core.stop()
errors = [e for e in errors if "401" not in e]
print("errors:", json.dumps(errors, indent=1))
sys.exit(1 if errors else 0)
