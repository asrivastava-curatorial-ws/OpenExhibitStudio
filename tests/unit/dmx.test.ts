import { describe, expect, it } from 'vitest';
import type { DmxOutput, FixtureType, Lighting } from '../../src/shared/model';
import { colorLevels, encodeDmx, fixtureChannels, nextFree, overlaps, patchInOrder, patchLabel, patchOf, readbackSize, renderOutput, samplePoints, universesOf, wireOrder } from '../../src/engine/live/dmx';

const strip = (n: number, extra: Partial<FixtureType> = {}): FixtureType => ({ id: 'T', name: 'Strip', cols: n, rows: 1, color: 'rgb', order: 'rows', start: 'tl', ...extra });

function output(fixtures: DmxOutput['fixtures'], extra: Partial<DmxOutput> = {}): DmxOutput {
  return { id: 'O', name: 'Out', on: true, protocol: 'artnet', host: '', source: { type: 'screen', screen: 'D' }, fps: 40, master: 1, gamma: 1, fixtures, ...extra };
}

describe('wiring', () => {
  it('orders rows, snakes and columns from any corner', () => {
    expect(wireOrder({ ...strip(3), rows: 2, order: 'snake' })).toEqual([[0, 0], [1, 0], [2, 0], [2, 1], [1, 1], [0, 1]]);
    expect(wireOrder({ ...strip(2), rows: 2, order: 'cols', start: 'bl' })).toEqual([[0, 1], [0, 0], [1, 1], [1, 0]]);
    expect(wireOrder({ ...strip(2), rows: 2, order: 'snake-cols', start: 'tr' })).toEqual([[1, 0], [1, 1], [0, 1], [0, 0]]);
    expect(wireOrder({ ...strip(3), start: 'tr' })).toEqual([[2, 0], [1, 0], [0, 0]]);
  });
});

describe('patching', () => {
  it('keeps pixels whole when a universe fills up', () => {
    const t = strip(200);
    expect(fixtureChannels(t)).toBe(600);
    const p = patchOf({ universe: 0, address: 1 }, t);
    expect(p.pixels[169]).toEqual({ u: 0, a: 508 });
    expect(p.pixels[170]).toEqual({ u: 1, a: 1 });
    expect(p.end).toEqual({ u: 1, a: 91 });
    expect(patchLabel(p, t)).toBe('0.1–0.510, 1.1–1.90');
  });
  it('places head and tail channels around the pixels', () => {
    const t = strip(1, { head: [{ name: 'Dimmer', role: 'dimmer', value: 255 }], tail: [{ name: 'Strobe', role: 'fixed', value: 0 }] });
    const p = patchOf({ universe: 2, address: 511 }, t);
    expect(p.head).toEqual([{ u: 2, a: 511 }]);
    expect(p.pixels).toEqual([{ u: 3, a: 1 }]);
    expect(p.tail).toEqual([{ u: 3, a: 4 }]);
    expect(p.end).toEqual({ u: 3, a: 5 });
  });
  it('patches lights one after another and finds shared channels', () => {
    const l: Lighting = { fixtures: [strip(100)], outputs: [] };
    const o = output([
      { id: 'a', name: 'A', type: 'T', universe: 0, address: 1, rect: [0, 0, 1, 0.1], rotation: 0 },
      { id: 'b', name: 'B', type: 'T', universe: 0, address: 100, rect: [0, 0.2, 1, 0.1], rotation: 0 },
    ]);
    expect(overlaps(o, l)).toEqual(['A and B share 0.100']);
    const fixed = patchInOrder(o, l);
    expect(fixed.map((f) => [f.universe, f.address])).toEqual([[0, 1], [0, 301]]);
    expect(overlaps({ ...o, fixtures: fixed }, l)).toEqual([]);
    // B's 100 pixels: 70 fit after 300 channels (301–510), the other 30 go on.
    expect(nextFree({ ...o, fixtures: fixed }, l)).toEqual({ u: 1, a: 91 });
    expect(universesOf({ ...o, fixtures: fixed }, l)).toEqual([0, 1]);
  });
});

describe('colours', () => {
  it('splits white and amber out of RGB', () => {
    expect(colorLevels(1, 1, 1, 'rgbw', [])).toEqual([0, 0, 0, 1]);
    expect(colorLevels(1, 0.5, 0, 'rgba', [])).toEqual([0, 0, 0, 1]);
    expect(colorLevels(0.2, 0.4, 0.6, 'grb', []).map((v) => Math.round(v * 10) / 10)).toEqual([0.4, 0.2, 0.6]);
    expect(colorLevels(1, 0, 0, 'cmy', [])).toEqual([0, 1, 1]);
    const [i] = colorLevels(1, 1, 1, 'i', []);
    expect(i).toBeCloseTo(1, 3);
  });
});

describe('rendering', () => {
  // A picture: left half red, right half blue.
  const pic = { w: 4, h: 2, data: new Uint8Array(4 * 2 * 4) };
  for (let y = 0; y < 2; y++) for (let x = 0; x < 4; x++) pic.data.set(x < 2 ? [255, 0, 0, 255] : [0, 0, 255, 255], (y * 4 + x) * 4);

  it('samples each pixel from its place on the picture', () => {
    const l: Lighting = { fixtures: [strip(2)], outputs: [] };
    const o = output([{ id: 'a', name: 'A', type: 'T', universe: 0, address: 1, rect: [0, 0, 1, 1], rotation: 0 }]);
    const u = new Map<number, Uint8Array>();
    renderOutput(o, l, pic, u);
    expect([...u.get(0)!.subarray(0, 6)]).toEqual([255, 0, 0, 0, 0, 255]);
    // Turned half a turn, the strip reads the picture backwards.
    renderOutput({ ...o, fixtures: [{ ...o.fixtures[0], rotation: 180 }] }, l, pic, u);
    expect([...u.get(0)!.subarray(0, 6)]).toEqual([0, 0, 255, 255, 0, 0]);
  });
  it('applies master, gamma, 16-bit and a dimmer channel', () => {
    const t = strip(1, { color: 'r', fine: true });
    const l: Lighting = { fixtures: [t, { ...strip(1, { head: [{ name: 'Dim', role: 'dimmer', value: 0 }] }), id: 'D' }], outputs: [] };
    const o = output([
      { id: 'a', name: 'A', type: 'T', universe: 1, address: 1, rect: [0, 0, 0.5, 1], rotation: 0 },
      { id: 'b', name: 'B', type: 'D', universe: 1, address: 10, rect: [0, 0, 0.5, 1], rotation: 0, dimmer: 0.5 },
    ], { master: 0.5, gamma: 2 });
    const u = new Map<number, Uint8Array>();
    renderOutput(o, l, pic, u);
    const b = u.get(1)!;
    // 0.5² of 65535 = 16384 (rounded): coarse 64, fine 0.
    expect([b[0], b[1]]).toEqual([64, 0]);
    // The dimmer channel carries 0.5 × 0.5; the colour goes out at full level.
    expect([b[9], b[10], b[11], b[12]]).toEqual([64, 255, 0, 0]);
  });
  it('reads back enough of the picture and encodes frames', () => {
    const l: Lighting = { fixtures: [strip(300)], outputs: [] };
    const o = output([{ id: 'a', name: 'A', type: 'T', universe: 0, address: 1, rect: [0, 0, 1, 0.1], rotation: 0 }]);
    expect(readbackSize(o, l, 16 / 9)).toEqual([600, 338]);
    const f = new Uint8Array(encodeDmx('O', new Map([[3, new Uint8Array(512).fill(7)]])));
    expect([...f.subarray(0, 8)]).toEqual([0x4f, 0x58, 0x44, 0x4d, 1, 0x4f, 1, 0]);
    expect([f[8], f[9], f[10], f[521]]).toEqual([3, 0, 7, 7]);
    expect(f.length).toBe(8 + 514);
    const { points } = samplePoints(o.fixtures[0], l.fixtures[0]);
    expect(points[0][0]).toBeCloseTo(0.5 / 300, 6);
    // On a 2:1 picture, a strip half the width long turned upright spans the whole height.
    const up = samplePoints({ ...o.fixtures[0], rect: [0.25, 0.45, 0.5, 0.1], rotation: 90 }, strip(2), 2);
    expect(up.points.map(([x, y]) => [Math.round(x * 1000) / 1000, Math.round(y * 1000) / 1000])).toEqual([[0.5, 0.25], [0.5, 0.75]]);
  });
});
