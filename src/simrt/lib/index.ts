// 'simulatorium/index.js' for simulation packs: maths, numbers as text, DOM and Markdown helpers.
// Written from the published pack API (Simulatorium, docs/simulatorium.d.ts); no code of that app is used.

import { markdownBlock, markdownLine } from '../md';

export const clamp = (x: number, lo: number, hi: number) => (x < lo ? lo : x > hi ? hi : x);
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const invLerp = (a: number, b: number, x: number) => (b === a ? 0 : (x - a) / (b - a));
export function smoothstep(a: number, b: number, x: number) {
  const t = clamp(invLerp(a, b, x), 0, 1);
  return t * t * (3 - 2 * t);
}
export const deg = (rad: number) => (rad * 180) / Math.PI;
export const rad = (deg: number) => (deg * Math.PI) / 180;
export const sq = (x: number) => x * x;

/** Moves value toward target by at most maxStep. */
export function approach(value: number, target: number, maxStep: number) {
  return value < target ? Math.min(target, value + maxStep) : Math.max(target, value - maxStep);
}

/** First-order lag: y moved toward x with time constant tau (s) over dt (s), exact for a constant x. */
export function lag(y: number, x: number, dt: number, tau: number) {
  if (!(tau > 0)) return x;
  return x + (y - x) * Math.exp(-dt / tau);
}

/** Linear interpolation in a table with rising xs; ends held unless extrapolate. */
export function interp1(xs: number[], ys: number[], x: number, extrapolate = false) {
  const n = xs.length;
  if (!n) return NaN;
  if (n === 1) return ys[0];
  if (x <= xs[0] && !extrapolate) return ys[0];
  if (x >= xs[n - 1] && !extrapolate) return ys[n - 1];
  let lo = 0, hi = n - 1;
  if (x <= xs[0]) hi = 1;
  else if (x >= xs[n - 1]) lo = n - 2;
  else {
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (xs[mid] <= x) lo = mid;
      else hi = mid;
    }
  }
  return ys[lo] + ((ys[hi] - ys[lo]) * (x - xs[lo])) / (xs[hi] - xs[lo]);
}

/** One fourth-order Runge–Kutta step of dy/dt = f(t, y). */
export function rk4(f: (t: number, y: number[]) => number[], t: number, y: number[], h: number): number[] {
  const add = (a: number[], b: number[], s: number) => a.map((v, i) => v + b[i] * s);
  const k1 = f(t, y);
  const k2 = f(t + h / 2, add(y, k1, h / 2));
  const k3 = f(t + h / 2, add(y, k2, h / 2));
  const k4 = f(t + h, add(y, k3, h));
  return y.map((v, i) => v + (h / 6) * (k1[i] + 2 * k2[i] + 2 * k3[i] + k4[i]));
}

/** A root of f between a and b (f(a) and f(b) must differ in sign). */
export function bisect(f: (x: number) => number, a: number, b: number, tol = 1e-10) {
  let fa = f(a);
  const fb = f(b);
  if (fa === 0) return a;
  if (fb === 0) return b;
  if (fa * fb > 0) throw new Error('bisect: f(a) and f(b) have the same sign');
  for (let i = 0; i < 200 && Math.abs(b - a) > tol * Math.max(1, Math.abs(a) + Math.abs(b)); i++) {
    const m = (a + b) / 2, fm = f(m);
    if (fm === 0) return m;
    if (fa * fm < 0) b = m;
    else {
      a = m;
      fa = fm;
    }
  }
  return (a + b) / 2;
}

/** Solves A x = b by Gaussian elimination with partial pivoting. */
export function solveLinear(A: number[][], b: number[]): number[] {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-300) throw new Error('solveLinear: the matrix is singular');
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = c + 1; r < n; r++) {
      const k = M[r][c] / M[c][c];
      if (k) for (let j = c; j <= n; j++) M[r][j] -= k * M[c][j];
    }
  }
  const x = new Array(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = M[r][n];
    for (let j = r + 1; j < n; j++) s -= M[r][j] * x[j];
    x[r] = s / M[r][r];
  }
  return x;
}

/** output = bias + kp·e + ki·∫e dt + kd·de/dt, limited to [min, max], with anti-wind-up. */
export class PID {
  kp: number; ki: number; kd: number; min: number; max: number; bias: number;
  private integral = 0;
  private last: number | null = null;
  constructor(o: { kp?: number; ki?: number; kd?: number; min?: number; max?: number; bias?: number } = {}) {
    this.kp = o.kp ?? 1; this.ki = o.ki ?? 0; this.kd = o.kd ?? 0;
    this.min = o.min ?? -Infinity; this.max = o.max ?? Infinity; this.bias = o.bias ?? 0;
  }
  step(error: number, dt: number) {
    const d = this.last === null || !(dt > 0) ? 0 : (error - this.last) / dt;
    this.last = error;
    const trial = this.integral + error * (dt > 0 ? dt : 0);
    const raw = this.bias + this.kp * error + this.ki * trial + this.kd * d;
    const out = clamp(raw, this.min, this.max);
    // Integrate only while the output is not held at a limit by the integral (anti-wind-up).
    if (out === raw || (raw > this.max && error < 0) || (raw < this.min && error > 0)) this.integral = trial;
    return out;
  }
  reset(integral = 0) {
    this.integral = integral;
    this.last = null;
  }
}

/** Repeatable random numbers: r() in [0, 1), r.normal() a standard normal deviate. */
export function rng(seed = 1): (() => number) & { normal(): number } {
  let s = seed >>> 0 || 0x9e3779b9;
  let spare: number | null = null;
  const r = (() => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }) as (() => number) & { normal(): number };
  r.normal = () => {
    if (spare !== null) {
      const v = spare;
      spare = null;
      return v;
    }
    let u = 0, v = 0, q = 0;
    do {
      u = r() * 2 - 1;
      v = r() * 2 - 1;
      q = u * u + v * v;
    } while (q >= 1 || q === 0);
    const k = Math.sqrt((-2 * Math.log(q)) / q);
    spare = v * k;
    return u * k;
  };
  return r;
}

/** About `count` round numbers spanning [lo, hi]. */
export function ticks(lo: number, hi: number, count = 5): number[] {
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return [];
  if (hi < lo) [lo, hi] = [hi, lo];
  if (hi === lo) return [lo];
  const raw = (hi - lo) / Math.max(1, count);
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const f = raw / mag;
  const step = (f < 1.5 ? 1 : f < 3 ? 2 : f < 7 ? 5 : 10) * mag;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step - 1e-9) * step; v <= hi + step * 1e-9; v += step) out.push(Math.abs(v) < step * 1e-9 ? 0 : +v.toPrecision(12));
  return out;
}

/** fmt(3.14159, 2) → '3.14'; a minus sign, not a hyphen. */
export function fmt(v: number, digits = 2): string {
  if (typeof v !== 'number' || Number.isNaN(v)) return '—';
  if (!Number.isFinite(v)) return v > 0 ? '∞' : '−∞';
  const s = v.toFixed(Math.max(0, Math.min(20, digits)));
  return /^-0(\.0+)?$/.test(s) ? s.slice(1) : s.replace('-', '−');
}

/** fmtGroup(1234567) → '1 234 567' (thin spaces between groups of three). */
export function fmtGroup(v: number, digits = 0): string {
  const s = fmt(v, digits);
  const [int, dec] = s.split('.');
  const sign = int.startsWith('−') ? '−' : '';
  const body = sign ? int.slice(1) : int;
  return sign + body.replace(/\B(?=(\d{3})+(?!\d))/g, '\u2009') + (dec !== undefined ? '.' + dec : '');
}

/** fmtTime(3725) → '1:02:05'; fmtTime(65) → '1:05'. */
export function fmtTime(seconds: number): string {
  const neg = seconds < 0;
  let s = Math.floor(Math.abs(seconds));
  const h = Math.floor(s / 3600);
  s -= h * 3600;
  const m = Math.floor(s / 60);
  s -= m * 60;
  const two = (n: number) => String(n).padStart(2, '0');
  return (neg ? '−' : '') + (h ? `${h}:${two(m)}:${two(s)}` : `${m}:${two(s)}`);
}

/**
 * h('div.cls#id', { onclick, style: { … }, title }, 'text', child, [children]) → an element.
 * A tag name of '' is a div.
 */
export function h(spec: string, ...rest: any[]): HTMLElement {
  const m = /^([a-z0-9-]*)((?:[.#][\w-]+)*)$/i.exec(spec.trim());
  const el = document.createElement((m?.[1] || 'div').toLowerCase());
  for (const part of (m?.[2] ?? '').match(/[.#][\w-]+/g) ?? []) {
    if (part[0] === '.') el.classList.add(part.slice(1));
    else el.id = part.slice(1);
  }
  const put = (x: any) => {
    if (x === null || x === undefined || x === false) return;
    if (Array.isArray(x)) x.forEach(put);
    else if (x instanceof Node) el.appendChild(x);
    else if (typeof x === 'object') {
      for (const [k, v] of Object.entries(x)) {
        if (k === 'style' && v && typeof v === 'object') Object.assign(el.style, v);
        else if (k === 'class' || k === 'className') el.className = [el.className, String(v)].filter(Boolean).join(' ');
        else if (k === 'dataset' && v && typeof v === 'object') Object.assign(el.dataset, v);
        else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
        else if (k in el && typeof v !== 'string') (el as any)[k] = v;
        else if (v === true) el.setAttribute(k, '');
        else if (v !== false && v !== null && v !== undefined) el.setAttribute(k, String(v));
      }
    } else el.appendChild(document.createTextNode(String(x)));
  };
  rest.forEach(put);
  return el;
}

export function clear<T extends Element>(el: T): T {
  while (el.firstChild) el.removeChild(el.firstChild);
  return el;
}

export const markdown = (source: string) => markdownBlock(source);
export const markdownInline = (source: string) => markdownLine(source);
