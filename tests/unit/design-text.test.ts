import { beforeAll, describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Fonts, ready, layout, layoutText, glyphPath, breaks } from '../../src/design/text';
import { parasOf, newDesign, makeObj, type DText } from '../../src/shared/design';

const fonts = new Fonts();
beforeAll(async () => {
  await ready();
  await fonts.builtins(async (f) => {
    const b = readFileSync(join(__dirname, '../../public/fonts', f));
    return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
  });
}, 60000);

describe('design text', () => {
  test('shapes Latin and Indic text with the bundled fonts, falling back by script', () => {
    const lay = layout(fonts, parasOf('Office नमस्ते ಕನ್ನಡ', { size: 20 }), { artistic: true, frames: [], columns: 1, gutter: 0, valign: 'top' });
    const families = new Set(lay.glyphs.map((g) => g.font.key));
    expect(families.size).toBeGreaterThanOrEqual(2);
    // Kannada comes from its own file, not the Latin one.
    expect(lay.glyphs[lay.glyphs.length - 1].font.key).not.toBe(lay.glyphs[0].font.key);
    // "ffi" is one ligature glyph, and Devanagari conjuncts take fewer glyphs than characters.
    expect(lay.glyphs.length).toBeLessThan('Office नमस्ते ಕನ್ನಡ'.length);
    expect(lay.width).toBeGreaterThan(100);
    expect(glyphPath(fonts, lay.glyphs[0])).toMatch(/^M/);
  });
  test('wraps paragraphs in a frame, by words, and reports overflow', () => {
    const text = 'The quick brown fox jumps over the lazy dog again and again until the frame is full.';
    const lay = layout(fonts, parasOf(text, { size: 12 }), { artistic: false, frames: [{ x: 0, y: 0, w: 120, h: 40 }], columns: 1, gutter: 0, valign: 'top' });
    expect(lay.lines.length).toBe(2);
    for (const l of lay.lines) {
      expect(l.width).toBeLessThanOrEqual(120.01);
      // Lines end at a space or at the end of the text.
      expect(l.end === text.length || text[l.end - 1] === ' ').toBe(true);
    }
    expect(lay.overflow).toBe(true);
    expect(lay.rest).toBeDefined();
    const all = layout(fonts, parasOf(text, { size: 12 }), { artistic: false, frames: [{ x: 0, y: 0, w: 120, h: 400 }], columns: 1, gutter: 0, valign: 'top' });
    expect(all.overflow).toBe(false);
  });
  test('justifies, centres, flows through columns and on to the next frame', () => {
    const text = 'aaa bbb ccc ddd eee fff ggg hhh iii jjj kkk lll mmm nnn ooo ppp';
    const just = layout(fonts, parasOf(text, { size: 12 }, { align: 'justify' }), { artistic: false, frames: [{ x: 0, y: 0, w: 100, h: 500 }], columns: 1, gutter: 0, valign: 'top' });
    for (const l of just.lines.slice(0, -1)) expect(l.width).toBeCloseTo(100, 3);
    const two = layout(fonts, parasOf(text, { size: 12 }), { artistic: false, frames: [{ x: 0, y: 0, w: 210, h: 40 }], columns: 2, gutter: 10, valign: 'top' });
    expect(new Set(two.lines.map((l) => l.column))).toEqual(new Set([0, 1]));
    expect(two.lines.find((l) => l.column === 1)!.x).toBeGreaterThanOrEqual(110);
    const chain = layout(fonts, parasOf(text, { size: 12 }), { artistic: false, frames: [{ x: 0, y: 0, w: 80, h: 30 }, { x: 0, y: 500, w: 80, h: 300 }], columns: 1, gutter: 0, valign: 'top' });
    expect(chain.overflow).toBe(false);
    expect(chain.lines.some((l) => l.y > 500)).toBe(true);
    const centred = layout(fonts, parasOf('short', { size: 12 }, { align: 'center' }), { artistic: false, frames: [{ x: 0, y: 0, w: 200, h: 50 }], columns: 1, gutter: 0, valign: 'middle' });
    const l = centred.lines[0];
    expect(l.x + l.width / 2).toBeCloseTo(100, 3);
    expect(l.y - l.ascent).toBeGreaterThan(5);
  });
  test('text objects: paragraph styles of the document, and along a path', () => {
    const doc = newDesign('Test');
    const t = makeObj('text', 0, 0) as DText;
    t.paras = parasOf('Science for all');
    const lay = layoutText(fonts, doc, t);
    // The document's body style: 11 pt.
    expect(lay.glyphs[0].size).toBe(11);
    const onPath = { ...t, onPath: { path: 'x', offset: 0 } };
    const L = 300;
    const circleish = layoutText(fonts, doc, onPath, { pathLength: L, pathPoints: (s) => ({ x: s, y: s * 0.5, angle: Math.atan2(0.5, 1) }) });
    expect(circleish.glyphs.every((g) => Math.abs((g.rot ?? 0) - Math.atan2(0.5, 1)) < 1e-9)).toBe(true);
  });
  test('break opportunities', () => {
    const b = breaks('one two-three 4-5');
    expect([...b].sort((x, y) => x - y)).toEqual([4, 8, 14]);
  });
});
