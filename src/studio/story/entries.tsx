// Entries: cards to browse (by kind, by tag, by search), and each entry's page — an infobox, wiki text with links,
// what links here, its relations and where it appears.

import { useState } from 'preact/hooks';
import type { Story, StoryEntry } from '../../shared/model';
import { assetUrl } from '../../shared/api';
import { wiki, span, backlinks, type WikiPiece } from '../../shared/story';
import { Empty } from '../../ui/kit';
import { doc } from '../state';
import { story, kindOf, openEntry, search, kindFilter, entryId, editing, changeEntry, addEntry, back, show } from './state';

function Thumb(p: { e: StoryEntry; size?: number }) {
  const a = p.e.image ? doc.value?.assets[p.e.image] : undefined;
  const k = kindOf(p.e.kind);
  return a ? <img class="sy-thumb" src={assetUrl(a)} loading="lazy" style={p.size ? { width: `${p.size}px`, height: `${p.size}px` } : undefined} /> : <span class="sy-thumb icon" style={{ background: `${k.color}33`, color: k.color, ...(p.size ? { width: `${p.size}px`, height: `${p.size}px` } : {}) }}>{k.icon}</span>;
}

export function EntryChip(p: { id: string; onClick?: () => void }) {
  const e = story.value?.entries.find((x) => x.id === p.id);
  if (!e) return null;
  const k = kindOf(e.kind);
  return <button class="sy-chip" style={{ borderColor: k.color }} onClick={p.onClick ?? (() => openEntry(e.id))}>{k.icon} {e.name}</button>;
}

export function Entries() {
  const s = story.value!;
  const q = search.value.trim().toLowerCase();
  const list = s.entries
    .filter((e) => (!kindFilter.value || e.kind === kindFilter.value) && (!q || e.name.toLowerCase().includes(q) || e.summary.toLowerCase().includes(q) || e.tags.some((t) => t.toLowerCase().includes(q)) || e.aliases?.some((a) => a.toLowerCase().includes(q))))
    .sort((a, b) => a.name.localeCompare(b.name));
  return (
    <div class="sy-entries">
      <div class="sy-bar">
        <input type="search" placeholder="Find an entry…" value={search.value} onInput={(e) => (search.value = e.currentTarget.value)} />
        <div class="sy-kinds">
          <button class={!kindFilter.value ? 'on' : ''} onClick={() => (kindFilter.value = '')}>All {s.entries.length}</button>
          {s.kinds.map((k) => {
            const n = s.entries.filter((e) => e.kind === k.id).length;
            return <button key={k.id} class={kindFilter.value === k.id ? 'on' : ''} onClick={() => (kindFilter.value = kindFilter.value === k.id ? '' : k.id)}>{k.icon} {k.name} {n}</button>;
          })}
        </div>
        <span class="grow" />
        <button class="primary" onClick={() => openEntry(addEntry(kindFilter.value || 'person'))}>＋ Entry</button>
      </div>
      {!s.entries.length && <Empty>Add the people, places, objects and events of the exhibition. Link them in their text with [[Name]], place them on maps and timelines, and join families and relations.</Empty>}
      <div class="sy-grid">
        {list.map((e) => (
          <div key={e.id} class="sy-card" onClick={() => openEntry(e.id)} title={e.summary}>
            <Thumb e={e} />
            <div class="sy-card-body">
              <div class="sy-card-name">{e.name}</div>
              <div class="small muted">{kindOf(e.kind).name}{span(e) ? ` · ${span(e)}` : ''}</div>
              {e.summary && <div class="small sy-sum">{e.summary}</div>}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function Pieces(p: { pieces: WikiPiece[]; onAdd: (name: string) => void }) {
  return (
    <>
      {p.pieces.map((x, i) => 'text' in x ? <span key={i}>{x.text}</span> : x.entry
        ? <a key={i} class="sy-link" onClick={() => openEntry(x.entry!.id)}>{x.label}</a>
        : <a key={i} class="sy-link missing" title="No entry yet: click to make it" onClick={() => p.onAdd(x.link)}>{x.label}</a>)}
    </>
  );
}

export function EntryPage() {
  const s = story.value!;
  const e = s.entries.find((x) => x.id === entryId.value);
  const [draft, setDraft] = useState<string | null>(null);
  if (!e) return <Empty>This entry is gone.</Empty>;
  const k = kindOf(e.kind);
  const blocks = wiki(s, e.body);
  const links = backlinks(s, e.id);
  const rel = s.relations.filter((r) => r.from === e.id || r.to === e.id);
  const kids = s.entries.filter((x) => x.parents?.includes(e.id));
  const onMaps = s.maps.filter((m) => m.items.some((it) => it.entry === e.id));
  const onTimelines = s.timelines.filter((t) => t.items.some((it) => it.entry === e.id));
  const make = (name: string) => openEntry(addEntry('person', name));
  const a = e.image ? doc.value?.assets[e.image] : undefined;
  return (
    <div class="sy-page">
      <div class="sy-bar">
        <button onClick={back}>‹ Back</button>
        <span class="grow" />
        {editing.value
          ? <button class="primary" onClick={() => { if (draft !== null) changeEntry(e.id, (x) => void (x.body = draft)); setDraft(null); editing.value = false; }}>Done</button>
          : <button onClick={() => { setDraft(e.body); editing.value = true; }}>✎ Edit text</button>}
      </div>
      <div class="sy-article">
        <aside class="sy-infobox" style={{ borderColor: k.color }}>
          {a && <img src={assetUrl(a)} />}
          <div class="sy-info-title">{e.name}</div>
          <div class="small" style={{ color: k.color }}>{k.icon} {k.name}</div>
          {span(e) && <div class="sy-row"><span>Dates</span><b>{span(e)}</b></div>}
          {k.fields.filter((f) => e.fields[f.key]).map((f) => <div key={f.key} class="sy-row"><span>{f.label}</span><b>{e.fields[f.key]}</b></div>)}
          {!!e.parents?.length && <div class="sy-row"><span>Parents</span><div>{e.parents.map((p) => <EntryChip key={p} id={p} />)}</div></div>}
          {!!e.partners?.length && <div class="sy-row"><span>Partners</span><div>{e.partners.map((p) => <EntryChip key={p} id={p} />)}</div></div>}
          {!!kids.length && <div class="sy-row"><span>Children</span><div>{kids.map((c) => <EntryChip key={c.id} id={c.id} />)}</div></div>}
          {!!e.tags.length && <div class="sy-tags">{e.tags.map((t) => <span key={t} class="pill">{t}</span>)}</div>}
        </aside>
        <h1>{e.name}</h1>
        {e.summary && <p class="sy-lede">{e.summary}</p>}
        {editing.value ? (
          <>
            <p class="small muted">Write paragraphs; link entries with [[Name]] or [[Name|other words]]; # starts a heading, - a list item.</p>
            <textarea class="sy-editor" value={draft ?? e.body} onInput={(ev) => setDraft(ev.currentTarget.value)} rows={18} />
          </>
        ) : (
          <div class="sy-body">
            {!blocks.length && <p class="muted">No text yet. ✎ Edit text to write it.</p>}
            {blocks.map((b, i) => b.kind === 'h' ? <h2 key={i}><Pieces pieces={b.pieces} onAdd={make} /></h2> : b.kind === 'li' ? <li key={i}><Pieces pieces={b.pieces} onAdd={make} /></li> : <p key={i}><Pieces pieces={b.pieces} onAdd={make} /></p>)}
          </div>
        )}
        {!!rel.length && (
          <section><h3>Relations</h3>
            {rel.map((r) => <div key={r.id} class="sy-rel">{r.from === e.id ? <>{e.name} <i>{r.label}</i> <EntryChip id={r.to} /></> : <><EntryChip id={r.from} /> <i>{r.label}</i> {e.name}</>}</div>)}
          </section>
        )}
        {(onMaps.length > 0 || onTimelines.length > 0) && (
          <section><h3>Appears on</h3>
            {onMaps.map((m) => <button key={m.id} class="sy-chip" onClick={() => show('map', m.id)}>🗺 {m.name}</button>)}
            {onTimelines.map((t) => <button key={t.id} class="sy-chip" onClick={() => show('timeline', t.id)}>⏤ {t.name}</button>)}
          </section>
        )}
        {!!links.length && <section><h3>What links here</h3>{links.map((x) => <EntryChip key={x.id} id={x.id} />)}</section>}
      </div>
    </div>
  );
}

export function useStory(): Story {
  return story.value!;
}
