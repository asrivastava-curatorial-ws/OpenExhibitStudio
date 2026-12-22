# Sky: planetarium and fulldome

The **Sky** workspace (Create group) is a planetarium: the sky for any place and any time, past or
future, with 41,411 stars down to magnitude 8, the Sun, the Moon (with its phases) and the
planets, 89 constellations (lines, boundaries and names), 140 star clusters, nebulae and
galaxies, the Milky Way, the atmosphere with sunrise and sunset colours, refraction and a
landscape. A sky plays on a kiosk as a **Sky** layer (tap a star or planet to learn about it) and
in the Mixer as a clip; for domes it makes fulldome masters.

The positions of the Sun, Moon and planets, their rising and setting and eclipses come from
astronomy-engine; the catalogue is described in `public/sky/ATTRIBUTION.md`.

## Looking at the sky

Drag to look round, wheel or pinch to zoom. The bar at the bottom switches what is drawn and runs
the clock (earlier, slower or backwards, real time or stop, faster, later, now). Keys work as in
the common planetarium programs:

| Keys | |
|---|---|
| C, V, B | constellation lines, names, boundaries |
| E, Z | equatorial and azimuthal grids |
| G, Q, A, H | ground, compass points, atmosphere, horizon line |
| D, P, S, Alt+S | deep-sky objects, planet names, stars, star names |
| `,` `.` `;` | ecliptic, celestial equator, meridian |
| J, K, L, 8 | slower or backwards, real time or stop, faster, now |
| `=` `-`, `[` `]`, Ctrl+`=` Ctrl+`-` | a day, a week, an hour later or earlier |
| Space, `/`, `\` | centre the chosen object, zoom in on it, zoom out |
| PgUp, PgDn, arrows | zoom and turn |
| Ctrl+F (F3), F4, F5, F6 | Search, Sky and view, Date and time, Place |
| Ctrl+N | night mode (red) |

The windows on the left:

* **Place** — latitude, longitude, height, time zone, and a list of places to choose from.
* **Date and time** — the clock and how it starts (now, or a set date and time), with *Coming up*:
  sunrise and sunset, moonrise and moonset, the Moon's phases and the next eclipses.
* **Sky and view** — what is drawn, the faintest stars, the projection (perspective,
  stereographic, fisheye, equal area, orthographic, cylinder, Mercator), the landscape (a 360°
  picture with a transparent sky) and the field of view.
* **Search** — stars, planets, constellations and deep-sky objects by name; the chosen object
  shows its information (magnitude, distance, rising and setting) and can be followed.
* **Show** — steps of a show: each step has what is shown, the view to move to and how long the
  move takes, the time (jumps and how fast it runs), a caption and a sound, and lasts some seconds
  or waits for a tap or GO. *Update from what is shown* takes the current sky into a step.
* **Visitors** — what a kiosk offers: buttons (lines, names, planets, ground, daylight, time),
  tapping stars and planets, dragging and pinching, going back to the start after some seconds.

## Fulldome

**Fulldome** makes dome masters (a fisheye looking up, the front at the bottom): of the sky, of a
360° picture or video, or of a 3D scene (glTF and others, with its camera and animation). The dome
angle, tilt and front are set for the dome. **Export…** writes a picture of the moment, numbered
pictures or a video; a **Dome** layer on a square screen plays it live through the projectors
(with Mapping for the dome's calibration).

Example **24 Planetarium** has a kiosk sky with buttons and an evening show for a dome.
