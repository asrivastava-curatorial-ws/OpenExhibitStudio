// SWF import: a small movie written here (a red square moving across 11 frames, a label, a stop
// script, a sprite and a button) is read back into keyframes, tweens, symbols and scripts.
import { describe, expect, it } from 'vitest';
import { actionsToJs, readSwf } from '../../src/engine/anim/swf';
import { lzmaDecode } from '../../src/engine/anim/lzma';
import { evalLayer } from '../../src/engine/anim/timeline';

class Bits {
  bytes: number[] = [];
  private acc = 0;
  private n = 0;
  ub(v: number, bits: number) {
    for (let i = bits - 1; i >= 0; i--) {
      this.acc = (this.acc << 1) | (Math.floor(v / 2 ** i) & 1);
      if (++this.n === 8) {
        this.bytes.push(this.acc);
        this.acc = 0;
        this.n = 0;
      }
    }
  }
  sb(v: number, bits: number) {
    this.ub(v < 0 ? v + 2 ** bits : v, bits);
  }
  align() {
    if (this.n) this.ub(0, 8 - this.n);
  }
  u8(v: number) {
    this.align();
    this.bytes.push(v & 255);
  }
  u16(v: number) {
    this.u8(v & 255);
    this.u8((v >> 8) & 255);
  }
  u32(v: number) {
    this.u16(v & 0xffff);
    this.u16((v >>> 16) & 0xffff);
  }
  str(s: string) {
    for (const c of new TextEncoder().encode(s)) this.u8(c);
    this.u8(0);
  }
  rect(x0: number, x1: number, y0: number, y1: number) {
    this.align();
    const n = 16;
    this.ub(n, 5);
    for (const v of [x0, x1, y0, y1]) this.sb(v, n);
    this.align();
  }
  /** Translation-only matrix (twips). */
  matrix(tx: number, ty: number) {
    this.align();
    this.ub(0, 1);
    this.ub(0, 1);
    this.ub(16, 5);
    this.sb(tx, 16);
    this.sb(ty, 16);
    this.align();
  }
}

function tag(out: Bits, code: number, body: Bits | number[]) {
  const b = body instanceof Bits ? (body.align(), body.bytes) : body;
  if (b.length < 63) out.u16((code << 6) | b.length);
  else {
    out.u16((code << 6) | 63);
    out.u32(b.length);
  }
  for (const x of b) out.u8(x);
}

/** A 100 × 100 px square (2000 twips), red, fill style 1. */
function square(id: number): Bits {
  const b = new Bits();
  b.u16(id);
  b.rect(0, 2000, 0, 2000);
  b.u8(1); // one fill
  b.u8(0x00);
  b.u8(255);
  b.u8(0);
  b.u8(0);
  b.u8(0); // no lines
  b.align();
  b.ub(1, 4); // fill bits
  b.ub(0, 4); // line bits
  // Style change: move to 0,0 and fill style 1.
  b.ub(0, 1);
  b.ub(0b00101, 5);
  b.ub(1, 5);
  b.sb(0, 1);
  b.sb(0, 1);
  b.ub(1, 1);
  const edge = (dx: number, dy: number) => {
    b.ub(1, 1);
    b.ub(1, 1);
    b.ub(14, 4); // 16 bits
    b.ub(0, 1); // not general
    if (dx) {
      b.ub(0, 1);
      b.sb(dx, 16);
    } else {
      b.ub(1, 1);
      b.sb(dy, 16);
    }
  };
  edge(2000, 0);
  edge(0, 2000);
  edge(-2000, 0);
  edge(0, -2000);
  b.ub(0, 1);
  b.ub(0, 5);
  return b;
}

function movie(): Uint8Array {
  const t = new Bits();
  tag(t, 9, [255, 255, 255]);
  tag(t, 2, square(1));
  // Sprite 2: the square on two frames.
  const sp = new Bits();
  sp.u16(2);
  sp.u16(2);
  {
    const inner = new Bits();
    const p = new Bits();
    p.u8(0x06);
    p.u16(1);
    p.u16(1);
    p.matrix(0, 0);
    tag(inner, 26, p);
    tag(inner, 1, []);
    tag(inner, 1, []);
    tag(inner, 0, []);
    for (const x of inner.bytes) sp.u8(x);
  }
  tag(t, 39, sp);
  // Button 3: the square for Up and Hit, release action: stop() + FSCommand.
  const bt = new Bits();
  bt.u16(3);
  bt.u8(0);
  const actionOffsetAt = bt.bytes.length;
  bt.u16(0);
  bt.u8(0x09); // up + hit
  bt.u16(1);
  bt.u16(1);
  bt.matrix(0, 0);
  bt.u8(0x00); // colour transform: no terms
  bt.align();
  bt.u8(0); // end of records
  const condAt = bt.bytes.length;
  bt.bytes[actionOffsetAt] = condAt - actionOffsetAt;
  bt.u16(0); // last condition action
  bt.u16(0x0008); // release
  bt.u8(0x07);
  bt.u8(0x83);
  const url = new TextEncoder().encode('FSCommand:hello'), win = new TextEncoder().encode('world');
  bt.u16(url.length + 1 + win.length + 1);
  for (const x of url) bt.u8(x);
  bt.u8(0);
  for (const x of win) bt.u8(x);
  bt.u8(0);
  bt.u8(0);
  tag(t, 34, bt);
  for (let f = 0; f <= 10; f++) {
    if (f === 0) tag(t, 43, [...new TextEncoder().encode('start'), 0]);
    const p = new Bits();
    p.u8(f === 0 ? 0x06 : 0x05);
    p.u16(1);
    if (f === 0) p.u16(1);
    p.matrix(f * 100, 0);
    tag(t, 26, p);
    if (f === 0) {
      const q = new Bits();
      q.u8(0x26); // character + matrix + name
      q.u16(2);
      q.u16(2);
      q.matrix(4000, 0);
      q.str('clip');
      tag(t, 26, q);
      const r = new Bits();
      r.u8(0x06);
      r.u16(3);
      r.u16(3);
      r.matrix(0, 4000);
      tag(t, 26, r);
    }
    if (f === 10) tag(t, 12, [0x07, 0x00]);
    tag(t, 1, []);
  }
  tag(t, 0, []);
  const head = new Bits();
  head.rect(0, 11000, 0, 8000);
  head.u16(24 << 8);
  head.u16(11);
  const body = [...head.bytes, ...t.bytes];
  const out = new Uint8Array(8 + body.length);
  out.set([0x46, 0x57, 0x53, 8]);
  new DataView(out.buffer).setUint32(4, out.length, true);
  out.set(body, 8);
  return out;
}

async function compress(swf: Uint8Array): Promise<Uint8Array> {
  const cs = new CompressionStream('deflate');
  const w = cs.writable.getWriter();
  w.write(swf.subarray(8) as unknown as BufferSource);
  w.close();
  const z = new Uint8Array(await new Response(cs.readable).arrayBuffer());
  const out = new Uint8Array(8 + z.length);
  out.set(swf.subarray(0, 8));
  out[0] = 0x43;
  out.set(z, 8);
  return out;
}

describe('SWF import', () => {
  it('reads size, frame rate, background, shapes and placements; finds the tween again', async () => {
    const r = await readSwf(movie(), 'Square.swf');
    const a = r.anim;
    expect(a.name).toBe('Square');
    expect([a.width, a.height, a.fps]).toEqual([550, 400, 24]);
    expect(a.background).toBe('#ffffff');
    const names = a.timeline.layers.map((l) => l.name);
    expect(names[0]).toBe('Actions');
    const sq = a.timeline.layers.find((l) => l.keyframes.some((k) => k.elements.some((e) => e.kind === 'shape')))!;
    expect(sq.keyframes.map((k) => [k.at, k.duration, k.tween?.type ?? ''])).toEqual([[0, 10, 'classic'], [10, 1, '']]);
    const el = sq.keyframes[0].elements[0] as any;
    expect(el.kind).toBe('shape');
    expect(el.paths[0].fill).toBe('#ff0000');
    expect(el.paths[0].d).toBe('M0 0L100 0L100 100L0 100L0 0Z');
    expect(sq.keyframes[1].elements[0].id).toBe(el.id);
    // Half way: 25 px along, as the movie had it.
    expect((evalLayer(a.timeline, sq, 5).items[0].el as any).matrix[4]).toBeCloseTo(25);
    // Label and the stop script.
    const actions = a.timeline.layers[0];
    expect(actions.keyframes.find((k) => k.at === 0)?.label).toBe('start');
    expect(actions.keyframes.find((k) => k.at === 10)?.script).toBe('this.stop();');
    expect(r.notes).toEqual([]);
  });
  it('makes movie clips and buttons (with their release script) symbols', async () => {
    const a = (await readSwf(movie(), 'm.swf')).anim;
    const clip = a.library.find((s) => s.kind === 'movieclip')!;
    const button = a.library.find((s) => s.kind === 'button')!;
    expect(clip.timeline.layers[0].keyframes.map((k) => [k.at, k.duration])).toEqual([[0, 2]]);
    const frames = button.timeline.layers[0].keyframes.map((k) => k.elements.length);
    expect(frames).toEqual([1, 0, 0, 1]);
    const insts = a.timeline.layers.flatMap((l) => l.keyframes[0].elements).filter((e) => e.kind === 'instance') as any[];
    const ci = insts.find((e) => e.symbol === clip.id);
    expect(ci.name).toBe('clip');
    expect(ci.matrix[4]).toBe(200);
    const bi = insts.find((e) => e.symbol === button.id);
    expect(bi.onRelease).toBe('this.stop();\nexhibit.emit("hello", "world");');
  });
  it('reads zlib-compressed movies the same way', async () => {
    const plain = await readSwf(movie(), 'm.swf');
    const packed = await readSwf(await compress(movie()), 'm.swf');
    expect(packed.anim.timeline.layers.length).toBe(plain.anim.timeline.layers.length);
    expect(packed.anim.library.length).toBe(plain.anim.library.length);
  });
  it('turns simple ActionScript into JavaScript, and leaves complex code as a comment', () => {
    const enc = (...b: number[]) => new Uint8Array(b);
    const str = (s: string) => [...new TextEncoder().encode(s), 0];
    expect(actionsToJs(enc(0x07, 0x00)).js).toBe('this.stop();');
    // gotoAndPlay(5) = goto frame 4 (0-based) then play.
    expect(actionsToJs(enc(0x81, 2, 0, 4, 0, 0x06, 0)).js).toBe('this.gotoAndPlay(5);');
    // gotoAndStop("end") through the stack.
    const label = str('end');
    expect(actionsToJs(enc(0x96, label.length + 1, 0, 0, ...label, 0x9f, 1, 0, 0, 0)).js).toBe('this.gotoAndStop("end");');
    // _root.clip._alpha = 50
    const push = (...vals: string[]) => {
      const body = vals.flatMap((v) => [0, ...str(v)]);
      return [0x96, body.length & 255, body.length >> 8, ...body];
    };
    const js = actionsToJs(enc(...push('_root'), 0x1c, ...push('clip'), 0x4e, ...push('_alpha'), 0x96, 5, 0, 7, 50, 0, 0, 0, 0x4f, 0)).js;
    expect(js).toBe('this.root.clip.alpha = (50) / 100;');
    // A branch: not converted, but its stop() is kept.
    const r = actionsToJs(enc(0x07, 0x99, 2, 0, 0, 0, 0));
    expect(r.converted).toBe(false);
    expect(r.js).toContain('this.stop();');
  });
  it('decodes LZMA data (made with Python\'s lzma module)', () => {
    const b64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
    const props = b64('XQAAgAA=');
    const data = b64('ACecCKcPZH9bV2+pt6u2zRso+IGgI5adiU6D3+kUbUbgJrn5kVU4KPutQ6pAICwh8fDHSzs4sY6JGZdx+G92EqNniWfGJMsWm5xmfjYMoTy/TL3IgwzLe8FujDKU5765M2RdbVB18XwU6/UeiYJzf+RIwc4mUPx1N41T+NA/Ws1V+8ONkS13DdMIZeE7kFhFKfhkJwS9xRsoASxY3w0gaphHnDlI/rhrh8uBsF83ApMXNCGjAyP8kHqEjw37rPpQBtbNciC+4QKf6otdSo69tQ+LOAQuk+jtqSREIIOJnwQS+2zt+olDb9eYPcXQ7LBOQF9QH59+J5GZZuuR0TRm5MfVTY2L//xacAA=');
    const want = new Uint8Array([...new TextEncoder().encode('OpenExhibit LZMA test: ' + 'abcabcabcabc'.repeat(20)), ...Array.from({ length: 256 }, (_, i) => i)]);
    expect(want.length).toBe(519);
    expect([...lzmaDecode(props, data, want.length)]).toEqual([...want]);
  });
  it('refuses files that are not movies', async () => {
    await expect(readSwf(new TextEncoder().encode('hello world!'), 'x.swf')).rejects.toThrow(/not a Flash movie/);
  });
});
