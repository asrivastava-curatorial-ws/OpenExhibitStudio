// More parts: components for analogue circuits (capacitors, diodes, transistors, op-amps, a timer,
// regulators), power (batteries, a bench supply, a signal generator), loads (motors, fans, solenoids,
// valves, pumps, lamps, a speaker, a relay, a switching module), more sensors and switches, and
// measuring instruments (a multimeter and scope probes). Pins sit on the 0.1 inch grid (10 px) like
// the other parts; the drawings are our own.
import type { JSX } from 'preact';
import { LEG, PCB_BLUE, PCB_RED, glow, header, leg } from './draw';
import type { PartDef, PartView } from './parts';

const pin = (id: string, x: number, y: number, label = id) => ({ id, x, y, label });

export const PROBE_COLORS = ['#f2d14a', '#4ad6f2', '#e45ae4', '#5fd068'];

function legs(xs: number[], top: number): JSX.Element {
  return <g>{xs.map((x) => <g key={x}>{leg(x, 0, top)}</g>)}</g>;
}

function spinDur(rpm: number): string {
  return `${Math.min(3, Math.max(0.12, 600 / Math.max(1, Math.abs(rpm)))).toFixed(2)}s`;
}

/** A turning part: drawn children rotate round (cx, cy) at a speed that follows the rpm. */
function spinning(rpm: number, cx: number, cy: number, children: JSX.Element): JSX.Element {
  return (
    <g>
      {Math.abs(rpm) > 5 && <animateTransform attributeName="transform" type="rotate" from={`0 ${cx} ${cy}`} to={`${rpm < 0 ? -360 : 360} ${cx} ${cy}`} dur={spinDur(rpm)} repeatCount="indefinite" />}
      {children}
    </g>
  );
}

function warnMark(v: PartView, x: number, y: number): JSX.Element | null {
  if (!v.warn) return null;
  return (
    <g pointer-events="none">
      <circle cx={x} cy={y} r={5} fill="#d29922" stroke="#0008" stroke-width={0.6} />
      <text x={x} y={y + 2.4} text-anchor="middle" class="part-text" style={{ fontSize: '7px', fill: '#111', fontWeight: 700 }}>!</text>
      <title>{v.warn}</title>
    </g>
  );
}

function siText(v: number, unit: string): string {
  const a = Math.abs(v);
  const [k, p] = a >= 1e6 ? [1e-6, 'M'] : a >= 1e3 ? [1e-3, 'k'] : a >= 1 || a === 0 ? [1, ''] : a >= 1e-3 ? [1e3, 'm'] : a >= 1e-6 ? [1e6, 'µ'] : [1e9, 'n'];
  return `${+(v * k).toPrecision(3)} ${p}${unit}`;
}

export const capText = (f: number) => siText(f, 'F');

function dip(n: number, name: string, labels: string[]): JSX.Element {
  // A DIP straddling the breadboard's gap: pins 1… along the bottom (y 30), the rest back along the top.
  const half = n / 2;
  return (
    <g>
      {Array.from({ length: half }, (_, i) => (
        <g key={i}>
          {leg(i * 10, 0, 5)}
          {leg(i * 10, 25, 30)}
        </g>
      ))}
      <rect x={-5} y={4} width={half * 10} height={22} rx={1.5} fill="#1c1f24" stroke="#0008" />
      <path d={`M-5 12 A3 3 0 0 1 -5 18`} fill="#000" />
      <circle cx={-1} cy={22} r={1.2} fill="#555" />
      <text x={(half - 1) * 5} y={17.5} text-anchor="middle" class="part-text" style={{ fontSize: '5.5px' }}>{name}</text>
      {labels.slice(0, half).map((l, i) => <text key={`b${i}`} x={i * 10} y={36} text-anchor="middle" class="pin-label">{l}</text>)}
      {labels.slice(half).map((l, i) => <text key={`t${i}`} x={(half - 1 - i) * 10} y={-2} text-anchor="middle" class="pin-label">{l}</text>)}
    </g>
  );
}

function to92(label: string, letters: string): JSX.Element {
  return (
    <g>
      {legs([0, 10, 20], -10)}
      <path d="M-4 -10 H24 V-22 A14 9 0 0 0 -4 -22 Z" fill="#1c1f24" stroke="#0008" stroke-width={0.6} />
      <text x={10} y={-15} text-anchor="middle" class="part-text" style={{ fontSize: '4.5px' }}>{label}</text>
      {[...letters].map((l, i) => <text key={i} x={i * 10} y={6} text-anchor="middle" class="pin-label">{l}</text>)}
    </g>
  );
}

function to220(label: string, letters: string[]): JSX.Element {
  return (
    <g>
      {legs([0, 10, 20], -12)}
      <rect x={-6} y={-34} width={32} height={22} rx={1} fill="#1c1f24" stroke="#0008" />
      <rect x={-6} y={-46} width={32} height={13} rx={1} fill="#b8bec6" stroke="#7d848c" />
      <circle cx={10} cy={-40} r={3} fill="#2a2e33" />
      <text x={10} y={-21} text-anchor="middle" class="part-text" style={{ fontSize: '5px' }}>{label}</text>
      {letters.map((l, i) => <text key={i} x={i * 10} y={6} text-anchor="middle" class="pin-label">{l}</text>)}
    </g>
  );
}

function leads(x1: number, color1: string, x2: number, color2: string, fromY: number): JSX.Element {
  return (
    <g>
      <path d={`M${x1} 0 V${fromY}`} stroke={color1} stroke-width={1.8} fill="none" />
      <path d={`M${x2} 0 V${fromY}`} stroke={color2} stroke-width={1.8} fill="none" />
    </g>
  );
}

const twoPins = (a = 'P', b = 'N', la = '+', lb = '−', dx = 10) => [pin(a, 0, 0, la), pin(b, dx, 0, lb)];

const LOAD_ACTS = { acts: ['onoff', 'level'] as PartDef['acts'] };

export const MORE_PARTS: PartDef[] = [
  // ------------------------------------------------------------ components
  {
    type: 'capacitor', label: 'Capacitor', category: 'Components', prefix: 'C',
    help: 'Stores a little charge: smooths a supply (100 nF beside each chip), makes delays with a resistor. Either way round.',
    pins: [pin('1', 0, 0), pin('2', 10, 0)], box: [-6, -22, 16, 2], props: { farads: 1e-7 },
    fields: [{ key: 'farads', label: 'Capacitance', options: [[1e-9, '1 nF'], [1e-8, '10 nF'], [1e-7, '100 nF'], [4.7e-7, '470 nF'], [1e-6, '1 µF']] }],
    draw: (p) => (
      <g>
        {legs([0, 10], -10)}
        <ellipse cx={5} cy={-15} rx={7} ry={6} fill="#e8963a" stroke="#a5611c" stroke-width={0.6} />
        <text x={5} y={-13.5} text-anchor="middle" class="part-text" style={{ fontSize: '3.6px', fill: '#3b2205' }}>{capText(Number(p.props.farads) || 1e-7)}</text>
      </g>
    ),
    bom: (p) => `Ceramic capacitor ${capText(Number(p.props.farads) || 1e-7)}`,
  },
  {
    type: 'ecap', label: 'Electrolytic capacitor', category: 'Components', prefix: 'C',
    help: 'A big capacitor for smoothing and timing. It has a + and a − leg (the stripe): the wrong way round it warms and can burst.',
    pins: twoPins('P', 'N', '+', '− (stripe)'), box: [-7, -40, 17, 2], props: { farads: 1e-4, volts: 25 },
    fields: [{ key: 'farads', label: 'Capacitance', options: [[1e-6, '1 µF'], [1e-5, '10 µF'], [1e-4, '100 µF'], [4.7e-4, '470 µF'], [1e-3, '1000 µF']] }, { key: 'volts', label: 'Rated voltage', options: [[16, '16 V'], [25, '25 V'], [50, '50 V']] }],
    draw: (p, v) => (
      <g>
        {legs([0, 10], -8)}
        <rect x={-6} y={-38} width={22} height={30} rx={4} fill="#2754a0" stroke="#173669" />
        <rect x={10} y={-38} width={6} height={30} fill="#d9dee5" opacity={0.85} />
        <text x={13} y={-20} text-anchor="middle" class="part-text" style={{ fontSize: '5px', fill: '#173669' }}>−</text>
        <text x={2} y={-21} text-anchor="middle" class="part-text" style={{ fontSize: '3.6px' }}>{capText(Number(p.props.farads) || 1e-4)}</text>
        {warnMark(v, 5, -42)}
      </g>
    ),
    bom: (p) => `Electrolytic capacitor ${capText(Number(p.props.farads) || 1e-4)}, ${p.props.volts ?? 25} V`,
  },
  {
    type: 'inductor', label: 'Inductor', category: 'Components', prefix: 'L',
    help: 'A coil: resists changes of current. Switching one off makes a voltage spike — that is what a diode across a coil is for.',
    pins: [pin('1', 0, 0), pin('2', 30, 0)], box: [-3, -10, 33, 4], props: { henries: 1e-3 },
    fields: [{ key: 'henries', label: 'Inductance', options: [[1e-4, '100 µH'], [1e-3, '1 mH'], [1e-2, '10 mH'], [1e-1, '100 mH']] }],
    draw: () => (
      <g>
        <line x1={0} y1={0} x2={30} y2={0} stroke={LEG} stroke-width={1.6} />
        <rect x={4} y={-6} width={22} height={12} rx={5} fill="#2b6e3f" stroke="#1b4a29" />
        {[0, 1, 2, 3].map((i) => <path key={i} d={`M${7 + i * 5} -6 V6`} stroke="#c98a3a" stroke-width={1.6} />)}
      </g>
    ),
    bom: (p) => `Inductor ${siText(Number(p.props.henries) || 1e-3, 'H')}`,
  },
  {
    type: 'diode', label: 'Diode', category: 'Components', prefix: 'D',
    help: 'Lets current through one way only (towards the stripe). Put one across every motor, relay or solenoid coil, stripe to +.',
    pins: [pin('A', 0, 0, 'anode'), pin('K', 40, 0, 'cathode (stripe)')], box: [-3, -7, 43, 7], props: { model: '1N4007' },
    fields: [{ key: 'model', label: 'Type', options: [['1N4007', '1N4007 rectifier'], ['1N4148', '1N4148 signal'], ['1N5819', '1N5819 Schottky']] }],
    draw: (p) => (
      <g>
        <line x1={0} y1={0} x2={40} y2={0} stroke={LEG} stroke-width={1.6} />
        <rect x={10} y={-4.5} width={20} height={9} rx={2} fill={p.props.model === '1N4148' ? '#d95a3a' : '#1c1f24'} opacity={p.props.model === '1N4148' ? 0.85 : 1} />
        <rect x={25} y={-4.5} width={2.6} height={9} fill="#c9ced6" />
      </g>
    ),
    bom: (p) => `Diode ${p.props.model ?? '1N4007'}`,
  },
  {
    type: 'zener', label: 'Zener diode', category: 'Components', prefix: 'ZD',
    help: 'Conducts backwards above its voltage: with a resistor it makes a simple fixed voltage, or protects an input.',
    pins: [pin('A', 0, 0, 'anode'), pin('K', 40, 0, 'cathode (stripe)')], box: [-3, -7, 43, 7], props: { volts: 5.1 },
    fields: [{ key: 'volts', label: 'Voltage', options: [[3.3, '3.3 V'], [5.1, '5.1 V']] }],
    draw: () => (
      <g>
        <line x1={0} y1={0} x2={40} y2={0} stroke={LEG} stroke-width={1.6} />
        <rect x={12} y={-3.5} width={16} height={7} rx={2} fill="#d97a3a" opacity={0.85} />
        <rect x={24} y={-3.5} width={2.4} height={7} fill="#111" />
      </g>
    ),
    bom: (p) => `Zener diode ${p.props.volts ?? 5.1} V, 0.5 W`,
  },
  {
    type: 'npn', label: 'NPN transistor', category: 'Components', prefix: 'Q',
    help: 'A small current into the base (through 1 kΩ) lets a bigger one flow from collector to emitter: switches LEDs, buzzers, relays. Emitter to GND.',
    pins: [pin('E', 0, 0, 'emitter'), pin('B', 10, 0, 'base'), pin('C', 20, 0, 'collector')], box: [-5, -32, 25, 8], props: { model: '2N2222' },
    fields: [{ key: 'model', label: 'Type', options: [['2N2222', '2N2222 (600 mA)'], ['BC547', 'BC547 (100 mA)'], ['TIP120', 'TIP120 Darlington (5 A)']] }],
    draw: (p) => to92(p.props.model ?? '2N2222', 'EBC'),
    bom: (p) => `NPN transistor ${p.props.model ?? '2N2222'}`,
  },
  {
    type: 'pnp', label: 'PNP transistor', category: 'Components', prefix: 'Q',
    help: 'The mirror of an NPN: emitter to +, pull the base low (through 1 kΩ) to switch the load on from the + side.',
    pins: [pin('E', 0, 0, 'emitter'), pin('B', 10, 0, 'base'), pin('C', 20, 0, 'collector')], box: [-5, -32, 25, 8], props: { model: '2N2907' },
    fields: [{ key: 'model', label: 'Type', options: [['2N2907', '2N2907'], ['BC557', 'BC557']] }],
    draw: (p) => to92(p.props.model ?? '2N2907', 'EBC'),
    bom: (p) => `PNP transistor ${p.props.model ?? '2N2907'}`,
  },
  {
    type: 'nmos', label: 'N-channel MOSFET', category: 'Components', prefix: 'Q',
    help: 'Switches big loads (motors, fans, LED strips, solenoids) from a pin: gate to the pin through 100 Ω with 10 kΩ to GND, source to GND, load between + and drain.',
    pins: [pin('G', 0, 0, 'gate'), pin('D', 10, 0, 'drain'), pin('S', 20, 0, 'source')], box: [-6, -48, 26, 8], props: { model: 'IRLZ44N' },
    fields: [{ key: 'model', label: 'Type', options: [['IRLZ44N', 'IRLZ44N logic level (40 A)'], ['2N7000', '2N7000 small (200 mA)']] }],
    draw: (p) => (p.props.model === '2N7000' ? to92('2N7000', 'GDS') : to220(p.props.model ?? 'IRLZ44N', ['G', 'D', 'S'])),
    bom: (p) => `N-channel MOSFET ${p.props.model ?? 'IRLZ44N'}`,
  },
  {
    type: 'pmos', label: 'P-channel MOSFET', category: 'Components', prefix: 'Q',
    help: 'Switches a load from the + side: source to +, load from drain to GND; pull the gate down to turn it on.',
    pins: [pin('G', 0, 0, 'gate'), pin('D', 10, 0, 'drain'), pin('S', 20, 0, 'source')], box: [-6, -48, 26, 8], props: {},
    draw: () => to220('IRF9540', ['G', 'D', 'S']),
    bom: () => 'P-channel MOSFET IRF9540 (or similar)',
  },
  {
    type: 'opamp', label: 'Op-amp (LM358)', category: 'Components', prefix: 'U',
    help: 'Two amplifiers in one chip: amplify a sensor, compare, filter. Straddle the gap; pin 8 to +, pin 4 to GND. Outputs reach about 1.5 V below +.',
    pins: [pin('OUT1', 0, 30, '1 out A'), pin('IN1-', 10, 30, '2 in A −'), pin('IN1+', 20, 30, '3 in A +'), pin('GND', 30, 30, '4 GND'), pin('IN2+', 30, 0, '5 in B +'), pin('IN2-', 20, 0, '6 in B −'), pin('OUT2', 10, 0, '7 out B'), pin('VCC', 0, 0, '8 +')],
    box: [-6, -4, 36, 38], props: {},
    draw: () => dip(8, 'LM358', ['OA', 'A−', 'A+', 'GND', 'B+', 'B−', 'OB', 'V+']),
    bom: () => 'LM358 dual op-amp (DIP-8)',
  },
  {
    type: 'comparator', label: 'Comparator (LM393)', category: 'Components', prefix: 'U',
    help: 'Two comparators: the output is pulled to GND while + is below −; it needs a pull-up resistor (or a pin’s pull-up) to go high.',
    pins: [pin('OUT1', 0, 30, '1 out A'), pin('IN1-', 10, 30, '2 in A −'), pin('IN1+', 20, 30, '3 in A +'), pin('GND', 30, 30, '4 GND'), pin('IN2+', 30, 0, '5 in B +'), pin('IN2-', 20, 0, '6 in B −'), pin('OUT2', 10, 0, '7 out B'), pin('VCC', 0, 0, '8 +')],
    box: [-6, -4, 36, 38], props: {},
    draw: () => dip(8, 'LM393', ['OA', 'A−', 'A+', 'GND', 'B+', 'B−', 'OB', 'V+']),
    bom: () => 'LM393 dual comparator (DIP-8)',
  },
  {
    type: 'timer555', label: '555 timer', category: 'Components', prefix: 'U',
    help: 'Blinks, beeps and delays with no program: two resistors and a capacitor set the timing (astable), or one press starts a timed pulse (monostable).',
    pins: [pin('GND', 0, 30, '1 GND'), pin('TRIG', 10, 30, '2 trigger'), pin('OUT', 20, 30, '3 output'), pin('RESET', 30, 30, '4 reset'), pin('CTRL', 30, 0, '5 control'), pin('THR', 20, 0, '6 threshold'), pin('DIS', 10, 0, '7 discharge'), pin('VCC', 0, 0, '8 +')],
    box: [-6, -4, 36, 38], props: {},
    draw: () => dip(8, 'NE555', ['GND', 'TR', 'OUT', 'RST', 'CV', 'TH', 'DIS', 'V+']),
    bom: () => 'NE555 timer (DIP-8)',
  },
  // ------------------------------------------------------------ power
  {
    type: 'reg5', label: '5 V regulator (7805)', category: 'Power', prefix: 'U',
    help: 'Makes a steady 5 V from 7–20 V (a 9 V or 12 V supply). Put 10 µF on its input and output; it warms up with big currents.',
    pins: [pin('IN', 0, 0, 'in'), pin('GND', 10, 0, 'GND'), pin('OUT', 20, 0, 'out 5 V')], box: [-6, -48, 26, 8], props: {},
    draw: () => to220('7805', ['IN', 'G', 'OUT']),
    bom: () => '7805 5 V regulator (TO-220)',
  },
  {
    type: 'reg33', label: '3.3 V regulator (LD1117)', category: 'Power', prefix: 'U',
    help: 'Makes 3.3 V from 4.5–12 V (low dropout): for ESP32 and Pico projects on batteries.',
    pins: [pin('GND', 0, 0, 'GND'), pin('OUT', 10, 0, 'out 3.3 V'), pin('IN', 20, 0, 'in')], box: [-6, -48, 26, 8], props: {},
    draw: () => to220('3V3', ['G', 'OUT', 'IN']),
    bom: () => 'LD1117V33 3.3 V regulator (TO-220)',
  },
  {
    type: 'battery9', label: '9 V battery', category: 'Power', prefix: 'BAT',
    help: 'A 9 V battery with snap leads: red +, black −. Enough for a few LEDs, a small motor or a 555 for hours, not days.',
    pins: twoPins(), box: [-12, -72, 22, 2], props: {},
    draw: (_p, v) => (
      <g>
        {leads(0, '#e5484d', 10, '#1b1f24', -18)}
        <rect x={-12} y={-70} width={34} height={52} rx={3} fill="#2f3237" stroke="#16181c" />
        <rect x={-12} y={-70} width={34} height={14} rx={3} fill="#d4af37" />
        <text x={5} y={-36} text-anchor="middle" class="part-text" style={{ fontSize: '9px' }}>9V</text>
        {v.amps !== undefined && <text x={5} y={-24} text-anchor="middle" class="part-text" style={{ fontSize: '5px' }}>{siText(v.amps, 'A')}</text>}
      </g>
    ),
    bom: () => '9 V battery with snap connector',
  },
  {
    type: 'batterypack', label: 'Battery holder (AA)', category: 'Power', prefix: 'BAT',
    help: 'AA cells in a holder: 2 give 3 V, 4 give 6 V, 8 give 12 V.',
    pins: twoPins(), box: [-30, -50, 40, 2], props: { cells: 4 },
    fields: [{ key: 'cells', label: 'Cells', options: [[2, '2 × AA (3 V)'], [3, '3 × AA (4.5 V)'], [4, '4 × AA (6 V)'], [6, '6 × AA (9 V)'], [8, '8 × AA (12 V)']] }],
    draw: (p) => {
      const n = Number(p.props.cells) || 4;
      const w = Math.min(n, 4) * 10;
      return (
        <g>
          {leads(0, '#e5484d', 10, '#1b1f24', -12)}
          <rect x={-30} y={-48} width={w + 20} height={36} rx={3} fill="#1c1f24" stroke="#0008" />
          {Array.from({ length: Math.min(n, 4) }, (_, i) => <rect key={i} x={-26 + i * 10} y={-44} width={8} height={28} rx={2} fill="#3a7bd5" stroke="#1b4f9a" stroke-width={0.6} />)}
          <text x={-10 + w / 2} y={-6} text-anchor="middle" class="pin-label">{n * 1.5} V</text>
        </g>
      );
    },
    bom: (p) => `Battery holder for ${p.props.cells ?? 4} × AA, with cells`,
  },
  {
    type: 'supply', label: 'DC power supply', category: 'Power', prefix: 'PSU',
    help: 'A bench supply or wall adapter: set its voltage; it shows the current your circuit draws. Its − is not joined to the board’s GND unless you wire it.',
    pins: twoPins(), box: [-30, -74, 40, 2], props: { volts: 12 },
    fields: [{ key: 'volts', label: 'Voltage', number: { min: 0, max: 30, step: 0.5 } }],
    draw: (p, v) => (
      <g>
        {leads(0, '#e5484d', 10, '#1b1f24', -14)}
        <rect x={-30} y={-72} width={60} height={58} rx={3} fill="#2b2f36" stroke="#111" />
        <rect x={-25} y={-66} width={50} height={16} rx={1.5} fill="#0e1a0f" />
        <text x={0} y={-54.5} text-anchor="middle" class="part-text" style={{ fontSize: '8px', fill: '#5fd068' }}>{(Number(p.props.volts) || 0).toFixed(1)} V</text>
        <text x={0} y={-40} text-anchor="middle" class="part-text" style={{ fontSize: '6px', fill: '#f0a63c' }}>{v.amps !== undefined ? siText(Math.max(0, v.amps), 'A') : '— A'}</text>
        <circle cx={-14} cy={-24} r={4} fill="#e5484d" />
        <circle cx={14} cy={-24} r={4} fill="#111" stroke="#555" />
      </g>
    ),
    bom: (p) => `DC power supply ${p.props.volts ?? 12} V`,
  },
  {
    type: 'siggen', label: 'Signal generator', category: 'Power', prefix: 'GEN',
    help: 'Makes a sine, square or triangle wave: try it on a speaker, an RC filter, an LED, and watch it on the scope.',
    pins: [pin('OUT', 0, 0, 'out'), pin('GND', 10, 0, 'GND')], box: [-34, -74, 46, 2], props: {},
    sim: [
      { key: 'wave', label: 'Wave', min: 0, max: 2, step: 1, unit: '', value: 0, options: [[0, 'sine'], [1, 'square'], [2, 'triangle']] },
      { key: 'freq', label: 'Frequency', min: 0.1, max: 1000, step: 0.1, unit: ' Hz', value: 2 },
      { key: 'amp', label: 'Amplitude', min: 0, max: 10, step: 0.1, unit: ' V', value: 2.5 },
      { key: 'offset', label: 'Offset', min: -10, max: 10, step: 0.1, unit: ' V', value: 2.5 },
    ],
    draw: (_p, v) => (
      <g>
        {leads(0, '#f0c419', 10, '#1b1f24', -14)}
        <rect x={-34} y={-72} width={66} height={58} rx={3} fill="#2b2f36" stroke="#111" />
        <rect x={-28} y={-66} width={54} height={22} rx={1.5} fill="#09141c" />
        <path d="M-24 -55 q6 -10 12 0 t12 0 t12 0 t12 0" fill="none" stroke="#58a6ff" stroke-width={1.4} />
        <text x={-1} y={-34} text-anchor="middle" class="part-text" style={{ fontSize: '5px' }}>{v.text ?? ''}</text>
        <circle cx={0} cy={-22} r={3.5} fill="#f0c419" />
        <circle cx={10} cy={-22} r={3.5} fill="#111" stroke="#555" />
      </g>
    ),
    bom: () => 'Function generator (or a second board making a wave)',
  },
  // ------------------------------------------------------------ loads
  {
    type: 'dcmotor', label: 'DC motor', category: 'Motion', prefix: 'MOTOR', ...LOAD_ACTS,
    help: 'A bare motor: too hungry for a pin. Switch it with a MOSFET or transistor (with a diode across it), or use a motor driver; reverse its wires to reverse it.',
    pins: twoPins(), box: [-20, -66, 30, 2], props: { size: 'hobby' },
    fields: [{ key: 'size', label: 'Motor', options: [['hobby', 'Hobby motor 3–6 V'], ['geared', 'Geared motor 6 V (slow, strong)'], ['big', '12 V motor']] }],
    draw: (_p, v) => (
      <g>
        {leads(0, '#e5484d', 10, '#1b1f24', -14)}
        <rect x={-16} y={-46} width={42} height={32} rx={8} fill="#c7cdd4" stroke="#868e97" />
        <rect x={-16} y={-46} width={10} height={32} rx={3} fill="#9aa2ab" />
        {spinning(v.rpm ?? 0, 5, -56, <g><circle cx={5} cy={-56} r={9} fill="#f0c419" opacity={0.9} /><rect x={4} y={-65} width={2} height={18} fill="#a37a00" /></g>)}
        <circle cx={5} cy={-56} r={2} fill="#555" />
        <text x={5} y={-26} text-anchor="middle" class="part-text" style={{ fontSize: '5px', fill: '#222' }}>{Math.round(Math.abs(v.rpm ?? 0))} rpm</text>
        {warnMark(v, 24, -48)}
      </g>
    ),
    bom: (p) => (p.props.size === 'big' ? 'DC motor 12 V' : p.props.size === 'geared' ? 'Geared DC motor 6 V' : 'Hobby DC motor 3–6 V'),
  },
  {
    type: 'fan', label: 'Fan', category: 'Motion', prefix: 'FAN', ...LOAD_ACTS,
    help: 'A brushless cooling fan (red +, black −): switch it with a MOSFET or relay from its own supply. Air for wind tunnels, flyers and wind turbines.',
    pins: twoPins(), box: [-30, -76, 40, 2], props: { volts: 12 },
    fields: [{ key: 'volts', label: 'Fan', options: [[5, '5 V'], [12, '12 V']] }],
    draw: (p, v) => (
      <g>
        {leads(0, '#e5484d', 10, '#1b1f24', -14)}
        <rect x={-30} y={-74} width={60} height={60} rx={6} fill="#24272c" stroke="#111" />
        <circle cx={0} cy={-44} r={26} fill="#16181c" />
        {spinning(v.rpm ?? 0, 0, -44, <g>{[0, 72, 144, 216, 288].map((a) => <path key={a} transform={`rotate(${a} 0 -44)`} d="M0 -44 C 6 -62, 18 -60, 18 -54 C 12 -50, 6 -48, 0 -44 Z" fill="#3a3f46" stroke="#555" stroke-width={0.5} />)}</g>)}
        <circle cx={0} cy={-44} r={7} fill="#30343a" />
        <text x={0} y={-42} text-anchor="middle" class="part-text" style={{ fontSize: '4.5px' }}>{p.props.volts ?? 12}V</text>
        {warnMark(v, 26, -70)}
      </g>
    ),
    bom: (p) => `Brushless fan ${p.props.volts ?? 12} V, 60–80 mm`,
  },
  {
    type: 'vibration', label: 'Vibration motor', category: 'Motion', prefix: 'VIB', ...LOAD_ACTS,
    help: 'A coin motor that buzzes: drive it through a transistor (with a diode across it) and set its strength with PWM.',
    pins: twoPins(), box: [-10, -30, 20, 2], props: {},
    draw: (_p, v) => {
      const on = Math.abs(v.rpm ?? 0) > 500;
      return (
        <g>
          {leads(0, '#e5484d', 10, '#3e63dd', -12)}
          <g>
            {on && <animateTransform attributeName="transform" type="translate" values="0 0; 0.8 0; -0.8 0; 0 0" dur="0.06s" repeatCount="indefinite" />}
            <circle cx={5} cy={-20} r={10} fill="#c7cdd4" stroke="#868e97" />
            <circle cx={5} cy={-20} r={6} fill="none" stroke="#868e97" stroke-width={0.6} />
          </g>
          {on && <path d="M-8 -28 l-3 -3 M18 -28 l3 -3 M-9 -14 l-3 2 M19 -14 l3 2" stroke="#d29922" stroke-width={1} class="sound-waves" />}
        </g>
      );
    },
    bom: () => 'Coin vibration motor 3 V',
  },
  {
    type: 'solenoid', label: 'Solenoid', category: 'Motion', prefix: 'SOL', ...LOAD_ACTS,
    help: 'Pulls (or pushes) its plunger while powered: strikes a drum or a bell, releases a latch. Switch it with a MOSFET and put a diode across it.',
    pins: twoPins(), box: [-16, -52, 30, 2], props: { volts: 12 },
    fields: [{ key: 'volts', label: 'Coil', options: [[5, '5 V'], [12, '12 V']] }],
    draw: (_p, v) => (
      <g>
        {leads(0, '#e5484d', 10, '#1b1f24', -12)}
        <rect x={-14} y={-38} width={38} height={26} rx={2} fill="#c7cdd4" stroke="#868e97" />
        <rect x={-10} y={-34} width={30} height={18} fill="#b5762f" />
        <rect x={v.pulled ? 16 : 22} y={-29} width={22} height={8} rx={1.5} fill="#8a939c" stroke="#5c646c" />
        <circle cx={v.pulled ? 38 : 44} cy={-25} r={3} fill="#5c646c" />
        {warnMark(v, -14, -44)}
      </g>
    ),
    bom: (p) => `Push-pull solenoid ${p.props.volts ?? 12} V`,
  },
  {
    type: 'valve', label: 'Solenoid valve', category: 'Motion', prefix: 'VALVE', ...LOAD_ACTS,
    help: 'Opens a water or air line while powered (normally closed): fill, launch, spray, bubble. Switch it with a MOSFET or relay, diode across it.',
    pins: twoPins(), box: [-34, -58, 44, 2], props: { volts: 12, medium: 'air' },
    fields: [{ key: 'volts', label: 'Coil', options: [[12, '12 V'], [24, '24 V']] }, { key: 'medium', label: 'For', options: [['air', 'air'], ['water', 'water']] }],
    draw: (p, v) => {
      const c = p.props.medium === 'water' ? '#3a8fd5' : '#c9d1d9';
      return (
        <g>
          {leads(0, '#e5484d', 10, '#1b1f24', -14)}
          <rect x={-8} y={-44} width={26} height={30} rx={2} fill="#2b2f36" stroke="#111" />
          <rect x={-34} y={-14 - 34} width={78} height={10} rx={2} fill="#b98d3b" stroke="#7d5c21" />
          {v.pulled && <path d="M-32 -43 H42" stroke={c} stroke-width={3} stroke-dasharray="4 3"><animate attributeName="stroke-dashoffset" from="14" to="0" dur="0.4s" repeatCount="indefinite" /></path>}
          <text x={5} y={-24} text-anchor="middle" class="part-text" style={{ fontSize: '5px' }}>{v.pulled ? 'open' : 'shut'}</text>
          {warnMark(v, 20, -52)}
        </g>
      );
    },
    bom: (p) => `Solenoid valve ${p.props.volts ?? 12} V, normally closed, for ${p.props.medium ?? 'air'}`,
  },
  {
    type: 'pump', label: 'Water pump', category: 'Motion', prefix: 'PUMP', ...LOAD_ACTS,
    help: 'A small submersible pump for fountains, water rockets and tides. Switch it with a MOSFET (diode across it); never run it dry for long.',
    pins: twoPins(), box: [-16, -56, 30, 2], props: { volts: 5 },
    fields: [{ key: 'volts', label: 'Pump', options: [[5, '5 V'], [12, '12 V']] }],
    draw: (_p, v) => (
      <g>
        {leads(0, '#e5484d', 10, '#1b1f24', -12)}
        <rect x={-14} y={-42} width={38} height={30} rx={8} fill="#1c1f24" stroke="#0008" />
        <rect x={20} y={-52} width={6} height={18} rx={2} fill="#1c1f24" />
        {Math.abs(v.rpm ?? 0) > 200 && <path d="M23 -54 q4 -6 8 0 q4 -6 8 0" fill="none" stroke="#3a8fd5" stroke-width={1.6} class="sound-waves" />}
        <text x={5} y={-24} text-anchor="middle" class="part-text" style={{ fontSize: '5px' }}>{Math.abs(v.rpm ?? 0) > 200 ? 'pumping' : 'pump'}</text>
      </g>
    ),
    bom: (p) => `Submersible water pump ${p.props.volts ?? 5} V`,
  },
  {
    type: 'lamp', label: 'Lamp', category: 'Lights', prefix: 'LAMP', ...LOAD_ACTS,
    help: 'A small filament bulb: glows with power. Switch it with a transistor, MOSFET or relay.',
    pins: [pin('1', 0, 0), pin('2', 10, 0)], box: [-10, -40, 20, 2], props: { volts: 12, watts: 3 },
    fields: [{ key: 'volts', label: 'Bulb', options: [[6, '6 V'], [12, '12 V']] }, { key: 'watts', label: 'Power', options: [[1, '1 W'], [3, '3 W'], [5, '5 W']] }],
    draw: (_p, v) => {
      const h = v.heat ?? 0;
      return (
        <g>
          {legs([0, 10], -10)}
          <rect x={-2} y={-16} width={14} height={6} fill="#b8bec6" />
          <circle cx={5} cy={-26} r={11} fill={h > 0.05 ? `rgb(255,${180 + 60 * h},${60 + 120 * h})` : '#e6e9ee'} opacity={0.55 + 0.45 * h} stroke="#aab" stroke-width={0.6} />
          <path d="M1 -18 L3 -28 L5 -24 L7 -28 L9 -18" fill="none" stroke={h > 0.05 ? '#fff6c0' : '#666'} stroke-width={0.8} />
          {glow(5, -26, 22, '#ffd27a', h)}
        </g>
      );
    },
    bom: (p) => `Filament lamp ${p.props.volts ?? 12} V ${p.props.watts ?? 3} W with holder`,
  },
  {
    type: 'speaker', label: 'Speaker', category: 'Sound', prefix: 'SPK', acts: ['tone', 'onoff'],
    help: 'An 8 Ω speaker: louder than a buzzer. Drive it through a transistor (or an amplifier), with 100 Ω in series if straight from a pin.',
    pins: twoPins(), box: [-16, -44, 26, 2], props: {},
    draw: (_p, v) => (
      <g>
        {leads(0, '#e5484d', 10, '#1b1f24', -12)}
        <circle cx={5} cy={-28} r={16} fill="#1c1f24" stroke="#0008" />
        <circle cx={5} cy={-28} r={10} fill="#30343a" />
        <circle cx={5} cy={-28} r={3} fill="#555" />
        {(v.tone ?? 0) > 0 && <path d="M24 -36 q5 8 0 16 M29 -40 q8 12 0 24" fill="none" stroke="#d29922" stroke-width={1.2} class="sound-waves" />}
      </g>
    ),
    bom: () => 'Speaker 8 Ω, 0.5 W',
  },
  {
    type: 'relay5', label: 'Relay (bare)', category: 'Motion', prefix: 'K', ...LOAD_ACTS,
    help: 'A 5 V relay: its coil (C1, C2) switches COM between NC and NO. Drive the coil with a transistor and a diode across it; the contacts can switch mains-free loads like a 12 V lamp.',
    pins: [pin('C1', 0, 0, 'coil'), pin('C2', 10, 0, 'coil'), pin('COM', 20, 0, 'COM'), pin('NC', 30, 0, 'NC (closed when off)'), pin('NO', 40, 0, 'NO (closed when on)')],
    box: [-6, -36, 46, 8], props: {},
    draw: (_p, v) => (
      <g>
        {legs([0, 10, 20, 30, 40], -8)}
        <rect x={-6} y={-34} width={52} height={26} rx={2} fill="#2a63c4" stroke="#173b7a" />
        <text x={20} y={-24} text-anchor="middle" class="part-text" style={{ fontSize: '5px' }}>5V RELAY</text>
        <path d={v.pulled ? 'M20 -12 L38 -16' : 'M20 -12 L30 -18'} stroke="#f0c419" stroke-width={1.4} />
        {['C1', 'C2', 'COM', 'NC', 'NO'].map((l, i) => <text key={l} x={i * 10} y={6} text-anchor="middle" class="pin-label">{l}</text>)}
      </g>
    ),
    bom: () => '5 V relay (SRD-05VDC or similar)',
  },
  {
    type: 'mosmod', label: 'MOSFET switch module', category: 'Motion', prefix: 'DRIVER', ...LOAD_ACTS,
    help: 'A ready MOSFET board: SIG to a pin, GND to GND; the load’s supply goes to VIN+ / VIN−, the load to OUT+ / OUT−. Up to 15 A at 5–36 V, with PWM.',
    pins: [pin('SIG', 0, 0, 'SIG'), pin('GND', 10, 0, 'GND'), pin('VIN+', 40, 0, 'VIN+'), pin('VIN-', 50, 0, 'VIN−'), pin('OUT+', 60, 0, 'OUT+'), pin('OUT-', 70, 0, 'OUT−')],
    internal: [['VIN+', 'OUT+'], ['VIN-', 'GND']], box: [-6, -40, 76, 6], props: {},
    draw: (_p, v) => (
      <g>
        {header(2, ['SIG', 'GND'])}
        <rect x={-6} y={-38} width={82} height={32} rx={2} fill={PCB_RED} stroke="#7f1d18" />
        <rect x={14} y={-34} width={16} height={18} fill="#1c1f24" />
        {[40, 50, 60, 70].map((x) => <rect key={x} x={x - 4} y={-12} width={8} height={10} fill="#2a8a4a" stroke="#14532d" />)}
        {[['VIN+', 40], ['VIN−', 50], ['OUT+', 60], ['OUT−', 70]].map(([l, x]) => <text key={l as string} x={x as number} y={-16} text-anchor="middle" class="pin-label">{l}</text>)}
        <circle cx={0} cy={-30} r={2.2} fill={v.pulled ? '#ff3b30' : '#4a1210'} />
      </g>
    ),
    bom: () => 'MOSFET switch module (e.g. dual-MOSFET D4184 board)',
  },
  // ------------------------------------------------------------ sensors and switches
  {
    type: 'beam', label: 'Beam-break sensor', category: 'Sensors', prefix: 'BEAM', press: 'broken', toggle: ['beam clear', 'beam broken'],
    help: 'An infrared emitter and receiver facing each other: OUT is pulled low while something breaks the beam (use the pin’s pull-up). Counts balls, starts races, wakes exhibits.',
    pins: [pin('VCC', 0, 0, 'VCC (red)'), pin('GND', 10, 0, 'GND (black)'), pin('OUT', 20, 0, 'OUT (white)')], box: [-26, -46, 50, 2],
    props: {}, power: { vcc: 'VCC', gnd: 'GND', min: 3.3, max: 5.5 }, reads: [{ prop: 'broken', label: 'beam broken', unit: '', min: 0, max: 1 }],
    draw: (_p, v) => (
      <g class="sim-press">
        <path d="M0 0 V-14 M10 0 V-14 M20 0 V-14" stroke="#888" stroke-width={1.2} />
        <rect x={-24} y={-40} width={12} height={22} rx={2} fill="#1c1f24" />
        <rect x={34} y={-40} width={12} height={22} rx={2} fill="#1c1f24" />
        <text x={-18} y={-43} text-anchor="middle" class="pin-label">TX</text>
        <text x={40} y={-43} text-anchor="middle" class="pin-label">RX</text>
        <path d="M-12 -29 H34" stroke={v.pressed ? '#555' : '#ff5a5a'} stroke-width={1.2} stroke-dasharray={v.pressed ? '2 4' : '0'} />
        {v.pressed && <rect x={8} y={-38} width={6} height={18} rx={2} fill="#d29922" />}
        <rect x={-4} y={-14} width={28} height={8} rx={2} fill="#1c1f24" />
      </g>
    ),
    bom: () => 'IR beam-break sensor pair (3 or 5 mm)',
  },
  {
    type: 'pulse', label: 'Pulse sensor', category: 'Sensors', prefix: 'PULSE', toggle: ['no finger', 'finger on'],
    help: 'A clip or pad for a fingertip: S rises with each heartbeat (an analogue pin). Count beats to drive a drum, a light or a counter.',
    pins: [pin('S', 0, 0, 'S (signal)'), pin('VCC', 10, 0, '+'), pin('GND', 20, 0, '−')], box: [-8, -42, 28, 2],
    props: {}, power: { vcc: 'VCC', gnd: 'GND', min: 3, max: 5.5 },
    sim: [{ key: 'bpm', label: 'Heart rate', min: 40, max: 180, step: 1, unit: ' bpm', value: 72 }],
    reads: [{ prop: 'signal', label: 'signal', unit: '%', min: 0, max: 100 }],
    draw: (_p, v) => (
      <g class="sim-press">
        {leads(0, '#8e4ec6', 10, '#e5484d', -12)}
        <path d="M20 0 V-12" stroke="#1b1f24" stroke-width={1.8} />
        <circle cx={10} cy={-26} r={14} fill="#1e2a44" stroke="#0b1220" />
        <path d="M2 -26 h4 l2 -6 l3 12 l2 -6 h7" fill="none" stroke={v.pressed ? '#ff3b30' : '#58a6ff'} stroke-width={1.2} />
        {v.pressed && glow(10, -26, 12, '#ff3b30', 0.5)}
      </g>
    ),
    bom: () => 'Pulse sensor (optical, analogue output)',
  },
  {
    type: 'sound', label: 'Sound sensor', category: 'Sensors', prefix: 'SOUND',
    help: 'A microphone module: AO follows the sound (an analogue pin), DO goes high when it is louder than the module’s knob. Clap switches, noise meters.',
    pins: [pin('AO', 0, 0, 'AO'), pin('GND', 10, 0, 'GND'), pin('VCC', 20, 0, '+'), pin('DO', 30, 0, 'DO')], box: [-6, -46, 36, 6],
    props: {}, power: { vcc: 'VCC', gnd: 'GND', min: 3.3, max: 5.5 },
    sim: [{ key: 'loud', label: 'Loudness', min: 0, max: 100, step: 1, unit: '%', value: 10 }],
    reads: [{ prop: 'loudness', label: 'loudness', unit: '%', min: 0, max: 100 }],
    draw: () => (
      <g>
        {header(4, ['AO', 'G', '+', 'DO'])}
        <rect x={-6} y={-36} width={40} height={30} rx={2} fill={PCB_BLUE} stroke="#164a85" />
        <circle cx={6} cy={-24} r={8} fill="#d0d4da" stroke="#868e97" />
        <circle cx={6} cy={-24} r={5} fill="#2b2f36" />
        <rect x={20} y={-32} width={9} height={9} fill="#1f4fd8" stroke="#0b2a7a" />
      </g>
    ),
    bom: () => 'Microphone sound sensor module (analogue + digital out)',
  },
  {
    type: 'hall', label: 'Hall sensor (magnet)', category: 'Sensors', prefix: 'HALL', press: 'magnet', toggle: ['no magnet', 'magnet near'],
    help: 'Notices a magnet (A3144 style): OUT is pulled low while a magnet’s south pole is near; use the pin’s pull-up. Counts wheel turns, detects closed doors.',
    pins: [pin('VCC', 0, 0, 'VCC'), pin('GND', 10, 0, 'GND'), pin('OUT', 20, 0, 'OUT')], box: [-5, -28, 25, 8],
    props: {}, power: { vcc: 'VCC', gnd: 'GND', min: 3, max: 24 }, reads: [{ prop: 'magnet', label: 'magnet near', unit: '', min: 0, max: 1 }],
    draw: (_p, v) => (
      <g class="sim-press">
        {legs([0, 10, 20], -10)}
        <rect x={0} y={-20} width={20} height={10} rx={1} fill="#1c1f24" />
        <text x={10} y={-13} text-anchor="middle" class="part-text" style={{ fontSize: '4px' }}>3144</text>
        {v.pressed && <g><rect x={2} y={-32} width={16} height={8} rx={1} fill="#c0392b" /><rect x={2} y={-32} width={8} height={8} rx={1} fill="#2f81f7" /></g>}
        {['V', 'G', 'O'].map((l, i) => <text key={l} x={i * 10} y={6} text-anchor="middle" class="pin-label">{l}</text>)}
      </g>
    ),
    bom: () => 'Hall effect switch A3144 (or similar)',
  },
  {
    type: 'tilt', label: 'Tilt switch', category: 'Buttons', prefix: 'TILT', press: 'tilted', toggle: ['upright', 'tilted'],
    help: 'A ball that closes the switch while upright and opens it when tilted: one leg to a pin (pull-up), the other to GND.',
    pins: [pin('1', 0, 0), pin('2', 10, 0)], box: [-5, -30, 15, 2], props: {}, reads: [{ prop: 'tilted', label: 'tilted', unit: '', min: 0, max: 1 }],
    draw: (_p, v) => (
      <g class="sim-press" transform={v.pressed ? 'rotate(-35 5 -2)' : undefined}>
        {legs([0, 10], -8)}
        <rect x={-2} y={-28} width={14} height={20} rx={6} fill="#c7cdd4" stroke="#868e97" />
        <circle cx={5} cy={v.pressed ? -22 : -13} r={3.5} fill="#666" />
      </g>
    ),
    bom: () => 'Tilt ball switch (SW-520D)',
  },
  {
    type: 'reed', label: 'Reed switch', category: 'Buttons', prefix: 'REED', press: 'magnet', toggle: ['no magnet', 'magnet near'],
    help: 'Glass with two thin contacts that close near a magnet: hidden door and drawer switches. One leg to a pin (pull-up), the other to GND.',
    pins: [pin('1', 0, 0), pin('2', 40, 0)], box: [-3, -12, 43, 6], props: {}, reads: [{ prop: 'magnet', label: 'magnet near', unit: '', min: 0, max: 1 }],
    draw: (_p, v) => (
      <g class="sim-press">
        <line x1={0} y1={0} x2={40} y2={0} stroke={LEG} stroke-width={1.6} />
        <rect x={8} y={-4} width={24} height={8} rx={4} fill="#cfe8f5" opacity={0.6} stroke="#9cc" stroke-width={0.6} />
        <path d={v.pressed ? 'M10 0 H30' : 'M10 0 H19 M21 0.8 H30'} stroke="#c9a227" stroke-width={1} />
        {v.pressed && <rect x={10} y={-11} width={20} height={5} rx={1} fill="#c0392b" />}
      </g>
    ),
    bom: () => 'Reed switch (normally open) and a small magnet',
  },
  {
    type: 'limit', label: 'Limit switch', category: 'Buttons', prefix: 'LIMIT', press: 'pressed',
    help: 'A lever micro switch: COM joins NO while pressed (and NC while not). Ends of travel, doors, ball runs.',
    pins: [pin('COM', 0, 0, 'COM'), pin('NC', 10, 0, 'NC'), pin('NO', 20, 0, 'NO')], box: [-6, -34, 26, 8], props: {}, reads: [{ prop: 'pressed', label: 'pressed', unit: '', min: 0, max: 1 }],
    draw: (_p, v) => (
      <g class="sim-press">
        {legs([0, 10, 20], -8)}
        <rect x={-6} y={-22} width={32} height={14} rx={1.5} fill="#1c1f24" />
        <path d={v.pressed ? 'M-4 -22 L24 -26' : 'M-4 -22 L24 -32'} stroke="#c0c6ce" stroke-width={1.6} />
        <circle cx={24} cy={v.pressed ? -26 : -32} r={2.4} fill="#c0c6ce" />
        {['C', 'NC', 'NO'].map((l, i) => <text key={l} x={i * 10} y={6} text-anchor="middle" class="pin-label">{l}</text>)}
      </g>
    ),
    bom: () => 'Lever micro switch (limit switch)',
  },
  {
    type: 'fsr', label: 'Force sensor', category: 'Sensors', prefix: 'FORCE',
    help: 'A pad whose resistance falls as you press it: with 10 kΩ to GND it makes a press-strength reading on an analogue pin.',
    pins: [pin('1', 0, 0), pin('2', 10, 0)], box: [-14, -50, 24, 2], props: {},
    sim: [{ key: 'force', label: 'Press', min: 0, max: 100, step: 1, unit: '%', value: 0 }],
    reads: [{ prop: 'force', label: 'press', unit: '%', min: 0, max: 100 }],
    draw: (_p, v) => (
      <g>
        <path d="M0 0 V-14 M10 0 V-14" stroke={LEG} stroke-width={1.4} />
        <rect x={0} y={-24} width={10} height={10} fill="#2b2f36" />
        <circle cx={5} cy={-36} r={13} fill="#2b2f36" stroke="#111" />
        <circle cx={5} cy={-36} r={9} fill="none" stroke="#666" stroke-width={0.6} />
        {(v.value ?? 0) > 0 && <circle cx={5} cy={-36} r={2 + (v.value ?? 0) / 14} fill="#d29922" opacity={0.6} />}
      </g>
    ),
    bom: () => 'Force-sensitive resistor (FSR, round pad)',
  },
  {
    type: 'flex', label: 'Flex sensor', category: 'Sensors', prefix: 'FLEX',
    help: 'A strip whose resistance rises as it bends: on a glove or a hinge, with 47 kΩ to GND into an analogue pin.',
    pins: [pin('1', 0, 0), pin('2', 10, 0)], box: [-6, -70, 16, 2], props: {},
    sim: [{ key: 'bend', label: 'Bend', min: 0, max: 100, step: 1, unit: '%', value: 0 }],
    reads: [{ prop: 'bend', label: 'bend', unit: '%', min: 0, max: 100 }],
    draw: (_p, v) => {
      const b = (v.value ?? 0) / 100;
      return (
        <g>
          {legs([0, 10], -8)}
          <path d={`M-1 -8 Q${-1 - 22 * b} -38 ${-1 - 26 * b} ${-66 + 14 * b} L${11 - 26 * b} ${-66 + 14 * b} Q${11 - 22 * b} -38 11 -8 Z`} fill="#3d4652" stroke="#222" stroke-width={0.6} />
        </g>
      );
    },
    bom: () => 'Flex sensor 2.2"',
  },
  {
    type: 'ntc', label: 'Thermistor (NTC 10 kΩ)', category: 'Sensors', prefix: 'NTC',
    help: 'Its resistance falls as it warms: with 10 kΩ to GND (or to 5 V) into an analogue pin it reads temperature. Waterproof ones go in liquids.',
    pins: [pin('1', 0, 0), pin('2', 10, 0)], box: [-5, -24, 15, 2], props: {},
    sim: [{ key: 'temperature', label: 'Temperature', min: -20, max: 100, step: 0.5, unit: '°C', value: 25 }],
    reads: [{ prop: 'temperature', label: 'temperature', unit: '°C', min: -20, max: 100 }],
    draw: () => (
      <g>
        {legs([0, 10], -10)}
        <ellipse cx={5} cy={-15} rx={6} ry={7} fill="#2b4a7a" stroke="#14263f" />
        <text x={5} y={-13.5} text-anchor="middle" class="part-text" style={{ fontSize: '4px' }}>103</text>
      </g>
    ),
    bom: () => 'NTC thermistor 10 kΩ (B 3950)',
  },
  // ------------------------------------------------------------ measuring
  {
    type: 'meter', label: 'Multimeter', category: 'Measure', prefix: 'METER',
    help: 'Volts: COM and V across a part. Amps: break the circuit and put COM and A in the gap. Ohms: across a part with the power off. Choose in Inputs while simulating.',
    pins: [pin('COM', 0, 0, 'COM'), pin('V', 10, 0, 'V / Ω'), pin('A', 20, 0, 'A')], box: [-22, -92, 42, 2], props: {},
    sim: [{ key: 'mode', label: 'Measure', min: 0, max: 2, step: 1, unit: '', value: 0, options: [[0, 'DC volts'], [1, 'DC amps'], [2, 'ohms']] }],
    draw: (_p, v) => (
      <g>
        <path d="M0 0 V-14" stroke="#1b1f24" stroke-width={1.8} />
        <path d="M10 0 V-14" stroke="#e5484d" stroke-width={1.8} />
        <path d="M20 0 V-14" stroke="#f0a63c" stroke-width={1.8} />
        <rect x={-22} y={-90} width={54} height={76} rx={5} fill="#e0a52a" stroke="#9c6f10" />
        <rect x={-17} y={-84} width={44} height={20} rx={2} fill="#c7d3b8" stroke="#6c7a5c" />
        <text x={5} y={-70} text-anchor="middle" class="part-text" style={{ fontSize: '8px', fill: '#1a2414' }}>{v.text ?? '----'}</text>
        <circle cx={5} cy={-44} r={10} fill="#2b2f36" stroke="#111" />
        <line x1={5} y1={-44} x2={5 + 8 * Math.cos(((v.value ?? 0) * 60 - 120) * (Math.PI / 180))} y2={-44 + 8 * Math.sin(((v.value ?? 0) * 60 - 120) * (Math.PI / 180))} stroke="#fff" stroke-width={1.4} />
        <text x={5} y={-26} text-anchor="middle" class="pin-label" style={{ fill: '#3a2a05' }}>{['V', 'A', 'Ω'][v.value ?? 0]}</text>
        {['COM', 'V', 'A'].map((l, i) => <text key={l} x={i * 10} y={-17} text-anchor="middle" class="pin-label" style={{ fill: '#3a2a05' }}>{l}</text>)}
      </g>
    ),
    bom: () => 'Digital multimeter',
  },
  {
    type: 'probe', label: 'Scope probe', category: 'Measure', prefix: 'PROBE',
    help: 'Wire its tip to any point: its voltage (against GND) shows as a trace in Scope while simulating. Four channels, one colour each.',
    pins: [pin('TIP', 0, 0, 'tip')], box: [-6, -34, 6, 2], props: { channel: 1 },
    fields: [{ key: 'channel', label: 'Channel', options: [[1, 'CH1 (yellow)'], [2, 'CH2 (cyan)'], [3, 'CH3 (magenta)'], [4, 'CH4 (green)']] }],
    draw: (p) => {
      const col = PROBE_COLORS[(Number(p.props.channel) || 1) - 1] ?? PROBE_COLORS[0];
      return (
        <g>
          {leg(0, 0, -8)}
          <rect x={-3} y={-28} width={6} height={20} rx={2} fill="#2b2f36" stroke={col} stroke-width={1.2} />
          <circle cx={0} cy={-31} r={4} fill={col} />
          <text x={7} y={-26} class="pin-label" style={{ fill: col }}>CH{p.props.channel ?? 1}</text>
        </g>
      );
    },
    bom: () => 'Oscilloscope probe (or the simulator’s scope)',
  },
];


export function isLoad(type: string): boolean {
  return ['dcmotor', 'fan', 'vibration', 'solenoid', 'valve', 'pump', 'lamp', 'speaker', 'relay5', 'mosmod'].includes(type);
}

