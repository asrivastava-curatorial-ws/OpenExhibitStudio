// The visitors' sandbox: big tool buttons, play and start-over, the on-screen controls (buttons, switches,
// sliders), a tray of ready-made parts and the lesson card, all drawn on the sandbox's own canvas, with what a
// touch hits. Scene layers (layer.ts) and the Studio's visitor preview use it.

import type { SbControl, SbObject } from '../../shared/model';
import type { SandboxSim } from './sim';
import { TOOLS, type SandboxTools, type ToolId } from './tools';
import { localOutline } from './geom';
import { shade } from './draw';

export type Hit =
  | { kind: 'tool'; tool: ToolId }
  | { kind: 'play' }
  | { kind: 'reset' }
  | { kind: 'control'; control: SbControl; x: number; w: number }
  | { kind: 'part'; part: SbObject }
  | { kind: 'lesson'; step: number }
  | { kind: 'panel' };

interface Region {
  x: number;
  y: number;
  w: number;
  h: number;
  hit: Hit;
}

export interface KioskState {
  sim: SandboxSim;
  tools: SandboxTools;
  step: number;
  /** Lesson steps whose check passed. */
  done: Set<number>;
  /** Buttons being held. */
  held: Set<string>;
}

function rr(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function wrap(ctx: CanvasRenderingContext2D, text: string, width: number): string[] {
  const out: string[] = [];
  for (const para of text.split('\n')) {
    let line = '';
    for (const word of para.split(/\s+/)) {
      const t = line ? `${line} ${word}` : word;
      if (ctx.measureText(t).width > width && line) {
        out.push(line);
        line = word;
      } else line = t;
    }
    out.push(line);
  }
  return out;
}

export class KioskUi {
  private regions: Region[] = [];

  /** Draws the visitors' controls over the sandbox (u: scale, 1 at 1080 pixels high). */
  draw(ctx: CanvasRenderingContext2D, w: number, h: number, st: KioskState) {
    const sim = st.sim;
    const k = sim.def.kiosk;
    const u = h / 1080;
    this.regions = [];
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    // Tools down the left.
    const tools = (k?.tools ?? []).map((id) => TOOLS.find((t) => t.id === id)).filter((t): t is (typeof TOOLS)[number] => !!t);
    const bs = 88 * u, gap = 10 * u;
    let y = 24 * u;
    for (const t of tools) {
      const on = st.tools.tool === t.id;
      rr(ctx, 20 * u, y, bs, bs, 16 * u);
      ctx.fillStyle = on ? '#1f6febee' : '#161b22d9';
      ctx.fill();
      ctx.strokeStyle = on ? '#58a6ff' : '#30363d';
      ctx.lineWidth = 2 * u;
      ctx.stroke();
      ctx.fillStyle = '#f0f6fc';
      ctx.font = `${34 * u}px 'Noto Sans', sans-serif`;
      ctx.fillText(t.icon, 20 * u + bs / 2, y + bs * 0.4);
      ctx.font = `600 ${15 * u}px 'Noto Sans', sans-serif`;
      ctx.fillText(t.label, 20 * u + bs / 2, y + bs * 0.8);
      this.regions.push({ x: 20 * u, y, w: bs, h: bs, hit: { kind: 'tool', tool: t.id } });
      y += bs + gap;
    }
    // Play and start over, bottom left.
    const pb = 96 * u;
    const py = h - pb - 24 * u;
    rr(ctx, 20 * u, py, pb, pb, pb / 2);
    ctx.fillStyle = sim.running ? '#da3633e6' : '#238636e6';
    ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.font = `${44 * u}px 'Noto Sans', sans-serif`;
    ctx.fillText(sim.running ? '❚❚' : '▶', 20 * u + pb / 2, py + pb / 2 + 2 * u);
    this.regions.push({ x: 20 * u, y: py, w: pb, h: pb, hit: { kind: 'play' } });
    rr(ctx, 30 * u + pb, py + pb * 0.2, pb * 0.6, pb * 0.6, pb * 0.3);
    ctx.fillStyle = '#30363de6';
    ctx.fill();
    ctx.fillStyle = '#f0f6fc';
    ctx.font = `${30 * u}px 'Noto Sans', sans-serif`;
    ctx.fillText('↺', 30 * u + pb + pb * 0.3, py + pb / 2 + 2 * u);
    this.regions.push({ x: 30 * u + pb, y: py + pb * 0.2, w: pb * 0.6, h: pb * 0.6, hit: { kind: 'reset' } });
    // Controls, top right.
    const cw = 250 * u;
    let cy = 24 * u;
    for (const c of k?.controls ?? []) {
      const x = w - cw - 24 * u;
      const color = c.color || '#1f6feb';
      if (c.kind === 'slider') {
        const v = Number(sim.controlValue(c));
        const lo = c.min ?? 0, hi = c.max ?? 1;
        const f = hi > lo ? Math.max(0, Math.min(1, (v - lo) / (hi - lo))) : 0;
        rr(ctx, x, cy, cw, 92 * u, 16 * u);
        ctx.fillStyle = '#161b22d9';
        ctx.fill();
        ctx.fillStyle = '#c9d1d9';
        ctx.font = `600 ${17 * u}px 'Noto Sans', sans-serif`;
        ctx.textAlign = 'left';
        ctx.fillText(c.label, x + 18 * u, cy + 24 * u);
        ctx.textAlign = 'right';
        ctx.fillText(fmt(v), x + cw - 18 * u, cy + 24 * u);
        ctx.textAlign = 'center';
        const tx = x + 24 * u, tw = cw - 48 * u, ty = cy + 62 * u;
        rr(ctx, tx, ty - 5 * u, tw, 10 * u, 5 * u);
        ctx.fillStyle = '#30363d';
        ctx.fill();
        rr(ctx, tx, ty - 5 * u, tw * f, 10 * u, 5 * u);
        ctx.fillStyle = color;
        ctx.fill();
        ctx.beginPath();
        ctx.arc(tx + tw * f, ty, 16 * u, 0, Math.PI * 2);
        ctx.fillStyle = '#f0f6fc';
        ctx.fill();
        this.regions.push({ x, y: cy, w: cw, h: 92 * u, hit: { kind: 'control', control: c, x: tx, w: tw } });
        cy += 104 * u;
      } else {
        const on = c.kind === 'switch' ? !!sim.controlValue(c) : st.held.has(c.id);
        rr(ctx, x, cy, cw, 78 * u, 39 * u);
        ctx.fillStyle = on ? color : '#161b22d9';
        ctx.fill();
        ctx.strokeStyle = color;
        ctx.lineWidth = 3 * u;
        ctx.stroke();
        ctx.fillStyle = on ? '#ffffff' : '#f0f6fc';
        ctx.font = `700 ${22 * u}px 'Noto Sans', sans-serif`;
        ctx.fillText(c.kind === 'switch' ? `${c.label}: ${on ? 'on' : 'off'}` : c.label, x + cw / 2, cy + 39 * u);
        this.regions.push({ x, y: cy, w: cw, h: 78 * u, hit: { kind: 'control', control: c, x, w: cw } });
        cy += 90 * u;
      }
    }
    // Parts tray, bottom middle.
    const parts = k?.parts ?? [];
    if (parts.length) {
      const cell = 112 * u;
      const tw = parts.length * (cell + 8 * u) + 16 * u;
      const tx = Math.max(140 * u + pb, (w - tw) / 2), ty = h - cell - 40 * u;
      rr(ctx, tx, ty, tw, cell + 24 * u, 18 * u);
      ctx.fillStyle = '#0d1117d9';
      ctx.fill();
      parts.forEach((p, i) => {
        const cx = tx + 12 * u + i * (cell + 8 * u);
        rr(ctx, cx, ty + 8 * u, cell, cell, 12 * u);
        ctx.fillStyle = '#21262d';
        ctx.fill();
        drawPart(ctx, p, cx + cell / 2, ty + 8 * u + cell * 0.42, cell * 0.62);
        ctx.fillStyle = '#c9d1d9';
        ctx.font = `${13 * u}px 'Noto Sans', sans-serif`;
        ctx.fillText((p.name ?? p.kind).replace(/ \(.*\)$/, ''), cx + cell / 2, ty + 8 * u + cell * 0.86);
        this.regions.push({ x: cx, y: ty + 8 * u, w: cell, h: cell, hit: { kind: 'part', part: p } });
      });
    }
    // The lesson card, top middle.
    const lesson = sim.def.lesson;
    if (k?.lesson !== false && lesson?.steps.length) {
      const lw = Math.min(620 * u, w - 2 * (140 * u) - cw);
      const lx = Math.max(130 * u, (w - lw) / 2 - cw / 2), ly = 24 * u;
      const s = lesson.steps[Math.min(st.step, lesson.steps.length - 1)];
      ctx.font = `${19 * u}px 'Noto Sans', sans-serif`;
      const lines = wrap(ctx, s.text, lw - 40 * u).slice(0, 5);
      const lh = 104 * u + lines.length * 26 * u;
      rr(ctx, lx, ly, lw, lh, 18 * u);
      ctx.fillStyle = '#0d1117e0';
      ctx.fill();
      ctx.textAlign = 'left';
      ctx.fillStyle = '#8b949e';
      ctx.font = `600 ${15 * u}px 'Noto Sans', sans-serif`;
      ctx.fillText(`${lesson.title}  ·  ${st.step + 1} / ${lesson.steps.length}`, lx + 20 * u, ly + 24 * u);
      ctx.fillStyle = '#f0f6fc';
      ctx.font = `700 ${23 * u}px 'Noto Sans', sans-serif`;
      ctx.fillText(`${s.title}${st.done.has(st.step) ? '  ✓' : ''}`, lx + 20 * u, ly + 56 * u);
      ctx.font = `${19 * u}px 'Noto Sans', sans-serif`;
      ctx.fillStyle = '#c9d1d9';
      lines.forEach((t, i) => ctx.fillText(t, lx + 20 * u, ly + 88 * u + i * 26 * u));
      ctx.textAlign = 'center';
      const nb = 44 * u;
      for (const [dx, label, to] of [[lw - nb * 2 - 26 * u, '◀', st.step - 1], [lw - nb - 16 * u, '▶', st.step + 1]] as [number, string, number][]) {
        const bx = lx + dx, by = ly + 10 * u;
        if (to < 0 || to >= lesson.steps.length) continue;
        rr(ctx, bx, by, nb, nb * 0.8, 10 * u);
        ctx.fillStyle = '#30363d';
        ctx.fill();
        ctx.fillStyle = '#f0f6fc';
        ctx.font = `${20 * u}px 'Noto Sans', sans-serif`;
        ctx.fillText(label, bx + nb / 2, by + nb * 0.4);
        this.regions.push({ x: bx, y: by, w: nb, h: nb * 0.8, hit: { kind: 'lesson', step: to } });
      }
      this.regions.push({ x: lx, y: ly, w: lw, h: lh, hit: { kind: 'panel' } });
    }
    ctx.restore();
  }

  /** What a touch at (x, y) hits (topmost first), or null for the sandbox itself. */
  hit(x: number, y: number): Hit | null {
    for (let i = this.regions.length - 1; i >= 0; i--) {
      const r = this.regions[i];
      if (x >= r.x && y >= r.y && x <= r.x + r.w && y <= r.y + r.h) return r.hit;
    }
    return null;
  }
}

function fmt(v: number): string {
  return Math.abs(v) >= 100 ? v.toFixed(0) : Math.abs(v) >= 10 ? v.toFixed(1) : v.toFixed(2);
}

/** A part's shape in a tray cell. */
export function drawPart(ctx: CanvasRenderingContext2D, p: SbObject, cx: number, cy: number, size: number) {
  let pts = localOutline(p, 32);
  if (p.kind === 'chain' && p.points?.length) pts = p.points.map((q) => [q[0] - p.points![0][0], q[1] - p.points![0][1]]);
  if (!pts.length) return;
  const xs = pts.map((q) => q[0]), ys = pts.map((q) => q[1]);
  const ext = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys), 0.05);
  const k = size / ext;
  const mx = (Math.max(...xs) + Math.min(...xs)) / 2, my = (Math.max(...ys) + Math.min(...ys)) / 2;
  ctx.save();
  ctx.beginPath();
  pts.forEach((q, i) => {
    const x = cx + (q[0] - mx) * k, y = cy - (q[1] - my) * k;
    if (i) ctx.lineTo(x, y);
    else ctx.moveTo(x, y);
  });
  ctx.closePath();
  ctx.fillStyle = p.color;
  ctx.globalAlpha = Math.max(0.5, p.opacity ?? 1);
  ctx.fill();
  ctx.globalAlpha = 1;
  ctx.strokeStyle = shade(p.color, -0.4);
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.restore();
}
