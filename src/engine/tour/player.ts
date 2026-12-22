// Playing a virtual tour: looking round (drag with inertia, wheel and pinch to zoom, keys), hotspots (points with
// icons and areas) that go to other places, show information, open links, play sounds or do exhibit actions;
// transitions (cut, cross-fade, zoom in, fade through a colour); turning by itself and touring on its own when
// nobody is there; sounds from directions; and the skin (buttons, title, thumbnails, floor plan with radar,
// compass). Everything but the panorama is drawn on a 2D canvas over it. Used by scene layers, the Studio's Tours
// workspace and the standalone tour page.

import type * as THREE from 'three';
import type { Action, Asset, Tour, TourHotspot, TourNode, TourProjection, TourSkinAction, TourSkinElement, TourView } from '../../shared/model';
import { TourScene, angleBetween, dirOf, edgeAngle, wrap180, type PanoSource } from './scene';

export interface TourHost {
  source(asset: string): PanoSource | null;
  url(asset: string): string | null;
  asset(asset: string): Asset | undefined;
  act?(actions: Action[]): void;
  open?(url: string): void;
  fullscreen?(): void;
  vr?(): void;
  gyro?(): void;
  /** Whether sound may play here. */
  audible?(): boolean;
}

type Region = { x: number; y: number; w: number; h: number; hit: Hit };
type Hit =
  | { kind: 'skin'; action: TourSkinAction }
  | { kind: 'thumb'; node: string }
  | { kind: 'marker'; node: string }
  | { kind: 'close' }
  | { kind: 'panel' };

interface Voice {
  el: HTMLAudioElement;
  gain: GainNode | null;
  pan: StereoPannerNode | null;
}

const ICONS: Record<TourSkinAction, string> = {
  prev: '◀', next: '▶', autorotate: '⟳', fullscreen: '⛶', 'zoom-in': '+', 'zoom-out': '−', map: '▦', info: 'i', sound: '♪', home: '⌂', vr: 'VR', gyro: '⟲', projection: '◍',
};

/** Ready-made skins. */
export function skinPreset(kind: 'simple' | 'thumbs' | 'kiosk' | 'none'): TourSkinElement[] {
  let n = 0;
  const id = () => `sk${++n}`;
  const btn = (action: TourSkinAction, x: number, label = ''): TourSkinElement => ({ id: id(), kind: 'button', anchor: 'bc', x, y: 24, w: 64, h: 64, action, label });
  if (kind === 'none') return [];
  const row = [btn('prev', -200), btn('autorotate', -120), btn('zoom-out', -40), btn('zoom-in', 40), btn('next', 120), btn('fullscreen', 200)];
  const title: TourSkinElement = { id: id(), kind: 'title', anchor: 'tl', x: 24, y: 24, w: 640, h: 64 };
  if (kind === 'simple') return [title, ...row];
  if (kind === 'thumbs') return [title, { id: id(), kind: 'map', anchor: 'tr', x: 24, y: 24, w: 360, h: 300 }, { id: id(), kind: 'thumbs', anchor: 'bc', x: 0, y: 104, w: 1100, h: 120 }, ...row];
  // Kiosk: big buttons, map, compass.
  return [
    title,
    { id: id(), kind: 'map', anchor: 'tr', x: 24, y: 24, w: 420, h: 340 },
    { id: id(), kind: 'compass', anchor: 'tr', x: 24, y: 380, w: 110, h: 110 },
    { id: id(), kind: 'thumbs', anchor: 'bc', x: 0, y: 140, w: 1300, h: 140 },
    ...(['prev', 'autorotate', 'zoom-out', 'zoom-in', 'next', 'home', 'projection'] as TourSkinAction[]).map((a, i) => ({ id: id(), kind: 'button' as const, anchor: 'bc' as const, x: -360 + i * 120, y: 24, w: 96, h: 96, action: a })),
  ];
}

export function defaultTour(name: string, id: string): Tour {
  return {
    id, name, nodes: [], start: '', plans: [],
    transition: { kind: 'cross', duration: 0.8, color: '#000000' },
    autorotate: { speed: 6, delay: 20, tour: false, dwell: 20 },
    skin: { elements: skinPreset('simple'), color: '#0d1117', accent: '#58a6ff' },
    controls: { gyro: true, vr: true, inertia: true },
    resetAfter: 120,
  };
}

function rr(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  r = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function wrapText(ctx: CanvasRenderingContext2D, text: string, width: number): string[] {
  const out: string[] = [];
  for (const para of text.split('\n')) {
    let line = '';
    for (const word of para.split(/\s+/)) {
      const t = line ? `${line} ${word}` : word;
      if (ctx.measureText(t).width > width && line) {
        out.push(line);
        line = word;
      } else line = t;
    }
    out.push(line);
  }
  return out;
}

function alpha(hex: string, a: number): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return hex;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

export interface PlayerOptions {
  /** Draw the skin (not in the Studio's editor). */
  skin?: boolean;
  /** Hotspots that do nothing invisible ones show (Studio). */
  showAll?: boolean;
  /** Selected hotspot (Studio). */
  selected?: () => string;
  /** Play the tour's intro (a little planet unrolling) at the start (not in the Studio's editor). */
  intro?: boolean;
}

export class TourPlayer {
  tour!: Tour;
  node!: TourNode;
  view: TourView = { pan: 0, tilt: 0, fov: 70 };
  readonly scene: TourScene;
  autorotating = false;
  mapOpen = true;
  soundOn = true;
  info: TourHotspot | null = null;
  hover = '';
  /** How the panorama is drawn now. */
  proj: TourProjection = 'rectilinear';
  /** Showing a little planet (the projection button). */
  planet = false;
  /** A smooth move of the view (intro, little planet); `wait` until the panorama is there. */
  private tween: { from: TourView; to: TourView; t0: number; dur: number; then?: TourProjection; wait: boolean } | null = null;
  private vel = { pan: 0, tilt: 0 };
  private trans: { from: TourNode; t0: number; dur: number; kind: Tour['transition']['kind']; aim: TourView | null; startView: TourView; toView: TourView } | null = null;
  private lastInput = performance.now();
  private arrived = performance.now();
  private last = -1;
  private regions: Region[] = [];
  private size = { w: 1, h: 1 };
  private drag: { x: number; y: number; t: number; moved: boolean; pid: number } | null = null;
  private pinch: { d0: number; fov0: number } | null = null;
  private pointers = new Map<number, [number, number]>();
  private voices = new Map<string, Voice>();
  private ctx: AudioContext | null = null;
  private images = new Map<string, HTMLImageElement | null>();
  private thumbs = new Map<string, HTMLCanvasElement>();
  private infoVideo: HTMLVideoElement | null = null;

  constructor(tour: Tour, readonly host: TourHost, readonly opts: PlayerOptions = { skin: true }) {
    this.scene = new TourScene((a) => host.source(a));
    this.setTour(tour);
    this.go(tour.start || tour.nodes[0]?.id || '', undefined, true);
    this.intro();
  }

  /** The intro: a little planet that unrolls into the start view once the panorama is there. */
  private intro() {
    if (this.tour.intro !== 'little-planet' || this.opts.intro === false || !this.node.id) return;
    const to = { ...this.node.view };
    this.proj = 'stereographic';
    this.planet = false;
    this.view = { pan: to.pan - 90, tilt: -89.5, fov: 270 };
    this.tween = { from: { ...this.view }, to, t0: 0, dur: 3500, then: this.tour.projection ?? 'rectilinear', wait: true };
  }

  /** Ends a smooth move at once (someone touched it). */
  private skipTween() {
    const t = this.tween;
    if (!t) return;
    this.view = { ...t.to };
    if (t.then) this.proj = t.then;
    this.tween = null;
  }

  /** The tour changed (edited): keep the place and view when it is still there. */
  setTour(tour: Tour) {
    if (!this.tween && !this.planet && (!this.tour || tour.projection !== this.tour.projection)) this.proj = tour.projection ?? 'rectilinear';
    this.tour = tour;
    const keep = this.node ? tour.nodes.find((n) => n.id === this.node.id) : null;
    this.node = keep ?? tour.nodes.find((n) => n.id === tour.start) ?? tour.nodes[0] ?? { id: '', title: '', asset: '', view: { pan: 0, tilt: 0, fov: 70 }, hotspots: [] };
    if (!keep) this.view = { ...this.node.view };
  }

  /** Goes to a place (with the tour's transition), looking at `view` (or its start view). */
  go(id: string, view?: TourView | 'keep', instant = false, aim?: TourView | null) {
    const to = this.tour.nodes.find((n) => n.id === id);
    if (!to) return;
    let target: TourView = { ...to.view };
    if (view === 'keep') target = { pan: wrap180(this.view.pan - (this.node.north ?? 0) + (to.north ?? 0)), tilt: this.view.tilt, fov: this.view.fov };
    else if (view) target = { ...view };
    const tr = this.tour.transition;
    if (instant || tr.kind === 'cut' || !this.node.id || to.id === this.node.id) {
      this.trans = null;
      this.node = to;
      this.view = target;
    } else {
      this.trans = { from: this.node, t0: performance.now(), dur: Math.max(0.05, tr.duration) * 1000, kind: tr.kind, aim: aim ?? { ...this.view }, startView: { ...this.view }, toView: target };
      this.node = to;
    }
    this.info = null;
    this.vel = { pan: 0, tilt: 0 };
    this.arrived = performance.now();
    if (this.tween && !this.tween.wait) this.skipTween();
    if (this.planet) {
      this.planet = false;
      this.proj = this.tour.projection ?? 'rectilinear';
    }
  }

  private index(): number {
    return this.tour.nodes.findIndex((n) => n.id === this.node.id);
  }

  /** What a skin button does. */
  skinAction(a: TourSkinAction) {
    this.lastInput = performance.now();
    const n = this.tour.nodes.length;
    switch (a) {
      case 'prev':
        if (n) this.go(this.tour.nodes[(this.index() - 1 + n) % n].id);
        break;
      case 'next':
        if (n) this.go(this.tour.nodes[(this.index() + 1) % n].id);
        break;
      case 'home':
        this.go(this.tour.start || this.tour.nodes[0]?.id || '');
        break;
      case 'autorotate':
        this.autorotating = !this.autorotating;
        if (this.autorotating) this.lastInput = 0;
        break;
      case 'zoom-in':
        this.view.fov = this.clampFov(this.view.fov / 1.25);
        break;
      case 'zoom-out':
        this.view.fov = this.clampFov(this.view.fov * 1.25);
        break;
      case 'map':
        this.mapOpen = !this.mapOpen;
        break;
      case 'sound':
        this.soundOn = !this.soundOn;
        break;
      case 'info':
        this.info = this.info ? null : { id: '__node', kind: 'point', title: this.node.title, text: this.node.description ?? '', pan: 0, tilt: 0, action: { type: 'info' } };
        break;
      case 'fullscreen':
        this.host.fullscreen?.();
        break;
      case 'vr':
        this.host.vr?.();
        break;
      case 'gyro':
        this.host.gyro?.();
        break;
      case 'projection': {
        // To a little planet and back.
        this.skipTween();
        const now = performance.now();
        if (!this.planet) {
          this.planet = true;
          this.proj = 'stereographic';
          this.tween = { from: { ...this.view }, to: { pan: this.view.pan, tilt: -89.5, fov: 260 }, t0: now, dur: 1500, wait: false };
        } else {
          this.planet = false;
          this.tween = { from: { ...this.view }, to: { pan: this.view.pan, tilt: this.node.view.tilt, fov: this.node.view.fov }, t0: now, dur: 1500, then: this.tour.projection ?? 'rectilinear', wait: false };
        }
        break;
      }
    }
  }

  /** A hotspot was tapped. */
  press(h: TourHotspot) {
    this.lastInput = performance.now();
    const a = h.action;
    switch (a.type) {
      case 'node':
        this.go(a.node, a.view, false, { pan: h.pan, tilt: h.tilt, fov: this.view.fov });
        break;
      case 'info':
        this.info = h;
        this.infoVideo?.pause();
        this.infoVideo = null;
        if (a.video) {
          const url = this.host.url(a.video);
          if (url) {
            const v = document.createElement('video');
            v.src = url;
            v.crossOrigin = 'anonymous';
            v.playsInline = true;
            v.loop = true;
            void v.play().catch(() => {});
            this.infoVideo = v;
          }
        }
        break;
      case 'url':
        if (a.url) this.host.open?.(a.url);
        break;
      case 'sound': {
        const url = this.host.url(a.asset);
        if (url && this.soundOn && (this.host.audible?.() ?? true)) void new Audio(url).play().catch(() => {});
        break;
      }
      case 'exhibit':
        this.host.act?.(a.actions);
        break;
    }
  }

  private clampFov(f: number): number {
    const l = this.node.limits ?? {};
    const max = this.proj === 'stereographic' ? 300 : this.proj === 'fisheye' ? 340 : Math.min(150, l.fovMax ?? 120);
    return Math.max(l.fovMin ?? 15, Math.min(max, f));
  }

  /** Keeps the view inside the place's limits: a full sphere can be looked at up to the poles; a partial
   *  panorama keeps the edges of the view inside the picture. */
  private clamp() {
    const l = this.node.limits ?? {};
    const tMin = Math.max(-90, l.tiltMin ?? -90), tMax = Math.min(90, l.tiltMax ?? 90);
    const fullTilt = tMin <= -90 && tMax >= 90;
    this.view.fov = this.clampFov(this.view.fov);
    if (!fullTilt) this.view.fov = Math.min(this.view.fov, Math.max(5, tMax - tMin));
    const half = fullTilt ? 0 : this.view.fov / 2;
    this.view.tilt = Math.max(Math.max(-89.5, tMin + half), Math.min(Math.min(89.5, tMax - half), this.view.tilt));
    if (l.panMin !== undefined && l.panMax !== undefined && l.panMax > l.panMin) {
      const aspect = this.size.w / Math.max(1, this.size.h);
      const hHalf = (Math.atan(Math.tan((this.view.fov * Math.PI) / 360) * aspect) * 180) / Math.PI;
      const lo = l.panMin + hHalf, hi = l.panMax - hHalf;
      this.view.pan = lo <= hi ? Math.max(lo, Math.min(hi, this.view.pan)) : (l.panMin + l.panMax) / 2;
    } else this.view.pan = wrap180(this.view.pan);
  }

  /** Moves things on: inertia, turning by itself, touring, transitions, sounds. */
  update(now = performance.now()) {
    const dt = this.last < 0 ? 0 : Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    const tw = this.tween;
    if (tw) {
      if (tw.wait) {
        if (this.scene.ready(this.node.asset)) {
          tw.wait = false;
          tw.t0 = now + 400;
        }
      } else {
        const p = Math.max(0, Math.min(1, (now - tw.t0) / tw.dur));
        const e = p * p * (3 - 2 * p);
        this.view = { pan: tw.from.pan + wrap180(tw.to.pan - tw.from.pan) * e, tilt: tw.from.tilt + (tw.to.tilt - tw.from.tilt) * e, fov: tw.from.fov + (tw.to.fov - tw.from.fov) * e };
        if (p >= 1) {
          if (tw.then) this.proj = tw.then;
          this.tween = null;
        }
      }
      this.clamp();
      this.sounds();
      this.scene.playing([this.node.asset]);
      return;
    }
    if (!this.drag && (Math.abs(this.vel.pan) > 0.01 || Math.abs(this.vel.tilt) > 0.01)) {
      this.view.pan += this.vel.pan * dt;
      this.view.tilt += this.vel.tilt * dt;
      const k = Math.exp(-4 * dt);
      this.vel.pan *= k;
      this.vel.tilt *= k;
    }
    const ar = this.tour.autorotate;
    const idle = (now - this.lastInput) / 1000;
    const auto = this.autorotating || (ar.speed > 0 && idle > ar.delay);
    if (auto && !this.trans && !this.drag && !this.info) {
      this.view.pan += (ar.speed || 6) * dt;
      // Back towards the place's level and zoom.
      this.view.tilt += (this.node.view.tilt - this.view.tilt) * Math.min(1, dt * 0.5);
      this.view.fov += (this.node.view.fov - this.view.fov) * Math.min(1, dt * 0.5);
      if (ar.tour && this.tour.nodes.length > 1 && (now - this.arrived) / 1000 > ar.dwell) this.go(this.tour.nodes[(this.index() + 1) % this.tour.nodes.length].id);
    }
    if (this.trans) {
      const p = (now - this.trans.t0) / this.trans.dur;
      if (p >= 1) {
        this.view = { ...this.trans.toView };
        this.trans = null;
      } else if (this.trans.kind === 'zoom' && this.trans.aim) {
        // First half: turn to the hotspot and zoom in; second half: arrive.
        const h = Math.min(1, p * 2);
        const e = h * h * (3 - 2 * h);
        const s = this.trans.startView, a = this.trans.aim;
        if (p < 0.5) this.view = { pan: s.pan + wrap180(a.pan - s.pan) * e, tilt: s.tilt + (a.tilt - s.tilt) * e, fov: s.fov + (s.fov * 0.45 - s.fov) * e };
        else this.view = { ...this.trans.toView };
      } else if (this.trans.kind === 'fade' && p < 0.5) this.view = { ...this.trans.startView };
      else this.view = { ...this.trans.toView };
    }
    this.clamp();
    this.sounds();
    this.scene.playing([this.node.asset, ...(this.trans ? [this.trans.from.asset] : [])]);
  }

  /** How far the transition is (0–1) and what is drawn over what. */
  private mix(now: number): { from: string | null; mix: number; veil: number } {
    const t = this.trans;
    if (!t) return { from: null, mix: 1, veil: 0 };
    const p = Math.max(0, Math.min(1, (now - t.t0) / t.dur));
    switch (t.kind) {
      case 'cross':
        return { from: t.from.asset, mix: p * p * (3 - 2 * p), veil: 0 };
      case 'zoom':
        return p < 0.5 ? { from: null, mix: 1, veil: 0 } : { from: t.from.asset, mix: (p - 0.5) * 2, veil: 0 };
      case 'fade':
        return p < 0.5 ? { from: null, mix: 1, veil: p * 2 } : { from: null, mix: 1, veil: (1 - p) * 2 };
      default:
        return { from: null, mix: 1, veil: 0 };
    }
  }

  /** Draws the view and everything over it on a 2D canvas (the panorama through `renderer`). */
  draw(ctx: CanvasRenderingContext2D, w: number, h: number, renderer: THREE.WebGLRenderer) {
    const now = performance.now();
    this.size = { w, h };
    const m = this.mix(now);
    // During the first half of zooming and fading the old place shows (zooming: turning to the hotspot).
    const firstHalf = (this.trans?.kind === 'zoom' || this.trans?.kind === 'fade') && (now - this.trans.t0) / this.trans.dur < 0.5;
    const showing = firstHalf ? this.trans!.from.asset : this.node.asset;
    const rw = Math.max(1, Math.round(w)), rh = Math.max(1, Math.round(h));
    this.scene.render(renderer, rw, rh, this.view, showing, m.from, m.mix, this.proj);
    ctx.drawImage(renderer.domElement, 0, 0, w, h);
    if (m.veil > 0) {
      ctx.fillStyle = alpha(this.tour.transition.color ?? '#000000', Math.min(1, m.veil));
      ctx.fillRect(0, 0, w, h);
    }
    if (!this.scene.ready(this.node.asset)) {
      ctx.fillStyle = 'rgba(255,255,255,0.7)';
      ctx.font = `${Math.round(h / 40)}px 'Noto Sans', sans-serif`;
      ctx.textAlign = 'center';
      ctx.fillText(this.node.asset ? 'Loading…' : 'No panorama', w / 2, h / 2);
    }
    this.regions = [];
    if (!this.trans) this.drawHotspots(ctx, w, h);
    if (this.opts.skin !== false) this.drawSkin(ctx, w, h);
    if (this.info) this.drawInfo(ctx, w, h);
  }

  // ---------------------------------------------------------------- hotspots

  /** A polygon hotspot's outline on the screen (edges follow the sphere), or null if not in view. */
  private polygonPath(hs: TourHotspot, w: number, h: number): [number, number][] | null {
    const pts = hs.points ?? [];
    if (pts.length < 3) return null;
    const out: [number, number][] = [];
    for (let i = 0; i < pts.length; i++) {
      const a = dirOf(pts[i][0], pts[i][1]), b = dirOf(pts[(i + 1) % pts.length][0], pts[(i + 1) % pts.length][1]);
      for (let k = 0; k < 8; k++) {
        const v = a.clone().lerp(b, k / 8).normalize();
        const pan = (Math.atan2(-v.z, -v.x) * 180) / Math.PI, tilt = (Math.asin(v.y) * 180) / Math.PI;
        const s = this.scene.project(pan, tilt, w, h);
        if (!s) return null;
        out.push(s);
      }
    }
    return out;
  }

  private drawHotspots(ctx: CanvasRenderingContext2D, w: number, h: number) {
    const u = h / 1080;
    const accent = this.tour.skin.accent || '#58a6ff';
    const sel = this.opts.selected?.() ?? '';
    for (const hs of this.node.hotspots) {
      const color = hs.style?.color || accent;
      const on = this.hover === hs.id || sel === hs.id;
      if (hs.kind === 'polygon') {
        const path = this.polygonPath(hs, w, h);
        if (!path) continue;
        ctx.beginPath();
        path.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
        ctx.closePath();
        ctx.fillStyle = alpha(color, on ? 0.32 : this.opts.showAll ? 0.16 : 0.08);
        ctx.fill();
        if (on || this.opts.showAll) {
          ctx.strokeStyle = alpha(color, 0.9);
          ctx.lineWidth = 2 * u;
          ctx.stroke();
        }
        if (on && hs.title) {
          const cx = path.reduce((s, p) => s + p[0], 0) / path.length, cy = path.reduce((s, p) => s + p[1], 0) / path.length;
          this.label(ctx, hs.title, cx, cy, u);
        }
        continue;
      }
      const p = this.scene.project(hs.pan, hs.tilt, w, h);
      if (!p) continue;
      const size = (hs.style?.size ?? 56) * u * (on ? 1.15 : 1);
      const icon = hs.style?.icon ?? (hs.action.type === 'node' ? 'arrow' : hs.action.type === 'info' ? 'info' : 'dot');
      if (icon !== 'none' || this.opts.showAll) this.drawIcon(ctx, icon === 'none' ? 'dot' : icon, p[0], p[1], size, color, hs.style?.image, hs, sel === hs.id);
      const lab = hs.style?.label ?? 'hover';
      if (hs.title && (lab === 'always' || (lab === 'hover' && on))) this.label(ctx, hs.title, p[0], p[1] + size * 0.75, u);
    }
  }

  private drawIcon(ctx: CanvasRenderingContext2D, icon: string, x: number, y: number, size: number, color: string, image: string | undefined, hs: TourHotspot, selected: boolean) {
    ctx.save();
    const r = size / 2;
    if (icon === 'image' && image) {
      const img = this.image(image);
      if (img) {
        const k = size / Math.max(img.width, img.height);
        ctx.drawImage(img, x - (img.width * k) / 2, y - (img.height * k) / 2, img.width * k, img.height * k);
      }
    } else {
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(13,17,23,0.55)';
      ctx.fill();
      ctx.lineWidth = Math.max(2, size * 0.07);
      ctx.strokeStyle = color;
      ctx.stroke();
      ctx.fillStyle = '#ffffff';
      if (icon === 'arrow') {
        // Points the way the link goes (up: forward).
        ctx.beginPath();
        ctx.moveTo(x, y - r * 0.5);
        ctx.lineTo(x + r * 0.45, y + r * 0.25);
        ctx.lineTo(x, y + r * 0.05);
        ctx.lineTo(x - r * 0.45, y + r * 0.25);
        ctx.closePath();
        ctx.fill();
      } else if (icon === 'info') {
        ctx.font = `700 ${Math.round(size * 0.55)}px 'Noto Sans', serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('i', x, y + size * 0.03);
      } else {
        ctx.beginPath();
        ctx.arc(x, y, r * 0.3, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    if (selected) {
      ctx.strokeStyle = '#ffffff';
      ctx.setLineDash([4, 3]);
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(x, y, r + 6, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
    void hs;
  }

  private label(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, u: number) {
    ctx.save();
    ctx.font = `600 ${Math.round(22 * u)}px 'Noto Sans', sans-serif`;
    const tw = ctx.measureText(text).width;
    const pw = tw + 24 * u, ph = 36 * u;
    rr(ctx, x - pw / 2, y, pw, ph, 8 * u);
    ctx.fillStyle = 'rgba(13,17,23,0.8)';
    ctx.fill();
    ctx.fillStyle = '#f0f6fc';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x, y + ph / 2);
    ctx.restore();
  }

  /** The hotspot at a point of the canvas, or null. */
  hotspotAt(x: number, y: number): TourHotspot | null {
    const { w, h } = this.size;
    const u = h / 1080;
    let best: TourHotspot | null = null, bd = Infinity;
    for (const hs of this.node.hotspots) {
      if (hs.kind === 'point') {
        const p = this.scene.project(hs.pan, hs.tilt, w, h);
        if (!p) continue;
        const d = Math.hypot(p[0] - x, p[1] - y);
        const r = ((hs.style?.size ?? 56) * u) / 2 + 6;
        if (d < r && d < bd) {
          bd = d;
          best = hs;
        }
      }
    }
    if (best) return best;
    for (const hs of this.node.hotspots) {
      if (hs.kind !== 'polygon') continue;
      const path = this.polygonPath(hs, w, h);
      if (path && inside([x, y], path)) return hs;
    }
    return null;
  }

  // ---------------------------------------------------------------- the skin

  private place(e: TourSkinElement, w: number, h: number): [number, number, number, number] {
    const u = h / 1080;
    const ew = e.w * u, eh = e.h * u, x = e.x * u, y = e.y * u;
    const col = e.anchor[1], row = e.anchor[0];
    const px = col === 'l' ? x : col === 'r' ? w - ew - x : w / 2 - ew / 2 + x;
    const py = row === 't' ? y : row === 'b' ? h - eh - y : h / 2 - eh / 2 + y;
    return [px, py, ew, eh];
  }

  private drawSkin(ctx: CanvasRenderingContext2D, w: number, h: number) {
    const u = h / 1080;
    const sk = this.tour.skin;
    const accent = sk.accent || '#58a6ff';
    for (const e of sk.elements) {
      const [x, y, ew, eh] = this.place(e, w, h);
      ctx.save();
      switch (e.kind) {
        case 'button': {
          const a = e.action ?? 'next';
          const active = (a === 'autorotate' && this.autorotating) || (a === 'map' && this.mapOpen) || (a === 'sound' && this.soundOn);
          rr(ctx, x, y, ew, eh, Math.min(ew, eh) * 0.25);
          ctx.fillStyle = active ? alpha(accent, 0.9) : alpha(sk.color || '#0d1117', 0.75);
          ctx.fill();
          ctx.strokeStyle = alpha(accent, 0.9);
          ctx.lineWidth = 2 * u;
          ctx.stroke();
          ctx.fillStyle = '#f0f6fc';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.font = `700 ${Math.round(Math.min(ew, eh) * (e.label ? 0.36 : 0.46))}px 'Noto Sans', sans-serif`;
          ctx.fillText(e.icon || (a === 'sound' && !this.soundOn ? '×' : ICONS[a]), x + ew / 2, y + eh * (e.label ? 0.4 : 0.52));
          if (e.label) {
            ctx.font = `${Math.round(eh * 0.18)}px 'Noto Sans', sans-serif`;
            ctx.fillText(e.label, x + ew / 2, y + eh * 0.8);
          }
          this.regions.push({ x, y, w: ew, h: eh, hit: { kind: 'skin', action: a } });
          break;
        }
        case 'title':
        case 'text': {
          const text = e.kind === 'title' ? this.node.title : e.text ?? '';
          if (!text) break;
          ctx.font = `700 ${Math.round(eh * 0.5)}px 'Noto Sans', sans-serif`;
          const tw = Math.min(ew, ctx.measureText(text).width + 32 * u);
          rr(ctx, x, y, tw, eh, 10 * u);
          ctx.fillStyle = alpha(sk.color || '#0d1117', 0.7);
          ctx.fill();
          ctx.fillStyle = '#f0f6fc';
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.fillText(text, x + 16 * u, y + eh / 2, tw - 32 * u);
          break;
        }
        case 'thumbs':
          this.drawThumbs(ctx, x, y, ew, eh, u, accent);
          break;
        case 'map':
          if (this.mapOpen) this.drawMap(ctx, x, y, ew, eh, u, accent);
          break;
        case 'compass': {
          const r = Math.min(ew, eh) / 2;
          const cx = x + ew / 2, cy = y + eh / 2;
          ctx.beginPath();
          ctx.arc(cx, cy, r, 0, Math.PI * 2);
          ctx.fillStyle = alpha(sk.color || '#0d1117', 0.7);
          ctx.fill();
          ctx.strokeStyle = alpha(accent, 0.8);
          ctx.lineWidth = 2 * u;
          ctx.stroke();
          // North relative to where we look.
          const a = ((-(this.view.pan - (this.node.north ?? 0))) * Math.PI) / 180;
          ctx.translate(cx, cy);
          ctx.rotate(a);
          ctx.fillStyle = '#f85149';
          ctx.beginPath();
          ctx.moveTo(0, -r * 0.8);
          ctx.lineTo(r * 0.18, 0);
          ctx.lineTo(-r * 0.18, 0);
          ctx.closePath();
          ctx.fill();
          ctx.fillStyle = '#f0f6fc';
          ctx.beginPath();
          ctx.moveTo(0, r * 0.8);
          ctx.lineTo(r * 0.18, 0);
          ctx.lineTo(-r * 0.18, 0);
          ctx.closePath();
          ctx.fill();
          ctx.font = `700 ${Math.round(r * 0.32)}px 'Noto Sans', sans-serif`;
          ctx.textAlign = 'center';
          ctx.fillText('N', 0, -r * 0.88 - 2);
          break;
        }
      }
      ctx.restore();
    }
  }

  /** A small picture of a place (from its panorama's middle). */
  thumb(node: TourNode): HTMLCanvasElement | null {
    const key = `${node.id}:${node.asset}:${node.view.pan}:${node.view.tilt}`;
    const have = this.thumbs.get(key);
    if (have) return have;
    const img = this.scene.image(node.asset);
    if (!img) {
      this.scene.pano(node.asset);
      return null;
    }
    const c = document.createElement('canvas');
    c.width = 192;
    c.height = 108;
    const g = c.getContext('2d')!;
    // The part of the picture around its start view.
    const cx = (((node.view.pan / 360) + 0.5) % 1) * img.width, cy = (0.5 - node.view.tilt / 180) * img.height;
    const sw = img.width * 0.25, sh = sw * (108 / 192);
    g.drawImage(img, Math.max(0, Math.min(img.width - sw, cx - sw / 2)), Math.max(0, Math.min(img.height - sh, cy - sh / 2)), sw, sh, 0, 0, 192, 108);
    this.thumbs.set(key, c);
    return c;
  }

  private drawThumbs(ctx: CanvasRenderingContext2D, x: number, y: number, ew: number, eh: number, u: number, accent: string) {
    const nodes = this.tour.nodes;
    if (nodes.length < 2) return;
    const th = eh - 8 * u, tw = th * (16 / 9);
    const gap = 8 * u;
    const total = nodes.length * (tw + gap) - gap;
    let sx = x + Math.max(0, (ew - total) / 2);
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, ew, eh);
    ctx.clip();
    for (const n of nodes) {
      const img = this.thumb(n);
      rr(ctx, sx, y + 4 * u, tw, th, 8 * u);
      ctx.fillStyle = '#161b22';
      ctx.fill();
      if (img) {
        ctx.save();
        rr(ctx, sx, y + 4 * u, tw, th, 8 * u);
        ctx.clip();
        ctx.drawImage(img, sx, y + 4 * u, tw, th);
        ctx.restore();
      }
      ctx.fillStyle = 'rgba(13,17,23,0.7)';
      ctx.fillRect(sx, y + 4 * u + th - 24 * u, tw, 24 * u);
      ctx.fillStyle = '#f0f6fc';
      ctx.font = `${Math.round(15 * u)}px 'Noto Sans', sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(n.title, sx + tw / 2, y + 4 * u + th - 12 * u, tw - 8 * u);
      if (n.id === this.node.id) {
        rr(ctx, sx, y + 4 * u, tw, th, 8 * u);
        ctx.strokeStyle = accent;
        ctx.lineWidth = 3 * u;
        ctx.stroke();
      }
      this.regions.push({ x: sx, y: y + 4 * u, w: tw, h: th, hit: { kind: 'thumb', node: n.id } });
      sx += tw + gap;
    }
    ctx.restore();
  }

  private image(asset: string): HTMLImageElement | null {
    if (!this.images.has(asset)) {
      this.images.set(asset, null);
      const url = this.host.url(asset);
      if (url) {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => this.images.set(asset, img);
        img.src = url;
      }
    }
    return this.images.get(asset) ?? null;
  }

  private drawMap(ctx: CanvasRenderingContext2D, x: number, y: number, ew: number, eh: number, u: number, accent: string) {
    const planId = this.node.plan?.id ?? this.tour.plans[0]?.id;
    const plan = this.tour.plans.find((p) => p.id === planId);
    if (!plan) return;
    const img = this.image(plan.asset);
    rr(ctx, x, y, ew, eh, 12 * u);
    ctx.fillStyle = alpha(this.tour.skin.color || '#0d1117', 0.8);
    ctx.fill();
    this.regions.push({ x, y, w: ew, h: eh, hit: { kind: 'panel' } });
    if (!img) return;
    const k = Math.min((ew - 16 * u) / img.width, (eh - 16 * u) / img.height);
    const iw = img.width * k, ih = img.height * k;
    const ix = x + (ew - iw) / 2, iy = y + (eh - ih) / 2;
    ctx.drawImage(img, ix, iy, iw, ih);
    for (const n of this.tour.nodes) {
      if (!n.plan || n.plan.id !== plan.id) continue;
      const mx = ix + n.plan.x * iw, my = iy + n.plan.y * ih;
      const cur = n.id === this.node.id;
      if (cur) {
        // The radar: which way we look and how wide.
        const head = ((this.view.pan - (n.north ?? 0)) * Math.PI) / 180;
        const half = edgeAngle(this.view.fov, this.size.w / this.size.h, this.proj);
        const R = 60 * u;
        ctx.beginPath();
        ctx.moveTo(mx, my);
        ctx.arc(mx, my, R, head - Math.PI / 2 - Math.min(half, 1.4), head - Math.PI / 2 + Math.min(half, 1.4));
        ctx.closePath();
        ctx.fillStyle = alpha(accent, 0.35);
        ctx.fill();
      }
      ctx.beginPath();
      ctx.arc(mx, my, (cur ? 9 : 7) * u, 0, Math.PI * 2);
      ctx.fillStyle = cur ? accent : '#f0f6fc';
      ctx.fill();
      ctx.strokeStyle = '#0d1117';
      ctx.lineWidth = 2 * u;
      ctx.stroke();
      this.regions.push({ x: mx - 14 * u, y: my - 14 * u, w: 28 * u, h: 28 * u, hit: { kind: 'marker', node: n.id } });
    }
  }

  private drawInfo(ctx: CanvasRenderingContext2D, w: number, h: number) {
    const hs = this.info!;
    const u = h / 1080;
    const pw = Math.min(w * 0.7, 1100 * u), x = (w - pw) / 2;
    const a = hs.action.type === 'info' ? hs.action : null;
    const pic = a?.image ? this.image(a.image) : null;
    const vid = this.infoVideo;
    ctx.save();
    ctx.font = `${Math.round(24 * u)}px 'Noto Sans', sans-serif`;
    const lines = wrapText(ctx, hs.text ?? '', pw - 64 * u).slice(0, 14);
    const mediaH = pic || vid ? Math.min(h * 0.45, 480 * u) : 0;
    const ph = 96 * u + lines.length * 34 * u + (mediaH ? mediaH + 24 * u : 0);
    const y = Math.max(20 * u, (h - ph) / 2);
    ctx.fillStyle = 'rgba(1,4,9,0.55)';
    ctx.fillRect(0, 0, w, h);
    rr(ctx, x, y, pw, ph, 18 * u);
    ctx.fillStyle = alpha(this.tour.skin.color || '#0d1117', 0.96);
    ctx.fill();
    ctx.fillStyle = '#f0f6fc';
    ctx.font = `700 ${Math.round(34 * u)}px 'Noto Sans', sans-serif`;
    ctx.textBaseline = 'middle';
    ctx.fillText(hs.title, x + 32 * u, y + 48 * u, pw - 140 * u);
    let ty = y + 96 * u;
    if (mediaH) {
      const src = (vid && vid.videoWidth ? vid : pic) as (CanvasImageSource & { width?: number; height?: number; videoWidth?: number; videoHeight?: number }) | null;
      const sw = (src as HTMLVideoElement)?.videoWidth || (src as HTMLImageElement)?.width || 1;
      const sh = (src as HTMLVideoElement)?.videoHeight || (src as HTMLImageElement)?.height || 1;
      const k = Math.min((pw - 64 * u) / sw, mediaH / sh);
      if (src) ctx.drawImage(src, x + (pw - sw * k) / 2, ty, sw * k, sh * k);
      ty += mediaH + 24 * u;
    }
    ctx.font = `${Math.round(24 * u)}px 'Noto Sans', sans-serif`;
    ctx.fillStyle = '#c9d1d9';
    lines.forEach((l, i) => ctx.fillText(l, x + 32 * u, ty + i * 34 * u + 12 * u));
    const cs = 56 * u;
    rr(ctx, x + pw - cs - 20 * u, y + 20 * u, cs, cs, 12 * u);
    ctx.fillStyle = '#30363d';
    ctx.fill();
    ctx.fillStyle = '#f0f6fc';
    ctx.font = `700 ${Math.round(28 * u)}px 'Noto Sans', sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillText('✕', x + pw - cs / 2 - 20 * u, y + 20 * u + cs / 2);
    ctx.restore();
    this.regions.push({ x: 0, y: 0, w, h, hit: { kind: 'close' } });
    this.regions.push({ x, y, w: pw, h: ph, hit: { kind: 'panel' } });
    this.regions.push({ x: x + pw - cs - 20 * u, y: y + 20 * u, w: cs, h: cs, hit: { kind: 'close' } });
  }

  private regionAt(x: number, y: number): Hit | null {
    for (let i = this.regions.length - 1; i >= 0; i--) {
      const r = this.regions[i];
      if (x >= r.x && y >= r.y && x <= r.x + r.w && y <= r.y + r.h) return r.hit;
    }
    return null;
  }

  // ---------------------------------------------------------------- input

  pointer(type: 'down' | 'move' | 'up' | 'cancel', x: number, y: number, id = 0) {
    const now = performance.now();
    this.lastInput = now;
    if (type === 'down' && this.tween && !this.planet) this.skipTween();
    if (this.autorotating && type === 'down') this.autorotating = false;
    if (type === 'down') {
      this.pointers.set(id, [x, y]);
      if (this.pointers.size === 2) {
        const [a, b] = [...this.pointers.values()];
        this.pinch = { d0: Math.hypot(a[0] - b[0], a[1] - b[1]) || 1, fov0: this.view.fov };
        this.drag = null;
        return;
      }
      this.drag = { x, y, t: now, moved: false, pid: id };
      this.vel = { pan: 0, tilt: 0 };
      return;
    }
    if (type === 'move') {
      if (this.pointers.has(id)) this.pointers.set(id, [x, y]);
      if (this.pinch && this.pointers.size >= 2) {
        const [a, b] = [...this.pointers.values()];
        const d = Math.hypot(a[0] - b[0], a[1] - b[1]) || 1;
        this.view.fov = this.clampFov(this.pinch.fov0 * (this.pinch.d0 / d));
        return;
      }
      if (this.drag && this.drag.pid === id) {
        const k = this.view.fov / this.size.h;
        const dx = x - this.drag.x, dy = y - this.drag.y;
        if (Math.abs(dx) + Math.abs(dy) > 4) this.drag.moved = true;
        if (this.drag.moved) {
          const inv = this.tour.controls.invert ? -1 : 1;
          this.view.pan -= dx * k * inv;
          this.view.tilt += dy * k * inv;
          const dt = Math.max(1, now - this.drag.t) / 1000;
          if (this.tour.controls.inertia !== false) this.vel = { pan: (-dx * k * inv) / dt * 0.6 + this.vel.pan * 0.4, tilt: ((dy * k * inv) / dt) * 0.6 + this.vel.tilt * 0.4 };
          this.drag.x = x;
          this.drag.y = y;
          this.drag.t = now;
          this.clamp();
        }
      } else if (!this.drag) {
        this.hover = this.hotspotAt(x, y)?.id ?? '';
      }
      return;
    }
    // up / cancel
    this.pointers.delete(id);
    if (this.pinch) {
      if (this.pointers.size < 2) this.pinch = null;
      return;
    }
    const d = this.drag;
    this.drag = null;
    if (!d || d.pid !== id) return;
    if (now - d.t > 120) this.vel = { pan: 0, tilt: 0 };
    if (d.moved || type === 'cancel') return;
    // A tap.
    const hit = this.regionAt(x, y);
    if (hit) {
      if (hit.kind === 'skin') this.skinAction(hit.action);
      else if (hit.kind === 'thumb' || hit.kind === 'marker') this.go(hit.node);
      else if (hit.kind === 'close') {
        this.info = null;
        this.infoVideo?.pause();
        this.infoVideo = null;
      }
      return;
    }
    const hs = this.hotspotAt(x, y);
    if (hs) this.press(hs);
  }

  wheel(dy: number) {
    this.lastInput = performance.now();
    this.skipTween();
    this.view.fov = this.clampFov(this.view.fov * Math.pow(1.0012, dy));
  }

  key(k: string) {
    this.lastInput = performance.now();
    if (k.startsWith('Arrow') || k === '+' || k === '=' || k === '-') this.skipTween();
    const step = this.view.fov / 10;
    if (k === 'ArrowLeft') this.view.pan -= step;
    else if (k === 'ArrowRight') this.view.pan += step;
    else if (k === 'ArrowUp') this.view.tilt += step;
    else if (k === 'ArrowDown') this.view.tilt -= step;
    else if (k === '+' || k === '=') this.view.fov = this.clampFov(this.view.fov / 1.15);
    else if (k === '-') this.view.fov = this.clampFov(this.view.fov * 1.15);
    else return false;
    this.clamp();
    return true;
  }

  /** Looking by turning the device (gyroscope): pan and tilt from the device's facing. */
  orient(pan: number, tilt: number) {
    this.lastInput = performance.now();
    this.view.pan = pan;
    this.view.tilt = tilt;
    this.clamp();
  }

  /** Seconds since anyone touched it. */
  idle(): number {
    return (performance.now() - this.lastInput) / 1000;
  }

  /** Back to the start (no one is there). */
  reset() {
    this.go(this.tour.start || this.tour.nodes[0]?.id || '', undefined, true);
    this.autorotating = false;
    this.info = null;
    this.lastInput = performance.now();
    this.intro();
  }

  // ---------------------------------------------------------------- sound

  private audio(): AudioContext | null {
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

  private voice(key: string, asset: string): Voice | null {
    let v = this.voices.get(key);
    if (v) return v;
    const url = this.host.url(asset);
    if (!url) return null;
    const el = new Audio(url);
    el.crossOrigin = 'anonymous';
    el.loop = true;
    v = { el, gain: null, pan: null };
    const ctx = this.audio();
    if (ctx && ctx.state === 'running') {
      try {
        const src = ctx.createMediaElementSource(el);
        v.gain = ctx.createGain();
        v.pan = ctx.createStereoPanner();
        src.connect(v.gain).connect(v.pan).connect(ctx.destination);
      } catch {
        v.gain = v.pan = null;
      }
    }
    void el.play().catch(() => {});
    this.voices.set(key, v);
    return v;
  }

  /** Sounds of this place, louder towards where they come from. */
  private sounds() {
    const on = this.soundOn && (this.host.audible?.() ?? true);
    const keep = new Set<string>();
    if (on) {
      const n = this.node;
      if (n.ambient?.asset) {
        const v = this.voice(`${n.id}:ambient`, n.ambient.asset);
        if (v) {
          keep.add(`${n.id}:ambient`);
          this.level(v, n.ambient.volume, 0);
        }
      }
      for (const s of n.sounds ?? []) {
        const key = `${n.id}:${s.id}`;
        const v = this.voice(key, s.asset);
        if (!v) continue;
        keep.add(key);
        v.el.loop = s.loop;
        const ang = angleBetween([this.view.pan, this.view.tilt], [s.pan, s.tilt]);
        const c = Math.max(0, Math.cos((ang * Math.PI) / 180));
        const g = s.volume * ((1 - s.focus) + s.focus * c * c);
        const rel = (wrap180(s.pan - this.view.pan) * Math.PI) / 180;
        this.level(v, g, Math.sin(rel) * Math.cos((s.tilt * Math.PI) / 180));
      }
    }
    for (const [k, v] of this.voices) {
      if (keep.has(k)) continue;
      v.el.pause();
      this.voices.delete(k);
    }
  }

  private level(v: Voice, gain: number, pan: number) {
    if (v.gain) {
      v.gain.gain.value = Math.max(0, gain);
      v.el.volume = 1;
    } else v.el.volume = Math.max(0, Math.min(1, gain));
    if (v.pan) v.pan.pan.value = Math.max(-1, Math.min(1, pan));
  }

  dispose() {
    for (const v of this.voices.values()) v.el.pause();
    this.voices.clear();
    this.infoVideo?.pause();
    void this.ctx?.close().catch(() => {});
    this.scene.dispose();
  }
}

function inside(p: [number, number], poly: [number, number][]): boolean {
  let k = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > p[1]) !== (yj > p[1]) && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) k = !k;
  }
  return k;
}
