// Talks to the modelling worker: one build at a time per document (a newer request replaces a waiting one), and a
// fresh worker now and then (OpenCascade's memory is only given back when its worker ends).

import type { MechPart } from '../../shared/mech';
import type { PartResult } from '../../mech/kernel';

type Pending = { resolve: (v: any) => void; reject: (e: Error) => void };

let worker: Worker | null = null;
let seq = 0;
const pending = new Map<number, Pending>();
let builds = 0;

function getWorker(): Worker {
  if (worker && builds < 150) return worker;
  if (worker && pending.size === 0) {
    worker.terminate();
    worker = null;
  }
  if (!worker) {
    worker = new Worker(new URL('../../mech/worker.ts', import.meta.url), { type: 'module' });
    builds = 0;
    worker.onmessage = (e: MessageEvent) => {
      const { id, error, builds: n } = e.data;
      if (n) builds = n;
      const p = pending.get(id);
      if (!p) return;
      pending.delete(id);
      if (error) p.reject(new Error(error));
      else p.resolve(e.data);
    };
    worker.onerror = (e) => {
      for (const p of pending.values()) p.reject(new Error(e.message || 'The modelling worker stopped'));
      pending.clear();
      worker = null;
    };
  }
  return worker;
}

function call(msg: Record<string, unknown>): Promise<any> {
  const id = ++seq;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    getWorker().postMessage({ ...msg, id });
  });
}

/** Asset ids → addresses the worker can fetch. */
export type AssetUrls = Record<string, string>;

const latest = new Map<string, number>();
/** Builds a part; if a newer build of the same part was asked for meanwhile, this one resolves to null. */
export async function build(part: MechPart, assets: AssetUrls = {}): Promise<PartResult | null> {
  const ticket = (latest.get(part.id) ?? 0) + 1;
  latest.set(part.id, ticket);
  const r = await call({ op: 'build', part, assets });
  return latest.get(part.id) === ticket ? (r.result as PartResult) : null;
}

export const stepOf = async (part: MechPart, assets: AssetUrls = {}): Promise<Blob> => (await call({ op: 'step', part, assets })).blob;
export const stlOf = async (part: MechPart, assets: AssetUrls = {}): Promise<Blob> => (await call({ op: 'stl', part, assets })).blob;
export const viewOf = async (part: MechPart, dir: string, assets: AssetUrls = {}): Promise<{ view: { visible: string[]; hidden: string[] }; bbox: [number[], number[]] | null }> => call({ op: 'project', part, dir, assets });

/** One STEP file of an assembly: each component's part, turned (axis, degrees) and moved into place. */
export const assemblyStepOf = async (parts: MechPart[], placements: { part: string; name: string; axis: [number, number, number]; angle: number; t: [number, number, number] }[], assets: AssetUrls = {}): Promise<Blob> =>
  (await call({ op: 'asmStep', parts, placements, assets })).blob;
