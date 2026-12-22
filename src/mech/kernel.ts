// The modelling kernel: builds a part from its timeline of features with OpenCascade (through replicad), and gives
// back what the editor shows (meshes with face and edge ids, sketches with their regions) and what it measures
// (volume, mass, centre of mass). Runs in a worker in Studio and directly in tests.

import type { MechPart, Feature, PlaneRef, TopoRef, BodyOp, SkGeom, MechUnit } from '../shared/mech';
import { paramValues, length, angle, count, type Qty } from './expr';
import { solve, regions, chains, measure, loadSolver, type Region, type Loop, type Piece, type SolveOut } from './sketch';
import { standardPart } from './standard';
import { add, sub, mul, dot, cross, norm, STD_FRAMES, toWorld, offsetFrame, faceFrame, type Frame, type V3 } from './frames';
export { STD_FRAMES, toWorld, toLocal, faceFrame, type Frame } from './frames';

type Rep = typeof import('replicad');
type Shape3D = import('replicad').Shape3D;

let rep: Rep | null = null;
let oc: any = null;

export interface KernelUrls { occtWasm: string; gcsWasm?: string }

/** Loads OpenCascade and the sketch solver (once). */
export async function initKernel(urls: KernelUrls): Promise<void> {
  if (rep) return;
  const opencascade = (await import('replicad-opencascadejs')).default as any;
  oc = await opencascade({ locateFile: () => urls.occtWasm, print: () => {}, printErr: () => {} });
  const r = await import('replicad');
  r.setOC(oc);
  rep = r;
  await loadSolver(urls.gcsWasm);
}
export const kernelReady = () => !!rep;
const R = (): Rep => {
  if (!rep) throw new Error('The modelling kernel is not loaded');
  return rep;
};

// ---------------------------------------------------------------- planes

const planeOf = (f: Frame) => new (R().Plane)(f.o, f.x, f.n);

// ---------------------------------------------------------------- results

export interface FaceInfo { type: string; center: V3; normal: V3; area: number }
/** An edge; circles and arcs also give their centre, axis and radius (for joints and hole sizes). */
export interface EdgeInfo { type: string; mid: V3; dir: V3; length: number; circle?: { c: V3; n: V3; r: number } }
export interface BodyResult {
  vertices: Float32Array;
  normals: Float32Array;
  triangles: Uint32Array;
  /** Triangles of each face, by face index. */
  faceGroups: { start: number; count: number; face: number }[];
  /** Edge polylines: pairs of points (6 numbers a segment). */
  lines: Float32Array;
  edgeGroups: { start: number; count: number; edge: number }[];
  faces: FaceInfo[];
  edges: EdgeInfo[];
  volume: number;
  area: number;
  com: V3;
  bbox: [V3, V3];
}

export interface SketchResult {
  id: string;
  frame: Frame;
  solved: SolveOut;
  /** Dimension values as built (mm or degrees), by constraint id. */
  values: Record<string, number>;
  regions: { outer: [number, number][]; holes: [number, number][][]; area: number }[];
  /** The sketch's dimension errors (bad expressions). */
  errors: Record<string, string>;
}

export interface PartResult {
  bodies: BodyResult[];
  sketches: SketchResult[];
  planes: { id: string; frame: Frame }[];
  /** Feature id → why it could not be built. */
  errors: Record<string, string>;
  paramErrors: Record<string, string>;
  params: Record<string, Qty>;
  volume: number;
  /** kg */
  mass: number;
  com: V3;
  bbox: [V3, V3] | null;
  ms: number;
}

// ---------------------------------------------------------------- building

interface Ctx {
  part: MechPart;
  unit: MechUnit;
  vars: Record<string, Qty>;
  bodies: Shape3D[];
  sketches: Map<string, { frame: Frame; geom: SkGeom[]; regions: Region[] }>;
  planes: Map<string, Frame>;
  /** The shape each feature added or took away (for patterns and mirrors), with its operation. */
  tools: Map<string, { shape: Shape3D; op: BodyOp }>;
  assets?: (id: string) => Promise<ArrayBuffer | null>;
}

const L = (ctx: Ctx, e: string | number) => length(e, ctx.vars, ctx.unit);
const A = (ctx: Ctx, e: string | number) => angle(e, ctx.vars, ctx.unit);
const N = (ctx: Ctx, e: string | number) => count(e, ctx.vars, ctx.unit);

/** A loop of a sketch as a replicad drawing (sketch coordinates). */
function loopDrawing(loop: Loop): import('replicad').Drawing {
  const r = R();
  const p0 = loop.pieces[0];
  if (loop.pieces.length === 1 && p0.k === 'circle') return r.drawCircle(p0.r).translate(p0.c[0], p0.c[1]);
  const start: [number, number] = p0.k === 'line' ? p0.a : p0.k === 'arc' ? p0.from : p0.k === 'bezier' ? p0.p[0] : [0, 0];
  let pen = r.draw(start);
  const last = loop.pieces.length - 1;
  loop.pieces.forEach((pc, i) => {
    if (pc.k === 'line') {
      if (i === last && Math.hypot(pc.b[0] - start[0], pc.b[1] - start[1]) < 1e-7) return;
      pen = pen.lineTo(pc.b);
    } else if (pc.k === 'arc') {
      let sweep = pc.a1 - pc.a0;
      if (pc.ccw) while (sweep <= 0) sweep += 2 * Math.PI;
      else while (sweep >= 0) sweep -= 2 * Math.PI;
      const m = pc.a0 + sweep / 2;
      pen = pen.threePointsArcTo(pc.to, [pc.c[0] + pc.r * Math.cos(m), pc.c[1] + pc.r * Math.sin(m)]);
    } else if (pc.k === 'bezier') {
      pen = pen.cubicBezierCurveTo(pc.p[3], pc.p[1], pc.p[2]);
    }
  });
  return pen.close();
}

function regionDrawing(reg: Region) {
  let d = loopDrawing(reg.outer);
  for (const h of reg.holes) d = d.cut(loopDrawing(h));
  return d;
}

/** The faces of a sketch's chosen regions, on its plane (one sketch object per region). */
function regionSketches(ctx: Ctx, sketchId: string, profiles: number[] | undefined, frame?: Frame) {
  const sk = ctx.sketches.get(sketchId);
  if (!sk) throw new Error('Its sketch is missing or failed');
  // Without a choice: the outermost regions, with their holes (a plate with holes, not filled in).
  const chosen = profiles?.length ? profiles.map((i) => sk.regions[i]).filter(Boolean) : sk.regions.filter((r) => !sk.regions.some((o) => o !== r && o.holes.includes(r.outer)));
  if (!chosen.length) throw new Error('The sketch has no closed region');
  const f = frame ?? sk.frame;
  return { sketches: chosen.map((reg) => regionDrawing(reg).sketchOnPlane(planeOf(f)) as import('replicad').Sketch), frame: f };
}

function bboxOf(s: Shape3D): [V3, V3] {
  const b = s.boundingBox;
  return [[b.bounds[0][0], b.bounds[0][1], b.bounds[0][2]], [b.bounds[1][0], b.bounds[1][1], b.bounds[1][2]]];
}
const overlaps = (a: [V3, V3], b: [V3, V3], tol = 1e-3) => a[0].every((v, i) => v <= b[1][i] + tol && b[0][i] <= a[1][i] + tol);

/** Adds a feature's shape to the part's bodies (or takes it away). */
function apply(ctx: Ctx, op: BodyOp, tool: Shape3D, featureId: string) {
  ctx.tools.set(featureId, { shape: tool, op });
  if (op === 'new' || !ctx.bodies.length) {
    if (op === 'cut' || op === 'intersect') throw new Error('There is no body to cut or intersect yet');
    ctx.bodies.push(tool);
    return;
  }
  const tb = bboxOf(tool);
  const hits = ctx.bodies.map((b, i) => (overlaps(bboxOf(b), tb) ? i : -1)).filter((i) => i >= 0);
  if (op === 'join') {
    const targets = hits.length ? hits : [ctx.bodies.length - 1];
    let merged = tool;
    for (const i of targets) merged = ctx.bodies[i].fuse(merged);
    ctx.bodies = ctx.bodies.filter((_, i) => !targets.includes(i));
    ctx.bodies.splice(Math.min(...targets), 0, merged);
  } else if (op === 'cut') {
    for (const i of hits) ctx.bodies[i] = ctx.bodies[i].cut(tool);
  } else {
    ctx.bodies = ctx.bodies.map((b) => b.intersect(tool) as Shape3D);
  }
}

function frameOf(ctx: Ctx, p: PlaneRef): Frame {
  if (p.kind === 'std') return offsetFrame(STD_FRAMES[p.name], p.offset ? L(ctx, p.offset) : 0);
  if (p.kind === 'plane') {
    const f = ctx.planes.get(p.feature);
    if (!f) throw new Error('Its construction plane is missing');
    return f;
  }
  const face = findFace(ctx, p.face);
  if (!face) throw new Error('The face it was on is gone');
  const f = faceFrame(face.center, face.normal);
  return p.offset ? offsetFrame(f, L(ctx, p.offset)) : f;
}

// ---------------------------------------------------------------- finding faces and edges again

const v3 = (v: { x: number; y: number; z: number }): V3 => [v.x, v.y, v.z];

function modelSize(ctx: Ctx) {
  const b = modelBox(ctx);
  return b ? Math.max(1, Math.hypot(b[1][0] - b[0][0], b[1][1] - b[0][1], b[1][2] - b[0][2])) : 1;
}

function modelBox(ctx: Ctx): [V3, V3] | null {
  let box: [V3, V3] | null = null;
  for (const b of ctx.bodies) {
    const bb = bboxOf(b);
    box = box ? [[Math.min(box[0][0], bb[0][0]), Math.min(box[0][1], bb[0][1]), Math.min(box[0][2], bb[0][2])], [Math.max(box[1][0], bb[1][0]), Math.max(box[1][1], bb[1][1]), Math.max(box[1][2], bb[1][2])]] : bb;
  }
  return box;
}

/** Where a point is in a box, as fractions (0–1) of its size. */
export function relIn(box: [V3, V3] | null, p: V3): V3 {
  if (!box) return [0, 0, 0];
  return [0, 1, 2].map((i) => { const s = box[1][i] - box[0][i]; return s > 1e-9 ? (p[i] - box[0][i]) / s : 0.5; }) as V3;
}

/** Matches references to candidates (faces or edges): same kind and direction, then the nearest by place or by
 *  place within the part (whichever is closer); each candidate is used once. */
function matchRefs<T>(ctx: Ctx, refs: TopoRef[], cands: { item: T; body: number; at: V3; dir: V3; kind: string }[], what: string, signed: boolean) {
  const size = modelSize(ctx), box = modelBox(ctx);
  const scored: { r: number; c: number; s: number }[] = [];
  refs.forEach((ref, r) => cands.forEach((c, ci) => {
    if (ref.kind && c.kind !== ref.kind) return;
    if (ref.dir) {
      const d = dot(c.dir, norm(ref.dir));
      if (signed ? d < 0.98 : Math.abs(d) < 0.98) return;
    }
    const abs = Math.hypot(c.at[0] - ref.at[0], c.at[1] - ref.at[1], c.at[2] - ref.at[2]) / size;
    const rel = ref.rel ? Math.hypot(...([0, 1, 2].map((i) => relIn(box, c.at)[i] - ref.rel![i]) as [number, number, number])) : Infinity;
    const s = Math.min(abs, rel);
    if (s < 0.25) scored.push({ r, c: ci, s });
  }));
  scored.sort((a, b) => a.s - b.s);
  const got = new Map<number, number>(), used = new Set<number>();
  for (const q of scored) {
    if (got.has(q.r) || used.has(q.c)) continue;
    got.set(q.r, q.c);
    used.add(q.c);
  }
  if (got.size < refs.length) throw new Error(`${what} it used ${refs.length - got.size > 1 ? 'are' : 'is'} gone (the part changed too much): pick ${refs.length - got.size > 1 ? 'them' : 'it'} again`);
  return refs.map((_, r) => cands[got.get(r)!]);
}

function findEdges(ctx: Ctx, refs: TopoRef[]): Map<number, import('replicad').Edge[]> {
  const cands = ctx.bodies.flatMap((body, bi) => body.edges.map((e) => {
    let dir: V3 = [1, 0, 0];
    try { dir = norm(v3(e.tangentAt(0.5))); } catch { /* none */ }
    return { item: e, body: bi, at: v3(e.pointAt(0.5)), dir, kind: e.geomType as string };
  }));
  const out = new Map<number, import('replicad').Edge[]>();
  for (const c of matchRefs(ctx, refs, cands, refs.length > 1 ? 'Edges' : 'An edge', false)) out.set(c.body, [...(out.get(c.body) ?? []), c.item]);
  return out;
}

function findFace(ctx: Ctx, ref: TopoRef): { body: number; face: import('replicad').Face; center: V3; normal: V3 } | null {
  const cands = ctx.bodies.flatMap((body, bi) => body.faces.map((f) => {
    let n: V3 = [0, 0, 1];
    try { n = norm(v3(f.normalAt(f.center))); } catch { /* singular */ }
    return { item: f, body: bi, at: v3(f.center), dir: n, kind: f.geomType as string };
  }));
  try {
    const [c] = matchRefs(ctx, [ref], cands, 'A face', true);
    return { body: c.body, face: c.item, center: c.at, normal: c.dir };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- features

function sketchFeature(ctx: Ctx, f: Extract<Feature, { type: 'sketch' }>, out: SketchResult[]) {
  const frame = frameOf(ctx, f.plane);
  const values: Record<string, number> = {};
  const errors: Record<string, string> = {};
  for (const c of f.cons) {
    if (c.value === undefined || c.driven) continue;
    try {
      values[c.id] = c.type === 'angle' ? A(ctx, c.value) : L(ctx, c.value);
    } catch (e) {
      errors[c.id] = (e as Error).message;
    }
  }
  const solved = solve(f.geom, f.cons, values);
  for (const c of f.cons) if (c.driven || errors[c.id]) {
    const m = measure(c, solved.geom);
    if (m !== null) values[c.id] = m;
  }
  const regs = regions(solved.geom);
  ctx.sketches.set(f.id, { frame, geom: solved.geom, regions: regs });
  out.push({ id: f.id, frame, solved, values, errors, regions: regs.map((r) => ({ outer: r.outer.poly, holes: r.holes.map((h) => h.poly), area: r.area })) });
}

function extrudeFeature(ctx: Ctx, f: Extract<Feature, { type: 'extrude' }>) {
  const sk = ctx.sketches.get(f.sketch);
  if (!sk) throw new Error('Its sketch is missing or failed');
  const ext = f.extent;
  let base = 0, dist: number;
  if (ext.kind === 'distance') dist = L(ctx, ext.value);
  else if (ext.kind === 'symmetric') { dist = L(ctx, ext.value); base = -dist / 2; }
  else if (ext.kind === 'two') { const a = L(ctx, ext.value), b = L(ctx, ext.value2); dist = a + b; base = -b; }
  else { const s = modelSize(ctx) * 2 + 100; dist = 2 * s; base = -s; }
  if (f.flip) { base = -base - dist; }
  if (Math.abs(dist) < 1e-9) throw new Error('The distance is zero');
  const start = offsetFrame(sk.frame, base);
  const { sketches } = regionSketches(ctx, f.sketch, f.profiles, start);
  const taper = f.taper ? A(ctx, f.taper) : 0;
  if (taper && ext.kind !== 'distance') throw new Error('A draft angle needs a one-sided extrusion');
  let tool: Shape3D | null = null;
  for (const s of sketches) {
    let solid = s.extrude(dist, { extrusionDirection: sk.frame.n }) as Shape3D;
    if (taper) solid = draftSides(solid, dist < 0 ? mul(sk.frame.n, -1) : sk.frame.n, start.o, taper);
    tool = tool ? tool.fuse(solid) : solid;
  }
  apply(ctx, f.op, tool!, f.id);
}

/** Tilts the sides of an extrusion by a draft angle (positive: narrower away from the sketch, as for moulding);
 *  the sketch's plane stays where it is. */
function draftSides(solid: Shape3D, n: V3, origin: V3, deg: number): Shape3D {
  const r = R() as any, oc = r.getOC();
  const dir = new oc.gp_Dir(n[0], n[1], n[2]);
  const pnt = new oc.gp_Pnt(origin[0], origin[1], origin[2]);
  const pln = new oc.gp_Pln(pnt, dir);
  const draft = new oc.BRepOffsetAPI_DraftAngle(solid.wrapped);
  const progress = new oc.Message_ProgressRange();
  try {
    for (const face of solid.faces) {
      // The two caps keep their place; every side tilts.
      if (face.geomType === 'PLANE') {
        const v = face.normalAt();
        if (Math.abs(v.x * n[0] + v.y * n[1] + v.z * n[2]) > 0.999) continue;
      }
      draft.Add(face.wrapped, dir, (deg * Math.PI) / 180, pln, true);
      if (!draft.AddDone()) throw new Error('A side cannot take this draft angle');
    }
    draft.Build(progress);
    if (!draft.IsDone()) throw new Error('The draft angle cannot be made');
    return r.cast(draft.Shape()) as Shape3D;
  } finally {
    progress.delete(); draft.delete(); pln.delete(); pnt.delete(); dir.delete();
  }
}

function revolveFeature(ctx: Ctx, f: Extract<Feature, { type: 'revolve' }>) {
  const sk = ctx.sketches.get(f.sketch);
  if (!sk) throw new Error('Its sketch is missing or failed');
  let o: V3, d: V3;
  if (f.axis === 'X' || f.axis === 'Y') {
    o = sk.frame.o;
    d = f.axis === 'X' ? sk.frame.x : sk.frame.y;
  } else {
    const line = sk.geom.find((g) => g.id === f.axis);
    if (!line || line.type !== 'line') throw new Error('Its axis line is missing');
    const P = (id: string) => { const p = sk.geom.find((g) => g.id === id); return p?.type === 'point' ? p : { x: 0, y: 0 }; };
    const a = P(line.a), b = P(line.b);
    o = toWorld(sk.frame, a.x, a.y);
    d = norm(sub(toWorld(sk.frame, b.x, b.y), o));
  }
  const deg = A(ctx, f.angle);
  // The axis line itself is construction: leave it out of the regions.
  const { sketches } = regionSketches(ctx, f.sketch, f.profiles);
  let tool: Shape3D | null = null;
  for (const s of sketches) {
    const solid = s.revolve(d, { origin: o, angle: deg }) as Shape3D;
    tool = tool ? tool.fuse(solid) : solid;
  }
  apply(ctx, f.op, tool!, f.id);
}

/** A sketch chain as a 3D wire on its plane. */
function chainWire(frame: Frame, pieces: Piece[]) {
  const r = R();
  const edges: import('replicad').Edge[] = [];
  const W = (p: [number, number]) => toWorld(frame, p[0], p[1]);
  for (const pc of pieces) {
    if (pc.k === 'line') edges.push(r.makeLine(W(pc.a), W(pc.b)));
    else if (pc.k === 'arc') {
      let sweep = pc.a1 - pc.a0;
      if (pc.ccw) while (sweep <= 0) sweep += 2 * Math.PI;
      else while (sweep >= 0) sweep -= 2 * Math.PI;
      const m = pc.a0 + sweep / 2;
      edges.push(r.makeThreePointArc(W(pc.from), W([pc.c[0] + pc.r * Math.cos(m), pc.c[1] + pc.r * Math.sin(m)]), W(pc.to)));
    } else if (pc.k === 'bezier') edges.push(r.makeBezierCurve(pc.p.map(W)));
    else if (pc.k === 'circle') edges.push(r.makeCircle(pc.r, W(pc.c), frame.n));
  }
  return r.assembleWire(edges);
}

function sweepFeature(ctx: Ctx, f: Extract<Feature, { type: 'sweep' }>) {
  const sk = ctx.sketches.get(f.sketch), path = ctx.sketches.get(f.path);
  if (!sk) throw new Error('Its profile sketch is missing or failed');
  if (!path) throw new Error('Its path sketch is missing or failed');
  const ch = chains(path.geom);
  if (!ch.length) throw new Error('The path sketch has no curve');
  const spine = chainWire(path.frame, ch[0]);
  const regs = f.profiles?.length ? f.profiles.map((i) => sk.regions[i]) : sk.regions.filter((r) => !sk.regions.some((o) => o !== r && o.holes.includes(r.outer)));
  let tool: Shape3D | null = null;
  for (const reg of regs) {
    const outer = chainWire(sk.frame, reg.outer.pieces);
    let solid = R().genericSweep(outer, spine, { frenet: true, transitionMode: 'right' }, false) as Shape3D;
    for (const h of reg.holes) solid = solid.cut(R().genericSweep(chainWire(sk.frame, h.pieces), spine, { frenet: true, transitionMode: 'right' }, false) as Shape3D);
    tool = tool ? tool.fuse(solid) : solid;
  }
  if (!tool) throw new Error('The sketch has no closed region');
  apply(ctx, f.op, tool, f.id);
}

function loftFeature(ctx: Ctx, f: Extract<Feature, { type: 'loft' }>) {
  if (f.sketches.length < 2) throw new Error('A loft needs two sketches or more');
  const sks = f.sketches.map((id) => {
    const s = regionSketches(ctx, id, undefined).sketches;
    if (s.length !== 1) throw new Error('Each sketch of a loft needs one closed region');
    return s[0];
  });
  const tool = sks[0].loftWith(sks.slice(1), { ruled: !!f.ruled }) as Shape3D;
  apply(ctx, f.op, tool, f.id);
}

function holeFeature(ctx: Ctx, f: Extract<Feature, { type: 'hole' }>) {
  const sk = ctx.sketches.get(f.sketch);
  if (!sk) throw new Error('Its sketch is missing or failed');
  // Points on their own are hole centres; without any, the centres of circles.
  const used = new Set<string>();
  for (const g of sk.geom) {
    if (g.type === 'line') { used.add(g.a); used.add(g.b); }
    else if (g.type === 'arc' || g.type === 'circle') { used.add(g.c); if (g.type === 'arc') { used.add(g.a); used.add(g.b); } }
    else if (g.type === 'spline') g.poles.forEach((p) => used.add(p));
  }
  let centres = sk.geom.filter((g) => g.type === 'point' && !used.has(g.id) && !g.construction) as Extract<SkGeom, { type: 'point' }>[];
  if (!centres.length) {
    const P = new Map(sk.geom.filter((g) => g.type === 'point').map((g) => [g.id, g as Extract<SkGeom, { type: 'point' }>]));
    centres = sk.geom.filter((g) => g.type === 'circle').map((g) => P.get((g as Extract<SkGeom, { type: 'circle' }>).c)!).filter(Boolean);
  }
  if (!centres.length) throw new Error('Put points (or circles) in the sketch where the holes go');
  const r = L(ctx, f.diameter) / 2;
  const deep = f.depth === 'through' ? modelSize(ctx) * 2 + 100 : L(ctx, f.depth);
  const into = mul(sk.frame.n, -1);
  let tool: Shape3D | null = null;
  for (const c of centres) {
    const top = toWorld(sk.frame, c.x, c.y);
    const above = add(top, mul(sk.frame.n, 1e-3));
    let h = R().makeCylinder(r, deep + 1e-3, above, into) as Shape3D;
    if (f.kind === 'counterbore' && f.cbDiameter && f.cbDepth) h = h.fuse(R().makeCylinder(L(ctx, f.cbDiameter) / 2, L(ctx, f.cbDepth) + 1e-3, above, into) as Shape3D);
    if (f.kind === 'countersink' && f.cbDiameter) {
      const R0 = L(ctx, f.cbDiameter) / 2, ang = A(ctx, f.csAngle ?? '90');
      const depth = (R0 - r) / Math.tan(((ang / 2) * Math.PI) / 180);
      // A cone as a revolved triangle in the plane through the axis.
      const fr = { o: top, x: sk.frame.x, y: sk.frame.n, n: mul(sk.frame.y, -1) } as Frame;
      const cone = R().draw([0, 0]).lineTo([R0, 0]).lineTo([r, -depth]).lineTo([0, -depth]).close().sketchOnPlane(planeOf(fr)).revolve(sk.frame.n, { origin: top }) as Shape3D;
      h = h.fuse(cone);
    }
    tool = tool ? tool.fuse(h) : h;
  }
  apply(ctx, 'cut', tool!, f.id);
}

function axisDir(a: 'X' | 'Y' | 'Z' | undefined): V3 {
  return a === 'X' ? [1, 0, 0] : a === 'Y' ? [0, 1, 0] : [0, 0, 1];
}

function patternFeature(ctx: Ctx, f: Extract<Feature, { type: 'pattern' }>) {
  const n = N(ctx, f.count);
  const sources = f.features.length ? f.features.map((id) => ctx.tools.get(id)).filter(Boolean) as { shape: Shape3D; op: BodyOp }[] : ctx.bodies.map((b) => ({ shape: b, op: 'join' as BodyOp }));
  if (!sources.length) throw new Error('Nothing to repeat: pick features (that add or remove material)');
  const copies: { shape: Shape3D; op: BodyOp }[] = [];
  if (f.kind === 'linear') {
    const d1 = axisDir(f.direction), s1 = L(ctx, f.spacing ?? '10');
    const n2 = f.count2 ? N(ctx, f.count2) : 1, d2 = axisDir(f.direction2 ?? 'Y'), s2 = L(ctx, f.spacing2 ?? '10');
    for (let i = 0; i < n; i++) for (let j = 0; j < n2; j++) {
      if (!i && !j) continue;
      const t = add(mul(d1, i * s1), mul(d2, j * s2));
      for (const s of sources) copies.push({ shape: s.shape.clone().translate(t) as Shape3D, op: s.op });
    }
  } else {
    const total = A(ctx, f.angle ?? '360');
    const step = Math.abs(total) >= 359.999 ? total / n : total / Math.max(1, n - 1);
    for (let i = 1; i < n; i++) for (const s of sources) copies.push({ shape: s.shape.clone().rotate(step * i, [0, 0, 0], axisDir(f.axis)) as Shape3D, op: s.op });
  }
  for (const c of copies) apply(ctx, c.op === 'new' ? 'join' : c.op, c.shape, `${f.id}#${copies.indexOf(c)}`);
}

function mirrorFeature(ctx: Ctx, f: Extract<Feature, { type: 'mirror' }>) {
  const fr = frameOf(ctx, f.plane);
  const sources = f.features.length ? f.features.map((id) => ctx.tools.get(id)).filter(Boolean) as { shape: Shape3D; op: BodyOp }[] : ctx.bodies.map((b) => ({ shape: b, op: 'join' as BodyOp }));
  if (!sources.length) throw new Error('Nothing to mirror');
  for (const s of sources) apply(ctx, s.op === 'new' ? 'join' : s.op, s.shape.clone().mirror(fr.n, fr.o) as Shape3D, `${f.id}#${sources.indexOf(s)}`);
}

function primitiveFeature(ctx: Ctx, f: Extract<Feature, { type: 'primitive' }>) {
  const fr = frameOf(ctx, f.plane);
  const [u, v] = [L(ctx, f.at[0]), L(ctx, f.at[1])];
  const S = (k: string, d: string) => L(ctx, f.size[k] ?? d);
  const r = R();
  const on = { ...fr, o: toWorld(fr, u, v) };
  let tool: Shape3D;
  switch (f.shape) {
    case 'box': {
      const w = S('width', '20'), d = S('depth', '20'), h = S('height', '20');
      tool = r.drawRectangle(w, d).sketchOnPlane(planeOf(on)).extrude(h, { extrusionDirection: fr.n }) as Shape3D;
      break;
    }
    case 'cylinder':
      tool = r.makeCylinder(S('diameter', '20') / 2, S('height', '20'), on.o, fr.n) as Shape3D;
      break;
    case 'sphere':
      tool = r.makeSphere(S('diameter', '20') / 2).translate(on.o) as Shape3D;
      break;
    case 'cone': {
      const r1 = S('diameter', '20') / 2, r2 = S('top', '0') / 2, h = S('height', '20');
      const side = { o: on.o, x: fr.x, y: fr.n, n: mul(fr.y, -1) } as Frame;
      let pen = r.draw([0, 0]).lineTo([r1, 0]).lineTo([Math.max(r2, 0), h]);
      pen = pen.lineTo([0, h]);
      tool = pen.close().sketchOnPlane(planeOf(side)).revolve(fr.n, { origin: on.o }) as Shape3D;
      break;
    }
    case 'torus': {
      const R0 = S('diameter', '40') / 2, r0 = S('tube', '8') / 2;
      const side = { o: on.o, x: fr.x, y: fr.n, n: mul(fr.y, -1) } as Frame;
      tool = r.drawCircle(r0).translate(R0, 0).sketchOnPlane(planeOf(side)).revolve(fr.n, { origin: on.o }) as Shape3D;
      break;
    }
  }
  apply(ctx, f.op, tool, f.id);
}

async function importFeature(ctx: Ctx, f: Extract<Feature, { type: 'import' }>) {
  const data = ctx.assets ? await ctx.assets(f.asset) : null;
  if (!data) throw new Error('Its file is missing');
  const bytes = new Uint8Array(data);
  const head = new TextDecoder().decode(bytes.slice(0, 200)).toUpperCase();
  let shape: Shape3D;
  if (head.includes('ISO-10303')) shape = (await R().importSTEP(new Blob([bytes]))) as Shape3D;
  else if (/^\s*S\s*\d|^.{72}S\s*1/m.test(head) || head.includes('IGES')) shape = importIGES(bytes);
  else shape = (await R().importSTL(new Blob([bytes]))) as Shape3D;
  apply(ctx, f.op, shape, f.id);
}

function importIGES(bytes: Uint8Array): Shape3D {
  const path = `/in-${Math.random().toString(36).slice(2)}.igs`;
  oc.FS.writeFile(path, bytes);
  try {
    const reader = new oc.IGESControl_Reader_1();
    reader.ReadFile(path);
    reader.TransferRoots(new oc.Message_ProgressRange_1());
    const s = R().cast(reader.OneShape()) as Shape3D;
    reader.delete();
    return s;
  } finally {
    try { oc.FS.unlink(path); } catch { /* gone */ }
  }
}

function filletFeature(ctx: Ctx, f: Extract<Feature, { type: 'fillet' | 'chamfer' }>) {
  const byBody = findEdges(ctx, f.edges);
  const v = L(ctx, f.type === 'fillet' ? f.radius : f.distance);
  for (const [bi, edges] of byBody) {
    const body = ctx.bodies[bi];
    ctx.bodies[bi] = f.type === 'fillet' ? body.fillet(v, (e) => e.inList(edges)) : body.chamfer(v, (e) => e.inList(edges));
  }
}

function shellFeature(ctx: Ctx, f: Extract<Feature, { type: 'shell' }>) {
  const t = L(ctx, f.thickness);
  const byBody = new Map<number, import('replicad').Face[]>();
  for (const ref of f.faces) {
    const hit = findFace(ctx, ref);
    if (!hit) throw new Error('A face it opened is gone');
    byBody.set(hit.body, [...(byBody.get(hit.body) ?? []), hit.face]);
  }
  if (!byBody.size) throw new Error('Pick the faces to leave open');
  for (const [bi, faces] of byBody) ctx.bodies[bi] = ctx.bodies[bi].shell(t, (q) => q.inList(faces));
}

function standardFeature(ctx: Ctx, f: Extract<Feature, { type: 'standard' }>) {
  const fr = frameOf(ctx, f.plane);
  const on = { ...fr, o: toWorld(fr, L(ctx, f.at[0]), L(ctx, f.at[1])) };
  const nums: Record<string, number> = {};
  for (const [k, v] of Object.entries(f.params)) nums[k] = /count|teeth|starts/.test(k) ? N(ctx, v) : /angle/.test(k) ? A(ctx, v) : L(ctx, v);
  apply(ctx, f.op, standardPart(R(), f.part, nums, on, planeOf), f.id);
}

// ---------------------------------------------------------------- the whole part

/** Builds a part. Features that fail are reported and skipped; the rest still build. */
export async function buildPart(part: MechPart, opts: { assets?: Ctx['assets']; mesh?: boolean; tolerance?: number } = {}): Promise<{ result: PartResult; shapes: Shape3D[] }> {
  const t0 = Date.now();
  const { vars, errors: paramErrors } = paramValues(part.params, part.unit);
  const ctx: Ctx = { part, unit: part.unit, vars, bodies: [], sketches: new Map(), planes: new Map(), tools: new Map(), assets: opts.assets };
  const errors: Record<string, string> = {};
  const sketches: SketchResult[] = [];
  const planes: PartResult['planes'] = [];
  const upto = part.rollback ?? part.features.length;
  for (const [i, f] of part.features.entries()) {
    if (i >= upto) break;
    if (f.suppressed) continue;
    try {
      switch (f.type) {
        case 'sketch': sketchFeature(ctx, f, sketches); break;
        case 'extrude': extrudeFeature(ctx, f); break;
        case 'revolve': revolveFeature(ctx, f); break;
        case 'sweep': sweepFeature(ctx, f); break;
        case 'loft': loftFeature(ctx, f); break;
        case 'fillet': case 'chamfer': filletFeature(ctx, f); break;
        case 'shell': shellFeature(ctx, f); break;
        case 'hole': holeFeature(ctx, f); break;
        case 'pattern': patternFeature(ctx, f); break;
        case 'mirror': mirrorFeature(ctx, f); break;
        case 'plane': {
          const fr = offsetFrame(frameOf(ctx, f.base), L(ctx, f.offset));
          ctx.planes.set(f.id, fr);
          planes.push({ id: f.id, frame: fr });
          break;
        }
        case 'primitive': primitiveFeature(ctx, f); break;
        case 'standard': standardFeature(ctx, f); break;
        case 'import': await importFeature(ctx, f); break;
      }
    } catch (e) {
      errors[f.id] = kernelMessage(e, f);
    }
  }
  const bodies = opts.mesh === false ? [] : ctx.bodies.map((b) => bodyResult(b, opts.tolerance));
  let volume = 0, cx = 0, cy = 0, cz = 0;
  let bbox: [V3, V3] | null = null;
  for (const b of ctx.bodies) {
    try {
      const p = R().measureShapeVolumeProperties(b);
      const v = p.volume;
      volume += v;
      const c = p.centerOfMass as unknown as V3;
      cx += c[0] * v; cy += c[1] * v; cz += c[2] * v;
      p.delete?.();
    } catch { /* not a solid */ }
    const bb = bboxOf(b);
    bbox = bbox ? [[Math.min(bbox[0][0], bb[0][0]), Math.min(bbox[0][1], bb[0][1]), Math.min(bbox[0][2], bb[0][2])], [Math.max(bbox[1][0], bb[1][0]), Math.max(bbox[1][1], bb[1][1]), Math.max(bbox[1][2], bb[1][2])]] : bb;
  }
  const com: V3 = volume ? [cx / volume, cy / volume, cz / volume] : [0, 0, 0];
  return {
    result: { bodies, sketches, planes, errors, paramErrors, params: vars, volume, mass: (volume * 1e-9) * part.material.density, com, bbox, ms: Date.now() - t0 },
    shapes: ctx.bodies,
  };
}

/** OpenCascade throws bare WebAssembly exceptions: say what failed in words. */
function kernelMessage(e: unknown, f: Feature): string {
  if (e instanceof Error && e.message && !/WebAssembly/.test(e.constructor?.name ?? '')) return e.message;
  const what: Partial<Record<Feature['type'], string>> = {
    fillet: 'The fillet could not be made: try a smaller radius, or fewer edges', chamfer: 'The chamfer could not be made: try a smaller distance',
    shell: 'The shell could not be made: try a thinner wall', extrude: 'The extrusion could not be made', revolve: 'The revolution could not be made (the profile must not cross the axis)',
    sweep: 'The sweep could not be made: the profile must be across the start of the path', loft: 'The loft could not be made', hole: 'The holes could not be made',
  };
  return what[f.type] ?? 'This feature could not be built';
}

/** The circle through three points: centre, axis (normal) and radius. */
export function circleThrough(a: V3, b: V3, c: V3): { c: V3; n: V3; r: number } {
  const ab = sub(b, a), ac = sub(c, a);
  const n = cross(ab, ac);
  const n2 = dot(n, n);
  if (n2 < 1e-18) throw new Error('collinear');
  const t = add(mul(cross(n, ab), dot(ac, ac)), mul(cross(ac, n), dot(ab, ab)));
  const centre = add(a, mul(t, 1 / (2 * n2)));
  return { c: centre, n: norm(n), r: Math.hypot(...sub(a, centre)) };
}

export function bodyResult(b: Shape3D, tolerance = 0.05): BodyResult {
  const faces = b.faces;
  const faceIndex = new Map<number, number>();
  const facesInfo: FaceInfo[] = faces.map((f, i) => {
    faceIndex.set(f.hashCode, i);
    let n: V3 = [0, 0, 1];
    try { n = norm(v3(f.normalAt(f.center))); } catch { /* singular */ }
    let area = 0;
    try { area = R().measureArea(f); } catch { /* none */ }
    return { type: f.geomType, center: v3(f.center), normal: n, area };
  });
  const edges = b.edges;
  const edgeIndex = new Map<number, number>();
  const edgesInfo: EdgeInfo[] = edges.map((e, i) => {
    edgeIndex.set(e.hashCode, i);
    let dir: V3 = [1, 0, 0];
    try { dir = norm(v3(e.tangentAt(0.5))); } catch { /* none */ }
    const info: EdgeInfo = { type: e.geomType, mid: v3(e.pointAt(0.5)), dir, length: e.length };
    if (e.geomType === 'CIRCLE') {
      try { info.circle = circleThrough(v3(e.pointAt(0)), v3(e.pointAt(0.3)), v3(e.pointAt(0.6))); } catch { /* degenerate */ }
    }
    return info;
  });
  const m = b.mesh({ tolerance, angularTolerance: 15 });
  const me = b.meshEdges({ tolerance, angularTolerance: 15 });
  let volume = 0, com: V3 = [0, 0, 0];
  try {
    const p = R().measureShapeVolumeProperties(b);
    volume = p.volume;
    com = p.centerOfMass as unknown as V3;
  } catch { /* shell */ }
  return {
    vertices: new Float32Array(m.vertices), normals: new Float32Array(m.normals), triangles: new Uint32Array(m.triangles),
    faceGroups: m.faceGroups.map((g) => ({ start: g.start, count: g.count, face: faceIndex.get(g.faceId) ?? -1 })),
    lines: new Float32Array(me.lines),
    edgeGroups: me.edgeGroups.map((g) => ({ start: g.start, count: g.count, edge: edgeIndex.get(g.edgeId) ?? -1 })),
    faces: facesInfo, edges: edgesInfo, volume, area: facesInfo.reduce((s, f) => s + f.area, 0), com, bbox: bboxOf(b),
  };
}

// ---------------------------------------------------------------- exports

export function exportStep(shapes: Shape3D[], names: string[] = [], colors: string[] = []): Blob {
  return R().exportSTEP(shapes.map((shape, i) => ({ shape, name: names[i] ?? `Body ${i + 1}`, color: colors[i] })) as any);
}

export function exportStl(shapes: Shape3D[], tolerance = 0.02): Blob {
  const all = shapes.length === 1 ? shapes[0] : shapes.slice(1).reduce((a, b) => a.fuse(b), shapes[0]);
  return all.blobSTL({ tolerance, angularTolerance: 10, binary: true } as any);
}

/** Wavefront OBJ of the bodies' meshes. */
export function exportObj(bodies: BodyResult[], name = 'part'): string {
  const out: string[] = [`# ${name}`, `o ${name.replace(/\s+/g, '_')}`];
  let base = 1;
  bodies.forEach((b, bi) => {
    out.push(`g body${bi + 1}`);
    for (let i = 0; i < b.vertices.length; i += 3) out.push(`v ${b.vertices[i]} ${b.vertices[i + 1]} ${b.vertices[i + 2]}`);
    for (let i = 0; i < b.normals.length; i += 3) out.push(`vn ${b.normals[i]} ${b.normals[i + 1]} ${b.normals[i + 2]}`);
    for (let i = 0; i < b.triangles.length; i += 3) {
      const [a, c, d] = [b.triangles[i] + base, b.triangles[i + 1] + base, b.triangles[i + 2] + base];
      out.push(`f ${a}//${a} ${c}//${c} ${d}//${d}`);
    }
    base += b.vertices.length / 3;
  });
  return out.join('\n') + '\n';
}

/** 3MF model XML (the caller zips it with its content-types and relationships parts). */
export function threeMfModel(bodies: BodyResult[], name = 'part'): string {
  const objs = bodies.map((b, i) => {
    const vs: string[] = [];
    for (let k = 0; k < b.vertices.length; k += 3) vs.push(`<vertex x="${b.vertices[k]}" y="${b.vertices[k + 1]}" z="${b.vertices[k + 2]}"/>`);
    const ts: string[] = [];
    for (let k = 0; k < b.triangles.length; k += 3) ts.push(`<triangle v1="${b.triangles[k]}" v2="${b.triangles[k + 1]}" v3="${b.triangles[k + 2]}"/>`);
    return `<object id="${i + 1}" name="${name} ${i + 1}" type="model"><mesh><vertices>${vs.join('')}</vertices><triangles>${ts.join('')}</triangles></mesh></object>`;
  });
  const items = bodies.map((_, i) => `<item objectid="${i + 1}"/>`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources>${objs.join('')}</resources><build>${items}</build></model>`;
}

/** Hidden-line views of shapes for drawings: visible and hidden edges as SVG path data, in the view's plane. */
/** Where the eye is and which way is right, for each view (third-angle conventions: Z up, front from −Y). */
const VIEW_CAMERAS: Record<'front' | 'top' | 'right' | 'left' | 'back' | 'bottom' | 'iso', [[number, number, number], [number, number, number]]> = {
  front: [[0, -1, 0], [1, 0, 0]], back: [[0, 1, 0], [-1, 0, 0]], top: [[0, 0, 1], [1, 0, 0]], bottom: [[0, 0, -1], [1, 0, 0]],
  right: [[1, 0, 0], [0, 1, 0]], left: [[-1, 0, 0], [0, -1, 0]], iso: [[1, -1, 1], [1, 1, 0]],
};

export function projectView(shapes: Shape3D[], dir: 'front' | 'top' | 'right' | 'left' | 'back' | 'bottom' | 'iso'): { visible: string[]; hidden: string[] } {
  const r = R();
  const all = shapes.length === 1 ? shapes[0] : shapes.slice(1).reduce((a, b) => a.fuse(b), shapes[0]);
  // The eye sits along the camera's direction, its x axis to the right; projections come y down. (The library's
  // own named planes look from the other side for top/bottom and left/right.)
  const [d, x] = VIEW_CAMERAS[dir];
  const p = r.drawProjection(all, new (r as any).ProjectionCamera([0, 0, 0], d, x));
  const paths = (d: any): string[] => (d?.toSVGPaths ? d.toSVGPaths().flat() : []);
  return { visible: paths(p.visible), hidden: paths(p.hidden) };
}
