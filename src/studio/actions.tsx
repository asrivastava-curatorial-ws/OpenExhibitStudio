// Editors for behaviour: actions ("do"), triggers ("when"), conditions ("if") and operands —
// all with pickers for the exhibit's own scenes, layers, variables, timelines and channels,
// and plain-language sentences describing them.

import { useState } from 'preact/hooks';
import type { Action, Condition, Operand, TheatreCommand, Trigger } from '../shared/model';
import { doc, allVariables, allChannels, layerName, sceneName } from './state';
import { Select, Num, Text, Check } from '../ui/kit';
import { text } from '../shared/model';
import { TimecodeInput } from '../ui/timecode';
import { settingsRate, tcLabel } from '../shared/timecode';
import type { FieldDef } from '../shared/defs';
import { pluginHost } from '../engine/plugins';
import { TranslitButton, TranslitPanel, hasTranslit } from './translit';
import { DatabasePick, SqlValues } from './data';
import { scriptOf } from '../shared/translit';

export const ACTIONS: [Action['type'], string][] = [
  ['goto', 'Go to scene'], ['back', 'Go back'], ['page', 'Next / previous page'], ['set', 'Set variable'], ['add', 'Add to variable'],
  ['toggle', 'Switch variable on/off'], ['random', 'Random number'], ['push', 'Add to list'], ['show', 'Show layer'], ['hide', 'Hide layer'],
  ['play', 'Play timeline'], ['pause', 'Pause timeline'], ['stop', 'Stop timeline'], ['seek', 'Jump in timeline'], ['media', 'Video / sound control'],
  ['sound', 'Play a sound'], ['emit', 'Send an event'], ['output', 'Send to hardware output'], ['language', 'Change language'],
  ['wait', 'Wait'], ['booth', 'Green screen booth'], ['audience', 'Live audience'], ['launch', 'Start an app'], ['reset', 'Start a new visit'],
  ['mixer', 'Mixer: clips, columns, tempo'], ['param', 'Set a live parameter'], ['webhook', 'Call a web address (webhook)'], ['mqtt', 'Publish an MQTT message'],
  ['sql', 'Write to a database (SQL)'], ['ws', 'Send on a WebSocket'],
  ['email', 'Send an e-mail'], ['circuit', 'Electronics: start, stop or signal a circuit'], ['motion', 'Animatronics: play, stop, home or relax a figure'], ['timecode', 'Timecode: play, pause, stop, locate'],
  ['passport', 'Passport: points, data or a badge for the visitor scanned last'],
  ['theatre', '4D theatre: play, pause or stop a programme (5Dx)'],
  ['plugin', 'Plug-in action'],
];

export const MIXER_OPS: [string, string][] = [
  ['launch', 'Play a clip'], ['column', 'Play a column'], ['clear', 'Clear a layer'], ['clear-all', 'Clear every layer'], ['next', 'Next clip on a layer'],
  ['previous', 'Previous clip on a layer'], ['random', 'Random clip on a layer'], ['deck', 'Switch deck'], ['xfade', 'Move the crossfader'],
  ['opacity', 'Set layer or master opacity'], ['bypass', 'Bypass a layer'], ['solo', 'Solo a layer'], ['speed', 'Clip speed on a layer'],
  ['dir', 'Clip direction on a layer'], ['seek', 'Jump in the clip on a layer'], ['cue', 'Jump to a cue point on a layer'], ['tap', 'Tap tempo'], ['resync', 'Resync the beat'], ['bpm', 'Set the tempo (BPM)'],
];

/** What a 4D theatre (5Dx) can be told. */
export const THEATRE_COMMANDS: [TheatreCommand, string][] = [['play', 'Play a programme'], ['pause', 'Pause'], ['resume', 'Resume'], ['stop', 'Stop (seats back to rest)'], ['restart', 'Restart the programme'], ['sync', 'Sync all devices'], ['black', 'Black screens']];

/** The 5Dx theatres in Hardware. */
export function theatres(): [string, string][] {
  const list = (doc.value?.devices ?? []).filter((x) => x.transport === '5dx');
  return list.length ? list.map((x) => [x.id, x.name] as [string, string]) : [['', 'add a 5Dx theatre in Hardware']];
}

export function defaultAction(type: Action['type']): Action {
  const d = doc.value!;
  const firstScene = d.scenes[0]?.id ?? '';
  const firstTl = d.timelines[0]?.id ?? '';
  switch (type) {
    case 'goto': return { type, scene: firstScene };
    case 'back': return { type };
    case 'page': return { type, delta: 1 };
    case 'set': case 'add': return { type, var: allVariables()[0] ?? 'score', value: { value: type === 'add' ? 1 : 0 } };
    case 'toggle': return { type, var: allVariables()[0] ?? 'on' };
    case 'random': return { type, var: 'number', min: 1, max: 6, integer: true };
    case 'push': return { type, var: 'list', value: { event: true } };
    case 'show': case 'hide': return { type, layer: d.scenes.flatMap((s) => s.layers)[0]?.id ?? '' };
    case 'play': case 'pause': case 'stop': return { type, timeline: firstTl };
    case 'seek': return { type, timeline: firstTl, at: 0 };
    case 'media': return { type, layer: '', command: 'restart' };
    case 'sound': return { type, asset: Object.values(d.assets).find((a) => a.kind === 'audio')?.id ?? '' };
    case 'emit': return { type, event: 'my-event' };
    case 'output': return { type, channel: allChannels('out')[0] ?? 'lamp', value: { value: 1 } };
    case 'language': return { type, lang: d.languages[0] ?? 'en' };
    case 'wait': return { type, seconds: 1 };
    case 'booth': return { type, command: 'photo' };
    case 'audience': return { type, command: 'next' };
    case 'launch': return { type, app: d.plugins.find((p) => p.kind === 'app')?.id ?? '' };
    case 'reset': return { type };
    case 'mixer': return { type, comp: d.compositions?.[0]?.id ?? '', op: 'column', column: 1 };
    case 'param': return { type, param: '', value: { value: 1 } };
    case 'webhook': return { type, url: 'http://', method: 'POST', body: '{"exhibit": "{exhibit}", "event": "{event}"}', headers: [['Content-Type', 'application/json']] };
    case 'mqtt': return { type, topic: 'museum/exhibit', payload: '{event}' };
    case 'sql': return { type, db: '', sql: 'INSERT INTO visits (exhibit, at) VALUES (?, ?)', params: ['{exhibit}', '{date} {time}'] };
    case 'ws': return { type, source: d.data?.sources.find((x) => x.kind === 'ws')?.id ?? '', message: '{"event": "{event}"}' };
    case 'email': return { type, to: '', subject: 'Exhibit alert', body: 'Something happened at {exhibit}.' };
    case 'circuit': return { type, circuit: d.circuits?.[0]?.id ?? '', command: 'start' };
    case 'motion': return { type, rig: d.motions?.[0]?.id ?? '', command: 'play', clip: d.motions?.[0]?.clips[0]?.id };
    case 'passport': return { type, op: 'points', value: { value: 10 } };
    case 'timecode': return { type, op: 'play' };
    case 'theatre': return { type, device: d.devices.find((x) => x.transport === '5dx')?.id ?? '', command: 'play', code: { value: 1 } };
    case 'plugin': {
      const [key, a] = [...pluginHost.actions.entries()][0] ?? ['', null];
      return { type, plugin: key, params: { ...(a?.def.defaults ?? {}) } };
    }
  }
}

function compOptions(): [string, string][] {
  return (doc.value?.compositions ?? []).map((c) => [c.id, c.name]);
}
function mixLayerOptions(comp: string): [string, string][] {
  const c = doc.value?.compositions?.find((x) => x.id === comp) ?? doc.value?.compositions?.[0];
  return [
    ...(c?.layers ?? []).map((l, i) => [l.id, `${i + 1}. ${l.name}`] as [string, string]).reverse(),
    ...(c?.groups ?? []).map((g) => [g.id, `Group: ${g.name}`] as [string, string]),
  ];
}
function clipOptions(comp: string, layer: string): [string, string][] {
  const c = doc.value?.compositions?.find((x) => x.id === comp) ?? doc.value?.compositions?.[0];
  const out: [string, string][] = [];
  c?.decks.forEach((dk) => dk.columns.forEach((col, ci) => {
    for (const [lid, clip] of Object.entries(col.clips)) if (!layer || lid === layer) out.push([clip.id, `${clip.name} · ${dk.name} column ${ci + 1}`]);
  }));
  return out;
}

/** An editor for the mixer action (shared by rules and control mappings). */
export function MixerActionEditor(p: { a: any; set: (patch: any) => void }) {
  const a = p.a;
  const layerOps = ['launch', 'clear', 'next', 'previous', 'random', 'bypass', 'solo', 'speed', 'dir', 'seek', 'cue', 'opacity'];
  const valueOps: Record<string, string> = { xfade: '0 = side A, 1 = side B', opacity: '0 to 1', speed: '1 = normal speed', dir: '1 forward, -1 backward, 0 pause', seek: 'seconds into the clip', bpm: 'beats per minute', deck: 'deck number' };
  return (
    <>
      <div class="grid2">
        <Select value={a.comp} onChange={(comp) => p.set({ comp })} options={compOptions()} />
        <Select value={a.op} onChange={(op) => p.set({ op })} options={MIXER_OPS} />
      </div>
      {layerOps.includes(a.op) && <Select value={a.layer ?? ''} onChange={(layer) => p.set({ layer, clip: undefined })} options={[['', a.op === 'opacity' ? 'master (composition)' : '(choose a layer)'], ...mixLayerOptions(a.comp)]} />}
      {a.op === 'launch' && <Select value={a.clip ?? ''} onChange={(clip) => p.set({ clip })} options={[['', '(choose a clip)'], ...clipOptions(a.comp, a.layer ?? '')]} />}
      {a.op === 'column' && <div class="row"><span class="small muted">column</span><Num value={Number(a.column) || 1} onChange={(column) => p.set({ column })} min={1} width={80} /></div>}
      {a.op === 'cue' && <div class="row"><span class="small muted">cue point</span><Num value={Number(a.cue) || 1} onChange={(cue) => p.set({ cue: Math.round(cue) })} min={1} max={8} width={80} /></div>}
      {valueOps[a.op] && <><OperandInput value={a.value} onChange={(value) => p.set({ value })} /><span class="small muted">{valueOps[a.op]}</span></>}
    </>
  );
}

function scenesOptions(): [string, string][] {
  return (doc.value?.scenes ?? []).map((s) => [s.id, s.name]);
}
function screenOptions(any = true): [string, string][] {
  return [...(any ? [['', 'where it happened'] as [string, string]] : []), ...(doc.value?.screens ?? []).map((s) => [s.id, s.name] as [string, string])];
}
/** Layers whose 'change' a rule can wait for (a story explorer changes when an entry opens: its name; a simulation
 *  when its scene changes: the scene's id). */
const CHANGING = ['slider', 'toggle', 'input', 'drawing', 'voting', 'cloud', 'story', 'sim'];

const MEDIA_LAYERS = ['video', 'audio', 'animation', 'swf', 'shockwave', 'sky', 'story', 'sim'];

/** Play, pause or restart a video, sound or movie; animations can also go to a frame or label. */
function MediaAction(p: { a: Extract<Action, { type: 'media' }>; set: (patch: Partial<Extract<Action, { type: 'media' }>>) => void }) {
  const a = p.a;
  const type = (doc.value?.scenes ?? []).flatMap((s) => s.layers).find((l) => l.id === a.layer)?.type;
  const commands: [string, string][] = type === 'story' ? [['restart', 'Back to the start'], ['gotoStop', 'Open an entry']] : type === 'sim' ? [['restart', 'Start afresh'], ['gotoStop', 'Open a guided experiment']] : [['play', 'Play'], ['pause', 'Pause'], ['restart', 'Restart']];
  if (type === 'animation') commands.push(['gotoPlay', 'Go to frame and play'], ['gotoStop', 'Go to frame and stop']);
  if (type === 'sky') commands.push(['gotoPlay', 'Go to a step (or an object) and play'], ['gotoStop', 'Go to a step (or an object) and stop']);
  const going = a.command === 'gotoPlay' || a.command === 'gotoStop';
  const what = type === 'story' ? 'Entry (its name)' : type === 'sim' ? 'Experiment (its id)' : type === 'sky' ? 'Step number or object name' : 'Frame number or label';
  return (
    <>
      <div class="grid2">
        <Select value={a.layer} onChange={(layer) => p.set({ layer })} options={layerOptions((t) => MEDIA_LAYERS.includes(t))} />
        <Select value={a.command} onChange={(command) => p.set({ command: command as any })} options={commands} />
      </div>
      {going && (
        <label class="field"><span>{what}</span>
          <Suggest value={a.frame ?? ''} onChange={(frame) => p.set({ frame })} options={type === 'story' ? storyNames(a.layer) : type === 'sim' ? [] : animationLabels(a.layer)} placeholder={type === 'story' ? 'a name' : type === 'sim' ? 'the experiment’s id in the pack' : '1 or a label'} />
        </label>
      )}
    </>
  );
}

function storyNames(layerId: string): string[] {
  const d = doc.value;
  const layer = d?.scenes.flatMap((s) => s.layers).find((l) => l.id === layerId);
  const st = d?.stories?.find((x) => x.id === layer?.props.story) ?? d?.stories?.[0];
  return (st?.entries ?? []).map((e) => e.name).sort();
}

function animationLabels(layerId: string): string[] {
  const d = doc.value;
  const layer = d?.scenes.flatMap((s) => s.layers).find((l) => l.id === layerId);
  const anim = d?.animations?.find((x) => x.id === layer?.props.animation);
  const out = new Set<string>();
  for (const l of anim?.timeline.layers ?? []) for (const k of l.keyframes) if (k.label) out.add(k.label);
  return [...out];
}

function layerOptions(filter?: (t: string) => boolean): [string, string][] {
  return (doc.value?.scenes ?? []).flatMap((s) => s.layers.filter((l) => !filter || filter(l.type)).map((l) => [l.id, `${l.name} · ${s.name}`] as [string, string]));
}
function timelineOptions(): [string, string][] {
  return (doc.value?.timelines ?? []).map((t) => [t.id, t.name]);
}

/** A text field with suggestions (variables, channels, events). */
export function Suggest(p: { value: string; onChange: (v: string) => void; options: string[]; placeholder?: string }) {
  const id = `dl-${Math.random().toString(36).slice(2, 8)}`;
  return (
    <>
      <input type="text" list={id} value={p.value} placeholder={p.placeholder} onChange={(e) => p.onChange(e.currentTarget.value.trim())} />
      <datalist id={id}>{p.options.map((o) => <option key={o} value={o} />)}</datalist>
    </>
  );
}

export function OperandInput(p: { value: Operand | undefined; onChange: (v: Operand) => void; allowEvent?: boolean }) {
  const v = p.value ?? { value: '' };
  const kind = 'var' in v ? 'var' : 'event' in v ? 'event' : 'value';
  return (
    <div class="row" style={{ gap: '4px' }}>
      <div style={{ width: '120px', flex: 'none' }}>
        <Select value={kind} onChange={(k) => p.onChange(k === 'var' ? { var: allVariables()[0] ?? '' } : k === 'event' ? { event: true } : { value: '' })}
          options={[['value', 'the value'], ['var', 'the variable'], ...(p.allowEvent !== false ? [['event', 'what arrived'] as [string, string]] : [])]} />
      </div>
      {kind === 'value' && <input type="text" value={String((v as any).value ?? '')} onChange={(e) => p.onChange({ value: parseValue(e.currentTarget.value) })} placeholder="number or text; {name} inserts a variable" />}
      {kind === 'var' && <Suggest value={(v as any).var} onChange={(x) => p.onChange({ var: x })} options={allVariables()} />}
      {kind === 'event' && <span class="small muted grow">(the press, slider value, sensor reading…)</span>}
    </div>
  );
}

export function parseValue(s: string): any {
  if (s.trim() === '') return '';
  if (s === 'true') return true;
  if (s === 'false') return false;
  const n = Number(s);
  return Number.isFinite(n) && /^-?\d*\.?\d+(e-?\d+)?$/i.test(s.trim()) ? n : s;
}

export function ActionEditor(p: { action: Action; onChange: (a: Action) => void }) {
  const a = p.action as any;
  const set = (patch: any) => p.onChange({ ...a, ...patch });
  const d = doc.value!;
  return (
    <div class="col" style={{ gap: '4px' }}>
      <Select value={a.type} onChange={(t) => p.onChange(defaultAction(t))} options={ACTIONS} />
      {a.type === 'goto' && <div class="grid2"><Select value={a.scene} onChange={(scene) => set({ scene })} options={scenesOptions()} /><Select value={a.screen ?? ''} onChange={(screen) => set({ screen: screen || undefined })} options={screenOptions()} /></div>}
      {a.type === 'back' && <Select value={a.screen ?? ''} onChange={(screen) => set({ screen: screen || undefined })} options={screenOptions()} />}
      {a.type === 'page' && <div class="grid2"><Select value={String(a.delta)} onChange={(v) => set({ delta: Number(v) })} options={[['1', 'Next page'], ['-1', 'Previous page'], ['0', 'Page number that arrived']]} /><Select value={a.screen ?? ''} onChange={(screen) => set({ screen: screen || undefined })} options={screenOptions()} /></div>}
      {(a.type === 'set' || a.type === 'add' || a.type === 'push') && (
        <>
          <Suggest value={a.var} onChange={(v) => set({ var: v })} options={allVariables()} placeholder="variable name" />
          <OperandInput value={a.value} onChange={(value) => set({ value })} />
          {a.type === 'push' && <div class="row"><span class="small muted">keep newest</span><Num value={a.max ?? 100} onChange={(max) => set({ max })} min={1} width={80} /></div>}
        </>
      )}
      {a.type === 'toggle' && <Suggest value={a.var} onChange={(v) => set({ var: v })} options={allVariables()} />}
      {a.type === 'random' && <div class="grid3"><Suggest value={a.var} onChange={(v) => set({ var: v })} options={allVariables()} /><Num value={a.min} onChange={(min) => set({ min })} /><Num value={a.max} onChange={(max) => set({ max })} /></div>}
      {(a.type === 'show' || a.type === 'hide') && <Select value={a.layer} onChange={(layer) => set({ layer })} options={layerOptions()} />}
      {['play', 'pause', 'stop'].includes(a.type) && <Select value={a.timeline} onChange={(timeline) => set({ timeline })} options={timelineOptions()} />}
      {a.type === 'seek' && <div class="grid2"><Select value={a.timeline} onChange={(timeline) => set({ timeline })} options={timelineOptions()} /><Num value={a.at} onChange={(at) => set({ at })} step={0.1} /></div>}
      {a.type === 'media' && <MediaAction a={a} set={set} />}
      {a.type === 'sound' && <div class="grid2"><Select value={a.asset} onChange={(asset) => set({ asset })} options={Object.values(d.assets).filter((x) => x.kind === 'audio').map((x) => [x.id, x.name] as [string, string])} /><Select value={a.screen ?? ''} onChange={(screen) => set({ screen: screen || undefined })} options={screenOptions()} /></div>}
      {a.type === 'emit' && <><Suggest value={a.event} onChange={(event) => set({ event })} options={customEvents()} placeholder="event name" /><OperandInput value={a.value} onChange={(value) => set({ value })} /></>}
      {a.type === 'output' && <><Suggest value={a.channel} onChange={(channel) => set({ channel })} options={allChannels('out')} placeholder="output channel" /><OperandInput value={a.value} onChange={(value) => set({ value })} /></>}
      {a.type === 'language' && <Select value={a.lang} onChange={(lang) => set({ lang })} options={d.languages.map((l) => [l, l] as [string, string])} />}
      {a.type === 'wait' && <div class="row"><Num value={a.seconds} onChange={(seconds) => set({ seconds })} min={0} step={0.1} /><span class="small muted">seconds, then the next actions</span></div>}
      {a.type === 'booth' && <><Select value={a.command} onChange={(command) => set({ command })} options={[['photo', 'Take a photo'], ['video', 'Record a video'], ['next-background', 'Next background'], ['previous-background', 'Previous background'], ['background', 'Background number…']]} />{a.command === 'background' && <OperandInput value={a.value} onChange={(value) => set({ value })} />}</>}
      {a.type === 'audience' && <Select value={a.command} onChange={(command) => set({ command })} options={[['next', 'Next step'], ['previous', 'Previous slide'], ['reveal', 'Reveal answer'], ['leaderboard', 'Show leaderboard'], ['stop', 'End session']]} />}
      {a.type === 'launch' && <Select value={a.app} onChange={(app) => set({ app })} options={d.plugins.filter((x) => x.kind === 'app').map((x) => [x.id, x.name] as [string, string])} />}
      {a.type === 'plugin' && <PluginActionEditor a={a} set={set} />}
      {a.type === 'mixer' && <MixerActionEditor a={a} set={set} />}
      {a.type === 'param' && <><input type="text" value={a.param} placeholder="<id>.<property> (copy it from a parameter's menu)" onChange={(e) => set({ param: e.currentTarget.value.trim() })} /><OperandInput value={a.value} onChange={(value) => set({ value })} /></>}
      {a.type === 'webhook' && (
        <>
          <div class="row"><div style={{ width: '90px', flex: 'none' }}><Select value={a.method ?? 'POST'} onChange={(method) => set({ method })} options={[['GET', 'GET'], ['POST', 'POST'], ['PUT', 'PUT']]} /></div><input type="text" value={a.url} onChange={(e) => set({ url: e.currentTarget.value.trim() })} placeholder="https://…" /></div>
          {a.method !== 'GET' && <Text value={a.body ?? ''} onChange={(body) => set({ body })} multiline />}
          <HeaderList value={a.headers ?? []} onChange={(headers) => set({ headers })} />
          <span class="small muted">{'{name}'} inserts a variable; {'{event}'} and {'{value}'} what happened; {'{secret:name}'} a secret from this computer's settings.</span>
        </>
      )}
      {a.type === 'sql' && (
        <>
          <DatabasePick db={a.db} asset={a.asset} onChange={(db, asset) => set({ db, asset })} />
          <Text value={a.sql} onChange={(sql) => set({ sql })} multiline mono />
          <SqlValues value={a.params ?? []} onChange={(params) => set({ params })} />
          <span class="small muted">Values for ? ($1 in PostgreSQL), in order: {'{name}'} inserts a variable, {'{value}'} what happened. They go in as values, never as SQL.</span>
        </>
      )}
      {a.type === 'ws' && (
        <>
          <Select value={a.source} onChange={(source) => set({ source })} options={(d.data?.sources ?? []).filter((x) => x.kind === 'ws').map((x) => [x.id, x.name] as [string, string])} />
          <Text value={a.message} onChange={(message) => set({ message })} multiline mono />
          <span class="small muted">Sent on the WebSocket source's connection (Data). {'{name}'} inserts a variable.</span>
        </>
      )}
      {a.type === 'mqtt' && <><input type="text" value={a.topic} onChange={(e) => set({ topic: e.currentTarget.value.trim() })} placeholder="topic" /><Text value={a.payload} onChange={(payload) => set({ payload })} multiline /><label class="row small"><input type="checkbox" checked={!!a.retain} onChange={(e) => set({ retain: e.currentTarget.checked })} /> keep as the topic's last value (retain)</label><span class="small muted">The broker is set in Data → Connections.</span></>}
      {a.type === 'email' && <><input type="text" value={a.to} onChange={(e) => set({ to: e.currentTarget.value })} placeholder="to (several: comma separated)" /><input type="text" value={a.subject} onChange={(e) => set({ subject: e.currentTarget.value })} placeholder="subject" /><Text value={a.body} onChange={(body) => set({ body })} multiline /><span class="small muted">The mail server is set in Data → Connections. At most one e-mail a minute per action.</span></>}
      {a.type === 'circuit' && (
        <>
          <div class="grid2"><Select value={a.circuit} onChange={(circuit) => set({ circuit })} options={(d.circuits ?? []).map((c) => [c.id, c.name] as [string, string])} /><Select value={a.command} onChange={(command) => set({ command })} options={[['start', 'Start its program'], ['stop', 'Stop its program'], ['event', 'Send it an event']]} /></div>
          {a.command === 'event' && <><input type="text" value={a.event ?? ''} onChange={(e) => set({ event: e.currentTarget.value.trim() })} placeholder="event name" /><OperandInput value={a.value} onChange={(value) => set({ value })} /></>}
        </>
      )}
      {a.type === 'passport' && (
        <>
          <Select value={a.op} onChange={(op) => set({ op })} options={[['points', 'Add points'], ['set', 'Keep a value'], ['best', 'Keep the best value'], ['add', 'Add to a value (or a list)'], ['photo', 'Keep a photo (address)'], ['award', 'Award a badge']]} />
          {(a.op === 'set' || a.op === 'best' || a.op === 'add') && <Suggest value={a.field ?? ''} onChange={(field) => set({ field })} options={(d.passport?.fields ?? []).map((f) => f.name)} placeholder="field (e.g. quiz)" />}
          {a.op === 'award' && <Select value={a.badge ?? ''} onChange={(badge) => set({ badge })} options={(d.passport?.badges ?? []).map((b) => [b.id, b.name] as [string, string])} />}
          {a.op !== 'award' && <OperandInput value={a.value ?? { value: 0 }} onChange={(value) => set({ value })} />}
        </>
      )}
      {a.type === 'theatre' && (
        <>
          <div class="grid2">
            <Select value={a.device} onChange={(device) => set({ device })} options={theatres()} />
            <Select value={a.command} onChange={(command) => set({ command })} options={THEATRE_COMMANDS} />
          </div>
          {a.command === 'play' && <label class="field"><span>Programme code</span><OperandInput value={a.code ?? { value: 1 }} onChange={(code) => set({ code })} /></label>}
          {a.command === 'black' && <Check value={a.on !== false} onChange={(on) => set({ on })} label="Black screens on (off: show the picture again)" />}
        </>
      )}
      {a.type === 'motion' && (
        <div class="grid2">
          <Select value={a.rig} onChange={(rig) => set({ rig, clip: d.motions?.find((m) => m.id === rig)?.clips[0]?.id })} options={(d.motions ?? []).map((m) => [m.id, m.name] as [string, string])} />
          <Select value={a.command} onChange={(command) => set({ command })} options={[['play', 'Play an animation'], ['loop', 'Loop an animation'], ['stop', 'Stop (back to its idle animation)'], ['home', 'Go home'], ['relax', 'Relax the motors']]} />
          {(a.command === 'play' || a.command === 'loop') && <Select value={a.clip ?? ''} onChange={(clip) => set({ clip })} options={(d.motions?.find((m) => m.id === a.rig)?.clips ?? []).map((c) => [c.id, c.name] as [string, string])} />}
        </div>
      )}
      {a.type === 'timecode' && (
        <>
          <div class="grid2">
            <Select value={a.op} onChange={(op) => set({ op })} options={[['play', 'Play'], ['pause', 'Pause'], ['toggle', 'Play or pause'], ['stop', 'Stop (back to the start)'], ['locate', 'Go to a time']]} />
            {a.op === 'locate' && <TimecodeInput value={a.at ?? 0} onChange={(at) => set({ at })} />}
          </div>
          <span class="small muted">The internal timecode (Mixer → Timecode, source Internal).</span>
        </>
      )}
    </div>
  );
}

function HeaderList(p: { value: [string, string][]; onChange: (v: [string, string][]) => void }) {
  return (
    <div class="col" style={{ gap: '3px' }}>
      {p.value.map(([k, v], i) => (
        <div key={i} class="row" style={{ gap: '4px' }}>
          <input type="text" value={k} placeholder="Header" onChange={(e) => p.onChange(p.value.map((x, j) => (j === i ? [e.currentTarget.value, x[1]] : x)))} />
          <input type="text" value={v} placeholder="value" onChange={(e) => p.onChange(p.value.map((x, j) => (j === i ? [x[0], e.currentTarget.value] : x)))} />
          <button class="icon ghost danger" onClick={() => p.onChange(p.value.filter((_, j) => j !== i))}>✕</button>
        </div>
      ))}
      <button class="ghost small" onClick={() => p.onChange([...p.value, ['', '']])}>+ Header</button>
    </div>
  );
}

export function ActionList(p: { actions: Action[]; onChange: (a: Action[]) => void; empty?: string }) {
  const list = p.actions ?? [];
  const move = (i: number, d: number) => {
    const next = [...list];
    const [x] = next.splice(i, 1);
    next.splice(Math.max(0, Math.min(next.length, i + d)), 0, x);
    p.onChange(next);
  };
  return (
    <div class="col" style={{ gap: '6px' }}>
      {list.length === 0 && <span class="small muted">{p.empty ?? 'Nothing happens yet.'}</span>}
      {list.map((a, i) => (
        <div key={i} class="card" style={{ padding: '6px' }}>
          <div class="row" style={{ marginBottom: '4px' }}>
            <span class="small muted grow">{i + 1}. {describeAction(a)}</span>
            <button class="icon ghost" title="Up" onClick={() => move(i, -1)}>↑</button>
            <button class="icon ghost" title="Down" onClick={() => move(i, 1)}>↓</button>
            <button class="icon ghost danger" title="Remove" onClick={() => p.onChange(list.filter((_, k) => k !== i))}>✕</button>
          </div>
          <ActionEditor action={a} onChange={(na) => p.onChange(list.map((x, k) => (k === i ? na : x)))} />
        </div>
      ))}
      <button onClick={() => p.onChange([...list, defaultAction(list.length ? 'set' : 'goto')])}>+ Add action</button>
    </div>
  );
}

export const TRIGGERS: [Trigger['type'], string][] = [
  ['press', 'A layer is pressed'], ['change', 'A control changes'], ['input', 'A sensor or device sends a value'], ['key', 'A key is pressed'],
  ['enter', 'A scene opens'], ['variable', 'A variable changes'], ['timer', 'Time passes'], ['cue', 'A timeline reaches a marker'],
  ['end', 'A timeline ends'], ['idle', 'A screen is left idle'], ['visit', 'A new visit starts'], ['page', 'A book page is detected'],
  ['audience', 'Live audience'], ['booth', 'Green screen booth'], ['event', 'A custom event arrives'],
  ['data', 'Outside data arrives'], ['hook', 'Another system calls the webhook'], ['circuit', 'A circuit sends an event'],
  ['timecode', 'The timecode reaches a time'], ['passport', 'A visitor passport checks in or earns a badge'],
];

export function defaultTrigger(type: Trigger['type']): Trigger {
  const d = doc.value!;
  switch (type) {
    case 'press': return { type, layer: d.scenes.flatMap((s) => s.layers).find((l) => l.type === 'button')?.id ?? '' };
    case 'change': return { type, layer: d.scenes.flatMap((s) => s.layers).find((l) => CHANGING.includes(l.type))?.id ?? '' };
    case 'input': return { type, channel: allChannels('in')[0] ?? 'dial' };
    case 'key': return { type, key: ' ' };
    case 'enter': return { type, scene: d.scenes[0]?.id ?? '' };
    case 'variable': return { type, name: allVariables()[0] ?? '' };
    case 'timer': return { type, seconds: 10, repeat: true };
    case 'cue': return { type, timeline: d.timelines[0]?.id ?? '', marker: d.timelines[0]?.markers[0]?.name ?? '' };
    case 'end': return { type, timeline: d.timelines[0]?.id ?? '' };
    case 'idle': return { type, screen: '' };
    case 'visit': return { type };
    case 'page': return { type };
    case 'audience': return { type, what: 'answer' };
    case 'booth': return { type, what: 'photo' };
    case 'event': return { type, name: 'my-event' };
    case 'data': return { type, source: d.data?.sources[0]?.id ?? '' };
    case 'hook': return { type, name: 'alert' };
    case 'circuit': return { type, circuit: d.circuits?.[0]?.id ?? '', event: 'pressed' };
    case 'timecode': return { type, at: 0 };
    case 'passport': return { type, what: 'checkin', station: '' };
  }
}

export function TriggerEditor(p: { value: Trigger; onChange: (t: Trigger) => void }) {
  const t = p.value as any;
  const set = (patch: any) => p.onChange({ ...t, ...patch });
  const d = doc.value!;
  return (
    <div class="col" style={{ gap: '4px' }}>
      <Select value={t.type} onChange={(type) => p.onChange(defaultTrigger(type))} options={TRIGGERS} />
      {t.type === 'press' && <Select value={t.layer} onChange={(layer) => set({ layer })} options={layerOptions((x) => !['audio', 'booth', 'audience'].includes(x))} />}
      {t.type === 'change' && <Select value={t.layer} onChange={(layer) => set({ layer })} options={layerOptions((x) => CHANGING.includes(x))} />}
      {t.type === 'input' && <Suggest value={t.channel} onChange={(channel) => set({ channel })} options={allChannels('in')} placeholder="channel" />}
      {t.type === 'key' && <div class="row"><input type="text" value={t.key === ' ' ? 'Space' : t.key} onKeyDown={(e) => { e.preventDefault(); set({ key: e.key.length === 1 ? e.key.toLowerCase() : e.key }); }} placeholder="press a key" /><span class="small muted">press the key</span></div>}
      {t.type === 'enter' && <Select value={t.scene} onChange={(scene) => set({ scene })} options={scenesOptions()} />}
      {t.type === 'variable' && <Suggest value={t.name} onChange={(name) => set({ name })} options={allVariables()} />}
      {t.type === 'timer' && <div class="row"><Num value={t.seconds} onChange={(seconds) => set({ seconds })} min={0.05} step={0.5} /><span class="small muted">seconds</span><label class="row small"><input type="checkbox" checked={t.repeat} onChange={(e) => set({ repeat: e.currentTarget.checked })} /> repeat</label></div>}
      {t.type === 'cue' && <div class="grid2"><Select value={t.timeline} onChange={(timeline) => set({ timeline })} options={timelineOptions()} /><Suggest value={t.marker} onChange={(marker) => set({ marker })} options={d.timelines.find((x) => x.id === t.timeline)?.markers.map((m) => m.name) ?? []} /></div>}
      {t.type === 'end' && <Select value={t.timeline} onChange={(timeline) => set({ timeline })} options={timelineOptions()} />}
      {t.type === 'idle' && <Select value={t.screen} onChange={(screen) => set({ screen })} options={[['', 'any screen'], ...(d.screens.map((s) => [s.id, s.name] as [string, string]))]} />}
      {t.type === 'audience' && <Select value={t.what} onChange={(what) => set({ what })} options={[['join', 'someone joins'], ['answer', 'someone answers'], ['slide', 'the slide changes'], ['end', 'the session ends']]} />}
      {t.type === 'booth' && <Select value={t.what} onChange={(what) => set({ what })} options={[['photo', 'a photo is taken'], ['video', 'a video is recorded']]} />}
      {t.type === 'event' && <Suggest value={t.name} onChange={(name) => set({ name })} options={customEvents()} />}
      {t.type === 'data' && <Select value={t.source} onChange={(source) => set({ source })} options={(d.data?.sources ?? []).map((s) => [s.id, s.name] as [string, string])} />}
      {t.type === 'hook' && <><input type="text" value={t.name} onChange={(e) => set({ name: e.currentTarget.value.trim().replace(/[^a-z0-9_-]/gi, '-') })} placeholder="name" /><span class="small muted">Other systems call POST /hook/{t.name || 'name'} on this computer (see Data → Webhooks for the key).</span></>}
      {t.type === 'circuit' && <div class="grid2"><Select value={t.circuit} onChange={(circuit) => set({ circuit })} options={(d.circuits ?? []).map((c) => [c.id, c.name] as [string, string])} /><input type="text" value={t.event} onChange={(e) => set({ event: e.currentTarget.value.trim() })} placeholder="event name" /></div>}
      {t.type === 'timecode' && <><TimecodeInput value={t.at} onChange={(at) => set({ at })} /><span class="small muted">While the timecode plays through this time (not when it jumps past it).</span></>}
      {t.type === 'passport' && (
        <div class="grid2">
          <Select value={t.what} onChange={(what) => set({ what, station: '', badge: '' })} options={[['checkin', 'checks in at'], ['badge', 'earns']]} />
          {t.what === 'badge'
            ? <Select value={t.badge ?? ''} onChange={(badge) => set({ badge })} options={[['', 'any badge'], ...(d.passport?.badges ?? []).map((b) => [b.id, b.name] as [string, string])]} />
            : <Select value={t.station ?? ''} onChange={(station) => set({ station })} options={[['', 'any station'], ...(d.passport?.stations ?? []).map((st) => [st.id, st.name] as [string, string])]} />}
        </div>
      )}
    </div>
  );
}

export const OPS: [Condition['op'], string][] = [['==', 'is'], ['!=', 'is not'], ['<', 'is less than'], ['<=', 'is at most'], ['>', 'is more than'], ['>=', 'is at least'], ['contains', 'contains'], ['between', 'is between']];

export function ConditionEditor(p: { value: Condition; onChange: (c: Condition) => void; onRemove: () => void }) {
  const c = p.value;
  return (
    <div class="card" style={{ padding: '6px' }}>
      <div class="row" style={{ marginBottom: '4px' }}><span class="small muted grow">{describeCondition(c)}</span><button class="icon ghost danger" onClick={p.onRemove}>✕</button></div>
      <OperandInput value={c.left} onChange={(left) => p.onChange({ ...c, left })} />
      <Select value={c.op} onChange={(op) => p.onChange({ ...c, op })} options={OPS} />
      <OperandInput value={c.right} onChange={(right) => p.onChange({ ...c, right })} />
      {c.op === 'between' && <OperandInput value={c.right2} onChange={(right2) => p.onChange({ ...c, right2 })} />}
    </div>
  );
}

function customEvents(): string[] {
  const d = doc.value;
  if (!d) return [];
  const set = new Set<string>();
  for (const r of d.rules) {
    if (r.when.type === 'event') set.add(r.when.name);
    for (const a of r.do) if (a.type === 'emit') set.add(a.event);
  }
  return [...set];
}

// ---------------------------------------------------------------- sentences

function operand(o: Operand | undefined): string {
  if (!o) return 'what arrived';
  if ('var' in o) return o.var || '(variable)';
  if ('event' in o) return 'what arrived';
  return JSON.stringify(o.value);
}

export function describeAction(a: Action): string {
  const x = a as any;
  switch (a.type) {
    case 'goto': return `go to “${sceneName(x.scene)}”${x.screen ? ` on ${doc.value?.screens.find((s) => s.id === x.screen)?.name}` : ''}`;
    case 'back': return 'go back';
    case 'page': return x.delta === 0 ? 'turn to the page that arrived' : x.delta > 0 ? 'next page' : 'previous page';
    case 'set': return `set ${x.var} to ${operand(x.value)}`;
    case 'add': return `add ${operand(x.value)} to ${x.var}`;
    case 'toggle': return `switch ${x.var}`;
    case 'random': return `set ${x.var} to a random number from ${x.min} to ${x.max}`;
    case 'push': return `add ${operand(x.value)} to the list ${x.var}`;
    case 'show': case 'hide': return `${a.type} ${layerName(x.layer)}`;
    case 'play': case 'pause': case 'stop': return `${a.type} timeline ${doc.value?.timelines.find((t) => t.id === x.timeline)?.name ?? '?'}`;
    case 'seek': return `jump to ${x.at}s in ${doc.value?.timelines.find((t) => t.id === x.timeline)?.name ?? '?'}`;
    case 'media': return x.command === 'gotoPlay' || x.command === 'gotoStop' ? `${layerName(x.layer)}: go to ${x.frame ?? '1'} and ${x.command === 'gotoPlay' ? 'play' : 'stop'}` : `${x.command} ${layerName(x.layer)}`;
    case 'sound': return `play sound ${doc.value?.assets[x.asset]?.name ?? '?'}`;
    case 'emit': return `send event “${x.event}”`;
    case 'output': return `send ${operand(x.value)} to output ${x.channel}`;
    case 'language': return `change language to ${x.lang}`;
    case 'wait': return `wait ${x.seconds} s`;
    case 'booth': return `booth: ${x.command.replace('-', ' ')}`;
    case 'audience': return `live audience: ${x.command}`;
    case 'launch': return `start ${doc.value?.plugins.find((p) => p.id === x.app)?.name ?? 'app'}`;
    case 'reset': return 'start a new visit';
    case 'mixer': return `mixer: ${MIXER_OPS.find(([k]) => k === x.op)?.[1].toLowerCase() ?? x.op}${x.op === 'column' ? ` ${x.column}` : ''}`;
    case 'param': return `set ${x.param || '(parameter)'} to ${operand(x.value)}`;
    case 'webhook': return `call ${x.url}`;
    case 'mqtt': return `publish to ${x.topic}`;
    case 'sql': return `write to ${x.db || 'the exhibit database'}: ${String(x.sql ?? '').split(/\s+/).slice(0, 3).join(' ')}…`;
    case 'ws': return `send on ${doc.value?.data?.sources.find((s) => s.id === x.source)?.name ?? 'a WebSocket'}`;
    case 'email': return `e-mail ${x.to || '(nobody yet)'}`;
    case 'circuit': return `${x.command === 'event' ? `send “${x.event}” to` : x.command} circuit ${doc.value?.circuits?.find((c) => c.id === x.circuit)?.name ?? '?'}`;
    case 'motion': {
      const rig = doc.value?.motions?.find((m) => m.id === x.rig);
      const clip = rig?.clips.find((c) => c.id === x.clip)?.name;
      return `${x.command === 'loop' ? 'loop' : x.command === 'play' ? 'play' : x.command}${(x.command === 'play' || x.command === 'loop') && clip ? ` “${clip}” on` : ''} ${rig?.name ?? '?'}`;
    }
    case 'timecode': return x.op === 'locate' ? `timecode: go to ${tcText(x.at ?? 0)}` : `timecode: ${x.op === 'toggle' ? 'play or pause' : x.op}`;
    case 'theatre': return `4D theatre ${doc.value?.devices.find((v) => v.id === x.device)?.name ?? '?'}: ${x.command === 'play' ? `play programme ${operand(x.code)}` : x.command === 'black' ? `black screens ${x.on === false ? 'off' : 'on'}` : x.command}`;
    case 'passport': return x.op === 'award' ? `passport: award “${doc.value?.passport?.badges.find((b) => b.id === x.badge)?.name ?? '?'}”` : x.op === 'points' ? `passport: add ${operand(x.value ?? { value: 0 })} points` : `passport: ${x.op} ${x.field ?? ''} ${operand(x.value ?? { value: 0 })}`;
    case 'plugin': {
      const def = pluginHost.actions.get(x.plugin)?.def;
      if (!def) return `plug-in action ${x.plugin || '(none)'}`;
      try {
        return def.describe?.({ ...(def.defaults ?? {}), ...(x.params ?? {}) }) ?? def.label.toLowerCase();
      } catch {
        return def.label.toLowerCase();
      }
    }
  }
}

export function describeTrigger(t: Trigger): string {
  const x = t as any;
  switch (t.type) {
    case 'press': return `${layerName(x.layer)} is pressed`;
    case 'change': return `${layerName(x.layer)} changes`;
    case 'input': return `sensor ${x.channel} sends a value`;
    case 'key': return `key ${x.key === ' ' ? 'Space' : x.key} is pressed`;
    case 'enter': return `scene “${sceneName(x.scene)}” opens`;
    case 'variable': return `${x.name} changes`;
    case 'timer': return `every ${x.seconds} s${x.repeat ? '' : ' (once)'}`;
    case 'cue': return `timeline reaches “${x.marker}”`;
    case 'end': return `timeline ${doc.value?.timelines.find((y) => y.id === x.timeline)?.name ?? '?'} ends`;
    case 'idle': return `${x.screen ? doc.value?.screens.find((s) => s.id === x.screen)?.name : 'a screen'} is left idle`;
    case 'visit': return 'a new visit starts';
    case 'page': return 'a book page is detected';
    case 'audience': return `live audience: ${x.what}`;
    case 'booth': return `booth: ${x.what} taken`;
    case 'event': return `event “${x.name}” arrives`;
    case 'data': return `new data from ${doc.value?.data?.sources.find((s) => s.id === x.source)?.name ?? '?'}`;
    case 'hook': return `webhook “${x.name}” is called`;
    case 'circuit': return `circuit ${doc.value?.circuits?.find((c) => c.id === x.circuit)?.name ?? '?'} sends “${x.event}”`;
    case 'timecode': return `the timecode reaches ${tcText(x.at)}`;
    case 'passport': {
      const pc = doc.value?.passport;
      return x.what === 'badge' ? `a passport earns ${x.badge ? `“${pc?.badges.find((b) => b.id === x.badge)?.name ?? '?'}”` : 'a badge'}` : `a passport checks in${x.station ? ` at ${pc?.stations.find((st) => st.id === x.station)?.name ?? '?'}` : ''}`;
    }
  }
}

function tcText(seconds: number): string {
  const r = settingsRate(doc.value);
  return tcLabel(seconds ?? 0, r.fps, r.df);
}

export function describeCondition(c: Condition): string {
  const op = OPS.find(([k]) => k === c.op)?.[1] ?? c.op;
  return `${operand(c.left)} ${op} ${operand(c.right)}${c.op === 'between' ? ` and ${operand(c.right2)}` : ''}`;
}

export function I18nInput(p: { value: any; onChange: (v: any) => void; multiline?: boolean }) {
  const langs = doc.value?.languages ?? ['en'];
  const [helper, setHelper] = useState<string | null>(null);
  if (langs.length <= 1 && !scriptOf(langs[0])) return <Text value={text(p.value, langs[0])} onChange={(v) => p.onChange(v)} multiline={p.multiline} />;
  const single = langs.length <= 1;
  const map: Record<string, string> = typeof p.value === 'string' ? { [langs[0]]: p.value } : { ...(p.value ?? {}) };
  const set = (l: string, v: string) => p.onChange(single ? v : { ...map, [l]: v });
  return (
    <div class="col" style={{ gap: '3px' }}>
      {langs.map((l) => (
        <div key={l} class="col" data-lang={l} style={{ gap: '3px' }}>
          <div class="row" style={{ gap: '4px', alignItems: 'start' }}>
            {!single && <span class="pill" style={{ minWidth: '32px', textAlign: 'center' }}>{l}</span>}
            <div class="grow"><Text value={map[l] ?? ''} onChange={(v) => set(l, v)} multiline={p.multiline} /></div>
            {hasTranslit(l, langs) && <TranslitButton lang={l} open={helper === l} onToggle={() => setHelper(helper === l ? null : l)} />}
          </div>
          {helper === l && <TranslitPanel lang={l} value={map[l] ?? ''} fields={map} onUse={(v) => set(l, v)} onClose={() => setHelper(null)} />}
        </div>
      ))}
    </div>
  );
}

/** A plug-in action: which one, and its own settings. */
function PluginActionEditor(p: { a: any; set: (patch: any) => void }) {
  void pluginHost.rev.value;
  const list = [...pluginHost.actions.entries()];
  const cur = pluginHost.actions.get(p.a.plugin);
  const params = { ...(cur?.def.defaults ?? {}), ...(p.a.params ?? {}) };
  const setParam = (k: string, v: unknown) => p.set({ params: { ...(p.a.params ?? {}), [k]: v } });
  if (!list.length && !p.a.plugin) return <span class="small muted">No plug-in adds actions yet (Plug-ins).</span>;
  return (
    <>
      <Select value={p.a.plugin} onChange={(plugin) => p.set({ plugin, params: { ...(pluginHost.actions.get(plugin)?.def.defaults ?? {}) } })}
        options={[...(cur || !p.a.plugin ? [] : [[p.a.plugin, `${p.a.plugin} (not loaded)`] as [string, string]]), ...list.map(([k, x]) => [k, `${x.def.label} · ${x.plugin}`] as [string, string])]} />
      {(cur?.def.fields ?? []).map((f) => (
        <label key={f.key} class="col" style={{ gap: '2px' }}>
          <span class="small muted">{f.label}</span>
          <PluginField f={f} value={params[f.key]} onChange={(v) => setParam(f.key, v)} />
        </label>
      ))}
    </>
  );
}

/** One setting a plug-in declares (the common field kinds; others are typed as text). */
export function PluginField(p: { f: FieldDef; value: any; onChange: (v: any) => void }) {
  const { f, value } = p;
  switch (f.kind) {
    case 'number': return <Num value={Number(value ?? 0)} min={f.min} max={f.max} step={f.step} onChange={p.onChange} />;
    case 'range': return <input type="range" min={f.min ?? 0} max={f.max ?? 1} step={f.step ?? 0.01} value={Number(value ?? 0)} onInput={(e) => p.onChange(Number(e.currentTarget.value))} />;
    case 'bool': return <input type="checkbox" checked={!!value} onChange={(e) => p.onChange(e.currentTarget.checked)} />;
    case 'select': return <Select value={String(value ?? f.options?.[0]?.[0] ?? '')} onChange={p.onChange} options={f.options ?? [['', '—']]} />;
    case 'color': return <input type="color" value={String(value || '#ffffff')} onInput={(e) => p.onChange(e.currentTarget.value)} />;
    case 'var': return <Suggest value={String(value ?? '')} onChange={p.onChange} options={allVariables()} placeholder="variable name" />;
    case 'channel': return <Suggest value={String(value ?? '')} onChange={p.onChange} options={allChannels()} placeholder="channel" />;
    case 'longtext': return <Text value={String(value ?? '')} onChange={p.onChange} multiline />;
    default: return <Text value={String(value ?? '')} onChange={p.onChange} />;
  }
}
