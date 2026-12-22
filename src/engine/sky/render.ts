// Draws the sky with three.js through any projection: the atmosphere and the Milky Way (a full-screen pass that
// looks up each pixel's direction), lines on the sky (constellations, boundaries, grids, ecliptic, equator,
// meridian, horizon) as quads of any width, stars as points (size and brightness from magnitude, colour from
// B−V, twinkling), the Sun, the Moon (phase, seas) and planets (phases, Saturn's rings), then the ground or a
// landscape panorama; labels, deep-sky marks and the compass points on a 2D canvas over it.

import * as THREE from 'three';
import type { SkyLook } from '../../shared/model';
import { GLSL_PROJ, azAlt, horVec, project, refract, type V3, type ViewFrame } from './proj';
import { eqVec, type SkyData } from './data';
import { BODY_COLOR, inverse, rotate, type BodyState, type SkyNow } from './astro';

const DEG = Math.PI / 180;

/** What to draw a frame from. */
export interface SkyFrame {
  now: SkyNow;
  view: ViewFrame;
  look: SkyLook;
  /** Seconds (twinkling). */
  t: number;
  /** Black outside the circle (dome masters). */
  mask?: boolean;
  landscape?: { image: HTMLImageElement | HTMLCanvasElement | ImageBitmap; north: number } | null;
}

export type SkySel = { kind: 'star'; index: number } | { kind: 'body'; id: string } | { kind: 'dso'; id: string } | { kind: 'constellation'; id: string };

const VERT_QUAD = `
varying vec2 vNdc;
void main() { vNdc = position.xy; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

const FRAG_BACK = GLSL_PROJ + `
varying vec2 vNdc;
uniform sampler2D uMw;
uniform float uMwVis;
uniform mat3 uHorToEqj;
uniform vec3 uSun;
uniform float uSunAlt;
uniform float uAtmo;
uniform float uPollution;
uniform float uMoonGlow;
uniform vec3 uMoon;
void main() {
  vec4 u = skyUnproject(vNdc);
  vec3 d = u.xyz;
  // The Milky Way (J2000 right ascension and declination; across the seam the detail level comes from the
  // wrapped difference).
  vec3 e = uHorToEqj * d;
  vec2 uv = vec2(fract(atan(e.y, e.x) / (2.0 * SKY_PI) + 1.0), 0.5 + asin(clamp(e.z, -1.0, 1.0)) / SKY_PI);
  vec2 dx = dFdx(uv), dy = dFdy(uv);
  dx.x -= floor(dx.x + 0.5);
  dy.x -= floor(dy.x + 0.5);
  vec3 col = vec3(0.0);
  if (uAtmo > 0.5) {
    float alt = asin(clamp(d.z, -1.0, 1.0));
    float an = clamp(alt / (SKY_PI * 0.5), 0.0, 1.0);
    float cs = dot(d, uSun);
    float h = uSunAlt;
    vec3 night = vec3(0.004, 0.006, 0.014) + uPollution * (vec3(0.035, 0.03, 0.025) + vec3(0.16, 0.11, 0.07) * exp(-an * 7.0));
    vec3 twiHor = mix(vec3(0.16, 0.15, 0.27), vec3(0.98, 0.52, 0.2), pow(cs * 0.5 + 0.5, 3.0));
    vec3 twi = mix(twiHor, vec3(0.04, 0.09, 0.24), pow(an, 0.45)) * smoothstep(-18.0, -4.0, h);
    vec3 day = mix(vec3(0.66, 0.78, 0.92), vec3(0.17, 0.38, 0.76), pow(an, 0.5)) + vec3(1.0, 0.95, 0.86) * 0.38 * pow(max(cs, 0.0), 14.0);
    col = mix(night, twi, smoothstep(-18.0, -6.0, h));
    col = mix(col, day, smoothstep(-3.0, 9.0, h));
    col += vec3(0.6, 0.62, 0.68) * uMoonGlow * pow(max(dot(d, uMoon), 0.0), 18.0) * 0.12 + vec3(0.02, 0.025, 0.04) * uMoonGlow;
  }
  col += textureGrad(uMw, uv, dx, dy).rgb * uMwVis;
  gl_FragColor = vec4(col * u.w, 1.0);
}
`;

const FRAG_GROUND = GLSL_PROJ + `
varying vec2 vNdc;
uniform sampler2D uLand;
uniform float uHasLand;
uniform float uNorth;
uniform float uLight;
uniform vec3 uGround;
uniform vec2 uRes;
void main() {
  vec4 u = skyUnproject(vNdc);
  if (u.w < 0.5) discard;
  vec3 d = u.xyz;
  float alt = asin(clamp(d.z, -1.0, 1.0));
  if (uHasLand > 0.5) {
    float az = atan(-d.y, d.x);
    vec2 uv = vec2(fract(0.5 + (az - radians(uNorth)) / (2.0 * SKY_PI) + 1.0), 0.5 + alt / SKY_PI);
    vec2 dx = dFdx(uv), dy = dFdy(uv);
    dx.x -= floor(dx.x + 0.5);
    dy.x -= floor(dy.x + 0.5);
    vec4 c = textureGrad(uLand, uv, dx, dy);
    if (c.a < 0.004) discard;
    gl_FragColor = vec4(c.rgb * uLight, c.a);
    return;
  }
  // A plain ground with a soft edge one pixel wide.
  float px = 2.0 * uHalfV / uRes.y;
  float a = clamp(-alt / px + 0.5, 0.0, 1.0);
  if (a <= 0.0) discard;
  float shade = 0.75 + 0.25 * smoothstep(0.0, -0.6, alt);
  gl_FragColor = vec4(uGround * uLight * shade, a);
}
`;

const VERT_STARS = GLSL_PROJ + `
attribute float aMag;
attribute float aBv;
attribute float aIdx;
uniform mat3 uToHor;
uniform float uRefr;
uniform float uLimit;
uniform float uScale;
uniform float uBright;
uniform float uTwinkle;
uniform float uTime;
uniform float uPx;
uniform float uExt;
varying vec3 vColor;
varying float vAlpha;
vec3 bvColor(float bv) {
  vec3 c = mix(vec3(0.66, 0.76, 1.0), vec3(0.86, 0.9, 1.0), smoothstep(-0.3, 0.0, bv));
  c = mix(c, vec3(1.0, 0.97, 0.92), smoothstep(0.0, 0.6, bv));
  c = mix(c, vec3(1.0, 0.86, 0.7), smoothstep(0.6, 1.2, bv));
  return mix(c, vec3(1.0, 0.72, 0.52), smoothstep(1.2, 1.9, bv));
}
void main() {
  vec3 d = uToHor * position;
  if (uRefr > 0.5) d = skyRefract(d);
  vec3 p = skyProject(d);
  float alt = degrees(asin(clamp(d.z, -1.0, 1.0)));
  // Light lost low in the sky (air mass).
  float am = 1.0 / (max(sin(radians(max(alt, -1.0))), 0.0) + 0.50572 * pow(max(alt, -1.0) + 6.07995, -1.6364));
  float m = aMag + uExt * (am - 1.0);
  float b = pow(10.0, -0.4 * (m - uLimit));
  if (p.z < 0.5 || b < 0.03) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 0.0; vAlpha = 0.0; vColor = vec3(0.0); return; }
  float low = clamp(1.0 - alt / 40.0, 0.0, 1.0);
  float tw = 1.0 + uTwinkle * (0.15 + 0.45 * low) * sin(uTime * (6.0 + fract(aIdx * 0.618) * 11.0) + aIdx * 1.7);
  vAlpha = clamp(b, 0.0, 1.0) * clamp(tw, 0.2, 1.8) * uBright;
  vColor = bvColor(aBv) * (1.0 + 0.6 * clamp(log(max(b, 1.0)) * 0.25, 0.0, 1.0));
  gl_PointSize = clamp(uScale * uPx * (2.4 + 3.2 * pow(b, 0.32)), 1.5, 80.0 * uPx);
  gl_Position = vec4(p.xy, 0.0, 1.0);
}
`;

const FRAG_STARS = `
varying vec3 vColor;
varying float vAlpha;
void main() {
  vec2 c = gl_PointCoord * 2.0 - 1.0;
  float r2 = dot(c, c);
  if (r2 > 1.0) discard;
  float k = exp(-r2 * 7.0) + 0.18 * exp(-r2 * 2.2);
  gl_FragColor = vec4(vColor, min(1.0, k * vAlpha));
}
`;

const VERT_LINES = GLSL_PROJ + `
attribute vec3 aEnd;
attribute float aSide;
attribute float aAt;
uniform mat3 uToHor;
uniform float uRefr;
uniform float uWidth;
uniform vec2 uRes;
varying float vSide;
void main() {
  vec3 d0 = uToHor * position, d1 = uToHor * aEnd;
  if (uRefr > 0.5) { d0 = skyRefract(d0); d1 = skyRefract(d1); }
  vec3 p0 = skyProject(d0), p1 = skyProject(d1);
  vSide = 0.0;
  if (p0.z < 0.5 || p1.z < 0.5) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  vec2 s0 = p0.xy * uRes * 0.5, s1 = p1.xy * uRes * 0.5;
  if ((uProj == 5 || uProj == 6) && abs(s1.x - s0.x) > uRes.x * 0.5) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  vec2 dir = s1 - s0;
  float l = length(dir);
  dir = l > 1e-5 ? dir / l : vec2(1.0, 0.0);
  float hw = uWidth * 0.5 + 1.0;
  vec2 s = mix(s0, s1, aAt) + vec2(-dir.y, dir.x) * aSide * hw + dir * (aAt * 2.0 - 1.0) * 0.5;
  vSide = aSide * hw;
  gl_Position = vec4(s / (uRes * 0.5), 0.0, 1.0);
}
`;

const FRAG_LINES = `
uniform vec3 uColor;
uniform float uOpacity;
uniform float uWidth;
varying float vSide;
void main() {
  float a = clamp(uWidth * 0.5 + 0.5 - abs(vSide), 0.0, 1.0);
  gl_FragColor = vec4(uColor, uOpacity * a);
}
`;

const VERT_BODIES = GLSL_PROJ + `
attribute vec3 aDir;
attribute vec2 aCorner;
attribute float aQuad;
attribute float aDisc;
attribute float aGlow;
attribute float aKind;
attribute vec3 aColor;
attribute vec3 aLight;
attribute float aAlpha;
attribute float aRot;
attribute float aRing;
uniform vec2 uRes;
varying vec2 vP;
varying float vDisc;
varying float vGlow;
varying float vKind;
varying vec3 vColor;
varying vec3 vLight;
varying float vAlpha;
varying float vRot;
varying float vRing;
void main() {
  vec3 p = skyProject(aDir);
  vP = aCorner * aQuad; vDisc = aDisc; vGlow = aGlow; vKind = aKind; vColor = aColor; vLight = aLight; vAlpha = aAlpha; vRot = aRot; vRing = aRing;
  if (p.z < 0.5 || aAlpha <= 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  vec2 s = p.xy * uRes * 0.5 + vP;
  gl_Position = vec4(s / (uRes * 0.5), 0.0, 1.0);
}
`;

const FRAG_BODIES = `
varying vec2 vP;
varying float vDisc;
varying float vGlow;
varying float vKind;
varying vec3 vColor;
varying vec3 vLight;
varying float vAlpha;
varying float vRot;
varying float vRing;
vec2 turn(vec2 v, float a) { float c = cos(a), s = sin(a); return vec2(c * v.x - s * v.y, s * v.x + c * v.y); }
float blob(vec2 q, vec2 c, vec2 r) { vec2 d = (q - c) / r; return exp(-dot(d, d)); }
float seas(vec2 q) {
  float m = blob(q, vec2(-0.23, 0.54), vec2(0.2)) + blob(q, vec2(0.25, 0.47), vec2(0.14)) + blob(q, vec2(0.51, 0.15), vec2(0.18))
    + blob(q, vec2(0.82, 0.29), vec2(0.09)) + blob(q, vec2(0.74, -0.14), vec2(0.1, 0.16)) + blob(q, vec2(-0.27, -0.36), vec2(0.15))
    + blob(q, vec2(-0.72, 0.25), vec2(0.18, 0.34)) + blob(q, vec2(0.02, 0.83), vec2(0.36, 0.06)) + blob(q, vec2(0.55, -0.26), vec2(0.08))
    + blob(q, vec2(-0.58, -0.41), vec2(0.1)) + blob(q, vec2(0.07, 0.22), vec2(0.08)) + blob(q, vec2(-0.38, -0.17), vec2(0.11));
  return 1.0 - 0.38 * clamp(m, 0.0, 1.0);
}
void main() {
  float r = length(vP);
  float glow = vGlow > 0.0 ? exp(-r * r / (vGlow * vGlow)) * vAlpha : 0.0;
  if (vKind < 0.5) {
    // The Sun: a limb-darkened disc and a halo.
    float d = r / max(vDisc, 0.5);
    float disc = clamp(vDisc - r + 0.5, 0.0, 1.0);
    vec3 c = vColor * (0.62 + 0.38 * sqrt(max(0.0, 1.0 - d * d)));
    float halo = exp(-max(0.0, r - vDisc) / max(3.0, vDisc * 1.6)) * 0.55;
    gl_FragColor = vec4(disc > 0.0 ? c : vColor, max(max(disc, halo), glow) * min(1.0, vAlpha + 0.4));
    return;
  }
  float disc = vDisc >= 1.0 ? clamp(vDisc - r + 0.5, 0.0, 1.0) : 0.0;
  vec3 c = vColor;
  float a = glow;
  if (disc > 0.0) {
    vec2 q = vP / vDisc;
    float z = sqrt(max(0.0, 1.0 - dot(q, q)));
    float lit = smoothstep(-0.04, 0.06, dot(vec3(q, z), vLight));
    if (vKind < 1.5) c *= seas(turn(q, -vRot));
    c *= (0.035 + 0.965 * lit) * (0.6 + 0.4 * z);
    a = max(disc, glow);
  }
  // Saturn's rings: an ellipse in front of the lower half, behind the upper.
  if (vKind > 2.5 && vDisc >= 2.0) {
    vec2 q = turn(vP, -vRot) / vDisc;
    float s = max(abs(vRing), 0.04);
    float e = length(vec2(q.x, q.y / s));
    float ring = smoothstep(1.22, 1.28, e) * (1.0 - smoothstep(2.22, 2.28, e)) * (1.0 - 0.75 * smoothstep(1.92, 1.95, e) * (1.0 - smoothstep(2.0, 2.03, e)));
    bool front = q.y * sign(vRing) < 0.0 || r > vDisc;
    if (ring > 0.0 && front) { c = mix(c, vColor * 0.9, ring); a = max(a, ring * 0.9); }
  }
  gl_FragColor = vec4(c, a);
}
`;

/** Points along the great circle from a to b, no more than `step` degrees apart. */
function arc(a: V3, b: V3, step = 1): V3[] {
  const ang = Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2])));
  const n = Math.max(1, Math.ceil(ang / (step * DEG)));
  const out: V3[] = [];
  const s = Math.sin(ang);
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    if (s < 1e-9) out.push(a);
    else {
      const k0 = Math.sin((1 - t) * ang) / s, k1 = Math.sin(t * ang) / s;
      out.push([a[0] * k0 + b[0] * k1, a[1] * k0 + b[1] * k1, a[2] * k0 + b[2] * k1]);
    }
  }
  return out;
}

/** Quads for line segments (flat list a0 a1 a2 b0 b1 b2 …). */
function lineGeometry(segs: number[]): THREE.BufferGeometry {
  const n = segs.length / 6;
  const pos = new Float32Array(n * 12), end = new Float32Array(n * 12), side = new Float32Array(n * 4), at = new Float32Array(n * 4);
  const idx = new Uint32Array(n * 6);
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < 4; k++) {
      pos.set(segs.slice(i * 6, i * 6 + 3), (i * 4 + k) * 3);
      end.set(segs.slice(i * 6 + 3, i * 6 + 6), (i * 4 + k) * 3);
      side[i * 4 + k] = k & 1 ? 1 : -1;
      at[i * 4 + k] = k >= 2 ? 1 : 0;
    }
    idx.set([i * 4, i * 4 + 1, i * 4 + 2, i * 4 + 1, i * 4 + 3, i * 4 + 2], i * 6);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('aEnd', new THREE.BufferAttribute(end, 3));
  g.setAttribute('aSide', new THREE.BufferAttribute(side, 1));
  g.setAttribute('aAt', new THREE.BufferAttribute(at, 1));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  return g;
}

function polyline(out: number[], pts: V3[], step = 1, closed = false) {
  const all = closed ? [...pts, pts[0]] : pts;
  for (let i = 0; i + 1 < all.length; i++) {
    const a = arc(all[i], all[i + 1], step);
    for (let k = 0; k + 1 < a.length; k++) out.push(...a[k], ...a[k + 1]);
  }
}

/** A circle of constant latitude in a frame whose pole is z (degrees). */
function parallel(out: number[], lat: number, fromLon = 0, toLon = 360, step = 1) {
  const pts: V3[] = [];
  for (let l = fromLon; l <= toLon + 1e-9; l += step) pts.push(eqVec(l, lat));
  polyline(out, pts, step);
}

function meridianLine(out: number[], lon: number, fromLat = -90, toLat = 90, step = 1) {
  const pts: V3[] = [];
  for (let b = fromLat; b <= toLat + 1e-9; b += step) pts.push(eqVec(lon, b));
  polyline(out, pts, step);
}

/** Horizontal-frame points: azimuth/altitude circles use horVec. */
function horParallel(out: number[], alt: number, step = 1) {
  const pts: V3[] = [];
  for (let a = 0; a <= 360 + 1e-9; a += step) pts.push(horVec(a, alt));
  polyline(out, pts, step);
}

function horMeridian(out: number[], az: number, from = -90, to = 90, step = 1) {
  const pts: V3[] = [];
  for (let h = from; h <= to + 1e-9; h += step) pts.push(horVec(az, h));
  polyline(out, pts, step);
}

interface LineSet {
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  frame: 'eqj' | 'hor';
}

const ECL_OBLIQUITY = 23.4392911;

/** A colour as it is shown (the sky's shaders work in display values, without colour management). */
function disp(hex: number | string): THREE.Vector3 {
  const n = typeof hex === 'string' ? parseInt(hex.replace('#', ''), 16) : hex;
  return new THREE.Vector3(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
}

export class SkyRenderer {
  private scene = new THREE.Scene();
  private overScene = new THREE.Scene();
  private cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private common = {
    uProj: { value: 0 }, uHalfV: { value: 0.6 }, uAspect: { value: 1 }, uF: { value: new THREE.Vector3() }, uR: { value: new THREE.Vector3() },
    uU: { value: new THREE.Vector3() }, uRes: { value: new THREE.Vector2(1, 1) },
  };
  private eqjToHor = new THREE.Matrix3();
  private identity = new THREE.Matrix3();
  private back: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private ground: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private stars: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private lines: Record<string, LineSet> = {};
  private bodies: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private mw: THREE.Texture;
  private blank = new THREE.DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1);
  private landTex: THREE.Texture | null = null;
  private landSrc: unknown = null;
  /** Star index → current horizontal direction (for labels and picking); refreshed each frame. */
  readonly starHor: Float32Array;

  constructor(readonly data: SkyData, mwUrl = '/sky/milkyway.jpg') {
    this.blank.needsUpdate = true;
    this.mw = new THREE.TextureLoader().load(mwUrl);
    this.mw.colorSpace = THREE.NoColorSpace;
    this.mw.wrapS = THREE.RepeatWrapping;
    const quad = () => new THREE.PlaneGeometry(2, 2);
    this.back = new THREE.Mesh(quad(), new THREE.ShaderMaterial({
      vertexShader: VERT_QUAD, fragmentShader: FRAG_BACK, depthTest: false, depthWrite: false,
      uniforms: { ...this.common, uMw: { value: this.mw }, uMwVis: { value: 1 }, uHorToEqj: { value: new THREE.Matrix3() }, uSun: { value: new THREE.Vector3() }, uSunAlt: { value: -30 }, uAtmo: { value: 1 }, uPollution: { value: 0 }, uMoonGlow: { value: 0 }, uMoon: { value: new THREE.Vector3() } },
    }));
    this.back.frustumCulled = false;
    this.back.renderOrder = 0;
    this.scene.add(this.back);

    // Lines.
    const sets: Record<string, { segs: number[]; frame: 'eqj' | 'hor'; color: number; opacity: number; width: number; order: number }> = {};
    const add = (name: string, frame: 'eqj' | 'hor', color: number, opacity: number, width: number, order: number, fill: (out: number[]) => void) => {
      const segs: number[] = [];
      fill(segs);
      sets[name] = { segs, frame, color, opacity, width, order };
    };
    add('constellationLines', 'eqj', 0x3f6fbf, 0.85, 1.6, 2, (o) => {
      for (const c of data.constellations) for (const l of c.lines) polyline(o, l.map(([a, d]) => eqVec(a, d)), 1);
    });
    add('constellationBounds', 'eqj', 0x8a5a30, 0.7, 1.1, 1, (o) => {
      for (const c of data.constellations) if (c.bounds.length > 2) polyline(o, c.bounds.map(([a, d]) => eqVec(a, d)), 1, true);
    });
    add('gridEquatorial', 'eqj', 0x3a6d8f, 0.55, 1, 1, (o) => {
      for (let h = 0; h < 360; h += 15) meridianLine(o, h, -80, 80);
      for (let d = -80; d <= 80; d += 10) if (d !== 0) parallel(o, d);
    });
    add('equator', 'eqj', 0x4f8fd0, 0.8, 1.4, 1, (o) => parallel(o, 0));
    add('ecliptic', 'eqj', 0xc8a030, 0.85, 1.4, 1, (o) => {
      const e = ECL_OBLIQUITY * DEG;
      const pts: V3[] = [];
      for (let l = 0; l <= 360; l += 1) {
        const x = Math.cos(l * DEG), y = Math.sin(l * DEG);
        pts.push([x, y * Math.cos(e), y * Math.sin(e)]);
      }
      polyline(o, pts, 1);
    });
    add('gridAzimuthal', 'hor', 0x9a5a35, 0.55, 1, 1, (o) => {
      for (let a = 0; a < 360; a += 15) horMeridian(o, a, -80, 80);
      for (let h = -80; h <= 80; h += 10) if (h !== 0) horParallel(o, h);
    });
    add('meridian', 'hor', 0xb07a40, 0.8, 1.4, 1, (o) => {
      horMeridian(o, 0, -90, 90);
      horMeridian(o, 180, -90, 90);
    });
    add('horizonLine', 'hor', 0xc0c0c0, 0.7, 1.4, 6, (o) => horParallel(o, 0));
    for (const [name, s] of Object.entries(sets)) {
      const mat = new THREE.ShaderMaterial({
        vertexShader: VERT_LINES, fragmentShader: FRAG_LINES, transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide,
        uniforms: { ...this.common, uToHor: { value: s.frame === 'eqj' ? this.eqjToHor : this.identity }, uRefr: { value: 0 }, uWidth: { value: s.width }, uColor: { value: disp(s.color) }, uOpacity: { value: s.opacity } },
      });
      mat.userData.width = s.width;
      const mesh = new THREE.Mesh(lineGeometry(s.segs), mat);
      mesh.frustumCulled = false;
      mesh.renderOrder = s.order;
      (s.order >= 6 ? this.overScene : this.scene).add(mesh);
      this.lines[name] = { mesh, frame: s.frame };
    }

    // Stars.
    const st = data.stars;
    const sg = new THREE.BufferGeometry();
    sg.setAttribute('position', new THREE.BufferAttribute(st.xyz, 3));
    sg.setAttribute('aMag', new THREE.BufferAttribute(st.mag, 1));
    sg.setAttribute('aBv', new THREE.BufferAttribute(st.bv, 1));
    const idx = new Float32Array(st.count);
    for (let i = 0; i < st.count; i++) idx[i] = i;
    sg.setAttribute('aIdx', new THREE.BufferAttribute(idx, 1));
    this.stars = new THREE.Points(sg, new THREE.ShaderMaterial({
      vertexShader: VERT_STARS, fragmentShader: FRAG_STARS, transparent: true, depthTest: false, depthWrite: false, blending: THREE.AdditiveBlending,
      uniforms: { ...this.common, uToHor: { value: this.eqjToHor }, uRefr: { value: 1 }, uLimit: { value: 6 }, uScale: { value: 1 }, uBright: { value: 1 }, uTwinkle: { value: 0.3 }, uTime: { value: 0 }, uPx: { value: 1 }, uExt: { value: 0.2 } },
    }));
    this.stars.frustumCulled = false;
    this.stars.renderOrder = 3;
    this.scene.add(this.stars);
    this.starHor = new Float32Array(st.count * 3);

    // Sun, Moon and planets: a quad each.
    const n = 10;
    const bg = new THREE.BufferGeometry();
    const attr = (name: string, size: number) => bg.setAttribute(name, new THREE.BufferAttribute(new Float32Array(n * 4 * size), size).setUsage(THREE.DynamicDrawUsage));
    attr('aDir', 3);
    attr('aQuad', 1);
    attr('aDisc', 1);
    attr('aGlow', 1);
    attr('aKind', 1);
    attr('aColor', 3);
    attr('aLight', 3);
    attr('aAlpha', 1);
    attr('aRot', 1);
    attr('aRing', 1);
    const corner = new Float32Array(n * 8), bidx = new Uint32Array(n * 6);
    for (let i = 0; i < n; i++) {
      corner.set([-1, -1, 1, -1, -1, 1, 1, 1], i * 8);
      bidx.set([i * 4, i * 4 + 1, i * 4 + 2, i * 4 + 1, i * 4 + 3, i * 4 + 2], i * 6);
    }
    bg.setAttribute('aCorner', new THREE.BufferAttribute(corner, 2));
    bg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 12), 3));
    bg.setIndex(new THREE.BufferAttribute(bidx, 1));
    this.bodies = new THREE.Mesh(bg, new THREE.ShaderMaterial({
      vertexShader: VERT_BODIES, fragmentShader: FRAG_BODIES, transparent: true, depthTest: false, depthWrite: false,
      uniforms: { ...this.common },
    }));
    this.bodies.frustumCulled = false;
    this.bodies.renderOrder = 4;
    this.scene.add(this.bodies);

    this.ground = new THREE.Mesh(quad(), new THREE.ShaderMaterial({
      vertexShader: VERT_QUAD, fragmentShader: FRAG_GROUND, transparent: true, depthTest: false, depthWrite: false,
      uniforms: { ...this.common, uLand: { value: this.blank }, uHasLand: { value: 0 }, uNorth: { value: 0 }, uLight: { value: 1 }, uGround: { value: disp(0x46573a) } },
    }));
    this.ground.frustumCulled = false;
    this.ground.renderOrder = 5;
    this.scene.add(this.ground);
  }

  /** The faintest stars shown: from light pollution, the Sun and the Moon, and the zoom. */
  static magLimit(f: SkyFrame): number {
    const look = f.look;
    if (look.magLimit > 0) return look.magLimit;
    let lim = 6.8 - 0.33 * (Math.max(1, Math.min(9, look.lightPollution)) - 1);
    if (look.atmosphere) {
      const h = f.now.sun.alt;
      const day = Math.min(1, Math.max(0, (h + 18) / 18));
      lim = lim * (1 - day) + -3.5 * day * day + 2.4 * day * (1 - day);
      if (f.now.moon.alt > 0) lim -= 0.9 * f.now.moon.lit * Math.min(1, f.now.moon.alt / 10);
    }
    // Zooming in shows fainter stars.
    const fov = (f.view.halfV * 2) / DEG;
    lim += Math.max(0, 2.2 * Math.log10(60 / Math.max(0.5, Math.min(60, fov))));
    return Math.min(8.5, lim);
  }

  /** Draws the sky into the renderer's canvas (w × h). */
  render(r: THREE.WebGLRenderer, w: number, h: number, f: SkyFrame) {
    const size = r.getSize(new THREE.Vector2());
    if (size.x !== w || size.y !== h) r.setSize(w, h, false);
    const v = f.view, look = f.look;
    const c = this.common;
    c.uProj.value = v.proj;
    c.uHalfV.value = v.halfV;
    c.uAspect.value = w / h;
    c.uF.value.set(...v.F);
    c.uR.value.set(...v.R);
    c.uU.value.set(...v.U);
    c.uRes.value.set(w, h);
    this.eqjToHor.fromArray(f.now.rot);
    const u = h / 1080;
    const limit = SkyRenderer.magLimit(f);
    const sun = f.now.sun, moon = f.now.moon;
    // Background.
    const bu = this.back.material.uniforms;
    bu.uHorToEqj.value.fromArray(inverse(f.now.rot));
    bu.uSun.value.set(...sun.hor);
    bu.uSunAlt.value = sun.alt;
    bu.uAtmo.value = look.atmosphere ? 1 : 0;
    bu.uPollution.value = (Math.max(1, look.lightPollution) - 1) / 8;
    bu.uMoon.value.set(...moon.hor);
    bu.uMoonGlow.value = look.atmosphere && moon.alt > 0 ? moon.lit * Math.min(1, moon.alt / 8) : 0;
    const dark = look.atmosphere ? 1 - Math.min(1, Math.max(0, (sun.alt + 18) / 10)) : 1;
    bu.uMwVis.value = look.milkyWay * 0.55 * dark * (1 - 0.85 * bu.uPollution.value) * (1 - 0.6 * bu.uMoonGlow.value);
    // Lines.
    const show: Record<string, boolean> = {
      constellationLines: look.constellationLines, constellationBounds: look.constellationBounds, gridEquatorial: look.gridEquatorial, equator: look.equator,
      ecliptic: look.ecliptic, gridAzimuthal: look.gridAzimuthal, meridian: look.meridian, horizonLine: look.horizonLine,
    };
    const lineK = Math.max(0.6, u * (look.lineWidth || 1));
    for (const [name, set] of Object.entries(this.lines)) {
      set.mesh.visible = !!show[name];
      const m = set.mesh.material;
      m.uniforms.uWidth.value = (m.userData.width as number) * lineK;
      m.uniforms.uRefr.value = look.refraction && set.frame === 'eqj' ? 1 : 0;
      // Lines fade in daylight.
      m.uniforms.uOpacity.value = (name === 'horizonLine' ? 0.7 : 0.85) * (look.atmosphere ? 0.35 + 0.65 * dark : 1);
    }
    // Stars.
    this.stars.visible = look.stars;
    const su = this.stars.material.uniforms;
    su.uRefr.value = look.refraction ? 1 : 0;
    su.uLimit.value = limit;
    su.uScale.value = look.starScale;
    su.uBright.value = look.starBright;
    su.uTwinkle.value = look.twinkle;
    su.uTime.value = f.t;
    su.uPx.value = u;
    su.uExt.value = look.atmosphere ? 0.25 : 0;
    // Bodies.
    this.fillBodies(f, w, h, limit, u);
    // Ground.
    const gu = this.ground.material.uniforms;
    this.ground.visible = look.ground;
    gu.uLight.value = 0.07 + 0.93 * Math.min(1, Math.max(0, (sun.alt + 10) / 16)) + (moon.alt > 0 ? 0.08 * moon.lit : 0);
    if (f.landscape?.image) {
      if (this.landSrc !== f.landscape.image) {
        this.landTex?.dispose();
        this.landTex = new THREE.Texture(f.landscape.image as HTMLImageElement);
        this.landTex.colorSpace = THREE.NoColorSpace;
        this.landTex.needsUpdate = true;
        this.landSrc = f.landscape.image;
      }
      gu.uLand.value = this.landTex;
      gu.uHasLand.value = 1;
      gu.uNorth.value = f.landscape.north;
    } else {
      gu.uLand.value = this.blank;
      gu.uHasLand.value = 0;
    }
    r.setRenderTarget(null);
    r.setClearColor(0x000000, 1);
    r.autoClear = true;
    r.render(this.scene, this.cam);
    const keep = r.autoClear;
    r.autoClear = false;
    r.render(this.overScene, this.cam);
    r.autoClear = keep;
    // Where the stars are now (labels, picking).
    const m = f.now.rot, xyz = this.data.stars.xyz, out = this.starHor;
    for (let i = 0; i < this.data.stars.count; i++) {
      const x = xyz[i * 3], y = xyz[i * 3 + 1], z = xyz[i * 3 + 2];
      out[i * 3] = m[0] * x + m[3] * y + m[6] * z;
      out[i * 3 + 1] = m[1] * x + m[4] * y + m[7] * z;
      out[i * 3 + 2] = m[2] * x + m[5] * y + m[8] * z;
    }
  }

  private fillBodies(f: SkyFrame, w: number, h: number, limit: number, u: number) {
    const g = this.bodies.geometry;
    const at = (n: string) => g.getAttribute(n) as THREE.BufferAttribute;
    const A = { dir: at('aDir'), quad: at('aQuad'), disc: at('aDisc'), glow: at('aGlow'), kind: at('aKind'), color: at('aColor'), light: at('aLight'), alpha: at('aAlpha'), rot: at('aRot'), ring: at('aRing') };
    const scaleAt = pxPerRadian(f.view, h);
    const look = f.look;
    f.now.bodies.forEach((b, i) => {
      const show = b.id === 'Sun' || b.id === 'Moon' || look.planets;
      const d = look.refraction ? refract(b.hor) : b.hor;
      const discPx = Math.max(0, (b.size * DEG) / 2 * scaleAt);
      const bright = Math.pow(10, -0.4 * (b.mag - limit));
      const glowPx = b.id === 'Sun' ? Math.max(6 * u, discPx * 0.4) : b.id === 'Moon' ? 0 : u * look.starScale * (1.2 + 1.6 * Math.pow(Math.max(bright, 0), 0.32));
      const alpha = b.id === 'Sun' ? 1 : b.id === 'Moon' ? 1 : Math.min(1, Math.max(0, bright)) * look.starBright;
      const quad = Math.max(discPx * (b.id === 'Saturn' ? 2.4 : 1.05) + 2, glowPx * 2.6, b.id === 'Sun' ? discPx * 4 + 10 * u : 0);
      const kind = b.id === 'Sun' ? 0 : b.id === 'Moon' ? 1 : b.id === 'Saturn' ? 3 : 2;
      const col = disp(BODY_COLOR[b.id]);
      const [lx, ly, lz, rot] = this.lightAndNorth(b, f, w, h);
      for (let k = 0; k < 4; k++) {
        const j = i * 4 + k;
        A.dir.setXYZ(j, d[0], d[1], d[2]);
        A.quad.setX(j, quad);
        A.disc.setX(j, discPx >= 1 ? discPx : 0);
        A.glow.setX(j, glowPx);
        A.kind.setX(j, kind);
        A.color.setXYZ(j, col.x, col.y, col.z);
        A.light.setXYZ(j, lx, ly, lz);
        A.alpha.setX(j, show ? alpha : 0);
        A.rot.setX(j, rot);
        A.ring.setX(j, Math.sin(((b.rings ?? 0) * DEG)));
      }
    });
    for (const a of Object.values(A)) a.needsUpdate = true;
  }

  /** The direction of the sunlight on a body's disc (screen x right, y up, z towards us) and the screen angle of
   *  celestial north at it (radians from up, anticlockwise). */
  private lightAndNorth(b: BodyState, f: SkyFrame, w: number, h: number): [number, number, number, number] {
    const v = f.view;
    const p = project(v, b.hor);
    if (!p) return [0, 0, 1, 0];
    const toward = (target: V3): [number, number] | null => {
      const dd = b.hor[0] * target[0] + b.hor[1] * target[1] + b.hor[2] * target[2];
      const t: V3 = [target[0] - b.hor[0] * dd, target[1] - b.hor[1] * dd, target[2] - b.hor[2] * dd];
      const l = Math.hypot(...t);
      if (l < 1e-9) return null;
      const s = 0.002 / l;
      const q = project(v, [b.hor[0] + t[0] * s, b.hor[1] + t[1] * s, b.hor[2] + t[2] * s]);
      if (!q) return null;
      return [(q[0] - p[0]) * w, (q[1] - p[1]) * h];
    };
    const a = b.phase * DEG;
    const sd = toward(f.now.sun.hor);
    const psi = sd ? Math.atan2(sd[1], sd[0]) : 0;
    const L: [number, number, number] = [Math.sin(a) * Math.cos(psi), Math.sin(a) * Math.sin(psi), Math.cos(a)];
    // Celestial north: the north pole in the horizontal frame.
    const pole = rotate(f.now.rot, [0, 0, 1]);
    const nd = toward(pole);
    const rot = nd ? Math.atan2(nd[1], nd[0]) - Math.PI / 2 : 0;
    return [...L, rot];
  }

  dispose() {
    this.back.geometry.dispose();
    this.back.material.dispose();
    this.ground.geometry.dispose();
    this.ground.material.dispose();
    this.stars.geometry.dispose();
    this.stars.material.dispose();
    this.bodies.geometry.dispose();
    this.bodies.material.dispose();
    for (const l of Object.values(this.lines)) {
      l.mesh.geometry.dispose();
      l.mesh.material.dispose();
    }
    this.mw.dispose();
    this.landTex?.dispose();
    this.blank.dispose();
  }
}

/** Pixels a radian near the middle of the view (for sizes of discs). */
export function pxPerRadian(v: ViewFrame, h: number): number {
  const hv = v.halfV;
  const k = [1 / Math.tan(Math.min(hv, 1.55)), 1 / (2 * Math.tan(hv / 2)), 1 / hv, 1 / (2 * Math.sin(Math.min(Math.PI, hv) / 2)), 1 / Math.sin(Math.min(Math.PI / 2, hv)), 1 / hv,
    1 / Math.log(Math.tan(Math.PI / 4 + Math.min(1.45, hv) / 2))][v.proj] ?? 1 / hv;
  return (h / 2) * k;
}

/** Horizontal direction of a J2000 point (degrees) for a frame. */
export function eqToHor(f: SkyFrame, ra: number, dec: number): V3 {
  return rotate(f.now.rot, eqVec(ra, dec));
}

export { azAlt };
