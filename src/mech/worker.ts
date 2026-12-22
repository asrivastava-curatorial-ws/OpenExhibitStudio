// The modelling kernel in a worker: builds parts and exports them, so Studio stays responsive while OpenCascade
// works. Messages: { id, op: 'build' | 'step' | 'stl' | 'project', part, assets?, dir? } → { id, result } or { id, error }.

import occtWasm from 'replicad-opencascadejs/wasm?url';
import gcsWasm from '@salusoft89/planegcs/dist/planegcs_dist/planegcs.wasm?url';
import { initKernel, buildPart, exportStep, exportStl, projectView, type BodyResult } from './kernel';
import type { MechPart } from '../shared/mech';

let ready: Promise<void> | null = null;
let builds = 0;

const transfers = (bodies: BodyResult[]) => bodies.flatMap((b) => [b.vertices.buffer, b.normals.buffer, b.triangles.buffer, b.lines.buffer]) as ArrayBuffer[];

self.onmessage = async (e: MessageEvent) => {
  const { id, op, part, assets, dir, parts, placements } = e.data as { id: number; op: string; part: MechPart; assets?: Record<string, string>; dir?: string; parts?: MechPart[]; placements?: { part: string; name: string; axis: [number, number, number]; angle: number; t: [number, number, number] }[] };
  try {
    ready ??= initKernel({ occtWasm, gcsWasm });
    await ready;
    const fetchAsset = async (aid: string) => {
      const url = assets?.[aid];
      if (!url) return null;
      const r = await fetch(url);
      return r.ok ? r.arrayBuffer() : null;
    };
    if (op === 'asmStep' && parts && placements) {
      // Every component's solids, turned and moved into place, in one STEP file.
      const shapes: any[] = [], names: string[] = [];
      const built = new Map<string, any[]>();
      for (const q of parts) built.set(q.id, (await buildPart(q, { assets: fetchAsset, mesh: false })).shapes);
      for (const pl of placements) {
        for (const s of built.get(pl.part) ?? []) {
          let c = s.clone();
          if (Math.abs(pl.angle) > 1e-9) c = c.rotate(pl.angle, [0, 0, 0], pl.axis);
          shapes.push(c.translate(pl.t));
          names.push(pl.name);
        }
      }
      (self as unknown as Worker).postMessage({ id, blob: exportStep(shapes, names) });
      return;
    }
    const built = await buildPart(part, { assets: fetchAsset, mesh: op === 'build' });
    builds++;
    if (op === 'build') {
      (self as unknown as Worker).postMessage({ id, result: built.result, builds }, transfers(built.result.bodies));
    } else if (op === 'step') {
      (self as unknown as Worker).postMessage({ id, blob: exportStep(built.shapes, built.shapes.map((_, i) => `${part.name} ${i + 1}`)) });
    } else if (op === 'stl') {
      (self as unknown as Worker).postMessage({ id, blob: exportStl(built.shapes) });
    } else if (op === 'project') {
      (self as unknown as Worker).postMessage({ id, view: projectView(built.shapes, (dir ?? 'front') as 'front'), bbox: built.result.bbox });
    }
    for (const s of built.shapes) (s as { delete?: () => void }).delete?.();
  } catch (err) {
    (self as unknown as Worker).postMessage({ id, error: err instanceof Error ? err.message : String(err) });
  }
};
