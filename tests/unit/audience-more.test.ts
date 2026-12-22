// Live audience, part two: deck templates and PowerPoint export (checked by reading the file back, and by
// python-pptx when it is installed).
import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import JSZip from 'jszip';
import { deflateSync } from 'node:zlib';
import { DECK_TEMPLATES } from '../../src/audience/templates';
import { deckToPptx, pictureSize, type Picture } from '../../src/audience/pptx';
import { SLIDE_TYPE } from '../../src/audience/common';

const OUT = join(tmpdir(), 'oex-audience');
mkdirSync(OUT, { recursive: true });

/** A small PNG (w × h, one colour). */
function png(w: number, h: number): Uint8Array {
  const crc = (buf: Uint8Array) => {
    let c = ~0;
    for (const b of buf) {
      c ^= b;
      for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
    }
    return ~c >>> 0;
  };
  const chunk = (type: string, data: Uint8Array) => {
    const out = new Uint8Array(12 + data.length);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, data.length);
    out.set(new TextEncoder().encode(type), 4);
    out.set(data, 8);
    dv.setUint32(8 + data.length, crc(out.subarray(4, 8 + data.length)));
    return out;
  };
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, w);
  dv.setUint32(4, h);
  ihdr.set([8, 2, 0, 0, 0], 8);
  const raw = new Uint8Array(h * (1 + 3 * w));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw.set([30, 120, 200], y * (1 + 3 * w) + 1 + 3 * x);
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', new Uint8Array(deflateSync(raw))), chunk('IEND', new Uint8Array())];
  const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { all.set(p, at); at += p.length; }
  return all;
}

describe('deck templates', () => {
  it('make decks of known slide types with their answers', () => {
    expect(DECK_TEMPLATES.length).toBeGreaterThanOrEqual(6);
    for (const t of DECK_TEMPLATES) {
      const d = t.make();
      expect(d.slides.length).toBeGreaterThan(3);
      expect(new Set(d.slides.map((s) => s.id)).size).toBe(d.slides.length);
      for (const s of d.slides) {
        expect(SLIDE_TYPE[s.type]).toBeTruthy();
        if (s.type === 'choice' || s.type === 'multi') expect(s.options!.some((o) => o.correct)).toBe(true);
      }
    }
    // Templates use the new features: a join form, partial credit and streaks, charts and content layouts.
    const all = DECK_TEMPLATES.map((t) => t.make());
    expect(all.some((d) => d.settings.joinForm?.length)).toBe(true);
    expect(all.some((d) => d.settings.partial && d.settings.streak)).toBe(true);
    expect(all.flatMap((d) => d.slides).some((s) => s.chart === 'donut')).toBe(true);
    expect(new Set(all.flatMap((d) => d.slides).map((s) => s.layout).filter(Boolean))).toEqual(new Set(['title', 'statement', 'bullets', 'number', 'quote', 'columns']));
  });
});

describe('PowerPoint export', () => {
  it('reads picture sizes from PNG headers', () => {
    expect(pictureSize({ data: png(40, 30), ext: 'png' })).toEqual([40, 30]);
  });

  it('writes a slide per slide and an answer slide per quiz question, with pictures', async () => {
    const d = DECK_TEMPLATES.find((t) => t.id === 'science-quiz')!.make();
    d.slides[1].image = 'pic';
    const blob = await deckToPptx(d, async (id): Promise<Picture | null> => (id === 'pic' ? { data: png(64, 48), ext: 'png' } : null));
    const zip = await JSZip.loadAsync(await blob.arrayBuffer());
    const scored = d.slides.filter((s) => ['choice', 'multi', 'type', 'number', 'order', 'categorise'].includes(s.type)).length;
    const slides = Object.keys(zip.files).filter((f) => /^ppt\/slides\/slide\d+\.xml$/.test(f));
    expect(slides.length).toBe(d.slides.length + scored);
    expect(Object.keys(zip.files)).toContain('ppt/media/image1.png');
    const s2 = await zip.file('ppt/slides/slide2.xml')!.async('string');
    expect(s2).toContain('Which planet is the largest?');
    expect(s2).toContain('r:embed="rId2"');
    const rels = await zip.file('ppt/slides/_rels/slide2.xml.rels')!.async('string');
    expect(rels).toContain('Target="../media/image1.png"');
    const s3 = await zip.file('ppt/slides/slide3.xml')!.async('string');
    expect(s3).toContain('Answer');
    expect(s3).toContain('Jupiter');
    // The question slide does not give the answer away.
    expect(s2.includes('Jupiter is more than')).toBe(false);
    const ct = await zip.file('[Content_Types].xml')!.async('string');
    expect(ct.match(/slide\+xml/g)!.length).toBe(slides.length);
    for (const t of DECK_TEMPLATES) {
      const b = await deckToPptx(t.make(), async () => null);
      writeFileSync(join(OUT, `${t.id}.pptx`), new Uint8Array(await b.arrayBuffer()));
    }
    writeFileSync(join(OUT, 'quiz-with-picture.pptx'), new Uint8Array(await blob.arrayBuffer()));
  });

  it('opens in python-pptx (when installed)', () => {
    let have = true;
    try {
      execFileSync('python3', ['-I', '-c', 'import pptx'], { stdio: 'ignore' });
    } catch {
      have = false;
    }
    if (!have) return;
    const script = `
import sys, pptx
for name in sys.argv[1:]:
    p = pptx.Presentation(name)
    texts = [sh.text_frame.text for s in p.slides for sh in s.shapes if sh.has_text_frame]
    pics = sum(1 for s in p.slides for sh in s.shapes if sh.shape_type == 13)
    print(name.split('/')[-1], len(p.slides), len(texts), pics)
`;
    const out = execFileSync('python3', ['-I', '-c', script, ...DECK_TEMPLATES.map((t) => join(OUT, `${t.id}.pptx`)), join(OUT, 'quiz-with-picture.pptx')]).toString();
    const lines = out.trim().split(/\r?\n/).map((l) => l.split(' '));
    expect(lines).toHaveLength(DECK_TEMPLATES.length + 1);
    for (const [, n, texts] of lines) {
      expect(Number(n)).toBeGreaterThan(3);
      expect(Number(texts)).toBeGreaterThan(Number(n));
    }
    expect(lines.at(-1)![3]).toBe('1');
  });
});
