// A small glTF 2.0 binary (GLB) writer for parts and assemblies: one mesh per part (its bodies), one node per
// component, and an animation that moves the components (a mechanism turning). Millimetres and Z up go in; the
// file is in metres with Y up (as glTF wants), so 3D model layers show it the right way up.

import type { BodyResult } from './kernel';

export interface GlbMesh { name: string; color: string; metal?: boolean; bodies: BodyResult[] }
export interface GlbNode { name: string; mesh: number; /** Column-major 4×4 (mm, Z up). */ matrix: number[] }
export interface GlbAnimation {
  name: string;
  times: number[];
  /** Per node: a column-major matrix for each time. */
  tracks: { node: number; matrices: number[][] }[];
}

const hexRgb = (h: string): [number, number, number] => {
  const v = parseInt(h.replace('#', '').padEnd(6, '0').slice(0, 6), 16);
  const lin = (c: number) => { const s = c / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
  return [lin((v >> 16) & 255), lin((v >> 8) & 255), lin(v & 255)];
};

/** Translation and rotation (quaternion x, y, z, w) of a rigid column-major matrix. */
export function trsOf(m: number[]): { t: [number, number, number]; q: [number, number, number, number] } {
  const [m00, m10, m20, , m01, m11, m21, , m02, m12, m22, , tx, ty, tz] = m;
  const tr = m00 + m11 + m22;
  let x: number, y: number, z: number, w: number;
  if (tr > 0) { const s = 0.5 / Math.sqrt(tr + 1); w = 0.25 / s; x = (m21 - m12) * s; y = (m02 - m20) * s; z = (m10 - m01) * s; }
  else if (m00 > m11 && m00 > m22) { const s = 2 * Math.sqrt(1 + m00 - m11 - m22); w = (m21 - m12) / s; x = 0.25 * s; y = (m01 + m10) / s; z = (m02 + m20) / s; }
  else if (m11 > m22) { const s = 2 * Math.sqrt(1 + m11 - m00 - m22); w = (m02 - m20) / s; x = (m01 + m10) / s; y = 0.25 * s; z = (m12 + m21) / s; }
  else { const s = 2 * Math.sqrt(1 + m22 - m00 - m11); w = (m10 - m01) / s; x = (m02 + m20) / s; y = (m12 + m21) / s; z = 0.25 * s; }
  const l = Math.hypot(x, y, z, w) || 1;
  return { t: [tx, ty, tz], q: [x / l, y / l, z / l, w / l] };
}

export function toGlb(meshes: GlbMesh[], nodes: GlbNode[], animations: GlbAnimation[] = [], name = 'mechanism'): Uint8Array {
  const chunks: Uint8Array[] = [];
  let offset = 0;
  const bufferViews: any[] = [], accessors: any[] = [];
  const pushView = (data: ArrayBufferView, target?: number) => {
    const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    const pad = (4 - (bytes.byteLength % 4)) % 4;
    chunks.push(bytes, new Uint8Array(pad));
    bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: bytes.byteLength, ...(target ? { target } : {}) });
    offset += bytes.byteLength + pad;
    return bufferViews.length - 1;
  };
  const accessor = (view: number, componentType: number, count: number, type: string, minmax?: { min: number[]; max: number[] }) => {
    accessors.push({ bufferView: view, componentType, count, type, ...(minmax ?? {}) });
    return accessors.length - 1;
  };
  const materials = meshes.map((m) => ({ name: m.name, pbrMetallicRoughness: { baseColorFactor: [...hexRgb(m.color), 1], metallicFactor: m.metal ? 0.6 : 0, roughnessFactor: 0.55 } }));
  const gltfMeshes = meshes.map((m, mi) => ({
    name: m.name,
    primitives: m.bodies.filter((b) => b.triangles.length).map((b) => {
      const pos = new Float32Array(b.vertices.length);
      for (let i = 0; i < pos.length; i++) pos[i] = b.vertices[i] * 0.001;
      const min = [0, 1, 2].map((k) => { let v = Infinity; for (let i = k; i < pos.length; i += 3) v = Math.min(v, pos[i]); return v; });
      const max = [0, 1, 2].map((k) => { let v = -Infinity; for (let i = k; i < pos.length; i += 3) v = Math.max(v, pos[i]); return v; });
      const p = accessor(pushView(pos, 34962), 5126, pos.length / 3, 'VEC3', { min, max });
      const n = accessor(pushView(new Float32Array(b.normals), 34962), 5126, b.normals.length / 3, 'VEC3');
      const idx = accessor(pushView(new Uint32Array(b.triangles), 34963), 5125, b.triangles.length, 'SCALAR');
      return { attributes: { POSITION: p, NORMAL: n }, indices: idx, material: mi };
    }),
  }));
  // Z up (mm) → Y up (m): the root turns −90° about X; children keep millimetre placements scaled.
  const gltfNodes: any[] = [{ name, rotation: [-Math.SQRT1_2, 0, 0, Math.SQRT1_2], children: nodes.map((_, i) => i + 1) }];
  for (const n of nodes) {
    const { t, q } = trsOf(n.matrix);
    gltfNodes.push({ name: n.name, mesh: n.mesh, translation: t.map((v) => v * 0.001), rotation: q });
  }
  const gltfAnims = animations.map((a) => {
    const times = accessor(pushView(new Float32Array(a.times)), 5126, a.times.length, 'SCALAR', { min: [Math.min(...a.times)], max: [Math.max(...a.times)] });
    const samplers: any[] = [], channels: any[] = [];
    for (const tr of a.tracks) {
      const ts = new Float32Array(a.times.length * 3), qs = new Float32Array(a.times.length * 4);
      let prev: [number, number, number, number] | null = null;
      tr.matrices.forEach((m, i) => {
        const { t, q } = trsOf(m);
        // Keep quaternions on one side (no flips between keys).
        if (prev && prev[0] * q[0] + prev[1] * q[1] + prev[2] * q[2] + prev[3] * q[3] < 0) q.forEach((v, k) => (q[k] = -v));
        prev = q;
        ts.set(t.map((v) => v * 0.001), i * 3);
        qs.set(q, i * 4);
      });
      samplers.push({ input: times, output: accessor(pushView(ts), 5126, a.times.length, 'VEC3'), interpolation: 'LINEAR' });
      channels.push({ sampler: samplers.length - 1, target: { node: tr.node + 1, path: 'translation' } });
      samplers.push({ input: times, output: accessor(pushView(qs), 5126, a.times.length, 'VEC4'), interpolation: 'LINEAR' });
      channels.push({ sampler: samplers.length - 1, target: { node: tr.node + 1, path: 'rotation' } });
    }
    return { name: a.name, samplers, channels };
  });
  const json = {
    asset: { version: '2.0', generator: 'OpenExhibit Studio mechanics' },
    scene: 0, scenes: [{ name, nodes: [0] }], nodes: gltfNodes, meshes: gltfMeshes, materials,
    ...(gltfAnims.length ? { animations: gltfAnims } : {}),
    buffers: [{ byteLength: offset }], bufferViews, accessors,
  };
  let jsonBytes = new TextEncoder().encode(JSON.stringify(json));
  const jpad = (4 - (jsonBytes.length % 4)) % 4;
  if (jpad) { const j = new Uint8Array(jsonBytes.length + jpad).fill(0x20); j.set(jsonBytes); jsonBytes = j; }
  const total = 12 + 8 + jsonBytes.length + 8 + offset;
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, total, true);
  dv.setUint32(12, jsonBytes.length, true);
  dv.setUint32(16, 0x4e4f534a, true);
  out.set(jsonBytes, 20);
  let at = 20 + jsonBytes.length;
  dv.setUint32(at, offset, true);
  dv.setUint32(at + 4, 0x004e4942, true);
  at += 8;
  for (const c of chunks) { out.set(c, at); at += c.byteLength; }
  return out;
}
