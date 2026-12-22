// Studio shell: workspace rail, top bar (title, save state, undo/redo, Try it), command palette
// (Ctrl+K) and keyboard shortcuts.

import { useEffect, useRef, useState } from 'preact/hooks';
import { Fragment, type ComponentType } from 'preact';
import { doc, project, dirty, workspace, trying, setTrying, save, saveAs, undo, redo, canUndo, canRedo, coreState, sceneId, selection, type Workspace } from './state';
import { HomeWorkspace } from './home';
import { ScreensWorkspace } from './screens';
import { InteractionsWorkspace } from './interactions';
import { TimelineWorkspace } from './timeline';
import { MediaWorkspace } from './media';
import { InstallationWorkspace, instSel, instTab } from './installation';
import { HardwareWorkspace } from './hardware';
import { AudienceWorkspace } from './audience';
import { BoothWorkspace } from './booth';
import { BookWorkspace } from './book';
import { PublishWorkspace } from './publish';
import { TryItWindow, useTryShortcut } from './preview';
import { checkExhibit } from './check';
import { LAYER } from '../shared/defs';
import { Toasts, Dialogs, toast } from '../ui/kit';
import { startStudioStreams } from './streaming';
import { pluginHost } from '../engine/plugins';
import './plugin-bridge';
import './tempo-bridge';

interface RailItem { id: Workspace; icon: string; label: string; needsDoc: boolean; group: string; long?: string }

/** Workspaces, grouped as the rail shows them. Ctrl+1…9 open the first nine. */
const RAIL: RailItem[] = [
  { id: 'home', icon: '⌂', label: 'Home', needsDoc: false, group: '' },
  { id: 'screens', icon: '▣', label: 'Screens', needsDoc: true, group: 'Create' },
  { id: 'interactions', icon: '⚡', label: 'Interact', needsDoc: true, group: 'Create', long: 'Interactions' },
  { id: 'timeline', icon: '⏱', label: 'Timeline', needsDoc: true, group: 'Create' },
  { id: 'media', icon: '🖼', label: 'Media', needsDoc: true, group: 'Create' },
  { id: 'design', icon: '✒', label: 'Design', needsDoc: true, group: 'Create', long: 'Design: vector drawing and page layout for panels, labels, posters, signs and maps — print and screens' },
  { id: 'animate', icon: '✎', label: 'Animate', needsDoc: true, group: 'Create', long: 'Animation editor' },
  { id: 'sketch', icon: '✺', label: 'Sketch', needsDoc: true, group: 'Create', long: 'Creative coding (p5.js)' },
  { id: 'hologram', icon: '◬', label: 'Hologram', needsDoc: true, group: 'Create', long: 'Hologram content: pyramids, Pepper’s ghost, LED fans, light-field displays' },
  { id: 'sandbox', icon: '⚙', label: 'Sandbox', needsDoc: true, group: 'Create', long: 'Physics sandbox: hands-on mechanics, air, water and light for kiosks' },
  { id: 'tours', icon: '⌖', label: 'Tours', needsDoc: true, group: 'Create', long: 'Virtual tours: 360° panoramas with hotspots, floor plans and sound' },
  { id: 'sky', icon: '✦', label: 'Sky', needsDoc: true, group: 'Create', long: 'Planetarium: stars, planets and constellations for any time and place; shows; fulldome masters' },
  { id: 'model', icon: '⬢', label: 'Model', needsDoc: true, group: 'Create', long: '3D model editing' },
  { id: 'diorama', icon: '⛫', label: 'Diorama', needsDoc: true, group: 'Create', long: 'Diorama designer' },
  { id: 'mechanics', icon: '⛭', label: 'Mechanics', needsDoc: true, group: 'Create', long: 'Mechanics: parts from sketches and features, assemblies that move, 2D drawings — STEP, STL, DXF' },
  { id: 'ar', icon: '◈', label: 'AR', needsDoc: true, group: 'Create', long: 'Augmented reality: content on panels and artworks for phones and cameras' },
  { id: 'story', icon: '📚', label: 'Story', needsDoc: true, group: 'Create', long: 'Story worlds: people, places, objects and events with a wiki, maps, timelines, family trees and relations, explored on kiosks' },
  { id: 'film', icon: '🎬', label: 'Film', needsDoc: true, group: 'Create', long: 'Film: edit, grade, mix and deliver films — media, cut, edit, composite, colour, sound and deliver pages' },
  { id: 'mixer', icon: '🎛', label: 'Mixer', needsDoc: true, group: 'Live', long: 'Mixer (VJ)' },
  { id: 'cues', icon: '⏵', label: 'Cues', needsDoc: true, group: 'Live', long: 'Show control: cue lists with GO' },
  { id: 'show', icon: '🎞', label: 'Show', needsDoc: true, group: 'Live', long: 'Multi-display show: media on a stage of displays along timelines, in step on every computer' },
  { id: 'nodes', icon: '⧉', label: 'Nodes', needsDoc: true, group: 'Live', long: 'Node networks' },
  { id: 'audience', icon: '📱', label: 'Audience', needsDoc: true, group: 'Live' },
  { id: 'booth', icon: '📷', label: 'Booth', needsDoc: true, group: 'Live' },
  { id: 'passport', icon: '⎘', label: 'Passport', needsDoc: true, group: 'Live', long: 'Visitor passports: stamps at stations, badges, points, take-home pages (no personal data)' },
  { id: 'circuits', icon: '💡', label: 'Circuits', needsDoc: true, group: 'Devices', long: 'Electronics-only exhibits' },
  { id: 'motion', icon: '☺', label: 'Motion', needsDoc: true, group: 'Devices', long: 'Animatronics: servos, steppers and lights on smooth curves with sound and lip-sync' },
  { id: 'hardware', icon: '🔌', label: 'Hardware', needsDoc: true, group: 'Devices' },
  { id: 'data', icon: '⇅', label: 'Data', needsDoc: true, group: 'Devices', long: 'Outside data and notifications' },
  { id: 'planner', icon: '▦', label: 'Planner', needsDoc: true, group: 'Install', long: 'Planner: floor plans with booths, exhibits and checks (aisles, exits, access), 3D walk-through; diagrams and org charts; build-up schedules' },
  { id: 'installation', icon: '📽', label: 'Install', needsDoc: true, group: 'Install', long: 'Installation' },
  { id: 'mapping', icon: '◰', label: 'Mapping', needsDoc: true, group: 'Install', long: 'Projection: arrange, camera calibration, blending, slices, DMX lights' },
  { id: 'hub', icon: '🛰', label: 'Hub', needsDoc: false, group: 'Install', long: 'Museum hub' },
  { id: 'book', icon: '📖', label: 'Book', needsDoc: true, group: 'Share' },
  { id: 'publish', icon: '🚀', label: 'Publish', needsDoc: true, group: 'Share' },
  { id: 'plugins', icon: '🧩', label: 'Plug-ins', needsDoc: false, group: 'Share' },
];

/** Large workspaces load on first use. */
const LAZY: Partial<Record<Workspace, () => Promise<ComponentType>>> = {
  mixer: () => import('./mixer/workspace').then((m) => m.MixerWorkspace),
  mapping: () => import('./projection/workspace').then((m) => m.ProjectionWorkspace),
  nodes: () => import('./nodes/workspace').then((m) => m.NodesWorkspace),
  circuits: () => import('./circuits/workspace').then((m) => m.CircuitsWorkspace),
  motion: () => import('./motion/workspace').then((m) => m.MotionWorkspace),
  animate: () => import('./animate/workspace').then((m) => m.AnimateWorkspace),
  sketch: () => import('./sketch/workspace').then((m) => m.SketchWorkspace),
  hologram: () => import('./holo/workspace').then((m) => m.HologramWorkspace),
  sandbox: () => import('./sandbox/workspace').then((m) => m.SandboxWorkspace),
  tours: () => import('./tour/workspace').then((m) => m.TourWorkspace),
  sky: () => import('./sky/workspace').then((m) => m.SkyWorkspace),
  cues: () => import('./cues/workspace').then((m) => m.CuesWorkspace),
  show: () => import('./show/workspace').then((m) => m.ShowWorkspace),
  ar: () => import('./ar/workspace').then((m) => m.ArWorkspace),
  passport: () => import('./passport/workspace').then((m) => m.PassportWorkspace),
  story: () => import('./story/workspace').then((m) => m.StoryWorkspace),
  film: () => import('./film/workspace').then((m) => m.FilmWorkspace),
  design: () => import('./design/workspace').then((m) => m.DesignWorkspace),
  model: () => import('./model/workspace').then((m) => m.ModelWorkspace),
  diorama: () => import('./diorama/workspace').then((m) => m.DioramaWorkspace),
  mechanics: () => import('./mech/workspace').then((m) => m.MechanicsWorkspace),
  planner: () => import('./planner/workspace').then((m) => m.PlannerWorkspace),
  data: () => import('./data').then((m) => m.DataWorkspace),
  hub: () => import('./hub').then((m) => m.HubWorkspace),
  plugins: () => import('./plugins').then((m) => m.PluginsWorkspace),
};
const loaded = new Map<Workspace, ComponentType>();

function LazyWorkspace(p: { id: Workspace }) {
  const [, force] = useState(0);
  const [error, setError] = useState('');
  const C = loaded.get(p.id);
  useEffect(() => {
    if (C || !LAZY[p.id]) return;
    LAZY[p.id]!().then((c) => { loaded.set(p.id, c); force((n) => n + 1); }).catch((e) => setError(String(e?.message ?? e)));
  }, [p.id]);
  if (error) return <div class="empty">This workspace did not load: {error}</div>;
  if (!C) return <div class="empty">Loading…</div>;
  return <C />;
}

export function App() {
  const [palette, setPalette] = useState(false);
  useTryShortcut();
  useEffect(() => startStudioStreams(), []);
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      const inField = (e.target as HTMLElement)?.closest?.('input,textarea,select');
      if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); if (e.shiftKey) saveAs(); else save(); }
      else if (mod && e.key.toLowerCase() === 'k') { e.preventDefault(); setPalette(true); }
      else if (mod && !inField && e.key.toLowerCase() === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
      else if (mod && !inField && (e.key.toLowerCase() === 'y' || (e.key.toLowerCase() === 'z' && e.shiftKey))) { e.preventDefault(); redo(); }
      else if (mod && /^[1-9]$/.test(e.key)) {
        const w = RAIL[Number(e.key) - 1];
        if (w && (!w.needsDoc || doc.value)) { e.preventDefault(); workspace.value = w.id; }
      }
    };
    window.addEventListener('keydown', k);
    const leave = (e: BeforeUnloadEvent) => { if (dirty.value) { e.preventDefault(); e.returnValue = ''; } };
    window.addEventListener('beforeunload', leave);
    return () => { window.removeEventListener('keydown', k); window.removeEventListener('beforeunload', leave); };
  }, []);

  const d = doc.value;
  const wanted = workspace.value === 'projection' ? 'installation' : workspace.value;
  const ws = !d && RAIL.find((r) => r.id === wanted)?.needsDoc !== false && wanted !== 'home' ? 'home' : wanted;
  const problems = d ? checkExhibit(d).filter((p) => p.level === 'error').length : 0;
  return (
    <div class="shell">
      <div class="topbar">
        <img src="/icon.svg" style={{ width: '24px', height: '24px' }} />
        <span class="title">{d ? d.title : 'OpenExhibit Studio'}</span>
        {d && <span class={`pill ${dirty.value ? 'yellow' : ''}`} title={project.value?.dir}>{project.value?.readOnly ? 'read-only' : dirty.value ? 'unsaved' : 'saved'}</span>}
        <span class="spacer" />
        {d && (
          <>
            <button class="icon ghost" title="Undo (Ctrl+Z)" disabled={!canUndo.value} onClick={undo}>↶</button>
            <button class="icon ghost" title="Redo (Ctrl+Y)" disabled={!canRedo.value} onClick={redo}>↷</button>
            <button class="ghost" title="Find anything (Ctrl+K)" onClick={() => setPalette(true)}>⌕ Find</button>
            {problems > 0 && <button class="ghost" style={{ color: 'var(--red)' }} title="Problems to fix" onClick={() => (workspace.value = 'publish')}>✗ {problems}</button>}
            <button class={trying.value ? 'blue' : 'primary'} title="Play the exhibit while you edit (F5)" onClick={() => setTrying(!trying.value)}>{trying.value ? '■ Stop' : '▶ Try it'}</button>
            <button title="Save (Ctrl+S)" onClick={() => save()}>Save</button>
          </>
        )}
      </div>
      <nav class="rail">
        {RAIL.map((r, i) => (
          <Fragment key={r.id}>
            {r.group && r.group !== RAIL[i - 1]?.group && <div class="rail-group">{r.group}</div>}
            <button class={ws === r.id ? 'active' : ''} disabled={r.needsDoc && !d} title={`${r.long ?? r.label}${i < 9 ? ` (Ctrl+${i + 1})` : ''}`} onClick={() => (workspace.value = r.id)}>
              {r.icon}<span>{r.label}</span>
            </button>
          </Fragment>
        ))}
        {pluginWorkspaces().length > 0 && <div class="rail-group">Plug-in tools</div>}
        {pluginWorkspaces().map(([key, w]) => (
          <button key={key} class={ws === `plugin:${key}` ? 'active' : ''} disabled={!d} title={`${w.def.label} (plug-in ${w.plugin})`} onClick={() => (workspace.value = `plugin:${key}`)}>
            {w.def.icon ?? '⧈'}<span>{w.def.label}</span>
          </button>
        ))}
      </nav>
      <main class="main">
        {!coreState.value.connected && <div class="banner">Connecting to the OpenExhibit core… (your work is kept)</div>}
        {ws === 'home' && <HomeWorkspace />}
        {d && ws === 'screens' && <ScreensWorkspace />}
        {d && ws === 'interactions' && <InteractionsWorkspace />}
        {d && ws === 'timeline' && <TimelineWorkspace />}
        {d && ws === 'media' && <MediaWorkspace />}
        {d && ws === 'installation' && <InstallationWorkspace />}
        {d && ws === 'hardware' && <HardwareWorkspace />}
        {d && ws === 'audience' && <AudienceWorkspace />}
        {d && ws === 'booth' && <BoothWorkspace />}
        {d && ws === 'book' && <BookWorkspace />}
        {d && ws === 'publish' && <PublishWorkspace />}
        {LAZY[ws] && (d || !RAIL.find((r) => r.id === ws)?.needsDoc) && <LazyWorkspace key={ws} id={ws} />}
        {d && ws.startsWith('plugin:') && <PluginWorkspace key={ws} id={ws.slice(7)} />}
      </main>
      {d && trying.value && <TryItWindow />}
      {palette && <Palette onClose={() => setPalette(false)} />}
      <Toasts />
      <Dialogs />
    </div>
  );
}

interface Hit { kind: string; label: string; detail?: string; run: () => void }

function pluginWorkspaces() {
  void pluginHost.rev.value;
  return [...pluginHost.workspaces.entries()];
}

/** A workspace a plug-in adds: the plug-in draws into it. */
function PluginWorkspace(p: { id: string }) {
  const ref = useRef<HTMLDivElement>(null);
  void pluginHost.rev.value;
  const w = pluginHost.workspaces.get(p.id);
  useEffect(() => {
    if (!w || !ref.current) return;
    const el = ref.current;
    let stop: (() => void) | void;
    try {
      stop = w.def.mount(el, w.api);
    } catch (e) {
      el.textContent = `The plug-in ${w.plugin} could not show this workspace: ${(e as Error).message}`;
    }
    return () => {
      try {
        stop?.();
      } catch {
        // The plug-in's own cleanup failed; the element goes anyway.
      }
      el.replaceChildren();
    };
  }, [w]);
  if (!w) return <div class="empty">This plug-in workspace is not loaded (Plug-ins shows why).</div>;
  return <div ref={ref} class="plugin-ws" style={{ height: '100%', overflow: 'auto' }} />;
}

function Palette(p: { onClose: () => void }) {
  const [q, setQ] = useState('');
  const [i, setI] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  const d = doc.value;
  const hits: Hit[] = [];
  const go = (w: Workspace) => () => (workspace.value = w);
  for (const r of RAIL) if (!r.needsDoc || d) hits.push({ kind: 'workspace', label: r.long ?? r.label, run: go(r.id) });
  hits.push({ kind: 'command', label: trying.value ? 'Stop Try it' : 'Try it', run: () => setTrying(!trying.value) });
  hits.push({ kind: 'command', label: 'Save', run: () => save() }, { kind: 'command', label: 'Save as…', run: () => saveAs() });
  for (const [, c] of pluginHost.commands) hits.push({ kind: 'plug-in', label: c.def.label, detail: c.plugin, run: () => void Promise.resolve().then(() => c.def.run(c.api)).catch((e) => toast(`${c.def.label}: ${(e as Error).message}`, 'error')) });
  if (d) {
    for (const s of d.scenes) {
      hits.push({ kind: 'scene', label: s.name, detail: `${s.width}×${s.height}`, run: () => { sceneId.value = s.id; selection.value = []; workspace.value = 'screens'; } });
      for (const l of s.layers) hits.push({ kind: 'layer', label: l.name, detail: `${LAYER[l.type]?.label ?? l.type} · ${s.name}`, run: () => { sceneId.value = s.id; selection.value = [l.id]; workspace.value = 'screens'; } });
    }
    for (const o of d.installation.outputs) hits.push({ kind: 'output', label: o.name, detail: o.kind, run: () => { instSel.value = { kind: 'output', id: o.id }; instTab.value = 'displays'; workspace.value = 'installation'; } });
    for (const s of d.screens) hits.push({ kind: 'screen', label: s.name, detail: `${s.width}×${s.height}`, run: () => { instSel.value = { kind: 'screen', id: s.id }; workspace.value = 'installation'; } });
    for (const v of d.devices) hits.push({ kind: 'device', label: v.name, detail: v.transport, run: go('hardware') });
    for (const t of d.timelines) hits.push({ kind: 'timeline', label: t.name, run: go('timeline') });
    for (const k of d.audience.decks) hits.push({ kind: 'deck', label: k.title, detail: `${k.slides.length} slides`, run: go('audience') });
    for (const r of d.rules) if (r.name) hits.push({ kind: 'interaction', label: r.name, run: go('interactions') });
    for (const a of Object.values(d.assets)) hits.push({ kind: 'file', label: a.name, detail: a.kind, run: go('media') });
  }
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const list = hits.filter((h) => words.every((w) => `${h.label} ${h.kind} ${h.detail ?? ''}`.toLowerCase().includes(w))).slice(0, 60);
  const pick = (h?: Hit) => { if (!h) return; p.onClose(); h.run(); };
  return (
    <div class="modal-back" style={{ alignItems: 'flex-start', background: '#01040980' }} onMouseDown={(e) => e.target === e.currentTarget && p.onClose()}>
      <div class="palette" data-ui>
        <input ref={input} type="text" value={q} placeholder="Find a workspace, scene, layer, output, device, file…" onInput={(e) => { setQ(e.currentTarget.value); setI(0); }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') p.onClose();
            else if (e.key === 'ArrowDown') { e.preventDefault(); setI(Math.min(list.length - 1, i + 1)); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); setI(Math.max(0, i - 1)); }
            else if (e.key === 'Enter') pick(list[i]);
          }} />
        <div class="results">
          {list.map((h, k) => (
            <div key={k} class={`res${k === i ? ' on' : ''}`} onMouseEnter={() => setI(k)} onClick={() => pick(h)}>
              <span class="kind">{h.kind}</span><span class="grow">{h.label}</span>{h.detail && <span class="small muted">{h.detail}</span>}
            </div>
          ))}
          {!list.length && <div class="empty">Nothing matches.</div>}
        </div>
      </div>
    </div>
  );
}
