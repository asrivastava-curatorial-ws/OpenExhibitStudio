// More SOPs, MATs and COMPs: shapes (Polyhedron, Capsule, Lathe, Sweep, CHOP to SOP), tools (Copy,
// Point expressions, Subdivide, Scatter, Fit, Texture coordinates), a particle system, more
// materials (Phong, Toon, MatCap, Wireframe, your own GLSL), an environment light for reflections,
// and panel COMPs for perform mode (Knob, XY Pad, Field, Radio buttons).

import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { MeshSurfaceSampler } from 'three/examples/jsm/math/MeshSurfaceSampler.js';
import { defineOp, P, chans, type CookCtx } from './types';
import { cached, inputKey, inputGeo, texParam, mat, SIDE, side } from './three';
import { hash } from './chops';

/** Position, normal and uv only, without an index: geometries that can be merged. */
export function plain(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const c = g.index ? g.toNonIndexed() : g.clone();
  for (const k of Object.keys(c.attributes)) if (!['position', 'normal', 'uv'].includes(k)) c.deleteAttribute(k);
  if (!c.attributes.normal) c.computeVertexNormals();
  if (!c.attributes.uv) c.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(c.attributes.position.count * 2), 2));
  return c;
}

const v3 = (a: unknown, d: [number, number, number]): THREE.Vector3 => (Array.isArray(a) ? new THREE.Vector3(Number(a[0]) || 0, Number(a[1]) || 0, Number(a[2]) || 0) : new THREE.Vector3(...d));
const rad = (a: unknown) => v3(a, [0, 0, 0]).multiplyScalar(Math.PI / 180);
const key = (ctx: CookCtx) => JSON.stringify(ctx.p) + inputKey(ctx);

// ---------------------------------------------------------------- shapes

const sop = (type: string, label: string, params: any[], make: (p: Record<string, any>) => THREE.BufferGeometry, help: string) =>
  defineOp({ type, family: 'SOP', label, group: 'Generators', inputs: [0, 0], params, help, cook: (ctx) => cached(ctx, JSON.stringify(ctx.p), () => make(ctx.p)) });

sop('polyhedron', 'Polyhedron', [P.m('kind', 'Shape', [['icosa', 'Icosahedron (20)'], ['dodeca', 'Dodecahedron (12)'], ['octa', 'Octahedron (8)'], ['tetra', 'Tetrahedron (4)']]), P.f('radius', 'Radius', 0.5, 0, 100), P.i('detail', 'Detail (rounder)', 0, 0, 6)],
  (p) => {
    const r = Number(p.radius), d = Math.round(Number(p.detail) || 0);
    return p.kind === 'dodeca' ? new THREE.DodecahedronGeometry(r, d) : p.kind === 'octa' ? new THREE.OctahedronGeometry(r, d) : p.kind === 'tetra' ? new THREE.TetrahedronGeometry(r, d) : new THREE.IcosahedronGeometry(r, d);
  }, 'A regular solid; more detail makes it a geodesic sphere.');
sop('capsule', 'Capsule', [P.f('radius', 'Radius', 0.25, 0, 100), P.f('length', 'Length (middle)', 0.5, 0, 100), P.i('caps', 'Cap rows', 8, 1, 64), P.i('sides', 'Sides', 24, 3, 256)],
  (p) => new THREE.CapsuleGeometry(Number(p.radius), Number(p.length), Math.round(p.caps), Math.round(p.sides)), 'A pill: a tube with round ends.');

defineOp({
  type: 'lathe', family: 'SOP', label: 'Lathe', group: 'Generators', inputs: [0, 1], help: 'Turns a profile around the Y axis (a vase, a glass, a column): the input\'s points (x is the radius, y the height), or a vase.',
  params: [P.i('segments', 'Segments', 48, 3, 512), P.f('angle', 'Angle (degrees)', 360, 1, 360), P.f('scale', 'Scale', 1, 0.01, 100)],
  cook(ctx) {
    const g = inputGeo(ctx);
    return cached(ctx, key(ctx), () => {
      let pts: THREE.Vector2[];
      const pos = g?.attributes.position;
      if (pos && pos.count >= 2) pts = Array.from({ length: Math.min(4096, pos.count) }, (_, i) => new THREE.Vector2(Math.abs(pos.getX(i)), pos.getY(i)));
      else pts = [[0, -0.5], [0.3, -0.5], [0.35, -0.3], [0.2, 0], [0.18, 0.2], [0.3, 0.45], [0.32, 0.5]].map(([x, y]) => new THREE.Vector2(x, y));
      const k = Number(ctx.p.scale) || 1;
      return new THREE.LatheGeometry(pts.map((p) => p.multiplyScalar(k)), Math.round(ctx.p.segments), 0, (Number(ctx.p.angle) * Math.PI) / 180);
    });
  },
});

defineOp({
  type: 'sweepsop', family: 'SOP', label: 'Sweep', group: 'Generators', inputs: [1, 1], help: 'A tube along the input\'s points (a line, a curve from CHOP to SOP …), smoothly through them.',
  params: [P.f('radius', 'Radius', 0.05, 0, 100), P.i('sides', 'Sides', 12, 3, 128), P.i('segments', 'Segments', 128, 2, 4096), P.b('closed', 'Closed loop', false)],
  cook(ctx) {
    const g = inputGeo(ctx);
    const pos = g?.attributes.position;
    if (!pos || pos.count < 2) return { geo: null };
    return cached(ctx, key(ctx), () => {
      const pts = Array.from({ length: Math.min(10000, pos.count) }, (_, i) => new THREE.Vector3(pos.getX(i), pos.getY(i), pos.getZ(i)));
      const curve = new THREE.CatmullRomCurve3(pts, !!ctx.p.closed);
      return new THREE.TubeGeometry(curve, Math.round(ctx.p.segments), Number(ctx.p.radius), Math.round(ctx.p.sides), !!ctx.p.closed);
    });
  },
});

defineOp({
  type: 'chopsop', family: 'SOP', label: 'CHOP to', group: 'Generators', inputs: [0, 1], help: 'Points from channels (tx, ty, tz by default): a path for Sweep, points to draw, or a profile for Lathe. Wire a CHOP in or name one.',
  params: [P.op('chop', 'CHOP', 'CHOP'), P.t('x', 'X from', 'tx'), P.t('y', 'Y from', 'ty'), P.t('z', 'Z from', 'tz')],
  cook(ctx) {
    let c = ctx.inputs[0]?.chans;
    if (ctx.p.chop) {
      const o = ctx.rt.resolve(String(ctx.p.chop), ctx.op.id);
      c = o && o.id !== ctx.op.id ? ctx.rt.cook(o.id)?.chans : undefined;
    }
    if (!c) return { geo: null };
    const get = (name: string) => c!.values[c!.names.indexOf(name)];
    const xs = get(String(ctx.p.x)), ys = get(String(ctx.p.y)), zs = get(String(ctx.p.z));
    const n = Math.min(100000, Math.max(xs?.length ?? 0, ys?.length ?? 0, zs?.length ?? 0));
    const st = ctx.state.data;
    if (!st.geo || st.n !== n) {
      st.geo?.dispose();
      st.geo = new THREE.BufferGeometry();
      st.geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
      st.geo.userData.points = true;
      st.n = n;
    }
    const pos = st.geo.attributes.position as THREE.BufferAttribute;
    const at = (a: Float32Array | undefined, i: number) => (a ? a[Math.min(i, a.length - 1)] ?? 0 : 0);
    for (let i = 0; i < n; i++) pos.setXYZ(i, at(xs, i), at(ys, i), at(zs, i));
    pos.needsUpdate = true;
    st.geo.computeBoundingSphere();
    return { geo: st.geo };
  },
});

// ---------------------------------------------------------------- tools

defineOp({
  type: 'copysop', family: 'SOP', label: 'Copy', group: 'Filters', inputs: [1, 2], help: 'Copies of the first input: onto every point of the second input, or a number of copies each moved, turned and scaled a step further.',
  params: [P.i('copies', 'Copies (without a second input)', 5, 1, 1000), P.xyz('t', 'Move each copy', [1, 0, 0]), P.xyz('r', 'Turn each copy (degrees)', [0, 0, 0]), P.f('s', 'Scale each copy', 1, 0.01, 10), P.f('size', 'Size on points', 1, 0, 100)],
  cook(ctx) {
    const g = inputGeo(ctx);
    if (!g) return { geo: null };
    return cached(ctx, key(ctx), () => {
      const base = plain(g);
      const parts: THREE.BufferGeometry[] = [];
      const tpl = inputGeo(ctx, 1)?.attributes.position;
      if (tpl) {
        const n = Math.min(20000, tpl.count);
        const k = Number(ctx.p.size) || 1;
        for (let i = 0; i < n; i++) parts.push(base.clone().scale(k, k, k).translate(tpl.getX(i), tpl.getY(i), tpl.getZ(i)));
      } else {
        const n = Math.max(1, Math.min(1000, Math.round(ctx.p.copies)));
        const t = v3(ctx.p.t, [1, 0, 0]), rr = rad(ctx.p.r), s = Number(ctx.p.s) || 1;
        for (let i = 0; i < n; i++) {
          const m = new THREE.Matrix4().compose(t.clone().multiplyScalar(i), new THREE.Quaternion().setFromEuler(new THREE.Euler(rr.x * i, rr.y * i, rr.z * i)), new THREE.Vector3(1, 1, 1).multiplyScalar(Math.pow(s, i)));
          parts.push(base.clone().applyMatrix4(m));
        }
      }
      base.dispose();
      const out = mergeGeometries(parts) ?? new THREE.BufferGeometry();
      parts.forEach((p) => p.dispose());
      return out;
    });
  },
});

const POINT_DEFAULT = ['x', 'y + 0.1 * sin(x * 6 + time * 2)', 'z'];

defineOp({
  type: 'pointsop', family: 'SOP', label: 'Point', group: 'Filters', inputs: [1, 1], help: 'Moves every point by JavaScript expressions of x, y, z, its normal nx, ny, nz, its number i of n, and time.',
  params: [P.t('ex', 'New x', POINT_DEFAULT[0]), P.t('ey', 'New y', POINT_DEFAULT[1]), P.t('ez', 'New z', POINT_DEFAULT[2]), P.b('normals', 'Work out normals again', true)],
  cook(ctx) {
    const g = inputGeo(ctx);
    if (!g) return { geo: null };
    const st = ctx.state.data;
    const code = `${ctx.p.ex}\n${ctx.p.ey}\n${ctx.p.ez}`;
    if (st.code !== code) {
      st.code = code;
      try {
        // eslint-disable-next-line no-new-func
        st.fn = new Function('x', 'y', 'z', 'nx', 'ny', 'nz', 'i', 'n', 'time', 'scope', `with (scope) { return [${ctx.p.ex || 'x'}, ${ctx.p.ey || 'y'}, ${ctx.p.ez || 'z'}]; }`);
        st.err = '';
      } catch (e) {
        st.err = `Expression: ${(e as Error).message}`;
      }
      st.timed = /\btime\b|absTime|noise\(|rand\(/.test(code);
      st.sig = '';
    }
    if (st.err) throw new Error(st.err);
    const sig = inputKey(ctx) + (st.timed ? `@${ctx.frame}` : '') + code + ctx.p.normals;
    if (st.sig === sig && st.geo) return { geo: st.geo };
    st.sig = sig;
    if (!st.geo || st.src !== g || st.count !== g.attributes.position.count) {
      st.geo?.dispose();
      st.geo = g.clone();
      if (!st.geo.attributes.normal) st.geo.computeVertexNormals();
      st.src = g;
      st.count = g.attributes.position.count;
    }
    const src = g.attributes.position, nrm = st.geo.attributes.normal as THREE.BufferAttribute;
    const out = st.geo.attributes.position as THREE.BufferAttribute;
    const n = src.count, scope = ctx.rt.scope(ctx.op);
    const srcN = g.attributes.normal ?? nrm;
    for (let i = 0; i < n; i++) {
      const r = st.fn(src.getX(i), src.getY(i), src.getZ(i), srcN.getX(i), srcN.getY(i), srcN.getZ(i), i, n, ctx.time, scope) as number[];
      out.setXYZ(i, Number(r[0]) || 0, Number(r[1]) || 0, Number(r[2]) || 0);
    }
    out.needsUpdate = true;
    if (ctx.p.normals) st.geo.computeVertexNormals();
    st.geo.computeBoundingSphere();
    return { geo: st.geo };
  },
});

/** Splits every triangle into four (midpoints), optionally pushing points out to a sphere. */
export function subdivide(g: THREE.BufferGeometry, times: number, round: boolean): THREE.BufferGeometry {
  let cur = plain(g);
  let radius = 0;
  if (round) {
    cur.computeBoundingSphere();
    const p = cur.attributes.position;
    for (let i = 0; i < p.count; i++) radius += Math.hypot(p.getX(i), p.getY(i), p.getZ(i));
    radius /= Math.max(1, p.count);
  }
  for (let t = 0; t < times; t++) {
    const p = cur.attributes.position, uv = cur.attributes.uv;
    const tris = Math.floor(p.count / 3);
    if (tris * 12 > 3_000_000) break;
    const P2 = new Float32Array(tris * 12 * 3), U2 = new Float32Array(tris * 12 * 2);
    let o = 0;
    const put = (x: number[], u: number[]) => {
      P2.set(x, o * 3);
      U2.set(u, o * 2);
      o++;
    };
    for (let k = 0; k < tris; k++) {
      const a = [0, 1, 2].map((j) => [p.getX(k * 3 + j), p.getY(k * 3 + j), p.getZ(k * 3 + j)]);
      const au = [0, 1, 2].map((j) => [uv.getX(k * 3 + j), uv.getY(k * 3 + j)]);
      const mid = (i: number, j: number) => a[i].map((v, c) => (v + a[j][c]) / 2);
      const midu = (i: number, j: number) => au[i].map((v, c) => (v + au[j][c]) / 2);
      const [ab, bc, ca] = [mid(0, 1), mid(1, 2), mid(2, 0)];
      const [abu, bcu, cau] = [midu(0, 1), midu(1, 2), midu(2, 0)];
      for (const [x, u] of [[a[0], au[0]], [ab, abu], [ca, cau], [ab, abu], [a[1], au[1]], [bc, bcu], [ca, cau], [bc, bcu], [a[2], au[2]], [ab, abu], [bc, bcu], [ca, cau]]) put(x, u);
    }
    const next = new THREE.BufferGeometry();
    next.setAttribute('position', new THREE.BufferAttribute(P2, 3));
    next.setAttribute('uv', new THREE.BufferAttribute(U2, 2));
    cur.dispose();
    cur = next;
  }
  if (round && radius > 0) {
    const p = cur.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const l = Math.hypot(p.getX(i), p.getY(i), p.getZ(i)) || 1;
      p.setXYZ(i, (p.getX(i) / l) * radius, (p.getY(i) / l) * radius, (p.getZ(i) / l) * radius);
    }
  }
  cur.computeVertexNormals();
  return cur;
}

defineOp({
  type: 'subdivide', family: 'SOP', label: 'Subdivide', group: 'Filters', inputs: [1, 1], help: 'More, smaller triangles (each split in four per step); Round pushes the points out to a sphere.',
  params: [P.i('times', 'Steps', 1, 1, 5), P.b('round', 'Round (onto a sphere)', false)],
  cook(ctx) {
    const g = inputGeo(ctx);
    if (!g) return { geo: null };
    return cached(ctx, key(ctx), () => subdivide(g, Math.round(ctx.p.times), !!ctx.p.round));
  },
});

/** A repeatable random number generator (0–1) for a seed. */
export function seeded(seed: number): () => number {
  let n = 0;
  return () => hash(seed * 9973 + ++n * 0.618034);
}

defineOp({
  type: 'scatter', family: 'SOP', label: 'Scatter', group: 'Filters', inputs: [1, 1], help: 'Random points on the input\'s surface (spread evenly by area), with its normals: for instancing, particles and points.',
  params: [P.i('count', 'Points', 1000, 1, 200000), P.i('seed', 'Seed', 1, 0, 99999)],
  cook(ctx) {
    const g = inputGeo(ctx);
    if (!g) return { geo: null };
    return cached(ctx, key(ctx), () => {
      const mesh = new THREE.Mesh(g.index ? g : g.clone());
      const sampler = new MeshSurfaceSampler(mesh);
      // Seeded, so the same points come back each time (setRandomGenerator is missing from the types).
      (sampler as any).setRandomGenerator(seeded(Number(ctx.p.seed) || 0));
      sampler.build();
      const n = Math.max(1, Math.min(200000, Math.round(ctx.p.count)));
      const pos = new Float32Array(n * 3), nrm = new Float32Array(n * 3);
      const p = new THREE.Vector3(), q = new THREE.Vector3();
      for (let i = 0; i < n; i++) {
        sampler.sample(p, q);
        pos.set([p.x, p.y, p.z], i * 3);
        nrm.set([q.x, q.y, q.z], i * 3);
      }
      const out = new THREE.BufferGeometry();
      out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      out.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
      out.userData.points = true;
      return out;
    });
  },
});

defineOp({
  type: 'fitsop', family: 'SOP', label: 'Fit', group: 'Filters', inputs: [1, 1], help: 'Centres geometry and scales it to a size (handy after File In); can stand it on the ground.',
  params: [P.f('size', 'Size (largest side)', 1, 0.001, 1000), P.b('ground', 'Stand on the ground (y = 0)', false)],
  cook(ctx) {
    const g = inputGeo(ctx);
    if (!g) return { geo: null };
    return cached(ctx, key(ctx), () => {
      const out = g.clone();
      out.computeBoundingBox();
      const b = out.boundingBox!;
      const size = b.getSize(new THREE.Vector3()), c = b.getCenter(new THREE.Vector3());
      const k = (Number(ctx.p.size) || 1) / Math.max(1e-9, size.x, size.y, size.z);
      out.translate(-c.x, -c.y, -c.z).scale(k, k, k);
      if (ctx.p.ground) out.translate(0, (size.y * k) / 2, 0);
      out.computeBoundingBox();
      out.computeBoundingSphere();
      return out;
    });
  },
});

defineOp({
  type: 'texturesop', family: 'SOP', label: 'Texture', group: 'Filters', inputs: [1, 1], help: 'New texture coordinates: projected flat (from front, top or side), around a sphere, or around a cylinder.',
  params: [P.m('project', 'Projection', [['front', 'Flat from the front'], ['top', 'Flat from the top'], ['side', 'Flat from the side'], ['sphere', 'Spherical'], ['cylinder', 'Cylindrical']]), P.xy('repeat', 'Repeat', [1, 1]), P.xy('offset', 'Offset', [0, 0])],
  cook(ctx) {
    const g = inputGeo(ctx);
    if (!g) return { geo: null };
    return cached(ctx, key(ctx), () => {
      const out = g.clone();
      out.computeBoundingBox();
      const b = out.boundingBox!, size = b.getSize(new THREE.Vector3()), c = b.getCenter(new THREE.Vector3());
      const p = out.attributes.position, n = p.count;
      const uv = new Float32Array(n * 2);
      const [ru, rv] = Array.isArray(ctx.p.repeat) ? ctx.p.repeat.map(Number) : [1, 1];
      const [ou, ov] = Array.isArray(ctx.p.offset) ? ctx.p.offset.map(Number) : [0, 0];
      const nz = (x: number, lo: number, s: number) => (s > 1e-9 ? (x - lo) / s : 0.5);
      for (let i = 0; i < n; i++) {
        const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
        let u = 0, v = 0;
        switch (ctx.p.project) {
          case 'top': u = nz(x, b.min.x, size.x); v = 1 - nz(z, b.min.z, size.z); break;
          case 'side': u = nz(z, b.min.z, size.z); v = nz(y, b.min.y, size.y); break;
          case 'sphere': { const d = new THREE.Vector3(x - c.x, y - c.y, z - c.z).normalize(); u = 0.5 + Math.atan2(d.x, d.z) / (2 * Math.PI); v = 0.5 + Math.asin(Math.max(-1, Math.min(1, d.y))) / Math.PI; break; }
          case 'cylinder': u = 0.5 + Math.atan2(x - c.x, z - c.z) / (2 * Math.PI); v = nz(y, b.min.y, size.y); break;
          default: u = nz(x, b.min.x, size.x); v = nz(y, b.min.y, size.y);
        }
        uv[i * 2] = u * ru + ou;
        uv[i * 2 + 1] = v * rv + ov;
      }
      out.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
      return out;
    });
  },
});

// ---------------------------------------------------------------- particles

interface Particles {
  pos: Float32Array;
  vel: Float32Array;
  age: Float32Array;
  life: Float32Array;
  count: number;
  carry: number;
  rnd: () => number;
}

/** Moves particles on by `dt` seconds and lets new ones be born (exported for tests). */
export function stepParticles(s: Particles, dt: number, p: { rate: number; life: number; spread: number; vel: THREE.Vector3; random: number; gravity: THREE.Vector3; drag: number; turbulence: number; time: number; max: number },
  emit: (out: THREE.Vector3, normal: THREE.Vector3) => void) {
  // Age and remove the old (swap with the last alive).
  for (let i = 0; i < s.count; i++) {
    s.age[i] += dt;
    if (s.age[i] >= s.life[i]) {
      const last = --s.count;
      s.pos.copyWithin(i * 3, last * 3, last * 3 + 3);
      s.vel.copyWithin(i * 3, last * 3, last * 3 + 3);
      s.age[i] = s.age[last];
      s.life[i] = s.life[last];
      i--;
    }
  }
  // Births.
  s.carry += p.rate * dt;
  const o = new THREE.Vector3(), n = new THREE.Vector3();
  while (s.carry >= 1 && s.count < p.max) {
    s.carry -= 1;
    emit(o, n);
    const i = s.count++;
    const rv = () => (s.rnd() * 2 - 1) * p.random;
    s.pos.set([o.x, o.y, o.z], i * 3);
    s.vel.set([p.vel.x + n.x * p.spread + rv(), p.vel.y + n.y * p.spread + rv(), p.vel.z + n.z * p.spread + rv()], i * 3);
    s.age[i] = 0;
    s.life[i] = Math.max(0.05, p.life * (0.75 + s.rnd() * 0.5));
  }
  if (s.count >= p.max) s.carry = 0;
  // Forces.
  const k = Math.exp(-p.drag * dt);
  for (let i = 0; i < s.count; i++) {
    const j = i * 3;
    if (p.turbulence > 0) {
      const x = s.pos[j], y = s.pos[j + 1], z = s.pos[j + 2], t = p.time * 0.7;
      s.vel[j] += Math.sin(y * 3.1 + t) * Math.cos(z * 2.3 - t) * p.turbulence * dt;
      s.vel[j + 1] += Math.sin(z * 2.7 - t * 1.3) * Math.cos(x * 3.3 + t) * p.turbulence * dt;
      s.vel[j + 2] += Math.sin(x * 2.9 + t * 0.9) * Math.cos(y * 2.1 - t) * p.turbulence * dt;
    }
    s.vel[j] = (s.vel[j] + p.gravity.x * dt) * k;
    s.vel[j + 1] = (s.vel[j + 1] + p.gravity.y * dt) * k;
    s.vel[j + 2] = (s.vel[j + 2] + p.gravity.z * dt) * k;
    s.pos[j] += s.vel[j] * dt;
    s.pos[j + 1] += s.vel[j + 1] * dt;
    s.pos[j + 2] += s.vel[j + 2] * dt;
  }
}

export function makeParticles(max: number, seed: number): Particles {
  return { pos: new Float32Array(max * 3), vel: new Float32Array(max * 3), age: new Float32Array(max), life: new Float32Array(max), count: 0, carry: 0, rnd: seeded(seed) };
}

defineOp({
  type: 'particlesop', family: 'SOP', label: 'Particles', group: 'Generators', inputs: [0, 1],
  help: 'A particle system: points born on the input\'s points (or at a place), thrown with a speed, pulled by gravity, slowed by drag, stirred by turbulence, gone at the end of their life. Draw with a Geometry COMP as points, or instance on them; channel `age` (0–1) is on each point.',
  params: [P.f('rate', 'Born per second', 200, 0, 100000), P.f('life', 'Life (s)', 3, 0.05, 120), P.i('max', 'At most', 5000, 1, 100000), P.xyz('emit', 'Born at (no input)', [0, 0, 0]),
    P.xyz('vel', 'Speed', [0, 1, 0], 'Motion'), P.f('random', 'Random speed', 0.5, 0, 50, 'Motion'), P.f('spread', 'Along the normals', 0, -50, 50, 'Motion'), P.xyz('gravity', 'Gravity', [0, -0.5, 0], 'Motion'), P.f('drag', 'Drag', 0.2, 0, 20, 'Motion'), P.f('turbulence', 'Turbulence', 0.5, 0, 50, 'Motion'),
    P.i('seed', 'Seed', 1, 0, 99999), P.pulse('reset', 'Reset')],
  cook(ctx) {
    const st = ctx.state.data;
    const max = Math.max(1, Math.min(100000, Math.round(ctx.p.max)));
    if (!st.ps || st.max !== max || ctx.p.reset) {
      st.ps = makeParticles(max, Number(ctx.p.seed) || 0);
      st.max = max;
      st.geo?.dispose();
      st.geo = new THREE.BufferGeometry();
      st.geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(max * 3), 3));
      st.geo.setAttribute('age', new THREE.BufferAttribute(new Float32Array(max), 1));
      st.geo.userData.points = true;
    }
    const ps = st.ps as Particles;
    const src = inputGeo(ctx)?.attributes;
    const em = v3(ctx.p.emit, [0, 0, 0]);
    const emit = (o: THREE.Vector3, n: THREE.Vector3) => {
      if (src?.position?.count) {
        const i = Math.floor(ps.rnd() * src.position.count);
        o.set(src.position.getX(i), src.position.getY(i), src.position.getZ(i));
        if (src.normal) n.set(src.normal.getX(i), src.normal.getY(i), src.normal.getZ(i));
        else n.set(0, 0, 0);
      } else {
        o.copy(em);
        n.set(0, 0, 0);
      }
    };
    const dt = Math.min(0.1, Math.max(0, ctx.dt));
    stepParticles(ps, dt, { rate: Number(ctx.p.rate) || 0, life: Number(ctx.p.life) || 1, spread: Number(ctx.p.spread) || 0, vel: v3(ctx.p.vel, [0, 1, 0]), random: Number(ctx.p.random) || 0,
      gravity: v3(ctx.p.gravity, [0, -0.5, 0]), drag: Number(ctx.p.drag) || 0, turbulence: Number(ctx.p.turbulence) || 0, time: ctx.time, max }, emit);
    const geo = st.geo as THREE.BufferGeometry;
    const pos = geo.attributes.position as THREE.BufferAttribute, age = geo.attributes.age as THREE.BufferAttribute;
    (pos.array as Float32Array).set(ps.pos.subarray(0, ps.count * 3));
    for (let i = 0; i < ps.count; i++) (age.array as Float32Array)[i] = ps.age[i] / ps.life[i];
    pos.needsUpdate = true;
    age.needsUpdate = true;
    geo.setDrawRange(0, ps.count);
    geo.computeBoundingSphere();
    st.count = ps.count;
    return { geo };
  },
});

// ---------------------------------------------------------------- materials

defineOp({
  type: 'phongmat', family: 'MAT', label: 'Phong', group: 'Materials', inputs: [0, 0], help: 'A shiny lit material: colour, highlights and glow.',
  params: [P.c('color', 'Colour', '#cccccc'), P.c('specular', 'Highlight colour', '#ffffff'), P.f('shininess', 'Shininess', 30, 0, 1000), P.c('emissive', 'Glow colour', '#000000'), P.op('map', 'Colour map (TOP)', 'TOP'), P.f('alpha', 'Alpha', 1), P.b('flat', 'Flat shading', false), P.m('side', 'Sides', SIDE)],
  cook: (ctx) => mat(ctx, () => new THREE.MeshPhongMaterial(), (m) => {
    m.color.set(ctx.p.color);
    m.specular.set(ctx.p.specular);
    m.shininess = Number(ctx.p.shininess);
    m.emissive.set(ctx.p.emissive);
    const map = texParam(ctx, 'map');
    if (m.map !== map || m.flatShading !== !!ctx.p.flat) {
      m.map = map;
      m.flatShading = !!ctx.p.flat;
      m.needsUpdate = true;
    }
    m.opacity = Number(ctx.p.alpha);
    m.transparent = m.opacity < 1;
    m.side = side(ctx.p.side);
  }),
});

function toonRamp(steps: number): THREE.DataTexture {
  const n = Math.max(2, Math.min(16, Math.round(steps)));
  const data = new Uint8Array(n * 4);
  for (let i = 0; i < n; i++) data.set([0, 0, 0, 255].map((x, k) => (k < 3 ? Math.round((i / (n - 1)) * 255) : x)), i * 4);
  const t = new THREE.DataTexture(data, n, 1);
  t.minFilter = THREE.NearestFilter;
  t.magFilter = THREE.NearestFilter;
  t.generateMipmaps = false;
  t.needsUpdate = true;
  return t;
}

defineOp({
  type: 'toonmat', family: 'MAT', label: 'Toon', group: 'Materials', inputs: [0, 0], help: 'Cartoon shading in a few flat steps of light.',
  params: [P.c('color', 'Colour', '#58a6ff'), P.i('steps', 'Steps of light', 3, 2, 16), P.c('emissive', 'Glow colour', '#000000'), P.op('map', 'Colour map (TOP)', 'TOP'), P.m('side', 'Sides', SIDE)],
  cook: (ctx) => mat(ctx, () => new THREE.MeshToonMaterial(), (m) => {
    m.color.set(ctx.p.color);
    m.emissive.set(ctx.p.emissive);
    const steps = Math.round(Number(ctx.p.steps) || 3);
    if (ctx.state.data.steps !== steps) {
      m.gradientMap?.dispose();
      m.gradientMap = toonRamp(steps);
      ctx.state.data.steps = steps;
      m.needsUpdate = true;
    }
    const map = texParam(ctx, 'map');
    if (m.map !== map) {
      m.map = map;
      m.needsUpdate = true;
    }
    m.side = side(ctx.p.side);
  }),
});

/** A simple studio-lit sphere for MatCap without a picture. */
function defaultMatcap(): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(44, 40, 4, 64, 64, 64);
  grad.addColorStop(0, '#ffffff');
  grad.addColorStop(0.35, '#b9c4d0');
  grad.addColorStop(0.8, '#3b4452');
  grad.addColorStop(1, '#12161c');
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

defineOp({
  type: 'matcapmat', family: 'MAT', label: 'MatCap', group: 'Materials', inputs: [0, 0], help: 'Shading from a picture of a lit sphere (a "material capture"): looks lit without lights. Without a picture, a soft studio look.',
  params: [P.c('color', 'Tint', '#ffffff'), P.op('matcap', 'Sphere picture (TOP)', 'TOP'), P.b('flat', 'Flat shading', false), P.m('side', 'Sides', SIDE)],
  cook: (ctx) => mat(ctx, () => new THREE.MeshMatcapMaterial(), (m) => {
    m.color.set(ctx.p.color);
    const pic = texParam(ctx, 'matcap') ?? (ctx.state.data.def ??= defaultMatcap());
    if (m.matcap !== pic || m.flatShading !== !!ctx.p.flat) {
      m.matcap = pic;
      m.flatShading = !!ctx.p.flat;
      m.needsUpdate = true;
    }
    m.side = side(ctx.p.side);
  }),
});

defineOp({
  type: 'wireframemat', family: 'MAT', label: 'Wireframe', group: 'Materials', inputs: [0, 0], help: 'Only the edges of the triangles, in one colour (not lit).',
  params: [P.c('color', 'Colour', '#3fb950'), P.f('alpha', 'Alpha', 1), P.b('add', 'Add light (glow)', false)],
  cook: (ctx) => mat(ctx, () => new THREE.MeshBasicMaterial({ wireframe: true }), (m) => {
    m.color.set(ctx.p.color);
    m.opacity = Number(ctx.p.alpha);
    m.transparent = m.opacity < 1 || !!ctx.p.add;
    m.blending = ctx.p.add ? THREE.AdditiveBlending : THREE.NormalBlending;
    m.depthWrite = !ctx.p.add;
  }),
});

const GLSL_VERT = `// three.js gives position, normal, uv and the matrices. time, u1…u4 and map are yours.
uniform float time;
uniform float u1;
varying vec3 vNormal;
varying vec2 vUv;
void main() {
  vUv = uv;
  vNormal = normalize(normalMatrix * normal);
  vec3 p = position + normal * sin(position.y * 6.0 + time * 2.0) * 0.03 * u1;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
}`;
const GLSL_FRAG = `uniform float time;
uniform vec3 color;
uniform sampler2D map;
uniform float hasMap;
varying vec3 vNormal;
varying vec2 vUv;
void main() {
  float light = 0.35 + 0.65 * max(dot(normalize(vNormal), normalize(vec3(0.4, 0.7, 0.6))), 0.0);
  vec3 base = hasMap > 0.5 ? texture2D(map, vUv).rgb : color;
  gl_FragColor = vec4(base * light, 1.0);
}`;
export const GLSL_MAT_DEFAULTS = { vertex: GLSL_VERT, fragment: GLSL_FRAG };

defineOp({
  type: 'glslmat', family: 'MAT', label: 'GLSL', group: 'Materials', inputs: [0, 0], help: 'Your own vertex and pixel shaders (three.js ShaderMaterial): uniforms time, color, map (a TOP), hasMap and u1–u4.',
  params: [P.code('vertex', 'Vertex shader', GLSL_VERT, 'GLSL'), P.code('fragment', 'Pixel shader', GLSL_FRAG, 'GLSL'), P.c('color', 'color', '#58a6ff', 'Values'), P.op('map', 'map (TOP)', 'TOP', 'Values'),
    P.f('u1', 'u1', 1, -10, 10, 'Values'), P.f('u2', 'u2', 0, -10, 10, 'Values'), P.f('u3', 'u3', 0, -10, 10, 'Values'), P.f('u4', 'u4', 0, -10, 10, 'Values'), P.b('transparent', 'Transparent', false, 'Values'), P.m('side', 'Sides', SIDE, 'front', 'Values')],
  cook(ctx) {
    const st = ctx.state.data;
    const code = `${ctx.p.vertex}\n----\n${ctx.p.fragment}`;
    if (st.code !== code || !st.mat) {
      st.code = code;
      st.mat?.dispose();
      st.mat = new THREE.ShaderMaterial({
        vertexShader: String(ctx.p.vertex), fragmentShader: String(ctx.p.fragment),
        uniforms: { time: { value: 0 }, color: { value: new THREE.Color() }, map: { value: null }, hasMap: { value: 0 }, u1: { value: 0 }, u2: { value: 0 }, u3: { value: 0 }, u4: { value: 0 } },
      });
    }
    const m = st.mat as THREE.ShaderMaterial;
    m.uniforms.time.value = ctx.time;
    (m.uniforms.color.value as THREE.Color).set(ctx.p.color);
    const map = texParam(ctx, 'map');
    m.uniforms.map.value = map;
    m.uniforms.hasMap.value = map ? 1 : 0;
    for (const k of ['u1', 'u2', 'u3', 'u4']) m.uniforms[k].value = Number(ctx.p[k]) || 0;
    m.transparent = !!ctx.p.transparent;
    m.side = side(ctx.p.side);
    return { mat: m };
  },
  dispose(st) {
    st.data.mat?.dispose();
  },
});

// ---------------------------------------------------------------- environment light

defineOp({
  type: 'envlight', family: 'COMP', label: 'Environment Light', group: '3D', inputs: [0, 0],
  help: 'Lights PBR materials with a picture all around (an equirectangular panorama TOP): reflections and soft light. The Render TOP uses the first one in its network; it can also be the background.',
  params: [P.op('map', 'Panorama (TOP)', 'TOP'), P.f('intensity', 'Intensity', 1, 0, 20), P.b('background', 'Show as the background', false), P.f('every', 'Update every (s, 0 = when the picture changes)', 0, 0, 60), P.pulse('update', 'Update now')],
  cook(ctx) {
    const st = ctx.state.data;
    const tex = texParam(ctx, 'map');
    st.intensity = Number(ctx.p.intensity);
    st.background = !!ctx.p.background;
    const every = Number(ctx.p.every) || 0;
    const due = !st.env || st.src !== tex || ctx.p.update || (every > 0 && ctx.time - (st.at ?? -1e9) >= every);
    if (tex && due) {
      const r = ctx.rt.live.host.renderer;
      st.pmrem ??= new THREE.PMREMGenerator(r);
      const prevMapping = tex.mapping;
      tex.mapping = THREE.EquirectangularReflectionMapping;
      st.env?.dispose();
      st.env = (st.pmrem as THREE.PMREMGenerator).fromEquirectangular(tex);
      tex.mapping = prevMapping;
      st.src = tex;
      st.at = ctx.time;
    }
    if (!tex && st.env) {
      st.env.dispose();
      st.env = null;
      st.src = null;
    }
    st.tex = tex;
    return { obj: null, chans: chans(['ready'], [st.env ? 1 : 0]) };
  },
  dispose(st) {
    st.data.env?.dispose();
    st.data.pmrem?.dispose();
  },
});

// ---------------------------------------------------------------- panel COMPs (perform mode)

defineOp({
  type: 'knob', family: 'COMP', label: 'Knob', group: 'Panels', inputs: [0, 0], help: 'A knob in perform mode (and on the Runner\'s operator panel): channel v1, the live value <id>.value, mappable to MIDI.',
  params: [P.t('label', 'Label', 'Knob'), P.f('min', 'Minimum', 0, -1e6, 1e6), P.f('max', 'Maximum', 1, -1e6, 1e6), P.f('value', 'Value', 0.5, -1e6, 1e6)],
  cook: (ctx) => ({ chans: chans(['v1'], [Number(ctx.p.value) || 0]) }),
});
defineOp({
  type: 'xypad', family: 'COMP', label: 'XY Pad', group: 'Panels', inputs: [0, 0], help: 'A square to drag a point in, in perform mode: channels x and y (live values <id>.x and <id>.y).',
  params: [P.t('label', 'Label', 'XY'), P.xy('xr', 'X range', [0, 1]), P.xy('yr', 'Y range', [0, 1]), P.f('x', 'X', 0.5, -1e6, 1e6), P.f('y', 'Y', 0.5, -1e6, 1e6)],
  cook: (ctx) => ({ chans: chans(['x', 'y'], [Number(ctx.p.x) || 0, Number(ctx.p.y) || 0]) }),
});
defineOp({
  type: 'field', family: 'COMP', label: 'Field', group: 'Panels', inputs: [0, 0], help: 'A text box in perform mode: its text (op(\'field1\').text, the live value <id>.text) and channel length.',
  params: [P.t('label', 'Label', 'Text'), P.t('text', 'Text', '')],
  cook: (ctx) => ({ text: String(ctx.p.text ?? ''), chans: chans(['length'], [String(ctx.p.text ?? '').length]) }),
});
defineOp({
  type: 'radio', family: 'COMP', label: 'Radio Buttons', group: 'Panels', inputs: [0, 0], help: 'A choice of several (one at a time) in perform mode: channel v1 is the number of the chosen one from 0 (live value <id>.value).',
  params: [P.t('label', 'Label', 'Choose'), P.t('options', 'Choices (by commas)', 'One, Two, Three'), P.f('value', 'Chosen', 0, 0, 100)],
  cook: (ctx) => ({ chans: chans(['v1'], [Math.round(Number(ctx.p.value) || 0)]), text: String(ctx.p.options ?? '').split(',').map((x) => x.trim())[Math.round(Number(ctx.p.value) || 0)] ?? '' }),
});
