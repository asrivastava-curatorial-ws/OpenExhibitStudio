// Floor plan geometry: the outline of each item, clearance zones, distances between outlines.

import type { FloorPlan, PlanItem, XY } from '../shared/planner';

const D = Math.PI / 180;
export const sub = (a: XY, b: XY): XY => [a[0] - b[0], a[1] - b[1]];
export const add = (a: XY, b: XY): XY => [a[0] + b[0], a[1] + b[1]];
export const mul = (a: XY, k: number): XY => [a[0] * k, a[1] * k];
export const dot = (a: XY, b: XY) => a[0] * b[0] + a[1] * b[1];
export const cross = (a: XY, b: XY) => a[0] * b[1] - a[1] * b[0];
export const len = (a: XY) => Math.hypot(a[0], a[1]);
export const dist = (a: XY, b: XY) => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** A point turned about an origin (degrees, clockwise on screen since y is down). */
export function rotate(p: XY, o: XY, deg: number): XY {
  const c = Math.cos(deg * D), s = Math.sin(deg * D), x = p[0] - o[0], y = p[1] - o[1];
  return [o[0] + x * c - y * s, o[1] + x * s + y * c];
}

/** Corners of a rectangle: from its corner (booths) or round its middle (exhibits, columns), turned by rot. */
export function rectCorners(at: XY, w: number, d: number, rot: number, centred: boolean, grow = 0, front = 0): XY[] {
  const x0 = (centred ? -w / 2 : 0) - grow, y0 = (centred ? -d / 2 : 0) - grow, x1 = (centred ? w / 2 : w) + grow, y1 = (centred ? d / 2 : d) + Math.max(grow, front);
  return ([[x0, y0], [x1, y0], [x1, y1], [x0, y1]] as XY[]).map((p) => rotate([at[0] + p[0], at[1] + p[1]], at, rot));
}

export function circlePts(c: XY, r: number, n = 24): XY[] {
  return Array.from({ length: n }, (_, i) => [c[0] + r * Math.cos((i / n) * Math.PI * 2), c[1] + r * Math.sin((i / n) * Math.PI * 2)] as XY);
}

/** The segments of a wall (closed walls go back to their start). */
export function wallSegments(w: Extract<PlanItem, { type: 'wall' }>): [XY, XY][] {
  const out: [XY, XY][] = [];
  for (let i = 1; i < w.pts.length; i++) out.push([w.pts[i - 1], w.pts[i]]);
  if (w.closed && w.pts.length > 2) out.push([w.pts[w.pts.length - 1], w.pts[0]]);
  return out;
}

/** A segment as a band of a thickness (a quad). */
export function segmentQuad(a: XY, b: XY, thick: number): XY[] {
  const l = dist(a, b) || 1, n: XY = [(-(b[1] - a[1]) / l) * (thick / 2), ((b[0] - a[0]) / l) * (thick / 2)];
  return [add(a, n), add(b, n), sub(b, n), sub(a, n)];
}

/** The outline an item takes on the floor (null for points, texts and paths). Walls give one per segment. */
export function outlines(it: PlanItem): XY[][] {
  switch (it.type) {
    case 'wall': return wallSegments(it).map(([a, b]) => segmentQuad(a, b, it.thick));
    case 'column': return [it.round ? circlePts(it.at, it.w / 2, 16) : rectCorners(it.at, it.w, it.d, 0, true)];
    case 'booth': return [rectCorners(it.at, it.w, it.d, it.rot, false)];
    case 'exhibit': return [it.round ? circlePts(it.at, Math.max(it.w, it.d) / 2) : rectCorners(it.at, it.w, it.d, it.rot, true)];
    case 'zone': return it.pts.length > 2 ? [it.pts] : [];
    default: return [];
  }
}

/** The space an exhibit needs: its footprint grown by its clearance, more at its front (its +y side). */
export function clearanceZone(it: Extract<PlanItem, { type: 'exhibit' }>): XY[] {
  if (it.round) {
    const r = Math.max(it.w, it.d) / 2 + Math.max(it.clearance, it.front ?? 0);
    return circlePts(it.at, r);
  }
  return rectCorners(it.at, it.w, it.d, it.rot, true, it.clearance, it.front ?? it.clearance);
}

/** The area in front of an exhibit where its visitors stand (width × front, on its +y side). */
export function frontZone(it: Extract<PlanItem, { type: 'exhibit' }>): XY[] {
  const f = it.front ?? it.clearance;
  if (it.round) return circlePts(it.at, Math.max(it.w, it.d) / 2 + f);
  const local: XY[] = [[-it.w / 2, it.d / 2], [it.w / 2, it.d / 2], [it.w / 2, it.d / 2 + f], [-it.w / 2, it.d / 2 + f]];
  return local.map((p) => rotate(add(it.at, p), it.at, it.rot));
}

export function polyArea(p: XY[]): number {
  let a = 0;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) a += p[j][0] * p[i][1] - p[i][0] * p[j][1];
  return Math.abs(a) / 2;
}

export function centroid(p: XY[]): XY {
  let x = 0, y = 0;
  for (const q of p) { x += q[0]; y += q[1]; }
  return [x / (p.length || 1), y / (p.length || 1)];
}

export function inPoly(p: XY, poly: XY[]): boolean {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > p[1]) !== (yj > p[1]) && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}

/** Closest point on a segment, and its distance. */
export function closestOnSeg(p: XY, a: XY, b: XY): { q: XY; d: number } {
  const ab = sub(b, a), l2 = dot(ab, ab) || 1;
  const t = Math.max(0, Math.min(1, dot(sub(p, a), ab) / l2));
  const q = add(a, mul(ab, t));
  return { q, d: dist(p, q) };
}

function segsCross(a: XY, b: XY, c: XY, d: XY): boolean {
  const d1 = cross(sub(b, a), sub(c, a)), d2 = cross(sub(b, a), sub(d, a)), d3 = cross(sub(d, c), sub(a, c)), d4 = cross(sub(d, c), sub(b, c));
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

/** Whether two outlines overlap (crossing edges, or one inside the other). */
export function polysOverlap(A: XY[], B: XY[]): boolean {
  for (let i = 0; i < A.length; i++) for (let j = 0; j < B.length; j++) if (segsCross(A[i], A[(i + 1) % A.length], B[j], B[(j + 1) % B.length])) return true;
  return inPoly(A[0], B) || inPoly(B[0], A);
}

/** Shortest distance between two outlines (0 when they overlap), with the closest points. */
export function polyDistance(A: XY[], B: XY[]): { d: number; a: XY; b: XY } {
  if (polysOverlap(A, B)) return { d: 0, a: A[0], b: A[0] };
  let best = { d: Infinity, a: A[0], b: B[0] };
  const edge = (P: XY[], Q: XY[], swap: boolean) => {
    for (const p of P) for (let j = 0; j < Q.length; j++) {
      const { q, d } = closestOnSeg(p, Q[j], Q[(j + 1) % Q.length]);
      if (d < best.d) best = swap ? { d, a: q, b: p } : { d, a: p, b: q };
    }
  };
  edge(A, B, false);
  edge(B, A, true);
  return best;
}

/** Outline shrunk towards its middle (so that touching neighbours do not count as overlapping). */
export function shrink(p: XY[], by: number): XY[] {
  const c = centroid(p);
  return p.map((q) => { const v = sub(q, c), l = len(v) || 1; return add(c, mul(v, Math.max(0, l - by) / l)); });
}

export function bboxOf(pts: XY[]): [XY, XY] {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of pts) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  return [[x0, y0], [x1, y1]];
}

/** Every point an item is drawn through (for extents and hit tests). */
export function itemPoints(it: PlanItem): XY[] {
  switch (it.type) {
    case 'wall': case 'zone': case 'path': return it.pts;
    case 'dim': {
      // With the dimension line beside them.
      const d = sub(it.b, it.a), l = len(d) || 1, n: XY = [(-d[1] / l) * it.offset, (d[0] / l) * it.offset];
      return [it.a, it.b, add(it.a, mul(n, 1.3)), add(it.b, mul(n, 1.3))];
    }
    case 'text': case 'service': case 'symbol': case 'door': return [it.at];
    case 'exhibit': return clearanceZone(it);
    default: return outlines(it).flat();
  }
}

/** The plan's extent: the hall and everything on it. */
export function planExtent(plan: FloorPlan): [XY, XY] {
  const pts: XY[] = [[0, 0], [plan.hall.w, plan.hall.d], ...plan.items.flatMap(itemPoints)];
  return bboxOf(pts);
}

/** Which item is under a point (topmost first), within a tolerance (mm). */
export function hitItem(plan: FloorPlan, p: XY, tol: number): PlanItem | null {
  const order: PlanItem['type'][] = ['text', 'symbol', 'service', 'dim', 'door', 'path', 'exhibit', 'column', 'booth', 'wall', 'zone'];
  for (const type of order) {
    for (let i = plan.items.length - 1; i >= 0; i--) {
      const it = plan.items[i];
      if (it.type !== type) continue;
      if (hits(it, p, tol)) return it;
    }
  }
  return null;
}

function hits(it: PlanItem, p: XY, tol: number): boolean {
  switch (it.type) {
    case 'text': return dist(p, it.at) < Math.max(tol, it.size * Math.max(1, it.text.length) * 0.3);
    case 'symbol': return dist(p, it.at) < Math.max(tol, it.size / 2);
    case 'service': return dist(p, it.at) < Math.max(tol, 250);
    case 'door': return dist(p, it.at) < Math.max(tol, it.width / 2);
    case 'dim': return closestOnSeg(p, it.a, it.b).d < tol * 1.5;
    case 'path': case 'wall': {
      const pts = it.type === 'wall' && it.closed ? [...it.pts, it.pts[0]] : it.pts;
      for (let i = 1; i < pts.length; i++) if (closestOnSeg(p, pts[i - 1], pts[i]).d < Math.max(tol, it.type === 'wall' ? it.thick / 2 : 0)) return true;
      return false;
    }
    default: return outlines(it).some((o) => inPoly(p, o));
  }
}
