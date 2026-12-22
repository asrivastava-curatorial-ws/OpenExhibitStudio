// The clip inspector: video (transform, cropping, dynamic zoom, composite, speed and retiming),
// sound (volume, pan, channels, pitch), effects, the transition into the clip, titles, generators,
// subtitles, and the file. Values with ◆ animate: keys sit at the playhead.

import { useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import type { FilmClip, FilmTimeline, Keys, TitleProps } from '../../shared/film';
import {
  clipEnd, clipValue, defaultAudio, defaultVideo, exactFps, removeKey, setKey, tcOf, trackOf, valueAt,
} from '../../shared/film';
import type { FxParam } from '../../engine/live/effects';
import { EFFECT, EFFECTS, defaultParams } from '../../engine/live/effects';
import { GENERATOR } from '../../engine/live/generators';
import { FILM_TRANSITION, FILM_TRANSITIONS, AUDIO_TRANSITIONS } from '../../engine/film/transitions';
import { TITLE_STYLES } from '../../engine/film/titles';
import { newId } from '../../shared/model';
import { Check, Color, Field, Num, Select, Tabs, Text } from '../../ui/kit';
import { I18nInput } from '../actions';
import { changeTl, playhead, sel, setPlayhead, timeline, asset, film } from './state';
import { setClipSpeed } from './edits';

type Tab = 'video' | 'audio' | 'effects' | 'transition' | 'title' | 'generator' | 'subtitle' | 'file';

export function Inspector() {
  const tl = timeline();
  const id = sel.value.length ? sel.value[sel.value.length - 1] : '';
  const c = tl?.clips.find((x) => x.id === id);
  const [tab, setTab] = useState<Tab>('video');
  if (!tl || !c) {
    return (
      <div class="fm-insp empty">
        <p class="small muted">Select a clip to change its picture, sound, speed, effects and transition.</p>
        {tl && <TimelineInfo tl={tl} />}
      </div>
    );
  }
  const kind = trackOf(tl, c.track)?.kind;
  const tabs: [Tab, string][] = [];
  if (kind === 'video') {
    if (c.src.kind === 'title') tabs.push(['title', 'Title']);
    if (c.src.kind === 'generator') tabs.push(['generator', 'Generator']);
    tabs.push(['video', 'Video']);
  }
  if (kind === 'audio') tabs.push(['audio', 'Audio']);
  if (kind === 'subtitle') tabs.push(['subtitle', 'Subtitle']);
  if (kind === 'video') tabs.push(['effects', 'Effects']);
  if (c.trans) tabs.push(['transition', 'Transition']);
  if (c.src.kind === 'media') tabs.push(['file', 'File']);
  const cur = tabs.some((t) => t[0] === tab) ? tab : tabs[0][0];
  return (
    <div class="fm-insp">
      <div class="fm-insp-head">
        <b class="grow" title={c.name}>{c.name ?? c.src.kind}</b>
        <span class="mono small muted">{tcOf(tl, c.start)} · {tcOf(tl, c.length, false)}</span>
      </div>
      <Tabs value={cur} onChange={setTab} tabs={tabs} />
      <div class="fm-insp-body">
        {cur === 'video' && <VideoPanel c={c} tl={tl} />}
        {cur === 'audio' && <AudioPanel c={c} tl={tl} />}
        {cur === 'effects' && <EffectsPanel c={c} tl={tl} />}
        {cur === 'transition' && <TransitionPanel c={c} tl={tl} audio={kind === 'audio'} />}
        {cur === 'title' && c.src.kind === 'title' && <TitlePanel c={c} title={c.src.title} />}
        {cur === 'generator' && c.src.kind === 'generator' && <GeneratorPanel c={c} />}
        {cur === 'subtitle' && <SubtitlePanel c={c} tl={tl} />}
        {cur === 'file' && <FilePanel c={c} />}
      </div>
    </div>
  );
}

function TimelineInfo(p: { tl: FilmTimeline }) {
  const tl = p.tl;
  const set = (fn: (t: FilmTimeline) => void) => changeTl(fn, 'tl-settings');
  return (
    <div class="fm-section">
      <h4>Timeline</h4>
      <Field label="Name"><Text value={tl.name} onChange={(v) => changeTl((t, f) => {
        t.name = v;
        for (const pc of f.pool) if (pc.timeline === t.id) pc.name = v;
      }, 'tl-name')} /></Field>
      <div class="grid2">
        <Field label="Width"><Num value={tl.width} min={16} max={16384} onChange={(v) => set((t) => void (t.width = Math.round(v)))} /></Field>
        <Field label="Height"><Num value={tl.height} min={16} max={16384} onChange={(v) => set((t) => void (t.height = Math.round(v)))} /></Field>
        <Field label="Frame rate"><Select value={String(tl.fps)} onChange={(v) => set((t) => void (t.fps = Number(v)))} options={[23.976, 24, 25, 29.97, 30, 48, 50, 59.94, 60].map((x) => [String(x), `${x} fps`] as [string, string])} /></Field>
        <Field label="Start timecode"><Text value={tcOf({ ...tl, startTc: 0 }, tl.startTc)} onChange={(v) => {
          const parts = v.split(/[:;]/).map(Number);
          if (parts.length === 4 && parts.every(Number.isFinite)) set((t) => void (t.startTc = ((parts[0] * 60 + parts[1]) * 60 + parts[2]) * Math.round(t.fps) + parts[3]));
        }} /></Field>
      </div>
      <Check value={!!tl.df} onChange={(v) => set((t) => void (t.df = v))} label="Drop-frame timecode (29.97 and 59.94)" />
      <Field label="Background"><Color value={tl.background ?? ''} onChange={(v) => set((t) => void (t.background = v || undefined))} allowNone /></Field>
      <p class="small muted">{tl.clips.length} clips · {tl.tracks.length} tracks</p>
    </div>
  );
}

// ---------------------------------------------------------------- animated values

function KeyedNum(p: { c: FilmClip; prop: string; label: string; value: number; min?: number; max?: number; step?: number; set: (v: number, c: FilmClip) => void; scale?: number }) {
  const rel = playhead.value - p.c.start;
  const keys = p.c.keys?.[p.prop];
  const animated = !!keys?.length;
  const shown = animated ? valueAt(keys, rel, p.value) : p.value;
  const onKey = animated && keys!.some((k) => k.f === rel);
  const inside = rel >= 0 && rel < p.c.length;
  const write = (v: number) => changeTl((t) => {
    const c = t.clips.find((x) => x.id === p.c.id);
    if (!c) return;
    if (animated && inside) setKey((c.keys ??= {}) as Keys, p.prop, rel, v);
    else p.set(v, c);
  }, `prop-${p.c.id}-${p.prop}`);
  const toggle = () => changeTl((t) => {
    const c = t.clips.find((x) => x.id === p.c.id);
    if (!c || !inside) return;
    c.keys ??= {};
    if (onKey) removeKey(c.keys, p.prop, rel);
    else setKey(c.keys, p.prop, rel, shown);
    if (!c.keys[p.prop]?.length) delete c.keys[p.prop];
  }, `key-${p.c.id}-${p.prop}`);
  const jump = (dir: -1 | 1) => {
    if (!keys?.length) return;
    const next = dir > 0 ? keys.find((k) => k.f > rel) : [...keys].reverse().find((k) => k.f < rel);
    if (next) setPlayhead(p.c.start + next.f);
  };
  return (
    <div class="fm-kv">
      <span class="fm-kv-label">{p.label}</span>
      <Num value={Math.round(shown * (p.scale ?? 1) * 1000) / 1000} min={p.min} max={p.max} step={p.step} onChange={(v) => write(v / (p.scale ?? 1))} />
      <span class="fm-keys">
        {animated && <button class="ghost tiny" title="Previous key" onClick={() => jump(-1)}>‹</button>}
        <button class={`ghost tiny fm-key${onKey ? ' on' : animated ? ' some' : ''}`} disabled={!inside} title={animated ? (onKey ? 'Remove the key at the playhead' : 'Add a key at the playhead') : 'Animate: a key at the playhead'} onClick={toggle}>◆</button>
        {animated && <button class="ghost tiny" title="Next key" onClick={() => jump(1)}>›</button>}
      </span>
    </div>
  );
}

function Section(p: { title: string; children: ComponentChildren; open?: boolean; right?: ComponentChildren }) {
  const [open, setOpen] = useState(p.open ?? true);
  return (
    <div class="fm-section">
      <h4 onClick={() => setOpen(!open)}><span>{open ? '▾' : '▸'}</span> {p.title}<span class="grow" />{p.right}</h4>
      {open && p.children}
    </div>
  );
}

const edit = (c: FilmClip, fn: (x: FilmClip) => void, key: string) => changeTl((t) => {
  const x = t.clips.find((y) => y.id === c.id);
  if (x) fn(x);
}, `${key}-${c.id}`);

function VideoPanel(p: { c: FilmClip; tl: FilmTimeline }) {
  const c = p.c;
  const v = c.video ?? defaultVideo();
  const V = (fn: (x: NonNullable<FilmClip['video']>) => void) => (x: FilmClip) => fn((x.video ??= defaultVideo()));
  const [linkZoom, setLinkZoom] = useState(true);
  return (
    <>
      <Section title="Transform" right={<button class="ghost tiny" title="Reset" onClick={(e) => { e.stopPropagation(); edit(c, (x) => { const d = defaultVideo(); x.video = { ...x.video ?? d, zoom: d.zoom, pos: d.pos, rot: 0, anchor: [0, 0], pitch: 0, yaw: 0, flipH: false, flipV: false }; for (const k of Object.keys(x.keys ?? {})) if (/^video\.(zoom|pos|rot)/.test(k)) delete x.keys![k]; }, 'reset'); }}>↺</button>}>
        <KeyedNum c={c} prop="video.zoom.x" label={linkZoom ? 'Zoom' : 'Zoom X'} value={v.zoom[0]} min={0.01} max={50} step={0.01} set={(n, x) => V((y) => void (y.zoom = linkZoom ? [n, n] : [n, y.zoom[1]]))(x)} />
        {!linkZoom && <KeyedNum c={c} prop="video.zoom.y" label="Zoom Y" value={v.zoom[1]} min={0.01} max={50} step={0.01} set={(n, x) => V((y) => void (y.zoom[1] = n))(x)} />}
        <Check value={linkZoom} onChange={setLinkZoom} label="Zoom X and Y together" />
        <KeyedNum c={c} prop="video.pos.x" label="Position X" value={v.pos[0]} step={1} set={(n, x) => V((y) => void (y.pos[0] = n))(x)} />
        <KeyedNum c={c} prop="video.pos.y" label="Position Y" value={v.pos[1]} step={1} set={(n, x) => V((y) => void (y.pos[1] = n))(x)} />
        <KeyedNum c={c} prop="video.rot" label="Rotation °" value={v.rot} min={-3600} max={3600} step={0.1} set={(n, x) => V((y) => void (y.rot = n))(x)} />
        <div class="grid2">
          <Field label="Anchor X"><Num value={v.anchor[0]} step={1} onChange={(n) => edit(c, V((y) => void (y.anchor[0] = n)), 'anchor')} /></Field>
          <Field label="Anchor Y"><Num value={v.anchor[1]} step={1} onChange={(n) => edit(c, V((y) => void (y.anchor[1] = n)), 'anchor')} /></Field>
          <Field label="Pitch °"><Num value={v.pitch ?? 0} min={-80} max={80} step={0.5} onChange={(n) => edit(c, V((y) => void (y.pitch = n)), 'pitch')} /></Field>
          <Field label="Yaw °"><Num value={v.yaw ?? 0} min={-80} max={80} step={0.5} onChange={(n) => edit(c, V((y) => void (y.yaw = n)), 'yaw')} /></Field>
        </div>
        <div class="row">
          <Check value={!!v.flipH} onChange={(n) => edit(c, V((y) => void (y.flipH = n)), 'flip')} label="Flip ↔" />
          <Check value={!!v.flipV} onChange={(n) => edit(c, V((y) => void (y.flipV = n)), 'flip')} label="Flip ↕" />
        </div>
        <Field label="Fit to the frame"><Select value={v.fit} onChange={(n) => edit(c, V((y) => void (y.fit = n)), 'fit')} options={[['fit', 'Scale to fit'], ['fill', 'Scale to fill (crop)'], ['stretch', 'Stretch'], ['none', 'Own size']]} /></Field>
      </Section>
      <Section title="Cropping" open={false}>
        {(['Left', 'Right', 'Top', 'Bottom'] as const).map((n, i) => (
          <KeyedNum key={n} c={c} prop={`video.crop.${i}`} label={n} value={v.crop[i]} min={0} max={1} step={0.005} set={(x2, x) => V((y) => void (y.crop[i] = x2))(x)} />
        ))}
        <Field label="Softness"><Num value={v.cropSoft ?? 0} min={0} max={0.5} step={0.005} onChange={(n) => edit(c, V((y) => void (y.cropSoft = n)), 'crop')} /></Field>
      </Section>
      <Section title="Dynamic zoom" open={false}>
        <Check value={!!v.dynZoom?.on} onChange={(n) => edit(c, V((y) => void (y.dynZoom = { ...(y.dynZoom ?? { from: [0, 0, 1, 1], to: [0.15, 0.15, 0.7, 0.7], ease: 'smooth' }), on: n })), 'dynzoom')} label="Pan and zoom over the clip" />
        {v.dynZoom?.on && (
          <>
            {(['from', 'to'] as const).map((w) => (
              <div key={w} class="grid4">
                {(['X', 'Y', 'W', 'H'] as const).map((n, i) => (
                  <Field key={n} label={`${w === 'from' ? 'Start' : 'End'} ${n}`}><Num value={v.dynZoom![w][i]} min={0} max={1} step={0.01} onChange={(x2) => edit(c, V((y) => void (y.dynZoom![w][i] = x2)), 'dynzoom')} /></Field>
                ))}
              </div>
            ))}
            <div class="row">
              <Select value={v.dynZoom.ease} onChange={(n) => edit(c, V((y) => void (y.dynZoom!.ease = n)), 'dynzoom')} options={[['linear', 'Linear'], ['smooth', 'Ease in and out'], ['in', 'Ease in'], ['out', 'Ease out']]} />
              <button class="small" onClick={() => edit(c, V((y) => { const d = y.dynZoom!; [d.from, d.to] = [d.to, d.from]; }), 'dynzoom')}>Swap</button>
            </div>
          </>
        )}
      </Section>
      <Section title="Composite">
        <Field label="Blend mode"><Select value={v.blend} onChange={(n) => edit(c, V((y) => void (y.blend = n)), 'blend')} options={[
          ['normal', 'Normal'], ['add', 'Add'], ['screen', 'Screen'], ['multiply', 'Multiply'], ['overlay', 'Overlay'], ['softlight', 'Soft light'], ['hardlight', 'Hard light'],
          ['lighten', 'Lighten'], ['darken', 'Darken'], ['difference', 'Difference'], ['subtract', 'Subtract'], ['colour', 'Colour'], ['luminosity', 'Luminosity'],
        ]} /></Field>
        <KeyedNum c={c} prop="video.opacity" label="Opacity %" value={v.opacity} min={0} max={100} step={1} scale={100} set={(n, x) => V((y) => void (y.opacity = n))(x)} />
      </Section>
      <SpeedSection c={c} tl={p.tl} />
      <Section title="Fades" open={false}><Fades c={c} tl={p.tl} /></Section>
    </>
  );
}

function SpeedSection(p: { c: FilmClip; tl: FilmTimeline }) {
  const c = p.c;
  const tl = p.tl;
  return (
    <Section title="Speed and retiming" open={false}>
      <div class="grid2">
        <Field label="Speed %"><Num value={Math.round((c.speed ?? 1) * 1000) / 10} min={-10000} max={10000} step={1} onChange={(n) => setClipSpeed([c.id], n / 100, true)} /></Field>
        <Field label="Length"><span class="mono small">{tcOf(tl, c.length, false)}</span></Field>
      </div>
      <div class="row wrap">
        {[25, 50, 100, 200, 400, -100].map((s) => <button key={s} class="small" onClick={() => setClipSpeed([c.id], s / 100, true)}>{s}%</button>)}
        <button class="small" onClick={() => setClipSpeed([c.id], 0, false)} title="Hold the first frame">Freeze</button>
      </div>
      <Field label="Frames between frames"><Select value={c.video?.retime ?? 'nearest'} onChange={(n) => edit(c, (x) => void ((x.video ??= defaultVideo()).retime = n), 'retime')} options={[['nearest', 'Nearest frame'], ['blend', 'Frame blend']]} /></Field>
      <p class="small muted">Speed ramp: keys of speed over the clip.</p>
      <div class="row wrap">
        <button class="small" onClick={() => edit(c, (x) => { const rel = Math.max(0, Math.min(x.length - 1, playhead.value - x.start)); x.ramp = [...(x.ramp ?? []).filter((k) => k.f !== rel), { f: rel, v: x.speed ?? 1, e: 'smooth' as const }].sort((a, b) => a.f - b.f); }, 'ramp')}>◆ Speed key at the playhead</button>
        {c.ramp?.length ? <button class="small" onClick={() => edit(c, (x) => void (x.ramp = undefined), 'ramp')}>Remove the ramp</button> : null}
      </div>
      {c.ramp?.map((k, i) => (
        <div key={i} class="row">
          <span class="mono small" style={{ width: '90px' }}>{tcOf(tl, c.start + k.f, false)}</span>
          <Num value={Math.round(k.v * 1000) / 10} step={1} onChange={(n) => edit(c, (x) => void (x.ramp![i].v = n / 100), 'ramp')} />
          <span class="small">%</span>
          <button class="ghost tiny" onClick={() => edit(c, (x) => void (x.ramp = x.ramp!.filter((_, j) => j !== i)), 'ramp')}>✕</button>
        </div>
      ))}
    </Section>
  );
}

function Fades(p: { c: FilmClip; tl: FilmTimeline }) {
  const fps = exactFps(p.tl.fps);
  return (
    <div class="grid2">
      <Field label="Fade in (s)"><Num value={Math.round(((p.c.fadeIn ?? 0) / fps) * 100) / 100} min={0} step={0.1} onChange={(n) => edit(p.c, (x) => void (x.fadeIn = Math.round(n * fps) || undefined), 'fade')} /></Field>
      <Field label="Fade out (s)"><Num value={Math.round(((p.c.fadeOut ?? 0) / fps) * 100) / 100} min={0} step={0.1} onChange={(n) => edit(p.c, (x) => void (x.fadeOut = Math.round(n * fps) || undefined), 'fade')} /></Field>
    </div>
  );
}

function AudioPanel(p: { c: FilmClip; tl: FilmTimeline }) {
  const c = p.c;
  const a = c.audio ?? defaultAudio();
  const A = (fn: (x: NonNullable<FilmClip['audio']>) => void) => (x: FilmClip) => fn((x.audio ??= defaultAudio()));
  return (
    <>
      <Section title="Volume">
        <KeyedNum c={c} prop="audio.gain" label="Volume dB" value={a.gain} min={-96} max={24} step={0.1} set={(n, x) => A((y) => void (y.gain = n))(x)} />
        <Field label="Pan"><Num value={a.pan} min={-1} max={1} step={0.05} onChange={(n) => edit(c, A((y) => void (y.pan = n)), 'pan')} /></Field>
        <Field label="Channels"><Select value={a.channels ?? 'stereo'} onChange={(n) => edit(c, A((y) => void (y.channels = n)), 'channels')} options={[['stereo', 'Stereo, as recorded'], ['left', 'Left channel to both'], ['right', 'Right channel to both'], ['mono', 'Both mixed to mono']]} /></Field>
      </Section>
      <Section title="Pitch and speed">
        <Field label="Pitch (semitones)"><Num value={a.pitch ?? 0} min={-24} max={24} step={0.1} onChange={(n) => edit(c, A((y) => void (y.pitch = n || undefined)), 'pitch')} /></Field>
        <Check value={!!a.varispeed} onChange={(n) => edit(c, A((y) => void (y.varispeed = n || undefined)), 'varispeed')} label="Pitch follows the speed (like tape)" />
        <SpeedSection c={c} tl={p.tl} />
      </Section>
      <Section title="Fades"><Fades c={c} tl={p.tl} /></Section>
    </>
  );
}

// ---------------------------------------------------------------- effects

export function ParamInput(p: { def: FxParam; value: any; onChange: (v: any) => void }) {
  const d = p.def;
  if (d.kind === 'bool') return <Check value={!!p.value} onChange={p.onChange} label="" />;
  if (d.kind === 'color') return <Color value={String(p.value ?? d.default)} onChange={p.onChange} />;
  if (d.kind === 'choice') return <Select value={String(p.value ?? d.default)} onChange={(v) => p.onChange(Number(v))} options={(d.options ?? []).map((o, i) => [String(i), o] as [string, string])} />;
  if (d.kind === 'point') {
    const v = (p.value as number[]) ?? (d.default as number[]);
    return <div class="row"><Num value={v[0]} step={0.01} onChange={(x) => p.onChange([x, v[1]])} /><Num value={v[1]} step={0.01} onChange={(y) => p.onChange([v[0], y])} /></div>;
  }
  if (d.kind === 'text') return <Text value={String(p.value ?? d.default)} onChange={p.onChange} />;
  if (d.kind === 'image' || d.kind === 'network') return <span class="small muted">set in the Mixer</span>;
  return <Num value={Number(p.value ?? d.default)} min={d.min} max={d.max} step={d.step ?? (d.kind === 'int' ? 1 : 0.01)} onChange={p.onChange} />;
}

function EffectsPanel(p: { c: FilmClip; tl: FilmTimeline }) {
  const c = p.c;
  const [add, setAdd] = useState('');
  return (
    <>
      <div class="row">
        <Select value={add} onChange={(v) => {
          setAdd('');
          const def = EFFECT[v];
          if (def) edit(c, (x) => void (x.fx ??= []).push({ id: newId('FX'), fx: def.id, on: true, mix: 1, params: defaultParams(def) }), 'fx-add');
        }} options={[['', '＋ Add an effect…'], ...EFFECTS.filter((e) => !e.custom).map((e) => [e.id, `${e.group}: ${e.name}`] as [string, string])]} />
      </div>
      {!c.fx?.length && <p class="small muted">Drag effects from the library onto the clip, or add one here. For node-based compositing, open the clip on the Composite page.</p>}
      {c.fx?.map((fx, i) => {
        const def = EFFECT[fx.fx];
        return (
          <Section key={fx.id} title={def?.name ?? fx.fx} right={
            <span class="row" onClick={(e) => e.stopPropagation()}>
              <input type="checkbox" checked={fx.on} title="On" onChange={(e) => edit(c, (x) => void (x.fx![i].on = e.currentTarget.checked), 'fx')} />
              <button class="ghost tiny" disabled={i === 0} title="Earlier" onClick={() => edit(c, (x) => { const l = x.fx!; [l[i - 1], l[i]] = [l[i], l[i - 1]]; }, 'fx')}>↑</button>
              <button class="ghost tiny" title="Remove" onClick={() => edit(c, (x) => void x.fx!.splice(i, 1), 'fx')}>✕</button>
            </span>
          }>
            <KeyedNum c={c} prop={`fx.${fx.id}.mix`} label="Mix %" value={fx.mix} min={0} max={100} step={1} scale={100} set={(n, x) => void (x.fx![i].mix = n)} />
            {def?.params.map((pd) => (
              pd.kind === 'float' || pd.kind === 'int'
                ? <KeyedNum key={pd.key} c={c} prop={`fx.${fx.id}.${pd.key}`} label={pd.label} value={Number(fx.params[pd.key] ?? pd.default)} min={pd.min} max={pd.max} step={pd.step ?? 0.01} set={(n, x) => void (x.fx![i].params[pd.key] = n)} />
                : <Field key={pd.key} label={pd.label}><ParamInput def={pd} value={fx.params[pd.key]} onChange={(n) => edit(c, (x) => void (x.fx![i].params[pd.key] = n), `fx-${pd.key}`)} /></Field>
            ))}
          </Section>
        );
      })}
    </>
  );
}

function TransitionPanel(p: { c: FilmClip; tl: FilmTimeline; audio: boolean }) {
  const c = p.c;
  const t = c.trans!;
  const def = FILM_TRANSITION[t.kind];
  const fps = exactFps(p.tl.fps);
  const T = (fn: (x: NonNullable<FilmClip['trans']>) => void) => edit(c, (x) => x.trans && fn(x.trans), 'trans');
  return (
    <>
      <Field label="Transition"><Select value={t.kind} onChange={(v) => T((x) => void (x.kind = v))} options={p.audio ? AUDIO_TRANSITIONS.map((x) => [x.id, x.name] as [string, string]) : FILM_TRANSITIONS.map((x) => [x.id, `${x.group}: ${x.name}`] as [string, string])} /></Field>
      <div class="grid2">
        <Field label="Length (s)"><Num value={Math.round((t.frames / fps) * 100) / 100} min={0.04} step={0.04} onChange={(v) => T((x) => void (x.frames = Math.max(1, Math.round(v * fps))))} /></Field>
        <Field label="Frames"><Num value={t.frames} min={1} step={1} onChange={(v) => T((x) => void (x.frames = Math.max(1, Math.round(v))))} /></Field>
      </div>
      <Field label="Sits"><Select value={t.align} onChange={(v) => T((x) => void (x.align = v))} options={[['centre', 'Centred on the cut'], ['start', 'Starting on the cut'], ['end', 'Ending on the cut']]} /></Field>
      <Field label="Ease"><Select value={t.ease ?? 'linear'} onChange={(v) => T((x) => void (x.ease = v))} options={[['linear', 'None'], ['smooth', 'In and out'], ['in', 'In'], ['out', 'Out']]} /></Field>
      {!p.audio && def?.params.map((pd) => (
        <Field key={pd.key} label={pd.label}>
          <ParamInput def={pd as any} value={t.params?.[pd.key] ?? pd.default} onChange={(v) => T((x) => void ((x.params ??= {})[pd.key] = v))} />
        </Field>
      ))}
      <button class="small danger" onClick={() => edit(c, (x) => void (x.trans = undefined), 'trans')}>Remove the transition</button>
    </>
  );
}

function TitlePanel(p: { c: FilmClip; title: TitleProps }) {
  const t = p.title;
  const T = (fn: (x: TitleProps) => void, key = 'title') => edit(p.c, (x) => x.src.kind === 'title' && fn(x.src.title), key);
  return (
    <>
      <Field label="Kind"><Select value={t.style} onChange={(v) => T((x) => void (x.style = v))} options={TITLE_STYLES} /></Field>
      <Field label="Text"><I18nInput value={t.text} onChange={(v: any) => T((x) => void (x.text = v), 'title-text')} multiline /></Field>
      {t.style === 'lower-third' && <Field label="Second line"><I18nInput value={t.sub ?? ''} onChange={(v: any) => T((x) => void (x.sub = v), 'title-sub')} /></Field>}
      <div class="grid2">
        <Field label="Font"><Select value={t.font} onChange={(v) => T((x) => void (x.font = v))} options={[['Noto Sans', 'Noto Sans'], ['serif', 'Noto Serif'], ['JetBrains Mono', 'JetBrains Mono']]} /></Field>
        <Field label="Size"><Num value={t.size} min={4} max={600} onChange={(v) => T((x) => void (x.size = v))} /></Field>
        <Field label="Weight"><Select value={String(t.weight)} onChange={(v) => T((x) => void (x.weight = Number(v)))} options={[['300', 'Light'], ['400', 'Regular'], ['500', 'Medium'], ['700', 'Bold'], ['900', 'Black']]} /></Field>
        <Field label="Colour"><Color value={t.color} onChange={(v) => T((x) => void (x.color = v))} /></Field>
        <Field label="Align"><Select value={t.align} onChange={(v) => T((x) => void (x.align = v))} options={[['left', 'Left'], ['centre', 'Centre'], ['right', 'Right']]} /></Field>
        <Field label="Line spacing"><Num value={t.leading ?? 1.2} min={0.6} max={3} step={0.05} onChange={(v) => T((x) => void (x.leading = v))} /></Field>
        <Field label="Across (0–1)"><Num value={t.x} min={-1} max={2} step={0.01} onChange={(v) => T((x) => void (x.x = v))} /></Field>
        <Field label="Down (0–1)"><Num value={t.y} min={-1} max={2} step={0.01} onChange={(v) => T((x) => void (x.y = v))} /></Field>
        <Field label="Letter spacing"><Num value={t.tracking ?? 0} min={-20} max={100} step={0.5} onChange={(v) => T((x) => void (x.tracking = v || undefined))} /></Field>
        {t.style === 'crawl' && <Field label="Crawl frames"><Num value={t.speed ?? 0} min={0} step={1} onChange={(v) => T((x) => void (x.speed = v || undefined))} /></Field>}
      </div>
      <Check value={!!t.box} onChange={(v) => T((x) => void (x.box = v ? { color: '#000000aa', pad: 16, radius: 4 } : undefined))} label="Box behind" />
      {t.box && <div class="grid2">
        <Field label="Box colour"><Color value={t.box.color} onChange={(v) => T((x) => void (x.box!.color = v))} /></Field>
        <Field label="Padding"><Num value={t.box.pad} min={0} max={200} onChange={(v) => T((x) => void (x.box!.pad = v))} /></Field>
        <Field label="Corners"><Num value={t.box.radius} min={0} max={200} onChange={(v) => T((x) => void (x.box!.radius = v))} /></Field>
      </div>}
      <Check value={!!t.shadow} onChange={(v) => T((x) => void (x.shadow = v ? { color: '#000000', x: 0, y: 4, blur: 12 } : undefined))} label="Shadow" />
      {t.shadow && <div class="grid2">
        <Field label="Shadow colour"><Color value={t.shadow.color} onChange={(v) => T((x) => void (x.shadow!.color = v))} /></Field>
        <Field label="Blur"><Num value={t.shadow.blur} min={0} max={100} onChange={(v) => T((x) => void (x.shadow!.blur = v))} /></Field>
        <Field label="Offset X"><Num value={t.shadow.x} onChange={(v) => T((x) => void (x.shadow!.x = v))} /></Field>
        <Field label="Offset Y"><Num value={t.shadow.y} onChange={(v) => T((x) => void (x.shadow!.y = v))} /></Field>
      </div>}
      <Check value={!!t.outline} onChange={(v) => T((x) => void (x.outline = v ? { color: '#000000', width: 3 } : undefined))} label="Outline" />
      {t.outline && <div class="grid2">
        <Field label="Outline colour"><Color value={t.outline.color} onChange={(v) => T((x) => void (x.outline!.color = v))} /></Field>
        <Field label="Width"><Num value={t.outline.width} min={0} max={40} step={0.5} onChange={(v) => T((x) => void (x.outline!.width = v))} /></Field>
      </div>}
    </>
  );
}

function GeneratorPanel(p: { c: FilmClip }) {
  const c = p.c;
  if (c.src.kind !== 'generator') return null;
  const def = GENERATOR[c.src.gen];
  if (!def) return <p class="small muted">Unknown generator {c.src.gen}</p>;
  return (
    <>
      <p class="small muted">{def.name}</p>
      {def.params.map((pd) => (
        <Field key={pd.key} label={pd.label}>
          <ParamInput def={pd} value={(c.src as any).params?.[pd.key]} onChange={(v) => edit(c, (x) => { if (x.src.kind === 'generator') x.src.params[pd.key] = v; }, `gen-${pd.key}`)} />
        </Field>
      ))}
    </>
  );
}

function SubtitlePanel(p: { c: FilmClip; tl: FilmTimeline }) {
  const c = p.c;
  if (c.src.kind !== 'subtitle') return null;
  const track = trackOf(p.tl, c.track);
  return (
    <>
      <Field label={`Text${track?.lang ? ` (${track.lang})` : ''}`}><I18nInput value={c.src.text} onChange={(v: any) => edit(c, (x) => { if (x.src.kind === 'subtitle') x.src.text = v; }, 'subtitle')} multiline /></Field>
      <p class="small muted">{tcOf(p.tl, c.start)} → {tcOf(p.tl, clipEnd(c))}</p>
    </>
  );
}

function FilePanel(p: { c: FilmClip }) {
  const c = p.c;
  const a = c.src.kind === 'media' ? asset(c.src.asset) : undefined;
  if (!a) return <p class="small muted">The file is missing.</p>;
  const m = a.media;
  const rows: [string, string][] = [
    ['Name', a.name], ['File', a.path], ['Size', `${(a.size / 1e6).toFixed(1)} MB`],
    ...(m?.container ? [['Container', m.container] as [string, string]] : []),
    ...(m?.duration ? [['Length', `${m.duration.toFixed(2)} s`] as [string, string]] : []),
    ...(m?.video ? [
      ['Picture', `${m.video.width}×${m.video.height}, ${m.video.codec}${m.video.profile ? ` (${m.video.profile})` : ''}`] as [string, string],
      ['Frame rate', `${m.video.fps?.toFixed(3)} fps`] as [string, string],
      ['Pixels', `${m.video.pixfmt ?? ''}${m.video.depth ? `, ${m.video.depth}-bit` : ''}${m.video.alpha ? ', with transparency' : ''}`] as [string, string],
      ['Colour', [m.video.primaries, m.video.transfer, m.video.space, m.video.range].filter(Boolean).join(' · ') || '—'] as [string, string],
    ] : []),
    ...(m?.audio ? [['Sound', `${m.audio.codec}, ${m.audio.channels} ch${m.audio.layout ? ` (${m.audio.layout})` : ''}, ${m.audio.rate} Hz${m.audio.streams && m.audio.streams > 1 ? `, ${m.audio.streams} streams` : ''}`] as [string, string]] : []),
    ...(m?.timecode ? [['Timecode', m.timecode] as [string, string]] : []),
    ...(a.proxy ? [['Plays from', a.proxy] as [string, string]] : []),
  ];
  return (
    <table class="fm-meta">
      <tbody>{rows.map(([k, v]) => <tr key={k}><th>{k}</th><td>{v}</td></tr>)}</tbody>
    </table>
  );
}

export { film };
