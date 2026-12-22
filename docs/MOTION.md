# Motion: animatronics

The **Motion** workspace (Devices group) animates figures — talking heads, waving arms, moving
models — with servos, stepper motors, lights and relays, on smooth curves in time with sound, the
way animatronics tools do. Animations play from the exhibit's rules, cues and timelines, or are
exported to run on the board on its own.

## Figure, controllers and channels

A **figure** is what moves: a 3D model from Media, or a built-in *Talking head* or *Robot arm*
(or *An empty figure*). Each part of the figure follows a **channel**, so the figure on screen
moves as the real one will.

**Controllers** drive the channels:

| Controller | |
|---|---|
| Board with the ExhibitMotion firmware | an Arduino or ESP32 (servos on pins or on PCA9685 boards, steppers with direction and enable pins, PWM and digital outputs); **Board…** builds and uploads the firmware |
| Pololu Maestro servo controller | over USB, by its compact serial protocol |
| DMX universe (Art-Net / sACN) | 8 or 16-bit channels |
| On screen only | nothing real: for planning, and for figures shown only on screens |

A **channel** is one servo, stepper, PWM or digital output, or a DMX channel, with its range
(*Find the ends* by moving it live, then *This is home*), speed limit, direction (*Turns the other
way*), the part of the figure it moves, and optionally a game-controller axis that drives it live.

## Animating

The timeline below the figure is a dope sheet over the sound's waveform, with a curve editor:
each key is smooth (auto), free (Bézier handles), linear or a step. K keys the channels moved (or
chosen) at the playhead; **Record** (R) keeps what you move while it plays; *Drive the motors as
you animate* moves the real figure while you edit. **Lip-sync…** makes a mouth channel follow the
sound. Space plays and stops, Home goes to the start; **Relax** stops the servos holding, and
*Every motor to its home* puts everything back.

An animation has a length, a sound (with where it starts), markers and loops. One animation can
be the **idle**: it plays, looping, when nothing else does.

## In the exhibit and on its own

The rule action *Motion* plays, loops or stops an animation, sends everything home or relaxes it,
and the figure follows on any screen with a **Motion** layer. When the figure runs without a
computer, **Export…** writes the board's program with the animations in it (*On the board on its
own*): triggers on pins start them, the idle plays between, and a DFPlayer Mini module can play
their sounds from an SD card (the export includes the files for the card).

Example **25 Talking guide** is a talking head with a greeting, a surprise, a look-around idle
and lip-sync, on a board with a button and a sound player for running on its own.
