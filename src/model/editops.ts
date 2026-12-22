// More edit-mode operations on triangles: poke (a point in the middle of each), inset (a smaller copy inside
// each, joined to its edges), fill holes (close each open loop of edges), and proportional editing weights (moving
// points pulls their neighbours with a soft falloff).

import * as THREE from 'three';

/** Every attribute of a vertex mixed from others (weights summing to 1), appended; returns its index. */
function mix(attrs: Record<string, number[]>, sizes: Record<string, number>, parts: [number, number][]): number {
  let idx = -1;
  for (const name of Object.keys(attrs)) {
    const n = sizes[name], arr = attrs[name];
    const v = new Array(n).fill(0);
    for (const [i, w] of parts) for (let k = 0; k < n; k++) v[k] += arr[i * n + k] * w;
    if (name === 'normal') { const l = Math.hypot(v[0], v[1], v[2]) || 1; for (let k = 0; k < 3; k++) v[k] /= l; }
    arr.push(...v);
    idx = arr.length / n - 1;
  }
  return idx;
}

function unpack(g: THREE.BufferGeometry) {
  const attrs: Record<string, number[]> = {}, sizes: Record<string, number> = {};
  for (const [name, a] of Object.entries(g.attributes)) { attrs[name] = Array.from((a as THREE.BufferAttribute).array as Float32Array); sizes[name] = (a as THREE.BufferAttribute).itemSize; }
  const index = g.index ? Array.from(g.index.array) : Array.from({ length: g.attributes.position.count }, (_, i) => i);
  return { attrs, sizes, index };
}

function pack(attrs: Record<string, number[]>, sizes: Record<string, number>, index: number[]): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  for (const name of Object.keys(attrs)) g.setAttribute(name, new THREE.Float32BufferAttribute(attrs[name], sizes[name]));
  g.setIndex(index);
  g.computeBoundingBox();
  g.computeBoundingSphere();
  return g;
}

/** A point in the middle of each chosen triangle, which becomes three. Returns the new triangles. */
export function poke(g: THREE.BufferGeometry, faces: number[]): { geometry: THREE.BufferGeometry; faces: number[] } {
  const { attrs, sizes, index } = unpack(g);
  const chosen = new Set(faces), out: number[] = [], made: number[] = [];
  for (let f = 0; f < index.length / 3; f++) {
    const [a, b, c] = [index[f * 3], index[f * 3 + 1], index[f * 3 + 2]];
    if (!chosen.has(f)) { out.push(a, b, c); continue; }
    const m = mix(attrs, sizes, [[a, 1 / 3], [b, 1 / 3], [c, 1 / 3]]);
    for (const t of [[a, b, m], [b, c, m], [c, a, m]]) { made.push(out.length / 3); out.push(...t); }
  }
  const geometry = pack(attrs, sizes, out);
  geometry.computeVertexNormals();
  return { geometry, faces: made };
}

/** A smaller copy inside each chosen triangle (by `amount`, 0…1 towards its middle), joined to its edges, and
 *  pushed out along it by `depth`. Returns the inner triangles. */
export function inset(g: THREE.BufferGeometry, faces: number[], amount: number, depth = 0): { geometry: THREE.BufferGeometry; faces: number[] } {
  const { attrs, sizes, index } = unpack(g);
  const chosen = new Set(faces), out: number[] = [], inner: number[] = [];
  const P = attrs.position;
  for (let f = 0; f < index.length / 3; f++) {
    const [a, b, c] = [index[f * 3], index[f * 3 + 1], index[f * 3 + 2]];
    if (!chosen.has(f)) { out.push(a, b, c); continue; }
    const t = Math.min(0.95, Math.max(0.01, amount));
    const third = (1 - t) / 1;
    const a2 = mix(attrs, sizes, [[a, third + t / 3], [b, t / 3], [c, t / 3]]);
    const b2 = mix(attrs, sizes, [[a, t / 3], [b, third + t / 3], [c, t / 3]]);
    const c2 = mix(attrs, sizes, [[a, t / 3], [b, t / 3], [c, third + t / 3]]);
    if (depth) {
      const v = (i: number) => new THREE.Vector3(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]);
      const n = new THREE.Vector3().crossVectors(v(b).sub(v(a)), v(c).sub(v(a))).normalize().multiplyScalar(depth);
      for (const i of [a2, b2, c2]) { P[i * 3] += n.x; P[i * 3 + 1] += n.y; P[i * 3 + 2] += n.z; }
    }
    inner.push(out.length / 3);
    out.push(a2, b2, c2);
    out.push(a, b, b2, a, b2, a2, b, c, c2, b, c2, b2, c, a, a2, c, a2, c2);
  }
  const geometry = pack(attrs, sizes, out);
  geometry.computeVertexNormals();
  return { geometry, faces: inner };
}

/** Closes every hole: each loop of edges with a triangle on one side only gets a fan from its middle. */
export function fillHoles(g: THREE.BufferGeometry): { geometry: THREE.BufferGeometry; holes: number } {
  const { attrs, sizes, index } = unpack(g);
  const P = attrs.position;
  // Points at one place count as one.
  const place = new Map<string, number>(), of: number[] = [];
  for (let i = 0; i < P.length / 3; i++) {
    const k = `${Math.round(P[i * 3] * 1e5)},${Math.round(P[i * 3 + 1] * 1e5)},${Math.round(P[i * 3 + 2] * 1e5)}`;
    if (!place.has(k)) place.set(k, i);
    of.push(place.get(k)!);
  }
  const count = new Map<string, number>(), next = new Map<number, number>();
  for (let f = 0; f < index.length; f += 3) for (let k = 0; k < 3; k++) {
    const a = of[index[f + k]], b = of[index[f + ((k + 1) % 3)]];
    const key = a < b ? `${a}_${b}` : `${b}_${a}`;
    count.set(key, (count.get(key) ?? 0) + 1);
  }
  for (let f = 0; f < index.length; f += 3) for (let k = 0; k < 3; k++) {
    const a = of[index[f + k]], b = of[index[f + ((k + 1) % 3)]];
    if (count.get(a < b ? `${a}_${b}` : `${b}_${a}`) === 1) next.set(a, b);
  }
  const seen = new Set<number>();
  let holes = 0;
  for (const startV of next.keys()) {
    if (seen.has(startV)) continue;
    const loop: number[] = [];
    for (let v = startV, guard = 0; !seen.has(v) && guard < 100000; guard++) {
      seen.add(v);
      loop.push(v);
      const n = next.get(v);
      if (n === undefined) break;
      v = n;
    }
    if (loop.length < 3) continue;
    holes++;
    const m = mix(attrs, sizes, loop.map((v) => [v, 1 / loop.length] as [number, number]));
    // The border runs one way round the triangles beside it: the fill runs the other way.
    for (let i = 0; i < loop.length; i++) index.push(loop[(i + 1) % loop.length], loop[i], m);
  }
  const geometry = pack(attrs, sizes, index);
  if (holes) geometry.computeVertexNormals();
  return { geometry, holes };
}

/** How much each point follows when the chosen ones move: 1 for them, falling off smoothly to 0 at `radius`. */
export function proportional(pos: THREE.BufferAttribute, chosen: number[], radius: number): Map<number, number> {
  const out = new Map<number, number>();
  for (const v of chosen) out.set(v, 1);
  if (radius <= 0) return out;
  const p = new THREE.Vector3(), q = new THREE.Vector3();
  const ch = chosen.map((v) => new THREE.Vector3().fromBufferAttribute(pos, v));
  for (let i = 0; i < pos.count; i++) {
    if (out.has(i)) continue;
    p.fromBufferAttribute(pos, i);
    let d = Infinity;
    for (const c of ch) d = Math.min(d, q.copy(p).sub(c).length());
    if (d < radius) { const t = d / radius; out.set(i, 1 - t * t * (3 - 2 * t)); }
  }
  return out;
}

// ---------------------------------------------------------------- dissolve and bridge

/** Points at one place as one: the place of each vertex, and one vertex standing for each place. */
function places(P: number[]) {
  const id = new Map<string, number>(), of: number[] = [], rep: number[] = [];
  for (let i = 0; i < P.length / 3; i++) {
    const k = `${Math.round(P[i * 3] * 1e5)},${Math.round(P[i * 3 + 1] * 1e5)},${Math.round(P[i * 3 + 2] * 1e5)}`;
    let p = id.get(k);
    if (p === undefined) { p = id.size; id.set(k, p); rep.push(i); }
    of.push(p);
  }
  return { of, rep };
}

/** Loops of border edges (a triangle on one side only), each running the way its triangles run. */
function borderLoops(index: number[], of: number[]): number[][] {
  const count = new Map<string, number>(), next = new Map<number, number>();
  const key = (a: number, b: number) => (a < b ? `${a}_${b}` : `${b}_${a}`);
  for (let f = 0; f < index.length; f += 3) for (let k = 0; k < 3; k++) {
    const e = key(of[index[f + k]], of[index[f + ((k + 1) % 3)]]);
    count.set(e, (count.get(e) ?? 0) + 1);
  }
  for (let f = 0; f < index.length; f += 3) for (let k = 0; k < 3; k++) {
    const a = of[index[f + k]], b = of[index[f + ((k + 1) % 3)]];
    if (count.get(key(a, b)) === 1) next.set(a, b);
  }
  const seen = new Set<number>(), loops: number[][] = [];
  for (const s of next.keys()) {
    if (seen.has(s)) continue;
    const loop: number[] = [];
    let v = s;
    while (!seen.has(v)) {
      seen.add(v);
      loop.push(v);
      const n = next.get(v);
      if (n === undefined) break;
      v = n;
    }
    if (v === s && loop.length >= 3) loops.push(loop);
  }
  return loops;
}

/** Triangles filling a loop of points without adding any (ear clipping in the plane that fits it best); the
 *  triangles run the way the loop runs. */
export function earClip(pts: THREE.Vector3[]): [number, number, number][] {
  const n = new THREE.Vector3();
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    n.x += (a.y - b.y) * (a.z + b.z); n.y += (a.z - b.z) * (a.x + b.x); n.z += (a.x - b.x) * (a.y + b.y);
  }
  if (n.lengthSq() < 1e-30) n.set(0, 0, 1);
  n.normalize();
  const u = Math.abs(n.x) < 0.9 ? new THREE.Vector3(1, 0, 0).cross(n).normalize() : new THREE.Vector3(0, 1, 0).cross(n).normalize();
  const v = new THREE.Vector3().crossVectors(n, u);
  const p2 = pts.map((p) => [p.dot(u), p.dot(v)] as [number, number]);
  const cross = (a: number[], b: number[], c: number[]) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const inside = (p: number[], a: number[], b: number[], c: number[]) => cross(a, b, p) >= -1e-12 && cross(b, c, p) >= -1e-12 && cross(c, a, p) >= -1e-12;
  const idx = pts.map((_, i) => i), out: [number, number, number][] = [];
  let guard = 0;
  while (idx.length > 3 && guard++ < 10000) {
    let cut = -1;
    for (let k = 0; k < idx.length && cut < 0; k++) {
      const a = idx[(k + idx.length - 1) % idx.length], b = idx[k], c = idx[(k + 1) % idx.length];
      if (cross(p2[a], p2[b], p2[c]) <= 1e-14) continue;
      if (idx.some((o) => o !== a && o !== b && o !== c && inside(p2[o], p2[a], p2[b], p2[c]))) continue;
      cut = k;
    }
    if (cut < 0) cut = 0; // folded loops: take the next corner anyway
    const a = idx[(cut + idx.length - 1) % idx.length], b = idx[cut], c = idx[(cut + 1) % idx.length];
    out.push([a, b, c]);
    idx.splice(cut, 1);
  }
  if (idx.length === 3) out.push([idx[0], idx[1], idx[2]]);
  return out;
}

/** Removes the chosen points and merges the triangles round them: each patch of removed triangles is replaced by
 *  triangles across its outline (without the chosen points, adding none), running the way the old ones ran. */
export function dissolve(g: THREE.BufferGeometry, verts: number[]): { geometry: THREE.BufferGeometry; faces: number[] } {
  const { attrs, sizes, index } = unpack(g);
  const { of, rep } = places(attrs.position);
  const gone = new Set(verts.map((v) => of[v]));
  const kept: number[] = [], removed: number[] = [];
  for (let f = 0; f < index.length; f += 3) (([0, 1, 2].some((k) => gone.has(of[index[f + k]]))) ? removed : kept).push(index[f], index[f + 1], index[f + 2]);
  // The outline of the removed patches: their edges not shared with another removed triangle, the way they ran.
  const runs = new Set<string>();
  for (let f = 0; f < removed.length; f += 3) for (let k = 0; k < 3; k++) runs.add(`${of[removed[f + k]]}>${of[removed[f + ((k + 1) % 3)]]}`);
  const next = new Map<number, number>(), vert = new Map<number, number>();
  for (let f = 0; f < removed.length; f += 3) for (let k = 0; k < 3; k++) {
    const a = of[removed[f + k]], b = of[removed[f + ((k + 1) % 3)]];
    if (!vert.has(a)) vert.set(a, removed[f + k]);
    if (!runs.has(`${b}>${a}`)) next.set(a, b);
  }
  const P = attrs.position, made: number[] = [], seen = new Set<number>();
  for (const s0 of next.keys()) {
    if (seen.has(s0)) continue;
    const loop: number[] = [];
    let v = s0;
    while (!seen.has(v)) { seen.add(v); loop.push(v); const n = next.get(v); if (n === undefined) break; v = n; }
    const ring = loop.filter((p) => !gone.has(p));
    if (ring.length < 3) continue;
    const ids = ring.map((p) => vert.get(p) ?? rep[p]);
    const pts = ids.map((i) => new THREE.Vector3(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]));
    for (const [a, b, c] of earClip(pts)) { made.push(kept.length / 3); kept.push(ids[a], ids[b], ids[c]); }
  }
  const geometry = pack(attrs, sizes, kept);
  geometry.computeVertexNormals();
  return { geometry, faces: made };
}

/** Joins two open loops of chosen border points with a band of triangles, matching the loops by length along
 *  them from the best-lined-up start. */
export function bridge(g: THREE.BufferGeometry, verts: number[]): { geometry: THREE.BufferGeometry; faces: number[] } | { error: string } {
  const { attrs, sizes, index } = unpack(g);
  const { of, rep } = places(attrs.position);
  const chosen = new Set(verts.map((v) => of[v]));
  const loops = borderLoops(index, of).filter((l) => l.every((p) => chosen.has(p)));
  if (loops.length !== 2) return { error: `Choose the points of two open loops (found ${loops.length})` };
  const P = attrs.position;
  const at = (p: number) => { const i = rep[p]; return new THREE.Vector3(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]); };
  // New triangles run along A forwards and along B backwards, each against the triangles already there.
  const A = [...loops[0]].reverse(), B0 = loops[1];
  const nA = A.length, nB = B0.length;
  let best = 0, bestCost = Infinity;
  for (let k = 0; k < nB; k++) {
    let cost = 0;
    for (let i = 0; i < nA; i++) cost += at(A[i]).distanceToSquared(at(B0[(k + Math.round((i * nB) / nA)) % nB]));
    if (cost < bestCost) { bestCost = cost; best = k; }
  }
  const B = B0.map((_, j) => B0[(best + j) % nB]);
  const params = (l: number[]) => {
    const t = [0];
    for (let i = 0; i < l.length; i++) t.push(t[i] + at(l[i]).distanceTo(at(l[(i + 1) % l.length])));
    return t.map((x) => x / (t[t.length - 1] || 1));
  };
  const tA = params(A), tB = params(B);
  const made: number[] = [];
  const vA = (i: number) => rep[A[i % nA]], vB = (j: number) => rep[B[j % nB]];
  let i = 0, j = 0;
  while (i < nA || j < nB) {
    if (j >= nB || (i < nA && tA[i + 1] <= tB[j + 1])) { made.push(index.length / 3); index.push(vA(i), vA(i + 1), vB(j)); i++; }
    else { made.push(index.length / 3); index.push(vA(i), vB(j + 1), vB(j)); j++; }
  }
  const geometry = pack(attrs, sizes, index);
  geometry.computeVertexNormals();
  return { geometry, faces: made };
}
