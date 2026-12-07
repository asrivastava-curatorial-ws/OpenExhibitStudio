# Hardware and protocols

OpenExhibit talks to hardware through **devices**. A device has a *transport* (how bytes travel),
a *protocol* (what they mean), the *computer* it is plugged into, and **channels**: named inputs
and outputs that interactions, gauges, charts and actions use. Channel names belong to the whole
exhibit — `dial` is `dial` on every computer.

Ports, addresses and passwords are entered on each computer (Hardware → *Connection on this
computer*, or the Runner's Setup) and stored in that computer's site profile, never in the
exhibit file.

## Safety

* Outputs only move when **armed** (Hardware → Arm outputs, Runner operator panel F10).
* Disarming, a device disconnecting, closing the exhibit and quitting switch every output to its
  safe state. F12 in the Runner disarms at once.
* The OpenExhibit firmware keeps its own watchdog: without a heartbeat for 1.2 s it switches its
  outputs off and waits for a new session.

## Channels

| Field | Meaning |
|---|---|
| name | used by interactions (`When a hardware input changes: dial`, `Send 1 to lamp`) |
| direction | in or out |
| address | where the value lives for this transport (table below); empty usually means the channel name |
| min, max | range; inputs are clamped, test sliders and gauges use it |
| scale, offset | inputs: value × scale + offset |
| smooth | inputs: 0 = raw … 0.95 = very smooth (exponential) |
| debounce | inputs: ignore changes for this many milliseconds (buttons) |

An input channel named `page` also turns book pages (see the manual, *Books*).

## Transports

| Transport | Connection (per computer) | Channel address |
|---|---|---|
| USB serial | port (`/dev/ttyACM0`, `COM3`), baud | OES1: channel name · lines/JSON: the name the board sends · CSV: column number from 0 |
| Firmata | port, baud (57600) | `A0`…`A5` analog in · `D2` digital in/out · `PWM9` · `SERVO10` |
| MQTT | broker host, port, user, password; client id; topic prefix | topic (empty = `prefix/channel`) |
| OSC (UDP) | listen port; send host and port | OSC address (empty = `/channel`) |
| Art-Net | node address (or broadcast), universe, port 6454 | DMX slot 1…512 |
| sACN (E1.31) | universe; unicast address or multicast; port 5568 | DMX slot 1…512 |
| Modbus TCP / RTU | host and port 502, or serial port and baud; unit id; poll interval | `hr:N` holding register · `ir:N` input register · `coil:N` · `di:N` |
| MIDI | device name contains … | `cc:NUMBER@CHANNEL` · `note:NUMBER@CHANNEL` (channel 1–16, empty = any) |
| HID (game controllers) | vendor id, product id (hex) | `u8:OFFSET` · `s16le:OFFSET` · `f32le:OFFSET` · `bit:BIT` of the input report |
| TCP text | host, port | name in `name value` lines |
| UDP text | listen port; send host and port | name in `name value` lines |
| Camera vision | camera (name contains); mode markers or motion; page offset; motion sensitivity; mirror | markers: `marker` · `page` · `count` · `x` · `y` — motion: `motion` · `x` · `y` · `present` |
| Virtual | — | test sliders only |

Text protocols accept `dial 72`, `dial,72`, `dial=72`, `dial:72` or `{"channel":"dial","value":72}`,
one per line; outputs are sent as `name value` lines. MQTT inputs take the payload of their topic
as a number (anything else arrives as text); outputs publish the value as text.

Camera vision runs in the Runner window of the computer the device belongs to (in Studio: while
Try it runs, or with the outputs shown). Markers are ArUco (dictionary ARUCO_MIP_36h12); *Print
markers* in Book prints them.

## OpenExhibit firmware (OES1)

The included firmware makes boards plug-and-play: Hardware → ＋ Device → *Arduino (OpenExhibit
firmware)* or *ESP32 over Wi-Fi (OpenExhibit firmware, MQTT)*.

| Board | Sketch | Channels |
|---|---|---|
| Arduino Uno / Nano / Mega 2560 (USB, 115200 baud) | `firmware/ExhibitUno` | `dial` in (A0, 0–100) · `button` in (D2 to GND) · `encoder` in (A on D3, B on D4) · `lamp` out (built-in LED) |
| ESP32 (Wi-Fi, MQTT; topics `oes/esp32/up` and `oes/esp32/down`) | `firmware/ExhibitESP32` | `button` in (GPIO27 to GND) · `light` out (GPIO25) · `servo` out (GPIO26, 30–150°, own supply) |

**Uploading from Studio**: Hardware → *Firmware (Arduino CLI)* → choose the board → *OpenExhibit
firmware (included)* → *Find boards* → type the port → *Compile and upload*. Studio writes the
firmware to `<data folder>/firmware/` and compiles it with its library. For the ESP32, first put
the Wi-Fi name and password and the MQTT broker (the address of the computer running the broker)
into `<data folder>/firmware/ExhibitESP32/settings.h`; updates of OpenExhibit keep that file.

Arduino CLI, boards and libraries (once):

```sh
curl -fsSL https://raw.githubusercontent.com/arduino/arduino-cli/master/install.sh | BINDIR=$HOME/.local/bin sh
arduino-cli core update-index
arduino-cli core install arduino:avr
arduino-cli core install esp32:esp32 --additional-urls https://espressif.github.io/arduino-esp32/package_esp32_index.json
arduino-cli lib install PubSubClient ESP32Servo
# Linux: serial ports need the dialout group
sudo usermod -aG dialout $USER     # then log out and in
```

The same from a terminal:

```sh
FW=~/.local/share/OpenExhibit/firmware          # Windows: %APPDATA%\OpenExhibit\firmware
arduino-cli compile --upload --fqbn arduino:avr:uno --port /dev/ttyACM0 --libraries "$FW/libraries" "$FW/ExhibitUno"
sed -i 's/WIFI_SSID\[\]=""/WIFI_SSID[]="Museum-Exhibits"/; s/WIFI_PASS\[\]=""/WIFI_PASS[]="secret"/; s/MQTT_HOST\[\]="192.168.1.10"/MQTT_HOST[]="192.168.1.20"/' "$FW/ExhibitESP32/settings.h"
arduino-cli compile --upload --fqbn esp32:esp32:esp32 --port /dev/ttyUSB0 --libraries "$FW/libraries" "$FW/ExhibitESP32"
```

The ESP32 needs an MQTT broker on the museum network, for example Mosquitto:
`sudo apt install mosquitto` (Linux) or the Windows installer from mosquitto.org. Allow port 1883.

### The OES1 session

Line-based, ASCII, one message per line (USB serial at 115200 baud, or MQTT payloads):

```
host → board   PROBE                         who are you?
board → host   BOOT 1a2b3c4d                 boot id (changes on every reset)
host → board   OPEN 1 <token> 1a2b3c4d       start a session (token: 12 hex digits)
board → host   HELLO 1 uno <token> 0.1 dial,button,encoder,lamp
host → board   HB <token>                    heartbeat every 400 ms
board → host   ALIVE <token>
board → host   IN <token> dial 72            an input changed
host → board   ARM <token>                   outputs may move
board → host   ARMED <token>
host → board   OUT <token> <seq> lamp 1      set an output (integer value)
board → host   ACK <token> <seq>             or: ERR <token> <reason>
host → board   OFF                           safe state now (disarm, exit)
```

A board that misses heartbeats for 1.2 s, or receives a new `OPEN`, makes its outputs safe
first. The host reconnects when the board restarts (a new `BOOT`). To make your own OES1 board,
include `firmware/libraries/OpenExhibitProtocol` and call `ExhibitEndpoint` like the two sketches
do: give it the device name, its channel list, a function that sends a line, one that makes
outputs safe and one that sets an output (return false to refuse a value).

### Sketches from blocks

Hardware → *Firmware* → **Block editor…** opens an offline Blockly editor that writes an Arduino
sketch printing `name value` lines from analog sensors, buttons, switches and distance sensors.
*Save sketch…* makes `ExhibitInputs/ExhibitInputs.ino`; upload it with *Another sketch folder…*
and add the device *Arduino sketch printing “name value” lines (USB)* with one input channel per
name.

## Other devices

* **Any microcontroller or program** that prints `name value` lines over USB serial, TCP or UDP
  works with the text protocols.
* **Show control**: QLab, Max, Pure Data, TouchOSC via OSC; lighting desks via Art-Net or sACN;
  PLCs via Modbus; other software via TCP or UDP text.
* **Apps** can also send events and read state over HTTP/WebSocket ([PLUGINS.md](PLUGINS.md)).
