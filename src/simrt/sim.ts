// The page of a running simulation inside its sandbox, and the `sim` object its pack receives: title bar,
// stage (canvases, cards, status line, toasts, sheets), side panel and dock; the frame loop, files, a small
// store, sounds, guided experiments, three.js and — in OpenExhibit — a bridge to the exhibit's variables.

import { h, clear } from './lib/index';
import { look } from './lib/schematic';
import { markdownBlock, setMarkdownDefaults } from './md';
import { Kit } from './ui';
import { Guide, type GuideDef } from './guide';
import { makeThreeKit, type ThreeOptions } from './three-kit';
import { THEMES, applyTheme, type Theme } from './theme';
import { normPath, type Modules } from './modules';

export interface Manifest {
  simulatorium: 1; id: string; name: string; version: string; entry: string; category?: string; blurb?: string; description?: string;
  author?: string; license?: string; homepage?: string; plate?: string; science?: string; help?: string; uses?: string[]; vr?: boolean;
  minutes?: number; tags?: string[]; sceneLabel?: string; scenes?: { id: string; name: string; blurb?: string; plate?: string }[];
}

export interface Settings { theme: string; textScale: number; sound: boolean; volume: number; reducedMotion: boolean; idleMinutes: number }

export interface Options { chrome: boolean; panel: 'auto' | 'show' | 'hide'; dock: 'auto' | 'hide'; kiosk: boolean; /** A back button's words ('' none): pressing it runs the exhibit layer's actions. */ back?: string }

export interface Bridge {
  post(msg: any): void;
}

const MAX_STORE = 512 * 1024;

export class SimApp {
  readonly app: HTMLElement;
  readonly stage: HTMLElement;
  private bar: HTMLElement;
  private barButtons: HTMLElement;
  private titleText: HTMLElement;
  private statusEl: HTMLElement;
  private toasts: HTMLElement;
  private panel: HTMLElement;
  private panelBody: HTMLElement;
  private dock: HTMLElement;
  private loops = new Set<(dt: number, t: number) => void>();
  private handlers = new Map<string, Set<(d?: any) => void>>();
  private running = 0;
  private last = 0;
  private time = 0;
  paused = false;
  private dead = false;
  private keys = new Set<string>();
  private urls = new Map<string, string>();
  private audioCtx: AudioContext | null = null;
  private audioOut: GainNode | null = null;
  theme: Theme;
  kit: Kit;
  vars: Record<string, unknown> = {};
  private varHandlers = new Set<(vars: Record<string, unknown>) => void>();

  constructor(
    root: HTMLElement,
    public manifest: Manifest,
    private files: Map<string, Uint8Array>,
    private modules: Modules,
    public scene: string | null,
    public settings: Settings,
    private options: Options,
    private store: Record<string, unknown>,
    private bridge: Bridge,
  ) {
    this.theme = { ...(THEMES[settings.theme === 'light' ? 'light' : 'dark']) };
    applyTheme(this.theme, settings.textScale);
    Object.assign(look, { font: this.theme.fontBody, mono: this.theme.fontMono, ink: this.theme.ink, muted: this.theme.muted, line: this.theme.line, card: this.theme.card, warn: this.theme.warn, bad: this.theme.bad, accent: this.theme.accent });
    setMarkdownDefaults({ asset: (p) => this.assetUrl(p), links: !options.kiosk });
    this.titleText = h('span.sr-subtitle');
    this.barButtons = h('span.sr-bar-buttons');
    const back = options.back ? h('button.sr-btn.sr-back', { type: 'button', title: options.back, onclick: () => bridge.post({ type: 'back' }) }, options.back) : null;
    this.bar = h('header.sr-bar', options.chrome ? back : null, h('span.sr-name', manifest.name), this.titleText, h('span.sr-grow'), this.barButtons);
    this.statusEl = h('div.sr-status');
    this.toasts = h('div.sr-toasts');
    this.stage = h('div.sr-stage', this.statusEl, this.toasts);
    this.dock = h('div.sr-dock');
    this.panelBody = h('div.sr-panel-body');
    this.panel = h('aside.sr-panel', this.panelBody);
    this.app = h('div.sr-app', this.bar, h('div.sr-main', h('div.sr-center', this.stage, this.dock), this.panel));
    if (!options.chrome) {
      this.app.classList.add('no-chrome');
      // Without a title bar the back button floats over the stage's corner.
      if (back) this.stage.appendChild(h('div.sr-back-float', back));
    }
    if (options.panel === 'hide') this.app.classList.add('no-panel');
    if (options.dock === 'hide') this.app.classList.add('no-dock');
    clear(root).appendChild(this.app);
    this.kit = new Kit({ app: this.app, panel: this.panel, panelBody: this.panelBody, dock: this.dock, stage: this.stage, theme: () => this.theme, onLayout: () => this.layout() });
    // Bar buttons: pages of the pack, the side panel, starting again.
    if (manifest.science && files.has(normPath(manifest.science))) this.barButton('Science and sources', 'How it is worked out, and where the numbers come from', () => this.page(manifest.science!, 'Science and sources'));
    if (manifest.help && files.has(normPath(manifest.help))) this.barButton('Help', 'How to use it', () => this.page(manifest.help!, 'Help'));
    this.barButton('↻', 'Start again', () => this.restart());
    const toggle = this.barButton('☰', 'Show or hide the controls', () => {
      this.app.classList.toggle('no-panel');
      this.layout();
    });
    toggle.classList.add('sr-panel-toggle');
    addEventListener('keydown', (e) => this.keys.add(e.code));
    addEventListener('keyup', (e) => this.keys.delete(e.code));
    addEventListener('blur', () => this.keys.clear());
    this.layout();
  }

  // ------------------------------------------------------------------ layout and chrome

  private layout() {
    this.app.classList.toggle('panel-empty', !this.panelBody.childElementCount);
    this.app.classList.toggle('dock-empty', !this.dock.childElementCount);
    this.app.classList.toggle('has-panel', !!this.panelBody.childElementCount);
    this.app.classList.toggle('has-dock', !!this.dock.childElementCount);
  }

  barButton(label: string, title: string, onClick: () => void, first = false): HTMLButtonElement {
    const b = h('button.sr-btn.sr-barbtn', { type: 'button', title, onclick: onClick }, label) as HTMLButtonElement;
    if (first) this.barButtons.insertBefore(b, this.barButtons.firstChild);
    else this.barButtons.appendChild(b);
    return b;
  }

  /** A sheet over the stage (pages, the list of experiments). */
  sheet(title: string, body: Node) {
    const close = () => el.remove();
    const el = h('div.sr-sheet', h('div.sr-sheet-box', h('div.sr-sheet-head', h('span', title), h('button.sr-btn.sr-small', { type: 'button', title: 'Close', onclick: close }, '✕')), h('div.sr-sheet-body', body)));
    el.addEventListener('pointerdown', (e) => {
      if (e.target === el) close();
    });
    this.stage.appendChild(el);
    return { close };
  }

  async page(path: string, title: string) {
    try {
      const md = await this.text(path);
      this.sheet(title, h('div.sr-text.sr-page', markdownBlock(md)));
    } catch (e) {
      this.toast(String((e as Error).message), 'bad');
    }
  }

  /** The title screen between visitors: the picture, the name, one sentence. */
  attract(on: boolean) {
    this.stage.querySelector('.sr-attract')?.remove();
    if (!on) return;
    const sc = this.manifest.scenes?.find((s) => s.id === this.scene);
    const plate = sc?.plate ?? this.manifest.plate;
    const pic = plate && this.files.has(normPath(plate)) ? h('img.sr-attract-pic', { src: this.assetUrl(plate) ?? '', alt: '' }) : null;
    const el = h('div.sr-attract', pic, h('div.sr-attract-text', h('h1', this.manifest.name + (sc ? ` · ${sc.name}` : '')), this.manifest.blurb ? h('p', sc?.blurb ?? this.manifest.blurb) : null, h('p.sr-attract-touch', 'Touch the screen to begin')));
    el.addEventListener('pointerdown', () => el.remove(), { once: true });
    this.app.appendChild(el);
  }

  // ------------------------------------------------------------------ frame loop

  loop(fn: (dt: number, t: number) => void): () => void {
    this.loops.add(fn);
    if (!this.running) {
      this.last = performance.now();
      const tick = (now: number) => {
        if (this.dead) return;
        this.running = requestAnimationFrame(tick);
        const dt = Math.min(0.1, Math.max(0, (now - this.last) / 1000));
        this.last = now;
        if (this.paused) return;
        this.time += dt;
        for (const f of [...this.loops]) {
          try {
            f(dt, this.time);
          } catch (e) {
            this.fail(e);
            return;
          }
        }
      };
      this.running = requestAnimationFrame(tick);
    }
    return () => void this.loops.delete(fn);
  }

  setPaused(p: boolean) {
    if (p === this.paused) return;
    this.paused = p;
    this.last = performance.now();
    this.fire(p ? 'pause' : 'resume');
    if (this.audioCtx) void (p ? this.audioCtx.suspend() : this.audioCtx.resume());
  }

  fire(name: string, data?: any) {
    for (const f of this.handlers.get(name) ?? []) {
      try {
        f(data);
      } catch (e) {
        this.fail(e);
      }
    }
  }

  // ------------------------------------------------------------------ files

  assetUrl(path: string): string | null {
    const p = normPath(path);
    const built = this.modules.builtUrl(p);
    if (built) return built;
    let u = this.urls.get(p);
    if (u) return u;
    const bytes = this.files.get(p);
    if (!bytes) return null;
    u = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: mimeOf(p) }));
    this.urls.set(p, u);
    return u;
  }
  async bytes(path: string): Promise<Uint8Array> {
    const b = this.files.get(normPath(path));
    if (!b) throw new Error(`The pack has no file ${normPath(path)}`);
    return b.slice();
  }
  async text(path: string): Promise<string> {
    return new TextDecoder().decode(await this.bytes(path));
  }

  // ------------------------------------------------------------------ messages and sound

  status(text: string) {
    this.statusEl.textContent = text ?? '';
    this.statusEl.style.display = text ? '' : 'none';
  }
  toast(text: string, kind: '' | 'good' | 'warn' | 'bad' = '', seconds = 3) {
    const t = h(`div.sr-toast${kind ? `.${kind}` : ''}`, text);
    this.toasts.appendChild(t);
    setTimeout(() => {
      t.classList.add('gone');
      setTimeout(() => t.remove(), 400);
    }, Math.max(0.5, seconds) * 1000);
  }
  title(text: string) {
    this.titleText.textContent = text ? ` · ${text}` : '';
  }
  audio(): { ctx: AudioContext; out: AudioNode } | null {
    if (!this.settings.sound) return null;
    try {
      if (!this.audioCtx) {
        this.audioCtx = new AudioContext();
        this.audioOut = this.audioCtx.createGain();
        this.audioOut.gain.value = this.settings.volume;
        this.audioOut.connect(this.audioCtx.destination);
      }
      if (this.audioCtx.state === 'suspended' && !this.paused) void this.audioCtx.resume();
      return { ctx: this.audioCtx, out: this.audioOut! };
    } catch {
      return null;
    }
  }
  beep(kind: 'click' | 'ok' | 'error' | 'alarm' | 'tick' = 'click') {
    const a = this.audio();
    if (!a) return;
    const { ctx, out } = a;
    const tone = (f: number, at: number, len: number, type: OscillatorType = 'sine', gain = 0.25) => {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.type = type;
      o.frequency.value = f;
      g.gain.setValueAtTime(0, ctx.currentTime + at);
      g.gain.linearRampToValueAtTime(gain, ctx.currentTime + at + 0.005);
      g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + at + len);
      o.connect(g).connect(out);
      o.start(ctx.currentTime + at);
      o.stop(ctx.currentTime + at + len + 0.02);
    };
    if (kind === 'click') tone(1800, 0, 0.02, 'square', 0.08);
    else if (kind === 'tick') tone(1200, 0, 0.04, 'sine', 0.15);
    else if (kind === 'ok') {
      tone(880, 0, 0.12);
      tone(1320, 0.1, 0.18);
    } else if (kind === 'error') tone(180, 0, 0.3, 'sawtooth', 0.15);
    else if (kind === 'alarm') for (let i = 0; i < 4; i++) tone(i % 2 ? 660 : 880, i * 0.18, 0.16, 'square', 0.12);
  }

  restart() {
    this.bridge.post({ type: 'restart' });
  }

  fail(error: unknown) {
    if (this.dead) return;
    this.dead = true;
    cancelAnimationFrame(this.running);
    const msg = error instanceof Error ? `${error.message}${error.stack ? `\n\n${error.stack.split('\n').slice(0, 6).join('\n')}` : ''}` : String(error);
    this.stage.appendChild(h('div.sr-error', h('strong', 'The simulation stopped'), h('pre', msg), h('button.sr-btn.primary', { type: 'button', onclick: () => this.restart() }, 'Start again')));
    this.bridge.post({ type: 'error', message: error instanceof Error ? error.message : String(error) });
    console.error(error);
  }

  setVars(vars: Record<string, unknown>) {
    this.vars = vars;
    for (const f of this.varHandlers) {
      try {
        f(vars);
      } catch (e) {
        this.fail(e);
      }
    }
  }

  // ------------------------------------------------------------------ the object a pack receives

  api(builtin: (spec: string) => Promise<Record<string, unknown> | null>): any {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const app = this;
    return {
      api: 1 as const,
      manifest: this.manifest,
      player: true,
      kiosk: this.options.kiosk,
      get scene() {
        return app.scene;
      },
      setScene(id: string | null) {
        app.scene = id;
        app.bridge.post({ type: 'scene', id });
      },
      get theme() {
        return app.theme;
      },
      get settings() {
        return { ...app.settings };
      },
      get paused() {
        return app.paused;
      },
      keys: this.keys,
      stage: this.stage,
      ui: this.kit,
      canvas(o: { parent?: HTMLElement; context?: '2d' | 'webgl' | 'webgl2'; attributes?: object; maxDpr?: number; focusable?: boolean; touchAction?: string } = {}) {
        const parent = o.parent ?? app.stage;
        const canvas = document.createElement('canvas');
        canvas.className = 'sr-canvas';
        if (o.focusable) canvas.tabIndex = 0;
        canvas.style.touchAction = o.touchAction ?? 'none';
        if (parent === app.stage) app.stage.insertBefore(canvas, app.stage.firstChild);
        else parent.appendChild(canvas);
        const kind = o.context ?? '2d';
        const ctx: any = canvas.getContext(kind, (o.attributes as any) ?? undefined);
        if (!ctx) throw new Error(`This device cannot make a ${kind} canvas`);
        const fns: ((v: any) => void)[] = [];
        const view: any = {
          canvas, ctx, width: 1, height: 1, dpr: 1,
          onResize(fn: (v: any) => void) {
            fns.push(fn);
            return view;
          },
        };
        const size = () => {
          const w = Math.max(1, canvas.clientWidth), hh = Math.max(1, canvas.clientHeight);
          const dpr = Math.min(o.maxDpr ?? 2, window.devicePixelRatio || 1);
          view.width = w;
          view.height = hh;
          view.dpr = dpr;
          canvas.width = Math.round(w * dpr);
          canvas.height = Math.round(hh * dpr);
          if (kind === '2d') ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          for (const f of fns) f(view);
        };
        new ResizeObserver(size).observe(canvas);
        size();
        return view;
      },
      loop: (fn: (dt: number, t: number) => void) => app.loop(fn),
      guide(def: GuideDef) {
        const g = new Guide(def, {
          stage: app.stage,
          sheet: (title, body) => app.sheet(title, body),
          barButton: (label, title, onClick) => app.barButton(label, title, onClick, true),
          fail: (e) => app.fail(e),
          beep: (k) => app.beep(k),
          report: (what, id, step) => app.bridge.post({ type: 'guide', what, id, step }),
        });
        app.guideRef = g;
        return g.api();
      },
      async three(o: ThreeOptions = {}) {
        if (!(app.manifest.uses ?? []).includes('three')) throw new Error('sim.three() needs "uses": ["three"] in simulation.json');
        const THREE = await builtin('three');
        const orbit = o.controls === 'orbit' ? ((await builtin('three/addons/controls/OrbitControls.js')) as any)?.OrbitControls : null;
        return makeThreeKit(THREE, orbit, app.stage, o, { stage: app.theme.stage, ink: app.theme.ink, card: app.theme.card, font: app.theme.fontBody }, (fn) => app.loop(fn));
      },
      on(name: string, fn: (d?: any) => void) {
        let set = app.handlers.get(name);
        if (!set) app.handlers.set(name, (set = new Set()));
        set.add(fn);
        return () => void set!.delete(fn);
      },
      asset: (path: string) => {
        const u = app.assetUrl(path);
        if (!u) throw new Error(`The pack has no file ${normPath(path)}`);
        return u;
      },
      text: (path: string) => app.text(path),
      json: async (path: string) => JSON.parse(await app.text(path)),
      bytes: (path: string) => app.bytes(path),
      store: {
        get<T>(key: string, fallback?: T): T {
          return key in app.store ? (structuredClone(app.store[key]) as T) : (fallback as T);
        },
        set(key: string, value: unknown) {
          const next = { ...app.store, [key]: structuredClone(value) };
          if (JSON.stringify(next).length > MAX_STORE) throw new Error('sim.store is full (512 kB for a pack)');
          app.store = next;
          app.bridge.post({ type: 'store', store: next });
        },
        remove(key: string) {
          if (!(key in app.store)) return;
          const next = { ...app.store };
          delete next[key];
          app.store = next;
          app.bridge.post({ type: 'store', store: next });
        },
      },
      status: (t: string) => app.status(t),
      toast: (t: string, k?: '' | 'good' | 'warn' | 'bad', s?: number) => app.toast(t, k, s),
      title: (t: string) => app.title(t),
      beep: (k?: 'click' | 'ok' | 'error' | 'alarm' | 'tick') => app.beep(k),
      audio: () => app.audio(),
      restart: () => app.restart(),
      exit() {
        /* a simulation in an exhibit has nowhere to go */
      },
      fail: (e: unknown) => app.fail(e),
      /** OpenExhibit only: the exhibit's variables, and events for its rules. */
      exhibit: {
        get vars() {
          return { ...app.vars };
        },
        get(name: string) {
          return app.vars[name];
        },
        set(name: string, value: unknown) {
          app.bridge.post({ type: 'set', name: String(name), value: structuredClone(value) });
        },
        emit(name: string, value?: unknown) {
          app.bridge.post({ type: 'emit', name: String(name), value: value === undefined ? null : structuredClone(value) });
        },
        on(fn: (vars: Record<string, unknown>) => void) {
          app.varHandlers.add(fn);
          return () => void app.varHandlers.delete(fn);
        },
      },
    };
  }
  guideRef: Guide | null = null;
}

function mimeOf(p: string): string {
  const ext = p.slice(p.lastIndexOf('.') + 1).toLowerCase();
  return ({
    js: 'text/javascript', mjs: 'text/javascript', json: 'application/json', svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif',
    mp3: 'audio/mpeg', ogg: 'audio/ogg', wav: 'audio/wav', m4a: 'audio/mp4', mp4: 'video/mp4', webm: 'video/webm', glb: 'model/gltf-binary', gltf: 'model/gltf+json', md: 'text/markdown', txt: 'text/plain', csv: 'text/csv',
    wasm: 'application/wasm', woff2: 'font/woff2', css: 'text/css', html: 'text/plain',
  } as Record<string, string>)[ext] ?? 'application/octet-stream';
}
