// Bringing slides into a live-audience deck: Aiken quiz text, CSV, PowerPoint (titles, text and
// the first picture of each slide) and PDF (each page as a picture slide). All offline.

import type { Slide } from '../shared/model';
import { makeSlide } from '../shared/defs';
import { upload } from '../shared/api';
import { importFiles, pdfPages, registerUploaded } from './media-import';
import type { Asset } from '../shared/model';

/**
 * Aiken format (Moodle and many quiz tools):
 *   Which planet is largest?
 *   A. Earth
 *   B) Jupiter
 *   ANSWER: B
 * Questions are separated by blank lines; "ANSWER: A, C" makes a multiple-answer question.
 */
export function importAiken(text: string): Slide[] {
  const out: Slide[] = [];
  const blocks = text.replace(/\r/g, '').split(/\n\s*\n/);
  for (const block of blocks) {
    const lines = block.split('\n').map((l) => l.trim()).filter(Boolean);
    if (lines.length < 2) continue;
    const answerLine = lines.find((l) => /^ANSWER\s*:/i.test(l));
    const optionRe = /^([A-Z])[.)]\s+(.*)$/;
    const title: string[] = [];
    const options: { letter: string; text: string }[] = [];
    for (const l of lines) {
      if (l === answerLine) continue;
      const m = l.match(optionRe);
      if (m && (options.length || title.length)) options.push({ letter: m[1], text: m[2] });
      else if (!options.length) title.push(l);
    }
    if (!options.length) continue;
    const correct = (answerLine?.split(':')[1] ?? '').split(/[,\s]+/).map((x) => x.trim().toUpperCase()).filter(Boolean);
    const s = makeSlide(correct.length > 1 ? 'multi' : 'choice');
    s.title = title.join(' ');
    s.options = options.map((o) => ({ text: o.text, correct: correct.includes(o.letter) }));
    out.push(s);
  }
  return out;
}

/** CSV with a header row: type,title,options,correct,seconds,points (options separated by "|"). */
export function importCsv(text: string): Slide[] {
  const rows = parseCsv(text);
  if (rows.length < 2) return [];
  const head = rows[0].map((h) => h.trim().toLowerCase());
  const col = (r: string[], k: string) => r[head.indexOf(k)]?.trim() ?? '';
  const out: Slide[] = [];
  for (const r of rows.slice(1)) {
    const title = col(r, 'title') || col(r, 'question');
    if (!title) continue;
    const type = (col(r, 'type') || 'choice') as Slide['type'];
    let s: Slide;
    try {
      s = makeSlide(type);
    } catch {
      s = makeSlide('choice');
    }
    s.title = title;
    const opts = col(r, 'options').split('|').map((x) => x.trim()).filter(Boolean);
    const correct = col(r, 'correct').split('|').map((x) => x.trim().toLowerCase()).filter(Boolean);
    if (['choice', 'multi', 'poll', 'ranking', 'order', 'image-choice'].includes(s.type) && opts.length) {
      s.options = opts.map((t, i) => ({ text: t, correct: correct.includes(t.toLowerCase()) || correct.includes(String.fromCharCode(97 + i)) || correct.includes(String(i + 1)) }));
    }
    if (s.type === 'type') s.accepted = correct.length ? correct : opts;
    if (s.type === 'number') s.answer = parseFloat(col(r, 'correct')) || 0;
    if (s.type === 'wordcloud' || s.type === 'ideas') s.limit = parseInt(col(r, 'limit')) || s.limit;
    const secs = parseFloat(col(r, 'seconds'));
    if (Number.isFinite(secs)) s.seconds = secs;
    const pts = parseFloat(col(r, 'points'));
    if (Number.isFinite(pts)) s.points = pts;
    out.push(s);
  }
  return out;
}

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = '', q = false;
  const t = text.replace(/^﻿/, '');
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (q) {
      if (c === '"' && t[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',' || c === ';' || c === '\t') { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (c !== '\r') cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((x) => x.trim()));
}

/** PowerPoint: one content slide per slide with its title, text and first picture. */
export async function importPptx(file: Blob, onProgress?: (i: number, n: number) => void): Promise<Slide[]> {
  const JSZip = (await import('jszip')).default;
  const zip = await JSZip.loadAsync(file);
  const xml = async (path: string) => {
    const f = zip.file(path);
    return f ? new DOMParser().parseFromString(await f.async('text'), 'application/xml') : null;
  };
  // Slide order from presentation.xml and its relationships.
  const pres = await xml('ppt/presentation.xml');
  const presRels = await xml('ppt/_rels/presentation.xml.rels');
  const relTarget = (rels: Document | null, id: string) => [...(rels?.getElementsByTagName('Relationship') ?? [])].find((r) => r.getAttribute('Id') === id)?.getAttribute('Target') ?? '';
  const ids = [...(pres?.getElementsByTagName('p:sldId') ?? [])].map((e) => e.getAttribute('r:id') ?? '');
  let paths = ids.map((id) => `ppt/${relTarget(presRels, id).replace(/^\//, '').replace(/^ppt\//, '')}`).filter((p) => zip.file(p));
  if (!paths.length) paths = Object.keys(zip.files).filter((p) => /^ppt\/slides\/slide\d+\.xml$/.test(p)).sort((a, b) => parseInt(a.match(/\d+/)![0]) - parseInt(b.match(/\d+/)![0]));
  const out: Slide[] = [];
  for (let i = 0; i < paths.length; i++) {
    onProgress?.(i + 1, paths.length);
    const doc = await xml(paths[i]);
    if (!doc) continue;
    let title = '';
    const body: string[] = [];
    for (const sp of [...doc.getElementsByTagName('p:sp')]) {
      const ph = sp.getElementsByTagName('p:ph')[0];
      const type = ph?.getAttribute('type') ?? '';
      const paras = [...sp.getElementsByTagName('a:p')].map((p) => [...p.getElementsByTagName('a:t')].map((t) => t.textContent ?? '').join('')).filter((x) => x.trim());
      if (!paras.length) continue;
      if (!title && (type === 'title' || type === 'ctrTitle')) title = paras.join(' ');
      else body.push(...paras);
    }
    if (!title && body.length) title = body.shift()!;
    const s = makeSlide('content');
    s.title = title;
    s.body = body.join('\n');
    s.layout = body.length ? 'statement' : 'title';
    // First picture on the slide.
    const pic = doc.getElementsByTagName('p:pic')[0];
    const blip = pic?.getElementsByTagName('a:blip')[0];
    const rid = blip?.getAttribute('r:embed');
    if (rid) {
      const relsPath = paths[i].replace(/slides\/(slide\d+\.xml)$/, 'slides/_rels/$1.rels');
      const target = relTarget(await xml(relsPath), rid);
      const mediaPath = `ppt/${target.replace(/^\.\.\//, '')}`;
      const media = zip.file(mediaPath);
      if (media && /\.(png|jpe?g|gif|webp|svg)$/i.test(mediaPath)) {
        const blob = await media.async('blob');
        const raw = await upload(`/api/project/upload?name=${encodeURIComponent(`slide-${i + 1}-${mediaPath.split('/').pop()}`)}`, blob);
        const [asset] = await importFilesFromRaw([raw]);
        if (asset) {
          s.image = asset.id;
          s.layout = body.length || title ? 'text-image' : 'image';
        }
      }
    }
    out.push(s);
  }
  return out;
}

// Registers already-uploaded files (through the same path as dropped files).
async function importFilesFromRaw(raw: any[]): Promise<Asset[]> {
  return registerUploaded(raw);
}

/** PDF: every page becomes a full-picture content slide. */
export async function importPdf(pdf: Asset, onProgress?: (i: number, n: number) => void): Promise<Slide[]> {
  const pages = await pdfPages(pdf, 1920, onProgress);
  return pages.map((a, i) => {
    const s = makeSlide('content');
    s.title = `${pdf.name.replace(/\.pdf$/i, '')} — page ${i + 1}`;
    s.body = '';
    s.image = a.id;
    s.layout = 'image';
    return s;
  });
}

export { importFiles };
