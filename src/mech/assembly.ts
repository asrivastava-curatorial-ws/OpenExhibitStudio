// Assemblies: where each component is. Grounded components (and ones no joint moves) stay where they are placed;
// a joint puts its child's joint origin onto its parent's (their Z axes facing each other, so faces meet; Flip
// turns it round), then moves it by the joint's value: turning about Z, sliding along Z, or both, or on a plane.
// Linked joints follow another joint (gears: a ratio; rack and pinion: mm per degree).
// A joint whose child is already placed closes a loop (a four-bar linkage, a crank and slider): the joints marked
// solved take the values that make it fit (least squares on the mismatch, from the last values found).

import * as THREE from 'three';
import type { MechAssembly, Joint, JointOrigin, Component } from '../shared/mech';

const D = Math.PI / 180;

/** A joint origin as a matrix (component coordinates → the origin's frame). */
export function originMatrix(o: JointOrigin): THREE.Matrix4 {
  const z = new THREE.Vector3(...o.z).normalize();
  let x = new THREE.Vector3(...o.x);
  x.sub(z.clone().multiplyScalar(x.dot(z)));
  if (x.lengthSq() < 1e-12) x = Math.abs(z.x) < 0.9 ? new THREE.Vector3(1, 0, 0).sub(z.clone().multiplyScalar(z.x)) : new THREE.Vector3(0, 1, 0).sub(z.clone().multiplyScalar(z.y));
  x.normalize();
  const y = new THREE.Vector3().crossVectors(z, x);
  return new THREE.Matrix4().makeBasis(x, y, z).setPosition(...o.at);
}

/** A component's own placement: translation then rotations about X, Y, Z (degrees). */
export function placeMatrix(c: Component): THREE.Matrix4 {
  const [x, y, z, rx, ry, rz] = c.place;
  return new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx * D, ry * D, rz * D, 'XYZ')), new THREE.Vector3(1, 1, 1));
}

/** The joint's own motion at its value(s). */
export function motionMatrix(j: Joint, value = j.value, value2 = j.value2 ?? 0): THREE.Matrix4 {
  const m = new THREE.Matrix4();
  switch (j.kind) {
    case 'revolute': return m.makeRotationZ(value * D);
    case 'slider': return m.makeTranslation(0, 0, value);
    case 'cylindrical': return m.makeRotationZ(value * D).multiply(new THREE.Matrix4().makeTranslation(0, 0, value2));
    case 'ball': return m.makeRotationZ(value * D).multiply(new THREE.Matrix4().makeRotationX(value2 * D));
    case 'planar': return m.makeTranslation(value, value2, 0);
    default: return m;
  }
}

/** Joint values with links followed (a gear turns its partner by the ratio), clamped to their limits. */
export function jointValues(asm: MechAssembly, overrides: Record<string, number> = {}): Map<string, [number, number]> {
  const out = new Map<string, [number, number]>();
  const byId = new Map(asm.joints.map((j) => [j.id, j]));
  const clamp = (j: Joint, v: number) => Math.min(j.max ?? Infinity, Math.max(j.min ?? -Infinity, v));
  const visit = (j: Joint, depth = 0): [number, number] => {
    const got = out.get(j.id);
    if (got) return got;
    let v = overrides[j.id] ?? j.value;
    const src = j.link ? byId.get(j.link.joint) : undefined;
    if (src && depth < 20 && overrides[j.id] === undefined) v = visit(src, depth + 1)[0] * j.link!.ratio + (j.link!.offset ?? 0);
    const r: [number, number] = [j.solved ? v : clamp(j, v), overrides[`${j.id}:2`] ?? j.value2 ?? 0];
    out.set(j.id, r);
    return r;
  };
  for (const j of asm.joints) visit(j);
  return out;
}

export interface Solved {
  /** Component id → its matrix (component coordinates → assembly). */
  matrices: Map<string, THREE.Matrix4>;
  /** Joints left out of the tree: ones that close loops, and ones that join nothing. */
  ignored: string[];
  /** Values found for solved joints (a second value as id:2). */
  values: Record<string, number>;
  /** Loop-closing joints that do not fit (the mechanism cannot reach this position, or nothing is solved). */
  open: string[];
}

const TWO = new Set<Joint['kind']>(['cylindrical', 'ball', 'planar']);

/** How far a loop-closing joint is from fitting: its two frames as the joint would put them, compared. */
function mismatch(j: Joint, mats: Map<string, THREE.Matrix4>, out: number[], scale: number) {
  const P = mats.get(j.parent), C = mats.get(j.child);
  if (!P || !C) return;
  const fa = P.clone().multiply(originMatrix(j.a));
  const fc = C.clone().multiply(originMatrix(j.b)).multiply(new THREE.Matrix4().makeRotationX(j.flip ? 0 : Math.PI));
  const e = fa.invert().multiply(fc).elements;
  // The relative frame must be the joint's own motion: what that motion cannot do is the mismatch.
  const px = e[12], py = e[13], pz = e[14], zx = e[8] * scale, zy = e[9] * scale, xy = e[1] * scale;
  switch (j.kind) {
    case 'revolute': out.push(px, py, pz, zx, zy); break;
    case 'slider': out.push(px, py, zx, zy, xy); break;
    case 'cylindrical': out.push(px, py, zx, zy); break;
    case 'ball': out.push(px, py, pz); break;
    case 'planar': out.push(pz, zx, zy); break;
    default: out.push(px, py, pz, zx, zy, xy);
  }
}

/** Solve n×n (small) by Gaussian elimination with pivoting; null when singular. */
function solveLinear(A: number[][], b: number[]): number[] | null {
  const n = b.length, M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
    if (Math.abs(M[piv][c]) < 1e-14) return null;
    [M[c], M[piv]] = [M[piv], M[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const k = M[r][c] / M[c][c];
      for (let q = c; q <= n; q++) M[r][q] -= k * M[c][q];
    }
  }
  return M.map((r, i) => r[n] / r[i]);
}

/** The joint that moves each component (the first one), joints that close loops (their child is already moved
 *  by an earlier joint, or grounded) and joints that join nothing. */
function treeOf(asm: MechAssembly): { childJoint: Map<string, Joint>; closing: Joint[]; ignored: string[] } {
  const comps = new Map(asm.components.map((c) => [c.id, c]));
  const childJoint = new Map<string, Joint>();
  const closing: Joint[] = [];
  const ignored: string[] = [];
  for (const j of asm.joints) {
    if (!comps.has(j.parent) || !comps.has(j.child) || j.parent === j.child) { ignored.push(j.id); continue; }
    if (childJoint.has(j.child) || comps.get(j.child)!.grounded) { ignored.push(j.id); closing.push(j); continue; }
    childJoint.set(j.child, j);
  }
  return { childJoint, closing, ignored };
}

/** Loop-closing joints, each with the tree joints around its loop (in the assembly's order). */
export function loopsOf(asm: MechAssembly): Map<string, string[]> {
  const { childJoint, closing } = treeOf(asm);
  const up = (id: string): string[] => {
    const out: string[] = [], seen = new Set<string>();
    for (let c = id; !seen.has(c); ) {
      seen.add(c);
      const j = childJoint.get(c);
      if (!j) break;
      out.push(j.id);
      c = j.parent;
    }
    return out;
  };
  const order = new Map(asm.joints.map((j, i) => [j.id, i]));
  const loops = new Map<string, string[]>();
  for (const j of closing) {
    const a = up(j.parent), b = up(j.child), both = new Set(a.filter((x) => b.includes(x)));
    loops.set(j.id, [...a, ...b].filter((x) => !both.has(x)).sort((x, y) => order.get(x)! - order.get(y)!));
  }
  return loops;
}

/** Where each component is. Overrides set joint values (id, or id:2 for a second value); guess starts solved joints
 *  somewhere (the last values found keep a linkage on the same branch). */
export function solveAssembly(asm: MechAssembly, overrides: Record<string, number> = {}, guess: Record<string, number> = {}): Solved {
  const comps = new Map(asm.components.map((c) => [c.id, c]));
  const { childJoint, closing, ignored } = treeOf(asm);
  const placeAll = (ov: Record<string, number>): Map<string, THREE.Matrix4> => {
    const matrices = new Map<string, THREE.Matrix4>();
    const values = jointValues(asm, ov);
    const busy = new Set<string>();
    const place = (id: string): THREE.Matrix4 => {
      const got = matrices.get(id);
      if (got) return got;
      const c = comps.get(id)!;
      const j = childJoint.get(id);
      if (!j || busy.has(id)) {
        const m = placeMatrix(c);
        matrices.set(id, m);
        return m;
      }
      busy.add(id);
      const parent = place(j.parent);
      busy.delete(id);
      const [v, v2] = values.get(j.id) ?? [j.value, j.value2 ?? 0];
      const facing = new THREE.Matrix4().makeRotationX(j.flip ? 0 : Math.PI);
      const m = parent.clone().multiply(originMatrix(j.a)).multiply(motionMatrix(j, v, v2)).multiply(facing).multiply(originMatrix(j.b).invert());
      matrices.set(id, m);
      return m;
    };
    for (const c of asm.components) place(c.id);
    return matrices;
  };
  const ov: Record<string, number> = { ...overrides };
  const found: Record<string, number> = {};
  const open: string[] = [];
  if (closing.length) {
    // The unknowns: solved joints in the tree (not driven by a link or by the caller).
    const vars: string[] = [];
    for (const j of asm.joints) {
      if (!j.solved || j.link || j.kind === 'rigid' || childJoint.get(j.child) !== j) continue;
      if (overrides[j.id] === undefined) vars.push(j.id);
      if (TWO.has(j.kind) && overrides[`${j.id}:2`] === undefined) vars.push(`${j.id}:2`);
    }
    const byId = new Map(asm.joints.map((j) => [j.id, j]));
    const start = (k: string) => { const [id, two] = k.split(':'); const j = byId.get(id)!; return guess[k] ?? (two ? j.value2 ?? 0 : j.value); };
    let x = vars.map(start);
    const size = Math.max(10, ...asm.components.map((c) => Math.hypot(c.place[0], c.place[1], c.place[2])));
    const resid = (xs: number[]) => {
      const o = { ...ov };
      vars.forEach((k, i) => (o[k] = xs[i]));
      const out: number[] = [];
      const mats = placeAll(o);
      for (const j of closing) mismatch(j, mats, out, size);
      return out;
    };
    const sq = (r: number[]) => r.reduce((a, v) => a + v * v, 0);
    let r = resid(x), f = sq(r), lambda = 1e-3;
    for (let it = 0; it < 80 && vars.length && f > 1e-12; it++) {
      const J = x.map((xi, i) => {
        const h = 1e-5 * (1 + Math.abs(xi)), x2 = x.slice();
        x2[i] += h;
        return resid(x2).map((v, m) => (v - r[m]) / h);
      });
      const n = x.length;
      const A = J.map((ci) => J.map((ck) => ci.reduce((a, v, m) => a + v * ck[m], 0)));
      const g = J.map((ci) => ci.reduce((a, v, m) => a + v * r[m], 0));
      let better = false;
      for (let tries = 0; tries < 12; tries++) {
        const d = solveLinear(A.map((row, i) => row.map((v, k) => (i === k ? v + lambda * (v + 1e-9) : v))), g.map((v) => -v));
        if (d) {
          const x2 = x.map((v, i) => v + d[i]), r2 = resid(x2), f2 = sq(r2);
          if (f2 < f) { x = x2; r = r2; better = f - f2 > 1e-14 * (1 + f); f = f2; lambda = Math.max(1e-9, lambda / 3); break; }
        }
        lambda *= 4;
      }
      if (!better) break;
      void n;
    }
    vars.forEach((k, i) => (ov[k] = found[k] = x[i]));
    const mats = placeAll(ov);
    for (const j of closing) {
      const out: number[] = [];
      mismatch(j, mats, out, size);
      if (Math.max(0, ...out.map(Math.abs)) > 0.05) open.push(j.id);
    }
    return { matrices: mats, ignored, values: found, open };
  }
  return { matrices: placeAll(ov), ignored, values: found, open };
}

/** Rotation axis and angle (degrees) and the translation of a matrix (for exports that only turn and move). */
export function decompose(m: THREE.Matrix4): { axis: [number, number, number]; angle: number; t: [number, number, number] } {
  const p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3();
  m.decompose(p, q, s);
  const angle = 2 * Math.acos(Math.min(1, Math.max(-1, q.w)));
  const k = Math.sqrt(1 - q.w * q.w);
  const axis: [number, number, number] = k < 1e-9 ? [0, 0, 1] : [q.x / k, q.y / k, q.z / k];
  return { axis, angle: angle / D, t: [p.x, p.y, p.z] };
}

/** URDF (robot description) of the assembly: a link per component, a joint per joint. Meshes as STL files. */
export function urdf(asm: MechAssembly, partNames: Map<string, string>, masses: Map<string, number>): string {
  const esc = (s: string) => s.replace(/[^\w-]/g, '_');
  const solved = solveAssembly(asm, Object.fromEntries(asm.joints.map((j) => [j.id, 0])));
  const parentOf = new Map(asm.joints.filter((j) => !solved.ignored.includes(j.id)).map((j) => [j.child, j]));
  const lines = [`<?xml version="1.0"?>`, `<robot name="${esc(asm.name)}">`];
  for (const c of asm.components) {
    const mesh = `meshes/${esc(partNames.get(c.part) ?? c.part)}.stl`;
    lines.push(`  <link name="${esc(c.name)}">`, `    <visual><geometry><mesh filename="${mesh}" scale="0.001 0.001 0.001"/></geometry></visual>`, `    <collision><geometry><mesh filename="${mesh}" scale="0.001 0.001 0.001"/></geometry></collision>`, `    <inertial><mass value="${(masses.get(c.part) ?? 0.1).toFixed(4)}"/><inertia ixx="1e-4" ixy="0" ixz="0" iyy="1e-4" iyz="0" izz="1e-4"/></inertial>`, `  </link>`);
  }
  // Each joint's frame is its parent's joint origin; the child link's frame sits there at value 0.
  for (const c of asm.components) {
    const j = parentOf.get(c.id);
    if (!j) continue;
    const parent = asm.components.find((x) => x.id === j.parent)!;
    const m = originMatrix(j.a);
    const e = new THREE.Euler().setFromRotationMatrix(m, 'XYZ');
    const p = new THREE.Vector3().setFromMatrixPosition(m).multiplyScalar(0.001);
    const type = j.kind === 'revolute' ? (j.min !== undefined && j.max !== undefined ? 'revolute' : 'continuous') : j.kind === 'slider' ? 'prismatic' : j.kind === 'planar' ? 'planar' : 'fixed';
    lines.push(`  <joint name="${esc(j.name)}" type="${type}">`, `    <parent link="${esc(parent.name)}"/>`, `    <child link="${esc(c.name)}"/>`, `    <origin xyz="${p.x.toFixed(5)} ${p.y.toFixed(5)} ${p.z.toFixed(5)}" rpy="${e.x.toFixed(5)} ${e.y.toFixed(5)} ${e.z.toFixed(5)}"/>`, `    <axis xyz="0 0 1"/>`);
    if (type === 'revolute' || type === 'prismatic') {
      const k = type === 'revolute' ? D : 0.001;
      lines.push(`    <limit lower="${((j.min ?? -180) * k).toFixed(5)}" upper="${((j.max ?? 180) * k).toFixed(5)}" effort="10" velocity="1"/>`);
    }
    lines.push(`  </joint>`);
  }
  lines.push('</robot>');
  return lines.join('\n') + '\n';
}

/** The assembly in motion: every joint that moves by itself goes once through its range (turning joints a full
 *  turn, or from their minimum to their maximum; sliders there and back), linked joints follow. Matrices of each
 *  component at each time. */
export function assemblyMotion(asm: MechAssembly, seconds = 6, steps = 73): { times: number[]; matrices: Map<string, number[][]> } {
  const times = Array.from({ length: steps }, (_, i) => (seconds * i) / (steps - 1));
  const matrices = new Map<string, number[][]>(asm.components.map((c) => [c.id, []]));
  let guess: Record<string, number> = {};
  for (const t of times) {
    const k = t / seconds;
    const overrides: Record<string, number> = {};
    for (const j of asm.joints) {
      if (j.link || j.kind === 'rigid' || j.solved) continue;
      const angular = j.kind === 'revolute' || j.kind === 'cylindrical' || j.kind === 'ball';
      if (angular && (j.min === undefined || j.max === undefined)) overrides[j.id] = j.value + 360 * k;
      else {
        const lo = j.min ?? j.value - 20, hi = j.max ?? j.value + 20;
        overrides[j.id] = lo + (hi - lo) * (k < 0.5 ? 2 * k : 2 - 2 * k);
      }
    }
    const s = solveAssembly(asm, overrides, guess);
    guess = s.values;
    for (const c of asm.components) matrices.get(c.id)!.push([...(s.matrices.get(c.id) ?? new THREE.Matrix4()).elements]);
  }
  return { times, matrices };
}
