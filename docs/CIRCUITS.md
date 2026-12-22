# Circuits: electronics-only exhibits

The **Circuits** workspace makes exhibits that are mostly electronics: a board with buttons, dials,
sensors, lights, sound and motors — a push-button model, a night light, a traffic light, a
quiz buzzer, a science bench. You draw the circuit on a breadboard, program it, try it in a
simulator, test it on the real board from Studio, and then put the program on the board so it
runs on its own (or keep it connected so the exhibit's screens and rules can talk to it).

## Boards

Arduino Uno, Arduino Nano, Arduino Mega 2560, ESP32 DevKit (30 pins), ESP8266 NodeMCU, Raspberry
Pi Pico, the Raspberry Pi's 40-pin GPIO, and the ExpEYES-17 (and SEELab3) science lab.

## Starting

**New circuit…** offers an empty board or a starter: *Blink*, *Press for light and sound*, *Dial
turns a servo*, *Night light*, *Traffic light*, and for ExpEYES *Set and measure a voltage*,
*Frequency counter* and *Blink an LED on OD1*.

Six starters are hands-on machines of the kind science centres build, each wired properly (its own
supply for the load, a transistor or MOSFET, a diode across anything with a coil) and telling the
exhibit what happened:

| Starter | What it does | How it is wired |
|---|---|---|
| *Motor speed: a button and a dial* | Hold the button to spin a motor; the dial sets the speed | IRLZ44N MOSFET with a 10 kΩ gate pull-down, 1N4007 across the motor, 4 × AA |
| *Break the beam, start the fans* | A ball or a hand breaking an infrared beam runs two fans for five seconds | MOSFET module, 12 V supply, two fans in parallel |
| *Touch wall: three lights* | Each touch pad lights its own LED while touched | three touch modules, three LEDs with resistors |
| *Heartbeat drum* | A fingertip on the pulse sensor makes a solenoid strike a drum with every beat | pulse sensor on an analogue pin; MOSFET, diode, 12 V |
| *Fill and launch* | Press: a pump fills for three seconds, a valve opens to launch; a light says when it is ready | two MOSFET modules from one 12 V supply |
| *Feel the buzz* | A dial sets a vibration motor's strength, shown on a 4-digit display | 2N2222 with a 1 kΩ base resistor, diode, 2 × AA |

The example exhibit **34 Machine hall** puts all six on Arduino Unos beside a scoreboard kiosk
whose rules count what visitors do (fan runs, heartbeats, launches, the top speed).

## The breadboard

The board and a breadboard, with a library of parts:

* **Lights and sound** — LED, RGB LED, NeoPixel strip, lamp, buzzer, speaker.
* **Motion** — servo motor, relay module, DC motor with driver, DC motor, fan, vibration motor,
  solenoid, solenoid valve, water pump, bare 5 V relay, MOSFET switch module.
* **Displays** — 4-digit display, 16×2 display (I2C).
* **Buttons and sensors** — push button, slide switch, potentiometer, joystick, touch sensor, tilt
  switch, light sensor, photoresistor, TMP36, temperature and humidity, distance, motion (PIR),
  beam-break pair, pulse, sound, Hall (magnet), reed switch, limit switch, force (FSR), flex and
  thermistor (NTC).
* **Components** — resistor, capacitor, electrolytic capacitor, inductor, diode, Zener diode, NPN
  and PNP transistors, N- and P-channel MOSFETs, op-amp (LM358), comparator (LM393), 555 timer,
  5 V and 3.3 V regulators.
* **Power** — 9 V battery, AA battery holder, DC power supply, signal generator.
* **Measure** — multimeter (volts, amps, ohms) and four scope probes.

Drag parts on, wire them, **Straighten** wires, **R** turns a part. Problems — short circuits, pins
wired together, parts not connected yet, a motor wired straight to a pin, a coil without a diode
across it — are listed as you build. **Parts list** is the bill of materials; **Wiring guide** a
printable step-by-step sheet for whoever builds it.

## The program

Four ways to write it, chosen per circuit:

* **Blocks** — drag-together blocks (when pressed, turn on, wait, repeat, if, play a tone, move
  the servo, read the sensor, tell the exhibit …).
* **Node flow** — boxes wired together, from inputs through logic to outputs.
* **Light & motion sequence** — a timeline of steps for lights, sounds and motors.
* **Code** — Arduino C++ or MicroPython, for those who prefer to type.

Blocks, flows and sequences become one program; **See the code** shows the Arduino C++ or
MicroPython made from it (a good way to learn, and to hand over to a programmer).

## Trying it

* **▶ Simulate** runs the program on the drawing: press the buttons, turn the dials, break the
  beams, put a finger on the pulse sensor; watch the LEDs, motors, fans and displays. Printed
  lines, events and variables show below. Code runs too (see *Code in the simulator*).
* **Scope** shows the voltages under the scope probes as traces (time and volts per division,
  Hold, and each channel's average, peak to peak and frequency). Hover over any point while
  simulating to read its voltage; a multimeter reads volts, amps or ohms where it is wired.
* **Test on board…** runs the program in Studio and drives the real board over USB: change the
  blocks and run again without uploading each time. Each board needs the live-test firmware once
  (the dialog puts it on). On a Raspberry Pi, *Run on the GPIO pins*; for an ExpEYES, *Simulated
  ExpEYES* tries it without the hardware.

## How the simulator works

The circuit is simulated as electronics, not as logic: every net is a node, every part a model
(resistors, capacitors and inductors; diodes, Zeners and LEDs with their forward voltages; NPN
and PNP transistors; MOSFETs; op-amps between their rails; regulators; motors with resistance,
inductance, back-EMF, inertia and load), and the node voltages are solved many times a second.
So an LED's brightness follows its current through the resistor, a motor's speed follows the PWM
duty and its load, a 555 oscillates at the frequency its resistors and capacitor give, a pull-up
reads high until a beam breaks, and a solenoid pulls in only when enough current flows.

It also warns about what would damage real parts: a pin giving more than it should, too much
current through an LED, a motor run above its voltage, and the spike from a coil switched off
without a diode across it.

## Code in the simulator

**Code** programs run in **▶ Simulate** as well:

* **Arduino C++** — `setup()` and `loop()`, functions, structs and classes with methods,
  arrays, pointers and references, `String`, the preprocessor (`#define`, `#if`), C integer
  sizes as on the board (16-bit `int` on an Uno), `millis()`, `delay()`, interrupts on pins,
  `pulseIn()`, `tone()`, `analogWrite()`, `Serial` (both ways), `Wire`, and the libraries the
  parts use: Servo, Adafruit NeoPixel (and FastLED's `CRGB`), LiquidCrystal I2C, TM1637Display,
  DHT and NewPing. Errors point at their line. Not supported: `goto`, lambdas, templates and
  class inheritance.
* **MicroPython** — the real MicroPython interpreter, with `machine` (Pin, PWM, ADC, I2C, Timer,
  `time_pulse_us`), `neopixel`, `dht` and `asyncio`.

`print("@name value")` (or `Serial.println("@name value")`) sends an event to the exhibit, as a
*Tell the exhibit* block does. Lines sent from the serial monitor, and the exhibit's events, arrive
as `name value` lines on `Serial` (C++) or `sys.stdin` (MicroPython).

## Putting it on the board

**Upload…** compiles the program with the Arduino CLI (C++) or writes `main.py` onto a
MicroPython board and restarts it (install MicroPython on the board first). *Check* compiles
without uploading. The first time, **Install board support** downloads the board's core and
libraries; **Save sketch…** writes the sketch to a folder for the Arduino IDE.

A Raspberry Pi runs the program from the OpenExhibit Runner on the Pi itself, and an ExpEYES is
driven over USB by Studio or the Runner: neither has anything to upload.

## In the exhibit

**In the exhibit…** says how the circuit runs when the exhibit plays: on the board alone, or
plugged into the Runner, passing its events to the exhibit and taking the exhibit's. *Tell the
exhibit* blocks (and Tell nodes) start rules with the trigger **A circuit sends an event**; rules
use the action **Electronics: start, stop or signal a circuit**, which reaches *when the exhibit
sends …* blocks. Choose the USB port on each computer there.

ExpEYES readings can also be shown on screens: add the ExpEYES in Hardware and an
**Oscilloscope** layer.
