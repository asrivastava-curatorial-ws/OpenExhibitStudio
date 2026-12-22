# Node networks

The **Nodes** workspace builds live visuals and exhibit logic by wiring operators, in the way of
node-based visual tools. Every operator shows its result as you work. The full list of operators,
with what each does, is in [NODE-OPERATORS.md](NODE-OPERATORS.md).

## Families

| Family | Makes | For example |
| --- | --- | --- |
| **TOP** | pictures | Noise, Ramp, Text, Movie File In, Stream In, Render; Level, Blur, Corner Pin, Fit; Composite, Over, Add, Matte, Layout; Feedback, Cache; GLSL |
| **CHOP** | channels: numbers that change over time | LFO, Noise, Timer, Beat, Clock, Random; Audio In, Mouse In, MIDI In, OSC In, DMX In, Timecode; Math, Filter/Lag, Spring, Trail, Delay, Lookup; Exhibit Out, OSC Out, MIDI Out, DMX Out, Exhibit Action |
| **SOP** | geometry | Box, Sphere, Polyhedron, Lathe, Sweep, File In (glTF, OBJ, STL, PLY); Transform, Noise, Copy, Point, Subdivide, Scatter, Fit; Particles |
| **DAT** | text, tables and scripts | Text, Table, File In, Web Client, JSON; Sort, Merge, Evaluate; Execute, CHOP Execute, DAT Execute, Parameter Execute; Serial, TCP/IP, UDP, WebSocket, MIDI In, OSC In |
| **MAT** | materials | Constant, PBR, Phong, Toon, MatCap, Wireframe, Points, GLSL |
| **COMP** | components | Geometry (with instancing), Camera, Light, Environment Light, Base (a sub-network), Replicator; panels: Slider, Button, Knob, XY Pad, Field, Radio Buttons |

A network shows wherever a picture can go: a **node network** layer in a scene, a clip in the
Mixer, an output stream (**Streams…**, or a Stream Out TOP) and DMX lights (**Mapping › DMX
lights**). Its output is the operator chosen in the network's panel, or its display-flagged TOP.

## Working in the editor

* **Tab** adds an operator where the mouse is (wired after the selected one). Drag from an output
  to an input to wire; drag to empty space to add an operator there.
* Flags on a tile: **D**isplay (the network's output), **B**ypass, **L**ock (keeps its last result),
  viewer on and off (double-click the picture).
* **Base** COMPs hold their own network: **I** goes inside, **U** comes back.
* Parameters can be typed, **bound to a channel** of a CHOP, or written as a **JavaScript
  expression** (right-click a parameter). Expressions see `absTime.seconds`, `absTime.frame`,
  `op('lfo1').chan1`, `tempo.beat`, `audio.bass`, `var('score')`, `param('L1.opacity')`, `noise()`,
  `fit()`, `clamp()` and `Math`.
* Every parameter is also a live value `<operator id>.<parameter>`: map it to a MIDI knob, an OSC
  address or a lighting-desk fader in **Mappings**, or set it from rules.
* The **textport** runs JavaScript in the network and shows what scripts print.
* **▶ Perform** shows the network's output full size with its panel COMPs (Slider, Button, Knob,
  XY Pad, Field, Radio Buttons). The same controls are on the Runner's operator panel (F10).
  Their values are live values (`<id>.value`, `<id>.x` and `<id>.y`, `<id>.text`), so MIDI can
  drive them too.

Operators cook when something needs their result: a layer or clip showing the network, a tile
in the editor, or an operator that reads them. Scripts, Exhibit Out and the operators that send
or receive (MIDI, OSC, DMX, serial, TCP, UDP, WebSockets, actions) run every frame.

## Scripts

Scripts are JavaScript in DATs: **Execute** (`onStart`, `onFrameStart(frame)`), **CHOP Execute**
(`onValueChange(name, value, prev)`, `onOffToOn(name)`, `onOnToOff(name)`), **DAT Execute**
(`onChange(dat)`), **Parameter Execute** (`onValueChange(name, value, previous)`), **Script**
(`cook()` returns rows or text), and the message DATs below (`onReceive`, `onConnect`, `onKey`).

What scripts and expressions can use:

* `op('name')` (or a path `geo1/torus1`, or `/` from the top): `.par.<name>` reads and sets
  parameters, `.chan('x')` and `.samples('x')` read channels, `.rows`, `.cell(r, c)` and `.text` read
  DATs, `.setText()` and `.setCell()` change them, `.pulse('reset')` presses a pulse parameter, and
  some operators have their own functions: `op('serial1').send('hello')`,
  `op('fifo1').appendRow(['a', 1])`.
* `me` is the operator the script is in; `print(…)` writes to the textport.
* `exhibit.set(name, value)`, `exhibit.emit(event, value)`, `exhibit.output(channel, value)`,
  `exhibit.param(path, value)` and `exhibit.act([...actions])` change the exhibit (go to scenes,
  launch mixer clips, run the timecode, send web requests and MQTT messages: the same actions as
  rules). `exhibit.vars` and `exhibit.channels` read it.

Only the **main renderer** talks to the exhibit and the world: Studio's node editor while it is
open, or the Runner's main window. Other windows show the same networks without sending twice.

## Talking to other devices

| Operator | What it does |
| --- | --- |
| **MIDI In** CHOP, **MIDI In** DAT | Notes and controllers of MIDI devices on this computer (Exhibit settings: MIDI control). |
| **MIDI Out** CHOP | Channels as controllers, notes, pitch bend or program changes, when they change. |
| **OSC In** CHOP, **OSC In** DAT | OSC messages on the exhibit's OSC port (7000 by default). Busy addresses are reported up to 30 times a second. |
| **OSC Out** CHOP | Channels as OSC messages to a computer and port. |
| **DMX In** CHOP | Levels from a lighting desk (Exhibit settings: DMX input Art-Net or sACN). |
| **DMX Out** CHOP | Channels as DMX levels over Art-Net or sACN, 8 or 16 bit, running on into the next universe. |
| **Serial** DAT | Lines from and to a USB serial port (Arduino, sensors, projectors). A port used by a hardware device of the exhibit cannot be opened twice. |
| **TCP/IP** DAT | A TCP connection (projectors, show controllers): lines both ways. |
| **UDP** DAT | Datagrams received on a port and sent to another computer, as text or hex bytes. |
| **WebSocket** DAT | A connection to a WebSocket server. |
| **Timecode** CHOP | The show timecode (internal, MTC or LTC) as channels; Play, Pause, Stop and Locate. |
| **Exhibit Action** CHOP | An exhibit action when a channel goes on, off or changes. |
| **Stream Out** TOP | A TOP as a live video stream (OMT, NDI, Spout, Syphon, a video device; WebRTC players can pull it). |
| **Stream In** TOP | Live video from other programs and computers. |
| **Web Client** DAT | A web address read now and then (JSON, CSV or text). |

Pages cannot open ports themselves: the core does it for them (`/api/io/osc`, `/api/io/midi`,
`/api/io/udp`, and websockets `/ws/io/serial`, `/ws/io/tcp`, `/ws/io/udp`, for pages of this
computer only). When a message cannot go — no such computer, no MIDI output — the operator shows
why on its tile.

## Components

A **Base** COMP holds its own network; with **custom parameters** it becomes a component you
can drop anywhere and change from outside.

* **Custom parameters…** (in the parameters of any COMP) adds parameters of your own: numbers,
  whole numbers, on/off, colours, menus, text, two or three numbers, pulses. They are on the
  COMP's **Custom** page. Inside, expressions read them as `parent().par.Speed`
  (`parent(2)` is the component around that); outside, `op('kaleidoscope1').par.Speed`. Like every
  parameter they are live values (`<id>.Speed`), so a MIDI knob or a panel can drive them.
* The **Palette** (top bar) has ready components — Kaleidoscope, Text ticker, Video wall, Audio
  bars, Particle fountain, OSC faders, DMX chase, Button to a scene — and the ones saved on this
  computer. **Save to palette…** (in the parameters of any operator) keeps an operator and
  everything inside it; the palette can also download a component as a file and add one from a
  file, to share between computers. Components come in with new ids, so the same one can be used
  many times; so do copies made with Ctrl+C and Ctrl+V.
* A component's tile shows its picture (its display TOP).

## Replicator

The **Replicator** COMP makes copies of a template — an operator or a component beside it — one
for each row of a table (after the first row, which names the columns) or a number of them.
Expressions in a copy see `replica.index`, `replica.count` and `replica.row.<column>`, so one
Movie File In with `replica.row.file` becomes a video wall, one Button a row of buttons. Copies
are made while the network runs (they are not in the exhibit file), again when the table or the
template changes, and they follow the template's live values (a MIDI knob on the template drives
every copy). The Replicator shows them together: pictures in a grid, a row, a column, over each
other or added; channels as one sample per copy (ready for instancing) or each copy's own;
geometry merged; 3D objects drawn by the Render TOP (the template itself is not drawn there).
`op('wall').replicas()` gives the copies to scripts.

## Instancing

A **Geometry** COMP draws its geometry many times when **Instance from** names a CHOP (channels,
one sample per copy), a DAT (a table: a column per value, a row per copy), a SOP (its points;
optionally turned to their normals) or a TOP (its pixels: on a grid in their colours, or red,
green and blue as positions). Each copy is placed (`tx ty tz`), turned (`rx ry rz`, degrees),
sized (`scale`, or `sx sy sz`) and coloured (`r g b`); the names are parameters, so any channel
or column can drive any of them.

## Good to know

* **Analyze** and **TOP to CHOP** read pictures back from the graphics card, which waits for it:
  read a few samples, not whole pictures.
* **Cache** keeps frames in video memory: 8 MB per frame of 1920 × 1080.
* Operators that move geometry every frame (Noise, Point with time, Particles) make the
  operators after them work again every frame.
* **Particles** keeps its points alive between frames; **Reset** starts again. Draw them with a
  Geometry COMP as points (with a Points MAT), or instance on them (SOP to CHOP).
* **Environment Light** lights PBR materials with a panorama TOP; the Render TOP uses the first
  one of its network.
