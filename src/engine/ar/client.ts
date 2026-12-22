// The page's side of the tracker thread: target pictures in (as grey), camera frames out whenever the thread is free,
// the latest finds back.

import TrackerWorker from './worker?worker&inline';
import type { Found } from './tracker';

export interface TargetInfo {
  id: string;
  /** Prepared size (homographies are in these pixels). */
  w: number;
  h: number;
  rating: { stars: number; features: number; spread: number };
  /** Feature positions (0–1 of the picture), to show where the picture is easy to recognise. */
  points: [number, number][];
}

const PREP = 640;
/** Camera frames are tracked at this width. */
export const FRAME_W = 480;

export function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`cannot load ${url}`));
    img.src = url;
  });
}

export class ArClient {
  private worker: Worker = new TrackerWorker();
  private busy = false;
  private n = 0;
  private sent = 0;
  private canvas = document.createElement('canvas');
  private ctx = this.canvas.getContext('2d', { willReadFrequently: true })!;
  found: Found[] = [];
  /** Size of the frames being tracked. */
  frameW = FRAME_W;
  frameH = 360;
  targets: TargetInfo[] = [];
  timing = { detect: 0, track: 0 };
  /** Frames tracked a second. */
  fps = 0;
  onFound?: (f: Found[]) => void;
  private readyResolve: ((t: TargetInfo[]) => void) | null = null;

  constructor() {
    this.worker.onmessage = (e: MessageEvent) => {
      const m = e.data;
      if (m.t === 'ready') {
        this.targets = m.targets;
        this.readyResolve?.(m.targets);
        this.readyResolve = null;
      } else if (m.t === 'found') {
        this.busy = false;
        this.found = m.found;
        this.timing = m.timing;
        const now = performance.now();
        if (this.sent) this.fps = this.fps * 0.8 + (1000 / Math.max(1, now - this.sent)) * 0.2;
        this.onFound?.(m.found);
      }
    };
  }

  /** Prepares the targets (pictures by address); resolves with their sizes and ratings. */
  async setTargets(list: { id: string; url: string }[]): Promise<TargetInfo[]> {
    const imgs = await Promise.all(list.map(async (t) => ({ id: t.id, img: await loadImage(t.url).catch(() => null) })));
    const msg: { id: string; w: number; h: number; gray: ArrayBuffer }[] = [];
    for (const { id, img } of imgs) {
      if (!img) continue;
      const k = Math.min(1, PREP / Math.max(img.naturalWidth, img.naturalHeight));
      const w = Math.max(1, Math.round(img.naturalWidth * k)), h = Math.max(1, Math.round(img.naturalHeight * k));
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const g = c.getContext('2d', { willReadFrequently: true })!;
      g.drawImage(img, 0, 0, w, h);
      const rgba = g.getImageData(0, 0, w, h).data;
      const gray = new Uint8Array(w * h);
      for (let i = 0, j = 0; i < gray.length; i++, j += 4) gray[i] = (rgba[j] * 77 + rgba[j + 1] * 150 + rgba[j + 2] * 29) >> 8;
      msg.push({ id, w, h, gray: gray.buffer });
    }
    const ready = new Promise<TargetInfo[]>((r) => (this.readyResolve = r));
    this.worker.postMessage({ t: 'targets', targets: msg }, msg.map((m) => m.gray));
    return ready;
  }

  options(o: { maxTrack?: number; fov?: number; smoothing?: number }) {
    this.worker.postMessage({ t: 'options', o });
  }

  private lastFrame = 0;

  /** Sends a camera frame when the thread is free. */
  frame(src: CanvasImageSource, sw: number, sh: number) {
    if (this.busy || !sw || !sh) return;
    const t = performance.now();
    const dt = this.lastFrame ? Math.min(0.5, (t - this.lastFrame) / 1000) : 1 / 30;
    this.lastFrame = t;
    const w = FRAME_W, h = Math.round((FRAME_W * sh) / sw);
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.frameW = w;
    this.frameH = h;
    this.ctx.drawImage(src, 0, 0, w, h);
    const data = this.ctx.getImageData(0, 0, w, h).data;
    this.busy = true;
    this.sent = performance.now();
    this.worker.postMessage({ t: 'frame', n: ++this.n, rgba: data.buffer, w, h, dt }, [data.buffer]);
  }

  reset() {
    this.found = [];
    this.worker.postMessage({ t: 'reset' });
  }

  dispose() {
    this.worker.terminate();
  }
}
