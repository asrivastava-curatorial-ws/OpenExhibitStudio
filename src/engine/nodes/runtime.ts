// Runs a node network: operators cook when something asks for their output (once per frame),
// parameters come from constants, JavaScript expressions, channel binds or live values, and
// scripts can read and drive the exhibit.

import type { Action, CustomParam, Network, Op } from '../../shared/model';
import { OPS, type CookResult, type NParam, type Channels } from './types';
import type { LiveRenderer } from '../live/registry';
import { tempoOf, beats } from '../live/timing';

/** How a network talks to the exhibit (variables, events, hardware, live values). */
export interface NodesBridge {
  /** Only one renderer per installation sends to the exhibit (Studio's editor, or the main Runner window). */
  primary: boolean;
  vars(): Record<string, any>;
  channels(): Record<string, number>;
  setVar(name: string, value: unknown): void;
  emit(name: string, value: unknown): void;
  output(channel: string, value: number): void;
  setParam(path: string, value: unknown): void;
  /** MIDI, OSC and DMX controls seen by the core (input id → value). */
  controls?(): Record<string, number>;
  /** Runs exhibit actions (go to a scene, launch mixer clips, the timecode, web requests …). */
  act?(actions: Action[]): void;
}

export interface OpState {
  result: CookResult | null;
  frame: number;
  cooking: boolean;
  error: string;
  ms: number;
  data: any;
}

export interface LogLine {
  at: number;
  op: string;
  text: string;
  level: 'info' | 'error';
}

function noise1(x: number, y = 0): number {
  const h = (a: number, b: number) => {
    const s = Math.sin(a * 127.1 + b * 311.7) * 43758.5453;
    return s - Math.floor(s);
  };
  const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
  const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy);
  const a = h(ix, iy), b = h(ix + 1, iy), c = h(ix, iy + 1), d = h(ix + 1, iy + 1);
  return (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v;
}

export interface Replica {
  index: number;
  count: number;
  /** The table row of this copy, by column name (or column number). */
  row: Record<string, string>;
  /** The name of the copy. */
  name: string;
}

const CUSTOM_KINDS: Record<string, NParam['kind']> = { float: 'float', int: 'int', bool: 'bool', color: 'color', menu: 'menu', text: 'text', xy: 'xy', xyz: 'xyz', pulse: 'pulse' };

/** A custom parameter of a COMP as an operator parameter (page Custom). */
export function customParam(c: CustomParam): NParam {
  const opts = c.kind === 'menu' ? String(c.options ?? '').split(',').map((x) => x.trim()).filter(Boolean) : [];
  return {
    key: c.key, label: c.label || c.key, kind: CUSTOM_KINDS[c.kind] ?? 'float', page: 'Custom', default: c.kind === 'menu' && !opts.includes(String(c.default)) ? opts[0] ?? '' : c.default,
    min: c.min ?? 0, max: c.max ?? 1, options: opts.length ? opts.map((o) => [o, o] as [string, string]) : undefined,
  };
}

export class NetworkRuntime {
  frame = 0;
  time = 0;
  dt = 0;
  states = new Map<string, OpState>();
  byId = new Map<string, Op>();
  /** Parent component id of each operator ('' = the network root). */
  parentOf = new Map<string, string>();
  log: LogLine[] = [];
  /** Cooking paused (Studio's timeline bar). */
  paused = false;
  private exprs = new Map<string, ((scope: any) => any) | Error>();
  /** Parameter values and DAT contents set by scripts while running (not saved in the exhibit). */
  overrides = new Map<string, any>();
  datOverrides = new Map<string, { text?: string; table?: string[][] }>();
  /** Operators made while running (Replicator copies), by id: not in the exhibit file. */
  virtual = new Map<string, { op: Op; parent: string; owner: string; source?: string }>();
  /** What each Replicator copy is (by the id of its top operator). */
  replicas = new Map<string, Replica>();
  /** Pictures given by whoever runs the network (a mixer effect's input, for Effect In). */
  external = new Map<string, CookResult>();
  /** Values given with them (the effect's own parameters, for Effect In's channels). */
  externalParams: Record<string, unknown> = {};

  constructor(public net: Network, public live: LiveRenderer, public bridge: NodesBridge) {
    this.setNetwork(net);
  }

  setNetwork(net: Network) {
    this.net = net;
    this.byId.clear();
    this.parentOf.clear();
    const walk = (ops: Op[], parent: string) => {
      for (const o of ops) {
        this.byId.set(o.id, o);
        this.parentOf.set(o.id, parent);
        if (o.children) walk(o.children, o.id);
      }
    };
    walk(net.ops, '');
    // Copies made while running stay while the operator that made them does.
    for (const [id, v] of this.virtual) {
      if (this.byId.has(v.owner)) {
        this.byId.set(id, v.op);
        this.parentOf.set(id, v.parent);
      } else {
        this.virtual.delete(id);
        this.replicas.delete(id);
      }
    }
    for (const [id, st] of this.states) {
      if (!this.byId.has(id)) {
        this.disposeState(id, st);
        this.states.delete(id);
      }
    }
  }

  print(op: string, text: string, level: LogLine['level'] = 'info') {
    this.log.push({ at: this.time, op, text, level });
    if (this.log.length > 500) this.log.splice(0, 100);
  }

  state(id: string): OpState {
    let s = this.states.get(id);
    if (!s) {
      s = { result: null, frame: -1, cooking: false, error: '', ms: 0, data: {} };
      this.states.set(id, s);
    }
    return s;
  }

  /** Siblings of an operator (its component's children, or the root). */
  siblings(id: string): Op[] {
    const parent = this.parentOf.get(id) ?? '';
    return parent ? this.byId.get(parent)?.children ?? [] : this.net.ops;
  }

  /** Finds an operator by name from `from` (sibling), path `a/b`, absolute `/a/b`, or id. */
  resolve(name: string, from = ''): Op | undefined {
    if (!name) return undefined;
    if (this.byId.has(name)) return this.byId.get(name);
    const scope = from ? this.siblings(from) : this.net.ops;
    const parts = name.split('/').filter(Boolean);
    let list = name.startsWith('/') ? this.net.ops : scope;
    let found: Op | undefined;
    for (const part of parts) {
      if (part === '..') continue;
      found = list.find((o) => o.name === part);
      if (!found) return undefined;
      list = found.children ?? [];
    }
    return found;
  }

  begin(t: number, dt: number) {
    this.frame++;
    this.time = t / 1000;
    this.dt = dt;
    if (this.paused) return;
    for (const op of this.byId.values()) if (OPS[op.type]?.always) this.cook(op.id);
  }

  /** End of a frame: feedback operators keep this frame's picture of their target. */
  end() {
    if (this.paused) return;
    for (const op of this.byId.values()) {
      const def = OPS[op.type];
      (def as any)?.endFrame?.(this, op, this.state(op.id));
    }
  }

  /** The operator a layer or clip shows: the network's chosen output, else the display-flagged TOP. */
  outputOp(): Op | undefined {
    if (this.net.output) {
      const o = this.byId.get(this.net.output) ?? this.resolve(this.net.output);
      if (o) return o;
    }
    const tops = this.net.ops.filter((o) => o.family === 'TOP');
    return tops.find((o) => o.flags?.display) ?? tops.find((o) => o.type === 'out') ?? tops[tops.length - 1];
  }

  params(op: Op): NParam[] {
    const def = OPS[op.type];
    if (!def) return [];
    const base: NParam[] = (def as any).paramsFor ? (def as any).paramsFor(op) : def.params;
    return op.custom?.length ? [...base, ...op.custom.filter((c) => !base.some((b) => b.key === c.key)).map(customParam)] : base;
  }

  /** Adds operators made while running (with their children), owned by another operator. */
  addVirtual(op: Op, parent: string, owner: string, sources?: Map<string, string>) {
    const add = (o: Op, par: string) => {
      this.virtual.set(o.id, { op: o, parent: par, owner, source: sources?.get(o.id) });
      this.byId.set(o.id, o);
      this.parentOf.set(o.id, par);
      for (const c of o.children ?? []) add(c, o.id);
    };
    add(op, parent);
  }

  /** Forgets operators made while running (and their state). */
  dropVirtual(id: string) {
    const v = this.virtual.get(id);
    if (!v) return;
    const drop = (o: Op) => {
      for (const c of o.children ?? []) drop(c);
      this.virtual.delete(o.id);
      this.byId.delete(o.id);
      this.parentOf.delete(o.id);
      this.replicas.delete(o.id);
      const st = this.states.get(o.id);
      if (st) {
        this.disposeState(o.id, st);
        this.states.delete(o.id);
      }
    };
    drop(v.op);
  }

  /** The Replicator copy an operator belongs to (itself or a component it is in). */
  replicaOf(id: string): Replica | null {
    for (let cur: string | undefined = id; cur; cur = this.parentOf.get(cur)) {
      const r = this.replicas.get(cur);
      if (r) return r;
    }
    return null;
  }

  // ------------------------------------------------------------ expressions

  scope(op: Op): any {
    const rt = this;
    const opApi = (name: string) => {
      const target = rt.resolve(name, op.id);
      if (!target) throw new Error(`no operator “${name}”`);
      return rt.api(target);
    };
    const firstComp = rt.live.doc()?.compositions?.[0];
    const tempo = firstComp ? tempoOf(firstComp, rt.live.params()) : { bpm: 120, at: 0 };
    const t = rt.time * 1000;
    return {
      me: rt.api(op),
      op: opApi,
      /** The component this operator is in (parent(2): the one around that), or null at the top. */
      parent: (levels = 1) => {
        let id: string | undefined = op.id;
        for (let i = 0; i < Math.max(1, Math.round(levels)); i++) {
          id = rt.parentOf.get(id ?? '');
          if (!id) return null;
        }
        const p = rt.byId.get(id!);
        return p ? rt.api(p) : null;
      },
      /** In a Replicator copy: its index, the number of copies, and its row of the table (by column name); count 0 elsewhere. */
      replica: rt.replicaOf(op.id) ?? { index: 0, count: 0, row: {}, name: op.name },
      absTime: { seconds: rt.time, frame: rt.frame },
      time: rt.time,
      frame: rt.frame,
      tempo: { bpm: tempo.bpm, beat: beats(tempo, t), bar: beats(tempo, t) / (firstComp?.beatsPerBar || 4) },
      audio: rt.live.audio().bands,
      var: (n: string) => rt.bridge.vars()[n],
      param: (path: string) => rt.live.params()[path],
      chan: (n: string) => rt.bridge.channels()[n] ?? 0,
      noise: noise1,
      fit: (v: number, a: number, b: number, c: number, d: number) => c + ((v - a) / (b - a || 1)) * (d - c),
      clamp: (v: number, a: number, b: number) => Math.min(Math.max(v, a), b),
      lerp: (a: number, b: number, k: number) => a + (b - a) * k,
      rand: (seed: number) => {
        const x = Math.sin(seed * 12.9898) * 43758.5453;
        return x - Math.floor(x);
      },
      Math,
      sin: Math.sin, cos: Math.cos, abs: Math.abs, floor: Math.floor, round: Math.round, min: Math.min, max: Math.max, PI: Math.PI,
      print: (...a: any[]) => rt.print(op.name, a.map(String).join(' ')),
      /** The exhibit (changes are sent by the main renderer only). */
      exhibit: {
        get vars() {
          return rt.bridge.vars();
        },
        get channels() {
          return rt.bridge.channels();
        },
        set: (name: string, value: unknown) => rt.bridge.primary && rt.bridge.setVar(name, value),
        emit: (name: string, value: unknown = null) => rt.bridge.primary && rt.bridge.emit(name, value),
        output: (channel: string, value: number) => rt.bridge.primary && rt.bridge.output(channel, value),
        param: (path: string, value: unknown) => rt.bridge.primary && rt.bridge.setParam(path, value),
        act: (actions: Action | Action[]) => rt.bridge.primary && rt.bridge.act?.(Array.isArray(actions) ? actions : [actions]),
      },
    };
  }

  /** What scripts and expressions see of an operator. */
  api(op: Op): any {
    const rt = this;
    const base: any = {
      name: op.name,
      id: op.id,
      type: op.type,
      family: op.family,
      get par() {
        const values = rt.paramValues(op);
        return new Proxy(values, {
          set(_t, key: string, value) {
            rt.overrides.set(`${op.id}.${key}`, value);
            return true;
          },
        });
      },
      get chans(): Channels | undefined {
        return rt.cook(op.id)?.chans;
      },
      get numChans() {
        return rt.cook(op.id)?.chans?.names.length ?? 0;
      },
      chan(n: string | number) {
        const c = rt.cook(op.id)?.chans;
        if (!c) return 0;
        const i = typeof n === 'number' ? n : c.names.indexOf(n);
        return i >= 0 ? c.values[i]?.[0] ?? 0 : 0;
      },
      samples(n: string | number) {
        const c = rt.cook(op.id)?.chans;
        if (!c) return [];
        const i = typeof n === 'number' ? n : c.names.indexOf(n);
        return i >= 0 ? Array.from(c.values[i] ?? []) : [];
      },
      get width() {
        return rt.cook(op.id)?.w ?? 0;
      },
      get height() {
        return rt.cook(op.id)?.h ?? 0;
      },
      get rows() {
        return rt.cook(op.id)?.table?.rows ?? [];
      },
      get numRows() {
        return rt.cook(op.id)?.table?.rows.length ?? 0;
      },
      get numCols() {
        return Math.max(0, ...(rt.cook(op.id)?.table?.rows.map((r) => r.length) ?? [0]));
      },
      cell(r: number | string, c: number | string) {
        const rows = rt.cook(op.id)?.table?.rows ?? [];
        const ri = typeof r === 'number' ? r : rows.findIndex((x) => x[0] === r);
        const ci = typeof c === 'number' ? c : (rows[0] ?? []).indexOf(c);
        return rows[ri]?.[ci] ?? '';
      },
      get text() {
        const res = rt.cook(op.id);
        return res?.text ?? res?.table?.rows.map((r) => r.join('\t')).join('\n') ?? '';
      },
      /** Changes a DAT's text or table from a script. */
      setText(text: string) {
        rt.datOverrides.set(op.id, { text: String(text) });
      },
      setCell(r: number, c: number, v: unknown) {
        const cur = rt.datOverrides.get(op.id)?.table ?? structuredClone(op.table ?? []);
        while (cur.length <= r) cur.push([]);
        cur[r][c] = String(v);
        rt.datOverrides.set(op.id, { table: cur });
      },
      pulse(key: string) {
        rt.state(op.id).data.pulses = { ...(rt.state(op.id).data.pulses ?? {}), [key]: rt.frame + 1 };
      },
    };
    for (const [name, fn] of Object.entries(OPS[op.type]?.methods ?? {})) base[name] = (...args: any[]) => fn(rt, op, rt.state(op.id), ...args);
    // op('lfo1')['chan1'] and op('lfo1').chan1 read channels.
    return new Proxy(base, {
      get(t, key: string) {
        if (key in t) return t[key];
        if (typeof key !== 'string') return undefined;
        const c = rt.cook(op.id)?.chans;
        if (c) {
          const i = c.names.indexOf(key);
          if (i >= 0) return c.values[i]?.[0] ?? 0;
        }
        return undefined;
      },
    });
  }

  evalExpr(op: Op, key: string, code: string): any {
    const cacheKey = code;
    let fn = this.exprs.get(cacheKey);
    if (!fn) {
      try {
        // eslint-disable-next-line no-new-func
        fn = new Function('scope', `with (scope) { return (${code}\n); }`) as (scope: any) => any;
      } catch (e) {
        fn = e as Error;
      }
      this.exprs.set(cacheKey, fn);
    }
    if (fn instanceof Error) throw new Error(`${key}: ${fn.message}`);
    return fn(this.scope(op));
  }

  /** Final parameter values of an operator this frame. */
  paramValues(op: Op): Record<string, any> {
    const out: Record<string, any> = {};
    const live = this.live.params();
    for (const pd of this.params(op)) {
      const k = pd.key;
      // A copy made by a Replicator follows the live values (and script changes) of its original
      // too, unless it has its own: MIDI on the template drives every copy.
      const own = `${op.id}.${k}`;
      const orig = this.virtual.get(op.id)?.source;
      const livePath = orig && !(own in live) ? `${orig}.${k}` : own;
      const override = this.overrides.has(own) ? own : orig && this.overrides.has(`${orig}.${k}`) ? `${orig}.${k}` : '';
      let v: any = op.params?.[k] ?? pd.default;
      const bind = op.binds?.[k];
      const expr = op.exprs?.[k];
      if (livePath in live) v = live[livePath];
      else if (override) v = this.overrides.get(override);
      else if (bind) {
        const src = this.byId.get(bind.op) ?? this.resolve(bind.op, op.id);
        if (src && src.id !== op.id) {
          const c = this.cook(src.id)?.chans;
          const i = c ? c.names.indexOf(bind.chan) : -1;
          if (c && i >= 0) v = c.values[i][0];
        }
      } else if (expr) {
        try {
          v = this.evalExpr(op, k, expr);
        } catch (e) {
          this.state(op.id).error = `Expression for ${pd.label}: ${(e as Error).message}`;
        }
      }
      if (pd.kind === 'pulse') {
        const pulses = this.state(op.id).data.pulses ?? {};
        v = pulses[k] === this.frame || (livePath in live && live[livePath] && this.state(op.id).data[`pulse:${k}`] !== live[livePath]) ? 1 : 0;
        if (livePath in live) this.state(op.id).data[`pulse:${k}`] = live[livePath];
      }
      out[k] = v;
    }
    return out;
  }

  // ------------------------------------------------------------ cooking

  cook(id: string): CookResult | null {
    const op = this.byId.get(id);
    if (!op) return null;
    const st = this.state(id);
    if (st.frame === this.frame || this.paused) return st.result;
    if (st.cooking) return st.result; // a loop: last frame's result
    const def = OPS[op.type];
    if (!def) {
      st.error = `Unknown operator type ${op.type}`;
      return null;
    }
    if (op.flags?.lock && st.result) {
      st.frame = this.frame;
      return st.result;
    }
    st.cooking = true;
    const t0 = performance.now();
    try {
      const inputs = op.inputs.map((iid) => (iid ? this.cook(iid) : null));
      if (op.flags?.bypass && inputs[0]) {
        st.result = inputs[0];
      } else {
        const prevError = st.error;
        st.error = '';
        const p = this.paramValues(op);
        const fw = Number(p.resw) || 0, fh = Number(p.resh) || 0;
        const first = inputs.find((x) => x?.w && x?.h);
        const w = fw > 0 ? fw : first?.w ?? this.net.resolution[0];
        const h = fh > 0 ? fh : first?.h ?? this.net.resolution[1];
        st.result = def.cook({ rt: this, op, state: st, p, inputs, time: this.time, dt: this.dt, frame: this.frame, w: Math.max(1, Math.round(w)), h: Math.max(1, Math.round(h)) });
        if (st.error && st.error !== prevError) this.print(op.name, st.error, 'error');
      }
    } catch (e) {
      const msg = (e as Error).message ?? String(e);
      if (msg !== st.error) this.print(op.name, msg, 'error');
      st.error = msg;
    } finally {
      st.cooking = false;
      st.frame = this.frame;
      st.ms = st.ms * 0.9 + (performance.now() - t0) * 0.1;
    }
    return st.result;
  }

  /** Runs JavaScript in the network (the textport). */
  run(code: string, at?: Op): any {
    const scope = this.scope(at ?? this.net.ops[0] ?? ({ id: '', name: 'textport', type: 'text', family: 'DAT', x: 0, y: 0, inputs: [], params: {} } as Op));
    // eslint-disable-next-line no-new-func
    const fn = new Function('scope', `with (scope) { return eval(${JSON.stringify(code)}); }`);
    return fn(scope);
  }

  private disposeState(id: string, st: OpState) {
    const op = this.byId.get(id);
    const def = op ? OPS[op.type] : undefined;
    try {
      def?.dispose?.(st);
    } catch {
      /* ignore */
    }
    const d = st.data;
    for (const v of Object.values(d ?? {})) (v as any)?.dispose?.();
  }

  dispose() {
    for (const [id, st] of this.states) this.disposeState(id, st);
    this.states.clear();
  }
}
