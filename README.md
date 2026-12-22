# OpenExhibit Studio 2.0

Author and run museum and science-centre exhibits — touchscreen kiosks, video walls, blended
multi-projector walls, domes, rooms, globes and objects, live audience quizzes and polls on
visitors' phones, a green-screen photo booth, flipbooks and printed books, Arduino/ESP32 and
show-control hardware — and, since 2.0, live visuals (a VJ mixer and node networks),
electronics-only exhibits, dioramas, 3D model editing, vector animation and a museum hub.
Free and open source (GPL-3.0-or-later), offline, for Linux, Windows and macOS.

One app, two roles:

* **Studio** — where you make the exhibit: scenes and layers, interactions, timelines, media,
  animations, 3D models, dioramas, live visuals, node networks, circuits, outside data, the
  installation (screens, computers, monitors, projectors, 3D surfaces), hardware, live audience
  decks, the booth and books. **Try it** (F5) plays the exhibit while you edit.
* **Runner** — what runs on the exhibit computers: full-screen outputs on every display, an
  operator panel (F10) and on-site **Setup** to configure, warp, blend, colour-correct and
  camera-align every monitor and projector of the installation, on this computer or any other.

## What it does

| Area | Highlights |
|---|---|
| Exhibits of any kind | Templates are only starting points. Any number of **screens** (content with its own navigation), **computers**, **outputs** (monitor, touchscreen, projector, LED wall) and **3D surfaces** (plane, cylinder, sphere, dome, room box, imported mesh). One computer can drive several screens; several computers can share one screen. |
| Scenes and layers | Text in every Indian script (Noto), pictures, video (frame-locked to timelines across computers), sound, shapes, buttons, sliders, switches, text boxes, drawing pads and galleries, gauges and live charts, QR codes, clocks, 3D models, globes, solar system, particles, fractals, live camera with green-screen or AI cut-out, live audience board, booth panel, local web interactives (PhET), plug-in layers. Multiple languages per text. |
| Behaviour | Interactions read as sentences: *When* (press, change, key, hardware input, scene opens, variable changes, timer, timeline marker/end, idle, new visit, book page, audience, booth, custom event) *if* (conditions) *do* (go to scene, back, page, set/add/toggle/random/list variables, show/hide, timelines, media, sound, events, hardware outputs, language, wait, booth, audience, start an app, reset). Timelines with cues and keyframes. Idle reset per screen and per visit. |
| Projection | Corner pin + smooth grid warp, masks, rotation/flip, colour and black-level correction, test patterns. **Blending in every case**: rows, columns, grids, 360° rings with seam wrap, stacked (double-brightness) projectors, blend groups, manual edges — and 3D blending on curved surfaces and objects from virtual projectors. **Camera alignment** for flat screens: a camera and printed-on-screen markers align every projector automatically. |
| Several computers | Runners find each other on the network, pair with a 6-digit code, share one visit (one leader, followers), keep a common show clock, copy the exhibit from the main computer, and share on-site calibration. Studio sends new versions; calibration is kept. |
| Live audience | AhaSlides-style decks on phones over the museum Wi-Fi (QR code, no app, no internet): pick answer(s), picture choice, typed answer (typo-tolerant), number, order, match, categorise, pin on image, polls, word clouds, scales, ranking, brainstorm with voting, moderated Q&A with upvotes, spinner wheel, reactions, teams, speed bonus, leaderboards, self-paced mode, presenter console, board on any screen or inside exhibit scenes (even projection-mapped), CSV exports, power-cut-safe sessions. Import from Aiken, CSV, PowerPoint and PDF. |
| Green-screen booth | Chroma key (BT.709 CbCr, spill removal) or offline AI cut-out, backgrounds that switch by button or cycle when nobody is there (presence detection), countdown, photos and short videos, download by QR code on the visitor's phone, automatic deletion. |
| Books | Digital flipbooks with page turns, projected books, and printed books whose pages are recognised by printed markers (camera), sensors or RFID. PDF → pages. |
| Hardware | Arduino/ESP32 with the OpenExhibit firmware (OES1), Firmata, MQTT, OSC, DMX over Art-Net and sACN, Modbus TCP/RTU, MIDI, USB HID, TCP/UDP text, camera vision (markers, motion, presence) and virtual test devices. Outputs only move when armed; disarmed on disconnect and on exit. |
| Live visuals (2.0) | **Mixer**: a VJ mixer with decks of clips in layers and columns, layer groups and a router, 40+ effects and 18+ sources in GLSL, ISF and Shadertoy shaders, blend modes and transitions, crossfader A/B, tempo (tap, BPM, beat-locked clips), autopilot, cue points, text animator, screen capture, MIDI/OSC/key learn, recording. **Nodes**: node networks of texture, channel, 3D, material and data operators (about 190) with JavaScript scripts, expressions, components, a replicator and instancing. Both feed screens, outputs and projection. |
| Projection (2.0) | **Mapping** in steps: camera calibration by structured light (webcam or phone) for flat, curved, dome and ring screens with automatic blending and brightness/colour matching, 3D pick points for objects, slices (quad, bezier, grid) for map objects, warp/blend map export. DMX pixel mapping (Art-Net, sACN) and DMX in, timecode (MTC, LTC, internal). Video in and out: WebRTC (WHIP/WHEP), Open Media Transport, NDI (optional runtime), Spout (Windows), Syphon (macOS), virtual camera (Linux). |
| Electronics-only exhibits (2.0) | **Circuits**: Arduino Uno/Nano/Mega, ESP32, ESP8266, Raspberry Pi Pico and Pi GPIO, ExpEYES-17. Breadboard designer with parts, checks, parts list and wiring guide; programs as blocks, node flows, light and motion sequences or code (C++/MicroPython); a simulator; live test over USB; upload to the board. |
| Making things (2.0) | **Design**: vector illustration and page layout for panels, labels, posters, maps and signs (curves and nodes, shaping, effects, text in frames and on paths, tables, styles, CMYK and spot colours, PDF with bleed and marks, imposition, print merge, SVG/PDF import, bitmap tracing), with pages shown on screens and live variables in their texts. **Animate**: vector animations with a timeline, symbols, tweens and actions; SWF import; SWF and Shockwave (DCR) playback (Ruffle, dirplayer-rs); HTML export. **Model**: editing imported 3D models (objects, meshes, extrude, booleans, UVs, materials, lights; glTF, OBJ, STL, PLY, FBX, 3MF, DAE). **Diorama**: printable modular kits (tiles, walls, props with dovetail joints, print plates, step-by-step guide) and museum scene dioramas (case, terrain, backdrop, water, props, lights), with projection onto them. **Mechanics**: parametric parts from constrained sketches and a feature history (extrude with draft, revolve, sweep, loft, holes, fillets, shells, patterns; gears, bolts and other standard parts), assemblies that move (joints, gear links, linkages solved round their loops) with their motion on screens, and command-line 2D drafting with views, dimensions, hatches, blocks and parts lists (STEP, IGES, STL and DXF in; STEP, STL, 3MF, OBJ, GLB, URDF, DXF, PDF and SVG out). |
| Films (2.0) | **Film**: editing films for exhibits on eight pages — **Media** (a pool with bins, keywords and notes; this computer's folders with picture sequences; optimised media for files the viewer cannot play), **Photo** (rating, picking and adjusting pictures), **Cut** (quick edits on two timelines), **Edit** (source and timeline viewers, three-point edits, unlimited video, audio and subtitle tracks, trim, ripple, roll, slip, slide and dynamic trim, blade, linked clips, compound and multicam clips, speed ramps, keyframes, transitions, titles, generators, effects and the exhibit's own pictures as clips), **Composite** (node networks on a clip), **Colour** (serial, parallel, layer and outside nodes; wheels, curves, qualifier, tracked windows, blur, key, sizing, LUTs; stills and versions; waveform, parade, vectorscope, histogram), **Sound** (mixer with EQ, dynamics, effects, buses and automation; recording voice-overs; loudness to BS.1770 / EBU R128; bounce) and **Deliver** (a render queue: H.264, H.265, AV1, VP9, ProRes, DNxHR, HAP, FFV1, picture sequences, WAV, MP3, FLAC; hardware encoders; subtitles). EDL, XML, FCPXML and OpenTimelineIO in and out. FFmpeg is bundled; Film layers play timelines in scenes without a render. |
| Visitor experiences (2.0) | **Sketch**: creative coding in p5.js (the p5.js editor's way of working: files, preview, console, examples, import and download) with sketches that read and set exhibit variables and take several fingers. **Sandbox**: hands-on 2D physics for kiosks and tables (gears, belts, springs, chains, water, air, rockets, magnets, lasers through lenses) with visitor tools, on-screen controls, parts trays and lessons. **Tours**: 360° virtual tours with hotspots, information, sounds from a direction, floor plans with a radar, a skin of buttons, touring on its own, and a web page for phones and VR headsets. **Sky**: a planetarium for any place and time (stars to magnitude 8, Sun, Moon, planets, constellations, deep-sky objects, atmosphere, eclipses), shows in steps and fulldome masters. **AR**: pictures, videos, 3D models, text and buttons on printed panels and artworks through visitors' phones (own image tracker, no app), and magic windows on screens. **Story**: a story world's people, places, objects and events as a wiki, maps, timelines, family trees and relation graphs, explored on kiosks or saved as a web site. **Hologram**: content for pyramids, Pepper's ghost, LED fans and fan walls, light-field displays and gauze. **Passport**: stamps at stations, badges, points and take-home pages, with cards, wristbands or phones and no personal data. **Simulations**: simulation packs (oscillations, orbits …) with guided experiments. |
| Show control (2.0) | **Cues**: cue lists with GO for sound, video, pictures, text, DMX lights, OSC/UDP/TCP/HTTP, MIDI and MIDI Show Control, timecode, 4D theatre programmes and exhibit actions; pre- and post-waits, groups, fades, loops, triggers (hotkeys, MIDI, OSC, timecode, time of day, events), panic and a phone remote. **Show**: media on a stage of displays across computers along timelines (layers, fades, crops, blends, tweens, control cues, auxiliary timelines), frame-locked on every computer. **Motion**: animatronics — servos, steppers, lights and DMX on smooth curves with sound and lip-sync, a figure on screen, live recording, and export to run on the board on its own. |
| Planning (2.0) | **Planner**: floor plans of halls and fairs drawn or traced over a picture or DXF: walls, doors and fire exits, columns, zones, booths in rows with their exhibitors (free, held, reserved, allotted; inline, corner, peninsula, island; prices), exhibits from a catalogue with their clearances, visitors and services, service points, visitor paths that find their way round obstacles. Live checks: overlaps, clearances, aisle widths, walking distance to exits, access, wheelchair turning space, services within reach, exit capacity. 3D walk-through, A3 plans at scale with booth lists (PDF, SVG, CSV), a GLB of the hall, and a stand finder for kiosks. Flowcharts, org charts and mind maps (shapes that stay joined, arranging in one click; PDF, SVG, PNG). Build-up schedules as Gantt charts with working days, dependencies and the critical path. |
| Outside data and the museum (2.0) | **Data**: web APIs (with OAuth 2), GraphQL, databases (SQLite, PostgreSQL, MySQL), feeds, spreadsheets, files, museum collection APIs, SPARQL, MQTT, WebSocket feeds and webhooks into variables and lists; webhooks, MQTT, WebSocket messages, e-mail and database writes from rules. **Hub**: the museum's computers and projectors (PJLink, serial, wake-on-LAN) at a glance, opening and closing schedule, issues with photos and maintenance, visitor counters and forms, the museum's DMX lights, analytics, and a staff page for phones and tablets with accounts and roles. Museum app layers (playlists, browsers, timelapse, timeline explorer, before/after, word cloud, voting, information station, data feed). |
| Extending | **Plug-in packages** (2.0): folders with a `plugin.json` and JavaScript modules that add layers, effects, sources, node operators, actions, background services and Studio workspaces and commands; made, edited, exported and installed in **Plug-ins** (also from catalogues, checked with SHA-256), with declared permissions and per-computer settings, carried inside the exhibit. Also plug-in layers, local HTML5 interactives, external apps (Godot, Unity, anything) with an HTTP/WebSocket API. |
| Files | An exhibit is a folder (`exhibit.json` + `assets/`). A `.oex` package is a ZIP with SHA-256 for every file. OpenExhibit 0.3 projects import directly. |

## Install

Packages are built by the GitHub Actions workflow in `.github/workflows/build.yml` (artifacts of
each run; pushing a tag `v2.0.0` drafts a release with them), or build them yourself (below).

* **Ubuntu / Kubuntu 22.04+ (deb)**: `sudo apt install ./OpenExhibit*Studio_2.0.0_amd64.deb`
  (pulls WebKitGTK and the GStreamer video codecs; installs `/usr/bin/openexhibit`)
* **Any Linux (AppImage, codecs included)**: `chmod +x OpenExhibit*Studio_2.0.0_amd64.AppImage && ./OpenExhibit*Studio_2.0.0_amd64.AppImage`
* **Windows 10/11**: run `OpenExhibit Studio_2.0.0_x64-setup.exe` (installs for the current user; WebView2 is part of Windows 11).
* **macOS 11+ (Apple silicon and Intel)**: open `OpenExhibit Studio_2.0.0_universal.dmg` and drag the app to Applications. The app is not notarised: the first time, confirm it in System Settings → Privacy & Security → *Open Anyway* (macOS 14 and older: right-click the app → *Open*).

Linux: the launcher entry **OpenExhibit Studio** has the actions **OpenExhibit Runner** and
**OpenExhibit Runner (kiosk, full screen)** (right-click), and `.oex` packages open with it.
Windows: Start-menu shortcuts **OpenExhibit Studio**, **OpenExhibit Runner** and **OpenExhibit Runner (kiosk)**.

## Quick start

1. Open Studio → **New exhibit** → pick *Custom* or a layout (kiosk, video wall, panorama, dome,
   globe, room, book …).
2. **Screens**: add layers from the toolbar or drop pictures and videos onto the scene.
   Buttons get actions under *When pressed*; **Interactions** hold everything else.
3. Press **F5** (Try it) to play it while you edit.
4. **Installation**: add computers, outputs and surfaces; arrange projectors in *Picture layout*,
   place them in the *3D stage*; *Show on this computer's displays* to see them for real.
5. **Publish**: check, save a package (`.oex`), or pair with a Runner and *Send*.
6. On site: start the Runner (`openexhibit run`), press **F10** → **Setup** to choose displays,
   warp, blend and colour-correct — or **Camera alignment** for flat screens.

The [user manual](docs/MANUAL.md) explains everything step by step.

## Command line

```sh
openexhibit                          # Studio
openexhibit studio ~/Exhibits/Solar  # Studio with an exhibit
openexhibit run ~/Exhibits/Solar     # Runner (folder or .oex)
openexhibit run --kiosk              # Runner, last exhibit, full screen, operator password to leave
openexhibit serve exhibit/ --port 8800   # services only (a leader without displays, tests)
```

Options: `--node ID`, `--setup`, `--port N` (default 8790), `--bind ADDRESS` (default 0.0.0.0),
`--data FOLDER`. Environment: `OPENEXHIBIT_DATA` (data folder), `OPENEXHIBIT_OPERATOR_KEY`
(operator password set by deployment), `OPENEXHIBIT_FAKE_MONITORS=1280x720,1280x720` (pretend
monitors side by side, to try a multi-display layout on one screen).

Network ports: TCP 8790 (pages, phones, other computers; the next free port is used if taken)
and UDP 47809 (finding other OpenExhibit computers). Allow both in the firewall on exhibit PCs.

## Build from source

Needs Node 22+, Rust (stable) and, on Linux, the WebKitGTK development packages.

```sh
# Kubuntu/Ubuntu 24.04
sudo apt install build-essential curl pkg-config libwebkit2gtk-4.1-dev libayatana-appindicator3-dev \
  librsvg2-dev libudev-dev libasound2-dev patchelf
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh

git clone https://github.com/asrivastava-curatorial-ws/openexhibitstudio.git
cd openexhibitstudio
npm ci
npm run check && npm test                 # type check, unit tests
npm run build                             # pages (the core embeds them)
(cd src-tauri && cargo test)              # core tests
npx tauri build --bundles deb,appimage    # packages in src-tauri/target/release/bundle/
```

Windows: install Rust (rustup-init.exe), Node 22 and the Visual Studio Build Tools (C++), then
`npm ci` and `npx tauri build --bundles nsis`.

Development: `npx vite build --watch` in one terminal and `cd src-tauri && cargo run` in another.
Debug builds read the pages from `dist/` on disk, so a reload (Ctrl+R) shows each change.

The bundled examples (`public/examples`) are converted from the OpenExhibit 0.3 examples, plus
new ones; to regenerate them:

```sh
git worktree add ../openexhibitstudio-0.3 v0.3.0      # the 0.3 code, kept under the tag v0.3.0
npx rolldown scripts/make-examples.ts -p node -f esm -o /tmp/make-examples.mjs
node /tmp/make-examples.mjs ../openexhibitstudio-0.3/examples public/examples
```

## Documentation

* [User manual](docs/MANUAL.md) — Studio, Runner, setup, projection, live audience, booth, books, hardware
* [Mixer](docs/MIXER.md) · [Node networks](docs/NODES.md) ([operators](docs/NODE-OPERATORS.md)) · [Mapping](docs/MAPPING.md) · [DMX lights](docs/LIGHTING.md) · [Timecode](docs/TIMECODE.md) · [Live video in and out](docs/VIDEO.md)
* [Circuits](docs/CIRCUITS.md) — electronics-only exhibits
* [Graphic design](docs/DESIGN.md) — panels, labels, posters, print-ready PDF
* [Mechanics](docs/MECHANICS.md) — parts, assemblies that move, workshop drawings
* [Planner](docs/PLANNER.md) — floor plans with checks, booths and exhibitors, diagrams, schedules
* [Animation](docs/ANIMATE.md) · [Sketches](docs/SKETCH.md) · [Holograms](docs/HOLOGRAM.md) · [3D models](docs/MODEL.md) · [Dioramas](docs/DIORAMA.md)
* [Physics sandbox](docs/SANDBOX.md) · [Virtual tours](docs/TOURS.md) · [Planetarium](docs/SKY.md) · [AR](docs/AR.md) · [Story worlds](docs/STORY.md) · [Simulations](docs/SIMULATIONS.md) · [Film](docs/FILM.md)
* [Cues](docs/CUES.md) · [Multi-display shows](docs/SHOW.md) · [Animatronics](docs/MOTION.md) · [Visitor passports](docs/PASSPORT.md)
* [Outside data](docs/DATA.md) · [Museum hub](docs/HUB.md)
* [Hardware and protocols](docs/HARDWARE.md) — transports, channel addresses, OES1, firmware
* [Exhibit format](docs/FORMAT.md) — `exhibit.json`, packages, site profiles
* [Plug-ins and apps](docs/PLUGINS.md) — plug-in packages, plug-in layers, web interactives, external apps, HTTP API
* [Architecture](docs/ARCHITECTURE.md) — for developers
* [Changes](CHANGELOG.md) · [Licences](licenses/README.md)

## Testing

`npm test` (blending and mapping maths, camera alignment and calibration with simulated cameras,
mixer timing, node operators, shaders, DMX, timecode, circuits, animation and SWF import, model
operations, printable diorama parts, plug-ins), `cargo test` (sessions, packages, audience
scoring, protocols, live controls, outside data, hub, circuit VM, ExpEYES, video), the end-to-end
tests in `tests/e2e` (Playwright + headless cores: Studio, 14 multi-display layouts, live audience
with two phones, two computers with pairing and shared calibration, booth capture and download,
hardware over UDP/TCP/OSC, book markers, camera alignment, app services; and every 2.0 workspace
— mixer, nodes, mapping and camera calibration, DMX, timecode, live video, circuits, ExpEYES,
data, hub, museum apps, audience editor, animation, models, dioramas, plug-ins) and a desktop
test of the real app on a virtual display (`tests/desktop`). See [docs/TESTING.md](docs/TESTING.md).

## Licence

GPL-3.0-or-later © 2026 Abhisht Srivastava and contributors (see `LICENSE`; versions up to 1.0
were MIT). Third-party components: [licenses/](licenses/README.md).
