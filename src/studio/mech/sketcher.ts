// Editing a sketch: drawing tools (lines, rectangles, circles, arcs, points, splines, polygons, slots), picking and
// dragging (the solver keeps the constraints while points move), constraints from the selection, dimensions.
// Coordinates are the sketch plane's (mm); `tol` is how far a pointer may be from something to touch it.

import { signal, computed } from '@preact/signals';
import { newId } from '../../shared/model';
import type { SkGeom, SkCons, SkConsType, Feature, MechPart } from '../../shared/mech';
import { solve, measure, regions, loadSolver, solverReady, ORIGIN, XAXIS, YAXIS, type SolveOut } from '../../mech/sketch';
import { filletCorner, trimAt, mirrorGeom, offsetGeom, type Edit } from '../../mech/sketch-edit';
import { paramValues, length, angle } from '../../mech/expr';
import { STD_FRAMES, offsetFrame, faceFrame, type Frame } from '../../mech/frames';
import { part, editSketch, change, result, status, viewRev } from './state';
import gcsWasm from '@salusoft89/planegcs/dist/planegcs_dist/planegcs.wasm?url';

type SketchF = Extract<Feature, { type: 'sketch' }>;
type Pt = Extract<SkGeom, { type: 'point' }>;
type XY = [number, number];

export type SkTool = 'select' | 'line' | 'rect' | 'crect' | 'circle' | 'arc' | 'point' | 'spline' | 'polygon' | 'slot' | 'dimension' | 'fillet' | 'trim';
export const skTool = signal<SkTool>('select');
export const skSel = signal<string[]>([]);
export const skHover = signal<string | null>(null);
export const skSolved = signal<SolveOut | null>(null);
/** The rubber band of the tool in use: points placed so far and where the pointer is. */
export const skDraft = signal<{ pts: XY[]; at: XY | null } | null>(null);
/** The dimension whose value is being typed (its id), next to the pointer. */
export const dimEdit = signal<{ id: string; x: number; y: number } | null>(null);
export const polygonSides = signal(6);
/** Sketch fillet radius, offset distance and the mirror line (the last selected line, or an axis). */
export const filletRadius = signal(5);
export const offsetDistance = signal(5);
export const mirrorAbout = signal<'line' | 'X' | 'Y'>('line');
/** Snap marks to show (a point the pointer is on, and H/V hints). */
export const skSnap = signal<{ at: XY; kind: 'point' | 'curve' | 'origin' } | null>(null);

export function loadSketchSolver() {
  return loadSolver(gcsWasm);
}

export const sketch = computed<SketchF | null>(() => {
  const p = part.value, id = editSketch.value;
  if (!p || !id) return null;
  const f = p.features.find((x) => x.id === id);
  return f?.type === 'sketch' ? f : null;
});

/** The sketch's plane frame: as built, or worked out here for main planes and faces. */
export function sketchFrame(f: SketchF | null = sketch.value): Frame {
  if (!f) return STD_FRAMES.XY;
  const built = result.value?.sketches.find((s) => s.id === f.id);
  if (built) return built.frame;
  const pl = f.plane;
  const vars = paramValues(part.value?.params ?? [], part.value?.unit ?? 'mm').vars;
  const off = (e?: string) => { try { return e ? length(e, vars, part.value?.unit ?? 'mm') : 0; } catch { return 0; } };
  if (pl.kind === 'std') return offsetFrame(STD_FRAMES[pl.name], off(pl.offset));
  if (pl.kind === 'face') return offsetFrame(faceFrame(pl.face.at, pl.face.dir ?? [0, 0, 1]), off(pl.offset));
  const cp = result.value?.planes.find((q) => q.id === pl.feature);
  return cp?.frame ?? STD_FRAMES.XY;
}

/** Dimension values (mm, degrees) from their expressions; bad ones are left out (and reported). */
export function dimValues(p: MechPart, cons: SkCons[]): { values: Record<string, number>; errors: Record<string, string> } {
  const { vars } = paramValues(p.params, p.unit);
  const values: Record<string, number> = {}, errors: Record<string, string> = {};
  for (const c of cons) {
    if (c.value === undefined || c.driven) continue;
    try {
      values[c.id] = c.type === 'angle' ? angle(c.value, vars, p.unit) : length(c.value, vars, p.unit);
    } catch (e) {
      errors[c.id] = (e as Error).message;
    }
  }
  return { values, errors };
}

/** Solves and saves the sketch (geometry and constraints). */
export function commit(geom: SkGeom[], cons: SkCons[], coalesce = '') {
  const p = part.value, f = sketch.value;
  if (!p || !f) return;
  let out = geom;
  if (solverReady()) {
    const { values, errors } = dimValues(p, cons);
    const s = solve(geom, cons, values);
    skSolved.value = s;
    if (s.ok) out = s.geom;
    const errs = Object.values(errors);
    status.value = errs.length ? `Dimension: ${errs[0]}` : !s.ok ? 'The constraints cannot all be met' : s.conflicting.length ? 'Some constraints contradict each other' : s.redundant.length ? 'Some constraints are not needed' : s.dof === 0 ? 'Fully constrained' : `${s.dof} degree${s.dof > 1 ? 's' : ''} of freedom left`;
  }
  change<MechPart>((d) => {
    const ff = d.features.find((x) => x.id === f.id);
    if (ff?.type !== 'sketch') return;
    ff.geom = out;
    ff.cons = cons;
  }, coalesce);
  viewRev.value++;
}

// ---------------------------------------------------------------- geometry helpers

const pts = (g: SkGeom[]) => new Map(g.filter((q) => q.type === 'point').map((q) => [q.id, q as Pt]));
const P = (m: Map<string, Pt>, id: string): XY => (id === ORIGIN ? [0, 0] : ((p) => (p ? [p.x, p.y] : [0, 0]))(m.get(id)) as XY);
const dist = (a: XY, b: XY) => Math.hypot(a[0] - b[0], a[1] - b[1]);
function distSeg(p: XY, a: XY, b: XY) {
  const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy || 1;
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2));
  return dist(p, [a[0] + dx * t, a[1] + dy * t]);
}
function onArc(p: XY, c: XY, r: number, a: XY, b: XY) {
  const a0 = Math.atan2(a[1] - c[1], a[0] - c[0]), a1 = Math.atan2(b[1] - c[1], b[0] - c[0]);
  let t = Math.atan2(p[1] - c[1], p[0] - c[0]);
  let sweep = a1 - a0;
  while (sweep <= 0) sweep += 2 * Math.PI;
  let rel = t - a0;
  while (rel < 0) rel += 2 * Math.PI;
  return rel <= sweep ? Math.abs(dist(p, c) - r) : Math.min(dist(p, a), dist(p, b));
}

/** What is under a sketch point: a point first, then curves, then dimension labels. */
export function hitSketch(at: XY, tol: number, opts: { pointsOnly?: boolean; exclude?: Set<string> } = {}): string | null {
  const f = sketch.value;
  if (!f) return null;
  const m = pts(f.geom);
  let best: { id: string; d: number } | null = null;
  for (const q of f.geom) {
    if (q.type !== 'point' || opts.exclude?.has(q.id)) continue;
    const d = dist(at, [q.x, q.y]);
    if (d < tol && (!best || d < best.d)) best = { id: q.id, d };
  }
  if (best || opts.pointsOnly) return best?.id ?? null;
  for (const q of f.geom) {
    if (opts.exclude?.has(q.id)) continue;
    let d = Infinity;
    if (q.type === 'line') d = distSeg(at, P(m, q.a), P(m, q.b));
    else if (q.type === 'circle') d = Math.abs(dist(at, P(m, q.c)) - q.r);
    else if (q.type === 'arc') d = onArc(at, P(m, q.c), q.r, P(m, q.a), P(m, q.b));
    else if (q.type === 'spline') {
      const ps = q.poles.map((id) => P(m, id));
      for (let i = 0; i + 1 < ps.length; i++) d = Math.min(d, distSeg(at, ps[i], ps[i + 1]));
    }
    if (d < tol && (!best || d < best.d)) best = { id: q.id, d };
  }
  if (best) return best.id;
  for (const c of f.cons) {
    const lp = dimLabel(c, f.geom);
    if (lp && dist(at, lp) < tol * 2.5) return c.id;
  }
  // The sketch's own origin and axes.
  if (dist(at, [0, 0]) < tol) return ORIGIN;
  return null;
}

/** Where a dimension's label sits (sketch coordinates). */
export function dimLabel(c: SkCons, geom: SkGeom[]): XY | null {
  if (c.value === undefined && !c.driven) return null;
  const m = pts(geom);
  const g = new Map(geom.map((q) => [q.id, q]));
  const [r0, r1] = c.refs;
  const anchor = (): XY | null => {
    const q0 = g.get(r0);
    if (c.type === 'radius' || c.type === 'diameter') {
      if (q0?.type === 'circle' || q0?.type === 'arc') { const cc = P(m, q0.c); return [cc[0] + q0.r * 0.7071, cc[1] + q0.r * 0.7071]; }
      return null;
    }
    if (q0?.type === 'line' && r1 === undefined) { const a = P(m, q0.a), b = P(m, q0.b); return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]; }
    const at = (id: string | undefined): XY | null => {
      if (id === undefined) return [0, 0];
      const q = g.get(id);
      if (id === ORIGIN || q?.type === 'point') return P(m, id);
      if (q?.type === 'line') { const a = P(m, q.a), b = P(m, q.b); return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]; }
      if (q?.type === 'circle' || q?.type === 'arc') return P(m, q.c);
      return null;
    };
    const a = at(r0), b = at(r1);
    return a && b ? [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] : a;
  };
  const a = anchor();
  return a ? [a[0] + (c.at?.[0] ?? 0), a[1] + (c.at?.[1] ?? 0)] : null;
}

// ---------------------------------------------------------------- editing

const newPoint = (x: number, y: number, construction = false): Pt => ({ id: newId('P'), type: 'point', x, y, ...(construction ? { construction: true } : {}) });
const cons = (type: SkConsType, refs: string[], value?: string): SkCons => ({ id: newId('C'), type, refs, ...(value !== undefined ? { value } : {}) });

/** A point to start or end a curve at: an existing point under the pointer, or a new one (on a curve or at the
 *  origin, with a constraint to keep it there). */
function pointAt(at: XY, tol: number, g: SkGeom[], c: SkCons[]): { id: string; created?: Pt } {
  const hit = hitSketch(at, tol);
  const f = sketch.value!;
  const q = hit ? f.geom.find((x) => x.id === hit) : undefined;
  if (q?.type === 'point') return { id: q.id };
  const p = newPoint(at[0], at[1]);
  if (hit === ORIGIN) {
    p.x = 0; p.y = 0;
    c.push(cons('coincident', [p.id, ORIGIN]));
  } else if (q && (q.type === 'line' || q.type === 'circle' || q.type === 'arc')) c.push(cons('pointOn', [p.id, q.id]));
  g.push(p);
  return { id: p.id, created: p };
}

/** Horizontal or vertical when nearly so (within 3°). */
function hv(a: XY, b: XY, lineId: string, c: SkCons[]) {
  const ang = Math.abs((Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI);
  if (Math.min(ang, 180 - ang) < 3) c.push(cons('horizontal', [lineId]));
  else if (Math.abs(ang - 90) < 3) c.push(cons('vertical', [lineId]));
}

let lineChain: { from: string; first: string } | null = null;
let drag: { ids: string[]; start: XY; orig: Map<string, XY>; moved: boolean; box?: boolean } | null = null;

export function cancelTool() {
  skDraft.value = null;
  lineChain = null;
  skSnap.value = null;
}

/** Pointer events from the view, in sketch coordinates. */
export function sketchPointer(kind: 'down' | 'move' | 'up' | 'dbl', at: XY, tol: number, e: { shift?: boolean; button?: number }) {
  const f = sketch.value, p = part.value;
  if (!f || !p) return;
  const tool = skTool.value;
  if (kind === 'move') {
    const hit = hitSketch(at, tol);
    skHover.value = hit;
    const q = hit ? f.geom.find((x) => x.id === hit) : null;
    skSnap.value = tool !== 'select' && tool !== 'dimension' && hit ? { at: q?.type === 'point' ? [q.x, q.y] : hit === ORIGIN ? [0, 0] : at, kind: q?.type === 'point' ? 'point' : hit === ORIGIN ? 'origin' : 'curve' } : null;
    if (skDraft.value) skDraft.value = { ...skDraft.value, at: skSnap.value?.kind === 'curve' || !skSnap.value ? at : skSnap.value.at };
    if (drag && tool === 'select') dragMove(at);
    return;
  }
  if (kind === 'up') {
    if (drag) dragEnd(at, e);
    return;
  }
  if (kind === 'dbl') {
    const hit = hitSketch(at, tol);
    const c = hit ? f.cons.find((x) => x.id === hit) : null;
    if (c && c.value !== undefined) dimEdit.value = { id: c.id, x: at[0], y: at[1] };
    if (tool === 'spline') finishSpline();
    return;
  }
  // down
  if (e.button === 2) {
    cancelTool();
    return;
  }
  const g = [...f.geom], c = [...f.cons];
  const snapAt = (): XY => (skSnap.value && skSnap.value.kind !== 'curve' ? skSnap.value.at : at);
  switch (tool) {
    case 'select': {
      const hit = hitSketch(at, tol);
      if (hit && hit !== ORIGIN) {
        skSel.value = e.shift ? (skSel.value.includes(hit) ? skSel.value.filter((x) => x !== hit) : [...skSel.value, hit]) : skSel.value.includes(hit) ? skSel.value : [hit];
        const q = f.geom.find((x) => x.id === hit);
        if (q) dragStart(q, at);
      } else {
        if (!e.shift) skSel.value = [];
        drag = { ids: [], start: at, orig: new Map(), moved: false, box: true };
        skDraft.value = { pts: [at], at };
      }
      return;
    }
    case 'point': {
      const pp = pointAt(at, tol, g, c);
      if (!pp.created) return;
      commit(g, c);
      return;
    }
    case 'line': {
      const pp = pointAt(snapAt(), tol, g, c);
      if (!lineChain) {
        lineChain = { from: pp.id, first: pp.id };
        if (pp.created) commit(g, c, 'sk-draw');
        skDraft.value = { pts: [P(pts(g), pp.id)], at };
        return;
      }
      if (pp.id === lineChain.from) return;
      const m = pts(g);
      const l: SkGeom = { id: newId('L'), type: 'line', a: lineChain.from, b: pp.id };
      g.push(l);
      hv(P(m, lineChain.from), P(m, pp.id), l.id, c);
      commit(g, c);
      if (pp.id === lineChain.first || !pp.created) {
        cancelTool();
        return;
      }
      lineChain.from = pp.id;
      skDraft.value = { pts: [P(pts(g), pp.id)], at };
      return;
    }
    case 'rect': case 'crect': case 'circle': case 'polygon': {
      const d = skDraft.value;
      if (!d) {
        skDraft.value = { pts: [snapAt()], at };
        return;
      }
      const a = d.pts[0], b = snapAt();
      if (dist(a, b) < 1e-6) return;
      if (tool === 'circle') {
        const cp = pointAt(a, tol, g, c);
        g.push({ id: newId('K'), type: 'circle', c: cp.id, r: dist(a, b) });
      } else if (tool === 'polygon') addPolygon(g, c, a, b, polygonSides.value, tol);
      else addRect(g, c, tool === 'crect' ? [2 * a[0] - b[0], 2 * a[1] - b[1]] : a, b, tool === 'crect' ? a : null, tol);
      commit(g, c);
      skDraft.value = null;
      return;
    }
    case 'arc': case 'slot': {
      const d = skDraft.value;
      if (!d) { skDraft.value = { pts: [snapAt()], at }; return; }
      if (d.pts.length === 1) { skDraft.value = { pts: [...d.pts, snapAt()], at }; return; }
      const [a, b] = d.pts, m = snapAt();
      if (tool === 'arc') addArc(g, c, a, b, m, tol);
      else addSlot(g, c, a, b, m);
      commit(g, c);
      skDraft.value = null;
      return;
    }
    case 'spline': {
      const d = skDraft.value;
      skDraft.value = { pts: [...(d?.pts ?? []), snapAt()], at };
      return;
    }
    case 'dimension':
      dimensionClick(at, tol);
      return;
    case 'fillet': {
      const hit = hitSketch(at, tol * 1.5, { pointsOnly: true });
      if (!hit) { status.value = 'Fillet: click a corner where two lines meet'; return; }
      applyEdit(filletCorner(f.geom, f.cons, hit, filletRadius.value, newId), 'Fillet');
      return;
    }
    case 'trim': {
      const hit = hitSketch(at, tol);
      const q = hit ? f.geom.find((x) => x.id === hit) : null;
      if (!q || q.type === 'point') { status.value = 'Trim: click the piece of a curve to remove'; return; }
      applyEdit(trimAt(f.geom, f.cons, q.id, at, newId), 'Trim');
      return;
    }
  }
}

/** Saves the result of a sketch edit, or says why it could not be done. */
function applyEdit(r: Edit, what: string): boolean {
  if (typeof r === 'string') { status.value = `${what}: ${r}`; return false; }
  skSel.value = skSel.value.filter((id) => r.geom.some((q) => q.id === id));
  commit(r.geom, r.cons);
  return true;
}

/** Mirrors the selection about the last selected line (or an axis). */
export function mirrorSelected() {
  const f = sketch.value;
  if (!f) return;
  const s = skSel.value;
  const axis = mirrorAbout.value === 'line' ? s[s.length - 1] : mirrorAbout.value === 'X' ? XAXIS : YAXIS;
  const what = mirrorAbout.value === 'line' ? s.slice(0, -1) : s;
  if (applyEdit(mirrorGeom(f.geom, f.cons, what, axis ?? '', newId), 'Mirror')) skSel.value = [];
}

/** Offsets the selected chain (or circles) by the offset distance. */
export function offsetSelected(sign = 1) {
  const f = sketch.value;
  if (!f) return;
  if (applyEdit(offsetGeom(f.geom, f.cons, skSel.value, sign * offsetDistance.value, newId), 'Offset')) skSel.value = [];
}

function addRect(g: SkGeom[], c: SkCons[], a: XY, b: XY, centre: XY | null, tol: number) {
  const corners: XY[] = [a, [b[0], a[1]], b, [a[0], b[1]]];
  const ids = corners.map((q, i) => (i === 0 ? pointAt(q, tol, g, c).id : i === 2 && !centre ? pointAt(q, tol, g, c).id : ((p) => (g.push(p), p.id))(newPoint(q[0], q[1]))));
  const lines = ids.map((id, i) => ({ id: newId('L'), type: 'line' as const, a: id, b: ids[(i + 1) % 4] }));
  g.push(...lines);
  c.push(cons('horizontal', [lines[0].id]), cons('vertical', [lines[1].id]), cons('horizontal', [lines[2].id]), cons('vertical', [lines[3].id]));
  if (centre) {
    const cp = pointAt(centre, tol, g, c);
    const diag: SkGeom = { id: newId('L'), type: 'line', a: ids[0], b: ids[2], construction: true };
    g.push(diag);
    c.push(cons('midpoint', [cp.id, diag.id]));
  }
}

function addPolygon(g: SkGeom[], c: SkCons[], centre: XY, corner: XY, n: number, tol: number) {
  const cp = pointAt(centre, tol, g, c);
  const r = dist(centre, corner), a0 = Math.atan2(corner[1] - centre[1], corner[0] - centre[0]);
  const circle: SkGeom = { id: newId('K'), type: 'circle', c: cp.id, r, construction: true };
  g.push(circle);
  const ids = Array.from({ length: n }, (_, i) => { const p = newPoint(centre[0] + r * Math.cos(a0 + (2 * Math.PI * i) / n), centre[1] + r * Math.sin(a0 + (2 * Math.PI * i) / n)); g.push(p); c.push(cons('pointOn', [p.id, circle.id])); return p.id; });
  const lines = ids.map((id, i) => ({ id: newId('L'), type: 'line' as const, a: id, b: ids[(i + 1) % n] }));
  g.push(...lines);
  for (let i = 1; i < n; i++) c.push(cons('equal', [lines[0].id, lines[i].id]));
}

function addArc(g: SkGeom[], c: SkCons[], a: XY, b: XY, m: XY, tol: number) {
  // The circle through three points.
  const [ax, ay] = a, [bx, by] = b, [cx, cy] = m;
  const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
  if (Math.abs(d) < 1e-9) return;
  const ux = ((ax * ax + ay * ay) * (by - cy) + (bx * bx + by * by) * (cy - ay) + (cx * cx + cy * cy) * (ay - by)) / d;
  const uy = ((ax * ax + ay * ay) * (cx - bx) + (bx * bx + by * by) * (ax - cx) + (cx * cx + cy * cy) * (bx - ax)) / d;
  const centre = newPoint(ux, uy);
  g.push(centre);
  let pa = pointAt(a, tol, g, c).id, pb = pointAt(b, tol, g, c).id;
  // Counter-clockwise from a to b must pass the middle point; otherwise swap the ends.
  const ang = (p: XY) => Math.atan2(p[1] - uy, p[0] - ux);
  let sweep = ang(b) - ang(a), mid = ang(m) - ang(a);
  while (sweep <= 0) sweep += 2 * Math.PI;
  while (mid <= 0) mid += 2 * Math.PI;
  if (mid > sweep) [pa, pb] = [pb, pa];
  g.push({ id: newId('A'), type: 'arc', c: centre.id, a: pa, b: pb, r: Math.hypot(ax - ux, ay - uy) });
}

function addSlot(g: SkGeom[], c: SkCons[], a: XY, b: XY, m: XY) {
  const len = dist(a, b) || 1;
  const nx = -(b[1] - a[1]) / len, ny = (b[0] - a[0]) / len;
  const w = Math.abs((m[0] - a[0]) * nx + (m[1] - a[1]) * ny) || len / 4;
  const ca = newPoint(a[0], a[1]), cb = newPoint(b[0], b[1]);
  const p1 = newPoint(a[0] + nx * w, a[1] + ny * w), p2 = newPoint(b[0] + nx * w, b[1] + ny * w), p3 = newPoint(b[0] - nx * w, b[1] - ny * w), p4 = newPoint(a[0] - nx * w, a[1] - ny * w);
  g.push(ca, cb, p1, p2, p3, p4);
  const l1: SkGeom = { id: newId('L'), type: 'line', a: p1.id, b: p2.id }, l2: SkGeom = { id: newId('L'), type: 'line', a: p3.id, b: p4.id };
  const arcB: SkGeom = { id: newId('A'), type: 'arc', c: cb.id, a: p3.id, b: p2.id, r: w }, arcA: SkGeom = { id: newId('A'), type: 'arc', c: ca.id, a: p1.id, b: p4.id, r: w };
  // The arcs' order follows which way round the slot goes.
  if ((b[0] - a[0]) * ny - (b[1] - a[1]) * nx < 0) { [arcB.a, arcB.b] = [arcB.b, arcB.a]; [arcA.a, arcA.b] = [arcA.b, arcA.a]; }
  g.push(l1, l2, arcA, arcB);
  c.push(cons('tangent', [l1.id, arcA.id]), cons('tangent', [l1.id, arcB.id]), cons('tangent', [l2.id, arcA.id]), cons('tangent', [l2.id, arcB.id]), cons('equal', [arcA.id, arcB.id]));
}

export function finishSpline() {
  const f = sketch.value, d = skDraft.value;
  if (!f || !d || d.pts.length < 2) { cancelTool(); return; }
  const g = [...f.geom], c = [...f.cons];
  const ids = d.pts.map((q) => { const p = newPoint(q[0], q[1]); g.push(p); return p.id; });
  g.push({ id: newId('S'), type: 'spline', poles: ids });
  commit(g, c);
  cancelTool();
}

// ---------------------------------------------------------------- dragging

function dragStart(q: SkGeom, at: XY) {
  const f = sketch.value!;
  const ids = q.type === 'point' ? [q.id] : q.type === 'line' ? [q.a, q.b] : q.type === 'circle' ? [q.c] : q.type === 'arc' ? [q.c, q.a, q.b] : q.type === 'spline' ? q.poles : [];
  const m = pts(f.geom);
  drag = { ids, start: at, orig: new Map(ids.map((id) => [id, P(m, id)])), moved: false };
}

let dragGeom: SkGeom[] | null = null;
function dragMove(at: XY) {
  const f = sketch.value, p = part.value;
  if (!f || !p || !drag) return;
  if (drag.box) {
    skDraft.value = { pts: [drag.start], at };
    return;
  }
  const dx = at[0] - drag.start[0], dy = at[1] - drag.start[1];
  if (!drag.moved && Math.hypot(dx, dy) < 1e-9) return;
  drag.moved = true;
  if (!solverReady()) return;
  const { values } = dimValues(p, f.cons);
  const targets = drag.ids.map((id) => ({ id, x: drag!.orig.get(id)![0] + dx, y: drag!.orig.get(id)![1] + dy }));
  const s = solve(dragGeom ?? f.geom, f.cons, values, targets);
  if (s.ok) {
    dragGeom = s.geom;
    change<MechPart>((d) => {
      const ff = d.features.find((x) => x.id === f.id);
      if (ff?.type === 'sketch') ff.geom = s.geom;
    }, `sk-drag-${f.id}`);
    viewRev.value++;
  }
}

function dragEnd(at: XY, e: { shift?: boolean }) {
  const f = sketch.value;
  const d = drag;
  drag = null;
  dragGeom = null;
  if (!f || !d) return;
  if (d.box) {
    skDraft.value = null;
    const [x0, x1] = [Math.min(d.start[0], at[0]), Math.max(d.start[0], at[0])], [y0, y1] = [Math.min(d.start[1], at[1]), Math.max(d.start[1], at[1])];
    if (x1 - x0 < 1e-9 && y1 - y0 < 1e-9) return;
    const m = pts(f.geom);
    const inBox = (q: XY) => q[0] >= x0 && q[0] <= x1 && q[1] >= y0 && q[1] <= y1;
    const ids = f.geom.filter((q) => {
      if (q.type === 'point') return inBox([q.x, q.y]);
      if (q.type === 'line') return inBox(P(m, q.a)) && inBox(P(m, q.b));
      if (q.type === 'circle') { const cc = P(m, q.c); return inBox([cc[0] - q.r, cc[1] - q.r]) && inBox([cc[0] + q.r, cc[1] + q.r]); }
      if (q.type === 'arc') return inBox(P(m, q.a)) && inBox(P(m, q.b)) && inBox(P(m, q.c));
      if (q.type === 'spline') return q.poles.every((id) => inBox(P(m, id)));
      return false;
    }).map((q) => q.id);
    skSel.value = e.shift ? [...new Set([...skSel.value, ...ids])] : ids;
    return;
  }
  if (d.moved) commit(f.geom, f.cons);
}

// ---------------------------------------------------------------- dimensions

let dimFirst: string | null = null;

function dimensionClick(at: XY, tol: number) {
  const f = sketch.value;
  if (!f) return;
  const hit = hitSketch(at, tol);
  if (!hit) {
    // A line, then a click beside it: its length, labelled there.
    const first = dimFirst ? f.geom.find((x) => x.id === dimFirst) : null;
    dimFirst = null;
    if (first?.type === 'line') return addDim('distance', [first.id], at);
    skSel.value = [];
    return;
  }
  const q = f.geom.find((x) => x.id === hit);
  const isPt = hit === ORIGIN || q?.type === 'point';
  if (!dimFirst) {
    if (q?.type === 'circle' || q?.type === 'arc') return addDim(q.type === 'circle' ? 'diameter' : 'radius', [hit], at);
    dimFirst = hit;
    skSel.value = [hit];
    status.value = q?.type === 'line' ? 'Click beside the line for its length, or a point or a second line' : 'Click a second point or line';
    return;
  }
  const a = dimFirst;
  dimFirst = null;
  const qa = f.geom.find((x) => x.id === a);
  if (a === hit && qa?.type === 'line') return addDim('distance', [a], at);
  if (qa?.type === 'line' && q?.type === 'line') {
    const m = pts(f.geom);
    const d1 = [P(m, qa.b)[0] - P(m, qa.a)[0], P(m, qa.b)[1] - P(m, qa.a)[1]], d2 = [P(m, q.b)[0] - P(m, q.a)[0], P(m, q.b)[1] - P(m, q.a)[1]];
    const crossv = Math.abs(d1[0] * d2[1] - d1[1] * d2[0]) / ((Math.hypot(d1[0], d1[1]) * Math.hypot(d2[0], d2[1])) || 1);
    return addDim(crossv < 0.02 ? 'distance' : 'angle', [a, hit], at);
  }
  const aPt = a === ORIGIN || qa?.type === 'point';
  if (aPt && isPt) {
    // Horizontal, vertical or straight distance by where the label goes.
    const m = pts(f.geom);
    const pa = P(m, a), pb = P(m, hit);
    const mx = (pa[0] + pb[0]) / 2, my = (pa[1] + pb[1]) / 2;
    const type = Math.abs(at[1] - my) > Math.abs(at[0] - mx) * 1.5 && Math.abs(pa[0] - pb[0]) > 1e-6 ? 'hdistance' : Math.abs(at[0] - mx) > Math.abs(at[1] - my) * 1.5 && Math.abs(pa[1] - pb[1]) > 1e-6 ? 'vdistance' : 'distance';
    return addDim(type, [a, hit], at);
  }
  return addDim('distance', [a, hit], at);
}

function addDim(type: SkConsType, refs: string[], at: XY) {
  const f = sketch.value!;
  const c: SkCons = { id: newId('D'), type, refs, value: '0' };
  const m = measure(c, f.geom) ?? 0;
  const v = type === 'angle' ? Math.abs(m) : type === 'hdistance' || type === 'vdistance' ? m : Math.abs(m);
  c.value = String(+v.toFixed(3));
  const label = dimLabel(c, f.geom);
  if (label) c.at = [at[0] - label[0], at[1] - label[1]];
  // With the angle's sign kept (it is measured from the first line).
  if (type === 'angle') c.value = String(+m.toFixed(3));
  commit(f.geom, [...f.cons, c]);
  skSel.value = [c.id];
  dimEdit.value = { id: c.id, x: at[0], y: at[1] };
}

/** Sets a dimension's value (an expression). */
export function setDimension(id: string, value: string) {
  const f = sketch.value;
  if (!f) return;
  commit(f.geom, f.cons.map((c) => (c.id === id ? { ...c, value } : c)));
}

// ---------------------------------------------------------------- constraints from the selection

const kindOf = (id: string) => (id === ORIGIN ? 'point' : id === XAXIS || id === YAXIS ? 'line' : sketch.value?.geom.find((q) => q.id === id)?.type);

/** Which constraints the selection allows (for the toolbar). */
export function possibleConstraints(): SkConsType[] {
  const s = skSel.value.filter((id) => kindOf(id));
  const k = s.map(kindOf);
  const n = (t: string) => k.filter((x) => x === t).length;
  const curves = k.filter((x) => x === 'circle' || x === 'arc').length;
  const out: SkConsType[] = [];
  if (s.length === 2 && n('point') === 2) out.push('coincident', 'horizontal', 'vertical');
  if (s.length === 2 && n('point') === 1 && (n('line') === 1 || curves === 1)) out.push('coincident');
  if (s.length >= 1 && n('line') === s.length) out.push('horizontal', 'vertical');
  if (s.length === 2 && n('line') === 2) out.push('parallel', 'perpendicular', 'equal');
  if (s.length === 2 && ((n('line') === 1 && curves === 1) || curves === 2)) out.push('tangent');
  if (s.length === 2 && curves === 2) out.push('equal', 'concentric');
  if (s.length === 2 && n('point') === 1 && n('line') === 1) out.push('midpoint');
  if (s.length === 3 && n('point') === 2 && n('line') === 1) out.push('symmetric');
  if (s.length >= 1 && n('point') === s.length) out.push('fix');
  return [...new Set(out)];
}

export function addConstraint(type: SkConsType) {
  const f = sketch.value;
  if (!f) return;
  const s = skSel.value.filter((id) => kindOf(id));
  const c = [...f.cons];
  const pointsFirst = [...s].sort((a, b) => (kindOf(a) === 'point' ? 0 : 1) - (kindOf(b) === 'point' ? 0 : 1));
  if ((type === 'horizontal' || type === 'vertical') && s.every((id) => kindOf(id) === 'line')) for (const id of s) c.push(cons(type, [id]));
  else if (type === 'fix') for (const id of s) c.push(cons('fix', [id]));
  else if (type === 'coincident') c.push(cons(kindOf(pointsFirst[1]) === 'point' ? 'coincident' : 'pointOn', pointsFirst.slice(0, 2)));
  else if (type === 'midpoint') c.push(cons('midpoint', pointsFirst.slice(0, 2)));
  else if (type === 'symmetric') c.push(cons('symmetric', pointsFirst.slice(0, 3)));
  else c.push(cons(type, s.slice(0, 2)));
  commit(f.geom, c);
}

export function deleteSelected() {
  const f = sketch.value;
  if (!f) return;
  const del = new Set(skSel.value);
  let g = f.geom.filter((q) => !del.has(q.id));
  // Curves on deleted points go; points no curve uses any more (and that were only their ends) go too.
  g = g.filter((q) => !(q.type === 'line' && (del.has(q.a) || del.has(q.b))) && !((q.type === 'circle' || q.type === 'arc') && del.has(q.c)) && !(q.type === 'arc' && (del.has(q.a) || del.has(q.b))) && !(q.type === 'spline' && q.poles.some((x) => del.has(x))));
  const usedBefore = new Set(f.geom.flatMap((q) => (q.type === 'line' ? [q.a, q.b] : q.type === 'circle' ? [q.c] : q.type === 'arc' ? [q.c, q.a, q.b] : q.type === 'spline' ? q.poles : [])));
  const usedNow = new Set(g.flatMap((q) => (q.type === 'line' ? [q.a, q.b] : q.type === 'circle' ? [q.c] : q.type === 'arc' ? [q.c, q.a, q.b] : q.type === 'spline' ? q.poles : [])));
  g = g.filter((q) => q.type !== 'point' || !usedBefore.has(q.id) || usedNow.has(q.id));
  const alive = new Set([...g.map((q) => q.id), ORIGIN, XAXIS, YAXIS]);
  const c = f.cons.filter((x) => !del.has(x.id) && x.refs.every((r) => alive.has(r)));
  skSel.value = [];
  commit(g, c);
}

export function toggleConstruction() {
  const f = sketch.value;
  if (!f) return;
  const ids = new Set(skSel.value);
  const g = f.geom.map((q) => (ids.has(q.id) && q.type !== 'point' ? { ...q, construction: !q.construction || undefined } as SkGeom : q));
  commit(g, f.cons);
}

/** Keys while a sketch is open; true when handled. */
export function sketchKey(e: KeyboardEvent): boolean {
  const k = e.key.toLowerCase();
  if (e.key === 'Escape') {
    if (skDraft.value || lineChain) cancelTool();
    else if (skTool.value !== 'select') skTool.value = 'select';
    else skSel.value = [];
    return true;
  }
  if (e.key === 'Enter' && skTool.value === 'spline') { finishSpline(); return true; }
  if ((e.key === 'Delete' || e.key === 'Backspace') && skSel.value.length) { deleteSelected(); return true; }
  if (e.ctrlKey || e.metaKey || e.altKey) return false;
  const tools: Record<string, SkTool> = { l: 'line', r: 'rect', c: 'circle', a: 'arc', p: 'point', s: 'spline', d: 'dimension', t: 'trim' };
  if (tools[k]) { cancelTool(); skTool.value = tools[k]; return true; }
  if (k === 'x' && skSel.value.length) { toggleConstruction(); return true; }
  return false;
}

/** The closed regions of the open sketch (for showing them shaded). */
export const sketchRegions = computed(() => {
  const f = sketch.value;
  return f ? regions(f.geom) : [];
});
