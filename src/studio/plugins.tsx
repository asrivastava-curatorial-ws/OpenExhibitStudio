// Plug-ins: the plug-in packages on this computer and in the exhibit — new ones from a template,
// install, export, copy into the exhibit, reload — with each plug-in's status, what it adds, its
// permissions and settings, and an editor for its files; and catalogues to install and update
// plug-ins from (each package checked with SHA-256). (Single-file plug-in layers, web interactives
// and external apps stay in Publish ▸ Plug-ins and apps.)
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { api, dialog, saveFile, upload } from '../shared/api';
import { pluginHost, type PluginStatus } from '../engine/plugins';
import { doc, workspace } from './state';
import { embedPlugin, pluginList, refreshPlugins, unembedPlugin, type Listed } from './plugin-bridge';
import { slugOf, templateFiles } from './plugin-template';
import { Check, Color, Empty, Field, Modal, Num, Section, Select, Tabs, Text, confirmBox, errorToast, promptBox, toast } from '../ui/kit';
import type { PluginSetting } from '../shared/model';
import '../styles/plugins.css';

type Sel = string | null;

/** What each permission lets a plug-in do (as the core lists them). */
export const PERMISSIONS: [string, string][] = [
  ['variables', "change the exhibit's variables"],
  ['actions', 'run actions: go to scenes, play media, send to hardware, call web addresses …'],
  ['network', 'reach web addresses through this computer'],
  ['storage', 'keep its own data on this computer'],
  ['exhibit', 'change the exhibit in Studio'],
];
const permText = (p: string) => PERMISSIONS.find(([k]) => k === p)?.[1] ?? p;

/** A plug-in's permissions as a list of what it may do. */
function PermissionList(p: { list?: string[] }) {
  if (!p.list) return <p class="small">It lists no permissions, so it may use <b>everything</b> a plug-in can.</p>;
  if (!p.list.length) return <p class="small">None: it only draws and reacts in its own layers, sources and effects.</p>;
  return <ul class="pl-perms">{p.list.map((x) => <li key={x}><b>{x}</b> — {permText(x)}</li>)}</ul>;
}

const ADDS: [keyof PluginStatus['adds'], string][] = [
  ['layers', 'layers'], ['sources', 'mixer sources'], ['effects', 'mixer effects'], ['nodes', 'node operators'],
  ['actions', 'actions'], ['services', 'background services'], ['workspaces', 'Studio workspaces'], ['commands', 'commands'],
];

export function PluginsWorkspace() {
  const list = pluginList.value;
  void pluginHost.rev.value;
  const status = new Map(pluginHost.status().map((s) => [s.id, s]));
  const [sel, setSel] = useState<Sel>(null);
  const [busy, setBusy] = useState('');
  const [view, setView] = useState<'installed' | 'catalogue'>('installed');
  const fileInput = useRef<HTMLInputElement>(null);
  useEffect(() => void refreshPlugins(), []);
  const d = doc.value;
  // One card per plug-in, wherever its copies are.
  const ids = [...new Set([...list.exhibit.map((m) => m.id), ...list.computer.map((m) => m.id)])];
  const copies = (id: string) => ({ computer: list.computer.find((m) => m.id === id) ?? null, exhibit: list.exhibit.find((m) => m.id === id) ?? null });
  const cards = ids.map((id) => ({ id, ...copies(id) })).sort((a, b) => ((a.computer ?? a.exhibit)!.name).localeCompare((b.computer ?? b.exhibit)!.name));

  const run = async (what: string, fn: () => Promise<unknown>) => {
    setBusy(what);
    try {
      await fn();
    } catch (e) {
      errorToast(e);
    } finally {
      setBusy('');
    }
  };
  const create = () => run('Creating…', async () => {
    const name = await promptBox('New plug-in', 'My plug-in', 'A name for it. It starts as a working example of everything a plug-in can add.', 'Create');
    if (!name) return;
    let id = slugOf(name);
    while (list.computer.some((m) => m.id === id)) id = `${id.replace(/-\d+$/, '')}-${Math.floor(Math.random() * 90 + 10)}`;
    await api('/api/plugins/create', { id, files: templateFiles(id, name.trim()) });
    await refreshPlugins();
    setSel(id);
    toast(`Created ${name}: its examples are in Screens, the Mixer, Nodes, Interactions and the rail.`, 'ok', 6000);
  });
  const installFile = (f: File) => run(`Installing ${f.name}…`, async () => {
    const r = await upload('/api/plugins/upload', f, 'application/zip');
    await refreshPlugins();
    setSel(r.plugin.id);
    toast(`Installed ${r.plugin.name} ${r.plugin.version ?? ''} · SHA-256 ${String(r.sha256).slice(0, 16)}…`, 'ok', 8000);
  });
  const installFolder = () => run('Installing…', async () => {
    const [path] = await dialog({ kind: 'folder', title: 'A plug-in folder (with plugin.json)' });
    if (!path) return;
    const r = await api('/api/plugins/install', { path });
    await refreshPlugins();
    setSel(r.plugin.id);
    toast(`Installed ${r.plugin.name}`, 'ok');
  });
  const reloadAll = () => run('Reloading…', async () => {
    await refreshPlugins();
    pluginHost.reload();
    await pluginHost.settled();
    toast('Plug-ins reloaded', 'ok');
  });

  return (
    <div class="pl-ws">
      <div class="pl-top">
        <h2>Plug-ins</h2>
        <Tabs value={view} onChange={setView} tabs={[['installed', 'Installed'], ['catalogue', 'Catalogue']]} />
        <span class="grow" />
        <button class="primary" onClick={create}>＋ New plug-in…</button>
        <button onClick={() => fileInput.current?.click()} title="A .oexplugin (or .zip) file">Install…</button>
        <button onClick={installFolder} title="A folder with plugin.json, e.g. one you are writing">Install a folder…</button>
        <button onClick={reloadAll} title="Run every plug-in again from its files">Reload</button>
        <input ref={fileInput} type="file" accept=".oexplugin,.zip,application/zip" style={{ display: 'none' }} onChange={(e) => { const f = e.currentTarget.files?.[0]; e.currentTarget.value = ''; if (f) installFile(f); }} />
      </div>
      {busy && <div class="pill yellow" style={{ margin: '8px 16px' }}>{busy}</div>}
      {view === 'catalogue' ? <Catalogue onInstalled={(id) => { setSel(id); setView('installed'); }} /> : (
      <div class="pl-main">
        <div class="pl-list">
          <p class="small muted">Plug-ins add layers, mixer effects and sources, node operators, actions, background services, and Studio workspaces and commands — written in JavaScript (and ISF for shaders). Plug-ins run with the same rights as the exhibit: install only ones you trust.</p>
          {!cards.length && <Empty>No plug-ins yet. <b>New plug-in…</b> makes one from a working example.</Empty>}
          {cards.map((c) => {
            const m = (c.computer ?? c.exhibit)!;
            const st = status.get(c.id);
            return (
              <button key={c.id} class={`pl-card${sel === c.id ? ' on' : ''}`} onClick={() => setSel(c.id)}>
                <div class="row" style={{ gap: '6px' }}>
                  <b class="grow">{m.name}</b>
                  <span class="small muted">{m.version}</span>
                </div>
                <div class="small muted pl-desc">{m.error ? `⚠ ${m.error}` : m.description || m.id}</div>
                <div class="row" style={{ gap: '4px', marginTop: '4px', flexWrap: 'wrap' }}>
                  {c.exhibit && <span class="pill green">in this exhibit{c.computer && c.computer.version !== c.exhibit.version ? ` (${c.exhibit.version})` : ''}</span>}
                  {c.computer && <span class="pill">on this computer</span>}
                  {st && <span class={`pill ${st.status === 'error' ? 'red' : st.status === 'ready' ? 'blue' : 'yellow'}`}>{st.status === 'ready' ? 'running' : st.status}</span>}
                </div>
              </button>
            );
          })}
          <p class="small muted" style={{ marginTop: '16px' }}>Plug-ins installed on this computer are kept in <code>{list.folder}</code>. Single-file plug-in layers, web interactives and external apps are in <a href="#" onClick={(e) => { e.preventDefault(); workspace.value = 'publish'; }}>Publish ▸ Plug-ins and apps</a>.</p>
        </div>
        <div class="pl-detail">
          {sel && (copies(sel).computer || copies(sel).exhibit) ? <Detail key={sel} {...copies(sel)} st={status.get(sel) ?? null} hasDoc={!!d} onSelect={setSel} run={run} /> : <Empty>Choose a plug-in to see what it adds, edit it or share it.</Empty>}
        </div>
      </div>
      )}
    </div>
  );
}

function Detail(p: { computer: Listed | null; exhibit: Listed | null; st: PluginStatus | null; hasDoc: boolean; onSelect: (s: Sel) => void; run: (what: string, fn: () => Promise<unknown>) => Promise<void> }) {
  const { st } = p;
  const m = (p.computer ?? p.exhibit)!;
  const inside = !!p.exhibit;
  const [entry, setEntry] = useState(false);
  const exportIt = () => p.run('Packing…', async () => {
    const r = await fetch(`/api/plugins/package?id=${encodeURIComponent(m.id)}&where=${m.where}`);
    if (!r.ok) throw new Error(await r.text());
    const path = await saveFile(`${m.id}.oexplugin`, await r.blob(), [{ name: 'OpenExhibit plug-in', ext: ['oexplugin'] }], 'Export the plug-in');
    if (path) toast(`Saved ${path}`, 'ok');
  });
  const remove = () => p.run('Removing…', async () => {
    if (!(await confirmBox(`Remove ${m.name} from this computer?`, inside ? 'The exhibit keeps its own copy.' : 'Exhibits that copied it keep their copies.', 'Remove', true))) return;
    await api('/api/plugins/remove', { id: m.id });
    await refreshPlugins();
    if (!inside) p.onSelect(null);
  });
  const unembed = () => p.run('Removing…', async () => {
    if (!(await confirmBox(`Take ${m.name} out of this exhibit?`, 'What it adds stops working in this exhibit unless the plug-in is installed on the computer showing it.', 'Take out', true))) return;
    await unembedPlugin(m.id);
    if (!p.computer) p.onSelect(null);
  });
  return (
    <div>
      <div class="row" style={{ gap: '8px', alignItems: 'baseline' }}>
        <h2 style={{ margin: 0 }}>{m.name}</h2>
        <span class="muted">{m.version}</span>
        <span class="grow" />
        <code class="small">{m.id}</code>
      </div>
      {m.description && <p>{m.description}</p>}
      <p class="small muted">{[m.author && `by ${m.author}`, m.license, m.homepage].filter(Boolean).join(' · ')}</p>
      <p class="small">{p.exhibit ? `In this exhibit: ${p.exhibit.version ?? ''}` : 'Not in this exhibit.'} {p.computer ? `On this computer: ${p.computer.version ?? ''}.` : 'Not installed on this computer (the exhibit brought it).'}</p>
      {(m.error || p.exhibit?.error || st?.error) && <div class="pl-error">⚠ {m.error || p.exhibit?.error || st?.error}</div>}
      <div class="pl-btns">
        {p.hasDoc && p.computer && !inside && <button class="primary" onClick={() => p.run('Copying…', () => embedPlugin(m.id))} title="Copy it into the exhibit so it plays on every computer">Add to this exhibit</button>}
        {p.hasDoc && p.computer && inside && <button class={p.computer.version !== p.exhibit!.version ? 'primary' : ''} onClick={() => p.run('Copying…', () => embedPlugin(m.id))} title="Replace the exhibit's copy with the one on this computer">Update the exhibit's copy</button>}
        {inside && <button onClick={unembed}>Take out of this exhibit</button>}
        <button onClick={() => p.run('Reloading…', async () => { pluginHost.reload(m.id); await pluginHost.settled(); })}>Reload</button>
        <button onClick={exportIt} title="A .oexplugin file to share">Export…</button>
        <button onClick={() => setEntry(true)} title="What to put in a catalogue for this version">Catalogue entry…</button>
        {p.computer && <button class="danger" onClick={remove}>Remove from this computer</button>}
      </div>
      <Section title="Permissions">
        <PermissionList list={m.permissions} />
        <p class="small muted">Permissions decide which parts of OpenExhibit's plug-in API it gets. A plug-in is still code running in the exhibit: install only ones you trust.</p>
      </Section>
      {(m.settings?.length ?? 0) > 0 && <Settings key={`${m.id}${m.version}`} id={m.id} />}
      {entry && <EntryModal m={m} close={() => setEntry(false)} />}
      <Section title="Adds">
        {!st ? <p class="small muted">Not loaded.</p> : st.status === 'loading' ? <p class="small muted">Loading…</p> : (
          <table class="pl-adds"><tbody>
            {ADDS.filter(([k]) => st.adds[k].length).map(([k, label]) => <tr key={k}><td>{label}</td><td>{st.adds[k].join(', ')}</td></tr>)}
            {!ADDS.some(([k]) => st.adds[k].length) && <tr><td class="muted">nothing yet</td><td /></tr>}
          </tbody></table>
        )}
      </Section>
      <Files m={m} inside={inside} run={p.run} />
    </div>
  );
}

function Files(p: { m: Listed; inside: boolean; run: (what: string, fn: () => Promise<unknown>) => Promise<void> }) {
  const { m } = p;
  const editable = m.where === 'computer';
  const [files, setFiles] = useState<string[]>([]);
  const [open, setOpen] = useState('');
  const [text, setText] = useState('');
  const [saved, setSaved] = useState('');
  const area = useRef<HTMLTextAreaElement>(null);
  // Loads can overlap (the panel opens main.js while a file button is clicked): only the latest
  // one counts, and none replaces text typed after it started.
  const loads = useRef(0);
  const edits = useRef(0);
  const shown = useRef('');
  const load = async () => {
    const r = await api(`/api/plugins/files?id=${encodeURIComponent(m.id)}&where=${m.where}`);
    setFiles(r.files);
    return r.files as string[];
  };
  useEffect(() => {
    setOpen('');
    shown.current = '';
    load().then((f) => openFile(f.includes('main.js') ? 'main.js' : f[0] ?? '')).catch(errorToast);
  }, [m.id, m.where]);
  const openFile = async (f: string) => {
    if (!f) return;
    const mine = ++loads.current;
    const typed = edits.current;
    const r = await fetch(`/plugins/${m.id}@${Date.now()}/${f}`);
    const t = await r.text();
    if (mine !== loads.current || (f === shown.current && edits.current !== typed)) return;
    shown.current = f;
    setOpen(f);
    setText(t);
    setSaved(t);
  };
  const pick = async (f: string) => {
    if (f === open) return;
    if (text !== saved && !(await confirmBox(`Leave ${open} without saving?`, 'Your changes to it will be lost.', 'Leave', true))) return;
    await openFile(f);
  };
  const typing = (t: string) => {
    edits.current++;
    setText(t);
  };
  const saveIt = () => p.run('Saving…', async () => {
    await api('/api/plugins/file', { id: m.id, path: open, text });
    setSaved(text);
    // The exhibit plays its own copy: keep it the same as what is being edited.
    if (p.inside) await embedPlugin(m.id);
    await refreshPlugins();
    pluginHost.reload(m.id);
    await pluginHost.settled();
    const st = pluginHost.status().find((s) => s.id === m.id);
    if (st?.status === 'error') toast(`Saved; the plug-in reports: ${st.error}`, 'warn', 8000);
    else toast(`Saved ${open} and reloaded`, 'ok');
  });
  const textual = useMemo(() => /\.(js|mjs|json|fs|vs|glsl|md|txt|css|html|svg|csv)$/i.test(open), [open]);
  return (
    <Section title="Files">
      {!editable && <p class="small muted">The exhibit's copy is read-only here: install the plug-in on this computer (Export, then Install) to change it.</p>}
      {editable && p.inside && <p class="small muted">Saving here also updates the exhibit's copy. After editing the files in another editor, press <b>Update the exhibit's copy</b>.</p>}
      <div class="pl-files">
        {files.map((f) => <button key={f} class={`small${f === open ? ' active' : ''}`} onClick={() => pick(f).catch(errorToast)}>{f}{f === open && text !== saved ? ' •' : ''}</button>)}
      </div>
      {open && textual && (
        <>
          <textarea ref={area} class="pl-code" spellcheck={false} readOnly={!editable} value={text}
            onInput={(e) => typing(e.currentTarget.value)}
            onKeyDown={(e) => {
              e.stopPropagation();
              if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
                e.preventDefault();
                if (editable && text !== saved) saveIt();
              } else if (e.key === 'Tab' && editable) {
                e.preventDefault();
                const ta = e.currentTarget;
                ta.setRangeText('  ', ta.selectionStart, ta.selectionEnd, 'end');
                typing(ta.value);
              }
            }} />
          {editable && (
            <div class="row" style={{ gap: '6px', marginTop: '6px' }}>
              <button class="primary" disabled={text === saved} onClick={saveIt}>Save and reload (Ctrl+S)</button>
              <button disabled={text === saved} onClick={() => setText(saved)}>Revert</button>
            </div>
          )}
        </>
      )}
      {open && !textual && <p class="small muted">{open} is not a text file.</p>}
    </Section>
  );
}

/** The settings a plug-in's plugin.json describes, kept on this computer. */
function Settings(p: { id: string }) {
  const [data, setData] = useState<{ schema: PluginSetting[]; values: Record<string, any> } | null>(null);
  const [values, setValues] = useState<Record<string, any>>({});
  const [changed, setChanged] = useState(false);
  useEffect(() => { api(`/api/plugins/settings?id=${encodeURIComponent(p.id)}`).then((r) => { setData(r); setValues(r.values); setChanged(false); }).catch(errorToast); }, [p.id]);
  if (!data) return null;
  const set = (k: string, v: any) => { setValues({ ...values, [k]: v }); setChanged(true); };
  const save = async () => {
    try {
      await api('/api/plugins/settings', { id: p.id, values });
      setChanged(false);
      pluginHost.reload(p.id);
      await pluginHost.settled();
      toast('Settings saved on this computer; the plug-in started again with them.', 'ok');
    } catch (e) { errorToast(e); }
  };
  const opt = (o: any): [string, string] => (Array.isArray(o) ? [String(o[0]), String(o[1] ?? o[0])] : [String(o), String(o)]);
  return (
    <Section title="Settings">
      <p class="small muted">Kept on this computer (not in the exhibit): set them on each computer that shows the exhibit.</p>
      {data.schema.map((d) => (
        <Field key={d.key} label={d.label || d.key} hint={d.help}>
          {d.type === 'bool' ? <Check value={!!values[d.key]} onChange={(v) => set(d.key, v)} label={d.label || d.key} />
            : d.type === 'number' ? <Num value={Number(values[d.key] ?? 0)} min={d.min} max={d.max} step={d.step} onChange={(v) => set(d.key, v)} />
            : d.type === 'select' ? <Select value={String(values[d.key] ?? '')} onChange={(v) => { const o = (d.options ?? []).map((x) => (Array.isArray(x) ? x[0] : x)).find((x) => String(x) === v); set(d.key, o ?? v); }} options={(d.options ?? []).map(opt)} />
            : d.type === 'color' ? <Color value={values[d.key] ?? '#000000'} onChange={(v) => set(d.key, v)} />
            : d.type === 'secret' ? <input type="password" value={values[d.key] ?? ''} onInput={(e) => set(d.key, e.currentTarget.value)} />
            : <Text value={String(values[d.key] ?? '')} onChange={(v) => set(d.key, v)} multiline={d.type === 'longtext'} live />}
        </Field>
      ))}
      <button class="primary" disabled={!changed} onClick={save}>Save settings</button>
    </Section>
  );
}

/** A catalogue entry for this version: its SHA-256 is of the package Export makes. */
function EntryModal(p: { m: Listed; close: () => void }) {
  const [text, setText] = useState('Packing…');
  useEffect(() => {
    (async () => {
      const r = await fetch(`/api/plugins/package?id=${encodeURIComponent(p.m.id)}&where=${p.m.where}`);
      if (!r.ok) throw new Error(await r.text());
      const bytes = new Uint8Array(await r.arrayBuffer());
      const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))).map((b) => b.toString(16).padStart(2, '0')).join('');
      const m: any = p.m;
      setText(JSON.stringify({
        id: m.id, name: m.name, version: m.version ?? '', description: m.description ?? '', author: m.author ?? '', license: m.license ?? '', api: m.api ?? 1,
        permissions: m.permissions ?? [], url: `${m.id}-${m.version ?? '1.0.0'}.oexplugin`, sha256: hash,
      }, null, 2));
    })().catch((e) => setText(String(e?.message ?? e)));
  }, []);
  return (
    <Modal title="Catalogue entry" onClose={p.close} actions={<><button onClick={() => navigator.clipboard?.writeText(text).then(() => toast('Copied', 'ok'), () => {})}>Copy</button><button class="primary" onClick={p.close}>Done</button></>}>
      <p class="small">Export this version, put the file next to your <code>catalogue.json</code> under the name below, and add this entry to its <code>plugins</code> list. The SHA-256 is of the exported file: Export makes the same bytes from the same files.</p>
      <pre class="pl-entry mono">{text}</pre>
    </Modal>
  );
}

interface CatEntry {
  id: string; name: string; version: string; description: string; author: string; license: string; api: number; permissions: string[];
  url: string; sha256: string; installed: string | null; inExhibit: string | null; update: boolean; tooNew: boolean;
}
interface CatSource { url: string; name: string; plugins: CatEntry[]; error?: string; problems?: string[] }

/** Permissions an update adds to what is installed. */
function addedBy(e: CatEntry): string[] {
  const old = pluginList.value.computer.find((m) => m.id === e.id)?.permissions as string[] | undefined;
  return old ? e.permissions.filter((x) => !old.includes(x)) : e.permissions;
}

/** Catalogues of plug-ins to install and keep up to date. */
function Catalogue(p: { onInstalled: (id: string) => void }) {
  const [data, setData] = useState<CatSource[] | null>(null);
  const [busy, setBusy] = useState('');
  const [ask, setAsk] = useState<{ src: CatSource; e: CatEntry; added: string[] } | null>(null);
  const [edit, setEdit] = useState(false);
  const load = () => api('/api/plugins/catalogue').then((r) => setData(r.sources)).catch((e) => { errorToast(e); setData([]); });
  useEffect(() => void load(), []);
  const install = async (src: CatSource, e: CatEntry, quiet = false) => {
    setAsk(null);
    setBusy(`Installing ${e.name}…`);
    try {
      const r = await api('/api/plugins/catalogue/install', { source: src.url, id: e.id });
      await refreshPlugins();
      pluginHost.reload(e.id);
      toast(`${r.plugin.name} ${r.plugin.version} installed (SHA-256 checked)`, 'ok', 6000);
      if (!quiet) {
        await load();
        p.onInstalled(e.id);
      }
    } catch (err) { errorToast(err); } finally { setBusy(''); }
  };
  /** Asks first, showing what it may do (and what an update adds). */
  const offer = (src: CatSource, e: CatEntry) => setAsk({ src, e, added: e.installed ? addedBy(e) : e.permissions });
  const updates = (data ?? []).flatMap((s) => s.plugins.filter((e) => e.update && !e.tooNew).map((e) => ({ s, e })));
  const updateAll = async () => {
    // Updates that ask for nothing new go at once; the others ask first.
    for (const { s, e } of updates) {
      if (addedBy(e).length) return offer(s, e);
      await install(s, e, true);
    }
    await load();
  };
  return (
    <div class="pl-cat">
      <div class="row">
        <p class="small muted grow" style={{ margin: 0 }}>Catalogues list plug-ins that others publish. Every package is checked before it is installed: its SHA-256 must match the catalogue, and it may ask for no more permissions than the catalogue says.</p>
        {updates.length > 0 && <button class="primary" onClick={updateAll}>Update all ({updates.length})</button>}
        <button onClick={() => { setData(null); load(); }}>Refresh</button>
        <button onClick={() => setEdit(true)}>Catalogues…</button>
      </div>
      {busy && <div class="pill yellow">{busy}</div>}
      {!data ? <Empty>Reading the catalogues…</Empty> : data.map((src) => (
        <section key={src.url} class="pl-cat-src">
          <h3>{src.name || src.url} <span class="small muted mono">{src.url === 'builtin:' ? 'comes with OpenExhibit' : src.url}</span></h3>
          {src.error && <div class="pl-error">⚠ {src.error}</div>}
          {(src.problems ?? []).map((x, k) => <div key={k} class="small muted">⚠ skipped: {x}</div>)}
          <div class="pl-cat-grid">
            {src.plugins.map((e) => (
              <div key={e.id} class="pl-cat-card" data-id={e.id}>
                <div class="row"><b class="grow">{e.name}</b><span class="small muted">{e.version}</span></div>
                <div class="small">{e.description}</div>
                <div class="row wrap">{e.permissions.length ? e.permissions.map((x) => <span key={x} class="pill" title={permText(x)}>{x}</span>) : <span class="pill green">no permissions</span>}</div>
                <div class="small muted">{[e.author && `by ${e.author}`, e.license].filter(Boolean).join(' · ')} · SHA-256 <span class="mono">{e.sha256.slice(0, 12)}…</span></div>
                <div class="row">
                  {e.tooNew ? <span class="small muted">Needs a newer OpenExhibit</span>
                    : e.update ? <button class="primary small" onClick={() => offer(src, e)}>Update {e.installed} → {e.version}</button>
                    : e.installed ? <span class="pill blue">installed {e.installed}</span>
                    : <button class="primary small" onClick={() => offer(src, e)}>Install…</button>}
                </div>
              </div>
            ))}
          </div>
          {!src.error && !src.plugins.length && <Empty>No plug-ins in this catalogue.</Empty>}
        </section>
      ))}
      {ask && (
        <Modal title={`${ask.e.installed ? 'Update' : 'Install'} ${ask.e.name} ${ask.e.version}?`} onClose={() => setAsk(null)} actions={<><button onClick={() => setAsk(null)}>Cancel</button><button class="primary" onClick={() => install(ask.src, ask.e)}>{ask.e.installed ? 'Update' : 'Install'}</button></>}>
          <p>{ask.e.description}</p>
          <p class="small">It asks to:</p>
          <PermissionList list={ask.e.permissions} />
          {ask.e.installed && ask.added.length > 0 && <p class="pl-error">This version asks for more than the one installed: {ask.added.join(', ')}.</p>}
          <p class="small muted">From {ask.src.name || ask.src.url}. The package's SHA-256 is checked against the catalogue before anything is installed.</p>
        </Modal>
      )}
      {edit && <SourcesModal sources={data ?? []} close={() => setEdit(false)} saved={() => { setEdit(false); setData(null); load(); }} />}
    </div>
  );
}

function SourcesModal(p: { sources: CatSource[]; close: () => void; saved: () => void }) {
  const [list, setList] = useState(p.sources.map((s) => ({ url: s.url, name: s.name })));
  const save = () => api('/api/plugins/catalogue/sources', { sources: list.filter((s) => s.url.trim()) }).then(p.saved).catch(errorToast);
  return (
    <Modal title="Catalogues" onClose={p.close} actions={<><button onClick={p.close}>Cancel</button><button class="primary" onClick={save}>Save</button></>}>
      <p class="small">A catalogue is a <code>catalogue.json</code> on a web server (https://…) or in a folder (its full path). <code>builtin:</code> is the examples that come with OpenExhibit.</p>
      {list.map((s, i) => (
        <div key={i} class="row" style={{ marginBottom: '6px' }}>
          <div style={{ width: '160px' }}><Text value={s.name} onChange={(name) => setList(list.map((x, k) => (k === i ? { ...x, name } : x)))} live placeholder="Name" /></div>
          <div class="grow"><Text value={s.url} onChange={(url) => setList(list.map((x, k) => (k === i ? { ...x, url: url.trim() } : x)))} live mono placeholder="https://…/catalogue.json" /></div>
          <button class="icon ghost danger" onClick={() => setList(list.filter((_, k) => k !== i))}>✕</button>
        </div>
      ))}
      <button class="small" onClick={() => setList([...list, { url: '', name: '' }])}>＋ Catalogue</button>
    </Modal>
  );
}
