// Visitor controls: sliders, switches, text boxes (with an on-screen keyboard) and drawing pads.

import { CanvasLayer, clamp, type Frame, type PointerEv } from './base';
import { drawText, roundRect, interpolate, localText } from '../text';
import { scriptOf } from '../../shared/translit';

export class SliderLayer extends CanvasLayer {
  interactive = true;
  private dragging = false;
  private local: number | null = null;
  private lastSent = 0;
  private value(f: Frame): number {
    const p = this.layer.props;
    if (this.dragging && this.local !== null) return this.local;
    const v = Number(f.vars[p.var]);
    return Number.isFinite(v) ? v : p.min;
  }
  protected signature(f: Frame) {
    return JSON.stringify(this.layer.props) + this.value(f);
  }
  draw(ctx: CanvasRenderingContext2D, w: number, h: number, f: Frame) {
    const p = this.layer.props;
    const t = clamp((this.value(f) - p.min) / (p.max - p.min || 1), 0, 1);
    const vert = !!p.vertical;
    const thick = (vert ? w : h) * 0.28;
    const len = vert ? h : w;
    const knob = (vert ? w : h) * 0.42;
    ctx.fillStyle = p.track || '#30363d';
    if (vert) roundRect(ctx, (w - thick) / 2, knob, thick, h - 2 * knob, thick / 2);
    else roundRect(ctx, knob, (h - thick) / 2, w - 2 * knob, thick, thick / 2);
    ctx.fill();
    const pos = knob + (len - 2 * knob) * (vert ? 1 - t : t);
    ctx.fillStyle = p.color || '#58a6ff';
    if (vert) roundRect(ctx, (w - thick) / 2, pos, thick, h - knob - pos, thick / 2);
    else roundRect(ctx, knob, (h - thick) / 2, pos - knob, thick, thick / 2);
    ctx.fill();
    ctx.beginPath();
    if (vert) ctx.arc(w / 2, pos, knob, 0, Math.PI * 2);
    else ctx.arc(pos, h / 2, knob, 0, Math.PI * 2);
    ctx.fillStyle = '#e6edf3';
    ctx.fill();
  }
  pointer(e: PointerEv, f: Frame) {
    const p = this.layer.props;
    if (e.type === 'down') this.dragging = true;
    if (!this.dragging) return;
    const knob = (p.vertical ? this.w : this.h) * 0.42;
    const len = (p.vertical ? this.h : this.w) - 2 * knob;
    let t = p.vertical ? 1 - (e.y - knob) / len : (e.x - knob) / len;
    t = clamp(t, 0, 1);
    let v = p.min + t * (p.max - p.min);
    if (p.step > 0) v = Math.round(v / p.step) * p.step;
    v = Math.round(v * 1e6) / 1e6;
    const changed = v !== this.local;
    this.local = v;
    // Send at most 30 values per second while dragging, and the final one on release.
    if ((changed && f.t - this.lastSent > 33) || e.type === 'up') {
      this.lastSent = f.t;
      this.host.emit('change', this.layer.id, v);
    }
    if (e.type === 'up' || e.type === 'cancel') this.dragging = false;
  }
}

export class ToggleLayer extends CanvasLayer {
  interactive = true;
  private anim = 0;
  protected animated = true;
  draw(ctx: CanvasRenderingContext2D, w: number, h: number, f: Frame) {
    const p = this.layer.props;
    const on = !!f.vars[p.var] && f.vars[p.var] !== '0' && f.vars[p.var] !== 'false';
    this.anim += ((on ? 1 : 0) - this.anim) * Math.min(1, f.dt * 14);
    const r = Math.min(h / 2, w / 4);
    roundRect(ctx, 0, h / 2 - r, w, r * 2, r);
    ctx.fillStyle = on ? p.color || '#3fb950' : p.off || '#30363d';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(r + (w - 2 * r) * this.anim, h / 2, r * 0.82, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
  }
  pointer(e: PointerEv, f: Frame) {
    if (e.type !== 'up') return;
    const v = f.vars[this.layer.props.var];
    const on = !!v && v !== '0' && v !== 'false';
    this.host.emit('change', this.layer.id, !on);
  }
}

/** The script visitors spell into: one chosen, or that of the language they picked ('auto'). */
export function typingScript(choice: string | undefined, lang: string): string | undefined {
  if (!choice) return undefined;
  if (choice === 'auto') return scriptOf(lang) ?? undefined;
  return choice;
}

export class InputLayer extends CanvasLayer {
  interactive = true;
  private editing: string | null = null;
  protected signature(f: Frame) {
    return JSON.stringify(this.layer.props) + (this.editing ?? String(f.vars[this.layer.props.var] ?? '')) + f.lang;
  }
  draw(ctx: CanvasRenderingContext2D, w: number, h: number, f: Frame) {
    const p = this.layer.props;
    roundRect(ctx, 1, 1, w - 2, h - 2, 10);
    ctx.fillStyle = p.background || '#0d1117';
    ctx.fill();
    ctx.strokeStyle = this.editing !== null ? '#58a6ff' : '#30363d';
    ctx.lineWidth = 3;
    ctx.stroke();
    const value = this.editing ?? String(f.vars[p.var] ?? '');
    const hint = interpolate(localText(p.placeholder, f.lang), f.vars, f.extra);
    drawText(ctx, value || hint, 16, 0, w - 32, h, { font: 'Noto Sans', size: p.size || 36, weight: '400', color: value ? p.color || '#e6edf3' : '#8b949e', align: 'left', valign: 'middle', lineHeight: 1.2 });
  }
  pointer(e: PointerEv, f: Frame) {
    if (e.type !== 'up' || this.editing !== null) return;
    const p = this.layer.props;
    this.editing = String(f.vars[p.var] ?? '');
    this.host.keyboard(true, {
      value: this.editing,
      maxLength: p.maxLength || 80,
      script: typingScript(p.script, f.lang),
      submit: (v) => {
        this.editing = null;
        this.host.emit('change', this.layer.id, v);
      },
      cancel: () => (this.editing = null),
    });
  }
}

/** A drawing pad: strokes stay on this computer until the visitor sends the picture. */
export class DrawingLayer extends CanvasLayer {
  interactive = true;
  protected animated = true;
  private paper = document.createElement('canvas');
  private pctx = this.paper.getContext('2d')!;
  private strokes = new Map<number, [number, number]>();
  private color = '';
  private sending = false;
  private message = '';
  private messageUntil = 0;
  private visit = -1;

  private bar(h: number) {
    return Math.max(56, h * 0.12);
  }

  /** Distance between pens: closer together when many would reach the buttons. */
  private penStep(w: number, bar: number, n: number) {
    return Math.min(bar * 0.9, (w - bar * 5) / Math.max(1, n));
  }

  draw(ctx: CanvasRenderingContext2D, w: number, h: number, f: Frame) {
    const p = this.layer.props;
    const bar = this.bar(h);
    const colors: string[] = String(p.colors || '#111111').split(',').map((c) => c.trim()).filter(Boolean);
    if (!this.color) this.color = colors[0];
    if (f.state?.visit !== this.visit) {
      // A new visitor gets a clean sheet.
      this.visit = f.state?.visit ?? 0;
      this.clear(w, h - bar);
    }
    if (this.paper.width !== Math.round(w) || this.paper.height !== Math.round(h - bar)) this.clear(w, h - bar);
    ctx.drawImage(this.paper, 0, 0);
    // Tool bar: pens, clear, send.
    ctx.fillStyle = '#161b22';
    ctx.fillRect(0, h - bar, w, bar);
    const step = this.penStep(w, bar, colors.length);
    const r = Math.min(bar * 0.32, step * 0.4);
    colors.forEach((c, i) => {
      ctx.beginPath();
      ctx.arc(bar * 0.15 + step * (i + 0.5), h - bar / 2, r, 0, Math.PI * 2);
      ctx.fillStyle = c;
      ctx.fill();
      // A ring shows the chosen pen; a faint one keeps dark pens visible on the bar.
      ctx.lineWidth = c === this.color ? 4 : 2;
      ctx.strokeStyle = c === this.color ? '#58a6ff' : '#484f58';
      ctx.stroke();
    });
    const btn = (label: string, x: number, bg: string) => {
      roundRect(ctx, x, h - bar * 0.85, bar * 2.2, bar * 0.7, 10);
      ctx.fillStyle = bg;
      ctx.fill();
      drawText(ctx, label, x, h - bar * 0.85, bar * 2.2, bar * 0.7, { font: 'Noto Sans', size: bar * 0.3, weight: '600', color: '#ffffff', align: 'center', valign: 'middle', lineHeight: 1 });
    };
    btn('Clear', w - bar * 4.8, '#30363d');
    btn(this.sending ? '…' : 'Send ✓', w - bar * 2.4, '#238636');
    if (f.t < this.messageUntil) {
      roundRect(ctx, w / 2 - 220, (h - bar) / 2 - 40, 440, 80, 16);
      ctx.fillStyle = '#000000b0';
      ctx.fill();
      drawText(ctx, this.message, w / 2 - 220, (h - bar) / 2 - 40, 440, 80, { font: 'Noto Sans', size: 32, weight: '600', color: '#fff', align: 'center', valign: 'middle', lineHeight: 1 });
    }
  }

  private clear(w: number, h: number) {
    this.paper.width = Math.max(1, Math.round(w));
    this.paper.height = Math.max(1, Math.round(h));
    this.pctx.fillStyle = this.layer.props.background || '#ffffff';
    this.pctx.fillRect(0, 0, this.paper.width, this.paper.height);
  }

  pointer(e: PointerEv, f: Frame) {
    const p = this.layer.props;
    const bar = this.bar(this.h);
    if (e.y > this.h - bar) {
      if (e.type !== 'up') return;
      const colors: string[] = String(p.colors || '#111111').split(',').map((c) => c.trim()).filter(Boolean);
      const step = this.penStep(this.w, bar, colors.length);
      const i = Math.floor((e.x - bar * 0.15) / step);
      if (e.x >= bar * 0.15 && e.x < bar * 0.15 + colors.length * step && colors[i]) this.color = colors[i];
      else if (e.x > this.w - bar * 4.8 && e.x < this.w - bar * 2.6) this.clear(this.w, this.h - bar);
      else if (e.x > this.w - bar * 2.4) this.send(f);
      return;
    }
    if (e.type === 'down') this.strokes.set(e.id, [e.x, e.y]);
    const last = this.strokes.get(e.id);
    if (!last) return;
    if (e.type === 'move' || e.type === 'up') {
      const c = this.pctx;
      c.strokeStyle = this.color;
      c.lineWidth = p.brush || 8;
      c.lineCap = 'round';
      c.lineJoin = 'round';
      c.beginPath();
      c.moveTo(last[0], last[1]);
      c.lineTo(e.x, e.y);
      c.stroke();
      this.strokes.set(e.id, [e.x, e.y]);
    }
    if (e.type === 'up' || e.type === 'cancel') this.strokes.delete(e.id);
  }

  private send(f: Frame) {
    if (this.sending) return;
    this.sending = true;
    this.paper.toBlob(async (blob) => {
      try {
        if (!blob) throw new Error('empty');
        const url = await this.host.upload(blob, 'image/png');
        this.host.emit('change', this.layer.id, url);
        this.message = 'Sent — thank you!';
        this.clear(this.w, this.h - this.bar(this.h));
      } catch {
        this.message = 'Could not send, please try again';
      }
      this.messageUntil = f.t + 2500;
      this.sending = false;
    }, 'image/png');
  }
}
