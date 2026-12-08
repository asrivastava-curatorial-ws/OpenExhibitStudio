// Camera inputs measured in a renderer page and sent to the core like hardware inputs:
//   markers — printed ArUco markers (physical books, objects on a table): marker id, page, x, y, count
//   motion  — movement in front of the camera (interactive floors and walls): motion, x, y, present
// Declared as devices with the "vision" transport; channel addresses name the measure.

import type { Device } from '../shared/model';
import { openCamera, closeCamera, peekCamera } from './layers/media';
import { detectMarkers, printableSvg } from './markers';

type Send = (device: string, channel: string, value: number) => void;

const W = 640, H = 360;

class Run {
  private timer = 0;
  private canvas = document.createElement('canvas');
  private ctx: CanvasRenderingContext2D;
  private prev: Float32Array | null = null;
  private last = new Map<string, number>();
  private sentAt = new Map<string, number>();
  private candidate = { id: -2, count: 0 };
  private present = { state: 0, since: 0, cand: 0 };
  private camera: string;

  constructor(private dev: Device, camera: string, private send: Send) {
    this.camera = camera;
    this.canvas.width = W;
    this.canvas.height = H;
    this.ctx = this.canvas.getContext('2d', { willReadFrequently: true })!;
    openCamera(camera);
    const mode = String(dev.settings.mode ?? 'markers');
    this.timer = window.setInterval(() => this.tick(mode), mode === 'markers' ? 150 : 100);
  }

  private emit(measure: string, value: number, minStep = 0) {
    const prev = this.last.get(measure);
    if (prev !== undefined && Math.abs(prev - value) <= minStep) return;
    const now = performance.now();
    if (minStep > 0 && now - (this.sentAt.get(measure) ?? 0) < 90) return;
    this.last.set(measure, value);
    this.sentAt.set(measure, now);
    for (const c of this.dev.channels) {
      if (c.direction !== 'in') continue;
      if ((c.address || c.name) === measure) this.send(this.dev.id, c.name, value);
    }
  }

  private frame(): ImageData | null {
    const video = peekCamera(this.camera);
    if (!video || video.readyState < 2 || !video.videoWidth) return null;
    this.ctx.drawImage(video, 0, 0, W, H);
    return this.ctx.getImageData(0, 0, W, H);
  }

  private tick(mode: string) {
    const img = this.frame();
    if (!img) return;
    if (mode === 'markers') this.markers(img);
    else this.motion(img);
  }

  private markers(img: ImageData) {
    let found: { id: number; center: [number, number] }[] = [];
    try {
      found = detectMarkers(img);
    } catch {
      return;
    }
    this.emit('count', found.length);
    // The marker nearest the middle of the picture wins (a book shows one page at a time).
    let best: any = null, bestD = Infinity;
    for (const m of found) {
      const [cx, cy] = m.center;
      const d = Math.hypot(cx / W - 0.5, cy / H - 0.5);
      if (d < bestD) { bestD = d; best = { id: m.id, x: cx / W, y: cy / H }; }
    }
    const id = best ? best.id : -1;
    // Two matching detections in a row before a change counts.
    if (id === this.candidate.id) this.candidate.count++;
    else this.candidate = { id, count: 1 };
    if (this.candidate.count < 2) return;
    this.emit('marker', id);
    if (id >= 1) this.emit('page', id + Number(this.dev.settings.pageOffset ?? 0));
    if (best) {
      this.emit('x', Math.round(best.x * 1000) / 1000, 0.005);
      this.emit('y', Math.round(best.y * 1000) / 1000, 0.005);
    }
  }

  private motion(img: ImageData) {
    // Greyscale at a quarter size, lightly blurred by the scaling.
    const w = 160, h = 90;
    const g = new Float32Array(w * h);
    const d = img.data;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = ((y * 4) * W + x * 4) * 4;
      g[y * w + x] = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    }
    const prev = this.prev;
    this.prev = g;
    if (!prev) return;
    const threshold = Number(this.dev.settings.threshold ?? 22);
    let n = 0, sx = 0, sy = 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      if (Math.abs(g[y * w + x] - prev[y * w + x]) > threshold) { n++; sx += x; sy += y; }
    }
    const amount = n / (w * h);
    this.emit('motion', Math.round(amount * 1000) / 1000, 0.01);
    if (n > 20) {
      const mirror = this.dev.settings.mirror !== false && this.dev.settings.mirror !== 'false';
      const x = sx / n / w;
      this.emit('x', Math.round((mirror ? 1 - x : x) * 1000) / 1000, 0.01);
      this.emit('y', Math.round((sy / n / h) * 1000) / 1000, 0.01);
    }
    const now = performance.now();
    const cand = amount > Number(this.dev.settings.presence ?? 0.01) ? 1 : 0;
    if (cand !== this.present.cand) { this.present.cand = cand; this.present.since = now; }
    if (cand !== this.present.state && now - this.present.since > (cand ? 300 : 3000)) {
      this.present.state = cand;
      this.emit('present', cand);
    }
  }

  dispose() {
    clearInterval(this.timer);
    closeCamera(this.camera);
  }
}

/** Runs every vision device of this computer. */
export class VisionInputs {
  private runs = new Map<string, { key: string; run: Run }>();
  constructor(private send: Send) {}

  /** `devices`: the exhibit's devices of this computer with the site's settings merged in. */
  update(devices: Device[]) {
    const wanted = new Set<string>();
    for (const d of devices) {
      if (d.transport !== 'vision') continue;
      wanted.add(d.id);
      const camera = String(d.settings.camera ?? '');
      const key = JSON.stringify([d.settings, d.channels, camera]);
      const cur = this.runs.get(d.id);
      if (cur?.key === key) continue;
      cur?.run.dispose();
      this.runs.set(d.id, { key, run: new Run(d, camera, this.send) });
    }
    for (const [id, r] of this.runs) if (!wanted.has(id)) { r.run.dispose(); this.runs.delete(id); }
  }

  dispose() {
    for (const r of this.runs.values()) r.run.dispose();
    this.runs.clear();
  }
}

/** Printable ArUco markers (SVG), one per page/id. */
export async function markerSvg(id: number): Promise<string> {
  return printableSvg(id);
}

/** Devices of `node` with this computer's site settings merged over the exhibit's defaults. */
export function siteDevices(devices: Device[], site: { devices?: Record<string, Record<string, unknown>> } | undefined, node: string, firstNode: string): Device[] {
  return devices
    .filter((d) => (d.node || firstNode) === node)
    .map((d) => ({ ...d, settings: { ...d.settings, ...((site?.devices?.[d.id] as any) ?? {}) } }));
}
