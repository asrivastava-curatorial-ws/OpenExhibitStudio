// Armatures (the Bone tool): elements of a layer linked by bones into trees. Each element turns about its joint
// (a point of its own); a bone runs from the parent's joint to the child's. Poses are the layer's keyframes:
// tweens between them turn each element relative to its parent (forward kinematics), so joints stay joined;
// dragging an element turns the chain above it so it follows the pointer (inverse kinematics, CCD).

import type { AnimArmature, AnimBoneLink, AnimElement, Id } from '../../shared/model';
import { IDENTITY, apply, invert, lerpMatrix, mul, rotation, translation, type M } from './geom';

export function matrixOf(el: AnimElement): M {
  return ((el as any).matrix as M | undefined) ?? IDENTITY;
}

export interface ArmTree {
  parent: Map<Id, Id>;
  kids: Map<Id, Id[]>;
  /** Parents before children. */
  order: Id[];
  bone: Map<Id, AnimBoneLink>;
}

export function armTree(arm: AnimArmature): ArmTree {
  const parent = new Map<Id, Id>(), kids = new Map<Id, Id[]>(), bone = new Map<Id, AnimBoneLink>();
  for (const b of arm.bones) {
    if (parent.has(b.el) || b.el === b.parent) continue;
    parent.set(b.el, b.parent);
    bone.set(b.el, b);
    if (!kids.has(b.parent)) kids.set(b.parent, []);
    kids.get(b.parent)!.push(b.el);
  }
  const order: Id[] = [];
  const seen = new Set<Id>();
  const visit = (id: Id, depth: number) => {
    if (seen.has(id) || depth > 64) return;
    seen.add(id);
    order.push(id);
    for (const k of kids.get(id) ?? []) visit(k, depth + 1);
  };
  const nodes = new Set<Id>([...parent.keys(), ...parent.values()]);
  for (const id of nodes) if (!parent.has(id)) visit(id, 0);
  return { parent, kids, order, bone };
}

/** The joint of an element, in its own coordinates. */
export function jointOf(arm: AnimArmature, id: Id): [number, number] {
  return arm.joints[id] ?? [0, 0];
}

/** Where an element's joint is (in the layer's coordinates). */
export function jointAt(arm: AnimArmature, id: Id, m: M): [number, number] {
  const j = jointOf(arm, id);
  return apply(m, j[0], j[1]);
}

/** An element and everything hanging from it. */
export function subtree(tree: ArmTree, id: Id): Id[] {
  const out: Id[] = [];
  const walk = (x: Id, d: number) => {
    if (d > 64) return;
    out.push(x);
    for (const k of tree.kids.get(x) ?? []) walk(k, d + 1);
  };
  walk(id, 0);
  return out;
}

/** Whether `id` hangs (directly or not) from `from`. */
export function hangsFrom(tree: ArmTree, id: Id, from: Id): boolean {
  let p = tree.parent.get(id);
  for (let i = 0; p && i < 64; i++) {
    if (p === from) return true;
    p = tree.parent.get(p);
  }
  return false;
}

/** The poses between two keyframes at t: each element turned relative to its parent about its joint. */
export function tweenPose(arm: AnimArmature, a: Map<Id, M>, b: Map<Id, M>, t: number, rotate = 0): Map<Id, M> {
  const tree = armTree(arm);
  const out = new Map<Id, M>();
  for (const id of tree.order) {
    const ma = a.get(id), mb = b.get(id);
    if (!ma || !mb) continue;
    const [jx, jy] = jointOf(arm, id);
    const Tj = translation(jx, jy), Tn = translation(-jx, -jy);
    const p = tree.parent.get(id);
    const pa = p ? a.get(p) : undefined, pb = p ? b.get(p) : undefined, pt = p ? out.get(p) : undefined;
    if (p && pa && pb && pt) {
      // Relative to the parent, with the joint as origin: the joint stays where the parent carries it.
      const la = mul(invert(pa), mul(ma, Tj)), lb = mul(invert(pb), mul(mb, Tj));
      out.set(id, mul(pt, mul(lerpMatrix(la, lb, t, 0), Tn)));
    } else out.set(id, mul(lerpMatrix(mul(ma, Tj), mul(mb, Tj), t, rotate), Tn));
  }
  return out;
}

/** Turns an element and everything hanging from it by `rad` about (cx, cy). */
export function turnSubtree(tree: ArmTree, mats: Map<Id, M>, id: Id, rad: number, cx: number, cy: number) {
  const R = rotation(rad, cx, cy);
  for (const x of subtree(tree, id)) {
    const m = mats.get(x);
    if (m) mats.set(x, mul(R, m));
  }
}

/** Moves an element and everything hanging from it. */
export function moveSubtree(tree: ArmTree, mats: Map<Id, M>, id: Id, dx: number, dy: number) {
  const T = translation(dx, dy);
  for (const x of subtree(tree, id)) {
    const m = mats.get(x);
    if (m) mats.set(x, mul(T, m));
  }
}

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const angleOf = (m: M) => Math.atan2(m[1], m[0]);

/** How far an element is turned relative to its parent (radians). */
export function relAngle(tree: ArmTree, mats: Map<Id, M>, id: Id): number {
  const p = tree.parent.get(id);
  const m = mats.get(id);
  if (!m) return 0;
  const pm = p ? mats.get(p) : undefined;
  return pm ? wrap(angleOf(m) - angleOf(pm)) : angleOf(m);
}

/**
 * Inverse kinematics (cyclic coordinate descent): turns the elements from `id` up to its root, each about its
 * joint, so the point `grab` (in `id`'s coordinates) comes as near (tx, ty) as the chain reaches. Joints that
 * do not turn are skipped; limited joints stay within their limits.
 */
export function solveIK(arm: AnimArmature, mats: Map<Id, M>, id: Id, grab: [number, number], tx: number, ty: number, iterations = 16) {
  const tree = armTree(arm);
  const chain: Id[] = [];
  for (let x: Id | undefined = id, i = 0; x && i < 64; x = tree.parent.get(x), i++) chain.push(x);
  for (let it = 0; it < iterations; it++) {
    for (const x of chain) {
      const m = mats.get(x), me = mats.get(id);
      if (!m || !me) continue;
      const b = tree.bone.get(x);
      if (b?.fixed) continue;
      const [jx, jy] = jointAt(arm, x, m);
      const [ex, ey] = apply(me, grab[0], grab[1]);
      if (Math.hypot(ex - jx, ey - jy) < 1e-6 || Math.hypot(tx - jx, ty - jy) < 1e-6) continue;
      let d = wrap(Math.atan2(ty - jy, tx - jx) - Math.atan2(ey - jy, ex - jx));
      if (b && (b.min !== undefined || b.max !== undefined) && tree.parent.has(x)) {
        // Limits are degrees either side of the angle the bone was made at.
        const rest = ((b.rest ?? 0) * Math.PI) / 180;
        const now = wrap(relAngle(tree, mats, x) - rest);
        const lo = ((b.min ?? -180) * Math.PI) / 180, hi = ((b.max ?? 180) * Math.PI) / 180;
        d = Math.max(lo, Math.min(hi, now + d)) - now;
      }
      if (Math.abs(d) > 1e-9) turnSubtree(tree, mats, x, d, jx, jy);
    }
    const me = mats.get(id);
    if (me) {
      const [ex, ey] = apply(me, grab[0], grab[1]);
      if (Math.hypot(ex - tx, ey - ty) < 0.25) break;
    }
  }
}

/** The elements of a list that an armature uses, with their matrices. */
export function poseOf(arm: AnimArmature, list: AnimElement[]): Map<Id, M> {
  const tree = armTree(arm);
  const ids = new Set(tree.order);
  const out = new Map<Id, M>();
  for (const el of list) if (ids.has(el.id)) out.set(el.id, matrixOf(el));
  return out;
}

/** Whether an element can carry bones (it has a place to turn). */
export function boneable(el: AnimElement): boolean {
  return el.kind === 'instance' || el.kind === 'bitmap' || el.kind === 'group' || el.kind === 'text' || el.kind === 'shape';
}
