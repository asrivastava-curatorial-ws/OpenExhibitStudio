// Sound processing for film timelines that WebAudio has no node for: changing speed while keeping
// the pitch (WSOLA: overlapping pieces of the sound, each placed where it best continues the one
// before), shifting the pitch, reading at changing speeds, reverb impulses, and WAV files.
// Plain arrays in and out, so it runs the same live, in renders and in tests.

export const RATE = 48000;

function hann(n: number): Float32Array {
  const w = new Float32Array(n);
  // Periodic Hann: overlapped by half it sums to 1.
  for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n);
  return w;
}

const windows = new Map<number, Float32Array>();
function win(n: number): Float32Array {
  let w = windows.get(n);
  if (!w) windows.set(n, (w = hann(n)));
  return w;
}

/**
 * Time-stretches sound to `factor` × its length without changing the pitch (WSOLA). All channels
 * use the same splices (found on their sum), so the stereo picture stays put.
 */
export function stretch(channels: Float32Array[], factor: number, rate = RATE): Float32Array[] {
  const len = channels[0]?.length ?? 0;
  const outLen = Math.max(0, Math.round(len * factor));
  if (!len || !outLen) return channels.map(() => new Float32Array(outLen));
  if (Math.abs(factor - 1) < 1e-6) return channels.map((c) => c.slice());
  const size = Math.max(64, Math.round(rate * 0.04) & ~1);
  const hop = size / 2;
  const tol = Math.round(rate * 0.008);
  const w = win(size);
  // The splices are matched on the channels' sum.
  const mono = new Float32Array(len);
  for (const c of channels) for (let i = 0; i < len; i++) mono[i] += c[i];
  const out = channels.map(() => new Float32Array(outLen + size));
  const norm = new Float32Array(outLen + size);
  let prev = -1;
  for (let o = 0; o < outLen; o += hop) {
    const nominal = Math.round(o / factor);
    let best = nominal;
    if (prev >= 0) {
      // Where the last piece would naturally go on; take the nearby piece most like it.
      const target = prev + hop;
      let bestC = -Infinity;
      for (let d = -tol; d <= tol; d++) {
        const p = nominal + d;
        if (p < 0 || p + hop > len || target + hop > len) continue;
        let c = 0;
        for (let k = 0; k < hop; k += 4) c += mono[p + k] * mono[target + k];
        if (c > bestC) {
          bestC = c;
          best = p;
        }
      }
    }
    for (let ch = 0; ch < channels.length; ch++) {
      const src = channels[ch], dst = out[ch];
      for (let k = 0; k < size; k++) {
        const i = best + k;
        if (i >= 0 && i < len) dst[o + k] += src[i] * w[k];
      }
    }
    for (let k = 0; k < size; k++) norm[o + k] += w[k];
    prev = best;
  }
  for (let ch = 0; ch < out.length; ch++) {
    const d = out[ch];
    for (let i = 0; i < outLen; i++) if (norm[i] > 1e-3) d[i] /= norm[i];
  }
  return out.map((d) => d.slice(0, outLen));
}

/** Reads sound at fractional positions (linear interpolation). */
export function readAt(src: Float32Array, positions: Float64Array | Float32Array): Float32Array {
  const out = new Float32Array(positions.length);
  const n = src.length;
  for (let j = 0; j < positions.length; j++) {
    const p = positions[j];
    const i = Math.floor(p);
    if (i < 0 || i >= n) continue;
    const f = p - i;
    out[j] = i + 1 < n ? src[i] + (src[i + 1] - src[i]) * f : src[i];
  }
  return out;
}

/** Shifts the pitch by `semitones` keeping the length. */
export function pitchShift(channels: Float32Array[], semitones: number, rate = RATE): Float32Array[] {
  if (!semitones) return channels;
  const r = Math.pow(2, semitones / 12);
  const longer = stretch(channels, r, rate);
  const len = channels[0]?.length ?? 0;
  const pos = new Float64Array(len);
  for (let j = 0; j < len; j++) pos[j] = j * r;
  return longer.map((c) => readAt(c, pos));
}

/** A reverb's impulse: decaying noise, different in each ear, darker as it fades. */
export function impulse(seconds: number, decay: number, preDelayMs: number, damping: number, rate = RATE, seed = 7): Float32Array[] {
  const pre = Math.round((preDelayMs / 1000) * rate);
  const n = Math.max(1, Math.round(seconds * rate) + pre);
  let s = seed >>> 0;
  const rnd = () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296 - 0.5;
  };
  return [0, 1].map(() => {
    const out = new Float32Array(n);
    let lp = 0;
    for (let i = pre; i < n; i++) {
      const t = (i - pre) / rate;
      // One-pole low-pass closing with time: high frequencies die first.
      const k = Math.max(0.02, 1 - damping * Math.min(1, t / Math.max(0.05, seconds)) * 0.95);
      lp += (rnd() * 2 - lp) * k;
      out[i] = lp * Math.pow(1 - t / Math.max(1e-3, seconds), Math.max(0.1, decay));
    }
    return out;
  });
}

/** A WAV file of the channels: 16 or 24-bit integers, or 32-bit floats. */
export function encodeWav(channels: Float32Array[], rate = RATE, bits: 16 | 24 | 32 = 24): ArrayBuffer {
  const nc = channels.length, n = channels[0]?.length ?? 0;
  const bytes = bits / 8;
  const data = n * nc * bytes;
  const buf = new ArrayBuffer(44 + data);
  const v = new DataView(buf);
  const str = (o: number, t: string) => { for (let i = 0; i < t.length; i++) v.setUint8(o + i, t.charCodeAt(i)); };
  str(0, 'RIFF');
  v.setUint32(4, 36 + data, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, bits === 32 ? 3 : 1, true);
  v.setUint16(22, nc, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * nc * bytes, true);
  v.setUint16(32, nc * bytes, true);
  v.setUint16(34, bits, true);
  str(36, 'data');
  v.setUint32(40, data, true);
  let o = 44;
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < nc; c++) {
      const x = Math.max(-1, Math.min(1, channels[c][i]));
      if (bits === 32) v.setFloat32(o, channels[c][i], true);
      else if (bits === 16) v.setInt16(o, Math.round(x < 0 ? x * 32768 : x * 32767), true);
      else {
        const s = Math.round(x < 0 ? x * 8388608 : x * 8388607);
        v.setUint8(o, s & 255);
        v.setUint8(o + 1, (s >> 8) & 255);
        v.setUint8(o + 2, (s >> 16) & 255);
      }
      o += bytes;
    }
  }
  return buf;
}

/** Reads a WAV file (PCM 8/16/24/32-bit or float) into channels. */
export function decodeWav(buf: ArrayBuffer): { channels: Float32Array[]; rate: number } {
  const v = new DataView(buf);
  let o = 12, fmt = 1, nc = 2, rate = RATE, bits = 16;
  while (o + 8 <= v.byteLength) {
    const id = String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));
    const size = v.getUint32(o + 4, true);
    if (id === 'fmt ') {
      fmt = v.getUint16(o + 8, true);
      nc = v.getUint16(o + 10, true);
      rate = v.getUint32(o + 12, true);
      bits = v.getUint16(o + 22, true);
      if (fmt === 0xfffe) fmt = v.getUint16(o + 32, true);
    } else if (id === 'data') {
      const bytes = bits / 8;
      const n = Math.floor(Math.min(size, v.byteLength - o - 8) / (bytes * nc));
      const ch = Array.from({ length: nc }, () => new Float32Array(n));
      let p = o + 8;
      for (let i = 0; i < n; i++) {
        for (let c = 0; c < nc; c++) {
          let x = 0;
          if (fmt === 3) x = bits === 64 ? v.getFloat64(p, true) : v.getFloat32(p, true);
          else if (bits === 8) x = (v.getUint8(p) - 128) / 128;
          else if (bits === 16) x = v.getInt16(p, true) / 32768;
          else if (bits === 24) x = ((v.getUint8(p) | (v.getUint8(p + 1) << 8) | (v.getInt8(p + 2) << 16))) / 8388608;
          else if (bits === 32) x = v.getInt32(p, true) / 2147483648;
          ch[c][i] = x;
          p += bytes;
        }
      }
      return { channels: ch, rate };
    }
    o += 8 + size + (size & 1);
  }
  return { channels: [], rate };
}

/** 16-bit interleaved stereo (the core's sound) to two channels. */
export function fromS16(bytes: ArrayBuffer, offset = 0): Float32Array[] {
  const n = Math.floor((bytes.byteLength - offset) / 4);
  const v = new Int16Array(bytes, offset, n * 2);
  const l = new Float32Array(n), r = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    l[i] = v[2 * i] / 32768;
    r[i] = v[2 * i + 1] / 32768;
  }
  return [l, r];
}

/** Interleaves channels into 32-bit floats (what the encoder takes). */
export function interleave(channels: Float32Array[]): Float32Array {
  const nc = channels.length, n = channels[0]?.length ?? 0;
  const out = new Float32Array(n * nc);
  for (let c = 0; c < nc; c++) {
    const s = channels[c];
    for (let i = 0; i < n; i++) out[i * nc + c] = s[i];
  }
  return out;
}

/** Highest sample (dBFS) and the true peak (4× oversampled, dBTP). */
export function peaks(channels: Float32Array[]): { sample: number; truePeak: number } {
  let m = 0, t = 0;
  for (const c of channels) {
    for (let i = 0; i < c.length; i++) {
      const a = Math.abs(c[i]);
      if (a > m) m = a;
      if (i > 0 && i + 2 < c.length) {
        // Catmull-Rom between i and i+1 at 1/4, 1/2, 3/4.
        const p0 = c[i - 1], p1 = c[i], p2 = c[i + 1], p3 = c[i + 2];
        for (const x of [0.25, 0.5, 0.75]) {
          const v = 0.5 * (2 * p1 + (-p0 + p2) * x + (2 * p0 - 5 * p1 + 4 * p2 - p3) * x * x + (-p0 + 3 * p1 - 3 * p2 + p3) * x * x * x);
          if (Math.abs(v) > t) t = Math.abs(v);
        }
      }
    }
  }
  const db = (x: number) => (x > 0 ? 20 * Math.log10(x) : -Infinity);
  return { sample: db(m), truePeak: db(Math.max(m, t)) };
}

/** dB to a gain and back. */
export const dbGain = (db: number) => (db <= -96 ? 0 : Math.pow(10, db / 20));
export const gainDb = (g: number) => (g > 0 ? 20 * Math.log10(g) : -Infinity);

/** Equal-power pan of a stereo pair (-1 … 1): [left gain, right gain]. */
export function panGains(pan: number): [number, number] {
  const p = (Math.max(-1, Math.min(1, pan)) + 1) * 0.25 * Math.PI;
  // Centre stays at unity (balance, not a mono pan law).
  return [Math.min(1, Math.cos(p) * Math.SQRT2), Math.min(1, Math.sin(p) * Math.SQRT2)];
}
