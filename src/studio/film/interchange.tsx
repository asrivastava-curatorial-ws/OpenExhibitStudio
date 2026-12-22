// Import and export of timelines (EDL, Final Cut Pro 7 XML, FCPXML, OpenTimelineIO) and subtitles
// (SRT, WebVTT), from the Film top bar.

import { useState } from 'preact/hooks';
import type { FilmClip, FilmTimeline } from '../../shared/film';
import { exactFps, flattenMulticam, parseSubtitles, subtitleClips, subtitleCues, toSrt, toVtt, tracksOf, addTrack } from '../../shared/film';
import {
  buildTimeline, fromEdl, fromFcp7, fromFcpxml, fromOtio, toEdl, toFcp7, toFcpxml, toOtio, type ImportedClip, type ImportedTimeline, type MediaRef,
} from '../../shared/film-interchange';
import { saveFile } from '../../shared/api';
import { newId } from '../../shared/model';
import { errorToast, promptBox, toast } from '../../ui/kit';
import { ContextMenu, type Menu } from '../mixer/grid';
import { importPaths } from '../media-import';
import { doc, project } from '../state';
import { changeFilm, changeTl, film, openTimeline, timeline } from './state';
import { addToPool } from './pool';

/** What other systems need to know of a clip's file. */
function mediaOf(c: FilmClip): MediaRef | undefined {
  if (c.src.kind !== 'media') return undefined;
  const a = doc.value?.assets[c.src.asset];
  if (!a) return undefined;
  const dir = project.value?.dir;
  const tc = a.media?.timecode;
  let tcStart: number | undefined;
  if (tc) {
    const p = tc.split(/[:;]/).map(Number);
    const nom = Math.round(a.media?.video?.fps ?? 25);
    tcStart = p[0] * 3600 + p[1] * 60 + p[2] + p[3] / nom;
  }
  return { id: a.id, name: a.name, path: a.path, file: dir ? `${dir.replace(/[\\/]+$/, '')}/${a.path}` : undefined, duration: a.duration, tcStart, width: a.width, height: a.height, kind: a.kind };
}

/** Asks for a file and reads its text. */
function readText(_title: string, ext: string[]): Promise<{ text: string; path: string } | null> {
  return new Promise((done) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = ext.map((e) => `.${e}`).join(',');
    input.onchange = async () => {
      const f = input.files?.[0];
      done(f ? { text: await f.text(), path: f.name } : null);
    };
    input.click();
  });
}

async function importTimeline(kind: 'edl' | 'xml' | 'fcpxml' | 'otio') {
  const f = film();
  if (!f) return;
  const ext = { edl: ['edl'], xml: ['xml'], fcpxml: ['fcpxml', 'xml'], otio: ['otio', 'json'] }[kind];
  const got = await readText(`Open ${kind === 'edl' ? 'an EDL' : kind === 'xml' ? 'a Final Cut Pro 7 XML' : kind === 'fcpxml' ? 'an FCPXML' : 'an OpenTimelineIO'} file`, ext);
  if (!got?.text) return;
  try {
    const im: ImportedTimeline = kind === 'edl' ? fromEdl(got.text, f.settings.fps) : kind === 'xml' ? fromFcp7(got.text) : kind === 'fcpxml' ? fromFcpxml(got.text) : fromOtio(got.text);
    await matchAndBuild(im);
  } catch (e) {
    errorToast(e);
  }
}

/** Finds each clip's media: in the film by file name, else the file itself when its path exists. */
async function matchAndBuild(im: ImportedTimeline) {
  const f = film()!;
  const assets = Object.values(doc.value?.assets ?? {});
  const byName = new Map(assets.map((a) => [a.name.toLowerCase(), a]));
  const stem = (n: string) => n.toLowerCase().replace(/\.[^.]+$/, '');
  const byStem = new Map(assets.map((a) => [stem(a.name), a]));
  // Files named by path that the film does not have yet: brought in.
  const wanted = [...new Set(im.clips.map((c) => c.file).filter((x): x is string => !!x && /^([A-Za-z]:)?[\\/]/.test(x)))].filter((p) => !byName.has((p.split(/[\\/]/).pop() ?? '').toLowerCase()));
  if (wanted.length) {
    const added = await importPaths(wanted).catch(() => []);
    addToPool(added.map((a) => a.id));
    for (const a of added) {
      byName.set(a.name.toLowerCase(), a);
      byStem.set(stem(a.name), a);
    }
  }
  const match = (c: ImportedClip): MediaRef | undefined => {
    const n = (c.file?.split(/[\\/]/).pop() ?? c.name).toLowerCase();
    const a = byName.get(n) ?? byStem.get(stem(n)) ?? byStem.get(stem(c.name));
    if (!a) return undefined;
    const ref = mediaOf({ id: '', track: '', start: 0, length: 1, in: 0, src: { kind: 'media', asset: a.id } });
    return ref;
  };
  const { tl, missing } = buildTimeline(im, match, f.settings.width, f.settings.height);
  changeFilm((x) => {
    x.timelines.push(tl);
    x.pool.push({ id: newId('P'), bin: x.bins[0].id, kind: 'timeline', name: tl.name, timeline: tl.id });
  }, 'import-timeline');
  openTimeline(tl.id);
  toast(`Imported “${tl.name}”: ${tl.clips.length} clips${missing.length ? `; ${missing.length} files were not found (${missing.slice(0, 4).join(', ')}${missing.length > 4 ? ' …' : ''})` : ''}`, missing.length ? 'warn' : 'ok', 8000);
}

async function exportTimeline(kind: 'edl' | 'xml' | 'fcpxml' | 'otio') {
  const open = timeline();
  if (!open) return;
  // Multicam clips go out as clips of the media their angle shows.
  const tl = flattenMulticam(open, film()?.multicams ?? []);
  const text = kind === 'edl' ? toEdl(tl, mediaOf) : kind === 'xml' ? toFcp7(tl, mediaOf) : kind === 'fcpxml' ? toFcpxml(tl, mediaOf) : toOtio(tl, mediaOf);
  const ext = { edl: 'edl', xml: 'xml', fcpxml: 'fcpxml', otio: 'otio' }[kind];
  const where = await saveFile(`${tl.name}.${ext}`, new Blob([text], { type: 'text/plain' }), [{ name: ext.toUpperCase(), ext: [ext] }], 'Export the timeline');
  if (where) toast(`Saved ${where}`, 'ok');
}

async function exportSubtitles(tl: FilmTimeline, format: 'srt' | 'vtt') {
  const tracks = tracksOf(tl, 'subtitle');
  if (!tracks.length) return toast('The timeline has no subtitle track', 'warn');
  for (const t of tracks) {
    const cues = subtitleCues(tl, t.id, t.lang ?? 'en');
    const text = format === 'srt' ? toSrt(cues) : toVtt(cues);
    await saveFile(`${tl.name}${t.lang ? `.${t.lang}` : ''}.${format}`, new Blob([text], { type: 'text/plain' }), [{ name: format.toUpperCase(), ext: [format] }], 'Save the subtitles');
  }
}

async function importSubtitles() {
  const tl = timeline();
  if (!tl) return;
  const got = await readText('Open subtitles', ['srt', 'vtt']);
  if (!got?.text) return;
  const lang = (await promptBox('Language of these subtitles (a code such as en, hi, kn)', 'en')) || 'en';
  const cues = parseSubtitles(got.text);
  if (!cues.length) return toast('No subtitles found in the file', 'warn');
  changeTl((t) => {
    const track = addTrack(t, 'subtitle');
    track.lang = lang;
    track.name = `Subtitles ${lang}`;
    t.clips.push(...subtitleClips(t, track.id, cues, lang));
  }, 'subtitles');
  toast(`${cues.length} subtitles on a new track`, 'ok');
  void exactFps;
}

export function InterchangeMenu() {
  const [menu, setMenu] = useState<Menu | null>(null);
  const tl = timeline();
  return (
    <>
      <button class="ghost small" title="Import or export timelines and subtitles" onClick={(e) => setMenu({
        x: e.clientX, y: e.clientY + 10, items: [
          { label: 'Import a timeline: EDL…', run: () => void importTimeline('edl') },
          { label: 'Import a timeline: Final Cut Pro 7 XML…', run: () => void importTimeline('xml') },
          { label: 'Import a timeline: FCPXML…', run: () => void importTimeline('fcpxml') },
          { label: 'Import a timeline: OpenTimelineIO…', run: () => void importTimeline('otio') },
          { label: 'Import subtitles (SRT, WebVTT)…', run: () => void importSubtitles() },
          'sep',
          { label: 'Export this timeline: EDL…', run: () => void exportTimeline('edl'), disabled: !tl },
          { label: 'Export this timeline: Final Cut Pro 7 XML…', run: () => void exportTimeline('xml'), disabled: !tl },
          { label: 'Export this timeline: FCPXML…', run: () => void exportTimeline('fcpxml'), disabled: !tl },
          { label: 'Export this timeline: OpenTimelineIO…', run: () => void exportTimeline('otio'), disabled: !tl },
          { label: 'Export subtitles: SRT…', run: () => tl && void exportSubtitles(tl, 'srt'), disabled: !tl },
          { label: 'Export subtitles: WebVTT…', run: () => tl && void exportSubtitles(tl, 'vtt'), disabled: !tl },
        ],
      })}>⇅ Interchange</button>
      <ContextMenu menu={menu} onClose={() => setMenu(null)} />
    </>
  );
}
