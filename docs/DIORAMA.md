# Diorama

The **Diorama** workspace designs dioramas two ways:

* a **modular kit**: floor tiles, walls and props on a grid, made to be 3D printed on any printer
  and pressed together without glue; and
* a **scene diorama**: a display case with a sculpted and painted ground, a backdrop, water, props
  and lights, for planning a museum diorama (and printing its relief).

Either can be **saved into the exhibit as a 3D model** (a GLB that 3D model layers show; visitors
turn and zoom it), **added to a scene** (as a 3D model layer), or used as a **surface to project
onto** (Installation ▸ 3D: projection mapping onto the physical diorama). **Picture…** saves a
PNG of it.

Every part is generated from a few measurements, so nothing depends on model files: changing the
scale, module or wall height remakes every part to fit.

## Modular kits

A kit is made in four steps, shown as numbered tabs on the left.

### 1 Layout

* **Scale**: 1:12 (150 mm figure) to 1:144 (12 mm figure). Each scale suggests a grid module and
  a wall height (1:18: 50 mm module, 150 mm walls); both can be changed.
* **Grid**: width, length and levels (storeys), with − and + (pieces left outside a smaller grid
  are removed). The size in millimetres is shown below, with and without the frame.
* **Display frame**: border pieces round the ground floor, keyed to the tiles. Outer walls stand
  in its grooves as firmly as inner ones.
* **Colours**: the colour scheme of every part. Parts can come from any collection; they all take
  these colours (and each piece can have its own main colour).
* **Start from a layout**: Empty base, Open-front stage (back and side walls facing inwards, the
  classic display diorama), Room, Corridor, Two rooms, Courtyard, Two storeys (the stairs come up
  through a stairwell tile), House with a roof (two rows of roof slopes meeting at a ridge, or a
  flat roof with parapets). They use the collection's own floor, wall, window, door, arch and roof
  parts and a few props.

### 2 Parts

The tool strip over the view: **Select** (V), **Floor** (F), **Wall** (W), **Prop** (P),
**Erase** (E). The palette on the left shows the chosen collection's floors, walls or props.

* **Floor**: click or drag over the grid to lay tiles; on a tile that is already there, the chosen
  tile replaces it. Alt removes. Below the floors are **Roofs and stairwells**: roofs are tiles
  laid on the level above the walls they cover. Roof slopes, gable roofs, roads, crossings, track
  and platform edges face a way: **R** turns them before they are placed.
* Two slopes on neighbouring cells, turned to face each other, make a gable two cells wide; a
  gable roof has its ridge within one cell; a hipped roof rises to a point. Flat roofs, domes and
  the stairwell tile (an opening the stairs come up through, with a rail) do not need turning.
* **Wall**: click near a cell edge. A new wall's decorated face looks away from the floor it stands
  on (outwards); click it again to turn it round. Drag along edges for runs of wall. Alt removes.
  **Parapets** (low walls for flat roofs) and **railings** (for stairwells, terraces and platforms)
  are below the walls.
* **Make a part from a model…**: one of the exhibit's 3D models (GLB, OBJ, STL…) becomes a part of
  the kit: a *floor tile decoration* (the model, as large as fits inside the walls, on a plain tile
  that joins like any other), a *wall decoration* (on the front of a plain wall panel) or a *prop*.
  *Turn* stands up models made lying down. The parts are listed under **Your parts** and print with
  the rest (the model's triangles are merged with the tile or panel; slicers join them).
* **Prop**: click a cell (R turns the next prop by 90°). Exhibit 3D models are in the palette too
  (taken as real size in metres, shrunk to the scale).
* **Erase**: click or drag over pieces.
* **Levels**: with more than one level, ▲ ▼ (Page Up / Page Down) choose the level to edit; levels
  above it are hidden unless *Show all levels* is on (Preview).
* **Select**: click a piece (Shift adds); R turns it, Delete removes it; the panel on the right
  turns, deletes and recolours it.

Right drag orbits, middle drag (or Shift + right drag) pans, the wheel zooms; with Select the left
button orbits too. Iso, Front, Side and Top are above the view; Home frames everything. Ctrl+Z
undoes a whole stroke.

### Collections

| Collection | Floors | Walls |
|---|---|---|
| Old town | cobblestones, flagstones, floorboards | brick; with window, door, archway; plaster; shop front; timber with window |
| Heritage | stone slabs, terracotta tiles, courtyard chequer | lime plaster; pointed-arch window; painted door; pointed archway; jaali screen; thin brick |
| Industrial | concrete, tread plate, grating | factory brick; factory window; roller shutter; corrugated sheet; steel window; concrete |
| Sci-fi | deck plates, hex deck, grating | panels; viewport; bulkhead door; console; vent; conduit |
| Castle | worn flagstones, rough cobbles, old boards | stone; arrow slit; gothic window; gothic archway; portcullis; battlement |
| Bunker | concrete, duckboards, steel grating | cast concrete; embrasure; steel door; air vent; sandbags |
| Outdoors | grass, dirt path, sand, water | hedge; picket fence; rail fence; dry-stone wall |
| Dungeon | rough stone, dungeon flags, drain grate | rubble; cell door (barred); torch niche; round archway; air slit; iron-bound door |
| City | pavement, road (centre and edge lines), zebra crossing, plaza tiles | rendered; flat window; balcony; glass front; shop with awning; garage door |
| Railway | platform edge (safety line, coping), track (sleepers and rails, standard gauge), ballast, station boards | station brick; station window; ticket window; station door; archway; picket fence |

Old town also has a brick wall with a **balcony**; Heritage a **jharokha** (a projecting window bay
on brackets with a canopy and a small dome) and a carved balcony.

**Roofs**: slopes, gables and hipped roofs in clay tiles, slates, corrugated sheet or thatch (laid in
courses that lap); flat roof (gravel, a hatch and a vent); dome on a drum. Each collection lists the
ones that suit it, with a stairwell tile, a parapet and a railing.

Props (all collections): crate, barrel, oil drum, sacks, bench, table, stool, lamp post, hand
cart, market stall, planter, water pot, rope cot, workbench, gear wheel, lathe, control desk, tank,
light pylon, torch stand, chest, sandbag pile, tree, conifer, palm, bush, rock, log, scale figure,
sign post, stairs (rising one level within a cell, to just under a stairwell tile), brazier, stone
column, well, traffic light, bus shelter, litter bin, fire hydrant, bollard, signal, luggage
trolley, platform clock, buffer stop, chhatri (a domed pavilion) and carved pillar. Detail sizes
follow the scale (bricks, cobbles and planks are their real size shrunk), never finer than a 0.4 mm
nozzle can print.

### How a kit goes together

* **Floor tiles** have a pocket under the middle of each edge: a **key** (a bow tie) pressed into
  two pockets joins two tiles. A groove runs between neighbouring tiles. *Tiles join with* (Print)
  chooses the joint for the whole kit: **bow-tie keys**; **dog-bone clips** (round ends on a neck:
  more forgiving to print and press in); or **magnets** — round pockets under each tile edge (and in
  each frame piece) for 5–10 mm magnets glued in with the same pole down, the tiles standing on a
  steel sheet. The slab grows when the magnets need it; the parts list says how many to buy.
* **Walls** stand on the grooves with a tongue along their foot, half on each tile; their
  decorated face has the relief, the back is flat.
* A **corner post** with a cross-shaped peg stands wherever walls meet; it is as tall as the
  tallest wall there.
* **Upper floors** rest on the walls and posts below.
* The **display frame** continues the grooves and pockets round the outside.

Keys, posts and frame pieces follow from the layout: they appear in the parts list and the guide
without being placed by hand. *Show the keys under the floor* (Preview) draws them.

### 3 Preview

Lighting (Studio, Warm sun, Daylight, Evening), the scale figure, all levels, the keys and the
grid.

### 4 Print

* **Printer bed** (180 × 180 to 300 × 300, or any size) and **fit clearance** (the gap in slots
  and key pockets: larger if keys are tight, smaller if loose).
* Warnings: walls with no floor on either side, upper floors on no wall, props where there is no
  floor, pieces outside the grid, pieces larger than the bed.
* The **parts list**: a picture, name, size as printed and count of each different part, the
  number of pieces and roughly how much filament.
* The **plates**: every piece laid out on printer beds (shown as small drawings).
* **Print pack (ZIP)…**: `parts/` an STL per different part (the count in its name), already lying
  the way it prints (floors flat, walls on their plain back with the decorated face up, posts on
  their side); `plates/` a 3MF per printer bed with every piece placed; `guide.html`; `parts.csv`;
  `README.txt`.
* **Assembly guide…**: a printable page with an overview picture, the facts, the parts list and the
  assembly steps, each with a picture (earlier steps pale, the new pieces in colour).
* **Assembled STL…**: the whole diorama as one STL (to look at, or to print a small diorama in one
  go).

Print a key (or clip) and a floor tile first to check the fit (with magnets: a tile and a magnet). 0.2 mm layers with a 0.4 mm nozzle suit
every scale; parts marked *supports* have overhangs.

## Scene dioramas

* **Case**: name, scale (1:10 to 1:200), inside size in millimetres, ground detail (points every
  20, 10 or 5 mm), backdrop (curved cyclorama, flat back wall or none) with a colour or a painted
  picture that runs along it, and the glass outline.
* **Ground**: **Sculpt** (S) raises (Shift lowers), lowers, smooths, flattens or roughens with a
  round brush; **Paint** (B) colours it (grass, dry grass, forest floor, earth, sand, rock, road,
  water bed, snow or any colour). [ and ] change the brush size. **Water** adds a surface at a
  height: lower the ground below it for rivers and lakes. **Relief from a picture** shapes the
  ground from a picture's brightness (elevation maps, contour drawings): dark is the lowest height
  given, light the highest. **Flatten all** starts again.
* **Props**: **Place** (P) puts the chosen prop where you click (*Vary turn and size* for natural
  things); **Scatter** (C) drags props over an area with a spacing (forests, rocks, crowds of
  figures); **Select** (V) picks props to move with the gizmo (1 move, 2 turn, 3 size) or their
  fields. Props stand on the ground and follow it when it is sculpted. Exhibit 3D models are taken
  as real size in metres. *Edit in Model* opens a model prop in the Model workspace.
* **Lights**: spotlights, wide lights and lamps with colour, brightness, position and aim; select
  one (in the list or its handle in the view) to move it.
* **Views**: keep viewpoints (where visitors stand) and go back to them.
* **Print**: the ground as a printed relief, cut into tiles that fit the bed (named A1, A2 … from
  the back left), and the props at the scene's scale, in a ZIP; and a printable sheet.

## Projecting onto a diorama

**Project onto it** saves a white copy of the diorama whose texture coordinates look straight down,
and adds it to the installation as a 3D surface (0.8 m high, 1.2 m in front of the viewer, showing
the first screen). Place the real projectors in Installation ▸ 3D and calibrate as for any surface;
content made as a top-down map of the diorama (water flowing, day turning to night, labels,
animated routes) lands on the matching parts of the model.

## Files

Dioramas are kept in the exhibit file (`dioramas`): kits as the pieces placed on the grid (part,
cell, level, turn, colour), their joints and parts made from models (`custom`), scenes as the case,
the ground's heights and colours, water, props, lights and viewpoints. Saved models, projection
surfaces and pictures are ordinary exhibit media.

**Kit file…** (top bar) saves a diorama as a `.oexkit` file: a ZIP with `diorama.json` (format
`openexhibit-diorama`, version 1) and the models its own parts and placed models use (`models/`).
**Open a kit file…** (on the list of dioramas) adds it to another exhibit, its models added to the
media.
