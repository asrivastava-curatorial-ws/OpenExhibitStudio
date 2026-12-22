import { describe, expect, it } from 'vitest';
import { applyH, fitHomography, type Mat3 } from '../../src/engine/math';
import { features, match, poseFrom, ransac, type Gray, type Vec2 } from '../../src/engine/ar/vision';
import { Tracker, prepareTarget, rateTarget } from '../../src/engine/ar/tracker';

/** A picture with shapes of many greys (a good target), from a seed. */
function artwork(w: number, h: number, seed: number): Gray {
  let s = seed;
  const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
  const d = new Uint8Array(w * h).fill(128);
  for (let k = 0; k < 160; k++) {
    const cx = rnd() * w, cy = rnd() * h, r = 6 + rnd() * 40, v = Math.floor(rnd() * 255), round = rnd() < 0.5;
    for (let y = Math.max(0, Math.floor(cy - r)); y < Math.min(h, cy + r); y++) {
      for (let x = Math.max(0, Math.floor(cx - r)); x < Math.min(w, cx + r); x++) {
        if (round && (x - cx) ** 2 + (y - cy) ** 2 > r * r) continue;
        d[y * w + x] = v;
      }
    }
  }
  return { w, h, d };
}

/** The target seen through H (target px → frame px) on a busy background, with a little noise. */
function view(target: Gray, H: Mat3, fw: number, fh: number, seed: number): Gray {
  const bg = artwork(fw, fh, seed + 99);
  const inv = invert(H);
  let s = seed;
  const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
  const d = new Uint8Array(fw * fh);
  for (let y = 0; y < fh; y++) {
    for (let x = 0; x < fw; x++) {
      const [u, v] = applyH(inv, x + 0.5, y + 0.5);
      let val = bg.d[y * fw + x] * 0.6 + 40;
      if (u >= 0 && v >= 0 && u < target.w - 1 && v < target.h - 1) {
        const x0 = Math.floor(u - 0.5 < 0 ? 0 : u - 0.5), y0 = Math.floor(v - 0.5 < 0 ? 0 : v - 0.5), tx = u - 0.5 - x0, ty = v - 0.5 - y0;
        const i = y0 * target.w + x0;
        const a = target.d[i] + (target.d[i + 1] - target.d[i]) * Math.max(0, tx), b = target.d[i + target.w] + (target.d[i + target.w + 1] - target.d[i + target.w]) * Math.max(0, tx);
        // Dimmer, lower contrast (light in a room).
        val = (a + (b - a) * Math.max(0, ty)) * 0.8 + 20;
      }
      d[y * fw + x] = Math.max(0, Math.min(255, val + (rnd() - 0.5) * 10));
    }
  }
  return { w: fw, h: fh, d };
}

function invert(m: Mat3): Mat3 {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const det = a * A + b * B + c * C;
  return [A / det, -(b * i - c * h) / det, (b * f - c * e) / det, B / det, (a * i - c * g) / det, -(a * f - c * d) / det, C / det, -(a * h - b * g) / det, (a * e - b * d) / det];
}

/** A homography that puts the target's corners at `quad`. */
function placed(w: number, h: number, quad: Vec2[]): Mat3 {
  return fitHomography([[0, 0], [w, 0], [w, h], [0, h]], quad)!;
}

function cornerError(H: Mat3, truth: Mat3, w: number, h: number): number {
  return Math.max(...[[0, 0], [w, 0], [w, h], [0, h]].map(([x, y]) => {
    const a = applyH(H, x, y), b = applyH(truth, x, y);
    return Math.hypot(a[0] - b[0], a[1] - b[1]);
  }));
}

describe('image targets', () => {
  const target = artwork(640, 480, 5);

  it('matches features of a picture with a turned, tilted, smaller view of it', () => {
    const ft = features(target, { perLevel: 320, levels: 5, scale: Math.SQRT2, threshold: 18 });
    expect(ft.count).toBeGreaterThan(600);
    const truth = placed(640, 480, [[120, 60], [390, 90], [370, 300], [100, 280]]);
    const frame = view(target, truth, 480, 360, 3);
    const ff = features(frame, { perLevel: 420, levels: 3, scale: Math.SQRT2, threshold: 18 });
    const m = match(ff, ft);
    const r = ransac(m.map(([, j]) => [ft.x[j], ft.y[j]] as Vec2), m.map(([i]) => [ff.x[i], ff.y[i]] as Vec2), 5, 500);
    expect(r).not.toBeNull();
    expect(r!.inliers.length).toBeGreaterThan(20);
    expect(cornerError(r!.H, truth, 640, 480)).toBeLessThan(6);
  });

  it('rates pictures as targets', () => {
    const good = rateTarget(prepareTarget({ id: 'a', image: target }));
    const flat = rateTarget(prepareTarget({ id: 'b', image: { w: 640, h: 480, d: new Uint8Array(640 * 480).fill(90) } }));
    expect(good.stars).toBeGreaterThanOrEqual(4);
    expect(flat.stars).toBe(0);
  });

  it('finds a target, follows it as it moves, and loses it when it goes', () => {
    const tr = new Tracker();
    tr.setTargets([prepareTarget({ id: 'other', image: artwork(640, 480, 77) }), prepareTarget({ id: 'panel', image: target })]);
    tr.o.smoothing = 0;
    let quad: Vec2[] = [[110, 70], [380, 80], [390, 290], [95, 300]];
    let found = tr.process(view(target, placed(640, 480, quad), 480, 360, 1), 1 / 30);
    expect(found.map((f) => f.id)).toEqual(['panel']);
    const errs: number[] = [];
    // It moves a few pixels a frame and turns a little.
    for (let k = 1; k <= 12; k++) {
      quad = quad.map(([x, y], i) => [x + 3 + (i === 1 ? 0.6 : 0), y + 1.5 - (i === 2 ? 0.5 : 0)] as Vec2);
      const truth = placed(640, 480, quad);
      found = tr.process(view(target, truth, 480, 360, 10 + k), 1 / 30);
      expect(found.length).toBe(1);
      errs.push(cornerError(found[0].H, truth, found[0].w * (640 / found[0].w), found[0].h * (480 / found[0].h)));
    }
    expect(Math.max(...errs)).toBeLessThan(3);
    // Gone: lost after a few frames.
    const empty = artwork(480, 360, 1234);
    for (let k = 0; k < 5; k++) found = tr.process(empty, 1 / 30);
    expect(found).toEqual([]);
  });

  it('gives the pose of the target (a picture squarely in front, 2 widths away)', () => {
    // f = 400: a 1-wide target 2 away spans 200 pixels, centred.
    const f = 400, w = 640, h = 480;
    const span = f / 2;
    const quad: Vec2[] = [[240 - span / 2, 180 - (span * 0.75) / 2], [240 + span / 2, 180 - (span * 0.75) / 2], [240 + span / 2, 180 + (span * 0.75) / 2], [240 - span / 2, 180 + (span * 0.75) / 2]];
    const p = poseFrom(placed(w, h, quad), f, 240, 180, w, h)!;
    expect(p.t[0]).toBeCloseTo(0, 5);
    expect(p.t[1]).toBeCloseTo(0, 5);
    expect(p.t[2]).toBeCloseTo(-2, 5);
    // Facing the camera: target x along camera x, target y along camera y, normal towards the camera (+z).
    expect(p.r[0]).toBeCloseTo(1, 5);
    expect(p.r[4]).toBeCloseTo(1, 5);
    expect(p.r[8]).toBeCloseTo(1, 5);
    // Turned 30° about the vertical (its right side further away): the normal turns too.
    const yaw = (30 * Math.PI) / 180;
    const proj = (X: number, Y: number): Vec2 => {
      const x = X * Math.cos(yaw), z = 2 + X * Math.sin(yaw);
      return [240 + (f * x) / z, 180 - (f * Y) / z];
    };
    const q2: Vec2[] = [proj(-0.5, 0.375), proj(0.5, 0.375), proj(0.5, -0.375), proj(-0.5, -0.375)];
    const p2 = poseFrom(placed(w, h, q2), f, 240, 180, w, h)!;
    expect(p2.t[2]).toBeCloseTo(-2, 4);
    // Normal (third column): to the camera and towards the far (right) side, as a door swinging away.
    expect(p2.r[2]).toBeCloseTo(Math.sin(yaw), 4);
    expect(p2.r[8]).toBeCloseTo(Math.cos(yaw), 4);
  });
});
