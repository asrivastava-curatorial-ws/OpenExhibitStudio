// Mechanics workspace state: the open document (part, assembly or drawing), the built result of the part, what is
// selected in the view, the sketch being edited and the feature dialog that is open.

import { signal, computed } from '@preact/signals';
import type { Exhibit } from '../../shared/model';
import type { MechDoc, MechPart, MechAssembly, MechDrawing, Feature, TopoRef } from '../../shared/mech';
import { doc, update } from '../state';
import type { PartResult } from '../../mech/kernel';
import { assetUrl } from '../../shared/api';

export const docId = signal('');

export const mechDoc = computed<MechDoc | null>(() => {
  const list = doc.value?.mechanics ?? [];
  return list.find((d) => d.id === docId.value) ?? null;
});
export const part = computed<MechPart | null>(() => (mechDoc.value?.kind === 'part' ? mechDoc.value : null));
export const assembly = computed<MechAssembly | null>(() => (mechDoc.value?.kind === 'assembly' ? mechDoc.value : null));
export const drawing = computed<MechDrawing | null>(() => (mechDoc.value?.kind === 'drawing' ? mechDoc.value : null));

/** Edits the open document (with undo). */
export function change<T extends MechDoc = MechDoc>(fn: (d: T) => void, coalesce = '') {
  const id = mechDoc.value?.id;
  if (!id) return;
  update((x: Exhibit) => {
    const d = (x.mechanics ?? []).find((y) => y.id === id);
    if (d) fn(d as T);
  }, coalesce);
}

/** The part as built (with the feature being edited in place, while a dialog is open). */
export const result = signal<PartResult | null>(null);
export const building = signal(false);
export const buildError = signal('');

/** Something picked in the view. */
export type Pick =
  | { kind: 'face'; body: number; index: number }
  | { kind: 'edge'; body: number; index: number }
  | { kind: 'body'; body: number }
  | { kind: 'plane'; name: 'XY' | 'XZ' | 'YZ' }
  | { kind: 'cplane'; id: string }
  | { kind: 'profile'; sketch: string; region: number }
  | { kind: 'sketch'; id: string }
  | { kind: 'point'; sketch: string; id: string };

export const sel = signal<Pick[]>([]);
export const hover = signal<Pick | null>(null);
export const samePick = (a: Pick, b: Pick) => JSON.stringify(a) === JSON.stringify(b);

/** The sketch open for editing (its feature id), or null. */
export const editSketch = signal<string | null>(null);

/** The feature dialog: a draft of a new or edited feature (it is built in place of `index`). */
export const dialog = signal<{ feature: Feature; index: number; isNew: boolean; error?: string } | null>(null);

/** Hidden bodies, sketches and planes in the view (by key). */
export const hidden = signal<Set<string>>(new Set(['plane:XY', 'plane:XZ', 'plane:YZ']));
export const status = signal('');
/** Bumped to draw the view again. */
export const viewRev = signal(0);
export const ribbonTab = signal<'solid' | 'sketch' | 'inspect' | 'assemble' | 'make'>('solid');

/** A face or edge of the shown part as a reference that survives rebuilding. */
export function topoRef(p: Pick): TopoRef | null {
  const r = result.value;
  if (!r || (p.kind !== 'face' && p.kind !== 'edge')) return null;
  const b = r.bodies[p.body];
  if (!b) return null;
  const box = r.bbox;
  const rel = (q: [number, number, number]): [number, number, number] => (box ? [0, 1, 2].map((i) => { const s = box[1][i] - box[0][i]; return s > 1e-9 ? (q[i] - box[0][i]) / s : 0.5; }) as [number, number, number] : [0, 0, 0]);
  if (p.kind === 'face') {
    const f = b.faces[p.index];
    return f ? { at: f.center, rel: rel(f.center), dir: f.normal, kind: f.type } : null;
  }
  const e = b.edges[p.index];
  return e ? { at: e.mid, rel: rel(e.mid), dir: e.dir, kind: e.type } : null;
}

/** Asset addresses the modelling worker can fetch (files for Import features). */
export function assetUrls(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const a of Object.values(doc.value?.assets ?? {})) out[a.id] = new URL(assetUrl(a), location.href).href;
  return out;
}

// For tests and the browser console.
(globalThis as any).__oexMech = { docId, mechDoc, part, result, sel, hover, editSketch, dialog, hidden, status, building };
