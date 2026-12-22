// Stories (worldbuilding for exhibitions): dates that may be rough or before the common era, wiki text with links to
// entries, backlinks, family trees laid out by generations, and relationship graphs laid out by forces. Used by
// Studio's Story workspace and by the kiosk explorers.

import type { Story, StoryDate, StoryEntry, StoryKindDef } from './model';

export const DEFAULT_KINDS: StoryKindDef[] = [
  { id: 'person', name: 'Person', icon: '👤', color: '#58a6ff', fields: [{ key: 'role', label: 'Known as' }, { key: 'born', label: 'Born at' }] },
  { id: 'place', name: 'Place', icon: '📍', color: '#3fb950', fields: [{ key: 'region', label: 'Region' }, { key: 'now', label: 'Today' }] },
  { id: 'object', name: 'Object', icon: '🏺', color: '#d29922', fields: [{ key: 'material', label: 'Material' }, { key: 'where', label: 'Kept at' }] },
  { id: 'event', name: 'Event', icon: '⚑', color: '#f85149', fields: [{ key: 'where', label: 'Where' }, { key: 'outcome', label: 'Outcome' }] },
  { id: 'group', name: 'Group', icon: '👥', color: '#bc8cff', fields: [{ key: 'type', label: 'Kind of group' }, { key: 'seat', label: 'Seat' }] },
  { id: 'idea', name: 'Idea', icon: '✦', color: '#39c5cf', fields: [{ key: 'field', label: 'Field' }] },
];

export function newStory(name: string, id: string): Story {
  return { id, name, kinds: structuredClone(DEFAULT_KINDS), entries: [], relations: [], maps: [], timelines: [], trees: [], graphs: [], canvases: [] };
}

// ---------------------------------------------------------------- dates

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Reads 1650, 1650-03-14, c. 1200, 300 BCE, -300, 12th century → its first year (approx), 1520s (approx). */
export function parseDate(text: string): StoryDate | null {
  let t = text.trim().toLowerCase();
  if (!t) return null;
  let approx = false;
  const c = /^(c\.?|ca\.?|circa|about|~)\s*/;
  if (c.test(t)) {
    approx = true;
    t = t.replace(c, '');
  }
  let bce = false;
  if (/\s*(bce|bc|b\.c\.e?\.?)$/.test(t)) {
    bce = true;
    t = t.replace(/\s*(bce|bc|b\.c\.e?\.?)$/, '');
  } else t = t.replace(/\s*(ce|ad|a\.d\.)$/, '').replace(/^(ad|a\.d\.)\s*/, '');
  const century = t.match(/^(\d{1,2})(st|nd|rd|th)\s+century$/);
  if (century) {
    const n = Number(century[1]);
    return { y: bce ? -n * 100 : (n - 1) * 100 + 1, approx: true };
  }
  const decade = t.match(/^(\d{3,4})s$/);
  if (decade) return { y: (bce ? -1 : 1) * Number(decade[1]), approx: true };
  const iso = t.match(/^(-?\d{1,5})(?:-(\d{1,2})(?:-(\d{1,2}))?)?$/);
  if (iso) {
    const y = Number(iso[1]) * (bce ? -1 : 1);
    const out: StoryDate = { y };
    if (iso[2]) out.m = Math.max(1, Math.min(12, Number(iso[2])));
    if (iso[3]) out.d = Math.max(1, Math.min(31, Number(iso[3])));
    if (approx) out.approx = true;
    return out;
  }
  return null;
}

export function formatDate(d: StoryDate | undefined | null): string {
  if (!d) return '';
  const year = d.y < 0 ? `${-d.y} BCE` : String(d.y);
  const md = d.m ? `${d.d ? `${d.d} ` : ''}${MONTHS[d.m - 1]} ` : '';
  return `${d.approx ? 'c. ' : ''}${md}${year}`;
}

/** Years (fractional) for laying dates out. */
export function dateValue(d: StoryDate): number {
  return d.y + ((d.m ?? 1) - 1) / 12 + ((d.d ?? 1) - 1) / 365;
}

export function span(e: Pick<StoryEntry, 'start' | 'end'>): string {
  if (!e.start && !e.end) return '';
  if (e.start && e.end) return `${formatDate(e.start)} – ${formatDate(e.end)}`;
  return e.start ? formatDate(e.start) : `– ${formatDate(e.end)}`;
}

// ---------------------------------------------------------------- wiki text

export type WikiPiece = { text: string } | { link: string; label: string; entry: StoryEntry | null };
export type WikiBlock = { kind: 'p' | 'h' | 'li'; pieces: WikiPiece[] };

/** Finds an entry by name or alias (any case). */
export function findEntry(story: Story, name: string): StoryEntry | null {
  const n = name.trim().toLowerCase();
  return story.entries.find((e) => e.name.toLowerCase() === n || e.aliases?.some((a) => a.toLowerCase() === n)) ?? null;
}

export function pieces(story: Story, line: string): WikiPiece[] {
  const out: WikiPiece[] = [];
  const re = /\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g;
  let at = 0;
  for (const m of line.matchAll(re)) {
    if (m.index! > at) out.push({ text: line.slice(at, m.index) });
    out.push({ link: m[1].trim(), label: (m[2] ?? m[1]).trim(), entry: findEntry(story, m[1]) });
    at = m.index! + m[0].length;
  }
  if (at < line.length) out.push({ text: line.slice(at) });
  return out;
}

/** Paragraphs, headings (# …) and list items (- …) with their links. */
export function wiki(story: Story, body: string): WikiBlock[] {
  const blocks: WikiBlock[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length) blocks.push({ kind: 'p', pieces: pieces(story, para.join(' ')) });
    para = [];
  };
  for (const raw of body.split('\n')) {
    const line = raw.trim();
    if (!line) flush();
    else if (line.startsWith('#')) {
      flush();
      blocks.push({ kind: 'h', pieces: pieces(story, line.replace(/^#+\s*/, '')) });
    } else if (/^[-*]\s/.test(line)) {
      flush();
      blocks.push({ kind: 'li', pieces: pieces(story, line.replace(/^[-*]\s+/, '')) });
    } else para.push(line);
  }
  flush();
  return blocks;
}

/** Entries whose text links to this one. */
export function backlinks(story: Story, id: string): StoryEntry[] {
  const target = story.entries.find((e) => e.id === id);
  if (!target) return [];
  const names = [target.name, ...(target.aliases ?? [])].map((n) => n.toLowerCase());
  return story.entries.filter((e) => e.id !== id && [...e.body.matchAll(/\[\[([^\]|]+)/g)].some((m) => names.includes(m[1].trim().toLowerCase())));
}

/** Plain text of wiki text (links as their words). */
export function plain(body: string): string {
  return body.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, a, b) => b ?? a).replace(/^#+\s*/gm, '').replace(/^[-*]\s+/gm, '• ');
}

// ---------------------------------------------------------------- family trees

export interface TreeNode {
  id: string;
  x: number;
  y: number;
  /** A partner drawn beside its person (married in). */
  partnerOf?: string;
}

export interface TreeLayout {
  nodes: TreeNode[];
  /** Couples or single parents to each child: from (x, y) of the parents' mid point to the child. */
  links: { x1: number; y1: number; x2: number; y2: number }[];
  /** Partner lines. */
  marriages: { x1: number; x2: number; y: number }[];
  width: number;
  height: number;
}

/** Descendants of `root` with their partners, generation by generation (units: one card per 1 across, 1 down). */
export function familyLayout(story: Story, root: string, depth = 0): TreeLayout {
  const byId = new Map(story.entries.map((e) => [e.id, e]));
  const childrenOf = (ids: string[]) => story.entries.filter((e) => e.parents?.some((p) => ids.includes(p)));
  const partnersOf = (id: string) => {
    const e = byId.get(id);
    const out = new Set<string>(e?.partners ?? []);
    for (const x of story.entries) if (x.partners?.includes(id)) out.add(x.id);
    out.delete(id);
    return [...out].filter((p) => byId.has(p));
  };
  const nodes: TreeNode[] = [];
  const links: TreeLayout['links'] = [];
  const marriages: TreeLayout['marriages'] = [];
  const seen = new Set<string>();
  let maxY = 0;
  // Returns the subtree width; places the person (and partners) centred over their children.
  const place = (id: string, gen: number, left: number): number => {
    seen.add(id);
    const partners = partnersOf(id).filter((p) => !seen.has(p));
    partners.forEach((p) => seen.add(p));
    const family = [id, ...partners];
    const kids = depth > 0 && gen + 1 >= depth ? [] : childrenOf(family).filter((k) => !seen.has(k.id));
    let x = left;
    const kidX: number[] = [];
    for (const k of kids) {
      const w = place(k.id, gen + 1, x);
      kidX.push(nodes.find((n) => n.id === k.id)!.x);
      x += w;
    }
    const kidsWidth = x - left;
    const own = family.length;
    const width = Math.max(own, kidsWidth);
    const centre = kids.length ? (kidX[0] + kidX[kidX.length - 1]) / 2 : left + (own - 1) / 2;
    const first = Math.max(left, Math.min(left + width - own, centre - (own - 1) / 2));
    family.forEach((f, i) => nodes.push({ id: f, x: first + i, y: gen, ...(i ? { partnerOf: id } : {}) }));
    if (own > 1) marriages.push({ x1: first, x2: first + own - 1, y: gen });
    for (let i = 0; i < kids.length; i++) links.push({ x1: first + (own - 1) / 2, y1: gen, x2: kidX[i], y2: gen + 1 });
    maxY = Math.max(maxY, gen);
    return width;
  };
  const width = byId.has(root) ? place(root, 0, 0) : 0;
  return { nodes, links, marriages, width, height: maxY + 1 };
}

/** The oldest ancestors (people without parents in the story) a person descends from. */
export function rootsOf(story: Story, id: string): string[] {
  const byId = new Map(story.entries.map((e) => [e.id, e]));
  const out = new Set<string>();
  const walk = (x: string, d: number) => {
    const ps = (byId.get(x)?.parents ?? []).filter((p) => byId.has(p));
    if (!ps.length || d > 40) out.add(x);
    else ps.forEach((p) => walk(p, d + 1));
  };
  walk(id, 0);
  return [...out];
}

// ---------------------------------------------------------------- relationship graphs

/** Force layout of one connected part (springs along relations, everything repelling), wider than tall. */
function forces(ids: string[], edges: [string, string][], fixed: Record<string, [number, number]>, iterations: number): Map<string, [number, number]> {
  const n = ids.length;
  const pos = new Map<string, [number, number]>();
  const R = Math.max(1, Math.sqrt(n) * 1.2);
  ids.forEach((id, i) => {
    const a = (i / Math.max(1, n)) * Math.PI * 2;
    pos.set(id, fixed[id] ? [...fixed[id]] as [number, number] : [Math.cos(a) * R * 1.4 + 0.01 * i, Math.sin(a) * R]);
  });
  const k = 1.6;
  for (let it = 0; it < iterations && n > 1; it++) {
    const t = 0.4 * (1 - it / iterations) + 0.01;
    const disp = new Map(ids.map((id) => [id, [0, 0] as [number, number]]));
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const a = pos.get(ids[i])!, b = pos.get(ids[j])!;
        let dx = a[0] - b[0], dy = a[1] - b[1];
        let d = Math.hypot(dx, dy);
        if (d < 1e-6) { dx = 0.01; dy = 0; d = 0.01; }
        const f = (k * k) / d;
        const di = disp.get(ids[i])!, dj = disp.get(ids[j])!;
        di[0] += (dx / d) * f; di[1] += (dy / d) * f;
        dj[0] -= (dx / d) * f; dj[1] -= (dy / d) * f;
      }
    }
    for (const [u, v] of edges) {
      const a = pos.get(u), b = pos.get(v);
      if (!a || !b) continue;
      const dx = a[0] - b[0], dy = a[1] - b[1];
      const d = Math.max(1e-6, Math.hypot(dx, dy));
      const f = (d * d) / k;
      const du = disp.get(u)!, dv = disp.get(v)!;
      du[0] -= (dx / d) * f; du[1] -= (dy / d) * f;
      dv[0] += (dx / d) * f; dv[1] += (dy / d) * f;
    }
    for (const id of ids) {
      if (fixed[id]) continue;
      const d = disp.get(id)!, p = pos.get(id)!;
      const len = Math.max(1e-6, Math.hypot(d[0], d[1]));
      // A pull to the middle, gentler sideways, keeps the part together and wider than tall.
      p[0] += (d[0] / len) * Math.min(len, t) - p[0] * 0.006;
      p[1] += (d[1] / len) * Math.min(len, t) - p[1] * 0.016;
    }
  }
  return pos;
}

/** Positions for a graph: each connected part laid out by forces, the parts packed in rows beside each other, then
 *  everything pushed apart until no two entries are closer than a name across or a line down. Positions set by hand
 *  stay where they are. */
export function graphLayout(ids: string[], edges: [string, string][], fixed: Record<string, [number, number]> = {}, iterations = 300): Record<string, [number, number]> {
  const parent = new Map(ids.map((id) => [id, id]));
  const find = (x: string): string => {
    while (parent.get(x) !== x) {
      parent.set(x, parent.get(parent.get(x)!)!);
      x = parent.get(x)!;
    }
    return x;
  };
  for (const [a, b] of edges) if (parent.has(a) && parent.has(b)) parent.set(find(a), find(b));
  const groups = new Map<string, string[]>();
  for (const id of ids) {
    const r = find(id);
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r)!.push(id);
  }
  const SX = 1.9, SY = 0.95;
  const parts = [...groups.values()].sort((a, b) => b.length - a.length).map((c) => {
    const set = new Set(c);
    const pos = forces(c, edges.filter(([a, b]) => set.has(a) && set.has(b)), fixed, iterations);
    const xs = c.map((id) => pos.get(id)![0]), ys = c.map((id) => pos.get(id)![1]);
    return { ids: c, pos, pinned: c.some((id) => fixed[id]), box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] };
  });
  // Parts nobody placed by hand go in rows about twice as wide as they are tall.
  const loose = parts.filter((p) => !p.pinned);
  const area = loose.reduce((a, p) => a + (p.box[2] - p.box[0] + SX * 1.5) * (p.box[3] - p.box[1] + SY * 1.8), 0);
  const rowW = Math.max(...loose.map((p) => p.box[2] - p.box[0] + SX * 1.5), Math.sqrt(area * 2));
  let x = 0, y = 0, rowH = 0;
  for (const p of loose) {
    const w = p.box[2] - p.box[0] + SX * 1.5, h = p.box[3] - p.box[1] + SY * 1.8;
    if (x > 0 && x + w > rowW) {
      x = 0;
      y += rowH;
      rowH = 0;
    }
    for (const id of p.ids) {
      const q = p.pos.get(id)!;
      q[0] += x - p.box[0];
      q[1] += y - p.box[1];
    }
    x += w;
    rowH = Math.max(rowH, h);
  }
  // Centre the packed parts.
  const all = loose.flatMap((p) => p.ids.map((id) => p.pos.get(id)!));
  if (all.length) {
    const cx = (Math.min(...all.map((q) => q[0])) + Math.max(...all.map((q) => q[0]))) / 2, cy = (Math.min(...all.map((q) => q[1])) + Math.max(...all.map((q) => q[1]))) / 2;
    for (const q of all) { q[0] -= cx; q[1] -= cy; }
  }
  const pos = new Map<string, [number, number]>();
  for (const p of parts) for (const id of p.ids) pos.set(id, p.pos.get(id)!);
  // No two entries closer than a name's width across or a line's height down.
  const n = ids.length;
  for (let pass = 0; pass < 80; pass++) {
    let moved = false;
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const fa = fixed[ids[i]] ? 0 : 1, fb = fixed[ids[j]] ? 0 : 1;
        if (!fa && !fb) continue;
        const a = pos.get(ids[i])!, b = pos.get(ids[j])!;
        const ex = (b[0] - a[0]) / SX, ey = (b[1] - a[1]) / SY;
        const dn = Math.hypot(ex, ey);
        if (dn >= 1) continue;
        moved = true;
        const ux = dn > 1e-6 ? ex / dn : 1, uy = dn > 1e-6 ? ey / dn : 0;
        const push = (1 - dn) / (fa + fb) + 0.002;
        a[0] -= ux * SX * push * fa; a[1] -= uy * SY * push * fa;
        b[0] += ux * SX * push * fb; b[1] += uy * SY * push * fb;
      }
    }
    if (!moved) break;
  }
  return Object.fromEntries(ids.map((id) => [id, pos.get(id)!]));
}

/** Entries a graph shows and its edges. */
export function graphOf(story: Story, g: { entries: string[]; kinds: string[] }): { ids: string[]; edges: { from: string; to: string; label: string }[] } {
  const inRel = new Set(story.relations.flatMap((r) => [r.from, r.to]));
  for (const e of story.entries) for (const p of [...(e.parents ?? []), ...(e.partners ?? [])]) { inRel.add(p); inRel.add(e.id); }
  const ids = story.entries.filter((e) => (g.entries.length ? g.entries.includes(e.id) : inRel.has(e.id)) && (!g.kinds.length || g.kinds.includes(e.kind))).map((e) => e.id);
  const set = new Set(ids);
  const edges = story.relations.filter((r) => set.has(r.from) && set.has(r.to)).map((r) => ({ from: r.from, to: r.to, label: r.label }));
  // Family links count as relations too.
  for (const e of story.entries) {
    if (!set.has(e.id)) continue;
    for (const p of e.parents ?? []) if (set.has(p)) edges.push({ from: p, to: e.id, label: 'parent of' });
    for (const p of e.partners ?? []) if (set.has(p) && p > e.id) edges.push({ from: e.id, to: p, label: 'partner of' });
  }
  return { ids, edges };
}
