// Planner exports: a floor plan on an A3 sheet at a standard scale with its title block, key and scale bar, then
// the booth list, the exhibitors and the open issues (PDF; SVG of the plan); diagrams and Gantt charts as PDF,
// SVG and PNG. Text goes out as outlines of the bundled fonts.

import type { FloorPlan, Diagram, Schedule, XY, PlanItem } from '../../shared/planner';
import { BOOTH_STATUS } from '../../shared/planner';
import { Recorder, withRecording } from '../../design/record';
import { writePdf } from '../../design/pdfout';
import { writeSvg } from '../../design/svgout';
import { prepareFonts } from '../design/state';
import { saveFile, assetUrl } from '../../shared/api';
import { errorToast } from '../../ui/kit';
import { doc } from '../state';
import { drawPlan, drawLegend, drawDiagram, drawGantt, type Look } from '../../planner/draw';
import { planExtent } from '../../planner/geom';
import { openSides, boothArea, boothPrice } from '../../planner/booths';
import type { CheckResult } from '../../planner/checks';
import { printLook, screenLook } from './state';

const PT = 72 / 25.4;
type G = CanvasRenderingContext2D;
const makeCanvas = (w: number, h: number) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };
const safe = (s: string) => s.replace(/[^\w\- ]+/g, '').trim() || 'plan';

function record(W: number, H: number, fn: (g: G) => void) {
  return withRecording(() => {
    const rec = new Recorder(W, H, makeCanvas);
    fn(rec as unknown as G);
    return rec.prims;
  });
}

/** A table on a page: rows of cells in columns of these widths (mm), with a header. Returns the rows that fit. */
function table(g: G, L: Look, x: number, y: number, widths: number[], rows: string[][], rowH: number, maxY: number): number {
  let cy = y, n = 0;
  for (const [ri, r] of rows.entries()) {
    if (cy + rowH > maxY) break;
    if (ri === 0) { g.fillStyle = '#eaeef2'; g.fillRect(x, cy, widths.reduce((a, b) => a + b, 0), rowH); }
    let cx = x;
    r.forEach((cell, ci) => {
      const w = widths[ci];
      let s = cell;
      while (s.length > 1 && L.measure(s, rowH * 0.55, ri === 0 ? 700 : 400) > w - 2) s = `${s.slice(0, -2)}…`;
      L.text(g, s, cx + 1, cy + rowH * 0.5, rowH * 0.55, { baseline: 'middle', weight: ri === 0 ? 700 : 400, color: '#000' });
      cx += w;
    });
    g.strokeStyle = '#d0d7de';
    g.lineWidth = 0.2;
    g.beginPath();
    g.moveTo(x, cy + rowH);
    g.lineTo(cx, cy + rowH);
    g.stroke();
    cy += rowH;
    n++;
  }
  return n;
}

async function underlayFor(plan: FloorPlan): Promise<{ image?: HTMLImageElement | null }> {
  const u = plan.underlay, a = u ? doc.value?.assets[u.asset] : null;
  if (!u || !a || u.kind !== 'image') return {};
  const img = await new Promise<HTMLImageElement | null>((res) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => res(null); i.src = assetUrl(a); });
  return { image: img };
}

export async function exportPlan(plan: FloorPlan, kind: 'pdf' | 'svg', checks: CheckResult | null, routes: Map<string, XY[]>) {
  try {
    await prepareFonts();
    const W = 420 * PT, H = 297 * PT;
    const [lo, hi] = planExtent(plan);
    const box = { x: 12, y: 12, w: 420 - 12 - 86 - 8, h: 297 - 24 };
    const ew = hi[0] - lo[0], eh = hi[1] - lo[1];
    const scales = [20, 50, 100, 125, 200, 250, 500, 1000, 2000, 5000];
    const denom = scales.find((s) => ew / s <= box.w && eh / s <= box.h) ?? Math.ceil(Math.max(ew / box.w, eh / box.h));
    const k = PT / denom; // points per mm of the hall
    const underlay = await underlayFor(plan);
    const sheet = plan.sheet ?? { title: plan.name, venue: '', date: '', drawnBy: '' };
    const pages: { w: number; h: number; k: number; prims: any[] }[] = [];
    pages.push({
      w: W, h: H, k: 1, prims: record(W, H, (g) => {
        const L = printLook(1);
        g.save();
        // The plan, centred in its box.
        g.translate((box.x + (box.w - ew / denom) / 2) * PT, (box.y + (box.h - eh / denom) / 2) * PT);
        g.scale(k, k);
        g.translate(-lo[0], -lo[1]);
        drawPlan(g, plan, { ...printLook(k), routes, showClearance: false, underlay });
        g.restore();
        // The frame, the key and the title block on the right.
        g.strokeStyle = '#000';
        g.lineWidth = 0.8;
        g.strokeRect(8 * PT, 8 * PT, (420 - 16) * PT, (297 - 16) * PT);
        const rx = (420 - 8 - 86) * PT;
        g.beginPath(); g.moveTo(rx, 8 * PT); g.lineTo(rx, (297 - 8) * PT); g.stroke();
        g.save();
        g.translate(rx + 6 * PT, 14 * PT);
        g.scale(PT, PT);
        let y = drawLegend(g, plan, L, 0, 0, 4);
        // A scale bar: 0 to a round number of metres.
        y += 6;
        const span = [1, 2, 5, 10, 20, 50, 100].find((m) => (m * 1000) / denom >= 30) ?? 100;
        const barW = (span * 1000) / denom;
        L.text(g, 'Scale', 0, y, 4, { weight: 700, color: '#000', baseline: 'top' });
        y += 7;
        for (let i = 0; i < 4; i++) { g.fillStyle = i % 2 ? '#ffffff' : '#000000'; g.fillRect((barW / 4) * i, y, barW / 4, 2); }
        g.lineWidth = 0.2;
        g.strokeRect(0, y, barW, 2);
        L.text(g, '0', 0, y + 3, 3, { color: '#000', baseline: 'top' });
        L.text(g, `${span} m`, barW, y + 3, 3, { align: 'right', color: '#000', baseline: 'top' });
        g.restore();
        // Title block at the foot of the right column.
        const tb = (297 - 8 - 62) * PT;
        g.beginPath(); g.moveTo(rx, tb); g.lineTo((420 - 8) * PT, tb); g.stroke();
        g.save();
        g.translate(rx + 5 * PT, tb + 6 * PT);
        g.scale(PT, PT);
        const lines: [string, string][] = [['', sheet.title || plan.name], ['Venue', sheet.venue], ['Date', sheet.date], ['Drawn by', sheet.drawnBy], ['Scale', `1:${denom} on A3`], ['Hall', `${(plan.hall.w / 1000).toFixed(1)} × ${(plan.hall.d / 1000).toFixed(1)} m`]];
        let ty = 0;
        for (const [l, v] of lines) {
          if (!l) { L.text(g, v, 0, ty, 6, { weight: 700, color: '#000', baseline: 'top' }); ty += 11; continue; }
          if (!v) continue;
          L.text(g, l, 0, ty, 3.2, { color: '#57606a', baseline: 'top' });
          L.text(g, v, 22, ty, 3.6, { color: '#000', baseline: 'top' });
          ty += 7;
        }
        g.restore();
      }),
    });
    // The booth list, the exhibitors and the issues on A4 pages.
    const AW = 210 * PT, AH = 297 * PT;
    const booths = plan.items.filter((i): i is Extract<PlanItem, { type: 'booth' }> => i.type === 'booth').sort((a, b) => a.number.localeCompare(b.number, undefined, { numeric: true }));
    const cur = plan.pricing?.currency ?? '';
    const sections: { title: string; widths: number[]; rows: string[][] }[] = [];
    if (booths.length) sections.push({
      title: 'Booths', widths: [16, 24, 16, 22, 20, 60, 28],
      rows: [['Booth', 'Size (m)', 'm²', 'Type', 'Status', 'Exhibitor', 'Price'], ...booths.map((b) => [b.number, `${b.w / 1000} × ${b.d / 1000}`, boothArea(b).toFixed(1), openSides(plan, b).kind, BOOTH_STATUS.find((s) => s.status === b.status)?.label ?? b.status, plan.exhibitors.find((e) => e.id === b.exhibitor)?.name ?? '', ((p) => (p === null ? '' : `${cur}${p.toLocaleString()}`))(boothPrice(plan, b))])],
    });
    if (plan.exhibitors.length) sections.push({
      title: 'Exhibitors', widths: [60, 30, 34, 46, 16],
      rows: [['Exhibitor', 'Category', 'Contact', 'E-mail / phone', 'Booths'], ...plan.exhibitors.map((e) => [e.name, e.category ?? '', e.contact ?? '', e.email ?? e.phone ?? '', booths.filter((b) => b.exhibitor === e.id).map((b) => b.number).join(' ')])],
    });
    if (checks?.issues.length) sections.push({ title: 'Open issues', widths: [10, 18, 158], rows: [['No.', 'Kind', 'What'], ...checks.issues.map((is, i) => [String(i + 1), is.kind, is.text])] });
    for (const s of sections) {
      let rows = s.rows.slice(1), part = 0;
      while (rows.length || part === 0) {
        const head = s.rows[0];
        let used = 0;
        pages.push({
          w: AW, h: AH, k: 1, prims: record(AW, AH, (g) => {
            const L = printLook(1);
            g.save();
            g.scale(PT, PT);
            L.text(g, `${sheet.title || plan.name} — ${s.title}${part ? ' (continued)' : ''}`, 14, 14, 6, { weight: 700, color: '#000', baseline: 'top' });
            used = table(g, L, 14, 26, s.widths, [head, ...rows], 6.5, 297 - 14) - 1;
            g.restore();
          }),
        });
        rows = rows.slice(Math.max(1, used));
        part++;
        if (!rows.length) break;
      }
    }
    const base = safe(plan.name);
    if (kind === 'pdf') {
      const bytes = await writePdf(pages, { cmyk: false, title: sheet.title || plan.name });
      await saveFile(`${base}.pdf`, new Blob([bytes as BlobPart], { type: 'application/pdf' }), [{ name: 'PDF', ext: ['pdf'] }], 'Export');
    } else {
      const svg = await writeSvg(pages[0], async () => null, plan.name);
      await saveFile(`${base}.svg`, new Blob([svg], { type: 'image/svg+xml' }), [{ name: 'SVG', ext: ['svg'] }], 'Export');
    }
  } catch (e) {
    errorToast(e);
  }
}

/** The diagram's extent (px). */
function diagramBox(d: Diagram): [number, number, number, number] {
  if (!d.nodes.length) return [0, 0, 100, 100];
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const n of d.nodes) { x0 = Math.min(x0, n.x); y0 = Math.min(y0, n.y); x1 = Math.max(x1, n.x + n.w); y1 = Math.max(y1, n.y + n.h + (n.shape === 'person' ? 40 : 0)); }
  return [x0 - 30, y0 - 30, x1 + 30, y1 + 30];
}

/** Diagrams out: PDF and SVG (a page its own size, 1 px = 0.75 pt), PNG at twice the size. */
export async function exportDiagram(d: Diagram, kind: 'pdf' | 'svg' | 'png', pictures: (id: string) => CanvasImageSource | null) {
  try {
    const [x0, y0, x1, y1] = diagramBox(d);
    const bg = d.theme === 'Night' ? '#0d1117' : '#ffffff';
    if (kind === 'png') {
      const c = makeCanvas(Math.round((x1 - x0) * 2), Math.round((y1 - y0) * 2));
      const g = c.getContext('2d')!;
      g.fillStyle = bg;
      g.fillRect(0, 0, c.width, c.height);
      g.scale(2, 2);
      g.translate(-x0, -y0);
      drawDiagram(g, d, { ...screenLook(2) }, pictures);
      const blob = await new Promise<Blob>((res) => c.toBlob((b) => res(b!), 'image/png'));
      await saveFile(`${safe(d.name)}.png`, blob, [{ name: 'PNG', ext: ['png'] }], 'Export');
      return;
    }
    await prepareFonts();
    const k = 0.75, W = (x1 - x0) * k, H = (y1 - y0) * k;
    const prims = record(W, H, (g) => {
      g.fillStyle = bg;
      g.fillRect(0, 0, W, H);
      g.scale(k, k);
      g.translate(-x0, -y0);
      drawDiagram(g, d, { ...printLook(k), print: false }, pictures);
    });
    if (kind === 'pdf') {
      const bytes = await writePdf([{ w: W, h: H, k: 1, prims }], { cmyk: false, title: d.name });
      await saveFile(`${safe(d.name)}.pdf`, new Blob([bytes as BlobPart], { type: 'application/pdf' }), [{ name: 'PDF', ext: ['pdf'] }], 'Export');
    } else {
      const svg = await writeSvg({ w: W, h: H, k: 1, prims }, async () => null, d.name);
      await saveFile(`${safe(d.name)}.svg`, new Blob([svg], { type: 'image/svg+xml' }), [{ name: 'SVG', ext: ['svg'] }], 'Export');
    }
  } catch (e) {
    errorToast(e);
  }
}

/** A Gantt chart on one page (A3 wide or longer when it needs to be), or as PNG. */
export async function exportSchedule(s: Schedule, kind: 'pdf' | 'png') {
  try {
    const opts = { day: 16, row: 22, table: 230 };
    const probe = drawGantt(makeCanvas(1, 1).getContext('2d')!, s, { ...screenLook(1), ...opts, print: true });
    if (kind === 'png') {
      const c = makeCanvas(Math.round(probe.w * 2), Math.round(probe.h * 2));
      const g = c.getContext('2d')!;
      g.fillStyle = '#ffffff';
      g.fillRect(0, 0, c.width, c.height);
      g.scale(2, 2);
      drawGantt(g, s, { ...screenLook(2), ...opts, print: true });
      const blob = await new Promise<Blob>((res) => c.toBlob((b) => res(b!), 'image/png'));
      await saveFile(`${safe(s.name)}.png`, blob, [{ name: 'PNG', ext: ['png'] }], 'Export');
      return;
    }
    await prepareFonts();
    const margin = 30, k = 0.75, W = (probe.w + margin * 2) * k, H = (probe.h + margin * 2 + 30) * k;
    const prims = record(W, H, (g) => {
      g.scale(k, k);
      const L = printLook(k);
      L.text(g, s.name, margin, margin, 18, { weight: 700, color: '#000', baseline: 'top' });
      g.translate(margin, margin + 30);
      drawGantt(g, s, { ...printLook(k), ...opts });
    });
    const bytes = await writePdf([{ w: W, h: H, k: 1, prims }], { cmyk: false, title: s.name });
    await saveFile(`${safe(s.name)}.pdf`, new Blob([bytes as BlobPart], { type: 'application/pdf' }), [{ name: 'PDF', ext: ['pdf'] }], 'Export');
  } catch (e) {
    errorToast(e);
  }
}
