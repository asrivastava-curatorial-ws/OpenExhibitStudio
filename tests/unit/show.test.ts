import { describe, expect, it } from 'vitest';
import type { Exhibit, MediaCue, Timeline } from '../../src/shared/model';
import { makeExhibit } from '../../src/shared/defs';
import { cueFade, cueLayer, cueRect, cueValue, parseTime, showPosition, stageLayers, timecode } from '../../src/engine/show/show';

function cue(p: Partial<MediaCue> = {}): MediaCue {
  return {
    id: 'c', name: 'Cue', start: 2, duration: 10, source: { kind: 'asset', asset: 'A' }, x: 500, y: 300, w: 400, h: 200, rotation: 0, scale: 1, opacity: 1, volume: 1,
    fadeIn: 0, fadeOut: 0, inPoint: 0, rate: 1, loop: false, blend: 'normal', tweens: [], ...p,
  };
}

function exhibit(tl: Partial<Timeline>): Exhibit {
  const ex = makeExhibit('Show test');
  ex.screens = [{ id: 'S', name: 'Stage', width: 1920, height: 1080, start: '' } as any];
  ex.assets = { A: { id: 'A', name: 'a.mp4', path: 'assets/a.mp4', kind: 'video', sha256: '', size: 1, width: 1920, height: 1080, duration: 4 } as any };
  ex.timelines = [{ id: 'T', name: 'Show', duration: 30, loop: false, cues: [], tracks: [], markers: [], layers: [{ id: 'L', name: 'L', cues: [cue()] }], ...tl }];
  return ex;
}

describe('show timelines', () => {
  it('finds the position of a timeline on the show clock, and shows nothing when stopped', () => {
    const tl = exhibit({}).timelines[0];
    expect(showPosition(tl, { playing: false, origin: 0, pos: 3, shown: false }, 0)).toBeNull();
    expect(showPosition(tl, { playing: false, origin: 0, pos: 3, shown: true }, 99_000)).toEqual({ pos: 3, playing: false });
    expect(showPosition(tl, { playing: true, origin: 1000, pos: 0, shown: true }, 6000)).toEqual({ pos: 5, playing: true });
    expect(showPosition(tl, { playing: true, origin: 0, pos: 0, shown: true }, 45_000)!.pos).toBe(30);
    expect(showPosition({ ...tl, loop: true }, { playing: true, origin: 0, pos: 0, shown: true }, 45_000)!.pos).toBeCloseTo(15);
  });

  it('fades, tweens and crops a cue', () => {
    const c = cue({ fadeIn: 2, fadeOut: 4, tweens: [{ prop: 'x', keys: [{ at: 0, value: 0, ease: 'linear' }, { at: 10, value: 1000, ease: 'linear' }] }] });
    expect(cueFade(c, 1)).toBeCloseTo(0.5);
    expect(cueFade(c, 5)).toBe(1);
    expect(cueFade(c, 9)).toBeCloseTo(0.25);
    expect(cueValue(c, 'x', 2.5)).toBeCloseTo(250);
    expect(cueValue(c, 'y', 2.5)).toBe(300);
    expect(cueValue(c, 'scale', 0)).toBe(1);
    // Half the left cut off: the right half stays where it was.
    const cropped = cue({ tweens: [{ prop: 'cropL', keys: [{ at: 0, value: 0.5, ease: 'smooth' }] }] });
    const r = cueRect(cropped, 0);
    expect(r.w).toBeCloseTo(200);
    expect(r.cx).toBeCloseTo(600);
    expect(r.crop).toEqual([0.5, 0, 0, 0]);
    // Turned a quarter: the cut moves with the picture.
    const turned = cueRect(cue({ rotation: 90, tweens: cropped.tweens }), 0);
    expect(turned.cx).toBeCloseTo(500);
    expect(turned.cy).toBeCloseTo(400);
  });

  it('times media cues on the show clock (playing, paused, looping inside the cue)', () => {
    const asset = () => ({ duration: 4 } as any);
    const playing = cueLayer(cue({ inPoint: 1, rate: 2 }), 'id', 3, true, 50_000, asset);
    expect(playing.type).toBe('cue-media');
    // The media's position: in point + elapsed × rate.
    expect(playing.props.start).toBe(1);
    expect(playing.props.at).toBe(47_000);
    expect(playing.props.paused).toBeNull();
    const paused = cueLayer(cue(), 'id', 3, false, 50_000, asset);
    expect((paused.props.paused - paused.props.at) / 1000).toBe(3);
    const looping = cueLayer(cue({ loop: true, inPoint: 1 }), 'id', 0, true, 0, asset);
    expect(looping.props.pass).toBe(3);
    const text = cueLayer(cue({ source: { kind: 'layer', type: 'text', props: { text: 'Hi' } }, blend: 'add' }), 'id', 0, true, 0, asset);
    expect(text.type).toBe('text');
    expect(text.props).toMatchObject({ text: 'Hi', blend: 'add' });
  });

  it('puts the cues showing on a stage in order, loading coming ones unseen', () => {
    const ex = exhibit({});
    ex.timelines[0].layers = [
      { id: 'front', name: 'Front', cues: [cue({ id: 'f', start: 0, duration: 5, source: { kind: 'layer', type: 'text', props: {} } })] },
      { id: 'back', name: 'Back', cues: [cue({ id: 'b', start: 0, duration: 20 }), cue({ id: 'next', start: 7, duration: 3 })] },
      { id: 'off', name: 'Muted', muted: true, cues: [cue({ id: 'm', start: 0, duration: 20 })] },
    ];
    const tr = { T: { playing: true, origin: 0, pos: 0, shown: true } };
    const at4 = stageLayers(ex, tr, 'S', 4500, (id) => ex.assets[id]);
    // Back first; the coming cue (2.5 s away) is loaded with no opacity or sound.
    expect(at4.map((l) => l.id)).toEqual(['show:T:b', 'show:T:next', 'show:T:f']);
    const coming = at4[1];
    expect(coming.opacity).toBe(0);
    expect(coming.props.gain).toBe(0);
    expect(coming.props.paused).not.toBeNull();
    // Not on another screen, and not when stopped.
    expect(stageLayers(ex, tr, 'other', 4500, (id) => ex.assets[id])).toEqual([]);
    expect(stageLayers(ex, { T: { playing: false, origin: 0, pos: 0, shown: false } }, 'S', 4500, (id) => ex.assets[id])).toEqual([]);
    // Paused: nothing is loaded ahead.
    const pausedAt4 = stageLayers(ex, { T: { playing: false, origin: 0, pos: 4.5, shown: true } }, 'S', 0, (id) => ex.assets[id]);
    expect(pausedAt4.map((l) => l.id)).toEqual(['show:T:b', 'show:T:f']);
  });

  it('reads and writes timecode', () => {
    expect(timecode(83.5)).toBe('00:01:23.15');
    expect(parseTime('00:01:23.15')).toBeCloseTo(83.5);
    expect(parseTime('1:23.5')).toBeCloseTo(83.5);
    expect(parseTime('83.5')).toBeCloseTo(83.5);
    expect(parseTime('x')).toBeNull();
  });
});
