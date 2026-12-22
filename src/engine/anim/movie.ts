// Exporting an animation as pictures and movies: frames drawn by the player (clips keep their own playheads;
// scripts run when asked), then encoded as an animated GIF, a WebM or MP4 video (with the timeline's sounds),
// a numbered PNG sequence or a sprite sheet with its data file.

import type { Animation } from '../../shared/model';
import { createPlayer, type AnyPlayer } from './players';
import type { PlayerHost } from './player';
import { frameCount } from './timeline';
import { GIFEncoder, applyPalette, quantize } from 'gifenc';

export interface FrameOpts {
  /** First frame (0-based) and the frame after the last. */
  from: number;
  to: number;
  scale: number;
  transparent: boolean;
  scripts: boolean;
  image: (asset: string) => CanvasImageSource | null;
}

/** Frames to encode, one after the other (animations, holograms …). */
export interface FrameSource {
  readonly width: number;
  readonly height: number;
  readonly count: number;
  readonly fps: number;
  /** Behind transparent pixels in formats without transparency. */
  readonly background: string;
  readonly transparent: boolean;
  /** Draws the next frame (the first call draws the first). */
  next(): HTMLCanvasElement | Promise<HTMLCanvasElement>;
  /** The pixels of the frame just drawn. */
  pixels(): ImageData;
  dispose(): void;
}

/** Draws an animation frame after frame into one canvas. */
export class FrameRenderer implements FrameSource {
  readonly canvas: HTMLCanvasElement;
  readonly ctx: CanvasRenderingContext2D;
  readonly width: number;
  readonly height: number;
  private player: AnyPlayer;
  private n = -1;

  constructor(readonly anim: Animation, readonly o: FrameOpts) {
    this.width = Math.max(1, Math.round(anim.width * o.scale));
    this.height = Math.max(1, Math.round(anim.height * o.scale));
    this.canvas = document.createElement('canvas');
    this.canvas.width = this.width;
    this.canvas.height = this.height;
    this.ctx = this.canvas.getContext('2d', { willReadFrequently: true })!;
    const host: PlayerHost = { image: o.image, vars: () => ({}), talks: () => false };
    this.player = createPlayer(anim, host, { scripts: o.scripts, loop: false, autoplay: true });
  }

  get count(): number {
    return Math.max(0, this.o.to - this.o.from);
  }

  get fps(): number {
    return Math.max(1, this.anim.fps || 24);
  }

  get background(): string {
    return this.anim.background || '#000000';
  }

  get transparent(): boolean {
    return this.o.transparent;
  }

  /** Draws the next frame (the first call draws `from`). */
  next(): HTMLCanvasElement {
    if (this.n < 0) {
      if (this.o.from > 0) this.player.goto(this.o.from + 1, true);
    } else this.player.tick();
    this.n++;
    const g = this.ctx;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, this.width, this.height);
    g.setTransform(this.o.scale, 0, 0, this.o.scale, 0, 0);
    this.player.draw(g as any, !this.o.transparent);
    g.setTransform(1, 0, 0, 1, 0, 0);
    return this.canvas;
  }

  pixels(): ImageData {
    return this.ctx.getImageData(0, 0, this.width, this.height);
  }

  dispose() {
    (this.player as any).dispose?.();
  }
}

export function wholeRange(a: Animation): { from: number; to: number } {
  return { from: 0, to: Math.max(1, frameCount(a.timeline)) };
}

const tick = () => new Promise<void>((r) => setTimeout(r, 0));

// ---------------------------------------------------------------- GIF

export interface GifOpts {
  colors: number;
  dither: boolean;
  loop: boolean;
  /** Frames per second in the GIF (frames are dropped evenly when lower than the animation's). */
  fps: number;
}

/** Floyd–Steinberg error diffusion onto a palette. */
function ditherToPalette(px: Uint8ClampedArray, w: number, h: number, palette: number[][], transparent: boolean): Uint8Array {
  const out = new Uint8Array(w * h);
  const err = new Float32Array(w * h * 3);
  const cache = new Map<number, number>();
  const nearest = (r: number, g: number, b: number) => {
    const key = ((r >> 2) << 12) | ((g >> 2) << 6) | (b >> 2);
    const c = cache.get(key);
    if (c !== undefined) return c;
    let best = 0, bd = Infinity;
    for (let i = 0; i < palette.length; i++) {
      const p = palette[i];
      if (transparent && p[3] === 0) continue;
      const d = (p[0] - r) ** 2 + (p[1] - g) ** 2 + (p[2] - b) ** 2;
      if (d < bd) {
        bd = d;
        best = i;
      }
    }
    cache.set(key, best);
    return best;
  };
  const clear = transparent ? palette.findIndex((p) => p[3] === 0) : -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (clear >= 0 && px[i * 4 + 3] < 128) {
        out[i] = clear;
        continue;
      }
      const r = Math.max(0, Math.min(255, px[i * 4] + err[i * 3]));
      const g = Math.max(0, Math.min(255, px[i * 4 + 1] + err[i * 3 + 1]));
      const b = Math.max(0, Math.min(255, px[i * 4 + 2] + err[i * 3 + 2]));
      const k = nearest(r | 0, g | 0, b | 0);
      out[i] = k;
      const p = palette[k];
      const er = r - p[0], eg = g - p[1], eb = b - p[2];
      const spread = (j: number, f: number) => {
        err[j * 3] += er * f;
        err[j * 3 + 1] += eg * f;
        err[j * 3 + 2] += eb * f;
      };
      if (x + 1 < w) spread(i + 1, 7 / 16);
      if (y + 1 < h) {
        if (x > 0) spread(i + w - 1, 3 / 16);
        spread(i + w, 5 / 16);
        if (x + 1 < w) spread(i + w + 1, 1 / 16);
      }
    }
  }
  return out;
}

/** An animated GIF: one palette for the whole movie (sampled from its frames), so colours do not flicker. */
export async function encodeGif(r: FrameSource, o: GifOpts, progress: (f: number) => void): Promise<Blob> {
  const step = Math.max(1, Math.round(r.fps / Math.max(1, o.fps)));
  const frames: ImageData[] = [];
  for (let i = 0; i < r.count; i++) {
    await r.next();
    if (i % step === 0) frames.push(r.pixels());
    progress((i + 1) / r.count / 2);
    if (i % 8 === 7) await tick();
  }
  // Sample pixels from across the movie for the shared palette.
  const sampleFrames = frames.filter((_, i) => i % Math.max(1, Math.ceil(frames.length / 24)) === 0);
  const per = Math.max(1, Math.floor(400000 / sampleFrames.length));
  const sample = new Uint8ClampedArray(per * sampleFrames.length * 4);
  let n = 0;
  for (const f of sampleFrames) {
    const total = f.data.length / 4;
    const stride = Math.max(1, Math.floor(total / per));
    for (let p = 0; p < total && n < per * sampleFrames.length; p += stride) {
      sample.set(f.data.subarray(p * 4, p * 4 + 4), n * 4);
      n++;
    }
  }
  const format = r.transparent ? 'rgba4444' : 'rgb565';
  const palette = quantize(sample.subarray(0, n * 4), Math.max(2, Math.min(256, o.colors)), { format, oneBitAlpha: r.transparent, clearAlpha: r.transparent });
  const transparentIndex = r.transparent ? palette.findIndex((p: number[]) => p[3] === 0) : -1;
  const gif = GIFEncoder();
  const delay = Math.round((1000 * step) / r.fps);
  for (let i = 0; i < frames.length; i++) {
    const f = frames[i];
    const index = o.dither ? ditherToPalette(f.data, f.width, f.height, palette, r.transparent) : applyPalette(f.data, palette, format);
    gif.writeFrame(index, f.width, f.height, {
      palette: i === 0 ? palette : undefined,
      delay,
      repeat: o.loop ? 0 : -1,
      transparent: transparentIndex >= 0,
      transparentIndex: Math.max(0, transparentIndex),
      dispose: r.transparent ? 2 : -1,
    });
    progress(0.5 + (i + 1) / frames.length / 2);
    if (i % 4 === 3) await tick();
  }
  gif.finish();
  return new Blob([gif.bytes()], { type: 'image/gif' });
}

// ---------------------------------------------------------------- video

export type VideoKind = 'webm' | 'mp4';

/** Which video formats this computer can encode frame by frame (WebCodecs), best first. */
export async function videoSupport(w: number, h: number): Promise<{ webm: string | null; mp4: string | null; recorder: boolean }> {
  const out = { webm: null as string | null, mp4: null as string | null, recorder: typeof MediaRecorder !== 'undefined' };
  const VE = (globalThis as any).VideoEncoder;
  if (VE?.isConfigSupported) {
    const even = (x: number) => x + (x % 2);
    for (const codec of ['vp09.00.10.08', 'vp8']) {
      try {
        const r = await VE.isConfigSupported({ codec, width: even(w), height: even(h), bitrate: 4e6, framerate: 30 });
        if (r.supported) {
          out.webm = codec;
          break;
        }
      } catch {
        /* not this one */
      }
    }
    for (const codec of ['avc1.640028', 'avc1.4d0028', 'avc1.42001f']) {
      try {
        const r = await VE.isConfigSupported({ codec, width: even(w), height: even(h), bitrate: 4e6, framerate: 30, avc: { format: 'avc' } });
        if (r.supported) {
          out.mp4 = codec;
          break;
        }
      } catch {
        /* not this one */
      }
    }
  }
  return out;
}

/** The main timeline's keyframe sounds mixed into one buffer (for the video's sound track). */
export async function mixSounds(a: Animation, from: number, to: number, fetchSound: (asset: string) => Promise<ArrayBuffer | null>, rate = 48000): Promise<AudioBuffer | null> {
  const fps = Math.max(1, a.fps || 24);
  const starts: { asset: string; at: number }[] = [];
  for (const l of a.timeline.layers) for (const k of l.keyframes) if (k.sound && k.at >= from && k.at < to) starts.push({ asset: k.sound, at: (k.at - from) / fps });
  if (!starts.length || typeof OfflineAudioContext === 'undefined') return null;
  const seconds = (to - from) / fps;
  const ctx = new OfflineAudioContext(2, Math.max(1, Math.ceil(seconds * rate)), rate);
  const decoded = new Map<string, AudioBuffer | null>();
  for (const s of starts) {
    if (!decoded.has(s.asset)) {
      const bytes = await fetchSound(s.asset);
      let buf: AudioBuffer | null = null;
      try {
        buf = bytes ? await ctx.decodeAudioData(bytes.slice(0)) : null;
      } catch {
        buf = null;
      }
      decoded.set(s.asset, buf);
    }
    const buf = decoded.get(s.asset);
    if (!buf) continue;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(ctx.destination);
    src.start(s.at);
  }
  return ctx.startRendering();
}

/** A video made frame by frame with WebCodecs (exact timing; sound when an audio encoder is there). */
export async function encodeVideo(r: FrameSource, kind: VideoKind, codec: string, mbps: number, sound: AudioBuffer | null, progress: (f: number) => void): Promise<Blob> {
  const fps = r.fps;
  const w = r.width + (r.width % 2), h = r.height + (r.height % 2);
  const AE = (globalThis as any).AudioEncoder;
  const audioCodec = kind === 'webm' ? 'opus' : 'mp4a.40.2';
  let withSound = false;
  if (sound && AE?.isConfigSupported) {
    try {
      withSound = !!(await AE.isConfigSupported({ codec: audioCodec, sampleRate: sound.sampleRate, numberOfChannels: 2, bitrate: 160000 })).supported;
    } catch {
      withSound = false;
    }
  }
  let muxer: any, target: any;
  if (kind === 'webm') {
    const m = await import('webm-muxer');
    target = new m.ArrayBufferTarget();
    muxer = new m.Muxer({ target, video: { codec: codec.startsWith('vp09') ? 'V_VP9' : 'V_VP8', width: w, height: h, frameRate: fps }, audio: withSound ? { codec: 'A_OPUS', sampleRate: sound!.sampleRate, numberOfChannels: 2 } : undefined, firstTimestampBehavior: 'offset' });
  } else {
    const m = await import('mp4-muxer');
    target = new m.ArrayBufferTarget();
    muxer = new m.Muxer({ target, video: { codec: 'avc', width: w, height: h, frameRate: fps }, audio: withSound ? { codec: 'aac', sampleRate: sound!.sampleRate, numberOfChannels: 2 } : undefined, fastStart: 'in-memory', firstTimestampBehavior: 'offset' });
  }
  let failure: unknown = null;
  const VE = (globalThis as any).VideoEncoder, VF = (globalThis as any).VideoFrame;
  const enc = new VE({ output: (chunk: any, meta: any) => muxer.addVideoChunk(chunk, meta), error: (e: unknown) => (failure = e) });
  enc.configure({ codec, width: w, height: h, bitrate: Math.round(mbps * 1e6), framerate: fps, ...(kind === 'mp4' ? { avc: { format: 'avc' } } : {}) });
  // Frames go through an even-sized canvas (encoders want even sizes).
  const pad = document.createElement('canvas');
  pad.width = w;
  pad.height = h;
  const pg = pad.getContext('2d')!;
  for (let i = 0; i < r.count; i++) {
    const c = await r.next();
    pg.fillStyle = r.background;
    pg.fillRect(0, 0, w, h);
    pg.drawImage(c, 0, 0, r.width, r.height);
    const frame = new VF(pad, { timestamp: Math.round((i * 1e6) / fps), duration: Math.round(1e6 / fps) });
    enc.encode(frame, { keyFrame: i % Math.max(1, Math.round(fps * 2)) === 0 });
    frame.close();
    if (failure) throw failure;
    while (enc.encodeQueueSize > 8) await new Promise((res) => setTimeout(res, 5));
    progress(((i + 1) / r.count) * (withSound ? 0.9 : 1));
    if (i % 4 === 3) await tick();
  }
  await enc.flush();
  enc.close();
  if (withSound && sound) {
    const AD = (globalThis as any).AudioData;
    const aenc = new AE({ output: (chunk: any, meta: any) => muxer.addAudioChunk(chunk, meta), error: (e: unknown) => (failure = e) });
    aenc.configure({ codec: audioCodec, sampleRate: sound.sampleRate, numberOfChannels: 2, bitrate: 160000 });
    const L = sound.getChannelData(0), R = sound.numberOfChannels > 1 ? sound.getChannelData(1) : L;
    const block = 4800;
    for (let s = 0; s < L.length; s += block) {
      const n = Math.min(block, L.length - s);
      const planar = new Float32Array(n * 2);
      planar.set(L.subarray(s, s + n), 0);
      planar.set(R.subarray(s, s + n), n);
      const data = new AD({ format: 'f32-planar', sampleRate: sound.sampleRate, numberOfFrames: n, numberOfChannels: 2, timestamp: Math.round((s * 1e6) / sound.sampleRate), data: planar });
      aenc.encode(data);
      data.close();
    }
    await aenc.flush();
    aenc.close();
    progress(1);
  }
  if (failure) throw failure;
  muxer.finalize();
  return new Blob([target.buffer], { type: kind === 'webm' ? 'video/webm' : 'video/mp4' });
}

/** Without WebCodecs: the frames played into a recorder in real time (one frame per frame time). */
export async function recordVideo(r: FrameSource, mbps: number, progress: (f: number) => void): Promise<Blob> {
  const fps = r.fps;
  const out = document.createElement('canvas');
  out.width = r.width;
  out.height = r.height;
  const og = out.getContext('2d')!;
  const stream = (out as any).captureStream(fps) as MediaStream;
  const type = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm', 'video/mp4'].find((t) => MediaRecorder.isTypeSupported(t)) ?? '';
  const rec = new MediaRecorder(stream, { mimeType: type || undefined, videoBitsPerSecond: Math.round(mbps * 1e6) });
  const parts: Blob[] = [];
  rec.ondataavailable = (e) => e.data.size && parts.push(e.data);
  const done = new Promise<void>((res) => (rec.onstop = () => res()));
  rec.start(500);
  const t0 = performance.now();
  for (let i = 0; i < r.count; i++) {
    const c = await r.next();
    og.fillStyle = r.background;
    og.fillRect(0, 0, out.width, out.height);
    og.drawImage(c, 0, 0, r.width, r.height);
    progress((i + 1) / r.count);
    const due = t0 + ((i + 1) * 1000) / fps;
    await new Promise((res) => setTimeout(res, Math.max(0, due - performance.now())));
  }
  rec.stop();
  await done;
  stream.getTracks().forEach((t) => t.stop());
  return new Blob(parts, { type: type.split(';')[0] || 'video/webm' });
}

// ---------------------------------------------------------------- PNG sequence and sprite sheets

export function canvasPng(c: HTMLCanvasElement): Promise<Blob> {
  return new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('Could not make the picture'))), 'image/png'));
}

export async function pngSequence(r: FrameSource, name: string, progress: (f: number) => void): Promise<Blob> {
  const { default: JSZip } = await import('jszip');
  const zip = new JSZip();
  const digits = Math.max(4, String(r.count).length);
  for (let i = 0; i < r.count; i++) {
    const c = await r.next();
    zip.file(`${name}${String(i + 1).padStart(digits, '0')}.png`, await canvasPng(c));
    progress((i + 1) / r.count);
  }
  return zip.generateAsync({ type: 'blob' });
}

export type SheetFormat = 'json-hash' | 'json-array' | 'starling' | 'easeljs';

export interface SheetOpts {
  format: SheetFormat;
  padding: number;
  trim: boolean;
  /** Identical frames share one picture. */
  stack: boolean;
  maxWidth: number;
}

interface SheetFrame {
  name: string;
  /** Where the picture is in the sheet. */
  x: number;
  y: number;
  w: number;
  h: number;
  /** The trimmed picture's place in the full frame. */
  ox: number;
  oy: number;
  same?: number;
}

function trimBox(d: ImageData): { x: number; y: number; w: number; h: number } {
  const { width: W, height: H, data } = d;
  let x0 = W, y0 = H, x1 = -1, y1 = -1;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (data[(y * W + x) * 4 + 3] > 0) {
    if (x < x0) x0 = x;
    if (y < y0) y0 = y;
    if (x > x1) x1 = x;
    if (y > y1) y1 = y;
  }
  if (x1 < 0) return { x: 0, y: 0, w: 1, h: 1 };
  return { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

function hashPixels(d: Uint8ClampedArray): string {
  let h1 = 0x811c9dc5, h2 = 0;
  for (let i = 0; i < d.length; i += 3) {
    h1 = Math.imul(h1 ^ d[i], 16777619);
    h2 = (h2 + d[i] * (i + 1)) | 0;
  }
  return `${h1 >>> 0}:${h2 >>> 0}:${d.length}`;
}

/** A sprite sheet: frames packed in rows (shelf packing) and its data in the chosen format. */
export async function spriteSheet(r: FrameRenderer, name: string, o: SheetOpts, progress: (f: number) => void): Promise<{ png: Blob; data: string; ext: string; width: number; height: number; frames: number }> {
  const pics: { d: ImageData; box: { x: number; y: number; w: number; h: number }; same: number }[] = [];
  const seen = new Map<string, number>();
  for (let i = 0; i < r.count; i++) {
    r.next();
    const full = r.pixels();
    const box = o.trim ? trimBox(full) : { x: 0, y: 0, w: full.width, h: full.height };
    const d = r.ctx.getImageData(box.x, box.y, box.w, box.h);
    let same = -1;
    if (o.stack) {
      const key = `${box.x},${box.y},${hashPixels(d.data)}`;
      const was = seen.get(key);
      if (was !== undefined) same = was;
      else seen.set(key, i);
    }
    pics.push({ d, box, same });
    progress(((i + 1) / r.count) * 0.7);
    if (i % 8 === 7) await tick();
  }
  // Shelf packing, tallest first, within the width limit.
  const order = pics.map((_, i) => i).filter((i) => pics[i].same < 0).sort((a, b) => pics[b].box.h - pics[a].box.h);
  const pad = Math.max(0, o.padding);
  const widest = Math.max(...order.map((i) => pics[i].box.w));
  const area = order.reduce((s, i) => s + (pics[i].box.w + pad) * (pics[i].box.h + pad), 0);
  const limit = Math.max(widest + pad, Math.min(o.maxWidth, Math.ceil(Math.sqrt(area) * 1.1)));
  const place = new Map<number, { x: number; y: number }>();
  let x = 0, y = 0, shelf = 0, W = 0;
  for (const i of order) {
    const b = pics[i].box;
    if (x > 0 && x + b.w > limit) {
      x = 0;
      y += shelf + pad;
      shelf = 0;
    }
    place.set(i, { x, y });
    x += b.w + pad;
    W = Math.max(W, x - pad);
    shelf = Math.max(shelf, b.h);
  }
  const H = y + shelf;
  const sheet = document.createElement('canvas');
  sheet.width = Math.max(1, W);
  sheet.height = Math.max(1, H);
  const g = sheet.getContext('2d')!;
  for (const i of order) {
    const p = place.get(i)!;
    g.putImageData(pics[i].d, p.x, p.y);
  }
  const digits = Math.max(4, String(r.count).length);
  const frames: SheetFrame[] = pics.map((pic, i) => {
    const src = pic.same >= 0 ? pic.same : i;
    const p = place.get(src)!;
    const b = pics[src].box;
    return { name: `${name}${String(i + 1).padStart(digits, '0')}`, x: p.x, y: p.y, w: b.w, h: b.h, ox: b.x, oy: b.y };
  });
  progress(0.9);
  const png = await canvasPng(sheet);
  const fullW = r.width, fullH = r.height, file = `${name}.png`;
  const trimmed = (f: SheetFrame) => o.trim && (f.ox !== 0 || f.oy !== 0 || f.w !== fullW || f.h !== fullH);
  const entry = (f: SheetFrame) => ({
    frame: { x: f.x, y: f.y, w: f.w, h: f.h },
    rotated: false,
    trimmed: trimmed(f),
    spriteSourceSize: { x: f.ox, y: f.oy, w: f.w, h: f.h },
    sourceSize: { w: fullW, h: fullH },
  });
  const meta = { app: 'OpenExhibit Studio', version: '2.0', image: file, format: 'RGBA8888', size: { w: sheet.width, h: sheet.height }, scale: '1', frameRate: r.anim.fps };
  let data = '', ext = 'json';
  switch (o.format) {
    case 'json-hash':
      data = JSON.stringify({ frames: Object.fromEntries(frames.map((f) => [f.name, entry(f)])), meta }, null, 1);
      break;
    case 'json-array':
      data = JSON.stringify({ frames: frames.map((f) => ({ filename: f.name, ...entry(f) })), meta }, null, 1);
      break;
    case 'starling':
      ext = 'xml';
      data = `<?xml version="1.0" encoding="UTF-8"?>\n<TextureAtlas imagePath="${file}">\n${frames
        .map((f) => `  <SubTexture name="${f.name}" x="${f.x}" y="${f.y}" width="${f.w}" height="${f.h}"${trimmed(f) ? ` frameX="${-f.ox}" frameY="${-f.oy}" frameWidth="${fullW}" frameHeight="${fullH}"` : ''}/>`)
        .join('\n')}\n</TextureAtlas>\n`;
      break;
    case 'easeljs':
      data = JSON.stringify({
        images: [file],
        frames: frames.map((f) => [f.x, f.y, f.w, f.h, 0, -f.ox, -f.oy]),
        animations: { [name]: { frames: frames.map((_, i) => i) } },
        framerate: r.anim.fps,
      }, null, 1);
      break;
  }
  progress(1);
  return { png, data, ext, width: sheet.width, height: sheet.height, frames: frames.length };
}
