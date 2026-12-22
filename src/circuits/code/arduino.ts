// The Arduino runtime for simulated sketches: pins, timing, Serial, String, C strings, Wire and the
// libraries exhibits use most (Servo, Adafruit NeoPixel, LiquidCrystal I2C, TM1637Display, DHT,
// NewPing, ESP32 ledc). Outputs become operations for the core (which keeps the board's state for
// the simulator, or drives a real board in a live test); inputs come back from it. The scheduler
// runs the translated sketch in slices, sleeping through delay().
import { LcdDecoder, Tm1637Decoder, segmentsText, type Devices } from './devices';

export interface Inputs {
  din: Record<string, number>;
  ain: Record<string, number>;
  dev: Record<string, number>;
  msgs: string[];
}

export interface Io {
  send(op: Record<string, any>): void;
  inputs(): Inputs;
  /** Milliseconds since the sketch started. */
  now(): number;
}

// ---------------------------------------------------------------- values

/** A pointer into an array (arithmetic allowed). */
export class Ptr {
  constructor(public a: any[], public i: number) {}
  at(k: number) {
    return this.a[this.i + k] ?? 0;
  }
  put(k: number, v: any) {
    this.a[this.i + k] = v;
    return v;
  }
  add(n: number) {
    return new Ptr(this.a, this.i + n);
  }
  get() {
    return this.at(0);
  }
  set(v: any) {
    this.put(0, v);
  }
}

/** A reference to one variable or field (no arithmetic). */
export class Ref {
  constructor(public get: () => any, public set: (v: any) => void) {}
  at(k: number) {
    if (k) throw new Error('index past a single variable');
    return this.get();
  }
  put(k: number, v: any) {
    if (k) throw new Error('index past a single variable');
    this.set(v);
    return v;
  }
  add(n: number) {
    if (n) throw new Error('arithmetic on a pointer to a single variable');
    return this;
  }
}

/** Markers that keep a value's C type for printing: a char, a float. */
class Ch {
  constructor(public c: number) {}
}
class Fl {
  constructor(public f: number) {}
}

const N = (x: any): number => (x instanceof Ch ? x.c : x instanceof Fl ? x.f : typeof x === 'number' ? x : typeof x === 'boolean' ? +x : x instanceof Ptr || x instanceof Ref ? 0 : Number(x) || 0);

/** A C string (an array of codes ending in 0, a pointer into one, or a JS string) as text. */
export function cs(x: any): string {
  if (typeof x === 'string') return x;
  if (x instanceof Ptr) {
    let s = '';
    for (let i = x.i; i < x.a.length && x.a[i]; i++) s += String.fromCharCode(x.a[i]);
    return s;
  }
  if (Array.isArray(x)) {
    let s = '';
    for (let i = 0; i < x.length && x[i]; i++) s += String.fromCharCode(x[i]);
    return s;
  }
  if (x instanceof Ch) return String.fromCharCode(x.c);
  if (x instanceof Fl) return fmtFloat(x.f, 2);
  return String(x ?? '');
}

function fmtFloat(v: number, digits: number): string {
  if (Number.isNaN(v)) return 'nan';
  if (!Number.isFinite(v)) return v > 0 ? 'inf' : '-inf';
  return v.toFixed(Math.max(0, Math.min(10, digits)));
}

/** How Arduino prints a value: chars as characters, floats with 2 decimals, whole numbers in a base. */
export function show(x: any, fmt?: any): string {
  if (x instanceof Ch) return fmt === undefined ? String.fromCharCode(x.c) : Math.trunc(x.c).toString(N(fmt) || 10).toUpperCase();
  if (x instanceof Fl) return fmtFloat(x.f, fmt === undefined ? 2 : N(fmt));
  if (typeof x === 'number') {
    const base = fmt === undefined ? 10 : N(fmt);
    if (base === 10 || base < 2 || base > 36) return String(Math.trunc(x));
    return (x < 0 ? x >>> 0 : Math.trunc(x)).toString(base).toUpperCase();
  }
  return cs(x);
}

/** printf formatting (%d %i %u %ld %lu %x %X %o %c %s %f %e %g %%, widths, zero padding and precision). */
export function format(fmt: string, args: any[], floats = true): string {
  let ai = 0;
  return fmt.replace(/%([-+ 0#]*)(\d+|\*)?(?:\.(\d+|\*))?(hh|h|ll|l|z)?([diuxXocsfeEgG%])/g, (_m, flags: string, w: string | undefined, prec: string | undefined, _len, conv: string) => {
    if (conv === '%') return '%';
    let width = w === '*' ? N(args[ai++]) : w ? Number(w) : 0;
    const p = prec === '*' ? N(args[ai++]) : prec !== undefined ? Number(prec) : undefined;
    const a = args[ai++];
    let s: string;
    switch (conv) {
      case 'd':
      case 'i':
        s = String(Math.trunc(N(a)));
        break;
      case 'u':
        s = String(N(a) >>> 0);
        break;
      case 'x':
        s = (N(a) >>> 0).toString(16);
        break;
      case 'X':
        s = (N(a) >>> 0).toString(16).toUpperCase();
        break;
      case 'o':
        s = (N(a) >>> 0).toString(8);
        break;
      case 'c':
        s = String.fromCharCode(N(a));
        break;
      case 's':
        s = cs(a);
        if (p !== undefined) s = s.slice(0, p);
        break;
      default:
        if (!floats) {
          s = '?';
          break;
        }
        s = conv === 'e' || conv === 'E' ? N(a).toExponential(p ?? 6) : conv === 'g' || conv === 'G' ? String(+N(a).toPrecision(p || 6)) : N(a).toFixed(p ?? 6);
        if (conv === 'E' || conv === 'G') s = s.toUpperCase();
    }
    if (flags.includes('+') && /^[0-9]/.test(s) && 'difeEgG'.includes(conv)) s = '+' + s;
    if (s.length < width) {
      if (flags.includes('-')) s = s.padEnd(width);
      else if (flags.includes('0') && conv !== 's' && conv !== 'c') s = s.startsWith('-') ? '-' + s.slice(1).padStart(width - 1, '0') : s.padStart(width, '0');
      else s = s.padStart(width);
    }
    width = 0;
    return s;
  });
}

function writeC(dst: any, s: string) {
  const p = dst instanceof Ptr ? dst : new Ptr(dst, 0);
  for (let i = 0; i < s.length; i++) p.put(i, s.charCodeAt(i) & 255);
  p.put(s.length, 0);
  return p;
}

const NAMED: Record<string, number> = { Black: 0, White: 0xffffff, Red: 0xff0000, Green: 0x008000, Lime: 0x00ff00, Blue: 0x0000ff, Yellow: 0xffff00, Orange: 0xffa500, Purple: 0x800080, Cyan: 0x00ffff, Magenta: 0xff00ff, Pink: 0xffc0cb, Gold: 0xffd700 };

function hsv8(h: number, s: number, v: number): number {
  // Hue 0–65535 round the wheel, saturation and value 0–255 (like Adafruit's ColorHSV).
  const hh = ((h % 65536) + 65536) % 65536 / 65536 * 6;
  const c = (v / 255) * (s / 255), x = c * (1 - Math.abs((hh % 2) - 1)), m = v / 255 - c;
  const [r, g, b] = hh < 1 ? [c, x, 0] : hh < 2 ? [x, c, 0] : hh < 3 ? [0, c, x] : hh < 4 ? [0, x, c] : hh < 5 ? [x, 0, c] : [c, 0, x];
  return (Math.round((r + m) * 255) << 16) | (Math.round((g + m) * 255) << 8) | Math.round((b + m) * 255);
}

const SEG_DIGIT = [0x3f, 0x06, 0x5b, 0x4f, 0x66, 0x6d, 0x7d, 0x07, 0x7f, 0x6f];

// ---------------------------------------------------------------- the runtime

export class Runtime {
  /** Steps left in this slice (generated code yields when it runs out). */
  b = 5000;
  wakeAt = 0;
  /** Microseconds of short busy waits (bit-banging) not slept through. */
  vus = 0;
  private outLevel = new Map<number, number>();
  private modes = new Map<number, string>();
  private ids = new Map<number, string>();
  private ledc = new Map<number, { pin: number; bits: number }>();
  private pwmBits = 8;
  private adcBits: number;
  private lcds = new Map<number, LcdDecoder>();
  private lcdConfigured = new Set<number>();
  private segs = new Map<number, Tm1637Decoder>();
  private isrs: { pin: number; fn: () => Generator; mode: number; last: number }[] = [];
  private announced = new Set<string>();
  readonly floats: boolean;
  rx = '';
  Serial: SerialPort;
  Serial1: SerialPort;
  Serial2: SerialPort;
  Wire: TwoWire;

  constructor(public io: Io, public dev: Devices) {
    for (const p of dev.pins) if (!this.ids.has(p.num)) this.ids.set(p.num, p.id);
    this.adcBits = dev.board === 'esp32' ? 12 : 10;
    this.floats = !['uno', 'nano', 'mega'].includes(dev.board);
    this.Serial = new SerialPort(this);
    this.Serial1 = this.Serial;
    this.Serial2 = this.Serial;
    this.Wire = new TwoWire(this);
    for (const s of dev.seg) {
      const d = new Tm1637Decoder((text) => this.segText(s.clk, s.clkId, s.dio, text));
      this.segs.set(s.clk, d);
      this.segs.set(s.dio, d);
    }
  }

  // ------------------------------------------------------------ helpers the generated code uses

  i8 = (x: number) => (x << 24) >> 24;
  u8 = (x: number) => x & 255;
  i16 = (x: number) => (x << 16) >> 16;
  u16 = (x: number) => x & 65535;
  i32 = (x: number) => x | 0;
  u32 = (x: number) => x >>> 0;
  idiv = (a: number, b: number) => (b === 0 ? -1 : Math.trunc(a / b));
  imod = (a: number, b: number) => (b === 0 ? 0 : a % b);
  fmod = (a: number, b: number) => a % b;
  arr = (n: number, mk: () => any) => Array.from({ length: n }, mk);
  fill = (items: any[], n: number, mk: () => any) => {
    const a = items.slice(0, n);
    while (a.length < n) a.push(mk());
    return a;
  };
  copy = (a: any): any => (Array.isArray(a) ? a.map((x) => this.copy(x)) : a && typeof a.clone === 'function' ? a.clone() : a);
  chars = (s: string, n: number | null) => {
    const a = Array.from(s, (c) => c.charCodeAt(0) & 255);
    a.push(0);
    while (n !== null && a.length < n) a.push(0);
    return a;
  };
  P = (a: any, i: number) => (a instanceof Ptr ? a.add(i) : new Ptr(a, i));
  ref = (get: () => any, set: (v: any) => void) => new Ref(get, set);
  F = (o: any, k: string) => new Ref(() => o[k], (v) => (o[k] = v));
  val = (v: any) => {
    let x = v;
    return new Ref(() => x, (y) => (x = y));
  };
  peq = (a: any, b: any) => {
    if ((a === 0 || a === null) && (b === 0 || b === null)) return true;
    if (a === 0 || a === null || b === 0 || b === null) return false;
    if (a instanceof Ptr && b instanceof Ptr) return a.a === b.a && a.i === b.i;
    return a === b;
  };
  ch = (c: number) => new Ch(c);
  fl = (f: number) => new Fl(f);
  cs = (x: any) => cs(x);
  str = (v: any, tag: string) => (tag === 'c' ? String.fromCharCode(N(v)) : tag === 'f' ? fmtFloat(N(v), 2) : tag === 'i' || tag === 'u' ? String(Math.trunc(N(v))) : cs(v));
  cat = (a: string, b: string) => a + b;
  charAt = (s: string, i: number) => s.charCodeAt(i) || 0;
  setCharAt = (s: string, i: number, c: number) => (i < s.length ? s.slice(0, i) + String.fromCharCode(c) + s.slice(i + 1) : s);
  String = (x: any, b?: any) => {
    if (x instanceof Fl) return fmtFloat(x.f, b === undefined ? 2 : N(b));
    if (x instanceof Ch) return String.fromCharCode(x.c);
    if (typeof x === 'number') return b === undefined || N(b) === 10 ? String(Math.trunc(x)) : (x < 0 ? x >>> 0 : Math.trunc(x)).toString(N(b));
    return cs(x);
  };
  S = STRING_METHODS;
  *construct<T>(o: T, ctor: (o: T) => Generator): Generator<any, T> {
    yield* ctor(o);
    return o;
  }
  crgb = (r: any, g?: any, b?: any) => {
    if (r && typeof r === 'object' && 'r' in r) return { r: r.r, g: r.g, b: r.b };
    if (g === undefined) {
      const c = N(r);
      return { r: (c >> 16) & 255, g: (c >> 8) & 255, b: c & 255 };
    }
    return { r: N(r) & 255, g: N(g) & 255, b: N(b) & 255 };
  };
  crgbNamed = (n: string) => this.crgb(NAMED[n] ?? 0);
  chsv = (h: number, s: number, v: number) => this.crgb(hsv8(N(h) * 256, N(s), N(v)));
  crgbEq = (a: any, b: any) => a.r === b.r && a.g === b.g && a.b === b.b;
  NeoStatic = {
    Color: (r: any, g: any, b: any) => ((N(r) & 255) << 16) | ((N(g) & 255) << 8) | (N(b) & 255),
    ColorHSV: (h: any, s: any = 255, v: any = 255) => hsv8(N(h), N(s), N(v)),
    gamma32: (c: any) => {
      const g = (x: number) => Math.round(Math.pow(x / 255, 2.6) * 255);
      const n = N(c);
      return (g((n >> 16) & 255) << 16) | (g((n >> 8) & 255) << 8) | g(n & 255);
    },
    gamma8: (x: any) => Math.round(Math.pow(N(x) / 255, 2.6) * 255),
  };

  // ------------------------------------------------------------ pins

  id(pin: any): string | undefined {
    let n = N(pin);
    if (n === -1 && this.dev.led !== undefined) n = this.dev.led;
    return this.ids.get(n);
  }
  num(pin: any): number {
    const n = N(pin);
    return n === -1 && this.dev.led !== undefined ? this.dev.led : n;
  }
  private need(pin: any): string {
    const id = this.id(pin);
    if (!id) throw new Error(`pin ${N(pin)} does not exist on this board`);
    return id;
  }

  pinMode = (pin: any, mode: any) => {
    const n = this.num(pin), id = this.need(pin);
    const m = N(mode) === 1 ? 'out' : N(mode) === 2 ? 'pullup' : 'in';
    this.modes.set(n, m);
    this.feedSeg(n);
    this.io.send({ op: 'mode', pin: id, num: n, mode: m });
  };
  digitalWrite = (pin: any, v: any) => {
    const n = this.num(pin), id = this.need(pin);
    const on = N(v) ? 1 : 0;
    this.outLevel.set(n, on);
    if (this.modes.get(n) !== 'out' && this.segs.has(n)) {
      // Writing HIGH to an input turns its pull-up on (as on AVR): the line stays released.
    }
    this.feedSeg(n);
    if (this.segs.has(n)) return;
    this.io.send({ op: 'dw', pin: id, num: n, v: on });
  };
  digitalRead = (pin: any) => {
    const n = this.num(pin), id = this.need(pin);
    const i = this.io.inputs();
    if (this.modes.get(n) === 'out') return this.outLevel.get(n) ?? 0;
    return i.din[id] ?? (this.modes.get(n) === 'pullup' ? 1 : 0);
  };
  analogRead = (pin: any) => {
    let n = this.num(pin);
    let id = this.ids.get(n);
    // On AVR boards analogRead(0) means A0.
    if ((!id || !this.dev.pins.find((p) => p.num === n)?.adc) && ['uno', 'nano', 'mega'].includes(this.dev.board)) {
      const a = this.dev.pins.find((p) => p.id === `A${n}`);
      if (a) {
        n = a.num;
        id = a.id;
      }
    }
    if (!id) throw new Error(`pin ${N(pin)} does not exist on this board`);
    const raw = this.io.inputs().ain[id] ?? 0;
    return Math.round((raw / 1023) * ((1 << this.adcBits) - 1));
  };
  analogReadResolution = (bits: any) => void (this.adcBits = Math.max(8, Math.min(16, N(bits))));
  analogWriteResolution = (bits: any) => void (this.pwmBits = Math.max(1, Math.min(16, N(bits))));
  analogReference = () => {};
  analogSetAttenuation = () => {};
  analogReadMilliVolts = (pin: any) => Math.round((this.analogRead(pin) / ((1 << this.adcBits) - 1)) * this.dev.volts * 1000);
  analogWrite = (pin: any, v: any) => {
    const n = this.num(pin), id = this.need(pin);
    const max = (1 << this.pwmBits) - 1;
    const pct = Math.max(0, Math.min(100, (N(v) / max) * 100));
    if (this.dev.servo.includes(n) && this.modes.get(n) === 'servo') return;
    this.io.send({ op: 'pw', pin: id, num: n, v: pct });
  };
  touchRead = () => 60;
  ledcSetup = (ch: any, _f: any, bits: any) => void this.ledc.set(N(ch), { pin: -1, bits: N(bits) || 8 });
  ledcAttachPin = (pin: any, ch: any) => {
    const c = this.ledc.get(N(ch)) ?? { pin: -1, bits: 8 };
    c.pin = this.num(pin);
    this.ledc.set(N(ch), c);
  };
  ledcAttach = (pin: any, _f: any, bits: any) => void this.ledc.set(1000 + this.num(pin), { pin: this.num(pin), bits: N(bits) || 8 });
  ledcAttachChannel = (pin: any, _f: any, bits: any, ch: any) => void this.ledc.set(N(ch), { pin: this.num(pin), bits: N(bits) || 8 });
  ledcDetachPin = () => {};
  private ledcPin(chOrPin: any): { pin: number; bits: number } | undefined {
    return this.ledc.get(N(chOrPin)) ?? this.ledc.get(1000 + N(chOrPin));
  }
  ledcWrite = (chOrPin: any, duty: any) => {
    const c = this.ledcPin(chOrPin);
    if (!c || c.pin < 0) return;
    const id = this.need(c.pin);
    const pct = Math.max(0, Math.min(100, (N(duty) / ((1 << c.bits) - 1)) * 100));
    if (this.dev.servo.includes(c.pin)) {
      // 50 Hz servo pulses through ledc: duty to an angle.
      const us = (pct / 100) * 20000;
      this.io.send({ op: 'sv', pin: id, num: c.pin, v: Math.max(0, Math.min(180, ((us - 544) / (2400 - 544)) * 180)) });
      return;
    }
    this.io.send({ op: 'pw', pin: id, num: c.pin, v: pct });
  };
  ledcWriteTone = (chOrPin: any, f: any) => {
    const c = this.ledcPin(chOrPin);
    if (c && c.pin >= 0) this.tone(c.pin, f);
  };
  ledcRead = () => 0;
  tone = (pin: any, f: any, ms?: any) => {
    const n = this.num(pin);
    this.io.send({ op: 'tn', pin: this.need(pin), num: n, f: N(f), ms: ms === undefined ? 0 : N(ms) });
  };
  noTone = (pin: any) => this.io.send({ op: 'nt', pin: this.need(pin), num: this.num(pin) });
  *pulseIn(pin: any, level: any, timeout: any = 1000000): Generator<any, number> {
    const n = this.num(pin);
    const us = this.dev.us.find((u) => u.echo === n);
    if (us && N(level)) {
      this.announce(`us:${us.trigId}`, { op: 'us', pin: us.trigId, num: us.trig, echo: us.echo });
      const cm = this.io.inputs().dev[`us:${us.trigId}`];
      const t = cm === undefined ? 0 : Math.round(cm * 58.3);
      this.vus += t;
      return t > N(timeout) ? 0 : t;
    }
    yield* this.delay(Math.min(1000, N(timeout) / 1000));
    return 0;
  }
  pulseInLong = this.pulseIn;
  shiftOut = () => {};
  attachInterrupt = (n: any, fn: () => Generator, mode: any) => {
    let pin = N(n);
    if (['uno', 'nano'].includes(this.dev.board) && pin < 2) pin = pin === 0 ? 2 : 3;
    this.isrs = this.isrs.filter((x) => x.pin !== pin);
    this.isrs.push({ pin, fn, mode: N(mode), last: this.digitalRead(pin) });
  };
  detachInterrupt = (n: any) => void (this.isrs = this.isrs.filter((x) => x.pin !== N(n)));
  digitalPinToInterrupt = (p: any) => (['uno', 'nano'].includes(this.dev.board) ? (N(p) === 2 ? 0 : N(p) === 3 ? 1 : -1) : N(p));
  interrupts = () => {};
  noInterrupts = () => {};
  cli = () => {};
  sei = () => {};
  wdt_reset = () => {};
  wdt_enable = () => {};
  wdt_disable = () => {};

  /** Runs the interrupt handlers whose pins changed. */
  pollInterrupts() {
    for (const isr of this.isrs) {
      const v = this.digitalRead(isr.pin);
      const fire = v !== isr.last && (isr.mode === 1 || (isr.mode === 3 && v) || (isr.mode === 2 && !v) || (isr.mode === 0 && !v));
      isr.last = v;
      if (fire) for (const _ of isr.fn()) void _;
    }
  }

  // ------------------------------------------------------------ time

  now() {
    return this.io.now();
  }
  millis = () => Math.floor(this.io.now() + this.vus / 1000) >>> 0;
  micros = () => Math.floor(this.io.now() * 1000 + this.vus) >>> 0;
  *delay(ms: any): Generator<any, void> {
    const m = Math.max(0, N(ms));
    this.wakeAt = this.io.now() + m;
    yield 1;
  }
  *delayMicroseconds(us: any): Generator<any, void> {
    const u = Math.max(0, N(us));
    if (u >= 2000) {
      yield* this.delay(u / 1000);
      return;
    }
    this.vus += u;
  }
  *yield(): Generator<any, void> {
    yield 0;
  }

  // ------------------------------------------------------------ maths

  map = (x: any, a: any, b: any, c: any, d: any) => {
    const [X, A, B, C, D] = [x, a, b, c, d].map(N);
    return B === A ? C : Math.trunc(((X - A) * (D - C)) / (B - A)) + C;
  };
  constrain = (x: any, a: any, b: any) => Math.min(Math.max(N(x), N(a)), N(b));
  min = (a: any, b: any) => Math.min(N(a), N(b));
  max = (a: any, b: any) => Math.max(N(a), N(b));
  abs = (a: any) => Math.abs(N(a));
  sq = (a: any) => N(a) * N(a);
  sqrt = (a: any) => Math.sqrt(N(a));
  pow = (a: any, b: any) => Math.pow(N(a), N(b));
  sin = (a: any) => Math.sin(N(a));
  cos = (a: any) => Math.cos(N(a));
  tan = (a: any) => Math.tan(N(a));
  asin = (a: any) => Math.asin(N(a));
  acos = (a: any) => Math.acos(N(a));
  atan = (a: any) => Math.atan(N(a));
  atan2 = (a: any, b: any) => Math.atan2(N(a), N(b));
  exp = (a: any) => Math.exp(N(a));
  log = (a: any) => Math.log(N(a));
  log10 = (a: any) => Math.log10(N(a));
  floor = (a: any) => Math.floor(N(a));
  ceil = (a: any) => Math.ceil(N(a));
  round = (a: any) => Math.sign(N(a)) * Math.round(Math.abs(N(a)));
  lround = this.round;
  trunc = (a: any) => Math.trunc(N(a));
  fabs = (a: any) => Math.abs(N(a));
  fmin = this.min;
  fmax = this.max;
  isnan = (a: any) => (Number.isNaN(N(a)) ? 1 : 0);
  isinf = (a: any) => (!Number.isFinite(N(a)) && !Number.isNaN(N(a)) ? 1 : 0);
  radians = (a: any) => (N(a) * Math.PI) / 180;
  degrees = (a: any) => (N(a) * 180) / Math.PI;
  random = (a: any, b?: any) => {
    const [lo, hi] = b === undefined ? [0, N(a)] : [N(a), N(b)];
    return hi <= lo ? lo : lo + Math.floor(Math.random() * (hi - lo));
  };
  randomSeed = () => {};
  esp_random = () => (Math.random() * 4294967296) >>> 0;
  bitRead = (x: any, n: any) => (N(x) >>> N(n)) & 1;
  bitSet = () => {
    throw new Error('bitSet changes its first argument: write x |= (1 << n) instead');
  };
  bitClear = () => {
    throw new Error('bitClear changes its first argument: write x &= ~(1 << n) instead');
  };
  bitWrite = () => {
    throw new Error('bitWrite changes its first argument: write it with | and & instead');
  };
  bit = (n: any) => (1 << N(n)) >>> 0;
  lowByte = (x: any) => N(x) & 255;
  highByte = (x: any) => (N(x) >> 8) & 255;
  word = (h: any, l?: any) => (l === undefined ? N(h) & 65535 : ((N(h) & 255) << 8) | (N(l) & 255));

  // ------------------------------------------------------------ C strings

  strlen = (s: any) => cs(s).length;
  strcmp = (a: any, b: any) => {
    const x = cs(a), y = cs(b);
    return x < y ? -1 : x > y ? 1 : 0;
  };
  strncmp = (a: any, b: any, n: any) => this.strcmp(cs(a).slice(0, N(n)), cs(b).slice(0, N(n)));
  strcpy = (d: any, s: any) => writeC(d, cs(s));
  strncpy = (d: any, s: any, n: any) => writeC(d, cs(s).slice(0, N(n)));
  strcat = (d: any, s: any) => writeC(d, cs(d) + cs(s));
  strchr = (s: any, c: any) => {
    const t = cs(s), i = t.indexOf(String.fromCharCode(N(c)));
    return i < 0 ? 0 : s instanceof Ptr ? s.add(i) : new Ptr(Array.isArray(s) ? s : this.chars(t, null), i);
  };
  strstr = (s: any, f: any) => {
    const t = cs(s), i = t.indexOf(cs(f));
    return i < 0 ? 0 : s instanceof Ptr ? s.add(i) : new Ptr(Array.isArray(s) ? s : this.chars(t, null), i);
  };
  atoi = (s: any) => parseInt(cs(s), 10) || 0;
  atol = this.atoi;
  atof = (s: any) => parseFloat(cs(s)) || 0;
  sprintf = (d: any, f: any, ...a: any[]) => {
    const s = format(cs(f), a, this.floats);
    writeC(d, s);
    return s.length;
  };
  snprintf = (d: any, n: any, f: any, ...a: any[]) => {
    const s = format(cs(f), a, this.floats);
    writeC(d, s.slice(0, Math.max(0, N(n) - 1)));
    return s.length;
  };
  itoa = (v: any, d: any, base: any) => writeC(d, Math.trunc(N(v)).toString(N(base) || 10));
  dtostrf = (v: any, w: any, p: any, d: any) => writeC(d, fmtFloat(N(v), N(p)).padStart(N(w)));
  memset = (d: any, v: any, n: any) => {
    const p = d instanceof Ptr ? d : new Ptr(d, 0);
    for (let i = 0; i < N(n); i++) p.put(i, N(v) & 255);
  };
  memcpy = (d: any, s: any, n: any) => {
    const pd = d instanceof Ptr ? d : new Ptr(d, 0), ps = s instanceof Ptr ? s : new Ptr(s, 0);
    for (let i = 0; i < N(n); i++) pd.put(i, ps.at(i));
  };
  isDigit = (c: any) => (/[0-9]/.test(String.fromCharCode(N(c))) ? 1 : 0);
  isAlpha = (c: any) => (/[A-Za-z]/.test(String.fromCharCode(N(c))) ? 1 : 0);
  isSpace = (c: any) => (/\s/.test(String.fromCharCode(N(c))) ? 1 : 0);
  toupper = (c: any) => String.fromCharCode(N(c)).toUpperCase().charCodeAt(0);
  tolower = (c: any) => String.fromCharCode(N(c)).toLowerCase().charCodeAt(0);
  pgm_read_byte = (p: any) => (p instanceof Ptr || p instanceof Ref ? p.at(0) : N(p));
  pgm_read_word = this.pgm_read_byte;
  pgm_read_dword = this.pgm_read_byte;
  pgm_read_float = this.pgm_read_byte;

  /** Studio's generated DHT reader, answered from the sensor directly (q: 't' or 'h' as a char code). */
  dhtValue = (pin: any, q: any) => {
    const id = this.id(pin);
    const k = N(q) === 104 ? 'h' : 't';
    if (id) this.announce(`dht:${id}`, { op: 'dht', pin: id, num: this.num(pin), kind: this.dev.dht.find((d) => d.id === id)?.kind ?? 22 });
    return this.io.inputs().dev[`dht:${id}:${k}`] ?? (k === 'h' ? 50 : 22);
  };

  // ------------------------------------------------------------ devices

  /** Sends a device's set-up the first time it is used. */
  announce(key: string, op: Record<string, any>) {
    if (this.announced.has(key)) return;
    this.announced.add(key);
    this.io.send(op);
  }

  i2c(addr: number, bytes: number[]) {
    if (!this.dev.lcd.includes(addr)) return false;
    let d = this.lcds.get(addr);
    if (!d) {
      d = new LcdDecoder((lines) => lines.forEach((text, row) => this.io.send({ op: 'lcdtext', addr, row, text })));
      this.lcds.set(addr, d);
    }
    if (!this.lcdConfigured.has(addr)) {
      this.lcdConfigured.add(addr);
      this.io.send({ op: 'lcd', addr, sda: -1, scl: -1 });
    }
    for (const b of bytes) d.byte(b);
    return true;
  }

  private feedSeg(n: number) {
    const d = this.segs.get(n);
    if (!d) return;
    const s = this.dev.seg.find((x) => x.clk === n || x.dio === n)!;
    const level = this.modes.get(n) === 'out' ? this.outLevel.get(n) ?? 0 : 1;
    d.level(s.clk === n ? 'clk' : 'dio', level);
  }

  segText(clk: number, clkId: string, dio: number, text: string) {
    this.announce(`seg:${clkId}`, { op: 'seg', pin: clkId, num: clk, dio });
    this.io.send({ op: 'segtext', pin: clkId, num: clk, text });
  }

  make(name: string, args: any[]): any {
    switch (name) {
      case 'Servo':
        return new ServoObj(this);
      case 'Adafruit_NeoPixel':
        return new NeoPixel(this, N(args[0] ?? 0), args[1] === undefined ? -999 : N(args[1]));
      case 'LiquidCrystal_I2C':
        return new LcdObj(this, N(args[0] ?? 0x27));
      case 'TM1637Display':
        return new SegObj(this, N(args[0]), N(args[1]));
      case 'DHT':
        return new DhtObj(this, N(args[0]), N(args[1] ?? 22));
      case 'NewPing':
        return new PingObj(this, N(args[0]), N(args[1] ?? args[0]), N(args[2] ?? 500));
      case 'CRGB':
        return this.crgb(args[0] ?? 0, args[1], args[2]);
    }
    throw new Error(`${name} is not available in the simulator`);
  }
}

// ---------------------------------------------------------------- String methods

const T = (x: any) => (x instanceof Ch ? String.fromCharCode(x.c) : x instanceof Fl ? fmtFloat(x.f, 2) : typeof x === 'number' ? String(x) : cs(x));

const STRING_METHODS = {
  length: (s: string) => s.length,
  charAt: (s: string, i: any) => s.charCodeAt(N(i)) || 0,
  indexOf: (s: string, x: any, from?: any) => s.indexOf(T(x), from === undefined ? 0 : N(from)),
  lastIndexOf: (s: string, x: any, from?: any) => (from === undefined ? s.lastIndexOf(T(x)) : s.lastIndexOf(T(x), N(from))),
  substring: (s: string, a: any, b?: any) => (b === undefined ? s.substring(N(a)) : s.substring(N(a), N(b))),
  toInt: (s: string) => parseInt(s.trim(), 10) || 0,
  toFloat: (s: string) => parseFloat(s.trim()) || 0,
  toDouble: (s: string) => parseFloat(s.trim()) || 0,
  equals: (s: string, x: any) => (s === T(x) ? 1 : 0),
  equalsIgnoreCase: (s: string, x: any) => (s.toLowerCase() === T(x).toLowerCase() ? 1 : 0),
  startsWith: (s: string, x: any, off?: any) => (s.startsWith(T(x), off === undefined ? 0 : N(off)) ? 1 : 0),
  endsWith: (s: string, x: any) => (s.endsWith(T(x)) ? 1 : 0),
  compareTo: (s: string, x: any) => (s < T(x) ? -1 : s > T(x) ? 1 : 0),
  isEmpty: (s: string) => (s.length ? 0 : 1),
  c_str: (s: string) => s,
  trim: (s: string) => s.trim(),
  toUpperCase: (s: string) => s.toUpperCase(),
  toLowerCase: (s: string) => s.toLowerCase(),
  remove: (s: string, i: any, n?: any) => (n === undefined ? s.slice(0, N(i)) : s.slice(0, N(i)) + s.slice(N(i) + N(n))),
  replace: (s: string, a: any, b: any) => s.split(T(a)).join(T(b)),
  concat: (s: string, x: any) => s + T(x),
  setCharAt: (s: string, i: any, c: any) => (N(i) < s.length ? s.slice(0, N(i)) + String.fromCharCode(N(c)) + s.slice(N(i) + 1) : s),
  toCharArray: (s: string, buf: any, n: any) => void writeC(buf, s.slice(0, Math.max(0, N(n) - 1))),
  getBytes: (s: string, buf: any, n: any) => void writeC(buf, s.slice(0, Math.max(0, N(n) - 1))),
};

// ---------------------------------------------------------------- Serial and Wire

class SerialPort {
  private line = '';
  private timeout = 1000;
  constructor(private rt: Runtime) {}
  begin() {}
  end() {}
  setTimeout(ms: any) {
    this.timeout = N(ms);
  }
  flush() {}
  availableForWrite() {
    return 64;
  }
  private out(text: string) {
    for (const c of text) {
      if (c === '\n') {
        const l = this.line.replace(/\r$/, '');
        this.line = '';
        if (l.startsWith('@')) {
          const sp = l.indexOf(' ');
          const name = sp < 0 ? l.slice(1) : l.slice(1, sp);
          const raw = sp < 0 ? '1' : l.slice(sp + 1).trim();
          this.rt.io.send({ op: 'emit', name, value: raw !== '' && !isNaN(Number(raw)) ? Number(raw) : raw });
        } else this.rt.io.send({ op: 'print', text: l });
      } else if (this.line.length < 400) this.line += c;
    }
  }
  print(x: any = '', fmt?: any) {
    const s = show(x, fmt);
    this.out(s);
    return s.length;
  }
  println(x: any = '', fmt?: any) {
    const s = show(x, fmt) + '\n';
    this.out(s);
    return s.length;
  }
  printf(f: any, ...a: any[]) {
    const s = format(cs(f), a, true);
    this.out(s);
    return s.length;
  }
  write(x: any) {
    if (typeof x === 'number' || x instanceof Ch) this.out(String.fromCharCode(N(x)));
    else this.out(cs(x));
    return 1;
  }
  private pull() {
    const msgs = this.rt.io.inputs().msgs;
    while (msgs.length) this.rt.rx += msgs.shift() + '\n';
  }
  available() {
    this.pull();
    return this.rt.rx.length;
  }
  read() {
    this.pull();
    if (!this.rt.rx) return -1;
    const c = this.rt.rx.charCodeAt(0);
    this.rt.rx = this.rt.rx.slice(1);
    return c;
  }
  peek() {
    this.pull();
    return this.rt.rx ? this.rt.rx.charCodeAt(0) : -1;
  }
  *readStringUntil(c: any): Generator<any, string> {
    const ch = T(c);
    const end = this.rt.now() + this.timeout;
    for (;;) {
      this.pull();
      const i = this.rt.rx.indexOf(ch);
      if (i >= 0) {
        const s = this.rt.rx.slice(0, i);
        this.rt.rx = this.rt.rx.slice(i + 1);
        return s;
      }
      if (this.rt.now() >= end) {
        const s = this.rt.rx;
        this.rt.rx = '';
        return s;
      }
      yield* this.rt.delay(10);
    }
  }
  *readString(): Generator<any, string> {
    yield* this.rt.delay(Math.min(this.timeout, 50));
    this.pull();
    const s = this.rt.rx;
    this.rt.rx = '';
    return s;
  }
  *parseInt(): Generator<any, number> {
    const s = yield* this.readStringUntil('\n');
    return parseInt(s, 10) || 0;
  }
  *parseFloat(): Generator<any, number> {
    const s = yield* this.readStringUntil('\n');
    return parseFloat(s) || 0;
  }
}

class TwoWire {
  private addr = 0;
  private buf: number[] = [];
  constructor(private rt: Runtime) {}
  begin() {}
  setClock() {}
  beginTransmission(a: any) {
    this.addr = N(a);
    this.buf = [];
  }
  write(x: any) {
    if (typeof x === 'string') for (const c of x) this.buf.push(c.charCodeAt(0) & 255);
    else this.buf.push(N(x) & 255);
    return 1;
  }
  endTransmission() {
    return this.rt.i2c(this.addr, this.buf) ? 0 : 2;
  }
  requestFrom() {
    return 0;
  }
  available() {
    return 0;
  }
  read() {
    return -1;
  }
}

// ---------------------------------------------------------------- libraries

class ServoObj {
  pin = -1;
  angle = 90;
  constructor(private rt: Runtime) {}
  attach(pin: any) {
    this.pin = this.rt.num(pin);
    this.rt.io.send({ op: 'mode', pin: this.rt.id(pin), num: this.pin, mode: 'servo' });
    return 1;
  }
  write(v: any) {
    const x = N(v);
    this.angle = Math.max(0, Math.min(180, x < 200 ? x : ((x - 544) / (2400 - 544)) * 180));
    if (this.pin >= 0) this.rt.io.send({ op: 'sv', pin: this.rt.id(this.pin), num: this.pin, v: Math.round(this.angle) });
  }
  writeMicroseconds(us: any) {
    this.write(Math.max(544, N(us)));
  }
  read() {
    return Math.round(this.angle);
  }
  attached() {
    return this.pin >= 0 ? 1 : 0;
  }
  detach() {
    if (this.pin >= 0) this.rt.io.send({ op: 'mode', pin: this.rt.id(this.pin), num: this.pin, mode: 'in' });
    this.pin = -1;
  }
  setPeriodHertz() {}
}

class NeoPixel {
  px: number[];
  bright = 255;
  constructor(private rt: Runtime, n: number, public pin: number) {
    this.px = new Array(Math.max(0, n)).fill(0);
  }
  begin() {
    if (this.pin === -999) return;
    const id = this.rt.id(this.pin);
    if (id) this.rt.io.send({ op: 'neo', pin: id, num: this.rt.num(this.pin), count: this.px.length });
  }
  setPin(p: any) {
    this.pin = N(p);
  }
  updateLength(n: any) {
    this.px = new Array(Math.max(0, N(n))).fill(0);
  }
  numPixels() {
    return this.px.length;
  }
  setPixelColor(i: any, r: any, g?: any, b?: any) {
    const k = N(i);
    if (k < 0 || k >= this.px.length) return;
    this.px[k] = g === undefined ? N(r) & 0xffffff : ((N(r) & 255) << 16) | ((N(g) & 255) << 8) | (N(b) & 255);
  }
  getPixelColor(i: any) {
    return this.px[N(i)] ?? 0;
  }
  at(i: number) {
    return this.getPixelColor(i);
  }
  put(i: number, c: any) {
    this.setPixelColor(i, c);
    return c;
  }
  fill(c: any = 0, first: any = 0, count: any = 0) {
    const n = N(count) || this.px.length - N(first);
    for (let i = N(first); i < Math.min(this.px.length, N(first) + n); i++) this.px[i] = N(c) & 0xffffff;
  }
  clear() {
    this.px.fill(0);
  }
  setBrightness(b: any) {
    this.bright = Math.max(0, Math.min(255, N(b)));
  }
  getBrightness() {
    return this.bright;
  }
  canShow() {
    return 1;
  }
  show() {
    const id = this.rt.id(this.pin);
    if (!id) return;
    const k = this.bright / 255;
    const px = this.px.map((c) => (Math.round(((c >> 16) & 255) * k) << 16) | (Math.round(((c >> 8) & 255) * k) << 8) | Math.round((c & 255) * k));
    this.rt.io.send({ op: 'show', pin: id, num: this.rt.num(this.pin), px });
  }
  Color(r: any, g: any, b: any) {
    return this.rt.NeoStatic.Color(r, g, b);
  }
  ColorHSV(h: any, s?: any, v?: any) {
    return this.rt.NeoStatic.ColorHSV(h, s, v);
  }
  gamma32(c: any) {
    return this.rt.NeoStatic.gamma32(c);
  }
  gamma8(x: any) {
    return this.rt.NeoStatic.gamma8(x);
  }
  rainbow(first: any = 0, reps: any = 1, sat: any = 255, bri: any = 255) {
    const n = this.px.length || 1;
    for (let i = 0; i < this.px.length; i++) this.px[i] = hsv8(N(first) + Math.floor((i * 65536 * N(reps)) / n), N(sat), N(bri));
  }
}

class LcdObj {
  rows = [' '.repeat(16), ' '.repeat(16)];
  col = 0;
  row = 0;
  on = true;
  constructor(private rt: Runtime, public addr: number) {}
  private send() {
    this.rows.forEach((r, i) => this.rt.io.send({ op: 'lcdtext', addr: this.addr, row: i, text: this.on ? r.replace(/\s+$/, '') : '' }));
  }
  init() {
    this.rt.announce(`lcd:${this.addr}`, { op: 'lcd', addr: this.addr, sda: -1, scl: -1 });
  }
  begin() {
    this.init();
  }
  backlight() {}
  noBacklight() {}
  display() {
    this.on = true;
    this.send();
  }
  noDisplay() {
    this.on = false;
    this.send();
  }
  cursor() {}
  noCursor() {}
  blink() {}
  noBlink() {}
  createChar() {}
  clear() {
    this.rows = [' '.repeat(16), ' '.repeat(16)];
    this.col = this.row = 0;
    this.rt.io.send({ op: 'lcdclear', addr: this.addr });
  }
  home() {
    this.col = this.row = 0;
  }
  setCursor(c: any, r: any) {
    this.col = Math.max(0, N(c));
    this.row = Math.max(0, Math.min(1, N(r)));
  }
  print(x: any, fmt?: any) {
    const s = show(x, fmt);
    for (const ch of s) this.put(ch);
    this.send();
    return s.length;
  }
  write(c: any) {
    this.put(String.fromCharCode(N(c)));
    this.send();
    return 1;
  }
  private put(ch: string) {
    if (this.col < 16) {
      const r = this.rows[this.row];
      this.rows[this.row] = r.slice(0, this.col) + ch + r.slice(this.col + 1);
    }
    this.col++;
  }
}

class SegObj {
  digits = [0, 0, 0, 0];
  on = true;
  id: string;
  constructor(private rt: Runtime, public clk: number, public dio: number) {
    this.id = rt.id(clk) ?? '';
    if (this.id) rt.announce(`seg:${this.id}`, { op: 'seg', pin: this.id, num: rt.num(clk), dio: rt.num(dio) });
  }
  private send() {
    if (this.id) this.rt.io.send({ op: 'segtext', pin: this.id, num: this.rt.num(this.clk), text: this.on ? segmentsText(this.digits) : '' });
  }
  setBrightness(_b: any, on: any = 1) {
    this.on = !!N(on);
    this.send();
  }
  clear() {
    this.digits = [0, 0, 0, 0];
    this.send();
  }
  encodeDigit(d: any) {
    return SEG_DIGIT[N(d) & 15] ?? 0;
  }
  setSegments(segs: any, length: any = 4, pos: any = 0) {
    const p = segs instanceof Ptr ? segs : new Ptr(segs, 0);
    for (let i = 0; i < N(length) && N(pos) + i < 4; i++) this.digits[N(pos) + i] = p.at(i) & 255;
    this.send();
  }
  showNumberDec(num: any, lead: any = 0, length: any = 4, pos: any = 0) {
    this.showNumberDecEx(num, 0, lead, length, pos);
  }
  showNumberDecEx(num: any, dots: any = 0, lead: any = 0, length: any = 4, pos: any = 0) {
    const n = Math.trunc(N(num)), len = N(length);
    let s = String(Math.abs(n));
    if (N(lead)) s = s.padStart(len - (n < 0 ? 1 : 0), '0');
    if (n < 0) s = '-' + s;
    s = s.slice(-len).padStart(len, ' ');
    for (let i = 0; i < len && N(pos) + i < 4; i++) {
      const c = s[i];
      this.digits[N(pos) + i] = (c === '-' ? 0x40 : c === ' ' ? 0 : SEG_DIGIT[+c]) | (N(dots) & (0x80 >> i) ? 0x80 : 0);
    }
    this.send();
  }
}

class DhtObj {
  id: string;
  constructor(private rt: Runtime, public pin: number, public kind: number) {
    this.id = rt.id(pin) ?? '';
  }
  begin() {
    if (this.id) this.rt.announce(`dht:${this.id}`, { op: 'dht', pin: this.id, num: this.rt.num(this.pin), kind: this.kind === 11 ? 11 : 22 });
  }
  readTemperature(f: any = 0) {
    this.begin();
    const c = this.rt.io.inputs().dev[`dht:${this.id}:t`];
    if (c === undefined) return NaN;
    return N(f) ? c * 1.8 + 32 : c;
  }
  readHumidity() {
    this.begin();
    return this.rt.io.inputs().dev[`dht:${this.id}:h`] ?? NaN;
  }
  computeHeatIndex(t: any, h: any, f: any = 1) {
    const T = N(f) ? N(t) : N(t) * 1.8 + 32;
    const H = N(h);
    let hi = 0.5 * (T + 61 + (T - 68) * 1.2 + H * 0.094);
    if (hi > 79) hi = -42.379 + 2.04901523 * T + 10.14333127 * H - 0.22475541 * T * H - 0.00683783 * T * T - 0.05481717 * H * H + 0.00122874 * T * T * H + 0.00085282 * T * H * H - 0.00000199 * T * T * H * H;
    return N(f) ? hi : (hi - 32) / 1.8;
  }
}

class PingObj {
  id: string;
  constructor(private rt: Runtime, public trig: number, public echo: number, public max: number) {
    this.id = rt.id(trig) ?? '';
    if (this.id) rt.announce(`us:${this.id}`, { op: 'us', pin: this.id, num: rt.num(trig), echo: rt.num(echo) });
  }
  ping_cm() {
    const cm = this.rt.io.inputs().dev[`us:${this.id}`];
    return cm === undefined || cm > this.max ? 0 : Math.round(cm);
  }
  ping_in() {
    return Math.round(this.ping_cm() / 2.54);
  }
  ping() {
    return Math.round(this.ping_cm() * 57);
  }
  ping_median() {
    return this.ping();
  }
}

// ---------------------------------------------------------------- the scheduler

export interface SketchStatus {
  state: 'running' | 'sleeping' | 'done' | 'error';
  error?: string;
}

/** Runs a translated sketch in slices: until it sleeps (delay), or for a few milliseconds at most. */
export class Sketch {
  rt: Runtime;
  private gen: Generator<any, void>;
  status: SketchStatus = { state: 'running' };

  constructor(js: string, io: Io, dev: Devices, private lineMap: number[] = []) {
    this.rt = new Runtime(io, dev);
    const make = new Function('R', js) as (R: Runtime) => { init: () => Generator; setup: (() => Generator) | null; loop: (() => Generator) | null };
    const prog = make(this.rt);
    const rt = this.rt;
    this.gen = (function* () {
      yield* prog.init();
      if (prog.setup) yield* prog.setup();
      if (!prog.loop) return;
      for (;;) {
        yield* prog.loop();
        if (--rt.b < 0) yield 0;
      }
    })() as Generator<any, void>;
  }

  /** Runs for up to `ms` milliseconds of real time; returns the status. */
  slice(ms = 6): SketchStatus {
    if (this.status.state === 'done' || this.status.state === 'error') return this.status;
    if (this.rt.wakeAt > this.rt.now()) {
      this.status = { state: 'sleeping' };
      return this.status;
    }
    const end = performance.now() + ms;
    try {
      this.rt.pollInterrupts();
      do {
        this.rt.b = 5000;
        const r = this.gen.next();
        if (r.done) {
          this.status = { state: 'done' };
          return this.status;
        }
        if (r.value === 1) {
          this.status = { state: 'sleeping' };
          return this.status;
        }
        this.rt.pollInterrupts();
      } while (performance.now() < end);
      this.status = { state: 'running' };
    } catch (e) {
      this.status = { state: 'error', error: this.describe(e) };
    }
    return this.status;
  }

  private describe(e: unknown): string {
    const msg = e instanceof Error ? e.message : String(e);
    const stack = e instanceof Error ? e.stack ?? '' : '';
    const m = /<anonymous>:(\d+)/.exec(stack) ?? /anonymous[^:]*:(\d+)/.exec(stack);
    const line = m ? this.lineMap[Number(m[1]) - 3] : undefined;
    return line ? `line ${line}: ${msg}` : msg;
  }
}
