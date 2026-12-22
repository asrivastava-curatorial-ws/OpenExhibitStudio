# Node operators

Every operator of the node workspace, by family and group (generated from the code by
`tests/unit/node-reference.test.ts`; see [NODES.md](NODES.md) for how networks work).
Inputs are how many wires an operator takes (at least–at most).

331 operators.

## TOPs — pictures (94)

### 3D

| Operator | Inputs | What it does |
| --- | --- | --- |
| **Render** `render` | – | Draws Geometry COMPs from a Camera with Lights (names or * for all in this network) — as the camera sees them, or all round the camera (a cube map) as a 360° panorama or a dome master along the camera's view. |

### Compositing

| Operator | Inputs | What it does |
| --- | --- | --- |
| **Add** `add` | 2 | Adds the two inputs (light on light). |
| **Chroma Key** `chromakey` | 1 | Keys out a colour (green or blue screen). |
| **Composite** `composite` | 2–4 | Layers inputs with an operation (first input at the bottom). |
| **Cross** `cross` | 2 | Fades from the first input to the second. |
| **Difference** `difference` | 2 | How much the two inputs differ (black where they are the same). |
| **Inside** `inside` | 2 | The first input only where the second is opaque. |
| **Layer Mix** `layermix` | 2–4 | Layers its inputs like an editing program: each layer above the first with its own blend mode and opacity. |
| **Layout** `layout` | 1–4 | Puts its inputs side by side, one above the other, or in a grid (each fitted into its cell). |
| **Luma Key** `lumakey` | 1 | Makes dark (or bright) parts transparent. |
| **Matte** `matte` | 3 | The first input where the third (the matte) is white, the second where it is black. |
| **Multiply** `multiply` | 2 | Multiplies the two inputs (white keeps, black hides). |
| **Outside** `outside` | 2 | The first input only where the second is transparent. |
| **Over** `over` | 2 | The first input over the second (its transparent parts show the second). |
| **RGB Key** `rgbkey` | 1 | Transparent where red, green and blue are all inside their ranges. |
| **Screen** `screen` | 2 | Brightens: 1 − (1 − a)(1 − b), never darker than either input. |
| **Subtract** `subtract` | 2 | The first input minus the second. |
| **Under** `under` | 2 | The first input under the second (the second's transparent parts show the first). |

### Filters

| Operator | Inputs | What it does |
| --- | --- | --- |
| **Analyze** `analyze` | 1 | One pixel: the average, brightest or darkest colour of the picture (read it with a TOP to CHOP). |
| **Anti-alias** `antialias` | 1 | Smooths jagged edges (FXAA): for 3D renders and drawn lines. |
| **Bloom** `bloom` | 1 | A glow around the bright parts of the picture. |
| **Blur** `blur` | 1 | Soft blur (size in pixels). |
| **Channel Mix** `channelmix` | 1 | Each output channel as a mix of the input's red, green and blue (rows of a matrix), plus an offset. |
| **Chromatic** `chromatic` | 1 | Splits red and blue apart like a cheap lens (more towards the edges). |
| **Convolve** `convolve` | 1 | A 3 × 3 filter kernel: sharpen, outline, emboss, blur or your own nine numbers. |
| **Corner Pin** `cornerpin` | 1 | Pins the corners of the picture to four points (0–1 across the output, y up), with perspective. |
| **Crop** `crop` | 1 | Keep a part of the picture (fractions). |
| **Directional Blur** `directionalblur` | 1 | Motion blur along a direction. |
| **Displace** `displace` | 2 | Moves pixels of the first input by the second input (red = x, green = y). |
| **Dither** `dither` | 1 | Ordered dithering to a few levels (retro screens, e-paper look). |
| **Edge** `edge` | 1 | Outlines (Sobel). |
| **Effect** `effect` | 1 | Any mixer effect (kaleidoscope, glitch, VHS, halftone, imported ISF and Shadertoy shaders …) as an operator. |
| **Emboss** `emboss` | 1 | Relief: the picture as if pressed into metal, lit from an angle. |
| **Fit** `fit` | 1 | Fits the picture into a size (the network's, or Width and Height): inside with bars, filling, stretched or at its own size. |
| **Flip** `flip` | 1 | Mirror horizontally or vertically, or swap axes. |
| **Function** `functiontop` | 1 | A function of every pixel value: sine, power, logarithm, step … |
| **HSV Adjust** `hsvadjust` | 1 | Shift hue, scale saturation and value. |
| **HSV to RGB** `hsvtorgb` | 1 | Hue, saturation, value (red, green, blue of the input) back to colours. |
| **Lens** `lens` | 1 | Barrel or pincushion distortion (and taking it out of a camera picture). |
| **Level** `level` | 1 | Brightness, contrast, gamma, opacity and invert. |
| **Lookup** `lookup` | 2 | Colours the first input by the second (a gradient: brightness picks the colour). |
| **Luma Blur** `lumablur` | 2 | Blurs the first input as much as the second input is bright (white: the full size). |
| **Luma Level** `lumalevel` | 1 | Levels on brightness only (black and white point, gamma), keeping colours. |
| **Math** `mathtop` | 1–2 | Adds, multiplies and re-ranges pixel values; combines with a second input. |
| **Mirror** `mirror` | 1 | Kaleidoscope with any number of segments. |
| **Monochrome** `monochrome` | 1 | Grey from brightness, the average, the brightest or darkest channel, or one channel. |
| **Normal Map** `normalmap` | 1 | A normal map (for lit materials) from the picture as heights. |
| **Optical Flow** `opticalflow` | 1 | Which way things move between frames (Lucas–Kanade): red = right, green = up, 0.5 = still. Feed it to Displace, a Slope-driven effect or TOP to CHOP. |
| **Pixelate** `pixelate` | 1 | Big square pixels (mosaic). |
| **Posterize** `posterize` | 1 | Fewer colour levels (flat poster colours). |
| **Projection** `projection` | 1 | Converts between a 360° panorama (equirectangular), a dome master (fisheye) and a cylinder strip. |
| **Radial Blur** `radialblur` | 1 | Zooms (or spins) the picture into a blur from a centre. |
| **Remap** `remap` | 2 | Shows the first input where the second input's red and green point (a UV map, as from a projection or a 3D render). |
| **Reorder** `reorder` | 1–4 | Builds a picture from channels of its inputs (red from the second input's alpha …). |
| **Resolution** `resolution` | 1 | Changes the size of the picture: Width and Height, or a scale of the input. |
| **RGB to HSV** `rgbtohsv` | 1 | Red, green, blue become hue, saturation, value (to work on them with other TOPs). |
| **Sharpen** `sharpen` | 1 | Crisper detail (unsharp mask): the picture plus its difference from a blurred copy. |
| **Slope** `slopetop` | 1 | How fast brightness changes: red = across, green = down the picture (0.5 = flat); for normal maps and flow. |
| **Threshold** `threshold` | 1 | Black and white by brightness. |
| **Tile** `tile` | 1 | Repeat the picture. |
| **Transform** `transform` | 1 | Move, scale and turn the picture. |
| **Vignette** `vignette` | 1 | Darker (or coloured) towards the edges. |

### Generators

| Operator | Inputs | What it does |
| --- | --- | --- |
| **Cells** `cellstop` | – | Cellular (Voronoi) noise: cells, their edges or distances, slowly moving. |
| **Checker** `checker` | – | A checkerboard. |
| **CHOP to** `choptop` | 0–1 | Channels as a picture: one row per channel (samples across), or red, green, blue and alpha from the first four channels. Wire a CHOP in or name one. |
| **Circle** `circle` | 0–1 | A circle or ring, over its input. |
| **Constant** `constant` | – | One colour. |
| **Four Corners** `corners` | – | A smooth gradient between four corner colours. |
| **GLSL** `glsl` | 0–4 | Your own fragment shader (Shadertoy style). Code here or in a Text DAT; iChannel0–3 are the inputs; u1–u4 are parameters. |
| **GLSL Multi** `glslmulti` | 0–4 | Several shader passes in a row (Shadertoy style): Buffer A–D, each read by later passes this frame and by itself and earlier passes from the last frame, then Image. Inputs are iChannel0–3. |
| **Line** `linetop` | – | A straight line between two points (0–1, y up), with round or square ends. |
| **Mixer source** `mixsource` | – | Any mixer source (plasma, tunnel, starfield, text, imported ISF and Shadertoy shaders …) as an operator. |
| **Noise** `noise` | – | Fractal noise that moves through time. |
| **Pattern** `patterntop` | – | Stripes, dots, a grid, hexagons or waves. |
| **Polygon** `polygontop` | – | A regular polygon or star, filled or outlined. |
| **Ramp** `ramp` | – | A gradient between two colours. |
| **Rectangle** `rectangle` | 0–1 | A rectangle with rounded corners, over its input. |
| **Text** `text` | 0–1 | Text (several lines), over its input. |

### Inputs

| Operator | Inputs | What it does |
| --- | --- | --- |
| **Effect In** `fxin` | – | What a mixer layer or clip shows, when this network is used as an effect (Mixer → Effects → Patches → Network). Its output operator gives the result. |
| **Stream In** `streamin` | – | Live video from another program or computer: OMT, NDI, Spout, Syphon, a WebRTC publisher (OBS), or an output stream (ids such as omt:HOST (Name), spout:Name, webrtc:obs). |

### Media

| Operator | Inputs | What it does |
| --- | --- | --- |
| **Audio Spectrum** `spectrum` | – | The sound spectrum of this computer's microphone or line input (128 × 1). |
| **Exhibit Scene** `scene` | – | An exhibit scene, drawn live (its layers, videos, variables). |
| **Mixer Composition** `mixer` | – | The live picture of a mixer composition. |
| **Movie File In** `moviefilein` | – | A picture or video from the exhibit, playing in time (or at a set position). |
| **Video Device In** `videodevin` | – | A live camera (by name; empty = the default camera). |

### Outputs

| Operator | Inputs | What it does |
| --- | --- | --- |
| **Movie File Out** `moviefileout` | 1 | Records its input to a video file (WebM) in the exhibit's media while Record is on; the file is added when recording stops. Only the main window records. |
| **Stream Out** `streamout` | 1 | Sends its input as a live video stream other programs and computers can receive (OMT, NDI, Spout, Syphon), and WebRTC players can pull. The computer that runs the exhibit sends it. |

### Routing

| Operator | Inputs | What it does |
| --- | --- | --- |
| **Cache** `cache` | 1 | Keeps the last frames of its input and shows one of them (0 = now): delays, freezes and time echoes. Each frame of 1920 × 1080 takes 8 MB of video memory. |
| **Feedback** `feedback` | 1 | Last frame of the target TOP (start a feedback loop: input → … → target). The input is shown until the target has drawn once, and when Reset is pulsed. |
| **Null** `null` | 1 | Passes its input on (a tidy place to connect to or reference). |
| **Out** `out` | 1 | The output of the network: shown by layers, mixer clips and perform mode. |
| **Select** `select` | – | Shows another TOP anywhere in the network, by name or path. |
| **Switch** `switch` | 1–4 | Shows one of its inputs. |
| **Time Machine** `timemachine` | 2 | Keeps the last frames of the first input and shows, at each pixel, a frame from the past chosen by the second input's brightness (black = now, white = the oldest): slit-scan and time-warp effects. |

## CHOPs — channels (numbers over time) (99)

### Audio

| Operator | Inputs | What it does |
| --- | --- | --- |
| **Audio Delay** `audiodelay` | 1 | Echo: the sound again after a delay, fed back for repeats, mixed with the original. |
| **Audio Device In** `audiodevicein` | – | This computer's microphone or line input into the audio chain (Audio In gives its levels without the sound). |
| **Audio Device Out** `audiodeviceout` | 1 | Plays its sound on this computer's speakers (from the main window only, so several windows do not double it), with volume and left–right pan. |
| **Audio Dynamics** `audiodynamics` | 1 | Compressor and limiter: evens out loud and quiet parts. Its channel "reduction" is how much it turns down (dB). |
| **Audio EQ** `audioeq` | 1 | Three-band equaliser: bass, middle and treble (dB), with movable band frequencies. |
| **Audio File In** `audiofilein` | – | Plays a sound file of the exhibit into the audio chain (to Audio Device Out): play, loop, speed, cue; its channels are the level, position and length. |
| **Audio Filter** `audiofilter` | 1 | Low pass, high pass, band pass, notch, peak or shelf filter on the sound. |
| **Audio Mix** `audiomix` | 1–4 | Mixes up to four sounds, each with its own level. |
| **Audio Oscillator** `audiooscillator` | – | A tone or noise: sine, square, sawtooth, triangle, white or pink noise at a frequency and level. |
| **Audio Play** `audioplay` | 0–1 | Plays a short sound each time it is triggered (Play pulsed, or its input channel going on), several at once if they overlap. |
| **Audio Reverb** `audioreverb` | 1 | Room sound: a reverb of a chosen length, mixed with the original. |
| **Audio Spectrum** `audiospectrum` | 1 | The sound's spectrum as an array (low to high, 0–1) and its level, bass, mid and high bands; the sound passes through unchanged. |

### Filters

| Operator | Inputs | What it does |
| --- | --- | --- |
| **Analyze** `analyzechop` | 1 | One number per channel from its samples: average, smallest, largest, sum, RMS, first, last, how many, where the largest is, or how many are above a threshold. |
| **Angle** `angle` | 1 | Converts angles between degrees, radians and turns, and wraps them into a range. |
| **Blend** `blendchop` | 2–4 | Mixes inputs 2–4 by the weights in the first input's channels (one weight per input, normalised or not). |
| **Copy** `copychop` | 1 | Copies every channel N times (name1, name2 …), each copy offset and scaled a little more. |
| **Count** `count` | 1 | Counts each time a channel goes above the threshold. |
| **Cross** `crosschop` | 2 | Blends from the first input (0) to the second (1), channel by channel. |
| **Cycle** `cycle` | 1 | Repeats each channel's samples N times (a pattern of 8 samples becomes 8 × N). |
| **Delay** `delay` | 1 | Its input as it was some seconds ago. |
| **Delete** `deletechop` | 1 | Removes channels by name (* and ? allowed), or keeps only those; or removes a range of samples. |
| **Envelope** `envelope` | 1 | The loudness of each channel: its peak or RMS over a time window (or over its samples). |
| **Expression** `expressionchop` | 1 | A JavaScript expression per channel: value, index, name and time are available (e.g. value * 2 + sin(time)). |
| **Filter / Lag** `filter` | 1 | Smooths channels (lag up and down in seconds). |
| **Function** `functionchop` | 1–2 | Trigonometry, powers, logarithms and rounding of each channel (atan2 and length use the second input). |
| **Gesture** `gesture` | 1 | Records a movement of its input while Record is on, then plays it back in a loop (a hand-made animation). |
| **Hold** `hold` | 2 | Keeps the first input's values from the moment the second input goes on (or while it is on). |
| **Lag** `lag` | 1 | Follows its input slowly, with separate times going up and going down (seconds to get two thirds of the way). |
| **Limit** `limit` | 1 | Keeps channels in a range (clamp, loop or zigzag) and rounds them to steps. |
| **Logic** `logic` | 1–2 | On/off from a threshold; with two inputs: and, or, xor. |
| **Lookup** `lookupchop` | 2 | Looks up values in the second input's samples (a curve or table) at the first input's values (0–1 across, or sample numbers). |
| **Math** `math` | 1–4 | Add, multiply and re-range channels; combine several inputs. |
| **Record** `record` | 1 | Records its input over time into samples (one per frame) while Record is on; the result is the recording. |
| **Reorder** `reorderchop` | 1 | Puts channels in another order: by a list of names, alphabetically, or reversed. |
| **Replace** `replace` | 2 | The first input with channels of the same name taken from the second input. |
| **Resample** `resample` | 1 | Gives each channel a new number of samples (smoothly in between). |
| **Shift** `shift` | 1 | Moves each channel's samples along by an offset (wrapping round or holding the ends). |
| **Slope** `slope` | 1 | How fast each channel changes, per second (position → speed → acceleration). |
| **Sort** `sortchop` | 1 | Sorts each channel's samples (smallest first or largest first), or shuffles them by a seed. |
| **Speed** `speed` | 1 | Adds up each channel over time (speed → position); Reset puts it back to the start value. |
| **Splice** `splice` | 2 | Inserts the second input's samples into the first input's channels at a sample index. |
| **Spring** `spring` | 1 | Follows its input like a weight on a spring: overshoots and settles. |
| **Trail** `trail` | 1 | The history of each channel over the last seconds, as samples (oldest first): for drawing graphs and trails. |
| **Trigger** `trigger` | 1 | An envelope (attack, decay, sustain, release) each time a channel crosses the threshold. |
| **Trim** `trim` | 1 | Keeps part of each channel's samples (from–to, as fractions or sample numbers). |

### Generators

| Operator | Inputs | What it does |
| --- | --- | --- |
| **Beat** `beat` | – | The mixer tempo: ramps per beat and per bar, the beat count and a pulse on each beat. |
| **Clock** `clock` | – | This computer's date and time: year, month, day, weekday (0 = Sunday), hour, minute, second, and the fraction of the day. |
| **Constant** `constantchop` | – | Named channels with fixed values (or expressions). |
| **Info** `infochop` | – | Frames per second and the time of this network, and about an operator: its cook time, size, channels, rows and errors. |
| **LFO** `lfo` | – | A wave: sine, triangle, ramp, square or pulse; in cycles per second or per beats of the mixer tempo. |
| **Noise** `noisechop` | – | Smooth random values, one channel each. |
| **Pattern** `pattern` | – | An array of samples (a wave across N samples), for instancing and lookups. |
| **Pulse** `pulse` | 0–1 | Gives 1 for one frame (or a set time) every interval, when pulsed, or when the input channel goes on. |
| **Random** `randomchop` | 0–1 | New random values when its input goes on, when New is pulsed, or every few seconds (the same sequence for the same seed). |
| **S Curve** `scurve` | – | An S-shaped ramp of N samples from one value to another (for lookups and easing). |
| **Sequencer** `sequencer` | – | A step sequencer: rows of values (one row per channel, steps separated by spaces) played at a tempo; gives every row's current value, the step and a trigger on each step. |
| **Timer** `timer` | 0–1 | Counts up for a length of time: fraction, seconds, running and done. Starts on Start, or when its input goes above 0.5. |
| **Transform** `transformchop` | 0–1 | A 3D transform (move, turn, scale) as 16 matrix channels m0–m15 and tx…sz, combined with a transform from its input. |

### Inputs

| Operator | Inputs | What it does |
| --- | --- | --- |
| **Audio In** `audioin` | – | Loudness and bass, mid and high bands of this computer's microphone or line input (0–1), and a 128-sample spectrum. |
| **Device Motion** `motionchop` | – | A tablet's or phone's tilt (degrees) and acceleration with gravity (m/s²), where the device has the sensors. |
| **DMX In** `dmxinchop` | – | Levels from a lighting desk (Art-Net or sACN) as channels ch1, ch2 … (0–1). Turn DMX input on in Exhibit settings. |
| **Effect Parameters** `fxparams` | – | The parameters the network effect has in the mixer (A to D, 0–1), as channels a, b, c, d: map them to controllers like any effect parameter. |
| **Exhibit In** `exhibitin` | – | Numbers from the exhibit: variables, hardware and sensor channels, and live parameters. |
| **File In** `fileinchop` | – | Channels from a CSV or JSON file of the exhibit: one channel per column (or key), one sample per row. |
| **Joystick** `joystick` | – | A game controller, joystick or arcade panel on this computer: axes (−1 to 1) and buttons (0–1). |
| **Keyboard In** `keyboardin` | – | Keys held on this computer (space-separated: a s d f space arrowup …). |
| **MIDI / OSC In** `controlin` | – | Controllers seen by the core: MIDI knobs, faders and pads, and OSC messages (0–1). |
| **MIDI In** `midiinchop` | – | Notes (velocity) and controllers of MIDI devices connected to this computer, 0–1: channels n60 (note 60), c7 (controller 7) … Exhibit settings: MIDI control on. |
| **Mouse In** `mousein` | – | Pointer position (0–1 across this window, y up) and buttons. |
| **Multi-touch** `multitouch` | – | Fingers on a touch screen or table: how many, and each one's position (oldest first) and how long it has been down. |
| **Object** `objectchop` | – | Where a 3D object (COMP) is: its position, and its distance and direction to a second object. |
| **OSC In** `oscinchop` | – | Values of OSC messages this computer receives (on the exhibit's OSC port, 7000 by default), one channel per address under a prefix. |
| **Parameter** `parameterchop` | – | Another operator's numeric parameters as channels (named like the parameters). |
| **Perform** `performchop` | – | How the app runs: frames per second, frame time and the time this network took to cook last frame (ms). |
| **POP to CHOP** `poptochop` | – | Numbers about a POP's points: how many live, their centre and extent, average speed (and, optionally, positions of the first points as arrays). |
| **SOP to** `sopto` | 0–1 | Points of a geometry as channels tx ty tz (and normals nx ny nz, texture u v): for instancing on its points. Wire a SOP in or name one. |
| **Tablet** `tablet` | – | A pen tablet or stylus on this page: position, pressure, tilt and twist (and whether it is a pen). |
| **Timecode** `timecodechop` | – | The show timecode (internal, MIDI timecode or LTC): seconds, hours, minutes, seconds and frames, whether it runs; and Play, Pause, Stop and Locate for the internal timecode. |
| **TOP to** `topto` | 0–1 | Pixels of a picture as channels: the picture shrunk to a few samples across and down (row by row from the top left), as red, green, blue, alpha or brightness. Wire a TOP in or name one. |

### Outputs

| Operator | Inputs | What it does |
| --- | --- | --- |
| **DMX Out** `dmxoutchop` | 1 | Sends its channels as DMX levels over Art-Net or sACN (0–1 becomes 0–255): to dimmers, lamps and LED controllers. Values run on into the next universe after channel 512. |
| **Exhibit Action** `actionchop` | 1 | Does something in the exhibit when its first channel goes on (above the threshold), goes off, or changes: an event, a variable, a scene, mixer clips, the timecode, a web request or an MQTT message. |
| **Exhibit Out** `exhibitout` | 1 | Sends each input channel to the exhibit when it changes: as a variable, a live parameter, a hardware output or an event. Only the main renderer sends (Studio's node editor, or the main Runner window). |
| **MIDI Out** `midioutchop` | 1 | Sends its channels as MIDI when they change: controllers, notes (0 is note off), pitch bend or program changes; by name (c7, n60, bend, p) or numbered from the first number. |
| **OSC Out** `oscoutchop` | 1 | Sends its channels as OSC messages when they change: /prefix/<channel> value, all values in one message, or each channel's samples. |

### Routing

| Operator | Inputs | What it does |
| --- | --- | --- |
| **DAT to** `datto` | – | Channels from a table: the first row names them, the next row (or all rows as samples) gives values. |
| **Fan** `fan` | 1 | Fan out: a number (0, 1, 2 …) turns one of N channels on. Fan in: which of the channels is on. |
| **Feedback** `feedbackchop` | 1 | Last frame's channels of a target CHOP (start a feedback loop: input → … → target). Shows the input until the target has cooked. |
| **Join** `join` | 2–4 | Joins the samples of its inputs end to end (channels matched by name, else by order). |
| **Merge** `merge` | 2–4 | All channels of its inputs together. |
| **Null** `nullchop` | 1 | Passes its channels on. |
| **Out** `outchop` | 1 | The channels this network offers. |
| **Rename** `rename` | 1 | New names for channels (lists in the same order). |
| **Select** `selectchop` | 0–1 | Channels (by name, * and ? allowed) from its input or another CHOP. |
| **Shuffle** `shuffle` | 1 | Turns samples into channels and back: split samples into channels, swap channels and samples, or join all channels into one. |
| **Switch** `switchchop` | 1–4 | Passes on one of its inputs. |

### Tracking

| Operator | Inputs | What it does |
| --- | --- | --- |
| **Blob Track** `blobtrack` | 1 | Bright areas of its input TOP (infrared markers, torches, people under a top camera, after a Threshold or Difference): how many, and each one's centre, size and area, largest first, keeping ids as they move. |
| **Body Track** `posetrack` | 1 | Finds a person's body in its input TOP: 33 points (nose, shoulders, elbows, wrists, hips, knees, ankles …) with how visible each is, and whether a body is seen; ready is 1 once the tracker is running. |
| **Face Track** `facetrack` | 1 | Finds faces in its input TOP: key points (nose, eyes, mouth, chin …), how open the mouth and each eye are, and the head's turn, nod and tilt (degrees); optionally all 468 points as arrays; ready is 1 once the tracker is running. |
| **Hand Track** `handtrack` | 1 | Finds hands in its input TOP: for each hand 21 points (wrist, finger joints and tips) as h1_index_tip_x …, which hand it is, a pinch amount and whether it is open; ready is 1 once the tracker is running. |

## SOPs — geometry (55)

### Converters

| Operator | Inputs | What it does |
| --- | --- | --- |
| **POP to SOP** `poptosop` | – | A POP's points as SOP points with colours (read back from the graphics card: keep it to tens of thousands). |

### Curves

| Operator | Inputs | What it does |
| --- | --- | --- |
| **Carve** `carve` | 1 | A part of a curve, from one fraction of its length to another (animate To to draw a line on). |
| **Line Thick** `linethick` | 1 | Turns a curve into a flat ribbon of a width (lines that stay thick, for any renderer), or a round tube. |
| **Resample** `resamplesop` | 1 | The input's points in order (a curve) as N points evenly spaced along it, optionally smoothed into a curve. |
| **Skin** `skin` | 2–4 | A surface stretched across two to four curves in order (a loft: vases, wings, ribbons). |
| **Trace** `tracesop` | – | Outlines of a TOP's bright (or opaque) shapes as flat surfaces or lines: logos, silhouettes, drawings. |
| **Trail** `trailsop` | 1 | Where the input's points have been over the last frames: one trail line per point (moving objects, particles). |

### Filters

| Operator | Inputs | What it does |
| --- | --- | --- |
| **Align** `align` | 1 | Moves the geometry so its middle (or a side) sits at the origin, on each axis, and can scale it to a size. |
| **Blend** `blendsop` | 2 | Morphs between two shapes with the same points (a copy of one, changed by other SOPs): 0 = the first, 1 = the second. |
| **Boolean** `booleansop` | 2 | Union, difference or intersection of two closed shapes (carving holes, joining parts). |
| **Clip** `clipsop` | 1 | Cuts the geometry with a plane and keeps one side (closed shapes are capped). |
| **Convert** `convertsop` | 1 | Surfaces to their points, to their edges (lines) or to the outline of hard edges. |
| **Copy** `copysop` | 1–2 | Copies of the first input: onto every point of the second input, or a number of copies each moved, turned and scaled a step further. |
| **Delete** `deletesop` | 1 | Removes triangles inside (or outside) a box, facing a direction, or every Nth one. |
| **Extrude** `extrudesop` | 1 | Gives depth to a flat outline: the input's points in order (a Circle, Rectangle outline, Trace or drawn curve) become a solid with bevelled edges. |
| **Facet** `facet` | 1 | Flat or smooth shading. |
| **Fit** `fitsop` | 1 | Centres geometry and scales it to a size (handy after File In); can stand it on the ground. |
| **Lattice** `lattice` | 1 | Bends the whole shape by moving the eight corners of a box around it (free-form deformation). |
| **Magnet** `magnet` | 1 | Pulls (or pushes) the points near a spot, fading with distance — a soft dent or bulge. |
| **Merge** `mergesop` | 2–4 | Combines geometry. |
| **Mirror** `mirrorsop` | 1 | Adds a mirror image across a plane (symmetrical models from half of one). |
| **Noise** `noisesop` | 1 | Moves points along their normals by noise (animated with speed). |
| **Point** `pointsop` | 1 | Moves every point by JavaScript expressions of x, y, z, its normal nx, ny, nz, its number i of n, and time. |
| **Polyreduce** `polyreduce` | 1 | Fewer triangles, keeping the shape: for heavy scanned models on small computers. |
| **Project** `projectsop` | 2 | Moves the first input's points onto the second input's surface: along a direction (like rain on a terrain) or to the nearest place. |
| **Scatter** `scatter` | 1 | Random points on the input's surface (spread evenly by area), with its normals: for instancing, particles and points. |
| **Smooth** `smoothsop` | 1 | Smooths bumps by moving every point towards its neighbours (several passes). |
| **Sort** `sortsop` | 1 | Puts the points (of points or curves) in another order: along an axis, by distance to a spot, shuffled or reversed. |
| **Subdivide** `subdivide` | 1 | More, smaller triangles (each split in four per step); Round pushes the points out to a sphere. |
| **Texture** `texturesop` | 1 | New texture coordinates: projected flat (from front, top or side), around a sphere, or around a cylinder. |
| **Transform** `transformsop` | 1 | Moves, turns and scales geometry. |
| **Twist** `twist` | 1 | Twists geometry around the Y axis. |
| **Wireframe** `wireframesop` | 1 | Every edge as a thin tube (and every corner as a ball): a wire model that renders like solid geometry. |

### Generators

| Operator | Inputs | What it does |
| --- | --- | --- |
| **Box** `box` | – | A box. |
| **Capsule** `capsule` | – | A pill: a tube with round ends. |
| **CHOP to** `chopsop` | 0–1 | Points from channels (tx, ty, tz by default): a path for Sweep, points to draw, or a profile for Lathe. Wire a CHOP in or name one. |
| **Circle** `circlesop` | – | A disc. |
| **File In** `filein` | – | A 3D model from the exhibit (glTF/GLB, OBJ, STL, PLY, FBX, 3MF, Collada). |
| **Grid** `grid` | – | A flat grid of quads (facing the camera). |
| **L-System** `lsystem` | – | Plants, trees and fractal curves from rewriting rules (F draws, + − turn, & ^ pitch, \ / roll, [ ] branch), as line segments. |
| **Lathe** `lathe` | 0–1 | Turns a profile around the Y axis (a vase, a glass, a column): the input's points (x is the radius, y the height), or a vase. |
| **Line** `line` | – | Points along a straight line. |
| **Metaball** `metaball` | 0–1 | Blobs that melt together (marching cubes): around the input's points, or a number of drifting balls. |
| **Particles** `particlesop` | 0–1 | A particle system: points born on the input's points (or at a place), thrown with a speed, pulled by gravity, slowed by drag, stirred by turbulence, gone at the end of their life. Draw with a Geometry COMP as points, or instance on them; channel `age` (0–1) is on each point. |
| **Polyhedron** `polyhedron` | – | A regular solid; more detail makes it a geodesic sphere. |
| **Rectangle** `rectanglesop` | – | A flat rectangle, with rounded corners if you like; filled, or as an outline curve. |
| **Sphere** `sphere` | – | A sphere. |
| **Superquad** `superquad` | – | A rounded shape between a sphere, a cube, a cylinder and a star (two exponents). |
| **Sweep** `sweepsop` | 1 | A tube along the input's points (a line, a curve from CHOP to SOP …), smoothly through them. |
| **Terrain** `terrain` | – | Hills and mountains: a grid lifted by layered noise (or a TOP as a height map), with optional flat water level. |
| **Text** `textsop` | – | 3D lettering in any installed font: flat or extruded with bevelled edges (lines split with a new line). |
| **Torus** `torus` | – | A ring. |
| **Torus Knot** `torusknot` | – | A knot. |
| **Tube** `tube` | – | A tube or cylinder. |

### Routing

| Operator | Inputs | What it does |
| --- | --- | --- |
| **Null** `nullsop` | 1 | Passes geometry on. |

## POPs — points on the graphics card (17)

### Filters

| Operator | Inputs | What it does |
| --- | --- | --- |
| **Colour** `colorpop` | 1 | Colours points by their order, height, speed or age (a ramp between two colours, or a rainbow), and sets their alpha. |
| **GLSL** `glslpop` | 1–2 | Your own GLSL run on every point: change its position, colour and velocity (a second input's points can be read too). |
| **Limit** `limitpop` | 1 | Keeps points inside a box: wrapping to the other side, bouncing off the walls, stopping at them, or dying outside. |
| **Lookup Texture** `lookuptexpop` | 1 | Colours each point from a TOP at its position (projected along an axis across a box): video on a point cloud, or pictures as colour fields. |
| **Noise** `noisepop` | 1 | Moves points by smooth 3D noise (or along a swirling curl-noise flow), changing over time. |
| **Random** `randompop` | 1 | Jitters each point's position and colour by a repeatable random amount. |
| **Transform** `transformpop` | 1 | Moves, turns and scales the points (around a pivot). |

### Generators

| Operator | Inputs | What it does |
| --- | --- | --- |
| **CHOP to POP** `choptopop` | – | Points from a CHOP's channels: tx, ty, tz (one point per sample), and r, g, b, a for colours. |
| **Point Generator** `pointgen` | – | Points in a shape: a grid, a random box, on or in a sphere, a disc, a line or a spiral; coloured by order, at random or in one colour. |
| **SOP to POP** `soptopop` | – | The points of a SOP (a model, a scatter, a grid) as POP points, with its colours and normals (normals become velocity). |
| **TOP to POP** `toptopop` | – | A point for every pixel of a grid over a TOP, in the pixel's colour, lifted by its brightness (pictures and video as 3D point clouds). |

### Routing

| Operator | Inputs | What it does |
| --- | --- | --- |
| **Merge** `mergepop` | 2 | The points of both inputs together (the second after the first). |
| **Null** `nullpop` | 1 | Passes its input on unchanged (a named place to take points from). |
| **Switch** `switchpop` | 1–4 | Passes on one of its inputs, chosen by a number. |

### Simulation

| Operator | Inputs | What it does |
| --- | --- | --- |
| **Flock** `flockpop` | 0–1 | Birds, fish or swarms (boids): each keeps apart from close neighbours, flies with them and towards them, and stays near a centre. Up to 2048 (starts from the input's points, if wired). |
| **Particle** `particlepop` | 1 | A particle system on the GPU: particles are born at the input's points (at a rate), fly with a start speed, fall, swirl in turbulence, are drawn to a point or spun round, bounce on a floor and fade out at the end of their life. |
| **Trail** `trailpop` | 1 | Where each point has been over the last frames, as a fading line behind it (light painting, comet tails). Up to 16384 points followed. |

## DATs — text, tables and scripts (38)

### Data

| Operator | Inputs | What it does |
| --- | --- | --- |
| **Aggregate** `aggregatedat` | 1 | Groups rows by a column and counts them, or sums, averages or finds the smallest or largest of another column (visitor counts per exhibit, per hour …). |
| **Assets** `assetsdat` | – | The exhibit's files (pictures, videos, sounds, models, data) as a table: id, name, kind, size, width, height, length. |
| **CHOP to** `chopto` | – | A CHOP's channels as a table (names in the first row). |
| **Convert** `convertdat` | 1 | Text into a table (each line split at a separator), or a table into text. |
| **Errors** `errordat` | – | Every operator of this network that has an error or warning now: name, type and the message (show it on a staff screen). |
| **Evaluate** `evaluatedat` | 1 | Works out each cell as a JavaScript expression (op(), absTime, var() … are available). Cells that fail keep their text. |
| **Exhibit Variables** `exhibitdat` | – | The exhibit's variables as a table (name, value). |
| **FIFO** `fifodat` | 0–1 | Keeps the newest rows: added by scripts (me.appendRow([…]), me.append(text), me.clear()) or the last row of its input each time it changes. |
| **File In** `fileindat` | – | A text, CSV or JSON file from the exhibit, as text or a table. |
| **Info** `infodat` | – | Everything about another operator as a table: type, family, size or channels or rows, cook time, error, and its parameters. |
| **Insert** `insertdat` | 1 | Adds a row or a column (values separated by commas) at a position. |
| **Join** `joindat` | 2 | Joins two tables on a column both have (like a lookup): each row of the first gets the matching row's other columns from the second. |
| **JSON** `jsondat` | 0–1 | A part of JSON (from its input, e.g. a Web Client, or typed in) by a path such as data.items[0].name or items.*.name, as a table or text. |
| **Merge** `mergedat` | 2–4 | Joins tables one below the other (or side by side), or texts one after the other. |
| **OP Find** `opfind` | – | The operators of this network (or inside a component) as a table: name, type, family, path, error; filtered by family, type and name. |
| **Reorder** `reorderdat` | 1 | Sorts rows by a column (numbers or text, keeping the header), reverses them, or puts columns in a listed order. |
| **Select** `selectdat` | 0–1 | Rows and columns of another table (indices from 0, ranges like 1-5). |
| **Sort** `sortdat` | 1 | Sorts rows by a column (its name or number from 0), as numbers or text. |
| **Substitute** `substitutedat` | 1 | Finds and replaces text (or a regular expression) in the text or every cell. |
| **Table** `table` | – | A table of cells (first row: column names). |
| **Text** `textdat` | – | Text: notes, shader code, JSON, anything (scripts can change it while running). |
| **Transpose** `transposedat` | 1 | Rows become columns. |
| **Web Client** `webclient` | – | Reads a web address now and then (through the core), as text, CSV or JSON. |
| **XML** `xmldat` | 1 | XML (an RSS feed, a sensor reply, a catalogue export) in its input as a table: one row per element of a name, columns from attributes and child elements. |

### Inputs

| Operator | Inputs | What it does |
| --- | --- | --- |
| **Keyboard In** `keyboardindat` | – | Keys pressed and released in this window (time, key, down or up, modifiers), and onKey(key, down, modifiers) for scripts. |
| **MIDI In** `midiindat` | – | The latest MIDI messages from devices connected to this computer (time, kind, channel, number, value), and onReceive(kind, channel, number, value) for scripts. |
| **OSC In** `oscindat` | – | The latest OSC messages this computer receives (time, address, value), and onReceive(address, value) for scripts. Busy addresses are reported up to 30 times a second. |
| **Serial** `serialdat` | – | Lines from a serial (USB) port, and sending to it: Arduino, sensors, projectors, show controllers. Scripts: onReceive(line) and me.send(text). A port a hardware device of the exhibit uses cannot be opened twice. |
| **TCP/IP** `tcpdat` | – | A TCP connection to another device (projectors, show controllers, media servers): lines both ways. Scripts: onReceive(line), onConnect() and me.send(text). |
| **UDP** `udpdat` | – | UDP messages: received on a port of this computer, and sent to another (as text or hex bytes). Scripts: onReceive(text, from) and me.send(text). |
| **WebSocket** `websocketdat` | – | A WebSocket connection (ws:// or wss://) to a server: messages both ways. Scripts: onReceive(text), onConnect() and me.send(text). |

### Routing

| Operator | Inputs | What it does |
| --- | --- | --- |
| **Null** `nulldat` | 1 | Passes its input on (a tidy place to reference). |
| **Switch** `switchdat` | 1–4 | Passes on one of its inputs (0 = the first), chosen by a number (bind it to a channel). |

### Scripts

| Operator | Inputs | What it does |
| --- | --- | --- |
| **CHOP Execute** `chopexec` | – | JavaScript called when a CHOP's channels change, go on (above 0.5) or off. |
| **DAT Execute** `datexec` | – | JavaScript called when a DAT's text or table changes: onChange(dat). |
| **Execute** `execute` | – | JavaScript that runs when the network starts (onStart) and every frame (onFrameStart). |
| **Parameter Execute** `parexec` | – | JavaScript called when parameters of an operator change (typed, from expressions, channels or live values): onValueChange(name, value, previous). |
| **Script** `scriptdat` | – | A table or text made by JavaScript: define cook() returning rows (an array of arrays) or text. |

## MATs — materials (15)

### Materials

| Operator | Inputs | What it does |
| --- | --- | --- |
| **Constant** `constantmat` | – | An unlit colour or texture. |
| **Depth** `depthmat` | – | Shows distance from the camera as grey (near = white): for depth passes, fog masks and projection on 3D objects. |
| **GLSL** `glslmat` | – | Your own vertex and pixel shaders (three.js ShaderMaterial): uniforms time, color, map (a TOP), hasMap and u1–u4. |
| **Lambert** `lambertmat` | – | A matte lit material (no highlights): cheap and soft. |
| **Line** `linemat` | – | For geometry drawn as lines (curves, L-systems, trails, edges): colour, see-through and dashes. |
| **MatCap** `matcapmat` | – | Shading from a picture of a lit sphere (a "material capture"): looks lit without lights. Without a picture, a soft studio look. |
| **Normals** `normalmat` | – | Colours by surface direction (good for checking shapes). |
| **PBR** `pbrmat` | – | A lit physical material: colour, roughness, metalness, glow. |
| **Phong** `phongmat` | – | A shiny lit material: colour, highlights and glow. |
| **Physical** `physicalmat` | – | The fullest material: clear coat (car paint), sheen (cloth), iridescence (soap bubbles) and transmission (glass, water) on top of PBR. |
| **Points** `pointmat` | – | For geometry drawn as points (sprites). |
| **Shadow Catcher** `shadowmat` | – | Invisible except for the shadows that fall on it: a floor for objects composited over video. |
| **Sprite** `spritemat` | – | Soft round glowing points (stars, sparks, dust) for geometry drawn as points, sized by distance. |
| **Toon** `toonmat` | – | Cartoon shading in a few flat steps of light. |
| **Wireframe** `wireframemat` | – | Only the edges of the triangles, in one colour (not lit). |

## COMPs — 3D objects, panels and sub-networks (13)

### 3D

| Operator | Inputs | What it does |
| --- | --- | --- |
| **Camera** `cam` | – | Where the Render TOP looks from. |
| **Environment Light** `envlight` | – | Lights PBR materials with a picture all around (an equirectangular panorama TOP): reflections and soft light. The Render TOP uses the first one in its network; it can also be the background. |
| **Geometry** `geo` | 0–1 | A 3D object: its input geometry (a SOP) with a material, or points from a POP (dots, sprites, lines or copies of a shape). Instancing draws a SOP many times, placed, turned, sized and coloured by a CHOP (channels), a DAT (table columns), a SOP (its points) or a TOP (its pixels). |
| **Light** `light` | – | Ambient, directional, point or spot light. |

### Animation

| Operator | Inputs | What it does |
| --- | --- | --- |
| **Animation** `animation` | 0–1 | Keyframed channels you draw in a curve editor (each key with an ease: smooth, linear, ease in/out, step, bounce, elastic), played on its own clock, the show clock, or at a time from its input; bind parameters to its channels like a CHOP's. |

### Networks

| Operator | Inputs | What it does |
| --- | --- | --- |
| **Base** `base` | – | A sub-network (double-click or I to go inside, U to come back). Shows its own display-flagged TOP. |
| **Replicator** `replicator` | 0–1 | Copies of a template (an operator or a component beside it), one for each row of a table after the first, or a number of them. In each copy, expressions see replica.index, replica.count and replica.row.<column>. The copies are shown together: pictures in a grid or over each other, channels as one sample per copy, geometry merged, 3D objects in the Render TOP. |

### Panels

| Operator | Inputs | What it does |
| --- | --- | --- |
| **Button** `button` | – | A button in perform mode; channel v1 is 1 while pressed (momentary) or after a press (toggle). |
| **Field** `field` | – | A text box in perform mode: its text (op('field1').text, the live value <id>.text) and channel length. |
| **Knob** `knob` | – | A knob in perform mode (and on the Runner's operator panel): channel v1, the live value <id>.value, mappable to MIDI. |
| **Radio Buttons** `radio` | – | A choice of several (one at a time) in perform mode: channel v1 is the number of the chosen one from 0 (live value <id>.value). |
| **Slider** `slider` | – | A slider shown in perform mode (and on the Runner's operator panel); its value is channel v1, a live value (<id>.value) you can map to MIDI. |
| **XY Pad** `xypad` | – | A square to drag a point in, in perform mode: channels x and y (live values <id>.x and <id>.y). |
