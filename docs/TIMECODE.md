# Timecode

A show can follow SMPTE timecode (hours:minutes:seconds:frames) from a DAW, a lighting desk, a
show controller or a video playback deck, or run its own. Mixer clips can play locked to it, start
and stop with it, and rules can run at a timecode.

## Where it comes from

**Mixer › the timecode display** in the top bar (it shows `--:--:--:--` while there is none) opens
the settings:

* **Comes from**:
  * **Internal**: OpenExhibit's own clock, with **Play**, **Pause**, **Stop** (back to the start)
    and **Go to**. The ⏯ button next to the display plays and pauses it, and can be mapped to a MIDI
    button. Rules and mappings can also use the action *Timecode: play, pause, stop, locate*, and OSC
    the addresses `/oex/timecode/play`, `/pause`, `/toggle`, `/stop` and `/locate <seconds>`.
  * **MIDI timecode (MTC)**: from any MIDI input of the computer that runs the exhibit (quarter
    frames while it runs, full frames when it is located).
  * **LTC (sound input)**: an LTC audio signal on a sound input, chosen in the settings. The page
    that runs the exhibit (the Runner's main window, else the Studio) listens to it.
* **Frame rate**: 24, 25, 29.97 drop-frame or 30. MTC and LTC bring their own; this one counts the
  internal timecode and shows times.

The green dot means the timecode is running, the orange one that it is stopped at a time. When MTC
or LTC stops arriving, the timecode stops where it was.

## Clips that follow it

In a clip's **Transport**, **Timing: Locked to the timecode**:

* **Starts at (timecode)**: the timecode at which the clip's in point plays. From then on the clip
  plays where the timecode is (at its own speed setting), holds when the timecode stops, and jumps
  when it is located.
* **Follow: start and stop with the timecode**: the clip plays when the timecode reaches it and
  stops when the timecode leaves it (past its end, or located away), so a layer can be laid out as a
  timeline of clips that chases the show.

Times are typed as `01:02:03:04`, `02:03:04` (minutes, seconds, frames) or in seconds (`90.5`).

## Rules at a timecode

The trigger **The timecode reaches a time** runs a rule when the running timecode plays through that
time. Jumping past it (a locate) does not run it, so a show that is located back and played again
runs it again.
