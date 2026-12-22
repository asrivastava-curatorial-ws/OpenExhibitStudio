// Bringing media into the exhibit: from paths (native dialog), from dropped files, and from PDFs
// (each page becomes a picture, rendered offline with pdf.js).

import { probeHap } from '../engine/live/hap';
import type { Asset } from '../shared/model';
import { newId } from '../shared/model';
import { api, assetUrl, dialog, MEDIA_FILTERS, upload } from '../shared/api';
import { doc, update } from './state';
import { toast, errorToast } from '../ui/kit';

/** Adds files the core already stored (upload or import results) to the exhibit's assets. */
export function registerUploaded(raw: any[]): Asset[] {
  return register(raw);
}

export function register(raw: any[]): Asset[] {
  const added: Asset[] = [];
  for (const a of raw) {
    if (a.error) {
      toast(a.error, 'error');
      continue;
    }
    const existing = Object.values(doc.value?.assets ?? {}).find((x) => x.sha256 === a.sha256 && x.path === a.path);
    if (existing) {
      added.push(existing);
      continue;
    }
    const extra = Object.fromEntries(['up', 'stereo', 'frames', 'fps', 'source', 'width', 'height', 'duration', 'licence', 'licenceUrl', 'creator', 'credit', 'sourceUrl', 'sim', 'media', 'codec'].filter((k) => a[k] !== undefined && a[k] !== '').map((k) => [k, a[k]]));
    added.push({ id: newId('A'), name: a.name, path: a.path, kind: a.kind, sha256: a.sha256, size: a.size, ...extra });
  }
  if (added.length) {
    update((d) => {
      for (const a of added) d.assets[a.id] = a;
    });
    for (const a of added) probe(a);
  }
  return added;
}

/** Reads picture size or media length in the browser and stores it on the asset. */
export function probe(a: Asset): Promise<Asset> {
  const url = assetUrl(a);
  return new Promise((resolve) => {
    const done = (patch: Partial<Asset>) => {
      update((d) => {
        if (d.assets[a.id]) Object.assign(d.assets[a.id], patch);
      }, `probe-${a.id}`);
      resolve({ ...a, ...patch });
    };
    if (a.kind === 'image') {
      const img = new Image();
      img.onload = () => done({ width: img.naturalWidth, height: img.naturalHeight });
      img.onerror = () => resolve(a);
      img.src = url;
    } else if (a.kind === 'video' && /\.(mov|mp4|m4v|qt)$/i.test(a.path)) {
      // HAP movies play from their frames (the browser's video element cannot decode them).
      probeHap(url).then((ix) => {
        if (ix) done({ codec: 'hap', duration: ix.duration, width: ix.width, height: ix.height });
        else probeElement(a, url, done, resolve);
      });
    } else if (a.kind === 'video' || a.kind === 'audio') {
      probeElement(a, url, done, resolve);
    } else resolve(a);
  });
}

function probeElement(a: Asset, url: string, done: (patch: Partial<Asset>) => void, resolve: (a: Asset) => void) {
  const el = document.createElement(a.kind === 'video' ? 'video' : 'audio');
  el.preload = 'metadata';
  el.onloadedmetadata = () => done({ duration: el.duration, ...(a.kind === 'video' ? { width: (el as HTMLVideoElement).videoWidth, height: (el as HTMLVideoElement).videoHeight } : {}) });
  el.onerror = () => resolve(a);
  el.src = url;
}

export async function importPaths(paths: string[]): Promise<Asset[]> {
  if (!paths.length) return [];
  try {
    const r = await api('/api/project/assets', { paths });
    return register(r.assets);
  } catch (e) {
    errorToast(e);
    return [];
  }
}

/** OpenLift Studio's results of a job (its folder or job.json): splats, 4D splats, meshes, stereo videos. */
export async function importOpenLift(path?: string): Promise<Asset[]> {
  const chosen = path ?? (await dialog({ kind: 'folder', title: 'Choose an OpenLift Studio job folder (it holds job.json)' }))[0];
  if (!chosen) return [];
  try {
    const r = await api<any>('/api/project/openlift', { path: chosen });
    const added = register(r.assets ?? []);
    if (r.missing?.length) toast(`${r.missing.length} result file(s) of the job were not found`, 'warn');
    toast(added.length ? `Added ${added.length} file(s) from “${r.job?.title || 'OpenLift'}”: ${added.map((a) => a.name).join(', ')}` : 'The job has no splats, meshes or stereo videos to add', added.length ? 'ok' : 'warn', 6000);
    return added;
  } catch (e) {
    errorToast(e);
    return [];
  }
}

export async function importDialog(folder = false): Promise<Asset[]> {
  const paths = await dialog(folder ? { kind: 'folder', title: 'Choose the folder of a web interactive (with index.html)' } : { kind: 'open', title: 'Add media to the exhibit', multiple: true, filters: MEDIA_FILTERS });
  return importPaths(paths);
}

export async function importFiles(files: File[]): Promise<Asset[]> {
  const raw: any[] = [];
  for (const f of files) {
    try {
      raw.push(await upload(`/api/project/upload?name=${encodeURIComponent(f.name)}`, f));
    } catch (e) {
      raw.push({ error: `${f.name}: ${(e as Error).message}` });
    }
  }
  return register(raw);
}

/** Renders every page of a PDF asset to a picture asset (up to 200 pages). */
export async function pdfPages(pdf: Asset, width = 1920, onProgress?: (i: number, n: number) => void): Promise<Asset[]> {
  const pdfjs = await import('pdfjs-dist');
  const worker = await import('pdfjs-dist/build/pdf.worker.min.mjs?url');
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  const data = await (await fetch(assetUrl(pdf))).arrayBuffer();
  const file = await pdfjs.getDocument({ data }).promise;
  const n = Math.min(file.numPages, 200);
  const raw: any[] = [];
  for (let i = 1; i <= n; i++) {
    onProgress?.(i, n);
    const page = await file.getPage(i);
    const vp0 = page.getViewport({ scale: 1 });
    const vp = page.getViewport({ scale: width / vp0.width });
    const c = document.createElement('canvas');
    c.width = Math.round(vp.width);
    c.height = Math.round(vp.height);
    await page.render({ canvas: c, canvasContext: c.getContext('2d')!, viewport: vp } as any).promise;
    const blob = await new Promise<Blob>((r) => c.toBlob((b) => r(b!), 'image/jpeg', 0.9));
    const base = pdf.name.replace(/\.pdf$/i, '');
    raw.push(await upload(`/api/project/upload?name=${encodeURIComponent(`${base}-page-${String(i).padStart(3, '0')}.jpg`)}`, blob));
  }
  return register(raw);
}
