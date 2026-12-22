# Film

The **Film** workspace (Create group) edits films for exhibits: footage is brought in, cut on
timelines, composited, graded, mixed and delivered — as a file for any player or editing system,
or straight into the exhibit, where a **Film** layer (or a film clip in the Mixer) plays a timeline
as it is, with no render. A film holds a media pool with bins, any number of timelines, multicam
clips, a gallery of graded stills and a render queue.

Eight pages sit along the bottom (Shift+1 … Shift+8): **Media**, **Photo**, **Cut**, **Edit**,
**Composite**, **Colour**, **Sound** and **Deliver**.

## FFmpeg

Film reads and writes media through FFmpeg, which comes with the Windows installer, the macOS app
and the Linux AppImage (the .deb uses the system's `ffmpeg` package). The top bar shows the version
in use; **⚙ Film settings** can point at another one. With FFmpeg:

* every format FFmpeg reads can be edited (ProRes, DNxHR, HEVC, MXF, AVI, MPEG-TS, DPX, EXR, TIFF,
  PSD, picture sequences …): files the viewer cannot play get **optimised media** (H.264, or HAP
  Alpha when they have transparency, or PNG for pictures) that plays in their place — made
  automatically when a file is added, or from the pool's menu;
* sound is decoded once to a cache (48 kHz) for exact, sample-accurate mixing and waveforms;
* the pool shows picture thumbnails and the timeline shows picture strips;
* renders write every format below, and can decode the original files frame by frame.

Without FFmpeg the workspace still edits, grades and mixes what the viewer plays (H.264, VP9, AV1
in MP4 or WebM, and pictures), and renders MP4 or WebM with the viewer's own encoders.

## Media

**Media storage** lists this computer's places (home, desktop, videos, pictures, mounted drives,
the exhibit's own media); numbered pictures show as one **sequence**, which becomes one movie
(ProRes 4444, keeping transparency) at the film's frame rate. Select files (Ctrl or Shift for
more) and **Add to the pool**, or drop files onto the pool. A file double-clicked plays in the
viewer before it is added.

The **media pool** keeps clips in **bins** (right-click: new bin, rename, delete; drag clips onto a
bin to move them), as thumbnails or a list with length, size, frame rate and codec. Its menu makes
a new timeline from the selected clips, a **multicam clip** (lined up by their starts, timecodes or
sound), optimised media, keywords, notes and colour labels. A clip's tooltip and the inspector's
**File** tab show what FFmpeg found: codec and profile, size, frame rate, bit depth, colour,
sound, timecode.

## Photo

The **album** shows the pool's pictures, filtered by **Picked**, **Rated** or **Rejected**. The
viewer shows the picture with its adjustments; the **rating bar** sets stars (1–5), picks (P) and
rejects (X), and the arrow keys move through the album. **Adjust**: exposure (EV), contrast,
highlights, shadows, whites, blacks, temperature, tint, vibrance, saturation, clarity, sharpen,
vignette; crop to a shape, straighten, quarter turns. **Put on the timeline** places the picture
with its adjustments (as a grade); **Save a JPEG into media** or **Export** writes it full size.

## Cut

For quick edits: a compact pool, one viewer that shows the **source clip** or the **timeline**, and
two timelines — the whole film above (click to go anywhere) and the part around the playhead below.
Edits from the source: **Smart insert** (at the cut nearest the playhead), **Append at end**,
**Ripple overwrite** (replace the clip under the playhead, the rest moving to fit), **Close up**
(on the track above, at the playhead), **Place on top** and **Source overwrite** (lined up where
the source's timecode meets the timeline's). **Split**, **Dissolve**, **Smooth cut** and **Dip**
work at the playhead.

## Edit

Pool and **Effects** library, the **source** and **timeline** viewers, the **inspector** and the
timeline. Each viewer has its transport, timecode (click to type one, or `+10`/`-1:00`), marks and a
jog strip; drag the source viewer's picture to the timeline.

**Three-point editing.** Mark in and out on the source (I, O) and an in on the timeline (or use the
playhead), choose the destination tracks (the **V** and **A** buttons on the track headers), then:
**Insert** (F9), **Overwrite** (F10), **Replace** (F11, lined up on the playheads), **Place on top**
(F12), **Append at end** (Shift+F12), **Ripple overwrite** (Shift+F10) or **Fit to fill**
(Shift+F11, the speed changes so the source fills the marked part).

**Tracks**: subtitle tracks on top, video tracks (the highest in front), audio tracks below. Track
headers lock, hide, mute, solo and arm for recording; right-click to add or delete tracks, rename,
make taller or shorter, or set a subtitle track's language.

**Tools** (above the timeline):

| Tool | Key | |
|---|---|---|
| Select | A | click, Shift adds, Ctrl toggles, drag a box; drag clips (Alt+Shift: a copy; Ctrl+Shift: insert, moving the rest); drag a clip's edge to trim it |
| Trim | T | edges trim and the rest follows (ripple); at a cut both sides move (roll); the body slips the media (slide on the name bar) |
| Blade | B | click to cut a clip (with its linked sound) |
| Dynamic trim | W | pick an edit point, play with J and L, and K puts the edit where the playhead stopped |

Snapping (N) catches cuts, marks, markers and the playhead (Shift drags freely); **linked selection**
(Ctrl+Shift+L) keeps a video and its sound together; Alt picks one alone. Ctrl+wheel zooms,
Shift+Z shows the whole timeline.

**Keys**: Space play/stop; J, K, L back, stop, forward (again: faster); ← → a frame (Shift: a
second); ↑ ↓ the previous and next cut (Shift: marker); Home, End; I, O marks (Alt clears); X marks
the clip under the playhead; Q switches between the viewers; F match frame (the clip's source at
the same frame); Ctrl+B split at the playhead; Backspace deletes and leaves a gap, Delete (or
Shift+Backspace) deletes and closes it; Ctrl+C, X, V (Ctrl+Shift+V pastes as an insert); , and .
nudge clips or the chosen edit by a frame (Shift: five); M marker; D enable or disable clips;
Ctrl+T transition (Ctrl+Alt+T pictures only, Ctrl+Shift+T sound only); Ctrl+Z, Ctrl+Y undo and redo.

**Keyboard shortcuts…** (in ⚙ Film settings) lists every action with its keys: find an action or a
key, click ＋ and press the keys to add a combination (another action of the same place that had it
loses it), × to remove one, ↺ for the default. Keys of the Cut and Edit pages, the Colour page and
the Photo page work on their page only and may repeat Film's (the arrows move between pictures on
the Photo page). The keys are kept on this computer, for every exhibit.

On clips: **fades** — drag the small handles at the top corners; **clip gain** — drag the line on
sound clips; **transitions** sit over cuts (drag their right edge to lengthen; right-click removes).
A clip's menu: cut, copy, paste, delete, ripple delete, enable, link and unlink, add or remove
transitions, change speed, reverse, freeze frame, new compound clip, decompose, open a compound
clip's timeline, open in the source viewer, rename, colour; on multicam clips, switch angle.

**Inspector**:

* **Video**: zoom, position, rotation, anchor, pitch and yaw, flips, fit (fit, fill, stretch, own
  size); cropping with softness; **dynamic zoom** (pan and zoom from one rectangle to another);
  composite mode and opacity; **speed** (presets, freeze, a speed ramp of keys) and frame blending;
  fades.
* **Audio**: volume, pan, channels (stereo, left or right to both, mono), pitch in semitones, the
  pitch kept with speed changes or following them like tape, fades.
* **Effects**: the Mixer's library of effects (colour, blur, distort, stylise, keys, masks,
  shaders), each with a mix, in order.
* **Transition**: kind, length, where it sits on the cut (centred, starting or ending), ease and its
  own settings (softness, borders, angles, directions).
* **Title**: text (in every exhibit language), kind (text, lower third, rolling credits, crawl,
  typed in), font, size, weight, colour, alignment, place, spacing, box, shadow, outline.
* **Generator** settings, **Subtitle** text, and the **File** details.

Values with **◆** animate: the diamond adds or removes a key at the playhead, ‹ and › go to the
keys; once a value has keys, changing it sets a key at the playhead.

The **Effects** library: video transitions (dissolves, wipes, irises, pushes, slides, zooms, spins,
flashes), sound crossfades (0 dB, +3 dB, −3 dB), titles and subtitles, generators (solid colours,
gradients, patterns, noise, shaders …), the **adjustment clip** (its effects, grade and transform
change everything below it) and the exhibit's own pictures: sketches, animations, holograms,
sandboxes, tours, skies, scenes, node networks and Mixer compositions play live on the timeline.

**Compound clips** put clips into a timeline of their own (shown as one clip; decompose to undo).

**Multicam clips** hold several angles of one event — cameras, a screen recording, a separate
sound recorder. Select the clips in the pool and choose *New multicam clip* from the pool's menu,
lined up by their sound (each angle's sound against the first), their timecodes, or starting
together. Double-click it to see it in the source viewer and edit it in like any clip (or drag it
to the timeline). The **▦** button of the source viewer shows every angle of the multicam clip
under the timeline's playhead, playing together: click an angle (or press **1**–**9**) to cut to it
at the playhead — while the timeline plays, too, for a live cut — or Alt+click (Alt+1–9) to switch
the whole piece. The switches above the angles choose what a cut takes: picture and sound, the
picture only or the sound only. The red frame marks the angle seen, the green one the angle heard.
Pieces can be changed later from their menu, and exports to other editing systems list each
angle's own file and times.

## Composite

A clip's picture through a node network: **Composite this clip** makes a network with **Effect In**
(the clip) and an output; add operators between them (Tab), as in the Nodes workspace — keys,
masks, blurs, glows, particles, text, 3D, other media. The tiles show each operator working on the
clip at the playhead; the result takes the clip's place on the timeline.

## Colour

* **Gallery**: **Grab still** keeps a frame and its grade; double-click a still to use its grade on
  the clip, or add its nodes after the clip's.
* **Viewer**: **Highlight** shows what a node's key selects (again: the matte), **Pick** samples the
  picture into the qualifier (Shift adds to it), windows are drawn on the picture.
* **Nodes**: correctors in series (Alt+S), in parallel (Alt+P) or as layers (Alt+L), and outside
  nodes (Alt+O: the rest of the picture); drag nodes, wire outputs to inputs, use one node's key in
  another, disable (Ctrl+D), label, reset, choose the output.
* **Clips**: every clip of the timeline in order; click one to grade it.
* **Primaries**: lift, gamma, gain and offset wheels (drag the puck; Shift for fine moves; drag the
  bar below for the master), contrast and pivot, saturation, hue, temperature and tint, shadows
  and highlights, colour boost, mid detail, and **Auto balance**.
* **Curves**: custom Y, R, G, B curves with intensity, and hue against hue, saturation and
  luminance, luminance against saturation, saturation against saturation and luminance.
* **Qualifier**: hue, saturation and luminance (or RGB, or luminance alone) with softness, invert,
  clean black and white, blur.
* **Windows**: circles, rectangles, polygons and gradients, each soft inside and out, inverted or
  not; **Track** follows what is under a window frame by frame, forwards or backwards.
* **Blur** (or sharpen), **Key** (gain, offset, the key from another node), **Sizing** (zoom, pan,
  tilt, rotate) and **LUTs** (built-in looks and camera log conversions such as S-Log3, LogC3,
  V-Log, C-Log3, HLG and PQ to Rec. 709, or your own .cube files).
* **Previous** uses the grade of the clip before; **Copy** and **Paste** move grades between
  clips; **Versions** keep other grades of a clip to switch between; **Reset**.
* **Scopes**: waveform, RGB parade, vectorscope (with colour targets and the skin tone line) and
  histogram.

## Sound

The timeline's tracks, the **loudness** meters (momentary, short-term, integrated, true peak, against
a target such as EBU R128 −23 LUFS, streaming −14 or galleries −18) and the **mixer**: a strip for
every track, every bus and the main output, with a recording input, **EQ** (six bands: low and
high cut, shelves, bells, notch — drag the points on the graph), **Dynamics** (gate, compressor
with knee and make-up, limiter), **FX** (reverb, echo, chorus, de-esser, noise gate, pitch), the bus
it goes to, pan, fader and meter, record, solo and mute.

* **Record**: arm tracks (R), choose their input, and **Record** plays the timeline and records from
  the playhead (a voice-over); the take lands on the armed tracks.
* **Write automation**: while playing, fader and pan moves become keys on the track (the fader then
  follows them; **⌫ auto** clears them).
* **Bounce mix to a track**: the marked part (or all) mixed to a new track.
* **Measure the mix** gives integrated loudness, loudness range, the highest short-term and
  momentary loudness and the true peak (BS.1770 / EBU R128); **Normalise to the target** sets the
  main output's fader so the mix meets the target.

## Deliver

**Presets**: H.264 master; exhibit kiosks and screens; **HAP**, HAP Q and HAP Alpha for big screens
and projection; web 1080p (H.264), 4K (H.265), WebM (VP9), AV1; ProRes 422 HQ, 4444 and Proxy;
DNxHR HQX in MXF; FFV1 lossless; PNG, TIFF, DPX, OpenEXR and JPEG sequences; WAV, MP3, FLAC and AAC
sound.

Settings: file name, **into the exhibit's media** (ready for scenes, shows and the Mixer, and in
the pool) or a folder; format and codec; size (a timeline of another shape fits with bars);
quality or bit rate; bit depth (8 to 16, as the codec allows); encoder (automatic, software, or a
hardware encoder FFmpeg offers: NVENC, Quick Sync, AMF, VideoToolbox, VAAPI); sound codec, bit
rate and channels; the whole timeline or in to out; subtitles burnt in, beside the file (SRT or
WebVTT) or in it; decoding the original files. **Add to the render queue**, then **Render all** (or
one job); jobs show their progress and can be stopped.

## Interchange

**⇅ Interchange** (top bar) exports the timeline as a CMX 3600 **EDL**, **Final Cut Pro 7 XML**,
**FCPXML** 1.9 or **OpenTimelineIO**, and subtitles as SRT or WebVTT; it imports the same timeline
formats (clips are matched to the film's media by file name, or the files are brought in when their
paths exist) and SRT or WebVTT subtitles onto a new subtitle track. Files of other editing systems'
own project formats cannot be read.

## In the exhibit

* The **Film** layer (Media group) plays a timeline in a scene: loop or once, sound on or off,
  volume, subtitles in the visitor's language, the second Studio shows. Media actions: play, pause,
  restart, go to a frame — seconds, a timecode (`01:00:12:00`) or a marker's name. It sends
  `ended` when it finishes without looping.
* In the **Mixer**, a film clip plays a timeline as a clip, with its sound.
* Renders into the exhibit's media are ordinary media for scenes, shows and the Mixer.

Example **38 · Lantern Coast lobby film** is a film made of pictures, titles and a soundtrack with
grades, dynamic zoom, dissolves, subtitles and a look on an adjustment clip, playing in a lobby scene.
