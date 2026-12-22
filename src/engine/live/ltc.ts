// LTC (linear timecode): SMPTE timecode carried as an audio signal, 80 bits a frame in biphase
// mark code (every bit starts with a level change; a 1 has a second one in its middle), ending
// with the sync word 0011 1111 1111 1101. LtcDecoder reads it from sound samples; encodeLtc makes
// it (tests, and a signal to check a setup with). LtcReader listens to a sound input of this
// computer and reports the position to the core.

import { fromFrames, toFrames } from '../../shared/timecode';

const SYNC = [0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 1];

export interface LtcFrame {
  h: number;
  m: number;
  s: number;
  f: number;
  df: boolean;
  /** Frame rate measured from the signal (24, 25, 29.97 or 30). */
  fps: number;
  /** Time (ms, the clock of the samples) when this frame ended. */
  at: number;
}

/** The 80 bits of one frame. */
export function ltcBits(h: number, m: number, s: number, f: number, df: boolean): number[] {
  const b = new Array(80).fill(0);
  const put = (from: number, n: number, v: number) => {
    for (let k = 0; k < n; k++) b[from + k] = (v >> k) & 1;
  };
  put(0, 4, f % 10);
  put(8, 2, Math.floor(f / 10));
  b[10] = df ? 1 : 0;
  put(16, 4, s % 10);
  put(24, 3, Math.floor(s / 10));
  put(32, 4, m % 10);
  put(40, 3, Math.floor(m / 10));
  put(48, 4, h % 10);
  put(56, 2, Math.floor(h / 10));
  SYNC.forEach((v, i) => (b[64 + i] = v));
  return b;
}

/** `count` frames of LTC from frame number `first`, as audio samples (−amp…amp). */
export function encodeLtc(first: number, count: number, fps: number, df: boolean, rate: number, amp = 0.5): Float32Array {
  const perBit = rate / (fps * 80);
  const out = new Float32Array(Math.ceil(count * 80 * perBit) + 1);
  let level = amp;
  let t = 0;
  let i = 0;
  const fill = (until: number) => {
    for (; i < Math.min(out.length, Math.round(until)); i++) out[i] = level;
  };
  for (let n = 0; n < count; n++) {
    const [h, m, s, f] = fromFrames(first + n, fps, df);
    for (const bit of ltcBits(h, m, s, f, df)) {
      level = -level;
      if (bit) {
        fill(t + perBit / 2);
        level = -level;
      }
      fill(t + perBit);
      t += perBit;
    }
  }
  fill(out.length);
  return out;
}

export class LtcDecoder {
  /** Samples in a bit (adapted to the signal). */
  private T: number;
  private since = 0;
  private level = 0;
  private peak = 0.05;
  private halfLen = 0;
  private bits: number[] = [];

  constructor(private rate: number) {
    this.T = rate / 2000;
  }

  /** Decodes a block of samples whose last sample is at time `endMs`. */
  push(x: Float32Array, endMs: number): LtcFrame[] {
    const out: LtcFrame[] = [];
    const n = x.length;
    for (let i = 0; i < n; i++) {
      const v = x[i];
      const a = v < 0 ? -v : v;
      this.peak = a > this.peak ? a : this.peak * 0.9998;
      const th = Math.max(0.004, this.peak * 0.25);
      this.since++;
      const s = v > th ? 1 : v < -th ? -1 : 0;
      if (s !== 0 && s !== this.level) {
        if (this.level !== 0) this.interval(this.since, out, endMs - ((n - 1 - i) / this.rate) * 1000);
        this.level = s;
        this.since = 0;
      }
    }
    return out;
  }

  private interval(len: number, out: LtcFrame[], at: number) {
    const T = this.T;
    if (len > 1.6 * T || len < 0.3 * T) {
      // Lost: take it as a whole bit if it could be one (24–30 frames a second).
      this.halfLen = 0;
      if (len >= this.rate / 2700 && len <= this.rate / 1800) this.T = len;
      return;
    }
    if (len > 0.75 * T) {
      this.halfLen = 0;
      this.T = 0.97 * T + 0.03 * len;
      this.bit(0, out, at);
    } else if (this.halfLen) {
      this.T = 0.97 * T + 0.03 * (this.halfLen + len);
      this.halfLen = 0;
      this.bit(1, out, at);
    } else this.halfLen = len;
  }

  private bit(b: number, out: LtcFrame[], at: number) {
    const bits = this.bits;
    bits.push(b);
    if (bits.length > 80) bits.shift();
    if (bits.length < 80) return;
    for (let k = 0; k < 16; k++) if (bits[64 + k] !== SYNC[k]) return;
    const v = (from: number, n: number) => {
      let r = 0;
      for (let k = 0; k < n; k++) r |= bits[from + k] << k;
      return r;
    };
    const f = v(0, 4) + 10 * v(8, 2), s = v(16, 4) + 10 * v(24, 3), m = v(32, 4) + 10 * v(40, 3), h = v(48, 4) + 10 * v(56, 2);
    const df = bits[10] === 1;
    if (f > 29 || s > 59 || m > 59 || h > 23) return;
    const measured = this.rate / (80 * this.T);
    const fps = df ? 30000 / 1001 : [24, 25, 30].reduce((a, c) => (Math.abs(c - measured) < Math.abs(a - measured) ? c : a), 25);
    out.push({ h, m, s, f, df, fps, at });
  }
}

/** Position (seconds) at the end of a decoded frame: the start of the next one. */
export function ltcSeconds(fr: LtcFrame): number {
  return (toFrames(fr.h, fr.m, fr.s, fr.f, fr.fps, fr.df) + 1) / fr.fps;
}

/**
 * Listens to a sound input (by name; '' = the default) and calls `report` with the timecode it
 * carries (position in seconds at a performance.now() time), a few times a second.
 */
/** An audio worklet that passes the input on in blocks of 1024 samples. */
const TAP = `class OexTap extends AudioWorkletProcessor {
  constructor() { super(); this.buf = new Float32Array(1024); this.n = 0; }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) for (let i = 0; i < ch.length; i++) {
      this.buf[this.n++] = ch[i];
      if (this.n === 1024) { this.port.postMessage(this.buf, [this.buf.buffer]); this.buf = new Float32Array(1024); this.n = 0; }
    }
    return true;
  }
}
registerProcessor('oex-tap', OexTap);`;

export class LtcReader {
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private node: AudioNode | null = null;
  private lastReport = 0;
  stopped = false;
  error = '';

  constructor(private input: string, private report: (tc: number, atPerf: number, fps: number, df: boolean) => void) {
    this.start().catch((e) => (this.error = String(e?.message ?? e)));
  }

  private async start() {
    const md = navigator.mediaDevices;
    if (!md?.getUserMedia) throw new Error('this page cannot use sound inputs');
    let deviceId: string | undefined;
    if (this.input) {
      const list = await md.enumerateDevices();
      deviceId = list.find((d) => d.kind === 'audioinput' && d.label === this.input)?.deviceId;
    }
    const constraints: MediaTrackConstraints = { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 };
    if (deviceId) constraints.deviceId = { exact: deviceId };
    const stream = await md.getUserMedia({ audio: constraints });
    if (this.stopped) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }
    const ctx = new AudioContext();
    const src = ctx.createMediaStreamSource(stream);
    const dec = new LtcDecoder(ctx.sampleRate);
    const take = (block: Float32Array) => {
      const frames = dec.push(block, performance.now());
      const last = frames[frames.length - 1];
      if (!last) return;
      const now = performance.now();
      if (now - this.lastReport < 150) return;
      this.lastReport = now;
      this.report(ltcSeconds(last), last.at, last.fps, last.df);
    };
    let node: AudioNode;
    if (ctx.audioWorklet) {
      const url = URL.createObjectURL(new Blob([TAP], { type: 'application/javascript' }));
      await ctx.audioWorklet.addModule(url);
      URL.revokeObjectURL(url);
      const w = new AudioWorkletNode(ctx, 'oex-tap', { numberOfInputs: 1, numberOfOutputs: 0, channelCount: 1 });
      w.port.onmessage = (e) => take(e.data as Float32Array);
      src.connect(w);
      node = w;
    } else {
      // Older web views: a script processor (it runs only while connected to the output).
      const sp = ctx.createScriptProcessor(1024, 1, 1);
      sp.onaudioprocess = (e) => take(e.inputBuffer.getChannelData(0));
      src.connect(sp);
      sp.connect(ctx.destination);
      node = sp;
    }
    // Pages that have not been clicked yet may start with sound paused.
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
      const kick = () => ctx.resume().catch(() => {});
      window.addEventListener('pointerdown', kick, { once: true });
      window.addEventListener('keydown', kick, { once: true });
    }
    this.ctx = ctx;
    this.stream = stream;
    this.node = node;
  }

  stop() {
    this.stopped = true;
    this.node?.disconnect();
    this.stream?.getTracks().forEach((t) => t.stop());
    this.ctx?.close().catch(() => {});
  }
}
