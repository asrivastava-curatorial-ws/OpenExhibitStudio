// Bevel: the edges where the surface turns sharper than an angle are cut off. The smooth pieces between those
// edges (a cube's six sides, a cylinder's caps and side) are drawn in from each edge by the width, and new strips
// (flat, or rounded with more segments) join them across the edges, with a patch at each corner where three or
// more pieces meet. The width is held back where a larger one would fold triangles over.

import * as THREE from 'three';

interface Copy { at: THREE.Vector3; normal: THREE.Vector3; dir: THREE.Vector3 }

export function bevel(g: THREE.BufferGeometry, width: number, segments = 1, angle = 30): THREE.BufferGeometry {
  const src = g.index ? g.toNonIndexed() : g;
  const P = src.attributes.position as THREE.BufferAttribute;
  const UV = src.attributes.uv as THREE.BufferAttribute | undefined;
  const COL = src.attributes.color as THREE.BufferAttribute | undefined;
  const NOR = src.attributes.normal as THREE.BufferAttribute | undefined;
  const nf = P.count / 3;
  const s = Math.max(1, Math.round(segments));
  if (width <= 0) return src === g ? g.clone() : src;

  // Points at one place as one.
  const place = new Map<string, number>(), of = new Int32Array(P.count), vpos: THREE.Vector3[] = [];
  for (let i = 0; i < P.count; i++) {
    const k = `${Math.round(P.getX(i) * 1e5)},${Math.round(P.getY(i) * 1e5)},${Math.round(P.getZ(i) * 1e5)}`;
    let id = place.get(k);
    if (id === undefined) { id = vpos.length; place.set(k, id); vpos.push(new THREE.Vector3().fromBufferAttribute(P, i)); }
    of[i] = id;
  }
  const nv = vpos.length;
  const normals: THREE.Vector3[] = [], live: boolean[] = [];
  const e1 = new THREE.Vector3(), e2 = new THREE.Vector3();
  for (let f = 0; f < nf; f++) {
    const [a, b, c] = [0, 1, 2].map((k) => vpos[of[f * 3 + k]]);
    const n = new THREE.Vector3().crossVectors(e1.copy(b).sub(a), e2.copy(c).sub(a));
    live.push(n.length() > 1e-14 && of[f * 3] !== of[f * 3 + 1] && of[f * 3 + 1] !== of[f * 3 + 2] && of[f * 3] !== of[f * 3 + 2]);
    normals.push(n.normalize());
  }
  const ekey = (p: number, q: number) => (p < q ? p * nv + q : q * nv + p);
  const edges = new Map<number, number[]>();
  for (let f = 0; f < nf; f++) {
    if (!live[f]) continue;
    for (let k = 0; k < 3; k++) {
      const e = ekey(of[f * 3 + k], of[f * 3 + ((k + 1) % 3)]);
      const l = edges.get(e);
      if (l) l.push(f); else edges.set(e, [f]);
    }
  }
  // Smooth pieces: triangles joined across edges that turn less than the angle.
  const cos = Math.cos((angle * Math.PI) / 180);
  const region = new Int32Array(nf).fill(-1);
  const nb: number[][] = Array.from({ length: nf }, () => []);
  for (const l of edges.values()) if (l.length === 2 && normals[l[0]].dot(normals[l[1]]) >= cos) { nb[l[0]].push(l[1]); nb[l[1]].push(l[0]); }
  let regions = 0;
  for (let f0 = 0; f0 < nf; f0++) {
    if (!live[f0] || region[f0] >= 0) continue;
    const stack = [f0];
    region[f0] = regions;
    while (stack.length) for (const t of nb[stack.pop()!]) if (region[t] < 0) { region[t] = regions; stack.push(t); }
    regions++;
  }
  // The edges to bevel: two triangles in different pieces.
  type BEdge = { a: number; b: number; f1: number; f2: number };
  const bedges: BEdge[] = [];
  for (const [e, l] of edges) {
    if (l.length !== 2 || region[l[0]] === region[l[1]]) continue;
    const a = Math.floor(e / nv), b = e % nv;
    bedges.push({ a, b, f1: l[0], f2: l[1] });
  }
  if (!bedges.length) return src === g ? g.clone() : src;

  const third = (f: number, x: number, y: number) => { for (let k = 0; k < 3; k++) { const v = of[f * 3 + k]; if (v !== x && v !== y) return v; } return x; };
  // Each piece's copy of each point on a bevelled edge: its own direction there, and which way it moves in.
  const ckey = (r: number, v: number) => r * nv + v;
  const sides = new Map<number, { other: number; face: number }[]>();
  // For each point and pair of pieces, the bevelled edges between them there (their far ends).
  const pairs = new Map<string, number[]>();
  for (const e of bedges) {
    for (const [f, x, y] of [[e.f1, e.a, e.b], [e.f1, e.b, e.a], [e.f2, e.a, e.b], [e.f2, e.b, e.a]] as const) {
      const k = ckey(region[f], x);
      const l = sides.get(k);
      if (l) l.push({ other: y, face: f }); else sides.set(k, [{ other: y, face: f }]);
    }
    for (const [x, y] of [[e.a, e.b], [e.b, e.a]]) {
      const k = `${x},${Math.min(region[e.f1], region[e.f2])},${Math.max(region[e.f1], region[e.f2])}`;
      const l = pairs.get(k);
      if (l) l.push(y); else pairs.set(k, [y]);
    }
  }
  const rnormal = new Map<number, THREE.Vector3>();
  for (let f = 0; f < nf; f++) {
    if (!live[f]) continue;
    for (let k = 0; k < 3; k++) {
      const key = ckey(region[f], of[f * 3 + k]);
      if (!sides.has(key)) continue;
      const v = vpos[of[f * 3 + k]], p = vpos[of[f * 3 + ((k + 1) % 3)]], q = vpos[of[f * 3 + ((k + 2) % 3)]];
      const ang = e1.copy(p).sub(v).angleTo(e2.copy(q).sub(v));
      const n = rnormal.get(key) ?? new THREE.Vector3();
      n.addScaledVector(normals[f], ang);
      rnormal.set(key, n);
    }
  }
  const copies = new Map<number, Copy>();
  const d = new THREE.Vector3(), t = new THREE.Vector3();
  for (const [key, list] of sides) {
    const v = key % nv;
    const N = (rnormal.get(key) ?? new THREE.Vector3(0, 0, 1)).clone().normalize();
    const seen = new Set<number>(), ms: THREE.Vector3[] = [];
    for (const { other, face } of list) {
      if (seen.has(other)) continue;
      seen.add(other);
      d.copy(vpos[other]).sub(vpos[v]);
      d.addScaledVector(N, -d.dot(N)).normalize();
      t.copy(vpos[third(face, v, other)]).sub(vpos[v]);
      const m = t.clone().addScaledVector(d, -t.dot(d));
      m.addScaledVector(N, -m.dot(N));
      if (m.lengthSq() < 1e-20) continue;
      ms.push(m.normalize());
    }
    const dir = new THREE.Vector3();
    if (ms.length === 1) dir.copy(ms[0]);
    else if (ms.length === 2) {
      const c = ms[0].dot(ms[1]);
      if (1 + c > 0.05) dir.copy(ms[0]).add(ms[1]).divideScalar(1 + c);
      else dir.copy(ms[0]);
    } else if (ms.length > 2) { for (const m of ms) dir.add(m); dir.normalize(); }
    if (dir.length() > 3) dir.setLength(3);
    copies.set(key, { at: vpos[v].clone(), normal: N, dir });
  }
  // Hold the width back where triangles would fold: each triangle's area, as its points move in, stays above 5 %.
  let w = width;
  const moved = (f: number, k: number) => copies.get(ckey(region[f], of[f * 3 + k]))?.dir;
  for (let f = 0; f < nf; f++) {
    if (!live[f]) continue;
    const ds = [0, 1, 2].map((k) => moved(f, k));
    if (!ds.some(Boolean)) continue;
    const p = [0, 1, 2].map((k) => vpos[of[f * 3 + k]]);
    const q = ds.map((x) => x ?? new THREE.Vector3());
    // area(w) · n = A + B w + C w²
    const u0 = p[1].clone().sub(p[0]), v0 = p[2].clone().sub(p[0]);
    const du = q[1].clone().sub(q[0]), dv = q[2].clone().sub(q[0]);
    const n = normals[f];
    const A = u0.clone().cross(v0).dot(n);
    const B = du.clone().cross(v0).dot(n) + u0.clone().cross(dv).dot(n);
    const C = du.clone().cross(dv).dot(n);
    // Smallest positive w with A + B w + C w² = 0.05 A.
    const a0 = 0.95 * A;
    let root = Infinity;
    if (Math.abs(C) < 1e-14) { if (B < 0) root = -a0 / B; }
    else {
      const disc = B * B - 4 * C * a0;
      if (disc >= 0) for (const r of [(-B - Math.sqrt(disc)) / (2 * C), (-B + Math.sqrt(disc)) / (2 * C)]) if (r > 1e-12) root = Math.min(root, r);
    }
    w = Math.min(w, root);
  }
  for (const c of copies.values()) c.at.addScaledVector(c.dir, w);

  // Profiles across the edge at a point, from one piece's copy to the other's (a circular arc when rounded).
  const profiles = new Map<string, { p: THREE.Vector3[]; n: THREE.Vector3[] }>();
  const profile = (v: number, ra: number, rb: number) => {
    const lo = Math.min(ra, rb), hi = Math.max(ra, rb), key = `${v},${lo},${hi}`;
    let pr = profiles.get(key);
    if (!pr) {
      const A = copies.get(ckey(lo, v))!, B = copies.get(ckey(hi, v))!;
      // The arc is tangent to both pieces: its corner is on the edge, level with the two copies (at a corner of
      // the shape that is back along the edge; where the edge runs on through the point, the point itself).
      const V = vpos[v].clone();
      const others = pairs.get(key);
      if (others && others.length === 1) {
        const dirE = vpos[others[0]].clone().sub(vpos[v]).normalize();
        const mid = A.at.clone().add(B.at).multiplyScalar(0.5).sub(vpos[v]);
        V.addScaledVector(dirE, mid.dot(dirE));
      }
      const alpha = A.at.clone().sub(V).angleTo(B.at.clone().sub(V));
      const om = Number.isFinite(alpha) ? Math.sin(alpha / 2) : 1;
      pr = { p: [], n: [] };
      for (let i = 0; i <= s; i++) {
        const tt = i / s, b0 = (1 - tt) * (1 - tt), b1 = 2 * tt * (1 - tt) * om, b2 = tt * tt;
        pr.p.push(A.at.clone().multiplyScalar(b0).addScaledVector(V, b1).addScaledVector(B.at, b2).divideScalar(b0 + b1 + b2));
        pr.n.push(A.normal.clone().multiplyScalar(1 - tt).addScaledVector(B.normal, tt).normalize());
      }
      profiles.set(key, pr);
    }
    return ra <= rb ? pr : { p: [...pr.p].reverse(), n: [...pr.n].reverse() };
  };

  const pos: number[] = [], nor: number[] = [], uvs: number[] = [], cols: number[] = [];
  const cornerOf = (f: number, v: number) => { for (let k = 0; k < 3; k++) if (of[f * 3 + k] === v) return f * 3 + k; return f * 3; };
  const flatN = new THREE.Vector3();
  const tri = (pts: THREE.Vector3[], ns: (THREE.Vector3 | null)[], uv: ([number, number] | null)[], cl: ([number, number, number] | null)[]) => {
    flatN.crossVectors(e1.copy(pts[1]).sub(pts[0]), e2.copy(pts[2]).sub(pts[0]));
    if (flatN.lengthSq() < 1e-30) return;
    flatN.normalize();
    for (let k = 0; k < 3; k++) {
      pos.push(pts[k].x, pts[k].y, pts[k].z);
      const n = ns[k] ?? flatN;
      nor.push(n.x, n.y, n.z);
      if (UV) uvs.push(...(uv[k] ?? [0, 0]));
      if (COL) cols.push(...(cl[k] ?? [1, 1, 1]));
    }
  };
  const uvAt = (i: number): [number, number] | null => (UV ? [UV.getX(i), UV.getY(i)] : null);
  const colAt = (i: number): [number, number, number] | null => (COL ? [COL.getX(i), COL.getY(i), COL.getZ(i)] : null);
  const mix2 = <T extends number[]>(a: T | null, b: T | null, k: number) => (a && b ? (a.map((x, i) => x * (1 - k) + b[i] * k) as T) : a);

  // The pieces, drawn in.
  for (let f = 0; f < nf; f++) {
    if (!live[f]) continue;
    const pts = [0, 1, 2].map((k) => copies.get(ckey(region[f], of[f * 3 + k]))?.at ?? vpos[of[f * 3 + k]]);
    const ns = [0, 1, 2].map((k) => (NOR ? new THREE.Vector3().fromBufferAttribute(NOR, f * 3 + k) : null));
    tri(pts, ns, [0, 1, 2].map((k) => uvAt(f * 3 + k)), [0, 1, 2].map((k) => colAt(f * 3 + k)));
  }
  // Strips across the bevelled edges.
  const rounded = s > 1;
  for (const e of bedges) {
    let { a, b } = e;
    const { f1, f2 } = e;
    // Orient so that f1 runs a → b.
    const ka = cornerOf(f1, a) - f1 * 3;
    if (of[f1 * 3 + ((ka + 1) % 3)] !== b) [a, b] = [b, a];
    const r1 = region[f1], r2 = region[f2];
    const A = profile(a, r1, r2), B = profile(b, r1, r2);
    const ua1 = uvAt(cornerOf(f1, a)), ua2 = uvAt(cornerOf(f2, a)), ub1 = uvAt(cornerOf(f1, b)), ub2 = uvAt(cornerOf(f2, b));
    const ca1 = colAt(cornerOf(f1, a)), ca2 = colAt(cornerOf(f2, a)), cb1 = colAt(cornerOf(f1, b)), cb2 = colAt(cornerOf(f2, b));
    for (let i = 0; i < s; i++) {
      const t0 = i / s, t1 = (i + 1) / s;
      const pick = (pr: { n: THREE.Vector3[] }, j: number) => (rounded ? pr.n[j] : null);
      tri([B.p[i], A.p[i], A.p[i + 1]], [pick(B, i), pick(A, i), pick(A, i + 1)], [mix2(ub1, ub2, t0), mix2(ua1, ua2, t0), mix2(ua1, ua2, t1)], [mix2(cb1, cb2, t0), mix2(ca1, ca2, t0), mix2(ca1, ca2, t1)]);
      tri([B.p[i], A.p[i + 1], B.p[i + 1]], [pick(B, i), pick(A, i + 1), pick(B, i + 1)], [mix2(ub1, ub2, t0), mix2(ua1, ua2, t1), mix2(ub1, ub2, t1)], [mix2(cb1, cb2, t0), mix2(ca1, ca2, t1), mix2(cb1, cb2, t1)]);
    }
  }
  // Corners where three or more pieces meet.
  const piecesAt = new Map<number, number[]>();
  for (const key of copies.keys()) {
    const v = key % nv, r = Math.floor(key / nv);
    const l = piecesAt.get(v);
    if (l) l.push(r); else piecesAt.set(v, [r]);
  }
  for (const [v, rs] of piecesAt) {
    if (rs.length < 3) continue;
    const V = vpos[v];
    const N = new THREE.Vector3();
    for (const r of rs) N.add(copies.get(ckey(r, v))!.normal);
    N.normalize();
    const x0 = copies.get(ckey(rs[0], v))!.at.clone().sub(V);
    x0.addScaledVector(N, -x0.dot(N));
    if (x0.lengthSq() < 1e-20) x0.set(1, 0, 0).addScaledVector(N, -N.x);
    x0.normalize();
    const y0 = new THREE.Vector3().crossVectors(N, x0);
    const ang = (r: number) => { const p = copies.get(ckey(r, v))!.at.clone().sub(V); return Math.atan2(p.dot(y0), p.dot(x0)); };
    const order = [...rs].sort((p, q) => ang(p) - ang(q));
    const ring: THREE.Vector3[] = [], ringN: THREE.Vector3[] = [];
    const closed = order.every((ra, i) => pairs.has(`${v},${Math.min(ra, order[(i + 1) % order.length])},${Math.max(ra, order[(i + 1) % order.length])}`));
    for (let i = 0; i < order.length; i++) {
      const ra = order[i], rb = order[(i + 1) % order.length];
      if (pairs.has(`${v},${Math.min(ra, rb)},${Math.max(ra, rb)}`)) {
        const pr = profile(v, ra, rb);
        for (let j = 0; j < pr.p.length - 1; j++) { ring.push(pr.p[j]); ringN.push(pr.n[j]); }
      } else { const c = copies.get(ckey(ra, v))!; ring.push(c.at); ringN.push(c.normal); }
    }
    const faceUv = (() => { if (!UV) return null; let u = 0, vv = 0, n = 0; for (let f = 0; f < nf; f++) if (live[f]) for (let k = 0; k < 3; k++) if (of[f * 3 + k] === v) { u += UV.getX(f * 3 + k); vv += UV.getY(f * 3 + k); n++; } return n ? [u / n, vv / n] as [number, number] : null; })();
    if (ring.length === 3 && !rounded) {
      tri([ring[0], ring[1], ring[2]], [null, null, null], [faceUv, faceUv, faceUv], [null, null, null]);
      continue;
    }
    // Three pieces, rounded: a curved triangle of rows, its inside on the ball that touches all three pieces.
    if (rounded && closed && order.length === 3) {
      const ns = order.map((r) => copies.get(ckey(r, v))!.normal);
      const M = new THREE.Matrix3().set(ns[0].x, ns[0].y, ns[0].z, ns[1].x, ns[1].y, ns[1].z, ns[2].x, ns[2].y, ns[2].z);
      if (Math.abs(M.determinant()) > 1e-6) {
        const rhs = new THREE.Vector3(...ns.map((n) => n.dot(V) - w));
        const c0 = rhs.applyMatrix3(M.clone().invert());
        let R = 0;
        for (const q of ring) R += q.distanceTo(c0);
        R /= ring.length;
        // Grid points (i, j), i + j ≤ s: the sides are the three profiles, A → B, B → C, C → A.
        const sideAB = profile(v, order[0], order[1]), sideBC = profile(v, order[1], order[2]), sideCA = profile(v, order[2], order[0]);
        const A0 = sideAB.p[0], B0 = sideBC.p[0], C0 = sideCA.p[0];
        const gp = (i: number, j: number): { p: THREE.Vector3; n: THREE.Vector3 } => {
          if (j === 0) return { p: sideAB.p[i], n: sideAB.n[i] };
          if (i + j === s) return { p: sideBC.p[j], n: sideBC.n[j] };
          if (i === 0) return { p: sideCA.p[s - j], n: sideCA.n[s - j] };
          const flat = A0.clone().multiplyScalar((s - i - j) / s).addScaledVector(B0, i / s).addScaledVector(C0, j / s);
          const n = flat.sub(c0).normalize();
          return { p: c0.clone().addScaledVector(n, R), n };
        };
        for (let i = 0; i < s; i++) for (let j = 0; i + j < s; j++) {
          const a = gp(i, j), b = gp(i + 1, j), c = gp(i, j + 1);
          tri([a.p, b.p, c.p], [a.n, b.n, c.n], [faceUv, faceUv, faceUv], [null, null, null]);
          if (i + j < s - 1) {
            const d2 = gp(i + 1, j + 1);
            tri([b.p, d2.p, c.p], [b.n, d2.n, c.n], [faceUv, faceUv, faceUv], [null, null, null]);
          }
        }
        continue;
      }
    }
    const mean = new THREE.Vector3();
    for (const r of rs) mean.add(copies.get(ckey(r, v))!.at);
    mean.divideScalar(rs.length);
    const C = rounded ? V.clone().lerp(mean, 0.634) : ring.reduce((acc, p) => acc.add(p), new THREE.Vector3()).divideScalar(ring.length);
    for (let i = 0; i < ring.length; i++) {
      const j = (i + 1) % ring.length;
      tri([C, ring[i], ring[j]], rounded ? [N, ringN[i], ringN[j]] : [null, null, null], [faceUv, faceUv, faceUv], [null, null, null]);
    }
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  if (UV) out.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  if (COL) out.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
  out.computeBoundingBox();
  out.computeBoundingSphere();
  out.userData.bevelWidth = w;
  return out;
}
