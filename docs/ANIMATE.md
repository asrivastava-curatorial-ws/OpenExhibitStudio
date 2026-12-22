# Animate

The **Animate** workspace is a vector animation editor in the way of the classic Flash authoring
tool: tools on the left, the stage, the timeline below, and **Properties**, **Library** and
**Actions** on the right. Animations play in exhibits through the *Animation* layer (buttons work,
frame scripts can talk to the exhibit), as clips in the Mixer, and as stand-alone web pages
(**Export HTML…**). Flash movies (.swf) can be imported to edit them; the SWF layer still plays
any movie exactly as it was.

## Drawing

| Tool | Key | |
|---|---|---|
| Selection | V | Click, Shift+click, drag a box; drag to move (Alt+drag copies, Shift keeps it straight); arrows nudge (Shift ×10) |
| Subselection | A | Drag the points and curve handles of a shape's paths |
| Free transform | Q | Corner and edge handles scale (Shift keeps proportions, Alt from the centre); just outside a corner rotates (Shift: 15° steps); along an edge skews; the circle is the transformation point |
| Pen | P | Click for corners, drag for curves; click the first point to close; Enter or a double-click finishes, Esc drops it |
| Text | T | Click to type, click a text to edit it; Esc or Ctrl+Enter finishes |
| Line | N | Shift: 45° steps |
| Rectangle | R | Shift: square, Alt: from the centre; corner radius in Properties |
| Oval | O | Shift: circle, Alt: from the centre |
| PolyStar | | From the centre outwards; sides and star points in Properties |
| Pencil | Y | Freehand lines, smoothed |
| Brush | B | Freehand strokes in the fill colour |
| Paint bucket | K | Fills the clicked path with the fill colour |
| Ink bottle | S | Gives the clicked path the stroke colour and width |
| Eyedropper | I | Picks a fill (then the paint bucket) or a stroke (then the ink bottle) |
| Eraser | E | Removes the paths it touches; *Faucet* (or Shift) removes only a fill or an outline |
| Hand | H | Or hold Space; the wheel scrolls, Ctrl+wheel zooms |
| Zoom | Z | Alt: out. Ctrl+= and Ctrl+- zoom, Ctrl+0 fits the stage |

X swaps the stroke and fill colours. Each drawing is an object of its own (it can be moved, tweened
and transformed without cutting into others); fills can be solid, linear or radial gradients, or
pictures.

**Modify**: Ctrl+G groups (double-click a group to edit inside it), Ctrl+Shift+G ungroups, Ctrl+B
breaks symbols, groups and pictures apart, Ctrl+↑/↓ bring forward/send backward (with Shift: to the
front/back), Ctrl+Shift+D distributes to layers, **Align** in Properties (to the stage or to each
other, spaced evenly). Ctrl+C, Ctrl+X, Ctrl+V (a little to the side), Ctrl+Shift+V (in place),
Ctrl+D duplicates, Ctrl+A selects everything on unlocked layers, Delete removes.

## Symbols

**F8** turns the selection into a symbol (choose movie clip, graphic or button and the
registration point); **Ctrl+F8** makes an empty one. Double-click an instance to edit its symbol
in place (the rest of the stage dims); the edit bar above the stage shows where you are, and Esc
or a double-click on an empty part goes back. Ctrl+E switches between the symbol and the movie.

* **Graphic**: plays in step with the timeline that holds it (*Looping*: loop, play once or a
  single frame, from a chosen first frame).
* **Movie clip**: has its own playhead, can have an **instance name**, and scripts can control it
  (`this.wheel.gotoAndPlay(1)`).
* **Button**: frames 1–4 are Up, Over, Down and Hit (where it reacts; Up when Hit is empty). A
  button instance's script in the Actions panel runs when it is released.

Instances have colour effects (alpha, brightness, tint, advanced), blend modes and filters (drop
shadow, glow, blur). The **Library** shows symbols with a preview, how often each is used,
folders, pictures and sounds; drag them onto the stage.

## Timeline

Frames are spans that begin at a keyframe (● with content, ○ blank) and last until the next.

| | |
|---|---|
| F5 / Shift+F5 | Insert frames / remove frames |
| F6 | Keyframe with what is shown there (on a keyframe: the next frame) |
| F7 | Blank keyframe |
| Shift+F6 | Clear keyframe (its frames join the one before) |
| Ctrl+Alt+C / X / V | Copy / cut / paste frames (the frame menu also pastes over) |
| Ctrl+Alt+A | Select all frames |
| Enter | Play or stop; , and . step; Home and End |
| Ctrl+Enter | Test |
| F9 | Actions |

Right-click frames for **Create Classic Tween**, **Create Shape Tween**, **Remove Tween**, convert
to keyframes, clear frames and **Reverse Frames**. Drag a selected keyframe to move it;
double-click a span to select it. Classic tweens move, turn, scale, skew and fade an element
between two keyframes that hold it (with easing, extra turns, and along the path of a **motion
guide** layer, optionally oriented to it); shape tweens morph the shapes of one keyframe into the
next. A dashed tween line means the tween has nothing to change yet.

Layers: show/hide, lock, outline view (the coloured square), drag to reorder, double-click to
rename; right-click for guide and mask layers. A **mask** layer shows the *masked* layers under it
only where it has content. **Onion skin** (◎) shows the frames around the playhead; **Auto
keyframe** (◆, on by default) makes a keyframe where you change something between keyframes.

## Scripts

Frame scripts and button scripts are JavaScript, run when the playhead enters the keyframe (or the
button is released). `this` is the timeline (the movie or a movie clip):

```js
this.stop();                       // play(), gotoAndPlay(frame or 'label'), gotoAndStop(…), nextFrame(), prevFrame()
this.score = (this.score || 0) + 1; // values kept on the timeline
this.ball.x += 20;                 // named instances: x, y, alpha, rotation, scaleX, scaleY, visible, text
exhibit.emit('finished', 3);       // an event the exhibit's rules can react to
exhibit.set('score', 10);          // exhibit variables (dynamic text shows them too)
exhibit.goto('Scene 2');           // other actions: exhibit.act([...])
trace('frame', this.currentFrame); // written to Test's output
```

The **Code snippets** menu adds common ones. While editing, playback runs no scripts; **Test**
runs them, shows `trace` output and lists what would be sent to the exhibit (nothing is sent).

## Importing Flash movies

**Import SWF…** (or *Make an editable copy* of a .swf already in the exhibit) reads the movie in
the page: shapes with solid, gradient (including focal, mirrored, repeated and linear-light) and
picture fills, strokes, morph shapes, sprites as movie clips, buttons, static text (as outlines),
text fields, pictures (lossless, JPEG, JPEG with alpha), sounds (MP3, PCM, ADPCM, streamed music),
masks, filters (shadow, glow, blur), blend modes, colour effects, labels, and zlib or LZMA
compressed files. Placements become keyframes, and runs of frames that a classic or shape tween
reproduces become tweens again. Simple ActionScript 1/2 (stop, play, goto, FSCommand, properties
of named clips) becomes JavaScript; more complex code is kept as a comment (a `stop()` in it still
stops). ActionScript 3, video, clip events, 9-slice scaling and some filters are not carried over:
the import lists what was left out. The original file is kept, so the **SWF** layer can still play
the movie exactly.

## Exporting

**Export HTML…** writes one .html file with the player, the animation, its pictures and sounds:
it plays in any browser, full window, with working buttons and scripts (variables stay in the
page; events are sent to the page as `animation-event`). **Add to scene** puts an Animation layer
that plays it on the current scene.
