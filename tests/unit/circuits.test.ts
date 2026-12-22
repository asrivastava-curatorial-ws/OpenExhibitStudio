import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { billOfMaterials, designChecks, wiringGuide } from '../../src/circuits/checks';
import { toArduino, toMicroPython } from '../../src/circuits/codegen';
import { compileBlocks, compileFlow, compileSequence } from '../../src/circuits/compile';
import { lower } from '../../src/circuits/lower';
import { emptySim, netlist, partViews, readInputs, solve, sourceOf } from '../../src/circuits/netlist';
import type { Circuit } from '../../src/shared/model';
import { testCircuit } from './circuits.fixture';

const OUT = join(tmpdir(), 'oex-circuits');
mkdirSync(OUT, { recursive: true });

function withAst(c: Circuit): Circuit {
  c.program.ast = compileBlocks(c.program.blocks);
  return c;
}

describe('netlist', () => {
  it('follows breadboard strips, rails and resistors', () => {
    const c = testCircuit();
    const nl = netlist(c);
    const id = (n: string) => c.parts.find((p) => p.name === n)!.id;
    // LED anode shares column 14 with the resistor; the resistor leads to D9.
    const a = sourceOf(nl, id('LED1'), 'A');
    expect(a.kind).toBe('io');
    if (a.kind === 'io') {
      expect(a.pin.id).toBe('D9');
      expect(a.via).toEqual([id('R1')]);
    }
    expect(sourceOf(nl, id('LED1'), 'K').kind).toBe('gnd');
    expect(sourceOf(nl, id('SERVO1'), 'VCC')).toMatchObject({ kind: 'vcc', volts: 5 });
    expect(designChecks(c, nl).filter((i) => i.level !== 'info')).toEqual([]);
  });

  it('solves what input pins read', () => {
    const c = withAst(testCircuit());
    const nl = netlist(c);
    const id = (n: string) => c.parts.find((p) => p.name === n)!.id;
    const st = emptySim();
    st.pins.D2 = { m: 'pullup' };
    st.inputs[id('DIAL1')] = { value: 30 };
    let r = readInputs(nl, st);
    expect(r.din.D2).toBe(1);
    expect(Math.abs(r.ain.A0 - 307)).toBeLessThan(4);
    st.inputs[id('BUTTON1')] = { pressed: 1 };
    r = readInputs(nl, st);
    expect(r.din.D2).toBe(0);
    expect(r.dev['us:D11']).toBe(100);
    // The LED lights when D9 drives it: fully on, its current through 220 Ω; with PWM at 40 %, 40 % of that.
    st.pins.D9 = { m: 'out', v: 1 };
    const full = partViews(nl, st, solve(nl, st)).get(id('LED1'))!;
    expect(full.lit).toBe(1);
    expect(full.amps!).toBeGreaterThan(0.011);
    expect(full.amps!).toBeLessThan(0.014);
    st.pins.D9 = { m: 'out', v: 1, p: 40 };
    const v = partViews(nl, st, solve(nl, st)).get(id('LED1'))!;
    expect(v.amps! / full.amps!).toBeCloseTo(0.4, 2);
    expect(v.lit).toBeCloseTo((0.4 * full.amps!) / 0.01, 2);
  });
});

describe('programs', () => {
  it('compiles blocks and maps parts onto pins', () => {
    const c = withAst(testCircuit());
    expect(c.program.ast!.scripts.map((s) => s.on.on)).toEqual(['start', 'press', 'change', 'every', 'message', 'start']);
    const { program, issues } = lower(c);
    expect(issues.filter((i) => i.level === 'error')).toEqual([]);
    expect(program.pins.LED1).toMatchObject({ id: 'D9', num: 9 });
    expect(program.config).toContainEqual({ op: 'pwm', pin: 'LED1' });
    expect(program.config).toContainEqual({ op: 'pullup', pin: 'BUTTON1' });
    expect(program.config).toContainEqual({ op: 'neo', pin: 'STRIP1', count: 8 });
    expect(program.config).toContainEqual({ op: 'lcd', addr: 39, sda: 'LCD1_SDA', scl: 'LCD1_SCL' });
    expect(program.scripts[1].on).toMatchObject({ on: 'rise', db: 25, c: { op: 'bin', o: '==', a: { op: 'dr', pin: 'BUTTON1' }, b: 0 } });
    writeFileSync(join(OUT, 'program.json'), JSON.stringify(program, null, 1));
  });

  it('reports wiring mistakes', () => {
    const c = withAst(testCircuit());
    // Turn the LED round and unplug the button's ground.
    const led = c.parts.find((p) => p.name === 'LED1')!;
    led.rotation = 180;
    led.x += 10;
    c.wires = c.wires.filter((w) => !(w.a[1] === 'a21' || w.b[1] === 'a21'));
    const errors = lower(c).issues.filter((i) => i.level === 'error').map((i) => i.text);
    expect(errors.some((e) => /LED1 is the wrong way round/.test(e))).toBe(true);
    expect(errors.some((e) => /BUTTON1: wire its other side to GND/.test(e))).toBe(true);
  });

  it('compiles flows and sequences', () => {
    const c = testCircuit();
    const btn = c.parts.find((p) => p.name === 'BUTTON1')!.id;
    const led = c.parts.find((p) => p.name === 'LED1')!.id;
    const flow = compileFlow({
      nodes: [
        { id: 'n1', type: 'press', x: 0, y: 0, props: { part: btn, what: 'pressed' } },
        { id: 'n2', type: 'counter', x: 200, y: 0, props: { name: 'presses', step: 1 } },
        { id: 'n3', type: 'if', x: 400, y: 0, props: { left: 'value', op: '>', right: 3 } },
        { id: 'n4', type: 'out', x: 600, y: 0, props: { part: led, state: 'on' } },
        { id: 'n5', type: 'out', x: 600, y: 100, props: { part: led, state: 'off' } },
      ],
      links: [
        { id: 'l1', from: 'n1', port: 'out', to: 'n2' },
        { id: 'l2', from: 'n2', port: 'out', to: 'n3' },
        { id: 'l3', from: 'n3', port: 'yes', to: 'n4' },
        { id: 'l4', from: 'n3', port: 'no', to: 'n5' },
      ],
    });
    expect(flow.vars).toEqual([{ name: 'presses', value: 0 }]);
    expect(flow.scripts[0].body[2]).toMatchObject({ op: 'if', then: [{ op: 'out', state: 'on' }], else: [{ op: 'out', state: 'off' }] });
    const seq = compileSequence(c, { duration: 2, loop: true, start: 'power', tracks: [{ id: 't', part: led, property: 'level', keys: [{ at: 0, value: 0, ease: 'linear' }, { at: 1, value: 100, ease: 'linear' }, { at: 2, value: 0, ease: 'linear' }] }] });
    c.program.ast = seq;
    const { program, issues } = lower(c);
    expect(issues.filter((i) => i.level === 'error')).toEqual([]);
    expect(JSON.stringify(program.scripts[0])).toContain('"interp"');
  });
});

describe('ExpEYES', () => {
  it('programs and simulates an ExpEYES', () => {
    const c: Circuit = {
      id: 'e1', name: 'ExpEYES', board: 'expeyes', boardAt: { x: 0, y: 240 }, breadboard: 'half', breadboardAt: { x: 0, y: 0 }, run: 'runner',
      parts: [{ id: 'r', type: 'resistor', name: 'R1', x: 20, y: 50, rotation: 0, props: { ohms: 1000 } }],
      wires: [
        { id: 'w1', a: ['board', 'PV1'], b: ['board', 'A3'], color: '#e5484d' },
        { id: 'w2', a: ['board', 'SEN'], b: ['bb', 'b1'], color: '#3e63dd' },
        { id: 'w3', a: ['bb', 'b5'], b: ['board', 'GND.3'], color: '#1b1f24' },
        { id: 'w4', a: ['board', 'SQ1'], b: ['board', 'IN2'], color: '#8e4ec6' },
      ],
      program: { mode: 'blocks', blocks: { blocks: { languageVersion: 0, blocks: [{ type: 'ex_on_start', inputs: { DO: { block: { type: 'ee_set', fields: { OUT: 'PV1' }, inputs: { VALUE: { shadow: { type: 'math_number', fields: { NUM: 2.5 } } } }, next: { block: { type: 'ex_print', inputs: { VALUE: { block: { type: 'ee_read', fields: { READ: 'RES' } } } } } } } } } }] } } },
    };
    withAst(c);
    const { program, issues } = lower(c);
    expect(issues.filter((i) => i.level === 'error')).toEqual([]);
    expect(program.config).toContainEqual({ op: 'eein', ch: 'RES' });
    expect(program.scripts[0].body[0]).toEqual({ op: 'ee', out: 'PV1', v: 2.5 });
    const nl = netlist(c);
    const st = emptySim();
    st.pins.PV1 = { m: 'out', a: 2.5 };
    st.pins.SQ1 = { m: 'out', a: 2.5, f: 440 };
    const r = readInputs(nl, st);
    expect(r.dev['ee:A3']).toBeCloseTo(2.5);
    expect(Math.abs(r.dev['ee:RES'] - 1000)).toBeLessThan(5);
    expect(r.dev['ee:IN2']).toBe(440);
  });
});

describe('code generation', () => {
  const c = withAst(testCircuit());
  const { program } = lower(c);

  it('writes an Arduino sketch that compiles', () => {
    const g = toArduino(program, 'Test bench');
    expect(g.libs).toEqual(expect.arrayContaining(['Servo', 'Adafruit NeoPixel']));
    expect(g.code).toContain('const int LED1 = 9;');
    expect(g.code).toContain('const int DIAL1 = A0;');
    mkdirSync(join(OUT, 'TestBench'), { recursive: true });
    const ino = join(OUT, 'TestBench', 'TestBench.ino');
    writeFileSync(ino, g.code);
    const build = process.env.OEX_AVR_BUILD;
    if (build && existsSync(build)) {
      const out = execFileSync(build, [ino, 'uno', join(OUT, 'avr')], { encoding: 'utf8' });
      expect(out).toMatch(/TestBench\.elf/);
    }
  });

  it('writes a MicroPython program that runs', () => {
    const pico: Circuit = { ...withAst(testCircuit()), board: 'pico' };
    // The Pico has its analogue pins elsewhere: move the dial and LCD.
    for (const w of pico.wires) {
      if (w.a[1] === 'A0') w.a = ['board', 'GP26'];
      for (const end of [w.a, w.b]) {
        if (end[0] !== 'board') continue;
        const map: Record<string, string> = { '5V': 'VBUS', GND: 'GND', D9: 'GP9', D2: 'GP2', D8: 'GP8', D10: 'GP10', D6: 'GP6', A4: 'GP4', A5: 'GP5', D11: 'GP11', D12: 'GP12', D7: 'GP7', D4: 'GP14', D5: 'GP15' };
        if (map[end[1]]) end[1] = map[end[1]];
      }
    }
    const lo = lower(pico);
    expect(lo.issues.filter((i) => i.level === 'error')).toEqual([]);
    const g = toMicroPython(lo.program, 'Test bench');
    const file = join(OUT, 'main.py');
    writeFileSync(file, g.code);
    let py = '';
    try {
      py = execFileSync('python3', ['-c', 'print(1)'], { encoding: 'utf8' });
    } catch {
      return;
    }
    if (!py) return;
    execFileSync('python3', ['-I', '-m', 'py_compile', file]);
    const sim = join(__dirname, '..', 'circuits', 'mpy_sim.py');
    const out = execFileSync('python3', ['-I', sim, file, '1.6', 'pin2=1', 'pin2=0@0.6', 'adc26=300', 'adc26=700@0.8'], { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
    const lines = out.trim().split(/\r?\n/); // Windows prints \r\n
    const log: any[][] = JSON.parse(lines[lines.length - 1]);
    const prints = lines.slice(0, -1);
    expect(prints).toContain('ready');
    expect(prints).toContain('@pressed 1');
    expect(log.some(([, op, pin]) => op === 'dw' && pin === 9) || log.some(([, op, pin]) => op === 'duty' && pin === 9)).toBe(true);
    expect(log.some(([, op, pin]) => op === 'neo' && pin === 6)).toBe(true);
    expect(log.some(([, op, addr]) => op === 'i2c-w' && addr === 39)).toBe(true);
    expect(log.some(([, op, pin]) => op === 'freq' && pin === 10)).toBe(true);
  });

  it('lists parts and wiring steps', () => {
    const bom = billOfMaterials(c);
    expect(bom[0]).toEqual({ item: 'Arduino Uno', qty: 1 });
    expect(bom.find((b) => b.item.startsWith('Resistor 220'))?.qty).toBe(1);
    const steps = wiringGuide(c);
    expect(steps.some((s) => /Push LED1 \(LED, red\) into the breadboard: \+ \(long leg\) in d14/.test(s))).toBe(true);
    expect(steps.some((s) => /UNO R3 pin D9 → breadboard a10/.test(s))).toBe(true);
  });
});
