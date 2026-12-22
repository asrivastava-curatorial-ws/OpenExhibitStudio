// Which plug-in packages an exhibit uses (no side effects: tests import it).
import type { Exhibit } from '../shared/model';

/** Plug-in ids the exhibit uses: layers, effects, sources, node operators, actions. */
export function usedPlugins(d: Exhibit, known: Iterable<string>): Set<string> {
  const json = JSON.stringify(d);
  const out = new Set<string>();
  for (const m of json.matchAll(/"pkg:([a-z0-9-]+)\//g)) out.add(m[1]);
  for (const m of json.matchAll(/"plugin:([a-z0-9-]+):/g)) out.add(m[1]);
  for (const m of json.matchAll(/"plugin":"([a-z0-9-]+)\//g)) out.add(m[1]);
  for (const id of known) if (json.includes(`"type":"${id}.`)) out.add(id);
  return out;
}
