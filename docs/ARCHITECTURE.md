# Architecture

OpenExhibit Studio is one program: a Rust core inside a Tauri 2 shell, and web pages (TypeScript,
Preact, three.js) that the core serves to its own windows, to phones and to other computers.

```
             ┌──────────────────────────── openexhibit (one process) ────────────────────────────┐
             │  Tauri 2 shell: Studio window · output windows · Runner home · dialogs · start-up  │
             │                                                                                    │
             │  Rust core (src-tauri/src)                                                         │
             │   server.rs   axum on :8790 — pages, /api, /ws/live, media, access levels          │
             │   session.rs  the visit: scenes per screen, variables, rules, timelines, idle      │
             │   exhibit.rs  folders, .oex packages (SHA-256 manifest), install, rollback         │
             │   site.rs     site profiles (calibration, ports, cameras), node, operator password │
             │   windows.rs  monitors, output windows, app windows, external apps, autostart     │
             │   cluster.rs  UDP discovery, pairing, leader/follower, clock, deploy, proxy        │
             │   hardware/   transports (serial, MQTT, OSC, DMX, Modbus, MIDI, HID, TCP/UDP…)     │
             │   audience/   live sessions: rooms, scoring, sockets for host, board and phones   │
             │   booth.rs    captures, QR download codes, expiry                                  │
             └───────────────▲────────────────────────▲─────────────────────────▲─────────────────┘
                             │ HTTP + WebSocket        │                         │
        studio.html / runner.html                  join.html (phones)      other Runners
        (src/pages, src/studio, src/engine)        board.html, present.html, download.html
```

## Principles

* **One document.** `exhibit.json` (`src/shared/model.ts`) is the single source of truth. Studio
  edits it, the core runs its behaviour, the renderer draws it. There is no second format.
* **Content vs place.** What the exhibit is lives in the exhibit; how a site is calibrated
  lives in the site profile (`<data>/sites/<id>.json`), merged at run time
  (`site::effective_installation`, `src/shared/installation.ts`). Updates never lose calibration.
* **The core is authoritative.** Visitors' presses, keys and hardware inputs become events; the
  core (the leader of an installation) runs the rules and broadcasts the state; pages only draw.
  Many windows, computers and phones therefore always agree.
* **Composable installations.** Screens, nodes (computers), outputs and surfaces combine freely;
  templates (`src/shared/templates.ts`) are only starting points.
* **Offline and local.** No cloud service, no internet; phones use the museum network.

## Rendering (src/engine)

* `engine.ts` — one `Engine` per page: loads the document and site profile, keeps one
  `ScreenView` per screen and draws every output of its window.
* `screen.ts`, `scene.ts`, `layers/` — scenes render layers into a half-float render target per
  screen (transitions blend two scenes); canvas-based layers (text, charts, boards) are textures.
* `output.ts` — an output draws its source through a warp mesh (corner pin + Catmull-Rom grid)
  with masks, colour correction and **blending**:
  * flat (screen) outputs: every output that shares the screen is a *unit*; each pixel gets the
    partition-of-unity weight `w_i = f(d_i) / Σ f(d_j)` where `d` is the distance to the unit's
    edge inside its view (wrapping across the seam for 360° screens), `f` an S-curve with the
    chosen width and shape, then the projector gamma; stacked outputs share a unit, blend groups
    separate units;
  * surface outputs: the `ProjectorRig` renders the surface from the projector's point of view
    into colour and world-position targets; for every surface point the shader then finds all
    projectors of the same surface that reach it (inside their frustum and facing the point,
    by the surface normal) and weights them by distance to their image edges, so overlaps on
    rings, spheres, domes and rooms blend correctly. Imported meshes use the frustum test only.
* `math.ts` — homographies, warp evaluation, blend weights, camera alignment (`alignOutput`).
* `markers.ts`, `vision.ts` — ArUco markers (js-aruco2) for books and camera alignment, motion
  and presence for vision devices.
* `board.ts` — the live audience board, shared by the board layer, presenter and board page.

## Studio (src/studio) and pages (src/pages)

Preact with signals. `state.ts` holds the document, undo/redo (coalesced edits), selection,
saving and Try it. Workspaces: `screens.tsx` (canvas editor + inspector), `interactions.tsx`,
`timeline.tsx`, `media.tsx`, `installation.tsx` (+ `stage3d.tsx`), `hardware.tsx`,
`audience.tsx`, `booth.tsx`, `book.tsx`, `publish.tsx`, `home.tsx`; `check.ts` lists problems.
`src/ui/` holds widgets shared with the Runner (`calibrate.tsx` warp/blend/colour panel,
`align.tsx` camera alignment, `devices.tsx`).

Pages in the app's own windows are marked (`window.__OEX_SHELL__`); there `openWindow`,
`printHtml` and downloads go through the core, because a webview does not open pop-ups.

## Sessions

`session.rs` keeps per-screen scene stacks, variables, timelines (with show-clock start times so
every computer plays them in step), idle timers and the visit. Rules are matched by trigger;
actions run in order with `wait` scheduling the rest; chains are bounded (512 steps, depth 16).
The state is broadcast as `{t:'state'}` after each change.

## Installations of several computers

`cluster.rs`: Runners announce themselves by UDP broadcast (port 47809). Pairing with a 6-digit
code gives a follower the installation's cluster key. Followers forward events to the leader,
receive the state, download and install the leader's package, measure the clock offset (ping
round trips) and send site changes to the leader, which stores and redistributes them.

## Live audience

`audience/room.rs` is a pure state machine (slides, phases, answers, scoring with speed bonus,
fuzzy matching, word clouds, Q&A, ideas, spinner, teams); `audience/mod.rs` exposes sockets for
the host console, boards and phones (`/ws/aud`), with resend-on-change and ping/pong, and saves
every session to `<data>/audience/` so it survives restarts.

## Hardware

`hardware/mod.rs` configures one link per device of this computer, conditions inputs (scale,
offset, smoothing, debounce), raises `input` events, and routes outputs (only when armed) to the
computer the device belongs to. `protocols.rs` holds the pure wire formats (OES1, text lines,
Firmata, Art-Net, sACN); `transports.rs` the I/O. Vision devices run in a Runner window and send
their values over `/ws/live`.

## Testing

See [TESTING.md](TESTING.md).
