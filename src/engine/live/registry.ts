// The live renderer of one page: compositions, node networks, scenes used as clips, animations
// and movie players, created when something shows them and released when nothing has for a while.
// Every texture is drawn at most once per frame, whoever asks for it.

import * as THREE from 'three';
import type { Composition, Exhibit } from '../../shared/model';
import type { Frame, Host } from '../layers';
import { SceneView } from '../scene';
import { CompositionView } from './mixer';
import { audioInput, type AudioInput } from './audio';
import { makeTarget } from './gl';
import type { SourceFrame } from './sources';

export interface LiveHost extends Host {
  /** Live values shared by every page (live.rs). */
  liveParams(): Record<string, any>;
  /** Base frame data for scenes drawn as clips (variables, language …). */
  frameBase(t: number, dt: number): Omit<Frame, 'scene' | 'since' | 'screen'>;
  clockNow(): number;
}

/** Things other modules plug into the live renderer (node networks, animations, players, plug-ins). */
export interface LiveExtension {
  networkTexture?(live: LiveRenderer, network: string, op: string): SourceFrame | null;
  /** A network used as an effect: `input` goes to its Effect In operators; `key` keeps one runtime per effect. */
  networkEffect?(live: LiveRenderer, key: string, network: string, op: string, input: SourceFrame, params: Record<string, unknown>): SourceFrame | null;
  animationTexture?(live: LiveRenderer, animation: string, time: number): SourceFrame | null;
  sketchTexture?(live: LiveRenderer, sketch: string, time: number): SourceFrame | null;
  hologramTexture?(live: LiveRenderer, hologram: string, time: number): SourceFrame | null;
  sandboxTexture?(live: LiveRenderer, sandbox: string, time: number): SourceFrame | null;
  tourTexture?(live: LiveRenderer, tour: string, time: number): SourceFrame | null;
  skyTexture?(live: LiveRenderer, sky: string, time: number): SourceFrame | null;
  domeTexture?(live: LiveRenderer, dome: string, time: number): SourceFrame | null;
  playerTexture?(live: LiveRenderer, kind: 'swf' | 'shockwave', asset: string): SourceFrame | null;
  pluginTexture?(live: LiveRenderer, plugin: string, params: Record<string, unknown>, time: number): SourceFrame | null;
  /** A film timeline at a time (with its sound when audible). */
  filmTexture?(live: LiveRenderer, a: FilmTextureArgs): SourceFrame | null;
  /** Called at the start of each frame. */
  begin?(live: LiveRenderer): void;
  /** Called every few seconds to release what has not been used. */
  sweep?(live: LiveRenderer): void;
  dispose?(live: LiveRenderer): void;
}

/** What a Film layer or a film clip asks for. */
export interface FilmTextureArgs {
  film: string;
  /** A timeline of the film ('' = the one open in Film). */
  timeline?: string;
  /** Seconds from the timeline's start. */
  time: number;
  /** Timeline seconds per second (0 = still). */
  rate: number;
  audible: boolean;
  volume: number;
  /** Who asks (each keeps its own player). */
  key: string;
  subtitles?: 'none' | 'show';
  lang?: string;
}

const extensions: LiveExtension[] = [];

/** Node networks, animations and players register here when their modules load. */
export function registerLiveExtension(e: LiveExtension) {
  if (!extensions.includes(e)) extensions.push(e);
}

interface SceneClip {
  view: SceneView;
  target: THREE.WebGLRenderTarget;
  frame: number;
  used: number;
}

export class LiveRenderer {
  frame = 0;
  t = 0;
  dt = 0;
  private comps = new Map<string, CompositionView>();
  private rendering = new Set<string>();
  private scenes = new Map<string, SceneClip>();
  /** Per-extension state (networks, players …). */
  state = new Map<string, any>();

  constructor(public host: LiveHost) {}

  doc(): Exhibit | null {
    return this.host.exhibit();
  }

  params(): Record<string, any> {
    return this.host.liveParams();
  }

  audio(frame = this.frame): AudioInput {
    audioInput.use(frame);
    return audioInput;
  }

  /** Start of a frame (show time t in ms, dt in seconds). */
  begin(t: number, dt: number) {
    this.frame++;
    this.t = t;
    this.dt = dt;
    for (const e of extensions) e.begin?.(this);
    if (this.frame % 120 === 0) this.sweep();
  }

  composition(id: string): CompositionView | null {
    const def = this.doc()?.compositions?.find((c) => c.id === id);
    if (!def) return null;
    let v = this.comps.get(id);
    if (!v) {
      v = new CompositionView(def, this);
      this.comps.set(id, v);
    } else if (v.comp !== def) v.setDef(def);
    v.lastUsed = this.frame;
    return v;
  }

  /** A composition's picture this frame (null while it is drawing itself: no loops). */
  compTexture(id: string): SourceFrame | null {
    if (this.rendering.has(id)) return null;
    const v = this.composition(id);
    if (!v) return null;
    this.rendering.add(id);
    try {
      const tex = v.render(this.frame, this.t);
      return { tex, flip: false, w: v.comp.width, h: v.comp.height };
    } finally {
      this.rendering.delete(id);
    }
  }

  /** An exhibit scene drawn on its own (as a mixer clip or a node input), at its own size. */
  sceneTexture(sceneId: string): SourceFrame | null {
    const def = this.doc()?.scenes.find((s) => s.id === sceneId);
    if (!def) return null;
    const key = `scene:${sceneId}`;
    if (this.rendering.has(key)) return null;
    let s = this.scenes.get(sceneId);
    if (!s || s.target.width !== def.width || s.target.height !== def.height) {
      s?.view.dispose();
      s?.target.dispose();
      const target = makeTarget(def.width, def.height);
      s = { view: new SceneView(def, this.host), target, frame: -1, used: this.frame };
      this.scenes.set(sceneId, s);
    } else if (s.view.def !== def) s.view.sync(def);
    s.used = this.frame;
    if (s.frame !== this.frame) {
      s.frame = this.frame;
      this.rendering.add(key);
      try {
        const base = this.host.frameBase(this.t, this.dt);
        s.view.update({ ...base, scene: def, since: 0, screen: '' }, this.doc());
        const r = this.host.renderer;
        const prev = r.getRenderTarget();
        r.setRenderTarget(s.target);
        s.view.render(r);
        r.setRenderTarget(prev);
      } finally {
        this.rendering.delete(key);
      }
    }
    return { tex: s.target.texture, flip: false, w: def.width, h: def.height };
  }

  networkTexture(network: string, op: string): SourceFrame | null {
    if (this.rendering.has(`net:${network}`)) return null;
    this.rendering.add(`net:${network}`);
    try {
      for (const e of extensions) {
        const f = e.networkTexture?.(this, network, op);
        if (f) return f;
      }
      return null;
    } finally {
      this.rendering.delete(`net:${network}`);
    }
  }

  networkEffect(key: string, network: string, op: string, input: SourceFrame, params: Record<string, unknown> = {}): SourceFrame | null {
    if (this.rendering.has(`netfx:${key}`)) return null;
    this.rendering.add(`netfx:${key}`);
    try {
      for (const e of extensions) {
        const f = e.networkEffect?.(this, key, network, op, input, params);
        if (f) return f;
      }
      return null;
    } finally {
      this.rendering.delete(`netfx:${key}`);
    }
  }

  animationTexture(animation: string, time: number): SourceFrame | null {
    for (const e of extensions) {
      const f = e.animationTexture?.(this, animation, time);
      if (f) return f;
    }
    return null;
  }

  sketchTexture(sketch: string, time: number): SourceFrame | null {
    for (const e of extensions) {
      const f = e.sketchTexture?.(this, sketch, time);
      if (f) return f;
    }
    return null;
  }

  hologramTexture(hologram: string, time: number): SourceFrame | null {
    for (const e of extensions) {
      const f = e.hologramTexture?.(this, hologram, time);
      if (f) return f;
    }
    return null;
  }

  sandboxTexture(sandbox: string, time: number): SourceFrame | null {
    for (const e of extensions) {
      const f = e.sandboxTexture?.(this, sandbox, time);
      if (f) return f;
    }
    return null;
  }

  tourTexture(tour: string, time: number): SourceFrame | null {
    for (const e of extensions) {
      const f = e.tourTexture?.(this, tour, time);
      if (f) return f;
    }
    return null;
  }

  skyTexture(sky: string, time: number): SourceFrame | null {
    for (const e of extensions) {
      const f = e.skyTexture?.(this, sky, time);
      if (f) return f;
    }
    return null;
  }

  domeTexture(dome: string, time: number): SourceFrame | null {
    for (const e of extensions) {
      const f = e.domeTexture?.(this, dome, time);
      if (f) return f;
    }
    return null;
  }

  playerTexture(kind: 'swf' | 'shockwave', asset: string): SourceFrame | null {
    for (const e of extensions) {
      const f = e.playerTexture?.(this, kind, asset);
      if (f) return f;
    }
    return null;
  }

  filmTexture(a: FilmTextureArgs): SourceFrame | null {
    for (const e of extensions) {
      const f = e.filmTexture?.(this, a);
      if (f) return f;
    }
    return null;
  }

  pluginTexture(plugin: string, params: Record<string, unknown>, time: number): SourceFrame | null {
    for (const e of extensions) {
      const f = e.pluginTexture?.(this, plugin, params, time);
      if (f) return f;
    }
    return null;
  }

  /**
   * One clip on its own (the mixer's preview monitor): a composition of one layer that plays the
   * clip from `at`, without touching what the real composition plays.
   */
  previewTexture(compId: string, clipId: string, at: number): SourceFrame | null {
    const comp = this.findComposition(compId);
    if (!comp) return null;
    let clip: any;
    for (const d of comp.decks) for (const c of d.columns) for (const x of Object.values(c.clips)) if (x.id === clipId) clip = x;
    if (!clip) return null;
    const key = `preview:${compId}`;
    let v = this.comps.get(key);
    const def: Composition = {
      ...comp, id: key, layers: [{ id: '__preview', name: 'Preview', opacity: 1, blend: 'normal', side: '', bypass: false, solo: false, volume: 1, effects: [], transition: { type: 'cut', duration: 0 }, snap: 'off', autopilot: 'off', autopilotLoops: 1 }],
      decks: [{ id: 'p', name: 'p', columns: [{ id: 'p', name: 'p', clips: { __preview: clip } }] }], effects: [], opacity: 1, dashboard: comp.dashboard,
    };
    if (!v) {
      v = new CompositionView(def, this);
      this.comps.set(key, v);
    } else v.setDef(def);
    v.lastUsed = this.frame;
    v.extraParams = { '__preview.play': { clip: clipId, at, pos: 0, speed: clip.transport?.speed ?? 1, dir: clip.transport?.dir ?? 1 }, [`${key}.bpm`]: this.params()[`${compId}.bpm`] };
    const tex = v.render(this.frame, this.t);
    return { tex, flip: false, w: def.width, h: def.height };
  }

  /** Compositions known to this renderer (for interfaces). */
  views(): CompositionView[] {
    return [...this.comps.values()];
  }

  findComposition(id: string): Composition | undefined {
    return this.doc()?.compositions?.find((c) => c.id === id);
  }

  private sweep() {
    for (const [id, v] of this.comps) {
      if (this.frame - v.lastUsed > 600) {
        v.dispose();
        this.comps.delete(id);
      }
    }
    for (const [id, s] of this.scenes) {
      if (this.frame - s.used > 600) {
        s.view.dispose();
        s.target.dispose();
        this.scenes.delete(id);
      }
    }
    for (const e of extensions) e.sweep?.(this);
  }

  dispose() {
    for (const v of this.comps.values()) v.dispose();
    this.comps.clear();
    for (const s of this.scenes.values()) {
      s.view.dispose();
      s.target.dispose();
    }
    this.scenes.clear();
    for (const e of extensions) e.dispose?.(this);
  }
}
