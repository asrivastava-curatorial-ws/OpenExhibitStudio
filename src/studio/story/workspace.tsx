// Story: the world of an exhibition — people, places, objects, events and groups with their wiki pages, maps,
// timelines, family trees, relationship graphs and free boards — to research, write and then publish on kiosks as
// explorers visitors browse.

import { useState } from 'preact/hooks';
import type { StoryKindDef } from '../../shared/model';
import { newId } from '../../shared/model';
import { makeLayer } from '../../shared/defs';
import { Empty, Modal, Text, Color, Select, toast, confirmBox, promptBox } from '../../ui/kit';
import { doc, update, sceneId, workspace } from '../state';
import { assetsOf } from '../state';
import { story, storyId, view, viewId, entryId, changeStory, makeStory, show, search, kindFilter } from './state';
import { Entries, EntryPage } from './entries';
import { EntryInspector } from './inspector';
import { MapEditor } from './map';
import { TimelineView, TreeView, GraphView, CanvasView } from './views';
import { exportStory, importStory, exportStoryPage } from './transfer';
import '../../styles/story.css';

/** Another story shown: its entries, unfiltered. */
function fresh() {
  search.value = '';
  kindFilter.value = '';
  entryId.value = '';
  show('entries');
}

function pickFile(then: (f: File) => void) {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.zip,.json';
  input.onchange = () => input.files?.[0] && then(input.files[0]);
  input.click();
}

export function StoryWorkspace() {
  const d = doc.value!;
  const s = story.value;
  const [kinds, setKinds] = useState(false);
  const [publish, setPublish] = useState(false);
  if (!s) {
    return (
      <div class="sy-empty">
        <Empty>
          <p><b>Story</b>: build the world of an exhibition — its people, places, objects and events, a wiki of them, maps, timelines, family trees and how everything is related — then let visitors explore it on kiosks.</p>
          <button class="primary" onClick={() => makeStory('Our story')}>New story</button>{' '}
          <button onClick={() => pickFile((f) => void importStory(f).then((x) => x && fresh()))}>Import a story…</button>
        </Empty>
      </div>
    );
  }
  const list = d.stories ?? [];
  const nav = (v: typeof view.value, id = '', on = view.value === v && (!id || viewId.value === id)) => ({ class: `sy-nav${on ? ' on' : ''}`, onClick: () => show(v, id) });
  const addView = async (kind: 'map' | 'timeline' | 'tree' | 'graph' | 'canvas') => {
    const id = newId('SV');
    if (kind === 'map') {
      const images = assetsOf('image');
      changeStory((x) => void x.maps.push({ id, name: `Map ${x.maps.length + 1}`, image: images[0]?.id ?? '', layers: [{ id: newId('SL'), name: 'Places', visible: true }], items: [] }));
    } else if (kind === 'timeline') changeStory((x) => void x.timelines.push({ id, name: `Timeline ${x.timelines.length + 1}`, lanes: [{ id: newId('STL'), name: 'People', color: '#58a6ff' }, { id: newId('STL'), name: 'Events', color: '#f85149' }], items: [] }));
    else if (kind === 'tree') changeStory((x) => void x.trees.push({ id, name: `Family tree ${x.trees.length + 1}`, root: x.entries.find((e) => e.kind === 'person' && !e.parents?.length)?.id ?? '', depth: 0 }));
    else if (kind === 'graph') changeStory((x) => void x.graphs.push({ id, name: `Relations ${x.graphs.length + 1}`, entries: [], kinds: [], positions: {} }));
    else changeStory((x) => void x.canvases.push({ id, name: `Board ${x.canvases.length + 1}`, cards: [], links: [] }));
    show(kind, id);
  };
  const remove = async (kind: 'maps' | 'timelines' | 'trees' | 'graphs' | 'canvases', id: string, name: string) => {
    if (!(await confirmBox(`Delete ${name}?`, 'The entries stay.', 'Delete', true))) return;
    changeStory((x) => void ((x as any)[kind] = (x as any)[kind].filter((y: { id: string }) => y.id !== id)));
    show('entries');
  };
  const section = (title: string, kind: 'map' | 'timeline' | 'tree' | 'graph' | 'canvas', items: { id: string; name: string }[], icon: string, key: 'maps' | 'timelines' | 'trees' | 'graphs' | 'canvases') => (
    <>
      <div class="sy-navhead"><span>{title}</span><button class="icon ghost" title={`New ${title.toLowerCase()}`} onClick={() => void addView(kind)}>＋</button></div>
      {items.map((x) => (
        <div key={x.id} {...nav(kind, x.id)}>
          <span>{icon} {x.name}</span>
          <button class="icon ghost sy-del" title="Delete" onClick={(e) => { e.stopPropagation(); void remove(key, x.id, x.name); }}>✕</button>
        </div>
      ))}
    </>
  );
  const v = view.value;
  let centre;
  if (v === 'entry') centre = <EntryPage />;
  else if (v === 'map' && s.maps.find((m) => m.id === viewId.value)) centre = <MapEditor key={viewId.value} map={s.maps.find((m) => m.id === viewId.value)!} />;
  else if (v === 'timeline' && s.timelines.find((m) => m.id === viewId.value)) centre = <TimelineView key={viewId.value} tl={s.timelines.find((m) => m.id === viewId.value)!} />;
  else if (v === 'tree' && s.trees.find((m) => m.id === viewId.value)) centre = <TreeView key={viewId.value} tree={s.trees.find((m) => m.id === viewId.value)!} />;
  else if (v === 'graph' && s.graphs.find((m) => m.id === viewId.value)) centre = <GraphView key={viewId.value} graph={s.graphs.find((m) => m.id === viewId.value)!} />;
  else if (v === 'canvas' && s.canvases.find((m) => m.id === viewId.value)) centre = <CanvasView key={viewId.value} board={s.canvases.find((m) => m.id === viewId.value)!} />;
  else centre = <Entries />;
  return (
    <div class="sy-ws">
      <div class="sy-left">
        <div class="sy-storybar">
          <Select value={s.id} onChange={(id) => { storyId.value = id; fresh(); }} options={list.map((x) => [x.id, x.name] as [string, string])} />
          <button class="icon ghost" title="New story" onClick={async () => { const n = await promptBox('New story', 'Another story'); if (n) { makeStory(n); fresh(); } }}>＋</button>
        </div>
        <Text value={s.name} onChange={(n) => changeStory((x) => void (x.name = n), 'sy-name')} />
        <div {...nav('entries', '', v === 'entries' || v === 'entry')}><span>📚 Entries and wiki</span><span class="small muted">{s.entries.length}</span></div>
        {section('Maps', 'map', s.maps, '🗺', 'maps')}
        {section('Timelines', 'timeline', s.timelines, '⏤', 'timelines')}
        {section('Family trees', 'tree', s.trees, '🌳', 'trees')}
        {section('Relations', 'graph', s.graphs, '🕸', 'graphs')}
        {section('Boards', 'canvas', s.canvases, '🗂', 'canvases')}
        <div class="sy-navfoot">
          <button class="small" onClick={() => setKinds(true)}>Kinds of entries…</button>
          <button class="small primary" onClick={() => setPublish(true)}>Put on a screen…</button>
          <div class="sy-2">
            <button class="small" title="A .story.zip with the pictures and sounds, to use in another exhibit" onClick={() => void exportStory(s)}>Export…</button>
            <button class="small" title="Add a story from a .story.zip" onClick={() => pickFile((f) => void importStory(f).then((x) => x && fresh()))}>Import…</button>
          </div>
          <button class="small" title="The encyclopedia, maps, timelines and families as a web page for any web site" onClick={() => void exportStoryPage(s)}>Save as a web page…</button>
          <button class="small danger" onClick={async () => { if (await confirmBox(`Delete the story ${s.name}?`, 'Everything in it goes.', 'Delete', true)) { update((x) => void (x.stories = x.stories!.filter((y) => y.id !== s.id))); storyId.value = ''; } }}>Delete story</button>
        </div>
      </div>
      <div class="sy-centre">{centre}</div>
      {v !== 'entry' || entryId.value ? <EntryInspector /> : <div class="sy-side" />}
      {kinds && <KindsDialog onClose={() => setKinds(false)} />}
      {publish && <PublishDialog onClose={() => setPublish(false)} />}
    </div>
  );
}

function KindsDialog(p: { onClose: () => void }) {
  const s = story.value!;
  const set = (i: number, fn: (k: StoryKindDef) => void) => changeStory((x) => void fn(x.kinds[i]), `sy-kind-${i}`);
  return (
    <Modal title="Kinds of entries" onClose={p.onClose} wide>
      <p class="small muted">Each kind has a symbol, a colour and the facts its entries show in their infobox.</p>
      {s.kinds.map((k, i) => (
        <div key={k.id} class="sy-kindrow">
          <input class="sy-icon" value={k.icon} onInput={(e) => set(i, (x) => void (x.icon = e.currentTarget.value.slice(0, 4)))} />
          <Text value={k.name} onChange={(v) => set(i, (x) => void (x.name = v))} />
          <Color value={k.color} onChange={(v) => set(i, (x) => void (x.color = v))} />
          <Text value={k.fields.map((f) => f.label).join(', ')} onChange={(v) => set(i, (x) => void (x.fields = v.split(',').map((f) => f.trim()).filter(Boolean).map((label) => ({ key: x.fields.find((f) => f.label === label)?.key ?? label.toLowerCase().replace(/[^a-z0-9]+/g, '-'), label }))))} placeholder="facts (commas)" />
          <button class="icon ghost danger" disabled={s.entries.some((e) => e.kind === k.id)} title="Kinds in use cannot be removed" onClick={() => changeStory((x) => void x.kinds.splice(i, 1))}>✕</button>
        </div>
      ))}
      <button onClick={() => changeStory((x) => void x.kinds.push({ id: newId('kind'), name: 'New kind', icon: '◆', color: '#8b949e', fields: [] }))}>＋ Kind</button>
    </Modal>
  );
}

/** Adds a story explorer layer to the scene being edited. */
function PublishDialog(p: { onClose: () => void }) {
  const d = doc.value!;
  const s = story.value!;
  const [mode, setMode] = useState<'wiki' | 'map' | 'timeline' | 'tree' | 'graph'>(view.value === 'map' || view.value === 'timeline' || view.value === 'tree' || view.value === 'graph' ? view.value : 'wiki');
  const options: Record<string, { id: string; name: string }[]> = { map: s.maps, timeline: s.timelines, tree: s.trees, graph: s.graphs };
  const [which, setWhich] = useState(viewId.value || options[mode]?.[0]?.id || '');
  const [scene, setScene] = useState(sceneId.value || d.scenes[0]?.id || '');
  return (
    <Modal title="Put the story on a screen" onClose={p.onClose} actions={<button class="primary" disabled={mode !== 'wiki' && !which} onClick={() => {
      const sc = d.scenes.find((x) => x.id === scene);
      if (!sc) return;
      const l = makeLayer('story', 0, 0);
      Object.assign(l, { x: 0, y: 0, w: sc.width, h: sc.height, name: `${s.name}: ${mode}` });
      Object.assign(l.props, { story: s.id, mode, view: mode === 'wiki' ? '' : which });
      update((x) => void x.scenes.find((y) => y.id === scene)!.layers.push(l));
      toast(`Added to “${sc.name}”`, 'ok');
      sceneId.value = scene;
      p.onClose();
      workspace.value = 'screens';
    }}>Add</button>}>
      <p class="small muted">A touch explorer: visitors browse the entries (the wiki), or tap places, moments, people and links on a map, a timeline, a family tree or the relations; each opens its entry.</p>
      <Select value={mode} onChange={(m) => { setMode(m); setWhich(options[m]?.[0]?.id ?? ''); }} options={[['wiki', 'The entries (encyclopedia)'], ['map', 'A map'], ['timeline', 'A timeline'], ['tree', 'A family tree'], ['graph', 'The relations']]} />
      {mode !== 'wiki' && <Select value={which} onChange={setWhich} options={(options[mode] ?? []).length ? options[mode].map((x) => [x.id, x.name] as [string, string]) : [['', 'make one first']]} />}
      <Select value={scene} onChange={setScene} options={d.scenes.map((x) => [x.id, x.name] as [string, string])} />
    </Modal>
  );
}
