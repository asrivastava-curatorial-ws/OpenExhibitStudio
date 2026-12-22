// A test circuit using most parts, and a block program using most blocks.
import type { Circuit, CircuitPart, Wire } from '../../src/shared/model';

let n = 0;
const part = (type: string, name: string, x: number, y: number, props: Record<string, any> = {}): CircuitPart => ({ id: `p${++n}`, type, name, x, y, rotation: 0, props });
const wire = (a: [string, string], b: [string, string], color = '#e5484d'): Wire => ({ id: `w${++n}`, a, b, color });

export function testCircuit(): Circuit {
  n = 0;
  const R1 = part('resistor', 'R1', 110, 70, { ohms: 220 });
  const LED1 = part('led', 'LED1', 150, 80, { color: 'red' });
  const BUTTON1 = part('button', 'BUTTON1', 200, 90, {});
  const DIAL1 = part('pot', 'DIAL1', 250, 90, { ohms: 10000 });
  const BUZZER1 = part('buzzer', 'BUZZER1', 290, 90, {});
  const SERVO1 = part('servo', 'SERVO1', 400, 300);
  const STRIP1 = part('neopixel', 'STRIP1', 400, 400, { count: 8, layout: 'strip' });
  const LCD1 = part('lcd', 'LCD1', 500, 300, { address: 39 });
  const DISTANCE1 = part('ultrasonic', 'DISTANCE1', 600, 300);
  const CLIMATE1 = part('dht', 'CLIMATE1', 700, 300, { kind: 22 });
  const DISPLAY1 = part('display4', 'DISPLAY1', 800, 300);
  const parts = [R1, LED1, BUTTON1, DIAL1, BUZZER1, SERVO1, STRIP1, LCD1, DISTANCE1, CLIMATE1, DISPLAY1];
  const B = (p: string): [string, string] => ['board', p];
  const H = (h: string): [string, string] => ['bb', h];
  const P = (p: CircuitPart, pin: string): [string, string] => [p.id, pin];
  const wires = [
    wire(B('5V'), H('tp1')),
    wire(B('GND'), H('tn2'), '#1b1f24'),
    wire(B('D9'), H('a10')),
    wire(H('a15'), H('tn1'), '#1b1f24'),
    wire(B('D2'), H('a19')),
    wire(H('a21'), H('tn3'), '#1b1f24'),
    wire(H('a24'), H('tp4')),
    wire(H('a26'), H('tn5'), '#1b1f24'),
    wire(B('A0'), H('a25')),
    wire(B('D8'), H('a28')),
    wire(H('a30'), H('tn10'), '#1b1f24'),
    wire(P(SERVO1, 'VCC'), H('tp8')),
    wire(P(SERVO1, 'GND'), H('tn8'), '#1b1f24'),
    wire(P(SERVO1, 'SIG'), B('D10')),
    wire(P(STRIP1, 'VCC'), H('tp9')),
    wire(P(STRIP1, 'GND'), H('tn9'), '#1b1f24'),
    wire(P(STRIP1, 'DIN'), B('D6')),
    wire(P(LCD1, 'GND'), H('tn11'), '#1b1f24'),
    wire(P(LCD1, 'VCC'), H('tp11')),
    wire(P(LCD1, 'SDA'), B('A4')),
    wire(P(LCD1, 'SCL'), B('A5')),
    wire(P(DISTANCE1, 'VCC'), H('tp13')),
    wire(P(DISTANCE1, 'GND'), H('tn13'), '#1b1f24'),
    wire(P(DISTANCE1, 'TRIG'), B('D11')),
    wire(P(DISTANCE1, 'ECHO'), B('D12')),
    wire(P(CLIMATE1, 'VCC'), H('tp14')),
    wire(P(CLIMATE1, 'GND'), H('tn14'), '#1b1f24'),
    wire(P(CLIMATE1, 'DATA'), B('D7')),
    wire(P(DISPLAY1, 'CLK'), B('D4')),
    wire(P(DISPLAY1, 'DIO'), B('D5')),
    wire(P(DISPLAY1, 'VCC'), H('tp15')),
    wire(P(DISPLAY1, 'GND'), H('tn15'), '#1b1f24'),
  ];
  const ids = Object.fromEntries(parts.map((p) => [p.name, p.id]));
  return {
    id: 'c1', name: 'Test bench', board: 'uno', boardAt: { x: 0, y: 240 }, breadboard: 'half', breadboardAt: { x: 0, y: 0 }, parts, wires, run: 'board',
    program: { mode: 'blocks', blocks: testBlocks(ids) },
  };
}

const num = (n: number) => ({ shadow: { type: 'math_number', fields: { NUM: n } } });
const blk = (b: any) => ({ block: b });
const chain = (...list: any[]): any => {
  for (let i = list.length - 2; i >= 0; i--) list[i].next = { block: list[i + 1] };
  return list[0];
};

export function testBlocks(id: Record<string, string>): any {
  const v = { count: 'vc', i: 'vi' };
  const read = (part: string, prop: string) => ({ type: 'ex_read', fields: { READ: `${id[part]}:${prop}` } });
  return {
    variables: [{ name: 'count', id: v.count }, { name: 'i', id: v.i }],
    blocks: {
      languageVersion: 0,
      blocks: [
        { type: 'ex_on_start', x: 0, y: 0, inputs: { DO: blk({ type: 'ex_forever', inputs: { DO: blk(chain({ type: 'ex_switch', fields: { PART: id.LED1, STATE: 'toggle' } }, { type: 'ex_wait', inputs: { SECS: num(0.5) } })) } }) } },
        {
          type: 'ex_on_press', x: 0, y: 200, fields: { PART: id.BUTTON1, WHAT: 'pressed' },
          inputs: {
            DO: blk(chain(
              { type: 'math_change', fields: { VAR: { id: v.count } }, inputs: { DELTA: num(1) } },
              { type: 'ex_show_text', fields: { PART: id.DISPLAY1, LINE: '1' }, inputs: { VALUE: blk({ type: 'variables_get', fields: { VAR: { id: v.count } } }) } },
              { type: 'ex_show_text', fields: { PART: id.LCD1, LINE: '1' }, inputs: { VALUE: blk({ type: 'text_join', extraState: { itemCount: 2 }, inputs: { ADD0: blk({ type: 'text', fields: { TEXT: 'Count ' } }), ADD1: blk({ type: 'variables_get', fields: { VAR: { id: v.count } } }) } }) } },
              { type: 'ex_note', fields: { PART: id.BUZZER1, NOTE: 'C5' }, inputs: { SECS: num(0.1) } },
              { type: 'ex_emit', fields: { NAME: 'pressed' }, inputs: { VALUE: blk({ type: 'variables_get', fields: { VAR: { id: v.count } } }) } },
              { type: 'ex_rainbow', fields: { PART: id.STRIP1 }, inputs: { OFFSET: blk({ type: 'math_arithmetic', fields: { OP: 'MULTIPLY' }, inputs: { A: blk({ type: 'variables_get', fields: { VAR: { id: v.count } } }), B: num(30) } }) } },
            )),
          },
        },
        {
          type: 'ex_on_change', x: 0, y: 400, fields: { READ: `${id.DIAL1}:value` },
          inputs: {
            DO: blk(chain(
              { type: 'ex_angle', fields: { PART: id.SERVO1 }, inputs: { ANGLE: blk({ type: 'ex_map', inputs: { VALUE: blk(read('DIAL1', 'value')), FROM_LOW: num(0), FROM_HIGH: num(100), TO_LOW: num(0), TO_HIGH: num(180) } }) } },
              { type: 'ex_level', fields: { PART: id.LED1 }, inputs: { LEVEL: blk(read('DIAL1', 'value')) } },
            )),
          },
        },
        {
          type: 'ex_on_every', x: 0, y: 600, fields: { SECS: 2 },
          inputs: {
            DO: blk(chain(
              {
                type: 'controls_if', extraState: { hasElse: true },
                inputs: {
                  IF0: blk({ type: 'logic_compare', fields: { OP: 'LT' }, inputs: { A: blk(read('DISTANCE1', 'distance')), B: num(50) } }),
                  DO0: blk({ type: 'ex_color', fields: { PART: id.STRIP1 }, inputs: { COLOR: blk({ type: 'ex_colour', fields: { COLOUR: '#ff0000' } }) } }),
                  ELSE: blk({ type: 'ex_show', fields: { PART: id.STRIP1, WHAT: 'clear' } }),
                },
              },
              { type: 'ex_show_text', fields: { PART: id.LCD1, LINE: '2' }, inputs: { VALUE: blk({ type: 'text_join', extraState: { itemCount: 2 }, inputs: { ADD0: blk(read('CLIMATE1', 'temperature')), ADD1: blk({ type: 'text', fields: { TEXT: ' C' } }) } }) } },
            )),
          },
        },
        { type: 'ex_on_message', x: 0, y: 800, fields: { NAME: 'reset' }, inputs: { DO: blk({ type: 'variables_set', fields: { VAR: { id: v.count } }, inputs: { VALUE: num(0) } }) } },
        {
          type: 'ex_on_start', x: 400, y: 0,
          inputs: {
            DO: blk(chain(
              { type: 'controls_for', fields: { VAR: { id: v.i } }, inputs: { FROM: num(0), TO: num(7), BY: num(1), DO: blk({ type: 'ex_pixel', fields: { PART: id.STRIP1 }, inputs: { INDEX: blk({ type: 'variables_get', fields: { VAR: { id: v.i } } }), COLOR: blk({ type: 'ex_hue', inputs: { HUE: blk({ type: 'math_arithmetic', fields: { OP: 'MULTIPLY' }, inputs: { A: blk({ type: 'variables_get', fields: { VAR: { id: v.i } } }), B: num(45) } }) } }) } }) } },
              { type: 'ex_show', fields: { PART: id.STRIP1, WHAT: 'show' } },
              { type: 'controls_repeat_ext', inputs: { TIMES: num(3), DO: blk(chain({ type: 'ex_tone', fields: { PART: id.BUZZER1 }, inputs: { FREQ: num(880), SECS: num(0.1) } }, { type: 'ex_wait', inputs: { SECS: num(0.2) } })) } },
              { type: 'ex_print', inputs: { VALUE: blk({ type: 'text', fields: { TEXT: 'ready' } }) } },
            )),
          },
        },
      ],
    },
  };
}
