# Museum hub and museum apps

The **Hub** workspace runs a whole gallery or museum from one computer: it shows whether every
exhibit computer and projector is working, switches them on and off by the clock, records issues
(with photos) and maintenance, counts visitors and keeps visitor forms, runs the museum's lights,
adds it all up (**Analytics**), and gives staff a page on their phones and tablets (**Staff**). It
needs no exhibit open; its settings (`hub.json`, with issue files under `hub/files`) stay on the
computer that runs it.

## Components

**＋ Component** adds what the hub looks after:

| Kind | Status from | Controls |
|---|---|---|
| Exhibit computer (OpenExhibit Runner) | the Runner, every 10 s (and its problems) | restart exhibit, open / close displays, restart computer, shut down |
| Projector (PJLink, network) | PJLink (with its password if set) | switch on, switch off, blank, show |
| Projector (serial cable) | its serial port is there (or, cabled to an exhibit computer, that computer answers) | switch on, switch off, blank, show |
| Other computer | whether it answers on the network | — |
| Other device | whether it answers on the network | — |

**Serial projectors** are cabled (RS-232, usually through a USB adapter) to this computer or to an
exhibit computer (**Cabled to**), on a port such as `COM3` or `/dev/ttyUSB0`, at the speed its
manual gives (9600 baud for most). **Commands** has the usual command sets (Epson ESC/VP21, BenQ,
Optoma, NEC, Panasonic); for any other projector choose *Your own commands* and write them from its
manual, with `\r` (return), `\n`, `\t` and `\xHH` (a byte in hex) for the characters you cannot
type. An exhibit computer passes the commands on when it is paired with the hub computer. Serial
projectors do not report their state back, so their card shows only whether the port (or the
computer) is there.

Any component with a MAC address can also be woken over the network (**Wake**). Exhibit
computers answer when they are paired with the hub computer (the same installation key).
Projectors need PJLink switched on in their network settings. Give components a group (gallery,
floor) to see them together; **⏻ All on**, **All off** and each group's *on* / *off* act on many
at once (switching off turns projectors off; exhibit computers stay on until shut down one by
one or by the schedule).

## Overview

Cards by group show each component's state — *Working*, *Needs attention*, *Not working*,
*Off for maintenance* — and open issues. Select one for its details, notes, maintenance log and
controls.

## Schedule

Lines like *weekdays 09:30 — switch on everything*, *18:00 — switch off*: **＋ Opening** and
**＋ Closing** add the usual pair. Each runs at its time on the chosen days (on this computer,
which must be on, and at most ten minutes late after a restart). Nothing runs on **closed days**
(holidays).

## Issues

**＋ Issue** records what is wrong, which components it affects and how urgent it is; issues move
from *Open* to *Being fixed* to *Done* (the hub keeps when, for Analytics). Each issue keeps
**photos and files** (up to 25 MB each; pictures and videos show in the hub, others are saved with
⤓) and a thread of **notes** with who wrote them. Staff report issues from their phones, with a
photo taken there and then.

## Visitors

**Counters** (for example *Main entrance*, *School groups*, *Planetarium show*) that staff tap as
visitors arrive — here or on the staff page. Totals by day download as a spreadsheet (**Download
CSV**).

**Forms** are what staff fill in about visitors: an exit survey, a group's size and age band at the
door, how long visitors stay at an exhibit. **＋ Form** adds one; each question is a *count* (＋ and
−), *one choice*, *several choices*, a *number*, a *scale* (1 to 5, or your own range), *yes or no*,
*text* or a *stopwatch* (time spent), and can be required. Answers keep when and by whom; the latest
show under the form, all of them download as a spreadsheet, and Analytics sums them up. Deleting a
form deletes its answers.

## Lighting

The museum's own DMX lights — gallery dimmers, LED washes, strips — run from the hub over **Art-Net**
or **sACN** (to a DMX node's address, or broadcast / multicast when empty):

- **Lights**: each with a name, its channels in order (*Dimmer*, *RGB*, *Dimmer + RGB*, *RGBW*, …,
  or your own as letters: d dimmer, i intensity, r g b w a u, c m y, f always full, x unused), its
  universe (Art-Net counts from 0, sACN from 1) and its first channel.
- **Set live…** shows sliders (and a colour for RGB lights) for every light: the lights follow them
  until **Stop setting live**. **● Record as a new look** keeps those levels as a look, or **Update
  a look…** replaces one's levels.
- **Looks** set every light at once (*Open*, *Cleaning*, *Evening event*), fading in over their time;
  ✎ renames one and sets its button colour and fade.
- **Faders** act on the lights you pick: a *master* dims them within the look; a *level* fader takes
  them out of the looks and sets them itself (work lights, a cleaning light).
- **All off** fades everything to dark.

The hub sends the lights again when it starts. Staff run looks and faders from the staff page; a
tablet on a wall signed in as a **lighting panel** shows only those.

## Analytics

Figures for the last 7, 30 or 90 days or a year: visitors (a day, by hour, by weekday, by counter),
each exhibit computer's use (*visits*: a visitor waking it; *presses*: buttons and hotspots), the
share of the time each component was online, issues opened and fixed and how long fixing took, and
each visitor form's answers (choices counted, averages, comments). **Tables** shows the numbers of
every chart; **Download summary (CSV)** saves them as one spreadsheet.

## Staff

**＋ Account** gives a person a name, a PIN (4 or more characters) and a role:

| Role | Can |
|---|---|
| Viewer | see what is on and off, report issues (with photos), count visitors, fill in forms |
| Operator | also switch things on and off and run the lights |
| Technician | also change issues and keep the maintenance notes |
| Lighting panel | only the lights (a tablet on a wall); stays signed in for a year |

**Sees** limits an account to some groups (galleries, floors). Staff open the address shown (or its
QR code) on a phone or tablet on the museum network — `/staff` on this computer — and sign in with
their name and PIN; a sign-in lasts 12 hours. Five wrong PINs for a name, or thirty in all, stop
sign-ins for five minutes. A changed PIN or role, or a deleted account, signs that person out
everywhere. What staff do is noted in Studio's log.

## Museum apps

Ready-made exhibit layers for common museum kiosks (Screens → Add layer → Museum apps): **Media
playlist**, **Media browser**, **Timelapse viewer**, **Timeline explorer**, **Before / after**,
**Word cloud** and **Voting kiosk** (both fed by variables, so phones and rules can add words and
votes), **Information station** and **Data feed** (outside data; see DATA.md).
