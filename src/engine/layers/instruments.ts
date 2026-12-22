// Instruments: an oscilloscope for an ExpEYES-17 / SEELab3 in the exhibit's hardware list. Meters
// and data loggers use the Gauge and Live chart layers with the device's channels.

import { api } from '../../shared/api';
import { CanvasLayer, clamp, type Frame } from './base';
import { drawText, localText } from '../text';

const COLORS = ['#f5d90a', '#3fb950', '#58a6ff', '#f778ba'];

export class ScopeLayer extends CanvasLayer {
  protected animated = true;
  private traces: { t: number[]; traces: Record<string, number[]> } | null = null;
  private busy = false;
  private last = 0;
  private error = '';

  private request(f: Frame) {
    const p = this.layer.props;
    const fps = clamp(Number(p.fps) || 8, 1, 30);
    if (this.busy || f.t - this.last < 1000 / fps) return;
    this.busy = true;
    this.last = f.t;
    const samples = clamp(Math.round(Number(p.samples) || 500), 50, 2500);
    const windowMs = Math.max(0.5, Number(p.window) || 10);
    const chans = p.mode === 'xy' ? 2 : p.channels === '4' ? 4 : p.channels === '2' ? 2 : 1;
    const body: Record<string, unknown> = { device: p.device, first: p.first || 'A1', channels: chans, samples, tg: (windowMs * 1000) / samples, free: p.trigger === 'free', ranges: { A1: Number(p.range) || 16, A2: Number(p.range) || 16 } };
    if (p.trigger === 'level') body.trigger = Number(p.level) || 0;
    api('/api/expeyes/capture', body)
      .then((r) => {
        this.traces = r;
        this.error = '';
      })
      .catch((e) => (this.error = String(e?.message ?? e)))
      .finally(() => (this.busy = false));
  }

  draw(ctx: CanvasRenderingContext2D, w: number, h: number, f: Frame) {
    const p = this.layer.props;
    if (p.device) this.request(f);
    const classic = p.style !== 'modern';
    ctx.fillStyle = p.background || (classic ? '#020a04' : '#0d1117');
    ctx.fillRect(0, 0, w, h);
    const range = Number(p.range) || 16;
    const divX = 10;
    const divY = 8;
    if (p.grid !== false) {
      ctx.strokeStyle = classic ? '#0f3a1c' : '#21262d';
      ctx.lineWidth = 1;
      for (let i = 1; i < divX; i++) {
        ctx.beginPath();
        ctx.moveTo((w * i) / divX, 0);
        ctx.lineTo((w * i) / divX, h);
        ctx.stroke();
      }
      for (let i = 1; i < divY; i++) {
        ctx.beginPath();
        ctx.moveTo(0, (h * i) / divY);
        ctx.lineTo(w, (h * i) / divY);
        ctx.stroke();
      }
      ctx.strokeStyle = classic ? '#1d6b35' : '#30363d';
      ctx.beginPath();
      ctx.moveTo(0, h / 2);
      ctx.lineTo(w, h / 2);
      ctx.moveTo(w / 2, 0);
      ctx.lineTo(w / 2, h);
      ctx.stroke();
    }
    const fontSize = Math.max(11, Math.min(22, h * 0.045));
    const label = localText(p.label, f.lang);
    if (label) drawText(ctx, label, 12, 8, w - 24, fontSize * 1.6, { font: 'Noto Sans', size: fontSize * 1.2, weight: '600', color: '#e6edf3', align: 'left', valign: 'top', lineHeight: 1 });
    if (!p.device) {
      drawText(ctx, 'Choose an ExpEYES device', 0, 0, w, h, { font: 'Noto Sans', size: fontSize * 1.4, weight: '400', color: '#8b949e', align: 'center', valign: 'middle', lineHeight: 1.2 });
      return;
    }
    const data = this.traces;
    if (!data) {
      drawText(ctx, this.error || 'Connecting…', 0, 0, w, h, { font: 'Noto Sans', size: fontSize, weight: '400', color: this.error ? '#f85149' : '#8b949e', align: 'center', valign: 'middle', lineHeight: 1.2 });
      return;
    }
    const names = Object.keys(data.traces);
    const y = (v: number) => h / 2 - (clamp(v, -range, range) / range) * (h / 2 - 2);
    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(1.5, h / 220);
    if (classic) {
      ctx.shadowBlur = 8;
    }
    if (p.mode === 'xy' && names.length >= 2) {
      const a = data.traces[names[0]];
      const b = data.traces[names[1]];
      const x = (v: number) => w / 2 + (clamp(v, -range, range) / range) * (w / 2 - 2);
      ctx.strokeStyle = classic ? '#39ff7a' : p.color || COLORS[0];
      ctx.shadowColor = ctx.strokeStyle as string;
      ctx.beginPath();
      a.forEach((v, i) => (i ? ctx.lineTo(x(v), y(b[i])) : ctx.moveTo(x(v), y(b[i]))));
      ctx.stroke();
    } else {
      const n = data.t.length;
      names.forEach((name, k) => {
        const tr = data.traces[name];
        ctx.strokeStyle = classic && k === 0 ? '#39ff7a' : (k === 0 && p.color) || COLORS[k % COLORS.length];
        ctx.shadowColor = ctx.strokeStyle as string;
        ctx.beginPath();
        tr.forEach((v, i) => {
          const px = (i / Math.max(1, n - 1)) * w;
          if (i) ctx.lineTo(px, y(v));
          else ctx.moveTo(px, y(v));
        });
        ctx.stroke();
      });
    }
    ctx.shadowBlur = 0;
    if (p.legend !== false) {
      const t = data.t[data.t.length - 1] ?? 0;
      const per = `${+(range / (divY / 2)).toPrecision(2)} V/div · ${+(t / divX).toPrecision(2)} ms/div`;
      const legend = p.mode === 'xy' ? `${names[0]} → x · ${names[1]} → y · ${+(range / (divY / 2)).toPrecision(2)} V/div` : `${names.join(' · ')} · ${per}`;
      drawText(ctx, legend, 12, h - fontSize * 1.8, w - 24, fontSize * 1.6, { font: 'JetBrains Mono', size: fontSize, weight: '400', color: classic ? '#5fd38a' : '#8b949e', align: 'left', valign: 'bottom', lineHeight: 1 });
    }
  }
}
