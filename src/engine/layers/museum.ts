// Museum apps as layers: a media playlist, a media browser, a timelapse viewer, a timeline
// explorer, a before/after compare, a word cloud, a voting kiosk, an information station and a
// data feed. Each draws with the 2D canvas, reacts to touch and goes back to its start when nobody
// has touched it for a while.

import { typingScript } from './controls';
import type { Layer } from '../../shared/model';
import { fitRect } from '../assets';
import { drawText, interpolate, localText, roundRect, fontCss, wrap } from '../text';
import { CanvasLayer, type Frame, type Host, type PointerEv } from './base';

const TILE = ['#e5534b', '#3b82f6', '#d29922', '#3fb950', '#a371f7', '#ec6cb9', '#39c5cf', '#f0883e'];

export abstract class AppLayer extends CanvasLayer {
  protected animated = true;
  interactive = true;
  /** Show-clock milliseconds of the last touch (0 = idle). */
  protected touched = 0;
  private pics = new Map<string, HTMLImageElement | null>();
  private vids = new Map<string, HTMLVideoElement>();
  protected now = 0;

  constructor(layer: Layer, host: Host) {
    super(layer, host);
  }

  protected get p(): any {
    return this.layer.props;
  }
  protected items(key = 'items'): any[] {
    return Array.isArray(this.p[key]) ? this.p[key] : [];
  }
  protected pic(id: string | undefined): HTMLImageElement | null {
    if (!id) return null;
    if (!this.pics.has(id)) {
      this.pics.set(id, null);
      this.host.assets.image(id).then((img) => this.pics.set(id, img)).catch(() => {});
    }
    return this.pics.get(id) ?? null;
  }
  protected isVideo(id: string | undefined): boolean {
    return !!id && this.host.assets.asset(id)?.kind === 'video';
  }
  protected video(id: string): HTMLVideoElement {
    let v = this.vids.get(id);
    if (!v) {
      v = this.host.assets.video(id, false);
      this.vids.set(id, v);
    }
    return v;
  }
  /** Draws a picture or the current frame of a video into a box. */
  protected media(ctx: CanvasRenderingContext2D, id: string | undefined, x: number, y: number, w: number, h: number, fit = 'contain', play = false, at?: number) {
    if (!id) return;
    if (this.isVideo(id)) {
      const v = this.video(id);
      if (play) {
        if (at != null && v.readyState >= 1 && Math.abs(v.currentTime - at) > 0.6) v.currentTime = at;
        if (v.paused) v.play().catch(() => {});
      } else if (!v.paused) v.pause();
      if (v.readyState >= 2) {
        const r = fitRect(fit, v.videoWidth, v.videoHeight, w, h);
        ctx.save();
        ctx.beginPath();
        ctx.rect(x, y, w, h);
        ctx.clip();
        ctx.drawImage(v, x + r[0], y + r[1], r[2], r[3]);
        ctx.restore();
      }
      return;
    }
    const img = this.pic(id);
    if (!img) return;
    const r = fitRect(fit, img.naturalWidth, img.naturalHeight, w, h);
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.clip();
    ctx.drawImage(img, x + r[0], y + r[1], r[2], r[3]);
    ctx.restore();
  }
  protected idle(f: Frame): boolean {
    const after = (this.p.idle ?? 60) * 1000;
    return !this.touched || f.t - this.touched > after;
  }
  protected bg(ctx: CanvasRenderingContext2D, w: number, h: number) {
    ctx.fillStyle = this.p.background || '#0d1117';
    ctx.fillRect(0, 0, w, h);
  }
  protected text(s: any, f: Frame): string {
    return interpolate(localText(s, f.lang), f.vars, f.extra);
  }
  update(f: Frame) {
    this.now = f.t;
    super.update(f);
  }
  dispose() {
    for (const v of this.vids.values()) { v.pause(); v.src = ''; }
    super.dispose();
  }
}

export const T = (ctx: CanvasRenderingContext2D, s: string, x: number, y: number, w: number, h: number, size: number, color: string, align = 'left', valign = 'top', weight = '600') =>
  drawText(ctx, s, x, y, w, h, { font: 'Noto Sans', size, weight, color, align, valign, lineHeight: 1.3 });

export function closeButton(ctx: CanvasRenderingContext2D, w: number, s: number) {
  ctx.fillStyle = 'rgba(0,0,0,0.55)';
  ctx.beginPath();
  ctx.arc(w - s * 0.9, s * 0.9, s * 0.55, 0, Math.PI * 2);
  ctx.fill();
  T(ctx, '✕', w - s * 1.45, s * 0.35, s * 1.1, s * 1.1, s * 0.6, '#fff', 'center', 'middle', '700');
}

// ---------------------------------------------------------------- media playlist

export class PlaylistLayer extends AppLayer {
  interactive = false;
  private durations(): number[] {
    return this.items().map((it) => {
      if (it.seconds > 0) return it.seconds;
      if (this.isVideo(it.asset)) return this.host.assets.asset(it.asset)?.duration || 10;
      return this.p.seconds || 8;
    });
  }
  draw(ctx: CanvasRenderingContext2D, w: number, h: number, f: Frame) {
    this.bg(ctx, w, h);
    const items = this.items();
    if (!items.length) return T(ctx, 'Add pictures and videos to the playlist', 0, 0, w, h, Math.min(w, h) / 14, '#8b949e', 'center', 'middle', '400');
    const d = this.durations(), total = d.reduce((a, b) => a + b, 0);
    let t = (f.t - f.since) / 1000;
    t = this.p.loop === false ? Math.min(t, total - 0.01) : ((t % total) + total) % total;
    let i = 0;
    while (i < d.length - 1 && t >= d[i]) { t -= d[i]; i++; }
    const fade = this.p.transition === 'fade' ? Math.min(this.p.fade ?? 1, d[i] / 2) : 0;
    const fit = this.p.fit || 'contain';
    if (fade && t < fade) {
      const prev = (i - 1 + items.length) % items.length;
      this.media(ctx, items[prev].asset, 0, 0, w, h, fit, false);
      ctx.globalAlpha = t / fade;
    }
    this.media(ctx, items[i].asset, 0, 0, w, h, fit, !f.editing, t);
    ctx.globalAlpha = 1;
    const cap = this.text(items[i].caption, f);
    if (cap && this.p.captions !== false) {
      const bh = h * 0.12;
      ctx.fillStyle = 'rgba(0,0,0,0.55)';
      ctx.fillRect(0, h - bh, w, bh);
      T(ctx, cap, w * 0.03, h - bh, w * 0.94, bh, bh * 0.36, '#fff', 'left', 'middle', '600');
    }
  }
}

// ---------------------------------------------------------------- media browser

export class BrowserLayer extends AppLayer {
  private open = -1;
  private cat = '';
  private hits: { x: number; y: number; w: number; h: number; act: () => void }[] = [];
  draw(ctx: CanvasRenderingContext2D, w: number, h: number, f: Frame) {
    this.bg(ctx, w, h);
    this.hits = [];
    if (this.idle(f)) { this.open = -1; this.cat = ''; }
    const items = this.items();
    const accent = this.p.accent || '#58a6ff';
    const u = Math.min(w, h) / 1080;
    if (this.open >= 0 && items[this.open]) {
      const it = items[this.open];
      this.media(ctx, it.asset, w * 0.04, h * 0.06, w * 0.58, h * 0.88, 'contain', !f.editing);
      T(ctx, this.text(it.title, f), w * 0.66, h * 0.08, w * 0.31, h * 0.2, 54 * u, '#fff', 'left', 'top', '700');
      T(ctx, this.text(it.caption, f), w * 0.66, h * 0.3, w * 0.31, h * 0.62, 30 * u, '#c9d1d9', 'left', 'top', '400');
      closeButton(ctx, w, 80 * u);
      this.hits.push({ x: 0, y: 0, w, h, act: () => (this.open = -1) });
      return;
    }
    // Categories along the top.
    const cats = [...new Set(items.map((x) => x.category).filter(Boolean))] as string[];
    let top = 24 * u;
    if (this.p.title) { T(ctx, this.text(this.p.title, f), 40 * u, top, w - 80 * u, 80 * u, 56 * u, '#fff', 'left', 'top', '700'); top += 90 * u; }
    if (cats.length) {
      ctx.font = fontCss({ font: 'Noto Sans', size: 30 * u, weight: '600' });
      let x = 40 * u;
      for (const c of ['', ...cats]) {
        const label = c || 'All';
        const tw = ctx.measureText(label).width + 48 * u;
        roundRect(ctx, x, top, tw, 60 * u, 30 * u);
        ctx.fillStyle = this.cat === c ? accent : 'rgba(255,255,255,0.1)';
        ctx.fill();
        T(ctx, label, x, top, tw, 60 * u, 30 * u, '#fff', 'center', 'middle', '600');
        this.hits.push({ x, y: top, w: tw, h: 60 * u, act: () => (this.cat = c) });
        x += tw + 14 * u;
      }
      top += 90 * u;
    }
    const shown = items.map((it, i) => ({ it, i })).filter((x) => !this.cat || x.it.category === this.cat);
    const cols = Math.max(1, this.p.columns || 4), gap = 24 * u;
    const cw = (w - 80 * u - gap * (cols - 1)) / cols, chh = cw * 0.75 + 60 * u;
    shown.forEach(({ it, i }, k) => {
      const x = 40 * u + (k % cols) * (cw + gap), y = top + Math.floor(k / cols) * (chh + gap);
      if (y > h) return;
      roundRect(ctx, x, y, cw, chh, 14 * u);
      ctx.fillStyle = 'rgba(255,255,255,0.06)';
      ctx.fill();
      this.media(ctx, it.thumb || it.asset, x, y, cw, cw * 0.75, 'cover', false);
      if (this.isVideo(it.asset)) T(ctx, '▶', x, y, cw, cw * 0.75, 70 * u, '#ffffffcc', 'center', 'middle', '700');
      T(ctx, this.text(it.title, f), x + 14 * u, y + cw * 0.75, cw - 28 * u, 60 * u, 28 * u, '#fff', 'left', 'middle', '600');
      this.hits.push({ x, y, w: cw, h: chh, act: () => (this.open = i) });
    });
    if (!items.length) T(ctx, 'Add pictures and videos with titles, captions and categories', 0, 0, w, h, 36 * u, '#8b949e', 'center', 'middle', '400');
  }
  pointer(e: PointerEv) {
    if (e.type !== 'up') return;
    this.touched = this.now;
    // The last hit drawn is on top; in the full view, anything goes back.
    for (let k = this.hits.length - 1; k >= 0; k--) {
      const r = this.hits[k];
      if (e.x >= r.x && e.y >= r.y && e.x <= r.x + r.w && e.y <= r.y + r.h) { r.act(); return; }
    }
  }
}

// ---------------------------------------------------------------- timelapse

export class TimelapseLayer extends AppLayer {
  private pos = 0;
  private dragging = false;
  draw(ctx: CanvasRenderingContext2D, w: number, h: number, f: Frame) {
    this.bg(ctx, w, h);
    const items = this.items();
    if (!items.length) return T(ctx, 'Add the pictures of the timelapse, in order', 0, 0, w, h, Math.min(w, h) / 16, '#8b949e', 'center', 'middle', '400');
    if (!this.dragging && this.idle(f) && !f.editing) this.pos = (((f.t / 1000) * (this.p.fps || 6)) / items.length) % 1;
    const i = Math.min(items.length - 1, Math.floor(this.pos * items.length));
    // Draw the neighbours first so a picture still loading does not flash black.
    this.media(ctx, items[Math.max(0, i - 1)].asset, 0, 0, w, h, this.p.fit || 'cover');
    this.media(ctx, items[i].asset, 0, 0, w, h, this.p.fit || 'cover');
    const bar = Math.max(46, h * 0.07);
    ctx.fillStyle = 'rgba(0,0,0,0.55)';
    ctx.fillRect(0, h - bar * 1.9, w, bar * 1.9);
    roundRect(ctx, w * 0.04, h - bar * 0.9, w * 0.92, bar * 0.22, bar * 0.11);
    ctx.fillStyle = 'rgba(255,255,255,0.25)';
    ctx.fill();
    ctx.fillStyle = this.p.accent || '#58a6ff';
    ctx.beginPath();
    ctx.arc(w * 0.04 + w * 0.92 * this.pos, h - bar * 0.79, bar * 0.36, 0, Math.PI * 2);
    ctx.fill();
    T(ctx, this.text(items[i].label, f) || `${i + 1} / ${items.length}`, w * 0.04, h - bar * 1.9, w * 0.92, bar, bar * 0.5, '#fff', 'left', 'middle', '700');
    if (this.idle(f)) T(ctx, this.text(this.p.hint, f) || 'Drag to move through time', w * 0.04, h - bar * 1.9, w * 0.92, bar, bar * 0.4, '#ffffffaa', 'right', 'middle', '400');
  }
  pointer(e: PointerEv) {
    this.touched = this.now;
    if (e.type === 'down') this.dragging = true;
    if (e.type === 'up' || e.type === 'cancel') this.dragging = false;
    if (e.type === 'down' || e.type === 'move') this.pos = Math.min(0.9999, Math.max(0, (e.x / this.w - 0.04) / 0.92));
  }
}

// ---------------------------------------------------------------- timeline explorer

export class TimelineExplorerLayer extends AppLayer {
  private offset = 0;
  private open = -1;
  private drag: { x: number; o: number; moved: boolean } | null = null;
  private spots: { i: number; x: number; y: number; r: number }[] = [];
  draw(ctx: CanvasRenderingContext2D, w: number, h: number, f: Frame) {
    this.bg(ctx, w, h);
    const items = this.items();
    const u = Math.min(w, h) / 1080, accent = this.p.accent || '#d29922';
    if (this.idle(f) && !this.drag) { this.open = -1; this.offset += (0 - this.offset) * 0.05; }
    if (this.p.title) T(ctx, this.text(this.p.title, f), 50 * u, 30 * u, w - 100 * u, 90 * u, 60 * u, '#fff', 'left', 'top', '700');
    if (!items.length) return T(ctx, 'Add events with a date, a title, text and a picture', 0, 0, w, h, 36 * u, '#8b949e', 'center', 'middle', '400');
    const spacing = Math.max(260 * u, w / Math.min(items.length, 5));
    const y = h * 0.62;
    const span = spacing * (items.length - 1);
    const min = Math.min(0, w - 200 * u - span - 100 * u);
    this.offset = Math.max(min, Math.min(0, this.offset));
    ctx.fillStyle = 'rgba(255,255,255,0.25)';
    ctx.fillRect(0, y - 3 * u, w, 6 * u);
    this.spots = [];
    items.forEach((it, i) => {
      const x = 150 * u + i * spacing + this.offset;
      if (x < -spacing || x > w + spacing) return;
      const r = 22 * u;
      ctx.fillStyle = i === this.open ? '#fff' : accent;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
      T(ctx, this.text(it.date, f), x - spacing / 2, y + 36 * u, spacing, 50 * u, 34 * u, accent, 'center', 'top', '700');
      T(ctx, this.text(it.title, f), x - spacing / 2 + 10 * u, y + 90 * u, spacing - 20 * u, 120 * u, 28 * u, '#fff', 'center', 'top', '600');
      const pic = this.pic(it.asset);
      if (pic) {
        const s = Math.min(spacing * 0.8, y - 170 * u);
        const r2 = fitRect('cover', pic.naturalWidth, pic.naturalHeight, s, s * 0.7);
        ctx.save();
        roundRect(ctx, x - s / 2, y - 60 * u - s * 0.7, s, s * 0.7, 12 * u);
        ctx.clip();
        ctx.drawImage(pic, x - s / 2 + r2[0], y - 60 * u - s * 0.7 + r2[1], r2[2], r2[3]);
        ctx.restore();
      }
      this.spots.push({ i, x, y, r: spacing / 2 });
    });
    if (this.open >= 0 && items[this.open]) {
      const it = items[this.open];
      ctx.fillStyle = 'rgba(1,4,9,0.88)';
      ctx.fillRect(0, 0, w, h);
      this.media(ctx, it.asset, w * 0.05, h * 0.08, w * 0.45, h * 0.84, 'contain');
      T(ctx, this.text(it.date, f), w * 0.54, h * 0.1, w * 0.42, 70 * u, 44 * u, accent, 'left', 'top', '800');
      T(ctx, this.text(it.title, f), w * 0.54, h * 0.1 + 80 * u, w * 0.42, 150 * u, 54 * u, '#fff', 'left', 'top', '700');
      T(ctx, this.text(it.text, f), w * 0.54, h * 0.1 + 240 * u, w * 0.42, h * 0.6, 30 * u, '#c9d1d9', 'left', 'top', '400');
      closeButton(ctx, w, 80 * u);
    } else if (this.idle(f)) T(ctx, 'Drag the timeline · tap an event', 0, h - 70 * u, w, 60 * u, 28 * u, '#ffffff88', 'center', 'middle', '400');
  }
  pointer(e: PointerEv) {
    this.touched = this.now;
    if (this.open >= 0) { if (e.type === 'up') this.open = -1; return; }
    if (e.type === 'down') this.drag = { x: e.x, o: this.offset, moved: false };
    else if (e.type === 'move' && this.drag) {
      if (Math.abs(e.x - this.drag.x) > 8) this.drag.moved = true;
      this.offset = this.drag.o + (e.x - this.drag.x);
    } else if (e.type === 'up' && this.drag) {
      if (!this.drag.moved) {
        const hit = this.spots.find((s) => Math.abs(e.x - s.x) < s.r);
        if (hit) this.open = hit.i;
      }
      this.drag = null;
    }
  }
}

// ---------------------------------------------------------------- before / after

export class CompareLayer extends AppLayer {
  private split = 0.5;
  private dragging = false;
  draw(ctx: CanvasRenderingContext2D, w: number, h: number, f: Frame) {
    this.bg(ctx, w, h);
    if (!this.dragging && this.idle(f) && !f.editing) this.split = 0.5 + 0.35 * Math.sin(f.t / 2400);
    const fit = this.p.fit || 'cover';
    this.media(ctx, this.p.after, 0, 0, w, h, fit);
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, w * this.split, h);
    ctx.clip();
    this.media(ctx, this.p.before, 0, 0, w, h, fit);
    ctx.restore();
    const x = w * this.split, u = Math.min(w, h) / 1080;
    ctx.fillStyle = '#fff';
    ctx.fillRect(x - 3 * u, 0, 6 * u, h);
    ctx.beginPath();
    ctx.arc(x, h / 2, 44 * u, 0, Math.PI * 2);
    ctx.fill();
    T(ctx, '◀ ▶', x - 44 * u, h / 2 - 44 * u, 88 * u, 88 * u, 26 * u, '#0d1117', 'center', 'middle', '800');
    const lab = (s: string, left: boolean) => {
      if (!s) return;
      ctx.font = fontCss({ font: 'Noto Sans', size: 32 * u, weight: '700' });
      const tw = ctx.measureText(s).width + 40 * u;
      const lx = left ? 30 * u : w - tw - 30 * u;
      roundRect(ctx, lx, 30 * u, tw, 60 * u, 30 * u);
      ctx.fillStyle = 'rgba(0,0,0,0.6)';
      ctx.fill();
      T(ctx, s, lx, 30 * u, tw, 60 * u, 32 * u, '#fff', 'center', 'middle', '700');
    };
    lab(this.text(this.p.beforeLabel, f), true);
    lab(this.text(this.p.afterLabel, f), false);
  }
  pointer(e: PointerEv) {
    this.touched = this.now;
    if (e.type === 'down') this.dragging = true;
    if (e.type === 'up' || e.type === 'cancel') this.dragging = false;
    if (e.type === 'down' || e.type === 'move') this.split = Math.min(1, Math.max(0, e.x / this.w));
  }
}

// ---------------------------------------------------------------- word cloud

export class CloudLayer extends AppLayer {
  protected animated = false;
  protected signature(f: Frame) {
    return JSON.stringify([this.layer.props, f.vars[this.p.var], f.lang]);
  }
  draw(ctx: CanvasRenderingContext2D, w: number, h: number, f: Frame) {
    this.bg(ctx, w, h);
    const raw = f.vars[this.p.var];
    const list: string[] = (Array.isArray(raw) ? raw : String(raw ?? '').split(',')).map((x: any) => String(x).trim().toLowerCase()).filter(Boolean);
    const counts = new Map<string, number>();
    for (const word of list) counts.set(word, (counts.get(word) ?? 0) + 1);
    const words = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, this.p.max || 60);
    const u = Math.min(w, h) / 1080;
    const button = this.p.input !== false;
    const area = { x: 0, y: 0, w, h: button ? h - 130 * u : h };
    if (!words.length) T(ctx, this.text(this.p.empty, f) || 'Words appear here', 0, 0, w, area.h, 44 * u, '#8b949e', 'center', 'middle', '400');
    const placed: [number, number, number, number][] = [];
    const max = words[0]?.[1] ?? 1;
    words.forEach(([word, n], i) => {
      const size = (36 + 110 * Math.sqrt(n / max)) * u;
      ctx.font = fontCss({ font: 'Noto Sans', size, weight: '700' });
      const tw = ctx.measureText(word).width, th = size * 1.05;
      for (let k = 0; k < 900; k++) {
        const a = k * 0.35, r = k * 2.2 * u;
        const x = area.x + area.w / 2 + Math.cos(a) * r * 1.6 - tw / 2, y = area.y + area.h / 2 + Math.sin(a) * r - th / 2;
        if (x < 10 || y < 10 || x + tw > area.w - 10 || y + th > area.h - 10) continue;
        if (placed.some(([px, py, pw, ph]) => x < px + pw && x + tw > px && y < py + ph && y + th > py)) continue;
        placed.push([x, y, tw, th]);
        ctx.fillStyle = (this.p.colors as string[] | undefined)?.[i % 8] || TILE[i % TILE.length];
        ctx.textBaseline = 'top';
        ctx.fillText(word, x, y);
        break;
      }
    });
    if (button) {
      const bw = Math.min(w * 0.6, 640 * u), bx = (w - bw) / 2, by = h - 110 * u;
      roundRect(ctx, bx, by, bw, 86 * u, 43 * u);
      ctx.fillStyle = this.p.accent || '#238636';
      ctx.fill();
      T(ctx, this.text(this.p.prompt, f) || '＋ Add your word', bx, by, bw, 86 * u, 36 * u, '#fff', 'center', 'middle', '700');
    }
  }
  pointer(e: PointerEv, f: Frame) {
    if (e.type !== 'up' || this.p.input === false) return;
    const u = Math.min(this.w, this.h) / 1080;
    if (e.y < this.h - 130 * u) return;
    this.host.keyboard(true, {
      value: '',
      maxLength: this.p.maxLength || 24,
      script: typingScript(this.p.script, f.lang),
      submit: (v) => { const word = v.trim(); if (word && !blocked(word, this.p.blocked)) this.host.emit('change', this.layer.id, word); },
      cancel: () => {},
    });
    void f;
  }
}

/** Words the museum does not want on the wall (comma-separated list in the layer). */
function blocked(word: string, list: string | undefined): boolean {
  const w = word.toLowerCase();
  return (list ?? '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean).some((b) => w.includes(b));
}

// ---------------------------------------------------------------- voting kiosk

export class VotingLayer extends AppLayer {
  private voted = 0;
  private boxes: { i: number; x: number; y: number; w: number; h: number }[] = [];
  draw(ctx: CanvasRenderingContext2D, w: number, h: number, f: Frame) {
    this.bg(ctx, w, h);
    const items = this.items();
    const u = Math.min(w, h) / 1080;
    const counts: number[] = Array.isArray(f.vars[this.p.var]) ? f.vars[this.p.var].map(Number) : [];
    T(ctx, this.text(this.p.question, f) || 'Which do you like best?', 60 * u, 40 * u, w - 120 * u, 160 * u, 64 * u, '#fff', 'center', 'middle', '800');
    const showing = this.voted && f.t - this.voted < (this.p.seconds ?? 6) * 1000;
    const results = this.p.results === 'always' || (showing && this.p.results !== 'never');
    const n = Math.max(1, items.length), gap = 30 * u;
    const bw = (w - 120 * u - gap * (n - 1)) / n, top = 240 * u, bh = h - top - 60 * u;
    const total = Math.max(1, counts.reduce((a, b) => a + (b || 0), 0));
    this.boxes = [];
    items.forEach((it, i) => {
      const x = 60 * u + i * (bw + gap);
      roundRect(ctx, x, top, bw, bh, 24 * u);
      ctx.fillStyle = 'rgba(255,255,255,0.07)';
      ctx.fill();
      if (it.asset) this.media(ctx, it.asset, x + 20 * u, top + 20 * u, bw - 40 * u, bh * 0.55, 'contain');
      const color = it.color || TILE[i % TILE.length];
      if (results) {
        const share = (counts[i] || 0) / total;
        const fh = (bh * 0.3) * share;
        roundRect(ctx, x + 20 * u, top + bh - 120 * u - fh, bw - 40 * u, Math.max(6 * u, fh), 10 * u);
        ctx.fillStyle = color;
        ctx.fill();
        T(ctx, `${Math.round(share * 100)}%`, x, top + bh - 120 * u - fh - 70 * u, bw, 60 * u, 48 * u, '#fff', 'center', 'bottom', '800');
      }
      roundRect(ctx, x + 20 * u, top + bh - 100 * u, bw - 40 * u, 80 * u, 40 * u);
      ctx.fillStyle = color;
      ctx.fill();
      T(ctx, this.text(it.label, f), x + 20 * u, top + bh - 100 * u, bw - 40 * u, 80 * u, 34 * u, '#fff', 'center', 'middle', '700');
      this.boxes.push({ i, x, y: top, w: bw, h: bh });
    });
    if (showing) T(ctx, this.text(this.p.thanks, f) || 'Thank you for voting!', 0, top - 70 * u, w, 60 * u, 36 * u, '#3fb950', 'center', 'middle', '700');
  }
  pointer(e: PointerEv, f: Frame) {
    if (e.type !== 'up') return;
    if (this.voted && f.t - this.voted < (this.p.seconds ?? 6) * 1000) return;
    const b = this.boxes.find((r) => e.x >= r.x && e.x <= r.x + r.w && e.y >= r.y && e.y <= r.y + r.h);
    if (!b) return;
    this.voted = f.t;
    this.host.emit('change', this.layer.id, b.i);
  }
}

// ---------------------------------------------------------------- information station

export class InfoLayer extends AppLayer {
  private tab = 0;
  private tabs: { i: number; x: number; y: number; w: number; h: number }[] = [];
  draw(ctx: CanvasRenderingContext2D, w: number, h: number, f: Frame) {
    this.bg(ctx, w, h);
    const items = this.items();
    const u = Math.min(w, h) / 1080, accent = this.p.accent || '#58a6ff';
    if (this.idle(f)) this.tab = 0;
    if (!items.length) return T(ctx, 'Add sections with a title, text and a picture', 0, 0, w, h, 36 * u, '#8b949e', 'center', 'middle', '400');
    const side = this.p.tabs === 'top' ? 0 : Math.min(420 * u, w * 0.28);
    this.tabs = [];
    items.forEach((it, i) => {
      const th = 100 * u;
      const r = side ? { x: 0, y: i * th, w: side, h: th } : { x: (i * w) / items.length, y: 0, w: w / items.length, h: 90 * u };
      ctx.fillStyle = i === this.tab ? accent : i % 2 ? 'rgba(255,255,255,0.05)' : 'rgba(255,255,255,0.08)';
      ctx.fillRect(r.x, r.y, r.w, r.h);
      T(ctx, this.text(it.title, f), r.x + 24 * u, r.y, r.w - 48 * u, r.h, 32 * u, '#fff', side ? 'left' : 'center', 'middle', i === this.tab ? '800' : '600');
      this.tabs.push({ i, ...r });
    });
    const it = items[Math.min(this.tab, items.length - 1)];
    const x = side + 50 * u, y = side ? 50 * u : 140 * u, cw = w - x - 50 * u, ch = h - y - 50 * u;
    const pic = it.asset ? 0.48 : 0;
    T(ctx, this.text(it.title, f), x, y, cw * (1 - pic) - 30 * u, 110 * u, 58 * u, '#fff', 'left', 'top', '800');
    const body = this.text(it.text, f).split('\n').map((l) => (l.startsWith('- ') ? '•  ' + l.slice(2) : l)).join('\n');
    T(ctx, body, x, y + 130 * u, cw * (1 - pic) - 30 * u, ch - 130 * u, 32 * u, '#c9d1d9', 'left', 'top', '400');
    if (pic) this.media(ctx, it.asset, x + cw * (1 - pic), y, cw * pic, ch, 'contain', !f.editing);
  }
  pointer(e: PointerEv) {
    if (e.type !== 'up') return;
    this.touched = this.now;
    const t = this.tabs.find((r) => e.x >= r.x && e.x <= r.x + r.w && e.y >= r.y && e.y <= r.y + r.h);
    if (t) this.tab = t.i;
  }
}

// ---------------------------------------------------------------- data feed

export class FeedLayer extends AppLayer {
  interactive = false;
  draw(ctx: CanvasRenderingContext2D, w: number, h: number, f: Frame) {
    this.bg(ctx, w, h);
    const raw = f.vars[this.p.var];
    const field = this.p.field || '';
    const list: string[] = (Array.isArray(raw) ? raw : raw != null && raw !== '' ? [raw] : [])
      .map((x: any) => (x && typeof x === 'object' ? (field ? x[field] : Object.values(x)[0]) : x))
      .map((x: any) => String(x ?? '').trim()).filter(Boolean);
    const color = this.p.color || '#e6edf3';
    if (!list.length) return T(ctx, this.text(this.p.empty, f) || 'Waiting for data…', 0, 0, w, h, Math.min(h * 0.4, w / 20), '#8b949e', 'center', 'middle', '400');
    const mode = this.p.mode || 'ticker';
    if (mode === 'ticker') {
      const size = h * 0.55;
      ctx.font = fontCss({ font: 'Noto Sans', size, weight: '600' });
      const sep = '     •     ';
      const text = list.join(sep) + sep;
      const tw = ctx.measureText(text).width;
      const speed = (this.p.speed || 120) * (h / 80);
      const x = -(((f.t / 1000) * speed) % tw);
      ctx.fillStyle = color;
      ctx.textBaseline = 'middle';
      for (let k = x; k < w; k += tw) ctx.fillText(text, k, h / 2);
      return;
    }
    if (mode === 'cards') {
      const i = Math.floor(f.t / 1000 / (this.p.seconds || 6)) % list.length;
      const u = Math.min(w, h) / 600;
      T(ctx, list[i], w * 0.06, 0, w * 0.88, h, 46 * u, color, 'center', 'middle', '700');
      T(ctx, `${i + 1} / ${list.length}`, 0, h - 50 * u, w - 20 * u, 40 * u, 20 * u, '#8b949e', 'right', 'middle', '400');
      return;
    }
    // list
    const size = Math.min(48, h / Math.min(list.length, this.p.rows || 8) * 0.6);
    ctx.font = fontCss({ font: 'Noto Sans', size, weight: '600' });
    let y = size * 0.4;
    for (const line of list.slice(0, this.p.rows || 8)) {
      const lines = wrap(ctx, `• ${line}`, w - size);
      for (const l of lines.slice(0, 2)) { ctx.fillStyle = color; ctx.textBaseline = 'top'; ctx.fillText(l, size * 0.5, y); y += size * 1.25; }
      y += size * 0.35;
      if (y > h) break;
    }
  }
}
