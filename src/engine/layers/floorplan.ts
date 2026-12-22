// A floor plan finder for kiosks: the hall from the Planner with “you are here”, a list of exhibitors and exhibits
// (with their booths) to scroll and tap, and the way from here to the one chosen. Tapping a booth or an exhibit on
// the plan picks it too. Choosing one is a 'change' (its booth number, or the exhibit's name) for rules; it goes
// back to the start when nobody has touched it for a while.

import type { FloorPlan, PlanItem, XY } from '../../shared/planner';
import { drawPlan, wrapText, type Look } from '../../planner/draw';
import { planExtent, hitItem, centroid, outlines, frontZone, inPoly } from '../../planner/geom';
import { buildGrid, route, type Grid } from '../../planner/grid';
import { AppLayer, T } from './museum';
import { roundRect } from '../text';
import type { Frame, PointerEv } from './base';

interface Entry { key: string; title: string; sub: string; item: PlanItem; at: XY }

export class FloorPlanLayer extends AppLayer {
  private chosen: Entry | null = null;
  private scroll = 0;
  private drag: { y: number; scroll: number; moved: boolean; x: number } | null = null;
  private spots: { x: number; y: number; w: number; h: number; act: () => void }[] = [];
  private gridKey = '';
  private grid: Grid | null = null;
  private way: XY[] | null = null;
  private map: { x: number; y: number; k: number; lo: XY } | null = null;
  private listBox: { x: number; y: number; w: number; h: number; max: number } | null = null;

  private plan(): FloorPlan | null {
    const list = (this.host.exhibit()?.planner ?? []).filter((d): d is FloorPlan => d.kind === 'plan');
    return list.find((d) => d.id === this.p.plan) ?? list[0] ?? null;
  }

  /** Where the visitor stands: the layer's setting (metres), or just inside the first entrance. */
  private here(plan: FloorPlan): XY | null {
    const m = /(-?[\d.]+)\s*[,; ]\s*(-?[\d.]+)/.exec(String(this.p.here ?? ''));
    if (m) return [parseFloat(m[1]) * 1000, parseFloat(m[2]) * 1000];
    // The entrance: a door that is not only an exit, one named so, the entrance sign, or the first door.
    const doors = plan.items.filter((i): i is Extract<PlanItem, { type: 'door' }> => i.type === 'door');
    const sign = plan.items.find((i) => i.type === 'symbol' && i.symbol === 'entrance') as Extract<PlanItem, { type: 'symbol' }> | undefined;
    const door = doors.find((d) => !d.exit) ?? doors.find((d) => /entr|main|in\b/i.test(d.name ?? '')) ?? (sign ? undefined : doors[0]);
    if (!door) return sign ? sign.at : null;
    const mid: XY = [plan.hall.w / 2, plan.hall.d / 2], d = Math.hypot(mid[0] - door.at[0], mid[1] - door.at[1]) || 1;
    return [door.at[0] + ((mid[0] - door.at[0]) / d) * 1200, door.at[1] + ((mid[1] - door.at[1]) / d) * 1200];
  }

  private entries(plan: FloorPlan): Entry[] {
    const out: Entry[] = [];
    for (const it of plan.items) {
      if (it.type === 'booth' && it.exhibitor) {
        const ex = plan.exhibitors.find((e) => e.id === it.exhibitor);
        if (ex) out.push({ key: it.number, title: ex.name, sub: `Booth ${it.number}${ex.category ? ` · ${ex.category}` : ''}`, item: it, at: centroid(outlines(it)[0]) });
      } else if (it.type === 'exhibit') {
        // Visitors see where it is (its zone), not the planners' notes.
        const zone = plan.items.find((z): z is Extract<PlanItem, { type: 'zone' }> => z.type === 'zone' && inPoly(it.at, z.pts));
        out.push({ key: it.name, title: it.name, sub: zone ? `In ${zone.name}` : 'Exhibit', item: it, at: centroid(frontZone(it)) });
      }
    }
    return out.sort((a, b) => a.title.localeCompare(b.title));
  }

  private look(k: number): Look {
    return {
      k,
      text: (g, s, x, y, size, o) => {
        g.font = `${o.weight ?? 400} ${size}px "Noto Sans", sans-serif`;
        g.fillStyle = o.color;
        g.textAlign = o.align ?? 'left';
        g.textBaseline = o.baseline ?? 'alphabetic';
        g.fillText(s, x, y);
      },
      measure: (s, size, weight) => { this.ctx.save(); this.ctx.font = `${weight ?? 400} ${size}px "Noto Sans", sans-serif`; const w = this.ctx.measureText(s).width; this.ctx.restore(); return w; },
    };
  }

  private choose(e: Entry | null, f: Frame) {
    this.chosen = e;
    this.way = null;
    const plan = this.plan();
    if (e && plan && this.p.route !== false) {
      const here = this.here(plan);
      const key = JSON.stringify(plan.items.length) + plan.id + JSON.stringify(plan.hall);
      if (key !== this.gridKey || !this.grid) { this.grid = buildGrid(plan, 250); this.gridKey = key; }
      if (here) this.way = route(this.grid, here, e.at);
    }
    if (e && (this.host.primary?.() ?? true)) this.host.emit('change', this.layer.id, e.key);
    void f;
  }

  draw(ctx: CanvasRenderingContext2D, w: number, h: number, f: Frame) {
    this.bg(ctx, w, h);
    const plan = this.plan();
    const u = Math.min(w, h) / 1080;
    const accent = this.p.accent || '#58a6ff';
    this.spots = [];
    if (!plan) return T(ctx, 'Choose a floor plan from the Planner', 0, 0, w, h, 40 * u, '#8b949e', 'center', 'middle', '400');
    if (this.idle(f) && this.chosen) { this.chosen = null; this.way = null; this.scroll = 0; }
    const head = 96 * u;
    T(ctx, this.p.title || plan.sheet?.title || plan.name, 40 * u, 0, w - 80 * u, head, 44 * u, '#e6edf3', 'left', 'middle', '700');
    const listW = this.p.list === false ? 0 : Math.min(560 * u, w * 0.32);
    // The plan, as large as it fits.
    const [lo, hi] = planExtent(plan);
    const area = { x: 24 * u, y: head, w: w - listW - 48 * u, h: h - head - 24 * u };
    const k = Math.min(area.w / (hi[0] - lo[0]), area.h / (hi[1] - lo[1]));
    const ox = area.x + (area.w - (hi[0] - lo[0]) * k) / 2, oy = area.y + (area.h - (hi[1] - lo[1]) * k) / 2;
    this.map = { x: ox, y: oy, k, lo };
    ctx.save();
    ctx.translate(ox, oy);
    ctx.scale(k, k);
    ctx.translate(-lo[0], -lo[1]);
    const chosen = this.chosen;
    drawPlan(ctx, plan, { ...this.look(k), showClearance: false, highlight: chosen ? new Set([chosen.key]) : null });
    // The way there, moving towards it.
    if (this.way && this.way.length > 1) {
      ctx.strokeStyle = accent;
      ctx.lineWidth = 9 / k;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.setLineDash([22 / k, 16 / k]);
      ctx.lineDashOffset = -((f.t / 30) % 38) / k;
      ctx.beginPath();
      this.way.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])));
      ctx.stroke();
      ctx.setLineDash([]);
    }
    if (chosen) {
      const pulse = 1 + 0.25 * Math.sin(f.t / 220);
      ctx.beginPath();
      ctx.arc(chosen.at[0], chosen.at[1], (22 * pulse) / k, 0, Math.PI * 2);
      ctx.fillStyle = accent;
      ctx.globalAlpha = 0.85;
      ctx.fill();
      ctx.globalAlpha = 1;
    }
    const here = this.here(plan);
    if (here) {
      ctx.beginPath();
      ctx.arc(here[0], here[1], 16 / k, 0, Math.PI * 2);
      ctx.fillStyle = '#f85149';
      ctx.fill();
      ctx.lineWidth = 4 / k;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();
      ctx.font = `700 ${22 / k}px "Noto Sans", sans-serif`;
      ctx.fillStyle = '#f85149';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      ctx.fillText('You are here', here[0], here[1] - 22 / k);
    }
    ctx.restore();
    // The card of the one chosen.
    if (chosen) {
      const cw = Math.min(620 * u, area.w * 0.6), ch = 120 * u, cx = area.x + 16 * u, cy = h - ch - 32 * u;
      ctx.fillStyle = 'rgba(13,17,23,0.92)';
      roundRect(ctx, cx, cy, cw, ch, 14 * u);
      ctx.fill();
      ctx.strokeStyle = accent;
      ctx.lineWidth = 3 * u;
      ctx.stroke();
      T(ctx, chosen.title, cx + 20 * u, cy + 14 * u, cw - 40 * u, 48 * u, 34 * u, '#e6edf3', 'left', 'top', '700');
      const dist = this.way ? this.way.reduce((a, p, i, arr) => (i ? a + Math.hypot(p[0] - arr[i - 1][0], p[1] - arr[i - 1][1]) : 0), 0) : 0;
      T(ctx, `${chosen.sub}${dist ? ` · ${Math.round(dist / 1000)} m, about ${Math.max(1, Math.round(dist / 1000 / 0.8 / 60))} min` : ''}`, cx + 20 * u, cy + 66 * u, cw - 40 * u, 40 * u, 24 * u, '#8b949e', 'left', 'top', '400');
    }
    // The list.
    if (listW) {
      const lx = w - listW - 16 * u, ly = head, lh = h - head - 16 * u;
      ctx.fillStyle = '#161b22';
      roundRect(ctx, lx, ly, listW, lh, 14 * u);
      ctx.fill();
      const rows = this.entries(plan), rowH = 92 * u;
      const max = Math.max(0, rows.length * rowH - lh + 16 * u);
      this.scroll = Math.max(-max, Math.min(0, this.scroll));
      this.listBox = { x: lx, y: ly, w: listW, h: lh, max };
      ctx.save();
      ctx.beginPath();
      ctx.rect(lx, ly, listW, lh);
      ctx.clip();
      rows.forEach((r, i) => {
        const y = ly + 8 * u + i * rowH + this.scroll;
        if (y + rowH < ly || y > ly + lh) return;
        const on = chosen?.key === r.key;
        if (on) { ctx.fillStyle = `${accent}33`; roundRect(ctx, lx + 6 * u, y, listW - 12 * u, rowH - 6 * u, 10 * u); ctx.fill(); }
        const look = this.look(1);
        const t = wrapText(look, r.title, 28 * u, listW - 40 * u, 700)[0] ?? '';
        T(ctx, t, lx + 20 * u, y + 10 * u, listW - 40 * u, 38 * u, 28 * u, on ? '#ffffff' : '#e6edf3', 'left', 'top', '700');
        T(ctx, r.sub, lx + 20 * u, y + 48 * u, listW - 40 * u, 32 * u, 21 * u, '#8b949e', 'left', 'top', '400');
        this.spots.push({ x: lx, y: Math.max(ly, y), w: listW, h: rowH - 6 * u, act: () => this.choose(r, f) });
      });
      ctx.restore();
      if (!rows.length) T(ctx, 'No exhibitors or exhibits yet', lx, ly, listW, lh, 24 * u, '#8b949e', 'center', 'middle', '400');
    }
  }

  pointer(e: PointerEv, f: Frame) {
    if (f.editing) return;
    this.touched = this.now || 1;
    const lb = this.listBox;
    if (e.type === 'down') { this.drag = { y: e.y, x: e.x, scroll: this.scroll, moved: false }; return; }
    if (e.type === 'move' && this.drag) {
      if (Math.abs(e.y - this.drag.y) > 12) this.drag.moved = true;
      if (lb && this.drag.x >= lb.x && this.drag.moved) this.scroll = Math.max(-lb.max, Math.min(0, this.drag.scroll + (e.y - this.drag.y)));
      return;
    }
    if (e.type === 'up') {
      const d = this.drag;
      this.drag = null;
      if (!d || d.moved) return;
      const s = this.spots.find((q) => e.x >= q.x && e.x <= q.x + q.w && e.y >= q.y && e.y <= q.y + q.h);
      if (s) { s.act(); return; }
      // A tap on the plan: the booth or exhibit there.
      const plan = this.plan(), m = this.map;
      if (!plan || !m) return;
      const p: XY = [(e.x - m.x) / m.k + m.lo[0], (e.y - m.y) / m.k + m.lo[1]];
      const it = hitItem(plan, p, 10 / m.k);
      const entry = it ? this.entries(plan).find((x) => x.item.id === it.id) : null;
      this.choose(entry ?? null, f);
    }
  }
}
