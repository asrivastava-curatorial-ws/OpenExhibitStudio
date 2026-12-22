// Turns the three visual ways of writing a circuit program (blocks, a node flow, a light/motion
// sequence) into one program over parts (`program.ast`), which lower.ts then maps onto pins.
import type { CExpr, Circuit, CircuitFlow, CircuitSequence, CStmt, CTrigger } from '../shared/model';
import { BUILTIN_LED, NOTES } from './parts';

export interface Ast {
  vars: { name: string; value: number | string }[];
  scripts: { on: CTrigger; body: CStmt[] }[];
}

export interface CompileNote {
  level: 'error' | 'warn' | 'info';
  text: string;
}

// ---------------------------------------------------------------- blocks (Blockly's JSON)

type BJ = { type: string; id?: string; fields?: Record<string, any>; inputs?: Record<string, { block?: BJ; shadow?: BJ }>; next?: { block?: BJ }; extraState?: any; enabled?: boolean; disabled?: boolean; disabledReasons?: string[] };

export function compileBlocks(json: any, notes: CompileNote[] = []): Ast {
  const vars = new Map<string, string>();
  for (const v of json?.variables ?? []) vars.set(v.id, v.name);
  const varName = (f: any) => (typeof f === 'object' && f ? vars.get(f.id) ?? f.name ?? 'x' : String(f ?? 'x'));
  const top: BJ[] = json?.blocks?.blocks ?? [];
  const ast: Ast = { vars: [...vars.values()].map((name) => ({ name, value: 0 })), scripts: [] };
  const off = (b: BJ) => b.enabled === false || b.disabled === true || (b.disabledReasons?.length ?? 0) > 0;

  const input = (b: BJ, name: string): BJ | undefined => b.inputs?.[name]?.block ?? b.inputs?.[name]?.shadow;
  const val = (b: BJ, name: string, d: CExpr = 0): CExpr => {
    const x = input(b, name);
    return x ? expr(x) : d;
  };
  const stack = (first: BJ | undefined): CStmt[] => {
    const out: CStmt[] = [];
    for (let b = first; b; b = b.next?.block) if (!off(b)) out.push(...stmt(b));
    return out;
  };
  const partRead = (v: string): [string, string] => {
    const i = v.lastIndexOf(':');
    return [v.slice(0, i), v.slice(i + 1)];
  };

  function expr(b: BJ): CExpr {
    const f = b.fields ?? {};
    switch (b.type) {
      case 'math_number': return Number(f.NUM) || 0;
      case 'logic_boolean': return f.BOOL === 'TRUE' ? 1 : 0;
      case 'text': return String(f.TEXT ?? '');
      case 'variables_get': return { op: 'var', name: varName(f.VAR) };
      case 'math_arithmetic': {
        const o = { ADD: '+', MINUS: '-', MULTIPLY: '*', DIVIDE: '/', POWER: '^' }[f.OP as string] ?? '+';
        return { op: 'bin', o, a: val(b, 'A'), b: val(b, 'B') };
      }
      case 'math_single': {
        const x = val(b, 'NUM');
        switch (f.OP) {
          case 'ROOT': return { op: 'fn', f: 'sqrt', args: [x] };
          case 'ABS': return { op: 'fn', f: 'abs', args: [x] };
          case 'NEG': return { op: 'neg', a: x };
          case 'POW10': return { op: 'fn', f: 'pow', args: [10, x] };
        }
        notes.push({ level: 'warn', text: `The “${String(f.OP).toLowerCase()}” maths block is not available on boards` });
        return x;
      }
      case 'math_round': return { op: 'fn', f: f.OP === 'ROUNDUP' ? 'ceil' : f.OP === 'ROUNDDOWN' ? 'floor' : 'round', args: [val(b, 'NUM')] };
      case 'math_modulo': return { op: 'bin', o: '%', a: val(b, 'DIVIDEND'), b: val(b, 'DIVISOR', 1) };
      case 'math_random_int': return { op: 'fn', f: 'random', args: [val(b, 'FROM', 1), val(b, 'TO', 10)] };
      case 'math_constrain': return { op: 'fn', f: 'constrain', args: [val(b, 'VALUE'), val(b, 'LOW'), val(b, 'HIGH', 100)] };
      case 'math_trig': return { op: 'fn', f: String(f.OP).toLowerCase().slice(0, 3), args: [val(b, 'NUM')] };
      case 'ex_map': return { op: 'fn', f: 'map', args: [val(b, 'VALUE'), val(b, 'FROM_LOW'), val(b, 'FROM_HIGH', 100), val(b, 'TO_LOW'), val(b, 'TO_HIGH', 180)] };
      case 'ex_minmax': return { op: 'fn', f: f.OP === 'MAX' ? 'max' : 'min', args: [val(b, 'A'), val(b, 'B')] };
      case 'logic_compare': {
        const o = { EQ: '==', NEQ: '!=', LT: '<', LTE: '<=', GT: '>', GTE: '>=' }[f.OP as string] ?? '==';
        return { op: 'bin', o, a: val(b, 'A'), b: val(b, 'B') };
      }
      case 'logic_operation': return { op: 'bin', o: f.OP === 'OR' ? 'or' : 'and', a: val(b, 'A'), b: val(b, 'B') };
      case 'logic_negate': return { op: 'not', a: val(b, 'BOOL') };
      case 'text_join': {
        const n = Number(b.extraState?.itemCount ?? 2);
        let out: CExpr = '';
        for (let i = 0; i < n; i++) {
          const x = val(b, `ADD${i}`, '');
          out = i === 0 ? x : { op: 'join', a: out, b: x };
        }
        return n === 1 ? { op: 'join', a: out, b: '' } : out;
      }
      case 'ex_read': {
        const [part, prop] = partRead(String(f.READ ?? ''));
        return { op: 'read', part, prop };
      }
      case 'ex_pressed': return { op: 'pressed', part: String(f.PART ?? '') };
      case 'ex_seconds': return { op: 'time' };
      case 'ex_colour': return String(f.COLOUR ?? '#ff0000');
      case 'ex_rgb': return { op: 'rgb', r: val(b, 'R', 255), g: val(b, 'G'), b: val(b, 'B') };
      case 'ex_hue': return { op: 'hsv', h: val(b, 'HUE'), s: 100, v: 100 };
      case 'ex_msg': return { op: 'msg' };
      case 'ee_read': return { op: 'eer', ch: String(f.READ ?? 'A1') };
    }
    notes.push({ level: 'warn', text: `The “${b.type}” block cannot be used here` });
    return 0;
  }

  function stmt(b: BJ): CStmt[] {
    const f = b.fields ?? {};
    const part = String(f.PART ?? '');
    switch (b.type) {
      case 'ex_wait': return [{ op: 'wait', secs: val(b, 'SECS', 1) }];
      case 'ex_forever': return [{ op: 'forever', body: stack(input(b, 'DO')) }];
      case 'ex_stop': return [{ op: 'stop' }];
      case 'controls_repeat_ext': return [{ op: 'repeat', n: val(b, 'TIMES', 10), body: stack(input(b, 'DO')) }];
      case 'controls_repeat': return [{ op: 'repeat', n: Number(f.TIMES) || 10, body: stack(input(b, 'DO')) }];
      case 'controls_whileUntil': return [{ op: f.MODE === 'UNTIL' ? 'until' : 'while', c: val(b, 'BOOL'), body: stack(input(b, 'DO')) }];
      case 'controls_for': return [{ op: 'for', name: varName(f.VAR), from: val(b, 'FROM', 1), to: val(b, 'TO', 10), by: val(b, 'BY', 1), body: stack(input(b, 'DO')) }];
      case 'controls_if': {
        const n = Number(b.extraState?.elseIfCount ?? 0);
        let tail: CStmt[] = b.extraState?.hasElse ? stack(input(b, 'ELSE')) : [];
        for (let i = n; i >= 1; i--) tail = [{ op: 'if', c: val(b, `IF${i}`), then: stack(input(b, `DO${i}`)), else: tail }];
        return [{ op: 'if', c: val(b, 'IF0'), then: stack(input(b, 'DO0')), else: tail }];
      }
      case 'variables_set': return [{ op: 'set', name: varName(f.VAR), v: val(b, 'VALUE') }];
      case 'math_change': return [{ op: 'change', name: varName(f.VAR), by: val(b, 'DELTA', 1) }];
      case 'ex_switch': return [{ op: 'out', part, state: String(f.STATE ?? 'on') }];
      case 'ex_level': return [{ op: 'level', part, v: val(b, 'LEVEL', 100) }];
      case 'ex_color': return [{ op: 'color', part, v: val(b, 'COLOR', '#ff0000') }];
      case 'ex_pixel': return [{ op: 'pixel', part, i: val(b, 'INDEX'), v: val(b, 'COLOR', '#ff0000') }];
      case 'ex_show': return [{ op: f.WHAT === 'clear' ? 'clear' : 'show', part }];
      case 'ex_rainbow': return [{ op: 'rainbow', part, v: val(b, 'OFFSET') }];
      case 'ex_tone': return [{ op: 'tone', part, f: val(b, 'FREQ', 440), secs: val(b, 'SECS', 0.2) }];
      case 'ex_note': return [{ op: 'tone', part, f: NOTES.find(([n]) => n === f.NOTE)?.[1] ?? 262, secs: val(b, 'SECS', 0.25) }, { op: 'wait', secs: val(b, 'SECS', 0.25) }];
      case 'ex_silence': return [{ op: 'silence', part }];
      case 'ex_angle': return [{ op: 'angle', part, v: val(b, 'ANGLE', 90) }];
      case 'ex_speed': return [{ op: 'speed', part, v: val(b, 'SPEED', 100) }];
      case 'ex_show_text': return [{ op: 'text', part, v: val(b, 'VALUE', ''), row: Number(f.LINE ?? 1) - 1 }];
      case 'ex_clear_display': return [{ op: 'clear', part }];
      case 'ex_emit': return [{ op: 'emit', name: String(f.NAME ?? 'event'), v: val(b, 'VALUE', 1) }];
      case 'ex_print': return [{ op: 'print', v: val(b, 'VALUE', '') }];
      case 'ee_set':
      case 'ee_wave': return [{ op: 'ee', out: String(f.OUT ?? 'PV1'), v: val(b, 'VALUE', 0) }];
      case 'ee_amp': return [{ op: 'ee', out: 'WG_AMP', v: Number(f.LEVEL ?? 2) }];
      case 'ee_switch': return [{ op: 'ee', out: String(f.OUT ?? 'OD1'), v: f.STATE === 'off' ? 0 : 1 }];
    }
    notes.push({ level: 'warn', text: `The “${b.type}” block cannot run on a board` });
    return [];
  }

  for (const b of top) {
    if (off(b)) continue;
    const f = b.fields ?? {};
    const body = () => stack(input(b, 'DO'));
    switch (b.type) {
      case 'ex_on_start': ast.scripts.push({ on: { on: 'start' }, body: body() }); break;
      case 'ex_on_press': ast.scripts.push({ on: { on: 'press', part: String(f.PART ?? ''), what: f.WHAT === 'released' ? 'released' : 'pressed' }, body: body() }); break;
      case 'ex_on_threshold': {
        const s = String(f.READ ?? '');
        const i = s.lastIndexOf(':');
        ast.scripts.push({ on: { on: f.DIR === 'below' ? 'below' : 'above', part: s.slice(0, i), prop: s.slice(i + 1), value: Number(f.VALUE) || 0 }, body: body() });
        break;
      }
      case 'ex_on_change': {
        const s = String(f.READ ?? '');
        const i = s.lastIndexOf(':');
        ast.scripts.push({ on: { on: 'change', part: s.slice(0, i), prop: s.slice(i + 1) }, body: body() });
        break;
      }
      case 'ex_on_every': ast.scripts.push({ on: { on: 'every', secs: Math.max(0.01, Number(f.SECS) || 1) }, body: body() }); break;
      case 'ex_on_message': ast.scripts.push({ on: { on: 'message', name: String(f.NAME ?? 'go') }, body: body() }); break;
      default:
        if (!['variables_get'].includes(b.type)) notes.push({ level: 'info', text: 'Blocks outside a “when …” block do nothing: drag them inside one' });
    }
  }
  return ast;
}

// ---------------------------------------------------------------- node flow

/** Node types of the flow editor: events start a chain, logic shapes it, actions do things. */
export interface FlowDef {
  type: string;
  label: string;
  kind: 'event' | 'logic' | 'action';
  /** Output ports. */
  outs: string[];
  props: Record<string, any>;
  help: string;
}

export const FLOW_NODES: FlowDef[] = [
  { type: 'start', label: 'When the board starts', kind: 'event', outs: ['out'], props: {}, help: 'Runs once at power on.' },
  { type: 'every', label: 'Every…', kind: 'event', outs: ['out'], props: { secs: 1 }, help: 'Runs again and again.' },
  { type: 'press', label: 'When pressed', kind: 'event', outs: ['out'], props: { part: '', what: 'pressed' }, help: 'A button, switch, touch pad or motion sensor.' },
  { type: 'threshold', label: 'When it goes above / below', kind: 'event', outs: ['out'], props: { read: '', dir: 'above', value: 50 }, help: 'A dial, light, temperature or distance crosses a value. The value is passed on.' },
  { type: 'change', label: 'When it changes', kind: 'event', outs: ['out'], props: { read: '' }, help: 'Passes the new value on.' },
  { type: 'message', label: 'When the exhibit says…', kind: 'event', outs: ['out'], props: { name: 'go' }, help: 'A rule in the exhibit sent this circuit an event.' },
  { type: 'wait', label: 'Wait', kind: 'logic', outs: ['out'], props: { secs: 1 }, help: 'Pauses this chain.' },
  { type: 'if', label: 'If', kind: 'logic', outs: ['yes', 'no'], props: { left: 'value', op: '>', right: 50 }, help: 'Compares the value (or a reading) with a number.' },
  { type: 'repeat', label: 'Repeat', kind: 'logic', outs: ['each', 'done'], props: { times: 3 }, help: 'Runs the “each” chain several times, then “done”.' },
  { type: 'map', label: 'Scale the value', kind: 'logic', outs: ['out'], props: { inLow: 0, inHigh: 100, outLow: 0, outHigh: 180 }, help: 'Turns 0–100 into 0–180 (for example).' },
  { type: 'random', label: 'Random value', kind: 'logic', outs: ['out'], props: { low: 1, high: 6 }, help: 'Picks a whole number.' },
  { type: 'counter', label: 'Count', kind: 'logic', outs: ['out'], props: { name: 'count', step: 1 }, help: 'Adds to a counter and passes it on.' },
  { type: 'out', label: 'Turn on / off', kind: 'action', outs: ['out'], props: { part: '', state: 'on' }, help: 'LEDs, lights, relays and buzzers.' },
  { type: 'level', label: 'Brightness', kind: 'action', outs: ['out'], props: { part: '', source: 'fixed', value: 50 }, help: 'LED brightness in percent.' },
  { type: 'color', label: 'Colour', kind: 'action', outs: ['out'], props: { part: '', color: '#ff0000' }, help: 'RGB LEDs and NeoPixels.' },
  { type: 'rainbow', label: 'Rainbow', kind: 'action', outs: ['out'], props: { part: '', source: 'fixed', value: 0 }, help: 'NeoPixels; the value shifts the colours.' },
  { type: 'angle', label: 'Servo angle', kind: 'action', outs: ['out'], props: { part: '', source: 'value', value: 90 }, help: '0–180°.' },
  { type: 'speed', label: 'Motor speed', kind: 'action', outs: ['out'], props: { part: '', source: 'fixed', value: 100 }, help: '−100 % to 100 %.' },
  { type: 'tone', label: 'Play a tone', kind: 'action', outs: ['out'], props: { part: '', freq: 440, secs: 0.2 }, help: 'Buzzers.' },
  { type: 'display', label: 'Show on a display', kind: 'action', outs: ['out'], props: { part: '', source: 'value', value: '', line: 1 }, help: '4-digit and 16×2 displays.' },
  { type: 'emit', label: 'Tell the exhibit', kind: 'action', outs: ['out'], props: { name: 'pressed', source: 'value', value: 1 }, help: 'Triggers the exhibit’s “a circuit sends an event” rules.' },
  { type: 'print', label: 'Print', kind: 'action', outs: ['out'], props: { source: 'value', value: '' }, help: 'Shows a line in the serial monitor.' },
];

export function flowDef(type: string): FlowDef | undefined {
  return FLOW_NODES.find((d) => d.type === type);
}

export function compileFlow(flow: CircuitFlow | undefined, notes: CompileNote[] = []): Ast {
  const ast: Ast = { vars: [], scripts: [] };
  if (!flow) return ast;
  const byId = new Map(flow.nodes.map((n) => [n.id, n]));
  const outs = (id: string, port: string) =>
    flow.links
      .filter((l) => l.from === id && l.port === port)
      .map((l) => byId.get(l.to))
      .filter((n): n is NonNullable<typeof n> => !!n)
      .sort((a, b) => a.y - b.y);
  const valueOf = (p: Record<string, any>): CExpr => (p.source === 'value' ? { op: 'msg' } : typeof p.value === 'string' && p.value !== '' && !isNaN(Number(p.value)) ? Number(p.value) : p.value ?? 0);
  const readOf = (s: string): CExpr => {
    if (!s || s === 'value') return { op: 'msg' };
    const i = s.lastIndexOf(':');
    return { op: 'read', part: s.slice(0, i), prop: s.slice(i + 1) };
  };
  const counters = new Set<string>();
  const chain = (id: string, port: string, seen: Set<string>): CStmt[] => {
    const out: CStmt[] = [];
    for (const n of outs(id, port)) {
      if (seen.has(n.id)) {
        notes.push({ level: 'warn', text: `The flow loops back to “${flowDef(n.type)?.label ?? n.type}”: use Repeat instead` });
        continue;
      }
      const s2 = new Set(seen).add(n.id);
      const p = n.props;
      switch (n.type) {
        case 'wait': out.push({ op: 'wait', secs: Number(p.secs) || 0 }, ...chain(n.id, 'out', s2)); break;
        case 'if': out.push({ op: 'if', c: { op: 'bin', o: p.op ?? '>', a: readOf(p.left), b: Number(p.right) || 0 }, then: chain(n.id, 'yes', s2), else: chain(n.id, 'no', s2) }); break;
        case 'repeat': out.push({ op: 'repeat', n: Number(p.times) || 1, body: chain(n.id, 'each', s2) }, ...chain(n.id, 'done', s2)); break;
        case 'map': out.push({ op: 'msg', v: { op: 'fn', f: 'map', args: [{ op: 'msg' }, Number(p.inLow) || 0, Number(p.inHigh) || 100, Number(p.outLow) || 0, Number(p.outHigh) || 0] } }, ...chain(n.id, 'out', s2)); break;
        case 'random': out.push({ op: 'msg', v: { op: 'fn', f: 'random', args: [Number(p.low) || 0, Number(p.high) || 1] } }, ...chain(n.id, 'out', s2)); break;
        case 'counter': {
          const name = String(p.name || 'count');
          counters.add(name);
          out.push({ op: 'change', name, by: Number(p.step) || 1 }, { op: 'msg', v: { op: 'var', name } }, ...chain(n.id, 'out', s2));
          break;
        }
        case 'out': out.push({ op: 'out', part: p.part, state: p.state ?? 'on' }, ...chain(n.id, 'out', s2)); break;
        case 'level': out.push({ op: 'level', part: p.part, v: valueOf(p) }, ...chain(n.id, 'out', s2)); break;
        case 'color': out.push({ op: 'color', part: p.part, v: p.color ?? '#ff0000' }, ...chain(n.id, 'out', s2)); break;
        case 'rainbow': out.push({ op: 'rainbow', part: p.part, v: valueOf(p) }, ...chain(n.id, 'out', s2)); break;
        case 'angle': out.push({ op: 'angle', part: p.part, v: valueOf(p) }, ...chain(n.id, 'out', s2)); break;
        case 'speed': out.push({ op: 'speed', part: p.part, v: valueOf(p) }, ...chain(n.id, 'out', s2)); break;
        case 'tone': out.push({ op: 'tone', part: p.part, f: Number(p.freq) || 440, secs: Number(p.secs) || 0.2 }, ...chain(n.id, 'out', s2)); break;
        case 'display': out.push({ op: 'text', part: p.part, v: valueOf(p), row: (Number(p.line) || 1) - 1 }, ...chain(n.id, 'out', s2)); break;
        case 'emit': out.push({ op: 'emit', name: String(p.name || 'event'), v: valueOf(p) }, ...chain(n.id, 'out', s2)); break;
        case 'print': out.push({ op: 'print', v: valueOf(p) }, ...chain(n.id, 'out', s2)); break;
        default: notes.push({ level: 'warn', text: `“${flowDef(n.type)?.label ?? n.type}” cannot follow another node` });
      }
    }
    return out;
  };
  for (const n of [...flow.nodes].sort((a, b) => a.y - b.y)) {
    const p = n.props;
    let on: CTrigger | null = null;
    switch (n.type) {
      case 'start': on = { on: 'start' }; break;
      case 'every': on = { on: 'every', secs: Math.max(0.01, Number(p.secs) || 1) }; break;
      case 'press': on = { on: 'press', part: p.part, what: p.what === 'released' ? 'released' : 'pressed' }; break;
      case 'threshold':
      case 'change': {
        const s = String(p.read ?? '');
        const i = s.lastIndexOf(':');
        on = n.type === 'change' ? { on: 'change', part: s.slice(0, i), prop: s.slice(i + 1) } : { on: p.dir === 'below' ? 'below' : 'above', part: s.slice(0, i), prop: s.slice(i + 1), value: Number(p.value) || 0 };
        break;
      }
      case 'message': on = { on: 'message', name: String(p.name || 'go') }; break;
    }
    if (on) ast.scripts.push({ on, body: chain(n.id, 'out', new Set([n.id])) });
  }
  ast.vars = [...counters].map((name) => ({ name, value: 0 }));
  return ast;
}

// ---------------------------------------------------------------- light and motion sequence

/** Properties a sequence track can animate, by part type. */
export const SEQ_PROPS: Record<string, { prop: string; label: string; min: number; max: number; color?: boolean; ease: 'step' | 'linear' }[]> = {
  led: [{ prop: 'level', label: 'brightness %', min: 0, max: 100, ease: 'linear' }],
  [BUILTIN_LED]: [{ prop: 'on', label: 'on / off', min: 0, max: 1, ease: 'step' }],
  rgbled: [{ prop: 'color', label: 'colour', min: 0, max: 0xffffff, color: true, ease: 'linear' }],
  neopixel: [{ prop: 'color', label: 'colour', min: 0, max: 0xffffff, color: true, ease: 'linear' }, { prop: 'rainbow', label: 'rainbow shift °', min: 0, max: 360, ease: 'linear' }],
  servo: [{ prop: 'angle', label: 'angle °', min: 0, max: 180, ease: 'linear' }],
  motor: [{ prop: 'speed', label: 'speed %', min: -100, max: 100, ease: 'linear' }],
  relay: [{ prop: 'on', label: 'on / off', min: 0, max: 1, ease: 'step' }],
  buzzer: [{ prop: 'tone', label: 'tone Hz (0 = silent)', min: 0, max: 2000, ease: 'step' }],
  display4: [{ prop: 'number', label: 'number', min: -999, max: 9999, ease: 'step' }],
  // Loads switched through a transistor, MOSFET or relay: a level where speed or strength can vary.
  dcmotor: [{ prop: 'level', label: 'speed %', min: 0, max: 100, ease: 'linear' }],
  fan: [{ prop: 'level', label: 'speed %', min: 0, max: 100, ease: 'linear' }],
  vibration: [{ prop: 'level', label: 'strength %', min: 0, max: 100, ease: 'linear' }],
  pump: [{ prop: 'level', label: 'speed %', min: 0, max: 100, ease: 'linear' }],
  lamp: [{ prop: 'level', label: 'brightness %', min: 0, max: 100, ease: 'linear' }],
  solenoid: [{ prop: 'on', label: 'on / off', min: 0, max: 1, ease: 'step' }],
  valve: [{ prop: 'on', label: 'open / closed', min: 0, max: 1, ease: 'step' }],
  relay5: [{ prop: 'on', label: 'on / off', min: 0, max: 1, ease: 'step' }],
  mosmod: [{ prop: 'level', label: 'output %', min: 0, max: 100, ease: 'linear' }],
};

export function compileSequence(c: Circuit, seq: CircuitSequence | undefined, notes: CompileNote[] = []): Ast {
  const ast: Ast = { vars: [], scripts: [] };
  if (!seq || !seq.tracks.length) return ast;
  const dur = Math.max(0.1, seq.duration);
  // t = seconds since the sequence started (wrapped when it loops).
  const t: CExpr = seq.loop
    ? { op: 'bin', o: '%', a: { op: 'bin', o: '-', a: { op: 'time' }, b: { op: 'var', name: '__seq_t0' } }, b: dur }
    : { op: 'bin', o: '-', a: { op: 'time' }, b: { op: 'var', name: '__seq_t0' } };
  const body: CStmt[] = [];
  seq.tracks.forEach((tr, i) => {
    const part = tr.part === BUILTIN_LED ? { type: BUILTIN_LED } : c.parts.find((p) => p.id === tr.part);
    if (!part) return;
    const meta = SEQ_PROPS[part.type]?.find((m) => m.prop === tr.property);
    if (!meta || !tr.keys.length) return;
    const keys = [...tr.keys].sort((a, b) => a.at - b.at).map((k) => [k.at, meta.color ? (typeof k.value === 'string' ? parseInt(k.value.replace('#', ''), 16) : Number(k.value)) : Number(k.value), k.ease]);
    const v: CExpr = { op: 'interp', keys, t, color: !!meta.color };
    const last = `__seq_${i}`;
    ast.vars.push({ name: last, value: -1 });
    let act: CStmt[];
    const cur: CExpr = { op: 'var', name: `__seq_v${i}` };
    switch (tr.property) {
      case 'level': act = [{ op: 'level', part: tr.part, v: cur }]; break;
      case 'on': act = [{ op: 'if', c: cur, then: [{ op: 'out', part: tr.part, state: 'on' }], else: [{ op: 'out', part: tr.part, state: 'off' }] }]; break;
      case 'color': act = [{ op: 'color', part: tr.part, v: cur }]; break;
      case 'rainbow': act = [{ op: 'rainbow', part: tr.part, v: cur }]; break;
      case 'angle': act = [{ op: 'angle', part: tr.part, v: cur }]; break;
      case 'speed': act = [{ op: 'speed', part: tr.part, v: cur }]; break;
      case 'tone': act = [{ op: 'if', c: { op: 'bin', o: '>', a: cur, b: 0 }, then: [{ op: 'tone', part: tr.part, f: cur }], else: [{ op: 'silence', part: tr.part }] }]; break;
      case 'number': act = [{ op: 'text', part: tr.part, v: { op: 'fn', f: 'round', args: [cur] } }]; break;
      default: return;
    }
    ast.vars.push({ name: `__seq_v${i}`, value: 0 });
    // Only write when the value changes (tones and displays would stutter otherwise).
    body.push({ op: 'set', name: `__seq_v${i}`, v: meta.color || meta.ease === 'step' ? v : { op: 'fn', f: 'round', args: [v] } }, { op: 'if', c: { op: 'bin', o: '!=', a: cur, b: { op: 'var', name: last } }, then: [...act, { op: 'set', name: last, v: cur }], else: [] });
  });
  if (!body.length) {
    notes.push({ level: 'info', text: 'The sequence has no keys yet' });
    return ast;
  }
  ast.vars.push({ name: '__seq_t0', value: 0 });
  const run: CStmt[] = [{ op: 'set', name: '__seq_t0', v: { op: 'time' } }];
  for (let i = 0; i < seq.tracks.length; i++) run.push({ op: 'set', name: `__seq_${i}`, v: -1 });
  const loop: CStmt = seq.loop
    ? { op: 'forever', body: [...body, { op: 'wait', secs: 0.02 }] }
    : { op: 'while', c: { op: 'bin', o: '<=', a: t, b: dur }, body: [...body, { op: 'wait', secs: 0.02 }] };
  run.push(loop);
  if (!seq.loop) {
    // Land exactly on the last keys.
    run.push({ op: 'set', name: '__seq_t0', v: { op: 'bin', o: '-', a: { op: 'time' }, b: dur } }, ...body);
  }
  if (seq.start === 'button' && seq.startPart) ast.scripts.push({ on: { on: 'press', part: seq.startPart, what: 'pressed' }, body: run });
  else ast.scripts.push({ on: { on: 'start' }, body: run });
  return ast;
}

/** The program of a circuit as parts and events, from whichever way it is written. */
export function compileProgram(c: Circuit, notes: CompileNote[] = []): Ast | null {
  switch (c.program.mode) {
    case 'blocks': return compileBlocks(c.program.blocks, notes);
    case 'flow': return compileFlow(c.program.flow, notes);
    case 'sequence': return compileSequence(c, c.program.sequence, notes);
  }
  return null;
}
