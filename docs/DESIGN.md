# Design

The **Design** workspace makes the printed and on-screen graphics of an exhibition: panels, object
labels, posters, floor maps, signs and leaflets. It is a full vector illustration and page layout
program inside Studio: drawing tools, curves with nodes, shaping, effects, text in frames and on
paths, tables, styles, colour in CMYK and spot inks, print-ready PDF with bleed and marks, and print
merge from a spreadsheet.

Designs are saved **inside the exhibit** (`designs` in `exhibit.json`), next to its scenes. A page of
a design can be **put on a screen** as a *design layer*. It stays sharp at any size, and its texts can
show the exhibit's variables live. The same file serves the print shop and the kiosk.

Example: **31 Gallery graphics** (a panel, labels filled from a spreadsheet, a floor map and a
welcome sign with a live visitor count).

## The window

| Part | What it holds |
|---|---|
| Menu bar | File, Edit, View, Layout, Object, Effects, Bitmaps, Text, Table, Tools, Window, Help |
| Standard bar | The design (switch, new), import/export/print, undo/redo, zoom, snapping, view mode, *Put on a screen* |
| Property bar | What the selection allows: position, size, rotation, mirror, shape settings, outline width, node buttons, the tool's own options. With nothing selected: the page size, orientation and units, and the style of new objects |
| Toolbox (left) | The tools; a small corner triangle marks a flyout (hold the button to open it) |
| Rulers | Drag from a ruler to make a guideline; drop it back on the ruler to delete it |
| Page | The page with its bleed (red dashes), margins and guides, on a grey desk where objects can wait |
| Dockers (right) | Properties, Objects, Transform, Align, Shaping, Effects, Styles, Palettes, as vertical tabs |
| Palette strip | Click a colour to fill, right-click to outline; × removes. While text is being edited it colours the selected letters |
| Page tabs | The pages, with buttons to go to the first, previous, next and last page and to add one |
| Status bar | The cursor position, what is selected, its fill and outline |

## Tools

| Group | Tools (key) |
|---|---|
| Pick | Pick (Space) |
| Shape | Shape: nodes and handles (F10) |
| Crop | Crop, Knife, Eraser (X) |
| Zoom | Zoom (Z), Pan (H) |
| Curves | Freehand (F5), 2-point line, Bézier, Pen, B-spline, Polyline, 3-point curve |
| Artistic media | Brush, calligraphic and pressure strokes (I) |
| Rectangles | Rectangle (F6), 3-point rectangle |
| Ellipses | Ellipse (F7), 3-point ellipse; pie and arc in the property bar |
| Objects | Polygon (Y), Star, Complex star, Graph paper (D), Spiral (A) |
| Basic shapes | Arrows, flowchart shapes, banners, callouts and symbols |
| Text | Text (F8): click for artistic text, drag for a paragraph frame, click on a curve to put text on it |
| Table | Table: drag out its size |
| Dimensions | Parallel, horizontal, vertical and angular dimensions; 2-segment callout |
| Connectors | Straight, right-angle and curved connectors that stay joined when the objects move |
| Effects | Drop shadow, Contour, Blend, Distort, Envelope, Extrude |
| Transparency | Uniform and fountain transparency, with merge (blend) modes |
| Eyedroppers | Colour eyedropper, Attributes eyedropper (copies fill, outline and effects) |
| Fill | Interactive fill (G), Mesh fill (M) |
| Smart fill | Fills the closed area under the click, made by any overlapping objects |

### Pick

* Click selects; Shift-click adds; drag a marquee (with Alt, objects it touches count too).
* Drag to move (Ctrl keeps it straight). Right-click while dragging, or press `+`, to leave a copy.
* Corner handles scale (Shift from the centre, Alt freely). Side handles stretch.
* **Click the selection again** for rotate and skew handles. Drag the centre to rotate around
  another point; Ctrl snaps the angle to 15°.
* Double-click a text to edit it, or a shape to edit its nodes.

### Shape: nodes

* Drag nodes and their handles; drag along a curve to bend it.
* Double-click a curve to add a node, double-click a node to delete it. A marquee selects nodes.
* Node buttons on the property bar: add, delete, join, break, to line, to curve, cusp, smooth,
  symmetrical, reverse direction, close, open, reduce, select all nodes, extract a sub-path.
* On a rectangle the handles round the corners (Ctrl: one corner); on an ellipse they make a pie
  or an arc; on a polygon or a star they set its points and sharpness.

## Objects and arranging

* **Order**: to front, to back, forward one, back one (Shift / Ctrl + PgUp and PgDn).
* **Group** (Ctrl+G), ungroup (Ctrl+U), ungroup all. **Combine** (Ctrl+L) makes one curve of
  several; **Break apart** (Ctrl+K) splits it again.
* **Shaping** (Object ▸ Shaping or its docker): weld, trim, intersect, simplify, front minus back,
  back minus front, boundary. The docker can keep the originals.
* **Convert to curves** (Ctrl+Q). **Convert outline to object** (Ctrl+Shift+Q).
* **PowerClip**: place objects inside a container. Double-click it (or Object ▸ PowerClip ▸ Edit the
  contents) to pick, move and change the contents in place, seeing them whole; *Finish* (or Esc)
  closes it. *Extract the contents* takes them out again.
* **Transform docker** (Alt+F7 to Alt+F10): position, rotate, scale and mirror, size and skew,
  with the anchor point and copies.
* **Align and distribute**: to each other, the last selected, the page or a point. Single keys
  with the Pick tool: L, R, T, B, E (centres across), C (centres down), P (centre on the page).
* **Step and repeat** (Ctrl+Shift+D): copies at an offset.
* **Lock**, unlock all; **Objects docker**: layers (visible, printable, locked), the master page
  and every page's objects as a tree. Drag an object onto another to put it in front of or
  behind it (into a group too), or onto a layer's name; drag pages to change their order.

## Fill, outline and colour

* **Fills**: none, uniform, fountain (linear, radial, conical, square; stops dragged on a bar or on
  the object with the Interactive fill tool), pattern (two-colour presets and pictures), texture
  (noise, wood, marble, clouds) and mesh (a grid of coloured points).
* **Outlines** (F12): width in points or page units, colour, dashes, caps, joins, arrowheads,
  a calligraphic nib, behind the fill, scaled with the object or not.
* **Colour**: CMYK, RGB, spot inks and palettes. Spot colours stay separate inks in the PDF.
  *Colour styles* (Window ▸ Colour styles) change every use of a colour at once.
* **Transparency**: uniform or fountain, with merge modes (multiply, screen, overlay, …).
* **Drop shadow**, **lenses** (magnify, brighten, invert, tint, grey, wireframe) and **picture
  adjustments** (brightness, contrast, saturation) on placed pictures.

## Effects

* **Blend** between two objects: steps, acceleration, rotation, and colours straight across or
  round the colour wheel.
* **Contour** inside, outside or to the centre, with steps and offset.
* **Distort**: push and pull, zipper, twister.
* **Envelope**: click an object with the Envelope tool, then drag the middle of a side to bend it
  (straight lines, one arc or two arcs). **Perspective** (Effects ▸ Add perspective): drag its four
  corners with the Shape tool; straight lines stay straight.
* **Extrude**: a 3D side to a flat shape, with depth, direction and shading.
* *Separate* turns an effect into ordinary objects; *Clear effect* removes it.

## Text

* **Artistic text** for headings, **paragraph text** in frames with columns, linked frames
  (text flows from one to the next), wrap round objects (contour or box), and *Fit text to frame*.
* **Text on a path**: the Text tool clicked on a curve, or Text ▸ Fit text to path. Offset, side
  and distance in the property bar; *Straighten text* takes it off.
* Character settings: font, size, weight, italic, underline, strike, all or small capitals,
  baseline shift, letter spacing, colour, outline, OpenType features (ligatures, old-style
  figures, …). Paragraph settings: alignment (justified too), indents, spacing before and after,
  leading, bullets, drop caps, hyphenation, the baseline grid.
* **Styles**: paragraph, character and object styles in the Styles docker; *Copy properties from*
  copies the look of another object.
* Text is laid out with HarfBuzz, so Indian scripts (Devanagari, Bengali, Tamil, Telugu, Kannada)
  shape correctly. Noto Sans and JetBrains Mono come with the app; the exhibit's own font files
  (Media) can be used as well. *Insert character* (Ctrl+F11) shows every glyph of a font, and the
  *Indian-language typing helper* turns Roman letters into a script as you type.
* **Find and replace**, **change case**, **edit text** in a dialog (Ctrl+Shift+T).
* **Page numbers**: Text ▸ Insert page number puts `{{page}}` (or `{{pages}}`, the number of pages) in
  a text. On the master page it numbers every page.

## Symbols

A **symbol** is a drawing used many times: a logo, the icons of a floor map, a marker. Its copies
(instances) on the pages are linked to it.

* **Object ▸ Symbols ▸ New symbol from the selection** turns the selection into a symbol; it stays
  on the page as the first copy.
* The **Symbols docker** lists the design's symbols with a preview and how often each is used.
  *Insert* adds a copy to the page, ✎ renames, ✕ deletes the symbol (its copies stay as groups).
  *Copy from* brings in the symbols of another design of the exhibit.
* To change a symbol, edit any copy (Ctrl+click reaches inside), then *Update the symbol*: every
  other copy follows. *Break the link* makes a copy an ordinary group.

## Tables, dimensions and barcodes

* **Tables**: rows and columns sized by dragging, cell text, fills and borders, cells spanning
  rows and columns, top/middle/bottom alignment, even rows and columns.
* **Dimension lines** measure in the design's units and update as objects change.
* **Barcodes**: QR (with its error correction level), Code 128 and EAN-13, from a value or a merge
  field.

## Pages, layers and masters

* Pages of any size (presets: exhibit panels, object labels, A and B sizes, posters, screens),
  portrait or landscape, with bleed. Each page has a name; pages can be added, duplicated, renamed,
  reordered (in the Objects docker) and deleted.
* The **master page** holds what every page shares (a logo, a band, page numbers).
* **Layers** carry objects across pages: hide one, stop it printing, or lock it.
* Grid, baseline grid, guidelines (Layout ▸ Guidelines setup), and snapping to the grid, guides,
  objects, nodes and the page.

## Pictures

* **Import** (Ctrl+I) places pictures (PNG, JPEG, WebP, GIF), **SVG** drawings (as editable
  objects) and **PDF** pages (each page as editable objects; pictures stay pictures). A design
  file (`.oexdesign`) is added as a new design.
* **Crop** a picture with the Crop tool (Enter applies), *Uncrop* restores it.
* **Convert to bitmap** turns any objects into a picture at a chosen resolution.
* **Trace bitmap** turns a picture into curves: line art, logo, clip art or detailed, with the
  number of colours, threshold, detail, smoothing and whether to leave out the background.

## Print merge

A design can take its texts from a spreadsheet: one copy for each row (object labels, name badges,
certificates, numbered tickets).

1. **File ▸ Print merge**: choose or add a CSV file (it is stored with the exhibit).
2. Insert fields into texts as `{{column}}`, or set an object's *field* (a picture or barcode).
3. Preview any row in the dialog.
4. Export or print with *Print merge: one copy for each row*.

On a screen, a design layer shows one row (its *Row* setting), so one label design can make every
label of a gallery.

## Export and print

* **Export** (Ctrl+E):
  * **PDF** for print: vector shapes, text as outlines, colours as CMYK and spot inks (or RGB),
    bleed, printer's marks (crop marks, registration targets, colour bars, page information),
    imposition (2, 4, 8 or 9 up, or a saddle-stitched booklet) on a chosen sheet.
  * **SVG** (vector, for the web or other programs), **PNG** (optionally transparent) and
    **JPEG** at a chosen resolution.
  * **Design file** to open in another exhibit.
  * Several pages make one PDF, or a ZIP of SVG or picture files.
* **Print** (Ctrl+P): pages, copies, pages per sheet, sheet size, shrink to fit, print merge.
  For a print shop, export a PDF with bleed and marks instead.
* **Full-screen preview** (F9).

## On screens

**File ▸ Put a page on a screen** adds a *design layer* to the current scene. In a scene, the
design layer has these settings:

| Setting | |
|---|---|
| Design, Page | Which design and page |
| Fit | Contain, cover or stretch in the layer's box |
| Row | The print-merge row to show (0 = none) |
| Background | A colour behind the page |
| Quality | Drawing resolution (1 to 2 × the screen's pixels) |

Texts with `{{name}}` show the exhibit's variable `name` and change as it changes (visitor counts,
data from outside, answers). The design is drawn once and drawn again only when something it
shows changes.

## Keyboard

| Keys | |
|---|---|
| Space | Pick tool, and back to the last tool |
| F5 F6 F7 F8 F10 | Freehand, Rectangle, Ellipse, Text, Shape |
| Y A D X G M I H Z | Polygon, Spiral, Graph paper, Eraser, Interactive fill, Mesh fill, Artistic media, Pan, Zoom |
| L R T B E C P | Align left, right, top, bottom, centres across, centres down, centre on the page |
| Arrows | Nudge (Shift ×10, Ctrl ×0.1) |
| Tab, Shift+Tab | Next or previous object |
| PgUp, PgDn | Previous or next page; with Shift to front/back, with Ctrl forward/back one |
| F2, Shift+F2, F3, F4, Shift+F4 | Zoom in, zoom to the selection, zoom out, zoom to all objects, zoom to the page |
| F9 | Full-screen preview |
| F11, Shift+F11, F12 | Fountain fill, uniform fill, outline |
| Ctrl+F8 | Artistic ↔ paragraph text |
| Ctrl+F11 | Insert character |
| Alt+F7 … Alt+F10 | Transform docker: position, rotate, scale, size |
| Alt+Enter | Object properties |
| Alt+Shift+R | Rulers on or off |
| Ctrl+G, Ctrl+U, Ctrl+L, Ctrl+K | Group, ungroup, combine, break apart |
| Ctrl+Q, Ctrl+Shift+Q | Convert to curves, outline to object |
| Ctrl+D, Ctrl+Shift+D | Duplicate, step and repeat |
| Ctrl+C, Ctrl+X, Ctrl+V, Ctrl+A | Copy, cut, paste, select all |
| Ctrl+I, Ctrl+E, Ctrl+P, Ctrl+J | Import, export, print, options |
| Ctrl+T, Ctrl+Shift+T | Text properties, edit text |
| Delete, Esc | Delete, cancel or deselect |

Help ▸ Keyboard shortcuts lists them in the app.

## Units and file format

Positions and sizes are stored in points (1/72 inch) with y down; they are shown in the design's
units (mm, cm, in, pt, px or picas). A design is JSON: pages, layers and objects, styles, swatches,
the master page and print settings. See [FORMAT.md](FORMAT.md).
