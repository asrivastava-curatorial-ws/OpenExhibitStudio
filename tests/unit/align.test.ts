// Camera alignment from end to end, with a simulated camera: the projector's marker pattern is
// photographed through a known perspective, the markers are detected (js-aruco2) and the solver
// must recover the projector-to-camera mapping and a warp that puts content where it belongs.

import { describe, expect, it } from 'vitest';
import { alignmentLayout, markerBits, detectMarkers, ALIGN_MARKER } from '../../src/engine/markers';
import { applyH, fitHomography, invert3, squareToQuad, alignOutput, rasterToContent, type Mat3 } from '../../src/engine/math';
import type { Vec2 } from '../../src/shared/model';

const RW = 1920, RH = 1080; // projector raster
const CW = 1280, CH = 720; // camera

/** The alignment pattern as grey levels (what the projector shows). */
function rasterPattern(): Uint8Array {
  const img = new Uint8Array(RW * RH);
  const size = ALIGN_MARKER * RH;
  for (const m of alignmentLayout()) {
    const bits = markerBits(m.id);
    const n = bits.length + 2;
    const cell = size / n;
    const x0 = m.x * RW - size / 2, y0 = m.y * RH - size / 2;
    for (let y = Math.floor(y0 - cell * 1.5); y < y0 + size + cell * 1.5; y++) {
      for (let x = Math.floor(x0 - cell * 1.5); x < x0 + size + cell * 1.5; x++) {
        if (x < 0 || y < 0 || x >= RW || y >= RH) continue;
        const cx = Math.floor((x - x0) / cell), cy = Math.floor((y - y0) / cell);
        let white = true; // quiet zone
        if (cx >= 0 && cy >= 0 && cx < n && cy < n) white = cx > 0 && cy > 0 && cx < n - 1 && cy < n - 1 && bits[cy - 1][cx - 1];
        img[y * RW + x] = white ? 235 : 20;
      }
    }
  }
  return img;
}

/** Photograph the raster through `rasterToCamera` (normalised raster → camera pixels). */
function photograph(raster: Uint8Array, rasterToCamera: Mat3): { width: number; height: number; data: Uint8ClampedArray } {
  const inv = invert3(rasterToCamera);
  const data = new Uint8ClampedArray(CW * CH * 4);
  for (let y = 0; y < CH; y++) {
    for (let x = 0; x < CW; x++) {
      const [u, v] = applyH(inv, x + 0.5, y + 0.5);
      let g = 12; // dark room
      if (u >= 0 && v >= 0 && u < 1 && v < 1) g = raster[Math.floor(v * RH) * RW + Math.floor(u * RW)] * 0.8 + 10;
      const i = (y * CW + x) * 4;
      data[i] = data[i + 1] = data[i + 2] = g;
      data[i + 3] = 255;
    }
  }
  return { width: CW, height: CH, data };
}

describe('camera alignment with a simulated camera', () => {
  const truth = squareToQuad([[260, 120], [1060, 170], [1030, 610], [290, 580]] as any);
  const raster = rasterPattern();
  const photo = photograph(raster, truth);

  it('detects the projected markers', () => {
    const found = detectMarkers(photo as any);
    const ids = new Set(found.map((m) => m.id));
    expect(ids.size).toBeGreaterThanOrEqual(16);
    expect([...ids].every((id) => id < 20)).toBe(true);
  });

  it('recovers the projector-to-camera mapping and aligns the content', () => {
    const layout = alignmentLayout();
    const found = detectMarkers(photo as any).filter((m) => m.id < layout.length);
    const H = fitHomography(found.map((m) => [layout[m.id].x, layout[m.id].y] as Vec2), found.map((m) => m.center as Vec2))!;
    expect(H).toBeTruthy();
    for (const [u, v] of [[0, 0], [1, 0], [1, 1], [0, 1], [0.5, 0.5]]) {
      const a = applyH(H, u, v), b = applyH(truth, u, v);
      expect(Math.hypot(a[0] - b[0], a[1] - b[1])).toBeLessThan(2.5);
    }
    // A screen that the projector overfills a little on every side.
    const screen: [Vec2, Vec2, Vec2, Vec2] = [[300, 160], [1020, 200], [1000, 580], [320, 560]];
    const r = alignOutput({ rotation: 0, flipX: false, flipY: false }, H, screen)!;
    expect(r.view[0]).toBeCloseTo(0, 2);
    expect(r.view[2]).toBeCloseTo(1, 2);
    const out: any = { rotation: 0, flipX: false, flipY: false, warp: { corners: r.corners, grid: { cols: 2, rows: 2, offsets: [[0, 0], [0, 0], [0, 0], [0, 0]] } }, source: { type: 'screen', screen: 'D', view: r.view } };
    const camToScreen = invert3(squareToQuad(screen as any));
    for (const [rx, ry] of [[0.3, 0.4], [0.5, 0.5], [0.62, 0.71]]) {
      const cam = applyH(truth, rx, ry);
      const want = applyH(camToScreen, cam[0], cam[1]);
      const got = rasterToContent(out, rx, ry)!;
      expect(got).toBeTruthy();
      expect(Math.abs(got[0] - want[0])).toBeLessThan(0.004);
      expect(Math.abs(got[1] - want[1])).toBeLessThan(0.004);
    }
  });
});
