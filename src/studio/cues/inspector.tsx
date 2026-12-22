// The cue inspector: tabs for what every cue has (Basics, Triggers) and for what its type does (media and time,
// levels, where it shows, text, fade, lights, network, MIDI, timecode, script, exhibit actions, group mode).

import { useEffect, useState } from 'preact/hooks';
import type { CueLightLevel, DmxFixture, FixtureType, ShowCue, ShowCueType, TheatreCommand } from '../../shared/model';
import { THEATRE_COMMANDS, theatres } from '../actions';
import { api, assetUrl } from '../../shared/api';
import { Check, Color, Field, Num, Range, Select, Tabs, Text } from '../../ui/kit';
import { assetsOf, doc } from '../state';
import { ActionList } from '../actions';
import { COLORS, allCues, changeCue, cueLabel, kindOf, problem } from './model';

type Tab = 'basics' | 'triggers' | 'media' | 'levels' | 'geometry' | 'text' | 'fade' | 'lights' | 'network' | 'midi' | 'timecode' | 'script' | 'actions' | 'group' | 'theatre';

const tab = { value: 'basics' as Tab };

function tabsFor(t: ShowCueType): [Tab, string][] {
  const out: [Tab, string][] = [['basics', 'Basics'], ['triggers', 'Triggers']];
  if (t === 'audio') out.push(['media', 'Time & Loops'], ['levels', 'Levels & Device']);
  if (t === 'video') out.push(['media', 'Time & Loops'], ['geometry', 'Geometry'], ['levels', 'Levels']);
  if (t === 'text') out.push(['text', 'Text'], ['geometry', 'Geometry']);
  if (t === 'fade') out.push(['fade', 'Fade']);
  if (t === 'light') out.push(['lights', 'Levels']);
  if (t === 'network') out.push(['network', 'Settings']);
  if (t === 'midi') out.push(['midi', 'Settings']);
  if (t === 'theatre') out.push(['theatre', 'Settings']);
  if (t === 'timecode') out.push(['timecode', 'Settings']);
  if (t === 'script') out.push(['script', 'Script']);
  if (t === 'exhibit') out.push(['actions', 'Actions']);
  if (t === 'group') out.push(['group', 'Mode']);
  return out;
}

/** Seconds typed as "90", "1:30" or "1:30.5". */
export function parseSecs(v: string): number | null {
  const t = v.trim();
  if (!t) return 0;
  const parts = t.split(':').map(Number);
  if (parts.some((x) => !Number.isFinite(x))) return null;
  return parts.reduce((a, x) => a * 60 + x, 0);
}

export function fmtSecs(s: number | undefined | null): string {
  if (s === undefined || s === null) return '';
  if (!Number.isFinite(s)) return '∞';
  const m = Math.floor(s / 60);
  const r = s - m * 60;
  return `${String(m).padStart(2, '0')}:${r < 10 ? '0' : ''}${r.toFixed(2)}`;
}

/** A time in seconds, typed as seconds or minutes:seconds. */
export function Secs(p: { value: number | undefined; onChange: (v: number) => void; disabled?: boolean; title?: string }) {
  const [txt, setTxt] = useState(fmtSecs(p.value ?? 0));
  useEffect(() => setTxt(fmtSecs(p.value ?? 0)), [p.value]);
  const commit = () => {
    const v = parseSecs(txt);
    if (v === null || v < 0) setTxt(fmtSecs(p.value ?? 0));
    else if (v !== p.value) p.onChange(Math.round(v * 1000) / 1000);
  };
  return (
    <input class="cq-secs" value={txt} disabled={p.disabled} title={p.title ?? 'Seconds, or minutes:seconds'}
      onInput={(e) => setTxt(e.currentTarget.value)} onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.currentTarget as HTMLInputElement).blur();
        if (e.key === 'Escape') {
          setTxt(fmtSecs(p.value ?? 0));
          (e.currentTarget as HTMLInputElement).blur();
        }
        e.stopPropagation();
      }} />
  );
}

/** Set while a hotkey is being chosen: the workspace's own shortcuts wait. */
export const keyPicking = { on: false };

/** Captures the next key pressed. */
function KeyPick(p: { value: string; onChange: (v: string) => void }) {
  const [wait, setWait] = useState(false);
  useEffect(() => {
    keyPicking.on = wait;
    if (!wait) return;
    const on = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      setWait(false);
      if (e.key === 'Escape') return;
      if (e.key === 'Backspace' || e.key === 'Delete') p.onChange('');
      else p.onChange(keyName(e));
    };
    window.addEventListener('keydown', on, true);
    return () => {
      keyPicking.on = false;
      window.removeEventListener('keydown', on, true);
    };
  }, [wait]);
  return (
    <span class="row" style={{ gap: '6px' }}>
      <button class={wait ? 'blue' : ''} onClick={() => setWait(!wait)}>{wait ? 'Press a key…' : p.value ? <span class="kbd">{p.value}</span> : 'Choose a key'}</button>
      {p.value && <button class="ghost small" title="No hotkey" onClick={() => p.onChange('')}>✕</button>}
    </span>
  );
}

/** How hotkeys are written: "F1", "a", "Shift+B", "Space". */
export function keyName(e: KeyboardEvent): string {
  let k = e.key === ' ' ? 'Space' : e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (e.shiftKey && k.length === 1) k = `Shift+${k.toUpperCase()}`;
  return k;
}

function TargetPick(p: { value?: string; onChange: (v: string) => void; self: string; types?: ShowCueType[] }) {
  const options: [string, string][] = [['', '(none)'], ...allCues().filter((c) => c.id !== p.self && (!p.types || p.types.includes(c.type))).map((c) => [c.id, `${kindOf(c.type).icon} ${cueLabel(c)}`] as [string, string])];
  return <Select value={p.value ?? ''} onChange={p.onChange} options={options} />;
}

const TARGET_TYPES: Partial<Record<ShowCueType, ShowCueType[]>> = {
  fade: ['audio', 'video', 'text', 'group'],
  devamp: ['audio', 'video', 'group'],
};

export function CueInspector(p: { cue: ShowCue }) {
  const c = p.cue;
  const [t, setT] = useState<Tab>(tab.value);
  const tabs = tabsFor(c.type);
  const cur = tabs.some((x) => x[0] === t) ? t : 'basics';
  const pick = (v: Tab) => {
    tab.value = v;
    setT(v);
  };
  const set = (fn: (c: ShowCue) => void, key = '') => changeCue(c.id, fn, key ? `${c.id}:${key}` : '');
  const k = kindOf(c.type);
  const why = problem(c);
  return (
    <div class="cq-insp">
      <div class="cq-insp-head">
        <Tabs value={cur} onChange={pick} tabs={tabs} />
        <span class="cq-icon">{k.icon}</span>
        <b>{k.label}</b>
        <span class="muted cq-insp-label">{cueLabel(c)}</span>
        {why && <span class="cq-why">✕ {why}</span>}
      </div>
      <div class="cq-insp-body">
        {cur === 'basics' && <Basics cue={c} set={set} />}
        {cur === 'triggers' && <Triggers cue={c} set={set} />}
        {cur === 'media' && <MediaTab cue={c} set={set} />}
        {cur === 'levels' && <LevelsTab cue={c} set={set} />}
        {cur === 'geometry' && <GeometryTab cue={c} set={set} />}
        {cur === 'text' && <TextTab cue={c} set={set} />}
        {cur === 'fade' && <FadeTab cue={c} set={set} />}
        {cur === 'lights' && <LightsTab cue={c} set={set} />}
        {cur === 'network' && <NetworkTab cue={c} set={set} />}
        {cur === 'theatre' && <TheatreTab cue={c} set={set} />}
        {cur === 'midi' && <MidiTab cue={c} set={set} />}
        {cur === 'timecode' && <TimecodeTab cue={c} set={set} />}
        {cur === 'script' && (
          <div class="cq-col">
            <textarea class="cq-code" spellcheck={false} value={c.code ?? ''} onInput={(e) => set((x) => void (x.code = e.currentTarget.value), 'code')} onKeyDown={(e) => e.stopPropagation()} />
            <p class="hint">Runs in the exhibit’s main window. <code>exhibit.get(name)</code>, <code>exhibit.set(name, value)</code>, <code>exhibit.emit(event, value)</code> and <code>exhibit.act([actions])</code> reach the exhibit.</p>
          </div>
        )}
        {cur === 'actions' && (
          <div class="cq-col">
            <ActionList actions={c.actions ?? []} onChange={(a) => set((x) => void (x.actions = a))} empty="Add what happens: go to a scene, set a variable, switch an output …" />
          </div>
        )}
        {cur === 'group' && <GroupTab cue={c} set={set} />}
      </div>
    </div>
  );
}

type SetFn = (fn: (c: ShowCue) => void, key?: string) => void;

function Basics(p: { cue: ShowCue; set: SetFn }) {
  const c = p.cue;
  const k = kindOf(c.type);
  const timed = ['fade', 'light', 'wait', 'text'].includes(c.type) || (c.type === 'video' && doc.value?.assets[c.asset ?? '']?.kind === 'image');
  return (
    <div class="cq-grid">
      <div class="cq-col">
        <Field label="Number"><Text value={c.number} onChange={(v) => p.set((x) => void (x.number = v.trim()))} /></Field>
        <Field label="Name"><Text value={c.name} placeholder={cueLabel({ ...c, number: '' })} onChange={(v) => p.set((x) => void (x.name = v))} /></Field>
        {k.target && (
          <Field label={c.type === 'goto' ? 'Go to' : 'Target'} hint={c.type === 'fade' ? 'The cue whose sound or picture fades (or a group: all of it)' : undefined}>
            <TargetPick value={c.target} self={c.id} types={TARGET_TYPES[c.type]} onChange={(v) => p.set((x) => void (x.target = v || undefined))} />
          </Field>
        )}
        {c.type === 'target' && <Field label="New target"><TargetPick value={c.newTarget} self={c.id} onChange={(v) => p.set((x) => void (x.newTarget = v || undefined))} /></Field>}
        {c.type === 'load' && <Field label="Load to"><Secs value={c.loadAt ?? 0} onChange={(v) => p.set((x) => void (x.loadAt = v))} /></Field>}
        <Field label="Colour">
          <div class="row" style={{ gap: '4px' }}>
            {COLORS.map(([v, name]) => (
              <button key={name} class={`cq-swatch${(c.color ?? '') === v ? ' on' : ''}`} title={name} style={{ background: v || 'transparent' }} onClick={() => p.set((x) => void (x.color = v || undefined))}>{v ? '' : '∅'}</button>
            ))}
          </div>
        </Field>
      </div>
      <div class="cq-col">
        <Field label="Pre-wait" hint="Before its action starts"><Secs value={c.preWait} onChange={(v) => p.set((x) => void (x.preWait = v))} /></Field>
        {timed && <Field label={c.type === 'text' || c.type === 'video' ? 'Shows for' : 'Duration'} hint={c.type === 'text' || c.type === 'video' ? '0: until stopped' : undefined}><Secs value={c.duration ?? 0} onChange={(v) => p.set((x) => void (x.duration = v))} /></Field>}
        <Field label="Post-wait" hint="From when its action starts until auto-continue goes on"><Secs value={c.postWait} onChange={(v) => p.set((x) => void (x.postWait = v))} /></Field>
        <Field label="Continue">
          <Select value={c.continue} onChange={(v) => p.set((x) => void (x.continue = v))} options={[['none', 'Do not continue'], ['auto-continue', 'Auto-continue (after post-wait)'], ['auto-follow', 'Auto-follow (when it ends)']]} />
        </Field>
        <Check value={c.armed !== false} onChange={(v) => p.set((x) => void (x.armed = v))} label="Armed" hint="A disarmed cue keeps its waits and continue but does nothing" />
        <Check value={!!c.flagged} onChange={(v) => p.set((x) => void (x.flagged = v || undefined))} label="Flagged" hint="Marks it to look at later" />
      </div>
      <div class="cq-col grow">
        <Field label="Notes"><textarea class="cq-notes-edit" value={c.notes ?? ''} onInput={(e) => p.set((x) => void (x.notes = e.currentTarget.value || undefined), 'notes')} onKeyDown={(e) => e.stopPropagation()} /></Field>
      </div>
    </div>
  );
}

function Triggers(p: { cue: ShowCue; set: SetFn }) {
  const tr = p.cue.triggers ?? {};
  const setT = (fn: (t: NonNullable<ShowCue['triggers']>) => void) => p.set((x) => {
    x.triggers ??= {};
    fn(x.triggers);
    for (const [k, v] of Object.entries(x.triggers)) if (v === undefined || v === '') delete (x.triggers as any)[k];
    if (!Object.keys(x.triggers).length) delete x.triggers;
  });
  const midi = tr.midi;
  return (
    <div class="cq-grid">
      <div class="cq-col">
        <Field label="Hotkey" hint="Starts this cue (on the computer running the Studio)"><KeyPick value={tr.hotkey ?? ''} onChange={(v) => setT((t) => void (t.hotkey = v || undefined))} /></Field>
        <Field label="Exhibit event" hint="Starts when a rule sends this event, or a sensor of that name changes"><Text value={tr.event ?? ''} onChange={(v) => setT((t) => void (t.event = v.trim() || undefined))} /></Field>
        <Field label="OSC address" hint="Starts when this address arrives (the cue list also answers /go, /stop, /cue/<number>/start …)"><Text mono value={tr.osc ?? ''} placeholder="/myshow/start" onChange={(v) => setT((t) => void (t.osc = v.trim() || undefined))} /></Field>
      </div>
      <div class="cq-col">
        <Check value={!!midi} onChange={(v) => setT((t) => void (t.midi = v ? { kind: 'note', channel: 1, number: 60 } : undefined))} label="MIDI trigger" />
        {midi && (
          <div class="row" style={{ gap: '6px', flexWrap: 'wrap' }}>
            <Select value={midi.kind} onChange={(v) => setT((t) => void (t.midi = { ...midi, kind: v }))} options={[['note', 'Note on'], ['cc', 'Control change'], ['pc', 'Program change']]} />
            <label class="small">Ch <Num value={midi.channel} min={1} max={16} width={50} onChange={(v) => setT((t) => void (t.midi = { ...midi, channel: v }))} /></label>
            <label class="small">No. <Num value={midi.number} min={0} max={127} width={56} onChange={(v) => setT((t) => void (t.midi = { ...midi, number: v }))} /></label>
            {midi.kind !== 'pc' && (
              <label class="small">Value <Num value={midi.value ?? -1} min={-1} max={127} width={56} onChange={(v) => setT((t) => void (t.midi = { ...midi, value: v < 0 ? undefined : v }))} /></label>
            )}
            <span class="hint">value −1: any</span>
          </div>
        )}
        <Field label="Timecode" hint="Starts when the show timecode passes this time (empty: no)">
          <Secs value={tr.timecode} onChange={(v) => setT((t) => void (t.timecode = v > 0 ? v : undefined))} />
        </Field>
        <Field label="Time of day" hint="HH:MM or HH:MM:SS, every day while the exhibit runs">
          <Text value={tr.wallclock ?? ''} placeholder="18:30" onChange={(v) => setT((t) => void (t.wallclock = /^\d{1,2}:\d{2}(:\d{2})?$/.test(v.trim()) ? v.trim() : undefined))} />
        </Field>
      </div>
    </div>
  );
}

function MediaTab(p: { cue: ShowCue; set: SetFn }) {
  const c = p.cue;
  const kinds = c.type === 'audio' ? ['audio', 'video'] : ['video', 'image'];
  const files = kinds.flatMap((k) => assetsOf(k));
  const a = doc.value?.assets[c.asset ?? ''];
  const still = a?.kind === 'image';
  return (
    <div class="cq-grid">
      <div class="cq-col">
        <Field label="File">
          <Select value={c.asset ?? ''} onChange={(v) => p.set((x) => void (x.asset = v || undefined))} options={[['', '(choose a file)'], ...files.map((f) => [f.id, f.name] as [string, string])]} />
        </Field>
        {a && <div class="hint">{a.kind}{a.duration ? ` · ${fmtSecs(a.duration)}` : ''}{a.width ? ` · ${a.width}×${a.height}` : ''}</div>}
        {!still && (
          <>
            <Field label="Start at"><Secs value={c.start ?? 0} onChange={(v) => p.set((x) => void (x.start = v))} /></Field>
            <Field label="End at" hint="00:00.00: the end of the file"><Secs value={c.end ?? 0} onChange={(v) => p.set((x) => void (x.end = v))} /></Field>
          </>
        )}
      </div>
      {!still && (
        <div class="cq-col">
          <Field label="Plays" hint="0: loops until stopped or devamped"><Num value={c.loops ?? 1} min={0} max={9999} onChange={(v) => p.set((x) => void (x.loops = v))} /></Field>
          <Field label="Rate"><Range value={c.rate ?? 1} min={0.25} max={4} step={0.05} showValue onChange={(v) => p.set((x) => void (x.rate = v), 'rate')} /></Field>
          <Field label="Fade in"><Secs value={c.fadeIn ?? 0} onChange={(v) => p.set((x) => void (x.fadeIn = v || undefined))} /></Field>
          <Field label="Fade out" hint="Before it ends"><Secs value={c.fadeOut ?? 0} onChange={(v) => p.set((x) => void (x.fadeOut = v || undefined))} /></Field>
        </div>
      )}
      {a && !still && <div class="cq-col grow"><Preview src={assetUrl(a)} kind={a.kind} start={c.start ?? 0} /></div>}
    </div>
  );
}

/** Plays a cue's file in the Studio (not in the exhibit), for setting in and out points. */
function Preview(p: { src: string; kind: string; start: number }) {
  const src = p.src;
  return (
    <Field label="Listen / watch here">
      {p.kind === 'audio'
        ? <audio class="cq-preview" src={src} controls preload="metadata" onLoadedMetadata={(e) => void (e.currentTarget.currentTime = p.start)} />
        : <video class="cq-preview" src={src} controls muted={false} preload="metadata" onLoadedMetadata={(e) => void (e.currentTarget.currentTime = p.start)} />}
    </Field>
  );
}

function useOutputs(): [string, string][] {
  const [list, setList] = useState<[string, string][]>([]);
  useEffect(() => {
    navigator.mediaDevices?.enumerateDevices?.().then((ds) => {
      setList(ds.filter((d) => d.kind === 'audiooutput' && d.deviceId && d.deviceId !== 'default').map((d, i) => [d.deviceId, d.label || `Output ${i + 1}`]));
    }).catch(() => {});
  }, []);
  return list;
}

function LevelsTab(p: { cue: ShowCue; set: SetFn }) {
  const c = p.cue;
  const outs = useOutputs();
  const screens = doc.value?.screens ?? [];
  return (
    <div class="cq-grid">
      <div class="cq-col">
        <Field label={`Level ${(c.level ?? 0) <= -59.5 ? '−∞' : `${(c.level ?? 0).toFixed(1)} dB`}`}>
          <Range value={c.level ?? 0} min={-60} max={12} step={0.5} onChange={(v) => p.set((x) => void (x.level = v), 'level')} />
        </Field>
        <Field label={`Pan ${(c.pan ?? 0) === 0 ? 'centre' : (c.pan ?? 0) < 0 ? `${Math.round(-(c.pan ?? 0) * 100)} L` : `${Math.round((c.pan ?? 0) * 100)} R`}`}>
          <Range value={c.pan ?? 0} min={-1} max={1} step={0.05} onChange={(v) => p.set((x) => void (x.pan = v), 'pan')} />
        </Field>
      </div>
      <div class="cq-col">
        {c.type === 'audio' && screens.length > 1 && (
          <Field label="Plays where" hint="The computer that shows this screen plays the sound">
            <Select value={c.screen ?? ''} onChange={(v) => p.set((x) => void (x.screen = v || undefined))} options={[['', `${screens[0]?.name ?? 'First screen'} (default)`], ...screens.slice(1).map((s) => [s.id, s.name] as [string, string])]} />
          </Field>
        )}
        <Field label="Output device" hint="On that computer (where the browser lets the exhibit choose)">
          <Select value={c.device ?? ''} onChange={(v) => p.set((x) => void (x.device = v || undefined))} options={[['', 'Default output'], ...outs, ...(c.device && !outs.some((o) => o[0] === c.device) ? [[c.device, 'Chosen before (not here)'] as [string, string]] : [])]} />
        </Field>
      </div>
    </div>
  );
}

function GeometryTab(p: { cue: ShowCue; set: SetFn }) {
  const c = p.cue;
  const screens = doc.value?.screens ?? [];
  return (
    <div class="cq-grid">
      <div class="cq-col">
        <Field label="Screen">
          <Select value={c.screen ?? ''} onChange={(v) => p.set((x) => void (x.screen = v || undefined))} options={[['', `${screens[0]?.name ?? 'First screen'} (default)`], ...screens.slice(1).map((s) => [s.id, s.name] as [string, string])]} />
        </Field>
        {c.type === 'video' && (
          <Field label="Fill">
            <Select value={c.fill ?? 'fit'} onChange={(v) => p.set((x) => void (x.fill = v))} options={[['fit', 'Fit (whole picture)'], ['fill', 'Fill (crop)'], ['stretch', 'Stretch']]} />
          </Field>
        )}
        <Field label="Stack" hint="Higher shows above lower"><Num value={c.z ?? 0} min={-100} max={100} onChange={(v) => p.set((x) => void (x.z = v))} /></Field>
      </div>
      <div class="cq-col">
        <Field label="Position (px from centre)">
          <div class="row" style={{ gap: '6px' }}>
            <label class="small">X <Num value={c.x ?? 0} min={-20000} max={20000} width={80} onChange={(v) => p.set((x) => void (x.x = v))} /></label>
            <label class="small">Y <Num value={c.y ?? 0} min={-20000} max={20000} width={80} onChange={(v) => p.set((x) => void (x.y = v))} /></label>
          </div>
        </Field>
        <Field label={`Size ${Math.round((c.scale ?? 1) * 100)} %`}><Range value={c.scale ?? 1} min={0.05} max={3} step={0.01} onChange={(v) => p.set((x) => void (x.scale = v), 'scale')} /></Field>
        <Field label={`Turn ${Math.round(c.rotation ?? 0)}°`}><Range value={c.rotation ?? 0} min={-180} max={180} step={1} onChange={(v) => p.set((x) => void (x.rotation = v), 'rot')} /></Field>
        <Field label={`Opacity ${Math.round((c.opacity ?? 1) * 100)} %`}><Range value={c.opacity ?? 1} min={0} max={1} step={0.01} onChange={(v) => p.set((x) => void (x.opacity = v), 'op')} /></Field>
      </div>
    </div>
  );
}

function TextTab(p: { cue: ShowCue; set: SetFn }) {
  const c = p.cue;
  return (
    <div class="cq-grid">
      <div class="cq-col grow">
        <Field label="Text" hint="{name} shows a variable"><textarea class="cq-notes-edit" value={c.text ?? ''} onInput={(e) => p.set((x) => void (x.text = e.currentTarget.value), 'text')} onKeyDown={(e) => e.stopPropagation()} /></Field>
      </div>
      <div class="cq-col">
        <Field label="Font"><Select value={c.font ?? 'Noto Sans'} onChange={(v) => p.set((x) => void (x.font = v))} options={[['Noto Sans', 'Noto Sans (all scripts)'], ['JetBrains Mono', 'JetBrains Mono'], ['serif', 'Serif']]} /></Field>
        <Field label="Size"><Num value={c.size ?? 96} min={6} max={600} onChange={(v) => p.set((x) => void (x.size = v))} /></Field>
        <Field label="Colour"><Color value={c.textColor ?? '#ffffff'} onChange={(v) => p.set((x) => void (x.textColor = v))} /></Field>
      </div>
    </div>
  );
}

function FadeTab(p: { cue: ShowCue; set: SetFn }) {
  const c = p.cue;
  const f = c.fade ?? {};
  const target = allCues().find((x) => x.id === c.target);
  const setF = (fn: (f: NonNullable<ShowCue['fade']>) => void, key = '') => p.set((x) => {
    x.fade ??= {};
    fn(x.fade);
  }, key);
  const row = (key: 'level' | 'pan' | 'opacity' | 'x' | 'y' | 'scale', label: string, min: number, max: number, step: number, def: number, show: (v: number) => string) => (
    <div class="cq-fade-row" key={key}>
      <Check value={f[key] !== undefined} onChange={(v) => setF((x) => void (x[key] = v ? def : undefined))} label={label} />
      {f[key] !== undefined && (
        <>
          <Range value={f[key]!} min={min} max={max} step={step} onChange={(v) => setF((x) => void (x[key] = v), `fade.${key}`)} />
          <span class="mono small cq-val">{show(f[key]!)}</span>
        </>
      )}
    </div>
  );
  const picture = !target || target.type === 'video' || target.type === 'text' || target.type === 'group';
  const sound = !target || target.type === 'audio' || target.type === 'video' || target.type === 'group';
  return (
    <div class="cq-grid">
      <div class="cq-col grow">
        {!target && <p class="hint">Choose the cue to fade under Basics (select a cue, then add a Fade cue: it targets it).</p>}
        {sound && row('level', 'Level', -60, 12, 0.5, -60, (v) => (v <= -59.5 ? '−∞ dB' : `${v.toFixed(1)} dB`))}
        {sound && row('pan', 'Pan', -1, 1, 0.05, 0, (v) => (v === 0 ? 'C' : v < 0 ? `${Math.round(-v * 100)} L` : `${Math.round(v * 100)} R`))}
        {picture && row('opacity', 'Opacity', 0, 1, 0.01, 0, (v) => `${Math.round(v * 100)} %`)}
        {picture && row('x', 'Position X', -4000, 4000, 1, 0, (v) => `${Math.round(v)} px`)}
        {picture && row('y', 'Position Y', -4000, 4000, 1, 0, (v) => `${Math.round(v)} px`)}
        {picture && row('scale', 'Size', 0.05, 3, 0.01, 1, (v) => `${Math.round(v * 100)} %`)}
      </div>
      <div class="cq-col">
        <Field label="Curve"><Select value={f.curve ?? 's-curve'} onChange={(v) => setF((x) => void (x.curve = v))} options={[['s-curve', 'S-curve'], ['linear', 'Linear'], ['exponential', 'Exponential']]} /></Field>
        <Field label="Duration"><Secs value={c.duration ?? 0} onChange={(v) => p.set((x) => void (x.duration = v))} /></Field>
        <Check value={!!f.stopWhenDone} onChange={(v) => setF((x) => void (x.stopWhenDone = v || undefined))} label="Stop target when done" />
        <div class="row" style={{ gap: '6px', marginTop: '8px' }}>
          <button onClick={() => setF((x) => Object.assign(x, sound ? { level: -60 } : {}, picture ? { opacity: 0 } : {}, { stopWhenDone: true }))}>Fade out & stop</button>
          <button onClick={() => setF((x) => Object.assign(x, sound ? { level: target?.level ?? 0 } : {}, picture ? { opacity: target?.opacity ?? 1 } : {}, { stopWhenDone: undefined }))}>Fade back to cue’s own</button>
        </div>
      </div>
    </div>
  );
}

const CH_NAMES: Record<string, string> = { r: 'red', g: 'green', b: 'blue', w: 'white', a: 'amber', i: 'intensity', c: 'cyan', m: 'magenta', y: 'yellow', x: 'unused' };

/** The channels of a patched light (coarse channels only; at most 96). */
export function fixtureChannels(fx: DmxFixture, t: FixtureType): CueLightLevel[] {
  const out: CueLightLevel[] = [];
  let u = fx.universe;
  let ch = fx.address;
  const add = (label: string) => {
    out.push({ universe: u, channel: ch, value: 0, label });
  };
  for (const h of t.head ?? []) {
    if (ch > 512) {
      u++;
      ch = 1;
    }
    add(`${fx.name} ${h.name}`);
    ch++;
  }
  const px = Math.max(1, t.cols * t.rows);
  const per = t.color.length * (t.fine ? 2 : 1);
  for (let i = 0; i < px && out.length < 96; i++) {
    if (ch + per - 1 > 512) {
      u++;
      ch = 1;
    }
    for (const k of t.color) {
      if (k !== 'x') add(`${fx.name}${px > 1 ? ` ${i + 1}` : ''} ${CH_NAMES[k] ?? k}`);
      ch += t.fine ? 2 : 1;
    }
  }
  for (const tl of t.tail ?? []) {
    if (ch > 512) {
      u++;
      ch = 1;
    }
    add(`${fx.name} ${tl.name}`);
    ch++;
  }
  return out.slice(0, 96);
}

function LightsTab(p: { cue: ShowCue; set: SetFn }) {
  const c = p.cue;
  const levels = c.levels ?? [];
  const [all, setAll] = useState(100);
  const fixtures = (doc.value?.lighting?.outputs ?? []).flatMap((o) => o.fixtures.map((f) => ({ f, t: doc.value!.lighting!.fixtures.find((t) => t.id === f.type) })).filter((x) => x.t));
  const setL = (i: number, fn: (l: CueLightLevel) => void, key = '') => p.set((x) => {
    const l = x.levels?.[i];
    if (l) fn(l);
  }, key);
  return (
    <div class="cq-col grow">
      <div class="row" style={{ gap: '6px', flexWrap: 'wrap', marginBottom: '6px' }}>
        <button onClick={() => p.set((x) => {
          const last = x.levels?.at(-1);
          (x.levels ??= []).push({ universe: last?.universe ?? 0, channel: Math.min(512, (last?.channel ?? 0) + 1), value: 100 });
        })}>+ Channel</button>
        {fixtures.length > 0 && (
          <select value="" onChange={(e) => {
            const pick = fixtures.find((x) => x.f.id === e.currentTarget.value);
            if (pick) p.set((x) => void (x.levels ??= []).push(...fixtureChannels(pick.f, pick.t!).filter((n) => !x.levels!.some((o) => o.universe === n.universe && o.channel === n.channel))));
          }}>
            <option value="">+ Light from the patch…</option>
            {fixtures.map((x) => <option key={x.f.id} value={x.f.id}>{x.f.name} (U{x.f.universe}.{x.f.address})</option>)}
          </select>
        )}
        <span class="grow" />
        <label class="small">All to <Num value={all} min={0} max={100} width={56} onChange={setAll} /> %</label>
        <button disabled={!levels.length} onClick={() => p.set((x) => x.levels?.forEach((l) => void (l.value = all)))}>Set</button>
        <button class="danger" disabled={!levels.length} onClick={() => p.set((x) => void (x.levels = []))}>Clear</button>
      </div>
      {!levels.length ? <p class="hint">Levels fade from where each channel is to these over the cue’s duration (the highest of running cues and the lighting picture wins). Universe numbers follow the first DMX output’s protocol.</p> : (
        <div class="cq-lights">
          {levels.map((l, i) => (
            <div class="cq-light" key={i}>
              <Text value={l.label ?? ''} placeholder={`Channel ${l.channel}`} onChange={(v) => setL(i, (x) => void (x.label = v || undefined))} />
              <label class="small">U <Num value={l.universe} min={0} max={32767} width={56} onChange={(v) => setL(i, (x) => void (x.universe = v))} /></label>
              <label class="small">Ch <Num value={l.channel} min={1} max={512} width={56} onChange={(v) => setL(i, (x) => void (x.channel = v))} /></label>
              <Range value={l.value} min={0} max={100} step={1} onChange={(v) => setL(i, (x) => void (x.value = v), `lv${i}`)} />
              <span class="mono small cq-val">{Math.round(l.value)} %</span>
              <button class="ghost small" title="Remove" onClick={() => p.set((x) => void x.levels?.splice(i, 1))}>✕</button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function parseArgs(s: string): (number | string | boolean)[] {
  const out: (number | string | boolean)[] = [];
  const re = /"([^"]*)"|'([^']*)'|([^\s,]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) {
    if (m[1] !== undefined || m[2] !== undefined) out.push(m[1] ?? m[2]);
    else if (m[3] === 'true' || m[3] === 'false') out.push(m[3] === 'true');
    else if (m[3] !== '' && Number.isFinite(Number(m[3]))) out.push(Number(m[3]));
    else out.push(m[3]);
  }
  return out;
}

const argsText = (a: (number | string | boolean)[] | undefined) => (a ?? []).map((x) => (typeof x === 'string' ? (/[\s,]/.test(x) || x === '' || Number.isFinite(Number(x)) ? `"${x}"` : x) : String(x))).join(' ');

/** A 4D theatre (5Dx Control Server): which theatre, what to do, the programme's code. */
function TheatreTab(p: { cue: ShowCue; set: SetFn }) {
  const t = p.cue.theatre ?? { device: '', command: 'play' as const, code: 1 };
  const setT = (fn: (t: NonNullable<ShowCue['theatre']>) => void, key = '') => p.set((x) => {
    x.theatre ??= { device: '', command: 'play', code: 1 };
    fn(x.theatre);
  }, key);
  const [programmes, setProgrammes] = useState<{ programme_id: number; name: string; duration_s?: number }[] | null>(null);
  useEffect(() => {
    setProgrammes(null);
    if (!t.device) return;
    api<any>('/api/hw/theatre', { device: t.device }).then((r) => setProgrammes(Array.isArray(r.programmes) ? r.programmes : r.programmes?.programmes ?? [])).catch(() => setProgrammes([]));
  }, [t.device]);
  return (
    <div class="cq-grid">
      <div class="cq-col">
      <Field label="4D theatre (5Dx)"><Select value={t.device} onChange={(device) => setT((x) => void (x.device = device))} options={theatres()} /></Field>
      <Field label="Do"><Select value={t.command} onChange={(command: TheatreCommand) => setT((x) => void (x.command = command))} options={THEATRE_COMMANDS} /></Field>
      {t.command === 'play' && (
        <Field label="Programme (its code)">
          {programmes?.length
            ? <Select value={String(t.code ?? 1)} onChange={(v) => setT((x) => void (x.code = Number(v)))} options={programmes.map((q) => [String(q.programme_id), `${q.programme_id} · ${q.name}${q.duration_s ? ` (${Math.round(q.duration_s)} s)` : ''}`] as [string, string])} />
            : <Num value={t.code ?? 1} min={1} max={9999} step={1} onChange={(v) => setT((x) => void (x.code = v), 'theatre-code')} />}
        </Field>
      )}
      {t.command === 'black' && <Check value={t.on !== false} onChange={(on) => setT((x) => void (x.on = on))} label="Black screens on (off: the picture comes back)" />}
      <p class="hint">The theatre’s Control Server starts every headset and motion seat together a few seconds after the cue. Outputs must be armed (Hardware or the operator panel).</p>
      </div>
    </div>
  );
}

function NetworkTab(p: { cue: ShowCue; set: SetFn }) {
  const n = p.cue.net ?? { kind: 'osc' as const };
  const setN = (fn: (n: NonNullable<ShowCue['net']>) => void, key = '') => p.set((x) => {
    x.net ??= { kind: 'osc' };
    fn(x.net);
  }, key);
  return (
    <div class="cq-grid">
      <div class="cq-col">
        <Field label="Send"><Select value={n.kind} onChange={(v) => setN((x) => void (x.kind = v))} options={[['osc', 'OSC message (UDP)'], ['udp', 'UDP text'], ['tcp', 'TCP text'], ['http', 'HTTP request']]} /></Field>
        {n.kind !== 'http' && (
          <div class="row" style={{ gap: '6px' }}>
            <Field label="Host"><Text mono value={n.host ?? ''} placeholder="192.168.1.20" onChange={(v) => setN((x) => void (x.host = v.trim()))} /></Field>
            <Field label="Port"><Num value={n.port ?? 0} min={1} max={65535} width={80} onChange={(v) => setN((x) => void (x.port = v))} /></Field>
          </div>
        )}
      </div>
      <div class="cq-col grow">
        {n.kind === 'osc' && (
          <>
            <Field label="Address" hint="{name} puts in a variable"><Text mono value={n.address ?? ''} placeholder="/light/1" onChange={(v) => setN((x) => void (x.address = v.trim()))} /></Field>
            <Field label="Arguments" hint='Numbers, true/false and text, separated by spaces ("quotes" for text with spaces)'><Text mono value={argsText(n.args)} onChange={(v) => setN((x) => void (x.args = parseArgs(v)))} /></Field>
          </>
        )}
        {(n.kind === 'udp' || n.kind === 'tcp') && (
          <Field label="Text to send" hint="{name} puts in a variable; \n and \r end lines"><Text mono value={n.data ?? ''} onChange={(v) => setN((x) => void (x.data = v))} /></Field>
        )}
        {n.kind === 'http' && (
          <>
            <div class="row" style={{ gap: '6px' }}>
              <Field label="Method"><Select value={n.method || 'POST'} onChange={(v) => setN((x) => void (x.method = v))} options={[['GET', 'GET'], ['POST', 'POST'], ['PUT', 'PUT'], ['PATCH', 'PATCH'], ['DELETE', 'DELETE']]} /></Field>
              <div class="grow"><Field label="Address (URL)"><Text mono value={n.url ?? ''} placeholder="http://192.168.1.30/api/go" onChange={(v) => setN((x) => void (x.url = v.trim()))} /></Field></div>
            </div>
            <Field label="Body" hint="{name} puts in a variable"><Text mono multiline value={n.body ?? ''} onChange={(v) => setN((x) => void (x.body = v))} /></Field>
          </>
        )}
      </div>
    </div>
  );
}

function useMidiPorts(): string[] {
  const [ports, setPorts] = useState<string[]>([]);
  useEffect(() => {
    api<{ outputs: string[] }>('/api/io/midi').then((r) => setPorts(r.outputs ?? [])).catch(() => {});
  }, []);
  return ports;
}

function MidiTab(p: { cue: ShowCue; set: SetFn }) {
  const m = p.cue.midi ?? { kind: 'note-on' as const };
  const ports = useMidiPorts();
  const setM = (fn: (m: NonNullable<ShowCue['midi']>) => void) => p.set((x) => {
    x.midi ??= { kind: 'note-on' };
    fn(x.midi);
  });
  const msc = m.msc ?? { device: 127, command: 'go' as const };
  return (
    <div class="cq-grid">
      <div class="cq-col">
        <Field label="Port">
          <Select value={m.port ?? ''} onChange={(v) => setM((x) => void (x.port = v || undefined))} options={[['', 'First MIDI output'], ...ports.map((n) => [n, n] as [string, string]), ...(m.port && !ports.includes(m.port) ? [[m.port, `${m.port} (not here)`] as [string, string]] : [])]} />
        </Field>
        <Field label="Message">
          <Select value={m.kind} onChange={(v) => setM((x) => void (x.kind = v))} options={[['note-on', 'Note on'], ['note-off', 'Note off'], ['cc', 'Control change'], ['pc', 'Program change'], ['msc', 'MIDI Show Control'], ['sysex', 'SysEx']]} />
        </Field>
      </div>
      <div class="cq-col grow">
        {['note-on', 'note-off', 'cc', 'pc'].includes(m.kind) && (
          <div class="row" style={{ gap: '8px', flexWrap: 'wrap' }}>
            <label class="small">Channel <Num value={m.channel ?? 1} min={1} max={16} width={56} onChange={(v) => setM((x) => void (x.channel = v))} /></label>
            <label class="small">{m.kind === 'cc' ? 'Controller' : m.kind === 'pc' ? 'Program' : 'Note'} <Num value={m.number ?? 0} min={0} max={127} width={60} onChange={(v) => setM((x) => void (x.number = v))} /></label>
            {m.kind !== 'pc' && <label class="small">{m.kind === 'cc' ? 'Value' : 'Velocity'} <Num value={m.value ?? 0} min={0} max={127} width={60} onChange={(v) => setM((x) => void (x.value = v))} /></label>}
          </div>
        )}
        {m.kind === 'msc' && (
          <div class="row" style={{ gap: '8px', flexWrap: 'wrap' }}>
            <label class="small">Device ID <Num value={msc.device} min={0} max={127} width={60} onChange={(v) => setM((x) => void (x.msc = { ...msc, device: v }))} /></label>
            <Select value={msc.command} onChange={(v) => setM((x) => void (x.msc = { ...msc, command: v }))} options={[['go', 'GO'], ['stop', 'STOP'], ['resume', 'RESUME'], ['load', 'LOAD'], ['all-off', 'ALL OFF'], ['reset', 'RESET']]} />
            <label class="small">Cue <Text mono value={msc.cue ?? ''} placeholder="12.5" onChange={(v) => setM((x) => void (x.msc = { ...msc, cue: v.trim() || undefined }))} /></label>
            <label class="small">List <Text mono value={msc.list ?? ''} placeholder="1" onChange={(v) => setM((x) => void (x.msc = { ...msc, list: v.trim() || undefined }))} /></label>
            <span class="hint">Device 127: everyone</span>
          </div>
        )}
        {m.kind === 'sysex' && (
          <Field label="Bytes (hex)" hint="F0 … F7; the F0 and F7 are added when left out"><Text mono value={m.sysex ?? ''} placeholder="F0 7D 01 02 F7" onChange={(v) => setM((x) => void (x.sysex = v))} /></Field>
        )}
      </div>
    </div>
  );
}

function TimecodeTab(p: { cue: ShowCue; set: SetFn }) {
  const tc = p.cue.tc ?? { op: 'start' as const };
  return (
    <div class="cq-grid">
      <div class="cq-col">
        <Field label="Show timecode"><Select value={tc.op} onChange={(v) => p.set((x) => void (x.tc = { ...tc, op: v }))} options={[['start', 'Start (run)'], ['stop', 'Stop'], ['locate', 'Locate (jump to)']]} /></Field>
        {tc.op !== 'stop' && <Field label={tc.op === 'start' ? 'From (empty: where it is)' : 'To'}><Secs value={tc.at ?? 0} onChange={(v) => p.set((x) => void (x.tc = { ...tc, at: v }))} /></Field>}
        <p class="hint">The show timecode is what the Installation sends as LTC or MTC and what timecode triggers follow.</p>
      </div>
    </div>
  );
}

function GroupTab(p: { cue: ShowCue; set: SetFn }) {
  const c = p.cue;
  const modes: [NonNullable<ShowCue['mode']>, string, string][] = [
    ['timeline', 'Start all at once (timeline)', 'Every cue inside starts together; each one’s pre-wait places it in time.'],
    ['first-enter', 'Start first, enter group', 'The first cue inside starts; the playhead moves inside the group, so GO steps through it.'],
    ['first-go', 'Start first, go to next cue', 'The first cue inside starts (and its auto-continues follow); the playhead moves past the group.'],
    ['playlist', 'Playlist', 'The cues inside play one after another (each when the one before ends).'],
    ['random', 'Start a random cue', 'One cue inside, chosen at random each time, plays.'],
  ];
  return (
    <div class="cq-grid">
      <div class="cq-col grow">
        {modes.map(([m, label, help]) => (
          <label key={m} class={`cq-mode${(c.mode ?? 'timeline') === m ? ' on' : ''}`}>
            <input type="radio" name={`mode-${c.id}`} checked={(c.mode ?? 'timeline') === m} onChange={() => p.set((x) => void (x.mode = m))} />
            <span><b>{label}</b><br /><span class="hint">{help}</span></span>
          </label>
        ))}
      </div>
      <div class="cq-col">
        {(c.mode === 'playlist' || c.mode === 'random') && <Check value={!!c.loop} onChange={(v) => p.set((x) => void (x.loop = v || undefined))} label="Loop" hint="Keeps playing until stopped or devamped" />}
        <p class="hint">{c.children?.length ?? 0} cue{c.children?.length === 1 ? '' : 's'} inside. Drag cues onto the group to put them in it.</p>
      </div>
    </div>
  );
}
