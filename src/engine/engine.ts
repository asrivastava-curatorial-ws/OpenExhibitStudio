// The engine renders an exhibit in one canvas: the screens it needs, then each output through its
// mapping. Runner windows, Studio's previews and Studio's scene editor all use it.

import * as THREE from 'three';
import { normalize, type Exhibit, type Output, type Pattern, type Scene, type Surface } from '../shared/model';
import type { Live, SessionState } from '../shared/api';
import { api, Clock } from '../shared/api';
import { effectiveInstallation, audioOutputs, screenOf, unwarped, type SiteProfile } from '../shared/installation';
import { Assets } from './assets';
import { ScreenView } from './screen';
import { SceneView } from './scene';
import { OutputView } from './output';
import { LiveMasks } from './livemask';
import { ProjectorRig, loadSurfaceMesh } from './surfaces';
import { contentPattern, rasterPattern } from './patterns';
import { rasterToContent } from './math';
import type { Frame, Host, TextTarget } from './layers';
import { Keyboard } from './keyboard';
import { SliceRenderer, sliceOutput } from './slices';
import { calibMap, calibGeneration } from './calibstore';
import type { SlPattern } from './calib';
import './nodes';
import { syncShaders } from './live/shaders';
import { pluginHost } from './plugins';
import { LiveRenderer, type LiveHost, type FilmTextureArgs } from './live/registry';
import { show } from './live/gl';
import { CueAudio, cueIndex, cueOverlays as overlaysOf, type CuesState } from './cues';
import { stageLayers as stageLayersOf, type ShowTransport } from './show/show';
import type { Layer, ShowCue } from '../shared/model';
import type { SourceFrame } from './live/sources';

/** What a monitor in a Studio workspace shows (mixer, nodes, mapping). */
export type LiveSource =
  | { comp: string }
  | { scene: string }
  | { network: string; op?: string }
  | { preview: { comp: string; clip: string; at: number } }
  | { screen: string }
  | { output: string }
  | { film: FilmTextureArgs }
  | { frame: () => SourceFrame | null };

export type Layout =
  /** Runner window: outputs at fixed rectangles (CSS pixels of the window). */
  | { kind: 'window'; outputs: { id: string; rect: [number, number, number, number] }[] }
  /** Studio: every (or some) output tiled, letterboxed, with labels. */
  | { kind: 'grid'; outputs: string[] | 'all' }
  /** Studio scene editor: one scene, zoomed and panned. */
  | { kind: 'scene'; scene: string; zoom: number; pan: [number, number] }
  /** Studio show stage: a screen with its scene and the show timelines at Studio's own transports (sound when asked). */
  | { kind: 'show'; screen: string; zoom: number; pan: [number, number]; transports: () => Record<string, ShowTransport>; audio?: boolean }
  /** Studio workspaces: live pictures drawn under transparent page elements (monitors, node viewers). */
  | { kind: 'views'; views: { el: HTMLElement; source: LiveSource; checker?: boolean; fill?: boolean }[]; background?: number };

interface Drawn {
  view: OutputView;
  rig?: ProjectorRig;
  slices?: SliceRenderer;
  rect: [number, number, number, number];
  key: string;
}

export class Engine implements LiveHost {
  renderer: THREE.WebGLRenderer;
  assets: Assets;
  doc: Exhibit | null = null;
  site: SiteProfile = {};
  inst = effectiveInstallation(null, null);
  clock: Clock;
  state: SessionState = { rev: 0, visit: 0, vars: {}, screens: {}, layers: {}, timelines: {}, media: {}, lang: '' };
  audienceState: any = { active: false };
  /** Unsubscribes from live messages when the engine is disposed. */
  private offs: (() => void)[] = [];
  boothState: any = { state: 'idle' };
  layout: Layout = { kind: 'grid', outputs: 'all' };
  editing = false;
  /** Patterns shown instead of content (setup): per screen and per output ('*' = all). */
  contentPatterns: Record<string, Pattern | null> = {};
  rasterPatterns: Record<string, Pattern | null> = {};
  /** Structured light for camera calibration, by output id ('*' = every output). */
  slPatterns: Record<string, SlPattern | null> = {};
  blendView = new Set<string>();
  onFrame: ((fps: number) => void) | null = null;
  /** Called after each frame with the canvas (Studio overlays). */
  afterFrame: (() => void) | null = null;
  /** Also called after each frame (streams sent to other programs …). */
  frameHooks = new Set<() => void>();
  screens = new Map<string, ScreenView>();
  private drawn = new Map<string, Drawn>();
  private editView: SceneView | null = null;
  private patternTex = new Map<string, THREE.Texture>();
  private meshes = new Map<string, THREE.BufferGeometry | null>();
  private overlays = new Map<string, HTMLElement>();
  private overlayRoot: HTMLDivElement;
  private keyboardUi: Keyboard;
  private running = false;
  private last = performance.now();
  private fps = 60;
  private pointers = new Map<number, { output: string; screen: string }>();
  private floatOk: boolean;
  private captureRT: THREE.WebGLRenderTarget | null = null;
  private editRT: THREE.WebGLRenderTarget | null = null;
  private encodeScene = new THREE.Scene();
  private encodeMat: THREE.ShaderMaterial;
  private sounds = new Map<string, HTMLAudioElement>();
  /** Show-control cues: their sound, and every cue by id (for their pictures and text). */
  private cueAudio = new CueAudio({
    url: (a) => (this.assets.asset(a) ? this.assets.url(a) : null),
    audible: (s) => this.audible(s),
    defaultScreen: () => this.doc?.screens[0]?.id ?? '',
  });
  private cueIdx: { doc: Exhibit | null; map: Map<string, ShowCue> } = { doc: null, map: new Map() };
  /** Compositions, networks, animations and players drawn by this page. */
  liveRenderer: LiveRenderer;
  private paramSource: (() => Record<string, any>) | undefined;

  /** Keys go to the exhibit from the whole window (Runner) or only while the canvas has focus (Studio). */
  private keysFromCanvas = false;

  constructor(public canvas: HTMLCanvasElement, public live: Live | null, opts: { editing?: boolean; keysFromCanvas?: boolean; params?: () => Record<string, any> } = {}) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
    this.renderer.autoClear = false;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.floatOk = !!this.renderer.extensions.get('EXT_color_buffer_float');
    this.editing = !!opts.editing;
    this.keysFromCanvas = !!opts.keysFromCanvas;
    this.paramSource = opts.params;
    this.clock = live?.clock ?? new Clock();
    this.liveRenderer = new LiveRenderer(this);
    this.assets = new Assets(() => this.doc);
    this.overlayRoot = document.createElement('div');
    this.overlayRoot.style.cssText = 'position:absolute;inset:0;pointer-events:none;overflow:hidden';
    canvas.parentElement?.appendChild(this.overlayRoot);
    this.keyboardUi = new Keyboard(canvas.parentElement ?? document.body);
    this.encodeMat = new THREE.ShaderMaterial({
      uniforms: { src: { value: null }, flipY: { value: 1 } }, depthTest: false, depthWrite: false,
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      // Linear light → sRGB; flipped for read-back (rows come out top first).
      fragmentShader: 'uniform sampler2D src; uniform float flipY; varying vec2 vUv; vec3 s(vec3 c){ return mix(c*12.92, 1.055*pow(max(c,0.0), vec3(1.0/2.4)) - 0.055, step(0.0031308, c)); } void main(){ gl_FragColor = vec4(s(texture2D(src, vec2(vUv.x, flipY > 0.5 ? 1.0 - vUv.y : vUv.y)).rgb), 1.0); }',
    });
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.encodeMat);
    quad.frustumCulled = false;
    this.encodeScene.add(quad);
    if (live) this.attach(live);
    if (!this.editing) this.bindInput();
  }

  // ------------------------------------------------------------ live data

  private attach(live: Live) {
    const fromHello = (h: any) => {
      if (h.exhibit) this.setExhibit(h.exhibit, h.site ?? {});
      if (h.state) this.state = h.state;
      if (h.audience) this.audienceState = h.audience;
    };
    if (live.hello) fromHello(live.hello);
    this.offs.push(
      live.on('hello', fromHello),
      live.on('state', (m) => (this.state = m.state)),
      live.on('exhibit', (m) => this.setExhibit(m.exhibit, m.site ?? this.site)),
      live.on('site', (m) => this.setExhibit(this.doc, m.site)),
      live.on('aud', (m) => (this.audienceState = m.aud)),
      live.on('booth', (m) => this.onBoothMessage(m)),
      live.on('cmd', (m) => this.onCommand(m)),
    );
  }

  /** Editing previews show a running live session on audience boards without playing the exhibit. */
  followAudience(live: Live) {
    if (live.hello?.audience) this.audienceState = live.hello.audience;
    this.offs.push(
      live.on('hello', (h) => h.audience && (this.audienceState = h.audience)),
      live.on('aud', (m) => (this.audienceState = m.aud)),
    );
  }

  setExhibit(doc: Exhibit | null, site: SiteProfile) {
    if (doc) normalize(doc);
    syncShaders(doc);
    pluginHost.setExhibit(doc);
    const docChanged = doc !== this.doc;
    this.doc = doc;
    this.site = site ?? {};
    this.inst = effectiveInstallation(doc, this.site);
    this.assets.registerFonts();
    if (docChanged) {
      // Keep screens, re-sync definitions.
      for (const [id, sv] of this.screens) {
        const def = doc?.screens.find((s) => s.id === id);
        if (!def) {
          sv.dispose();
          this.screens.delete(id);
        } else sv.setDef(def);
      }
    }
    for (const d of this.drawn.values()) d.key = '';
  }

  setLayout(layout: Layout) {
    this.layout = layout;
    if (layout.kind !== 'scene' && this.editView) {
      this.editView.dispose();
      this.editView = null;
    }
  }

  // ------------------------------------------------------------ Host (for layers)

  liveParams(): Record<string, any> {
    return this.live?.params ?? this.paramSource?.() ?? {};
  }

  clockNow(): number {
    return this.clock.now();
  }

  liveComposition(id: string) {
    return this.liveRenderer.composition(id);
  }

  liveSource(src: LiveSource): SourceFrame | null {
    const L = this.liveRenderer;
    if ('comp' in src) return L.compTexture(src.comp);
    if ('scene' in src) return L.sceneTexture(src.scene);
    if ('network' in src) return L.networkTexture(src.network, src.op ?? '');
    if ('preview' in src) return L.previewTexture(src.preview.comp, src.preview.clip, src.preview.at);
    if ('screen' in src) return this.screenFrame(src.screen);
    if ('output' in src) return this.outputFrame(src.output);
    if ('film' in src) return L.filmTexture(src.film);
    return src.frame();
  }

  exhibit(): Exhibit | null {
    return this.doc;
  }

  /** Which page's scripts talk to the exhibit (the Runner sets this to its first window on the main computer). */
  scriptsPrimary: () => boolean = () => true;

  primary(): boolean {
    return !this.editing && this.scriptsPrimary();
  }

  private cueMap(): Map<string, ShowCue> {
    if (this.cueIdx.doc !== this.doc) this.cueIdx = { doc: this.doc, map: cueIndex(this.doc) };
    return this.cueIdx.map;
  }

  stageLayers(screen: string, t: number): Layer[] {
    const tr = this.layout.kind === 'show' ? this.layout.transports() : this.editing ? undefined : this.state.timelines;
    if (!tr) return [];
    return stageLayersOf(this.doc, tr, screen, t, (id) => this.assets.asset(id));
  }

  cueOverlays(screen: string, t: number): Layer[] {
    if (this.editing) return [];
    return overlaysOf((this.state as any).cues as CuesState | undefined, this.cueMap(), this.doc, screen, t);
  }

  /** A script cue: runs in the exhibit's main page, with `exhibit` (get, set, emit, act). */
  private runScript(code: string, name: string) {
    if (!this.primary() || !code.trim()) return;
    const exhibit = {
      get: (n: string) => this.state.vars?.[n],
      set: (n: string, v: unknown) => this.act([{ type: 'set', var: n, value: { value: v } }]),
      emit: (n: string, v: unknown = null) => this.act([{ type: 'emit', event: n, value: { value: v } }]),
      act: (actions: unknown[]) => this.act(actions),
      vars: this.state.vars,
    };
    try {
      new Function('exhibit', `"use strict";\n${code}\n//# sourceURL=cue-script.js`)(exhibit);
    } catch (e) {
      console.warn(`[cue ${name}]`, e);
    }
  }

  act(actions: unknown[]) {
    if (this.editing || !actions.length) return;
    this.live?.act(actions as any[]);
  }

  emit(kind: string, source: string, value: unknown = null) {
    if (this.editing) return;
    const screen = this.screenOfLayer(source);
    this.live?.event(kind, source, screen, value);
  }

  private screenOfLayer(layerId: string): string {
    for (const [id, sv] of this.screens) if (sv.scene?.views.has(layerId)) return id;
    return '';
  }

  audible(screen: string): boolean {
    if (this.editing) return this.layout.kind === 'show' && !!this.layout.audio && this.layout.screen === screen;
    const out = audioOutputs(this.inst)[screen];
    if (!out) return false;
    if (this.layout.kind === 'grid') return true;
    return this.drawn.has(out);
  }

  audience() {
    return this.audienceState;
  }

  booth() {
    return this.boothState;
  }

  timelinePos(id: string, t: number): { pos: number; playing: boolean } | null {
    const tl = this.state.timelines?.[id];
    const def = this.doc?.timelines.find((x) => x.id === id);
    if (!tl || !def) return def ? { pos: 0, playing: false } : null;
    if (!tl.playing) return { pos: tl.pos, playing: false };
    let pos = (t - tl.origin) / 1000;
    if (def.loop && def.duration > 0) pos = ((pos % def.duration) + def.duration) % def.duration;
    else pos = Math.min(pos, def.duration);
    return { pos, playing: true };
  }

  async upload(blob: Blob, type: string): Promise<string> {
    const res = await fetch(`/api/session/upload?type=${encodeURIComponent(type)}`, { method: 'POST', body: blob, credentials: 'same-origin' });
    const j = await res.json();
    if (!res.ok) throw new Error(j.error);
    return j.url;
  }

  keyboard(open: boolean, target?: TextTarget) {
    if (open && target) this.keyboardUi.open(target);
    else this.keyboardUi.close();
  }

  overlay(layer: { id: string }, el: HTMLElement | null) {
    const old = this.overlays.get(layer.id);
    if (old && old !== el) old.remove();
    if (el) {
      el.style.position = 'absolute';
      el.style.pointerEvents = 'auto';
      this.overlayRoot.appendChild(el);
      this.overlays.set(layer.id, el);
    } else this.overlays.delete(layer.id);
  }

  cameraFor(layerId: string, wanted: string): string {
    return this.site.cameras?.[layerId] || wanted || '';
  }

  plugin(id: string): Promise<any> {
    // A layer type from a plug-in package: `pkg:<plugin>/<type>`.
    if (id.startsWith('pkg:')) {
      return pluginHost.layer(id.slice(4)).then((x) => {
        if (!x) throw new Error(`the plug-in layer ${id.slice(4)} is not installed`);
        return { create: x.def.create, defaults: x.def.defaults ?? {}, base: x.base };
      });
    }
    const p = this.doc?.plugins.find((x) => x.id === id);
    const url = this.assets.url(p?.asset);
    if (!url) return Promise.reject(new Error('plug-in has no module file'));
    return import(/* @vite-ignore */ url);
  }

  // ------------------------------------------------------------ commands

  private onCommand(m: any) {
    switch (m.cmd) {
      case 'pattern': {
        const target = m.target || '*';
        if (m.pattern === 'sl') {
          // Calibration patterns: '*' sets the picture of every output not named on its own.
          if (target === '*') this.slPatterns = {};
          this.slPatterns[target] = m.sl ?? null;
          break;
        }
        if (m.scope === 'raster') this.rasterPatterns[target] = m.pattern || null;
        else this.contentPatterns[target] = m.pattern || null;
        if (!m.pattern) {
          if (target === '*') {
            this.rasterPatterns = {};
            this.contentPatterns = {};
            this.slPatterns = {};
          } else delete this.slPatterns[target];
        }
        break;
      }
      case 'identify':
        this.rasterPatterns['*'] = 'id';
        setTimeout(() => (this.rasterPatterns['*'] = null), (m.seconds ?? 6) * 1000);
        break;
      case 'blendview':
        if (m.on) this.blendView.add(m.target || '*');
        else this.blendView.delete(m.target || '*');
        break;
      case 'sound':
        this.playSound(m.asset, m.screen, m.volume ?? 1, Number(m.offset) || 0);
        break;
      case 'sound-stop': {
        clearTimeout(this.soundTimers.get(m.asset));
        this.sounds.get(m.asset)?.pause();
        break;
      }
      case 'plugin':
        if (!this.editing) pluginHost.command(m);
        break;
      case 'booth':
        this.boothCommand(m);
        break;
      case 'script':
        this.runScript(String(m.code ?? ''), String(m.cue ?? ''));
        break;
    }
  }

  private soundTimers = new Map<string, ReturnType<typeof setTimeout>>();

  /** Plays a sound on the screen's speakers; `offset` s later (or, when negative, from that far into it). */
  private playSound(asset: string, screen: string, volume: number, offset = 0) {
    const s = screen || this.doc?.screens[0]?.id || '';
    if (!this.audible(s)) return;
    let a = this.sounds.get(asset);
    if (!a) {
      a = this.assets.audio(asset);
      this.sounds.set(asset, a);
    }
    const el = a;
    clearTimeout(this.soundTimers.get(asset));
    el.volume = Math.max(0, Math.min(1, volume));
    const go = () => {
      el.currentTime = Math.max(0, -offset);
      el.play().catch(() => {});
    };
    if (offset > 0) {
      el.pause();
      this.soundTimers.set(asset, setTimeout(go, offset * 1000));
    } else go();
  }

  // ------------------------------------------------------------ green-screen booth

  private boothScreen(): string {
    return this.doc?.booth?.screen || this.doc?.screens[0]?.id || '';
  }

  /** The window that captures: the one drawing the first output (by id) of the booth screen. */
  private isCapturer(): boolean {
    const screen = this.boothScreen();
    const first = [...this.inst.outputs].sort((a, b) => a.id.localeCompare(b.id)).find((o) => screenOf(this.inst, o) === screen);
    return !!first && this.drawn.has(first.id);
  }

  private showsBooth(): boolean {
    const screen = this.boothScreen();
    return [...this.drawn.values()].some((d) => screenOf(this.inst, d.view.output) === screen);
  }

  private boothCommand(m: any) {
    const b = this.doc?.booth;
    if (!b || !this.showsBooth()) return;
    if (m.action !== 'photo' && m.action !== 'video') return;
    if (['countdown', 'recording', 'busy'].includes(this.boothState.state)) return;
    if (m.action === 'photo' && !b.photo) return;
    if (m.action === 'video' && !b.video) return;
    const start = Math.max(m.at ?? this.clock.now(), this.clock.now() - 200);
    const until = start + Math.max(0, b.countdown) * 1000;
    this.boothState = { state: 'countdown', until, kind: m.action };
    setTimeout(() => this.boothShoot(m.action), Math.max(0, until - this.clock.now()));
  }

  private async boothShoot(kind: 'photo' | 'video') {
    const b = this.doc?.booth;
    if (!b) return;
    const capturer = this.isCapturer();
    try {
      if (kind === 'photo') {
        this.boothState = { state: 'flash', at: this.clock.now() };
        if (!capturer) return;
        // Capture after the flash frame so it is not in the picture.
        const blob = await this.captureImage(this.boothScreen(), 1920, 1080, 'image/jpeg');
        this.boothState = { state: 'busy' };
        await fetch('/api/booth/capture?type=image/jpeg', { method: 'POST', body: blob, credentials: 'same-origin' });
      } else {
        const until = this.clock.now() + Math.max(1, b.videoSeconds) * 1000;
        this.boothState = { state: 'recording', until };
        if (!capturer) return;
        const { blob, type } = await this.recordVideo(this.boothScreen(), 1280, 720, b.videoSeconds);
        this.boothState = { state: 'busy' };
        await fetch(`/api/booth/capture?type=${encodeURIComponent(type)}`, { method: 'POST', body: blob, credentials: 'same-origin' });
      }
    } catch (e) {
      this.boothState = { state: 'idle', error: `Capture failed: ${(e as Error).message}`, errorAt: this.clock.now() };
    }
  }

  private onBoothMessage(m: any) {
    if (m.state === 'qr') this.boothState = { state: 'qr', url: m.url, until: m.until, kind: m.kind };
  }

  /** Renders a screen into a JPEG/PNG of the given size (booth photos, thumbnails). */
  async captureImage(screen: string, w: number, h: number, type = 'image/jpeg'): Promise<Blob> {
    const pixels = this.capturePixels(screen, w, h);
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    c.getContext('2d')!.putImageData(new ImageData(pixels, w, h), 0, 0);
    return new Promise((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject(new Error('encode failed'))), type, 0.92));
  }

  private capturePixels(screen: string, w: number, h: number): Uint8ClampedArray<ArrayBuffer> {
    const sv = this.screens.get(screen);
    if (!sv) throw new Error('the booth screen is not shown here');
    if (!this.captureRT || this.captureRT.width !== w || this.captureRT.height !== h) {
      this.captureRT?.dispose();
      this.captureRT = new THREE.WebGLRenderTarget(w, h, { depthBuffer: false });
    }
    this.encodeMat.uniforms.src.value = sv.rt.texture;
    this.encodeMat.uniforms.flipY.value = 1;
    const prev = this.renderer.getRenderTarget();
    this.renderer.setRenderTarget(this.captureRT);
    this.renderer.render(this.encodeScene, new THREE.Camera());
    const buf = new Uint8Array(w * h * 4);
    this.renderer.readRenderTargetPixels(this.captureRT, 0, 0, w, h, buf);
    this.renderer.setRenderTarget(prev);
    return new Uint8ClampedArray(buf.buffer as ArrayBuffer);
  }

  private async recordVideo(screen: string, w: number, h: number, seconds: number): Promise<{ blob: Blob; type: string }> {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d')!;
    const types = ['video/mp4;codecs=avc1.42E01E', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
    const type = types.find((t) => (window as any).MediaRecorder?.isTypeSupported?.(t));
    if (!type) throw new Error('this computer cannot record video');
    const stream = (c as any).captureStream(30) as MediaStream;
    const rec = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 6_000_000 });
    const chunks: Blob[] = [];
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    const done = new Promise<void>((r) => (rec.onstop = () => r()));
    rec.start(250);
    const end = performance.now() + seconds * 1000;
    await new Promise<void>((resolve) => {
      const step = () => {
        try {
          ctx.putImageData(new ImageData(this.capturePixels(screen, w, h), w, h), 0, 0);
        } catch {
          /* screen not ready */
        }
        if (performance.now() < end) requestAnimationFrame(step);
        else resolve();
      };
      step();
    });
    rec.stop();
    await done;
    stream.getTracks().forEach((t) => t.stop());
    return { blob: new Blob(chunks, { type: type.split(';')[0] }), type: type.split(';')[0] };
  }

  // ------------------------------------------------------------ rendering

  start() {
    if (this.running) return;
    this.running = true;
    const loop = () => {
      if (!this.running) return;
      this.frame();
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }

  stop() {
    this.running = false;
  }

  private resize() {
    // Runner windows draw at the display's native pixels; Studio previews cap the ratio at 2.
    const dpr = this.layout.kind === 'window' ? window.devicePixelRatio || 1 : Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(1, Math.round(this.canvas.clientWidth * dpr)), h = Math.max(1, Math.round(this.canvas.clientHeight * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) this.renderer.setSize(w, h, false);
    return { w, h, dpr };
  }

  frameBase(t: number, dt: number): Omit<Frame, 'scene' | 'since' | 'screen'> {
    const lang = this.state.lang || this.doc?.languages?.[0] || 'en';
    const vars = this.state.vars ?? {};
    return {
      t, dt, state: this.state, vars, lang, channels: this.live?.channels ?? {}, editing: this.editing,
      extra: { 'audience.url': this.audienceState?.join ?? '', 'audience.code': this.audienceState?.code ?? '' },
    };
  }

  /** Initial variable values, for Studio's editor (no session). */
  editorState(): SessionState {
    const vars: Record<string, any> = {};
    for (const v of this.doc?.variables ?? []) vars[v.name] = v.value;
    return { rev: 0, visit: 0, vars, screens: {}, layers: {}, timelines: {}, media: {}, lang: this.state.lang || this.doc?.languages?.[0] || 'en' };
  }

  frame() {
    const now = performance.now();
    const dt = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    this.fps = this.fps * 0.95 + (1 / Math.max(dt, 1e-3)) * 0.05;
    const t = this.clock.now();
    if (!this.editing) this.cueAudio.update((this.state as any).cues as CuesState | undefined, this.cueMap(), t);
    const { w, h, dpr } = this.resize();
    const r = this.renderer;
    r.setRenderTarget(null);
    r.setViewport(0, 0, w, h);
    r.setClearColor(this.layout.kind === 'window' ? 0x000000 : this.layout.kind === 'views' ? (this.layout.background ?? 0x0d1117) : 0x010409, 1);
    r.clear();
    this.liveRenderer.begin(t, dt);
    this.liveMasks.begin();
    if (this.layout.kind === 'views') {
      this.renderViews(h, dpr);
      this.afterFrame?.();
      for (const f of this.frameHooks) f();
      this.onFrame?.(this.fps);
      return;
    }
    if (!this.doc) return;
    if (this.layout.kind === 'scene') {
      this.renderEditor(t, dt, w, h, dpr);
      this.afterFrame?.();
      for (const f of this.frameHooks) f();
      return;
    }
    if (this.layout.kind === 'show') {
      this.renderStage(t, dt, h, dpr);
      this.afterFrame?.();
      for (const f of this.frameHooks) f();
      return;
    }
    const outs = this.outputsToDraw(w, h, dpr);
    const base = this.frameBase(t, dt);
    // Screens first (each once, including those slices take content from), then outputs.
    const needed = new Set<string>();
    for (const { o } of outs) {
      const sid = screenOf(this.inst, o);
      if (sid) needed.add(sid);
      for (const s of o.slices ?? []) if (s.enabled && s.screen) needed.add(s.screen);
    }
    for (const sid of needed) this.renderScreen(sid, base);
    const keep = new Set<string>();
    for (const { o, rect } of outs) {
      keep.add(o.id);
      this.drawOutput(o, null, rect, h);
    }
    for (const [id, d] of this.drawn) {
      if (!keep.has(id) && !id.startsWith('studio:')) {
        d.view.dispose();
        d.rig?.dispose();
        d.slices?.dispose();
        this.drawn.delete(id);
      }
    }
    this.placeOverlays(dpr);
    this.afterFrame?.();
      for (const f of this.frameHooks) f();
    this.onFrame?.(this.fps);
  }

  private pixelRT: THREE.WebGLRenderTarget | null = null;

  /** Pixels (sRGB, rows top first) of a live source scaled to w × h; null until it has a picture. */
  livePixels(src: LiveSource, w: number, h: number, upsideDown = false): Uint8ClampedArray<ArrayBuffer> | null {
    const f = this.liveSource(src);
    if (!f) return null;
    if (!this.pixelRT || this.pixelRT.width !== w || this.pixelRT.height !== h) {
      this.pixelRT?.dispose();
      this.pixelRT = new THREE.WebGLRenderTarget(w, h, { depthBuffer: false });
    }
    this.encodeMat.uniforms.src.value = f.tex;
    this.encodeMat.uniforms.flipY.value = (f.flip ? 0 : 1) ^ (upsideDown ? 1 : 0);
    const prev = this.renderer.getRenderTarget();
    this.renderer.setRenderTarget(this.pixelRT);
    this.renderer.render(this.encodeScene, new THREE.Camera());
    const buf = new Uint8Array(w * h * 4);
    this.renderer.readRenderTargetPixels(this.pixelRT, 0, 0, w, h, buf);
    this.renderer.setRenderTarget(prev);
    return new Uint8ClampedArray(buf.buffer as ArrayBuffer);
  }

  /** A still of a live source as a JPEG data URL (thumbnails); null until it has a picture. */
  snapshot(src: LiveSource, w = 160, h = 90): string | null {
    const px = this.livePixels(src, w, h);
    if (!px) return null;
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    c.getContext('2d')!.putImageData(new ImageData(px, w, h), 0, 0);
    return c.toDataURL('image/jpeg', 0.8);
  }

  /** Records a live source as a video file (WebM or MP4) until `stop` resolves. */
  async recordLive(src: LiveSource, w: number, h: number, stop: Promise<void>): Promise<{ blob: Blob; type: string }> {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d')!;
    const types = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm', 'video/mp4;codecs=avc1.42E01E', 'video/mp4'];
    const type = types.find((t) => (window as any).MediaRecorder?.isTypeSupported?.(t));
    if (!type) throw new Error('this computer cannot record video');
    const stream = (c as any).captureStream(30) as MediaStream;
    const rec = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 12_000_000 });
    const chunks: Blob[] = [];
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    const done = new Promise<void>((r) => (rec.onstop = () => r()));
    rec.start(500);
    let stopped = false;
    stop.then(() => (stopped = true));
    await new Promise<void>((resolve) => {
      const step = () => {
        const px = this.livePixels(src, w, h);
        if (px) ctx.putImageData(new ImageData(px, w, h), 0, 0);
        if (!stopped) requestAnimationFrame(step);
        else resolve();
      };
      step();
    });
    rec.stop();
    await done;
    stream.getTracks().forEach((t) => t.stop());
    return { blob: new Blob(chunks, { type: type.split(';')[0] }), type: type.split(';')[0] };
  }

  /** Draws each view's source under its page element (letterboxed, clipped to the canvas). */
  private renderViews(canvasH: number, dpr: number) {
    const L = this.layout as Extract<Layout, { kind: 'views' }>;
    const base = this.canvas.getBoundingClientRect();
    for (const v of L.views) {
      if (!v.el.isConnected) continue;
      const rc = v.el.getBoundingClientRect();
      // Visible part of the element inside its scrolling parents.
      let clip = rc;
      for (let p = v.el.parentElement; p && p !== document.body; p = p.parentElement) {
        const st = getComputedStyle(p);
        if (st.overflow !== 'visible' || st.overflowY !== 'visible' || st.overflowX !== 'visible') {
          const pr = p.getBoundingClientRect();
          const l = Math.max(clip.left, pr.left), tp = Math.max(clip.top, pr.top), rr = Math.min(clip.right, pr.right), bb = Math.min(clip.bottom, pr.bottom);
          clip = new DOMRect(l, tp, Math.max(0, rr - l), Math.max(0, bb - tp));
        }
      }
      if (clip.width < 2 || clip.height < 2) continue;
      const f = this.liveSource(v.source);
      if (!f) continue;
      const x = Math.round((rc.left - base.left) * dpr), y = Math.round((rc.top - base.top) * dpr);
      const w = Math.round(rc.width * dpr), h = Math.round(rc.height * dpr);
      const r = this.renderer;
      const sx = Math.round((clip.left - base.left) * dpr), sy = Math.round((clip.top - base.top) * dpr);
      const sw = Math.round(clip.width * dpr), sh = Math.round(clip.height * dpr);
      r.setScissor(sx, canvasH - (sy + sh), sw, sh);
      r.setScissorTest(true);
      show(r, f.tex, x, y, w, h, canvasH, { flip: f.flip, checker: v.checker, aspect: v.fill ? undefined : f.w / Math.max(1, f.h), scissor: [sx, canvasH - (sy + sh), sw, sh], raw: (f as any).raw });
      r.setScissorTest(false);
    }
  }

  private liveMasks = new LiveMasks();
  private screenFrameNo = new Map<string, number>();

  /** Renders a screen's content (once per frame). */
  private renderScreen(sid: string, base: Omit<Frame, 'scene' | 'since' | 'screen'>): ScreenView | null {
    const def = this.doc?.screens.find((s) => s.id === sid);
    if (!def) return null;
    let sv = this.screens.get(sid);
    if (!sv) {
      sv = new ScreenView(def, this);
      this.screens.set(sid, sv);
    }
    if (this.screenFrameNo.get(sid) === this.liveRenderer.frame) return sv;
    this.screenFrameNo.set(sid, this.liveRenderer.frame);
    const pat = this.contentPatterns[sid] ?? this.contentPatterns['*'];
    sv.pattern = pat ? this.pattern(`c:${sid}:${pat}`, () => contentPattern(pat, def.width, def.height)) : null;
    const st = (this.editing ? undefined : this.state.screens?.[sid]);
    const sceneId = st?.scene || def.start;
    const scene = this.doc!.scenes.find((s) => s.id === sceneId);
    const b = this.editing ? { ...base, state: this.editorState(), vars: this.editorState().vars } : base;
    sv.render(this.renderer, scene, st?.since ?? 0, b, this.doc);
    return sv;
  }

  /** Draws one output (warp, slices, 3D surface, blend, colour) into `target` (null = this canvas) at `rect`. */
  private drawOutput(o: Output, target: THREE.WebGLRenderTarget | null, rect: [number, number, number, number], canvasH: number, key = o.id) {
    const r = this.renderer;
    let d = this.drawn.get(key);
    if (!d) {
      d = { view: new OutputView(o), rect, key: '' };
      this.drawn.set(key, d);
    }
    d.rect = rect;
    const calibrated = o.source.type === 'screen' && !!calibMap(o);
    const sliced = !!o.slices?.length && !calibrated;
    const cfgKey = JSON.stringify(o.liveMask ? { ...o, liveMask: undefined } : o) + this.inst.outputs.length + JSON.stringify(this.inst.surfaces) + calibGeneration();
    const sid = screenOf(this.inst, o);
    const screenDef = this.doc!.screens.find((s) => s.id === sid);
    if (cfgKey !== d.key) {
      d.key = cfgKey;
      d.view.configure(sliced ? sliceOutput(o) : o, this.inst, sliced ? false : !!screenDef?.wrap);
    }
    // Cameras are only opened where the output really plays, not in Studio's views.
    d.view.live = this.editing || !o.liveMask ? null : this.liveMasks.view(o.id, o.liveMask);
    d.view.showBlend = this.blendView.has(o.id) || this.blendView.has('*');
    d.view.sl = this.slPatterns[o.id] ?? this.slPatterns['*'] ?? null;
    const rp = this.rasterPatterns[o.id] ?? this.rasterPatterns['*'];
    const ptex = rp ? this.pattern(`r:${o.id}:${rp}:${o.name}`, () => rasterPattern(rp, o)) : null;
    const sv = this.screens.get(sid);
    let content: THREE.Texture | null = sv?.rt.texture ?? null;
    let positions: THREE.Texture | null = null;
    if (sliced && !ptex) {
      d.slices ??= new SliceRenderer(o.resolution[0], o.resolution[1]);
      content = d.slices.render(r, o, (id) => {
        const v = this.screens.get(id);
        return v ? { tex: v.rt.texture, wrap: !!v.def.wrap } : null;
      }, sid);
    } else if (o.source.type === 'surface' && content && !ptex) {
      const surf = this.inst.surfaces.find((s) => s.id === (o.source as any).surface);
      if (surf) {
        d.rig ??= new ProjectorRig(2, 2, this.floatOk);
        d.rig.setSurface(surf, this.inst.viewer, this.mesh(surf));
        const scale = this.layout.kind === 'grid' || target ? Math.min(1, 1280 / o.resolution[0]) : 1;
        d.rig.render(r, o.source.projector, Math.round(o.resolution[0] * scale), Math.round(o.resolution[1] * scale), content);
        content = d.rig.target.textures[0];
        positions = d.rig.target.textures[1];
      }
    }
    r.setRenderTarget(target);
    d.view.render(r, rect[0], rect[1], rect[2], rect[3], canvasH, content, positions, ptex);
    r.setRenderTarget(null);
  }

  /** A screen's content for workspace views (Studio's mapping editor). */
  screenFrame(id: string): SourceFrame | null {
    const sv = this.renderScreen(id, this.frameBase(this.clock.now(), 0));
    return sv ? { tex: sv.rt.texture, flip: false, w: sv.def.width, h: sv.def.height } : null;
  }

  private outputTargets = new Map<string, THREE.WebGLRenderTarget>();

  /** An output's final picture (sRGB, as its display shows it) for workspace views. */
  outputFrame(id: string): (SourceFrame & { raw: true }) | null {
    const o = this.inst.outputs.find((x) => x.id === id);
    if (!o || !this.doc) return null;
    const base = this.frameBase(this.clock.now(), 0);
    const sid = screenOf(this.inst, o);
    if (sid) this.renderScreen(sid, base);
    for (const s of o.slices ?? []) if (s.enabled && s.screen) this.renderScreen(s.screen, base);
    const [w, h] = o.resolution;
    let rt = this.outputTargets.get(id);
    if (!rt || rt.width !== w || rt.height !== h) {
      rt?.dispose();
      rt = new THREE.WebGLRenderTarget(w, h, { depthBuffer: false });
      this.outputTargets.set(id, rt);
    }
    this.drawOutput(o, rt, [0, 0, w, h], h, `studio:${id}`);
    return { tex: rt.texture, flip: false, w, h, raw: true };
  }

  private pattern(key: string, make: () => THREE.Texture): THREE.Texture {
    let t = this.patternTex.get(key);
    if (!t) {
      t = make();
      this.patternTex.set(key, t);
    }
    return t;
  }

  /** Loads (once) the mesh of a "mesh" surface. */
  private mesh(s: Surface): THREE.BufferGeometry | null {
    if (s.shape !== 'mesh' || !s.mesh) return null;
    if (this.meshes.has(s.mesh)) return this.meshes.get(s.mesh)!;
    this.meshes.set(s.mesh, null);
    loadSurfaceMesh(this.assets.url(s.mesh), this.assets.asset(s.mesh)?.name ?? '')
      .then((g) => {
        this.meshes.set(s.mesh!, g);
        for (const d of this.drawn.values()) d.key = '';
      })
      .catch((e) => console.warn('surface mesh', e));
    return null;
  }

  /** Which outputs this canvas draws, and where (canvas pixels). */
  private outputsToDraw(w: number, h: number, dpr: number): { o: Output; rect: [number, number, number, number] }[] {
    const L = this.layout;
    if (L.kind === 'window') {
      return L.outputs.map(({ id, rect }) => {
        const o = this.inst.outputs.find((x) => x.id === id);
        if (!o) return null;
        return { o, rect: rect.map((v) => Math.round(v * dpr)) as [number, number, number, number] };
      }).filter(Boolean) as any;
    }
    if (L.kind === 'grid') {
      const list = L.outputs === 'all' ? this.inst.outputs : this.inst.outputs.filter((o) => (L.outputs as string[]).includes(o.id));
      return gridRects(list, w, h).map(([o, rect]) => ({ o, rect }));
    }
    return [];
  }

  /** Grid rectangles (canvas pixels) of the outputs, for click mapping in Studio. */
  gridLayout(): { o: Output; rect: [number, number, number, number] }[] {
    const { w, h } = { w: this.canvas.width, h: this.canvas.height };
    return this.outputsToDraw(w, h, 1);
  }

  /** Studio's show stage: the screen as the outputs get it, zoomed and panned. */
  private renderStage(t: number, dt: number, h: number, dpr: number) {
    const L = this.layout as Extract<Layout, { kind: 'show' }>;
    const sv = this.renderScreen(L.screen, this.frameBase(t, dt));
    if (!sv) return;
    const s = L.zoom * dpr;
    const x = Math.round(L.pan[0] * dpr), y = Math.round(L.pan[1] * dpr);
    const vw = Math.round(sv.def.width * s), vh = Math.round(sv.def.height * s);
    const r = this.renderer;
    r.setRenderTarget(null);
    this.encodeMat.uniforms.src.value = sv.rt.texture;
    this.encodeMat.uniforms.flipY.value = 0;
    r.setViewport(x, h - y - vh, vw, vh);
    r.setScissor(x, h - y - vh, vw, vh);
    r.setScissorTest(true);
    r.render(this.encodeScene, new THREE.Camera());
    r.setScissorTest(false);
  }

  private renderEditor(t: number, dt: number, w: number, h: number, dpr: number) {
    const L = this.layout as Extract<Layout, { kind: 'scene' }>;
    const def = this.doc!.scenes.find((s) => s.id === L.scene);
    if (!def) return;
    if (!this.editView || this.editView.def.id !== def.id) {
      this.editView?.dispose();
      this.editView = new SceneView(def, this);
    } else if (this.editView.def !== def) this.editView.sync(def);
    const state = this.editorState();
    const base = { ...this.frameBase(t, dt), state, vars: state.vars };
    this.editView.update({ ...base, scene: def, since: t, screen: '' }, this.doc);
    const s = L.zoom * dpr;
    const x = Math.round(L.pan[0] * dpr), y = Math.round(L.pan[1] * dpr);
    const vw = Math.round(def.width * s), vh = Math.round(def.height * s);
    const r = this.renderer;
    // Render to a linear target, then encode to the canvas (same colours as outputs).
    if (!this.editRT || this.editRT.width !== def.width || this.editRT.height !== def.height) {
      this.editRT?.dispose();
      this.editRT = new THREE.WebGLRenderTarget(def.width, def.height, { type: THREE.HalfFloatType, samples: 4 });
    }
    r.setRenderTarget(this.editRT);
    this.editView.render(r);
    r.setRenderTarget(null);
    this.encodeMat.uniforms.src.value = this.editRT.texture;
    this.encodeMat.uniforms.flipY.value = 0;
    r.setViewport(x, h - y - vh, vw, vh);
    r.setScissor(x, h - y - vh, vw, vh);
    r.setScissorTest(true);
    r.render(this.encodeScene, new THREE.Camera());
    r.setScissorTest(false);
    void w;
  }

  // ------------------------------------------------------------ input

  private bindInput() {
    const c = this.canvas;
    c.style.touchAction = 'none';
    const handler = (type: 'down' | 'move' | 'up' | 'cancel') => (e: PointerEvent) => {
      if (this.keyboardUi.isOpen()) return;
      const rect = c.getBoundingClientRect();
      const px = ((e.clientX - rect.left) / rect.width) * c.width;
      const py = ((e.clientY - rect.top) / rect.height) * c.height;
      if (type === 'down') {
        c.setPointerCapture?.(e.pointerId);
        if (this.keysFromCanvas) c.focus();
      }
      this.pointer(type, px, py, e.pointerId);
    };
    c.addEventListener('pointerdown', handler('down'));
    c.addEventListener('pointermove', handler('move'));
    c.addEventListener('pointerup', handler('up'));
    c.addEventListener('pointercancel', handler('cancel'));
    (this.keysFromCanvas ? c : window).addEventListener('keydown', (e: Event) => {
      if (!(e instanceof KeyboardEvent)) return;
      if (this.keyboardUi.isOpen() || (!this.keysFromCanvas && (e.target as HTMLElement)?.closest?.('input,textarea,select,[data-ui]'))) return;
      if (e.repeat || ['F10', 'F11', 'F12', 'F5', 'F2'].includes(e.key)) return;
      this.live?.event('key', e.key.length === 1 ? e.key.toLowerCase() : e.key, '', 1);
    });
    // Key releases only feed control mappings (piano clips, momentary parameters).
    (this.keysFromCanvas ? c : window).addEventListener('keyup', (e: Event) => {
      if (!(e instanceof KeyboardEvent)) return;
      if (this.keyboardUi.isOpen() || (!this.keysFromCanvas && (e.target as HTMLElement)?.closest?.('input,textarea,select,[data-ui]'))) return;
      if (['F10', 'F11', 'F12', 'F5', 'F2'].includes(e.key)) return;
      this.live?.event('keyup', e.key.length === 1 ? e.key.toLowerCase() : e.key, '', 0);
    });
  }

  /** Canvas pixel → output → content → screen → layer. */
  pointer(type: 'down' | 'move' | 'up' | 'cancel', px: number, py: number, id: number) {
    let hit = this.pointers.get(id);
    let content: [number, number] | null = null;
    const find = (outputId: string) => this.drawn.get(outputId);
    if (!hit && type === 'down') {
      for (const [oid, d] of [...this.drawn.entries()].reverse()) {
        const [x, y, w, h] = d.rect;
        if (px < x || py < y || px > x + w || py > y + h) continue;
        const o = d.view.output;
        if (!o.touch && this.layout.kind === 'window') continue;
        if (o.source.type !== 'screen') continue;
        const c = rasterToContent(o, (px - x) / w, (py - y) / h);
        if (!c) continue;
        hit = { output: oid, screen: o.source.screen };
        content = c;
        this.pointers.set(id, hit);
        break;
      }
    } else if (hit) {
      const d = find(hit.output);
      if (d) {
        const [x, y, w, h] = d.rect;
        content = rasterToContent(d.view.output, (px - x) / w, (py - y) / h) ?? [(px - x) / w, (py - y) / h];
      }
    }
    if (!hit || !content) return;
    const sv = this.screens.get(hit.screen);
    const scene = sv?.scene;
    if (sv && scene) {
      // Screen pixels → scene pixels (scenes of another size are letterboxed).
      const sw = sv.def.width, sh = sv.def.height;
      const s = Math.min(sw / scene.def.width, sh / scene.def.height);
      const ox = (sw - scene.def.width * s) / 2, oy = (sh - scene.def.height * s) / 2;
      const u = content[0] - Math.floor(content[0]);
      const x = (u * sw - ox) / s, y = (content[1] * sh - oy) / s;
      const f = { ...this.frameBase(this.clock.now(), 0), scene: scene.def, since: this.state.screens?.[hit.screen]?.since ?? 0, screen: hit.screen };
      scene.pointer(type, x, y, id, f);
    }
    if (type === 'up' || type === 'cancel') this.pointers.delete(id);
  }

  // ------------------------------------------------------------ DOM overlays (web interactives)

  private placeOverlays(dpr: number) {
    for (const [layerId, el] of this.overlays) {
      let placed = false;
      for (const d of this.drawn.values()) {
        const o = d.view.output;
        if (o.source.type !== 'screen' || !unwarped(o)) continue;
        const sv = this.screens.get(o.source.screen);
        const v = sv?.scene?.views.get(layerId);
        if (!sv || !v || !v.object.visible) continue;
        const [vx, vy, vw, vh] = o.source.view;
        const sx = (lx: number) => ((lx / sv.def.width - vx) / vw) * d.rect[2] + d.rect[0];
        const sy = (ly: number) => ((ly / sv.def.height - vy) / vh) * d.rect[3] + d.rect[1];
        const l = v.layer;
        const x0 = sx(v.object.position.x - v.w / 2), y0 = sy(v.object.position.y - v.h / 2);
        const x1 = sx(v.object.position.x + v.w / 2), y1 = sy(v.object.position.y + v.h / 2);
        el.style.left = `${x0 / dpr}px`;
        el.style.top = `${y0 / dpr}px`;
        el.style.width = `${(x1 - x0) / dpr}px`;
        el.style.height = `${(y1 - y0) / dpr}px`;
        el.style.display = '';
        placed = true;
        void l;
        break;
      }
      if (!placed) el.style.display = 'none';
    }
  }

  get currentFps() {
    return this.fps;
  }

  dispose() {
    this.liveMasks.dispose();
    this.cueAudio.dispose();
    for (const off of this.offs.splice(0)) off();
    this.stop();
    for (const s of this.screens.values()) s.dispose();
    for (const d of this.drawn.values()) {
      d.view.dispose();
      d.rig?.dispose();
      d.slices?.dispose();
    }
    for (const rt of this.outputTargets.values()) rt.dispose();
    this.editView?.dispose();
    this.liveRenderer.dispose();
    this.overlayRoot.remove();
    this.keyboardUi.close();
    this.renderer.dispose();
  }
}

/** Tiles outputs into a canvas (Studio previews), each letterboxed to its own aspect. */
export function gridRects(list: Output[], w: number, h: number): [Output, [number, number, number, number]][] {
  if (!list.length) return [];
  const n = list.length;
  let best: [number, number] = [1, n];
  let bestScore = 0;
  for (let cols = 1; cols <= n; cols++) {
    const rows = Math.ceil(n / cols);
    const cw = w / cols, ch = h / rows;
    const score = list.reduce((s, o) => {
      const a = o.resolution[0] / o.resolution[1];
      return s + Math.min(cw, ch * a) * Math.min(ch, cw / a);
    }, 0);
    if (score > bestScore) {
      bestScore = score;
      best = [cols, rows];
    }
  }
  const [cols, rows] = best;
  const gap = 8;
  const cw = Math.max(1, (w - gap * (cols + 1)) / cols), ch = Math.max(1, (h - gap * (rows + 1)) / rows);
  return list.map((o, i) => {
    const a = o.resolution[0] / o.resolution[1];
    const ow = Math.max(1, Math.min(cw, ch * a)), oh = Math.max(1, ow / a);
    const cx = gap + (i % cols) * (cw + gap) + (cw - ow) / 2;
    const cy = gap + Math.floor(i / cols) * (ch + gap) + (ch - oh) / 2;
    return [o, [Math.round(cx), Math.round(cy), Math.round(ow), Math.round(oh)]];
  });
}

export async function loadExhibitInto(engine: Engine): Promise<void> {
  const r = await api('/api/project');
  if (r?.doc) engine.setExhibit(r.doc, {});
}

export type { Scene };
