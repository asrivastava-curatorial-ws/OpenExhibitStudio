// Sketches: the constraint solver (FreeCAD's planegcs, compiled to WebAssembly) and the closed regions (profiles)
// that extrudes and revolves use. A sketch has its own origin and axes: the ids 'O', 'X', 'Y' name them.

import { init_planegcs_module, GcsWrapper, SolveStatus, Algorithm } from '@salusoft89/planegcs';
import type { SkGeom, SkCons } from '../shared/mech';

type Id = string;
export const ORIGIN = 'O', XAXIS = 'X', YAXIS = 'Y';

let modP: Promise<any> | null = null;
let mod: any = null;
/** Loads the solver once (`wasm`: where planegcs.wasm is, for pages and for tests). */
export function loadSolver(wasm?: string): Promise<any> {
  if (!modP) modP = init_planegcs_module(wasm ? { locateFile: () => wasm } : undefined).then((m: any) => (mod = m));
  return modP as Promise<any>;
}
export const solverReady = () => !!mod;

export interface SolveOut {
  geom: SkGeom[];
  ok: boolean;
  /** Degrees of freedom left: 0 = fully constrained. */
  dof: number;
  conflicting: Id[];
  redundant: Id[];
}

const byId = (geom: SkGeom[]) => new Map(geom.map((g) => [g.id, g]));

/** Our constraint as the solver's (one or more), with `values` the dimensions' worked-out numbers (mm, degrees). */
function toGcs(c: SkCons, g: Map<Id, SkGeom>, value: number | undefined): any[] {
  const [r0, r1, r2] = c.refs;
  const k = (o: any, i = 0) => ({ ...o, id: i ? `${c.id}#${i}` : c.id, driving: !c.driven });
  const t = (id: Id) => (id === XAXIS || id === YAXIS ? 'line' : id === ORIGIN ? 'point' : g.get(id)?.type);
  const v = value ?? 0;
  const curveKey = (id: Id) => (t(id) === 'arc' ? 'a' : 'c');
  switch (c.type) {
    case 'coincident': {
      if (t(r0) === 'point' && t(r1) === 'point') return [k({ type: 'p2p_coincident', p1_id: r0, p2_id: r1 })];
      const [p, cv] = t(r0) === 'point' ? [r0, r1] : [r1, r0];
      return toGcs({ ...c, type: 'pointOn', refs: [p, cv] }, g, value);
    }
    case 'horizontal':
      return t(r0) === 'line' ? [k({ type: 'horizontal_l', l_id: r0 })] : [k({ type: 'horizontal_pp', p1_id: r0, p2_id: r1 })];
    case 'vertical':
      return t(r0) === 'line' ? [k({ type: 'vertical_l', l_id: r0 })] : [k({ type: 'vertical_pp', p1_id: r0, p2_id: r1 })];
    case 'parallel': return [k({ type: 'parallel', l1_id: r0, l2_id: r1 })];
    case 'perpendicular': return [k({ type: 'perpendicular_ll', l1_id: r0, l2_id: r1 })];
    case 'tangent': {
      const a = t(r0), b = t(r1);
      // Curves that meet end to end are tangent at that point (an angle of 0 or 180° between them there): unlike
      // tangency of the whole curves, this leaves no free slide at the joint.
      const ends = (id: Id): Id[] => { const q = g.get(id); return q?.type === 'line' || q?.type === 'arc' ? [q.a, q.b] : []; };
      const joint = ends(r0).find((x) => ends(r1).includes(x));
      if (joint) {
        const P = (id: Id): [number, number] => { const q = g.get(id); return q?.type === 'point' ? [q.x, q.y] : [0, 0]; };
        const dir = (id: Id): [number, number] => {
          const q = g.get(id)!, p = P(joint);
          if (q.type === 'line') { const pa = P(q.a), pb = P(q.b); return [pb[0] - pa[0], pb[1] - pa[1]]; }
          // An arc runs counter-clockwise: its direction at p is (p − centre) turned a quarter left.
          const c = P((q as Extract<SkGeom, { type: 'arc' }>).c);
          return [-(p[1] - c[1]), p[0] - c[0]];
        };
        const d1 = dir(r0), d2 = dir(r1);
        const ang = Math.atan2(d1[0] * d2[1] - d1[1] * d2[0], d1[0] * d2[0] + d1[1] * d2[1]);
        return [k({ type: 'angle_via_point', crv1_id: r0, crv2_id: r1, p_id: joint, angle: Math.abs(ang) < Math.PI / 2 ? 0 : Math.PI })];
      }
      if (a === 'line' && b === 'circle') return [k({ type: 'tangent_lc', l_id: r0, c_id: r1 })];
      if (a === 'circle' && b === 'line') return [k({ type: 'tangent_lc', l_id: r1, c_id: r0 })];
      if (a === 'line' && b === 'arc') return [k({ type: 'tangent_la', l_id: r0, a_id: r1 })];
      if (a === 'arc' && b === 'line') return [k({ type: 'tangent_la', l_id: r1, a_id: r0 })];
      if (a === 'circle' && b === 'circle') return [k({ type: 'tangent_cc', c1_id: r0, c2_id: r1 })];
      if (a === 'arc' && b === 'arc') return [k({ type: 'tangent_aa', a1_id: r0, a2_id: r1 })];
      if (a === 'circle' && b === 'arc') return [k({ type: 'tangent_ca', c_id: r0, a_id: r1 })];
      if (a === 'arc' && b === 'circle') return [k({ type: 'tangent_ca', c_id: r1, a_id: r0 })];
      return [];
    }
    case 'equal': {
      const a = t(r0), b = t(r1);
      if (a === 'line' && b === 'line') return [k({ type: 'equal_length', l1_id: r0, l2_id: r1 })];
      if (a === 'circle' && b === 'circle') return [k({ type: 'equal_radius_cc', c1_id: r0, c2_id: r1 })];
      if (a === 'arc' && b === 'arc') return [k({ type: 'equal_radius_aa', a1_id: r0, a2_id: r1 })];
      if (a === 'circle' && b === 'arc') return [k({ type: 'equal_radius_ca', c1_id: r0, a1_id: r1 })];
      if (a === 'arc' && b === 'circle') return [k({ type: 'equal_radius_ca', c1_id: r1, a1_id: r0 })];
      return [];
    }
    case 'pointOn': {
      const on = t(r1);
      if (on === 'line') return [k({ type: 'point_on_line_pl', p_id: r0, l_id: r1 })];
      if (on === 'circle') return [k({ type: 'point_on_circle', p_id: r0, c_id: r1 })];
      if (on === 'arc') return [k({ type: 'point_on_arc', p_id: r0, a_id: r1 })];
      return [];
    }
    case 'midpoint':
      return [k({ type: 'point_on_line_pl', p_id: r0, l_id: r1 }), k({ type: 'point_on_perp_bisector_pl', p_id: r0, l_id: r1 }, 1)];
    case 'symmetric':
      return t(r2) === 'line' ? [k({ type: 'p2p_symmetric_ppl', p1_id: r0, p2_id: r1, l_id: r2 })] : [k({ type: 'p2p_symmetric_ppp', p1_id: r0, p2_id: r1, p_id: r2 })];
    case 'concentric': {
      const centre = (id: Id) => { const q = g.get(id); return q && (q.type === 'circle' || q.type === 'arc') ? q.c : id; };
      return [k({ type: 'p2p_coincident', p1_id: centre(r0), p2_id: centre(r1) })];
    }
    case 'fix': {
      const p = g.get(r0);
      if (p?.type === 'point') return [k({ type: 'coordinate_x', p_id: r0, x: p.x }), k({ type: 'coordinate_y', p_id: r0, y: p.y }, 1)];
      return [];
    }
    case 'distance': {
      if (r1 === undefined && t(r0) === 'line') {
        const l = g.get(r0) as Extract<SkGeom, { type: 'line' }>;
        return [k({ type: 'p2p_distance', p1_id: l.a, p2_id: l.b, distance: v })];
      }
      if (t(r0) === 'point' && t(r1) === 'point') return [k({ type: 'p2p_distance', p1_id: r0, p2_id: r1, distance: v })];
      if (t(r0) === 'point' && t(r1) === 'line') return [k({ type: 'p2l_distance', p_id: r0, l_id: r1, distance: v })];
      if (t(r0) === 'line' && t(r1) === 'point') return [k({ type: 'p2l_distance', p_id: r1, l_id: r0, distance: v })];
      if (t(r0) === 'line' && t(r1) === 'line') {
        // Between parallel lines: from the first line's start to the second line.
        const l = g.get(r0) as Extract<SkGeom, { type: 'line' }>;
        return [k({ type: 'p2l_distance', p_id: l.a, l_id: r1, distance: v })];
      }
      if (t(r0) === 'point' && (t(r1) === 'circle' || t(r1) === 'arc')) return [k({ type: 'p2cdistance', p_id: r0, c_id: r1, distance: v })];
      return [];
    }
    case 'hdistance': case 'vdistance': {
      const prop = c.type === 'hdistance' ? 'x' : 'y';
      const pts = (r1 === undefined && t(r0) === 'line') ? [(g.get(r0) as any).a, (g.get(r0) as any).b] : [r0, r1 ?? ORIGIN];
      return [k({ type: 'difference', param1: { o_id: pts[0], prop }, param2: { o_id: pts[1], prop }, difference: v })];
    }
    case 'radius': return [k({ type: t(r0) === 'arc' ? 'arc_radius' : 'circle_radius', [`${curveKey(r0)}_id`]: r0, radius: v })];
    case 'diameter': return [k({ type: t(r0) === 'arc' ? 'arc_diameter' : 'circle_diameter', [`${curveKey(r0)}_id`]: r0, diameter: v })];
    case 'angle': {
      const rad = (v * Math.PI) / 180;
      if (r1 === undefined) {
        const l = g.get(r0) as Extract<SkGeom, { type: 'line' }>;
        return [k({ type: 'p2p_angle', p1_id: l.a, p2_id: l.b, angle: rad })];
      }
      return [k({ type: 'l2l_angle_ll', l1_id: r0, l2_id: r1, angle: rad })];
    }
  }
  return [];
}

/** Solves a sketch: returns its geometry moved to meet the constraints. `values` are the dimensions' numbers by
 *  constraint id; `drag` pulls points towards places (softly) while dragging. Needs loadSolver() first. */
export function solve(geom: SkGeom[], cons: SkCons[], values: Record<Id, number>, drag: { id: Id; x: number; y: number }[] = []): SolveOut {
  if (!mod) throw new Error('The sketch solver is not loaded');
  const g = byId(geom);
  const prims: any[] = [
    { id: ORIGIN, type: 'point', x: 0, y: 0, fixed: true },
    { id: '_xa', type: 'point', x: 1, y: 0, fixed: true },
    { id: '_ya', type: 'point', x: 0, y: 1, fixed: true },
  ];
  for (const q of geom) if (q.type === 'point') prims.push({ id: q.id, type: 'point', x: q.x, y: q.y, fixed: false });
  prims.push({ id: XAXIS, type: 'line', p1_id: ORIGIN, p2_id: '_xa' }, { id: YAXIS, type: 'line', p1_id: ORIGIN, p2_id: '_ya' });
  const pt = (id: Id) => { const p = g.get(id); return p?.type === 'point' ? p : { x: 0, y: 0 }; };
  for (const q of geom) {
    if (q.type === 'line') prims.push({ id: q.id, type: 'line', p1_id: q.a, p2_id: q.b });
    else if (q.type === 'circle') prims.push({ id: q.id, type: 'circle', c_id: q.c, radius: q.r });
    else if (q.type === 'arc') {
      const c = pt(q.c), a = pt(q.a), b = pt(q.b);
      let a0 = Math.atan2(a.y - c.y, a.x - c.x), a1 = Math.atan2(b.y - c.y, b.x - c.x);
      if (a1 <= a0) a1 += 2 * Math.PI;
      prims.push({ id: q.id, type: 'arc', c_id: q.c, radius: q.r, start_angle: a0, end_angle: a1, start_id: q.a, end_id: q.b }, { id: `${q.id}#rules`, type: 'arc_rules', a_id: q.id });
    }
  }
  const owner = new Map<string, Id>();
  for (const c of cons) {
    for (const p of toGcs(c, g, values[c.id])) {
      owner.set(p.id, c.id);
      prims.push(p);
    }
  }
  drag.forEach((d, i) => {
    prims.push({ id: `_drag${i}x`, type: 'coordinate_x', p_id: d.id, x: d.x, temporary: true }, { id: `_drag${i}y`, type: 'coordinate_y', p_id: d.id, y: d.y, temporary: true });
  });
  const w = new GcsWrapper(new mod.GcsSystem());
  try {
    w.push_primitives_and_params(prims);
    const st = w.solve(Algorithm.DogLeg);
    const ok = st === SolveStatus.Success || st === SolveStatus.Converged;
    if (ok) w.apply_solution();
    const out: SkGeom[] = geom.map((q) => {
      const s = w.sketch_index.get_primitive(q.id) as any;
      if (!s) return q;
      if (q.type === 'point') return { ...q, x: s.x, y: s.y };
      if (q.type === 'circle' || q.type === 'arc') return { ...q, r: s.radius };
      return q;
    });
    const ids = (list: string[]) => [...new Set(list.map((x) => owner.get(String(x)) ?? String(x)).filter((x) => !x.startsWith('_')))];
    return { geom: out, ok, dof: w.gcs.dof(), conflicting: ids(w.get_gcs_conflicting_constraints()), redundant: ids(w.get_gcs_redundant_constraints()) };
  } finally {
    w.destroy_gcs_module();
  }
}

// ---------------------------------------------------------------- measuring

/** What a dimension measures now (mm or degrees): for driven dimensions and for showing values. */
export function measure(c: SkCons, geom: SkGeom[]): number | null {
  const g = byId(geom);
  const P = (id: Id): { x: number; y: number } | null => (id === ORIGIN ? { x: 0, y: 0 } : ((q) => (q?.type === 'point' ? q : null))(g.get(id)));
  const L = (id: Id) => { const q = g.get(id); return q?.type === 'line' ? [P(q.a)!, P(q.b)!] as const : id === XAXIS ? [{ x: 0, y: 0 }, { x: 1, y: 0 }] as const : id === YAXIS ? [{ x: 0, y: 0 }, { x: 0, y: 1 }] as const : null; };
  const [r0, r1] = c.refs;
  const distPL = (p: { x: number; y: number }, l: readonly [{ x: number; y: number }, { x: number; y: number }]) => {
    const dx = l[1].x - l[0].x, dy = l[1].y - l[0].y, len = Math.hypot(dx, dy) || 1;
    return Math.abs((p.x - l[0].x) * dy - (p.y - l[0].y) * dx) / len;
  };
  switch (c.type) {
    case 'distance': {
      const l0 = L(r0);
      if (r1 === undefined && l0) return Math.hypot(l0[1].x - l0[0].x, l0[1].y - l0[0].y);
      const p0 = P(r0), p1 = r1 !== undefined ? P(r1) : null, l1 = r1 !== undefined ? L(r1) : null;
      if (p0 && p1) return Math.hypot(p1.x - p0.x, p1.y - p0.y);
      if (p0 && l1) return distPL(p0, l1);
      if (l0 && p1) return distPL(p1, l0);
      if (l0 && l1) return distPL(l0[0], l1);
      const q1 = r1 !== undefined ? g.get(r1) : undefined;
      if (p0 && q1 && (q1.type === 'circle' || q1.type === 'arc')) { const cc = P(q1.c)!; return Math.abs(Math.hypot(p0.x - cc.x, p0.y - cc.y) - q1.r); }
      return null;
    }
    case 'hdistance': case 'vdistance': {
      const l0 = L(r0);
      const [a, b] = r1 === undefined && l0 ? l0 : [P(r0), P(r1 ?? ORIGIN)];
      if (!a || !b) return null;
      return c.type === 'hdistance' ? b.x - a.x : b.y - a.y;
    }
    case 'radius': case 'diameter': {
      const q = g.get(r0);
      if (!q || (q.type !== 'circle' && q.type !== 'arc')) return null;
      return c.type === 'radius' ? q.r : 2 * q.r;
    }
    case 'angle': {
      const l0 = L(r0);
      if (!l0) return null;
      const a0 = Math.atan2(l0[1].y - l0[0].y, l0[1].x - l0[0].x);
      if (r1 === undefined) return (a0 * 180) / Math.PI;
      const l1 = L(r1);
      if (!l1) return null;
      const a1 = Math.atan2(l1[1].y - l1[0].y, l1[1].x - l1[0].x);
      let d = ((a1 - a0) * 180) / Math.PI;
      while (d <= -180) d += 360;
      while (d > 180) d -= 360;
      return d;
    }
  }
  return null;
}

// ---------------------------------------------------------------- profiles

/** A piece of a profile's boundary, in order: a straight line, an arc (centre, radius, from and to angles in
 *  radians, counter-clockwise or not), a whole circle, or a cubic Bézier. */
export type Piece =
  | { k: 'line'; a: [number, number]; b: [number, number] }
  | { k: 'arc'; c: [number, number]; r: number; a0: number; a1: number; ccw: boolean; from: [number, number]; to: [number, number] }
  | { k: 'circle'; c: [number, number]; r: number }
  | { k: 'bezier'; p: [number, number][] };

export interface Loop { pieces: Piece[]; poly: [number, number][]; area: number }
/** A closed region of the sketch: its outer boundary (counter-clockwise) and its holes. */
export interface Region { outer: Loop; holes: Loop[]; area: number }

/** Cubic B-spline (clamped, uniform) through control points → Bézier segments. */
export function bsplineBeziers(P: [number, number][]): [number, number][][] {
  const n = P.length;
  if (n < 2) return [];
  if (n === 2) return [[P[0], [(2 * P[0][0] + P[1][0]) / 3, (2 * P[0][1] + P[1][1]) / 3], [(P[0][0] + 2 * P[1][0]) / 3, (P[0][1] + 2 * P[1][1]) / 3], P[1]]];
  if (n === 3) {
    const q = (a: [number, number], b: [number, number], t: number): [number, number] => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    return [[P[0], q(P[0], P[1], 2 / 3), q(P[2], P[1], 2 / 3), P[2]]];
  }
  // Clamped knot vector: degree 3, n poles → n−3 spans. Boehm-style conversion with the standard formulas.
  const k = [0, 0, 0, 0];
  for (let i = 1; i < n - 3; i++) k.push(i);
  k.push(n - 3, n - 3, n - 3, n - 3);
  const out: [number, number][][] = [];
  const lerp = (a: [number, number], b: [number, number], t: number): [number, number] => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  const pt = (u: number): [number, number] => {
    // de Boor at u.
    let s = 3;
    while (s < n - 1 && u >= k[s + 1]) s++;
    const d = [0, 1, 2, 3].map((j) => P[j + s - 3]);
    for (let r = 1; r <= 3; r++) for (let j = 3; j >= r; j--) {
      const i = j + s - 3;
      const den = k[i + 4 - r] - k[i];
      const a = den ? (u - k[i]) / den : 0;
      d[j] = lerp(d[j - 1], d[j], a);
    }
    return d[3];
  };
  const deriv = (u: number): [number, number] => {
    const h = 1e-4, a = pt(Math.max(0, u - h)), b = pt(Math.min(n - 3, u + h));
    const span = Math.min(n - 3, u + h) - Math.max(0, u - h);
    return [(b[0] - a[0]) / span, (b[1] - a[1]) / span];
  };
  for (let s = 0; s < n - 3; s++) {
    const p0 = pt(s), p3 = pt(s + 1 - 1e-9), d0 = deriv(s + 1e-6), d1 = deriv(s + 1 - 1e-6);
    out.push([p0, [p0[0] + d0[0] / 3, p0[1] + d0[1] / 3], [p3[0] - d1[0] / 3, p3[1] - d1[1] / 3], p3]);
  }
  out[out.length - 1][3] = P[n - 1];
  out[0][0] = P[0];
  return out;
}

const area2 = (poly: [number, number][]) => {
  let s = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x0, y0] = poly[i], [x1, y1] = poly[(i + 1) % poly.length];
    s += x0 * y1 - x1 * y0;
  }
  return s / 2;
};

function inside(p: [number, number], poly: [number, number][]): boolean {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}

/** Points along a piece (for areas, containment and drawing). */
export function piecePoints(pc: Piece, n = 24): [number, number][] {
  if (pc.k === 'line') return [pc.a, pc.b];
  if (pc.k === 'circle') return Array.from({ length: 64 }, (_, i) => [pc.c[0] + pc.r * Math.cos((i / 64) * 2 * Math.PI), pc.c[1] + pc.r * Math.sin((i / 64) * 2 * Math.PI)] as [number, number]);
  if (pc.k === 'arc') {
    let sweep = pc.a1 - pc.a0;
    if (pc.ccw) while (sweep <= 0) sweep += 2 * Math.PI;
    else while (sweep >= 0) sweep -= 2 * Math.PI;
    const m = Math.max(4, Math.ceil((Math.abs(sweep) / (2 * Math.PI)) * 64));
    return Array.from({ length: m + 1 }, (_, i) => { const a = pc.a0 + (sweep * i) / m; return [pc.c[0] + pc.r * Math.cos(a), pc.c[1] + pc.r * Math.sin(a)] as [number, number]; });
  }
  const [p0, p1, p2, p3] = pc.p;
  return Array.from({ length: n + 1 }, (_, i) => {
    const t = i / n, u = 1 - t;
    return [u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0], u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1]] as [number, number];
  });
}

interface HalfEdge { from: string; to: string; piece: (rev: boolean) => Piece[]; angle: number; used?: boolean; twin?: HalfEdge }

/** A point just inside a counter-clockwise polygon (beside the middle of its longest side). */
function interiorPoint(poly: [number, number][]): [number, number] {
  let best = 0, len = -1;
  for (let i = 0; i < poly.length; i++) {
    const [x0, y0] = poly[i], [x1, y1] = poly[(i + 1) % poly.length];
    const l = Math.hypot(x1 - x0, y1 - y0);
    if (l > len) { len = l; best = i; }
  }
  const [x0, y0] = poly[best], [x1, y1] = poly[(best + 1) % poly.length];
  const xs = poly.map((p) => p[0]), ys = poly.map((p) => p[1]);
  const eps = 1e-4 * Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) + 1e-9;
  const nx = -(y1 - y0) / (len || 1), ny = (x1 - x0) / (len || 1);
  return [(x0 + x1) / 2 + nx * eps, (y0 + y1) / 2 + ny * eps];
}

/** The closed regions of a sketch (its non-construction curves), largest first: like the faces a map of the
 *  curves makes, each with the regions inside it as holes. Curves must meet at their end points. */
export function regions(geom: SkGeom[]): Region[] {
  const g = byId(geom);
  const P = (id: Id): [number, number] => { const q = g.get(id); return q?.type === 'point' ? [q.x, q.y] : [0, 0]; };
  // Points at the same place are one node.
  const key = (p: [number, number]) => `${Math.round(p[0] * 1e4)},${Math.round(p[1] * 1e4)}`;
  const loops: Loop[] = [];
  const out = new Map<string, HalfEdge[]>();
  // Directions leave each node towards a point a little along the curve (so curves leaving the same way as a
  // straight line still sort by how they bend).
  const leaving = (pcs: Piece[], from: [number, number]) => {
    const pts = piecePoints(pcs[0], 24);
    const q = pts[1] ?? pts[pts.length - 1];
    return Math.atan2(q[1] - from[1], q[0] - from[0]);
  };
  const add = (a: [number, number], b: [number, number], fwd: Piece[], back: Piece[], _tanA: [number, number], _tanB: [number, number]) => {
    const ka = key(a), kb = key(b);
    if (ka === kb) return;
    const h1: HalfEdge = { from: ka, to: kb, piece: (rev) => (rev ? back : fwd), angle: leaving(fwd, a) };
    const h2: HalfEdge = { from: kb, to: ka, piece: (rev) => (rev ? fwd : back), angle: leaving(back, b) };
    h1.twin = h2;
    h2.twin = h1;
    for (const h of [h1, h2]) out.set(h.from, [...(out.get(h.from) ?? []), h]);
  };
  for (const q of geom) {
    if (q.construction) continue;
    if (q.type === 'circle') {
      const c = P(q.c);
      const pc: Piece = { k: 'circle', c, r: q.r };
      const poly = piecePoints(pc);
      loops.push({ pieces: [pc], poly, area: Math.abs(area2(poly)) });
    } else if (q.type === 'line') {
      const a = P(q.a), b = P(q.b);
      add(a, b, [{ k: 'line', a, b }], [{ k: 'line', a: b, b: a }], [b[0] - a[0], b[1] - a[1]], [a[0] - b[0], a[1] - b[1]]);
    } else if (q.type === 'arc') {
      const c = P(q.c), a = P(q.a), b = P(q.b);
      const a0 = Math.atan2(a[1] - c[1], a[0] - c[0]), a1 = Math.atan2(b[1] - c[1], b[0] - c[0]);
      const fwd: Piece = { k: 'arc', c, r: q.r, a0, a1, ccw: true, from: a, to: b };
      const back: Piece = { k: 'arc', c, r: q.r, a0: a1, a1: a0, ccw: false, from: b, to: a };
      // Tangents: counter-clockwise at a, clockwise at b.
      add(a, b, [fwd], [back], [-(a[1] - c[1]), a[0] - c[0]], [b[1] - c[1], -(b[0] - c[0])]);
    } else if (q.type === 'spline') {
      const pts = q.poles.map(P);
      const bz = bsplineBeziers(pts);
      if (!bz.length) continue;
      const fwd: Piece[] = bz.map((p) => ({ k: 'bezier', p }));
      const back: Piece[] = [...bz].reverse().map((p) => ({ k: 'bezier', p: [...p].reverse() as [number, number][] }));
      const f0 = bz[0], fl = bz[bz.length - 1];
      add(pts[0], pts[pts.length - 1], fwd, back, [f0[1][0] - f0[0][0], f0[1][1] - f0[0][1]], [fl[2][0] - fl[3][0], fl[2][1] - fl[3][1]]);
    }
  }
  // Faces of the curve map: from each half-edge, turn as far left as possible at each node (sorted by angle).
  for (const list of out.values()) list.sort((a, b) => a.angle - b.angle);
  const faces: Loop[] = [];
  for (const start of [...out.values()].flat()) {
    if (start.used) continue;
    const walked: HalfEdge[] = [];
    let h: HalfEdge | undefined = start;
    let guard = 0;
    while (h && !h.used && guard++ < 10000) {
      h.used = true;
      walked.push(h);
      // At the end node: the next half-edge clockwise from the twin (the one just before it in angle order).
      const at: HalfEdge[] = out.get(h.to) ?? [];
      const i: number = at.indexOf(h.twin!);
      h = at[(i - 1 + at.length) % at.length];
    }
    if (h !== start) continue; // an open chain: no face
    // Curves walked both ways (loose ends inside a region) are not part of its boundary.
    const inFace = new Set(walked);
    const pieces = walked.filter((e) => !inFace.has(e.twin!)).flatMap((e) => e.piece(false));
    if (!pieces.length) continue;
    const poly = pieces.flatMap((pc) => piecePoints(pc).slice(0, -1));
    const a = area2(poly);
    if (a > 1e-9) faces.push({ pieces, poly, area: a });
  }
  const all = [...faces, ...loops];
  // Holes: the loops directly inside each loop (the smallest loop that contains a loop is its outside).
  all.sort((a, b) => b.area - a.area);
  const parent = all.map((l, i) => {
    const p = interiorPoint(l.poly);
    let best = -1;
    for (let j = 0; j < i; j++) if (all[j].area > l.area && inside(p, all[j].poly)) best = j;
    return best;
  });
  return all.map((outer, i) => {
    const holes = all.filter((_, j) => parent[j] === i);
    return { outer, holes, area: outer.area - holes.reduce((s, h) => s + h.area, 0) };
  });
}

/** Open chains of curves (paths for sweeps), in order. */
export function chains(geom: SkGeom[]): Piece[][] {
  const g = byId(geom);
  const P = (id: Id): [number, number] => { const q = g.get(id); return q?.type === 'point' ? [q.x, q.y] : [0, 0]; };
  const curves = geom.filter((q) => !q.construction && (q.type === 'line' || q.type === 'arc' || q.type === 'spline'));
  const ends = (q: SkGeom): [Id, Id] => (q.type === 'line' ? [q.a, q.b] : q.type === 'arc' ? [q.a, q.b] : q.type === 'spline' ? [q.poles[0], q.poles[q.poles.length - 1]] : ['', '']);
  const key = (id: Id) => { const p = P(id); return `${Math.round(p[0] * 1e4)},${Math.round(p[1] * 1e4)}`; };
  const pieceOf = (q: SkGeom, rev: boolean): Piece[] => {
    if (q.type === 'line') { const a = P(q.a), b = P(q.b); return [{ k: 'line', a: rev ? b : a, b: rev ? a : b }]; }
    if (q.type === 'arc') {
      const c = P(q.c), a = P(q.a), b = P(q.b);
      const a0 = Math.atan2(a[1] - c[1], a[0] - c[0]), a1 = Math.atan2(b[1] - c[1], b[0] - c[0]);
      return [rev ? { k: 'arc', c, r: q.r, a0: a1, a1: a0, ccw: false, from: b, to: a } : { k: 'arc', c, r: q.r, a0, a1, ccw: true, from: a, to: b }];
    }
    if (q.type === 'spline') {
      const bz = bsplineBeziers(q.poles.map(P));
      return rev ? [...bz].reverse().map((p) => ({ k: 'bezier', p: [...p].reverse() as [number, number][] })) : bz.map((p) => ({ k: 'bezier', p }));
    }
    return [];
  };
  const left = new Set(curves.map((q) => q.id));
  const result: Piece[][] = [];
  const deg = new Map<string, number>();
  for (const q of curves) for (const e of ends(q)) deg.set(key(e), (deg.get(key(e)) ?? 0) + 1);
  while (left.size) {
    // Start at a free end if there is one.
    let first = curves.find((q) => left.has(q.id) && ends(q).some((e) => deg.get(key(e)) === 1)) ?? curves.find((q) => left.has(q.id))!;
    let rev = deg.get(key(ends(first)[0])) !== 1 && deg.get(key(ends(first)[1])) === 1;
    const chain: Piece[] = [];
    let cur: SkGeom | undefined = first;
    while (cur) {
      left.delete(cur.id);
      chain.push(...pieceOf(cur, rev));
      const tail = key(ends(cur)[rev ? 0 : 1]);
      cur = curves.find((q) => left.has(q.id) && ends(q).some((e) => key(e) === tail));
      if (cur) rev = key(ends(cur)[1]) === tail;
    }
    result.push(chain);
  }
  return result;
}
