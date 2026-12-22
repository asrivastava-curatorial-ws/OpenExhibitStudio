// Timelines to and from other editing systems: CMX 3600 EDL, Final Cut Pro 7 XML (xmeml),
// FCPXML 1.9 and OpenTimelineIO (JSON). Media is named by file; reading matches clips to the
// film's media by file name (or brings the files in when their paths exist).

import type { FilmClip, FilmTimeline, FilmTrack } from './film';
import { clipEnd, exactFps, newTimeline, nominalFps, sourceTime, tcOf, tracksOf } from './film';
import { newId } from './model';

export interface MediaRef {
  id: string;
  name: string;
  path: string;
  /** Absolute path on this computer, when known. */
  file?: string;
  duration?: number;
  /** Seconds of the file's first frame by its timecode. */
  tcStart?: number;
  width?: number;
  height?: number;
  kind: string;
}

/** One clip of an imported timeline, before it is matched to media. */
export interface ImportedClip {
  track: number;
  kind: 'video' | 'audio';
  /** Record (timeline) frames. */
  start: number;
  length: number;
  /** Media seconds at the clip's start. */
  in: number;
  speed?: number;
  name: string;
  file?: string;
  transition?: { frames: number };
}

export interface ImportedTimeline {
  name: string;
  fps: number;
  width?: number;
  height?: number;
  startTc?: number;
  clips: ImportedClip[];
  markers?: { f: number; name: string; note?: string }[];
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function fileUrl(p: string): string {
  const norm = p.replace(/\\/g, '/');
  return 'file://' + (norm.startsWith('/') ? '' : '/') + norm.split('/').map(encodeURIComponent).join('/').replace(/%3A/g, ':');
}

function urlPath(u: string): string {
  if (!u.startsWith('file:')) return u;
  let p = decodeURIComponent(u.replace(/^file:\/\/(localhost)?/, ''));
  if (/^\/[A-Za-z]:/.test(p)) p = p.slice(1);
  return p;
}

const baseName = (p: string) => p.split(/[\\/]/).pop() ?? p;

// ---------------------------------------------------------------- EDL

/** A CMX 3600 EDL of one video track and up to four audio tracks. */
export function toEdl(tl: FilmTimeline, media: (c: FilmClip) => MediaRef | undefined, videoTrack?: string): string {
  const fps = exactFps(tl.fps);
  const v = tracksOf(tl, 'video').find((t) => t.id === videoTrack) ?? tracksOf(tl, 'video')[0];
  const audios = tracksOf(tl, 'audio').slice(0, 4);
  const lines = [`TITLE: ${tl.name}`, `FCM: ${tl.df ? 'DROP FRAME' : 'NON-DROP FRAME'}`, ''];
  const tcCfg = { fps: tl.fps, df: tl.df, startTc: 0 };
  let n = 1;
  const event = (c: FilmClip, ch: string) => {
    const m = media(c);
    const reel = (m ? baseName(m.name).replace(/\.[^.]+$/, '') : 'BL').replace(/[^A-Za-z0-9_]/g, '_').slice(0, 8).toUpperCase() || 'AX';
    const srcIn = Math.round(((m?.tcStart ?? 0) + Math.min(sourceTime(tl, c, c.start), sourceTime(tl, c, clipEnd(c)))) * fps);
    const srcLen = Math.round(Math.abs(sourceTime(tl, c, clipEnd(c)) - sourceTime(tl, c, c.start)) * fps);
    const rec = tl.startTc + c.start;
    const num = String(n++).padStart(3, '0');
    const kind = c.trans && c.trans.frames > 0 ? `D    ${String(c.trans.frames).padStart(3, '0')}` : 'C        ';
    lines.push(`${num}  ${reel.padEnd(8)} ${ch.padEnd(5)} ${kind} ${tcOf(tcCfg, srcIn)} ${tcOf(tcCfg, srcIn + Math.max(srcLen, c.length))} ${tcOf(tcCfg, rec)} ${tcOf(tcCfg, rec + c.length)}`);
    if ((c.speed ?? 1) !== 1) lines.push(`M2   ${reel.padEnd(8)}      ${((c.speed ?? 1) * nominalFps(tl.fps)).toFixed(1).padStart(5)} ${tcOf(tcCfg, srcIn)}`);
    lines.push(`* FROM CLIP NAME: ${m ? baseName(m.name) : c.name ?? 'clip'}`);
    if (m?.file) lines.push(`* SOURCE FILE: ${m.file}`);
    lines.push('');
  };
  if (v) for (const c of tl.clips.filter((x) => x.track === v.id && x.on !== false).sort((a, b) => a.start - b.start)) event(c, 'V');
  audios.forEach((a, i) => {
    for (const c of tl.clips.filter((x) => x.track === a.id && x.on !== false).sort((p, q) => p.start - q.start)) event(c, i === 0 ? 'A' : i === 1 ? 'A2' : `A${i + 1}`);
  });
  return lines.join('\n');
}

function tcToFrames(tc: string, fps: number): number {
  const p = tc.split(/[:;.]/).map(Number);
  const nom = Math.round(fps);
  return ((p[0] * 60 + p[1]) * 60 + p[2]) * nom + p[3];
}

export function fromEdl(text: string, fps: number): ImportedTimeline {
  const out: ImportedTimeline = { name: 'EDL', fps, clips: [] };
  let pending: ImportedClip | null = null;
  let first = Infinity;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('TITLE:')) out.name = line.slice(6).trim();
    const m = line.match(/^(\d{3,})\s+(\S+)\s+(\S+)\s+(C|D|W\d+|K\s?\w*)\s*(\d+)?\s+(\d\d:\d\d:\d\d[:;]\d\d)\s+(\d\d:\d\d:\d\d[:;]\d\d)\s+(\d\d:\d\d:\d\d[:;]\d\d)\s+(\d\d:\d\d:\d\d[:;]\d\d)/);
    if (m) {
      const [, , reel, ch, kind, dur, si, so, ri, ro] = m;
      const recIn = tcToFrames(ri, fps), recOut = tcToFrames(ro, fps);
      first = Math.min(first, recIn);
      const isAudio = /^A/.test(ch);
      pending = {
        track: isAudio ? Math.max(0, Number(ch.slice(1)) - 1 || 0) : 0, kind: isAudio ? 'audio' : 'video', start: recIn, length: recOut - recIn,
        in: tcToFrames(si, fps) / exactFps(fps), name: reel, transition: kind === 'D' && dur ? { frames: Number(dur) } : undefined,
      };
      void so;
      out.clips.push(pending);
      continue;
    }
    const name = line.match(/^\*\s*FROM CLIP NAME:\s*(.+)$/i);
    if (name && pending) pending.name = name[1].trim();
    const file = line.match(/^\*\s*SOURCE FILE:\s*(.+)$/i);
    if (file && pending) pending.file = file[1].trim();
    const m2 = line.match(/^M2\s+\S+\s+(-?[\d.]+)/);
    if (m2 && pending) pending.speed = Number(m2[1]) / nominalFps(fps);
  }
  // Records from the first event's timecode.
  if (Number.isFinite(first)) {
    out.startTc = first;
    for (const c of out.clips) c.start -= first;
  }
  // Source timecodes: kept as seconds from 00:00:00:00; matching subtracts each file's own start.
  return out;
}

// ---------------------------------------------------------------- Final Cut Pro 7 XML

export function toFcp7(tl: FilmTimeline, media: (c: FilmClip) => MediaRef | undefined): string {
  const fps = exactFps(tl.fps);
  const tb = nominalFps(tl.fps);
  const ntsc = Math.abs(fps - tb) > 1e-6 ? 'TRUE' : 'FALSE';
  const rate = `<rate><timebase>${tb}</timebase><ntsc>${ntsc}</ntsc></rate>`;
  const files = new Map<string, string>();
  const fileXml = (m: MediaRef) => {
    if (files.has(m.id)) return `<file id="${files.get(m.id)}"/>`;
    const id = `file-${files.size + 1}`;
    files.set(m.id, id);
    const dur = Math.round((m.duration ?? 0) * fps);
    return `<file id="${id}"><name>${esc(baseName(m.name))}</name><pathurl>${esc(fileUrl(m.file ?? m.path))}</pathurl>${rate}<duration>${dur}</duration><media>${m.kind !== 'audio' ? `<video><samplecharacteristics><width>${m.width ?? tl.width}</width><height>${m.height ?? tl.height}</height></samplecharacteristics></video>` : ''}${m.kind !== 'image' ? '<audio><channelcount>2</channelcount></audio>' : ''}</media></file>`;
  };
  const track = (t: FilmTrack) => {
    const items = tl.clips.filter((c) => c.track === t.id && c.on !== false).sort((a, b) => a.start - b.start).map((c, i) => {
      const m = media(c);
      const a = Math.round(Math.min(sourceTime(tl, c, c.start), sourceTime(tl, c, clipEnd(c))) * fps);
      const b = a + Math.round(Math.abs(sourceTime(tl, c, clipEnd(c)) - sourceTime(tl, c, c.start)) * fps);
      const speed = (c.speed ?? 1) !== 1 ? `<filter><effect><name>Time Remap</name><effectid>timeremap</effectid><parameter><parameterid>speed</parameterid><value>${((c.speed ?? 1) * 100).toFixed(2)}</value></parameter></effect></filter>` : '';
      const trans = c.trans && c.trans.frames > 0 ? `<transitionitem>${rate}<start>${c.start - Math.floor(c.trans.frames / 2)}</start><end>${c.start + Math.ceil(c.trans.frames / 2)}</end><alignment>center</alignment><effect><name>Cross Dissolve</name><effectid>Cross Dissolve</effectid><effecttype>transition</effecttype><mediatype>${t.kind}</mediatype></effect></transitionitem>` : '';
      return `${trans}<clipitem id="${t.kind}-${t.id}-${i}"><name>${esc(c.name ?? (m ? baseName(m.name) : 'clip'))}</name><duration>${Math.round((m?.duration ?? 0) * fps)}</duration>${rate}<start>${c.start}</start><end>${clipEnd(c)}</end><in>${a}</in><out>${Math.max(b, a + c.length)}</out>${m ? fileXml(m) : ''}${speed}</clipitem>`;
    });
    return `<track>${items.join('')}</track>`;
  };
  const markers = tl.markers.map((m) => `<marker><name>${esc(m.name)}</name><comment>${esc(m.note ?? '')}</comment><in>${m.f}</in><out>-1</out></marker>`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE xmeml>
<xmeml version="5"><sequence id="sequence-1"><name>${esc(tl.name)}</name><duration>${Math.max(0, ...tl.clips.map(clipEnd))}</duration>${rate}<timecode>${rate}<frame>${tl.startTc}</frame><displayformat>${tl.df ? 'DF' : 'NDF'}</displayformat></timecode>${markers}<media><video><format><samplecharacteristics><width>${tl.width}</width><height>${tl.height}</height></samplecharacteristics></format>${tracksOf(tl, 'video').map(track).join('')}</video><audio>${tracksOf(tl, 'audio').map(track).join('')}</audio></media></sequence></xmeml>
`;
}

function el(root: Element | Document, name: string): Element | null {
  return root.getElementsByTagName(name)[0] ?? null;
}
function kids(root: Element, name: string): Element[] {
  return Array.from(root.children).filter((x) => x.tagName === name);
}
const txt = (root: Element | null, name: string) => (root ? el(root, name)?.textContent?.trim() ?? '' : '');

export function fromFcp7(xml: string): ImportedTimeline {
  const d = new DOMParser().parseFromString(xml, 'application/xml');
  const seq = el(d, 'sequence');
  if (!seq) throw new Error('No sequence in the XML');
  const rate = kids(seq, 'rate')[0];
  const tb = Number(txt(rate, 'timebase')) || 25;
  const fps = txt(rate, 'ntsc') === 'TRUE' ? (tb * 1000) / 1001 : tb;
  const out: ImportedTimeline = { name: kids(seq, 'name')[0]?.textContent ?? 'Sequence', fps: Math.round(fps * 1000) / 1000, clips: [], markers: [] };
  const fmt = el(seq, 'samplecharacteristics');
  out.width = Number(txt(fmt, 'width')) || undefined;
  out.height = Number(txt(fmt, 'height')) || undefined;
  const files = new Map<string, { name: string; file?: string }>();
  for (const f of Array.from(d.getElementsByTagName('file'))) {
    const id = f.getAttribute('id') ?? '';
    if (f.children.length) files.set(id, { name: txt(f, 'name'), file: txt(f, 'pathurl') ? urlPath(txt(f, 'pathurl')) : undefined });
  }
  const media = el(seq, 'media');
  for (const kind of ['video', 'audio'] as const) {
    const sec = media ? kids(media, kind)[0] : null;
    if (!sec) continue;
    kids(sec, 'track').forEach((tr, ti) => {
      for (const ci of kids(tr, 'clipitem')) {
        const start = Number(txt(ci, 'start')), end = Number(txt(ci, 'end'));
        if (start < 0 || end <= start) continue;
        const fileEl = kids(ci, 'file')[0];
        const ref = files.get(fileEl?.getAttribute('id') ?? '') ?? { name: txt(ci, 'name') };
        const speedEl = Array.from(ci.getElementsByTagName('parameter')).find((p) => txt(p, 'parameterid') === 'speed');
        out.clips.push({ track: ti, kind, start, length: end - start, in: Number(txt(ci, 'in')) / fps, name: ref.name || txt(ci, 'name'), file: ref.file, speed: speedEl ? Number(txt(speedEl, 'value')) / 100 : undefined });
      }
      for (const t of kids(tr, 'transitionitem')) {
        const s = Number(txt(t, 'start')), e = Number(txt(t, 'end'));
        const into = out.clips.filter((c) => c.kind === kind && c.track === ti).find((c) => c.start >= s && c.start <= e);
        if (into) into.transition = { frames: e - s };
      }
    });
  }
  for (const m of kids(seq, 'marker')) out.markers!.push({ f: Number(txt(m, 'in')), name: txt(m, 'name'), note: txt(m, 'comment') || undefined });
  return out;
}

// ---------------------------------------------------------------- FCPXML

function rt(frames: number, fps: number): string {
  // Rational seconds: frames × frame duration.
  const den = Math.abs(fps - Math.round(fps)) > 1e-6 ? Math.round(fps * 1001 / 1000) * 1000 : Math.round(fps);
  const num = Math.abs(fps - Math.round(fps)) > 1e-6 ? frames * 1001 : frames;
  return `${num}/${den}s`;
}

function parseRt(v: string | null): number {
  if (!v) return 0;
  const m = v.match(/^(-?\d+)(?:\/(\d+))?s$/);
  return m ? Number(m[1]) / Number(m[2] ?? 1) : Number(v) || 0;
}

export function toFcpxml(tl: FilmTimeline, media: (c: FilmClip) => MediaRef | undefined): string {
  const fps = exactFps(tl.fps);
  const fd = rt(1, fps);
  const assets = new Map<string, MediaRef>();
  for (const c of tl.clips) {
    const m = media(c);
    if (m) assets.set(m.id, m);
  }
  const ids = new Map([...assets.keys()].map((k, i) => [k, `r${i + 2}`]));
  const res = [`<format id="r1" frameDuration="${fd}" width="${tl.width}" height="${tl.height}"/>`, ...[...assets.values()].map((m) =>
    `<asset id="${ids.get(m.id)}" name="${esc(baseName(m.name).replace(/\.[^.]+$/, ''))}" start="0s" duration="${rt(Math.round((m.duration ?? 0) * fps), fps)}" hasVideo="${m.kind !== 'audio' ? 1 : 0}" hasAudio="${m.kind !== 'image' ? 1 : 0}" format="r1"><media-rep kind="original-media" src="${esc(fileUrl(m.file ?? m.path))}"/></asset>`)];
  const v = tracksOf(tl, 'video'), a = tracksOf(tl, 'audio');
  const primary = v[0];
  const spineClips = primary ? tl.clips.filter((c) => c.track === primary.id && c.on !== false).sort((x, y) => x.start - y.start) : [];
  const clipXml = (c: FilmClip, lane?: number, offset?: number, inner = '') => {
    const m = media(c);
    const srcStart = Math.round(Math.min(sourceTime(tl, c, c.start), sourceTime(tl, c, clipEnd(c))) * fps);
    const attrs = `${lane !== undefined ? ` lane="${lane}"` : ''} offset="${rt(offset ?? c.start, fps)}" name="${esc(c.name ?? 'clip')}" start="${rt(srcStart, fps)}" duration="${rt(c.length, fps)}"`;
    if (!m) return `<gap${attrs}>${inner}</gap>`;
    const speed = (c.speed ?? 1) !== 1 ? `<timeMap><timept time="0s" value="0s" interp="linear"/><timept time="${rt(c.length, fps)}" value="${rt(Math.round(c.length * (c.speed ?? 1)), fps)}" interp="linear"/></timeMap>` : '';
    return `<asset-clip ref="${ids.get(m.id)}"${attrs}${lane !== undefined && m.kind === 'audio' ? ' audioRole="dialogue"' : ''}>${speed}${inner}</asset-clip>`;
  };
  // The spine: V1 with gaps; other tracks hang off it as lanes (connected clips).
  let at = 0;
  const parts: string[] = [];
  const others = tl.clips.filter((c) => c.track !== primary?.id && c.on !== false);
  const attach = (from: number, to: number, parentStart: number, parentSrc: number) => others.filter((c) => c.start >= from && c.start < to).map((c) => {
    const tIdx = v.findIndex((t) => t.id === c.track);
    const lane = tIdx > 0 ? tIdx : -(a.findIndex((t) => t.id === c.track) + 1);
    return clipXml(c, lane, parentSrc + (c.start - parentStart));
  }).join('');
  for (const c of spineClips) {
    if (c.start > at) {
      parts.push(`<gap offset="${rt(at, fps)}" start="0s" duration="${rt(c.start - at, fps)}">${attach(at, c.start, at, 0)}</gap>`);
    }
    const srcStart = Math.round(Math.min(sourceTime(tl, c, c.start), sourceTime(tl, c, clipEnd(c))) * fps);
    parts.push(clipXml(c, undefined, undefined, attach(c.start, clipEnd(c), c.start, srcStart)));
    at = clipEnd(c);
  }
  const end = Math.max(0, ...tl.clips.map(clipEnd));
  if (end > at) parts.push(`<gap offset="${rt(at, fps)}" start="0s" duration="${rt(end - at, fps)}">${attach(at, end + 1, at, 0)}</gap>`);
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE fcpxml>
<fcpxml version="1.9"><resources>${res.join('')}</resources><library><event name="${esc(tl.name)}"><project name="${esc(tl.name)}"><sequence format="r1" tcStart="${rt(tl.startTc, fps)}" duration="${rt(end, fps)}"><spine>${parts.join('')}</spine></sequence></project></event></library></fcpxml>
`;
}

export function fromFcpxml(xml: string): ImportedTimeline {
  const d = new DOMParser().parseFromString(xml, 'application/xml');
  const seq = el(d, 'sequence');
  if (!seq) throw new Error('No sequence in the FCPXML');
  const formats = new Map(Array.from(d.getElementsByTagName('format')).map((f) => [f.getAttribute('id') ?? '', f]));
  const fmt = formats.get(seq.getAttribute('format') ?? '');
  const fd = parseRt(fmt?.getAttribute('frameDuration') ?? '1/25s');
  const fps = Math.round((1 / fd) * 1000) / 1000;
  const assets = new Map(Array.from(d.getElementsByTagName('asset')).map((a) => [a.getAttribute('id') ?? '', { name: a.getAttribute('name') ?? '', file: urlPath(el(a, 'media-rep')?.getAttribute('src') ?? a.getAttribute('src') ?? '') || undefined }]));
  const out: ImportedTimeline = { name: el(d, 'project')?.getAttribute('name') ?? 'Project', fps, clips: [], width: Number(fmt?.getAttribute('width')) || undefined, height: Number(fmt?.getAttribute('height')) || undefined };
  const toF = (s: number) => Math.round(s * fps);
  const walk = (node: Element, parentOffset: number, parentStart: number, lane: number) => {
    for (const c of Array.from(node.children)) {
      const tag = c.tagName;
      if (!['asset-clip', 'clip', 'gap', 'video', 'audio', 'ref-clip'].includes(tag)) continue;
      const offset = parseRt(c.getAttribute('offset'));
      const start = parseRt(c.getAttribute('start'));
      const dur = parseRt(c.getAttribute('duration'));
      const myLane = c.hasAttribute('lane') ? Number(c.getAttribute('lane')) : lane;
      const recStart = parentOffset + (offset - parentStart);
      if (tag !== 'gap') {
        const ref = assets.get(c.getAttribute('ref') ?? '');
        out.clips.push({ track: Math.abs(myLane), kind: myLane < 0 ? 'audio' : 'video', start: toF(recStart), length: toF(dur), in: start, name: c.getAttribute('name') ?? ref?.name ?? 'clip', file: ref?.file });
        if (myLane === 0 && ref) out.clips.push({ track: 0, kind: 'audio', start: toF(recStart), length: toF(dur), in: start, name: c.getAttribute('name') ?? ref.name, file: ref.file });
      }
      walk(c, recStart, start, myLane);
    }
  };
  const spine = el(seq, 'spine');
  if (spine) walk(spine, 0, 0, 0);
  return out;
}

// ---------------------------------------------------------------- OpenTimelineIO

export function toOtio(tl: FilmTimeline, media: (c: FilmClip) => MediaRef | undefined): string {
  const fps = exactFps(tl.fps);
  const R = (v: number) => ({ OTIO_SCHEMA: 'RationalTime.1', rate: fps, value: v });
  const range = (start: number, dur: number) => ({ OTIO_SCHEMA: 'TimeRange.1', start_time: R(start), duration: R(dur) });
  const track = (t: FilmTrack) => {
    const children: unknown[] = [];
    let at = 0;
    for (const c of tl.clips.filter((x) => x.track === t.id && x.on !== false).sort((a, b) => a.start - b.start)) {
      if (c.start > at) children.push({ OTIO_SCHEMA: 'Gap.1', name: '', source_range: range(0, c.start - at), effects: [], markers: [], metadata: {} });
      if (c.trans && c.trans.frames > 0 && children.length) {
        const half = Math.floor(c.trans.frames / 2);
        children.push({ OTIO_SCHEMA: 'Transition.1', name: 'Cross Dissolve', transition_type: 'SMPTE_Dissolve', in_offset: R(half), out_offset: R(c.trans.frames - half), metadata: {} });
      }
      const m = media(c);
      const srcStart = Math.round(Math.min(sourceTime(tl, c, c.start), sourceTime(tl, c, clipEnd(c))) * fps);
      children.push({
        OTIO_SCHEMA: 'Clip.2', name: c.name ?? (m ? baseName(m.name) : 'clip'), source_range: range(srcStart, c.length),
        media_references: { DEFAULT_MEDIA: m ? { OTIO_SCHEMA: 'ExternalReference.1', target_url: fileUrl(m.file ?? m.path), available_range: m.duration ? range(0, Math.round(m.duration * fps)) : null, metadata: {} } : { OTIO_SCHEMA: 'MissingReference.1', metadata: {} } },
        active_media_reference_key: 'DEFAULT_MEDIA',
        effects: (c.speed ?? 1) !== 1 ? [{ OTIO_SCHEMA: 'LinearTimeWarp.1', name: 'speed', effect_name: 'LinearTimeWarp', time_scalar: c.speed ?? 1, metadata: {} }] : [],
        markers: (c.markers ?? []).map((mk) => ({ OTIO_SCHEMA: 'Marker.2', name: mk.name, marked_range: range(srcStart + mk.f, 0), color: 'BLUE', comment: mk.note ?? '', metadata: {} })),
        metadata: {},
      });
      at = clipEnd(c);
    }
    return { OTIO_SCHEMA: 'Track.1', name: t.name, kind: t.kind === 'audio' ? 'Audio' : 'Video', children, source_range: null, effects: [], markers: [], metadata: {} };
  };
  const doc = {
    OTIO_SCHEMA: 'Timeline.1', name: tl.name, global_start_time: R(tl.startTc), metadata: { width: tl.width, height: tl.height },
    tracks: {
      OTIO_SCHEMA: 'Stack.1', name: 'tracks', source_range: null, effects: [], metadata: {},
      markers: tl.markers.map((m) => ({ OTIO_SCHEMA: 'Marker.2', name: m.name, marked_range: range(m.f, m.len ?? 0), color: 'BLUE', comment: m.note ?? '', metadata: {} })),
      children: [...tracksOf(tl, 'video').map(track), ...tracksOf(tl, 'audio').map(track)],
    },
  };
  return JSON.stringify(doc, null, 2);
}

export function fromOtio(text: string): ImportedTimeline {
  const d = JSON.parse(text);
  const tlNode = d.OTIO_SCHEMA?.startsWith('SerializableCollection') ? d.children?.find((x: any) => x.OTIO_SCHEMA?.startsWith('Timeline')) : d;
  if (!tlNode?.tracks) throw new Error('No timeline in the file');
  const tracks: any[] = tlNode.tracks.children ?? [];
  const rateOf = (r: any) => r?.rate ?? 24;
  let fps = 24;
  for (const t of tracks) for (const c of t.children ?? []) if (c.source_range) { fps = rateOf(c.source_range.duration); break; }
  const out: ImportedTimeline = { name: tlNode.name ?? 'Timeline', fps, clips: [], width: tlNode.metadata?.width, height: tlNode.metadata?.height, markers: [] };
  const v = (x: any) => (x ? (x.value / rateOf(x)) * fps : 0);
  const kinds = { video: 0, audio: 0 };
  for (const t of tracks) {
    const kind = t.kind === 'Audio' ? 'audio' : 'video';
    const index = kinds[kind]++;
    let at = 0;
    let pendingTrans = 0;
    for (const c of t.children ?? []) {
      const schema: string = c.OTIO_SCHEMA ?? '';
      if (schema.startsWith('Transition')) {
        pendingTrans = Math.round(v(c.in_offset) + v(c.out_offset));
        continue;
      }
      const dur = Math.round(v(c.source_range?.duration));
      if (schema.startsWith('Clip')) {
        const ref = c.media_references?.[c.active_media_reference_key ?? 'DEFAULT_MEDIA'] ?? c.media_reference;
        const url: string = ref?.target_url ?? '';
        const warp = (c.effects ?? []).find((e: any) => e.OTIO_SCHEMA?.startsWith('LinearTimeWarp'));
        out.clips.push({ track: index, kind, start: at, length: dur, in: v(c.source_range?.start_time) / fps, name: c.name ?? baseName(url), file: url ? urlPath(url) : undefined, speed: warp?.time_scalar, transition: pendingTrans ? { frames: pendingTrans } : undefined });
        pendingTrans = 0;
      }
      at += dur;
    }
  }
  for (const m of tlNode.tracks.markers ?? []) out.markers!.push({ f: Math.round(v(m.marked_range?.start_time)), name: m.name ?? '', note: m.comment || undefined });
  return out;
}

// ---------------------------------------------------------------- making a timeline

/**
 * A film timeline of an imported one. `match` finds the film's media for a clip (by file name or
 * path); clips it cannot find are listed in `missing` and left out.
 */
export function buildTimeline(im: ImportedTimeline, match: (c: ImportedClip) => MediaRef | undefined, width = 1920, height = 1080): { tl: FilmTimeline; missing: string[] } {
  const tl = newTimeline(im.name, im.width ?? width, im.height ?? height, im.fps);
  tl.tracks = [];
  if (im.startTc !== undefined) tl.startTc = im.startTc;
  const ensure = (kind: 'video' | 'audio', i: number) => {
    const list = tracksOf(tl, kind);
    while (list.length <= i) {
      const t: FilmTrack = { id: newId('T'), kind, name: `${kind === 'video' ? 'V' : 'A'}${list.length + 1}`, on: true, ...(kind === 'audio' ? { channels: 2, strip: { gain: 0, pan: 0 } } : {}) };
      tl.tracks.push(t);
      list.push(t);
    }
    return list[i].id;
  };
  ensure('video', 0);
  ensure('audio', 0);
  const missing = new Set<string>();
  for (const c of im.clips) {
    const m = match(c);
    if (!m) {
      missing.add(c.file ?? c.name);
      continue;
    }
    const track = ensure(c.kind, c.track);
    const inSec = c.in - (m.tcStart && c.in >= m.tcStart ? m.tcStart : 0);
    const clip: FilmClip = {
      id: newId('C'), track, start: c.start, length: Math.max(1, c.length), in: Math.max(0, inSec), src: { kind: 'media', asset: m.id }, name: c.name,
      ...(c.kind === 'video' ? { video: { zoom: [1, 1], pos: [0, 0], rot: 0, anchor: [0, 0], crop: [0, 0, 0, 0], opacity: 1, blend: 'normal', fit: 'fit', retime: 'nearest' } } : { audio: { gain: 0, pan: 0 } }),
      ...(c.speed && c.speed !== 1 ? { speed: c.speed } : {}),
      ...(c.transition ? { trans: { kind: c.kind === 'audio' ? 'cross3' : 'cross', frames: c.transition.frames, align: 'centre' as const } } : {}),
    };
    tl.clips.push(clip);
  }
  // Video and its sound from the same file at the same place are linked.
  for (const v of tl.clips) {
    if (tracksOf(tl, 'video').every((t) => t.id !== v.track)) continue;
    const a = tl.clips.find((x) => x !== v && !x.link && x.start === v.start && x.length === v.length && x.src.kind === 'media' && v.src.kind === 'media' && x.src.asset === v.src.asset && tracksOf(tl, 'audio').some((t) => t.id === x.track));
    if (a && !v.link) {
      const k = newId('K');
      v.link = k;
      a.link = k;
    }
  }
  tl.markers = (im.markers ?? []).map((m) => ({ id: newId('MK'), f: m.f, name: m.name, note: m.note, color: '#58a6ff' }));
  return { tl, missing: [...missing] };
}
