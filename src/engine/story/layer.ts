// Story explorers for kiosks: a story's entries as an encyclopedia, or one of its maps, timelines, family trees or
// relation graphs, where every place, moment, person and link opens its entry — picture, facts, wiki text with
// links to follow, narration and the entries related to it. Drag to move, pinch (or the buttons) to zoom; it goes
// back to the start when nobody has touched it for a while. Opening an entry is a 'change' (the entry's name) for
// rules; media actions go back to the start or open an entry by name.

import type { Story, StoryEntry, StoryKindDef, StoryMapItem } from '../../shared/model';
import { wiki, span, backlinks, dateValue, familyLayout, graphLayout, graphOf, findEntry } from '../../shared/story';
import { fitRect } from '../assets';
import { roundRect, fontCss, wrap } from '../text';
import { AppLayer, T, closeButton } from '../layers/museum';
import type { Frame, PointerEv } from '../layers/base';

/** A place to tap; `at` (its middle) and `key` (entry:<id>, link:<id>, chip:<id>, close …) say what it is. */
type Spot = { hit: (x: number, y: number) => boolean; act: () => void; at?: [number, number]; key?: string };
interface View { z: number; x: number; y: number }
type Run = { x: number; text: string; link?: string; bold?: boolean };
type Line = { y: number; size: number; runs: Run[] };

const FALLBACK: StoryKindDef = { id: '', name: '', icon: '•', color: '#8b949e', fields: [] };

const box = (x: number, y: number, w: number, h: number, act: () => void, key?: string): Spot => ({ hit: (px, py) => px >= x && px <= x + w && py >= y && py <= y + h, act, at: [x + w / 2, y + h / 2], key });
const disc = (cx: number, cy: number, r: number, act: () => void, key?: string): Spot => ({ hit: (px, py) => Math.hypot(px - cx, py - cy) <= r, act, at: [cx, cy], key });
function inside(pts: [number, number][], x: number, y: number): boolean {
  let c = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i], [xj, yj] = pts[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}
function nearLine(pts: [number, number][], x: number, y: number, tol: number): boolean {
  for (let i = 1; i < pts.length; i++) {
    const [ax, ay] = pts[i - 1], [bx, by] = pts[i];
    const l2 = (bx - ax) ** 2 + (by - ay) ** 2 || 1;
    const t = Math.max(0, Math.min(1, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / l2));
    if (Math.hypot(x - (ax + t * (bx - ax)), y - (ay + t * (by - ay))) <= tol) return true;
  }
  return false;
}

/** The text cut to fit `width` with an ellipsis (in the font set on `ctx`). */
function clip(ctx: CanvasRenderingContext2D, text: string, width: number): string {
  if (ctx.measureText(text).width <= width) return text;
  let lo = 0, hi = text.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (ctx.measureText(`${text.slice(0, mid).trimEnd()}…`).width <= width) lo = mid;
    else hi = mid - 1;
  }
  return `${text.slice(0, lo).trimEnd()}…`;
}

export class StoryLayer extends AppLayer {
  /** Entry pages opened, the last on top (none: the map, timeline … itself). */
  private stack: string[] = [];
  private view: View | null = null;
  private fitZ = 1;
  private pointers = new Map<number, { x: number; y: number }>();
  private gesture: { x: number; y: number; view: View; moved: boolean; d0?: number; cx?: number; cy?: number; text?: number; scroll?: number } | null = null;
  private spots: Spot[] = [];
  /** Encyclopedia scroll (px, ≤ 0) and the kind shown. */
  private scroll = 0;
  private kind = '';
  private textScroll = 0;
  private textBox: { x: number; y: number; w: number; h: number; max: number } | null = null;
  private focus = '';
  private audio: HTMLAudioElement | null = null;
  private audioOf = '';
  private started = false;
  private lastCmd: unknown = null;
  private storySig = '';
  private textCache: { key: string; lines: Line[]; height: number } | null = null;
  private graphCache: { key: string; ids: string[]; edges: { from: string; to: string; label: string }[]; pos: Record<string, [number, number]> } | null = null;
  private u = 1;

  private story(): Story | null {
    const list = this.host.exhibit()?.stories ?? [];
    return list.find((s) => s.id === this.p.story) ?? list[0] ?? null;
  }
  private kindOf(s: Story, k: string): StoryKindDef {
    return s.kinds.find((x) => x.id === k) ?? FALLBACK;
  }
  private accent(): string {
    return this.p.accent || '#58a6ff';
  }

  /** Back to the start: the view fitted, no page (or the start entry's). */
  private reset() {
    const s = this.story();
    const start = s && this.p.start ? findEntry(s, String(this.p.start)) : null;
    this.stack = start ? [start.id] : [];
    this.view = null;
    this.scroll = 0;
    this.kind = '';
    this.textScroll = 0;
    this.focus = '';
    this.stopAudio();
  }
  private open(id: string) {
    const s = this.story();
    const e = s?.entries.find((x) => x.id === id);
    if (!e) return;
    if (this.stack[this.stack.length - 1] !== id) this.stack = [...this.stack.slice(-20), id];
    this.textScroll = 0;
    this.focus = id;
    this.stopAudio();
    if (this.host.primary?.() ?? true) this.host.emit('change', this.layer.id, e.name);
  }
  private stopAudio() {
    if (this.audio) { this.audio.pause(); this.audio = null; }
    this.audioOf = '';
  }

  update(f: Frame) {
    if (!f.editing) this.commands(f);
    super.update(f);
  }
  private commands(f: Frame) {
    const cmd = f.state?.media?.[this.layer.id];
    if (cmd && cmd.at !== this.lastCmd) {
      this.lastCmd = cmd.at;
      if (cmd.cmd === 'restart') this.reset();
      else if ((cmd.cmd === 'gotoPlay' || cmd.cmd === 'gotoStop') && cmd.frame !== undefined) {
        const s = this.story();
        const e = s ? findEntry(s, String(cmd.frame)) : null;
        if (e) { this.stack = []; this.open(e.id); }
      }
    }
    const idle = Number(this.p.idle ?? 90);
    if (idle > 0 && this.touched && f.t - this.touched > idle * 1000) {
      this.touched = 0;
      this.reset();
    }
  }

  draw(ctx: CanvasRenderingContext2D, w: number, h: number, f: Frame) {
    this.bg(ctx, w, h);
    const u = (this.u = Math.min(w, h) / 1080);
    const s = this.story();
    this.spots = [];
    this.textBox = null;
    if (!s) return T(ctx, 'Make a story in the Story workspace', 0, 0, w, h, 36 * u, '#8b949e', 'center', 'middle', '400');
    // A different story, view or size starts afresh.
    const sig = `${s.id}|${this.p.mode}|${this.p.view}|${w}x${h}`;
    if (sig !== this.storySig || !this.started) {
      this.storySig = sig;
      this.started = true;
      this.reset();
    }
    const mode = String(this.p.mode || 'wiki');
    if (mode === 'map') this.drawMap(ctx, w, h, u, s);
    else if (mode === 'timeline') this.drawTimeline(ctx, w, h, u, s);
    else if (mode === 'tree') this.drawTree(ctx, w, h, u, s);
    else if (mode === 'graph') this.drawGraph(ctx, w, h, u, s);
    else this.drawWiki(ctx, w, h, u, s);
    if (mode !== 'wiki' && !this.stack.length) this.zoomButtons(ctx, w, h, u);
    if (this.stack.length) {
      this.spots = [];
      this.drawPage(ctx, w, h, u, s, f);
    }
  }

  private nothing(ctx: CanvasRenderingContext2D, w: number, h: number, u: number, text: string) {
    T(ctx, text, 0, 0, w, h, 34 * u, '#8b949e', 'center', 'middle', '400');
  }
  private titlePill(ctx: CanvasRenderingContext2D, u: number, title: string, sub: string) {
    ctx.font = fontCss({ font: 'Noto Sans', size: 34 * u, weight: '700' });
    const tw = Math.max(ctx.measureText(title).width, (ctx.font = fontCss({ font: 'Noto Sans', size: 22 * u, weight: '400' }), ctx.measureText(sub).width));
    ctx.fillStyle = 'rgba(1,4,9,0.72)';
    roundRect(ctx, 24 * u, 24 * u, tw + 48 * u, sub ? 96 * u : 66 * u, 16 * u);
    ctx.fill();
    T(ctx, title, 48 * u, 34 * u, tw + 10 * u, 44 * u, 34 * u, '#fff', 'left', 'top', '700');
    if (sub) T(ctx, sub, 48 * u, 80 * u, tw + 10 * u, 30 * u, 22 * u, '#c9d1d9', 'left', 'top', '400');
  }
  private hint(ctx: CanvasRenderingContext2D, w: number, h: number, u: number, text: string) {
    if (this.touched) return;
    ctx.font = fontCss({ font: 'Noto Sans', size: 26 * u, weight: '500' });
    const tw = ctx.measureText(text).width + 50 * u;
    ctx.fillStyle = 'rgba(1,4,9,0.7)';
    roundRect(ctx, (w - tw) / 2, h - 82 * u, tw, 54 * u, 27 * u);
    ctx.fill();
    T(ctx, text, 0, h - 82 * u, w, 54 * u, 26 * u, '#e6edf3', 'center', 'middle', '500');
  }
  /** A round picture of an entry (or its kind's symbol). */
  private avatar(ctx: CanvasRenderingContext2D, s: Story, e: StoryEntry, cx: number, cy: number, r: number, ring = 3) {
    const k = this.kindOf(s, e.kind);
    const img = this.pic(e.image);
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fillStyle = img ? '#000' : `${k.color}`;
    ctx.fill();
    if (img) {
      ctx.clip();
      const q = fitRect('cover', img.naturalWidth, img.naturalHeight, r * 2, r * 2);
      ctx.drawImage(img, cx - r + q[0], cy - r + q[1], q[2], q[3]);
    }
    ctx.restore();
    if (!img) T(ctx, k.icon, cx - r, cy - r, r * 2, r * 2, r * 0.95, '#fff', 'center', 'middle', '400');
    if (ring) {
      ctx.strokeStyle = k.color;
      ctx.lineWidth = ring;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  // ---------------------------------------------------------------- the encyclopedia

  private drawWiki(ctx: CanvasRenderingContext2D, w: number, h: number, u: number, s: Story) {
    const pad = 50 * u;
    T(ctx, s.name, pad, 34 * u, w - 2 * pad, 70 * u, 56 * u, '#fff', 'left', 'top', '800');
    // Kinds to choose from.
    const kinds = s.kinds.filter((k) => s.entries.some((e) => e.kind === k.id));
    let x = pad;
    const ty = 118 * u, th = 58 * u;
    for (const k of [null, ...kinds]) {
      const label = k ? `${k.icon} ${k.name}` : `All ${s.entries.length}`;
      ctx.font = fontCss({ font: 'Noto Sans', size: 26 * u, weight: '600' });
      const tw = ctx.measureText(label).width + 44 * u;
      if (x + tw > w - pad) break;
      const on = (k?.id ?? '') === this.kind;
      ctx.fillStyle = on ? (k?.color ?? this.accent()) : 'rgba(255,255,255,0.08)';
      roundRect(ctx, x, ty, tw, th, th / 2);
      ctx.fill();
      T(ctx, label, x, ty, tw, th, 26 * u, on ? '#0d1117' : '#e6edf3', 'center', 'middle', '600');
      const id = k?.id ?? '';
      this.spots.push(box(x, ty, tw, th, () => { this.kind = id; this.scroll = 0; }, `kind:${id}`));
      x += tw + 14 * u;
    }
    const list = s.entries.filter((e) => !this.kind || e.kind === this.kind).sort((a, b) => a.name.localeCompare(b.name));
    if (!list.length) return this.nothing(ctx, w, h, u, 'No entries yet');
    const top = 200 * u, gap = 22 * u;
    const cols = Math.max(1, Math.floor((w - 2 * pad + gap) / (420 * u)));
    const cw = (w - 2 * pad - gap * (cols - 1)) / cols, ch = 176 * u;
    const rows = Math.ceil(list.length / cols);
    const total = rows * (ch + gap);
    this.scroll = Math.max(Math.min(0, h - top - total - 30 * u), Math.min(0, this.scroll));
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, top - 8 * u, w, h - top + 8 * u);
    ctx.clip();
    list.forEach((e, i) => {
      const cx = pad + (i % cols) * (cw + gap), cy = top + Math.floor(i / cols) * (ch + gap) + this.scroll;
      if (cy > h || cy + ch < top - 10 * u) return;
      const k = this.kindOf(s, e.kind);
      ctx.fillStyle = '#161b22';
      roundRect(ctx, cx, cy, cw, ch, 18 * u);
      ctx.fill();
      ctx.fillStyle = k.color;
      roundRect(ctx, cx, cy, 8 * u, ch, 4 * u);
      ctx.fill();
      const img = this.pic(e.image);
      const ps = ch - 32 * u;
      if (img) {
        const q = fitRect('cover', img.naturalWidth, img.naturalHeight, ps, ps);
        ctx.save();
        roundRect(ctx, cx + 24 * u, cy + 16 * u, ps, ps, 14 * u);
        ctx.clip();
        ctx.drawImage(img, cx + 24 * u + q[0], cy + 16 * u + q[1], q[2], q[3]);
        ctx.restore();
      } else {
        ctx.fillStyle = `${k.color}33`;
        roundRect(ctx, cx + 24 * u, cy + 16 * u, ps, ps, 14 * u);
        ctx.fill();
        T(ctx, k.icon, cx + 24 * u, cy + 16 * u, ps, ps, ps * 0.45, '#fff', 'center', 'middle', '400');
      }
      const tx = cx + 24 * u + ps + 20 * u, tw = cw - (tx - cx) - 18 * u;
      // The name on one line (or two, smaller), then kind and dates, then as much of the summary as fits.
      let size = 30 * u;
      ctx.font = fontCss({ font: 'Noto Sans', size, weight: '700' });
      let names = wrap(ctx, e.name, tw);
      if (names.length > 1) {
        size = 25 * u;
        ctx.font = fontCss({ font: 'Noto Sans', size, weight: '700' });
        names = wrap(ctx, e.name, tw);
        if (names.length > 2) names = [names[0], clip(ctx, names.slice(1).join(' '), tw)];
      }
      let ty = cy + 14 * u;
      for (const line of names) {
        T(ctx, line, tx, ty, tw + 4 * u, size * 1.3, size, '#fff', 'left', 'top', '700');
        ty += size * 1.2;
      }
      ctx.font = fontCss({ font: 'Noto Sans', size: 21 * u, weight: '600' });
      T(ctx, clip(ctx, [k.name, span(e)].filter(Boolean).join(' · '), tw), tx, ty + 4 * u, tw + 4 * u, 30 * u, 21 * u, k.color, 'left', 'top', '600');
      ty += 36 * u;
      if (e.summary) {
        ctx.font = fontCss({ font: 'Noto Sans', size: 21 * u, weight: '400' });
        const room = Math.floor((cy + ch - 8 * u - ty) / (21 * u * 1.3));
        let lines = wrap(ctx, e.summary, tw);
        if (lines.length > room) lines = [...lines.slice(0, Math.max(0, room - 1)), clip(ctx, lines.slice(Math.max(0, room - 1)).join(' '), tw)].slice(0, Math.max(0, room));
        for (const line of lines) {
          T(ctx, line, tx, ty, tw + 4 * u, 21 * u * 1.3, 21 * u, '#c9d1d9', 'left', 'top', '400');
          ty += 21 * u * 1.3;
        }
      }
      this.spots.push(box(cx, Math.max(cy, top), cw, Math.min(cy + ch, h) - Math.max(cy, top), () => this.open(e.id), `entry:${e.id}`));
    });
    ctx.restore();
    if (total > h - top) {
      const vis = (h - top) / total;
      ctx.fillStyle = 'rgba(255,255,255,0.25)';
      roundRect(ctx, w - 14 * u, top + (-this.scroll / total) * (h - top), 6 * u, vis * (h - top), 3 * u);
      ctx.fill();
    }
    this.hint(ctx, w, h, u, 'Tap an entry · drag to see more');
  }

  // ---------------------------------------------------------------- maps

  private drawMap(ctx: CanvasRenderingContext2D, w: number, h: number, u: number, s: Story) {
    const m = s.maps.find((x) => x.id === this.p.view) ?? s.maps[0];
    if (!m) return this.nothing(ctx, w, h, u, 'Make a map in the Story workspace');
    const img = this.pic(m.image);
    if (!img) return this.nothing(ctx, w, h, u, m.image ? '…' : 'Choose the map’s picture in the Story workspace');
    const iw = img.naturalWidth, ih = img.naturalHeight;
    if (!this.view) {
      const z = Math.min(w / iw, h / ih);
      this.fitZ = z;
      this.view = { z, x: (w - iw * z) / 2, y: (h - ih * z) / 2 };
    }
    const v = this.view;
    ctx.drawImage(img, v.x, v.y, iw * v.z, ih * v.z);
    const P = (pt: [number, number]): [number, number] => [v.x + pt[0] * v.z, v.y + pt[1] * v.z];
    const shown = (it: StoryMapItem) => m.layers.find((l) => l.id === it.layer)?.visible !== false;
    const items = m.items.filter(shown);
    const byId = new Map(s.entries.map((e) => [e.id, e]));
    const order: StoryMapItem['kind'][] = ['zone', 'path', 'label', 'marker'];
    // Names are placed after everything is drawn, each where it overlaps no marker and no other name.
    const names: { text: string; x: number; y: number; r: number; size: number; kind: StoryMapItem['kind'] }[] = [];
    const taken: [number, number, number, number][] = [];
    for (const kind of order) {
      for (const it of items.filter((q) => q.kind === kind)) {
        const e = it.entry ? byId.get(it.entry) : undefined;
        const label = it.name || e?.name || '';
        const pts = it.points.map(P);
        const lit = !!e && e.id === this.focus;
        const act = e ? () => this.open(e.id) : null;
        if (kind === 'zone') {
          ctx.beginPath();
          pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
          ctx.closePath();
          ctx.fillStyle = `${it.color}${lit ? '77' : '44'}`;
          ctx.fill();
          ctx.strokeStyle = it.color;
          ctx.lineWidth = (lit ? 5 : 3) * u;
          ctx.stroke();
          if (label) names.push({ text: label, x: pts.reduce((a, p) => a + p[0], 0) / pts.length, y: pts.reduce((a, p) => a + p[1], 0) / pts.length, r: 0, size: 24 * u, kind });
          if (act) this.spots.push({ hit: (x, y) => inside(pts, x, y), act, at: [pts.reduce((a, p) => a + p[0], 0) / pts.length, pts.reduce((a, p) => a + p[1], 0) / pts.length], key: `entry:${e!.id}` });
        } else if (kind === 'path') {
          ctx.beginPath();
          pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
          ctx.strokeStyle = it.color;
          ctx.lineWidth = (lit ? 8 : 5) * u;
          ctx.setLineDash([16 * u, 10 * u]);
          ctx.stroke();
          ctx.setLineDash([]);
          if (label && pts.length > 1) {
            const mid = pts[Math.floor(pts.length / 2)];
            names.push({ text: label, x: mid[0], y: mid[1], r: 8 * u, size: 21 * u, kind });
          }
          if (act) this.spots.push({ hit: (x, y) => nearLine(pts, x, y, 22 * u), act, at: pts[Math.floor(pts.length / 2)], key: `entry:${e!.id}` });
        } else if (kind === 'label') {
          ctx.save();
          ctx.font = fontCss({ font: 'Noto Sans', size: (it.size ?? 28) * v.z, weight: '700' });
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.lineWidth = 4 * u;
          ctx.strokeStyle = 'rgba(0,0,0,0.6)';
          ctx.strokeText(label.toUpperCase(), pts[0][0], pts[0][1]);
          ctx.fillStyle = it.color;
          ctx.fillText(label.toUpperCase(), pts[0][0], pts[0][1]);
          const tw = ctx.measureText(label.toUpperCase()).width, th = (it.size ?? 28) * v.z;
          taken.push([pts[0][0] - tw / 2, pts[0][1] - th / 2, tw, th]);
          ctx.restore();
        } else {
          const [x, y] = pts[0];
          const r = (lit ? 30 : 25) * u;
          ctx.fillStyle = 'rgba(0,0,0,0.35)';
          ctx.beginPath();
          ctx.arc(x + 3 * u, y + 4 * u, r, 0, Math.PI * 2);
          ctx.fill();
          if (e?.image && this.pic(e.image)) this.avatar(ctx, s, e, x, y, r, 4 * u);
          else {
            ctx.fillStyle = it.color;
            ctx.beginPath();
            ctx.arc(x, y, r, 0, Math.PI * 2);
            ctx.fill();
            ctx.strokeStyle = '#fff';
            ctx.lineWidth = 3 * u;
            ctx.stroke();
            T(ctx, it.icon ?? '📍', x - r, y - r, r * 2, r * 2, r, '#fff', 'center', 'middle', '400');
          }
          taken.push([x - r, y - r, r * 2, r * 2]);
          if (label) names.push({ text: label, x, y, r, size: 24 * u, kind });
          if (act) this.spots.push(disc(x, y, Math.max(r, 40 * u), act, `entry:${e!.id}`));
        }
      }
    }
    this.placeNames(ctx, names, taken, u);
    this.titlePill(ctx, u, m.name, s.name);
    this.hint(ctx, w, h, u, 'Tap a place · drag and pinch to explore');
  }
  /** Draws names where they overlap nothing drawn and no other name: markers' names above, below, right or left of
   *  them; zones' names in their middle. Names that fit nowhere go above (or, with `skip`, are left out). */
  private placeNames(ctx: CanvasRenderingContext2D, names: { text: string; x: number; y: number; r: number; size: number; kind: string; skip?: boolean }[], taken: [number, number, number, number][], u: number) {
    const free = (b: [number, number, number, number]) => !taken.some((t) => b[0] < t[0] + t[2] && b[0] + b[2] > t[0] && b[1] < t[1] + t[3] && b[1] + b[3] > t[1]);
    const first = names.filter((q) => q.kind === 'marker' || q.kind === 'node');
    for (const n of [...first, ...names.filter((q) => !first.includes(q))]) {
      ctx.font = fontCss({ font: 'Noto Sans', size: n.size, weight: '700' });
      const tw = ctx.measureText(n.text).width + 8 * u, th = n.size * 1.2, g = 8 * u;
      const tries: [number, number][] = n.kind === 'zone' || n.kind === 'edge'
        ? [[n.x, n.y], [n.x, n.y - th * 1.2], [n.x, n.y + th * 1.2]]
        : n.kind === 'node'
          ? [[n.x, n.y + n.r + g + th / 2], [n.x, n.y - n.r - g - th / 2], [n.x + n.r + g + tw / 2, n.y], [n.x - n.r - g - tw / 2, n.y]]
          : [[n.x, n.y - n.r - g - th / 2], [n.x, n.y + n.r + g + th / 2], [n.x + n.r + g + tw / 2, n.y], [n.x - n.r - g - tw / 2, n.y]];
      const box2 = ([cx, cy]: [number, number]): [number, number, number, number] => [cx - tw / 2, cy - th / 2, tw, th];
      const at = tries.find((c) => free(box2(c)));
      if (!at && n.skip) continue;
      const c = at ?? tries[0];
      taken.push(box2(c));
      this.mapLabel(ctx, n.text, c[0], c[1], n.size, u * (n.kind === 'edge' ? 0.7 : 1));
    }
  }
  private mapLabel(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, size: number, u: number) {
    ctx.save();
    ctx.font = fontCss({ font: 'Noto Sans', size, weight: '700' });
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 6 * u;
    ctx.strokeStyle = 'rgba(0,0,0,0.75)';
    ctx.strokeText(text, x, y);
    ctx.fillStyle = '#fff';
    ctx.fillText(text, x, y);
    ctx.restore();
  }

  // ---------------------------------------------------------------- timelines

  private drawTimeline(ctx: CanvasRenderingContext2D, w: number, h: number, u: number, s: Story) {
    const t = s.timelines.find((x) => x.id === this.p.view) ?? s.timelines[0];
    if (!t || !t.items.length) return this.nothing(ctx, w, h, u, 'Make a timeline in the Story workspace');
    const byId = new Map(s.entries.map((e) => [e.id, e]));
    const vals = t.items.flatMap((it) => [dateValue(it.start), ...(it.end ? [dateValue(it.end)] : [])]);
    const lo = Math.min(...vals), hi = Math.max(...vals);
    if (!this.view) {
      const pad = Math.max(2, (hi - lo) * 0.05);
      const z = (w - 120 * u) / (hi - lo + 2 * pad || 10);
      this.fitZ = z;
      this.view = { z, x: 60 * u - (lo - pad) * z, y: 0 };
    }
    const v = this.view;
    const X = (yr: number) => v.x + yr * v.z;
    // Ruler.
    const top = 140 * u, rulerH = 44 * u;
    ctx.fillStyle = 'rgba(255,255,255,0.06)';
    ctx.fillRect(0, top, w, rulerH);
    const step = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 5000, 10000].find((st) => st * v.z > 150 * u) ?? 20000;
    const y0 = (0 - v.x) / v.z, y1 = (w - v.x) / v.z;
    for (let yr = Math.ceil(y0 / step) * step; yr <= y1; yr += step) {
      const x = X(yr);
      ctx.fillStyle = 'rgba(255,255,255,0.12)';
      ctx.fillRect(x, top + rulerH, 1.5 * u, h - top - rulerH - 100 * u);
      T(ctx, yr < 0 ? `${-yr} BCE` : String(yr), x + 8 * u, top, 200 * u, rulerH, 24 * u, '#8b949e', 'left', 'middle', '600');
    }
    // Lanes, items packed into rows so their words do not overlap; each lane as tall as its rows need.
    const lanes = t.lanes.filter((l) => t.items.some((q) => q.lane === l.id));
    const areaTop = top + rulerH + 16 * u, areaH = h - areaTop - 100 * u;
    const head = 40 * u;
    const measure = (title: string, size: number) => {
      ctx.font = fontCss({ font: 'Noto Sans', size, weight: '600' });
      return ctx.measureText(title).width;
    };
    const pack = (size: number) => lanes.map((l) => {
      const items = t.items.filter((q) => q.lane === l.id).map((q) => {
        const e = q.entry ? byId.get(q.entry) : undefined;
        const title = q.title || e?.name || '';
        const tw = measure(title, size);
        const x1 = X(dateValue(q.start)), x2 = q.end ? X(dateValue(q.end)) : x1;
        const inside = !!q.end && x2 - x1 > tw + 30 * u;
        const end = q.end ? (inside ? x2 : x2 + 14 * u + tw) : x1 + 34 * u + tw;
        return { q, e, title, x1, x2, end, inside, start: q.end ? x1 : x1 - 26 * u };
      }).sort((a, b) => a.start - b.start);
      const rowsEnd: number[] = [];
      const rowOf = items.map((it) => {
        let r = rowsEnd.findIndex((e) => e + 16 * u < it.start);
        if (r < 0) { r = rowsEnd.length; rowsEnd.push(it.end); } else rowsEnd[r] = it.end;
        return r;
      });
      return { l, items, rowOf, rows: Math.max(1, rowsEnd.length) };
    });
    let packed = pack(25 * u);
    let rowH = Math.max(30 * u, Math.min(62 * u, (areaH - lanes.length * (head + 8 * u)) / packed.reduce((a, b) => a + b.rows, 0)));
    const size = Math.min(25 * u, rowH * 0.56);
    if (size < 25 * u) {
      packed = pack(size);
      rowH = Math.max(28 * u, Math.min(62 * u, (areaH - lanes.length * (head + 8 * u)) / packed.reduce((a, b) => a + b.rows, 0)));
    }
    let ly = areaTop;
    packed.forEach(({ l, items, rowOf, rows }, li) => {
      const laneH = head + rows * rowH + 8 * u;
      ctx.fillStyle = li % 2 ? 'rgba(255,255,255,0.03)' : 'rgba(255,255,255,0.055)';
      ctx.fillRect(0, ly, w, laneH - 6 * u);
      T(ctx, l.name.toUpperCase(), 22 * u, ly + 8 * u, w, 30 * u, 20 * u, l.color, 'left', 'top', '700');
      items.forEach((it, i) => {
        const y = ly + head + rowOf[i] * rowH + rowH / 2;
        const col = it.q.color || (it.e ? this.kindOf(s, it.e.kind).color : l.color);
        const lit = !!it.e && it.e.id === this.focus;
        if (it.q.end) {
          const bh = Math.min(40 * u, rowH - 8 * u);
          ctx.fillStyle = `${col}${lit ? 'cc' : '88'}`;
          roundRect(ctx, it.x1, y - bh / 2, Math.max(6 * u, it.x2 - it.x1), bh, Math.min(bh / 2, 10 * u));
          ctx.fill();
          ctx.strokeStyle = lit ? '#fff' : col;
          ctx.lineWidth = 2 * u;
          ctx.stroke();
          const tx = it.inside ? it.x1 + 14 * u : it.x2 + 12 * u;
          T(ctx, it.title, tx, y - rowH / 2, w, rowH, size, '#fff', 'left', 'middle', '600');
        } else {
          const r = Math.min(20 * u, rowH / 2 - 3 * u);
          if (it.e?.image && this.pic(it.e.image)) this.avatar(ctx, s, it.e, it.x1, y, r, 3 * u);
          else {
            ctx.fillStyle = col;
            ctx.beginPath();
            ctx.arc(it.x1, y, r * 0.7, 0, Math.PI * 2);
            ctx.fill();
          }
          if (lit) { ctx.strokeStyle = '#fff'; ctx.lineWidth = 3 * u; ctx.beginPath(); ctx.arc(it.x1, y, r + 3 * u, 0, Math.PI * 2); ctx.stroke(); }
          T(ctx, it.title, it.x1 + r + 10 * u, y - rowH / 2, w, rowH, size, '#fff', 'left', 'middle', '600');
        }
        const e = it.e;
        if (e) this.spots.push(box(it.start - 10 * u, y - rowH / 2, it.end - it.start + 20 * u, rowH, () => this.open(e.id), `entry:${e.id}`));
      });
      ly += laneH;
    });
    T(ctx, t.name, 50 * u, 34 * u, w - 100 * u, 70 * u, 48 * u, '#fff', 'left', 'top', '800');
    this.hint(ctx, w, h, u, 'Tap a life or an event · drag and pinch to move through time');
  }

  // ---------------------------------------------------------------- family trees

  private drawTree(ctx: CanvasRenderingContext2D, w: number, h: number, u: number, s: Story) {
    const tr = s.trees.find((x) => x.id === this.p.view) ?? s.trees[0];
    if (!tr || !tr.root) return this.nothing(ctx, w, h, u, 'Make a family tree in the Story workspace');
    const lay = familyLayout(s, tr.root, tr.depth);
    const CW = 330, CH = 120, GX = 46, GY = 120;
    const W = lay.width * (CW + GX) - GX, H = lay.height * (CH + GY) - GY;
    if (!this.view) {
      const z = Math.min((w - 120 * u) / Math.max(1, W), (h - 260 * u) / Math.max(1, H), 1.6 * u);
      this.fitZ = z;
      this.view = { z, x: (w - W * z) / 2, y: 150 * u + (h - 260 * u - H * z) / 2 };
    }
    const v = this.view;
    const X = (ux: number) => v.x + ux * (CW + GX) * v.z, Y = (uy: number) => v.y + uy * (CH + GY) * v.z;
    const cw = CW * v.z, chh = CH * v.z;
    ctx.strokeStyle = 'rgba(255,255,255,0.35)';
    ctx.lineWidth = 3 * v.z;
    for (const l of lay.links) {
      // From a couple the line starts at the line between them, else under the parent.
      const couple = l.x1 % 1 !== 0;
      const x1 = X(l.x1) + cw / 2, y1 = Y(l.y1) + (couple ? chh / 2 : chh), x2 = X(l.x2) + cw / 2, y2 = Y(l.y2), ym = (Y(l.y1) + chh + y2) / 2;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x1, ym);
      ctx.lineTo(x2, ym);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    }
    ctx.strokeStyle = '#bc8cff';
    ctx.setLineDash([10 * v.z, 6 * v.z]);
    for (const m of lay.marriages) {
      ctx.beginPath();
      ctx.moveTo(X(m.x1) + cw, Y(m.y) + chh / 2);
      ctx.lineTo(X(m.x2), Y(m.y) + chh / 2);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    const byId = new Map(s.entries.map((e) => [e.id, e]));
    for (const n of lay.nodes) {
      const e = byId.get(n.id);
      if (!e) continue;
      const x = X(n.x), y = Y(n.y);
      if (x > w || y > h || x + cw < 0 || y + chh < 0) continue;
      const k = this.kindOf(s, e.kind);
      const lit = e.id === this.focus;
      ctx.fillStyle = '#161b22';
      roundRect(ctx, x, y, cw, chh, 16 * v.z);
      ctx.fill();
      ctx.strokeStyle = lit ? '#fff' : k.color;
      ctx.lineWidth = (lit ? 5 : 3) * v.z;
      if (n.partnerOf) ctx.setLineDash([8 * v.z, 5 * v.z]);
      ctx.stroke();
      ctx.setLineDash([]);
      const r = chh / 2 - 14 * v.z;
      this.avatar(ctx, s, e, x + 14 * v.z + r, y + chh / 2, r, 0);
      const tx = x + 28 * v.z + r * 2, tw = cw - (tx - x) - 12 * v.z;
      T(ctx, e.name, tx, y + 16 * v.z, tw, 64 * v.z, 28 * v.z, '#fff', 'left', 'top', '700');
      T(ctx, span(e), tx, y + chh - 42 * v.z, tw, 30 * v.z, 21 * v.z, '#8b949e', 'left', 'top', '500');
      this.spots.push(box(x, y, cw, chh, () => this.open(e.id), `entry:${e.id}`));
    }
    this.titlePill(ctx, u, tr.name, s.name);
    this.hint(ctx, w, h, u, 'Tap a person · drag and pinch to see the whole family');
  }

  // ---------------------------------------------------------------- relations

  private drawGraph(ctx: CanvasRenderingContext2D, w: number, h: number, u: number, s: Story) {
    const g = s.graphs.find((x) => x.id === this.p.view) ?? s.graphs[0];
    if (!g) return this.nothing(ctx, w, h, u, 'Make a relations view in the Story workspace');
    const key = `${g.id}|${JSON.stringify(g)}|${s.relations.length}|${s.entries.length}|${s.entries.map((e) => (e.parents?.length ?? 0) + (e.partners?.length ?? 0)).join('')}`;
    if (this.graphCache?.key !== key) {
      const { ids, edges } = graphOf(s, g);
      this.graphCache = { key, ids, edges, pos: graphLayout(ids, edges.map((e) => [e.from, e.to]), g.positions) };
    }
    const { ids, edges, pos } = this.graphCache;
    if (!ids.length) return this.nothing(ctx, w, h, u, 'Relate entries to each other in the Story workspace');
    if (!this.view) {
      const xs = ids.map((id) => pos[id][0]), ys = ids.map((id) => pos[id][1]);
      const bw = Math.max(1, Math.max(...xs) - Math.min(...xs)), bh = Math.max(1, Math.max(...ys) - Math.min(...ys));
      const z = Math.min((w - 300 * u) / bw, (h - 340 * u) / bh, 320 * u);
      this.fitZ = z;
      this.view = { z, x: w / 2 - ((Math.max(...xs) + Math.min(...xs)) / 2) * z, y: h / 2 + 20 * u - ((Math.max(...ys) + Math.min(...ys)) / 2) * z };
    }
    const v = this.view;
    const P = (id: string): [number, number] => [v.x + pos[id][0] * v.z, v.y + pos[id][1] * v.z];
    const near = new Set<string>();
    if (this.focus && ids.includes(this.focus)) {
      near.add(this.focus);
      for (const e of edges) { if (e.from === this.focus) near.add(e.to); if (e.to === this.focus) near.add(e.from); }
    }
    const dim = (id: string) => near.size > 0 && !near.has(id);
    const byId = new Map(s.entries.map((e) => [e.id, e]));
    const r = 36 * u;
    const words: { text: string; x: number; y: number; r: number; size: number; kind: string; skip?: boolean }[] = [];
    for (const e of edges) {
      const [x1, y1] = P(e.from), [x2, y2] = P(e.to);
      const faded = near.size > 0 && !(near.has(e.from) && near.has(e.to) && (e.from === this.focus || e.to === this.focus));
      ctx.globalAlpha = faded ? 0.15 : 0.85;
      ctx.strokeStyle = e.label === 'parent of' || e.label === 'partner of' ? '#bc8cff' : '#8b949e';
      ctx.lineWidth = 3 * u;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
      // Arrow head at the far node's edge.
      const a = Math.atan2(y2 - y1, x2 - x1), hx = x2 - Math.cos(a) * (r + 4 * u), hy = y2 - Math.sin(a) * (r + 4 * u);
      ctx.fillStyle = ctx.strokeStyle;
      ctx.beginPath();
      ctx.moveTo(hx, hy);
      ctx.lineTo(hx - Math.cos(a - 0.4) * 18 * u, hy - Math.sin(a - 0.4) * 18 * u);
      ctx.lineTo(hx - Math.cos(a + 0.4) * 18 * u, hy - Math.sin(a + 0.4) * 18 * u);
      ctx.fill();
      if (!faded && Math.hypot(x2 - x1, y2 - y1) > 160 * u) words.push({ text: e.label, x: (x1 + x2) / 2, y: (y1 + y2) / 2, r: 0, size: 19 * u, kind: 'edge', skip: true });
      ctx.globalAlpha = 1;
    }
    const names: typeof words = [];
    const taken: [number, number, number, number][] = [];
    for (const id of ids) {
      const e = byId.get(id);
      if (!e) continue;
      const [x, y] = P(id);
      const rr = id === this.focus ? r * 1.2 : r;
      ctx.globalAlpha = dim(id) ? 0.25 : 1;
      this.avatar(ctx, s, e, x, y, rr, 4 * u);
      ctx.globalAlpha = 1;
      taken.push([x - rr, y - rr, rr * 2, rr * 2]);
      if (!dim(id)) names.push({ text: e.name, x, y, r: rr, size: 23 * u, kind: 'node' });
      this.spots.push(disc(x, y, r + 14 * u, () => this.open(id), `entry:${id}`));
    }
    this.placeNames(ctx, [...names, ...words], taken, u);
    this.titlePill(ctx, u, g.name, s.name);
    this.hint(ctx, w, h, u, 'Tap someone or something to see how it is connected');
  }

  // ---------------------------------------------------------------- zoom buttons

  private zoomButtons(ctx: CanvasRenderingContext2D, w: number, h: number, u: number) {
    if (!this.view) return;
    const r = 34 * u, x = w - 70 * u;
    const buttons: [string, () => void, string][] = [
      ['+', () => this.zoomAt(1.5, w / 2, h / 2), 'zoom-in'],
      ['−', () => this.zoomAt(1 / 1.5, w / 2, h / 2), 'zoom-out'],
      ['⤢', () => (this.view = null), 'fit'],
    ];
    buttons.forEach(([label, act, key], i) => {
      const y = h - 70 * u - (buttons.length - 1 - i) * (r * 2 + 14 * u);
      ctx.fillStyle = 'rgba(1,4,9,0.7)';
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.3)';
      ctx.lineWidth = 2 * u;
      ctx.stroke();
      T(ctx, label, x - r, y - r, r * 2, r * 2, r * 1.05, '#fff', 'center', 'middle', '700');
      this.spots.push(disc(x, y, r + 6 * u, act, key));
    });
  }
  private zoomAt(k: number, cx: number, cy: number, from: View | null = this.view) {
    if (!from) return;
    const mode = this.p.mode;
    const z = Math.max(this.fitZ * (mode === 'timeline' ? 0.3 : 0.6), Math.min(this.fitZ * (mode === 'timeline' ? 400 : 8), from.z * k));
    const f = z / from.z;
    this.view = { z, x: cx - (cx - from.x) * f, y: mode === 'timeline' ? 0 : cy - (cy - from.y) * f };
  }

  // ---------------------------------------------------------------- an entry's page

  private bodyLines(ctx: CanvasRenderingContext2D, s: Story, e: StoryEntry, width: number, u: number): { lines: Line[]; height: number } {
    const key = `${e.id}|${e.body}|${width}|${u}|${s.entries.length}`;
    if (this.textCache?.key === key) return this.textCache;
    const lines: Line[] = [];
    let y = 0;
    for (const b of wiki(s, e.body)) {
      const size = (b.kind === 'h' ? 34 : 28) * u;
      const lh = size * 1.45;
      const indent = b.kind === 'li' ? 34 * u : 0;
      if (b.kind === 'h') y += 14 * u;
      const weight = (link: boolean) => (b.kind === 'h' ? '700' : link ? '600' : '400');
      // Words, each one or more runs with no space between (a link and the comma after it stay together).
      const words: { text: string; link?: string }[][] = [];
      let glue = false;
      for (const p of b.pieces) {
        const text = 'text' in p ? p.text : p.label;
        const link = 'text' in p ? undefined : p.entry?.id;
        for (const tok of text.split(/(\s+)/)) {
          if (!tok) continue;
          if (/^\s+$/.test(tok)) { glue = false; continue; }
          if (glue && words.length) words[words.length - 1].push({ text: tok, link });
          else words.push([{ text: tok, link }]);
          glue = true;
        }
      }
      ctx.font = fontCss({ font: 'Noto Sans', size, weight: weight(false) });
      const space = ctx.measureText(' ').width;
      let line: Line = { y, size, runs: b.kind === 'li' ? [{ x: 0, text: '•' }] : [] };
      let x = indent;
      for (const word of words) {
        const widths = word.map((part) => {
          ctx.font = fontCss({ font: 'Noto Sans', size, weight: weight(!!part.link) });
          return ctx.measureText(part.text).width;
        });
        const ww = widths.reduce((a, b2) => a + b2, 0);
        if (x > indent && x + ww > width) {
          lines.push(line);
          y += lh;
          line = { y, size, runs: [] };
          x = indent;
        }
        word.forEach((part, i) => {
          line.runs.push({ x, text: part.text, link: part.link, bold: b.kind === 'h' });
          x += widths[i];
        });
        x += space;
      }
      lines.push(line);
      y += lh + (b.kind === 'li' ? 2 * u : 14 * u);
    }
    this.textCache = { key, lines, height: y };
    return this.textCache;
  }

  /** Related entries: relations, family, entries its text names and entries that name it. */
  private related(s: Story, e: StoryEntry): { id: string; label: string }[] {
    const out: { id: string; label: string }[] = [];
    const add = (id: string, label: string) => {
      if (id !== e.id && !out.some((x) => x.id === id) && s.entries.some((x) => x.id === id)) out.push({ id, label });
    };
    for (const r of s.relations) {
      if (r.from === e.id) add(r.to, r.label);
      else if (r.to === e.id) add(r.from, r.back || `← ${r.label}`);
    }
    for (const p of e.parents ?? []) add(p, 'parent');
    for (const p of e.partners ?? []) add(p, 'partner');
    for (const x of s.entries) {
      if (x.partners?.includes(e.id)) add(x.id, 'partner');
      if (x.parents?.includes(e.id)) add(x.id, 'child');
    }
    for (const b of wiki(s, e.body)) for (const p of b.pieces) if (!('text' in p) && p.entry) add(p.entry.id, 'mentioned');
    for (const x of backlinks(s, e.id)) add(x.id, 'mentions it');
    return out;
  }

  private drawPage(ctx: CanvasRenderingContext2D, w: number, h: number, u: number, s: Story, f: Frame) {
    const e = s.entries.find((x) => x.id === this.stack[this.stack.length - 1]);
    if (!e) { this.stack = this.stack.slice(0, -1); return; }
    const k = this.kindOf(s, e.kind);
    ctx.fillStyle = 'rgba(1,4,9,0.965)';
    ctx.fillRect(0, 0, w, h);
    const land = w >= h * 1.15;
    const pad = 56 * u;
    const img = this.pic(e.image);
    // The picture and the facts.
    let rx: number, ry: number;
    const facts: [string, string][] = [];
    if (span(e)) facts.push([e.kind === 'person' ? 'Lived' : 'When', span(e)]);
    for (const fd of k.fields) if (e.fields[fd.key]) facts.push([fd.label, e.fields[fd.key]]);
    if (land) {
      const lw = w * 0.34;
      const ph = img ? Math.min(h * 0.52, lw * (img.naturalHeight / img.naturalWidth)) : 170 * u;
      if (img) {
        ctx.save();
        roundRect(ctx, pad, 120 * u, lw, ph, 18 * u);
        ctx.clip();
        this.media(ctx, e.image, pad, 120 * u, lw, ph, 'cover');
        ctx.restore();
      } else {
        ctx.fillStyle = `${k.color}33`;
        ctx.beginPath();
        ctx.arc(pad + ph / 2, 120 * u + ph / 2, ph / 2, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = k.color;
        ctx.lineWidth = 3 * u;
        ctx.stroke();
        T(ctx, k.icon, pad, 120 * u, ph, ph, ph * 0.42, '#fff', 'center', 'middle', '400');
      }
      let fy = 120 * u + ph + 26 * u;
      T(ctx, `${k.icon} ${k.name}`, pad, fy, lw, 40 * u, 28 * u, k.color, 'left', 'top', '700');
      fy += 52 * u;
      for (const [label, value] of facts) {
        if (fy > h - 60 * u) break;
        T(ctx, label, pad, fy, lw * 0.34, 40 * u, 23 * u, '#8b949e', 'left', 'top', '500');
        T(ctx, value, pad + lw * 0.36, fy, lw * 0.64, 70 * u, 25 * u, '#e6edf3', 'left', 'top', '600');
        fy += 66 * u;
      }
      rx = pad + lw + 56 * u;
      ry = 110 * u;
    } else {
      const ph = h * 0.26;
      if (img) {
        ctx.save();
        roundRect(ctx, pad, 110 * u, w - 2 * pad, ph, 18 * u);
        ctx.clip();
        this.media(ctx, e.image, pad, 110 * u, w - 2 * pad, ph, 'cover');
        ctx.restore();
      }
      rx = pad;
      ry = 110 * u + (img ? ph + 30 * u : 0);
    }
    const rw = w - rx - pad;
    // Name, kind, dates and a line.
    T(ctx, e.name, rx, ry, rw - (e.audio ? 230 * u : 0), 80 * u, 62 * u, '#fff', 'left', 'top', '800');
    ry += 86 * u;
    if (!land) {
      T(ctx, [`${k.icon} ${k.name}`, ...facts.map(([a, b]) => `${a}: ${b}`)].join('   ·   '), rx, ry, rw, 70 * u, 24 * u, k.color, 'left', 'top', '600');
      ry += 74 * u;
    } else if (span(e)) {
      T(ctx, span(e), rx, ry, rw, 40 * u, 28 * u, this.accent(), 'left', 'top', '700');
      ry += 48 * u;
    }
    if (e.summary) {
      T(ctx, e.summary, rx, ry, rw, 90 * u, 30 * u, '#c9d1d9', 'left', 'top', '500');
      ctx.font = fontCss({ font: 'Noto Sans', size: 30 * u, weight: '500' });
      ry += Math.min(90 * u, Math.ceil(ctx.measureText(e.summary).width / rw + 0.2) * 39 * u) + 14 * u;
    }
    // Narration.
    if (e.audio) {
      const playing = this.audio && this.audioOf === e.id && !this.audio.paused;
      const bx = w - pad - 210 * u, by = 112 * u, bw = 210 * u, bh = 62 * u;
      ctx.fillStyle = playing ? this.accent() : 'rgba(255,255,255,0.1)';
      roundRect(ctx, bx, by, bw, bh, bh / 2);
      ctx.fill();
      T(ctx, playing ? '❚❚ Pause' : '▶ Listen', bx, by, bw, bh, 26 * u, playing ? '#0d1117' : '#fff', 'center', 'middle', '700');
      this.spots.push(box(bx, by, bw, bh, () => {
        if (this.audio && this.audioOf === e.id) { if (this.audio.paused) void this.audio.play().catch(() => {}); else this.audio.pause(); return; }
        this.stopAudio();
        this.audio = this.host.assets.audio(e.audio!);
        this.audioOf = e.id;
        void this.audio.play().catch(() => {});
      }, 'listen'));
    }
    // Related entries along the bottom.
    const rel = this.related(s, e);
    const chipH = 78 * u, chipGap = 12 * u;
    const chips: { id: string; label: string; x: number; y: number; w: number }[] = [];
    let cx = rx, rows = 0;
    const maxRows = land ? 2 : 3;
    for (const r of rel) {
      const x = s.entries.find((q) => q.id === r.id)!;
      ctx.font = fontCss({ font: 'Noto Sans', size: 24 * u, weight: '700' });
      const cw = Math.min(rw, Math.max(ctx.measureText(x.name).width, (ctx.font = fontCss({ font: 'Noto Sans', size: 18 * u, weight: '500' }), ctx.measureText(r.label).width)) + 96 * u);
      if (cx + cw > rx + rw) { rows++; cx = rx; }
      if (rows >= maxRows) break;
      chips.push({ id: r.id, label: r.label, x: cx, y: rows, w: cw });
      cx += cw + chipGap;
    }
    const nRows = chips.length ? chips[chips.length - 1].y + 1 : 0;
    const chipsTop = h - pad - nRows * (chipH + chipGap) + chipGap;
    if (chips.length) {
      T(ctx, 'RELATED', rx, chipsTop - 40 * u, rw, 30 * u, 20 * u, '#8b949e', 'left', 'top', '700');
      for (const c of chips) {
        const x = s.entries.find((q) => q.id === c.id)!;
        const ck = this.kindOf(s, x.kind);
        const y = chipsTop + c.y * (chipH + chipGap);
        ctx.fillStyle = '#161b22';
        roundRect(ctx, c.x, y, c.w, chipH, chipH / 2);
        ctx.fill();
        ctx.strokeStyle = ck.color;
        ctx.lineWidth = 2.5 * u;
        ctx.stroke();
        this.avatar(ctx, s, x, c.x + chipH / 2, y + chipH / 2, chipH / 2 - 9 * u, 0);
        T(ctx, c.label, c.x + chipH + 4 * u, y + 10 * u, c.w - chipH - 16 * u, 24 * u, 18 * u, '#8b949e', 'left', 'top', '500');
        T(ctx, x.name, c.x + chipH + 4 * u, y + 34 * u, c.w - chipH - 16 * u, 34 * u, 24 * u, '#fff', 'left', 'top', '700');
        this.spots.push(box(c.x, y, c.w, chipH, () => this.open(c.id), `chip:${c.id}`));
      }
    }
    // The text, scrolled by dragging; its links open their entries.
    const tb = { x: rx, y: ry + 6 * u, w: rw, h: (chips.length ? chipsTop - 60 * u : h - pad) - ry - 6 * u };
    if (tb.h > 60 * u) {
      const { lines, height } = this.bodyLines(ctx, s, e, tb.w - 24 * u, u);
      const max = Math.max(0, height - tb.h);
      this.textScroll = Math.max(0, Math.min(max, this.textScroll));
      this.textBox = { ...tb, max };
      ctx.save();
      ctx.beginPath();
      ctx.rect(tb.x, tb.y, tb.w, tb.h);
      ctx.clip();
      for (const ln of lines) {
        const y = tb.y + ln.y - this.textScroll;
        if (y + ln.size * 1.5 < tb.y || y > tb.y + tb.h) continue;
        for (const r of ln.runs) {
          ctx.font = fontCss({ font: 'Noto Sans', size: ln.size, weight: r.bold ? '700' : r.link ? '600' : '400' });
          ctx.fillStyle = r.link ? this.accent() : r.bold ? '#fff' : '#d0d7de';
          ctx.textBaseline = 'top';
          ctx.fillText(r.text, tb.x + r.x, y);
          if (r.link) {
            const ww = ctx.measureText(r.text).width;
            ctx.fillRect(tb.x + r.x, y + ln.size * 1.12, ww, 2 * u);
            const id = r.link;
            const yy = y;
            if (yy >= tb.y - ln.size && yy <= tb.y + tb.h) this.spots.push(box(tb.x + r.x - 6 * u, yy - 8 * u, ww + 12 * u, ln.size * 1.45, () => this.open(id), `link:${id}`));
          }
        }
      }
      ctx.textBaseline = 'alphabetic';
      ctx.restore();
      if (max > 0) {
        // A fade and a scroll bar say there is more.
        const grad = ctx.createLinearGradient(0, tb.y + tb.h - 60 * u, 0, tb.y + tb.h);
        grad.addColorStop(0, 'rgba(1,4,9,0)');
        grad.addColorStop(1, 'rgba(1,4,9,0.94)');
        if (this.textScroll < max - 2) { ctx.fillStyle = grad; ctx.fillRect(tb.x, tb.y + tb.h - 60 * u, tb.w, 60 * u); }
        const vis = tb.h / (tb.h + max);
        ctx.fillStyle = 'rgba(255,255,255,0.3)';
        roundRect(ctx, tb.x + tb.w - 8 * u, tb.y + (this.textScroll / (tb.h + max)) * tb.h, 6 * u, vis * tb.h, 3 * u);
        ctx.fill();
      }
    }
    // Back and close.
    const s2 = 80 * u;
    if (this.stack.length > 1) {
      ctx.fillStyle = 'rgba(255,255,255,0.1)';
      roundRect(ctx, pad, 26 * u, 170 * u, 64 * u, 32 * u);
      ctx.fill();
      T(ctx, '‹ Back', pad, 26 * u, 170 * u, 64 * u, 28 * u, '#fff', 'center', 'middle', '700');
      this.spots.push(box(pad - 10 * u, 16 * u, 190 * u, 84 * u, () => { this.stack = this.stack.slice(0, -1); this.textScroll = 0; this.stopAudio(); this.focus = this.stack[this.stack.length - 1] ?? this.focus; }, 'back'));
    }
    closeButton(ctx, w, s2);
    this.spots.push(disc(w - s2 * 0.9, s2 * 0.9, s2 * 0.7, () => { this.stack = []; this.stopAudio(); }, 'close'));
    void f;
  }

  // ---------------------------------------------------------------- touch

  pointer(e: PointerEv, f: Frame) {
    if (f.editing) return;
    this.touched = this.now || 1;
    const u = this.u;
    if (e.type === 'down') {
      this.pointers.set(e.id, { x: e.x, y: e.y });
      const pts = [...this.pointers.values()];
      const tb = this.textBox;
      if (pts.length === 1) {
        this.gesture = {
          x: e.x, y: e.y, view: { ...(this.view ?? { z: 1, x: 0, y: 0 }) }, moved: false,
          text: this.stack.length && tb && e.x >= tb.x && e.x <= tb.x + tb.w && e.y >= tb.y && e.y <= tb.y + tb.h ? this.textScroll : undefined,
          scroll: this.scroll,
        };
      } else if (pts.length === 2 && this.view && !this.stack.length) {
        const [a, b] = pts;
        this.gesture = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, view: { ...this.view }, moved: true, d0: Math.max(10, Math.hypot(a.x - b.x, a.y - b.y)), cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2 };
      }
      return;
    }
    if (e.type === 'move') {
      if (!this.pointers.has(e.id)) return;
      this.pointers.set(e.id, { x: e.x, y: e.y });
      const g = this.gesture;
      if (!g) return;
      const pts = [...this.pointers.values()];
      if (g.d0 && pts.length >= 2) {
        const [a, b] = pts;
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        const cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2;
        // Pinch about the fingers' middle, moving with it.
        const moved: View = { ...g.view, x: g.view.x + (cx - g.cx!), y: this.p.mode === 'timeline' ? 0 : g.view.y + (cy - g.cy!) };
        this.zoomAt(d / g.d0, cx, cy, moved);
        return;
      }
      const dx = e.x - g.x, dy = e.y - g.y;
      if (!g.moved && Math.hypot(dx, dy) > 14 * u) g.moved = true;
      if (!g.moved) return;
      if (this.stack.length) {
        if (g.text !== undefined) this.textScroll = Math.max(0, Math.min(this.textBox?.max ?? 0, g.text - dy));
        return;
      }
      if (this.p.mode === 'wiki' || !this.p.mode) this.scroll = (g.scroll ?? 0) + dy;
      else if (this.view) this.view = { z: g.view.z, x: g.view.x + dx, y: this.p.mode === 'timeline' ? 0 : g.view.y + dy };
      return;
    }
    // up / cancel
    const g = this.gesture;
    this.pointers.delete(e.id);
    if (this.pointers.size === 0) this.gesture = null;
    else if (g?.d0) {
      // One finger left after a pinch: carry on dragging from here without a jump.
      const [p] = [...this.pointers.values()];
      this.gesture = { x: p.x, y: p.y, view: { ...(this.view ?? g.view) }, moved: true, scroll: this.scroll };
    }
    if (e.type !== 'up' || !g || g.moved || g.d0) return;
    for (let i = this.spots.length - 1; i >= 0; i--) {
      if (this.spots[i].hit(e.x, e.y)) {
        this.spots[i].act();
        return;
      }
    }
    // A tap on nothing clears the highlight.
    if (!this.stack.length) this.focus = '';
  }

  dispose() {
    this.stopAudio();
    super.dispose();
  }
}
