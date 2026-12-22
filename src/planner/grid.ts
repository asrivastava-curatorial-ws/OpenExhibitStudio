// The floor as a grid of cells: which are blocked (walls, columns, booths, exhibits), walking distances from
// places (to the exits), routes round obstacles, and how much room there is at each cell (turning circles).

import type { FloorPlan, PlanItem, XY } from '../shared/planner';
import { outlines, wallSegments, closestOnSeg, inPoly, bboxOf, planExtent, rotate } from './geom';

export interface Grid {
  x0: number;
  y0: number;
  cell: number;
  nx: number;
  ny: number;
  /** 1 where nobody can walk. */
  blocked: Uint8Array;
}

export const cellOf = (g: Grid, p: XY): number => {
  const i = Math.floor((p[0] - g.x0) / g.cell), j = Math.floor((p[1] - g.y0) / g.cell);
  return i < 0 || j < 0 || i >= g.nx || j >= g.ny ? -1 : j * g.nx + i;
};
export const centreOf = (g: Grid, c: number): XY => [g.x0 + ((c % g.nx) + 0.5) * g.cell, g.y0 + (Math.floor(c / g.nx) + 0.5) * g.cell];

/** Cells whose middle is inside an outline. */
function fillPoly(g: Grid, poly: XY[], v: number) {
  const [lo, hi] = bboxOf(poly);
  const i0 = Math.max(0, Math.floor((lo[0] - g.x0) / g.cell)), i1 = Math.min(g.nx - 1, Math.floor((hi[0] - g.x0) / g.cell));
  const j0 = Math.max(0, Math.floor((lo[1] - g.y0) / g.cell)), j1 = Math.min(g.ny - 1, Math.floor((hi[1] - g.y0) / g.cell));
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
    if (inPoly([g.x0 + (i + 0.5) * g.cell, g.y0 + (j + 0.5) * g.cell], poly)) g.blocked[j * g.nx + i] = v;
  }
}

/** Cells within a distance of a segment (walls: no gaps between cells however thin the wall). */
function fillSeg(g: Grid, a: XY, b: XY, r: number, v: number) {
  const [lo, hi] = bboxOf([a, b]);
  const i0 = Math.max(0, Math.floor((lo[0] - r - g.x0) / g.cell)), i1 = Math.min(g.nx - 1, Math.floor((hi[0] + r - g.x0) / g.cell));
  const j0 = Math.max(0, Math.floor((lo[1] - r - g.y0) / g.cell)), j1 = Math.min(g.ny - 1, Math.floor((hi[1] + r - g.y0) / g.cell));
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
    if (closestOnSeg([g.x0 + (i + 0.5) * g.cell, g.y0 + (j + 0.5) * g.cell], a, b).d <= r) g.blocked[j * g.nx + i] = v;
  }
}

/** The door's opening as a short segment across the wall. */
export function doorSpan(d: Extract<PlanItem, { type: 'door' }>): [XY, XY] {
  return [rotate([d.at[0] - d.width / 2, d.at[1]], d.at, d.rot), rotate([d.at[0] + d.width / 2, d.at[1]], d.at, d.rot)];
}

/** The floor as cells. Booths and exhibits block (visitors walk round them); doors open their walls. */
export function buildGrid(plan: FloorPlan, cell = 200, opts: { booths?: boolean } = {}): Grid {
  const [lo, hi] = planExtent(plan);
  const x0 = Math.floor(lo[0] / cell) * cell - cell * 2, y0 = Math.floor(lo[1] / cell) * cell - cell * 2;
  const nx = Math.ceil((hi[0] - x0) / cell) + 3, ny = Math.ceil((hi[1] - y0) / cell) + 3;
  const g: Grid = { x0, y0, cell, nx, ny, blocked: new Uint8Array(nx * ny) };
  for (const it of plan.items) {
    if (it.type === 'wall') for (const [a, b] of wallSegments(it)) fillSeg(g, a, b, it.thick / 2 + cell * 0.5, 1);
    else if (it.type === 'column' || it.type === 'exhibit' || (it.type === 'booth' && opts.booths !== false)) for (const o of outlines(it)) fillPoly(g, o, 1);
  }
  // Doors open the walls they are in (not booths or exhibits standing there).
  for (const it of plan.items) {
    if (it.type !== 'door') continue;
    const [a, b] = doorSpan(it);
    const wallAt = (c: number) => plan.items.some((w) => w.type === 'wall' && wallSegments(w).some(([p, q]) => closestOnSeg(centreOf(g, c), p, q).d <= w.thick / 2 + cell * 0.75));
    const [blo, bhi] = bboxOf([a, b]);
    const r = cell * 1.5;
    for (let j = Math.max(0, Math.floor((blo[1] - r - y0) / cell)); j <= Math.min(ny - 1, Math.floor((bhi[1] + r - y0) / cell)); j++) {
      for (let i = Math.max(0, Math.floor((blo[0] - r - x0) / cell)); i <= Math.min(nx - 1, Math.floor((bhi[0] + r - x0) / cell)); i++) {
        const c = j * nx + i, p = centreOf(g, c);
        const along = closestOnSeg(p, a, b);
        // Inside the opening's width (less half a cell each side), across the wall's thickness.
        const ab: XY = [b[0] - a[0], b[1] - a[1]], l = Math.hypot(ab[0], ab[1]) || 1;
        const t = ((p[0] - a[0]) * ab[0] + (p[1] - a[1]) * ab[1]) / l;
        if (along.d <= r && t >= cell * 0.25 && t <= l - cell * 0.25 && wallAt(c)) g.blocked[c] = 0;
      }
    }
  }
  return g;
}

const SQ2 = Math.SQRT2;
const STEPS: [number, number, number][] = [[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1], [1, 1, SQ2], [1, -1, SQ2], [-1, 1, SQ2], [-1, -1, SQ2]];

/** A binary heap of (cost, cell). */
class Heap {
  private c: number[] = [];
  private k: number[] = [];
  get size() { return this.c.length; }
  push(cost: number, cell: number) {
    const c = this.c, k = this.k;
    let i = c.length;
    c.push(cost); k.push(cell);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (c[p] <= c[i]) break;
      [c[p], c[i]] = [c[i], c[p]]; [k[p], k[i]] = [k[i], k[p]];
      i = p;
    }
  }
  pop(): [number, number] {
    const c = this.c, k = this.k;
    const top: [number, number] = [c[0], k[0]];
    const lc = c.pop()!, lk = k.pop()!;
    if (c.length) {
      c[0] = lc; k[0] = lk;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1;
        let m = i;
        if (l < c.length && c[l] < c[m]) m = l;
        if (r < c.length && c[r] < c[m]) m = r;
        if (m === i) break;
        [c[m], c[i]] = [c[i], c[m]]; [k[m], k[i]] = [k[i], k[m]];
        i = m;
      }
    }
    return top;
  }
}

/** Walking distance (mm) from the nearest source to every cell (Infinity where it cannot be reached). Diagonal
 *  steps do not cut the corners of blocked cells. */
export function distanceField(g: Grid, sources: number[], through = (c: number) => !g.blocked[c]): Float64Array {
  const d = new Float64Array(g.nx * g.ny).fill(Infinity);
  const h = new Heap();
  for (const s of sources) if (s >= 0) { d[s] = 0; h.push(0, s); }
  while (h.size) {
    const [cost, c] = h.pop();
    if (cost > d[c]) continue;
    const i = c % g.nx, j = (c - i) / g.nx;
    for (const [di, dj, w] of STEPS) {
      const ni = i + di, nj = j + dj;
      if (ni < 0 || nj < 0 || ni >= g.nx || nj >= g.ny) continue;
      const n = nj * g.nx + ni;
      if (!through(n)) continue;
      if (di && dj && (!through(j * g.nx + ni) || !through(nj * g.nx + i))) continue;
      const nc = cost + w * g.cell;
      if (nc < d[n]) { d[n] = nc; h.push(nc, n); }
    }
  }
  return d;
}

/** The nearest free cell to a point (spiralling out), or −1. */
export function nearestFree(g: Grid, p: XY, maxCells = 40): number {
  const c0 = cellOf(g, p);
  if (c0 >= 0 && !g.blocked[c0]) return c0;
  const i0 = Math.floor((p[0] - g.x0) / g.cell), j0 = Math.floor((p[1] - g.y0) / g.cell);
  let best = -1, bd = Infinity;
  for (let r = 1; r <= maxCells && best < 0; r++) {
    for (let j = j0 - r; j <= j0 + r; j++) for (let i = i0 - r; i <= i0 + r; i++) {
      if (Math.max(Math.abs(i - i0), Math.abs(j - j0)) !== r || i < 0 || j < 0 || i >= g.nx || j >= g.ny) continue;
      const c = j * g.nx + i;
      if (g.blocked[c]) continue;
      const q = centreOf(g, c), dd = Math.hypot(q[0] - p[0], q[1] - p[1]);
      if (dd < bd) { bd = dd; best = c; }
    }
  }
  return best;
}

/** Whether a straight walk between two cells stays on free cells. */
function clearLine(g: Grid, a: XY, b: XY): boolean {
  const n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / (g.cell * 0.4));
  for (let k = 0; k <= n; k++) {
    const t = k / (n || 1), c = cellOf(g, [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    if (c < 0 || g.blocked[c]) return false;
  }
  return true;
}

/** The shortest walk from a to b round obstacles, as few straight legs as possible; null when there is none. */
export function route(g: Grid, a: XY, b: XY): XY[] | null {
  const ca = nearestFree(g, a), cb = nearestFree(g, b);
  if (ca < 0 || cb < 0) return null;
  const field = distanceField(g, [cb]);
  if (!isFinite(field[ca])) return null;
  // Down the field from a to b.
  const cells: number[] = [ca];
  let c = ca;
  for (let guard = 0; c !== cb && guard < g.nx * g.ny; guard++) {
    const i = c % g.nx, j = (c - i) / g.nx;
    let next = -1, nd = field[c];
    for (const [di, dj, w] of STEPS) {
      const ni = i + di, nj = j + dj;
      if (ni < 0 || nj < 0 || ni >= g.nx || nj >= g.ny) continue;
      const n = nj * g.nx + ni;
      if (g.blocked[n] || field[n] + w * g.cell * 1e-6 >= nd) continue;
      nd = field[n];
      next = n;
    }
    if (next < 0) break;
    cells.push(next);
    c = next;
  }
  const pts: XY[] = [a, ...cells.map((x) => centreOf(g, x)), b];
  // Pull the string tight: skip points while the straight line stays clear.
  const out: XY[] = [pts[0]];
  let k = 0;
  while (k < pts.length - 1) {
    let far = k + 1;
    for (let m = pts.length - 1; m > k + 1; m--) if (clearLine(g, pts[k], pts[m])) { far = m; break; }
    out.push(pts[far]);
    k = far;
  }
  return out;
}

/** How far each free cell is from the nearest blocked cell (mm): a circle of diameter D fits where it is ≥ D/2. */
export function roomField(g: Grid): Float64Array {
  const sources: number[] = [];
  for (let c = 0; c < g.blocked.length; c++) if (g.blocked[c]) sources.push(c);
  // Distances measured to the edge of blocked cells: half a cell less than to their middles.
  const d = distanceField(g, sources, () => true);
  for (let c = 0; c < d.length; c++) d[c] = g.blocked[c] ? 0 : Math.max(0, d[c] - g.cell / 2);
  return d;
}

export function pathLength(pts: XY[]): number {
  let l = 0;
  for (let i = 1; i < pts.length; i++) l += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  return l;
}
