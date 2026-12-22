// Ready-made circuits to start from: wired on a half breadboard for the chosen board, each with
// a small program.
import type { BoardId, Circuit, CircuitPart, Wire } from '../../shared/model';
import { BUILTIN_LED, PARTS } from '../../circuits/parts';
import { makeCircuit, newId } from '../../circuits/make';

interface Pins {
  led: string;
  led2: string;
  led3: string;
  button: string;
  buzzer: string;
  servo: string;
  adc?: string;
  neo: string;
  vcc: string;
  v5: string;
}

const PINS: Record<BoardId, Pins> = {
  uno: { led: 'D9', led2: 'D10', led3: 'D11', button: 'D2', buzzer: 'D8', servo: 'D10', adc: 'A0', neo: 'D6', vcc: '5V', v5: '5V' },
  nano: { led: 'D9', led2: 'D10', led3: 'D11', button: 'D2', buzzer: 'D8', servo: 'D10', adc: 'A0', neo: 'D6', vcc: '5V', v5: '5V' },
  mega: { led: 'D9', led2: 'D10', led3: 'D11', button: 'D2', buzzer: 'D8', servo: 'D10', adc: 'A0', neo: 'D6', vcc: '5V', v5: '5V' },
  esp32: { led: 'GPIO25', led2: 'GPIO26', led3: 'GPIO27', button: 'GPIO14', buzzer: 'GPIO26', servo: 'GPIO13', adc: 'GPIO34', neo: 'GPIO4', vcc: '3V3', v5: 'VIN' },
  esp8266: { led: 'D5', led2: 'D6', led3: 'D7', button: 'D6', buzzer: 'D7', servo: 'D1', adc: 'A0', neo: 'D2', vcc: '3V3', v5: 'VIN' },
  pico: { led: 'GP15', led2: 'GP14', led3: 'GP13', button: 'GP16', buzzer: 'GP17', servo: 'GP18', adc: 'GP26', neo: 'GP12', vcc: '3V3', v5: 'VBUS' },
  rpi: { led: 'GPIO18', led2: 'GPIO23', led3: 'GPIO24', button: 'GPIO17', buzzer: 'GPIO27', servo: 'GPIO12', neo: 'GPIO10', vcc: '3V3', v5: '5V' },
  expeyes: { led: 'OD1', led2: 'OD1', led3: 'OD1', button: 'IN2', buzzer: 'SQ1', servo: 'SQ1', neo: 'OD1', vcc: '5V', v5: '5V' },
};
const MCU: BoardId[] = ['uno', 'nano', 'mega', 'esp32', 'esp8266', 'pico', 'rpi'];
/** Boards with an analogue input (all but the Raspberry Pi and ExpEYES). */
const ADC: BoardId[] = ['uno', 'nano', 'mega', 'esp32', 'esp8266', 'pico'];

/** More pins for the bigger starters: three inputs, a clock and data pair, and a spare output. */
const MORE: Record<BoardId, { ins: [string, string, string]; clk: string; dio: string; spare: string }> = {
  uno: { ins: ['D2', 'D3', 'D4'], clk: 'D3', dio: 'D4', spare: 'D5' },
  nano: { ins: ['D2', 'D3', 'D4'], clk: 'D3', dio: 'D4', spare: 'D5' },
  mega: { ins: ['D2', 'D3', 'D4'], clk: 'D3', dio: 'D4', spare: 'D5' },
  esp32: { ins: ['GPIO14', 'GPIO32', 'GPIO33'], clk: 'GPIO18', dio: 'GPIO19', spare: 'GPIO23' },
  esp8266: { ins: ['D1', 'D2', 'D0'], clk: 'D1', dio: 'D2', spare: 'D1' },
  pico: { ins: ['GP16', 'GP17', 'GP18'], clk: 'GP2', dio: 'GP3', spare: 'GP11' },
  rpi: { ins: ['GPIO17', 'GPIO22', 'GPIO5'], clk: 'GPIO5', dio: 'GPIO6', spare: 'GPIO25' },
  expeyes: { ins: ['IN2', 'IN2', 'IN2'], clk: 'OD1', dio: 'OD1', spare: 'OD1' },
};

const ROW_Y: Record<string, number> = { a: 50, b: 60, c: 70, d: 80, e: 90, f: 120, g: 130, h: 140, i: 150, j: 160 };
const hx = (col: number) => 20 + (col - 1) * 10;
const rail = (col: number) => ((col - 1) % 6 === 5 ? col - 1 : col);

class Builder {
  c: Circuit;
  pins: Pins;
  constructor(name: string, board: BoardId) {
    this.c = makeCircuit(name, board);
    this.c.breadboard = 'half';
    this.c.breadboardAt = { x: 0, y: 0 };
    this.c.boardAt = { x: 0, y: 240 };
    this.pins = PINS[board];
    this.wire(['board', 'GND'], ['bb', 'tn1'], '#1b1f24');
    this.wire(['board', this.pins.vcc], ['bb', 'tp1'], '#e5484d');
  }
  part(type: string, name: string, x: number, y: number, props: Record<string, any> = {}): CircuitPart {
    const p: CircuitPart = { id: newId('p'), type, name, x, y, rotation: 0, props: { ...structuredClone(PARTS[type].props), ...props } };
    this.c.parts.push(p);
    return p;
  }
  wire(a: [string, string], b: [string, string], color = '#3e63dd'): void {
    const w: Wire = { id: newId('w'), a, b, color };
    this.c.wires.push(w);
  }
  /** An LED with its resistor: pin → a<col>, resistor b<col>…b<col+4>, LED in d<col+4>/d<col+5>, − to GND. */
  led(col: number, pin: string, name: string, color: string): CircuitPart {
    this.part('resistor', `R${name.replace(/\D/g, '') || 1}`, hx(col), ROW_Y.b, { ohms: this.c.board === 'uno' || this.c.board === 'nano' || this.c.board === 'mega' ? 220 : 100 });
    const led = this.part('led', name, hx(col + 4), ROW_Y.d, { color });
    this.wire(['board', pin], ['bb', `a${col}`], '#f76b15');
    this.wire(['bb', `a${col + 5}`], ['bb', `tn${rail(col + 5)}`], '#1b1f24');
    return led;
  }
  button(col: number, pin: string, name: string): CircuitPart {
    const b = this.part('button', name, hx(col), ROW_Y.e);
    this.wire(['board', pin], ['bb', `a${col}`], '#30a46c');
    this.wire(['bb', `j${col + 2}`], ['bb', `tn${rail(col + 2)}`], '#1b1f24');
    return b;
  }
  buzzer(col: number, pin: string): CircuitPart {
    const b = this.part('buzzer', 'BUZZER1', hx(col), ROW_Y.e);
    this.wire(['board', pin], ['bb', `a${col}`], '#8e4ec6');
    this.wire(['bb', `a${col + 2}`], ['bb', `tn${rail(col + 2)}`], '#1b1f24');
    return b;
  }
  pot(col: number, pin: string): CircuitPart {
    const p = this.part('pot', 'DIAL1', hx(col), ROW_Y.e);
    this.wire(['bb', `a${col}`], ['bb', `tp${rail(col)}`], '#e5484d');
    this.wire(['bb', `a${col + 2}`], ['bb', `tn${rail(col + 2)}`], '#1b1f24');
    this.wire(['board', pin], ['bb', `a${col + 1}`], '#f5d90a');
    return p;
  }
  /** Wires to the GND (−) or + rail beside a column. */
  toGnd(a: [string, string], col: number): void {
    this.wire(a, ['bb', `tn${rail(col)}`], '#1b1f24');
  }
  toVcc(a: [string, string], col: number): void {
    this.wire(a, ['bb', `tp${rail(col)}`], '#e5484d');
  }
  /** A load switched on its low side: an N-channel MOSFET (G D S in e<col>…e<col+2>, a 10 kΩ pull-down on
   *  the gate) or an NPN transistor (E B C, a 1 kΩ base resistor), a flyback diode across the load, and the
   *  load's own supply. The pin drives the gate (base); the supply's − joins the board's GND. */
  lowSide(col: number, pin: string, kind: 'nmos' | 'npn', load: CircuitPart, supply: CircuitPart): CircuitPart {
    const q = this.part(kind, 'Q1', hx(col), ROW_Y.e, kind === 'nmos' ? { model: 'IRLZ44N' } : { model: '2N2222' });
    let drain: number;
    if (kind === 'nmos') {
      // Gate in col, drain col+1, source col+2; pull-down from the gate to col+4.
      this.wire(['board', pin], ['bb', `a${col}`], '#f76b15');
      this.part('resistor', 'R1', hx(col), ROW_Y.b, { ohms: 10000 });
      this.toGnd(['bb', `a${col + 4}`], col + 4);
      this.toGnd(['bb', `a${col + 2}`], col + 2);
      drain = col + 1;
    } else {
      // Emitter in col, base col+1, collector col+2; base resistor from col+1 to col+5.
      this.toGnd(['bb', `a${col}`], col);
      this.part('resistor', 'R1', hx(col + 1), ROW_Y.b, { ohms: 1000 });
      this.wire(['board', pin], ['bb', `a${col + 5}`], '#f76b15');
      drain = col + 2;
    }
    const plus = drain + 4;
    this.part('diode', 'D1', hx(drain), ROW_Y.c, { model: '1N4007' });
    this.wire([load.id, 'N'], ['bb', `a${drain}`], '#3e63dd');
    this.wire([load.id, 'P'], ['bb', `a${plus}`], '#e5484d');
    this.wire([supply.id, 'P'], ['bb', `b${plus}`], '#e5484d');
    this.toGnd([supply.id, 'N'], plus + 3);
    return q;
  }
  /** A MOSFET module above the breadboard switching a load from its own supply. */
  mosfetModule(name: string, x: number, y: number, pin: string, load: CircuitPart, supply: CircuitPart): CircuitPart {
    const m = this.part('mosmod', name, x, y);
    this.wire([m.id, 'SIG'], ['board', pin], '#f76b15');
    this.toGnd([m.id, 'GND'], (x - 20) / 10 + 2);
    this.wire([supply.id, 'P'], [m.id, 'VIN+'], '#e5484d');
    this.wire([supply.id, 'N'], [m.id, 'VIN-'], '#1b1f24');
    this.wire([m.id, 'OUT+'], [load.id, 'P'], '#e5484d');
    this.wire([m.id, 'OUT-'], [load.id, 'N'], '#3e63dd');
    return m;
  }
  /** A module above the breadboard, powered from a rail (or the 5 V pin) and wired to a pin. */
  module(type: string, name: string, x: number, pins: { vcc: string; gnd: string; sig: string }, pin: string, five = false, props: Record<string, any> = {}): CircuitPart {
    const m = this.part(type, name, x, -40, props);
    if (five) this.wire([m.id, pins.vcc], ['board', this.pins.v5], '#e5484d');
    else this.wire([m.id, pins.vcc], ['bb', `tp${rail((x - 20) / 10 + 1)}`], '#e5484d');
    this.wire([m.id, pins.gnd], ['bb', `tn${rail((x - 20) / 10 + 2)}`], '#1b1f24');
    this.wire([m.id, pins.sig], ['board', pin], '#f76b15');
    return m;
  }
}

// ---------------------------------------------------------------- program helpers (Blockly JSON)

const N = (v: number) => ({ shadow: { type: 'math_number', fields: { NUM: v } } });
const B = (b: any) => ({ block: b });
function chain(...list: any[]): any {
  for (let i = list.length - 2; i >= 0; i--) list[i].next = { block: list[i + 1] };
  return list[0];
}
const sw = (part: CircuitPart, state: 'on' | 'off') => ({ type: 'ex_switch', fields: { PART: part.id, STATE: state } });
const wait = (secs: number) => ({ type: 'ex_wait', inputs: { SECS: N(secs) } });
const emit = (name: string, value: number | any) => ({ type: 'ex_emit', fields: { NAME: name }, inputs: { VALUE: typeof value === 'number' ? N(value) : B(value) } });
const readOf = (part: CircuitPart, prop: string) => ({ type: 'ex_read', fields: { READ: `${part.id}:${prop}` } });
function program(...tops: any[]): any {
  tops.forEach((t, i) => Object.assign(t, { x: 20, y: 20 + i * 230 }));
  return { blocks: { languageVersion: 0, blocks: tops } };
}

export const STARTERS: { id: string; name: string; help: string; boards?: BoardId[]; make: (b: BoardId) => Circuit }[] = [
  {
    id: 'blink', name: 'Blink', help: 'The on-board LED blinks: the “hello world” of electronics.', boards: ['uno', 'nano', 'mega', 'esp32', 'esp8266', 'pico'],
    make: (board) => {
      const c = makeCircuit('Blink', board);
      c.program.blocks = program({ type: 'ex_on_start', inputs: { DO: B({ type: 'ex_forever', inputs: { DO: B(chain({ type: 'ex_switch', fields: { PART: BUILTIN_LED, STATE: 'toggle' } }, { type: 'ex_wait', inputs: { SECS: N(0.5) } })) } }) } });
      return c;
    },
  },
  {
    id: 'press', name: 'Press for light and sound', help: 'A button lights an LED and plays a note; the exhibit hears about each press.', boards: MCU,
    make: (board) => {
      const b = new Builder('Press for light and sound', board);
      const led = b.led(3, b.pins.led, 'LED1', 'green');
      const btn = b.button(12, b.pins.button, 'BUTTON1');
      const bz = b.buzzer(18, b.pins.buzzer);
      b.c.program.blocks = program(
        { type: 'ex_on_press', fields: { PART: btn.id, WHAT: 'pressed' }, inputs: { DO: B(chain({ type: 'ex_switch', fields: { PART: led.id, STATE: 'on' } }, { type: 'ex_note', fields: { PART: bz.id, NOTE: 'C5' }, inputs: { SECS: N(0.15) } }, { type: 'ex_emit', fields: { NAME: 'pressed' }, inputs: { VALUE: N(1) } })) } },
        { type: 'ex_on_press', fields: { PART: btn.id, WHAT: 'released' }, inputs: { DO: B({ type: 'ex_switch', fields: { PART: led.id, STATE: 'off' } }) } },
      );
      return b.c;
    },
  },
  {
    id: 'dial', name: 'Dial turns a servo', help: 'Turning a dial moves a servo arm and dims an LED.', boards: ['uno', 'nano', 'mega', 'esp32', 'esp8266', 'pico'],
    make: (board) => {
      const b = new Builder('Dial turns a servo', board);
      const led = b.led(3, b.pins.led, 'LED1', 'yellow');
      const dial = b.pot(12, b.pins.adc!);
      const servo = b.module('servo', 'SERVO1', 200, { vcc: 'VCC', gnd: 'GND', sig: 'SIG' }, b.pins.servo, true);
      const read = { type: 'ex_read', fields: { READ: `${dial.id}:value` } };
      b.c.program.blocks = program({
        type: 'ex_on_change', fields: { READ: `${dial.id}:value` },
        inputs: { DO: B(chain({ type: 'ex_angle', fields: { PART: servo.id }, inputs: { ANGLE: B({ type: 'ex_map', inputs: { VALUE: B(structuredClone(read)), FROM_LOW: N(0), FROM_HIGH: N(100), TO_LOW: N(0), TO_HIGH: N(180) } }) } }, { type: 'ex_level', fields: { PART: led.id }, inputs: { LEVEL: B(structuredClone(read)) } })) },
      });
      return b.c;
    },
  },
  {
    id: 'night', name: 'Night light', help: 'A NeoPixel ring glows when the room gets dark.', boards: ['uno', 'nano', 'mega', 'esp32', 'esp8266', 'pico'],
    make: (board) => {
      const b = new Builder('Night light', board);
      const light = b.module('light', 'LIGHT1', 40, { vcc: 'VCC', gnd: 'GND', sig: 'AO' }, b.pins.adc!);
      const ring = b.module('neopixel', 'RING1', 160, { vcc: 'VCC', gnd: 'GND', sig: 'DIN' }, b.pins.neo, true, { count: 12, layout: 'ring' });
      b.c.program.blocks = program(
        { type: 'ex_on_threshold', fields: { READ: `${light.id}:light`, DIR: 'below', VALUE: 30 }, inputs: { DO: B({ type: 'ex_color', fields: { PART: ring.id }, inputs: { COLOR: B({ type: 'ex_colour', fields: { COLOUR: '#ffc070' } }) } }) } },
        { type: 'ex_on_threshold', fields: { READ: `${light.id}:light`, DIR: 'above', VALUE: 40 }, inputs: { DO: B({ type: 'ex_show', fields: { PART: ring.id, WHAT: 'clear' } }) } },
      );
      return b.c;
    },
  },
  {
    id: 'traffic', name: 'Traffic light', help: 'Red, amber and green LEDs run a light sequence.', boards: MCU,
    make: (board) => {
      const b = new Builder('Traffic light', board);
      const red = b.led(2, b.pins.led, 'LED1', 'red');
      const amber = b.led(9, b.pins.led2, 'LED2', 'orange');
      const green = b.led(16, b.pins.led3, 'LED3', 'green');
      const on = (at: number, v: number) => ({ at, value: v, ease: 'step' as const });
      b.c.program.mode = 'sequence';
      b.c.program.sequence = {
        duration: 8, loop: true, start: 'power',
        tracks: [
          { id: newId('t'), part: red.id, property: 'level', keys: [on(0, 100), on(4, 0), on(7.99, 0)] },
          { id: newId('t'), part: amber.id, property: 'level', keys: [on(0, 0), on(3, 100), on(4, 0), on(7, 100), on(7.99, 100)] },
          { id: newId('t'), part: green.id, property: 'level', keys: [on(0, 0), on(4, 100), on(7, 0), on(7.99, 0)] },
        ],
      };
      return b.c;
    },
  },
  // ------------------------------------------------------------ hands-on machines
  {
    id: 'motor-dial', name: 'Motor speed: a button and a dial', help: 'Hold the button to spin a motor; the dial sets its speed. A MOSFET switches the motor’s own batteries, with a diode across the motor.', boards: ADC,
    make: (board) => {
      const b = new Builder('Motor speed: a button and a dial', board);
      const btn = b.button(2, b.pins.button, 'BUTTON1');
      const dial = b.pot(7, b.pins.adc!);
      const motor = b.part('dcmotor', 'MOTOR1', 170, -50, { size: 'hobby' });
      const bat = b.part('batterypack', 'BAT1', 270, -40, { cells: 4 });
      b.lowSide(13, b.pins.led, 'nmos', motor, bat);
      b.c.program.blocks = program(
        {
          type: 'ex_on_every', fields: { SECS: 0.1 },
          inputs: { DO: B({ type: 'controls_if', extraState: { hasElse: true }, inputs: { IF0: B({ type: 'ex_pressed', fields: { PART: btn.id } }), DO0: B({ type: 'ex_level', fields: { PART: motor.id }, inputs: { LEVEL: B(readOf(dial, 'value')) } }), ELSE: B(sw(motor, 'off')) } }) },
        },
        { type: 'ex_on_press', fields: { PART: btn.id, WHAT: 'pressed' }, inputs: { DO: B(emit('spin', readOf(dial, 'value'))) } },
      );
      return b.c;
    },
  },
  {
    id: 'beam-fans', name: 'Break the beam, start the fans', help: 'Something breaking an infrared beam (a ball, a hand) runs two 12 V fans for five seconds through a MOSFET module, and tells the exhibit.', boards: MCU,
    make: (board) => {
      const b = new Builder('Break the beam, start the fans', board);
      const beam = b.module('beam', 'BEAM1', 40, { vcc: 'VCC', gnd: 'GND', sig: 'OUT' }, b.pins.button);
      const psu = b.part('supply', 'PSU1', 140, -120, { volts: 12 });
      const fan1 = b.part('fan', 'FAN1', 250, -60, { volts: 12 });
      const fan2 = b.part('fan', 'FAN2', 310, -60, { volts: 12 });
      b.mosfetModule('MOSFET1', 130, -40, b.pins.led, fan1, psu);
      b.wire([fan1.id, 'P'], [fan2.id, 'P'], '#e5484d');
      b.wire([fan1.id, 'N'], [fan2.id, 'N'], '#3e63dd');
      b.c.program.blocks = program({
        type: 'ex_on_press', fields: { PART: beam.id, WHAT: 'pressed' },
        inputs: { DO: B(chain(sw(fan1, 'on'), sw(fan2, 'on'), emit('beam', 1), wait(5), sw(fan1, 'off'), sw(fan2, 'off'))) },
      });
      return b.c;
    },
  },
  {
    id: 'touch-wall', name: 'Touch wall: three lights', help: 'Three touch pads, each lighting its own LED while a finger is on it; the exhibit hears which one.', boards: MCU,
    make: (board) => {
      const b = new Builder('Touch wall: three lights', board);
      const leds = [b.led(2, b.pins.led, 'LED1', 'red'), b.led(9, b.pins.led2, 'LED2', 'green'), b.led(16, b.pins.led3, 'LED3', 'yellow')];
      const pads = MORE[board].ins.map((pin, i) => b.module('touch', `TOUCH${i + 1}`, 40 + i * 80, { vcc: 'VCC', gnd: 'GND', sig: 'SIG' }, pin));
      b.c.program.blocks = program(...pads.flatMap((pad, i) => [
        { type: 'ex_on_press', fields: { PART: pad.id, WHAT: 'pressed' }, inputs: { DO: B(chain(sw(leds[i], 'on'), emit('touch', i + 1))) } },
        { type: 'ex_on_press', fields: { PART: pad.id, WHAT: 'released' }, inputs: { DO: B(sw(leds[i], 'off')) } },
      ]));
      return b.c;
    },
  },
  {
    id: 'heart-drum', name: 'Heartbeat drum', help: 'A fingertip on the pulse sensor makes a solenoid strike a drum with every heartbeat, and an LED flash. The solenoid runs from 12 V through a MOSFET.', boards: ADC,
    make: (board) => {
      const b = new Builder('Heartbeat drum', board);
      const led = b.led(2, b.pins.led2, 'LED1', 'red');
      const pulse = b.module('pulse', 'PULSE1', 90, { vcc: 'VCC', gnd: 'GND', sig: 'S' }, b.pins.adc!);
      const sol = b.part('solenoid', 'SOL1', 180, -50, { volts: 12 });
      const psu = b.part('supply', 'PSU1', 270, -40, { volts: 12 });
      b.lowSide(13, b.pins.led, 'nmos', sol, psu);
      b.c.program.blocks = program({
        type: 'ex_on_threshold', fields: { READ: `${pulse.id}:signal`, DIR: 'above', VALUE: 62 },
        inputs: { DO: B(chain(sw(sol, 'on'), sw(led, 'on'), emit('beat', 1), wait(0.08), sw(sol, 'off'), sw(led, 'off'))) },
      });
      return b.c;
    },
  },
  {
    id: 'fill-launch', name: 'Fill and launch', help: 'Press to fill: a pump fills a tank for three seconds, then a valve opens to launch (an air rocket, a fountain). An LED shows when it is ready again.', boards: MCU,
    make: (board) => {
      const b = new Builder('Fill and launch', board);
      const ready = b.led(2, board === 'esp8266' ? MORE[board].spare : b.pins.led2, 'LED1', 'green');
      const btn = b.button(9, b.pins.button, 'BUTTON1');
      const psu = b.part('supply', 'PSU1', 170, -140, { volts: 12 });
      const pump = b.part('pump', 'PUMP1', 320, -60, { volts: 12 });
      const valve = b.part('valve', 'VALVE1', 400, -60, { volts: 12, medium: 'air' });
      b.mosfetModule('MOSFET1', 120, -50, b.pins.led, pump, psu);
      b.mosfetModule('MOSFET2', 210, -50, b.pins.led3, valve, psu);
      b.c.program.blocks = program(
        { type: 'ex_on_start', inputs: { DO: B(sw(ready, 'on')) } },
        {
          type: 'ex_on_press', fields: { PART: btn.id, WHAT: 'pressed' },
          inputs: { DO: B(chain(sw(ready, 'off'), sw(pump, 'on'), emit('filling', 1), wait(3), sw(pump, 'off'), wait(0.5), sw(valve, 'on'), emit('launch', 1), wait(0.3), sw(valve, 'off'), wait(2), sw(ready, 'on'))) },
        },
      );
      return b.c;
    },
  },
  {
    id: 'buzz-dial', name: 'Feel the buzz', help: 'A dial sets how strongly a vibration motor buzzes (hold it, or put it under a seat); a 4-digit display shows the setting. The motor runs from two AA cells through a transistor.', boards: ADC,
    make: (board) => {
      const b = new Builder('Feel the buzz', board);
      const dial = b.pot(2, b.pins.adc!);
      const vib = b.part('vibration', 'VIB1', 190, -40);
      const bat = b.part('batterypack', 'BAT1', 260, -40, { cells: 2 });
      b.lowSide(9, b.pins.led, 'npn', vib, bat);
      const disp = b.part('display4', 'DISPLAY1', 60, -50);
      b.toVcc([disp.id, 'VCC'], 7);
      b.toGnd([disp.id, 'GND'], 8);
      b.wire([disp.id, 'CLK'], ['board', MORE[board].clk], '#8e4ec6');
      b.wire([disp.id, 'DIO'], ['board', MORE[board].dio], '#30a46c');
      const level = () => ({ type: 'math_round', fields: { OP: 'ROUND' }, inputs: { NUM: B(readOf(dial, 'value')) } });
      b.c.program.blocks = program(
        { type: 'ex_on_start', inputs: { DO: B({ type: 'ex_show_text', fields: { PART: disp.id, LINE: '1' }, inputs: { VALUE: B(level()) } }) } },
        { type: 'ex_on_change', fields: { READ: `${dial.id}:value` }, inputs: { DO: B(chain({ type: 'ex_level', fields: { PART: vib.id }, inputs: { LEVEL: B(level()) } }, { type: 'ex_show_text', fields: { PART: disp.id, LINE: '1' }, inputs: { VALUE: B(level()) } }, emit('buzz', level()))) } },
      );
      return b.c;
    },
  },
  {
    id: 'ee-volt', name: 'ExpEYES: set and measure a voltage', help: 'PV1 steps from −3 V to 3 V; A3 measures it and the serial monitor shows both.', boards: ['expeyes'],
    make: (board) => {
      const b = new Builder('Set and measure a voltage', board);
      b.wire(['board', 'PV1'], ['board', 'A3'], '#f76b15');
      const v = { name: 'volts', id: 'vvolts' };
      const get = () => ({ type: 'variables_get', fields: { VAR: { id: v.id } } });
      const prog = program(
        { type: 'ex_on_start', inputs: { DO: B({ type: 'variables_set', fields: { VAR: { id: v.id } }, inputs: { VALUE: N(-3) } }) } },
        {
          type: 'ex_on_every', fields: { SECS: 0.5 },
          inputs: {
            DO: B(chain(
              { type: 'ee_set', fields: { OUT: 'PV1' }, inputs: { VALUE: B(get()) } },
              { type: 'ex_wait', inputs: { SECS: N(0.2) } },
              { type: 'ex_print', inputs: { VALUE: B({ type: 'text_join', extraState: { itemCount: 4 }, inputs: { ADD0: B({ type: 'text', fields: { TEXT: 'PV1 ' } }), ADD1: B(get()), ADD2: B({ type: 'text', fields: { TEXT: ' V → A3 ' } }), ADD3: B({ type: 'ee_read', fields: { READ: 'A3' } }) } }) } },
              { type: 'math_change', fields: { VAR: { id: v.id } }, inputs: { DELTA: N(0.5) } },
              { type: 'controls_if', inputs: { IF0: B({ type: 'logic_compare', fields: { OP: 'GT' }, inputs: { A: B(get()), B: N(3) } }), DO0: B({ type: 'variables_set', fields: { VAR: { id: v.id } }, inputs: { VALUE: N(-3) } }) } },
            )),
          },
        },
      );
      b.c.program.blocks = { ...prog, variables: [v] };
      return b.c;
    },
  },
  {
    id: 'ee-freq', name: 'ExpEYES: frequency counter', help: 'SQ1 makes a square wave; IN2 counts it. A buzzer on SQ1 plays it.', boards: ['expeyes'],
    make: (board) => {
      const b = new Builder('Frequency counter', board);
      b.wire(['board', 'SQ1'], ['board', 'IN2'], '#8e4ec6');
      const bz = b.part('buzzer', 'BUZZER1', hx(18), ROW_Y.e);
      b.wire(['board', 'SQ1'], ['bb', 'a18'], '#8e4ec6');
      b.wire(['bb', 'a20'], ['bb', 'tn20'], '#1b1f24');
      void bz;
      b.c.program.blocks = program(
        { type: 'ex_on_start', inputs: { DO: B({ type: 'ee_wave', fields: { OUT: 'SQ1' }, inputs: { VALUE: N(440) } }) } },
        { type: 'ex_on_every', fields: { SECS: 1 }, inputs: { DO: B({ type: 'ex_print', inputs: { VALUE: B({ type: 'text_join', extraState: { itemCount: 2 }, inputs: { ADD0: B({ type: 'text', fields: { TEXT: 'IN2: ' } }), ADD1: B({ type: 'ee_read', fields: { READ: 'IN2' } }) } }) } }) } },
      );
      return b.c;
    },
  },
  {
    id: 'ee-led', name: 'ExpEYES: blink an LED on OD1', help: 'OD1 switches an LED on and off every half second.', boards: ['expeyes'],
    make: (board) => {
      const b = new Builder('Blink on OD1', board);
      const led = b.led(3, 'OD1', 'LED1', 'red');
      b.c.program.blocks = program({ type: 'ex_on_start', inputs: { DO: B({ type: 'ex_forever', inputs: { DO: B(chain({ type: 'ex_switch', fields: { PART: led.id, STATE: 'toggle' } }, { type: 'ex_wait', inputs: { SECS: N(0.5) } })) } }) } });
      return b.c;
    },
  },
];
