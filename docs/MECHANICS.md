# Mechanics

The **Mechanics** workspace designs the moving parts of hands-on exhibits: cranks, gears, linkages,
sliders, brackets, cases and frames. It has three kinds of documents:

* **Parts**: solids made from constrained sketches and a history of features (extrude, revolve, holes,
  fillets, patterns…), with parameters, materials and mass. They go out as STEP for other CAD programs,
  STL, 3MF and OBJ for 3D printing, and as 3D models for screens.
* **Assemblies**: parts joined by joints that move (turning, sliding…), joints that follow others
  (gears, racks) and linkages solved round their loops. An assembly plays its motion on a screen, and
  goes out as STEP, URDF (for robot and motion tools) and a parts list.
* **Drawings**: 2D drafting for the workshop, driven by a command line: lines, arcs, hatches,
  dimensions, blocks, layers, views of parts (hidden lines dashed), parts lists, a sheet with a title
  block. They go out as DXF (for laser and CNC cutters), PDF and SVG, and DXF files come in.

Everything is saved **inside the exhibit** (`mechanics` in `exhibit.json`). The geometry kernel is
OpenCascade (through replicad) and sketches are solved by the solver of FreeCAD's sketcher (planegcs):
both run inside the app, offline.

Example: **32 Mechanism wall**: a gear pair on a plywood frame (its size as parameters), a crank and
slider (a pump) and a four-bar linkage (a waving arm), each moving on a kiosk; a drawing of the frame.

## The window

| Part | What it holds |
|---|---|
| Top bar | The document (parts, assemblies, drawings), **+ Part**, **+ Assembly**, **+ Drawing**, Rename, Duplicate, Delete |
| Ribbon | Tabs of tools in groups (SOLID, INSPECT, MAKE for parts; SKETCH while a sketch is open). VIEW on the right: Iso, Front, Top, Right, Fit |
| Browser (left) | Units, **Parameters**, the origin planes (XY, XZ, YZ), bodies with their volume, sketches (edit ✎, show or hide) |
| View | Right-drag turns, middle-drag pans, the wheel zooms where the pointer is. Click picks faces, edges, sketch regions and planes; Shift adds |
| Timeline (bottom) | The features in order. Double-click edits one; right-click: Edit, Rename, Suppress, Roll back to here, Move earlier or later, Delete. Drag the marker to roll the part back: features after it are not built |
| Status line | What the tool wants next, the solver's state, build errors; the build time on the right |

## Sketches

Pick a plane (or a flat face of the part) and **Sketch** (S). The view turns to face it.

| Group | Tools (key) |
|---|---|
| Create | Line (L, click point after point; click the first to close), Rectangle (R), Centre rectangle, Circle (C), Arc (A: start, end, a point on it), Polygon (its sides on the sketch bar), Slot, Spline (S, Enter or double-click finishes), Point (P) |
| Modify | Select; **Fillet** (click a corner of two lines; radius on the sketch bar); **Trim** (T: click the piece to cut away, up to where the curve crosses others; a curve crossing nothing goes); **Offset** (the selected chain of lines and arcs, or circles, by the distance on the sketch bar: a closed loop grows, negative shrinks it); **Mirror** (the selection about the last selected line, or the vertical or horizontal axis); Construction (X); Delete (Del) |
| Constraints | Coincident, Horizontal, Vertical, Parallel, Perpendicular, Tangent, Equal, Midpoint, Concentric, Symmetric, Fix: select the geometry first; the buttons that fit the selection light up |
| Dimension (D) | Click a line, then beside it: its length. Two points: horizontal, vertical or aligned, by where the label goes. Two lines: the angle between them, or their distance if parallel. A circle or arc: its diameter or radius |

Dimensions are typed into the box that opens (double-click one to change it later). A value can be an
expression with parameters and units: `width / 2`, `30 mm + 1 in`, `teeth * module`; such labels show ƒ.
The sketch bar says how many **degrees of freedom** are left, *Fully constrained*, or which
constraints conflict. Points can be dragged: the solver keeps every constraint while they move.

A fillet keeps the corner as a construction point where the two lines would meet, so dimensions to
the corner, and the lines' lengths, still measure to it. Trim ties the new ends onto the curves they
stop at; mirrored points are tied by symmetry; offset lines stay parallel and offset arcs share their
centres. Closed regions are shaded: those are what Extrude and Revolve use (holes inside are kept).

## Features

| Feature | What it does |
|---|---|
| Extrude (E) | Regions of a sketch pulled straight: one side, symmetric, two sides, or through all; the other way; a **draft angle** (sides tilt inwards, negative outwards, as for moulded parts) |
| Revolve | Regions turned about a line of the sketch (or its X or Y axis) by an angle |
| Sweep | Regions moved along a path (another sketch's curves) |
| Loft | Between the regions of two or more sketches, smooth or ruled |
| Hole (H) | At the points of a sketch: simple, counterbore or countersink; to a depth or through all |
| Primitive | Box, cylinder, sphere, torus or cone on a plane, without a sketch |
| Standard | Spur gears (module, teeth, thickness, bore, pressure angle; involute teeth), racks, bolts, nuts, washers, bearings, pulleys, shafts, springs |
| Import | A STEP, IGES or STL file of the exhibit as a body |
| Fillet, Chamfer | Picked edges rounded or cut at 45° |
| Shell | The part hollowed to a wall thickness, picked faces left open |
| Pattern | Features repeated in a line (one or two directions) or round an axis |
| Mirror | Features mirrored about a plane |
| Plane | A construction plane at an offset from another plane or a face |

Each solid feature **joins** the body, **cuts** it, keeps where they **intersect**, or makes a **new
body**. Features remember the faces and edges they were given by where they are on the part, so a
fillet still finds its edge after the part gets wider. A feature that fails is marked in the timeline
with the reason; the ones after it still build.

**Parameters** (ƒx): named values with units, made from each other (`gap = 2 mm`, `width = 4 * pitch +
gap`). Every number in a dialog or a dimension can use them. **Material**: 17 materials (metals,
plastics, woods, acrylic, glass, rubber…) give the colour and, from the density, the mass.

**INSPECT** shows the volume, mass, centre of mass and size; with faces or edges picked, their area or
length, the distance between two parallel faces, or from centre to centre.

**MAKE** exports STEP, STL, 3MF and OBJ, and **To exhibit** adds the part to Media as a 3D model (GLB)
for 3D model layers.

## Assemblies

**Insert a part** adds a component (a copy of a part; one part can be used many times). The first
component is grounded (⚓): it stays where it is placed. **Joint**: pick a point on the part that moves
(round edges snap to their centres, flat faces to where you point), then a point on what it joins. The
two points meet, their faces against each other (**Flip** turns the moving part round).

| Joint | Moves |
|---|---|
| Rigid | Not at all: welded, glued, bolted |
| Revolute | Turns about the axis (an angle) |
| Slider | Slides along the axis (a distance) |
| Cylindrical | Turns and slides |
| Ball | Turns about the axis and tilts |
| Planar | Slides about on the face |

A joint's value has a slider and a box, **limits**, and **Animate** (one turn, or between its limits).
**Follows** links it to another joint by a **ratio** and an **offset**: gears turn by −(driver's teeth ÷
driven teeth), a rack moves mm per degree of its pinion; an offset of half a tooth pitch (360 ÷ teeth ÷ 2)
puts the teeth into the gaps.

**Linkages.** A joint whose part is already held by another joint **closes a loop** (↺): a four-bar
linkage, a crank and slider. Making one marks the other joints round the loop **Solved** (≈): they take
the values that make the loop fit, and the first joint of the loop drives it. Turn the driver and the
rest follows; when the lengths cannot reach, the closing joint says so in red. Any joint can be ticked
or unticked as Solved.

**Exports**: STEP of the whole assembly, **URDF** (a zip with STL meshes, for robot and motion
tools), a **parts list** (CSV: item, part, quantity, material, mass, part number, description), and **To
exhibit**: a 3D model with its motion as the animation *Motion* (every driving joint once through its
range, everything else following). Put it on a screen as a 3D model layer with *Animation name*
`Motion`; *Seen from above* and *Zoom* set the starting view.

## Drawings

Drawings are drafted in millimetres on a sheet (A4 to A1, Letter, or none), y up. Type a command (or
its short name) into the command line, or use the ribbon; Enter (or Space) on an empty line repeats
the last command; Esc stops one.

| Commands | Short names |
|---|---|
| Draw | LINE (L), PLINE (PL, A for an arc segment), RECTANG (REC), CIRCLE (C, D for a diameter), ARC (A, three points), POLYGON (POL), ELLIPSE (EL), SPLINE (SPL), TEXT (T), HATCH (H: solid, lines, cross, brick, dots) |
| Modify | MOVE (M), COPY (CO), ROTATE (RO), SCALE (SC), MIRROR (MI), OFFSET (O), TRIM (TR), EXTEND (EX), FILLET (F, R for the radius), ARRAY (AR, rows and columns), EXPLODE (X), ERASE (E), MATCHPROP (MA) |
| Annotate | DIMLINEAR (DLI), DIMALIGNED (DAL), DIMRADIUS (DRA), DIMDIAMETER (DDI), DIMANGULAR (DAN), DIST (DI) |
| Blocks | BLOCK (B), INSERT (I) |
| Other | VIEW, BOM, ZOOM (Z, everything in sight), UNDO (U) |

Points are clicked or typed: `x,y`; `@dx,dy` from the last point; `@length<angle`; or just a length
in the direction the pointer shows. **OSNAP** (F3) snaps to ends, middles, centres, quadrants and
crossings; **GRID** (F7); **ORTHO** (F8) keeps lines horizontal or vertical; **SNAP** (F9) to the grid.
A window from left to right selects what is inside; from right to left, what it touches.

**Layers** (left): colour, linetype (continuous, dashed, centre, hidden), lineweight, visible,
locked; new drawings have layers for outlines, hidden lines, centre lines, dimensions, text and
hatching. **Views of parts**: a part, a direction (front, back, top, bottom, left, right, iso) and a
scale; hidden edges are dashed, and views follow the part when it changes. **Parts list**: the
table of an assembly's parts. **Sheet**: size, title, drawn by, scale, number; the title block fills in.

Exports: **DXF** (views and dimensions as lines and text, blocks exploded), **PDF** and **SVG**
(lineweights, linetypes, text as outlines). **DXF in** adds the lines, polylines, circles, arcs,
ellipses, splines, texts and block inserts of a DXF file.

## Keyboard

| Where | Keys |
|---|---|
| Part | S sketch, E extrude, H hole, F fit, Esc clears the selection or closes the dialog, Enter applies it |
| Sketch | L line, R rectangle, C circle, A arc, P point, S spline, D dimension, T trim, X construction, Del deletes, Esc steps back |
| Drawing | The command line has the keyboard; F3 OSNAP, F7 GRID, F8 ORTHO, F9 SNAP |
| Everywhere | Ctrl+Z, Ctrl+Shift+Z: undo, redo |

## File format

`mechanics` in `exhibit.json` holds the documents, each with a `kind`:

* **part** `{ id, kind: "part", name, unit, params, material, features, rollback?, color?, partNo?,
  description? }`. Sketches are features with `plane`, `geom` (points, lines, circles, arcs, splines)
  and `cons` (constraints; dimensions have a `value` expression). Faces and edges that features use
  are `{ at, rel, dir, kind }`: where they were, also as a fraction of the part's size.
* **assembly** `{ id, kind: "assembly", name, unit, components, joints }`: a component `{ id, name,
  part, place: [x, y, z, rx, ry, rz], grounded?, hidden? }`; a joint `{ id, name, kind, parent,
  child, a, b, value, value2?, min?, max?, link?: { joint, ratio, offset? }, solved?, flip? }`, where
  `a` and `b` are `{ at, z, x }` on the parent and the child.
* **drawing** `{ id, kind: "drawing", name, unit, layers, entities, blocks, sheet?, dimStyle? }`.

The full types are in `src/shared/mech.ts`.
