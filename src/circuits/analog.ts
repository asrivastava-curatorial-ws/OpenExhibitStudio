// An analogue circuit simulator: modified nodal analysis with Newton iterations and backward-Euler
// time steps. Every element is stamped in Norton form (conductances and current sources), so the
// unknowns are only the node voltages: voltage sources have a small inner resistance, capacitors
// and inductors are companion models, and diodes, transistors and op-amps are linearised at each
// iteration (with the usual junction-voltage limiting so that exponentials converge).

export const VT = 0.025852; // thermal voltage at 300 K

export interface Ctx {
  /** Node voltages of this iteration (index 0 is ground). */
  v: Float64Array;
  dt: number;
  t: number;
  /** Set by elements that had to limit a junction this iteration (not converged yet). */
  limited: boolean;
  /** Stamps. */
  g(a: number, b: number, g: number): void;
  /** A current `i` flowing from node a to node b through the element (source form: leaves a). */
  i(a: number, b: number, i: number): void;
  /** Transconductance: current from a to b of gm·(v[c] − v[d]). */
  gm(a: number, b: number, c: number, d: number, gm: number): void;
}

export abstract class Elem {
  /** Name for readings (part id, and pin or role). */
  name = '';
  nodes: number[] = [];
  nonlinear = false;
  reactive = false;
  abstract stamp(c: Ctx): void;
  /** After a time step: keep state (capacitor voltage, inductor current, motor speed). */
  accept(_c: Ctx): void {}
  /** Current through the element from its first node to its second (after a step). */
  current(_v: Float64Array): number {
    return 0;
  }
}

const vd = (v: Float64Array, a: number, b: number) => v[a] - v[b];

export class Resistor extends Elem {
  constructor(a: number, b: number, public r: number) {
    super();
    this.nodes = [a, b];
  }
  stamp(c: Ctx) {
    c.g(this.nodes[0], this.nodes[1], 1 / Math.max(1e-6, this.r));
  }
  current(v: Float64Array) {
    return vd(v, this.nodes[0], this.nodes[1]) / Math.max(1e-6, this.r);
  }
}

/** A switch: a small resistance when closed, a large one when open. */
export class Switch extends Elem {
  constructor(a: number, b: number, public closed = false, public ron = 0.05, public roff = 1e9) {
    super();
    this.nodes = [a, b];
  }
  stamp(c: Ctx) {
    c.g(this.nodes[0], this.nodes[1], 1 / (this.closed ? this.ron : this.roff));
  }
  current(v: Float64Array) {
    return vd(v, this.nodes[0], this.nodes[1]) / (this.closed ? this.ron : this.roff);
  }
}

/** A voltage source from b (−) to a (+) with an inner resistance; `wave` makes it change in time. */
export class VSource extends Elem {
  /** Average of the wave over a step (exact for pulse trains), preferred to sampling it at the step's end. */
  waveAvg?: (t0: number, t1: number) => number;
  /** The emf used in the last step. */
  last = 0;
  constructor(a: number, b: number, public volts: number, public rint = 0.02, public wave?: (t: number) => number) {
    super();
    this.nodes = [a, b];
  }
  emf(t: number, dt = 0) {
    if (this.waveAvg && dt > 0) return this.waveAvg(t - dt, t);
    return this.wave ? this.wave(t) : this.volts;
  }
  stamp(c: Ctx) {
    const g = 1 / Math.max(1e-4, this.rint);
    c.g(this.nodes[0], this.nodes[1], g);
    // Its current flows out of + into the circuit: a source pushing g·E from b to a.
    this.last = this.emf(c.t, c.dt);
    c.i(this.nodes[1], this.nodes[0], g * this.last);
  }
  /** Current delivered out of the + terminal. */
  current(v: Float64Array) {
    return (this.last - vd(v, this.nodes[0], this.nodes[1])) / Math.max(1e-4, this.rint);
  }
}

export class ISource extends Elem {
  constructor(a: number, b: number, public amps: number) {
    super();
    this.nodes = [a, b];
  }
  stamp(c: Ctx) {
    c.i(this.nodes[0], this.nodes[1], this.amps);
  }
}

export class Capacitor extends Elem {
  vPrev = 0;
  constructor(a: number, b: number, public c: number, public esr = 0) {
    super();
    this.nodes = [a, b];
    this.reactive = true;
  }
  stamp(c: Ctx) {
    const g = this.c / c.dt;
    const [a, b] = this.nodes;
    c.g(a, b, g);
    c.i(b, a, g * this.vPrev);
  }
  accept(c: Ctx) {
    this.vPrev = vd(c.v, this.nodes[0], this.nodes[1]);
  }
  current(v: Float64Array) {
    return 0 * v[0];
  }
}

export class Inductor extends Elem {
  iPrev = 0;
  lastG = 0;
  constructor(a: number, b: number, public l: number) {
    super();
    this.nodes = [a, b];
    this.reactive = true;
  }
  stamp(c: Ctx) {
    const g = c.dt / this.l;
    this.lastG = g;
    const [a, b] = this.nodes;
    c.g(a, b, g);
    c.i(a, b, this.iPrev);
  }
  accept(c: Ctx) {
    this.iPrev = this.iPrev + this.lastG * vd(c.v, this.nodes[0], this.nodes[1]);
  }
  current() {
    return this.iPrev;
  }
}

/** SPICE's junction voltage limiting: keeps exponentials from overflowing between iterations. */
export function pnjlim(vnew: number, vold: number, vt: number, vcrit: number): [number, boolean] {
  if (vnew > vcrit && Math.abs(vnew - vold) > 2 * vt) {
    if (vold > 0) {
      const arg = 1 + (vnew - vold) / vt;
      return [arg > 0 ? vold + vt * Math.log(arg) : vcrit, true];
    }
    return [vt * Math.log(Math.max(vnew / vt, 1e-12)), true];
  }
  return [vnew, false];
}

const expLim = (x: number) => (x > 80 ? Math.exp(80) * (1 + x - 80) : Math.exp(x));

export interface DiodeModel {
  is: number;
  n: number;
  /** Reverse breakdown (Zener) voltage, if any. */
  bv?: number;
  /** Series resistance, folded in as a limit on the conductance. */
  rs?: number;
}

export class Diode extends Elem {
  vLast = 0;
  vzLast = 0;
  /** With a series resistance: the junction's own voltage from the last solve. */
  vjLast = 0;
  constructor(a: number, k: number, public m: DiodeModel) {
    super();
    this.nodes = [a, k];
    this.nonlinear = true;
  }
  /** Junction voltage for a branch voltage across junction and series resistance (solved in one dimension). */
  private junction(vbr: number): number {
    const { is, n } = this.m;
    const rs = this.m.rs!;
    const nvt = n * VT;
    let x = vbr > 0 ? Math.min(vbr, nvt * Math.log1p(vbr / (rs * is))) : vbr;
    for (let it = 0; it < 60; it++) {
      const e = expLim(x / nvt);
      const f = x + rs * is * (e - 1) - vbr;
      const fp = 1 + ((rs * is) / nvt) * e;
      const dx = -f / fp;
      x += dx;
      if (Math.abs(dx) < 1e-12 * (1 + Math.abs(x))) break;
    }
    return x;
  }
  stamp(c: Ctx) {
    const [a, k] = this.nodes;
    const { is, n } = this.m;
    const nvt = n * VT;
    if (this.m.rs) {
      // Junction and series resistance as one branch: always finite, so no limiting is needed.
      const vbr = vd(c.v, a, k);
      const x = this.junction(vbr);
      this.vjLast = x;
      const e = expLim(x / nvt);
      const i = is * (e - 1);
      const gd = (is * e) / nvt + 1e-12;
      const g = 1 / (this.m.rs + 1 / gd);
      c.g(a, k, g);
      c.i(a, k, i - g * vbr);
      return;
    }
    const vcrit = nvt * Math.log(nvt / (Math.SQRT2 * is));
    let [v, lim] = pnjlim(vd(c.v, a, k), this.vLast, nvt, vcrit);
    this.vLast = v;
    const e = expLim(v / nvt);
    const gf = (is * e) / nvt + 1e-12;
    // Linearised: I(V) ≈ g·V + rest, with each exponential taken about its own (limited) point.
    let g = gf;
    let rest = is * (e - 1) - gf * v;
    if (this.m.bv !== undefined) {
      // Breakdown: the same exponential the other way, shifted by the breakdown voltage.
      const vr = -vd(c.v, a, k) - this.m.bv;
      const [vz, lz] = pnjlim(vr, this.vzLast, nvt, vcrit);
      this.vzLast = vz;
      lim ||= lz;
      const ez = expLim(vz / nvt);
      const gr = (is * ez) / nvt;
      const v0 = -(vz + this.m.bv);
      g += gr;
      rest += -is * ez - gr * v0;
    }
    c.limited ||= lim;
    c.g(a, k, g);
    c.i(a, k, rest);
  }
  current(v: Float64Array) {
    const x = vd(v, this.nodes[0], this.nodes[1]);
    const nvt = this.m.n * VT;
    if (this.m.rs) return this.m.is * (expLim(this.junction(x) / nvt) - 1);
    let i = this.m.is * (expLim(x / nvt) - 1);
    if (this.m.bv !== undefined) i -= this.m.is * expLim((-x - this.m.bv) / nvt);
    return i;
  }
}

/** LEDs: forward voltage at 20 mA by colour. */
export const LED_VF: Record<string, number> = { red: 1.9, orange: 2.0, yellow: 2.0, green: 2.2, blue: 3.0, white: 3.0, uv: 3.3, ir: 1.3 };

export function ledModel(color: string): DiodeModel {
  const vf = LED_VF[color] ?? 2.0;
  const n = 2;
  return { is: 0.02 / Math.exp(vf / (n * VT)), n, rs: 8 };
}

export const DIODES: Record<string, DiodeModel> = {
  '1N4148': { is: 2.5e-9, n: 1.75 },
  '1N4007': { is: 7e-9, n: 1.9, rs: 0.04 },
  '1N5819': { is: 1e-5, n: 1.6, rs: 0.05 },
  // Breakdown set so that the Zener voltage is reached at about 5 mA.
  zener51: { is: 1e-12, n: 1.2, bv: 4.41 },
  zener33: { is: 1e-12, n: 1.2, bv: 2.61 },
};

/** Bipolar transistor (Ebers–Moll, transport form): nodes collector, base, emitter. */
export class BJT extends Elem {
  vbeLast = 0;
  vbcLast = 0;
  constructor(cN: number, bN: number, eN: number, public pnp = false, public is = 1e-14, public bf = 150, public br = 2) {
    super();
    this.nodes = [cN, bN, eN];
    this.nonlinear = true;
  }
  private sign() {
    return this.pnp ? -1 : 1;
  }
  stamp(c: Ctx) {
    const [C, B, E] = this.nodes;
    const s = this.sign();
    const vcrit = VT * Math.log(VT / (Math.SQRT2 * this.is));
    const [vbe, l1] = pnjlim(s * vd(c.v, B, E), this.vbeLast, VT, vcrit);
    const [vbc, l2] = pnjlim(s * vd(c.v, B, C), this.vbcLast, VT, vcrit);
    this.vbeLast = vbe;
    this.vbcLast = vbc;
    c.limited ||= l1 || l2;
    const ebe = expLim(vbe / VT), ebc = expLim(vbc / VT);
    const is = this.is;
    // Currents into the collector and the base (NPN sense).
    const ict = is * (ebe - ebc);
    const ic = ict - (is / this.br) * (ebc - 1);
    const ib = (is / this.bf) * (ebe - 1) + (is / this.br) * (ebc - 1);
    const gbe = (is / VT) * ebe, gbc = (is / VT) * ebc;
    // dIc/dVbe, dIc/dVbc, dIb/dVbe, dIb/dVbc
    const dic_dvbe = gbe;
    const dic_dvbc = -gbc - gbc / this.br;
    const dib_dvbe = gbe / this.bf + 1e-12;
    const dib_dvbc = gbc / this.br + 1e-12;
    // Linearised: Ic ≈ ic + dic_dvbe·(Vbe − vbe) + dic_dvbc·(Vbc − vbc), in the transistor's own sense.
    const icEq = ic - dic_dvbe * vbe - dic_dvbc * vbc;
    const ibEq = ib - dib_dvbe * vbe - dib_dvbc * vbc;
    // Current into C (from outside) = s·Ic; into B = s·Ib; out of E = s·(Ic + Ib).
    // Stamp "current into node X" terms as current leaving X negative: use c.i(X, ground…) via gm helpers.
    // Ic flows into the collector: as a current leaving C towards E through the device.
    c.gm(C, E, B, E, dic_dvbe); // depends on Vbe (polarity cancels: s·s = 1)
    c.gm(C, E, B, C, dic_dvbc);
    c.i(C, E, s * icEq);
    c.gm(B, E, B, E, dib_dvbe);
    c.gm(B, E, B, C, dib_dvbc);
    c.i(B, E, s * ibEq);
    c.g(C, E, 1e-12);
  }
  /** Collector current (into the collector for NPN). */
  current(v: Float64Array) {
    const [C, B, E] = this.nodes;
    const s = this.sign();
    const vbe = s * vd(v, B, E), vbc = s * vd(v, B, C);
    const ebe = expLim(vbe / VT), ebc = expLim(vbc / VT);
    return s * (this.is * (ebe - ebc) - (this.is / this.br) * (ebc - 1));
  }
  baseCurrent(v: Float64Array) {
    const [C, B, E] = this.nodes;
    const s = this.sign();
    const vbe = s * vd(v, B, E), vbc = s * vd(v, B, C);
    return s * ((this.is / this.bf) * (expLim(vbe / VT) - 1) + (this.is / this.br) * (expLim(vbc / VT) - 1));
  }
}

/** MOSFET (square law, smoothed at the threshold): nodes drain, gate, source; with its body diode. */
export class MOSFET extends Elem {
  vgsLast = 0;
  constructor(d: number, g: number, s: number, public pmos = false, public vth = 1.5, public beta = 10, public lambda = 0.01, public bodyDiode = true) {
    super();
    this.nodes = [d, g, s];
    this.nonlinear = true;
  }
  /** Drain current (into the drain for N-channel) and its derivatives by Vgs and Vds, in the device's own sense. */
  private model(vgs: number, vds: number): [number, number, number] {
    const k = 0.04; // smoothing of the threshold (volts)
    const x = (vgs - this.vth) / k;
    const vov = x > 30 ? vgs - this.vth : k * Math.log1p(Math.exp(x));
    const dvov = x > 30 ? 1 : 1 / (1 + Math.exp(-x));
    const b = this.beta;
    const cl = 1 + this.lambda * vds;
    if (vds < vov) {
      const id = b * (vov * vds - (vds * vds) / 2) * cl;
      const gm = b * vds * cl * dvov;
      const gds = b * (vov - vds) * cl + b * (vov * vds - (vds * vds) / 2) * this.lambda;
      return [id, gm, gds];
    }
    const id = (b / 2) * vov * vov * cl;
    return [id, b * vov * cl * dvov, (b / 2) * vov * vov * this.lambda];
  }
  stamp(c: Ctx) {
    const [D, G, S] = this.nodes;
    const s = this.pmos ? -1 : 1;
    let vgs = s * vd(c.v, G, S), vds = s * vd(c.v, D, S);
    // Gate steps are limited so that Newton does not jump across the threshold too far.
    if (Math.abs(vgs - this.vgsLast) > 2) {
      vgs = this.vgsLast + Math.sign(vgs - this.vgsLast) * 2;
      c.limited = true;
    }
    this.vgsLast = vgs;
    // Symmetric: with Vds < 0 the roles of drain and source swap.
    let rev = false;
    let d = D, src = S;
    if (vds < 0) {
      rev = true;
      [d, src] = [S, D];
      vgs = s * vd(c.v, G, src);
      vds = -vds;
    }
    const [id, gm, gds] = this.model(vgs, vds);
    const ieq = id - gm * vgs - gds * vds;
    // Current from d to src through the channel: s·(gm·Vgs + gds·Vds + ieq).
    c.gm(d, src, G, src, gm);
    c.g(d, src, gds + 1e-9);
    c.i(d, src, s * ieq);
    void rev;
  }
  /** Channel current from drain to source (N-channel sense: positive into the drain). */
  current(v: Float64Array) {
    const [D, G, S] = this.nodes;
    const s = this.pmos ? -1 : 1;
    let vgs = s * vd(v, G, S), vds = s * vd(v, D, S);
    if (vds < 0) {
      vgs = s * vd(v, G, D);
      return -s * this.model(vgs, -vds)[0];
    }
    return s * this.model(vgs, vds)[0];
  }
}

/** Op-amp: high-impedance inputs, an output that follows gain × (in+ − in−) between its supply rails,
 *  through an output resistance. Nodes: out, in+, in−, V+, V−. */
export class OpAmp extends Elem {
  constructor(out: number, inp: number, inn: number, vp: number, vn: number, public gain = 1e5, public rout = 50, public headLo = 0.02, public headHi = 1.5, public openCollector = false) {
    super();
    this.nodes = [out, inp, inn, vp, vn];
    this.nonlinear = true;
  }
  stamp(c: Ctx) {
    const [O, P, N, VP, VN] = this.nodes;
    const lo = c.v[VN] + this.headLo, hi = Math.max(lo + 0.01, c.v[VP] - this.headHi);
    const mid = (lo + hi) / 2, half = (hi - lo) / 2;
    const x = vd(c.v, P, N);
    if (this.openCollector) {
      // Comparator with an open-collector output: pulls the output to V− when in+ < in−.
      const s = 1 / (1 + Math.exp(Math.max(-60, Math.min(60, (x * this.gain) / 50))));
      const ds = -(s * (1 - s) * this.gain) / 50;
      const gon = 1 / this.rout;
      // i(O→VN) = gon·s·(vO − vVN): linearise in x.
      const vo = vd(c.v, O, VN);
      c.g(O, VN, gon * s + 1e-9);
      c.gm(O, VN, P, N, gon * ds * vo);
      c.i(O, VN, -gon * ds * vo * x);
      return;
    }
    const th = Math.tanh((this.gain * x) / Math.max(half, 1e-3));
    const e = mid + half * th;
    const de = this.gain * (1 - th * th);
    const g = 1 / this.rout;
    // Output current into the circuit: g·(E − vO), with E ≈ e + de·(x − x0).
    c.g(O, 0, g);
    c.gm(0, O, P, N, g * de);
    c.i(0, O, g * (e - de * x));
    // Inputs: very high resistance to the negative rail so that they never float.
    c.g(P, VN, 1e-12);
    c.g(N, VN, 1e-12);
  }
}

/** Linear regulator: OUT held at `vout` above GND while IN is high enough (then IN − dropout). */
export class Regulator extends Elem {
  iOut = 0;
  constructor(inN: number, gnd: number, out: number, public vout = 5, public dropout = 2, public rout = 0.05, public quiescent = 0.005) {
    super();
    this.nodes = [inN, gnd, out];
    this.nonlinear = true;
  }
  stamp(c: Ctx) {
    const [I, G, O] = this.nodes;
    const avail = vd(c.v, I, G) - this.dropout;
    const k = 0.05;
    // Smooth min(avail, vout) and max(…, 0).
    const m = this.vout - k * Math.log1p(Math.exp((this.vout - avail) / k));
    const dm = 1 / (1 + Math.exp(-(this.vout - avail) / k)) ;
    const e = Math.max(0, m);
    const de = m > 0 ? dm : 0;
    const g = 1 / this.rout;
    // Output: g·(vG + E − vO) into O, E depending on vI − vG.
    c.g(O, G, g);
    c.gm(G, O, I, G, g * de);
    c.i(G, O, g * (e - de * vd(c.v, I, G)));
    // It takes the output current (and a little more) from its input.
    const draw = Math.max(0, this.iOut) + this.quiescent;
    c.i(I, G, draw);
  }
  accept(c: Ctx) {
    const [I, G, O] = this.nodes;
    const avail = vd(c.v, I, G) - this.dropout;
    const e = Math.max(0, Math.min(avail, this.vout));
    this.iOut = (e - vd(c.v, O, G)) / this.rout;
  }
}

/** DC motor: winding resistance and inductance, back-EMF k·ω, the rotor's inertia and friction. */
export class Motor extends Elem {
  w = 0;
  i = 0;
  private gLast = 0;
  private hLast = 0;
  constructor(a: number, b: number, public r = 2.5, public k = 0.005, public j = 1e-6, public friction = 2e-7, public load = 0, public l = 0) {
    super();
    this.nodes = [a, b];
    this.reactive = true;
  }
  stamp(c: Ctx) {
    // v = R·i + L·(i − i₀)/dt + k·ω  →  i = g·(v + (L/dt)·i₀ − k·ω), g = 1/(R + L/dt).
    const h = this.l / c.dt;
    const g = 1 / (this.r + h);
    this.gLast = g;
    this.hLast = h;
    c.g(this.nodes[0], this.nodes[1], g);
    c.i(this.nodes[0], this.nodes[1], g * (h * this.i - this.k * this.w));
  }
  accept(c: Ctx) {
    const v = vd(c.v, this.nodes[0], this.nodes[1]);
    this.i = this.gLast * (v + this.hLast * this.i - this.k * this.w);
    // The rotor, implicit in friction for stability.
    this.w = (this.w + (c.dt * (this.k * this.i - Math.sign(this.w) * this.load)) / this.j) / (1 + (c.dt * this.friction) / this.j);
    if (Math.abs(this.w) < 1e-6) this.w = 0;
  }
  current() {
    return this.i;
  }
  /** Revolutions per minute. */
  rpm() {
    return (this.w * 60) / (2 * Math.PI);
  }
}

// ---------------------------------------------------------------- the solver

export interface StepResult {
  ok: boolean;
  iterations: number;
}

export class Analog {
  /** Node count including ground (node 0). */
  size = 1;
  elems: Elem[] = [];
  v = new Float64Array(1);
  t = 0;
  names: string[] = ['GND'];
  private a = new Float64Array(0);
  private b = new Float64Array(0);
  private perm = new Int32Array(0);
  gmin = 1e-12;

  node(name = ''): number {
    this.names.push(name);
    return this.size++;
  }
  add<T extends Elem>(e: T): T {
    this.elems.push(e);
    return e;
  }
  get reactive() {
    return this.elems.some((e) => e.reactive);
  }

  private alloc() {
    const n = this.size - 1;
    if (this.v.length !== this.size) {
      const old = this.v;
      this.v = new Float64Array(this.size);
      this.v.set(old.subarray(0, Math.min(old.length, this.size)));
    }
    if (this.a.length !== n * n) {
      this.a = new Float64Array(n * n);
      this.b = new Float64Array(n);
      this.perm = new Int32Array(n);
    }
  }

  /** One Newton solve at time t + dt; returns whether it converged. */
  private solve(dt: number, maxIter: number): StepResult {
    this.alloc();
    const n = this.size - 1;
    const A = this.a, B = this.b;
    const x = new Float64Array(this.size);
    x.set(this.v);
    const self = this;
    const ctx: Ctx = {
      v: x,
      dt,
      t: this.t + dt,
      limited: false,
      g(p, q, g) {
        if (p) A[(p - 1) * n + p - 1] += g;
        if (q) A[(q - 1) * n + q - 1] += g;
        if (p && q) {
          A[(p - 1) * n + q - 1] -= g;
          A[(q - 1) * n + p - 1] -= g;
        }
      },
      i(p, q, i) {
        if (p) B[p - 1] -= i;
        if (q) B[q - 1] += i;
      },
      gm(p, q, cN, dN, gm) {
        // Current gm·(vc − vd) leaving p and entering q.
        if (p) {
          if (cN) A[(p - 1) * n + cN - 1] += gm;
          if (dN) A[(p - 1) * n + dN - 1] -= gm;
        }
        if (q) {
          if (cN) A[(q - 1) * n + cN - 1] -= gm;
          if (dN) A[(q - 1) * n + dN - 1] += gm;
        }
      },
    };
    let it = 0;
    for (; it < maxIter; it++) {
      A.fill(0);
      B.fill(0);
      for (let k = 0; k < n; k++) A[k * n + k] += self.gmin;
      ctx.limited = false;
      for (const e of this.elems) e.stamp(ctx);
      const sol = luSolve(A, B, n, this.perm);
      if (!sol) return { ok: false, iterations: it };
      let worst = 0;
      for (let k = 0; k < n; k++) {
        let nv = sol[k];
        if (!Number.isFinite(nv)) return { ok: false, iterations: it };
        // Damp very large swings (they come back on the next iteration if real).
        const d = nv - x[k + 1];
        if (Math.abs(d) > 50) nv = x[k + 1] + Math.sign(d) * 50;
        worst = Math.max(worst, Math.abs(nv - x[k + 1]) / (1e-6 + 1e-4 * Math.abs(nv)));
        x[k + 1] = nv;
      }
      if (worst < 1 && !ctx.limited && (it > 0 || !this.elems.some((e) => e.nonlinear))) {
        this.v.set(x);
        this.t += dt;
        for (const e of this.elems) e.accept(ctx);
        return { ok: true, iterations: it + 1 };
      }
    }
    return { ok: false, iterations: it };
  }

  /** Advances by dt (splitting the step if Newton struggles). */
  step(dt: number): boolean {
    let left = dt, h = dt, tries = 0;
    while (left > 1e-12 && tries < 40) {
      const r = this.solve(Math.min(h, left), 60);
      if (r.ok) {
        left -= Math.min(h, left);
        if (r.iterations < 8) h = Math.min(dt, h * 2);
      } else {
        h /= 4;
        tries++;
        if (h < 1e-9) break;
      }
    }
    return left <= 1e-12;
  }

  /** The steady state with everything settled (capacitors open, inductors shorted). */
  settle(): boolean {
    // A very long step: capacitors carry no current, inductors no voltage.
    return this.step(1e3);
  }

  volts(node: number): number {
    return this.v[node] ?? 0;
  }
}

/** Solves A·x = b in place (Gaussian elimination with partial pivoting); null if singular. */
export function luSolve(A: Float64Array, b: Float64Array, n: number, _perm: Int32Array): Float64Array | null {
  for (let col = 0; col < n; col++) {
    let piv = col, best = Math.abs(A[col * n + col]);
    for (let r = col + 1; r < n; r++) {
      const v = Math.abs(A[r * n + col]);
      if (v > best) {
        best = v;
        piv = r;
      }
    }
    if (best < 1e-300) return null;
    if (piv !== col) {
      for (let k = col; k < n; k++) {
        const t = A[col * n + k];
        A[col * n + k] = A[piv * n + k];
        A[piv * n + k] = t;
      }
      const t = b[col];
      b[col] = b[piv];
      b[piv] = t;
    }
    const d = A[col * n + col];
    for (let r = col + 1; r < n; r++) {
      const f = A[r * n + col] / d;
      if (!f) continue;
      for (let k = col; k < n; k++) A[r * n + k] -= f * A[col * n + k];
      b[r] -= f * b[col];
    }
  }
  const x = new Float64Array(n);
  for (let r = n - 1; r >= 0; r--) {
    let s = b[r];
    for (let k = r + 1; k < n; k++) s -= A[r * n + k] * x[k];
    x[r] = s / A[r * n + r];
  }
  return x;
}
