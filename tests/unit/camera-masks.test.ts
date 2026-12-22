import { describe, expect, it } from 'vitest';
import { chooseStripe, Decoder, graySequence, gridFor, measureNodes, simRigFor, toGrey, type SlPattern, type V2 } from '../../src/engine/calib';
import { clean, grow, insidePolygon, objectOutlines, objectScore, outlines, packMaskMap, splitLevel, toRaster, unpackMaskMap, type LightPicture } from '../../src/engine/maskshape';
import { MaskDetector, simPicture } from '../../src/engine/livemask';

const pic = (w: number, h: number, f: (x: number, y: number) => boolean) => Uint8Array.from({ length: w * h }, (_, i) => (f(i % w, Math.floor(i / w)) ? 1 : 0));
const count = (a: ArrayLike<number>) => Array.from(a).reduce((s, x) => s + (x ? 1 : 0), 0);

describe('mask shapes', () => {
  it('grows and shrinks by a round brush, and drops specks and holes', () => {
    const dot = pic(41, 41, (x, y) => x === 20 && y === 20);
    const g = grow(dot, 41, 41, 10);
    expect(count(g)).toBeGreaterThan(300);
    expect(count(g)).toBeLessThan(330);
    expect(grow(g, 41, 41, -9.5)[20 * 41 + 20]).toBe(1);
    const p = pic(60, 40, (x, y) => (x >= 10 && x < 40 && y >= 10 && y < 30 && !(x === 20 && y === 20)) || (x === 50 && y === 5));
    const c = clean(p, 60, 40, 5);
    expect(count(c)).toBe(600);
    expect(c[20 * 60 + 20]).toBe(1);
  });

  it('outlines shapes with holes, and shapes that touch the border', () => {
    const ring = pic(200, 100, (x, y) => { const d = Math.hypot(x + 0.5 - 60, y + 0.5 - 50); return (d < 30 && d > 12) || x >= 180; });
    const o = outlines(ring, 200, 100);
    expect(o.map((x) => x.hole).sort()).toEqual([false, false, true]);
    const outer = o.find((x) => !x.hole && insidePolygon(x.points, 0.3, 0.5))!, hole = o.find((x) => x.hole)!;
    for (const [x, y] of outer.points) expect(Math.abs(Math.hypot(x * 200 - 60, y * 100 - 50) - 30)).toBeLessThan(1.6);
    for (const [x, y] of hole.points) expect(Math.abs(Math.hypot(x * 200 - 60, y * 100 - 50) - 12)).toBeLessThan(1.6);
    const bar = o.find((x) => !x.hole && x !== outer)!;
    expect(Math.max(...bar.points.map((p) => p[0]))).toBeGreaterThan(0.99);
    expect(bar.points.length).toBeLessThan(12);
  });

  it('splits levels in the middle of the gap between two groups', () => {
    const v = Float32Array.from({ length: 1000 }, (_, i) => (i % 10 === 0 ? NaN : i < 800 ? 0.1 : 0.7));
    expect(splitLevel(v)).toBeGreaterThan(0.3);
    expect(splitLevel(v)).toBeLessThan(0.5);
  });
});

describe('objects found by a camera (simulated rig)', () => {
  const res: V2 = [1280, 800], cam = simRigFor([{ id: 'p', res }], 640, 360);
  const box: V2[] = [[260, 130], [360, 130], [360, 210], [260, 210]];
  const shot = (p: SlPattern) => cam.frame(new Map([['p', p]]));
  const light = (): LightPicture => {
    const b = shot({ kind: 'black' }), w = shot({ kind: 'white' });
    const rgb = new Float32Array(cam.w * cam.h * 3);
    for (let i = 0; i < cam.w * cam.h; i++) for (let c = 0; c < 3; c++) rgb[i * 3 + c] = Math.max(0, w[i * 4 + c] - b[i * 4 + c]);
    return { w: cam.w, h: cam.h, rgb };
  };
  const measure = () => {
    const dec = new Decoder(cam.w, cam.h);
    dec.black = toGrey(shot({ kind: 'black' }));
    dec.white = toGrey(shot({ kind: 'white' }));
    const stripe = chooseStripe(Math.sqrt(dec.lit().count / (res[0] * res[1])));
    for (const { axis, bit } of graySequence(res, stripe)) dec.pair(axis, bit, toGrey(shot({ kind: 'gray', axis, bit, stripe })), toGrey(shot({ kind: 'gray', axis, bit, stripe, inv: true })));
    const g = gridFor(res, 8);
    return { g, nodes: measureNodes(dec.decode(stripe, res), cam.w, g) };
  };
  cam.objects = { outlines: [], wall: 0.35 };
  const empty = light();
  cam.objects = { outlines: [box], wall: 0.35 };
  const now = light(), { g, nodes } = measure();
  // Where the box really is on the projector's picture.
  const real = (x: number, y: number) => { const [cx, cy] = cam.toCamera(cam.projectors[0], x * res[0], y * res[1]); return insidePolygon(box, cx, cy); };

  for (const method of ['compare', 'bright'] as const)
    it(`outlines the object on the projector's picture (${method})`, () => {
      const r = toRaster(objectScore(now, empty, method), cam.w, cam.h, nodes, g, 640);
      const o = objectOutlines(r, { threshold: splitLevel(r.v), grow: 0, smallest: 0.001, fill: 0.001 });
      expect(o).toHaveLength(1);
      let both = 0, any = 0;
      for (let y = 0; y < 200; y++) for (let x = 0; x < 320; x++) {
        const a = insidePolygon(o[0].points, (x + 0.5) / 320, (y + 0.5) / 200), b = real((x + 0.5) / 320, (y + 0.5) / 200);
        if (a || b) any++;
        if (a && b) both++;
      }
      expect(both / any).toBeGreaterThan(0.95);
    });

  it('refuses to compare with a picture of another size', () => {
    expect(() => objectScore(now, { w: 2, h: 2, rgb: new Float32Array(12) }, 'compare')).toThrow(/empty scene/);
  });

  it('packs the projector → camera map for the site profile', () => {
    const m = packMaskMap(nodes, g, cam.w, cam.h);
    expect(m.uv.length).toBeLessThan(16000);
    const u = unpackMaskMap(m)!;
    let worst = 0, seen = 0;
    for (let j = 0; j < m.rows; j++) for (let i = 0; i < m.cols; i++) {
      const k = (j * m.cols + i) * 4;
      if (!u[k + 2]) continue;
      seen++;
      const [x, y] = cam.toCamera(cam.projectors[0], (i / (m.cols - 1)) * res[0], (j / (m.rows - 1)) * res[1]);
      worst = Math.max(worst, Math.hypot(u[k] * cam.w - x, u[k + 1] * cam.h - y));
    }
    expect(seen / (m.cols * m.rows)).toBeGreaterThan(0.97);
    expect(worst).toBeLessThan(4);
    expect(unpackMaskMap({ ...m, uv: 'AAAA' })).toBeNull();
  });
});

describe('live mask detector', () => {
  const W = 160, H = 90, S = { detect: 'new', threshold: 0.12, grow: 0, feather: 0, smallest: 0.004, hold: 0, learn: 0 } as const;
  const wall = (level: number, person?: number, by = 220) => {
    const d = new Uint8ClampedArray(W * H * 4);
    for (let i = 0; i < W * H; i++) {
      const x = i % W, y = Math.floor(i / W), v = person !== undefined && Math.abs(x - person) < 12 && y > 20 ? by : level + (x % 5);
      d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = v;
      d[i * 4 + 3] = 255;
    }
    return d;
  };
  const at = (m: Float32Array, x: number, y = 60) => m[y * W + x];

  it('finds what is new, and not a change of the room light', () => {
    const d = new MaskDetector(W, H);
    d.step(wall(80), S, 0);
    const a = d.step(wall(80, 50), S, 0.03);
    expect(at(a, 50)).toBeGreaterThan(0.95);
    expect(at(a, 120)).toBe(0);
    // The camera's exposure went up by a quarter: still nothing there.
    expect(Math.max(...d.step(wall(100), S, 0.03))).toBe(0);
  });

  it('learns slow changes of the empty scene, but not somebody standing there', () => {
    const d = new MaskDetector(W, H), L = { ...S, learn: 2 };
    d.step(wall(80), L, 0);
    let m = d.out;
    for (let i = 0; i < 200; i++) m = d.step(wall(80, 50), L, 0.1);
    expect(at(m, 50)).toBeGreaterThan(0.95);
    expect(at(d.step(wall(80), L, 0.1), 50)).toBe(0);
  });

  it('fades after somebody left, and leaves out small things', () => {
    const d = new MaskDetector(W, H), F = { ...S, hold: 1000 };
    d.step(wall(80), F, 0);
    d.step(wall(80, 50), F, 0.05);
    expect(at(d.step(wall(80), F, 0.4), 50)).toBeCloseTo(0.6, 1);
    expect(at(d.step(wall(80), F, 0.7), 50)).toBe(0);
    expect(Math.max(...new MaskDetector(W, H).step(wall(80, 50), { ...S, detect: 'bright', threshold: 0.6, smallest: 0.5 }, 0))).toBe(0);
  });

  it('finds bright and dark things, and the simulated visitor', () => {
    const b = new MaskDetector(W, H).step(wall(40, 100), { ...S, detect: 'bright', threshold: 0.6 }, 0);
    expect([at(b, 100) > 0.95, at(b, 20)]).toEqual([true, 0]);
    const k = new MaskDetector(W, H).step(wall(200, 100, 10), { ...S, detect: 'dark', threshold: 0.3 }, 0);
    expect([at(k, 100) > 0.95, at(k, 20)]).toEqual([true, 0]);
    (globalThis as any).__oexSimVisitor = 0.25;
    const v = new MaskDetector(320, 180).step(simPicture(1, 320, 180), { ...S, detect: 'bright' as const, threshold: 0.5 }, 0);
    delete (globalThis as any).__oexSimVisitor;
    expect(v[100 * 320 + 80]).toBeGreaterThan(0.95);
    expect(v[100 * 320 + 200]).toBe(0);
  });
});
