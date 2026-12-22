// Tracing pictures into vector shapes: the picture's colours reduced to a few (k-means), each colour's area
// followed around its pixel edges into closed outlines (with holes), the outlines simplified and smoothed into
// curves. Works on plain RGBA pixels, so it runs anywhere.

export interface TraceOptions {
  /** How many colours (2 for line art). */
  colors: number;
  /** Outline tolerance in pixels (larger: fewer nodes). */
  detail: number;
  /** 0 = corners kept … 1 = smooth curves. */
  smooth: number;
  /** Leave out the colour that touches most of the border (the background). */
  dropBackground: boolean;
  /** Line art: one dark colour on a light ground (threshold 0–255). */
  threshold?: number;
  /** Specks smaller than this many pixels are left out. */
  minArea?: number;
}

export interface TracedShape { color: [number, number, number]; d: string; area: number }

/** k-means colours (k-means++ start, a few rounds) of a picture's pixels. */
export function quantize(px: Uint8ClampedArray, w: number, h: number, k: number, seed = 1): { palette: [number, number, number][]; index: Uint16Array } {
  const n = w * h;
  const index = new Uint16Array(n);
  let s = seed >>> 0 || 1;
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  // Sample pixels for speed.
  const step = Math.max(1, Math.floor(n / 20000));
  const sample: number[] = [];
  for (let i = 0; i < n; i += step) if (px[i * 4 + 3] > 16) sample.push(i);
  if (!sample.length) return { palette: [[255, 255, 255]], index };
  const col = (i: number): [number, number, number] => [px[i * 4], px[i * 4 + 1], px[i * 4 + 2]];
  const d2 = (a: number[], b: number[]) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
  const centres: [number, number, number][] = [col(sample[Math.floor(rnd() * sample.length)])];
  while (centres.length < k) {
    const dist = sample.map((i) => Math.min(...centres.map((c) => d2(col(i), c))));
    const total = dist.reduce((a, b) => a + b, 0);
    if (total <= 0) break;
    let r = rnd() * total, pick = sample[0];
    for (let j = 0; j < sample.length; j++) {
      r -= dist[j];
      if (r <= 0) {
        pick = sample[j];
        break;
      }
    }
    centres.push(col(pick));
  }
  for (let round = 0; round < 8; round++) {
    const sum = centres.map(() => [0, 0, 0, 0]);
    for (const i of sample) {
      const c = col(i);
      let best = 0, bd = Infinity;
      centres.forEach((ce, j) => {
        const dd = d2(c, ce);
        if (dd < bd) {
          bd = dd;
          best = j;
        }
      });
      const t = sum[best];
      t[0] += c[0];
      t[1] += c[1];
      t[2] += c[2];
      t[3]++;
    }
    centres.forEach((ce, j) => {
      const t = sum[j];
      if (t[3]) centres[j] = [t[0] / t[3], t[1] / t[3], t[2] / t[3]];
    });
  }
  for (let i = 0; i < n; i++) {
    if (px[i * 4 + 3] <= 16) {
      index[i] = 65535;
      continue;
    }
    const c = col(i);
    let best = 0, bd = Infinity;
    for (let j = 0; j < centres.length; j++) {
      const dd = d2(c, centres[j]);
      if (dd < bd) {
        bd = dd;
        best = j;
      }
    }
    index[i] = best;
  }
  return { palette: centres.map((c) => c.map(Math.round) as [number, number, number]), index };
}

/** Closed outlines around the pixels where `inside(i)` holds, following pixel edges (holes run the other way). */
export function outlines(w: number, h: number, inside: (i: number) => boolean): [number, number][][] {
  // Directed edges with the inside on the right: keyed by their start corner.
  const next = new Map<number, number[]>();
  const key = (x: number, y: number) => y * (w + 1) + x;
  const add = (x0: number, y0: number, x1: number, y1: number) => {
    const k0 = key(x0, y0);
    const list = next.get(k0);
    if (list) list.push(key(x1, y1));
    else next.set(k0, [key(x1, y1)]);
  };
  const at = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && inside(y * w + x);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (!at(x, y)) continue;
    if (!at(x, y - 1)) add(x, y, x + 1, y);
    if (!at(x + 1, y)) add(x + 1, y, x + 1, y + 1);
    if (!at(x, y + 1)) add(x + 1, y + 1, x, y + 1);
    if (!at(x - 1, y)) add(x, y + 1, x, y);
  }
  const loops: [number, number][][] = [];
  for (const [start] of next) {
    let list = next.get(start);
    while (list && list.length) {
      const loop: [number, number][] = [];
      let cur = start;
      let prevDir: [number, number] | null = null;
      for (let guard = 0; guard < 4 * (w + 1) * (h + 1); guard++) {
        const l = next.get(cur);
        if (!l || !l.length) break;
        // At a corner where two edges leave, turn the same way each time (keeps loops separate).
        let pickIdx = 0;
        if (l.length > 1 && prevDir) {
          const cx = cur % (w + 1), cy = Math.floor(cur / (w + 1));
          let best = -Infinity;
          l.forEach((t, j) => {
            const tx = t % (w + 1) - cx, ty = Math.floor(t / (w + 1)) - cy;
            const cross = prevDir![0] * ty - prevDir![1] * tx;
            if (cross > best) {
              best = cross;
              pickIdx = j;
            }
          });
        }
        const nxt = l.splice(pickIdx, 1)[0];
        const cx = cur % (w + 1), cy = Math.floor(cur / (w + 1));
        const nx = nxt % (w + 1), ny = Math.floor(nxt / (w + 1));
        loop.push([cx, cy]);
        prevDir = [nx - cx, ny - cy];
        cur = nxt;
        if (cur === start) break;
      }
      if (loop.length >= 4) loops.push(loop);
      list = next.get(start);
    }
  }
  return loops;
}

/** Douglas–Peucker on a closed loop. */
export function simplifyLoop(pts: [number, number][], tol: number): [number, number][] {
  if (pts.length < 4) return pts;
  // Split at the two points farthest apart so the closed loop becomes two open runs.
  let a = 0, b = 0, best = -1;
  for (let i = 0; i < pts.length; i += Math.max(1, Math.floor(pts.length / 64))) {
    for (let j = i + 1; j < pts.length; j += Math.max(1, Math.floor(pts.length / 64))) {
      const dd = (pts[i][0] - pts[j][0]) ** 2 + (pts[i][1] - pts[j][1]) ** 2;
      if (dd > best) {
        best = dd;
        a = i;
        b = j;
      }
    }
  }
  const run1 = pts.slice(a, b + 1), run2 = [...pts.slice(b), ...pts.slice(0, a + 1)];
  const dp = (run: [number, number][]): [number, number][] => {
    if (run.length < 3) return run;
    const [x0, y0] = run[0], [x1, y1] = run[run.length - 1];
    const L = Math.hypot(x1 - x0, y1 - y0) || 1;
    let far = 0, fd = -1;
    for (let i = 1; i < run.length - 1; i++) {
      const dd = Math.abs((x1 - x0) * (y0 - run[i][1]) - (x0 - run[i][0]) * (y1 - y0)) / L;
      if (dd > fd) {
        fd = dd;
        far = i;
      }
    }
    if (fd <= tol) return [run[0], run[run.length - 1]];
    return [...dp(run.slice(0, far + 1)).slice(0, -1), ...dp(run.slice(far))];
  };
  const s1 = dp(run1), s2 = dp(run2);
  return [...s1.slice(0, -1), ...s2.slice(0, -1)];
}

/** A closed loop as path data: straight where it turns sharply, Catmull–Rom curves where it flows. */
export function loopD(pts: [number, number][], smooth: number, scale = 1, ox = 0, oy = 0): string {
  const n = pts.length;
  const P = (i: number) => pts[(i + n) % n];
  const f = (v: number) => String(Math.round(v * 100) / 100);
  const X = (p: [number, number]) => f(ox + p[0] * scale), Y = (p: [number, number]) => f(oy + p[1] * scale);
  let d = `M${X(P(0))} ${Y(P(0))}`;
  for (let i = 0; i < n; i++) {
    const p0 = P(i - 1), p1 = P(i), p2 = P(i + 1), p3 = P(i + 2);
    // The turn at each end decides: sharp corners stay straight.
    const turn = (a: [number, number], b: [number, number], c: [number, number]) => {
      const v1 = [b[0] - a[0], b[1] - a[1]], v2 = [c[0] - b[0], c[1] - b[1]];
      const l = Math.hypot(v1[0], v1[1]) * Math.hypot(v2[0], v2[1]) || 1;
      return Math.acos(Math.max(-1, Math.min(1, (v1[0] * v2[0] + v1[1] * v2[1]) / l)));
    };
    const limit = 0.4 + smooth * 1.6;
    if (smooth <= 0 || turn(p0, p1, p2) > limit || turn(p1, p2, p3) > limit) {
      d += `L${X(p2)} ${Y(p2)}`;
      continue;
    }
    const t = smooth / 6;
    const c1: [number, number] = [p1[0] + (p2[0] - p0[0]) * t, p1[1] + (p2[1] - p0[1]) * t];
    const c2: [number, number] = [p2[0] - (p3[0] - p1[0]) * t, p2[1] - (p3[1] - p1[1]) * t];
    d += `C${X(c1)} ${Y(c1)} ${X(c2)} ${Y(c2)} ${X(p2)} ${Y(p2)}`;
  }
  return d + 'Z';
}

/** Traces RGBA pixels into shapes (one per colour, holes included; even-odd fill). */
export function trace(px: Uint8ClampedArray, w: number, h: number, o: TraceOptions, scale = 1): TracedShape[] {
  const minArea = o.minArea ?? Math.max(4, (w * h) / 40000);
  let palette: [number, number, number][];
  let index: Uint16Array;
  if (o.threshold !== undefined || o.colors <= 2) {
    const th = o.threshold ?? 128;
    index = new Uint16Array(w * h);
    for (let i = 0; i < w * h; i++) {
      const a = px[i * 4 + 3];
      const lum = (px[i * 4] * 0.299 + px[i * 4 + 1] * 0.587 + px[i * 4 + 2] * 0.114) * (a / 255) + 255 * (1 - a / 255);
      index[i] = lum < th ? 0 : 1;
    }
    palette = [[0, 0, 0], [255, 255, 255]];
  } else ({ palette, index } = quantize(px, w, h, Math.max(2, Math.min(64, o.colors))));
  // Background: the colour most often on the border.
  let bg = -1;
  if (o.dropBackground || o.threshold !== undefined || o.colors <= 2) {
    const count = new Map<number, number>();
    for (let x = 0; x < w; x++) for (const y of [0, h - 1]) count.set(index[y * w + x], (count.get(index[y * w + x]) ?? 0) + 1);
    for (let y = 0; y < h; y++) for (const x of [0, w - 1]) count.set(index[y * w + x], (count.get(index[y * w + x]) ?? 0) + 1);
    bg = [...count.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? -1;
    if (o.colors <= 2 || o.threshold !== undefined) bg = 1;
  }
  const shapes: TracedShape[] = [];
  // Stacked: each colour's shape also covers the colours drawn on top of it (biggest at the back), so no
  // hairline gaps show between neighbours.
  const areas = palette.map(() => 0);
  for (let i = 0; i < w * h; i++) if (index[i] < palette.length) areas[index[i]]++;
  const order = palette.map((_, i) => i).sort((a, b) => areas[b] - areas[a]);
  const rank = new Map(order.map((ci, r) => [ci, r]));
  palette.forEach((c, ci) => {
    if (ci === bg) return;
    const area = areas[ci];
    if (area < minArea) return;
    const r0 = rank.get(ci)!;
    const loops = outlines(w, h, (i) => index[i] !== bg && index[i] < palette.length && rank.get(index[i])! >= r0);
    const parts: string[] = [];
    for (const l of loops) {
      // Leave out specks.
      let a = 0;
      for (let i = 0; i < l.length; i++) {
        const p = l[i], q = l[(i + 1) % l.length];
        a += p[0] * q[1] - q[0] * p[1];
      }
      if (Math.abs(a / 2) < minArea) continue;
      const s = simplifyLoop(l, Math.max(0.5, o.detail));
      if (s.length >= 3) parts.push(loopD(s, o.smooth, scale));
    }
    if (parts.length) shapes.push({ color: c, d: parts.join(''), area });
  });
  // Biggest first (they sit at the back).
  return shapes.sort((a, b) => b.area - a.area);
}
