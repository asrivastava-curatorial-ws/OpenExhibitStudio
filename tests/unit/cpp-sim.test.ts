import { describe, it, expect } from 'vitest';
import { compileSketch, type Target } from '../../src/circuits/code/cpp';
import { Sketch, type Inputs } from '../../src/circuits/code/arduino';
import type { Devices } from '../../src/circuits/code/devices';
import { LcdDecoder, Tm1637Decoder } from '../../src/circuits/code/devices';

function devices(board = 'uno', extra: Partial<Devices> = {}): Devices {
  const pins = board === 'uno'
    ? [...Array.from({ length: 14 }, (_, i) => ({ id: `D${i}`, num: i, pwm: [3, 5, 6, 9, 10, 11].includes(i) })), ...Array.from({ length: 6 }, (_, i) => ({ id: `A${i}`, num: 14 + i, adc: true }))]
    : Array.from({ length: 40 }, (_, i) => ({ id: `GPIO${i}`, num: i, adc: i >= 32, pwm: true }));
  return { board, volts: board === 'uno' ? 5 : 3.3, pins, led: board === 'uno' ? 13 : 2, lcd: [], seg: [], us: [], dht: [], neo: [], servo: [], buzzer: [], ...extra };
}

function target(board = 'uno'): Target {
  const pinNames: Record<string, number> = { LED_BUILTIN: board === 'uno' ? 13 : 2 };
  if (board === 'uno') for (let i = 0; i < 6; i++) pinNames[`A${i}`] = 14 + i;
  return { board, pinNames };
}

/** Runs a sketch for `ms` of simulated time; returns what it did and printed. */
function run(src: string, ms: number, o: { board?: string; dev?: Partial<Devices>; inputs?: (t: number, i: Inputs) => void } = {}) {
  const board = o.board ?? 'uno';
  const c = compileSketch(src, target(board));
  let now = 0;
  const ops: any[] = [];
  const inputs: Inputs = { din: {}, ain: {}, dev: {}, msgs: [] };
  const io = { send: (op: any) => ops.push({ t: now, ...op }), inputs: () => inputs, now: () => now };
  const sk = new Sketch(c.js, io, devices(board, o.dev), c.lineMap);
  while (now < ms) {
    o.inputs?.(now, inputs);
    const st = sk.slice(0);
    if (st.state === 'error') throw new Error(st.error);
    if (st.state === 'done') break;
    if (st.state === 'sleeping') now = Math.min(ms, Math.max(now + 1, sk.rt.wakeAt));
    else now += 1;
  }
  const printed = ops.filter((x) => x.op === 'print').map((x) => x.text);
  return { ops, printed, js: c.js };
}

describe('Arduino C++ in the simulator', () => {
  it('blinks: pin modes, writes and delays in time', () => {
    const r = run(`
      void setup() { pinMode(LED_BUILTIN, OUTPUT); }
      void loop() { digitalWrite(LED_BUILTIN, HIGH); delay(500); digitalWrite(LED_BUILTIN, LOW); delay(500); }`, 2100);
    expect(r.ops[0]).toMatchObject({ op: 'mode', pin: 'D13', mode: 'out' });
    const writes = r.ops.filter((x) => x.op === 'dw').map((x) => [x.t, x.v]);
    expect(writes.slice(0, 5)).toEqual([[0, 1], [500, 0], [1000, 1], [1500, 0], [2000, 1]]);
  });

  it('keeps C integer behaviour: 16-bit int on an Uno, unsigned wrap, integer division, printing', () => {
    const src = `
      void setup() {
        Serial.begin(9600);
        int x = 30000; x = x + 10000; Serial.println(x);
        unsigned long t = 0; t = t - 1; Serial.println(t);
        Serial.println(7 / 2); Serial.println(7.0 / 2); Serial.println(-7 / 2); Serial.println(7 % 3);
        byte b = 250; b += 10; Serial.println(b);
        char c = 'A'; Serial.println(c); Serial.println(c + 1); Serial.println((char)(c + 2));
        Serial.println(255, HEX); Serial.println(5, BIN); Serial.println(3.14159, 3);
        float f = 10 / 4; Serial.println(f);
        long big = 100000L * 3; Serial.println(big);
        Serial.print("a"); Serial.print('b'); Serial.println();
      }
      void loop() {}`;
    expect(run(src, 10).printed).toEqual(['-25536', '4294967295', '3', '3.50', '-3', '1', '4', 'A', '66', 'C', 'FF', '101', '3.142', '2.00', '300000', 'ab']);
    expect(run(src, 10, { board: 'esp32' }).printed[0]).toBe('40000');
  });

  it('runs Strings, arrays, structs with methods, references, pointers and C strings', () => {
    const r = run(`
      #define COUNT 3
      struct P { int x, y; int sum() { return x + y; } };
      void swapI(int &a, int &b) { int t = a; a = b; b = t; }
      int total(const int *a, int n) { int s = 0; for (int i = 0; i < n; i++) s += a[i]; return s; }
      P mk(int a, int b) { P p = {a, b}; return p; }
      void bump(P &p) { p.x++; }
      void setup() {
        Serial.begin(9600);
        int a = 1, b = 2; swapI(a, b); Serial.println(a * 10 + b);
        int arr[COUNT] = {3, 4, 5}; Serial.println(total(arr, COUNT));
        P p = mk(5, 6); bump(p); Serial.println(p.sum());
        char buf[16]; sprintf(buf, "v=%d %s", 42, "ok"); Serial.println(buf); Serial.println(strlen(buf));
        String s = "Hello"; s += ' '; s += 42; s.toUpperCase(); Serial.println(s); Serial.println(s.length());
        Serial.println(s.substring(1, 3) + "!" + String(2.5, 1));
        int *q = &arr[1]; *q = 9; q++; Serial.println(arr[1] + *q);
        int m[2][3] = {{1, 2, 3}, {4, 5, 6}}; Serial.println(m[1][2] * 10 + m[0][1]);
        static int calls = 0; calls++;
        switch (calls) { case 1: Serial.println("one"); break; default: Serial.println("more"); }
        Serial.println(sizeof(arr) / sizeof(arr[0]));
      }
      void loop() {}`, 10);
    expect(r.printed).toEqual(['21', '12', '12', 'v=42 ok', '7', 'HELLO 42', '8', 'EL!2.5', '14', '62', 'one', '3']);
  });

  it('reads buttons and dials, plays tones, and turns a servo', () => {
    const r = run(`
      #include <Servo.h>
      #define NOTE_C5 523
      Servo s;
      const int melody[] = {NOTE_C5, 659, 784};
      void setup() { pinMode(2, INPUT_PULLUP); s.attach(9); }
      void loop() {
        if (digitalRead(2) == LOW) { for (int i = 0; i < 3; i++) { tone(8, melody[i], 100); delay(120); } }
        s.write(map(analogRead(A0), 0, 1023, 0, 180));
        delay(50);
      }`, 600, { inputs: (t, i) => { i.din.D2 = t >= 200 && t < 300 ? 0 : 1; i.ain.A0 = t < 300 ? 0 : 1023; } });
    const tones = r.ops.filter((x) => x.op === 'tn').map((x) => x.f);
    expect(tones).toEqual([523, 659, 784]);
    const angles = r.ops.filter((x) => x.op === 'sv').map((x) => x.v);
    expect(angles[0]).toBe(0);
    expect(angles.at(-1)).toBe(180);
    expect(r.ops.find((x) => x.op === 'mode' && x.pin === 'D9')).toMatchObject({ mode: 'servo' });
  });

  it('drives NeoPixels, an I2C LCD, a TM1637 display, a DHT sensor and a distance sensor', () => {
    const r = run(`
      #include <Adafruit_NeoPixel.h>
      #include <LiquidCrystal_I2C.h>
      #include <TM1637Display.h>
      #include <DHT.h>
      #include <NewPing.h>
      Adafruit_NeoPixel strip(4, 6, NEO_GRB + NEO_KHZ800);
      LiquidCrystal_I2C lcd(0x27, 16, 2);
      TM1637Display disp(4, 5);
      DHT dht(7, DHT22);
      NewPing sonar(11, 12, 200);
      void setup() {
        strip.begin(); strip.setPixelColor(0, strip.Color(255, 0, 0)); strip.fill(0x00FF00, 1, 2); strip.show();
        lcd.init(); lcd.backlight(); lcd.setCursor(0, 1); lcd.print("T="); lcd.print(dht.readTemperature(), 1);
        disp.showNumberDec(42);
        Serial.begin(9600); Serial.println(sonar.ping_cm());
      }
      void loop() {}`, 20, { dev: { lcd: [0x27] }, inputs: (_t, i) => { i.dev['dht:D7:t'] = 23.5; i.dev['us:D11'] = 37; } });
    expect(r.ops.find((x) => x.op === 'neo')).toMatchObject({ pin: 'D6', count: 4 });
    expect(r.ops.find((x) => x.op === 'show')!.px).toEqual([0xff0000, 0x00ff00, 0x00ff00, 0]);
    expect(r.ops.filter((x) => x.op === 'lcdtext' && x.row === 1).at(-1)!.text).toBe('T=23.5');
    expect(r.ops.filter((x) => x.op === 'segtext').at(-1)!.text).toBe('  42');
    expect(r.printed).toEqual(['37']);
  });

  it('decodes an LCD driven through Wire and a TM1637 bit-banged on two pins', () => {
    const lines: string[][] = [];
    const lcd = new LcdDecoder((l) => lines.push(l));
    const nib = (v: number, rs: number) => { const b = (v & 0xf0) | rs | 0x08; lcd.byte(b | 4); lcd.byte(b); };
    const byte = (v: number, rs: number) => { nib(v & 0xf0, rs); nib((v << 4) & 0xf0, rs); };
    for (let i = 0; i < 3; i++) nib(0x30, 0);
    nib(0x20, 0);
    for (const c of [0x28, 0x0c, 0x01, 0x06]) byte(c, 0);
    byte(0x80 | 0x40, 0);
    for (const ch of 'Hi there') byte(ch.charCodeAt(0), 1);
    expect(lines.at(-1)).toEqual(['', 'Hi there']);

    // The same through a sketch: Wire writes to a backpack, and a segment display on pins 4 and 5.
    const r = run(`
      #include <Wire.h>
      void nib(uint8_t a, uint8_t v, uint8_t rs) { v = (v & 0xF0) | rs | 0x08; Wire.beginTransmission(a); Wire.write(v | 0x04); Wire.endTransmission(); Wire.beginTransmission(a); Wire.write(v); Wire.endTransmission(); }
      void lb(uint8_t a, uint8_t b, uint8_t rs) { nib(a, b & 0xF0, rs); nib(a, b << 4, rs); }
      void segLine(int pin, bool high) { if (high) pinMode(pin, INPUT); else { pinMode(pin, OUTPUT); digitalWrite(pin, LOW); } delayMicroseconds(40); }
      void segWrite(int clk, int dio, uint8_t b) {
        for (int i = 0; i < 8; i++) { segLine(clk, false); segLine(dio, b & 1); b >>= 1; segLine(clk, true); }
        segLine(clk, false); segLine(dio, true); segLine(clk, true); segLine(clk, false);
      }
      void segSend(int clk, int dio, const uint8_t *d, int n) {
        segLine(dio, true); segLine(clk, true); segLine(dio, false);
        for (int i = 0; i < n; i++) segWrite(clk, dio, d[i]);
        segLine(clk, false); segLine(dio, false); segLine(clk, true); segLine(dio, true);
      }
      void setup() {
        Wire.begin();
        for (int i = 0; i < 3; i++) nib(0x27, 0x30, 0);
        nib(0x27, 0x20, 0); lb(0x27, 0x28, 0); lb(0x27, 0x0C, 0); lb(0x27, 0x01, 0);
        const char *t = "Score"; for (int i = 0; t[i]; i++) lb(0x27, t[i], 1);
        uint8_t cmd = 0x40; segSend(4, 5, &cmd, 1);
        uint8_t d[5] = {0xC0, 0x06, 0x5b, 0x4f, 0x66}; segSend(4, 5, d, 5);
        cmd = 0x8F; segSend(4, 5, &cmd, 1);
      }
      void loop() {}`, 50, { dev: { lcd: [0x27], seg: [{ clk: 4, dio: 5, clkId: 'D4' }] } });
    expect(r.ops.filter((x) => x.op === 'lcdtext' && x.row === 0).at(-1)!.text).toBe('Score');
    expect(r.ops.filter((x) => x.op === 'segtext').at(-1)!.text).toBe('1234');
    const seg = new Tm1637Decoder(() => {});
    expect(seg.digits).toEqual([0, 0, 0, 0]);
  });

  it('sends exhibit events from @lines and reads messages from Serial; reports errors with line numbers', () => {
    const r = run(`
      String line;
      void setup() { Serial.begin(115200); Serial.println("@ready 1"); }
      void loop() {
        while (Serial.available()) { char c = Serial.read(); if (c == '\\n') { Serial.println("got " + line); line = ""; } else line += c; }
        delay(10);
      }`, 100, { inputs: (t, i) => { if (t === 20) i.msgs.push('go 5'); } });
    expect(r.ops.find((x) => x.op === 'emit')).toMatchObject({ name: 'ready', value: 1 });
    expect(r.printed).toContain('got go 5');
    expect(() => compileSketch('void setup() {\n  int a = 1;\n  b = 2;\n}\nvoid loop() {}', target())).toThrow(/line 3: “b” is not declared/);
    expect(() => run('void setup() { int a[2]; int *p = &a[0]; Serial.println(digitalRead(99)); }\nvoid loop() {}', 5)).toThrow(/pin 99 does not exist/);
  });

  it('resumes inside loops (case labels in loops), as the scripts in generated code do', () => {
    const r = run(`
      struct Task { int pc; unsigned long at; bool on; };
      Task T;
      #define BEGIN(t) switch ((t).pc) { case 0:
      #define WAIT(t, ms) do { (t).at = millis() + (ms); (t).pc = __LINE__; case __LINE__: if ((long)(millis() - (t).at) < 0) return; } while (0)
      #define END(t) } (t).on = false; (t).pc = 0
      int i = 0;
      void s0() {
        BEGIN(T);
        for (i = 0; i < 3; i++) {
          Serial.println(i);
          WAIT(T, 100);
        }
        Serial.println("end");
        END(T);
      }
      void setup() { Serial.begin(9600); T.on = true; }
      void loop() { if (T.on) s0(); }`, 1000);
    expect(r.printed).toEqual(['0', '1', '2', 'end']);
  });
});

import { lower } from '../../src/circuits/lower';
import { toArduino } from '../../src/circuits/codegen';
import { netlist } from '../../src/circuits/netlist';
import { devicesOf } from '../../src/circuits/code/devices';
import { compileBlocks } from '../../src/circuits/compile';
import { testCircuit } from './circuits.fixture';

describe('the Arduino code the generator writes, simulated', () => {
  it('runs: scripts side by side, events, the LCD, the 4-digit display, NeoPixels, the servo and tones', () => {
    const c = testCircuit();
    c.program.ast = compileBlocks(c.program.blocks);
    const code = toArduino(lower(c).program, 'Test bench').code;
    const dev = devicesOf(netlist(c));
    const comp = compileSketch(code, target('uno'));
    let now = 0;
    const ops: any[] = [];
    const inputs: Inputs = { din: { D2: 1 }, ain: { A0: 300 }, dev: { 'us:D11': 30, 'dht:D7:t': 24.5 }, msgs: [] };
    const sk = new Sketch(comp.js, { send: (op) => ops.push({ t: now, ...op }), inputs: () => inputs, now: () => now }, dev, comp.lineMap);
    while (now < 2600) {
      inputs.din.D2 = now >= 600 && now < 800 ? 0 : 1;
      inputs.ain.A0 = now < 900 ? 300 : 700;
      const st = sk.slice(0);
      if (st.state === 'error') throw new Error(st.error);
      now += st.state === 'sleeping' ? Math.max(1, sk.rt.wakeAt - now) : 1;
    }
    const printed = ops.filter((o) => o.op === 'print').map((o) => o.text);
    expect(printed).toContain('ready');
    expect(ops.some((o) => o.op === 'emit' && o.name === 'pressed' && o.value === 1)).toBe(true);
    expect(ops.filter((o) => o.op === 'lcdtext' && o.row === 0).at(-1)?.text).toBe('Count 1');
    expect(ops.filter((o) => o.op === 'lcdtext' && o.row === 1).at(-1)?.text).toBe('24.5 C');
    expect(ops.filter((o) => o.op === 'segtext').at(-1)?.text.trim()).toBe('1');
    expect(ops.some((o) => o.op === 'show')).toBe(true);
    expect(ops.some((o) => o.op === 'sv' && o.pin === 'D10')).toBe(true);
    expect(ops.filter((o) => o.op === 'tn').map((o) => o.f)).toContain(523);
  });
});
