import { describe, it, expect } from 'vitest';
import { loadMicroPython } from '@micropython/micropython-webassembly-pyscript/micropython.mjs';
import { bridge, printLine, runProgram, type SyncIo } from '../../src/circuits/code/mpy';
import type { Inputs } from '../../src/circuits/code/arduino';
import type { Devices } from '../../src/circuits/code/devices';
import { lower } from '../../src/circuits/lower';
import { toMicroPython } from '../../src/circuits/codegen';
import { netlist } from '../../src/circuits/netlist';
import { devicesOf } from '../../src/circuits/code/devices';
import { testCircuit } from './circuits.fixture';
import { compileBlocks, compileProgram } from '../../src/circuits/compile';
import { STARTERS } from '../../src/studio/circuits/starters';

function withAst(c: Circuit): Circuit {
  c.program.ast = compileBlocks(c.program.blocks);
  return c;
}
import type { Circuit } from '../../src/shared/model';

const pico = (extra: Partial<Devices> = {}): Devices => ({
  board: 'pico', volts: 3.3, pins: Array.from({ length: 29 }, (_, i) => ({ id: `GP${i}`, num: i, adc: i >= 26, pwm: true })), led: 25,
  lcd: [], seg: [], us: [], dht: [], neo: [], servo: [], buzzer: [], ...extra,
});

/** Runs a MicroPython program on simulated time (sleeps advance the clock at once). */
async function run(code: string, ms: number, dev: Devices, inputs?: (t: number, i: Inputs) => void) {
  let now = 0;
  const ops: any[] = [];
  const inp: Inputs = { din: {}, ain: {}, dev: {}, msgs: [] };
  let stopped = false;
  const io: SyncIo = {
    send: (op) => ops.push({ t: Math.round(now), ...op }),
    inputs: () => inp,
    now: () => now,
    sync: (wait) => {
      now += wait;
      inputs?.(now, inp);
      if (now >= ms) {
        stopped = true;
        throw new Error('__stop');
      }
    },
    stopped: () => stopped,
  };
  const errors: string[] = [];
  const b = bridge(io, dev);
  const mp = await loadMicroPython({ stdout: (l: string) => printLine(io, l), stderr: (l: string) => errors.push(l), stdin: b.stdin });
  try {
    runProgram(mp, code, io, dev, b);
  } catch (e) {
    if (!String(e).includes('__stop')) throw e;
  }
  return { ops, printed: ops.filter((o) => o.op === 'print').map((o) => o.text), errors };
}

describe('MicroPython in the simulator', () => {
  it('blinks with time.sleep, reads a button with its pull-up and a dial on an ADC', async () => {
    const r = await run(`
from machine import Pin, ADC
import time
led = Pin(25, Pin.OUT)
btn = Pin(14, Pin.IN, Pin.PULL_UP)
dial = ADC(0)
for i in range(3):
    led.on()
    time.sleep(0.5)
    led.off()
    time.sleep_ms(500)
print(btn.value(), dial.read_u16() // 64)
`, 5000, pico(), (t, i) => { i.din.GP14 = t >= 2900 ? 0 : 1; i.ain.GP26 = 512; });
    const writes = r.ops.filter((o) => o.op === 'dw' && o.pin === 'GP25').map((o) => [o.t, o.v]);
    expect(writes).toEqual([[0, 0], [0, 1], [500, 0], [1000, 1], [1500, 0], [2000, 1], [2500, 0]]);
    expect(r.printed).toEqual(['0 512']);
  });

  it('drives PWM, servos, tones, NeoPixels and a DHT; asyncio tasks run side by side', async () => {
    const r = await run(`
from machine import Pin, PWM
import neopixel, dht, asyncio
led = PWM(Pin(15), freq=1000, duty_u16=32768)
servo = PWM(Pin(16), freq=50)
servo.duty_u16(int((500 + 90 * 2000 / 180) * 65535 / 20000))
bz = PWM(Pin(17))
bz.freq(440)
bz.duty_u16(32768)
np = neopixel.NeoPixel(Pin(12), 3)
np[0] = (255, 0, 0)
np.fill((0, 0, 255))
np[1] = (0, 255, 0)
np.write()
d = dht.DHT22(Pin(7))
d.measure()
print(d.temperature())
async def a():
    for i in range(3):
        print("a", i)
        await asyncio.sleep_ms(100)
async def b():
    await asyncio.sleep_ms(50)
    print("b")
async def main():
    asyncio.create_task(b())
    await a()
asyncio.run(main())
print("done")
`, 2000, pico({ servo: [16], buzzer: [17], neo: [{ pin: 12, id: 'GP12', count: 3 }] }), (_t, i) => { i.dev['dht:GP7:t'] = 21.5; });
    expect(r.errors).toEqual([]);
    expect(r.ops.find((o) => o.op === 'pw' && o.pin === 'GP15')!.v).toBeCloseTo(50, 0);
    expect(r.ops.find((o) => o.op === 'sv' && o.pin === 'GP16')!.v).toBeCloseTo(90, 0);
    expect(r.ops.find((o) => o.op === 'tn' && o.pin === 'GP17')!.f).toBe(440);
    expect(r.ops.find((o) => o.op === 'show')!.px).toEqual([0x0000ff, 0x00ff00, 0x0000ff]);
    expect(r.printed).toEqual(['21.5', 'a 0', 'b', 'a 1', 'a 2', 'done']);
  });

  it('runs the MicroPython the code generator writes: events, NeoPixels, the LCD over I2C, the servo', async () => {
    const c: Circuit = { ...withAst(testCircuit()), board: 'pico' };
    for (const w of c.wires) for (const end of [w.a, w.b]) {
      if (end[0] !== 'board') continue;
      const map: Record<string, string> = { '5V': 'VBUS', GND: 'GND', D9: 'GP9', D2: 'GP2', D8: 'GP8', D10: 'GP10', D6: 'GP6', A4: 'GP4', A5: 'GP5', D11: 'GP11', D12: 'GP12', D7: 'GP7', D4: 'GP14', D5: 'GP15', A0: 'GP26' };
      if (map[end[1]]) end[1] = map[end[1]];
    }
    const lo = lower(c);
    const code = toMicroPython(lo.program, 'Test bench').code;
    const dev = devicesOf(netlist(c));
    const r = await run(code, 1500, dev, (t, i) => { i.din.GP2 = t >= 600 && t < 800 ? 0 : 1; i.ain.GP26 = t < 900 ? 300 : 700; i.dev['us:GP11'] = 30; });
    expect(r.errors).toEqual([]);
    expect(r.printed).toContain('ready');
    expect(r.ops.some((o) => o.op === 'emit' && o.name === 'pressed')).toBe(true);
    expect(r.ops.some((o) => o.op === 'show')).toBe(true);
    expect(r.ops.filter((o) => o.op === 'lcdtext' && o.row === 0).at(-1)?.text).toMatch(/^Count 1/);
    expect(r.ops.some((o) => o.op === 'sv' && o.pin === 'GP10')).toBe(true);
    expect(r.ops.filter((o) => o.op === 'segtext').at(-1)?.text.trim()).toBe('1');
  });
  it('runs the hands-on machine starters on a Pico: fill and launch, feel the buzz', async () => {
    const make = (id: string) => {
      const c = STARTERS.find((x) => x.id === id)!.make('pico');
      c.program.ast = compileProgram(c) ?? undefined;
      const lo = lower(c);
      return { code: toMicroPython(lo.program, id).code, dev: devicesOf(netlist(c)) };
    };
    const fl = make('fill-launch');
    let r = await run(fl.code, 7000, fl.dev, (t, i) => { i.din.GP16 = t >= 200 && t < 400 ? 0 : 1; });
    expect(r.errors).toEqual([]);
    const level = (pin: string, t: number) => {
      let v = 0;
      for (const o of r.ops) if (o.t <= t && o.pin === pin && (o.op === 'dw' || o.op === 'pw')) v = o.op === 'dw' ? o.v * 100 : o.v;
      return v;
    };
    expect(level('GP14', 100)).toBe(100);
    expect(level('GP15', 1500)).toBe(100);
    expect(level('GP15', 3600)).toBe(0);
    expect(level('GP13', 3800)).toBe(100);
    expect(level('GP13', 4200)).toBe(0);
    expect(level('GP14', 6500)).toBe(100);
    expect(r.ops.some((o) => o.op === 'emit' && o.name === 'launch')).toBe(true);
    const bz = make('buzz-dial');
    r = await run(bz.code, 1500, bz.dev, (t, i) => { i.ain.GP26 = t < 500 ? 256 : 767; });
    expect(r.errors).toEqual([]);
    expect(Math.abs(level('GP15', 1400) - 75)).toBeLessThan(3);
    expect(r.ops.filter((o) => o.op === 'segtext').at(-1)?.text.trim()).toBe('75');
  });
});
