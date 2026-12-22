// 2D geometry for vector animation: affine matrices, SVG path data (parse, write, transform,
// bounds, flatten), curve fitting for freehand drawing, and shape morphing for shape tweens.

import type { Matrix2D, Paint, VPath } from '../../shared/model';

export type M = Matrix2D;
export const IDENTITY: M = [1, 0, 0, 1, 0, 0];

// ---------------------------------------------------------------- matrices

/** m ∘ n: apply n, then m. */
export function mul(m: M, n: M): M {
  return [
    m[0] * n[0] + m[2] * n[1],
    m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3],
    m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4],
    m[1] * n[4] + m[3] * n[5] + m[5],
  ];
}

export function invert(m: M): M {
  const det = m[0] * m[3] - m[1] * m[2];
  if (Math.abs(det) < 1e-12) return [1, 0, 0, 1, -m[4], -m[5]];
  const a = m[3] / det, b = -m[1] / det, c = -m[2] / det, d = m[0] / det;
  return [a, b, c, d, -(a * m[4] + c * m[5]), -(b * m[4] + d * m[5])];
}

export function apply(m: M, x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

export function translation(x: number, y: number): M {
  return [1, 0, 0, 1, x, y];
}

/** Scale about (cx, cy). */
export function scaling(sx: number, sy: number, cx = 0, cy = 0): M {
  return [sx, 0, 0, sy, cx - sx * cx, cy - sy * cy];
}

/** Rotation by `rad` (clockwise on screen) about (cx, cy). */
export function rotation(rad: number, cx = 0, cy = 0): M {
  const c = Math.cos(rad), s = Math.sin(rad);
  return [c, s, -s, c, cx - c * cx + s * cy, cy - s * cx - c * cy];
}

/** Position, scales and the two skew angles (rotation is skewY when skewX = skewY). */
export interface Decomposed {
  x: number;
  y: number;
  sx: number;
  sy: number;
  /** Skew of the y axis (radians). */
  kx: number;
  /** Skew of the x axis = rotation (radians). */
  ky: number;
}

export function decompose(m: M): Decomposed {
  return { x: m[4], y: m[5], sx: Math.hypot(m[0], m[1]), sy: Math.hypot(m[2], m[3]), ky: Math.atan2(m[1], m[0]), kx: Math.atan2(-m[2], m[3]) };
}

export function compose(d: Decomposed): M {
  return [d.sx * Math.cos(d.ky), d.sx * Math.sin(d.ky), -d.sy * Math.sin(d.kx), d.sy * Math.cos(d.kx), d.x, d.y];
}

/** Rotation in degrees as the Properties panel shows it. */
export function rotationOf(m: M): number {
  return (Math.atan2(m[1], m[0]) * 180) / Math.PI;
}

function wrapPi(a: number): number {
  a = (a + Math.PI) % (2 * Math.PI);
  if (a < 0) a += 2 * Math.PI;
  return a - Math.PI;
}

/**
 * Interpolates two placements the way classic tweens do: scales, skews and position separately.
 * `rotate`: 0 = the shorter way; n > 0 clockwise plus n turns; n < 0 anticlockwise plus |n| turns.
 */
export function lerpMatrix(m0: M, m1: M, t: number, rotate = 0): M {
  const a = decompose(m0), b = decompose(m1);
  const short = wrapPi(b.ky - a.ky);
  let dk = short;
  if (rotate > 0) dk = (short >= 0 ? short : short + 2 * Math.PI) + 2 * Math.PI * rotate;
  else if (rotate < 0) dk = (short <= 0 ? short : short - 2 * Math.PI) - 2 * Math.PI * -rotate;
  const dkx = wrapPi(b.kx - a.kx) + (dk - short);
  return compose({
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
    sx: a.sx + (b.sx - a.sx) * t,
    sy: a.sy + (b.sy - a.sy) * t,
    kx: a.kx + dkx * t,
    ky: a.ky + dk * t,
  });
}

/** Classic easing: ease −100…100 (negative eases in, positive eases out). */
export function eased(t: number, ease: number): number {
  const e = Math.max(-1, Math.min(1, (ease || 0) / 100));
  if (e > 0) return t + e * t * (1 - t);
  if (e < 0) return t + e * t * (1 - t);
  return t;
}

/** Anchors and handles of a custom ease: `x1 y1 x2 y2` (one cubic from (0,0) to (1,1), as in CSS), then for every
 * extra anchor `ax ay x1 y1 x2 y2` (the anchor, then the handles of the piece after it). */
export interface EasePiece {
  s: [number, number];
  c1: [number, number];
  c2: [number, number];
  e: [number, number];
}

export function easePieces(c: readonly number[]): EasePiece[] {
  const out: EasePiece[] = [];
  let s: [number, number] = [0, 0];
  let c1: [number, number] = [c[0] ?? 0.25, c[1] ?? 0.25], c2: [number, number] = [c[2] ?? 0.75, c[3] ?? 0.75];
  for (let i = 4; i + 5 < c.length; i += 6) {
    const e: [number, number] = [c[i], c[i + 1]];
    out.push({ s, c1, c2, e });
    s = e;
    c1 = [c[i + 2], c[i + 3]];
    c2 = [c[i + 4], c[i + 5]];
  }
  out.push({ s, c1, c2, e: [1, 1] });
  return out;
}

export function piecesToCurve(ps: EasePiece[]): number[] {
  const out = [ps[0].c1[0], ps[0].c1[1], ps[0].c2[0], ps[0].c2[1]];
  for (let i = 1; i < ps.length; i++) out.push(ps[i].s[0], ps[i].s[1], ps[i].c1[0], ps[i].c1[1], ps[i].c2[0], ps[i].c2[1]);
  return out;
}

/** A custom ease (see EasePiece): y for x = t. */
export function bezierEase(c: readonly number[], t: number): number {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  const ps = easePieces(c);
  let p = ps[ps.length - 1];
  for (const q of ps) if (t <= q.e[0]) {
    p = q;
    break;
  }
  const [x0, y0] = p.s, [x1, y1] = p.c1, [x2, y2] = p.c2, [x3, y3] = p.e;
  const cub = (a: number, b: number, c2: number, d: number, u: number) => (1 - u) ** 3 * a + 3 * (1 - u) ** 2 * u * b + 3 * (1 - u) * u * u * c2 + u ** 3 * d;
  if (x3 - x0 < 1e-9) return y3;
  // x(u) increases when the handles stay within the piece: bisect for u with x(u) = t.
  let lo = 0, hi = 1, u = (t - x0) / (x3 - x0);
  for (let i = 0; i < 40; i++) {
    u = (lo + hi) / 2;
    if (cub(x0, x1, x2, x3, u) < t) lo = u;
    else hi = u;
  }
  return cub(y0, y1, y2, y3, u);
}

const bounceOut = (t: number) => {
  if (t < 1 / 2.75) return 7.5625 * t * t;
  if (t < 2 / 2.75) return 7.5625 * (t -= 1.5 / 2.75) * t + 0.75;
  if (t < 2.5 / 2.75) return 7.5625 * (t -= 2.25 / 2.75) * t + 0.9375;
  return 7.5625 * (t -= 2.625 / 2.75) * t + 0.984375;
};
const S = 1.70158;

/** Named eases (0…1 → 0…1; back and elastic go past the ends). */
export const EASE_PRESETS: Record<string, (t: number) => number> = {
  'quad-in': (t) => t * t,
  'quad-out': (t) => t * (2 - t),
  'quad-in-out': (t) => (t < 0.5 ? 2 * t * t : -1 + (4 - 2 * t) * t),
  'cubic-in': (t) => t * t * t,
  'cubic-out': (t) => (t - 1) ** 3 + 1,
  'cubic-in-out': (t) => (t < 0.5 ? 4 * t * t * t : (t - 1) * (2 * t - 2) * (2 * t - 2) + 1),
  'sine-in': (t) => 1 - Math.cos((t * Math.PI) / 2),
  'sine-out': (t) => Math.sin((t * Math.PI) / 2),
  'sine-in-out': (t) => -(Math.cos(Math.PI * t) - 1) / 2,
  'back-in': (t) => t * t * ((S + 1) * t - S),
  'back-out': (t) => (t - 1) * (t - 1) * ((S + 1) * (t - 1) + S) + 1,
  'back-in-out': (t) => {
    const s = S * 1.525;
    return t < 0.5 ? (2 * t) ** 2 * ((s + 1) * 2 * t - s) / 2 : ((2 * t - 2) ** 2 * ((s + 1) * (t * 2 - 2) + s) + 2) / 2;
  },
  'bounce-out': bounceOut,
  'bounce-in': (t) => 1 - bounceOut(1 - t),
  'elastic-out': (t) => (t === 0 || t === 1 ? t : Math.pow(2, -10 * t) * Math.sin(((t * 10 - 0.75) * 2 * Math.PI) / 3) + 1),
  'elastic-in': (t) => (t === 0 || t === 1 ? t : -Math.pow(2, 10 * t - 10) * Math.sin(((t * 10 - 10.75) * 2 * Math.PI) / 3)),
  'expo-in': (t) => (t === 0 ? 0 : Math.pow(2, 10 * t - 10)),
  'expo-out': (t) => (t === 1 ? 1 : 1 - Math.pow(2, -10 * t)),
  'quart-in': (t) => t ** 4,
  'quart-out': (t) => 1 - (1 - t) ** 4,
  'quart-in-out': (t) => (t < 0.5 ? 8 * t ** 4 : 1 - (-2 * t + 2) ** 4 / 2),
  'quint-in': (t) => t ** 5,
  'quint-out': (t) => 1 - (1 - t) ** 5,
  'quint-in-out': (t) => (t < 0.5 ? 16 * t ** 5 : 1 - (-2 * t + 2) ** 5 / 2),
  'circ-in': (t) => 1 - Math.sqrt(1 - t * t),
  'circ-out': (t) => Math.sqrt(1 - (t - 1) ** 2),
  'circ-in-out': (t) => (t < 0.5 ? (1 - Math.sqrt(1 - (2 * t) ** 2)) / 2 : (Math.sqrt(1 - (-2 * t + 2) ** 2) + 1) / 2),
  'expo-in-out': (t) => (t === 0 || t === 1 ? t : t < 0.5 ? Math.pow(2, 20 * t - 10) / 2 : (2 - Math.pow(2, -20 * t + 10)) / 2),
  'bounce-in-out': (t) => (t < 0.5 ? (1 - bounceOut(1 - 2 * t)) / 2 : (1 + bounceOut(2 * t - 1)) / 2),
  'elastic-in-out': (t) => {
    const c5 = (2 * Math.PI) / 4.5;
    if (t === 0 || t === 1) return t;
    return t < 0.5 ? -(Math.pow(2, 20 * t - 10) * Math.sin((20 * t - 11.125) * c5)) / 2 : (Math.pow(2, -20 * t + 10) * Math.sin((20 * t - 11.125) * c5)) / 2 + 1;
  },
  step: (t) => (t < 1 ? 0 : 1),
};

/** How far a tween is at t (0…1): its named ease, its curve, or its −100…100 ease. */
export function tweenProgress(tw: { ease: number; curve?: readonly number[]; preset?: string }, t: number): number {
  if (tw.preset && EASE_PRESETS[tw.preset]) return EASE_PRESETS[tw.preset](Math.max(0, Math.min(1, t)));
  if (tw.curve) return bezierEase(tw.curve, t);
  return eased(t, tw.ease);
}

export function sameMatrix(a: M | undefined, b: M | undefined, eps = 1e-6): boolean {
  const x = a ?? IDENTITY, y = b ?? IDENTITY;
  for (let i = 0; i < 6; i++) if (Math.abs(x[i] - y[i]) > eps) return false;
  return true;
}

// ---------------------------------------------------------------- path data

/** Absolute path segments: moves, lines, cubic curves and closes. */
export type Seg =
  | { c: 'M'; x: number; y: number }
  | { c: 'L'; x: number; y: number }
  | { c: 'C'; x1: number; y1: number; x2: number; y2: number; x: number; y: number }
  | { c: 'Z' };

class Scanner {
  i = 0;
  constructor(private s: string) {}
  skip() {
    const s = this.s;
    while (this.i < s.length && (s[this.i] === ' ' || s[this.i] === ',' || s[this.i] === '\n' || s[this.i] === '\t' || s[this.i] === '\r')) this.i++;
  }
  done(): boolean {
    this.skip();
    return this.i >= this.s.length;
  }
  command(): string | null {
    this.skip();
    const ch = this.s[this.i];
    if (ch && /[MmLlHhVvCcSsQqTtAaZz]/.test(ch)) {
      this.i++;
      return ch;
    }
    return null;
  }
  isNumber(): boolean {
    this.skip();
    const ch = this.s[this.i];
    return !!ch && /[-+.\d]/.test(ch);
  }
  number(): number {
    this.skip();
    const m = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/.exec(this.s.slice(this.i, this.i + 40));
    if (!m) throw new Error(`bad path data near "${this.s.slice(this.i, this.i + 12)}"`);
    this.i += m[0].length;
    return parseFloat(m[0]);
  }
  /** Arc flags may be written without separators ("a1 1 0 01 1 1"). */
  flag(): number {
    this.skip();
    const ch = this.s[this.i];
    if (ch !== '0' && ch !== '1') throw new Error('bad arc flag');
    this.i++;
    return ch === '1' ? 1 : 0;
  }
}

/** Parses SVG path data into absolute segments (H/V → L, Q/T/S/A → C). */
export function parsePath(d: string): Seg[] {
  const out: Seg[] = [];
  if (!d) return out;
  const sc = new Scanner(d);
  let x = 0, y = 0, sx = 0, sy = 0;
  // Last control points for S and T.
  let cx = 0, cy = 0, qx = 0, qy = 0;
  let prev = '';
  let cmd: string | null = null;
  while (!sc.done()) {
    const c = sc.command();
    if (c) cmd = c;
    else if (!cmd || !sc.isNumber()) throw new Error(`bad path data near "${d.slice(sc.i, sc.i + 12)}"`);
    const rel = cmd === cmd.toLowerCase();
    const C = cmd.toUpperCase();
    const ox = rel ? x : 0, oy = rel ? y : 0;
    switch (C) {
      case 'M': {
        x = ox + sc.number();
        y = oy + sc.number();
        sx = x;
        sy = y;
        out.push({ c: 'M', x, y });
        // Further pairs are implicit lines.
        cmd = rel ? 'l' : 'L';
        break;
      }
      case 'L':
        x = ox + sc.number();
        y = oy + sc.number();
        out.push({ c: 'L', x, y });
        break;
      case 'H':
        x = ox + sc.number();
        out.push({ c: 'L', x, y });
        break;
      case 'V':
        y = (rel ? y : 0) + sc.number();
        out.push({ c: 'L', x, y });
        break;
      case 'C': {
        const x1 = ox + sc.number(), y1 = oy + sc.number(), x2 = ox + sc.number(), y2 = oy + sc.number();
        x = ox + sc.number();
        y = oy + sc.number();
        out.push({ c: 'C', x1, y1, x2, y2, x, y });
        cx = x2;
        cy = y2;
        break;
      }
      case 'S': {
        const p = prev.toUpperCase();
        const x1 = p === 'C' || p === 'S' ? 2 * x - cx : x, y1 = p === 'C' || p === 'S' ? 2 * y - cy : y;
        const x2 = ox + sc.number(), y2 = oy + sc.number();
        x = ox + sc.number();
        y = oy + sc.number();
        out.push({ c: 'C', x1, y1, x2, y2, x, y });
        cx = x2;
        cy = y2;
        break;
      }
      case 'Q': {
        const x1 = ox + sc.number(), y1 = oy + sc.number();
        const ex = ox + sc.number(), ey = oy + sc.number();
        out.push(quadToCubic(x, y, x1, y1, ex, ey));
        qx = x1;
        qy = y1;
        x = ex;
        y = ey;
        break;
      }
      case 'T': {
        const p = prev.toUpperCase();
        const x1 = p === 'Q' || p === 'T' ? 2 * x - qx : x, y1 = p === 'Q' || p === 'T' ? 2 * y - qy : y;
        const ex = ox + sc.number(), ey = oy + sc.number();
        out.push(quadToCubic(x, y, x1, y1, ex, ey));
        qx = x1;
        qy = y1;
        x = ex;
        y = ey;
        break;
      }
      case 'A': {
        const rx = sc.number(), ry = sc.number(), rot = sc.number(), large = sc.flag(), sweep = sc.flag();
        const ex = ox + sc.number(), ey = oy + sc.number();
        for (const s of arcToCubics(x, y, rx, ry, rot, large, sweep, ex, ey)) out.push(s);
        x = ex;
        y = ey;
        break;
      }
      case 'Z':
        out.push({ c: 'Z' });
        x = sx;
        y = sy;
        break;
    }
    prev = cmd;
    if (C === 'Z') cmd = null;
  }
  return out;
}

export function quadToCubic(x0: number, y0: number, qx: number, qy: number, x: number, y: number): Seg {
  return { c: 'C', x1: x0 + (2 / 3) * (qx - x0), y1: y0 + (2 / 3) * (qy - y0), x2: x + (2 / 3) * (qx - x), y2: y + (2 / 3) * (qy - y), x, y };
}

/** SVG elliptical arc → cubic Béziers (at most 90° each). */
function arcToCubics(x1: number, y1: number, rx: number, ry: number, angle: number, large: number, sweep: number, x2: number, y2: number): Seg[] {
  if (rx === 0 || ry === 0 || (x1 === x2 && y1 === y2)) return x1 === x2 && y1 === y2 ? [] : [{ c: 'L', x: x2, y: y2 }];
  rx = Math.abs(rx);
  ry = Math.abs(ry);
  const phi = (angle * Math.PI) / 180;
  const cos = Math.cos(phi), sin = Math.sin(phi);
  const dx = (x1 - x2) / 2, dy = (y1 - y2) / 2;
  const x1p = cos * dx + sin * dy, y1p = -sin * dx + cos * dy;
  const lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
  if (lambda > 1) {
    rx *= Math.sqrt(lambda);
    ry *= Math.sqrt(lambda);
  }
  const num = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p;
  const den = rx * rx * y1p * y1p + ry * ry * x1p * x1p;
  let co = Math.sqrt(Math.max(0, num / den));
  if (large === sweep) co = -co;
  const cxp = (co * rx * y1p) / ry, cyp = (-co * ry * x1p) / rx;
  const cx = cos * cxp - sin * cyp + (x1 + x2) / 2, cy = sin * cxp + cos * cyp + (y1 + y2) / 2;
  const ang = (ux: number, uy: number, vx: number, vy: number) => {
    const a = Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
    return a;
  };
  const t1 = ang(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry);
  let dt = ang((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry);
  if (!sweep && dt > 0) dt -= 2 * Math.PI;
  else if (sweep && dt < 0) dt += 2 * Math.PI;
  const n = Math.max(1, Math.ceil(Math.abs(dt) / (Math.PI / 2) - 1e-9));
  const step = dt / n;
  const k = (4 / 3) * Math.tan(step / 4);
  const out: Seg[] = [];
  let a = t1;
  for (let i = 0; i < n; i++) {
    const b = a + step;
    const ca = Math.cos(a), sa = Math.sin(a), cb = Math.cos(b), sb = Math.sin(b);
    const p1x = ca - k * sa, p1y = sa + k * ca, p2x = cb + k * sb, p2y = sb - k * cb;
    const map = (px: number, py: number): [number, number] => [cx + rx * px * cos - ry * py * sin, cy + rx * px * sin + ry * py * cos];
    const [ax1, ay1] = map(p1x, p1y), [ax2, ay2] = map(p2x, p2y), [ex, ey] = map(cb, sb);
    out.push({ c: 'C', x1: ax1, y1: ay1, x2: ax2, y2: ay2, x: i === n - 1 ? x2 : ex, y: i === n - 1 ? y2 : ey });
    a = b;
  }
  return out;
}

function num(v: number, digits: number): string {
  const r = Math.round(v * 10 ** digits) / 10 ** digits;
  return Object.is(r, -0) ? '0' : String(r);
}

/** Writes segments as compact SVG path data. */
export function toPathData(segs: Seg[], digits = 2): string {
  const parts: string[] = [];
  for (const s of segs) {
    if (s.c === 'Z') parts.push('Z');
    else if (s.c === 'C') parts.push(`C${num(s.x1, digits)} ${num(s.y1, digits)} ${num(s.x2, digits)} ${num(s.y2, digits)} ${num(s.x, digits)} ${num(s.y, digits)}`);
    else parts.push(`${s.c}${num(s.x, digits)} ${num(s.y, digits)}`);
  }
  return parts.join('');
}

export function transformSegs(segs: Seg[], m: M): Seg[] {
  return segs.map((s) => {
    if (s.c === 'Z') return s;
    if (s.c === 'C') {
      const [x1, y1] = apply(m, s.x1, s.y1), [x2, y2] = apply(m, s.x2, s.y2), [x, y] = apply(m, s.x, s.y);
      return { c: 'C', x1, y1, x2, y2, x, y };
    }
    const [x, y] = apply(m, s.x, s.y);
    return { c: s.c, x, y };
  });
}

export function transformPathData(d: string, m: M): string {
  return toPathData(transformSegs(parsePath(d), m));
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const EMPTY_BOX: Box = { x: 0, y: 0, w: 0, h: 0 };

export class BoxBuilder {
  x0 = Infinity;
  y0 = Infinity;
  x1 = -Infinity;
  y1 = -Infinity;
  add(x: number, y: number) {
    if (x < this.x0) this.x0 = x;
    if (y < this.y0) this.y0 = y;
    if (x > this.x1) this.x1 = x;
    if (y > this.y1) this.y1 = y;
  }
  addBox(b: Box | null, m?: M) {
    if (!b || !(b.w >= 0)) return;
    if (!m) {
      this.add(b.x, b.y);
      this.add(b.x + b.w, b.y + b.h);
      return;
    }
    for (const [x, y] of [[b.x, b.y], [b.x + b.w, b.y], [b.x, b.y + b.h], [b.x + b.w, b.y + b.h]]) {
      const p = apply(m, x, y);
      this.add(p[0], p[1]);
    }
  }
  get empty(): boolean {
    return !(this.x1 >= this.x0);
  }
  box(): Box | null {
    return this.empty ? null : { x: this.x0, y: this.y0, w: this.x1 - this.x0, h: this.y1 - this.y0 };
  }
}

function cubicExtrema(p0: number, p1: number, p2: number, p3: number, out: number[]) {
  const A = p1 - p0, B = p2 - p1, C = p3 - p2;
  const qa = A - 2 * B + C, qb = 2 * (B - A), qc = A;
  if (Math.abs(qa) < 1e-12) {
    if (Math.abs(qb) > 1e-12) out.push(-qc / qb);
    return;
  }
  const disc = qb * qb - 4 * qa * qc;
  if (disc < 0) return;
  const r = Math.sqrt(disc);
  out.push((-qb + r) / (2 * qa), (-qb - r) / (2 * qa));
}

function cubicAt(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const u = 1 - t;
  return u * u * u * p0 + 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t * p3;
}

/** Tight bounds of segments (optionally after transforming them). */
export function segBounds(segs: Seg[], m?: M, into = new BoxBuilder()): BoxBuilder {
  const list = m ? transformSegs(segs, m) : segs;
  let x = 0, y = 0;
  for (const s of list) {
    if (s.c === 'Z') continue;
    if (s.c === 'C') {
      const ts: number[] = [];
      cubicExtrema(x, s.x1, s.x2, s.x, ts);
      cubicExtrema(y, s.y1, s.y2, s.y, ts);
      for (const t of ts) if (t > 0 && t < 1) into.add(cubicAt(x, s.x1, s.x2, s.x, t), cubicAt(y, s.y1, s.y2, s.y, t));
    }
    into.add(s.x, s.y);
    x = s.x;
    y = s.y;
  }
  return into;
}

// ---------------------------------------------------------------- flattening

export interface Polyline {
  /** x, y pairs. */
  pts: number[];
  closed: boolean;
}

/** Segments → polylines (curves split until within `tol` pixels). */
export function flatten(segs: Seg[], tol = 0.35): Polyline[] {
  const out: Polyline[] = [];
  let cur: Polyline | null = null;
  let x = 0, y = 0, sx = 0, sy = 0;
  const start = () => {
    if (!cur) {
      cur = { pts: [x, y], closed: false };
      out.push(cur);
    }
    return cur;
  };
  for (const s of segs) {
    if (s.c === 'M') {
      cur = { pts: [s.x, s.y], closed: false };
      out.push(cur);
      x = sx = s.x;
      y = sy = s.y;
    } else if (s.c === 'L') {
      start().pts.push(s.x, s.y);
      x = s.x;
      y = s.y;
    } else if (s.c === 'C') {
      const p = start();
      const dd = Math.max(Math.hypot(x - 2 * s.x1 + s.x2, y - 2 * s.y1 + s.y2), Math.hypot(s.x1 - 2 * s.x2 + s.x, s.y1 - 2 * s.y2 + s.y));
      const n = Math.max(1, Math.min(200, Math.ceil(Math.sqrt((dd * 0.75) / tol))));
      for (let i = 1; i <= n; i++) {
        const t = i / n;
        p.pts.push(cubicAt(x, s.x1, s.x2, s.x, t), cubicAt(y, s.y1, s.y2, s.y, t));
      }
      x = s.x;
      y = s.y;
    } else if (s.c === 'Z') {
      if (cur) {
        (cur as Polyline).closed = true;
        cur = null;
      }
      x = sx;
      y = sy;
    }
  }
  return out.filter((p) => p.pts.length >= 4 || p.closed);
}

export function polyLength(p: Polyline): number {
  let len = 0;
  const a = p.pts;
  for (let i = 2; i < a.length; i += 2) len += Math.hypot(a[i] - a[i - 2], a[i + 1] - a[i - 1]);
  if (p.closed && a.length >= 4) len += Math.hypot(a[0] - a[a.length - 2], a[1] - a[a.length - 1]);
  return len;
}

function polyPoints(p: Polyline): number[] {
  return p.closed && p.pts.length >= 4 ? [...p.pts, p.pts[0], p.pts[1]] : p.pts;
}

/** Point and direction (radians) at distance `s` along a polyline. */
export function pointAtLength(p: Polyline, s: number): { x: number; y: number; angle: number } {
  const a = polyPoints(p);
  if (a.length < 4) return { x: a[0] ?? 0, y: a[1] ?? 0, angle: 0 };
  let acc = 0;
  for (let i = 2; i < a.length; i += 2) {
    const l = Math.hypot(a[i] - a[i - 2], a[i + 1] - a[i - 1]);
    if (acc + l >= s || i === a.length - 2) {
      const t = l > 0 ? Math.max(0, Math.min(1, (s - acc) / l)) : 0;
      return { x: a[i - 2] + (a[i] - a[i - 2]) * t, y: a[i - 1] + (a[i + 1] - a[i - 1]) * t, angle: Math.atan2(a[i + 1] - a[i - 1], a[i] - a[i - 2]) };
    }
    acc += l;
  }
  return { x: a[a.length - 2], y: a[a.length - 1], angle: 0 };
}

/** Distance along a polyline of its point nearest to (x, y), and how far away that point is. */
export function nearestOnPolyline(p: Polyline, x: number, y: number): { s: number; dist: number } {
  const a = polyPoints(p);
  let best = { s: 0, dist: Infinity };
  let acc = 0;
  if (a.length === 2) return { s: 0, dist: Math.hypot(a[0] - x, a[1] - y) };
  for (let i = 2; i < a.length; i += 2) {
    const x0 = a[i - 2], y0 = a[i - 1], dx = a[i] - x0, dy = a[i + 1] - y0;
    const l2 = dx * dx + dy * dy;
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((x - x0) * dx + (y - y0) * dy) / l2)) : 0;
    const d = Math.hypot(x0 + dx * t - x, y0 + dy * t - y);
    const l = Math.sqrt(l2);
    if (d < best.dist) best = { s: acc + l * t, dist: d };
    acc += l;
  }
  return best;
}

/** Shortest distance from (x, y) to a polyline. */
export function distanceToPolyline(p: Polyline, x: number, y: number): number {
  return nearestOnPolyline(p, x, y).dist;
}

export function pointInPolygon(pts: number[], x: number, y: number): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 2; i < pts.length; j = i, i += 2) {
    const xi = pts[i], yi = pts[i + 1], xj = pts[j], yj = pts[j + 1];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

// ---------------------------------------------------------------- shapes

export function rectPath(x: number, y: number, w: number, h: number, r = 0): string {
  if (w < 0) {
    x += w;
    w = -w;
  }
  if (h < 0) {
    y += h;
    h = -h;
  }
  r = Math.max(0, Math.min(r, w / 2, h / 2));
  if (!r) return toPathData([{ c: 'M', x, y }, { c: 'L', x: x + w, y }, { c: 'L', x: x + w, y: y + h }, { c: 'L', x, y: y + h }, { c: 'Z' }]);
  const k = r * 0.5523;
  return toPathData([
    { c: 'M', x: x + r, y },
    { c: 'L', x: x + w - r, y },
    { c: 'C', x1: x + w - r + k, y1: y, x2: x + w, y2: y + r - k, x: x + w, y: y + r },
    { c: 'L', x: x + w, y: y + h - r },
    { c: 'C', x1: x + w, y1: y + h - r + k, x2: x + w - r + k, y2: y + h, x: x + w - r, y: y + h },
    { c: 'L', x: x + r, y: y + h },
    { c: 'C', x1: x + r - k, y1: y + h, x2: x, y2: y + h - r + k, x, y: y + h - r },
    { c: 'L', x, y: y + r },
    { c: 'C', x1: x, y1: y + r - k, x2: x + r - k, y2: y, x: x + r, y },
    { c: 'Z' },
  ]);
}

export function ellipsePath(cx: number, cy: number, rx: number, ry: number): string {
  rx = Math.abs(rx);
  ry = Math.abs(ry);
  const kx = rx * 0.5523, ky = ry * 0.5523;
  return toPathData([
    { c: 'M', x: cx + rx, y: cy },
    { c: 'C', x1: cx + rx, y1: cy + ky, x2: cx + kx, y2: cy + ry, x: cx, y: cy + ry },
    { c: 'C', x1: cx - kx, y1: cy + ry, x2: cx - rx, y2: cy + ky, x: cx - rx, y: cy },
    { c: 'C', x1: cx - rx, y1: cy - ky, x2: cx - kx, y2: cy - ry, x: cx, y: cy - ry },
    { c: 'C', x1: cx + kx, y1: cy - ry, x2: cx + rx, y2: cy - ky, x: cx + rx, y: cy },
    { c: 'Z' },
  ]);
}

/** Polygon (inner = 0) or star (inner = ratio of the inner radius). */
export function polyStarPath(cx: number, cy: number, r: number, sides: number, inner = 0, rotationRad = -Math.PI / 2): string {
  const n = Math.max(3, Math.min(64, Math.round(sides)));
  const segs: Seg[] = [];
  const pts = inner > 0 ? n * 2 : n;
  for (let i = 0; i < pts; i++) {
    const a = rotationRad + (i * 2 * Math.PI) / pts;
    const rr = inner > 0 && i % 2 === 1 ? r * inner : r;
    segs.push({ c: i === 0 ? 'M' : 'L', x: cx + rr * Math.cos(a), y: cy + rr * Math.sin(a) } as Seg);
  }
  segs.push({ c: 'Z' });
  return toPathData(segs);
}

// ---------------------------------------------------------------- curve fitting

type P = [number, number];

/**
 * Fits cubic Béziers through freehand points (Schneider's algorithm) so pencil and brush strokes
 * stay smooth and small. `error` is the largest allowed distance in pixels.
 */
export function fitCurve(points: P[], error = 2, closed = false): Seg[] {
  const pts: P[] = [];
  for (const p of points) if (!pts.length || Math.hypot(p[0] - pts[pts.length - 1][0], p[1] - pts[pts.length - 1][1]) > 0.01) pts.push(p);
  if (pts.length < 2) return pts.length ? [{ c: 'M', x: pts[0][0], y: pts[0][1] }] : [];
  const out: Seg[] = [{ c: 'M', x: pts[0][0], y: pts[0][1] }];
  if (pts.length === 2) {
    out.push({ c: 'L', x: pts[1][0], y: pts[1][1] });
    return out;
  }
  const t1 = norm(sub(pts[1], pts[0]));
  const t2 = norm(sub(pts[pts.length - 2], pts[pts.length - 1]));
  fitCubic(pts, 0, pts.length - 1, t1, t2, error, out, 0);
  if (closed) out.push({ c: 'Z' });
  return out;
}

const sub = (a: P, b: P): P => [a[0] - b[0], a[1] - b[1]];
const add = (a: P, b: P): P => [a[0] + b[0], a[1] + b[1]];
const scl = (a: P, s: number): P => [a[0] * s, a[1] * s];
const dot = (a: P, b: P) => a[0] * b[0] + a[1] * b[1];
function norm(a: P): P {
  const l = Math.hypot(a[0], a[1]);
  return l > 1e-12 ? [a[0] / l, a[1] / l] : [0, 0];
}

function fitCubic(pts: P[], first: number, last: number, t1: P, t2: P, error: number, out: Seg[], depth: number) {
  if (last - first === 1 || depth > 24) {
    const d = Math.hypot(pts[last][0] - pts[first][0], pts[last][1] - pts[first][1]) / 3;
    const c1 = add(pts[first], scl(t1, d)), c2 = add(pts[last], scl(t2, d));
    out.push({ c: 'C', x1: c1[0], y1: c1[1], x2: c2[0], y2: c2[1], x: pts[last][0], y: pts[last][1] });
    return;
  }
  let u = chordParams(pts, first, last);
  let bez = generateBezier(pts, first, last, u, t1, t2);
  let [maxErr, split] = maxError(pts, first, last, bez, u);
  if (maxErr < error) {
    out.push({ c: 'C', x1: bez[1][0], y1: bez[1][1], x2: bez[2][0], y2: bez[2][1], x: bez[3][0], y: bez[3][1] });
    return;
  }
  if (maxErr < error * 4) {
    for (let i = 0; i < 4; i++) {
      u = reparameterize(bez, pts, first, last, u);
      bez = generateBezier(pts, first, last, u, t1, t2);
      [maxErr, split] = maxError(pts, first, last, bez, u);
      if (maxErr < error) {
        out.push({ c: 'C', x1: bez[1][0], y1: bez[1][1], x2: bez[2][0], y2: bez[2][1], x: bez[3][0], y: bez[3][1] });
        return;
      }
    }
  }
  split = Math.max(first + 1, Math.min(last - 1, split));
  let center = norm(sub(pts[split - 1], pts[split + 1]));
  if (center[0] === 0 && center[1] === 0) center = norm([-(pts[split][1] - pts[split - 1][1]), pts[split][0] - pts[split - 1][0]]);
  fitCubic(pts, first, split, t1, center, error, out, depth + 1);
  fitCubic(pts, split, last, scl(center, -1), t2, error, out, depth + 1);
}

function chordParams(pts: P[], first: number, last: number): number[] {
  const u = [0];
  for (let i = first + 1; i <= last; i++) u.push(u[u.length - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  const total = u[u.length - 1] || 1;
  return u.map((v) => v / total);
}

function bezierPoint(b: P[], t: number): P {
  const u = 1 - t;
  return [
    u * u * u * b[0][0] + 3 * u * u * t * b[1][0] + 3 * u * t * t * b[2][0] + t * t * t * b[3][0],
    u * u * u * b[0][1] + 3 * u * u * t * b[1][1] + 3 * u * t * t * b[2][1] + t * t * t * b[3][1],
  ];
}

function generateBezier(pts: P[], first: number, last: number, u: number[], t1: P, t2: P): P[] {
  const p0 = pts[first], p3 = pts[last];
  let c00 = 0, c01 = 0, c11 = 0, x0 = 0, x1 = 0;
  for (let i = 0; i < u.length; i++) {
    const t = u[i], s = 1 - t;
    const b1 = 3 * t * s * s, b2 = 3 * t * t * s;
    const a1 = scl(t1, b1), a2 = scl(t2, b2);
    c00 += dot(a1, a1);
    c01 += dot(a1, a2);
    c11 += dot(a2, a2);
    const tmp = sub(pts[first + i], add(scl(p0, s * s * s + 3 * t * s * s), scl(p3, t * t * t + 3 * t * t * s)));
    x0 += dot(a1, tmp);
    x1 += dot(a2, tmp);
  }
  const det = c00 * c11 - c01 * c01;
  let alpha1 = Math.abs(det) > 1e-12 ? (x0 * c11 - c01 * x1) / det : 0;
  let alpha2 = Math.abs(det) > 1e-12 ? (c00 * x1 - c01 * x0) / det : 0;
  const segLen = Math.hypot(p3[0] - p0[0], p3[1] - p0[1]);
  const eps = 1e-6 * segLen;
  if (alpha1 < eps || alpha2 < eps) alpha1 = alpha2 = segLen / 3;
  return [p0, add(p0, scl(t1, alpha1)), add(p3, scl(t2, alpha2)), p3];
}

function maxError(pts: P[], first: number, last: number, b: P[], u: number[]): [number, number] {
  let max = 0, split = Math.floor((last - first + 1) / 2) + first;
  for (let i = first + 1; i < last; i++) {
    const p = bezierPoint(b, u[i - first]);
    const d = Math.hypot(p[0] - pts[i][0], p[1] - pts[i][1]);
    if (d > max) {
      max = d;
      split = i;
    }
  }
  return [max, split];
}

function reparameterize(b: P[], pts: P[], first: number, last: number, u: number[]): number[] {
  return u.map((t, i) => {
    const p = pts[first + i];
    // Newton step on (B(t) − p)·B'(t) = 0.
    const d1 = [scl(sub(b[1], b[0]), 3), scl(sub(b[2], b[1]), 3), scl(sub(b[3], b[2]), 3)];
    const d2 = [scl(sub(d1[1], d1[0]), 2), scl(sub(d1[2], d1[1]), 2)];
    const q = bezierPoint(b, t);
    const s = 1 - t;
    const q1: P = add(add(scl(d1[0], s * s), scl(d1[1], 2 * s * t)), scl(d1[2], t * t));
    const q2: P = add(scl(d2[0], s), scl(d2[1], t));
    const numr = dot(sub(q, p), q1);
    const den = dot(q1, q1) + dot(sub(q, p), q2);
    if (Math.abs(den) < 1e-12) return t;
    return Math.max(0, Math.min(1, t - numr / den));
  });
}

/** Straightens freehand points into lines where they are nearly straight (pencil "Straighten"). */
export function simplifyPolyline(points: P[], tol = 2): P[] {
  if (points.length <= 2) return points;
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const stack: [number, number][] = [[0, points.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    let max = 0, idx = -1;
    const [ax, ay] = points[a], [bx, by] = points[b];
    const dx = bx - ax, dy = by - ay, l = Math.hypot(dx, dy) || 1;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs((points[i][0] - ax) * dy - (points[i][1] - ay) * dx) / l;
      if (d > max) {
        max = d;
        idx = i;
      }
    }
    if (max > tol && idx > 0) {
      keep[idx] = 1;
      stack.push([a, idx], [idx, b]);
    }
  }
  return points.filter((_, i) => keep[i]);
}

// ---------------------------------------------------------------- morphing (shape tweens)

/** A subpath as a start point and cubic segments (x1, y1, x2, y2, x, y each). */
interface Ring {
  x: number;
  y: number;
  c: number[];
  closed: boolean;
}

function toRings(segs: Seg[]): Ring[] {
  const out: Ring[] = [];
  let cur: Ring | null = null;
  let x = 0, y = 0;
  for (const s of segs) {
    if (s.c === 'M') {
      cur = { x: s.x, y: s.y, c: [], closed: false };
      out.push(cur);
      x = s.x;
      y = s.y;
    } else if (s.c === 'L' || s.c === 'C') {
      if (!cur) {
        cur = { x, y, c: [], closed: false };
        out.push(cur);
      }
      if (s.c === 'L') cur.c.push(x + (s.x - x) / 3, y + (s.y - y) / 3, x + (2 * (s.x - x)) / 3, y + (2 * (s.y - y)) / 3, s.x, s.y);
      else cur.c.push(s.x1, s.y1, s.x2, s.y2, s.x, s.y);
      x = s.x;
      y = s.y;
    } else if (s.c === 'Z' && cur) {
      // Close with a straight segment back to the start when the path does not end there.
      if (Math.hypot(x - cur.x, y - cur.y) > 1e-6) cur.c.push(x + (cur.x - x) / 3, y + (cur.y - y) / 3, x + (2 * (cur.x - x)) / 3, y + (2 * (cur.y - y)) / 3, cur.x, cur.y);
      cur.closed = true;
      x = cur.x;
      y = cur.y;
      cur = null;
    }
  }
  return out.filter((r) => r.c.length > 0);
}

function ringAnchor(r: Ring, i: number): [number, number] {
  return i === 0 ? [r.x, r.y] : [r.c[i * 6 - 2], r.c[i * 6 - 1]];
}

function ringCentroid(r: Ring): [number, number] {
  let sx = r.x, sy = r.y;
  const n = r.c.length / 6;
  for (let i = 1; i <= n; i++) {
    sx += r.c[i * 6 - 2];
    sy += r.c[i * 6 - 1];
  }
  return [sx / (n + 1), sy / (n + 1)];
}

/** Splits the longest segment in two until the ring has `n` segments. */
function growTo(r: Ring, n: number): Ring {
  const c = [...r.c];
  while (c.length / 6 < n) {
    let best = 0, bestLen = -1;
    for (let i = 0; i < c.length / 6; i++) {
      const [x0, y0] = i === 0 ? [r.x, r.y] : [c[i * 6 - 2], c[i * 6 - 1]];
      const l = Math.hypot(c[i * 6 + 4] - x0, c[i * 6 + 5] - y0) + Math.hypot(c[i * 6] - x0, c[i * 6 + 1] - y0) * 0.01;
      if (l > bestLen) {
        bestLen = l;
        best = i;
      }
    }
    const [x0, y0] = best === 0 ? [r.x, r.y] : [c[best * 6 - 2], c[best * 6 - 1]];
    const [x1, y1, x2, y2, x3, y3] = c.slice(best * 6, best * 6 + 6);
    const mx01 = (x0 + x1) / 2, my01 = (y0 + y1) / 2, mx12 = (x1 + x2) / 2, my12 = (y1 + y2) / 2, mx23 = (x2 + x3) / 2, my23 = (y2 + y3) / 2;
    const ax = (mx01 + mx12) / 2, ay = (my01 + my12) / 2, bx = (mx12 + mx23) / 2, by = (my12 + my23) / 2;
    const mx = (ax + bx) / 2, my = (ay + by) / 2;
    c.splice(best * 6, 6, mx01, my01, ax, ay, mx, my, bx, by, mx23, my23, x3, y3);
  }
  return { ...r, c };
}

function reverseRing(r: Ring): Ring {
  const n = r.c.length / 6;
  const anchors: [number, number][] = [];
  for (let i = 0; i <= n; i++) anchors.push(ringAnchor(r, i));
  const c: number[] = [];
  for (let i = n - 1; i >= 0; i--) {
    const [ex, ey] = anchors[i];
    c.push(r.c[i * 6 + 2], r.c[i * 6 + 3], r.c[i * 6], r.c[i * 6 + 1], ex, ey);
  }
  const [sx, sy] = anchors[n];
  return { x: sx, y: sy, c, closed: r.closed };
}

/** The same closed ring starting at anchor k. */
function rotateRing(r: Ring, k: number): Ring {
  if (!k) return r;
  const [sx, sy] = ringAnchor(r, k);
  return { x: sx, y: sy, c: [...r.c.slice(k * 6), ...r.c.slice(0, k * 6)], closed: r.closed };
}

/** Rotates (and maybe reverses) b so its points line up with a's. */
function alignRing(a: Ring, b: Ring): Ring {
  if (!a.closed || !b.closed) return b;
  const n = a.c.length / 6;
  let best = b, bestCost = Infinity;
  for (const cand of [b, reverseRing(b)]) {
    for (let k = 0; k < n; k++) {
      const r = rotateRing(cand, k);
      let cost = 0;
      for (let i = 0; i < n; i++) {
        const [ax, ay] = ringAnchor(a, i), [bx, by] = ringAnchor(r, i);
        cost += (ax - bx) ** 2 + (ay - by) ** 2;
      }
      if (cost < bestCost) {
        bestCost = cost;
        best = r;
      }
    }
  }
  return best;
}

function pointRing(x: number, y: number, n: number, closed: boolean): Ring {
  return { x, y, c: new Array(n * 6).fill(0).map((_, i) => (i % 2 === 0 ? x : y)), closed };
}

export interface MorphPair {
  a: Ring[];
  b: Ring[];
}

/** Brings two paths to the same structure (rings, segments, start points) for morphing. */
export function morphPair(da: string, db: string): MorphPair {
  const ra = toRings(parsePath(da)), rb = toRings(parsePath(db));
  const n = Math.max(ra.length, rb.length);
  const a: Ring[] = [], b: Ring[] = [];
  for (let i = 0; i < n; i++) {
    let x = ra[i], y = rb[i];
    if (!x && y) {
      const [cx, cy] = ringCentroid(y);
      x = pointRing(cx, cy, y.c.length / 6, y.closed);
    } else if (x && !y) {
      const [cx, cy] = ringCentroid(x);
      y = pointRing(cx, cy, x.c.length / 6, x.closed);
    }
    const m = Math.max(x!.c.length, y!.c.length) / 6;
    x = growTo(x!, m);
    y = growTo(y!, m);
    y = alignRing(x, y);
    a.push(x);
    b.push(y);
  }
  return { a, b };
}

// ---------------------------------------------------------------- shape hints

function cubicPoint(x0: number, y0: number, c: number[], j: number, t: number): [number, number] {
  const u = 1 - t;
  const a = u * u * u, b = 3 * u * u * t, cc = 3 * u * t * t, d = t * t * t;
  return [a * x0 + b * c[j] + cc * c[j + 2] + d * c[j + 4], a * y0 + b * c[j + 1] + cc * c[j + 3] + d * c[j + 5]];
}

/** The point of some paths' outlines nearest a point (shape hints snap to it). */
export function nearestOnPaths(ds: string[], px: number, py: number): { x: number; y: number; d: number } | null {
  let best: { x: number; y: number; d: number } | null = null;
  for (const d of ds) {
    for (const r of toRings(parsePath(d))) {
      if (!r.c.length) continue;
      const n = nearestOnRing(r, px, py);
      if (best && n.d >= best.d) continue;
      const [x0, y0] = ringAnchor(r, n.seg);
      const [x, y] = cubicPoint(x0, y0, r.c, n.seg * 6, n.t);
      best = { x, y, d: n.d };
    }
  }
  return best;
}

/** Where on a ring a point is nearest: segment and t. */
function nearestOnRing(r: Ring, px: number, py: number): { seg: number; t: number; d: number } {
  let best = { seg: 0, t: 0, d: Infinity };
  const n = r.c.length / 6;
  for (let i = 0; i < n; i++) {
    const [x0, y0] = ringAnchor(r, i);
    for (let k = 0; k <= 24; k++) {
      const t = k / 24;
      const [x, y] = cubicPoint(x0, y0, r.c, i * 6, t);
      const d = (x - px) ** 2 + (y - py) ** 2;
      if (d < best.d) best = { seg: i, t, d };
    }
  }
  // Refine around the best sample.
  let lo = Math.max(0, best.t - 1 / 24), hi = Math.min(1, best.t + 1 / 24);
  const [x0, y0] = ringAnchor(r, best.seg);
  for (let k = 0; k < 20; k++) {
    const m1 = lo + (hi - lo) / 3, m2 = hi - (hi - lo) / 3;
    const p1 = cubicPoint(x0, y0, r.c, best.seg * 6, m1), p2 = cubicPoint(x0, y0, r.c, best.seg * 6, m2);
    if ((p1[0] - px) ** 2 + (p1[1] - py) ** 2 < (p2[0] - px) ** 2 + (p2[1] - py) ** 2) hi = m2;
    else lo = m1;
  }
  const t = (lo + hi) / 2;
  const [x, y] = cubicPoint(x0, y0, r.c, best.seg * 6, t);
  return { seg: best.seg, t, d: Math.hypot(x - px, y - py) };
}

/** The ring with an anchor added at (segment, t); returns it and the new anchor's index. */
function splitRing(r: Ring, seg: number, t: number): { ring: Ring; at: number } {
  if (t <= 1e-6) return { ring: r, at: seg };
  if (t >= 1 - 1e-6) return { ring: r, at: seg + 1 };
  const [x0, y0] = ringAnchor(r, seg);
  const [x1, y1, x2, y2, x3, y3] = r.c.slice(seg * 6, seg * 6 + 6);
  const l = (a: number, b: number) => a + (b - a) * t;
  const ax = l(x0, x1), ay = l(y0, y1), bx = l(x1, x2), by = l(y1, y2), cx = l(x2, x3), cy = l(y2, y3);
  const dx = l(ax, bx), dy = l(ay, by), ex = l(bx, cx), ey = l(by, cy);
  const fx = l(dx, ex), fy = l(dy, ey);
  const c = [...r.c];
  c.splice(seg * 6, 6, ax, ay, dx, dy, fx, fy, ex, ey, cx, cy, x3, y3);
  return { ring: { ...r, c }, at: seg + 1 };
}

/** Anchors added at the points nearest each hint; their anchor indices (in hint order). */
function anchorsAt(r: Ring, hints: [number, number][]): { ring: Ring; idx: number[] } | null {
  const spots = hints.map((h, i) => ({ i, ...nearestOnRing(r, h[0], h[1]) }));
  // Split from the end of the ring backwards so earlier positions keep their indices.
  const order = [...spots].sort((a, b) => b.seg - a.seg || b.t - a.t);
  let ring = r;
  const at = new Map<number, number>();
  // Two hints on one segment: after the later one splits it, the earlier one is on its first part.
  let lastSeg = -1, lastT = 1;
  for (const sp of order) {
    const t = sp.seg === lastSeg && lastT > 1e-6 ? sp.t / lastT : sp.t;
    if (sp.t > 1e-6 && sp.t < 1 - 1e-6) {
      lastSeg = sp.seg;
      lastT = sp.seg === lastSeg ? sp.t : lastT;
    }
    sp.t = t;
    const res = splitRing(ring, sp.seg, sp.t);
    ring = res.ring;
    // Anchors already placed after this one moved one place on.
    for (const [k, v] of at) if (v >= res.at && !(sp.t <= 1e-6 || sp.t >= 1 - 1e-6)) at.set(k, v + 1);
    at.set(sp.i, res.at);
  }
  const n = ring.c.length / 6;
  const idx = hints.map((_, i) => at.get(i)! % n);
  if (new Set(idx).size !== idx.length) return null;
  return { ring, idx };
}

/** Whether indices go round the ring in order (once). */
function cyclicIncreasing(idx: number[]): boolean {
  let drops = 0;
  for (let i = 0; i < idx.length; i++) if (idx[(i + 1) % idx.length] <= idx[i]) drops++;
  return drops <= 1;
}

/** Segments of a ring from anchor a to anchor b (going forward, wrapping round). */
function runOf(r: Ring, a: number, b: number): { x: number; y: number; c: number[] } {
  const n = r.c.length / 6;
  const [x, y] = ringAnchor(r, a % n);
  const c: number[] = [];
  let i = a;
  do {
    c.push(...r.c.slice((i % n) * 6, (i % n) * 6 + 6));
    i++;
  } while (i % n !== b % n);
  return { x, y, c };
}

/**
 * Two closed rings made to match at the hints: hint i of a lands on hint i of b, and the parts
 * between hints get the same number of segments. Null when the hints do not go round both rings
 * in the same order.
 */
function hintRings(a: Ring, b: Ring, ha: [number, number][], hb: [number, number][]): { a: Ring; b: Ring } | null {
  if (!a.closed || !b.closed || !ha.length) return null;
  const A = anchorsAt(a, ha);
  let B = anchorsAt(b, hb);
  if (!A || !B) return null;
  if (!cyclicIncreasing(A.idx)) return null;
  if (!cyclicIncreasing(B.idx)) {
    const rb = anchorsAt(reverseRing(b), hb);
    if (!rb || !cyclicIncreasing(rb.idx)) return null;
    B = rb;
  }
  const k = ha.length;
  const runsA: { x: number; y: number; c: number[] }[] = [], runsB: { x: number; y: number; c: number[] }[] = [];
  for (let i = 0; i < k; i++) {
    const j = (i + 1) % k;
    runsA.push(runOf(A.ring, A.idx[i], k === 1 ? A.idx[i] + A.ring.c.length / 6 : A.idx[j]));
    runsB.push(runOf(B.ring, B.idx[i], k === 1 ? B.idx[i] + B.ring.c.length / 6 : B.idx[j]));
  }
  const ca: number[] = [], cb: number[] = [];
  for (let i = 0; i < k; i++) {
    const m = Math.max(runsA[i].c.length, runsB[i].c.length) / 6;
    const ga = growTo({ ...runsA[i], closed: false }, m), gb = growTo({ ...runsB[i], closed: false }, m);
    ca.push(...ga.c);
    cb.push(...gb.c);
  }
  return { a: { x: runsA[0].x, y: runsA[0].y, c: ca, closed: true }, b: { x: runsB[0].x, y: runsB[0].y, c: cb, closed: true } };
}

/** Like morphPair, with shape hints (in the paths' coordinates) on the ring nearest them. */
export function morphPairHinted(da: string, db: string, ha: [number, number][], hb: [number, number][]): MorphPair {
  const base = morphPair(da, db);
  const n = Math.min(ha.length, hb.length);
  if (!n) return base;
  const ra = toRings(parsePath(da)), rb = toRings(parsePath(db));
  // The ring the first hint is nearest to, on each side; they must be the same ring number.
  const pick = (rs: Ring[], h: [number, number]) => {
    let best = -1, bd = Infinity;
    rs.forEach((r, i) => {
      const d = nearestOnRing(r, h[0], h[1]).d;
      if (d < bd) {
        bd = d;
        best = i;
      }
    });
    return best;
  };
  const ia = pick(ra, ha[0]), ib = pick(rb, hb[0]);
  if (ia < 0 || ia !== ib) return base;
  const res = hintRings(ra[ia], rb[ib], ha.slice(0, n), hb.slice(0, n));
  if (!res) return base;
  const a = [...base.a], b = [...base.b];
  a[ia] = res.a;
  b[ia] = res.b;
  return { a, b };
}

export function morphAt(pair: MorphPair, t: number): string {
  const segs: Seg[] = [];
  for (let i = 0; i < pair.a.length; i++) {
    const a = pair.a[i], b = pair.b[i];
    segs.push({ c: 'M', x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
    for (let j = 0; j < a.c.length; j += 6) {
      const v = (k: number) => a.c[j + k] + (b.c[j + k] - a.c[j + k]) * t;
      segs.push({ c: 'C', x1: v(0), y1: v(1), x2: v(2), y2: v(3), x: v(4), y: v(5) });
    }
    if (a.closed || b.closed) segs.push({ c: 'Z' });
  }
  return toPathData(segs);
}

const pairCache = new Map<string, MorphPair>();

/** Cached morph between two path data strings (with shape hints when given). */
export function morphPath(da: string, db: string, t: number, ha?: [number, number][], hb?: [number, number][]): string {
  if (t <= 0) return da;
  if (t >= 1) return db;
  const hinted = !!ha?.length && !!hb?.length;
  const key = da + '\u0000' + db + (hinted ? `\u0000${JSON.stringify(ha)}${JSON.stringify(hb)}` : '');
  let pair = pairCache.get(key);
  if (!pair) {
    pair = hinted ? morphPairHinted(da, db, ha!, hb!) : morphPair(da, db);
    if (pairCache.size > 200) pairCache.clear();
    pairCache.set(key, pair);
  }
  return morphAt(pair, t);
}

// ---------------------------------------------------------------- colours and paints

/** CSS colour (#rgb, #rrggbb, #rrggbbaa, rgb(), rgba()) → [r, g, b, a] with a in 0…1. */
export function parseColor(c: string | undefined): [number, number, number, number] {
  if (!c) return [0, 0, 0, 0];
  const s = c.trim();
  if (s[0] === '#') {
    const h = s.slice(1);
    if (h.length === 3 || h.length === 4) {
      const v = [...h].map((x) => parseInt(x + x, 16));
      return [v[0], v[1], v[2], h.length === 4 ? v[3] / 255 : 1];
    }
    if (h.length === 6 || h.length === 8) {
      return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16), h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1];
    }
  }
  const m = /^rgba?\(([^)]+)\)$/i.exec(s);
  if (m) {
    const p = m[1].split(/[ ,/]+/).filter(Boolean).map(parseFloat);
    return [p[0] || 0, p[1] || 0, p[2] || 0, p[3] ?? 1];
  }
  if (s === 'transparent' || s === 'none') return [0, 0, 0, 0];
  return [0, 0, 0, 1];
}

const hex2 = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');

export function formatColor(r: number, g: number, b: number, a = 1): string {
  return `#${hex2(r)}${hex2(g)}${hex2(b)}${a >= 0.999 ? '' : hex2(a * 255)}`;
}

export function lerpColor(a: string, b: string, t: number): string {
  const x = parseColor(a), y = parseColor(b);
  return formatColor(x[0] + (y[0] - x[0]) * t, x[1] + (y[1] - x[1]) * t, x[2] + (y[2] - x[2]) * t, x[3] + (y[3] - x[3]) * t);
}

export function lerpPaint(a: Paint | undefined, b: Paint | undefined, t: number): Paint | undefined {
  if (a === undefined || b === undefined) return t < 0.5 ? a : b;
  if (typeof a === 'string' && typeof b === 'string') return lerpColor(a, b, t);
  if (typeof a === 'string' || typeof b === 'string') {
    // Solid ↔ gradient: fade the solid colour into the gradient's stops.
    if (typeof a === 'string' && typeof b !== 'string' && b.type !== 'bitmap') return { ...b, stops: b.stops.map(([o, c]) => [o, lerpColor(a, c, t)]) };
    if (typeof b === 'string' && typeof a !== 'string' && a.type !== 'bitmap') return { ...a, stops: a.stops.map(([o, c]) => [o, lerpColor(c, b, t)]) };
    return t < 0.5 ? a : b;
  }
  if (a.type === 'bitmap' || b.type === 'bitmap' || a.type !== b.type || a.stops.length !== b.stops.length || !!a.matrix !== !!b.matrix) return t < 0.5 ? a : b;
  const l = (u: number, v: number) => u + (v - u) * t;
  return {
    type: a.type,
    stops: a.stops.map(([o, c], i) => [l(o, b.stops[i][0]), lerpColor(c, b.stops[i][1], t)]),
    x1: l(a.x1, b.x1), y1: l(a.y1, b.y1), x2: l(a.x2, b.x2), y2: l(a.y2, b.y2),
    r: a.r !== undefined || b.r !== undefined ? l(a.r ?? 0, b.r ?? 0) : undefined,
    focal: a.focal !== undefined || b.focal !== undefined ? l(a.focal ?? 0, b.focal ?? 0) : undefined,
    matrix: a.matrix && b.matrix ? (a.matrix.map((v, i) => l(v, b.matrix![i])) as M) : undefined,
  };
}

/** Morphs two lists of paths (paired by position; extra paths shrink to or grow from a point). */
export function morphPaths(a: VPath[], b: VPath[], t: number, ha?: [number, number][], hb?: [number, number][]): VPath[] {
  const n = Math.max(a.length, b.length);
  const out: VPath[] = [];
  // Hints belong to the path nearest the first hint (the same path number on both sides).
  let hinted = -1;
  if (ha?.length && hb?.length && a.length && b.length) {
    const near = (list: VPath[], h: [number, number]) => {
      let best = -1, bd = Infinity;
      list.forEach((p, i) => {
        for (const r of toRings(parsePath(p.d))) {
          const d = nearestOnRing(r, h[0], h[1]).d;
          if (d < bd) {
            bd = d;
            best = i;
          }
        }
      });
      return best;
    };
    const ia = near(a, ha[0]), ib = near(b, hb[0]);
    if (ia === ib) hinted = ia;
  }
  for (let i = 0; i < n; i++) {
    const pa = a[i], pb = b[i];
    if (pa && pb) {
      out.push({
        d: i === hinted ? morphPath(pa.d, pb.d, t, ha, hb) : morphPath(pa.d, pb.d, t),
        fill: lerpPaint(pa.fill, pb.fill, t),
        stroke: lerpPaint(pa.stroke, pb.stroke, t),
        width: (pa.width ?? 1) + ((pb.width ?? 1) - (pa.width ?? 1)) * t,
        cap: t < 0.5 ? pa.cap : pb.cap,
        join: t < 0.5 ? pa.join : pb.join,
        rule: pa.rule ?? pb.rule,
      });
    } else {
      const p = (pa ?? pb)!;
      const r = toRings(parsePath(p.d));
      const box = segBounds(parsePath(p.d)).box();
      const cx = box ? box.x + box.w / 2 : 0, cy = box ? box.y + box.h / 2 : 0;
      const dot = toPathData(r.flatMap((x) => [{ c: 'M', x: cx, y: cy } as Seg, { c: 'L', x: cx, y: cy } as Seg, ...(x.closed ? [{ c: 'Z' } as Seg] : [])]));
      out.push({ ...p, d: pa ? morphPath(pa.d, dot, t) : morphPath(dot, pb!.d, t) });
    }
  }
  return out;
}
