"""More node operators, end to end in Studio's node editor:

* TOPs (Add, Multiply, Subtract, Difference, Over, Reorder, Monochrome, Luma Key, Math, Matte,
  Corner Pin, Resolution, Fit, Layout, Normal Map, Bloom, Analyze, Cache, CHOP to TOP), read back
  through TOP to CHOP;
* Stream Out: a TOP sent as a live stream, pulled back in pixels;
* bridges: OSC out and in, DMX out (Art-Net) and in, UDP, TCP, a serial port (a pseudo-terminal),
  a WebSocket, MIDI out without a device, the show timecode, and an exhibit action;
* DATs on a table; SOPs, MATs and an environment light rendered without errors;
* panel COMPs (knob, XY pad, field, radio buttons) in perform mode.

python3 tests/e2e/nodes_more_flow.py [outdir]
"""
import sys, os, time, json, socket, struct, tempfile, threading, select
from pathlib import Path
from playwright.sync_api import sync_playwright
sys.path.insert(0, str(Path(__file__).parent))
from harness import Core, browser, watch_console

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/oex-nodes-more")
OUT.mkdir(parents=True, exist_ok=True)
EX = Path(tempfile.mkdtemp(prefix="oex-nodesmore-ex-"))


def free_port(kind=socket.SOCK_DGRAM):
    s = socket.socket(socket.AF_INET, kind)
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p


OSC_IN, OSC_OUT, ART_OUT, UDP_IN, UDP_BACK, TCP_PORT, WS_UDP = (free_port() for _ in range(7))
TCP_PORT = free_port(socket.SOCK_STREAM)
master, slave = os.openpty()
SERIAL = os.ttyname(slave)

n = 0
ops = {}


def op(net, type_, name, params=None, inputs=(), family=None, **extra):
    global n
    n += 1
    o = {"id": f"OP{n}", "name": name, "type": type_, "family": family, "x": (len(net) % 7) * 160, "y": (len(net) // 7) * 130,
         "inputs": [ops[i]["id"] for i in inputs], "params": params or {}}
    o.update(extra)
    net.append(o)
    ops[name] = o
    return o


# ---- pictures
pic = []
for t, nm, p, ins in [
    ("constant", "white", {"color": "#ffffff", "alpha": 1}, ()),
    ("constant", "q", {"color": "#ffffff", "alpha": 0.25}, ()),
    ("constant", "h", {"color": "#ffffff", "alpha": 0.5}, ()),
    ("constant", "red", {"color": "#ff0000", "alpha": 1}, ()),
    ("constant", "blue", {"color": "#0000ff", "alpha": 1}, ()),
    ("ramp", "ramp", {"kind": "horizontal", "a": "#000000", "b": "#ffffff"}, ()),
    ("add", "add", {}, ("q", "h")),
    ("multiply", "mul", {}, ("red", "h")),
    ("subtract", "sub", {}, ("white", "q")),
    ("difference", "dif", {}, ("q", "h")),
    ("over", "ovr", {}, ("q", "red")),
    ("reorder", "reo", {"rch": "g", "gch": "r"}, ("red",)),
    ("monochrome", "mono", {}, ("red",)),
    ("lumakey", "key", {"low": 0.5}, ("ramp",)),
    ("mathtop", "math", {"gain": 2}, ("h",)),
    ("matte", "mat", {}, ("red", "blue", "ramp")),
    ("cornerpin", "pin", {"bl": [0.5, 0], "br": [1, 0], "tr": [1, 1], "tl": [0.5, 1]}, ("white",)),
    ("resolution", "res", {"scale": 0.5}, ("white",)),
    ("fit", "fit", {"resw": 16, "resh": 16}, ("white",)),
    ("layout", "lay", {"gap": 0}, ("red", "blue")),
    ("normalmap", "nrm", {}, ("white",)),
    ("bloom", "blm", {"threshold": 0.5}, ("white",)),
    ("analyze", "anl", {"mode": "average"}, ("ramp",)),
    ("cache", "cache", {"length": 3, "index": 2}, ("red",)),
    ("lumablur", "lblur", {}, ("ramp", "ramp")),
    ("streamout", "so", {"name": "NodeOut", "send_omt": False, "fps": 10, "resw": 64, "resh": 36}, ("red",)),
]:
    op(pic, t, nm, p, ins, family="TOP")
op(pic, "pattern", "line", {"shape": "line", "length": 4}, family="CHOP")
op(pic, "choptop", "c2t", {}, ("line",), family="TOP")
reads = {"add": (1, 1), "mul": (1, 1), "sub": (1, 1), "dif": (1, 1), "ovr": (1, 1), "reo": (1, 1), "mono": (1, 1), "key": (4, 1), "math": (1, 1), "mat": (4, 1),
         "pin": (4, 1), "fit": (1, 4), "lay": (2, 1), "nrm": (1, 1), "blm": (1, 1), "anl": (1, 1), "cache": (1, 1), "c2t": (4, 1)}
for name, (w, h) in reads.items():
    op(pic, "topto", f"to_{name}", {"top": name, "across": w, "down": h, "channels": "rgba"}, family="CHOP")
op(pic, "infochop", "inf_res", {"target": "res"}, family="CHOP")
ops["white"]["flags"] = {"display": True}

# ---- bridges
io = []
op(io, "constantchop", "vals", {"name0": "fader", "value0": 0.25, "name1": "g", "value1": 0.5}, family="CHOP")
op(io, "oscoutchop", "oscout", {"host": "127.0.0.1", "port": OSC_OUT, "prefix": "/oex"}, ("vals",), family="CHOP")
op(io, "oscinchop", "oscin", {"prefix": "/deck"}, family="CHOP")
op(io, "oscindat", "osclog", {"prefix": "/deck"}, family="DAT")
op(io, "dmxoutchop", "dmxout", {"host": f"127.0.0.1:{ART_OUT}", "universe": 2, "start": 10}, ("vals",), family="CHOP")
op(io, "dmxinchop", "dmxin", {"universe": 1, "start": 1, "count": 3, "range": "255"}, family="CHOP")
op(io, "udpdat", "udp", {"listen": UDP_IN, "host": "127.0.0.1", "sendport": UDP_BACK, "message": "pong"}, family="DAT")
op(io, "tcpdat", "tcp", {"host": "127.0.0.1", "port": TCP_PORT, "message": "ping"}, family="DAT")
op(io, "serialdat", "serial", {"port": SERIAL, "baud": "9600", "message": "ACK",
                                "script": "function onReceive(line) { exhibit.set('serialLine', line); }"}, family="DAT")
op(io, "websocketdat", "ws", {"url": "", "message": ""}, family="DAT")
op(io, "midioutchop", "midiout", {"mode": "cc", "first": 20}, ("vals",), family="CHOP")
op(io, "timecodechop", "tc", {"to": "00:00:10:00"}, family="CHOP")
op(io, "constantchop", "btn", {"name0": "b", "value0": 0}, family="CHOP")
op(io, "actionchop", "act", {"action": "set", "target": "pressed", "value": "7"}, ("btn",), family="CHOP")

# ---- data
data = []
op(data, "table", "scores", {}, family="DAT", table=[["name", "score"], ["ada", "10"], ["bo", "9"], ["cy", "12"]])
op(data, "sortdat", "sorted", {"column": "score", "descending": True}, ("scores",), family="DAT")
op(data, "transposedat", "flip", {}, ("sorted",), family="DAT")
op(data, "evaluatedat", "eval", {"cells": "equals"}, ("scores",), family="DAT")
op(data, "jsondat", "json", {"path": "items.*.name"}, family="DAT")
op(data, "opfind", "find", {"family": "DAT"}, family="DAT")
op(data, "fifodat", "fifo", {"rows": 3}, ("scores",), family="DAT")

# ---- 3D
geo = []
op(geo, "particlesop", "parts", {"rate": 300, "max": 2000, "turbulence": 1}, family="SOP")
op(geo, "pointmat", "pmat", {"size": 0.05}, family="MAT")
op(geo, "geo", "geo1", {"material": "pmat", "draw": "points"}, ("parts",), family="COMP")
op(geo, "polyhedron", "ico", {"detail": 2}, family="SOP")
op(geo, "subdivide", "sub", {"times": 1}, ("ico",), family="SOP")
op(geo, "toonmat", "toon", {"steps": 3}, family="MAT")
op(geo, "geo", "geo2", {"material": "toon", "t": [1.2, 0, 0]}, ("sub",), family="COMP")
op(geo, "capsule", "cap", {}, family="SOP")
op(geo, "pbrmat", "metal", {"metalness": 1, "roughness": 0.2}, family="MAT")
op(geo, "geo", "geo3", {"material": "metal", "t": [-1.2, 0, 0]}, ("cap",), family="COMP")
op(geo, "ramp", "sky", {"kind": "vertical", "a": "#203040", "b": "#ffd080"}, family="TOP")
op(geo, "envlight", "env", {"map": "sky", "intensity": 1.5, "background": True}, family="COMP")
op(geo, "cam", "cam1", {"t": [0, 0.5, 4]}, family="COMP")
op(geo, "render", "render1", {}, family="TOP", flags={"display": True})
op(geo, "glslmat", "glsl", {}, family="MAT")
op(geo, "lathe", "vase", {}, family="SOP")
op(geo, "geo", "geo4", {"material": "glsl", "t": [0, -1, 0]}, ("vase",), family="COMP")

# ---- panels
panels = []
op(panels, "knob", "knob1", {"label": "Speed", "value": 0.2}, family="COMP")
op(panels, "xypad", "pad", {"label": "Position"}, family="COMP")
op(panels, "field", "fld", {"label": "Title", "text": "Hello"}, family="COMP")
op(panels, "radio", "choice", {"label": "Mode", "options": "Calm, Busy, Wild"}, family="COMP")
op(panels, "constant", "bg", {"color": "#102030"}, family="TOP", flags={"display": True})

doc = {
    "format": "openexhibit", "version": 2, "id": "Xnodes2", "title": "Nodes more", "languages": ["en"], "assets": {},
    "screens": [{"id": "D1", "name": "Main", "width": 1280, "height": 720, "start": "S1", "idleSeconds": 0}],
    "scenes": [{"id": "S1", "name": "Show", "width": 1280, "height": 720, "background": "#000000", "transition": {"type": "cut", "duration": 0}, "layers": []}],
    "variables": [{"name": "pressed", "value": 0}, {"name": "serialLine", "value": ""}], "rules": [], "timelines": [], "devices": [], "audience": {"decks": []},
    "installation": {"template": "Kiosk", "nodes": [{"id": "pc1", "name": "PC"}], "surfaces": [], "viewer": [0, 1.6, 0], "outputs": []},
    "settings": {"idleSeconds": 0, "autoplay": "", "hideCursor": False, "oscPort": OSC_IN, "dmxInput": "artnet", "dmxInputUniverses": "1", "timecode": {"source": "internal", "fps": 25}},
    "plugins": [], "extensions": {},
    "networks": [
        {"id": "NP", "name": "Pictures", "resolution": [64, 36], "ops": pic},
        {"id": "NI", "name": "Bridges", "resolution": [64, 36], "ops": io},
        {"id": "ND", "name": "Data", "resolution": [64, 36], "ops": data},
        {"id": "NG", "name": "Geometry", "resolution": [320, 180], "ops": geo},
        {"id": "NC", "name": "Panels", "resolution": [64, 36], "ops": panels},
    ],
}
(EX / "exhibit.json").write_text(json.dumps(doc))


def osc_packet(addr, value):
    pad = lambda b: b + b"\0" * (4 - len(b) % 4)
    return pad(addr.encode()) + pad(b",f") + struct.pack(">f", value)


def osc_parse(p):
    end = p.index(b"\0")
    addr = p[:end].decode()
    i = (end + 4) & ~3
    tend = p.index(b"\0", i)
    tags = p[i + 1:tend].decode()
    i = (tend + 4) & ~3
    args = []
    for t in tags:
        if t == "f":
            args.append(struct.unpack(">f", p[i:i + 4])[0]); i += 4
        elif t == "i":
            args.append(struct.unpack(">i", p[i:i + 4])[0]); i += 4
    return addr, args


def artnet_packet(universe, data_, seq=1):
    return b"Art-Net\0" + struct.pack("<H", 0x5000) + bytes([0, 14, seq, 0]) + struct.pack("<H", universe) + struct.pack(">H", len(data_)) + bytes(data_)


def udp_listen(port):
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    s.bind(("127.0.0.1", port))
    s.settimeout(0.5)
    return s


def wait(fn, seconds=15, step=0.2):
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


def recv_until(sock, ok, seconds=15):
    end = time.time() + seconds
    last = None
    while time.time() < end:
        try:
            d, _ = sock.recvfrom(4096)
        except socket.timeout:
            continue
        last = d
        if ok(d):
            return d
    raise AssertionError(f"no matching packet; last {last!r:.120}")


# TCP: a server that greets and records what it gets.
tcp_got = []
tcp_srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
tcp_srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
tcp_srv.bind(("127.0.0.1", TCP_PORT))
tcp_srv.listen(2)


def tcp_serve():
    while True:
        try:
            c, _ = tcp_srv.accept()
        except OSError:
            return
        c.sendall(b"hi there\r\n")
        c.settimeout(30)
        buf = b""
        try:
            while True:
                d = c.recv(1024)
                if not d:
                    break
                buf += d
                tcp_got.append(buf)
        except OSError:
            pass


threading.Thread(target=tcp_serve, daemon=True).start()
osc_rx, art_rx, udp_back = udp_listen(OSC_OUT), udp_listen(ART_OUT), udp_listen(UDP_BACK)
tx = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)

errors = []
core = Core(exhibit=EX, mode="serve", port=8895, monitors="1280x720")
close = lambda a, b, tol=0.03: abs(a - b) <= tol
try:
    with sync_playwright() as p:
        b = browser(p)
        page = b.new_page(viewport={"width": 1600, "height": 1000})
        watch_console(page, errors)
        failed = []
        t_start = time.time()
        page.on("response", lambda r: failed.append(f"{r.status} {r.request.method} {r.url} at {time.time() - t_start:.1f}s {r.request.post_data}") if r.status >= 400 else None)
        page.goto(core.url("/studio.html"))
        page.click(".rail button:has-text('Nodes'):not([disabled])", timeout=30000)
        page.wait_for_selector(".nodes-top select", timeout=15000)

        def show(net_id):
            page.select_option(".nodes-top select", net_id)
            time.sleep(1.0)
            if not page.locator(".textport").count():
                page.click(".nodes-top button:has-text('Textport')")

        def tp(code, parse=True):
            page.fill(".textport input.tin", code)
            page.press(".textport input.tin", "Enter")
            time.sleep(0.2)
            txt = page.locator(".tlog > div").last.inner_text().strip()
            if txt.startswith("✗"):
                raise AssertionError(f"{code}: {txt}")
            return json.loads(txt) if parse else txt

        # ---------------------------------------------------------------- pictures
        show("NP")
        time.sleep(2.0)
        names = list(reads)
        got = wait(lambda: (lambda r: r if all(len(v[0]) for v in r.values()) else None)(
            tp("JSON.stringify(Object.fromEntries(%s.map((n) => [n, ['r','g','b','a'].map((c) => op('to_' + n).samples(c))])))" % json.dumps(names))), 20)
        px = lambda nm, i=0: [got[nm][k][i] for k in range(4)]
        print("pictures:", {k: [round(x, 3) for x in px(k)] for k in ("add", "mul", "sub", "dif", "ovr", "reo", "mono", "math", "nrm", "blm", "anl")})
        assert close(px("add")[0], 0.75) and close(px("add")[3], 0.5), px("add")
        assert close(px("mul")[0], 0.5) and close(px("mul")[1], 0), px("mul")
        assert close(px("sub")[0], 0.75), px("sub")
        assert close(px("dif")[0], 0.25), px("dif")
        assert close(px("ovr")[0], 1.0) and close(px("ovr")[1], 0.25), px("ovr")
        assert close(px("reo")[0], 0) and close(px("reo")[1], 1), px("reo")
        assert close(px("mono")[0], 0.2126) and close(px("mono")[2], 0.2126), px("mono")
        assert close(px("math")[0], 1.0) and close(px("math")[3], 0.5), px("math")
        assert [round(got["key"][3][i]) for i in range(4)] == [0, 0, 1, 1], got["key"][3]
        mat_r, mat_b = got["mat"][0], got["mat"][2]
        assert mat_r[0] < 0.25 and mat_b[0] > 0.75 and mat_r[3] > 0.75 and mat_b[3] < 0.25, got["mat"]
        assert [round(x) for x in got["pin"][0]] == [0, 0, 1, 1], got["pin"][0]
        assert [round(x) for x in got["fit"][0]] == [0, 1, 1, 0], got["fit"][0]
        # Red on the left, blue on the right (each fitted into its half, with bars above and below).
        lay_r, lay_b = got["lay"][0], got["lay"][2]
        # Each input fills half its cell's height: half red on the left, half blue on the right.
        assert close(lay_r[0], 0.5, 0.05) and lay_b[0] < 0.02 and close(lay_b[1], 0.5, 0.05) and lay_r[1] < 0.02, got["lay"]
        assert close(px("nrm")[0], 0.5) and close(px("nrm")[1], 0.5) and close(px("nrm")[2], 1.0), px("nrm")
        assert px("blm")[0] > 1.05, px("blm")
        assert close(px("anl")[0], 0.5, 0.05), px("anl")
        assert close(px("cache")[0], 1) and close(px("cache")[2], 0), px("cache")
        assert [round(x, 2) for x in got["c2t"][0]] == [0, 0.33, 0.67, 1], got["c2t"][0]
        assert tp("JSON.stringify([op('inf_res').chan('width'), op('inf_res').chan('height')])") == [32, 18]
        page.screenshot(path=str(OUT / "01-pictures.png"))

        # Stream Out: the red constant as a live stream.
        so_id = ops["so"]["id"]
        wait(lambda: any(s["id"] == f"out:nodes-{so_id}" and s["live"] for s in core.api("/api/video/status")["streams"]), 30)
        frame = page.evaluate("""async (id) => {
          const u = new URL('/ws/video/pull?stream=out:nodes-' + id, location.href); u.protocol = 'ws:';
          return await new Promise((resolve) => {
            const ws = new WebSocket(u); ws.binaryType = 'arraybuffer'; let n = 0;
            const t = setTimeout(() => { ws.close(); resolve(null); }, 15000);
            ws.onmessage = (e) => { if (++n < 2) return; const v = new DataView(e.data); const w = v.getUint32(4, true); const h = v.getUint32(8, true);
              const px = new Uint8Array(e.data, 16); clearTimeout(t); ws.close(); resolve([w, h, px[0], px[1], px[2]]); };
          });
        }""", so_id)
        assert frame and frame[:2] == [64, 36] and frame[2] > 200 and frame[3] < 40, frame
        print("Stream Out:", frame)

        # ---------------------------------------------------------------- bridges
        show("NI")
        page.fill(".textport input.tin", "")
        # OSC out: /oex/fader 0.25 and /oex/g 0.5 arrive here.
        seen = {}
        def osc_both():
            d, _ = osc_rx.recvfrom(4096)
            a, args = osc_parse(d)
            seen[a] = args
            return "/oex/fader" in seen and "/oex/g" in seen
        wait(osc_both, 15, 0)
        assert abs(seen["/oex/fader"][0] - 0.25) < 1e-6 and abs(seen["/oex/g"][0] - 0.5) < 1e-6, seen
        print("OSC out:", seen, f"at {time.time() - t_start:.1f}s")
        # OSC in: a message to the exhibit's OSC port shows in the OSC In CHOP and DAT.
        def osc_in():
            tx.sendto(osc_packet("/deck/fader1", 0.7), ("127.0.0.1", OSC_IN))
            return close(tp("JSON.stringify(op('oscin').chan('fader1'))"), 0.7, 1e-3)
        wait(osc_in, 15, 0.3)
        rows = tp("JSON.stringify(op('osclog').rows)")
        assert any(r[1] == "/deck/fader1" and r[2] == "0.7" for r in rows[1:]), rows
        # DMX out: universe 2 from channel 10: 0.25 → 64, 0.5 → 128.
        d = recv_until(art_rx, lambda d: d[:8] == b"Art-Net\0" and struct.unpack("<H", d[14:16])[0] == 2 and d[18 + 9] > 0)
        assert list(d[18 + 9:18 + 11]) == [64, 128], list(d[18 + 8:18 + 12])
        st = core.api("/api/dmx/status")
        assert any(o["id"] == f"nodes:{ops['dmxout']['id']}" and o["live"] for o in st["outputs"]), st
        print("DMX out:", list(d[18 + 9:18 + 11]))
        # DMX in: Art-Net to this computer, universe 1.
        def dmx_in():
            tx.sendto(artnet_packet(1, [255, 51, 0] + [0] * 509), ("127.0.0.1", 6454))
            return tp("JSON.stringify([op('dmxin').chan('ch1'), op('dmxin').chan('ch2')])") == [255, 51]
        wait(dmx_in, 15, 0.3)
        print("DMX in: ok")
        # UDP: a datagram in, and the Send button sends "pong" back.
        def udp_in():
            tx.sendto(b"hello-udp", ("127.0.0.1", UDP_IN))
            return any(r[1] == "in" and r[2] == "hello-udp" for r in tp("JSON.stringify(op('udp').rows)")[1:])
        wait(udp_in, 15, 0.3)
        tp("op('udp').send('pong'); 1", parse=False)
        dd = recv_until(udp_back, lambda d: d == b"pong")
        print("UDP in and out:", dd)
        # TCP: the server's greeting arrives; send "ping" (CR LF by default).
        wait(lambda: any(r[1] == "in" and r[2] == "hi there" for r in tp("JSON.stringify(op('tcp').rows)")[1:]), 15)
        tp("op('tcp').send('ping'); 1", parse=False)
        wait(lambda: any(b"ping\r\n" in g for g in tcp_got), 10)
        print("TCP: ok")
        # Serial (a pseudo-terminal): a line in calls onReceive, which sets a variable; ACK goes out.
        def serial_in():
            os.write(master, b"temp 21.5\n")
            return core.api("/api/session")["vars"].get("serialLine") == "temp 21.5"
        wait(serial_in, 20, 0.5)
        tp("op('serial').send('ACK'); 1", parse=False)
        def serial_out():
            r, _, _ = select.select([master], [], [], 0.5)
            return r and b"ACK\n" in os.read(master, 1024)
        wait(serial_out, 10, 0)
        print("serial: ok")
        # WebSocket DAT: to the core's UDP bridge, so a datagram comes back as a message.
        tp(f"op('ws').par.url = 'ws://' + location.host + '/ws/io/udp?port={WS_UDP}'; 1", parse=False)
        def ws_in():
            tx.sendto(b"via-ws", ("127.0.0.1", WS_UDP))
            return any('"text":"via-ws"' in r[2] for r in tp("JSON.stringify(op('ws').rows)")[1:])
        wait(ws_in, 15, 0.4)
        print("WebSocket: ok")
        # MIDI out without a device: the core says so instead of failing silently.
        midi = core.api("/api/io/midi")
        assert midi["outputs"] == [] or isinstance(midi["outputs"], list), midi
        tile_err = page.locator(f".tile[data-op={ops['midiout']['id']}] .tile-err")
        wait(lambda: "MIDI" in (tile_err.get_attribute("title") or ""), 10)
        print("MIDI out without a device:", tile_err.get_attribute("title"))
        # Timecode: Play runs the internal timecode; Locate jumps.
        tp("op('tc').pulse('play'); 1", parse=False)
        wait(lambda: tp("JSON.stringify(op('tc').chan('running'))") == 1, 10)
        tp("op('tc').pulse('locate'); 1", parse=False)
        wait(lambda: 10 <= tp("JSON.stringify(op('tc').chan('seconds'))") < 13, 10)
        assert core.api("/api/timecode")["running"] is True
        print("timecode:", tp("JSON.stringify([op('tc').chan('minutes'), op('tc').chan('secs')])"))
        # Exhibit action: the button goes on → variable pressed = 7.
        tp("op('btn').par.value0 = 1; 1", parse=False)
        wait(lambda: core.api("/api/session")["vars"].get("pressed") == 7, 10)
        print("exhibit action: ok")
        page.screenshot(path=str(OUT / "02-bridges.png"))

        # ---------------------------------------------------------------- data
        show("ND")
        assert tp("JSON.stringify(op('sorted').rows)") == [["name", "score"], ["cy", "12"], ["ada", "10"], ["bo", "9"]]
        assert tp("JSON.stringify(op('flip').rows[0])") == ["name", "cy", "ada", "bo"]
        assert tp("JSON.stringify(op('json').rows)") == [["a"], ["b"]]
        assert ["scores", "sorted", "flip", "eval", "json", "find", "fifo"] == [r[0] for r in tp("JSON.stringify(op('find').rows)")[1:]]
        tp("op('fifo').appendRow(['x', 1]); op('fifo').append('y'); 1", parse=False)
        time.sleep(0.3)
        assert tp("JSON.stringify(op('fifo').rows)") == [["x", "1"], ["y"]]
        page.screenshot(path=str(OUT / "03-data.png"))

        # ---------------------------------------------------------------- 3D
        show("NG")
        time.sleep(3.0)
        page.click(".net-pane", position={"x": 700, "y": 700})
        page.keyboard.press("h")
        time.sleep(1.5)
        page.screenshot(path=str(OUT / "04-geometry.png"))
        errs = [page.locator(".tile-err:visible").nth(i).get_attribute("title") for i in range(page.locator(".tile-err:visible").count())]
        assert not errs, errs
        render = tp("JSON.stringify([op('render1').width, op('render1').height])")
        assert render == [320, 180], render
        assert tp("JSON.stringify(op('env').chan('ready'))") == 1

        # ---------------------------------------------------------------- panels
        show("NC")
        page.click("button:has-text('▶ Perform')")
        page.wait_for_selector(".perform .knob")
        assert page.locator(".perform .xypad").count() == 1
        assert page.locator(".perform input[type=text]").input_value() == "Hello"
        page.click(".perform button:has-text('Busy')")
        box = page.locator(".perform .xypad").bounding_box()
        page.mouse.click(box["x"] + box["width"] * 0.75, box["y"] + box["height"] * 0.25)
        page.locator(".perform input[type=text]").fill("Welcome")
        time.sleep(0.5)
        # The panel shows the new values (they come back from the core as live values).
        wait(lambda: "blue" in (page.locator(".perform button:has-text('Busy')").get_attribute("class") or ""), 5)
        wait(lambda: "0.75" in page.locator(".perform .col:has(.xypad)").inner_text(), 5)
        page.screenshot(path=str(OUT / "05-panels.png"))
        page.keyboard.press("Escape")
        time.sleep(0.5)
        if not page.locator(".textport").count():
            page.click(".nodes-top button:has-text('Textport')")
        got = tp("JSON.stringify([op('choice').chan('v1'), op('pad').chan('x'), op('pad').chan('y'), op('fld').text])")
        assert got[0] == 1 and close(got[1], 0.75, 0.05) and close(got[2], 0.75, 0.05) and got[3] == "Welcome", got
        print("panels:", got)
        print("failed requests:", failed)
        b.close()
finally:
    core.stop()
    tcp_srv.close()
print("errors:", json.dumps(errors, indent=1))
sys.exit(1 if errors else 0)
