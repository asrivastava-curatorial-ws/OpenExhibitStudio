// POPs — points on the graphics card. Each operator works on whole sets of points at once: position
// (xyz, and w = alive), colour (rgba) and velocity (xyz, and w = age in seconds) are kept in float
// textures, one texel per point, and every operator is one shader pass writing all three. Millions
// of particles, flocks, trails and point clouds stay on the GPU; a Geometry COMP draws them as dots,
// soft sprites, lines or copies of a SOP, and POP to SOP / POP to CHOP bring results back.

import * as THREE from 'three';
import { defineOp, P, type CookCtx, type CookResult, type NParam } from './types';
import { r } from './tops';
import { pass } from '../live/gl';
import type { OpState } from './runtime';

export interface Points {
  count: number;
  /** Texture size (count ≤ w × h). */
  w: number;
  h: number;
  P: THREE.Texture;
  Cd: THREE.Texture;
  V: THREE.Texture;
  /** Points form strips of this many points (trails): drawn as lines. */
  strip?: number;
}

const num = (v: unknown, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);
const v3 = (a: unknown, d: [number, number, number]): [number, number, number] => (Array.isArray(a) ? [num(a[0]), num(a[1]), num(a[2])] : d);

export function texSize(count: number): [number, number] {
  const w = Math.min(Math.max(1, count), 1024);
  return [w, Math.max(1, Math.ceil(Math.max(1, count) / w))];
}

function floatType(ctx: CookCtx): THREE.TextureDataType {
  const rr = r(ctx);
  return rr?.extensions?.has?.('EXT_color_buffer_float') ? THREE.FloatType : THREE.HalfFloatType;
}

/** A three-texture render target (position, colour, velocity) kept in state under `key`. */
function mrt(st: OpState, key: string, w: number, h: number, type: THREE.TextureDataType): THREE.WebGLRenderTarget {
  let t = st.data[key] as THREE.WebGLRenderTarget | undefined;
  if (!t || t.width !== w || t.height !== h || t.texture.type !== type) {
    t?.dispose();
    t = new THREE.WebGLRenderTarget(w, h, { count: 3, type, depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, generateMipmaps: false });
    st.data[key] = t;
  }
  return t;
}

/** Points made on the CPU: `fill` writes position, colour and velocity of point i. */
function cpuPoints(st: OpState, count: number, fill: (i: number, p: Float32Array, c: Float32Array, v: Float32Array, o: number) => void): Points {
  const [w, h] = texSize(count);
  const n = w * h * 4;
  let tex = st.data.cpu as { P: THREE.DataTexture; Cd: THREE.DataTexture; V: THREE.DataTexture } | undefined;
  if (!tex || tex.P.image.width !== w || tex.P.image.height !== h) {
    tex?.P.dispose(); tex?.Cd.dispose(); tex?.V.dispose();
    const make = () => { const t = new THREE.DataTexture(new Float32Array(n), w, h, THREE.RGBAFormat, THREE.FloatType); t.minFilter = t.magFilter = THREE.NearestFilter; return t; };
    tex = st.data.cpu = { P: make(), Cd: make(), V: make() };
  }
  const p = tex.P.image.data as Float32Array, c = tex.Cd.image.data as Float32Array, v = tex.V.image.data as Float32Array;
  p.fill(0); c.fill(0); v.fill(0);
  for (let i = 0; i < count; i++) {
    c[i * 4] = c[i * 4 + 1] = c[i * 4 + 2] = c[i * 4 + 3] = 1;
    p[i * 4 + 3] = 1;
    fill(i, p, c, v, i * 4);
  }
  tex.P.needsUpdate = tex.Cd.needsUpdate = tex.V.needsUpdate = true;
  return { count, w, h, P: tex.P, Cd: tex.Cd, V: tex.V };
}

// ---------------------------------------------------------------- the pass every GPU POP runs

export const POP_GLSL = `precision highp float; precision highp int; precision highp sampler2D;
uniform sampler2D iP; uniform sampler2D iCd; uniform sampler2D iV; uniform vec2 inSize; uniform float inCount;
uniform vec2 size; uniform float count; uniform float time; uniform float dt; uniform float frame;
layout(location = 0) out vec4 oP; layout(location = 1) out vec4 oCd; layout(location = 2) out vec4 oV;
float hash1(float n) { return fract(sin(n * 12.9898 + 78.233) * 43758.5453); }
vec3 hash3v(float n) { return vec3(hash1(n), hash1(n + 17.13), hash1(n + 31.71)); }
float hashp(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float noise3(vec3 x) { vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hashp(i), hashp(i + vec3(1, 0, 0)), f.x), mix(hashp(i + vec3(0, 1, 0)), hashp(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(hashp(i + vec3(0, 0, 1)), hashp(i + vec3(1, 0, 1)), f.x), mix(hashp(i + vec3(0, 1, 1)), hashp(i + vec3(1, 1, 1)), f.x), f.y), f.z); }
vec3 noise33(vec3 p) { return vec3(noise3(p), noise3(p + vec3(31.4, 17.2, 7.7)), noise3(p + vec3(-11.3, 43.1, 23.9))) * 2.0 - 1.0; }
vec3 curl(vec3 p) { float e = 0.05; vec3 a = noise33(p + vec3(0, e, 0)) - noise33(p - vec3(0, e, 0)), b = noise33(p + vec3(0, 0, e)) - noise33(p - vec3(0, 0, e)), c = noise33(p + vec3(e, 0, 0)) - noise33(p - vec3(e, 0, 0));
  return vec3(a.z - b.y, b.x - c.z, c.y - a.x) / (2.0 * e); }
ivec2 at(float id, vec2 s) { return ivec2(int(mod(id, s.x)), int(floor(id / s.x))); }
vec4 inP(float id) { return texelFetch(iP, at(id, inSize), 0); }
vec4 inCd(float id) { return texelFetch(iCd, at(id, inSize), 0); }
vec4 inV(float id) { return texelFetch(iV, at(id, inSize), 0); }
`;
const POP_VERT = 'in vec3 position; void main(){ gl_Position = vec4(position.xy, 0.0, 1.0); }';

/** The fragment shader of a POP: declarations, then the body that changes P, Cd and V of point `id`. */
export function popSource(body: string, decls = ''): string {
  return `${POP_GLSL}${decls}
void main() {
  ivec2 ij = ivec2(gl_FragCoord.xy);
  float id = float(ij.y) * size.x + float(ij.x);
  vec4 P = vec4(0.0), Cd = vec4(0.0), V = vec4(0.0);
  if (id < inCount) { P = inP(id); Cd = inCd(id); V = inV(id); }
  if (id >= count) { oP = vec4(0.0); oCd = vec4(0.0); oV = vec4(0.0); return; }
  ${body}
  oP = P; oCd = Cd; oV = V;
}`;
}

/** Shader sources of the GPU POPs, for checking that they compile. */
export const POP_SOURCES: { type: string; source: string }[] = [];

function popMaterial(st: OpState, key: string, body: string, decls: string, extra: Record<string, THREE.IUniform>): THREE.RawShaderMaterial {
  const sig = `${body}\n${decls}`;
  let m = st.data[`mat:${key}`] as THREE.RawShaderMaterial | undefined;
  if (!m || m.userData.sig !== sig) {
    m?.dispose();
    m = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: POP_VERT, fragmentShader: popSource(body, decls), depthTest: false, depthWrite: false,
      uniforms: { iP: { value: null }, iCd: { value: null }, iV: { value: null }, inSize: { value: new THREE.Vector2(1, 1) }, inCount: { value: 0 }, size: { value: new THREE.Vector2(1, 1) }, count: { value: 0 }, time: { value: 0 }, dt: { value: 0 }, frame: { value: 0 }, ...extra },
    });
    m.userData.sig = sig;
    m.userData.checked = false;
    st.data[`mat:${key}`] = m;
  }
  return m;
}

/** Runs a POP pass from `inp` (or none) into a target and returns the points it made. */
export function runPop(ctx: CookCtx, inp: Points | null, body: string, decls = '', set: (u: Record<string, THREE.IUniform>) => void = () => {}, out?: { count: number; key?: string; target?: THREE.WebGLRenderTarget; strip?: number }): Points {
  const count = out?.count ?? inp?.count ?? 0;
  const [w, h] = out?.target ? [out.target.width, out.target.height] : texSize(count);
  const m = popMaterial(ctx.state, out?.key ?? 'main', body, decls, {});
  const u = m.uniforms;
  u.iP.value = inp?.P ?? null; u.iCd.value = inp?.Cd ?? null; u.iV.value = inp?.V ?? null;
  (u.inSize.value as THREE.Vector2).set(inp?.w ?? 1, inp?.h ?? 1);
  u.inCount.value = inp?.count ?? 0;
  (u.size.value as THREE.Vector2).set(w, h);
  u.count.value = count;
  u.time.value = ctx.time; u.dt.value = Math.min(0.1, ctx.dt); u.frame.value = ctx.frame;
  set(u);
  const t = out?.target ?? mrt(ctx.state, out?.key ?? 'out', w, h, floatType(ctx));
  const rr = r(ctx);
  pass.run(rr, m, t);
  if (!m.userData.checked) {
    m.userData.checked = true;
    const diag = (rr.properties.get(m) as any)?.currentProgram?.diagnostics;
    if (diag && !diag.runnable) throw new Error(String(diag.fragmentShader?.log || diag.programLog || 'shader does not compile').slice(0, 400));
  }
  return { count, w, h, P: t.textures[0], Cd: t.textures[1], V: t.textures[2], strip: out?.strip ?? inp?.strip };
}

/** Declares uniforms and keeps them set from parameters each frame. */
function uniformsFrom(m: Record<string, THREE.IUniform>, vals: Record<string, number | number[] | THREE.Texture | null>) {
  for (const [k, v] of Object.entries(vals)) {
    if (!m[k]) m[k] = { value: Array.isArray(v) ? (v.length === 2 ? new THREE.Vector2() : v.length === 3 ? new THREE.Vector3() : new THREE.Vector4()) : v instanceof THREE.Texture || v === null ? null : 0 };
    if (Array.isArray(v)) (m[k].value as THREE.Vector3).fromArray(v);
    else m[k].value = v;
  }
}

/** A POP that runs one GLSL body over its input's points (parameters become uniforms u_<key>). */
function gpuPop(spec: { type: string; label: string; group: string; help: string; params: NParam[]; body: string; decls?: string; inputs?: [number, number] }) {
  const decls = (spec.decls ?? '') + spec.params.map((p) => (p.kind === 'xyz' || p.kind === 'color' ? `uniform vec3 u_${p.key};` : p.kind === 'xy' ? `uniform vec2 u_${p.key};` : p.kind === 'op' || p.kind === 'text' || p.kind === 'code' ? '' : `uniform float u_${p.key};`)).join('\n');
  POP_SOURCES.push({ type: spec.type, source: popSource(spec.body, decls) });
  defineOp({
    type: spec.type, family: 'POP', label: spec.label, group: spec.group, inputs: spec.inputs ?? [1, 1], help: spec.help, params: spec.params,
    cook(ctx) {
      const inp = ctx.inputs[0]?.pts;
      if (!inp) return { pts: null };
      return { pts: runPop(ctx, inp, spec.body, decls, (u) => {
        const vals: Record<string, number | number[]> = {};
        for (const p of spec.params) {
          if (p.kind === 'op' || p.kind === 'text' || p.kind === 'code') continue;
          const v = ctx.p[p.key];
          vals[`u_${p.key}`] = p.kind === 'color' ? new THREE.Color(String(v)).toArray() : Array.isArray(v) ? v.map(Number) : p.kind === 'bool' ? (v ? 1 : 0) : p.kind === 'menu' ? Math.max(0, (p.options ?? []).findIndex(([k]) => k === v)) : num(v);
        }
        uniformsFrom(u, vals);
      }) };
    },
  });
}

// ---------------------------------------------------------------- generators

defineOp({
  type: 'pointgen', family: 'POP', label: 'Point Generator', group: 'Generators', inputs: [0, 0],
  help: 'Points in a shape: a grid, a random box, on or in a sphere, a disc, a line or a spiral; coloured by order, at random or in one colour.',
  params: [P.m('shape', 'Shape', [['grid', 'Grid'], ['box', 'Random in a box'], ['sphere', 'On a sphere'], ['ball', 'In a sphere'], ['disc', 'Disc'], ['line', 'Line'], ['spiral', 'Spiral']]),
    P.i('count', 'Points', 10000, 1, 4000000), P.xyz('size', 'Size', [2, 2, 2]), P.i('seed', 'Seed', 1, 0, 99999), P.m('color', 'Colour', [['white', 'White'], ['order', 'By order (rainbow)'], ['random', 'Random'], ['height', 'By height']]), P.f('alpha', 'Alpha', 1)],
  cook(ctx) {
    const n = Math.max(1, Math.round(num(ctx.p.count, 10000)));
    const st = ctx.state;
    const sig = JSON.stringify(ctx.p);
    if (st.data.sig === sig && st.data.pts) return { pts: st.data.pts };
    st.data.sig = sig;
    const [sx, sy, sz] = v3(ctx.p.size, [2, 2, 2]);
    let s = Math.round(num(ctx.p.seed, 1)) * 7919 + 1;
    const rnd = () => ((s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff) / 0x7fffffff);
    const side = Math.ceil(Math.cbrt(n)), golden = Math.PI * (3 - Math.sqrt(5));
    const hsv = (h: number): [number, number, number] => { const c = new THREE.Color().setHSL(h % 1, 0.75, 0.55); return [c.r, c.g, c.b]; };
    st.data.pts = cpuPoints(st, n, (i, p, c, _v, o) => {
      let x = 0, y = 0, z = 0;
      switch (ctx.p.shape) {
        case 'grid': { x = ((i % side) / Math.max(1, side - 1) - 0.5) * sx; y = ((Math.floor(i / side) % side) / Math.max(1, side - 1) - 0.5) * sy; z = (Math.floor(i / (side * side)) / Math.max(1, side - 1) - 0.5) * sz; break; }
        case 'box': x = (rnd() - 0.5) * sx; y = (rnd() - 0.5) * sy; z = (rnd() - 0.5) * sz; break;
        case 'sphere': case 'ball': {
          const t = n > 1 ? i / (n - 1) : 0.5, yy = 1 - 2 * t, rr = Math.sqrt(Math.max(0, 1 - yy * yy)), th = golden * i;
          const k = ctx.p.shape === 'ball' ? Math.cbrt(rnd()) : 1;
          if (ctx.p.shape === 'ball') { const u = rnd() * 2 - 1, a = rnd() * Math.PI * 2, q = Math.sqrt(1 - u * u); x = q * Math.cos(a) * k; y = u * k; z = q * Math.sin(a) * k; }
          else { x = Math.cos(th) * rr; y = yy; z = Math.sin(th) * rr; }
          x *= sx / 2; y *= sy / 2; z *= sz / 2;
          break;
        }
        case 'disc': { const a = rnd() * Math.PI * 2, q = Math.sqrt(rnd()); x = Math.cos(a) * q * sx / 2; z = Math.sin(a) * q * sz / 2; break; }
        case 'line': x = (n > 1 ? i / (n - 1) - 0.5 : 0) * sx; break;
        case 'spiral': { const t = i / Math.max(1, n - 1), a = t * Math.PI * 2 * 8; x = Math.cos(a) * t * sx / 2; z = Math.sin(a) * t * sz / 2; y = (t - 0.5) * sy; break; }
      }
      p[o] = x; p[o + 1] = y; p[o + 2] = z;
      const col: [number, number, number] = ctx.p.color === 'order' ? hsv(i / n) : ctx.p.color === 'random' ? hsv(rnd()) : ctx.p.color === 'height' ? hsv(0.66 - 0.66 * (y / Math.max(1e-6, sy) + 0.5)) : [1, 1, 1];
      c[o] = col[0]; c[o + 1] = col[1]; c[o + 2] = col[2]; c[o + 3] = num(ctx.p.alpha, 1);
    });
    return { pts: st.data.pts };
  },
});

defineOp({
  type: 'soptopop', family: 'POP', label: 'SOP to POP', group: 'Generators', inputs: [0, 0], help: 'The points of a SOP (a model, a scatter, a grid) as POP points, with its colours and normals (normals become velocity).',
  params: [P.op('sop', 'SOP', 'SOP'), P.b('normals', 'Normals as velocity', true)],
  cook(ctx) {
    const o = ctx.p.sop ? ctx.rt.resolve(String(ctx.p.sop), ctx.op.id) : undefined;
    const g = o ? ctx.rt.cook(o.id)?.geo : null;
    if (!g) return { pts: null };
    const pos = g.attributes.position as THREE.BufferAttribute, col = g.attributes.color as THREE.BufferAttribute | undefined, nor = g.attributes.normal as THREE.BufferAttribute | undefined;
    const sig = `${g.uuid}:${pos.version}:${pos.count}:${ctx.p.normals}`;
    if (ctx.state.data.sig === sig && ctx.state.data.pts) return { pts: ctx.state.data.pts };
    ctx.state.data.sig = sig;
    ctx.state.data.pts = cpuPoints(ctx.state, pos.count, (i, p, c, v, k) => {
      p[k] = pos.getX(i); p[k + 1] = pos.getY(i); p[k + 2] = pos.getZ(i);
      if (col) { c[k] = col.getX(i); c[k + 1] = col.getY(i); c[k + 2] = col.getZ(i); }
      if (nor && ctx.p.normals) { v[k] = nor.getX(i); v[k + 1] = nor.getY(i); v[k + 2] = nor.getZ(i); }
    });
    return { pts: ctx.state.data.pts };
  },
});

defineOp({
  type: 'choptopop', family: 'POP', label: 'CHOP to POP', group: 'Generators', inputs: [0, 0], help: 'Points from a CHOP\'s channels: tx, ty, tz (one point per sample), and r, g, b, a for colours.',
  params: [P.op('chop', 'CHOP', 'CHOP'), P.t('x', 'X from', 'tx'), P.t('y', 'Y from', 'ty'), P.t('z', 'Z from', 'tz')],
  cook(ctx) {
    const o = ctx.p.chop ? ctx.rt.resolve(String(ctx.p.chop), ctx.op.id) : undefined;
    const c = o ? ctx.rt.cook(o.id)?.chans : null;
    if (!c) return { pts: null };
    const get = (n: string) => c.values[c.names.indexOf(n)];
    const x = get(String(ctx.p.x)), y = get(String(ctx.p.y)), z = get(String(ctx.p.z)), cr = get('r'), cg = get('g'), cb = get('b'), ca = get('a');
    const n = Math.max(x?.length ?? 0, y?.length ?? 0, z?.length ?? 0);
    if (!n) return { pts: null };
    return { pts: cpuPoints(ctx.state, n, (i, p, col, _v, k) => {
      p[k] = x?.[i] ?? 0; p[k + 1] = y?.[i] ?? 0; p[k + 2] = z?.[i] ?? 0;
      if (cr) col[k] = cr[i]; if (cg) col[k + 1] = cg[i]; if (cb) col[k + 2] = cb[i]; if (ca) col[k + 3] = ca[i];
    }) };
  },
});

const TOP_DECL = 'uniform sampler2D img; uniform float imgFlip; uniform vec2 grid; uniform vec2 extent; uniform float depth; uniform float cut; uniform float up;';
POP_SOURCES.push({ type: 'toptopop', source: popSource('', TOP_DECL) });
defineOp({
  type: 'toptopop', family: 'POP', label: 'TOP to POP', group: 'Generators', inputs: [0, 0], help: 'A point for every pixel of a grid over a TOP, in the pixel\'s colour, lifted by its brightness (pictures and video as 3D point clouds).',
  params: [P.op('top', 'TOP', 'TOP'), P.i('across', 'Points across', 256, 1, 4096), P.i('down', 'Points down', 144, 1, 4096), P.xy('size', 'Size', [3.2, 1.8]), P.f('depth', 'Lift by brightness', 0.3, -10, 10), P.f('cut', 'Leave out darker than', 0, 0, 1), P.m('axis', 'Lift towards', [['z', 'The viewer (z)'], ['y', 'Up (y), lying flat']])],
  cook(ctx) {
    const o = ctx.p.top ? ctx.rt.resolve(String(ctx.p.top), ctx.op.id) : undefined;
    const res = o ? ctx.rt.cook(o.id) : null;
    if (!res?.tex) return { pts: null };
    const nx = Math.round(num(ctx.p.across, 256)), ny = Math.round(num(ctx.p.down, 144));
    const body = `vec2 g = vec2(mod(id, grid.x), floor(id / grid.x)); vec2 uv = (g + 0.5) / grid; vec4 c = texture(img, vec2(uv.x, imgFlip > 0.5 ? 1.0 - uv.y : uv.y));
      float l = dot(c.rgb, vec3(0.2126, 0.7152, 0.0722)); vec2 xy = (uv - 0.5) * extent;
      P = up > 0.5 ? vec4(xy.x, l * depth, -xy.y, l >= cut ? 1.0 : 0.0) : vec4(xy, l * depth, l >= cut ? 1.0 : 0.0); Cd = vec4(c.rgb, 1.0); V = vec4(0.0);`;
    return { pts: runPop(ctx, null, body, TOP_DECL, (u) => uniformsFrom(u, { img: res.tex!, imgFlip: res.flip ? 1 : 0, grid: [nx, ny], extent: (ctx.p.size as number[]) ?? [3.2, 1.8], depth: num(ctx.p.depth, 0.3), cut: num(ctx.p.cut), up: ctx.p.axis === 'y' ? 1 : 0 }), { count: nx * ny }) };
  },
});

// ---------------------------------------------------------------- filters

gpuPop({ type: 'noisepop', label: 'Noise', group: 'Filters', help: 'Moves points by smooth 3D noise (or along a swirling curl-noise flow), changing over time.',
  params: [P.m('mode', 'Moves', [['offset', 'By noise'], ['curl', 'Along curl noise (swirls)']]), P.xyz('amp', 'Amount', [0.2, 0.2, 0.2]), P.f('freq', 'Frequency', 1, 0.001, 100), P.f('speed', 'Speed', 0.3, 0, 20)],
  body: 'vec3 q = P.xyz * u_freq + vec3(0.0, 0.0, time * u_speed); P.xyz += (u_mode > 0.5 ? curl(q) : noise33(q)) * u_amp;' });

gpuPop({ type: 'transformpop', label: 'Transform', group: 'Filters', help: 'Moves, turns and scales the points (around a pivot).',
  params: [P.xyz('t', 'Move', [0, 0, 0]), P.xyz('r', 'Turn (degrees)', [0, 0, 0]), P.xyz('s', 'Scale', [1, 1, 1]), P.xyz('pivot', 'Pivot', [0, 0, 0])],
  decls: `mat3 rotm(vec3 a) { a = radians(a); float cx = cos(a.x), sx = sin(a.x), cy = cos(a.y), sy = sin(a.y), cz = cos(a.z), sz = sin(a.z);
    return mat3(cy * cz, cy * sz, -sy, sx * sy * cz - cx * sz, sx * sy * sz + cx * cz, sx * cy, cx * sy * cz + sx * sz, cx * sy * sz - sx * cz, cx * cy); }\n`,
  body: 'mat3 R = rotm(u_r); P.xyz = R * ((P.xyz - u_pivot) * u_s) + u_pivot + u_t; V.xyz = R * (V.xyz * u_s);' });

gpuPop({ type: 'randompop', label: 'Random', group: 'Filters', help: 'Jitters each point\'s position and colour by a repeatable random amount.',
  params: [P.xyz('amp', 'Position jitter', [0.05, 0.05, 0.05]), P.f('color', 'Colour jitter', 0, 0, 1), P.f('seed', 'Seed', 1, 0, 9999)],
  body: 'vec3 r = hash3v(id * 1.7 + u_seed * 13.1) * 2.0 - 1.0; P.xyz += r * u_amp; Cd.rgb = clamp(Cd.rgb + (hash3v(id * 3.1 + u_seed) - 0.5) * u_color, 0.0, 1.0);' });

gpuPop({ type: 'colorpop', label: 'Colour', group: 'Filters', help: 'Colours points by their order, height, speed or age (a ramp between two colours, or a rainbow), and sets their alpha.',
  params: [P.m('by', 'By', [['order', 'Order'], ['height', 'Height'], ['speed', 'Speed'], ['age', 'Age'], ['random', 'Random'], ['solid', 'One colour']]), P.m('ramp', 'Colours', [['two', 'From → To'], ['rainbow', 'Rainbow']]),
    P.c('from', 'From', '#3355ff'), P.c('to', 'To', '#ff3355'), P.xy('range', 'Range (height, speed, age)', [0, 1]), P.f('alpha', 'Alpha', 1), P.b('keep', 'Multiply the existing colour', false)],
  decls: 'vec3 rainbow(float t) { return clamp(abs(mod(t * 6.0 + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0, 0.0, 1.0); }\n',
  body: `int b = int(u_by + 0.5); float t = b == 0 ? id / max(1.0, count - 1.0) : b == 1 ? P.y : b == 2 ? length(V.xyz) : b == 3 ? V.w : b == 4 ? hash1(id * 0.731) : 0.0;
    if (b >= 1 && b <= 3) t = (t - u_range.x) / max(1e-6, u_range.y - u_range.x); t = clamp(t, 0.0, 1.0);
    vec3 c = u_ramp > 0.5 ? rainbow(t * 0.85) : mix(u_from, u_to, t); if (b == 5) c = u_from;
    Cd = vec4(u_keep > 0.5 ? Cd.rgb * c : c, u_alpha);` });

gpuPop({ type: 'limitpop', label: 'Limit', group: 'Filters', help: 'Keeps points inside a box: wrapping to the other side, bouncing off the walls, stopping at them, or dying outside.',
  params: [P.xyz('min', 'Box from', [-2, -2, -2]), P.xyz('max', 'Box to', [2, 2, 2]), P.m('mode', 'At the walls', [['wrap', 'Wrap round'], ['bounce', 'Bounce'], ['clamp', 'Stop'], ['kill', 'Die']]), P.f('bounce', 'Bounciness', 0.8)],
  body: `int m = int(u_mode + 0.5); vec3 lo = u_min, hi = u_max, sz = max(hi - lo, vec3(1e-6));
    if (m == 0) P.xyz = lo + mod(P.xyz - lo, sz);
    else if (m == 1) { for (int k = 0; k < 3; k++) { if (P[k] < lo[k]) { P[k] = 2.0 * lo[k] - P[k]; V[k] = abs(V[k]) * u_bounce; } if (P[k] > hi[k]) { P[k] = 2.0 * hi[k] - P[k]; V[k] = -abs(V[k]) * u_bounce; } } }
    else if (m == 2) P.xyz = clamp(P.xyz, lo, hi);
    else if (any(lessThan(P.xyz, lo)) || any(greaterThan(P.xyz, hi))) P.w = 0.0;` });

const LOOKUP_DECL = 'uniform sampler2D img; uniform float imgFlip; uniform vec3 u_lo; uniform vec3 u_hi; uniform float u_mode; uniform float u_plane;';
POP_SOURCES.push({ type: 'lookuptexpop', source: popSource('', LOOKUP_DECL) });
defineOp({
  type: 'lookuptexpop', family: 'POP', label: 'Lookup Texture', group: 'Filters', inputs: [1, 1], help: 'Colours each point from a TOP at its position (projected along an axis across a box): video on a point cloud, or pictures as colour fields.',
  params: [P.op('top', 'TOP', 'TOP'), P.m('plane', 'Seen from', [['z', 'The front (x, y)'], ['y', 'Above (x, z)'], ['x', 'The side (z, y)']]), P.xyz('lo', 'Box from', [-1.6, -0.9, -1]), P.xyz('hi', 'Box to', [1.6, 0.9, 1]), P.m('mode', 'Colour', [['replace', 'Replace'], ['multiply', 'Multiply']])],
  cook(ctx) {
    const inp = ctx.inputs[0]?.pts;
    const o = ctx.p.top ? ctx.rt.resolve(String(ctx.p.top), ctx.op.id) : undefined;
    const res = o ? ctx.rt.cook(o.id) : null;
    if (!inp) return { pts: null };
    if (!res?.tex) return { pts: inp };
    const body = `int pl = int(u_plane + 0.5); vec3 q = (P.xyz - u_lo) / max(u_hi - u_lo, vec3(1e-6)); vec2 uv = pl == 0 ? q.xy : pl == 1 ? vec2(q.x, 1.0 - q.z) : vec2(1.0 - q.z, q.y);
      vec4 c = texture(img, vec2(uv.x, imgFlip > 0.5 ? 1.0 - uv.y : uv.y)); Cd = u_mode > 0.5 ? Cd * c : vec4(c.rgb, Cd.a);`;
    return { pts: runPop(ctx, inp, body, LOOKUP_DECL, (u) => uniformsFrom(u, { img: res.tex!, imgFlip: res.flip ? 1 : 0, u_lo: v3(ctx.p.lo, [-1, -1, -1]), u_hi: v3(ctx.p.hi, [1, 1, 1]), u_mode: ctx.p.mode === 'multiply' ? 1 : 0, u_plane: ctx.p.plane === 'y' ? 1 : ctx.p.plane === 'x' ? 2 : 0 })) };
  },
});

const GLSL_DEFAULT = `// Change P (position, w = alive), Cd (colour) and V (velocity, w = age) of point id.
// Also: count, time, dt, u1–u4, noise3(), noise33(), curl(), hash1(), and the second input: in2P(id), in2Cd(id).
P.y += sin(P.x * 3.0 + time * 2.0) * 0.1 * u1;
Cd.rgb = 0.5 + 0.5 * cos(vec3(0.0, 2.0, 4.0) + P.x + time);`;
const GLSL_DECL = 'uniform float u1; uniform float u2; uniform float u3; uniform float u4; uniform sampler2D i2P; uniform sampler2D i2Cd; uniform vec2 in2Size; uniform float in2Count;\nvec4 in2P(float id) { return texelFetch(i2P, at(mod(id, max(in2Count, 1.0)), in2Size), 0); } vec4 in2Cd(float id) { return texelFetch(i2Cd, at(mod(id, max(in2Count, 1.0)), in2Size), 0); }\n';
POP_SOURCES.push({ type: 'glslpop', source: popSource(GLSL_DEFAULT, GLSL_DECL) });
defineOp({
  type: 'glslpop', family: 'POP', label: 'GLSL', group: 'Filters', inputs: [1, 2], help: 'Your own GLSL run on every point: change its position, colour and velocity (a second input\'s points can be read too).',
  params: [P.code('code', 'Code', GLSL_DEFAULT), P.f('u1', 'u1', 1, -10, 10), P.f('u2', 'u2', 0, -10, 10), P.f('u3', 'u3', 0, -10, 10), P.f('u4', 'u4', 0, -10, 10)],
  cook(ctx) {
    const inp = ctx.inputs[0]?.pts;
    if (!inp) return { pts: null };
    const b = ctx.inputs[1]?.pts;
    return { pts: runPop(ctx, inp, String(ctx.p.code ?? ''), GLSL_DECL, (u) => uniformsFrom(u, { u1: num(ctx.p.u1), u2: num(ctx.p.u2), u3: num(ctx.p.u3), u4: num(ctx.p.u4), i2P: b?.P ?? null, i2Cd: b?.Cd ?? null, in2Size: [b?.w ?? 1, b?.h ?? 1], in2Count: b?.count ?? 0 })) };
  },
});

// ---------------------------------------------------------------- simulations

const PART_DECL = `uniform sampler2D sP; uniform sampler2D sCd; uniform sampler2D sV; uniform vec2 sSize; uniform float sCount;
uniform float head; uniform float born; uniform float life; uniform float lifeVar; uniform vec3 vel; uniform float speedVar; uniform float useNormal; uniform vec3 gravity; uniform float drag;
uniform float turb; uniform float turbFreq; uniform vec3 attract; uniform float attractK; uniform float vortex; uniform float floorY; uniform float floorOn; uniform vec4 c0; uniform vec4 c1; uniform float reset;
vec4 src(sampler2D t, float i) { return texelFetch(t, at(i, sSize), 0); }
`;
const PART_BODY = `
  vec4 P0 = texelFetch(iP, ij, 0), V0 = texelFetch(iV, ij, 0);
  if (reset > 0.5) { P0 = vec4(0.0); V0 = vec4(0.0); }
  float k = mod(id - head + count, count);
  float myLife = life * (1.0 + lifeVar * (hash1(id * 1.31) * 2.0 - 1.0));
  if (k < born && sCount > 0.0) {
    float si = floor(hash1(id * 7.13 + time * 3.7) * sCount);
    vec4 sp = src(sP, si), sv = src(sV, si);
    vec3 r = hash3v(id * 0.37 + time) * 2.0 - 1.0;
    P = vec4(sp.xyz, 1.0);
    V = vec4((useNormal > 0.5 ? sv.xyz * length(vel) : vel) + r * speedVar, 0.0);
    Cd = src(sCd, si) * c0;
  } else {
    P = P0; V = V0;
    if (P.w > 0.5) {
      vec3 a = gravity + curl(P.xyz * turbFreq + time * 0.1) * turb;
      if (attractK != 0.0) { vec3 d = attract - P.xyz; a += normalize(d + 1e-6) * attractK / (1.0 + dot(d, d)); }
      if (vortex != 0.0) a += vec3(-P.z, 0.0, P.x) * vortex;
      V.xyz = (V.xyz + a * dt) * pow(max(0.0, 1.0 - drag), dt);
      P.xyz += V.xyz * dt;
      if (floorOn > 0.5 && P.y < floorY) { P.y = floorY; V.y = abs(V.y) * 0.5; V.xz *= 0.9; }
      V.w += dt;
      if (V.w > myLife) P.w = 0.0;
      float t = clamp(V.w / max(myLife, 1e-4), 0.0, 1.0);
      Cd = mix(c0, c1, t); Cd.a *= 1.0 - smoothstep(0.7, 1.0, t);
    } else Cd = vec4(0.0);
  }`;
POP_SOURCES.push({ type: 'particlepop', source: popSource(PART_BODY, PART_DECL) });
defineOp({
  type: 'particlepop', family: 'POP', label: 'Particle', group: 'Simulation', inputs: [1, 1],
  help: 'A particle system on the GPU: particles are born at the input\'s points (at a rate), fly with a start speed, fall, swirl in turbulence, are drawn to a point or spun round, bounce on a floor and fade out at the end of their life.',
  params: [P.i('max', 'Most particles', 100000, 1, 4000000), P.f('rate', 'Born per second', 5000, 0, 10000000), P.f('life', 'Life (s)', 3, 0.01, 600), P.f('lifevar', 'Life variation', 0.3, 0, 1),
    P.xyz('vel', 'Start velocity', [0, 1, 0]), P.f('speedvar', 'Random speed', 0.3, 0, 100), P.b('normal', 'Start along the input\'s normals', false),
    P.xyz('gravity', 'Gravity', [0, -0.5, 0], 'Forces'), P.f('drag', 'Drag', 0.2, 0, 1, 'Forces'), P.f('turb', 'Turbulence', 0.5, 0, 100, 'Forces'), P.f('turbfreq', 'Turbulence size', 1, 0.001, 100, 'Forces'),
    P.xyz('attract', 'Attractor', [0, 0, 0], 'Forces'), P.f('attractk', 'Attraction (− pushes)', 0, -100, 100, 'Forces'), P.f('vortex', 'Spin round Y', 0, -100, 100, 'Forces'), P.b('floor', 'Bounce on a floor', false, 'Forces'), P.f('floory', 'Floor height', -1, -100, 100, 'Forces'),
    P.c('c0', 'Colour at birth', '#ffd27a', 'Look'), P.c('c1', 'Colour at death', '#ff3355', 'Look'), P.b('play', 'Running', true), P.pulse('reset', 'Reset')],
  cook(ctx) {
    const src = ctx.inputs[0]?.pts;
    if (!src) return { pts: null };
    const st = ctx.state.data;
    const max = Math.max(1, Math.round(num(ctx.p.max, 100000)));
    const [w, h] = texSize(max);
    const type = floatType(ctx);
    const a = mrt(ctx.state, 'pa', w, h, type), b = mrt(ctx.state, 'pb', w, h, type);
    if (st.max !== max) { st.max = max; st.head = 0; st.flip = false; st.carry = 0; st.fresh = true; }
    if (!ctx.p.play && st.last) return { pts: st.last };
    const [from, to] = st.flip ? [b, a] : [a, b];
    const want = num(ctx.p.rate, 5000) * Math.min(0.1, ctx.dt) + (st.carry ?? 0);
    const born = Math.min(max, Math.floor(want));
    st.carry = want - born;
    const c0 = new THREE.Color(String(ctx.p.c0)), c1 = new THREE.Color(String(ctx.p.c1));
    const reset = st.fresh || !!ctx.p.reset;
    st.fresh = false;
    const prev: Points = { count: max, w, h, P: from.textures[0], Cd: from.textures[1], V: from.textures[2] };
    const out = runPop(ctx, prev, PART_BODY, PART_DECL, (u) => uniformsFrom(u, {
      sP: src.P, sCd: src.Cd, sV: src.V, sSize: [src.w, src.h], sCount: src.count, head: st.head, born, life: num(ctx.p.life, 3), lifeVar: num(ctx.p.lifevar, 0.3),
      vel: v3(ctx.p.vel, [0, 1, 0]), speedVar: num(ctx.p.speedvar, 0.3), useNormal: ctx.p.normal ? 1 : 0, gravity: v3(ctx.p.gravity, [0, -0.5, 0]), drag: num(ctx.p.drag, 0.2),
      turb: num(ctx.p.turb, 0.5), turbFreq: num(ctx.p.turbfreq, 1), attract: v3(ctx.p.attract, [0, 0, 0]), attractK: num(ctx.p.attractk), vortex: num(ctx.p.vortex), floorY: num(ctx.p.floory, -1), floorOn: ctx.p.floor ? 1 : 0,
      c0: [c0.r, c0.g, c0.b, 1], c1: [c1.r, c1.g, c1.b, 1], reset: reset ? 1 : 0,
    }), { count: max, key: 'sim', target: to });
    st.head = (st.head + born) % max;
    st.flip = !st.flip;
    st.last = out;
    return { pts: out };
  },
});

const FLOCK_DECL = `uniform float sep; uniform float ali; uniform float coh; uniform float radius; uniform float maxSpeed; uniform vec3 center; uniform float home; uniform float reset;\n`;
const FLOCK_BODY = `
  vec4 me = texelFetch(iP, ij, 0); vec4 mv = texelFetch(iV, ij, 0);
  if (reset > 0.5 || me.w < 0.5) { P = vec4((hash3v(id) * 2.0 - 1.0) * 2.0, 1.0); V = vec4((hash3v(id + 9.0) * 2.0 - 1.0) * 0.3, 0.0); Cd = vec4(1.0); }
  else {
    vec3 s = vec3(0.0), a = vec3(0.0), c = vec3(0.0); float n = 0.0;
    for (int j = 0; j < 2048; j++) { float fj = float(j); if (fj >= count) break; if (fj == id) continue;
      vec4 o = inP(fj); vec3 d = o.xyz - me.xyz; float l = length(d);
      if (l < radius) { s -= d / max(l * l, 1e-4); a += inV(fj).xyz; c += o.xyz; n += 1.0; } }
    vec3 acc = (center - me.xyz) * home;
    if (n > 0.0) acc += s * sep + (a / n - mv.xyz) * ali + (c / n - me.xyz) * coh;
    V.xyz = mv.xyz + acc * dt; float sp = length(V.xyz); if (sp > maxSpeed) V.xyz *= maxSpeed / sp;
    P = vec4(me.xyz + V.xyz * dt, 1.0); V.w = mv.w + dt;
    Cd = vec4(0.5 + 0.5 * normalize(V.xyz + 1e-6), 1.0);
  }`;
POP_SOURCES.push({ type: 'flockpop', source: popSource(FLOCK_BODY, FLOCK_DECL) });
defineOp({
  type: 'flockpop', family: 'POP', label: 'Flock', group: 'Simulation', inputs: [0, 1],
  help: 'Birds, fish or swarms (boids): each keeps apart from close neighbours, flies with them and towards them, and stays near a centre. Up to 2048 (starts from the input\'s points, if wired).',
  params: [P.i('count', 'Members (without input)', 512, 2, 2048), P.f('sep', 'Keep apart', 0.02, 0, 10), P.f('ali', 'Fly together', 1, 0, 10), P.f('coh', 'Stay together', 0.5, 0, 10), P.f('radius', 'Sight', 0.6, 0.01, 10), P.f('max', 'Top speed', 1.2, 0.01, 50),
    P.xyz('center', 'Home', [0, 0, 0]), P.f('home', 'Pull home', 0.2, 0, 10), P.pulse('reset', 'Scatter again')],
  cook(ctx) {
    const st = ctx.state.data;
    const inp = ctx.inputs[0]?.pts;
    const n = Math.min(2048, inp?.count ?? Math.round(num(ctx.p.count, 512)));
    const [w, h] = texSize(n);
    const type = floatType(ctx);
    const a = mrt(ctx.state, 'fa', w, h, type), b = mrt(ctx.state, 'fb', w, h, type);
    let reset = !!ctx.p.reset || st.n !== n;
    st.n = n;
    const [from, to] = st.flip ? [b, a] : [a, b];
    let prev: Points = { count: n, w, h, P: from.textures[0], Cd: from.textures[1], V: from.textures[2] };
    if (reset && inp) {
      // Start from the input's points.
      prev = runPop(ctx, inp, 'V = vec4(0.0); P.w = 1.0;', '', () => {}, { count: n, key: 'seed', target: from });
      reset = false;
    }
    const out = runPop(ctx, prev, FLOCK_BODY, FLOCK_DECL, (u) => uniformsFrom(u, { sep: num(ctx.p.sep, 0.02), ali: num(ctx.p.ali, 1), coh: num(ctx.p.coh, 0.5), radius: num(ctx.p.radius, 0.6), maxSpeed: num(ctx.p.max, 1.2), center: v3(ctx.p.center, [0, 0, 0]), home: num(ctx.p.home, 0.2), reset: reset ? 1 : 0 }), { count: n, key: 'sim', target: to });
    st.flip = !st.flip;
    return { pts: out };
  },
});

const TRAIL_DECL = 'uniform float L; uniform sampler2D hP; uniform sampler2D hCd; uniform vec2 hSize; uniform float fresh;\n';
const TRAIL_BODY = `
  float k = mod(id, L), pt = floor(id / L);
  vec4 cur = inP(pt), col = inCd(pt);
  if (k < 0.5 || fresh > 0.5) { P = cur; Cd = col; V = vec4(0.0); }
  else { vec4 h = texelFetch(hP, at(id - 1.0, hSize), 0); P = h; Cd = texelFetch(hCd, at(id - 1.0, hSize), 0) * vec4(1.0, 1.0, 1.0, 1.0 - 1.0 / L); V = vec4(0.0, 0.0, 0.0, k); }`;
POP_SOURCES.push({ type: 'trailpop', source: popSource(TRAIL_BODY, TRAIL_DECL) });
defineOp({
  type: 'trailpop', family: 'POP', label: 'Trail', group: 'Simulation', inputs: [1, 1], help: 'Where each point has been over the last frames, as a fading line behind it (light painting, comet tails). Up to 16384 points followed.',
  params: [P.i('length', 'Frames kept', 24, 2, 256), P.pulse('reset', 'Clear')],
  cook(ctx) {
    const inp = ctx.inputs[0]?.pts;
    if (!inp) return { pts: null };
    const st = ctx.state.data;
    const L = Math.round(num(ctx.p.length, 24)), n = Math.min(inp.count, 16384) * L;
    const [w, h] = texSize(n);
    const type = floatType(ctx);
    const a = mrt(ctx.state, 'ta', w, h, type), b = mrt(ctx.state, 'tb', w, h, type);
    const fresh = st.sig !== `${n}:${L}` || !!ctx.p.reset;
    st.sig = `${n}:${L}`;
    const [from, to] = st.flip ? [b, a] : [a, b];
    const out = runPop(ctx, inp, TRAIL_BODY, TRAIL_DECL, (u) => uniformsFrom(u, { L, hP: from.textures[0], hCd: from.textures[1], hSize: [w, h], fresh: fresh ? 1 : 0 }), { count: n, key: 'sim', target: to, strip: L });
    st.flip = !st.flip;
    return { pts: out };
  },
});

// ---------------------------------------------------------------- routing and converters

defineOp({
  type: 'mergepop', family: 'POP', label: 'Merge', group: 'Routing', inputs: [2, 2], help: 'The points of both inputs together (the second after the first).',
  params: [],
  cook(ctx) {
    const a = ctx.inputs[0]?.pts, b = ctx.inputs[1]?.pts;
    if (!a || !b) return { pts: a ?? b ?? null };
    const body = 'if (id >= inCount) { float j = id - inCount; P = texelFetch(i2P, at(j, in2Size), 0); Cd = texelFetch(i2Cd, at(j, in2Size), 0); V = texelFetch(i2V, at(j, in2Size), 0); }';
    const decl = 'uniform sampler2D i2P; uniform sampler2D i2Cd; uniform sampler2D i2V; uniform vec2 in2Size;\n';
    return { pts: runPop(ctx, a, body, decl, (u) => uniformsFrom(u, { i2P: b.P, i2Cd: b.Cd, i2V: b.V, in2Size: [b.w, b.h] }), { count: a.count + b.count }) };
  },
});

defineOp({
  type: 'switchpop', family: 'POP', label: 'Switch', group: 'Routing', inputs: [1, 4], help: 'Passes on one of its inputs, chosen by a number.',
  params: [P.i('index', 'Input', 0, 0, 3)],
  cook: (ctx) => ({ pts: ctx.inputs.filter((x) => x?.pts)[Math.max(0, Math.round(num(ctx.p.index)))]?.pts ?? ctx.inputs.find((x) => x?.pts)?.pts ?? null }),
});

defineOp({
  type: 'nullpop', family: 'POP', label: 'Null', group: 'Routing', inputs: [1, 1], help: 'Passes its input on unchanged (a named place to take points from).',
  params: [],
  cook: (ctx) => ({ pts: ctx.inputs[0]?.pts ?? null }),
});

/** Reads points back to the CPU (at most `max`, every `step`th): position and colour, alive or not. */
export function readPoints(ctx: CookCtx, pts: Points, max: number): { n: number; p: Float32Array; c: Float32Array } {
  const read = (tex: THREE.Texture): Float32Array => {
    if ((tex as THREE.DataTexture).isDataTexture) return (tex as THREE.DataTexture).image.data as Float32Array;
    const st = ctx.state.data;
    const t = (st.readT ??= new THREE.WebGLRenderTarget(pts.w, pts.h, { type: THREE.FloatType, depthBuffer: false })) as THREE.WebGLRenderTarget;
    if (t.width !== pts.w || t.height !== pts.h) t.setSize(pts.w, pts.h);
    st.copyMat ??= new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: POP_VERT, fragmentShader: 'precision highp float; uniform sampler2D src; out vec4 o; void main(){ o = texelFetch(src, ivec2(gl_FragCoord.xy), 0); }', uniforms: { src: { value: null } }, depthTest: false, depthWrite: false });
    st.copyMat.uniforms.src.value = tex;
    pass.run(r(ctx), st.copyMat, t);
    const buf = new Float32Array(pts.w * pts.h * 4);
    r(ctx).readRenderTargetPixels(t, 0, 0, pts.w, pts.h, buf);
    return buf;
  };
  const P = read(pts.P), C = read(pts.Cd);
  const step = Math.max(1, Math.ceil(pts.count / max));
  const n = Math.ceil(pts.count / step);
  const p = new Float32Array(n * 4), c = new Float32Array(n * 4);
  for (let i = 0, k = 0; k < n; i += step, k++) { p.set(P.subarray(i * 4, i * 4 + 4), k * 4); c.set(C.subarray(i * 4, i * 4 + 4), k * 4); }
  return { n, p, c };
}

defineOp({
  type: 'poptosop', family: 'SOP', label: 'POP to SOP', group: 'Converters', inputs: [0, 0], help: 'A POP\'s points as SOP points with colours (read back from the graphics card: keep it to tens of thousands).',
  params: [P.op('pop', 'POP', 'POP'), P.i('max', 'At most', 20000, 1, 500000), P.b('alive', 'Only living points', true)],
  cook(ctx) {
    const o = ctx.p.pop ? ctx.rt.resolve(String(ctx.p.pop), ctx.op.id) : undefined;
    const pts = o ? ctx.rt.cook(o.id)?.pts : null;
    if (!pts) return { geo: null };
    const { n, p, c } = readPoints(ctx, pts, Math.round(num(ctx.p.max, 20000)));
    const pos: number[] = [], col: number[] = [];
    for (let i = 0; i < n; i++) {
      if (ctx.p.alive && p[i * 4 + 3] < 0.5) continue;
      pos.push(p[i * 4], p[i * 4 + 1], p[i * 4 + 2]);
      col.push(c[i * 4], c[i * 4 + 1], c[i * 4 + 2]);
    }
    const st = ctx.state.data;
    st.geo?.dispose();
    st.geo = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)).setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    st.geo.userData.points = true;
    return { geo: st.geo };
  },
});

defineOp({
  type: 'poptochop', family: 'CHOP', label: 'POP to CHOP', group: 'Inputs', inputs: [0, 0], help: 'Numbers about a POP\'s points: how many live, their centre and extent, average speed (and, optionally, positions of the first points as arrays).',
  params: [P.op('pop', 'POP', 'POP'), P.i('arrays', 'Positions of the first N as arrays (0 = none)', 0, 0, 4096), P.i('sample', 'Look at most at', 4096, 16, 100000)],
  cook(ctx) {
    const o = ctx.p.pop ? ctx.rt.resolve(String(ctx.p.pop), ctx.op.id) : undefined;
    const pts = o ? ctx.rt.cook(o.id)?.pts : null;
    if (!pts) return { chans: { names: ['count'], values: [Float32Array.of(0)] } };
    const { n, p } = readPoints(ctx, pts, Math.round(num(ctx.p.sample, 4096)));
    let live = 0, cx = 0, cy = 0, cz = 0;
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < n; i++) {
      if (p[i * 4 + 3] < 0.5) continue;
      live++; cx += p[i * 4]; cy += p[i * 4 + 1]; cz += p[i * 4 + 2];
      for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], p[i * 4 + k]); hi[k] = Math.max(hi[k], p[i * 4 + k]); }
    }
    const f = live ? 1 / live : 0, scale = pts.count / Math.max(1, n);
    const names = ['count', 'cx', 'cy', 'cz', 'minx', 'miny', 'minz', 'maxx', 'maxy', 'maxz'];
    const vals = [live * scale, cx * f, cy * f, cz * f, ...lo.map((v) => (Number.isFinite(v) ? v : 0)), ...hi.map((v) => (Number.isFinite(v) ? v : 0))];
    const chans = { names, values: vals.map((v) => Float32Array.of(v)) };
    const m = Math.min(Math.round(num(ctx.p.arrays)), n);
    if (m > 0) for (const [k, nm] of ['tx', 'ty', 'tz'].entries()) { chans.names.push(nm); chans.values.push(Float32Array.from({ length: m }, (_, i) => p[i * 4 + k])); }
    return { chans };
  },
});

// ---------------------------------------------------------------- drawing

const DRAW_VERT = `uniform sampler2D tP; uniform sampler2D tCd; uniform vec2 tSize; uniform float psize; uniform float attenuate; uniform float iscale; uniform float vh;
varying vec4 vCd; varying vec3 vN;
void main() {
  #ifdef INSTANCED
  int id = gl_InstanceID;
  #else
  int id = gl_VertexID;
  #endif
  ivec2 ij = ivec2(id % int(tSize.x), id / int(tSize.x));
  vec4 p = texelFetch(tP, ij, 0);
  vCd = texelFetch(tCd, ij, 0);
  #ifdef INSTANCED
  vec4 mv = modelViewMatrix * vec4(p.xyz + position * iscale, 1.0);
  vN = normalize(normalMatrix * normal);
  #else
  vec4 mv = modelViewMatrix * vec4(p.xyz, 1.0);
  vN = vec3(0.0, 0.0, 1.0);
  // Pixels on a 1080-line picture (so previews look like the output), at 4 units away when smaller far away.
  gl_PointSize = max(1.0, psize * vh / 1080.0 * (attenuate > 0.5 ? 4.0 / max(0.001, -mv.z) : 1.0));
  #endif
  gl_Position = projectionMatrix * mv;
  if (p.w < 0.5) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
}`;
const DRAW_FRAG = `uniform float sprite; uniform float lit; varying vec4 vCd; varying vec3 vN;
void main() {
  float a = vCd.a;
  #ifdef POINTS
  vec2 q = gl_PointCoord * 2.0 - 1.0; float d = dot(q, q); if (d > 1.0) discard; if (sprite > 0.5) a *= exp(-d * 3.0);
  #endif
  vec3 c = vCd.rgb;
  if (lit > 0.5) c *= 0.35 + 0.65 * max(0.0, dot(normalize(vN), normalize(vec3(0.4, 0.8, 0.5))));
  gl_FragColor = vec4(c, a);
}`;

/** What a Geometry COMP (or a preview) draws for POP points. */
export function popObject(st: Record<string, any>, pts: Points, o: { draw: string; size: number; attenuate: boolean; shape?: THREE.BufferGeometry | null; scale?: number; additive?: boolean }): THREE.Object3D {
  const mode = pts.strip && o.draw !== 'instances' && o.draw !== 'sprites' ? 'lines' : o.draw;
  const key = `${mode}:${pts.count}:${pts.strip ?? 0}:${o.shape?.uuid ?? ''}`;
  if (st.popKey !== key) {
    st.popObj?.removeFromParent();
    st.popObj?.geometry?.dispose();
    st.popKey = key;
    const uniforms = { tP: { value: null }, tCd: { value: null }, tSize: { value: new THREE.Vector2() }, psize: { value: 2 }, attenuate: { value: 1 }, iscale: { value: 1 }, vh: { value: 1080 }, sprite: { value: 0 }, lit: { value: 0 } };
    if (mode === 'instances' && o.shape) {
      const g = new THREE.InstancedBufferGeometry();
      g.index = o.shape.index;
      for (const name of ['position', 'normal']) if (o.shape.attributes[name]) g.setAttribute(name, o.shape.attributes[name]);
      if (!g.attributes.normal) g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 3), 3));
      g.instanceCount = pts.count;
      st.popObj = new THREE.Mesh(g, new THREE.ShaderMaterial({ uniforms, vertexShader: DRAW_VERT, fragmentShader: DRAW_FRAG, defines: { INSTANCED: 1 }, transparent: true }));
    } else if (mode === 'lines') {
      const L = pts.strip ?? 2, strips = Math.floor(pts.count / L), idx: number[] = [];
      for (let s = 0; s < strips; s++) for (let k = 0; k + 1 < L; k++) idx.push(s * L + k, s * L + k + 1);
      const g = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(pts.count * 3), 3));
      g.setIndex(idx);
      st.popObj = new THREE.LineSegments(g, new THREE.ShaderMaterial({ uniforms, vertexShader: DRAW_VERT, fragmentShader: DRAW_FRAG, transparent: true, depthWrite: false }));
    } else {
      const g = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(pts.count * 3), 3));
      st.popObj = new THREE.Points(g, new THREE.ShaderMaterial({ uniforms, vertexShader: DRAW_VERT, fragmentShader: DRAW_FRAG, defines: { POINTS: 1 }, transparent: true, depthWrite: mode !== 'sprites' }));
    }
    st.popObj.frustumCulled = false;
    // The height of whatever it is drawn into (a Render TOP, a preview), for dot sizes.
    const vp = new THREE.Vector4();
    st.popObj.onBeforeRender = (rr: THREE.WebGLRenderer, _s: THREE.Scene, _c: THREE.Camera, _g: THREE.BufferGeometry, mat: THREE.Material) => {
      const u = (mat as THREE.ShaderMaterial).uniforms?.vh;
      if (u) u.value = Math.max(1, rr.getCurrentViewport(vp).w);
    };
  }
  const obj = st.popObj as THREE.Mesh;
  const m = obj.material as THREE.ShaderMaterial;
  m.uniforms.tP.value = pts.P;
  m.uniforms.tCd.value = pts.Cd;
  (m.uniforms.tSize.value as THREE.Vector2).set(pts.w, pts.h);
  m.uniforms.psize.value = o.size;
  m.uniforms.attenuate.value = o.attenuate ? 1 : 0;
  m.uniforms.iscale.value = o.scale ?? 1;
  m.uniforms.sprite.value = mode === 'sprites' ? 1 : 0;
  m.uniforms.lit.value = mode === 'instances' ? 1 : 0;
  m.blending = o.additive || mode === 'sprites' ? THREE.AdditiveBlending : THREE.NormalBlending;
  return obj;
}

export function popParams(): NParam[] {
  const page = 'POP drawing';
  return [P.m('popdraw', 'Draw POP points as', [['points', 'Dots'], ['sprites', 'Soft glowing sprites'], ['instances', 'Copies of a SOP'], ['lines', 'Lines (trails)']], 'points', page), P.f('popsize', 'Dot size (pixels at 1080 lines)', 3, 0.1, 100, page),
    P.b('popatten', 'Smaller far away', true, page), P.op('popshape', 'Shape for copies (SOP)', 'SOP', page), P.f('popscale', 'Copy size', 0.03, 0, 100, page), P.b('popadd', 'Add light (glow)', false, page)];
}

export function popDraw(ctx: CookCtx, pts: Points): CookResult {
  const shapeOp = ctx.p.popshape ? ctx.rt.resolve(String(ctx.p.popshape), ctx.op.id) : undefined;
  const shape = shapeOp ? ctx.rt.cook(shapeOp.id)?.geo ?? null : null;
  return { obj: popObject(ctx.state.data, pts, { draw: String(ctx.p.popdraw ?? 'points'), size: num(ctx.p.popsize, 3), attenuate: !!ctx.p.popatten, shape: shape ?? (ctx.state.data.ball ??= new THREE.IcosahedronGeometry(1, 1)), scale: num(ctx.p.popscale, 0.03), additive: !!ctx.p.popadd }) };
}
