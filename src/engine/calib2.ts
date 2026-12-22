// Several cameras, and keeping a calibration: what more than one camera measured is stitched
// into one picture through the projector pixels two cameras both saw, and a quick check later
// finds whether projectors (or a camera) moved from a few dots per projector, then moves the
// measurement with them instead of measuring everything again.

import { applyH, invert3, type Mat3 } from './math';
import type { V2, Grid } from './calib';

// ---------------------------------------------------------------- small linear algebra

export function mul3(a: Mat3, b: Mat3): Mat3 {
  const o = [0, 0, 0, 0, 0, 0, 0, 0, 0] as Mat3;
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) o[i * 3 + j] += a[i * 3 + k] * b[k * 3 + j];
  return o;
}

export const IDENTITY: Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];

/** Solves A x = b (n × n, row-major) by Gaussian elimination with partial pivoting; null if singular. */
function solve(A: Float64Array, b: Float64Array, n: number): Float64Array | null {
  const a = Float64Array.from(A), x = Float64Array.from(b);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(a[r * n + c]) > Math.abs(a[p * n + c])) p = r;
    if (Math.abs(a[p * n + c]) < 1e-12) return null;
    if (p !== c) {
      for (let k = 0; k < n; k++) [a[c * n + k], a[p * n + k]] = [a[p * n + k], a[c * n + k]];
      [x[c], x[p]] = [x[p], x[c]];
    }
    for (let r = c + 1; r < n; r++) {
      const f = a[r * n + c] / a[c * n + c];
      if (!f) continue;
      for (let k = c; k < n; k++) a[r * n + k] -= f * a[c * n + k];
      x[r] -= f * x[c];
    }
  }
  for (let r = n - 1; r >= 0; r--) {
    let s = x[r];
    for (let k = r + 1; k < n; k++) s -= a[r * n + k] * x[k];
    x[r] = s / a[r * n + r];
  }
  return x;
}

// ---------------------------------------------------------------- homographies

function normaliser(pts: V2[]): Mat3 {
  let cx = 0, cy = 0;
  for (const p of pts) { cx += p[0]; cy += p[1]; }
  cx /= pts.length; cy /= pts.length;
  let d = 0;
  for (const p of pts) d += Math.hypot(p[0] - cx, p[1] - cy);
  d /= pts.length;
  const s = d > 1e-12 ? Math.SQRT2 / d : 1;
  return [s, 0, -s * cx, 0, s, -s * cy, 0, 0, 1];
}

/** Least-squares homography src → dst (normalised DLT); null when the points are degenerate. */
export function fitHomography(src: V2[], dst: V2[]): Mat3 | null {
  const n = Math.min(src.length, dst.length);
  if (n < 4) return null;
  const Ts = normaliser(src.slice(0, n)), Td = normaliser(dst.slice(0, n));
  const A = new Float64Array(64), b = new Float64Array(8);
  const row = new Float64Array(8);
  for (let i = 0; i < n; i++) {
    const [x, y] = applyH(Ts, src[i][0], src[i][1]);
    const [u, v] = applyH(Td, dst[i][0], dst[i][1]);
    for (const [r, t] of [[[x, y, 1, 0, 0, 0, -x * u, -y * u], u], [[0, 0, 0, x, y, 1, -x * v, -y * v], v]] as [number[], number][]) {
      row.set(r);
      for (let p = 0; p < 8; p++) {
        b[p] += row[p] * t;
        for (let q = 0; q < 8; q++) A[p * 8 + q] += row[p] * row[q];
      }
    }
  }
  const h = solve(A, b, 8);
  if (!h || h.some((v) => !Number.isFinite(v))) return null;
  const H = mul3(invert3(Td), mul3([h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1], Ts));
  return Math.abs(H[8]) > 1e-15 ? (H.map((v) => v / H[8]) as Mat3) : null;
}

/** Homography that ignores wrong pairs: 4-point samples (seeded, so results repeat), then least squares on the pairs within `tol`. */
export function robustHomography(src: V2[], dst: V2[], tol: number, iters = 300, seed = 7): { H: Mat3; inliers: boolean[]; rms: number } | null {
  const n = Math.min(src.length, dst.length);
  if (n < 4) return null;
  let s = seed;
  const rnd = () => ((s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff) / 0x7fffffff);
  const count = (H: Mat3): [boolean[], number] => {
    const f: boolean[] = new Array(n);
    let c = 0;
    for (let i = 0; i < n; i++) {
      const [x, y] = applyH(H, src[i][0], src[i][1]);
      f[i] = Math.hypot(x - dst[i][0], y - dst[i][1]) < tol;
      if (f[i]) c++;
    }
    return [f, c];
  };
  let best: boolean[] | null = null, bestCount = 0;
  const all = fitHomography(src, dst);
  if (all) [best, bestCount] = count(all);
  for (let it = 0; it < iters && bestCount < n; it++) {
    const pick = new Set<number>();
    while (pick.size < 4) pick.add(Math.floor(rnd() * n) % n);
    const ids = [...pick];
    const H = fitHomography(ids.map((i) => src[i]), ids.map((i) => dst[i]));
    if (!H) continue;
    const [f, c] = count(H);
    if (c > bestCount) { best = f; bestCount = c; }
  }
  if (!best || bestCount < 4) return null;
  let H: Mat3 | null = null;
  for (let round = 0; round < 2; round++) {
    const keep = best!;
    H = fitHomography(src.filter((_, i) => keep[i]), dst.filter((_, i) => keep[i]));
    if (!H) return null;
    [best, bestCount] = count(H);
    if (bestCount < 4) return null;
  }
  let e = 0;
  for (let i = 0; i < n; i++) if (best![i]) { const [x, y] = applyH(H!, src[i][0], src[i][1]); e += (x - dst[i][0]) ** 2 + (y - dst[i][1]) ** 2; }
  return { H: H!, inliers: best!, rms: Math.sqrt(e / bestCount) };
}

// ---------------------------------------------------------------- smooth corrections

/** A smooth 2D correction through points: Gaussian radial basis functions, lightly smoothed; it
 * fades to nothing away from the points. */
export class Rbf {
  private cx: Float64Array;
  private cy: Float64Array;
  private wx: Float64Array;
  private wy: Float64Array;
  private k: number;

  constructor(pts: V2[], vals: V2[], sigma: number, smooth = 1e-3) {
    const n = pts.length;
    this.k = -1 / (2 * sigma * sigma);
    this.cx = Float64Array.from(pts, (p) => p[0]);
    this.cy = Float64Array.from(pts, (p) => p[1]);
    const K = new Float64Array(n * n);
    for (let i = 0; i < n; i++)
      for (let j = 0; j < n; j++) K[i * n + j] = Math.exp(this.k * ((this.cx[i] - this.cx[j]) ** 2 + (this.cy[i] - this.cy[j]) ** 2)) + (i === j ? smooth : 0);
    this.wx = solve(K, Float64Array.from(vals, (v) => v[0]), n) ?? new Float64Array(n);
    this.wy = solve(K, Float64Array.from(vals, (v) => v[1]), n) ?? new Float64Array(n);
  }

  at(x: number, y: number): V2 {
    let sx = 0, sy = 0;
    for (let i = 0; i < this.cx.length; i++) {
      const w = Math.exp(this.k * ((x - this.cx[i]) ** 2 + (y - this.cy[i]) ** 2));
      sx += this.wx[i] * w;
      sy += this.wy[i] * w;
    }
    return [sx, sy];
  }
}

/** A mapping between two pictures of the same screen: a homography plus a smooth correction. */
export interface PictureMap { H: Mat3; rbf: Rbf | null }

export function mapPoint(m: PictureMap, x: number, y: number): V2 {
  const [u, v] = applyH(m.H, x, y);
  if (!m.rbf) return [u, v];
  const [dx, dy] = m.rbf.at(x, y);
  return [u + dx, v + dy];
}

/** Thins pairs to at most `cells`² points: per cell of a grid over the source points, the mean
 * position and the median value (so a few wrong pairs do not pull). */
function thin(src: V2[], vals: V2[], cells = 24): { pts: V2[]; vals: V2[] } {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of src) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  const sx = (x1 - x0) / cells || 1, sy = (y1 - y0) / cells || 1;
  const acc = new Map<number, { x: number; y: number; vx: number[]; vy: number[] }>();
  src.forEach(([x, y], i) => {
    const key = Math.min(cells - 1, Math.floor((x - x0) / sx)) * cells + Math.min(cells - 1, Math.floor((y - y0) / sy));
    let a = acc.get(key);
    if (!a) acc.set(key, (a = { x: 0, y: 0, vx: [], vy: [] }));
    a.x += x; a.y += y; a.vx.push(vals[i][0]); a.vy.push(vals[i][1]);
  });
  const pts: V2[] = [], out: V2[] = [];
  const mid = (v: number[]) => {
    const o = v.slice().sort((p, q) => p - q), h = o.length >> 1;
    return o.length % 2 ? o[h] : (o[h - 1] + o[h]) / 2;
  };
  for (const a of acc.values()) { pts.push([a.x / a.vx.length, a.y / a.vx.length]); out.push([mid(a.vx), mid(a.vy)]); }
  return { pts, vals: out };
}

/**
 * Fits a picture mapping to pairs: a homography (robust, with a tolerance that grows with the
 * picture, as lens distortion does), then a smooth correction for the rest; pairs more than `tol`
 * off the smooth result are dropped and the correction fitted again.
 */
export function fitPictureMap(src: V2[], dst: V2[], tol: number, smoothScale = 0.2): (PictureMap & { rms: number; used: number }) | null {
  const n = Math.min(src.length, dst.length);
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (let i = 0; i < n; i++) { const [x, y] = src[i]; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  const span = Math.max(x1 - x0, y1 - y0);
  const r = robustHomography(src, dst, Math.max(tol, 0.03 * span));
  if (!r) return null;
  const res: V2[] = [];
  for (let i = 0; i < n; i++) { const [x, y] = applyH(r.H, src[i][0], src[i][1]); res.push([dst[i][0] - x, dst[i][1] - y]); }
  const sigma = Math.max(4, smoothScale * span);
  let keep = Array.from({ length: n }, () => true);
  let rbf: Rbf | null = null;
  for (let round = 0; round < 2 && n >= 8; round++) {
    const s = src.slice(0, n).filter((_, i) => keep[i]), v = res.filter((_, i) => keep[i]);
    if (s.length < 8) break;
    const t = thin(s, v);
    rbf = new Rbf(t.pts, t.vals, sigma);
    keep = res.map((e, i) => { const c = rbf!.at(src[i][0], src[i][1]); return Math.hypot(e[0] - c[0], e[1] - c[1]) < tol; });
  }
  if (!rbf) keep = r.inliers.slice(0, n);
  const m: PictureMap = { H: r.H, rbf };
  let e = 0, used = 0;
  for (let i = 0; i < n; i++) {
    if (!keep[i]) continue;
    const q = mapPoint(m, src[i][0], src[i][1]);
    e += (q[0] - dst[i][0]) ** 2 + (q[1] - dst[i][1]) ** 2;
    used++;
  }
  if (used < 4) return null;
  return { ...m, rms: Math.sqrt(e / used), used };
}

// ---------------------------------------------------------------- several cameras

/** What one camera measured: per output, the camera position of every grid node (NaN unseen),
 * the white light at each node, and the colour response. */
export interface CameraCapture {
  w: number;
  h: number;
  outputs: Map<string, { cam: Float32Array; light: Float32Array; rgb: [number, number, number] | null }>;
}

export interface MergedOutput {
  cam: Float32Array;
  light: Float32Array;
  rgb: [number, number, number] | null;
  /** The camera that saw the output best. */
  camera: number;
  /** The nodes in each camera's own picture, the best camera first. */
  raws: { camera: number; cam: Float32Array }[];
}

export interface Merged {
  /** Each camera's picture → the stitched picture (null: could not be joined). */
  maps: (PictureMap | null)[];
  size: V2;
  outputs: Map<string, MergedOutput>;
  problems: string[];
}

const seenCount = (cam: Float32Array) => { let n = 0; for (let k = 0; k < cam.length; k += 2) if (cam[k] === cam[k]) n++; return n; };

function median(a: number[]): number {
  if (!a.length) return NaN;
  const s = a.slice().sort((x, y) => x - y);
  return s[s.length >> 1];
}

/**
 * Joins several cameras' measurements into the first camera's picture (extended past its edges):
 * each further camera is mapped through the projector pixels it shares with cameras already
 * joined. Light and colour are scaled to the first camera's exposure.
 */
export function mergeCameras(caps: CameraCapture[], names: string[] = [], fixedOffset?: V2): Merged {
  const problems: string[] = [];
  const maps: (PictureMap | null)[] = caps.map((_, c) => (c === 0 ? { H: IDENTITY, rbf: null } : null));
  const gain: number[] = caps.map((_, c) => (c === 0 ? 1 : NaN));
  const rgbGain: ([number, number, number] | null)[] = caps.map((_, c) => (c === 0 ? [1, 1, 1] : null));
  const name = (c: number) => names[c] || `camera ${c + 1}`;
  const skip = new Set<number>();
  for (;;) {
    let best = -1, pairs: { src: V2[]; dst: V2[]; lights: number[]; rgb: number[][] } | null = null;
    for (let c = 0; c < caps.length; c++) {
      if (maps[c] || skip.has(c)) continue;
      const src: V2[] = [], dst: V2[] = [], lights: number[] = [], rgb: number[][] = [];
      for (let m = 0; m < caps.length; m++) {
        const mm = maps[m];
        if (!mm) continue;
        for (const [id, a] of caps[c].outputs) {
          const b = caps[m].outputs.get(id);
          if (!b || b.cam.length !== a.cam.length) continue;
          for (let k = 0; k < a.cam.length; k += 2) {
            if (a.cam[k] !== a.cam[k] || b.cam[k] !== b.cam[k]) continue;
            src.push([a.cam[k], a.cam[k + 1]]);
            dst.push(mapPoint(mm, b.cam[k], b.cam[k + 1]));
            if (a.light[k >> 1] > 4 && b.light[k >> 1] > 4) lights.push((b.light[k >> 1] * gain[m]) / a.light[k >> 1]);
          }
          if (a.rgb && b.rgb && rgbGain[m]) rgb.push([0, 1, 2].map((i) => (b.rgb![i] * rgbGain[m]![i]) / Math.max(1e-6, a.rgb![i])));
        }
      }
      if (!pairs || src.length > pairs.src.length) { best = c; pairs = { src, dst, lights, rgb }; }
    }
    if (best < 0 || !pairs) break;
    if (pairs.src.length < 12) {
      for (let c = 0; c < caps.length; c++) if (!maps[c] && !skip.has(c)) problems.push(`${name(c)} sees no projector that a joined camera also sees, so its measurement could not be joined.`);
      break;
    }
    const fit = fitPictureMap(pairs.src, pairs.dst, 3);
    if (!fit) {
      problems.push(`${name(best)} could not be joined to the other cameras (the shared projector pixels do not agree).`);
      skip.add(best);
      continue;
    }
    if (fit.used < 0.6 * pairs.src.length) problems.push(`${name(best)}: only ${Math.round((100 * fit.used) / pairs.src.length)} % of the shared points agree; check that the camera did not move during the measurement.`);
    maps[best] = { H: fit.H, rbf: fit.rbf };
    gain[best] = pairs.lights.length ? median(pairs.lights) : 1;
    rgbGain[best] = pairs.rgb.length ? ([0, 1, 2].map((i) => median(pairs!.rgb.map((r) => r[i]))) as [number, number, number]) : [gain[best], gain[best], gain[best]];
  }

  const outputs = new Map<string, MergedOutput>();
  const ids = new Set<string>();
  for (const c of caps) for (const id of c.outputs.keys()) ids.add(id);
  for (const id of ids) {
    const views = caps.map((c, i) => ({ i, v: c.outputs.get(id) })).filter((x) => x.v && maps[x.i]) as { i: number; v: NonNullable<ReturnType<CameraCapture['outputs']['get']>> }[];
    if (!views.length) continue;
    const top = views.reduce((a, b) => (seenCount(b.v.cam) > seenCount(a.v.cam) ? b : a));
    const len = top.v.cam.length;
    const cam = new Float32Array(len).fill(NaN);
    const sum = new Float64Array(len), n = new Float64Array(len >> 1);
    for (const { i, v } of views) {
      const m = maps[i]!;
      for (let k = 0; k < len; k += 2) {
        if (v.cam[k] !== v.cam[k]) continue;
        const [x, y] = i === 0 ? [v.cam[k], v.cam[k + 1]] : mapPoint(m, v.cam[k], v.cam[k + 1]);
        // The best view counts most where both saw a node.
        const w = i === top.i ? 2 : 1;
        sum[k] += x * w; sum[k + 1] += y * w; n[k >> 1] += w;
      }
    }
    for (let k = 0; k < len; k += 2) if (n[k >> 1] > 0) { cam[k] = sum[k] / n[k >> 1]; cam[k + 1] = sum[k + 1] / n[k >> 1]; }
    const g = gain[top.i], rg = rgbGain[top.i];
    outputs.set(id, {
      cam,
      light: Float32Array.from(top.v.light, (l) => l * g),
      rgb: top.v.rgb && rg ? ([0, 1, 2].map((c) => top.v.rgb![c] * rg[c]) as [number, number, number]) : top.v.rgb,
      camera: top.i,
      raws: views.slice().sort((a, b) => seenCount(b.v.cam) - seenCount(a.v.cam)).map(({ i, v }) => ({ camera: i, cam: Float32Array.from(v.cam) })),
    });
  }

  // The stitched picture: every joined camera's frame, moved so nothing is left of or above 0.
  let x0 = 0, y0 = 0, x1 = caps[0]?.w ?? 0, y1 = caps[0]?.h ?? 0;
  caps.forEach((c, i) => {
    const m = maps[i];
    if (!m || i === 0) return;
    for (let t = 0; t <= 8; t++) {
      const f = t / 8;
      for (const [x, y] of [[f * c.w, 0], [f * c.w, c.h], [0, f * c.h], [c.w, f * c.h]] as V2[]) {
        const [u, v] = applyH(m.H, x, y);
        if (!Number.isFinite(u) || !Number.isFinite(v)) continue;
        x0 = Math.min(x0, u); x1 = Math.max(x1, u); y0 = Math.min(y0, v); y1 = Math.max(y1, v);
      }
    }
  });
  const W0 = caps[0]?.w ?? 1, H0 = caps[0]?.h ?? 1;
  x0 = Math.max(x0, -2 * W0); y0 = Math.max(y0, -2 * H0); x1 = Math.min(x1, 3 * W0); y1 = Math.min(y1, 3 * H0);
  const ox = fixedOffset ? fixedOffset[0] : -Math.floor(x0), oy = fixedOffset ? fixedOffset[1] : -Math.floor(y0);
  if (ox || oy) {
    const T: Mat3 = [1, 0, ox, 0, 1, oy, 0, 0, 1];
    maps.forEach((m, i) => { if (m) maps[i] = { H: mul3(T, m.H), rbf: m.rbf }; });
    for (const o of outputs.values()) for (let k = 0; k < o.cam.length; k += 2) if (o.cam[k] === o.cam[k]) { o.cam[k] += ox; o.cam[k + 1] += oy; }
  }
  return { maps, size: [Math.max(1, Math.ceil(x1 + ox)), Math.max(1, Math.ceil(y1 + oy))], outputs, problems };
}

/** The stitched picture: for every pixel, the first camera (in order) whose frame covers it. */
export function stitchPictures(pics: { data: Uint8ClampedArray; w: number; h: number; H: Mat3 | null }[], size: V2): Uint8ClampedArray<ArrayBuffer> {
  const [W, H] = size;
  const out = new Uint8ClampedArray(W * H * 4);
  const inv = pics.map((p) => (p.H ? invert3(p.H) : null));
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      for (let i = 0; i < pics.length; i++) {
        const m = inv[i];
        if (!m) continue;
        const [u, v] = applyH(m, x + 0.5, y + 0.5);
        const p = pics[i];
        if (!(u >= 0 && v >= 0 && u < p.w && v < p.h)) continue;
        const s = ((v | 0) * p.w + (u | 0)) * 4, d = (y * W + x) * 4;
        if (p.data[s + 3] === 0) continue;
        out[d] = p.data[s]; out[d + 1] = p.data[s + 1]; out[d + 2] = p.data[s + 2]; out[d + 3] = p.data[s + 3];
        break;
      }
    }
  return out;
}

// ---------------------------------------------------------------- checking a calibration

/** Dots a projector shows for a check: an nx × ny grid, one dot in the middle of each cell. */
export function dotLayout(res: V2): { spacing: V2; radius: number; points: V2[] } {
  const nx = 8, ny = Math.max(3, Math.round((8 * res[1]) / res[0]));
  const spacing: V2 = [res[0] / nx, res[1] / ny];
  const points: V2[] = [];
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) points.push([(i + 0.5) * spacing[0], (j + 0.5) * spacing[1]]);
  return { spacing, radius: Math.max(4, Math.min(spacing[0], spacing[1]) * 0.12), points };
}

/** Camera position of projector pixel `p` from a measured node grid (bilinear; null where unseen). */
export function cameraAt(cam: Float32Array, g: Grid, p: V2): V2 | null {
  const fx = Math.min(Math.max(p[0] / g.res[0], 0), 1) * (g.cols - 1), fy = Math.min(Math.max(p[1] / g.res[1], 0), 1) * (g.rows - 1);
  const i = Math.min(Math.floor(fx), g.cols - 2), j = Math.min(Math.floor(fy), g.rows - 2);
  const ax = fx - i, ay = fy - j;
  const n = [j * g.cols + i, j * g.cols + i + 1, (j + 1) * g.cols + i, (j + 1) * g.cols + i + 1];
  const w = [(1 - ax) * (1 - ay), ax * (1 - ay), (1 - ax) * ay, ax * ay];
  let x = 0, y = 0;
  for (let k = 0; k < 4; k++) {
    const cx = cam[n[k] * 2];
    if (cx !== cx) return null;
    x += cx * w[k];
    y += cam[n[k] * 2 + 1] * w[k];
  }
  return [x, y];
}

/** Finds each dot near where it is expected: the brightest spot within `win` pixels and the
 * weighted centre of the bright patch around it. */
export function findDots(diff: Float32Array, w: number, h: number, expected: (V2 | null)[], win: number, minLight = 20): (V2 | null)[] {
  const R = Math.max(3, Math.round(win));
  const seen = new Uint8Array(w * h);
  return expected.map((e) => {
    if (!e) return null;
    const x0 = Math.max(0, Math.round(e[0] - R)), x1 = Math.min(w - 1, Math.round(e[0] + R));
    const y0 = Math.max(0, Math.round(e[1] - R)), y1 = Math.min(h - 1, Math.round(e[1] + R));
    if (x0 > x1 || y0 > y1) return null;
    let top = -Infinity, at = -1;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) { const v = diff[y * w + x]; if (v > top) { top = v; at = y * w + x; } }
    if (top < minLight) return null;
    const t = top * 0.5;
    // The patch around the brightest pixel (so a neighbouring dot at the window's edge does not pull).
    const stack = [at];
    seen[at] = 1;
    let sw = 0, sx = 0, sy = 0;
    const touched: number[] = [at];
    while (stack.length) {
      const i = stack.pop()!;
      const x = i % w, y = (i / w) | 0;
      const v = diff[i] - t;
      sw += v; sx += v * (x + 0.5); sy += v * (y + 0.5);
      for (const n of [i - 1, i + 1, i - w, i + w]) {
        const nx = n % w, ny = (n / w) | 0;
        if (n < 0 || n >= w * h || nx < x0 || nx > x1 || ny < y0 || ny > y1 || Math.abs(nx - x) > 1 || seen[n] || diff[n] <= t) continue;
        seen[n] = 1;
        touched.push(n);
        stack.push(n);
      }
    }
    for (const i of touched) seen[i] = 0;
    return sw > 0 ? ([sx / sw, sy / sw] as V2) : null;
  });
}

/** How one output's dots moved in its camera's picture, and the movement as a smooth field. */
export interface Drift {
  found: number;
  total: number;
  /** Median and largest movement in projector pixels, and the median in camera pixels. */
  median: number;
  max: number;
  cameraPx: number;
  field: PictureMap | null;
  pairs: { from: V2; to: V2 }[];
}

/** Compares where dots were expected with where they were found. */
export function driftOf(expected: (V2 | null)[], found: (V2 | null)[], points: V2[], spacing: V2): Drift {
  const pairs: { from: V2; to: V2; p: V2 }[] = [];
  expected.forEach((e, i) => { const f = found[i]; if (e && f) pairs.push({ from: e, to: f, p: points[i] }); });
  const total = expected.filter(Boolean).length;
  if (pairs.length < 4) return { found: pairs.length, total, median: NaN, max: NaN, cameraPx: NaN, field: null, pairs };
  // Projector pixels per camera pixel, from neighbouring dots.
  const ratios: number[] = [];
  for (const a of pairs) for (const b of pairs) {
    const dp = Math.hypot(a.p[0] - b.p[0], a.p[1] - b.p[1]);
    if (dp > 0 && dp <= 1.01 * Math.hypot(spacing[0], spacing[1])) ratios.push(dp / Math.max(1e-6, Math.hypot(a.from[0] - b.from[0], a.from[1] - b.from[1])));
  }
  const scale = median(ratios) || 1;
  const moves = pairs.map((q) => Math.hypot(q.to[0] - q.from[0], q.to[1] - q.from[1]));
  const fit = fitPictureMap(pairs.map((q) => q.from), pairs.map((q) => q.to), 2.5, 0.6);
  return { found: pairs.length, total, median: median(moves) * scale, max: Math.max(...moves) * scale, cameraPx: median(moves), field: fit ? { H: fit.H, rbf: fit.rbf } : null, pairs };
}

/** One movement for everything a camera saw (it moved, not the projectors), if one fits all dots. */
export function sharedMovement(drifts: Drift[], minOutputs = 2): { H: Mat3; rms: number } | null {
  const used = drifts.filter((d) => d.field && d.pairs.length >= 6);
  if (used.length < minOutputs) return null;
  const src = used.flatMap((d) => d.pairs.map((p) => p.from)), dst = used.flatMap((d) => d.pairs.map((p) => p.to));
  const r = robustHomography(src, dst, 1.5);
  if (!r || r.inliers.filter(Boolean).length < 0.9 * src.length) return null;
  return { H: r.H, rms: r.rms };
}

/** Moves measured node positions by a drift field (NaN stays NaN). */
export function moveNodes(cam: Float32Array, field: PictureMap): Float32Array {
  const out = new Float32Array(cam.length).fill(NaN);
  for (let k = 0; k < cam.length; k += 2) {
    if (cam[k] !== cam[k]) continue;
    const [x, y] = mapPoint(field, cam[k], cam[k + 1]);
    out[k] = x;
    out[k + 1] = y;
  }
  return out;
}

/**
 * Carries a movement seen in one camera's picture (`raw` → `moved`) over to the stitched picture,
 * using how the grid itself maps from that camera to the stitched picture around each node.
 */
export function carryOver(cam: Float32Array, raw: Float32Array, moved: Float32Array, g: Grid, fallback: Mat3 | null): Float32Array {
  const out = new Float32Array(cam.length).fill(NaN);
  const ok = (i: number, j: number) => i >= 0 && j >= 0 && i < g.cols && j < g.rows && cam[(j * g.cols + i) * 2] === cam[(j * g.cols + i) * 2] && raw[(j * g.cols + i) * 2] === raw[(j * g.cols + i) * 2];
  for (let j = 0; j < g.rows; j++)
    for (let i = 0; i < g.cols; i++) {
      const k = (j * g.cols + i) * 2;
      if (!ok(i, j) || moved[k] !== moved[k]) continue;
      const dx = moved[k] - raw[k], dy = moved[k + 1] - raw[k + 1];
      // Local derivative of (raw → stitched) from the neighbours along i and j.
      const di = ok(i + 1, j) ? 1 : ok(i - 1, j) ? -1 : 0, dj = ok(i, j + 1) ? 1 : ok(i, j - 1) ? -1 : 0;
      let J: [number, number, number, number] | null = null;
      if (di && dj) {
        const a = k + di * 2, b = k + dj * g.cols * 2;
        const r = [raw[a] - raw[k], raw[b] - raw[k], raw[a + 1] - raw[k + 1], raw[b + 1] - raw[k + 1]];
        const c = [cam[a] - cam[k], cam[b] - cam[k], cam[a + 1] - cam[k + 1], cam[b + 1] - cam[k + 1]];
        const det = r[0] * r[3] - r[1] * r[2];
        if (Math.abs(det) > 1e-9) {
          const inv = [r[3] / det, -r[1] / det, -r[2] / det, r[0] / det];
          J = [c[0] * inv[0] + c[1] * inv[2], c[0] * inv[1] + c[1] * inv[3], c[2] * inv[0] + c[3] * inv[2], c[2] * inv[1] + c[3] * inv[3]];
        }
      }
      if (!J && fallback) {
        const e = 0.5, p = applyH(fallback, raw[k], raw[k + 1]), px = applyH(fallback, raw[k] + e, raw[k + 1]), py = applyH(fallback, raw[k], raw[k + 1] + e);
        J = [(px[0] - p[0]) / e, (py[0] - p[0]) / e, (px[1] - p[1]) / e, (py[1] - p[1]) / e];
      }
      if (!J) J = [1, 0, 0, 1];
      out[k] = cam[k] + J[0] * dx + J[1] * dy;
      out[k + 1] = cam[k + 1] + J[2] * dx + J[3] * dy;
    }
  return out;
}
