# Mixer

The **Mixer** workspace plays clips on layers, like a VJ media server: compositions of layers,
columns and decks of clips, effects, blend modes, a crossfader, tempo and controller mappings. A
composition shows in exhibits through a *Mixer* layer on a screen, as an output stream, as DMX
lights or as a clip in another composition.

## The grid

* **Layers** run bottom (Layer 1) to top; each has ✕ (clear), **B** (bypass), **S** (solo), an
  opacity fader, a blend mode, a transition between clips, *Clips start on* (now, next beat, next
  bar) and an autopilot (next, previous, random or first clip after a clip has played).
* **Columns** play every clip in them at once (click the column header). **Decks** are sets of
  columns; switching deck keeps what is playing.
* **Clips**: click to play. *Trigger* normal, piano (plays while held) or toggle; *Start on* the
  layer's setting, now, next beat or next bar. Drag files, generators, scenes, node networks,
  animations, other compositions, live streams and cameras from the browser onto a slot.
* Right-click layers, columns, decks and clips for more.

## Layer groups

Right-click a layer: **New group with this layer** or **Group with the layer below** (or *Join the
group below*). A group's layers are mixed together first and come into the composition with the
group's own opacity, blend mode, crossfader side and **group effects**; its header row has ✕ (clears
its layers), **B**, **S** and an opacity fader, all mappable. Click the group's name for its
panel. *Leave the group* works for the top and bottom layers of a group; *Ungroup* keeps the layers.

## Layer router

**Sources › Layer router** lists the composition's groups and layers. A router clip shows what that
layer or group shows (its clip and effects, before its opacity), so one picture can be used again
with other effects or masks. Layers below show this frame; layers above show the frame before. A
bypassed layer or group keeps playing for its router clips.

## Clips

**Transport**: play forwards, pause, backwards; loop, bounce, play once, once and hold; speed; in
and out points on the scrub bar. **Timing**:

* *Its own speed*.
* *Locked to the tempo*: the clip lasts the given number of beats.
* *Locked to the timecode*: see [TIMECODE.md](TIMECODE.md).

**Cue points**: eight buttons under the transport. While the clip plays, an empty button sets a cue
where the clip is; a set button jumps there (map it to a controller pad); right-click clears it.
Rules and mappings can also use *Mixer: jump to a cue point on a layer*.

## Effects and sources

Drag effects onto a clip, a layer, a group or the composition. Each parameter can be mapped, linked
to a dashboard knob or moved by a modulator (LFO, beat or audio).

* **Colour**: brightness & contrast, hue & saturation, invert, colourise, tint, threshold,
  posterise, levels, RGB split, sepia, duotone, solarise, fade to colour, colour cycle, gradient
  map, heat camera, swap channels.
* **Distort**: mirror, kaleidoscope, wave, twirl, pixelate, bulge, ripple, polar, tile,
  transform, flip, noise displace, scroll, chromatic aberration, noise warp.
* **Blur**: blur, radial blur, glow, sharpen, directional blur.
* **Stylise**: edges, emboss, halftone, scan lines, video tape, film grain, vignette, glitch, LED
  dots, hexagons, character art, dither, old TV screen, cartoon, painting, neon edges, night vision.
* **Time**: strobe, feedback trails, echo, beat zoom, freeze frame, stutter.
* **Key** (chroma, luma) and **Mask** (shape mask, letterbox & crop).
* Imported **ISF** and **Shadertoy** shaders (Sources › Shaders…).

Generators: solid colour, gradient, colour flow; checkerboard, stripes, rings, cells, polygon, test
card, dot grid, moving bars; noise, plasma, tunnel, star field, clouds, fire, Lissajous, metaballs,
radar sweep; audio spectrum, round spectrum; text, clock, **text animator** (text that comes in
letter by letter: typewriter, fade, rise, bounce, wave, zoom, random, from the middle; then stays,
fades or goes letter by letter), code rain and countdown.

**Screen capture**: *Sources › Screen capture › + Capture…* sends a screen, window or browser tab
(chosen in the system's picker) as a live stream every page can use, while that Studio is open. It
needs a window that can capture (Chrome, Edge, Firefox, or the Windows app); otherwise send the
screen from OBS by WHIP, OMT, NDI, Spout or Syphon (see [VIDEO.md](VIDEO.md)).

## Blend modes and transitions

Normal, add, screen, multiply, overlay, lighten, darken, difference, subtract, exclusion, colour
dodge, colour burn, hard light, soft light, luma key, mask. Transitions: cut, fade, wipes (left,
right, up, down), dissolve, zoom, pushes (left, right), iris, blur.

## Control

* **🎹 Map**, then click a control and move a MIDI knob, press a pad, move a lighting-desk fader
  (DMX in) or press a key. **Mappings** lists them.
* **OSC** (UDP 7000 by default): `/oex/mixer/launch L C`, `/column C`, `/clear L`, `/clear-all`,
  `/xfade x`, `/tap`, `/resync`, `/bpm n`, `/deck n`, `/next L`, `/previous L`, `/random L`,
  `/layer/L/opacity x`, `/layer/L/bypass`, `/layer/L/solo`, `/opacity x` (layers and columns count
  from 1; `/oex/comp/<n>/…` for another composition), and `/oex/timecode/…`.
* **● Rec** records the output to a video file in the exhibit; **Streams…** sends outputs to other
  programs; **Show on a screen…** puts the composition on a screen of the exhibit.
