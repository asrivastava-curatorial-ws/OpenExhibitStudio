// Every ready-made sandbox scene runs and does what it is for.
import { describe, expect, it } from 'vitest';
import { SandboxSim } from '../../src/engine/sandbox/sim';
import { SANDBOX_EXAMPLES } from '../../src/engine/sandbox/examples';

const make = (id: string) => {
  const ex = SANDBOX_EXAMPLES.find((e) => e.id === id)!;
  const sim = new SandboxSim(ex.make(`X${id}`), { log: (t, k) => { if (k === 'error') throw new Error(t); } });
  sim.start();
  return sim;
};
const run = (sim: SandboxSim, s: number) => {
  for (let i = 0; i < s * 60; i++) sim.step(1 / 60);
};
const ctl = (sim: SandboxSim, label: string) => sim.def.kiosk!.controls!.find((c) => c.label === label)!;
const named = (sim: SandboxSim, name: string) => sim.objects().filter((o) => o.name === name);

describe('sandbox examples', () => {
  it('all build and run for two seconds', () => {
    for (const ex of SANDBOX_EXAMPLES) {
      const sim = make(ex.id);
      run(sim, 2);
      for (const o of sim.objects()) for (const v of [o.x, o.y, o.angle]) expect(Number.isFinite(v), `${ex.id} ${o.name}`).toBe(true);
    }
  });

  it('marble machine: balls come out, run down past the paddle wheel and drain away', () => {
    const sim = make('marble');
    const seen = new Set<string>();
    for (let i = 0; i < 40 * 60; i++) {
      sim.step(1 / 60);
      if (i % 10 === 0) for (const o of sim.objects()) if (o.name === 'Ball') seen.add(o.id);
    }
    const alive = sim.objects().filter((o) => o.name === 'Ball').length;
    // 0.8 a second for 40 s; many have gone all the way down the drain.
    expect(seen.size).toBeGreaterThan(28);
    expect(seen.size - alive).toBeGreaterThan(6);
    const wheel = named(sim, 'Paddle wheel')[0];
    expect(Math.abs(wheel.angle)).toBeGreaterThan(0.3);
  });

  it('gear wall: the handle turns; a gear hung on the next peg turns the other way', () => {
    const sim = make('gears');
    const loose = sim.objects().find((o) => o.kind === 'gear' && o.name !== 'Handle gear')!;
    sim.place(loose.id, -2.02, 3.48);
    expect(sim.snapToPeg(loose.id)).not.toBeNull();
    run(sim, 3);
    const handle = named(sim, 'Handle gear')[0], g = sim.objects().find((o) => o.id === loose.id)!;
    expect(handle.spin!).toBeGreaterThan(1);
    expect(g.spin!).toBeLessThan(-0.8);
    expect(g.x).toBeCloseTo(-2, 2);
  });

  it('mechanisms: the piston slides back and forth; the Geneva wheel turns in steps', () => {
    const sim = make('mechanisms');
    const xs: number[] = [];
    let still = 0, moving = 0;
    for (let i = 0; i < 6 * 60; i++) {
      sim.step(1 / 60);
      xs.push(named(sim, 'Piston')[0].x);
      const w = Math.abs(named(sim, 'Geneva wheel')[0].spin ?? 0);
      if (w < 0.05) still++;
      else if (w > 0.5) moving++;
    }
    expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThan(0.8);
    expect(still).toBeGreaterThan(60);
    expect(moving).toBeGreaterThan(30);
  });

  it('air column: a balloon over the fan rises; a steel ball stays down', () => {
    const sim = make('air');
    const balloon = named(sim, 'Balloon')[0], ball = named(sim, 'Steel ball')[0];
    sim.place(balloon.id, 0, 0.8);
    sim.place(ball.id, 0.4, 0.4);
    run(sim, 2);
    expect(named(sim, 'Balloon')[0].y).toBeGreaterThan(2);
    expect(named(sim, 'Steel ball')[0].y).toBeLessThan(1.2);
    sim.control(ctl(sim, 'Fan'), false);
    run(sim, 3);
    expect(named(sim, 'Balloon')[0].y).toBeLessThan(1.5);
  });

  it('shake table: shakes only while the button is held; the plain stack falls', () => {
    const sim = make('shake');
    run(sim, 1);
    const x0 = named(sim, 'Shake table')[0].x;
    run(sim, 1);
    expect(named(sim, 'Shake table')[0].x).toBeCloseTo(x0, 4);
    sim.control(ctl(sim, 'Strength'), 0.15);
    sim.control(ctl(sim, 'Earthquake!'), true);
    run(sim, 6);
    const blocks = sim.objects().filter((o) => o.kind === 'box' && Math.abs((o.w ?? 0) - 0.4) < 1e-6);
    expect(Math.min(...blocks.map((o) => o.y))).toBeLessThan(0.8);
    expect(Math.max(...blocks.map((o) => o.y))).toBeLessThan(2.5);
  });

  it('water table: the tap pours, the wheel turns, the boats float', () => {
    const sim = make('water');
    run(sim, 6);
    expect(sim.api.water).toBeGreaterThan(60);
    const wheel = named(sim, 'Water wheel')[0];
    expect(Math.abs(wheel.angle)).toBeGreaterThan(0.2);
    for (const boat of named(sim, 'Boat')) expect(boat.y).toBeGreaterThan(0.4);
  });

  it('rocket: rises only with Launch held and enough thrust', () => {
    const sim = make('rocket');
    run(sim, 1);
    const y0 = named(sim, 'Rocket')[0].y;
    sim.control(ctl(sim, 'Launch'), true);
    run(sim, 2);
    expect(named(sim, 'Rocket')[0].y).toBeGreaterThan(y0 + 4);
    expect(sim.tracers.size).toBe(1);
  });

  it('flyer launcher: a glider flies further than a brick', () => {
    const far = (part: string) => {
      const sim = make('flyers');
      for (const o of sim.objects()) if (o.name === 'Glider') sim.remove(o.id);
      const t = sim.def.kiosk!.parts!.find((p) => p.name === part)!;
      sim.spawnPart(t, -9.4, 1.8);
      sim.control(ctl(sim, 'Launch'), true);
      run(sim, 0.6);
      sim.control(ctl(sim, 'Launch'), false);
      run(sim, 5);
      return named(sim, part)[0].x;
    };
    const glider = far('Glider'), brick = far('Brick');
    expect(glider).toBeGreaterThan(brick + 1);
  });

  it('light and lenses: the beams bend through the prism and lens', () => {
    const sim = make('light');
    run(sim, 0.1);
    expect(sim.beams.length).toBe(2);
    expect(sim.beams[0].segs.length).toBeGreaterThan(3);
  });

  it('turntable: slow, the pucks ride; fast, the outer ones fly off', () => {
    const sim = make('turntable');
    run(sim, 3);
    const r = (o: { x: number; y: number }) => Math.hypot(o.x, o.y);
    expect(Math.max(...named(sim, 'Turntable').map(() => 0), ...sim.objects().filter((o) => o.kind === 'circle' && o.name !== 'Turntable').map(r))).toBeLessThan(3);
    sim.control(ctl(sim, 'Speed (rev/min)'), 60);
    run(sim, 4);
    expect(sim.objects().filter((o) => o.kind === 'circle' && o.name !== 'Turntable').some((o) => r(o) > 3.2)).toBe(true);
  });

  it('magnets: a washer close to a magnet is pulled onto it', () => {
    const sim = make('magnets');
    const w = named(sim, 'Washer')[0];
    sim.place(w.id, -3, 2.1);
    run(sim, 2);
    const after = sim.objects().find((o) => o.id === w.id)!;
    expect(Math.hypot(after.x + 3, after.y - 1)).toBeLessThan(0.75);
  });

  it('car race: the gate opens, the car rolls and the finish line shows its time', () => {
    const sim = make('race');
    run(sim, 1);
    sim.control(ctl(sim, 'Open the gate'), true);
    run(sim, 14);
    const fin = sim.objects().find((o) => o.name === 'Finish')!;
    expect(fin.text ?? '').toMatch(/^\d+\.\d\d s$/);
  });

  it('ball track wall: balls come only while the button is held', () => {
    const sim = make('balltrack');
    run(sim, 2);
    expect(named(sim, 'Ball').length).toBe(0);
    sim.control(ctl(sim, 'Drop balls'), true);
    run(sim, 1.2);
    expect(named(sim, 'Ball').length).toBeGreaterThanOrEqual(2);
  });
});
