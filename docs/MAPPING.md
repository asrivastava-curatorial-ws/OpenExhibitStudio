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

## Check & export

Fine adjustment on top of the calibration, masks, test patterns (output grid, content grid,
white, black, checker, colour bars, names) and **Identify**. **Export calibration…** writes each
output's warp and blend map as a PFM image (red = content x, green = content y, blue = blend
weight) for other players, plus `calibration.json` to **Import calibration…** on another
computer.

Manual warping, masks, blending and colour for outputs placed by hand are described in the user
manual (section 6). A Mixer composition is mapped like any other content: put it on a screen
(*Show on a screen…*, see MIXER.md) and give that screen's outputs their calibration or slices.
