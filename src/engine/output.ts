// The final pass of one output: warp mesh → blend weight (computed per pixel against every other
// output lighting the same content) → colour correction → black-level lift → masks (drawn, and live from a camera). A camera
// calibration map replaces the warp and the computed blend with measured ones; structured-light
// patterns for calibrating are drawn here too, pixel-exact on the output's raster.
// The blend maths is the same as engine/math.ts, which is unit-tested.

import * as THREE from 'three';
import type { Mask, Output, Surface, Installation } from '../shared/model';
import { blendUnits, orient, squareToQuad, unitKey, warpPoint, coverage } from './math';
import { viewProjection, surfaceMatrix, surfaceShapeCode } from './surfaces';
import { calibMap, calibGeneration } from './calibstore';
import type { OutputMap, SlPattern } from './calib';
import type { LiveMaskView } from './livemask';

export const MAX_UNITS = 16;

const VERT = /* glsl */ `
in vec2 position;
in vec2 aP;
in vec2 aR;
in vec4 aW;
out vec2 vP;
out vec2 vR;
out vec4 vW;
void main() { vP = aP; vR = aR; vW = aW; gl_Position = vec4(position, 0.0, 1.0); }`;

const FRAG = /* glsl */ `
precision highp float;
#define MAXU ${MAX_UNITS}
in vec2 vP;
in vec2 vR;
in vec4 vW;                  // measured map: blend weight, black shortfall, brightness gain, seen
out vec4 outColor;
uniform sampler2D content;
uniform sampler2D positions;
uniform sampler2D maskTex;
uniform sampler2D patternTex;
uniform int mode;            // 0 screen content, 1 surface (3D), 2 raster pattern, 3 structured light
uniform ivec4 sl;            // structured light: kind (1 white, 2 black, 3 Gray code, 4 colour, 5 crosshair, 6 dots), axis, bit, inverted
uniform vec2 slAt;           // crosshair position (raster pixels)
uniform float slStripe;
uniform vec3 slColor;
uniform vec2 raster;
uniform vec4 view;
uniform bool wrapU;
uniform int blendMode;       // 0 off, 1 auto, 2 manual, 3 measured (camera calibration map)
uniform int unitCount;
uniform int ownUnit;
uniform vec4 unitViews[MAXU];
uniform mat4 unitVP[MAXU];
uniform vec3 unitPos[MAXU];
uniform float unitAspect[MAXU];
uniform int surfShape;       // 0 any, 1 plane, 2 cylinder, 3 sphere, 4 dome, 5 box
uniform vec3 surfCenter;
uniform mat3 surfRot;
uniform vec3 surfHalf;
uniform bool surfInside;
uniform vec4 edges;
uniform float bcurve;
uniform float bfeather;
uniform float bgamma;
uniform float blackLift;
uniform float maxOverlap;
uniform bool hasMask;
uniform int live;            // live mask: 0 none, 1 light what the camera found, 2 light the rest, 3 no camera picture: dark
uniform sampler2D liveTex;   // what the camera found (its own picture, top row first)
uniform sampler2D liveMap;   // projector points → camera picture (x, y, seen)
uniform vec2 liveShift;
uniform float liveFloor;
uniform vec4 cc;             // brightness, contrast, saturation, gamma
uniform vec3 gain;
uniform float showBlend;     // 1 = show the blend weight as grey (setup view)

vec3 toSRGB(vec3 c) { return mix(c * 12.92, 1.055 * pow(max(c, 0.0), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }

float axisInside(float c, float start, float size, bool wrap) {
  float d = c - start;
  if (wrap) d = mod(d, 1.0);
  if (d < 0.0 || d > size) return 0.0;
  return min(d, size - d);
}
float curveF(float w, float p) {
  w = clamp(w, 0.0, 1.0);
  if (abs(p - 1.0) < 1e-4) return w;
  return w < 0.5 ? 0.5 * pow(2.0 * w, p) : 1.0 - 0.5 * pow(2.0 * (1.0 - w), p);
}
float narrowF(float w, float f) {
  if (f >= 1.0) return w;
  float lo = 0.5 - f * 0.5, hi = 0.5 + f * 0.5;
  return clamp((w - lo) / (hi - lo), 0.0, 1.0);
}

/** How much light the live mask lets through here. */
float liveLight() {
  if (live == 3) return 0.0;
  ivec2 n = textureSize(liveMap, 0);
  vec2 g = clamp(vR - liveShift, 0.0, 1.0) * vec2(n - 1);
  ivec2 i = clamp(ivec2(floor(g)), ivec2(0), n - 2);
  vec2 f = g - vec2(i);
  vec3 a = vec3(0.0);
  for (int q = 0; q < 4; q++) {
    ivec2 o = ivec2(q & 1, q >> 1);
    vec4 t = texelFetch(liveMap, i + o, 0);
    a += vec3(t.xy, 1.0) * t.z * (o.x == 1 ? f.x : 1.0 - f.x) * (o.y == 1 ? f.y : 1.0 - f.y);
  }
  // Where the camera cannot see, nothing was found.
  float found = a.z > 0.01 ? texture(liveTex, a.xy / a.z).r : 0.0;
  return mix(liveFloor, 1.0, live == 1 ? found : 1.0 - found);
}

/** Inner-facing normal of the surface at x (for "can projector k see this point"). */
vec3 innerNormal(vec3 x) {
  if (surfShape == 2) { vec3 a = surfRot * vec3(0.0, 1.0, 0.0); vec3 r = x - surfCenter; r -= a * dot(r, a); return normalize(surfInside ? -r : r); }
  if (surfShape == 3 || surfShape == 4) { vec3 r = normalize(x - surfCenter); return surfInside ? -r : r; }
  if (surfShape == 1) return surfRot * vec3(0.0, 0.0, 1.0);
  if (surfShape == 5) {
    vec3 l = transpose(surfRot) * (x - surfCenter);
    vec3 q = abs(l) / max(surfHalf, vec3(1e-4));
    vec3 n = q.x > q.y && q.x > q.z ? vec3(-sign(l.x), 0.0, 0.0) : (q.y > q.z ? vec3(0.0, -sign(l.y), 0.0) : vec3(0.0, 0.0, -sign(l.z)));
    return surfRot * (surfInside ? n : -n);
  }
  return vec3(0.0);
}

void main() {
  vec3 c;
  float m = 1.0;
  float lift = 0.0;
  if (mode == 3) {
    if (sl.x == 4) { outColor = vec4(slColor, 1.0); return; }
    if (sl.x == 5) {
      // Aiming: a crosshair and ring on a faint grid.
      vec2 p = vR * raster, d = abs(p - slAt);
      float lines = step(min(d.x, d.y), 1.5);
      float ring = step(abs(length(p - slAt) - 26.0), 1.5);
      vec2 g = mod(p, 120.0);
      float grid = (g.x < 1.0 || g.y < 1.0) ? 0.14 : 0.0;
      outColor = vec4(max(vec3(grid), slColor * max(lines, ring)), 1.0);
      return;
    }
    if (sl.x == 6) {
      // Checking: a dot of radius slStripe in the middle of every slAt-sized cell.
      vec2 p = vR * raster, q = p - (floor(p / slAt) + 0.5) * slAt;
      outColor = vec4(vec3(dot(q, q) <= slStripe * slStripe ? 1.0 : 0.0), 1.0);
      return;
    }
    float v = sl.x == 1 ? 1.0 : 0.0;
    if (sl.x == 3) {
      int s = int(floor((sl.y == 0 ? vR.x * raster.x : vR.y * raster.y) / slStripe));
      v = float(((s ^ (s >> 1)) >> sl.z) & 1);
      if (sl.w == 1) v = 1.0 - v;
    }
    outColor = vec4(vec3(v), 1.0);
    return;
  }
  if (mode == 2) {
    outColor = vec4(texture(patternTex, vec2(vR.x, 1.0 - vR.y)).rgb, 1.0);
    return;
  }
  float raw[MAXU];
  float total = 0.0;
  int n = 0;
  float soft = 0.0;
  float inside = 1.0;
  if (mode == 0 && blendMode == 3) {
    // Calibrated: the map gives the content position; edges of the content area stay crisp.
    float u = wrapU ? fract(vP.x) : vP.x;
    c = texture(content, vec2(u, 1.0 - vP.y)).rgb;
    vec2 fw = max(fwidth(vP), vec2(1e-6));
    float ex = wrapU ? 1.0 : clamp(min(vP.x, 1.0 - vP.x) / fw.x + 0.5, 0.0, 1.0);
    float ey = clamp(min(vP.y, 1.0 - vP.y) / fw.y + 0.5, 0.0, 1.0);
    inside = ex * ey;
  } else if (mode == 0) {
    float u = view.x + vP.x * view.z;
    if (wrapU) u = fract(u);
    float v = view.y + vP.y * view.w;
    c = texture(content, vec2(u, 1.0 - v)).rgb;
    vec2 cp = vec2(view.x + vP.x * view.z, v);
    for (int k = 0; k < MAXU; k++) {
      if (k >= unitCount) break;
      vec4 uv = unitViews[k];
      float dx = axisInside(cp.x, uv.x, uv.z, wrapU), dy = axisInside(cp.y, uv.y, uv.w, false);
      float a = dx * dy;
      if (k == ownUnit) a = max(a, 1e-12);
      raw[k] = a;
      total += a;
      if (a > 0.0) n++;
      soft += k == ownUnit ? 1.0 : smoothstep(0.0, 0.004, min(dx, dy));
    }
  } else {
    vec4 pos = texture(positions, vec2(vP.x, 1.0 - vP.y));
    if (pos.a < 0.5) { outColor = vec4(0.0, 0.0, 0.0, 1.0); return; }
    c = texture(content, vec2(vP.x, 1.0 - vP.y)).rgb;
    vec3 x = pos.xyz;
    vec3 nrm = innerNormal(x);
    for (int k = 0; k < MAXU; k++) {
      if (k >= unitCount) break;
      vec4 clip = unitVP[k] * vec4(x, 1.0);
      float a = 0.0;
      float dmin = 0.0;
      if (clip.w > 0.0) {
        vec2 q = clip.xy / clip.w * 0.5 + 0.5;
        bool facing = surfShape == 0 || dot(nrm, unitPos[k] - x) > 0.0;
        if (facing && q.x >= 0.0 && q.x <= 1.0 && q.y >= 0.0 && q.y <= 1.0) {
          float dx = min(q.x, 1.0 - q.x) * unitAspect[k], dy = min(q.y, 1.0 - q.y);
          a = dx * dy;
          dmin = min(dx, dy);
        }
      }
      if (k == ownUnit) a = max(a, 1e-12);
      raw[k] = a;
      total += a;
      if (a > 0.0) n++;
      soft += k == ownUnit ? 1.0 : smoothstep(0.0, 0.01, dmin);
    }
  }
  if (blendMode == 3) {
    m = clamp(vW.x, 0.0, 1.0);
  } else if (blendMode == 1 && n > 1) {
    float s = 0.0, own = 0.0;
    for (int k = 0; k < MAXU; k++) {
      if (k >= unitCount) break;
      if (raw[k] <= 0.0) continue;
      float sh = curveF(narrowF(raw[k] / total, bfeather), bcurve);
      s += sh;
      if (k == ownUnit) own = sh;
    }
    m = s > 0.0 ? own / s : 0.0;
  } else if (blendMode == 2) {
    float l = edges.x > 0.0 ? curveF(clamp(vP.x / edges.x, 0.0, 1.0), bcurve) : 1.0;
    float r = edges.y > 0.0 ? curveF(clamp((1.0 - vP.x) / edges.y, 0.0, 1.0), bcurve) : 1.0;
    float t = edges.z > 0.0 ? curveF(clamp(vP.y / edges.z, 0.0, 1.0), bcurve) : 1.0;
    float b = edges.w > 0.0 ? curveF(clamp((1.0 - vP.y) / edges.w, 0.0, 1.0), bcurve) : 1.0;
    m = l * r * t * b;
  }
  float weight = m;
  // Light weight → pixel gain for this projector's gamma.
  m = m > 0.0 ? pow(m, 1.0 / max(bgamma, 0.1)) : 0.0;
  if (blendMode == 1) lift = blackLift * max(0.0, maxOverlap - soft) * weight;
  if (blendMode == 3) lift = blackLift * vW.y * vW.w * inside;
  vec3 d = toSRGB(max(c, 0.0));
  d = (d - 0.5) * cc.y + 0.5 + cc.x;
  float luma = dot(d, vec3(0.2126, 0.7152, 0.0722));
  d = mix(vec3(luma), d, cc.z);
  d = pow(max(d, 0.0), vec3(1.0 / max(cc.w, 0.05)));
  d *= gain;
  if (blendMode == 3) d *= vW.z;
  d = d * m * inside + lift;
  if (showBlend > 0.5) d = vec3(m);
  if (hasMask) d *= texture(maskTex, vec2(vR.x, 1.0 - vR.y)).r;
  if (live != 0) d *= liveLight();
  outColor = vec4(clamp(d, 0.0, 1.0), 1.0);
}`;

/** Draws one output into a rectangle of the window's canvas. */
export class OutputView {
  mesh: THREE.Mesh;
  material: THREE.RawShaderMaterial;
  scene = new THREE.Scene();
  camera = new THREE.Camera();
  private geoKey = '';
  private maskKey = '';
  private maskCanvas = document.createElement('canvas');
  private maskTex = new THREE.CanvasTexture(this.maskCanvas);
  showBlend = false;
  /** Structured light shown instead of content (calibration), or null. */
  sl: SlPattern | null = null;
  private baseMode = 0;
  /** The live mask this frame, or null. */
  live: LiveMaskView | null = null;
  /** The calibration map in use, if any. */
  map: OutputMap | null = null;

  constructor(public output: Output) {
    this.material = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: VERT, fragmentShader: FRAG, depthTest: false, depthWrite: false,
      uniforms: {
        content: { value: null }, positions: { value: null }, maskTex: { value: this.maskTex }, patternTex: { value: null },
        mode: { value: 0 }, view: { value: new THREE.Vector4(0, 0, 1, 1) }, wrapU: { value: false }, blendMode: { value: 0 },
        sl: { value: new THREE.Vector4(0, 0, 0, 0) }, slAt: { value: new THREE.Vector2() }, slStripe: { value: 8 }, slColor: { value: new THREE.Vector3(1, 1, 1) }, raster: { value: new THREE.Vector2(1920, 1080) },
        unitCount: { value: 0 }, ownUnit: { value: 0 },
        unitViews: { value: Array.from({ length: MAX_UNITS }, () => new THREE.Vector4()) },
        unitVP: { value: Array.from({ length: MAX_UNITS }, () => new THREE.Matrix4()) },
        unitPos: { value: Array.from({ length: MAX_UNITS }, () => new THREE.Vector3()) },
        unitAspect: { value: new Array(MAX_UNITS).fill(1) },
        surfShape: { value: 0 }, surfCenter: { value: new THREE.Vector3() }, surfRot: { value: new THREE.Matrix3() }, surfHalf: { value: new THREE.Vector3(1, 1, 1) }, surfInside: { value: false },
        edges: { value: new THREE.Vector4() }, bcurve: { value: 2 }, bfeather: { value: 1 }, bgamma: { value: 2.2 },
        blackLift: { value: 0 }, maxOverlap: { value: 1 }, hasMask: { value: false },
        live: { value: 0 }, liveTex: { value: null }, liveMap: { value: null }, liveShift: { value: new THREE.Vector2() }, liveFloor: { value: 0 },
        cc: { value: new THREE.Vector4(0, 1, 1, 1) }, gain: { value: new THREE.Vector3(1, 1, 1) }, showBlend: { value: 0 },
      },
    });
    this.mesh = new THREE.Mesh(new THREE.BufferGeometry(), this.material);
    this.mesh.frustumCulled = false;
    this.scene.add(this.mesh);
    this.maskTex.colorSpace = THREE.NoColorSpace;
  }

  /** Updates geometry, blend units, colour and masks from the (effective) installation. */
  configure(o: Output, inst: Installation, wrap: boolean) {
    this.output = o;
    const u = this.material.uniforms;
    u.raster.value.set(o.resolution[0], o.resolution[1]);
    this.map = o.source.type === 'screen' ? calibMap(o) : null;
    if (this.map) this.buildMapGeometry(this.map, o);
    else this.buildGeometry(o);
    this.buildMask(o);
    u.wrapU.value = wrap;
    u.blendMode.value = o.blend.mode === 'auto' ? 1 : o.blend.mode === 'manual' ? 2 : 0;
    u.edges.value.set(...o.blend.edges);
    u.bcurve.value = o.blend.curve || 1;
    u.bfeather.value = o.blend.feather ?? 1;
    u.bgamma.value = o.blend.gamma || 2.2;
    u.cc.value.set(o.color.brightness ?? 0, o.color.contrast ?? 1, o.color.saturation ?? 1, o.color.gamma ?? 1);
    u.gain.value.set(...(o.color.gain ?? [1, 1, 1]));
    u.blackLift.value = o.color.blackLift ?? 0;
    if (o.source.type === 'screen') {
      u.mode.value = 0;
      u.view.value.set(...o.source.view);
      const units = blendUnits(inst.outputs, o).slice(0, MAX_UNITS);
      u.unitCount.value = units.length;
      u.ownUnit.value = Math.max(0, units.findIndex((x) => x.key === unitKey(o)));
      units.forEach((un, i) => u.unitViews.value[i].set(...un.view));
      u.maxOverlap.value = maxOverlap2d(units.map((x) => x.view), wrap);
    } else if (o.source.type === 'surface') {
      u.mode.value = 1;
      const surface = inst.surfaces.find((s) => s.id === (o.source as any).surface);
      const units = projectorUnits(inst, o).slice(0, MAX_UNITS);
      u.unitCount.value = units.length;
      u.ownUnit.value = Math.max(0, units.findIndex((x) => x.key === unitKey(o)));
      units.forEach((un, i) => {
        u.unitVP.value[i].copy(viewProjection(un.projector, un.aspect));
        u.unitPos.value[i].set(...un.projector.position);
        u.unitAspect.value[i] = un.aspect;
      });
      this.setSurface(surface);
      u.maxOverlap.value = Math.max(1, Math.min(units.length, 2));
    } else {
      u.mode.value = 2;
    }
    if (this.map) {
      u.mode.value = 0;
      u.view.value.set(0, 0, 1, 1);
      u.wrapU.value = this.map.wrap;
      u.blendMode.value = 3;
    }
    this.baseMode = u.mode.value;
  }

  /** Geometry of a calibration map: one vertex per node at its raster position, moved by the
   * output's corner pin and grid (fine adjustment on top of the measurement). */
  private buildMapGeometry(m: OutputMap, o: Output) {
    const key = `map:${calibGeneration()}:${m.cols}:${m.rows}:${m.uv[0]}:${m.uv[m.uv.length - 1]}:${JSON.stringify(o.warp)}`;
    if (key === this.geoKey) return;
    this.geoKey = key;
    const N = m.cols * m.rows;
    const pos = new Float32Array(N * 2), ar = new Float32Array(N * 2);
    const h = squareToQuad(o.warp.corners);
    for (let j = 0; j < m.rows; j++)
      for (let i = 0; i < m.cols; i++) {
        const k = (j * m.cols + i) * 2;
        const [rx, ry] = warpPoint(o.warp, h, i / (m.cols - 1), j / (m.rows - 1));
        pos[k] = rx * 2 - 1;
        pos[k + 1] = 1 - ry * 2;
        ar[k] = rx;
        ar[k + 1] = ry;
      }
    const idx: number[] = [];
    for (let j = 0; j < m.rows - 1; j++)
      for (let i = 0; i < m.cols - 1; i++) {
        const a = j * m.cols + i, b = a + 1, c = a + m.cols, d = c + 1;
        idx.push(a, c, b, b, c, d);
      }
    this.setGeometry(pos, Float32Array.from(m.uv), ar, Float32Array.from(m.w), idx);
  }

  private setGeometry(pos: Float32Array, ap: Float32Array, ar: Float32Array, aw: Float32Array, idx: number[]) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 2));
    g.setAttribute('aP', new THREE.BufferAttribute(ap, 2));
    g.setAttribute('aR', new THREE.BufferAttribute(ar, 2));
    g.setAttribute('aW', new THREE.BufferAttribute(aw, 4));
    g.setIndex(idx);
    // Positions are 2D clip coordinates; give three.js a bounding sphere instead of computing one.
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);
    this.mesh.geometry.dispose();
    this.mesh.geometry = g;
  }

  private setSurface(s: Surface | undefined) {
    const u = this.material.uniforms;
    u.surfShape.value = surfaceShapeCode(s);
    if (!s) return;
    u.surfCenter.value.set(...s.position);
    u.surfRot.value.setFromMatrix4(surfaceMatrix(s));
    u.surfHalf.value.set(s.width / 2, s.height / 2, s.depth / 2);
    u.surfInside.value = s.side === 'inside';
  }

  private buildGeometry(o: Output) {
    const key = JSON.stringify([o.warp, o.rotation, o.flipX, o.flipY]);
    if (key === this.geoKey) return;
    this.geoKey = key;
    const h = squareToQuad(o.warp.corners);
    const dense = Math.max(o.warp.grid.cols, o.warp.grid.rows) > 2;
    const sx = dense ? Math.max(64, (o.warp.grid.cols - 1) * 16) : 32, sy = dense ? Math.max(36, (o.warp.grid.rows - 1) * 16) : 18;
    const pos = new Float32Array((sx + 1) * (sy + 1) * 2);
    const ap = new Float32Array(pos.length), ar = new Float32Array(pos.length);
    let k = 0;
    for (let j = 0; j <= sy; j++)
      for (let i = 0; i <= sx; i++) {
        const px = i / sx, py = j / sy;
        const [qx, qy] = orient(o, px, py);
        const [rx, ry] = warpPoint(o.warp, h, qx, qy);
        pos[k] = rx * 2 - 1;
        pos[k + 1] = 1 - ry * 2;
        ap[k] = px;
        ap[k + 1] = py;
        ar[k] = rx;
        ar[k + 1] = ry;
        k += 2;
      }
    const idx: number[] = [];
    for (let j = 0; j < sy; j++)
      for (let i = 0; i < sx; i++) {
        const a = j * (sx + 1) + i, b = a + 1, c = a + sx + 1, d = c + 1;
        idx.push(a, c, b, b, c, d);
      }
    const aw = new Float32Array((pos.length / 2) * 4);
    for (let k = 0; k < aw.length; k += 4) { aw[k] = 1; aw[k + 2] = 1; aw[k + 3] = 1; }
    this.setGeometry(pos, ap, ar, aw, idx);
  }

  /** Masks are polygons in raster space, drawn (feathered) into a small texture. */
  private buildMask(o: Output) {
    const key = JSON.stringify([o.masks, o.resolution]);
    if (key === this.maskKey) return;
    this.maskKey = key;
    const u = this.material.uniforms;
    u.hasMask.value = o.masks.length > 0;
    if (!o.masks.length) return;
    const W = 1024, H = Math.max(16, Math.round((1024 * o.resolution[1]) / o.resolution[0]));
    this.maskCanvas.width = W;
    this.maskCanvas.height = H;
    const ctx = this.maskCanvas.getContext('2d')!;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, W, H);
    const shape = (lc: CanvasRenderingContext2D, m: Mask) => {
      lc.filter = m.feather > 0 ? `blur(${Math.max(0.5, m.feather * W)}px)` : 'none';
      lc.beginPath();
      m.points.forEach(([x, y], i) => (i ? lc.lineTo(x * W, y * H) : lc.moveTo(x * W, y * H)));
      lc.closePath();
      lc.fill();
    };
    const layer = () => {
      const c = document.createElement('canvas');
      c.width = W;
      c.height = H;
      return c;
    };
    // "Keep inside" masks keep what is inside any of them (several objects lit by one projector)…
    const keep = o.masks.filter((m) => m.invert && m.points.length >= 3);
    if (keep.length) {
      const c = layer();
      const lc = c.getContext('2d')!;
      lc.fillStyle = '#000';
      lc.fillRect(0, 0, W, H);
      lc.fillStyle = '#fff';
      for (const m of keep) shape(lc, m);
      ctx.globalCompositeOperation = 'multiply';
      ctx.drawImage(c, 0, 0);
      ctx.globalCompositeOperation = 'source-over';
    }
    // … and the others black out what is inside them.
    for (const m of o.masks) {
      if (m.invert || m.points.length < 3) continue;
      const c = layer();
      const lc = c.getContext('2d')!;
      lc.fillStyle = '#fff';
      lc.fillRect(0, 0, W, H);
      lc.fillStyle = '#000';
      shape(lc, m);
      ctx.globalCompositeOperation = 'multiply';
      ctx.drawImage(c, 0, 0);
      ctx.globalCompositeOperation = 'source-over';
    }
    this.maskTex.needsUpdate = true;
  }

  render(renderer: THREE.WebGLRenderer, x: number, y: number, w: number, h: number, canvasH: number, content: THREE.Texture | null, positions?: THREE.Texture | null, pattern?: THREE.Texture | null) {
    const u = this.material.uniforms;
    u.content.value = content;
    u.positions.value = positions ?? null;
    u.patternTex.value = pattern ?? null;
    const sl = this.sl;
    u.mode.value = sl ? 3 : pattern ? 2 : this.baseMode;
    if (sl) {
      const kinds = { white: 1, black: 2, gray: 3, color: 4, cross: 5, dots: 6 } as const;
      u.sl.value.set(kinds[sl.kind], sl.axis ?? 0, sl.bit ?? 0, sl.inv ? 1 : 0);
      u.slAt.value.set(...(sl.kind === 'dots' ? sl.spacing ?? [64, 64] : sl.at ?? [0, 0]));
      u.slStripe.value = sl.kind === 'dots' ? sl.radius ?? 6 : sl.stripe ?? 8;
      u.slColor.value.set(...(sl.color ?? [1, 1, 1]));
    }
    const lm = this.live;
    u.live.value = !lm ? 0 : lm.ok ? (lm.settings.light === 'found' ? 1 : 2) : lm.settings.lost === 'none' ? 3 : 0;
    if (lm) {
      u.liveTex.value = lm.tex;
      u.liveMap.value = lm.map;
      u.liveShift.value.set(...lm.settings.shift);
      u.liveFloor.value = lm.settings.floor;
    }
    u.showBlend.value = this.showBlend ? 1 : 0;
    const gy = canvasH - (y + h);
    renderer.setViewport(x, gy, w, h);
    renderer.setScissor(x, gy, w, h);
    renderer.setScissorTest(true);
    renderer.render(this.scene, this.camera);
    renderer.setScissorTest(false);
  }

  dispose() {
    this.mesh.geometry.dispose();
    this.material.dispose();
    this.maskTex.dispose();
  }
}

/** Projectors lighting the same surface and blend group (stacks count once). */
export function projectorUnits(inst: Installation, self: Output): { key: string; projector: any; aspect: number }[] {
  if (self.source.type !== 'surface') return [];
  const sid = self.source.surface;
  const out = new Map<string, { key: string; projector: any; aspect: number }>();
  for (const o of inst.outputs) {
    if (o.source.type !== 'surface' || o.source.surface !== sid || o.blend.mode !== 'auto') continue;
    if ((o.blend.group || '') !== (self.blend.group || '')) continue;
    const key = unitKey(o);
    if (!out.has(key)) out.set(key, { key, projector: o.source.projector, aspect: o.resolution[0] / o.resolution[1] });
  }
  return [...out.values()];
}

/** Largest number of views overlapping anywhere (sampled), for black-level lift. */
export function maxOverlap2d(views: [number, number, number, number][], wrap: boolean): number {
  let best = 1;
  for (let i = 0; i <= 64; i++)
    for (let j = 0; j <= 16; j++) {
      const u = i / 64, v = j / 16;
      let n = 0;
      for (const vw of views) if (coverage(vw, u, v, wrap) > 0) n++;
      best = Math.max(best, n);
    }
  return best;
}
