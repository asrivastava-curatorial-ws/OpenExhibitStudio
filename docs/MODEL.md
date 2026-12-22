# Model

The **Model** workspace changes 3D models for exhibits. Open a model from the exhibit's media or
from a file (glTF/GLB, OBJ, STL, PLY, FBX, 3MF, Collada), change it, and **Save into exhibit**: the
result is a new GLB among the exhibit's media (the original stays), and 3D model layers and
diorama pieces that showed the original can switch to it. Saving also saves the exhibit.

A saved model can be used anywhere the exhibit shows models: the **3D model** layer on kiosk and
projection scenes (visitors turn and zoom it), **mesh surfaces** for projection onto a real object
(Installation), the **File In** node operator, **dioramas**, and 3D printing (**Export STL** or
**3MF**). Every one of these reads all the formats above.

## The view

Left drag orbits, right or middle drag pans, the wheel zooms. **Front** (1), **Right** (3),
**Top** (7) look straight along an axis, **3D** (5) goes back to perspective, **Frame** (F, or
numpad .) fits the selection, Home fits everything. *Materials*, *Solid*, *Wireframe* and
*X-ray* change only how the view draws.

Click a part to select it (Shift adds or removes, Alt picks its whole group); the outliner on the
left shows the parts (double-click to rename, the eye hides and shows). The gizmo moves (G),
rotates (R) and scales (S); **Snap** steps by 10 cm, 15° and 10 %. With several parts selected,
they all follow the one with the gizmo.

## Object mode

* **Add**: cube, UV sphere, ico sphere, cylinder, cone, torus, plane, capsule.
* **Object**: name, location (m), rotation (°), scale, visible, casts shadows; Duplicate
  (Shift+D), Group (Ctrl+G), Ungroup, To the floor, Mirror X, Delete (X).
* **Mesh**: smooth or flat shading, flip normals, **Apply transform** (Ctrl+A: bakes location,
  rotation and scale into the mesh), **Origin to centre**, **Separate loose parts** (P), **Merge by
  distance** (welds points closer than a tolerance), **Simplify** (keeps a share of the points, for
  heavy scans), **Texture coordinates** projected as a box, a plane, a cylinder or a sphere.
* **Material**: colour, glow colour and strength, metal, roughness, opacity, both sides, flat
  shading, vertex colours, a picture (texture) and a normal map from the exhibit's pictures. A
  material shared by several parts changes for all of them (untick to change only this part).
* Two meshes selected: **Union**, **Subtract**, **Intersect** — the first picked is kept, the
  second is the tool. **Join into one mesh** (Ctrl+J) for two or more.
* **Unwrap**: **Smart unwrap** cuts the surface into charts of triangles facing alike and packs
  them into the texture square; **Unwrap (conformal)** cuts only where the surface bends sharply
  (and a closed shape, a tube or a ring in two, until every piece is a disc), lays each piece flat
  keeping its angles (least-squares conformal maps), scales the pieces to their true areas and
  packs them. Use conformal for pictures and painted textures on curved shapes.

## Modifiers

A modifier changes a mesh without changing the mesh itself: the shape is worked out again from
the original whenever a setting changes, top to bottom, and the original stays until you
**Apply** (one modifier and those above it) or **Apply all**. Tick a modifier off to see the shape
without it; ▲ ▼ change the order. Saving into the exhibit saves the shape as you see it.

| Modifier | What it does |
|---|---|
| Mirror | a mirrored copy across X, Y or Z, joined where they meet |
| Array | copies in a row, offset by a distance or by the mesh's size |
| Screw | copies turned round an axis and raised: spirals, stairs |
| Subdivision surface | each triangle split in four, smoothed (levels 1–4) |
| Bevel | edges sharper than an angle cut off: flat (1 segment) or rounded (more); the width is held back where it would fold the surface |
| Solidify | a thickness for thin surfaces (in, centred or out) |
| Smooth | points pulled towards their neighbours |
| Displace | the surface pushed in and out by a noise pattern |
| Decimate | fewer triangles, keeping the shape |
| Weld | points closer than a distance joined |

Edit mode, sculpting and binding work on the mesh itself, so they apply the modifiers first.

## Sculpt mode

**Sculpt** shapes the surface with brushes, like clay: drag on the mesh (a drag that starts off
the mesh turns the view). **Draw** raises the surface (Ctrl lowers it), **Inflate** swells it along
its own directions, **Smooth** evens it, **Flatten** presses it towards its average plane,
**Pinch** draws points together (into creases with Ctrl, out with **Crease**), **Grab** pulls the
surface with the pointer. Size is in screen pixels, strength from 0 to 1, and strokes are
mirrored across X, Y or Z (or not). **Add detail** splits every triangle in four for finer
sculpting. Each stroke is one undo step.

## Rigging and posing

**Rig ▸ Add a bone chain** puts a chain of bones (as many as you choose) along the mesh's longest
side; move and turn the bones with the gizmo before binding if the mesh bends elsewhere. **Bind
(automatic weights)** makes each point follow the bones nearest it (up to four, smoothly). Then
select a bone in the outliner and turn it (R) to pose the mesh; **Key the pose** at a time (s)
keeps it, and keys play as the animation “Pose animation” (**▶ Play**), saved with the model in
GLB: the 3D model layer plays it on kiosks and projections. **Rest pose** puts the bones back.


## Edit mode

**Tab** switches to edit mode on the selected mesh: pick **Points** (1) or **Faces** (3; triangles)
with clicks (Shift adds), A for all, Alt+A for none, and drag the gizmo to move them (points on
the same spot move together, so texture seams do not tear). **E** extrudes the picked triangles
(along their average normal by the distance in the panel; then move them further with the gizmo),
**M** merges picked points at their centre, **X** deletes. Ctrl+Z and Ctrl+Shift+Z undo and redo
the model's changes (40 steps); Studio's own undo stays with the exhibit.

More in the panel: **Inset** (a smaller copy inside each picked triangle, joined to its edges, and
pushed out), **Poke** (a point in the middle of each), **Fill holes** (every open loop closed),
**Subdivide all**, **Dissolve points** (the picked points removed and the triangles round them
merged, without new points), **Bridge loops** (two open loops of picked border points joined by a
band). **Proportional editing**: with a radius above 0, moving points pulls the points round
them too, less the further they are.

## Saving and exporting

**Save into exhibit** (Ctrl+S when the model has changes) writes GLB into the exhibit. **File ▸
Export** writes GLB, OBJ, STL (binary), 3MF (millimetres, Z up, a colour per part, for slicers),
PLY or USDZ to a file of your choice. **File ▸ Import into this model** adds another model's parts.
