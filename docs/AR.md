# Augmented reality

The **AR** workspace (Create group) brings panels, paintings, posters and labels to life on
visitors' phones: point the camera at a picture and a video plays on it, a 3D model stands on it,
text and buttons appear beside it, a sound starts. The pictures are recognised and followed by
OpenExhibit's own image tracker in the phone's browser (no app, no account, nothing sent
anywhere). The same experience plays on an exhibit screen with a camera as an **AR** layer (a
"magic window" next to an object).

## Pictures

An AR experience has one or more **Pictures** (the targets): the artwork or panel exactly as
printed, with its *Printed width (cm)*. Each gets stars for how easy it is to recognise (pictures
with detail and contrast work best; plain areas, repeats and gradients do not), and the dots show
where the tracker finds its features. **Recognising** sets *Pictures followed at once*, *Calming
jitter* and the camera's field of view.

## What appears

**Add a file…** or the item buttons put things on a picture:

| Item | Settings |
|---|---|
| Picture | a PNG, JPEG or WebP; opacity |
| Video | *See-through*: none, a key colour (green or blue screen, tolerance, softness), or packed (picture left, transparency right); loops, volume |
| 3D model | glTF and others, with its animation (empty: the first) |
| Text | text, colours, background |
| Button | text and colours; *Does*: opens a link, or pauses / plays the videos and sounds |
| Sound | plays when the picture is found (after the visitor's first tap, as phones require) |

Each item is placed in the 3D view over its picture: drag it across the picture, Shift-drag it
out of it, turn it, *Stand up / lay flat* (*Stands up (°)*), *Cover the picture* or *Centre* it.
*Comes in* makes it appear at once, fade in, grow or rise out of the picture. Videos and sounds
play when their picture is found and pause when it is lost.

**Test with this computer's camera** shows the experience live, with how well each picture is
found.

## For visitors

**Visitors' page** has the title and introduction visitors see before they start. **Share…**
gives the experience's addresses (this computer, the exhibit's network) with a QR code to print on
the panel. Phones allow the camera only on secure (`https://`) pages, so for visitors **Export web
site…** writes a `.zip` (page, experience and its media) to put on the museum's website or any
https server; give its address under **Share…** so the QR code points there. The address on the
exhibit's network is for testing.

Example **27 AR panels** has two painted panels: one grows a turning wind turbine with its sound,
the other plays a cloud video, and a kiosk shows the magic window.
