// Every ready-made circuit is wired without mistakes and compiles; the hands-on machine starters also
// behave electrically (motors turn, fans and pumps run from their own supplies) and their generated
// Arduino code does the right thing in the simulator.
import { describe, expect, it } from 'vitest';
import type { BoardId, Circuit } from '../../src/shared/model';
import { STARTERS } from '../../src/studio/circuits/starters';
import { designChecks } from '../../src/circuits/checks';
import { compileProgram, type CompileNote } from '../../src/circuits/compile';
import { lower } from '../../src/circuits/lower';
import { emptySim, netlist, partViews, readInputs, solve, type SimState } from '../../src/circuits/netlist';
import { electricsFor } from '../../src/circuits/electrics';
import { toArduino, toMicroPython } from '../../src/circuits/codegen';
import { compileSketch } from '../../src/circuits/code/cpp';
import { Sketch, type Inputs } from '../../src/circuits/code/arduino';
import { devicesOf } from '../../src/circuits/code/devices';
import { BOARDS } from '../../src/circuits/boards';

function build(id: string, board: BoardId) {
  const s = STARTERS.find((x) => x.id === id)!;
  const c = s.make(board);
  const notes: CompileNote[] = [];
  c.program.ast = compileProgram(c, notes) ?? undefined;
  const nl = netlist(c);
  const low = lower(c);
  const part = (name: string) => c.parts.find((p) => p.name === name)!;
  return { c, nl, notes, low, part, issues: [...designChecks(c, nl), ...low.issues] };
}

const MACHINES = ['motor-dial', 'beam-fans', 'touch-wall', 'heart-drum', 'fill-launch', 'buzz-dial'];

describe('starters', () => {
  for (const s of STARTERS) {
    for (const board of s.boards ?? (['uno'] as BoardId[])) {
      it(`${s.id} on ${board}: wired and compiled without mistakes`, () => {
        const { notes, issues, low } = build(s.id, board);
        expect(notes.filter((n) => n.level !== 'info')).toEqual([]);
        expect(issues.filter((i) => i.level !== 'info')).toEqual([]);
        expect(low.program).toBeTruthy();
        if (MACHINES.includes(s.id)) {
          // The code each board gets is written too.
          const code = BOARDS[board].micropython ? toMicroPython(low.program, s.name).code : toArduino(low.program, s.name).code;
          expect(code.length).toBeGreaterThan(200);
        }
      });
    }
  }
});

/** The board pin the lowered program uses for a part. */
function pinOf(_c: Circuit, low: ReturnType<typeof lower>, name: string): string {
  const p = Object.values(low.program.pins).find((x) => x.part === name);
  if (!p) throw new Error(`no pin for ${name}`);
  return p.id;
}

function views(nl: ReturnType<typeof netlist>, st: SimState) {
  return partViews(nl, st, solve(nl, st));
}

describe('hands-on machines: electrics', () => {
  for (const board of ['uno', 'pico'] as BoardId[]) {
    it(`motor speed follows the dial (${board})`, () => {
      const { c, nl, low, part } = build('motor-dial', board);
      const gate = pinOf(c, low, 'MOTOR1');
      const st = emptySim();
      st.pins[gate] = { m: 'out', v: 1 };
      const full = views(nl, st).get(part('MOTOR1').id)!;
      expect(full.rpm!).toBeGreaterThan(5000);
      st.pins[gate] = { m: 'out', v: 1, p: 40 };
      const part40 = views(nl, st).get(part('MOTOR1').id)!;
      expect(part40.rpm!).toBeGreaterThan(full.rpm! * 0.2);
      expect(part40.rpm!).toBeLessThan(full.rpm! * 0.6);
      st.pins[gate] = { m: 'out', v: 0 };
      expect(views(nl, st).get(part('MOTOR1').id)!.rpm!).toBeLessThan(50);
      // No warnings about the pin, the motor or the MOSFET at full speed.
      st.pins[gate] = { m: 'out', v: 1 };
      expect([...views(nl, st).values()].filter((v) => v.warn)).toEqual([]);
    });

    it(`fans run from 12 V when the beam is broken (${board})`, () => {
      const { c, nl, low, part } = build('beam-fans', board);
      const st = emptySim();
      const sig = pinOf(c, low, 'FAN1');
      expect(pinOf(c, low, 'FAN2')).toBe(sig);
      const bp = pinOf(c, low, 'BEAM1');
      st.pins[bp] = { m: 'pullup' };
      expect(readInputs(nl, st).din[bp]).toBe(1);
      st.inputs[part('BEAM1').id] = { pressed: 1 };
      expect(readInputs(nl, st).din[bp]).toBe(0);
      st.pins[sig] = { m: 'out', v: 1 };
      const v = views(nl, st);
      expect(v.get(part('FAN1').id)!.rpm!).toBeGreaterThan(1000);
      expect(v.get(part('FAN2').id)!.rpm!).toBeGreaterThan(1000);
    });

    it(`touch pads light their LEDs (${board})`, () => {
      const { c, nl, low, part } = build('touch-wall', board);
      const st = emptySim();
      for (const n of [1, 2, 3]) {
        const led = pinOf(c, low, `LED${n}`);
        st.pins[led] = { m: 'out', v: 1 };
        expect(views(nl, st).get(part(`LED${n}`).id)!.lit).toBeGreaterThan(0.5);
        st.pins[led] = { m: 'out', v: 0 };
        const pp = pinOf(c, low, `TOUCH${n}`);
        st.pins[pp] = { m: 'in' };
        expect(readInputs(nl, st).din[pp]).toBe(0);
        st.inputs[part(`TOUCH${n}`).id] = { pressed: 1 };
        expect(readInputs(nl, st).din[pp]).toBe(1);
      }
    });

    it(`the pulse sensor beats and the solenoid strikes (${board})`, () => {
      const { c, nl, low, part } = build('heart-drum', board);
      const st = emptySim();
      const el = electricsFor(nl);
      el.live = true;
      const ap = pinOf(c, low, 'PULSE1');
      const max = 1023;
      const sample = (ms: number) => {
        const out: number[] = [];
        for (let t = 0; t < ms; t += 10) {
          el.advance(st, 10);
          out.push((readInputs(nl, st).ain[ap] / max) * 100);
        }
        return out;
      };
      // No finger: about half way, well under the threshold. A finger: peaks over it, about 72 a minute.
      const idle = sample(1000);
      expect(Math.max(...idle)).toBeLessThan(58);
      st.inputs[part('PULSE1').id] = { pressed: 1, bpm: 72 };
      const beats = sample(5000);
      let n = 0;
      for (let i = 1; i < beats.length; i++) if (beats[i] > 62 && beats[i - 1] <= 62) n++;
      expect(n).toBeGreaterThanOrEqual(5);
      expect(n).toBeLessThanOrEqual(7);
      el.live = false;
      st.pins[pinOf(c, low, 'SOL1')] = { m: 'out', v: 1 };
      const sol = views(nl, st).get(part('SOL1').id)!;
      expect(sol.amps!).toBeGreaterThan(0.2);
      expect(!!sol.pulled).toBe(true);
    });

    it(`the pump fills and the valve opens, each from its own MOSFET module (${board})`, () => {
      const { c, nl, low, part } = build('fill-launch', board);
      const st = emptySim();
      const pump = pinOf(c, low, 'PUMP1');
      const valve = pinOf(c, low, 'VALVE1');
      expect(pump).not.toBe(valve);
      // The valve first (the pump coasts for a while after it stops), then the pump.
      st.pins[valve] = { m: 'out', v: 1 };
      let v = views(nl, st);
      expect(!!v.get(part('VALVE1').id)!.pulled).toBe(true);
      expect(v.get(part('PUMP1').id)!.rpm!).toBeLessThan(50);
      st.pins[valve] = { m: 'out', v: 0 };
      st.pins[pump] = { m: 'out', v: 1 };
      v = views(nl, st);
      expect(v.get(part('PUMP1').id)!.rpm!).toBeGreaterThan(500);
      expect(!!v.get(part('VALVE1').id)!.pulled).toBe(false);
    });

    it(`the vibration motor buzzes harder as the dial turns (${board})`, () => {
      const { c, nl, low, part } = build('buzz-dial', board);
      const st = emptySim();
      const pin = pinOf(c, low, 'VIB1');
      st.pins[pin] = { m: 'out', v: 1 };
      const full = views(nl, st).get(part('VIB1').id)!;
      expect(full.rpm!).toBeGreaterThan(5000);
      st.pins[pin] = { m: 'out', v: 1, p: 50 };
      const half = views(nl, st).get(part('VIB1').id)!;
      expect(half.rpm!).toBeLessThan(full.rpm! * 0.8);
      expect(half.rpm!).toBeGreaterThan(full.rpm! * 0.2);
      st.pins[pin] = { m: 'out', v: 1 };
      expect([...views(nl, st).values()].filter((x) => x.warn)).toEqual([]);
    });
  }
});

/** Runs the starter's generated Arduino code on an Uno; `inputs` sets the pins over time. */
function runSketch(id: string, ms: number, set: (t: number, i: Inputs) => void) {
  const { c, nl, low } = build(id, 'uno');
  const code = toArduino(low.program, id).code;
  const comp = compileSketch(code, { board: 'uno', pinNames: { LED_BUILTIN: 13, A0: 14, A1: 15, A2: 16, A3: 17, A4: 18, A5: 19 } });
  let now = 0;
  const ops: any[] = [];
  const inputs: Inputs = { din: { D2: 1, D3: 0, D4: 0 }, ain: { A0: 512 }, dev: {}, msgs: [] };
  const sk = new Sketch(comp.js, { send: (op) => ops.push({ t: now, ...op }), inputs: () => inputs, now: () => now }, devicesOf(nl), comp.lineMap);
  while (now < ms) {
    set(now, inputs);
    const st = sk.slice(0);
    if (st.state === 'error') throw new Error(st.error);
    now += st.state === 'sleeping' ? Math.max(1, Math.min(10, sk.rt.wakeAt - now)) : 1;
  }
  const level = (pin: string, t: number) => {
    let v = 0;
    for (const o of ops) if (o.t <= t && o.pin === pin && (o.op === 'dw' || o.op === 'pw')) v = o.op === 'dw' ? o.v * 100 : o.v;
    return v;
  };
  return { ops, level, c };
}

describe('hands-on machines: the generated Arduino code, simulated', () => {
  it('motor speed: runs only while the button is held, at the dial’s speed', () => {
    const r = runSketch('motor-dial', 1500, (t, i) => {
      i.din.D2 = t >= 300 && t < 900 ? 0 : 1;
      i.ain.A0 = 614;
    });
    expect(r.level('D9', 250)).toBe(0);
    expect(Math.abs(r.level('D9', 600) - 60)).toBeLessThan(3);
    expect(r.level('D9', 1200)).toBe(0);
    expect(r.ops.some((o) => o.op === 'emit' && o.name === 'spin')).toBe(true);
  });

  it('beam: breaking it runs the fans for five seconds', () => {
    const r = runSketch('beam-fans', 7000, (t, i) => {
      i.din.D2 = t >= 500 && t < 700 ? 0 : 1;
    });
    expect(r.level('D9', 400)).toBe(0);
    expect(r.level('D9', 1000)).toBe(100);
    expect(r.level('D9', 5300)).toBe(100);
    expect(r.level('D9', 5700)).toBe(0);
    expect(r.ops.filter((o) => o.op === 'emit' && o.name === 'beam')).toHaveLength(1);
  });

  it('touch wall: each pad lights its own LED and says which', () => {
    const r = runSketch('touch-wall', 1200, (t, i) => {
      i.din.D3 = t >= 300 && t < 600 ? 1 : 0;
    });
    expect(r.level('D10', 200)).toBe(0);
    expect(r.level('D10', 450)).toBe(100);
    expect(r.level('D9', 450)).toBe(0);
    expect(r.level('D10', 900)).toBe(0);
    expect(r.ops.find((o) => o.op === 'emit' && o.name === 'touch')?.value).toBe(2);
  });

  it('heartbeat drum: one strike per beat', () => {
    // A beat every 800 ms (from 400 ms on): the signal peaks at 80 % for 40 ms, otherwise sits at 50 %.
    const r = runSketch('heart-drum', 4000, (t, i) => {
      i.ain.A0 = t % 800 >= 400 && t % 800 < 440 ? 818 : 512;
    });
    const strikes = r.ops.filter((o) => o.op === 'dw' && o.pin === 'D9' && o.v === 1);
    expect(strikes.length).toBe(5);
    const first = strikes[0].t;
    expect(r.level('D9', first + 40)).toBe(100);
    expect(r.level('D9', first + 120)).toBe(0);
  });

  it('fill and launch: pump three seconds, pause, valve a moment, ready again', () => {
    const r = runSketch('fill-launch', 8000, (t, i) => {
      i.din.D2 = t >= 200 && t < 400 ? 0 : 1;
    });
    expect(r.level('D10', 100)).toBe(100);
    expect(r.level('D10', 1000)).toBe(0);
    expect(r.level('D9', 1500)).toBe(100);
    expect(r.level('D9', 3400)).toBe(0);
    expect(r.level('D11', 3800)).toBe(100);
    expect(r.level('D11', 4100)).toBe(0);
    expect(r.level('D10', 6500)).toBe(100);
    expect(r.ops.some((o) => o.op === 'emit' && o.name === 'launch')).toBe(true);
  });

  it('feel the buzz: the dial sets the motor and the display shows it', () => {
    const r = runSketch('buzz-dial', 1500, (t, i) => {
      i.ain.A0 = t < 500 ? 256 : 767;
    });
    expect(Math.abs(r.level('D9', 1400) - 75)).toBeLessThan(3);
    const shown = r.ops.filter((o) => o.op === 'segtext').map((o) => o.text.trim());
    expect(shown.at(-1)).toBe('75');
  });
});
