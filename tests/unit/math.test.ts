import { describe, expect, it } from 'vitest';
import { applyH, blendUnits, gridViews, invert3, lightWeight, manualWeight, moveGridPoint, orient, rasterToContent, regrid, ringViews, rowViews, squareToQuad, unorient, unwarpPoint, warpPoint, convexQuad, fitHomography, alignOutput } from '../../src/engine/math';
import { makeOutput } from '../../src/shared/defs';
import type { Output, Rect, Vec2 } from '../../src/shared/model';

const close = (a: number, b: number, eps = 1e-6) => expect(Math.abs(a - b)).toBeLessThan(eps);

function outputs(views: Rect[], stack: (i: number) => string = () => ''): Output[] {
  return views.map((v, i) => {
    const o = makeOutput(`P${i}`, 'pc1', 'S', [1920, 1080], 'projector', i);
    o.id = `o${i}`;
    o.source = { type: 'screen', screen: 'S', view: v };
    o.blend.stack = stack(i);
    return o;
  });
}

/** Sum of light over all units at a point must be exactly 1 where anything covers it. */
function sumOfLight(outs: Output[], u: number, v: number, wrap = false): number {
  const units = blendUnits(outs, outs[0]);
  return units.reduce((s, un) => s + lightWeight(units, un.key, u, v, wrap, { curve: 2, feather: 1 }), 0);
}

describe('homography', () => {
  it('maps the unit square to the corner pin and back', () => {
    const c: [Vec2, Vec2, Vec2, Vec2] = [[0.1, 0.05], [0.95, 0.12], [0.9, 0.97], [0.03, 0.88]];
    const h = squareToQuad(c);
    [[0, 0], [1, 0], [1, 1], [0, 1]].forEach(([u, v], i) => {
      const [x, y] = applyH(h, u, v);
      close(x, c[i][0]);
      close(y, c[i][1]);
    });
    const [x, y] = applyH(h, 0.3, 0.7);
    const [u, v] = applyH(invert3(h), x, y);
    close(u, 0.3);
    close(v, 0.7);
    expect(convexQuad(c)).toBe(true);
    expect(convexQuad([[0, 0], [1, 1], [1, 0], [0, 1]])).toBe(false);
  });

  it('round-trips a curved grid warp', () => {
    let w = regrid({ corners: [[0.05, 0], [1, 0.05], [0.95, 1], [0, 0.9]], grid: { cols: 2, rows: 2, offsets: [[0, 0], [0, 0], [0, 0], [0, 0]] } }, 5, 4);
    w = moveGridPoint(w, 7, [0.52, 0.31]);
    const h = squareToQuad(w.corners);
    for (const [qx, qy] of [[0.2, 0.3], [0.5, 0.5], [0.9, 0.1]]) {
      const [rx, ry] = warpPoint(w, h, qx, qy);
      const [bx, by] = unwarpPoint(w, h, invert3(h), rx, ry);
      close(bx, qx, 1e-4);
      close(by, qy, 1e-4);
    }
    // The moved control point lands exactly where it was dragged.
    const [mx, my] = warpPoint(w, h, 2 / 4, 1 / 3);
    close(mx, 0.52, 1e-9);
    close(my, 0.31, 1e-9);
  });

  it('orientation round-trips for every rotation and flip', () => {
    for (const rotation of [0, 90, 180, 270] as const)
      for (const flipX of [false, true])
        for (const flipY of [false, true]) {
          const o = { rotation, flipX, flipY };
          const [qx, qy] = orient(o, 0.2, 0.7);
          const [px, py] = unorient(o, qx, qy);
          close(px, 0.2);
          close(py, 0.7);
        }
    // 90° clockwise: content top-left appears top-right.
    expect(orient({ rotation: 90, flipX: false, flipY: false }, 0, 0)).toEqual([1, 0]);
  });

  it('finds the content under a touch on a warped, rotated output', () => {
    const o = outputs(rowViews(2, 0.2))[1];
    o.rotation = 180;
    const [u, v] = rasterToContent(o, 0.25, 0.25)!;
    // Rotated 180°: raster (0.25, 0.25) is content param (0.75, 0.75) of the right-hand view.
    const view = (o.source as any).view as Rect;
    close(u, view[0] + 0.75 * view[2]);
    close(v, 0.75);
  });
});

describe('blending', () => {
  it('three projectors in a row: light sums to one everywhere', () => {
    const outs = outputs(rowViews(3, 0.15));
    for (let u = 0.001; u < 1; u += 0.0137) for (const v of [0.01, 0.5, 0.99]) close(sumOfLight(outs, u, v), 1, 1e-9);
    // Outside overlaps a projector shows full light, including at the outer edges.
    const units = blendUnits(outs, outs[0]);
    close(lightWeight(units, 'out:o0', 0.01, 0.01, false, { curve: 2, feather: 1 }), 1);
  });

  it('the ramp is monotonic across an overlap and symmetric', () => {
    const outs = outputs(rowViews(2, 0.25));
    const units = blendUnits(outs, outs[0]);
    const [a, b] = [outs[1].source.type === 'screen' ? outs[1].source.view[0] : 0, outs[0].source.type === 'screen' ? outs[0].source.view[2] : 0];
    let prev = 1.0001;
    for (let u = a + 1e-6; u < b; u += (b - a) / 50) {
      const w = lightWeight(units, 'out:o0', u, 0.5, false, { curve: 2, feather: 1 });
      expect(w).toBeLessThanOrEqual(prev + 1e-12);
      prev = w;
    }
    close(lightWeight(units, 'out:o0', (a + b) / 2, 0.5, false, { curve: 2, feather: 1 }), 0.5);
  });

  it('2 × 2 grid: four-way corners still sum to one', () => {
    const outs = outputs(gridViews(2, 2, 0.2, 0.2));
    for (let u = 0.003; u < 1; u += 0.031) for (let v = 0.003; v < 1; v += 0.029) close(sumOfLight(outs, u, v), 1, 1e-9);
  });

  it('360° ring blends across the seam', () => {
    const outs = outputs(ringViews(4, 0.15));
    for (let u = 0; u < 1; u += 0.0091) close(sumOfLight(outs, u, 0.5, true), 1, 1e-9);
    const units = blendUnits(outs, outs[0]);
    // Just past the seam (u ≈ 0.01) the last projector still contributes.
    expect(lightWeight(units, 'out:o3', 0.01, 0.5, true, { curve: 2, feather: 1 })).toBeGreaterThan(0);
  });

  it('stacked projectors are one unit; each gets full weight', () => {
    const outs = outputs([[0, 0, 1, 1], [0, 0, 1, 1]], () => 'main');
    const units = blendUnits(outs, outs[0]);
    expect(units.length).toBe(1);
    close(lightWeight(units, 'stack:main', 0.5, 0.5, false, { curve: 2, feather: 1 }), 1);
  });

  it('narrow feather keeps the partition of unity', () => {
    const outs = outputs(rowViews(2, 0.3));
    const units = blendUnits(outs, outs[0]);
    for (let u = 0; u < 1; u += 0.013) {
      const s = units.reduce((acc, un) => acc + lightWeight(units, un.key, u, 0.5, false, { curve: 1.5, feather: 0.4 }), 0);
      close(s, 1, 1e-9);
    }
  });

  it('manual complementary feathers sum to one', () => {
    for (let t = 0; t <= 1; t += 0.05) {
      const a = manualWeight([0, 0.2, 0, 0], 0.8 + t * 0.2, 0.5, 2);
      const b = manualWeight([0.2, 0, 0, 0], t * 0.2, 0.5, 2);
      close(a + b, 1, 1e-9);
    }
  });
});

describe('camera alignment', () => {
  const quadH = (q: [number, number][]) => squareToQuad(q as any);
  it('fits a homography from noisy points', () => {
    const truth = quadH([[100, 80], [1700, 120], [1650, 1000], [140, 950]]);
    const src: [number, number][] = [], dst: [number, number][] = [];
    for (let i = 0; i < 20; i++) {
      const p: [number, number] = [(i % 5) / 4, Math.floor(i / 5) / 3];
      const c = applyH(truth, p[0], p[1]);
      src.push(p);
      dst.push([c[0] + Math.sin(i * 7) * 0.3, c[1] + Math.cos(i * 3) * 0.3]);
    }
    const h = fitHomography(src, dst)!;
    for (const [u, v] of [[0.5, 0.5], [0.1, 0.9], [0.95, 0.05]]) {
      const a = applyH(h, u, v), b = applyH(truth, u, v);
      expect(Math.hypot(a[0] - b[0], a[1] - b[1])).toBeLessThan(0.6);
    }
  });
  it('a projector that fills the screen keeps the identity warp', () => {
    const screen: [number, number][] = [[200, 100], [1800, 140], [1760, 980], [240, 1000]];
    const r = alignOutput({ rotation: 0, flipX: false, flipY: false }, quadH(screen), screen as any)!;
    expect(r.view[0]).toBeCloseTo(0, 5);
    expect(r.view[2]).toBeCloseTo(1, 5);
    r.corners.forEach((c, i) => {
      const want = [[0, 0], [1, 0], [1, 1], [0, 1]][i];
      expect(c[0]).toBeCloseTo(want[0], 5);
      expect(c[1]).toBeCloseTo(want[1], 5);
    });
  });
  it('maps content to the right place for any rotation and keystone', () => {
    const screen: [number, number][] = [[0, 0], [2000, 0], [2000, 1000], [0, 1000]];
    for (const rotation of [0, 90, 180, 270] as const) {
      for (const flipX of [false, true]) {
        // Projector raster lands keystoned on the left 60% of the screen, mounted with `rotation`.
        const land: [number, number][] = [[-40, -30], [1220, 20], [1180, 1040], [-20, 1010]];
        // The raster corner order turns with the mounting.
        const order = { 0: [0, 1, 2, 3], 90: [3, 0, 1, 2], 180: [2, 3, 0, 1], 270: [1, 2, 3, 0] }[rotation];
        let quad = order.map((k) => land[k]);
        if (flipX) quad = [quad[1], quad[0], quad[3], quad[2]];
        const rasterToCamera = quadH(quad);
        const o: any = { rotation, flipX, flipY: false };
        const r = alignOutput(o, rasterToCamera, screen as any)!;
        expect(r).toBeTruthy();
        const out: any = { ...o, warp: { corners: r.corners, grid: { cols: 2, rows: 2, offsets: [[0, 0], [0, 0], [0, 0], [0, 0]] } }, source: { type: 'screen', screen: 'D', view: r.view } };
        // A raster pixel must show the screen content found at the same place on the wall.
        for (const [rx, ry] of [[0.3, 0.4], [0.5, 0.5], [0.7, 0.2]]) {
          const cam = applyH(rasterToCamera, rx, ry);
          const want = [cam[0] / 2000, cam[1] / 1000];
          const got = rasterToContent(out, rx, ry);
          if (!got) continue; // outside the lit view
          expect(Math.abs(got[0] - want[0])).toBeLessThan(1e-6);
          expect(Math.abs(got[1] - want[1])).toBeLessThan(1e-6);
        }
      }
    }
  });
});
