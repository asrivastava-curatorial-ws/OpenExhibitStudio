// The Deliver page: render settings (presets for players, the web, editing systems and exhibits),
// the timeline viewer, and the render queue. Frames are drawn exactly (every frame waited for),
// read back and streamed to FFmpeg in the core with the mixed sound; without FFmpeg the viewer's
// own encoders write MP4 or WebM. Renders into the exhibit's media become media to use anywhere.

import { signal } from '@preact/signals';
import { useEffect, useState } from 'preact/hooks';
import type { FilmTimeline, RenderFormat, RenderJob, RenderSettings } from '../../shared/film';
import { defaultRender, exactFps, subtitleCues, tcOf, timelineEnd, toSrt, toVtt, tracksOf } from '../../shared/film';
import { api, dialog, saveFile } from '../../shared/api';
import { newId } from '../../shared/model';
import { Check, Field, Num, Select, Text, errorToast, toast } from '../../ui/kit';
import { encodeVideo, videoSupport, type FrameSource } from '../../engine/anim/movie';
import { renderMix, mixdown } from '../../engine/film/audio';
import { RATE, encodeWav, interleave } from '../../engine/film/dsp';
import { FilmRenderer } from '../../engine/film/render';
import { importFiles, register } from '../media-import';
import { changeFilm, engine, film, sound, stopPlay, timeline } from './state';
import { addToPool } from './pool';
import { Timeline } from './timeline';
import { Viewer } from './viewer';
import { tools } from './workspace';

interface Preset { id: string; name: string; group: string; s: Partial<RenderSettings> }

export const PRESETS: Preset[] = [
  { id: 'master', name: 'H.264 master (high quality)', group: 'Players', s: { format: 'mp4', codec: 'h264', quality: 'best', bitDepth: 8, audio: { on: true, codec: 'aac', bitrate: 320, channels: 2, rate: 48000 } } },
  { id: 'kiosk', name: 'Exhibit kiosks and screens (H.264)', group: 'Exhibits', s: { format: 'mp4', codec: 'h264', quality: 'high', bitDepth: 8 } },
  { id: 'hap', name: 'HAP for big screens and projection', group: 'Exhibits', s: { format: 'mov', codec: 'hap', quality: 'best', bitDepth: 8, audio: { on: true, codec: 'pcm16', bitrate: 0, channels: 2, rate: 48000 } } },
  { id: 'hapq', name: 'HAP Q (finer detail)', group: 'Exhibits', s: { format: 'mov', codec: 'hap-q', quality: 'best', bitDepth: 8, audio: { on: true, codec: 'pcm16', bitrate: 0, channels: 2, rate: 48000 } } },
  { id: 'hapa', name: 'HAP Alpha (with transparency)', group: 'Exhibits', s: { format: 'mov', codec: 'hap-alpha', quality: 'best', bitDepth: 8 } },
  { id: 'web1080', name: 'Web 1080p (H.264)', group: 'Web', s: { format: 'mp4', codec: 'h264', width: 1920, height: 1080, quality: 'high' } },
  { id: 'web4k', name: 'Web 4K (H.265)', group: 'Web', s: { format: 'mp4', codec: 'h265', width: 3840, height: 2160, quality: 'high', bitDepth: 10 } },
  { id: 'webm', name: 'WebM (VP9)', group: 'Web', s: { format: 'webm', codec: 'vp9', quality: 'high', audio: { on: true, codec: 'opus', bitrate: 192, channels: 2, rate: 48000 } } },
  { id: 'av1', name: 'AV1 (small files)', group: 'Web', s: { format: 'mp4', codec: 'av1', quality: 'high', bitDepth: 10 } },
  { id: 'prores-hq', name: 'ProRes 422 HQ', group: 'Editing systems', s: { format: 'mov', codec: 'prores-hq', quality: 'best', bitDepth: 10, audio: { on: true, codec: 'pcm24', bitrate: 0, channels: 2, rate: 48000 } } },
  { id: 'prores-4444', name: 'ProRes 4444 (with transparency)', group: 'Editing systems', s: { format: 'mov', codec: 'prores-4444', quality: 'best', bitDepth: 10, audio: { on: true, codec: 'pcm24', bitrate: 0, channels: 2, rate: 48000 } } },
  { id: 'prores-proxy', name: 'ProRes Proxy (offline editing)', group: 'Editing systems', s: { format: 'mov', codec: 'prores-proxy', quality: 'medium', bitDepth: 10 } },
  { id: 'dnxhr', name: 'DNxHR HQX in MXF', group: 'Editing systems', s: { format: 'mxf', codec: 'dnxhr-hqx', quality: 'best', bitDepth: 10, audio: { on: true, codec: 'pcm24', bitrate: 0, channels: 2, rate: 48000 } } },
  { id: 'ffv1', name: 'FFV1 lossless (archive)', group: 'Archive', s: { format: 'mkv', codec: 'ffv1', quality: 'best', bitDepth: 10, audio: { on: true, codec: 'flac', bitrate: 0, channels: 2, rate: 48000 } } },
  { id: 'png', name: 'PNG sequence (16-bit, transparency)', group: 'Pictures', s: { format: 'png', codec: 'png', bitDepth: 16 } },
  { id: 'tiff', name: 'TIFF sequence (16-bit)', group: 'Pictures', s: { format: 'tiff', codec: 'tiff', bitDepth: 16 } },
  { id: 'dpx', name: 'DPX sequence (10-bit)', group: 'Pictures', s: { format: 'dpx', codec: 'dpx', bitDepth: 10 } },
  { id: 'exr', name: 'OpenEXR sequence (float)', group: 'Pictures', s: { format: 'exr', codec: 'exr', bitDepth: 16 } },
  { id: 'jpeg', name: 'JPEG sequence', group: 'Pictures', s: { format: 'jpeg', codec: 'jpeg', bitDepth: 8 } },
  { id: 'wav', name: 'Sound: WAV 24-bit', group: 'Sound', s: { format: 'wav', codec: 'none', audio: { on: true, codec: 'pcm24', bitrate: 0, channels: 2, rate: 48000 }, only: 'audio' } },
  { id: 'mp3', name: 'Sound: MP3', group: 'Sound', s: { format: 'mp3', codec: 'none', audio: { on: true, codec: 'mp3', bitrate: 320, channels: 2, rate: 48000 }, only: 'audio' } },
  { id: 'flac', name: 'Sound: FLAC', group: 'Sound', s: { format: 'flac', codec: 'none', audio: { on: true, codec: 'flac', bitrate: 0, channels: 2, rate: 48000 }, only: 'audio' } },
  { id: 'm4a', name: 'Sound: AAC (m4a)', group: 'Sound', s: { format: 'm4a', codec: 'none', audio: { on: true, codec: 'aac', bitrate: 256, channels: 2, rate: 48000 }, only: 'audio' } },
];

const FORMATS: [RenderFormat, string][] = [
  ['mp4', 'MP4'], ['mov', 'QuickTime (MOV)'], ['mkv', 'Matroska (MKV)'], ['webm', 'WebM'], ['mxf', 'MXF OP1a'],
  ['png', 'PNG pictures'], ['tiff', 'TIFF pictures'], ['jpeg', 'JPEG pictures'], ['dpx', 'DPX pictures'], ['exr', 'OpenEXR pictures'],
  ['wav', 'WAV sound'], ['mp3', 'MP3 sound'], ['flac', 'FLAC sound'], ['m4a', 'AAC sound (m4a)'],
];

const CODECS: Record<string, [string, string][]> = {
  mp4: [['h264', 'H.264'], ['h265', 'H.265 (HEVC)'], ['av1', 'AV1']],
  mov: [['prores-proxy', 'ProRes Proxy'], ['prores-lt', 'ProRes LT'], ['prores-422', 'ProRes 422'], ['prores-hq', 'ProRes 422 HQ'], ['prores-4444', 'ProRes 4444'], ['prores-4444xq', 'ProRes 4444 XQ'], ['hap', 'HAP'], ['hap-alpha', 'HAP Alpha'], ['hap-q', 'HAP Q'], ['h264', 'H.264'], ['h265', 'H.265'], ['dnxhr-hq', 'DNxHR HQ'], ['dnxhr-hqx', 'DNxHR HQX']],
  mkv: [['h264', 'H.264'], ['h265', 'H.265'], ['av1', 'AV1'], ['vp9', 'VP9'], ['ffv1', 'FFV1 (lossless)']],
  webm: [['vp9', 'VP9'], ['av1', 'AV1']],
  mxf: [['dnxhr-lb', 'DNxHR LB'], ['dnxhr-sq', 'DNxHR SQ'], ['dnxhr-hq', 'DNxHR HQ'], ['dnxhr-hqx', 'DNxHR HQX'], ['dnxhr-444', 'DNxHR 444']],
  png: [['png', 'PNG']], tiff: [['tiff', 'TIFF']], jpeg: [['jpeg', 'JPEG']], dpx: [['dpx', 'DPX']], exr: [['exr', 'OpenEXR']],
  wav: [['none', '—']], mp3: [['none', '—']], flac: [['none', '—']], m4a: [['none', '—']],
};

const AUDIO_CODECS: Record<string, [string, string][]> = {
  mp4: [['aac', 'AAC'], ['pcm24', 'PCM 24-bit']], mov: [['pcm24', 'PCM 24-bit'], ['pcm16', 'PCM 16-bit'], ['aac', 'AAC']], mkv: [['flac', 'FLAC'], ['opus', 'Opus'], ['aac', 'AAC'], ['pcm24', 'PCM 24-bit']],
  webm: [['opus', 'Opus']], mxf: [['pcm24', 'PCM 24-bit'], ['pcm16', 'PCM 16-bit']],
  wav: [['pcm24', 'PCM 24-bit'], ['pcm16', 'PCM 16-bit']], mp3: [['mp3', 'MP3']], flac: [['flac', 'FLAC']], m4a: [['aac', 'AAC']],
};

const PICTURES = new Set(['png', 'tiff', 'jpeg', 'dpx', 'exr']);
const SOUND_ONLY = new Set(['wav', 'mp3', 'flac', 'm4a']);
const DEEP = (s: RenderSettings) => s.bitDepth > 8 && /^(prores|dnxhr-hqx|dnxhr-444|ffv1|png|tiff|dpx|exr|h265|av1|vp9|h264)/.test(s.codec);

const settings = signal<RenderSettings | null>(null);
const running = signal<{ job: string; progress: number; phase: string; cancel: boolean } | null>(null);

export function DeliverPage() {
  const tl = timeline();
  const f = film();
  useEffect(() => {
    if (tl && (!settings.value || settings.value.width === 0)) settings.value = { ...defaultRender(tl), name: tl.name };
  }, [tl?.id]);
  if (!tl || !f || !settings.value) return <div class="empty">No timeline</div>;
  const s = settings.value;
  return (
    <div class="fm-deliver-page">
      <RenderSettingsPanel tl={tl} s={s} />
      <div class="fm-deliver-mid">
        <Viewer which="timeline" />
        <div class="fm-deliver-tl"><Timeline mode="overview" /></div>
      </div>
      <Queue tl={tl} />
    </div>
  );
}

function RenderSettingsPanel(p: { tl: FilmTimeline; s: RenderSettings }) {
  const s = p.s;
  const tl = p.tl;
  const set = (patch: Partial<RenderSettings>) => (settings.value = { ...s, ...patch });
  const setA = (patch: Partial<RenderSettings['audio']>) => set({ audio: { ...s.audio, ...patch } });
  const hw = tools.current?.hardware ?? [];
  const soundOnly = SOUND_ONLY.has(s.format);
  const pics = PICTURES.has(s.format);
  const subsTracks = tracksOf(tl, 'subtitle');
  const usePreset = (id: string) => {
    const pr = PRESETS.find((x) => x.id === id);
    if (!pr) return;
    const base = defaultRender(tl);
    settings.value = { ...base, ...pr.s, name: s.name, where: s.where, folder: s.folder, range: s.range, preset: id, width: pr.s.width ?? s.width, height: pr.s.height ?? s.height, audio: { ...base.audio, ...pr.s.audio } };
  };
  const add = () => {
    const job: RenderJob = { id: newId('R'), timeline: tl.id, settings: structuredClone(s), status: 'queued' };
    changeFilm((x) => void x.queue.push(job), 'queue');
    toast(`Added “${s.name}” to the render queue`, 'ok', 1500);
  };
  return (
    <div class="fm-render-settings">
      <h4>Render settings</h4>
      <div class="fm-presets">
        {[...new Set(PRESETS.map((x) => x.group))].map((g) => (
          <div key={g}>
            <div class="fm-lib-sub">{g}</div>
            {PRESETS.filter((x) => x.group === g).map((x) => <button key={x.id} class={`small${s.preset === x.id ? ' on' : ''}`} onClick={() => usePreset(x.id)}>{x.name}</button>)}
          </div>
        ))}
      </div>
      <Field label="File name"><Text value={s.name} onChange={(v) => set({ name: v })} /></Field>
      <Field label="Where">
        <Select value={s.where} onChange={(v) => set({ where: v })} options={[['media', 'Into the exhibit’s media (to use in scenes, shows, the Mixer)'], ['folder', 'A folder on this computer']]} />
      </Field>
      {s.where === 'folder' && (
        <div class="row">
          <input class="mono grow" value={s.folder ?? ''} placeholder="Folder" onInput={(e) => set({ folder: e.currentTarget.value })} />
          <button class="small" onClick={async () => { const d = await dialog({ kind: 'folder', title: 'Render into' }); if (d[0]) set({ folder: d[0] }); }}>Choose…</button>
        </div>
      )}
      <div class="grid2">
        <Field label="Format"><Select value={s.format} onChange={(v) => {
          const codec = CODECS[v][0][0];
          set({ format: v, codec, only: SOUND_ONLY.has(v) ? 'audio' : s.only === 'audio' ? undefined : s.only, audio: { ...s.audio, codec: (AUDIO_CODECS[v]?.[0]?.[0] ?? s.audio.codec) as any, on: SOUND_ONLY.has(v) ? true : s.audio.on } });
        }} options={FORMATS} /></Field>
        {!soundOnly && <Field label="Codec"><Select value={s.codec} onChange={(v) => set({ codec: v })} options={CODECS[s.format] ?? []} /></Field>}
      </div>
      {!soundOnly && (
        <>
          <div class="grid3">
            <Field label="Width"><Num value={s.width} min={16} max={16384} onChange={(v) => set({ width: Math.round(v / 2) * 2 })} /></Field>
            <Field label="Height"><Num value={s.height} min={16} max={16384} onChange={(v) => set({ height: Math.round(v / 2) * 2 })} /></Field>
            <Field label="Frame rate"><span class="mono small">{tl.fps} fps (the timeline’s)</span></Field>
          </div>
          <div class="row wrap">
            {[[tl.width, tl.height, 'Timeline'], [1280, 720, '720p'], [1920, 1080, '1080p'], [3840, 2160, 'UHD'], [4096, 2160, 'DCI 4K']].map(([w, h, n]) => <button key={String(n)} class="small ghost" onClick={() => set({ width: Number(w), height: Number(h) })}>{n}</button>)}
          </div>
          <div class="grid3">
            <Field label="Quality"><Select value={String(s.quality)} onChange={(v) => set({ quality: /^\d+$/.test(v) ? Number(v) : v })} options={[['best', 'Best'], ['high', 'High'], ['medium', 'Medium'], ['low', 'Low'], ['8000', '8 Mbit/s'], ['20000', '20 Mbit/s'], ['50000', '50 Mbit/s']]} /></Field>
            <Field label="Bit depth"><Select value={String(s.bitDepth)} onChange={(v) => set({ bitDepth: Number(v) as any })} options={[['8', '8-bit'], ['10', '10-bit'], ['12', '12-bit'], ['16', '16-bit']]} /></Field>
            <Field label="Encoder"><Select value={s.encoder} onChange={(v) => set({ encoder: v })} options={[['auto', 'Automatic'], ['software', 'Software'], ...hw.map((x) => [x, x] as [string, string])]} /></Field>
          </div>
        </>
      )}
      {!pics && (
        <>
          <Check value={s.audio.on} onChange={(v) => setA({ on: v })} label="Sound" />
          {s.audio.on && (
            <div class="grid3">
              <Field label="Sound codec"><Select value={s.audio.codec} onChange={(v) => setA({ codec: v as any })} options={AUDIO_CODECS[s.format] ?? [['aac', 'AAC']]} /></Field>
              <Field label="kbit/s"><Num value={s.audio.bitrate} min={0} max={1536} step={16} onChange={(v) => setA({ bitrate: v })} /></Field>
              <Field label="Channels"><Select value={String(s.audio.channels)} onChange={(v) => setA({ channels: Number(v) })} options={[['1', 'Mono'], ['2', 'Stereo']]} /></Field>
            </div>
          )}
        </>
      )}
      <Field label="Range"><Select value={s.range} onChange={(v) => set({ range: v })} options={[['all', `The whole timeline (${tcOf(tl, timelineEnd(tl), false)})`], ['inout', tl.in !== undefined || tl.out !== undefined ? `In to out (${tcOf(tl, (tl.out ?? timelineEnd(tl)) - (tl.in ?? 0), false)})` : 'In to out (mark them first)']]} /></Field>
      {!soundOnly && subsTracks.length > 0 && (
        <div class="grid2">
          <Field label="Subtitles"><Select value={s.subtitles} onChange={(v) => set({ subtitles: v })} options={[['none', 'None'], ['burn', 'Burnt into the picture'], ['srt', 'Beside it (SRT)'], ['vtt', 'Beside it (WebVTT)'], ['embed', 'In the file']]} /></Field>
          <Field label="Language"><Select value={s.subtitleLang ?? subsTracks[0].lang ?? ''} onChange={(v) => set({ subtitleLang: v })} options={subsTracks.map((t) => [t.lang ?? '', `${t.name}${t.lang ? ` (${t.lang})` : ''}`] as [string, string])} /></Field>
        </div>
      )}
      {!soundOnly && <Check value={s.originals} onChange={(v) => set({ originals: v })} label="Decode the original files (exact frames, every codec; needs FFmpeg)" />}
      <div class="row">
        <button class="primary" onClick={add}>Add to the render queue</button>
      </div>
    </div>
  );
}

function Queue(p: { tl: FilmTimeline }) {
  const f = film()!;
  const run = running.value;
  const start = async (only?: string) => {
    for (const job of f.queue) {
      if (only && job.id !== only) continue;
      if (job.status !== 'queued' && !only) continue;
      await renderJob(job);
      if (running.value?.cancel) break;
    }
  };
  return (
    <div class="fm-queue">
      <div class="row"><h4 class="grow">Render queue</h4>
        <button class="primary small" disabled={!!run || !f.queue.some((j) => j.status === 'queued')} onClick={() => void start()}>Render all</button>
      </div>
      {!f.queue.length && <p class="small muted">Choose settings and add jobs; render them one after another.</p>}
      {f.queue.map((j) => {
        const t = f.timelines.find((x) => x.id === j.timeline);
        const active = run?.job === j.id;
        return (
          <div key={j.id} class={`fm-job ${j.status}`}>
            <div class="row">
              <b class="grow small">{j.settings.name}.{j.settings.format}</b>
              <span class="small muted">{t?.name}</span>
            </div>
            <div class="small muted">{j.settings.codec !== 'none' ? `${j.settings.codec} · ${j.settings.width}×${j.settings.height}` : 'sound'}{j.settings.where === 'media' ? ' · into media' : ` · ${j.settings.folder ?? ''}`}</div>
            {active ? (
              <>
                <div class="fm-progress"><div style={{ width: `${Math.round(run!.progress * 100)}%` }} /></div>
                <div class="row"><span class="small grow">{run!.phase} {Math.round(run!.progress * 100)}%</span><button class="small danger" onClick={() => (running.value = { ...run!, cancel: true })}>Stop</button></div>
              </>
            ) : (
              <div class="row">
                <span class={`small grow status-${j.status}`}>{j.status === 'done' ? `Done${j.at ? ` · ${new Date(j.at).toLocaleTimeString()}` : ''}` : j.status === 'failed' ? `Failed: ${j.error ?? ''}` : j.status}</span>
                {j.status !== 'rendering' && <button class="small ghost" disabled={!!run} onClick={() => void start(j.id)}>{j.status === 'queued' ? 'Render' : 'Again'}</button>}
                <button class="ghost tiny" disabled={active} onClick={() => changeFilm((x) => void (x.queue = x.queue.filter((y) => y.id !== j.id)), 'queue')}>✕</button>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

function setJob(id: string, patch: Partial<RenderJob>) {
  changeFilm((x) => {
    const j = x.queue.find((y) => y.id === id);
    if (j) Object.assign(j, patch);
  }, `job-${id}`);
}

/** Renders one job of the queue. */
export async function renderJob(job: RenderJob) {
  const f = film();
  const tl = f?.timelines.find((t) => t.id === job.timeline);
  if (!f || !tl || !engine || !sound) return;
  stopPlay();
  const s = job.settings;
  const from = s.range === 'inout' ? tl.in ?? 0 : 0;
  const to = s.range === 'inout' ? tl.out ?? timelineEnd(tl) : timelineEnd(tl);
  if (to <= from) {
    setJob(job.id, { status: 'failed', error: 'nothing to render' });
    return;
  }
  running.value = { job: job.id, progress: 0, phase: 'Starting', cancel: false };
  setJob(job.id, { status: 'rendering', error: undefined });
  const abort = new AbortController();
  const watch = setInterval(() => { if (running.value?.cancel) abort.abort(); }, 100);
  try {
    const hasFfmpeg = !!tools.current?.ffmpeg;
    const result = hasFfmpeg ? await renderWithFfmpeg(f, tl, s, from, to, abort.signal) : await renderInViewer(f, tl, s, from, to, abort.signal);
    setJob(job.id, { status: 'done', at: Date.now(), output: result, progress: 1 });
    toast(`Rendered ${s.name}`, 'ok', 4000);
  } catch (e) {
    const cancelled = abort.signal.aborted;
    setJob(job.id, { status: cancelled ? 'cancelled' : 'failed', error: cancelled ? undefined : String((e as Error).message ?? e) });
    if (!cancelled) errorToast(e);
  } finally {
    clearInterval(watch);
    running.value = null;
  }
}

function progress(phase: string, p: number) {
  const r = running.value;
  if (r) running.value = { ...r, phase, progress: Math.max(0, Math.min(1, p)) };
}

function subtitlesText(tl: FilmTimeline, s: RenderSettings, from: number): string {
  if (s.subtitles === 'none' || s.subtitles === 'burn') return '';
  const track = tracksOf(tl, 'subtitle').find((t) => (t.lang ?? '') === (s.subtitleLang ?? '')) ?? tracksOf(tl, 'subtitle')[0];
  if (!track) return '';
  const fps = exactFps(tl.fps);
  const cues = subtitleCues(tl, track.id, track.lang ?? 'en').map((c) => ({ ...c, from: c.from - from / fps, to: c.to - from / fps })).filter((c) => c.to > 0);
  return s.subtitles === 'vtt' ? toVtt(cues) : toSrt(cues);
}

async function renderWithFfmpeg(f: import('../../shared/film').Film, tl: FilmTimeline, s: RenderSettings, from: number, to: number, signal: AbortSignal): Promise<string> {
  const soundOnly = SOUND_ONLY.has(s.format);
  const pics = PICTURES.has(s.format);
  const deep = DEEP(s);
  const withSound = s.audio.on && !pics && s.only !== 'video';
  const open = await api<{ id: string }>('/api/film/encode/open', {
    settings: s, width: s.width, height: s.height, fps: tl.fps, depth: deep ? 16 : 8,
    audio: withSound ? { rate: s.audio.rate, channels: s.audio.channels } : null,
    subtitles: subtitlesText(tl, s, from),
  });
  const id = open.id;
  const cancel = () => api('/api/film/encode/cancel', { id }).catch(() => {});
  try {
    if (withSound) {
      await renderMix(f, tl, from, to, sound!, async (ch) => {
        const data = s.audio.channels === 1 ? (() => { const m = new Float32Array(ch[0].length); for (let i = 0; i < m.length; i++) m[i] = (ch[0][i] + ch[1][i]) / 2; return m; })() : interleave(ch);
        const r = await fetch(`/api/film/encode/audio?id=${id}`, { method: 'POST', body: data as unknown as BodyInit });
        if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? 'sound could not be written');
      }, { signal, progress: (p) => progress('Mixing the sound', soundOnly ? p : p * 0.1) });
    }
    if (!soundOnly) {
      const r = new FilmRenderer(engine!.liveRenderer);
      try {
        // Fitted into the asked size (another shape gets bars).
        const scale = Math.min(s.width / tl.width, s.height / tl.height);
        const batch: Uint8Array[] = [];
        const flush = async () => {
          if (!batch.length) return;
          const total = batch.reduce((a, b) => a + b.length, 0);
          const body = new Uint8Array(total);
          let o = 0;
          for (const b of batch) { body.set(b, o); o += b.length; }
          batch.length = 0;
          const res = await fetch(`/api/film/encode/frame?id=${id}`, { method: 'POST', body });
          if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? 'a frame could not be written');
        };
        for (let fr = from; fr < to; fr++) {
          if (signal.aborted) throw new DOMException('cancelled', 'AbortError');
          await r.prepare(f, tl, fr, s.originals, deep);
          const frame = r.render(f, tl, fr, { exact: true, scale: Math.abs(scale - 1) < 1e-6 ? 1 : scale, subtitles: s.subtitles === 'burn' ? 'show' : 'none', lang: s.subtitleLang });
          if (!frame) throw new Error(`frame ${fr} could not be drawn`);
          // Exactly the asked size (a timeline of another shape is fitted by the scale).
          const px = r.read(frame, deep, { w: s.width, h: s.height });
          batch.push(px);
          if (batch.length >= 4) await flush();
          progress('Rendering frames', (withSound ? 0.1 : 0) + ((fr - from + 1) / (to - from)) * (withSound ? 0.88 : 0.98));
          if ((fr - from) % 8 === 7) await new Promise((res) => setTimeout(res, 0));
        }
        await flush();
      } finally {
        r.dispose();
      }
    }
    progress('Finishing', 0.99);
    const done = await api<{ path?: string; folder?: string; asset?: any }>('/api/film/encode/finish', { id });
    if (done.asset) {
      const added = register([done.asset]);
      if (added[0]) {
        addToPool([added[0].id]);
        return added[0].id;
      }
    }
    return done.path ?? done.folder ?? '';
  } catch (e) {
    await cancel();
    throw e;
  }
}

/** Without FFmpeg: the viewer's encoders (MP4 H.264 or WebM VP9 with sound), or WAV for sound. */
async function renderInViewer(f: import('../../shared/film').Film, tl: FilmTimeline, s: RenderSettings, from: number, to: number, signal: AbortSignal): Promise<string> {
  if (SOUND_ONLY.has(s.format)) {
    if (s.format !== 'wav') throw new Error('Without FFmpeg, sound renders as WAV only');
    const ch = await mixdown(f, tl, from, to, sound!, { signal, progress: (p) => progress('Mixing the sound', p) });
    return saveBlob(new Blob([encodeWav(s.audio.channels === 1 ? [ch[0].map((v, i) => (v + ch[1][i]) / 2)] : ch, RATE, s.audio.codec === 'pcm16' ? 16 : 24)], { type: 'audio/wav' }), `${s.name}.wav`, s);
  }
  const kind = s.format === 'webm' ? 'webm' : 'mp4';
  if (s.format !== 'mp4' && s.format !== 'webm') throw new Error('Without FFmpeg, renders are MP4 (H.264) or WebM (VP9); FFmpeg brings every other format');
  const support = await videoSupport(s.width, s.height);
  const codec = kind === 'webm' ? support.webm : support.mp4;
  if (!codec) throw new Error(`This computer cannot encode ${kind === 'webm' ? 'WebM' : 'MP4'} without FFmpeg`);
  let soundBuf: AudioBuffer | null = null;
  if (s.audio.on) {
    const ch = await mixdown(f, tl, from, to, sound!, { signal, progress: (p) => progress('Mixing the sound', p * 0.1) });
    soundBuf = new AudioBuffer({ length: Math.max(1, ch[0].length), numberOfChannels: 2, sampleRate: RATE });
    soundBuf.getChannelData(0).set(ch[0]);
    soundBuf.getChannelData(1).set(ch[1]);
  }
  const r = new FilmRenderer(engine!.liveRenderer);
  const canvas = document.createElement('canvas');
  canvas.width = s.width;
  canvas.height = s.height;
  const ctx = canvas.getContext('2d')!;
  let fr = from;
  const source: FrameSource = {
    width: s.width, height: s.height, count: to - from, fps: exactFps(tl.fps), background: '#000000', transparent: false,
    next: async () => {
      if (signal.aborted) throw new DOMException('cancelled', 'AbortError');
      await r.prepare(f, tl, fr, false, false);
      const frame = r.render(f, tl, fr, { exact: true, scale: Math.min(s.width / tl.width, s.height / tl.height), subtitles: s.subtitles === 'burn' ? 'show' : 'none', lang: s.subtitleLang });
      if (frame) {
        const px = r.read(frame, false, { w: s.width, h: s.height });
        const img = new ImageData(new Uint8ClampedArray(px.buffer as ArrayBuffer, px.byteOffset, px.length), s.width, s.height);
        ctx.putImageData(img, 0, 0);
      }
      fr++;
      return canvas;
    },
    pixels: () => ctx.getImageData(0, 0, s.width, s.height),
    dispose: () => r.dispose(),
  };
  try {
    const mbps = typeof s.quality === 'number' ? s.quality / 1000 : { best: 40, high: 20, medium: 10, low: 5 }[s.quality] ?? 20;
    const blob = await encodeVideo(source, kind, codec, mbps, soundBuf, (p) => progress('Rendering (viewer encoders)', 0.1 + p * 0.9));
    return await saveBlob(blob, `${s.name}.${kind}`, s);
  } finally {
    source.dispose();
  }
}

async function saveBlob(blob: Blob, name: string, s: RenderSettings): Promise<string> {
  if (s.where === 'folder') {
    // Without FFmpeg the core cannot write into the folder by itself: the person says where (a download in a browser).
    return (await saveFile(name, blob, undefined, 'Save the render')) ?? name;
  }
  const added = await importFiles([new File([blob], name, { type: blob.type })]);
  if (added[0]) {
    addToPool([added[0].id]);
    return added[0].id;
  }
  return name;
}
