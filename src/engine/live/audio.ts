// Audio input for audio-reactive visuals: the microphone or line input of this computer, analysed
// into a level, three bands and a 128-bin spectrum texture. Opened only when something uses it.

import * as THREE from 'three';
import type { AudioBands } from './timing';

export class AudioInput {
  bands: AudioBands = { level: 0, bass: 0, mid: 0, high: 0 };
  spectrum: THREE.DataTexture;
  error = '';
  private data = new Float32Array(128);
  private bins: Uint8Array<ArrayBuffer> | null = null;
  private analyser: AnalyserNode | null = null;
  /** Imported shaders read sound as textures: 512 spectrum bins, 512 waveform samples, and both in Shadertoy's 512×2 layout. */
  private fft512 = new Float32Array(512);
  private wave512 = new Float32Array(512);
  private toy = new Float32Array(1024);
  private time: Uint8Array<ArrayBuffer> | null = null;
  private shaderTex: { wave: THREE.DataTexture; fft: THREE.DataTexture; toy: THREE.DataTexture } | null = null;
  private shaderUse = 0;
  private starting = false;
  private lastUse = 0;
  private lastFrame = -1;
  private ctx: AudioContext | null = null;
  private src: MediaStreamAudioSourceNode | null = null;
  private proc: AudioNode | null = null;
  private connecting = false;
  private listeners = new Set<(samples: Float32Array, rate: number, at: number) => void>();

  constructor() {
    this.spectrum = new THREE.DataTexture(this.data, 128, 1, THREE.RedFormat, THREE.FloatType);
    this.spectrum.minFilter = THREE.LinearFilter;
    this.spectrum.magFilter = THREE.LinearFilter;
    this.spectrum.needsUpdate = true;
  }

  /** Call when something needs audio this frame; analysis runs once per frame. */
  use(frame: number): AudioBands {
    this.lastUse = performance.now();
    if (!this.analyser && !this.starting && !this.error) this.start();
    if (frame !== this.lastFrame) {
      this.lastFrame = frame;
      this.analyse();
    }
    return this.bands;
  }

  /** Sound textures for imported shaders (filled once per frame while something uses them). */
  shaderTextures(frame: number): { wave: THREE.Texture; fft: THREE.Texture; toy: THREE.Texture } {
    if (!this.shaderTex) {
      const mk = (d: Float32Array, w: number, h: number) => {
        const t = new THREE.DataTexture(d, w, h, THREE.RedFormat, THREE.FloatType);
        t.minFilter = THREE.LinearFilter;
        t.magFilter = THREE.LinearFilter;
        t.needsUpdate = true;
        return t;
      };
      this.shaderTex = { wave: mk(this.wave512, 512, 1), fft: mk(this.fft512, 512, 1), toy: mk(this.toy, 512, 2) };
    }
    this.shaderUse = performance.now();
    this.use(frame);
    return this.shaderTex;
  }

  get active(): boolean {
    return !!this.analyser && (performance.now() - this.lastUse < 2000 || this.listeners.size > 0);
  }

  /**
   * Raw samples of the input as they arrive (for finding beats): `at` is performance.now() of the
   * end of the block. Returns a function that stops listening.
   */
  listen(fn: (samples: Float32Array, rate: number, at: number) => void): () => void {
    this.listeners.add(fn);
    if (!this.analyser && !this.starting && !this.error) this.start();
    else this.connectProc();
    return () => {
      this.listeners.delete(fn);
      if (!this.listeners.size && this.proc) {
        this.proc.disconnect();
        this.src?.disconnect(this.proc);
        this.proc = null;
      }
    };
  }

  private connectProc() {
    if (this.proc || this.connecting || !this.ctx || !this.src || !this.listeners.size) return;
    const ctx = this.ctx;
    const deliver = (data: Float32Array, at: number) => {
      for (const l of this.listeners) l(data, ctx.sampleRate, at);
    };
    if (ctx.audioWorklet) {
      // An AudioWorklet copies blocks of 1024 samples with the audio clock time of their end.
      this.connecting = true;
      const url = URL.createObjectURL(new Blob([TAP_WORKLET], { type: 'application/javascript' }));
      ctx.audioWorklet.addModule(url).then(() => {
        URL.revokeObjectURL(url);
        this.connecting = false;
        if (!this.listeners.size || !this.src) return;
        const node = new AudioWorkletNode(ctx, 'oex-tap', { numberOfInputs: 1, numberOfOutputs: 0 });
        node.port.onmessage = (e: MessageEvent<{ data: Float32Array; end: number }>) => {
          // Audio clock → performance.now(), less the input latency.
          const ts = ctx.getOutputTimestamp?.();
          const at = ts?.contextTime !== undefined && ts.performanceTime !== undefined
            ? ts.performanceTime + (e.data.end - ts.contextTime) * 1000 - (ctx.baseLatency || 0) * 1000
            : performance.now() - (ctx.baseLatency || 0) * 1000;
          deliver(e.data.data, at);
        };
        this.src.connect(node);
        this.proc = node;
      }).catch(() => {
        this.connecting = false;
        this.scriptProcessor(deliver);
      });
      return;
    }
    this.scriptProcessor(deliver);
  }

  /** Older webviews without AudioWorklet. */
  private scriptProcessor(deliver: (data: Float32Array, at: number) => void) {
    if (this.proc || !this.ctx || !this.src) return;
    const ctx = this.ctx;
    const proc = ctx.createScriptProcessor(1024, 1, 1);
    proc.onaudioprocess = (e) => {
      const at = performance.now() - ((e.inputBuffer.length / ctx.sampleRate) + (ctx.baseLatency || 0)) * 1000;
      deliver(e.inputBuffer.getChannelData(0), at);
    };
    this.src.connect(proc);
    // Connected to the output so the browser runs it; it writes nothing, so nothing is heard.
    proc.connect(ctx.destination);
    this.proc = proc;
  }

  private async start() {
    this.starting = true;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }, video: false });
      const ctx = new AudioContext();
      const src = ctx.createMediaStreamSource(stream);
      const an = ctx.createAnalyser();
      an.fftSize = 1024;
      an.smoothingTimeConstant = 0.6;
      src.connect(an);
      this.bins = new Uint8Array(an.frequencyBinCount);
      this.time = new Uint8Array(an.fftSize);
      this.analyser = an;
      this.ctx = ctx;
      this.src = src;
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});
      this.connectProc();
    } catch (e) {
      this.error = String((e as Error)?.message ?? e);
    } finally {
      this.starting = false;
    }
  }

  private analyse() {
    const an = this.analyser;
    if (!an || !this.bins) return;
    an.getByteFrequencyData(this.bins);
    const n = this.bins.length;
    const band = (a: number, b: number) => {
      let s = 0;
      const i0 = Math.floor(a * n), i1 = Math.max(i0 + 1, Math.floor(b * n));
      for (let i = i0; i < i1; i++) s += this.bins![i];
      return s / ((i1 - i0) * 255);
    };
    // 1024-point FFT at 48 kHz: bins of ~47 Hz. Bass < 250 Hz, mid < 2 kHz, high above.
    this.bands = { level: band(0, 0.5), bass: band(0, 0.011), mid: band(0.011, 0.085), high: band(0.085, 0.5) };
    for (let i = 0; i < 128; i++) {
      // Log-spaced bins for the spectrum texture.
      const a = Math.pow(n * 0.5, i / 128) - 1, b2 = Math.pow(n * 0.5, (i + 1) / 128) - 1;
      let s = 0, k = 0;
      for (let j = Math.floor(a); j <= Math.floor(b2); j++) {
        s += this.bins[Math.min(n - 1, j)];
        k++;
      }
      this.data[i] = s / (Math.max(1, k) * 255);
    }
    this.spectrum.needsUpdate = true;
    if (this.shaderTex && this.time && performance.now() - this.shaderUse < 2000) {
      an.getByteTimeDomainData(this.time);
      for (let i = 0; i < 512; i++) {
        this.fft512[i] = this.bins[Math.min(n - 1, i)] / 255;
        this.wave512[i] = this.time[Math.min(this.time.length - 1, i * 2)] / 255;
        this.toy[i] = this.fft512[i];
        this.toy[512 + i] = this.wave512[i];
      }
      this.shaderTex.wave.needsUpdate = true;
      this.shaderTex.fft.needsUpdate = true;
      this.shaderTex.toy.needsUpdate = true;
    }
  }
}

/** Copies the input in blocks of 1024 samples, with the audio clock time of each block's end. */
const TAP_WORKLET = `class OexTap extends AudioWorkletProcessor {
  constructor() { super(); this.buf = new Float32Array(1024); this.n = 0; }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) {
      for (let i = 0; i < ch.length; i++) {
        this.buf[this.n++] = ch[i];
        if (this.n === 1024) {
          const end = currentTime + (i + 1) / sampleRate;
          this.port.postMessage({ data: this.buf, end }, [this.buf.buffer]);
          this.buf = new Float32Array(1024);
          this.n = 0;
        }
      }
    }
    return true;
  }
}
registerProcessor('oex-tap', OexTap);`;

/** One analyser per page. */
export const audioInput = new AudioInput();
