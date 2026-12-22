// The circuit as electricity: every net becomes a node of the analogue simulator, the board's pins
// become sources (outputs, with PWM, servo pulses and tones as switching waves), pull-ups or inputs,
// and every part becomes its elements (an LED a diode, a motor a winding with back-EMF and inertia, a
// relay a coil that moves contacts…). It runs in real time while simulating; parts read their
// brightness, speed or state from it, the program's input pins read its voltages, and the scope
// records the probes.
import type { CircuitPart } from '../shared/model';
import { Analog, BJT, Capacitor, Diode, DIODES, Elem, Inductor, ledModel, Motor, MOSFET, OpAmp, Regulator, Resistor, Switch, VSource } from './analog';
import type { BoardPin } from './boards';
import type { Net, Netlist, SimState } from './netlist';
import { PARTS, type PartView } from './parts';

/** The visitor's settings for a part (pressed, dial position, sensor values), with defaults. */
export function partInputs(st: SimState, part: CircuitPart): Record<string, number> {
  const def = PARTS[part.type];
  const o: Record<string, number> = { pressed: 0 };
  for (const s of def?.sim ?? []) o[s.key] = s.value;
  return { ...o, ...(st.inputs[part.id] ?? {}) };
}

/** Output resistance of a board's pins (ohms). */
const ROUT: Record<string, number> = { uno: 25, nano: 25, mega: 25, esp32: 30, esp8266: 30, pico: 40, rpi: 40, expeyes: 100 };
/** The most a pin should give (amps) before it is overloaded. */
const PIN_MAX: Record<string, number> = { uno: 0.04, nano: 0.04, mega: 0.04, esp32: 0.04, esp8266: 0.012, pico: 0.012, rpi: 0.016, expeyes: 0.01 };

/** PWM, tones and servo pulses switch at these rates in the simulation (slower than real, same average). */
const PWM_HZ = 100;
const SERVO_HZ = 50;

interface PinModel {
  pin: BoardPin;
  node: number;
  src: VSource;
  /** Switching wave: frequency and duty while the program drives one. */
  hz: number;
  duty: number;
  level: number;
}

interface Motorish { motor: Motor; nominal: number; rated: number }
interface Coil { coil: Inductor; nominal: number; pulled: boolean; contacts?: [Switch, Switch] }

/** What one part is made of in the simulation. */
interface PartModel {
  part: CircuitPart;
  e: Record<string, Elem>;
  /** A module's own on/off (a relay module's contacts, judged from its input). */
  on?: boolean;
  motor?: Motorish;
  coil?: Coil;
  /** Updates sources and switches from the visitor's inputs and the program (each step). */
  update?: (inp: Record<string, number>, st: SimState, t: number) => void;
}

export interface Sample {
  t: number;
  v: number;
}

export class Electrics {
  an = new Analog();
  nodeOf = new Map<string, number>();
  pins: PinModel[] = [];
  parts = new Map<string, PartModel>();
  /** Average current through each part's main element over the last advance (A). */
  avgI = new Map<string, number>();
  /** Average power in lamps (W). */
  avgP = new Map<string, number>();
  /** Probe recordings by channel (1–4): times (s) and volts. */
  scope = new Map<number, { t: Float32Array; v: Float32Array; at: number; n: number }>();
  /** Warnings worth telling once per run (pin overloads, reversed capacitors…). */
  warnings: string[] = [];
  private warned = new Set<string>();
  private st: SimState | null = null;
  private vb: number;
  /** Advanced in real time by the simulator (rather than settled on each reading). */
  live = false;

  constructor(public nl: Netlist) {
    this.vb = nl.board.volts;
    this.build();
  }

  node(net: string): number {
    return this.nodeOf.get(net) ?? 0;
  }

  pinNode(part: string, pin: string): number {
    return this.node(this.nl.netOf(`${part}:${pin}`));
  }

  private build() {
    const an = this.an;
    // Nets: those on the board's GND are ground; every other net is a node.
    for (const net of this.nl.nets.values()) this.nodeOf.set(net.id, net.gnd ? 0 : an.node(netName(net)));
    const board = this.nl.board;
    const rout = ROUT[board.id] ?? 30;
    for (const net of this.nl.nets.values()) {
      const n = this.node(net.id);
      for (const key of net.keys) {
        if (!key.startsWith('board:')) continue;
        const bp = board.pins.find((q) => `board:${q.id}` === key);
        if (!bp) continue;
        if (bp.kind === 'vcc' && n) an.add(new VSource(n, 0, bp.volts ?? board.volts, 0.03)).name = `board:${bp.id}`;
      }
      for (const bp of net.io) {
        const src = an.add(new VSource(n, 0, 0, 1e9));
        src.name = `pin:${bp.id}`;
        const pm: PinModel = { pin: bp, node: n, src, hz: 0, duty: 0, level: 0 };
        src.wave = (t) => (pm.hz > 0 ? (((t * pm.hz) % 1) < pm.duty ? pm.level : 0) : pm.level);
        src.waveAvg = (t0, t1) => (pm.hz > 0 ? pm.level * pulseAverage(t0, t1, pm.hz, pm.duty) : pm.level);
        this.pins.push(pm);
        void rout;
      }
    }
    if (board.id === 'expeyes') {
      // Inside an ExpEYES: SEN is pulled to 3.3 V through 5.1 kΩ, IN2 down to GND through 100 kΩ.
      an.add(new VSource(this.node(this.nl.netOf('board:SEN')), 0, 3.3, 5100));
      an.add(new Resistor(this.node(this.nl.netOf('board:IN2')), 0, 100e3));
    }
    for (const p of this.nl.circuit.parts) {
      const m = this.model(p);
      if (m) this.parts.set(p.id, m);
    }
  }

  // ------------------------------------------------------------ parts

  private model(p: CircuitPart): PartModel | null {
    const an = this.an;
    const n = (pin: string) => this.pinNode(p.id, pin);
    const m: PartModel = { part: p, e: {} };
    const add = <T extends Elem>(role: string, e: T): T => {
      e.name = `${p.id}:${role}`;
      m.e[role] = an.add(e);
      return e;
    };
    const supplyLoad = (vcc: string, gnd: string, amps: number) => add('load', new Resistor(n(vcc), n(gnd), Math.max(1, 5 / amps)));
    /** A module output: a source of `v(inp, vcc)` volts behind `r` ohms between OUT and GND (open collector: only pulls low). */
    const moduleOut = (out: string, gnd: string, vcc: string, fn: (inp: Record<string, number>, vcc: number, t: number) => number, r = 100) => {
      const src = add('out', new VSource(n(out), n(gnd), 0, r));
      return (inp: Record<string, number>, _st: SimState, t: number) => {
        const vs = this.an.volts(n(vcc)) - this.an.volts(n(gnd));
        src.volts = vs > 1.5 ? fn(inp, vs, t) : 0;
      };
    };
    const openCollector = (out: string, gnd: string, vcc: string, active: (inp: Record<string, number>) => boolean) => {
      const sw = add('out', new Switch(n(out), n(gnd), false, 20));
      return (inp: Record<string, number>) => {
        const vs = this.an.volts(n(vcc)) - this.an.volts(n(gnd));
        sw.closed = vs > 1.5 && active(inp);
      };
    };
    switch (p.type) {
      case 'led':
        add('d', new Diode(n('A'), n('K'), ledModel(p.props.color ?? 'red')));
        return m;
      case 'rgbled': {
        const anode = p.props.common === 'anode';
        for (const [c, col] of [['R', 'red'], ['G', 'green'], ['B', 'blue']] as const) add(c, anode ? new Diode(n('K'), n(c), ledModel(col)) : new Diode(n(c), n('K'), ledModel(col)));
        return m;
      }
      case 'resistor':
        add('r', new Resistor(n('1'), n('2'), Math.max(1, Number(p.props.ohms) || 220)));
        return m;
      case 'pot': {
        const r = Number(p.props.ohms) || 10000;
        const a = add('a', new Resistor(n('1'), n('W'), r / 2));
        const b = add('b', new Resistor(n('W'), n('2'), r / 2));
        m.update = (inp) => {
          const f = Math.max(0, Math.min(1, (inp.value ?? 50) / 100));
          a.r = r * (1 - f) + 1;
          b.r = r * f + 1;
        };
        return m;
      }
      case 'ldr': {
        const r = add('r', new Resistor(n('1'), n('2'), 10e3));
        m.update = (inp) => void (r.r = 200e3 * Math.pow(1 / 200, (inp.light ?? 60) / 100));
        return m;
      }
      case 'button': {
        const sw = add('sw', new Switch(n('1a'), n('2a')));
        m.update = (inp) => void (sw.closed = !!inp.pressed);
        return m;
      }
      case 'switch': {
        const on = add('on', new Switch(n('C'), n('1')));
        const off = add('off', new Switch(n('C'), n('2')));
        m.update = (inp) => {
          on.closed = !!inp.pressed;
          off.closed = !inp.pressed;
        };
        return m;
      }
      case 'joystick': {
        supplyLoad('VCC', 'GND', 0.001);
        const x = add('x', new VSource(n('VRX'), n('GND'), 0, 5000));
        const y = add('y', new VSource(n('VRY'), n('GND'), 0, 5000));
        const sw = add('sw', new Switch(n('SW'), n('GND')));
        m.update = (inp) => {
          const vs = this.an.volts(n('VCC')) - this.an.volts(n('GND'));
          x.volts = (((inp.x ?? 0) + 100) / 200) * Math.max(0, vs);
          y.volts = (((inp.y ?? 0) + 100) / 200) * Math.max(0, vs);
          sw.closed = !!inp.pressed;
        };
        return m;
      }
      case 'touch':
        supplyLoad('VCC', 'GND', 0.002);
        m.update = moduleOut('SIG', 'GND', 'VCC', (inp, vs) => (inp.pressed ? vs : 0));
        return m;
      case 'pir':
        supplyLoad('VCC', 'GND', 0.0001);
        m.update = moduleOut('OUT', 'GND', 'VCC', (inp) => (inp.pressed ? 3.3 : 0));
        return m;
      case 'light':
        supplyLoad('VCC', 'GND', 0.003);
        m.update = moduleOut('AO', 'GND', 'VCC', (inp, vs) => ((inp.light ?? 60) / 100) * vs, 1000);
        return m;
      case 'tmp36':
        supplyLoad('VS', 'GND', 0.00005);
        m.update = moduleOut('OUT', 'GND', 'VS', (inp, vs) => Math.max(0, Math.min(vs, 0.5 + 0.01 * (inp.temperature ?? 22))), 50);
        return m;
      case 'dht':
        supplyLoad('VCC', 'GND', 0.0015);
        add('pull', new VSource(n('DATA'), n('GND'), 0, 10e3)).wave = () => this.an.volts(n('VCC')) - this.an.volts(n('GND'));
        return m;
      case 'ultrasonic':
        supplyLoad('VCC', 'GND', 0.015);
        add('trig', new Resistor(n('TRIG'), n('GND'), 1e6));
        add('echo', new Resistor(n('ECHO'), n('GND'), 1e6));
        return m;
      case 'buzzer':
        add('r', new Resistor(n('P'), n('N'), 1000));
        return m;
      case 'speaker':
        add('r', new Resistor(n('P'), n('N'), 8));
        return m;
      case 'servo': {
        const load = supplyLoad('VCC', 'GND', 0.01);
        add('sig', new Resistor(n('SIG'), n('GND'), 1e6));
        m.update = (_inp, st) => {
          const pinId = this.drivenBy(n('SIG'));
          const moving = pinId ? st.pins[pinId]?.s !== undefined : false;
          load.r = moving ? 5 / 0.15 : 5 / 0.01;
        };
        return m;
      }
      case 'neopixel': {
        const load = supplyLoad('VCC', 'GND', 0.008);
        add('din', new Resistor(n('DIN'), n('GND'), 1e6));
        m.update = (_inp, st) => {
          const pinId = this.drivenBy(n('DIN'));
          const s = pinId ? st.neo[pinId] : undefined;
          let amps = (Number(p.props.count) || 8) * 0.001;
          if (s) for (let i = 0; i + 6 <= s.length; i += 6) amps += ((parseInt(s.slice(i, i + 2), 16) + parseInt(s.slice(i + 2, i + 4), 16) + parseInt(s.slice(i + 4, i + 6), 16)) / 255) * 0.02;
          load.r = 5 / Math.max(1e-4, amps);
        };
        return m;
      }
      case 'relay': {
        // A relay module: its input LED and transistor, its coil supply, and the contacts it switches.
        const coilLoad = supplyLoad('VCC', 'GND', 0.001);
        const low = p.props.active === 'low';
        add('in', low ? new Resistor(n('IN'), n('VCC'), 4700) : new Resistor(n('IN'), n('GND'), 4700));
        m.update = () => {
          const vs = this.an.volts(n('VCC')) - this.an.volts(n('GND'));
          const vin = this.an.volts(n('IN')) - this.an.volts(n('GND'));
          const on = vs > 3.5 && (low ? vs - vin > 2 : vin > 2);
          coilLoad.r = on ? 5 / 0.07 : 5 / 0.001;
          m.on = on;
        };
        return m;
      }
      case 'motor': {
        // A motor on a small H-bridge module: the bridge follows IN1/IN2 from the module's supply.
        const mot = new Motor(0, 0, 2.5, 0.005, 2e-6, 4e-7, 0, 2.5 * 0.015);
        const internalA = an.node(`${p.id}:A`), internalB = an.node(`${p.id}:B`);
        mot.nodes = [internalA, internalB];
        add('motor', mot);
        const a = add('ha', new VSource(internalA, n('GND'), 0, 0.5));
        const b = add('hb', new VSource(internalB, n('GND'), 0, 0.5));
        const draw = add('draw', new Resistor(n('VCC'), n('GND'), 1e6));
        m.motor = { motor: mot, nominal: 5, rated: 12 };
        m.update = (_inp, st) => {
          const vs = Math.max(0, this.an.volts(n('VCC')) - this.an.volts(n('GND')));
          const d = (pin: string) => {
            const id = this.drivenBy(n(pin));
            const o = id ? st.pins[id] : undefined;
            return !o ? 0 : o.p !== undefined ? o.p / 100 : o.v ? 1 : 0;
          };
          a.volts = d('IN1') * vs;
          b.volts = d('IN2') * vs;
          draw.r = Math.abs(mot.i) > 1e-4 ? Math.max(0.5, vs / Math.abs(mot.i)) : 1e6;
        };
        return m;
      }
      case 'display4':
        supplyLoad('VCC', 'GND', 0.03);
        add('clk', new Resistor(n('CLK'), n('VCC'), 10e3));
        add('dio', new Resistor(n('DIO'), n('VCC'), 10e3));
        return m;
      case 'lcd':
        supplyLoad('VCC', 'GND', 0.025);
        add('sda', new Resistor(n('SDA'), n('VCC'), 4700));
        add('scl', new Resistor(n('SCL'), n('VCC'), 4700));
        return m;
      // ---------------------------------------------------------- components
      case 'capacitor':
        add('c', new Capacitor(n('1'), n('2'), Number(p.props.farads) || 1e-7));
        return m;
      case 'ecap':
        add('c', new Capacitor(n('P'), n('N'), Number(p.props.farads) || 1e-4));
        add('leak', new Resistor(n('P'), n('N'), 1e7));
        return m;
      case 'inductor':
        add('l', new Inductor(n('1'), n('2'), Number(p.props.henries) || 1e-3));
        add('r', new Resistor(n('1'), n('2'), 1e7));
        return m;
      case 'diode':
        add('d', new Diode(n('A'), n('K'), DIODES[p.props.model] ?? DIODES['1N4007']));
        return m;
      case 'zener':
        add('d', new Diode(n('A'), n('K'), Number(p.props.volts) === 3.3 ? DIODES.zener33 : DIODES.zener51));
        return m;
      case 'npn':
      case 'pnp': {
        const pnp = p.type === 'pnp';
        const darl = p.props.model === 'TIP120';
        const bf = darl ? 1000 : p.props.model === 'BC547' || p.props.model === 'BC557' ? 300 : 150;
        const q = add('q', new BJT(n('C'), n('B'), n('E'), pnp, darl ? 5e-12 : 1e-14, bf, 2));
        // Collector–emitter breakdown (40 V; 60 V for the Darlington, which has its own clamp diode).
        add('bv', pnp ? new Diode(n('C'), n('E'), { is: 1e-12, n: 1.2, bv: darl ? 59 : 39 }) : new Diode(n('E'), n('C'), { is: 1e-12, n: 1.2, bv: darl ? 59 : 39 }));
        if (darl) {
          // A Darlington drops about twice a junction before it conducts: a diode in the base.
          const mid = an.node(`${p.id}:b`);
          q.nodes[1] = mid;
          add('vbe', new Diode(n('B'), mid, { is: 1e-14, n: 1 }));
          add('vbe-r', new Resistor(mid, n('E'), 8000));
        }
        return m;
      }
      case 'nmos':
      case 'pmos': {
        const pm = p.type === 'pmos';
        const small = p.props.model === '2N7000';
        add('q', new MOSFET(n('D'), n('G'), n('S'), pm, pm ? 3 : small ? 2.1 : 1.6, small ? 0.25 : pm ? 6 : 20, 0.01));
        // The body diode: from source to drain (N), drain to source (P); it also breaks down (avalanche) at 55 V.
        const body = { ...DIODES['1N4007'], rs: undefined, bv: small ? 59 : 54 };
        add('body', pm ? new Diode(n('D'), n('S'), body) : new Diode(n('S'), n('D'), body));
        add('gate', new Resistor(n('G'), n('S'), 1e9));
        return m;
      }
      case 'opamp':
      case 'comparator': {
        const oc = p.type === 'comparator';
        for (const k of ['1', '2']) add(`a${k}`, new OpAmp(n(`OUT${k}`), n(`IN${k}+`), n(`IN${k}-`), n('VCC'), n('GND'), oc ? 2e5 : 1e5, oc ? 30 : 50, 0.02, oc ? 0 : 1.5, oc));
        supplyLoad('VCC', 'GND', 0.0007);
        return m;
      }
      case 'timer555':
        this.timer555(p, add, n, m);
        return m;
      case 'reg5':
        add('reg', new Regulator(n('IN'), n('GND'), n('OUT'), 5, 2));
        return m;
      case 'reg33':
        add('reg', new Regulator(n('IN'), n('GND'), n('OUT'), 3.3, 1.1));
        return m;
      // ---------------------------------------------------------- power
      case 'battery9':
        add('src', new VSource(n('P'), n('N'), 9, 1.5));
        return m;
      case 'batterypack':
        add('src', new VSource(n('P'), n('N'), (Number(p.props.cells) || 4) * 1.5, 0.15 * (Number(p.props.cells) || 4)));
        return m;
      case 'supply': {
        add('src', new VSource(n('P'), n('N'), Number(p.props.volts) || 0, 0.05));
        return m;
      }
      case 'siggen': {
        const src = add('src', new VSource(n('OUT'), n('GND'), 0, 50));
        m.update = (inp) => {
          const f = Math.max(0.01, inp.freq ?? 2), a = inp.amp ?? 2.5, o = inp.offset ?? 2.5, w = inp.wave ?? 0;
          src.wave = (t) => {
            const ph = (t * f) % 1;
            return o + a * (w === 1 ? (ph < 0.5 ? 1 : -1) : w === 2 ? 1 - 4 * Math.abs(ph - 0.5) : Math.sin(2 * Math.PI * ph));
          };
        };
        return m;
      }
      // ---------------------------------------------------------- loads
      case 'dcmotor':
      case 'fan':
      case 'vibration':
      case 'pump': {
        const [r, k, j, f, nominal, rated] = motorParams(p);
        // PWM runs at 100 Hz here: the winding is given a 15 ms electrical response so that, as at the real
        // frequency, the current flows on through a flyback diode between pulses (speed follows the duty).
        const mot = add('motor', new Motor(n('P'), n('N'), r, k, j, f, motorLoad(p), r * 0.015));
        m.motor = { motor: mot, nominal, rated };
        if (p.type === 'fan') {
          // Brushless fans have electronics inside: they only turn one way round.
          const d = an.node(`${p.id}:d`);
          mot.nodes = [d, n('N')];
          add('rev', new Diode(n('P'), d, { is: 1e-9, n: 1.5, rs: 0.05 }));
        }
        return m;
      }
      case 'solenoid':
      case 'valve':
      case 'relay5': {
        const [a, b] = p.type === 'relay5' ? ['C1', 'C2'] : ['P', 'N'];
        const volts = p.type === 'relay5' ? 5 : Number(p.props.volts) || 12;
        const ohms = p.type === 'relay5' ? 70 : p.type === 'valve' ? (volts * volts) / 5 : (volts * volts) / 6;
        const mid = an.node(`${p.id}:coil`);
        const coil = add('coil', new Inductor(n(a), mid, p.type === 'relay5' ? 0.2 : 0.05));
        add('r', new Resistor(mid, n(b), ohms));
        m.coil = { coil, nominal: volts / ohms, pulled: false };
        if (p.type === 'relay5') m.coil.contacts = [add('no', new Switch(n('COM'), n('NO'))), add('nc', new Switch(n('COM'), n('NC'), true))];
        return m;
      }
      case 'lamp': {
        const v = Number(p.props.volts) || 12, w = Number(p.props.watts) || 3;
        add('r', new Resistor(n('1'), n('2'), (v * v) / w));
        return m;
      }
      case 'mosmod': {
        const g = an.node(`${p.id}:g`);
        add('gate-r', new Resistor(n('SIG'), g, 100));
        add('pull', new Resistor(g, n('GND'), 10e3));
        add('q', new MOSFET(n('OUT-'), g, n('VIN-'), false, 1.6, 30, 0.01));
        add('body', new Diode(n('VIN-'), n('OUT-'), { ...DIODES['1N4007'], rs: undefined, bv: 39 }));
        add('led', new Resistor(n('SIG'), n('GND'), 2000));
        return m;
      }
      // ---------------------------------------------------------- sensors and switches
      case 'beam':
        supplyLoad('VCC', 'GND', 0.02);
        m.update = openCollector('OUT', 'GND', 'VCC', (inp) => !!inp.pressed);
        return m;
      case 'hall':
        supplyLoad('VCC', 'GND', 0.004);
        m.update = openCollector('OUT', 'GND', 'VCC', (inp) => !!inp.pressed);
        return m;
      case 'pulse':
        supplyLoad('VCC', 'GND', 0.004);
        m.update = moduleOut('S', 'GND', 'VCC', (inp, vs, t) => vs * (0.5 + (inp.pressed ? 0.35 * heartbeat(t, inp.bpm ?? 72) : 0.02 * Math.sin(t * 7))), 470);
        return m;
      case 'sound': {
        supplyLoad('VCC', 'GND', 0.004);
        const ao = add('ao', new VSource(n('AO'), n('GND'), 0, 1000));
        const dout = add('do', new VSource(n('DO'), n('GND'), 0, 1000));
        let seed = 1;
        m.update = (inp) => {
          const vs = Math.max(0, this.an.volts(n('VCC')) - this.an.volts(n('GND')));
          const loud = (inp.loud ?? 10) / 100;
          seed = (seed * 16807) % 2147483647;
          const noise = (seed / 2147483647) * 2 - 1;
          ao.volts = vs * (0.5 + 0.45 * loud * noise);
          dout.volts = loud > 0.6 ? vs : 0;
        };
        return m;
      }
      case 'tilt': {
        const sw = add('sw', new Switch(n('1'), n('2')));
        m.update = (inp) => void (sw.closed = !inp.pressed);
        return m;
      }
      case 'reed': {
        const sw = add('sw', new Switch(n('1'), n('2')));
        m.update = (inp) => void (sw.closed = !!inp.pressed);
        return m;
      }
      case 'limit': {
        const no = add('no', new Switch(n('COM'), n('NO')));
        const nc = add('nc', new Switch(n('COM'), n('NC'), true));
        m.update = (inp) => {
          no.closed = !!inp.pressed;
          nc.closed = !inp.pressed;
        };
        return m;
      }
      case 'fsr': {
        const r = add('r', new Resistor(n('1'), n('2'), 1e7));
        m.update = (inp) => {
          const f = (inp.force ?? 0) / 100;
          r.r = f <= 0.005 ? 1e7 : 250 + 30e3 * Math.pow(0.01 / Math.max(0.01, f), 0.9) * 0.4;
        };
        return m;
      }
      case 'flex': {
        const r = add('r', new Resistor(n('1'), n('2'), 25e3));
        m.update = (inp) => void (r.r = 25e3 + 75e3 * ((inp.bend ?? 0) / 100));
        return m;
      }
      case 'ntc': {
        const r = add('r', new Resistor(n('1'), n('2'), 10e3));
        m.update = (inp) => {
          const T = (inp.temperature ?? 25) + 273.15;
          r.r = 10e3 * Math.exp(3950 * (1 / T - 1 / 298.15));
        };
        return m;
      }
      // ---------------------------------------------------------- measuring
      case 'meter': {
        // V: 10 MΩ across COM–V. A: a 0.1 Ω shunt across COM–A. Ω: 1 V behind 1 kΩ across COM–V.
        const vr = add('v', new Resistor(n('V'), n('COM'), 10e6));
        const shunt = add('a', new Switch(n('A'), n('COM'), false, 0.1, 1e9));
        const ohm = add('ohm', new VSource(n('V'), n('COM'), 1, 1e9));
        m.update = (inp) => {
          const mode = inp.mode ?? 0;
          vr.r = mode === 0 ? 10e6 : 1e9;
          shunt.closed = mode === 1;
          ohm.rint = mode === 2 ? 1000 : 1e9;
        };
        return m;
      }
      case 'probe':
        add('r', new Resistor(n('TIP'), 0, 1e7));
        return m;
    }
    return null;
  }

  /** NE555: two comparators (at ⅓ and ⅔ of the supply, or CTRL), a latch, the output stage and the
   *  discharge transistor. The latch is decided between steps from the voltages on THR and TRIG. */
  private timer555(p: CircuitPart, add: <T extends Elem>(role: string, e: T) => T, n: (pin: string) => number, m: PartModel) {
    const an = this.an;
    // The divider that sets CTRL (three 5 kΩ resistors).
    const mid = an.node(`${p.id}:third`);
    add('r1', new Resistor(n('VCC'), n('CTRL'), 5000));
    add('r2', new Resistor(n('CTRL'), mid, 5000));
    add('r3', new Resistor(mid, n('GND'), 5000));
    const out = add('out', new VSource(n('OUT'), n('GND'), 0, 15));
    const dis = add('dis', new Switch(n('DIS'), n('GND'), false, 10));
    add('q', new Resistor(n('VCC'), n('GND'), 5 / 0.006));
    add('trig', new Resistor(n('TRIG'), n('GND'), 1e8));
    add('thr', new Resistor(n('THR'), n('GND'), 1e8));
    add('rst', new VSource(n('RESET'), n('GND'), 0, 1e8));
    let q = false;
    m.update = () => {
      const g = an.volts(n('GND'));
      const vcc = an.volts(n('VCC')) - g;
      const ctrl = an.volts(n('CTRL')) - g;
      const thr = an.volts(n('THR')) - g, trg = an.volts(n('TRIG')) - g, rst = an.volts(n('RESET')) - g;
      if (vcc < 3 || (rst < 0.7 && this.drivenOrWired(n('RESET')))) q = false;
      else if (trg < ctrl / 2) q = true;
      else if (thr > ctrl) q = false;
      out.volts = q ? Math.max(0, vcc - 1.7) : 0;
      dis.closed = !q;
    };
  }

  // ------------------------------------------------------------ running

  /** The board pin (if any) on a node. */
  drivenBy(node: number): string | undefined {
    return this.pins.find((q) => q.node === node && node !== 0)?.pin.id;
  }

  private drivenOrWired(node: number): boolean {
    let count = 0;
    for (const e of this.an.elems) if (e.nodes.includes(node)) count++;
    return count > 1;
  }

  private applyPins(st: SimState) {
    const vb = this.vb;
    const rout = ROUT[this.nl.board.id] ?? 30;
    for (const pm of this.pins) {
      const o = st.pins[pm.pin.id];
      pm.hz = 0;
      pm.duty = 0;
      pm.level = 0;
      const src = pm.src;
      if (!o || !o.m || o.m === 'in' || o.m === 'adc' || o.m === 'dht') {
        src.rint = 1e8;
        src.volts = 0;
        if (o?.a !== undefined) {
          src.rint = 100;
          pm.level = o.a;
        }
        continue;
      }
      if (o.m === 'pullup') {
        src.rint = 40e3;
        pm.level = vb;
        continue;
      }
      src.rint = rout;
      if (o.a !== undefined) pm.level = o.a;
      else if (o.m === 'servo' || o.s !== undefined) {
        pm.level = vb;
        pm.hz = SERVO_HZ;
        pm.duty = (0.544 + ((o.s ?? 90) / 180) * 1.856) / 20;
      } else if (o.f) {
        pm.level = vb;
        pm.hz = Math.min(o.f, PWM_HZ);
        pm.duty = 0.5;
      } else if (o.p !== undefined) {
        pm.level = vb;
        const d = Math.max(0, Math.min(1, o.p / 100));
        if (d >= 1 || d <= 0) pm.level = d >= 1 ? vb : 0;
        else {
          pm.hz = PWM_HZ;
          pm.duty = d;
        }
      } else pm.level = o.v ? vb : 0;
    }
  }

  private switching(): boolean {
    return this.pins.some((q) => q.hz > 0) || [...this.parts.values()].some((m) => m.part.type === 'siggen' || m.part.type === 'timer555' || m.part.type === 'pulse' || m.part.type === 'sound');
  }

  /** Runs the circuit for `ms` milliseconds of time with the program's pins and the visitor's inputs. */
  advance(st: SimState, ms: number, maxSteps = 160): void {
    this.st = st;
    this.applyPins(st);
    const total = Math.max(0.0005, ms / 1000);
    const fast = this.switching();
    let dtMax = fast ? 0.0005 : this.an.reactive ? 0.002 : total;
    for (const m of this.parts.values()) if (m.part.type === 'siggen') dtMax = Math.min(dtMax, 1 / (Math.max(0.01, partInputs(st, m.part).freq ?? 2) * 40));
    const steps = Math.min(maxSteps, Math.max(1, Math.ceil(total / dtMax)));
    const dt = total / steps;
    const sumI = new Map<string, number>(), sumP = new Map<string, number>();
    for (let s = 0; s < steps; s++) {
      for (const m of this.parts.values()) m.update?.(partInputs(st, m.part), st, this.an.t + dt);
      if (!this.an.step(dt)) break;
      this.afterStep(sumI, sumP, dt);
      this.record();
    }
    for (const [k, v] of sumI) this.avgI.set(k, v / total);
    for (const [k, v] of sumP) this.avgP.set(k, v / total);
    this.checkLimits();
  }

  /** Settles a circuit without a program running (a static reading, for checks and tests). */
  settle(st: SimState): void {
    this.applyPins(st);
    this.advance(st, this.an.reactive || this.switching() ? 400 : 1, 1000);
  }

  private afterStep(sumI: Map<string, number>, sumP: Map<string, number>, dt: number) {
    const v = this.an.v;
    for (const m of this.parts.values()) {
      const id = m.part.id;
      const main = m.e.d ?? m.e.motor ?? m.e.r ?? m.e.coil ?? m.e.src;
      if (main) sumI.set(id, (sumI.get(id) ?? 0) + main.current(v) * dt);
      for (const c of ['R', 'G', 'B']) if (m.e[c]) sumI.set(`${id}:${c}`, (sumI.get(`${id}:${c}`) ?? 0) + m.e[c].current(v) * dt);
      if (m.part.type === 'lamp' && m.e.r) {
        const i = m.e.r.current(v);
        sumP.set(id, (sumP.get(id) ?? 0) + i * i * (m.e.r as Resistor).r * dt);
      }
      if (m.coil?.coil) {
        const i = Math.abs(m.coil.coil.current());
        if (!m.coil.pulled && i > 0.6 * m.coil.nominal) m.coil.pulled = true;
        else if (m.coil.pulled && i < 0.3 * m.coil.nominal) m.coil.pulled = false;
        if (m.coil.contacts) {
          m.coil.contacts[0].closed = m.coil.pulled;
          m.coil.contacts[1].closed = !m.coil.pulled;
        }
      }
    }
    for (const pm of this.pins) {
      const i = pm.src.current(v);
      sumI.set(`pin:${pm.pin.id}`, (sumI.get(`pin:${pm.pin.id}`) ?? 0) + Math.abs(pm.src.rint < 1e6 ? i : 0) * dt);
    }
  }

  private record() {
    for (const m of this.parts.values()) {
      if (m.part.type !== 'probe') continue;
      const ch = Number(m.part.props.channel) || 1;
      let buf = this.scope.get(ch);
      if (!buf) this.scope.set(ch, (buf = { t: new Float32Array(16384), v: new Float32Array(16384), at: 0, n: 0 }));
      buf.t[buf.at] = this.an.t;
      buf.v[buf.at] = this.an.volts(this.pinNode(m.part.id, 'TIP'));
      buf.at = (buf.at + 1) % buf.t.length;
      buf.n = Math.min(buf.n + 1, buf.t.length);
    }
  }

  /** The last `seconds` of a probe channel, oldest first. */
  trace(ch: number, seconds: number): Sample[] {
    const buf = this.scope.get(ch);
    if (!buf || !buf.n) return [];
    const out: Sample[] = [];
    const end = this.an.t;
    for (let k = 0; k < buf.n; k++) {
      const i = (buf.at - buf.n + k + buf.t.length) % buf.t.length;
      if (buf.t[i] >= end - seconds) out.push({ t: buf.t[i], v: buf.v[i] });
    }
    return out;
  }

  private warn(key: string, text: string) {
    if (this.warned.has(key)) return;
    this.warned.add(key);
    this.warnings.push(text);
  }

  private checkLimits() {
    const max = PIN_MAX[this.nl.board.id] ?? 0.04;
    for (const pm of this.pins) {
      const i = this.avgI.get(`pin:${pm.pin.id}`) ?? 0;
      if (i > max * 1.2) this.warn(`pin:${pm.pin.id}`, `${pm.pin.label} is giving ${Math.round(i * 1000)} mA: more than ${Math.round(max * 1000)} mA can damage it. Add a resistor, or switch the load with a transistor.`);
    }
  }

  // ------------------------------------------------------------ readings

  volts(): Map<string, number> {
    const out = new Map<string, number>();
    for (const [net, node] of this.nodeOf) out.set(net, this.an.volts(node));
    return out;
  }

  /** What each simulated part shows (merged into the program-driven views by the caller). */
  views(): Map<string, PartView> {
    const out = new Map<string, PartView>();
    const v = this.an.v;
    const V = (part: string, pin: string) => this.an.volts(this.pinNode(part, pin));
    for (const m of this.parts.values()) {
      const p = m.part, id = p.id;
      const view: PartView = {};
      const avg = this.avgI.get(id) ?? 0;
      switch (p.type) {
        case 'led': {
          view.lit = Math.max(0, Math.min(1, avg / 0.01));
          view.amps = avg;
          if (avg > 0.03) view.warn = `${Math.round(avg * 1000)} mA: too much for an LED (about 20 mA): add a resistor`;
          if (V(id, 'K') - V(id, 'A') > 5.5) view.warn = 'Reversed by more than 5 V: an LED can be damaged';
          break;
        }
        case 'rgbled':
          view.rgb = (['R', 'G', 'B'] as const).map((c) => Math.round(255 * Math.max(0, Math.min(1, Math.abs(this.avgI.get(`${id}:${c}`) ?? 0) / 0.01)))) as [number, number, number];
          break;
        case 'dcmotor':
        case 'fan':
        case 'vibration':
        case 'pump': {
          const mo = m.motor!;
          view.rpm = mo.motor.rpm();
          view.amps = avg;
          const volts = Math.abs(V(id, 'P') - V(id, 'N'));
          if (volts > 30 && volts > mo.rated * 2) view.warn = 'A high-voltage spike when it switches off: put a diode across it (stripe to +)';
          else if (volts > mo.rated * 1.5) view.warn = `${volts.toFixed(1)} V is too much for this motor (${mo.rated} V)`;
          break;
        }
        case 'motor':
          view.rpm = m.motor!.motor.rpm();
          break;
        case 'solenoid':
        case 'valve':
        case 'relay5': {
          view.pulled = !!m.coil?.pulled;
          view.amps = m.coil?.coil.current();
          if (Math.abs(V(id, p.type === 'relay5' ? 'C1' : 'P') - V(id, p.type === 'relay5' ? 'C2' : 'N')) > 40) view.warn = 'A high-voltage spike when it switches off: put a diode across the coil (stripe to +)';
          break;
        }
        case 'relay':
          view.pulled = !!m.on;
          break;
        case 'lamp': {
          const w = Number(p.props.watts) || 3;
          view.heat = Math.max(0, Math.min(1.2, (this.avgP.get(id) ?? 0) / w));
          break;
        }
        case 'mosmod':
          view.pulled = V(id, 'SIG') - V(id, 'GND') > 1.5;
          break;
        case 'ecap': {
          const rev = V(id, 'N') - V(id, 'P');
          if (rev > 1) view.warn = `Reversed (${rev.toFixed(1)} V): the stripe (−) goes to the lower voltage`;
          else if (V(id, 'P') - V(id, 'N') > (Number(p.props.volts) || 25)) view.warn = 'More voltage than it is rated for';
          break;
        }
        case 'reg5':
        case 'reg33': {
          const vin = V(id, 'IN') - V(id, 'GND');
          const vout = V(id, 'OUT') - V(id, 'GND');
          const iout = (m.e.reg as Regulator).iOut;
          const need = p.type === 'reg5' ? 7 : 4.5;
          if (vin > 0.5 && vin < need) view.warn = `${vin.toFixed(1)} V in: it needs at least ${need} V to give a steady ${p.type === 'reg5' ? 5 : 3.3} V`;
          else if ((vin - vout) * iout > 1.5) view.warn = `It turns ${((vin - vout) * iout).toFixed(1)} W into heat: it needs a heatsink`;
          break;
        }
        case 'battery9':
        case 'batterypack':
        case 'supply':
          view.amps = (m.e.src as VSource).current(v);
          break;
        case 'siggen': {
          const inp = this.st ? partInputs(this.st, p) : {};
          view.text = `${['sine', 'square', 'triangle'][inp.wave ?? 0]} ${+(inp.freq ?? 2).toPrecision(3)} Hz`;
          break;
        }
        case 'meter': {
          const inp = this.st ? partInputs(this.st, p) : { mode: 0 };
          const mode = inp.mode ?? 0;
          view.value = mode;
          if (mode === 0) view.text = fmt(V(id, 'V') - V(id, 'COM'), 'V');
          else if (mode === 1) view.text = fmt((V(id, 'A') - V(id, 'COM')) / 0.1, 'A');
          else {
            const vm = V(id, 'V') - V(id, 'COM');
            const i = (1 - vm) / 1000;
            view.text = i < 2.5e-8 ? 'OL' : fmt(vm / i, 'Ω');
          }
          break;
        }
        case 'npn':
        case 'pnp': {
          const ib = Math.abs((m.e.q as BJT).baseCurrent(v));
          if (ib > 0.05) view.warn = `${Math.round(ib * 1000)} mA into the base: put a 1 kΩ resistor in the base wire`;
          break;
        }
      }
      if (Object.keys(view).length) out.set(id, view);
    }
    return out;
  }
}

/** The share of [t0, t1] during which a pulse train (frequency, duty) is high. */
export function pulseAverage(t0: number, t1: number, hz: number, duty: number): number {
  if (t1 <= t0) return ((t0 * hz) % 1) < duty ? 1 : 0;
  const F = (t: number) => {
    const c = t * hz, whole = Math.floor(c);
    return (whole * duty + Math.min(c - whole, duty)) / hz;
  };
  return (F(t1) - F(t0)) / (t1 - t0);
}

function fmt(x: number, unit: string): string {
  const a = Math.abs(x);
  if (unit === 'Ω') return a >= 1e6 ? `${(x / 1e6).toFixed(2)}MΩ` : a >= 1e3 ? `${(x / 1e3).toFixed(2)}kΩ` : `${x.toFixed(1)}Ω`;
  if (a < 1 && a >= 1e-3 && unit === 'A') return `${(x * 1000).toFixed(1)}mA`;
  if (a < 1e-3 && unit === 'A') return `${(x * 1e6).toFixed(0)}µA`;
  return `${x.toFixed(a >= 10 ? 1 : 2)}${unit}`;
}

function netName(net: Net): string {
  return net.keys[0] ?? net.id;
}

/** A heartbeat shape between 0 and 1: a sharp rise, a fall and a smaller second bump. */
export function heartbeat(t: number, bpm: number): number {
  const ph = (t * bpm) / 60 % 1;
  const g = (x: number, c: number, w: number) => Math.exp(-((x - c) * (x - c)) / (2 * w * w));
  return g(ph, 0.1, 0.025) + 0.25 * g(ph, 0.3, 0.05);
}

/** Winding resistance, back-EMF constant, inertia, viscous friction, nominal and rated volts. A fan's
 *  air and a pump's water load them in proportion to speed (viscous); the others have a light load. */
function motorParams(p: CircuitPart): [number, number, number, number, number, number] {
  switch (p.type) {
    case 'fan':
      return Number(p.props.volts) === 5 ? [16, 0.012, 2e-6, 2e-6, 5, 5] : [48, 0.03, 5e-6, 1.2e-5, 12, 12];
    case 'vibration':
      // A coin motor: about 12 000 rpm and 70 mA at 3 V, most of it spent swinging its off-centre weight.
      return [20, 0.00127, 5e-9, 7e-8, 3, 3.6];
    case 'pump':
      return Number(p.props.volts) === 12 ? [40, 0.035, 3e-6, 1e-5, 12, 12] : [12, 0.012, 1e-6, 3e-6, 5, 6];
    default:
      if (p.props.size === 'geared') return [8, 0.04, 2e-5, 4e-5, 6, 6];
      if (p.props.size === 'big') return [4, 0.03, 2e-5, 4e-6, 12, 12];
      return [2.5, 0.0045, 3e-7, 4e-7, 4.5, 6];
  }
}

/** A steady load torque (N·m): what the motor turns besides itself. */
function motorLoad(p: CircuitPart): number {
  if (p.type === 'dcmotor') return p.props.size === 'geared' ? 0.01 : p.props.size === 'big' ? 0.005 : 0.0004;
  return 0;
}

const CACHE = new WeakMap<Netlist, Electrics>();

/** The electrics for a netlist (one per circuit version, kept while simulating). */
export function electricsFor(nl: Netlist): Electrics {
  let e = CACHE.get(nl);
  if (!e) CACHE.set(nl, (e = new Electrics(nl)));
  return e;
}

export function resetElectrics(nl: Netlist): void {
  CACHE.delete(nl);
}
