// SWF movies (played by Ruffle) and Shockwave movies (played by dirplayer-rs) inside exhibits.
// Interactive layers sit on top of the picture as a player page, so visitors use the movie
// directly; "picture" layers and mixer clips copy the player's frames into the picture instead,
// so they can be mapped, warped and blended like anything else (no touch then).

import * as THREE from 'three';
import { CanvasLayer, type Frame } from './base';
import { fitRect } from '../assets';
import { drawText } from '../text';
import { registerLiveExtension, type LiveRenderer } from '../live/registry';

type Kind = 'swf' | 'shockwave';

export function playerPage(kind: Kind, src: string, p: Record<string, any>, picture: boolean): string {
  const q = new URLSearchParams({ src });
  if (kind === 'swf') {
    q.set('scale', p.scale || 'showAll');
    if (p.quality) q.set('quality', p.quality);
    if (p.transparent) q.set('transparent', '1');
  } else {
    q.set('w', String(p.stageWidth || 640));
    q.set('h', String(p.stageHeight || 480));
  }
  if (p.background) q.set('bg', p.background);
  if (picture) q.set('mode', 'picture');
  return `/players/${kind === 'swf' ? 'swf' : 'dcr'}.html?${q.toString()}`;
}

function hiddenFrame(url: string, w: number, h: number): HTMLIFrameElement {
  const f = document.createElement('iframe');
  f.src = url;
  f.setAttribute('allow', 'autoplay');
  // Drawn (so the player keeps running) but not seen: its frames are copied into the picture.
  f.style.cssText = `position:fixed;left:0;top:0;width:${w}px;height:${h}px;border:0;opacity:0;pointer-events:none;z-index:-1`;
  document.body.appendChild(f);
  return f;
}

function playerCanvas(f: HTMLIFrameElement | null): HTMLCanvasElement | null {
  try {
    const c = (f?.contentWindow as any)?.oexCanvas?.();
    return c && c.width > 0 && c.height > 0 ? c : null;
  } catch {
    return null;
  }
}

abstract class MovieLayer extends CanvasLayer {
  protected abstract kind: Kind;
  interactive = true;
  protected animated = true;
  private frame: HTMLIFrameElement | null = null;
  private url = '';
  private lastCmd = 0;
  private picture = false;

  draw(ctx: CanvasRenderingContext2D, w: number, h: number, f: Frame) {
    const p = this.layer.props;
    const a = this.host.assets.asset(p.asset);
    const label = this.kind === 'swf' ? 'SWF movie' : 'Shockwave movie';
    if (f.editing || !a) {
      ctx.fillStyle = '#161b22';
      ctx.fillRect(0, 0, w, h);
      drawText(ctx, `${label}\n${a?.name ?? 'no file chosen'}`, 0, 0, w, h, { font: 'JetBrains Mono', size: Math.min(32, h / 8), weight: '600', color: '#8b949e', align: 'center', valign: 'middle', lineHeight: 1.4 });
      return;
    }
    const picture = p.mode === 'picture';
    const url = playerPage(this.kind, this.host.assets.url(p.asset), p, picture);
    if (url !== this.url || picture !== this.picture) {
      this.close();
      this.url = url;
      this.picture = picture;
      if (picture) this.frame = hiddenFrame(url, Math.round(w), Math.round(h));
      else {
        const el = document.createElement('iframe');
        el.src = url;
        el.setAttribute('allow', 'autoplay');
        el.style.border = '0';
        el.style.background = 'transparent';
        this.frame = el;
        this.host.overlay(this.layer, el);
      }
    }
    const cmd = f.state?.media?.[this.layer.id];
    if (cmd && cmd.at !== this.lastCmd) {
      this.lastCmd = cmd.at;
      this.frame?.contentWindow?.postMessage({ oex: 'player', cmd: cmd.cmd === 'gotoPlay' ? 'play' : cmd.cmd === 'gotoStop' ? 'pause' : cmd.cmd }, '*');
    }
    if (picture && this.frame) {
      this.frame.style.width = `${Math.round(w)}px`;
      this.frame.style.height = `${Math.round(h)}px`;
    }
    ctx.fillStyle = p.background || '#000';
    ctx.fillRect(0, 0, w, h);
    const c = picture ? playerCanvas(this.frame) : null;
    if (c) {
      const [x, y, dw, dh] = fitRect('contain', c.width, c.height, w, h);
      ctx.drawImage(c, x, y, dw, dh);
    }
  }

  private close() {
    if (!this.frame) return;
    if (this.picture) this.frame.remove();
    else this.host.overlay(this.layer, null);
    this.frame = null;
  }

  dispose() {
    this.close();
    super.dispose();
  }
}

export class SwfLayer extends MovieLayer {
  protected kind: Kind = 'swf';
}

export class ShockwaveLayer extends MovieLayer {
  protected kind: Kind = 'shockwave';
}

// ---------------------------------------------------------------- mixer clips

interface MovieTexture {
  frame: HTMLIFrameElement;
  canvas: HTMLCanvasElement;
  tex: THREE.CanvasTexture;
  used: number;
  drawn: number;
}

function movies(live: LiveRenderer): Map<string, MovieTexture> {
  let m = live.state.get('movies');
  if (!m) live.state.set('movies', (m = new Map()));
  return m;
}

registerLiveExtension({
  playerTexture(live, kind, asset) {
    const url = live.host.assets.url(asset);
    if (!url) return null;
    const map = movies(live);
    const key = `${kind}:${asset}`;
    let e = map.get(key);
    if (!e) {
      const canvas = document.createElement('canvas');
      canvas.width = 1280;
      canvas.height = 720;
      const tex = new THREE.CanvasTexture(canvas);
      tex.flipY = false;
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.minFilter = THREE.LinearFilter;
      tex.generateMipmaps = false;
      e = { frame: hiddenFrame(playerPage(kind, url, {}, true), 1280, 720), canvas, tex, used: live.frame, drawn: -1 };
      map.set(key, e);
    }
    e.used = live.frame;
    if (e.drawn !== live.frame) {
      e.drawn = live.frame;
      const c = playerCanvas(e.frame);
      if (!c) return null;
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
      const ctx = e.canvas.getContext('2d')!;
      ctx.clearRect(0, 0, e.canvas.width, e.canvas.height);
      ctx.drawImage(c, 0, 0);
      e.tex.needsUpdate = true;
    }
    return { tex: e.tex, flip: true, w: e.canvas.width, h: e.canvas.height };
  },
  sweep(live) {
    const map = movies(live);
    for (const [k, e] of map) {
      if (live.frame - e.used > 600) {
        e.frame.remove();
        e.tex.dispose();
        map.delete(k);
      }
    }
  },
  dispose(live) {
    for (const e of movies(live).values()) {
      e.frame.remove();
      e.tex.dispose();
    }
    movies(live).clear();
  },
});
