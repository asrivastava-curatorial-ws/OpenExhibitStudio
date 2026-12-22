// Where things are in the sky for a time and place (astronomy-engine, MIT): the turn from the J2000 star frame to
// the horizon, the Sun, the Moon and the planets (topocentric, with their brightness, size and phase), rising and
// setting, the Moon's phase and the constellation a point is in.

import * as A from 'astronomy-engine';
import { azAlt, refract, type V3 } from './proj';

export interface Place {
  lat: number;
  lon: number;
  elevation: number;
}

export type BodyId = 'Sun' | 'Moon' | 'Mercury' | 'Venus' | 'Mars' | 'Jupiter' | 'Saturn' | 'Uranus' | 'Neptune' | 'Pluto';
export const BODIES: BodyId[] = ['Sun', 'Moon', 'Mercury', 'Venus', 'Mars', 'Jupiter', 'Saturn', 'Uranus', 'Neptune', 'Pluto'];
const RADIUS_KM: Record<BodyId, number> = { Sun: 695700, Moon: 1737.4, Mercury: 2439.7, Venus: 6051.8, Mars: 3389.5, Jupiter: 69911, Saturn: 58232, Uranus: 25362, Neptune: 24622, Pluto: 1188.3 };
export const BODY_COLOR: Record<BodyId, string> = { Sun: '#fff4dc', Moon: '#dcdcd4', Mercury: '#bdb6aa', Venus: '#fff3d4', Mars: '#e2774a', Jupiter: '#e9d6b4', Saturn: '#eadaa8', Uranus: '#acdfe8', Neptune: '#7594ee', Pluto: '#c8b69c' };
const AU_KM = 149597870.7;
const DEG = Math.PI / 180;

export interface BodyState {
  id: BodyId;
  /** J2000 right ascension and declination (degrees), as seen from the place. */
  ra: number;
  dec: number;
  /** Horizontal unit vector (true) and apparent azimuth/altitude (with refraction). */
  hor: V3;
  az: number;
  alt: number;
  mag: number;
  /** Distance (AU) and angular diameter (degrees). */
  dist: number;
  size: number;
  /** Lit fraction (0–1) and phase angle (Sun–body–Earth, degrees). */
  lit: number;
  phase: number;
  /** Saturn's rings: their tilt towards us (degrees). */
  rings?: number;
}

export interface SkyNow {
  time: A.AstroTime;
  /** J2000 equatorial → horizontal, column-major (for a GLSL mat3). */
  rot: number[];
  /** Local sidereal time (hours). */
  lst: number;
  bodies: BodyState[];
  sun: BodyState;
  moon: BodyState;
}

/** Applies a column-major 3 × 3 matrix. */
export function rotate(m: number[], v: V3): V3 {
  return [m[0] * v[0] + m[3] * v[1] + m[6] * v[2], m[1] * v[0] + m[4] * v[1] + m[7] * v[2], m[2] * v[0] + m[5] * v[1] + m[8] * v[2]];
}

/** The inverse (transpose) of a rotation. */
export function inverse(m: number[]): number[] {
  return [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]];
}

export function observer(p: Place): A.Observer {
  return new A.Observer(p.lat, p.lon, p.elevation);
}

/** The sky at `date` from `place`. */
export function skyNow(date: Date, place: Place): SkyNow {
  const time = A.MakeTime(date);
  const obs = observer(place);
  const r = A.Rotation_EQJ_HOR(time, obs).rot;
  // RotateVector computes x' = rot[0][0] x + rot[1][0] y + rot[2][0] z: rot[j] is column j.
  const rot = [r[0][0], r[0][1], r[0][2], r[1][0], r[1][1], r[1][2], r[2][0], r[2][1], r[2][2]];
  const bodies = BODIES.map((id) => bodyState(id, time, obs, rot));
  const lst = (((A.SiderealTime(time) + place.lon / 15) % 24) + 24) % 24;
  return { time, rot, lst, bodies, sun: bodies[0], moon: bodies[1] };
}

function bodyState(id: BodyId, time: A.AstroTime, obs: A.Observer, rot: number[]): BodyState {
  const body = A.Body[id];
  const eq = A.Equator(body, time, obs, false, true);
  const l = Math.hypot(eq.vec.x, eq.vec.y, eq.vec.z) || 1;
  const hor = rotate(rot, [eq.vec.x / l, eq.vec.y / l, eq.vec.z / l]);
  const [az, alt] = azAlt(refract(hor));
  let mag = -26.74, lit = 1, phase = 0, rings: number | undefined;
  if (id !== 'Sun') {
    const il = A.Illumination(body, time);
    mag = il.mag;
    lit = il.phase_fraction;
    phase = il.phase_angle;
    if (id === 'Saturn') rings = il.ring_tilt;
  }
  return { id, ra: eq.ra * 15, dec: eq.dec, hor, az, alt, mag, dist: eq.dist, size: (2 * Math.atan(RADIUS_KM[id] / (eq.dist * AU_KM))) / DEG, lit, phase, rings };
}

/** The Moon's phase: its name and the angle from new (0) through full (180). */
export function moonPhase(date: Date): { angle: number; name: string } {
  const a = A.MoonPhase(A.MakeTime(date));
  const names = ['New Moon', 'Waxing crescent', 'First quarter', 'Waxing gibbous', 'Full Moon', 'Waning gibbous', 'Last quarter', 'Waning crescent'];
  return { angle: a, name: names[Math.floor(((a + 22.5) % 360) / 45)] };
}

export interface RiseSet {
  rise: Date | null;
  transit: Date | null;
  set: Date | null;
  /** Never sets or never rises on this day. */
  always?: 'up' | 'down';
}

/** When a body (or a star at J2000 ra/dec degrees) rises, crosses the meridian and sets in the day after `from`. */
export function riseSet(target: BodyId | { ra: number; dec: number }, place: Place, from: Date): RiseSet {
  const obs = observer(place);
  let body: A.Body;
  if (typeof target === 'string') body = A.Body[target];
  else {
    A.DefineStar(A.Body.Star1, target.ra / 15, target.dec, 1000);
    body = A.Body.Star1;
  }
  const t0 = A.MakeTime(from);
  const rise = A.SearchRiseSet(body, obs, +1, t0, 1);
  const set = A.SearchRiseSet(body, obs, -1, t0, 1);
  let transit: Date | null = null;
  try {
    transit = A.SearchHourAngle(body, obs, 0, t0, +1).time.date;
  } catch {
    transit = null;
  }
  const out: RiseSet = { rise: rise?.date ?? null, transit, set: set?.date ?? null };
  if (!rise && !set) {
    const h = A.Horizon(t0, obs, typeof target === 'string' ? A.Equator(body, t0, obs, true, true).ra : target.ra / 15, typeof target === 'string' ? A.Equator(body, t0, obs, true, true).dec : target.dec, 'normal');
    out.always = h.altitude > 0 ? 'up' : 'down';
  }
  return out;
}

/** The constellation (IAU three-letter id and name) that a J2000 point (degrees) is in. */
export function constellationAt(ra: number, dec: number): { id: string; name: string } {
  const c = A.Constellation(ra / 15, dec);
  return { id: c.symbol, name: c.name };
}

/** Right ascension and declination of the date (degrees) for J2000 ones (precession and nutation). */
export function ofDate(ra: number, dec: number, date: Date): [number, number] {
  const r = A.Rotation_EQJ_EQD(A.MakeTime(date));
  const v = A.RotateVector(r, new A.Vector(Math.cos(dec * DEG) * Math.cos(ra * DEG), Math.cos(dec * DEG) * Math.sin(ra * DEG), Math.sin(dec * DEG), A.MakeTime(date)));
  const e = A.EquatorFromVector(v);
  return [e.ra * 15, e.dec];
}

/** Next solar and lunar eclipses after a date (for shows). */
export function nextEclipses(from: Date, place: Place): { lunar: { peak: Date; kind: string }; solar: { peak: Date; kind: string } | null } {
  const lunar = A.SearchLunarEclipse(A.MakeTime(from));
  let solar: { peak: Date; kind: string } | null = null;
  try {
    const s = A.SearchLocalSolarEclipse(A.MakeTime(from), observer(place));
    solar = { peak: s.peak.time.date, kind: s.kind };
  } catch {
    solar = null;
  }
  return { lunar: { peak: lunar.peak.date, kind: lunar.kind }, solar };
}

/** The next time the Moon is at a phase (0 new, 90 first quarter, 180 full, 270 last quarter) after a date. */
export function nextMoonPhase(phase: number, from: Date): Date | null {
  return A.SearchMoonPhase(phase, A.MakeTime(from), 40)?.date ?? null;
}

/** A body's id by its name (any case). */
export function bodyByName(name: string): BodyId | null {
  const n = name.trim().toLowerCase();
  return BODIES.find((b) => b.toLowerCase() === n) ?? null;
}
