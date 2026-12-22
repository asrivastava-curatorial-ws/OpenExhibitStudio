// Sketches: compiling global-mode p5 code into one scope, handler discovery, and where errors happened.
import { describe, expect, it } from 'vitest';
import { compileSketch, errorLocation, scriptFiles, syntaxError } from '../../src/engine/sketch/runtime';
import type { Sketch } from '../../src/shared/model';

const sketch = (files: [string, string][]): Sketch => ({ id: 'S', name: 'S', files: files.map(([name, text]) => ({ name, text })) });

describe('sketch compiler', () => {
  it('runs every script in one scope (sketch.js last) and finds the handlers', async () => {
    const s = sketch([
      ['sketch.js', 'function setup() { createCanvas(10, 20); }\nfunction draw() { tick(); }\nfunction mousePressed() {}'],
      ['data.json', '{"a": 1}'],
      ['helpers.js', 'let ticks = 0;\nfunction tick() { ticks++; marks.push(width); }'],
    ]);
    expect(scriptFiles(s).map((f) => f.name)).toEqual(['helpers.js', 'sketch.js']);
    const c = await compileSketch(s);
    expect(c.error).toBeUndefined();
    const calls: number[][] = [];
    const p = { width: 7, marks: [] as number[], createCanvas: (w: number, h: number) => calls.push([w, h]) };
    const h = c.run!(p, {}, console);
    expect(Object.keys(h).filter((k) => h[k])).toEqual(['setup', 'draw', 'mousePressed']);
    h.setup!();
    h.draw!();
    h.draw!();
    expect(calls).toEqual([[10, 20]]);
    expect(p.marks).toEqual([7, 7]);
  });

  it('says which file and line an error comes from', async () => {
    const s = sketch([['helpers.js', 'function a() {}\n'], ['sketch.js', 'function setup() {}\n\nfunction draw() {\n  nothingHere();\n}']]);
    const c = await compileSketch(s);
    const h = c.run!({}, {}, console);
    let err: unknown = null;
    try {
      h.draw!();
    } catch (e) {
      err = e;
    }
    expect(errorLocation(c, err)).toEqual({ file: 'sketch.js', line: 4 });
  });

  it('reports syntax errors with their line, before running anything', async () => {
    expect(await syntaxError('sketch.js', 'let a = 1;\nlet b = ;\n')).toMatchObject({ kind: 'error', file: 'sketch.js', line: 2 });
    expect(await syntaxError('sketch.js', 'class A { #x = 1; get x() { return this.#x; } }')).toBeNull();
    const c = await compileSketch(sketch([['sketch.js', 'function setup() {\n  if (\n}']]));
    expect(c.run).toBeNull();
    expect(c.error?.line).toBe(3);
  });
});
