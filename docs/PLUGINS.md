# Plug-ins, web interactives, external apps and the HTTP API

Exhibits can be extended in four ways. All of them are declared in **Publish → Plug-ins and
apps** and travel with the exhibit (except external programs, which are installed on each
computer).

## 1. Plug-in layers (JavaScript)

A plug-in layer is an ES module that draws into a canvas. The canvas becomes a layer like any
other: it can be moved, animated, shown on any output, warped, blended and projection-mapped.

1. Media → add your `.js` file (kind *code*).
2. Publish → ＋ Plug-in layer → choose the file.
3. Screens → Add layer → Plug-in → choose the plug-in; *Settings (JSON)* is passed as `config`.

```js
// ripple.js — a plug-in layer
export function create(api) {
  // api.canvas      the canvas to draw into (api.width × api.height pixels)
  // api.config      the layer's Settings (JSON)
  // api.vars()      current variables, e.g. api.vars().score
  // api.emit(name, value)   raise a custom event: interactions "When event <name>"
  // api.assetUrl(id)        address of an exhibit file (pictures, data, models)
  const g = api.canvas.getContext('2d');
  const drops = [];
  return {
    // Called every frame. channels = hardware input values, lang = current language,
    // editing = true in Studio's editor (draw a still preview, do not emit events).
    update({ t, dt, vars, channels, lang, editing }) {
      g.fillStyle = api.config.background ?? '#0d1117';
      g.fillRect(0, 0, api.width, api.height);
      for (const d of drops) {
        d.r += dt * 120;
        g.strokeStyle = `rgba(88,166,255,${Math.max(0, 1 - d.r / 300)})`;
        g.beginPath(); g.arc(d.x, d.y, d.r, 0, Math.PI * 2); g.stroke();
      }
    },
    // Touches and clicks in layer pixels: type is down, move, up or cancel.
    pointer(e) {
      if (e.type === 'down') { drops.push({ x: e.x, y: e.y, r: 0 }); api.emit('ripple', drops.length); }
    },
    dispose() {},
  };
}
```

Plug-ins run inside the exhibit's pages with the same rights as the exhibit: only use code you
trust. A plug-in that throws shows its error on the layer instead of stopping the exhibit.

## 2. Web interactives (HTML5)

Local HTML5 simulations — PhET, your own pages, exported Construct or Scratch projects — play in
a frame over the layer's rectangle.

1. Media → add the folder (it must contain `index.html`) or a single HTML file.
2. Screens → Add layer → Web interactive → choose it; set the start page and zoom.

They run offline from the exhibit folder. A web interactive is a separate page on top of the
output, so it cannot be warped, blended, masked or projection-mapped: use it on monitors and
touchscreens. To react to it in OpenExhibit, let the page call the HTTP API below (it is served
by the same computer).

## 3. External apps (Godot, Unity, anything)

Publish → ＋ External app: the program and its arguments (one per line). `{port}` in an argument becomes
the OpenExhibit port. Install the program at the same path on every computer that starts it; a
relative path with a folder (`games/quiz.x86_64`) is looked up inside the exhibit folder.

Two ways to start it:

* the action **Start an app** in an interaction (runs on the main computer); a second start
  while it is still running does nothing;
* an **output that shows the app** (Installation → output → *Shows: External app*): the computer
  of that output starts it while its outputs are shown, leaves that display to it (no
  OpenExhibit window covers it) and stops it when the outputs close or the exhibit changes.

The app's environment:

| Variable | Value |
|---|---|
| `OPENEXHIBIT_URL` | `http://127.0.0.1:8790` (this computer's core) |
| `OPENEXHIBIT_TOKEN` | the key for the HTTP API (header `x-oex-token`) |
| `OPENEXHIBIT_OUTPUT` | output id (apps started by an output) |
| `OPENEXHIBIT_DISPLAY` | `x,y,width,height` of the display or region to cover, in desktop pixels |

Apps are stopped when the Runner quits. An app that starts other programs should stop them
itself when it exits.

Godot example (GDScript) — place the window and send an event:

```gdscript
func _ready():
    var r = OS.get_environment("OPENEXHIBIT_DISPLAY").split(",")
    if r.size() == 4:
        get_window().position = Vector2i(int(r[0]), int(r[1]))
        get_window().size = Vector2i(int(r[2]), int(r[3]))
        get_window().borderless = true

func send_event(name: String, value) -> void:
    var http := HTTPRequest.new()
    add_child(http)
    var body := JSON.stringify({"kind": "event", "source": name, "value": value})
    http.request(OS.get_environment("OPENEXHIBIT_URL") + "/api/session/event",
        ["content-type: application/json", "x-oex-token: " + OS.get_environment("OPENEXHIBIT_TOKEN")],
        HTTPClient.METHOD_POST, body)
```

## 4. HTTP and WebSocket API

Every OpenExhibit computer serves its pages and API on port 8790 (or the next free port).
Requests need the key in the header `x-oex-token` (apps get it as `OPENEXHIBIT_TOKEN`; pages
opened by OpenExhibit carry it as a cookie). JSON in, JSON out.

| Call | What it does |
|---|---|
| `GET /api/session` | current state: scene per screen, variables, timelines, visit |
| `POST /api/session/event` `{kind, source, screen?, value?}` | raise an event, e.g. `{"kind":"event","source":"goal","value":3}` (custom event *goal*), `{"kind":"press","source":"<layer id>"}`, `{"kind":"key","source":"ArrowRight"}` |
| `POST /api/session/actions` `{actions: [Action]}` | run actions directly, e.g. `[{"type":"goto","scene":"S1"}]`, `[{"type":"set","var":"score","value":{"value":10}}]` ([FORMAT.md](FORMAT.md) lists every action) |
| `POST /api/session/reset` | start a new visit |
| `POST /api/hw/virtual` `{channel, value}` | pretend a hardware input |
| `GET /api/hw` | devices, channel values, armed or not |
| `GET /api/aud/info` (no key needed) | live audience session: code, title |
| `GET /api/log` | the Runner's log |

`ws://<computer>:8790/ws/live` (with the key as `?token=` or the header) streams JSON messages:
`hello` (everything, on connect), `state` (after every change), `trace` (every event: kind,
source, value), `ch` (hardware input values), `hw` (device status), `aud` (live audience),
`cmd` (sounds, booth, patterns), `log`. Send `{"t":"ev","kind":"event","source":"goal","value":1}`
to raise events.

Python example:

```python
import json, os, urllib.request
url, token = os.environ.get("OPENEXHIBIT_URL", "http://127.0.0.1:8790"), os.environ["OPENEXHIBIT_TOKEN"]
def event(name, value=None):
    req = urllib.request.Request(url + "/api/session/event", method="POST",
        data=json.dumps({"kind": "event", "source": name, "value": value}).encode(),
        headers={"content-type": "application/json", "x-oex-token": token})
    return json.load(urllib.request.urlopen(req))
event("goal", 3)
```

For apps not started by OpenExhibit, the key of a computer is only available to programs it
starts; use the OSC, TCP or UDP hardware transports instead ([HARDWARE.md](HARDWARE.md)) — a
device with a channel per value is often simpler anyway.
