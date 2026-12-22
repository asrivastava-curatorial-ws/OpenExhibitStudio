// Skies in exhibits: the 'sky' scene layer (a planetarium sky or dome master; visitors drag, zoom and tap things
// when the sky allows it; the show runs; back to the start after a while without visitors) and sky clips in the
// mixer.

import * as THREE from 'three';
import type { Sky } from '../../shared/model';
import { CanvasLayer, type Frame, type PointerEv } from '../layers/base';
import { drawText } from '../text';
import { registerLiveExtension, type LiveRenderer } from '../live/registry';
import { holoRenderer } from '../holo/holo';
import { SkyPlayer, type SkyHost } from './player';

/** Pictures by url, loaded once (landscapes). */
const images = new Map<string, HTMLImageElement>();
export function imageOf(url: string | null): HTMLImageElement | null {
  if (!url) return null;
  let img = images.get(url);
  if (!img) {
    img = new Image();
    img.crossOrigin = 'anonymous';
    img.src = url;
    images.set(url, img);
  }
  return img;
}

export class SkyLayer extends CanvasLayer {
  interactive = true;
  protected animated = true;
  private player: SkyPlayer | null = null;
  private skySig = '\u0000';
  private frame: Frame | null = null;
  private lastCmd = -1;

  private sky(): Sky | undefined {
    return this.host.exhibit()?.skies?.find((s) => s.id === this.layer.props.sky);
  }

  private skyHost(): SkyHost {
    return {
      image: (a) => imageOf(this.host.exhibit()?.assets[a] ? this.host.assets.url(a) : null),
      play: (a) => {
        if (!this.frame || !this.host.audible(this.frame.screen)) return;
        const url = this.host.exhibit()?.assets[a] ? this.host.assets.url(a) : null;
        if (url) void new Audio(url).play().catch(() => {});
      },
    };
  }

  draw(ctx: CanvasRenderingContext2D, w: number, h: number, f: Frame) {
    this.frame = f;
    const s = this.sky();
    if (!s) {
      ctx.fillStyle = '#0d1117';
      ctx.fillRect(0, 0, w, h);
      drawText(ctx, 'Sky\n(choose one in the layer settings)', 0, 0, w, h, { font: 'JetBrains Mono', size: Math.min(32, h / 8), weight: '600', color: '#8b949e', align: 'center', valign: 'middle', lineHeight: 1.4 });
      return;
    }
    const sig = JSON.stringify(s);
    const p = this.layer.props;
    if (!this.player) {
      this.player = new SkyPlayer(s, this.skyHost(), {
        interactive: p.interactive !== false && s.kiosk.interactive, info: s.kiosk.info, buttons: s.kiosk.buttons, autoplay: !f.editing,
      });
    } else if (sig !== this.skySig) this.player.setSky(s);
    this.skySig = sig;
    const pl = this.player;
    if (!f.editing) {
      // Exhibit actions (play, pause, restart, go to a step number or an object by name) and cues.
      const cmd = f.state?.media?.[this.layer.id];
      if (cmd && cmd.at !== this.lastCmd) {
        this.lastCmd = cmd.at;
        const arg = cmd.frame !== undefined ? String(cmd.frame) : '';
        if (cmd.cmd === 'play') pl.show ? (pl.show.playing = true) : pl.play(0);
        else if (cmd.cmd === 'pause') pl.show && (pl.show.playing = false);
        else if (cmd.cmd === 'restart') pl.play(0);
        else if (cmd.cmd === 'gotoPlay' || cmd.cmd === 'gotoStop') {
          if (/^\d+$/.test(arg)) {
            pl.play(Math.max(0, Number(arg) - 1));
            if (cmd.cmd === 'gotoStop' && pl.show) pl.show.playing = false;
          } else if (arg) pl.goto(arg);
        }
      }
      pl.update();
      const after = s.kiosk.resetAfter ?? 0;
      if (after > 0 && pl.idle() > after && (pl.sel || pl.show?.index || JSON.stringify(pl.view) !== JSON.stringify(s.view))) pl.reset();
    } else pl.update();
    pl.draw(ctx, w, h, holoRenderer());
  }

  pointer(e: PointerEv, f: Frame) {
    if (f.editing || this.layer.props.interactive === false || !this.player) return;
    this.player.pointer(e.type, e.x, e.y, e.id);
  }

  hit(): boolean {
    return this.layer.props.interactive !== false;
  }

  dispose() {
    this.player?.dispose();
    this.player = null;
    super.dispose();
  }
}

// ---------------------------------------------------------------- mixer clips

interface Entry {
  player: SkyPlayer;
  sig: string;
  canvas: HTMLCanvasElement;
  tex: THREE.CanvasTexture;
  used: number;
  last: number;
}

function entries(live: LiveRenderer): Map<string, Entry> {
  let m = live.state.get('skies') as Map<string, Entry> | undefined;
  if (!m) live.state.set('skies', (m = new Map()));
  return m;
}

registerLiveExtension({
  skyTexture(live, id) {
    const s = live.doc()?.skies?.find((x) => x.id === id);
    if (!s) return null;
    const map = entries(live);
    let e = map.get(id);
    const sig = JSON.stringify(s);
    if (!e) {
      const canvas = document.createElement('canvas');
      canvas.width = s.dome.on ? 2048 : 1920;
      canvas.height = s.dome.on ? 2048 : 1080;
      const tex = new THREE.CanvasTexture(canvas);
      tex.flipY = false;
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.minFilter = THREE.LinearFilter;
      tex.generateMipmaps = false;
      const player = new SkyPlayer(s, { image: (a) => imageOf(live.doc()?.assets[a] ? live.host.assets.url(a) : null) }, { interactive: false, info: false, autoplay: true });
      e = { player, sig, canvas, tex, used: live.frame, last: -1 };
      map.set(id, e);
    } else if (e.sig !== sig) {
      e.sig = sig;
      e.player.setSky(s);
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
