// Holograms in exhibits: the 'hologram' scene layer and hologram clips in the mixer. Each draws with the page's
// one hologram renderer and copies the picture out.

import * as THREE from 'three';
import type { Hologram } from '../../shared/model';
import { CanvasLayer, type Frame } from '../layers/base';
import { drawText } from '../text';
import { registerLiveExtension, type LiveRenderer } from '../live/registry';
import { HoloScene, holoRenderer, type HoloEnv } from './holo';

/** The page's cameras and person masks, for holograms that show a camera. */
async function cameraEnv(): Promise<HoloEnv['camera']> {
  const m = await import('../layers/media');
  return (device: string) => {
    const s = m.openCamera(device);
    return { video: s.video, mask: () => m.cameraMask(device), close: () => m.closeCamera(device) };
  };
}

let cameras: HoloEnv['camera'] | undefined;
void cameraEnv().then((c) => (cameras = c)).catch(() => {});

export function holoEnv(url: (asset: string) => string | null, name: (asset: string) => string): HoloEnv {
  return { url, name, camera: (d) => cameras!(d) };
}

export class HologramLayer extends CanvasLayer {
  protected animated = true;
  private holo: HoloScene | null = null;
  private holoSig = '';

  private hologram(): Hologram | undefined {
    return this.host.exhibit()?.holograms?.find((x) => x.id === this.layer.props.hologram);
  }

  draw(ctx: CanvasRenderingContext2D, w: number, h: number, f: Frame) {
    const hg = this.hologram();
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, w, h);
    if (!hg) {
      drawText(ctx, 'Hologram\n(choose one in the layer settings)', 0, 0, w, h, { font: 'JetBrains Mono', size: Math.min(32, h / 8), weight: '600', color: '#8b949e', align: 'center', valign: 'middle', lineHeight: 1.4 });
      return;
    }
    if (!this.holo) {
      const ex = () => this.host.exhibit();
      this.holo = new HoloScene(hg, holoEnv((a) => (ex()?.assets[a] ? this.host.assets.url(a) : null), (a) => ex()?.assets[a]?.name ?? 'model.glb'));
    }
    const sig = JSON.stringify(hg);
    if (sig !== this.holoSig) {
      this.holoSig = sig;
      this.holo.setHologram(hg);
    }
    const r = holoRenderer();
    this.holo.render(r, f.t / 1000);
    const c = r.domElement;
    // The output fills the layer (a hologram's screen is the layer).
    const s = Math.min(w / c.width, h / c.height);
    const dw = c.width * s, dh = c.height * s;
    ctx.drawImage(c, (w - dw) / 2, (h - dh) / 2, dw, dh);
    if (this.holo.status) drawText(ctx, this.holo.status, 0, 0, w, h, { font: 'JetBrains Mono', size: Math.min(24, h / 12), weight: '600', color: '#8b949e', align: 'center', valign: 'middle', lineHeight: 1.4 });
  }

  dispose() {
    this.holo?.dispose();
    this.holo = null;
    super.dispose();
  }
}

// ---------------------------------------------------------------- mixer clips

interface Entry {
  holo: HoloScene;
  sig: string;
  canvas: HTMLCanvasElement;
  tex: THREE.CanvasTexture;
  used: number;
  last: number;
}

function entries(live: LiveRenderer): Map<string, Entry> {
  let m = live.state.get('holograms') as Map<string, Entry> | undefined;
  if (!m) live.state.set('holograms', (m = new Map()));
  return m;
}

registerLiveExtension({
  hologramTexture(live, id, time) {
    const hg = live.doc()?.holograms?.find((x) => x.id === id);
    if (!hg) return null;
    const map = entries(live);
    let e = map.get(id);
    if (!e) {
      const canvas = document.createElement('canvas');
      const tex = new THREE.CanvasTexture(canvas);
      tex.flipY = false;
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.minFilter = THREE.LinearFilter;
      tex.generateMipmaps = false;
      const holo = new HoloScene(hg, holoEnv((a) => (live.doc()?.assets[a] ? live.host.assets.url(a) : null), (a) => live.doc()?.assets[a]?.name ?? 'model.glb'));
      e = { holo, sig: JSON.stringify(hg), canvas, tex, used: live.frame, last: -1 };
      map.set(id, e);
    }
    e.used = live.frame;
    const sig = JSON.stringify(hg);
    if (sig !== e.sig) {
      e.sig = sig;
      e.holo.setHologram(hg);
    }
    if (e.last !== live.frame) {
      e.last = live.frame;
      const r = holoRenderer();
      e.holo.render(r, time);
      const c = r.domElement;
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
      e.canvas.getContext('2d')!.drawImage(c, 0, 0);
      e.tex.needsUpdate = true;
    }
    return { tex: e.tex, flip: false, w: e.canvas.width, h: e.canvas.height };
  },
  sweep(live) {
    const map = entries(live);
    for (const [id, e] of map) {
      if (live.frame - e.used > 600) {
        e.holo.dispose();
        e.tex.dispose();
        map.delete(id);
      }
    }
  },
  dispose(live) {
    for (const e of entries(live).values()) {
      e.holo.dispose();
      e.tex.dispose();
    }
    entries(live).clear();
  },
});
