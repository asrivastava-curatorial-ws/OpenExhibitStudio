// Editing the paragraphs of a text object: positions are [paragraph, character] (UTF-16 index in the
// paragraph's plain text). Inserting keeps the look of the character before the caret; formatting a range
// splits runs at its ends; deleting across paragraphs joins them.

import type { CharProps, Paragraph, TextRun } from '../shared/design';

export type Pos = [number, number];

export const cmp = (a: Pos, b: Pos) => a[0] - b[0] || a[1] - b[1];
export const order = (a: Pos, b: Pos): [Pos, Pos] => (cmp(a, b) <= 0 ? [a, b] : [b, a]);
export const paraText = (p: Paragraph) => p.runs.map((r) => r.text).join('');

const sameLook = (a: TextRun, b: TextRun) => a.char === b.char && JSON.stringify(a.props ?? {}) === JSON.stringify(b.props ?? {});

/** Runs merged where they look the same; empty runs dropped (one empty run kept for an empty paragraph). */
export function tidy(p: Paragraph) {
  const out: TextRun[] = [];
  for (const r of p.runs) {
    const last = out[out.length - 1];
    if (last && sameLook(last, r)) last.text += r.text;
    else if (r.text || !out.length) out.push({ ...r });
  }
  const kept = out.filter((r) => r.text);
  p.runs = kept.length ? kept : [{ ...(out[0] ?? { text: '' }), text: '' }];
}

/** Splits runs so that a run boundary falls at character i; returns the index of the run that starts there. */
function splitAt(p: Paragraph, i: number): number {
  let at = 0;
  for (let k = 0; k < p.runs.length; k++) {
    const r = p.runs[k];
    const end = at + r.text.length;
    if (i === at) return k;
    if (i < end) {
      p.runs.splice(k, 1, { ...r, text: r.text.slice(0, i - at) }, { ...r, text: r.text.slice(i - at) });
      return k + 1;
    }
    at = end;
  }
  return p.runs.length;
}

/** The run whose look typing at a position takes (the one before it, or the first). */
export function runAt(paras: Paragraph[], pos: Pos): TextRun {
  const p = paras[pos[0]];
  if (!p) return { text: '' };
  let at = 0;
  for (const r of p.runs) {
    const end = at + r.text.length;
    if (pos[1] > at && pos[1] <= end) return r;
    at = end;
  }
  return p.runs[0] ?? { text: '' };
}

/** Inserts text (newlines start paragraphs); returns the position after it. */
export function insert(paras: Paragraph[], pos: Pos, text: string, look?: Pick<TextRun, 'char' | 'props'>): Pos {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  let [pi, ci] = pos;
  const like = look ?? runAt(paras, pos);
  for (let li = 0; li < lines.length; li++) {
    if (li > 0) {
      split(paras, [pi, ci]);
      pi++;
      ci = 0;
    }
    const s = lines[li];
    if (!s) continue;
    const p = paras[pi];
    const k = splitAt(p, ci);
    p.runs.splice(k, 0, { text: s, ...(like.char ? { char: like.char } : {}), ...(like.props ? { props: structuredClone(like.props) } : {}) });
    tidy(p);
    ci += s.length;
  }
  return [pi, ci];
}

/** Starts a new paragraph at a position (Enter): the new one keeps the paragraph's style and settings. */
export function split(paras: Paragraph[], pos: Pos) {
  const p = paras[pos[0]];
  const k = splitAt(p, pos[1]);
  const after: Paragraph = { ...structuredClone({ style: p.style, props: p.props }), runs: p.runs.slice(k) };
  if (!after.runs.length) after.runs = [{ ...structuredClone(p.runs[p.runs.length - 1] ?? { text: '' }), text: '' }];
  p.runs = p.runs.slice(0, k);
  if (!p.runs.length) p.runs = [{ ...structuredClone(after.runs[0]), text: '' }];
  tidy(p);
  tidy(after);
  paras.splice(pos[0] + 1, 0, after);
}

/** Removes the text between two positions; returns where the caret goes. */
export function remove(paras: Paragraph[], a: Pos, b: Pos): Pos {
  const [s, e] = order(a, b);
  if (!cmp(s, e)) return s;
  const first = paras[s[0]], last = paras[e[0]];
  const k1 = splitAt(first, s[1]);
  const head = first.runs.slice(0, k1);
  const k2 = splitAt(last, e[1]);
  const tail = last.runs.slice(k2);
  first.runs = [...head, ...tail];
  if (!first.runs.length) first.runs = [{ ...structuredClone(runAt(paras, s)), text: '' }];
  tidy(first);
  paras.splice(s[0] + 1, e[0] - s[0]);
  return s;
}

/** Applies character settings to a range (a patch: undefined values are left out). */
export function format(paras: Paragraph[], a: Pos, b: Pos, patch: CharProps, charStyle?: string | null) {
  const [s, e] = order(a, b);
  for (let pi = s[0]; pi <= e[0]; pi++) {
    const p = paras[pi];
    const from = pi === s[0] ? s[1] : 0, to = pi === e[0] ? e[1] : paraText(p).length;
    if (from >= to) continue;
    const k1 = splitAt(p, from), k2 = splitAt(p, to);
    for (let k = k1; k < k2; k++) {
      const r = p.runs[k];
      r.props = { ...r.props, ...structuredClone(patch) };
      if (charStyle !== undefined) {
        if (charStyle) r.char = charStyle;
        else delete r.char;
      }
    }
    tidy(p);
  }
}

/** The settings shared by a range (a setting differing inside it is left out). */
export function formatOf(paras: Paragraph[], a: Pos, b: Pos): CharProps {
  const [s, e] = order(a, b);
  const looks: CharProps[] = [];
  for (let pi = s[0]; pi <= e[0]; pi++) {
    const p = paras[pi];
    let at = 0;
    const from = pi === s[0] ? s[1] : 0, to = pi === e[0] ? e[1] : Infinity;
    for (const r of p.runs) {
      const end = at + r.text.length;
      if ((end > from && at < to) || (from === to && from >= at && from <= end)) looks.push(r.props ?? {});
      at = end;
    }
  }
  if (!looks.length) return { ...(runAt(paras, s).props ?? {}) };
  const out: CharProps = { ...looks[0] };
  for (const l of looks.slice(1)) for (const k of Object.keys(out) as (keyof CharProps)[]) if (JSON.stringify(l[k]) !== JSON.stringify(out[k])) delete out[k];
  return out;
}

/** The plain text between two positions (newlines between paragraphs). */
export function textOf(paras: Paragraph[], a: Pos, b: Pos): string {
  const [s, e] = order(a, b);
  const parts: string[] = [];
  for (let pi = s[0]; pi <= e[0]; pi++) {
    const t = paraText(paras[pi]);
    parts.push(t.slice(pi === s[0] ? s[1] : 0, pi === e[0] ? e[1] : t.length));
  }
  return parts.join('\n');
}

/** Positions one character (or word) to the left or right, across paragraphs. */
export function step(paras: Paragraph[], pos: Pos, dir: -1 | 1, word = false): Pos {
  let [pi, ci] = pos;
  const t = () => paraText(paras[pi]);
  if (dir < 0) {
    if (ci === 0) return pi > 0 ? [pi - 1, paraText(paras[pi - 1]).length] : pos;
    if (!word) return [pi, ci - (isLowSurrogate(t(), ci - 1) ? 2 : 1)];
    const s = t();
    while (ci > 0 && /\s/.test(s[ci - 1])) ci--;
    while (ci > 0 && !/\s/.test(s[ci - 1])) ci--;
    return [pi, ci];
  }
  const s = t();
  if (ci >= s.length) return pi < paras.length - 1 ? [pi + 1, 0] : pos;
  if (!word) return [pi, ci + (isHighSurrogate(s, ci) ? 2 : 1)];
  while (ci < s.length && !/\s/.test(s[ci])) ci++;
  while (ci < s.length && /\s/.test(s[ci])) ci++;
  return [pi, ci];
}

const isHighSurrogate = (s: string, i: number) => {
  const c = s.charCodeAt(i);
  return c >= 0xd800 && c <= 0xdbff;
};
const isLowSurrogate = (s: string, i: number) => {
  const c = s.charCodeAt(i);
  return c >= 0xdc00 && c <= 0xdfff;
};

export const endPos = (paras: Paragraph[]): Pos => [paras.length - 1, paraText(paras[paras.length - 1] ?? { runs: [] }).length];

/** Finds text (case-insensitive unless asked); returns the start positions. */
export function find(paras: Paragraph[], q: string, caseSensitive = false): Pos[] {
  if (!q) return [];
  const out: Pos[] = [];
  paras.forEach((p, pi) => {
    const t = caseSensitive ? paraText(p) : paraText(p).toLowerCase();
    const n = caseSensitive ? q : q.toLowerCase();
    for (let i = t.indexOf(n); i >= 0; i = t.indexOf(n, i + Math.max(1, n.length))) out.push([pi, i]);
  });
  return out;
}

/** Replaces every match; returns how many. */
export function replaceAll(paras: Paragraph[], q: string, by: string, caseSensitive = false): number {
  const hits = find(paras, q, caseSensitive);
  for (const h of [...hits].reverse()) {
    const look = runAt(paras, [h[0], h[1] + 1]);
    remove(paras, h, [h[0], h[1] + q.length]);
    insert(paras, h, by, look);
  }
  return hits.length;
}

/** Changes the case of a range: sentence, lower, upper, title, toggle. */
export function changeCase(paras: Paragraph[], a: Pos, b: Pos, how: 'sentence' | 'lower' | 'upper' | 'title' | 'toggle') {
  const [s, e] = order(a, b);
  for (let pi = s[0]; pi <= e[0]; pi++) {
    const p = paras[pi];
    let at = 0;
    const from = pi === s[0] ? s[1] : 0, to = pi === e[0] ? e[1] : Infinity;
    let sentenceStart = true;
    for (const r of p.runs) {
      let out = '';
      for (let i = 0; i < r.text.length; i++) {
        const ch = r.text[i], gi = at + i;
        if (gi < from || gi >= to) {
          out += ch;
          if (/[.!?]/.test(ch)) sentenceStart = true;
          else if (/\S/.test(ch)) sentenceStart = false;
          continue;
        }
        const prev = gi > 0 ? (p.runs.map((x) => x.text).join(''))[gi - 1] : ' ';
        let c = ch;
        if (how === 'lower') c = ch.toLowerCase();
        else if (how === 'upper') c = ch.toUpperCase();
        else if (how === 'toggle') c = ch === ch.toUpperCase() ? ch.toLowerCase() : ch.toUpperCase();
        else if (how === 'title') c = /\s|^$/.test(prev) ? ch.toUpperCase() : ch.toLowerCase();
        else c = sentenceStart && /\S/.test(ch) ? ch.toUpperCase() : ch.toLowerCase();
        if (/[.!?]/.test(ch)) sentenceStart = true;
        else if (/\S/.test(ch)) sentenceStart = false;
        out += c;
      }
      r.text = out;
      at += r.text.length;
    }
  }
}
