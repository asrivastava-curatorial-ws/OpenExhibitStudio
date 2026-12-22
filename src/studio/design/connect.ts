// Connectors keep to the objects they join: after every change their ends are moved to where the line from
// one object's centre to the other leaves each object's box.

import type { DConnector, DesignDoc, DPage, Mat } from '../../shared/design';
import { walk, findObj } from '../../shared/design';
import { pageBox, type Box, type RenderEnv } from '../../design/render';
import { ap, inv, mul } from '../../design/shapes';

const IDT: Mat = [1, 0, 0, 1, 0, 0];

function edgeToward(b: Box, tx: number, ty: number): [number, number] {
  const cx = b.x + b.w / 2, cy = b.y + b.h / 2;
  const dx = tx - cx, dy = ty - cy;
  if (!dx && !dy) return [cx, cy];
  const kx = dx ? b.w / 2 / Math.abs(dx) : Infinity, ky = dy ? b.h / 2 / Math.abs(dy) : Infinity;
  const k = Math.min(kx, ky, 1);
  return [cx + dx * k, cy + dy * k];
}

export function fixConnectors(d: DesignDoc, p: DPage, env: (d: DesignDoc, p: DPage) => RenderEnv) {
  const conns: { c: DConnector; parents: Mat }[] = [];
  for (const l of p.layers) for (const w of walk(l.objects)) if (w.obj.type === 'connector' && (w.obj.a.obj || w.obj.b.obj)) conns.push({ c: w.obj, parents: w.parents.reduce<Mat>((m, par) => mul(m, par.tf), IDT) });
  if (!conns.length) return;
  const e = env(d, p);
  const boxOf = (id?: string): Box | null => {
    if (!id) return null;
    const f = findObj(p, id);
    if (!f) return null;
    return pageBox(f.obj, e, f.parents.reduce<Mat>((m, par) => mul(m, par.tf), IDT));
  };
  for (const { c, parents } of conns) {
    const m = mul(parents, c.tf), mi = inv(m);
    const A = boxOf(c.a.obj), B = boxOf(c.b.obj);
    const pa = ap(m, c.a.x, c.a.y), pb = ap(m, c.b.x, c.b.y);
    const ca: [number, number] = A ? [A.x + A.w / 2, A.y + A.h / 2] : pa;
    const cb: [number, number] = B ? [B.x + B.w / 2, B.y + B.h / 2] : pb;
    if (c.route === 'elbow') {
      // Elbows leave sideways: aim at the other end's height to keep the first leg horizontal.
      if (A) {
        const q = edgeToward(A, cb[0], ca[1]);
        [c.a.x, c.a.y] = ap(mi, q[0], q[1]);
      }
      if (B) {
        const q = edgeToward(B, ca[0], cb[1]);
        [c.b.x, c.b.y] = ap(mi, q[0], q[1]);
      }
      continue;
    }
    if (A) {
      const q = edgeToward(A, cb[0], cb[1]);
      [c.a.x, c.a.y] = ap(mi, q[0], q[1]);
    }
    if (B) {
      const q = edgeToward(B, ca[0], ca[1]);
      [c.b.x, c.b.y] = ap(mi, q[0], q[1]);
    }
  }
}
