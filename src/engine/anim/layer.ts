// Vector animations in exhibits: the 'animation' scene layer (interactive buttons, frame scripts
// that talk to the exhibit) and animation clips in the mixer (time-driven, no scripts).

import * as THREE from 'three';
import type { Animation } from '../../shared/model';
import { CanvasLayer, type Frame, type PointerEv } from '../layers/base';
import { fitRect } from '../assets';
import { drawText, interpolate } from '../text';
import { registerLiveExtension, type LiveRenderer } from '../live/registry';
import { AnimPlayer, type PlayerHost } from './player';
import { createPlayer, playerFits, isAS3, assetFor, type AnyPlayer } from './players';
import { typing } from '../as3/player';

/** Pictures used by animations, loaded once per page. */
class Pictures {
  private map = new Map<string, HTMLImageElement | null>();
  constructor(private load: (asset: string) => Promise<HTMLImageElement>) {}
  get(asset: string): HTMLImageElement | null {
    if (!this.map.has(asset)) {
      this.map.set(asset, null);
      this.load(asset).then((img) => this.map.set(asset, img)).catch(() => {});
    }
    return this.map.get(asset) ?? null;
  }
}

export class AnimationLayer extends CanvasLayer {
  interactive = true;
  protected animated = true;
  player: AnyPlayer | null = null;
  /** ActionScript movies get the keyboard while this layer shows them. */
  private keys: ((e: KeyboardEvent) => void) | null = null;
  private pictures = new Pictures((a) => this.host.assets.image(a));
  private sounds = new Map<string, HTMLAudioElement>();
  private frame: Frame | null = null;
  private lastCmd = 0;
  private box: [number, number, number, number] = [0, 0, 1, 1];

  private anim(): Animation | undefined {
    return this.host.exhibit()?.animations?.find((a) => a.id === this.layer.props.animation);
  }

  private playerHost(): PlayerHost {
    return {
      image: (a) => this.pictures.get(a),
      vars: () => this.frame?.vars ?? {},
      text: (s) => interpolate(s, this.frame?.vars ?? {}, this.frame?.extra ?? {}),
      sound: (asset) => {
        if (!this.frame || this.frame.editing || !this.host.audible(this.frame.screen)) return;
        let a = this.sounds.get(asset);
        if (!a) {
          a = this.host.assets.audio(asset);
          this.sounds.set(asset, a);
        }
        a.currentTime = 0;
        a.play().catch(() => {});
      },
      emit: (name, value) => this.talk(() => this.host.emit('event', name, value)),
      set: (name, value) => this.talk(() => this.host.act?.([{ type: 'set', var: name, value: { value } }])),
      act: (actions) => this.talk(() => this.host.act?.(actions)),
      talks: () => !this.frame?.editing,
      trace: (t) => console.info(`[animation ${this.layer.name}]`, t),
      error: (t) => console.warn(`[animation ${this.layer.name}]`, t),
      resolve: (url) => {
        const a = assetFor(this.host.exhibit()?.assets, url);
        return a ? this.host.assets.url(a.id) : null;
      },
    };
  }

  /**
   * Scripts talk to the exhibit from one window. A window learns whether it is that one a moment
   * after it starts: what a movie says before then (its first frame) waits a few seconds for it.
   */
  private early: (() => void)[] = [];
  private born = performance.now();
  private talk(fn: () => void) {
    if (this.frame?.editing) return;
    if (this.host.primary?.() ?? true) {
      this.flushEarly();
      fn();
    } else if (performance.now() - this.born < 5000) this.early.push(fn);
  }
  private flushEarly() {
    const list = this.early;
    this.early = [];
    for (const fn of list) fn();
  }

  draw(ctx: CanvasRenderingContext2D, w: number, h: number, f: Frame) {
    this.frame = f;
    if (this.early.length) {
      if (this.host.primary?.() ?? true) this.flushEarly();
      else if (performance.now() - this.born > 5000) this.early = [];
    }
    const p = this.layer.props;
    const anim = this.anim();
    if (!anim) {
      ctx.fillStyle = '#161b22';
      ctx.fillRect(0, 0, w, h);
      drawText(ctx, 'Animation\n(choose one in the layer settings)', 0, 0, w, h, { font: 'JetBrains Mono', size: Math.min(32, h / 8), weight: '600', color: '#8b949e', align: 'center', valign: 'middle', lineHeight: 1.4 });
      return;
    }
    if (!this.player || this.player.anim.id !== anim.id || !playerFits(this.player, anim, !f.editing)) {
      if (isAS3(this.player)) this.player.dispose();
      this.player = createPlayer(anim, this.playerHost(), { loop: p.loop !== false, autoplay: p.autoplay !== false, scripts: !f.editing });
    } else (this.player as any).setAnimation(anim);
    this.listenKeys(isAS3(this.player) && !f.editing);
    const player = this.player;
    player.loop = p.loop !== false;
    player.scripts = !f.editing;
    if (!f.editing) {
      const cmd = f.state?.media?.[this.layer.id];
      if (cmd && cmd.at !== this.lastCmd) {
        this.lastCmd = cmd.at;
        if (cmd.cmd === 'play') player.play();
        else if (cmd.cmd === 'pause') player.pause();
        else if (cmd.cmd === 'restart') player.reset();
        else if (cmd.cmd === 'gotoPlay' || cmd.cmd === 'gotoStop') player.goto(cmd.frame ?? 1, cmd.cmd === 'gotoPlay');
      }
      player.update(f.dt);
    }
    const [x, y, dw, dh] = fitRect(p.fit || 'contain', anim.width, anim.height, w, h);
    this.box = [x, y, dw, dh];
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(dw / anim.width, dh / anim.height);
    ctx.beginPath();
    ctx.rect(0, 0, anim.width, anim.height);
    ctx.clip();
    player.draw(ctx, p.background !== false);
    ctx.restore();
  }

  private toAnim(x: number, y: number): [number, number] {
    const anim = this.player?.anim;
    if (!anim) return [x, y];
    const [bx, by, bw, bh] = this.box;
    return [((x - bx) * anim.width) / bw, ((y - by) * anim.height) / bh];
  }

  pointer(e: PointerEv) {
    if (!this.player || this.frame?.editing) return;
    const [x, y] = this.toAnim(e.x, e.y);
    if (isAS3(this.player)) this.player.pointer(e.type, x, y, { id: e.id });
    else this.player.pointer(e.type, x, y);
  }

  /** Keys go to an ActionScript movie (its stage, or the text field being typed in). */
  private listenKeys(on: boolean) {
    if (on && !this.keys) {
      this.keys = (e: KeyboardEvent) => {
        const pl = this.player;
        if (!isAS3(pl) || (e.target as HTMLElement)?.closest?.('input,textarea,select,[data-ui]')) return;
        const used = pl.key(e.type === 'keydown' ? 'down' : 'up', { key: e.key, code: e.code, shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey, alt: e.altKey, location: e.location });
        if (used || (typing(pl) && e.key !== 'Escape')) e.preventDefault();
      };
      window.addEventListener('keydown', this.keys);
      window.addEventListener('keyup', this.keys);
    } else if (!on && this.keys) {
      window.removeEventListener('keydown', this.keys);
      window.removeEventListener('keyup', this.keys);
      this.keys = null;
    }
  }

  hit(x: number, y: number): boolean {
    if (!this.player) return false;
    if (this.layer.props.background !== false) return true;
    const [ax, ay] = this.toAnim(x, y);
    return !!this.player.buttonAt(ax, ay);
  }

  dispose() {
    for (const a of this.sounds.values()) a.pause();
    this.sounds.clear();
    this.listenKeys(false);
    if (isAS3(this.player)) this.player.dispose();
    super.dispose();
  }
}

// ---------------------------------------------------------------- mixer clips

interface AnimTexture {
  player: AnimPlayer;
  canvas: HTMLCanvasElement;
  tex: THREE.CanvasTexture;
  used: number;
  last: number;
}

function textures(live: LiveRenderer): Map<string, AnimTexture> {
  let m = live.state.get('animations');
  if (!m) live.state.set('animations', (m = new Map()));
  return m;
}

registerLiveExtension({
  animationTexture(live, id, time) {
    const anim = live.doc()?.animations?.find((a) => a.id === id);
    if (!anim) return null;
    const map = textures(live);
    let e = map.get(id);
    if (!e) {
      const canvas = document.createElement('canvas');
      const pictures = new Pictures((a) => live.host.assets.image(a));
      const player = new AnimPlayer(anim, { image: (a) => pictures.get(a), vars: () => live.host.frameBase(live.t, 0).vars ?? {} }, { scripts: false, loop: true });
      const tex = new THREE.CanvasTexture(canvas);
      tex.flipY = false;
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.minFilter = THREE.LinearFilter;
      tex.generateMipmaps = false;
      e = { player, canvas, tex, used: live.frame, last: -1 };
      map.set(id, e);
    }
    e.used = live.frame;
    e.player.setAnimation(anim);
    // A frame is drawn once per page frame, whoever asks.
    if (e.last !== live.frame) {
      e.last = live.frame;
      e.player.seekTime(Math.max(0, time));
      const s = Math.min(1, 2048 / Math.max(anim.width, anim.height));
      const w = Math.max(1, Math.round(anim.width * s)), h = Math.max(1, Math.round(anim.height * s));
      if (e.canvas.width !== w || e.canvas.height !== h) {
        e.canvas.width = w;
        e.canvas.height = h;
        e.tex.dispose();
        e.tex = new THREE.CanvasTexture(e.canvas);
        e.tex.flipY = false;
        e.tex.colorSpace = THREE.SRGBColorSpace;
        e.tex.minFilter = THREE.LinearFilter;
        e.tex.generateMipmaps = false;
      }
      const ctx = e.canvas.getContext('2d')!;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, w, h);
      ctx.setTransform(s, 0, 0, s, 0, 0);
      e.player.draw(ctx, true);
      e.tex.needsUpdate = true;
    }
    return { tex: e.tex, flip: true, w: anim.width, h: anim.height };
  },
  sweep(live) {
    const map = textures(live);
    for (const [id, e] of map) {
      if (live.frame - e.used > 600) {
        e.tex.dispose();
        map.delete(id);
      }
    }
  },
  dispose(live) {
    for (const e of textures(live).values()) e.tex.dispose();
    textures(live).clear();
  },
});
