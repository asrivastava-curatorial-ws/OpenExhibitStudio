// Virtual tours in exhibits: the 'tour' scene layer (visitors look round by dragging, pinch to zoom, tap hotspots
// and the skin; it goes back to the start after a while without visitors) and tour clips in the mixer.

import * as THREE from 'three';
import type { Tour } from '../../shared/model';
import { CanvasLayer, type Frame, type PointerEv } from '../layers/base';
import { drawText } from '../text';
import { registerLiveExtension, type LiveRenderer } from '../live/registry';
import { holoRenderer } from '../holo/holo';
import { TourPlayer, type TourHost } from './player';

export class TourLayer extends CanvasLayer {
  interactive = true;
  protected animated = true;
  private player: TourPlayer | null = null;
  private tourSig = '\u0000';
  private frame: Frame | null = null;
  private keys: ((e: KeyboardEvent) => void) | null = null;

  private tour(): Tour | undefined {
    return this.host.exhibit()?.tours?.find((t) => t.id === this.layer.props.tour);
  }

  private tourHost(): TourHost {
    const ex = () => this.host.exhibit();
    return {
      source: (a) => {
        const asset = ex()?.assets[a];
        const url = asset ? this.host.assets.url(a) : null;
        return url ? { url, video: asset!.kind === 'video' } : null;
      },
      url: (a) => (ex()?.assets[a] ? this.host.assets.url(a) : null),
      asset: (a) => ex()?.assets[a],
      act: (actions) => {
        if (this.host.primary?.() ?? true) this.host.act?.(actions);
      },
      open: (url) => void window.open(url, '_blank', 'noopener'),
      audible: () => !!this.frame && this.host.audible(this.frame.screen),
    };
  }

  draw(ctx: CanvasRenderingContext2D, w: number, h: number, f: Frame) {
    this.frame = f;
    const t = this.tour();
    if (!t || !t.nodes.length) {
      ctx.fillStyle = '#161b22';
      ctx.fillRect(0, 0, w, h);
      drawText(ctx, 'Virtual tour\n(choose one in the layer settings)', 0, 0, w, h, { font: 'JetBrains Mono', size: Math.min(32, h / 8), weight: '600', color: '#8b949e', align: 'center', valign: 'middle', lineHeight: 1.4 });
      return;
    }
    const sig = JSON.stringify(t);
    if (!this.player) this.player = new TourPlayer(t, this.tourHost(), { skin: this.layer.props.skin !== false });
    else if (sig !== this.tourSig) this.player.setTour(t);
    this.tourSig = sig;
    const p = this.player;
    this.listenKeys(!f.editing && this.layer.props.interactive !== false);
    if (!f.editing) {
      p.update();
      if ((t.resetAfter ?? 0) > 0 && p.idle() > t.resetAfter! && (p.node.id !== (t.start || t.nodes[0].id))) p.reset();
    }
    p.draw(ctx, w, h, holoRenderer());
  }

  pointer(e: PointerEv, f: Frame) {
    if (f.editing || this.layer.props.interactive === false || !this.player) return;
    this.player.pointer(e.type, e.x, e.y, e.id);
  }

  hit(): boolean {
    return this.layer.props.interactive !== false;
  }

  private listenKeys(on: boolean) {
    if (on && !this.keys) {
      this.keys = (e: KeyboardEvent) => {
        const t = e.target as HTMLElement | null;
        if (t?.closest?.('input,textarea,select,[contenteditable]')) return;
        if (this.player?.key(e.key)) e.preventDefault();
      };
      window.addEventListener('keydown', this.keys);
    } else if (!on && this.keys) {
      window.removeEventListener('keydown', this.keys);
      this.keys = null;
    }
  }

  dispose() {
    this.listenKeys(false);
    this.player?.dispose();
    this.player = null;
    super.dispose();
  }
}

// ---------------------------------------------------------------- mixer clips

interface Entry {
  player: TourPlayer;
  sig: string;
  canvas: HTMLCanvasElement;
  tex: THREE.CanvasTexture;
  used: number;
  last: number;
}

function entries(live: LiveRenderer): Map<string, Entry> {
  let m = live.state.get('tours') as Map<string, Entry> | undefined;
  if (!m) live.state.set('tours', (m = new Map()));
  return m;
}

registerLiveExtension({
  tourTexture(live, id) {
    const t = live.doc()?.tours?.find((x) => x.id === id);
    if (!t || !t.nodes.length) return null;
    const map = entries(live);
    let e = map.get(id);
    const sig = JSON.stringify(t);
    if (!e) {
      const canvas = document.createElement('canvas');
      canvas.width = 1920;
      canvas.height = 1080;
      const tex = new THREE.CanvasTexture(canvas);
      tex.flipY = false;
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.minFilter = THREE.LinearFilter;
      tex.generateMipmaps = false;
      const doc = () => live.doc();
      const player = new TourPlayer(t, {
        source: (a) => {
          const asset = doc()?.assets[a];
          const url = asset ? live.host.assets.url(a) : null;
          return url ? { url, video: asset!.kind === 'video' } : null;
        },
        url: (a) => (doc()?.assets[a] ? live.host.assets.url(a) : null),
        asset: (a) => doc()?.assets[a],
        audible: () => false,
      }, { skin: false, intro: false });
      player.autorotating = true;
      e = { player, sig, canvas, tex, used: live.frame, last: -1 };
      map.set(id, e);
    } else if (e.sig !== sig) {
      e.sig = sig;
      e.player.setTour(t);
    }
    e.used = live.frame;
    if (e.last !== live.frame) {
      e.last = live.frame;
      e.player.update();
      e.player.draw(e.canvas.getContext('2d')!, e.canvas.width, e.canvas.height, holoRenderer());
      e.tex.needsUpdate = true;
    }
    return { tex: e.tex, flip: false, w: e.canvas.width, h: e.canvas.height };
  },
  sweep(live) {
    const map = entries(live);
    for (const [id, e] of map) {
      if (live.frame - e.used > 600) {
        e.player.dispose();
        e.tex.dispose();
        map.delete(id);
      }
    }
  },
  dispose(live) {
    for (const e of entries(live).values()) {
      e.player.dispose();
      e.tex.dispose();
    }
    entries(live).clear();
  },
});
