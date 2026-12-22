// Still more SOPs: shapes (Rectangle, Superquad, L-System, Text, Metaball, Terrain), editing (Align,
// Blend, Boolean, Clip, Convert, Delete, Extrude, Polyreduce, Project, Smooth, Mirror, Magnet,
// Lattice, Sort), curves (Resample, Carve, Skin, Line Thick, Trail) and Trace and Wireframe.
// Lines and curves are the points in order; their geometry says so (`userData.lines`).

import * as THREE from 'three';
import { Brush, Evaluator, ADDITION, SUBTRACTION, INTERSECTION } from 'three-bvh-csg';
import { MeshBVH } from 'three-mesh-bvh';
import { MarchingCubes } from 'three/examples/jsm/objects/MarchingCubes.js';
import { SimplifyModifier } from 'three/examples/jsm/modifiers/SimplifyModifier.js';
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { defineOp, P, type CookCtx } from './types';
import { cached, inputKey, inputGeo } from './three';
import { plain, seeded } from './three2';
import { readPicture } from './tops2';

type V2 = [number, number];
const num = (v: unknown, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);
const v3 = (a: unknown, d: [number, number, number]): THREE.Vector3 => (Array.isArray(a) ? new THREE.Vector3(num(a[0]), num(a[1]), num(a[2])) : new THREE.Vector3(...d));
const key = (ctx: CookCtx) => JSON.stringify(ctx.p) + inputKey(ctx);

/** Geometry of points in order, drawn as a line through them (`strip`) or as separate pairs (`segments`). */
export function lineGeo(pos: ArrayLike<number>, kind: 'strip' | 'segments' = 'strip'): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(Float32Array.from(pos), 3));
  g.userData.points = true;
  g.userData.lines = kind;
  return g;
}

/** The input's points in order (a curve), without repeats of the same point. */
function curvePoints(g: THREE.BufferGeometry): THREE.Vector3[] {
  const a = g.attributes.position as THREE.BufferAttribute;
  const out: THREE.Vector3[] = [];
  for (let i = 0; i < a.count; i++) {
    const p = new THREE.Vector3().fromBufferAttribute(a, i);
    if (!out.length || out[out.length - 1].distanceToSquared(p) > 1e-14) out.push(p);
  }
  return out;
}

function resampleCurve(pts: THREE.Vector3[], n: number, closed = false): THREE.Vector3[] {
  if (pts.length < 2) return pts.slice();
  const list = closed ? [...pts, pts[0]] : pts;
  const len = [0];
  for (let i = 1; i < list.length; i++) len.push(len[i - 1] + list[i].distanceTo(list[i - 1]));
  const total = len[len.length - 1] || 1;
  const out: THREE.Vector3[] = [];
  let k = 0;
  for (let i = 0; i < n; i++) {
    const s = (closed ? i / n : i / Math.max(1, n - 1)) * total;
    while (k < len.length - 2 && len[k + 1] < s) k++;
    const t = (s - len[k]) / Math.max(1e-12, len[k + 1] - len[k]);
    out.push(list[k].clone().lerp(list[k + 1], Math.min(1, Math.max(0, t))));
  }
  return out;
}

// ---------------------------------------------------------------- shapes

defineOp({
  type: 'rectanglesop', family: 'SOP', label: 'Rectangle', group: 'Generators', inputs: [0, 0], help: 'A flat rectangle, with rounded corners if you like; filled, or as an outline curve.',
  params: [P.xy('size', 'Size', [1.6, 0.9]), P.f('round', 'Corner radius', 0, 0, 10), P.i('div', 'Corner divisions', 8, 1, 64), P.b('outline', 'Outline only', false)],
  cook: (ctx) => cached(ctx, JSON.stringify(ctx.p), () => {
    const [w, h] = (ctx.p.size as V2) ?? [1, 1];
    const r = Math.min(num(ctx.p.round), w / 2, h / 2);
    const s = new THREE.Shape();
    if (r > 0) {
      s.moveTo(-w / 2 + r, -h / 2);
      s.lineTo(w / 2 - r, -h / 2); s.quadraticCurveTo(w / 2, -h / 2, w / 2, -h / 2 + r);
      s.lineTo(w / 2, h / 2 - r); s.quadraticCurveTo(w / 2, h / 2, w / 2 - r, h / 2);
      s.lineTo(-w / 2 + r, h / 2); s.quadraticCurveTo(-w / 2, h / 2, -w / 2, h / 2 - r);
      s.lineTo(-w / 2, -h / 2 + r); s.quadraticCurveTo(-w / 2, -h / 2, -w / 2 + r, -h / 2);
    } else {
      s.moveTo(-w / 2, -h / 2); s.lineTo(w / 2, -h / 2); s.lineTo(w / 2, h / 2); s.lineTo(-w / 2, h / 2); s.lineTo(-w / 2, -h / 2);
    }
    if (ctx.p.outline) return lineGeo(s.getPoints(Math.round(num(ctx.p.div, 8))).flatMap((p) => [p.x, p.y, 0]));
    return new THREE.ShapeGeometry(s, Math.round(num(ctx.p.div, 8)));
  }),
});

defineOp({
  type: 'superquad', family: 'SOP', label: 'Superquad', group: 'Generators', inputs: [0, 0], help: 'A rounded shape between a sphere, a cube, a cylinder and a star (two exponents).',
  params: [P.f('e1', 'Up–down roundness', 0.4, 0.05, 4), P.f('e2', 'Around roundness', 0.4, 0.05, 4), P.xyz('size', 'Size', [1, 1, 1]), P.i('rows', 'Rows', 32, 4, 256), P.i('cols', 'Columns', 48, 4, 256)],
  cook: (ctx) => cached(ctx, JSON.stringify(ctx.p), () => {
    const g = new THREE.SphereGeometry(0.5, Math.round(num(ctx.p.cols, 48)), Math.round(num(ctx.p.rows, 32)));
    const pos = g.attributes.position as THREE.BufferAttribute;
    const [sx, sy, sz] = (ctx.p.size as number[]) ?? [1, 1, 1];
    const sp = (w: number, e: number) => Math.sign(w) * Math.pow(Math.abs(w), e);
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i) * 2, y = pos.getY(i) * 2, z = pos.getZ(i) * 2;
      const v = Math.asin(Math.max(-1, Math.min(1, y))), u = Math.atan2(z, x);
      const cv = Math.cos(v);
      pos.setXYZ(i, 0.5 * sx * sp(cv, num(ctx.p.e1, 0.4)) * sp(Math.cos(u), num(ctx.p.e2, 0.4)), 0.5 * sy * sp(Math.sin(v), num(ctx.p.e1, 0.4)), 0.5 * sz * sp(cv, num(ctx.p.e1, 0.4)) * sp(Math.sin(u), num(ctx.p.e2, 0.4)));
    }
    g.computeVertexNormals();
    return g;
  }),
});

/** Runs an L-system and draws it with a 3D turtle: segment pairs. */
export function lsystem(axiom: string, rules: Record<string, string>, iterations: number, angle: number, step: number, shrink: number): Float32Array {
  let s = axiom;
  for (let i = 0; i < iterations && s.length < 400000; i++) s = [...s].map((c) => rules[c] ?? c).join('');
  const out: number[] = [];
  let pos = new THREE.Vector3(), q = new THREE.Quaternion(), len = step;
  const stack: [THREE.Vector3, THREE.Quaternion, number][] = [];
  const a = THREE.MathUtils.degToRad(angle);
  const turn = (axis: THREE.Vector3, r: number) => q.multiply(new THREE.Quaternion().setFromAxisAngle(axis, r));
  const X = new THREE.Vector3(1, 0, 0), Y = new THREE.Vector3(0, 1, 0), Z = new THREE.Vector3(0, 0, 1);
  for (const c of s) {
    if (c === 'F' || c === 'G' || c === 'f') {
      const next = pos.clone().add(Y.clone().applyQuaternion(q).multiplyScalar(len));
      if (c !== 'f') out.push(pos.x, pos.y, pos.z, next.x, next.y, next.z);
      pos = next;
    } else if (c === '+') turn(Z, a);
    else if (c === '-') turn(Z, -a);
    else if (c === '&') turn(X, a);
    else if (c === '^') turn(X, -a);
    else if (c === '\\') turn(Y, a);
    else if (c === '/') turn(Y, -a);
    else if (c === '|') turn(Z, Math.PI);
    else if (c === '[') { stack.push([pos.clone(), q.clone(), len]); len *= shrink; }
    else if (c === ']') { const t = stack.pop(); if (t) [pos, q, len] = t; }
  }
  return Float32Array.from(out);
}

defineOp({
  type: 'lsystem', family: 'SOP', label: 'L-System', group: 'Generators', inputs: [0, 0],
  help: 'Plants, trees and fractal curves from rewriting rules (F draws, + − turn, & ^ pitch, \\ / roll, [ ] branch), as line segments.',
  params: [P.t('axiom', 'Start', 'F'), P.code('rules', 'Rules (one per line, F=…)', 'F=FF+[+F-F-F]-[-F+F+F]'), P.i('iterations', 'Generations', 4, 0, 8), P.f('angle', 'Angle (degrees)', 22.5, 0, 180), P.f('step', 'Step length', 0.05, 0.0001, 10), P.f('shrink', 'Branches shrink to', 1, 0.1, 1)],
  cook: (ctx) => cached(ctx, JSON.stringify(ctx.p), () => {
    const rules: Record<string, string> = {};
    for (const l of String(ctx.p.rules ?? '').split('\n')) { const m = /^\s*(\S)\s*=\s*(.*)$/.exec(l); if (m) rules[m[1]] = m[2].trim(); }
    return lineGeo(lsystem(String(ctx.p.axiom || 'F'), rules, Math.round(num(ctx.p.iterations, 4)), num(ctx.p.angle, 22.5), num(ctx.p.step, 0.05), num(ctx.p.shrink, 1)), 'segments');
  }),
});

/** Outlines of where a picture (w × h values, rows from the top) is above `iso`: closed loops in pixels. */
export function contours(f: ArrayLike<number>, w: number, h: number, iso: number): V2[][] {
  const at = (x: number, y: number) => (x < 0 || y < 0 || x >= w || y >= h ? -1e9 : f[y * w + x] - iso);
  const segs: [V2, V2][] = [];
  const cut = (p: V2, q: V2, a: number, b: number): V2 => { const t = a / (a - b); return [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]; };
  for (let y = -1; y < h; y++)
    for (let x = -1; x < w; x++) {
      const a = at(x, y), b = at(x + 1, y), c = at(x + 1, y + 1), d = at(x, y + 1);
      const k = (a > 0 ? 8 : 0) | (b > 0 ? 4 : 0) | (c > 0 ? 2 : 0) | (d > 0 ? 1 : 0);
      if (k === 0 || k === 15) continue;
      const T = () => cut([x, y], [x + 1, y], a, b), R = () => cut([x + 1, y], [x + 1, y + 1], b, c), B = () => cut([x, y + 1], [x + 1, y + 1], d, c), L = () => cut([x, y], [x, y + 1], a, d);
      switch (k) {
        case 1: case 14: segs.push([L(), B()]); break;
        case 2: case 13: segs.push([B(), R()]); break;
        case 3: case 12: segs.push([L(), R()]); break;
        case 4: case 11: segs.push([T(), R()]); break;
        case 6: case 9: segs.push([T(), B()]); break;
        case 7: case 8: segs.push([L(), T()]); break;
        case 5: segs.push([L(), T()], [B(), R()]); break;
        case 10: segs.push([T(), R()], [L(), B()]); break;
      }
    }
  // Chain the segments into loops.
  const kf = (p: V2) => `${Math.round(p[0] * 1024)},${Math.round(p[1] * 1024)}`;
  const ends = new Map<string, number[]>();
  segs.forEach((s, i) => { for (const p of s) { const k = kf(p); ends.set(k, [...(ends.get(k) ?? []), i]); } });
  const used = new Uint8Array(segs.length);
  const loops: V2[][] = [];
  for (let i = 0; i < segs.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    const loop: V2[] = [segs[i][0], segs[i][1]];
    for (let guard = 0; guard < segs.length; guard++) {
      const tail = loop[loop.length - 1];
      const j = (ends.get(kf(tail)) ?? []).find((n) => !used[n]);
      if (j === undefined) break;
      used[j] = 1;
      loop.push(kf(segs[j][0]) === kf(tail) ? segs[j][1] : segs[j][0]);
    }
    if (loop.length > 3) {
      if (kf(loop[0]) === kf(loop[loop.length - 1])) loop.pop();
      loops.push(loop);
    }
  }
  return loops;
}

function simplifyOpen(pts: V2[], tol: number): V2[] {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack: [number, number][] = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    let best = -1, bd = tol;
    const [ax, ay] = pts[a], [bx, by] = pts[b], dx = bx - ax, dy = by - ay, l = Math.hypot(dx, dy);
    for (let i = a + 1; i < b; i++) {
      const d = l > 1e-12 ? Math.abs((pts[i][0] - ax) * dy - (pts[i][1] - ay) * dx) / l : Math.hypot(pts[i][0] - ax, pts[i][1] - ay);
      if (d > bd) { bd = d; best = i; }
    }
    if (best >= 0) { keep[best] = 1; stack.push([a, best], [best, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}

/** Fewer points, keeping the shape within `tol` (Douglas–Peucker); `pts` is a closed loop (no repeated end point). */
export function simplify(pts: V2[], tol: number): V2[] {
  if (pts.length < 4) return pts;
  // Split the loop at the point farthest from the first, simplify both halves.
  let far = 0, fd = -1;
  pts.forEach((p, i) => { const d = Math.hypot(p[0] - pts[0][0], p[1] - pts[0][1]); if (d > fd) { fd = d; far = i; } });
  const a = simplifyOpen(pts.slice(0, far + 1), tol), b = simplifyOpen([...pts.slice(far), pts[0]], tol);
  return [...a.slice(0, -1), ...b.slice(0, -1)];
}

const area = (p: V2[]) => p.reduce((s, q, i) => { const r = p[(i + 1) % p.length]; return s + q[0] * r[1] - r[0] * q[1]; }, 0) / 2;
function inside(pt: V2, poly: V2[]): boolean {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++)
    if ((poly[i][1] > pt[1]) !== (poly[j][1] > pt[1]) && pt[0] < ((poly[j][0] - poly[i][0]) * (pt[1] - poly[i][1])) / (poly[j][1] - poly[i][1]) + poly[i][0]) c = !c;
  return c;
}

/** Loops as shapes with holes (a loop inside an odd number of others is a hole). */
export function loopsToShapes(loops: V2[][]): THREE.Shape[] {
  const depth = loops.map((l, i) => loops.filter((o, j) => j !== i && inside(l[0], o)).length);
  const shapes: { shape: THREE.Shape; loop: V2[] }[] = [];
  loops.forEach((l, i) => {
    if (depth[i] % 2) return;
    const pts = area(l) < 0 ? l : l.slice().reverse();
    shapes.push({ shape: new THREE.Shape(pts.map((p) => new THREE.Vector2(p[0], p[1]))), loop: l });
  });
  loops.forEach((l, i) => {
    if (!(depth[i] % 2)) return;
    const owner = shapes.filter((s) => inside(l[0], s.loop)).sort((a, b) => Math.abs(area(a.loop)) - Math.abs(area(b.loop)))[0];
    if (!owner) return;
    const pts = area(l) > 0 ? l : l.slice().reverse();
    owner.shape.holes.push(new THREE.Path(pts.map((p) => new THREE.Vector2(p[0], p[1]))));
  });
  return shapes.map((s) => s.shape);
}

defineOp({
  type: 'textsop', family: 'SOP', label: 'Text', group: 'Generators', inputs: [0, 0], help: '3D lettering in any installed font: flat or extruded with bevelled edges (lines split with a new line).',
  params: [P.t('text', 'Text', 'Hello'), P.t('font', 'Font', 'sans-serif'), P.b('bold', 'Bold', true), P.f('size', 'Letter height', 0.5, 0.01, 100), P.f('depth', 'Depth', 0.1, 0, 100), P.f('bevel', 'Bevel', 0.01, 0, 1),
    P.m('align', 'Align', [['center', 'Centre'], ['left', 'Left'], ['right', 'Right']]), P.f('detail', 'Detail', 1, 0.25, 4)],
  cook(ctx) {
    if (typeof document === 'undefined') return { geo: null };
    return cached(ctx, JSON.stringify(ctx.p), () => {
      const px = Math.round(96 * num(ctx.p.detail, 1));
      const lines = String(ctx.p.text ?? '').split('\n');
      const font = `${ctx.p.bold ? 'bold ' : ''}${px}px ${String(ctx.p.font || 'sans-serif')}`;
      const c = document.createElement('canvas');
      const g = c.getContext('2d', { willReadFrequently: true })!;
      g.font = font;
      const pad = Math.ceil(px * 0.2);
      const w = Math.ceil(Math.max(1, ...lines.map((l) => g.measureText(l).width))) + pad * 2, lh = Math.ceil(px * 1.25), h = lh * lines.length + pad * 2;
      c.width = w;
      c.height = h;
      g.font = font;
      g.fillStyle = '#fff';
      g.textBaseline = 'middle';
      g.textAlign = ctx.p.align === 'left' ? 'left' : ctx.p.align === 'right' ? 'right' : 'center';
      const ax = ctx.p.align === 'left' ? pad : ctx.p.align === 'right' ? w - pad : w / 2;
      lines.forEach((l, i) => g.fillText(l, ax, pad + lh * (i + 0.5)));
      const data = g.getImageData(0, 0, w, h).data;
      const f = new Float32Array(w * h);
      for (let i = 0; i < f.length; i++) f[i] = data[i * 4 + 3] / 255;
      const s = num(ctx.p.size, 0.5) / px;
      const loops = contours(f, w, h, 0.5).map((l) => simplify(l, 0.35).map(([x, y]) => [(x - w / 2) * s, (h / 2 - y) * s] as V2)).filter((l) => l.length >= 3);
      const shapes = loopsToShapes(loops);
      const depth = num(ctx.p.depth, 0.1), bevel = Math.min(num(ctx.p.bevel), depth / 2);
      const geo = depth > 0
        ? new THREE.ExtrudeGeometry(shapes, { depth, bevelEnabled: bevel > 0, bevelThickness: bevel, bevelSize: bevel * 0.7, bevelSegments: 2, curveSegments: 1 })
        : new THREE.ShapeGeometry(shapes, 1);
      geo.translate(0, 0, -depth / 2);
      geo.computeVertexNormals();
      return geo;
    });
  },
});

defineOp({
  type: 'metaball', family: 'SOP', label: 'Metaball', group: 'Generators', inputs: [0, 1], help: 'Blobs that melt together (marching cubes): around the input\'s points, or a number of drifting balls.',
  params: [P.i('balls', 'Balls (without input)', 6, 1, 64), P.f('strength', 'Ball strength', 0.6, 0.05, 4), P.f('isolation', 'Surface level', 80, 1, 400), P.i('res', 'Detail', 40, 8, 96), P.f('size', 'Size of the box', 2, 0.1, 100), P.f('speed', 'Drift speed', 0.3, 0, 5), P.i('seed', 'Seed', 1, 0, 9999)],
  cook(ctx) {
    const st = ctx.state.data;
    const res = Math.round(num(ctx.p.res, 40));
    if (!st.mc || st.res !== res) {
      st.mc = new MarchingCubes(res, new THREE.MeshBasicMaterial(), false, false, 200000);
      st.res = res;
    }
    const mc = st.mc as MarchingCubes;
    mc.isolation = num(ctx.p.isolation, 80);
    mc.reset();
    const size = num(ctx.p.size, 2), str = num(ctx.p.strength, 0.6);
    const g = inputGeo(ctx);
    if (g) {
      const a = g.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < Math.min(a.count, 256); i++) mc.addBall(0.5 + a.getX(i) / size, 0.5 + a.getY(i) / size, 0.5 + a.getZ(i) / size, str, 12);
    } else {
      const rnd = seeded(Math.round(num(ctx.p.seed, 1)));
      const t = ctx.time * num(ctx.p.speed, 0.3);
      for (let i = 0; i < Math.round(num(ctx.p.balls, 6)); i++) {
        const ph = [rnd() * 6.28, rnd() * 6.28, rnd() * 6.28], fr = [0.5 + rnd(), 0.5 + rnd(), 0.5 + rnd()];
        mc.addBall(0.5 + 0.27 * Math.sin(t * fr[0] + ph[0]), 0.5 + 0.27 * Math.sin(t * fr[1] + ph[1]), 0.5 + 0.27 * Math.cos(t * fr[2] + ph[2]), str, 12);
      }
    }
    mc.update();
    const n = (mc as any).count as number;
    const pos = (mc.geometry.attributes.position.array as Float32Array).slice(0, n * 3);
    const nor = (mc.geometry.attributes.normal.array as Float32Array).slice(0, n * 3);
    for (let i = 0; i < pos.length; i++) pos[i] *= size / 2;
    st.geo?.dispose();
    st.geo = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(pos, 3)).setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    return { geo: st.geo };
  },
  dispose(st) { (st.data.geo as THREE.BufferGeometry | undefined)?.dispose(); },
});

defineOp({
  type: 'terrain', family: 'SOP', label: 'Terrain', group: 'Generators', inputs: [0, 0], help: 'Hills and mountains: a grid lifted by layered noise (or a TOP as a height map), with optional flat water level.',
  params: [P.xy('size', 'Size', [4, 4]), P.i('div', 'Divisions', 128, 2, 1024), P.f('height', 'Height', 0.8, 0, 100), P.f('scale', 'Feature size', 1, 0.01, 100), P.i('octaves', 'Detail layers', 5, 1, 8), P.f('rough', 'Roughness', 0.5, 0.1, 0.9),
    P.f('water', 'Water level (fraction)', 0, 0, 1), P.i('seed', 'Seed', 1, 0, 9999), P.op('map', 'Height map (TOP, optional)', 'TOP')],
  cook(ctx) {
    const mapOp = ctx.p.map ? ctx.rt.resolve(String(ctx.p.map), ctx.op.id) : undefined;
    const mapRes = mapOp ? ctx.rt.cook(mapOp.id) : null;
    const d = Math.round(num(ctx.p.div, 128));
    const pic = mapRes?.tex ? readPicture(ctx, mapRes, [d + 1, d + 1], 'average', true) : null;
    return cached(ctx, JSON.stringify(ctx.p) + (pic ? `:${ctx.frame >> 3}` : ''), () => {
      const [sx, sz] = (ctx.p.size as V2) ?? [4, 4];
      const g = new THREE.PlaneGeometry(sx, sz, d, d);
      g.rotateX(-Math.PI / 2);
      const pos = g.attributes.position as THREE.BufferAttribute;
      const seed = num(ctx.p.seed, 1) * 17.31;
      const noise = (x: number, z: number) => {
        const h = (a: number, b: number) => { const v = Math.sin(a * 127.1 + b * 311.7 + seed) * 43758.5453; return v - Math.floor(v); };
        const ix = Math.floor(x), iz = Math.floor(z), fx = x - ix, fz = z - iz, ux = fx * fx * (3 - 2 * fx), uz = fz * fz * (3 - 2 * fz);
        return (h(ix, iz) * (1 - ux) + h(ix + 1, iz) * ux) * (1 - uz) + (h(ix, iz + 1) * (1 - ux) + h(ix + 1, iz + 1) * ux) * uz;
      };
      const water = num(ctx.p.water), H = num(ctx.p.height, 0.8);
      for (let i = 0; i < pos.count; i++) {
        let y: number;
        if (pic) {
          const ix = i % (d + 1), iz = Math.floor(i / (d + 1));
          const k = ((d - iz) * pic.w + Math.min(pic.w - 1, Math.round((ix / d) * (pic.w - 1)))) * 4;
          y = (pic.data[k] * 0.2126 + pic.data[k + 1] * 0.7152 + pic.data[k + 2] * 0.0722);
        } else {
          let a = 1, f = 1 / num(ctx.p.scale, 1), s = 0, norm = 0;
          for (let o = 0; o < Math.round(num(ctx.p.octaves, 5)); o++) { s += a * noise(pos.getX(i) * f + o * 7.1, pos.getZ(i) * f - o * 3.3); norm += a; a *= num(ctx.p.rough, 0.5); f *= 2; }
          y = s / norm;
        }
        pos.setY(i, Math.max(y, water) * H);
      }
      g.computeVertexNormals();
      return g;
    });
  },
});

// ---------------------------------------------------------------- editing

defineOp({
  type: 'align', family: 'SOP', label: 'Align', group: 'Filters', inputs: [1, 1], help: 'Moves the geometry so its middle (or a side) sits at the origin, on each axis, and can scale it to a size.',
  params: [P.m('x', 'Across', [['center', 'Centre'], ['min', 'Left side'], ['max', 'Right side'], ['keep', 'Keep']]), P.m('y', 'Up', [['min', 'Bottom on the floor'], ['center', 'Centre'], ['max', 'Top'], ['keep', 'Keep']]), P.m('z', 'Depth', [['center', 'Centre'], ['min', 'Back'], ['max', 'Front'], ['keep', 'Keep']]), P.f('fit', 'Scale to largest size (0 = no)', 0, 0, 1000)],
  cook(ctx) {
    const g = inputGeo(ctx);
    if (!g) return { geo: null };
    return cached(ctx, key(ctx), () => {
      const out = g.clone();
      out.computeBoundingBox();
      const b = out.boundingBox!;
      const pick = (axis: 'x' | 'y' | 'z') => { const m = String(ctx.p[axis]); return m === 'keep' ? 0 : -(m === 'min' ? b.min[axis] : m === 'max' ? b.max[axis] : (b.min[axis] + b.max[axis]) / 2); };
      out.translate(pick('x'), pick('y'), pick('z'));
      const fit = num(ctx.p.fit);
      if (fit > 0) { const s = b.getSize(new THREE.Vector3()); const k = fit / Math.max(s.x, s.y, s.z, 1e-9); out.scale(k, k, k); }
      return out;
    });
  },
});

defineOp({
  type: 'blendsop', family: 'SOP', label: 'Blend', group: 'Filters', inputs: [2, 2], help: 'Morphs between two shapes with the same points (a copy of one, changed by other SOPs): 0 = the first, 1 = the second.',
  params: [P.f('blend', 'Blend', 0.5, -1, 2)],
  cook(ctx) {
    const a = inputGeo(ctx, 0), b = inputGeo(ctx, 1);
    if (!a) return { geo: null };
    const st = ctx.state.data;
    if (!b || b.attributes.position.count !== a.attributes.position.count) return { geo: a };
    if (st.src !== a.uuid) { st.geo?.dispose(); st.geo = a.clone(); st.src = a.uuid; }
    const out = st.geo as THREE.BufferGeometry, t = num(ctx.p.blend, 0.5);
    const pa = a.attributes.position.array as Float32Array, pb = b.attributes.position.array as Float32Array, po = out.attributes.position.array as Float32Array;
    for (let i = 0; i < po.length; i++) po[i] = pa[i] + (pb[i] - pa[i]) * t;
    out.attributes.position.needsUpdate = true;
    out.computeVertexNormals();
    return { geo: out };
  },
});

const csg = new Evaluator();
csg.useGroups = false;
const brush = (g: THREE.BufferGeometry) => { const b = new Brush(plain(g)); b.updateMatrixWorld(); return b; };

defineOp({
  type: 'booleansop', family: 'SOP', label: 'Boolean', group: 'Filters', inputs: [2, 2], help: 'Union, difference or intersection of two closed shapes (carving holes, joining parts).',
  params: [P.m('op', 'Operation', [['subtract', 'First minus second'], ['union', 'Union'], ['intersect', 'Intersection']])],
  cook(ctx) {
    const a = inputGeo(ctx, 0), b = inputGeo(ctx, 1);
    if (!a || !b) return { geo: a ?? null };
    return cached(ctx, key(ctx), () => {
      const op = ctx.p.op === 'union' ? ADDITION : ctx.p.op === 'intersect' ? INTERSECTION : SUBTRACTION;
      return csg.evaluate(brush(a), brush(b), op).geometry;
    });
  },
});

defineOp({
  type: 'clipsop', family: 'SOP', label: 'Clip', group: 'Filters', inputs: [1, 1], help: 'Cuts the geometry with a plane and keeps one side (closed shapes are capped).',
  params: [P.xyz('origin', 'Plane through', [0, 0, 0]), P.xyz('dir', 'Keep the side towards', [0, 1, 0])],
  cook(ctx) {
    const g = inputGeo(ctx);
    if (!g) return { geo: null };
    return cached(ctx, key(ctx), () => {
      g.computeBoundingSphere();
      const R = (g.boundingSphere?.radius ?? 1) * 4 + 1;
      const n = v3(ctx.p.dir, [0, 1, 0]).normalize();
      if (n.lengthSq() < 1e-12) return g.clone();
      const box = new THREE.BoxGeometry(2 * R, 2 * R, 2 * R);
      const b = new Brush(plain(box));
      // A big box on the far side of the plane, cut away.
      b.position.copy(v3(ctx.p.origin, [0, 0, 0]).addScaledVector(n, -R));
      b.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), n);
      b.updateMatrixWorld();
      return csg.evaluate(brush(g), b, SUBTRACTION).geometry;
    });
  },
});

defineOp({
  type: 'convertsop', family: 'SOP', label: 'Convert', group: 'Filters', inputs: [1, 1], help: 'Surfaces to their points, to their edges (lines) or to the outline of hard edges.',
  params: [P.m('to', 'To', [['points', 'Points'], ['edges', 'All edges'], ['outline', 'Hard edges only'], ['mesh', 'Surfaces (unchanged)']]), P.f('angle', 'Hard edge angle (degrees)', 30, 1, 180)],
  cook(ctx) {
    const g = inputGeo(ctx);
    if (!g) return { geo: null };
    return cached(ctx, key(ctx), () => {
      if (ctx.p.to === 'mesh') return g.clone();
      if (ctx.p.to === 'points') {
        const m = mergeVertices(plain(g));
        const out = new THREE.BufferGeometry().setAttribute('position', m.attributes.position.clone());
        if (m.attributes.normal) out.setAttribute('normal', m.attributes.normal.clone());
        out.userData.points = true;
        return out;
      }
      const e = ctx.p.to === 'outline' ? new THREE.EdgesGeometry(g, num(ctx.p.angle, 30)) : new THREE.WireframeGeometry(g);
      return lineGeo(e.attributes.position.array as Float32Array, 'segments');
    });
  },
});

defineOp({
  type: 'deletesop', family: 'SOP', label: 'Delete', group: 'Filters', inputs: [1, 1], help: 'Removes triangles inside (or outside) a box, facing a direction, or every Nth one.',
  params: [P.m('by', 'Delete', [['box', 'Inside a box'], ['outside', 'Outside a box'], ['facing', 'Facing a direction'], ['nth', 'Every Nth triangle']]), P.xyz('center', 'Box centre', [0, 0, 0]), P.xyz('size', 'Box size', [1, 1, 1]),
    P.xyz('dir', 'Direction', [0, 1, 0]), P.f('angle', 'Within (degrees)', 45, 0, 180), P.i('nth', 'N', 2, 2, 100)],
  cook(ctx) {
    const g = inputGeo(ctx);
    if (!g) return { geo: null };
    return cached(ctx, key(ctx), () => {
      const s = plain(g);
      const pos = s.attributes.position as THREE.BufferAttribute;
      const box = new THREE.Box3().setFromCenterAndSize(v3(ctx.p.center, [0, 0, 0]), v3(ctx.p.size, [1, 1, 1]));
      const dir = v3(ctx.p.dir, [0, 1, 0]).normalize(), cosMax = Math.cos(THREE.MathUtils.degToRad(num(ctx.p.angle, 45)));
      const keep: number[] = [];
      const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), mid = new THREE.Vector3(), nrm = new THREE.Vector3();
      for (let t = 0; t < pos.count / 3; t++) {
        a.fromBufferAttribute(pos, t * 3); b.fromBufferAttribute(pos, t * 3 + 1); c.fromBufferAttribute(pos, t * 3 + 2);
        mid.copy(a).add(b).add(c).divideScalar(3);
        let del = false;
        if (ctx.p.by === 'box') del = box.containsPoint(mid);
        else if (ctx.p.by === 'outside') del = !box.containsPoint(mid);
        else if (ctx.p.by === 'facing') { nrm.subVectors(b, a).cross(c.clone().sub(a)).normalize(); del = nrm.dot(dir) >= cosMax; }
        else del = t % Math.max(2, Math.round(num(ctx.p.nth, 2))) === 0;
        if (!del) keep.push(t);
      }
      const out = new THREE.BufferGeometry();
      for (const name of Object.keys(s.attributes)) {
        const src = s.attributes[name] as THREE.BufferAttribute, n = src.itemSize;
        const arr = new Float32Array(keep.length * 3 * n);
        keep.forEach((t, i) => arr.set((src.array as Float32Array).subarray(t * 3 * n, t * 3 * n + 3 * n), i * 3 * n));
        out.setAttribute(name, new THREE.BufferAttribute(arr, n));
      }
      return out;
    });
  },
});

defineOp({
  type: 'extrudesop', family: 'SOP', label: 'Extrude', group: 'Filters', inputs: [1, 1], help: 'Gives depth to a flat outline: the input\'s points in order (a Circle, Rectangle outline, Trace or drawn curve) become a solid with bevelled edges.',
  params: [P.f('depth', 'Depth', 0.2, 0, 100), P.f('bevel', 'Bevel', 0.02, 0, 10), P.i('segments', 'Bevel steps', 3, 1, 16), P.b('center', 'Centre the depth', true)],
  cook(ctx) {
    const g = inputGeo(ctx);
    if (!g) return { geo: null };
    return cached(ctx, key(ctx), () => {
      const pts = curvePoints(g);
      if (pts.length < 3) return g.clone();
      const shapes = g.userData.lines === 'segments' ? loopsToShapes(segmentLoops(g)) : [new THREE.Shape(pts.map((p) => new THREE.Vector2(p.x, p.y)))];
      const d = num(ctx.p.depth, 0.2), bv = Math.min(num(ctx.p.bevel), d / 2);
      const out = new THREE.ExtrudeGeometry(shapes, { depth: d, bevelEnabled: bv > 0, bevelThickness: bv, bevelSize: bv, bevelSegments: Math.round(num(ctx.p.segments, 3)), curveSegments: 1 });
      if (ctx.p.center) out.translate(0, 0, -d / 2);
      out.computeVertexNormals();
      return out;
    });
  },
});

/** Line segment pairs chained into closed loops (XY). */
function segmentLoops(g: THREE.BufferGeometry): V2[][] {
  const a = g.attributes.position.array as Float32Array;
  const f: V2[][] = [];
  const segs: [V2, V2][] = [];
  for (let i = 0; i + 5 < a.length; i += 6) segs.push([[a[i], a[i + 1]], [a[i + 3], a[i + 4]]]);
  const kf = (p: V2) => `${Math.round(p[0] * 1e5)},${Math.round(p[1] * 1e5)}`;
  const used = new Uint8Array(segs.length);
  for (let i = 0; i < segs.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    const loop: V2[] = [segs[i][0], segs[i][1]];
    for (let guard = 0; guard < segs.length; guard++) {
      const t = kf(loop[loop.length - 1]);
      const j = segs.findIndex((s, k) => !used[k] && (kf(s[0]) === t || kf(s[1]) === t));
      if (j < 0) break;
      used[j] = 1;
      loop.push(kf(segs[j][0]) === t ? segs[j][1] : segs[j][0]);
    }
    if (loop.length > 3) f.push(loop);
  }
  return f;
}

defineOp({
  type: 'polyreduce', family: 'SOP', label: 'Polyreduce', group: 'Filters', inputs: [1, 1], help: 'Fewer triangles, keeping the shape: for heavy scanned models on small computers.',
  params: [P.f('keep', 'Keep (fraction of points)', 0.5, 0.01, 1)],
  cook(ctx) {
    const g = inputGeo(ctx);
    if (!g) return { geo: null };
    const st = ctx.state.data, k = key(ctx);
    if (st.k !== k) {
      // Simplifying runs in the background; the input shows until it is done.
      st.k = k;
      st.err = '';
      const m = mergeVertices(plain(g));
      const remove = Math.floor(m.attributes.position.count * (1 - num(ctx.p.keep, 0.5)));
      const ticket = (st.ticket = (st.ticket ?? 0) + 1);
      const done = (out: THREE.BufferGeometry) => { if (st.ticket !== ticket) return; out.computeVertexNormals(); if (st.geo !== out) st.geo?.dispose(); st.geo = out; };
      if (remove > 0) new SimplifyModifier().modify(m, remove).then(done).catch((e) => (st.err = String(e?.message ?? e)));
      else done(m);
    }
    if (st.err) throw new Error(st.err);
    return { geo: st.geo ?? g };
  },
});

defineOp({
  type: 'projectsop', family: 'SOP', label: 'Project', group: 'Filters', inputs: [2, 2], help: 'Moves the first input\'s points onto the second input\'s surface: along a direction (like rain on a terrain) or to the nearest place.',
  params: [P.m('how', 'How', [['dir', 'Along a direction'], ['nearest', 'To the nearest place']]), P.xyz('dir', 'Direction', [0, -1, 0]), P.f('offset', 'Then lift by', 0, -10, 10), P.b('keepmiss', 'Keep points that miss', true)],
  cook(ctx) {
    const a = inputGeo(ctx, 0), b = inputGeo(ctx, 1);
    if (!a || !b) return { geo: a ?? null };
    return cached(ctx, key(ctx), () => {
      const target = plain(b);
      const bvh = new MeshBVH(target);
      const out = a.clone();
      const pos = out.attributes.position as THREE.BufferAttribute;
      const dir = v3(ctx.p.dir, [0, -1, 0]).normalize();
      const ray = new THREE.Ray(), p = new THREE.Vector3(), hit = { point: new THREE.Vector3(), distance: 0, faceIndex: 0 } as any;
      const off = num(ctx.p.offset);
      for (let i = 0; i < pos.count; i++) {
        p.fromBufferAttribute(pos, i);
        if (ctx.p.how === 'nearest') {
          const r = bvh.closestPointToPoint(p, hit);
          if (r) pos.setXYZ(i, r.point.x - dir.x * off, r.point.y - dir.y * off, r.point.z - dir.z * off);
          continue;
        }
        ray.origin.copy(p).addScaledVector(dir, -1e4);
        ray.direction.copy(dir);
        const h = bvh.raycastFirst(ray, THREE.DoubleSide);
        if (h) pos.setXYZ(i, h.point.x - dir.x * off, h.point.y - dir.y * off, h.point.z - dir.z * off);
      }
      pos.needsUpdate = true;
      out.computeVertexNormals();
      return out;
    });
  },
});

defineOp({
  type: 'smoothsop', family: 'SOP', label: 'Smooth', group: 'Filters', inputs: [1, 1], help: 'Smooths bumps by moving every point towards its neighbours (several passes).',
  params: [P.i('iterations', 'Passes', 4, 1, 100), P.f('strength', 'Strength', 0.5, 0, 1)],
  cook(ctx) {
    const g = inputGeo(ctx);
    if (!g) return { geo: null };
    return cached(ctx, key(ctx), () => {
      const m = mergeVertices(plain(g));
      const pos = m.attributes.position as THREE.BufferAttribute, idx = m.index!;
      const n = pos.count, nb: Set<number>[] = Array.from({ length: n }, () => new Set());
      for (let t = 0; t < idx.count; t += 3) {
        const a = idx.getX(t), b = idx.getX(t + 1), c = idx.getX(t + 2);
        nb[a].add(b).add(c); nb[b].add(a).add(c); nb[c].add(a).add(b);
      }
      let cur = Float32Array.from(pos.array as Float32Array);
      const k = num(ctx.p.strength, 0.5);
      for (let it = 0; it < Math.round(num(ctx.p.iterations, 4)); it++) {
        const next = Float32Array.from(cur);
        for (let i = 0; i < n; i++) {
          if (!nb[i].size) continue;
          let x = 0, y = 0, z = 0;
          for (const j of nb[i]) { x += cur[j * 3]; y += cur[j * 3 + 1]; z += cur[j * 3 + 2]; }
          const s = nb[i].size;
          next[i * 3] += (x / s - cur[i * 3]) * k; next[i * 3 + 1] += (y / s - cur[i * 3 + 1]) * k; next[i * 3 + 2] += (z / s - cur[i * 3 + 2]) * k;
        }
        cur = next;
      }
      (pos.array as Float32Array).set(cur);
      m.computeVertexNormals();
      return m;
    });
  },
});

defineOp({
  type: 'mirrorsop', family: 'SOP', label: 'Mirror', group: 'Filters', inputs: [1, 1], help: 'Adds a mirror image across a plane (symmetrical models from half of one).',
  params: [P.m('axis', 'Mirror across', [['x', 'Left–right (X)'], ['y', 'Up–down (Y)'], ['z', 'Front–back (Z)']]), P.f('at', 'Plane at', 0, -100, 100), P.b('keep', 'Keep the original', true)],
  cook(ctx) {
    const g = inputGeo(ctx);
    if (!g) return { geo: null };
    return cached(ctx, key(ctx), () => {
      const a = plain(g), b = a.clone();
      const ax = ctx.p.axis === 'y' ? 1 : ctx.p.axis === 'z' ? 2 : 0, at = num(ctx.p.at);
      const pos = b.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < pos.count; i++) pos.setComponent(i, ax, 2 * at - pos.getComponent(i, ax));
      // Reflection turns triangles inside out: swap two corners of each.
      for (const name of Object.keys(b.attributes)) {
        const at2 = b.attributes[name] as THREE.BufferAttribute, n = at2.itemSize, arr = at2.array as Float32Array;
        for (let t = 0; t < at2.count / 3; t++) for (let k = 0; k < n; k++) { const i1 = (t * 3 + 1) * n + k, i2 = (t * 3 + 2) * n + k; [arr[i1], arr[i2]] = [arr[i2], arr[i1]]; }
      }
      b.computeVertexNormals();
      if (!ctx.p.keep) return b;
      const out = new THREE.BufferGeometry();
      for (const name of Object.keys(a.attributes)) {
        const x = a.attributes[name] as THREE.BufferAttribute, y = b.attributes[name] as THREE.BufferAttribute;
        const arr = new Float32Array(x.array.length + y.array.length);
        arr.set(x.array as Float32Array);
        arr.set(y.array as Float32Array, x.array.length);
        out.setAttribute(name, new THREE.BufferAttribute(arr, x.itemSize));
      }
      return out;
    });
  },
});

defineOp({
  type: 'magnet', family: 'SOP', label: 'Magnet', group: 'Filters', inputs: [1, 1], help: 'Pulls (or pushes) the points near a spot, fading with distance — a soft dent or bulge.',
  params: [P.xyz('center', 'Spot', [0, 0, 0]), P.f('radius', 'Reach', 0.5, 0.001, 100), P.f('strength', 'Strength (− pushes)', 0.3, -10, 10), P.m('mode', 'Moves points', [['toward', 'Towards the spot'], ['normal', 'Along their normals']])],
  cook(ctx) {
    const g = inputGeo(ctx);
    if (!g) return { geo: null };
    return cached(ctx, key(ctx), () => {
      const out = g.clone();
      if (!out.attributes.normal) out.computeVertexNormals();
      const pos = out.attributes.position as THREE.BufferAttribute, nor = out.attributes.normal as THREE.BufferAttribute;
      const c = v3(ctx.p.center, [0, 0, 0]), R = num(ctx.p.radius, 0.5), k = num(ctx.p.strength, 0.3);
      const p = new THREE.Vector3(), n = new THREE.Vector3();
      for (let i = 0; i < pos.count; i++) {
        p.fromBufferAttribute(pos, i);
        const d = p.distanceTo(c);
        if (d >= R) continue;
        const f = Math.pow(1 - d / R, 2) * (3 - 2 * (1 - d / R)) * k;
        if (ctx.p.mode === 'normal') { n.fromBufferAttribute(nor, i); p.addScaledVector(n, f); }
        else p.lerp(c, Math.max(-5, Math.min(1, f)));
        pos.setXYZ(i, p.x, p.y, p.z);
      }
      out.computeVertexNormals();
      return out;
    });
  },
});

defineOp({
  type: 'lattice', family: 'SOP', label: 'Lattice', group: 'Filters', inputs: [1, 1], help: 'Bends the whole shape by moving the eight corners of a box around it (free-form deformation).',
  params: [P.xyz('c0', 'Corner left-bottom-back', [0, 0, 0]), P.xyz('c1', 'Corner right-bottom-back', [0, 0, 0]), P.xyz('c2', 'Corner left-top-back', [0, 0, 0]), P.xyz('c3', 'Corner right-top-back', [0, 0, 0]),
    P.xyz('c4', 'Corner left-bottom-front', [0, 0, 0]), P.xyz('c5', 'Corner right-bottom-front', [0, 0, 0]), P.xyz('c6', 'Corner left-top-front', [0.2, 0.2, 0]), P.xyz('c7', 'Corner right-top-front', [0, 0, 0])],
  cook(ctx) {
    const g = inputGeo(ctx);
    if (!g) return { geo: null };
    return cached(ctx, key(ctx), () => {
      const out = g.clone();
      out.computeBoundingBox();
      const b = out.boundingBox!, s = b.getSize(new THREE.Vector3());
      const off = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => v3(ctx.p[`c${i}`], [0, 0, 0]));
      const pos = out.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < pos.count; i++) {
        const u = s.x ? (pos.getX(i) - b.min.x) / s.x : 0, v = s.y ? (pos.getY(i) - b.min.y) / s.y : 0, w = s.z ? (pos.getZ(i) - b.min.z) / s.z : 0;
        const d = new THREE.Vector3();
        for (let k = 0; k < 8; k++) d.addScaledVector(off[k], (k & 1 ? u : 1 - u) * (k & 2 ? v : 1 - v) * (k & 4 ? w : 1 - w));
        pos.setXYZ(i, pos.getX(i) + d.x, pos.getY(i) + d.y, pos.getZ(i) + d.z);
      }
      out.computeVertexNormals();
      return out;
    });
  },
});

defineOp({
  type: 'sortsop', family: 'SOP', label: 'Sort', group: 'Filters', inputs: [1, 1], help: 'Puts the points (of points or curves) in another order: along an axis, by distance to a spot, shuffled or reversed.',
  params: [P.m('by', 'Order', [['x', 'Along X'], ['y', 'Along Y'], ['z', 'Along Z'], ['dist', 'Distance to a spot'], ['random', 'Shuffled'], ['reverse', 'Reversed']]), P.xyz('spot', 'Spot', [0, 0, 0]), P.i('seed', 'Seed', 1, 0, 9999)],
  cook(ctx) {
    const g = inputGeo(ctx);
    if (!g) return { geo: null };
    return cached(ctx, key(ctx), () => {
      const pos = g.attributes.position as THREE.BufferAttribute;
      const idx = Array.from({ length: pos.count }, (_, i) => i);
      const c = v3(ctx.p.spot, [0, 0, 0]);
      const by = String(ctx.p.by);
      if (by === 'reverse') idx.reverse();
      else if (by === 'random') { const r = seeded(num(ctx.p.seed, 1)); for (let i = idx.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [idx[i], idx[j]] = [idx[j], idx[i]]; } }
      else {
        const k = (i: number) => (by === 'dist' ? Math.hypot(pos.getX(i) - c.x, pos.getY(i) - c.y, pos.getZ(i) - c.z) : pos.getComponent(i, by === 'y' ? 1 : by === 'z' ? 2 : 0));
        idx.sort((a, b) => k(a) - k(b));
      }
      const out = new THREE.BufferGeometry();
      for (const name of Object.keys(g.attributes)) {
        const a = g.attributes[name] as THREE.BufferAttribute, n = a.itemSize, arr = new Float32Array(idx.length * n);
        idx.forEach((s, i) => { for (let k = 0; k < n; k++) arr[i * n + k] = a.getComponent(s, k); });
        out.setAttribute(name, new THREE.BufferAttribute(arr, n));
      }
      out.userData = { ...g.userData };
      return out;
    });
  },
});

// ---------------------------------------------------------------- curves

defineOp({
  type: 'resamplesop', family: 'SOP', label: 'Resample', group: 'Curves', inputs: [1, 1], help: 'The input\'s points in order (a curve) as N points evenly spaced along it, optionally smoothed into a curve.',
  params: [P.i('points', 'Points', 64, 2, 100000), P.b('closed', 'Closed (back to the start)', false), P.b('smooth', 'Smooth curve through the points', false)],
  cook(ctx) {
    const g = inputGeo(ctx);
    if (!g) return { geo: null };
    return cached(ctx, key(ctx), () => {
      let pts = curvePoints(g);
      if (ctx.p.smooth && pts.length > 2) pts = new THREE.CatmullRomCurve3(pts, !!ctx.p.closed).getPoints(Math.max(pts.length * 8, 64));
      return lineGeo(resampleCurve(pts, Math.round(num(ctx.p.points, 64)), !!ctx.p.closed).flatMap((p) => [p.x, p.y, p.z]));
    });
  },
});

defineOp({
  type: 'carve', family: 'SOP', label: 'Carve', group: 'Curves', inputs: [1, 1], help: 'A part of a curve, from one fraction of its length to another (animate To to draw a line on).',
  params: [P.f('from', 'From', 0), P.f('to', 'To', 1)],
  cook(ctx) {
    const g = inputGeo(ctx);
    if (!g) return { geo: null };
    return cached(ctx, key(ctx), () => {
      const pts = curvePoints(g);
      const fine = resampleCurve(pts, Math.max(2, pts.length * 4));
      const a = Math.max(0, Math.min(1, num(ctx.p.from))), b = Math.max(a, Math.min(1, num(ctx.p.to, 1)));
      const i0 = Math.floor(a * (fine.length - 1)), i1 = Math.ceil(b * (fine.length - 1));
      return lineGeo(fine.slice(i0, Math.max(i0 + 2, i1 + 1)).flatMap((p) => [p.x, p.y, p.z]));
    });
  },
});

defineOp({
  type: 'skin', family: 'SOP', label: 'Skin', group: 'Curves', inputs: [2, 4], help: 'A surface stretched across two to four curves in order (a loft: vases, wings, ribbons).',
  params: [P.i('points', 'Points along each curve', 64, 2, 2048), P.i('steps', 'Steps between curves', 8, 1, 64), P.b('closed', 'Curves are closed loops', false)],
  cook(ctx) {
    const curves = ctx.inputs.map((x) => x?.geo).filter(Boolean) as THREE.BufferGeometry[];
    if (curves.length < 2) return { geo: curves[0] ?? null };
    return cached(ctx, key(ctx), () => {
      const n = Math.round(num(ctx.p.points, 64)), closed = !!ctx.p.closed;
      const rows = curves.map((c) => resampleCurve(curvePoints(c), n, closed));
      const steps = Math.round(num(ctx.p.steps, 8));
      const spine: THREE.Vector3[][] = [];
      for (let r = 0; r < rows.length - 1; r++) for (let s = 0; s < steps + (r === rows.length - 2 ? 1 : 0); s++) spine.push(rows[r].map((p, i) => p.clone().lerp(rows[r + 1][i], s / steps)));
      const cols = closed ? n + 1 : n;
      const pos: number[] = [], idx: number[] = [], uv: number[] = [];
      spine.forEach((row, j) => { for (let i = 0; i < cols; i++) { const p = row[i % n]; pos.push(p.x, p.y, p.z); uv.push(i / (cols - 1), j / (spine.length - 1)); } });
      for (let j = 0; j < spine.length - 1; j++) for (let i = 0; i < cols - 1; i++) { const a = j * cols + i, b = a + 1, c = a + cols, d = c + 1; idx.push(a, c, b, b, c, d); }
      const out = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)).setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      out.setIndex(idx);
      out.computeVertexNormals();
      return out;
    });
  },
});

defineOp({
  type: 'linethick', family: 'SOP', label: 'Line Thick', group: 'Curves', inputs: [1, 1], help: 'Turns a curve into a flat ribbon of a width (lines that stay thick, for any renderer), or a round tube.',
  params: [P.f('width', 'Width', 0.05, 0.0001, 100), P.m('shape', 'Shape', [['ribbon', 'Flat ribbon (faces the front)'], ['tube', 'Round tube']]), P.i('sides', 'Tube sides', 8, 3, 64)],
  cook(ctx) {
    const g = inputGeo(ctx);
    if (!g) return { geo: null };
    return cached(ctx, key(ctx), () => {
      const pts = curvePoints(g);
      if (pts.length < 2) return g.clone();
      if (ctx.p.shape === 'tube') return new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts, false, 'catmullrom', 0), Math.max(2, pts.length * 2), num(ctx.p.width, 0.05) / 2, Math.round(num(ctx.p.sides, 8)), false);
      const w = num(ctx.p.width, 0.05) / 2, pos: number[] = [], idx: number[] = [];
      pts.forEach((p, i) => {
        const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
        const t = b.clone().sub(a).normalize(), side = new THREE.Vector3(-t.y, t.x, 0).normalize().multiplyScalar(w);
        if (side.lengthSq() < 1e-12) side.set(0, w, 0);
        pos.push(p.x + side.x, p.y + side.y, p.z, p.x - side.x, p.y - side.y, p.z);
        if (i) { const k = i * 2; idx.push(k - 2, k - 1, k, k, k - 1, k + 1); }
      });
      const out = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      out.setIndex(idx);
      out.computeVertexNormals();
      return out;
    });
  },
});

defineOp({
  type: 'trailsop', family: 'SOP', label: 'Trail', group: 'Curves', inputs: [1, 1], help: 'Where the input\'s points have been over the last frames: one trail line per point (moving objects, particles).',
  params: [P.i('length', 'Frames kept', 30, 2, 1000), P.i('max', 'Points followed (first N)', 64, 1, 4096)],
  cook(ctx) {
    const g = inputGeo(ctx);
    const st = ctx.state.data;
    if (!g) return { geo: null };
    const n = Math.min(g.attributes.position.count, Math.round(num(ctx.p.max, 64))), L = Math.round(num(ctx.p.length, 30));
    if (!st.hist || st.n !== n || st.L !== L) { st.hist = []; st.n = n; st.L = L; }
    if (st.frame !== ctx.frame) {
      st.frame = ctx.frame;
      (st.hist as Float32Array[]).unshift(Float32Array.from((g.attributes.position.array as Float32Array).subarray(0, n * 3)));
      if (st.hist.length > L) st.hist.length = L;
    }
    const hist = st.hist as Float32Array[];
    const seg: number[] = [];
    for (let i = 0; i < n; i++) for (let k = 0; k + 1 < hist.length; k++) seg.push(hist[k][i * 3], hist[k][i * 3 + 1], hist[k][i * 3 + 2], hist[k + 1][i * 3], hist[k + 1][i * 3 + 1], hist[k + 1][i * 3 + 2]);
    st.geo?.dispose();
    st.geo = lineGeo(seg, 'segments');
    return { geo: st.geo };
  },
});

defineOp({
  type: 'tracesop', family: 'SOP', label: 'Trace', group: 'Curves', inputs: [0, 0], help: 'Outlines of a TOP\'s bright (or opaque) shapes as flat surfaces or lines: logos, silhouettes, drawings.',
  params: [P.op('top', 'TOP', 'TOP'), P.f('threshold', 'Brighter than', 0.5), P.m('use', 'Use', [['luma', 'Brightness'], ['alpha', 'Alpha']]), P.i('size', 'Picture width it looks at', 256, 32, 1024),
    P.f('smooth', 'Simplify (pixels)', 0.6, 0, 5), P.f('width', 'Width', 2, 0.01, 100), P.m('out', 'Gives', [['fill', 'Filled shapes'], ['lines', 'Outlines']])],
  cook(ctx) {
    const o = ctx.p.top ? ctx.rt.resolve(String(ctx.p.top), ctx.op.id) : undefined;
    const res = o ? ctx.rt.cook(o.id) : null;
    if (!res?.tex) return { geo: null };
    const W = Math.round(num(ctx.p.size, 256)), H = Math.max(2, Math.round((W * (res.h ?? 1)) / Math.max(1, res.w ?? 1)));
    const pic = readPicture(ctx, res, [W, H], 'average', true);
    if (!pic) return { geo: null };
    const sig = `${ctx.frame >> 2}`;
    return cached(ctx, JSON.stringify(ctx.p) + sig, () => {
      const f = new Float32Array(pic.w * pic.h);
      // readPicture rows run from the bottom: flip to rows from the top.
      for (let y = 0; y < pic.h; y++) for (let x = 0; x < pic.w; x++) {
        const k = ((pic.h - 1 - y) * pic.w + x) * 4;
        f[y * pic.w + x] = ctx.p.use === 'alpha' ? pic.data[k + 3] : pic.data[k] * 0.2126 + pic.data[k + 1] * 0.7152 + pic.data[k + 2] * 0.0722;
      }
      const s = num(ctx.p.width, 2) / pic.w;
      const loops = contours(f, pic.w, pic.h, num(ctx.p.threshold, 0.5)).map((l) => simplify(l, num(ctx.p.smooth, 0.6)).map(([x, y]) => [(x - pic.w / 2) * s, (pic.h / 2 - y) * s] as V2)).filter((l) => l.length >= 3);
      if (ctx.p.out === 'lines') return lineGeo(loops.flatMap((l) => l.flatMap((p, i) => { const q = l[(i + 1) % l.length]; return [p[0], p[1], 0, q[0], q[1], 0]; })), 'segments');
      return new THREE.ShapeGeometry(loopsToShapes(loops), 1);
    });
  },
});

defineOp({
  type: 'wireframesop', family: 'SOP', label: 'Wireframe', group: 'Filters', inputs: [1, 1], help: 'Every edge as a thin tube (and every corner as a ball): a wire model that renders like solid geometry.',
  params: [P.f('radius', 'Wire thickness', 0.01, 0.0001, 10), P.i('sides', 'Sides', 6, 3, 32), P.b('joints', 'Balls at the corners', true), P.f('angle', 'Only edges sharper than (degrees, 0 = all)', 0, 0, 180)],
  cook(ctx) {
    const g = inputGeo(ctx);
    if (!g) return { geo: null };
    return cached(ctx, key(ctx), () => {
      const e = num(ctx.p.angle) > 0 ? new THREE.EdgesGeometry(g, num(ctx.p.angle)) : new THREE.EdgesGeometry(g, 0.01);
      const a = e.attributes.position.array as Float32Array;
      const r = num(ctx.p.radius, 0.01), sides = Math.round(num(ctx.p.sides, 6));
      const parts: THREE.BufferGeometry[] = [];
      const corners = new Map<string, THREE.Vector3>();
      const up = new THREE.Vector3(0, 1, 0);
      for (let i = 0; i + 5 < a.length && parts.length < 20000; i += 6) {
        const p = new THREE.Vector3(a[i], a[i + 1], a[i + 2]), q = new THREE.Vector3(a[i + 3], a[i + 4], a[i + 5]);
        const len = p.distanceTo(q);
        if (len < 1e-9) continue;
        const c = new THREE.CylinderGeometry(r, r, len, sides, 1, true);
        c.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(up, q.clone().sub(p).normalize()));
        c.translate((p.x + q.x) / 2, (p.y + q.y) / 2, (p.z + q.z) / 2);
        parts.push(plain(c));
        for (const v of [p, q]) corners.set(`${v.x.toFixed(5)},${v.y.toFixed(5)},${v.z.toFixed(5)}`, v);
      }
      if (ctx.p.joints) for (const v of corners.values()) { const s = new THREE.SphereGeometry(r * 1.4, sides, Math.max(3, sides >> 1)); s.translate(v.x, v.y, v.z); parts.push(plain(s)); }
      const total = parts.reduce((s, x) => s + x.attributes.position.count, 0);
      const out = new THREE.BufferGeometry();
      for (const name of ['position', 'normal', 'uv']) {
        const n = name === 'uv' ? 2 : 3, arr = new Float32Array(total * n);
        let o = 0;
        for (const x of parts) { arr.set(x.attributes[name].array as Float32Array, o); o += x.attributes[name].array.length; }
        out.setAttribute(name, new THREE.BufferAttribute(arr, n));
      }
      return out;
    });
  },
});
