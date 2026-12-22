# Plug-ins, web interactives, external apps and the HTTP API

Exhibits can be extended in five ways:

0. **Plug-in packages** (2.0): folders of JavaScript (and ISF shaders) that add layers, mixer
   effects and sources, node operators, actions, background services, and Studio workspaces and
   commands — made, edited, installed and shared in Studio's **Plug-ins** workspace.
1. **Plug-in layers**: a single JavaScript module that draws a layer.
2. **Web interactives**: local HTML5 simulations.
3. **External apps**: Godot, Unity or any program.
4. **The HTTP and WebSocket API**, for programs that talk to an exhibit.

Ways 1–3 are declared in **Publish → Plug-ins and apps** and travel with the exhibit (except
external programs, which are installed on each computer).

## 0. Plug-in packages

### Making one

**Plug-ins ▸ New plug-in…** asks for a name and creates a working example on this computer: an
analogue clock layer, a star-field mixer source, a scan-line effect (ISF), a *Time of Day* node
operator, an action that stamps the time into a variable, a background service that keeps the
variable `hour` up to date, a *Notes* workspace and a command. Choose the plug-in to see what it
adds and its files; edit a file and **Save and reload** (Ctrl+S). Files can also be edited in any
editor (the folder is shown under the list) — then press **Reload**.

**Install…** takes a `.oexplugin` file (a ZIP of the plug-in folder) and shows its SHA-256, to
compare with what its maker published; **Install a folder…** a folder with `plugin.json` (handy
while writing one elsewhere). **Export…** makes a `.oexplugin` to share; the same files always
make the same file, so its SHA-256 names its contents. Plug-ins are code running in the exhibit:
install only ones you trust (their permissions, below, say what they mean to use).

### Catalogues

**Plug-ins ▸ Catalogue** lists plug-ins from catalogues: the examples that come with OpenExhibit
(*Clock and date*, *Countdown*, *News ticker*, *Opening hours*, *Visitor tally*), and any others
added with **Catalogues…** — a `catalogue.json` on a web server (`https://…/catalogue.json`) or in a
folder (its full path). Each plug-in shows its version, what it asks to do and its SHA-256;
**Install…** shows its permissions first. When a catalogue has a newer version of an installed
plug-in, **Update** (or **Update all**) installs it; an update that asks for more permissions asks
again first.

Every package is checked before anything is installed: its SHA-256 must be the one in the
catalogue, it must be the plug-in and version the catalogue says, and it may ask for no more
permissions than the catalogue lists. A package that fails is not installed.

To publish plug-ins, put a `catalogue.json` and the packages in one folder (on a web server or a
shared drive):

```json
{
  "name": "Our museum's plug-ins",
  "plugins": [
    { "id": "lamp-tools", "name": "Lamp tools", "version": "1.1.0", "description": "…", "author": "…",
      "license": "GPL-3.0-or-later", "api": 1, "permissions": ["network", "storage", "variables"],
      "url": "lamp-tools-1.1.0.oexplugin", "sha256": "…64 hex digits…" }
  ]
}
```

**Catalogue entry…** (on a plug-in) writes the entry for its version, with the SHA-256 of what
**Export…** makes: export, put the file next to `catalogue.json` under the name in `url`, and add
the entry. `url` may also be a full address. The examples are made the same way, from
`plugin-catalogue/` by `node scripts/make-plugin-catalogue.mjs`.

### Where plug-ins live

* **On this computer**: the data folder's `plugins/<id>/` (shown in the workspace). Studio
  offers what they add in every exhibit.
* **In the exhibit**: the exhibit folder's `plugins/<id>/`. As soon as an exhibit uses something
  a plug-in adds (a layer, an effect, a source, a node operator, an action), Studio copies the
  plug-in into the exhibit, so exhibit packages, *Save as* and the Runners of other computers have
  it. Saving a file in Studio's editor updates the exhibit's copy too; after editing elsewhere or
  installing a newer version, press **Update the exhibit's copy**. **Take out of this exhibit**
  removes the copy.

The exhibit's copy is what plays; Runners only ever load the exhibit's copies.

### plugin.json

```json
{
  "id": "museum-tools",
  "name": "Museum tools",
  "version": "1.0.0",
  "description": "What it adds, in a sentence.",
  "author": "Your name",
  "license": "GPL-3.0-or-later",
  "api": 1,
  "main": "main.js",
  "studio": "studio.js",
  "shaders": ["shaders/scanlines.fs"],
  "permissions": ["variables", "storage"],
  "settings": [
    { "key": "city", "label": "City", "type": "text", "default": "Riverton" },
    { "key": "key", "label": "API key", "type": "secret" }
  ]
}
```

* `id`: 2–48 lower-case letters, digits and hyphens. It names the folder and prefixes everything
  the plug-in adds, so two plug-ins never collide.
* `main`: an ES module loaded wherever the exhibit plays (Studio and every Runner).
* `studio`: an ES module loaded only in Studio (workspaces, commands).
* `shaders`: ISF files; each becomes a mixer **effect** (it has an `inputImage` input) or
  **source**, named after the file.
* `api`: the plug-in API version written for (this release offers 1).
* `permissions`: what it means to use (below). A plug-in that lists none may use everything; one in
  a catalogue must list them (an empty list is fine).
* `settings`: what is set on each computer in **Plug-ins ▸ Settings** (below).

### Permissions

| Permission | Lets it |
|---|---|
| `variables` | change the exhibit's variables (`oex.set`, `ctx.set` in actions and services) |
| `actions` | run actions (`oex.act`, `ctx.act`): go to scenes, play media, send to hardware, call web addresses … |
| `network` | reach web addresses through this computer (`oex.fetch`) |
| `storage` | keep its own data on this computer (`oex.storage`) |
| `exhibit` | change the exhibit in Studio (`oex.studio.update`, `oex.studio.setData`) |

Reading variables, raising and hearing events, drawing layers, sources and effects, node operators
and Studio workspaces and commands need no permission. Calling something it did not ask for throws
an error saying which permission is missing; the computer also refuses its web requests and
storage. Permissions decide which parts of OpenExhibit's plug-in API a plug-in gets — they do not
make a plug-in safe to run: it is code running in the exhibit, so install only ones you trust.

### Settings

`settings` lists what each computer sets: `key` (letters, digits, - and _), `label`, `type` —
`text`, `longtext`, `number` (with `min`, `max`, `step`), `bool`, `select` (with `options`:
`[value, label]` pairs), `color` or `secret` (shown as dots in Studio) — and `default` and `help`.
They are kept on the computer (`plugin-settings.json` in its data folder, readable only by its
user), not in the exhibit, so a key or an address can differ from one computer to the next.
`oex.settings` has them when the plug-in starts; saving them in Studio starts the plug-in again.

A module exports `activate(oex)` (and may export `deactivate()`); modules can import their own
other files with relative paths.

### The `oex` object

| | |
|---|---|
| `oex.id`, `oex.version`, `oex.apiVersion` | the plug-in |
| `oex.settings` | its settings on this computer |
| `oex.may(permission)` | whether it asked for a permission |
| `await oex.fetch(url, { method, headers, body })` | a web request made by this computer (`network`); the answer has `status`, `ok`, `type`, `text()`, `json()`, `bytes()`. Any address works (no cross-origin limits); this computer's secrets are not filled in |
| `oex.storage.get(key)`, `await oex.storage.set(key, value)`, `await oex.storage.remove(key)`, `oex.storage.all()` | its own small store on this computer (`storage`, at most 1 MB), loaded before it starts |
| `oex.url(path)`, `await oex.fetchText(path)` | the plug-in's own files |
| `oex.three` | three.js (the same copy OpenExhibit uses) |
| `oex.vars()`, `oex.set(name, value)` | the exhibit's variables (changing them: `variables`) |
| `oex.emit(name, value)` | raise a custom event (interactions: *When event …*) |
| `oex.act(actions)` | run actions (`actions`; FORMAT.md lists them), e.g. `[{ type: 'goto', scene: 'S2' }]` |
| `oex.on((name, value) => …)` | custom events as they happen (returns a function that stops listening) |
| `oex.log(...)` | the browser console, prefixed with the plug-in's id |

**Layers** — `oex.layers.register({ type, label, icon, size: [w, h], help, fields, defaults, create(api) })`.
They appear in Screens ▸ Add layer ▸ Plug-ins and are moved, animated, mapped, warped and blended
like any layer. `fields` are shown in the inspector, with the same kinds as built-in layers
(`text`, `longtext`, `number`, `range`, `color`, `bool`, `select` with `options: [[value, label]]`,
`asset` with `assetKind`, `var`, `channel` …). `create(api)` gets `api.canvas` (draw into it),
`api.width`, `api.height`, `api.config` (the fields' values, kept up to date), `api.vars()`,
`api.emit(name, value)`, `api.assetUrl(id)` and `api.url(path)`; it returns
`{ update({ t, dt, vars, channels, lang, editing, config }), pointer(e), dispose() }`. `editing`
is true in Studio's editor (draw a still, do not emit events). A layer that throws shows its
error instead of stopping the exhibit.

**Mixer effects and sources** — ISF files listed in `shaders`, or
`await oex.effects.register({ id, name, isf | file })` and
`await oex.sources.register({ id, name, isf | file })`; or a source drawn with the canvas:
`oex.sources.register({ id, name, params: [{ key, label, kind: 'float' | 'int' | 'bool' | 'color', min, max, default }], canvas(ctx, w, h, params, time) })`.
They are listed in the mixer's browser under *From plug-ins*.

**Node operators** — `oex.nodes.define({ type, family, label, group, inputs: [min, max], params, help, cook(ctx) })`,
with the same definitions as built-in operators (`family` is TOP, CHOP, SOP, DAT, MAT or COMP;
`cook` returns `{ chans: { names, values: [Float32Array…] } }` for CHOPs, `{ table: { rows } }` or
`{ text }` for DATs, `{ tex, w, h }` for TOPs (`oex.three` makes textures), `{ geo }` for SOPs).
The operator's type is `<plug-in id>.<type>`; it is in the create dialog under *Plug-ins*.

**Actions** — `oex.actions.register({ type, label, fields, defaults, describe(params), run(params, ctx) })`.
Interactions ▸ Do ▸ *Plug-in action*. `ctx` has `event`, `value` and `screen` (what triggered
it), `vars`, `set`, `emit` and `act`. Actions run once, on the exhibit's main window (the first
Runner window of the main computer; Studio while trying the exhibit).

**Background services** — `oex.services.register({ id, label, start(ctx) })` runs `start` on the
exhibit's main window while it plays (in Studio, with each run of Try it) and calls the function it
returns when it stops. `ctx` has
`vars`, `set`, `emit`, `act`, `on`, `log` and `url`. Good for clocks, polling an instrument or a
web service, timers.

**Studio** — `oex.studio` is set in Studio only (null in Runners):

* `oex.studio.addWorkspace({ id, label, icon, mount(el, oex) })` adds a workspace to the rail
  (*Plug-in tools*); `mount` fills `el` and returns a cleanup function.
* `oex.studio.addCommand({ id, label, run(oex) })` adds a command to Find (Ctrl+K).
* `oex.studio.doc()`, `oex.studio.update(fn)` (one undo step), `oex.studio.data()` and
  `oex.studio.setData(value)` (the plug-in's own data in the exhibit), `oex.studio.toast(text, kind)`,
  `oex.studio.open(workspace)`, `oex.studio.selection()`.

### When something goes wrong

The workspace shows each plug-in's state (*running*, *loading* or the error). A plug-in that
fails to load is also listed in Publish ▸ Problems. A failing layer or canvas source shows its
error in place of its picture; a failing action or service shows a message in Studio while the
exhibit is tried there. All of them are also written to the page's console (the browser's
developer tools when Studio or a Runner page is open in a browser).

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
