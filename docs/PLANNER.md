# Planner

The **Planner** workspace (Install group) plans exhibitions and fairs on the floor, and the work around them.
It has three kinds of documents:

* **Floor plans** of a hall: walls, doors and fire exits, columns, zones, booths with their exhibitors,
  exhibits with the space and services they need, service points, visitor paths, texts, dimensions and
  symbols. The plan is **checked** as you draw it. You can walk through it in 3D, print it at scale, and put it
  on a kiosk as a stand finder.
* **Diagrams**: flowcharts, org charts, mind maps and free diagrams, with shapes that stay joined and one-click
  arranging.
* **Schedules**: the Gantt chart of a build-up, with working days, dependencies and the critical path.

Everything is saved **inside the exhibit** (`planner` in `exhibit.json`).

Example: **33 Science fair**. It has a 48 × 30 m hall with 32 booths and invented exhibitors, a hands-on zone,
a demo stage and a suggested route. It also has a flowchart of a visit, the team as an org chart, the build-up
as a Gantt chart, and a stand finder kiosk.

## Floor plans

| Part | What it holds |
|---|---|
| Toolbar | The tools (keys in brackets); view toggles: *Clearances*, *Walk to exits* (a heat map of the walk to the nearest exit), *Issues*; the checks button; *3D walk*; *Import* and *Export* |
| Left panel | **Catalogue** of exhibit types, **Booths** (the booth list), **Exhibitors**, **Checks** (the issues, numbered as on the plan), **Figures** |
| Plan | Pan with the right mouse button or Space-drag; the wheel zooms where the pointer is; F fits |
| Right panel | What is selected, or the plan's own settings: units, hall size, grid and snap, check limits, booth prices, sheet details, the underlay |

### Tools

| Tool | How |
|---|---|
| Select (V) | Click picks (Shift adds), drag moves, drag on empty floor selects in a box. Points of walls, zones and paths, and the far corner of booths and exhibits, have handles. R turns 90°, Ctrl+D duplicates, arrow keys nudge by the grid (Shift: ten), Delete removes |
| Wall (W), Zone (Z), Path (P) | Click point after point (Shift: straight); click the first point or double-click to finish, Esc cancels. Walls snap to the ends of other walls |
| Door (D) | Click on a wall: the door sits in it, along it. Width, swing (left, right, double, opening) and **fire exit** are in its properties |
| Column (C) | Click to place; square or round |
| Booth (B) | Drag a rectangle; numbers follow on |
| Booth rows | Click where the first row starts: rows, booths in a row, booth size, aisle, back to back, first number, prefix |
| Exhibit (E) | Pick a type in the catalogue, then click. Each type knows its footprint, height, clearance all round and in front (where its visitors stand: the side with the bar), visitors at once, minutes, services (power, data, compressed air, water, drain, lighting) and notes |
| Service (S) | A floor or wall point of a service |
| Text (T), Dimension (M), Symbol | A label; two points and an offset; a sign (entrance, stairs, lift, toilets, first aid, information, fire extinguisher, café, assembly point…) |

A path with *Round obstacles* treats its points as stops and finds its own way between them, around booths,
exhibits, columns and walls. Its length and walking time are shown.

### Booths and exhibitors

Each booth has a number, a size, a **status** (free, held, reserved, allotted) and an exhibitor. Its **type**
comes from its open sides: inline, corner, peninsula or island. Prices are worked out as area × price per m²,
plus a premium for each open side after the first, unless a booth has its own price.

The **Booths** list changes statuses and exhibitors in place and exports a CSV. **Exhibitors** come one by
one or from a CSV with a header row (name, category, contact, email, phone, area, notes). An exhibitor can be
given the selected booth. **Figures** add up booths and area by status, the money booked, the exhibits and
their visitors, how many people the floor and the exits hold, and the longest walk to an exit.

### Checks

| Check | Flags |
|---|---|
| Overlaps | Booths, exhibits and columns on top of each other or of walls |
| Clearances | Something standing where an exhibit's visitors stand, or inside its clearance |
| Aisles | Gaps people would walk through (over 0.3 m) narrower than the aisle width (default 1.8 m) |
| Exits | No fire exit; floor, booths or exhibits further than the longest walk allowed (default 45 m) by the shortest way round obstacles; one exit for more than 60 people |
| Access | Booths and exhibits that cannot be reached from a door |
| Turning space | No room for a wheelchair turning circle (default 1.5 m) in front of an exhibit or within a metre of it |
| Services | An exhibit further from the service it needs than the reach allowed (default 5 m), or none on the plan |
| Capacity | Exits too narrow for the people the floor holds (area per person, exit width per person) |
| Booths | Repeated numbers; exhibitors on free booths; reserved or allotted booths without one |

Click an issue to select what it is about and go there. The limits are in the plan's settings.

### Import and export

* **Import ▸ Underlay**: a picture of an existing plan, or a DXF drawing, goes under the plan. You can set its
  scale from two points whose real distance you know, or type it in, along with its position, angle and
  opacity. **Walls from the DXF underlay** turns its lines into walls.
* **Export ▸ PDF** gives an A3 page with the plan at a standard scale (1:20 to 1:5000), the key, a scale bar
  and the title block. Then come A4 pages with the booth list, the exhibitors and any open issues. **SVG**
  gives the plan alone. **Booth list (CSV)**.
* **3D model to the exhibit** saves the hall as a GLB in Media, for 3D model layers.
* **Put on a screen** adds a stand finder to the current scene.

### 3D walk

The hall in 3D, with walls (door openings cut), columns, booth floors in their status colours, shell walls on
closed sides with numbers and exhibitors above, exhibits at their heights, zones, and paths on the floor. Walk
at eye height with W A S D or the arrow keys (Shift hurries), and drag to look. You cannot walk through walls,
booths or exhibits. *Look down* orbits above the hall; the wheel zooms.

### Stand finder (kiosks)

A **Floor plan finder** layer shows a plan from the Planner on a touch screen. It has a title, a "you are
here" mark (the entrance, or a point you set in metres), and a list of exhibitors with their booths and
exhibits with their zone. Tapping one (or its booth on the plan) shows its card and the way there, with
distance and walking time. Choosing one is a *change* for rules: the booth number, or the exhibit's name. The
finder goes back to the start when nobody touches it.

## Diagrams

| Part | What it holds |
|---|---|
| Toolbar | Kind (flowchart, org chart, mind map, free), direction (top to bottom, left to right), theme (Night, Paper, Mint, Sunset), **Arrange**, Fit, Export (PDF, SVG, PNG) |
| Library (left) | Flowchart shapes (start/end, step, decision, input/output, document, data store, manual input, sub-process, wait, display); cards with a name and role, people; circles, ellipses, hexagons, triangles, clouds, notes, text; swimlanes and group boxes |
| Properties (right) | A shape's text, role, shape, size, colours, picture (cards); a connector's label, route (square corners, straight, curved), arrows, dashes, the sides it uses, colour; *Turn round* |

Click a library shape to add it. Drag from one of the blue dots on a shape's sides to another shape to join
them. Connectors follow when shapes move. Square ones go round shapes in their way.

**Ctrl + arrow keys** add a new shape on that side, already joined, and open its text. Enter edits the text of
the selected shape. Double-click edits too. Moving a lane or group box moves the shapes inside it.

**Arrange** lays out org charts and mind maps as trees, with each parent centred over its children. It lays
out flowcharts in layers, with steps ordered to keep connectors short; loops back are left out of the
layering. Shapes snap to a 10 px grid (Alt: no snapping). The dot grid shows it.

## Schedules

A table on the left and the chart on the right:

* **Task**, **Start** (the planned day), **Days** (working days; 0 is a milestone), **Done** (%), **Waits
  for** (task numbers), **Who**.
* Groups span their tasks and show their done share. Waiting for a group means waiting for all of its tasks.

A task starts on its planned day, or when what it waits for is done, whichever is later. With *Weekdays
only*, Saturdays, Sundays and the **Holidays** listed are skipped. The **critical path** (tasks with no slack)
is in red. Dependencies are arrows. Weekends are shaded, and a red line marks today.

Drag a bar to move it, or its end to make it longer or shorter. **Indent** and **Outdent** move tasks into and
out of groups. **Link** makes each selected task wait for the one before. Export: PDF, PNG, CSV (with start,
end, slack and the critical tasks).

## File format

`planner` in `exhibit.json` holds the documents, each with a `kind`:

* **plan** `{ id, kind: "plan", name, unit, hall: { w, d }, grid, snap, underlay?, items, exhibitors,
  checks, pricing?, sheet? }`. It is in millimetres, y down. Items have a `type`: wall `{ pts, closed?,
  thick, height? }`, door `{ at, width, rot, swing?, exit?, name? }`, column, zone `{ pts, name, color,
  kind? }`, booth `{ at, w, d, rot, number, status, exhibitor?, price?, note? }`, exhibit `{ at, w, d, rot,
  name, round?, height?, clearance, front?, visitors, minutes?, services, notes?, catalogue?, link?, color?
  }`, service `{ at, kind }`, path `{ pts, name, color, route?, oneWay? }`, text, dim, symbol.
* **diagram** `{ id, kind: "diagram", name, type, direction, theme, nodes, edges }`: nodes `{ id, shape, x,
  y, w, h, text, sub?, fill?, stroke?, color?, picture?, parent? }`, edges `{ id, from, to, fromSide?,
  toSide?, style, label?, arrow, dashed?, color? }`.
* **schedule** `{ id, kind: "schedule", name, workdays, holidays, tasks }`: tasks `{ id, name, start, days,
  done, after, who?, group?, parent?, color?, notes? }`.

The full types are in `src/shared/planner.ts`.
