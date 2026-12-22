// Image targets (cleanroom): corners (FAST-9 with Harris ranking) on image pyramids, rotation-aware binary descriptors
// (intensity-centroid orientation, 256 rotated point-pair tests), matching by Hamming distance with a ratio test, and a
// RANSAC homography. Tracking warps small patches of the target with the last pose and finds them again near where
// they were (normalised cross-correlation), so it never drifts from the target; poses come from the homography.

import { fitHomography, applyH, invert3, type Mat3 } from '../math';

export interface Gray {
  w: number;
  h: number;
  d: Uint8Array;
}

export function toGray(rgba: ArrayLike<number>, w: number, h: number): Gray {
  const d = new Uint8Array(w * h);
  for (let i = 0, j = 0; i < d.length; i++, j += 4) d[i] = (rgba[j] * 77 + rgba[j + 1] * 150 + rgba[j + 2] * 29) >> 8;
  return { w, h, d };
}

/** Resampled to w × h (area average when shrinking a lot, else bilinear). */
export function resize(g: Gray, w: number, h: number): Gray {
  const d = new Uint8Array(w * h);
  const sx = g.w / w, sy = g.h / h;
  if (sx >= 1.5 || sy >= 1.5) {
    for (let y = 0; y < h; y++) {
      const y0 = Math.floor(y * sy), y1 = Math.max(y0 + 1, Math.min(g.h, Math.floor((y + 1) * sy)));
      for (let x = 0; x < w; x++) {
        const x0 = Math.floor(x * sx), x1 = Math.max(x0 + 1, Math.min(g.w, Math.floor((x + 1) * sx)));
        let s = 0;
        for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) s += g.d[yy * g.w + xx];
        d[y * w + x] = s / ((y1 - y0) * (x1 - x0));
      }
    }
    return { w, h, d };
  }
  for (let y = 0; y < h; y++) {
    const fy = Math.min(g.h - 1.001, Math.max(0, (y + 0.5) * sy - 0.5));
    const y0 = Math.floor(fy), ty = fy - y0;
    for (let x = 0; x < w; x++) {
      const fx = Math.min(g.w - 1.001, Math.max(0, (x + 0.5) * sx - 0.5));
      const x0 = Math.floor(fx), tx = fx - x0;
      const i = y0 * g.w + x0;
      const a = g.d[i] + (g.d[i + 1] - g.d[i]) * tx, b = g.d[i + g.w] + (g.d[i + g.w + 1] - g.d[i + g.w]) * tx;
      d[y * w + x] = a + (b - a) * ty;
    }
  }
  return { w, h, d };
}

/** Binomial blur [1 4 6 4 1]/16 in both directions. */
export function blur(g: Gray): Gray {
  const { w, h } = g;
  const t = new Uint16Array(w * h), d = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const r = y * w;
    for (let x = 0; x < w; x++) {
      const a = g.d[r + Math.max(0, x - 2)], b = g.d[r + Math.max(0, x - 1)], c = g.d[r + x], e = g.d[r + Math.min(w - 1, x + 1)], f = g.d[r + Math.min(w - 1, x + 2)];
      t[r + x] = a + 4 * b + 6 * c + 4 * e + f;
    }
  }
  for (let y = 0; y < h; y++) {
    const ym2 = Math.max(0, y - 2) * w, ym1 = Math.max(0, y - 1) * w, y0 = y * w, yp1 = Math.min(h - 1, y + 1) * w, yp2 = Math.min(h - 1, y + 2) * w;
    for (let x = 0; x < w; x++) d[y0 + x] = (t[ym2 + x] + 4 * t[ym1 + x] + 6 * t[y0 + x] + 4 * t[yp1 + x] + t[yp2 + x] + 128) >> 8;
  }
  return { w, h, d };
}

// ---------------------------------------------------------------- corners

const CIRCLE: [number, number][] = [[0, -3], [1, -3], [2, -2], [3, -1], [3, 0], [3, 1], [2, 2], [1, 3], [0, 3], [-1, 3], [-2, 2], [-3, 1], [-3, 0], [-3, -1], [-2, -2], [-1, -3]];

/** Masks of 16 circle pixels with 9 or more in a row (around the circle). */
const ARC9 = (() => {
  const t = new Uint8Array(65536);
  for (let m = 0; m < 65536; m++) {
    const mm = m | (m << 16);
    let run = 0;
    for (let i = 0; i < 32 && !t[m]; i++) {
      run = (mm >> i) & 1 ? run + 1 : 0;
      if (run >= 9) t[m] = 1;
    }
  }
  return t;
})();

export interface Corner {
  x: number;
  y: number;
  score: number;
}

/** FAST-9 corners (threshold t), ranked by Harris response, at least `border` pixels from the edges. */
export function fastCorners(g: Gray, t: number, border: number): Corner[] {
  const { w, h, d } = g;
  const off = CIRCLE.map(([x, y]) => y * w + x);
  const score = new Float32Array(w * h);
  const found: number[] = [];
  const b = Math.max(3, border);
  for (let y = b; y < h - b; y++) {
    for (let x = b; x < w - b; x++) {
      const i = y * w + x, p = d[i], hi = p + t, lo = p - t;
      // Any run of 9 holds two of the four compass pixels.
      const c0 = d[i + off[0]], c4 = d[i + off[4]], c8 = d[i + off[8]], c12 = d[i + off[12]];
      const nb = (c0 > hi ? 1 : 0) + (c4 > hi ? 1 : 0) + (c8 > hi ? 1 : 0) + (c12 > hi ? 1 : 0);
      const nd = (c0 < lo ? 1 : 0) + (c4 < lo ? 1 : 0) + (c8 < lo ? 1 : 0) + (c12 < lo ? 1 : 0);
      if (nb < 2 && nd < 2) continue;
      let mb = 0, md = 0;
      for (let k = 0; k < 16; k++) {
        const v = d[i + off[k]];
        if (v > hi) mb |= 1 << k;
        else if (v < lo) md |= 1 << k;
      }
      if (!ARC9[mb] && !ARC9[md]) continue;
      score[i] = harris(g, x, y);
      found.push(i);
    }
  }
  const out: Corner[] = [];
  for (const i of found) {
    const s = score[i];
    if (s <= 0) continue;
    if (s < score[i - 1] || s < score[i + 1] || s < score[i - w] || s < score[i + w] || s < score[i - w - 1] || s < score[i - w + 1] || s < score[i + w - 1] || s < score[i + w + 1]) continue;
    out.push({ x: i % w, y: (i / w) | 0, score: s });
  }
  return out;
}

/** Harris response (k = 0.04) over a 7 × 7 window. */
function harris(g: Gray, x: number, y: number): number {
  const { w, d } = g;
  let a = 0, b = 0, c = 0;
  for (let dy = -3; dy <= 3; dy++) {
    const r = (y + dy) * w + x;
    for (let dx = -3; dx <= 3; dx++) {
      const i = r + dx;
      const ix = d[i + 1] - d[i - 1], iy = d[i + w] - d[i - w];
      a += ix * ix;
      b += iy * iy;
      c += ix * iy;
    }
  }
  return a * b - c * c - 0.04 * (a + b) * (a + b);
}

/** The strongest corners, spread out: none closer than `gap` pixels to a stronger one. */
export function spread(corners: Corner[], n: number, gap: number): Corner[] {
  const sorted = [...corners].sort((p, q) => q.score - p.score);
  const cell = Math.max(1, gap);
  const taken = new Map<number, Corner[]>();
  const out: Corner[] = [];
  for (const c of sorted) {
    const gx = Math.floor(c.x / cell), gy = Math.floor(c.y / cell);
    let near = false;
    for (let yy = gy - 1; yy <= gy + 1 && !near; yy++) for (let xx = gx - 1; xx <= gx + 1 && !near; xx++) {
      for (const o of taken.get(yy * 100003 + xx) ?? []) if ((o.x - c.x) ** 2 + (o.y - c.y) ** 2 < gap * gap) { near = true; break; }
    }
    if (near) continue;
    const k = gy * 100003 + gx;
    taken.set(k, [...(taken.get(k) ?? []), c]);
    out.push(c);
    if (out.length >= n) break;
  }
  return out;
}

// ---------------------------------------------------------------- descriptors

const PATCH = 15;
const BINS = 32;

/** 256 point pairs within the patch (deterministic), and the same rotated to each of 32 directions. */
const PAIRS = (() => {
  let s = 0x2545f491;
  const rnd = () => ((s = (Math.imul(s, 1103515245) + 12345) >>> 0) / 4294967296);
  const gauss = () => Math.sqrt(-2 * Math.log(Math.max(1e-9, rnd()))) * Math.cos(2 * Math.PI * rnd());
  const p: number[] = [];
  while (p.length < 1024) {
    const x = gauss() * 6.2, y = gauss() * 6.2;
    if (x * x + y * y > 13 * 13) continue;
    p.push(x, y);
  }
  return p;
})();

const ROTATED = Array.from({ length: BINS }, (_, b) => {
  const a = (b / BINS) * Math.PI * 2, c = Math.cos(a), s = Math.sin(a);
  const r = new Int8Array(1024);
  for (let i = 0; i < 1024; i += 2) {
    r[i] = Math.round(PAIRS[i] * c - PAIRS[i + 1] * s);
    r[i + 1] = Math.round(PAIRS[i] * s + PAIRS[i + 1] * c);
  }
  return r;
});

/** Disk rows for the orientation moments: half widths for dy = −15…15. */
const DISK = Array.from({ length: 2 * PATCH + 1 }, (_, i) => Math.floor(Math.sqrt(PATCH * PATCH - (i - PATCH) ** 2)));

export function orientation(g: Gray, x: number, y: number): number {
  const { w, d } = g;
  let m10 = 0, m01 = 0;
  for (let dy = -PATCH; dy <= PATCH; dy++) {
    const hw = DISK[dy + PATCH], r = (y + dy) * w + x;
    for (let dx = -hw; dx <= hw; dx++) {
      const v = d[r + dx];
      m10 += dx * v;
      m01 += dy * v;
    }
  }
  return Math.atan2(m01, m10);
}

/** 256-bit descriptor (8 words) of a corner on a smoothed image, the tests turned to its direction. */
export function describe(g: Gray, x: number, y: number, angle: number, out: Uint32Array, at: number) {
  const { w, d } = g;
  let bin = Math.round((angle / (Math.PI * 2)) * BINS) % BINS;
  if (bin < 0) bin += BINS;
  const r = ROTATED[bin];
  const c = y * w + x;
  for (let k = 0; k < 8; k++) {
    let word = 0;
    for (let j = 0; j < 32; j++) {
      const q = (k * 32 + j) * 4;
      // Pairs are consecutive points: (q, q+1) and (q+2, q+3).
      const a = d[c + r[q + 1] * w + r[q]], b = d[c + r[q + 3] * w + r[q + 2]];
      if (a < b) word |= 1 << j;
    }
    out[at + k] = word >>> 0;
  }
}

// ---------------------------------------------------------------- features of a picture

export interface Features {
  /** Positions in the picture's own pixels (level 0), and the level each was found on. */
  x: Float32Array;
  y: Float32Array;
  level: Uint8Array;
  desc: Uint32Array;
  count: number;
}

export interface FeatureOptions {
  /** Corners kept per level. */
  perLevel: number;
  levels: number;
  /** Each level is this much smaller. */
  scale: number;
  threshold: number;
}

/** Corners and descriptors over a pyramid. */
export function features(g: Gray, o: FeatureOptions): Features {
  const xs: number[] = [], ys: number[] = [], lv: number[] = [];
  const descs: Uint32Array[] = [];
  let img = g;
  for (let l = 0; l < o.levels; l++) {
    if (l > 0) {
      const w = Math.round(g.w / o.scale ** l), h = Math.round(g.h / o.scale ** l);
      if (w < 2 * (PATCH + 3) + 8 || h < 2 * (PATCH + 3) + 8) break;
      img = resize(g, w, h);
    }
    const sm = blur(img);
    let found = fastCorners(img, o.threshold, PATCH + 3);
    // Too few on a soft picture: try a lower threshold.
    if (found.length < o.perLevel / 2) found = fastCorners(img, Math.max(6, o.threshold / 2), PATCH + 3);
    const keep = spread(found, o.perLevel, Math.max(3, Math.sqrt((img.w * img.h) / (o.perLevel * 6))));
    const k = img.w / g.w;
    const d = new Uint32Array(keep.length * 8);
    keep.forEach((c, i) => {
      describe(sm, c.x, c.y, orientation(sm, c.x, c.y), d, i * 8);
      xs.push(c.x / k);
      ys.push(c.y / (img.h / g.h));
      lv.push(l);
    });
    descs.push(d);
  }
  const desc = new Uint32Array(xs.length * 8);
  let at = 0;
  for (const d of descs) {
    desc.set(d, at);
    at += d.length;
  }
  return { x: Float32Array.from(xs), y: Float32Array.from(ys), level: Uint8Array.from(lv), desc, count: xs.length };
}

function popcount(x: number): number {
  x -= (x >>> 1) & 0x55555555;
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  x = (x + (x >>> 4)) & 0x0f0f0f0f;
  return Math.imul(x, 0x01010101) >>> 24;
}

export function hamming(a: Uint32Array, i: number, b: Uint32Array, j: number): number {
  let s = 0;
  for (let k = 0; k < 8; k++) s += popcount(a[i + k] ^ b[j + k]);
  return s;
}

/** Pairs (frame feature → target feature) that are clearly the best match (ratio test). */
export function match(frame: Features, target: Features, maxDist = 70, ratio = 0.8): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i < frame.count; i++) {
    let best = 1e9, second = 1e9, bj = -1;
    const fi = i * 8;
    for (let j = 0; j < target.count; j++) {
      const dd = hamming(frame.desc, fi, target.desc, j * 8);
      if (dd < best) {
        second = best;
        best = dd;
        bj = j;
      } else if (dd < second) second = dd;
    }
    if (bj >= 0 && best <= maxDist && best < ratio * second) out.push([i, bj]);
  }
  return out;
}

// ---------------------------------------------------------------- geometry

export type Vec2 = [number, number];

/** A homography from point pairs with outliers: the largest set that agrees within `tol` pixels. */
export function ransac(src: Vec2[], dst: Vec2[], tol = 4, iterations = 400, seed = 1): { H: Mat3; inliers: number[] } | null {
  const n = src.length;
  if (n < 6) return null;
  let s = seed >>> 0 || 1;
  const rnd = (m: number) => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) % m);
  let best: number[] = [];
  const tol2 = tol * tol;
  for (let it = 0; it < iterations; it++) {
    const pick = new Set<number>();
    while (pick.size < 4) pick.add(rnd(n));
    const ids = [...pick];
    const H = fitHomography(ids.map((i) => src[i]), ids.map((i) => dst[i]));
    if (!H || !sane(H, src, ids)) continue;
    const inl: number[] = [];
    for (let i = 0; i < n; i++) {
      const p = applyH(H, src[i][0], src[i][1]);
      if ((p[0] - dst[i][0]) ** 2 + (p[1] - dst[i][1]) ** 2 < tol2) inl.push(i);
    }
    if (inl.length > best.length) {
      best = inl;
      // Enough agreement: stop early.
      if (best.length > n * 0.8) break;
    }
  }
  if (best.length < 6) return null;
  // Refit on the agreeing pairs (twice: the refit may take in a few more).
  let H = fitHomography(best.map((i) => src[i]), best.map((i) => dst[i]));
  if (!H) return null;
  for (let k = 0; k < 2; k++) {
    const inl: number[] = [];
    for (let i = 0; i < n; i++) {
      const p = applyH(H, src[i][0], src[i][1]);
      if ((p[0] - dst[i][0]) ** 2 + (p[1] - dst[i][1]) ** 2 < tol2) inl.push(i);
    }
    if (inl.length < 6) break;
    best = inl;
    H = fitHomography(best.map((i) => src[i]), best.map((i) => dst[i])) ?? H;
  }
  return { H, inliers: best };
}

/** Rejects homographies that fold or flip the sample (orientation of the four points kept). */
function sane(H: Mat3, src: Vec2[], ids: number[]): boolean {
  const pts = ids.map((i) => src[i]);
  const dst = pts.map(([x, y]) => applyH(H, x, y));
  const cross = (p: Vec2[], a: number, b: number, c: number) => (p[b][0] - p[a][0]) * (p[c][1] - p[a][1]) - (p[b][1] - p[a][1]) * (p[c][0] - p[a][0]);
  for (const [a, b, c] of [[0, 1, 2], [1, 2, 3], [2, 3, 0], [3, 0, 1]]) {
    if (Math.sign(cross(pts, a, b, c)) !== Math.sign(cross(dst, a, b, c))) return false;
  }
  return true;
}

/** The target's corners (w × h) in the frame. */
export function corners(H: Mat3, w: number, h: number): Vec2[] {
  return [[0, 0], [w, 0], [w, h], [0, h]].map(([x, y]) => applyH(H, x, y));
}

/** A plausible view of a target: convex, not tiny, not a sliver. */
export function plausible(H: Mat3, w: number, h: number, fw: number, fh: number): boolean {
  const c = corners(H, w, h);
  if (c.some(([x, y]) => !Number.isFinite(x) || !Number.isFinite(y))) return false;
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = c[i], b = c[(i + 1) % 4], d = c[(i + 2) % 4];
    const z = (b[0] - a[0]) * (d[1] - b[1]) - (b[1] - a[1]) * (d[0] - b[0]);
    if (Math.abs(z) < 1e-6) return false;
    if (sign && Math.sign(z) !== sign) return false;
    sign = Math.sign(z);
  }
  let area = 0;
  for (let i = 0; i < 4; i++) area += c[i][0] * c[(i + 1) % 4][1] - c[(i + 1) % 4][0] * c[i][1];
  area = Math.abs(area) / 2;
  if (area < fw * fh * 0.004) return false;
  const sides = c.map((p, i) => Math.hypot(c[(i + 1) % 4][0] - p[0], c[(i + 1) % 4][1] - p[1]));
  return Math.min(...sides) > 0.08 * Math.max(...sides) && area < fw * fh * 40;
}

// ---------------------------------------------------------------- tracking

/** Normalised cross-correlation search: where the patch (n × n, values) best fits around (cx, cy) in the frame. */
export function findPatch(frame: Gray, patch: Float32Array, n: number, cx: number, cy: number, r: number): { x: number; y: number; score: number } | null {
  const { w, h, d } = frame;
  const half = n >> 1;
  let pm = 0;
  for (let i = 0; i < patch.length; i++) pm += patch[i];
  pm /= patch.length;
  let pv = 0;
  for (let i = 0; i < patch.length; i++) pv += (patch[i] - pm) ** 2;
  if (pv < patch.length * 25) return null; // flat patches cannot be placed
  let best = -2, bx = 0, by = 0;
  const x0 = Math.round(cx), y0 = Math.round(cy);
  const side = 2 * r + 1;
  const scores = new Float32Array(side * side).fill(-2);
  for (let oy = -r; oy <= r; oy++) {
    for (let ox = -r; ox <= r; ox++) {
      const px = x0 + ox, py = y0 + oy;
      if (px - half < 0 || py - half < 0 || px + half >= w || py + half >= h) continue;
      let sm = 0, ss = 0, sp = 0;
      for (let yy = 0; yy < n; yy++) {
        const row = (py - half + yy) * w + px - half;
        for (let xx = 0; xx < n; xx++) {
          const v = d[row + xx];
          sm += v;
          ss += v * v;
          sp += v * patch[yy * n + xx];
        }
      }
      const m = sm / patch.length, varF = ss - sm * m;
      if (varF < 1) continue;
      const ncc = (sp - pm * sm) / Math.sqrt(varF * pv);
      scores[(oy + r) * side + ox + r] = ncc;
      if (ncc > best) {
        best = ncc;
        bx = ox;
        by = oy;
      }
    }
  }
  if (best < -1) return null;
  // Sub-pixel: a parabola through the best score and its neighbours, in x and in y.
  const at = (ox: number, oy: number) => (Math.abs(ox) <= r && Math.abs(oy) <= r ? scores[(oy + r) * side + ox + r] : -2);
  const peak = (a: number, b: number, c: number) => {
    if (a < -1 || c < -1) return 0;
    const den = a - 2 * b + c;
    return den < -1e-6 ? Math.max(-0.5, Math.min(0.5, (a - c) / (2 * den))) : 0;
  };
  const sx = peak(at(bx - 1, by), best, at(bx + 1, by)), sy = peak(at(bx, by - 1), best, at(bx, by + 1));
  return { x: x0 + bx + sx, y: y0 + by + sy, score: best };
}

/** The n × n patch of the target seen through H (frame pixel grid around frame point (fx, fy)). */
export function warpedPatch(target: Gray, Hinv: Mat3, fx: number, fy: number, n: number, out: Float32Array): boolean {
  const half = n >> 1;
  const { w, h, d } = target;
  for (let yy = 0; yy < n; yy++) {
    for (let xx = 0; xx < n; xx++) {
      const [u, v] = applyH(Hinv, fx - half + xx, fy - half + yy);
      if (!(u >= 0 && v >= 0 && u < w - 1 && v < h - 1)) return false;
      const x0 = Math.floor(u), y0 = Math.floor(v), tx = u - x0, ty = v - y0, i = y0 * w + x0;
      const a = d[i] + (d[i + 1] - d[i]) * tx, b = d[i + w] + (d[i + w + 1] - d[i + w]) * tx;
      out[yy * n + xx] = a + (b - a) * ty;
    }
  }
  return true;
}

export { invert3, applyH, type Mat3 };

// ---------------------------------------------------------------- pose

/** Camera pose of a target plane: rotation (columns: target x, target y, normal) and position, in camera space
 *  (x right, y up, looking down −z, as three.js), with the target 1 unit wide, centred, y up on the target. */
export interface Pose {
  r: [number, number, number, number, number, number, number, number, number];
  t: [number, number, number];
}

/** f: focal length in frame pixels; (cx, cy) the image centre; tw, th: target size in its pixels. */
export function poseFrom(H: Mat3, f: number, cx: number, cy: number, tw: number, th: number): Pose | null {
  // Plane (X, Y) in target widths → target pixels → frame pixels.
  const A: Mat3 = [tw, 0, tw / 2, 0, -tw, th / 2, 0, 0, 1];
  const Ki: Mat3 = [1 / f, 0, -cx / f, 0, 1 / f, -cy / f, 0, 0, 1];
  const G = mul(mul(Ki, H), A);
  const c1 = [G[0], G[3], G[6]], c2 = [G[1], G[4], G[7]], c3 = [G[2], G[5], G[8]];
  const n1 = Math.hypot(...c1), n2 = Math.hypot(...c2);
  if (n1 < 1e-12 || n2 < 1e-12) return null;
  let k = 2 / (n1 + n2);
  // The target is in front of the camera (z > 0 in camera coordinates).
  if (c3[2] * k < 0) k = -k;
  let r1 = c1.map((v) => v * k), r2 = c2.map((v) => v * k);
  const t = c3.map((v) => v * k);
  // Nearest rotation: make the two axes orthonormal symmetrically.
  const a = norm(add(norm(r1), norm(r2))), b = norm(sub(norm(r1), norm(r2)));
  r1 = norm(add(a, b));
  r2 = norm(sub(a, b));
  const r3 = cross(r1, r2);
  // Camera (x right, y down, z forward) → three.js (x right, y up, z back).
  const R: Pose['r'] = [r1[0], r2[0], r3[0], -r1[1], -r2[1], -r3[1], -r1[2], -r2[2], -r3[2]];
  return { r: R, t: [t[0], -t[1], -t[2]] };
}

function mul(a: Mat3, b: Mat3): Mat3 {
  const r = new Array(9).fill(0) as Mat3;
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) r[i * 3 + j] += a[i * 3 + k] * b[k * 3 + j];
  return r;
}
const add = (a: number[], b: number[]) => a.map((v, i) => v + b[i]);
const sub = (a: number[], b: number[]) => a.map((v, i) => v - b[i]);
const norm = (a: number[]) => {
  const n = Math.hypot(...a) || 1;
  return a.map((v) => v / n);
};
const cross = (a: number[], b: number[]) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** Smoothing that follows quick moves and calms jitter when still (one-euro filter), per value. */
export class Smooth {
  private x: number[] | null = null;
  private dx: number[] | null = null;
  constructor(public minCutoff = 1.2, public beta = 0.02, public dCutoff = 1) {}
  reset() {
    this.x = this.dx = null;
  }
  next(v: number[], dt: number): number[] {
    if (!this.x || this.x.length !== v.length || !(dt > 0)) {
      this.x = [...v];
      this.dx = v.map(() => 0);
      return [...v];
    }
    const alpha = (c: number) => 1 / (1 + 1 / (2 * Math.PI * c * dt));
    const ad = alpha(this.dCutoff);
    const dx = v.map((x, i) => this.dx![i] + ad * ((x - this.x![i]) / dt - this.dx![i]));
    const out = v.map((x, i) => {
      const a = alpha(this.minCutoff + this.beta * Math.abs(dx[i]));
      return this.x![i] + a * (x - this.x![i]);
    });
    this.x = out;
    this.dx = dx;
    return out;
  }
}
