// Sketch editing: fillet a corner, trim a curve at its crossings, mirror about a line, offset a chain. Pure
// functions over the sketch's geometry and constraints (the solver tidies up afterwards). Each returns the new
// geometry and constraints, or a message saying why it cannot.

import type { SkCons, SkGeom } from '../shared/mech';
import type { Id } from '../shared/model';
import { ORIGIN, XAXIS, YAXIS } from './sketch';

type XY = [number, number];
type Pt = Extract<SkGeom, { type: 'point' }>;
type Line = Extract<SkGeom, { type: 'line' }>;
type Circle = Extract<SkGeom, { type: 'circle' }>;
type Arc = Extract<SkGeom, { type: 'arc' }>;
export type Edit = { geom: SkGeom[]; cons: SkCons[] } | string;

const TAU = Math.PI * 2;
const sub = (a: XY, b: XY): XY => [a[0] - b[0], a[1] - b[1]];
const add = (a: XY, b: XY): XY => [a[0] + b[0], a[1] + b[1]];
const mul = (a: XY, k: number): XY => [a[0] * k, a[1] * k];
const dot = (a: XY, b: XY) => a[0] * b[0] + a[1] * b[1];
const cross = (a: XY, b: XY) => a[0] * b[1] - a[1] * b[0];
const len = (a: XY) => Math.hypot(a[0], a[1]);
const unit = (a: XY): XY => { const l = len(a) || 1; return [a[0] / l, a[1] / l]; };
const norm = (t: number) => ((t % TAU) + TAU) % TAU;

function points(g: SkGeom[]): Map<Id, Pt> {
  return new Map(g.filter((q): q is Pt => q.type === 'point').map((q) => [q.id, q]));
}
function at(m: Map<Id, Pt>, id: Id): XY {
  if (id === ORIGIN) return [0, 0];
  const p = m.get(id);
  return p ? [p.x, p.y] : [0, 0];
}
/** Point ids each curve uses. */
function usesOf(q: SkGeom): Id[] {
  return q.type === 'line' ? [q.a, q.b] : q.type === 'circle' ? [q.c] : q.type === 'arc' ? [q.c, q.a, q.b] : q.type === 'spline' ? q.poles : [];
}
/** Drops points no curve uses any more that some curve used before (loose points the user placed stay). */
function tidy(before: SkGeom[], g: SkGeom[], cons: SkCons[]): { geom: SkGeom[]; cons: SkCons[] } {
  const usedBefore = new Set(before.flatMap(usesOf)), usedNow = new Set(g.flatMap(usesOf));
  const geom = g.filter((q) => q.type !== 'point' || !usedBefore.has(q.id) || usedNow.has(q.id));
  const alive = new Set([...geom.map((q) => q.id), ORIGIN, XAXIS, YAXIS]);
  return { geom, cons: cons.filter((c) => c.refs.every((r) => alive.has(r))) };
}
/** Start angle and counter-clockwise sweep of an arc. */
function arcSpan(m: Map<Id, Pt>, a: Arc): { a0: number; sweep: number; c: XY } {
  const c = at(m, a.c), pa = at(m, a.a), pb = at(m, a.b);
  const a0 = Math.atan2(pa[1] - c[1], pa[0] - c[0]);
  let sweep = norm(Math.atan2(pb[1] - c[1], pb[0] - c[0]) - a0);
  if (sweep < 1e-9) sweep = TAU;
  return { a0, sweep, c };
}

// ---------------------------------------------------------------- fillet

/** Rounds the corner where two lines meet at a point, with an arc of radius r tangent to both. The corner stays
 *  as a construction point where the lines would meet (a virtual sharp), so dimensions to it, and the lines'
 *  lengths, keep measuring to the corner. */
export function filletCorner(geom: SkGeom[], cons: SkCons[], corner: Id, r: number, newId: (p: string) => Id): Edit {
  if (!(r > 0)) return 'The radius must be more than zero';
  const lines = geom.filter((q): q is Line => q.type === 'line' && (q.a === corner || q.b === corner));
  const others = geom.filter((q) => q.type !== 'line' && q.type !== 'point' && usesOf(q).includes(corner));
  if (lines.length !== 2 || others.length) return 'Pick a corner where two lines meet';
  const m = points(geom), v = at(m, corner);
  const far = lines.map((l) => at(m, l.a === corner ? l.b : l.a));
  const u1 = unit(sub(far[0], v)), u2 = unit(sub(far[1], v));
  const phi = Math.acos(Math.max(-1, Math.min(1, dot(u1, u2))));
  if (phi < 1e-3 || phi > Math.PI - 1e-3) return 'The lines are in line: there is no corner to round';
  const t = r / Math.tan(phi / 2);
  if (t > len(sub(far[0], v)) + 1e-9 || t > len(sub(far[1], v)) + 1e-9) return 'The radius is too big for these lines';
  const t1 = add(v, mul(u1, t)), t2 = add(v, mul(u2, t));
  const c = add(v, mul(unit(add(u1, u2)), r / Math.sin(phi / 2)));
  const p1: Pt = { id: newId('P'), type: 'point', x: t1[0], y: t1[1] }, p2: Pt = { id: newId('P'), type: 'point', x: t2[0], y: t2[1] };
  const pc: Pt = { id: newId('P'), type: 'point', x: c[0], y: c[1] };
  // Counter-clockwise from a to b: the short way round.
  const ccw = cross(sub(t1, c), sub(t2, c)) > 0;
  const arc: Arc = { id: newId('A'), type: 'arc', c: pc.id, a: ccw ? p1.id : p2.id, b: ccw ? p2.id : p1.id, r };
  const ends = new Map([[lines[0].id, p1.id], [lines[1].id, p2.id]]);
  const g = geom.map((q) => (q.type === 'line' && ends.has(q.id) ? (q.a === corner ? { ...q, a: ends.get(q.id)! } : { ...q, b: ends.get(q.id)! }) : q.id === corner ? { ...q, construction: true } as SkGeom : q));
  g.push(p1, p2, pc, arc);
  // A line's length (and its horizontal or vertical extent) still runs to the corner.
  const k = cons.map((x) => {
    const l = lines.find((y) => x.refs.length === 1 && x.refs[0] === y.id);
    return l && (x.type === 'distance' || x.type === 'hdistance' || x.type === 'vdistance') ? { ...x, refs: [l.a, l.b] } : x;
  });
  k.push(
    { id: newId('C'), type: 'pointOn', refs: [corner, lines[0].id] },
    { id: newId('C'), type: 'pointOn', refs: [corner, lines[1].id] },
    { id: newId('C'), type: 'tangent', refs: [lines[0].id, arc.id] },
    { id: newId('C'), type: 'tangent', refs: [lines[1].id, arc.id] },
    { id: newId('C'), type: 'radius', refs: [arc.id], value: String(+r.toFixed(4)), at: [c[0], c[1]] },
  );
  return { geom: g, cons: k };
}

// ---------------------------------------------------------------- crossings

/** Where a curve crosses the others: on a line, its parameter (0…1); on a circle or arc, the angle. */
interface Hit { s: number; p: XY; other: Id; point?: Id }

function lineLine(a: XY, b: XY, c: XY, d: XY): [number, number] | null {
  const r = sub(b, a), s = sub(d, c), den = cross(r, s);
  if (Math.abs(den) < 1e-12) return null;
  const t = cross(sub(c, a), s) / den, u = cross(sub(c, a), r) / den;
  return [t, u];
}
function lineCircle(a: XY, b: XY, c: XY, rad: number): number[] {
  const d = sub(b, a), f = sub(a, c);
  const A = dot(d, d), B = 2 * dot(f, d), C = dot(f, f) - rad * rad;
  const disc = B * B - 4 * A * C;
  if (A < 1e-18 || disc < 0) return [];
  const q = Math.sqrt(disc);
  return disc < 1e-12 ? [-B / (2 * A)] : [(-B - q) / (2 * A), (-B + q) / (2 * A)];
}
function circleCircle(c1: XY, r1: number, c2: XY, r2: number): XY[] {
  const d = len(sub(c2, c1));
  if (d < 1e-12 || d > r1 + r2 + 1e-9 || d < Math.abs(r1 - r2) - 1e-9) return [];
  const a = (r1 * r1 - r2 * r2 + d * d) / (2 * d), h = Math.sqrt(Math.max(0, r1 * r1 - a * a));
  const u = unit(sub(c2, c1)), m = add(c1, mul(u, a));
  return h < 1e-9 ? [m] : [add(m, [-u[1] * h, u[0] * h]), add(m, [u[1] * h, -u[0] * h])];
}
/** Whether an angle lies on an arc (with a little slack at its ends). */
function onSpan(t: number, a0: number, sweep: number, eps = 1e-9) {
  const rel = norm(t - a0);
  return rel <= sweep + eps || rel >= TAU - eps;
}

/** Every crossing of `target` with the other curves (lines, circles, arcs), as positions along it. */
function crossings(geom: SkGeom[], target: SkGeom): Hit[] {
  const m = points(geom), out: Hit[] = [];
  const shapeOf = (q: SkGeom) => {
    if (q.type === 'line') return { kind: 'line' as const, a: at(m, q.a), b: at(m, q.b) };
    if (q.type === 'circle') return { kind: 'circle' as const, c: at(m, q.c), r: q.r, a0: 0, sweep: TAU };
    if (q.type === 'arc') { const s = arcSpan(m, q); return { kind: 'circle' as const, c: s.c, r: q.r, a0: s.a0, sweep: s.sweep }; }
    return null;
  };
  const T = shapeOf(target);
  if (!T) return out;
  const paramOf = (p: XY): number => (T.kind === 'line' ? dot(sub(p, T.a), sub(T.b, T.a)) / (dot(sub(T.b, T.a), sub(T.b, T.a)) || 1) : norm(Math.atan2(p[1] - T.c[1], p[0] - T.c[0]) - T.a0));
  const onT = (p: XY) => (T.kind === 'line' ? ((s) => s >= -1e-9 && s <= 1 + 1e-9)(paramOf(p)) : onSpan(Math.atan2(p[1] - T.c[1], p[0] - T.c[0]), T.a0, T.sweep));
  for (const q of geom) {
    if (q.id === target.id || q.type === 'point' || q.type === 'spline') continue;
    const O = shapeOf(q);
    if (!O) continue;
    const onO = (p: XY) => (O.kind === 'line' ? ((s) => s >= -1e-9 && s <= 1 + 1e-9)(dot(sub(p, O.a), sub(O.b, O.a)) / (dot(sub(O.b, O.a), sub(O.b, O.a)) || 1)) : onSpan(Math.atan2(p[1] - O.c[1], p[0] - O.c[0]), O.a0, O.sweep));
    let ps: XY[] = [];
    if (T.kind === 'line' && O.kind === 'line') {
      const r = lineLine(T.a, T.b, O.a, O.b);
      if (r) ps = [add(T.a, mul(sub(T.b, T.a), r[0]))];
    } else if (T.kind === 'line' && O.kind === 'circle') ps = lineCircle(T.a, T.b, O.c, O.r).map((t) => add(T.a, mul(sub(T.b, T.a), t)));
    else if (T.kind === 'circle' && O.kind === 'line') ps = lineCircle(O.a, O.b, T.c, T.r).map((t) => add(O.a, mul(sub(O.b, O.a), t)));
    else if (T.kind === 'circle' && O.kind === 'circle') ps = circleCircle(T.c, T.r, O.c, O.r);
    // A crossing at a point both curves share keeps that point.
    const shared = usesOf(q).filter((id) => usesOf(target).includes(id) && id !== (target.type === 'arc' || target.type === 'circle' ? target.c : ''));
    for (const p of ps) {
      if (!onT(p) || !onO(p)) continue;
      const point = shared.find((id) => len(sub(at(m, id), p)) < 1e-6);
      out.push({ s: paramOf(p), p, other: q.id, point });
    }
  }
  return out;
}

// ---------------------------------------------------------------- trim

/** Removes the piece of a curve between the crossings on either side of where it was picked. A curve that
 *  crosses nothing is deleted. */
export function trimAt(geom: SkGeom[], cons: SkCons[], curve: Id, pick: XY, newId: (p: string) => Id): Edit {
  const target = geom.find((q) => q.id === curve);
  if (!target || (target.type !== 'line' && target.type !== 'circle' && target.type !== 'arc')) return 'Pick a line, circle or arc to trim';
  const m = points(geom);
  const hits = crossings(geom, target);
  const g = [...geom], k = [...cons];
  const pointFor = (h: Hit): Id => {
    if (h.point) return h.point;
    const p: Pt = { id: newId('P'), type: 'point', x: h.p[0], y: h.p[1] };
    g.push(p);
    k.push({ id: newId('C'), type: 'pointOn', refs: [p.id, h.other] });
    return p.id;
  };
  const remove = () => tidy(geom, g.filter((q) => q.id !== curve), k.filter((c) => !c.refs.includes(curve)));
  const replace = (q: SkGeom) => { const i = g.findIndex((x) => x.id === curve); g[i] = q; };
  if (target.type === 'line') {
    const a = at(m, target.a), b = at(m, target.b), d = sub(b, a);
    const sp = dot(sub(pick, a), d) / (dot(d, d) || 1);
    const inner = hits.filter((h) => h.s > 1e-7 && h.s < 1 - 1e-7);
    const lo = inner.filter((h) => h.s < sp).sort((x, y) => y.s - x.s)[0], hi = inner.filter((h) => h.s > sp).sort((x, y) => x.s - y.s)[0];
    if (!lo && !hi) return remove();
    if (!lo) replace({ ...target, a: pointFor(hi!) });
    else if (!hi) replace({ ...target, b: pointFor(lo) });
    else {
      // The middle goes: two lines, the second keeping the first's direction constraints.
      const p1 = pointFor(lo), p2 = pointFor(hi);
      const second: Line = { ...target, id: newId('L'), a: p2 };
      replace({ ...target, b: p1 });
      g.push(second);
      for (const c of cons) if (c.refs.includes(curve) && (c.type === 'horizontal' || c.type === 'vertical' || c.type === 'parallel' || c.type === 'perpendicular')) k.push({ ...c, id: newId('C'), refs: c.refs.map((r) => (r === curve ? second.id : r)) });
      k.push({ id: newId('C'), type: 'parallel', refs: [curve, second.id] }, { id: newId('C'), type: 'pointOn', refs: [p2, curve] });
    }
    return tidy(geom, g, k);
  }
  if (target.type === 'circle') {
    const c = at(m, target.c);
    const sp = norm(Math.atan2(pick[1] - c[1], pick[0] - c[0]));
    const hs = [...new Map(hits.map((h) => [h.s.toFixed(9), h])).values()].sort((x, y) => x.s - y.s);
    if (hs.length < 2) return remove();
    // The crossings either side of the pick (round the circle).
    const after = hs.find((h) => h.s > sp) ?? hs[0], before = [...hs].reverse().find((h) => h.s < sp) ?? hs[hs.length - 1];
    // What stays runs counter-clockwise from the crossing after the pick round to the one before it.
    replace({ id: target.id, type: 'arc', c: target.c, a: pointFor(after), b: pointFor(before), r: target.r, ...(target.construction ? { construction: true } : {}) });
    return tidy(geom, g, k);
  }
  const span = arcSpan(m, target);
  const sp = norm(Math.atan2(pick[1] - span.c[1], pick[0] - span.c[0]) - span.a0);
  const inner = hits.filter((h) => h.s > 1e-7 && h.s < span.sweep - 1e-7);
  const lo = inner.filter((h) => h.s < sp).sort((x, y) => y.s - x.s)[0], hi = inner.filter((h) => h.s > sp).sort((x, y) => x.s - y.s)[0];
  if (!lo && !hi) return remove();
  if (!lo) replace({ ...target, a: pointFor(hi!) });
  else if (!hi) replace({ ...target, b: pointFor(lo) });
  else {
    const p1 = pointFor(lo), p2 = pointFor(hi);
    const second: Arc = { ...target, id: newId('A'), a: p2 };
    replace({ ...target, b: p1 });
    g.push(second);
    k.push({ id: newId('C'), type: 'equal', refs: [curve, second.id] });
  }
  return tidy(geom, g, k);
}

// ---------------------------------------------------------------- mirror

/** Copies the chosen curves mirrored about a line (or an axis), each point tied to its mirror image. Points on
 *  the line are shared. */
export function mirrorGeom(geom: SkGeom[], cons: SkCons[], sel: Id[], axis: Id, newId: (p: string) => Id): Edit {
  const m = points(geom);
  let a: XY, b: XY;
  if (axis === XAXIS) [a, b] = [[0, 0], [1, 0]];
  else if (axis === YAXIS) [a, b] = [[0, 0], [0, 1]];
  else {
    const l = geom.find((q): q is Line => q.id === axis && q.type === 'line');
    if (!l) return 'Choose the line to mirror about (select it last)';
    [a, b] = [at(m, l.a), at(m, l.b)];
  }
  const u = unit(sub(b, a));
  const reflect = (p: XY): XY => { const d = sub(p, a), along = mul(u, dot(d, u)); return add(a, sub(mul(along, 2), d)); };
  const curves = geom.filter((q) => sel.includes(q.id) && q.id !== axis && q.type !== 'point');
  const loose = geom.filter((q): q is Pt => sel.includes(q.id) && q.type === 'point');
  if (!curves.length && !loose.length) return 'Select what to mirror, then the line to mirror about';
  const g = [...geom], k = [...cons];
  const twin = new Map<Id, Id>();
  const twinOf = (id: Id): Id => {
    if (id === ORIGIN) return id;
    const got = twin.get(id);
    if (got) return got;
    const p = at(m, id), q = reflect(p);
    if (len(sub(p, q)) < 1e-7) { twin.set(id, id); return id; }
    const n: Pt = { id: newId('P'), type: 'point', x: q[0], y: q[1] };
    g.push(n);
    twin.set(id, n.id);
    k.push({ id: newId('C'), type: 'symmetric', refs: [id, n.id, axis] });
    return n.id;
  };
  for (const p of loose) twinOf(p.id);
  for (const q of curves) {
    const id = newId(q.type === 'line' ? 'L' : q.type === 'circle' ? 'K' : q.type === 'arc' ? 'A' : 'S');
    const cons1 = q.construction ? { construction: true } : {};
    if (q.type === 'line') g.push({ id, type: 'line', a: twinOf(q.a), b: twinOf(q.b), ...cons1 });
    else if (q.type === 'circle') { g.push({ id, type: 'circle', c: twinOf(q.c), r: q.r, ...cons1 }); k.push({ id: newId('C'), type: 'equal', refs: [q.id, id] }); }
    // Mirroring turns a counter-clockwise arc round: its ends swap.
    else if (q.type === 'arc') { g.push({ id, type: 'arc', c: twinOf(q.c), a: twinOf(q.b), b: twinOf(q.a), r: q.r, ...cons1 }); k.push({ id: newId('C'), type: 'equal', refs: [q.id, id] }); }
    else if (q.type === 'spline') g.push({ id, type: 'spline', poles: q.poles.map(twinOf), ...cons1 });
  }
  return { geom: g, cons: k };
}

// ---------------------------------------------------------------- offset

/** Copies the chosen lines and arcs (a chain, open or closed) at a distance: a closed loop grows by a positive
 *  distance and shrinks by a negative one; an open chain goes to the right of its direction (negative: the left).
 *  Corners between lines meet; circles grow by the distance; arcs share their centres. */
export function offsetGeom(geom: SkGeom[], cons: SkCons[], sel: Id[], dist: number, newId: (p: string) => Id): Edit {
  if (!dist) return 'The distance must not be zero';
  const m = points(geom);
  const chosen = geom.filter((q) => sel.includes(q.id) && (q.type === 'line' || q.type === 'circle' || q.type === 'arc')) as (Line | Circle | Arc)[];
  if (!chosen.length) return 'Select lines, arcs or circles to offset';
  const g = [...geom], k = [...cons];
  // Circles: concentric, bigger by the distance.
  for (const c of chosen.filter((q): q is Circle => q.type === 'circle')) {
    if (c.r + dist <= 0) return 'The offset would turn a circle inside out';
    g.push({ id: newId('K'), type: 'circle', c: c.c, r: c.r + dist });
  }
  // Lines and arcs: walk them as a chain, each oriented to follow the one before.
  const rest = chosen.filter((q): q is Line | Arc => q.type !== 'circle');
  if (!rest.length) return { geom: g, cons: k };
  type Piece = { q: Line | Arc; s: Id; e: Id };
  const pieces: Piece[] = rest.map((q) => ({ q, s: q.a, e: q.b }));
  const chain: Piece[] = [pieces.shift()!];
  while (pieces.length) {
    const tail = chain[chain.length - 1].e, head = chain[0].s;
    let i = pieces.findIndex((p) => p.s === tail || p.e === tail);
    if (i >= 0) { const p = pieces.splice(i, 1)[0]; chain.push(p.s === tail ? p : { ...p, s: p.e, e: p.s }); continue; }
    i = pieces.findIndex((p) => p.e === head || p.s === head);
    if (i >= 0) { const p = pieces.splice(i, 1)[0]; chain.unshift(p.e === head ? p : { ...p, s: p.e, e: p.s }); continue; }
    return 'Select one connected chain of lines and arcs (or circles)';
  }
  const closed = chain.length > 1 && chain[chain.length - 1].e === chain[0].s;
  // The right of a counter-clockwise loop is its outside: walked clockwise, the sides swap.
  if (closed && chain.reduce((a, { s, e }) => a + cross(at(m, s), at(m, e)), 0) < 0) dist = -dist;
  // Offset of each piece as its two end positions (lines move sideways; arcs change radius).
  const off = chain.map(({ q, s, e }) => {
    const ps = at(m, s), pe = at(m, e);
    if (q.type === 'line') { const n = unit([pe[1] - ps[1], -(pe[0] - ps[0])]); return { q, line: true as const, a: add(ps, mul(n, dist)), b: add(pe, mul(n, dist)), r: 0, c: [0, 0] as XY }; }
    const c = at(m, q.c);
    // Walking an arc counter-clockwise (s is its start) its right is away from the centre: the radius grows.
    const forward = s === q.a, r = q.r + (forward ? dist : -dist);
    if (r <= 0) return null;
    const rad = (p: XY) => add(c, mul(unit(sub(p, c)), r));
    return { q, line: false as const, a: rad(ps), b: rad(pe), r, c };
  });
  if (off.some((o) => !o)) return 'The offset would turn an arc inside out';
  const o = off as NonNullable<(typeof off)[number]>[];
  // Corners: where neighbouring offsets meet (lines cross; tangent joins already meet).
  const n = o.length;
  const join = (i: number): XY => {
    const A = o[i], B = o[(i + 1) % n];
    if (len(sub(A.b, B.a)) < 1e-7) return A.b;
    if (A.line && B.line) {
      const r = lineLine(A.a, A.b, B.a, B.b);
      if (r) return add(A.a, mul(sub(A.b, A.a), r[0]));
    } else {
      const L = A.line ? A : B.line ? B : null, C = A.line ? B : A;
      if (L) {
        const ts = lineCircle(L.a, L.b, C.c, C.r).map((t) => add(L.a, mul(sub(L.b, L.a), t)));
        const near = A.b;
        if (ts.length) return ts.sort((x, y) => len(sub(x, near)) - len(sub(y, near)))[0];
      } else {
        const ps = circleCircle(A.c, A.r, B.c, B.r);
        if (ps.length) return ps.sort((x, y) => len(sub(x, A.b)) - len(sub(y, A.b)))[0];
      }
    }
    return mul(add(A.b, B.a), 0.5);
  };
  const mk = (p: XY): Id => { const q: Pt = { id: newId('P'), type: 'point', x: p[0], y: p[1] }; g.push(q); return q.id; };
  const corners: Id[] = [];
  for (let i = 0; i < n - (closed ? 0 : 1); i++) corners.push(mk(join(i)));
  const startId = closed ? corners[n - 1] : mk(o[0].a), endId = closed ? corners[n - 1] : mk(o[n - 1].b);
  o.forEach((p, i) => {
    const s = i === 0 ? startId : corners[i - 1], e = i === n - 1 ? endId : corners[i];
    const src = chain[i];
    if (p.line) {
      const id = newId('L');
      g.push({ id, type: 'line', a: s, b: e });
      k.push({ id: newId('C'), type: 'parallel', refs: [src.q.id, id] });
    } else {
      const arc = src.q as Arc, forward = src.s === arc.a;
      const id = newId('A');
      g.push({ id, type: 'arc', c: arc.c, a: forward ? s : e, b: forward ? e : s, r: p.r });
    }
  });
  // The distance, as a dimension on the first piece (lines: between the two; arcs: their radius).
  const first = chain[0].q, made = g[g.length - n];
  if (first.type === 'line') k.push({ id: newId('C'), type: 'distance', refs: [first.a, made.id], value: String(+Math.abs(dist).toFixed(4)) });
  return { geom: g, cons: k };
}
