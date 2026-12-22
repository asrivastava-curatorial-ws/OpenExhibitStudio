// Plays an animation whose scripts are ActionScript 3: compiles its classes and frame scripts,
// builds the stage and the main timeline (the document class), and runs Flash's frame cycle
// (playheads move, enterFrame, frame scripts, exitFrame) with timers, tweens, mouse, touch and
// keyboard events. Uncaught errors name the ActionScript file (or frame) and line they came from.
// It has the same outside as the JavaScript player, so layers, the editor's Test and exported
// pages use either.

import type { AnimSymbol, AnimTimeline, Animation } from '../../shared/model';
import type { RenderEnv } from '../anim/render';
import { animCamera } from '../anim/timeline';
import { IDENTITY, apply, invert } from '../anim/geom';
import type { PlayerHost, PlayerOptions } from '../anim/player';
import { compileAnimation, describeError } from './project';
import type { Compiled } from './compiler';
import { AS3Object, HELPERS, asErr, withCtx, DEFS, GLOBALS, type AS3Context } from './runtime/core';
import { Event, KeyboardEvent, MouseEvent, TouchEvent } from './runtime/events';
import { DisplayObject, InteractiveObject, MovieClip, SimpleButton, Sprite, Stage, targetAt, BITMAPS } from './runtime/display';
import { TextField } from './runtime/text';
import { Multitouch } from './runtime/services';
import { runningTweens } from './runtime/transitions';
import type { DrawState } from './runtime/draw';
import './runtime/index';

type G = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

const CODES: Record<string, number> = {
  Backspace: 8, Tab: 9, Enter: 13, NumpadEnter: 13, ShiftLeft: 16, ShiftRight: 16, ControlLeft: 17, ControlRight: 17, AltLeft: 18, AltRight: 18,
  Pause: 19, CapsLock: 20, Escape: 27, Space: 32, PageUp: 33, PageDown: 34, End: 35, Home: 36, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40,
  Insert: 45, Delete: 46, Semicolon: 186, Equal: 187, Comma: 188, Minus: 189, Period: 190, Slash: 191, Backquote: 192, BracketLeft: 219, Backslash: 220,
  BracketRight: 221, Quote: 222, NumpadMultiply: 106, NumpadAdd: 107, NumpadSubtract: 109, NumpadDecimal: 110, NumpadDivide: 111, MetaLeft: 15, MetaRight: 15,
};

/** Flash key code of a browser key. */
export function keyCodeOf(code: string, key: string): number {
  if (CODES[code] !== undefined) return CODES[code];
  let m = /^Key([A-Z])$/.exec(code);
  if (m) return m[1].charCodeAt(0);
  m = /^Digit(\d)$/.exec(code);
  if (m) return 48 + Number(m[1]);
  m = /^Numpad(\d)$/.exec(code);
  if (m) return 96 + Number(m[1]);
  m = /^F(\d{1,2})$/.exec(code);
  if (m) return 111 + Number(m[1]);
  if (key.length === 1) return key.toUpperCase().charCodeAt(0);
  return 0;
}

export interface KeyInput {
  key: string;
  code: string;
  shift: boolean;
  ctrl: boolean;
  alt: boolean;
  location?: number;
}

let movies = 0;
let lineOffset: number | null = null;

/** Lines that `new Function` adds before the body (so stack lines can be mapped back). */
function functionHeaderLines(): number {
  if (lineOffset !== null) return lineOffset;
  try {
    new Function('throw new Error("probe")\n//# sourceURL=as3-probe.js')();
  } catch (e) {
    const m = /as3-probe\.js:(\d+)/.exec(String((e as Error).stack ?? ''));
    lineOffset = m ? Number(m[1]) - 1 : 2;
  }
  return lineOffset ?? 2;
}

export class AS3Player implements AS3Context {
  anim: Animation;
  host: PlayerHost;
  env: RenderEnv;
  compiled: Compiled;
  stage!: Stage;
  root: any = null;
  time = 0;
  frameNo = 0;
  frameRate: number;
  loop: boolean;
  scripts = true;
  paused = false;
  autoplay: boolean;
  focus: any = null;
  mouse = { x: 0, y: 0, down: false };
  callbacks = new Map<string, Function>();
  storageKey: string;
  volume = 1;
  sounds = new Set<{ stop(): void }>();
  classes = new Map<string, Function>();
  dragging: AS3Context['dragging'] = null;
  cursor = '';
  /** Compile errors (and the first uncaught runtime errors) as lines for an output panel. */
  messages: string[] = [];
  exhibit: Record<string, any>;

  private started = false;
  private acc = 0;
  private module: { classes: Record<string, Function>; timelines: Record<string, any> } | null = null;
  private linkage = new Map<Function, AnimSymbol>();
  private symbolClass = new Map<string, Function>();
  private pending: { cls: Function; id: string; tl: AnimTimeline; symbol: string | null; kind: string }[] = [];
  private queue: MovieClip[] = [];
  private broadcasters = new Map<string, Set<any>>();
  private timers = new Set<{ next: number; fire(): void }>();
  private over: InteractiveObject | null = null;
  private pressed: InteractiveObject | null = null;
  private lastClick: { target: any; at: number } | null = null;
  private source = '';
  private errorsShown = 0;
  private runId = ++movies;

  constructor(anim: Animation, host: PlayerHost, opts: PlayerOptions = {}) {
    this.anim = anim;
    this.host = host;
    this.loop = opts.loop !== false;
    this.autoplay = opts.autoplay !== false;
    this.frameRate = Math.max(1, anim.fps || 24);
    this.storageKey = `oex-as3:${anim.id}`;
    this.env = { image: (a) => (a.startsWith('bmd:') ? (BITMAPS.get(a)?.deref()?._source() ?? null) : host.image(a)), vars: () => host.vars?.() ?? {}, text: host.text ? (s) => host.text!(s) : undefined };
    this.compiled = compileAnimation(anim);
    const may = () => host.talks?.() !== false;
    this.exhibit = {
      emit: (name: unknown, value: unknown = null) => (may() ? host.emit?.(String(name), value) : undefined),
      set: (name: unknown, value: unknown) => (may() ? host.set?.(String(name), value) : undefined),
      get: (name: unknown) => host.vars?.()[String(name)],
      goto: (scene: unknown) => (may() ? host.act?.([{ type: 'goto', scene: String(scene) }]) : undefined),
      act: (actions: unknown) => (may() ? host.act?.(Array.isArray(actions) ? actions : [actions]) : undefined),
      sound: (asset: unknown) => host.sound?.(String(asset)),
      get vars() {
        return { ...(host.vars?.() ?? {}) };
      },
    };
    for (const e of this.compiled.errors) this.messages.push(describeError(e));
    if (this.compiled.errors.some((e) => !e.warning)) for (const e of this.compiled.errors.filter((x) => !x.warning)) host.error?.(describeError(e));
  }

  /** Whether the code compiled (with errors the timeline plays without scripts). */
  get ok(): boolean {
    return !!this.compiled.code;
  }

  get frame(): number {
    return this.root?._frame ?? 0;
  }

  get playing(): boolean {
    return !!this.root?._playing && !this.paused;
  }

  // ------------------------------------------------------------ AS3Context

  trace(text: string) {
    this.host.trace?.(text);
  }

  error(e: unknown, where = '') {
    const err = asErr(e) as any;
    const text = String(err?.message ?? err);
    const name = err?.name && err.name !== 'Error' ? `${err.name}: ` : '';
    const loc = this.locate(err?.stack ?? (err as any)?.$$native?.stack ?? '');
    const line = `${name}${text}${loc ? ` (${loc})` : where ? ` (in ${where})` : ''}`;
    if (this.errorsShown++ < 50) {
      this.messages.push(line);
      this.host.error?.(line);
    }
  }

  /** "Enemy.as, line 12" for the first stack line in the movie's code. */
  private locate(stack: string): string {
    const re = new RegExp(`as3-movie-${this.runId}\\.js:(\\d+)`, 'g');
    const m = re.exec(stack);
    if (!m) return '';
    const n = Number(m[1]) - functionHeaderLines();
    const at = this.compiled.lines[n - 1];
    if (!at) return '';
    return at.file ? `${at.file}, line ${at.line}` : `${at.timeline}, layer ${at.layer}, frame ${(at.frame ?? 0) + 1}, line ${at.line}`;
  }

  classForSymbol(sym: { id: string }): Function | null {
    return this.symbolClass.get(sym.id) ?? null;
  }

  pushTimeline(t: { cls: Function; id: string; tl: AnimTimeline; symbol: string | null; kind: string }) {
    this.pending.push(t);
  }

  dropTimeline(cls: Function) {
    const top = this.pending[this.pending.length - 1];
    if (top && top.cls === cls) this.pending.pop();
  }

  timelineFor(cls: Function) {
    const top = this.pending[this.pending.length - 1];
    if (top && top.cls === cls) {
      this.pending.pop();
      return top;
    }
    for (let c: any = cls; c && c !== AS3Object; c = Object.getPrototypeOf(c)) {
      const sym = this.linkage.get(c);
      if (sym) return { id: sym.id, tl: sym.timeline, symbol: sym.id, kind: sym.kind };
    }
    return null;
  }

  scriptsFor(id: string) {
    return this.module?.timelines[id] ?? null;
  }

  queueScript(clip: any) {
    this.queue.push(clip);
  }

  addBroadcast(obj: any, type: string) {
    let s = this.broadcasters.get(type);
    if (!s) this.broadcasters.set(type, (s = new Set()));
    s.add(obj);
  }

  removeBroadcast(obj: any, type: string) {
    this.broadcasters.get(type)?.delete(obj);
  }

  addTimer(t: { next: number; fire(): void }) {
    this.timers.add(t);
  }

  removeTimer(t: unknown) {
    this.timers.delete(t as any);
  }

  resolveUrl(url: string): string | null {
    if (!url) return null;
    const r = this.host.resolve?.(url);
    if (r) return r;
    if (/^(https?:|data:|blob:)/i.test(url)) return url;
    return null;
  }

  setFocus(o: any) {
    if (this.focus === o) return;
    const prev = this.focus;
    this.focus = o;
    const FE = DEFS.get('flash.events.FocusEvent') as any;
    if (prev) prev.dispatchEvent(new FE('focusOut', true, false, o));
    if (o) o.dispatchEvent(new FE('focusIn', true, false, prev));
  }

  setFrameRate(n: number) {
    if (n > 0 && Number.isFinite(n)) this.frameRate = Math.min(120, n);
  }

  setCursor(c: string) {
    this.cursor = c;
  }

  open(url: string, target: string) {
    this.host.open?.(url, target);
  }

  sound(asset: string) {
    this.host.sound?.(asset);
  }

  run<T>(fn: () => T, where = ''): T | undefined {
    return withCtx(this, () => {
      let out: T | undefined;
      try {
        out = fn();
      } catch (e) {
        this.error(e, where);
      }
      this.flushScripts();
      return out;
    });
  }

  // ------------------------------------------------------------ starting

  start() {
    if (this.started) return;
    this.started = true;
    withCtx(this, () => {
      this.stage = new Stage(this.anim.width, this.anim.height, parseInt((this.anim.background || '#ffffff').replace('#', '').slice(0, 6), 16) >>> 0);
      if (this.compiled.code) {
        try {
          const make = new Function('$$rt', `${this.compiled.code}\n//# sourceURL=as3-movie-${this.runId}.js`);
          this.source = this.compiled.code;
          this.module = make({ helpers: HELPERS, defs: Object.fromEntries(DEFS), globals: Object.fromEntries(GLOBALS), AS3Object });
        } catch (e) {
          this.module = null;
          this.error(e, 'setting up the classes');
        }
      }
      // Symbols exported for ActionScript: their classes.
      if (this.module) {
        for (const s of this.anim.library) {
          const name = s.linkage?.trim();
          if (!name) continue;
          const cls = this.module.classes[name];
          if (cls) {
            this.linkage.set(cls, s);
            this.symbolClass.set(s.id, cls);
          }
        }
      }
      const doc = this.anim.docClass?.trim() && this.module ? (this.module.classes[this.anim.docClass.trim()] as any) : null;
      const Root: any = doc ?? MovieClip;
      this.pushTimeline({ cls: Root, id: 'main', tl: this.anim.timeline, symbol: null, kind: 'main' });
      try {
        this.root = new Root();
      } catch (e) {
        this.error(e, 'the document class');
        this.root = null;
      } finally {
        this.dropTimeline(Root);
      }
      if (!this.root) {
        this.pushTimeline({ cls: MovieClip, id: 'main', tl: this.anim.timeline, symbol: null, kind: 'main' });
        this.root = new MovieClip();
        this.dropTimeline(MovieClip);
      }
      if (!this.root._parent) this.stage.addChildAt(this.root, 0);
      if (!this.autoplay) this.root._playing = false;
      this.flushScripts();
    });
  }

  // ------------------------------------------------------------ time

  /** Advances by `dt` seconds of show time. */
  update(dt: number) {
    if (!this.started) this.start();
    if (this.paused) return;
    const d = Math.max(0, Math.min(1, dt));
    this.acc += d;
    const step = 1 / this.frameRate;
    let n = 0;
    while (this.acc >= step && n < 4) {
      this.acc -= step;
      this.time += step;
      this.fireTimers();
      this.tick();
      n++;
    }
    if (this.acc > step) this.acc = 0;
  }

  private fireTimers() {
    let guard = 0;
    for (;;) {
      let next: { next: number; fire(): void } | null = null;
      for (const t of this.timers) if (t.next <= this.time && (!next || t.next < next.next)) next = t;
      if (!next || guard++ > 200) return;
      const t = next;
      this.run(() => t.fire(), 'a timer');
      if (this.timers.has(t) && t.next <= this.time - 1) t.next = this.time;
    }
  }

  /** One frame: playheads move, enterFrame, tweens, frame scripts, exitFrame. */
  tick() {
    if (!this.started) this.start();
    withCtx(this, () => {
      this.frameNo++;
      const clips: MovieClip[] = [];
      const walk = (o: DisplayObject) => {
        if (o instanceof MovieClip) clips.push(o);
        if (o instanceof SimpleButton) {
          const s = o._current();
          if (s) walk(s);
        }
        if ((o as any)._children) for (const k of (o as any)._children) walk(k);
      };
      walk(this.stage);
      for (const mc of clips) {
        if (mc._bornTick === this.frameNo) continue;
        try {
          mc._advance(mc === this.root ? this.loop : true);
        } catch (e) {
          this.error(e, 'placing a frame');
        }
      }
      this.broadcast(Event.ENTER_FRAME);
      for (const t of [...runningTweens]) {
        if ((t as any)._c !== this) continue;
        try {
          t._step(this);
        } catch (e) {
          this.error(e, 'a tween');
        }
      }
      this.broadcast(Event.FRAME_CONSTRUCTED);
      this.flushScripts();
      this.broadcast(Event.EXIT_FRAME);
      if ((this.stage as any)._invalid) {
        (this.stage as any)._invalid = false;
        this.broadcast(Event.RENDER);
      }
      for (const mc of clips) mc._bornTick = -1;
    });
  }

  private broadcast(type: string) {
    const set = this.broadcasters.get(type);
    if (!set?.size) return;
    for (const o of [...set]) {
      try {
        o.dispatchEvent(new Event(type));
      } catch (e) {
        this.error(e, type);
      }
    }
  }

  /** Frame scripts waiting to run (gotos inside scripts add more). */
  flushScripts() {
    let n = 0;
    while (this.queue.length && n++ < 2000) {
      const clip = this.queue.shift()!;
      withCtx(this, () => clip._runScripts());
    }
    if (this.queue.length) {
      this.queue = [];
      this.error(new Error('Too many frame scripts ran in one frame (a goto loop?)'), 'frame scripts');
    }
  }

  /** Time-driven playback (mixer clips use the JavaScript player; this keeps the same outside). */
  seekTime(seconds: number) {
    const want = Math.floor(seconds * this.frameRate);
    if (want < this.frameNo || !this.started) this.reset();
    let n = 0;
    while (this.frameNo < want && n++ < 600) {
      this.time += 1 / this.frameRate;
      this.fireTimers();
      this.tick();
    }
  }

  // ------------------------------------------------------------ control from outside

  play() {
    this.paused = false;
    if (this.root) this.root._playing = true;
  }

  pause() {
    this.paused = true;
  }

  goto(target: number | string, play: boolean) {
    if (!this.started) this.start();
    this.paused = false;
    this.run(() => (play ? this.root?.gotoAndPlay(target) : this.root?.gotoAndStop(target)), 'goto');
  }

  reset() {
    this.dispose();
    this.started = false;
    this.paused = false;
    this.time = 0;
    this.frameNo = 0;
    this.acc = 0;
    this.focus = null;
    this.over = this.pressed = null;
    this.dragging = null;
    this.queue = [];
    this.broadcasters.clear();
    this.timers.clear();
    this.linkage.clear();
    this.symbolClass.clear();
    this.classes.clear();
    this.callbacks.clear();
    this.root = null;
    this.module = null;
    this.errorsShown = 0;
    this.runId = ++movies;
    this.start();
  }

  setAnimation(anim: Animation) {
    if (anim === this.anim) return;
    this.anim = anim;
    this.frameRate = Math.max(1, anim.fps || 24);
    this.compiled = compileAnimation(anim);
    this.messages = this.compiled.errors.map((e) => describeError(e));
    this.reset();
  }

  /** Stops its sounds and timers (the layer or page is going away). */
  dispose() {
    for (const s of [...this.sounds]) s.stop();
    this.sounds.clear();
    for (const t of [...runningTweens]) if ((t as any)._c === this) runningTweens.delete(t);
  }

  /** Calls a function the movie gave ExternalInterface.addCallback. */
  call(name: string, ...args: unknown[]): unknown {
    const fn = this.callbacks.get(name);
    return fn ? this.run(() => fn(...args), name) : undefined;
  }

  // ------------------------------------------------------------ drawing

  draw(g: G, background = true) {
    if (!this.started) this.start();
    if (background) {
      g.fillStyle = `#${(this.stage._color >>> 0).toString(16).padStart(6, '0').slice(-6)}`;
      g.fillRect(0, 0, this.anim.width, this.anim.height);
    }
    // A camera layer on the main timeline pans, zooms and turns the stage.
    const cam = animCamera(this.anim, this.frame);
    this.stage._cam = cam === IDENTITY ? null : cam;
    g.save();
    if (cam !== IDENTITY) g.transform(cam[0], cam[1], cam[2], cam[3], cam[4], cam[5]);
    const tf = g.getTransform();
    const st: DrawState = { env: this.env, anim: this.anim, depth: 0, stageTf: tf, scale: Math.sqrt(Math.abs(tf.a * tf.d - tf.b * tf.c)) || 1, now: performance.now() / 1000, focus: this.focus, camInv: cam === IDENTITY ? undefined : invert(cam) };
    withCtx(this, () => {
      try {
        this.stage._draw(g, st);
      } catch (e) {
        this.error(e, 'drawing');
      }
    });
    g.restore();
  }

  /** A point of the view (the movie's pixels) on the stage (they differ under a camera). */
  private toStage(x: number, y: number): [number, number] {
    const cam = animCamera(this.anim, this.frame);
    this.stage._cam = cam === IDENTITY ? null : cam;
    return cam === IDENTITY ? [x, y] : apply(invert(cam), x, y);
  }

  // ------------------------------------------------------------ input

  /** The interactive object under a point (for layers that let clicks through elsewhere). */
  buttonAt(vx: number, vy: number): unknown {
    if (!this.started) return null;
    const [x, y] = this.toStage(vx, vy);
    return withCtx(this, () => targetAt(this.stage, x, y));
  }

  /** Pointer in stage pixels. Returns true when something in the movie took it. */
  pointer(type: 'down' | 'move' | 'up' | 'cancel', vx: number, vy: number, opts: { id?: number; touch?: boolean; shift?: boolean; ctrl?: boolean; alt?: boolean } = {}): boolean {
    if (!this.started) this.start();
    const [x, y] = this.toStage(vx, vy);
    let took = false;
    this.run(() => {
      this.mouse.x = x;
      this.mouse.y = y;
      const target = targetAt(this.stage, x, y);
      const t: InteractiveObject = target ?? this.stage;
      took = !!target;
      const mk = (name: string, on: InteractiveObject, bubbles = true, related: unknown = null) => {
        const [lx, ly] = on._fromStage(x, y);
        const e = new MouseEvent(name, bubbles, false, lx, ly, related, !!opts.ctrl, !!opts.alt, !!opts.shift, this.mouse.down);
        e._stageX = x;
        e._stageY = y;
        return e;
      };
      const touch = opts.touch && Multitouch.inputMode === 'touchPoint';
      const mkTouch = (name: string, on: InteractiveObject) => {
        const [lx, ly] = on._fromStage(x, y);
        const e = new TouchEvent(name, true, false, opts.id ?? 0, true, lx, ly);
        e._stageX = x;
        e._stageY = y;
        return e;
      };
      if (type === 'move') {
        if (this.dragging) this.drag(x, y);
        if (t !== this.over) this.rollover(t, mk);
        t.dispatchEvent(mk(MouseEvent.MOUSE_MOVE, t));
        if (touch) t.dispatchEvent(mkTouch(TouchEvent.TOUCH_MOVE, t));
      } else if (type === 'down') {
        this.mouse.down = true;
        if (t !== this.over) this.rollover(t, mk);
        this.pressed = t;
        if (t instanceof TextField && t._type === 'input') {
          this.setFocus(t);
          const [lx, ly] = t._fromStage(x, y);
          t._caret = t._selBegin = t._selEnd = t.indexAt(lx, ly);
        } else if (this.focus instanceof TextField) this.setFocus(null);
        if (touch) t.dispatchEvent(mkTouch(TouchEvent.TOUCH_BEGIN, t));
        t.dispatchEvent(mk(MouseEvent.MOUSE_DOWN, t));
      } else {
        this.mouse.down = false;
        const was = this.pressed;
        this.pressed = null;
        if (type === 'up') {
          if (touch) t.dispatchEvent(mkTouch(TouchEvent.TOUCH_END, t));
          t.dispatchEvent(mk(MouseEvent.MOUSE_UP, t));
          if (was && was === t) {
            if (touch) t.dispatchEvent(mkTouch(TouchEvent.TOUCH_TAP, t));
            t.dispatchEvent(mk(MouseEvent.CLICK, t));
            const now = this.time;
            if (this.lastClick && this.lastClick.target === t && now - this.lastClick.at < 0.45 && (t as any)._doubleClick) {
              t.dispatchEvent(mk(MouseEvent.DOUBLE_CLICK, t));
              this.lastClick = null;
            } else this.lastClick = { target: t, at: now };
          } else if (was) was.dispatchEvent(mk(MouseEvent.RELEASE_OUTSIDE, was));
        }
        if (opts.touch) this.rollover(this.stage, mk);
      }
      this.buttonStates(t);
      this.cursor = this.cursorFor(t);
    }, 'mouse');
    return took;
  }

  wheel(delta: number) {
    this.run(() => {
      const t = targetAt(this.stage, this.mouse.x, this.mouse.y) ?? this.stage;
      const [lx, ly] = t._fromStage(this.mouse.x, this.mouse.y);
      const e = new MouseEvent(MouseEvent.MOUSE_WHEEL, true, false, lx, ly, null, false, false, false, this.mouse.down, Math.round(-delta / 40) || (delta > 0 ? -1 : 1));
      t.dispatchEvent(e);
      if (t instanceof TextField) t.scrollV += e.delta > 0 ? -1 : 1;
    }, 'mouse wheel');
  }

  private rollover(t: InteractiveObject, mk: (name: string, on: InteractiveObject, bubbles?: boolean, related?: unknown) => MouseEvent) {
    const old = this.over;
    this.over = t;
    const chain = (o: DisplayObject | null) => {
      const out: DisplayObject[] = [];
      for (let p = o; p; p = p._parent) out.push(p);
      return out;
    };
    const oldChain = chain(old), newChain = chain(t);
    if (old && old !== t && old.stage) old.dispatchEvent(mk(MouseEvent.MOUSE_OUT, old, true, t));
    for (const o of oldChain) if (!newChain.includes(o) && o instanceof InteractiveObject && o.stage) o.dispatchEvent(mk(MouseEvent.ROLL_OUT, o, false, t));
    for (const o of [...newChain].reverse()) if (!oldChain.includes(o) && o instanceof InteractiveObject) o.dispatchEvent(mk(MouseEvent.ROLL_OVER, o, false, old));
    if (t !== old) t.dispatchEvent(mk(MouseEvent.MOUSE_OVER, t, true, old));
  }

  private buttonStates(t: InteractiveObject) {
    const under = new Set<DisplayObject>();
    for (let p: DisplayObject | null = t; p; p = p._parent) under.add(p);
    const walk = (o: DisplayObject) => {
      if (o instanceof SimpleButton) o._state = under.has(o) && o._enabled ? (this.pressed === o ? 2 : 1) : 0;
      if ((o as any)._children) for (const k of (o as any)._children) walk(k);
    };
    walk(this.stage);
  }

  private cursorFor(t: InteractiveObject): string {
    if (this.cursor === 'none') return 'none';
    for (let p: DisplayObject | null = t; p; p = p._parent) {
      if (p instanceof SimpleButton && p._enabled && p._handCursor) return 'pointer';
      if (p instanceof Sprite && p._buttonMode && p._handCursor) return 'pointer';
      if (p instanceof TextField && (p._type === 'input' || p._selectable)) return p._type === 'input' ? 'text' : '';
    }
    return '';
  }

  private drag(x: number, y: number) {
    const d = this.dragging!;
    const o = d.obj as DisplayObject;
    const [px, py] = o._parent ? o._parent._fromStage(x, y) : [x, y];
    let nx = px + d.dx, ny = py + d.dy;
    if (d.bounds) {
      nx = Math.max(d.bounds.x, Math.min(d.bounds.x + d.bounds.width, nx));
      ny = Math.max(d.bounds.y, Math.min(d.bounds.y + d.bounds.height, ny));
    }
    o.x = nx;
    o.y = ny;
  }

  /** A key went down or up (from the window or the canvas). Returns true when an input text field used it. */
  key(type: 'down' | 'up', k: KeyInput): boolean {
    if (!this.started) this.start();
    let used = false;
    this.run(() => {
      const keyCode = keyCodeOf(k.code, k.key);
      const charCode = k.key.length === 1 ? k.key.charCodeAt(0) : ({ Enter: 13, Backspace: 8, Tab: 9, Escape: 27, Delete: 127 } as Record<string, number>)[k.key] ?? 0;
      const target: any = this.focus && this.focus.stage ? this.focus : this.stage;
      const e = new KeyboardEvent(type === 'down' ? KeyboardEvent.KEY_DOWN : KeyboardEvent.KEY_UP, true, true, charCode, keyCode, k.location ?? 0, k.ctrl, k.alt, k.shift);
      target.dispatchEvent(e);
      if (type === 'down' && target instanceof TextField && !e.isDefaultPrevented()) used = target._key({ key: k.key, ctrl: k.ctrl, shift: k.shift });
    }, 'keyboard');
    return used;
  }
}

/** A text field has the focus and takes typing (the page should not use those keys itself). */
export function typing(p: AS3Player): boolean {
  return p.focus instanceof TextField && p.focus._type === 'input';
}

void InteractiveObject;
