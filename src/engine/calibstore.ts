// Camera calibration maps of outputs, fetched from this computer's core when the site profile
// names a new version (outputs.<id>.calib.v). Studio can show a map before it is saved.

import { unpackMap, type OutputMap } from './calib';

interface Entry { v: string; map: OutputMap | null; state: 'loading' | 'ok' | 'missing'; tried: number }
const entries = new Map<string, Entry>();
const previews = new Map<string, OutputMap>();
let generation = 0;

/** Changes whenever a map arrives (renderers re-configure their outputs). */
export function calibGeneration(): number {
  return generation;
}

/** The map an output plays now, or null (not calibrated, or still loading). */
export function calibMap(o: { id: string; calib?: { v: string } }): OutputMap | null {
  const p = previews.get(o.id);
  if (p) return p;
  const v = o.calib?.v;
  if (!v) return null;
  let e = entries.get(o.id);
  if (!e || e.v !== v) {
    e = { v, map: null, state: 'loading', tried: 0 };
    entries.set(o.id, e);
    load(o.id, e);
  } else if (e.state === 'missing' && performance.now() - e.tried > 3000) {
    e.state = 'loading';
    load(o.id, e);
  }
  return e.map;
}

async function load(id: string, e: Entry) {
  e.tried = performance.now();
  try {
    const r = await fetch(`/api/calib/${encodeURIComponent(id)}?v=${e.v}`, { credentials: 'same-origin' });
    if (!r.ok) throw new Error(String(r.status));
    const j = await r.json();
    // A follower may still be copying the new version from the main computer.
    if (j.version !== e.v) throw new Error('old version');
    e.map = unpackMap(j.map);
    e.state = e.map ? 'ok' : 'missing';
    generation++;
  } catch {
    e.state = 'missing';
  }
}

/** Studio: show `map` on output `id` (before saving), or stop (null). */
export function previewMap(id: string, map: OutputMap | null) {
  if (map) previews.set(id, map);
  else previews.delete(id);
  generation++;
}
