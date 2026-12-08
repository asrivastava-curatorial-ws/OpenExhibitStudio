// The installation as it runs on site: the exhibit's installation with the site's calibration.
// (Mirrors site.rs effective_installation so every page agrees with the core.)

import type { Exhibit, Installation, Output } from './model';

export interface SiteProfile {
  exhibit?: string;
  outputs?: Record<string, Partial<Output>>;
  devices?: Record<string, Record<string, unknown>>;
  cameras?: Record<string, string>;
}

export function effectiveInstallation(doc: Exhibit | null, site: SiteProfile | null | undefined): Installation {
  const inst = doc?.installation ?? { template: '', nodes: [], surfaces: [], outputs: [], viewer: [0, 1.6, 0] };
  const ov = site?.outputs ?? {};
  return { ...inst, outputs: inst.outputs.map((o) => (ov[o.id] ? ({ ...o, ...ov[o.id] } as Output) : o)) };
}

/** Screen shown (directly or through a surface) by an output. */
export function screenOf(inst: Installation, o: Output): string {
  if (o.source.type === 'screen') return o.source.screen;
  if (o.source.type === 'surface') {
    const sid = o.source.surface;
    return inst.surfaces.find((s) => s.id === sid)?.content.screen ?? '';
  }
  return '';
}

/** The output that plays each screen's sound: the first (by id) that has sound switched on. */
export function audioOutputs(inst: Installation): Record<string, string> {
  const map: Record<string, string> = {};
  for (const o of [...inst.outputs].sort((a, b) => a.id.localeCompare(b.id))) {
    const s = screenOf(inst, o);
    if (s && o.audio && !map[s]) map[s] = o.id;
  }
  return map;
}

/** True when an output shows its content without warping (DOM overlays are possible). */
export function unwarped(o: Output): boolean {
  const c = o.warp.corners;
  const near = (a: number, b: number) => Math.abs(a - b) < 1e-4;
  return o.source.type === 'screen' && o.rotation === 0 && !o.flipX && !o.flipY &&
    near(c[0][0], 0) && near(c[0][1], 0) && near(c[1][0], 1) && near(c[1][1], 0) && near(c[2][0], 1) && near(c[2][1], 1) && near(c[3][0], 0) && near(c[3][1], 1) &&
    o.warp.grid.offsets.every(([x, y]) => near(x, 0) && near(y, 0));
}
