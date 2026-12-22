// 'simulatorium/steam.js' for simulation packs: water and steam on the saturation line, from the IAPWS
// supplementary release on saturation properties of ordinary water substance (Wagner and Pruß, J. Phys. Chem.
// Ref. Data 22, 783, 1993): vapour pressure, saturated densities and enthalpies, valid from the triple point to
// the critical point. Temperatures in °C, pressures in MPa, enthalpies in kJ/kg, densities in kg/m³.

const TC = 647.096; // K
const PC = 22.064; // MPa
const RHOC = 322; // kg/m³
export const T_CRIT = TC - 273.15;
export const P_CRIT = PC;
const T_TRIPLE = 0.01;

const A = [-7.85951783, 1.84408259, -11.7866497, 22.6807411, -15.9618719, 1.80122502];
const AE = [1, 1.5, 3, 3.5, 4, 7.5];
const B = [1.99274064, 1.09965342, -0.510839303, -1.75493479, -45.5170352, -6.74694450e5];
const BE = [1 / 3, 2 / 3, 5 / 3, 16 / 3, 43 / 3, 110 / 3];
const C = [-2.0315024, -2.6830294, -5.38626492, -17.2991605, -44.7586581, -63.9201063];
const CE = [2 / 6, 4 / 6, 8 / 6, 18 / 6, 37 / 6, 71 / 6];
const D_ALPHA = -1135.905627715, D = [-5.65134998e-8, 2690.66631, 127.287297, -135.003439, 0.981825814], DE = [-19, 1, 4.5, 5, 54.5];

const kelvin = (T: number) => Math.min(TC, Math.max(T_TRIPLE, T) + 273.15);

/** Saturation pressure (MPa) at T (°C). */
export function pSat(T: number): number {
  const t = kelvin(T), tau = 1 - t / TC;
  let f = 0;
  for (let i = 0; i < 6; i++) f += A[i] * Math.pow(tau, AE[i]);
  return PC * Math.exp((TC / t) * f);
}

/** dp/dT on the saturation line, MPa/K. */
function dpdT(t: number): number {
  const tau = 1 - t / TC;
  let f = 0, df = 0;
  for (let i = 0; i < 6; i++) {
    f += A[i] * Math.pow(tau, AE[i]);
    df += A[i] * AE[i] * Math.pow(tau, AE[i] - 1);
  }
  const p = PC * Math.exp((TC / t) * f);
  return (-p / t) * ((TC / t) * f + df);
}

/** Saturation temperature (°C) at p (MPa). */
export function tSat(p: number): number {
  const target = Math.min(PC, Math.max(pSat(T_TRIPLE), p));
  let lo = T_TRIPLE, hi = T_CRIT;
  for (let i = 0; i < 80; i++) {
    const mid = (lo + hi) / 2;
    if (pSat(mid) < target) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/** Saturated liquid (f) and vapour (g) at T (°C): pressure, enthalpies, densities. */
export function satProps(T: number) {
  const t = kelvin(T), tau = 1 - t / TC, theta = t / TC;
  let rf = 1, lg = 0, alpha = D_ALPHA;
  for (let i = 0; i < 6; i++) {
    rf += B[i] * Math.pow(tau, BE[i]);
    lg += C[i] * Math.pow(tau, CE[i]);
  }
  for (let i = 0; i < 5; i++) alpha += D[i] * Math.pow(theta, DE[i]);
  const rhof = rf * RHOC, rhog = Math.exp(lg) * RHOC;
  const slope = dpdT(t) * 1e6; // Pa/K
  alpha *= 1000; // J/kg
  const hf = (alpha + (t / rhof) * slope) / 1000;
  const hg = (alpha + (t / rhog) * slope) / 1000;
  return { p: pSat(T), hf, hg, hfg: hg - hf, rhof, rhog };
}

export const satPropsP = (p: number) => satProps(tSat(p));

/** Enthalpy (kJ/kg) of liquid water at T (°C), taken on the saturation line (pressure matters little). */
export const hLiquid = (T: number) => satProps(T).hf;

/** Steam volume / total volume of a mixture of quality x at saturation temperature T; slip = vapour/liquid speed. */
export function voidFraction(x: number, T: number, slip = 1): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const s = satProps(T);
  return 1 / (1 + ((1 - x) / x) * (s.rhog / s.rhof) * slip);
}
