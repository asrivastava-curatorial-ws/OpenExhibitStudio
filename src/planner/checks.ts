// Checks of a floor plan: overlaps, blocked clearances, narrow aisles, exits too far, no room to turn a wheelchair,
// exhibits out of reach of the services they need, exits too narrow for the crowd, booth mix-ups; and its figures.

import type { FloorPlan, PlanItem, XY, BoothStatus, ServiceKind } from '../shared/planner';
import { BOOTH_STATUS, SERVICES } from '../shared/planner';
import { outlines, clearanceZone, frontZone, polysOverlap, polyDistance, polyArea, shrink, centroid, inPoly, wallSegments, segmentQuad, dist, bboxOf, closestOnSeg } from './geom';
import { buildGrid, distanceField, roomField, nearestFree, cellOf, centreOf, doorSpan, type Grid } from './grid';
import { boothArea, boothPrice } from './booths';

export type IssueKind = 'overlap' | 'clearance' | 'aisle' | 'exit' | 'turning' | 'service' | 'capacity' | 'booth' | 'access';
export interface Issue { kind: IssueKind; level: 'error' | 'warn' | 'info'; text: string; at: XY; items: string[] }

export interface PlanStats {
  hallArea: number;
  booths: number;
  boothArea: number;
  byStatus: Record<BoothStatus, { count: number; area: number; price: number }>;
  exhibits: number;
  exhibitArea: number;
  visitorsAtOnce: number;
  /** People the free floor holds at the area per person. */
  capacity: number;
  /** People the exits let out at the width per person. */
  exitCapacity: number;
  exits: number;
  longestWalkToExit: number;
  revenue: number | null;
}

export interface CheckResult { issues: Issue[]; stats: PlanStats; grid: Grid; travel: Float64Array | null; room: Float64Array }

type Exhibit = Extract<PlanItem, { type: 'exhibit' }>;
type Booth = Extract<PlanItem, { type: 'booth' }>;
const nameOf = (it: PlanItem): string =>
  it.type === 'booth' ? `Booth ${it.number}` : it.type === 'exhibit' ? it.name : it.type === 'column' ? 'a column' : it.type === 'wall' ? 'a wall' : it.type;
const fmtM = (mm: number) => `${(mm / 1000).toFixed(mm < 10000 ? 2 : 1)} m`;

export function runChecks(plan: FloorPlan, opts: { cell?: number } = {}): CheckResult {
  const c = plan.checks;
  const issues: Issue[] = [];
  const solids: { it: PlanItem; poly: XY[] }[] = [];
  for (const it of plan.items) if (it.type === 'booth' || it.type === 'exhibit' || it.type === 'column') for (const poly of outlines(it)) solids.push({ it, poly });
  const walls: { it: PlanItem; poly: XY[]; seg: [XY, XY] }[] = [];
  for (const it of plan.items) if (it.type === 'wall') for (const seg of wallSegments(it)) walls.push({ it, poly: segmentQuad(seg[0], seg[1], it.thick), seg });

  // Overlaps (touching neighbours do not count).
  for (let i = 0; i < solids.length; i++) {
    const A = shrink(solids[i].poly, 15);
    for (let j = i + 1; j < solids.length; j++) {
      if (solids[i].it.id === solids[j].it.id) continue;
      if (polysOverlap(A, shrink(solids[j].poly, 15))) issues.push({ kind: 'overlap', level: 'error', text: `${nameOf(solids[i].it)} overlaps ${nameOf(solids[j].it)}`, at: centroid(solids[i].poly), items: [solids[i].it.id, solids[j].it.id] });
    }
    for (const w of walls) if (polysOverlap(A, shrink(w.poly, 5))) issues.push({ kind: 'overlap', level: 'error', text: `${nameOf(solids[i].it)} runs into a wall`, at: centroid(solids[i].poly), items: [solids[i].it.id, w.it.id] });
  }

  // Clearances: the space round an exhibit must be free of other things.
  for (const s of solids) {
    if (s.it.type !== 'exhibit') continue;
    const zone = clearanceZone(s.it);
    const front = frontZone(s.it);
    for (const o of solids) {
      if (o.it.id === s.it.id) continue;
      if (polysOverlap(front, shrink(o.poly, 15))) issues.push({ kind: 'clearance', level: 'warn', text: `${nameOf(o.it)} stands where visitors use ${s.it.name}`, at: centroid(o.poly), items: [s.it.id, o.it.id] });
      else if (o.it.type !== 'exhibit' && polysOverlap(zone, shrink(o.poly, 15))) issues.push({ kind: 'clearance', level: 'warn', text: `${nameOf(o.it)} is inside the clearance of ${s.it.name}`, at: centroid(o.poly), items: [s.it.id, o.it.id] });
    }
  }

  // Aisles: gaps a visitor would walk through (wider than 300 mm) narrower than the aisle width.
  const pairs: { a: { it: PlanItem; poly: XY[] }; b: { it: PlanItem; poly: XY[] } }[] = [];
  for (let i = 0; i < solids.length; i++) {
    for (let j = i + 1; j < solids.length; j++) if (solids[i].it.id !== solids[j].it.id) pairs.push({ a: solids[i], b: solids[j] });
    for (const w of walls) pairs.push({ a: solids[i], b: w });
  }
  const seen = new Set<string>();
  for (const { a, b } of pairs) {
    const [la, ha] = bboxOf(a.poly), [lb, hb] = bboxOf(b.poly);
    if (la[0] - hb[0] > c.aisle || lb[0] - ha[0] > c.aisle || la[1] - hb[1] > c.aisle || lb[1] - ha[1] > c.aisle) continue;
    const d = polyDistance(a.poly, b.poly);
    if (d.d < 300 || d.d >= c.aisle - 1) continue;
    const key = [a.it.id, b.it.id].sort().join('|');
    if (seen.has(key)) continue;
    seen.add(key);
    issues.push({ kind: 'aisle', level: 'warn', text: `Aisle ${fmtM(d.d)} wide between ${nameOf(a.it)} and ${nameOf(b.it)} (at least ${fmtM(c.aisle)})`, at: [(d.a[0] + d.b[0]) / 2, (d.a[1] + d.b[1]) / 2], items: [a.it.id, b.it.id] });
  }

  // The floor as cells: walking to the exits, room to turn.
  const cell = opts.cell ?? Math.max(150, Math.min(400, Math.round(Math.sqrt((plan.hall.w * plan.hall.d) / 60000) / 50) * 50));
  const grid = buildGrid(plan, cell);
  const room = roomField(grid);
  const doors = plan.items.filter((x): x is Extract<PlanItem, { type: 'door' }> => x.type === 'door');
  const exits = doors.filter((d) => d.exit);
  const inHall = (p: XY) => p[0] >= 0 && p[1] >= 0 && p[0] <= plan.hall.w && p[1] <= plan.hall.d;
  let travel: Float64Array | null = null;
  let longest = 0;
  const exhibits = plan.items.filter((x): x is Exhibit => x.type === 'exhibit');
  const booths = plan.items.filter((x): x is Booth => x.type === 'booth');
  /** Where a visitor stands to use an item: the free cell nearest its front (exhibits) or its middle (booths). */
  const standAt = (it: Exhibit | Booth): XY => {
    if (it.type === 'exhibit') { const f = frontZone(it); return centroid(f); }
    return centroid(outlines(it)[0]);
  };
  if (!exits.length) issues.push({ kind: 'exit', level: 'error', text: 'No fire exits: mark the exit doors', at: [plan.hall.w / 2, plan.hall.d / 2], items: [] });
  else {
    const sources: number[] = [];
    for (const e of exits) {
      const [a, b] = doorSpan(e);
      for (let k = 0; k <= 8; k++) { const cc = cellOf(grid, [a[0] + ((b[0] - a[0]) * k) / 8, a[1] + ((b[1] - a[1]) * k) / 8]); if (cc >= 0 && !grid.blocked[cc]) sources.push(cc); }
    }
    travel = distanceField(grid, sources);
    // The farthest free floor in the hall.
    let far = -1;
    for (let k = 0; k < travel.length; k++) {
      if (grid.blocked[k] || !isFinite(travel[k]) || !inHall(centreOf(grid, k))) continue;
      if (travel[k] > longest) { longest = travel[k]; far = k; }
    }
    if (far >= 0 && longest > c.exitTravel) issues.push({ kind: 'exit', level: 'error', text: `A walk of ${fmtM(longest)} to the nearest exit (at most ${fmtM(c.exitTravel)})`, at: centreOf(grid, far), items: [] });
  }
  // Every exhibit and booth must be reachable from a door.
  const fromDoors = doors.length ? distanceField(grid, doors.map((d) => nearestFree(grid, d.at))) : null;
  for (const it of [...exhibits, ...booths]) {
    const p = standAt(it), cc = nearestFree(grid, p);
    if (fromDoors && (cc < 0 || !isFinite(fromDoors[cc]))) issues.push({ kind: 'access', level: 'error', text: `${nameOf(it)} cannot be reached from a door`, at: p, items: [it.id] });
    else if (travel && cc >= 0 && isFinite(travel[cc]) && travel[cc] + dist(p, centreOf(grid, cc)) > c.exitTravel) issues.push({ kind: 'exit', level: 'warn', text: `${nameOf(it)} is ${fmtM(travel[cc])} from the nearest exit`, at: p, items: [it.id] });
  }

  // Room to turn a wheelchair near every exhibit (in its front zone, or within a metre of it).
  const need = c.turning / 2;
  for (const e of exhibits) {
    const f = frontZone(e);
    const [lo, hi] = bboxOf(f);
    let ok = false;
    for (let y = lo[1] - 1000; y <= hi[1] + 1000 && !ok; y += cell) for (let x = lo[0] - 1000; x <= hi[0] + 1000 && !ok; x += cell) {
      const cc = cellOf(grid, [x, y]);
      if (cc < 0 || grid.blocked[cc]) continue;
      const q = centreOf(grid, cc);
      if (room[cc] >= need && (inPoly(q, f) || polyDistance([q], f).d <= 1000)) ok = true;
    }
    if (!ok) issues.push({ kind: 'turning', level: 'warn', text: `No room to turn a wheelchair (${fmtM(c.turning)} circle) in front of ${e.name}`, at: centroid(f), items: [e.id] });
  }

  // Services within reach.
  const points = plan.items.filter((x): x is Extract<PlanItem, { type: 'service' }> => x.type === 'service');
  for (const e of exhibits) {
    const fp = outlines(e)[0];
    for (const k of e.services) {
      const near = points.filter((s) => s.kind === k).map((s) => (inPoly(s.at, fp) ? 0 : Math.min(...fp.map((_, i) => closestOnSeg(s.at, fp[i], fp[(i + 1) % fp.length]).d))));
      const best = near.length ? Math.min(...near) : Infinity;
      if (best > c.serviceReach) issues.push({ kind: 'service', level: 'warn', text: `${e.name} needs ${label(k)}: ${isFinite(best) ? `the nearest is ${fmtM(best)} away` : 'there is none on the plan'}`, at: e.at, items: [e.id] });
    }
  }

  // Booths: numbers, exhibitors.
  const numbers = new Map<string, Booth[]>();
  for (const b of booths) numbers.set(b.number, [...(numbers.get(b.number) ?? []), b]);
  for (const [n, list] of numbers) if (list.length > 1) issues.push({ kind: 'booth', level: 'error', text: `${list.length} booths are numbered ${n}`, at: list[1].at, items: list.map((b) => b.id) });
  for (const b of booths) {
    if (b.exhibitor && b.status === 'free') issues.push({ kind: 'booth', level: 'warn', text: `Booth ${b.number} has an exhibitor but is marked free`, at: centroid(outlines(b)[0]), items: [b.id] });
    if (!b.exhibitor && (b.status === 'allotted' || b.status === 'reserved')) issues.push({ kind: 'booth', level: 'info', text: `Booth ${b.number} is ${b.status} without an exhibitor`, at: centroid(outlines(b)[0]), items: [b.id] });
    if (b.exhibitor && !plan.exhibitors.some((x) => x.id === b.exhibitor)) issues.push({ kind: 'booth', level: 'warn', text: `Booth ${b.number}'s exhibitor is not in the list`, at: centroid(outlines(b)[0]), items: [b.id] });
  }

  // Figures and capacity.
  const byStatus = Object.fromEntries(BOOTH_STATUS.map((s) => [s.status, { count: 0, area: 0, price: 0 }])) as PlanStats['byStatus'];
  let revenue: number | null = null;
  for (const b of booths) {
    const s = byStatus[b.status] ?? byStatus.free;
    s.count++;
    s.area += boothArea(b);
    const pr = boothPrice(plan, b);
    if (pr !== null) { s.price += pr; if (b.status !== 'free') revenue = (revenue ?? 0) + pr; }
  }
  const hallArea = (plan.hall.w * plan.hall.d) / 1e6;
  const solidArea = solids.reduce((a, s) => a + polyArea(s.poly), 0) / 1e6;
  const capacity = Math.floor(Math.max(0, hallArea - solidArea) / c.areaPerPerson);
  const exitWidth = exits.reduce((a, e) => a + e.width, 0);
  const exitCapacity = Math.floor(exitWidth / c.exitWidthPerPerson);
  if (exits.length && exitCapacity < capacity) issues.push({ kind: 'capacity', level: 'warn', text: `The exits (${fmtM(exitWidth)} in all) let out about ${exitCapacity} people; the floor holds ${capacity}`, at: exits[0].at, items: exits.map((e) => e.id) });
  if (exits.length === 1 && capacity > 60) issues.push({ kind: 'exit', level: 'warn', text: `Only one exit for ${capacity} people: add a second`, at: exits[0].at, items: [exits[0].id] });
  const visitorsAtOnce = exhibits.reduce((a, e) => a + e.visitors, 0);
  const stats: PlanStats = {
    hallArea, booths: booths.length, boothArea: booths.reduce((a, b) => a + boothArea(b), 0), byStatus, exhibits: exhibits.length,
    exhibitArea: exhibits.reduce((a, e) => a + polyArea(outlines(e)[0]), 0) / 1e6, visitorsAtOnce, capacity, exitCapacity, exits: exits.length, longestWalkToExit: longest, revenue,
  };
  return { issues, stats, grid, travel, room };
}

const label = (k: ServiceKind) => SERVICES.find((s) => s.kind === k)?.label.toLowerCase() ?? k;
