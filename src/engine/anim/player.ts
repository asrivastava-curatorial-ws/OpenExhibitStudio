// Plays a vector animation: one playhead per movie clip, frame scripts in JavaScript (this.stop(),
// this.gotoAndPlay('intro'), exhibit.emit('done') …), buttons with Up/Over/Down/Hit frames,
// frame sounds and dynamic text. Used by the animation layer, mixer clips, the editor's Test
// window and exported HTML pages.

import type { AnimElement, AnimTimeline, Animation } from '../../shared/model';
import { IDENTITY, apply, invert, mul, type M } from './geom';
import { drawAnimation, hitElement, instanceFrame, type RenderEnv } from './render';
import { animCamera, currentLabel, evalTimeline, frameCount, graphicFrame, keyAt, resolveFrame, symbolOf } from './timeline';

type Instance = Extract<AnimElement, { kind: 'instance' }>;

export interface PlayerHost {
  image(asset: string): CanvasImageSource | null;
  vars?(): Record<string, unknown>;
  text?(s: string): string;
  sound?(asset: string): void;
  /** Frame scripts talking to the exhibit. */
  emit?(name: string, value: unknown): void;
  set?(name: string, value: unknown): void;
  act?(actions: unknown[]): void;
  /** Whether this copy of the animation may talk to the exhibit (one window does). */
  talks?(): boolean;
  trace?(text: string): void;
  error?(text: string): void;
  /** ActionScript: a URL or asset name as something the page can load (an exhibit asset, a web address), or null. */
  resolve?(url: string): string | null;
  /** ActionScript navigateToURL (only where opening pages is allowed). */
  open?(url: string, target: string): void;
}

export interface PlayerOptions {
  scripts?: boolean;
  /** The main timeline starts over at the end (otherwise it stops on its last frame). */
  loop?: boolean;
  autoplay?: boolean;
}

class Clip {
  frame = 0;
  playing = true;
  entered = true;
  born = 0;
  seen = 0;
  /** Values scripts keep on the timeline (this.score = 3). */
  data: Record<string, unknown> = {};
  constructor(public tl: AnimTimeline, public path: string, public owner: Clip | null, public el: Instance | null) {}
  total(): number {
    return frameCount(this.tl);
  }
}

const NAMED_PROPS = ['x', 'y', 'alpha', 'visible', 'rotation', 'scaleX', 'scaleY', 'text'];

export class AnimPlayer {
  anim: Animation;
  root: Clip;
  private clips = new Map<string, Clip>();
  private tickNo = 0;
  private acc = 0;
  private started = false;
  private compiled = new Map<string, ((this: unknown, exhibit: unknown, trace: unknown) => unknown) | null>();
  private overrides = new Map<string, Record<string, unknown>>();
  private buttons = new Map<string, number>();
  private pressed: { path: string; el: Instance; owner: Clip } | null = null;
  private budget = 0;
  scripts: boolean;
  loop: boolean;
  /** Paused from outside (exhibit commands); scripts can still restart it. */
  paused = false;
  readonly env: RenderEnv;

  constructor(anim: Animation, public host: PlayerHost, opts: PlayerOptions = {}) {
    this.anim = anim;
    this.scripts = opts.scripts !== false;
    this.loop = opts.loop !== false;
    this.root = new Clip(anim.timeline, '', null, null);
    this.root.playing = opts.autoplay !== false;
    this.clips.set('', this.root);
    this.env = {
      image: (a) => host.image(a),
      vars: () => host.vars?.() ?? {},
      text: host.text ? (s) => host.text!(s) : undefined,
      clipFrame: (path, el, offset, total) => {
        const c = this.clips.get(path);
        return c ? Math.min(c.frame, total - 1) : graphicFrame(el, offset, total);
      },
      buttonState: (path) => this.buttons.get(path) ?? 0,
      override: (path) => this.overrides.get(path),
    };
  }

  get frame(): number {
    return this.root.frame;
  }

  get playing(): boolean {
    return this.root.playing && !this.paused;
  }

  /** The document changed (editing while it plays): keep playheads where they are. */
  setAnimation(anim: Animation) {
    if (anim === this.anim) return;
    this.anim = anim;
    this.compiled.clear();
    this.root.tl = anim.timeline;
    for (const [path, c] of this.clips) {
      if (!c.el) continue;
      const sym = symbolOf(anim, c.el.symbol);
      if (!sym || sym.kind !== 'movieclip') this.clips.delete(path);
      else c.tl = sym.timeline;
    }
    for (const c of this.clips.values()) c.frame = Math.min(c.frame, c.total() - 1);
    this.sync();
  }

  /** Advances by `dt` seconds of show time. */
  update(dt: number) {
    if (!this.started) this.start();
    if (this.paused) return;
    this.acc += Math.max(0, Math.min(1, dt));
    const step = 1 / Math.max(1, this.anim.fps || 24);
    let n = 0;
    while (this.acc >= step && n < 4) {
      this.acc -= step;
      this.tick();
      n++;
    }
    if (this.acc > step) this.acc = 0;
  }

  /** Runs the first frame's scripts (before anything is drawn). */
  start() {
    if (this.started) return;
    this.started = true;
    this.sync();
    this.runEntered();
  }

  /** One frame forward for every playing timeline. */
  tick() {
    if (!this.started) this.start();
    this.tickNo++;
    for (const c of this.clips.values()) {
      if (!c.playing || c.born === this.tickNo) continue;
      const total = c.total();
      let next = c.frame + 1;
      if (next >= total) {
        if (c === this.root && !this.loop) {
          c.playing = false;
          continue;
        }
        next = 0;
      }
      if (next !== c.frame) {
        c.frame = next;
        c.entered = true;
      }
    }
    this.sync();
    this.runEntered();
  }

  /** Time-driven playback (mixer clips): shows the frame for `seconds` since the start. */
  seekTime(seconds: number) {
    const fps = Math.max(1, this.anim.fps || 24);
    const want = Math.max(0, Math.floor(seconds * fps));
    if (want < this.tickNo || !this.started) this.reset();
    let n = 0;
    while (this.tickNo < want && n++ < 600) this.tick();
    if (this.tickNo < want) this.tickNo = want;
  }

  reset() {
    this.clips.clear();
    this.overrides.clear();
    this.buttons.clear();
    this.root = new Clip(this.anim.timeline, '', null, null);
    this.clips.set('', this.root);
    this.tickNo = 0;
    this.acc = 0;
    this.started = false;
    this.paused = false;
    this.start();
  }

  draw(ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, background = true) {
    if (!this.started) this.start();
    drawAnimation(ctx, this.anim, this.root.frame, this.env, { background });
  }

  // ------------------------------------------------------------ control

  play() {
    this.paused = false;
    this.root.playing = true;
  }

  pause() {
    this.paused = true;
  }

  goto(target: number | string, play: boolean) {
    this.paused = false;
    this.gotoClip(this.root, target, play);
    this.sync();
    this.runEntered();
  }

  private gotoClip(c: Clip, target: number | string, play: boolean) {
    const f = resolveFrame(c.tl, target);
    if (f < 0) {
      this.host.error?.(`No frame or label "${target}"`);
      c.playing = play;
      return;
    }
    const to = Math.min(f, c.total() - 1);
    if (to !== c.frame) {
      c.frame = to;
      c.entered = true;
    }
    c.playing = play;
  }

  // ------------------------------------------------------------ display tree

  /** Creates playheads for movie clips that came on stage and drops those that left. */
  private sync() {
    const stamp = ++this.budget;
    this.root.seen = stamp;
    const visit = (tl: AnimTimeline, frame: number, path: string, owner: Clip, depth: number) => {
      if (depth > 24) return;
      for (const lv of evalTimeline(tl, frame)) {
        if (lv.layer.kind === 'guide') continue;
        for (const it of lv.items) walk(it.el, it.offset, path, owner, depth);
      }
    };
    const walk = (el: AnimElement, offset: number, path: string, owner: Clip, depth: number) => {
      const here = `${path}/${el.id}`;
      if (el.kind === 'group') {
        for (const c of el.children) walk(c, offset, here, owner, depth + 1);
        return;
      }
      if (el.kind !== 'instance') return;
      const sym = symbolOf(this.anim, el.symbol);
      if (!sym) return;
      if (sym.kind === 'movieclip') {
        let c = this.clips.get(here);
        if (!c || c.el?.symbol !== el.symbol) {
          c = new Clip(sym.timeline, here, owner, el);
          c.born = this.tickNo;
          c.entered = true;
          this.clips.set(here, c);
        } else c.el = el;
        c.seen = stamp;
        visit(sym.timeline, c.frame, here, c, depth + 1);
      } else {
        const frame = instanceFrame(this.anim, el, offset, this.env, here);
        visit(sym.timeline, frame, here, owner, depth + 1);
      }
    };
    visit(this.root.tl, this.root.frame, '', this.root, 0);
    for (const [path, c] of this.clips) {
      if (c !== this.root && c.seen !== stamp) {
        this.clips.delete(path);
        for (const k of [...this.overrides.keys()]) if (k === path || k.startsWith(path + '/')) this.overrides.delete(k);
      }
    }
  }

  /** Sounds and scripts of frames just entered (gotos inside scripts are followed, up to a limit). */
  private runEntered() {
    for (let round = 0; round < 8; round++) {
      const list = [...this.clips.values()].filter((c) => c.entered);
      if (!list.length) return;
      for (const c of list) {
        c.entered = false;
        this.enterFrame(c);
      }
      this.sync();
    }
  }

  private enterFrame(c: Clip) {
    for (const layer of c.tl.layers) {
      const k = keyAt(layer, c.frame);
      if (!k || k.at !== c.frame) continue;
      if (k.sound) this.host.sound?.(k.sound);
      if (k.script && this.scripts) this.run(k.script, c, `${c === this.root ? 'Main timeline' : c.el?.name || 'movie clip'}, frame ${c.frame + 1}`);
    }
  }

  // ------------------------------------------------------------ scripts

  private compile(code: string) {
    if (this.compiled.has(code)) return this.compiled.get(code)!;
    let fn: any = null;
    try {
      fn = new Function('exhibit', 'trace', `"use strict";\n${code}`);
    } catch (e: any) {
      this.host.error?.(`Script does not compile: ${e?.message ?? e}`);
    }
    this.compiled.set(code, fn);
    return fn;
  }

  private run(code: string, c: Clip, where: string) {
    const fn = this.compile(code);
    if (!fn) return;
    try {
      fn.call(this.proxy(c), this.exhibitApi(), (...a: unknown[]) => this.host.trace?.(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')));
    } catch (e: any) {
      this.host.error?.(`${where}: ${e?.message ?? e}`);
    }
  }

  private exhibitApi() {
    const h = this.host;
    const may = () => h.talks?.() !== false;
    return {
      emit: (name: string, value: unknown = null) => may() && h.emit?.(String(name), value),
      set: (name: string, value: unknown) => may() && h.set?.(String(name), value),
      get: (name: string) => h.vars?.()[name],
      goto: (scene: string) => may() && h.act?.([{ type: 'goto', scene }]),
      act: (actions: unknown[]) => may() && h.act?.(actions),
      sound: (asset: string) => h.sound?.(asset),
      get vars() {
        return { ...(h.vars?.() ?? {}) };
      },
    };
  }

  /** `this` inside scripts: a timeline with Flash-style methods, named children and kept values. */
  private proxy(c: Clip): any {
    const self = this;
    const api: Record<string, unknown> = {
      stop: () => {
        c.playing = false;
      },
      play: () => {
        c.playing = true;
        if (c === self.root) self.paused = false;
      },
      gotoAndPlay: (f: number | string) => self.gotoClip(c, f, true),
      gotoAndStop: (f: number | string) => self.gotoClip(c, f, false),
      nextFrame: () => self.gotoClip(c, Math.min(c.frame + 2, c.total()), false),
      prevFrame: () => self.gotoClip(c, Math.max(1, c.frame), false),
    };
    return new Proxy(api, {
      get(t, prop) {
        if (typeof prop !== 'string') return undefined;
        if (prop in t) return t[prop];
        switch (prop) {
          case 'currentFrame': return c.frame + 1;
          case 'totalFrames': return c.total();
          case 'currentLabel': return currentLabel(c.tl, c.frame);
          case 'isPlaying': return c.playing;
          case 'parent': return c.owner ? self.proxy(c.owner) : undefined;
          case 'root': return self.proxy(self.root);
          case 'name': return c.el?.name ?? '';
        }
        if (NAMED_PROPS.includes(prop) && c.el) return self.readProp(c.path, c.el, prop);
        const child = self.findNamed(c, prop);
        if (child) return child;
        return c.data[prop];
      },
      set(_t, prop, value) {
        if (typeof prop !== 'string') return false;
        if (NAMED_PROPS.includes(prop) && c.el) {
          self.writeProp(c.path, prop, value);
          return true;
        }
        c.data[prop] = value;
        return true;
      },
    });
  }

  /** A named element on a timeline's current frame: movie clips get their timeline, others their properties. */
  private findNamed(c: Clip, name: string): unknown {
    let found: { el: AnimElement; path: string } | null = null;
    const look = (tl: AnimTimeline, frame: number, path: string, depth: number) => {
      if (found || depth > 8) return;
      for (const lv of evalTimeline(tl, frame)) {
        for (const it of lv.items) {
          const el = it.el;
          const here = `${path}/${el.id}`;
          if ((el as any).name === name) {
            found = { el, path: here };
            return;
          }
          if (el.kind === 'group') {
            for (const ch of el.children) {
              if ((ch as any).name === name) {
                found = { el: ch, path: `${here}/${ch.id}` };
                return;
              }
            }
          }
          // Names inside graphic symbols belong to this timeline too.
          if (el.kind === 'instance') {
            const sym = symbolOf(this.anim, el.symbol);
            if (sym?.kind === 'graphic') look(sym.timeline, instanceFrame(this.anim, el, it.offset, this.env, here), here, depth + 1);
          }
        }
      }
    };
    look(c.tl, c.frame, c.path, 0);
    if (!found) return undefined;
    const f = found as { el: AnimElement; path: string };
    const clip = this.clips.get(f.path);
    if (clip) return this.proxy(clip);
    const self = this;
    return new Proxy({} as Record<string, unknown>, {
      get(_t, prop) {
        if (typeof prop !== 'string') return undefined;
        if (prop === 'name') return (f.el as any).name;
        return self.readProp(f.path, f.el, prop);
      },
      set(_t, prop, value) {
        if (typeof prop !== 'string') return false;
        self.writeProp(f.path, prop, value);
        return true;
      },
    });
  }

  private readProp(path: string, el: AnimElement, prop: string): unknown {
    const o = this.overrides.get(path);
    if (o && prop in o) return o[prop];
    const m: M = (el as any).matrix ?? IDENTITY;
    switch (prop) {
      case 'x': return m[4];
      case 'y': return m[5];
      case 'rotation': return (Math.atan2(m[1], m[0]) * 180) / Math.PI;
      case 'scaleX': return Math.hypot(m[0], m[1]);
      case 'scaleY': return Math.hypot(m[2], m[3]);
      case 'alpha': return el.kind === 'instance' ? el.alpha ?? 1 : 1;
      case 'visible': return true;
      case 'text': return el.kind === 'text' ? el.text : undefined;
    }
    return undefined;
  }

  private writeProp(path: string, prop: string, value: unknown) {
    const o = this.overrides.get(path) ?? {};
    o[prop] = prop === 'visible' ? !!value : prop === 'text' ? String(value) : Number(value);
    this.overrides.set(path, o);
  }

  // ------------------------------------------------------------ buttons

  /** The top-most button under a point of the animation (null when none). */
  buttonAt(vx: number, vy: number): { path: string; el: Instance; owner: Clip } | null {
    // A camera layer: the view's point back on the stage.
    const cam = animCamera(this.anim, this.root.frame);
    const [x, y] = cam === IDENTITY ? [vx, vy] : apply(invert(cam), vx, vy);
    let found: { path: string; el: Instance; owner: Clip } | null = null;
    const visit = (tl: AnimTimeline, frame: number, m: M, path: string, owner: Clip, depth: number): boolean => {
      if (depth > 16) return false;
      const layers = evalTimeline(tl, frame);
      for (const lv of layers) {
        if (lv.layer.kind === 'guide') continue;
        // A layer attached to the camera sits still in the view.
        const mm = depth === 0 && lv.layer.attached && cam !== IDENTITY ? mul(invert(cam), m) : m;
        for (let i = lv.items.length - 1; i >= 0; i--) {
          const it = lv.items[i];
          if (check(it.el, it.offset, mm, path, owner, depth)) return true;
        }
      }
      return false;
    };
    const check = (el: AnimElement, offset: number, m: M, path: string, owner: Clip, depth: number): boolean => {
      const here = `${path}/${el.id}`;
      const o = this.overrides.get(here);
      if (o?.visible === false) return false;
      if (el.kind === 'group') {
        const mm = mul(m, el.matrix);
        for (let i = el.children.length - 1; i >= 0; i--) if (check(el.children[i], offset, mm, here, owner, depth + 1)) return true;
        return false;
      }
      if (el.kind !== 'instance') return false;
      const sym = symbolOf(this.anim, el.symbol);
      if (!sym) return false;
      if (sym.kind === 'button') {
        if (hitElement(this.anim, el, offset, m, x, y, this.env, 0, path, 0, true)) {
          found = { path: here, el, owner };
          return true;
        }
        return false;
      }
      const clip = this.clips.get(here);
      const frame = clip ? clip.frame : instanceFrame(this.anim, el, offset, this.env, here);
      return visit(sym.timeline, frame, mul(m, el.matrix), here, clip ?? owner, depth + 1);
    };
    visit(this.root.tl, this.root.frame, IDENTITY, '', this.root, 0);
    return found;
  }

  /** Pointer in animation pixels. Returns true when a button took it. */
  pointer(type: 'down' | 'move' | 'up' | 'cancel', x: number, y: number): boolean {
    const hit = this.buttonAt(x, y);
    if (type === 'move') {
      this.buttons.clear();
      if (this.pressed) this.buttons.set(this.pressed.path, hit?.path === this.pressed.path ? 2 : 1);
      else if (hit) this.buttons.set(hit.path, 1);
      return !!hit;
    }
    if (type === 'down') {
      this.pressed = hit;
      this.buttons.clear();
      if (hit) this.buttons.set(hit.path, 2);
      return !!hit;
    }
    const was = this.pressed;
    this.pressed = null;
    this.buttons.clear();
    if (type === 'up' && was && hit && hit.path === was.path) {
      if (hit.el.onRelease && this.scripts) {
        this.run(hit.el.onRelease, was.owner, `Button ${hit.el.name || ''}`.trim());
        this.sync();
        this.runEntered();
      }
      return true;
    }
    return !!was;
  }
}
