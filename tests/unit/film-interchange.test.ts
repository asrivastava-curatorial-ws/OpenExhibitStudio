import { describe, expect, it } from 'vitest';
import { newTimeline, type FilmClip, type FilmTimeline } from '../../src/shared/film';
import { buildTimeline, fromEdl, fromOtio, toEdl, toFcp7, toFcpxml, toOtio, type MediaRef } from '../../src/shared/film-interchange';

function film(): { tl: FilmTimeline; media: (c: FilmClip) => MediaRef | undefined; refs: MediaRef[] } {
  const tl = newTimeline('Gallery film', 1920, 1080, 25);
  const v = tl.tracks[0].id, a = tl.tracks[1].id;
  const refs: MediaRef[] = [
    { id: 'A1', name: 'harbour.mp4', path: 'assets/harbour.mp4', file: '/media/harbour.mp4', duration: 20, kind: 'video' },
    { id: 'A2', name: 'lighthouse.mov', path: 'assets/lighthouse.mov', file: '/media/lighthouse.mov', duration: 12, kind: 'video', tcStart: 3600 },
  ];
  const vid = (id: string, asset: string, start: number, length: number, inSec: number, extra: Partial<FilmClip> = {}): FilmClip => ({ id, track: v, start, length, in: inSec, src: { kind: 'media', asset }, name: asset === 'A1' ? 'harbour' : 'lighthouse', ...extra });
  tl.clips.push(
    vid('c1', 'A1', 0, 50, 2),
    vid('c2', 'A2', 50, 75, 1, { trans: { kind: 'cross', frames: 10, align: 'centre' } }),
    { id: 'c3', track: a, start: 0, length: 50, in: 2, src: { kind: 'media', asset: 'A1' }, name: 'harbour' },
  );
  tl.markers.push({ id: 'm1', f: 30, name: 'Lantern lit', color: '#58a6ff' });
  const media = (c: FilmClip) => (c.src.kind === 'media' ? refs.find((r) => r.id === (c.src as { asset: string }).asset) : undefined);
  return { tl, media, refs };
}

describe('film interchange', () => {
  it('writes and reads EDLs', () => {
    const { tl, media, refs } = film();
    const edl = toEdl(tl, media);
    expect(edl).toContain('TITLE: Gallery film');
    // Source timecode from the file's own (01:00:00:00 for the lighthouse) plus the clip's in point.
    expect(edl).toMatch(/002 {2}LIGHTHOU V {5}D {4}010 01:00:01:00 01:00:04:00 01:00:02:00 01:00:05:00/);
    expect(edl).toContain('* FROM CLIP NAME: harbour.mp4');
    const im = fromEdl(edl, 25);
    expect(im.clips.filter((c) => c.kind === 'video').map((c) => [c.start, c.length, c.name])).toEqual([[0, 50, 'harbour.mp4'], [50, 75, 'lighthouse.mov']]);
    expect(im.clips.find((c) => c.name === 'lighthouse.mov')?.transition).toEqual({ frames: 10 });
    const { tl: back, missing } = buildTimeline(im, (c) => refs.find((r) => r.name === c.name));
    expect(missing).toEqual([]);
    const l = back.clips.find((c) => c.src.kind === 'media' && c.src.asset === 'A2' && c.video);
    // The file's timecode start comes off again: 1 s into the media.
    expect(l?.in).toBeCloseTo(1, 6);
    expect(back.startTc).toBe(3600 * 25);
  });

  it('writes and reads OpenTimelineIO', () => {
    const { tl, media, refs } = film();
    const text = toOtio(tl, media);
    const j = JSON.parse(text);
    expect(j.OTIO_SCHEMA).toBe('Timeline.1');
    expect(j.tracks.children.map((t: any) => t.kind)).toEqual(['Video', 'Audio']);
    expect(j.tracks.children[0].children.map((c: any) => c.OTIO_SCHEMA)).toEqual(['Clip.2', 'Transition.1', 'Clip.2']);
    const im = fromOtio(text);
    expect(im.fps).toBe(25);
    const vids = im.clips.filter((c) => c.kind === 'video');
    expect(vids.map((c) => [c.start, c.length])).toEqual([[0, 50], [50, 75]]);
    expect(vids[1].in).toBeCloseTo(1, 6);
    expect(vids[1].transition?.frames).toBe(10);
    expect(im.markers?.[0]).toMatchObject({ f: 30, name: 'Lantern lit' });
    const { tl: back } = buildTimeline(im, (c) => refs.find((r) => r.file === c.file));
    expect(back.clips.length).toBe(3);
    // Picture and sound of the same file at the same place are linked again.
    const linked = back.clips.filter((c) => c.link);
    expect(linked.length).toBe(2);
  });

  it('writes Final Cut XML and FCPXML', () => {
    const { tl, media } = film();
    const x7 = toFcp7(tl, media);
    expect(x7).toContain('<xmeml version="5">');
    expect(x7).toContain('<pathurl>file:///media/harbour.mp4</pathurl>');
    expect(x7).toContain('<transitionitem>');
    expect(x7).toContain('<name>Lantern lit</name>');
    const fx = toFcpxml(tl, media);
    expect(fx).toContain('<fcpxml version="1.9">');
    expect(fx).toContain('frameDuration="1/25s"');
    expect(fx).toMatch(/<asset-clip ref="r\d" offset="0\/25s" name="harbour" start="50\/25s" duration="50\/25s">/);
    // The sound hangs off the picture as a connected clip below it.
    expect(fx).toMatch(/lane="-1"/);
  });
});
