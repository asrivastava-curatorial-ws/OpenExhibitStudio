// The physics sandbox: falling and resting, hinges with motors, springs, water, lasers bending in glass, what the
// sketch tool recognises, cutting shapes, and scripts.
import { describe, expect, it } from 'vitest';
import { SandboxSim, defaultSandbox } from '../../src/engine/sandbox/sim';
import { traceLaser } from '../../src/engine/sandbox/optics';
import { area, convexPieces, cutOutline, recognize, type P } from '../../src/engine/sandbox/geom';
import type { SbObject } from '../../src/shared/model';

const box = (id: string, x: number, y: number, w = 1, h = 1, extra: Partial<SbObject> = {}): SbObject => ({ id, kind: 'box', x, y, angle: 0, w, h, density: 2, friction: 0.5, restitution: 0, color: '#ffffff', ...extra });
const run = (sim: SandboxSim, seconds: number) => {
  sim.start();
  for (let t = 0; t < seconds * 60; t++) sim.step(1 / 60);
};

describe('sandbox physics', () => {
  it('drops a box onto the ground, where it rests', () => {
    const s = defaultSandbox('t', 'SB');
    s.objects.push(box('B', 0, 5));
    const sim = new SandboxSim(s);
    run(sim, 3);
    const b = sim.objects().find((o) => o.id === 'B')!;
    expect(b.y).toBeCloseTo(0.5, 1);
    expect(Math.abs(b.vy ?? 0)).toBeLessThan(0.05);
  });

  it('turns a wheel on a motor axle and pulls a weight up on a spring', () => {
    const s = defaultSandbox('t', 'SB');
    s.objects.push({ id: 'W', kind: 'circle', x: 0, y: 3, angle: 0, radius: 0.5, density: 1, friction: 0.5, restitution: 0, color: '#fff' });
    s.joints.push({ id: 'H', kind: 'hinge', a: 'W', b: '', pa: [0, 0], pb: [0, 3], motor: true, speed: 60, torque: 500 });
    s.objects.push(box('M', 3, 2, 0.4, 0.4));
    s.joints.push({ id: 'S', kind: 'spring', a: 'M', b: '', pa: [0, 0], pb: [3, 6], k: 200, damping: 0.5, length: 1 });
    const sim = new SandboxSim(s);
    run(sim, 2);
    const w = sim.objects().find((o) => o.id === 'W')!;
    expect(w.x).toBeCloseTo(0, 2);
    expect(w.y).toBeCloseTo(3, 2);
    // 60 rev/min = 2π rad/s.
    expect(w.spin).toBeCloseTo(2 * Math.PI, 1);
    const m = sim.objects().find((o) => o.id === 'M')!;
    // Hangs about a metre below the spring's top, a little more for its weight.
    expect(m.y).toBeGreaterThan(4.5);
    expect(m.y).toBeLessThan(5.1);
  });

  it('pours water that settles in a cup and floats wood but not steel', () => {
    const s = defaultSandbox('t', 'SB');
    s.world.waterSize = 0.1;
    // A cup: floor and two walls, glued.
    s.objects.push(box('F', 0, 0.1, 2.4, 0.2, { fixed: true }), box('L', -1.1, 1.2, 0.2, 2.4, { fixed: true }), box('R', 1.1, 1.2, 0.2, 2.4, { fixed: true }));
    const parts: number[] = [];
    for (let y = 0.3; y < 1.5; y += 0.1) for (let x = -0.9; x <= 0.9; x += 0.1) parts.push(x, y, 0, 0);
    s.objects.push({ id: 'Wa', kind: 'water', x: 0, y: 0, angle: 0, density: 1, friction: 0, restitution: 0, color: '#36f', particles: parts });
    s.objects.push(box('Wood', -0.4, 2.2, 0.4, 0.2, { density: 0.5 }), box('Steel', 0.4, 2.2, 0.3, 0.3, { density: 7.8 }));
    const sim = new SandboxSim(s);
    run(sim, 4);
    const objs = sim.objects();
    const water = objs.find((o) => o.id === 'Wa')!.particles!;
    // The water level: most particles are below it (some may rest on the wood).
    const ys: number[] = [];
    for (let i = 1; i < water.length; i += 4) ys.push(water[i]);
    ys.sort((a, b) => a - b);
    const level = ys[Math.floor(ys.length * 0.85)];
    const wood = objs.find((o) => o.id === 'Wood')!, steel = objs.find((o) => o.id === 'Steel')!;
    expect(water.length / 4).toBe(parts.length / 4);
    expect(level).toBeGreaterThan(0.9);
    expect(wood.y).toBeGreaterThan(level - 0.2);
    expect(steel.y).toBeLessThan(0.6);
  });

  it('runs scripts: onCollide counts touches, postStep can spawn things', () => {
    const s = defaultSandbox('t', 'SB');
    s.objects.push(box('B', 0, 2, 1, 1, { restitution: 0.6, scripts: { onCollide: 'world.hits = (world.hits || 0) + 1;' } }));
    s.script = 'let n = 0; function postStep(world) { if (++n === 30) world.add({ kind: "circle", x: 3, y: 2, radius: 0.2 }); }';
    const sim = new SandboxSim(s);
    run(sim, 2);
    expect((sim.api as any).hits).toBeGreaterThan(0);
    expect(sim.objects().some((o) => o.kind === 'circle')).toBe(true);
  });

  it('removes what touches a killer', () => {
    const s = defaultSandbox('t', 'SB');
    s.objects[0].killer = true;
    s.objects.push(box('B', 0, 2));
    const sim = new SandboxSim(s);
    run(sim, 2);
    expect(sim.objects().some((o) => o.id === 'B')).toBe(false);
  });
});

describe('lasers', () => {
  it('goes straight through glass at right angles, bends at a slant, reflects inside past the critical angle', () => {
    const glass = { id: 'G', poly: [[0, -1], [1, -1], [1, 1], [0, 1]] as P[], n: 1.5, reflective: false };
    const straight = traceLaser([-1, 0], [1, 0], 10, [glass]);
    expect(straight.segs.length).toBeGreaterThanOrEqual(3);
    const inside = straight.segs.find((s) => s.a[0] >= 0 && s.b[0] <= 1.0001 && s.b[0] > 0.5)!;
    expect(Math.abs(inside.b[1] - inside.a[1])).toBeLessThan(1e-6);
    // 45° in: sin θt = sin 45° / 1.5.
    const d = Math.SQRT1_2;
    const slant = traceLaser([-1, -0.5], [d, d], 10, [glass]);
    const seg = slant.segs.find((s) => s.a[0] >= -1e-6 && s.a[0] < 0.01 && s.b[0] > 0.5)!;
    const ang = Math.atan2(seg.b[1] - seg.a[1], seg.b[0] - seg.a[0]);
    expect(Math.sin(ang)).toBeCloseTo(d / 1.5, 3);
    // A mirror sends it back.
    const mirror = { id: 'M', poly: [[2, -1], [3, -1], [3, 1], [2, 1]] as P[], n: 0, reflective: true };
    const back = traceLaser([0, 0], [1, 0], 10, [mirror]);
    expect(back.segs[1].b[0]).toBeLessThan(0);
    expect(back.hits[0].body).toBe('M');
  });
});

describe('sandbox geometry', () => {
  const px = 50;
  it('recognises circles, boxes, outlines, zig-zags, scribbles and lines', () => {
    const circle: P[] = Array.from({ length: 40 }, (_, i) => [2 + Math.cos((i / 39) * Math.PI * 2), 3 + Math.sin((i / 39) * Math.PI * 2)]);
    const g1 = recognize(circle, px);
    expect(g1.kind).toBe('circle');
    if (g1.kind === 'circle') expect(g1.r).toBeCloseTo(1, 1);
    const rect: P[] = [];
    const corners: P[] = [[0, 0], [2, 0], [2, 1], [0, 1], [0, 0]];
    for (let i = 1; i < corners.length; i++) for (let k = 0; k < 10; k++) rect.push([corners[i - 1][0] + ((corners[i][0] - corners[i - 1][0]) * k) / 10, corners[i - 1][1] + ((corners[i][1] - corners[i - 1][1]) * k) / 10]);
    rect.push([0, 0.01]);
    const g2 = recognize(rect, px);
    expect(g2.kind).toBe('box');
    if (g2.kind === 'box') {
      expect(g2.w).toBeCloseTo(2, 1);
      expect(g2.h).toBeCloseTo(1, 1);
    }
    const tri: P[] = [];
    const tc: P[] = [[0, 0], [3, 0], [1.5, 2], [0, 0]];
    for (let i = 1; i < tc.length; i++) for (let k = 0; k < 12; k++) tri.push([tc[i - 1][0] + ((tc[i][0] - tc[i - 1][0]) * k) / 12, tc[i - 1][1] + ((tc[i][1] - tc[i - 1][1]) * k) / 12]);
    tri.push([0.01, 0.01]);
    expect(recognize(tri, px).kind).toBe('polygon');
    const zig: P[] = Array.from({ length: 13 }, (_, i) => [i * 0.3, i % 2 ? 0.3 : -0.3]);
    expect(recognize(zig, px).kind).toBe('zigzag');
    const scrib: P[] = Array.from({ length: 13 }, (_, i) => [i % 2 ? 1 : 0, 0.05 * i]);
    expect(recognize(scrib, px).kind).toBe('scribble');
    const line: P[] = Array.from({ length: 20 }, (_, i) => [i * 0.2, Math.sin(i * 0.2) * 0.3]);
    expect(recognize(line, px).kind).toBe('line');
    expect(recognize([[1, 1], [1.01, 1]], px).kind).toBe('tap');
  });

  it('splits concave outlines into convex pieces and cuts shapes in two', () => {
    const L: P[] = [[0, 0], [2, 0], [2, 1], [1, 1], [1, 2], [0, 2]];
    const pieces = convexPieces(L);
    expect(pieces.length).toBeGreaterThanOrEqual(2);
    expect(pieces.reduce((s, p) => s + Math.abs(area(p)), 0)).toBeCloseTo(3, 5);
    const sq: P[] = [[0, 0], [2, 0], [2, 2], [0, 2]];
    const cut = cutOutline(sq, [[1, -1], [1, 3]], 0.02)!;
    expect(cut.length).toBe(2);
    expect(cut.reduce((s, p) => s + Math.abs(area(p)), 0)).toBeCloseTo(4 - 0.04, 2);
  });
});
