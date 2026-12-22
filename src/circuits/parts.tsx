// Parts for the circuit designer: pins (10 px = 0.1 inch, origin at the first pin), what the
// simulator lets visitors do with them, what programs can read and do, and our own drawings.
import type { JSX } from 'preact';
import type { CircuitPart } from '../shared/model';
import { LEG, LED_COLORS, PCB_BLUE, PCB_RED, bands, glow, header, leg, ohmsText, rgbCss } from './draw';
import { MORE_PARTS } from './parts2';

export { LED_COLORS, rgbCss };

export interface PartPin {
  id: string;
  x: number;
  y: number;
  label: string;
}

/** What the simulator shows on a part. */
export interface PartView {
  lit?: number;
  rgb?: [number, number, number];
  pixels?: string[];
  angle?: number;
  tone?: number;
  on?: boolean;
  speed?: number;
  lines?: string[];
  /** Inputs as set by the visitor. */
  pressed?: boolean;
  value?: number;
  x?: number;
  y?: number;
  powered?: boolean;
  t?: number;
  /** From the analogue simulation: current through the part (A), motor speed, a pulled-in plunger or
   *  switched contacts, a lamp's glow, a meter's display, and a warning (too much current, reversed). */
  amps?: number;
  rpm?: number;
  pulled?: boolean;
  heat?: number;
  text?: string;
  warn?: string;
}

/** A value a program can read from the part. */
export interface PartReading {
  prop: string;
  label: string;
  unit: string;
  min: number;
  max: number;
}

/** A value the visitor sets while simulating (a slider in the Inputs panel). */
export interface SimInput {
  key: string;
  label: string;
  min: number;
  max: number;
  step: number;
  unit: string;
  value: number;
  /** A choice instead of a slider: value and label. */
  options?: [number, string][];
}

export type PartAct = 'onoff' | 'level' | 'color' | 'pixels' | 'angle' | 'speed' | 'tone' | 'text' | 'number';

export interface PartField {
  key: string;
  label: string;
  options?: [string | number, string][];
  number?: { min: number; max: number; step?: number };
}

export interface PartDef {
  type: string;
  label: string;
  category: 'Lights' | 'Sound' | 'Motion' | 'Displays' | 'Buttons' | 'Sensors' | 'Basics' | 'Components' | 'Power' | 'Measure';
  /** Name prefix in programs: LED → LED1. */
  prefix: string;
  help: string;
  pins: PartPin[];
  /** Pins joined inside the part. */
  internal?: [string, string][];
  /** Selection box in local coordinates: x0, y0, x1, y1. */
  box: [number, number, number, number];
  props: Record<string, any>;
  fields?: PartField[];
  /** Power pins and the voltages the part works on. */
  power?: { vcc: string; gnd: string; min: number; max: number };
  acts?: PartAct[];
  reads?: PartReading[];
  /** Can be pressed: button-like reads (pressed/released events). */
  press?: string;
  /** Pressing it in the simulator toggles it (labels for its two states) instead of holding it down. */
  toggle?: [string, string];
  sim?: SimInput[];
  draw: (p: CircuitPart, v: PartView) => JSX.Element;
  bom: (p: CircuitPart) => string;
}

// ---------------------------------------------------------------- parts

const PARTS_LIST: PartDef[] = [
  {
    type: 'led', label: 'LED', category: 'Lights', prefix: 'LED', help: 'A light. Long leg (+) towards the pin, short leg (−) to GND, with a 220 Ω resistor on either side.',
    pins: [{ id: 'A', x: 0, y: 0, label: '+ (long leg)' }, { id: 'K', x: 10, y: 0, label: '− (short leg)' }],
    box: [-6, -32, 16, 2], props: { color: 'red' }, acts: ['onoff', 'level'],
    fields: [{ key: 'color', label: 'Colour', options: Object.keys(LED_COLORS).map((c) => [c, c]) }],
    draw: (p, v) => {
      const c = LED_COLORS[p.props.color] ?? LED_COLORS.red;
      const lit = v.lit ?? 0;
      return (
        <g>
          {leg(0, 0, -12)}
          <path d="M10 0 V-9 L8 -12" fill="none" stroke={LEG} stroke-width={1.6} stroke-linecap="round" />
          <path d="M-3 -12 H13 V-22 A8 8 0 0 0 -3 -22 Z" fill={c} opacity={0.45 + lit * 0.55} stroke="#0008" stroke-width={0.6} />
          <line x1={-3.5} y1={-12} x2={13.5} y2={-12} stroke="#0006" stroke-width={1.4} />
          {glow(5, -22, 16, c, lit)}
          <text x={-6} y={-3} class="pin-label">+</text>
        </g>
      );
    },
    bom: (p) => `LED, ${p.props.color ?? 'red'}, 5 mm`,
  },
  {
    type: 'rgbled', label: 'RGB LED', category: 'Lights', prefix: 'RGB', help: 'Mixes any colour from red, green and blue. Common cathode: the long leg goes to GND; each colour needs its own resistor.',
    pins: [{ id: 'R', x: 0, y: 0, label: 'red' }, { id: 'K', x: 10, y: 0, label: 'common (longest)' }, { id: 'G', x: 20, y: 0, label: 'green' }, { id: 'B', x: 30, y: 0, label: 'blue' }],
    box: [0, -36, 30, 2], props: { common: 'cathode' }, acts: ['onoff', 'color'],
    fields: [{ key: 'common', label: 'Common leg', options: [['cathode', 'cathode (to GND)'], ['anode', 'anode (to 5 V / 3.3 V)']] }],
    draw: (_p, v) => {
      const rgb = v.rgb ?? [0, 0, 0];
      const amount = Math.max(...rgb) / 255;
      const col = amount > 0.02 ? rgbCss(rgb.map((x) => Math.round(x / Math.max(1, amount))) as [number, number, number]) : '#ddd';
      return (
        <g>
          {leg(0, 0, -12)}
          {leg(10, 0, -12)}
          {leg(20, 0, -12)}
          {leg(30, 0, -12)}
          <path d="M5 -12 H25 V-25 A10 10 0 0 0 5 -25 Z" fill={col} opacity={0.5 + amount * 0.5} stroke="#0008" stroke-width={0.6} />
          {glow(15, -25, 18, col, amount)}
        </g>
      );
    },
    bom: () => 'RGB LED, common cathode, 5 mm',
  },
  {
    type: 'neopixel', label: 'NeoPixel strip', category: 'Lights', prefix: 'STRIP', help: 'Addressable WS2812 lights: every pixel any colour, from one data pin. More than 8 pixels at full white need their own 5 V supply.',
    pins: [{ id: 'VCC', x: 0, y: 0, label: '5V' }, { id: 'DIN', x: 10, y: 0, label: 'DIN' }, { id: 'GND', x: 20, y: 0, label: 'GND' }],
    box: [-6, -20, 30, 8], props: { count: 8, layout: 'strip' }, acts: ['pixels', 'color'], power: { vcc: 'VCC', gnd: 'GND', min: 3.3, max: 5.5 },
    fields: [
      { key: 'count', label: 'Pixels', options: [[8, '8'], [12, '12'], [16, '16'], [24, '24'], [30, '30'], [60, '60'], [64, '64 (8×8)']] },
      { key: 'layout', label: 'Shape', options: [['strip', 'strip'], ['ring', 'ring'], ['matrix', 'matrix']] },
    ],
    draw: (p, v) => {
      const n = Number(p.props.count) || 8;
      const px = v.pixels ?? [];
      const pos = pixelPositions(n, p.props.layout);
      const [x0, y0, x1, y1] = bounds(pos);
      return (
        <g>
          {header(3, ['5V', 'DIN', 'GND'])}
          <rect x={x0 - 8} y={y0 - 8} width={x1 - x0 + 16} height={y1 - y0 + 16} rx={p.props.layout === 'ring' ? (x1 - x0 + 16) / 2 : 4} fill="#1b1f24" stroke="#30363d" />
          {p.props.layout === 'ring' && <circle cx={(x0 + x1) / 2} cy={(y0 + y1) / 2} r={(x1 - x0) / 2 - 9} fill="var(--bg, #0d1117)" stroke="#30363d" />}
          {pos.map(([x, y], i) => {
            const c = px[i] && px[i] !== '#000000' ? px[i] : '';
            return (
              <g key={i}>
                <rect x={x - 5} y={y - 5} width={10} height={10} rx={1.5} fill={c || '#e8e8e8'} opacity={c ? 1 : 0.85} />
                {c && <circle cx={x} cy={y} r={9} fill={c} opacity={0.55} filter="url(#circ-glow)" pointer-events="none" />}
              </g>
            );
          })}
        </g>
      );
    },
    bom: (p) => `WS2812B (NeoPixel) ${p.props.layout ?? 'strip'}, ${p.props.count ?? 8} pixels`,
  },
  {
    type: 'buzzer', label: 'Buzzer', category: 'Sound', prefix: 'BUZZER', help: 'A passive piezo buzzer: plays tones and tunes. + to a pin, − to GND.',
    pins: [{ id: 'P', x: 0, y: 0, label: '+' }, { id: 'N', x: 20, y: 0, label: '−' }],
    box: [-5, -30, 25, 2], props: {}, acts: ['tone', 'onoff'],
    draw: (_p, v) => (
      <g>
        {leg(0, 0, -6)}
        {leg(20, 0, -6)}
        <circle cx={10} cy={-16} r={13} fill="#111" stroke="#333" />
        <circle cx={10} cy={-16} r={3} fill="#2a2a2a" />
        <text x={-4} y={-28} class="pin-label">+</text>
        {(v.tone ?? 0) > 0 && (
          <g class="sound-waves" stroke="#7ee787" fill="none" stroke-width={1.4}>
            <path d="M27 -24 Q31 -16 27 -8" />
            <path d="M31 -28 Q37 -16 31 -4" />
          </g>
        )}
      </g>
    ),
    bom: () => 'Passive piezo buzzer, 12 mm',
  },
  {
    type: 'servo', label: 'Servo motor', category: 'Motion', prefix: 'SERVO', help: 'Turns to an angle between 0° and 180°. Brown wire to GND, red to 5 V, orange to a pin.',
    pins: [{ id: 'GND', x: 0, y: 0, label: 'GND (brown)' }, { id: 'VCC', x: 10, y: 0, label: '5V (red)' }, { id: 'SIG', x: 20, y: 0, label: 'signal (orange)' }],
    box: [-22, -78, 62, 6], props: {}, acts: ['angle'], power: { vcc: 'VCC', gnd: 'GND', min: 4.5, max: 6 },
    draw: (_p, v) => {
      const a = v.angle ?? 90;
      return (
        <g>
          {header(3, [])}
          <path d="M0 -5 C0 -20 5 -25 8 -34 M10 -5 C10 -20 10 -25 10 -34 M20 -5 C20 -20 15 -25 12 -34" stroke-width={2} fill="none" stroke="url(#servo-wires)" />
          <line x1={0} y1={-5} x2={8} y2={-34} stroke="#6b3e1f" stroke-width={2} />
          <line x1={10} y1={-5} x2={10} y2={-34} stroke="#c0392b" stroke-width={2} />
          <line x1={20} y1={-5} x2={12} y2={-34} stroke="#e67e22" stroke-width={2} />
          <rect x={-20} y={-62} width={60} height={28} rx={3} fill="#2f6db5" stroke="#1d4d85" />
          <rect x={-26} y={-52} width={72} height={8} rx={2} fill="#2f6db5" stroke="#1d4d85" />
          <circle cx={26} cy={-48} r={7} fill="#e8e8e8" />
          <g transform={`rotate(${a - 90} 26 -48)`}>
            <rect x={23} y={-76} width={6} height={32} rx={3} fill="#f4f4f4" stroke="#bbb" />
          </g>
          <text x={-17} y={-41} class="part-text">{Math.round(a)}°</text>
        </g>
      );
    },
    bom: () => 'Micro servo SG90 (or similar), 5 V',
  },
  {
    type: 'relay', label: 'Relay module', category: 'Motion', prefix: 'RELAY', help: 'A switch the board can flip to turn a lamp, fan or pump on and off. The module needs 5 V.',
    pins: [{ id: 'IN', x: 0, y: 0, label: 'IN' }, { id: 'VCC', x: 10, y: 0, label: 'VCC' }, { id: 'GND', x: 20, y: 0, label: 'GND' }],
    box: [-8, -56, 60, 6], props: { active: 'high' }, acts: ['onoff'], power: { vcc: 'VCC', gnd: 'GND', min: 4.5, max: 5.5 },
    fields: [{ key: 'active', label: 'Switches on when IN is', options: [['high', 'HIGH'], ['low', 'LOW']] }],
    draw: (_p, v) => (
      <g>
        {header(3, ['IN', 'VCC', 'GND'])}
        <rect x={-8} y={-54} width={66} height={46} rx={3} fill={PCB_BLUE} stroke="#164a85" />
        <rect x={0} y={-48} width={30} height={26} rx={2} fill="#1a3c8f" stroke="#0e2a6b" />
        <text x={15} y={-32} class="part-text" text-anchor="middle">RELAY</text>
        <rect x={36} y={-48} width={18} height={26} rx={1} fill="#2a7a3a" />
        <circle cx={45} cy={-41} r={3} fill="#bbb" />
        <circle cx={45} cy={-29} r={3} fill="#bbb" />
        <circle cx={-2} cy={-16} r={2.5} fill={v.on ? '#ff453a' : '#4a1512'} />
        {v.on && glow(-2, -16, 7, '#ff453a', 1)}
      </g>
    ),
    bom: () => '1-channel 5 V relay module',
  },
  {
    type: 'motor', label: 'DC motor + driver', category: 'Motion', prefix: 'MOTOR', help: 'A motor on a small driver board (L9110S style): speed −100 % to 100 % from two pins.',
    pins: [{ id: 'IN1', x: 0, y: 0, label: 'IN1' }, { id: 'IN2', x: 10, y: 0, label: 'IN2' }, { id: 'VCC', x: 20, y: 0, label: 'VCC' }, { id: 'GND', x: 30, y: 0, label: 'GND' }],
    box: [-8, -60, 90, 6], props: {}, acts: ['speed'], power: { vcc: 'VCC', gnd: 'GND', min: 2.5, max: 12 },
    draw: (_p, v) => {
      const s = v.speed ?? 0;
      return (
        <g>
          {header(4, ['IN1', 'IN2', 'VCC', 'GND'])}
          <rect x={-8} y={-44} width={46} height={36} rx={3} fill={PCB_RED} stroke="#7f1d18" />
          <rect x={4} y={-36} width={22} height={14} fill="#111" />
          <line x1={38} y1={-26} x2={52} y2={-26} stroke="#c0392b" stroke-width={2} />
          <line x1={38} y1={-20} x2={52} y2={-20} stroke="#222" stroke-width={2} />
          <rect x={52} y={-38} width={24} height={30} rx={4} fill="#bfc5cc" stroke="#8a9199" />
          <g>
            {s !== 0 && <animateTransform attributeName="transform" type="rotate" from={`0 64 -48`} to={`${s < 0 ? -360 : 360} 64 -48`} dur={`${Math.max(0.15, 1.5 - Math.abs(s) / 80).toFixed(2)}s`} repeatCount="indefinite" />}
            <path d="M64 -48 L56 -58 L60 -60 Z M64 -48 L74 -56 L75 -52 Z M64 -48 L66 -37 L62 -37 Z" fill="#f0c419" />
            <circle cx={64} cy={-48} r={2.5} fill="#555" />
          </g>
          <text x={0} y={-48} class="part-text">{Math.round(s)}%</text>
        </g>
      );
    },
    bom: () => 'DC motor 3–6 V with L9110S (or similar) driver module',
  },
  {
    type: 'display4', label: '4-digit display', category: 'Displays', prefix: 'DISPLAY', help: 'Shows numbers (scores, countdowns) on a TM1637 module: CLK and DIO to any two pins.',
    pins: [{ id: 'CLK', x: 0, y: 0, label: 'CLK' }, { id: 'DIO', x: 10, y: 0, label: 'DIO' }, { id: 'VCC', x: 20, y: 0, label: 'VCC' }, { id: 'GND', x: 30, y: 0, label: 'GND' }],
    box: [-28, -52, 58, 6], props: {}, acts: ['number', 'text'], power: { vcc: 'VCC', gnd: 'GND', min: 3.3, max: 5.5 },
    draw: (_p, v) => {
      const text = (v.lines?.[0] ?? '').padEnd(4).slice(0, 4);
      return (
        <g>
          {header(4, ['CLK', 'DIO', 'VCC', 'GND'])}
          <rect x={-28} y={-50} width={86} height={42} rx={3} fill={PCB_BLUE} stroke="#164a85" />
          <rect x={-22} y={-45} width={74} height={32} rx={2} fill="#111" />
          {[...text].map((ch, i) => sevenSeg(-17 + i * 17, -41, ch))}
        </g>
      );
    },
    bom: () => 'TM1637 4-digit 7-segment display module',
  },
  {
    type: 'lcd', label: '16×2 display (I2C)', category: 'Displays', prefix: 'LCD', help: 'Two lines of 16 letters on an I2C backpack (PCF8574): SDA and SCL to the board’s I2C pins.',
    pins: [{ id: 'GND', x: 0, y: 0, label: 'GND' }, { id: 'VCC', x: 10, y: 0, label: 'VCC' }, { id: 'SDA', x: 20, y: 0, label: 'SDA' }, { id: 'SCL', x: 30, y: 0, label: 'SCL' }],
    box: [-62, -86, 92, 6], props: { address: 39 }, acts: ['text', 'number'], power: { vcc: 'VCC', gnd: 'GND', min: 4.5, max: 5.5 },
    fields: [{ key: 'address', label: 'I2C address', options: [[39, '0x27'], [63, '0x3F']] }],
    draw: (_p, v) => {
      const lines = v.lines ?? ['', ''];
      const on = v.powered !== false;
      return (
        <g>
          {header(4, ['GND', 'VCC', 'SDA', 'SCL'])}
          <rect x={-62} y={-84} width={154} height={76} rx={3} fill="#1f7a3a" stroke="#145628" />
          <rect x={-54} y={-76} width={138} height={52} rx={2} fill="#111" />
          <rect x={-50} y={-72} width={130} height={44} fill={on ? '#5fbf4a' : '#2d5c25'} />
          {[0, 1].map((r) => (
            <text key={r} x={-46} y={-56 + r * 18} class="lcd-text" textLength={(lines[r] ?? '').length ? undefined : undefined}>
              {(lines[r] ?? '').padEnd(16).slice(0, 16)}
            </text>
          ))}
        </g>
      );
    },
    bom: (p) => `16×2 LCD with I2C backpack (address 0x${Number(p.props.address ?? 39).toString(16)})`,
  },
  {
    type: 'button', label: 'Push button', category: 'Buttons', prefix: 'BUTTON', help: 'Straddle the middle gap of the breadboard. Wire one side to a pin and the other side to GND: the pin’s pull-up does the rest.',
    pins: [{ id: '1a', x: 0, y: 0, label: '1' }, { id: '2a', x: 20, y: 0, label: '2' }, { id: '1b', x: 0, y: 30, label: '1' }, { id: '2b', x: 20, y: 30, label: '2' }],
    internal: [['1a', '1b'], ['2a', '2b']], box: [-5, -3, 25, 33], props: { color: 'red' }, press: 'pressed',
    reads: [{ prop: 'pressed', label: 'is pressed', unit: '', min: 0, max: 1 }],
    fields: [{ key: 'color', label: 'Cap', options: [['red', 'red'], ['green', 'green'], ['blue', 'blue'], ['yellow', 'yellow'], ['black', 'black'], ['white', 'white']] }],
    draw: (p, v) => {
      const cap = { red: '#e5484d', green: '#30a46c', blue: '#3e63dd', yellow: '#f5d90a', black: '#222', white: '#eee' }[p.props.color as string] ?? '#e5484d';
      return (
        <g class="sim-press">
          <rect x={-4} y={3} width={28} height={24} rx={2} fill="#2b2f36" stroke="#111" />
          <circle cx={10} cy={15} r={v.pressed ? 7 : 8} fill={cap} stroke="#0006" stroke-width={v.pressed ? 2.5 : 1} />
        </g>
      );
    },
    bom: (p) => `Tactile push button 6×6 mm, ${p.props.color ?? 'red'} cap`,
  },
  {
    type: 'switch', label: 'Slide switch', category: 'Buttons', prefix: 'SWITCH', help: 'On/off switch: middle pin to a pin, one end to GND. “On” joins the middle and the left pin.',
    pins: [{ id: '1', x: 0, y: 0, label: '1 (on)' }, { id: 'C', x: 10, y: 0, label: 'common' }, { id: '2', x: 20, y: 0, label: '2 (off)' }],
    box: [-6, -18, 26, 2], props: {}, press: 'on', toggle: ['off', 'on'], reads: [{ prop: 'on', label: 'is on', unit: '', min: 0, max: 1 }],
    draw: (_p, v) => (
      <g class="sim-press">
        {leg(0, 0, -4)}
        {leg(10, 0, -4)}
        {leg(20, 0, -4)}
        <rect x={-5} y={-16} width={30} height={12} rx={2} fill="#3a3f47" stroke="#111" />
        <rect x={v.pressed ? -2 : 12} y={-20} width={10} height={10} rx={1.5} fill="#ddd" stroke="#888" />
        <text x={-4} y={-21} class="pin-label">{v.pressed ? 'ON' : ''}</text>
      </g>
    ),
    bom: () => 'SPDT slide switch',
  },
  {
    type: 'pot', label: 'Potentiometer', category: 'Buttons', prefix: 'DIAL', help: 'A dial. Outer pins to 5 V (or 3.3 V) and GND, middle pin to an analogue pin.',
    pins: [{ id: '1', x: 0, y: 0, label: 'end' }, { id: 'W', x: 10, y: 0, label: 'wiper' }, { id: '2', x: 20, y: 0, label: 'end' }],
    box: [-7, -36, 27, 2], props: { ohms: 10000 }, reads: [{ prop: 'value', label: 'position', unit: '%', min: 0, max: 100 }],
    sim: [{ key: 'value', label: 'Position', min: 0, max: 100, step: 1, unit: '%', value: 50 }],
    fields: [{ key: 'ohms', label: 'Resistance', options: [[1000, '1 kΩ'], [10000, '10 kΩ'], [100000, '100 kΩ']] }],
    draw: (_p, v) => {
      const a = -135 + ((v.value ?? 50) / 100) * 270;
      return (
        <g class="sim-dial">
          {leg(0, 0, -6)}
          {leg(10, 0, -6)}
          {leg(20, 0, -6)}
          <rect x={-6} y={-34} width={32} height={28} rx={2} fill="#2f6db5" stroke="#1d4d85" />
          <circle cx={10} cy={-20} r={11} fill="#d9dde2" stroke="#888" />
          <line x1={10} y1={-20} x2={10 + 9 * Math.sin((a * Math.PI) / 180)} y2={-20 - 9 * Math.cos((a * Math.PI) / 180)} stroke="#222" stroke-width={2.2} stroke-linecap="round" />
        </g>
      );
    },
    bom: (p) => `Rotary potentiometer ${ohmsText(Number(p.props.ohms ?? 10000))}`,
  },
  {
    type: 'joystick', label: 'Joystick', category: 'Buttons', prefix: 'JOYSTICK', help: 'Two dials and a button in one stick: VRX and VRY to analogue pins, SW to a pin.',
    pins: [{ id: 'GND', x: 0, y: 0, label: 'GND' }, { id: 'VCC', x: 10, y: 0, label: '+5V' }, { id: 'VRX', x: 20, y: 0, label: 'VRX' }, { id: 'VRY', x: 30, y: 0, label: 'VRY' }, { id: 'SW', x: 40, y: 0, label: 'SW' }],
    box: [-10, -64, 50, 6], props: {}, press: 'pressed', power: { vcc: 'VCC', gnd: 'GND', min: 3.3, max: 5.5 },
    reads: [{ prop: 'x', label: 'x', unit: '', min: -100, max: 100 }, { prop: 'y', label: 'y', unit: '', min: -100, max: 100 }, { prop: 'pressed', label: 'is pressed', unit: '', min: 0, max: 1 }],
    sim: [{ key: 'x', label: 'X', min: -100, max: 100, step: 1, unit: '', value: 0 }, { key: 'y', label: 'Y', min: -100, max: 100, step: 1, unit: '', value: 0 }],
    draw: (_p, v) => (
      <g class="sim-stick">
        {header(5, ['GND', '+5V', 'VRX', 'VRY', 'SW'])}
        <rect x={-10} y={-62} width={60} height={54} rx={4} fill="#1b1f24" stroke="#30363d" />
        <circle cx={20} cy={-35} r={20} fill="#2b2f36" stroke="#111" />
        <circle cx={20 + (v.x ?? 0) * 0.12} cy={-35 - (v.y ?? 0) * 0.12} r={11} fill={v.pressed ? '#444' : '#555'} stroke="#111" />
      </g>
    ),
    bom: () => 'Analogue joystick module (2 axes + button)',
  },
  {
    type: 'touch', label: 'Touch sensor', category: 'Buttons', prefix: 'TOUCH', help: 'A pad that reacts to a finger (TTP223 module): SIG to a pin.',
    pins: [{ id: 'SIG', x: 0, y: 0, label: 'SIG' }, { id: 'VCC', x: 10, y: 0, label: 'VCC' }, { id: 'GND', x: 20, y: 0, label: 'GND' }],
    box: [-8, -36, 28, 6], props: {}, press: 'touched', power: { vcc: 'VCC', gnd: 'GND', min: 2, max: 5.5 },
    reads: [{ prop: 'touched', label: 'is touched', unit: '', min: 0, max: 1 }],
    draw: (_p, v) => (
      <g class="sim-press">
        {header(3, ['SIG', 'VCC', 'GND'])}
        <rect x={-8} y={-34} width={36} height={26} rx={3} fill={PCB_RED} stroke="#7f1d18" />
        <circle cx={10} cy={-21} r={9} fill={v.pressed ? '#ffd60a' : '#d4af37'} opacity={0.9} />
      </g>
    ),
    bom: () => 'TTP223 capacitive touch module',
  },
  {
    type: 'light', label: 'Light sensor', category: 'Sensors', prefix: 'LIGHT', help: 'Measures brightness: AO to an analogue pin. More light gives a higher reading.',
    pins: [{ id: 'VCC', x: 0, y: 0, label: 'VCC' }, { id: 'GND', x: 10, y: 0, label: 'GND' }, { id: 'AO', x: 20, y: 0, label: 'AO' }],
    box: [-8, -40, 28, 6], props: {}, power: { vcc: 'VCC', gnd: 'GND', min: 3.3, max: 5.5 },
    reads: [{ prop: 'light', label: 'light', unit: '%', min: 0, max: 100 }],
    sim: [{ key: 'light', label: 'Light', min: 0, max: 100, step: 1, unit: '%', value: 60 }],
    draw: (_p, v) => (
      <g>
        {header(3, ['VCC', 'GND', 'AO'])}
        <rect x={-8} y={-30} width={36} height={22} rx={3} fill={PCB_BLUE} stroke="#164a85" />
        <circle cx={10} cy={-32} r={7} fill="#c8743a" stroke="#7a4420" />
        <path d="M6 -34 h2 v4 h2 v-4 h2 v4 h2" stroke="#3b2210" fill="none" stroke-width={0.8} />
        {glow(10, -38, 12, '#fff3b0', (v.value ?? 60) / 140)}
      </g>
    ),
    bom: () => 'Photoresistor (LDR) light sensor module',
  },
  {
    type: 'ldr', label: 'Photoresistor', category: 'Sensors', prefix: 'LDR', help: 'A bare light-dependent resistor: one leg to 5 V, the other to an analogue pin with a 10 kΩ resistor to GND.',
    pins: [{ id: '1', x: 0, y: 0, label: '1' }, { id: '2', x: 10, y: 0, label: '2' }],
    box: [-4, -22, 14, 2], props: {}, reads: [{ prop: 'light', label: 'light', unit: '%', min: 0, max: 100 }],
    sim: [{ key: 'light', label: 'Light', min: 0, max: 100, step: 1, unit: '%', value: 60 }],
    draw: () => (
      <g>
        {leg(0, 0, -8)}
        {leg(10, 0, -8)}
        <circle cx={5} cy={-14} r={7} fill="#c8743a" stroke="#7a4420" />
        <path d="M1 -16 h2 v4 h2 v-4 h2 v4 h2" stroke="#3b2210" fill="none" stroke-width={0.8} />
      </g>
    ),
    bom: () => 'Photoresistor (LDR) GL5528',
  },
  {
    type: 'tmp36', label: 'Temperature (TMP36)', category: 'Sensors', prefix: 'TEMP', help: 'Analogue temperature sensor: flat side facing you, left pin to 5 V, middle to an analogue pin, right to GND.',
    pins: [{ id: 'VS', x: 0, y: 0, label: '+Vs' }, { id: 'OUT', x: 10, y: 0, label: 'out' }, { id: 'GND', x: 20, y: 0, label: 'GND' }],
    box: [-5, -20, 25, 2], props: {}, power: { vcc: 'VS', gnd: 'GND', min: 2.7, max: 5.5 },
    reads: [{ prop: 'temperature', label: 'temperature', unit: '°C', min: -40, max: 125 }],
    sim: [{ key: 'temperature', label: 'Temperature', min: -20, max: 60, step: 0.5, unit: '°C', value: 22 }],
    draw: () => (
      <g>
        {leg(0, 0, -6)}
        {leg(10, 0, -6)}
        {leg(20, 0, -6)}
        <path d="M-4 -6 H24 V-14 A14 9 0 0 0 -4 -14 Z" fill="#1a1a1a" />
        <text x={10} y={-9} class="part-text" text-anchor="middle">TMP</text>
      </g>
    ),
    bom: () => 'TMP36 analogue temperature sensor',
  },
  {
    type: 'dht', label: 'Temperature + humidity', category: 'Sensors', prefix: 'CLIMATE', help: 'DHT22 (or DHT11) module: DATA to any pin. Reads every two seconds.',
    pins: [{ id: 'VCC', x: 0, y: 0, label: '+' }, { id: 'DATA', x: 10, y: 0, label: 'out' }, { id: 'GND', x: 20, y: 0, label: '−' }],
    box: [-10, -50, 30, 6], props: { kind: 22 }, power: { vcc: 'VCC', gnd: 'GND', min: 3.3, max: 5.5 },
    fields: [{ key: 'kind', label: 'Sensor', options: [[22, 'DHT22 (AM2302)'], [11, 'DHT11']] }],
    reads: [{ prop: 'temperature', label: 'temperature', unit: '°C', min: -40, max: 80 }, { prop: 'humidity', label: 'humidity', unit: '%', min: 0, max: 100 }],
    sim: [{ key: 'temperature', label: 'Temperature', min: -20, max: 60, step: 0.5, unit: '°C', value: 24 }, { key: 'humidity', label: 'Humidity', min: 0, max: 100, step: 1, unit: '%', value: 55 }],
    draw: (p) => (
      <g>
        {header(3, ['+', 'out', '−'])}
        <rect x={-10} y={-48} width={40} height={40} rx={3} fill={Number(p.props.kind) === 11 ? '#3e8ed0' : '#f0f0f0'} stroke="#999" />
        {[0, 1, 2, 3].map((r) => <rect key={r} x={-4} y={-42 + r * 8} width={28} height={4} rx={1} fill="#0003" />)}
      </g>
    ),
    bom: (p) => `DHT${p.props.kind ?? 22} temperature and humidity module`,
  },
  {
    type: 'ultrasonic', label: 'Distance sensor', category: 'Sensors', prefix: 'DISTANCE', help: 'HC-SR04 ultrasonic sensor, 2–400 cm. On 3.3 V boards put a voltage divider on ECHO.',
    pins: [{ id: 'VCC', x: 0, y: 0, label: 'VCC' }, { id: 'TRIG', x: 10, y: 0, label: 'TRIG' }, { id: 'ECHO', x: 20, y: 0, label: 'ECHO' }, { id: 'GND', x: 30, y: 0, label: 'GND' }],
    box: [-26, -48, 56, 6], props: {}, power: { vcc: 'VCC', gnd: 'GND', min: 4.5, max: 5.5 },
    reads: [{ prop: 'distance', label: 'distance', unit: 'cm', min: 2, max: 400 }],
    sim: [{ key: 'distance', label: 'Distance', min: 2, max: 400, step: 1, unit: 'cm', value: 100 }],
    draw: () => (
      <g>
        {header(4, ['VCC', 'TRIG', 'ECHO', 'GND'])}
        <rect x={-26} y={-46} width={82} height={38} rx={3} fill={PCB_BLUE} stroke="#164a85" />
        {[-8, 38].map((cx) => (
          <g key={cx}>
            <circle cx={cx} cy={-27} r={14} fill="#c9ced4" stroke="#8a9199" />
            <circle cx={cx} cy={-27} r={9} fill="#2b2f36" />
          </g>
        ))}
      </g>
    ),
    bom: () => 'HC-SR04 ultrasonic distance sensor',
  },
  {
    type: 'pir', label: 'Motion sensor (PIR)', category: 'Sensors', prefix: 'MOTION', help: 'Notices people moving up to about 6 m away (HC-SR501): OUT goes HIGH for a few seconds.',
    pins: [{ id: 'VCC', x: 0, y: 0, label: 'VCC' }, { id: 'OUT', x: 10, y: 0, label: 'OUT' }, { id: 'GND', x: 20, y: 0, label: 'GND' }],
    box: [-14, -52, 34, 6], props: {}, press: 'motion', toggle: ['nobody', 'someone moving'], power: { vcc: 'VCC', gnd: 'GND', min: 4.5, max: 12 },
    reads: [{ prop: 'motion', label: 'motion', unit: '', min: 0, max: 1 }],
    draw: (_p, v) => (
      <g class="sim-press">
        {header(3, ['VCC', 'OUT', 'GND'])}
        <rect x={-14} y={-26} width={48} height={18} rx={2} fill="#1f7a3a" stroke="#145628" />
        <path d="M-10 -26 A20 22 0 0 1 30 -26 Z" fill="#f2f2f2" stroke="#bbb" />
        {v.pressed && <circle cx={10} cy={-36} r={4} fill="#ff453a" />}
      </g>
    ),
    bom: () => 'HC-SR501 PIR motion sensor',
  },
  {
    type: 'resistor', label: 'Resistor', category: 'Basics', prefix: 'R', help: 'Limits current: every LED needs one (220 Ω on 5 V, 100 Ω on 3.3 V). 10 kΩ is the usual pull-down.',
    pins: [{ id: '1', x: 0, y: 0, label: '1' }, { id: '2', x: 40, y: 0, label: '2' }],
    box: [-3, -7, 43, 7], props: { ohms: 220 },
    fields: [{ key: 'ohms', label: 'Resistance', options: [[100, '100 Ω'], [220, '220 Ω'], [330, '330 Ω'], [1000, '1 kΩ'], [4700, '4.7 kΩ'], [10000, '10 kΩ'], [100000, '100 kΩ']] }],
    draw: (p) => {
      const b = bands(Number(p.props.ohms ?? 220));
      return (
        <g>
          <line x1={0} y1={0} x2={40} y2={0} stroke={LEG} stroke-width={1.6} />
          <rect x={8} y={-5} width={24} height={10} rx={4} fill="#d9c58f" stroke="#a89060" stroke-width={0.6} />
          {b.map((c, i) => <rect key={i} x={11 + i * 5 + (i === 3 ? 2 : 0)} y={-5} width={2.4} height={10} fill={c} />)}
        </g>
      );
    },
    bom: (p) => `Resistor ${ohmsText(Number(p.props.ohms ?? 220))}, ¼ W`,
  },
];

PARTS_LIST.push(...MORE_PARTS);
export const PARTS: Record<string, PartDef> = Object.fromEntries(PARTS_LIST.map((p) => [p.type, p]));
export const PART_LIST = PARTS_LIST;
export const PART_CATEGORIES: PartDef['category'][] = ['Lights', 'Sound', 'Motion', 'Displays', 'Buttons', 'Sensors', 'Basics', 'Components', 'Power', 'Measure'];

/** The on-board LED, usable in programs without placing anything. */
export const BUILTIN_LED = 'board:led';

// ---------------------------------------------------------------- shapes

const SEG_PATHS: Record<string, string> = {
  a: 'M2 0 H10 L9 2 H3 Z',
  b: 'M11 1 L12 2 V11 L10 10 V3 Z',
  c: 'M11 13 L12 14 V23 L10 21 V14 Z',
  d: 'M2 24 H10 L11 22 H3 Z',
  e: 'M1 13 L2 14 V21 L0 23 V14 Z',
  f: 'M1 1 L2 3 V10 L0 11 V2 Z',
  g: 'M2 12 L3 11 H9 L10 12 L9 13 H3 Z',
};
const SEG_ON: Record<string, string> = {
  '0': 'abcdef', '1': 'bc', '2': 'abdeg', '3': 'abcdg', '4': 'bcfg', '5': 'acdfg', '6': 'acdefg', '7': 'abc', '8': 'abcdefg', '9': 'abcdfg',
  '-': 'g', A: 'abcefg', b: 'cdefg', C: 'adef', d: 'bcdeg', E: 'adefg', F: 'aefg', H: 'bcefg', L: 'def', o: 'cdeg', P: 'abefg', U: 'bcdef',
};

function sevenSeg(x: number, y: number, ch: string): JSX.Element {
  const on = SEG_ON[ch] ?? SEG_ON[ch.toUpperCase()] ?? SEG_ON[ch.toLowerCase()] ?? '';
  return (
    <g key={x} transform={`translate(${x} ${y})`}>
      {Object.entries(SEG_PATHS).map(([s, d]) => <path key={s} d={d} fill={on.includes(s) ? '#ff3b30' : '#3a1210'} />)}
    </g>
  );
}

/** Where each pixel of a NeoPixel part sits, relative to the part's first pin. */
export function pixelPositions(n: number, layout: string): [number, number][] {
  const out: [number, number][] = [];
  if (layout === 'ring') {
    const r = Math.max(22, (n * 14) / (2 * Math.PI));
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 - Math.PI / 2;
      out.push([10 + r * Math.cos(a), -24 - r + r * Math.sin(a)]);
    }
    return out;
  }
  if (layout === 'matrix') {
    const side = Math.max(1, Math.ceil(Math.sqrt(n)));
    for (let i = 0; i < n; i++) out.push([-25 + (i % side) * 14, -30 - Math.floor(i / side) * 14]);
    return out;
  }
  const perRow = 15;
  for (let i = 0; i < n; i++) {
    const row = Math.floor(i / perRow);
    const col = row % 2 ? perRow - 1 - (i % perRow) : i % perRow;
    out.push([40 + col * 16, -20 * row]);
  }
  return out;
}

function bounds(pos: [number, number][]): [number, number, number, number] {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of pos) {
    x0 = Math.min(x0, x - 5);
    y0 = Math.min(y0, y - 5);
    x1 = Math.max(x1, x + 5);
    y1 = Math.max(y1, y + 5);
  }
  return [x0, y0, x1, y1];
}

/** Selection box of a placed part (NeoPixels grow with their pixel count). */
export function partBox(p: CircuitPart): [number, number, number, number] {
  const def = PARTS[p.type];
  if (!def) return [-5, -5, 5, 5];
  if (p.type === 'neopixel') {
    const [x0, y0, x1, y1] = bounds(pixelPositions(Number(p.props.count) || 8, p.props.layout));
    return [Math.min(-6, x0 - 8), Math.min(-8, y0 - 8), Math.max(26, x1 + 8), Math.max(6, y1 + 8)];
  }
  return def.box;
}

export const NOTES: [string, number][] = [
  ['C4', 262], ['D4', 294], ['E4', 330], ['F4', 349], ['G4', 392], ['A4', 440], ['B4', 494],
  ['C5', 523], ['D5', 587], ['E5', 659], ['F5', 698], ['G5', 784], ['A5', 880], ['B5', 988], ['C6', 1047],
];

/** Program names of the parts a program can use: placed parts plus the on-board LED. */
export function partName(p: CircuitPart | undefined, fallback = '?'): string {
  return p?.name ?? fallback;
}
