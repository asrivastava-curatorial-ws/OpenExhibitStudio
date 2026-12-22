// Kit files (.oexkit): a diorama with the models its own parts and placed models use, in one ZIP, to share a
// design between exhibits and people. diorama.json holds the design; models/ the model files.
import JSZip from 'jszip';
import type { Asset, Diorama } from '../../shared/model';

export const KIT_FORMAT = 'openexhibit-diorama';

export interface KitFile {
  diorama: Diorama;
  /** The models, by the asset ids the design uses. */
  models: { id: string; name: string; file: string; data: Uint8Array }[];
}

/** The asset ids of the models a diorama uses (its own parts and placed models). */
export function modelsUsed(d: Diorama): string[] {
  const ids = new Set<string>();
  for (const cp of d.custom ?? []) ids.add(cp.asset);
  for (const p of d.pieces) if (p.part.startsWith('asset:')) ids.add(p.part.slice(6));
  return [...ids];
}

const extOf = (path: string) => (/\.[A-Za-z0-9]+$/.exec(path)?.[0] ?? '.glb').toLowerCase();

/** Writes a kit file; `read` gives the bytes of a model asset. */
export async function writeKit(d: Diorama, assets: Record<string, Asset>, read: (a: Asset) => Promise<Uint8Array>): Promise<Blob> {
  const zip = new JSZip();
  const models: { id: string; name: string; file: string }[] = [];
  for (const id of modelsUsed(d)) {
    const a = assets[id];
    if (!a) continue;
    const file = `models/${id}${extOf(a.path)}`;
    zip.file(file, await read(a));
    models.push({ id, name: a.name, file });
  }
  zip.file('diorama.json', JSON.stringify({ format: KIT_FORMAT, version: 1, diorama: d, models }, null, 1));
  return zip.generateAsync({ type: 'blob', compression: 'DEFLATE', mimeType: 'application/zip' });
}

/** Reads a kit file (a ZIP with diorama.json, or the JSON alone). */
export async function readKit(data: Blob | ArrayBuffer | Uint8Array): Promise<KitFile> {
  const bytes = data instanceof Blob ? new Uint8Array(await data.arrayBuffer()) : data instanceof Uint8Array ? data : new Uint8Array(data);
  let json: any;
  const zipped = bytes[0] === 0x50 && bytes[1] === 0x4b;
  const zip = zipped ? await JSZip.loadAsync(bytes) : null;
  if (zip) {
    const f = zip.file('diorama.json');
    if (!f) throw new Error('This is not a diorama kit file (no diorama.json in it)');
    json = JSON.parse(await f.async('string'));
  } else json = JSON.parse(new TextDecoder().decode(bytes));
  if (json?.format !== KIT_FORMAT || !json.diorama?.pieces) throw new Error('This is not a diorama kit file');
  const d = json.diorama as Diorama;
  if (d.kind !== 'kit' && d.kind !== 'scene') throw new Error('The diorama in this file is of an unknown kind');
  const models: KitFile['models'] = [];
  for (const m of (json.models ?? []) as { id: string; name: string; file: string }[]) {
    const f = zip?.file(m.file);
    if (f) models.push({ ...m, data: await f.async('uint8array') });
  }
  return { diorama: d, models };
}

/**
 * The diorama with new ids and the model ids of this exhibit: `map` takes the file's asset ids to the exhibit's
 * (models that could not be added are dropped with the parts and pieces that used them).
 */
export function adoptKit(d: Diorama, map: Record<string, string>, newId: (prefix: string) => string): Diorama {
  const out: Diorama = structuredClone(d);
  out.id = newId('DIO');
  out.custom = (out.custom ?? []).filter((cp) => map[cp.asset]).map((cp) => ({ ...cp, asset: map[cp.asset] }));
  const own = new Set(out.custom.map((cp) => `custom:${cp.id}`));
  out.pieces = out.pieces
    .filter((p) => (p.part.startsWith('asset:') ? !!map[p.part.slice(6)] : p.part.startsWith('custom:') ? own.has(p.part) : true))
    .map((p) => ({ ...p, id: newId('DP'), part: p.part.startsWith('asset:') ? `asset:${map[p.part.slice(6)]}` : p.part }));
  if (!out.custom.length) delete out.custom;
  return out;
}
