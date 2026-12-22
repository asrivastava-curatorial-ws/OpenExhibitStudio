// Masks from a camera, the arithmetic: cleaning up what was detected (specks, holes, growing),
// turning it into outlines, and carrying a measured projector ↔ camera map into the mask's grid.
// Used by the one-shot mask (Mapping → Masks → Objects) and by live masks; no DOM, no WebGL.

import { cameraAt } from './calib2';
import type { Grid, V2 } from './calib';

/** Box blur (radius in pixels), edges repeated. */
export function boxBlur(src: Float32Array, w: number, h: number, r: number): Float32Array {
  r = Math.round(r);
  if (r < 1) return src;
  const pass = (a: Float32Array, n: number, lines: number, step: number, line: number) => {
    const out = new Float32Array(a.length), k = 1 / (2 * r + 1);
    for (let l = 0; l < lines; l++) {
      const o = l * line;
      let s = 0;
      for (let i = -r; i <= r; i++) s += a[o + Math.min(n - 1, Math.max(0, i)) * step];
      for (let i = 0; i < n; i++) {
        out[o + i * step] = s * k;
        s += a[o + Math.min(n - 1, i + r + 1) * step] - a[o + Math.max(0, i - r) * step];
      }
    }
    return out;
  };
  return pass(pass(src, w, h, 1, w), h, w, w, 1);
}

/** Grows (r > 0) or shrinks (r < 0) what is set, by a round brush. */
export function grow(src: Uint8Array, w: number, h: number, r: number): Uint8Array {
  if (Math.abs(r) < 0.5) return src;
  // Exact distances to the nearest set (growing) or unset (shrinking) pixel, line by line then down.
  const want = r > 0 ? 1 : 0, R = Math.abs(r), INF = 1e9;
  const d = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    let last = -INF;
    for (let x = 0; x < w; x++) { if (src[y * w + x] === want) last = x; d[y * w + x] = x - last; }
    last = INF;
    for (let x = w - 1; x >= 0; x--) { if (src[y * w + x] === want) last = x; d[y * w + x] = Math.min(d[y * w + x], last - x); }
  }
  const out = new Uint8Array(w * h), reach = Math.floor(R), R2 = R * R;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let hit = false;
      for (let q = Math.max(0, y - reach); q <= Math.min(h - 1, y + reach) && !hit; q++) {
        const a = d[q * w + x], b = q - y;
        hit = a * a + b * b <= R2;
      }
      out[y * w + x] = hit === (r > 0) ? 1 : 0;
    }
  return out;
}

/** Removes connected patches smaller than `smallest` pixels, and fills holes smaller than `hole`. */
export function clean(src: Uint8Array, w: number, h: number, smallest: number, hole = smallest): Uint8Array {
  const out = Uint8Array.from(src), seen = new Uint8Array(w * h), stack = new Int32Array(w * h);
  for (let s = 0; s < out.length; s++) {
    if (seen[s]) continue;
    const v = src[s];
    let n = 0, top = 0, edge = false;
    stack[top++] = s;
    seen[s] = 1;
    // The stack array doubles as the list of members: popped entries stay below `n`.
    while (n < top) {
      const p = stack[n++], x = p % w, y = (p - x) / w;
      if (!x || !y || x === w - 1 || y === h - 1) edge = true;
      if (x > 0 && !seen[p - 1] && src[p - 1] === v) { seen[p - 1] = 1; stack[top++] = p - 1; }
      if (x < w - 1 && !seen[p + 1] && src[p + 1] === v) { seen[p + 1] = 1; stack[top++] = p + 1; }
      if (y > 0 && !seen[p - w] && src[p - w] === v) { seen[p - w] = 1; stack[top++] = p - w; }
      if (y < h - 1 && !seen[p + w] && src[p + w] === v) { seen[p + w] = 1; stack[top++] = p + w; }
    }
    if (v ? n < smallest : n < hole && !edge) for (let i = 0; i < n; i++) out[stack[i]] = v ? 0 : 1;
  }
  return out;
}

/** The level that best splits values (0..1) into two groups (Otsu); NaN values are left out. */
export function splitLevel(v: Float32Array): number {
  const H = new Float64Array(256);
  let n = 0, sum = 0;
  for (const x of v) {
    if (x !== x) continue;
    const b = Math.min(255, Math.max(0, Math.round(x * 255)));
    H[b]++; n++; sum += b;
  }
  if (!n) return 0.5;
  let w0 = 0, s0 = 0, best = -1, lo = 0, hi = 0;
  for (let t = 0; t < 255; t++) {
    w0 += H[t]; s0 += t * H[t];
    if (!w0 || w0 === n) continue;
    const m0 = s0 / w0, m1 = (sum - s0) / (n - w0), b = w0 * (n - w0) * (m0 - m1) ** 2;
    if (b > best * (1 + 1e-9)) { best = b; lo = hi = t; } else if (b >= best * (1 - 1e-9)) hi = t;
  }
  // Two separate groups split equally well anywhere between them: take the middle of the gap.
  return ((lo + hi) / 2 + 0.5) / 255;
}

export interface Outline { points: V2[]; hole: boolean }

/** Outlines of what is set, as closed polygons in 0..1 of the grid (holes marked). */
export function outlines(src: Uint8Array, w: number, h: number, tolerance = 0.8): Outline[] {
  // Marching squares at 0.5 on a slightly smoothed picture, padded so shapes at the border close.
  const W = w + 2, H = h + 2, f = new Float32Array(W * H);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) f[(y + 1) * W + x + 1] = src[y * w + x];
  const g = boxBlur(f, W, H, 1);
  for (let x = 0; x < W; x++) { g[x] = 0; g[(H - 1) * W + x] = 0; }
  for (let y = 0; y < H; y++) { g[y * W] = 0; g[y * W + W - 1] = 0; }
  // Edge ids: 2·p for the edge right of node p, 2·p + 1 for the edge below it. Segments keep the
  // set side on their left: outer outlines run anticlockwise on screen, holes clockwise.
  const next = new Map<number, number>();
  const at = (e: number): V2 => {
    const p = e >> 1, x = p % W, y = (p - x) / W, a = g[p], b = e & 1 ? g[p + W] : g[p + 1], t = (0.5 - a) / (b - a || 1e-9);
    return e & 1 ? [x, y + t] : [x + t, y];
  };
  for (let y = 0; y < H - 1; y++)
    for (let x = 0; x < W - 1; x++) {
      const p = y * W + x;
      const tl = g[p] >= 0.5, tr = g[p + 1] >= 0.5, br = g[p + W + 1] >= 0.5, bl = g[p + W] >= 0.5;
      const T = 2 * p, L = 2 * p + 1, B = 2 * (p + W), R = 2 * (p + 1) + 1;
      const code = (tl ? 8 : 0) | (tr ? 4 : 0) | (br ? 2 : 0) | (bl ? 1 : 0);
      const seg = (a: number, b: number) => next.set(a, b);
      switch (code) {
        case 1: seg(B, L); break;
        case 2: seg(R, B); break;
        case 3: seg(R, L); break;
        case 4: seg(T, R); break;
        case 5: seg(T, L); seg(B, R); break;
        case 6: seg(T, B); break;
        case 7: seg(T, L); break;
        case 8: seg(L, T); break;
        case 9: seg(B, T); break;
        case 10: seg(L, B); seg(R, T); break;
        case 11: seg(R, T); break;
        case 12: seg(L, R); break;
        case 13: seg(B, R); break;
        case 14: seg(L, B); break;
      }
    }
  const out: Outline[] = [];
  while (next.size) {
    const start = next.keys().next().value as number;
    const loop: V2[] = [];
    let e: number | undefined = start;
    while (e !== undefined && next.has(e)) {
      loop.push(at(e));
      const n: number = next.get(e)!;
      next.delete(e);
      e = n;
    }
    if (loop.length < 4) continue;
    const pts = simplifyLoop(loop, tolerance);
    if (pts.length < 3) continue;
    // Node (x, y) of the padded grid is the middle of pixel (x − 1, y − 1).
    out.push({ hole: area(pts) > 0, points: pts.map(([x, y]) => [clamp01((x - 0.5) / w), clamp01((y - 0.5) / h)]) });
  }
  return out;
}

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));

/** Signed area (positive: clockwise on screen, y down). */
export function area(p: V2[]): number {
  let s = 0;
  for (let i = 0; i < p.length; i++) { const a = p[i], b = p[(i + 1) % p.length]; s += a[0] * b[1] - b[0] * a[1]; }
  return s / 2;
}

/** Douglas–Peucker on a closed line. */
function simplifyLoop(p: V2[], tol: number): V2[] {
  // Split at the point farthest from the first one.
  let far = 0, best = -1;
  p.forEach((q, i) => { const d = Math.hypot(q[0] - p[0][0], q[1] - p[0][1]); if (d > best) { best = d; far = i; } });
  const line = (a: number, b: number): V2[] => {
    const keep = new Uint8Array(p.length + 1), todo: [number, number][] = [[a, b]], P = (i: number) => p[i % p.length];
    while (todo.length) {
      const [i, j] = todo.pop()!, [ax, ay] = P(i), [bx, by] = P(j), dx = bx - ax, dy = by - ay, l = dx * dx + dy * dy;
      let m = -1, md = tol;
      for (let k = i + 1; k < j; k++) {
        const [x, y] = P(k), t = l ? clamp01(((x - ax) * dx + (y - ay) * dy) / l) : 0, d = Math.hypot(x - ax - t * dx, y - ay - t * dy);
        if (d > md) { md = d; m = k; }
      }
      if (m >= 0) { keep[m] = 1; todo.push([i, m], [m, j]); }
    }
    const out: V2[] = [P(a)];
    for (let k = a + 1; k < b; k++) if (keep[k]) out.push(P(k));
    return out;
  };
  return [...line(0, far), ...line(far, p.length)];
}

export function insidePolygon(p: V2[], x: number, y: number): boolean {
  let c = false;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++)
    if (p[i][1] > y !== p[j][1] > y && x < ((p[j][0] - p[i][0]) * (y - p[i][1])) / (p[j][1] - p[i][1]) + p[i][0]) c = !c;
  return c;
}

// ---------------------------------------------------------------- one-shot detection

/** A picture of the scene in the projector's light only (white − black): three values a pixel, 0..255. */
export interface LightPicture { w: number; h: number; rgb: Float32Array }

export type ObjectMethod = 'compare' | 'bright' | 'dark';

/**
 * How much each camera pixel looks like an object (0..1): different from the empty scene, or
 * brighter or darker than the rest.
 */
export function objectScore(now: LightPicture, empty: LightPicture | null, method: ObjectMethod): Float32Array {
  const n = now.w * now.h, out = new Float32Array(n), a = now.rgb;
  if (method === 'compare') {
    if (!empty || empty.w !== now.w || empty.h !== now.h) throw new Error('Take the picture of the empty scene with the same camera first');
    const b = empty.rgb;
    for (let i = 0; i < n; i++) {
      let d = 0, m = 0;
      for (let c = 0; c < 3; c++) {
        d = Math.max(d, Math.abs(a[i * 3 + c] - b[i * 3 + c]));
        m = Math.max(m, a[i * 3 + c], b[i * 3 + c]);
      }
      // Relative to the light there, so an object in the projector's dim corner counts as much;
      // the constant keeps camera noise in near-darkness from counting.
      out[i] = d / (m + 24);
    }
    return out;
  }
  let top = 1;
  const grey = new Float32Array(n);
  for (let i = 0; i < n; i++) { grey[i] = 0.299 * a[i * 3] + 0.587 * a[i * 3 + 1] + 0.114 * a[i * 3 + 2]; top = Math.max(top, grey[i]); }
  for (let i = 0; i < n; i++) out[i] = method === 'bright' ? grey[i] / top : 1 - grey[i] / top;
  return out;
}

/** A camera quantity seen through the projector: a raster `w` wide, NaN where the camera saw nothing. */
export function toRaster(v: Float32Array, camW: number, camH: number, cam: Float32Array, g: Grid, w: number): { v: Float32Array; w: number; h: number } {
  const h = Math.max(8, Math.round((w * g.res[1]) / g.res[0])), out = new Float32Array(w * h).fill(NaN);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const p = cameraAt(cam, g, [((x + 0.5) / w) * g.res[0], ((y + 0.5) / h) * g.res[1]]);
      if (!p || p[0] < 0 || p[1] < 0 || p[0] > camW || p[1] > camH) continue;
      const fx = Math.min(Math.max(p[0] - 0.5, 0), camW - 1.001), fy = Math.min(Math.max(p[1] - 0.5, 0), camH - 1.001);
      const i = Math.floor(fx), j = Math.floor(fy), ax = fx - i, ay = fy - j, k = j * camW + i;
      out[y * w + x] = (v[k] * (1 - ax) + v[k + 1] * ax) * (1 - ay) + (v[k + camW] * (1 - ax) + v[k + camW + 1] * ax) * ay;
    }
  return { v: out, w, h };
}

export interface ShapeOptions {
  threshold: number;
  /** Fraction of the picture's width to grow (or shrink) the shapes. */
  grow: number;
  /** Smallest object kept, and largest hole filled, as fractions of the picture. */
  smallest: number;
  fill: number;
}

/** Outlines of the objects in the projector's picture. */
export function objectOutlines(r: { v: Float32Array; w: number; h: number }, o: ShapeOptions): Outline[] {
  const { w, h } = r, bin = new Uint8Array(w * h);
  for (let i = 0; i < bin.length; i++) bin[i] = r.v[i] >= o.threshold ? 1 : 0;
  // Close thin gaps (rows the camera could not decode along an object's edge), then tidy and grow.
  let b = grow(grow(bin, w, h, 1.5), w, h, -1.5);
  b = clean(b, w, h, Math.max(4, o.smallest * w * h), Math.max(4, o.fill * w * h));
  b = grow(b, w, h, o.grow * w);
  const all = outlines(b, w, h);
  // A hole with another object in it stays lit: cutting it out would black out that object too.
  const solid = all.filter((x) => !x.hole);
  return all.filter((x) => !x.hole || !solid.some((s) => insidePolygon(x.points, s.points[0][0], s.points[0][1])));
}

// ---------------------------------------------------------------- the map of a live mask

/** Where a grid of projector points lands in the camera picture (0..1), packed small enough for the site profile. */
export interface MaskMap { cols: number; rows: number; uv: string }

const NONE = 65535;

export function packMaskMap(cam: Float32Array, g: Grid, camW: number, camH: number, cols = 65): MaskMap {
  const rows = Math.max(3, Math.round(((cols - 1) * g.res[1]) / g.res[0]) + 1);
  const p: (V2 | null)[] = [];
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) p.push(cameraAt(cam, g, [(i / (cols - 1)) * g.res[0], (j / (rows - 1)) * g.res[1]]));
  // One more ring around what was seen, continued straight on, so the border is not lost.
  const q = p.slice();
  const get = (i: number, j: number) => (i < 0 || j < 0 || i >= cols || j >= rows ? null : p[j * cols + i]);
  for (let j = 0; j < rows; j++)
    for (let i = 0; i < cols; i++) {
      if (get(i, j)) continue;
      let x = 0, y = 0, n = 0;
      for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const u = get(i + a, j + b), v = get(i + 2 * a, j + 2 * b);
        if (u && v) { x += 2 * u[0] - v[0]; y += 2 * u[1] - v[1]; n++; }
      }
      if (n) q[j * cols + i] = [x / n, y / n];
    }
  const out = new Uint16Array(cols * rows * 2).fill(NONE);
  q.forEach((v, k) => {
    if (!v) return;
    const x = v[0] / camW, y = v[1] / camH;
    if (x < 0 || y < 0 || x > 1 || y > 1) return;
    out[k * 2] = Math.round(x * 65534);
    out[k * 2 + 1] = Math.round(y * 65534);
  });
  let s = '';
  for (const b of new Uint8Array(out.buffer)) s += String.fromCharCode(b);
  return { cols, rows, uv: btoa(s) };
}

/** Per node: x, y (0..1 of the camera picture), seen (0/1), unused. */
export function unpackMaskMap(m: MaskMap): Float32Array | null {
  try {
    const s = atob(m.uv), b = Uint8Array.from(s, (c) => c.charCodeAt(0));
    if (b.length !== m.cols * m.rows * 4 || m.cols < 2 || m.rows < 2) return null;
    const u = new Uint16Array(b.buffer), out = new Float32Array(m.cols * m.rows * 4);
    for (let k = 0; k < m.cols * m.rows; k++) {
      if (u[k * 2] === NONE) continue;
      out[k * 4] = u[k * 2] / 65534;
      out[k * 4 + 1] = u[k * 2 + 1] / 65534;
      out[k * 4 + 2] = 1;
    }
    return out;
  } catch {
    return null;
  }
}
