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
├── assets/                 every file the exhibit uses
│   ├── hall.jpg
│   ├── phet-gravity/       a web interactive (folder with index.html)
│   └── …
└── plugins/                plug-in packages the exhibit uses (2.0)
    └── station-clock/      plugin.json, main.js, …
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
  "extensions": {},                  // namespaced data for other tools
  // 2.0 (optional in files; missing parts are filled in when the exhibit opens)
  "compositions": [Composition],     // Mixer: layers, columns, clips, effects, crossfader, tempo
  "controls": [ControlMapping],      // MIDI, OSC, key and channel mappings to live parameters and actions
  "networks": [Network],             // node networks
  "circuits": [Circuit],             // electronics-only exhibits: board, parts, wires, program
  "animations": [Animation],         // vector animations (Animate, SWF import)
  "dioramas": [Diorama],             // printable kits and scene dioramas
  "data": { "sources": [DataSource] },  // outside data
  "shaders": [LiveShader],           // imported ISF and Shadertoy shaders
  "streams": [VideoStream],          // live video out (WebRTC, OMT, NDI, Spout, Syphon, virtual camera)
  "lighting": Lighting,              // DMX universes, fixtures and pixel mapping
  "sketches": [Sketch],              // creative-coding sketches (scene layers, mixer clips)
  "holograms": [Hologram],           // Pepper's ghost, pyramids, LED fans, light-field quilts, gauze
  "cueLists": [ShowCueList],         // show control: cue lists with GO
  "sandboxes": [Sandbox],            // 2D physics sandboxes
  "tours": [Tour],                   // virtual tours: linked 360° panoramas
  "skies": [Sky], "domes": [Dome],   // planetarium skies and dome setups
  "motions": [MotionRig],            // animatronic figures and their motion
  "arExperiences": [ArExperience],   // pictures that phones and cameras recognise, with content on them
  "passport": PassportConfig,        // visitor passports: stations, points, badges
  "stories": [Story],                // the people, places, objects and events of an exhibition
  "designs": [DesignDoc],            // vector drawings and page layouts (Design workspace)
  "mechanics": [MechDoc],            // parts, assemblies and drawings (Mechanics workspace)
  "planner": [PlannerDoc],           // floor plans, diagrams and schedules (Planner workspace)
  "films": [Film]                    // films: media pool, timelines, grades, mixes, render queue (Film workspace)
}
```

Files written by 1.0 open in 2.0 unchanged. A 2.0 file opened by 1.0 keeps the new parts (unknown
fields are kept) but 1.0 cannot show or run them.

Translatable text (`I18n`) is either a string or `{ "en": "…", "hi": "…" }`.

### Assets

`{ id, name, path, kind, sha256, size, width?, height?, duration?, proxy?, media? }` — kind: image,
video, audio, model (GLB, glTF, OBJ), font (TTF, OTF, WOFF, WOFF2), pdf, web (folder or HTML file),
code (plug-in module), data, other. `proxy` is the path of the asset's optimised media (what
players use when the original cannot be decoded in a browser); `media` is what FFmpeg found in the
file: `{ container, duration, bitrate, video: { codec, profile, width, height, fps, frames, pixfmt,
depth, alpha, primaries, transfer, space, range, rotation, still }, audio: { codec, channels,
layout, rate, bits, streams }, timecode, created }`.

### Designs

**DesignDoc** `{ id, name, unit, pages, masters, swatches, objStyles, paraStyles, charStyles, grid,
bleed, guides, merge?, print?, symbols? }` — `unit` is how sizes are shown (mm, cm, in, pt, px, pc); every position and size
is stored in points (1/72 inch), y down. A **page** `{ id, name, w, h, master?, background?,
guides?, layers }` holds **layers** `{ id, name, visible, printable, locked, color, objects }`.
Objects have a `type` (rect, ellipse, polygon, spiral, graph, path, text, image, group, clip, table,
dimension, connector, barcode, effect), a transform `tf` (`[a, b, c, d, e, f]`, to the page or to
the parent group), and `fill`, `outline`, `transparency`, `blend`, `shadow`. Paths are SVG path data.
A symbol `{ id, name, objects }` is a drawing used many times; its copies are groups with `symbol`
set to its id.
Texts hold paragraphs of runs with character and paragraph settings (or styles). `merge`
`{ asset, header }` names the CSV of print merge; `{{column}}` in texts takes its values, `{{page}}`
and `{{pages}}` number the pages, and on screens `{{variable}}` takes the exhibit's variables. The full types are in
`src/shared/design.ts`.

### Mechanics

**MechDoc** is a part, an assembly or a drawing (`kind`). A **part** `{ id, kind: "part", name, unit,
params, material, features, rollback? }` is built from its features in order: sketches (`plane`, `geom`,
`cons`; dimensions hold expressions), extrude, revolve, sweep, loft, hole, fillet, chamfer, shell,
pattern, mirror, plane, primitive, standard, import. Faces and edges a feature uses are kept as `{ at,
rel, dir, kind }`. An **assembly** `{ components, joints }` places parts (`place: [x, y, z, rx, ry, rz]`,
`grounded`) and joins them: `{ kind, parent, child, a, b, value, value2?, min?, max?, link?: { joint,
ratio, offset? }, solved?, flip? }`. A **drawing** `{ layers, entities, blocks, sheet?, dimStyle? }` is
in millimetres, y up; entities include views of parts and parts lists. Lengths are millimetres and
angles degrees; `unit` is how they are shown. See [MECHANICS.md](MECHANICS.md#file-format) and
`src/shared/mech.ts`.

### Planner

**PlannerDoc** is a floor plan, a diagram or a schedule (`kind`). A **plan** (millimetres, y down) has the
hall's size, a grid, an optional underlay (a picture or DXF asset with its place and scale), `items` (walls,
doors, columns, zones, booths, exhibits, service points, paths, texts, dimensions, symbols), `exhibitors`,
the `checks` limits, `pricing` and `sheet`. A **diagram** has `nodes` (shape, box, text) and `edges` (from,
to, sides, route style, arrows). A **schedule** has `tasks` (start date, working days, done %, the tasks it
waits for, groups by `parent`), `workdays` and `holidays`. See [PLANNER.md](PLANNER.md#file-format) and
`src/shared/planner.ts`.

### Films

**Film** `{ id, name, bins, pool, timelines, current?, multicams, gallery, queue, settings }`. The
**pool** holds clips `{ id, bin, kind: media | timeline | multicam | compound, name, asset?,
timeline?, multicam?, in?, out?, markers?, rating?, flag?, color?, keywords?, notes?, photo? }`
in **bins** `{ id, name, parent? }`.

A **timeline** `{ id, name, width, height, fps, df?, startTc, tracks, clips, markers, in?, out?,
master, buses, loudness?, background? }` counts in frames (`startTc` is the timecode of frame 0
in frames; `df` drop-frame timecode). **Tracks** `{ id, kind: video | audio | subtitle, name, on,
locked?, height?, channels?, strip?, lang?, auto? }` — the first video track is at the back.
**Clips** `{ id, track, start, length, in, src, name?, on?, link?, speed?, ramp?, video?, audio?,
keys?, fadeIn?, fadeOut?, fx?, grade?, versions?, comp?, trans?, markers? }`: `start` and `length`
are timeline frames, `in` is seconds of media at the first frame, `link` joins a picture and its
sound, `trans` is the transition into the clip, `comp` a node network (Effect In → out) the clip
goes through. Sources (`src.kind`): media (`asset`), compound (`timeline`), multicam (`multicam`,
`angle`), title, generator (`gen`, `params`), adjustment, exhibit (`of`: sketch, animation,
hologram, sandbox, tour, sky, dome, scene, network or composition; `id`) and subtitle (`text`).
`keys` animate values by path (`video.zoom.x`, `video.pos.y`, `video.opacity`, `audio.gain`,
`fx.<id>.<param>` …): frames from the clip's start.

A **grade** `{ nodes, out?, keys? }` is a graph of **nodes** `{ id, kind: corrector | parallel |
layer, label?, on, x, y, inputs, keyFrom?, keyInvert?, prim?, curves?, qual?, windows?, blur?,
lut?, key?, sizing? }`; `inputs` name nodes or `src` (the clip). Grades work on code values
(0–1). Sound **strips** `{ gain, pan, mute?, solo?, arm?, eq?, dyn?, fx?, bus?, input? }` belong to
tracks, buses and the timeline's `master`.

**Multicam** clips `{ id, name, angles: [{ name, asset, offset }], length, sync }`, gallery
**stills** `{ id, name, thumb, grade, from? }` and **render jobs** `{ id, timeline, settings,
status, progress?, output?, error? }` complete a film. The full types are in
`src/shared/film.ts`.

The **film** layer plays a timeline (`props.film`, `props.timeline`, `fit`, `autoplay`, `loop`,
`sound`, `volume`, `subtitles`, `poster`); a Mixer clip source `{ type: "film", film, timeline? }`
does the same in a composition.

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
plugin; 2.0 adds more (design among them), all listed in `LAYERS`.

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
* `masks` — polygons in normalised output pixels with a soft edge (`feather`, a fraction of the
  width); a mask blacks out its inside, or with `invert` keeps only its inside: several inverted
  masks keep what is inside any of them.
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
speedBonus, anonymous, reactions, qa, selfPaced, theme, joinForm?: [{ id, label, kind:
'text'|'email'|'number'|'choice', options?, required? }], music?: { lobby?, questions?, leaderboard?
(audio asset ids), volume? }, profanity?: 'mask'|'hide'|'off', blocked?: [word], partial?, streak?,
streakBonus? } }`

**Slide** `{ id, type, title, body?, image?, seconds, points, live?, explanation?, notes?, layout?,
… }` with, by type:

| Type | Fields |
|---|---|
| content | `layout`: title, statement, bullets, columns, quote, number, text-image, image, video (`video`: asset id) |
| choice, multi, poll | `options: [{ text, correct? }]`, `chart`: columns, bars, pie, donut |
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

`{ id, name, kind: 'layer'|'web'|'app'|'package', asset?, command?, args?, config?, manifest? }`
— see [PLUGINS.md](PLUGINS.md). A *package* plug-in has the id `pkg:<package id>`, a copy of its
`plugin.json` as `manifest`, and its files in the exhibit folder under `plugins/<package id>/`
(packages carry that folder).

### Rule actions and triggers added in 2.0

| Action | Fields |
|---|---|
| mixer | `comp`, `op`, `layer?`, `clip?`, `column?`, `deck?`, `cue?`, `value?` |
| param | `param` (`<id>.<property>`), `value` — set a live parameter |
| webhook | `url`, `method?` (GET, POST, PUT), `body?`, `headers?` |
| mqtt | `topic`, `payload`, `retain?` |
| email | `to`, `subject`, `body` |
| circuit | `circuit`, `command` (start, stop, event), `event?`, `value?` |
| timecode | `op` (play, pause, toggle, stop, locate), `at?` |
| plugin | `plugin` (`<package id>/<action>`), `params?` |
| media | also `gotoPlay`, `gotoStop` with `frame` (animations: frame number or label) |

| Trigger | Event |
|---|---|
| `{type:'data', source}` | an outside data source brought new values |
| `{type:'hook', name}` | another system called the webhook `name` |
| `{type:'circuit', circuit, event}` | a circuit program sent an event |
| `{type:'timecode', at}` | the running timecode passes `at` seconds |

`src/shared/model.ts` has every field.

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
the exhibit. `outputs.<id>.liveMask` is a mask that follows a camera: `on`, `camera` and
`cameraLabel`, `detect` (people, new, bright, dark), `light` (found, rest), `threshold`, `grow`,
`feather`, `smallest`, `hold` (ms), `learn` (s), `shift`, `floor`, `lost` (all, none), `ref` (the empty
scene, a JPEG data address) and `map` (where a `cols` × `rows` grid of projector points lands in the
camera picture: base64 of little-endian 16-bit x, y; 65535 = not seen). `<data>/node.json` says which node this computer is and its cluster settings;
`<data>/operator.json` holds the operator password hash (PBKDF2-SHA256).

The data folder is `~/.local/share/OpenExhibit` (Linux) or `%APPDATA%\OpenExhibit` (Windows),
or `--data FOLDER` / `OPENEXHIBIT_DATA` (macOS: `~/Library/Application Support/OpenExhibit`).
It also holds `exhibits/` (installed packages), `audience/` (saved sessions and exports) and
`booth/` (visitor captures, deleted automatically), and since 2.0 `calibration/` (camera
calibration maps of this computer's outputs), `plugins/` (plug-in packages installed on this
computer), `connections.json` (Data connections and secrets, readable only by its user),
and `hub/` (the museum hub: `hub/hub.json` with its components, schedule, issues, visitor counts
and forms, lighting, status history and exhibit use, staff accounts with PBKDF2-SHA256 PIN hashes
and the sign-ins as SHA-256 hashes, readable only by its user; `hub/files/<issue>/` with the
issues' photos and files).

## OpenExhibit 0.3 projects

Home → *Import a 0.3 project…* converts `project.oes.json` (scenes and objects, screens, rules,
timelines, devices, installation, green screen and contest) into this format and lists what
could not be converted. The converter is `src/shared/import03.ts`.
