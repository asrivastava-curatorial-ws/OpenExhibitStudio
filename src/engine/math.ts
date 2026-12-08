// Mapping maths shared by the renderer, the setup screens and the tests.
//
// Coordinates (all normalised 0..1, origin top-left, y down):
//   p  — content parameter of an output: position inside its view (2D) or projector image (3D)
//   q  — p after the output's rotation/flip (still before warping)
//   r  — position on the output's physical raster (what the projector or monitor shows)
// The warp maps q → r: a homography from the four corners plus a smooth grid of offsets.

import type { Output, Rect, Vec2, Warp, Blend } from '../shared/model';

export type Mat3 = [number, number, number, number, number, number, number, number, number];

/** Homography that maps the unit square's corners (TL, TR, BR, BL) to `c`. (Heckbert) */
export function squareToQuad(c: [Vec2, Vec2, Vec2, Vec2]): Mat3 {
  const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = c;
  const dx1 = x1 - x2, dx2 = x3 - x2, dx3 = x0 - x1 + x2 - x3;
  const dy1 = y1 - y2, dy2 = y3 - y2, dy3 = y0 - y1 + y2 - y3;
  let g = 0, h = 0;
  if (Math.abs(dx3) > 1e-12 || Math.abs(dy3) > 1e-12) {
    const det = dx1 * dy2 - dx2 * dy1;
    g = (dx3 * dy2 - dx2 * dy3) / det;
    h = (dx1 * dy3 - dx3 * dy1) / det;
  }
  // Maps (u,v) → (x,y) with x = (a u + b v + c)/(g u + h v + 1)
  return [x1 - x0 + g * x1, x3 - x0 + h * x3, x0, y1 - y0 + g * y1, y3 - y0 + h * y3, y0, g, h, 1];
}

export function applyH(m: Mat3, u: number, v: number): Vec2 {
  const w = m[6] * u + m[7] * v + m[8];
  return [(m[0] * u + m[1] * v + m[2]) / w, (m[3] * u + m[4] * v + m[5]) / w];
}

export function invert3(m: Mat3): Mat3 {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const det = a * A + b * B + c * C;
  const k = 1 / det;
  return [A * k, -(b * i - c * h) * k, (b * f - c * e) * k, B * k, (a * i - c * g) * k, -(a * f - c * d) * k, C * k, -(a * h - b * g) * k, (a * e - b * d) * k];
}

/** True when the corner pin is a convex quad in order (no folds or twists). */
export function convexQuad(c: Vec2[]): boolean {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const [ax, ay] = c[i], [bx, by] = c[(i + 1) % 4], [cx, cy] = c[(i + 2) % 4];
    const z = (bx - ax) * (cy - by) - (by - ay) * (cx - bx);
    if (Math.abs(z) < 1e-9) return false;
    const s = Math.sign(z);
    if (sign && s !== sign) return false;
    sign = s;
  }
  return true;
}

// ---------------------------------------------------------------- smooth grid

/** Catmull–Rom weights for t in [0,1] between p1 and p2. */
function cr(t: number): [number, number, number, number] {
  const t2 = t * t, t3 = t2 * t;
  return [-0.5 * t3 + t2 - 0.5 * t, 1.5 * t3 - 2.5 * t2 + 1, -1.5 * t3 + 2 * t2 + 0.5 * t, 0.5 * t3 - 0.5 * t2];
}

/** Grid offset at q, interpolated smoothly through the control points (bicubic Catmull–Rom). */
export function gridOffset(warp: Warp, qx: number, qy: number): Vec2 {
  const { cols, rows, offsets } = warp.grid;
  if (cols < 2 || rows < 2 || offsets.length !== cols * rows) return [0, 0];
  const fx = Math.min(Math.max(qx, 0), 1) * (cols - 1), fy = Math.min(Math.max(qy, 0), 1) * (rows - 1);
  const ix = Math.min(Math.floor(fx), cols - 2), iy = Math.min(Math.floor(fy), rows - 2);
  const wx = cr(fx - ix), wy = cr(fy - iy);
  let ox = 0, oy = 0;
  for (let j = 0; j < 4; j++) {
    const y = Math.min(Math.max(iy - 1 + j, 0), rows - 1);
    for (let i = 0; i < 4; i++) {
      const x = Math.min(Math.max(ix - 1 + i, 0), cols - 1);
      const w = wx[i] * wy[j];
      const o = offsets[y * cols + x];
      ox += o[0] * w;
      oy += o[1] * w;
    }
  }
  return [ox, oy];
}

/** q → r: corner pin plus smooth grid. */
export function warpPoint(warp: Warp, h: Mat3, qx: number, qy: number): Vec2 {
  const [x, y] = applyH(h, qx, qy);
  const [ox, oy] = gridOffset(warp, qx, qy);
  return [x + ox, y + oy];
}

/** r → q (iterative: invert the homography, then remove the grid offset). */
export function unwarpPoint(warp: Warp, h: Mat3, hi: Mat3, rx: number, ry: number): Vec2 {
  let [qx, qy] = applyH(hi, rx, ry);
  for (let k = 0; k < 8; k++) {
    const [ox, oy] = gridOffset(warp, qx, qy);
    [qx, qy] = applyH(hi, rx - ox, ry - oy);
  }
  void h;
  return [qx, qy];
}

/** Resamples the grid to a new density, keeping the current shape. */
export function regrid(warp: Warp, cols: number, rows: number): Warp {
  const offsets: Vec2[] = [];
  for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) offsets.push(gridOffset(warp, x / (cols - 1), y / (rows - 1)));
  return { corners: warp.corners, grid: { cols, rows, offsets } };
}

/** Grid control point positions on the raster (for drawing and dragging handles). */
export function gridPoints(warp: Warp): Vec2[] {
  const h = squareToQuad(warp.corners);
  const pts: Vec2[] = [];
  const { cols, rows } = warp.grid;
  for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) pts.push(warpPoint(warp, h, x / (cols - 1), y / (rows - 1)));
  return pts;
}

/** Moves grid point `i` so that it lands on raster position `r`. */
export function moveGridPoint(warp: Warp, i: number, r: Vec2): Warp {
  const { cols, rows } = warp.grid;
  const qx = (i % cols) / (cols - 1), qy = Math.floor(i / cols) / (rows - 1);
  const [bx, by] = applyH(squareToQuad(warp.corners), qx, qy);
  const offsets = warp.grid.offsets.slice();
  offsets[i] = [r[0] - bx, r[1] - by];
  return { corners: warp.corners, grid: { cols, rows, offsets } };
}

// ---------------------------------------------------------------- orientation

export function orient(o: Pick<Output, 'rotation' | 'flipX' | 'flipY'>, px: number, py: number): Vec2 {
  let qx = px, qy = py;
  switch (o.rotation) {
    case 90: [qx, qy] = [1 - py, px]; break;
    case 180: [qx, qy] = [1 - px, 1 - py]; break;
    case 270: [qx, qy] = [py, 1 - px]; break;
  }
  if (o.flipX) qx = 1 - qx;
  if (o.flipY) qy = 1 - qy;
  return [qx, qy];
}

export function unorient(o: Pick<Output, 'rotation' | 'flipX' | 'flipY'>, qx: number, qy: number): Vec2 {
  if (o.flipX) qx = 1 - qx;
  if (o.flipY) qy = 1 - qy;
  switch (o.rotation) {
    case 90: return [qy, 1 - qx];
    case 180: return [1 - qx, 1 - qy];
    case 270: return [1 - qy, qx];
  }
  return [qx, qy];
}

/** Raster point → position in the output's content (screen UV for 2D outputs). */
export function rasterToContent(o: Output, rx: number, ry: number): Vec2 | null {
  const h = squareToQuad(o.warp.corners);
  const [qx, qy] = unwarpPoint(o.warp, h, invert3(h), rx, ry);
  if (qx < -1e-6 || qy < -1e-6 || qx > 1 + 1e-6 || qy > 1 + 1e-6) return null;
  const [px, py] = unorient(o, qx, qy);
  if (o.source.type !== 'screen') return [px, py];
  const v = o.source.view;
  return [v[0] + px * v[2], v[1] + py * v[3]];
}

// ---------------------------------------------------------------- blending (2D content)

export interface BlendUnit {
  /** View rectangle in screen UV. */
  view: Rect;
  key: string;
}

/**
 * Units that share light: outputs of the same screen and blend group. Outputs in one stack
 * act as a single unit (they light the same area together at full power).
 */
export function blendUnits(outputs: Output[], self: Output): BlendUnit[] {
  if (self.source.type !== 'screen') return [];
  const screen = self.source.screen;
  const units = new Map<string, BlendUnit>();
  for (const o of outputs) {
    if (o.source.type !== 'screen' || o.source.screen !== screen) continue;
    if (o.blend.mode !== 'auto') continue;
    if ((o.blend.group || '') !== (self.blend.group || '')) continue;
    const key = o.blend.stack ? `stack:${o.blend.stack}` : `out:${o.id}`;
    if (!units.has(key)) units.set(key, { view: o.source.view, key });
  }
  return [...units.values()];
}

export function unitKey(o: Output): string {
  return o.blend.stack ? `stack:${o.blend.stack}` : `out:${o.id}`;
}

/** Distance (in content units) inside a view along one axis; wraps around on 360° screens. */
function axisInside(c: number, start: number, size: number, wrap: boolean): number {
  let d = c - start;
  if (wrap) d = ((d % 1) + 1) % 1;
  if (d < 0 || d > size) return 0;
  return Math.min(d, size - d);
}

export function contains(view: Rect, u: number, v: number, wrap: boolean): boolean {
  let d = u - view[0];
  if (wrap) d = ((d % 1) + 1) % 1;
  return d >= 0 && d <= view[2] && v >= view[1] && v <= view[1] + view[3];
}

/** Raw coverage weight of a unit at content point (u, v): product of edge distances. */
export function coverage(view: Rect, u: number, v: number, wrap: boolean): number {
  return axisInside(u, view[0], view[2], wrap) * axisInside(v, view[1], view[3], false);
}

/** Bourke's blend curve: symmetric S-curve with f(w) + f(1 − w) = 1. */
export function curve(w: number, p: number): number {
  w = Math.min(Math.max(w, 0), 1);
  if (p === 1) return w;
  return w < 0.5 ? 0.5 * Math.pow(2 * w, p) : 1 - 0.5 * Math.pow(2 * (1 - w), p);
}

/**
 * Light weight of `unit` at content point (u, v): a partition of unity over all units, so the
 * sum of all projectors' light is exactly 1 everywhere (in linear light).
 */
export function lightWeight(units: BlendUnit[], unit: string, u: number, v: number, wrap: boolean, blend: Pick<Blend, 'curve' | 'feather'>): number {
  const self = units.find((x) => x.key === unit);
  if (!self || !contains(self.view, u, v, wrap)) return 0;
  let total = 0;
  const raw: number[] = [];
  for (const un of units) {
    // A unit's own edge pixels keep a tiny weight, so outer edges of the picture never go black.
    const a = un.key === unit ? Math.max(coverage(un.view, u, v, wrap), 1e-12) : coverage(un.view, u, v, wrap);
    raw.push(a);
    total += a;
  }
  const n = raw.filter((a) => a > 0).length;
  if (n === 1) return 1;
  // Shape each weight, then renormalise (exact for two units, smooth for corners of four).
  let shapedSum = 0;
  let shapedOwn = 0;
  for (let i = 0; i < units.length; i++) {
    if (raw[i] <= 0) continue;
    const s = curve(narrow(raw[i] / total, blend.feather), blend.curve);
    shapedSum += s;
    if (units[i].key === unit) shapedOwn = s;
  }
  return shapedSum > 0 ? shapedOwn / shapedSum : 0;
}

/** Narrows the transition to the central `f` of the overlap (f = 1: whole overlap). */
export function narrow(w: number, f: number): number {
  if (f >= 1) return w;
  const lo = 0.5 - f / 2, hi = 0.5 + f / 2;
  if (w <= lo) return 0;
  if (w >= hi) return 1;
  return (w - lo) / (hi - lo);
}

/** Pixel multiplier for a light weight on a projector with the given gamma. */
export function pixelGain(weight: number, gamma: number): number {
  return weight <= 0 ? 0 : Math.pow(weight, 1 / gamma);
}

/** Manual edge feathers (left, right, top, bottom) at content parameter p. */
export function manualWeight(edges: [number, number, number, number], px: number, py: number, p: number): number {
  const ramp = (d: number, e: number) => (e <= 0 ? 1 : curve(Math.min(Math.max(d, 0) / e, 1), p));
  return ramp(px, edges[0]) * ramp(1 - px, edges[1]) * ramp(py, edges[2]) * ramp(1 - py, edges[3]);
}

/** View rectangles for N outputs side by side overlapping by `overlap` of their width. */
export function rowViews(n: number, overlap: number): Rect[] {
  const total = n - (n - 1) * overlap;
  return Array.from({ length: n }, (_, i) => [(i * (1 - overlap)) / total, 0, 1 / total, 1] as Rect);
}

/** Views for a cols × rows grid overlapping by `ox`, `oy`. */
export function gridViews(cols: number, rows: number, ox: number, oy: number): Rect[] {
  const tw = cols - (cols - 1) * ox, th = rows - (rows - 1) * oy;
  const out: Rect[] = [];
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) out.push([(c * (1 - ox)) / tw, (r * (1 - oy)) / th, 1 / tw, 1 / th]);
  return out;
}

/** Views around a 360° ring (wrapping screen) of N outputs overlapping by `overlap`. */
export function ringViews(n: number, overlap: number): Rect[] {
  const w = 1 / (n * (1 - overlap));
  return Array.from({ length: n }, (_, i) => [i / n, 0, w, 1] as Rect);
}

// ---------------------------------------------------------------- camera alignment (planar screens)

/**
 * Least-squares homography from point pairs (normalised DLT, h33 = 1). Needs four or more pairs in
 * general position; returns null when they are degenerate.
 */
export function fitHomography(src: Vec2[], dst: Vec2[]): Mat3 | null {
  const n = Math.min(src.length, dst.length);
  if (n < 4) return null;
  // Hartley normalisation: centre and scale both point sets.
  const norm = (pts: Vec2[]): { t: Mat3; p: Vec2[] } => {
    const cx = pts.reduce((s, p) => s + p[0], 0) / pts.length, cy = pts.reduce((s, p) => s + p[1], 0) / pts.length;
    const d = pts.reduce((s, p) => s + Math.hypot(p[0] - cx, p[1] - cy), 0) / pts.length || 1;
    const k = Math.SQRT2 / d;
    return { t: [k, 0, -k * cx, 0, k, -k * cy, 0, 0, 1], p: pts.map(([x, y]) => [(x - cx) * k, (y - cy) * k] as Vec2) };
  };
  const a = norm(src.slice(0, n)), b = norm(dst.slice(0, n));
  // Normal equations AᵀA h = Aᵀb for h = (h11..h32).
  const M = Array.from({ length: 8 }, () => new Array(9).fill(0));
  for (let i = 0; i < n; i++) {
    const [x, y] = a.p[i], [u, v] = b.p[i];
    const rows: [number[], number][] = [[[x, y, 1, 0, 0, 0, -u * x, -u * y], u], [[0, 0, 0, x, y, 1, -v * x, -v * y], v]];
    for (const [r, rhs] of rows) {
      for (let j = 0; j < 8; j++) {
        for (let k = 0; k < 8; k++) M[j][k] += r[j] * r[k];
        M[j][8] += r[j] * rhs;
      }
    }
  }
  const h = solve(M);
  if (!h) return null;
  const Hn: Mat3 = [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1];
  // Undo the normalisation: H = Tb⁻¹ · Hn · Ta
  const H = mul3(mul3(invert3(b.t), Hn), a.t);
  const s = H[8];
  if (!Number.isFinite(s) || Math.abs(s) < 1e-12) return null;
  return H.map((x) => x / s) as Mat3;
}

function solve(M: number[][]): number[] | null {
  const n = M.length;
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
    if (Math.abs(M[piv][c]) < 1e-12) return null;
    [M[c], M[piv]] = [M[piv], M[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((row, i) => row[n] / row[i]);
}

export function mul3(a: Mat3, b: Mat3): Mat3 {
  const r = new Array(9).fill(0) as Mat3;
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) r[i * 3 + j] += a[i * 3 + k] * b[k * 3 + j];
  return r;
}

export interface AlignResult {
  /** View on the screen (content UV) fully lit by this projector. */
  view: Rect;
  /** Warp corners (raster, normalised) that put the view where it belongs on the screen. */
  corners: [Vec2, Vec2, Vec2, Vec2];
  /** Where the whole projector image lands on the screen (content UV, TL TR BR BL of the raster). */
  footprint: [Vec2, Vec2, Vec2, Vec2];
  /** Fit error in projector pixels (root mean square). */
  rms: number;
}

/**
 * Planar camera alignment. `rasterToCamera` maps an output's raster (0..1) to camera pixels;
 * `screenCorners` are the screen's corners in the camera picture (TL, TR, BR, BL).
 */
export function alignOutput(o: Pick<Output, 'rotation' | 'flipX' | 'flipY'>, rasterToCamera: Mat3, screenCorners: [Vec2, Vec2, Vec2, Vec2], rms = 0): AlignResult | null {
  const screenToCamera = squareToQuad(screenCorners);
  const cameraToScreen = invert3(screenToCamera);
  const rasterToScreen = mul3(cameraToScreen, rasterToCamera);
  const screenToRaster = invert3(rasterToScreen);
  const rc: Vec2[] = [[0, 0], [1, 0], [1, 1], [0, 1]];
  const footprint = rc.map(([x, y]) => applyH(rasterToScreen, x, y)) as [Vec2, Vec2, Vec2, Vec2];
  if (footprint.some(([x, y]) => !Number.isFinite(x) || !Number.isFinite(y))) return null;
  // Largest axis-aligned rectangle inside the footprint (approximately: inner edges), on the screen.
  const xs = footprint.map((p) => p[0]).sort((a, b) => a - b), ys = footprint.map((p) => p[1]).sort((a, b) => a - b);
  const x0 = Math.max(0, xs[1]), x1 = Math.min(1, xs[2]), y0 = Math.max(0, ys[1]), y1 = Math.min(1, ys[2]);
  if (x1 - x0 < 0.01 || y1 - y0 < 0.01) return null;
  const view: Rect = [x0, y0, x1 - x0, y1 - y0];
  // Warp corners are indexed by q-space corners; q = orient(p) with p inside the view.
  const corners = rc.map(([qx, qy]) => {
    const [px, py] = unorient(o, qx, qy);
    return applyH(screenToRaster, x0 + px * view[2], y0 + py * view[3]);
  }) as [Vec2, Vec2, Vec2, Vec2];
  return { view, corners, footprint, rms };
}
