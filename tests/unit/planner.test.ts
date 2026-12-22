import { describe, expect, test } from 'vitest';
import { newPlan, newDiagram, newSchedule, CATALOGUE, type FloorPlan, type PlanItem, type DNode } from '../../src/shared/planner';
import { runChecks } from '../../src/planner/checks';
import { boothRows, openSides, boothPrice, boothsCsv, exhibitorsFromCsv } from '../../src/planner/booths';
import { buildGrid, route, pathLength } from '../../src/planner/grid';
import { polyDistance, rectCorners, hitItem, clearanceZone } from '../../src/planner/geom';
import { arrangeTree, arrangeLayers, edgeRoute, addNext } from '../../src/planner/diagram';
import { plan as planSchedule, groupDone, scheduleCsv } from '../../src/planner/gantt';

/** A hall 20 × 12 m with walls round it, an entrance and a fire exit. */
function hall(): FloorPlan {
  const p = newPlan('Hall');
  p.hall = { w: 20000, d: 12000 };
  p.items = [
    { id: 'W', type: 'wall', pts: [[0, 0], [20000, 0], [20000, 12000], [0, 12000]], closed: true, thick: 200 },
    { id: 'D1', type: 'door', at: [3000, 12000], width: 1800, rot: 0, name: 'Entrance' },
    { id: 'D2', type: 'door', at: [20000, 6000], width: 1200, rot: 90, exit: true, name: 'Exit' },
    { id: 'D3', type: 'door', at: [0, 6000], width: 1200, rot: 90, exit: true, name: 'Exit 2' },
  ];
  return p;
}
const exhibit = (id: string, at: [number, number], extra: Partial<Extract<PlanItem, { type: 'exhibit' }>> = {}): PlanItem =>
  ({ id, type: 'exhibit', at, w: 2000, d: 1000, rot: 0, name: id, clearance: 800, front: 1500, visitors: 6, services: [], ...extra });

describe('floor plan checks', () => {
  test('a clean hall passes; figures add up', () => {
    const p = hall();
    p.items.push(exhibit('Water table', [10000, 5000], { services: ['water'] }), { id: 'S', type: 'service', at: [10000, 3800], kind: 'water' });
    const r = runChecks(p);
    expect(r.issues.map((i) => i.text)).toEqual([]);
    expect(r.stats.hallArea).toBe(240);
    expect(r.stats.exits).toBe(2);
    expect(r.stats.capacity).toBeGreaterThan(140);
    // The far corners of the middle: about 10 m across and 6 m along to an exit.
    expect(r.stats.longestWalkToExit).toBeGreaterThan(10000);
    expect(r.stats.longestWalkToExit).toBeLessThan(14000);
  });

  test('narrow aisles, blocked clearances, overlaps, missing services and exits too far are found', () => {
    const p = hall();
    p.checks.exitTravel = 8000;
    p.items.push(
      exhibit('A', [6000, 4000], { services: ['power'] }),
      // 1 m to the right of A: an aisle too narrow (1.8 m needed).
      exhibit('B', [9000, 4000]),
      // In A's front zone (A's front is its +y side: y 4500…6000).
      { id: 'C1', type: 'column', at: [6000, 5500], w: 400, d: 400 },
      // Overlapping B.
      { id: 'B1', type: 'booth', at: [9500, 3000], w: 3000, d: 3000, rot: 0, number: '1', status: 'free' },
    );
    const r = runChecks(p);
    const kinds = r.issues.map((i) => i.kind);
    expect(kinds).toContain('aisle');
    expect(kinds).toContain('clearance');
    expect(kinds).toContain('overlap');
    expect(r.issues.find((i) => i.kind === 'service')!.text).toMatch(/A needs power: there is none/);
    expect(r.issues.some((i) => i.kind === 'exit' && /walk of/.test(i.text))).toBe(true);
  });

  test('no exit, an exhibit walled in, no room to turn, duplicate booth numbers', () => {
    const p = hall();
    p.items = p.items.filter((i) => i.id !== 'D2' && i.id !== 'D3');
    p.items.push(
      exhibit('Inside', [15000, 3000]),
      { id: 'box', type: 'wall', pts: [[13000, 1000], [17000, 1000], [17000, 6000], [13000, 6000]], closed: true, thick: 150 },
      // A long exhibit hemmed in by a wall 1 m in front of it.
      exhibit('Tight', [5000, 3000], { w: 4000, d: 600, front: 800, clearance: 300 }),
      { id: 'tw', type: 'wall', pts: [[2500, 4400], [7500, 4400]], thick: 150 },
      { id: 'tw2', type: 'wall', pts: [[2500, 1500], [2500, 4400]], thick: 150 },
      { id: 'tw3', type: 'wall', pts: [[7500, 1500], [7500, 4400]], thick: 150 },
      { id: 'b1', type: 'booth', at: [9000, 8000], w: 2000, d: 2000, rot: 0, number: '7', status: 'free' },
      { id: 'b2', type: 'booth', at: [11000, 8000], w: 2000, d: 2000, rot: 0, number: '7', status: 'free' },
    );
    const r = runChecks(p);
    expect(r.issues.some((i) => i.kind === 'exit' && /No fire exits/.test(i.text))).toBe(true);
    expect(r.issues.some((i) => i.kind === 'access' && /Inside cannot be reached/.test(i.text))).toBe(true);
    expect(r.issues.some((i) => i.kind === 'turning' && /Tight/.test(i.text))).toBe(true);
    expect(r.issues.some((i) => i.kind === 'booth' && /2 booths are numbered 7/.test(i.text))).toBe(true);
  });

  test('a route goes round a wall and through the door', () => {
    const p = hall();
    p.items.push({ id: 'mid', type: 'wall', pts: [[10000, 0], [10000, 9000]], thick: 200 });
    const g = buildGrid(p, 200);
    const r = route(g, [5000, 4000], [15000, 4000])!;
    expect(r).not.toBeNull();
    // Round the end of the wall (it stops at y 9000): two diagonal legs, not 10 m straight across.
    expect(pathLength(r)).toBeGreaterThan(2 * Math.hypot(5000, 5000));
    expect(pathLength(r)).toBeLessThan(15500);
    expect(r.some((q) => q[1] > 9000)).toBe(true);
  });
});

describe('booths', () => {
  test('rows back to back; open sides make inline, corner and island booths; prices', () => {
    const p = hall();
    const rows = boothRows({ at: [2000, 2000], rows: 2, cols: 4, w: 3000, d: 3000, aisle: 3000, backToBack: true });
    p.items.push(...rows);
    expect(rows.map((b) => b.number)).toEqual(['1', '2', '3', '4', '5', '6', '7', '8']);
    expect(rows[4].at).toEqual([2000, 5000]);
    const kind = (i: number) => openSides(p, rows[i]).kind;
    expect(kind(1)).toBe('inline');
    expect(kind(0)).toBe('corner');
    const island = { id: 'I', type: 'booth' as const, at: [15000, 3000] as [number, number], w: 3000, d: 3000, rot: 0, number: '9', status: 'free' as const };
    p.items.push(island);
    expect(openSides(p, island).kind).toBe('island');
    p.pricing = { currency: '₹', perM2: 1000, premium: 10 };
    expect(boothPrice(p, rows[1])).toBe(9000);
    expect(boothPrice(p, rows[0])).toBe(9900);
    expect(boothPrice(p, island)).toBe(11700);
    rows[0].status = 'reserved';
    p.exhibitors.push({ id: 'X', name: 'Lantern Lane Science Club', category: 'School' });
    rows[0].exhibitor = 'X';
    const csv = boothsCsv(p);
    expect(csv.split('\n')[1]).toBe('1,3,3,9.00,2,corner,reserved,Lantern Lane Science Club,School,9900,');
    const r = runChecks(p);
    expect(r.stats.byStatus.reserved).toEqual({ count: 1, area: 9, price: 9900 });
    expect(r.stats.revenue).toBe(9900);
  });

  test('exhibitors from a spreadsheet', () => {
    const list = exhibitorsFromCsv('Organisation;Category;Contact;E-mail;Area (m2)\n"Kestrel Hill Makers";Club;R. Rao;makers@example.org;9\nCopperleaf Robotics;School;;;18\n');
    expect(list).toEqual([
      { name: 'Kestrel Hill Makers', category: 'Club', contact: 'R. Rao', email: 'makers@example.org', phone: undefined, wants: 9, notes: undefined },
      { name: 'Copperleaf Robotics', category: 'School', contact: undefined, email: undefined, phone: undefined, wants: 18, notes: undefined },
    ]);
  });

  test('geometry: distances, clearance zones and picking', () => {
    const a = rectCorners([0, 0], 1000, 1000, 0, false), b = rectCorners([1500, 0], 1000, 1000, 0, false);
    expect(polyDistance(a, b).d).toBeCloseTo(500, 6);
    const e = exhibit('E', [0, 0]) as Extract<PlanItem, { type: 'exhibit' }>;
    const z = clearanceZone(e);
    // 2000 × 1000 grown by 800, and 1500 in front (+y).
    expect(z.map((q) => q.map((v) => Math.round(v)))).toEqual([[-1800, -1300], [1800, -1300], [1800, 2000], [-1800, 2000]]);
    const p = hall();
    p.items.push(e);
    expect(hitItem(p, [100, 100], 50)?.id).toBe('E');
    expect(hitItem(p, [19950, 6000], 100)?.id).toBe('D2');
    expect(CATALOGUE.length).toBeGreaterThan(15);
  });
});

describe('diagrams', () => {
  const node = (id: string, x = 0, y = 0): DNode => ({ id, shape: 'process', x, y, w: 100, h: 50, text: id });
  test('an org chart: parents centred over their children', () => {
    const d = newDiagram('Team', 'org');
    d.nodes = [node('boss'), node('a', 0), node('b', 200), node('c', 400), node('a1', 0)];
    d.edges = [['boss', 'a'], ['boss', 'b'], ['boss', 'c'], ['a', 'a1']].map(([from, to], i) => ({ id: `e${i}`, from, to, style: 'orthogonal', arrow: 'none' }));
    const pos = arrangeTree(d);
    const cx = (id: string) => pos.get(id)![0] + 50;
    expect(cx('boss')).toBeCloseTo((cx('a') + cx('c')) / 2, 6);
    expect(pos.get('a1')![1]).toBeGreaterThan(pos.get('a')![1]);
    expect(cx('a1')).toBeCloseTo(cx('a'), 6);
    expect(pos.get('a')![1]).toBe(pos.get('c')![1]);
  });

  test('a flowchart in layers, a loop back left out; connectors leave square', () => {
    const d = newDiagram('Flow', 'flowchart');
    d.nodes = [node('start'), node('ask', 0, 100), node('yes', 0, 200), node('no', 200, 200), node('end', 0, 300)];
    d.edges = [['start', 'ask'], ['ask', 'yes'], ['ask', 'no'], ['yes', 'end'], ['no', 'ask']].map(([from, to], i) => ({ id: `e${i}`, from, to, style: 'orthogonal', arrow: 'end' }));
    const pos = arrangeLayers(d);
    const y = (id: string) => pos.get(id)![1];
    expect(y('start')).toBeLessThan(y('ask'));
    expect(y('ask')).toBeLessThan(y('yes'));
    expect(y('yes')).toBe(y('no'));
    expect(y('end')).toBeGreaterThan(y('yes'));
    for (const [id, p] of pos) { const n = d.nodes.find((x) => x.id === id)!; n.x = p[0]; n.y = p[1]; }
    const r = edgeRoute(d, d.edges[1]);
    for (let i = 1; i < r.length; i++) expect(r[i][0] === r[i - 1][0] || r[i][1] === r[i - 1][1]).toBe(true);
    const { node: n2, edge } = addNext(d, d.nodes[4], 'bottom');
    expect(n2.y).toBeGreaterThan(d.nodes[4].y + d.nodes[4].h);
    expect(edge.from).toBe('end');
  });
});

describe('schedules', () => {
  test('tasks wait for others over working days; the critical path; groups span their tasks', () => {
    const s = newSchedule('Build-up', '2026-12-21');
    s.tasks = [
      { id: 'g', name: 'Hall', start: '2026-12-21', days: 0, done: 0, after: [], group: true },
      { id: 'a', name: 'Floor marking', start: '2026-12-21', days: 2, done: 100, after: [], parent: 'g' },
      { id: 'b', name: 'Booth walls', start: '2026-12-21', days: 3, done: 50, after: ['a'], parent: 'g' },
      { id: 'c', name: 'Power', start: '2026-12-21', days: 1, done: 0, after: ['a'], parent: 'g' },
      { id: 'd', name: 'Exhibits in', start: '2026-12-21', days: 2, done: 0, after: ['g'] },
      { id: 'm', name: 'Opening', start: '2026-12-21', days: 0, done: 0, after: ['d'] },
    ];
    const p = planSchedule(s);
    const t = (id: string) => p.tasks.get(id)!;
    expect(t('a')).toMatchObject({ start: '2026-12-21', end: '2026-12-22', critical: true });
    // Wednesday to Friday.
    expect(t('b')).toMatchObject({ start: '2026-12-23', end: '2026-12-25', critical: true });
    expect(t('c')).toMatchObject({ start: '2026-12-23', end: '2026-12-23', slack: 2, critical: false });
    // After the whole group: the next Monday (Saturday and Sunday are not worked).
    expect(t('d')).toMatchObject({ start: '2026-12-28', end: '2026-12-29', critical: true });
    expect(t('m').start).toBe('2026-12-30');
    expect(t('g')).toMatchObject({ start: '2026-12-21', end: '2026-12-25' });
    expect(groupDone(s, 'g')).toBe(Math.round((2 * 100 + 3 * 50 + 1 * 0) / 6));
    expect(scheduleCsv(s).split('\n')[2]).toBe('  Floor marking,2026-12-21,2026-12-22,2,100,,,0,yes');
    // A holiday moves everything after it.
    s.holidays = ['2026-12-24'];
    expect(planSchedule(s).tasks.get('b')!.end).toBe('2026-12-28');
  });
});
