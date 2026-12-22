// Video, sound and live camera layers. Videos stay in step across outputs and computers by
// following the show clock (from when their scene opened, or a timeline's position).

import * as THREE from 'three';
import { HapPlayer } from '../live/hap';
import { LayerView, type Frame, type PointerEv } from './base';
import { fitUv } from '../assets';

/** Keeps a media element close to a target time: nudges the rate for small drift, seeks for large. */
export function syncMedia(el: HTMLMediaElement, target: number, playing: boolean) {
  if (!Number.isFinite(target) || el.readyState < 1) return;
  const dur = Number.isFinite(el.duration) ? el.duration : Infinity;
  const t = Math.max(0, Math.min(target, dur - 0.02));
  if (!playing) {
    if (!el.paused) el.pause();
    if (Math.abs(el.currentTime - t) > 0.04) el.currentTime = t;
    return;
  }
  const drift = el.currentTime - t;
  if (Math.abs(drift) > 0.6 || (el.paused && Math.abs(drift) > 0.1)) {
    el.currentTime = t;
    el.playbackRate = 1;
  } else if (Math.abs(drift) > 0.025) {
    el.playbackRate = Math.max(0.9, Math.min(1.1, 1 - drift * 0.5));
  } else if (el.playbackRate !== 1) el.playbackRate = 1;
  if (el.paused) el.play().catch(() => {});
}

/** Position (s) and play state of a media layer at show time `f.t`. */
export function mediaTime(layerId: string, props: any, f: Frame, host: LayerView['host'], duration: number): { pos: number; playing: boolean } {
  if (props.timeline) {
    const tl = host.timelinePos(props.timeline, f.t);
    if (tl) {
      const pos = tl.pos - (props.offset || 0);
      return { pos, playing: tl.playing && pos >= 0 && pos < duration };
    }
  }
  // Free-running: from when the scene opened, or from the last restart/pause command.
  let origin = f.since;
  const cmd = f.state?.media?.[layerId];
  let playing = props.autoplay !== false;
  if (cmd) {
    if (cmd.cmd === 'restart' || cmd.cmd === 'play') {
      if (cmd.cmd === 'restart' || cmd.at > origin) origin = cmd.cmd === 'restart' ? cmd.at : origin;
      playing = true;
    } else if (cmd.cmd === 'pause') {
      const pos = (cmd.at - origin) / 1000;
      return { pos: props.loop && duration > 0 ? pos % duration : pos, playing: false };
    }
  }
  let pos = (f.t - origin) / 1000;
  if (props.loop && duration > 0 && Number.isFinite(duration)) pos = ((pos % duration) + duration) % duration;
  else if (pos >= duration) playing = false;
  return { pos, playing };
}

export class VideoLayer extends LayerView {
  interactive = true;
  video: HTMLVideoElement | null = null;
  private src = '';
  private tex: THREE.VideoTexture | null = null;
  private lastSync = 0;
  /** HAP movies play from their frames instead of a video element. */
  private hap: HapPlayer | null = null;
  hit() {
    return !!this.layer.actions?.length;
  }
  update(f: Frame) {
    const p = this.layer.props;
    if (p.asset !== this.src) {
      this.release();
      this.src = p.asset;
      if (p.asset && this.host.assets.asset(p.asset)?.codec === 'hap') {
        this.hap = new HapPlayer(this.host.assets.url(p.asset));
      } else if (p.asset) {
        this.video = this.host.assets.video(p.asset, p.loop !== false);
        this.tex = new THREE.VideoTexture(this.video);
        this.tex.flipY = false;
        this.tex.colorSpace = THREE.SRGBColorSpace;
        (this.material as THREE.MeshBasicMaterial).map = this.tex;
        (this.material as THREE.MeshBasicMaterial).needsUpdate = true;
      }
    }
    if (this.hap) {
      this.updateHap(f);
      return;
    }
    const v = this.video;
    if (!v || !this.tex) return;
    // A stereo 3D video on an ordinary screen: one eye (the left of side-by-side, the top of over-under).
    const stereo = !p.stereo || p.stereo === 'auto' ? this.host.assets.asset(p.asset)?.stereo ?? '' : p.stereo === 'none' ? '' : p.stereo;
    const eye = stereoEye(stereo, v.videoWidth, v.videoHeight);
    const fit = fitUv(p.fit, eye.w, eye.h, this.w, this.h);
    this.tex.repeat.set(fit.repeat[0] * eye.repeat[0], fit.repeat[1] * eye.repeat[1]);
    this.tex.offset.set(eye.offset[0] + fit.offset[0] * eye.repeat[0], eye.offset[1] + fit.offset[1] * eye.repeat[1]);
    this.scaleFit = fit.scale;
    if (f.editing) {
      if (!v.paused) v.pause();
      if (v.readyState >= 1 && v.currentTime < 0.05) v.currentTime = Math.min(1, (v.duration || 2) / 2);
      return;
    }
    v.loop = p.loop !== false;
    v.muted = !this.host.audible(f.screen);
    v.volume = Math.max(0, Math.min(1, p.volume ?? 1));
    if (f.t - this.lastSync > 200) {
      this.lastSync = f.t;
      const { pos, playing } = mediaTime(this.layer.id, p, f, this.host, v.duration || Infinity);
      syncMedia(v, pos, playing);
    }
  }
  private updateHap(f: Frame) {
    const h = this.hap!;
    const p = this.layer.props;
    const dur = h.duration || Infinity;
    const { pos, playing } = f.editing ? { pos: Math.min(1, (h.duration || 2) / 2), playing: false } : mediaTime(this.layer.id, p, f, this.host, dur);
    const tex = h.render(this.host.renderer, pos, playing ? 1 : 0);
    if (!tex) return;
    const m = this.material as THREE.MeshBasicMaterial;
    if (m.map !== tex) {
      m.map = tex;
      m.needsUpdate = true;
    }
    // Render targets are bottom-up.
    this.flipY = true;
    const fit = fitUv(p.fit, h.width, h.height, this.w, this.h);
    tex.repeat.set(...fit.repeat);
    tex.offset.set(...fit.offset);
    this.scaleFit = fit.scale;
  }
  pointer(e: PointerEv) {
    if (e.type === 'up' && this.layer.actions?.length) this.host.emit('press', this.layer.id);
  }
  private release() {
    this.hap?.dispose();
    this.hap = null;
    if (this.video) {
      this.video.pause();
      this.video.removeAttribute('src');
      this.video.load();
    }
    this.tex?.dispose();
    this.video = null;
    this.tex = null;
  }
  dispose() {
    this.release();
    super.dispose();
  }
}

export class AudioLayer extends LayerView {
  private audio: HTMLAudioElement | null = null;
  private src = '';
  private lastSync = 0;
  update(f: Frame) {
    const p = this.layer.props;
    (this.material as THREE.MeshBasicMaterial).visible = false;
    if (p.asset !== this.src) {
      this.audio?.pause();
      this.src = p.asset;
      this.audio = p.asset ? this.host.assets.audio(p.asset) : null;
    }
    const a = this.audio;
    if (!a || f.editing) return;
    a.loop = p.loop !== false;
    a.volume = Math.max(0, Math.min(1, p.volume ?? 1));
    a.muted = !this.host.audible(f.screen);
    if (f.t - this.lastSync > 250) {
      this.lastSync = f.t;
      const { pos, playing } = mediaTime(this.layer.id, p, f, this.host, a.duration || Infinity);
      syncMedia(a, pos, playing);
    }
  }
  dispose() {
    this.audio?.pause();
    this.audio = null;
    super.dispose();
  }
}

// ---------------------------------------------------------------- cameras

interface CameraStream {
  video: HTMLVideoElement;
  stream: MediaStream | null;
  users: number;
  error: string;
  segmenter?: Segmenter;
}

const streams = new Map<string, CameraStream>();

/** Opens (or shares) a camera by device id or label ('' = default camera). */
export function openCamera(device: string): CameraStream {
  let s = streams.get(device);
  if (s) {
    s.users++;
    return s;
  }
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  s = { video, stream: null, users: 1, error: '' };
  streams.set(device, s);
  const want: MediaStreamConstraints = { audio: false, video: { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } } };
  (async () => {
    try {
      let constraints = want;
      if (device) {
        const all = await navigator.mediaDevices.enumerateDevices();
        const match = all.find((d) => d.kind === 'videoinput' && (d.deviceId === device || d.label === device || d.label.includes(device)));
        if (match) constraints = { ...want, video: { ...(want.video as object), deviceId: { exact: match.deviceId } } };
      }
      const stream = await navigator.mediaDevices.getUserMedia(constraints);
      s!.stream = stream;
      video.srcObject = stream;
      await video.play().catch(() => {});
    } catch (e) {
      s!.error = String((e as Error).message || e);
      console.warn('camera', device, s!.error);
    }
  })();
  return s;
}

/** The person mask of an open camera (made on first use); call every frame to keep it current. */
export function cameraMask(device: string): HTMLCanvasElement | null {
  const s = streams.get(device);
  if (!s) return null;
  if (!s.segmenter) s.segmenter = new Segmenter(s.video);
  void s.segmenter.tick();
  return s.segmenter.ready ? s.segmenter.mask : null;
}

/** The video element of a camera that is already open (no new reference). */
export function peekCamera(device: string): HTMLVideoElement | undefined {
  return streams.get(device)?.video;
}

export function closeCamera(device: string) {
  const s = streams.get(device);
  if (!s) return;
  if (--s.users > 0) return;
  s.stream?.getTracks().forEach((t) => t.stop());
  s.segmenter?.close();
  streams.delete(device);
}

export async function listCameras(): Promise<{ id: string; label: string }[]> {
  try {
    const all = await navigator.mediaDevices.enumerateDevices();
    return all.filter((d) => d.kind === 'videoinput').map((d, i) => ({ id: d.deviceId, label: d.label || `Camera ${i + 1}` }));
  } catch {
    return [];
  }
}

/** Offline person cut-out (MediaPipe selfie segmentation, bundled with the app). */
export class Segmenter {
  mask = document.createElement('canvas');
  texture = new THREE.CanvasTexture(this.mask);
  private seg: any = null;
  private busy = false;
  private closed = false;
  ready = false;
  constructor(private video: HTMLVideoElement) {
    this.texture.flipY = false;
    this.mask.width = this.mask.height = 1;
    this.load();
  }
  private async load() {
    const w = window as any;
    if (!w.SelfieSegmentation) {
      await new Promise<void>((resolve, reject) => {
        const s = document.createElement('script');
        s.src = '/vendor/selfie/selfie_segmentation.js';
        s.onload = () => resolve();
        s.onerror = () => reject(new Error('segmentation script missing'));
        document.head.appendChild(s);
      });
    }
    this.seg = new w.SelfieSegmentation({ locateFile: (f: string) => `/vendor/selfie/${f}` });
    this.seg.setOptions({ modelSelection: 1, selfieMode: false });
    this.seg.onResults((r: any) => {
      const m = r.segmentationMask as CanvasImageSource & { width: number; height: number };
      if (this.mask.width !== m.width || this.mask.height !== m.height) {
        this.mask.width = m.width;
        this.mask.height = m.height;
      }
      const ctx = this.mask.getContext('2d')!;
      ctx.clearRect(0, 0, m.width, m.height);
      ctx.drawImage(m, 0, 0);
      this.texture.needsUpdate = true;
      this.ready = true;
    });
  }
  async tick() {
    if (!this.seg || this.busy || this.closed || this.video.readyState < 2) return;
    this.busy = true;
    try {
      await this.seg.send({ image: this.video });
    } catch (e) {
      console.warn('segmentation', e);
    }
    this.busy = false;
  }
  close() {
    this.closed = true;
    this.seg?.close?.();
    this.texture.dispose();
  }
}

const KEY_FRAGMENT = /* glsl */ `
precision highp float;
uniform sampler2D cam;
uniform sampler2D mask;
uniform vec2 texel;
uniform vec3 keyColor;
uniform float tolerance;
uniform float softness;
uniform float spill;
uniform vec4 crop;     // left, right, top, bottom (fractions of the camera picture)
uniform vec4 place;    // scale x, scale y, offset x, offset y (UV of the layer)
uniform int mode;      // 0 none, 1 chroma key, 2 AI mask
uniform bool mirror;
uniform bool showMatte;
uniform float opacity;
varying vec2 vUv;

// Video frames arrive as the camera's encoded (sRGB) values (three.js does not decode video in
// shaders of our own): keying works on them, and the result is made linear like other layers.
vec3 toLinear(vec3 c) { return mix(c / 12.92, pow((max(c, 0.0) + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
vec3 cam3(vec2 uv) { return texture2D(cam, uv).rgb; }

vec2 cbcr(vec3 c) {
  float y = dot(c, vec3(0.2126, 0.7152, 0.0722));
  return vec2((c.b - y) / 1.8556, (c.r - y) / 1.5748);
}

void main() {
  vec2 uv = (vUv - place.zw) / place.xy;
  if (mirror) uv.x = 1.0 - uv.x;
  if (uv.x < crop.x || uv.x > 1.0 - crop.y || uv.y < crop.z || uv.y > 1.0 - crop.w) discard;
  vec3 c = cam3(uv);
  float a = 1.0;
  if (mode == 1) {
    vec2 k = cbcr(keyColor);
    float d = 0.0;
    for (int j = -1; j <= 1; j++)
      for (int i = -1; i <= 1; i++)
        d += distance(cbcr(cam3(uv + vec2(float(i), float(j)) * texel)), k);
    d /= 9.0;
    a = smoothstep(tolerance, tolerance + max(softness, 0.001), d);
    // Spill: limit the key colour's strongest channel to the larger of the other two.
    if (keyColor.g >= keyColor.b) c.g = mix(c.g, min(c.g, max(c.r, c.b)), spill);
    else c.b = mix(c.b, min(c.b, max(c.r, c.g)), spill);
  } else if (mode == 2) {
    float m = texture2D(mask, uv).r;
    a = smoothstep(0.5 - softness, 0.5 + softness + 0.001, m);
  }
  if (showMatte) { gl_FragColor = vec4(vec3(a), opacity); return; }
  gl_FragColor = vec4(toLinear(c), a * opacity);
}`;

const VERTEX = /* glsl */ `
varying vec2 vUv;
void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;

export class CameraLayer extends LayerView {
  private device = '\u0000';
  private cam: CameraStream | null = null;
  private tex: THREE.VideoTexture | null = null;
  showMatte = false;
  /** Presence: someone in front of the camera (booth "person" / "empty" events). */
  private presence = { checked: 0, state: '', candidate: '', since: 0 };
  private probe: CanvasRenderingContext2D | null = null;
  /** Fraction of the picture that is not backdrop (0..1), for Studio's booth panel. */
  foreground = 0;

  constructor(layer: any, host: any) {
    super(layer, host, new THREE.ShaderMaterial({
      vertexShader: VERTEX, fragmentShader: KEY_FRAGMENT, transparent: true, side: THREE.DoubleSide, depthTest: false, depthWrite: false,
      uniforms: {
        cam: { value: null }, mask: { value: null }, texel: { value: new THREE.Vector2(1 / 1920, 1 / 1080) }, keyColor: { value: new THREE.Vector3(0, 0.69, 0.25) },
        tolerance: { value: 0.16 }, softness: { value: 0.08 }, spill: { value: 0.6 }, crop: { value: new THREE.Vector4() }, place: { value: new THREE.Vector4(1, 1, 0, 0) },
        mode: { value: 1 }, mirror: { value: true }, showMatte: { value: false }, opacity: { value: 1 },
      },
    }));
  }

  get video(): HTMLVideoElement | null {
    return this.cam?.video ?? null;
  }
  get error(): string {
    return this.cam?.error ?? '';
  }

  update(f: Frame) {
    const p = this.layer.props;
    const device = this.host.cameraFor(this.layer.id, p.camera || '');
    if (device !== this.device) {
      if (this.cam) closeCamera(this.device);
      this.device = device;
      this.cam = openCamera(device);
      this.tex?.dispose();
      this.tex = new THREE.VideoTexture(this.cam.video);
      this.tex.flipY = false;
      this.tex.colorSpace = THREE.SRGBColorSpace;
    }
    const u = (this.material as THREE.ShaderMaterial).uniforms;
    const v = this.cam!.video;
    u.cam.value = this.tex;
    const mode = p.mode === 'ai' ? 2 : p.mode === 'none' ? 0 : 1;
    if (mode === 2) {
      if (!this.cam!.segmenter) this.cam!.segmenter = new Segmenter(v);
      this.cam!.segmenter.tick();
      u.mask.value = this.cam!.segmenter.texture;
      if (!this.cam!.segmenter.ready) u.mode.value = 0;
    }
    u.mode.value = mode === 2 && !this.cam!.segmenter?.ready ? 0 : mode;
    if (v.videoWidth) u.texel.value.set(1 / v.videoWidth, 1 / v.videoHeight);
    u.keyColor.value.set(...hexRgb(p.key || '#00b140'));
    u.tolerance.value = p.tolerance ?? 0.16;
    u.softness.value = p.softness ?? 0.08;
    u.spill.value = p.spill ?? 0.6;
    const crop = Array.isArray(p.crop) ? p.crop : [0, 0, 0, 0];
    u.crop.value.set(crop[0] || 0, crop[1] || 0, crop[2] || 0, crop[3] || 0);
    u.mirror.value = p.mirror !== false;
    u.showMatte.value = this.showMatte;
    // Placement: fit the camera picture, then scale around the bottom centre and move.
    const fit = fitUv(p.fit === 'contain' ? 'contain' : 'cover', v.videoWidth || 16, v.videoHeight || 9, this.w, this.h);
    const s = p.scale ?? 1;
    const sx = (1 / fit.repeat[0]) * fit.scale[0] * s, sy = (1 / fit.repeat[1]) * fit.scale[1] * s;
    u.place.value.set(sx, sy, 0.5 - sx / 2 + (p.offsetX || 0), 1 - sy + (fit.repeat[1] < 1 ? (sy - 1) / 2 : 0) - (p.offsetY || 0));
    this.detectPresence(mode, p);
  }

  /** Measures how much of the picture is a person (not backdrop) a few times a second. */
  private detectPresence(mode: number, p: any) {
    const now = performance.now();
    if (mode === 0 || now - this.presence.checked < 400) return;
    this.presence.checked = now;
    const v = this.cam?.video;
    if (!v || v.readyState < 2 || !v.videoWidth) return;
    const W = 64, H = 36;
    if (!this.probe) {
      const c = document.createElement('canvas');
      c.width = W;
      c.height = H;
      this.probe = c.getContext('2d', { willReadFrequently: true });
    }
    const ctx = this.probe!;
    let fg = 0, n = 0;
    const crop = Array.isArray(p.crop) ? p.crop : [0, 0, 0, 0];
    const inside = (x: number, y: number) => x / W >= (crop[0] || 0) && x / W <= 1 - (crop[1] || 0) && y / H >= (crop[2] || 0) && y / H <= 1 - (crop[3] || 0);
    if (mode === 2) {
      const seg = this.cam?.segmenter;
      if (!seg?.ready) return;
      ctx.drawImage(seg.mask, 0, 0, W, H);
      const d = ctx.getImageData(0, 0, W, H).data;
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (inside(x, y)) { n++; if (d[(y * W + x) * 4] > 127) fg++; }
    } else {
      ctx.drawImage(v, 0, 0, W, H);
      const d = ctx.getImageData(0, 0, W, H).data;
      const [kr, kg, kb] = hexRgb(p.key || '#00b140');
      const cbcr = (r: number, g: number, b: number) => { const y = 0.2126 * r + 0.7152 * g + 0.0722 * b; return [(b - y) / 1.8556, (r - y) / 1.5748]; };
      const k = cbcr(kr, kg, kb);
      const tol = (p.tolerance ?? 0.16) + (p.softness ?? 0.08) * 0.5;
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        if (!inside(x, y)) continue;
        const i = (y * W + x) * 4;
        const c = cbcr(d[i] / 255, d[i + 1] / 255, d[i + 2] / 255);
        n++;
        if (Math.hypot(c[0] - k[0], c[1] - k[1]) > tol) fg++;
      }
    }
    this.foreground = n ? fg / n : 0;
    const candidate = this.foreground > 0.05 ? 'person' : 'empty';
    if (candidate !== this.presence.candidate) {
      this.presence.candidate = candidate;
      this.presence.since = now;
    }
    const hold = candidate === 'person' ? 800 : 2500;
    if (candidate !== this.presence.state && now - this.presence.since >= hold) {
      this.presence.state = candidate;
      this.host.emit('booth', candidate);
    }
  }

  dispose() {
    if (this.cam) closeCamera(this.device);
    this.tex?.dispose();
    super.dispose();
  }
}

/** Average colour along the left, right and top edges of the camera picture (cloth detection). */
export function detectKey(video: HTMLVideoElement): string {
  const c = document.createElement('canvas');
  c.width = 160;
  c.height = 90;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(video, 0, 0, 160, 90);
  const d = ctx.getImageData(0, 0, 160, 90).data;
  let r = 0, g = 0, b = 0, n = 0;
  const take = (x: number, y: number) => {
    const i = (y * 160 + x) * 4;
    r += d[i]; g += d[i + 1]; b += d[i + 2]; n++;
  };
  for (let y = 0; y < 90; y++) for (const x of [2, 3, 4, 155, 156, 157]) take(x, y);
  for (let x = 0; x < 160; x++) for (const y of [2, 3]) take(x, y);
  const hex = (v: number) => Math.round(v / n).toString(16).padStart(2, '0');
  return `#${hex(r)}${hex(g)}${hex(b)}`;
}

export function pickColor(video: HTMLVideoElement, u: number, v: number): string {
  const c = document.createElement('canvas');
  c.width = video.videoWidth || 1;
  c.height = video.videoHeight || 1;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(video, 0, 0);
  const x = Math.round(u * (c.width - 1)), y = Math.round(v * (c.height - 1));
  const d = ctx.getImageData(Math.max(0, x - 2), Math.max(0, y - 2), 5, 5).data;
  let r = 0, g = 0, b = 0;
  for (let i = 0; i < d.length; i += 4) { r += d[i]; g += d[i + 1]; b += d[i + 2]; }
  const n = d.length / 4;
  const hex = (x: number) => Math.round(x / n).toString(16).padStart(2, '0');
  return `#${hex(r)}${hex(g)}${hex(b)}`;
}

/** '#rrggbb' → encoded RGB in 0..1 (no colour conversion). */
export function hexRgb(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(hex) || ['', '00', 'b1', '40'];
  return [parseInt(m[1], 16) / 255, parseInt(m[2], 16) / 255, parseInt(m[3], 16) / 255];
}

/** The part of a stereo picture that is one eye, and that eye's picture size (half layouts are squeezed). */
export function stereoEye(stereo: string, w: number, h: number): { repeat: [number, number]; offset: [number, number]; w: number; h: number } {
  switch (stereo) {
    case 'sbs':
    case 'vr180':
      return { repeat: [0.5, 1], offset: [0, 0], w: w / 2, h };
    case 'sbs-half':
      return { repeat: [0.5, 1], offset: [0, 0], w, h };
    case 'ou':
      return { repeat: [1, 0.5], offset: [0, 0.5], w, h: h / 2 };
    case 'ou-half':
      return { repeat: [1, 0.5], offset: [0, 0.5], w, h };
    default:
      return { repeat: [1, 1], offset: [0, 0], w, h };
  }
}
