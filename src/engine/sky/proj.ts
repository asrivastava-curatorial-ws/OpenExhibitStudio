// Projections of the sky onto a screen, in JavaScript and GLSL (the same maths): perspective, stereographic,
// fisheye (equidistant; a dome master is a fisheye looking at the zenith), equal area, orthographic, cylinder and
// Mercator. Directions are in the horizontal frame (x north, y west, z up); azimuth is from north towards east.

export type SkyProjection = 'perspective' | 'stereographic' | 'fisheye' | 'equal-area' | 'orthographic' | 'cylinder' | 'mercator';
export const PROJECTIONS: [SkyProjection, string][] = [
  ['perspective', 'Perspective'], ['stereographic', 'Stereographic'], ['fisheye', 'Fisheye'], ['equal-area', 'Equal area'],
  ['orthographic', 'Orthographic'], ['cylinder', 'Cylinder'], ['mercator', 'Mercator'],
];
export const PROJ_INDEX: Record<SkyProjection, number> = { perspective: 0, stereographic: 1, fisheye: 2, 'equal-area': 3, orthographic: 4, cylinder: 5, mercator: 6 };
/** The widest field of view (degrees) each projection shows. */
export const MAX_FOV: Record<SkyProjection, number> = { perspective: 150, stereographic: 235, fisheye: 360, 'equal-area': 360, orthographic: 180, cylinder: 360, mercator: 240 };

export type V3 = [number, number, number];
const DEG = Math.PI / 180;

/** Horizontal unit vector of an azimuth and altitude (degrees). */
export function horVec(az: number, alt: number): V3 {
  const a = az * DEG, h = alt * DEG;
  return [Math.cos(h) * Math.cos(a), -Math.cos(h) * Math.sin(a), Math.sin(h)];
}

/** Azimuth (0–360, from north towards east) and altitude (degrees) of a horizontal vector. */
export function azAlt(v: V3): [number, number] {
  const az = (Math.atan2(-v[1], v[0]) / DEG + 360) % 360;
  return [az, Math.asin(Math.max(-1, Math.min(1, v[2] / (Math.hypot(v[0], v[1], v[2]) || 1)))) / DEG];
}

export interface ViewFrame {
  F: V3;
  R: V3;
  U: V3;
  /** Half the field of view up and down (radians). */
  halfV: number;
  aspect: number;
  proj: number;
}

/** The view's forward, right and up directions for a view direction and a turn of the picture (degrees). */
export function viewFrame(az: number, alt: number, fov: number, aspect: number, proj: SkyProjection, roll = 0): ViewFrame {
  const a = az * DEG, h = alt * DEG;
  const F: V3 = [Math.cos(h) * Math.cos(a), -Math.cos(h) * Math.sin(a), Math.sin(h)];
  let R: V3 = [-Math.sin(a), -Math.cos(a), 0];
  let U: V3 = [-Math.sin(h) * Math.cos(a), Math.sin(h) * Math.sin(a), Math.cos(h)];
  if (roll) {
    const c = Math.cos(roll * DEG), s = Math.sin(roll * DEG);
    const r2: V3 = [R[0] * c + U[0] * s, R[1] * c + U[1] * s, R[2] * c + U[2] * s];
    U = [U[0] * c - R[0] * s, U[1] * c - R[1] * s, U[2] * c - R[2] * s];
    R = r2;
  }
  return { F, R, U, halfV: (fov * DEG) / 2, aspect, proj: PROJ_INDEX[proj] };
}

const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** Where a direction lands: normalised device coordinates (−1…1 across the height; x scaled by aspect), or null. */
export function project(v: ViewFrame, d: V3): [number, number] | null {
  const x = dot(d, v.R), y = dot(d, v.U), z = dot(d, v.F);
  if (v.proj === 5 || v.proj === 6) {
    const lon = Math.atan2(x, z), lat = Math.asin(Math.max(-1, Math.min(1, y)));
    if (v.proj === 6) {
      const k = 1 / Math.log(Math.tan(Math.PI / 4 + Math.min(1.45, v.halfV) / 2));
      const yy = Math.log(Math.tan(Math.PI / 4 + Math.max(-1.45, Math.min(1.45, lat)) / 2));
      return [(lon * k) / v.aspect, yy * k];
    }
    return [lon / v.halfV / v.aspect, lat / v.halfV];
  }
  const th = Math.acos(Math.max(-1, Math.min(1, z)));
  const r = Math.hypot(x, y);
  const qx = r > 1e-12 ? x / r : 0, qy = r > 1e-12 ? y / r : 0;
  let rho: number;
  switch (v.proj) {
    case 0:
      if (z <= 1e-6) return null;
      rho = Math.tan(th) / Math.tan(v.halfV);
      break;
    case 1:
      if (th > Math.PI * 0.995) return null;
      rho = Math.tan(th / 2) / Math.tan(v.halfV / 2);
      break;
    case 2:
      rho = th / v.halfV;
      break;
    case 3:
      rho = Math.sin(th / 2) / Math.sin(Math.min(Math.PI, v.halfV) / 2);
      break;
    default:
      if (z < 0) return null;
      rho = Math.sin(th) / Math.sin(Math.min(Math.PI / 2, v.halfV));
  }
  return [(qx * rho) / v.aspect, qy * rho];
}

/** The direction under a point (normalised device coordinates), or null outside the picture. */
export function unproject(v: ViewFrame, nx: number, ny: number): V3 | null {
  const px = nx * v.aspect, py = ny;
  let x: number, y: number, z: number;
  if (v.proj === 5 || v.proj === 6) {
    const lon = v.proj === 6 ? px / (1 / Math.log(Math.tan(Math.PI / 4 + Math.min(1.45, v.halfV) / 2))) : px * v.halfV;
    const lat = v.proj === 6 ? 2 * Math.atan(Math.exp(py / (1 / Math.log(Math.tan(Math.PI / 4 + Math.min(1.45, v.halfV) / 2))))) - Math.PI / 2 : py * v.halfV;
    if (Math.abs(lon) > Math.PI || Math.abs(lat) > Math.PI / 2) return null;
    x = Math.cos(lat) * Math.sin(lon);
    y = Math.sin(lat);
    z = Math.cos(lat) * Math.cos(lon);
  } else {
    const rho = Math.hypot(px, py);
    const qx = rho > 1e-12 ? px / rho : 0, qy = rho > 1e-12 ? py / rho : 0;
    let th: number;
    switch (v.proj) {
      case 0:
        th = Math.atan(rho * Math.tan(v.halfV));
        break;
      case 1:
        th = 2 * Math.atan(rho * Math.tan(v.halfV / 2));
        break;
      case 2:
        th = rho * v.halfV;
        break;
      case 3: {
        const s = rho * Math.sin(Math.min(Math.PI, v.halfV) / 2);
        if (s > 1) return null;
        th = 2 * Math.asin(s);
        break;
      }
      default: {
        const s = rho * Math.sin(Math.min(Math.PI / 2, v.halfV));
        if (s > 1) return null;
        th = Math.asin(s);
      }
    }
    if (th > Math.PI) return null;
    x = Math.sin(th) * qx;
    y = Math.sin(th) * qy;
    z = Math.cos(th);
  }
  return [v.F[0] * z + v.R[0] * x + v.U[0] * y, v.F[1] * z + v.R[1] * x + v.U[1] * y, v.F[2] * z + v.R[2] * x + v.U[2] * y];
}

/** Refraction: how much higher something looks than it is (degrees), for its true altitude (degrees). */
export function refraction(alt: number): number {
  if (alt < -5) return 0;
  const h = Math.max(alt, -1);
  let r = 1.02 / Math.tan((h + 10.3 / (h + 5.11)) * DEG) / 60;
  if (alt < -1) r *= (alt + 5) / 4;
  return r;
}

/** A direction raised by refraction. */
export function refract(d: V3): V3 {
  const alt = Math.asin(Math.max(-1, Math.min(1, d[2]))) / DEG;
  const r = refraction(alt);
  if (!r) return d;
  const l = Math.hypot(d[0], d[1]);
  if (l < 1e-9) return d;
  const na = (alt + r) * DEG;
  return [(d[0] / l) * Math.cos(na), (d[1] / l) * Math.cos(na), Math.sin(na)];
}

/** The same in GLSL: uniforms, project (→ ndc.xy and ok), unproject (→ direction and ok), refraction. */
export const GLSL_PROJ = `
uniform int uProj;
uniform float uHalfV;
uniform float uAspect;
uniform vec3 uF;
uniform vec3 uR;
uniform vec3 uU;
const float SKY_PI = 3.141592653589793;
vec3 skyProject(vec3 d) {
  float x = dot(d, uR), y = dot(d, uU), z = dot(d, uF);
  if (uProj == 5 || uProj == 6) {
    float lon = atan(x, z), lat = asin(clamp(y, -1.0, 1.0));
    if (uProj == 6) {
      float k = 1.0 / log(tan(SKY_PI / 4.0 + min(1.45, uHalfV) / 2.0));
      return vec3(lon * k / uAspect, log(tan(SKY_PI / 4.0 + clamp(lat, -1.45, 1.45) / 2.0)) * k, 1.0);
    }
    return vec3(lon / uHalfV / uAspect, lat / uHalfV, 1.0);
  }
  float th = acos(clamp(z, -1.0, 1.0));
  float r = length(vec2(x, y));
  vec2 q = r > 1e-9 ? vec2(x, y) / r : vec2(0.0);
  float rho;
  if (uProj == 0) { if (z <= 1e-6) return vec3(0.0); rho = tan(th) / tan(uHalfV); }
  else if (uProj == 1) { if (th > SKY_PI * 0.995) return vec3(0.0); rho = tan(th * 0.5) / tan(uHalfV * 0.5); }
  else if (uProj == 2) rho = th / uHalfV;
  else if (uProj == 3) rho = sin(th * 0.5) / sin(min(SKY_PI, uHalfV) * 0.5);
  else { if (z < 0.0) return vec3(0.0); rho = sin(th) / sin(min(SKY_PI * 0.5, uHalfV)); }
  return vec3(q.x * rho / uAspect, q.y * rho, 1.0);
}
vec4 skyUnproject(vec2 ndc) {
  vec2 p = vec2(ndc.x * uAspect, ndc.y);
  float x, y, z, ok = 1.0;
  if (uProj == 5 || uProj == 6) {
    float lon, lat;
    if (uProj == 6) { float k = 1.0 / log(tan(SKY_PI / 4.0 + min(1.45, uHalfV) / 2.0)); lon = p.x / k; lat = 2.0 * atan(exp(p.y / k)) - SKY_PI / 2.0; }
    else { lon = p.x * uHalfV; lat = p.y * uHalfV; }
    if (abs(lon) > SKY_PI || abs(lat) > SKY_PI / 2.0) ok = 0.0;
    x = cos(lat) * sin(lon); y = sin(lat); z = cos(lat) * cos(lon);
  } else {
    float rho = length(p);
    vec2 q = rho > 1e-9 ? p / rho : vec2(0.0);
    float th;
    if (uProj == 0) th = atan(rho * tan(uHalfV));
    else if (uProj == 1) th = 2.0 * atan(rho * tan(uHalfV * 0.5));
    else if (uProj == 2) th = rho * uHalfV;
    else if (uProj == 3) { float s = rho * sin(min(SKY_PI, uHalfV) * 0.5); ok = s <= 1.0 ? 1.0 : 0.0; th = 2.0 * asin(min(s, 1.0)); }
    else { float s = rho * sin(min(SKY_PI * 0.5, uHalfV)); ok = s <= 1.0 ? 1.0 : 0.0; th = asin(min(s, 1.0)); }
    if (th > SKY_PI) ok = 0.0;
    x = sin(th) * q.x; y = sin(th) * q.y; z = cos(th);
  }
  return vec4(normalize(uF * z + uR * x + uU * y), ok);
}
vec3 skyRefract(vec3 d) {
  float alt = degrees(asin(clamp(d.z, -1.0, 1.0)));
  if (alt < -5.0) return d;
  float h = max(alt, -1.0);
  float r = 1.02 / tan(radians(h + 10.3 / (h + 5.11))) / 60.0;
  if (alt < -1.0) r *= (alt + 5.0) / 4.0;
  float l = length(d.xy);
  if (l < 1e-6) return d;
  float na = radians(alt + r);
  return vec3(d.xy / l * cos(na), sin(na));
}
`;
