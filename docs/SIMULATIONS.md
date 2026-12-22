# Simulations

A **Simulation** layer shows an interactive science or engineering simulation on a kiosk: its picture, its
controls and read-outs, its plots and its guided experiments. Simulations come as **packs** in the pack format of
Simulatorium (a `.simpack` file: a zip of a folder with `simulation.json` and the scripts of the simulation), so
packs written for Simulatorium run here, and packs written here run in Simulatorium.

## Adding a pack

*Media → ＋ Add files* takes `.simpack` files; *＋ Add a folder* takes a pack's folder (with `simulation.json`) and
keeps it as one `.simpack` among the exhibit's media. The *Simulations* tab shows the packs with their pictures;
*Put on a screen* adds a Simulation layer covering the scene being edited.

The layer's settings: the simulation and its scene (the variants listed in `simulation.json`), a back button in
the simulation's title bar (its words; pressing it runs the layer's *actions*, e.g. *Go to scene: Menu*), the
title bar, the controls panel and the plots, colours (dark or light), text size, sound and volume, starting
afresh after so many seconds without a touch (with the title screen between visitors), a guided experiment to
open with, and whether the simulation sees and sets the exhibit's variables.

Simulations run on kiosk outputs (a page over the output, as web interactives do): they cannot be warped or
blended. Give the layer the whole scene and use its back button to leave.

## In rules

- Media actions: *Start afresh*, *Open a guided experiment* (its id).
- Events: `experiment-start`, `experiment-step`, `experiment-finish`, `experiment-stop` (the value is the
  experiment's id), and any event the pack raises.
- *Changes* (with the scene's id) when the visitor picks another scene.
- Touches inside the simulation keep the screen from going idle.

## What a pack may do

The runtime offers the whole pack API (version 1): `sim.ui` (panels, tabs, dock, cards, sliders, toggles,
choices, buttons, read-outs, bars, annunciators, tables, columns, strip and x–y plots, terminals), `sim.canvas`,
`sim.loop`, `sim.guide`, `sim.three` (three.js with orbit controls, labels, taps, VR where the device has it),
files of the pack (`sim.asset`, `sim.text`, `sim.json`, `sim.bytes`), `sim.store` (kept per pack on each
screen), status, toasts, sounds, scenes, and the helper modules `simulatorium/index.js`, `schematic.js`,
`steam.js` (IAPWS saturation properties), `atmosphere.js` (1976 standard atmosphere), `shell.js` and
`yaml.js`; `three`, its add-ons (orbit controls, glTF loader, geometry and skeleton utilities, meshopt) and
`astronomy-engine` when the pack names them under `"uses"`. `simulatorium/thermo.js` (chemical equilibrium) is
not part of this runtime: such simulations run in Simulatorium itself (below).

In OpenExhibit a pack also gets `sim.exhibit`: `vars`, `get(name)`, `set(name, value)`, `emit(name, value)` and
`on(fn)` (called when the variables change). Test for it, so the pack still runs in Simulatorium:

```js
if (sim.exhibit) sim.exhibit.set('period', period);   // a variable of the exhibit
sim.exhibit?.emit('resonance', frequency);            // an event its rules can react to
```

A pack runs in a sandbox: a frame with no origin of its own and a content-security policy that lets it load only
the runtime and what it makes itself. It cannot reach the network, the exhibit's other files, the page around it
or storage other than `sim.store`.

## Simulatorium itself

When a computer has Simulatorium, a Simulation layer can show one of its simulations with Simulatorium's own
Player (*Media → ⚗ Simulatorium…*): give the folder of its browser build (the folder with `player.html`) or the
address a running Simulatorium shares (`simulatorium --share`). This is a setting of the computer. The layer's
scene, title bar, idle time and title screen are passed to the Player.

## The examples

*30 · Simulation station*: a menu and two packs, an oscillation lab (a mass on a spring and a pendulum, with
plots and three guided experiments) and planet orbits in 3D (Kepler's laws, with a console). Their sources are
in `scripts/simpacks/`.
