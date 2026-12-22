// Clip thumbnails for the clip grid: pictures as they are, a frame from videos, and a rendered
// still for generators, scenes, networks and other live sources. Kept in memory only.

import { signal } from '@preact/signals';
import type { Clip, Exhibit } from '../../shared/model';
import { assetUrl } from '../../shared/api';
import type { Engine } from '../../engine/engine';

const cache = new Map<string, string>();
const pending = new Set<string>();
/** Bumped when a thumbnail becomes available. */
export const thumbRev = signal(0);

function keyOf(clip: Clip): string {
  const s = clip.source;
  return s.type === 'generator' ? `gen:${s.gen}:${JSON.stringify(s.params)}` : JSON.stringify(s);
}

let engineRef: Engine | null = null;
/** The mixer workspace's engine renders stills of live sources. */
export function setThumbEngine(e: Engine | null) {
  engineRef = e;
}

function videoFrame(url: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const v = document.createElement('video');
    v.muted = true;
    v.preload = 'auto';
    v.crossOrigin = 'anonymous';
    v.src = url;
    const fail = () => reject(new Error('no frame'));
    v.onerror = fail;
    v.onloadedmetadata = () => {
      v.currentTime = Math.min(1, (v.duration || 2) * 0.1);
    };
    v.onseeked = () => {
      const c = document.createElement('canvas');
      c.width = 160;
      c.height = Math.max(1, Math.round((160 * v.videoHeight) / Math.max(1, v.videoWidth)));
      c.getContext('2d')!.drawImage(v, 0, 0, c.width, c.height);
      resolve(c.toDataURL('image/jpeg', 0.75));
      v.removeAttribute('src');
      v.load();
    };
    setTimeout(fail, 15000);
  });
}

/** URL of a thumbnail ('' while it is being made, or for sources without a picture). */
export function thumbnail(clip: Clip, doc: Exhibit, compId: string): string {
  const s = clip.source;
  if (s.type === 'media') {
    const a = doc.assets[s.asset];
    if (!a) return '';
    if (a.kind === 'image') return assetUrl(a);
    if (a.kind !== 'video') return '';
    const k = `v:${a.id}`;
    if (cache.has(k)) return cache.get(k)!;
    if (!pending.has(k)) {
      pending.add(k);
      videoFrame(assetUrl(a)).then((u) => { cache.set(k, u); thumbRev.value++; }).catch(() => cache.set(k, '')).finally(() => pending.delete(k));
    }
    return '';
  }
  if (s.type === 'camera') return '';
  const k = keyOf(clip);
  if (cache.has(k)) return cache.get(k)!;
  if (!pending.has(k) && engineRef) {
    pending.add(k);
    const e = engineRef;
    const at = e.clockNow() - 2000;
    // Give the source a few frames (scenes load pictures, networks cook).
    let tries = 0;
    const attempt = () => {
      tries++;
      const url = e.snapshot({ preview: { comp: compId, clip: clip.id, at } });
      if (url && tries > 3) {
        cache.set(k, url);
        pending.delete(k);
        thumbRev.value++;
      } else if (tries < 30) setTimeout(attempt, 120);
      else pending.delete(k);
    };
    setTimeout(attempt, 50);
  }
  return '';
}

/** Forgets the thumbnail of a clip (its source changed). */
export function dropThumbnail(clip: Clip) {
  cache.delete(keyOf(clip));
}
