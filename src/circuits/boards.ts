// Board definitions for the circuit designer: pin layout (designer pixels, 10 px = 0.1 inch),
// pin numbers used by generated code and the live firmware, and what each pin can do.
// The drawings are our own simplified artwork; only pin order and spacing follow the real boards.
import type { BoardId } from '../shared/model';

export type PinKind = 'io' | 'vcc' | 'gnd' | 'nc';

export interface BoardPin {
  /** Name used in wires, programs and the live protocol: D13, A0, GPIO17, GP15, 5V, GND.2… */
  id: string;
  /** Text printed next to the pin. */
  label: string;
  x: number;
  y: number;
  kind: PinKind;
  /** Pin number in Arduino code (and the live firmware) or the GPIO number (ESP, Pico, Raspberry Pi). */
  num?: number;
  /** Power pins: their voltage. */
  volts?: number;
  adc?: boolean;
  pwm?: boolean;
  inOnly?: boolean;
  /** Default I2C pins (fixed on AVR boards). */
  i2c?: 'sda' | 'scl';
  /** Hardware SPI data out (Raspberry Pi NeoPixels). */
  mosi?: boolean;
  /** Shown as a caution in checks (serial, boot or flash pins). */
  caution?: string;
  /** Physical header position (Raspberry Pi pin 1–40, Pico 1–40). */
  phys?: number;
  /** ExpEYES terminals: what the terminal is (output, input) and its range. */
  ee?: { dir: 'out' | 'in'; range: string };
}

export interface BoardDef {
  id: BoardId;
  name: string;
  /** Printed on the drawing. */
  mark: string;
  volts: 5 | 3.3;
  w: number;
  h: number;
  color: string;
  pins: BoardPin[];
  /** Pin of the on-board LED, when programs can use it. */
  led?: string;
  ledActiveLow?: boolean;
  /** Arduino CLI board (empty: no Arduino build). */
  fqbn: string;
  /** Board manager index needed for this core (empty: built in). */
  index?: string;
  core?: string;
  micropython: boolean;
  /** USB connector side for the drawing. */
  usb: 'left' | 'none';
  /** Pins joined on the board itself (all grounds, SDA with A4…), beyond same-name power pins. */
  joined?: [string, string][];
  /** Pins rows sit this far apart (straddles a breadboard). */
  note?: string;
}

const ESP32_INDEX = 'https://espressif.github.io/arduino-esp32/package_esp32_index.json';
const ESP8266_INDEX = 'https://arduino.esp8266.com/stable/package_esp8266com_index.json';
const PICO_INDEX = 'https://github.com/earlephilhower/arduino-pico/releases/download/global/package_rp2040_index.json';

function pin(id: string, x: number, y: number, extra: Partial<BoardPin> = {}): BoardPin {
  const kind: PinKind = /^GND/.test(id) ? 'gnd' : /^(5V|3V3|VIN|VBUS|VSYS|IOREF)/.test(id) ? 'vcc' : /^(RST|RESET|AREF|EN|RUN|NC|RSV|ADC_VREF|AGND|3V3_EN|ID_S|CLK|SD[0-3]|CMD)/.test(id) ? 'nc' : 'io';
  const volts = kind === 'vcc' ? (/^3V3/.test(id) ? 3.3 : /^(VIN|VBUS|VSYS)/.test(id) ? 5 : 5) : undefined;
  return { id, label: id.replace(/\.\d+$/, ''), x, y, kind, volts, ...extra };
}

// ---------------------------------------------------------------- Arduino Uno / Nano / Mega

function avrDigital(n: number, x: number, y: number, pwm: number[], extra: Partial<BoardPin> = {}): BoardPin {
  return pin(`D${n}`, x, y, { num: n, pwm: pwm.includes(n), caution: n <= 1 ? 'D0 and D1 carry the USB serial link: avoid them' : undefined, ...extra });
}

function uno(): BoardDef {
  const pwm = [3, 5, 6, 9, 10, 11];
  const pins: BoardPin[] = [];
  const top1 = ['SCL', 'SDA', 'AREF', 'GND.2', 13, 12, 11, 10, 9, 8] as const;
  top1.forEach((p, i) => pins.push(typeof p === 'number' ? avrDigital(p, 80 + i * 10, 12, pwm) : pin(p, 80 + i * 10, 12, p === 'SDA' ? { num: 18, i2c: 'sda', kind: 'io' } : p === 'SCL' ? { num: 19, i2c: 'scl', kind: 'io' } : {})));
  for (let i = 0; i < 8; i++) pins.push(avrDigital(7 - i, 190 + i * 10, 12, pwm));
  ['IOREF', 'RESET', '3V3', '5V', 'GND', 'GND.3', 'VIN'].forEach((p, i) => pins.push(pin(p, 100 + i * 10, 198)));
  for (let i = 0; i < 6; i++) pins.push(pin(`A${i}`, 190 + i * 10, 198, { num: 14 + i, adc: true, i2c: i === 4 ? 'sda' : i === 5 ? 'scl' : undefined }));
  return {
    id: 'uno', name: 'Arduino Uno', mark: 'UNO R3', volts: 5, w: 270, h: 210, color: '#0f6b74', pins, led: 'D13',
    fqbn: 'arduino:avr:uno', core: 'arduino:avr', micropython: false, usb: 'left', joined: [['SDA', 'A4'], ['SCL', 'A5']],
  };
}

function nano(): BoardDef {
  const pwm = [3, 5, 6, 9, 10, 11];
  const pins: BoardPin[] = [];
  const top = ['D13', '3V3', 'AREF', 'A0', 'A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7', '5V', 'RST', 'GND', 'VIN'];
  top.forEach((p, i) => {
    const x = 20 + i * 10;
    if (p === 'D13') pins.push(avrDigital(13, x, 10, pwm));
    else if (/^A\d/.test(p)) {
      const n = Number(p.slice(1));
      pins.push(pin(p, x, 10, { num: 14 + n, adc: true, i2c: n === 4 ? 'sda' : n === 5 ? 'scl' : undefined, inOnly: n >= 6 }));
    } else pins.push(pin(p, x, 10));
  });
  const bottom = [12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 'GND.2', 'RST.2', 0, 1] as const;
  bottom.forEach((p, i) => pins.push(typeof p === 'number' ? avrDigital(p, 20 + i * 10, 70, pwm, { label: p === 0 ? 'RX0' : p === 1 ? 'TX1' : `D${p}` }) : pin(p, 20 + i * 10, 70)));
  return {
    id: 'nano', name: 'Arduino Nano', mark: 'NANO', volts: 5, w: 190, h: 80, color: '#1d5fa8', pins, led: 'D13',
    fqbn: 'arduino:avr:nano', core: 'arduino:avr', micropython: false, usb: 'left', note: 'Rows 0.6 in apart: it can straddle the breadboard’s middle gap.',
  };
}

function mega(): BoardDef {
  const pwm = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 44, 45, 46];
  const pins: BoardPin[] = [];
  const top1 = ['SCL', 'SDA', 'AREF', 'GND.2', 13, 12, 11, 10, 9, 8] as const;
  top1.forEach((p, i) => pins.push(typeof p === 'number' ? avrDigital(p, 80 + i * 10, 10, pwm) : pin(p, 80 + i * 10, 10, p === 'SDA' ? { num: 20, i2c: 'sda', kind: 'io' } : p === 'SCL' ? { num: 21, i2c: 'scl', kind: 'io' } : {})));
  for (let i = 0; i < 8; i++) pins.push(avrDigital(7 - i, 190 + i * 10, 10, pwm));
  for (let i = 0; i < 8; i++) pins.push(avrDigital(14 + i, 270 + i * 10, 10, pwm, { i2c: i === 6 ? 'sda' : i === 7 ? 'scl' : undefined }));
  pins.push(pin('5V.2', 370, 20), pin('5V.3', 380, 20));
  for (let r = 0; r < 16; r++) {
    pins.push(avrDigital(22 + r * 2, 370, 30 + r * 10, pwm), avrDigital(23 + r * 2, 380, 30 + r * 10, pwm));
  }
  pins.push(pin('GND.4', 370, 190), pin('GND.5', 380, 190));
  ['IOREF', 'RESET', '3V3', '5V', 'GND', 'GND.3', 'VIN'].forEach((p, i) => pins.push(pin(p, 100 + i * 10, 200)));
  for (let i = 0; i < 16; i++) pins.push(pin(`A${i}`, (i < 8 ? 180 : 200) + i * 10, 200, { num: 54 + i, adc: true }));
  return {
    id: 'mega', name: 'Arduino Mega 2560', mark: 'MEGA 2560', volts: 5, w: 400, h: 210, color: '#0f6b74', pins, led: 'D13',
    fqbn: 'arduino:avr:mega', core: 'arduino:avr', micropython: false, usb: 'left', joined: [['SDA', 'D20'], ['SCL', 'D21']],
  };
}

// ---------------------------------------------------------------- ESP32 / ESP8266

function esp32(): BoardDef {
  const adc1 = [32, 33, 34, 35, 36, 39];
  const adc2 = [0, 2, 4, 12, 13, 14, 15, 25, 26, 27];
  const gp = (n: number, label: string, x: number, y: number): BoardPin => pin(`GPIO${n}`, x, y, {
    label, num: n, adc: adc1.includes(n) || adc2.includes(n), pwm: n < 34, inOnly: n >= 34,
    i2c: n === 21 ? 'sda' : n === 22 ? 'scl' : undefined,
    caution: n === 1 || n === 3 ? 'GPIO1 and GPIO3 carry the USB serial link' : [0, 2, 12, 15].includes(n) ? `GPIO${n} affects how the board starts: keep it free at power on` : undefined,
  });
  const top: [number | string, string][] = [['3V3', '3V3'], ['GND', 'GND'], [15, 'D15'], [2, 'D2'], [4, 'D4'], [16, 'RX2'], [17, 'TX2'], [5, 'D5'], [18, 'D18'], [19, 'D19'], [21, 'D21'], [3, 'RX0'], [1, 'TX0'], [22, 'D22'], [23, 'D23']];
  const bottom: [number | string, string][] = [['VIN', 'VIN'], ['GND.2', 'GND'], [13, 'D13'], [12, 'D12'], [14, 'D14'], [27, 'D27'], [26, 'D26'], [25, 'D25'], [33, 'D33'], [32, 'D32'], [35, 'D35'], [34, 'D34'], [39, 'VN'], [36, 'VP'], ['EN', 'EN']];
  const pins: BoardPin[] = [];
  top.forEach(([p, label], i) => pins.push(typeof p === 'number' ? gp(p, label, 30 + i * 10, 10) : pin(p, 30 + i * 10, 10)));
  bottom.forEach(([p, label], i) => pins.push(typeof p === 'number' ? gp(p, label, 30 + i * 10, 100) : pin(p, 30 + i * 10, 100, { label })));
  return {
    id: 'esp32', name: 'ESP32 DevKit (30 pins)', mark: 'ESP32 DEVKIT', volts: 3.3, w: 220, h: 110, color: '#1b1f24', pins, led: 'GPIO2',
    fqbn: 'esp32:esp32:esp32', index: ESP32_INDEX, core: 'esp32:esp32', micropython: true, usb: 'left', note: 'Pins are 3.3 V: 5 V sensor outputs need a voltage divider.',
  };
}

function esp8266(): BoardDef {
  const map: Record<string, number> = { D0: 16, D1: 5, D2: 4, D3: 0, D4: 2, D5: 14, D6: 12, D7: 13, D8: 15, RX: 3, TX: 1 };
  const top = ['VIN', 'GND', 'RST', 'EN', '3V3', 'GND.2', 'CLK', 'SD0', 'CMD', 'SD1', 'SD2', 'SD3', 'RSV', 'RSV.2', 'A0'];
  const bottom = ['3V3.2', 'GND.3', 'TX', 'RX', 'D8', 'D7', 'D6', 'D5', 'GND.4', '3V3.3', 'D4', 'D3', 'D2', 'D1', 'D0'];
  const pins: BoardPin[] = [];
  const io = (p: string, x: number, y: number): BoardPin => {
    if (p === 'A0') return pin('A0', x, y, { num: 17, adc: true, inOnly: true });
    if (map[p] !== undefined) {
      const n = map[p];
      return pin(p, x, y, {
        num: n, pwm: n !== 16 && n !== 1 && n !== 3, i2c: p === 'D2' ? 'sda' : p === 'D1' ? 'scl' : undefined,
        caution: n === 1 || n === 3 ? 'RX and TX carry the USB serial link' : [0, 2, 15].includes(n) ? `${p} (GPIO${n}) affects how the board starts: keep it free at power on` : undefined,
      });
    }
    return pin(p, x, y);
  };
  top.forEach((p, i) => pins.push(io(p, 30 + i * 10, 10)));
  bottom.forEach((p, i) => pins.push(io(p, 30 + i * 10, 100)));
  return {
    id: 'esp8266', name: 'ESP8266 NodeMCU', mark: 'NODEMCU ESP8266', volts: 3.3, w: 220, h: 110, color: '#1b1f24', pins, led: 'D4', ledActiveLow: true,
    fqbn: 'esp8266:esp8266:nodemcuv2', index: ESP8266_INDEX, core: 'esp8266:esp8266', micropython: true, usb: 'left', note: 'Pins are 3.3 V; A0 reads 0–3.3 V.',
  };
}

// ---------------------------------------------------------------- Raspberry Pi Pico

function pico(): BoardDef {
  // Header seen with the USB connector on the left: pins 40…21 along the top, 1…20 along the bottom.
  const top = ['VBUS', 'VSYS', 'GND', '3V3_EN', '3V3', 'ADC_VREF', 'GP28', 'AGND', 'GP27', 'GP26', 'RUN', 'GP22', 'GND.2', 'GP21', 'GP20', 'GP19', 'GP18', 'GND.3', 'GP17', 'GP16'];
  const bottom = ['GP0', 'GP1', 'GND.4', 'GP2', 'GP3', 'GP4', 'GP5', 'GND.5', 'GP6', 'GP7', 'GP8', 'GP9', 'GND.6', 'GP10', 'GP11', 'GP12', 'GP13', 'GND.7', 'GP14', 'GP15'];
  const pins: BoardPin[] = [];
  const mk = (p: string, x: number, y: number, phys: number): BoardPin => {
    const m = /^GP(\d+)$/.exec(p);
    if (m) {
      const n = Number(m[1]);
      return pin(p, x, y, { num: n, pwm: true, adc: n >= 26, i2c: n === 4 ? 'sda' : n === 5 ? 'scl' : undefined, phys });
    }
    return { ...pin(p, x, y), phys };
  };
  top.forEach((p, i) => pins.push(mk(p, 20 + i * 10, 10, 40 - i)));
  bottom.forEach((p, i) => pins.push(mk(p, 20 + i * 10, 80, i + 1)));
  return {
    id: 'pico', name: 'Raspberry Pi Pico', mark: 'PICO RP2040', volts: 3.3, w: 250, h: 90, color: '#1f6f43', pins, led: 'LED',
    fqbn: 'rp2040:rp2040:rpipico', index: PICO_INDEX, core: 'rp2040:rp2040', micropython: true, usb: 'left', note: 'Rows 0.7 in apart: it straddles a breadboard. Pins are 3.3 V.',
  };
}

// ---------------------------------------------------------------- Raspberry Pi (40-pin header)

function rpi(): BoardDef {
  const names: Record<number, string> = {
    1: '3V3', 2: '5V', 3: 'GPIO2', 4: '5V.2', 5: 'GPIO3', 6: 'GND', 7: 'GPIO4', 8: 'GPIO14', 9: 'GND.2', 10: 'GPIO15',
    11: 'GPIO17', 12: 'GPIO18', 13: 'GPIO27', 14: 'GND.3', 15: 'GPIO22', 16: 'GPIO23', 17: '3V3.2', 18: 'GPIO24', 19: 'GPIO10', 20: 'GND.4',
    21: 'GPIO9', 22: 'GPIO25', 23: 'GPIO11', 24: 'GPIO8', 25: 'GND.5', 26: 'GPIO7', 27: 'ID_SD', 28: 'ID_SC', 29: 'GPIO5', 30: 'GND.6',
    31: 'GPIO6', 32: 'GPIO12', 33: 'GPIO13', 34: 'GND.7', 35: 'GPIO19', 36: 'GPIO16', 37: 'GPIO26', 38: 'GPIO20', 39: 'GND.8', 40: 'GPIO21',
  };
  const pins: BoardPin[] = [];
  for (let n = 1; n <= 40; n++) {
    const id = names[n];
    const x = 40 + Math.floor((n - 1) / 2) * 10;
    const y = n % 2 ? 20 : 10;
    const m = /^GPIO(\d+)$/.exec(id);
    if (m) {
      const g = Number(m[1]);
      pins.push(pin(id, x, y, {
        num: g, phys: n, pwm: true, i2c: g === 2 ? 'sda' : g === 3 ? 'scl' : undefined, mosi: g === 10,
        caution: g === 14 || g === 15 ? 'GPIO14 and GPIO15 are the serial console on some setups' : undefined,
      }));
    } else pins.push({ ...pin(id, x, y), phys: n });
  }
  return {
    id: 'rpi', name: 'Raspberry Pi (40-pin GPIO)', mark: 'RASPBERRY PI', volts: 3.3, w: 340, h: 230, color: '#1f6f43', pins,
    fqbn: '', micropython: false, usb: 'none', note: 'Runs from the Runner on the Pi itself. No analogue inputs; pins are 3.3 V.',
  };
}

// ---------------------------------------------------------------- ExpEYES-17 / SEELab3

function expeyes(): BoardDef {
  // Terminal numbers are this program's own (the live link sends terminal names).
  const outs: [string, number, string][] = [['PV1', 1, '−5…5 V'], ['PV2', 2, '−3.3…3.3 V'], ['WG', 3, 'sine 5 Hz–5 kHz'], ['SQ1', 5, 'square 4 Hz–10 MHz'], ['OD1', 6, '0 / 5 V'], ['CCS', 7, '1.1 mA source']];
  const ins: [string, number, string][] = [['A1', 11, '±16 V'], ['A2', 12, '±16 V'], ['A3', 13, '±3.3 V'], ['IN1', 14, '0–3.3 V, capacitance'], ['IN2', 15, 'frequency, logic'], ['SEN', 16, 'resistance'], ['MIC', 17, 'microphone']];
  const pins: BoardPin[] = [pin('GND', 20, 10)];
  outs.forEach(([id, num, range], i) => pins.push(pin(id, 50 + i * 30, 10, { num, kind: 'io', ee: { dir: 'out', range }, pwm: false })));
  pins.push(pin('GND.2', 230, 10));
  pins.push(pin('GND.3', 20, 140));
  ins.forEach(([id, num, range], i) => pins.push(pin(id, 50 + i * 30, 140, { num, kind: 'io', inOnly: true, ee: { dir: 'in', range } })));
  pins.push(pin('5V', 270, 140, { volts: 5 }));
  return {
    id: 'expeyes', name: 'ExpEYES-17 / SEELab3', mark: 'ExpEYES-17', volts: 5, w: 300, h: 150, color: '#2b4c7e', pins,
    fqbn: '', micropython: false, usb: 'left', note: 'A science lab on USB: Studio or a Runner drives it. Outputs on top, inputs below.',
  };
}

export const BOARDS: Record<BoardId, BoardDef> = { uno: uno(), nano: nano(), mega: mega(), esp32: esp32(), esp8266: esp8266(), pico: pico(), rpi: rpi(), expeyes: expeyes() };
export const BOARD_LIST: BoardId[] = ['uno', 'nano', 'mega', 'esp32', 'esp8266', 'pico', 'rpi', 'expeyes'];

/** Readings an ExpEYES offers programs. */
export const EE_READS: [string, string, string][] = [
  ['A1', 'voltage on A1', 'V'], ['A2', 'voltage on A2', 'V'], ['A3', 'voltage on A3', 'V'], ['IN1', 'voltage on IN1', 'V'], ['SEN', 'voltage on SEN', 'V'], ['MIC', 'voltage on MIC', 'V'],
  ['IN2', 'frequency on IN2', 'Hz'], ['IN2_STATE', 'IN2 is high', ''], ['RES', 'resistance on SEN', 'Ω'],
];
/** Outputs an ExpEYES offers programs: name, label, unit, min, max. */
export const EE_OUTS: [string, string, string, number, number][] = [
  ['PV1', 'PV1', 'V', -5, 5], ['PV2', 'PV2', 'V', -3.3, 3.3], ['WG', 'WG (sine)', 'Hz', 0, 5000], ['SQ1', 'SQ1 (square)', 'Hz', 0, 10000],
];

export function boardPin(board: BoardDef, id: string): BoardPin | undefined {
  return board.pins.find((p) => p.id === id);
}

/** Every Arduino CLI board index the supported boards need. */
export const BOARD_INDEXES = [ESP32_INDEX, ESP8266_INDEX, PICO_INDEX];
