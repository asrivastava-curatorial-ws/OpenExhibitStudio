// Sketches in exhibits: the 'sketch' scene layer (touch, mouse and keys reach the sketch; it can read and set
// exhibit variables) and sketch clips in the mixer (pictures only).

import * as THREE from 'three';
import type { Sketch } from '../../shared/model';
import { CanvasLayer, type Frame, type PointerEv } from '../layers/base';
import { fitRect } from '../assets';
import { drawText } from '../text';
import { registerLiveExtension, type LiveRenderer } from '../live/registry';
import { assetFor } from '../anim/players';
import { sketchSignature, startSketch, type SketchHost, type SketchRun } from './runtime';

export class SketchLayer extends CanvasLayer {
  interactive = true;
  protected animated = true;
  private run: SketchRun | null = null;
  private starting: Promise<void> | null = null;
  private code = '';
  private frame: Frame | null = null;
  private box: [number, number, number, number] = [0, 0, 1, 1];
  private keys: ((e: KeyboardEvent) => void) | null = null;
  private born = performance.now();
  private early: (() => void)[] = [];

  private sketch(): Sketch | undefined {
    return this.host.exhibit()?.sketches?.find((s) => s.id === this.layer.props.sketch);
  }

  /** One window talks to the exhibit (see the animation layer): early calls wait a moment for it to know. */
  private talk(fn: () => void) {
    if (!this.frame || this.frame.editing) return;
    if (this.host.primary?.() ?? true) {
      const list = this.early;
      this.early = [];
      for (const f of list) f();
      fn();
    } else if (performance.now() - this.born < 5000) this.early.push(fn);
  }

  private sketchHost(): SketchHost {
    return {
      asset: (name) => {
        const a = assetFor(this.host.exhibit()?.assets, name);
        return a ? this.host.assets.url(a.id) : null;
      },
      vars: () => this.frame?.vars ?? {},
      set: (name, value) => this.talk(() => this.host.act?.([{ type: 'set', var: name, value: { value } }])),
      emit: (name, value) => this.talk(() => this.host.emit('event', name, value)),
      log: (e) => (e.kind === 'error' ? console.warn : console.info)(`[sketch ${this.layer.name}]${e.file ? ` ${e.file}:${e.line}` : ''}`, e.text),
    };
  }

  draw(ctx: CanvasRenderingContext2D, w: number, h: number, f: Frame) {
    this.frame = f;
    const s = this.sketch();
    const p = this.layer.props;
    if (p.background !== false) {
      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, w, h);
    }
    if (!s) {
      ctx.fillStyle = '#161b22';
      ctx.fillRect(0, 0, w, h);
      drawText(ctx, 'Sketch\n(choose one in the layer settings)', 0, 0, w, h, { font: 'JetBrains Mono', size: Math.min(32, h / 8), weight: '600', color: '#8b949e', align: 'center', valign: 'middle', lineHeight: 1.4 });
      return;
    }
    const sig = sketchSignature(s);
    if (sig !== this.code && !this.starting) {
      this.code = sig;
      this.run?.stop();
      this.run = null;
      this.starting = startSketch(s, this.sketchHost()).then((r) => {
        if (this.code === sig) this.run = r;
        else r.stop();
      }).catch((e) => console.warn('[sketch]', e)).finally(() => (this.starting = null));
    }
    this.listenKeys(!f.editing && p.interactive !== false);
    const run = this.run;
    const c = run?.canvas;
    if (!run || !c || !c.width) return;
    run.poll();
    const [sw, sh] = run.size;
    const [x, y, dw, dh] = fitRect(p.fit || 'contain', sw, sh, w, h);
    this.box = [x, y, dw, dh];
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, w, h);
    ctx.clip();
    ctx.drawImage(c, x, y, dw, dh);
    ctx.restore();
  }

  private toSketch(x: number, y: number): [number, number] {
    const run = this.run;
    if (!run) return [x, y];
    const [sw, sh] = run.size;
    const [bx, by, bw, bh] = this.box;
    return [((x - bx) * sw) / bw, ((y - by) * sh) / bh];
  }

  pointer(e: PointerEv, f: Frame) {
    if (f.editing || this.layer.props.interactive === false || !this.run) return;
    const [x, y] = this.toSketch(e.x, e.y);
    if (e.type === 'cancel') this.run.pointer('up', x, y, 0, e.id);
    else this.run.pointer(e.type, x, y, 0, e.id);
  }

  hit(x: number, y: number): boolean {
    if (this.layer.props.interactive === false) return false;
    const [bx, by, bw, bh] = this.box;
    return x >= bx && y >= by && x <= bx + bw && y <= by + bh;
  }

  /** Keys reach the sketch while it is shown (and visitors may use it). */
  private listenKeys(on: boolean) {
    if (on && !this.keys) {
      this.keys = (e: KeyboardEvent) => {
        const t = e.target as HTMLElement | null;
        if (t?.closest?.('input,textarea,select,[contenteditable]')) return;
        this.run?.key(e.type === 'keydown' ? 'down' : 'up', e);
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
    this.run?.stop();
    this.run = null;
    this.code = '\u0000';
    super.dispose();
  }
}

// ---------------------------------------------------------------- mixer clips

interface Entry {
  run: SketchRun | null;
  sig: string;
  canvas: HTMLCanvasElement;
  tex: THREE.CanvasTexture;
  used: number;
  last: number;
}

function entries(live: LiveRenderer): Map<string, Entry> {
  let m = live.state.get('sketches') as Map<string, Entry> | undefined;
  if (!m) live.state.set('sketches', (m = new Map()));
  return m;
}

registerLiveExtension({
  sketchTexture(live, id) {
    const s = live.doc()?.sketches?.find((x) => x.id === id);
    if (!s) return null;
    const map = entries(live);
    let e = map.get(id);
    if (!e) {
      const canvas = document.createElement('canvas');
      const tex = new THREE.CanvasTexture(canvas);
      tex.flipY = false;
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.minFilter = THREE.LinearFilter;
      tex.generateMipmaps = false;
      e = { run: null, sig: '', canvas, tex, used: live.frame, last: -1 };
      map.set(id, e);
    }
    e.used = live.frame;
    const sig = sketchSignature(s);
    if (sig !== e.sig) {
      e.sig = sig;
      e.run?.stop();
      e.run = null;
      const entry = e;
      const host: SketchHost = {
        asset: (name) => {
          const a = assetFor(live.doc()?.assets, name);
          return a ? live.host.assets.url(a.id) : null;
        },
        vars: () => live.host.frameBase(live.t, 0).vars ?? {},
        log: (x) => (x.kind === 'error' ? console.warn : console.info)(`[sketch ${s.name}]`, x.text),
      };
      startSketch(s, host).then((r) => {
        if (entry.sig === sig && map.get(id) === entry) entry.run = r;
        else r.stop();
      }).catch((err) => console.warn('[sketch]', err));
    }
    const c = e.run?.canvas;
    if (!c || !c.width) return null;
    if (e.last !== live.frame) {
      e.last = live.frame;
      if (e.canvas.width !== c.width || e.canvas.height !== c.height) {
        e.canvas.width = c.width;
        e.canvas.height = c.height;
        e.tex.dispose();
        e.tex = new THREE.CanvasTexture(e.canvas);
        e.tex.flipY = false;
        e.tex.colorSpace = THREE.SRGBColorSpace;
        e.tex.minFilter = THREE.LinearFilter;
        e.tex.generateMipmaps = false;
      }
      const g = e.canvas.getContext('2d')!;
      g.clearRect(0, 0, c.width, c.height);
      g.drawImage(c, 0, 0);
      e.tex.needsUpdate = true;
    }
    return { tex: e.tex, flip: false, w: e.canvas.width, h: e.canvas.height };
  },
  sweep(live) {
    const map = entries(live);
    for (const [id, e] of map) {
      if (live.frame - e.used > 600) {
        e.run?.stop();
        e.tex.dispose();
        map.delete(id);
      }
    }
  },
  dispose(live) {
    for (const e of entries(live).values()) {
      e.run?.stop();
      e.tex.dispose();
    }
    entries(live).clear();
  },
});
