# Live video in and out

OpenExhibit sends its pictures to other video programs and receives theirs, on the same computer
or over the network. Everything here is in **Mixer › Sources › Live streams**; the **Streams…**
button there opens the settings.

## Sending

*Streams… › + Stream an output* adds a stream. For each one, choose:

* **Name others see**: the name other programs list (OMT and NDI show it as `COMPUTER (name)`).
* **Picture**: a composition, a screen or an output (with its warping and blending).
* **Size and rate**: 1920 × 1080 at 30 frames a second by default.
* **Protocols**: tick each one to send with (below). A ⚠ shows what is missing on this computer.
* **Flip**: sends the picture upside down, for programs that show it flipped (some older OpenGL
  Syphon programs).
* **On**: starts and stops it. The pill shows `sending · width×height` while it runs.

The pictures are made by a page of the program: the Runner's main window, else the Studio, else
`/streams.html` opened in a browser on the exhibit computer. The app starts this by itself; the
dialog warns when no such page is running.

| Protocol | Where | Notes |
|---|---|---|
| **OMT** (Open Media Transport) | the network | Open and free. Received by vMix, OBS (with an OMT plug-in) and other OMT programs. TCP ports 6400–6600, found by Bonjour/mDNS (UDP 5353). |
| **NDI** | the network | Needs the free NDI Runtime (NDI Tools, ndi.video) installed on the computer; OpenExhibit loads it when it is there. |
| **Spout** | this computer (Windows app) | Resolume, TouchDesigner, OBS (Spout plug-in), MadMapper … list it as `OpenExhibit name`. |
| **Syphon** | this computer (macOS app) | Resolume, MadMapper, VDMX, TouchDesigner, OBS … list it under OpenExhibit Studio. |
| **Virtual camera** | this computer (Linux) | Shows as a webcam in any program (browsers, Zoom, OBS). Needs v4l2loopback: `sudo apt install v4l2loopback-dkms`, then `sudo modprobe v4l2loopback exclusive_caps=1 card_label=OpenExhibit`. |
| **WebRTC players (WHEP)** | the network | Any stream can be watched at `http://COMPUTER:PORT/whep/name` by a WHEP player, with the stream key as bearer token. |

## Receiving

The **Live streams** list shows what can be received now: OMT and NDI sources on the network,
Spout senders or Syphon servers on this computer, WebRTC publishers, and this exhibit's own output
streams. ⟳ refreshes it. Drag a source onto a clip, or pick it in a **Live stream** layer (Screens)
or a **Stream in** operator (Nodes). A source that stops comes back by itself when it starts again.

**From OBS or other WebRTC publishers (WHIP):** in OBS, *Settings › Stream › Service: WHIP*, then the
server address and bearer token shown in the dialog (`http://COMPUTER:PORT/whip/name`). The
picture appears as `WebRTC: name`.

## The stream key

WHIP and WHEP need the stream key of the computer (shown in the dialog) as a bearer token; without
it they are refused. *New key* makes a new one; programs using the old one stop. The key is kept
in this computer's connection settings, not in the exhibit.

## When it does not work

* **Nothing is sent**: is a Runner, the Studio or `/streams.html` open on that computer, and is the
  stream *On*?
* **OMT or NDI not found on another computer**: allow the program through the firewall (OMT TCP
  6400–6600, mDNS UDP 5353; NDI uses its own ports) and check both are on the same network. OMT
  receivers can also connect by address: `omt://COMPUTER:6400`.
* **Upside down in another program**: tick *Flip* on that stream.
* **NDI ⚠**: install the NDI Runtime (NDI Tools) and restart OpenExhibit.
