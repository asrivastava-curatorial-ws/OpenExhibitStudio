// Draws a mixer composition: each layer plays its clip (with the layer transition from the clip
// before), clip and layer effects, blend modes, the crossfader, composition effects and the master.
// Layers of a layer group are mixed together first and come in with the group's own opacity,
// blend mode and effects. Layer router clips show what another layer or group shows (layers below
// this frame, layers above as of the frame before). What plays comes from live values
// (`<layer>.play`), so every output and computer agrees.

import * as THREE from 'three';
import type { Clip, Composition, FxInstance, MixGroup, MixLayer } from '../../shared/model';
import { shaderPicture } from './shaders';
import { EffectStack, type FxDef } from './effects';
import { TargetPool, makeTarget, fill, copy, linearColor } from './gl';
import { place, transition, blend } from './blend';
import { createSource, sourceKey, type SourceEnv, type SourceView } from './sources';
import { clipTime, modulate, sideWeight, tempoOf, beats, clipLength, rate as clipRate, type PlayState, type Tempo } from './timing';
import type { LiveRenderer } from './registry';

interface ClipView {
  key: string;
  source: SourceView | null;
  fx: EffectStack;
  used: number;
}

/** Finds a clip anywhere in a composition. */
export function findClip(comp: Composition, id: string): Clip | undefined {
  if (!id) return undefined;
  for (const d of comp.decks) for (const c of d.columns) for (const clip of Object.values(c.clips)) if (clip.id === id) return clip;
  return undefined;
}

/** Values a composition's parameters take this frame: live value, else dashboard link, else document; modulators on top. */
export class ParamResolver {
  linked: Record<string, number> = {};
  constructor(public live: Record<string, any>, public tempo: Tempo, public now: number, public audio: () => { level: number; bass: number; mid: number; high: number }) {}

  dashboard(comp: Composition) {
    this.linked = {};
    comp.dashboard?.forEach((k, i) => {
      const v = Number(this.live[`${comp.id}.dash${i}`] ?? k.value ?? 0);
      for (const l of k.links ?? []) this.linked[l.param] = l.min + Math.min(1, Math.max(0, v)) * (l.max - l.min);
    });
  }

  value<T>(id: string, key: string, doc: T): T {
    const p = `${id}.${key}`;
    if (p in this.live) return this.live[p] as T;
    if (p in this.linked) return this.linked[p] as unknown as T;
    return doc;
  }

  num(id: string, key: string, doc: number | undefined, fallback = 0): number {
    const v = Number(this.value(id, key, doc ?? fallback));
    return Number.isFinite(v) ? v : fallback;
  }

  fx(inst: FxInstance, def: FxDef): Record<string, any> {
    const out: Record<string, any> = {};
    for (const p of def.params) {
      const doc = inst.params?.[p.key] ?? p.default;
      let v: any = this.value(inst.id, p.key, doc);
      const m = inst.mods?.[p.key];
      if (m && (p.kind === 'float' || p.kind === 'int')) v = modulate(m, this.now, this.tempo, m.type === 'audio' ? this.audio() : undefined);
      out[p.key] = v;
    }
    return out;
  }
}

export class CompositionView {
  out: THREE.WebGLRenderTarget;
  pool: TargetPool;
  private clips = new Map<string, ClipView>();
  private layerFx = new Map<string, EffectStack>();
  /** Pictures of layers and groups that router clips show, kept from frame to frame. */
  private routes = new Map<string, { target: THREE.WebGLRenderTarget; used: number }>();
  private compFx = new EffectStack();
  private masks = new Map<string, THREE.Texture | null>();
  private frameNo = 0;
  /** Whether this window plays the composition's sound (set by whoever shows it). */
  audible = false;
  /** Values that override live ones for this view only (the preview monitor). */
  extraParams: Record<string, any> | null = null;
  lastUsed = 0;
  error = '';

  /** Imported shaders: pictures for image inputs and the sound input. */
  private fxExtra() {
    return {
      image: (a: string) => shaderPicture(this.live.host.assets.url(a)),
      sound: () => this.live.audio().shaderTextures(this.live.frame),
      network: (key: string, network: string, op: string, input: THREE.Texture, w: number, h: number, params: Record<string, unknown>) =>
        this.live.networkEffect(`${this.comp.id}:${key}`, network, op, { tex: input, flip: false, w, h }, params),
    };
  }

  constructor(public comp: Composition, private live: LiveRenderer) {
    this.out = makeTarget(comp.width, comp.height);
    this.pool = new TargetPool(comp.width, comp.height);
  }

  setDef(comp: Composition) {
    this.comp = comp;
    if (comp.width !== this.out.width || comp.height !== this.out.height) {
      this.out.dispose();
      this.out = makeTarget(comp.width, comp.height);
      this.pool.resize(comp.width, comp.height);
    }
  }

  /** The playhead and visibility of the clip a layer plays (for the interface). */
  status(layer: MixLayer, now: number, params: Record<string, any>): { clip?: Clip; progress: number; time: number } {
    const play = params[`${layer.id}.play`] as PlayState | undefined;
    const clip = play ? findClip(this.comp, play.clip) : undefined;
    if (!play || !clip) return { progress: 0, time: 0 };
    const ct = clipTime(play, clip, now, tempoOf(this.comp, params), this.duration(clip));
    return { clip, progress: ct.progress, time: ct.local };
  }

  duration(clip: Clip): number | undefined {
    const view = this.clips.get(clip.id);
    if (clip.source.type === 'media') {
      const a = this.live.host.assets.asset(clip.source.asset);
      return a?.duration ?? view?.source?.duration();
    }
    return undefined;
  }

  render(frame: number, now: number): THREE.Texture {
    if (this.frameNo === frame) return this.out.texture;
    this.frameNo = frame;
    const r = this.live.host.renderer;
    const comp = this.comp;
    const params = this.extraParams ? { ...this.live.params(), ...this.extraParams } : this.live.params();
    const tempo = tempoOf(comp, params);
    const beat = beats(tempo, now);
    const res = new ParamResolver(params, tempo, now, () => this.live.audio(frame).bands);
    res.dashboard(comp);
    const routed = this.routedIds(params);
    const env: SourceEnv = { r, host: this.live.host, live: this.live, frame, w: comp.width, h: comp.height, beat, routed: (id) => this.routes.get(id)?.target.texture ?? null };
    const pool = this.pool;
    pool.resize(comp.width, comp.height);
    let acc = pool.take();
    fill(r, acc, linearColor(comp.background, [0, 0, 0, 1]));
    const xfade = Math.min(1, Math.max(0, res.num(comp.id, 'xfade', comp.xfade, 0.5)));
    const groups = new Map((comp.groups ?? []).map((g) => [g.id, g]));
    const groupOf = (l: MixLayer) => (l.group ? groups.get(l.group) : undefined);
    const isSolo = (l: MixLayer) => !!res.value(l.id, 'solo', l.solo) || (!!groupOf(l) && !!res.value(groupOf(l)!.id, 'solo', groupOf(l)!.solo));
    const solo = comp.layers.some(isSolo);
    const compVolume = res.num(comp.id, 'volume', comp.volume, 1);
    const curve = comp.xfadeCurve ?? 'linear';
    /** Draws one layer onto `base` (the composition, or a group's own picture). */
    const drawLayer = (layer: MixLayer, base: THREE.WebGLRenderTarget, gain: number): THREE.WebGLRenderTarget => {
      // A hidden layer still plays for router clips that show it.
      const hidden = !!res.value(layer.id, 'bypass', layer.bypass) || (solo && !isSolo(layer));
      if (hidden && !routed.has(layer.id)) return base;
      const opacity = hidden ? 0 : res.num(layer.id, 'opacity', layer.opacity, 1) * sideWeight(layer.side, xfade, curve);
      const volume = hidden ? 0 : res.num(layer.id, 'volume', layer.volume, 1) * compVolume * gain * (layer.side ? sideWeight(layer.side, xfade, 'power') : 1);
      const result = this.renderLayer(layer, params, res, env, now, tempo, frame, volume, opacity > 0.001 || routed.has(layer.id));
      if (!result) return base;
      if (routed.has(layer.id)) this.keepRoute(layer.id, result.tex, frame);
      let out = base;
      if (opacity > 0.001) {
        out = pool.take();
        blend(r, out, base.texture, result.tex, layer.blend, opacity, this.mask(layer));
        pool.give(base);
      }
      pool.give(result.target);
      return out;
    };
    const layers = comp.layers;
    for (let i = 0; i < layers.length; ) {
      const g = groupOf(layers[i]);
      if (!g) {
        acc = drawLayer(layers[i++], acc, 1);
        continue;
      }
      // A group: its layers (next to each other) on a clear picture, then the group's effects.
      let j = i;
      while (j < layers.length && layers[j].group === g.id) j++;
      const members = layers.slice(i, j);
      i = j;
      const gHidden = !!res.value(g.id, 'bypass', g.bypass);
      if (gHidden && !routed.has(g.id)) continue;
      const gop = gHidden ? 0 : res.num(g.id, 'opacity', g.opacity, 1) * sideWeight(g.side, xfade, curve);
      const gain = g.side ? sideWeight(g.side, xfade, 'power') : 1;
      let gacc = pool.take();
      fill(r, gacc, [0, 0, 0, 0]);
      for (const m of members) gacc = drawLayer(m, gacc, gain);
      const out = this.groupFx(g).run(r, g.effects ?? [], gacc.texture, pool, { time: now / 1000, beat, values: (k, d) => res.fx(k, d), ...this.fxExtra() });
      if (routed.has(g.id)) this.keepRoute(g.id, out.tex, frame);
      if (gop > 0.001) {
        const next = pool.take();
        blend(r, next, acc.texture, out.tex, g.blend, gop, null);
        pool.give(acc);
        acc = next;
      }
      pool.give(out.target);
      pool.give(gacc);
    }
    this.sweepRoutes(frame);
    // Composition effects and master fader.
    const done = this.compFx.run(r, comp.effects ?? [], acc.texture, pool, { time: now / 1000, beat, values: (i, d) => res.fx(i, d), ...this.fxExtra() });
    const master = res.num(comp.id, 'opacity', comp.opacity, 1);
    if (master < 0.999) {
      const bg = pool.take();
      fill(r, bg, linearColor(comp.background, [0, 0, 0, 1]));
      blend(r, this.out, bg.texture, done.tex, 'normal', master);
      pool.give(bg);
    } else copy(r, done.tex, this.out);
    pool.give(done.target);
    pool.give(acc);
    this.sweep(frame);
    return this.out.texture;
  }

  /** Layers and groups that clips playing now route (show). */
  private routedIds(params: Record<string, any>): Set<string> {
    const out = new Set<string>();
    for (const l of this.comp.layers) {
      const play = params[`${l.id}.play`] as PlayState | undefined;
      for (const p of [play, play?.prev]) {
        const c = p ? findClip(this.comp, p.clip) : undefined;
        if (c?.source.type === 'layer') out.add(c.source.layer);
      }
    }
    return out;
  }

  private keepRoute(id: string, tex: THREE.Texture, frame: number) {
    let r = this.routes.get(id);
    if (!r || r.target.width !== this.comp.width || r.target.height !== this.comp.height) {
      r?.target.dispose();
      r = { target: makeTarget(this.comp.width, this.comp.height), used: frame };
      this.routes.set(id, r);
    }
    r.used = frame;
    copy(this.live.host.renderer, tex, r.target);
  }

  private sweepRoutes(frame: number) {
    for (const [id, r] of this.routes) {
      if (frame - r.used > 120) {
        r.target.dispose();
        this.routes.delete(id);
      }
    }
  }

  private groupFx(g: MixGroup): EffectStack {
    let stack = this.layerFx.get(g.id);
    if (!stack) this.layerFx.set(g.id, (stack = new EffectStack()));
    return stack;
  }

  private renderLayer(layer: MixLayer, params: Record<string, any>, res: ParamResolver, env: SourceEnv, now: number, tempo: Tempo, frame: number, volume: number, visible: boolean): { tex: THREE.Texture; target: THREE.WebGLRenderTarget | null } | null {
    const play = params[`${layer.id}.play`] as PlayState | undefined;
    if (!play) return null;
    const r = env.r;
    const pool = this.pool;
    const cur = findClip(this.comp, play.clip);
    const prev = play.prev ? findClip(this.comp, play.prev.clip) : undefined;
    const dur = Math.max(0, layer.transition?.duration ?? 0) * 1000;
    const trStart = play.tr ?? play.at;
    const p = dur > 0 ? (now - trStart) / dur : now >= trStart ? 1 : 0;
    const curTarget = cur && now >= play.at ? this.renderClip(cur, play, res, env, now, tempo, frame, volume, visible) : null;
    let tex: THREE.Texture | null = curTarget?.texture ?? null;
    let target: THREE.WebGLRenderTarget | null = curTarget;
    if (prev && play.prev && p < 1) {
      const prevTarget = this.renderClip(prev, play.prev, res, env, now, tempo, frame, volume * (1 - Math.max(0, p)), visible);
      if (prevTarget) {
        if (p <= 0 || layer.transition?.type === 'cut') {
          pool.give(target);
          tex = prevTarget.texture;
          target = prevTarget;
        } else {
          let b = tex;
          let blank: THREE.WebGLRenderTarget | null = null;
          if (!b) {
            blank = pool.take();
            fill(r, blank, [0, 0, 0, 0]);
            b = blank.texture;
          }
          const mixT = pool.take();
          transition(r, mixT, prevTarget.texture, b, p, layer.transition.type);
          pool.give(prevTarget);
          pool.give(blank);
          pool.give(target);
          tex = mixT.texture;
          target = mixT;
        }
      }
    }
    if (!tex) return null;
    let stack = this.layerFx.get(layer.id);
    if (!stack) this.layerFx.set(layer.id, (stack = new EffectStack()));
    const out = stack.run(r, layer.effects ?? [], tex, pool, { time: now / 1000, beat: env.beat, values: (i, d) => res.fx(i, d), ...this.fxExtra() });
    if (out.target) {
      pool.give(target);
      return out;
    }
    return { tex, target };
  }

  private renderClip(clip: Clip, play: PlayState, res: ParamResolver, env: SourceEnv, now: number, tempo: Tempo, frame: number, volume: number, visible: boolean): THREE.WebGLRenderTarget | null {
    const key = sourceKey(clip.source);
    let view = this.clips.get(clip.id);
    if (!view || view.key !== key) {
      view?.source?.dispose();
      view?.fx.dispose();
      view = { key, source: createSource(clip.source, this.live.host), fx: view?.fx ?? new EffectStack(), used: frame };
      this.clips.set(clip.id, view);
    }
    view.used = frame;
    if (!view.source) return null;
    const media = this.duration(clip);
    const ct = clipTime(play, clip, now, tempo, media);
    if (!ct.visible) return null;
    // Media seconds per real second right now (bounce runs backwards half the time).
    const len = clipLength(clip, media);
    const ahead = clipTime(play, clip, now + 40, tempo, media).local;
    let rt = clipRate(clip, tempo, len) * (play.speed ?? 1) * (play.dir ?? 1);
    if (clip.transport?.loop === 'bounce' && Math.abs(ahead - ct.local) < len / 2) rt = Math.sign(ahead - ct.local) * Math.abs(rt);
    // Timecode clips move at the clip's speed while the timecode runs, and hold when it stops.
    if (clip.transport?.mode === 'timecode' && tempo.tc) rt = tempo.tc.run ? (clip.transport.speed ?? 1) * ((clip.transport.dir ?? 1) < 0 ? -1 : 1) : 0;
    if (!ct.started) rt = 0;
    const genParams = clip.source.type === 'generator' ? this.genValues(clip, res) : {};
    const sf = view.source.render(env, { time: ct.time, rate: rt, volume: volume * res.num(clip.id, 'volume', clip.volume, 1), audible: this.audible, params: genParams });
    if (!sf || !visible) return null;
    const t = clip.transform ?? { x: 0, y: 0, scale: 1, scaleX: 1, scaleY: 1, rotation: 0 };
    const target = this.pool.take();
    place(env.r, target, sf.tex, sf.flip, sf.w, sf.h, {
      fit: clip.fit ?? 'fit',
      x: res.num(clip.id, 'x', t.x, 0), y: res.num(clip.id, 'y', t.y, 0),
      scale: res.num(clip.id, 'scale', t.scale, 1), scaleX: res.num(clip.id, 'scaleX', t.scaleX, 1), scaleY: res.num(clip.id, 'scaleY', t.scaleY, 1),
      rotation: res.num(clip.id, 'rotation', t.rotation, 0), opacity: res.num(clip.id, 'opacity', clip.opacity, 1),
    });
    const out = view.fx.run(env.r, clip.effects ?? [], target.texture, this.pool, { time: ct.local, beat: env.beat, values: (i, d) => res.fx(i, d), ...this.fxExtra() });
    if (out.target) {
      this.pool.give(target);
      return out.target;
    }
    return target;
  }

  /** Generator parameters with live values and modulators (generator params use the clip id). */
  private genValues(clip: Clip, res: ParamResolver): Record<string, any> {
    if (clip.source.type !== 'generator') return {};
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(clip.source.params ?? {})) out[k] = res.value(clip.id, k, v);
    return out;
  }

  private mask(layer: MixLayer): THREE.Texture | null {
    if (!layer.mask) return null;
    if (!this.masks.has(layer.mask)) {
      this.masks.set(layer.mask, null);
      this.live.host.assets.texture(layer.mask).then((t) => this.masks.set(layer.mask!, t)).catch(() => {});
    }
    return this.masks.get(layer.mask) ?? null;
  }

  /** Releases sources (video decoders) of clips not drawn for a few seconds. */
  private sweep(frame: number) {
    if (frame % 60) return;
    for (const [id, v] of this.clips) {
      if (frame - v.used > 300) {
        v.source?.dispose();
        v.fx.dispose();
        this.clips.delete(id);
      }
    }
  }

  dispose() {
    for (const v of this.clips.values()) {
      v.source?.dispose();
      v.fx.dispose();
    }
    this.clips.clear();
    for (const s of this.layerFx.values()) s.dispose();
    for (const r of this.routes.values()) r.target.dispose();
    this.routes.clear();
    this.compFx.dispose();
    this.pool.dispose();
    this.out.dispose();
  }
}
