// Basic and data layers: text, shapes, buttons, pictures, galleries, QR codes, clocks, gauges, charts.

import * as THREE from 'three';
import { CanvasLayer, LayerView, sourceValue, clamp, type Frame, type PointerEv } from './base';
import { drawText, interpolate, localText, roundRect, fontCss } from '../text';
import { fitRect, fitUv } from '../assets';
import qrcode from '../qr';

export class TextLayer extends CanvasLayer {
  interactive = true;
  private value(f: Frame) {
    return interpolate(localText(this.layer.props.text, f.lang), f.vars, f.extra);
  }
  protected signature(f: Frame) {
    return JSON.stringify(this.layer.props) + this.value(f);
  }
  hit() {
    return !!this.layer.actions?.length;
  }
  draw(ctx: CanvasRenderingContext2D, w: number, h: number, f: Frame) {
    const p = this.layer.props;
    if (p.background) {
      ctx.fillStyle = p.background;
      ctx.fillRect(0, 0, w, h);
    }
    const pad = p.padding || 0;
    drawText(ctx, this.value(f), pad, pad, w - 2 * pad, h - 2 * pad, p);
  }
  pointer(e: PointerEv) {
    if (e.type === 'up' && this.layer.actions?.length) this.host.emit('press', this.layer.id);
  }
}

export class ShapeLayer extends CanvasLayer {
  interactive = true;
  hit() {
    return !!this.layer.actions?.length;
  }
  draw(ctx: CanvasRenderingContext2D, w: number, h: number) {
    const p = this.layer.props;
    const sw = p.stroke ? p.strokeWidth || 0 : 0;
    ctx.beginPath();
    switch (p.shape) {
      case 'ellipse': ctx.ellipse(w / 2, h / 2, Math.max(0, w / 2 - sw / 2), Math.max(0, h / 2 - sw / 2), 0, 0, Math.PI * 2); break;
      case 'triangle': ctx.moveTo(w / 2, sw); ctx.lineTo(w - sw, h - sw); ctx.lineTo(sw, h - sw); ctx.closePath(); break;
      case 'line': ctx.moveTo(0, h / 2); ctx.lineTo(w, h / 2); break;
      default: roundRect(ctx, sw / 2, sw / 2, w - sw, h - sw, p.radius || 0);
    }
    if (p.fill && p.shape !== 'line') {
      ctx.fillStyle = p.fill;
      ctx.fill();
    }
    if (sw || p.shape === 'line') {
      ctx.strokeStyle = p.stroke || p.fill || '#ffffff';
      ctx.lineWidth = sw || 4;
      ctx.stroke();
    }
  }
  pointer(e: PointerEv) {
    if (e.type === 'up' && this.layer.actions?.length) this.host.emit('press', this.layer.id);
  }
}

export class ButtonLayer extends CanvasLayer {
  interactive = true;
  private down = false;
  private img: HTMLImageElement | null = null;
  private imgId = '';
  protected signature(f: Frame) {
    return JSON.stringify(this.layer.props) + f.lang + this.down + !!this.img;
  }
  draw(ctx: CanvasRenderingContext2D, w: number, h: number, f: Frame) {
    const p = this.layer.props;
    if (p.image !== this.imgId) {
      this.imgId = p.image;
      this.img = null;
      if (p.image) this.host.assets.image(p.image).then((i) => (this.img = i)).catch(() => {});
    }
    const scale = this.down ? 0.97 : 1;
    ctx.save();
    ctx.translate(w / 2, h / 2);
    ctx.scale(scale, scale);
    ctx.translate(-w / 2, -h / 2);
    roundRect(ctx, 1, 1, w - 2, h - 2, p.radius ?? 16);
    if (this.img) {
      ctx.save();
      ctx.clip();
      const [x, y, iw, ih] = fitRect('cover', this.img.naturalWidth, this.img.naturalHeight, w, h);
      ctx.drawImage(this.img, x, y, iw, ih);
      ctx.restore();
      if (this.down) {
        ctx.fillStyle = '#0006';
        ctx.fill();
      }
    } else {
      ctx.fillStyle = this.down ? p.pressed || p.background : p.background;
      ctx.fill();
    }
    if (p.border) {
      ctx.strokeStyle = p.border;
      ctx.lineWidth = 3;
      ctx.stroke();
    }
    const label = interpolate(localText(p.label, f.lang), f.vars, f.extra);
    if (label) drawText(ctx, label, 12, 0, w - 24, h, { font: p.font, size: p.size, weight: p.weight, color: p.color, align: 'center', valign: 'middle', lineHeight: 1.15 });
    ctx.restore();
  }
  pointer(e: PointerEv) {
    if (e.type === 'down') this.down = true;
    if (e.type === 'cancel') this.down = false;
    if (e.type === 'up') {
      const inside = e.x >= 0 && e.y >= 0 && e.x <= this.w && e.y <= this.h;
      if (this.down && inside) this.host.emit('press', this.layer.id);
      this.down = false;
    }
  }
}

/** Pictures use the texture directly (sharp, mipmapped) rather than a canvas. */
export class ImageLayer extends LayerView {
  interactive = true;
  private assetId = '';
  private tex: THREE.Texture | null = null;
  private radiusMat: THREE.ShaderMaterial | null = null;
  hit() {
    return !!this.layer.actions?.length;
  }
  update() {
    const p = this.layer.props;
    if (p.asset !== this.assetId) {
      this.assetId = p.asset;
      this.tex = null;
      (this.material as THREE.MeshBasicMaterial).map = null;
      (this.material as THREE.MeshBasicMaterial).visible = false;
      if (p.asset) this.host.assets.texture(p.asset).then((t) => {
        if (this.assetId !== p.asset) return;
        this.tex = t;
        (this.material as THREE.MeshBasicMaterial).map = t;
        (this.material as THREE.MeshBasicMaterial).visible = true;
        (this.material as THREE.MeshBasicMaterial).needsUpdate = true;
      }).catch(() => {});
    }
    if (this.tex) {
      const img = this.tex.image as HTMLImageElement;
      const fit = fitUv(p.fit, img.naturalWidth, img.naturalHeight, this.w, this.h);
      this.tex.repeat.set(fit.repeat[0], fit.repeat[1]);
      this.tex.offset.set(fit.offset[0], fit.offset[1]);
      this.scaleFit = fit.scale;
    }
    void this.radiusMat;
  }
  pointer(e: PointerEv) {
    if (e.type === 'up' && this.layer.actions?.length) this.host.emit('press', this.layer.id);
  }
}

export class GalleryLayer extends CanvasLayer {
  protected animated = true;
  private cache = new Map<string, HTMLImageElement | null>();
  private pic(url: string): HTMLImageElement | null {
    if (!this.cache.has(url)) {
      this.cache.set(url, null);
      const img = new Image();
      img.onload = () => this.cache.set(url, img);
      img.src = url;
    }
    return this.cache.get(url) ?? null;
  }
  draw(ctx: CanvasRenderingContext2D, w: number, h: number, f: Frame) {
    const p = this.layer.props;
    if (p.background) {
      ctx.fillStyle = p.background;
      ctx.fillRect(0, 0, w, h);
    }
    const list: string[] = (Array.isArray(f.vars[p.var]) ? f.vars[p.var] : []).filter((x: any) => typeof x === 'string').slice(-60);
    if (!list.length) return;
    if (p.layout === 'slideshow') {
      const i = Math.floor(f.t / 1000 / Math.max(1, p.seconds)) % list.length;
      const img = this.pic(list[list.length - 1 - i]);
      if (img) ctx.drawImage(img, ...fitRect('contain', img.naturalWidth, img.naturalHeight, w, h));
      return;
    }
    if (p.layout === 'drift') {
      list.slice(-16).forEach((url, i) => {
        const img = this.pic(url);
        if (!img) return;
        const s = Math.min(w, h) * 0.28;
        const ph = i * 1.7;
        const x = ((Math.sin(f.t / 7000 + ph) + 1) / 2) * (w - s);
        const y = ((Math.cos(f.t / 9000 + ph * 1.3) + 1) / 2) * (h - s);
        ctx.save();
        ctx.translate(x + s / 2, y + s / 2);
        ctx.rotate(Math.sin(f.t / 5000 + ph) * 0.12);
        ctx.fillStyle = '#fff';
        ctx.fillRect(-s / 2 - 6, -s / 2 - 6, s + 12, s + 12);
        ctx.drawImage(img, ...fitRect('cover', img.naturalWidth, img.naturalHeight, s, s).map((v, k) => v - (k < 2 ? s / 2 : 0)) as [number, number, number, number]);
        ctx.restore();
      });
      return;
    }
    const cols = Math.max(1, p.columns || 4);
    const cw = w / cols;
    const ch = cw * 0.75;
    const rows = Math.max(1, Math.floor(h / ch));
    list.slice(-cols * rows).reverse().forEach((url, i) => {
      const img = this.pic(url);
      if (!img) return;
      const x = (i % cols) * cw, y = Math.floor(i / cols) * ch;
      const r = fitRect('contain', img.naturalWidth, img.naturalHeight, cw - 12, ch - 12);
      ctx.drawImage(img, x + 6 + r[0], y + 6 + r[1], r[2], r[3]);
    });
  }
}

export class QrLayer extends CanvasLayer {
  private value(f: Frame) {
    return interpolate(this.layer.props.text || '', f.vars, f.extra);
  }
  protected signature(f: Frame) {
    return JSON.stringify(this.layer.props) + this.value(f);
  }
  draw(ctx: CanvasRenderingContext2D, w: number, h: number, f: Frame) {
    const p = this.layer.props;
    const text = this.value(f);
    ctx.fillStyle = p.background || '#fff';
    ctx.fillRect(0, 0, w, h);
    if (!text) return;
    const modules = qrcode(text);
    const n = modules.length;
    const s = Math.min(w, h) / (n + 8);
    const ox = (w - s * n) / 2, oy = (h - s * n) / 2;
    ctx.fillStyle = p.color || '#000';
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (modules[y][x]) ctx.fillRect(ox + x * s, oy + y * s, s + 0.5, s + 0.5);
  }
}

export class ClockLayer extends CanvasLayer {
  protected animated = true;
  private last = '';
  update(f: Frame) {
    const v = this.value(f);
    if (v !== this.last) {
      this.last = v;
      this.animated = true;
      super.update(f);
    }
  }
  private value(f: Frame): string {
    const p = this.layer.props;
    const pad = (n: number) => String(Math.floor(n)).padStart(2, '0');
    switch (p.mode) {
      case 'date': return new Date().toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });
      case 'countdown': {
        const s = Math.max(0, Number(f.vars[p.var]) || 0);
        return `${pad(s / 60)}:${pad(s % 60)}`;
      }
      case 'timeline': {
        const tl = this.host.timelinePos(p.timeline, f.t);
        const s = tl?.pos ?? 0;
        return `${pad(s / 60)}:${pad(s % 60)}`;
      }
      default: return new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    }
  }
  draw(ctx: CanvasRenderingContext2D, w: number, h: number, f: Frame) {
    drawText(ctx, this.last || this.value(f), 0, 0, w, h, this.layer.props);
  }
}

export class GaugeLayer extends CanvasLayer {
  protected animated = true;
  private shown = 0;
  draw(ctx: CanvasRenderingContext2D, w: number, h: number, f: Frame) {
    const p = this.layer.props;
    const target = sourceValue(p, f);
    this.shown += (target - this.shown) * Math.min(1, f.dt * 10);
    const t = clamp((this.shown - p.min) / (p.max - p.min || 1), 0, 1);
    const label = localText(p.label, f.lang);
    const valueText = `${Math.round(this.shown * 10) / 10}${p.units ? ' ' + p.units : ''}`;
    if (p.style === 'bar') {
      roundRect(ctx, 0, h * 0.35, w, h * 0.3, h * 0.15);
      ctx.fillStyle = '#30363d';
      ctx.fill();
      roundRect(ctx, 0, h * 0.35, w * t, h * 0.3, h * 0.15);
      ctx.fillStyle = p.color;
      ctx.fill();
      drawText(ctx, `${label} ${valueText}`.trim(), 0, 0, w, h * 0.33, { font: 'Noto Sans', size: h * 0.2, weight: '600', color: '#e6edf3', align: 'left', valign: 'bottom', lineHeight: 1.1 });
      return;
    }
    if (p.style === 'number') {
      drawText(ctx, valueText, 0, 0, w, h * 0.75, { font: 'Noto Sans', size: h * 0.45, weight: '700', color: p.color, align: 'center', valign: 'middle', lineHeight: 1 });
      drawText(ctx, label, 0, h * 0.72, w, h * 0.28, { font: 'Noto Sans', size: h * 0.14, weight: '400', color: '#8b949e', align: 'center', valign: 'top', lineHeight: 1 });
      return;
    }
    const r = Math.min(w, h) * 0.42;
    const cx = w / 2, cy = h * 0.55;
    const a0 = Math.PI * 0.75, a1 = Math.PI * 2.25;
    ctx.lineCap = 'round';
    ctx.lineWidth = r * 0.16;
    ctx.strokeStyle = '#30363d';
    ctx.beginPath();
    ctx.arc(cx, cy, r, a0, a1);
    ctx.stroke();
    ctx.strokeStyle = p.color;
    ctx.beginPath();
    ctx.arc(cx, cy, r, a0, a0 + (a1 - a0) * t);
    ctx.stroke();
    const a = a0 + (a1 - a0) * t;
    ctx.strokeStyle = '#e6edf3';
    ctx.lineWidth = r * 0.04;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(a) * r * 0.78, cy + Math.sin(a) * r * 0.78);
    ctx.stroke();
    drawText(ctx, valueText, 0, cy + r * 0.2, w, r * 0.5, { font: 'Noto Sans', size: r * 0.26, weight: '700', color: '#e6edf3', align: 'center', valign: 'top', lineHeight: 1 });
    if (label) drawText(ctx, label, 0, 0, w, cy - r - 4, { font: 'Noto Sans', size: r * 0.16, weight: '600', color: '#8b949e', align: 'center', valign: 'bottom', lineHeight: 1 });
  }
}

export class ChartLayer extends CanvasLayer {
  protected animated = true;
  private samples: [number, number][] = [];
  private lastSample = 0;
  draw(ctx: CanvasRenderingContext2D, w: number, h: number, f: Frame) {
    const p = this.layer.props;
    const now = f.t;
    if (now - this.lastSample > 50) {
      this.samples.push([now, sourceValue(p, f)]);
      this.lastSample = now;
    }
    const span = Math.max(1, p.seconds) * 1000;
    while (this.samples.length && this.samples[0][0] < now - span) this.samples.shift();
    ctx.fillStyle = '#0d1117cc';
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = '#30363d';
    ctx.lineWidth = 1;
    for (let i = 1; i < 4; i++) {
      ctx.beginPath();
      ctx.moveTo(0, (h * i) / 4);
      ctx.lineTo(w, (h * i) / 4);
      ctx.stroke();
    }
    const label = localText(p.label, f.lang);
    if (label) drawText(ctx, label, 10, 6, w - 20, 30, { font: 'Noto Sans', size: Math.min(24, h * 0.1), weight: '600', color: '#8b949e', align: 'left', valign: 'top', lineHeight: 1 });
    if (this.samples.length < 2) return;
    const x = (t: number) => w - ((now - t) / span) * w;
    const y = (v: number) => h - clamp((v - p.min) / (p.max - p.min || 1), 0, 1) * (h - 8) - 4;
    ctx.beginPath();
    this.samples.forEach(([t, v], i) => (i ? ctx.lineTo(x(t), y(v)) : ctx.moveTo(x(t), y(v))));
    ctx.strokeStyle = p.color;
    ctx.lineWidth = 3;
    ctx.lineJoin = 'round';
    ctx.stroke();
    if (p.fill) {
      ctx.lineTo(x(this.samples[this.samples.length - 1][0]), h);
      ctx.lineTo(x(this.samples[0][0]), h);
      ctx.closePath();
      ctx.fillStyle = p.color + '33';
      ctx.fill();
    }
    const last = this.samples[this.samples.length - 1][1];
    ctx.font = fontCss({ font: 'JetBrains Mono', size: Math.min(28, h * 0.12), weight: '600' });
    ctx.fillStyle = '#e6edf3';
    ctx.textAlign = 'right';
    ctx.fillText(String(Math.round(last * 10) / 10), w - 10, Math.min(34, h * 0.16));
    ctx.textAlign = 'left';
  }
}
