// The Animation COMP: channels drawn as keyframes in a curve editor (each key with how it eases to
// the next), played on its own clock, on the show clock or at a time from its input; its channels
// feed parameters like any CHOP's.

import { defineOp, P } from './types';
import type { AnimKey, AnimData, AnimChannel } from '../../shared/model';

const num = (v: unknown, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);

function ease(kind: string | undefined, x: number): number {
  switch (kind) {
    case 'linear': return x;
    case 'step': return 0;
    case 'easein': return x * x * x;
    case 'easeout': return 1 - Math.pow(1 - x, 3);
    case 'easeinout': return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
    case 'bounce': {
      const n = 7.5625, d = 2.75;
      if (x < 1 / d) return n * x * x;
      if (x < 2 / d) return n * (x -= 1.5 / d) * x + 0.75;
      if (x < 2.5 / d) return n * (x -= 2.25 / d) * x + 0.9375;
      return n * (x -= 2.625 / d) * x + 0.984375;
    }
    case 'elastic': return x === 0 || x === 1 ? x : Math.pow(2, -10 * x) * Math.sin((x * 10 - 0.75) * ((2 * Math.PI) / 3)) + 1;
    default: return x;
  }
}

/** A channel's value at time `t`: keys in time order; `smooth` keys pass smoothly through their neighbours. */
export function animValue(keys: AnimKey[], t: number): number {
  if (!keys.length) return 0;
  if (t <= keys[0].t) return keys[0].v;
  const last = keys[keys.length - 1];
  if (t >= last.t) return last.v;
  let i = 0;
  while (i < keys.length - 2 && keys[i + 1].t <= t) i++;
  const a = keys[i], b = keys[i + 1];
  const span = Math.max(1e-9, b.t - a.t), x = (t - a.t) / span;
  if ((a.ease ?? 'smooth') !== 'smooth') return a.v + (b.v - a.v) * ease(a.ease, x);
  // Cubic Hermite with tangents from the neighbours (flat at the ends and at turning points).
  const slope = (k: number) => {
    const p = keys[k - 1], n = keys[k + 1], c = keys[k];
    if (!p || !n) return 0;
    if ((c.v - p.v) * (n.v - c.v) <= 0) return 0;
    return (n.v - p.v) / Math.max(1e-9, n.t - p.t);
  };
  const m0 = slope(i) * span, m1 = slope(i + 1) * span;
  const x2 = x * x, x3 = x2 * x;
  return (2 * x3 - 3 * x2 + 1) * a.v + (x3 - 2 * x2 + x) * m0 + (-2 * x3 + 3 * x2) * b.v + (x3 - x2) * m1;
}

export const DEFAULT_ANIM: AnimData = { channels: [{ name: 'value', keys: [{ t: 0, v: 0, ease: 'smooth' }, { t: 2, v: 1, ease: 'smooth' }, { t: 4, v: 0, ease: 'smooth' }] }] };

defineOp({
  type: 'animation', family: 'COMP', label: 'Animation', group: 'Animation', inputs: [0, 1],
  help: 'Keyframed channels you draw in a curve editor (each key with an ease: smooth, linear, ease in/out, step, bounce, elastic), played on its own clock, the show clock, or at a time from its input; bind parameters to its channels like a CHOP\'s.',
  params: [P.f('length', 'Length (s)', 4, 0.01, 36000), P.b('loop', 'Loop', true), P.b('play', 'Play', true), P.f('speed', 'Speed', 1, -10, 10),
    P.m('clock', 'Time from', [['own', 'Its own clock'], ['show', 'The show clock'], ['input', 'The input CHOP (seconds)']]), P.f('cue', 'Go to (s)', 0, 0, 36000), P.pulse('jump', 'Go there now'), P.pulse('restart', 'Back to the start')],
  cook(ctx) {
    const st = ctx.state.data;
    const len = Math.max(0.01, num(ctx.p.length, 4));
    let t: number;
    if (ctx.p.clock === 'show') t = ctx.time * num(ctx.p.speed, 1);
    else if (ctx.p.clock === 'input') t = ctx.inputs[0]?.chans?.values[0]?.[0] ?? 0;
    else {
      if (ctx.p.restart) st.t = 0;
      if (ctx.p.jump) st.t = num(ctx.p.cue);
      if (st.frame !== ctx.frame) {
        st.frame = ctx.frame;
        if (ctx.p.play) st.t = (st.t ?? 0) + ctx.dt * num(ctx.p.speed, 1);
      }
      t = st.t ?? 0;
    }
    if (ctx.p.loop) t = ((t % len) + len) % len;
    else t = Math.max(0, Math.min(len, t));
    if (ctx.p.clock === 'own') st.t = t;
    const data = ctx.op.anim ?? DEFAULT_ANIM;
    const names = data.channels.map((c) => c.name), values = data.channels.map((c) => Float32Array.of(animValue(c.keys, t)));
    st.time = t;
    return { chans: { names: [...names, 'time', 'progress'], values: [...values, Float32Array.of(t), Float32Array.of(t / len)] } };
  },
  methods: {
    /** op('anim1').keys('x'): a channel's keys ({t, v, ease}, in time order). */
    keys: (_rt, op, _st, name: unknown) => structuredClone(chanOf(op.anim ?? DEFAULT_ANIM, name)?.keys ?? []),
    /** op('anim1').valueAt('x', 1.5): a channel's value at a time (seconds), whatever is playing. */
    valueAt: (_rt, op, _st, name: unknown, t: unknown) => { const c = chanOf(op.anim ?? DEFAULT_ANIM, name); return c ? animValue(c.keys, Number(t) || 0) : 0; },
    /** op('anim1').seek(2): jumps its own clock to a time (seconds). */
    seek: (_rt, _op, st, t: unknown) => void (st.data.t = Number(t) || 0),
  },
});

/** A channel by name, or by index when given a number. */
function chanOf(d: AnimData, name: unknown): AnimChannel | undefined {
  return typeof name === 'number' ? d.channels[name] : d.channels.find((c) => c.name === String(name ?? ''));
}
