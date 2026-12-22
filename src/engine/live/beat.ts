// Beats in sound: an onset strength signal from the microphone or line input (energy rises in
// three bands), then the tempo from its autocorrelation (preferring tempos near 120 BPM, as
// listeners do) and the beat phase from a comb over the recent onsets. Pure, so it is tested with
// made-up drum tracks.

/** Onset strength per hop of raw samples: rises of log energy in low, mid and high bands. */
export class OnsetDetector {
  readonly fps: number;
  private lp1 = 0;
  private lp2 = 0;
  private a1: number;
  private a2: number;
  private e = [0, 0, 0];
  private prev = [-1, -1, -1];
  private n = 0;

  constructor(readonly sampleRate: number, readonly hop = 512) {
    this.fps = sampleRate / hop;
    this.a1 = 1 - Math.exp((-2 * Math.PI * 150) / sampleRate);
    this.a2 = 1 - Math.exp((-2 * Math.PI * 2000) / sampleRate);
  }

  /** Feeds samples; returns the onset strengths of the hops completed. */
  push(samples: ArrayLike<number>): number[] {
    const out: number[] = [];
    for (let i = 0; i < samples.length; i++) {
      const x = samples[i];
      this.lp1 += this.a1 * (x - this.lp1);
      this.lp2 += this.a2 * (x - this.lp2);
      const low = this.lp1, mid = this.lp2 - this.lp1, high = x - this.lp2;
      this.e[0] += low * low;
      this.e[1] += mid * mid;
      this.e[2] += high * high;
      if (++this.n === this.hop) {
        let o = 0;
        const w = [1, 0.6, 0.3];
        for (let b = 0; b < 3; b++) {
          // Compressed energy: rises out of near-silence (hi-hats over a quiet band) count less
          // than the kick drum, which is what listeners tap to.
          const l = Math.log(1 + 100 * (this.e[b] / this.hop));
          if (this.prev[b] !== -1) o += w[b] * Math.max(0, l - this.prev[b]);
          this.prev[b] = l;
          this.e[b] = 0;
        }
        this.n = 0;
        out.push(o);
      }
    }
    return out;
  }
}

export interface BeatEstimate {
  bpm: number;
  /** Frames from the last beat to the newest frame. */
  since: number;
  /** How clearly the tempo stands out (0–1). */
  confidence: number;
}

/** Tempo and phase from the last seconds of onset strength. */
export class BeatTracker {
  private buf: Float32Array;
  private count = 0;

  constructor(readonly fps: number, readonly seconds = 8, readonly minBpm = 60, readonly maxBpm = 200) {
    this.buf = new Float32Array(Math.round(fps * seconds));
  }

  add(v: number) {
    this.buf[this.count % this.buf.length] = v;
    this.count++;
  }

  get frames(): number {
    return this.count;
  }

  /** The onset signal, oldest first, with its moving average taken out and floored at 0. */
  private signal(): Float32Array {
    const n = Math.min(this.count, this.buf.length);
    const o = new Float32Array(n);
    for (let i = 0; i < n; i++) o[i] = this.buf[(this.count - n + i) % this.buf.length];
    const w = Math.max(1, Math.round(this.fps * 0.25));
    const out = new Float32Array(n);
    let sum = 0;
    for (let i = 0; i < n; i++) {
      sum += o[i];
      if (i >= w) sum -= o[i - w];
      const mean = sum / Math.min(i + 1, w);
      out[i] = Math.max(0, o[i] - mean);
    }
    // Spread each onset over three frames, so periods between whole frames still line up.
    const sm = new Float32Array(n);
    for (let i = 0; i < n; i++) sm[i] = 0.5 * out[i] + 0.25 * (out[i - 1] ?? 0) + 0.25 * (out[i + 1] ?? 0);
    return sm;
  }

  estimate(): BeatEstimate | null {
    const o = this.signal();
    const n = o.length;
    if (n < this.fps * 4) return null;
    const lmin = Math.floor((60 * this.fps) / this.maxBpm);
    const lmax = Math.min(Math.ceil((60 * this.fps) / this.minBpm), Math.floor(n / 3));
    let mean = 0;
    for (let i = 0; i < n; i++) mean += o[i];
    mean /= n;
    const z = o.map((v) => v - mean);
    const ac = (l: number) => {
      let s = 0;
      for (let i = l; i < n; i++) s += z[i] * z[i - l];
      return s / (n - l);
    };
    const r0 = ac(0);
    if (r0 <= 0) return null;
    const r: number[] = [];
    for (let l = Math.max(0, lmin - 1); l <= lmax + 1 && l < n; l++) r[l] = ac(l) / r0;
    // Listeners prefer tempos near 120 BPM (Ellis 2007): a log-Gaussian over the period.
    const l0 = (60 * this.fps) / 120;
    const score: number[] = [];
    let best = -1, bestL = 0;
    for (let l = lmin; l <= lmax; l++) {
      const w = Math.exp(-0.5 * Math.pow(Math.log2(l / l0) / 0.9, 2));
      const sc = w * r[l];
      score[l] = sc;
      if (sc > best) {
        best = sc;
        bestL = l;
      }
    }
    if (best <= 0) return null;
    // Half the period nearly as regular (kicks on every beat, not hi-hats between them): the
    // music is twice as fast as the preference for 120 BPM made it look.
    const half = Math.round(bestL / 2);
    if (half >= lmin && (r[half] ?? ac(half) / r0) > 0.7 * r[bestL]) {
      let h = half;
      for (const k of [half - 1, half + 1]) if (k >= lmin && (r[k] ?? -1) > (r[h] ?? -1)) h = k;
      bestL = h;
      best = score[h] ?? r[h];
    }
    // Parabolic refinement of the period.
    const y0 = score[bestL - 1] ?? best, y2 = score[bestL + 1] ?? best;
    const den = y0 - 2 * best + y2;
    const period = den < 0 ? bestL + (0.5 * (y0 - y2)) / den : bestL;
    // A clear repeat stands well above what noise gives (about 0.1 of the signal's energy).
    const confidence = Math.max(0, Math.min(1, (r[bestL] - 0.12) / 0.35));
    // Phase: the offset whose comb through the recent onsets is strongest (recent beats count more).
    const at = (x: number) => {
      const i = Math.floor(x), f = x - i;
      if (i < 0 || i + 1 >= n) return i >= 0 && i < n ? o[i] : 0;
      return o[i] * (1 - f) + o[i + 1] * f;
    };
    let bestPhase = 0, bestPs = -1;
    const steps = Math.max(8, Math.ceil(period));
    for (let k = 0; k < steps; k++) {
      const ph = (k * period) / steps;
      let s = 0, wt = 1;
      for (let x = n - 1 - ph; x >= 0; x -= period) {
        // Onsets spread a frame or two: take the strongest nearby.
        s += wt * Math.max(at(x), at(x - 1), at(x + 1));
        wt *= 0.92;
      }
      if (s > bestPs) {
        bestPs = s;
        bestPhase = ph;
      }
    }
    return { bpm: (60 * this.fps) / period, since: bestPhase, confidence };
  }
}
