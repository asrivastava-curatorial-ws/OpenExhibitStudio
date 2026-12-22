// Shapes of design objects as path data in the object's own coordinates (points, y down): rectangles with round,
// scalloped or chamfered corners, ellipses with pies and arcs, polygons, stars and complex stars, spirals, graph
// paper, the basic-shapes library (arrows, flowchart symbols, banners, callouts …), arrowheads, dimension lines.

import { parsePath, toPathData, fitCurve, type Seg } from '../engine/anim/geom';
import type { DObj, DRect, DEllipse, DPolygon, DSpiral, DGraph, Mat } from '../shared/design';

const K = 0.5522847498;
const f = (n: number) => +n.toFixed(3);

export function rectD(o: Pick<DRect, 'w' | 'h' | 'corners' | 'cornerKind'>): string {
  let { w, h } = o;
  let x = 0, y = 0;
  if (w < 0) [x, w] = [w, -w];
  if (h < 0) [y, h] = [h, -h];
  const lim = Math.min(w, h) / 2;
  const [r0, r1, r2, r3] = (o.corners ?? [0, 0, 0, 0]).map((r) => Math.max(0, Math.min(r, lim)));
  const kind = o.cornerKind ?? 'round';
  if (!r0 && !r1 && !r2 && !r3) return `M${f(x)} ${f(y)}H${f(x + w)}V${f(y + h)}H${f(x)}Z`;
  if (kind === 'scallop') return scallopD(x, y, w, h, [r0, r1, r2, r3]);
  const segs: Seg[] = [];
  // Corners clockwise from the top right: each from where it starts to where it ends, around the corner point.
  const corner = (cx: number, cy: number, r: number, from: [number, number], to: [number, number]) => {
    if (!r) {
      segs.push({ c: 'L', x: cx, y: cy });
      return;
    }
    segs.push({ c: 'L', x: from[0], y: from[1] });
    if (kind === 'chamfer') segs.push({ c: 'L', x: to[0], y: to[1] });
    else segs.push({ c: 'C', x1: from[0] + (cx - from[0]) * K, y1: from[1] + (cy - from[1]) * K, x2: to[0] + (cx - to[0]) * K, y2: to[1] + (cy - to[1]) * K, x: to[0], y: to[1] });
  };
  segs.push({ c: 'M', x: x + r0, y });
  corner(x + w, y, r1, [x + w - r1, y], [x + w, y + r1]);
  corner(x + w, y + h, r2, [x + w, y + h - r2], [x + w - r2, y + h]);
  corner(x, y + h, r3, [x + r3, y + h], [x, y + h - r3]);
  corner(x, y, r0, [x, y + r0], [x + r0, y]);
  segs.push({ c: 'Z' });
  return toPathData(segs, 3);
}

/** Scalloped corners: quarter circles cut into each corner. */
function scallopD(x: number, y: number, w: number, h: number, r: number[]): string {
  const segs: Seg[] = [{ c: 'M', x: x + r[0], y }];
  const arc = (cx: number, cy: number, rr: number, a0: number, a1: number) => {
    // A quarter circle around (cx, cy) from angle a0 to a1 (radians).
    const k = (4 / 3) * Math.tan((a1 - a0) / 4);
    const p0 = [cx + rr * Math.cos(a0), cy + rr * Math.sin(a0)], p1 = [cx + rr * Math.cos(a1), cy + rr * Math.sin(a1)];
    segs.push({ c: 'L', x: p0[0], y: p0[1] });
    segs.push({ c: 'C', x1: p0[0] - k * rr * Math.sin(a0), y1: p0[1] + k * rr * Math.cos(a0), x2: p1[0] + k * rr * Math.sin(a1), y2: p1[1] - k * rr * Math.cos(a1), x: p1[0], y: p1[1] });
  };
  const H = Math.PI / 2;
  if (r[1]) arc(x + w, y, r[1], Math.PI, H); else segs.push({ c: 'L', x: x + w, y });
  if (r[2]) arc(x + w, y + h, r[2], -H, -Math.PI); else segs.push({ c: 'L', x: x + w, y: y + h });
  if (r[3]) arc(x, y + h, r[3], 0, -H); else segs.push({ c: 'L', x, y: y + h });
  if (r[0]) arc(x, y, r[0], H, 0); else segs.push({ c: 'L', x, y });
  segs.push({ c: 'Z' });
  return toPathData(segs, 3);
}

/** An elliptical arc from a0 to a1 (degrees, clockwise from 3 o'clock) as cubic segments. */
function arcSegs(cx: number, cy: number, rx: number, ry: number, a0: number, a1: number, move: boolean): Seg[] {
  const out: Seg[] = [];
  let span = a1 - a0;
  while (span <= 0) span += 360;
  const n = Math.max(1, Math.ceil(span / 90));
  const step = ((span / n) * Math.PI) / 180;
  let a = (a0 * Math.PI) / 180;
  if (move) out.push({ c: 'M', x: cx + rx * Math.cos(a), y: cy + ry * Math.sin(a) });
  for (let i = 0; i < n; i++) {
    const b = a + step, k = (4 / 3) * Math.tan(step / 4);
    out.push({
      c: 'C', x1: cx + rx * (Math.cos(a) - k * Math.sin(a)), y1: cy + ry * (Math.sin(a) + k * Math.cos(a)),
      x2: cx + rx * (Math.cos(b) + k * Math.sin(b)), y2: cy + ry * (Math.sin(b) - k * Math.cos(b)), x: cx + rx * Math.cos(b), y: cy + ry * Math.sin(b),
    });
    a = b;
  }
  return out;
}

export function ellipseD(o: Pick<DEllipse, 'w' | 'h' | 'mode' | 'start' | 'end'>): string {
  const rx = Math.abs(o.w) / 2, ry = Math.abs(o.h) / 2, cx = o.w / 2, cy = o.h / 2;
  const mode = o.mode ?? 'ellipse';
  if (mode === 'ellipse') return toPathData([...arcSegs(cx, cy, rx, ry, 0, 360, true), { c: 'Z' }], 3);
  const segs = arcSegs(cx, cy, rx, ry, o.start ?? 0, o.end ?? 270, true);
  if (mode === 'pie') segs.push({ c: 'L', x: cx, y: cy }, { c: 'Z' });
  return toPathData(segs, 3);
}

export function polygonD(o: Pick<DPolygon, 'w' | 'h' | 'points' | 'sharpness' | 'complex'>): string {
  const n = Math.max(3, Math.min(500, Math.round(o.points)));
  const rx = o.w / 2, ry = o.h / 2;
  const at = (i: number, r = 1): [number, number] => {
    const a = -Math.PI / 2 + (i * 2 * Math.PI) / n;
    return [rx + rx * r * Math.cos(a), ry + ry * r * Math.sin(a)];
  };
  if (o.complex) {
    // A star polygon {n/m}: lines to every m-th point (several loops when n and m share a factor).
    const m = Math.max(2, Math.min(Math.floor((n - 1) / 2), 2 + Math.round((o.sharpness ?? 0.5) * (Math.floor((n - 1) / 2) - 2))));
    const g = gcd(n, m), loop = n / g;
    const segs: Seg[] = [];
    for (let s = 0; s < g; s++) {
      for (let i = 0; i < loop; i++) {
        const [x, y] = at(s + i * m);
        segs.push({ c: i ? 'L' : 'M', x, y } as Seg);
      }
      segs.push({ c: 'Z' });
    }
    return toPathData(segs, 3);
  }
  const s = Math.max(0, Math.min(0.99, o.sharpness ?? 0));
  const segs: Seg[] = [];
  if (!s) for (let i = 0; i < n; i++) {
    const [x, y] = at(i);
    segs.push({ c: i ? 'L' : 'M', x, y } as Seg);
  }
  else {
    // A star: inner points between the outer ones, pulled in by the sharpness.
    const inner = Math.cos(Math.PI / n) * (1 - s);
    for (let i = 0; i < n; i++) {
      const [x, y] = at(i);
      segs.push({ c: i ? 'L' : 'M', x, y } as Seg);
      const [ix, iy] = at(i + 0.5, inner);
      segs.push({ c: 'L', x: ix, y: iy });
    }
  }
  segs.push({ c: 'Z' });
  return toPathData(segs, 3);
}

const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);

/** A spiral from the centre: expansion 1 is even (Archimedean), larger values widen outward (logarithmic). */
export function spiralD(o: Pick<DSpiral, 'w' | 'h' | 'turns' | 'expansion'>): string {
  const turns = Math.max(0.25, Math.min(100, o.turns));
  const e = Math.max(1, o.expansion ?? 1);
  const pts: [number, number][] = [];
  const n = Math.ceil(turns * 72);
  const cx = o.w / 2, cy = o.h / 2;
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const r = e === 1 ? t : (Math.pow(e, t * turns) - 1) / (Math.pow(e, turns) - 1);
    const a = t * turns * 2 * Math.PI;
    pts.push([cx + (o.w / 2) * r * Math.cos(a), cy + (o.h / 2) * r * Math.sin(a)]);
  }
  return toPathData(fitCurve(pts, Math.max(0.05, Math.min(o.w, o.h) / 2000)), 3);
}

/** Graph paper: one closed rectangle per cell (so each can take its own fill once ungrouped). */
export function graphD(o: Pick<DGraph, 'w' | 'h' | 'cols' | 'rows'>): string {
  const cw = o.w / Math.max(1, o.cols), ch = o.h / Math.max(1, o.rows);
  let d = '';
  for (let r = 0; r < o.rows; r++) for (let c = 0; c < o.cols; c++) d += `M${f(c * cw)} ${f(r * ch)}h${f(cw)}v${f(ch)}h${f(-cw)}Z`;
  return d;
}

// ---------------------------------------------------------------- the basic-shapes library

type Maker = (w: number, h: number) => string;

const poly = (pts: [number, number][]) => 'M' + pts.map(([x, y]) => `${f(x)} ${f(y)}`).join('L') + 'Z';

/** Basic shapes by group, each drawn to fill w × h. */
export const BASIC_SHAPES: Record<string, Record<string, Maker>> = {
  Arrows: {
    'Arrow right': (w, h) => poly([[0, h * 0.3], [w * 0.6, h * 0.3], [w * 0.6, 0], [w, h / 2], [w * 0.6, h], [w * 0.6, h * 0.7], [0, h * 0.7]]),
    'Arrow left': (w, h) => poly([[w, h * 0.3], [w * 0.4, h * 0.3], [w * 0.4, 0], [0, h / 2], [w * 0.4, h], [w * 0.4, h * 0.7], [w, h * 0.7]]),
    'Arrow up': (w, h) => poly([[w * 0.3, h], [w * 0.3, h * 0.4], [0, h * 0.4], [w / 2, 0], [w, h * 0.4], [w * 0.7, h * 0.4], [w * 0.7, h]]),
    'Arrow down': (w, h) => poly([[w * 0.3, 0], [w * 0.3, h * 0.6], [0, h * 0.6], [w / 2, h], [w, h * 0.6], [w * 0.7, h * 0.6], [w * 0.7, 0]]),
    'Double arrow': (w, h) => poly([[0, h / 2], [w * 0.25, 0], [w * 0.25, h * 0.3], [w * 0.75, h * 0.3], [w * 0.75, 0], [w, h / 2], [w * 0.75, h], [w * 0.75, h * 0.7], [w * 0.25, h * 0.7], [w * 0.25, h]]),
    Chevron: (w, h) => poly([[0, 0], [w * 0.7, 0], [w, h / 2], [w * 0.7, h], [0, h], [w * 0.3, h / 2]]),
    Pentagon: (w, h) => poly([[0, 0], [w * 0.75, 0], [w, h / 2], [w * 0.75, h], [0, h]]),
    'Curved arrow': (w, h) => `M0 ${f(h)}C0 ${f(h * 0.35)} ${f(w * 0.3)} ${f(h * 0.2)} ${f(w * 0.7)} ${f(h * 0.2)}V0L${f(w)} ${f(h * 0.35)}L${f(w * 0.7)} ${f(h * 0.7)}V${f(h * 0.5)}C${f(w * 0.4)} ${f(h * 0.5)} ${f(w * 0.25)} ${f(h * 0.65)} ${f(w * 0.25)} ${f(h)}Z`,
  },
  Flowchart: {
    Process: (w, h) => poly([[0, 0], [w, 0], [w, h], [0, h]]),
    Decision: (w, h) => poly([[w / 2, 0], [w, h / 2], [w / 2, h], [0, h / 2]]),
    Terminator: (w, h) => rectD({ w, h, corners: [h / 2, h / 2, h / 2, h / 2], cornerKind: 'round' }),
    Data: (w, h) => poly([[w * 0.2, 0], [w, 0], [w * 0.8, h], [0, h]]),
    Document: (w, h) => `M0 0H${f(w)}V${f(h * 0.85)}C${f(w * 0.75)} ${f(h * 0.7)} ${f(w * 0.5)} ${f(h * 1.05)} ${f(w * 0.25)} ${f(h * 0.95)}S0 ${f(h * 0.85)} 0 ${f(h * 0.85)}Z`,
    'Predefined process': (w, h) => poly([[0, 0], [w, 0], [w, h], [0, h]]) + `M${f(w * 0.1)} 0V${f(h)}M${f(w * 0.9)} 0V${f(h)}`,
    Preparation: (w, h) => poly([[w * 0.2, 0], [w * 0.8, 0], [w, h / 2], [w * 0.8, h], [w * 0.2, h], [0, h / 2]]),
    'Manual input': (w, h) => poly([[0, h * 0.3], [w, 0], [w, h], [0, h]]),
    Connector: (w, h) => ellipseD({ w, h }),
    Delay: (w, h) => `M0 0H${f(w / 2)}C${f(w / 2 + (w / 2) * K * 1.8)} 0 ${f(w)} ${f(h * 0.2)} ${f(w)} ${f(h / 2)}C${f(w)} ${f(h * 0.8)} ${f(w / 2 + (w / 2) * K * 1.8)} ${f(h)} ${f(w / 2)} ${f(h)}H0Z`,
  },
  Banners: {
    Ribbon: (w, h) => poly([[0, h * 0.25], [w * 0.15, h * 0.25], [w * 0.15, 0], [w * 0.85, 0], [w * 0.85, h * 0.25], [w, h * 0.25], [w * 0.92, h * 0.55], [w, h * 0.85], [w * 0.85, h * 0.85], [w * 0.85, h * 0.6], [w * 0.15, h * 0.6], [w * 0.15, h * 0.85], [0, h * 0.85], [w * 0.08, h * 0.55]]),
    Flag: (w, h) => `M0 0C${f(w * 0.3)} ${f(-h * 0.15)} ${f(w * 0.6)} ${f(h * 0.15)} ${f(w)} 0V${f(h * 0.75)}C${f(w * 0.6)} ${f(h * 0.9)} ${f(w * 0.3)} ${f(h * 0.6)} 0 ${f(h * 0.75)}Z`,
    Scroll: (w, h) => rectD({ w, h: h * 0.8, corners: [h * 0.1, h * 0.1, h * 0.1, h * 0.1] }) + ellipseD({ w: h * 0.2, h: h * 0.2 }),
  },
  Callouts: {
    'Speech bubble': (w, h) => `M0 0H${f(w)}V${f(h * 0.7)}H${f(w * 0.45)}L${f(w * 0.2)} ${f(h)}L${f(w * 0.25)} ${f(h * 0.7)}H0Z`,
    'Rounded bubble': (w, h) => {
      const r = Math.min(w, h * 0.7) * 0.15;
      return rectD({ w, h: h * 0.7, corners: [r, r, r, r] }).replace(/Z$/, '') + `Z M${f(w * 0.2)} ${f(h * 0.68)}L${f(w * 0.15)} ${f(h)}L${f(w * 0.4)} ${f(h * 0.68)}Z`;
    },
    'Thought bubble': (w, h) => ellipseD({ w, h: h * 0.7 }) + transformD(ellipseD({ w: w * 0.12, h: h * 0.1 }), translate(w * 0.15, h * 0.76)) + transformD(ellipseD({ w: w * 0.06, h: h * 0.07 }), translate(w * 0.06, h * 0.9)),
    'Line callout': (w, h) => `M0 0H${f(w)}V${f(h * 0.6)}H0ZM${f(w * 0.3)} ${f(h * 0.6)}L${f(w * 0.05)} ${f(h)}`,
  },
  Symbols: {
    Heart: (w, h) => `M${f(w / 2)} ${f(h)}C${f(w * 0.1)} ${f(h * 0.7)} 0 ${f(h * 0.45)} 0 ${f(h * 0.28)}C0 ${f(h * 0.1)} ${f(w * 0.15)} 0 ${f(w * 0.28)} 0C${f(w * 0.4)} 0 ${f(w * 0.47)} ${f(h * 0.08)} ${f(w / 2)} ${f(h * 0.18)}C${f(w * 0.53)} ${f(h * 0.08)} ${f(w * 0.6)} 0 ${f(w * 0.72)} 0C${f(w * 0.85)} 0 ${f(w)} ${f(h * 0.1)} ${f(w)} ${f(h * 0.28)}C${f(w)} ${f(h * 0.45)} ${f(w * 0.9)} ${f(h * 0.7)} ${f(w / 2)} ${f(h)}Z`,
    Plus: (w, h) => poly([[w * 0.35, 0], [w * 0.65, 0], [w * 0.65, h * 0.35], [w, h * 0.35], [w, h * 0.65], [w * 0.65, h * 0.65], [w * 0.65, h], [w * 0.35, h], [w * 0.35, h * 0.65], [0, h * 0.65], [0, h * 0.35], [w * 0.35, h * 0.35]]),
    Lightning: (w, h) => poly([[w * 0.55, 0], [w * 0.1, h * 0.55], [w * 0.45, h * 0.55], [w * 0.3, h], [w * 0.9, h * 0.4], [w * 0.55, h * 0.4], [w * 0.75, 0]]),
    Moon: (w, h) => `M${f(w * 0.6)} 0C${f(w * 0.25)} ${f(h * 0.1)} 0 ${f(h * 0.3)} 0 ${f(h / 2)}C0 ${f(h * 0.78)} ${f(w * 0.25)} ${f(h)} ${f(w * 0.6)} ${f(h)}C${f(w * 0.8)} ${f(h)} ${f(w * 0.95)} ${f(h * 0.92)} ${f(w)} ${f(h * 0.85)}C${f(w * 0.6)} ${f(h * 0.85)} ${f(w * 0.35)} ${f(h * 0.68)} ${f(w * 0.35)} ${f(h / 2)}C${f(w * 0.35)} ${f(h * 0.32)} ${f(w * 0.6)} ${f(h * 0.15)} ${f(w)} ${f(h * 0.15)}C${f(w * 0.95)} ${f(h * 0.08)} ${f(w * 0.8)} 0 ${f(w * 0.6)} 0Z`,
    Frame: (w, h) => poly([[0, 0], [w, 0], [w, h], [0, h]]) + poly([[w * 0.12, h * 0.12], [w * 0.12, h * 0.88], [w * 0.88, h * 0.88], [w * 0.88, h * 0.12]]),
    'No entry': (w, h) => ellipseD({ w, h }) + `M${f(w * 0.2)} ${f(h * 0.42)}H${f(w * 0.8)}V${f(h * 0.58)}H${f(w * 0.2)}Z`,
  },
};

// ---------------------------------------------------------------- arrowheads

/** Arrowheads in units of the line width, pointing along +x with the tip at (0, 0). */
export const ARROWS: Record<string, { d: string; fill: boolean; back: number }> = {
  triangle: { d: 'M0 0L-5 -2.5L-5 2.5Z', fill: true, back: 4 },
  open: { d: 'M-5 -3L0 0L-5 3', fill: false, back: 0.5 },
  barbed: { d: 'M0 0L-6 -3L-4.5 0L-6 3Z', fill: true, back: 4 },
  circle: { d: 'M0 0C0 -1.4 -1.1 -2.5 -2.5 -2.5S-5 -1.4 -5 0-3.9 2.5 -2.5 2.5 0 1.4 0 0Z', fill: true, back: 2.5 },
  square: { d: 'M0 -2L-4 -2L-4 2L0 2Z', fill: true, back: 2 },
  diamond: { d: 'M0 0L-3 -2.5L-6 0L-3 2.5Z', fill: true, back: 3 },
  bar: { d: 'M0 -3L0 3', fill: false, back: 0 },
};

// ---------------------------------------------------------------- objects

/** The path of a drawn shape in its own coordinates; null for texts, pictures, groups and the like. */
export function shapeD(o: DObj): string | null {
  switch (o.type) {
    case 'rect': return rectD(o);
    case 'ellipse': return ellipseD(o);
    case 'polygon': return polygonD(o);
    case 'spiral': return spiralD(o);
    case 'graph': return graphD(o);
    case 'path': return o.d;
    case 'connector': return connectorD(o.a, o.b, o.route);
    default: return null;
  }
}

/** A connector between two points: straight, an elbow (horizontal then vertical) or an S curve. */
export function connectorD(a: { x: number; y: number }, b: { x: number; y: number }, route: string): string {
  if (route === 'elbow') {
    const mx = (a.x + b.x) / 2;
    return `M${f(a.x)} ${f(a.y)}H${f(mx)}V${f(b.y)}H${f(b.x)}`;
  }
  if (route === 'curved') {
    const mx = (a.x + b.x) / 2;
    return `M${f(a.x)} ${f(a.y)}C${f(mx)} ${f(a.y)} ${f(mx)} ${f(b.y)} ${f(b.x)} ${f(b.y)}`;
  }
  return `M${f(a.x)} ${f(a.y)}L${f(b.x)} ${f(b.y)}`;
}

// ---------------------------------------------------------------- matrices

export function mul(m: Mat, n: Mat): Mat {
  return [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
}
export function inv(m: Mat): Mat {
  const det = m[0] * m[3] - m[1] * m[2] || 1e-12;
  return [m[3] / det, -m[1] / det, -m[2] / det, m[0] / det, (m[2] * m[5] - m[3] * m[4]) / det, (m[1] * m[4] - m[0] * m[5]) / det];
}
export const ap = (m: Mat, x: number, y: number): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
export const translate = (x: number, y: number): Mat => [1, 0, 0, 1, x, y];
export const scale = (sx: number, sy: number, cx = 0, cy = 0): Mat => [sx, 0, 0, sy, cx - sx * cx, cy - sy * cy];
export function rotate(deg: number, cx = 0, cy = 0): Mat {
  const a = (deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  return [c, s, -s, c, cx - c * cx + s * cy, cy - s * cx - c * cy];
}
export function skew(degX: number, degY: number, cx = 0, cy = 0): Mat {
  const tx = Math.tan((degX * Math.PI) / 180), ty = Math.tan((degY * Math.PI) / 180);
  return mul(translate(cx, cy), mul([1, ty, tx, 1, 0, 0], translate(-cx, -cy)));
}
/** Rotation (degrees), scale and skew of a matrix, as the Transform docker shows them. */
export function decompose(m: Mat) {
  const sx = Math.hypot(m[0], m[1]);
  const rot = Math.atan2(m[1], m[0]);
  const det = m[0] * m[3] - m[1] * m[2];
  const sy = det / (sx || 1);
  const skewX = Math.atan2(m[0] * m[2] + m[1] * m[3], sx * sx) * (180 / Math.PI);
  return { x: m[4], y: m[5], sx, sy, rotate: (rot * 180) / Math.PI, skew: skewX };
}

/** Path data moved through a matrix. */
export function transformD(d: string, m: Mat): string {
  return toPathData(parsePath(d).map((s): Seg => {
    if (s.c === 'Z') return s;
    if (s.c === 'C') {
      const [x1, y1] = ap(m, s.x1, s.y1), [x2, y2] = ap(m, s.x2, s.y2), [x, y] = ap(m, s.x, s.y);
      return { c: 'C', x1, y1, x2, y2, x, y };
    }
    const [x, y] = ap(m, s.x, s.y);
    return { c: s.c, x, y };
  }), 3);
}
