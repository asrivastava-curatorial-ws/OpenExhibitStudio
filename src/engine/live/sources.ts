// What a mixer clip shows: pictures, videos and sounds, generators, exhibit scenes, live cameras,
// node networks, animations, Flash and Shockwave movies, other compositions and plug-ins.
// Every source gives a texture for the clip's media time.

import * as THREE from 'three';
import type { ClipSource } from '../../shared/model';
import type { Host } from '../layers';
import { openCamera, closeCamera } from '../layers/media';
import { GENERATOR, GeneratorView } from './generators';
import { shaderPicture } from './shaders';
import { streamIn, releaseStream, type StreamIn } from './streams';
import { LinearVideo, makeTarget } from './gl';
import { HapPlayer } from './hap';
import type { LiveRenderer } from './registry';

export interface SourceFrame {
  tex: THREE.Texture;
  /** Texture rows are top-down (pictures, video, canvases): flip when sampling. */
  flip: boolean;
  w: number;
  h: number;
}

export interface SourceEnv {
  r: THREE.WebGLRenderer;
  host: Host;
  live: LiveRenderer;
  frame: number;
  /** Composition size (generators draw at this size). */
  w: number;
  h: number;
  beat: number;
  /** What a layer or layer group of the composition shows (for layer router clips). */
  routed?: (id: string) => THREE.Texture | null;
}

export interface SourceTime {
  /** Media seconds (with the in point). */
  time: number;
  /** Media seconds per real second (negative when playing backwards, 0 when paused). */
  rate: number;
  volume: number;
  audible: boolean;
  params: Record<string, any>;
}

export abstract class SourceView {
  abstract render(env: SourceEnv, st: SourceTime): SourceFrame | null;
  /** Natural length in seconds when known (videos, sounds). */
  duration(): number | undefined {
    return undefined;
  }
  dispose(): void {}
}

/** Keeps a media element on the playhead: plays forward at the right rate, seeks when going backwards or paused. */
export function follow(el: HTMLMediaElement, target: number, rate: number) {
  if (!Number.isFinite(target) || el.readyState < 1) return;
  const dur = Number.isFinite(el.duration) ? el.duration : Infinity;
  const t = Math.max(0, Math.min(target, dur - 0.02));
  if (rate > 0.05) {
    const base = Math.min(16, Math.max(0.0625, rate));
    const drift = el.currentTime - t;
    if (Math.abs(drift) > Math.max(0.5, base * 0.4) || el.seeking) {
      if (!el.seeking) el.currentTime = t;
      el.playbackRate = base;
    } else el.playbackRate = Math.min(16, Math.max(0.0625, base * (1 - drift * 0.5)));
    if (el.paused) el.play().catch(() => {});
  } else {
    if (!el.paused) el.pause();
    if (!el.seeking && Math.abs(el.currentTime - t) > 1 / 40) el.currentTime = t;
  }
}

class PictureSource extends SourceView {
  private tex: THREE.Texture | null = null;
  constructor(host: Host, asset: string) {
    super();
    host.assets.texture(asset).then((t) => (this.tex = t)).catch(() => {});
  }
  render(): SourceFrame | null {
    const img = this.tex?.image as HTMLImageElement | undefined;
    if (!this.tex || !img) return null;
    return { tex: this.tex, flip: true, w: img.naturalWidth || img.width, h: img.naturalHeight || img.height };
  }
}

class VideoSource extends SourceView {
  video: HTMLVideoElement;
  private tex: THREE.VideoTexture;
  private lin = new LinearVideo();
  constructor(host: Host, asset: string) {
    super();
    this.video = host.assets.video(asset, false);
    this.tex = new THREE.VideoTexture(this.video);
    this.tex.colorSpace = THREE.SRGBColorSpace;
    this.tex.flipY = false;
  }
  duration() {
    return Number.isFinite(this.video.duration) ? this.video.duration : undefined;
  }
  render(env: SourceEnv, st: SourceTime): SourceFrame | null {
    const v = this.video;
    v.muted = !st.audible || st.volume <= 0;
    v.volume = Math.min(1, Math.max(0, st.volume));
    follow(v, st.time, st.rate);
    if (v.readyState < 2) return null;
    return { tex: this.lin.frame(env.r, this.tex, v.videoWidth, v.videoHeight), flip: true, w: v.videoWidth, h: v.videoHeight };
  }
  dispose() {
    this.video.pause();
    this.video.removeAttribute('src');
    this.video.load();
    this.tex.dispose();
    this.lin.dispose();
  }
}

/** HAP movies: frames read from the file and decoded by the graphics card. */
class HapSource extends SourceView {
  private player: HapPlayer;
  constructor(host: Host, asset: string) {
    super();
    this.player = new HapPlayer(host.assets.url(asset));
  }
  duration() {
    return this.player.duration || undefined;
  }
  render(env: SourceEnv, st: SourceTime): SourceFrame | null {
    const tex = this.player.render(env.r, st.time, st.rate);
    return tex ? { tex, flip: false, w: this.player.width, h: this.player.height } : null;
  }
  dispose() {
    this.player.dispose();
  }
}

class SoundSource extends SourceView {
  private audio: HTMLAudioElement;
  constructor(host: Host, asset: string) {
    super();
    this.audio = host.assets.audio(asset);
  }
  duration() {
    return Number.isFinite(this.audio.duration) ? this.audio.duration : undefined;
  }
  render(_env: SourceEnv, st: SourceTime): SourceFrame | null {
    this.audio.muted = !st.audible;
    this.audio.volume = Math.min(1, Math.max(0, st.volume));
    follow(this.audio, st.time, st.rate);
    return null;
  }
  dispose() {
    this.audio.pause();
    this.audio.removeAttribute('src');
  }
}

class GeneratorSource extends SourceView {
  private view: GeneratorView | null;
  private target: THREE.WebGLRenderTarget | null = null;
  constructor(private gen: string) {
    super();
    const def = GENERATOR[gen];
    this.view = def ? new GeneratorView(def) : null;
  }
  render(env: SourceEnv, st: SourceTime): SourceFrame | null {
    if (!this.view) return null;
    if (!this.target || this.target.width !== env.w || this.target.height !== env.h) {
      this.target?.dispose();
      this.target = makeTarget(env.w, env.h);
    }
    // Sound sources read the spectrum of the sound input.
    const spectrum = GENERATOR[this.gen]?.group === 'Audio' && !GENERATOR[this.gen]?.canvas ? env.live.audio(env.frame).spectrum : null;
    const out = this.view.render(env.r, this.target, st.params, st.time, env.beat, spectrum, {
      image: (a) => shaderPicture(env.host.assets.url(a)),
      sound: () => env.live.audio(env.frame).shaderTextures(env.frame),
    });
    return { tex: out.tex, flip: out.flip, w: env.w, h: env.h };
  }
  dispose() {
    this.view?.dispose();
    this.target?.dispose();
  }
}

class SceneSource extends SourceView {
  constructor(private scene: string) {
    super();
  }
  render(env: SourceEnv): SourceFrame | null {
    const s = env.live.sceneTexture(this.scene);
    return s ? { tex: s.tex, flip: false, w: s.w, h: s.h } : null;
  }
}

class CameraSource extends SourceView {
  private cam: ReturnType<typeof openCamera>;
  private tex: THREE.VideoTexture;
  private lin = new LinearVideo();
  constructor(private device: string) {
    super();
    this.cam = openCamera(device);
    this.tex = new THREE.VideoTexture(this.cam.video);
    this.tex.colorSpace = THREE.SRGBColorSpace;
    this.tex.flipY = false;
  }
  render(env: SourceEnv): SourceFrame | null {
    const v = this.cam.video;
    if (v.readyState < 2) return null;
    return { tex: this.lin.frame(env.r, this.tex, v.videoWidth, v.videoHeight), flip: true, w: v.videoWidth, h: v.videoHeight };
  }
  dispose() {
    this.tex.dispose();
    this.lin.dispose();
    closeCamera(this.device);
  }
}

/** Sources drawn by other parts of the live renderer (networks, compositions, animations, players). */
let registrySeq = 0;

class RegistrySource extends SourceView {
  private key = `clip${++registrySeq}`;
  constructor(private source: ClipSource) {
    super();
  }
  render(env: SourceEnv, st: SourceTime): SourceFrame | null {
    const s = this.source;
    switch (s.type) {
      case 'nodes': return env.live.networkTexture(s.network, s.op ?? '');
      case 'composition': return env.live.compTexture(s.comp);
      case 'animation': return env.live.animationTexture(s.animation, st.time);
      case 'sketch': return env.live.sketchTexture(s.sketch, st.time);
      case 'hologram': return env.live.hologramTexture(s.hologram, st.time);
      case 'sandbox': return env.live.sandboxTexture(s.sandbox, st.time);
      case 'tour': return env.live.tourTexture(s.tour, st.time);
      case 'sky': return env.live.skyTexture(s.sky, st.time);
      case 'dome': return env.live.domeTexture(s.dome, st.time);
      case 'swf': return env.live.playerTexture('swf', s.asset);
      case 'shockwave': return env.live.playerTexture('shockwave', s.asset);
      case 'plugin': return env.live.pluginTexture(s.plugin, s.params ?? {}, st.time);
      case 'film': return env.live.filmTexture({ film: s.film, timeline: s.timeline, time: st.time, rate: st.rate, audible: st.audible, volume: st.volume, key: this.key });
      default: return null;
    }
  }
}

export function createSource(source: ClipSource, host: Host): SourceView | null {
  switch (source.type) {
    case 'media': {
      const a = host.assets.asset(source.asset);
      if (!a) return null;
      if (a.kind === 'video') return a.codec === 'hap' ? new HapSource(host, source.asset) : new VideoSource(host, source.asset);
      if (a.kind === 'audio') return new SoundSource(host, source.asset);
      if (a.kind === 'image') return new PictureSource(host, source.asset);
      return null;
    }
    case 'generator': return new GeneratorSource(source.gen);
    case 'scene': return new SceneSource(source.scene);
    case 'camera': return new CameraSource(source.device ?? '');
    case 'stream': return new StreamSource(source.stream);
    case 'layer': return new RouterSource(source.layer);
    default: return new RegistrySource(source);
  }
}

/** Layer router: the picture another layer or group of the composition shows. */
class RouterSource extends SourceView {
  constructor(private id: string) {
    super();
  }
  render(env: SourceEnv): SourceFrame | null {
    const tex = env.routed?.(this.id);
    return tex ? { tex, flip: false, w: env.w, h: env.h } : null;
  }
}

/** Live video from another program or computer, pulled from the core. */
class StreamSource extends SourceView {
  private s: StreamIn;
  constructor(id: string) {
    super();
    this.s = streamIn(id);
  }
  render(): SourceFrame | null {
    if (!this.s.frames) return null;
    return { tex: this.s.tex, flip: true, w: this.s.w, h: this.s.h };
  }
  dispose() {
    releaseStream(this.s);
  }
}

/** Key that changes when a clip needs a new source view. */
export function sourceKey(source: ClipSource): string {
  switch (source.type) {
    case 'media': return `media:${source.asset}`;
    case 'generator': return `gen:${source.gen}`;
    case 'scene': return `scene:${source.scene}`;
    case 'camera': return `cam:${source.device}`;
    case 'stream': return `stream:${source.stream}`;
    case 'layer': return `layer:${source.layer}`;
    default: return JSON.stringify(source);
  }
}
