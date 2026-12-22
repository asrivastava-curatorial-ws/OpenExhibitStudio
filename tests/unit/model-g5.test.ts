import { describe, expect, test } from 'vitest';
import * as THREE from 'three';
import { mirror, array, screw, subdivide, solidify, smooth, displace, weld, decimate, evaluate, solidOf } from '../../src/model/modifiers';
import { sculptMesh, dab, writeBack } from '../../src/model/sculpt';
import { smartUv, charts } from '../../src/model/uvs';
import { poke, inset, fillHoles, proportional } from '../../src/model/editops';
import { boneChain, bind, bonesOf, clipOf, poseOf } from '../../src/model/rig';

const size = (g: THREE.BufferGeometry) => { g.computeBoundingBox(); return g.boundingBox!.getSize(new THREE.Vector3()); };
const tris = (g: THREE.BufferGeometry) => (g.index ? g.index.count : g.attributes.position.count) / 3;
/** Edges used by exactly one triangle (0 for a closed surface). */
function openEdges(g: THREE.BufferGeometry): number {
  const s = solidOf(g), count = new Map<string, number>();
  for (let f = 0; f < s.tri.length; f += 3) for (let k = 0; k < 3; k++) { const a = s.tri[f + k], b = s.tri[f + ((k + 1) % 3)]; const key = a < b ? `${a}_${b}` : `${b}_${a}`; count.set(key, (count.get(key) ?? 0) + 1); }
  return [...count.values()].filter((c) => c === 1).length;
}
const radii = (g: THREE.BufferGeometry) => { const p = g.attributes.position as THREE.BufferAttribute; return Array.from({ length: p.count }, (_, i) => new THREE.Vector3().fromBufferAttribute(p, i).length()); };
const spread = (r: number[]) => Math.max(...r) - Math.min(...r);

describe('modifiers', () => {
  test('subdivision: four triangles from each, points shared, rounder (and closed stays closed)', () => {
    const ico = new THREE.IcosahedronGeometry(1, 0);
    const s1 = subdivide(ico, 1, true), s2 = subdivide(ico, 2, true);
    expect(tris(s1)).toBe(80);
    expect(tris(s2)).toBe(320);
    expect(s1.attributes.position.count).toBe(12 + 30);
    expect(openEdges(s2)).toBe(0);
    // Loop's rules pull the points in a little, evenly: the spread of radii stays small.
    expect(spread(radii(s2))).toBeLessThan(0.1);
    const flat = subdivide(ico, 1, false);
    expect(Math.max(...radii(flat))).toBeCloseTo(1, 5);
  });

  test('mirror, array and screw make copies where they should', () => {
    const half = new THREE.BoxGeometry(1, 1, 1).translate(0.5, 0, 0);
    const m = mirror(half, 'x', 0.001);
    m.computeBoundingBox();
    expect(m.boundingBox!.min.x).toBeCloseTo(-1, 6);
    expect(m.boundingBox!.max.x).toBeCloseTo(1, 6);
    expect(tris(m)).toBe(24);
    const a = array(new THREE.BoxGeometry(1, 1, 1), 3, [1.5, 0, 0], true);
    expect(size(a).x).toBeCloseTo(1 + 2 * 1.5, 6);
    const step = new THREE.BoxGeometry(1, 0.2, 0.4).translate(1, 0, 0);
    const sp = screw(step, 'y', 8, 360, 2);
    expect(tris(sp)).toBe(8 * 12);
    expect(size(sp).y).toBeCloseTo(0.2 + 2 * (7 / 8), 5);
  });

  test('solidify gives a surface thickness and closes it', () => {
    const plane = new THREE.PlaneGeometry(2, 2, 4, 4);
    expect(openEdges(plane)).toBeGreaterThan(0);
    const s = solidify(plane, 0.1, -1);
    expect(size(s).z).toBeCloseTo(0.1, 5);
    expect(openEdges(s)).toBe(0);
  });

  test('smooth, displace, weld and decimate', async () => {
    const sphere = new THREE.IcosahedronGeometry(1, 3);
    const rough = displace(sphere, 0.1, 3, 7);
    expect(spread(radii(rough))).toBeGreaterThan(0.05);
    // The same seed, the same rock.
    expect(Array.from(displace(sphere, 0.1, 3, 7).attributes.position.array.slice(0, 9))).toEqual(Array.from(rough.attributes.position.array.slice(0, 9)));
    expect(spread(radii(smooth(rough, 10, 0.5)))).toBeLessThan(spread(radii(rough)));
    const box = new THREE.BoxGeometry(1, 1, 1);
    expect(box.attributes.position.count).toBe(24);
    expect(weld(box, 1e-4).attributes.position.count).toBe(8);
    const d = await decimate(sphere, 0.5);
    expect(tris(d)).toBeLessThan(tris(sphere) * 0.7);
    // Modifiers turned off are skipped.
    const ev = await evaluate(box, [{ type: 'array', count: 2, offset: [2, 0, 0], relative: false }, { type: 'mirror', axis: 'x', merge: 0, on: false }]);
    expect(size(ev).x).toBeCloseTo(3, 6);
  });
});

describe('sculpting, unwrapping and edit operations', () => {
  test('brushes: draw raises, smooth flattens back, grab carries', () => {
    const g = new THREE.PlaneGeometry(2, 2, 20, 20);
    const sm = sculptMesh(g);
    const up = new THREE.Vector3(0, 0, 1);
    dab(sm, { brush: 'draw', centre: new THREE.Vector3(0, 0, 0), normal: up, radius: 0.5, strength: 1 });
    writeBack(sm);
    const z = () => Math.max(...Array.from({ length: g.attributes.position.count }, (_, i) => g.attributes.position.getZ(i)));
    const raised = z();
    expect(raised).toBeGreaterThan(0.02);
    // Nothing outside the brush moved.
    expect(g.attributes.position.getZ(0)).toBe(0);
    for (let i = 0; i < 10; i++) dab(sm, { brush: 'smooth', centre: new THREE.Vector3(0, 0, raised / 2), normal: up, radius: 0.6, strength: 1 });
    writeBack(sm);
    expect(z()).toBeLessThan(raised);
    const start = new Float32Array(sm.pos);
    dab(sm, { brush: 'grab', centre: new THREE.Vector3(0, 0, 0), normal: up, radius: 0.3, strength: 1, delta: new THREE.Vector3(0, 0, 0.5), start });
    writeBack(sm);
    expect(z()).toBeGreaterThan(0.45);
  });

  test('smart unwrap: a box in six charts, packed without overlaps in 0…1', () => {
    const box = new THREE.BoxGeometry(1, 2, 3);
    expect(charts(box).length).toBe(6);
    const u = smartUv(box);
    const uv = u.attributes.uv as THREE.BufferAttribute;
    for (let i = 0; i < uv.count; i++) { expect(uv.getX(i)).toBeGreaterThanOrEqual(-1e-6); expect(uv.getX(i)).toBeLessThanOrEqual(1 + 1e-6); expect(uv.getY(i)).toBeLessThanOrEqual(1 + 1e-6); }
    // Each chart's square in the texture: none overlap.
    const boxes: [number, number, number, number][] = [];
    for (let f = 0; f < uv.count; f += 6) {
      const xs = [0, 1, 2, 3, 4, 5].map((k) => uv.getX(f + k)), ys = [0, 1, 2, 3, 4, 5].map((k) => uv.getY(f + k));
      boxes.push([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]);
    }
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
      const [a, b] = [boxes[i], boxes[j]];
      const overlap = Math.min(a[2], b[2]) - Math.max(a[0], b[0]) > 1e-6 && Math.min(a[3], b[3]) - Math.max(a[1], b[1]) > 1e-6;
      expect(overlap).toBe(false);
    }
  });

  test('poke, inset, fill holes and proportional weights', () => {
    const plane = new THREE.PlaneGeometry(1, 1, 1, 1);
    expect(tris(poke(plane, [0]).geometry)).toBe(4);
    const ins = inset(plane, [0], 0.3, 0.1);
    expect(tris(ins.geometry)).toBe(1 + 7);
    expect(ins.faces.length).toBe(1);
    // An open box (no top): one hole, closed.
    const box = new THREE.BoxGeometry(1, 1, 1);
    const keep = Array.from({ length: 12 }, (_, f) => f).filter((f) => f !== 4 && f !== 5);
    const open = new THREE.BufferGeometry();
    open.setAttribute('position', box.attributes.position.clone());
    open.setIndex(keep.flatMap((f) => [box.index!.getX(f * 3), box.index!.getX(f * 3 + 1), box.index!.getX(f * 3 + 2)]));
    expect(openEdges(open)).toBe(4);
    const filled = fillHoles(open);
    expect(filled.holes).toBe(1);
    expect(openEdges(filled.geometry)).toBe(0);
    const line = new THREE.BufferAttribute(new Float32Array([0, 0, 0, 0.5, 0, 0, 1, 0, 0, 3, 0, 0]), 3);
    const w = proportional(line, [0], 2);
    expect(w.get(0)).toBe(1);
    expect(w.get(1)!).toBeGreaterThan(w.get(2)!);
    expect(w.has(3)).toBe(false);
  });

  test('rigging: a chain, weights by closeness, a bent bone bends the top, keys become a clip', () => {
    const tube = new THREE.CylinderGeometry(0.2, 0.2, 2, 8, 8).translate(0, 1, 0);
    const mesh = new THREE.Mesh(tube, new THREE.MeshStandardMaterial());
    const root = boneChain(new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 2, 0), 2, 'Arm');
    expect(bonesOf(root).map((b) => b.name)).toEqual(['Arm.1', 'Arm.2', 'Arm.end']);
    const scene = new THREE.Group();
    scene.add(mesh, root);
    const sk = bind(mesh, root);
    const w = sk.geometry.attributes.skinWeight as THREE.BufferAttribute, idx = sk.geometry.attributes.skinIndex as THREE.BufferAttribute;
    for (let i = 0; i < w.count; i++) expect(w.getX(i) + w.getY(i) + w.getZ(i) + w.getW(i)).toBeCloseTo(1, 5);
    // A point at the top follows the second bone most.
    let top = 0;
    for (let i = 0; i < tube.attributes.position.count; i++) if (tube.attributes.position.getY(i) > tube.attributes.position.getY(top)) top = i;
    expect(idx.getX(top)).toBe(1);
    const bones = sk.skeleton.bones;
    bones[1].rotation.z = Math.PI / 2;
    sk.updateMatrixWorld(true);
    sk.skeleton.update();
    const p = sk.applyBoneTransform(top, new THREE.Vector3().fromBufferAttribute(tube.attributes.position, top));
    expect(p.x).toBeLessThan(-0.5);
    const clip = clipOf([{ t: 0, pose: { 'Arm.2': [0, 0, 0, 1] } }, { t: 1, pose: poseOf(sk) }]);
    expect(clip.tracks.length).toBeGreaterThan(0);
    expect(clip.duration).toBe(1);
  });
});
