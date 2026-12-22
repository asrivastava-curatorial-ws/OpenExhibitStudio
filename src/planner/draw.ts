// Drawing floor plans, diagrams and Gantt charts onto a 2D canvas (the editors, kiosks) or a recorder (PDF, SVG).
// Coordinates are the document's (mm for plans, px for diagrams); `k` is output units per document unit, so line
// widths and marks stay the same size on screen at any zoom. Text goes through the look, so print can use outlines.

import type { FloorPlan, PlanItem, XY, Diagram, DNode, DEdge, Schedule } from '../shared/planner';
import { BOOTH_STATUS, SERVICES, SYMBOLS, THEMES } from '../shared/planner';
import { outlines, clearanceZone, frontZone, centroid, wallSegments, rotate, dist } from './geom';
import { centreOf, type Grid } from './grid';
import type { Issue } from './checks';
import { edgeRoute, routeMiddle } from './diagram';
import { plan as planSchedule, groupDone, outline as scheduleOutline, parseDate, fmtDate } from './gantt';

type G = CanvasRenderingContext2D;

export interface TextOpts { align?: 'left' | 'center' | 'right'; baseline?: 'top' | 'middle' | 'alphabetic'; weight?: number; color: string }
export interface Look {
  /** Output units per document unit. */
  k: number;
  print?: boolean;
  /** Draws one line of text (size in document units) and measures it. */
  text: (g: G, s: string, x: number, y: number, size: number, o: TextOpts) => void;
  measure: (s: string, size: number, weight?: number) => number;
  selected?: Set<string>;
  hover?: string | null;
}

export interface PlanLook extends Look {
  issues?: Issue[];
  showClearance?: boolean;
  showGrid?: boolean;
  travel?: { grid: Grid; field: Float64Array; limit: number } | null;
  routes?: Map<string, XY[]>;
  underlay?: { image?: CanvasImageSource | null; lines?: [XY, XY][] | null };
  /** Booth numbers or exhibit names to pick out (kiosk searches); the rest fade. */
  highlight?: Set<string> | null;
  dark?: boolean;
}

const SEL = '#1f6feb';

/** Lines of text that fit a width (words kept whole where they can be). */
export function wrapText(look: Look, s: string, size: number, width: number, weight?: number): string[] {
  const out: string[] = [];
  for (const para of s.split('\n')) {
    let line = '';
    for (const w of para.split(/\s+/).filter(Boolean)) {
      const t = line ? `${line} ${w}` : w;
      if (look.measure(t, size, weight) <= width || !line) line = t;
      else { out.push(line); line = w; }
    }
    out.push(line);
  }
  return out;
}

function poly(g: G, pts: XY[], close = true) {
  g.beginPath();
  pts.forEach((p, i) => (i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1])));
  if (close) g.closePath();
}

function arrowHead(g: G, tip: XY, from: XY, size: number) {
  const a = Math.atan2(tip[1] - from[1], tip[0] - from[0]);
  g.beginPath();
  g.moveTo(tip[0], tip[1]);
  g.lineTo(tip[0] - size * Math.cos(a - 0.45), tip[1] - size * Math.sin(a - 0.45));
  g.lineTo(tip[0] - size * Math.cos(a + 0.45), tip[1] - size * Math.sin(a + 0.45));
  g.closePath();
  g.fill();
}

const fmtLen = (plan: FloorPlan, mm: number) => (plan.unit === 'ft' ? `${(mm / 304.8).toFixed(1)} ft` : `${+(mm / 1000).toFixed(2)} m`);

// ---------------------------------------------------------------- floor plans

export function drawPlan(g: G, plan: FloorPlan, L: PlanLook) {
  const px = (n: number) => n / L.k;
  const ink = L.print ? '#000000' : L.dark ? '#e6edf3' : '#24292f';
  const paper = L.dark ? '#161b22' : '#ffffff';
  const sel = L.selected ?? new Set<string>();
  const faded = (it: PlanItem) => !!L.highlight && !(it.type === 'booth' ? L.highlight.has(it.number) || (it.exhibitor && L.highlight.has(it.exhibitor)) : it.type === 'exhibit' ? L.highlight.has(it.name) || L.highlight.has(it.id) : true);
  g.save();
  g.lineJoin = 'round';
  g.lineCap = 'round';
  // The hall's floor.
  g.fillStyle = paper;
  g.fillRect(0, 0, plan.hall.w, plan.hall.d);
  if (L.underlay?.image && plan.underlay) {
    const u = plan.underlay;
    g.save();
    g.globalAlpha = u.opacity;
    g.translate(u.x, u.y);
    g.rotate((u.rot * Math.PI) / 180);
    g.scale(u.scale, u.scale);
    g.drawImage(L.underlay.image, 0, 0);
    g.restore();
  }
  if (L.underlay?.lines?.length && plan.underlay) {
    const u = plan.underlay;
    g.save();
    g.globalAlpha = u.opacity;
    g.strokeStyle = L.dark ? '#768390' : '#8c959f';
    g.lineWidth = px(1);
    g.beginPath();
    for (const [a, b] of L.underlay.lines) {
      const p = rotate([u.x + a[0] * u.scale, u.y + a[1] * u.scale], [u.x, u.y], u.rot), q = rotate([u.x + b[0] * u.scale, u.y + b[1] * u.scale], [u.x, u.y], u.rot);
      g.moveTo(p[0], p[1]);
      g.lineTo(q[0], q[1]);
    }
    g.stroke();
    g.restore();
  }
  if (L.showGrid && plan.grid > 0 && !L.print && plan.grid * L.k > 6) {
    g.strokeStyle = L.dark ? 'rgba(230,237,243,0.06)' : 'rgba(36,41,47,0.07)';
    g.lineWidth = px(1);
    g.beginPath();
    for (let x = 0; x <= plan.hall.w; x += plan.grid) { g.moveTo(x, 0); g.lineTo(x, plan.hall.d); }
    for (let y = 0; y <= plan.hall.d; y += plan.grid) { g.moveTo(0, y); g.lineTo(plan.hall.w, y); }
    g.stroke();
  }
  const items = plan.items;
  // Zones.
  for (const it of items) {
    if (it.type !== 'zone' || it.pts.length < 3) continue;
    poly(g, it.pts);
    g.globalAlpha = 0.16;
    g.fillStyle = it.color;
    g.fill();
    g.globalAlpha = 1;
    g.setLineDash([px(6), px(4)]);
    g.strokeStyle = it.color;
    g.lineWidth = px(1.5);
    g.stroke();
    g.setLineDash([]);
    const c = centroid(it.pts);
    L.text(g, it.name, c[0], c[1], Math.min(900, Math.max(300, Math.sqrt(Math.abs(polyAreaSigned(it.pts))) * 0.06)), { align: 'center', baseline: 'middle', weight: 700, color: it.color });
  }
  // Walking distance to the exits.
  if (L.travel) {
    const { grid, field, limit } = L.travel;
    for (let c = 0; c < field.length; c++) {
      const v = field[c];
      if (grid.blocked[c] || !isFinite(v)) continue;
      const p = centreOf(grid, c);
      if (p[0] < 0 || p[1] < 0 || p[0] > plan.hall.w || p[1] > plan.hall.d) continue;
      const t = Math.min(1, v / limit);
      g.fillStyle = v > limit ? 'rgba(248,81,73,0.45)' : `rgba(${Math.round(63 + 147 * t)},${Math.round(185 - 30 * t)},${Math.round(80 - 40 * t)},0.22)`;
      g.fillRect(p[0] - grid.cell / 2, p[1] - grid.cell / 2, grid.cell, grid.cell);
    }
  }
  // Clearances and where visitors stand.
  if (L.showClearance !== false) {
    for (const it of items) {
      if (it.type !== 'exhibit' || faded(it)) continue;
      poly(g, frontZone(it));
      g.fillStyle = 'rgba(88,166,255,0.10)';
      g.fill();
      poly(g, clearanceZone(it));
      g.setLineDash([px(4), px(3)]);
      g.strokeStyle = L.print ? '#808080' : 'rgba(88,166,255,0.7)';
      g.lineWidth = px(1);
      g.stroke();
      g.setLineDash([]);
    }
  }
  // Booths.
  for (const it of items) {
    if (it.type !== 'booth') continue;
    const o = outlines(it)[0], st = BOOTH_STATUS.find((s) => s.status === it.status) ?? BOOTH_STATUS[0];
    g.globalAlpha = faded(it) ? 0.25 : 1;
    poly(g, o);
    g.fillStyle = L.print ? tint(st.color, 0.75) : tint(st.color, L.dark ? 0.55 : 0.7);
    g.fill();
    g.strokeStyle = ink;
    g.lineWidth = px(L.print ? 0.6 : 1.2);
    g.stroke();
    const c = centroid(o), s = Math.max(120, Math.min(700, Math.min(it.w, it.d) * 0.2));
    const ex = it.exhibitor ? plan.exhibitors.find((e) => e.id === it.exhibitor)?.name : '';
    L.text(g, it.number, c[0], ex ? c[1] - s * 0.35 : c[1], s, { align: 'center', baseline: 'middle', weight: 700, color: '#24292f' });
    if (ex) {
      const lines = wrapText(L, ex, s * 0.55, Math.min(it.w, it.d) * 0.9).slice(0, 3);
      lines.forEach((ln, i) => L.text(g, ln, c[0], c[1] + s * 0.45 + i * s * 0.62, s * 0.55, { align: 'center', baseline: 'middle', color: '#24292f' }));
    }
    g.globalAlpha = 1;
  }
  // Exhibits.
  for (const it of items) {
    if (it.type !== 'exhibit') continue;
    const o = outlines(it)[0];
    g.globalAlpha = faded(it) ? 0.25 : 1;
    poly(g, o);
    g.fillStyle = L.print ? '#d0d7de' : it.color ?? '#8957e5';
    g.fill();
    g.strokeStyle = ink;
    g.lineWidth = px(L.print ? 0.6 : 1.2);
    g.stroke();
    // Its front: a short bar on the +y side.
    if (!it.round) {
      const f = [rotate([it.at[0] - it.w / 2, it.at[1] + it.d / 2], it.at, it.rot), rotate([it.at[0] + it.w / 2, it.at[1] + it.d / 2], it.at, it.rot)];
      g.beginPath(); g.moveTo(f[0][0], f[0][1]); g.lineTo(f[1][0], f[1][1]);
      g.lineWidth = px(3);
      g.strokeStyle = L.print ? '#000' : '#f0f6fc';
      g.stroke();
    }
    const size = Math.max(140, Math.min(500, Math.min(it.w, it.d, 2400) * 0.28));
    const lines = wrapText(L, it.name, size, Math.max(it.w, 1500) * 0.95).slice(0, 2);
    const col = L.print ? '#000' : '#ffffff';
    lines.forEach((ln, i) => L.text(g, ln, it.at[0], it.at[1] + (i - (lines.length - 1) / 2) * size * 1.15, size, { align: 'center', baseline: 'middle', weight: 600, color: col }));
    g.globalAlpha = 1;
  }
  // Columns.
  for (const it of items) {
    if (it.type !== 'column') continue;
    poly(g, outlines(it)[0]);
    g.fillStyle = L.dark ? '#adbac7' : '#57606a';
    g.fill();
  }
  // Walls.
  for (const it of items) {
    if (it.type !== 'wall' || it.pts.length < 2) continue;
    g.beginPath();
    it.pts.forEach((p, i) => (i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1])));
    if (it.closed) g.closePath();
    g.lineWidth = Math.max(it.thick, px(2));
    g.lineCap = 'butt';
    g.lineJoin = 'miter';
    g.strokeStyle = L.dark ? '#d0d7de' : '#24292f';
    g.stroke();
    g.lineCap = 'round';
    g.lineJoin = 'round';
  }
  // Doors: an opening in the wall, the leaf and its swing (into the +y side of the door).
  const thickest = Math.max(150, ...items.filter((w): w is Extract<PlanItem, { type: 'wall' }> => w.type === 'wall').map((w) => w.thick));
  for (const it of items) {
    if (it.type !== 'door') continue;
    const w = it.width, thick = thickest + px(2);
    g.save();
    g.translate(it.at[0], it.at[1]);
    g.rotate((it.rot * Math.PI) / 180);
    g.fillStyle = paper;
    g.fillRect(-w / 2, -thick / 2, w, thick);
    const colr = it.exit ? (L.print ? '#000' : '#2da44e') : ink;
    g.strokeStyle = colr;
    g.lineWidth = px(1.2);
    const leaf = (hx: number, dir: number, r: number) => {
      g.beginPath();
      g.moveTo(hx, 0);
      g.lineTo(hx, r);
      g.stroke();
      g.beginPath();
      g.arc(hx, 0, r, dir > 0 ? 0 : Math.PI, Math.PI / 2, dir < 0);
      g.setLineDash([px(3), px(3)]);
      g.stroke();
      g.setLineDash([]);
    };
    const swing = it.swing ?? 'left';
    if (swing === 'left') leaf(-w / 2, 1, w);
    else if (swing === 'right') leaf(w / 2, -1, w);
    else if (swing === 'double') { leaf(-w / 2, 1, w / 2); leaf(w / 2, -1, w / 2); }
    if (it.exit) L.text(g, 'EXIT', 0, -thick / 2 - Math.max(px(3), 60), Math.max(250, w * 0.22), { align: 'center', baseline: 'alphabetic', weight: 700, color: colr });
    g.restore();
  }
  // Services.
  for (const it of items) {
    if (it.type !== 'service') continue;
    const s = SERVICES.find((x) => x.kind === it.kind)!;
    const r = Math.max(px(7), 180);
    g.beginPath();
    g.arc(it.at[0], it.at[1], r, 0, Math.PI * 2);
    g.fillStyle = L.print ? '#ffffff' : s.color;
    g.fill();
    g.strokeStyle = ink;
    g.lineWidth = px(1);
    g.stroke();
    L.text(g, s.label[0], it.at[0], it.at[1], r * 1.2, { align: 'center', baseline: 'middle', weight: 700, color: L.print ? '#000' : '#0d1117' });
  }
  // Visitor paths.
  for (const it of items) {
    if (it.type !== 'path' || it.pts.length < 2) continue;
    const pts = (it.route && L.routes?.get(it.id)) || it.pts;
    g.strokeStyle = it.color;
    g.fillStyle = it.color;
    g.lineWidth = Math.max(px(3), 60);
    g.setLineDash(it.route ? [] : [px(10), px(6)]);
    poly(g, pts, false);
    g.stroke();
    g.setLineDash([]);
    // Arrows along it, every few metres.
    let left = 2500;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i], l = dist(a, b);
      let t = left;
      while (t < l) {
        const m: XY = [a[0] + ((b[0] - a[0]) * t) / l, a[1] + ((b[1] - a[1]) * t) / l];
        arrowHead(g, m, a, Math.max(px(10), 350));
        if (!it.oneWay) break;
        t += 5000;
      }
      left = Math.max(0, t - l);
    }
    arrowHead(g, pts[pts.length - 1], pts[pts.length - 2], Math.max(px(12), 450));
    L.text(g, it.name, pts[0][0], pts[0][1] - 300, 350, { align: 'left', baseline: 'alphabetic', weight: 700, color: it.color });
  }
  // Symbols, texts, dimensions.
  for (const it of items) {
    if (it.type === 'symbol') {
      const s = SYMBOLS.find((x) => x.symbol === it.symbol)!;
      g.beginPath();
      g.arc(it.at[0], it.at[1], it.size / 2, 0, Math.PI * 2);
      g.fillStyle = L.print ? '#ffffff' : it.symbol === 'first-aid' ? '#2da44e' : it.symbol === 'extinguisher' ? '#cf222e' : '#0969da';
      g.fill();
      g.strokeStyle = L.print ? '#000' : '#ffffff';
      g.lineWidth = px(1.5);
      g.stroke();
      L.text(g, s.mark, it.at[0], it.at[1], it.size * 0.5, { align: 'center', baseline: 'middle', weight: 700, color: L.print ? '#000' : '#ffffff' });
    } else if (it.type === 'text') {
      g.save();
      g.translate(it.at[0], it.at[1]);
      g.rotate((it.rot * Math.PI) / 180);
      L.text(g, it.text, 0, 0, it.size, { align: 'left', baseline: 'alphabetic', weight: 600, color: ink });
      g.restore();
    } else if (it.type === 'dim') {
      const d = [it.b[0] - it.a[0], it.b[1] - it.a[1]], l = Math.hypot(d[0], d[1]) || 1, n: XY = [(-d[1] / l) * it.offset, (d[0] / l) * it.offset];
      const a: XY = [it.a[0] + n[0], it.a[1] + n[1]], b: XY = [it.b[0] + n[0], it.b[1] + n[1]];
      g.strokeStyle = L.print ? '#000' : '#0969da';
      g.fillStyle = g.strokeStyle;
      g.lineWidth = px(1);
      g.beginPath();
      g.moveTo(it.a[0], it.a[1]); g.lineTo(a[0], a[1]);
      g.moveTo(it.b[0], it.b[1]); g.lineTo(b[0], b[1]);
      g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]);
      g.stroke();
      arrowHead(g, a, b, Math.max(px(8), 200));
      arrowHead(g, b, a, Math.max(px(8), 200));
      const m: XY = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      g.save();
      g.translate(m[0], m[1]);
      let ang = Math.atan2(d[1], d[0]);
      if (ang > Math.PI / 2 || ang < -Math.PI / 2) ang += Math.PI;
      g.rotate(ang);
      L.text(g, fmtLen(plan, l), 0, -Math.max(px(4), 80), Math.max(px(11), 300), { align: 'center', baseline: 'alphabetic', weight: 600, color: g.strokeStyle as string });
      g.restore();
    }
  }
  // Selection and hover.
  if (!L.print) {
    for (const it of items) {
      const on = sel.has(it.id), hov = L.hover === it.id;
      if (!on && !hov) continue;
      g.strokeStyle = on ? SEL : 'rgba(31,111,235,0.55)';
      g.lineWidth = px(on ? 2.5 : 1.5);
      g.setLineDash(on ? [] : [px(4), px(3)]);
      const os = outlines(it);
      if (os.length) for (const o of os) { poly(g, o, it.type !== 'zone' || true); g.stroke(); }
      else if (it.type === 'path' || (it.type === 'wall' && it.pts.length)) { poly(g, it.pts, false); g.stroke(); }
      else {
        const p = it.type === 'dim' ? [(it.a[0] + it.b[0]) / 2, (it.a[1] + it.b[1]) / 2] : (it as { at: XY }).at;
        g.beginPath();
        g.arc(p[0], p[1], Math.max(px(12), 300), 0, Math.PI * 2);
        g.stroke();
      }
      g.setLineDash([]);
    }
    // Issues: numbered marks.
    (L.issues ?? []).forEach((is, i) => {
      const r = Math.max(px(9), 200);
      g.beginPath();
      g.arc(is.at[0], is.at[1], r, 0, Math.PI * 2);
      g.fillStyle = is.level === 'error' ? '#cf222e' : is.level === 'warn' ? '#bf8700' : '#0969da';
      g.fill();
      g.strokeStyle = '#ffffff';
      g.lineWidth = px(1.5);
      g.stroke();
      L.text(g, String(i + 1), is.at[0], is.at[1], r * 1.1, { align: 'center', baseline: 'middle', weight: 700, color: '#ffffff' });
    });
  }
  g.restore();
}

function polyAreaSigned(p: XY[]) {
  let a = 0;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) a += p[j][0] * p[i][1] - p[i][0] * p[j][1];
  return a / 2;
}

/** A colour mixed with white. */
export function tint(hex: string, amount: number): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return hex;
  const n = parseInt(m[1], 16), mix = (v: number) => Math.round(v + (255 - v) * amount);
  return `rgb(${mix(n >> 16)},${mix((n >> 8) & 255)},${mix(n & 255)})`;
}

/** The key under a printed plan: booth states, services and the scale. */
export function drawLegend(g: G, plan: FloorPlan, L: Look, x: number, y: number, size: number) {
  let cy = y;
  L.text(g, 'Booths', x, cy, size, { weight: 700, color: '#000', baseline: 'top' });
  cy += size * 1.6;
  for (const s of BOOTH_STATUS) {
    g.fillStyle = tint(s.color, 0.75);
    g.fillRect(x, cy, size * 1.4, size);
    g.strokeStyle = '#000';
    g.lineWidth = size * 0.06;
    g.strokeRect(x, cy, size * 1.4, size);
    L.text(g, s.label, x + size * 2, cy, size * 0.85, { color: '#000', baseline: 'top' });
    cy += size * 1.4;
  }
  cy += size * 0.6;
  const used = new Set(plan.items.filter((i) => i.type === 'service').map((i) => (i as { kind: string }).kind));
  if (used.size) {
    L.text(g, 'Services', x, cy, size, { weight: 700, color: '#000', baseline: 'top' });
    cy += size * 1.6;
    for (const s of SERVICES.filter((q) => used.has(q.kind))) {
      g.beginPath();
      g.arc(x + size * 0.5, cy + size * 0.5, size * 0.5, 0, Math.PI * 2);
      g.fillStyle = '#fff';
      g.fill();
      g.stroke();
      L.text(g, s.label[0], x + size * 0.5, cy + size * 0.5, size * 0.6, { align: 'center', baseline: 'middle', weight: 700, color: '#000' });
      L.text(g, s.label, x + size * 2, cy, size * 0.85, { color: '#000', baseline: 'top' });
      cy += size * 1.4;
    }
  }
  return cy;
}

// ---------------------------------------------------------------- diagrams

function shapePath(g: G, n: DNode) {
  const { x, y, w, h } = n;
  g.beginPath();
  switch (n.shape) {
    case 'decision': g.moveTo(x + w / 2, y); g.lineTo(x + w, y + h / 2); g.lineTo(x + w / 2, y + h); g.lineTo(x, y + h / 2); g.closePath(); break;
    case 'terminator': { const r = h / 2; g.moveTo(x + r, y); g.lineTo(x + w - r, y); g.arc(x + w - r, y + r, r, -Math.PI / 2, Math.PI / 2); g.lineTo(x + r, y + h); g.arc(x + r, y + r, r, Math.PI / 2, (3 * Math.PI) / 2); g.closePath(); break; }
    case 'data': { const s = Math.min(w * 0.18, h * 0.5); g.moveTo(x + s, y); g.lineTo(x + w, y); g.lineTo(x + w - s, y + h); g.lineTo(x, y + h); g.closePath(); break; }
    case 'document': { g.moveTo(x, y); g.lineTo(x + w, y); g.lineTo(x + w, y + h * 0.85); g.bezierCurveTo(x + w * 0.75, y + h * 0.65, x + w * 0.25, y + h * 1.1, x, y + h * 0.88); g.closePath(); break; }
    case 'database': { const e = Math.min(h * 0.18, 16); g.moveTo(x, y + e); g.bezierCurveTo(x, y - e / 3, x + w, y - e / 3, x + w, y + e); g.lineTo(x + w, y + h - e); g.bezierCurveTo(x + w, y + h + e / 3, x, y + h + e / 3, x, y + h - e); g.closePath(); g.moveTo(x, y + e); g.bezierCurveTo(x, y + e * 2.3, x + w, y + e * 2.3, x + w, y + e); break; }
    case 'manual': g.moveTo(x, y + h * 0.25); g.lineTo(x + w, y); g.lineTo(x + w, y + h); g.lineTo(x, y + h); g.closePath(); break;
    case 'predefined': g.rect(x, y, w, h); g.moveTo(x + 10, y); g.lineTo(x + 10, y + h); g.moveTo(x + w - 10, y); g.lineTo(x + w - 10, y + h); break;
    case 'delay': g.moveTo(x, y); g.lineTo(x + w - h / 2, y); g.arc(x + w - h / 2, y + h / 2, h / 2, -Math.PI / 2, Math.PI / 2); g.lineTo(x, y + h); g.closePath(); break;
    case 'display': g.moveTo(x, y + h / 2); g.lineTo(x + w * 0.15, y); g.lineTo(x + w * 0.85, y); g.quadraticCurveTo(x + w * 1.05, y + h / 2, x + w * 0.85, y + h); g.lineTo(x + w * 0.15, y + h); g.closePath(); break;
    case 'circle': case 'ellipse': g.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2); break;
    case 'hexagon': { const s = Math.min(w * 0.22, h * 0.5); g.moveTo(x + s, y); g.lineTo(x + w - s, y); g.lineTo(x + w, y + h / 2); g.lineTo(x + w - s, y + h); g.lineTo(x + s, y + h); g.lineTo(x, y + h / 2); g.closePath(); break; }
    case 'triangle': g.moveTo(x + w / 2, y); g.lineTo(x + w, y + h); g.lineTo(x, y + h); g.closePath(); break;
    case 'cloud': { const r = h * 0.3; g.moveTo(x + w * 0.2, y + h * 0.75); g.arc(x + w * 0.22, y + h * 0.55, r, Math.PI * 0.6, Math.PI * 1.6); g.arc(x + w * 0.45, y + h * 0.33, r * 1.2, Math.PI * 1.1, Math.PI * 1.9); g.arc(x + w * 0.72, y + h * 0.4, r * 1.05, Math.PI * 1.3, Math.PI * 0.15); g.arc(x + w * 0.6, y + h * 0.7, r, Math.PI * 0.1, Math.PI * 0.9); g.closePath(); break; }
    case 'note': { const f = Math.min(16, w * 0.15); g.moveTo(x, y); g.lineTo(x + w - f, y); g.lineTo(x + w, y + f); g.lineTo(x + w, y + h); g.lineTo(x, y + h); g.closePath(); break; }
    case 'person': { const r = Math.min(w, h) * 0.22; g.arc(x + w / 2, y + r, r, 0, Math.PI * 2); g.moveTo(x + w * 0.1, y + h); g.quadraticCurveTo(x + w / 2, y + r * 1.6, x + w * 0.9, y + h); g.closePath(); break; }
    case 'text': g.rect(x, y, w, h); break;
    default: {
      const r = n.shape === 'card' || n.shape === 'process' ? Math.min(6, w / 2, h / 2) : 0;
      if (!r) { g.rect(x, y, w, h); break; }
      g.moveTo(x + r, y); g.lineTo(x + w - r, y); g.quadraticCurveTo(x + w, y, x + w, y + r); g.lineTo(x + w, y + h - r); g.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
      g.lineTo(x + r, y + h); g.quadraticCurveTo(x, y + h, x, y + h - r); g.lineTo(x, y + r); g.quadraticCurveTo(x, y, x + r, y); g.closePath();
    }
  }
}

export function drawDiagram(g: G, d: Diagram, L: Look, pictures?: (id: string) => CanvasImageSource | null) {
  const th = THEMES[d.theme] ?? THEMES.Night;
  const px = (n: number) => n / L.k;
  const sel = L.selected ?? new Set<string>();
  g.save();
  g.lineJoin = 'round';
  // Lanes and containers first.
  for (const n of d.nodes) {
    if (n.shape !== 'lane' && n.shape !== 'container') continue;
    g.fillStyle = n.fill ?? (n.shape === 'lane' ? tint(th.stroke, 0.92) : 'rgba(127,127,127,0.06)');
    g.globalAlpha = n.shape === 'lane' && d.theme === 'Night' ? 0.1 : 1;
    g.fillRect(n.x, n.y, n.w, n.h);
    g.globalAlpha = 1;
    g.strokeStyle = n.stroke ?? th.line;
    g.lineWidth = px(1);
    g.setLineDash(n.shape === 'container' ? [px(6), px(4)] : []);
    g.strokeRect(n.x, n.y, n.w, n.h);
    g.setLineDash([]);
    if (n.shape === 'lane') {
      g.save();
      g.translate(n.x + 18, n.y + n.h / 2);
      g.rotate(-Math.PI / 2);
      L.text(g, n.text, 0, 0, 15, { align: 'center', baseline: 'middle', weight: 700, color: n.color ?? th.text });
      g.restore();
      g.beginPath(); g.moveTo(n.x + 36, n.y); g.lineTo(n.x + 36, n.y + n.h); g.stroke();
    } else L.text(g, n.text, n.x + 10, n.y + 8, 14, { align: 'left', baseline: 'top', weight: 700, color: n.color ?? th.text });
  }
  // Connectors.
  for (const e of d.edges) {
    const pts = edgeRoute(d, e);
    if (pts.length < 2) continue;
    const on = sel.has(e.id);
    g.strokeStyle = on ? SEL : e.color ?? th.line;
    g.fillStyle = g.strokeStyle;
    g.lineWidth = px(on ? 2.5 : 1.5);
    g.setLineDash(e.dashed ? [px(6), px(4)] : []);
    g.beginPath();
    if (e.style === 'curved') {
      const [a, b] = [pts[0], pts[pts.length - 1]];
      const vertical = d.direction === 'down';
      const m = vertical ? [(a[1] + b[1]) / 2] : [(a[0] + b[0]) / 2];
      g.moveTo(a[0], a[1]);
      if (vertical) g.bezierCurveTo(a[0], m[0], b[0], m[0], b[0], b[1]);
      else g.bezierCurveTo(m[0], a[1], m[0], b[1], b[0], b[1]);
    } else pts.forEach((p, i) => (i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1])));
    g.stroke();
    g.setLineDash([]);
    const tipFrom = e.style === 'curved' ? (d.direction === 'down' ? [pts[pts.length - 1][0], pts[pts.length - 1][1] - 10] as XY : [pts[pts.length - 1][0] - 10, pts[pts.length - 1][1]] as XY) : pts[pts.length - 2];
    if (e.arrow !== 'none') arrowHead(g, pts[pts.length - 1], tipFrom, px(10));
    if (e.arrow === 'both') arrowHead(g, pts[0], pts[1], px(10));
    if (e.label) {
      const m = routeMiddle(pts), w = L.measure(e.label, 12) + 10;
      g.fillStyle = d.theme === 'Night' ? '#0d1117' : '#ffffff';
      g.fillRect(m[0] - w / 2, m[1] - 9, w, 18);
      L.text(g, e.label, m[0], m[1], 12, { align: 'center', baseline: 'middle', weight: 600, color: th.text });
    }
  }
  // Shapes.
  let accent = 0;
  for (const n of d.nodes) {
    if (n.shape === 'lane' || n.shape === 'container') continue;
    const on = sel.has(n.id), hov = L.hover === n.id;
    if (n.shape !== 'text') {
      shapePath(g, n);
      g.fillStyle = n.fill ?? (n.shape === 'note' ? (d.theme === 'Night' ? '#3a3000' : '#fff8c5') : n.shape === 'card' ? th.accent[accent++ % th.accent.length] : th.fill);
      g.fill();
      g.strokeStyle = on ? SEL : n.stroke ?? th.stroke;
      g.lineWidth = px(on ? 2.5 : hov ? 2 : 1.5);
      g.stroke();
    } else if (on) { g.strokeStyle = SEL; g.lineWidth = px(1.5); g.strokeRect(n.x, n.y, n.w, n.h); }
    const col = n.color ?? th.text;
    let tx = n.x + n.w / 2, tw = n.w - 16;
    const pic = n.picture && pictures ? pictures(n.picture) : null;
    if (pic && (n.shape === 'card' || n.shape === 'person')) {
      const s = Math.min(n.h - 12, 56);
      g.save();
      g.beginPath();
      g.arc(n.x + 8 + s / 2, n.y + n.h / 2, s / 2, 0, Math.PI * 2);
      g.clip();
      g.drawImage(pic, n.x + 8, n.y + n.h / 2 - s / 2, s, s);
      g.restore();
      tx = n.x + 16 + s + (n.w - 24 - s) / 2;
      tw = n.w - 28 - s;
    }
    const size = n.shape === 'text' ? 16 : 14;
    const lines = wrapText(L, n.text, size, Math.max(20, n.shape === 'decision' ? tw * 0.7 : tw), n.shape === 'card' ? 700 : 600);
    const sub = n.sub ? wrapText(L, n.sub, 12, tw) : [];
    const total = lines.length * size * 1.25 + sub.length * 15;
    let y = n.y + n.h / 2 - total / 2 + size * 0.62;
    if (n.shape === 'person') y = n.y + n.h + 6 + size * 0.6;
    for (const ln of lines) { L.text(g, ln, tx, y, size, { align: 'center', baseline: 'middle', weight: n.shape === 'card' ? 700 : 600, color: col }); y += size * 1.25; }
    for (const ln of sub) { L.text(g, ln, tx, y - 1, 12, { align: 'center', baseline: 'middle', color: col }); y += 15; }
  }
  g.restore();
}

// ---------------------------------------------------------------- Gantt charts

export interface GanttLook extends Look {
  /** Width of a day and height of a row (document units), the table's width on the left (0: none). */
  day: number;
  row: number;
  table: number;
  today?: string;
}

/** A Gantt chart: an outline table on the left, bars by day on the right (weekends shaded, dependencies as
 *  arrows, the critical path in red, progress inside each bar). Returns its size. */
export function drawGantt(g: G, s: Schedule, L: GanttLook): { w: number; h: number } {
  const p = planSchedule(s);
  const rows = scheduleOutline(s);
  const first = p.start, last = Math.max(p.end, first) + 3 * 86400000;
  const ndays = Math.round((last - first) / 86400000) + 1;
  const head = L.row * 2;
  const W = L.table + ndays * L.day, H = head + rows.length * L.row;
  const ink = L.print ? '#000' : '#e6edf3', grid = L.print ? '#d0d7de' : '#30363d', muted = L.print ? '#57606a' : '#8b949e';
  const x0 = L.table;
  g.save();
  // Days: weekends and holidays shaded, months and days in the head.
  for (let i = 0; i < ndays; i++) {
    const t = first + i * 86400000, wd = new Date(t).getUTCDay();
    const off = (s.workdays && (wd === 0 || wd === 6)) || s.holidays.includes(fmtDate(t));
    if (off) { g.fillStyle = L.print ? '#f6f8fa' : 'rgba(110,118,129,0.12)'; g.fillRect(x0 + i * L.day, head, L.day, rows.length * L.row); }
    const dt = new Date(t);
    if (dt.getUTCDate() === 1 || i === 0) L.text(g, dt.toLocaleString('en', { month: 'short', year: 'numeric', timeZone: 'UTC' }), x0 + i * L.day + 3, L.row * 0.5, L.row * 0.42, { baseline: 'middle', weight: 700, color: ink });
    if (L.day >= 14) L.text(g, String(dt.getUTCDate()), x0 + i * L.day + L.day / 2, L.row * 1.5, L.row * 0.36, { align: 'center', baseline: 'middle', color: off ? muted : ink });
  }
  g.strokeStyle = grid;
  g.lineWidth = 1 / L.k;
  g.beginPath();
  for (let r = 0; r <= rows.length; r++) { g.moveTo(0, head + r * L.row); g.lineTo(W, head + r * L.row); }
  g.moveTo(x0, 0); g.lineTo(x0, H);
  for (let i = 0; i <= ndays; i++) if (L.day >= 8) { g.moveTo(x0 + i * L.day, L.row); g.lineTo(x0 + i * L.day, H); }
  g.stroke();
  if (L.today) {
    const i = (parseDate(L.today) - first) / 86400000;
    if (i >= 0 && i <= ndays) { g.strokeStyle = '#f85149'; g.lineWidth = 2 / L.k; g.beginPath(); g.moveTo(x0 + i * L.day, L.row); g.lineTo(x0 + i * L.day, H); g.stroke(); }
  }
  const rowOf = new Map(rows.map((r, i) => [r.t.id, i]));
  const barOf = (id: string) => {
    const q = p.tasks.get(id)!, a = (parseDate(q.start) - first) / 86400000, b = (parseDate(q.end) - first) / 86400000 + 1;
    const t = s.tasks.find((x) => x.id === id)!;
    return { x: x0 + a * L.day, w: t.days === 0 && !t.group ? 0 : (b - a) * L.day, y: head + rowOf.get(id)! * L.row, q, t };
  };
  // Dependencies.
  g.strokeStyle = muted;
  g.fillStyle = muted;
  g.lineWidth = 1 / L.k;
  for (const t of s.tasks) for (const w of t.after) {
    if (!rowOf.has(w) || !rowOf.has(t.id)) continue;
    const a = barOf(w), b = barOf(t.id);
    const sx = a.x + a.w, sy = a.y + L.row / 2, ex = b.x, ey = b.y + L.row / 2;
    g.beginPath();
    g.moveTo(sx, sy);
    g.lineTo(sx + L.day * 0.3, sy);
    g.lineTo(sx + L.day * 0.3, ey);
    g.lineTo(ex, ey);
    g.stroke();
    arrowHead(g, [ex, ey], [ex - 5, ey], L.row * 0.25);
  }
  // Bars and the table.
  rows.forEach(({ t, depth }, r) => {
    const b = barOf(t.id), y = head + r * L.row, mid = y + L.row / 2;
    const done = t.group ? groupDone(s, t.id) : t.done;
    if (L.table) {
      L.text(g, t.name, 6 + depth * L.row * 0.6, mid, L.row * 0.4, { baseline: 'middle', weight: t.group ? 700 : 400, color: ink });
      L.text(g, `${t.group ? b.q.ef - b.q.es : t.days} d`, L.table - 8, mid, L.row * 0.36, { align: 'right', baseline: 'middle', color: muted });
    }
    if (t.group) {
      g.fillStyle = ink;
      g.fillRect(b.x, y + L.row * 0.3, b.w, L.row * 0.18);
      for (const ex of [b.x, b.x + b.w]) { g.beginPath(); g.moveTo(ex - L.row * 0.12, y + L.row * 0.3); g.lineTo(ex + L.row * 0.12, y + L.row * 0.3); g.lineTo(ex, y + L.row * 0.62); g.closePath(); g.fill(); }
    } else if (t.days === 0) {
      const c = b.x;
      g.fillStyle = b.q.critical ? '#f85149' : '#d29922';
      g.beginPath(); g.moveTo(c, y + L.row * 0.18); g.lineTo(c + L.row * 0.32, mid); g.lineTo(c, y + L.row * 0.82); g.lineTo(c - L.row * 0.32, mid); g.closePath(); g.fill();
      L.text(g, b.q.start.slice(5), c + L.row * 0.45, mid, L.row * 0.34, { baseline: 'middle', color: muted });
    } else {
      const col = t.color ?? (b.q.critical ? '#da3633' : '#1f6feb');
      g.fillStyle = tint(col, L.print ? 0.6 : 0.45);
      g.fillRect(b.x + 1 / L.k, y + L.row * 0.2, b.w - 2 / L.k, L.row * 0.6);
      g.fillStyle = col;
      g.fillRect(b.x + 1 / L.k, y + L.row * 0.2, ((b.w - 2 / L.k) * done) / 100, L.row * 0.6);
      if (t.who) L.text(g, t.who, b.x + b.w + 6, mid, L.row * 0.34, { baseline: 'middle', color: muted });
    }
    if (L.selected?.has(t.id) && !L.print) { g.strokeStyle = SEL; g.lineWidth = 2 / L.k; g.strokeRect(1, y + 1, W - 2, L.row - 2); }
  });
  g.restore();
  return { w: W, h: H };
}

/** Where a plan item is, for kiosks to point at (booth middles, exhibit middles). */
export function itemCentre(it: PlanItem): XY {
  if (it.type === 'booth' || it.type === 'column' || it.type === 'zone') return centroid(outlines(it)[0] ?? [[0, 0]]);
  if (it.type === 'wall' || it.type === 'path') return centroid(it.pts);
  if (it.type === 'dim') return [(it.a[0] + it.b[0]) / 2, (it.a[1] + it.b[1]) / 2];
  return it.at;
}

export { wallSegments };
