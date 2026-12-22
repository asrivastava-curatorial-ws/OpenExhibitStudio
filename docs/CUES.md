# Cues: show control

The **Cues** workspace (Live group) runs shows from cue lists with a GO button, the way theatres
do: sounds, videos, pictures and text on screens, DMX lights, network and MIDI messages, timecode,
4D theatre programmes and the exhibit's own actions, each with its timing, fades and loops. The
cue engine runs in the core of the computer that leads the exhibit, every 10 ms, so cues keep time
even when a page is busy.

## The cue list

The table shows each cue's status, number, name (Q), target, pre-wait, action and post-wait (with
live bars while they run) and whether it continues. Above it are **GO** (Space), the cue standing
by and its notes. Cues are added from the toolbar (Ctrl+1…0 in this workspace) or by dropping
files (sounds become Audio cues, videos and pictures Video cues):

| Cue | Does |
|---|---|
| Group | its cues start all at once (a timeline), as a playlist one after another, one at a time with GO stepping inside the group, or one of them each time at random; optionally looping |
| Audio | plays a sound file: level (dB), pan, start and end, loops, the output device |
| Video | plays a video or shows a picture on a screen: opacity, position, size, loops |
| Text | shows text on a screen |
| Light | sets DMX light levels (patched fixtures' channels by name) |
| Fade | fades another cue's level, pan, opacity, position or size, and can stop it when done |
| Network | sends an OSC, UDP, TCP or HTTP message |
| MIDI | sends notes, control changes, programme changes, MIDI Show Control or SysEx |
| 4D theatre | plays, pauses or stops a programme of a 5Dx theatre (motion seats, VR headsets, effects) |
| Timecode | starts, stops or locates the show timecode |
| Script | runs JavaScript in the exhibit |
| Exhibit | does exhibit actions: go to a scene, set variables, outputs … |
| Wait, Memo | waits; a note for the operator |
| Start, Stop, Pause, Load, Reset, GoTo, Target, Arm, Disarm, Devamp | act on another cue (load it to a time, move the playhead to it, give it a new target, let a loop finish) |

Each cue waits its **pre-wait**, then acts; with *Continue* the next cue starts after the
**post-wait** (counted from the start of the action) or when this one ends. Fades use linear,
S-curve or exponential curves. Cues are edited in the table and in the inspector below it
(Basics, Triggers, Time & Loops, Levels & Device, Geometry, Text, Fade, Levels, Settings, Script,
Actions). Drag cues to reorder them or into groups; the context menu starts, pauses, stops,
devamps, loads, arms, flags, duplicates, groups and renumbers.

## Triggers and remote control

Besides GO, a cue can start from a **hotkey**, a MIDI message, an OSC address, a timecode, a time
of day or an exhibit event. OSC also accepts `/go`, `/stop`, `/pause`, `/resume`, `/panic`,
`/reset`, `/playhead/<number>` and `/cue/<number>/<start|stop|pause|…>`. **📱 Remote** puts a GO
remote on a phone or tablet on the same network (GO, stop, panic and the cue lists).

## Running a show

| Key | |
|---|---|
| Space | GO |
| Esc | panic: fades everything out over the list's panic time (twice: stops at once) |
| `[` `]` | pause and resume every running cue |
| ↑ ↓ | move the playhead |

**Active cues** shows what is running with its progress. *Double-GO protection* ignores a second
GO pressed too soon. *Show mode* locks the list for running the show. **Reset** stops everything,
re-arms cues, puts targets back and every playhead at the top. Lists keep their playheads when
the exhibit is saved and reloaded.
