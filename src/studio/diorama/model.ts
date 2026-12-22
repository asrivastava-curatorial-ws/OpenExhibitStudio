// State of the Diorama workspace: the open diorama, tool, chosen parts, level, selection and
// brush, and the changes made to the exhibit document.
import { signal } from '@preact/signals';
import type { Diorama, DioramaPiece } from '../../shared/model';
import { newId } from '../../shared/model';
import { doc, update } from '../state';
import { COLLECTIONS, SCALES, collectionOf, defaultStorey } from './catalog';
import { TEMPLATES, fromTemplate } from './kit';
import { GROUND, PAINTS, caseSize, newTerrain, type BrushMode } from './terrain';

export type KitTool = 'select' | 'floor' | 'wall' | 'prop' | 'erase';
export type SceneTool = 'select' | 'sculpt' | 'paint' | 'place' | 'scatter';

export const dioId = signal('');
export const kitTool = signal<KitTool>('floor');
export const sceneTool = signal<SceneTool>('select');
/** Chosen part for each kind ('' = the collection's first). */
export const choice = signal<{ floor: string; wall: string; prop: string; collection: string }>({ floor: '', wall: '', prop: '', collection: '' });
export const level = signal(0);
export const selected = signal<string[]>([]);
/** The selected light (scenes). */
export const selLight = signal('');
/** Turn (degrees) of the next prop placed. */
export const ghostTurn = signal(0);
export const brush = signal<{ mode: BrushMode; radius: number; strength: number; color: string; vary: boolean; spacing: number }>({ mode: 'raise', radius: 80, strength: 0.5, color: PAINTS[0][0], vary: true, spacing: 60 });
export const show = signal({ upper: false, figure: true, grid: true, glass: true, keys: false });
export const step = signal('layout');
export const look = signal<'studio' | 'warm' | 'cool' | 'evening'>('studio');
export const gizmo = signal<'translate' | 'rotate' | 'scale'>('translate');
export const busy = signal('');
/** Bumped when the 3D view must redraw without a document change (models loaded). */
export const redraw = signal(0);

export function dioramas(): Diorama[] {
  return doc.value?.dioramas ?? [];
}

export function current(): Diorama | null {
  return dioramas().find((d) => d.id === dioId.value) ?? null;
}

/** Changes the open diorama (one undo step; the same `key` within a second joins it). */
export function change(fn: (d: Diorama) => void, key = '') {
  const id = dioId.value;
  update((x) => {
    const d = (x.dioramas ?? []).find((y) => y.id === id);
    if (d) fn(d);
  }, key);
}

export function open(id: string) {
  dioId.value = id;
  selected.value = [];
  selLight.value = '';
  level.value = 0;
  const d = current();
  if (d) {
    step.value = d.kind === 'kit' ? (d.pieces.length ? 'parts' : 'layout') : 'case';
    choice.value = { ...choice.value, collection: d.collection };
  }
}

/** The part chosen for a kind, or the collection's first. */
export function chosen(kind: 'floor' | 'wall' | 'prop'): string {
  const d = current();
  const c = collectionOf(choice.value.collection || d?.collection || 'town');
  const v = choice.value[kind];
  const list = kind === 'floor' ? c.floors : kind === 'wall' ? c.walls : c.props;
  const ok = (id: string) => list.includes(id) || c.roofs.includes(id) || /^(asset|custom):|^(prop|roof|kit)\./.test(id);
  return v && ok(v) ? v : list[0];
}

export function uniqueName(base: string): string {
  const names = new Set(dioramas().map((d) => d.name));
  if (!names.has(base)) return base;
  for (let i = 2; ; i++) if (!names.has(`${base} ${i}`)) return `${base} ${i}`;
}

export function newKit(o: { name: string; collection: string; template: string; scale: number }): Diorama {
  const s = SCALES.find((x) => x.n === o.scale) ?? SCALES[1];
  const t = TEMPLATES.find((x) => x.id === o.template) ?? TEMPLATES[0];
  const base: Diorama = {
    id: newId('DIO'), name: uniqueName(o.name || 'Diorama'), kind: 'kit', scale: s.n, grid: [3, 3, 1], cell: s.cell,
    collection: o.collection, pieces: [], base: 'frame', fit: 0.15, bed: [256, 256],
  };
  Object.assign(base, fromTemplate(t, o.collection, base, () => newId('DP')));
  if (defaultStorey(s.n, s.cell) !== s.storey) base.storey = s.storey;
  return base;
}

export function newScene(o: { name: string; scale: number; size: [number, number, number] }): Diorama {
  const [w, depth, h] = o.size;
  const d: Diorama = {
    id: newId('DIO'), name: uniqueName(o.name || 'Scene'), kind: 'scene', scale: o.scale, grid: [1, 1, 1], cell: 50,
    collection: 'nature', pieces: [], case: [w, depth, h], backdrop: { shape: 'curved', color: '#9cc3e6' },
    terrain: newTerrain(w, depth, Math.max(5, Math.min(w, depth) / 60)), glass: true, bed: [256, 256],
    lights: [
      { id: newId('DL'), kind: 'spot', position: [-w * 0.3, h * 1.1, depth * 0.6], target: [0, GROUND, 0], color: '#fff4e0', intensity: 3 },
      { id: newId('DL'), kind: 'area', position: [w * 0.35, h * 1.2, depth * 0.3], target: [0, GROUND, -depth * 0.1], color: '#dfe9ff', intensity: 1.5 },
    ],
    viewpoints: [],
  };
  return d;
}

export function addDiorama(d: Diorama) {
  update((x) => void (x.dioramas ??= []).push(d));
  open(d.id);
}

export function addPieces(list: Omit<DioramaPiece, 'id'>[], key = ''): string[] {
  const ids = list.map(() => newId('DP'));
  change((d) => list.forEach((p, i) => d.pieces.push({ ...p, id: ids[i] })), key);
  return ids;
}

export function removePieces(ids: string[], key = '') {
  const set = new Set(ids);
  change((d) => void (d.pieces = d.pieces.filter((p) => !set.has(p.id))), key);
  selected.value = selected.value.filter((s) => !set.has(s));
}

export function patchPiece(id: string, patch: Partial<DioramaPiece>, key = '') {
  change((d) => {
    const p = d.pieces.find((x) => x.id === id);
    if (p) Object.assign(p, patch);
  }, key);
}

/** Case size of a scene (width, depth, height in mm). */
export const sizeOf = (d: Diorama) => caseSize(d);

export { COLLECTIONS };
