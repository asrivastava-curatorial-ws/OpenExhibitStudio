// Editors for behaviour: actions ("do"), triggers ("when"), conditions ("if") and operands —
// all with pickers for the exhibit's own scenes, layers, variables, timelines and channels,
// and plain-language sentences describing them.

import type { Action, Condition, Operand, Trigger } from '../shared/model';
import { doc, allVariables, allChannels, layerName, sceneName } from './state';
import { Select, Num, Text } from '../ui/kit';
import { text } from '../shared/model';

export const ACTIONS: [Action['type'], string][] = [
  ['goto', 'Go to scene'], ['back', 'Go back'], ['page', 'Next / previous page'], ['set', 'Set variable'], ['add', 'Add to variable'],
  ['toggle', 'Switch variable on/off'], ['random', 'Random number'], ['push', 'Add to list'], ['show', 'Show layer'], ['hide', 'Hide layer'],
  ['play', 'Play timeline'], ['pause', 'Pause timeline'], ['stop', 'Stop timeline'], ['seek', 'Jump in timeline'], ['media', 'Video / sound control'],
  ['sound', 'Play a sound'], ['emit', 'Send an event'], ['output', 'Send to hardware output'], ['language', 'Change language'],
  ['wait', 'Wait'], ['booth', 'Green screen booth'], ['audience', 'Live audience'], ['launch', 'Start an app'], ['reset', 'Start a new visit'],
];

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
  }
}

function scenesOptions(): [string, string][] {
  return (doc.value?.scenes ?? []).map((s) => [s.id, s.name]);
}
function screenOptions(any = true): [string, string][] {
  return [...(any ? [['', 'where it happened'] as [string, string]] : []), ...(doc.value?.screens ?? []).map((s) => [s.id, s.name] as [string, string])];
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
      {a.type === 'media' && <div class="grid2"><Select value={a.layer} onChange={(layer) => set({ layer })} options={layerOptions((t) => t === 'video' || t === 'audio')} /><Select value={a.command} onChange={(command) => set({ command })} options={[['play', 'Play'], ['pause', 'Pause'], ['restart', 'Restart']]} /></div>}
      {a.type === 'sound' && <div class="grid2"><Select value={a.asset} onChange={(asset) => set({ asset })} options={Object.values(d.assets).filter((x) => x.kind === 'audio').map((x) => [x.id, x.name] as [string, string])} /><Select value={a.screen ?? ''} onChange={(screen) => set({ screen: screen || undefined })} options={screenOptions()} /></div>}
      {a.type === 'emit' && <><Suggest value={a.event} onChange={(event) => set({ event })} options={customEvents()} placeholder="event name" /><OperandInput value={a.value} onChange={(value) => set({ value })} /></>}
      {a.type === 'output' && <><Suggest value={a.channel} onChange={(channel) => set({ channel })} options={allChannels('out')} placeholder="output channel" /><OperandInput value={a.value} onChange={(value) => set({ value })} /></>}
      {a.type === 'language' && <Select value={a.lang} onChange={(lang) => set({ lang })} options={d.languages.map((l) => [l, l] as [string, string])} />}
      {a.type === 'wait' && <div class="row"><Num value={a.seconds} onChange={(seconds) => set({ seconds })} min={0} step={0.1} /><span class="small muted">seconds, then the next actions</span></div>}
      {a.type === 'booth' && <><Select value={a.command} onChange={(command) => set({ command })} options={[['photo', 'Take a photo'], ['video', 'Record a video'], ['next-background', 'Next background'], ['previous-background', 'Previous background'], ['background', 'Background number…']]} />{a.command === 'background' && <OperandInput value={a.value} onChange={(value) => set({ value })} />}</>}
      {a.type === 'audience' && <Select value={a.command} onChange={(command) => set({ command })} options={[['next', 'Next step'], ['previous', 'Previous slide'], ['reveal', 'Reveal answer'], ['leaderboard', 'Show leaderboard'], ['stop', 'End session']]} />}
      {a.type === 'launch' && <Select value={a.app} onChange={(app) => set({ app })} options={d.plugins.filter((x) => x.kind === 'app').map((x) => [x.id, x.name] as [string, string])} />}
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
];

export function defaultTrigger(type: Trigger['type']): Trigger {
  const d = doc.value!;
  switch (type) {
    case 'press': return { type, layer: d.scenes.flatMap((s) => s.layers).find((l) => l.type === 'button')?.id ?? '' };
    case 'change': return { type, layer: d.scenes.flatMap((s) => s.layers).find((l) => ['slider', 'toggle', 'input', 'drawing'].includes(l.type))?.id ?? '' };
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
      {t.type === 'change' && <Select value={t.layer} onChange={(layer) => set({ layer })} options={layerOptions((x) => ['slider', 'toggle', 'input', 'drawing'].includes(x))} />}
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
    case 'media': return `${x.command} ${layerName(x.layer)}`;
    case 'sound': return `play sound ${doc.value?.assets[x.asset]?.name ?? '?'}`;
    case 'emit': return `send event “${x.event}”`;
    case 'output': return `send ${operand(x.value)} to output ${x.channel}`;
    case 'language': return `change language to ${x.lang}`;
    case 'wait': return `wait ${x.seconds} s`;
    case 'booth': return `booth: ${x.command.replace('-', ' ')}`;
    case 'audience': return `live audience: ${x.command}`;
    case 'launch': return `start ${doc.value?.plugins.find((p) => p.id === x.app)?.name ?? 'app'}`;
    case 'reset': return 'start a new visit';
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
  }
}

export function describeCondition(c: Condition): string {
  const op = OPS.find(([k]) => k === c.op)?.[1] ?? c.op;
  return `${operand(c.left)} ${op} ${operand(c.right)}${c.op === 'between' ? ` and ${operand(c.right2)}` : ''}`;
}

export function I18nInput(p: { value: any; onChange: (v: any) => void; multiline?: boolean }) {
  const langs = doc.value?.languages ?? ['en'];
  if (langs.length <= 1) return <Text value={text(p.value, langs[0])} onChange={(v) => p.onChange(v)} multiline={p.multiline} />;
  const map: Record<string, string> = typeof p.value === 'string' ? { [langs[0]]: p.value } : { ...(p.value ?? {}) };
  return (
    <div class="col" style={{ gap: '3px' }}>
      {langs.map((l) => (
        <div key={l} class="row" style={{ gap: '4px', alignItems: 'start' }}>
          <span class="pill" style={{ minWidth: '32px', textAlign: 'center' }}>{l}</span>
          <div class="grow"><Text value={map[l] ?? ''} onChange={(v) => p.onChange({ ...map, [l]: v })} multiline={p.multiline} /></div>
        </div>
      ))}
    </div>
  );
}
