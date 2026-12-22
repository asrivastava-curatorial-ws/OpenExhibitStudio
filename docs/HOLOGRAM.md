# Hologram content

The **Hologram** workspace (Create group) makes the pictures that "hologram" displays need: a
pyramid of glass over a screen, Pepper's ghost, spinning LED fans (one or a wall of them),
light-field displays and projection on gauze. Each hologram is one piece of content — a 3D model,
a video, a picture, a live camera or text — placed, lit and turned, then drawn the way the display
needs it. It plays in a scene as a **Hologram** layer and in the Mixer as a clip, or is exported
as a picture or a video for a display with its own player.

## Content

**Content** chooses what the hologram *Shows*:

| Shows | Settings |
|---|---|
| Model | a glTF (or other) model from Media; its animation (empty: the first) |
| Video, Picture | a file from Media; *With sound* for videos |
| Live camera | a camera of the computer (a presenter, an object on a turntable) |
| Text | the text, font, colour and background |

Pictures, videos and cameras need their background taken away: **Key colour** chooses *None*,
*Black (already on black)*, *Green screen*, *Blue screen* or *Person cut-out (automatic)* (the
same offline cut-out as the green-screen booth).

**Place and motion** sizes and places it (*Left/right*, *Up/down*), turns and tilts it, turns it
like a turntable (°/s) and sets how far from above it is viewed. **Light** has all-round, key and
rim light for models.

## Displays

**Display** chooses the kind of display and the screen's size (presets for the usual screens):

| Display | Settings |
|---|---|
| Pyramid | 3 or 4 faces, the middle gap; *Screen above the pyramid (tops point in)*; *Mirror each view (if text reads backwards)* |
| Pepper's ghost | turn; *Flip left–right*; *Flip upside down (a screen lying under the glass)* |
| LED fan | one round picture for the fan |
| Fan wall | columns and rows of fans and the gap between them: one picture per fan |
| Light-field display | view columns and rows, display aspect, view cone (a quilt of views) |
| Holographic gauze | the picture as it is, for projection on a gauze in front of a dark stage |

**Look** helps the effect: *Black stays black* (no glow from the screen), contrast, brightness,
glow, a tint, scan lines and sparkles. *Guides* shows the faces of a pyramid or the fan's circle.

## On a scene, or exported

**Add to scene** puts a Hologram layer filling the current scene, so the hologram screen is an
output of the exhibit like any other (with a rule or a timeline changing what it shows).
**Export…** writes a PNG picture, a video (WebM or MP4: size, frames per second, length, quality)
or, for fan walls, one video per fan in a `.zip`. Light-field quilts are named with their layout
(`…_qs8x6a0.75`) so their players read it.
