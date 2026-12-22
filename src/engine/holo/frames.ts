// Hologram frames for exports: time steps through the turntable and the model's animation; a video source is
// sought to each frame's time; a fan of a fan wall can be cut out on its own.

import type { FrameSource } from '../anim/movie';
import { HoloScene, holoRenderer, outputSize } from './holo';

export class HoloFrames implements FrameSource {
  readonly width: number;
  readonly height: number;
  readonly count: number;
  readonly background = '#000000';
  readonly transparent = false;
  private i = -1;
  private out = document.createElement('canvas');
  private wasPlaying = false;

  constructor(private holo: HoloScene, readonly fps: number, seconds: number, private crop?: { x: number; y: number; d: number }) {
    const [w, h] = outputSize(holo.h);
    this.width = crop ? Math.round(crop.d) : w;
    this.height = crop ? Math.round(crop.d) : h;
    this.count = Math.max(1, Math.round(seconds * fps));
    this.out.width = this.width;
    this.out.height = this.height;
    const v = holo.videoElement;
    if (v) {
      this.wasPlaying = !v.paused;
      v.pause();
    }
  }

  async next(): Promise<HTMLCanvasElement> {
    this.i++;
    const t = this.i / this.fps;
    const v = this.holo.videoElement;
    if (v && v.duration > 0) {
      const want = t % v.duration;
      if (Math.abs(v.currentTime - want) > 1e-3) {
        await new Promise<void>((res) => {
          const done = () => {
            v.removeEventListener('seeked', done);
            res();
          };
          v.addEventListener('seeked', done);
          v.currentTime = want;
          setTimeout(done, 2000);
        });
      }
    }
    const r = holoRenderer();
    this.holo.render(r, t);
    const g = this.out.getContext('2d', { willReadFrequently: true })!;
    g.fillStyle = '#000000';
    g.fillRect(0, 0, this.width, this.height);
    if (this.crop) g.drawImage(r.domElement, this.crop.x, this.crop.y, this.crop.d, this.crop.d, 0, 0, this.width, this.height);
    else g.drawImage(r.domElement, 0, 0);
    return this.out;
  }

  pixels(): ImageData {
    return this.out.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, this.width, this.height);
  }

  dispose() {
    const v = this.holo.videoElement;
    if (v && this.wasPlaying) v.play().catch(() => {});
  }
}

/** How long an export runs by default: a video's length, one turn of the turntable, or ten seconds. */
export function defaultSeconds(holo: HoloScene): number {
  const v = holo.videoElement;
  if (v && v.duration > 0 && Number.isFinite(v.duration)) return Math.min(600, v.duration);
  const spin = Math.abs(holo.h.transform.spin || 0);
  if (spin > 0.5 && holo.h.source.kind === 'model') return Math.min(120, 360 / spin);
  return 10;
}

/**
 * One video per fan of a fan wall, encoded side by side: each frame is drawn once and cut into the fans
 * (WebCodecs; `codec` from videoSupport).
 */
export async function fanVideos(holo: HoloScene, fps: number, seconds: number, kind: 'webm' | 'mp4', codec: string, mbps: number, progress: (f: number) => void): Promise<Blob[]> {
  const fans = holo.fanSquares();
  const d = Math.max(16, Math.round(fans[0]?.d ?? 512));
  const side = d + (d % 2);
  const VE = (globalThis as any).VideoEncoder, VF = (globalThis as any).VideoFrame;
  const mod: any = kind === 'webm' ? await import('webm-muxer') : await import('mp4-muxer');
  let failure: unknown = null;
  const outs = fans.map(() => {
    const target = new mod.ArrayBufferTarget();
    const muxer = kind === 'webm'
      ? new mod.Muxer({ target, video: { codec: codec.startsWith('vp09') ? 'V_VP9' : 'V_VP8', width: side, height: side, frameRate: fps }, firstTimestampBehavior: 'offset' })
      : new mod.Muxer({ target, video: { codec: 'avc', width: side, height: side, frameRate: fps }, fastStart: 'in-memory', firstTimestampBehavior: 'offset' });
    const enc = new VE({ output: (chunk: any, meta: any) => muxer.addVideoChunk(chunk, meta), error: (e: unknown) => (failure = e) });
    enc.configure({ codec, width: side, height: side, bitrate: Math.round(mbps * 1e6), framerate: fps, ...(kind === 'mp4' ? { avc: { format: 'avc' } } : {}) });
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = side;
    return { target, muxer, enc, canvas };
  });
  const frames = new HoloFrames(holo, fps, seconds);
  try {
    for (let i = 0; i < frames.count; i++) {
      const full = await frames.next();
      fans.forEach((f, k) => {
        const o = outs[k];
        const g = o.canvas.getContext('2d')!;
        g.fillStyle = '#000';
        g.fillRect(0, 0, side, side);
        g.drawImage(full, f.x, f.y, f.d, f.d, 0, 0, side, side);
        const vf = new VF(o.canvas, { timestamp: Math.round((i * 1e6) / fps), duration: Math.round(1e6 / fps) });
        o.enc.encode(vf, { keyFrame: i % Math.max(1, Math.round(fps * 2)) === 0 });
        vf.close();
      });
      if (failure) throw failure;
      while (outs.some((o) => o.enc.encodeQueueSize > 4)) await new Promise((r) => setTimeout(r, 5));
      progress((i + 1) / frames.count);
    }
    for (const o of outs) {
      await o.enc.flush();
      o.enc.close();
      o.muxer.finalize();
    }
  } finally {
    frames.dispose();
  }
  return outs.map((o) => new Blob([o.target.buffer], { type: kind === 'webm' ? 'video/webm' : 'video/mp4' }));
}
