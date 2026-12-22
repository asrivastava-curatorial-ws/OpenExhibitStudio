# Changes

## 2.1.0 — 2026-12-22

* **Masks from a camera** (Mapping → Masks): the camera finds objects in front of a projector and
  turns their outlines into masks, so only they are lit; or a live mask follows visitors and
  things that move — light only them, or everything but them. With ordinary webcams (people) and
  infrared cameras; a simulator to try it without hardware.
* Mapping lists cameras by name the first time, before a camera was used.

## 2.0.0 — unreleased

OpenExhibit Studio 2.0 adds live visuals, electronics-only exhibits, dioramas, 3D model editing,
vector animation, film editing, outside data, a museum hub and plug-in packages to the same program. It is now
licensed under the GPL, version 3 or later (1.0 was MIT), and builds for macOS too.

**Live visuals**
* **Mixer** (Live → Mixer): a VJ mixer laid out like the common live-video tools — a composition
  of layers and columns of clips, decks, layer groups and a layer router, 40+ effects and 18+
  sources, blend modes and transitions, crossfader A/B, tempo and beat-locked clips, autopilot,
  cue points, a text animator, screen capture, MIDI, OSC and key learn, preview and output
  monitors, a browser, dashboards and recording. Imported ISF and Shadertoy shaders.
* **Nodes** (Live → Nodes): node networks with about 190 operators — textures, channels, 3D
  geometry, materials and render, data — plus JavaScript scripts, expressions, custom parameters,
  components, a replicator and instancing; panels for the operator.
* Both play on screens like any layer, so they can be warped, blended and projection-mapped.
* DMX: pixel mapping to LED strips, matrices and lights over Art-Net and sACN, and DMX in from a
  lighting desk. Timecode: MTC, LTC and an internal clock; clips and rules follow it.
* Video in and out: WebRTC (WHIP and WHEP), Open Media Transport, NDI when its runtime is
  installed, Spout (Windows), Syphon (macOS) and a virtual camera (Linux).

**Projection**
* **Mapping** gathers projection work in steps: arrange, calibrate, content area, blend & colour,
  slices, DMX lights, check & export.
* Camera calibration by structured light (webcam, network camera or phone) for flat, curved, dome
  and ring screens, with automatic blending, black level, brightness and colour matching.
* Pick points to aim projectors at 3D objects; slices (quad, bezier, grid) for map objects;
  warp and blend maps exported as PFM.

**Electronics-only exhibits** (Devices → Circuits)
* Arduino Uno, Nano and Mega, ESP32, ESP8266, Raspberry Pi Pico, Raspberry Pi GPIO and the
  ExpEYES-17 science lab.
* A breadboard designer with a parts library, checks, a parts list and a printable wiring guide.
* Programs as blocks, node flows, light and motion sequences or code (Arduino C++, MicroPython),
  a simulator, live testing over USB, and upload to the board (Arduino CLI, MicroPython).
* Circuits and the exhibit talk to each other through rules; ExpEYES readings show on an
  oscilloscope layer.

**Making things**
* **Animate**: vector drawing and animation with a timeline, layers, symbols (movie clips,
  graphics, buttons), tweens and JavaScript actions; SWF import; playback of SWF (Ruffle) and
  Shockwave (dirplayer-rs) files; export as HTML.
* **Model**: editing imported 3D models — objects, mesh editing, extrude, booleans, UVs,
  materials and lights — for any layer, surface or diorama; glTF, OBJ, STL, PLY, FBX, 3MF and DAE.
* **Diorama**: printable modular kits (floors, walls with openings, props, posts and dovetail
  keys; print plates, a step-by-step guide, STL and 3MF) and museum scene dioramas (case,
  sculpted terrain, backdrop, water, glass, props, lights, viewpoints), with projection onto them.
* **Design**: vector illustration and page layout for panels, labels, posters, maps and signs —
  curves and nodes, shaping, effects, text in frames and on paths, tables, styles, CMYK and spot
  colours, print-ready PDF with bleed and marks, imposition, print merge, SVG and PDF import,
  bitmap tracing; pages on screens with live variables in their texts.
* **Mechanics**: parametric parts from constrained sketches and a feature history, standard
  parts (gears, bolts), assemblies that move (joints, gear links, linkages), and 2D drafting with
  views, dimensions, hatches, blocks and parts lists; STEP, IGES, STL and DXF in, STEP, STL, 3MF,
  OBJ, GLB, URDF, DXF, PDF and SVG out.
* **Sketch**: creative coding in p5.js for scenes and the Mixer, with the exhibit's variables and
  several fingers; **Hologram**: content for pyramids, Pepper's ghost, LED fans, fan walls,
  light-field displays and gauze.
* Media cards open models in Model and SWF files in Animate.

**Films** (Create → Film)
* Eight pages: Media (pool, bins, this computer's folders and picture sequences, optimised media),
  Photo (rate, pick and adjust pictures), Cut (quick edits), Edit (source and timeline viewers,
  three-point edits, trim, ripple, roll, slip, slide, dynamic trim, compound and multicam clips,
  speed ramps, keyframes, transitions, titles, generators, effects), Composite (node networks on a
  clip), Colour (node grades with wheels, curves, qualifier, tracked windows, LUTs, stills,
  versions and scopes), Sound (mixer with EQ, dynamics, effects, buses and automation, voice-over
  recording, BS.1770 loudness, bounce) and Deliver (a render queue of H.264, H.265, AV1, VP9,
  ProRes, DNxHR, HAP, FFV1, picture sequences and sound formats, with hardware encoders and
  subtitles). Multicam clips lined up by sound or timecode, cut live from a viewer of every angle.
  EDL, XML, FCPXML and OpenTimelineIO in and out; SRT and WebVTT subtitles; keyboard shortcuts
  that can be changed.
* FFmpeg comes with the Windows, macOS and AppImage builds (the .deb uses the system's).
* A **Film** layer and Mixer film clips play timelines in scenes, with sound and subtitles, without
  a render; media actions go to markers and timecodes.

**Visitor experiences**
* **Sandbox**: hands-on 2D physics for kiosks and tables, with visitor tools, controls, parts
  trays and lessons (thirteen ready-made sandboxes).
* **Tours**: 360° virtual tours with hotspots, sounds from a direction, floor plans and a skin;
  a web page for phones and VR headsets.
* **Sky**: a planetarium for any place and time, shows in steps and fulldome masters.
* **AR**: content on printed panels and artworks through visitors' phones (own image tracker),
  and magic windows on screens.
* **Story**: story worlds as a wiki, maps, timelines, family trees and relation graphs, on kiosks
  and as a web site.
* **Passport**: stamps at stations, badges, points and take-home pages with cards, wristbands or
  phones, without personal data. **Simulations**: simulation packs with guided experiments.

**Show control**
* **Cues**: cue lists with GO for sound, video, text, DMX lights, network and MIDI messages,
  timecode, 4D theatre programmes and exhibit actions; triggers, fades, groups, panic and a phone
  remote.
* **Show**: media on a stage of displays across computers along timelines, frame-locked.
* **Motion**: animatronics with servos, steppers, lights and DMX on curves with sound and
  lip-sync, exported to run on the board on its own.

**Planning**: the **Planner** draws halls and fairs with booths, exhibitors and exhibits and checks
aisles, exits and access, with a 3D walk-through, plans to scale, diagrams, org charts and Gantt
schedules.

**Outside data and the museum**
* **Data**: web APIs (OAuth 2: client credentials, sign-in with PKCE, refresh), GraphQL APIs,
  databases (SQLite, PostgreSQL, MySQL / MariaDB; parameters, never pasted SQL), museum collection
  APIs and SPARQL presets, WebSocket feeds, feeds, published spreadsheets, files, MQTT and webhooks
  into variables and lists; rules call webhooks, publish MQTT and WebSocket messages, write to
  databases and send e-mail. Secrets and tokens stay on each computer.
* **Hub**: the museum's exhibit computers and projectors (PJLink, serial RS-232 with the usual
  command sets or your own, wake-on-LAN) at a glance, an opening and closing schedule with closed
  days, issues with photos and notes, maintenance notes, visitor counters and visitor forms
  (surveys, observations with a stopwatch), the museum's DMX lights (patch, looks recorded live,
  master and level faders, Art-Net or sACN), Analytics (visitors, exhibit use, uptime, issues, form
  answers; tables and a spreadsheet), and staff accounts with roles and galleries for the staff
  page on phones and tablets (status and power, reporting with photos, counting, forms, lights; a
  wall-tablet lighting panel).
* Museum app layers: media playlist, media browser, timelapse viewer, timeline explorer,
  before / after, word cloud, voting kiosk, information station, data feed.

**Live audience**: a deck editor laid out like the popular live-quiz tools — slide list, the
slide with a phone preview, content and design panels, themes and slide backgrounds; lettered
answers, results with percentages, score bars and a podium.

**Plug-in packages** (Share → Plug-ins): a folder with `plugin.json` and JavaScript modules adds
layers, effects, sources, node operators, actions, background services and Studio workspaces
and commands. Plug-ins are made from a template, edited, reloaded, exported as `.oexplugin`
files, installed on a computer and carried inside the exhibit (`plugins/`) to every Runner.
Catalogues (the examples that come with OpenExhibit, or any `catalogue.json` on a server or in a
folder) install and update plug-ins, each package checked with SHA-256 and against the permissions
its catalogue lists; plug-ins declare permissions (variables, actions, network, storage, exhibit)
that decide which parts of the plug-in API they get, and settings kept on each computer (secrets
too), with web requests made by the computer and their own storage.

**Examples**: seventeen new example exhibits (22–38), from hands-on physics, a virtual museum and a
planetarium to a machine hall of electronics, a science fair plan, a sketch lab, camera stations,
drawings projected onto objects and a lobby film.

**Also**: the Studio rail is grouped (Create, Live, Devices, Install, Share) and large workspaces
load on first use; several *keep inside* masks on one output light several objects; a macOS build
(universal, 11+); camera layers show the camera's own colours (they were too light) and their
chroma key compares colours as the camera records them.

## 1.0.0 — 2026-12-08

A clean reimplementation of OpenExhibit Studio. It replaces the Godot + Python 0.3 line with one
desktop program (Tauri 2, Rust core, TypeScript pages, three.js renderer) for Linux and Windows.
OpenExhibit 0.3 projects open through Home → *Import a 0.3 project…*.

**Exhibits of any kind**
* Installations are built from screens, computers, outputs (monitor, touchscreen, projector, LED
  wall) and 3D surfaces (plane, cylinder, sphere, dome, room, imported mesh); the layouts are only
  starting points, and *Custom* starts blank.
* Content and place are separate: calibration lives in each site's profile, so sending a new
  version never loses warps, blends or colour.

**Displays and projection**
* Every monitor and projector of every computer is configured from the Runner itself (F10 →
  Setup), and from Studio.
* Corner pin plus smooth grid warp, masks, rotation and mirroring, colour and black-level
  correction, test patterns, identify.
* Blending in every case: rows, columns, grids, 360° rings, stacked projectors, blend groups,
  manual edges, and projectors on curved surfaces and objects.
* Camera alignment of flat screens with printed-style markers.

**Behaviour**: When–If–Do interactions, variables kept across visits or not, timelines with cues,
keyframes and markers frame-locked across computers, idle resets per screen and per visit.

**Several computers**: discovery, 6-digit pairing, one shared visit, common show clock, automatic
installation of new versions, shared calibration, rollback.

**Live audience (AhaSlides-style)**: seventeen slide types, scores with speed bonus, teams,
leaderboards, self-paced mode, moderated Q&A, ideas with voting, spinner, reactions, presenter
console, boards on any screen or inside projected scenes, CSV exports, sessions that survive a
restart, import from Aiken, CSV, PowerPoint and PDF.

**Green-screen booth**: chroma key or offline AI cut-out, switching backgrounds, presence
detection, photos and short videos, QR downloads on the museum network, automatic deletion.

**Books**: flipbooks, projected books, printed books recognised by markers, sensors or RFID.

**Hardware**: OpenExhibit firmware (Arduino Uno/Nano/Mega, ESP32) included and uploadable from
Studio, Firmata, MQTT, OSC, Art-Net, sACN, Modbus, MIDI, HID, TCP/UDP text, camera vision,
virtual devices; outputs only when armed; Blockly editor for sketches.

**Extending**: plug-in layers, web interactives, external apps that can own a display, and an
HTTP/WebSocket API.
