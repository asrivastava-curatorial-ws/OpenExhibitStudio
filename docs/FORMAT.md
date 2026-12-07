# Exhibit format (openexhibit, version 2)

The TypeScript definitions in `src/shared/model.ts` are the reference; this page explains them.
Studio, the Rust core and the renderer all read the same JSON, and unknown fields are kept, so
other tools can add data under `extensions`.

## Folder

```
MyExhibit/
├── exhibit.json            the document (UTF-8 JSON)
├── exhibit.json.bak        previous save (written by Save)
├── .exhibit.recovery.json  unsaved changes (Studio; offered back after a crash)
└── assets/                 every file the exhibit uses
    ├── hall.jpg
    ├── phet-gravity/       a web interactive (folder with index.html)
    └── …
```

Paths in `exhibit.json` are relative and always under `assets/`. Imported files keep their
names; a number is added when a name is taken (`hall-2.jpg`).

## Package (`.oex`)

A ZIP of `exhibit.json`, the assets it references and `manifest.json`:

```json
{
  "format": "openexhibit-package", "version": 2,
  "exhibit": "Xk3j9…", "title": "Solar System", "created": "2026-12-08T10:15:00Z",
  "files": { "exhibit.json": "<sha256>", "assets/hall.jpg": "<sha256>", "…": "…" }
}
```

Media are stored (they are compressed already); JSON is deflated. On install every file must
be listed in the manifest with a matching SHA-256, paths may not leave the package folder and
sizes are limited; a failed check installs nothing. A Runner installs packages
under `<data>/exhibits/<exhibit id>/<first 12 hex of the package's SHA-256>/` and keeps the three
newest versions (`current.json` lists them; *Previous version* switches back).

## exhibit.json

```jsonc
{
  "format": "openexhibit", "version": 2,
  "id": "Xk3j9…",                    // stable across versions: site profiles are keyed by it
  "title": "Solar System",
  "languages": ["en", "hi", "kn"],   // first = default
  "assets":   { "<id>": Asset },
  "screens":  [Screen],
  "scenes":   [Scene],               // each scene belongs to the screen with its size
  "variables":[Variable],
  "rules":    [Rule],
  "timelines":[Timeline],
  "installation": Installation,
  "devices":  [Device],
  "audience": { "decks": [Deck] },
  "booth":    BoothSettings,
  "settings": { "idleSeconds": 120, "autoplay": "<timeline id or ''>", "hideCursor": true },
  "plugins":  [Plugin],
  "extensions": {}                   // namespaced data for other tools
}
```

Translatable text (`I18n`) is either a string or `{ "en": "…", "hi": "…" }`.

### Assets

`{ id, name, path, kind, sha256, size, width?, height?, duration? }` — kind: image, video, audio,
model (GLB, glTF, OBJ), font (TTF, OTF, WOFF, WOFF2), pdf, web (folder or HTML file), code
(plug-in module), data, other.

### Screens, scenes, layers

* **Screen** `{ id, name, width, height, start, idleSeconds, idleScene?, wrap? }` — `start` is the
  first scene; after `idleSeconds` without input the screen returns to `idleScene` (or `start`);
  `wrap` marks content that repeats horizontally (360° rings).
* **Scene** `{ id, name, width, height, background, layers, transition: { type, duration }, notes? }`
  — transitions: cut, fade, slide-left/right/up/down, zoom, page-turn.
* **Layer** `{ id, type, name, x, y, w, h, rotation, opacity, visible, locked, props, actions? }` —
  ids are unique in the whole exhibit. `props` depend on the type; their fields, defaults and
  labels are listed in `src/shared/defs.ts` (`LAYERS`). `actions` run when the layer is pressed.

Layer types: text, image, video, audio, shape, button, slider, toggle, input, drawing, gallery,
gauge, chart, qr, clock, model, globe, solar, particles, fractal, camera, audience, booth, web,
plugin.

### Behaviour

**Variable** `{ name, value, keep? }` — `keep` survives visit resets.

**Rule** `{ id, name, enabled, when: Trigger, if: [Condition], do: [Action] }`

Triggers become events `{ kind, source, screen, value }`:

| Trigger | Event kind / source |
|---|---|
| `{type:'press', layer}` | press / layer id |
| `{type:'change', layer}` | change / layer id (value = new value) |
| `{type:'input', channel}` | input / channel name (value = reading) |
| `{type:'key', key}` | key / key name (`''` = any key) |
| `{type:'enter', scene}` | enter / scene id |
| `{type:'variable', name}` | variable / variable name |
| `{type:'timer', seconds, repeat}` | timer |
| `{type:'cue', timeline, marker}` | cue / `timeline:marker` |
| `{type:'end', timeline}` | end / timeline id |
| `{type:'idle', screen}` | idle / screen id (`''` = any) |
| `{type:'visit'}` | visit |
| `{type:'page'}` | page (value = page number) |
| `{type:'audience', what}` | audience / join, answer, slide, end |
| `{type:'booth', what}` | booth / photo, video, person, empty |
| `{type:'event', name}` | event / name (from `emit`, plug-ins, apps, the HTTP API) |

**Condition** `{ left, op, right, right2? }` — operands `{ value }`, `{ var }` or `{ event: true }`
(the event's value); ops `== != < <= > >= contains between`.

**Actions**

| Action | Fields |
|---|---|
| goto | `scene`, `screen?` |
| back | `screen?` |
| page | `delta` (±1; 0 = page number from the event's value), `screen?` |
| set, add | `var`, `value` (operand) |
| toggle | `var` |
| random | `var`, `min`, `max`, `integer` |
| push | `var`, `value`, `max?` (append to a list) |
| show, hide | `layer` |
| play, pause, stop | `timeline` |
| seek | `timeline`, `at` (seconds) |
| media | `layer`, `command`: play, pause, restart |
| sound | `asset`, `screen?`, `volume?` |
| emit | `event`, `value?` |
| output | `channel`, `value` (hardware output) |
| language | `lang` |
| wait | `seconds` |
| booth | `command`: photo, video, next-background, previous-background, background; `value?` |
| audience | `command`: next, previous, reveal, leaderboard, start, stop |
| launch | `app` (a plug-in of kind `app`) |
| reset | — (new visit) |

Rule chains stop after 512 actions or 16 nested events (protection against loops).

**Timeline** `{ id, name, duration, loop, cues: [{id, at, actions, label?}], tracks: [{id, layer,
property, keys: [{at, value, ease}]}], markers: [{at, name}] }` — properties x, y, w, h, rotation,
opacity, scale; eases linear, smooth, step, in, out. `settings.autoplay` starts one timeline with
every visit.

### Installation

```jsonc
"installation": {
  "template": "panorama-3",          // informational
  "nodes":    [{ "id": "pc1", "name": "Main PC" }],
  "surfaces": [Surface],
  "outputs":  [Output],
  "viewer":   [0, 1.6, 0]             // metres, for equirect/fisheye content
}
```

**Output**

```jsonc
{
  "id": "o1", "name": "Projector left", "node": "pc1",
  "kind": "projector",               // monitor | touch | projector | led
  "display": { "monitor": "HDMI-1", "index": 1, "region": [] },  // region [x,y,w,h] px, [] = whole
  "resolution": [1920, 1080], "rotation": 0, "flipX": false, "flipY": false,
  "source": { "type": "screen", "screen": "s1", "view": [0, 0, 0.55, 1] },
  "warp":  { "corners": [[0,0],[1,0],[1,1],[0,1]], "grid": { "cols": 2, "rows": 2, "offsets": [] } },
  "blend": { "mode": "auto", "group": "", "stack": "", "edges": [0,0,0,0], "feather": 1, "curve": 2, "gamma": 2.2 },
  "masks": [{ "id": "M1", "points": [[0,0],[0.1,0],[0.1,1]], "feather": 0.01, "invert": false }],
  "color": { "brightness": 0, "contrast": 1, "saturation": 1, "gamma": 1, "gain": [1,1,1], "blackLift": 0 },
  "touch": false, "audio": true
}
```

* `source` — `{type:'screen', screen, view}` (view = x, y, w, h of the screen in 0..1; may pass 1
  on wrapping screens), `{type:'surface', surface, projector}`, `{type:'app', app}` (an external
  application placed on the display) or `{type:'pattern', pattern}`.
* `warp.corners` — corner pin in normalised output pixels (TL, TR, BR, BL); `grid.offsets` — one
  offset per grid point, row by row, on top of the corner pin.
* `blend.mode` — auto (weights from overlaps), manual (`edges` feathers L, R, T, B) or off;
  `group` — blend only within the group; `stack` — outputs with the same stack id add up at full
  power; `feather` — part of each overlap used (auto); `curve` — 1 linear, 2 smooth S-curve;
  `gamma` — projector gamma.
* `color.blackLift` — lift added where fewer projectors overlap (0..0.2).

**Surface** `{ id, name, shape, width, height, depth, radius, arc, tilt, faces, mesh?, position,
rotation, side, content: { screen, mapping } }` — shapes plane, cylinder, sphere, dome, box, mesh;
metres and degrees (rotation applied Y, X, Z); `side` outside (globes, objects) or inside (domes,
rooms, cycloramas); `mapping` uv, equirect or fisheye. **Projector** `{ position, target, up,
throw, shift }` — throw ratio = distance ÷ image width; shift as fractions of width and height.

### Hardware

**Device** `{ id, name, transport, protocol, node, channels: [Channel], settings }` and **Channel**
`{ name, direction: 'in'|'out', address?, min, max, scale?, offset?, smooth?, debounceMs? }`.
Transports and addresses: [HARDWARE.md](HARDWARE.md). `settings` are defaults; ports, hosts and
passwords are entered per computer and stored in the site profile, not here.

### Live audience

**Deck** `{ id, title, slides: [Slide], settings: { teams, leaderboard: 'each'|'end'|'never',
speedBonus, anonymous, reactions, qa, selfPaced, theme: 'dark'|'light' } }`

**Slide** `{ id, type, title, body?, image?, seconds, points, live?, explanation?, notes?, layout?,
… }` with, by type:

| Type | Fields |
|---|---|
| content | `layout`: title, statement, text-image, image |
| choice, multi, poll | `options: [{ text, correct? }]` |
| image-choice | `options: [{ text, image, correct? }]` |
| type | `accepted: [text]` |
| number | `answer`, `tolerance` |
| order | `options` in the correct order |
| match | `pairs: [[left, right]]` |
| categorise | `groups: [{ name, items }]` |
| pin | `image`, `target: [x, y, radius]` (normalised) |
| wordcloud | `limit` (words per person) |
| scale | `statements`, `max`, `labels: [low, high]` |
| ranking | `options` |
| ideas | `limit`, `voting` |
| qa | — |
| spinner | `entries` (empty = participants), `removeWinner` |

### Booth

`{ enabled, screen, photo, video, countdown, videoSeconds, keepMinutes, backgrounds: [layer ids],
idleCycle (seconds, 0 = never), title }`.

### Plug-ins

`{ id, name, kind: 'layer'|'web'|'app', asset?, command?, args?, config? }` — see
[PLUGINS.md](PLUGINS.md).

## Site profile

Stored on each Runner (and on the main computer of an installation) in
`<data>/sites/<exhibit id>.json`, never in the exhibit:

```jsonc
{
  "exhibit": "Xk3j9…",
  "outputs": { "o1": { "display": {…}, "warp": {…}, "blend": {…}, "color": {…}, "masks": […], "source": {…} } },
  "devices": { "d1": { "port": "/dev/ttyACM0", "baud": 115200 } },
  "cameras": { "<layer id>": "camera name" }
}
```

Each output entry replaces those fields of the exhibit's output; everything else comes from
the exhibit. `<data>/node.json` says which node this computer is and its cluster settings;
`<data>/operator.json` holds the operator password hash (PBKDF2-SHA256).

The data folder is `~/.local/share/OpenExhibit` (Linux) or `%APPDATA%\OpenExhibit` (Windows),
or `--data FOLDER` / `OPENEXHIBIT_DATA`. It also holds `exhibits/` (installed packages),
`audience/` (saved sessions and exports) and `booth/` (visitor captures, deleted automatically).

## OpenExhibit 0.3 projects

Home → *Import a 0.3 project…* converts `project.oes.json` (scenes and objects, screens, rules,
timelines, devices, installation, green screen and contest) into this format and lists what
could not be converted. The converter is `src/shared/import03.ts`.
