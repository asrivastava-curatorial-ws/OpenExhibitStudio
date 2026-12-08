# OpenExhibit Studio — user manual

1. [Ideas in two minutes](#1-ideas-in-two-minutes)
2. [Studio](#2-studio)
3. [Scenes and layers](#3-scenes-and-layers)
4. [Interactions, variables and timelines](#4-interactions-variables-and-timelines)
5. [Installation: screens, computers, outputs, surfaces](#5-installation)
6. [Projection: warping, masks, blending, colour](#6-projection)
7. [Camera alignment](#7-camera-alignment)
8. [The Runner and on-site setup](#8-the-runner-and-on-site-setup)
9. [Several computers](#9-several-computers)
10. [Live audience](#10-live-audience)
11. [Green-screen booth](#11-green-screen-booth)
12. [Books](#12-books)
13. [Hardware](#13-hardware)
14. [Publishing and updating](#14-publishing-and-updating)
15. [Keyboard](#15-keyboard)
16. [Troubleshooting](#16-troubleshooting)

---

## 1. Ideas in two minutes

* An **exhibit** is a folder: `exhibit.json` and `assets/` (pictures, videos, sounds, models,
  fonts, PDFs, web interactives). **Save** (Ctrl+S) writes it; meanwhile Studio keeps a recovery
  copy of every change and offers it back after a crash or power cut.
* A **screen** is content with its own navigation — a kiosk, a wall, a globe's map, a dome master.
  A screen shows one **scene** at a time; scenes of the same size belong to that screen.
* An **output** is a physical display: monitor, touchscreen, projector or LED wall. Each output
  shows a screen (all of it or a part — *view*) or, for curved and 3D surfaces, what a virtual
  projector sees of a **surface** textured with a screen.
* A **computer** (node) runs the Runner and drives its outputs. Any mix works: one PC with four
  projectors and a touchscreen; six PCs each with one projector; kiosks on separate PCs sharing
  one visit.
* Layouts (templates) are starting points made of these pieces. Everything can be added, removed
  and changed afterwards; *Custom* starts blank.
* What the exhibit **is** lives in the exhibit; how a **site** is calibrated (which display, warp,
  blend, colour, ports, cameras) lives on the exhibit computers (the *site profile*). Sending a
  new version never overwrites calibration.

## 2. Studio

The rail on the left holds the workspaces (Ctrl+1…9):

| Workspace | For |
|---|---|
| Home | New exhibit (blank or from a layout), open a folder or `.oex`, recent exhibits, examples, import a 0.3 project |
| Screens | Scenes of each screen, layers, the canvas editor and the inspector |
| Interactions | When–If–Do rules, variables, an event trace while Try it runs |
| Timeline | Cues, keyframe tracks and markers; transport while Try it runs |
| Media | Every file of the exhibit: previews, where each is used, replace, PDF → pages, remove unused |
| Installation | Screens, computers, outputs, 3D surfaces; Displays, Picture layout and 3D stage views |
| Hardware | Devices and channels, connection on this computer, live values, arming, firmware |
| Audience | Live audience decks and running a session (presenter console) |
| Booth | Green-screen booth settings, camera keying, test shots, captures |
| Book | Pages of a book screen, PDF → pages, page turning, printed-book detection |
| Publish | Exhibit settings, plug-ins and apps, check, package, run here, send to Runners |

The top bar shows the save state, undo/redo, **Find** (Ctrl+K — jump to any scene, layer,
output, device, file …), problems to fix, **Try it** (F5) and **Save** (Ctrl+S; Ctrl+Shift+S
saves as).

**Try it** loads the exhibit into the live session: a floating window plays every output (click
to touch, focus it to send keys), edits apply at once, *New visit* resets. While Try it runs,
Installation → Displays is live too, and *Show on this computer's displays* opens real
full-screen outputs that follow your edits (press Esc on an output to close them again).

## 3. Scenes and layers

In **Screens**, the left column lists each screen with its scenes (★ = first scene; double-click
to rename) and the layers of the current scene (top = front). The canvas:

* drag to move (snaps to 8 px and to other layers' edges and centres; hold **Alt** to move freely),
  eight handles to resize (**Shift** keeps proportions), the round handle to rotate (15° steps);
* click selects, **Shift**-click adds, drag on empty space selects an area; arrows nudge (Shift ×10);
* **Ctrl+C / Ctrl+V / Ctrl+D** copy, paste, duplicate; **Delete** removes; **Ctrl+A** all;
* wheel zooms, **Space**-drag or right-drag pans, *Fit* fits;
* drop files from your computer onto the canvas to add pictures, videos, sounds and 3D models.

The inspector edits the selected layer (position, opacity, visible at start, locked and its own
settings) or, with nothing selected, the scene (size, background, the transition that opens it,
notes). Several layers: align and distribute.

When the exhibit has several languages (Publish → Languages), text fields show one box per
language and the action *Set language* switches them. Write `{name}` in any text to show a
variable, e.g. `Score: {score}`.

Layer types: Text · Picture · Video · Sound · Shape (also invisible hotspots) · Button · Slider ·
Switch · Text box (on-screen keyboard on touchscreens) · Drawing pad · Gallery · Gauge · Live
chart · QR code (`{audience.url}` = live audience link) · Clock/timer · 3D model (GLB, glTF, OBJ) ·
Globe · Solar system · Particles · Fractal · Camera (green screen or AI cut-out) · Live audience
board · Booth panel · Web interactive · Plug-in.

Videos and sounds can **follow a timeline**: they stay frame-locked to it on every output and
every computer.

Custom fonts: add TTF/OTF/WOFF files in Media; they appear in every font list by file name and
fall back to Noto Sans for missing letters.

## 4. Interactions, variables and timelines

Simple navigation needs no rules: give a button actions under **When pressed** (Go to scene, Go
back, Next page …). Everything else is an **interaction**, shown as a sentence:

> When **a hardware input changes (dial)** and **dial is more than 50** → **set rock to
> "Sandstone"; send 1 to lamp**.

*When* — a layer is pressed or changed, a key, a hardware input, a scene opens, a variable
changes, a timer, a timeline marker or end, a screen idles, a new visit, a book page, live
audience events, booth events, or a custom event (from other rules, plug-ins, apps or OSC).

*If* — compare the event's value, variables or fixed values (is, is not, less, more, between,
contains).

*Do* — the actions listed in the Interactions editor; **Wait** pauses the rest of the list.
Chains are limited to 512 steps and 16 levels, so loops cannot freeze an exhibit.

**Variables** start each visit with their starting value; tick **keep** to carry a value across
visits (counters, totals). Controls bound to a variable (slider, switch, text box, drawing pad)
set it directly.

**Visits**: *Publish → Start a new visit after* resets everything after that many idle seconds;
each screen can also return to its first (or a chosen) scene after its own idle time
(Installation → screen).

**Timelines** (Timeline workspace): cues run actions at times, tracks animate x, y, width, height,
rotation, opacity and scale of layers (keyframes with easing), markers can trigger rules. Choose
*Start with the exhibit* for attract loops. Click the ruler to place the playhead; drag cues,
keys and markers.

## 5. Installation

The tree lists **Screens**, **Computers & outputs** and **3D surfaces**; the inspector edits the
selection.

* **Screen**: name, size in pixels (changing it can scale its scenes), first scene, idle time
  and target, *wraps around* for 360° rings. ＋ Touchscreen / Monitor / Projector adds an output
  showing it.
* **Computer**: name and id. On site, each Runner is told which computer it is (Runner home →
  This computer).
* **Output**: kind, computer, display (by number, or by the monitor name the system reports),
  part of a display (regions: several outputs on one big display), resolution, rotation and
  mirroring (ceiling mounts, rear projection, Pepper's ghost), touch, sound, and what it shows:
  a screen (with *view*, the part of the screen), a 3D surface (with its virtual projector), or
  an **external app** (Godot, Unity …: the display is left to the app, which that computer starts
  and stops — see [PLUGINS.md](PLUGINS.md)).
* **3D surface**: flat, curved (cylinder, any arc up to 360°), sphere, dome (any coverage and
  tilt), room walls (choose faces), or an imported 3D model with UVs; position, rotation,
  content facing outward or inward, the screen it shows and how (UV wrap, 360° equirectangular
  or dome-master fisheye, aimed from the **viewer position**).

Views:

* **Displays** — every output as it will look (pick a computer to filter). Select an output to
  drag its corner pin, grid or masks right on the preview; *Blend weights* shows the blending in
  grey; *Camera alignment…*; *Show on this computer's displays*.
* **Picture layout** — each screen with the part each output shows; drag and resize the boxes
  (they snap to each other), see overlaps in %, arrange side by side / stacked / grid / 360°
  ring, and set the screen to exact 1:1 pixels for the outputs.
* **3D stage** — surfaces, projectors with their light cones (each projector paints the
  surfaces in its colour; brighter = overlap), the viewer; move projectors, aim points and
  surfaces with the gizmo.

*Start from a layout…* replaces the installation with a template while keeping scenes and
content (screens with the same name and size keep their scenes).

## 6. Projection

Every output has (Installation inspector or Runner Setup):

* **Warp** — corner pin (keystone) plus an optional smooth grid (3×3 up to 17×10) for curved
  or uneven screens. Drag points on the output; arrows move the selected point by one pixel
  (Shift ×10, Alt ¼), Tab selects the next, Shift while dragging is fine control, double-click
  resets a grid point.
* **Masks** — polygons that black out parts of the output (doors, frames, irregular screens);
  *keep inside* for round or shaped screens; soft edges.
* **Blending** — *Automatic* computes, for every pixel, how much light each projector should give
  so the sum is even (a partition of unity with smooth S-curves, then projector gamma). It covers
  side-by-side rows, columns, grids with four-way corners, 360° rings across the seam, stacked
  projectors (*Stack*: same picture at double brightness), separate *blend groups*, and projectors
  on 3D surfaces (computed where their light actually overlaps on the surface). *Manual* sets
  feather widths per edge. Settings: curve shape, width of the blend inside the overlap, projector
  gamma (2.2 for most; raise if seams look bright).
* **Colour** — brightness, contrast, saturation, gamma, red/green/blue gain, and *black level
  lift* to even out dark scenes where projector black adds up in overlaps.
* **Test patterns** — alignment grid across the whole screen (overlapping projectors show the
  same lines), white, gradient, checker, colour bars, black; *Identify* shows each output's name.

Typical order on site: displays and resolution → corner pin each projector to the screen edges
(grid pattern) → grid warp for curvature → check *White* and *Gradient* for an even blend →
adjust gamma/curve → colour match → black level lift last.

## 7. Camera alignment

For flat screens and walls with one or more projectors:

1. Place a camera (USB webcam is fine) where it sees the whole screen; lock its focus, exposure
   and white balance if it allows.
2. Runner: F10 → Setup → **Camera alignment…** (or Studio: Installation → Displays → Camera
   alignment…, with the outputs showing on their projectors).
3. Choose the screen and the camera, then click the screen's corners in the camera picture:
   top-left, top-right, bottom-right, bottom-left (drag to adjust).
4. **Measure**: each projector shows printed-style markers for a moment (the others go black).
5. Check the result (markers found, error in projector pixels, the part of the screen each
   projector shows) and **Apply**. Every projector gets its corner pin and its part of the
   picture; overlaps blend automatically.

It assumes a flat screen. For slightly curved screens refine with the grid handles; for domes,
rings, globes and objects use the 3D stage and the grid warp.

## 8. The Runner and on-site setup

`openexhibit run [exhibit]` (or the *OpenExhibit Runner* launcher) plays an exhibit: one
borderless window per display with the outputs assigned to that display. Without an exhibit it
shows its **home** window: the playing exhibit (*Previous version* rolls back to the version
installed before), exhibits on this computer, **Start-up** (play this exhibit in kiosk mode when
the user logs in), **This computer** (which computer of the installation it is), **Network**
(pairing code, join, leave) and the **Log**.

* **F10** — operator panel: password (set it once; kiosk mode asks for it), Setup, identify
  displays, new visit, arm/disarm hardware outputs, delete booth captures, home, quit.
* **F12** — switch all hardware outputs off at once.
* **Setup** — every output of the installation (this computer's and the others'), display
  assignment, picture, warp handles drawn right on the output, blending, colour, masks, test
  patterns, camera alignment, *Reopen windows*. Changes save immediately into this site's
  profile and reach every computer; the exhibit itself does not change.

Kiosk mode (`--kiosk`): outputs stay on top and cannot be closed without the operator password.

## 9. Several computers

1. On the main computer: Runner home → Network → **Pair a computer or Studio** — it shows a
   6-digit code for ten minutes.
2. On each other computer: Runner home → Network → it lists the computers it finds; enter the
   code (or type the address). It becomes a *follower*: it copies the exhibit from the main
   computer and installs every new version automatically.
3. Tell each computer which computer of the installation it is (This computer), so it opens its
   own outputs.

The main computer runs the one shared visit: presses, inputs and timers on any computer go to it
and the state comes back to all. A common show clock keeps videos and timelines in step.
Calibration made in Setup on any computer is stored on the main computer and shared.

Studio pairs the same way (Publish → Send to Runners) and sends new versions with **Send**.

## 10. Live audience

**Audience → Slides**: decks of slides. Quiz slides score (faster answers earn more with *speed
bonus*): pick answer, pick answers, pick a picture, type answer (small typos accepted), number
(± tolerance), correct order, match pairs, categorise, pin on image. Opinion slides: poll, word
cloud, scales, ranking, brainstorm (with voting), Q&A. Present: content, spinner wheel. Each
slide can have a time limit, points, an explanation and presenter notes; the preview shows the
board. *Import…* takes Aiken quiz text, CSV, PowerPoint (titles, text, first picture) and PDF
(one picture per page). *Settings*: leaderboard after each question / at the end / never, speed
bonus, self-paced, anonymous, reactions, Q&A, teams, light or dark board.

**Run a session**: choose the deck and the network address phones use (the museum Wi-Fi). The
presenter console shows the board, one big **Next** (it does the sensible step: start, show
results, leaderboard, next slide), timer pause and +10 s, stop answers, spin, people (online,
answered, score, remove), Q&A moderation (show, answered, hide), idea moderation, scores, and
CSV exports (every answer; summary). Keys: Space/→ next, ← back, R results, L leaderboard,
P pause. *Open board window* or `http://<address>/board` shows the board on any screen
(`?view=join`, `?view=leaderboard`, `?view=qa`, `?theme=light`); the **Live audience board**
layer shows it inside an exhibit — on a monitor, a blended wall or a dome.

Visitors scan the QR code (or open the address and type the code), choose a name, team and
avatar, and answer. Phones reconnect by themselves; sessions are saved continuously and can be
resumed after a restart (*Earlier sessions*). Nothing leaves the museum network.

## 11. Green-screen booth

**Booth → Make a booth scene** builds a scene on the booth screen: backgrounds (your pictures, or
three placeholder colours to replace), a keyed camera, the booth panel (countdown, flash, "scan to take it
home" QR code) and buttons (◀ background, Photo, Video, background ▶). Then:

* **Camera and keying**: choose the camera, click the backdrop in the picture (or *Detect from the
  edges*), adjust tolerance, edge softness and spill; or use **AI cut-out** without a backdrop.
  Person size and position place the visitor in the scene.
* **Settings**: photos and/or short videos, countdown, video length, minutes to keep files,
  change background when nobody is there (presence detection), backgrounds (any layers).
* Visitors press Photo or Video, see the countdown and get a QR code; their phone opens the
  download page on the museum network. Files are deleted after the keep time.

Interactions can react to *booth: photo/video taken* and *someone steps in / leaves*, and the
actions *Green screen booth → photo, video, next/previous background, background n*.

## 12. Books

**Book** works on one screen whose scenes are the pages, in order (◀ ▶ move a page).

* **Pages from a PDF** — every page becomes a scene (or two per scene for open-book spreads).
* **Turning** — page-turn, slide, fade or cut; optional sound; *Add page-turn buttons on every
  page* (visible arrows or invisible tap edges). Keyboards and clickers: an interaction *When key
  → Next page*.
* **Printed book** — the projection or screen follows the page the visitor opens. Any input
  channel called `page` that sends the page number works:
  * **printed markers and a camera** — *Use printed markers and a camera* adds a *Book camera*
    device; *Print markers* prints one marker per page (stick each in the same corner of its
    page);
  * **sensors or an RFID reader** — name the channel `page` in Hardware.
* **Projected book** — use the *Projected book* layout, then warp and mask onto the pages.

## 13. Hardware

**Hardware → ＋ Device** offers ready-made devices: Arduino with the OpenExhibit firmware, ESP32
over Wi-Fi (OpenExhibit firmware over MQTT), Wi-Fi sensors (MQTT), Arduino with StandardFirmata,
OSC controllers, DMX lights (Art-Net, sACN), Modbus PLCs, MIDI controllers, game controllers
(HID), show control over TCP, book camera (markers), motion camera (floors and walls), and a
virtual test device. Each device has a connection (transport and protocol), a computer it is
plugged into, and **channels** — named inputs and outputs used by interactions, gauges and
charts. Channel names are shared by the whole exhibit.

* **Connection on this computer** — ports, addresses and passwords are stored per computer, never
  in the exhibit. Serial ports, MIDI and HID devices are listed for picking.
* **Channels** — direction, address (see the hint for the transport), range, smoothing,
  debounce, scale and offset.
* **Live values** — inputs as bars (with test sliders that pretend an input), outputs with test
  sliders (when armed).
* **Safety** — outputs only move when **armed** (Hardware, operator panel); they switch off when
  disarmed, when a device disconnects and when the exhibit closes; F12 in the Runner.
* **Firmware** — the OpenExhibit firmware for Arduino Uno, Nano, Mega and ESP32 is included:
  choose the board and port, *Compile and upload* (needs Arduino CLI; the panel lists the
  commands to install it). *Block editor…* makes your own sensor sketch from blocks.

Details for every transport and the OES1 protocol: [HARDWARE.md](HARDWARE.md).

## 14. Publishing and updating

**Publish** has the exhibit settings (title, languages, visit reset, first timeline, hide the
pointer), plug-ins and external apps, **Check** (missing files, broken references, outputs
without computers, quiz slides without answers …; click to go there), **Package** (one `.oex`
file to copy by USB), **Run on this computer** (show on displays, start a Runner) and **Send to
Runners** (pair once, then Send). Installed versions are kept on each Runner (the last three);
Runner home can roll back.

## 15. Keyboard

| Where | Keys |
|---|---|
| Studio | Ctrl+S save, Ctrl+Shift+S save as, Ctrl+Z / Ctrl+Y undo/redo, Ctrl+K find, F5 Try it, Ctrl+1…9 workspaces |
| Scene canvas | arrows nudge (Shift ×10), Delete, Ctrl+C/V/D, Ctrl+A, Esc, Alt free move, Shift keep proportions, Space-drag pan, wheel zoom |
| Warp handles | arrows 1 px (Shift ×10, Alt ¼), Tab next point, Shift-drag fine, double-click reset grid point |
| Runner | F10 operator panel, F12 hardware off, F11 full screen (not kiosk) |
| Presenter | Space/→ next, ← back, R results, L leaderboard, P pause |

## 16. Troubleshooting

* **Phones cannot join** — phones and the computer must be on the same network; choose the
  computer's Wi-Fi address when starting the session; allow TCP 8790 in the firewall; some
  guest Wi-Fi networks isolate devices (client isolation) — use a dedicated access point.
* **Runners do not find each other** — allow UDP 47809; or type the main computer's address in
  Network → Join.
* **A video stays black** — use MP4 (H.264) or WebM (VP8/VP9/AV1). On Linux install
  `gstreamer1.0-libav` and `gstreamer1.0-plugins-good` (the .deb depends on them).
* **Camera not found** — another program uses it, or the system denied access; choose it by name
  in the booth/vision settings.
* **Serial port busy or denied (Linux)** — add yourself to the `dialout` group:
  `sudo usermod -aG dialout $USER`, then log out and in.
* **Seams look bright** — raise projector gamma (2.4–2.6) or the blend curve; check that both
  projectors show *White* equally (colour gain).
* **Problems list** — Publish → Check lists what to fix, each with a link.
* **Trying a multi-display layout on one screen** — start the Runner with pretend monitors side
  by side: `OPENEXHIBIT_FAKE_MONITORS=1280x720,1280x720,1280x720 openexhibit run exhibit/`.
* **Logs** — Runner home → Log; the data folder (`~/.local/share/OpenExhibit` on Linux,
  `%APPDATA%\OpenExhibit` on Windows) holds site profiles, installed packages, sessions and
  settings.
