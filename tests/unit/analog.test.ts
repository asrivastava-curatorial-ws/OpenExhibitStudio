import { describe, it, expect } from 'vitest';
import { Analog, BJT, Capacitor, Diode, DIODES, Inductor, ledModel, Motor, MOSFET, OpAmp, Regulator, Resistor, Switch, VSource } from '../../src/circuits/analog';
import { Electrics } from '../../src/circuits/electrics';
import { netlist, emptySim, readInputs, partViews, solve } from '../../src/circuits/netlist';
import type { Circuit, CircuitPart, Wire } from '../../src/shared/model';
import { PARTS } from '../../src/circuits/parts';

function run(an: Analog, seconds: number, dt = 1e-3) {
  for (let t = 0; t < seconds - 1e-12; t += dt) expect(an.step(dt)).toBe(true);
}

describe('analogue engine', () => {
  it('divides a voltage and charges a capacitor through a resistor (τ = RC)', () => {
    const an = new Analog();
    const top = an.node(), mid = an.node();
    an.add(new VSource(top, 0, 5, 0.01));
    an.add(new Resistor(top, mid, 10e3));
    an.add(new Resistor(mid, 0, 10e3));
    run(an, 0.001);
    expect(an.volts(mid)).toBeCloseTo(2.5, 3);
    const rc = new Analog();
    const a = rc.node(), b = rc.node();
    rc.add(new VSource(a, 0, 5, 0.01));
    rc.add(new Resistor(a, b, 1000));
    rc.add(new Capacitor(b, 0, 1e-3));
    run(rc, 1, 1e-3);
    expect(Math.abs(rc.volts(b) - 5 * (1 - Math.exp(-1)))).toBeLessThan(0.03);
  });

  it('lights an LED at about 12 mA through 220 Ω, and a Zener holds its voltage', () => {
    const an = new Analog();
    const s = an.node(), a = an.node();
    an.add(new VSource(s, 0, 5, 0.01));
    an.add(new Resistor(s, a, 220));
    const led = an.add(new Diode(a, 0, ledModel('red')));
    run(an, 0.002);
    const i = led.current(an.v);
    expect(i).toBeGreaterThan(0.012);
    expect(i).toBeLessThan(0.0145);
    expect(an.volts(a)).toBeGreaterThan(1.8);
    expect(an.volts(a)).toBeLessThan(2.1);
    const z = new Analog();
    const zs = z.node(), zk = z.node();
    z.add(new VSource(zs, 0, 12, 0.01));
    z.add(new Resistor(zs, zk, 1000));
    z.add(new Diode(0, zk, DIODES.zener51));
    run(z, 0.002);
    expect(Math.abs(z.volts(zk) - 5.2)).toBeLessThan(0.25);
  });

  it('switches a load with an NPN transistor and with a MOSFET', () => {
    const an = new Analog();
    const v5 = an.node(), b = an.node(), c = an.node(), drive = an.node();
    an.add(new VSource(v5, 0, 5, 0.01));
    const pin = an.add(new VSource(drive, 0, 5, 25));
    an.add(new Resistor(drive, b, 1000));
    an.add(new Resistor(v5, c, 100));
    const q = an.add(new BJT(c, b, 0));
    run(an, 0.002);
    expect(an.volts(c)).toBeLessThan(0.3);
    expect(q.current(an.v)).toBeGreaterThan(0.045);
    pin.volts = 0;
    run(an, 0.002);
    expect(an.volts(c)).toBeGreaterThan(4.99);

    const m = new Analog();
    const v12 = m.node(), g = m.node(), d = m.node();
    m.add(new VSource(v12, 0, 12, 0.01));
    const gate = m.add(new VSource(g, 0, 5, 100));
    m.add(new Resistor(v12, d, 10));
    const fet = m.add(new MOSFET(d, g, 0, false, 1.6, 20));
    run(m, 0.002);
    expect(m.volts(d)).toBeLessThan(0.1);
    expect(fet.current(m.v)).toBeGreaterThan(1.1);
    gate.volts = 0;
    run(m, 0.002);
    expect(m.volts(d)).toBeGreaterThan(11.9);
  });

  it('amplifies with an op-amp (gain 2), compares with an open-collector comparator', () => {
    const an = new Analog();
    const vp = an.node(), inp = an.node(), out = an.node(), fb = an.node();
    an.add(new VSource(vp, 0, 12, 0.01));
    an.add(new VSource(inp, 0, 1, 0.01));
    an.add(new OpAmp(out, inp, fb, vp, 0));
    an.add(new Resistor(out, fb, 10e3));
    an.add(new Resistor(fb, 0, 10e3));
    run(an, 0.002);
    expect(an.volts(out)).toBeCloseTo(2, 2);

    const c = new Analog();
    const v5 = c.node(), p = c.node(), n = c.node(), o = c.node();
    c.add(new VSource(v5, 0, 5, 0.01));
    const sp = c.add(new VSource(p, 0, 2, 0.01));
    c.add(new VSource(n, 0, 1, 0.01));
    c.add(new Resistor(v5, o, 10e3));
    c.add(new OpAmp(o, p, n, v5, 0, 2e5, 30, 0.02, 0, true));
    run(c, 0.002);
    expect(c.volts(o)).toBeGreaterThan(4.9);
    sp.volts = 0.5;
    run(c, 0.002);
    expect(c.volts(o)).toBeLessThan(0.1);
  });

  it('regulates 5 V from 9 V, and drops out below 7 V', () => {
    const an = new Analog();
    const i = an.node(), o = an.node();
    const src = an.add(new VSource(i, 0, 9, 0.01));
    an.add(new Regulator(i, 0, o, 5, 2));
    an.add(new Resistor(o, 0, 100));
    run(an, 0.005);
    expect(an.volts(o)).toBeCloseTo(5, 1);
    src.volts = 6;
    run(an, 0.005);
    expect(an.volts(o)).toBeGreaterThan(3.8);
    expect(an.volts(o)).toBeLessThan(4.2);
  });

  it('a coil switched off makes a spike, which a flyback diode clamps', () => {
    const peak = (diode: boolean) => {
      const an = new Analog();
      const v12 = an.node(), mid = an.node(), d = an.node(), g = an.node();
      an.add(new VSource(v12, 0, 12, 0.01));
      an.add(new Inductor(v12, mid, 0.1));
      an.add(new Resistor(mid, d, 40));
      if (diode) an.add(new Diode(d, v12, DIODES['1N4007']));
      const gate = an.add(new VSource(g, 0, 5, 100));
      an.add(new MOSFET(d, g, 0, false, 1.6, 20));
      // Breakdown of a real transistor: a 60 V Zener from drain to source.
      an.add(new Diode(0, d, { is: 1e-12, n: 1.2, bv: 60 }));
      run(an, 0.05, 1e-4);
      gate.volts = 0;
      let top = 0;
      for (let k = 0; k < 200; k++) {
        an.step(1e-5);
        top = Math.max(top, an.volts(d));
      }
      return top;
    };
    expect(peak(false)).toBeGreaterThan(50);
    expect(peak(true)).toBeLessThan(13.5);
  });

  it('spins a motor up to a speed set by its voltage, its current falling from the stall current', () => {
    const an = new Analog();
    const p = an.node();
    an.add(new VSource(p, 0, 6, 0.01));
    const m = an.add(new Motor(p, 0, 2.5, 0.0045, 2e-6, 4e-8));
    an.step(1e-4);
    const stall = m.current();
    run(an, 1.5, 1e-3);
    expect(stall).toBeGreaterThan(2);
    expect(m.current()).toBeLessThan(stall / 5);
    // Steady state: k·V/(R·f + k²) rad/s.
    const w = (0.0045 * 6) / (2.5 * 4e-8 + 0.0045 * 0.0045);
    expect(Math.abs(m.w - w) / w).toBeLessThan(0.02);
  });

  it('a switch joins and parts two nodes', () => {
    const an = new Analog();
    const a = an.node(), b = an.node();
    an.add(new VSource(a, 0, 5, 0.01));
    const sw = an.add(new Switch(a, b));
    an.add(new Resistor(b, 0, 1000));
    run(an, 0.001);
    expect(an.volts(b)).toBeLessThan(0.01);
    sw.closed = true;
    run(an, 0.001);
    expect(an.volts(b)).toBeGreaterThan(4.9);
  });
});

// ---------------------------------------------------------------- circuits made of parts

let k = 0;
const part = (type: string, props: Record<string, any> = {}): CircuitPart => ({ id: `q${++k}`, type, name: `${type}${k}`, x: k * 200, y: 0, rotation: 0, props: { ...structuredClone(PARTS[type].props), ...props } });
const wire = (a: [string, string], b: [string, string]): Wire => ({ id: `w${++k}`, a, b, color: '#888' });
function circuit(parts: CircuitPart[], wires: [[string, string], [string, string]][], board: Circuit['board'] = 'uno'): Circuit {
  return { id: 'c1', name: 'test', board, breadboard: 'none', parts, wires: wires.map(([a, b]) => wire(a, b)), run: 'board', program: { mode: 'blocks' } } as Circuit;
}

describe('circuits in the analogue simulation', () => {
  it('a 555 blinks an LED at 1.44 / ((R1 + 2·R2)·C)', () => {
    const u = part('timer555'), r1 = part('resistor', { ohms: 1000 }), r2 = part('resistor', { ohms: 10000 }), cap = part('ecap', { farads: 1e-5 });
    const led = part('led'), rl = part('resistor', { ohms: 330 }), bat = part('battery9');
    const c = circuit([u, r1, r2, cap, led, rl, bat], [
      [[bat.id, 'P'], [u.id, 'VCC']], [[bat.id, 'N'], [u.id, 'GND']], [[u.id, 'RESET'], [u.id, 'VCC']],
      [[u.id, 'VCC'], [r1.id, '1']], [[r1.id, '2'], [u.id, 'DIS']], [[u.id, 'DIS'], [r2.id, '1']], [[r2.id, '2'], [u.id, 'THR']],
      [[u.id, 'THR'], [u.id, 'TRIG']], [[u.id, 'THR'], [cap.id, 'P']], [[cap.id, 'N'], [u.id, 'GND']],
      [[u.id, 'OUT'], [rl.id, '1']], [[rl.id, '2'], [led.id, 'A']], [[led.id, 'K'], [u.id, 'GND']],
    ]);
    const el = new Electrics(netlist(c));
    const st = emptySim();
    const out = el.pinNode(u.id, 'OUT');
    let last = 0, rises: number[] = [];
    for (let f = 0; f < 150; f++) {
      el.advance(st, 20);
      const hi = el.an.volts(out) - el.an.volts(el.pinNode(u.id, 'GND')) > 3 ? 1 : 0;
      if (hi && !last) rises.push(el.an.t);
      last = hi;
    }
    rises = rises.slice(1);
    const period = (rises[rises.length - 1] - rises[0]) / (rises.length - 1);
    const expected = 1 / (1.44 / ((1000 + 2 * 10000) * 1e-5));
    expect(Math.abs(period - expected) / expected).toBeLessThan(0.12);
  });

  it('a pin driving a MOSFET runs a motor from a battery; PWM sets its speed; a pin straight to a motor is overloaded', () => {
    const q = part('nmos'), mot = part('dcmotor'), d = part('diode'), bat = part('batterypack', { cells: 4 }), rg = part('resistor', { ohms: 100 });
    const c = circuit([q, mot, d, bat, rg], [
      [['board', 'D9'], [rg.id, '1']], [[rg.id, '2'], [q.id, 'G']], [[q.id, 'S'], ['board', 'GND']], [[bat.id, 'N'], ['board', 'GND']],
      [[bat.id, 'P'], [mot.id, 'P']], [[mot.id, 'N'], [q.id, 'D']], [[d.id, 'A'], [q.id, 'D']], [[d.id, 'K'], [bat.id, 'P']],
    ]);
    const nl = netlist(c);
    const el = new Electrics(nl);
    el.live = true;
    const st = emptySim();
    st.pins.D9 = { m: 'out', v: 1 };
    for (let f = 0; f < 60; f++) el.advance(st, 33);
    const full = el.views().get(mot.id)!.rpm!;
    expect(full).toBeGreaterThan(5000);
    st.pins.D9 = { m: 'out', v: 1, p: 40 };
    for (let f = 0; f < 90; f++) el.advance(st, 33);
    const part40 = el.views().get(mot.id)!.rpm!;
    expect(part40).toBeGreaterThan(full * 0.25);
    expect(part40).toBeLessThan(full * 0.6);
    st.pins.D9 = { m: 'out', v: 0 };
    for (let f = 0; f < 90; f++) el.advance(st, 33);
    expect(el.views().get(mot.id)!.rpm!).toBeLessThan(full * 0.05);

    const m2 = part('dcmotor');
    const bad = new Electrics(netlist(circuit([m2], [[['board', 'D9'], [m2.id, 'P']], [[m2.id, 'N'], ['board', 'GND']]])));
    st.pins.D9 = { m: 'out', v: 1 };
    bad.advance(st, 50);
    expect(bad.warnings.join(' ')).toMatch(/D9 is giving \d+ mA/);
  });

  it('a relay coil switched by a transistor moves its contacts, which light a lamp from 12 V', () => {
    const k1 = part('relay5'), q = part('npn'), rb = part('resistor', { ohms: 1000 }), d = part('diode'), lamp = part('lamp', { volts: 12, watts: 3 }), psu = part('supply', { volts: 12 });
    const c = circuit([k1, q, rb, d, lamp, psu], [
      [['board', 'D7'], [rb.id, '1']], [[rb.id, '2'], [q.id, 'B']], [[q.id, 'E'], ['board', 'GND']],
      [['board', '5V'], [k1.id, 'C1']], [[k1.id, 'C2'], [q.id, 'C']], [[d.id, 'A'], [q.id, 'C']], [[d.id, 'K'], ['board', '5V']],
      [[psu.id, 'P'], [k1.id, 'COM']], [[k1.id, 'NO'], [lamp.id, '1']], [[lamp.id, '2'], [psu.id, 'N']],
    ]);
    const el = new Electrics(netlist(c));
    el.live = true;
    const st = emptySim();
    st.pins.D7 = { m: 'out', v: 0 };
    for (let f = 0; f < 10; f++) el.advance(st, 20);
    expect(el.views().get(k1.id)!.pulled).toBe(false);
    expect(el.views().get(lamp.id)?.heat ?? 0).toBeLessThan(0.01);
    st.pins.D7 = { m: 'out', v: 1 };
    for (let f = 0; f < 20; f++) el.advance(st, 20);
    expect(el.views().get(k1.id)!.pulled).toBe(true);
    expect(el.views().get(lamp.id)!.heat!).toBeGreaterThan(0.9);
  });

  it('a multimeter reads volts, amps and ohms; a probe records a trace', () => {
    const r1 = part('resistor', { ohms: 1000 }), r2 = part('resistor', { ohms: 2200 }), meter = part('meter'), probe = part('probe');
    const c = circuit([r1, r2, meter, probe], [
      [['board', '5V'], [r1.id, '1']], [[r1.id, '2'], [r2.id, '1']], [[r2.id, '2'], ['board', 'GND']],
      [[meter.id, 'V'], [r2.id, '1']], [[meter.id, 'COM'], ['board', 'GND']], [[probe.id, 'TIP'], [r2.id, '1']],
    ]);
    const nl = netlist(c);
    const st = emptySim();
    const views = partViews(nl, st, solve(nl, st));
    expect(views.get(meter.id)!.text).toBe(`${(5 * 2200 / 3200).toFixed(2)}V`);
    const el = new Electrics(nl);
    el.advance(st, 10);
    expect(el.trace(1, 1).length).toBeGreaterThan(0);
    expect(el.trace(1, 1).at(-1)!.v).toBeCloseTo(5 * 2200 / 3200, 2);
    // Ohms: across a resistor on its own (a powered circuit would upset the reading, as with a real meter).
    const r3 = part('resistor', { ohms: 4700 }), m3 = part('meter');
    const lone = netlist(circuit([r3, m3], [[[m3.id, 'V'], [r3.id, '1']], [[m3.id, 'COM'], [r3.id, '2']]]));
    const s3 = emptySim();
    s3.inputs[m3.id] = { mode: 2 };
    expect(partViews(lone, s3, solve(lone, s3)).get(m3.id)!.text).toBe('4.70kΩ');
    // Amps: in series with a 1 kΩ load on 5 V.
    const r4 = part('resistor', { ohms: 1000 }), m4 = part('meter');
    const series = netlist(circuit([r4, m4], [[['board', '5V'], [m4.id, 'A']], [[m4.id, 'COM'], [r4.id, '1']], [[r4.id, '2'], ['board', 'GND']]]));
    const s4 = emptySim();
    s4.inputs[m4.id] = { mode: 1 };
    expect(partViews(series, s4, solve(series, s4)).get(m4.id)!.text).toBe('5.0mA');
  });

  it('input pins read the analogue voltages (a thermistor divider, a beam-break sensor with the pull-up)', () => {
    const ntc = part('ntc'), r = part('resistor', { ohms: 10000 }), beam = part('beam');
    const c = circuit([ntc, r, beam], [
      [['board', '5V'], [ntc.id, '1']], [[ntc.id, '2'], ['board', 'A0']], [['board', 'A0'], [r.id, '1']], [[r.id, '2'], ['board', 'GND']],
      [[beam.id, 'VCC'], ['board', '5V']], [[beam.id, 'GND'], ['board', 'GND']], [[beam.id, 'OUT'], ['board', 'D2']],
    ]);
    const nl = netlist(c);
    const st = emptySim();
    st.pins.D2 = { m: 'pullup' };
    st.inputs[ntc.id] = { temperature: 25 };
    let r1 = readInputs(nl, st);
    expect(Math.abs(r1.ain.A0 - 512)).toBeLessThan(6);
    expect(r1.din.D2).toBe(1);
    st.inputs[ntc.id] = { temperature: 50 };
    st.inputs[beam.id] = { pressed: 1 };
    r1 = readInputs(nl, st);
    expect(r1.ain.A0).toBeGreaterThan(700);
    expect(r1.din.D2).toBe(0);
  });
});
