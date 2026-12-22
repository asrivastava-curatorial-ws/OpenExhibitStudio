// 'simulatorium/atmosphere.js' for simulation packs: the U.S. Standard Atmosphere 1976 up to 86 km.

const R0 = 6356.766; // km, the Earth's radius used for geopotential height
const GMR = 34.163195; // g0·M0/R*, K/km
const R = 287.05287; // J/(kg·K)
const HB = [0, 11, 20, 32, 47, 51, 71, 84.852];
const LB = [-6.5, 0, 1, 2.8, 0, -2.8, -2];
const TB = [288.15, 216.65, 216.65, 228.65, 270.65, 270.65, 214.65];
const PB = [101325, 22632.06, 5474.889, 868.0187, 110.9063, 66.93887, 3.95642];

export const SEA_LEVEL = { T: 288.15, p: 101325, rho: 1.225, a: 340.294, g: 9.80665 };

/** The atmosphere at geometric altitude z (m): temperature K, pressure Pa, density kg/m³, speed of sound m/s, viscosity Pa·s. */
export function atmosphere(z: number) {
  const zk = Math.max(-5, z / 1000);
  let H = (R0 * zk) / (R0 + zk);
  let i = 0;
  while (i < 6 && H >= HB[i + 1]) i++;
  let T: number, p: number;
  if (H > HB[7]) {
    // Above the model: held at its top temperature, pressure falling with the scale height there.
    const top = atmosphereAt(HB[7] - 1e-9, 6);
    T = top.T;
    p = top.p * Math.exp((-GMR * (H - HB[7])) / T);
  } else ({ T, p } = atmosphereAt(H, i));
  void H;
  const rho = p / (R * T);
  const a = Math.sqrt(1.4 * R * T);
  const mu = (1.458e-6 * Math.pow(T, 1.5)) / (T + 110.4);
  return { T, p, rho, a, mu };
}

function atmosphereAt(H: number, i: number) {
  const L = LB[i];
  const T = TB[i] + L * (H - HB[i]);
  const p = L === 0 ? PB[i] * Math.exp((-GMR * (H - HB[i])) / TB[i]) : PB[i] * Math.pow(TB[i] / T, GMR / L);
  return { T, p };
}
