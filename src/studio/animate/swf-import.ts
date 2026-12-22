// Importing a Flash movie (SWF) as an editable animation: the movie is read in the page, its
// pictures and sounds become exhibit media, the original is kept too (so the SWF layer can still
// play it exactly), and anything that could not be carried over is listed for the person.
import { signal } from '@preact/signals';
import type { Asset } from '../../shared/model';
import { assetUrl, upload } from '../../shared/api';
import { readSwf, type SwfMedia } from '../../engine/anim/swf';
import { uniqueName } from '../../engine/anim/edit';
import { toast } from '../../ui/kit';
import { registerUploaded } from '../media-import';
import { doc, update } from '../state';
import { openAnimation } from './model';

/** What the last import could not carry over (shown in a dialog by the workspace). */
export const importReport = signal<{ name: string; notes: string[]; media: number; symbols: number; frames: number } | null>(null);
export const importing = signal('');

/** Asks for a .swf file and imports it. */
export function importSwfDialog(): Promise<void> {
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.swf,application/x-shockwave-flash';
    input.onchange = async () => {
      const f = input.files?.[0];
      if (!f) return resolve();
      try {
        await importSwfBytes(new Uint8Array(await f.arrayBuffer()), f.name, null);
        resolve();
      } catch (e) {
        reject(e);
      }
    };
    input.click();
  });
}

/** Imports a SWF that is already one of the exhibit's media files. */
export async function importSwfAsset(a: Asset) {
  const res = await fetch(assetUrl(a));
  if (!res.ok) throw new Error(`Could not read ${a.name}`);
  await importSwfBytes(new Uint8Array(await res.arrayBuffer()), a.name, a);
}

async function storeAll(files: { name: string; blob: Blob }[]): Promise<(Asset | null)[]> {
  const raws: any[] = [];
  for (const f of files) {
    try {
      raws.push(await upload(`/api/project/upload?name=${encodeURIComponent(f.name)}`, f.blob, f.blob.type || 'application/octet-stream'));
    } catch (e) {
      raws.push({ error: `${f.name}: ${(e as Error).message}` });
    }
  }
  const stored = registerUploaded(raws.filter((r) => !r.error));
  let i = 0;
  return raws.map((r) => (r.error ? null : stored[i++] ?? null));
}

export async function importSwfBytes(bytes: Uint8Array, fileName: string, source: Asset | null) {
  if (!doc.value) throw new Error('Open an exhibit first');
  importing.value = `Reading ${fileName}…`;
  try {
    const r = await readSwf(bytes, fileName);
    importing.value = `Storing ${r.media.length} pictures and sounds…`;
    const files: { name: string; blob: Blob }[] = [];
    const ids: string[] = [];
    for (const m of r.media) {
      const blob = await encode(m).catch(() => null);
      if (!blob) {
        r.notes.push(`${m.name} could not be decoded and was left out.`);
        continue;
      }
      files.push({ name: safeName(m.name), blob });
      ids.push(m.id);
    }
    // The original movie too, unless it already is one of the exhibit's files.
    if (!source) files.push({ name: safeName(fileName), blob: new Blob([bytes as unknown as BlobPart], { type: 'application/x-shockwave-flash' }) });
    const stored = await storeAll(files);
    let json = JSON.stringify(r.anim);
    ids.forEach((pid, i) => {
      const a = stored[i];
      json = json.split(`"${pid}"`).join(JSON.stringify(a ? a.id : ''));
    });
    const anim = JSON.parse(json);
    anim.name = uniqueName((doc.value?.animations ?? []).map((a) => a.name), anim.name);
    const original = source ?? stored[stored.length - 1];
    if (original) anim.source = original.id;
    update((d) => void (d.animations ??= []).push(anim));
    openAnimation(anim.id);
    const frames = Math.max(1, ...anim.timeline.layers.map((l: any) => l.keyframes.reduce((n: number, k: any) => Math.max(n, k.at + k.duration), 0)));
    importReport.value = { name: anim.name, notes: r.notes, media: ids.length, symbols: anim.library.length, frames };
    toast(`Imported ${anim.name}: ${frames} frames, ${anim.library.length} symbols`, 'ok');
  } finally {
    importing.value = '';
  }
}

function safeName(n: string): string {
  return n.replace(/[^\w .-]+/g, '_').replace(/^\.+/, '') || 'media';
}

/** A file for a picture or sound of the movie (lossless pictures and JPEGs with alpha become PNGs). */
async function encode(m: SwfMedia): Promise<Blob> {
  if (m.rgba) {
    const c = document.createElement('canvas');
    c.width = m.rgba.w;
    c.height = m.rgba.h;
    const ctx = c.getContext('2d')!;
    ctx.putImageData(new ImageData(m.rgba.pixels as unknown as Uint8ClampedArray<ArrayBuffer>, m.rgba.w, m.rgba.h), 0, 0);
    return toPng(c);
  }
  const file = new Blob([m.file! as unknown as BlobPart], { type: m.mime });
  if (!m.alpha) return file;
  const img = await createImageBitmap(file);
  const c = document.createElement('canvas');
  c.width = img.width;
  c.height = img.height;
  const ctx = c.getContext('2d')!;
  ctx.drawImage(img, 0, 0);
  const data = ctx.getImageData(0, 0, c.width, c.height);
  const a = m.alpha;
  for (let i = 0; i < c.width * c.height && i < a.length; i++) data.data[i * 4 + 3] = a[i];
  ctx.putImageData(data, 0, 0);
  return toPng(c);
}

function toPng(c: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject(new Error('PNG'))), 'image/png'));
}
