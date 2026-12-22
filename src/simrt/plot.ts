// Plots for simulation packs: strip charts that scroll with time (push) and x–y curves (set), with a second
// axis, log axes, reference lines, markers and a legend that shows the latest values.

import { colorOf, type Theme } from './theme';
import { ticks, fmt } from './lib/index';

export interface Axis { label?: string; min?: number | null; max?: number | null; log?: boolean; include?: number[] | null; minSpan?: number; format?(v: number): string; window?: number }
export interface SeriesDef { id: string; label?: string; color?: number | string; axis?: 'y' | 'y2'; width?: number; dash?: number[]; fill?: boolean; digits?: number }
export interface PlotOptions { title?: string; height?: number; parent?: HTMLElement; mode?: 'strip' | 'xy'; x?: Axis; y?: Axis; y2?: Axis; series: SeriesDef[] }

export class Plot {
  el: HTMLElement;
  private canvas: HTMLCanvasElement;
  private legend: HTMLElement;
  private data = new Map<string, { xs: number[]; ys: number[] }>();
  private points = new Map<string, [number, number]>();
  private refLines: { x?: number; y?: number; label?: string }[] = [];
  private axes: { x: Axis; y: Axis; y2: Axis };
  private mode: 'strip' | 'xy';
  private pending = false;
  private latest = new Map<string, number>();
  private series: SeriesDef[];

  constructor(o: PlotOptions, private theme: () => Theme) {
    this.mode = o.mode ?? 'strip';
    this.series = o.series ?? [];
    this.axes = { x: { ...(o.x ?? {}) }, y: { ...(o.y ?? {}) }, y2: { ...(o.y2 ?? {}) } };
    this.el = document.createElement('div');
    this.el.className = 'sr-plot';
    const head = document.createElement('div');
    head.className = 'sr-plot-head';
    if (o.title) {
      const t = document.createElement('span');
      t.className = 'sr-plot-title';
      t.textContent = o.title;
      head.appendChild(t);
    }
    this.legend = document.createElement('span');
    this.legend.className = 'sr-plot-legend';
    head.appendChild(this.legend);
    this.el.appendChild(head);
    this.canvas = document.createElement('canvas');
    this.canvas.style.height = `${o.height ?? 150}px`;
    this.el.appendChild(this.canvas);
    for (const s of this.series) this.data.set(s.id, { xs: [], ys: [] });
    new ResizeObserver(() => this.redraw()).observe(this.canvas);
    this.drawLegend();
  }

  /** Strip chart: a sample at time t (seconds). */
  push(t: number, values: Record<string, number>) {
    const win = this.axes.x.window ?? 60;
    for (const [id, v] of Object.entries(values)) {
      let d = this.data.get(id);
      if (!d) this.data.set(id, (d = { xs: [], ys: [] }));
      d.xs.push(t);
      d.ys.push(v);
      this.latest.set(id, v);
      // Keep a little more than the window (one sample before it, to draw the line to the edge).
      let cut = 0;
      while (cut < d.xs.length - 2 && d.xs[cut + 1] < t - win) cut++;
      if (cut > 0) {
        d.xs.splice(0, cut);
        d.ys.splice(0, cut);
      }
    }
    this.redraw();
  }
  /** x–y plot: replaces a curve, from (id, xs, ys) or (id, [[x, y], …]). */
  set(id: string, xs: number[] | [number, number][], ys?: number[]) {
    let X: number[], Y: number[];
    if (ys) {
      X = Array.from(xs as number[]);
      Y = Array.from(ys);
    } else {
      X = (xs as [number, number][]).map((p) => p[0]);
      Y = (xs as [number, number][]).map((p) => p[1]);
    }
    this.data.set(id, { xs: X, ys: Y });
    if (Y.length) this.latest.set(id, Y[Y.length - 1]);
    this.redraw();
  }
  point(id: string, x: number, y: number) {
    this.points.set(id, [x, y]);
    this.latest.set(id, y);
    this.redraw();
  }
  refs(lines: { x?: number; y?: number; label?: string }[]) {
    this.refLines = lines ?? [];
    this.redraw();
  }
  axis(id: 'x' | 'y' | 'y2', props: Axis) {
    Object.assign(this.axes[id], props);
    this.redraw();
  }
  clear() {
    for (const d of this.data.values()) {
      d.xs.length = 0;
      d.ys.length = 0;
    }
    this.points.clear();
    this.latest.clear();
    this.redraw();
  }

  private drawLegend() {
    const th = this.theme();
    this.legend.textContent = '';
    this.series.forEach((s, i) => {
      if (!s.label) return;
      const item = document.createElement('span');
      item.className = 'sr-plot-key';
      const sw = document.createElement('i');
      sw.style.background = colorOf(th, s.color, i);
      const v = this.latest.get(s.id);
      item.append(sw, document.createTextNode(`${s.label}${v !== undefined && Number.isFinite(v) ? ` ${fmt(v, s.digits ?? digitsFor(v))}` : ''}`));
      this.legend.appendChild(item);
    });
  }

  redraw() {
    if (this.pending) return;
    this.pending = true;
    requestAnimationFrame(() => {
      this.pending = false;
      this.draw();
      this.drawLegend();
    });
  }

  private range(axis: Axis, values: number[]): [number, number] {
    let lo = Infinity, hi = -Infinity;
    for (const v of values) {
      if (!Number.isFinite(v) || (axis.log && v <= 0)) continue;
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    for (const v of axis.include ?? []) {
      lo = Math.min(lo, v);
      hi = Math.max(hi, v);
    }
    if (axis.min !== null && axis.min !== undefined) lo = axis.min;
    if (axis.max !== null && axis.max !== undefined) hi = axis.max;
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) return axis.log ? [1, 10] : [0, 1];
    if (axis.log) {
      lo = Math.max(lo, 1e-300);
      if (hi <= lo) hi = lo * 10;
      return [lo, hi];
    }
    const span = Math.max(hi - lo, axis.minSpan ?? 0);
    if (span <= 0) return [lo - Math.max(1, Math.abs(lo) * 0.1), hi + Math.max(1, Math.abs(hi) * 0.1)];
    if (hi - lo < span) {
      const mid = (hi + lo) / 2;
      lo = mid - span / 2;
      hi = mid + span / 2;
    }
    // A little room above and below a range found from the data.
    const pad = (hi - lo) * 0.06;
    if (axis.min === null || axis.min === undefined) lo -= pad;
    if (axis.max === null || axis.max === undefined) hi += pad;
    return [lo, hi];
  }

  private draw() {
    const th = this.theme();
    const c = this.canvas;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const W = c.clientWidth, H = c.clientHeight;
    if (W < 4 || H < 4) return;
    if (c.width !== Math.round(W * dpr) || c.height !== Math.round(H * dpr)) {
      c.width = Math.round(W * dpr);
      c.height = Math.round(H * dpr);
    }
    const ctx = c.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    const hasY2 = this.series.some((s) => s.axis === 'y2');
    const font = `11px ${th.fontMono}`;
    ctx.font = font;
    const left = 46, right = hasY2 ? 46 : 12, top = 8, bottom = 22;
    const pw = Math.max(10, W - left - right), ph = Math.max(10, H - top - bottom);
    // Ranges.
    let xr: [number, number];
    const allX: number[] = [];
    for (const d of this.data.values()) allX.push(...(d.xs.length ? [d.xs[0], d.xs[d.xs.length - 1]] : []));
    if (this.mode === 'strip') {
      const win = this.axes.x.window ?? 60;
      const last = allX.length ? Math.max(...allX) : 0;
      xr = [Math.max(0, last - win), Math.max(win, last)];
      if (last < win) xr = [0, win];
    } else {
      const xsAll: number[] = [];
      for (const d of this.data.values()) xsAll.push(...d.xs);
      for (const p of this.points.values()) xsAll.push(p[0]);
      xr = this.range(this.axes.x, xsAll);
    }
    const ysOf = (axis: 'y' | 'y2') => {
      const out: number[] = [];
      for (const s of this.series) {
        if ((s.axis ?? 'y') !== axis) continue;
        const d = this.data.get(s.id);
        if (d) for (let i = 0; i < d.ys.length; i++) if (d.xs[i] >= xr[0] - 1e-9 || this.mode === 'xy') out.push(d.ys[i]);
        const p = this.points.get(s.id);
        if (p) out.push(p[1]);
      }
      if (axis === 'y') for (const r of this.refLines) if (r.y !== undefined) out.push(r.y);
      return out;
    };
    const yr = this.range(this.axes.y, ysOf('y'));
    const y2r = this.range(this.axes.y2, ysOf('y2'));
    const map = (v: number, r: [number, number], log?: boolean) => (log ? (Math.log10(v) - Math.log10(r[0])) / (Math.log10(r[1]) - Math.log10(r[0]) || 1) : (v - r[0]) / (r[1] - r[0] || 1));
    const X = (v: number) => left + map(v, xr, this.axes.x.log) * pw;
    const Y = (v: number, a: 'y' | 'y2' = 'y') => top + ph - map(v, a === 'y' ? yr : y2r, a === 'y' ? this.axes.y.log : this.axes.y2.log) * ph;
    // Grid and labels.
    ctx.strokeStyle = th.line;
    ctx.lineWidth = 1;
    ctx.fillStyle = th.muted;
    ctx.textBaseline = 'middle';
    const tickList = (r: [number, number], log?: boolean, n = 5) => (log ? logTicks(r) : ticks(r[0], r[1], n));
    const label = (axis: Axis, v: number) => (axis.format ? axis.format(v) : shortNum(v));
    ctx.textAlign = 'right';
    for (const v of tickList(yr, this.axes.y.log, Math.max(2, Math.round(ph / 32)))) {
      const y = Math.round(Y(v)) + 0.5;
      ctx.globalAlpha = 0.6;
      ctx.beginPath();
      ctx.moveTo(left, y);
      ctx.lineTo(left + pw, y);
      ctx.stroke();
      ctx.globalAlpha = 1;
      ctx.fillText(label(this.axes.y, v), left - 5, y);
    }
    if (hasY2) {
      ctx.textAlign = 'left';
      for (const v of tickList(y2r, this.axes.y2.log, Math.max(2, Math.round(ph / 32)))) ctx.fillText(label(this.axes.y2, v), left + pw + 5, Y(v, 'y2'));
    }
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (const v of tickList(xr, this.axes.x.log, Math.max(2, Math.round(pw / 70)))) {
      const x = Math.round(X(v)) + 0.5;
      ctx.globalAlpha = 0.6;
      ctx.beginPath();
      ctx.moveTo(x, top);
      ctx.lineTo(x, top + ph);
      ctx.stroke();
      ctx.globalAlpha = 1;
      ctx.fillText(label(this.axes.x, v), x, top + ph + 5);
    }
    // Axis names.
    ctx.fillStyle = th.muted;
    if (this.axes.x.label) {
      ctx.textAlign = 'right';
      ctx.textBaseline = 'bottom';
      ctx.fillText(this.axes.x.label, left + pw, top + ph - 3);
    }
    if (this.axes.y.label) {
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(this.axes.y.label, left + 4, top + 2);
    }
    if (hasY2 && this.axes.y2.label) {
      ctx.textAlign = 'right';
      ctx.textBaseline = 'top';
      ctx.fillText(this.axes.y2.label, left + pw - 4, top + 2);
    }
    ctx.strokeStyle = th.line;
    ctx.strokeRect(left + 0.5, top + 0.5, pw, ph);
    // Reference lines.
    ctx.save();
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = th.muted;
    for (const r of this.refLines) {
      ctx.beginPath();
      if (r.y !== undefined) {
        const y = Y(r.y);
        ctx.moveTo(left, y);
        ctx.lineTo(left + pw, y);
        ctx.stroke();
        if (r.label) {
          ctx.textAlign = 'right';
          ctx.textBaseline = 'bottom';
          ctx.fillText(r.label, left + pw - 4, y - 2);
        }
      } else if (r.x !== undefined) {
        const x = X(r.x);
        ctx.moveTo(x, top);
        ctx.lineTo(x, top + ph);
        ctx.stroke();
        if (r.label) {
          ctx.textAlign = 'left';
          ctx.textBaseline = 'top';
          ctx.fillText(r.label, x + 3, top + 3);
        }
      }
    }
    ctx.restore();
    // Curves.
    ctx.save();
    ctx.beginPath();
    ctx.rect(left, top, pw, ph);
    ctx.clip();
    this.series.forEach((s, i) => {
      const d = this.data.get(s.id);
      const color = colorOf(th, s.color, i);
      const ax = s.axis ?? 'y';
      if (d && d.xs.length) {
        ctx.beginPath();
        let started = false;
        for (let k = 0; k < d.xs.length; k++) {
          const v = d.ys[k];
          if (!Number.isFinite(v) || ((ax === 'y' ? this.axes.y.log : this.axes.y2.log) && v <= 0)) {
            started = false;
            continue;
          }
          const x = X(d.xs[k]), y = Y(v, ax);
          if (!started) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
          started = true;
        }
        ctx.strokeStyle = color;
        ctx.lineWidth = s.width ?? 2;
        ctx.setLineDash(s.dash ?? []);
        ctx.lineJoin = 'round';
        ctx.stroke();
        if (s.fill) {
          ctx.lineTo(X(d.xs[d.xs.length - 1]), top + ph);
          ctx.lineTo(X(d.xs[0]), top + ph);
          ctx.closePath();
          ctx.globalAlpha = 0.18;
          ctx.fillStyle = color;
          ctx.fill();
          ctx.globalAlpha = 1;
        }
      }
      const p = this.points.get(s.id);
      if (p) {
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.arc(X(p[0]), Y(p[1], ax), 5, 0, Math.PI * 2);
        ctx.fillStyle = color;
        ctx.fill();
        ctx.strokeStyle = th.bg;
        ctx.lineWidth = 2;
        ctx.stroke();
      }
    });
    ctx.restore();
  }
}

function digitsFor(v: number) {
  const a = Math.abs(v);
  return a >= 100 ? 0 : a >= 10 ? 1 : a >= 1 ? 2 : 3;
}

function shortNum(v: number): string {
  const a = Math.abs(v);
  if (a === 0) return '0';
  if (a >= 1e6 || a < 1e-3) return v.toExponential(0).replace('e+', 'e').replace('-', '−');
  if (a >= 1000) return `${+(v / 1000).toFixed(a >= 1e4 ? 0 : 1)}k`.replace('-', '−');
  return String(+v.toPrecision(4)).replace('-', '−');
}

function logTicks(r: [number, number]): number[] {
  const out: number[] = [];
  for (let e = Math.floor(Math.log10(r[0])); e <= Math.ceil(Math.log10(r[1])); e++) {
    const v = Math.pow(10, e);
    if (v >= r[0] * 0.999 && v <= r[1] * 1.001) out.push(v);
  }
  return out.length >= 2 ? out : [r[0], r[1]];
}
