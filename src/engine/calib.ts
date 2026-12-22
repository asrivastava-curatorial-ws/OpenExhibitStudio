// Camera calibration of projectors (structured light). Each projector in turn shows Gray-code
// stripes while a camera watches the screen; decoding tells which projector pixel lights every
// camera pixel. From that come:
//   - a warp map: the content position of a grid of projector pixels, through a content area drawn
//     in the camera picture (flat or curved outline, dome, ring around the viewer);
//   - blend weights from the measured overlaps (each projector fades towards its own edge);
//   - black-level lift where fewer projectors overlap;
//   - brightness and colour matching from the camera's view of each projector.
// Pure functions; SimCamera stands in for camera and projectors (tests, and trying it out).

import { applyH, invert3, squareToQuad, type Mat3 } from './math';

export type V2 = [number, number];

// ---------------------------------------------------------------- patterns

/** A structured-light picture on one projector's raster. The output shader draws the same. */
export interface SlPattern {
  kind: 'white' | 'black' | 'gray' | 'color' | 'cross' | 'dots';
  /** cross: crosshair position in raster pixels (aiming a projector at picked points). */
  at?: V2;
  /** gray: 0 = stripes across x (columns), 1 = across y (rows). */
  axis?: 0 | 1;
  /** gray: bit of the Gray code (0 = finest). */
  bit?: number;
  inv?: boolean;
  /** gray: projector pixels per code step. */
  stripe?: number;
  /** color: 0..1 */
  color?: [number, number, number];
  /** dots: one round dot of `radius` pixels in the middle of each `spacing`-sized cell (checks). */
  spacing?: V2;
  radius?: number;
}

export function grayBits(pixels: number, stripe: number): number {
  return Math.max(1, Math.ceil(Math.log2(Math.max(2, Math.ceil(pixels / stripe)))));
}

export function grayToBinary(g: number): number {
  let b = g;
  for (let s = g >> 1; s; s >>= 1) b ^= s;
  return b;
}

/** Light (0..1) of pattern `p` at raster pixel (x, y): the formula of the output shader. */
export function patternValue(p: SlPattern, x: number, y: number): number {
  switch (p.kind) {
    case 'white': return 1;
    case 'black': return 0;
    case 'color': return ((p.color?.[0] ?? 0) + (p.color?.[1] ?? 0) + (p.color?.[2] ?? 0)) / 3;
    case 'cross': return p.at && (Math.abs(x - p.at[0]) < 2 || Math.abs(y - p.at[1]) < 2) ? 1 : 0;
    case 'dots': {
      const [sx, sy] = p.spacing ?? [64, 64], cx = x + 0.5, cy = y + 0.5;
      const dx = cx - (Math.floor(cx / sx) + 0.5) * sx, dy = cy - (Math.floor(cy / sy) + 0.5) * sy;
      return dx * dx + dy * dy <= (p.radius ?? 6) ** 2 ? 1 : 0;
    }
    case 'gray': {
      const s = Math.floor((p.axis ? y : x) / (p.stripe ?? 8));
      const v = ((s ^ (s >> 1)) >> (p.bit ?? 0)) & 1;
      return p.inv ? 1 - v : v;
    }
  }
}

/** Stripe width for a projector seen at `scale` camera pixels per projector pixel. */
export function chooseStripe(scale: number): number {
  const want = 2.6 / Math.max(scale, 1e-3);
  let s = 2;
  while (s < want && s < 128) s *= 2;
  return s;
}

/** Gray-code pairs (pattern, inverse), coarse to fine, for both axes. */
export function graySequence(res: V2, stripe: number): { axis: 0 | 1; bit: number }[] {
  const out: { axis: 0 | 1; bit: number }[] = [];
  for (const axis of [0, 1] as const) for (let b = grayBits(res[axis], stripe) - 1; b >= 0; b--) out.push({ axis, bit: b });
  return out;
}

// ---------------------------------------------------------------- camera frames

/** Grey levels (0..255) of an RGBA picture. */
export function toGrey(rgba: Uint8ClampedArray | Uint8Array, n = rgba.length / 4): Float32Array {
  const g = new Float32Array(n);
  for (let i = 0, k = 0; i < n; i++, k += 4) g[i] = 0.299 * rgba[k] + 0.587 * rgba[k + 1] + 0.114 * rgba[k + 2];
  return g;
}

export function average(frames: Float32Array[]): Float32Array {
  if (frames.length === 1) return frames[0];
  const out = new Float32Array(frames[0].length);
  for (const f of frames) for (let i = 0; i < f.length; i++) out[i] += f[i];
  for (let i = 0; i < out.length; i++) out[i] /= frames.length;
  return out;
}

/** Bilinear sample of a camera-sized float picture. */
export function sample(img: Float32Array, w: number, h: number, x: number, y: number): number {
  const fx = Math.min(Math.max(x - 0.5, 0), w - 1.001), fy = Math.min(Math.max(y - 0.5, 0), h - 1.001);
  const i = Math.floor(fx), j = Math.floor(fy), ax = fx - i, ay = fy - j, k = j * w + i;
  return img[k] * (1 - ax) * (1 - ay) + img[k + 1] * ax * (1 - ay) + img[k + w] * (1 - ax) * ay + img[k + w + 1] * ax * ay;
}

// ---------------------------------------------------------------- decoding

export interface Decoded {
  /** Projector pixel (x, y) lighting each camera pixel; NaN where not reliable. */
  px: Float32Array;
  py: Float32Array;
  count: number;
}

export class Decoder {
  readonly n: number;
  black: Float32Array | null = null;
  white: Float32Array | null = null;
  readonly code: [Uint32Array, Uint32Array];
  /** Smallest |pattern − inverse| seen at each pixel. */
  readonly contrast: Float32Array;

  constructor(readonly w: number, readonly h: number) {
    this.n = w * h;
    this.code = [new Uint32Array(this.n), new Uint32Array(this.n)];
    this.contrast = new Float32Array(this.n).fill(1e9);
  }

  pair(axis: 0 | 1, bit: number, img: Float32Array, inv: Float32Array) {
    const c = this.code[axis], m = this.contrast, mask = 1 << bit;
    for (let i = 0; i < this.n; i++) {
      const d = img[i] - inv[i];
      if (d > 0) c[i] |= mask;
      const a = d < 0 ? -d : d;
      if (a < m[i]) m[i] = a;
    }
  }

  /** Lit area (pixels where white − black ≥ minLight) and its bounding box. */
  lit(minLight = 12): { count: number; box: [number, number, number, number] } {
    const { white, black } = this;
    let count = 0, x0 = this.w, y0 = this.h, x1 = -1, y1 = -1;
    if (!white || !black) return { count, box: [0, 0, 0, 0] };
    for (let i = 0; i < this.n; i++)
      if (white[i] - black[i] >= minLight) {
        count++;
        const x = i % this.w, y = (i / this.w) | 0;
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    return { count, box: [x0, y0, x1 + 1, y1 + 1] };
  }

  decode(stripe: number, res: V2, minLight = 12, minContrast = 0.2): Decoded {
    const px = new Float32Array(this.n).fill(NaN), py = new Float32Array(this.n).fill(NaN);
    const { white, black, contrast } = this;
    let count = 0;
    if (!white || !black) return { px, py, count };
    for (let i = 0; i < this.n; i++) {
      const light = white[i] - black[i];
      if (light < minLight || contrast[i] < minContrast * light) continue;
      const x = (grayToBinary(this.code[0][i]) + 0.5) * stripe, y = (grayToBinary(this.code[1][i]) + 0.5) * stripe;
      if (x >= res[0] || y >= res[1]) continue;
      px[i] = x;
      py[i] = y;
      count++;
    }
    return { px, py, count };
  }
}

// ---------------------------------------------------------------- grid of projector pixels

export interface Grid { cols: number; rows: number; res: V2 }

export function gridFor(res: V2, step: number): Grid {
  return { cols: Math.ceil(res[0] / step) + 1, rows: Math.ceil(res[1] / step) + 1, res };
}

/** Raster position (pixels) of node (i, j). */
export function nodeAt(g: Grid, i: number, j: number): V2 {
  return [(i / (g.cols - 1)) * g.res[0], (j / (g.rows - 1)) * g.res[1]];
}

/**
 * Camera position of every grid node (x, y pairs; NaN where the camera did not see it). Each node
 * fits a local affine map to the decoded pixels around it (weighted least squares), so it stays
 * accurate at the projector's edges and between stripe centres.
 */
export function measureNodes(d: Decoded, camW: number, g: Grid): Float32Array {
  const N = g.cols * g.rows;
  // Per node: Σw, Σw dx, Σw dy, Σw dx², Σw dx dy, Σw dy², Σw cx, Σw cx dx, Σw cx dy, Σw cy, Σw cy dx, Σw cy dy
  const acc = new Float64Array(N * 12);
  const fx = (g.cols - 1) / g.res[0], fy = (g.rows - 1) / g.res[1];
  const add = (i: number, j: number, w: number, dx: number, dy: number, cx: number, cy: number) => {
    if (i < 0 || j < 0 || i >= g.cols || j >= g.rows || w <= 0) return;
    const a = (j * g.cols + i) * 12;
    acc[a] += w; acc[a + 1] += w * dx; acc[a + 2] += w * dy;
    acc[a + 3] += w * dx * dx; acc[a + 4] += w * dx * dy; acc[a + 5] += w * dy * dy;
    acc[a + 6] += w * cx; acc[a + 7] += w * cx * dx; acc[a + 8] += w * cx * dy;
    acc[a + 9] += w * cy; acc[a + 10] += w * cy * dx; acc[a + 11] += w * cy * dy;
  };
  for (let k = 0; k < d.px.length; k++) {
    const x = d.px[k];
    if (x !== x) continue;
    const gx = x * fx, gy = d.py[k] * fy, i = Math.floor(gx), j = Math.floor(gy), ax = gx - i, ay = gy - j;
    const cx = (k % camW) + 0.5, cy = Math.floor(k / camW) + 0.5;
    add(i, j, (1 - ax) * (1 - ay), ax, ay, cx, cy);
    add(i + 1, j, ax * (1 - ay), ax - 1, ay, cx, cy);
    add(i, j + 1, (1 - ax) * ay, ax, ay - 1, cx, cy);
    add(i + 1, j + 1, ax * ay, ax - 1, ay - 1, cx, cy);
  }
  const out = new Float32Array(N * 2).fill(NaN);
  for (let n = 0; n < N; n++) {
    const a = n * 12, w = acc[a];
    if (w < 0.75) continue;
    // Solve [w sx sy; sx sxx sxy; sy sxy syy] [a b c]ᵀ = rhs; the node's position is a.
    const m: Mat3 = [w, acc[a + 1], acc[a + 2], acc[a + 1], acc[a + 3], acc[a + 4], acc[a + 2], acc[a + 4], acc[a + 5]];
    const det = m[0] * (m[4] * m[8] - m[5] * m[7]) - m[1] * (m[3] * m[8] - m[5] * m[6]) + m[2] * (m[3] * m[7] - m[4] * m[6]);
    if (Math.abs(det) > 1e-6 * w * w * w) {
      const inv = invert3(m);
      out[n * 2] = inv[0] * acc[a + 6] + inv[1] * acc[a + 7] + inv[2] * acc[a + 8];
      out[n * 2 + 1] = inv[0] * acc[a + 9] + inv[1] * acc[a + 10] + inv[2] * acc[a + 11];
    } else {
      out[n * 2] = acc[a + 6] / w;
      out[n * 2 + 1] = acc[a + 9] / w;
    }
  }
  fillHoles(out, g, 2);
  return out;
}

/** Fills unseen nodes that lie between seen ones (dust, dark spots), not beyond the edges. */
function fillHoles(xy: Float32Array, g: Grid, passes: number) {
  const ok = (i: number, j: number) => i >= 0 && j >= 0 && i < g.cols && j < g.rows && xy[(j * g.cols + i) * 2] === xy[(j * g.cols + i) * 2];
  for (let p = 0; p < passes; p++) {
    const fill: [number, number, number][] = [];
    for (let j = 0; j < g.rows; j++)
      for (let i = 0; i < g.cols; i++) {
        if (ok(i, j)) continue;
        let sx = 0, sy = 0, n = 0;
        for (const [di, dj] of [[1, 0], [0, 1]]) {
          if (ok(i - di, j - dj) && ok(i + di, j + dj)) {
            const a = ((j - dj) * g.cols + i - di) * 2, b = ((j + dj) * g.cols + i + di) * 2;
            sx += (xy[a] + xy[b]) / 2;
            sy += (xy[a + 1] + xy[b + 1]) / 2;
            n++;
          }
        }
        if (n) fill.push([(j * g.cols + i) * 2, sx / n, sy / n]);
      }
    for (const [k, x, y] of fill) {
      xy[k] = x;
      xy[k + 1] = y;
    }
  }
}

// ---------------------------------------------------------------- content area in the camera picture

/**
 * How content lies on the screen, drawn on the camera picture (the camera stands where viewers do):
 * - outline: the content rectangle's corners (TL, TR, BR, BL) and extra points along each edge
 *   (top, right, bottom, left — in the directions TL→TR, TR→BR, BL→BR, TL→BL) for curved screens.
 *   Four corners alone keep a flat screen's perspective exact.
 * - dome: a fisheye camera at the sweet spot sees the dome; its rim is the circle. Content is a
 *   dome master (fisheye) picture.
 * - ring: a fisheye camera in the middle of a ring or cylinder, looking up; the screen's top and
 *   bottom are circles (inner, outer radius). Content is a panorama, `arc` degrees wide from `start`.
 */
export type ContentArea =
  | { kind: 'outline'; corners: [V2, V2, V2, V2]; edges: [V2[], V2[], V2[], V2[]] }
  | { kind: 'dome'; center: V2; radius: number; rotation: number; mirror?: boolean }
  | { kind: 'ring'; center: V2; inner: number; outer: number; start: number; arc: number };

/** Catmull-Rom curve through points, by chord length (t in 0..1). */
function curveAt(pts: V2[], t: number, lens: number[]): V2 {
  if (pts.length === 2) return [pts[0][0] + (pts[1][0] - pts[0][0]) * t, pts[0][1] + (pts[1][1] - pts[0][1]) * t];
  const total = lens[lens.length - 1];
  const s = Math.min(Math.max(t, 0), 1) * total;
  let k = 0;
  while (k < lens.length - 2 && lens[k + 1] < s) k++;
  const seg = lens[k + 1] - lens[k] || 1, u = (s - lens[k]) / seg;
  const p0 = pts[Math.max(0, k - 1)], p1 = pts[k], p2 = pts[k + 1], p3 = pts[Math.min(pts.length - 1, k + 2)];
  const f = (a: number, b: number, c: number, d: number) => 0.5 * (2 * b + (-a + c) * u + (2 * a - 5 * b + 4 * c - d) * u * u + (-a + 3 * b - 3 * c + d) * u * u * u);
  return [f(p0[0], p1[0], p2[0], p3[0]), f(p0[1], p1[1], p2[1], p3[1])];
}

function lengths(pts: V2[]): number[] {
  const l = [0];
  for (let i = 1; i < pts.length; i++) l.push(l[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  return l;
}

/** Camera position → content position (u, v), and back, for an outline area. */
export class OutlineArea {
  private H: Mat3;
  private Hi: Mat3;
  private n = 48;
  /** Patch points in rectified space, (n+1)², and a bucket grid of its triangles. */
  private pts: Float64Array;
  private buckets = new Map<number, number[]>();
  private bmin: V2 = [0, 0];
  private bsize = 1;
  private edgeTris: number[] = [];
  private edges: { pts: V2[]; lens: number[] }[];

  constructor(readonly area: Extract<ContentArea, { kind: 'outline' }>) {
    const [tl, tr, br, bl] = area.corners;
    this.H = squareToQuad([tl, tr, br, bl]);
    this.Hi = invert3(this.H);
    // Edges in rectified space (flat screens: straight unit-square sides).
    const rect = (p: V2): V2 => applyH(this.Hi, p[0], p[1]) as V2;
    const mk = (a: V2, mid: V2[], b: V2) => { const pts = [a, ...mid, b].map(rect); return { pts, lens: lengths(pts) }; };
    const [top, right, bottom, left] = area.edges;
    this.edges = [mk(tl, top, tr), mk(tr, right, br), mk(bl, bottom, br), mk(tl, left, bl)];
    const n = this.n;
    this.pts = new Float64Array((n + 1) * (n + 1) * 2);
    for (let j = 0; j <= n; j++)
      for (let i = 0; i <= n; i++) {
        const [x, y] = this.patch(i / n, j / n);
        this.pts[(j * (n + 1) + i) * 2] = x;
        this.pts[(j * (n + 1) + i) * 2 + 1] = y;
      }
    // Buckets of triangles over the rectified patch's bounding box.
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let k = 0; k < this.pts.length; k += 2) {
      x0 = Math.min(x0, this.pts[k]); x1 = Math.max(x1, this.pts[k]);
      y0 = Math.min(y0, this.pts[k + 1]); y1 = Math.max(y1, this.pts[k + 1]);
    }
    this.bmin = [x0, y0];
    this.bsize = Math.max(x1 - x0, y1 - y0) / 64 || 1;
    for (let t = 0; t < n * n * 2; t++) {
      const [a, b, c] = this.tri(t);
      const xs = [a, b, c].map((v) => this.pts[v * 2]), ys = [a, b, c].map((v) => this.pts[v * 2 + 1]);
      const bi0 = Math.floor((Math.min(...xs) - x0) / this.bsize), bi1 = Math.floor((Math.max(...xs) - x0) / this.bsize);
      const bj0 = Math.floor((Math.min(...ys) - y0) / this.bsize), bj1 = Math.floor((Math.max(...ys) - y0) / this.bsize);
      for (let bj = bj0; bj <= bj1; bj++)
        for (let bi = bi0; bi <= bi1; bi++) {
          const key = bj * 4096 + bi;
          let l = this.buckets.get(key);
          if (!l) this.buckets.set(key, (l = []));
          l.push(t);
        }
      const cell = t >> 1, ci = cell % n, cj = Math.floor(cell / n);
      if (ci === 0 || cj === 0 || ci === n - 1 || cj === n - 1) this.edgeTris.push(t);
    }
  }

  /** Coons patch in rectified space. */
  private patch(u: number, v: number): V2 {
    const [top, right, bottom, left] = this.edges;
    const T = curveAt(top.pts, u, top.lens), B = curveAt(bottom.pts, u, bottom.lens);
    const L = curveAt(left.pts, v, left.lens), R = curveAt(right.pts, v, right.lens);
    const c00 = top.pts[0], c10 = top.pts[top.pts.length - 1], c01 = bottom.pts[0], c11 = bottom.pts[bottom.pts.length - 1];
    const f = (k: 0 | 1) => (1 - v) * T[k] + v * B[k] + (1 - u) * L[k] + u * R[k] - ((1 - u) * (1 - v) * c00[k] + u * (1 - v) * c10[k] + (1 - u) * v * c01[k] + u * v * c11[k]);
    return [f(0), f(1)];
  }

  /** Content (u, v) → camera position. */
  toCamera(u: number, v: number): V2 {
    const [x, y] = this.patch(u, v);
    return applyH(this.H, x, y) as V2;
  }

  private tri(t: number): [number, number, number] {
    const n = this.n, cell = t >> 1, i = cell % n, j = Math.floor(cell / n);
    const a = j * (n + 1) + i, b = a + 1, c = a + n + 1, d = c + 1;
    return t & 1 ? [b, d, c] : [a, b, c];
  }

  private uvOf(v: number): V2 {
    const n = this.n;
    return [(v % (n + 1)) / n, Math.floor(v / (n + 1)) / n];
  }

  /** Barycentric (l1, l2, l3) of p in triangle t. */
  private bary(t: number, x: number, y: number): [number, number, number] {
    const [a, b, c] = this.tri(t), P = this.pts;
    const ax = P[a * 2], ay = P[a * 2 + 1], bx = P[b * 2], by = P[b * 2 + 1], cx = P[c * 2], cy = P[c * 2 + 1];
    const d = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
    const l1 = ((by - cy) * (x - cx) + (cx - bx) * (y - cy)) / d;
    const l2 = ((cy - ay) * (x - cx) + (ax - cx) * (y - cy)) / d;
    return [l1, l2, 1 - l1 - l2];
  }

  private interp(t: number, l: [number, number, number]): V2 {
    const [a, b, c] = this.tri(t).map((v) => this.uvOf(v));
    return [a[0] * l[0] + b[0] * l[1] + c[0] * l[2], a[1] * l[0] + b[1] * l[1] + c[1] * l[2]];
  }

  /** Camera position → content (u, v); outside the area the nearest edge triangle extends it. */
  toContent(cx: number, cy: number): V2 {
    const [x, y] = applyH(this.Hi, cx, cy);
    const key = Math.floor((y - this.bmin[1]) / this.bsize) * 4096 + Math.floor((x - this.bmin[0]) / this.bsize);
    for (const t of this.buckets.get(key) ?? []) {
      const l = this.bary(t, x, y);
      if (l[0] >= -1e-9 && l[1] >= -1e-9 && l[2] >= -1e-9) return this.interp(t, l);
    }
    let best = -1, bd = Infinity;
    for (const t of this.edgeTris) {
      const [a, b, c] = this.tri(t), P = this.pts;
      const mx = (P[a * 2] + P[b * 2] + P[c * 2]) / 3, my = (P[a * 2 + 1] + P[b * 2 + 1] + P[c * 2 + 1]) / 3;
      const dd = (mx - x) ** 2 + (my - y) ** 2;
      if (dd < bd) { bd = dd; best = t; }
    }
    return this.interp(best, this.bary(best, x, y));
  }
}

/** A content area that turns camera positions into content positions. */
export function areaMapper(area: ContentArea): (cx: number, cy: number) => V2 {
  if (area.kind === 'outline') {
    const o = new OutlineArea(area);
    return (x, y) => o.toContent(x, y);
  }
  if (area.kind === 'dome') {
    const r = (area.rotation * Math.PI) / 180, cos = Math.cos(r), sin = Math.sin(r);
    return (x, y) => {
      let dx = (x - area.center[0]) / area.radius, dy = (y - area.center[1]) / area.radius;
      if (area.mirror) dx = -dx;
      return [0.5 + 0.5 * (dx * cos + dy * sin), 0.5 + 0.5 * (-dx * sin + dy * cos)];
    };
  }
  return (x, y) => {
    const dx = x - area.center[0], dy = y - area.center[1];
    let a = (Math.atan2(dy, dx) * 180) / Math.PI - area.start;
    a = ((a % 360) + 360) % 360;
    if (area.arc < 360 && a > area.arc + (360 - area.arc) / 2) a -= 360; // left of the start: negative
    return [a / area.arc, (Math.hypot(dx, dy) - area.inner) / (area.outer - area.inner)];
  };
}

/** True when the content wraps around (a full ring): u is continuous across 1 → 0. */
export function areaWraps(area: ContentArea): boolean {
  return area.kind === 'ring' && area.arc >= 359.5;
}

/** A first content outline: the corners of everything the projectors light, in the camera picture. */
export function fitOutline(nodes: Float32Array[], inset = 0): Extract<ContentArea, { kind: 'outline' }> {
  const best: [V2, number][] = [[[0, 0], Infinity], [[0, 0], Infinity], [[0, 0], Infinity], [[0, 0], Infinity]];
  // Corner = extreme point along the diagonals (−x−y, +x−y, +x+y, −x+y).
  const dirs: V2[] = [[1, 1], [-1, 1], [-1, -1], [1, -1]];
  for (const xy of nodes)
    for (let k = 0; k < xy.length; k += 2) {
      const x = xy[k], y = xy[k + 1];
      if (x !== x) continue;
      dirs.forEach((d, c) => {
        const s = d[0] * x + d[1] * y;
        if (s < best[c][1]) best[c] = [[x, y], s];
      });
    }
  const corners = best.map((b) => b[0]) as [V2, V2, V2, V2];
  if (inset) {
    const cx = corners.reduce((s, p) => s + p[0], 0) / 4, cy = corners.reduce((s, p) => s + p[1], 0) / 4;
    corners.forEach((p, i) => (corners[i] = [p[0] + (cx - p[0]) * inset, p[1] + (cy - p[1]) * inset]));
  }
  return { kind: 'outline', corners, edges: [[], [], [], []] };
}

// ---------------------------------------------------------------- content positions of nodes

/** Content (u, v) of every node (NaN where unseen). Wrapping content keeps u continuous per projector. */
export function contentOfNodes(cam: Float32Array, area: ContentArea, map = areaMapper(area)): Float32Array {
  const uv = new Float32Array(cam.length).fill(NaN);
  for (let k = 0; k < cam.length; k += 2) {
    if (cam[k] !== cam[k]) continue;
    const [u, v] = map(cam[k], cam[k + 1]);
    uv[k] = u;
    uv[k + 1] = v;
  }
  if (areaWraps(area)) unwrapU(uv);
  return uv;
}

/** Shifts u by whole turns so one projector's positions lie close to their circular mean. */
function unwrapU(uv: Float32Array) {
  let sx = 0, sy = 0;
  for (let k = 0; k < uv.length; k += 2) if (uv[k] === uv[k]) { sx += Math.cos(uv[k] * 2 * Math.PI); sy += Math.sin(uv[k] * 2 * Math.PI); }
  const mean = Math.atan2(sy, sx) / (2 * Math.PI);
  for (let k = 0; k < uv.length; k += 2) if (uv[k] === uv[k]) uv[k] = mean + ((((uv[k] - mean) % 1) + 1.5) % 1) - 0.5;
}

// ---------------------------------------------------------------- blending in content space

export interface ProjectorMap { id: string; group: string; grid: Grid; uv: Float32Array }
export interface BlendResult { alpha: Float32Array; deficit: Float32Array }

class Raster {
  data: Float32Array;
  constructor(readonly w: number, readonly h: number) { this.data = new Float32Array(w * h); }
  /** Bilinear sample at content (u, v); wrapping in u when asked. */
  at(u: number, v: number, wrap: boolean): number {
    let x = u * this.w - 0.5;
    const y = Math.min(Math.max(v * this.h - 0.5, 0), this.h - 1.001);
    if (wrap) x = ((x % this.w) + this.w) % this.w;
    else x = Math.min(Math.max(x, 0), this.w - 1.001);
    const i = Math.floor(x), j = Math.floor(y), ax = x - i, ay = y - j, i1 = wrap ? (i + 1) % this.w : i + 1;
    const d = this.data, r = j * this.w;
    return d[r + i] * (1 - ax) * (1 - ay) + d[r + i1] * ax * (1 - ay) + d[r + this.w + i] * (1 - ax) * ay + d[r + this.w + i1] * ax * ay;
  }
}

/** Marks the content pixels a projector covers (cells whose four nodes were seen). */
function coverageMask(m: ProjectorMap, W: number, H: number, wrap: boolean): Uint8Array {
  const mask = new Uint8Array(W * H);
  const { cols, rows } = m.grid, uv = m.uv;
  const tri = (a: number, b: number, c: number, shift: number) => {
    const ax = (uv[a] + shift) * W, ay = uv[a + 1] * H, bx = (uv[b] + shift) * W, by = uv[b + 1] * H, cx = (uv[c] + shift) * W, cy = uv[c + 1] * H;
    const x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx))), x1 = Math.min(W - 1, Math.ceil(Math.max(ax, bx, cx)));
    const y0 = Math.max(0, Math.floor(Math.min(ay, by, cy))), y1 = Math.min(H - 1, Math.ceil(Math.max(ay, by, cy)));
    const d = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
    if (Math.abs(d) < 1e-9) return;
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++) {
        const px = x + 0.5, py = y + 0.5;
        const l1 = ((by - cy) * (px - cx) + (cx - bx) * (py - cy)) / d, l2 = ((cy - ay) * (px - cx) + (ax - cx) * (py - cy)) / d;
        if (l1 >= 0 && l2 >= 0 && l1 + l2 <= 1) mask[y * W + x] = 1;
      }
  };
  for (let j = 0; j < rows - 1; j++)
    for (let i = 0; i < cols - 1; i++) {
      const a = (j * cols + i) * 2, b = a + 2, c = a + cols * 2, d = c + 2;
      if (uv[a] !== uv[a] || uv[b] !== uv[b] || uv[c] !== uv[c] || uv[d] !== uv[d]) continue;
      const us = [uv[a], uv[b], uv[c], uv[d]];
      if (Math.max(...us) - Math.min(...us) > 0.5) continue;
      const shifts = wrap ? [0, -1, 1] : [0];
      for (const s of shifts) {
        tri(a, b, c, s);
        tri(b, d, c, s);
      }
    }
  return mask;
}

/**
 * Distance (pixels) from each pixel a projector covers to the nearest pixel that only other
 * projectors cover: its edges facing other projectors. Edges facing nothing (content no projector
 * reaches) do not count, so they do not dim the overlaps.
 */
function insideDistance(mask: Uint8Array, count: Float32Array, W: number, H: number, wrap: boolean): Float32Array {
  // Chamfer 3-4 distance, two passes; wrapping content is done on three copies side by side.
  const copies = wrap ? 3 : 1, w = W * copies;
  const d = new Float32Array(w * H);
  const BIG = 1e9;
  for (let y = 0; y < H; y++)
    for (let x = 0; x < w; x++) {
      const k = y * W + (x % W);
      d[y * w + x] = mask[k] || count[k] - mask[k] <= 0 ? BIG : 0;
    }
  const at = (x: number, y: number) => (x < 0 || y < 0 || x >= w || y >= H ? BIG : d[y * w + x]);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < w; x++) {
      const k = y * w + x;
      if (!d[k]) continue;
      d[k] = Math.min(d[k], at(x - 1, y) + 3, at(x, y - 1) + 3, at(x - 1, y - 1) + 4, at(x + 1, y - 1) + 4);
    }
  for (let y = H - 1; y >= 0; y--)
    for (let x = w - 1; x >= 0; x--) {
      const k = y * w + x;
      if (!d[k]) continue;
      d[k] = Math.min(d[k], at(x + 1, y) + 3, at(x, y + 1) + 3, at(x + 1, y + 1) + 4, at(x - 1, y + 1) + 4);
    }
  const out = new Float32Array(W * H);
  const off = wrap ? W : 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) out[y * W + x] = d[y * w + x + off] / 3;
  return out;
}

/**
 * Blend weights of every node: each projector's light fades towards its own edge where others
 * light the same content (weight = distanceᶜᵘʳᵛᵉ, normalised over the projectors there), plus the
 * shortfall of overlapping projectors for black-level lift.
 */
export function blendMaps(maps: ProjectorMap[], o: { aspect: number; wrap: boolean; curve: number }): Map<string, BlendResult> {
  const W = Math.max(64, Math.min(2048, Math.round(Math.sqrt(300000 * o.aspect))));
  const H = Math.max(32, Math.min(2048, Math.round(W / o.aspect)));
  const dist = new Map<string, Raster>();
  const count = new Raster(W, H);
  const masks = new Map<string, Uint8Array>();
  for (const m of maps) {
    const mask = coverageMask(m, W, H, o.wrap);
    masks.set(m.id, mask);
    for (let k = 0; k < mask.length; k++) count.data[k] += mask[k];
  }
  for (const m of maps) {
    // Overlaps count only within the projector's blend group.
    const group = new Float32Array(W * H);
    for (const x of maps) if (x.group === m.group) { const mk = masks.get(x.id)!; for (let k = 0; k < mk.length; k++) group[k] += mk[k]; }
    const r = new Raster(W, H);
    r.data = insideDistance(masks.get(m.id)!, group, W, H, o.wrap);
    // Covered pixels (in the projector's own coverage) far from any other projector: large weight.
    const own = masks.get(m.id)!;
    for (let k = 0; k < r.data.length; k++) r.data[k] = own[k] ? Math.min(r.data[k], 1e6) : 0;
    dist.set(m.id, r);
  }
  // Smoothed count of overlapping projectors for black-level lift.
  const blurred = boxBlur(count, Math.max(2, Math.round(W / 150)), o.wrap);
  let maxCount = 1;
  for (let k = 0; k < count.data.length; k++) maxCount = Math.max(maxCount, count.data[k]);
  const out = new Map<string, BlendResult>();
  for (const m of maps) {
    const N = m.grid.cols * m.grid.rows;
    const alpha = new Float32Array(N), deficit = new Float32Array(N);
    const own = dist.get(m.id)!;
    const others = maps.filter((x) => x.id !== m.id && x.group === m.group).map((x) => dist.get(x.id)!);
    for (let n = 0; n < N; n++) {
      const u = m.uv[n * 2], v = m.uv[n * 2 + 1];
      if (u !== u) continue;
      const wo = Math.pow(own.at(u, v, o.wrap), o.curve);
      let sum = wo, rest = 0;
      for (const r of others) {
        const w = Math.pow(r.at(u, v, o.wrap), o.curve);
        sum += w;
        rest += w;
      }
      alpha[n] = rest <= 1e-9 ? 1 : sum > 0 ? wo / sum : 0;
      deficit[n] = Math.max(0, maxCount - blurred.at(u, v, o.wrap));
    }
    out.set(m.id, { alpha, deficit });
  }
  return out;
}

function boxBlur(r: Raster, rad: number, wrap: boolean): Raster {
  const { w, h } = r, tmp = new Float32Array(w * h), out = new Raster(w, h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let s = 0, n = 0;
      for (let dx = -rad; dx <= rad; dx++) {
        let xx = x + dx;
        if (wrap) xx = (xx + w) % w;
        else if (xx < 0 || xx >= w) continue;
        s += r.data[y * w + xx];
        n++;
      }
      tmp[y * w + x] = s / n;
    }
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let s = 0, n = 0;
      for (let dy = -rad; dy <= rad; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        s += tmp[yy * w + x];
        n++;
      }
      out.data[y * w + x] = s / n;
    }
  return out;
}

// ---------------------------------------------------------------- brightness and colour

/**
 * Brightness gain per node from what the camera saw of each projector's white: `even` (0..1)
 * flattens hot spots inside each projector; `match` brings all projectors to the dimmest one.
 */
export function brightnessGains(maps: ProjectorMap[], light: Map<string, Float32Array>, o: { even: number; match: boolean }): Map<string, Float32Array> {
  const pct = (a: number[], q: number) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(q * s.length))] : 1; };
  const out = new Map<string, Float32Array>();
  const level = new Map<string, number>();
  for (const m of maps) {
    const L = light.get(m.id), N = m.grid.cols * m.grid.rows, g = new Float32Array(N).fill(1);
    if (L) {
      const seen: number[] = [];
      for (let n = 0; n < N; n++) if (m.uv[n * 2] === m.uv[n * 2] && L[n] > 0) seen.push(L[n]);
      const ref = pct(seen, 0.1);
      for (let n = 0; n < N; n++) if (L[n] > 0) g[n] = Math.min(1, Math.max(0.25, Math.pow(ref / L[n], o.even)));
      const after: number[] = [];
      for (let n = 0; n < N; n++) if (m.uv[n * 2] === m.uv[n * 2] && L[n] > 0) after.push(L[n] * g[n]);
      level.set(m.id, pct(after, 0.5));
    }
    out.set(m.id, g);
  }
  if (o.match && level.size > 1) {
    const target = Math.min(...level.values());
    for (const [id, l] of level) {
      const k = Math.min(1, target / l), g = out.get(id)!;
      for (let n = 0; n < g.length; n++) g[n] *= k;
    }
  }
  return out;
}

/** Per-projector colour gains that match every projector's red, green and blue to the weakest. */
export function colourGains(rgb: Map<string, [number, number, number]>): Map<string, [number, number, number]> {
  const out = new Map<string, [number, number, number]>();
  if (rgb.size < 2) {
    for (const id of rgb.keys()) out.set(id, [1, 1, 1]);
    return out;
  }
  const min = [0, 1, 2].map((c) => Math.min(...[...rgb.values()].map((v) => v[c])));
  for (const [id, v] of rgb) {
    const g = v.map((x, c) => (x > 0 ? min[c] / x : 1));
    const top = Math.max(...g);
    out.set(id, g.map((x) => Math.round((x / top) * 1000) / 1000) as [number, number, number]);
  }
  return out;
}

// ---------------------------------------------------------------- the map an output plays

/** What a calibrated output draws: each node's raster position (implied), content position and weights. */
export interface OutputMap {
  cols: number;
  rows: number;
  res: V2;
  uv: Float32Array;
  /** Per node: blend weight (light, before gamma), black-level shortfall (overlaps), brightness gain, seen (0/1). */
  w: Float32Array;
  wrap: boolean;
}

/** Builds an output's map: unseen nodes get content positions extended from their neighbours (weight 0). */
export function outputMap(m: ProjectorMap, b: BlendResult | undefined, gain: Float32Array | undefined, wrap: boolean): OutputMap {
  const { cols, rows } = m.grid, N = cols * rows;
  const uv = Float32Array.from(m.uv), w = new Float32Array(N * 4);
  for (let n = 0; n < N; n++) {
    const seen = uv[n * 2] === uv[n * 2];
    w[n * 4] = seen ? (b?.alpha[n] ?? 1) : 0;
    w[n * 4 + 1] = seen ? (b?.deficit[n] ?? 0) : 0;
    w[n * 4 + 2] = seen ? (gain?.[n] ?? 1) : 1;
    w[n * 4 + 3] = seen ? 1 : 0;
  }
  extendUnseen(uv, cols, rows);
  return { cols, rows, res: m.grid.res, uv, w, wrap };
}

/** Gives unseen nodes positions continued from seen neighbours, so every triangle is drawable. */
function extendUnseen(uv: Float32Array, cols: number, rows: number) {
  const N = cols * rows;
  const ok = (i: number, j: number) => i >= 0 && j >= 0 && i < cols && j < rows && uv[(j * cols + i) * 2] === uv[(j * cols + i) * 2];
  let missing = 0;
  for (let n = 0; n < N; n++) if (uv[n * 2] !== uv[n * 2]) missing++;
  if (missing === N) {
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) { uv[(j * cols + i) * 2] = i / (cols - 1); uv[(j * cols + i) * 2 + 1] = j / (rows - 1); }
    return;
  }
  while (missing > 0) {
    const set: [number, number, number][] = [];
    for (let j = 0; j < rows; j++)
      for (let i = 0; i < cols; i++) {
        if (ok(i, j)) continue;
        let sx = 0, sy = 0, n = 0;
        for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          if (!ok(i + di, j + dj)) continue;
          const a = ((j + dj) * cols + i + di) * 2;
          // Linear continuation from two seen nodes in a row, else a copy of the one.
          if (ok(i + 2 * di, j + 2 * dj)) {
            const b = ((j + 2 * dj) * cols + i + 2 * di) * 2;
            sx += 2 * uv[a] - uv[b];
            sy += 2 * uv[a + 1] - uv[b + 1];
          } else {
            sx += uv[a];
            sy += uv[a + 1];
          }
          n++;
        }
        if (n) set.push([(j * cols + i) * 2, sx / n, sy / n]);
      }
    if (!set.length) break;
    for (const [k, x, y] of set) { uv[k] = x; uv[k + 1] = y; }
    missing -= set.length;
  }
}

const b64 = (bytes: Uint8Array) => {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** JSON form kept on the computer (site calibration). */
export function packMap(m: OutputMap): Record<string, unknown> {
  return { v: 1, cols: m.cols, rows: m.rows, res: m.res, wrap: m.wrap, uv: b64(new Uint8Array(m.uv.buffer.slice(0))), w: b64(new Uint8Array(m.w.buffer.slice(0))) };
}

export function unpackMap(j: any): OutputMap | null {
  if (!j || j.v !== 1 || !j.uv) return null;
  const uv = new Float32Array(unb64(j.uv).buffer), w = new Float32Array(unb64(j.w).buffer);
  if (uv.length !== j.cols * j.rows * 2 || w.length !== j.cols * j.rows * 4) return null;
  return { cols: j.cols, rows: j.rows, res: j.res, uv, w, wrap: !!j.wrap };
}

export const packFloats = (a: Float32Array) => b64(new Uint8Array(a.buffer.slice(a.byteOffset, a.byteOffset + a.byteLength)));
export const unpackFloats = (s: string) => new Float32Array(unb64(s).buffer);

// ---------------------------------------------------------------- simulated rig

/** A simulated projector: raster → camera through a homography, then a curved screen's sag. */
export interface SimProjector { id: string; res: V2; H: Mat3; brightness?: number; tint?: [number, number, number] }

/** Another camera's view of the simulated screen: the reference picture → this camera's picture
 * (a homography, then barrel or pincushion distortion `k1` around the picture's centre). */
export interface SimView { H: Mat3; k1: number; w: number; h: number }

/**
 * A camera looking at simulated projectors on a screen that sags like a curved wall
 * (y' = y + sag · ((x − cx)/w)² · h), seen from the reference position or through a view.
 * Deterministic noise and ambient light. Projectors and the camera can be moved (checks).
 */
export class SimCamera {
  readonly w: number;
  readonly h: number;
  private Hi: Mat3[];
  private vi: Mat3 | null;
  private seed = 1;
  /** Projector movements on the screen (reference picture pixels). */
  drift = new Map<string, V2>();
  /** The camera's own movement: its picture shifts by this many pixels. */
  shift: V2 = [0, 0];
  /** Objects standing in front of the screen (outlines in the reference picture): they reflect all
   * the light, the wall `wall` of it. Null: a plain white screen. */
  objects: { outlines: V2[][]; wall: number } | null = null;
  private reflect: { of: unknown; map: Float32Array } | null = null;
  constructor(readonly baseW: number, readonly baseH: number, readonly projectors: SimProjector[], readonly o = { sag: 0.06, ambient: 6, noise: 2, gain: 210 }, readonly view: SimView | null = null) {
    this.w = view?.w ?? baseW;
    this.h = view?.h ?? baseH;
    this.Hi = projectors.map((p) => invert3(p.H));
    this.vi = view ? invert3(view.H) : null;
  }

  private lens(x: number, y: number, inverse: boolean): V2 {
    const v = this.view!, cx = v.w / 2, cy = v.h / 2, f = Math.max(v.w, v.h);
    const ex = (x - cx) / f, ey = (y - cy) / f;
    if (!inverse) { const s = 1 + v.k1 * (ex * ex + ey * ey); return [cx + ex * s * f, cy + ey * s * f]; }
    let dx = ex, dy = ey;
    for (let i = 0; i < 8; i++) { const s = 1 + v.k1 * (dx * dx + dy * dy); dx = ex / s; dy = ey / s; }
    return [cx + dx * f, cy + dy * f];
  }

  /** Reference picture → this camera's picture, and back. */
  toPicture(bx: number, by: number): V2 {
    let p: V2 = [bx, by];
    if (this.view) p = this.lens(...applyH(this.view.H, bx, by), false);
    return [p[0] + this.shift[0], p[1] + this.shift[1]];
  }

  fromPicture(x: number, y: number): V2 {
    let p: V2 = [x - this.shift[0], y - this.shift[1]];
    if (this.view) p = applyH(this.vi!, ...this.lens(p[0], p[1], true));
    return p;
  }

  private sag(bx: number) {
    const t = (bx - this.baseW / 2) / this.baseW;
    return this.o.sag * t * t * this.baseH;
  }

  toCamera(p: SimProjector, x: number, y: number): V2 {
    const [cx, cy] = applyH(p.H, x, y);
    const d = this.drift.get(p.id) ?? [0, 0];
    const bx = cx + d[0];
    return this.toPicture(bx, cy + d[1] + this.sag(bx));
  }

  private fromBase(k: number, bx: number, by: number): V2 | null {
    const p = this.projectors[k], d = this.drift.get(p.id) ?? [0, 0];
    const [x, y] = applyH(this.Hi[k], bx - d[0], by - this.sag(bx) - d[1]);
    return x >= 0 && y >= 0 && x < p.res[0] && y < p.res[1] ? [x, y] : null;
  }

  fromCamera(k: number, cx: number, cy: number): V2 | null {
    return this.fromBase(k, ...this.fromPicture(cx, cy));
  }

  private rand() {
    this.seed = (this.seed * 1103515245 + 12345) & 0x7fffffff;
    return this.seed / 0x7fffffff;
  }

  /** How much of the light comes back, per pixel of the reference picture. */
  private reflectance(): Float32Array | null {
    const o = this.objects;
    if (!o) return null;
    if (this.reflect?.of === o) return this.reflect.map;
    const map = new Float32Array(this.baseW * this.baseH).fill(o.wall);
    for (const p of o.outlines) {
      const xs = p.map((q) => q[0]), ys = p.map((q) => q[1]);
      for (let y = Math.max(0, Math.floor(Math.min(...ys))); y < Math.min(this.baseH, Math.max(...ys)); y++)
        for (let x = Math.max(0, Math.floor(Math.min(...xs))); x < Math.min(this.baseW, Math.max(...xs)); x++) {
          let c = false;
          for (let i = 0, j = p.length - 1; i < p.length; j = i++)
            if (p[i][1] > y + 0.5 !== p[j][1] > y + 0.5 && x + 0.5 < ((p[j][0] - p[i][0]) * (y + 0.5 - p[i][1])) / (p[j][1] - p[i][1]) + p[i][0]) c = !c;
          if (c) map[y * this.baseW + x] = 1;
        }
    }
    this.reflect = { of: o, map };
    return map;
  }

  /** RGBA picture while `shows` maps projector ids to what they show (others black). */
  frame(shows: Map<string, SlPattern>): Uint8ClampedArray<ArrayBuffer> {
    const out = new Uint8ClampedArray(this.w * this.h * 4);
    const lit = this.projectors.map((p, k) => ({ p, k, s: shows.get(p.id) })).filter((x) => x.s && x.s.kind !== 'black');
    const refl = this.reflectance();
    for (let y = 0; y < this.h; y++)
      for (let x = 0; x < this.w; x++) {
        let r = this.o.ambient, g = this.o.ambient, b = this.o.ambient;
        if (lit.length) {
          const [bx, by] = this.fromPicture(x + 0.5, y + 0.5);
          const back = refl ? refl[Math.min(this.baseH - 1, Math.max(0, Math.floor(by))) * this.baseW + Math.min(this.baseW - 1, Math.max(0, Math.floor(bx)))] : 1;
          for (const { p, k, s } of lit) {
            const q = this.fromBase(k, bx, by);
            if (!q) continue;
            const tint = p.tint ?? [1, 1, 1], br = (p.brightness ?? 1) * this.o.gain * back;
            if (s!.kind === 'color') {
              r += s!.color![0] * tint[0] * br; g += s!.color![1] * tint[1] * br; b += s!.color![2] * tint[2] * br;
            } else {
              const v = patternValue(s!, Math.floor(q[0]), Math.floor(q[1])) * br;
              r += v * tint[0]; g += v * tint[1]; b += v * tint[2];
            }
          }
        }
        const n = (this.rand() - 0.5) * 2 * this.o.noise, k = (y * this.w + x) * 4;
        out[k] = r + n; out[k + 1] = g + n; out[k + 2] = b + n; out[k + 3] = 255;
      }
    return out;
  }
}

/** Views for a simulated second and third camera: each sees about two thirds of the reference picture. */
export function simView(kind: 'left' | 'right', w: number, h: number): SimView {
  const pic: [V2, V2, V2, V2] = [[0, 0], [w, 0], [w, h], [0, h]];
  const base: [V2, V2, V2, V2] = kind === 'left'
    ? [[0, 0.05 * h], [0.62 * w, 0.08 * h], [0.64 * w, 0.88 * h], [0.02 * w, 0.9 * h]]
    : [[0.36 * w, 0.07 * h], [w, 0.04 * h], [0.98 * w, 0.9 * h], [0.38 * w, 0.88 * h]];
  return { H: mulH(squareToQuad(pic), invert3(squareToQuad(base))), k1: kind === 'left' ? 0.05 : -0.08, w, h };
}

/** A ready-made simulated rig: `n` projectors side by side with overlaps, seen at a slight angle. */
export function simRig(n: number, res: V2, camW = 960, camH = 540): SimCamera {
  return simRigFor(Array.from({ length: n }, (_, i) => ({ id: `sim${i + 1}`, res })), camW, camH);
}

/** The simulated rig for these outputs (ids and raster sizes), side by side; `view` = a camera that sees part of it. */
export function simRigFor(list: { id: string; res: V2 }[], camW = 960, camH = 540, view: 'left' | 'right' | null = null): SimCamera {
  const projectors: SimProjector[] = [];
  const n = Math.max(1, list.length);
  const span = camW * 0.84, top = camH * 0.16, height = camH * 0.6, overlap = n > 1 ? 0.18 : 0;
  const each = span / (n - (n - 1) * overlap);
  for (let i = 0; i < list.length; i++) {
    const { id, res } = list[i];
    const x0 = camW * 0.08 + i * each * (1 - overlap), x1 = x0 + each;
    const k = 0.04 * (i - (n - 1) / 2);
    const quad: [V2, V2, V2, V2] = [[x0, top + camH * k], [x1, top - camH * k * 0.5], [x1 + 6, top + height + camH * k * 0.3], [x0 - 4, top + height - camH * k * 0.2]];
    const H = mulH(squareToQuad(quad), [1 / res[0], 0, 0, 0, 1 / res[1], 0, 0, 0, 1]);
    projectors.push({ id, res, H, brightness: 1 - 0.08 * i, tint: i % 2 ? [1, 0.94, 1.05] : [1, 1, 1] });
  }
  return new SimCamera(camW, camH, projectors, undefined, view ? simView(view, camW, camH) : null);
}

function mulH(a: Mat3, b: Mat3): Mat3 {
  const o = new Array(9).fill(0) as Mat3;
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) o[i * 3 + j] += a[i * 3 + k] * b[k * 3 + j];
  return o;
}

// ---------------------------------------------------------------- 3D objects: projector pose from picked points

export type V3 = [number, number, number];

/** Eigenvector of the smallest eigenvalue of a symmetric matrix (Jacobi rotations). */
function smallestEigenvector(A: number[][]): number[] {
  const n = A.length, a = A.map((r) => r.slice()), v: number[][] = A.map((_, i) => A.map((__, j) => (i === j ? 1 : 0)));
  for (let sweep = 0; sweep < 80; sweep++) {
    let off = 0;
    for (let p = 0; p < n; p++) for (let q = p + 1; q < n; q++) off += a[p][q] * a[p][q];
    if (off < 1e-24) break;
    for (let p = 0; p < n; p++)
      for (let q = p + 1; q < n; q++) {
        if (Math.abs(a[p][q]) < 1e-300) continue;
        const theta = (a[q][q] - a[p][p]) / (2 * a[p][q]);
        const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
        const c = 1 / Math.sqrt(t * t + 1), s = t * c;
        for (let k = 0; k < n; k++) { const x = a[k][p], y = a[k][q]; a[k][p] = c * x - s * y; a[k][q] = s * x + c * y; }
        for (let k = 0; k < n; k++) { const x = a[p][k], y = a[q][k]; a[p][k] = c * x - s * y; a[q][k] = s * x + c * y; }
        for (let k = 0; k < n; k++) { const x = v[k][p], y = v[k][q]; v[k][p] = c * x - s * y; v[k][q] = s * x + c * y; }
      }
  }
  let best = 0;
  for (let i = 1; i < n; i++) if (a[i][i] < a[best][best]) best = i;
  return v.map((r) => r[best]);
}

const dot3 = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm3 = (a: number[]) => Math.hypot(a[0], a[1], a[2]);

export interface PoseResult {
  /** In this app's projector terms (throw = distance ÷ image width; shift as a fraction of the image). */
  projector: { position: V3; target: V3; up: V3; throw: number; shift: V2 };
  /** Root-mean-square distance (projector pixels) between picked and re-projected points. */
  rms: number;
}

/**
 * Where a projector is and how it points, from at least six spots picked on a 3D model and where
 * the same spots are on the projector's picture (direct linear transform, then K[R|t]).
 */
export function solvePose(pairs: { world: V3; px: V2 }[], res: V2): PoseResult | null {
  if (pairs.length < 6) return null;
  // Hartley normalisation of both point sets.
  const n = pairs.length;
  const m2 = [0, 1].map((k) => pairs.reduce((s, p) => s + p.px[k], 0) / n);
  const m3 = [0, 1, 2].map((k) => pairs.reduce((s, p) => s + p.world[k], 0) / n);
  const s2 = Math.SQRT2 / (pairs.reduce((s, p) => s + Math.hypot(p.px[0] - m2[0], p.px[1] - m2[1]), 0) / n || 1);
  const s3 = Math.sqrt(3) / (pairs.reduce((s, p) => s + Math.hypot(p.world[0] - m3[0], p.world[1] - m3[1], p.world[2] - m3[2]), 0) / n || 1);
  const ata = Array.from({ length: 12 }, () => new Array(12).fill(0));
  for (const p of pairs) {
    const X = p.world.map((x, k) => (x - m3[k]) * s3), u = (p.px[0] - m2[0]) * s2, v = (p.px[1] - m2[1]) * s2;
    const r1 = [X[0], X[1], X[2], 1, 0, 0, 0, 0, -u * X[0], -u * X[1], -u * X[2], -u];
    const r2 = [0, 0, 0, 0, X[0], X[1], X[2], 1, -v * X[0], -v * X[1], -v * X[2], -v];
    for (const r of [r1, r2]) for (let i = 0; i < 12; i++) for (let j = 0; j < 12; j++) ata[i][j] += r[i] * r[j];
  }
  const h = smallestEigenvector(ata);
  // P = T2⁻¹ · H · T3
  const Hn = [h.slice(0, 4), h.slice(4, 8), h.slice(8, 12)];
  const T3 = [[s3, 0, 0, -s3 * m3[0]], [0, s3, 0, -s3 * m3[1]], [0, 0, s3, -s3 * m3[2]], [0, 0, 0, 1]];
  const T2i = [[1 / s2, 0, m2[0]], [0, 1 / s2, m2[1]], [0, 0, 1]];
  const HT = Hn.map((row) => [0, 1, 2, 3].map((j) => row.reduce((s, x, k) => s + x * T3[k][j], 0)));
  let P = T2i.map((row) => [0, 1, 2, 3].map((j) => row.reduce((s, x, k) => s + x * HT[k][j], 0)));
  const M = () => P.map((r) => r.slice(0, 3));
  const det = (m: number[][]) => m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
  if (det(M()) < 0) P = P.map((r) => r.map((x) => -x));
  // K R from M by Gram-Schmidt from the last row (K upper triangular, positive diagonal).
  const [a1, a2, a3] = M();
  const k33 = norm3(a3), r3 = a3.map((x) => x / k33);
  const k23 = dot3(a2, r3), r2p = a2.map((x, i) => x - k23 * r3[i]), k22 = norm3(r2p), r2 = r2p.map((x) => x / k22);
  const k13 = dot3(a1, r3), k12 = dot3(a1, r2), r1p = a1.map((x, i) => x - k12 * r2[i] - k13 * r3[i]), k11 = norm3(r1p);
  const fx = k11 / k33, fy = k22 / k33, cx = k13 / k33, cy = k23 / k33;
  // Camera centre C = −M⁻¹ p4.
  const Mm = M(), dm = det(Mm);
  const inv = [
    [Mm[1][1] * Mm[2][2] - Mm[1][2] * Mm[2][1], Mm[0][2] * Mm[2][1] - Mm[0][1] * Mm[2][2], Mm[0][1] * Mm[1][2] - Mm[0][2] * Mm[1][1]],
    [Mm[1][2] * Mm[2][0] - Mm[1][0] * Mm[2][2], Mm[0][0] * Mm[2][2] - Mm[0][2] * Mm[2][0], Mm[0][2] * Mm[1][0] - Mm[0][0] * Mm[1][2]],
    [Mm[1][0] * Mm[2][1] - Mm[1][1] * Mm[2][0], Mm[0][1] * Mm[2][0] - Mm[0][0] * Mm[2][1], Mm[0][0] * Mm[1][1] - Mm[0][1] * Mm[1][0]],
  ].map((r) => r.map((x) => x / dm));
  const p4 = P.map((r) => r[3]);
  const C = inv.map((r) => -dot3(r, p4)) as V3;
  // Re-projection error with the solved matrix.
  let err = 0;
  for (const p of pairs) {
    const X = [...p.world, 1];
    const q = P.map((r) => r.reduce((s, x, k) => s + x * X[k], 0));
    err += (q[0] / q[2] - p.px[0]) ** 2 + (q[1] / q[2] - p.px[1]) ** 2;
  }
  if (!isFinite(fx) || !isFinite(C[0]) || fx <= 0 || fy <= 0) return null;
  // Aim at the picked points' distance along the projector's axis; its picture's up is −y.
  const dist = Math.max(0.1, pairs.reduce((s, p) => s + dot3(p.world.map((x, k) => x - C[k]), r3), 0) / n);
  return {
    projector: {
      position: C,
      target: [C[0] + r3[0] * dist, C[1] + r3[1] * dist, C[2] + r3[2] * dist],
      up: [-r2[0], -r2[1], -r2[2]],
      throw: (fx + fy) / 2 / res[0],
      shift: [0.5 - cx / res[0], cy / res[1] - 0.5],
    },
    rms: Math.sqrt(err / n),
  };
}
