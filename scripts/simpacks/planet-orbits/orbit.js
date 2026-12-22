// Two bodies under gravity, in astronomical units and years: G·M(Sun) = 4π² AU³/yr².
export const GM_SUN = 4 * Math.PI * Math.PI;
export const KM_S_PER_AU_YR = 4.740470463;

export function rates(gm) {
  return (_t, [x, y, vx, vy]) => {
    const r3 = Math.pow(x * x + y * y, 1.5);
    return [vx, vy, (-gm * x) / r3, (-gm * y) / r3];
  };
}

/** Semi-major axis (AU), eccentricity and period (years) of the orbit through a state, or null if it escapes. */
export function elements(gm, [x, y, vx, vy]) {
  const r = Math.hypot(x, y), v2 = vx * vx + vy * vy;
  const energy = v2 / 2 - gm / r;
  if (energy >= 0) return null;
  const a = -gm / (2 * energy);
  const h = x * vy - y * vx;
  const e = Math.sqrt(Math.max(0, 1 + (2 * energy * h * h) / (gm * gm)));
  return { a, e, period: 2 * Math.PI * Math.sqrt((a * a * a) / gm) };
}
