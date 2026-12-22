// Audio CHOPs: sound flows between them as a Web Audio graph (each passes its sound on as `audio`)
// while their channels give levels, positions and spectra for the rest of the network. Sources
// (Audio File In, Audio Play, Audio Oscillator, Audio Device In), processors (Filter, EQ, Dynamics,
// Delay, Reverb, Mix, Spectrum) and Audio Device Out, which plays it (on the main window only).

import { defineOp, P, type CookCtx, type CookResult, type Channels } from './types';
import type { OpState } from './runtime';

let ac: AudioContext | null = null;

/** The page's sound context (resumed when a browser allows it). */
export function audioContext(): AudioContext | null {
  if (typeof AudioContext === 'undefined') return null;
  ac ??= new AudioContext({ latencyHint: 'interactive' });
  if (ac.state === 'suspended') ac.resume().catch(() => {});
  return ac;
}

const num = (v: unknown, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);
const one = (names: string[], vals: number[]): Channels => ({ names, values: vals.map((v) => Float32Array.of(v)) });
const silent = (extra: string[] = []): CookResult => ({ chans: one(['level', ...extra], [0, ...extra.map(() => 0)]) });

/** Keeps `to` fed from `from`, changing the wire when the input changes. */
function feed(st: OpState, key: string, from: AudioNode | null | undefined, to: AudioNode) {
  const prev = st.data[key] as AudioNode | undefined;
  if (prev === (from ?? undefined)) return;
  if (prev) try { prev.disconnect(to); } catch { /* already gone */ }
  if (from) from.connect(to);
  st.data[key] = from ?? undefined;
}

/** Loudness (RMS, 0–1) of what passes through an analyser. */
function level(st: OpState, a: AnalyserNode): number {
  const buf = (st.data.lvl ??= new Float32Array(a.fftSize)) as Float32Array<ArrayBuffer>;
  a.getFloatTimeDomainData(buf);
  let s = 0;
  for (let i = 0; i < buf.length; i++) s += buf[i] * buf[i];
  return Math.sqrt(s / buf.length);
}

/** An operator's output junction with a level meter. */
function outlet(st: OpState, c: AudioContext): { out: GainNode; meter: AnalyserNode } {
  if (!st.data.out) {
    st.data.out = c.createGain();
    st.data.meter = c.createAnalyser();
    st.data.meter.fftSize = 512;
    st.data.out.connect(st.data.meter);
  }
  return { out: st.data.out, meter: st.data.meter };
}

function disposeAudio(st: OpState) {
  for (const k of ['out', 'meter', 'src', 'node', 'node2', 'fb', 'wet', 'dry', 'pan', 'inGain']) {
    try { (st.data[k] as AudioNode | undefined)?.disconnect(); } catch { /* ignore */ }
  }
  const el = st.data.el as HTMLAudioElement | undefined;
  if (el) { el.pause(); el.src = ''; }
  (st.data.stream as MediaStream | undefined)?.getTracks().forEach((t) => t.stop());
}

const assetUrl = (ctx: CookCtx, key: string) => {
  const id = String(ctx.p[key] ?? '');
  return id ? ctx.rt.live.host.assets?.url(id) ?? '' : '';
};

// ---------------------------------------------------------------- sources

defineOp({
  type: 'audiofilein', family: 'CHOP', label: 'Audio File In', group: 'Audio', inputs: [0, 0],
  help: 'Plays a sound file of the exhibit into the audio chain (to Audio Device Out): play, loop, speed, cue; its channels are the level, position and length.',
  params: [P.asset('file', 'Sound', 'audio'), P.b('play', 'Play', true), P.b('loop', 'Loop', true), P.f('speed', 'Speed', 1, 0.1, 4), P.f('volume', 'Volume', 1, 0, 4), P.pulse('cue', 'Back to the start')],
  cook(ctx) {
    const c = audioContext();
    if (!c) return silent(['position', 'length', 'playing']);
    const st = ctx.state;
    const url = assetUrl(ctx, 'file');
    if (st.data.url !== url) {
      st.data.url = url;
      let el = st.data.el as HTMLAudioElement | undefined;
      if (!el) {
        el = st.data.el = new Audio();
        el.crossOrigin = 'anonymous';
        st.data.src = c.createMediaElementSource(el);
      }
      el.src = url;
    }
    const el = st.data.el as HTMLAudioElement | undefined;
    const { out, meter } = outlet(st, c);
    if (el) {
      feed(st, 'wire', st.data.src, out);
      el.loop = !!ctx.p.loop;
      el.playbackRate = num(ctx.p.speed, 1);
      out.gain.value = num(ctx.p.volume, 1);
      if (ctx.p.cue) el.currentTime = 0;
      if (ctx.p.play && el.paused && url && (!el.ended || el.loop)) el.play().catch(() => {});
      if (!ctx.p.play && !el.paused) el.pause();
    }
    return { audio: out, chans: one(['level', 'position', 'length', 'playing'], [level(st, meter), el?.currentTime ?? 0, Number.isFinite(el?.duration) ? el!.duration : 0, el && !el.paused ? 1 : 0]) };
  },
  dispose: disposeAudio,
});

defineOp({
  type: 'audioplay', family: 'CHOP', label: 'Audio Play', group: 'Audio', inputs: [0, 1],
  help: 'Plays a short sound each time it is triggered (Play pulsed, or its input channel going on), several at once if they overlap.',
  params: [P.asset('file', 'Sound', 'audio'), P.pulse('play', 'Play'), P.f('volume', 'Volume', 1, 0, 4), P.f('pitch', 'Speed', 1, 0.1, 4), P.i('voices', 'At most at once', 8, 1, 64)],
  cook(ctx) {
    const c = audioContext();
    if (!c) return silent(['voices']);
    const st = ctx.state;
    const url = assetUrl(ctx, 'file');
    if (st.data.url !== url) {
      st.data.url = url;
      st.data.buf = null;
      if (url) fetch(url).then((r) => r.arrayBuffer()).then((b) => c.decodeAudioData(b)).then((b) => (st.data.buf = b)).catch((e) => (st.error = String(e)));
    }
    const { out, meter } = outlet(st, c);
    out.gain.value = num(ctx.p.volume, 1);
    const inp = ctx.inputs[0]?.chans?.values[0]?.[0] ?? 0;
    const trig = !!ctx.p.play || (inp > 0.5 && !(st.data.last > 0.5));
    st.data.last = inp;
    const voices = (st.data.voices ??= []) as AudioBufferSourceNode[];
    if (trig && st.data.buf) {
      while (voices.length >= Math.max(1, num(ctx.p.voices, 8))) { try { voices.shift()!.stop(); } catch { /* done */ } }
      const s = c.createBufferSource();
      s.buffer = st.data.buf;
      s.playbackRate.value = num(ctx.p.pitch, 1);
      s.connect(out);
      s.onended = () => { const i = voices.indexOf(s); if (i >= 0) voices.splice(i, 1); s.disconnect(); };
      s.start();
      voices.push(s);
    }
    return { audio: out, chans: one(['level', 'voices'], [level(st, meter), voices.length]) };
  },
  dispose: disposeAudio,
});

defineOp({
  type: 'audiooscillator', family: 'CHOP', label: 'Audio Oscillator', group: 'Audio', inputs: [0, 0],
  help: 'A tone or noise: sine, square, sawtooth, triangle, white or pink noise at a frequency and level.',
  params: [P.m('wave', 'Wave', [['sine', 'Sine'], ['square', 'Square'], ['sawtooth', 'Sawtooth'], ['triangle', 'Triangle'], ['white', 'White noise'], ['pink', 'Pink noise']]), P.f('freq', 'Frequency (Hz)', 440, 1, 20000), P.f('amp', 'Level', 0.2, 0, 1), P.b('play', 'Play', true)],
  cook(ctx) {
    const c = audioContext();
    if (!c) return silent();
    const st = ctx.state;
    const { out, meter } = outlet(st, c);
    const wave = String(ctx.p.wave);
    const noise = wave === 'white' || wave === 'pink';
    if (st.data.wave !== wave) {
      st.data.wave = wave;
      try { (st.data.node as AudioScheduledSourceNode | undefined)?.stop(); } catch { /* ignore */ }
      (st.data.node as AudioNode | undefined)?.disconnect();
      if (noise) {
        const len = c.sampleRate * 2, b = c.createBuffer(1, len, c.sampleRate), d = b.getChannelData(0);
        let b0 = 0, b1 = 0, b2 = 0;
        for (let i = 0; i < len; i++) {
          const w = Math.random() * 2 - 1;
          if (wave === 'pink') { b0 = 0.99765 * b0 + w * 0.099046; b1 = 0.963 * b1 + w * 0.2965164; b2 = 0.57 * b2 + w * 1.0526913; d[i] = (b0 + b1 + b2 + w * 0.1848) * 0.2; } else d[i] = w;
        }
        const s = c.createBufferSource();
        s.buffer = b;
        s.loop = true;
        s.start();
        st.data.node = s;
      } else {
        const o = c.createOscillator();
        o.type = wave as OscillatorType;
        o.start();
        st.data.node = o;
      }
      (st.data.node as AudioNode).connect(out);
    }
    if (!noise) (st.data.node as OscillatorNode).frequency.setTargetAtTime(num(ctx.p.freq, 440), c.currentTime, 0.01);
    out.gain.setTargetAtTime(ctx.p.play ? num(ctx.p.amp, 0.2) : 0, c.currentTime, 0.01);
    return { audio: out, chans: one(['level'], [level(st, meter)]) };
  },
  dispose(st) {
    try { (st.data.node as AudioScheduledSourceNode | undefined)?.stop(); } catch { /* ignore */ }
    disposeAudio(st);
  },
});

defineOp({
  type: 'audiodevicein', family: 'CHOP', label: 'Audio Device In', group: 'Audio', inputs: [0, 0],
  help: 'This computer\'s microphone or line input into the audio chain (Audio In gives its levels without the sound).',
  params: [P.f('gain', 'Gain', 1, 0, 10), P.b('active', 'On', true)],
  cook(ctx) {
    const c = audioContext();
    if (!c) return silent();
    const st = ctx.state;
    const { out, meter } = outlet(st, c);
    if (ctx.p.active && !st.data.asked && navigator.mediaDevices?.getUserMedia) {
      st.data.asked = true;
      navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } }).then((s) => {
        st.data.stream = s;
        st.data.src = c.createMediaStreamSource(s);
        st.data.src.connect(out);
      }).catch((e) => (st.error = `No microphone: ${e.message ?? e}`));
    }
    out.gain.value = ctx.p.active ? num(ctx.p.gain, 1) : 0;
    return { audio: out, chans: one(['level'], [level(st, meter)]) };
  },
  dispose: disposeAudio,
});

// ---------------------------------------------------------------- processors

/** A processor: its input feeds `node`, which feeds the outlet. */
function processor(ctx: CookCtx, make: (c: AudioContext) => AudioNode, update: (node: any, c: AudioContext) => void, extra?: (node: any) => [string[], number[]]): CookResult {
  const c = audioContext();
  if (!c) return silent();
  const st = ctx.state;
  const { out, meter } = outlet(st, c);
  if (!st.data.node) {
    st.data.node = make(c);
    st.data.node.connect(out);
  }
  feed(st, 'wire', ctx.inputs[0]?.audio, st.data.node);
  update(st.data.node, c);
  const [n, v] = extra ? extra(st.data.node) : [[], []];
  return { audio: out, chans: one(['level', ...n], [level(st, meter), ...v]) };
}

defineOp({
  type: 'audiofilter', family: 'CHOP', label: 'Audio Filter', group: 'Audio', inputs: [1, 1], help: 'Low pass, high pass, band pass, notch, peak or shelf filter on the sound.',
  params: [P.m('kind', 'Filter', [['lowpass', 'Low pass'], ['highpass', 'High pass'], ['bandpass', 'Band pass'], ['notch', 'Notch'], ['peaking', 'Peak'], ['lowshelf', 'Low shelf'], ['highshelf', 'High shelf'], ['allpass', 'All pass']]),
    P.f('freq', 'Frequency (Hz)', 1000, 10, 20000), P.f('q', 'Resonance (Q)', 0.7, 0.01, 30), P.f('gain', 'Gain (dB, peak and shelves)', 0, -40, 40)],
  cook: (ctx) => processor(ctx, (c) => c.createBiquadFilter(), (f: BiquadFilterNode, c) => {
    f.type = String(ctx.p.kind) as BiquadFilterType;
    f.frequency.setTargetAtTime(num(ctx.p.freq, 1000), c.currentTime, 0.01);
    f.Q.value = num(ctx.p.q, 0.7);
    f.gain.value = num(ctx.p.gain);
  }),
  dispose: disposeAudio,
});

defineOp({
  type: 'audioeq', family: 'CHOP', label: 'Audio EQ', group: 'Audio', inputs: [1, 1], help: 'Three-band equaliser: bass, middle and treble (dB), with movable band frequencies.',
  params: [P.f('low', 'Bass (dB)', 0, -24, 24), P.f('mid', 'Middle (dB)', 0, -24, 24), P.f('high', 'Treble (dB)', 0, -24, 24), P.f('lowf', 'Bass below (Hz)', 200, 20, 2000), P.f('midf', 'Middle at (Hz)', 1000, 100, 10000), P.f('highf', 'Treble above (Hz)', 5000, 1000, 20000)],
  cook: (ctx) => processor(ctx, (c) => {
    const lo = c.createBiquadFilter(), mid = c.createBiquadFilter(), hi = c.createBiquadFilter();
    lo.type = 'lowshelf'; mid.type = 'peaking'; hi.type = 'highshelf';
    lo.connect(mid); mid.connect(hi);
    // The chain looks like one node: input into `lo`, output from `hi`.
    const g = c.createGain();
    g.connect(lo);
    (g as any).bands = [lo, mid, hi];
    (g as any).connect = (dest: AudioNode) => hi.connect(dest);
    return g;
  }, (g: any) => {
    const [lo, mid, hi] = g.bands as BiquadFilterNode[];
    lo.gain.value = num(ctx.p.low); mid.gain.value = num(ctx.p.mid); hi.gain.value = num(ctx.p.high);
    lo.frequency.value = num(ctx.p.lowf, 200); mid.frequency.value = num(ctx.p.midf, 1000); hi.frequency.value = num(ctx.p.highf, 5000);
  }),
  dispose: disposeAudio,
});

defineOp({
  type: 'audiodynamics', family: 'CHOP', label: 'Audio Dynamics', group: 'Audio', inputs: [1, 1], help: 'Compressor and limiter: evens out loud and quiet parts. Its channel "reduction" is how much it turns down (dB).',
  params: [P.f('threshold', 'Threshold (dB)', -24, -100, 0), P.f('ratio', 'Ratio', 4, 1, 20), P.f('knee', 'Knee (dB)', 12, 0, 40), P.f('attack', 'Attack (s)', 0.003, 0, 1), P.f('release', 'Release (s)', 0.25, 0, 1), P.f('makeup', 'Make-up gain', 1, 0, 8)],
  cook: (ctx) => {
    const r = processor(ctx, (c) => c.createDynamicsCompressor(), (d: DynamicsCompressorNode) => {
      d.threshold.value = num(ctx.p.threshold, -24); d.ratio.value = num(ctx.p.ratio, 4); d.knee.value = num(ctx.p.knee, 12);
      d.attack.value = num(ctx.p.attack, 0.003); d.release.value = num(ctx.p.release, 0.25);
    }, (d: DynamicsCompressorNode) => [['reduction'], [d.reduction]]);
    if (ctx.state.data.out) (ctx.state.data.out as GainNode).gain.value = num(ctx.p.makeup, 1);
    return r;
  },
  dispose: disposeAudio,
});

defineOp({
  type: 'audiodelay', family: 'CHOP', label: 'Audio Delay', group: 'Audio', inputs: [1, 1], help: 'Echo: the sound again after a delay, fed back for repeats, mixed with the original.',
  params: [P.f('time', 'Delay (s)', 0.3, 0, 5), P.f('feedback', 'Repeats (feedback)', 0.4, 0, 0.95), P.f('mix', 'Echo level', 0.4, 0, 1)],
  cook: (ctx) => processor(ctx, (c) => {
    const inp = c.createGain(), d = c.createDelay(5), fb = c.createGain(), wet = c.createGain(), dry = c.createGain(), sum = c.createGain();
    inp.connect(dry); inp.connect(d); d.connect(fb); fb.connect(d); d.connect(wet); dry.connect(sum); wet.connect(sum);
    Object.assign(inp, { parts: { d, fb, wet, dry } });
    (inp as any).connect = (dest: AudioNode) => sum.connect(dest);
    return inp;
  }, (inp: any, c) => {
    const { d, fb, wet, dry } = inp.parts;
    d.delayTime.setTargetAtTime(num(ctx.p.time, 0.3), c.currentTime, 0.02);
    fb.gain.value = num(ctx.p.feedback, 0.4);
    wet.gain.value = num(ctx.p.mix, 0.4);
    dry.gain.value = 1 - num(ctx.p.mix, 0.4) * 0.5;
  }),
  dispose: disposeAudio,
});

/** A reverb impulse: decaying noise, `secs` long. */
function impulse(c: AudioContext, secs: number, decay: number): AudioBuffer {
  const n = Math.max(1, Math.floor(c.sampleRate * secs)), b = c.createBuffer(2, n, c.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = b.getChannelData(ch);
    for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / n, decay);
  }
  return b;
}

defineOp({
  type: 'audioreverb', family: 'CHOP', label: 'Audio Reverb', group: 'Audio', inputs: [1, 1], help: 'Room sound: a reverb of a chosen length, mixed with the original.',
  params: [P.f('size', 'Length (s)', 2, 0.1, 10), P.f('decay', 'Decay', 3, 0.5, 10), P.f('mix', 'Reverb level', 0.35, 0, 1)],
  cook: (ctx) => processor(ctx, (c) => {
    const inp = c.createGain(), conv = c.createConvolver(), wet = c.createGain(), dry = c.createGain(), sum = c.createGain();
    inp.connect(conv); conv.connect(wet); inp.connect(dry); wet.connect(sum); dry.connect(sum);
    Object.assign(inp, { parts: { conv, wet, dry } });
    (inp as any).connect = (dest: AudioNode) => sum.connect(dest);
    return inp;
  }, (inp: any, c) => {
    const { conv, wet, dry } = inp.parts;
    const key = `${num(ctx.p.size, 2)}:${num(ctx.p.decay, 3)}`;
    if (inp.key !== key) { inp.key = key; conv.buffer = impulse(c, num(ctx.p.size, 2), num(ctx.p.decay, 3)); }
    wet.gain.value = num(ctx.p.mix, 0.35);
    dry.gain.value = 1 - num(ctx.p.mix, 0.35) * 0.5;
  }),
  dispose: disposeAudio,
});

defineOp({
  type: 'audiomix', family: 'CHOP', label: 'Audio Mix', group: 'Audio', inputs: [1, 4], help: 'Mixes up to four sounds, each with its own level.',
  params: [P.f('g1', 'Level 1', 1, 0, 4), P.f('g2', 'Level 2', 1, 0, 4), P.f('g3', 'Level 3', 1, 0, 4), P.f('g4', 'Level 4', 1, 0, 4), P.f('master', 'Master', 1, 0, 4)],
  cook(ctx) {
    const c = audioContext();
    if (!c) return silent();
    const st = ctx.state;
    const { out, meter } = outlet(st, c);
    const gains = (st.data.gains ??= [0, 1, 2, 3].map(() => { const g = c.createGain(); g.connect(out); return g; })) as GainNode[];
    gains.forEach((g, i) => { feed(st, `wire${i}`, ctx.inputs[i]?.audio, g); g.gain.value = num(ctx.p[`g${i + 1}`], 1); });
    out.gain.value = num(ctx.p.master, 1);
    return { audio: out, chans: one(['level'], [level(st, meter)]) };
  },
  dispose: disposeAudio,
});

defineOp({
  type: 'audiospectrum', family: 'CHOP', label: 'Audio Spectrum', group: 'Audio', inputs: [1, 1],
  help: 'The sound\'s spectrum as an array (low to high, 0–1) and its level, bass, mid and high bands; the sound passes through unchanged.',
  params: [P.i('bins', 'Bands in the spectrum', 64, 8, 1024), P.b('log', 'Bands spaced like hearing (logarithmic)', true), P.f('smooth', 'Smoothing', 0.7, 0, 0.99), P.f('gain', 'Gain', 1, 0, 20)],
  cook(ctx) {
    const c = audioContext();
    const n = Math.max(8, Math.round(num(ctx.p.bins, 64)));
    if (!c) return { chans: { names: ['level', 'bass', 'mid', 'high', 'spectrum'], values: [0, 0, 0, 0].map(() => Float32Array.of(0)).concat([new Float32Array(n)]) } };
    const st = ctx.state;
    const { out, meter } = outlet(st, c);
    st.data.fft ??= (() => { const a = c.createAnalyser(); a.fftSize = 4096; out.connect(a); return a; })();
    const a = st.data.fft as AnalyserNode;
    a.smoothingTimeConstant = num(ctx.p.smooth, 0.7);
    feed(st, 'wire', ctx.inputs[0]?.audio, out);
    const db = (st.data.db ??= new Float32Array(a.frequencyBinCount)) as Float32Array<ArrayBuffer>;
    a.getFloatFrequencyData(db);
    const g = num(ctx.p.gain, 1), nyq = c.sampleRate / 2, bins = a.frequencyBinCount;
    const mag = (i: number) => Math.min(1, Math.max(0, (db[i] + 100) / 70)) * g;
    const spec = new Float32Array(n);
    for (let k = 0; k < n; k++) {
      const f0 = ctx.p.log ? 20 * Math.pow(nyq / 20, k / n) : (k / n) * nyq, f1 = ctx.p.log ? 20 * Math.pow(nyq / 20, (k + 1) / n) : ((k + 1) / n) * nyq;
      const i0 = Math.floor((f0 / nyq) * bins), i1 = Math.max(i0 + 1, Math.ceil((f1 / nyq) * bins));
      let s = 0;
      for (let i = i0; i < Math.min(bins, i1); i++) s = Math.max(s, mag(i));
      spec[k] = s;
    }
    const band = (lo: number, hi: number) => { let s = 0, m = 0; for (let i = Math.floor((lo / nyq) * bins); i < Math.min(bins, Math.ceil((hi / nyq) * bins)); i++) { s += mag(i); m++; } return m ? s / m : 0; };
    return { audio: out, chans: { names: ['level', 'bass', 'mid', 'high', 'spectrum'], values: [Float32Array.of(level(st, meter) * g), Float32Array.of(band(20, 250)), Float32Array.of(band(250, 4000)), Float32Array.of(band(4000, 16000)), spec] } };
  },
  dispose: disposeAudio,
});

// ---------------------------------------------------------------- out

defineOp({
  type: 'audiodeviceout', family: 'CHOP', label: 'Audio Device Out', group: 'Audio', inputs: [1, 1], always: true,
  help: 'Plays its sound on this computer\'s speakers (from the main window only, so several windows do not double it), with volume and left–right pan.',
  params: [P.f('volume', 'Volume', 1, 0, 4), P.f('pan', 'Pan (−1 left, 1 right)', 0, -1, 1), P.b('mute', 'Mute', false)],
  cook(ctx) {
    const c = audioContext();
    if (!c) return silent();
    const st = ctx.state;
    const { out, meter } = outlet(st, c);
    if (!st.data.pan) {
      st.data.pan = c.createStereoPanner();
      out.connect(st.data.pan);
      st.data.pan.connect(c.destination);
    }
    feed(st, 'wire', ctx.inputs[0]?.audio, out);
    const on = !ctx.p.mute && ctx.rt.bridge.primary;
    out.gain.setTargetAtTime(on ? num(ctx.p.volume, 1) : 0, c.currentTime, 0.02);
    (st.data.pan as StereoPannerNode).pan.value = num(ctx.p.pan);
    return { chans: one(['level', 'running'], [level(st, meter), c.state === 'running' ? 1 : 0]) };
  },
  dispose: disposeAudio,
});
