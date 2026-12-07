# Changes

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
