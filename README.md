# OpenExhibit Studio 1.0

Author and run museum and science-centre exhibits — touchscreen kiosks, video walls, blended
multi-projector walls, domes, rooms, globes and objects, live audience quizzes and polls on
visitors' phones, a green-screen photo booth, flipbooks and printed books, Arduino/ESP32 and
show-control hardware. Free and open source (MIT), offline, for Linux and Windows.

One app, two roles:

* **Studio** — where you make the exhibit: scenes and layers, interactions, timelines, media,
  the installation (screens, computers, monitors, projectors, 3D surfaces), hardware, live
  audience decks, the booth and books. **Try it** (F5) plays the exhibit while you edit.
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
| Extending | Plug-in layers (JavaScript modules drawing into a canvas, mapped and blended like any layer), local HTML5 interactives, external apps (Godot, Unity, anything) with an HTTP/WebSocket API. |
| Files | An exhibit is a folder (`exhibit.json` + `assets/`). A `.oex` package is a ZIP with SHA-256 for every file. OpenExhibit 0.3 projects import directly. |

## Install

Packages are built by the GitHub Actions workflow in `.github/workflows/build.yml` (artifacts of
each run; pushing a tag `v1.0.0` drafts a release with them), or build them yourself (below).

* **Ubuntu / Kubuntu 22.04+ (deb)**: `sudo apt install ./OpenExhibit*Studio_1.0.0_amd64.deb`
  (pulls WebKitGTK and the GStreamer video codecs; installs `/usr/bin/openexhibit`)
* **Any Linux (AppImage, codecs included)**: `chmod +x OpenExhibit*Studio_1.0.0_amd64.AppImage && ./OpenExhibit*Studio_1.0.0_amd64.AppImage`
* **Windows 10/11**: run `OpenExhibit Studio_1.0.0_x64-setup.exe` (installs for the current user; WebView2 is part of Windows 11).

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
* [Hardware and protocols](docs/HARDWARE.md) — transports, channel addresses, OES1, firmware
* [Exhibit format](docs/FORMAT.md) — `exhibit.json`, packages, site profiles
* [Plug-ins and apps](docs/PLUGINS.md) — plug-in layers, web interactives, external apps, HTTP API
* [Architecture](docs/ARCHITECTURE.md) — for developers
* [Changes](CHANGELOG.md) · [Licences](licenses/README.md)

## Testing

`npm test` (blending and mapping maths, camera alignment with a simulated camera), `cargo test`
(sessions, packages, audience scoring, protocols), the end-to-end tests in `tests/e2e`
(Playwright + headless cores: Studio, 14 multi-display layouts, live audience with two phones, two
computers with pairing and shared calibration, booth capture and download, hardware over
UDP/TCP/OSC, book markers, camera alignment, app services) and a desktop test of the real app on
a virtual display (`tests/desktop`). See [docs/TESTING.md](docs/TESTING.md).

## Licence

MIT © 2026 Abhisht Srivastava and contributors. Third-party components: [licenses/](licenses/README.md).
