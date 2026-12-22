import { describe, expect, it } from 'vitest';
import { simRigFor, gridFor, nodeAt, toGrey, type SimCamera, type V2 } from '../../src/engine/calib';
import { applyH, type Mat3 } from '../../src/engine/math';
import {
  fitHomography, robustHomography, fitPictureMap, mapPoint, mergeCameras, dotLayout, cameraAt, findDots, driftOf, sharedMovement, moveNodes, carryOver,
  type CameraCapture,
} from '../../src/engine/calib2';

const list = ['a', 'b', 'c'].map((id) => ({ id, res: [640, 400] as V2 }));
const grid = gridFor([640, 400], 16);

/** Camera positions of every grid node of projector `id` as `cam` sees it (NaN outside its picture). */
function nodesOf(cam: SimCamera, id: string, inside = true): Float32Array {
  const p = cam.projectors.find((x) => x.id === id)!;
  const out = new Float32Array(grid.cols * grid.rows * 2).fill(NaN);
  for (let j = 0; j < grid.rows; j++)
    for (let i = 0; i < grid.cols; i++) {
      const [x, y] = nodeAt(grid, i, j);
      const q = cam.toCamera(p, Math.min(x, 639.5), Math.min(y, 399.5));
      if (inside && !(q[0] >= 0 && q[1] >= 0 && q[0] < cam.w && q[1] < cam.h)) continue;
      out[(j * grid.cols + i) * 2] = q[0];
      out[(j * grid.cols + i) * 2 + 1] = q[1];
    }
  return out;
}

function capture(cam: SimCamera, light: number): CameraCapture {
  const outputs: CameraCapture['outputs'] = new Map();
  for (const { id } of list) {
    const c = nodesOf(cam, id);
    let seen = 0;
    for (let k = 0; k < c.length; k += 2) if (c[k] === c[k]) seen++;
    if (seen > 0.1 * grid.cols * grid.rows) outputs.set(id, { cam: c, light: new Float32Array(c.length / 2).fill(light), rgb: [light, light * 0.9, light * 0.8] });
  }
  return { w: cam.w, h: cam.h, outputs };
}

describe('homographies', () => {
  const H: Mat3 = [1.2, 0.1, 30, -0.05, 0.9, 12, 0.0004, -0.0002, 1];
  const src: V2[] = [];
  for (let y = 0; y < 4; y++) for (let x = 0; x < 5; x++) src.push([x * 200 + 13, y * 160 + 7]);
  const dst = src.map((p) => applyH(H, p[0], p[1]));

  it('fits exactly and ignores wrong pairs', () => {
    const f = fitHomography(src, dst)!;
    const q = applyH(f, 333, 222), t = applyH(H, 333, 222);
    expect(Math.hypot(q[0] - t[0], q[1] - t[1])).toBeLessThan(1e-6);
    const bad = dst.map((p, i) => (i % 5 === 2 ? [p[0] + 40 + i, p[1] - 25] as V2 : p));
    const r = robustHomography(src, bad, 1)!;
    expect(r.inliers.filter(Boolean).length).toBe(16);
    expect(r.rms).toBeLessThan(1e-6);
    expect(fitHomography(src.slice(0, 3), dst.slice(0, 3))).toBeNull();
  });

  it('a picture map follows lens distortion the homography misses', () => {
    const lens = ([x, y]: V2): V2 => { const dx = (x - 480) / 960, dy = (y - 270) / 960, s = 1 + 0.08 * (dx * dx + dy * dy); return [480 + dx * s * 960, 270 + dy * s * 960]; };
    const pts: V2[] = [];
    for (let y = 0; y <= 540; y += 30) for (let x = 0; x <= 960; x += 30) pts.push([x, y]);
    const to = pts.map((p) => lens(applyH(H, p[0], p[1])));
    const m = fitPictureMap(pts, to, 6)!;
    let worst = 0;
    pts.forEach((p, i) => { const q = mapPoint(m, p[0], p[1]); worst = Math.max(worst, Math.hypot(q[0] - to[i][0], q[1] - to[i][1])); });
    expect(worst).toBeLessThan(0.6);
  });
});

describe('several cameras', () => {
  const L = simRigFor(list, 960, 540, 'left'), R = simRigFor(list, 960, 540, 'right');

  it('joins two cameras through the projector both see', () => {
    const m = mergeCameras([capture(L, 100), capture(R, 50)], ['Left', 'Right']);
    expect(m.problems).toEqual([]);
    expect(m.maps.every(Boolean)).toBe(true);
    expect([...m.outputs.keys()].sort()).toEqual(['a', 'b', 'c']);
    // Each projector is seen almost everywhere once both cameras count.
    for (const o of m.outputs.values()) {
      let seen = 0;
      for (let k = 0; k < o.cam.length; k += 2) if (o.cam[k] === o.cam[k]) seen++;
      expect(seen / (o.cam.length / 2)).toBeGreaterThan(0.95);
    }
    expect(m.outputs.get('a')!.camera).toBe(0);
    expect(m.outputs.get('c')!.camera).toBe(1);
    // Where both cameras saw a node, the right camera's position lands on the left camera's.
    const off = mapPoint(m.maps[0]!, 0, 0);
    const lb = nodesOf(L, 'b'), rb = nodesOf(R, 'b');
    let e = 0, n = 0;
    for (let k = 0; k < lb.length; k += 2) {
      if (lb[k] !== lb[k] || rb[k] !== rb[k]) continue;
      const q = mapPoint(m.maps[1]!, rb[k], rb[k + 1]);
      e += (q[0] - lb[k] - off[0]) ** 2 + (q[1] - lb[k + 1] - off[1]) ** 2;
      n++;
    }
    expect(n).toBeGreaterThan(200);
    expect(Math.sqrt(e / n)).toBeLessThan(0.5);
    // The stitched picture is wider than one camera; the right camera's exposure is scaled to the left's.
    expect(m.size[0]).toBeGreaterThan(1300);
    expect(m.outputs.get('c')!.light[100]).toBeCloseTo(100, 3);
    expect(m.outputs.get('c')!.rgb![1]).toBeCloseTo(90, 3);
    // Projector c, seen only by the right camera, comes out as a smooth grid: x grows along each row.
    const c = m.outputs.get('c')!.cam;
    const row = (grid.rows >> 1) * grid.cols;
    for (let i = 1; i < grid.cols; i++) expect(c[(row + i) * 2]).toBeGreaterThan(c[(row + i - 1) * 2]);
  });

  it('says so when a camera shares nothing', () => {
    const lonely: CameraCapture = { w: 960, h: 540, outputs: new Map([['z', { cam: new Float32Array(grid.cols * grid.rows * 2).fill(5), light: new Float32Array(grid.cols * grid.rows), rgb: null }]]) };
    const m = mergeCameras([capture(L, 100), lonely], ['Left', 'Lonely']);
    expect(m.maps[1]).toBeNull();
    expect(m.problems.join()).toContain('Lonely');
    expect(m.outputs.has('z')).toBe(false);
  });
});

describe('checking a calibration', () => {
  const res: V2 = [640, 400];
  const dots = dotLayout(res);

  function look(cam: SimCamera, id: string) {
    const black = toGrey(cam.frame(new Map()));
    const lit = toGrey(cam.frame(new Map([[id, { kind: 'dots', spacing: dots.spacing, radius: dots.radius }]])));
    const diff = new Float32Array(lit.length);
    for (let i = 0; i < diff.length; i++) diff[i] = lit[i] - black[i];
    return diff;
  }

  function check(cam: SimCamera, stored: Float32Array, id: string) {
    const expected = dots.points.map((p) => cameraAt(stored, grid, p));
    const a = expected[0]!, b = expected[1]!;
    return driftOf(expected, findDots(look(cam, id), cam.w, cam.h, expected, 0.4 * Math.hypot(b[0] - a[0], b[1] - a[1])), dots.points, dots.spacing);
  }

  it('finds every dot where it was and nothing moved', () => {
    const cam = simRigFor(list, 960, 540);
    const d = check(cam, nodesOf(cam, 'b', false), 'b');
    expect(d.found).toBe(dots.points.length);
    expect(d.median).toBeLessThan(0.5);
  });

  it('measures a projector that moved and moves the measurement with it', () => {
    const cam = simRigFor(list, 960, 540);
    const stored = nodesOf(cam, 'b', false);
    cam.drift.set('b', [4, -2.5]);
    const d = check(cam, stored, 'b');
    expect(d.found).toBe(dots.points.length);
    expect(d.cameraPx).toBeGreaterThan(4.3);
    expect(d.cameraPx).toBeLessThan(5.2);
    expect(d.median).toBeGreaterThan(6); // ≈ 2 projector pixels per camera pixel here
    const moved = moveNodes(stored, d.field!), truth = nodesOf(cam, 'b', false);
    let e = 0, n = 0;
    for (let k = 0; k < moved.length; k += 2) { e += (moved[k] - truth[k]) ** 2 + (moved[k + 1] - truth[k + 1]) ** 2; n++; }
    expect(Math.sqrt(e / n)).toBeLessThan(0.35);
  });

  it('tells a moved camera from a moved projector', () => {
    const cam = simRigFor(list, 960, 540);
    const stored = new Map(list.map(({ id }) => [id, nodesOf(cam, id, false)]));
    cam.shift = [3, 2];
    const all = list.map(({ id }) => check(cam, stored.get(id)!, id));
    expect(all.every((d) => d.cameraPx > 3)).toBe(true);
    const shared = sharedMovement(all)!;
    expect(shared).not.toBeNull();
    expect(shared.rms).toBeLessThan(0.5);
    cam.shift = [0, 0];
    cam.drift.set('a', [4, 0]);
    expect(sharedMovement(list.map(({ id }) => check(cam, stored.get(id)!, id)))).toBeNull();
  });

  it('carries a movement in one camera over to the stitched picture', () => {
    const raw = nodesOf(simRigFor(list, 960, 540), 'b', false);
    const cam = Float32Array.from(raw, (v, k) => (k % 2 ? v * 2 + 5 : v * 2 + 7));
    const moved = Float32Array.from(raw, (v, k) => (k % 2 ? v : v + 1));
    const out = carryOver(cam, raw, moved, grid, null);
    for (let k = 0; k < out.length; k += 2) {
      expect(out[k]).toBeCloseTo(cam[k] + 2, 3);
      expect(out[k + 1]).toBeCloseTo(cam[k + 1], 3);
    }
  });
});
