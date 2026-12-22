// Operations of the 3D model editor on three.js objects: primitives, duplicate/group/join/
// separate, apply transforms, origins, normals, merge by distance, simplify, mirror, booleans,
// UV projection, and the edit-mode operations on vertices and triangles (move, extrude, delete,
// merge). Geometry is never changed in place here: operations make new geometries, so undo
// snapshots that share the old ones stay valid.
import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

export const DEFAULT_COLOR = 0xb1bac4;

let counter = 0;
/** Our own lasting id for objects (kept by clones, unlike three's uuid). */
export function oid(o: THREE.Object3D): string {
  if (!o.userData.oid) o.userData.oid = `o${Date.now().toString(36)}${(counter++).toString(36)}`;
  return o.userData.oid;
}

export function newMaterial(color = DEFAULT_COLOR): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ color, roughness: 0.55, metalness: 0.05 });
}

export type Primitive = 'cube' | 'sphere' | 'cylinder' | 'cone' | 'torus' | 'plane' | 'icosphere' | 'capsule';

export function primitive(kind: Primitive, size = 1): THREE.Mesh {
  const s = size;
  const g: THREE.BufferGeometry = (() => {
    switch (kind) {
      case 'cube': return new THREE.BoxGeometry(s, s, s);
      case 'sphere': return new THREE.SphereGeometry(s / 2, 32, 16);
      case 'icosphere': return new THREE.IcosahedronGeometry(s / 2, 2);
      case 'cylinder': return new THREE.CylinderGeometry(s / 2, s / 2, s, 32);
      case 'cone': return new THREE.ConeGeometry(s / 2, s, 32);
      case 'torus': return new THREE.TorusGeometry(s * 0.35, s * 0.12, 16, 48);
      case 'plane': return new THREE.PlaneGeometry(s, s).rotateX(-Math.PI / 2);
      case 'capsule': return new THREE.CapsuleGeometry(s * 0.3, s * 0.5, 8, 24);
    }
  })();
  const m = new THREE.Mesh(g, newMaterial());
  m.name = kind[0].toUpperCase() + kind.slice(1);
  m.castShadow = m.receiveShadow = true;
  oid(m);
  return m;
}

/** Every mesh inside an object (itself included). */
export function meshesOf(o: THREE.Object3D): THREE.Mesh[] {
  const out: THREE.Mesh[] = [];
  o.traverse((x) => {
    if ((x as THREE.Mesh).isMesh) out.push(x as THREE.Mesh);
  });
  return out;
}

export function counts(o: THREE.Object3D): { meshes: number; vertices: number; triangles: number } {
  let vertices = 0, triangles = 0;
  const ms = meshesOf(o);
  for (const m of ms) {
    const g = m.geometry;
    const n = g.attributes.position?.count ?? 0;
    vertices += n;
    triangles += g.index ? g.index.count / 3 : n / 3;
  }
  return { meshes: ms.length, vertices, triangles: Math.round(triangles) };
}

/** A copy that shares nothing it could change with the original (geometry and materials copied). */
export function deepCopy<T extends THREE.Object3D>(o: T): T {
  const c = o.clone(true) as T;
  c.traverse((x) => {
    const m = x as THREE.Mesh;
    delete x.userData.oid;
    oid(x);
    if (m.isMesh) {
      m.geometry = m.geometry.clone();
      m.material = Array.isArray(m.material) ? m.material.map((mm) => mm.clone()) : m.material.clone();
    }
  });
  return c;
}

/** Bakes an object's own transform into its geometry (Ctrl+A). */
export function applyTransform(m: THREE.Mesh) {
  m.updateMatrix();
  const g = m.geometry.clone();
  g.applyMatrix4(m.matrix);
  if (m.matrix.determinant() < 0) flipWinding(g);
  m.geometry = g;
  m.position.set(0, 0, 0);
  m.quaternion.identity();
  m.scale.set(1, 1, 1);
}

/** Moves the origin to the middle of the geometry (the object stays where it is). */
export function originToGeometry(m: THREE.Mesh) {
  const g = m.geometry.clone();
  g.computeBoundingBox();
  const c = g.boundingBox!.getCenter(new THREE.Vector3());
  g.translate(-c.x, -c.y, -c.z);
  m.geometry = g;
  m.updateMatrix();
  m.position.add(c.clone().applyMatrix3(new THREE.Matrix3().setFromMatrix4(m.matrix)));
}

function flipWinding(g: THREE.BufferGeometry) {
  if (g.index) {
    const a = g.index.array as Uint32Array;
    for (let i = 0; i < a.length; i += 3) [a[i + 1], a[i + 2]] = [a[i + 2], a[i + 1]];
    g.index.needsUpdate = true;
  } else {
    for (const name of Object.keys(g.attributes)) {
      const at = g.attributes[name] as THREE.BufferAttribute;
      const n = at.itemSize;
      const arr = at.array as Float32Array;
      for (let t = 0; t + 2 < at.count; t += 3) {
        for (let k = 0; k < n; k++) {
          const i1 = (t + 1) * n + k, i2 = (t + 2) * n + k;
          [arr[i1], arr[i2]] = [arr[i2], arr[i1]];
        }
      }
      at.needsUpdate = true;
    }
  }
}

export function flipNormals(m: THREE.Mesh) {
  const g = m.geometry.clone();
  flipWinding(g);
  const n = g.attributes.normal as THREE.BufferAttribute | undefined;
  if (n) {
    const a = n.array as Float32Array;
    for (let i = 0; i < a.length; i++) a[i] = -a[i];
    n.needsUpdate = true;
  }
  m.geometry = g;
}

/** Smooth (shared normals) or flat (a normal per triangle) shading. */
export function shade(m: THREE.Mesh, smooth: boolean) {
  let g = m.geometry.clone();
  if (smooth) {
    g.deleteAttribute('normal');
    g = mergeVertices(g, 1e-5);
    g.computeVertexNormals();
  } else {
    g = g.index ? g.toNonIndexed() : g;
    g.deleteAttribute('normal');
    g.computeVertexNormals();
  }
  m.geometry = g;
}

/** Welds vertices closer than `tol` (keeping UV seams). Returns how many vertices went. */
export function mergeByDistance(m: THREE.Mesh, tol = 1e-4): number {
  const before = m.geometry.attributes.position.count;
  const g = mergeVertices(m.geometry.clone(), tol);
  if (!g.attributes.normal) g.computeVertexNormals();
  m.geometry = g;
  return before - g.attributes.position.count;
}

/** Fewer triangles: keeps about `ratio` of the vertices (0…1). */
export async function simplify(m: THREE.Mesh, ratio: number): Promise<void> {
  const { SimplifyModifier } = await import('three/examples/jsm/modifiers/SimplifyModifier.js');
  const merged = mergeVertices(m.geometry.clone(), 1e-5);
  const count = Math.floor(merged.attributes.position.count * (1 - Math.max(0.02, Math.min(1, ratio))));
  const g = await new SimplifyModifier().modify(merged, count);
  g.computeVertexNormals();
  m.geometry = g;
}

/** Joins meshes into the first one (Ctrl+J): one geometry, a material group per mesh. */
export function join(meshes: THREE.Mesh[]): THREE.Mesh | null {
  if (meshes.length < 2) return null;
  const target = meshes[0];
  target.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(target.matrixWorld).invert();
  const parts: THREE.BufferGeometry[] = [];
  const mats: THREE.Material[] = [];
  const names = new Set<string>();
  for (const m of meshes) {
    m.updateMatrixWorld(true);
    let g = m.geometry.clone();
    g.applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, m.matrixWorld));
    g = g.index ? g.toNonIndexed() : g;
    if (!g.attributes.normal) g.computeVertexNormals();
    for (const n of Object.keys(g.attributes)) names.add(n);
    parts.push(g);
    mats.push(Array.isArray(m.material) ? m.material[0] : m.material);
  }
  // Only the attributes every part has can be joined.
  for (const n of names) if (!parts.every((p) => p.attributes[n])) for (const p of parts) p.deleteAttribute(n);
  for (const p of parts) p.morphAttributes = {};
  const merged = mergeGeometries(parts, true);
  if (!merged) return null;
  target.geometry = merged;
  target.material = mats;
  for (const m of meshes.slice(1)) m.removeFromParent();
  return target;
}

/** Splits a mesh into its loose parts (P). */
export function separate(m: THREE.Mesh): THREE.Mesh[] {
  const g = m.geometry.index ? m.geometry : mergeVertices(m.geometry, 1e-6);
  const pos = g.attributes.position as THREE.BufferAttribute;
  const index = g.index!;
  const tri = index.count / 3;
  // Union-find over welded positions.
  const key = (i: number) => `${pos.getX(i).toFixed(5)},${pos.getY(i).toFixed(5)},${pos.getZ(i).toFixed(5)}`;
  const ids = new Map<string, number>();
  const logical = new Int32Array(pos.count);
  for (let i = 0; i < pos.count; i++) {
    const k = key(i);
    let id = ids.get(k);
    if (id === undefined) ids.set(k, (id = ids.size));
    logical[i] = id;
  }
  const parent = Int32Array.from({ length: ids.size }, (_, i) => i);
  const find = (x: number): number => (parent[x] === x ? x : (parent[x] = find(parent[x])));
  for (let t = 0; t < tri; t++) {
    const a = find(logical[index.getX(t * 3)]), b = find(logical[index.getX(t * 3 + 1)]), c = find(logical[index.getX(t * 3 + 2)]);
    parent[b] = a;
    parent[find(c)] = a;
  }
  const groups = new Map<number, number[]>();
  for (let t = 0; t < tri; t++) {
    const r = find(logical[index.getX(t * 3)]);
    const l = groups.get(r);
    if (l) l.push(t);
    else groups.set(r, [t]);
  }
  if (groups.size < 2) return [m];
  const out: THREE.Mesh[] = [];
  let n = 0;
  for (const tris of groups.values()) {
    const part = subset(g, tris);
    const piece = new THREE.Mesh(part, m.material);
    piece.name = `${m.name || 'Mesh'}.${String(++n).padStart(3, '0')}`;
    piece.position.copy(m.position);
    piece.quaternion.copy(m.quaternion);
    piece.scale.copy(m.scale);
    oid(piece);
    out.push(piece);
  }
  const parentObj = m.parent;
  if (parentObj) {
    for (const p of out) parentObj.add(p);
    m.removeFromParent();
  }
  return out;
}

/** A geometry made of some triangles of an indexed geometry (unused vertices dropped). */
export function subset(g: THREE.BufferGeometry, tris: number[]): THREE.BufferGeometry {
  const index = g.index!;
  const map = new Map<number, number>();
  const newIndex: number[] = [];
  for (const t of tris) for (let k = 0; k < 3; k++) {
    const v = index.getX(t * 3 + k);
    let nv = map.get(v);
    if (nv === undefined) map.set(v, (nv = map.size));
    newIndex.push(nv);
  }
  const out = new THREE.BufferGeometry();
  for (const name of Object.keys(g.attributes)) {
    const at = g.attributes[name] as THREE.BufferAttribute;
    const arr = new (at.array.constructor as any)(map.size * at.itemSize);
    for (const [ov, nv] of map) for (let k = 0; k < at.itemSize; k++) arr[nv * at.itemSize + k] = at.array[ov * at.itemSize + k];
    out.setAttribute(name, new THREE.BufferAttribute(arr, at.itemSize, at.normalized));
  }
  out.setIndex(newIndex);
  return out;
}

/** Mirrors objects along an axis of the world (their geometry is turned inside out back). */
export function mirror(objs: THREE.Object3D[], axis: 'x' | 'y' | 'z') {
  for (const o of objs) {
    o.scale[axis] *= -1;
    o.position[axis] *= -1;
    for (const m of meshesOf(o)) if (m === o) applyTransform(m);
  }
}

export type BoolOp = 'union' | 'subtract' | 'intersect';

/** Booleans with the second mesh as the tool (it is removed). */
export async function boolean(a: THREE.Mesh, b: THREE.Mesh, op: BoolOp): Promise<THREE.Mesh> {
  const csg = await import('three-bvh-csg');
  const prep = (m: THREE.Mesh) => {
    m.updateMatrixWorld(true);
    let g = m.geometry.clone();
    if (!g.attributes.normal) g.computeVertexNormals();
    if (!g.attributes.uv) {
      g = g.index ? g.toNonIndexed() : g;
      boxUv(g, 1);
    }
    for (const n of Object.keys(g.attributes)) if (!['position', 'normal', 'uv'].includes(n)) g.deleteAttribute(n);
    g.clearGroups();
    const brush = new csg.Brush(g, Array.isArray(m.material) ? m.material[0] : m.material);
    m.matrixWorld.decompose(brush.position, brush.quaternion, brush.scale);
    brush.updateMatrixWorld(true);
    return brush;
  };
  const ev = new csg.Evaluator();
  ev.useGroups = false;
  const kind = op === 'union' ? csg.ADDITION : op === 'subtract' ? csg.SUBTRACTION : csg.INTERSECTION;
  const res = ev.evaluate(prep(a), prep(b), kind);
  // The result comes in the first brush's own coordinates, which are a's.
  a.geometry = res.geometry.clone();
  b.removeFromParent();
  return a;
}

/** Texture coordinates projected from the sides of a box (each triangle from its main direction). */
export function boxUv(g: THREE.BufferGeometry, size: number) {
  const pos = g.attributes.position as THREE.BufferAttribute;
  const uv = new Float32Array(pos.count * 2);
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), n = new THREE.Vector3();
  const idx = (i: number) => (g.index ? g.index.getX(i) : i);
  const tris = (g.index ? g.index.count : pos.count) / 3;
  for (let t = 0; t < tris; t++) {
    const i0 = idx(t * 3), i1 = idx(t * 3 + 1), i2 = idx(t * 3 + 2);
    a.fromBufferAttribute(pos, i0);
    b.fromBufferAttribute(pos, i1);
    c.fromBufferAttribute(pos, i2);
    n.subVectors(c, b).cross(new THREE.Vector3().subVectors(a, b));
    const ax = Math.abs(n.x), ay = Math.abs(n.y), az = Math.abs(n.z);
    for (const i of [i0, i1, i2]) {
      const p = new THREE.Vector3().fromBufferAttribute(pos, i);
      const [u, v] = ax >= ay && ax >= az ? [p.z, p.y] : ay >= az ? [p.x, p.z] : [p.x, p.y];
      uv[i * 2] = u / size;
      uv[i * 2 + 1] = v / size;
    }
  }
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
}

export type UvKind = 'box' | 'planar' | 'cylinder' | 'sphere';

/** New texture coordinates for a mesh, fitted to its bounds. */
export function projectUv(m: THREE.Mesh, kind: UvKind) {
  let g = m.geometry.clone();
  g.computeBoundingBox();
  const bb = g.boundingBox!;
  const size = bb.getSize(new THREE.Vector3());
  const center = bb.getCenter(new THREE.Vector3());
  if (kind === 'box') {
    g = g.index ? g.toNonIndexed() : g;
    boxUv(g, Math.max(size.x, size.y, size.z) || 1);
    m.geometry = g;
    return;
  }
  const pos = g.attributes.position as THREE.BufferAttribute;
  const uv = new Float32Array(pos.count * 2);
  const p = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    p.fromBufferAttribute(pos, i).sub(center);
    let u = 0, v = 0;
    if (kind === 'planar') {
      u = p.x / (size.x || 1) + 0.5;
      v = p.y / (size.y || 1) + 0.5;
    } else if (kind === 'cylinder') {
      u = Math.atan2(p.x, p.z) / (2 * Math.PI) + 0.5;
      v = p.y / (size.y || 1) + 0.5;
    } else {
      const r = p.length() || 1;
      u = Math.atan2(p.x, p.z) / (2 * Math.PI) + 0.5;
      v = Math.asin(Math.max(-1, Math.min(1, p.y / r))) / Math.PI + 0.5;
    }
    uv[i * 2] = u;
    uv[i * 2 + 1] = v;
  }
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  m.geometry = g;
}

// ---------------------------------------------------------------- edit mode

/** Vertices that sit on the same spot (UV seams keep them apart in the buffers) count as one. */
export function welded(g: THREE.BufferGeometry): { of: Int32Array; groups: number[][] } {
  const pos = g.attributes.position as THREE.BufferAttribute;
  const of = new Int32Array(pos.count);
  const ids = new Map<string, number>();
  const groups: number[][] = [];
  for (let i = 0; i < pos.count; i++) {
    const k = `${Math.round(pos.getX(i) * 1e5)},${Math.round(pos.getY(i) * 1e5)},${Math.round(pos.getZ(i) * 1e5)}`;
    let id = ids.get(k);
    if (id === undefined) {
      ids.set(k, (id = groups.length));
      groups.push([]);
    }
    of[i] = id;
    groups[id].push(i);
  }
  return { of, groups };
}

/** An indexed copy ready for editing (non-indexed geometry gets an index; nothing is merged). */
export function editable(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const out = g.clone();
  if (!out.index) {
    const n = out.attributes.position.count;
    out.setIndex(Array.from({ length: n }, (_, i) => i));
  }
  return out;
}

/** Vertices of some triangles. */
export function verticesOfFaces(g: THREE.BufferGeometry, faces: number[]): number[] {
  const set = new Set<number>();
  for (const f of faces) for (let k = 0; k < 3; k++) set.add(g.index!.getX(f * 3 + k));
  return [...set];
}

/** Moves vertices by `delta` (geometry coordinates) from their starting places. */
export function moveVertices(g: THREE.BufferGeometry, verts: number[], start: Float32Array, delta: THREE.Vector3) {
  const pos = g.attributes.position as THREE.BufferAttribute;
  verts.forEach((v, i) => pos.setXYZ(v, start[i * 3] + delta.x, start[i * 3 + 1] + delta.y, start[i * 3 + 2] + delta.z));
  pos.needsUpdate = true;
  g.computeBoundingBox();
  g.computeBoundingSphere();
}

/** Average normal of some triangles (geometry coordinates). */
export function facesNormal(g: THREE.BufferGeometry, faces: number[]): THREE.Vector3 {
  const pos = g.attributes.position as THREE.BufferAttribute;
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  const sum = new THREE.Vector3();
  for (const f of faces) {
    a.fromBufferAttribute(pos, g.index!.getX(f * 3));
    b.fromBufferAttribute(pos, g.index!.getX(f * 3 + 1));
    c.fromBufferAttribute(pos, g.index!.getX(f * 3 + 2));
    sum.add(new THREE.Vector3().subVectors(c, b).cross(new THREE.Vector3().subVectors(a, b)));
  }
  return sum.lengthSq() > 0 ? sum.normalize() : new THREE.Vector3(0, 1, 0);
}

/**
 * Extrudes triangles (E): they move out along their average normal by `dist`, joined to where
 * they were by walls along the selection's outer edges. Returns the new geometry and the moved
 * triangles' indices (they stay selected).
 */
export function extrude(g0: THREE.BufferGeometry, faces: number[], dist: number): { geometry: THREE.BufferGeometry; faces: number[] } {
  const g = g0.clone();
  const index = Array.from(g.index!.array as ArrayLike<number>);
  const { of } = welded(g);
  // Outer edges: edges (by welded vertex) used by exactly one selected triangle.
  const edgeUse = new Map<string, number>();
  const ek = (a: number, b: number) => (a < b ? `${a}_${b}` : `${b}_${a}`);
  for (const f of faces) for (let k = 0; k < 3; k++) {
    const a = of[index[f * 3 + k]], b = of[index[f * 3 + ((k + 1) % 3)]];
    edgeUse.set(ek(a, b), (edgeUse.get(ek(a, b)) ?? 0) + 1);
  }
  // A copy of each vertex the selection uses.
  const used = verticesOfFaces(g, faces);
  const names = Object.keys(g.attributes);
  const count = g.attributes.position.count;
  const copyOf = new Map<number, number>();
  used.forEach((v, i) => copyOf.set(v, count + i));
  const n = facesNormal(g, faces).multiplyScalar(dist);
  for (const name of names) {
    const at = g.attributes[name] as THREE.BufferAttribute;
    const arr = new Float32Array((count + used.length) * at.itemSize);
    arr.set(at.array as ArrayLike<number>);
    used.forEach((v, i) => {
      for (let k = 0; k < at.itemSize; k++) arr[(count + i) * at.itemSize + k] = (at.array as ArrayLike<number>)[v * at.itemSize + k];
      if (name === 'position') {
        arr[(count + i) * 3] += n.x;
        arr[(count + i) * 3 + 1] += n.y;
        arr[(count + i) * 3 + 2] += n.z;
      }
    });
    g.setAttribute(name, new THREE.BufferAttribute(arr, at.itemSize, at.normalized));
  }
  // The selected triangles move to the copies; walls along the outer edges.
  for (const f of faces) for (let k = 0; k < 3; k++) index[f * 3 + k] = copyOf.get(index[f * 3 + k])!;
  const walls: number[] = [];
  for (const f of faces) for (let k = 0; k < 3; k++) {
    const i = g0.index!.getX(f * 3 + k), j = g0.index!.getX(f * 3 + ((k + 1) % 3));
    if (edgeUse.get(ek(of[i], of[j])) !== 1) continue;
    const i2 = copyOf.get(i)!, j2 = copyOf.get(j)!;
    walls.push(i, j, j2, i, j2, i2);
  }
  index.push(...walls);
  g.setIndex(index);
  g.clearGroups();
  if (g.attributes.normal) {
    g.deleteAttribute('normal');
    g.computeVertexNormals();
  }
  return { geometry: g, faces };
}

/** Deletes triangles (and the vertices nothing uses any more). */
export function deleteFaces(g: THREE.BufferGeometry, faces: number[]): THREE.BufferGeometry {
  const drop = new Set(faces);
  const keep: number[] = [];
  for (let t = 0; t < g.index!.count / 3; t++) if (!drop.has(t)) keep.push(t);
  return subset(g, keep);
}

/** Triangles that use any of some vertices. */
export function facesOfVertices(g: THREE.BufferGeometry, verts: number[]): number[] {
  const set = new Set(verts);
  const out: number[] = [];
  for (let t = 0; t < g.index!.count / 3; t++) if (set.has(g.index!.getX(t * 3)) || set.has(g.index!.getX(t * 3 + 1)) || set.has(g.index!.getX(t * 3 + 2))) out.push(t);
  return out;
}

/** Merges vertices at their centre (M); triangles that collapse go. */
export function mergeAtCenter(g0: THREE.BufferGeometry, verts: number[]): THREE.BufferGeometry {
  const g = g0.clone();
  const pos = g.attributes.position as THREE.BufferAttribute;
  const c = new THREE.Vector3();
  for (const v of verts) c.add(new THREE.Vector3().fromBufferAttribute(pos, v));
  c.divideScalar(Math.max(1, verts.length));
  for (const v of verts) pos.setXYZ(v, c.x, c.y, c.z);
  // Triangles with two corners on the same spot are gone.
  const { of } = welded(g);
  const keep: number[] = [];
  for (let t = 0; t < g.index!.count / 3; t++) {
    const a = of[g.index!.getX(t * 3)], b = of[g.index!.getX(t * 3 + 1)], d = of[g.index!.getX(t * 3 + 2)];
    if (a !== b && b !== d && a !== d) keep.push(t);
  }
  const out = subset(g, keep);
  if (out.attributes.normal) {
    out.deleteAttribute('normal');
    out.computeVertexNormals();
  }
  return out;
}
