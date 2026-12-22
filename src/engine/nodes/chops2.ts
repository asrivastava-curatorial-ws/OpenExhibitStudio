// More CHOPs: motion (Spring, Slope, Delay, Trail, Hold, Envelope), reshaping (Fan, Shuffle,
// Resample, Trim, Join, Lookup, Switch, Cross, Analyze, Function), sources (Clock, Random, Info)
// and conversions from pictures and geometry (TOP to CHOP, SOP to CHOP).

import { defineOp, P, chans, type CookCtx, type Channels } from './types';
import { first, mapChans, hash } from './chops';
import { readPicture } from './tops2';

const EMPTY: Channels = { names: [], values: [] };

/** Per-channel state kept by name, with one slot per sample. */
function slots(ctx: CookCtx, key: string, name: string, n: number, init: (i: number) => number): Float32Array {
  const map = (ctx.state.data[key] ??= {}) as Record<string, Float32Array>;
  let a = map[name];
  if (!a || a.length !== n) {
    a = map[name] = new Float32Array(n);
    for (let i = 0; i < n; i++) a[i] = init(i);
  }
  return a;
}

// ---------------------------------------------------------------- motion

defineOp({
  type: 'spring', family: 'CHOP', label: 'Spring', group: 'Filters', inputs: [1, 1], help: 'Follows its input like a weight on a spring: overshoots and settles.',
  params: [P.f('k', 'Spring strength', 40, 0.01, 1000), P.f('mass', 'Mass', 1, 0.01, 100), P.f('damping', 'Damping', 4, 0, 200), P.pulse('reset', 'Reset to the input')],
  cook(ctx) {
    const c = first(ctx);
    const k = Number(ctx.p.k) || 0, m = Math.max(0.01, Number(ctx.p.mass) || 1), d = Number(ctx.p.damping) || 0;
    const steps = Math.max(1, Math.min(32, Math.ceil(ctx.dt * 240)));
    const h = Math.min(0.1, ctx.dt) / steps;
    return { chans: { names: [...c.names], values: c.values.map((arr, ci) => {
      const name = c.names[ci];
      const x = slots(ctx, 'x', name, arr.length, (i) => arr[i]);
      const v = slots(ctx, 'v', name, arr.length, () => 0);
      const out = new Float32Array(arr.length);
      for (let i = 0; i < arr.length; i++) {
        if (ctx.p.reset) {
          x[i] = arr[i];
          v[i] = 0;
        }
        for (let s = 0; s < steps; s++) {
          const a = (k * (arr[i] - x[i]) - d * v[i]) / m;
          v[i] += a * h;
          x[i] += v[i] * h;
        }
        out[i] = x[i];
      }
      return out;
    }) } };
  },
});

defineOp({
  type: 'slope', family: 'CHOP', label: 'Slope', group: 'Filters', inputs: [1, 1], help: 'How fast each channel changes, per second (position → speed → acceleration).',
  params: [],
  cook(ctx) {
    const c = first(ctx);
    return { chans: { names: [...c.names], values: c.values.map((arr, ci) => {
      const prev = slots(ctx, 'p', c.names[ci], arr.length, (i) => arr[i]);
      const last = slots(ctx, 'o', c.names[ci], arr.length, () => 0);
      const out = new Float32Array(arr.length);
      for (let i = 0; i < arr.length; i++) {
        out[i] = ctx.dt > 0 ? (arr[i] - prev[i]) / ctx.dt : last[i];
        prev[i] = arr[i];
        last[i] = out[i];
      }
      return out;
    }) } };
  },
});

defineOp({
  type: 'hold', family: 'CHOP', label: 'Hold', group: 'Filters', inputs: [2, 2], help: 'Keeps the first input\'s values from the moment the second input goes on (or while it is on).',
  params: [P.m('mode', 'Take values', [['on', 'When the second input goes on'], ['while', 'While it is on (hold when off)']]), P.f('threshold', 'On above', 0.5, -10, 10)],
  cook(ctx) {
    const c = first(ctx);
    const trig = (ctx.inputs[1]?.chans?.values[0]?.[0] ?? 0) > Number(ctx.p.threshold);
    const st = ctx.state.data;
    const take = ctx.p.mode === 'while' ? trig : trig && !st.was;
    st.was = trig;
    if (take || !st.held) st.held = { names: [...c.names], values: c.values.map((a) => Float32Array.from(a)) };
    return { chans: st.held as Channels };
  },
});

defineOp({
  type: 'delay', family: 'CHOP', label: 'Delay', group: 'Filters', inputs: [1, 1], help: 'Its input as it was some seconds ago.',
  params: [P.f('seconds', 'Delay (s)', 1, 0, 60)],
  cook(ctx) {
    const c = first(ctx);
    const st = ctx.state.data;
    const hist = (st.hist ??= []) as { t: number; c: Channels }[];
    hist.push({ t: ctx.time, c: { names: [...c.names], values: c.values.map((a) => Float32Array.from(a)) } });
    const want = ctx.time - Math.max(0, Number(ctx.p.seconds) || 0);
    while (hist.length > 1 && hist[1].t <= want) hist.shift();
    if (hist.length > 20000) hist.splice(0, hist.length - 20000);
    // The newest values at least that old (or the oldest kept, at the start).
    return { chans: hist[0].c };
  },
});

defineOp({
  type: 'trail', family: 'CHOP', label: 'Trail', group: 'Filters', inputs: [1, 1], help: 'The history of each channel over the last seconds, as samples (oldest first): for drawing graphs and trails.',
  params: [P.f('window', 'Seconds', 2, 0.05, 600), P.i('samples', 'Samples', 120, 2, 4096)],
  cook(ctx) {
    const c = first(ctx);
    const n = Math.max(2, Math.min(4096, Math.round(Number(ctx.p.samples) || 120)));
    const step = Math.max(1e-3, Number(ctx.p.window) || 1) / (n - 1);
    const st = ctx.state.data;
    if (st.n !== n || st.next === undefined || ctx.time - st.next > step * n || st.next - ctx.time > step * 2) {
      st.n = n;
      st.next = ctx.time;
      st.rings = {};
    }
    const rings = st.rings as Record<string, Float32Array>;
    while (ctx.time >= st.next) {
      c.names.forEach((name, i) => {
        let ring = rings[name];
        if (!ring) ring = rings[name] = new Float32Array(n).fill(c.values[i][0] ?? 0);
        ring.copyWithin(0, 1);
        ring[n - 1] = c.values[i][0] ?? 0;
      });
      st.next += step;
    }
    return { chans: { names: [...c.names], values: c.names.map((name, i) => rings[name] ?? new Float32Array(n).fill(c.values[i][0] ?? 0)), rate: 1 / step } };
  },
});

defineOp({
  type: 'envelope', family: 'CHOP', label: 'Envelope', group: 'Filters', inputs: [1, 1], help: 'The loudness of each channel: its peak or RMS over a time window (or over its samples).',
  params: [P.m('method', 'Measure', [['peak', 'Peak'], ['rms', 'RMS']]), P.m('over', 'Over', [['time', 'Time'], ['samples', 'Its samples']]), P.f('window', 'Window (s)', 0.25, 0.01, 30)],
  cook(ctx) {
    const c = first(ctx);
    const rms = ctx.p.method === 'rms';
    const measure = (xs: ArrayLike<number>) => {
      let p = 0, s = 0;
      for (let i = 0; i < xs.length; i++) {
        p = Math.max(p, Math.abs(xs[i]));
        s += xs[i] * xs[i];
      }
      return rms ? Math.sqrt(s / Math.max(1, xs.length)) : p;
    };
    if (ctx.p.over === 'samples') return { chans: chans([...c.names], c.values.map(measure)) };
    const hist = (ctx.state.data.hist ??= {}) as Record<string, { t: number; v: number }[]>;
    const win = Math.max(0.01, Number(ctx.p.window) || 0.25);
    return { chans: chans([...c.names], c.names.map((name, i) => {
      const h = (hist[name] ??= []);
      h.push({ t: ctx.time, v: c.values[i][0] ?? 0 });
      while (h.length > 1 && h[0].t < ctx.time - win) h.shift();
      return measure(h.map((x) => x.v));
    })) };
  },
});

// ---------------------------------------------------------------- reshaping

defineOp({
  type: 'fan', family: 'CHOP', label: 'Fan', group: 'Routing', inputs: [1, 1], help: 'Fan out: a number (0, 1, 2 …) turns one of N channels on. Fan in: which of the channels is on.',
  params: [P.m('mode', 'Direction', [['out', 'Out: number → channels'], ['in', 'In: channels → number']]), P.i('count', 'Channels (out)', 4, 1, 256), P.t('prefix', 'Names (out)', 'chan'), P.f('threshold', 'On above (in)', 0.5, -10, 10), P.f('none', 'When none is on (in)', -1, -1000, 1000)],
  cook(ctx) {
    const c = first(ctx);
    if (ctx.p.mode === 'in') {
      const i = c.values.findIndex((v) => (v[0] ?? 0) > Number(ctx.p.threshold));
      return { chans: chans(['index'], [i >= 0 ? i : Number(ctx.p.none)]) };
    }
    const n = Math.max(1, Math.min(256, Math.round(Number(ctx.p.count) || 1)));
    const at = Math.round(c.values[0]?.[0] ?? -1);
    return { chans: chans(Array.from({ length: n }, (_, i) => `${ctx.p.prefix || 'chan'}${i}`), Array.from({ length: n }, (_, i) => (i === at ? 1 : 0))) };
  },
});

defineOp({
  type: 'shuffle', family: 'CHOP', label: 'Shuffle', group: 'Routing', inputs: [1, 1], help: 'Turns samples into channels and back: split samples into channels, swap channels and samples, or join all channels into one.',
  params: [P.m('mode', 'Shuffle', [['split', 'Each sample its own channel'], ['swap', 'Swap channels and samples'], ['one', 'All channels into one channel']]), P.t('name', 'Name (one channel)', 'chan1')],
  cook(ctx) {
    const c = first(ctx);
    if (ctx.p.mode === 'one') {
      const total = c.values.reduce((a, v) => a + v.length, 0);
      const out = new Float32Array(total);
      let at = 0;
      for (const v of c.values) {
        out.set(v, at);
        at += v.length;
      }
      return { chans: { names: [String(ctx.p.name || 'chan1')], values: [out] } };
    }
    if (ctx.p.mode === 'swap') {
      const n = Math.max(0, ...c.values.map((v) => v.length));
      return { chans: { names: Array.from({ length: n }, (_, i) => `s${i}`), values: Array.from({ length: n }, (_, i) => Float32Array.from(c.values.map((v) => v[Math.min(i, v.length - 1)] ?? 0))) } };
    }
    const names: string[] = [], values: Float32Array[] = [];
    c.names.forEach((name, k) => c.values[k].forEach((x, i) => {
      names.push(c.values[k].length > 1 ? `${name}_${i}` : name);
      values.push(Float32Array.of(x));
    }));
    return { chans: { names, values } };
  },
});

function resample(v: Float32Array, n: number): Float32Array {
  const out = new Float32Array(n);
  if (!v.length) return out;
  for (let i = 0; i < n; i++) {
    const x = n > 1 ? (i / (n - 1)) * (v.length - 1) : 0;
    const a = Math.floor(x), f = x - a;
    out[i] = v[a] * (1 - f) + (v[Math.min(v.length - 1, a + 1)] ?? v[a]) * f;
  }
  return out;
}

defineOp({
  type: 'resample', family: 'CHOP', label: 'Resample', group: 'Filters', inputs: [1, 1], help: 'Gives each channel a new number of samples (smoothly in between).',
  params: [P.i('samples', 'Samples', 64, 1, 65536)],
  cook(ctx) {
    const c = first(ctx);
    const n = Math.max(1, Math.min(65536, Math.round(Number(ctx.p.samples) || 1)));
    return { chans: { names: [...c.names], values: c.values.map((v) => resample(v, n)) } };
  },
});

defineOp({
  type: 'trim', family: 'CHOP', label: 'Trim', group: 'Filters', inputs: [1, 1], help: 'Keeps part of each channel\'s samples (from–to, as fractions or sample numbers).',
  params: [P.m('unit', 'Unit', [['fraction', 'Fraction (0–1)'], ['index', 'Sample number']]), P.f('start', 'From', 0, 0, 65536), P.f('end', 'To', 1, 0, 65536)],
  cook(ctx) {
    const c = first(ctx);
    return { chans: { names: [...c.names], values: c.values.map((v) => {
      const frac = ctx.p.unit !== 'index';
      const a = Math.max(0, Math.round(frac ? Number(ctx.p.start) * (v.length - 1) : Number(ctx.p.start)));
      const b = Math.min(v.length - 1, Math.round(frac ? Number(ctx.p.end) * (v.length - 1) : Number(ctx.p.end)));
      return b >= a ? v.slice(a, b + 1) : new Float32Array(0);
    }) } };
  },
});

defineOp({
  type: 'join', family: 'CHOP', label: 'Join', group: 'Routing', inputs: [2, 4], help: 'Joins the samples of its inputs end to end (channels matched by name, else by order).',
  params: [],
  cook(ctx) {
    const list = ctx.inputs.map((x) => x?.chans).filter(Boolean) as Channels[];
    if (!list.length) return { chans: EMPTY };
    const base = list[0];
    return { chans: { names: [...base.names], values: base.names.map((name, i) => {
      const parts = list.map((c) => c.values[c.names.indexOf(name) >= 0 ? c.names.indexOf(name) : i]).filter(Boolean) as Float32Array[];
      const out = new Float32Array(parts.reduce((a, p) => a + p.length, 0));
      let at = 0;
      for (const p of parts) {
        out.set(p, at);
        at += p.length;
      }
      return out;
    }) } };
  },
});

defineOp({
  type: 'lookupchop', family: 'CHOP', label: 'Lookup', group: 'Filters', inputs: [2, 2], help: 'Looks up values in the second input\'s samples (a curve or table) at the first input\'s values (0–1 across, or sample numbers).',
  params: [P.m('index', 'First input gives', [['fraction', 'A place from 0 to 1'], ['sample', 'A sample number']]), P.b('smooth', 'Smooth between samples', true)],
  cook(ctx) {
    const idx = first(ctx);
    const table = ctx.inputs[1]?.chans;
    if (!table || !idx.names.length) return { chans: EMPTY };
    return { chans: chans([...table.names], table.values.map((v, j) => {
      const at = idx.values[Math.min(j, idx.values.length - 1)]?.[0] ?? 0;
      if (!v.length) return 0;
      let x = ctx.p.index === 'sample' ? at : at * (v.length - 1);
      x = Math.min(v.length - 1, Math.max(0, x));
      if (!ctx.p.smooth) return v[Math.round(x)];
      const a = Math.floor(x), f = x - a;
      return v[a] * (1 - f) + v[Math.min(v.length - 1, a + 1)] * f;
    })) };
  },
});

defineOp({
  type: 'switchchop', family: 'CHOP', label: 'Switch', group: 'Routing', inputs: [1, 4], help: 'Passes on one of its inputs.',
  params: [P.i('index', 'Index', 0, 0, 3)],
  cook: (ctx) => ctx.inputs[Math.max(0, Math.min(ctx.inputs.length - 1, Math.round(Number(ctx.p.index) || 0)))] ?? ctx.inputs[0] ?? { chans: EMPTY },
});

defineOp({
  type: 'crosschop', family: 'CHOP', label: 'Cross', group: 'Filters', inputs: [2, 2], help: 'Blends from the first input (0) to the second (1), channel by channel.',
  params: [P.f('cross', 'Cross', 0.5)],
  cook(ctx) {
    const a = first(ctx), b = ctx.inputs[1]?.chans ?? EMPTY;
    const k = Number(ctx.p.cross) || 0;
    return { chans: { names: [...a.names], values: a.values.map((v, i) => {
      const w = b.values[b.names.indexOf(a.names[i]) >= 0 ? b.names.indexOf(a.names[i]) : i];
      return v.map((x, s) => x + ((w ? w[Math.min(s, w.length - 1)] ?? x : x) - x) * k);
    }) } };
  },
});

defineOp({
  type: 'analyzechop', family: 'CHOP', label: 'Analyze', group: 'Filters', inputs: [1, 1], help: 'One number per channel from its samples: average, smallest, largest, sum, RMS, first, last, how many, where the largest is, or how many are above a threshold.',
  params: [P.m('fn', 'Find', [['average', 'Average'], ['min', 'Minimum'], ['max', 'Maximum'], ['sum', 'Sum'], ['rms', 'RMS'], ['first', 'First'], ['last', 'Last'], ['length', 'Number of samples'], ['argmax', 'Where the maximum is'], ['above', 'How many above the threshold']]), P.f('threshold', 'Threshold', 0.5, -1000, 1000)],
  cook(ctx) {
    const c = first(ctx);
    const fn = String(ctx.p.fn), th = Number(ctx.p.threshold);
    return { chans: chans([...c.names], c.values.map((v) => {
      if (!v.length) return 0;
      switch (fn) {
        case 'min': return v.reduce((a, x) => Math.min(a, x), Infinity);
        case 'max': return v.reduce((a, x) => Math.max(a, x), -Infinity);
        case 'sum': return v.reduce((a, x) => a + x, 0);
        case 'rms': return Math.sqrt(v.reduce((a, x) => a + x * x, 0) / v.length);
        case 'first': return v[0];
        case 'last': return v[v.length - 1];
        case 'length': return v.length;
        case 'argmax': { let k = 0; v.forEach((x, i) => { if (x > v[k]) k = i; }); return k; }
        case 'above': return v.reduce((a, x) => a + (x > th ? 1 : 0), 0);
        default: return v.reduce((a, x) => a + x, 0) / v.length;
      }
    })) };
  },
});

const FUNCS: [string, string][] = [['sin', 'Sine'], ['cos', 'Cosine'], ['tan', 'Tangent'], ['asin', 'Arc sine'], ['acos', 'Arc cosine'], ['atan', 'Arc tangent'], ['atan2', 'Arc tangent of the two inputs'], ['hypot', 'Length (√ of a² + b²)'],
  ['abs', 'Absolute'], ['sqrt', 'Square root'], ['pow', 'Power (value ^ exponent)'], ['exp', 'base ^ value'], ['log', 'Logarithm (of base)'], ['sign', 'Sign'], ['floor', 'Round down'], ['ceil', 'Round up'], ['round', 'Round'], ['fract', 'Fraction']];

/** One value through a function (angles in radians unless `degrees`). */
export function applyFunction(fn: string, x: number, y: number, p: { degrees?: boolean; exponent?: number; base?: number }): number {
  const toRad = p.degrees ? Math.PI / 180 : 1, fromRad = p.degrees ? 180 / Math.PI : 1;
  switch (fn) {
    case 'sin': return Math.sin(x * toRad);
    case 'cos': return Math.cos(x * toRad);
    case 'tan': return Math.tan(x * toRad);
    case 'asin': return Math.asin(Math.max(-1, Math.min(1, x))) * fromRad;
    case 'acos': return Math.acos(Math.max(-1, Math.min(1, x))) * fromRad;
    case 'atan': return Math.atan(x) * fromRad;
    case 'atan2': return Math.atan2(x, y) * fromRad;
    case 'hypot': return Math.hypot(x, y);
    case 'abs': return Math.abs(x);
    case 'sqrt': return Math.sqrt(Math.max(0, x));
    case 'pow': return Math.pow(x, p.exponent ?? 2);
    case 'exp': return Math.pow(p.base ?? Math.E, x);
    case 'log': return x > 0 ? Math.log(x) / Math.log(p.base && p.base > 0 && p.base !== 1 ? p.base : Math.E) : 0;
    case 'sign': return Math.sign(x);
    case 'floor': return Math.floor(x);
    case 'ceil': return Math.ceil(x);
    case 'round': return Math.round(x);
    case 'fract': return x - Math.floor(x);
    default: return x;
  }
}

defineOp({
  type: 'functionchop', family: 'CHOP', label: 'Function', group: 'Filters', inputs: [1, 2], help: 'Trigonometry, powers, logarithms and rounding of each channel (atan2 and length use the second input).',
  params: [P.m('fn', 'Function', FUNCS), P.b('degrees', 'Angles in degrees', false), P.f('exponent', 'Exponent', 2, -10, 10), P.f('base', 'Base', 2.718281828, 0.01, 100)],
  cook(ctx) {
    const c = first(ctx), b = ctx.inputs[1]?.chans;
    const opts = { degrees: !!ctx.p.degrees, exponent: Number(ctx.p.exponent), base: Number(ctx.p.base) };
    return { chans: mapChans(c, (v, i, name) => {
      const k = b ? (b.names.indexOf(name) >= 0 ? b.names.indexOf(name) : Math.min(i, b.values.length - 1)) : -1;
      const y = k >= 0 ? b!.values[k]?.[0] ?? 0 : 1;
      const out = applyFunction(String(ctx.p.fn), v, y, opts);
      return Number.isFinite(out) ? out : 0;
    }) };
  },
});

// ---------------------------------------------------------------- sources

defineOp({
  type: 'clock', family: 'CHOP', label: 'Clock', group: 'Generators', inputs: [0, 0], help: 'This computer\'s date and time: year, month, day, weekday (0 = Sunday), hour, minute, second, and the fraction of the day.',
  params: [],
  cook(ctx) {
    const d = new Date();
    const secs = d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds() + d.getMilliseconds() / 1000;
    return { chans: chans(['year', 'month', 'day', 'weekday', 'hour', 'minute', 'second', 'millisecond', 'day_seconds', 'day_fraction', 'unix', 'show_seconds'],
      [d.getFullYear(), d.getMonth() + 1, d.getDate(), d.getDay(), d.getHours(), d.getMinutes(), d.getSeconds(), d.getMilliseconds(), secs, secs / 86400, Math.floor(d.getTime() / 1000), ctx.time]) };
  },
});

defineOp({
  type: 'randomchop', family: 'CHOP', label: 'Random', group: 'Generators', inputs: [0, 1], help: 'New random values when its input goes on, when New is pulsed, or every few seconds (the same sequence for the same seed).',
  params: [P.i('channels', 'Channels', 1, 1, 64), P.f('min', 'Minimum', 0, -1e6, 1e6), P.f('max', 'Maximum', 1, -1e6, 1e6), P.b('integer', 'Whole numbers', false), P.f('every', 'Every (s, 0 = only when asked)', 0, 0, 3600), P.i('seed', 'Seed', 1, 0, 99999), P.pulse('next', 'New')],
  cook(ctx) {
    const st = ctx.state.data;
    const trig = (ctx.inputs[0]?.chans?.values[0]?.[0] ?? 0) > 0.5;
    const every = Number(ctx.p.every) || 0;
    st.n ??= 0;
    st.at ??= ctx.time;
    if ((trig && !st.trig) || ctx.p.next || (every > 0 && ctx.time - st.at >= every)) {
      st.n++;
      st.at = ctx.time;
    }
    st.trig = trig;
    const n = Math.max(1, Math.min(64, Math.round(Number(ctx.p.channels) || 1)));
    const lo = Number(ctx.p.min), hi = Number(ctx.p.max);
    const vals = Array.from({ length: n }, (_, i) => {
      const r = hash(Number(ctx.p.seed) * 7919 + st.n * 104729 + i * 15485863 + 0.5);
      return ctx.p.integer ? Math.floor(lo + r * (Math.floor(hi) - Math.ceil(lo) + 1)) : lo + r * (hi - lo);
    });
    return { chans: chans(Array.from({ length: n }, (_, i) => `chan${i + 1}`), vals) };
  },
});

defineOp({
  type: 'infochop', family: 'CHOP', label: 'Info', group: 'Generators', inputs: [0, 0], help: 'Frames per second and the time of this network, and about an operator: its cook time, size, channels, rows and errors.',
  params: [P.t('target', 'Operator (name)', '')],
  cook(ctx) {
    const st = ctx.state.data;
    st.fps = ctx.dt > 0 ? (st.fps ? st.fps * 0.9 + (1 / ctx.dt) * 0.1 : 1 / ctx.dt) : st.fps ?? 0;
    const names = ['fps', 'frame', 'seconds', 'operators'], vals = [Math.round(st.fps * 10) / 10, ctx.frame, ctx.time, ctx.rt.byId.size];
    const o = ctx.p.target ? ctx.rt.resolve(String(ctx.p.target), ctx.op.id) : undefined;
    if (o && o.id !== ctx.op.id) {
      const res = ctx.rt.cook(o.id);
      const s = ctx.rt.state(o.id);
      names.push('cook_ms', 'width', 'height', 'channels', 'samples', 'rows', 'columns', 'error');
      vals.push(Math.round(s.ms * 1000) / 1000, res?.w ?? 0, res?.h ?? 0, res?.chans?.names.length ?? 0, Math.max(0, ...(res?.chans?.values.map((v) => v.length) ?? [0])),
        res?.table?.rows.length ?? 0, Math.max(0, ...(res?.table?.rows.map((r) => r.length) ?? [0])), s.error ? 1 : 0);
    }
    return { chans: chans(names, vals) };
  },
});

// ---------------------------------------------------------------- from pictures and geometry

defineOp({
  type: 'topto', family: 'CHOP', label: 'TOP to', group: 'Inputs', inputs: [0, 1],
  help: 'Pixels of a picture as channels: the picture shrunk to a few samples across and down (row by row from the top left), as red, green, blue, alpha or brightness. Wire a TOP in or name one.',
  params: [P.op('top', 'TOP', 'TOP'), P.i('across', 'Samples across', 8, 1, 1024), P.i('down', 'Samples down', 1, 1, 1024), P.m('channels', 'Channels', [['rgba', 'r g b a'], ['rgb', 'r g b'], ['luma', 'Brightness'], ['r', 'Red'], ['a', 'Alpha']])],
  cook(ctx) {
    let src = ctx.inputs[0];
    if (ctx.p.top) {
      const o = ctx.rt.resolve(String(ctx.p.top), ctx.op.id);
      src = o && o.id !== ctx.op.id ? ctx.rt.cook(o.id) : null;
    }
    if (!src?.tex) return { chans: EMPTY };
    const w = Math.max(1, Math.min(1024, Math.round(Number(ctx.p.across) || 1)));
    const h = Math.max(1, Math.min(1024, Math.round(Number(ctx.p.down) || 1)));
    // A 1 × 1 picture (Analyze) is read as it is.
    const exact = (src.w ?? 1) * (src.h ?? 1) > 1;
    const pic = readPicture(ctx, src, exact ? [w, h] : [1, 1], 'average', exact);
    if (!pic) return { chans: EMPTY };
    const n = pic.w * pic.h;
    const ch = (k: number) => {
      const out = new Float32Array(n);
      for (let i = 0; i < n; i++) out[i] = pic.data[i * 4 + k];
      return out;
    };
    const mode = String(ctx.p.channels);
    if (mode === 'luma') {
      const out = new Float32Array(n);
      for (let i = 0; i < n; i++) out[i] = 0.2126 * pic.data[i * 4] + 0.7152 * pic.data[i * 4 + 1] + 0.0722 * pic.data[i * 4 + 2];
      return { chans: { names: ['luma'], values: [out] } };
    }
    if (mode === 'r') return { chans: { names: ['r'], values: [ch(0)] } };
    if (mode === 'a') return { chans: { names: ['a'], values: [ch(3)] } };
    const names = mode === 'rgb' ? ['r', 'g', 'b'] : ['r', 'g', 'b', 'a'];
    return { chans: { names, values: names.map((_, k) => ch(k)) } };
  },
});

defineOp({
  type: 'sopto', family: 'CHOP', label: 'SOP to', group: 'Inputs', inputs: [0, 1], help: 'Points of a geometry as channels tx ty tz (and normals nx ny nz, texture u v): for instancing on its points. Wire a SOP in or name one.',
  params: [P.op('sop', 'SOP', 'SOP'), P.b('normals', 'Normals', false), P.b('uv', 'Texture coordinates', false)],
  cook(ctx) {
    let g = ctx.inputs[0]?.geo ?? null;
    if (ctx.p.sop) {
      const o = ctx.rt.resolve(String(ctx.p.sop), ctx.op.id);
      g = o && o.id !== ctx.op.id ? ctx.rt.cook(o.id)?.geo ?? null : null;
    }
    const pos = g?.attributes.position;
    if (!g || !pos) return { chans: EMPTY };
    const n = Math.min(200000, pos.count);
    const take = (attr: any, k: number) => {
      const out = new Float32Array(n);
      for (let i = 0; i < n; i++) out[i] = k === 0 ? attr.getX(i) : k === 1 ? attr.getY(i) : attr.getZ(i);
      return out;
    };
    const names = ['tx', 'ty', 'tz'], values = [take(pos, 0), take(pos, 1), take(pos, 2)];
    if (ctx.p.normals && g.attributes.normal) {
      names.push('nx', 'ny', 'nz');
      values.push(take(g.attributes.normal, 0), take(g.attributes.normal, 1), take(g.attributes.normal, 2));
    }
    if (ctx.p.uv && g.attributes.uv) {
      names.push('u', 'v');
      values.push(take(g.attributes.uv, 0), take(g.attributes.uv, 1));
    }
    return { chans: { names, values } };
  },
});

