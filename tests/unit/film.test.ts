import { describe, expect, it } from 'vitest';
import {
  addMixedNode, addOutsideNode, addSerialNode, clipEnd, clipsForMulticam, clipsOn, closeGaps, cutToAngle, decompose, deleteGradeNode, exactFps, gradeOrder,
  insert, kWeighting, lift, makeCompound, makeMulticam, measureLoudness, moveClips, newFilm, newGrade, newTimeline, overwrite,
  parseSubtitles, parseTcFrame, rippleDelete, roll, setSpeed, slide, slip, soundOffset, sourceTime, split, subtitleClips,
  subtitleCues, swap, tcOf, toSrt, trim, valueAt, type FilmClip, type FilmTimeline,
} from '../../src/shared/film';

const at = (tl: FilmTimeline, track: string) => clipsOn(tl, track).map((c) => [c.name, c.start, c.length]);

function setup() {
  const tl = newTimeline('T', 1920, 1080, 25);
  const v = tl.tracks[0].id, a = tl.tracks[1].id;
  const mk = (name: string, start: number, length: number, inSec = 0, track = v): FilmClip => ({ id: name, name, track, start, length, in: inSec, src: { kind: 'media', asset: 'x' } });
  tl.clips.push(mk('A', 0, 50, 10), mk('B', 50, 50, 20), mk('C', 100, 50, 30));
  return { tl, v, a, mk };
}

describe('film time', () => {
  it('works out rates and timecodes', () => {
    expect(exactFps(23.976)).toBeCloseTo(24000 / 1001, 9);
    expect(exactFps(29.97)).toBeCloseTo(30000 / 1001, 9);
    expect(exactFps(25)).toBe(25);
    const tl = newTimeline('T', 1920, 1080, 25);
    expect(tcOf(tl, 0)).toBe('01:00:00:00');
    expect(tcOf(tl, 25 * 61 + 3)).toBe('01:01:01:03');
    expect(parseTcFrame(tl, '01:00:02:05')).toBe(55);
    expect(parseTcFrame(tl, '2:05')).toBe(55);
    expect(parseTcFrame(tl, '+10', 100)).toBe(110);
    expect(parseTcFrame(tl, '-1:00', 100)).toBe(75);
    // Drop-frame: 29.97 skips frame labels 0 and 1 every minute except every tenth.
    const df = { fps: 29.97, df: true, startTc: 0 };
    expect(tcOf(df, 1800)).toBe('00:01:00;02');
    expect(tcOf(df, 17982)).toBe('00:10:00;00');
    expect(parseTcFrame(df, '00:01:00;02')).toBe(1800);
  });

  it('maps timeline frames to media time with speed, reverse and ramps', () => {
    const { tl } = setup();
    const c = tl.clips[1];
    expect(sourceTime(tl, c, 50)).toBe(20);
    expect(sourceTime(tl, c, 75)).toBe(21);
    c.speed = 2;
    expect(sourceTime(tl, c, 75)).toBe(22);
    c.speed = -1;
    expect(sourceTime(tl, c, 75)).toBe(19);
    c.speed = 1;
    c.ramp = [{ f: 0, v: 1 }, { f: 10, v: 1, e: 'hold' }];
    expect(sourceTime(tl, c, 60)).toBeCloseTo(20.4, 9);
    expect(valueAt([{ f: 0, v: 0 }, { f: 10, v: 10 }], 5, 0)).toBe(5);
    expect(valueAt([{ f: 0, v: 0, e: 'hold' }, { f: 10, v: 10 }], 5, 0)).toBe(0);
  });
});

describe('film edits', () => {
  it('splits a clip with its media and keys', () => {
    const { tl, v } = setup();
    tl.clips[0].keys = { 'video.opacity': [{ f: 0, v: 0 }, { f: 40, v: 1 }] };
    const r = split(tl, 'A', 20)!;
    expect(at(tl, v)).toEqual([['A', 0, 20], ['A', 20, 30], ['B', 50, 50], ['C', 100, 50]]);
    expect(r.in).toBeCloseTo(10.8, 9);
    expect(r.keys!['video.opacity'][0].f).toBe(-20);
  });

  it('overwrites and inserts', () => {
    const { tl, v, mk } = setup();
    overwrite(tl, [mk('X', 40, 20, 0)]);
    expect(at(tl, v)).toEqual([['A', 0, 40], ['X', 40, 20], ['B', 60, 40], ['C', 100, 50]]);
    insert(tl, [mk('Y', 70, 10, 0)]);
    expect(at(tl, v)).toEqual([['A', 0, 40], ['X', 40, 20], ['B', 60, 10], ['Y', 70, 10], ['B', 80, 30], ['C', 110, 50]]);
  });

  it('ripple deletes and keeps other tracks in sync where they are empty', () => {
    const { tl, v, a, mk } = setup();
    tl.clips.push(mk('a1', 0, 50, 0, a), mk('a2', 100, 50, 0, a));
    rippleDelete(tl, ['B']);
    expect(at(tl, v)).toEqual([['A', 0, 50], ['C', 50, 50]]);
    expect(at(tl, a)).toEqual([['a1', 0, 50], ['a2', 50, 50]]);
    // A track with something under the deleted clip is left alone.
    const s = setup();
    s.tl.clips.push(s.mk('music', 0, 150, 0, s.a));
    rippleDelete(s.tl, ['B']);
    expect(at(s.tl, s.a)).toEqual([['music', 0, 150]]);
    lift(s.tl, ['A']);
    expect(at(s.tl, s.v)).toEqual([['C', 50, 50]]);
    closeGaps(s.tl, [s.v]);
    expect(at(s.tl, s.v)).toEqual([['C', 0, 50]]);
  });

  it('trims: normal, ripple, and within the media', () => {
    const { tl, v } = setup();
    // End of A cannot run into B in a normal trim.
    expect(trim(tl, 'A', 'end', 10, 'normal', 1000)).toBe(0);
    expect(trim(tl, 'A', 'end', -10, 'normal', 1000)).toBe(-10);
    expect(at(tl, v)).toEqual([['A', 0, 40], ['B', 50, 50], ['C', 100, 50]]);
    // A ripple trim of B's end pulls C back.
    expect(trim(tl, 'B', 'end', -20, 'ripple', 1000)).toBe(-20);
    expect(at(tl, v)).toEqual([['A', 0, 40], ['B', 50, 30], ['C', 80, 50]]);
    // A ripple trim of C's start keeps its place and its media moves on.
    expect(trim(tl, 'C', 'start', 25, 'ripple', 1000)).toBe(25);
    expect(at(tl, v)).toEqual([['A', 0, 40], ['B', 50, 30], ['C', 80, 25]]);
    expect(tl.clips.find((c) => c.id === 'C')!.in).toBe(31);
    // Media limits: A starts 10 s into its media, so its start can come at most 10 s (250 frames) earlier — here
    // limited by the timeline's start in a normal trim.
    expect(trim(tl, 'A', 'start', -999, 'normal', 1000)).toBe(0);
    // B's end can grow only to the end of a 22-second file (in 20 s: 2 s = 50 frames, it uses 30).
    expect(trim(tl, 'B', 'end', 100, 'ripple', 22)).toBe(20);
  });

  it('rolls, slips, slides and swaps', () => {
    const { tl, v } = setup();
    expect(roll(tl, 'A', 'B', 10, 1000, 1000)).toBe(10);
    expect(at(tl, v)).toEqual([['A', 0, 60], ['B', 60, 40], ['C', 100, 50]]);
    expect(tl.clips.find((c) => c.id === 'B')!.in).toBe(20.4);
    expect(slip(tl, 'B', 25, 1000)).toBe(25);
    expect(tl.clips.find((c) => c.id === 'B')!.in).toBe(21.4);
    expect(slide(tl, 'B', -10, 1000, 1000)).toBe(-10);
    expect(at(tl, v)).toEqual([['A', 0, 50], ['B', 50, 40], ['C', 90, 60]]);
    expect(swap(tl, 'B', 1)).toBe(true);
    expect(at(tl, v)).toEqual([['A', 0, 50], ['C', 50, 60], ['B', 110, 40]]);
  });

  it('moves clips over others and changes speed', () => {
    const { tl, v } = setup();
    expect(moveClips(tl, ['C'], -30)).toBe(true);
    expect(at(tl, v)).toEqual([['A', 0, 50], ['B', 50, 20], ['C', 70, 50]]);
    expect(moveClips(tl, ['A'], -10)).toBe(false);
    setSpeed(tl, 'A', 2);
    expect(tl.clips.find((c) => c.id === 'A')!.length).toBe(25);
  });

  it('makes compound clips and takes them apart', () => {
    const film = newFilm('F');
    const tl = film.timelines[0];
    const v = tl.tracks[0].id, a = tl.tracks[1].id;
    tl.clips.push(
      { id: 'A', name: 'A', track: v, start: 10, length: 40, in: 0, src: { kind: 'media', asset: 'x' }, link: 'k' },
      { id: 'a', name: 'a', track: a, start: 10, length: 40, in: 0, src: { kind: 'media', asset: 'x' }, link: 'k' },
      { id: 'B', name: 'B', track: v, start: 50, length: 20, in: 3, src: { kind: 'media', asset: 'y' } },
    );
    const cc = makeCompound(film, tl, ['A', 'a', 'B'])!;
    expect(cc.start).toBe(10);
    expect(cc.length).toBe(60);
    expect(tl.clips.length).toBe(2);
    expect(film.timelines.length).toBe(2);
    const inner = film.timelines[1];
    expect(inner.clips.map((c) => [c.name, c.start]).sort()).toEqual([['A', 0], ['B', 40], ['a', 0]]);
    expect(decompose(film, tl, cc.id)).toBe(true);
    expect(at(tl, v)).toEqual([['A', 10, 40], ['B', 50, 20]]);
    expect(at(tl, a)).toEqual([['a', 10, 40]]);
  });
});

describe('film grades', () => {
  it('adds serial, parallel, layer and outside nodes and works out their order', () => {
    const g = newGrade();
    const first = g.nodes[0];
    const n2 = addSerialNode(g, first.id);
    expect(g.out).toBe(n2.id);
    expect(n2.inputs).toEqual([first.id]);
    const p = addMixedNode(g, n2.id, 'parallel');
    const mixer = g.nodes.find((n) => n.kind === 'parallel')!;
    expect(mixer.inputs).toEqual([n2.id, p.id]);
    expect(p.inputs).toEqual([first.id]);
    expect(g.out).toBe(mixer.id);
    const order = gradeOrder(g).map((n) => n.id);
    expect(order.indexOf(first.id)).toBeLessThan(order.indexOf(n2.id));
    expect(order[order.length - 1]).toBe(mixer.id);
    const o = addOutsideNode(g, mixer.id);
    expect(o.keyFrom).toBe(mixer.id);
    expect(o.keyInvert).toBe(true);
    deleteGradeNode(g, p.id);
    // The mixer had two inputs; with one left it goes away.
    expect(g.nodes.some((n) => n.kind === 'parallel')).toBe(false);
    expect(gradeOrder(g).map((n) => n.id)).toEqual([first.id, n2.id, o.id]);
  });
});

describe('film subtitles, multicam and loudness', () => {
  it('reads and writes SRT and WebVTT', () => {
    const cues = parseSubtitles('1\n00:00:01,000 --> 00:00:02,500\nHello\n\n2\n00:00:03.000 --> 00:00:04.000\nSecond\nline\n');
    expect(cues).toEqual([{ from: 1, to: 2.5, text: 'Hello' }, { from: 3, to: 4, text: 'Second\nline' }]);
    const tl = newTimeline('T', 1920, 1080, 25);
    const st = { id: 'S', kind: 'subtitle' as const, name: 'ST1', on: true };
    tl.tracks.push(st);
    tl.clips.push(...subtitleClips(tl, 'S', cues, 'en'));
    // Cues land on whole frames (2.5 s is frame 62.5 at 25 fps: frame 63).
    expect(toSrt(subtitleCues(tl, 'S', 'en'))).toBe('1\n00:00:01,000 --> 00:00:02,520\nHello\n\n2\n00:00:03,000 --> 00:00:04,000\nSecond\nline\n');
  });

  it('lines up angles by timecode', () => {
    const m = makeMulticam('M', [{ asset: 'a', name: 'A', duration: 60, tc: 100 }, { asset: 'b', name: 'B', duration: 60, tc: 110 }], 'timecode');
    // B started 10 s later: at multicam time t, A shows t + 0 and B shows t - 10.
    expect(m.angles.map((x) => x.offset)).toEqual([0, -10]);
    expect(m.length).toBe(70);
  });

  it('cuts multicam clips to other angles at the playhead', () => {
    const tl = newTimeline('T', 1920, 1080, 25);
    const v = tl.tracks[0].id, a = tl.tracks[1].id;
    const m = makeMulticam('Talk', [{ asset: 'cam1', name: 'Wide', duration: 60 }, { asset: 'cam2', name: 'Close', duration: 60 }, { asset: 'cam3', name: 'Hands', duration: 60 }], 'in');
    const clips = clipsForMulticam(tl, m, 0, v, a, 2, 12);
    expect(clips.map((c) => [c.track, c.start, c.length, c.in])).toEqual([[v, 0, 250, 2], [a, 0, 250, 2]]);
    expect(clips[0].link).toBe(clips[1].link);
    tl.clips.push(...clips);
    // Cut to angle 2 at frame 100: both picture and sound, linked to each other after the cut.
    expect(cutToAngle(tl, 100, 1)).toHaveLength(2);
    const pic = clipsOn(tl, v), snd = clipsOn(tl, a);
    expect(pic.map((c) => [c.start, c.length, c.src.kind === 'multicam' && c.src.angle])).toEqual([[0, 100, 0], [100, 150, 1]]);
    expect(snd.map((c) => c.src.kind === 'multicam' && (c.src.audioAngle ?? c.src.angle))).toEqual([0, 1]);
    expect(pic[1].in).toBeCloseTo(6, 9);
    expect(pic[1].link).toBe(snd[1].link);
    expect(pic[1].link).not.toBe(pic[0].link);
    // Picture only: the sound stays with the angle it had.
    cutToAngle(tl, 200, 2, 'video');
    expect(clipsOn(tl, v).map((c) => c.src.kind === 'multicam' && c.src.angle)).toEqual([0, 1, 2]);
    expect(clipsOn(tl, a).map((c) => c.src.kind === 'multicam' && (c.src.audioAngle ?? c.src.angle))).toEqual([0, 1]);
    // Switching the whole clip makes no cut.
    cutToAngle(tl, 20, 2, 'both', true);
    expect(clipsOn(tl, v).length).toBe(3);
    expect(clipsOn(tl, v)[0].src).toMatchObject({ angle: 2 });
    expect(clipsOn(tl, a)[0].src).toMatchObject({ audioAngle: 2 });
  });

  it('finds the offset between two recordings of the same sound', () => {
    const rate = 8000;
    const a = new Float32Array(rate * 6), b = new Float32Array(rate * 6);
    // Claps at 1.0, 2.3 and 4.1 s in a; b started 0.5 s later (claps 0.5 s earlier in its own time).
    for (const t of [1, 2.3, 4.1]) {
      for (let i = 0; i < 400; i++) {
        a[Math.round(t * rate) + i] = Math.sin(i) * (1 - i / 400);
        b[Math.round((t - 0.5) * rate) + i] = Math.sin(i) * (1 - i / 400) * 0.6;
      }
    }
    expect(soundOffset(a, b, rate, 2)).toBeCloseTo(-0.5, 2);
  });

  it('measures loudness as BS.1770 does', () => {
    // The standard's 48 kHz coefficients.
    const [shelf, hp] = kWeighting(48000);
    expect(shelf[0]).toBeCloseTo(1.53512485958697, 6);
    expect(shelf[3]).toBeCloseTo(-1.69065929318241, 6);
    expect(hp[3]).toBeCloseTo(-1.99004745483398, 6);
    expect(hp[4]).toBeCloseTo(0.99007225036621, 6);
    // A 1 kHz sine at -23 dBFS in both channels measures -23 LUFS.
    const rate = 48000, n = rate * 10;
    const amp = Math.pow(10, -23 / 20);
    const l = new Float32Array(n), r = new Float32Array(n);
    for (let i = 0; i < n; i++) l[i] = r[i] = amp * Math.sin((2 * Math.PI * 1000 * i) / rate);
    const m = measureLoudness([l, r], rate);
    expect(m.integrated).toBeCloseTo(-23, 1);
    expect(m.shortTermMax).toBeCloseTo(-23, 1);
    expect(m.range).toBeLessThan(0.1);
    expect(m.truePeak).toBeCloseTo(-23, 1);
  });
});
