// The chosen entry's facts: name, kind, picture, dates, fields, tags, family and relations.

import { useState } from 'preact/hooks';
import type { StoryEntry } from '../../shared/model';
import { newId } from '../../shared/model';
import { parseDate, formatDate } from '../../shared/story';
import { Field, Select, Text, Empty, confirmBox } from '../../ui/kit';
import { AssetPicker } from '../inspector';
import { story, entryId, changeEntry, changeStory, kindOf, deleteEntry, openEntry } from './state';
import { EntryChip } from './entries';

function DateInput(p: { value: StoryEntry['start']; onChange: (d: StoryEntry['start'] | undefined) => void; placeholder: string }) {
  const [text, setText] = useState<string | null>(null);
  const shown = text ?? formatDate(p.value);
  const bad = text !== null && text.trim() !== '' && !parseDate(text);
  return (
    <input type="text" class={bad ? 'bad' : ''} value={shown} placeholder={p.placeholder} title="1650, 1650-03-14, c. 1200, 300 BCE, 1520s, 12th century"
      onInput={(e) => setText(e.currentTarget.value)}
      onBlur={() => {
        if (text === null) return;
        const d = text.trim() ? parseDate(text) : null;
        if (!text.trim()) p.onChange(undefined);
        else if (d) p.onChange(d);
        setText(null);
      }} />
  );
}

/** Choose an entry (by name). */
export function EntryPick(p: { onPick: (id: string) => void; kinds?: string[]; placeholder?: string; exclude?: string[] }) {
  const s = story.value!;
  const options = s.entries.filter((e) => (!p.kinds || p.kinds.includes(e.kind)) && !p.exclude?.includes(e.id)).sort((a, b) => a.name.localeCompare(b.name));
  return <Select value={'' as any} onChange={(v) => v && p.onPick(v)} options={[['', p.placeholder ?? '＋ Add…'], ...options.map((e) => [e.id, `${kindOf(e.kind).icon} ${e.name}`] as [string, string])] as any} />;
}

export function EntryInspector() {
  const s = story.value;
  const e = s?.entries.find((x) => x.id === entryId.value);
  const [rel, setRel] = useState('');
  if (!s || !e) return <div class="sy-side"><Empty>Choose an entry to see and change its facts.</Empty></div>;
  const set = (fn: (x: StoryEntry) => void) => changeEntry(e.id, fn);
  const k = kindOf(e.kind);
  const rels = s.relations.filter((r) => r.from === e.id || r.to === e.id);
  return (
    <div class="sy-side">
      <div class="sy-phead"><b>{k.icon} {k.name}</b><span class="grow" /><button class="small" onClick={() => openEntry(e.id)}>Page</button>
        <button class="small danger" onClick={async () => { if (await confirmBox(`Delete ${e.name}?`, 'Its relations, family links and map places go too.', 'Delete', true)) deleteEntry(e.id); }}>Delete</button></div>
      <Field label="Name"><Text value={e.name} onChange={(v) => set((x) => void (x.name = v))} /></Field>
      <Field label="Kind"><Select value={e.kind} onChange={(v) => set((x) => void (x.kind = v))} options={s.kinds.map((x) => [x.id, `${x.icon} ${x.name}`] as [string, string])} /></Field>
      <Field label="Also known as (commas)"><Text value={(e.aliases ?? []).join(', ')} onChange={(v) => set((x) => void (x.aliases = v.split(',').map((a) => a.trim()).filter(Boolean)))} /></Field>
      <Field label="In a line"><Text value={e.summary} onChange={(v) => set((x) => void (x.summary = v))} /></Field>
      <Field label="Picture"><AssetPicker value={e.image ?? ''} kind="image" onChange={(v) => set((x) => void (x.image = v || undefined))} /></Field>
      <Field label="Narration (visitors can play it)"><AssetPicker value={e.audio ?? ''} kind="audio" onChange={(v) => set((x) => void (x.audio = v || undefined))} /></Field>
      <div class="sy-2">
        <Field label={e.kind === 'person' ? 'Born' : e.kind === 'event' ? 'Began' : 'From'}><DateInput value={e.start} placeholder="year" onChange={(d) => set((x) => void (x.start = d))} /></Field>
        <Field label={e.kind === 'person' ? 'Died' : e.kind === 'event' ? 'Ended' : 'To'}><DateInput value={e.end} placeholder="year" onChange={(d) => set((x) => void (x.end = d))} /></Field>
      </div>
      {k.fields.map((f) => <Field key={f.key} label={f.label}><Text value={e.fields[f.key] ?? ''} onChange={(v) => set((x) => void (x.fields[f.key] = v))} /></Field>)}
      <Field label="Tags (commas)"><Text value={e.tags.join(', ')} onChange={(v) => set((x) => void (x.tags = v.split(',').map((a) => a.trim()).filter(Boolean)))} /></Field>
      <div class="sy-sec"><b class="small">Family</b>
        <div class="small muted">Parents</div>
        <div class="sy-chips">{(e.parents ?? []).map((p) => <span key={p} class="sy-x"><EntryChip id={p} /><button class="icon ghost" onClick={() => set((x) => void (x.parents = x.parents!.filter((y) => y !== p)))}>✕</button></span>)}</div>
        <EntryPick placeholder="＋ Parent…" exclude={[e.id, ...(e.parents ?? [])]} onPick={(id) => set((x) => void (x.parents = [...(x.parents ?? []), id]))} />
        <div class="small muted">Partners</div>
        <div class="sy-chips">{(e.partners ?? []).map((p) => <span key={p} class="sy-x"><EntryChip id={p} /><button class="icon ghost" onClick={() => set((x) => void (x.partners = x.partners!.filter((y) => y !== p)))}>✕</button></span>)}</div>
        <EntryPick placeholder="＋ Partner…" exclude={[e.id, ...(e.partners ?? [])]} onPick={(id) => set((x) => void (x.partners = [...(x.partners ?? []), id]))} />
      </div>
      <div class="sy-sec"><b class="small">Relations</b>
        {rels.map((r) => (
          <div key={r.id} class="sy-relrow">
            {r.from === e.id
              ? <><i>{r.label}</i><EntryChip id={r.to} /><input type="text" class="sy-back" placeholder="other way round" title="The relation read from the other side (protégé of, ruled by …)" value={r.back ?? ''} onInput={(ev) => { const v = ev.currentTarget.value; changeStory((x) => void (x.relations.find((y) => y.id === r.id)!.back = v || undefined), `sy-back-${r.id}`); }} /></>
              : <><EntryChip id={r.from} /><i>{r.label}</i><span class="small muted">(this){r.back ? ` · ${r.back}` : ''}</span></>}
            <button class="icon ghost" onClick={() => changeStory((x) => void (x.relations = x.relations.filter((y) => y.id !== r.id)))}>✕</button>
          </div>
        ))}
        <div class="sy-relrow">
          <input type="text" placeholder="ally of, teacher of, built…" value={rel} onInput={(ev) => setRel(ev.currentTarget.value)} list="sy-rel-labels" />
          <EntryPick placeholder="… whom / what" exclude={[e.id]} onPick={(id) => { if (!rel.trim()) return; changeStory((x) => void x.relations.push({ id: newId('SR'), from: e.id, to: id, label: rel.trim() })); setRel(''); }} />
        </div>
        <datalist id="sy-rel-labels">{[...new Set(s.relations.map((r) => r.label))].map((l) => <option key={l} value={l} />)}</datalist>
      </div>
    </div>
  );
}
