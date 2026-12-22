// Booths: rows of them, which of their sides are open to the aisles (inline, corner, peninsula, island), and prices.

import { newId } from '../shared/model';
import type { FloorPlan, PlanItem, XY } from '../shared/planner';
import { add, mul, outlines, rotate, inPoly, wallSegments, segmentQuad, polyArea } from './geom';

type Booth = Extract<PlanItem, { type: 'booth' }>;

/** Booths in rows from a corner: rows of `cols` booths, each row backed onto the next in pairs (back to back)
 *  or each row alone, with aisles between; numbered along each row. */
export function boothRows(o: { at: XY; rows: number; cols: number; w: number; d: number; aisle: number; backToBack: boolean; rot?: number; first?: number; prefix?: string }): Booth[] {
  const out: Booth[] = [];
  let y = 0, n = o.first ?? 1;
  for (let r = 0; r < o.rows; r++) {
    for (let c = 0; c < o.cols; c++) {
      const at = rotate([o.at[0] + c * o.w, o.at[1] + y], o.at, o.rot ?? 0);
      out.push({ id: newId('B'), type: 'booth', at, w: o.w, d: o.d, rot: o.rot ?? 0, number: `${o.prefix ?? ''}${n++}`, status: 'free' });
    }
    // Back to back: the next row touches this one; then an aisle.
    y += o.d + (o.backToBack && r % 2 === 0 ? 0 : o.aisle);
  }
  return out;
}

/** The four sides of a booth (in its own order: back, right, front, left as drawn from its corner). */
function sides(b: Booth): [XY, XY][] {
  const c = outlines(b)[0];
  return [[c[0], c[1]], [c[1], c[2]], [c[2], c[3]], [c[3], c[0]]];
}

/** Which sides of a booth are open (no booth, wall or column right behind them), and what kind of booth that makes. */
export function openSides(plan: FloorPlan, b: Booth): { open: boolean[]; count: number; kind: 'closed' | 'inline' | 'corner' | 'peninsula' | 'island' } {
  const others: XY[][] = [];
  for (const it of plan.items) {
    if (it.id === b.id) continue;
    if (it.type === 'booth' || it.type === 'column') others.push(...outlines(it));
    else if (it.type === 'wall') for (const [p, q] of wallSegments(it)) others.push(segmentQuad(p, q, it.thick + 100));
  }
  const ctr = outlines(b)[0].reduce((a, p) => add(a, mul(p, 0.25)), [0, 0] as XY);
  const open = sides(b).map(([p, q]) => {
    let blocked = 0;
    for (const t of [0.15, 0.32, 0.5, 0.68, 0.85]) {
      const m = add(p, mul([q[0] - p[0], q[1] - p[1]], t));
      const out = [m[0] - ctr[0], m[1] - ctr[1]], l = Math.hypot(out[0], out[1]) || 1;
      // A point just outside the side, at right angles to it.
      const sx = q[0] - p[0], sy = q[1] - p[1], sl = Math.hypot(sx, sy) || 1;
      let nx = -sy / sl, ny = sx / sl;
      if (nx * out[0] / l + ny * out[1] / l < 0) { nx = -nx; ny = -ny; }
      const probe: XY = [m[0] + nx * 60, m[1] + ny * 60];
      if (others.some((o) => inPoly(probe, o))) blocked++;
    }
    return blocked < 3;
  });
  const count = open.filter(Boolean).length;
  const kind = count === 0 ? 'closed' : count === 1 ? 'inline' : count === 2 ? (open[0] === open[2] ? 'inline' : 'corner') : count === 3 ? 'peninsula' : 'island';
  return { open, count, kind };
}

export const boothArea = (b: Booth) => (b.w * b.d) / 1e6;

/** A booth's price: its own, or area × price per m², more for each open side after the first. */
export function boothPrice(plan: FloorPlan, b: Booth): number | null {
  if (b.price !== undefined) return b.price;
  const p = plan.pricing;
  if (!p || !p.perM2) return null;
  const { count } = openSides(plan, b);
  return Math.round(boothArea(b) * p.perM2 * (1 + (p.premium / 100) * Math.max(0, count - 1)));
}

/** Booths of an exhibitor, and its area against what it asked for. */
export function exhibitorBooths(plan: FloorPlan, exhibitor: string): Booth[] {
  return plan.items.filter((x): x is Booth => x.type === 'booth' && x.exhibitor === exhibitor);
}

export function zoneArea(z: Extract<PlanItem, { type: 'zone' }>) {
  return polyArea(z.pts) / 1e6;
}

/** Booth schedule as CSV: number, size, area, open sides, status, exhibitor, price. */
export function boothsCsv(plan: FloorPlan): string {
  const esc = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const rows = [['Booth', 'Width (m)', 'Depth (m)', 'Area (m²)', 'Open sides', 'Type', 'Status', 'Exhibitor', 'Category', 'Price', 'Note']];
  const booths = plan.items.filter((x): x is Booth => x.type === 'booth').sort((a, b) => a.number.localeCompare(b.number, undefined, { numeric: true }));
  for (const b of booths) {
    const s = openSides(plan, b), ex = plan.exhibitors.find((e) => e.id === b.exhibitor), pr = boothPrice(plan, b);
    rows.push([b.number, String(b.w / 1000), String(b.d / 1000), boothArea(b).toFixed(2), String(s.count), s.kind, b.status, ex?.name ?? '', ex?.category ?? '', pr === null ? '' : String(pr), b.note ?? '']);
  }
  return rows.map((r) => r.map(esc).join(',')).join('\n') + '\n';
}

/** Exhibitors from CSV (a header row naming columns like name, category, contact, email, phone, area). */
export function exhibitorsFromCsv(text: string): { name: string; category?: string; contact?: string; email?: string; phone?: string; wants?: number; notes?: string }[] {
  const rows: string[][] = [];
  let row: string[] = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',' || ch === ';' || ch === '\t') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some((x) => x.trim())) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((x) => x.trim())) rows.push(row);
  if (!rows.length) return [];
  const head = rows[0].map((h) => h.trim().toLowerCase());
  const col = (...names: string[]) => head.findIndex((h) => names.some((n) => h === n || h.startsWith(n)));
  const ci = { name: col('name', 'exhibitor', 'organisation', 'organization', 'company', 'school'), category: col('category', 'type', 'subject'), contact: col('contact', 'person'), email: col('email', 'e-mail', 'mail'), phone: col('phone', 'mobile', 'tel'), wants: col('area', 'size', 'wants', 'm2', 'm²'), notes: col('notes', 'note', 'remarks') };
  const at = (r: string[], i: number) => (i >= 0 ? (r[i] ?? '').trim() : '');
  return rows.slice(1).map((r) => {
    const w = parseFloat(at(r, ci.wants));
    return { name: at(r, ci.name >= 0 ? ci.name : 0), category: at(r, ci.category) || undefined, contact: at(r, ci.contact) || undefined, email: at(r, ci.email) || undefined, phone: at(r, ci.phone) || undefined, wants: isFinite(w) ? w : undefined, notes: at(r, ci.notes) || undefined };
  }).filter((e) => e.name);
}
