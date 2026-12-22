// A brush stroke whose width follows pen pressure, drawing speed and tapered ends: the centre
// line is evened out, widths worked out along it, and the outline closed with round caps and
// fitted with curves (one filled shape, as a painted stroke).

import { fitCurve, simplifyPolyline, toPathData, ellipsePath } from './geom';

export interface StrokePt {
  x: number;
  y: number;
  /** Pressure 0…1 (mice report 0.5 while pressed; treat them as 1). */
  p: number;
  /** Milliseconds. */
  t: number;
}

export interface BrushOpts {
  size: number;
  /** Thinner with less pressure (pens and tablets). */
  pressure: boolean;
  /** Thinner when drawn fast (a calligraphic feel with a mouse). */
  speed: boolean;
  /** 0…1: how much of the stroke's length thins to a point at each end. */
  taper: number;
  /** Document units per screen pixel (speed is judged on screen). */
  unit: number;
  /** Smoothing of the outline (document units). */
  smooth: number;
}

/** Whether a stroke needs a variable-width outline (otherwise a plain line does). */
export function variableWidth(o: BrushOpts, pts: StrokePt[]): boolean {
  if (o.speed || o.taper > 0) return true;
  if (!o.pressure) return false;
  const ps = pts.map((q) => q.p);
  return Math.max(...ps) - Math.min(...ps) > 0.02;
}

/** Points evenly spaced along the stroke (pressure and time carried along). */
function resample(pts: StrokePt[], step: number): StrokePt[] {
  const out: StrokePt[] = [pts[0]];
  let carry = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len < 1e-9) continue;
    let d = step - carry;
    while (d <= len) {
      const k = d / len;
      out.push({ x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k, p: a.p + (b.p - a.p) * k, t: a.t + (b.t - a.t) * k });
      d += step;
    }
    carry = len - (d - step);
  }
  const last = pts[pts.length - 1];
  const tail = out[out.length - 1];
  if (Math.hypot(last.x - tail.x, last.y - tail.y) > step * 0.25) out.push(last);
  return out;
}

function smoothed<T>(list: T[], get: (x: T) => number, radius: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < list.length; i++) {
    let s = 0, n = 0;
    for (let j = Math.max(0, i - radius); j <= Math.min(list.length - 1, i + radius); j++) {
      s += get(list[j]);
      n++;
    }
    out.push(s / n);
  }
  return out;
}

/** Path data of the stroke's filled outline (document units). */
export function brushOutline(raw: StrokePt[], o: BrushOpts): string {
  const pts = raw.filter((q, i) => i === 0 || Math.hypot(q.x - raw[i - 1].x, q.y - raw[i - 1].y) > 1e-6);
  if (!pts.length) return '';
  if (pts.length === 1) {
    const r = (o.size * (o.pressure ? 0.2 + 0.8 * pts[0].p : 1)) / 2;
    return ellipsePath(pts[0].x, pts[0].y, r, r);
  }
  const step = Math.max(0.25, o.size / 8);
  const s = resample(pts, step);
  const xs = smoothed(s, (q) => q.x, 2), ys = smoothed(s, (q) => q.y, 2), ps = smoothed(s, (q) => q.p, 3);
  // Speed on screen (pixels per millisecond) along the stroke.
  const vs = smoothed(s.map((q, i) => {
    if (i === 0) return 0;
    const dt = Math.max(1, q.t - s[i - 1].t);
    return Math.hypot(q.x - s[i - 1].x, q.y - s[i - 1].y) / o.unit / dt;
  }), (v) => v, 4);
  // Lengths along the stroke, for the tapers.
  const along = [0];
  for (let i = 1; i < s.length; i++) along.push(along[i - 1] + Math.hypot(xs[i] - xs[i - 1], ys[i] - ys[i - 1]));
  const total = along[along.length - 1] || 1;
  const taperLen = Math.max(1e-6, o.taper * total);
  const widths = s.map((_, i) => {
    let w = o.size;
    if (o.pressure) w *= 0.2 + 0.8 * Math.max(0, Math.min(1, ps[i]));
    if (o.speed) w *= Math.max(0.3, Math.min(1, 1.15 - vs[i] * 0.35));
    if (o.taper > 0) {
      const e = Math.min(along[i], total - along[i]) / taperLen;
      w *= Math.sqrt(Math.max(0, Math.min(1, e)));
    }
    return Math.max(o.size * 0.04, w);
  });
  const left: [number, number][] = [], right: [number, number][] = [];
  for (let i = 0; i < s.length; i++) {
    const a = Math.max(0, i - 1), b = Math.min(s.length - 1, i + 1);
    let tx = xs[b] - xs[a], ty = ys[b] - ys[a];
    const l = Math.hypot(tx, ty) || 1;
    tx /= l;
    ty /= l;
    const h = widths[i] / 2;
    left.push([xs[i] - ty * h, ys[i] + tx * h]);
    right.push([xs[i] + ty * h, ys[i] - tx * h]);
  }
  // Round caps: half circles around the ends.
  const cap = (cx: number, cy: number, from: [number, number], r: number, out: [number, number][]) => {
    const a0 = Math.atan2(from[1] - cy, from[0] - cx);
    const n = Math.max(4, Math.ceil(r / (o.unit || 1)));
    for (let k = 1; k < n; k++) {
      const a = a0 - (Math.PI * k) / n;
      out.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
    }
  };
  const ring: [number, number][] = [...left];
  const end = s.length - 1;
  cap(xs[end], ys[end], left[end], widths[end] / 2, ring);
  for (let i = end; i >= 0; i--) ring.push(right[i]);
  cap(xs[0], ys[0], right[0], widths[0] / 2, ring);
  const simple = simplifyPolyline(ring, Math.max(0.05, o.smooth * 0.25));
  const segs = fitCurve(simple, Math.max(0.1, o.smooth * 0.5), true);
  return toPathData(segs) + ' Z';
}
