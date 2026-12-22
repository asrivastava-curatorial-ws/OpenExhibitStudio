// What simulated code talks to besides plain pins: the displays and sensors wired to the board,
// found from the circuit, and decoders for the two displays that code drives at the wire level —
// a 16×2 LCD behind a PCF8574 I2C backpack (HD44780 commands in 4-bit mode) and a TM1637 4-digit
// display (its two-wire protocol on CLK and DIO).
import type { Netlist } from '../netlist';
import { sourceOf } from '../netlist';

export interface Devices {
  board: string;
  volts: number;
  /** Board pins by number (as code uses them) and by id. */
  pins: { id: string; num: number; adc?: boolean; pwm?: boolean }[];
  led?: number;
  lcd: number[];
  seg: { clk: number; dio: number; clkId: string }[];
  us: { trig: number; echo: number; trigId: string }[];
  dht: { pin: number; id: string; kind: number }[];
  neo: { pin: number; id: string; count: number }[];
  servo: number[];
  buzzer: number[];
}

/** The devices a circuit's code can use, from its wiring. */
export function devicesOf(nl: Netlist): Devices {
  const b = nl.board;
  const pins = b.pins.filter((p) => p.kind === 'io' && p.num !== undefined).map((p) => ({ id: p.id, num: p.num!, adc: p.adc, pwm: p.pwm }));
  const d: Devices = { board: b.id, volts: b.volts, pins, lcd: [], seg: [], us: [], dht: [], neo: [], servo: [], buzzer: [] };
  const ledPin = b.led ? b.pins.find((p) => p.id === b.led) : undefined;
  if (ledPin?.num !== undefined) d.led = ledPin.num;
  const io = (part: string, pin: string) => {
    const s = sourceOf(nl, part, pin, 0);
    return s.kind === 'io' ? s.pin : null;
  };
  for (const p of nl.circuit.parts) {
    switch (p.type) {
      case 'lcd':
        d.lcd.push(Number(p.props.address ?? 39));
        break;
      case 'display4': {
        const c = io(p.id, 'CLK'), o = io(p.id, 'DIO');
        if (c?.num !== undefined && o?.num !== undefined) d.seg.push({ clk: c.num, dio: o.num, clkId: c.id });
        break;
      }
      case 'ultrasonic': {
        const t = io(p.id, 'TRIG'), e = io(p.id, 'ECHO');
        if (t?.num !== undefined && e?.num !== undefined) d.us.push({ trig: t.num, echo: e.num, trigId: t.id });
        break;
      }
      case 'dht': {
        const q = io(p.id, 'DATA');
        if (q?.num !== undefined) d.dht.push({ pin: q.num, id: q.id, kind: Number(p.props.kind) === 11 ? 11 : 22 });
        break;
      }
      case 'neopixel': {
        const q = io(p.id, 'DIN');
        if (q?.num !== undefined) d.neo.push({ pin: q.num, id: q.id, count: Number(p.props.count) || 8 });
        break;
      }
      case 'servo': {
        const q = io(p.id, 'SIG');
        if (q?.num !== undefined) d.servo.push(q.num);
        break;
      }
      case 'buzzer':
      case 'speaker': {
        const q = io(p.id, 'P') ?? io(p.id, 'N');
        if (q?.num !== undefined) d.buzzer.push(q.num);
        break;
      }
    }
  }
  return d;
}

// ---------------------------------------------------------------- 16×2 LCD (PCF8574 + HD44780)

/** Decodes the bytes written to a PCF8574 LCD backpack (P0 RS, P2 E, P4–P7 data). */
export class LcdDecoder {
  ddram = new Array(128).fill(32);
  addr = 0;
  fourBit = false;
  half: number | null = null;
  lastE = 0;
  inc = 1;
  /** Called with the two lines whenever they change. */
  constructor(public onChange: (lines: string[]) => void) {}

  lines(): string[] {
    const row = (base: number) => this.ddram.slice(base, base + 16).map((c) => String.fromCharCode(c >= 32 && c < 127 ? c : 32)).join('').replace(/\s+$/, '');
    return [row(0), row(0x40)];
  }

  byte(v: number) {
    const e = v & 0x04;
    if (this.lastE && !e) this.nibble(v >> 4, v & 0x01);
    this.lastE = e;
  }

  private nibble(n: number, rs: number) {
    if (!this.fourBit) {
      // 8-bit mode (start-up): each nibble is a whole command with zeros below.
      this.command(n << 4, rs);
      if ((n << 4) === 0x20) this.fourBit = true;
      return;
    }
    if (this.half === null) {
      this.half = n;
      return;
    }
    const b = (this.half << 4) | n;
    this.half = null;
    this.command(b, rs);
  }

  private command(b: number, rs: number) {
    const before = this.lines().join('\n');
    // An instruction is told by its highest set bit.
    if (rs) {
      this.ddram[this.addr & 0x7f] = b;
      this.addr = (this.addr + this.inc) & 0x7f;
    } else if (b & 0x80) this.addr = b & 0x7f;
    else if (b & 0x40) {
      /* character RAM: not shown */
    } else if (b & 0x20) {
      if (!(b & 0x10)) this.fourBit = true;
      this.half = null;
    } else if (b & 0x10) {
      /* cursor or display shift */
    } else if (b & 0x08) {
      /* display, cursor and blink on or off */
    } else if (b & 0x04) this.inc = b & 0x02 ? 1 : -1;
    else if (b & 0x02) this.addr = 0;
    else if (b === 0x01) {
      this.ddram.fill(32);
      this.addr = 0;
    }
    const after = this.lines().join('\n');
    if (after !== before) this.onChange(this.lines());
  }
}

// ---------------------------------------------------------------- TM1637

const SEG_CHARS: Record<number, string> = {
  0x3f: '0', 0x06: '1', 0x5b: '2', 0x4f: '3', 0x66: '4', 0x6d: '5', 0x7d: '6', 0x07: '7', 0x7f: '8', 0x6f: '9',
  0x40: '-', 0x77: 'A', 0x7c: 'b', 0x39: 'C', 0x5e: 'd', 0x79: 'E', 0x71: 'F', 0x76: 'H', 0x38: 'L', 0x73: 'P', 0x3e: 'U', 0x00: ' ', 0x5c: 'o', 0x54: 'n', 0x50: 'r', 0x78: 't', 0x6e: 'y',
};

/** The characters for four segment patterns (with a dot after a digit when its top bit is set). */
export function segmentsText(d: number[]): string {
  let s = '';
  for (const b of d) {
    s += SEG_CHARS[b & 0x7f] ?? ' ';
    if (b & 0x80) s += '.';
  }
  return s;
}

/** Decodes TM1637 frames from the levels of CLK and DIO (high when released or driven high). */
export class Tm1637Decoder {
  clk = 1;
  dio = 1;
  bits = 0;
  cur = 0;
  bytes: number[] = [];
  started = false;
  digits = [0, 0, 0, 0];
  on = true;
  constructor(public onChange: (text: string) => void) {}

  level(which: 'clk' | 'dio', v: number) {
    v = v ? 1 : 0;
    if (which === 'dio') {
      if (this.clk && v !== this.dio) {
        if (!v) {
          // Start: DIO falls while CLK is high.
          this.started = true;
          this.bits = 0;
          this.cur = 0;
          this.bytes = [];
        } else if (this.started) {
          this.started = false;
          this.frame();
        }
      }
      this.dio = v;
      return;
    }
    if (v && !this.clk && this.started) {
      // A rising clock: a data bit (least significant first), then the acknowledge clock.
      if (this.bits < 8) {
        this.cur |= this.dio << this.bits;
        this.bits++;
      } else {
        this.bytes.push(this.cur);
        this.bits = 0;
        this.cur = 0;
      }
    }
    this.clk = v;
  }

  private frame() {
    const [cmd, ...data] = this.bytes;
    if (cmd === undefined) return;
    if ((cmd & 0xc0) === 0xc0) {
      let a = cmd & 0x03;
      for (const b of data) if (a < 4) this.digits[a++] = b;
      this.onChange(this.on ? segmentsText(this.digits) : '');
    } else if ((cmd & 0xc0) === 0x80) {
      const on = !!(cmd & 0x08);
      if (on !== this.on) {
        this.on = on;
        this.onChange(on ? segmentsText(this.digits) : '');
      }
    }
  }
}
