# Testing

```sh
npm run check                      # TypeScript
npm test                           # unit tests (vitest)
npm run build                      # pages, embedded by the core
(cd src-tauri && cargo test)       # core tests
(cd src-tauri && cargo build)      # the app used by the end-to-end tests
python3 tests/e2e/studio_smoke.py  # end-to-end (needs Playwright for Python and Chrome or Chromium)
```

## Unit tests

* `tests/unit/math.test.ts` — warps, homographies, partition-of-unity blending in rows, grids,
  wrapping rings, stacks and groups, projector weights, camera alignment fitting with noise and
  every rotation and mirror.
* `tests/unit/align.test.ts` — camera alignment end to end on a simulated camera: the projector
  raster with markers is photographed in perspective, markers are detected, the homography is
  fitted and the output is aligned.
* `tests/unit/calib.test.ts` — camera calibration with a simulated camera and projectors:
  Gray-code decoding, content areas (flat, dome, ring), measured blend maps, brightness and
  colour gains, pick-point projector solving.
* `tests/unit/live.test.ts` — Mixer clip timing (in and out points, loop and bounce, speed,
  beats), waves and LFOs in beats, crossfader sides; slices (corner pin, smooth patches,
  bezier, input areas).
* `tests/unit/nodes.test.ts`, `node-reference.test.ts` — node operators run on test inputs;
  every operator is in the reference (NODE-OPERATORS.md).
* `tests/unit/shaders.test.ts`, `shader-compile.test.ts` — ISF and Shadertoy import; every
  built-in effect, source and node TOP shader compiles as GLSL ES (needs `glslangValidator`,
  skipped without it).
* `tests/unit/dmx.test.ts`, `timecode.test.ts` — DMX wiring orders, universes, patching, white
  and amber, sampling, gamma and 16-bit; SMPTE arithmetic (drop frame), LTC encoding and decoding
  at 24/25/29.97/30 fps, clips following the timecode.
* `tests/unit/circuits.test.ts` — circuit netlists and checks, programs (blocks, flows, sequences)
  lowered to one program, Arduino C++ compiled for AVR (with `OEX_AVR_BUILD` set) and
  MicroPython run in a stand-in (`tests/circuits/mpy_sim.py`).
* `tests/unit/data.test.ts` — paths into outside data (the same rules as the core).
* `tests/unit/anim.test.ts`, `swf.test.ts` — animation geometry, timelines, frame editing and
  the player; SWF movies (plain, zlib and LZMA) read into shapes, placements, tweens, movie clips
  and buttons, simple ActionScript turned into JavaScript.
* `tests/unit/model.test.ts` — 3D model operations: shapes, join and separate, merge by
  distance, shading, extrude and delete, booleans, UV projection, simplifying, 3MF writing.
* `tests/unit/diorama.test.ts` — every diorama part at three scales is a closed, outward-facing
  solid (printable); joints fit (tongues, grooves, keys, pockets); print orientation; templates,
  part counts, wall facing, floating parts; packing on printer beds; terrain and ground tiles.
* `tests/unit/plugins.test.ts` — plug-in ids from names, the template's manifest and files,
  finding the plug-ins an exhibit uses.
* `tests/unit/camera-masks.test.ts` — masks from a camera: growing, cleaning and outlining shapes, objects found by a simulated
  rig, the packed projector → camera map, the live detector (new, bright, dark, exposure changes, learning, fading).
* `tests/unit/film.test.ts`, `film-audio.test.ts`, `film-interchange.test.ts`, `film-keys.test.ts` — Film: timecodes
  (drop frame), edits (insert, overwrite, ripple, roll, slip, slide, split, compound and multicam
  clips), speed ramps, transitions and grades; sound (stretching with the pitch kept, WAV files,
  clip gain, fades, pan, channels, crossfades, loudness to BS.1770 piece by piece); EDL, Final Cut
  Pro 7 XML, FCPXML and OpenTimelineIO written and read back; multicam cuts; key combinations named
  by their place on the keyboard, unique actions, page keys before Film's.
* `src-tauri` (`cargo test`) — argument parsing, sessions (rules, conditions, waits, loops,
  placeholders), packages (manifest, tampering, rollback, plug-in folders), site profiles,
  audience scoring and fuzzy answers, OES1/text/Firmata/Art-Net/sACN wire formats; 2.0: the live
  parameter bus and controls (MIDI, OSC), calibration export, outside data formats and the SMTP
  dialogue, the museum hub (PJLink authentication), the circuit VM, the ExpEYES protocol, DMX,
  timecode, video (OMT frames, WebRTC signalling), plug-in packages (ids, manifests, ZIP
  install) and Film (FFmpeg's encoder list, what ffprobe reports, render arguments for every
  codec, folder listings with picture sequences).

## End-to-end tests (`tests/e2e`)

They start cores headless (`openexhibit serve`) and drive the pages in Chrome with Playwright.
`pip install playwright`; Chrome or Chromium is found on the PATH (or set `CHROME=/path`).
`OPENEXHIBIT_BIN` chooses another build of `openexhibit`.

| Script | Covers |
|---|---|
| `studio_smoke.py` | every Studio workspace renders; Try it; saving; Find |
| `layouts.py [outdir] [names…]` | the 14 multi-display layouts (panoramas, projector grid, stack, video wall, cyclorama, ring, sphere, domes, CAVE, rooms, kiosks, projected book): alignment grid and blend weights on all outputs, 3D stage — screenshots to inspect; any layout by name |
| `audience_flow.py` | a live quiz with two phones: joining, timers, auto-close, speed bonus, polls, typos, word clouds, reactions, Q&A, ordering, CSV export, board page |
| `cluster_booth.py` | two computers: pairing, follower installs the exhibit, shared visit and calibration, booth backgrounds, a photo from a fake camera, QR download page |
| `camera_align.py` | camera alignment from a fake camera that films the projected markers |
| `hardware_vision.py` | UDP, TCP and OSC devices, arming, outputs, printed book markers seen by a fake camera |
| `app_services.py` | firmware shipped with the app, block editor sketches, printable pages, CSV exports to files, caching of built-in files, refused requests, external apps started once and stopped with the core |
| `mixer_flow.py`, `mixer_more_flow.py` | Mixer: composition, clips from the browser, launching clips and columns, effects, tempo, live values across pages, mappings learned from OSC, a mixer layer on a screen; layer groups, the layer router, new sources (text animator, code rain, metaballs) and effects, screen capture, the composition read back as an output stream |
| `shaders_flow.py` | imported ISF effects and Shadertoy sources in the Mixer and in node networks |
| `nodes_flow.py`, `nodes_more_flow.py`, `nodes_components_flow.py` | node networks: starters, operators by Tab, parameters, expressions, perform mode, a network on a screen, a script talking to the exhibit; more operators; replicator, instancing, every built-in component, custom parameters, saved components, copy and paste, panels |
| `mapping_flow.py` | slices on an output, input selection, output transformation |
| `projection_flow.py`, `projection_pick.py` | camera calibration of a three-projector panorama with the simulator camera, blending, export and import; pick points on a 3D object |
| `dmx_flow.py` | strips on a screen sent over Art-Net and sACN (read back as UDP packets), DMX in moving a mapped parameter, the DMX lights step |
| `timecode_flow.py` | the internal timecode moving a clip that follows it, a rule at a time, the Mixer's timecode display; LTC from a sound input (a recording made by the test) decoded by the Runner |
| `video_flow.py` | live video: an output stream sent by OMT (read back by a raw client and by the core), a flipped stream, WebRTC in (WHIP) and out (WHEP), the Streams dialog |
| `circuits_flow.py`, `expeyes_flow.py` | Circuits: starters, blocks, simulation with inputs, generated code, parts list and wiring guide, the exhibit talking to a circuit; ExpEYES in the simulator and on a simulated device, the oscilloscope layer |
| `data_flow.py` | outside data from a web address, an MQTT topic (mosquitto) and a webhook into variables; a web request with a secret, an MQTT message and an e-mail (stand-in servers); the Data workspace (presets, read now, click to map, lists, test call) |
| `hub_flow.py`, `museum_apps.py` | museum hub with a paired exhibit computer and a stand-in PJLink projector, schedule, issues, visitor counters; the museum app layers |
| `audience_editor.py` | the deck editor: slide list, preview with the phone, content and design, themes |
| `animate_flow.py` | the animation editor used as a person would: drawing, a movie clip and a button, a classic tween, text, frame and button scripts, testing, HTML export, a SWF file imported, Media → *Edit in Animate* |
| `model_flow.py` | the 3D model editor: objects added and moved, a boolean subtract, colour, extrude and undo in edit mode, saved as GLB, exported as STL and 3MF, a model layer following the saved file, Media → *Edit in Model* |
| `diorama_flow.py` | a printable kit (layout, parts, preview, print pack ZIP and guide) and a scene diorama (terrain, props, lights), saved as a 3D model and projected onto |
| `plugins_flow.py` | plug-in packages: a new plug-in from the template, every kind of addition, editing and reloading, export and reinstall, the exhibit's copy in a package, the Runner showing a plug-in layer |
| `plugins_more.py` | plug-in catalogues (built-in and a folder), install with permissions, settings and secrets, refused uses without a permission, updates |
| `animate_as3_flow.py`, `animate_g4b_flow.py` | ActionScript 3 movies (document class, exported symbols, errors, the player in an exhibit); bones, tapered brush, camera layer and other editor tools |
| `audience_more.py` | join forms, rude-name filter, partial credit and streaks, more board slides, PowerPoint import |
| `circuits_code.py`, `machine_hall.py` | Arduino C++ and MicroPython running in the simulator, analogue parts (a PWM-driven motor, a meter, the scope); the 34-machine-hall example's circuits reaching the exhibit's rules |
| `cues_flow.py`, `show_flow.py`, `motion_flow.py`, `motion_example.py` | Cues (auto-continue, fades, an Art-Net light cue, a looping sound, panic, hotkeys, groups, the phone remote); Show on three blended projectors (stage, keys, pause cues, frame-locked windows, an auxiliary timeline); Motion (keys, a board on a pseudo-terminal, Art-Net, lip-sync, export) and the 25-talking-guide example |
| `data_more.py` | OAuth 2 (client credentials, sign-in with PKCE, refresh), GraphQL, SPARQL, a WebSocket feed, SQLite (and PostgreSQL / MariaDB when `OEX_TEST_PG` / `OEX_TEST_MYSQL` name test servers) |
| `design_flow.py`, `design_more.py` | Design: tools, text, shaping, PDF export with bleed and marks, a page on a screen; print merge, bitmaps, tracing, SVG import, printing |
| `diorama_more.py`, `model_more.py` | more diorama kits (roofs, railings, joints, print step); modifiers, sculpting and other newer Model tools |
| `hap_flow.py` | HAP movies (made with ffmpeg) as mixer clips and screen videos; Convert to HAP |
| `hologram_flow.py`, `sketch_flow.py`, `interactive_examples.py` | Hologram displays (pyramid faces checked by pixels, Pepper's ghost, fans, quilts, export); Sketch (preview, errors, exhibit variables, Download, a layer in the Runner); the 35–37 examples (kaleidoscope, tone figures, camera stations with Chrome's test camera, drawings projected onto masked objects) |
| `hub_more.py` | serial projectors on pretend ports, exhibit use, the museum's lights over Art-Net, visitor forms, staff accounts and the staff page, a wall panel, analytics |
| `mapping_gaps_flow.py` | two cameras stitched over a three-projector panorama, moved projector and camera found and re-aligned, MPCDI export |
| `mech_flow.py`, `mech_more.py`, `mech_tools.py` | Mechanics: a constrained sketch to a part with features; an assembly with joints and its motion, a 2D drawing; trim, fillet and linkages |
| `mixer_gaps_flow.py`, `nodes_gaps_flow.py`, `tempo_flow.py` | newer Mixer effects, sources and node effects; newer node operators read back in Studio; Ableton Link between two cores and beats from sound |
| `openmedia_flow.py`, `splat_flow.py`, `sim_flow.py`, `theatre_flow.py`, `translit_flow.py` | open media search (stand-ins for the libraries' APIs); Gaussian splats and OpenLift Studio jobs; simulation packs; a 5Dx 4D theatre against a stand-in Control Server; typing Indian languages in Roman letters |
| `passport_flow.py`, `planner_flow.py`, `sandbox_flow.py`, `sky_flow.py`, `story_flow.py`, `tour_flow.py`, `ar_flow.py` | passports (cards, a keyboard reader, a camera QR, phones, badges, take-home page); the Planner's checks, exports and stand finder; the physics sandbox; the planetarium and dome layers; story worlds; virtual tours and their web page; AR panels with a fake camera |
| `film_flow.py` | Film: media brought in from a folder (a ProRes file plays from optimised media), insert, append, ripple delete and undo, playback, a grade seen in the viewer, a serial node and a still, loudness measured, a 1280×720 H.264 + AAC render into media, EDL and OpenTimelineIO export and import, a Film layer playing the timeline in the Runner |
| `camera_masks.py` | Masks from a camera: objects found with the simulator and lit alone, or left dark; a live mask following a simulated visitor in the Runner; a real camera stream (Chrome's fake camera), the person model, moving and dimming the mask, no camera |
| `film_multicam.py` | Film: three cameras lined up by their sound into a multicam clip, edited in from the source viewer, the multicam viewer's angles (their colours checked), cuts with 2 and with 3 while playing, Alt+1 switching a piece, a keyboard shortcut added and kept by the core, the EDL listing each camera's file and times |
| `run_all.py [outdir] [names…]` | runs every flow above one after another, with a summary |

## Continuous integration

`.github/workflows/build.yml` runs the checks, the unit and core tests and the packaging on
Ubuntu 22.04 (.deb, AppImage), Windows (NSIS installer) and macOS 14 (universal app and .dmg)
for every push and pull request; a tag `v*` drafts a release with the packages. Step logs need a GitHub sign-in, so when the core tests
or the packaging fail, the error lines are also published as an annotation and the last 150
lines in the job summary, which anyone can read.

On Windows the native dialogs need the Common Controls v6 manifest; `src-tauri/build.rs` has the
linker embed `windows-app-manifest.xml` into every executable, test executables included
(otherwise they stop at start with `STATUS_ENTRYPOINT_NOT_FOUND`).

## Desktop test (`tests/desktop/runner_smoke.sh`)

Runs the real app (Tauri + WebKitGTK) on a virtual X display: the Runner opens one borderless
window per pretend monitor, Studio opens its window; screenshots are kept.

```sh
sudo apt install xvfb xdotool imagemagick
tests/desktop/runner_smoke.sh src-tauri/target/debug/openexhibit /tmp/oex-desktop
```

Several end-to-end tests need extra programs: `mosquitto` (MQTT in `data_flow.py`), and they
start stand-ins written in Python for e-mail, webhooks, PJLink projectors, Art-Net and sACN
receivers and OSC controllers.

## Results for 2.0.0 (22 December 2026)

Run on Ubuntu 24.04 with two CPU cores and no GPU (pages render with SwiftShader in Chrome for
Testing), FFmpeg 6.1 on the PATH, and throwaway PostgreSQL 16 and MariaDB 10.11 servers for the
database tests.

| Check | Result |
|---|---|
| `npm run check` | no errors |
| `npm test` | 57 files, 555 tests pass — with `glslangValidator` (every shader compiles) and `OEX_AVR_BUILD` (generated sketches and the live-test firmware compile for the Uno and Mega) |
| `cargo test --locked` | 109 tests pass (with `OEX_TEST_PG` and `OEX_TEST_MYSQL`); one Ableton Link test needs multicast and runs with `--ignored`; the core builds without warnings |
| End-to-end, debug app | all 71 flows of `run_all.py` pass with no page errors (`film_flow` and `film_multicam` among them) |
| End-to-end, release app | `studio_smoke`, `app_services`, `cluster_booth`, `dmx_flow`, `expeyes_flow`, `film_flow` and `film_multicam` pass |
| Desktop test, release app | the Runner opens three borderless outputs on pretend monitors; Studio's window opens (Tauri and WebKitGTK on Xvfb) |
| Packaging | `npx tauri build --bundles deb`: the release app is 192 MB (pages, players and the vendored hand, face and pose models embedded), the .deb 80 MB; it depends on `ffmpeg` |

Found and fixed during these runs:

* Video frames were too light in the Mixer, Film, node networks, holograms, video tours and camera
  layers: three.js uploads video without decoding sRGB (only its own materials decode it), so our
  shaders read encoded values as linear light. Video and camera sources are now decoded once per new
  frame, like every other source; a camera layer's chroma key compares the camera's own values.
* The core could hang while opening an exhibit: the network beacon held a read lock on the exhibit
  and took it again while the opening waited for it (and the first message to live pages did the
  same with the site). Both now gather what they need before taking the locks. The test harness
  now gives up on a core that does not start within 30 s instead of waiting for ever.
* The port list of *Run on ExpEYES…* could replace a port chosen at once with the first port found.
* Three flows depended on their surroundings (the harness's error type, a pixel between two
  buttons whose colour follows the time of day, and a serial port this computer has); they now
  check what they mean to.

Not tested here:

* The Windows and macOS builds (CI builds them on every push); Spout and Syphon at run time; NDI
  (needs the NDI runtime); the Linux virtual camera (no v4l2loopback module here).
* Real hardware: projectors, cameras (calibration and alignment ran with simulated cameras), touch
  screens, sound and MIDI devices, DMX fixtures (packets are checked as bytes), Arduino, ESP32,
  ESP8266 and Pico boards (sketches compile for AVR here; MicroPython runs in a stand-in; uploads
  with the Arduino CLI were not run), a Raspberry Pi's GPIO, an ExpEYES-17 (the protocol is checked
  against bytes worked out from its source and against a simulated device), PJLink projectors and
  an e-mail server (stand-ins).
* Large real-world SWF and Shockwave files (only small test movies), and diorama parts on a real
  3D printer (the parts are checked to be closed solids that fit together).
* Film with real camera footage and long timelines, hardware encoders (NVENC, Quick Sync, AMF,
  VideoToolbox, VAAPI: only FFmpeg's arguments are checked), recording from a real microphone, and
  the FFmpeg builds that CI places beside the Windows, macOS and AppImage apps.
* Speed on exhibit computers with real graphics cards.

## On site (what tests cannot cover)

Real projectors and cameras, touch screens, sound devices, serial and MIDI hardware, and the
Wi-Fi of the building. Before opening an exhibit: run Setup on every computer, check *White* and
*Gradient* patterns for even blends, try a phone on the visitors' Wi-Fi, arm and test each
output, pull the network cable of a follower and check it recovers, and leave the exhibit
running overnight.
