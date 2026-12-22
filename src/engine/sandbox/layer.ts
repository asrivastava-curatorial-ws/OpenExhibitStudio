// Sandboxes in exhibits: the 'sandbox' scene layer (visitors build, play and press the on-screen controls; scripts
// can read and set exhibit variables; it starts over after a while without visitors) and sandbox clips in the mixer.

import * as THREE from 'three';
import type { Sandbox } from '../../shared/model';
import { CanvasLayer, type Frame, type PointerEv } from '../layers/base';
import { drawText } from '../text';
import { registerLiveExtension, type LiveRenderer } from '../live/registry';
import { SandboxSim, type SimHost } from './sim';
import { drawSandbox, toWorldPt, type View } from './draw';
import { SandboxTools } from './tools';
import { KioskUi, type KioskState } from './kiosk';
import type { P } from './geom';

/** The view a sandbox asks for, on a canvas of w × h (its zoom is for 1080 pixels high). */
export function sandboxView(s: Sandbox, w: number, h: number, extra?: { dx: number; dy: number; k: number }): View {
  const k = extra?.k ?? 1;
  return { x: s.view.x + (extra?.dx ?? 0), y: s.view.y + (extra?.dy ?? 0), zoom: (s.view.zoom * h * k) / 1080, w, h };
}

export class SandboxLayer extends CanvasLayer {
  interactive = true;
  protected animated = true;
  private sim: SandboxSim | null = null;
  private tools: SandboxTools | null = null;
  private ui = new KioskUi();
  private sbSig = '';
  private lastT = -1;
  private idleSince = performance.now();
  private touched = false;
  private view: View = { x: 0, y: 0, zoom: 60, w: 1, h: 1 };
  private pan = { dx: 0, dy: 0, k: 1 };
  private pointers = new Map<number, P>();
  private pinch: { d0: number; c0: P; pan: { dx: number; dy: number; k: number } } | null = null;
  private slider: { control: NonNullable<Sandbox['kiosk']>['controls'] extends (infer C)[] | undefined ? C : never; x: number; w: number } | null = null;
  private held = new Map<number, string>();
  private st: KioskState | null = null;
  private frame: Frame | null = null;
  private keys: ((e: KeyboardEvent) => void) | null = null;
  private pics = new Map<string, HTMLImageElement | null>();
  private lastCheck = 0;

  private sandbox(): Sandbox | undefined {
    return this.host.exhibit()?.sandboxes?.find((s) => s.id === this.layer.props.sandbox);
  }

  private simHost(): SimHost {
    return {
      exhibit: {
        get: (n) => this.frame?.vars?.[n],
        set: (n, v) => {
          if (this.host.primary?.() ?? true) this.host.act?.([{ type: 'set', var: n, value: { value: v } }]);
        },
        emit: (n, v) => {
          if (this.host.primary?.() ?? true) this.host.emit('event', n, v ?? null);
        },
      },
      sound: (asset, volume) => {
        if (!this.frame || !this.host.audible(this.frame.screen)) return;
        const url = this.host.assets.url(asset);
        if (!url) return;
        const a = new Audio(url);
        a.volume = Math.max(0, Math.min(1, volume));
        void a.play().catch(() => {});
      },
      log: (t, k) => (k === 'error' ? console.warn : console.info)(`[sandbox ${this.layer.name}]`, t),
    };
  }

  private build(s: Sandbox, editing: boolean) {
    this.sim = new SandboxSim(s, this.simHost());
    const sim = this.sim;
    this.tools = new SandboxTools({
      sim,
      view: () => this.view,
      style: () => ({ color: '', material: 'Default', layers: 'A' }),
      changed: () => void (this.touched = true),
      selection: () => [],
      select: () => {},
      kiosk: true,
    });
    const tools = s.kiosk?.tools ?? [];
    this.tools.tool = (tools[0] as SandboxTools['tool']) ?? 'drag';
    this.st = { sim, tools: this.tools, step: 0, done: new Set(), held: new Set() };
    this.pan = { dx: 0, dy: 0, k: 1 };
    this.touched = false;
    this.idleSince = performance.now();
    if (!editing && s.kiosk?.autoplay !== false && this.layer.props.autoplay !== false) sim.start();
  }

  private reset() {
    const s = this.sandbox();
    if (s) this.build(s, !!this.frame?.editing);
  }

  draw(ctx: CanvasRenderingContext2D, w: number, h: number, f: Frame) {
    this.frame = f;
    const s = this.sandbox();
    if (!s) {
      ctx.fillStyle = '#161b22';
      ctx.fillRect(0, 0, w, h);
      drawText(ctx, 'Physics sandbox\n(choose one in the layer settings)', 0, 0, w, h, { font: 'JetBrains Mono', size: Math.min(32, h / 8), weight: '600', color: '#8b949e', align: 'center', valign: 'middle', lineHeight: 1.4 });
      return;
    }
    const sig = JSON.stringify(s);
    if (sig !== this.sbSig || !this.sim) {
      this.sbSig = sig;
      this.build(s, f.editing);
    }
    const sim = this.sim!;
    this.listenKeys(!f.editing && this.layer.props.interactive !== false);
    // Time.
    const dt = this.lastT < 0 ? 0 : (f.t - this.lastT) / 1000;
    this.lastT = f.t;
    if (!f.editing) sim.advance(dt);
    // Visitors gone a while: start over.
    const idle = s.kiosk?.resetAfter ?? 120;
    const now = performance.now();
    if (!f.editing && idle > 0 && (this.touched || this.pan.k !== 1 || this.pan.dx || this.pan.dy) && now - this.idleSince > idle * 1000 && !this.pointers.size) this.reset();
    this.view = sandboxView(s, w, h, this.pan);
    drawSandbox(ctx, sim, this.view, { picture: (a) => this.picture(a), dpr: Math.max(1, h / 1080) });
    this.tools?.overlay(ctx, this.view, Math.max(1, h / 1080));
    if (this.layer.props.ui !== false && this.st) {
      // Lesson steps done?
      if (now - this.lastCheck > 500 && s.lesson?.steps.length) {
        this.lastCheck = now;
        const step = s.lesson.steps[this.st.step];
        if (step?.check && sim.check(step.check)) this.st.done.add(this.st.step);
      }
      this.ui.draw(ctx, w, h, this.st);
    }
  }

  private picture(asset: string): CanvasImageSource | null {
    if (!this.pics.has(asset)) {
      this.pics.set(asset, null);
      void this.host.assets.image(asset).then((img) => this.pics.set(asset, img)).catch(() => {});
    }
    return this.pics.get(asset) ?? null;
  }

  private world(x: number, y: number): P {
    return toWorldPt(this.view, [x, y]);
  }

  pointer(e: PointerEv, f: Frame) {
    if (f.editing || this.layer.props.interactive === false || !this.sim || !this.tools || !this.st) return;
    const sim = this.sim, tools = this.tools, st = this.st;
    const s = this.sandbox();
    this.idleSince = performance.now();
    const at: P = [e.x, e.y];
    if (e.type === 'down') {
      this.pointers.set(e.id, at);
      if (this.pointers.size === 2 && s?.kiosk?.pan !== false) {
        tools.cancel();
        const [a, b] = [...this.pointers.values()];
        this.pinch = { d0: Math.hypot(a[0] - b[0], a[1] - b[1]) || 1, c0: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], pan: { ...this.pan } };
        return;
      }
      if (this.pointers.size > 1) return;
      const hit = this.layer.props.ui !== false ? this.ui.hit(e.x, e.y) : null;
      if (hit) {
        switch (hit.kind) {
          case 'tool':
            tools.tool = hit.tool;
            break;
          case 'play':
            if (sim.running) sim.stop();
            else sim.start();
            break;
          case 'reset':
            this.reset();
            break;
          case 'lesson':
            st.step = hit.step;
            break;
          case 'part':
            this.touched = true;
            tools.grabPart(hit.part, this.world(e.x, e.y));
            break;
          case 'control': {
            const c = hit.control;
            this.touched = true;
            if (c.kind === 'slider') {
              this.slider = { control: c, x: hit.x, w: hit.w };
              this.setSlider(e.x);
            } else if (c.kind === 'switch') sim.control(c, !sim.controlValue(c));
            else {
              this.held.set(e.id, c.id);
              st.held.add(c.id);
              sim.control(c, true);
            }
            break;
          }
        }
        return;
      }
      this.touched = true;
      tools.down(this.world(e.x, e.y));
      return;
    }
    if (e.type === 'move') {
      if (this.pointers.has(e.id)) this.pointers.set(e.id, at);
      if (this.pinch && this.pointers.size >= 2 && s) {
        const [a, b] = [...this.pointers.values()];
        const d = Math.hypot(a[0] - b[0], a[1] - b[1]) || 1;
        const c: P = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
        const k = Math.max(0.3, Math.min(4, this.pinch.pan.k * (d / this.pinch.d0)));
        const zoom = (s.view.zoom * this.view.h * k) / 1080;
        this.pan = { k, dx: this.pinch.pan.dx - (c[0] - this.pinch.c0[0]) / zoom, dy: this.pinch.pan.dy + (c[1] - this.pinch.c0[1]) / zoom };
        return;
      }
      if (this.slider) {
        this.setSlider(e.x);
        return;
      }
      tools.move(this.world(e.x, e.y));
      return;
    }
    // up or cancel
    this.pointers.delete(e.id);
    if (this.pinch) {
      if (this.pointers.size < 2) this.pinch = null;
      return;
    }
    if (this.slider) {
      this.slider = null;
      return;
    }
    const held = this.held.get(e.id);
    if (held) {
      this.held.delete(e.id);
      st.held.delete(held);
      const c = s?.kiosk?.controls?.find((x) => x.id === held);
      if (c) sim.control(c, false);
      return;
    }
    if (e.type === 'cancel') tools.cancel();
    else tools.up(this.world(e.x, e.y));
  }

  private setSlider(x: number) {
    const sl = this.slider;
    if (!sl || !this.sim) return;
    const c = sl.control;
    const f = Math.max(0, Math.min(1, (x - sl.x) / (sl.w || 1)));
    const lo = c.min ?? 0, hi = c.max ?? 1;
    this.sim.control(c, lo + (hi - lo) * f);
  }

  hit(): boolean {
    return this.layer.props.interactive !== false;
  }

  private listenKeys(on: boolean) {
    if (on && !this.keys) {
      this.keys = (e: KeyboardEvent) => {
        const t = e.target as HTMLElement | null;
        if (t?.closest?.('input,textarea,select,[contenteditable]') || e.repeat) return;
        this.sim?.key(e.key, e.type === 'keydown');
        this.idleSince = performance.now();
      };
      window.addEventListener('keydown', this.keys);
      window.addEventListener('keyup', this.keys);
    } else if (!on && this.keys) {
      window.removeEventListener('keydown', this.keys);
      window.removeEventListener('keyup', this.keys);
      this.keys = null;
    }
  }

  dispose() {
    this.listenKeys(false);
    this.sim = null;
    super.dispose();
  }
}

// ---------------------------------------------------------------- mixer clips

interface Entry {
  sim: SandboxSim;
  sig: string;
  canvas: HTMLCanvasElement;
  tex: THREE.CanvasTexture;
  used: number;
  last: number;
  t: number;
}

function entries(live: LiveRenderer): Map<string, Entry> {
  let m = live.state.get('sandboxes') as Map<string, Entry> | undefined;
  if (!m) live.state.set('sandboxes', (m = new Map()));
  return m;
}

registerLiveExtension({
  sandboxTexture(live, id, time) {
    const s = live.doc()?.sandboxes?.find((x) => x.id === id);
    if (!s) return null;
    const map = entries(live);
    let e = map.get(id);
    const sig = JSON.stringify(s);
    if (!e || e.sig !== sig) {
      const canvas = e?.canvas ?? document.createElement('canvas');
      canvas.width = 1280;
      canvas.height = 720;
      const tex = e?.tex ?? new THREE.CanvasTexture(canvas);
      tex.flipY = false;
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.minFilter = THREE.LinearFilter;
      tex.generateMipmaps = false;
      const sim = new SandboxSim(s);
      sim.start();
      e = { sim, sig, canvas, tex, used: live.frame, last: -1, t: time };
      map.set(id, e);
    }
    e.used = live.frame;
    if (e.last !== live.frame) {
      e.last = live.frame;
      e.sim.advance((time - e.t) / 1000);
      e.t = time;
      const ctx = e.canvas.getContext('2d')!;
      drawSandbox(ctx, e.sim, sandboxView(s, e.canvas.width, e.canvas.height));
      e.tex.needsUpdate = true;
    }
    return { tex: e.tex, flip: false, w: e.canvas.width, h: e.canvas.height };
  },
  sweep(live) {
    const map = entries(live);
    for (const [id, e] of map) {
      if (live.frame - e.used > 600) {
        e.tex.dispose();
        map.delete(id);
      }
    }
  },
  dispose(live) {
    for (const e of entries(live).values()) e.tex.dispose();
    entries(live).clear();
  },
});
