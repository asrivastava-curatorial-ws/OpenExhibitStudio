import { describe, expect, it } from 'vitest';
import { clipLength, clipTime, modulate, rate, sideWeight, unwrapped, wave, wrap, type PlayState } from '../../src/engine/live/timing';
import { bezierFromSamples, makeSlice, pointsFor, sliceInput, slicePoint } from '../../src/engine/slices';
import type { Clip, Modulator, Slice, Vec2 } from '../../src/shared/model';

const close = (a: number, b: number, eps = 1e-6) => expect(Math.abs(a - b)).toBeLessThan(eps);

function clip(t: Partial<Clip['transport']> = {}, src: Clip['source'] = { type: 'generator', gen: 'solid', params: {} }): Clip {
  return {
    id: 'c', name: 'c', source: src, trigger: 'normal', snap: 'layer', opacity: 1, fit: 'fit', volume: 1, effects: [],
    transform: { x: 0, y: 0, scale: 1, scaleX: 1, scaleY: 1, rotation: 0 },
    transport: { mode: 'time', loop: 'loop', speed: 1, dir: 1, in: 0, out: 0, beats: 4, duration: 10, ...t },
  };
}

describe('clip timing', () => {
  const tempo = { bpm: 120, at: 0 };
  it('lengths from in and out points', () => {
    expect(clipLength(clip({ duration: 8 }))).toBe(8);
    expect(clipLength(clip({ duration: 8, in: 2, out: 6 }))).toBe(4);
    expect(clipLength(clip({ in: 1 }, { type: 'media', asset: 'a' }), 5)).toBe(4);
    // Out before in means "to the end".
    expect(clipLength(clip({ duration: 8, in: 3, out: 2 }))).toBe(5);
  });
  it('loops, bounces and plays once', () => {
    close(wrap(12, 10, 'loop').t, 2);
    close(wrap(-1, 10, 'loop').t, 9);
    close(wrap(12, 10, 'bounce').t, 8);
    close(wrap(25, 10, 'bounce').t, 5);
    expect(wrap(12, 10, 'once')).toEqual({ t: 10, ended: true });
    expect(wrap(5, 10, 'hold').ended).toBe(false);
  });
  it('playheads follow the show clock, speed and direction', () => {
    const c = clip({ duration: 10 });
    const play: PlayState = { clip: 'c', at: 1000, pos: 0, speed: 2, dir: 1 };
    close(unwrapped(play, c, 3000, tempo, 10), 4);
    close(clipTime(play, c, 7000, tempo).local, 2);
    // Backwards from the end.
    const back: PlayState = { clip: 'c', at: 0, pos: 10, speed: 1, dir: -1 };
    close(clipTime(back, c, 3000, tempo).local, 7);
    // A start on the next beat in the future holds at the start.
    expect(clipTime({ clip: 'c', at: 5000, pos: 0 }, c, 4000, tempo).started).toBe(false);
  });
  it('BPM-synced clips last their beats', () => {
    const c = clip({ mode: 'bpm', beats: 8, duration: 4 });
    // 8 beats at 120 bpm = 4 s for 4 s of media: real time.
    close(rate(c, tempo, 4), 1);
    close(rate(c, { bpm: 60, at: 0 }, 4), 0.5);
  });
});

describe('modulators and crossfader', () => {
  it('waves', () => {
    close(wave('sine', 0), 0);
    close(wave('sine', 0.5), 1);
    close(wave('triangle', 0.25), 0.5);
    close(wave('saw', 0.3), 0.3);
    expect(wave('square', 0.2)).toBe(1);
    expect(wave('square', 0.7)).toBe(0);
  });
  it('LFOs in beats follow the tempo', () => {
    const m: Modulator = { type: 'lfo', shape: 'saw', rate: 4, sync: 'beats', min: 0, max: 100 };
    // 120 bpm: 4 beats = 2 s per cycle; at 1 s, half way.
    close(modulate(m, 1000, { bpm: 120, at: 0 }), 50);
    const hz: Modulator = { type: 'lfo', shape: 'saw', rate: 0.5, sync: 'hz', min: 10, max: 20 };
    close(modulate(hz, 1000, { bpm: 120, at: 0 }), 15);
    const audio: Modulator = { type: 'audio', band: 'bass', gain: 2, rate: 1, sync: 'hz', min: 0, max: 1 };
    close(modulate(audio, 0, { bpm: 120, at: 0 }, { level: 0, bass: 0.3, mid: 0, high: 0 }), 0.6);
  });
  it('crossfader sides', () => {
    expect(sideWeight('', 0.3, 'linear')).toBe(1);
    close(sideWeight('A', 0.25, 'linear'), 0.75);
    close(sideWeight('B', 0.25, 'linear'), 0.25);
    // Equal power: both sides at ~0.707 in the middle.
    close(sideWeight('A', 0.5, 'power'), Math.SQRT1_2);
  });
});

describe('slices', () => {
  const unit = (s: Slice, pts: Vec2[]) => pts.forEach(([u, v]) => {
    const [x, y] = slicePoint(s, u, v);
    close(x, u);
    close(y, v);
  });
  const samples: Vec2[] = [[0, 0], [0.5, 0.5], [1, 1], [0.25, 0.75], [0.9, 0.1]];
  it('an unwarped slice maps straight through', () => {
    unit(makeSlice('a'), samples);
  });
  it('corner pin follows its corners', () => {
    const s = makeSlice('a', [0, 0, 1, 1], [[0.1, 0.2], [0.8, 0.1], [0.9, 0.9], [0.2, 0.8]]);
    const [x, y] = slicePoint(s, 1, 1);
    close(x, 0.9);
    close(y, 0.9);
  });
  it('smooth patches and grids keep the shape they start from', () => {
    const s = makeSlice('a', [0, 0, 1, 1], [[0.1, 0.2], [0.8, 0.1], [0.9, 0.9], [0.2, 0.8]]);
    for (const mode of ['bezier', 'grid'] as const) {
      const t = { ...s, ...pointsFor(s, mode, 5, 5) } as Slice;
      for (const [u, v] of samples) {
        const a = slicePoint(s, u, v), b = slicePoint(t, u, v);
        // Bezier fits through 16 samples of a perspective map; the grid is piecewise linear.
        expect(Math.hypot(a[0] - b[0], a[1] - b[1])).toBeLessThan(mode === 'bezier' ? 0.01 : 0.02);
      }
    }
  });
  it('bezier control points pass the patch through its samples', () => {
    const pts: Vec2[] = [];
    for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) pts.push([i / 3 + 0.05 * Math.sin(j), j / 3 + 0.03 * i]);
    const s = { ...makeSlice('b'), warp: 'bezier', points: bezierFromSamples(pts) } as Slice;
    for (let j = 0; j < 4; j++)
      for (let i = 0; i < 4; i++) {
        const [x, y] = slicePoint(s, i / 3, j / 3);
        close(x, pts[j * 4 + i][0], 1e-9);
        close(y, pts[j * 4 + i][1], 1e-9);
      }
  });
  it('input areas turn and flip', () => {
    const s = makeSlice('i', [0.5, 0, 0.5, 0.5]);
    expect(sliceInput(s, 0, 0)).toEqual([0.5, 0]);
    expect(sliceInput({ ...s, flipX: true }, 0, 0)).toEqual([1, 0]);
    expect(sliceInput({ ...s, inputRotation: 90 }, 0, 0)).toEqual([0.5, 0.5]);
  });
});
