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
* `src-tauri` (`cargo test`) — argument parsing, sessions (rules, conditions, waits, loops),
  packages (manifest, tampering, rollback), site profiles, audience scoring and fuzzy answers,
  OES1/text/Firmata/Art-Net/sACN wire formats.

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

## Continuous integration

`.github/workflows/build.yml` runs the checks, the unit and core tests and the packaging on
Ubuntu 22.04 (.deb, AppImage) and Windows (NSIS installer) for every push and pull request; a tag
`v*` drafts a release with the packages. Step logs need a GitHub sign-in, so when the core tests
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

## On site (what tests cannot cover)

Real projectors and cameras, touch screens, sound devices, serial and MIDI hardware, and the
Wi-Fi of the building. Before opening an exhibit: run Setup on every computer, check *White* and
*Gradient* patterns for even blends, try a phone on the visitors' Wi-Fi, arm and test each
output, pull the network cable of a follower and check it recovers, and leave the exhibit
running overnight.
