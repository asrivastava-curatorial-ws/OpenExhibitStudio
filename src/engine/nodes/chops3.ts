// Still more CHOPs: reshaping (Angle, Blend, Copy, Cycle, Delete, Reorder, Replace, Shift, Sort,
// Splice, S Curve, Transform), time (Lag, Pulse, Record, Gesture, Sequencer, Feedback), reading other
// operators and the app (Parameter, Object, Perform, File In) and more inputs (Joystick, Tablet,
// Multi-touch, Device Motion).

import * as THREE from 'three';
import { defineOp, P, type CookCtx, type Channels } from './types';
import { first } from './chops';
import type { NetworkRuntime, OpState } from './runtime';

const EMPTY: Channels = { names: [], values: [] };
const one = (names: string[], vals: number[]): Channels => ({ names, values: vals.map((v) => Float32Array.of(v)) });
const num = (v: unknown, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);

/** Channel names matching a pattern: space-separated names with * and ? (empty = all). */
export function nameMatch(pattern: string): (name: string) => boolean {
  const parts = pattern.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return () => true;
  const res = parts.map((p) => new RegExp(`^${p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`));
  return (n) => res.some((r) => r.test(n));
}

// ---------------------------------------------------------------- reshaping

defineOp({
  type: 'angle', family: 'CHOP', label: 'Angle', group: 'Filters', inputs: [1, 1], help: 'Converts angles between degrees, radians and turns, and wraps them into a range.',
  params: [P.m('from', 'From', [['deg', 'Degrees'], ['rad', 'Radians'], ['turn', 'Turns']]), P.m('to', 'To', [['rad', 'Radians'], ['deg', 'Degrees'], ['turn', 'Turns']]),
    P.m('wrap', 'Wrap into', [['off', 'No wrapping'], ['pos', '0 to one turn'], ['sym', '− half to + half a turn']])],
  cook(ctx) {
    const turns = { deg: 360, rad: Math.PI * 2, turn: 1 } as Record<string, number>;
    const a = turns[String(ctx.p.from)] ?? 360, b = turns[String(ctx.p.to)] ?? 360;
    const c = first(ctx);
    return { chans: { names: [...c.names], rate: c.rate, values: c.values.map((arr) => arr.map((v) => {
      let t = v / a;
      if (ctx.p.wrap === 'pos') t -= Math.floor(t);
      else if (ctx.p.wrap === 'sym') t -= Math.floor(t + 0.5);
      return t * b;
    })) } };
  },
});

defineOp({
  type: 'blendchop', family: 'CHOP', label: 'Blend', group: 'Filters', inputs: [2, 4], help: 'Mixes inputs 2–4 by the weights in the first input\'s channels (one weight per input, normalised or not).',
  params: [P.b('normalize', 'Weights add up to 1', true)],
  cook(ctx) {
    const w = ctx.inputs[0]?.chans?.values.map((v) => v[0] ?? 0) ?? [];
    const ins = ctx.inputs.slice(1).map((x) => x?.chans).filter(Boolean) as Channels[];
    if (!ins.length) return { chans: EMPTY };
    const weights = ins.map((_, i) => Math.max(0, w[i] ?? 0));
    const total = weights.reduce((s, x) => s + x, 0);
    const k = ctx.p.normalize && total > 0 ? weights.map((x) => x / total) : weights;
    const base = ins[0];
    return { chans: { names: [...base.names], rate: base.rate, values: base.names.map((name, ci) => {
      const out = new Float32Array(base.values[ci].length);
      ins.forEach((c, i) => {
        const arr = c.values[c.names.indexOf(name)] ?? c.values[ci];
        if (!arr) return;
        for (let s = 0; s < out.length; s++) out[s] += (arr[Math.min(s, arr.length - 1)] ?? 0) * k[i];
      });
      return out;
    }) } };
  },
});

defineOp({
  type: 'copychop', family: 'CHOP', label: 'Copy', group: 'Filters', inputs: [1, 1], help: 'Copies every channel N times (name1, name2 …), each copy offset and scaled a little more.',
  params: [P.i('copies', 'Copies', 4, 1, 1000), P.f('add', 'Add per copy', 0, -100, 100), P.f('mult', 'Multiply per copy', 1, -10, 10)],
  cook(ctx) {
    const c = first(ctx);
    const n = Math.max(1, Math.round(num(ctx.p.copies, 1)));
    const names: string[] = [], values: Float32Array[] = [];
    for (let k = 0; k < n; k++)
      c.names.forEach((name, i) => {
        names.push(`${name}${k + 1}`);
        const f = Math.pow(num(ctx.p.mult, 1), k), a = num(ctx.p.add) * k;
        values.push(c.values[i].map((v) => v * f + a));
      });
    return { chans: { names, values, rate: c.rate } };
  },
});

defineOp({
  type: 'cycle', family: 'CHOP', label: 'Cycle', group: 'Filters', inputs: [1, 1], help: 'Repeats each channel\'s samples N times (a pattern of 8 samples becomes 8 × N).',
  params: [P.i('times', 'Times', 2, 1, 1000), P.b('mirror', 'Every other copy backwards', false)],
  cook(ctx) {
    const c = first(ctx);
    const n = Math.max(1, Math.round(num(ctx.p.times, 1)));
    return { chans: { names: [...c.names], rate: c.rate, values: c.values.map((arr) => {
      const out = new Float32Array(arr.length * n);
      for (let k = 0; k < n; k++)
        for (let i = 0; i < arr.length; i++) out[k * arr.length + i] = ctx.p.mirror && k % 2 ? arr[arr.length - 1 - i] : arr[i];
      return out;
    }) } };
  },
});

defineOp({
  type: 'deletechop', family: 'CHOP', label: 'Delete', group: 'Filters', inputs: [1, 1], help: 'Removes channels by name (* and ? allowed), or keeps only those; or removes a range of samples.',
  params: [P.t('names', 'Channels', ''), P.b('keep', 'Keep these instead', false), P.i('from', 'Delete samples from', 0, 0, 100000), P.i('count', 'Number of samples (0 = none)', 0, 0, 100000)],
  cook(ctx) {
    const c = first(ctx);
    const match = nameMatch(String(ctx.p.names ?? ''));
    const pick = String(ctx.p.names ?? '').trim() ? (n: string) => (ctx.p.keep ? match(n) : !match(n)) : () => true;
    const from = Math.round(num(ctx.p.from)), count = Math.round(num(ctx.p.count));
    const names: string[] = [], values: Float32Array[] = [];
    c.names.forEach((n, i) => {
      if (!pick(n)) return;
      names.push(n);
      const a = c.values[i];
      values.push(count > 0 ? Float32Array.from([...a.subarray(0, from), ...a.subarray(Math.min(a.length, from + count))]) : a);
    });
    return { chans: { names, values, rate: c.rate } };
  },
});

defineOp({
  type: 'reorderchop', family: 'CHOP', label: 'Reorder', group: 'Filters', inputs: [1, 1], help: 'Puts channels in another order: by a list of names, alphabetically, or reversed.',
  params: [P.m('method', 'Order', [['names', 'As listed'], ['alpha', 'Alphabetically'], ['reverse', 'Reversed'], ['value', 'By value (largest first)']]), P.t('names', 'Names (first ones)', '')],
  cook(ctx) {
    const c = first(ctx);
    let idx = c.names.map((_, i) => i);
    const m = String(ctx.p.method);
    if (m === 'alpha') idx.sort((a, b) => c.names[a].localeCompare(c.names[b]));
    else if (m === 'reverse') idx.reverse();
    else if (m === 'value') idx.sort((a, b) => (c.values[b][0] ?? 0) - (c.values[a][0] ?? 0));
    else {
      const want = String(ctx.p.names ?? '').split(/[\s,]+/).filter(Boolean);
      const firstOnes = want.map((n) => c.names.indexOf(n)).filter((i) => i >= 0);
      idx = [...firstOnes, ...idx.filter((i) => !firstOnes.includes(i))];
    }
    return { chans: { names: idx.map((i) => c.names[i]), values: idx.map((i) => c.values[i]), rate: c.rate } };
  },
});

defineOp({
  type: 'replace', family: 'CHOP', label: 'Replace', group: 'Filters', inputs: [2, 2], help: 'The first input with channels of the same name taken from the second input.',
  params: [P.b('add', 'Also add channels only the second input has', false)],
  cook(ctx) {
    const a = first(ctx), b = ctx.inputs[1]?.chans ?? EMPTY;
    const names = [...a.names], values = a.values.map((v, i) => { const j = b.names.indexOf(a.names[i]); return j >= 0 ? b.values[j] : v; });
    if (ctx.p.add) b.names.forEach((n, j) => { if (!names.includes(n)) { names.push(n); values.push(b.values[j]); } });
    return { chans: { names, values, rate: a.rate } };
  },
});

defineOp({
  type: 'shift', family: 'CHOP', label: 'Shift', group: 'Filters', inputs: [1, 1], help: 'Moves each channel\'s samples along by an offset (wrapping round or holding the ends).',
  params: [P.f('offset', 'Offset (samples)', 1, -10000, 10000), P.f('speed', 'Moves per second', 0, -1000, 1000), P.b('wrap', 'Wrap round', true)],
  cook(ctx) {
    const c = first(ctx);
    const off = num(ctx.p.offset) + num(ctx.p.speed) * ctx.time;
    return { chans: { names: [...c.names], rate: c.rate, values: c.values.map((arr) => {
      const n = arr.length, out = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        let s = i - off;
        s = ctx.p.wrap ? ((s % n) + n) % n : Math.min(n - 1, Math.max(0, s));
        const i0 = Math.floor(s), t = s - i0, i1 = ctx.p.wrap ? (i0 + 1) % n : Math.min(n - 1, i0 + 1);
        out[i] = arr[i0] * (1 - t) + arr[i1] * t;
      }
      return out;
    }) } };
  },
});

defineOp({
  type: 'sortchop', family: 'CHOP', label: 'Sort', group: 'Filters', inputs: [1, 1], help: 'Sorts each channel\'s samples (smallest first or largest first), or shuffles them by a seed.',
  params: [P.m('order', 'Order', [['up', 'Smallest first'], ['down', 'Largest first'], ['random', 'Shuffled']]), P.i('seed', 'Seed', 1, 0, 100000)],
  cook(ctx) {
    const c = first(ctx);
    return { chans: { names: [...c.names], rate: c.rate, values: c.values.map((arr) => {
      const a = Array.from(arr);
      if (ctx.p.order === 'random') {
        let s = Math.round(num(ctx.p.seed, 1)) || 1;
        for (let i = a.length - 1; i > 0; i--) {
          s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff;
          const j = s % (i + 1);
          [a[i], a[j]] = [a[j], a[i]];
        }
      } else a.sort((x, y) => (ctx.p.order === 'down' ? y - x : x - y));
      return Float32Array.from(a);
    }) } };
  },
});

defineOp({
  type: 'splice', family: 'CHOP', label: 'Splice', group: 'Filters', inputs: [2, 2], help: 'Inserts the second input\'s samples into the first input\'s channels at a sample index.',
  params: [P.i('at', 'Insert at sample', 0, 0, 100000), P.i('remove', 'Samples to remove there', 0, 0, 100000)],
  cook(ctx) {
    const a = first(ctx), b = ctx.inputs[1]?.chans ?? EMPTY;
    const at = Math.round(num(ctx.p.at)), rm = Math.round(num(ctx.p.remove));
    return { chans: { names: [...a.names], rate: a.rate, values: a.values.map((arr, i) => {
      const ins = b.values[b.names.indexOf(a.names[i])] ?? b.values[i] ?? new Float32Array(0);
      const k = Math.min(at, arr.length);
      return Float32Array.from([...arr.subarray(0, k), ...ins, ...arr.subarray(Math.min(arr.length, k + rm))]);
    }) } };
  },
});

defineOp({
  type: 'scurve', family: 'CHOP', label: 'S Curve', group: 'Generators', inputs: [0, 0], help: 'An S-shaped ramp of N samples from one value to another (for lookups and easing).',
  params: [P.i('length', 'Samples', 64, 2, 8192), P.f('from', 'From', 0, -1000, 1000), P.f('to', 'To', 1, -1000, 1000), P.m('shape', 'Shape', [['smooth', 'Smooth step'], ['smoother', 'Smoother step'], ['sine', 'Sine'], ['ease', 'Ease in and out (power)']]), P.f('power', 'Power', 3, 1, 10), P.t('name', 'Channel', 'curve')],
  cook(ctx) {
    const n = Math.max(2, Math.round(num(ctx.p.length, 64)));
    const a = num(ctx.p.from), b = num(ctx.p.to), pw = num(ctx.p.power, 3);
    const f = (t: number) => {
      switch (ctx.p.shape) {
        case 'smoother': return t * t * t * (t * (t * 6 - 15) + 10);
        case 'sine': return 0.5 - 0.5 * Math.cos(Math.PI * t);
        case 'ease': return t < 0.5 ? Math.pow(2 * t, pw) / 2 : 1 - Math.pow(2 - 2 * t, pw) / 2;
        default: return t * t * (3 - 2 * t);
      }
    };
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) out[i] = a + (b - a) * f(i / (n - 1));
    return { chans: { names: [String(ctx.p.name || 'curve')], values: [out] } };
  },
});

defineOp({
  type: 'transformchop', family: 'CHOP', label: 'Transform', group: 'Generators', inputs: [0, 1],
  help: 'A 3D transform (move, turn, scale) as 16 matrix channels m0–m15 and tx…sz, combined with a transform from its input.',
  params: [P.xyz('t', 'Move', [0, 0, 0]), P.xyz('r', 'Turn (degrees)', [0, 0, 0]), P.xyz('s', 'Scale', [1, 1, 1]), P.m('order', 'Then', [['after', 'After the input\'s'], ['before', 'Before the input\'s']])],
  cook(ctx) {
    const [tx, ty, tz] = (ctx.p.t as number[]) ?? [0, 0, 0], [rx, ry, rz] = (ctx.p.r as number[]) ?? [0, 0, 0], [sx, sy, sz] = (ctx.p.s as number[]) ?? [1, 1, 1];
    const m = new THREE.Matrix4().compose(new THREE.Vector3(tx, ty, tz), new THREE.Quaternion().setFromEuler(new THREE.Euler(THREE.MathUtils.degToRad(rx), THREE.MathUtils.degToRad(ry), THREE.MathUtils.degToRad(rz))), new THREE.Vector3(sx, sy, sz));
    const inp = first(ctx);
    const get = (n: string) => inp.values[inp.names.indexOf(n)]?.[0];
    if (inp.names.includes('m0')) {
      const im = new THREE.Matrix4().fromArray(Array.from({ length: 16 }, (_, i) => get(`m${i}`) ?? 0));
      if (ctx.p.order === 'before') m.premultiply(im); else m.multiply(im);
    }
    const p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3();
    m.decompose(p, q, s);
    const e = new THREE.Euler().setFromQuaternion(q);
    const names = [...Array.from({ length: 16 }, (_, i) => `m${i}`), 'tx', 'ty', 'tz', 'rx', 'ry', 'rz', 'sx', 'sy', 'sz'];
    return { chans: one(names, [...m.elements, p.x, p.y, p.z, THREE.MathUtils.radToDeg(e.x), THREE.MathUtils.radToDeg(e.y), THREE.MathUtils.radToDeg(e.z), s.x, s.y, s.z]) };
  },
});

// ---------------------------------------------------------------- time

/** Per-channel state by name. */
function slot(st: OpState, key: string, name: string, init: number): { v: number } {
  const m = (st.data[key] ??= {}) as Record<string, { v: number }>;
  return (m[name] ??= { v: init });
}

defineOp({
  type: 'lag', family: 'CHOP', label: 'Lag', group: 'Filters', inputs: [1, 1], help: 'Follows its input slowly, with separate times going up and going down (seconds to get two thirds of the way).',
  params: [P.f('up', 'Rise time (s)', 0.2, 0, 60), P.f('down', 'Fall time (s)', 1, 0, 60), P.m('kind', 'Curve', [['exp', 'Smooth (exponential)'], ['linear', 'Straight (units per second = 1/time)']])],
  cook(ctx) {
    const c = first(ctx);
    return { chans: { names: [...c.names], values: c.values.map((arr, ci) => arr.map((v, i) => {
      const s = slot(ctx.state, 'lag', `${c.names[ci]}:${i}`, v);
      const t = v > s.v ? num(ctx.p.up) : num(ctx.p.down);
      if (t <= 0) s.v = v;
      else if (ctx.p.kind === 'linear') s.v += Math.sign(v - s.v) * Math.min(Math.abs(v - s.v), ctx.dt / t);
      else s.v += (v - s.v) * (1 - Math.exp(-ctx.dt / t));
      return s.v;
    })) } };
  },
});

defineOp({
  type: 'pulse', family: 'CHOP', label: 'Pulse', group: 'Generators', inputs: [0, 1], help: 'Gives 1 for one frame (or a set time) every interval, when pulsed, or when the input channel goes on.',
  params: [P.f('interval', 'Every (s, 0 = off)', 1, 0, 3600), P.f('width', 'Stays on (s, 0 = one frame)', 0, 0, 60), P.pulse('fire', 'Pulse now'), P.t('name', 'Channel', 'pulse')],
  cook(ctx) {
    const st = ctx.state.data;
    const iv = num(ctx.p.interval);
    let fire = !!ctx.p.fire;
    if (iv > 0) {
      const k = Math.floor(ctx.time / iv);
      if (st.k !== undefined && k !== st.k) fire = true;
      st.k = k;
    }
    const inp = ctx.inputs[0]?.chans?.values[0]?.[0] ?? 0;
    if (inp > 0.5 && !(st.in > 0.5)) fire = true;
    st.in = inp;
    if (fire) st.until = ctx.time + num(ctx.p.width);
    const on = fire || (st.until !== undefined && ctx.time < st.until);
    st.count = (st.count ?? 0) + (fire ? 1 : 0);
    return { chans: one([String(ctx.p.name || 'pulse'), 'count'], [on ? 1 : 0, st.count]) };
  },
});

defineOp({
  type: 'record', family: 'CHOP', label: 'Record', group: 'Filters', inputs: [1, 1], help: 'Records its input over time into samples (one per frame) while Record is on; the result is the recording.',
  params: [P.b('record', 'Record', true), P.i('length', 'Longest (samples)', 600, 1, 100000), P.m('full', 'When full', [['roll', 'Drop the oldest'], ['stop', 'Stop recording']]), P.pulse('clear', 'Clear')],
  cook(ctx) {
    const c = first(ctx);
    const st = ctx.state.data;
    if (ctx.p.clear || !st.rec) st.rec = {} as Record<string, number[]>;
    const rec = st.rec as Record<string, number[]>;
    const max = Math.max(1, Math.round(num(ctx.p.length, 600)));
    if (ctx.p.record && st.frame !== ctx.frame) {
      st.frame = ctx.frame;
      c.names.forEach((n, i) => {
        const a = (rec[n] ??= []);
        if (a.length >= max) {
          if (ctx.p.full === 'stop') return;
          a.splice(0, a.length - max + 1);
        }
        a.push(c.values[i][0] ?? 0);
      });
    }
    const names = Object.keys(rec);
    return { chans: { names, values: names.map((n) => Float32Array.from(rec[n])), rate: ctx.dt > 0 ? 1 / ctx.dt : 60 } };
  },
});

defineOp({
  type: 'gesture', family: 'CHOP', label: 'Gesture', group: 'Filters', inputs: [1, 1], help: 'Records a movement of its input while Record is on, then plays it back in a loop (a hand-made animation).',
  params: [P.b('record', 'Record', false), P.f('speed', 'Playback speed', 1, -10, 10), P.b('loop', 'Loop', true), P.pulse('clear', 'Clear')],
  cook(ctx) {
    const c = first(ctx);
    const st = ctx.state.data;
    if (ctx.p.clear) { st.take = null; st.pos = 0; }
    if (ctx.p.record) {
      if (!st.recording) { st.take = { names: [...c.names], frames: [] as number[][], dt: [] as number[] }; st.recording = true; }
      if (st.frame !== ctx.frame) { st.frame = ctx.frame; st.take.frames.push(c.values.map((v) => v[0] ?? 0)); st.take.dt.push(ctx.dt); }
      return { chans: one([...c.names], c.values.map((v) => v[0] ?? 0)) };
    }
    st.recording = false;
    const take = st.take as { names: string[]; frames: number[][]; dt: number[] } | null;
    if (!take || !take.frames.length) return { chans: one([...c.names], c.values.map((v) => v[0] ?? 0)) };
    const total = take.dt.reduce((s, x) => s + x, 0) || 1;
    st.pos = (st.pos ?? 0) + ctx.dt * num(ctx.p.speed, 1);
    if (ctx.p.loop) st.pos = ((st.pos % total) + total) % total;
    else st.pos = Math.min(total, Math.max(0, st.pos));
    let t = 0, k = 0;
    while (k < take.frames.length - 1 && t + take.dt[k] < st.pos) t += take.dt[k++];
    return { chans: one([...take.names, 'playing'], [...take.frames[k], st.pos < total || ctx.p.loop ? 1 : 0]) };
  },
});

defineOp({
  type: 'sequencer', family: 'CHOP', label: 'Sequencer', group: 'Generators', inputs: [0, 0],
  help: 'A step sequencer: rows of values (one row per channel, steps separated by spaces) played at a tempo; gives every row\'s current value, the step and a trigger on each step.',
  params: [P.code('steps', 'Steps (name: values)', 'kick: 1 0 0 0 1 0 0 0\nsnare: 0 0 1 0 0 0 1 0\nlevel: 0.2 0.4 0.6 0.8 1 0.8 0.6 0.4'), P.f('bpm', 'Tempo (BPM)', 120, 1, 400), P.f('per', 'Steps per beat', 2, 0.25, 16), P.b('play', 'Play', true), P.b('global', 'Follow the show clock', true), P.pulse('reset', 'Back to the first step')],
  cook(ctx) {
    const rows = String(ctx.p.steps ?? '').split('\n').map((l) => l.trim()).filter(Boolean).map((l, i) => {
      const m = /^([\w.]+)\s*:\s*(.*)$/.exec(l);
      return { name: m ? m[1] : `row${i + 1}`, vals: (m ? m[2] : l).split(/[\s,]+/).filter(Boolean).map((x) => num(x)) };
    }).filter((r) => r.vals.length);
    const st = ctx.state.data;
    const rate = (num(ctx.p.bpm, 120) / 60) * num(ctx.p.per, 2);
    if (ctx.p.reset) st.pos = 0;
    if (ctx.p.play) st.pos = ctx.p.global ? ctx.time * rate : (st.pos ?? 0) + ctx.dt * rate;
    const step = Math.floor(st.pos ?? 0);
    const trig = step !== st.last ? 1 : 0;
    st.last = step;
    const len = Math.max(1, ...rows.map((r) => r.vals.length));
    return { chans: one([...rows.map((r) => r.name), 'step', 'trigger'], [...rows.map((r) => r.vals[step % r.vals.length]), step % len, trig]) };
  },
});

defineOp({
  type: 'feedbackchop', family: 'CHOP', label: 'Feedback', group: 'Routing', inputs: [1, 1], help: 'Last frame\'s channels of a target CHOP (start a feedback loop: input → … → target). Shows the input until the target has cooked.',
  params: [P.op('target', 'Target CHOP', 'CHOP'), P.pulse('reset', 'Reset')],
  cook(ctx) {
    ctx.state.data.target = String(ctx.p.target);
    if (ctx.p.reset) ctx.state.data.last = null;
    return { chans: (ctx.state.data.last as Channels | null) ?? first(ctx) };
  },
  ...({
    endFrame(rt: NetworkRuntime, op: any, st: OpState) {
      const tgt = rt.resolve(st.data.target ?? '', op.id);
      const res = tgt && rt.states.get(tgt.id);
      if (res?.result?.chans && res.frame === rt.frame) st.data.last = { names: [...res.result.chans.names], values: res.result.chans.values.map((v) => Float32Array.from(v)) };
    },
  } as any),
});

// ---------------------------------------------------------------- reading the app

defineOp({
  type: 'parameterchop', family: 'CHOP', label: 'Parameter', group: 'Inputs', inputs: [0, 0], help: 'Another operator\'s numeric parameters as channels (named like the parameters).',
  params: [P.t('op', 'Operator', ''), P.t('names', 'Parameters (empty = all numbers)', '')],
  cook(ctx) {
    const o = ctx.rt.resolve(String(ctx.p.op ?? ''), ctx.op.id);
    if (!o) return { chans: EMPTY };
    const vals = ctx.rt.paramValues(o);
    const match = nameMatch(String(ctx.p.names ?? ''));
    const names: string[] = [], values: number[] = [];
    for (const pd of ctx.rt.params(o)) {
      const v = vals[pd.key];
      if (!match(pd.key)) continue;
      if (typeof v === 'number' || typeof v === 'boolean') { names.push(pd.key); values.push(Number(v)); }
      else if (Array.isArray(v) && v.every((x) => typeof x === 'number')) v.forEach((x, i) => { names.push(`${pd.key}${'xyzw'[i] ?? i}`); values.push(x); });
    }
    return { chans: one(names, values) };
  },
});

defineOp({
  type: 'objectchop', family: 'CHOP', label: 'Object', group: 'Inputs', inputs: [0, 0], help: 'Where a 3D object (COMP) is: its position, and its distance and direction to a second object.',
  params: [P.op('a', 'Object', 'COMP'), P.op('b', 'Relative to (optional)', 'COMP')],
  cook(ctx) {
    const pos = (name: unknown) => {
      const o = name ? ctx.rt.resolve(String(name), ctx.op.id) : undefined;
      const obj = o ? ctx.rt.cook(o.id)?.obj : null;
      if (!obj) return null;
      obj.updateWorldMatrix(true, false);
      return new THREE.Vector3().setFromMatrixPosition(obj.matrixWorld);
    };
    const a = pos(ctx.p.a), b = pos(ctx.p.b);
    if (!a) return { chans: EMPTY };
    const names = ['tx', 'ty', 'tz'], vals = [a.x, a.y, a.z];
    if (b) {
      const d = a.clone().sub(b);
      names.push('distance', 'dx', 'dy', 'dz', 'bearing', 'elevation');
      vals.push(d.length(), d.x, d.y, d.z, THREE.MathUtils.radToDeg(Math.atan2(d.x, -d.z)), THREE.MathUtils.radToDeg(Math.atan2(d.y, Math.hypot(d.x, d.z))));
    }
    return { chans: one(names, vals) };
  },
});

defineOp({
  type: 'performchop', family: 'CHOP', label: 'Perform', group: 'Inputs', inputs: [0, 0], help: 'How the app runs: frames per second, frame time and the time this network took to cook last frame (ms).',
  params: [],
  cook(ctx) {
    const st = ctx.state.data;
    st.fps = st.fps ? st.fps * 0.9 + (ctx.dt > 0 ? 1 / ctx.dt : 0) * 0.1 : ctx.dt > 0 ? 1 / ctx.dt : 0;
    let cook = 0;
    for (const s of ctx.rt.states.values()) if (s.frame === ctx.frame - 1 || s.frame === ctx.frame) cook += s.ms ?? 0;
    const mem = (performance as any).memory?.usedJSHeapSize ?? 0;
    return { chans: one(['fps', 'frame_ms', 'cook_ms', 'frame', 'time', 'heap_mb'], [st.fps, ctx.dt * 1000, cook, ctx.frame, ctx.time, mem / 1048576]) };
  },
});

defineOp({
  type: 'fileinchop', family: 'CHOP', label: 'File In', group: 'Inputs', inputs: [0, 0], help: 'Channels from a CSV or JSON file of the exhibit: one channel per column (or key), one sample per row.',
  params: [P.asset('file', 'File', 'data'), P.b('header', 'First row names the channels (CSV)', true)],
  cook(ctx) {
    const st = ctx.state.data;
    const id = String(ctx.p.file ?? '');
    if (st.file !== id) {
      st.file = id;
      st.chans = null;
      const url = ctx.rt.live.host.assets?.url(id);
      if (url) fetch(url).then((r) => r.text()).then((t) => (st.text = t)).catch((e) => (st.err = String(e)));
    }
    if (st.err) throw new Error(st.err);
    if (st.text !== undefined && st.parsedFor !== `${st.text.length}:${ctx.p.header}`) {
      st.parsedFor = `${st.text.length}:${ctx.p.header}`;
      st.chans = parseChannels(String(st.text), !!ctx.p.header);
    }
    return { chans: (st.chans as Channels | null) ?? EMPTY };
  },
});

/** CSV (columns → channels) or JSON (arrays of numbers or of objects) as channels. */
export function parseChannels(text: string, header: boolean): Channels {
  const t = text.trim();
  if (t.startsWith('{') || t.startsWith('[')) {
    try {
      const j = JSON.parse(t);
      if (Array.isArray(j) && j.every((x) => typeof x === 'number')) return { names: ['chan1'], values: [Float32Array.from(j)] };
      const rows: any[] = Array.isArray(j) ? j : Object.entries(j).map(([k, v]) => ({ [k]: v }));
      if (!Array.isArray(j)) {
        const names = Object.keys(j);
        return { names, values: names.map((k) => (Array.isArray(j[k]) ? Float32Array.from(j[k].map(Number)) : Float32Array.of(Number(j[k]) || 0))) };
      }
      const names = [...new Set(rows.flatMap((r) => (r && typeof r === 'object' ? Object.keys(r) : [])))].filter((k) => rows.some((r) => Number.isFinite(Number(r?.[k]))));
      return { names, values: names.map((k) => Float32Array.from(rows.map((r) => Number(r?.[k]) || 0))) };
    } catch {
      return EMPTY;
    }
  }
  const lines = t.split(/\r?\n/).filter((l) => l.trim()).map((l) => l.split(/[,;\t]/).map((c) => c.trim().replace(/^"|"$/g, '')));
  if (!lines.length) return EMPTY;
  const cols = Math.max(...lines.map((l) => l.length));
  const names = header ? Array.from({ length: cols }, (_, i) => lines[0][i] || `chan${i + 1}`) : Array.from({ length: cols }, (_, i) => `chan${i + 1}`);
  const body = header ? lines.slice(1) : lines;
  return { names, values: names.map((_, i) => Float32Array.from(body.map((r) => num(r[i])))) };
}

// ---------------------------------------------------------------- more inputs

defineOp({
  type: 'joystick', family: 'CHOP', label: 'Joystick', group: 'Inputs', inputs: [0, 0], help: 'A game controller, joystick or arcade panel on this computer: axes (−1 to 1) and buttons (0–1).',
  params: [P.i('index', 'Controller (0 = first connected)', 0, 0, 7), P.f('dead', 'Dead zone', 0.08, 0, 0.5)],
  cook(ctx) {
    const pads = typeof navigator !== 'undefined' && navigator.getGamepads ? Array.from(navigator.getGamepads()).filter(Boolean) as Gamepad[] : [];
    const pad = pads[Math.round(num(ctx.p.index))];
    if (!pad) return { chans: one(['connected'], [0]) };
    const dz = num(ctx.p.dead, 0.08);
    const axes = pad.axes.map((v) => (Math.abs(v) < dz ? 0 : (v - Math.sign(v) * dz) / (1 - dz)));
    return { chans: one(['connected', ...axes.map((_, i) => `axis${i}`), ...pad.buttons.map((_, i) => `button${i}`)], [1, ...axes, ...pad.buttons.map((b) => b.value)]) };
  },
});

// Pointer pressure and tilt, and touches, of this page.
const pen = { x: 0.5, y: 0.5, pressure: 0, tiltx: 0, tilty: 0, twist: 0, down: 0, pen: 0 };
const touches = new Map<number, { x: number; y: number; t: number }>();
if (typeof window !== 'undefined') {
  const move = (e: PointerEvent) => {
    const x = e.clientX / Math.max(1, innerWidth), y = 1 - e.clientY / Math.max(1, innerHeight);
    if (e.pointerType === 'touch') {
      if (e.type === 'pointerup' || e.type === 'pointercancel') touches.delete(e.pointerId);
      else if (e.type === 'pointerdown' || touches.has(e.pointerId)) touches.set(e.pointerId, { x, y, t: touches.get(e.pointerId)?.t ?? performance.now() });
      return;
    }
    Object.assign(pen, { x, y, pressure: e.pressure, tiltx: e.tiltX, tilty: e.tiltY, twist: e.twist ?? 0, down: e.buttons ? 1 : 0, pen: e.pointerType === 'pen' ? 1 : 0 });
  };
  for (const t of ['pointermove', 'pointerdown', 'pointerup', 'pointercancel']) window.addEventListener(t, move as EventListener, { passive: true });
}

defineOp({
  type: 'tablet', family: 'CHOP', label: 'Tablet', group: 'Inputs', inputs: [0, 0], help: 'A pen tablet or stylus on this page: position, pressure, tilt and twist (and whether it is a pen).',
  params: [],
  cook() {
    return { chans: one(['x', 'y', 'pressure', 'tiltx', 'tilty', 'twist', 'down', 'pen'], [pen.x, pen.y, pen.pressure, pen.tiltx, pen.tilty, pen.twist, pen.down, pen.pen]) };
  },
});

defineOp({
  type: 'multitouch', family: 'CHOP', label: 'Multi-touch', group: 'Inputs', inputs: [0, 0], help: 'Fingers on a touch screen or table: how many, and each one\'s position (oldest first) and how long it has been down.',
  params: [P.i('max', 'Fingers', 10, 1, 20)],
  cook(ctx) {
    const list = [...touches.values()].sort((a, b) => a.t - b.t).slice(0, Math.round(num(ctx.p.max, 10)));
    const names = ['count'], vals = [list.length];
    const now = performance.now();
    for (let i = 0; i < Math.round(num(ctx.p.max, 10)); i++) {
      const t = list[i];
      names.push(`t${i + 1}x`, `t${i + 1}y`, `t${i + 1}down`, `t${i + 1}secs`);
      vals.push(t?.x ?? 0, t?.y ?? 0, t ? 1 : 0, t ? (now - t.t) / 1000 : 0);
    }
    return { chans: one(names, vals) };
  },
});

const motion = { ax: 0, ay: 0, az: 0, alpha: 0, beta: 0, gamma: 0, have: 0 };
if (typeof window !== 'undefined') {
  window.addEventListener('devicemotion', (e) => {
    const a = e.accelerationIncludingGravity;
    if (a) Object.assign(motion, { ax: a.x ?? 0, ay: a.y ?? 0, az: a.z ?? 0, have: 1 });
  });
  window.addEventListener('deviceorientation', (e) => Object.assign(motion, { alpha: e.alpha ?? 0, beta: e.beta ?? 0, gamma: e.gamma ?? 0, have: 1 }));
}

defineOp({
  type: 'motionchop', family: 'CHOP', label: 'Device Motion', group: 'Inputs', inputs: [0, 0], help: 'A tablet\'s or phone\'s tilt (degrees) and acceleration with gravity (m/s²), where the device has the sensors.',
  params: [],
  cook() {
    return { chans: one(['ax', 'ay', 'az', 'heading', 'tiltfront', 'tiltside', 'sensors'], [motion.ax, motion.ay, motion.az, motion.alpha, motion.beta, motion.gamma, motion.have]) };
  },
});

export type { CookCtx };
