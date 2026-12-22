// Rigging: chains of bones, a mesh bound to them with weights worked out from how near each point is to each
// bone, poses, and keyframes that become an animation (saved with the model as a glTF skin and clip).

import * as THREE from 'three';

/** A chain of bones from one point to another (in the parent's coordinates); returns the first. */
export function boneChain(from: THREE.Vector3, to: THREE.Vector3, count: number, name = 'Bone'): THREE.Bone {
  const n = Math.max(1, Math.round(count));
  const step = to.clone().sub(from).divideScalar(n);
  const root = new THREE.Bone();
  root.name = `${name}.1`;
  root.position.copy(from);
  let parent = root;
  for (let i = 1; i <= n; i++) {
    const b = new THREE.Bone();
    b.name = i === n ? `${name}.end` : `${name}.${i + 1}`;
    b.position.copy(step);
    parent.add(b);
    parent = b;
  }
  return root;
}

/** The bones under a root, in order (parents first). */
export function bonesOf(root: THREE.Object3D): THREE.Bone[] {
  const out: THREE.Bone[] = [];
  root.traverse((o) => { if ((o as THREE.Bone).isBone) out.push(o as THREE.Bone); });
  return out;
}

function segDist(p: THREE.Vector3, a: THREE.Vector3, b: THREE.Vector3): number {
  const ab = b.clone().sub(a), l2 = ab.lengthSq();
  const t = l2 ? Math.max(0, Math.min(1, p.clone().sub(a).dot(ab) / l2)) : 0;
  return p.distanceTo(a.clone().addScaledVector(ab, t));
}

/** Weights from closeness: each point follows its four nearest bones (each bone runs from its head to its first
 *  child's head), more the nearer (1 / distance⁴). Positions are in the mesh's coordinates, as are the bones'. */
export function autoWeights(positions: THREE.BufferAttribute, heads: THREE.Vector3[], tails: THREE.Vector3[]): { index: Uint16Array; weight: Float32Array } {
  const n = positions.count, index = new Uint16Array(n * 4), weight = new Float32Array(n * 4);
  const p = new THREE.Vector3();
  for (let i = 0; i < n; i++) {
    p.fromBufferAttribute(positions, i);
    const ws = heads.map((h, b) => ({ b, w: 1 / (Math.pow(segDist(p, h, tails[b]), 4) + 1e-9) })).sort((x, y) => y.w - x.w).slice(0, 4);
    const sum = ws.reduce((s, x) => s + x.w, 0) || 1;
    ws.forEach((x, k) => { index[i * 4 + k] = x.b; weight[i * 4 + k] = x.w / sum; });
  }
  return { index, weight };
}

/** The mesh bound to the bones under `root` (bones that end chains, named .end, carry no weight). The bones are
 *  moved under the new skinned mesh, keeping where they are. */
export function bind(mesh: THREE.Mesh, root: THREE.Bone): THREE.SkinnedMesh {
  mesh.updateMatrixWorld(true);
  root.updateMatrixWorld(true);
  const all = bonesOf(root);
  const inv = mesh.matrixWorld.clone().invert();
  const at = (o: THREE.Object3D) => new THREE.Vector3().setFromMatrixPosition(o.matrixWorld).applyMatrix4(inv);
  const weighted = all.map((b, i) => ({ b, i })).filter(({ b }) => !b.name.endsWith('.end') || all.length === 1);
  const heads = weighted.map(({ b }) => at(b));
  const tails = weighted.map(({ b }) => { const c = b.children.find((x) => (x as THREE.Bone).isBone); return c ? at(c) : at(b).add(new THREE.Vector3(0, 0.01, 0)); });
  const g = mesh.geometry.clone();
  const { index, weight } = autoWeights(g.attributes.position as THREE.BufferAttribute, heads, tails);
  // Weights name bones by their place among all the skeleton's bones.
  for (let k = 0; k < index.length; k++) index[k] = weighted[index[k]].i;
  g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(index, 4));
  g.setAttribute('skinWeight', new THREE.Float32BufferAttribute(weight, 4));
  const sk = new THREE.SkinnedMesh(g, mesh.material);
  sk.name = mesh.name;
  sk.position.copy(mesh.position);
  sk.quaternion.copy(mesh.quaternion);
  sk.scale.copy(mesh.scale);
  sk.userData = { ...mesh.userData, oid: mesh.userData.oid };
  // The root bone in the skinned mesh's coordinates.
  const rootWorld = root.matrixWorld.clone();
  root.removeFromParent();
  sk.add(root);
  sk.updateMatrixWorld(true);
  new THREE.Matrix4().multiplyMatrices(sk.matrixWorld.clone().invert(), rootWorld).decompose(root.position, root.quaternion, root.scale);
  sk.updateMatrixWorld(true);
  sk.bind(new THREE.Skeleton(all), new THREE.Matrix4());
  return sk;
}

/** A pose: each bone's turn (quaternion), by name. */
export type Pose = Record<string, [number, number, number, number]>;
export interface Key { t: number; pose: Pose }

export function poseOf(root: THREE.Object3D): Pose {
  const out: Pose = {};
  for (const b of bonesOf(root)) out[b.name] = [b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w];
  return out;
}

export function setPose(root: THREE.Object3D, pose: Pose) {
  for (const b of bonesOf(root)) { const q = pose[b.name]; if (q) b.quaternion.set(q[0], q[1], q[2], q[3]); }
}

/** Keyframes as an animation clip (a quaternion track per bone), smoothly turning between keys. */
export function clipOf(keys: Key[], name = 'Pose animation'): THREE.AnimationClip {
  const sorted = [...keys].sort((a, b) => a.t - b.t);
  const names = [...new Set(sorted.flatMap((k) => Object.keys(k.pose)))];
  const tracks = names.map((n) => {
    const times: number[] = [], values: number[] = [];
    for (const k of sorted) { const q = k.pose[n]; if (!q) continue; times.push(k.t); values.push(...q); }
    return new THREE.QuaternionKeyframeTrack(`${n}.quaternion`, times, values);
  }).filter((t) => t.times.length);
  return new THREE.AnimationClip(name, -1, tracks);
}
