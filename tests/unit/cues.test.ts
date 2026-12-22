// Show control in the pages and the Studio: envelopes, cue numbering, copies, and what running cues put on a screen.
import { describe, expect, it } from 'vitest';
import { clockText, dbToGain, envAt, type ActiveCue, type CuesState } from '../../src/shared/cuetime';
import { cloneCues, flat, newCue, nextNumber } from '../../src/shared/cuelist';
import type { Exhibit, ShowCue, ShowCueList } from '../../src/shared/model';

const list = (cues: ShowCue[]): ShowCueList => ({ id: 'L', name: 'Main', cues });
const q = (number: string, extra: Partial<ShowCue> = {}): ShowCue => ({ ...newCue('memo', number), id: `Q${number || Math.random()}`, ...extra });

describe('cue timing', () => {
  it('follows envelopes (linear, s-curve, exponential) and holds before and after', () => {
    expect(envAt([0, 10, 1000, 1000, 0], 500)).toBe(0);
    expect(envAt([0, 10, 1000, 1000, 0], 1500)).toBe(5);
    expect(envAt([0, 10, 1000, 1000, 0], 2500)).toBe(10);
    expect(envAt([0, 10, 1000, 1000, 1], 1250)).toBeCloseTo(10 * (0.0625 * 2.5), 6);
    expect(envAt([0, 10, 1000, 1000, 2], 1500)).toBeCloseTo(2.5, 6);
    expect(envAt(undefined, 0, 7)).toBe(7);
    expect(dbToGain(-60)).toBe(0);
    expect(dbToGain(0)).toBe(1);
    expect(dbToGain(-6)).toBeCloseTo(0.501, 3);
    expect(clockText(65.25)).toBe('1:05.3');
    expect(clockText(Infinity)).toBe('∞');
  });
});

describe('cue numbers', () => {
  it('numbers new cues at the end after the highest, between cues with the next free number', () => {
    const l = list([q('1'), q('2'), q('5')]);
    expect(nextNumber(l, null)).toBe('6');
    expect(nextNumber(l, l.cues[2])).toBe('6');
    expect(nextNumber(l, l.cues[0])).toBe('1.5');
    expect(nextNumber(l, l.cues[1])).toBe('3');
    const l2 = list([q('1'), q('1.5'), q('2')]);
    expect(nextNumber(l2, l2.cues[0])).toBe('1.1');
    // Out-of-order numbers: the end still gets one more than the highest.
    const l3 = list([q('1'), q('2'), q('1.5')]);
    expect(nextNumber(l3, l3.cues[2])).toBe('3');
    expect(nextNumber(list([]), null)).toBe('1');
  });

  it('counts cues inside groups', () => {
    const g = q('1', { type: 'group', children: [q('2'), q('3')] });
    const l = list([g]);
    expect(flat(l.cues).map((c) => c.number)).toEqual(['1', '2', '3']);
    expect(nextNumber(l, null)).toBe('4');
  });
});

describe('copies', () => {
  it('gives copies new ids and points targets inside the copy at the copies', () => {
    const a = q('1', { type: 'audio' });
    const f = q('2', { type: 'fade', target: a.id });
    const outside = q('3', { type: 'stop', target: 'Qelsewhere' });
    const [ca, cf, co] = cloneCues([a, f, outside]);
    expect(ca.id).not.toBe(a.id);
    expect(cf.target).toBe(ca.id);
    expect(co.target).toBe('Qelsewhere');
    const g = q('4', { type: 'group', children: [q('5')] });
    const [cg] = cloneCues([g]);
    expect(cg.children![0].id).not.toBe(g.children![0].id);
  });
});

describe('cue overlays', () => {
  it('puts running video and text cues of a screen over it, stacked, sized and faded', async () => {
    const { cueOverlays, cueIndex, mediaPos, cueGain } = await import('../../src/engine/cues');
    const v: ShowCue = { ...newCue('video', '1'), id: 'V', asset: 'A1', scale: 0.5, x: 100, z: 0, fadeOut: 2 };
    const t: ShowCue = { ...newCue('text', '2'), id: 'T', text: 'Hi', z: 5 };
    const other: ShowCue = { ...newCue('video', '3'), id: 'O', asset: 'A1', screen: 'D2' };
    const doc = {
      screens: [{ id: 'D1', name: 'Main', width: 1000, height: 500 }, { id: 'D2', name: 'Side', width: 800, height: 600 }],
      cueLists: [{ id: 'L', name: 'Main', cues: [t, v, other] }],
      assets: {},
    } as unknown as Exhibit;
    const run = (cue: string, type: string, extra: Partial<ActiveCue> = {}): ActiveCue => ({
      inst: Math.round(Math.random() * 1e6), cue, list: 'L', type, parent: null, phase: 'action', started: 0, at: 1000, paused: null, len: null, armed: true, ...extra,
    });
    const state: CuesState = {
      lists: { L: { playhead: '' } },
      active: [run('V', 'video', { len: 10, pass: 10, opacity: [1, 1, 0, 0, 0] }), run('T', 'text'), run('O', 'video'), run('V', 'video', { phase: 'pre' })],
      lights: [],
    };
    const layers = cueOverlays(state, cueIndex(doc), doc, 'D1', 2000);
    expect(layers.map((l) => l.type)).toEqual(['cue-media', 'text']);
    const [pic, text] = layers;
    expect(pic.w).toBe(500);
    expect(pic.h).toBe(250);
    expect(pic.x).toBe(250 + 100);
    expect(pic.y).toBe(125);
    expect(text.props.text).toBe('Hi');
    // Fade-out before the end: 10 s long, 2 s fade, at 9 s it is half way down.
    const late = cueOverlays(state, cueIndex(doc), doc, 'D1', 1000 + 9000)[0];
    expect(late.opacity).toBeCloseTo(0.5, 5);
    // Media position loops with the pass and keeps the in point.
    const a = run('V', 'video', { pass: 4 });
    expect(mediaPos(a, { ...v, start: 1 }, 1000 + 6000)).toBeCloseTo(3, 6);
    expect(cueGain(run('V', 'video', { level: [-60, 0, 1000, 1000, 0] }), { ...v, fadeOut: 0 }, 1500)).toBeCloseTo(dbToGain(-30), 6);
  });
});
