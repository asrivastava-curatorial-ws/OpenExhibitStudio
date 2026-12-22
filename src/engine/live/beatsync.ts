// Tempo from sound: in the exhibit's main window, listens to the input while a composition takes
// its tempo from sound (`sync.source = 'audio'`), finds the beat (beat.ts) and sends it to the
// core as the mixer op `bpm-sync`, which moves the composition's tempo and beat grid on every
// computer. What it hears is also shown as the live value `<composition>.heard`.

import type { Composition } from '../../shared/model';
import { audioInput } from './audio';
import { BeatTracker, OnsetDetector } from './beat';

export interface BeatSyncHost {
  /** Show clock (ms). */
  now(): number;
  /** The composition's current tempo and bar anchor. */
  tempo(comp: Composition): { bpm: number; at: number };
  send(compId: string, bpm: number, at: number): void;
  heard(compId: string, value: { bpm: number; confidence: number; at: number } | null): void;
}

export class BeatSync {
  private stop: (() => void) | null = null;
  private det: OnsetDetector | null = null;
  private tr: BeatTracker | null = null;
  private comps: Composition[] = [];
  private lastBlockAt = 0;
  private lastCheck = 0;
  private prev: { bpm: number } | null = null;

  constructor(private host: BeatSyncHost) {}

  /** Call when the exhibit or this window's role changes. */
  update(compositions: Composition[] | undefined, primary: boolean) {
    this.comps = primary ? (compositions ?? []).filter((c) => c.sync?.source === 'audio') : [];
    if (this.comps.length && !this.stop) {
      this.stop = audioInput.listen((samples, rate, at) => this.block(samples, rate, at));
    } else if (!this.comps.length && this.stop) {
      this.stop();
      this.stop = null;
      this.det = this.tr = null;
      this.prev = null;
      for (const c of compositions ?? []) this.host.heard(c.id, null);
    }
  }

  dispose() {
    this.update([], false);
  }

  private block(samples: Float32Array, rate: number, at: number) {
    if (!this.det || this.det.sampleRate !== rate) {
      this.det = new OnsetDetector(rate, 512);
      this.tr = new BeatTracker(this.det.fps);
    }
    for (const o of this.det.push(samples)) this.tr!.add(o);
    this.lastBlockAt = at;
    // Twice a second is plenty: the estimate looks at the last eight seconds.
    if (at - this.lastCheck < 500) return;
    this.lastCheck = at;
    const est = this.tr!.estimate();
    if (!est) return;
    // Show-clock time of the newest frame's end, then of the beat found.
    const showOffset = this.host.now() - performance.now();
    const beatAt = this.lastBlockAt + showOffset - (est.since / this.det.fps) * 1000;
    const bpm = Math.round(est.bpm * 20) / 20;
    for (const c of this.comps) this.host.heard(c.id, { bpm, confidence: Math.round(est.confidence * 100) / 100, at: beatAt });
    // Act only on a sure, steady tempo (two estimates within 1%).
    const steady = this.prev && Math.abs(this.prev.bpm - bpm) / bpm < 0.01;
    this.prev = { bpm };
    if (!steady || est.confidence < 0.25) return;
    for (const c of this.comps) {
      const cur = this.host.tempo(c);
      const beat = 60000 / cur.bpm;
      // How far the found beat is from the composition's beat grid.
      let off = (((beatAt - cur.at) % beat) + beat) % beat;
      off = Math.min(off, beat - off);
      if (Math.abs(cur.bpm - bpm) >= 0.3 || off > 20) this.host.send(c.id, bpm, beatAt);
    }
  }
}
