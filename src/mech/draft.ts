// 2D drafting geometry: snapping points, distances, intersections, moving/rotating/scaling/mirroring, offset, trim,
// extend, fillet, and DXF out and in. Drawing coordinates are millimetres, y up; angles are degrees.

import { DxfWriter, point3d, point2d, LWPolylineFlags } from '@tarikjabiri/dxf';
import DxfParser from 'dxf-parser';
import { newId } from '../shared/model';
import type { DraftEntity, DraftLayer, MechDrawing } from '../shared/mech';

export type XY = [number, number];
const D = Math.PI / 180;
const dist = (a: XY, b: XY) => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** A piece of an entity's outline: a straight segment or an arc (degrees, counter-clockwise from a0 to a1). */
export type Seg = { k: 'line'; a: XY; b: XY } | { k: 'arc'; c: XY; r: number; a0: number; a1: number };

const arcPt = (c: XY, r: number, deg: number): XY => [c[0] + r * Math.cos(deg * D), c[1] + r * Math.sin(deg * D)];
const norm360 = (a: number) => ((a % 360) + 360) % 360;
/** Whether an angle lies on a counter-clockwise arc from a0 to a1. */
export function onArc(deg: number, a0: number, a1: number) {
  const s = norm360(a1 - a0) || 360, t = norm360(deg - a0);
  return t <= s + 1e-9;
}

/** Arc of a polyline segment with a bulge (tan of a quarter of its angle; + is counter-clockwise). */
function bulgeArc(a: XY, b: XY, bulge: number): Seg {
  const chord = dist(a, b), sweep = 4 * Math.atan(bulge);
  const r = chord / (2 * Math.sin(Math.abs(sweep) / 2));
  const mid: XY = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const h = r * Math.cos(Math.abs(sweep) / 2);
  const n: XY = [-(b[1] - a[1]) / chord, (b[0] - a[0]) / chord];
  const s = Math.sign(bulge) * (Math.abs(sweep) > Math.PI ? -1 : 1);
  const c: XY = [mid[0] + n[0] * h * s, mid[1] + n[1] * h * s];
  const angA = Math.atan2(a[1] - c[1], a[0] - c[0]) / D, angB = Math.atan2(b[1] - c[1], b[0] - c[0]) / D;
  return bulge > 0 ? { k: 'arc', c, r, a0: angA, a1: angB } : { k: 'arc', c, r, a0: angB, a1: angA };
}

/** An entity's outline as segments and arcs (texts and hatches give their boxes and loops). */
export function segments(e: DraftEntity): Seg[] {
  switch (e.type) {
    case 'line': return [{ k: 'line', a: e.a, b: e.b }];
    case 'circle': return [{ k: 'arc', c: e.c, r: e.r, a0: 0, a1: 360 }];
    case 'arc': return [{ k: 'arc', c: e.c, r: e.r, a0: e.a0, a1: e.a1 }];
    case 'polyline': {
      const n = e.pts.length, out: Seg[] = [];
      for (let i = 0; i < (e.closed ? n : n - 1); i++) {
        const a = e.pts[i], b = e.pts[(i + 1) % n], bu = e.bulges?.[i] ?? 0;
        out.push(Math.abs(bu) > 1e-9 ? bulgeArc(a, b, bu) : { k: 'line', a, b });
      }
      return out;
    }
    case 'ellipse': {
      const pts = Array.from({ length: 65 }, (_, i) => { const t = (i / 64) * 2 * Math.PI, c = Math.cos(e.rot * D), s = Math.sin(e.rot * D); const x = e.rx * Math.cos(t), y = e.ry * Math.sin(t); return [e.c[0] + x * c - y * s, e.c[1] + x * s + y * c] as XY; });
      return pts.slice(0, -1).map((a, i) => ({ k: 'line', a, b: pts[i + 1] }));
    }
    case 'spline': {
      const pts = catmull(e.pts, !!e.closed);
      return pts.slice(0, -1).map((a, i) => ({ k: 'line', a, b: pts[i + 1] }));
    }
    case 'hatch': return e.loops.flatMap((l) => l.map((a, i) => ({ k: 'line' as const, a, b: l[(i + 1) % l.length] })));
    case 'text': {
      const w = e.text.length * e.height * 0.6, h = e.height;
      const x0 = e.align === 'center' ? -w / 2 : e.align === 'right' ? -w : 0;
      const c = Math.cos(e.rot * D), s = Math.sin(e.rot * D);
      const p = (x: number, y: number): XY => [e.at[0] + x * c - y * s, e.at[1] + x * s + y * c];
      const q = [p(x0, 0), p(x0 + w, 0), p(x0 + w, h), p(x0, h)];
      return q.map((a, i) => ({ k: 'line', a, b: q[(i + 1) % 4] }));
    }
    case 'dim': return e.pts.slice(0, -1).map((a, i) => ({ k: 'line', a, b: e.pts[i + 1] }));
    default: return [];
  }
}

/** A smooth curve through points (for splines), as many points. */
export function catmull(pts: XY[], closed: boolean, steps = 12): XY[] {
  if (pts.length < 3) return pts;
  const P = (i: number) => (closed ? pts[(i + pts.length) % pts.length] : pts[Math.max(0, Math.min(pts.length - 1, i))]);
  const out: XY[] = [];
  const n = closed ? pts.length : pts.length - 1;
  for (let i = 0; i < n; i++) {
    const p0 = P(i - 1), p1 = P(i), p2 = P(i + 1), p3 = P(i + 2);
    for (let k = 0; k < steps; k++) {
      const t = k / steps, t2 = t * t, t3 = t2 * t;
      out.push([0, 1].map((j) => 0.5 * (2 * p1[j] + (-p0[j] + p2[j]) * t + (2 * p0[j] - 5 * p1[j] + 4 * p2[j] - p3[j]) * t2 + (-p0[j] + 3 * p1[j] - 3 * p2[j] + p3[j]) * t3)) as XY);
    }
  }
  out.push(closed ? pts[0] : pts[pts.length - 1]);
  return out;
}

function segDist(p: XY, s: Seg): number {
  if (s.k === 'line') {
    const dx = s.b[0] - s.a[0], dy = s.b[1] - s.a[1], l2 = dx * dx + dy * dy || 1;
    const t = Math.max(0, Math.min(1, ((p[0] - s.a[0]) * dx + (p[1] - s.a[1]) * dy) / l2));
    return dist(p, [s.a[0] + dx * t, s.a[1] + dy * t]);
  }
  const ang = Math.atan2(p[1] - s.c[1], p[0] - s.c[0]) / D;
  if (onArc(ang, s.a0, s.a1)) return Math.abs(dist(p, s.c) - s.r);
  return Math.min(dist(p, arcPt(s.c, s.r, s.a0)), dist(p, arcPt(s.c, s.r, s.a1)));
}

export function distanceTo(e: DraftEntity, p: XY): number {
  return Math.min(...segments(e).map((s) => segDist(p, s)), Infinity);
}

export type SnapKind = 'end' | 'mid' | 'cen' | 'quad' | 'int' | 'near' | 'perp';
/** Snapping points of an entity: ends, middles, centres, quadrants. */
export function snapPoints(e: DraftEntity): { p: XY; kind: SnapKind }[] {
  const out: { p: XY; kind: SnapKind }[] = [];
  for (const s of e.type === 'text' || e.type === 'hatch' ? [] : segments(e)) {
    if (s.k === 'line') out.push({ p: s.a, kind: 'end' }, { p: s.b, kind: 'end' }, { p: [(s.a[0] + s.b[0]) / 2, (s.a[1] + s.b[1]) / 2], kind: 'mid' });
    else {
      out.push({ p: s.c, kind: 'cen' });
      const full = norm360(s.a1 - s.a0) === 0;
      if (!full) out.push({ p: arcPt(s.c, s.r, s.a0), kind: 'end' }, { p: arcPt(s.c, s.r, s.a1), kind: 'end' }, { p: arcPt(s.c, s.r, s.a0 + (norm360(s.a1 - s.a0) || 360) / 2), kind: 'mid' });
      for (const q of [0, 90, 180, 270]) if (full || onArc(q, s.a0, s.a1)) out.push({ p: arcPt(s.c, s.r, q), kind: 'quad' });
    }
  }
  if (e.type === 'text') out.push({ p: e.at, kind: 'end' });
  if (e.type === 'insert' || e.type === 'view' || e.type === 'bom') out.push({ p: e.at, kind: 'end' });
  return out;
}

/** Where two segments cross (exact for lines and arcs). */
export function intersect(s: Seg, t: Seg, extend = false): XY[] {
  if (s.k === 'line' && t.k === 'line') {
    const d1: XY = [s.b[0] - s.a[0], s.b[1] - s.a[1]], d2: XY = [t.b[0] - t.a[0], t.b[1] - t.a[1]];
    const den = d1[0] * d2[1] - d1[1] * d2[0];
    if (Math.abs(den) < 1e-12) return [];
    const u = ((t.a[0] - s.a[0]) * d2[1] - (t.a[1] - s.a[1]) * d2[0]) / den;
    const v = ((t.a[0] - s.a[0]) * d1[1] - (t.a[1] - s.a[1]) * d1[0]) / den;
    // With `extend`, the lines go on for ever both ways.
    if (!extend && (u < -1e-9 || u > 1 + 1e-9 || v < -1e-9 || v > 1 + 1e-9)) return [];
    return [[s.a[0] + d1[0] * u, s.a[1] + d1[1] * u]];
  }
  if (s.k === 'arc' && t.k === 'line') return intersect(t, s, false);
  if (s.k === 'line' && t.k === 'arc') {
    const d: XY = [s.b[0] - s.a[0], s.b[1] - s.a[1]], f: XY = [s.a[0] - t.c[0], s.a[1] - t.c[1]];
    const A = d[0] * d[0] + d[1] * d[1], B = 2 * (f[0] * d[0] + f[1] * d[1]), C = f[0] * f[0] + f[1] * f[1] - t.r * t.r;
    const disc = B * B - 4 * A * C;
    if (disc < 0) return [];
    const out: XY[] = [];
    for (const sg of [-1, 1]) {
      const u = (-B + sg * Math.sqrt(disc)) / (2 * A);
      if (!extend && (u < -1e-9 || u > 1 + 1e-9)) continue;
      const p: XY = [s.a[0] + d[0] * u, s.a[1] + d[1] * u];
      if (onArc(Math.atan2(p[1] - t.c[1], p[0] - t.c[0]) / D, t.a0, t.a1)) out.push(p);
    }
    return out;
  }
  if (s.k === 'arc' && t.k === 'arc') {
    const d = dist(s.c, t.c);
    if (d < 1e-12 || d > s.r + t.r || d < Math.abs(s.r - t.r)) return [];
    const a = (s.r * s.r - t.r * t.r + d * d) / (2 * d), h = Math.sqrt(Math.max(0, s.r * s.r - a * a));
    const m: XY = [s.c[0] + ((t.c[0] - s.c[0]) * a) / d, s.c[1] + ((t.c[1] - s.c[1]) * a) / d];
    const pts: XY[] = [[m[0] + (h * (t.c[1] - s.c[1])) / d, m[1] - (h * (t.c[0] - s.c[0])) / d], [m[0] - (h * (t.c[1] - s.c[1])) / d, m[1] + (h * (t.c[0] - s.c[0])) / d]];
    return pts.filter((p) => onArc(Math.atan2(p[1] - s.c[1], p[0] - s.c[0]) / D, s.a0, s.a1) && onArc(Math.atan2(p[1] - t.c[1], p[0] - t.c[0]) / D, t.a0, t.a1));
  }
  return [];
}

// ---------------------------------------------------------------- changing entities

/** An entity with every point mapped (moves, turns, scales, mirrors); arcs keep turning the right way. */
export function mapEntity(e: DraftEntity, f: (p: XY) => XY, scale = 1, turn = 0, mirrored = false): DraftEntity {
  const ang = (a: number) => (mirrored ? turn - a : a + turn);
  switch (e.type) {
    case 'line': return { ...e, a: f(e.a), b: f(e.b) };
    case 'polyline': return { ...e, pts: e.pts.map(f), bulges: e.bulges?.map((b) => (mirrored ? -b : b)) };
    case 'circle': return { ...e, c: f(e.c), r: e.r * scale };
    case 'arc': return mirrored ? { ...e, c: f(e.c), r: e.r * scale, a0: ang(e.a1), a1: ang(e.a0) } : { ...e, c: f(e.c), r: e.r * scale, a0: ang(e.a0), a1: ang(e.a1) };
    case 'ellipse': return { ...e, c: f(e.c), rx: e.rx * scale, ry: e.ry * scale, rot: ang(e.rot) };
    case 'spline': return { ...e, pts: e.pts.map(f) };
    case 'text': return { ...e, at: f(e.at), height: e.height * scale, rot: mirrored ? e.rot : e.rot + turn };
    case 'dim': return { ...e, pts: e.pts.map(f) };
    case 'hatch': return { ...e, loops: e.loops.map((l) => l.map(f)), scale: e.scale * scale, angle: ang(e.angle) };
    case 'insert': return { ...e, at: f(e.at), scale: e.scale * scale, rot: e.rot + turn };
    case 'view': case 'bom': return { ...e, at: f(e.at) };
  }
}
export const moveEntity = (e: DraftEntity, dx: number, dy: number) => mapEntity(e, ([x, y]) => [x + dx, y + dy]);
export function rotateEntity(e: DraftEntity, c: XY, deg: number) {
  const co = Math.cos(deg * D), si = Math.sin(deg * D);
  return mapEntity(e, ([x, y]) => [c[0] + (x - c[0]) * co - (y - c[1]) * si, c[1] + (x - c[0]) * si + (y - c[1]) * co], 1, deg);
}
export const scaleEntity = (e: DraftEntity, c: XY, k: number) => mapEntity(e, ([x, y]) => [c[0] + (x - c[0]) * k, c[1] + (y - c[1]) * k], k);
export function mirrorEntity(e: DraftEntity, a: XY, b: XY) {
  const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy || 1;
  const m = (p: XY): XY => { const t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2; const q: XY = [a[0] + dx * t, a[1] + dy * t]; return [2 * q[0] - p[0], 2 * q[1] - p[1]]; };
  const lineAng = (Math.atan2(dy, dx) / D) * 2;
  return mapEntity(e, m, 1, lineAng, true);
}

/** A copy at a distance, on the side of a point. Lines, circles, arcs and polylines (straight ones). */
export function offsetEntity(e: DraftEntity, d: number, side: XY): DraftEntity | null {
  const id = newId('E');
  if (e.type === 'line') {
    const dx = e.b[0] - e.a[0], dy = e.b[1] - e.a[1], l = Math.hypot(dx, dy) || 1;
    let n: XY = [-dy / l, dx / l];
    if ((side[0] - e.a[0]) * n[0] + (side[1] - e.a[1]) * n[1] < 0) n = [-n[0], -n[1]];
    return { ...e, id, a: [e.a[0] + n[0] * d, e.a[1] + n[1] * d], b: [e.b[0] + n[0] * d, e.b[1] + n[1] * d] };
  }
  if (e.type === 'circle' || e.type === 'arc') {
    const r = dist(side, e.c) > e.r ? e.r + d : e.r - d;
    return r > 0 ? { ...e, id, r } : null;
  }
  if (e.type === 'polyline' && !(e.bulges ?? []).some((b) => Math.abs(b) > 1e-9)) {
    const n = e.pts.length;
    // The side: left or right of the path, by the nearest segment.
    let best = 0, bd = Infinity;
    const segs = segments(e);
    segs.forEach((s, i) => { const q = segDist(side, s); if (q < bd) { bd = q; best = i; } });
    const s0 = segs[best] as Extract<Seg, { k: 'line' }>;
    const left = (s0.b[0] - s0.a[0]) * (side[1] - s0.a[1]) - (s0.b[1] - s0.a[1]) * (side[0] - s0.a[0]) > 0;
    const k = left ? 1 : -1;
    const lines = segs.map((s) => {
      const q = s as Extract<Seg, { k: 'line' }>;
      const dx = q.b[0] - q.a[0], dy = q.b[1] - q.a[1], l = Math.hypot(dx, dy) || 1;
      const nn: XY = [(-dy / l) * d * k, (dx / l) * d * k];
      return { k: 'line' as const, a: [q.a[0] + nn[0], q.a[1] + nn[1]] as XY, b: [q.b[0] + nn[0], q.b[1] + nn[1]] as XY };
    });
    const pts: XY[] = [];
    for (let i = 0; i < n; i++) {
      const prev = lines[(i - 1 + lines.length) % lines.length], cur = lines[Math.min(i, lines.length - 1)];
      if (!e.closed && i === 0) { pts.push(lines[0].a); continue; }
      if (!e.closed && i === n - 1) { pts.push(lines[lines.length - 1].b); continue; }
      const x = intersect(prev, cur, true);
      pts.push(x[0] ?? cur.a);
    }
    return { ...e, id, pts };
  }
  return null;
}

/** Trims a line, arc or circle at the nearest crossings either side of where it was picked. */
export function trimEntity(all: DraftEntity[], e: DraftEntity, pick: XY): DraftEntity[] | null {
  const others = all.filter((o) => o.id !== e.id && o.type !== 'text' && o.type !== 'dim');
  if (e.type === 'line') {
    const s: Seg = { k: 'line', a: e.a, b: e.b };
    const len = dist(e.a, e.b) || 1;
    const ts = others.flatMap((o) => segments(o).flatMap((t) => intersect(s, t))).map((p) => dist(e.a, p) / len).filter((t) => t > 1e-6 && t < 1 - 1e-6).sort((a, b) => a - b);
    const tp = Math.max(0, Math.min(1, ((pick[0] - e.a[0]) * (e.b[0] - e.a[0]) + (pick[1] - e.a[1]) * (e.b[1] - e.a[1])) / (len * len)));
    const lo = [0, ...ts].filter((t) => t < tp).pop() ?? 0, hi = [...ts, 1].find((t) => t > tp) ?? 1;
    const at = (t: number): XY => [e.a[0] + (e.b[0] - e.a[0]) * t, e.a[1] + (e.b[1] - e.a[1]) * t];
    const out: DraftEntity[] = [];
    if (lo > 1e-6) out.push({ ...e, id: newId('E'), a: e.a, b: at(lo) });
    if (hi < 1 - 1e-6) out.push({ ...e, id: newId('E'), a: at(hi), b: e.b });
    return out;
  }
  if (e.type === 'circle' || e.type === 'arc') {
    const s: Seg = { k: 'arc', c: e.c, r: e.r, a0: e.type === 'arc' ? e.a0 : 0, a1: e.type === 'arc' ? e.a1 : 360 };
    const angs = others.flatMap((o) => segments(o).flatMap((t) => intersect(s, t))).map((p) => Math.atan2(p[1] - e.c[1], p[0] - e.c[0]) / D);
    const pa = Math.atan2(pick[1] - e.c[1], pick[0] - e.c[0]) / D;
    if (e.type === 'circle') {
      if (angs.length < 2) return null;
      const rel = angs.map((a) => norm360(a - pa)).sort((a, b) => a - b);
      // Keep the arc from the next crossing after the pick round to the last one before it.
      return [{ id: newId('E'), layer: e.layer, type: 'arc', c: e.c, r: e.r, a0: pa + rel[0], a1: pa + rel[rel.length - 1] }];
    }
    const span = norm360(e.a1 - e.a0) || 360;
    const ts = angs.map((a) => norm360(a - e.a0)).filter((t) => t > 1e-6 && t < span - 1e-6).sort((a, b) => a - b);
    const tp = norm360(pa - e.a0);
    const lo = [0, ...ts].filter((t) => t < tp).pop() ?? 0, hi = [...ts, span].find((t) => t > tp) ?? span;
    const out: DraftEntity[] = [];
    if (lo > 1e-6) out.push({ ...e, id: newId('E'), a1: e.a0 + lo });
    if (hi < span - 1e-6) out.push({ ...e, id: newId('E'), a0: e.a0 + hi });
    return out;
  }
  return null;
}

/** Extends a line's nearer end to the next thing in its way. */
export function extendEntity(all: DraftEntity[], e: DraftEntity, pick: XY): DraftEntity | null {
  if (e.type !== 'line') return null;
  const fromB = dist(pick, e.b) < dist(pick, e.a);
  const [p0, p1] = fromB ? [e.a, e.b] : [e.b, e.a];
  const d: XY = [p1[0] - p0[0], p1[1] - p0[1]];
  const len = Math.hypot(...d) || 1;
  const far: Seg = { k: 'line', a: p1, b: [p1[0] + (d[0] / len) * 1e6, p1[1] + (d[1] / len) * 1e6] };
  const hits = all.filter((o) => o.id !== e.id).flatMap((o) => segments(o).flatMap((t) => intersect(far, t))).filter((p) => dist(p, p1) > 1e-6).sort((a, b) => dist(a, p1) - dist(b, p1));
  if (!hits.length) return null;
  return fromB ? { ...e, b: hits[0] } : { ...e, a: hits[0] };
}

/** Rounds the corner between two lines with an arc of radius r (the lines are trimmed to it). */
export function filletLines(l1: Extract<DraftEntity, { type: 'line' }>, l2: Extract<DraftEntity, { type: 'line' }>, r: number): DraftEntity[] | null {
  const xx = intersect({ k: 'line', a: l1.a, b: l1.b }, { k: 'line', a: l2.a, b: l2.b }, true)[0];
  if (!xx) return null;
  const away = (l: typeof l1): XY => (dist(l.a, xx) > dist(l.b, xx) ? l.a : l.b);
  const fa = away(l1), fb = away(l2);
  const u1: XY = [(fa[0] - xx[0]) / dist(fa, xx), (fa[1] - xx[1]) / dist(fa, xx)], u2: XY = [(fb[0] - xx[0]) / dist(fb, xx), (fb[1] - xx[1]) / dist(fb, xx)];
  const half = Math.acos(Math.max(-1, Math.min(1, u1[0] * u2[0] + u1[1] * u2[1]))) / 2;
  if (half < 1e-6 || r <= 0) return [{ ...l1, a: fa, b: xx }, { ...l2, a: fb, b: xx }];
  const t = r / Math.tan(half);
  const p1: XY = [xx[0] + u1[0] * t, xx[1] + u1[1] * t], p2: XY = [xx[0] + u2[0] * t, xx[1] + u2[1] * t];
  const bis: XY = [u1[0] + u2[0], u1[1] + u2[1]];
  const bl = Math.hypot(...bis) || 1;
  const c: XY = [xx[0] + (bis[0] / bl) * (r / Math.sin(half)), xx[1] + (bis[1] / bl) * (r / Math.sin(half))];
  let a0 = Math.atan2(p1[1] - c[1], p1[0] - c[0]) / D, a1 = Math.atan2(p2[1] - c[1], p2[0] - c[0]) / D;
  if (norm360(a1 - a0) > 180) [a0, a1] = [a1, a0];
  return [{ ...l1, a: fa, b: p1 }, { ...l2, a: fb, b: p2 }, { id: newId('E'), layer: l1.layer, type: 'arc', c, r, a0, a1 }];
}

export function bbox(list: DraftEntity[]): [XY, XY] | null {
  let lo: XY = [Infinity, Infinity], hi: XY = [-Infinity, -Infinity];
  for (const e of list) for (const s of segments(e)) {
    const pts: XY[] = s.k === 'line' ? [s.a, s.b] : [[s.c[0] - s.r, s.c[1] - s.r], [s.c[0] + s.r, s.c[1] + s.r]];
    for (const p of pts) { lo = [Math.min(lo[0], p[0]), Math.min(lo[1], p[1])]; hi = [Math.max(hi[0], p[0]), Math.max(hi[1], p[1])]; }
  }
  return Number.isFinite(lo[0]) ? [lo, hi] : null;
}

/** A dimension's measured value (drawing units: mm, degrees) and its text. */
export function dimValue(e: Extract<DraftEntity, { type: 'dim' }>): number {
  const [a, b, c] = e.pts;
  if (e.kind === 'linear') return e.horizontal ? Math.abs(b[0] - a[0]) : Math.abs(b[1] - a[1]);
  if (e.kind === 'aligned') return dist(a, b);
  if (e.kind === 'radius') return dist(a, b);
  if (e.kind === 'diameter') return 2 * dist(a, b);
  if (e.kind === 'angle' && c) {
    let d = Math.abs(Math.atan2(b[1] - a[1], b[0] - a[0]) - Math.atan2(c[1] - a[1], c[0] - a[0])) / D;
    if (d > 180) d = 360 - d;
    return d;
  }
  return 0;
}

// ---------------------------------------------------------------- DXF

const ACI: [number, string][] = [[1, '#ff0000'], [2, '#ffff00'], [3, '#00ff00'], [4, '#00ffff'], [5, '#0000ff'], [6, '#ff00ff'], [7, '#ffffff'], [8, '#808080'], [9, '#c0c0c0'], [30, '#ff7f00'], [140, '#007fff']];
function aci(hex: string): number {
  const rgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const [r, g, b] = rgb(hex);
  let best = 7, bd = Infinity;
  for (const [n, h] of ACI) { const [r2, g2, b2] = rgb(h); const d = (r - r2) ** 2 + (g - g2) ** 2 + (b - b2) ** 2; if (d < bd) { bd = d; best = n; } }
  return best;
}

/** The drawing as DXF (AutoCAD and most CAD programs read it): layers, lines, polylines with bulges, circles,
 *  arcs, ellipses, splines (as polylines), texts, dimensions (as lines and text), hatches (their loops). */
export function toDxf(d: MechDrawing, extra: (e: DraftEntity) => DraftEntity[] = () => []): string {
  const w = new DxfWriter();
  w.addLType('DASHED', '__ __ __', [5, -2.5]);
  w.addLType('CENTER', '____ _ ____', [10, -2, 2, -2]);
  w.addLType('HIDDEN', '_ _ _ _', [2.5, -1.25]);
  const lt = (l: DraftLayer) => (l.linetype === 'continuous' ? 'Continuous' : l.linetype.toUpperCase());
  for (const l of d.layers) w.addLayer(l.name === '0' ? '0' : l.name, aci(l.color), lt(l));
  const layerName = (id: string) => d.layers.find((l) => l.id === id)?.name ?? '0';
  const put = (e: DraftEntity) => {
    const o = { layerName: layerName(e.layer) };
    switch (e.type) {
      case 'line': w.addLine(point3d(e.a[0], e.a[1]), point3d(e.b[0], e.b[1]), o); break;
      case 'circle': w.addCircle(point3d(e.c[0], e.c[1]), e.r, o); break;
      case 'arc': w.addArc(point3d(e.c[0], e.c[1]), e.r, norm360(e.a0), norm360(e.a1), o); break;
      case 'polyline': w.addLWPolyline(e.pts.map((p, i) => ({ point: point2d(p[0], p[1]), bulge: e.bulges?.[i] ?? 0 })), { ...o, flags: e.closed ? LWPolylineFlags.Closed : LWPolylineFlags.None }); break;
      case 'ellipse': {
        const [maj, min, rot] = e.rx >= e.ry ? [e.rx, e.ry, 0] : [e.ry, e.rx, 90];
        const cr = Math.cos((e.rot + rot) * D), sr = Math.sin((e.rot + rot) * D);
        w.addEllipse(point3d(e.c[0], e.c[1]), point3d(maj * cr, maj * sr), min / maj, 0, 2 * Math.PI, o);
        break;
      }
      case 'spline': w.addLWPolyline(catmull(e.pts, !!e.closed).map((p) => ({ point: point2d(p[0], p[1]) })), { ...o, flags: e.closed ? LWPolylineFlags.Closed : LWPolylineFlags.None }); break;
      case 'text': w.addText(point3d(e.at[0], e.at[1]), e.height, e.text, { ...o, rotation: e.rot }); break;
      case 'hatch': for (const l of e.loops) w.addLWPolyline(l.map((p) => ({ point: point2d(p[0], p[1]) })), { ...o, flags: LWPolylineFlags.Closed }); break;
      default: for (const x of extra(e)) put(x);
    }
  };
  for (const e of d.entities) if (d.layers.find((l) => l.id === e.layer)?.visible !== false) put(e);
  return w.stringify();
}

/** Entities from a DXF file (lines, polylines, circles, arcs, ellipses, splines, texts, inserts exploded), with
 *  their layers. */
export function fromDxf(text: string): { layers: DraftLayer[]; entities: DraftEntity[]; skipped: number } {
  const parser = new DxfParser();
  const dxf: any = parser.parseSync(text);
  const layers: DraftLayer[] = [];
  const layerId = new Map<string, string>();
  const colourOf = (n: number | undefined) => ACI.find(([k]) => k === n)?.[1] ?? '#e6edf3';
  for (const l of Object.values<any>(dxf?.tables?.layer?.layers ?? {})) {
    const id = l.name === '0' ? '0' : newId('L');
    layerId.set(l.name, id);
    layers.push({ id, name: l.name, color: l.color ? `#${(l.color as number).toString(16).padStart(6, '0')}` : colourOf(l.colorIndex), visible: l.visible !== false, locked: false, lineweight: 0.25, linetype: /dash/i.test(l.lineType ?? '') ? 'dashed' : /cent/i.test(l.lineType ?? '') ? 'center' : /hid/i.test(l.lineType ?? '') ? 'hidden' : 'continuous' });
  }
  if (!layers.some((l) => l.id === '0')) layers.unshift({ id: '0', name: '0', color: '#e6edf3', visible: true, locked: false, lineweight: 0.25, linetype: 'continuous' });
  const L = (n: string | undefined) => layerId.get(n ?? '0') ?? '0';
  let skipped = 0;
  const conv = (e: any, tf: (p: XY) => XY = (p) => p, k = 1, rot = 0): DraftEntity[] => {
    const id = newId('E'), layer = L(e.layer);
    const P = (v: any): XY => tf([v.x ?? 0, v.y ?? 0]);
    switch (e.type) {
      case 'LINE': return [{ id, layer, type: 'line', a: P(e.vertices[0]), b: P(e.vertices[1]) }];
      case 'LWPOLYLINE': case 'POLYLINE': return [{ id, layer, type: 'polyline', pts: e.vertices.map(P), closed: !!e.shape, bulges: e.vertices.map((v: any) => v.bulge ?? 0) }];
      case 'CIRCLE': return [{ id, layer, type: 'circle', c: P(e.center), r: e.radius * k }];
      case 'ARC': return [{ id, layer, type: 'arc', c: P(e.center), r: e.radius * k, a0: (e.startAngle / D) + rot, a1: (e.endAngle / D) + rot }];
      case 'ELLIPSE': {
        const maj = Math.hypot(e.majorAxisEndPoint.x, e.majorAxisEndPoint.y);
        return [{ id, layer, type: 'ellipse', c: P(e.center), rx: maj * k, ry: maj * e.axisRatio * k, rot: Math.atan2(e.majorAxisEndPoint.y, e.majorAxisEndPoint.x) / D + rot }];
      }
      case 'SPLINE': return [{ id, layer, type: 'spline', pts: (e.fitPoints?.length ? e.fitPoints : e.controlPoints ?? []).map(P), closed: !!e.closed }];
      case 'TEXT': case 'MTEXT': return [{ id, layer, type: 'text', at: P(e.startPoint ?? e.position), text: String(e.text ?? '').replace(/\\P/g, ' ').replace(/\{|\}|\\[A-Za-z][^;]*;/g, ''), height: (e.textHeight ?? e.height ?? 2.5) * k, rot: (e.rotation ?? 0) + rot }];
      case 'INSERT': {
        const blk = dxf.blocks?.[e.name];
        if (!blk) { skipped++; return []; }
        const sx = e.xScale ?? 1, r2 = (e.rotation ?? 0), c = Math.cos(r2 * D), s = Math.sin(r2 * D);
        const bp: XY = [blk.position?.x ?? 0, blk.position?.y ?? 0];
        const at = P(e.position);
        const t2 = (p: XY): XY => { const x = (p[0] - bp[0]) * sx, y = (p[1] - bp[1]) * (e.yScale ?? sx); return [at[0] + x * c - y * s, at[1] + x * s + y * c]; };
        return (blk.entities ?? []).flatMap((x: any) => conv({ ...x, layer: x.layer === '0' ? e.layer : x.layer }, t2, k * sx, rot + r2));
      }
      default: skipped++; return [];
    }
  };
  const entities = (dxf?.entities ?? []).flatMap((e: any) => conv(e));
  return { layers, entities, skipped };
}
