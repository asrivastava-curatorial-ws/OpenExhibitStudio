// Convert to HAP: the browser decodes the movie frame by frame, a worker encodes each frame as a
// HAP texture, and the core writes the QuickTime file into the exhibit (hapwriter.rs). Nothing
// outside the app is needed (ffmpeg can do the same with `-c:v hap`).

import type { Asset } from '../shared/model';
import { api, assetUrl } from '../shared/api';
import { registerUploaded } from './media-import';

export interface HapOptions {
  /** HAP (DXT1) or HAP Alpha (DXT5, keeps transparency). */
  alpha: boolean;
  /** Longest side in pixels (0: as the movie is). */
  maxSize: number;
  fps: number;
}

export async function convertToHap(a: Asset, opt: HapOptions, progress: (done: number, total: number) => void, cancelled: () => boolean): Promise<Asset | null> {
  const video = document.createElement('video');
  video.muted = true;
  video.preload = 'auto';
  video.crossOrigin = 'anonymous';
  video.src = assetUrl(a);
  await new Promise<void>((ok, fail) => {
    video.onloadeddata = () => ok();
    video.onerror = () => fail(new Error('This movie cannot be read here (try MP4 with H.264, or WebM).'));
  });
  const vw = video.videoWidth, vh = video.videoHeight;
  const k = opt.maxSize > 0 ? Math.min(1, opt.maxSize / Math.max(vw, vh)) : 1;
  const w = Math.max(4, Math.floor((vw * k) / 4) * 4), h = Math.max(4, Math.floor((vh * k) / 4) * 4);
  const total = Math.max(1, Math.round(video.duration * opt.fps));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const g = canvas.getContext('2d', { willReadFrequently: true })!;
  const { job } = await api('/api/hap/start', { name: a.name, width: w, height: h, fps: opt.fps, format: opt.alpha ? 'alpha' : 'hap' });
  const worker = new Worker(new URL('./hap-worker.ts', import.meta.url), { type: 'module' });
  const waiting = new Map<number, (f: Uint8Array) => void>();
  worker.onmessage = (e: MessageEvent<{ id: number; frame: Uint8Array }>) => waiting.get(e.data.id)?.(e.data.frame);
  const encode = (id: number, rgba: Uint8Array) => new Promise<Uint8Array>((ok) => {
    waiting.set(id, ok);
    worker.postMessage({ id, rgba, w, h, format: opt.alpha ? 'dxt5' : 'dxt1' }, [rgba.buffer]);
  });
  const seek = (t: number) => new Promise<void>((ok) => {
    video.onseeked = () => ok();
    video.currentTime = t;
  });
  try {
    let sending: Promise<unknown> = Promise.resolve();
    for (let i = 0; i < total; i++) {
      if (cancelled()) throw new Error('cancelled');
      await seek(Math.min(video.duration - 0.001, (i + 0.5) / opt.fps));
      g.clearRect(0, 0, w, h);
      g.drawImage(video, 0, 0, w, h);
      const rgba = new Uint8Array(g.getImageData(0, 0, w, h).data.buffer);
      const frame = await encode(i, rgba);
      waiting.delete(i);
      // Frames go to the core in order; the next one is decoded meanwhile.
      await sending;
      sending = fetch(`/api/hap/frame?job=${job}`, { method: 'POST', body: frame as Uint8Array<ArrayBuffer> }).then((r) => {
        if (!r.ok) throw new Error(`could not write frame ${i + 1}`);
      });
      progress(i + 1, total);
    }
    await sending;
    const raw = await api('/api/hap/finish', { job });
    // Registering reads the new movie's size and length (and finds it is HAP).
    const [asset] = registerUploaded([raw]);
    return asset ?? null;
  } catch (e) {
    await api('/api/hap/cancel', { job }).catch(() => {});
    if ((e as Error).message === 'cancelled') return null;
    throw e;
  } finally {
    worker.terminate();
    video.removeAttribute('src');
    video.load();
  }
}
