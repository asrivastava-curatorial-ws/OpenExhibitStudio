// Circuit geometry and electricity: where every pin and breadboard hole is, which of them are
// connected (nets), which board pin drives each part, a small resistive solver for what each
// input pin reads, design checks, the parts list and a step-by-step wiring guide.
import type { Circuit, CircuitPart, XY as Vec2 } from '../shared/model';
import { BOARDS, type BoardDef, type BoardPin } from './boards';
import { PARTS, rgbCss, type PartView } from './parts';
import { electricsFor } from './electrics';

// ---------------------------------------------------------------- geometry

export const BB_COLS = { half: 30, full: 63 } as const;
export const BB_H = 200;
const MAIN_ROWS = 'abcdefghij';

export function breadboardWidth(kind: 'half' | 'full'): number {
  return 20 + BB_COLS[kind] * 10 + 10;
}

export interface Hole {
  id: string;
  x: number;
  y: number;
  /** Holes on the same strip are connected inside the breadboard. */
  strip: string;
}

const RAILS: [string, number, string][] = [['tp', 10, 'top + rail'], ['tn', 20, 'top − rail'], ['bn', 180, 'bottom − rail'], ['bp', 190, 'bottom + rail']];

export function holes(kind: 'half' | 'full', at: Vec2): Hole[] {
  const cols = BB_COLS[kind];
  const out: Hole[] = [];
  for (let c = 1; c <= cols; c++) {
    const x = at.x + 20 + (c - 1) * 10;
    for (let r = 0; r < 10; r++) {
      const row = MAIN_ROWS[r];
      out.push({ id: `${row}${c}`, x, y: at.y + (r < 5 ? 50 + r * 10 : 120 + (r - 5) * 10), strip: `c${c}${r < 5 ? 't' : 'b'}` });
    }
    if ((c - 1) % 6 !== 5) for (const [rail, y] of RAILS) out.push({ id: `${rail}${c}`, x, y: at.y + y, strip: rail });
  }
  return out;
}

export function holeName(id: string): string {
  const rail = RAILS.find(([r]) => id.startsWith(r) && /^\d+$/.test(id.slice(2)));
  return rail ? `${rail[2]} (${id})` : id;
}

export function boardAt(c: Circuit): Vec2 {
  return c.boardAt ?? (c.breadboard === 'none' ? { x: 0, y: 0 } : { x: 0, y: 240 });
}

export function breadboardAt(c: Circuit): Vec2 {
  return c.breadboardAt ?? { x: 0, y: 0 };
}

export function rotate(x: number, y: number, r: number): [number, number] {
  switch (r) {
    case 90: return [-y, x];
    case 180: return [-x, -y];
    case 270: return [y, -x];
    default: return [x, y];
  }
}

/** Absolute position of a part's pin. */
export function pinPos(p: CircuitPart, pinId: string): Vec2 | null {
  const pin = PARTS[p.type]?.pins.find((q) => q.id === pinId);
  if (!pin) return null;
  const [x, y] = rotate(pin.x, pin.y, p.rotation);
  return { x: p.x + x, y: p.y + y };
}

/** Position of any wire end: a board pin, a breadboard hole or a part pin. */
export function endPos(c: Circuit, end: [string, string]): Vec2 | null {
  const [part, pin] = end;
  if (part === 'board') {
    const at = boardAt(c);
    const bp = BOARDS[c.board].pins.find((p) => p.id === pin);
    return bp ? { x: at.x + bp.x, y: at.y + bp.y } : null;
  }
  if (part === 'bb') {
    if (c.breadboard === 'none') return null;
    return holes(c.breadboard, breadboardAt(c)).find((h) => h.id === pin) ?? null;
  }
  const p = c.parts.find((q) => q.id === part);
  return p ? pinPos(p, pin) : null;
}

/** Every place a wire can end, with its absolute position. */
export interface Point {
  key: string;
  end: [string, string];
  x: number;
  y: number;
  label: string;
}

export function points(c: Circuit): Point[] {
  const out: Point[] = [];
  const board = BOARDS[c.board];
  const at = boardAt(c);
  for (const p of board.pins) out.push({ key: `board:${p.id}`, end: ['board', p.id], x: at.x + p.x, y: at.y + p.y, label: `${board.mark} ${p.label}` });
  if (c.breadboard !== 'none') for (const h of holes(c.breadboard, breadboardAt(c))) out.push({ key: `bb:${h.id}`, end: ['bb', h.id], x: h.x, y: h.y, label: holeName(h.id) });
  for (const part of c.parts) {
    for (const pin of PARTS[part.type]?.pins ?? []) {
      const pos = pinPos(part, pin.id)!;
      out.push({ key: `${part.id}:${pin.id}`, end: [part.id, pin.id], x: pos.x, y: pos.y, label: `${part.name} ${pin.label}` });
    }
  }
  return out;
}

// ---------------------------------------------------------------- nets

class UF {
  parent = new Map<string, string>();
  find(k: string): string {
    let p = this.parent.get(k) ?? k;
    if (p === k) return k;
    p = this.find(p);
    this.parent.set(k, p);
    return p;
  }
  union(a: string, b: string): void {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra !== rb) this.parent.set(rb, ra);
  }
}

export interface Net {
  id: string;
  keys: string[];
  io: BoardPin[];
  gnd: boolean;
  /** Supply voltage when the net is a power rail. */
  vcc?: number;
}

export interface Netlist {
  circuit: Circuit;
  board: BoardDef;
  netOf(key: string): string;
  nets: Map<string, Net>;
  points: Point[];
}

export function netlist(c: Circuit): Netlist {
  const board = BOARDS[c.board];
  const uf = new UF();
  const pts = points(c);
  // Things at the same spot touch (a leg in a hole, a Nano in the breadboard).
  const at = new Map<string, string>();
  for (const p of pts) {
    const k = `${Math.round(p.x)},${Math.round(p.y)}`;
    const first = at.get(k);
    if (first) uf.union(first, p.key);
    else at.set(k, p.key);
  }
  // Breadboard strips.
  if (c.breadboard !== 'none') {
    const strips = new Map<string, string>();
    for (const h of holes(c.breadboard, breadboardAt(c))) {
      const first = strips.get(h.strip);
      if (first) uf.union(first, `bb:${h.id}`);
      else strips.set(h.strip, `bb:${h.id}`);
    }
  }
  // Pins joined on the board.
  const byBase = new Map<string, string>();
  for (const p of board.pins) {
    const base = p.kind === 'gnd' ? 'GND' : p.id.replace(/\.\d+$/, '');
    const first = byBase.get(base);
    if (first) uf.union(first, `board:${p.id}`);
    else byBase.set(base, `board:${p.id}`);
  }
  for (const [a, b] of board.joined ?? []) uf.union(`board:${a}`, `board:${b}`);
  // Inside parts.
  for (const part of c.parts) for (const [a, b] of PARTS[part.type]?.internal ?? []) uf.union(`${part.id}:${a}`, `${part.id}:${b}`);
  // Wires.
  for (const w of c.wires) uf.union(`${w.a[0]}:${w.a[1]}`, `${w.b[0]}:${w.b[1]}`);
  const nets = new Map<string, Net>();
  for (const p of pts) {
    const id = uf.find(p.key);
    let n = nets.get(id);
    if (!n) nets.set(id, (n = { id, keys: [], io: [], gnd: false }));
    n.keys.push(p.key);
    if (p.key.startsWith('board:')) {
      const bp = board.pins.find((q) => `board:${q.id}` === p.key)!;
      if (bp.kind === 'io') n.io.push(bp);
      else if (bp.kind === 'gnd') n.gnd = true;
      else if (bp.kind === 'vcc') n.vcc = Math.max(n.vcc ?? 0, bp.volts ?? board.volts);
    }
  }
  return { circuit: c, board, netOf: (k) => uf.find(k), nets, points: pts };
}

export function netAt(nl: Netlist, part: string, pin: string): Net | undefined {
  return nl.nets.get(nl.netOf(`${part}:${pin}`));
}

/** Parts with a pin on this net (excluding one part). */
function partsOn(nl: Netlist, net: string, except?: string): { part: CircuitPart; pin: string }[] {
  const out: { part: CircuitPart; pin: string }[] = [];
  for (const part of nl.circuit.parts) {
    if (part.id === except) continue;
    for (const pin of PARTS[part.type]?.pins ?? []) if (nl.netOf(`${part.id}:${pin.id}`) === net) out.push({ part, pin: pin.id });
  }
  return out;
}

export type Src =
  | { kind: 'io'; pin: BoardPin; via: string[]; tied?: boolean }
  | { kind: 'vcc'; volts: number; via: string[] }
  | { kind: 'gnd'; via: string[] }
  | { kind: 'none' };

/** What a part's pin reaches: a board pin, a supply or ground, directly or through resistors. */
export function sourceOf(nl: Netlist, part: string, pin: string, depth = 2): Src {
  const start = nl.netOf(`${part}:${pin}`);
  const seen = new Set<string>([start]);
  let frontier: [string, string[]][] = [[start, []]];
  for (let d = 0; d <= depth && frontier.length; d++) {
    const next: [string, string[]][] = [];
    for (const [id, via] of frontier) {
      const net = nl.nets.get(id);
      if (net?.io.length) return { kind: 'io', pin: net.io[0], via, tied: net.gnd || net.vcc !== undefined };
      if (net?.vcc !== undefined) return { kind: 'vcc', volts: net.vcc, via };
      if (net?.gnd) return { kind: 'gnd', via };
      for (const { part: r, pin: rp } of partsOn(nl, id)) {
        if (r.type !== 'resistor' || r.id === part) continue;
        const other = nl.netOf(`${r.id}:${rp === '1' ? '2' : '1'}`);
        if (!seen.has(other)) {
          seen.add(other);
          next.push([other, [...via, r.id]]);
        }
      }
    }
    frontier = next;
  }
  return { kind: 'none' };
}

export interface Control {
  pin: BoardPin;
  /** The load is on while the pin is LOW. */
  low: boolean;
  via: 'direct' | 'transistor' | 'module' | 'relay';
}

/** The board pin that switches a load (between its terminals a and b): a pin wired to it (through
 *  resistors), an NPN transistor or N-MOSFET below it, a PNP or P-MOSFET above it, a MOSFET module, or a
 *  relay whose contacts feed it. */
export function controlOf(nl: Netlist, partId: string, a: string, b: string, depth = 0): Control | null {
  for (const [t, o] of [[a, b], [b, a]]) {
    const s = sourceOf(nl, partId, t);
    const other = sourceOf(nl, partId, o);
    if (s.kind === 'io' && !s.tied) return { pin: s.pin, low: other.kind === 'vcc', via: 'direct' };
  }
  for (const t of [a, b]) {
    const net = nl.netOf(`${partId}:${t}`);
    for (const q of nl.circuit.parts) {
      if (q.id === partId) continue;
      const at = (pin: string) => nl.netOf(`${q.id}:${pin}`) === net;
      const through = (pin: string, low: boolean, via: Control['via']): Control | null => {
        const s = sourceOf(nl, q.id, pin);
        return s.kind === 'io' ? { pin: s.pin, low, via } : null;
      };
      let c: Control | null = null;
      if ((q.type === 'npn' && at('C')) || (q.type === 'nmos' && at('D'))) c = through(q.type === 'npn' ? 'B' : 'G', false, 'transistor');
      else if ((q.type === 'pnp' && at('C')) || (q.type === 'pmos' && at('D'))) c = through(q.type === 'pnp' ? 'B' : 'G', true, 'transistor');
      else if (q.type === 'mosmod' && at('OUT-')) c = through('SIG', false, 'module');
      else if (q.type === 'relay5' && depth < 2 && (at('NO') || at('NC') || at('COM'))) {
        const coil = controlOf(nl, q.id, 'C1', 'C2', depth + 1);
        if (coil) c = { ...coil, low: at('NC') ? !coil.low : coil.low, via: 'relay' };
      }
      if (c) return c;
    }
  }
  return null;
}

/** A pin's own net, without going through resistors. */
export function directOf(nl: Netlist, part: string, pin: string): Src {
  return sourceOf(nl, part, pin, 0);
}

// ---------------------------------------------------------------- simulation

/** What the program has told the board (from the core's runner) and what the visitor set. */
export interface SimState {
  /** a: an analogue output's voltage (ExpEYES PV1/PV2); f: a tone or wave frequency. */
  pins: Record<string, { m?: string; v?: number; p?: number; s?: number; f?: number; a?: number }>;
  neo: Record<string, string>;
  lcd: Record<string, string[]>;
  seg: Record<string, string>;
  inputs: Record<string, Record<string, number>>;
}

export function emptySim(): SimState {
  return { pins: {}, neo: {}, lcd: {}, seg: {}, inputs: {} };
}

/** Default visitor inputs for every part (dials half way, light 60 %…). */
export function defaultInput(part: CircuitPart): Record<string, number> {
  const def = PARTS[part.type];
  const o: Record<string, number> = { pressed: 0 };
  for (const s of def?.sim ?? []) o[s.key] = s.value;
  return o;
}

function inputOf(st: SimState, part: CircuitPart): Record<string, number> {
  return st.inputs[part.id] ?? defaultInput(part);
}

/** Voltage of every net, with the program's outputs and the visitor's inputs applied: from the analogue
 *  simulation (settled for a static reading, or as it stands while simulating in real time). */
export function solve(nl: Netlist, st: SimState): Map<string, number> {
  const el = electricsFor(nl);
  if (!el.live) el.settle(st);
  return el.volts();
}

/** What the program reads on each input pin: digital levels, analogue values and sensor devices. */
export function readInputs(nl: Netlist, st: SimState, volts = solve(nl, st)): { din: Record<string, number>; ain: Record<string, number>; dev: Record<string, number> } {
  const vb = nl.board.volts;
  const din: Record<string, number> = {};
  const ain: Record<string, number> = {};
  for (const n of nl.nets.values()) {
    const v = volts.get(n.id);
    for (const bp of n.io) {
      const mode = st.pins[bp.id]?.m;
      if (mode === 'out') continue;
      din[bp.id] = v !== undefined && v > vb / 2 ? 1 : 0;
      ain[bp.id] = v === undefined ? 0 : Math.max(0, Math.min(1023, Math.round((v / vb) * 1023)));
    }
  }
  const dev: Record<string, number> = {};
  if (nl.board.id === 'expeyes') {
    for (const ch of ['A1', 'A2', 'A3', 'IN1', 'SEN', 'MIC']) dev[`ee:${ch}`] = Math.round((volts.get(nl.netOf(`board:${ch}`)) ?? 0) * 1000) / 1000;
    const vs = volts.get(nl.netOf('board:SEN')) ?? 3.3;
    dev['ee:RES'] = vs > 3.295 ? 1e9 : Math.round(vs / ((3.3 - vs) / 5100));
    const in2 = nl.netOf('board:IN2');
    const src = [...(nl.nets.get(in2)?.io ?? [])].map((q) => st.pins[q.id]).find((o) => o?.f);
    dev['ee:IN2'] = src?.f ?? 0;
    dev['ee:IN2_STATE'] = (volts.get(in2) ?? 0) > 1.5 ? 1 : 0;
  }
  for (const p of nl.circuit.parts) {
    const inp = inputOf(st, p);
    if (p.type === 'ultrasonic') {
      const t = sourceOf(nl, p.id, 'TRIG', 0);
      if (t.kind === 'io') dev[`us:${t.pin.id}`] = inp.distance ?? 100;
    }
    if (p.type === 'dht') {
      const d = sourceOf(nl, p.id, 'DATA', 0);
      if (d.kind === 'io') {
        dev[`dht:${d.pin.id}:t`] = inp.temperature ?? 24;
        dev[`dht:${d.pin.id}:h`] = inp.humidity ?? 55;
      }
    }
  }
  return { din, ain, dev };
}

/** Duty (0–1) a board pin drives: its PWM, or its level. */
function duty(st: SimState, pin: BoardPin): number {
  const o = st.pins[pin.id];
  if (!o || (o.m !== 'out' && o.p === undefined)) return 0;
  return o.p !== undefined ? o.p / 100 : o.v ? 1 : 0;
}

function hexColors(s: string | undefined): string[] {
  if (!s) return [];
  const out: string[] = [];
  for (let i = 0; i + 6 <= s.length; i += 6) out.push(`#${s.slice(i, i + 6)}`);
  return out;
}

/** What each part shows while simulating. */
export function partViews(nl: Netlist, st: SimState, volts = solve(nl, st)): Map<string, PartView> {
  const views = new Map<string, PartView>();
  const el = electricsFor(nl);
  const analog = el.views();
  const v = (part: string, pin: string) => volts.get(nl.netOf(`${part}:${pin}`));
  const powered = (p: CircuitPart): boolean => {
    const def = PARTS[p.type];
    if (!def.power) return true;
    const vcc = v(p.id, def.power.vcc);
    return vcc !== undefined && vcc > 2.5 && v(p.id, def.power.gnd) === 0;
  };
  // Brightness of a diode from a to k: lit when a is high and k low; PWM dims it.
  const diode = (part: string, a: string, k: string): number => {
    const va = v(part, a);
    const vk = v(part, k);
    if (va === undefined || vk === undefined || va - vk < 1.5) return 0;
    const sa = sourceOf(nl, part, a);
    const sk = sourceOf(nl, part, k);
    let d = 1;
    if (sa.kind === 'io') d *= duty(st, sa.pin) || 1;
    if (sk.kind === 'io' && st.pins[sk.pin.id]?.p !== undefined) d *= 1 - duty(st, sk.pin);
    return d;
  };
  for (const p of nl.circuit.parts) {
    const inp = inputOf(st, p);
    const view: PartView = { pressed: !!inp.pressed, value: inp.value ?? inp.force ?? inp.bend ?? inp.mode, x: inp.x, y: inp.y };
    const sig = (pin: string) => {
      const s = sourceOf(nl, p.id, pin, 0);
      return s.kind === 'io' ? s.pin : null;
    };
    switch (p.type) {
      case 'neopixel': {
        const pin = sig('DIN');
        view.pixels = powered(p) && pin ? hexColors(st.neo[pin.id]) : [];
        break;
      }
      case 'buzzer': {
        const pin = sig('P');
        view.tone = pin && v(p.id, 'N') === 0 ? st.pins[pin.id]?.f ?? 0 : 0;
        break;
      }
      case 'servo': {
        const pin = sig('SIG');
        view.angle = powered(p) && pin ? st.pins[pin.id]?.s ?? 90 : 90;
        break;
      }
      case 'relay': {
        const pin = sig('IN');
        const high = pin ? duty(st, pin) > 0.5 : false;
        view.on = powered(p) && !!pin && (p.props.active === 'low' ? !high && st.pins[pin.id]?.m === 'out' : high);
        break;
      }
      case 'motor': {
        const a = sig('IN1');
        const b = sig('IN2');
        view.speed = powered(p) && a && b ? Math.round((duty(st, a) - duty(st, b)) * 100) : 0;
        break;
      }
      case 'display4': {
        const pin = sig('CLK');
        view.lines = [powered(p) && pin ? st.seg[pin.id] ?? '' : ''];
        break;
      }
      case 'lcd':
        view.powered = powered(p);
        view.lines = view.powered ? st.lcd[String(p.props.address ?? 39)] ?? ['', ''] : ['', ''];
        break;
      case 'touch':
      case 'pir':
        view.pressed = !!inp.pressed;
        break;
      case 'speaker': {
        // A speaker sounds the tone of the pin that drives it (directly or through a transistor).
        const amps = Math.abs(analog.get(p.id)?.amps ?? el.avgI.get(p.id) ?? 0);
        const pin = [...nl.board.pins].find((q) => st.pins[q.id]?.f);
        view.tone = amps > 0.002 && pin ? st.pins[pin.id]?.f ?? 0 : 0;
        break;
      }
    }
    Object.assign(view, analog.get(p.id) ?? {});
    views.set(p.id, view);
  }
  return views;
}

/** The on-board LED's brightness. */
export function boardLed(nl: Netlist, st: SimState): number {
  const led = nl.board.led;
  if (!led) return 0;
  const o = st.pins[led];
  if (!o) return 0;
  const d = o.p !== undefined ? o.p / 100 : o.v ? 1 : 0;
  return nl.board.ledActiveLow ? 1 - d : d;
}

export { rgbCss };
