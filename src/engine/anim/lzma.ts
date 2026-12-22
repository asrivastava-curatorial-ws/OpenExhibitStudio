// LZMA decoding (for Flash movies saved with LZMA compression, "ZWS"), written from the public
// LZMA specification: a range decoder with adaptive bit probabilities, literals, matches and
// repeated matches. The whole output is kept in memory, so it is also the dictionary.

class Ranges {
  range = 0xffffffff;
  code = 0;
  pos: number;
  constructor(private b: Uint8Array, start: number) {
    this.pos = start + 1; // the first byte is always 0
    for (let i = 0; i < 4; i++) this.code = this.code * 256 + (this.b[this.pos++] ?? 0);
  }
  private norm() {
    if (this.range < 0x1000000) {
      this.range *= 256;
      this.code = this.code * 256 + (this.b[this.pos++] ?? 0);
    }
  }
  bit(p: Uint16Array, i: number): number {
    const bound = (this.range >>> 11) * p[i];
    let b: number;
    if (this.code < bound) {
      this.range = bound;
      p[i] += (2048 - p[i]) >> 5;
      b = 0;
    } else {
      this.range -= bound;
      this.code -= bound;
      p[i] -= p[i] >> 5;
      b = 1;
    }
    this.norm();
    return b;
  }
  direct(n: number): number {
    let res = 0;
    for (; n > 0; n--) {
      this.range = this.range >>> 1;
      let bit = 1;
      if (this.code >= this.range) this.code -= this.range;
      else bit = 0;
      this.norm();
      res = res * 2 + bit;
    }
    return res;
  }
  tree(p: Uint16Array, base: number, bits: number): number {
    let m = 1;
    for (let i = 0; i < bits; i++) m = m * 2 + this.bit(p, base + m);
    return m - (1 << bits);
  }
  reverse(p: Uint16Array, base: number, bits: number): number {
    let m = 1, sym = 0;
    for (let i = 0; i < bits; i++) {
      const b = this.bit(p, base + m);
      m = m * 2 + b;
      sym |= b << i;
    }
    return sym;
  }
}

const probs = (n: number) => new Uint16Array(n).fill(1024);

class Lengths {
  choice = probs(2);
  low = probs(16 << 3);
  mid = probs(16 << 3);
  high = probs(256);
  decode(rc: Ranges, posState: number): number {
    if (!rc.bit(this.choice, 0)) return rc.tree(this.low, posState << 3, 3);
    if (!rc.bit(this.choice, 1)) return 8 + rc.tree(this.mid, posState << 3, 3);
    return 16 + rc.tree(this.high, 0, 8);
  }
}

/**
 * Decodes raw LZMA data with its 5 property bytes into `outSize` bytes (stops early at an end
 * marker or when the data runs out).
 */
export function lzmaDecode(props: Uint8Array, data: Uint8Array, outSize: number): Uint8Array {
  let d = props[0];
  if (d >= 9 * 5 * 5) throw new Error('bad LZMA properties');
  const lc = d % 9;
  d = Math.floor(d / 9);
  const lp = d % 5, pb = Math.floor(d / 5);
  const out = new Uint8Array(outSize);
  const rc = new Ranges(data, 0);
  const lit = probs(0x300 << (lc + lp));
  const isMatch = probs(12 << 4), isRep = probs(12), isRepG0 = probs(12), isRepG1 = probs(12), isRepG2 = probs(12), isRep0Long = probs(12 << 4);
  const posSlot = probs(4 << 6), posDec = probs(115), align = probs(16);
  const lens = new Lengths(), repLens = new Lengths();
  let state = 0, rep0 = 0, rep1 = 0, rep2 = 0, rep3 = 0, pos = 0;
  const pbMask = (1 << pb) - 1, lpMask = (1 << lp) - 1;
  while (pos < outSize && rc.pos <= data.length + 4) {
    const posState = pos & pbMask;
    if (!rc.bit(isMatch, (state << 4) + posState)) {
      const prev = pos > 0 ? out[pos - 1] : 0;
      const base = 0x300 * (((pos & lpMask) << lc) + (prev >> (8 - lc)));
      let sym = 1;
      if (state >= 7) {
        let match = out[pos - rep0 - 1] ?? 0;
        while (sym < 0x100) {
          const mb = (match >> 7) & 1;
          match = (match << 1) & 0xff;
          const b = rc.bit(lit, base + ((1 + mb) << 8) + sym);
          sym = (sym << 1) | b;
          if (mb !== b) break;
        }
      }
      while (sym < 0x100) sym = (sym << 1) | rc.bit(lit, base + sym);
      out[pos++] = sym & 0xff;
      state = state < 4 ? 0 : state < 10 ? state - 3 : state - 6;
      continue;
    }
    let len: number;
    if (rc.bit(isRep, state)) {
      if (pos === 0) throw new Error('bad LZMA data');
      if (!rc.bit(isRepG0, state)) {
        if (!rc.bit(isRep0Long, (state << 4) + posState)) {
          state = state < 7 ? 9 : 11;
          out[pos] = out[pos - rep0 - 1];
          pos++;
          continue;
        }
      } else {
        let dist: number;
        if (!rc.bit(isRepG1, state)) dist = rep1;
        else {
          if (!rc.bit(isRepG2, state)) dist = rep2;
          else {
            dist = rep3;
            rep3 = rep2;
          }
          rep2 = rep1;
        }
        rep1 = rep0;
        rep0 = dist;
      }
      len = repLens.decode(rc, posState);
      state = state < 7 ? 8 : 11;
    } else {
      rep3 = rep2;
      rep2 = rep1;
      rep1 = rep0;
      len = lens.decode(rc, posState);
      state = state < 7 ? 7 : 10;
      const slot = rc.tree(posSlot, Math.min(len, 3) << 6, 6);
      if (slot < 4) rep0 = slot;
      else {
        const bits = (slot >> 1) - 1;
        let dist = (2 | (slot & 1)) * 2 ** bits;
        if (slot < 14) dist += rc.reverse(posDec, dist - slot, bits);
        else dist += rc.direct(bits - 4) * 16 + rc.reverse(align, 0, 4);
        rep0 = dist;
      }
      if (rep0 === 0xffffffff) break; // end marker
      if (rep0 >= pos) throw new Error('bad LZMA data');
    }
    len += 2;
    for (let i = 0; i < len && pos < outSize; i++, pos++) out[pos] = out[pos - rep0 - 1];
  }
  return pos < outSize ? out.subarray(0, pos) : out;
}
