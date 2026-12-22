# Mapping: projection in steps

The **Mapping** workspace puts all projection work for an installation in one place, in the
order it is done on site. Each step can be visited at any time.

| Step | For |
|---|---|
| **Arrange** | Computers, outputs and which part of the picture each one shows; 3D surfaces and virtual projectors (the Installation views) |
| **Calibrate** | A camera measures where every projector's pixels land — or pick points on a 3D object |
| **Content** | Where the picture lies on the screen: flat, curved, dome or ring |
| **Blend & colour** | Soft overlaps, black level, matching brightness and colour |
| **Slices** | Map objects: pieces of the picture placed one by one (quad, bezier or grid warps, soft edges, masks) |
| **Masks** | Light only objects or visitors: outlines, or a live mask, from a camera |
| **DMX lights** | LED strips, matrices and lights that take their colours from the picture (Art-Net, sACN; see LIGHTING.md) |
| **Check & export** | Fine adjustment, masks, test patterns, export |

## Camera calibration

1. **Camera**: a USB webcam, a *network camera or phone app* (a picture address), or the
   *simulator* (no hardware, to learn the steps). Place it where visitors stand — for a dome or a
   ring, at the sweet spot, looking up, with a fisheye lens — so it sees every projector's whole
   picture. Fix zoom and focus and darken the room.
2. Choose the **outputs to measure**, and whether to *measure colours too* (for colour
   matching). Every chosen output shows stripes in turn (structured light); the camera works out
   where each of its pixels lands. *Wait before each picture* and *pictures per pattern* help
   slow cameras.
3. **Content area**: the screen's shape — *flat or curved screen* (drag the corners, click an
   edge to add points; *Fit to what the projectors light*), *dome (fisheye camera inside)* or
   *ring or cylinder around viewers* (inner circle on the screen's top edge, outer on its bottom;
   the panorama's angle).
4. **Blend & colour**: blend curve, projector gamma, *black level lift*, *match brightness
   between projectors*, *even out bright spots*, *match colours* (measured red, green and blue).
   The view's *Blend weights* shows each output's weights as grey.

Applying works out each output's warp (where every pixel's content comes from), its blend in
overlaps and its brightness matching, and keeps them on this computer for this site; follower
computers copy them. When a projector has been bumped, measure again: *Apply with the same
content area* keeps the area you drew.

## Pick points (3D objects)

For projection onto models, dioramas and objects: in Arrange add the object as a 3D surface and a
projector. Click a spot you can find on the real object (a corner, a tip, a mark) on the model,
then move the crosshair the projector shows onto that spot (drag, or arrow keys; Shift: 10
pixels) and *use the pair*. With six or more spots spread over the object, the projector is aimed
(its position, direction and lens are solved from the pairs).

## Masks from a camera

Light only what stands in front of the projector, and nothing behind it. Masks work together with
warp, blend and masks drawn by hand, for outputs that show a screen or light a 3D surface. Both
kinds need to know where the projector's pixels land in the camera picture: from the calibration
with that camera, or measured in this step for one output (its warp and blend stay as they are).
*Simulator* tries everything without hardware.

**Objects (once)** — for things that stay where they are: models, dioramas, plates, sculptures,
paintings.

1. *Take the empty scene*: with the objects away and the room dark.
2. Put the objects in place without moving the camera or the projector, and *Find the objects*.
   The projector shows stripes (they fall on the objects themselves, so the outlines fit them even
   far in front of the background), then white.
3. Adjust the level, grow or shrink the outlines, leave out small things, keep openings dark.
   *Use as masks* turns them into ordinary *keep inside* masks, which show at once and can be
   changed by hand. Save the exhibit to keep them.

When the background is clearly darker or lighter than the objects, find them by brightness
instead: no picture of the empty scene is needed.

**Live** — for visitors and things that move. A camera on the output's computer keeps watching:

| Look for | Camera |
|---|---|
| People | Ordinary webcam and some room light; the bundled person model suits one or two people within a few metres |
| Anything new | Infrared camera; compares with the empty scene and learns slow changes such as daylight |
| Bright things | Infrared camera with an infrared lamp on the visitors |
| Dark things | Infrared camera with visitors in front of a background lit in infrared |

*Light*: only them, or everything but them (no light on faces). An ordinary camera sees the
projected picture as well, and a moving picture looks new and bright to it: use infrared for
everything but people.

* Mount the camera as close to the projector's lens as possible. Then the mask fits at any
  distance; farther apart it fits at the distance measured, so measure with a board or screen where
  visitors will stand. *Move the mask* corrects small differences.
* The light follows about a tenth of a second behind (camera and projector delay); *Grow* and
  *Fade out* hide it for people who move slowly.
* *If the camera fails*, the output shows its whole picture, or nothing.
* The settings are kept with the site, not the exhibit. Runner Setup switches the live mask on and
  off. Pictures stay in memory; only the picture of the empty scene is kept, if you take one.
* After the projector or the camera moved, measure again and choose *Use the new measurement*.

Interaction is separate: add a *vision* device (movement, markers) or a touch or depth sensor to
make what is projected react. The mask only decides where light falls.

## Check & export

Fine adjustment on top of the calibration, masks, test patterns (output grid, content grid,
white, black, checker, colour bars, names) and **Identify**. **Export calibration…** writes each
output's warp and blend map as a PFM image (red = content x, green = content y, blue = blend
weight) for other players, plus `calibration.json` to **Import calibration…** on another
computer.

Manual warping, masks, blending and colour for outputs placed by hand are described in the user
manual (section 6). A Mixer composition is mapped like any other content: put it on a screen
(*Show on a screen…*, see MIXER.md) and give that screen's outputs their calibration or slices.
