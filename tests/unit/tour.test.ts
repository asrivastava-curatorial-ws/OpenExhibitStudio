import { describe, expect, it } from 'vitest';
import { TourScene, angleBetween, dirOf, panTiltOf, wrap180 } from '../../src/engine/tour/scene';
import { TourPlayer, defaultTour, skinPreset } from '../../src/engine/tour/player';
import type { Tour, TourNode } from '../../src/shared/model';
import { FACES, cubeToEquirect, faceOf, type Face, type FacePixels } from '../../src/engine/tour/cube';

const host = { source: () => null, url: () => null, asset: () => undefined, audible: () => false };

function tour(): Tour {
  const t = defaultTour('Test', 'T1');
  const node = (id: string, north = 0): TourNode => ({ id, title: id, asset: '', view: { pan: 0, tilt: 0, fov: 70 }, north, hotspots: [] });
  t.nodes = [node('A'), node('B', 90), node('C')];
  t.start = 'A';
  t.transition = { kind: 'cross', duration: 1 };
  t.autorotate = { speed: 0, delay: 10, tour: false, dwell: 20 };
  return t;
}

describe('tour geometry', () => {
  it('turns directions into pan and tilt and back', () => {
    for (const [pan, tilt] of [[0, 0], [90, 0], [-135, 30], [179, -60], [45, 89]]) {
      const [p, t] = panTiltOf(dirOf(pan, tilt));
      expect(wrap180(p - pan)).toBeCloseTo(0, 6);
      expect(t).toBeCloseTo(tilt, 6);
    }
    expect(dirOf(0, 90).y).toBeCloseTo(1, 9);
    expect(angleBetween([10, 0], [100, 0])).toBeCloseTo(90, 6);
    expect(wrap180(270)).toBe(-90);
  });

  it('projects directions on the view and back', () => {
    const sc = new TourScene(() => null);
    sc.aim({ pan: 30, tilt: 10, fov: 70 }, 1600, 900);
    const mid = sc.project(30, 10, 1600, 900)!;
    expect(mid[0]).toBeCloseTo(800, 3);
    expect(mid[1]).toBeCloseTo(450, 3);
    // Right of the middle is a bigger pan; above is a bigger tilt.
    const right = sc.project(40, 10, 1600, 900)!;
    expect(right[0]).toBeGreaterThan(800);
    const up = sc.project(30, 20, 1600, 900)!;
    expect(up[1]).toBeLessThan(450);
    expect(sc.project(210, -10, 1600, 900)).toBeNull();
    for (const [x, y] of [[100, 80], [1500, 820], [800, 450]]) {
      const [pan, tilt] = sc.unproject(x, y, 1600, 900);
      const q = sc.project(pan, tilt, 1600, 900)!;
      expect(q[0]).toBeCloseTo(x, 2);
      expect(q[1]).toBeCloseTo(y, 2);
    }
  });
});

describe('tour projections', () => {
  it('maps directions to the screen and back for each projection', () => {
    const sc = new TourScene(() => null);
    for (const proj of ['rectilinear', 'stereographic', 'fisheye'] as const) {
      // (Corners of a fisheye wider than the picture circle show nothing.)
      const fov = proj === 'rectilinear' ? 90 : proj === 'fisheye' ? 160 : 220;
      sc.aim({ pan: -40, tilt: -30, fov }, 1280, 720, proj);
      const mid = sc.project(-40, -30, 1280, 720)!;
      expect(mid[0]).toBeCloseTo(640, 3);
      expect(mid[1]).toBeCloseTo(360, 3);
      for (const [x, y] of [[50, 40], [1200, 700], [700, 300]]) {
        const [pan, tilt] = sc.unproject(x, y, 1280, 720);
        const q = sc.project(pan, tilt, 1280, 720)!;
        expect(q[0]).toBeCloseTo(x, 2);
        expect(q[1]).toBeCloseTo(y, 2);
      }
    }
    // A little planet shows what is behind (the normal view does not).
    sc.aim({ pan: 0, tilt: -89.5, fov: 260 }, 1280, 720, 'stereographic');
    expect(sc.project(0, 30, 1280, 720)).not.toBeNull();
    sc.aim({ pan: 0, tilt: -89.5, fov: 90 }, 1280, 720, 'rectilinear');
    expect(sc.project(0, 30, 1280, 720)).toBeNull();
  });
});

describe('tour player', () => {
  it('starts at the start and moves with the skin buttons', () => {
    const p = new TourPlayer(tour(), host, { skin: true });
    expect(p.node.id).toBe('A');
    p.skinAction('next');
    expect(p.node.id).toBe('B');
    p.skinAction('prev');
    p.skinAction('prev');
    expect(p.node.id).toBe('C');
    p.skinAction('home');
    expect(p.node.id).toBe('A');
    p.dispose();
  });

  it('keeps the heading by north between places', () => {
    const p = new TourPlayer(tour(), host);
    p.view = { pan: 30, tilt: 5, fov: 60 };
    p.go('B', 'keep', true);
    expect(p.view.pan).toBeCloseTo(120, 6);
    expect(p.view.tilt).toBe(5);
    p.go('A', undefined, true);
    expect(p.view).toEqual({ pan: 0, tilt: 0, fov: 70 });
    p.dispose();
  });

  it('finishes transitions and arrives at the place’s view', () => {
    const t = tour();
    t.nodes[1].view = { pan: 45, tilt: 0, fov: 80 };
    const p = new TourPlayer(t, host);
    p.press({ id: 'h', kind: 'point', title: 'B', pan: 20, tilt: 0, action: { type: 'node', node: 'B' } });
    expect(p.node.id).toBe('B');
    p.update(performance.now() + 5000);
    expect(p.view.pan).toBeCloseTo(45, 6);
    expect(p.view.fov).toBeCloseTo(80, 6);
    p.dispose();
  });

  it('turns and tours by itself when nobody is there', () => {
    const t = tour();
    t.autorotate = { speed: 10, delay: 5, tour: true, dwell: 8 };
    const p = new TourPlayer(t, host);
    const t0 = performance.now();
    p.update(t0 + 6000);
    p.update(t0 + 6100);
    expect(p.view.pan).toBeGreaterThan(0.5);
    p.update(t0 + 9000);
    expect(p.node.id).toBe('B');
    p.dispose();
  });

  it('keeps the view inside the limits', () => {
    const t = tour();
    t.nodes[0].limits = { fovMin: 30, fovMax: 90, tiltMin: -20, tiltMax: 20, panMin: -40, panMax: 40 };
    const p = new TourPlayer(t, host);
    for (let i = 0; i < 20; i++) p.wheel(400);
    p.view.pan = 100;
    p.view.tilt = 60;
    p.update(performance.now());
    // The view is no taller than the picture (40°), its edges stay inside, and the middle is as far as it can go.
    expect(p.view.fov).toBeLessThanOrEqual(40);
    expect(p.view.tilt + p.view.fov / 2).toBeLessThanOrEqual(20.01);
    expect(p.view.pan).toBeGreaterThan(0);
    expect(p.view.pan + p.view.fov / 2).toBeLessThanOrEqual(40.01);
    // A full sphere can be looked at up to the zenith.
    const q = new TourPlayer(tour(), host);
    q.view.tilt = 95;
    q.update(performance.now());
    expect(q.view.tilt).toBeCloseTo(89.5, 6);
    q.dispose();
    p.dispose();
  });

  it('goes to a little planet and back, and unrolls one at the start', () => {
    const p = new TourPlayer(tour(), host);
    const t0 = performance.now();
    p.skinAction('projection');
    expect(p.proj).toBe('stereographic');
    p.update(t0 + 3000);
    expect(p.view.tilt).toBeLessThan(-89);
    expect(p.view.fov).toBeGreaterThan(200);
    p.skinAction('projection');
    p.update(performance.now() + 3000);
    expect(p.proj).toBe('rectilinear');
    expect(p.view.fov).toBeCloseTo(70, 6);
    p.dispose();
    const t = tour();
    t.intro = 'little-planet';
    const q = new TourPlayer(t, host);
    expect(q.proj).toBe('stereographic');
    expect(q.view.tilt).toBeLessThan(-89);
    // Waiting for the panorama: a touch skips it.
    q.wheel(1);
    expect(q.proj).toBe('rectilinear');
    q.dispose();
    const r = new TourPlayer(t, host, { intro: false });
    expect(r.proj).toBe('rectilinear');
    r.dispose();
  });

  it('has skin presets with the buttons they need', () => {
    expect(skinPreset('none')).toEqual([]);
    const kinds = skinPreset('thumbs').map((e) => e.kind);
    expect(kinds).toContain('thumbs');
    expect(kinds).toContain('map');
    expect(skinPreset('kiosk').some((e) => e.kind === 'button' && e.action === 'home')).toBe(true);
  });
});

describe('cube faces', () => {
  it('knows faces by their names', () => {
    expect(faceOf('room_f.jpg')).toBe('front');
    expect(faceOf('pano_r.png')).toBe('right');
    expect(faceOf('hall-back.jpg')).toBe('back');
    expect(faceOf('cube-up.jpg')).toBe('up');
    expect(faceOf('x_bottom.jpg')).toBe('down');
    expect(faceOf('tile_3.jpg')).toBe('left');
    expect(faceOf('picture.jpg')).toBeNull();
  });

  it('stitches six faces into a panorama the right way round', () => {
    const n = 16;
    const colors: Record<Face, [number, number, number]> = { front: [255, 0, 0], right: [0, 255, 0], back: [0, 0, 255], left: [255, 255, 0], up: [0, 0, 0], down: [255, 0, 255] };
    const faces = {} as Record<Face, FacePixels>;
    for (const f of FACES) {
      const data = new Uint8ClampedArray(n * n * 4);
      for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
        const o = (y * n + x) * 4;
        const c = colors[f];
        // The up face gets darker towards its top edge (away from the front).
        data.set(f === 'up' ? [0, Math.round((y / (n - 1)) * 255), 0, 255] : [c[0], c[1], c[2], 255], o);
      }
      faces[f] = { data, size: n };
    }
    const w = 64, h = 32;
    const px = cubeToEquirect(faces, w);
    const at = (pan: number, tilt: number) => {
      const i = Math.floor(((pan / 360) + 0.5) * w) % w, j = Math.floor((0.5 - tilt / 180) * h);
      return Array.from(px.slice((j * w + i) * 4, (j * w + i) * 4 + 3));
    };
    expect(at(0, 0)).toEqual([255, 0, 0]);
    expect(at(90, 0)).toEqual([0, 255, 0]);
    expect(at(-179, 0)).toEqual([0, 0, 255]);
    expect(at(-90, 0)).toEqual([255, 255, 0]);
    expect(at(0, -80)).toEqual([255, 0, 255]);
    // Looking up over the front sees the up face's lower part; over the back, its upper part.
    expect(at(0, 60)[1]).toBeGreaterThan(170);
    expect(at(180 - 1e-9, 60)[1]).toBeLessThan(85);
  });
});
