// The floor plan editor: tools to draw walls, doors, columns, zones, booths (one by one or in rows), exhibits
// from the catalogue, service points, visitor paths, texts, dimensions and symbols; the side panels (catalogue,
// booths, exhibitors, checks, figures); the properties of what is selected; and the plan's own settings.

import { useEffect, useRef, useState } from 'preact/hooks';
import { signal, effect } from '@preact/signals';
import { newId } from '../../shared/model';
import { CATALOGUE, BOOTH_STATUS, SERVICES, SYMBOLS, type FloorPlan, type PlanItem, type XY, type ServiceKind, type PlanSymbol, type BoothStatus, type CatalogueItem, type Exhibitor } from '../../shared/planner';
import { hitItem, planExtent, wallSegments, closestOnSeg, outlines, centroid, rotate, dist, bboxOf, inPoly, itemPoints } from '../../planner/geom';
import { boothRows, openSides, boothArea, boothPrice, boothsCsv, exhibitorsFromCsv } from '../../planner/booths';
import { runChecks, type CheckResult } from '../../planner/checks';
import { buildGrid, route } from '../../planner/grid';
import { drawPlan, type PlanLook } from '../../planner/draw';
import { Select, Num, toast, errorToast, promptBox, confirmBox } from '../../ui/kit';
import { saveFile, assetUrl } from '../../shared/api';
import { doc, update, sceneId } from '../state';
import { makeLayer } from '../../shared/defs';
import { importFiles } from '../media-import';
import { floorPlan, change, sel, status, screenLook } from './state';
import { exportPlan } from './print';
import { openWalk } from './walk';
import { fromDxf, segments } from '../../mech/draft';

type Tool = 'select' | 'wall' | 'door' | 'column' | 'zone' | 'booth' | 'rows' | 'exhibit' | 'service' | 'path' | 'text' | 'dim' | 'symbol';
const TOOLS: [Tool, string, string, string][] = [
  ['select', '↖', 'Select', 'V'], ['wall', '▬', 'Wall', 'W'], ['door', '◜', 'Door', 'D'], ['column', '■', 'Column', 'C'], ['zone', '⬠', 'Zone', 'Z'],
  ['booth', '▭', 'Booth', 'B'], ['rows', '▦', 'Booth rows', ''], ['exhibit', '⬢', 'Exhibit', 'E'], ['service', '⚡', 'Service', 'S'], ['path', '↝', 'Path', 'P'],
  ['text', 'T', 'Text', 'T'], ['dim', '↔', 'Dimension', 'M'], ['symbol', 'ⓘ', 'Symbol', ''],
];

const tool = signal<Tool>('select');
const catalogueItem = signal<CatalogueItem>(CATALOGUE[0]);
const serviceKind = signal<ServiceKind>('power');
const symbolKind = signal<PlanSymbol>('info');
const showClearance = signal(true);
const showTravel = signal(false);
const showGrid = signal(true);
const showIssues = signal(true);
const side = signal<'catalogue' | 'booths' | 'exhibitors' | 'checks' | 'figures'>('catalogue');
const checks = signal<CheckResult | null>(null);
const routes = signal<Map<string, XY[]>>(new Map());
const underlayLines = signal<{ asset: string; lines: [XY, XY][] } | null>(null);
const underlayImage = signal<{ asset: string; img: HTMLImageElement } | null>(null);
const rowsDialog = signal(false);
/** Asks the canvas to show a point (from the side lists). */
const focus = signal<{ at: XY; n: number } | null>(null);

const fmt = (p: FloorPlan, mm: number) => (p.unit === 'ft' ? `${(mm / 304.8).toFixed(1)} ft` : `${+(mm / 1000).toFixed(2)} m`);

// ---------------------------------------------------------------- editing helpers

function addItems(items: PlanItem[], select = true) {
  change<FloorPlan>((d) => void d.items.push(...items));
  if (select) sel.value = items.map((i) => i.id);
}

function moveItem(it: PlanItem, dx: number, dy: number): PlanItem {
  const m = (p: XY): XY => [p[0] + dx, p[1] + dy];
  switch (it.type) {
    case 'wall': case 'zone': case 'path': return { ...it, pts: it.pts.map(m) };
    case 'dim': return { ...it, a: m(it.a), b: m(it.b) };
    default: return { ...it, at: m(it.at) } as PlanItem;
  }
}

/** Turns items by 90° about their own middles. */
function rotateSelected(deg = 90) {
  const ids = new Set(sel.value);
  change<FloorPlan>((d) => {
    d.items = d.items.map((it) => {
      if (!ids.has(it.id)) return it;
      if (it.type === 'booth') {
        const c = centroid(outlines(it)[0]);
        return { ...it, at: rotate(it.at, c, deg), rot: ((it.rot + deg) % 360 + 360) % 360 };
      }
      if (it.type === 'exhibit' || it.type === 'door' || it.type === 'text') return { ...it, rot: ((it.rot + deg) % 360 + 360) % 360 };
      if (it.type === 'wall' || it.type === 'zone' || it.type === 'path') { const c = centroid(it.pts); return { ...it, pts: it.pts.map((p) => rotate(p, c, deg)) }; }
      return it;
    });
  });
}

function deleteSelected() {
  const ids = new Set(sel.value);
  if (!ids.size) return;
  change<FloorPlan>((d) => void (d.items = d.items.filter((i) => !ids.has(i.id))));
  sel.value = [];
}

function duplicateSelected() {
  const p = floorPlan.value;
  if (!p) return;
  const copies = p.items.filter((i) => sel.value.includes(i.id)).map((i) => ({ ...moveItem(structuredClone(i), p.grid || 500, p.grid || 500), id: newId(i.type[0].toUpperCase()) }) as PlanItem);
  const nums = new Set(p.items.filter((i) => i.type === 'booth').map((i) => (i as { number: string }).number));
  for (const c of copies) if (c.type === 'booth') c.number = nextNumber(nums);
  addItems(copies);
}

function nextNumber(used: Set<string>): string {
  let n = 1;
  for (const u of used) { const v = parseInt(u, 10); if (isFinite(v)) n = Math.max(n, v + 1); }
  const s = String(n);
  used.add(s);
  return s;
}

// ---------------------------------------------------------------- the canvas

class PlanCanvas {
  c: HTMLCanvasElement;
  g: CanvasRenderingContext2D;
  ox = -1000;
  oy = -1000;
  k = 0.02;
  private raf = 0;
  hover: string | null = null;
  cursor: XY = [0, 0];
  draft: XY[] = [];
  boxFrom: XY | null = null;
  drag: { from: XY; orig: Map<string, PlanItem>; key: string; handle?: { id: string; index: number } } | null = null;
  pan: { x: number; y: number; ox: number; oy: number } | null = null;
  space = false;

  constructor(public el: HTMLElement) {
    this.c = document.createElement('canvas');
    this.c.className = 'pl-canvas';
    el.appendChild(this.c);
    this.g = this.c.getContext('2d')!;
    this.c.addEventListener('pointerdown', (e) => this.down(e));
    this.c.addEventListener('pointermove', (e) => this.move(e));
    this.c.addEventListener('pointerup', (e) => this.up(e));
    this.c.addEventListener('dblclick', () => this.finish());
    this.c.addEventListener('wheel', (e) => this.wheel(e), { passive: false });
    this.c.addEventListener('contextmenu', (e) => e.preventDefault());
  }
  get plan() { return floorPlan.value; }
  resize() {
    const r = this.el.getBoundingClientRect(), dpr = devicePixelRatio || 1;
    this.c.width = Math.max(10, Math.round(r.width * dpr));
    this.c.height = Math.max(10, Math.round(r.height * dpr));
    this.c.style.width = `${r.width}px`;
    this.c.style.height = `${r.height}px`;
    this.draw();
  }
  fit() {
    const p = this.plan;
    if (!p) return;
    const [lo, hi] = planExtent(p);
    const r = this.el.getBoundingClientRect();
    this.k = Math.min((r.width - 60) / (hi[0] - lo[0] || 1), (r.height - 60) / (hi[1] - lo[1] || 1));
    this.ox = (lo[0] + hi[0]) / 2 - r.width / 2 / this.k;
    this.oy = (lo[1] + hi[1]) / 2 - r.height / 2 / this.k;
    this.draw();
  }
  centreOn(p: XY) {
    const r = this.el.getBoundingClientRect();
    this.ox = p[0] - r.width / 2 / this.k;
    this.oy = p[1] - r.height / 2 / this.k;
    this.draw();
  }
  toWorld(e: { clientX: number; clientY: number }): XY {
    const r = this.c.getBoundingClientRect();
    return [(e.clientX - r.left) / this.k + this.ox, (e.clientY - r.top) / this.k + this.oy];
  }
  toScreen(p: XY): XY {
    return [(p[0] - this.ox) * this.k, (p[1] - this.oy) * this.k];
  }
  /** Grid and the ends of walls (within a few pixels) pull the pointer. */
  snap(p: XY, e?: { shiftKey?: boolean }): XY {
    const plan = this.plan!;
    const tol = 10 / this.k;
    for (const it of plan.items) for (const q of it.type === 'wall' || it.type === 'zone' ? it.pts : []) if (dist(p, q) < tol) return q;
    let out = p;
    if (plan.snap && plan.grid > 0) out = [Math.round(p[0] / plan.grid) * plan.grid, Math.round(p[1] / plan.grid) * plan.grid];
    // Shift: straight across or along from the last point.
    if (e?.shiftKey && this.draft.length) {
      const l = this.draft[this.draft.length - 1];
      out = Math.abs(out[0] - l[0]) > Math.abs(out[1] - l[1]) ? [out[0], l[1]] : [l[0], out[1]];
    }
    return out;
  }
  draw() {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => { this.raf = 0; this.render(); });
  }
  private render() {
    const g = this.g, p = this.plan, dpr = devicePixelRatio || 1;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.fillStyle = '#0d1117';
    g.fillRect(0, 0, this.c.width, this.c.height);
    if (!p) return;
    g.setTransform(dpr * this.k, 0, 0, dpr * this.k, -this.ox * this.k * dpr, -this.oy * this.k * dpr);
    const res = checks.value;
    const look: PlanLook = {
      ...screenLook(this.k), selected: new Set(sel.value), hover: this.hover, showClearance: showClearance.value, showGrid: showGrid.value,
      issues: showIssues.value ? res?.issues : [], routes: routes.value,
      travel: showTravel.value && res?.travel ? { grid: res.grid, field: res.travel, limit: p.checks.exitTravel } : null,
      underlay: { image: underlayImage.value?.asset === p.underlay?.asset ? underlayImage.value?.img : null, lines: underlayLines.value?.asset === p.underlay?.asset ? underlayLines.value?.lines : null },
    };
    drawPlan(g, p, look);
    const px = (n: number) => n / this.k;
    // What is being drawn.
    const t = tool.value;
    g.strokeStyle = '#1f6feb';
    g.fillStyle = 'rgba(31,111,235,0.15)';
    g.lineWidth = px(2);
    if (this.draft.length && (t === 'wall' || t === 'zone' || t === 'path' || t === 'dim')) {
      g.beginPath();
      [...this.draft, this.cursor].forEach((q, i) => (i ? g.lineTo(q[0], q[1]) : g.moveTo(q[0], q[1])));
      if (t === 'zone') g.closePath();
      g.stroke();
      if (t === 'zone') g.fill();
      const last = this.draft[this.draft.length - 1];
      this.label(`${fmt(p, dist(last, this.cursor))}`, [(last[0] + this.cursor[0]) / 2, (last[1] + this.cursor[1]) / 2]);
    }
    if (t === 'booth' && this.draft.length === 1) {
      const a = this.draft[0], b = this.cursor;
      g.fillRect(Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1]));
      g.strokeRect(Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1]));
      this.label(`${fmt(p, Math.abs(b[0] - a[0]))} × ${fmt(p, Math.abs(b[1] - a[1]))}`, b);
    }
    if (t === 'exhibit') {
      const c = catalogueItem.value;
      g.setLineDash([px(5), px(4)]);
      if (c.round) { g.beginPath(); g.arc(this.cursor[0], this.cursor[1], Math.max(c.w, c.d) / 2, 0, Math.PI * 2); g.stroke(); }
      else g.strokeRect(this.cursor[0] - c.w / 2, this.cursor[1] - c.d / 2, c.w, c.d);
      g.setLineDash([]);
    }
    if (this.boxFrom) {
      const a = this.boxFrom, b = this.cursor;
      g.setLineDash([px(4), px(3)]);
      g.strokeRect(Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1]));
      g.setLineDash([]);
    }
    // Handles of the one selected item: its points, or its far corner.
    const one = sel.value.length === 1 ? p.items.find((i) => i.id === sel.value[0]) : null;
    if (one) for (const h of handles(one)) { g.fillStyle = '#ffffff'; g.strokeStyle = '#1f6feb'; g.lineWidth = px(1.5); g.fillRect(h[0] - px(4), h[1] - px(4), px(8), px(8)); g.strokeRect(h[0] - px(4), h[1] - px(4), px(8), px(8)); }
  }
  private label(s: string, at: XY) {
    const g = this.g, px = (n: number) => n / this.k;
    g.font = `600 ${px(12)}px "JetBrains Mono", monospace`;
    const w = g.measureText(s).width + px(10);
    g.fillStyle = '#1f6feb';
    g.fillRect(at[0] + px(10), at[1] + px(10), w, px(20));
    g.fillStyle = '#ffffff';
    g.textBaseline = 'middle';
    g.textAlign = 'left';
    g.fillText(s, at[0] + px(15), at[1] + px(20));
  }

  private down(e: PointerEvent) {
    const p = this.plan;
    if (!p) return;
    this.c.setPointerCapture(e.pointerId);
    if (e.button === 1 || e.button === 2 || this.space) {
      this.pan = { x: e.clientX, y: e.clientY, ox: this.ox, oy: this.oy };
      return;
    }
    const w = this.toWorld(e), t = tool.value;
    const at = this.snap(w, e);
    switch (t) {
      case 'select': {
        // A handle of the selected item first.
        const one = sel.value.length === 1 ? p.items.find((i) => i.id === sel.value[0]) : null;
        if (one) {
          const hs = handles(one), hi = hs.findIndex((h) => dist(h, w) < 8 / this.k);
          if (hi >= 0) { this.drag = { from: w, orig: new Map([[one.id, structuredClone(one)]]), key: newId('drag'), handle: { id: one.id, index: hi } }; return; }
        }
        const hit = hitItem(p, w, 6 / this.k);
        if (hit) {
          if (e.shiftKey) sel.value = sel.value.includes(hit.id) ? sel.value.filter((x) => x !== hit.id) : [...sel.value, hit.id];
          else if (!sel.value.includes(hit.id)) sel.value = [hit.id];
          const moving = p.items.filter((i) => sel.value.includes(i.id));
          this.drag = { from: at, orig: new Map(moving.map((i) => [i.id, structuredClone(i)])), key: newId('drag') };
        } else {
          if (!e.shiftKey) sel.value = [];
          this.boxFrom = w;
        }
        break;
      }
      case 'wall': case 'zone': case 'path': {
        if (this.draft.length && t !== 'path' && dist(at, this.draft[0]) < 10 / this.k && this.draft.length > 2) { this.finish(true); return; }
        this.draft.push(at);
        break;
      }
      case 'dim': {
        this.draft.push(at);
        if (this.draft.length === 3) {
          const [a, b, c] = this.draft;
          const d = [b[0] - a[0], b[1] - a[1]], l = Math.hypot(d[0], d[1]) || 1;
          const off = ((c[0] - a[0]) * -d[1] + (c[1] - a[1]) * d[0]) / l;
          addItems([{ id: newId('M'), type: 'dim', a, b, offset: Math.round(off) }]);
          this.draft = [];
        }
        break;
      }
      case 'booth': this.draft = [at]; break;
      case 'rows': {
        rowsDialog.value = true;
        rowsAt.value = at;
        break;
      }
      case 'door': {
        // Onto the nearest wall, along it.
        let best: { q: XY; d: number; ang: number } | null = null;
        for (const it of p.items) if (it.type === 'wall') for (const [a, b] of wallSegments(it)) {
          const c = closestOnSeg(w, a, b);
          if (!best || c.d < best.d) best = { q: c.q, d: c.d, ang: (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI };
        }
        if (!best || best.d > 600 / Math.max(1, this.k * 20)) { status.value = 'Doors go in walls: click on a wall'; return; }
        addItems([{ id: newId('D'), type: 'door', at: [Math.round(best.q[0]), Math.round(best.q[1])], width: 1000, rot: Math.round(best.ang * 10) / 10, swing: 'left' }]);
        break;
      }
      case 'column': addItems([{ id: newId('C'), type: 'column', at, w: 400, d: 400 }]); break;
      case 'exhibit': {
        const c = catalogueItem.value;
        addItems([{ id: newId('X'), type: 'exhibit', at, w: c.w, d: c.d, rot: 0, name: c.name, round: c.round, height: c.height, clearance: c.clearance, front: c.front, visitors: c.visitors, minutes: c.minutes, services: [...c.services], notes: c.notes, catalogue: c.id }]);
        break;
      }
      case 'service': addItems([{ id: newId('S'), type: 'service', at, kind: serviceKind.value }]); break;
      case 'symbol': addItems([{ id: newId('Y'), type: 'symbol', at, symbol: symbolKind.value, size: 800 }]); break;
      case 'text': {
        void promptBox('Text', '').then((s) => { if (s) addItems([{ id: newId('T'), type: 'text', at, text: s, size: 400, rot: 0 }]); });
        break;
      }
    }
    this.draw();
  }
  private move(e: PointerEvent) {
    const p = this.plan;
    if (!p) return;
    if (this.pan) {
      this.ox = this.pan.ox - (e.clientX - this.pan.x) / this.k;
      this.oy = this.pan.oy - (e.clientY - this.pan.y) / this.k;
      this.draw();
      return;
    }
    const w = this.toWorld(e);
    this.cursor = tool.value === 'select' && !this.drag ? w : this.snap(w, e);
    status.value = `${fmt(p, this.cursor[0])}, ${fmt(p, this.cursor[1])}`;
    if (this.drag) {
      const at = this.snap(w), d = this.drag;
      const dx = at[0] - d.from[0], dy = at[1] - d.from[1];
      if (d.handle) {
        const o = d.orig.get(d.handle.id)!, hi = d.handle.index;
        change<FloorPlan>((x) => void (x.items = x.items.map((i) => (i.id === o.id ? withHandle(o, hi, at) : i))), d.key);
      } else if (dx || dy) {
        change<FloorPlan>((x) => void (x.items = x.items.map((i) => (d.orig.has(i.id) ? moveItem(d.orig.get(i.id)!, dx, dy) : i))), d.key);
      }
      return;
    }
    if (tool.value === 'select' && !this.boxFrom) {
      const h = hitItem(p, w, 6 / this.k)?.id ?? null;
      if (h !== this.hover) this.hover = h;
    }
    this.draw();
  }
  private up(e: PointerEvent) {
    const p = this.plan;
    this.pan = null;
    if (this.drag) { this.drag = null; this.draw(); return; }
    if (this.boxFrom && p) {
      const a = this.boxFrom, b = this.toWorld(e);
      const lo: XY = [Math.min(a[0], b[0]), Math.min(a[1], b[1])], hi: XY = [Math.max(a[0], b[0]), Math.max(a[1], b[1])];
      if (hi[0] - lo[0] > 4 / this.k || hi[1] - lo[1] > 4 / this.k) {
        const inside = p.items.filter((i) => { const [l, h] = bboxOf(itemPoints(i)); return l[0] >= lo[0] && l[1] >= lo[1] && h[0] <= hi[0] && h[1] <= hi[1]; }).map((i) => i.id);
        sel.value = e.shiftKey ? [...new Set([...sel.value, ...inside])] : inside;
      }
      this.boxFrom = null;
      this.draw();
      return;
    }
    if (tool.value === 'booth' && this.draft.length === 1 && p) {
      const a = this.draft[0], b = this.snap(this.toWorld(e));
      this.draft = [];
      const w = Math.abs(b[0] - a[0]), d = Math.abs(b[1] - a[1]);
      if (w >= 500 && d >= 500) {
        const used = new Set(p.items.filter((i) => i.type === 'booth').map((i) => (i as { number: string }).number));
        addItems([{ id: newId('B'), type: 'booth', at: [Math.min(a[0], b[0]), Math.min(a[1], b[1])], w, d, rot: 0, number: nextNumber(used), status: 'free' }]);
      }
      this.draw();
    }
  }
  /** Ends a wall, zone or path being drawn. */
  finish(close = false) {
    const t = tool.value, pts = this.draft;
    // A double-click adds the same point twice: drop repeats.
    const clean = pts.filter((q, i) => !i || dist(q, pts[i - 1]) > 1);
    if (t === 'wall' && clean.length >= 2) addItems([{ id: newId('W'), type: 'wall', pts: clean, closed: close || undefined, thick: 200, height: 4000 }]);
    else if (t === 'zone' && clean.length >= 3) addItems([{ id: newId('Z'), type: 'zone', pts: clean, name: 'Zone', color: '#a371f7', kind: 'exhibition' }]);
    else if (t === 'path' && clean.length >= 2) addItems([{ id: newId('P'), type: 'path', pts: clean, name: 'Visitor path', color: '#f78166', route: true }]);
    this.draft = [];
    this.draw();
  }
  cancel() { this.draft = []; this.boxFrom = null; this.draw(); }
  private wheel(e: WheelEvent) {
    e.preventDefault();
    const w = this.toWorld(e), f = Math.exp(-e.deltaY * 0.0015);
    this.k = Math.min(2, Math.max(0.002, this.k * f));
    const r = this.c.getBoundingClientRect();
    this.ox = w[0] - (e.clientX - r.left) / this.k;
    this.oy = w[1] - (e.clientY - r.top) / this.k;
    this.draw();
  }
}

const rowsAt = signal<XY>([0, 0]);

/** Points that can be dragged: a wall's, zone's or path's points, a dimension's ends, a booth's or exhibit's far corner. */
function handles(it: PlanItem): XY[] {
  if (it.type === 'wall' || it.type === 'zone' || it.type === 'path') return it.pts;
  if (it.type === 'dim') return [it.a, it.b];
  if (it.type === 'booth') return [outlines(it)[0][2]];
  if (it.type === 'exhibit' && !it.round) return [rotate([it.at[0] + it.w / 2, it.at[1] + it.d / 2], it.at, it.rot)];
  return [];
}

function withHandle(o: PlanItem, i: number, at: XY): PlanItem {
  if (o.type === 'wall' || o.type === 'zone' || o.type === 'path') return { ...o, pts: o.pts.map((q, k) => (k === i ? at : q)) };
  if (o.type === 'dim') return i === 0 ? { ...o, a: at } : { ...o, b: at };
  if (o.type === 'booth') {
    const local = rotate(at, o.at, -o.rot);
    return { ...o, w: Math.max(500, Math.round(local[0] - o.at[0])), d: Math.max(500, Math.round(local[1] - o.at[1])) };
  }
  if (o.type === 'exhibit') {
    const local = rotate(at, o.at, -o.rot);
    return { ...o, w: Math.max(100, Math.round(Math.abs(local[0] - o.at[0]) * 2)), d: Math.max(100, Math.round(Math.abs(local[1] - o.at[1]) * 2)) };
  }
  return o;
}

let canvasRef: PlanCanvas | null = null;

// ---------------------------------------------------------------- panels

const Len = (p: { plan: FloorPlan; value: number; onChange: (mm: number) => void; min?: number }) => {
  const k = p.plan.unit === 'ft' ? 304.8 : 1000;
  return <span class="pl-len"><Num value={+(p.value / k).toFixed(3)} min={p.min !== undefined ? p.min / k : undefined} step={p.plan.unit === 'ft' ? 0.5 : 0.1} onChange={(v) => p.onChange(Math.round(v * k))} /><span class="muted small">{p.plan.unit}</span></span>;
};
const Row = (p: { label: string; children: any; hint?: string }) => <label class="pl-row" title={p.hint}><span>{p.label}</span>{p.children}</label>;

function setItem(id: string, patch: Partial<PlanItem>, co = '') {
  change<FloorPlan>((d) => { const it = d.items.find((x) => x.id === id); if (it) Object.assign(it, patch); }, co);
}

function ItemProps(p: { plan: FloorPlan; it: PlanItem }) {
  const { plan, it } = p;
  const set = (patch: any, co = `pl-${it.id}`) => setItem(it.id, patch, co);
  switch (it.type) {
    case 'wall': return (
      <>
        <h4>Wall</h4>
        <Row label="Thickness"><Len plan={plan} value={it.thick} min={50} onChange={(v) => set({ thick: v })} /></Row>
        <Row label="Height"><Len plan={plan} value={it.height ?? 4000} onChange={(v) => set({ height: v })} /></Row>
        <Row label="Closed"><input type="checkbox" checked={!!it.closed} onChange={(e) => set({ closed: e.currentTarget.checked || undefined })} /></Row>
        <p class="small muted">{it.pts.length} points · {fmt(plan, wallSegments(it).reduce((a, [x, y]) => a + dist(x, y), 0))} long. Drag a point to move it.</p>
      </>
    );
    case 'door': return (
      <>
        <h4>Door</h4>
        <Row label="Name"><input value={it.name ?? ''} onInput={(e) => set({ name: e.currentTarget.value })} /></Row>
        <Row label="Width"><Len plan={plan} value={it.width} min={600} onChange={(v) => set({ width: v })} /></Row>
        <Row label="Swing"><Select value={it.swing ?? 'left'} options={[['left', 'Left'], ['right', 'Right'], ['double', 'Double'], ['none', 'Opening, no door']]} onChange={(v) => set({ swing: v })} /></Row>
        <Row label="Fire exit" hint="Exits count for the walk to an exit and the capacity"><input type="checkbox" checked={!!it.exit} onChange={(e) => set({ exit: e.currentTarget.checked || undefined })} /></Row>
        <Row label="Angle °"><Num value={it.rot} step={5} onChange={(v) => set({ rot: v })} /></Row>
      </>
    );
    case 'column': return (
      <>
        <h4>Column</h4>
        <Row label="Width"><Len plan={plan} value={it.w} min={100} onChange={(v) => set({ w: v, d: it.round ? v : it.d })} /></Row>
        {!it.round && <Row label="Depth"><Len plan={plan} value={it.d} min={100} onChange={(v) => set({ d: v })} /></Row>}
        <Row label="Round"><input type="checkbox" checked={!!it.round} onChange={(e) => set({ round: e.currentTarget.checked || undefined })} /></Row>
      </>
    );
    case 'zone': return (
      <>
        <h4>Zone</h4>
        <Row label="Name"><input value={it.name} onInput={(e) => set({ name: e.currentTarget.value })} /></Row>
        <Row label="Kind"><Select value={it.kind ?? 'exhibition'} options={[['exhibition', 'Exhibition'], ['stage', 'Stage'], ['cafe', 'Café'], ['workshop', 'Workshop'], ['queue', 'Queue'], ['store', 'Store'], ['restricted', 'Staff only']]} onChange={(v) => set({ kind: v })} /></Row>
        <Row label="Colour"><input type="color" value={it.color} onInput={(e) => set({ color: e.currentTarget.value })} /></Row>
        <p class="small muted">{(Math.abs(it.pts.reduce((a, q, i) => { const n = it.pts[(i + 1) % it.pts.length]; return a + q[0] * n[1] - n[0] * q[1]; }, 0)) / 2e6).toFixed(1)} m²</p>
      </>
    );
    case 'booth': {
      const s = openSides(plan, it), pr = boothPrice(plan, it);
      return (
        <>
          <h4>Booth {it.number}</h4>
          <Row label="Number"><input value={it.number} onInput={(e) => set({ number: e.currentTarget.value })} /></Row>
          <Row label="Width"><Len plan={plan} value={it.w} min={500} onChange={(v) => set({ w: v })} /></Row>
          <Row label="Depth"><Len plan={plan} value={it.d} min={500} onChange={(v) => set({ d: v })} /></Row>
          <Row label="Status"><Select value={it.status} options={BOOTH_STATUS.map((x) => [x.status, x.label] as [BoothStatus, string])} onChange={(v) => set({ status: v })} /></Row>
          <Row label="Exhibitor"><Select value={it.exhibitor ?? ''} options={[['', '—'], ...plan.exhibitors.map((x) => [x.id, x.name] as [string, string])]} onChange={(v) => set({ exhibitor: v || undefined, status: v && it.status === 'free' ? 'reserved' : it.status })} /></Row>
          <Row label="Price" hint="Empty: from the plan's price per m²"><input type="number" value={it.price ?? ''} placeholder={pr !== null ? String(pr) : ''} onInput={(e) => set({ price: e.currentTarget.value === '' ? undefined : Number(e.currentTarget.value) })} /></Row>
          <Row label="Note"><input value={it.note ?? ''} onInput={(e) => set({ note: e.currentTarget.value || undefined })} /></Row>
          <p class="small muted">{boothArea(it).toFixed(1)} m² · {s.kind} ({s.count} open side{s.count === 1 ? '' : 's'})</p>
        </>
      );
    }
    case 'exhibit': {
      const ex = doc.value;
      const links: [string, string][] = [['', '—'], ...(ex?.mechanics ?? []).filter((m) => m.kind === 'assembly').map((m) => [`mechanics:${m.id}`, `Mechanics: ${m.name}`] as [string, string]), ...(ex?.dioramas ?? []).map((m: any) => [`diorama:${m.id}`, `Diorama: ${m.name}`] as [string, string]), ...(ex?.screens ?? []).map((m) => [`screen:${m.id}`, `Screen: ${m.name}`] as [string, string])];
      const linkVal = it.link ? `${it.link.kind}:${it.link.id}` : '';
      return (
        <>
          <h4>Exhibit</h4>
          <Row label="Name"><input value={it.name} onInput={(e) => set({ name: e.currentTarget.value })} /></Row>
          <Row label="Width"><Len plan={plan} value={it.w} min={100} onChange={(v) => set({ w: v })} /></Row>
          <Row label="Depth"><Len plan={plan} value={it.d} min={100} onChange={(v) => set({ d: v })} /></Row>
          <Row label="Height"><Len plan={plan} value={it.height ?? 1500} onChange={(v) => set({ height: v })} /></Row>
          <Row label="Round"><input type="checkbox" checked={!!it.round} onChange={(e) => set({ round: e.currentTarget.checked || undefined })} /></Row>
          <Row label="Angle °"><Num value={it.rot} step={15} onChange={(v) => set({ rot: v })} /></Row>
          <Row label="Clearance" hint="Free space all round it"><Len plan={plan} value={it.clearance} onChange={(v) => set({ clearance: v })} /></Row>
          <Row label="In front" hint="Where its visitors stand (the side with the bar)"><Len plan={plan} value={it.front ?? it.clearance} onChange={(v) => set({ front: v })} /></Row>
          <Row label="Visitors at once"><Num value={it.visitors} min={0} onChange={(v) => set({ visitors: Math.round(v) })} /></Row>
          <Row label="Minutes each"><Num value={it.minutes ?? 5} min={0} onChange={(v) => set({ minutes: v })} /></Row>
          <div class="pl-chips">{SERVICES.map((s) => <button key={s.kind} class={`small ${it.services.includes(s.kind) ? 'on' : 'ghost'}`} onClick={() => set({ services: it.services.includes(s.kind) ? it.services.filter((x) => x !== s.kind) : [...it.services, s.kind] })}>{s.label}</button>)}</div>
          <Row label="Colour"><input type="color" value={it.color ?? '#8957e5'} onInput={(e) => set({ color: e.currentTarget.value })} /></Row>
          <Row label="Linked to" hint="What this exhibit is in the project"><Select value={linkVal} options={links} onChange={(v) => { if (!v) set({ link: undefined }); else { const [kind, id] = v.split(':'); set({ link: { kind: kind as 'mechanics', id, name: links.find((l) => l[0] === v)?.[1] } }); } }} /></Row>
          <Row label="Notes"><textarea rows={3} value={it.notes ?? ''} onInput={(e) => set({ notes: e.currentTarget.value || undefined })} /></Row>
        </>
      );
    }
    case 'service': return (
      <>
        <h4>Service point</h4>
        <Row label="Kind"><Select value={it.kind} options={SERVICES.map((s) => [s.kind, s.label] as [ServiceKind, string])} onChange={(v) => set({ kind: v })} /></Row>
        <Row label="Label"><input value={it.label ?? ''} onInput={(e) => set({ label: e.currentTarget.value || undefined })} /></Row>
      </>
    );
    case 'path': {
      const r = routes.value.get(it.id);
      const len = (r ?? it.pts).reduce((a, q, i, arr) => (i ? a + dist(arr[i - 1], q) : 0), 0);
      return (
        <>
          <h4>Visitor path</h4>
          <Row label="Name"><input value={it.name} onInput={(e) => set({ name: e.currentTarget.value })} /></Row>
          <Row label="Colour"><input type="color" value={it.color} onInput={(e) => set({ color: e.currentTarget.value })} /></Row>
          <Row label="Round obstacles" hint="The points are stops; the path finds its way between them"><input type="checkbox" checked={!!it.route} onChange={(e) => set({ route: e.currentTarget.checked || undefined })} /></Row>
          <Row label="One way"><input type="checkbox" checked={!!it.oneWay} onChange={(e) => set({ oneWay: e.currentTarget.checked || undefined })} /></Row>
          <p class="small muted">{fmt(plan, len)} · about {Math.max(1, Math.round(len / 1000 / 0.8 / 60))} min walking</p>
        </>
      );
    }
    case 'text': return (
      <>
        <h4>Text</h4>
        <Row label="Text"><input value={it.text} onInput={(e) => set({ text: e.currentTarget.value })} /></Row>
        <Row label="Size"><Len plan={plan} value={it.size} min={50} onChange={(v) => set({ size: v })} /></Row>
        <Row label="Angle °"><Num value={it.rot} step={15} onChange={(v) => set({ rot: v })} /></Row>
      </>
    );
    case 'dim': return <><h4>Dimension</h4><p class="small muted">{fmt(plan, dist(it.a, it.b))}. Drag its ends to measure something else.</p><Row label="Offset"><Len plan={plan} value={it.offset} onChange={(v) => set({ offset: v })} /></Row></>;
    case 'symbol': return (
      <>
        <h4>Symbol</h4>
        <Row label="Symbol"><Select value={it.symbol} options={SYMBOLS.map((s) => [s.symbol, s.label] as [PlanSymbol, string])} onChange={(v) => set({ symbol: v })} /></Row>
        <Row label="Size"><Len plan={plan} value={it.size} min={200} onChange={(v) => set({ size: v })} /></Row>
      </>
    );
  }
}

function PlanSettings(p: { plan: FloorPlan }) {
  const { plan } = p;
  const set = (fn: (d: FloorPlan) => void, co = 'pl-settings') => change<FloorPlan>(fn, co);
  const c = plan.checks;
  return (
    <>
      <h4>Plan</h4>
      <Row label="Units"><Select value={plan.unit} options={[['m', 'metres'], ['ft', 'feet']]} onChange={(v) => set((d) => void (d.unit = v))} /></Row>
      <Row label="Hall width"><Len plan={plan} value={plan.hall.w} min={1000} onChange={(v) => set((d) => void (d.hall.w = v))} /></Row>
      <Row label="Hall depth"><Len plan={plan} value={plan.hall.d} min={1000} onChange={(v) => set((d) => void (d.hall.d = v))} /></Row>
      <Row label="Grid"><Len plan={plan} value={plan.grid} min={0} onChange={(v) => set((d) => void (d.grid = v))} /></Row>
      <Row label="Snap to grid"><input type="checkbox" checked={plan.snap} onChange={(e) => set((d) => void (d.snap = e.currentTarget.checked))} /></Row>
      <h4>Checks</h4>
      <Row label="Aisles at least"><Len plan={plan} value={c.aisle} onChange={(v) => set((d) => void (d.checks.aisle = v))} /></Row>
      <Row label="Turning circle"><Len plan={plan} value={c.turning} onChange={(v) => set((d) => void (d.checks.turning = v))} /></Row>
      <Row label="Walk to an exit at most"><Len plan={plan} value={c.exitTravel} onChange={(v) => set((d) => void (d.checks.exitTravel = v))} /></Row>
      <Row label="m² per person"><Num value={c.areaPerPerson} step={0.1} min={0.3} onChange={(v) => set((d) => void (d.checks.areaPerPerson = v))} /></Row>
      <Row label="Exit mm per person"><Num value={c.exitWidthPerPerson} step={0.5} min={1} onChange={(v) => set((d) => void (d.checks.exitWidthPerPerson = v))} /></Row>
      <Row label="Services within"><Len plan={plan} value={c.serviceReach} onChange={(v) => set((d) => void (d.checks.serviceReach = v))} /></Row>
      <h4>Booth prices</h4>
      <Row label="Currency"><input value={plan.pricing?.currency ?? ''} placeholder="₹" onInput={(e) => set((d) => void (d.pricing = { currency: e.currentTarget.value, perM2: d.pricing?.perM2 ?? 0, premium: d.pricing?.premium ?? 0 }))} /></Row>
      <Row label="Per m²"><Num value={plan.pricing?.perM2 ?? 0} min={0} onChange={(v) => set((d) => void (d.pricing = { currency: d.pricing?.currency ?? '', perM2: v, premium: d.pricing?.premium ?? 0 }))} /></Row>
      <Row label="Each extra open side +%"><Num value={plan.pricing?.premium ?? 0} min={0} onChange={(v) => set((d) => void (d.pricing = { currency: d.pricing?.currency ?? '', perM2: d.pricing?.perM2 ?? 0, premium: v }))} /></Row>
      <h4>Sheet</h4>
      {(['title', 'venue', 'date', 'drawnBy'] as const).map((k) => <Row key={k} label={{ title: 'Title', venue: 'Venue', date: 'Date', drawnBy: 'Drawn by' }[k]}><input value={plan.sheet?.[k] ?? ''} onInput={(e) => set((d) => void (d.sheet = { title: d.name, venue: '', date: '', drawnBy: '', ...d.sheet, [k]: e.currentTarget.value }))} /></Row>)}
      {plan.underlay && (
        <>
          <h4>Underlay</h4>
          <Row label="Opacity"><input type="range" min={0.05} max={1} step={0.05} value={plan.underlay.opacity} onInput={(e) => set((d) => void (d.underlay!.opacity = Number(e.currentTarget.value)))} /></Row>
          <Row label="mm per unit" hint="Its scale: millimetres of the hall per unit of the drawing or pixel of the picture"><Num value={plan.underlay.scale} step={0.1} min={0.0001} onChange={(v) => set((d) => void (d.underlay!.scale = v))} /></Row>
          <Row label="Left"><Len plan={plan} value={plan.underlay.x} onChange={(v) => set((d) => void (d.underlay!.x = v))} /></Row>
          <Row label="Top"><Len plan={plan} value={plan.underlay.y} onChange={(v) => set((d) => void (d.underlay!.y = v))} /></Row>
          <Row label="Angle °"><Num value={plan.underlay.rot} step={1} onChange={(v) => set((d) => void (d.underlay!.rot = v))} /></Row>
          <button class="small" onClick={calibrateUnderlay}>Set its scale from two points…</button>{' '}
          <button class="small ghost" onClick={() => set((d) => void delete d.underlay)}>Remove</button>
        </>
      )}
    </>
  );
}

function SidePanel(p: { plan: FloorPlan }) {
  const { plan } = p;
  const res = checks.value;
  const booths = plan.items.filter((i): i is Extract<PlanItem, { type: 'booth' }> => i.type === 'booth').sort((a, b) => a.number.localeCompare(b.number, undefined, { numeric: true }));
  const show = (id: string, at: XY) => { sel.value = [id]; focus.value = { at, n: Date.now() }; };
  const tabs: [typeof side.value, string][] = [['catalogue', 'Catalogue'], ['booths', `Booths ${booths.length}`], ['exhibitors', `Exhibitors ${plan.exhibitors.length}`], ['checks', `Checks ${res?.issues.length ?? ''}`], ['figures', 'Figures']];
  return (
    <div class="pl-side">
      <div class="pl-tabs">{tabs.map(([k, l]) => <button key={k} class={side.value === k ? 'on' : ''} onClick={() => (side.value = k)}>{l}</button>)}</div>
      <div class="pl-sidebody">
        {side.value === 'catalogue' && (
          <>
            <p class="small muted">Pick an exhibit type, then click on the plan to place it. Each knows its footprint, the space it needs, its visitors and services.</p>
            {CATALOGUE.map((c) => (
              <div key={c.id} class={`pl-cat ${tool.value === 'exhibit' && catalogueItem.value.id === c.id ? 'on' : ''}`} onClick={() => { catalogueItem.value = c; tool.value = 'exhibit'; }}>
                <b>{c.name}</b>
                <span class="small muted">{fmt(plan, c.w)} × {fmt(plan, c.d)} · {c.visitors} at once · {c.minutes} min{c.services.length ? ` · ${c.services.join(', ')}` : ''}</span>
                {c.notes && <span class="small pl-note">{c.notes}</span>}
              </div>
            ))}
          </>
        )}
        {side.value === 'booths' && (
          <>
            <div class="pl-actions"><button class="small" onClick={() => (tool.value = 'rows')}>▦ Booth rows</button><button class="small ghost" onClick={() => void saveFile(`${plan.name}-booths.csv`, new Blob([boothsCsv(plan)], { type: 'text/csv' }), [{ name: 'CSV', ext: ['csv'] }], 'Export')}>Booth list (CSV)</button></div>
            <table class="pl-table">
              <thead><tr><th>No.</th><th>Size</th><th>Type</th><th>Status</th><th>Exhibitor</th></tr></thead>
              <tbody>
                {booths.map((b) => (
                  <tr key={b.id} class={sel.value.includes(b.id) ? 'on' : ''} onClick={() => show(b.id, centroid(outlines(b)[0]))}>
                    <td>{b.number}</td><td>{+(b.w / 1000).toFixed(1)}×{+(b.d / 1000).toFixed(1)}</td><td>{openSides(plan, b).kind}</td>
                    <td><Select value={b.status} options={BOOTH_STATUS.map((x) => [x.status, x.label] as [BoothStatus, string])} onChange={(v) => setItem(b.id, { status: v })} /></td>
                    <td><Select value={b.exhibitor ?? ''} options={[['', '—'], ...plan.exhibitors.map((x) => [x.id, x.name] as [string, string])]} onChange={(v) => setItem(b.id, { exhibitor: v || undefined, status: v && b.status === 'free' ? 'reserved' : b.status } as Partial<PlanItem>)} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!booths.length && <p class="small muted">Draw booths with the Booth tool (drag a rectangle) or place rows of them.</p>}
          </>
        )}
        {side.value === 'exhibitors' && <ExhibitorsPanel plan={plan} />}
        {side.value === 'checks' && (
          <>
            {!res ? <p class="muted small">Checking…</p> : !res.issues.length ? <p class="pl-ok">All checks pass.</p> : null}
            {res?.issues.map((is, i) => (
              <div key={i} class={`pl-issue ${is.level}`} onClick={() => { sel.value = is.items; focus.value = { at: is.at, n: Date.now() }; }}>
                <span class="pl-num">{i + 1}</span><span>{is.text}</span>
              </div>
            ))}
          </>
        )}
        {side.value === 'figures' && res && <Figures plan={plan} res={res} />}
      </div>
    </div>
  );
}

function Figures(p: { plan: FloorPlan; res: CheckResult }) {
  const s = p.res.stats, cur = p.plan.pricing?.currency ?? '';
  return (
    <table class="pl-table figures">
      <tbody>
        <tr><td>Hall</td><td>{s.hallArea.toFixed(0)} m²</td></tr>
        <tr><td>Booths</td><td>{s.booths} · {s.boothArea.toFixed(0)} m² ({s.hallArea ? Math.round((100 * s.boothArea) / s.hallArea) : 0}% of the hall)</td></tr>
        {BOOTH_STATUS.map((b) => <tr key={b.status}><td><span class="pl-dot" style={{ background: b.color }} /> {b.label}</td><td>{s.byStatus[b.status].count} · {s.byStatus[b.status].area.toFixed(0)} m²{s.byStatus[b.status].price ? ` · ${cur}${s.byStatus[b.status].price.toLocaleString()}` : ''}</td></tr>)}
        {s.revenue !== null && <tr><td>Booked</td><td>{cur}{s.revenue.toLocaleString()}</td></tr>}
        <tr><td>Exhibits</td><td>{s.exhibits} · {s.exhibitArea.toFixed(0)} m² · {s.visitorsAtOnce} visitors at once</td></tr>
        <tr><td>Floor holds</td><td>{s.capacity} people ({p.plan.checks.areaPerPerson} m² each)</td></tr>
        <tr><td>Exits</td><td>{s.exits} · let out about {s.exitCapacity} people</td></tr>
        <tr><td>Longest walk to an exit</td><td>{fmt(p.plan, s.longestWalkToExit)}</td></tr>
      </tbody>
    </table>
  );
}

function ExhibitorsPanel(p: { plan: FloorPlan }) {
  const { plan } = p;
  const [open, setOpen] = useState<string | null>(null);
  const set = (id: string, patch: Partial<Exhibitor>) => change<FloorPlan>((d) => { const e = d.exhibitors.find((x) => x.id === id); if (e) Object.assign(e, patch); }, `ex-${id}`);
  const add = async () => {
    const name = await promptBox('New exhibitor', '', 'Name of the school, club, organisation or person');
    if (!name) return;
    const e: Exhibitor = { id: newId('EX'), name: name.trim() };
    change<FloorPlan>((d) => void d.exhibitors.push(e));
    setOpen(e.id);
  };
  const importCsv = async () => {
    const [f] = await new Promise<File[]>((res) => { const i = document.createElement('input'); i.type = 'file'; i.accept = '.csv,.tsv,.txt'; i.onchange = () => res([...(i.files ?? [])]); i.click(); });
    if (!f) return;
    const list = exhibitorsFromCsv(await f.text());
    change<FloorPlan>((d) => void d.exhibitors.push(...list.filter((x) => !d.exhibitors.some((y) => y.name === x.name)).map((x) => ({ id: newId('EX'), ...x }))));
    toast(`${list.length} exhibitors read`, 'ok');
  };
  const exportCsv = () => {
    const esc = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
    const rows = [['Name', 'Category', 'Contact', 'Email', 'Phone', 'Area wanted (m²)', 'Booths', 'Notes'], ...plan.exhibitors.map((e) => [e.name, e.category ?? '', e.contact ?? '', e.email ?? '', e.phone ?? '', e.wants !== undefined ? String(e.wants) : '', plan.items.filter((b) => b.type === 'booth' && b.exhibitor === e.id).map((b) => (b as { number: string }).number).join(' '), e.notes ?? ''])];
    void saveFile(`${plan.name}-exhibitors.csv`, new Blob([rows.map((r) => r.map(esc).join(',')).join('\n') + '\n'], { type: 'text/csv' }), [{ name: 'CSV', ext: ['csv'] }], 'Export');
  };
  const selBooth = plan.items.find((i) => sel.value.includes(i.id) && i.type === 'booth') as Extract<PlanItem, { type: 'booth' }> | undefined;
  return (
    <>
      <div class="pl-actions"><button class="small" onClick={add}>＋ Exhibitor</button><button class="small ghost" onClick={importCsv}>Import CSV</button><button class="small ghost" onClick={exportCsv}>Export CSV</button></div>
      {plan.exhibitors.map((e) => {
        const bs = plan.items.filter((b) => b.type === 'booth' && b.exhibitor === e.id) as Extract<PlanItem, { type: 'booth' }>[];
        const area = bs.reduce((a, b) => a + boothArea(b), 0);
        return (
          <div key={e.id} class="pl-exh">
            <div class="pl-exh-head" onClick={() => setOpen(open === e.id ? null : e.id)}>
              <b>{e.name}</b>
              <span class="small muted">{e.category ?? ''} {bs.length ? `· booth ${bs.map((b) => b.number).join(', ')}` : '· no booth'}{e.wants ? ` · ${area.toFixed(0)}/${e.wants} m²` : ''}</span>
            </div>
            {open === e.id && (
              <div class="pl-exh-body">
                {(['name', 'category', 'contact', 'email', 'phone', 'notes'] as const).map((k) => <Row key={k} label={k[0].toUpperCase() + k.slice(1)}><input value={e[k] ?? ''} onInput={(ev) => set(e.id, { [k]: ev.currentTarget.value || (k === 'name' ? e.name : undefined) })} /></Row>)}
                <Row label="Area wanted m²"><input type="number" value={e.wants ?? ''} onInput={(ev) => set(e.id, { wants: ev.currentTarget.value === '' ? undefined : Number(ev.currentTarget.value) })} /></Row>
                {selBooth && <button class="small" onClick={() => setItem(selBooth.id, { exhibitor: e.id, status: selBooth.status === 'free' ? 'reserved' : selBooth.status } as Partial<PlanItem>)}>Give booth {selBooth.number}</button>}{' '}
                <button class="small ghost danger" onClick={async () => { if (await confirmBox(`Remove ${e.name}?`, 'Their booths become free.', 'Remove', true)) change<FloorPlan>((d) => { d.exhibitors = d.exhibitors.filter((x) => x.id !== e.id); for (const b of d.items) if (b.type === 'booth' && b.exhibitor === e.id) { delete b.exhibitor; b.status = 'free'; } }); }}>Remove</button>
              </div>
            )}
          </div>
        );
      })}
      {!plan.exhibitors.length && <p class="small muted">Add exhibitors one by one or import a spreadsheet (CSV with a header row: name, category, contact, email, phone, area).</p>}
    </>
  );
}

function RowsDialog(p: { plan: FloorPlan }) {
  const [o, setO] = useState({ rows: 4, cols: 6, w: 3000, d: 3000, aisle: 3000, backToBack: true, first: 1, prefix: '' });
  const at = rowsAt.value;
  const make = () => {
    const used = new Set(p.plan.items.filter((i) => i.type === 'booth').map((i) => (i as { number: string }).number));
    let first = o.first;
    while (used.has(`${o.prefix}${first}`)) first++;
    addItems(boothRows({ at, ...o, first }));
    rowsDialog.value = false;
    tool.value = 'select';
  };
  const num = (k: keyof typeof o, label: string, isLen = false) => (
    <Row label={label}>{isLen ? <Len plan={p.plan} value={o[k] as number} onChange={(v) => setO({ ...o, [k]: v })} /> : <Num value={o[k] as number} min={1} onChange={(v) => setO({ ...o, [k]: Math.round(v) })} />}</Row>
  );
  return (
    <div class="pl-modal" onClick={(e) => e.target === e.currentTarget && (rowsDialog.value = false)}>
      <div class="pl-dialog">
        <h3>Booth rows</h3>
        <p class="small muted">From {fmt(p.plan, at[0])}, {fmt(p.plan, at[1])}: rows going down, booths along each row.</p>
        {num('rows', 'Rows')}{num('cols', 'Booths in a row')}{num('w', 'Booth width', true)}{num('d', 'Booth depth', true)}{num('aisle', 'Aisle', true)}
        <Row label="Back to back" hint="Rows in pairs, backs touching, aisles between the pairs"><input type="checkbox" checked={o.backToBack} onChange={(e) => setO({ ...o, backToBack: e.currentTarget.checked })} /></Row>
        {num('first', 'First number')}
        <Row label="Prefix"><input value={o.prefix} onInput={(e) => setO({ ...o, prefix: e.currentTarget.value })} /></Row>
        <div class="pl-actions"><button class="primary" onClick={make}>Place {o.rows * o.cols} booths</button><button class="ghost" onClick={() => (rowsDialog.value = false)}>Cancel</button></div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- import, calibration, export

async function importUnderlay() {
  const p = floorPlan.value;
  if (!p) return;
  const [f] = await new Promise<File[]>((res) => { const i = document.createElement('input'); i.type = 'file'; i.accept = 'image/*,.dxf'; i.onchange = () => res([...(i.files ?? [])]); i.click(); });
  if (!f) return;
  try {
    const [a] = await importFiles([f]);
    if (!a) return;
    const isDxf = /\.dxf$/i.test(f.name);
    let scale = 1;
    if (!isDxf) {
      // A picture: fit its width to the hall.
      const img = await loadImage(assetUrl(a));
      scale = p.hall.w / (img.naturalWidth || 1);
    }
    change<FloorPlan>((d) => void (d.underlay = { asset: a.id, kind: isDxf ? 'dxf' : 'image', x: 0, y: 0, scale, rot: 0, opacity: 0.5 }));
    toast(isDxf ? 'DXF under the plan (1 unit = 1 mm; change its scale in the plan settings)' : 'Picture under the plan: set its scale from two points you know', 'ok');
  } catch (e) {
    errorToast(e);
  }
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('The picture cannot be read')); i.src = url; });
}

/** Two clicks on the underlay and their real distance set its scale. */
async function calibrateUnderlay() {
  const c = canvasRef, p = floorPlan.value;
  if (!c || !p?.underlay) return;
  toast('Click two points on the underlay whose distance you know', 'info');
  const pts: XY[] = [];
  await new Promise<void>((res) => {
    const h = (e: PointerEvent) => {
      pts.push(c.toWorld(e));
      if (pts.length === 2) { c.c.removeEventListener('pointerdown', h, true); res(); }
      e.stopPropagation();
    };
    c.c.addEventListener('pointerdown', h, true);
  });
  const real = await promptBox('Distance between them', '10', `In ${p.unit === 'ft' ? 'feet' : 'metres'}`);
  const v = parseFloat(real ?? '');
  if (!(v > 0)) return;
  const k = (v * (p.unit === 'ft' ? 304.8 : 1000)) / (dist(pts[0], pts[1]) || 1);
  change<FloorPlan>((d) => { const u = d.underlay!; u.scale *= k; u.x = pts[0][0] - (pts[0][0] - u.x) * k; u.y = pts[0][1] - (pts[0][1] - u.y) * k; });
}

/** Walls from the lines of the DXF underlay (on one layer, or all). */
async function wallsFromDxf() {
  const p = floorPlan.value, u = p?.underlay;
  const lines = underlayLines.value;
  if (!p || !u || u.kind !== 'dxf' || !lines) return;
  const t = await promptBox('Walls from the drawing', '200', 'Wall thickness in mm (every line of the drawing becomes a wall)');
  const thick = parseFloat(t ?? '');
  if (!(thick > 0)) return;
  const walls: PlanItem[] = lines.lines.map(([a, b]) => ({ id: newId('W'), type: 'wall', thick, height: 4000, pts: [rotate([u.x + a[0] * u.scale, u.y + a[1] * u.scale], [u.x, u.y], u.rot), rotate([u.x + b[0] * u.scale, u.y + b[1] * u.scale], [u.x, u.y], u.rot)] }));
  addItems(walls, false);
  toast(`${walls.length} walls`, 'ok');
}

function putOnScreen() {
  const p = floorPlan.value, ex = doc.value;
  if (!p || !ex) return;
  const scene = ex.scenes.find((s) => s.id === sceneId.value) ?? ex.scenes[0];
  if (!scene) { toast('Make a scene first (Screens)', 'warn'); return; }
  const l = makeLayer('floorplan', 0, 0);
  Object.assign(l, { name: p.name, w: scene.width, h: scene.height, x: 0, y: 0 });
  l.props.plan = p.id;
  update((x) => void x.scenes.find((s) => s.id === scene.id)?.layers.push(l));
  toast(`A floor plan finder added to the scene “${scene.name}”`, 'ok');
}

// ---------------------------------------------------------------- the editor

export function PlanEditor() {
  const plan = floorPlan.value!;
  const ref = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<'' | 'export' | 'import'>('');
  useEffect(() => {
    const c = new PlanCanvas(ref.current!);
    canvasRef = c;
    const ro = new ResizeObserver(() => c.resize());
    ro.observe(ref.current!);
    c.resize();
    c.fit();
    const stops = [
      effect(() => { void floorPlan.value; void sel.value; void checks.value; void routes.value; void showClearance.value; void showTravel.value; void showGrid.value; void showIssues.value; void underlayImage.value; void underlayLines.value; void tool.value; c.draw(); }),
      effect(() => { const f = focus.value; if (f) c.centreOn(f.at); }),
    ];
    const key = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest?.('input,textarea,select,.pl-modal')) return;
      if (e.key === ' ') { c.space = true; return; }
      if (e.key === 'Escape') { if (c.draft.length) c.cancel(); else if (tool.value !== 'select') tool.value = 'select'; else sel.value = []; e.preventDefault(); return; }
      if (e.key === 'Enter') { c.finish(); e.preventDefault(); return; }
      if ((e.key === 'Delete' || e.key === 'Backspace') && sel.value.length) { deleteSelected(); e.preventDefault(); return; }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd') { duplicateSelected(); e.preventDefault(); return; }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const p = floorPlan.value;
      const nudge: Record<string, XY> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
      if (nudge[e.key] && sel.value.length && p) {
        const step = (e.shiftKey ? 10 : 1) * (p.grid || 100), [dx, dy] = nudge[e.key];
        const ids = new Set(sel.value);
        change<FloorPlan>((d) => void (d.items = d.items.map((i) => (ids.has(i.id) ? moveItem(i, dx * step, dy * step) : i))), 'pl-nudge');
        e.preventDefault();
        return;
      }
      if (e.key.toLowerCase() === 'r' && sel.value.length) { rotateSelected(); e.preventDefault(); return; }
      if (e.key.toLowerCase() === 'f') { c.fit(); e.preventDefault(); return; }
      const t = TOOLS.find((x) => x[3] && x[3].toLowerCase() === e.key.toLowerCase());
      if (t) { c.cancel(); tool.value = t[0]; e.preventDefault(); }
    };
    const keyUp = (e: KeyboardEvent) => { if (e.key === ' ') c.space = false; };
    addEventListener('keydown', key);
    addEventListener('keyup', keyUp);
    (window as any).__planView = c;
    return () => { stops.forEach((s) => s()); ro.disconnect(); removeEventListener('keydown', key); removeEventListener('keyup', keyUp); canvasRef = null; };
  }, []);
  // Checks and routes, a moment after each change.
  useEffect(() => {
    const t = setTimeout(() => {
      const p = floorPlan.value;
      if (!p) return;
      try {
        checks.value = runChecks(p);
        const paths = p.items.filter((i): i is Extract<PlanItem, { type: 'path' }> => i.type === 'path' && !!i.route);
        if (paths.length) {
          const g = buildGrid(p, Math.max(150, checks.value.grid.cell));
          const out = new Map<string, XY[]>();
          for (const it of paths) {
            const pts: XY[] = [];
            for (let i = 1; i < it.pts.length; i++) {
              const r = route(g, it.pts[i - 1], it.pts[i]) ?? [it.pts[i - 1], it.pts[i]];
              pts.push(...(i > 1 ? r.slice(1) : r));
            }
            out.set(it.id, pts);
          }
          routes.value = out;
        } else routes.value = new Map();
      } catch (e) {
        console.warn('planner checks', e);
      }
    }, 250);
    return () => clearTimeout(t);
  }, [plan]);
  // The underlay: the picture, or the DXF's lines.
  useEffect(() => {
    const u = plan.underlay;
    const a = u ? doc.value?.assets[u.asset] : null;
    if (!u || !a) return;
    if (u.kind === 'image' && underlayImage.value?.asset !== u.asset) void loadImage(assetUrl(a)).then((img) => (underlayImage.value = { asset: u.asset, img })).catch(() => {});
    if (u.kind === 'dxf' && underlayLines.value?.asset !== u.asset) {
      void fetch(assetUrl(a)).then((r) => r.text()).then((text) => {
        const { entities } = fromDxf(text);
        // DXF is y up: turn it over (y down) so the drawing reads the right way round.
        const lines: [XY, XY][] = [];
        const flip = (q: XY): XY => [q[0], -q[1]];
        for (const e of entities) for (const sg of segments(e)) {
          if (sg.k === 'line') { lines.push([flip(sg.a), flip(sg.b)]); continue; }
          // Arcs as short lines (every 10° at most).
          const sweep = ((((sg.a1 - sg.a0) % 360) + 360) % 360) || 360, n = Math.max(2, Math.ceil(sweep / 10));
          for (let i = 0; i < n; i++) {
            const t0 = ((sg.a0 + (sweep * i) / n) * Math.PI) / 180, t1 = ((sg.a0 + (sweep * (i + 1)) / n) * Math.PI) / 180;
            lines.push([flip([sg.c[0] + sg.r * Math.cos(t0), sg.c[1] + sg.r * Math.sin(t0)]), flip([sg.c[0] + sg.r * Math.cos(t1), sg.c[1] + sg.r * Math.sin(t1)])]);
          }
        }
        underlayLines.value = { asset: u.asset, lines };
      }).catch((e) => errorToast(e));
    }
  }, [plan.underlay?.asset]);
  const selected = plan.items.filter((i) => sel.value.includes(i.id));
  const res = checks.value;
  const errors = res?.issues.filter((i) => i.level === 'error').length ?? 0, warns = res?.issues.filter((i) => i.level === 'warn').length ?? 0;
  return (
    <div class="pl-editor">
      <div class="pl-toolbar">
        {TOOLS.map(([t, icon, label, k]) => <button key={t} class={`pl-tool ${tool.value === t ? 'on' : ''}`} title={`${label}${k ? ` (${k})` : ''}`} data-tool={label} onClick={() => { canvasRef?.cancel(); tool.value = t; if (t === 'exhibit') side.value = 'catalogue'; }}><span class="pl-ico">{icon}</span><span>{label}</span></button>)}
        {tool.value === 'service' && <Select value={serviceKind.value} options={SERVICES.map((s) => [s.kind, s.label] as [ServiceKind, string])} onChange={(v) => (serviceKind.value = v)} />}
        {tool.value === 'symbol' && <Select value={symbolKind.value} options={SYMBOLS.map((s) => [s.symbol, s.label] as [PlanSymbol, string])} onChange={(v) => (symbolKind.value = v)} />}
        <span class="grow" />
        <label class="pl-toggle"><input type="checkbox" checked={showClearance.value} onChange={(e) => (showClearance.value = e.currentTarget.checked)} />Clearances</label>
        <label class="pl-toggle"><input type="checkbox" checked={showTravel.value} onChange={(e) => (showTravel.value = e.currentTarget.checked)} />Walk to exits</label>
        <label class="pl-toggle"><input type="checkbox" checked={showIssues.value} onChange={(e) => (showIssues.value = e.currentTarget.checked)} />Issues</label>
        <button class={`small pl-checkbtn ${errors ? 'bad' : warns ? 'warn' : 'ok'}`} onClick={() => (side.value = 'checks')} title="Checks">{res ? (errors || warns ? `⚠ ${errors + warns}` : '✓ Checks') : '…'}</button>
        <button class="small" onClick={() => openWalk(plan, routes.value)} title="Walk through the hall in 3D">3D walk</button>
        <div class="pl-menu">
          <button class="small" onClick={() => setMenu(menu === 'import' ? '' : 'import')}>Import ▾</button>
          {menu === 'import' && <div class="pl-drop" onClick={() => setMenu('')}>
            <button onClick={importUnderlay}>Underlay: picture or DXF…</button>
            <button disabled={plan.underlay?.kind !== 'dxf'} onClick={wallsFromDxf}>Walls from the DXF underlay</button>
          </div>}
        </div>
        <div class="pl-menu">
          <button class="small" onClick={() => setMenu(menu === 'export' ? '' : 'export')}>Export ▾</button>
          {menu === 'export' && <div class="pl-drop" onClick={() => setMenu('')}>
            <button onClick={() => void exportPlan(plan, 'pdf', checks.value, routes.value)}>PDF (plan, booth list, exhibitors)</button>
            <button onClick={() => void exportPlan(plan, 'svg', checks.value, routes.value)}>SVG</button>
            <button onClick={() => void saveFile(`${plan.name}-booths.csv`, new Blob([boothsCsv(plan)], { type: 'text/csv' }), [{ name: 'CSV', ext: ['csv'] }], 'Export')}>Booth list (CSV)</button>
            <button onClick={() => openWalk(plan, routes.value, true)}>3D model to the exhibit (GLB)</button>
            <button onClick={putOnScreen}>Put on a screen (stand finder)</button>
          </div>}
        </div>
      </div>
      <div class="pl-main">
        <SidePanel plan={plan} />
        <div class="pl-centre">
          <div class="pl-view" ref={ref} />
          <div class="pl-status">{status.value}<span class="grow" /><span class="muted">{toolHint(tool.value)}</span></div>
        </div>
        <div class="pl-props">
          {selected.length === 1 ? <ItemProps plan={plan} it={selected[0]} /> : selected.length > 1 ? (
            <>
              <h4>{selected.length} selected</h4>
              <div class="pl-actions"><button class="small" onClick={() => rotateSelected()}>Turn 90° (R)</button><button class="small" onClick={duplicateSelected}>Duplicate</button><button class="small danger" onClick={deleteSelected}>Delete</button></div>
              {selected.every((i) => i.type === 'booth') && <Row label="Status"><Select value={(selected[0] as { status: BoothStatus }).status} options={BOOTH_STATUS.map((x) => [x.status, x.label] as [BoothStatus, string])} onChange={(v) => change<FloorPlan>((d) => { for (const b of d.items) if (sel.value.includes(b.id) && b.type === 'booth') b.status = v; })} /></Row>}
            </>
          ) : <PlanSettings plan={plan} />}
        </div>
      </div>
      {rowsDialog.value && <RowsDialog plan={plan} />}
    </div>
  );
}

function toolHint(t: Tool): string {
  switch (t) {
    case 'select': return 'Click to pick (Shift adds), drag to move or to select in a box; R turns, Ctrl+D duplicates, arrows nudge; right-drag or Space-drag pans';
    case 'wall': case 'zone': return 'Click point after point (Shift: straight); click the first point or double-click to finish; Esc cancels';
    case 'path': return 'Click the stops of the path; double-click or Enter to finish';
    case 'booth': return 'Drag a rectangle';
    case 'rows': return 'Click where the first row starts';
    case 'door': return 'Click on a wall';
    case 'dim': return 'Click two points, then where the dimension line goes';
    case 'exhibit': return 'Click to place the exhibit chosen in the catalogue';
    default: return 'Click to place';
  }
}

export { inPoly };
