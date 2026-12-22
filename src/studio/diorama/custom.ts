// Parts made from the exhibit's models: a model fitted onto a floor tile or the front of a wall panel of the kit
// (so it joins like any other part), or used as a prop. The model's triangles are kept as they are and merged with
// the plain tile or panel (slicers join overlapping bodies when they print).
import * as THREE from 'three';
import type { Diorama, DioramaCustomPart } from '../../shared/model';
import { definePart, forgetPart, partDef, plainTile, plainWall, type Dims } from './catalog';
import { S, Solid } from './geo';

export const customId = (cp: Pick<DioramaCustomPart, 'id'>) => `custom:${cp.id}`;

/** Loaded model triangles per custom part, with the key they were loaded for (asset, file and turn). */
const models = new Map<string, { key: string; g: THREE.BufferGeometry | null }>();
const defined = new Map<string, string>();

/** What a part's geometry depends on. */
export const customKey = (cp: DioramaCustomPart, file: string) => `${cp.asset}|${file}|${(cp.turn ?? [0, 0, 0]).join(',')}`;

/** Registers (or updates) the catalogue entries of a diorama's own parts; placeholders until models arrive. */
export function defineCustoms(d: Diorama) {
  for (const cp of d.custom ?? []) {
    const id = customId(cp);
    const sig = `${cp.name}|${cp.kind}|${models.get(cp.id)?.key ?? ''}`;
    if (defined.get(id) === sig && partDef(id)) continue;
    defined.set(id, sig);
    const g = models.get(cp.id)?.g ?? null;
    definePart({
      id, name: cp.name, kind: cp.kind, print: cp.kind === 'wall' ? 'back' : 'upright', supports: true,
      build: (k) => customSolid(k, cp.kind, g),
    });
    forgetPart(id);
  }
}

/** Stores the triangles of a custom part's model (after loading); true when they changed. */
export function setCustomModel(cp: DioramaCustomPart, key: string, g: THREE.BufferGeometry | null): boolean {
  if (models.get(cp.id)?.key === key) return false;
  models.set(cp.id, { key, g });
  return true;
}

export const customModelKey = (cp: DioramaCustomPart) => models.get(cp.id)?.key ?? '';

/** All the triangles of a model, in its own units, turned the given way (degrees about x, y and z). */
export function modelTriangles(o: THREE.Object3D, turn: [number, number, number] = [0, 0, 0]): THREE.BufferGeometry | null {
  o.updateMatrixWorld(true);
  const pos: number[] = [];
  const v = new THREE.Vector3();
  const rot = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(...turn.map((a) => THREE.MathUtils.degToRad(a)) as [number, number, number], 'XYZ'));
  o.traverse((c) => {
    const m = c as THREE.Mesh;
    const g = m.isMesh ? m.geometry : null;
    const p = g?.attributes.position;
    if (!g || !p) return;
    const idx = g.index, n = idx ? idx.count : p.count;
    const w = new THREE.Matrix4().multiplyMatrices(rot, m.matrixWorld);
    for (let i = 0; i < n; i++) {
      v.fromBufferAttribute(p, idx ? idx.getX(i) : i).applyMatrix4(w);
      pos.push(v.x, v.y, v.z);
    }
  });
  if (pos.length < 9) return null;
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  out.computeVertexNormals();
  out.computeBoundingBox();
  return out;
}

/**
 * The part: floor — the model on a plain tile, as large as fits inside the walls and under the storey; wall — on
 * the front of a plain panel, as wide and tall as the panel and at most 0.4 of a cell deep; prop — the model with
 * one unit a real metre (kits shrink props to their cell).
 */
export function customSolid(k: Dims, kind: DioramaCustomPart['kind'], g: THREE.BufferGeometry | null): Solid {
  const s = kind === 'floor' ? plainTile(k) : kind === 'wall' ? plainWall(k) : new Solid();
  if (!g) {
    // Waiting for the model: a marker where it will stand.
    const c = k.cell * 0.2;
    if (kind === 'wall') s.box(-c, k.storey * 0.4, k.wall / 2 - 0.01, c, k.storey * 0.4 + 2 * c, k.wall / 2 + c, S.accent);
    else s.box(-c, kind === 'floor' ? k.slab - 0.01 : 0, -c, c, (kind === 'floor' ? k.slab : 0) + 2 * c, c, S.accent);
    return s;
  }
  const bb = g.boundingBox ?? (g.computeBoundingBox(), g.boundingBox!);
  const size = bb.getSize(new THREE.Vector3()).max(new THREE.Vector3(1e-6, 1e-6, 1e-6));
  const c = bb.getCenter(new THREE.Vector3());
  let f: number, at: THREE.Vector3;
  if (kind === 'floor') {
    const room = 2 * (k.cell / 2 - k.wall / 2 - 0.25);
    f = Math.min(room / size.x, room / size.z, (k.storey * 0.9) / size.y);
    at = new THREE.Vector3(0, k.slab - 0.01, 0);
  } else if (kind === 'wall') {
    const L = k.cell - k.wall;
    f = Math.min(L / size.x, k.storey / size.y, (k.cell * 0.4) / size.z);
    at = new THREE.Vector3(0, 0, k.wall / 2 - 0.01 + (size.z * f) / 2);
  } else {
    f = k.u;
    at = new THREE.Vector3(0, 0, 0);
  }
  // Centred over x and z (wall: its back against the panel), standing on `at`.
  const m = new THREE.Matrix4().makeTranslation(at.x, at.y, at.z).multiply(new THREE.Matrix4().makeScale(f, f, f)).multiply(new THREE.Matrix4().makeTranslation(-c.x, -bb.min.y, -c.z));
  s.add(g.clone(), S.accent, m);
  return s;
}
