// Paths into outside data, the same rules as the core (src-tauri/src/data.rs): `main.temp`,
// `items[0].title`, `rows[-1].price`; a one-item list counts as its item for a name (XML).

export function valueAt(v: unknown, path: string): unknown {
  let cur: any = v;
  for (const part of path.split('.').filter(Boolean)) {
    const m = /^([^[]*)((?:\[-?\d+\])*)$/.exec(part);
    if (!m) return undefined;
    if (m[1]) {
      if (Array.isArray(cur) && cur.length === 1) cur = cur[0];
      if (cur === null || typeof cur !== 'object' || Array.isArray(cur)) return undefined;
      cur = cur[m[1]];
    }
    for (const idx of m[2].match(/-?\d+/g) ?? []) {
      if (!Array.isArray(cur)) return undefined;
      const i = Number(idx);
      cur = cur[i < 0 ? cur.length + i : i];
    }
    if (cur === undefined) return undefined;
  }
  return cur;
}

/** Text for `{name.path}`, `{list[0].title}` and `{list[].title}` (every item, one per line). */
export function pathText(root: unknown, rest: string, display: (v: unknown) => string): string {
  if (rest.startsWith('[]')) {
    const sub = rest.slice(2).replace(/^\./, '');
    return Array.isArray(root) ? root.map((it) => display(valueAt(it, sub))).join('\n') : '';
  }
  return display(valueAt(root, rest.replace(/^\./, '')));
}
