// Geometry for the physics sandbox: polygons (area, centre, convex pieces for the physics), strokes (simplifying,
// recognising what was drawn), cutting and painting shapes, and the outlines of every kind of object.

import decomp from 'poly-decomp';
import * as PCns from 'polygon-clipping';
import type { SbObject } from '../../shared/model';

const PC = ((PCns as any).default ?? PCns) as typeof PCns;

export type P = [number, number];

/** Signed area (anticlockwise positive). */
export function area(poly: P[]): number {
  let a = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) a += poly[j][0] * poly[i][1] - poly[i][0] * poly[j][1];
  return a / 2;
}

export function centroid(poly: P[]): P {
  const a = area(poly);
  if (Math.abs(a) < 1e-12) {
    const n = poly.length || 1;
    return [poly.reduce((s, p) => s + p[0], 0) / n, poly.reduce((s, p) => s + p[1], 0) / n];
  }
  let cx = 0, cy = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const f = poly[j][0] * poly[i][1] - poly[i][0] * poly[j][1];
    cx += (poly[j][0] + poly[i][0]) * f;
    cy += (poly[j][1] + poly[i][1]) * f;
  }
  return [cx / (6 * a), cy / (6 * a)];
}

export function ccw(poly: P[]): P[] {
  return area(poly) < 0 ? [...poly].reverse() : poly;
}

export function pointInPoly(p: P, poly: P[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > p[1]) !== (yj > p[1]) && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function dist(a: P, b: P): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

export function pathLength(pts: P[]): number {
  let s = 0;
  for (let i = 1; i < pts.length; i++) s += dist(pts[i - 1], pts[i]);
  return s;
}

/** Ramer–Douglas–Peucker. */
export function simplify(pts: P[], tol: number): P[] {
  if (pts.length < 3) return pts.slice();
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack: [number, number][] = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    let best = -1, bi = -1;
    const [ax, ay] = pts[a], [bx, by] = pts[b];
    const dx = bx - ax, dy = by - ay;
    const len = Math.hypot(dx, dy);
    for (let i = a + 1; i < b; i++) {
      // Distance to the line (or to the point, when both ends are the same).
      const d = len < 1e-12 ? Math.hypot(pts[i][0] - ax, pts[i][1] - ay) : Math.abs(dy * pts[i][0] - dx * pts[i][1] + bx * ay - by * ax) / len;
      if (d > best) {
        best = d;
        bi = i;
      }
    }
    if (best > tol && bi > 0) {
      keep[bi] = 1;
      stack.push([a, bi], [bi, b]);
    }
  }
  return pts.filter((_, i) => keep[i]);
}

/** Simplifies a closed loop (no repeated last point): its corners. */
export function simplifyLoop(loop: P[], tol: number): P[] {
  if (loop.length < 4) return loop.slice();
  let k = 1, far = -1;
  loop.forEach((p, i) => {
    const d = dist(p, loop[0]);
    if (d > far) {
      far = d;
      k = i;
    }
  });
  const a = simplify(loop.slice(0, k + 1), tol);
  const b = simplify([...loop.slice(k), loop[0]], tol);
  return [...a, ...b.slice(1, -1)];
}

export function convexHull(points: P[]): P[] {
  const pts = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (pts.length < 3) return pts;
  const cross = (o: P, a: P, b: P) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: P[] = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: P[] = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}

/** Convex pieces of a simple polygon, each with at most `max` corners (the physics needs convex pieces). */
export function convexPieces(poly: P[], max = 8): P[][] {
  let p = ccw(poly.map((x) => [x[0], x[1]] as P));
  decomp.removeDuplicatePoints(p, 1e-6);
  decomp.removeCollinearPoints(p, 0.005);
  if (p.length < 3) return [];
  let pieces: P[][];
  if (isConvex(p)) pieces = [p];
  else {
    try {
      pieces = decomp.isSimple(p) ? decomp.quickDecomp(p) : [convexHull(p)];
    } catch {
      pieces = [convexHull(p)];
    }
  }
  const out: P[][] = [];
  for (const piece of pieces) {
    const q = ccw(piece);
    if (Math.abs(area(q)) < 1e-6) continue;
    if (q.length <= max) out.push(q);
    else {
      // A fan of pieces from the first corner.
      for (let i = 1; i < q.length - 1; i += max - 2) {
        const part = [q[0], ...q.slice(i, Math.min(q.length, i + max - 1))];
        if (part.length >= 3 && Math.abs(area(part)) > 1e-6) out.push(part);
      }
    }
  }
  return out;
}

export function isConvex(p: P[]): boolean {
  let sign = 0;
  for (let i = 0; i < p.length; i++) {
    const a = p[i], b = p[(i + 1) % p.length], c = p[(i + 2) % p.length];
    const z = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
    if (Math.abs(z) < 1e-12) continue;
    const s = Math.sign(z);
    if (sign && s !== sign) return false;
    sign = s;
  }
  return true;
}

/** An object's outline in its own coordinates (circles and gears as many-sided polygons). */
export function localOutline(o: SbObject, sides = 40): P[] {
  switch (o.kind) {
    case 'circle': {
      const r = o.radius ?? 0.5;
      return Array.from({ length: sides }, (_, i) => [r * Math.cos((i / sides) * Math.PI * 2), r * Math.sin((i / sides) * Math.PI * 2)] as P);
    }
    case 'gear':
      return gearOutline(o.radius ?? 0.5, o.teeth ?? 16);
    case 'box': {
      const w = (o.w ?? 1) / 2, h = (o.h ?? 1) / 2;
      return [[-w, -h], [w, -h], [w, h], [-w, h]];
    }
    case 'polygon':
      return (o.points ?? []).map((p) => [p[0], p[1]] as P);
    default:
      return [];
  }
}

/** A gear's outline: teeth as trapezoids around a hub. */
export function gearOutline(r: number, teeth: number): P[] {
  const out: P[] = [];
  const depth = Math.min(r * 0.25, (Math.PI * r) / teeth * 0.9);
  const root = r - depth;
  for (let i = 0; i < teeth; i++) {
    const a = (i / teeth) * Math.PI * 2;
    const step = (Math.PI * 2) / teeth;
    for (const [f, rad] of [[0, root], [0.18, r], [0.5, r], [0.68, root]] as [number, number][]) {
      out.push([rad * Math.cos(a + f * step), rad * Math.sin(a + f * step)]);
    }
  }
  return out;
}

export function toWorld(o: { x: number; y: number; angle: number }, p: P): P {
  const c = Math.cos(o.angle), s = Math.sin(o.angle);
  return [o.x + p[0] * c - p[1] * s, o.y + p[0] * s + p[1] * c];
}

export function toLocal(o: { x: number; y: number; angle: number }, p: P): P {
  const c = Math.cos(o.angle), s = Math.sin(o.angle);
  const dx = p[0] - o.x, dy = p[1] - o.y;
  return [dx * c + dy * s, -dx * s + dy * c];
}

export function worldOutline(o: SbObject, sides = 40): P[] {
  return localOutline(o, sides).map((p) => toWorld(o, p));
}

/** A polygon object made from a world outline: centred on its centre of area. */
export function polygonFrom(world: P[]): { x: number; y: number; points: P[] } {
  const poly = ccw(world);
  const [cx, cy] = centroid(poly);
  return { x: cx, y: cy, points: poly.map((p) => [p[0] - cx, p[1] - cy] as P) };
}

// ---------------------------------------------------------------- what a stroke is

export type Gesture =
  | { kind: 'tap'; at: P }
  | { kind: 'circle'; at: P; r: number }
  | { kind: 'box'; at: P; w: number; h: number; angle: number }
  | { kind: 'polygon'; points: P[] }
  | { kind: 'zigzag'; from: P; to: P }
  | { kind: 'scribble'; at: P; r: number }
  | { kind: 'line'; points: P[] };

/**
 * What a sketch-tool stroke is: a tap; a closed loop that is round (circle), four-cornered and nearly a rectangle
 * (box) or any other outline (polygon); a zig-zag (a spring between its ends); a scribble (rubs out what is
 * under it); or another open line (a track). `px` is screen pixels per metre.
 */
export function recognize(stroke: P[], px: number): Gesture {
  const pts = stroke.filter((p, i) => i === 0 || dist(p, stroke[i - 1]) > 0.5 / px);
  const len = pathLength(pts);
  if (pts.length < 3 || len * px < 8) return { kind: 'tap', at: pts[0] ?? stroke[0] };
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
  const diag = Math.hypot(maxX - minX, maxY - minY);
  const closed = dist(pts[0], pts[pts.length - 1]) < Math.max(14 / px, diag * 0.22) && len * px > 36;
  // Turns: how often the stroke reverses direction (along its main axis).
  const simple = simplify(pts, 3 / px);
  let reversals = 0;
  let prevTurn = 0;
  for (let i = 1; i < simple.length - 1; i++) {
    const a = simple[i - 1], b = simple[i], c = simple[i + 1];
    const z = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
    const ang = Math.abs(Math.atan2(z, (b[0] - a[0]) * (c[0] - b[0]) + (b[1] - a[1]) * (c[1] - b[1])));
    if (ang > 1.9) {
      const s = Math.sign(z);
      if (s && s !== prevTurn) reversals++;
      prevTurn = s || prevTurn;
    }
  }
  if (!closed && reversals >= 4) {
    // Back and forth across one place (scribble) or travelling (zig-zag).
    const travel = dist(pts[0], pts[pts.length - 1]);
    if (travel < diag * 0.6 && len > diag * 2.5) return { kind: 'scribble', at: [(minX + maxX) / 2, (minY + maxY) / 2], r: diag / 2 };
    if (travel >= diag * 0.6 && len > travel * 1.5) return { kind: 'zigzag', from: pts[0], to: pts[pts.length - 1] };
  }
  if (closed) {
    const loop = pts.slice(0, -1).length >= 3 ? pts : pts;
    const c = centroid(ccw(loop));
    const rs = loop.map((p) => dist(p, c));
    const mean = rs.reduce((s, r) => s + r, 0) / rs.length;
    const sd = Math.sqrt(rs.reduce((s, r) => s + (r - mean) ** 2, 0) / rs.length);
    if (mean > 0 && sd / mean < 0.13) return { kind: 'circle', at: c, r: mean };
    const outline = simplifyLoop(loop, Math.max(4 / px, diag * 0.07));
    const rect = minRect(loop);
    const fill = Math.abs(area(loop)) / (rect.w * rect.h || 1);
    if (outline.length >= 4 && outline.length <= 5 && fill > 0.82) return { kind: 'box', at: rect.c, w: rect.w, h: rect.h, angle: rect.angle };
    const poly = simplifyLoop(loop, 2 / px);
    if (poly.length >= 3 && Math.abs(area(poly)) * px * px > 60) return { kind: 'polygon', points: ccw(poly) };
    return { kind: 'tap', at: c };
  }
  return { kind: 'line', points: simplify(pts, 2 / px) };
}

/** The smallest rectangle around points (rotating calipers over the hull). */
export function minRect(points: P[]): { c: P; w: number; h: number; angle: number } {
  const hull = convexHull(points);
  let best = { c: [0, 0] as P, w: 0, h: 0, angle: 0, area: Infinity };
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i], b = hull[(i + 1) % hull.length];
    const ang = Math.atan2(b[1] - a[1], b[0] - a[0]);
    const cs = Math.cos(-ang), sn = Math.sin(-ang);
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const p of hull) {
      const x = p[0] * cs - p[1] * sn, y = p[0] * sn + p[1] * cs;
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
      y0 = Math.min(y0, y);
      y1 = Math.max(y1, y);
    }
    const ar = (x1 - x0) * (y1 - y0);
    if (ar < best.area) {
      const mx = (x0 + x1) / 2, my = (y0 + y1) / 2;
      const c2 = Math.cos(ang), s2 = Math.sin(ang);
      best = { c: [mx * c2 - my * s2, mx * s2 + my * c2], w: x1 - x0, h: y1 - y0, angle: ang, area: ar };
    }
  }
  // Prefer the angle nearest level.
  let { w, h, angle } = best;
  while (angle > Math.PI / 4) {
    angle -= Math.PI / 2;
    [w, h] = [h, w];
  }
  while (angle < -Math.PI / 4) {
    angle += Math.PI / 2;
    [w, h] = [h, w];
  }
  return { c: best.c, w, h, angle };
}

/** A thick line along points (a track or ramp): its outline. */
export function strokeOutline(pts: P[], width: number): P[] {
  if (pts.length < 2) return [];
  const hw = width / 2;
  const left: P[] = [], right: P[] = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
    let dx = b[0] - a[0], dy = b[1] - a[1];
    const l = Math.hypot(dx, dy) || 1;
    dx /= l;
    dy /= l;
    left.push([pts[i][0] - dy * hw, pts[i][1] + dx * hw]);
    right.push([pts[i][0] + dy * hw, pts[i][1] - dx * hw]);
  }
  return ccw([...left, ...right.reverse()]);
}

/** Outlines of a brush stroke (circles of radius r along points, joined). */
export function brushOutlines(pts: P[], r: number): P[][] {
  const ring = (c: P): P[] => Array.from({ length: 14 }, (_, i) => [c[0] + r * Math.cos((i / 14) * Math.PI * 2), c[1] + r * Math.sin((i / 14) * Math.PI * 2)] as P);
  const step = r * 0.6;
  const dots: P[] = [];
  for (let i = 0; i < pts.length; i++) {
    if (i === 0) dots.push(pts[0]);
    else {
      const a = pts[i - 1], b = pts[i];
      const n = Math.max(1, Math.ceil(dist(a, b) / step));
      for (let k = 1; k <= n; k++) dots.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
    }
  }
  const polys = dots.map((d) => [ring(d)] as PCns.Polygon);
  let acc: PCns.MultiPolygon = [polys[0]];
  for (let i = 1; i < polys.length; i += 40) acc = PC.union(acc, ...polys.slice(i, i + 40));
  return acc.map((poly) => ccw(simplify(poly[0].slice(0, -1) as P[], r * 0.05)));
}

/** Cuts world outlines with a knife stroke: the pieces left (each an outline), or null when it does not cut. */
export function cutOutline(outline: P[], knife: P[], gap: number): P[][] | null {
  const band = strokeOutline(knife, gap);
  if (band.length < 3) return null;
  const close = (r: P[]) => [...r, r[0]];
  const res = PC.difference([close(outline)], [close(band)]);
  if (res.length < 2) return null;
  return res.map((poly) => ccw(poly[0].slice(0, -1) as P[])).filter((r) => Math.abs(area(r)) > gap * gap);
}

/** What is left of an outline after rubbing out a brush stroke (each piece an outline). */
export function eraseOutline(outline: P[], rub: P[][]): P[][] {
  const close = (r: P[]) => [...r, r[0]];
  const res = PC.difference([close(outline)], ...rub.map((r) => [close(r)] as PCns.Polygon));
  return res.map((poly) => ccw(poly[0].slice(0, -1) as P[])).filter((r) => Math.abs(area(r)) > 1e-4);
}

/** Points filling an outline on a grid (for turning a shape into water). */
export function fillPoints(outline: P[], spacing: number): P[] {
  const xs = outline.map((p) => p[0]), ys = outline.map((p) => p[1]);
  const out: P[] = [];
  for (let y = Math.min(...ys) + spacing / 2; y < Math.max(...ys); y += spacing) {
    for (let x = Math.min(...xs) + spacing / 2; x < Math.max(...xs); x += spacing) if (pointInPoly([x, y], outline)) out.push([x, y]);
  }
  return out;
}

/** Distance from a point to a segment. */
export function segDist(p: P, a: P, b: P): number {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2)) : 0;
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

/** One outline around several overlapping outlines (the largest piece). */
export function unionOutline(parts: P[][]): P[] {
  const close = (r: P[]) => [...r, r[0]];
  const polys = parts.map((r) => [close(ccw(r))] as PCns.Polygon);
  if (!polys.length) return [];
  const res = PC.union(polys[0], ...polys.slice(1));
  let best: P[] = [];
  for (const poly of res) {
    const ring = ccw(poly[0].slice(0, -1) as P[]);
    if (Math.abs(area(ring)) > Math.abs(area(best))) best = ring;
  }
  return best;
}

/** A rectangle's outline: centre, size, turn. */
export function rectOutline(cx: number, cy: number, w: number, h: number, angle = 0): P[] {
  const c = Math.cos(angle), s = Math.sin(angle);
  return ([[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]] as P[]).map(([x, y]) => [cx + x * c - y * s, cy + x * s + y * c] as P);
}

export function circleOutline(cx: number, cy: number, r: number, sides = 40): P[] {
  return Array.from({ length: sides }, (_, i) => [cx + r * Math.cos((i / sides) * Math.PI * 2), cy + r * Math.sin((i / sides) * Math.PI * 2)] as P);
}
