// CHOPs: channel operators. Numbers that change over time — waves, noise, timers, the beat, the
// sound, the mouse and keys, MIDI and OSC controllers, the exhibit's variables and sensors — and the
// maths that shapes them. Channels drive parameters ("bind") and the exhibit (Exhibit Out).

import { defineOp, P, chans, type CookCtx, type Channels, type NParam } from './types';
import { tempoOf, beats, wave } from '../live/timing';

export function first(ctx: CookCtx): Channels {
  return ctx.inputs[0]?.chans ?? { names: [], values: [] };
}

export function mapChans(c: Channels, fn: (v: number, i: number, name: string) => number): Channels {
  return { names: [...c.names], values: c.values.map((arr, i) => arr.map((v) => fn(v, i, c.names[i]))), rate: c.rate };
}

export function hash(n: number): number {
  const x = Math.sin(n * 12.9898 + 78.233) * 43758.5453;
  return x - Math.floor(x);
}

function smoothNoise(t: number, seed: number): number {
  const i = Math.floor(t), f = t - i;
  const u = f * f * (3 - 2 * f);
  return hash(i + seed * 101.3) * (1 - u) + hash(i + 1 + seed * 101.3) * u;
}

const pass = (type: string, label: string, help: string) => defineOp({ type, family: 'CHOP', label, group: 'Routing', inputs: [1, 1], params: [], help, cook: (ctx) => ctx.inputs[0] ?? { chans: { names: [], values: [] } } });
pass('nullchop', 'Null', 'Passes its channels on.');
pass('outchop', 'Out', 'The channels this network offers.');

// ---------------------------------------------------------------- generators

defineOp({
  type: 'constantchop', family: 'CHOP', label: 'Constant', group: 'Generators', inputs: [0, 0], help: 'Named channels with fixed values (or expressions).',
  params: Array.from({ length: 6 }, (_, i) => [P.t(`name${i}`, `Name ${i + 1}`, i === 0 ? 'chan1' : ''), P.f(`value${i}`, `Value ${i + 1}`, 0, -100, 100)]).flat(),
  cook(ctx) {
    const names: string[] = [], vals: number[] = [];
    for (let i = 0; i < 6; i++) {
      const n = String(ctx.p[`name${i}`] ?? '').trim();
      if (n) {
        names.push(n);
        vals.push(Number(ctx.p[`value${i}`]) || 0);
      }
    }
    return { chans: chans(names, vals) };
  },
});

defineOp({
  type: 'lfo', family: 'CHOP', label: 'LFO', group: 'Generators', inputs: [0, 0], help: 'A wave: sine, triangle, ramp, square or pulse; in cycles per second or per beats of the mixer tempo.',
  params: [P.t('name', 'Channel', 'chan1'), P.m('shape', 'Shape', [['sine', 'Sine'], ['triangle', 'Triangle'], ['saw', 'Ramp'], ['square', 'Square'], ['pulse', 'Pulse'], ['random', 'Random steps']]),
    P.f('frequency', 'Frequency', 1, 0, 20), P.m('sync', 'Timing', [['hz', 'Cycles per second'], ['beats', 'Beats per cycle']]), P.f('amp', 'Amplitude', 1, -10, 10), P.f('offset', 'Offset', 0, -10, 10), P.f('phase', 'Phase', 0, 0, 1), P.b('bipolar', 'From -1 to 1', true)],
  cook(ctx) {
    let ph: number;
    if (ctx.p.sync === 'beats') {
      const comp = ctx.rt.live.doc()?.compositions?.[0];
      const t = comp ? tempoOf(comp, ctx.rt.live.params()) : { bpm: 120, at: 0 };
      ph = beats(t, ctx.time * 1000) / Math.max(1e-3, Number(ctx.p.frequency) || 1);
    } else ph = ctx.time * (Number(ctx.p.frequency) || 0);
    ph += Number(ctx.p.phase) || 0;
    let v = ctx.p.shape === 'pulse' ? (ph - Math.floor(ph) < 0.05 ? 1 : 0) : wave(ctx.p.shape === 'sine' ? 'sine' : ctx.p.shape, ph);
    if (ctx.p.bipolar && ctx.p.shape !== 'pulse') v = v * 2 - 1;
    return { chans: chans([String(ctx.p.name || 'chan1')], [v * Number(ctx.p.amp) + Number(ctx.p.offset)]) };
  },
});

defineOp({
  type: 'noisechop', family: 'CHOP', label: 'Noise', group: 'Generators', inputs: [0, 0], help: 'Smooth random values, one channel each.',
  params: [P.i('channels', 'Channels', 1, 1, 16), P.f('period', 'Period (s)', 1, 0.01, 60), P.f('amp', 'Amplitude', 1, 0, 10), P.f('offset', 'Offset', 0, -10, 10), P.i('seed', 'Seed', 1, 0, 9999), P.b('bipolar', 'From -1 to 1', true)],
  cook(ctx) {
    const n = Math.max(1, Math.min(16, Math.round(Number(ctx.p.channels) || 1)));
    const names = Array.from({ length: n }, (_, i) => `chan${i + 1}`);
    const vals = names.map((_, i) => {
      let v = smoothNoise(ctx.time / Math.max(0.01, Number(ctx.p.period) || 1), Number(ctx.p.seed) + i * 7.1);
      if (ctx.p.bipolar) v = v * 2 - 1;
      return v * Number(ctx.p.amp) + Number(ctx.p.offset);
    });
    return { chans: chans(names, vals) };
  },
});

defineOp({
  type: 'timer', family: 'CHOP', label: 'Timer', group: 'Generators', inputs: [0, 1],
  help: 'Counts up for a length of time: fraction, seconds, running and done. Starts on Start, or when its input goes above 0.5.',
  params: [P.f('length', 'Length (s)', 5, 0.01, 3600), P.b('loop', 'Loop', false), P.b('auto', 'Start at once', true), P.pulse('start', 'Start'), P.pulse('stop', 'Stop')],
  cook(ctx) {
    const st = ctx.state.data;
    const trig = (ctx.inputs[0]?.chans?.values[0]?.[0] ?? 0) > 0.5;
    if (st.t0 === undefined && ctx.p.auto) st.t0 = ctx.time;
    if (ctx.p.start || (trig && !st.trig)) st.t0 = ctx.time;
    if (ctx.p.stop) st.t0 = undefined;
    st.trig = trig;
    const len = Math.max(0.01, Number(ctx.p.length) || 1);
    let secs = st.t0 === undefined ? 0 : ctx.time - st.t0;
    let done = 0;
    if (ctx.p.loop) secs = secs % len;
    else if (secs >= len) {
      secs = len;
      done = 1;
    }
    const running = st.t0 !== undefined && !done ? 1 : 0;
    return { chans: chans(['timer_fraction', 'timer_seconds', 'running', 'done'], [secs / len, secs, running, done]) };
  },
});

defineOp({
  type: 'beat', family: 'CHOP', label: 'Beat', group: 'Generators', inputs: [0, 0], help: 'The mixer tempo: ramps per beat and per bar, the beat count and a pulse on each beat.',
  params: [{ key: 'comp', label: 'Composition', kind: 'text', default: '', help: 'Name or id (empty = the first)' }],
  cook(ctx) {
    const d = ctx.rt.live.doc();
    const comp = d?.compositions?.find((c) => c.id === ctx.p.comp || c.name === ctx.p.comp) ?? d?.compositions?.[0];
    const t = comp ? tempoOf(comp, ctx.rt.live.params()) : { bpm: 120, at: 0 };
    const b = beats(t, ctx.time * 1000);
    const per = comp?.beatsPerBar || 4;
    const last = ctx.state.data.last ?? b;
    ctx.state.data.last = b;
    const pulse = Math.floor(b) !== Math.floor(last) ? 1 : 0;
    return { chans: chans(['beat', 'bar', 'beats', 'pulse', 'bpm'], [b - Math.floor(b), (b / per) - Math.floor(b / per), Math.floor(b), pulse, t.bpm]) };
  },
});

defineOp({
  type: 'pattern', family: 'CHOP', label: 'Pattern', group: 'Generators', inputs: [0, 0], help: 'An array of samples (a wave across N samples), for instancing and lookups.',
  params: [P.m('shape', 'Shape', [['sine', 'Sine'], ['triangle', 'Triangle'], ['saw', 'Ramp'], ['square', 'Square'], ['random', 'Random'], ['line', 'Line 0→1']]), P.i('length', 'Samples', 32, 1, 4096), P.f('cycles', 'Cycles', 1, 0, 100), P.f('amp', 'Amplitude', 1, -10, 10), P.f('offset', 'Offset', 0, -10, 10), P.f('speed', 'Phase speed', 0, -10, 10), P.t('name', 'Channel', 'chan1')],
  cook(ctx) {
    const n = Math.max(1, Math.round(Number(ctx.p.length) || 1));
    const arr = new Float32Array(n);
    const ph0 = ctx.time * (Number(ctx.p.speed) || 0);
    for (let i = 0; i < n; i++) {
      const x = n > 1 ? i / (n - 1) : 0;
      const v = ctx.p.shape === 'line' ? x : ctx.p.shape === 'random' ? hash(i + Math.floor(ph0) * 977) : wave(ctx.p.shape, x * (Number(ctx.p.cycles) || 0) + ph0);
      arr[i] = v * Number(ctx.p.amp) + Number(ctx.p.offset);
    }
    return { chans: { names: [String(ctx.p.name || 'chan1')], values: [arr], rate: 60 } };
  },
});

defineOp({
  type: 'audioin', family: 'CHOP', label: 'Audio In', group: 'Inputs', inputs: [0, 0], help: 'Loudness and bass, mid and high bands of this computer\'s microphone or line input (0–1), and a 128-sample spectrum.',
  params: [P.f('gain', 'Gain', 1, 0, 10)],
  cook(ctx) {
    const a = ctx.rt.live.audio(ctx.frame);
    const g = Number(ctx.p.gain) || 1;
    const b = a.bands;
    const spec = (a.spectrum.image.data as Float32Array).map((v) => v * g);
    return { chans: { names: ['level', 'bass', 'mid', 'high', 'spectrum'], values: [Float32Array.of(b.level * g), Float32Array.of(b.bass * g), Float32Array.of(b.mid * g), Float32Array.of(b.high * g), spec] } };
  },
});

// Mouse and keyboard of this page.
const pointer = { x: 0.5, y: 0.5, left: 0, middle: 0, right: 0, wheel: 0 };
const keys = new Set<string>();
if (typeof window !== 'undefined') {
  window.addEventListener('pointermove', (e) => {
    pointer.x = e.clientX / Math.max(1, innerWidth);
    pointer.y = 1 - e.clientY / Math.max(1, innerHeight);
  }, { passive: true });
  window.addEventListener('pointerdown', (e) => void ((pointer as any)[['left', 'middle', 'right'][e.button] ?? 'left'] = 1));
  window.addEventListener('pointerup', (e) => void ((pointer as any)[['left', 'middle', 'right'][e.button] ?? 'left'] = 0));
  window.addEventListener('wheel', (e) => void (pointer.wheel += Math.sign(e.deltaY)), { passive: true });
  window.addEventListener('keydown', (e) => keys.add(e.key.length === 1 ? e.key.toLowerCase() : e.key.toLowerCase()));
  window.addEventListener('keyup', (e) => keys.delete(e.key.length === 1 ? e.key.toLowerCase() : e.key.toLowerCase()));
  window.addEventListener('blur', () => keys.clear());
}

defineOp({
  type: 'mousein', family: 'CHOP', label: 'Mouse In', group: 'Inputs', inputs: [0, 0], help: 'Pointer position (0–1 across this window, y up) and buttons.',
  params: [],
  cook: () => ({ chans: chans(['tx', 'ty', 'left', 'middle', 'right', 'wheel'], [pointer.x, pointer.y, pointer.left, pointer.middle, pointer.right, pointer.wheel]) }),
});

defineOp({
  type: 'keyboardin', family: 'CHOP', label: 'Keyboard In', group: 'Inputs', inputs: [0, 0], help: 'Keys held on this computer (space-separated: a s d f space arrowup …).',
  params: [P.t('keys', 'Keys', 'a s d f space')],
  cook(ctx) {
    const list = String(ctx.p.keys ?? '').toLowerCase().split(/\s+/).filter(Boolean);
    return { chans: chans(list.map((k) => `k_${k}`), list.map((k) => (keys.has(k === 'space' ? ' ' : k) ? 1 : 0))) };
  },
});

defineOp({
  type: 'controlin', family: 'CHOP', label: 'MIDI / OSC In', group: 'Inputs', inputs: [0, 0], help: 'Controllers seen by the core: MIDI knobs, faders and pads, and OSC messages (0–1).',
  params: [P.t('filter', 'Only inputs starting with', 'midi:'), P.b('all', 'Keep every input seen', true)],
  cook(ctx) {
    const seen = ctx.rt.bridge.controls?.() ?? {};
    const f = String(ctx.p.filter ?? '');
    const ids = Object.keys(seen).filter((k) => k.startsWith(f)).sort();
    return { chans: chans(ids.map((k) => k.replace(/^midi:/, '').replace(/^osc:\//, 'osc_').replace(/[^\w]+/g, '_')), ids.map((k) => seen[k])) };
  },
});

defineOp({
  type: 'exhibitin', family: 'CHOP', label: 'Exhibit In', group: 'Inputs', inputs: [0, 0], help: 'Numbers from the exhibit: variables, hardware and sensor channels, and live parameters.',
  params: [P.t('vars', 'Variables', '*'), P.t('channels', 'Hardware channels', ''), P.t('params', 'Live parameters (<id>.<name>)', '')],
  cook(ctx) {
    const names: string[] = [], vals: number[] = [];
    const want = (list: string) => String(list ?? '').split(/[\s,]+/).filter(Boolean);
    const vars = ctx.rt.bridge.vars();
    const vw = want(ctx.p.vars);
    for (const [k, v] of Object.entries(vars)) {
      if (!(vw.includes('*') || vw.includes(k))) continue;
      const n = typeof v === 'boolean' ? (v ? 1 : 0) : Number(v);
      if (Number.isFinite(n)) {
        names.push(k);
        vals.push(n);
      }
    }
    const hw = ctx.rt.bridge.channels();
    for (const k of want(ctx.p.channels)) {
      names.push(`ch_${k}`);
      vals.push(Number(hw[k]) || 0);
    }
    const lp = ctx.rt.live.params();
    for (const k of want(ctx.p.params)) {
      names.push(k.replace(/[^\w]+/g, '_'));
      vals.push(Number(lp[k]) || 0);
    }
    return { chans: chans(names, vals) };
  },
});

defineOp({
  type: 'exhibitout', family: 'CHOP', label: 'Exhibit Out', group: 'Outputs', inputs: [1, 1], always: true,
  help: 'Sends each input channel to the exhibit when it changes: as a variable, a live parameter, a hardware output or an event. Only the main renderer sends (Studio\'s node editor, or the main Runner window).',
  params: [P.m('to', 'Send to', [['var', 'Variables (same names)'], ['param', 'Live parameters (<id>.<name> names)'], ['output', 'Hardware outputs (same names)'], ['event', 'Events (same names)']]), P.f('rate', 'At most per second', 10, 0.1, 60), P.f('change', 'Smallest change', 0.001, 0, 10)],
  cook(ctx) {
    const c = first(ctx);
    const st = ctx.state.data;
    st.sent ??= {};
    st.at ??= {};
    if (!ctx.rt.bridge.primary) return { chans: c };
    const minGap = 1 / Math.max(0.1, Number(ctx.p.rate) || 10);
    c.names.forEach((name, i) => {
      const v = c.values[i][0];
      const prev = st.sent[name];
      if (prev !== undefined && (Math.abs(v - prev) < (Number(ctx.p.change) || 0) || ctx.time - (st.at[name] ?? 0) < minGap)) return;
      st.sent[name] = v;
      st.at[name] = ctx.time;
      const b = ctx.rt.bridge;
      if (ctx.p.to === 'param') b.setParam(name, v);
      else if (ctx.p.to === 'output') b.output(name, v);
      else if (ctx.p.to === 'event') b.emit(name, v);
      else b.setVar(name, Math.round(v * 10000) / 10000);
    });
    return { chans: c };
  },
});

// ---------------------------------------------------------------- shaping

defineOp({
  type: 'math', family: 'CHOP', label: 'Math', group: 'Filters', inputs: [1, 4], help: 'Add, multiply and re-range channels; combine several inputs.',
  params: [P.m('combine', 'Combine inputs', [['off', 'Off (first input)'], ['add', 'Add'], ['multiply', 'Multiply'], ['average', 'Average'], ['max', 'Maximum'], ['min', 'Minimum']]),
    P.f('preadd', 'Pre-add', 0, -100, 100), P.f('gain', 'Multiply', 1, -100, 100), P.f('postadd', 'Post-add', 0, -100, 100), P.b('range', 'Map a range', false), P.xy('from', 'From range', [0, 1]), P.xy('to', 'To range', [0, 1])],
  cook(ctx) {
    let c = first(ctx);
    const others = ctx.inputs.slice(1).map((x) => x?.chans).filter(Boolean) as Channels[];
    if (ctx.p.combine !== 'off' && others.length) {
      c = mapChans(c, (v, i, name) => {
        const vs = [v, ...others.map((o) => o.values[o.names.indexOf(name) >= 0 ? o.names.indexOf(name) : i]?.[0] ?? 0)];
        switch (ctx.p.combine) {
          case 'add': return vs.reduce((a, b) => a + b, 0);
          case 'multiply': return vs.reduce((a, b) => a * b, 1);
          case 'average': return vs.reduce((a, b) => a + b, 0) / vs.length;
          case 'max': return Math.max(...vs);
          default: return Math.min(...vs);
        }
      });
    }
    const [f0, f1] = ctx.p.from ?? [0, 1];
    const [t0, t1] = ctx.p.to ?? [0, 1];
    return { chans: mapChans(c, (v) => {
      let x = (v + Number(ctx.p.preadd)) * Number(ctx.p.gain) + Number(ctx.p.postadd);
      if (ctx.p.range) x = t0 + ((x - f0) / (f1 - f0 || 1)) * (t1 - t0);
      return x;
    }) };
  },
});

defineOp({
  type: 'filter', family: 'CHOP', label: 'Filter / Lag', group: 'Filters', inputs: [1, 1], help: 'Smooths channels (lag up and down in seconds).',
  params: [P.f('up', 'Lag up (s)', 0.2, 0, 30), P.f('down', 'Lag down (s)', 0.2, 0, 30)],
  cook(ctx) {
    const c = first(ctx);
    const st = (ctx.state.data.v ??= {}) as Record<string, number>;
    return { chans: mapChans(c, (v, _i, name) => {
      const prev = st[name] ?? v;
      const tau = v > prev ? Number(ctx.p.up) : Number(ctx.p.down);
      const k = tau > 0 ? 1 - Math.exp(-ctx.dt / tau) : 1;
      return (st[name] = prev + (v - prev) * k);
    }) };
  },
});

defineOp({
  type: 'speed', family: 'CHOP', label: 'Speed', group: 'Filters', inputs: [1, 1], help: 'Adds up each channel over time (speed → position); Reset puts it back to the start value.',
  params: [P.f('start', 'Start value', 0, -1000, 1000), P.pulse('reset', 'Reset'), P.b('limit', 'Limit', false), P.xy('range', 'Range', [0, 1]), P.b('wrap', 'Wrap around', false)],
  cook(ctx) {
    const c = first(ctx);
    const st = (ctx.state.data.v ??= {}) as Record<string, number>;
    const [lo, hi] = ctx.p.range ?? [0, 1];
    return { chans: mapChans(c, (v, _i, name) => {
      let x = ctx.p.reset ? Number(ctx.p.start) : (st[name] ?? Number(ctx.p.start)) + v * ctx.dt;
      if (ctx.p.limit) x = ctx.p.wrap ? lo + ((((x - lo) % (hi - lo)) + (hi - lo)) % (hi - lo)) : Math.min(hi, Math.max(lo, x));
      return (st[name] = x);
    }) };
  },
});

defineOp({
  type: 'trigger', family: 'CHOP', label: 'Trigger', group: 'Filters', inputs: [1, 1], help: 'An envelope (attack, decay, sustain, release) each time a channel crosses the threshold.',
  params: [P.f('threshold', 'Threshold', 0.5, -10, 10), P.f('attack', 'Attack (s)', 0.05, 0, 10), P.f('decay', 'Decay (s)', 0.2, 0, 10), P.f('sustain', 'Sustain level', 0.6), P.f('release', 'Release (s)', 0.5, 0, 20), P.f('peak', 'Peak', 1, 0, 10)],
  cook(ctx) {
    const c = first(ctx);
    const st = (ctx.state.data.v ??= {}) as Record<string, { on: number; off: number; held: boolean; level: number }>;
    const A = Math.max(1e-3, Number(ctx.p.attack)), D = Math.max(1e-3, Number(ctx.p.decay)), S = Number(ctx.p.sustain), R = Math.max(1e-3, Number(ctx.p.release)), peak = Number(ctx.p.peak);
    return { chans: mapChans(c, (v, _i, name) => {
      const s = (st[name] ??= { on: -1e9, off: -1e9, held: false, level: 0 });
      const high = v > Number(ctx.p.threshold);
      if (high && !s.held) { s.on = ctx.time; s.held = true; }
      if (!high && s.held) { s.off = ctx.time; s.held = false; }
      let out: number;
      if (s.held) {
        const t = ctx.time - s.on;
        out = t < A ? (t / A) * peak : t < A + D ? peak - ((t - A) / D) * (peak - S * peak) : S * peak;
        s.level = out;
      } else out = Math.max(0, s.level * (1 - (ctx.time - s.off) / R));
      return out;
    }) };
  },
});

defineOp({
  type: 'logic', family: 'CHOP', label: 'Logic', group: 'Filters', inputs: [1, 2], help: 'On/off from a threshold; with two inputs: and, or, xor.',
  params: [P.f('threshold', 'Threshold', 0.5, -10, 10), P.m('op', 'Combine', [['and', 'And'], ['or', 'Or'], ['xor', 'Xor'], ['not', 'Not (first input)']])],
  cook(ctx) {
    const c = first(ctx);
    const b = ctx.inputs[1]?.chans;
    const th = Number(ctx.p.threshold);
    return { chans: mapChans(c, (v, i) => {
      const x = v > th;
      if (ctx.p.op === 'not') return x ? 0 : 1;
      if (!b) return x ? 1 : 0;
      const y = (b.values[i]?.[0] ?? 0) > th;
      return (ctx.p.op === 'and' ? x && y : ctx.p.op === 'or' ? x || y : x !== y) ? 1 : 0;
    }) };
  },
});

defineOp({
  type: 'count', family: 'CHOP', label: 'Count', group: 'Filters', inputs: [1, 1], help: 'Counts each time a channel goes above the threshold.',
  params: [P.f('threshold', 'Threshold', 0.5, -10, 10), P.i('min', 'Minimum', 0, -1000, 1000), P.i('max', 'Maximum', 10, -1000, 100000), P.m('limit', 'At the maximum', [['clamp', 'Stop'], ['loop', 'Start again']]), P.pulse('reset', 'Reset')],
  cook(ctx) {
    const c = first(ctx);
    const st = (ctx.state.data.v ??= {}) as Record<string, { n: number; high: boolean }>;
    return { chans: mapChans(c, (v, _i, name) => {
      const s = (st[name] ??= { n: Number(ctx.p.min), high: false });
      if (ctx.p.reset) s.n = Number(ctx.p.min);
      const high = v > Number(ctx.p.threshold);
      if (high && !s.high) {
        s.n++;
        if (s.n > Number(ctx.p.max)) s.n = ctx.p.limit === 'loop' ? Number(ctx.p.min) : Number(ctx.p.max);
      }
      s.high = high;
      return s.n;
    }) };
  },
});

defineOp({
  type: 'limit', family: 'CHOP', label: 'Limit', group: 'Filters', inputs: [1, 1], help: 'Keeps channels in a range (clamp, loop or zigzag) and rounds them to steps.',
  params: [P.m('type', 'Type', [['clamp', 'Clamp'], ['loop', 'Loop'], ['zigzag', 'Zigzag'], ['off', 'Off']]), P.f('min', 'Minimum', 0, -1000, 1000), P.f('max', 'Maximum', 1, -1000, 1000), P.f('step', 'Round to steps of', 0, 0, 100)],
  cook(ctx) {
    const lo = Number(ctx.p.min), hi = Number(ctx.p.max), span = hi - lo || 1;
    return { chans: mapChans(first(ctx), (v) => {
      let x = v;
      if (ctx.p.type === 'clamp') x = Math.min(hi, Math.max(lo, x));
      else if (ctx.p.type === 'loop') x = lo + ((((x - lo) % span) + span) % span);
      else if (ctx.p.type === 'zigzag') {
        const m = (((x - lo) % (2 * span)) + 2 * span) % (2 * span);
        x = lo + (m < span ? m : 2 * span - m);
      }
      const step = Number(ctx.p.step);
      return step > 0 ? Math.round(x / step) * step : x;
    }) };
  },
});

export function glob(pattern: string): (s: string) => boolean {
  const parts = pattern.split(/[\s,]+/).filter(Boolean).map((p) => new RegExp(`^${p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`));
  return (s) => !parts.length || parts.some((r) => r.test(s));
}

defineOp({
  type: 'selectchop', family: 'CHOP', label: 'Select', group: 'Routing', inputs: [0, 1], help: 'Channels (by name, * and ? allowed) from its input or another CHOP.',
  params: [P.op('chop', 'CHOP (empty = input)', 'CHOP'), P.t('names', 'Channels', '*')],
  cook(ctx) {
    let c = first(ctx);
    if (ctx.p.chop) {
      const o = ctx.rt.resolve(String(ctx.p.chop), ctx.op.id);
      c = (o && o.id !== ctx.op.id ? ctx.rt.cook(o.id)?.chans : undefined) ?? { names: [], values: [] };
    }
    const ok = glob(String(ctx.p.names ?? '*'));
    const idx = c.names.map((n, i) => [n, i] as [string, number]).filter(([n]) => ok(n));
    return { chans: { names: idx.map(([n]) => n), values: idx.map(([, i]) => c.values[i]), rate: c.rate } };
  },
});

defineOp({
  type: 'merge', family: 'CHOP', label: 'Merge', group: 'Routing', inputs: [2, 4], help: 'All channels of its inputs together.',
  params: [],
  cook(ctx) {
    const names: string[] = [], values: Float32Array[] = [];
    for (const inp of ctx.inputs) {
      for (const [i, n] of (inp?.chans?.names ?? []).entries()) {
        let name = n;
        let k = 2;
        while (names.includes(name)) name = `${n}${k++}`;
        names.push(name);
        values.push(inp!.chans!.values[i]);
      }
    }
    return { chans: { names, values } };
  },
});

defineOp({
  type: 'rename', family: 'CHOP', label: 'Rename', group: 'Routing', inputs: [1, 1], help: 'New names for channels (lists in the same order).',
  params: [P.t('from', 'From', 'chan1'), P.t('to', 'To', 'value')],
  cook(ctx) {
    const c = first(ctx);
    const from = String(ctx.p.from ?? '').split(/[\s,]+/).filter(Boolean);
    const to = String(ctx.p.to ?? '').split(/[\s,]+/).filter(Boolean);
    return { chans: { ...c, names: c.names.map((n) => (from.includes(n) ? to[from.indexOf(n)] ?? n : n)) } };
  },
});

defineOp({
  type: 'expressionchop', family: 'CHOP', label: 'Expression', group: 'Filters', inputs: [1, 1], help: 'A JavaScript expression per channel: value, index, name and time are available (e.g. value * 2 + sin(time)).',
  params: [P.t('expr', 'Expression', 'value')],
  cook(ctx) {
    const code = String(ctx.p.expr ?? 'value');
    let fn = ctx.state.data.fn as ((value: number, index: number, name: string, time: number, scope: any) => number) | undefined;
    if (ctx.state.data.code !== code) {
      ctx.state.data.code = code;
      // eslint-disable-next-line no-new-func
      fn = ctx.state.data.fn = new Function('value', 'index', 'name', 'time', 'scope', `with (scope) { return (${code}); }`) as any;
    }
    const scope = ctx.rt.scope(ctx.op);
    return { chans: mapChans(first(ctx), (v, i, n) => Number(fn!(v, i, n, ctx.time, scope)) || 0) };
  },
});

defineOp({
  type: 'datto', family: 'CHOP', label: 'DAT to', group: 'Routing', inputs: [0, 0], help: 'Channels from a table: the first row names them, the next row (or all rows as samples) gives values.',
  params: [P.op('dat', 'Table DAT', 'DAT'), P.m('rows', 'Values', [['first', 'Second row'], ['all', 'Every row as a sample']])],
  cook(ctx) {
    const o = ctx.rt.resolve(String(ctx.p.dat ?? ''), ctx.op.id);
    const rows = (o ? ctx.rt.cook(o.id)?.table?.rows : undefined) ?? [];
    const names = rows[0] ?? [];
    const data = ctx.p.rows === 'all' ? rows.slice(1) : rows.slice(1, 2);
    return { chans: { names: [...names], values: names.map((_, i) => Float32Array.from(data.map((r) => Number(r[i]) || 0))) } };
  },
});

export const CHOP_PARAMS: NParam[] = [];
