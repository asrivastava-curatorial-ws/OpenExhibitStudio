// The physics, without drawing: SI units, real time steps.
//
// Mass on a spring (Hooke's law, viscous friction, a sinusoidal push):
//   m x'' = −k x − c x' + F0 cos(2π f t)          natural period T0 = 2π √(m / k)
// Pendulum (a point mass on a light rod, any angle, friction proportional to speed):
//   θ'' = −(g / L) sin θ − b θ'                    small-swing period T0 = 2π √(L / g)

export const GRAVITY = { earth: 9.80665, moon: 1.62, mars: 3.71, jupiter: 24.79 };

export function springRates(p) {
  return (t, [x, v]) => [v, (-p.k * x - p.c * v + p.F0 * Math.cos(2 * Math.PI * p.f * t)) / p.m];
}

export function pendulumRates(p) {
  return (_t, [th, w]) => [w, -(p.g / p.L) * Math.sin(th) - p.b * w];
}

export const springPeriod = (p) => 2 * Math.PI * Math.sqrt(p.m / p.k);
export const pendulumPeriod = (p) => 2 * Math.PI * Math.sqrt(p.L / p.g);

export const springEnergy = (p, [x, v]) => 0.5 * p.m * v * v + 0.5 * p.k * x * x;
/** Energy of a 1 kg bob, J (kinetic + potential, zero at the bottom). */
export const pendulumEnergy = (p, [th, w]) => 0.5 * p.L * p.L * w * w + p.g * p.L * (1 - Math.cos(th));

/** Times successive upward crossings of zero: the period, once two have been seen. */
export class PeriodMeter {
  constructor() { this.reset(); }
  reset() { this.last = null; this.prev = null; this.period = NaN; this.count = 0; }
  sample(t, y) {
    if (this.prev !== null && this.prev < 0 && y >= 0) {
      const tc = t - (y / (y - this.prev)) * this.dt; // between the two samples
      if (this.last !== null) { this.period = tc - this.last; this.count++; }
      this.last = tc;
    }
    this.prev = y;
  }
}
