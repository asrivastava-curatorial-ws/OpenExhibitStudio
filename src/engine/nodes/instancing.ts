// Instancing: a Geometry COMP drawn many times, each copy placed, turned, sized and coloured by
// data from a CHOP (channels), a DAT (table columns), a SOP (its points) or a TOP (its pixels).

import * as THREE from 'three';
import type { CookCtx, Channels } from './types';
import { readPicture } from './tops2';

/** Per-instance values by name (tx, ty, tz, rx, ry, rz, sx, sy, sz, scale, r, g, b, nx, ny, nz …). */
export interface InstanceData {
  count: number;
  has(name: string): boolean;
  get(name: string, i: number, fallback: number): number;
}

export const MAX_INSTANCES = 100000;

export function fromChannels(c: Channels): InstanceData {
  const count = Math.min(MAX_INSTANCES, Math.max(0, ...c.values.map((v) => v.length)));
  return {
    count,
    has: (n) => c.names.includes(n),
    get(n, i, d) {
      const k = c.names.indexOf(n);
      if (k < 0) return d;
      const a = c.values[k];
      return a.length ? a[Math.min(i, a.length - 1)] : d;
    },
  };
}

/** A table: the first row names the columns, each row after it is an instance. */
export function fromTable(rows: string[][]): InstanceData {
  const head = rows[0] ?? [];
  const body = rows.slice(1, MAX_INSTANCES + 1);
  return {
    count: body.length,
    has: (n) => head.includes(n),
    get(n, i, d) {
      const k = head.indexOf(n);
      const raw = k < 0 ? undefined : body[i]?.[k];
      if (raw === undefined || raw.trim() === '') return d;
      const v = Number(raw);
      return Number.isFinite(v) ? v : d;
    },
  };
}

/** A geometry's points: tx ty tz from the position, nx ny nz from the normal, r g b from a colour. */
export function fromGeometry(g: THREE.BufferGeometry): InstanceData {
  const pos = g.attributes.position;
  const nrm = g.attributes.normal;
  const col = g.attributes.color;
  const count = Math.min(MAX_INSTANCES, pos?.count ?? 0, g.drawRange.count === Infinity ? Infinity : g.drawRange.count);
  const attr: Record<string, [THREE.BufferAttribute | THREE.InterleavedBufferAttribute | undefined, number]> = {
    tx: [pos, 0], ty: [pos, 1], tz: [pos, 2], nx: [nrm, 0], ny: [nrm, 1], nz: [nrm, 2], r: [col, 0], g: [col, 1], b: [col, 2],
  };
  return {
    count,
    has: (n) => !!attr[n]?.[0],
    get(n, i, d) {
      const [a, k] = attr[n] ?? [undefined, 0];
      if (!a) return d;
      return k === 0 ? a.getX(i) : k === 1 ? a.getY(i) : a.getZ(i);
    },
  };
}

/** A picture's pixels: on a grid (tx ty from the place, r g b a from the colour) or as positions (rgb → xyz). */
export function fromPixels(px: { w: number; h: number; data: Float32Array }, mode: string, spacing: number): InstanceData {
  const count = Math.min(MAX_INSTANCES, px.w * px.h);
  const chan = (i: number, k: number) => px.data[i * 4 + k];
  return {
    count,
    has: (n) => ['tx', 'ty', 'tz', 'r', 'g', 'b', 'a', 'luma'].includes(n),
    get(n, i, d) {
      const x = i % px.w, y = Math.floor(i / px.w);
      switch (n) {
        case 'tx': return mode === 'position' ? chan(i, 0) : (x - (px.w - 1) / 2) * spacing;
        case 'ty': return mode === 'position' ? chan(i, 1) : ((px.h - 1) / 2 - y) * spacing;
        case 'tz': return mode === 'position' ? chan(i, 2) : 0;
        case 'r': return chan(i, 0);
        case 'g': return chan(i, 1);
        case 'b': return chan(i, 2);
        case 'a': return chan(i, 3);
        case 'luma': return 0.2126 * chan(i, 0) + 0.7152 * chan(i, 1) + 0.0722 * chan(i, 2);
        default: return d;
      }
    },
  };
}

/** The instances a Geometry COMP's parameters ask for, or null. */
export function instanceData(ctx: CookCtx): InstanceData | null {
  const name = String(ctx.p.instance ?? '');
  if (!name) return null;
  const o = ctx.rt.resolve(name, ctx.op.id);
  if (!o || o.id === ctx.op.id) return null;
  const res = ctx.rt.cook(o.id);
  if (!res) return null;
  if (res.chans) return fromChannels(res.chans);
  if (res.table) return fromTable(res.table.rows);
  if (res.geo) return fromGeometry(res.geo);
  if (res.tex) {
    const w = Math.max(1, Math.min(512, Math.round(Number(ctx.p.iacross) || 32))), h = Math.max(1, Math.min(512, Math.round(Number(ctx.p.idown) || 18)));
    const px = readPicture(ctx, res, [w, h], 'average', (res.w ?? 1) * (res.h ?? 1) > 1);
    return px ? fromPixels(px, String(ctx.p.itop ?? 'grid'), Number(ctx.p.ispace) || 0.1) : null;
  }
  return null;
}

const UP = new THREE.Vector3(0, 1, 0);

/** Writes the instances' matrices (and colours) into an instanced mesh. */
export function applyInstances(mesh: THREE.InstancedMesh, d: InstanceData, p: Record<string, any>) {
  const name = (k: string, def: string) => String(p[k] ?? def).trim();
  const [cr, cg, cb] = name('icolor', 'r g b').split(/\s+/);
  const hasColor = !!cr && d.has(cr);
  const alignNormal = !!p.inormal && d.has('nx');
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), v = new THREE.Vector3(), s = new THREE.Vector3(), c = new THREE.Color(), e = new THREE.Euler(), n = new THREE.Vector3();
  const deg = Math.PI / 180;
  const rx = name('irx', 'rx'), ry = name('irot', 'ry'), rz = name('irz', 'rz');
  const sx = name('isx', 'sx'), sy = name('isy', 'sy'), sz = name('isz', 'sz'), su = name('iscale', 'scale');
  const base = Number(p.isize ?? 1) || 1;
  for (let i = 0; i < mesh.count; i++) {
    v.set(d.get(name('itx', 'tx'), i, 0), d.get(name('ity', 'ty'), i, 0), d.get(name('itz', 'tz'), i, 0));
    if (alignNormal) q.setFromUnitVectors(UP, n.set(d.get('nx', i, 0), d.get('ny', i, 1), d.get('nz', i, 0)).normalize());
    else q.setFromEuler(e.set(d.get(rx, i, 0) * deg, d.get(ry, i, 0) * deg, d.get(rz, i, 0) * deg));
    const u = d.get(su, i, 1) * base;
    s.set(d.get(sx, i, 1) * u, d.get(sy, i, 1) * u, d.get(sz, i, 1) * u);
    mesh.setMatrixAt(i, m.compose(v, q, s));
    if (hasColor) mesh.setColorAt(i, c.setRGB(d.get(cr, i, 1), d.get(cg ?? cr, i, 1), d.get(cb ?? cr, i, 1)));
  }
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
}
