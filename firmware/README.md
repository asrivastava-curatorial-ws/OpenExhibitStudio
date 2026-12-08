# OpenExhibit firmware

| Folder | What |
|---|---|
| `ExhibitUno/` | Arduino Uno, Nano or Mega 2560 over USB: `dial` (A0), `button` (D2), `encoder` (D3/D4) in; `lamp` (built-in LED) out |
| `ExhibitESP32/` | ESP32 over Wi-Fi and MQTT: `button` (GPIO27) in; `light` (GPIO25), `servo` (GPIO26) out. Edit `settings.h` first |
| `libraries/OpenExhibitProtocol/` | the OES1 protocol (sessions, heartbeat watchdog, arming) for your own boards |
| `blockly/` | offline block editor that writes sketches printing `name value` lines (opened from Studio → Hardware → Firmware → Block editor…) |

The app ships these files and writes them to `<data folder>/firmware/` (Linux:
`~/.local/share/OpenExhibit/firmware`, Windows: `%APPDATA%\OpenExhibit\firmware`), where Studio →
Hardware → Firmware compiles and uploads them with Arduino CLI.

From a terminal (Arduino CLI, boards and libraries installed as in `docs/HARDWARE.md`):

```sh
cd firmware
arduino-cli compile --upload --fqbn arduino:avr:uno --port /dev/ttyACM0 --libraries libraries ExhibitUno
arduino-cli compile --upload --fqbn esp32:esp32:esp32 --port /dev/ttyUSB0 --libraries libraries ExhibitESP32
```

The protocol is described in `docs/HARDWARE.md` (OES1). Blockly is © Google LLC, Apache-2.0
(`blockly/vendor/blockly`, licence in `licenses/Blockly-Apache-2.0.txt`).
