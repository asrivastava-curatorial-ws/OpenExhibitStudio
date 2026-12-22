# Sketches (creative coding)

The **Sketch** workspace (Create group) writes creative-coding sketches in p5.js (version 1), the
way the p5.js editor does: `setup()` runs once, `draw()` every frame, and `mousePressed()`,
`keyPressed()`, `touchStarted()` and the other event functions when something happens. A sketch
plays in a scene as a **Sketch** layer and in the Mixer as a clip; it can read and set the
exhibit's variables and send events to its rules.

## The workspace

The bar at the top chooses the sketch and runs it:

| Control | Does |
|---|---|
| ▶ (Ctrl+Enter) | Runs the sketch in the preview |
| ■ (Ctrl+Shift+Enter) | Stops it |
| *Auto-refresh* | Runs it again a moment after the code changes |
| name ✎ | Renames the sketch |
| **Examples…** | Starts from an example: basics, motion, science (pendulum, waves, orbits, Game of Life), generative, 3D (WEBGL, shaders), data, and talking to the exhibit |
| **New** | An empty sketch |
| **Import…** | Files from the p5.js editor: its downloaded `.zip`, or `.js` and data files (scripts run in the order of its `index.html`; pictures and sounds go to Media) |
| **Download…** | A `.zip` with `index.html`, `p5.min.js`, `style.css`, the files and the media the code names: it opens in any browser |
| **Add to scene** | Adds a Sketch layer playing it to the current scene |

**Files** lists the sketch's files: `sketch.js` and any others (＋). Other `.js` files run before
`sketch.js`; data files (`data.json`, `words.txt`, shaders) are loaded by name
(`loadJSON('data.json')`). The **Preview** takes the mouse and keys; the **Console** shows what
the sketch prints and its errors, with the file and line (click to go there). A sketch that
throws an error stops, so one mistake does not fill the console.

## Pictures, sounds and fonts

Loaders find the sketch's own files and the exhibit's media by name, so
`loadImage('logo.png')`, `loadSound('chime.wav')` or `loadFont('title.ttf')` work when that file
is in **Media**. `exhibit.asset(name)` gives the address of any media file. Text is drawn in the
exhibit's fonts: `textFont('Noto Sans')` writes every Indian script the exhibit text uses.

## Talking to the exhibit

Every sketch has an `exhibit` object:

| Call | Does |
|---|---|
| `exhibit.get(name)` | The value of an exhibit variable |
| `exhibit.set(name, value)` | Sets a variable (rules on *variable changes* start) |
| `exhibit.emit(name, value)` | Sends an event: rules that start *When an event happens* with that name run, with the value as the event's value |
| `exhibit.on(name, fn)` | Calls `fn(value)` whenever the variable changes (a hardware button that adds 1 to a variable, a rule, another screen) |
| `exhibit.vars` | All variables |
| `exhibit.asset(name)` | The address of a media file, for p5 loaders |

When an exhibit runs on several computers, only one of them sets and sends, so a sketch shown on
two screens does not count twice.

## Touch

The mouse and every finger reach the sketch as in p5: `mouseX`, `mouseY` and `mouseIsPressed`
follow the first finger, and `touches` holds every finger on the screen (`x`, `y`, `id`), so
several visitors can draw at once. Keys reach the sketch while it is shown.

## The Sketch layer

| Setting | |
|---|---|
| Sketch | Which sketch it plays |
| Fit | *Show all*, *Fill (crop)* or *Stretch* the sketch's canvas into the layer |
| Black behind the sketch | Fills the layer black first (off: a transparent canvas shows the scene) |
| Visitors can touch it (and use keys) | Off for sketches that only show something |

A sketch made with `createCanvas(1920, 1080)` fills a Full HD screen pixel for pixel. Cameras
(`createCapture(VIDEO)`) work in the Runner (on Linux without asking; Windows and macOS ask for
permission the first time).

Examples **35 Sketch lab** (kaleidoscope light painting, a colour-mixing light wall, tone figures)
and **36 Camera stations** (stop-motion studio, jump replay, photo mosaic, stride meter) are made of
sketches.
