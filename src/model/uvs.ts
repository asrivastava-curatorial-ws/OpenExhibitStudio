// Unwrapping: a mesh's surface cut into charts of triangles facing much the same way, each laid flat, all packed
// into the square of a texture (smart projection), so that a picture or a painted texture fits it.

import * as THREE from 'three';

export interface Chart { faces: number[]; u: THREE.Vector3; v: THREE.Vector3; min: [number, number]; max: [number, number] }

/** Triangles grouped into charts: neighbours whose directions are within the angle of the chart's first triangle. */
export function charts(g: THREE.BufferGeometry, angleLimit = 66): Chart[] {
  const tri = g.index ? g.toNonIndexed() : g;
  const P = tri.attributes.position as THREE.BufferAttribute, nf = P.count / 3;
  const normals: THREE.Vector3[] = [];
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  for (let f = 0; f < nf; f++) {
    a.fromBufferAttribute(P, f * 3); b.fromBufferAttribute(P, f * 3 + 1); c.fromBufferAttribute(P, f * 3 + 2);
    normals.push(new THREE.Vector3().crossVectors(b.clone().sub(a), c.clone().sub(a)).normalize());
  }
  // Neighbours across shared edges (by position).
  const key = (i: number) => `${Math.round(P.getX(i) * 1e5)},${Math.round(P.getY(i) * 1e5)},${Math.round(P.getZ(i) * 1e5)}`;
  const edgeFaces = new Map<string, number[]>();
  for (let f = 0; f < nf; f++) for (let k = 0; k < 3; k++) {
    const p = key(f * 3 + k), q = key(f * 3 + ((k + 1) % 3));
    const e = p < q ? `${p}|${q}` : `${q}|${p}`;
    const l = edgeFaces.get(e);
    if (l) l.push(f); else edgeFaces.set(e, [f]);
  }
  const nb: number[][] = Array.from({ length: nf }, () => []);
  for (const l of edgeFaces.values()) for (const x of l) for (const y of l) if (x !== y) nb[x].push(y);
  const cos = Math.cos((angleLimit * Math.PI) / 180);
  const chartOf = new Int32Array(nf).fill(-1);
  const out: Chart[] = [];
  for (let s = 0; s < nf; s++) {
    if (chartOf[s] >= 0) continue;
    const n0 = normals[s].lengthSq() ? normals[s] : new THREE.Vector3(0, 0, 1);
    const faces = [s];
    chartOf[s] = out.length;
    for (let qi = 0; qi < faces.length; qi++) for (const t of nb[faces[qi]]) {
      if (chartOf[t] >= 0 || normals[t].dot(n0) < cos) continue;
      chartOf[t] = out.length;
      faces.push(t);
    }
    // Lay the chart flat in the plane across its average direction.
    const avg = new THREE.Vector3();
    for (const f of faces) avg.add(normals[f]);
    avg.normalize();
    if (!avg.lengthSq()) avg.copy(n0);
    const u = Math.abs(avg.y) < 0.9 ? new THREE.Vector3(0, 1, 0).cross(avg).normalize() : new THREE.Vector3(1, 0, 0).cross(avg).normalize();
    const v = new THREE.Vector3().crossVectors(avg, u).normalize();
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const f of faces) for (let k = 0; k < 3; k++) {
      a.fromBufferAttribute(P, f * 3 + k);
      const x = a.dot(u), y = a.dot(v);
      x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
    }
    out.push({ faces, u, v, min: [x0, y0], max: [x1, y1] });
  }
  return out;
}

/** Places for boxes in rows (tallest first), all in a square: returns each box's corner and the scale to fit 0…1. */
export function pack(sizes: [number, number][], margin: number): { at: [number, number][]; scale: number } {
  const order = sizes.map((_, i) => i).sort((x, y) => sizes[y][1] - sizes[x][1]);
  const area = sizes.reduce((s, [w, h]) => s + (w + margin) * (h + margin), 0);
  const width = Math.max(Math.sqrt(area) * 1.15, ...sizes.map(([w]) => w + margin));
  const at: [number, number][] = sizes.map(() => [0, 0]);
  let x = 0, y = 0, row = 0;
  for (const i of order) {
    const [w, h] = sizes[i];
    if (x + w > width && x > 0) { x = 0; y += row + margin; row = 0; }
    at[i] = [x, y];
    x += w + margin;
    row = Math.max(row, h);
  }
  const total = Math.max(width, y + row);
  return { at, scale: total > 0 ? 1 / total : 1 };
}

/** Smart projection: a copy of the geometry (unshared triangles) with texture coordinates in 0…1. */
export function smartUv(g: THREE.BufferGeometry, angleLimit = 66, margin = 0.02): THREE.BufferGeometry {
  const out = g.index ? g.toNonIndexed() : g.clone();
  const P = out.attributes.position as THREE.BufferAttribute;
  const cs = charts(out, angleLimit);
  const sizes = cs.map((c) => [c.max[0] - c.min[0], c.max[1] - c.min[1]] as [number, number]);
  const longest = Math.max(1e-9, ...sizes.map(([w, h]) => Math.max(w, h)));
  const { at, scale } = pack(sizes, margin * longest * 2);
  const uv = new Float32Array(P.count * 2);
  const p = new THREE.Vector3();
  cs.forEach((c, i) => {
    for (const f of c.faces) for (let k = 0; k < 3; k++) {
      const vi = f * 3 + k;
      p.fromBufferAttribute(P, vi);
      uv[vi * 2] = (p.dot(c.u) - c.min[0] + at[i][0]) * scale;
      uv[vi * 2 + 1] = (p.dot(c.v) - c.min[1] + at[i][1]) * scale;
    }
  });
  out.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  if (!out.attributes.normal) out.computeVertexNormals();
  return out;
}

// ---------------------------------------------------------------- conformal unwrap

/** Points at one place as one, the triangles' directions, and which triangles meet across each edge. */
function welded(P: THREE.BufferAttribute) {
  const nf = P.count / 3;
  const place = new Map<string, number>(), of = new Int32Array(P.count);
  for (let i = 0; i < P.count; i++) {
    const k = `${Math.round(P.getX(i) * 1e5)},${Math.round(P.getY(i) * 1e5)},${Math.round(P.getZ(i) * 1e5)}`;
    let id = place.get(k);
    if (id === undefined) { id = place.size; place.set(k, id); }
    of[i] = id;
  }
  const nv = place.size;
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  const normals: THREE.Vector3[] = [], areas: number[] = [], centres: THREE.Vector3[] = [];
  for (let f = 0; f < nf; f++) {
    a.fromBufferAttribute(P, f * 3); b.fromBufferAttribute(P, f * 3 + 1); c.fromBufferAttribute(P, f * 3 + 2);
    const n = new THREE.Vector3().crossVectors(b.clone().sub(a), c.clone().sub(a));
    areas.push(n.length() / 2);
    normals.push(n.normalize());
    centres.push(a.clone().add(b).add(c).divideScalar(3));
  }
  const edges = new Map<number, number[]>();
  for (let f = 0; f < nf; f++) for (let k = 0; k < 3; k++) {
    const p = of[f * 3 + k], q = of[f * 3 + ((k + 1) % 3)];
    const e = p < q ? p * nv + q : q * nv + p;
    const l = edges.get(e);
    if (l) l.push(f); else edges.set(e, [f]);
  }
  return { of, nv, nf, normals, areas, centres, edges };
}

type Welded = ReturnType<typeof welded>;

/** Whether the triangles make one piece with one border and no handles (a disc), which lies flat without cuts. */
function isDisc(w: Welded, faces: number[]): boolean {
  const vs = new Set<number>(), es = new Map<number, number>();
  for (const f of faces) for (let k = 0; k < 3; k++) {
    const p = w.of[f * 3 + k], q = w.of[f * 3 + ((k + 1) % 3)];
    vs.add(p);
    const e = p < q ? p * w.nv + q : q * w.nv + p;
    es.set(e, (es.get(e) ?? 0) + 1);
  }
  let border = 0;
  for (const n of es.values()) { if (n > 2) return false; if (n === 1) border++; }
  return border > 0 && vs.size - es.size + faces.length === 1;
}

/** The pieces the triangles make when joined only across the given neighbours. */
function pieces(faces: number[], nb: number[][]): number[][] {
  const inSet = new Set(faces), seen = new Set<number>(), out: number[][] = [];
  for (const s of faces) {
    if (seen.has(s)) continue;
    const piece = [s];
    seen.add(s);
    for (let i = 0; i < piece.length; i++) for (const t of nb[piece[i]]) if (inSet.has(t) && !seen.has(t)) { seen.add(t); piece.push(t); }
    out.push(piece);
  }
  return out;
}

/** The main directions of a piece (largest spread first). */
function axesOf(w: Welded, faces: number[]): { centre: THREE.Vector3; axes: THREE.Vector3[] } {
  const centre = new THREE.Vector3();
  let total = 0;
  for (const f of faces) { centre.addScaledVector(w.centres[f], w.areas[f] + 1e-12); total += w.areas[f] + 1e-12; }
  centre.divideScalar(total);
  const C = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  const d = new THREE.Vector3();
  for (const f of faces) {
    d.copy(w.centres[f]).sub(centre);
    const m = w.areas[f] + 1e-12, v = [d.x, d.y, d.z];
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) C[i * 3 + j] += m * v[i] * v[j];
  }
  // Power iteration with deflation is plenty for a 3 × 3 spread.
  const axes: THREE.Vector3[] = [];
  const M = new THREE.Matrix3().fromArray(C).transpose();
  for (let k = 0; k < 3; k++) {
    let v = new THREE.Vector3(0.577 + k * 0.1, 0.577 - k * 0.2, 0.577 + k * 0.05).normalize();
    for (let it = 0; it < 64; it++) {
      const nv = v.clone().applyMatrix3(M);
      for (const a of axes) nv.addScaledVector(a, -nv.dot(a));
      if (nv.lengthSq() < 1e-30) break;
      v = nv.normalize();
    }
    for (const a of axes) v.addScaledVector(a, -v.dot(a));
    if (v.lengthSq() < 1e-12) v = k === 2 && axes.length === 2 ? new THREE.Vector3().crossVectors(axes[0], axes[1]) : new THREE.Vector3(k === 0 ? 1 : 0, k === 1 ? 1 : 0, k === 2 ? 1 : 0);
    axes.push(v.normalize());
  }
  return { centre, axes };
}

/** Cuts a piece that is not a disc (a closed shell, a tube, a ring) in two across one of its main directions,
 *  choosing the cut that leaves discs, until every piece is one. */
function intoDiscs(w: Welded, faces: number[], nb: number[][], depth = 0): number[][] {
  if (faces.length < 2 || depth > 8 || isDisc(w, faces)) return [faces];
  const { centre, axes } = axesOf(w, faces);
  let best: number[][] | null = null, bestScore = -Infinity;
  for (const ax of axes) {
    const side = (f: number) => w.centres[f].clone().sub(centre).dot(ax) >= 0;
    const a = faces.filter(side), b = faces.filter((f) => !side(f));
    if (!a.length || !b.length) continue;
    const parts = [...pieces(a, nb), ...pieces(b, nb)];
    const discs = parts.filter((p) => isDisc(w, p)).length;
    const score = discs / parts.length + 0.1 * (Math.min(a.length, b.length) / Math.max(a.length, b.length)) - 0.01 * parts.length;
    if (score > bestScore) { bestScore = score; best = parts; }
  }
  if (!best) return [faces];
  return best.flatMap((p) => intoDiscs(w, p, nb, depth + 1));
}

/** Least-squares conformal map of one disc: flat coordinates per welded point, keeping the triangles' angles as
 *  well as can be. Two far-apart points are pinned; the rest come from a conjugate-gradient solve. */
function conformal(P: THREE.BufferAttribute, w: Welded, faces: number[]): Map<number, [number, number]> | null {
  const local = new Map<number, number>(), pos: THREE.Vector3[] = [];
  for (const f of faces) for (let k = 0; k < 3; k++) {
    const v = w.of[f * 3 + k];
    if (!local.has(v)) { local.set(v, pos.length); pos.push(new THREE.Vector3().fromBufferAttribute(P, f * 3 + k)); }
  }
  const n = pos.length;
  const { axes } = axesOf(w, faces);
  let lo = 0, hi = 0;
  for (let i = 1; i < n; i++) { if (pos[i].dot(axes[0]) < pos[lo].dot(axes[0])) lo = i; if (pos[i].dot(axes[0]) > pos[hi].dot(axes[0])) hi = i; }
  const span = pos[hi].distanceTo(pos[lo]);
  if (lo === hi || span < 1e-12) return null;
  // The rows: two per triangle (real and imaginary parts), up to six terms each, over u (0…n-1) and v (n…2n-1).
  const cols: number[] = [], vals: number[] = [], start: number[] = [0];
  const e1 = new THREE.Vector3(), e2 = new THREE.Vector3(), nrm = new THREE.Vector3(), d = new THREE.Vector3();
  for (const f of faces) {
    const ids = [0, 1, 2].map((k) => local.get(w.of[f * 3 + k])!);
    const [p0, p1, p2] = ids.map((i) => pos[i]);
    e1.copy(p1).sub(p0);
    const l1 = e1.length();
    nrm.crossVectors(e1, d.copy(p2).sub(p0));
    const area2 = nrm.length();
    if (l1 < 1e-12 || area2 < 1e-14) continue;
    e1.divideScalar(l1);
    nrm.divideScalar(area2);
    e2.crossVectors(nrm, e1);
    const x = [0, l1, d.copy(p2).sub(p0).dot(e1)], y = [0, 0, d.copy(p2).sub(p0).dot(e2)];
    const s = 1 / Math.sqrt(area2);
    const wr = [(x[2] - x[1]) * s, (x[0] - x[2]) * s, (x[1] - x[0]) * s];
    const wi = [(y[2] - y[1]) * s, (y[0] - y[2]) * s, (y[1] - y[0]) * s];
    for (let j = 0; j < 3; j++) { cols.push(ids[j], ids[j] + n); vals.push(wr[j], -wi[j]); }
    start.push(cols.length);
    for (let j = 0; j < 3; j++) { cols.push(ids[j], ids[j] + n); vals.push(wi[j], wr[j]); }
    start.push(cols.length);
  }
  const rows = start.length - 1;
  if (!rows) return null;
  const pinned = new Float64Array(2 * n).fill(NaN);
  pinned[lo] = 0; pinned[lo + n] = 0; pinned[hi] = span; pinned[hi + n] = 0;
  // A starting guess: the piece seen flat from its average direction, lined up with the pins.
  const avg = new THREE.Vector3();
  for (const f of faces) avg.addScaledVector(w.normals[f], w.areas[f]);
  const ax = pos[hi].clone().sub(pos[lo]).normalize();
  avg.addScaledVector(ax, -avg.dot(ax));
  if (avg.lengthSq() < 1e-12) avg.copy(axes[2]).addScaledVector(ax, -axes[2].dot(ax));
  avg.normalize();
  const ay = new THREE.Vector3().crossVectors(avg, ax).normalize();
  const x = new Float64Array(2 * n);
  for (let i = 0; i < n; i++) { d.copy(pos[i]).sub(pos[lo]); x[i] = d.dot(ax); x[i + n] = d.dot(ay); }
  for (let i = 0; i < 2 * n; i++) if (!Number.isNaN(pinned[i])) x[i] = pinned[i];
  const free = (i: number) => Number.isNaN(pinned[i]);
  // Normal equations over the free unknowns, Jacobi-preconditioned conjugate gradients.
  const N = 2 * n;
  const rowDot = (r: number, v: Float64Array, onlyFree: boolean) => {
    let s = 0;
    for (let k = start[r]; k < start[r + 1]; k++) if (!onlyFree || free(cols[k])) s += vals[k] * v[cols[k]];
    return s;
  };
  const AtA = (v: Float64Array, out: Float64Array) => {
    out.fill(0);
    for (let r = 0; r < rows; r++) {
      const s = rowDot(r, v, true);
      for (let k = start[r]; k < start[r + 1]; k++) if (free(cols[k])) out[cols[k]] += vals[k] * s;
    }
  };
  const b = new Float64Array(N), diag = new Float64Array(N);
  const xp = new Float64Array(N);
  for (let i = 0; i < N; i++) if (!free(i)) xp[i] = pinned[i];
  for (let r = 0; r < rows; r++) {
    let s = 0;
    for (let k = start[r]; k < start[r + 1]; k++) if (!free(cols[k])) s += vals[k] * xp[cols[k]];
    for (let k = start[r]; k < start[r + 1]; k++) if (free(cols[k])) { b[cols[k]] -= vals[k] * s; diag[cols[k]] += vals[k] * vals[k]; }
  }
  const xf = new Float64Array(N);
  for (let i = 0; i < N; i++) if (free(i)) xf[i] = x[i];
  const r = new Float64Array(N), z = new Float64Array(N), p = new Float64Array(N), q = new Float64Array(N);
  AtA(xf, q);
  let bn = 0;
  for (let i = 0; i < N; i++) { r[i] = free(i) ? b[i] - q[i] : 0; z[i] = diag[i] > 0 ? r[i] / diag[i] : 0; p[i] = z[i]; bn += b[i] * b[i]; }
  let rz = 0;
  for (let i = 0; i < N; i++) rz += r[i] * z[i];
  const tol = 1e-20 * Math.max(bn, 1e-30);
  for (let it = 0; it < Math.max(200, 6 * n); it++) {
    let rr = 0;
    for (let i = 0; i < N; i++) rr += r[i] * r[i];
    if (rr < tol) break;
    AtA(p, q);
    let pq = 0;
    for (let i = 0; i < N; i++) pq += p[i] * q[i];
    if (Math.abs(pq) < 1e-300) break;
    const alpha = rz / pq;
    for (let i = 0; i < N; i++) { xf[i] += alpha * p[i]; r[i] -= alpha * q[i]; z[i] = diag[i] > 0 ? r[i] / diag[i] : 0; }
    let rz2 = 0;
    for (let i = 0; i < N; i++) rz2 += r[i] * z[i];
    const beta = rz2 / rz;
    rz = rz2;
    for (let i = 0; i < N; i++) p[i] = z[i] + beta * p[i];
  }
  const out = new Map<number, [number, number]>();
  for (const [v, i] of local) out.set(v, free(i) ? [xf[i], xf[i + n]] : [pinned[i], pinned[i + n]]);
  if ([...out.values()].some(([u, v]) => !Number.isFinite(u) || !Number.isFinite(v))) return null;
  return out;
}

/** Conformal unwrap: the surface is cut where it bends more than `angleLimit` (degrees), a piece that is not a
 *  disc (a closed shell, a tube) is cut in two until it is, each piece is laid flat keeping its angles (least
 *  squares conformal maps), scaled to its true area, turned to its tightest box, and all are packed into 0…1. */
export function conformalUv(g: THREE.BufferGeometry, angleLimit = 70, margin = 0.02): THREE.BufferGeometry {
  const out = g.index ? g.toNonIndexed() : g.clone();
  const P = out.attributes.position as THREE.BufferAttribute;
  const w = welded(P);
  const cos = Math.cos((angleLimit * Math.PI) / 180);
  const nb: number[][] = Array.from({ length: w.nf }, () => []);
  for (const l of w.edges.values()) if (l.length === 2 && w.normals[l[0]].dot(w.normals[l[1]]) >= cos) { nb[l[0]].push(l[1]); nb[l[1]].push(l[0]); }
  const all = Array.from({ length: w.nf }, (_, f) => f).filter((f) => w.areas[f] > 1e-14);
  const discs = pieces(all, nb).flatMap((p) => intoDiscs(w, p, nb));
  const flat: { faces: number[]; at: Map<number, [number, number]>; min: [number, number]; size: [number, number] }[] = [];
  for (const faces of discs) {
    let at = conformal(P, w, faces);
    const area2 = (m: Map<number, [number, number]>) => {
      let s = 0;
      for (const f of faces) {
        const [a, b, c] = [0, 1, 2].map((k) => m.get(w.of[f * 3 + k])!);
        s += ((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])) / 2;
      }
      return s;
    };
    if (at) {
      // Mirror a piece laid face down; fall back to a flat projection if many triangles still fold over.
      if (area2(at) < 0) for (const [k, [u, v]] of at) at.set(k, [u, -v]);
      let folded = 0, total = 0;
      for (const f of faces) {
        const [a, b, c] = [0, 1, 2].map((k) => at!.get(w.of[f * 3 + k])!);
        const s = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);
        total += Math.abs(s);
        if (s < 0) folded += -s;
      }
      if (folded > 0.02 * total) at = null;
    }
    if (!at) {
      const avg = new THREE.Vector3();
      for (const f of faces) avg.addScaledVector(w.normals[f], w.areas[f]);
      if (avg.lengthSq() < 1e-20) avg.set(0, 0, 1);
      avg.normalize();
      const u = Math.abs(avg.y) < 0.9 ? new THREE.Vector3(0, 1, 0).cross(avg).normalize() : new THREE.Vector3(1, 0, 0).cross(avg).normalize();
      const v = new THREE.Vector3().crossVectors(avg, u);
      at = new Map();
      const p = new THREE.Vector3();
      for (const f of faces) for (let k = 0; k < 3; k++) { p.fromBufferAttribute(P, f * 3 + k); at.set(w.of[f * 3 + k], [p.dot(u), p.dot(v)]); }
    }
    // True size, then the turn with the smallest box.
    let a3 = 0;
    for (const f of faces) a3 += w.areas[f];
    const a2 = Math.abs(area2(at));
    const s = a2 > 1e-20 ? Math.sqrt(a3 / a2) : 1;
    let bestA = 0, bestBox = Infinity;
    for (let deg = 0; deg < 90; deg += 3) {
      const c = Math.cos((deg * Math.PI) / 180), sn = Math.sin((deg * Math.PI) / 180);
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const [u, v] of at.values()) { const x = u * c - v * sn, y = u * sn + v * c; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
      const box = (x1 - x0) * (y1 - y0);
      if (box < bestBox - 1e-12) { bestBox = box; bestA = deg; }
    }
    const c = Math.cos((bestA * Math.PI) / 180), sn = Math.sin((bestA * Math.PI) / 180);
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [k, [u, v]] of at) {
      const x = (u * c - v * sn) * s, y = (u * sn + v * c) * s;
      at.set(k, [x, y]);
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    }
    flat.push({ faces, at, min: [x0, y0], size: [x1 - x0, y1 - y0] });
  }
  const longest = Math.max(1e-9, ...flat.map((f) => Math.max(...f.size)));
  const { at: places, scale } = pack(flat.map((f) => f.size), margin * longest * 2);
  const uv = new Float32Array(P.count * 2);
  flat.forEach((piece, i) => {
    for (const f of piece.faces) for (let k = 0; k < 3; k++) {
      const vi = f * 3 + k, [x, y] = piece.at.get(w.of[vi])!;
      uv[vi * 2] = (x - piece.min[0] + places[i][0]) * scale;
      uv[vi * 2 + 1] = (y - piece.min[1] + places[i][1]) * scale;
    }
  });
  out.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  if (!out.attributes.normal) out.computeVertexNormals();
  out.userData.uvPieces = flat.length;
  return out;
}
