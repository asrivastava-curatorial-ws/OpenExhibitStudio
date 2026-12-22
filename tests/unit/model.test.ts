// 3D model editing operations: transforms, joining and separating, normals, merging,
// extruding and deleting triangles, booleans, texture coordinates and 3MF export.
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import JSZip from 'jszip';
import * as Op from '../../src/studio/model/ops';
import { export3mf } from '../../src/studio/model/io';

const tris = (g: THREE.BufferGeometry) => (g.index ? g.index.count : g.attributes.position.count) / 3;
const box = (o: THREE.Object3D) => new THREE.Box3().setFromObject(o);

describe('model operations', () => {
  it('makes shapes and bakes transforms into them', () => {
    const m = Op.primitive('cube');
    expect(tris(m.geometry)).toBe(12);
    m.position.set(1, 2, 3);
    m.scale.set(2, 2, 2);
    const before = m.geometry;
    Op.applyTransform(m);
    expect(m.geometry).not.toBe(before);
    expect(m.position.toArray()).toEqual([0, 0, 0]);
    const b = box(m);
    expect(b.min.toArray().map((v) => Math.round(v))).toEqual([0, 1, 2]);
    expect(b.max.toArray().map((v) => Math.round(v))).toEqual([2, 3, 4]);
    // Origin back to the middle; the cube stays where it is.
    Op.originToGeometry(m);
    expect(m.position.toArray().map((v) => Math.round(v))).toEqual([1, 2, 3]);
    expect(box(m).min.toArray().map((v) => Math.round(v))).toEqual([0, 1, 2]);
  });
  it('joins meshes into one and separates loose parts again', () => {
    const root = new THREE.Group();
    const a = Op.primitive('cube'), b = Op.primitive('cube');
    b.position.x = 3;
    root.add(a, b);
    const j = Op.join([a, b])!;
    expect(root.children).toHaveLength(1);
    expect(tris(j.geometry)).toBe(24);
    expect(Array.isArray(j.material) && j.material.length).toBe(2);
    expect(box(j).max.x).toBeCloseTo(3.5);
    const parts = Op.separate(j);
    expect(parts).toHaveLength(2);
    expect(root.children).toHaveLength(2);
    expect(parts.map((p) => tris(p.geometry))).toEqual([12, 12]);
  });
  it('merges by distance and switches smooth and flat shading', () => {
    const g = new THREE.BoxGeometry(1, 1, 1).toNonIndexed();
    g.deleteAttribute('normal');
    g.deleteAttribute('uv');
    const m = new THREE.Mesh(g, Op.newMaterial());
    expect(Op.mergeByDistance(m)).toBe(36 - 8);
    Op.shade(m, false);
    expect(m.geometry.index).toBeNull();
    expect(m.geometry.attributes.position.count).toBe(36);
    Op.shade(m, true);
    expect(m.geometry.attributes.position.count).toBe(8);
    Op.flipNormals(m);
    expect(m.geometry.attributes.normal.getY(0)).not.toBe(0);
  });
  it('extrudes, deletes and merges in edit mode', () => {
    const plane = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
    const g = Op.editable(plane);
    const r = Op.extrude(g, [0, 1], 0.5);
    // Two moved triangles and four walls of two triangles each.
    expect(tris(r.geometry)).toBe(2 + 8);
    const top = Op.verticesOfFaces(r.geometry, [0, 1]).map((v) => r.geometry.attributes.position.getY(v));
    expect(top.every((y) => Math.abs(y - 0.5) < 1e-6)).toBe(true);
    const fewer = Op.deleteFaces(r.geometry, [0]);
    expect(tris(fewer)).toBe(9);
    const merged = Op.mergeAtCenter(g, [0, 1]);
    // Merging two corners of the quad collapses the triangle that had both.
    expect(tris(merged)).toBe(1);
    expect(Op.facesOfVertices(g, [0])).toEqual([0]);
    const w = Op.welded(r.geometry);
    expect(w.groups.length).toBe(8);
  });
  it('cuts one mesh with another (boolean subtract and union)', async () => {
    const a = Op.primitive('cube', 2);
    const b = Op.primitive('cube', 1);
    b.position.set(1, 1, 1);
    const root = new THREE.Group();
    root.add(a, b);
    await Op.boolean(a, b, 'subtract');
    expect(root.children).toEqual([a]);
    const bb = box(a);
    expect(bb.max.x).toBeCloseTo(1);
    // The corner is gone: a ray down at (0.75, …, 0.75) first meets the cut at y = 0.5.
    const hit = new THREE.Raycaster(new THREE.Vector3(0.75, 5, 0.75), new THREE.Vector3(0, -1, 0)).intersectObject(a)[0];
    expect(hit.point.y).toBeCloseTo(0.5, 3);
    const c = Op.primitive('cube', 1);
    c.position.set(2, 0, 0);
    root.add(c);
    await Op.boolean(a, c, 'union');
    expect(box(a).max.x).toBeCloseTo(2.5);
    // A moved, turned and stretched mesh stays where it was (a cut far away changes nothing).
    const d = Op.primitive('cube');
    d.position.set(2, 0, 0);
    d.rotation.y = 0.5;
    d.scale.set(2, 1, 1);
    const far = Op.primitive('sphere');
    far.position.set(10, 0, 0);
    root.add(d, far);
    const before = box(d);
    await Op.boolean(d, far, 'subtract');
    const after = box(d);
    expect(after.min.distanceTo(before.min)).toBeLessThan(1e-3);
    expect(after.max.distanceTo(before.max)).toBeLessThan(1e-3);
  });
  it('projects texture coordinates', () => {
    const m = Op.primitive('cylinder');
    for (const k of ['planar', 'cylinder', 'sphere', 'box'] as Op.UvKind[]) {
      Op.projectUv(m, k);
      const uv = m.geometry.attributes.uv;
      let lo = Infinity, hi = -Infinity;
      for (let i = 0; i < uv.count; i++) {
        lo = Math.min(lo, uv.getX(i), uv.getY(i));
        hi = Math.max(hi, uv.getX(i), uv.getY(i));
      }
      expect(lo).toBeGreaterThanOrEqual(-0.51);
      expect(hi).toBeLessThanOrEqual(1.01);
    }
  });
  it('simplifies heavy meshes', async () => {
    const m = new THREE.Mesh(new THREE.SphereGeometry(1, 64, 32), Op.newMaterial());
    const before = tris(m.geometry);
    await Op.simplify(m, 0.25);
    expect(tris(m.geometry)).toBeLessThan(before * 0.5);
    expect(tris(m.geometry)).toBeGreaterThan(50);
  });
  it('writes 3MF for printing: millimetres, Z up, a colour per part', async () => {
    const root = new THREE.Group();
    const a = Op.primitive('cube', 0.02);
    (a.material as THREE.MeshStandardMaterial).color.set('#ff0000');
    a.position.y = 0.01;
    root.add(a);
    const blob = await export3mf(root, { scale: 1000 });
    const zip = await JSZip.loadAsync(await blob.arrayBuffer());
    const xml = await zip.file('3D/3dmodel.model')!.async('string');
    expect(xml).toContain('unit="millimeter"');
    expect(xml).toContain('displaycolor="#FF0000FF"');
    expect((xml.match(/<triangle /g) ?? []).length).toBe(12);
    // Y up 0…20 mm becomes Z 0…20 mm.
    const zs = [...xml.matchAll(/z="([-\d.]+)"/g)].map((m) => Number(m[1]));
    expect(Math.min(...zs)).toBeCloseTo(0);
    expect(Math.max(...zs)).toBeCloseTo(20);
    expect(zip.file('[Content_Types].xml')).toBeTruthy();
  });
});
