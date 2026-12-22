// Fulldome masters in exhibits: the 'dome' scene layer (square; the projectors of a dome take their parts of it
// through Mapping) and dome clips in the mixer.

import * as THREE from 'three';
import type { Dome } from '../../shared/model';
import { CanvasLayer, type Frame } from '../layers/base';
import { drawText } from '../text';
import { registerLiveExtension, type LiveRenderer } from '../live/registry';
import { holoRenderer } from '../holo/holo';
import { DomeView } from './dome';
import { imageOf } from './layer';

export class DomeLayer extends CanvasLayer {
  protected animated = true;
  private view: DomeView | null = null;
  private t0 = -1;

  private dome(): Dome | undefined {
    return this.host.exhibit()?.domes?.find((d) => d.id === this.layer.props.dome);
  }

  draw(ctx: CanvasRenderingContext2D, w: number, h: number, f: Frame) {
    const d = this.dome();
    if (!d) {
      ctx.fillStyle = '#0d1117';
      ctx.fillRect(0, 0, w, h);
      drawText(ctx, 'Fulldome master\n(choose one in the layer settings)', 0, 0, w, h, { font: 'JetBrains Mono', size: Math.min(32, h / 8), weight: '600', color: '#8b949e', align: 'center', valign: 'middle', lineHeight: 1.4 });
      return;
    }
    this.view ??= new DomeView(() => this.host.exhibit(), (a) => this.host.assets.url(a), (a) => imageOf(this.host.exhibit()?.assets[a] ? this.host.assets.url(a) : null));
    const now = performance.now() / 1000;
    if (this.t0 < 0) this.t0 = now;
    const size = Math.max(2, Math.round(Math.min(w, h)));
    ctx.save();
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, w, h);
    ctx.translate((w - size) / 2, (h - size) / 2);
    this.view.draw(ctx, size, d, holoRenderer(), f.editing ? 0 : now - this.t0);
    ctx.restore();
  }

  dispose() {
    this.view?.dispose();
    this.view = null;
    super.dispose();
  }
}

interface Entry {
  view: DomeView;
  canvas: HTMLCanvasElement;
  tex: THREE.CanvasTexture;
  used: number;
  last: number;
  t0: number;
}

function entries(live: LiveRenderer): Map<string, Entry> {
  let m = live.state.get('domes') as Map<string, Entry> | undefined;
  if (!m) live.state.set('domes', (m = new Map()));
  return m;
}

registerLiveExtension({
  domeTexture(live, id) {
    const d = live.doc()?.domes?.find((x) => x.id === id);
    if (!d) return null;
    const map = entries(live);
    let e = map.get(id);
    if (!e) {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 2048;
      const tex = new THREE.CanvasTexture(canvas);
      tex.flipY = false;
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.minFilter = THREE.LinearFilter;
      tex.generateMipmaps = false;
      const view = new DomeView(() => live.doc(), (a) => live.host.assets.url(a), (a) => imageOf(live.doc()?.assets[a] ? live.host.assets.url(a) : null));
      e = { view, canvas, tex, used: live.frame, last: -1, t0: performance.now() / 1000 };
      map.set(id, e);
    }
    e.used = live.frame;
    if (e.last !== live.frame) {
      e.last = live.frame;
      e.view.draw(e.canvas.getContext('2d')!, e.canvas.width, d, holoRenderer(), performance.now() / 1000 - e.t0);
      e.tex.needsUpdate = true;
    }
    return { tex: e.tex, flip: false, w: e.canvas.width, h: e.canvas.height };
  },
  sweep(live) {
    const map = entries(live);
    for (const [id, e] of map) {
      if (live.frame - e.used > 600) {
        e.view.dispose();
        e.tex.dispose();
        map.delete(id);
      }
    }
  },
  dispose(live) {
    for (const e of entries(live).values()) {
      e.view.dispose();
      e.tex.dispose();
    }
    entries(live).clear();
  },
});
