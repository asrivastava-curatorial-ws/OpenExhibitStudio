# Virtual tours

The **Tours** workspace (Create group) makes 360° virtual tours: places shot as panoramas
(pictures or 360° videos) joined by hotspots, with information, sounds from a direction, floor
plans and a skin of buttons. A tour plays on a kiosk as a **Tour** layer (touch, pinch, keys, and
touring on its own when nobody is there), in the Mixer as a clip, and as a web page for phones
and VR headsets.

## Places

**Import panoramas…** adds places from 2:1 equirectangular pictures or 360° videos (or choose
them from Media); **Cube faces…** joins six square pictures (front, right, back, left, up, down)
into one. The list on the left shows each place with a thumbnail; drag to reorder.

The view in the middle is the editor: drag to look round, wheel to zoom. Its tools:

| Tool | Does |
|---|---|
| Look | looks round |
| Point | click to put a hotspot there |
| Area | click round an area (a door, a painting) to make it a hotspot |
| Sound | click where a sound comes from |

**Set start view** makes the current view the one visitors arrive with; **North here** says where
north is, so places can keep the visitor's heading and the floor plan's radar points the right
way. The **Place** tab has its title, *About this place*, limits (lowest and highest tilt, zoom,
*Partial panorama (limit pan)* for pictures that are not all round), a background sound and its
floor-plan spot.

## Hotspots and sounds

A hotspot *Go to another place* (arrive at its start view, keep the heading, or a view you set),
*Show information* (text with a picture or video), *Open a web link*, *Play a sound* or runs
*Exhibit actions* (any action of the exhibit's rules). Its icon (arrow, dot, information), size,
colour and label are set per hotspot; area hotspots light up on hover or always.

A **sound from a direction** gets louder as visitors turn towards it and moves between the left
and right speakers.

## The tour

The **Tour** tab sets *Going between places* (cut, cross-fade, zoom in then cross-fade, fade
through a colour, and how long it takes), the projection (normal, fisheye, or *Little planet*, also as an intro that
unrolls), *Turn by itself* (°/s) and *Keeps turning a little after a drag*, and *When nobody is
there*: back to the start after some seconds, and *Tours on its own* (each place for some
seconds, then the next).

The **Skin** tab places buttons (next and previous place, the start, information, full screen,
look by turning, little planet), the place title, text, thumbnails, a floor plan with a radar and
a compass, each anchored to a corner, an edge or the middle. **Floor plans** adds plan pictures
with a spot for each place.

**Preview** shows the tour as visitors get it, with the skin.

## On screens and on the web

**Add to scene** puts a Tour layer on the current scene. **Export web page…** writes a `.zip` with
a player page, the tour and its media: put the folder on any web server. On phones and tablets it
can follow the device's turning (*Look by turning*), and VR headsets enter it in VR with hotspots
they can select.

Example **23 Virtual museum** is a tour of three rooms with a floor plan, sounds from a direction
and a little-planet intro.
