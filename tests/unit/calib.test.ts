import { describe, expect, it } from 'vitest';
import {
  simRig, Decoder, toGrey, chooseStripe, graySequence, gridFor, measureNodes, nodeAt, fitOutline, contentOfNodes, areaMapper, blendMaps,
  outputMap, packMap, unpackMap, colourGains, brightnessGains, OutlineArea, patternValue, grayToBinary, sample, type SlPattern, type SimCamera, type V2,
} from '../../src/engine/calib';

function capture(cam: SimCamera, id: string) {
  const shot = (p: SlPattern) => toGrey(cam.frame(new Map([[id, p]])));
  const dec = new Decoder(cam.w, cam.h);
  dec.black = shot({ kind: 'black' });
  dec.white = shot({ kind: 'white' });
  const p = cam.projectors.find((x) => x.id === id)!;
  const stripe = chooseStripe(Math.sqrt(dec.lit().count / (p.res[0] * p.res[1])));
  for (const { axis, bit } of graySequence(p.res, stripe)) dec.pair(axis, bit, shot({ kind: 'gray', axis, bit, stripe }), shot({ kind: 'gray', axis, bit, stripe, inv: true }));
  const rgb = ([[1, 0, 0], [0, 1, 0], [0, 0, 1]] as [number, number, number][]).map((c, i) => {
    const f = cam.frame(new Map([[id, { kind: 'color', color: c }]]));
    let s = 0, n = 0;
    for (let k = 0; k < dec.n; k++) if (dec.white![k] - dec.black![k] > 30) { s += f[k * 4 + i] - cam.o.ambient; n++; }
    return s / n;
  }) as [number, number, number];
  return { dec, stripe, rgb };
}

/** Bilinear interpolation of a per-node quantity at raster position (x, y). */
function atRaster(vals: Float32Array, stride: number, c: number, g: { cols: number; rows: number; res: V2 }, x: number, y: number): number {
  const gx = (x / g.res[0]) * (g.cols - 1), gy = (y / g.res[1]) * (g.rows - 1);
  const i = Math.min(Math.floor(gx), g.cols - 2), j = Math.min(Math.floor(gy), g.rows - 2), ax = gx - i, ay = gy - j;
  const v = (ii: number, jj: number) => vals[(jj * g.cols + ii) * stride + c];
  return v(i, j) * (1 - ax) * (1 - ay) + v(i + 1, j) * ax * (1 - ay) + v(i, j + 1) * (1 - ax) * ay + v(i + 1, j + 1) * ax * ay;
}

describe('projector calibration (simulated camera)', () => {
  const cam = simRig(2, [1280, 800], 640, 360);
  const caps = cam.projectors.map((p) => ({ p, ...capture(cam, p.id) }));

  it('decodes which projector pixel lights each camera pixel', () => {
    for (const { p, dec, stripe } of caps) {
      const k = cam.projectors.indexOf(p);
      const d = dec.decode(stripe, p.res);
      expect(d.count).toBeGreaterThan(20000);
      let bad = 0;
      for (let i = 0; i < d.px.length; i += 7) {
        if (d.px[i] !== d.px[i]) continue;
        const t = cam.fromCamera(k, (i % cam.w) + 0.5, Math.floor(i / cam.w) + 0.5);
        if (!t || Math.abs(t[0] - d.px[i]) > stripe || Math.abs(t[1] - d.py[i]) > stripe) bad++;
      }
      expect(bad / (d.count / 7)).toBeLessThan(0.01);
    }
    expect(grayToBinary(0b1011)).toBe(0b1101);
    expect(patternValue({ kind: 'gray', axis: 0, bit: 0, stripe: 4 }, 4, 0)).toBe(1);
  });

  const grids = caps.map(({ p, dec, stripe }) => {
    const g = gridFor(p.res, 32);
    return { p, g, cam: measureNodes(dec.decode(stripe, p.res), cam.w, g) };
  });

  it('measures where every grid node lands in the camera picture', () => {
    for (const { p, g, cam: xy } of grids) {
      let s = 0, n = 0, worst = 0;
      for (let j = 0; j < g.rows; j++)
        for (let i = 0; i < g.cols; i++) {
          const k = (j * g.cols + i) * 2;
          if (xy[k] !== xy[k]) continue;
          const [x, y] = nodeAt(g, i, j);
          const t = cam.toCamera(p, Math.min(x, p.res[0] - 0.5), Math.min(y, p.res[1] - 0.5));
          const e = Math.hypot(t[0] - xy[k], t[1] - xy[k + 1]);
          s += e * e; n++; worst = Math.max(worst, e);
        }
      expect(n).toBeGreaterThan(0.9 * g.cols * g.rows);
      expect(Math.sqrt(s / n)).toBeLessThan(0.5);
      expect(worst).toBeLessThan(2.5);
    }
  });

  const area = fitOutline(grids.map((x) => x.cam), 0.04);
  const mapper = areaMapper(area);
  const maps = grids.map(({ p, g, cam: xy }) => ({ id: p.id, group: '', grid: g, uv: contentOfNodes(xy, area, mapper) }));
  const blends = blendMaps(maps, { aspect: 2, wrap: false, curve: 2 });

  it('gives every projector pixel the content position the camera sees there', () => {
    for (const [k, m] of maps.entries()) {
      const p = cam.projectors[k];
      let s = 0, n = 0;
      for (let t = 0; t < 400; t++) {
        const x = 40 + ((t * 37) % 1200), y = 30 + ((t * 53) % 740);
        const [u0, v0] = mapper(...cam.toCamera(p, x, y));
        const u = atRaster(m.uv, 2, 0, m.grid, x, y), v = atRaster(m.uv, 2, 1, m.grid, x, y);
        s += ((u - u0) * 540) ** 2 + ((v - v0) * 270) ** 2;
        n++;
      }
      expect(Math.sqrt(s / n)).toBeLessThan(0.6); // in camera pixels across the content
    }
  });

  it('blends overlaps so the light adds up to one', () => {
    let checked = 0;
    for (let t = 0; t < 2000; t++) {
      const cx = 100 + ((t * 7919) % 440), cy = 90 + ((t * 104729) % 160);
      const a = cam.fromCamera(0, cx, cy), b = cam.fromCamera(1, cx, cy);
      const [u, v] = mapper(cx, cy);
      if (u < 0.02 || u > 0.98 || v < 0.02 || v > 0.98) continue;
      const wa = a ? atRaster(blends.get('sim1')!.alpha, 1, 0, maps[0].grid, a[0], a[1]) : 0;
      const wb = b ? atRaster(blends.get('sim2')!.alpha, 1, 0, maps[1].grid, b[0], b[1]) : 0;
      if (!a && !b) continue;
      // Near a projector's own edge the grid cell straddles it; skip the first cell there.
      if ((a && (a[0] < 64 || a[0] > 1216 || a[1] < 64 || a[1] > 736)) || (b && (b[0] < 64 || b[0] > 1216 || b[1] < 64 || b[1] > 736))) continue;
      expect(Math.abs(wa + wb - 1)).toBeLessThan(0.06);
      checked++;
    }
    expect(checked).toBeGreaterThan(300);
    const overlap = [...blends.get('sim1')!.deficit].filter((d) => d > 0.5).length;
    expect(overlap).toBeGreaterThan(10);
  });

  it('matches colour and brightness between projectors, and keeps maps', () => {
    const rgb = new Map(caps.map((c) => [c.p.id, c.rgb] as [string, [number, number, number]]));
    const gains = colourGains(rgb);
    const after = (id: string) => rgb.get(id)!.map((x, i) => x * gains.get(id)![i]);
    const [a1, a2] = [after('sim1'), after('sim2')];
    expect(a1[0] / a1[2]).toBeCloseTo(a2[0] / a2[2], 2); // same white point
    expect(a1[1] / a1[2]).toBeCloseTo(a2[1] / a2[2], 2);
    expect(Math.max(...gains.get('sim1')!)).toBeCloseTo(1, 3); // no channel needlessly dimmed
    const light = new Map(grids.map(({ p, g, cam: xy }) => {
      const c = caps.find((x) => x.p === p)!;
      const L = new Float32Array(g.cols * g.rows);
      for (let n = 0; n < L.length; n++) if (xy[n * 2] === xy[n * 2]) L[n] = sample(c.dec.white!, cam.w, cam.h, xy[n * 2], xy[n * 2 + 1]) - cam.o.ambient;
      return [p.id, L] as [string, Float32Array];
    }));
    const bg = brightnessGains(maps, light, { even: 0, match: true });
    const median = (a: Float32Array) => [...a].filter((x) => x < 1).sort()[Math.floor(a.length / 2)] ?? 1;
    expect(Math.max(...bg.get('sim2')!)).toBeCloseTo(1, 2); // the dimmer one stays
    expect(median(bg.get('sim1')!)).toBeLessThan(0.97);
    const om = outputMap(maps[0], blends.get('sim1'), bg.get('sim1'), false);
    const back = unpackMap(JSON.parse(JSON.stringify(packMap(om))))!;
    expect(back.cols).toBe(om.cols);
    expect([...back.uv].every((x) => x === x)).toBe(true);
    expect(back.w[4 * 10]).toBeCloseTo(om.w[4 * 10], 6);
  });

  it('maps outlines with curved edges both ways, and domes', () => {
    const o = new OutlineArea({ kind: 'outline', corners: [[100, 80], [520, 60], [540, 300], [90, 290]], edges: [[[310, 40]], [], [[300, 330]], []] });
    for (const [u, v] of [[0.1, 0.1], [0.5, 0.5], [0.9, 0.3], [0.33, 0.95]] as V2[]) {
      const c = o.toCamera(u, v);
      const [u2, v2] = o.toContent(c[0], c[1]);
      expect(Math.abs(u2 - u) + Math.abs(v2 - v)).toBeLessThan(0.005);
    }
    expect(o.toCamera(0.5, 0)[1]).toBeLessThan(55); // the top bends up through its extra point
    const dome = areaMapper({ kind: 'dome', center: [320, 180], radius: 150, rotation: 0 });
    expect(dome(320, 180)).toEqual([0.5, 0.5]);
    expect(dome(470, 180)[0]).toBeCloseTo(1, 6);
    const ring = areaMapper({ kind: 'ring', center: [320, 180], inner: 60, outer: 160, start: 0, arc: 360 });
    const [ru, rv] = ring(320, 290);
    expect(ru).toBeCloseTo(0.25, 3);
    expect(rv).toBeCloseTo(0.5, 3);
  });
});

describe('projector pose from picked points', () => {
  it('finds position, aim, throw and lens shift again', async () => {
    const THREE = await import('three');
    const { projectorCamera } = await import('../../src/engine/surfaces');
    const { solvePose } = await import('../../src/engine/calib');
    const res: [number, number] = [1920, 1080];
    const truth = { position: [3, 2.2, 5] as [number, number, number], target: [0, 1, 0] as [number, number, number], up: [0, 1, 0] as [number, number, number], throw: 1.4, shift: [0.05, 0.12] as [number, number] };
    const cam = projectorCamera(truth, res[0] / res[1]);
    const vp = new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    const pairs = [[-0.6, 0.4, -0.3], [0.7, 0.5, 0.2], [0.1, 1.8, -0.5], [-0.4, 1.3, 0.6], [0.6, 1.6, 0.5], [0, 0.9, 0], [-0.7, 1.9, 0.1], [0.4, 0.3, -0.6]].map((w) => {
      const v = new THREE.Vector4(w[0], w[1], w[2], 1).applyMatrix4(vp);
      const px: [number, number] = [((v.x / v.w + 1) / 2) * res[0], ((1 - v.y / v.w) / 2) * res[1]];
      return { world: w as [number, number, number], px };
    });
    const r = solvePose(pairs, res)!;
    expect(r.rms).toBeLessThan(0.01);
    const p = r.projector;
    p.position.forEach((x, i) => expect(x).toBeCloseTo(truth.position[i], 4));
    expect(p.throw).toBeCloseTo(truth.throw, 4);
    expect(p.shift[0]).toBeCloseTo(truth.shift[0], 4);
    expect(p.shift[1]).toBeCloseTo(truth.shift[1], 4);
    // Same aim: the solved projector shows the points where they were picked.
    const cam2 = projectorCamera(p, res[0] / res[1]);
    const vp2 = new THREE.Matrix4().multiplyMatrices(cam2.projectionMatrix, cam2.matrixWorldInverse);
    for (const q of pairs) {
      const v = new THREE.Vector4(...q.world, 1).applyMatrix4(vp2);
      expect(((v.x / v.w + 1) / 2) * res[0]).toBeCloseTo(q.px[0], 2);
      expect(((1 - v.y / v.w) / 2) * res[1]).toBeCloseTo(q.px[1], 2);
    }
  });
});
