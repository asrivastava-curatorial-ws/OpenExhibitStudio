// Diagrams: where connectors leave and arrive, their routes (orthogonal, straight, curved), and automatic
// arrangement: trees (org charts, mind maps) and layers (flowcharts).

import { newId } from '../shared/model';
import type { DEdge, DNode, DShape, DSide, Diagram, XY } from '../shared/planner';

/** Shapes that are not part of the flow (they do not take part in arranging). */
const BACKGROUND = new Set<DShape>(['lane', 'container', 'text', 'note']);

export function port(n: DNode, side: DSide): XY {
  switch (side) {
    case 'top': return [n.x + n.w / 2, n.y];
    case 'bottom': return [n.x + n.w / 2, n.y + n.h];
    case 'left': return [n.x, n.y + n.h / 2];
    default: return [n.x + n.w, n.y + n.h / 2];
  }
}

const OUT: Record<DSide, XY> = { top: [0, -1], bottom: [0, 1], left: [-1, 0], right: [1, 0] };

/** The sides a connector should use between two nodes, by where they are relative to each other (trees always
 *  go from a parent's lower or right side to the child's upper or left side). */
export function autoSides(a: DNode, b: DNode, direction: 'down' | 'right', tree = false): [DSide, DSide] {
  const ax = a.x + a.w / 2, ay = a.y + a.h / 2, bx = b.x + b.w / 2, by = b.y + b.h / 2;
  const dx = bx - ax, dy = by - ay;
  if (tree) {
    if (direction === 'down') return dy >= 0 ? ['bottom', 'top'] : ['top', 'bottom'];
    return dx >= 0 ? ['right', 'left'] : ['left', 'right'];
  }
  const vertical = direction === 'down' ? Math.abs(dy) >= Math.abs(dx) * 0.6 : Math.abs(dy) > Math.abs(dx) * 1.6;
  if (vertical) return dy >= 0 ? ['bottom', 'top'] : ['top', 'bottom'];
  return dx >= 0 ? ['right', 'left'] : ['left', 'right'];
}

/** Whether a route runs through a node other than its own two ends. */
function crosses(d: Diagram, pts: XY[], a: DNode, b: DNode): boolean {
  for (const n of d.nodes) {
    if (n.id === a.id || n.id === b.id || BACKGROUND.has(n.shape)) continue;
    const x0 = n.x + 2, y0 = n.y + 2, x1 = n.x + n.w - 2, y1 = n.y + n.h - 2;
    for (let i = 1; i < pts.length; i++) {
      const [p, q] = [pts[i - 1], pts[i]];
      // Square routes: each leg is horizontal or vertical.
      if (Math.abs(p[0] - q[0]) < 1e-6) { if (p[0] > x0 && p[0] < x1 && Math.max(p[1], q[1]) > y0 && Math.min(p[1], q[1]) < y1) return true; }
      else if (Math.abs(p[1] - q[1]) < 1e-6) { if (p[1] > y0 && p[1] < y1 && Math.max(p[0], q[0]) > x0 && Math.min(p[0], q[0]) < x1) return true; }
    }
  }
  return false;
}

/** The points a connector passes through. Orthogonal ones leave and arrive square to their sides, and go round
 *  shapes in the way when another pair of sides lets them. */
export function edgeRoute(d: Diagram, e: DEdge): XY[] {
  const a = d.nodes.find((n) => n.id === e.from), b = d.nodes.find((n) => n.id === e.to);
  if (!a || !b) return [];
  const [sa, sb] = autoSides(a, b, d.direction, d.type === 'org' || d.type === 'mind');
  const s1 = e.fromSide ?? sa, s2 = e.toSide ?? sb;
  if (e.style !== 'orthogonal') return [port(a, s1), port(b, s2)];
  const first = squareRoute(a, b, s1, s2);
  if (e.fromSide || e.toSide || !crosses(d, first, a, b)) return first;
  const tries: [DSide, DSide][] = [['right', 'right'], ['left', 'left'], ['right', 'top'], ['left', 'top'], ['bottom', 'right'], ['bottom', 'left'], ['right', 'left'], ['left', 'right']];
  for (const [x, y] of tries) {
    const r = squareRoute(a, b, x, y);
    if (!crosses(d, r, a, b)) return r;
  }
  return first;
}

function squareRoute(a: DNode, b: DNode, s1: DSide, s2: DSide): XY[] {
  const p = port(a, s1), q = port(b, s2);
  const stub = 18;
  const p1: XY = [p[0] + OUT[s1][0] * stub, p[1] + OUT[s1][1] * stub], q1: XY = [q[0] + OUT[s2][0] * stub, q[1] + OUT[s2][1] * stub];
  const vert1 = s1 === 'top' || s1 === 'bottom', vert2 = s2 === 'top' || s2 === 'bottom';
  let mid: XY[];
  if (vert1 && vert2) {
    // Both out of the same side: round the outside of both.
    const y = s1 === s2 ? (s1 === 'bottom' ? Math.max(p1[1], q1[1]) : Math.min(p1[1], q1[1])) : (p1[1] + q1[1]) / 2;
    // Going backwards (out of the bottom, into a top above): round the side.
    mid = (s1 === 'bottom' && q1[1] < p1[1]) || (s1 === 'top' && q1[1] > p1[1]) ? [[p1[0], p1[1]], [Math.max(a.x + a.w, b.x + b.w) + 30, p1[1]], [Math.max(a.x + a.w, b.x + b.w) + 30, q1[1]], [q1[0], q1[1]]] : [[p1[0], y], [q1[0], y]];
  } else if (!vert1 && !vert2) {
    const x = s1 === s2 ? (s1 === 'right' ? Math.max(p1[0], q1[0]) : Math.min(p1[0], q1[0])) : (p1[0] + q1[0]) / 2;
    mid = (s1 === 'right' && q1[0] < p1[0]) || (s1 === 'left' && q1[0] > p1[0]) ? [[p1[0], p1[1]], [p1[0], Math.max(a.y + a.h, b.y + b.h) + 30], [q1[0], Math.max(a.y + a.h, b.y + b.h) + 30], [q1[0], q1[1]]] : [[x, p1[1]], [x, q1[1]]];
  } else if (vert1) mid = [[p1[0], q1[1]]];
  else mid = [[q1[0], p1[1]]];
  const pts: XY[] = [p, p1, ...mid, q1, q];
  // Drop points in line with their neighbours.
  const out: XY[] = [pts[0]];
  for (let i = 1; i < pts.length - 1; i++) {
    const o = out[out.length - 1], c = pts[i], n = pts[i + 1];
    if (Math.abs((c[0] - o[0]) * (n[1] - o[1]) - (c[1] - o[1]) * (n[0] - o[0])) < 1e-6 && Math.hypot(c[0] - o[0], c[1] - o[1]) > 1e-6) continue;
    out.push(c);
  }
  out.push(pts[pts.length - 1]);
  return out;
}

/** The middle of a route (for the connector's label). */
export function routeMiddle(pts: XY[]): XY {
  let total = 0;
  for (let i = 1; i < pts.length; i++) total += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  let half = total / 2;
  for (let i = 1; i < pts.length; i++) {
    const l = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    if (half <= l) { const t = half / (l || 1); return [pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * t, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * t]; }
    half -= l;
  }
  return pts[0] ?? [0, 0];
}

function flowNodes(d: Diagram) {
  return d.nodes.filter((n) => !BACKGROUND.has(n.shape));
}

/** Arranges a tree (org charts, mind maps): each parent centred over its children, subtrees side by side. */
export function arrangeTree(d: Diagram, gap: [number, number] = [40, 70]): Map<string, XY> {
  const nodes = flowNodes(d), ids = new Set(nodes.map((n) => n.id));
  const kids = new Map<string, string[]>(), hasParent = new Set<string>();
  for (const e of d.edges) {
    if (!ids.has(e.from) || !ids.has(e.to) || hasParent.has(e.to) || e.from === e.to) continue;
    hasParent.add(e.to);
    kids.set(e.from, [...(kids.get(e.from) ?? []), e.to]);
  }
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const across = d.direction === 'down' ? (n: DNode) => n.w : (n: DNode) => n.h;
  const along = d.direction === 'down' ? (n: DNode) => n.h : (n: DNode) => n.w;
  // Children keep their current order across the tree.
  for (const [k, list] of kids) list.sort((a, b) => (d.direction === 'down' ? byId.get(a)!.x - byId.get(b)!.x : byId.get(a)!.y - byId.get(b)!.y));
  const width = new Map<string, number>();
  const seen = new Set<string>();
  const measure = (id: string): number => {
    if (seen.has(id)) return 0;
    seen.add(id);
    const ch = kids.get(id) ?? [];
    const sum = ch.reduce((a, c, i) => a + measure(c) + (i ? gap[0] : 0), 0);
    const w = Math.max(across(byId.get(id)!), sum);
    width.set(id, w);
    return w;
  };
  // Depth offsets: each level as deep as its deepest node.
  const levelOf = new Map<string, number>();
  const level = (id: string, l: number, guard = new Set<string>()) => {
    if (guard.has(id)) return;
    guard.add(id);
    levelOf.set(id, l);
    for (const c of kids.get(id) ?? []) level(c, l + 1, guard);
  };
  const roots = nodes.filter((n) => !hasParent.has(n.id)).sort((a, b) => (d.direction === 'down' ? a.x - b.x : a.y - b.y));
  for (const r of roots) { measure(r.id); level(r.id, 0); }
  const depth: number[] = [];
  for (const [id, l] of levelOf) depth[l] = Math.max(depth[l] ?? 0, along(byId.get(id)!));
  const offset: number[] = [];
  depth.forEach((h, i) => (offset[i] = i ? offset[i - 1] + depth[i - 1] + gap[1] : 0));
  const out = new Map<string, XY>();
  const place = (id: string, start: number, guard = new Set<string>()) => {
    if (guard.has(id)) return;
    guard.add(id);
    const n = byId.get(id)!, w = width.get(id) ?? across(n), l = levelOf.get(id) ?? 0;
    const ch = kids.get(id) ?? [];
    const sum = ch.reduce((a, c, i) => a + (width.get(c) ?? 0) + (i ? gap[0] : 0), 0);
    let s = start + (w - sum) / 2;
    for (const c of ch) { place(c, s, guard); s += (width.get(c) ?? 0) + gap[0]; }
    const centre = start + w / 2;
    out.set(id, d.direction === 'down' ? [centre - n.w / 2, offset[l] + (depth[l] - n.h) / 2] : [offset[l] + (depth[l] - n.w) / 2, centre - n.h / 2]);
  };
  let s = 0;
  for (const r of roots) { place(r.id, s); s += (width.get(r.id) ?? 0) + gap[0] * 2; }
  return out;
}

/** Arranges a flowchart in layers: each step below the steps it follows (loops back left as they are), steps
 *  in a layer ordered to keep connectors short. */
export function arrangeLayers(d: Diagram, gap: [number, number] = [50, 60]): Map<string, XY> {
  const nodes = flowNodes(d), ids = new Set(nodes.map((n) => n.id));
  const edges = d.edges.filter((e) => ids.has(e.from) && ids.has(e.to) && e.from !== e.to);
  // Back edges (that close loops) found by a depth-first walk from the starts are left out of the layering.
  const outs = new Map<string, string[]>();
  for (const e of edges) outs.set(e.from, [...(outs.get(e.from) ?? []), e.to]);
  const state = new Map<string, number>(), back = new Set<string>();
  const ins = new Map<string, number>();
  for (const e of edges) ins.set(e.to, (ins.get(e.to) ?? 0) + 1);
  const dfs = (id: string) => {
    state.set(id, 1);
    for (const t of outs.get(id) ?? []) {
      if (state.get(t) === 1) back.add(`${id}>${t}`);
      else if (!state.get(t)) dfs(t);
    }
    state.set(id, 2);
  };
  const starts = [...nodes].sort((a, b) => (ins.get(a.id) ?? 0) - (ins.get(b.id) ?? 0) || a.y - b.y || a.x - b.x);
  for (const n of starts) if (!state.get(n.id)) dfs(n.id);
  const fwd = edges.filter((e) => !back.has(`${e.from}>${e.to}`));
  const layer = new Map<string, number>(nodes.map((n) => [n.id, 0]));
  for (let pass = 0; pass < nodes.length; pass++) {
    let moved = false;
    for (const e of fwd) if (layer.get(e.to)! < layer.get(e.from)! + 1) { layer.set(e.to, layer.get(e.from)! + 1); moved = true; }
    if (!moved) break;
  }
  const layers: string[][] = [];
  for (const n of nodes) (layers[layer.get(n.id)!] ??= []).push(n.id);
  for (const l of layers) l?.sort((a, b) => { const A = nodes.find((n) => n.id === a)!, B = nodes.find((n) => n.id === b)!; return d.direction === 'down' ? A.x - B.x : A.y - B.y; });
  // Barycentre sweeps: order each layer by where the steps it follows are.
  const pos = new Map<string, number>();
  const index = () => layers.forEach((l) => l?.forEach((id, i) => pos.set(id, i)));
  index();
  for (let sweep = 0; sweep < 4; sweep++) {
    for (let li = 1; li < layers.length; li++) {
      const l = layers[li];
      if (!l) continue;
      const bary = (id: string) => { const ps = fwd.filter((e) => e.to === id).map((e) => pos.get(e.from)!); return ps.length ? ps.reduce((a, b) => a + b, 0) / ps.length : pos.get(id)!; };
      l.sort((a, b) => bary(a) - bary(b));
      l.forEach((id, i) => pos.set(id, i));
    }
  }
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const across = (n: DNode) => (d.direction === 'down' ? n.w : n.h), along = (n: DNode) => (d.direction === 'down' ? n.h : n.w);
  const widths = layers.map((l) => (l ?? []).reduce((a, id, i) => a + across(byId.get(id)!) + (i ? gap[0] : 0), 0));
  const widest = Math.max(0, ...widths);
  const out = new Map<string, XY>();
  let depthAt = 0;
  layers.forEach((l, li) => {
    if (!l) return;
    const deep = Math.max(...l.map((id) => along(byId.get(id)!)));
    let s = (widest - widths[li]) / 2;
    for (const id of l) {
      const n = byId.get(id)!;
      out.set(id, d.direction === 'down' ? [s, depthAt + (deep - n.h) / 2] : [depthAt + (deep - n.w) / 2, s]);
      s += across(n) + gap[0];
    }
    depthAt += deep + gap[1];
  });
  return out;
}

/** Arranges a diagram by its type (org charts and mind maps as trees, the rest in layers), keeping it where it was. */
export function arrange(d: Diagram): Map<string, XY> {
  const pos = d.type === 'org' || d.type === 'mind' ? arrangeTree(d) : arrangeLayers(d);
  const nodes = flowNodes(d);
  if (!nodes.length) return pos;
  const x0 = Math.min(...nodes.map((n) => n.x)), y0 = Math.min(...nodes.map((n) => n.y));
  const nx = Math.min(...[...pos.values()].map((p) => p[0])), ny = Math.min(...[...pos.values()].map((p) => p[1]));
  for (const [id, p] of pos) pos.set(id, [Math.round(p[0] - nx + x0), Math.round(p[1] - ny + y0)]);
  return pos;
}

export const SHAPE_SIZE: Partial<Record<DShape, [number, number]>> = {
  decision: [150, 100], terminator: [150, 56], circle: [90, 90], card: [190, 74], person: [90, 110], note: [160, 100], text: [160, 40],
  lane: [900, 200], container: [400, 300], database: [120, 90], ellipse: [150, 80], triangle: [120, 100], hexagon: [150, 80], cloud: [170, 100], delay: [140, 70],
};

/** A new node next to another, joined to it (the way diagrams grow: add after, add below, add a sibling). */
export function addNext(d: Diagram, from: DNode, side: DSide, shape: DShape = from.shape, text = ''): { node: DNode; edge: DEdge } {
  const [w, h] = SHAPE_SIZE[shape] ?? [150, 64];
  const gap = 60;
  const cx = from.x + from.w / 2, cy = from.y + from.h / 2;
  let x = cx - w / 2, y = cy - h / 2;
  if (side === 'bottom') y = from.y + from.h + gap;
  else if (side === 'top') y = from.y - gap - h;
  else if (side === 'right') x = from.x + from.w + gap;
  else x = from.x - gap - w;
  // Do not land on another node: step along until free.
  const free = (px: number, py: number) => !d.nodes.some((n) => !BACKGROUND.has(n.shape) && px < n.x + n.w + 10 && px + w > n.x - 10 && py < n.y + n.h + 10 && py + h > n.y - 10);
  for (let k = 0; k < 40 && !free(x, y); k++) {
    if (side === 'bottom' || side === 'top') x += w + 30;
    else y += h + 30;
  }
  const node: DNode = { id: newId('N'), shape, x: Math.round(x), y: Math.round(y), w, h, text };
  const edge: DEdge = { id: newId('E'), from: from.id, to: node.id, style: d.type === 'mind' ? 'curved' : 'orthogonal', arrow: d.type === 'org' || d.type === 'mind' ? 'none' : 'end' };
  return { node, edge };
}
