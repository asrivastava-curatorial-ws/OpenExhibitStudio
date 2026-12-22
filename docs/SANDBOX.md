# Physics sandbox

The **Sandbox** workspace (Create group) builds hands-on physics for touch kiosks and projected
tables: things that fall, roll, swing and collide, gears and belts, springs and chains, water,
air and wind, rockets, magnets and light through lenses. Visitors build and play with it on a
**Sandbox** layer; it also plays in the Mixer as a clip. The world is in metres and seconds, with
real gravity, friction, density and restitution.

## Building

The tools sit on the left (letters in brackets are their keys):

| Tools | |
|---|---|
| Sketch (K) | draw freely: a loop becomes a circle, box or shape, a small circle on a thing adds an axle, a zig-zag a spring, a line a track; a scribble rubs out |
| Move (M), Drag (D), Rotate (R), Scale (S) | select and change things; Drag grabs and throws them while it runs |
| Cut (X), Brush (N), Eraser (E) | cut things in pieces, paint shapes, rub out parts of things and water |
| Polygon (P), Box (B), Circle (C), Gear (G), Plane (L) | shapes; gears mesh with each other; a plane is ground that goes on for ever |
| Spring (I), Fixate (F), Axle (H), Chain (O) | join things: springs, glue or pins, axles (with motors), chains |
| Thruster (T), Laser (A), Tracer (Q), Water (W) | rockets that push, laser pens, trails, water |

▶ (Space) runs it and pauses; *back to the start* restores the scene; *Keep this moment as the
start* keeps what you built and moved. Time can run slower or faster.

## Things, joints and attachments

Select a thing to set its **Material** (density, friction, bounciness, refraction or mirror for
lasers, attraction like a magnet, collision layers, ghost), **Look** (colour, outline, picture,
text, sound when hit), **Motion** (glued to the background, moves by itself — spin, shake, slide,
conveyor —, a platform seen from above, wing lift, starting speed, keys that drive it), **Info**
and **Script**. Killers remove what touches them; emitters drop copies; *Turn into water*.

Axles have motors (speed, strength, keys, *Turns only so far*), and belts join axles. Springs
have stiffness and a rest length. Attachments — thrusters, lasers, fans, tracers, emitters, pegs —
have their own settings, with keys that work them.

The **Scene** panel sets gravity (strength and direction, or *Seen from above* for table tops with
floor friction), air (friction, density, wind), water, the sky and a grid. **Graphs** plot
speeds, heights and angles while it runs.

## For visitors

**Visitors** decides what they get on the kiosk: the tools (*Tools they get*), on-screen controls
(buttons and sliders that drive motors, thrusters and fans), a parts tray of ready-made things,
*Two fingers move and zoom*, and *Start over after* seconds without visitors. *Use this view for
visitors* frames what the kiosk shows. **Lesson** adds a title, steps and a check (*Done when*, in
JavaScript) that tells visitors when they have done it.

The examples menu has thirteen ready-made sandboxes (marble machine, gear wall, mechanisms, air
column, shake table, water table, rocket launch, flyer launcher, light and lenses, turntable,
magnets, car race, ball-track wall); example **22 Hands-on physics** puts them all on one kiosk.
**Add to scene** places a Sandbox layer.
