// Show control in the pages: sound, video and text cues play from the cue engine's state (src-tauri/src/cues.rs):
// every running cue comes with its show-clock times (pre-wait start, action start, pause) and envelopes for
// level (dB), pan, opacity, position and size, so every window that plays it is in step. Sound plays where the
// screen's sound plays; pictures and text are drawn over the screen's scene, above everything.

import * as THREE from 'three';
import type { Exhibit, Layer, ShowCue } from '../shared/model';
import { LayerView, type Frame, type Host } from './layers/base';
import { registerLayerView } from './layers';
import { syncMedia } from './layers/media';
import { fitUv } from './assets';
import { HapPlayer } from './live/hap';

import { dbToGain, envAt, type ActiveCue, type CuesState } from '../shared/cuetime';
export { dbToGain, envAt, type ActiveCue, type CuesState };

/** Every cue of the exhibit by id (groups' children too). */
export function cueIndex(doc: Exhibit | null): Map<string, ShowCue> {
  const out = new Map<string, ShowCue>();
  const walk = (list: ShowCue[]) => {
    for (const c of list) {
      out.set(c.id, c);
      if (c.children) walk(c.children);
    }
  };
  for (const l of doc?.cueLists ?? []) walk(l.cues);
  return out;
}

/** Seconds into a media cue's file at show time `now`. */
export function mediaPos(a: ActiveCue, c: ShowCue, now: number): number {
  const rate = c.rate || 1;
  const elapsed = Math.max(0, ((a.paused ?? now) - a.at) / 1000) * rate;
  const pass = (a.pass ?? 0) * rate;
  const local = pass > 0 && Number.isFinite(pass) ? elapsed % pass : elapsed;
  return (c.start || 0) + local;
}

/** A cue's gain at `now`: its level envelope and the fade-out before its end. */
export function cueGain(a: ActiveCue, c: ShowCue, now: number): number {
  let g = dbToGain(envAt(a.level, now, c.level ?? 0));
  const fo = c.fadeOut || 0;
  if (fo > 0 && a.len !== null) {
    const left = a.len - Math.max(0, ((a.paused ?? now) - a.at) / 1000);
    g *= Math.max(0, Math.min(1, left / fo));
  }
  return g;
}

interface Player {
  el: HTMLAudioElement;
  gain: GainNode | null;
  pan: StereoPannerNode | null;
}

/** Sound cues: one audio element per running cue, through a gain and a panner when the page may use audio. */
export class CueAudio {
  private players = new Map<number, Player>();
  private ctx: AudioContext | null = null;

  constructor(private host: { url(asset: string): string | null; audible(screen: string): boolean; defaultScreen(): string }) {
    (globalThis as any).__oexCueAudio = this;
  }

  /** What each running sound cue is doing (for tests and diagnostics). */
  snapshot() {
    return [...this.players.entries()].map(([inst, p]) => ({ inst, time: p.el.currentTime, paused: p.el.paused, gain: p.gain ? p.gain.gain.value : p.el.volume, routed: !!p.gain }));
  }

  private context(): AudioContext | null {
    if (!this.ctx && typeof AudioContext !== 'undefined') {
      try {
        this.ctx = new AudioContext();
      } catch {
        this.ctx = null;
      }
    }
    if (this.ctx?.state === 'suspended') void this.ctx.resume().catch(() => {});
    return this.ctx;
  }

  update(state: CuesState | undefined, cues: Map<string, ShowCue>, now: number) {
    const seen = new Set<number>();
    for (const a of state?.active ?? []) {
      if (a.type !== 'audio' || a.phase === 'pre' || !a.armed) continue;
      const c = cues.get(a.cue);
      if (!c?.asset || !this.host.audible(c.screen || this.host.defaultScreen())) continue;
      seen.add(a.inst);
      let p = this.players.get(a.inst);
      if (!p) {
        const url = this.host.url(c.asset);
        if (!url) continue;
        const el = new Audio();
        el.crossOrigin = 'anonymous';
        el.preload = 'auto';
        el.src = url;
        if (c.device && (el as any).setSinkId) (el as any).setSinkId(c.device).catch(() => {});
        p = { el, gain: null, pan: null };
        const ctx = this.context();
        if (ctx && ctx.state === 'running') {
          try {
            const src = ctx.createMediaElementSource(el);
            p.gain = ctx.createGain();
            p.pan = ctx.createStereoPanner();
            src.connect(p.gain).connect(p.pan).connect(ctx.destination);
          } catch {
            p.gain = p.pan = null;
          }
        }
        this.players.set(a.inst, p);
      }
      const g = cueGain(a, c, now);
      if (p.gain) {
        p.gain.gain.value = g;
        p.el.volume = 1;
      } else p.el.volume = Math.max(0, Math.min(1, g));
      if (p.pan) p.pan.pan.value = Math.max(-1, Math.min(1, envAt(a.pan, now, c.pan ?? 0)));
      p.el.playbackRate = c.rate || 1;
      // Whole-file loops loop in the browser (no gap at the seam); the cue engine stops them when they are done.
      p.el.loop = wholeLoop(c);
      const playing = a.paused === null && a.phase === 'action';
      syncMedia(p.el, mediaPos(a, c, now), playing);
    }
    for (const [id, p] of this.players) {
      if (seen.has(id)) continue;
      p.el.pause();
      p.el.removeAttribute('src');
      p.el.load();
      this.players.delete(id);
    }
  }

  dispose() {
    this.update(undefined, new Map(), 0);
    void this.ctx?.close().catch(() => {});
  }
}

/** Cuts a picture's edges off (fractions left, top, right, bottom) by narrowing its texture window. */
function cropUv(tex: THREE.Texture, crop: number[] | undefined, flipped: boolean) {
  if (!crop) return;
  const [cl, ct, cr, cb] = crop;
  const rx = tex.repeat.x, ry = tex.repeat.y;
  tex.offset.x += cl * rx;
  tex.repeat.x = rx * (1 - cl - cr);
  tex.offset.y += (flipped ? cb : ct) * ry;
  tex.repeat.y = ry * (1 - ct - cb);
}

/** A cue that plays its whole file more than once. */
const wholeLoop = (c: ShowCue) => (c.loops ?? 1) !== 1 && !(c.start && c.start > 0) && !(c.end && c.end > 0);

/** Pictures and text of running cues on a screen, as layers drawn over its scene. */
export function cueOverlays(state: CuesState | undefined, cues: Map<string, ShowCue>, doc: Exhibit | null, screen: string, now: number): Layer[] {
  const def = doc?.screens.find((s) => s.id === screen);
  if (!def || !state) return [];
  const first = doc?.screens[0]?.id;
  const out: { z: number; order: number; layer: Layer }[] = [];
  state.active.forEach((a, order) => {
    if ((a.type !== 'video' && a.type !== 'text') || a.phase === 'pre' || !a.armed) return;
    const c = cues.get(a.cue);
    if (!c || (c.screen || first) !== screen) return;
    const W = def.width, H = def.height;
    const s = envAt(a.scale, now, c.scale ?? 1);
    const w = W * s, h = H * s;
    const x = (W - w) / 2 + envAt(a.x, now, c.x ?? 0), y = (H - h) / 2 + envAt(a.y, now, c.y ?? 0);
    let opacity = envAt(a.opacity, now, c.opacity ?? 1);
    // A fade-out before the end (pictures fade with their sound).
    if ((c.fadeOut || 0) > 0 && a.len !== null) opacity *= Math.max(0, Math.min(1, (a.len - Math.max(0, ((a.paused ?? now) - a.at) / 1000)) / (c.fadeOut || 1)));
    const base = { id: `cue:${a.inst}`, name: c.name || 'Cue', x, y, w, h, rotation: c.rotation ?? 0, opacity, visible: opacity > 0.001 } as Layer;
    if (a.type === 'text') {
      base.type = 'text';
      base.props = {
        text: c.text ?? '', font: c.font || 'Noto Sans', size: c.size || 72, weight: '700', color: c.textColor || '#ffffff', align: 'center', valign: 'middle', lineHeight: 1.2, background: '', padding: 0,
      };
    } else {
      base.type = 'cue-media' as Layer['type'];
      base.props = { asset: c.asset, fit: c.fill === 'fill' ? 'cover' : c.fill === 'stretch' ? 'fill' : 'contain', start: c.start || 0, rate: c.rate || 1, at: a.at, paused: a.paused, pass: a.pass ?? 0, gain: cueGain(a, c, now), loop: wholeLoop(c) };
    }
    out.push({ z: c.z ?? 0, order, layer: base });
  });
  return out.sort((p, q) => p.z - q.z || p.order - q.order).map((x) => x.layer);
}

/** Seconds into a cue's file for a cue-media layer's props at show time `t`. */
function layerPos(p: Record<string, any>, t: number): number {
  const rate = p.rate || 1;
  const elapsed = Math.max(0, ((p.paused ?? t) - p.at) / 1000) * rate;
  const pass = (p.pass || 0) * rate;
  return (p.start || 0) + (pass > 0 && Number.isFinite(pass) ? elapsed % pass : elapsed);
}

/** A video or picture of a cue, timed by the cue (not by its scene). */
export class CueMediaLayer extends LayerView {
  private video: HTMLVideoElement | null = null;
  /** Sound files (show cues): no picture. */
  private audio: HTMLAudioElement | null = null;
  private tex: THREE.Texture | null = null;
  private hap: HapPlayer | null = null;
  private src = '';
  private lastSync = 0;

  update(f: Frame) {
    const p = this.layer.props;
    const asset = this.host.assets.asset(p.asset);
    if (p.asset !== this.src) {
      this.release();
      this.src = p.asset;
      if (asset?.codec === 'hap') this.hap = new HapPlayer(this.host.assets.url(p.asset));
      else if (asset?.kind === 'video') {
        this.video = this.host.assets.video(p.asset, false);
        this.tex = new THREE.VideoTexture(this.video);
      } else if (asset?.kind === 'audio') {
        this.audio = this.host.assets.audio(p.asset);
      } else if (asset?.kind === 'image') {
        this.tex = new THREE.Texture();
        void this.host.assets.image(p.asset).then((img) => {
          if (!this.tex || this.src !== p.asset) return;
          this.tex.image = img;
          this.tex.needsUpdate = true;
        }).catch(() => {});
      }
      if (this.tex) {
        this.tex.flipY = false;
        this.tex.colorSpace = THREE.SRGBColorSpace;
        (this.material as THREE.MeshBasicMaterial).map = this.tex;
        (this.material as THREE.MeshBasicMaterial).needsUpdate = true;
      }
    }
    if (this.hap) {
      const h = this.hap;
      const tex = h.render(this.host.renderer, layerPos(p, f.t), p.paused === null || p.paused === undefined ? 1 : 0);
      if (!tex) return;
      const m = this.material as THREE.MeshBasicMaterial;
      if (m.map !== tex) {
        m.map = tex;
        m.needsUpdate = true;
      }
      this.flipY = true;
      const fit = fitUv(p.fit, h.width, h.height, this.w, this.h);
      tex.repeat.set(...fit.repeat);
      tex.offset.set(...fit.offset);
      cropUv(tex, p.crop, true);
      this.scaleFit = fit.scale;
      return;
    }
    const v = this.video;
    const img = this.tex?.image as { width?: number; height?: number; videoWidth?: number; videoHeight?: number } | undefined;
    const mw = v ? v.videoWidth : img?.width ?? 0, mh = v ? v.videoHeight : img?.height ?? 0;
    if (this.tex && mw && mh) {
      const fit = fitUv(p.fit, mw, mh, this.w, this.h);
      this.tex.repeat.set(...fit.repeat);
      this.tex.offset.set(...fit.offset);
      cropUv(this.tex, p.crop, false);
      this.scaleFit = fit.scale;
    }
    if (this.audio) {
      const a = this.audio;
      this.object.visible = false;
      a.muted = !this.host.audible(f.screen);
      a.volume = Math.max(0, Math.min(1, p.gain ?? 1));
      a.playbackRate = p.rate || 1;
      if (f.t - this.lastSync > 150) {
        this.lastSync = f.t;
        syncMedia(a, layerPos(p, f.t), p.paused === null || p.paused === undefined);
      }
      return;
    }
    if (!v) return;
    v.muted = !this.host.audible(f.screen);
    v.volume = Math.max(0, Math.min(1, p.gain ?? 1));
    v.playbackRate = p.rate || 1;
    v.loop = !!p.loop;
    if (f.t - this.lastSync > 150) {
      this.lastSync = f.t;
      syncMedia(v, layerPos(p, f.t), p.paused === null || p.paused === undefined);
    }
  }

  private release() {
    this.hap?.dispose();
    this.hap = null;
    if (this.audio) {
      this.audio.pause();
      this.audio.removeAttribute('src');
      this.audio.load();
    }
    this.audio = null;
    if (this.video) {
      this.video.pause();
      this.video.removeAttribute('src');
      this.video.load();
    }
    this.video = null;
    this.tex?.dispose();
    this.tex = null;
  }

  dispose() {
    this.release();
    super.dispose();
  }
}

registerLayerView('cue-media', CueMediaLayer as unknown as new (layer: Layer, host: Host) => LayerView);
