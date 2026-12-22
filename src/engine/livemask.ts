// Live masks: a camera watches what is in front of a projector and the output lights only that
// (visitors, objects on a table) or everything but that (light kept off people's faces). Each
// camera picture becomes a small mask texture; the output pass looks it up through the measured
// projector → camera map (maskshape.ts), so the mask lands where the camera saw it.

import * as THREE from 'three';
import type { LiveMask } from '../shared/model';
import { boxBlur, clean, grow, unpackMaskMap } from './maskshape';
import { openCamera, closeCamera, cameraMask, listCameras } from './layers/media';

export const MASK_W = 320;

/** What the detector needs of the settings. */
export type DetectSettings = Pick<LiveMask, 'detect' | 'threshold' | 'grow' | 'feather' | 'smallest' | 'hold' | 'learn'>;

/** Finds people or objects in small camera pictures, one after another. */
export class MaskDetector {
  /** The empty scene (RGB, 0..255), learned or given. */
  ref: Float32Array | null = null;
  /** 0..1 per pixel, soft-edged. */
  readonly out: Float32Array;
  private held: Float32Array;
  constructor(readonly w: number, readonly h: number) {
    this.out = new Float32Array(w * h);
    this.held = new Float32Array(w * h);
  }

  /** `rgba`: the camera picture; for `people`, the person model's result in red. `dt` in seconds. */
  step(rgba: Uint8ClampedArray, s: DetectSettings, dt: number): Float32Array {
    const { w, h } = this, n = w * h, bin = new Uint8Array(n), thr = s.threshold;
    let rgb: Float32Array | null = null, gain = 1;
    if (s.detect === 'people') {
      for (let i = 0; i < n; i++) bin[i] = rgba[i * 4] >= thr * 255 ? 1 : 0;
    } else if (s.detect === 'new') {
      const ch = [0, 1, 2].map((c) => {
        const a = new Float32Array(n);
        for (let i = 0; i < n; i++) a[i] = rgba[i * 4 + c];
        return boxBlur(a, w, h, 1);
      });
      rgb = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) rgb[i * 3 + c] = ch[c][i];
      if (!this.ref || this.ref.length !== n * 3) this.ref = Float32Array.from(rgb);
      const ref = this.ref;
      // The whole picture a little brighter or darker (automatic exposure, daylight) is not an
      // object: the middle one of the pixels' ratios is the camera's change.
      const ratios: number[] = [];
      for (let i = 0; i < n; i += 37) {
        const a = rgb[i * 3] + rgb[i * 3 + 1] + rgb[i * 3 + 2], b = ref[i * 3] + ref[i * 3 + 1] + ref[i * 3 + 2];
        if (b > 45) ratios.push(a / b);
      }
      ratios.sort((a, b) => a - b);
      if (ratios.length > 20) gain = Math.min(1.6, Math.max(0.6, ratios[ratios.length >> 1]));
      for (let i = 0; i < n; i++) {
        let d = 0;
        for (let c = 0; c < 3; c++) d = Math.max(d, Math.abs(rgb[i * 3 + c] - ref[i * 3 + c] * gain));
        bin[i] = d >= thr * 255 ? 1 : 0;
      }
    } else {
      const g = new Float32Array(n);
      for (let i = 0; i < n; i++) g[i] = 0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2];
      const b = boxBlur(g, w, h, 1), t = thr * 255;
      for (let i = 0; i < n; i++) bin[i] = (s.detect === 'bright' ? b[i] >= t : b[i] <= t) ? 1 : 0;
    }
    const min = Math.max(3, s.smallest * n);
    let b = clean(bin, w, h, min, min * 4);
    if (rgb && s.learn > 0) {
      // Slow changes of the empty scene (daylight, a moved chair's shadow) are learned where nothing
      // stands; a wide margin keeps people's soft edges and shadows out of it.
      const near = grow(b, w, h, 6), k = Math.min(1, dt / s.learn), ref = this.ref!;
      for (let i = 0; i < n; i++) if (!near[i]) for (let c = 0; c < 3; c++) ref[i * 3 + c] += (rgb[i * 3 + c] - ref[i * 3 + c]) * k;
    }
    b = grow(b, w, h, s.grow * w);
    // At once when something comes, slowly when it goes: no flicker, no light lagging behind.
    const fade = s.hold > 0 ? (dt * 1000) / s.hold : 1, held = this.held;
    for (let i = 0; i < n; i++) held[i] = b[i] ? 1 : Math.max(0, held[i] - fade);
    this.out.set(boxBlur(held, w, h, Math.max(1, s.feather * w)));
    return this.out;
  }
}

/** The simulated visitor (no camera): a figure walking to and fro in front of a grey wall. */
export function simPicture(t: number, w: number, h: number): Uint8ClampedArray<ArrayBuffer> {
  const out = new Uint8ClampedArray(w * h * 4), cx = simVisitor(t) * w;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const k = (y * w + x) * 4, u = (x - cx) / w, v = y / h;
      const head = (u / 0.035) ** 2 + ((v - 0.34) / 0.075) ** 2 < 1, body = Math.abs(u) < 0.055 && v > 0.42 && v < 0.8;
      const c = head || body ? [214, 170, 140] : [62, 64, 68];
      const n = ((x * 7919 + y * 104729 + Math.floor(t * 20) * 31) % 7) - 3;
      out[k] = c[0] + n; out[k + 1] = c[1] + n; out[k + 2] = c[2] + n; out[k + 3] = 255;
    }
  return out;
}

/** Where the simulated visitor stands (0..1 of the picture's width). `__oexSimVisitor` pins it (tests). */
export function simVisitor(t: number): number {
  const fixed = (globalThis as any).__oexSimVisitor;
  return typeof fixed === 'number' ? fixed : 0.5 + 0.28 * Math.sin(t * 0.6);
}

/** One camera watched with one set of detection settings; its mask is a texture. */
export class LiveMaskSource {
  readonly canvas = document.createElement('canvas');
  texture: THREE.DataTexture;
  detector: MaskDetector;
  /** starting, ok, or why there is no mask. */
  state: 'starting' | 'ok' | 'lost' = 'starting';
  error = '';
  private g: CanvasRenderingContext2D;
  private cam: ReturnType<typeof openCamera> | null = null;
  private camKey = '';
  private lastTime = -1;
  private lastAt = performance.now();
  private opened = 0;
  private closed = false;
  private data!: Uint8Array;
  private refImage: HTMLImageElement | null = null;

  constructor(public s: LiveMask) {
    this.g = this.canvas.getContext('2d', { willReadFrequently: true })!;
    this.detector = this.resize(MASK_W, 180);
    this.texture = this.makeTexture();
    if (s.ref) {
      const img = new Image();
      img.onload = () => { this.refImage = img; this.useRef(); };
      img.src = s.ref;
    }
    if (s.camera !== 'sim') void this.open();
  }

  private resize(w: number, h: number): MaskDetector {
    this.canvas.width = w;
    this.canvas.height = h;
    this.data = new Uint8Array(w * h);
    return (this.detector = new MaskDetector(w, h));
  }

  private makeTexture() {
    const t = new THREE.DataTexture(this.data, this.detector.w, this.detector.h, THREE.RedFormat, THREE.UnsignedByteType);
    t.minFilter = t.magFilter = THREE.LinearFilter;
    t.unpackAlignment = 1;
    t.needsUpdate = true;
    return t;
  }

  /** The saved picture of the empty scene, at the detector's size. */
  private useRef() {
    if (!this.refImage) return;
    const { w, h } = this.detector, c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const g = c.getContext('2d')!;
    g.drawImage(this.refImage, 0, 0, w, h);
    const d = g.getImageData(0, 0, w, h).data, ref = new Float32Array(w * h * 3);
    for (let i = 0; i < w * h; i++) for (let k = 0; k < 3; k++) ref[i * 3 + k] = d[i * 4 + k];
    this.detector.ref = ref;
  }

  private async open() {
    this.opened = performance.now();
    // A camera's id can change (another computer, another USB port): its name finds it again.
    const all = await listCameras();
    if (this.closed) return;
    const key = all.some((c) => c.id === this.s.camera) || !this.s.cameraLabel ? this.s.camera : this.s.cameraLabel;
    if (this.cam) closeCamera(this.camKey);
    this.camKey = key;
    this.cam = openCamera(key);
  }

  /** Looks for a new camera picture; call every frame. */
  tick() {
    const now = performance.now();
    if (this.s.camera === 'sim') {
      if (now - this.lastAt < 40) return;
      const { w, h } = this.detector;
      this.g.putImageData(new ImageData(simPicture(now / 1000, w, h), w, h), 0, 0);
      return this.process(now);
    }
    const v = this.cam?.video;
    const ended = !!this.cam?.stream?.getVideoTracks().every((t) => t.readyState === 'ended');
    if (v && !ended && v.readyState >= 2 && v.videoWidth && v.currentTime !== this.lastTime) {
      this.lastTime = v.currentTime;
      const h = Math.max(16, Math.round((MASK_W * v.videoHeight) / v.videoWidth));
      if (h !== this.detector.h) {
        this.resize(MASK_W, h);
        this.texture.dispose();
        this.texture = this.makeTexture();
        this.useRef();
      }
      if (this.s.detect === 'people') {
        const m = cameraMask(this.camKey);
        // The model is still loading, or thinking about the last picture.
        if (!m) { this.lastAt = now; return; }
        this.g.fillStyle = '#000';
        this.g.fillRect(0, 0, MASK_W, h);
        this.g.drawImage(m, 0, 0, MASK_W, h);
      } else this.g.drawImage(v, 0, 0, MASK_W, h);
      return this.process(now);
    }
    if (now - this.lastAt > 3000) {
      this.state = 'lost';
      this.error = this.cam?.error || 'The camera shows no picture';
      if (now - this.opened > 6000) void this.open();
    }
  }

  private process(now: number) {
    const { w, h } = this.detector, first = this.state !== 'ok';
    const out = this.detector.step(this.g.getImageData(0, 0, w, h).data, this.s, first ? 0 : Math.min(0.5, (now - this.lastAt) / 1000));
    for (let i = 0; i < out.length; i++) this.data[i] = out[i] * 255;
    this.texture.needsUpdate = true;
    this.lastAt = now;
    this.state = 'ok';
    this.error = '';
  }

  /** The camera's picture now, small, to compare with later (the empty scene). */
  emptyScene(): string {
    const v = this.cam?.video, c = document.createElement('canvas');
    c.width = this.detector.w;
    c.height = this.detector.h;
    const g = c.getContext('2d')!;
    if (this.s.camera === 'sim') {
      // The simulated wall without its visitor.
      const pin = (globalThis as any).__oexSimVisitor;
      (globalThis as any).__oexSimVisitor = -1;
      g.putImageData(new ImageData(simPicture(0, c.width, c.height), c.width, c.height), 0, 0);
      (globalThis as any).__oexSimVisitor = pin;
    } else {
      if (!v || v.readyState < 2) throw new Error(this.error || 'The camera shows no picture');
      g.drawImage(v, 0, 0, c.width, c.height);
    }
    return c.toDataURL('image/jpeg', 0.92);
  }

  /** The camera's own video (Studio's preview); null for the simulator, whose picture is `canvas`. */
  get video(): HTMLVideoElement | null {
    return this.cam?.video ?? null;
  }

  dispose() {
    this.closed = true;
    if (this.cam) closeCamera(this.camKey);
    this.cam = null;
    this.texture.dispose();
  }
}

/** What an output's shader needs this frame. */
export interface LiveMaskView {
  tex: THREE.Texture | null;
  map: THREE.DataTexture;
  settings: LiveMask;
  ok: boolean;
}

/** The live masks of one page: cameras are shared by outputs with the same detection settings. */
export class LiveMasks {
  private sources = new Map<string, { src: LiveMaskSource; used: number }>();
  private maps = new Map<string, { uv: string; tex: THREE.DataTexture | null }>();
  private keys = new WeakMap<LiveMask, string>();
  private frame = 0;

  /** Once per frame, before the outputs are drawn. */
  begin() {
    this.frame++;
    for (const [k, e] of this.sources) if (e.used < this.frame - 60) { e.src.dispose(); this.sources.delete(k); }
  }

  view(output: string, s: LiveMask | undefined): LiveMaskView | null {
    if (!s?.on || !s.map) return null;
    let m = this.maps.get(output);
    if (!m || m.uv !== s.map.uv) {
      m?.tex?.dispose();
      const v = unpackMaskMap(s.map);
      const tex = v && new THREE.DataTexture(v, s.map.cols, s.map.rows, THREE.RGBAFormat, THREE.FloatType);
      if (tex) tex.needsUpdate = true;
      this.maps.set(output, (m = { uv: s.map.uv, tex }));
    }
    if (!m.tex) return null;
    let key = this.keys.get(s);
    if (!key) this.keys.set(s, (key = JSON.stringify([s.camera, s.cameraLabel, s.detect, s.threshold, s.grow, s.feather, s.smallest, s.hold, s.learn, s.ref ?? ''])));
    let e = this.sources.get(key);
    if (!e) this.sources.set(key, (e = { src: new LiveMaskSource(s), used: this.frame }));
    if (e.used !== this.frame) { e.used = this.frame; e.src.tick(); }
    return { tex: e.src.texture, map: m.tex, settings: s, ok: e.src.state === 'ok' };
  }

  dispose() {
    for (const e of this.sources.values()) e.src.dispose();
    for (const m of this.maps.values()) m.tex?.dispose();
    this.sources.clear();
    this.maps.clear();
  }
}
