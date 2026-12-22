// Shaping with curves kept (paper.js): weld, trim, intersect, simplify, front minus back, back minus front,
// boundary; contours and outlines turned into objects (paperjs-offset); break apart; smart fill; knife; eraser.
// Paths come and go as SVG path data in page coordinates.

import paper from 'paper';
import { PaperOffset } from 'paperjs-offset';

let scope: paper.PaperScope | null = null;
function S(): paper.PaperScope {
  if (!scope) {
    scope = new paper.PaperScope();
    scope.setup(new scope.Size(1, 1));
  }
  scope.activate();
  return scope;
}

export function item(d: string): paper.PathItem {
  const s = S();
  return new s.CompoundPath({ pathData: d || 'M0 0', insert: false });
}

export function dOf(it: paper.PathItem | null | undefined): string {
  if (!it) return '';
  return it.pathData.replace(/(\d)\.(\d{3})\d+/g, '$1.$2');
}

const opts = { insert: false };

/** One outline of all (the first's look is kept by the caller). */
export function weld(ds: string[]): string {
  let acc: paper.PathItem | null = null;
  for (const d of ds) acc = acc ? acc.unite(item(d), opts) : item(d);
  return dOf(acc);
}

/** The target with every cutter taken away. */
export function trim(target: string, cutters: string[]): string {
  let acc = item(target);
  for (const c of cutters) acc = acc.subtract(item(c), opts);
  return dOf(acc);
}

/** Where all the paths overlap. */
export function intersect(ds: string[]): string {
  let acc: paper.PathItem | null = null;
  for (const d of ds) acc = acc ? acc.intersect(item(d), opts) : item(d);
  return dOf(acc);
}

/** Simplify: each object (back to front) loses what the objects in front of it cover. */
export function simplify(backToFront: string[]): string[] {
  return backToFront.map((d, i) => trim(d, backToFront.slice(i + 1)));
}

export const frontMinusBack = (front: string, backs: string[]) => trim(front, backs);
export const backMinusFront = (back: string, fronts: string[]) => trim(back, fronts);

/** The outline around everything selected (a new object; the originals stay). */
export const boundary = (ds: string[]) => weld(ds);

/** A contour at a distance (outwards > 0, inwards < 0). */
export function offset(d: string, dist: number, join: 'miter' | 'round' | 'bevel' = 'round', miter = 4): string {
  if (!dist) return d;
  const r = PaperOffset.offset(item(d) as any, dist, { join, limit: miter, insert: false }) as paper.PathItem;
  return dOf(r);
}

/** An outline made into a filled object of its own (Convert outline to object). */
export function strokeOutline(d: string, width: number, join: 'miter' | 'round' | 'bevel' = 'miter', cap: 'butt' | 'round' | 'square' = 'butt', miter = 4): string {
  const r = PaperOffset.offsetStroke(item(d) as any, width / 2, { join, cap: (cap === 'square' ? 'butt' : cap) as any, limit: miter, insert: false }) as paper.PathItem;
  return dOf(r);
}

/** Each sub-path on its own (holes become shapes of their own, as Break apart does). */
export function breakApart(d: string): string[] {
  const it = item(d);
  const kids: paper.PathItem[] = (it as paper.CompoundPath).children?.length ? ([...(it as paper.CompoundPath).children] as paper.PathItem[]) : [it];
  return kids.map((k) => dOf(k)).filter(Boolean);
}

export function area(d: string): number {
  return Math.abs((item(d) as paper.CompoundPath).area);
}

export function contains(d: string, x: number, y: number): boolean {
  const s = S();
  return item(d).contains(new s.Point(x, y));
}

export function bounds(d: string): { x: number; y: number; w: number; h: number } {
  const b = item(d).bounds;
  return { x: b.x, y: b.y, w: b.width, h: b.height };
}

/** Smart fill: the smallest region around a point that the outlines enclose; null when nothing does. */
export function smartFill(shapes: { d: string; closed: boolean; width?: number }[], x: number, y: number, page: { w: number; h: number }): string | null {
  const s = S();
  const pt = new s.Point(x, y);
  let region: paper.PathItem = new s.Path.Rectangle({ point: [-1e5, -1e5], size: [2e5, 2e5], insert: false });
  for (const sh of shapes) {
    let it = item(sh.d);
    // Lines are walls: a thin band of them.
    if (!sh.closed) it = PaperOffset.offsetStroke(it as any, Math.max(0.05, (sh.width ?? 0.5) / 2), { cap: 'butt', join: 'miter', insert: false }) as paper.PathItem;
    region = it.contains(pt) && sh.closed ? region.intersect(it, opts) : region.subtract(it, opts);
  }
  // The piece holding the point; regions reaching out to "infinity" are not enclosed.
  const pieces = (region as paper.CompoundPath).children?.length ? breakApart(dOf(region)).map(item) : [region];
  const holes = pieces.filter((p) => (p as paper.Path).clockwise === false);
  const hit = pieces.filter((p) => p.contains(pt) && !holes.includes(p)).sort((a, b) => Math.abs((a as paper.Path).area) - Math.abs((b as paper.Path).area))[0];
  if (!hit) return null;
  const b = hit.bounds;
  if (b.width > 5e4 || b.height > 5e4) return null;
  void page;
  // Cut out the holes inside it (islands).
  let out = hit;
  for (const h of holes) if (hit.bounds.contains(h.bounds)) out = out.subtract(h, opts);
  return dOf(out);
}

/** The knife: cuts a shape along a line into pieces (closed shapes stay closed). */
export function knife(d: string, line: [number, number][], closed = true): string[] {
  const s = S();
  if (line.length < 2) return [d];
  const cut = new s.Path({ segments: line, insert: false });
  if (!closed) {
    // Open paths split where the line crosses them.
    const path = item(d) as paper.CompoundPath;
    const out: string[] = [];
    for (const child of (path.children?.length ? path.children : [path]) as paper.Path[]) {
      const xs = child.getIntersections(cut).map((c) => c.offset).sort((a, b) => b - a);
      let rest: paper.Path | null = child.clone({ insert: false }) as paper.Path;
      for (const off of xs) {
        const piece = rest!.splitAt(off);
        if (piece) out.push(dOf(piece));
      }
      if (rest) out.push(dOf(rest));
      rest = null;
    }
    return out.filter(Boolean);
  }
  const band = PaperOffset.offsetStroke(cut as any, 0.02, { cap: 'butt', join: 'miter', insert: false }) as paper.PathItem;
  const parts = breakApart(dOf(item(d).subtract(band, opts)));
  return parts.length ? parts : [d];
}

/** The eraser: a stroke of a width rubbed out of a shape. */
export function erase(d: string, stroke: [number, number][], width: number): string {
  const s = S();
  if (stroke.length < 2) return d;
  const p = new s.Path({ segments: stroke, insert: false });
  const band = PaperOffset.offsetStroke(p as any, width / 2, { cap: 'round', join: 'round', insert: false }) as paper.PathItem;
  return dOf(item(d).subtract(band, opts));
}

/** Smooths and reduces a path's nodes (the shape tool's Reduce nodes). */
export function reduceNodes(d: string, tolerance = 2.5): string {
  const it = item(d) as paper.CompoundPath;
  for (const c of (it.children?.length ? it.children : [it]) as paper.Path[]) c.simplify?.(tolerance);
  return dOf(it);
}

/** A point at a length along a path, with the angle there (text on a path). */
export function pathMeasure(d: string): { length: number; at: (s: number) => { x: number; y: number; angle: number } | null } {
  const it = item(d) as paper.CompoundPath;
  const path = ((it.children?.length ? it.children[0] : it) as paper.Path);
  return {
    length: path.length,
    at: (s: number) => {
      const p = path.getPointAt(s), t = path.getTangentAt(s);
      return p && t ? { x: p.x, y: p.y, angle: Math.atan2(t.y, t.x) } : null;
    },
  };
}
