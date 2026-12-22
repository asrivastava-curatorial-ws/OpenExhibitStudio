import { describe, expect, test } from 'vitest';
import type { Story, StoryEntry } from '../../src/shared/model';
import { parseDate, formatDate, dateValue, span, wiki, backlinks, plain, findEntry, familyLayout, rootsOf, graphOf, graphLayout, newStory } from '../../src/shared/story';

function entry(id: string, name: string, more: Partial<StoryEntry> = {}): StoryEntry {
  return { id, kind: 'person', name, summary: '', body: '', tags: [], fields: {}, ...more };
}

/** A made-up family: Ada and Bo; their children Cy (with partner Di) and Ed; Cy and Di's child Fay; and a stranger. */
function family(): Story {
  const s = newStory('Test', 'ST');
  s.entries = [
    entry('ada', 'Ada', { partners: ['bo'], start: { y: 100 }, end: { y: 160 } }),
    entry('bo', 'Bo'),
    entry('cy', 'Cy', { parents: ['ada', 'bo'], partners: ['di'] }),
    entry('di', 'Di'),
    entry('ed', 'Ed', { parents: ['ada', 'bo'] }),
    entry('fay', 'Fay', { parents: ['cy', 'di'] }),
    entry('gus', 'Gus', { kind: 'place', aliases: ['The Hollow'] }),
  ];
  return s;
}

describe('story dates', () => {
  test('reads years, days, rough dates, centuries, decades and years before the common era', () => {
    expect(parseDate('1650')).toEqual({ y: 1650 });
    expect(parseDate('1650-03-14')).toEqual({ y: 1650, m: 3, d: 14 });
    expect(parseDate('c. 1200')).toEqual({ y: 1200, approx: true });
    expect(parseDate('about 75')).toEqual({ y: 75, approx: true });
    expect(parseDate('300 BCE')).toEqual({ y: -300 });
    expect(parseDate('-300')).toEqual({ y: -300 });
    expect(parseDate('12th century')).toEqual({ y: 1101, approx: true });
    expect(parseDate('3rd century BCE')).toEqual({ y: -300, approx: true });
    expect(parseDate('1520s')).toEqual({ y: 1520, approx: true });
    expect(parseDate('')).toBeNull();
    expect(parseDate('soon')).toBeNull();
  });
  test('writes them back and orders them', () => {
    expect(formatDate({ y: -300 })).toBe('300 BCE');
    expect(formatDate({ y: 1650, m: 3, d: 14 })).toBe('14 Mar 1650');
    expect(formatDate({ y: 1200, approx: true })).toBe('c. 1200');
    expect(formatDate(undefined)).toBe('');
    expect(dateValue({ y: -300 })).toBeLessThan(dateValue({ y: -299 }));
    expect(dateValue({ y: 1650, m: 12 })).toBeGreaterThan(dateValue({ y: 1650, m: 1 }));
    expect(dateValue({ y: 1650, m: 12 })).toBeLessThan(dateValue({ y: 1651 }));
    expect(span({ start: { y: 102 }, end: { y: 171 } })).toBe('102 – 171');
    expect(span({ end: { y: 171 } })).toBe('– 171');
    expect(span({})).toBe('');
  });
});

describe('story wiki text', () => {
  test('finds entries by name or alias, any case', () => {
    const s = family();
    expect(findEntry(s, 'ada')?.id).toBe('ada');
    expect(findEntry(s, 'the hollow')?.id).toBe('gus');
    expect(findEntry(s, 'Nobody')).toBeNull();
  });
  test('links, other words for links, missing links, headings and list items', () => {
    const s = family();
    const blocks = wiki(s, 'Ada met [[Bo]] at [[The Hollow|the hollow]].\nShe wrote to [[Nobody]].\n\n# Children\n- [[Cy]]\n- [[Ed]]');
    expect(blocks.map((b) => b.kind)).toEqual(['p', 'h', 'li', 'li']);
    const links = blocks[0].pieces.filter((p) => !('text' in p)) as { link: string; label: string; entry: StoryEntry | null }[];
    expect(links.map((l) => [l.label, l.entry?.id ?? null])).toEqual([['Bo', 'bo'], ['the hollow', 'gus'], ['Nobody', null]]);
    // A paragraph's lines join with a space.
    expect(blocks[0].pieces.map((p) => ('text' in p ? p.text : p.label)).join('')).toBe('Ada met Bo at the hollow. She wrote to Nobody.');
    expect(plain('See [[Bo]] and [[The Hollow|the hollow]].\n# Head\n- item')).toBe('See Bo and the hollow.\nHead\n• item');
  });
  test('what links here', () => {
    const s = family();
    s.entries[0].body = 'Married [[bo]].';
    s.entries[2].body = 'Lived at [[The Hollow]] near [[Bo]].';
    expect(backlinks(s, 'bo').map((e) => e.id)).toEqual(['ada', 'cy']);
    expect(backlinks(s, 'gus').map((e) => e.id)).toEqual(['cy']);
    expect(backlinks(s, 'fay')).toEqual([]);
  });
});

describe('family trees', () => {
  test('generations go down, partners stand beside, children hang from the couple', () => {
    const s = family();
    const t = familyLayout(s, 'ada');
    const at = Object.fromEntries(t.nodes.map((n) => [n.id, n]));
    expect(Object.keys(at).sort()).toEqual(['ada', 'bo', 'cy', 'di', 'ed', 'fay']);
    expect(at.bo.y).toBe(at.ada.y);
    expect(Math.abs(at.bo.x - at.ada.x)).toBe(1);
    expect(at.bo.partnerOf).toBe('ada');
    expect(at.cy.y).toBe(1);
    expect(at.ed.y).toBe(1);
    expect(at.fay.y).toBe(2);
    expect(at.di.y).toBe(at.cy.y);
    // No two people on one spot.
    expect(new Set(t.nodes.map((n) => `${n.x},${n.y}`)).size).toBe(t.nodes.length);
    // Children's lines start between their parents.
    const fromCouple = t.links.filter((l) => l.y1 === 0);
    expect(fromCouple.every((l) => l.x1 === (at.ada.x + at.bo.x) / 2)).toBe(true);
    expect(fromCouple.map((l) => l.x2).sort()).toEqual([at.cy.x, at.ed.x].sort());
    expect(t.marriages.length).toBe(2);
    expect(t.height).toBe(3);
    // Two generations only.
    expect(familyLayout(s, 'ada', 2).nodes.some((n) => n.id === 'fay')).toBe(false);
    expect(rootsOf(s, 'fay').sort()).toEqual(['ada', 'bo', 'di']);
  });
});

describe('relation graphs', () => {
  test('relations and family links, kinds to show', () => {
    const s = family();
    s.relations = [{ id: 'r1', from: 'ed', to: 'gus', label: 'lives at' }];
    const all = graphOf(s, { entries: [], kinds: [] });
    expect(all.ids).toContain('gus');
    expect(all.edges.some((e) => e.from === 'ada' && e.to === 'cy' && e.label === 'parent of')).toBe(true);
    expect(all.edges.filter((e) => e.label === 'partner of').length).toBe(2);
    const people = graphOf(s, { entries: [], kinds: ['person'] });
    expect(people.ids).not.toContain('gus');
    expect(people.edges.some((e) => e.label === 'lives at')).toBe(false);
  });
  test('layout: nobody overlaps, hand-placed entries stay, separate parts sit near each other', () => {
    const ids = Array.from({ length: 14 }, (_, i) => `n${i}`);
    const edges: [string, string][] = [];
    for (let i = 1; i < 10; i++) edges.push([`n${i - 1}`, `n${i}`]);
    edges.push(['n10', 'n11'], ['n12', 'n13']);
    const pos = graphLayout(ids, edges, { n5: [3, -2] });
    expect(pos.n5).toEqual([3, -2]);
    for (let i = 0; i < ids.length; i++)
      for (let j = i + 1; j < ids.length; j++) {
        const a = pos[ids[i]], b = pos[ids[j]];
        expect(Math.hypot((b[0] - a[0]) / 1.9, (b[1] - a[1]) / 0.95)).toBeGreaterThanOrEqual(0.99);
      }
    const free = graphLayout(ids, edges);
    const xs = ids.map((id) => free[id][0]), ys = ids.map((id) => free[id][1]);
    const w = Math.max(...xs) - Math.min(...xs), h = Math.max(...ys) - Math.min(...ys);
    expect(w).toBeLessThan(40);
    expect(h).toBeLessThan(25);
    // Deterministic.
    expect(graphLayout(ids, edges)).toEqual(free);
  });
});
