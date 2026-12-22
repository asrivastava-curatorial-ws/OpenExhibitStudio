// Turns a circuit program written with parts ("turn LED1 on", "when BUTTON1 is pressed") into a
// program over board pins, using the wiring to find which pin each part is on. The result runs in
// the core (simulator, live test, Raspberry Pi GPIO) and is what the Arduino and MicroPython code
// generators print. See README.md in this folder for both languages.
import type { Circuit, CircuitPart, CExpr, CStmt, CTrigger } from '../shared/model';
import { BOARDS, type BoardDef, type BoardPin } from './boards';
import { controlOf, netlist, sourceOf, type Netlist, type Src } from './netlist';
import { BUILTIN_LED, NOTES, PARTS } from './parts';

export interface LPin {
  /** Board pin id (D9, GPIO17, GP15, LED). */
  id: string;
  /** Arduino pin number or GPIO number; 255 is the on-board LED where it has no number. */
  num: number;
  part: string;
  role: string;
}

export type LExpr = number | string | { op: string; [k: string]: any };
export type LStmt = { op: string; [k: string]: any };

export interface LProgram {
  v: 1;
  board: string;
  volts: number;
  pins: Record<string, LPin>;
  config: { op: string; [k: string]: any }[];
  vars: { name: string; value: number | string }[];
  scripts: { name: string; on: { on: string; [k: string]: any }; body: LStmt[] }[];
  /** For comments in generated code. */
  parts: { name: string; label: string; pins: string }[];
}

export interface Issue {
  level: 'error' | 'warn' | 'info';
  text: string;
  part?: string;
}

export interface Lowered {
  program: LProgram;
  issues: Issue[];
  /** Parts (and the on-board LED) the program uses. */
  used: string[];
}

type Binding = Record<string, any> | null;

const PRESS_DEBOUNCE: Record<string, number> = { button: 25, switch: 25, joystick: 25, touch: 0, pir: 0 };
const STEP: Record<string, number> = { temperature: 0.5, humidity: 1, distance: 2, x: 4, y: 4 };

export function lower(c: Circuit): Lowered {
  return new Lowerer(c).run();
}

class Lowerer {
  board: BoardDef;
  nl: Netlist;
  issues: Issue[] = [];
  pins: Record<string, LPin> = {};
  config: { op: string; [k: string]: any }[] = [];
  bindings = new Map<string, Binding>();
  usesLevel = new Set<string>();
  hidden = new Map<string, number | string>();

  constructor(public c: Circuit) {
    this.board = BOARDS[c.board];
    this.nl = netlist(c);
  }

  run(): Lowered {
    const ast = this.c.program.ast ?? { vars: [], scripts: [] };
    scan(ast.scripts.flatMap((s) => s.body), (s) => {
      if (s.op === 'level' && s.part) this.usesLevel.add(s.part);
    });
    const scripts: LProgram['scripts'] = [];
    ast.scripts.forEach((s, i) => {
      const on = this.trigger(s.on);
      if (!on) return;
      scripts.push({ name: scriptName(s.on, i, this.c), on, body: this.block(s.body) });
    });
    const vars = [...ast.vars.map((v) => ({ name: v.name, value: v.value })), ...[...this.hidden].map(([name, value]) => ({ name, value }))];
    const parts = this.c.parts
      .filter((p) => this.bindings.has(p.id))
      .map((p) => ({ name: p.name, label: `${PARTS[p.type]?.label ?? p.type}${p.props.color ? `, ${p.props.color}` : ''}`, pins: Object.values(this.pins).filter((q) => q.part === p.name).map((q) => { const label = this.board.pins.find((b) => b.id === q.id)?.label ?? q.id; return `${q.role && q.role !== label ? q.role + ' ' : ''}${label}`; }).join(', ') }));
    if (this.bindings.has(BUILTIN_LED)) parts.unshift({ name: 'LED_BUILTIN', label: 'on-board LED', pins: this.board.led ?? '' });
    return { program: { v: 1, board: this.c.board, volts: this.board.volts, pins: this.pins, config: this.config, vars, scripts, parts }, issues: this.issues, used: [...this.bindings.keys()] };
  }

  // ------------------------------------------------------------ parts and pins

  part(id: string): CircuitPart | undefined {
    return this.c.parts.find((p) => p.id === id);
  }

  issue(level: Issue['level'], text: string, part?: string): void {
    if (!this.issues.some((i) => i.text === text)) this.issues.push({ level, text, part });
  }

  sym(part: CircuitPart | null, role: string, pin: BoardPin | { id: string; num: number }): string {
    const base = part ? part.name.replace(/[^A-Za-z0-9_]/g, '_').toUpperCase() : 'LED_BUILTIN';
    const name = role ? `${base}_${role}` : base;
    this.pins[name] = { id: pin.id, num: 'num' in pin && pin.num !== undefined ? pin.num : 255, part: part?.name ?? 'LED_BUILTIN', role };
    return name;
  }

  conf(op: string, args: Record<string, any>): void {
    const key = JSON.stringify({ op, ...args });
    if (!this.config.some((c) => JSON.stringify(c) === key)) this.config.push({ op, ...args });
  }

  /** The board pin a part's pin reaches, or an issue. */
  io(p: CircuitPart, pin: string, what: string, need: { adc?: boolean; pwm?: boolean; out?: boolean } = {}): BoardPin | null {
    const s = sourceOf(this.nl, p.id, pin);
    if (s.kind !== 'io') {
      this.issue('error', `${p.name}: wire its ${what} to a pin on the board`, p.id);
      return null;
    }
    if (s.tied) this.issue('error', `${p.name}: pin ${s.pin.label} is also wired straight to ${what === 'GND' ? 'GND' : 'power'}: that is a short circuit`, p.id);
    if (need.adc && !s.pin.adc) {
      const adc = this.board.pins.filter((q) => q.adc);
      if (this.c.board === 'expeyes') this.issue('error', `${p.name}: on ExpEYES, read voltages with the ExpEYES blocks (“voltage on A1” …)`, p.id);
      else this.issue('error', adc.length ? `${p.name}: ${s.pin.label} cannot read analogue values; use ${adc.slice(0, 3).map((q) => q.label).join(', ')}…` : `${p.name}: ${this.board.name} has no analogue inputs (use an Arduino, ESP32 or Pico)`, p.id);
    }
    if (need.out && s.pin.inOnly) this.issue('error', `${p.name}: ${s.pin.label} can only be an input`, p.id);
    if (s.pin.caution) this.issue('warn', `${p.name}: ${s.pin.caution}`, p.id);
    return s.pin;
  }

  rail(p: CircuitPart, pin: string): Src {
    return sourceOf(this.nl, p.id, pin);
  }

  /** Power pins of a module: both must reach the supply. */
  powered(p: CircuitPart): void {
    const def = PARTS[p.type];
    if (!def.power) return;
    const v = this.rail(p, def.power.vcc);
    const g = this.rail(p, def.power.gnd);
    if (v.kind !== 'vcc') this.issue('error', `${p.name}: connect its ${def.pins.find((q) => q.id === def.power!.vcc)?.label ?? 'VCC'} pin to ${def.power.min > 4 ? '5V' : 'the board’s 5V or 3V3'}`, p.id);
    else if (v.volts < def.power.min) this.issue('warn', `${p.name} needs ${def.power.min} V or more; it is on ${v.volts} V`, p.id);
    if (g.kind !== 'gnd') this.issue('error', `${p.name}: connect its GND pin to GND`, p.id);
  }

  bind(id: string): Binding {
    if (this.bindings.has(id)) return this.bindings.get(id)!;
    const b = this.bindNew(id);
    this.bindings.set(id, b);
    return b;
  }

  bindNew(id: string): Binding {
    if (id === BUILTIN_LED) {
      if (!this.board.led) {
        this.issue('error', `${this.board.name} has no on-board LED that programs can use`);
        return null;
      }
      const bp = this.board.pins.find((q) => q.id === this.board.led) ?? { id: this.board.led, num: 255 };
      const pin = this.sym(null, '', { id: bp.id, num: this.board.led === 'LED' ? 255 : (bp as BoardPin).num ?? 255 });
      this.conf('out', { pin });
      return { type: 'led', pin, low: !!this.board.ledActiveLow, pwm: (bp as BoardPin).pwm ?? false };
    }
    const p = this.part(id);
    if (!p) {
      this.issue('error', 'A program block uses a part that is no longer in the circuit');
      return null;
    }
    const def = PARTS[p.type];
    this.powered(p);
    switch (p.type) {
      case 'led': {
        const a = this.rail(p, 'A');
        const k = this.rail(p, 'K');
        if (a.kind === 'io' && (k.kind === 'gnd' || k.kind === 'none')) {
          if (k.kind === 'none') this.issue('error', `${p.name}: connect its short leg (−) to GND`, p.id);
          if (!a.via.length && k.kind === 'gnd' && !k.via.length) this.issue('warn', `${p.name} has no resistor: add 220 Ω (100 Ω on 3.3 V boards) or it may burn out`, p.id);
          const pin = this.sym(p, '', this.io(p, 'A', 'long leg (+)', { out: true })!);
          this.conf(this.usesLevel.has(id) && a.pin.pwm ? 'pwm' : 'out', { pin });
          if (this.usesLevel.has(id) && !a.pin.pwm) this.issue('warn', `${p.name}: ${a.pin.label} has no PWM, so brightness is only on or off`, p.id);
          return { type: 'led', pin, low: false, pwm: !!a.pin.pwm };
        }
        if (k.kind === 'io' && a.kind === 'vcc') {
          const pin = this.sym(p, '', this.io(p, 'K', 'short leg (−)', { out: true })!);
          this.conf(this.usesLevel.has(id) && k.pin.pwm ? 'pwm' : 'out', { pin });
          return { type: 'led', pin, low: true, pwm: !!k.pin.pwm };
        }
        if (a.kind === 'gnd' && k.kind === 'io') this.issue('error', `${p.name} is the wrong way round: the long leg (+) goes towards the pin`, p.id);
        else if (a.kind !== 'io' && k.kind !== 'io') this.issue('error', `${p.name}: wire its long leg (+) to a pin (through a resistor)`, p.id);
        else this.issue('error', `${p.name}: one leg to a pin, the other to GND`, p.id);
        return null;
      }
      case 'rgbled': {
        const anode = p.props.common === 'anode';
        const com = this.rail(p, 'K');
        if (com.kind !== (anode ? 'vcc' : 'gnd')) this.issue('error', `${p.name}: connect its common (longest) leg to ${anode ? '5V/3V3' : 'GND'}`, p.id);
        const ch: Record<string, string> = {};
        let pwm = true;
        for (const c of ['R', 'G', 'B']) {
          const bp = this.io(p, c, `${c === 'R' ? 'red' : c === 'G' ? 'green' : 'blue'} leg`, { out: true });
          if (!bp) return null;
          pwm &&= !!bp.pwm;
          ch[c] = this.sym(p, c, bp);
          this.conf(bp.pwm ? 'pwm' : 'out', { pin: ch[c] });
          const via = this.rail(p, c);
          if (via.kind === 'io' && !via.via.length) this.issue('warn', `${p.name}: put a resistor on its ${c === 'R' ? 'red' : c === 'G' ? 'green' : 'blue'} leg`, p.id);
        }
        if (!pwm) this.issue('warn', `${p.name}: some colour legs are on pins without PWM, so colours are only full on or off`, p.id);
        return { type: 'rgb', ...ch, low: anode, pwm };
      }
      case 'neopixel': {
        const bp = this.io(p, 'DIN', 'DIN (data)', { out: true });
        if (!bp) return null;
        if (this.c.board === 'rpi' && bp.num !== 10) this.issue('error', `${p.name}: on a Raspberry Pi the data wire goes to GPIO10 (pin 19)`, p.id);
        if ((Number(p.props.count) || 8) > 8) this.issue('info', `${p.name}: more than 8 pixels at full brightness need their own 5 V supply`, p.id);
        const pin = this.sym(p, '', bp);
        this.conf('neo', { pin, count: Number(p.props.count) || 8 });
        return { type: 'neo', pin };
      }
      case 'buzzer': {
        const bp = this.io(p, 'P', '+ leg', { out: true });
        if (!bp) return null;
        if (this.rail(p, 'N').kind !== 'gnd') this.issue('error', `${p.name}: connect its − leg to GND`, p.id);
        const pin = this.sym(p, '', bp);
        this.conf('tone', { pin });
        return { type: 'buzzer', pin };
      }
      case 'servo': {
        const bp = this.io(p, 'SIG', 'signal (orange) wire', { out: true });
        if (!bp) return null;
        if (['uno', 'nano'].includes(this.c.board) && bp.num !== 9 && bp.num !== 10) this.issue('info', `${p.name}: servos turn off PWM on D9 and D10 of this board`, p.id);
        const pin = this.sym(p, '', bp);
        this.conf('servo', { pin });
        return { type: 'servo', pin };
      }
      case 'relay': {
        const bp = this.io(p, 'IN', 'IN pin', { out: true });
        if (!bp) return null;
        const pin = this.sym(p, '', bp);
        this.conf('out', { pin });
        return { type: 'relay', pin, low: p.props.active === 'low' };
      }
      case 'motor': {
        const a = this.io(p, 'IN1', 'IN1', { out: true });
        const b = this.io(p, 'IN2', 'IN2', { out: true });
        if (!a || !b) return null;
        const in1 = this.sym(p, 'IN1', a);
        const in2 = this.sym(p, 'IN2', b);
        this.conf(a.pwm ? 'pwm' : 'out', { pin: in1 });
        this.conf(b.pwm ? 'pwm' : 'out', { pin: in2 });
        if (!a.pwm || !b.pwm) this.issue('warn', `${p.name}: put IN1 and IN2 on PWM pins to control the speed`, p.id);
        return { type: 'motor', in1, in2, pwm: !!(a.pwm && b.pwm) };
      }
      case 'display4': {
        const a = this.io(p, 'CLK', 'CLK', { out: true });
        const b = this.io(p, 'DIO', 'DIO', { out: true });
        if (!a || !b) return null;
        const clk = this.sym(p, 'CLK', a);
        const dio = this.sym(p, 'DIO', b);
        this.conf('seg', { clk, dio });
        return { type: 'seg', clk };
      }
      case 'lcd': {
        const a = this.io(p, 'SDA', 'SDA', { out: true });
        const b = this.io(p, 'SCL', 'SCL', { out: true });
        if (!a || !b) return null;
        const fixedI2c = ['uno', 'nano', 'mega', 'rpi'].includes(this.c.board);
        if (fixedI2c && (a.i2c !== 'sda' || b.i2c !== 'scl')) this.issue('error', `${p.name}: on ${this.board.name} SDA and SCL go to ${this.board.pins.filter((q) => q.i2c).map((q) => q.label).join(' / ')}`, p.id);
        const addr = Number(p.props.address ?? 39);
        const sda = this.sym(p, 'SDA', a);
        const scl = this.sym(p, 'SCL', b);
        this.conf('lcd', { addr, sda, scl });
        return { type: 'lcd', addr };
      }
      case 'button':
      case 'switch':
      case 'joystick': {
        const [sigPin, otherPin] = p.type === 'button' ? this.buttonSides(p) : p.type === 'switch' ? ['C', '1'] : ['SW', 'GND'];
        if (!sigPin) return null;
        const bp = this.io(p, sigPin, p.type === 'switch' ? 'middle pin' : p.type === 'joystick' ? 'SW pin' : 'one side', {});
        if (!bp) return null;
        const other = this.rail(p, otherPin);
        let level = 0;
        let mode = 'pullup';
        if (other.kind === 'vcc') {
          level = 1;
          mode = 'in';
          const pulldown = this.c.parts.some((r) => r.type === 'resistor' && ['1', '2'].some((rp) => this.nl.netOf(`${r.id}:${rp}`) === this.nl.netOf(`${p.id}:${sigPin}`)));
          if (!pulldown && !(this.c.board === 'expeyes' && bp.id === 'IN2')) this.issue('warn', `${p.name}: with its other side on power, add a 10 kΩ resistor from the pin to GND (or wire the other side to GND instead)`, p.id);
        } else if (other.kind !== 'gnd') this.issue('error', `${p.name}: wire its other side to GND`, p.id);
        if (this.c.board === 'esp32' && bp.num !== undefined && bp.num >= 34) {
          this.issue('warn', `${p.name}: ${bp.label} has no pull-up: wire the button to 3V3 with a 10 kΩ resistor to GND`, p.id);
          mode = 'in';
        }
        const pin = this.sym(p, p.type === 'joystick' ? 'SW' : '', bp);
        this.conf(mode, { pin });
        const b: Record<string, any> = { type: 'press', pin, level };
        if (p.type === 'joystick') {
          const x = this.io(p, 'VRX', 'VRX', { adc: true });
          const y = this.io(p, 'VRY', 'VRY', { adc: true });
          if (x) this.conf('adc', { pin: (b.x = this.sym(p, 'X', x)) });
          if (y) this.conf('adc', { pin: (b.y = this.sym(p, 'Y', y)) });
        }
        return b;
      }
      case 'touch':
      case 'pir': {
        const bp = this.io(p, p.type === 'touch' ? 'SIG' : 'OUT', p.type === 'touch' ? 'SIG' : 'OUT', {});
        if (!bp) return null;
        if (p.type === 'pir' && this.board.volts < 5 && this.rail(p, 'VCC').kind === 'vcc') this.issue('info', `${p.name}: PIR outputs are 3.3 V, fine for this board`, p.id);
        const pin = this.sym(p, '', bp);
        this.conf('in', { pin });
        return { type: 'press', pin, level: 1 };
      }
      case 'pot':
      case 'light':
      case 'ldr':
      case 'tmp36': {
        let pinId = p.type === 'pot' ? 'W' : p.type === 'light' ? 'AO' : p.type === 'tmp36' ? 'OUT' : '';
        if (p.type === 'ldr') pinId = sourceOf(this.nl, p.id, '1', 0).kind === 'io' ? '1' : '2';
        const bp = this.io(p, pinId, p.type === 'pot' ? 'middle pin' : 'signal', { adc: true });
        if (!bp) return null;
        if (p.type === 'pot') {
          const e1 = this.rail(p, '1').kind;
          const e2 = this.rail(p, '2').kind;
          if (!((e1 === 'vcc' && e2 === 'gnd') || (e1 === 'gnd' && e2 === 'vcc'))) this.issue('error', `${p.name}: its outer pins go to power and GND`, p.id);
        }
        if (p.type === 'ldr') {
          const other = this.rail(p, pinId === '1' ? '2' : '1');
          if (other.kind !== 'vcc' && other.kind !== 'gnd') this.issue('error', `${p.name}: its other leg goes to 5V (with a 10 kΩ resistor from the pin to GND)`, p.id);
        }
        const pin = this.sym(p, '', bp);
        this.conf('adc', { pin });
        return { type: 'analog', pin, kind: p.type };
      }
      case 'dcmotor':
      case 'fan':
      case 'vibration':
      case 'solenoid':
      case 'valve':
      case 'pump':
      case 'lamp':
      case 'relay5': {
        const [a, b] = p.type === 'lamp' ? ['1', '2'] : p.type === 'relay5' ? ['C1', 'C2'] : ['P', 'N'];
        const ctl = controlOf(this.nl, p.id, a, b);
        if (!ctl) {
          this.issue('error', `${p.name}: switch it from a pin through a transistor or MOSFET (with a diode across it), a MOSFET module or a relay`, p.id);
          return null;
        }
        if (ctl.via === 'direct' && p.type !== 'lamp' && p.type !== 'vibration') this.issue('warn', `${p.name} is wired straight to ${ctl.pin.label}: a pin gives about 40 mA at most; switch it through a transistor or MOSFET`, p.id);
        const inductive = ['dcmotor', 'solenoid', 'valve', 'pump', 'relay5', 'vibration'].includes(p.type);
        if (inductive && ctl.via !== 'module' && !this.flyback(p, a, b)) this.issue('warn', `${p.name}: put a diode across it (stripe to +) to catch the spike when it switches off`, p.id);
        const pin = this.sym(p, '', ctl.pin);
        const pwm = this.usesLevel.has(id) && !!ctl.pin.pwm;
        if (this.usesLevel.has(id) && !ctl.pin.pwm) this.issue('warn', `${p.name}: ${ctl.pin.label} has no PWM, so it can only be fully on or off`, p.id);
        if (this.usesLevel.has(id) && ctl.via === 'relay') this.issue('warn', `${p.name} is switched by a relay: it can only be on or off`, p.id);
        this.conf(pwm && ctl.via !== 'relay' ? 'pwm' : 'out', { pin });
        return { type: 'led', pin, low: ctl.low, pwm: pwm && ctl.via !== 'relay' };
      }
      case 'mosmod': {
        const bp = this.io(p, 'SIG', 'SIG', { out: true });
        if (!bp) return null;
        if (this.rail(p, 'GND').kind !== 'gnd') this.issue('error', `${p.name}: connect its GND to the board’s GND`, p.id);
        const pin = this.sym(p, '', bp);
        this.conf(this.usesLevel.has(id) && bp.pwm ? 'pwm' : 'out', { pin });
        return { type: 'led', pin, low: false, pwm: this.usesLevel.has(id) && !!bp.pwm };
      }
      case 'speaker': {
        const ctl = controlOf(this.nl, p.id, 'P', 'N');
        if (!ctl) {
          this.issue('error', `${p.name}: drive it from a pin (through 100 Ω, or a transistor for more sound)`, p.id);
          return null;
        }
        const pin = this.sym(p, '', ctl.pin);
        this.conf('tone', { pin });
        return { type: 'buzzer', pin };
      }
      case 'beam':
      case 'hall':
      case 'tilt':
      case 'reed':
      case 'limit': {
        // Open collector outputs and plain contacts to GND: the pin's pull-up makes them read high when open.
        let sigPin = p.type === 'beam' || p.type === 'hall' ? 'OUT' : '1';
        let level = 0;
        if (p.type === 'tilt' || p.type === 'reed') {
          sigPin = sourceOf(this.nl, p.id, '1').kind === 'io' ? '1' : '2';
          const other = this.rail(p, sigPin === '1' ? '2' : '1');
          if (other.kind !== 'gnd') this.issue('error', `${p.name}: wire its other leg to GND`, p.id);
          // A tilt switch opens when tilted (reads high); a reed switch closes near a magnet (reads low).
          level = p.type === 'tilt' ? 1 : 0;
        }
        if (p.type === 'limit') {
          const ends = ['COM', 'NO', 'NC'].filter((q) => sourceOf(this.nl, p.id, q).kind === 'io');
          if (!ends.length) {
            this.issue('error', `${p.name}: wire COM to a pin and NO to GND`, p.id);
            return null;
          }
          sigPin = ends[0];
          const other = sigPin === 'COM' ? (this.rail(p, 'NO').kind === 'gnd' ? 'NO' : 'NC') : 'COM';
          if (this.rail(p, other).kind !== 'gnd') this.issue('error', `${p.name}: wire ${sigPin === 'COM' ? 'NO' : 'COM'} to GND`, p.id);
          level = sigPin === 'NC' || other === 'NC' ? 1 : 0;
        }
        const bp = this.io(p, sigPin, sigPin === 'OUT' ? 'OUT' : 'one leg', {});
        if (!bp) return null;
        const pin = this.sym(p, '', bp);
        this.conf('pullup', { pin });
        return { type: 'press', pin, level };
      }
      case 'pulse':
      case 'sound':
      case 'fsr':
      case 'flex':
      case 'ntc': {
        let pinId = p.type === 'pulse' ? 'S' : p.type === 'sound' ? 'AO' : '';
        let high = true;
        if (!pinId) {
          pinId = sourceOf(this.nl, p.id, '1').kind === 'io' ? '1' : '2';
          const other = this.rail(p, pinId === '1' ? '2' : '1');
          if (other.kind !== 'vcc' && other.kind !== 'gnd') this.issue('error', `${p.name}: its other leg goes to 5V (with a resistor from the pin to GND)`, p.id);
          high = other.kind === 'vcc';
          const pulldown = this.c.parts.some((r) => r.type === 'resistor' && ['1', '2'].some((rp) => this.nl.netOf(`${r.id}:${rp}`) === this.nl.netOf(`${p.id}:${pinId}`)));
          if (!pulldown) this.issue('warn', `${p.name}: add a resistor from ${pinId === '1' ? 'its first' : 'its second'} leg to ${high ? 'GND' : '5V'} (10 kΩ) so the pin reads a voltage`, p.id);
        }
        const bp = this.io(p, pinId, 'signal', { adc: true });
        if (!bp) return null;
        const pin = this.sym(p, '', bp);
        this.conf('adc', { pin });
        return { type: 'analog', pin, kind: p.type, high };
      }
      case 'dht': {
        const bp = this.io(p, 'DATA', 'out pin', {});
        if (!bp) return null;
        if (this.c.board === 'rpi') this.issue('error', `${p.name}: a Raspberry Pi cannot time this sensor; use an Arduino, ESP32 or Pico`, p.id);
        const pin = this.sym(p, '', bp);
        this.conf('dht', { pin, kind: Number(p.props.kind) === 11 ? 11 : 22 });
        return { type: 'dht', pin };
      }
      case 'ultrasonic': {
        const t = this.io(p, 'TRIG', 'TRIG', { out: true });
        const e = this.io(p, 'ECHO', 'ECHO', {});
        if (!t || !e) return null;
        if (this.board.volts < 5) this.issue('warn', `${p.name}: its ECHO is 5 V; put a voltage divider (1 kΩ + 2 kΩ) before ${e.label}`, p.id);
        const trig = this.sym(p, 'TRIG', t);
        const echo = this.sym(p, 'ECHO', e);
        this.conf('us', { trig, echo });
        return { type: 'us', trig };
      }
    }
    this.issue('info', `${p.name} (${def?.label ?? p.type}) is not used by programs`, p.id);
    return null;
  }

  /** Whether a diode sits across a load's terminals (cathode towards +). */
  flyback(p: CircuitPart, a: string, b: string): boolean {
    const na = this.nl.netOf(`${p.id}:${a}`), nb = this.nl.netOf(`${p.id}:${b}`);
    return this.c.parts.some((d) => d.type === 'diode' && new Set([this.nl.netOf(`${d.id}:A`), this.nl.netOf(`${d.id}:K`)]).size === 2 && [na, nb].includes(this.nl.netOf(`${d.id}:A`)) && [na, nb].includes(this.nl.netOf(`${d.id}:K`)));
  }

  /** Which side of a push button goes to the pin. */
  buttonSides(p: CircuitPart): [string, string] | [null, null] {
    const s1 = this.rail(p, '1a');
    const s2 = this.rail(p, '2a');
    if (s1.kind === 'io') return ['1a', '2a'];
    if (s2.kind === 'io') return ['2a', '1a'];
    this.issue('error', `${p.name}: wire one side to a pin and the other side to GND`, p.id);
    return [null, null];
  }

  // ------------------------------------------------------------ statements

  block(list: CStmt[] | undefined): LStmt[] {
    const out: LStmt[] = [];
    for (const s of list ?? []) out.push(...this.stmt(s));
    return out;
  }

  hiddenVar(name: string, value: number | string = 0): string {
    if (!this.hidden.has(name)) this.hidden.set(name, value);
    return name;
  }

  stmt(s: CStmt): LStmt[] {
    const e = (x: CExpr | undefined) => this.expr(x);
    switch (s.op) {
      case 'wait':
        return [{ op: 'wait', ms: this.ms(s.secs) }];
      case 'set':
        return [{ op: 'set', name: s.name, v: e(s.v) }];
      case 'change':
        return [{ op: 'set', name: s.name, v: { op: 'bin', o: '+', a: { op: 'var', name: s.name }, b: e(s.by ?? 1) } }];
      case 'msg':
        return [{ op: 'msg', v: e(s.v) }];
      case 'if':
        return [{ op: 'if', c: e(s.c), then: this.block(s.then), else: this.block(s.else) }];
      case 'repeat':
        return [{ op: 'repeat', n: e(s.n), body: this.block(s.body) }];
      case 'forever':
        return [{ op: 'forever', body: this.block(s.body) }];
      case 'while':
      case 'until':
        return [{ op: s.op, c: e(s.c), body: this.block(s.body) }];
      case 'for': {
        const from = e(s.from);
        const to = e(s.to);
        const by = e(s.by ?? 1);
        // Count down when the end is below the start (like the blocks show it).
        const step = typeof from === 'number' && typeof to === 'number' && typeof by === 'number' ? (to < from ? -Math.abs(by) : Math.abs(by)) : { op: 'bin', o: '*', a: { op: 'fn', f: 'abs', args: [by] }, b: { op: 'fn', f: 'sign', args: [{ op: 'bin', o: '-', a: to, b: from }] } };
        return [{ op: 'for', name: s.name, from, to, by: step, body: this.block(s.body) }];
      }
      case 'print':
        return [{ op: 'print', v: e(s.v) }];
      case 'emit':
        return [{ op: 'emit', name: String(s.name || 'event').replace(/\s+/g, '_'), v: e(s.v ?? 1) }];
      case 'stop':
        return [{ op: 'stop' }];
      case 'ee':
        if (this.c.board !== 'expeyes') {
          this.issue('error', 'ExpEYES blocks need the ExpEYES-17 board');
          return [];
        }
        return [{ op: 'ee', out: s.out, v: e(s.v) }];
    }
    return this.partStmt(s);
  }

  ms(secs: CExpr | undefined): LExpr {
    const v = this.expr(secs ?? 1);
    return typeof v === 'number' ? Math.round(v * 1000) : { op: 'bin', o: '*', a: v, b: 1000 };
  }

  partStmt(s: CStmt): LStmt[] {
    const b = this.bind(s.part);
    if (!b) return [];
    const name = s.part === BUILTIN_LED ? 'LED_BUILTIN' : this.part(s.part)?.name ?? '?';
    const e = (x: CExpr | undefined, d: CExpr = 0) => this.expr(x ?? d);
    const not = (x: LExpr): LExpr => (typeof x === 'number' ? (x ? 0 : 1) : { op: 'not', a: x });
    const inv = (x: LExpr): LExpr => (typeof x === 'number' ? 100 - x : { op: 'bin', o: '-', a: 100, b: x });
    const stateVar = () => this.hiddenVar(`__on_${name}`);
    const onoff = (state: string, write: (on: LExpr) => LStmt[]): LStmt[] => {
      const v = stateVar();
      if (state === 'toggle') return [{ op: 'set', name: v, v: { op: 'not', a: { op: 'var', name: v } } }, ...write({ op: 'var', name: v })];
      const on = state === 'on' ? 1 : 0;
      return [{ op: 'set', name: v, v: on }, ...write(on)];
    };
    const wrong = () => {
      this.issue('error', `${name} cannot do “${s.op}”`, s.part);
      return [];
    };
    switch (b.type) {
      case 'led': {
        const write = (on: LExpr): LStmt[] => (this.usesLevel.has(s.part) && b.pwm ? [{ op: 'pw', pin: b.pin, v: b.low ? inv(mul(on, 100)) : mul(on, 100) }] : [{ op: 'dw', pin: b.pin, v: b.low ? not(on) : on }]);
        if (s.op === 'out') return onoff(s.state, write);
        if (s.op === 'level') {
          const v = e(s.v, 100);
          const set: LStmt = { op: 'set', name: stateVar(), v: { op: 'bin', o: '>', a: v, b: 0 } };
          if (!b.pwm) return [set, { op: 'dw', pin: b.pin, v: b.low ? { op: 'bin', o: '<', a: v, b: 50 } : { op: 'bin', o: '>=', a: v, b: 50 } }];
          return [set, { op: 'pw', pin: b.pin, v: b.low ? inv(v) : v }];
        }
        return wrong();
      }
      case 'rgb': {
        const write = (c: LExpr): LStmt[] =>
          (['R', 'G', 'B'] as const).map((ch, i) => {
            const part = typeof c === 'number' ? Math.round((((c >> (16 - i * 8)) & 255) * 100) / 255) : { op: 'fn', f: 'channel', args: [c, i] };
            const v = b.low ? inv(part) : part;
            return b.pwm ? { op: 'pw', pin: b[ch], v } : { op: 'dw', pin: b[ch], v: typeof v === 'number' ? (v >= 50 ? 1 : 0) : { op: 'bin', o: '>=', a: v, b: 50 } };
          });
        if (s.op === 'out') return onoff(s.state, (on) => write(typeof on === 'number' ? (on ? 0xffffff : 0) : { op: 'bin', o: '*', a: on, b: 0xffffff }));
        if (s.op === 'color') return write(this.color(s.v));
        return wrong();
      }
      case 'neo':
        switch (s.op) {
          case 'pixel':
            return [{ op: 'px', pin: b.pin, i: e(s.i), c: this.color(s.v) }];
          case 'color':
            return [{ op: 'pf', pin: b.pin, c: this.color(s.v) }, { op: 'ps', pin: b.pin }];
          case 'show':
            return [{ op: 'ps', pin: b.pin }];
          case 'clear':
            return [{ op: 'pf', pin: b.pin, c: 0 }, { op: 'ps', pin: b.pin }];
          case 'rainbow':
            return [{ op: 'rb', pin: b.pin, v: e(s.v) }, { op: 'ps', pin: b.pin }];
          case 'level':
            return [{ op: 'pb', pin: b.pin, v: e(s.v, 100) }, { op: 'ps', pin: b.pin }];
          case 'out':
            return onoff(s.state, (on) => [{ op: 'pf', pin: b.pin, c: typeof on === 'number' ? (on ? 0xffffff : 0) : { op: 'bin', o: '*', a: on, b: 0xffffff } }, { op: 'ps', pin: b.pin }]);
        }
        return wrong();
      case 'buzzer':
        if (s.op === 'tone') return [{ op: 'tn', pin: b.pin, f: this.freq(s.f), ...(s.secs !== undefined ? { ms: this.ms(s.secs) } : {}) }];
        if (s.op === 'silence' || (s.op === 'out' && s.state === 'off')) return [{ op: 'nt', pin: b.pin }];
        if (s.op === 'out') return [{ op: 'tn', pin: b.pin, f: 1000 }];
        return wrong();
      case 'servo':
        if (s.op === 'angle') return [{ op: 'sv', pin: b.pin, v: e(s.v, 90) }];
        return wrong();
      case 'relay':
        if (s.op === 'out') return onoff(s.state, (on) => [{ op: 'dw', pin: b.pin, v: b.low ? not(on) : on }]);
        return wrong();
      case 'motor': {
        if (s.op !== 'speed' && !(s.op === 'out' && s.state === 'off')) return wrong();
        const v = s.op === 'speed' ? e(s.v) : 0;
        const w = (pin: string, x: LExpr): LStmt => (b.pwm ? { op: 'pw', pin, v: x } : { op: 'dw', pin, v: typeof x === 'number' ? (x >= 50 ? 1 : 0) : { op: 'bin', o: '>=', a: x, b: 50 } });
        if (typeof v === 'number') return v >= 0 ? [w(b.in1, Math.min(100, v)), w(b.in2, 0)] : [w(b.in1, 0), w(b.in2, Math.min(100, -v))];
        const t = this.hiddenVar(`__speed_${name}`);
        const tv = { op: 'var', name: t };
        return [{ op: 'set', name: t, v: { op: 'fn', f: 'constrain', args: [v, -100, 100] } }, { op: 'if', c: { op: 'bin', o: '>=', a: tv, b: 0 }, then: [w(b.in1, tv), w(b.in2, 0)], else: [w(b.in1, 0), w(b.in2, { op: 'neg', a: tv })] }];
      }
      case 'seg':
        if (s.op === 'text' || s.op === 'number') return [{ op: 'st', pin: b.clk, v: e(s.v) }];
        if (s.op === 'clear') return [{ op: 'sc', pin: b.clk }];
        return wrong();
      case 'lcd':
        if (s.op === 'text' || s.op === 'number') return [{ op: 'lt', addr: b.addr, row: e(s.row ?? 0), v: e(s.v) }];
        if (s.op === 'clear') return [{ op: 'lc', addr: b.addr }];
        return wrong();
    }
    return wrong();
  }

  freq(f: CExpr | undefined): LExpr {
    if (typeof f === 'string') {
      const n = NOTES.find(([name]) => name === f);
      if (n) return n[1];
    }
    return this.expr(f ?? 440);
  }

  color(v: CExpr | undefined): LExpr {
    if (typeof v === 'string' && /^#?[0-9a-f]{6}$/i.test(v)) return parseInt(v.replace('#', ''), 16);
    return this.expr(v ?? 0);
  }

  // ------------------------------------------------------------ expressions

  expr(x: CExpr | undefined): LExpr {
    if (x === undefined || x === null) return 0;
    if (typeof x === 'boolean') return x ? 1 : 0;
    if (typeof x === 'number') return x;
    if (typeof x === 'string') return /^#[0-9a-f]{6}$/i.test(x) ? parseInt(x.slice(1), 16) : x;
    const e = (y: CExpr | undefined) => this.expr(y);
    switch (x.op) {
      case 'var':
        return { op: 'var', name: x.name };
      case 'msg':
        return { op: 'msg' };
      case 'time':
        return { op: 'bin', o: '/', a: { op: 'millis' }, b: 1000 };
      case 'bin':
        return fold({ op: 'bin', o: x.o, a: e(x.a), b: e(x.b) });
      case 'not':
        return { op: 'not', a: e(x.a) };
      case 'neg':
        return typeof x.a === 'number' ? -x.a : { op: 'neg', a: e(x.a) };
      case 'fn':
        return { op: 'fn', f: x.f, args: (x.args ?? []).map(e) };
      case 'rgb':
        return { op: 'rgb', r: e(x.r), g: e(x.g), b: e(x.b) };
      case 'hsv':
        return { op: 'hsv', h: e(x.h), s: e(x.s ?? 100), v: e(x.v ?? 100) };
      case 'join':
        return { op: 'join', a: e(x.a), b: e(x.b) };
      case 'interp':
        return { op: 'interp', keys: x.keys, t: e(x.t), color: !!x.color };
      case 'eer':
        if (this.c.board !== 'expeyes') {
          this.issue('error', 'ExpEYES readings need the ExpEYES-17 board');
          return 0;
        }
        this.conf('eein', { ch: x.ch });
        return { op: 'eer', ch: x.ch };
      case 'pressed':
        return this.read(x.part, 'pressed');
      case 'read':
        return this.read(x.part, x.prop);
    }
    this.issue('error', `Unknown value “${x.op}”`);
    return 0;
  }

  read(id: string, prop: string): LExpr {
    const b = this.bind(id);
    const p = this.part(id);
    if (!b || !p) return 0;
    switch (b.type) {
      case 'press':
        if (prop === 'x' || prop === 'y') return b[prop] ? { op: 'fn', f: 'percent2', args: [{ op: 'ar', pin: b[prop] }] } : 0;
        return b.level ? { op: 'dr', pin: b.pin } : { op: 'bin', o: '==', a: { op: 'dr', pin: b.pin }, b: 0 };
      case 'analog':
        if (b.kind === 'tmp36') return { op: 'fn', f: 'tmp36', args: [{ op: 'ar', pin: b.pin }, this.board.volts] };
        if (b.kind === 'ntc') return { op: 'fn', f: 'ntc', args: [{ op: 'ar', pin: b.pin }, b.high ? 1 : 0] };
        // A force pad or flex strip on the low side reads backwards: turn it round so that more is more.
        if ((b.kind === 'fsr' || b.kind === 'flex') && !b.high) return { op: 'bin', o: '-', a: 100, b: { op: 'fn', f: 'percent', args: [{ op: 'ar', pin: b.pin }] } };
        return { op: 'fn', f: 'percent', args: [{ op: 'ar', pin: b.pin }] };
      case 'dht':
        return { op: 'dht', pin: b.pin, q: prop === 'humidity' ? 'h' : 't' };
      case 'us':
        return { op: 'us', pin: b.trig };
    }
    this.issue('error', `${p.name} has nothing to read`, id);
    return 0;
  }

  // ------------------------------------------------------------ triggers

  trigger(t: CTrigger): LProgram['scripts'][number]['on'] | null {
    switch (t.on) {
      case 'start':
        return { on: 'start' };
      case 'every':
        return { on: 'every', ms: Math.max(10, Math.round(Number(t.secs ?? 1) * 1000)) };
      case 'message':
        return { on: 'message', name: String(t.name || 'go').replace(/\s+/g, '_') };
      case 'press': {
        const p = this.part(t.part);
        const c = this.read(t.part, 'pressed');
        if (!p || c === 0) return null;
        return { on: t.what === 'released' ? 'fall' : 'rise', c, db: PRESS_DEBOUNCE[p.type] ?? 25 };
      }
      case 'above':
      case 'below': {
        const v = this.read(t.part, t.prop);
        if (v === 0) return null;
        return { on: t.on, v, th: Number(t.value ?? 50), hy: (STEP[t.prop] ?? 2) / 2 };
      }
      case 'change': {
        const v = this.read(t.part, t.prop);
        if (v === 0) return null;
        return { on: 'change', v, step: STEP[t.prop] ?? 2 };
      }
    }
    this.issue('error', `Unknown event “${t.on}”`);
    return null;
  }
}

function mul(on: LExpr, k: number): LExpr {
  return typeof on === 'number' ? on * k : { op: 'bin', o: '*', a: on, b: k };
}

/** Works out sums of plain numbers (keeps generated code tidy). */
function fold(e: { op: 'bin'; o: string; a: LExpr; b: LExpr }): LExpr {
  if (typeof e.a === 'number' && typeof e.b === 'number') {
    const [a, b] = [e.a, e.b];
    switch (e.o) {
      case '+': return a + b;
      case '-': return a - b;
      case '*': return a * b;
      case '/': return b ? a / b : 0;
    }
  }
  return e;
}

function scan(list: CStmt[], f: (s: CStmt) => void): void {
  for (const s of list) {
    f(s);
    for (const k of ['then', 'else', 'body']) if (Array.isArray(s[k])) scan(s[k], f);
  }
}

export function scriptName(t: CTrigger, i: number, c: Circuit): string {
  const part = (id: string) => (id === BUILTIN_LED ? 'on-board LED' : c.parts.find((p) => p.id === id)?.name ?? '?');
  switch (t.on) {
    case 'start': return `start ${i + 1}`;
    case 'every': return `every ${t.secs}s`;
    case 'press': return `${part(t.part)} ${t.what ?? 'pressed'}`;
    case 'above':
    case 'below': return `${part(t.part)} ${t.prop} ${t.on} ${t.value}`;
    case 'change': return `${part(t.part)} ${t.prop} changes`;
    case 'message': return `message ${t.name}`;
  }
  return `script ${i + 1}`;
}

export type { Src };
