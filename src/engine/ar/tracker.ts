// Image-target tracker: finds targets in camera frames by their features, then follows each found one frame to frame
// with patches of the target seen through the last pose (no drift), and gives a smoothed homography and pose.

import { applyH, fitHomography, invert3, type Mat3 } from '../math';
import {
  features, match, ransac, plausible, findPatch, warpedPatch, fastCorners, spread, resize, blur, poseFrom, Smooth, corners,
  type Features, type Gray, type Pose, type Vec2,
} from './vision';

export interface TargetIn {
  id: string;
  image: Gray;
}

interface Level {
  img: Gray;
  /** Level pixels per target pixel. */
  k: number;
  /** Tracking points in target pixels. */
  pts: Vec2[];
}

interface Prepared {
  id: string;
  /** Target pixels (the prepared size): homographies map these to frame pixels. */
  w: number;
  h: number;
  feats: Features;
  levels: Level[];
}

interface Track {
  H: Mat3;
  lost: number;
  smooth: Smooth;
  shown: Mat3;
}

export interface Found {
  id: string;
  /** Target pixels → frame pixels (smoothed). */
  H: Mat3;
  /** Size of the target in its pixels (H's domain). */
  w: number;
  h: number;
  pose: Pose;
  /** Points that agreed this frame. */
  points: number;
}

export interface TrackerOptions {
  /** Targets followed at once. */
  maxTrack: number;
  /** Horizontal field of view of the camera (degrees). */
  fov: number;
  /** Jitter calming (0 none … 1 strong). */
  smoothing: number;
}

const PREP_SIZE = 640;
const PATCH_N = 11;
const SEARCH = 10;

/** Features of a target picture (its longer side made 640 pixels). */
export function prepareTarget(t: TargetIn): Prepared {
  const s = PREP_SIZE / Math.max(t.image.w, t.image.h);
  const g = s < 1 ? resize(t.image, Math.round(t.image.w * s), Math.round(t.image.h * s)) : t.image;
  const feats = features(g, { perLevel: 320, levels: 5, scale: Math.SQRT2, threshold: 18 });
  // A pyramid for tracking patches, with points that are corners at each level.
  const levels: Level[] = [];
  let img = blur(g);
  for (let l = 0; l < 4; l++) {
    if (l > 0) {
      const w = Math.round(g.w / 2 ** l), h = Math.round(g.h / 2 ** l);
      if (w < 48 || h < 48) break;
      img = blur(resize(g, w, h));
    }
    const k = img.w / g.w;
    const found = fastCorners(img, 16, PATCH_N);
    const keep = spread(found, 90, Math.max(4, Math.sqrt((img.w * img.h) / 400)));
    levels.push({ img, k, pts: keep.map((c) => [c.x / k, c.y / k] as Vec2) });
  }
  return { id: t.id, w: g.w, h: g.h, feats, levels };
}

/** How well a picture works as a target (0–5): enough corners, spread over the picture. */
export function rateTarget(p: Prepared): { stars: number; features: number; spread: number } {
  const n = p.feats.count;
  const cells = new Set<number>();
  for (let i = 0; i < n; i++) cells.add(Math.floor((p.feats.x[i] / p.w) * 6) * 10 + Math.floor((p.feats.y[i] / p.h) * 6));
  const cover = cells.size / 36;
  const stars = Math.max(0, Math.min(5, Math.round(Math.min(1, n / 900) * 2.5 + cover * 2.5)));
  return { stars, features: n, spread: cover };
}

export class Tracker {
  targets: Prepared[] = [];
  private tracks = new Map<string, Track>();
  private frameNo = 0;
  o: TrackerOptions = { maxTrack: 1, fov: 60, smoothing: 0.5 };
  /** Milliseconds spent on the last frame (finding, following). */
  timing = { detect: 0, track: 0 };

  setTargets(list: Prepared[]) {
    this.targets = list;
    this.tracks.clear();
  }

  reset() {
    this.tracks.clear();
  }

  /** One camera frame (grey, any size; keep it near 480 pixels wide). dt in seconds. */
  process(frame: Gray, dt: number): Found[] {
    this.frameNo++;
    const t0 = now();
    const sm = blur(frame);
    // Follow what was found.
    for (const [id, tr] of [...this.tracks]) {
      const tg = this.targets.find((x) => x.id === id);
      const next = tg ? this.follow(tg, sm, tr.H) : null;
      if (next) {
        tr.H = next.H;
        tr.lost = 0;
      } else if (++tr.lost > 3) this.tracks.delete(id);
    }
    const t1 = now();
    // Look for the others (every other frame while something is followed).
    const free = this.o.maxTrack - [...this.tracks.values()].filter((x) => x.lost === 0).length;
    if (free > 0 && (this.tracks.size === 0 || this.frameNo % 2 === 0)) {
      const ff = features(frame, { perLevel: 420, levels: 3, scale: Math.SQRT2, threshold: 18 });
      const found: { tg: Prepared; H: Mat3; n: number }[] = [];
      for (const tg of this.targets) {
        if (this.tracks.has(tg.id)) continue;
        const m = match(ff, tg.feats);
        if (m.length < 10) continue;
        const src = m.map(([, j]) => [tg.feats.x[j], tg.feats.y[j]] as Vec2);
        const dst = m.map(([i]) => [ff.x[i], ff.y[i]] as Vec2);
        const r = ransac(src, dst, 5, 500, this.frameNo);
        if (!r || r.inliers.length < 12 || !plausible(r.H, tg.w, tg.h, frame.w, frame.h)) continue;
        // Refine at once with patches (sub-feature accuracy).
        const refined = this.follow(tg, sm, r.H);
        found.push({ tg, H: refined?.H ?? r.H, n: r.inliers.length });
      }
      found.sort((a, b) => b.n - a.n);
      for (const f of found.slice(0, free)) {
        this.tracks.set(f.tg.id, { H: f.H, lost: 0, smooth: new Smooth(), shown: f.H });
      }
    }
    const t2 = now();
    this.timing = { track: t1 - t0, detect: t2 - t1 };
    // Smoothed corners → homography → pose.
    const f = (frame.w / 2) / Math.tan(((this.o.fov / 2) * Math.PI) / 180);
    const out: Found[] = [];
    for (const [id, tr] of this.tracks) {
      if (tr.lost > 0) continue;
      const tg = this.targets.find((x) => x.id === id)!;
      const c = corners(tr.H, tg.w, tg.h);
      // Calm when still, quick when moving (beta follows the corners' speed in pixels a second).
      const k = this.o.smoothing;
      tr.smooth.minCutoff = 0.4 + (1 - k) * 3;
      tr.smooth.beta = 0.4 - 0.3 * k;
      const s = k > 0 ? tr.smooth.next(c.flat(), dt) : c.flat();
      const sc: Vec2[] = [[s[0], s[1]], [s[2], s[3]], [s[4], s[5]], [s[6], s[7]]];
      const H = fitHomography([[0, 0], [tg.w, 0], [tg.w, tg.h], [0, tg.h]], sc) ?? tr.H;
      tr.shown = H;
      const pose = poseFrom(H, f, frame.w / 2, frame.h / 2, tg.w, tg.h);
      if (pose) out.push({ id, H, w: tg.w, h: tg.h, pose, points: 0 });
    }
    return out;
  }

  /** Where the target is now, from where it was: its patches found again near their last places. */
  private follow(tg: Prepared, frame: Gray, H: Mat3): { H: Mat3; n: number } | null {
    // The level whose detail matches the target's size in the frame.
    const c = corners(H, tg.w, tg.h);
    const width = (Math.hypot(c[1][0] - c[0][0], c[1][1] - c[0][1]) + Math.hypot(c[2][0] - c[3][0], c[2][1] - c[3][1])) / 2;
    const scale = width / tg.w;
    let li = 0;
    while (li < tg.levels.length - 1 && tg.levels[li + 1].k >= scale * 0.75) li++;
    const lv = tg.levels[li];
    // Level pixels → frame: H · (1/k).
    const Hl: Mat3 = [H[0] / lv.k, H[1] / lv.k, H[2], H[3] / lv.k, H[4] / lv.k, H[5], H[6] / lv.k, H[7] / lv.k, H[8]];
    const Hinv = invert3(Hl);
    const patch = new Float32Array(PATCH_N * PATCH_N);
    const src: Vec2[] = [], dst: Vec2[] = [];
    const m = PATCH_N + SEARCH + 1;
    for (const p of lv.pts) {
      const [fx, fy] = applyH(H, p[0], p[1]);
      if (!(fx > m && fy > m && fx < frame.w - m && fy < frame.h - m)) continue;
      if (!warpedPatch(lv.img, Hinv, Math.round(fx), Math.round(fy), PATCH_N, patch)) continue;
      const hit = findPatch(frame, patch, PATCH_N, Math.round(fx), Math.round(fy), SEARCH);
      if (!hit || hit.score < 0.7) continue;
      src.push(p);
      // The patch was taken around the rounded point: keep the fractional part.
      dst.push([hit.x + (fx - Math.round(fx)), hit.y + (fy - Math.round(fy))]);
      if (src.length >= 70) break;
    }
    if (src.length < 8) return null;
    const r = ransac(src, dst, 2.5, 120, this.frameNo + 7);
    if (!r || r.inliers.length < 8 || !plausible(r.H, tg.w, tg.h, frame.w, frame.h)) return null;
    return { H: r.H, n: r.inliers.length };
  }
}

function now(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}
