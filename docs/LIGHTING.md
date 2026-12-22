# DMX lights

LED strips, bars, matrices and lights can take their colours from a picture of the exhibit (a mixer
composition, a screen, an output or a node network) and go out over **Art-Net** or **sACN (E1.31)**
to LED controllers and DMX nodes. A lighting desk can also drive the exhibit: its faders become
controls you map like MIDI.

Everything is in **Mapping › 6 DMX lights**.

## Sending

1. **+ New DMX output**: an output is a set of lights on one picture, sent the same way.
   * **Picture**: what the lights show.
   * **Protocol**: Art-Net or sACN. **Send to**: the controller's or node's IP address (add `:port`
     for another port); empty sends Art-Net as a broadcast and sACN to each universe's multicast group.
   * **Frames a second** (DMX carries at most 44), **Master** brightness, **Colour response** (gamma:
     1 sends the picture as it is; about 2.2 suits most LED strips), sACN **Priority**, **Send**.
2. **+ Add lights**: choose a fixture type (yours, or one from the library: RGB and RGBW pars,
   dimmers, strips, bars, matrices), how many, and how to place them. New lights get the channels
   after the output's last light.
3. Drag a light on the picture to move it, its corners to size it and the round handle to turn it
   (Shift: steps of 15°). Its pixels show the colours they send; the selected light shows its wiring
   from the first pixel (circled).
4. Each light has a **universe** and **first channel**. Its pixels follow on; a pixel that does not
   fit in what is left of a universe starts the next one at channel 1 (170 RGB pixels a universe),
   as LED controllers expect. The list shows each light's channels (`0.1–0.510, 1.1–1.90`) and warns
   when two lights share one. **Patch in order** gives every light the channels after the one before it.
5. **Universe channels** shows the 512 channels of a universe as they go out (hover for a value).

The lights are sent by the page that runs the exhibit (the Runner's main window, else the Studio,
else `/streams.html`). The core repeats the last frame every second, so receivers keep it while a
page reloads; switching an output off sends one dark frame.

## Fixture types

**Fixture types…** lists the kinds of light the exhibit uses. For each:

* **Pixels across** and **down** (a strip is n × 1, a single light 1 × 1).
* **Colours of a pixel**: the channels of one pixel in wire order, as letters: `r g b` (red, green,
  blue), `w` white, `a` amber, `i` intensity (single-colour lights), `c m y` (cyan, magenta,
  yellow), `x` unused. White and amber are taken out of the colour where they can make it.
* **Wiring**: row after row, rows back and forth (snake), or the same by columns, and the corner
  of the first pixel. The preview numbers the pixels in order.
* **Precision**: 8-bit, or 16-bit with two channels (coarse, fine) a colour.
* **Channels before and after the pixels**: fixed values (strobe off, a mode), or a **dimmer**,
  which then carries the light's brightness (its pixels go out at full level).

## DMX in from a lighting desk

In **Mixer › Mappings**, choose **DMX in from a lighting desk**: Art-Net (UDP
6454) or sACN (UDP 5568), and the universes to listen to (`1-4, 7`; sACN joins them; Art-Net takes
every universe when empty). Then press **🎹 Map**, click a control and move a fader on the desk: the
channel becomes an input `DMX universe.channel` (0–255 as 0–1), mapped like a MIDI knob. Packets
this program sends itself are ignored.

If another program on this computer already uses the port, DMX in shows *port busy*.
