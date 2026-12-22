// Publish: exhibit settings, plug-ins and external apps, problems check, the .oex package, running
// on this computer and sending to Runners on the network.

import { useEffect, useState } from 'preact/hooks';
import type { Plugin } from '../shared/model';
import { newId } from '../shared/model';
import { doc, update, project, dirty, save, saveAs, coreState, helloInfo, workspace, sceneId, selection } from './state';
import { checkExhibit, type Problem } from './check';
import { AssetPicker } from './inspector';
import { api, dialog, fmtBytes } from '../shared/api';
import { Field, Num, Select, Check, Text, Section, Empty, confirmBox, toast, errorToast } from '../ui/kit';
import { instSel } from './installation';

const LANGS: [string, string][] = [['en', 'English'], ['hi', 'हिन्दी Hindi'], ['kn', 'ಕನ್ನಡ Kannada'], ['ta', 'தமிழ் Tamil'], ['te', 'తెలుగు Telugu'], ['ml', 'മലയാളം Malayalam'], ['mr', 'मराठी Marathi'], ['bn', 'বাংলা Bengali'], ['gu', 'ગુજરાતી Gujarati'], ['pa', 'ਪੰਜਾਬੀ Punjabi'], ['or', 'ଓଡ଼ିଆ Odia'], ['as', 'অসমীয়া Assamese'], ['ur', 'اردو Urdu'], ['sa', 'संस्कृतम् Sanskrit'], ['ne', 'नेपाली Nepali'], ['fr', 'Français'], ['de', 'Deutsch'], ['es', 'Español'], ['ja', '日本語'], ['zh', '中文'], ['ar', 'العربية']];

export function PublishWorkspace() {
  return (
    <div class="scroll" style={{ height: '100%', padding: '16px' }}>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(420px, 1fr))', gap: '16px', maxWidth: '1400px', margin: '0 auto' }}>
        <div>
          <ExhibitSettings />
          <Plugins />
        </div>
        <div>
          <Problems />
          <Package />
          <RunHere />
          <Runners />
        </div>
      </div>
    </div>
  );
}

function ExhibitSettings() {
  const d = doc.value!;
  const set = (fn: (x: typeof d) => void, key: string) => update(fn, key);
  return (
    <div class="card" style={{ marginBottom: '16px' }}>
      <h3 style={{ marginTop: 0 }}>Exhibit</h3>
      <Field label="Title"><Text value={d.title} onChange={(title) => set((x) => void (x.title = title), 'title')} /></Field>
      <Field label="Content languages (the first is the default)">
        <div class="row" style={{ flexWrap: 'wrap', gap: '4px' }}>
          {d.languages.map((l, i) => (
            <span key={l} class="pill">{LANGS.find((x) => x[0] === l)?.[1] ?? l}
              {i > 0 && <button class="icon ghost" title="Make default" onClick={() => set((x) => { x.languages.splice(i, 1); x.languages.unshift(l); }, 'langs')}>★</button>}
              {d.languages.length > 1 && <button class="icon ghost" onClick={() => set((x) => void x.languages.splice(i, 1), 'langs')}>✕</button>}
            </span>
          ))}
          <select style={{ width: 'auto' }} value="" onChange={(e) => { const v = e.currentTarget.value; if (v && !d.languages.includes(v)) set((x) => void x.languages.push(v), 'langs'); }}>
            <option value="">＋ language…</option>
            {LANGS.filter(([k]) => !d.languages.includes(k)).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
        </div>
      </Field>
      <p class="hint">Texts get one entry per language (the “Aa” button next to text fields). A “Change language” action switches every screen.</p>
      <div class="grid2">
        <Field label="Start a new visit after (s idle, 0 = never)" hint="Resets variables, scenes and timelines when nobody has touched anything for this long"><Num value={d.settings.idleSeconds} min={0} step={10} onChange={(idleSeconds) => set((x) => void (x.settings.idleSeconds = idleSeconds), 'idle')} /></Field>
        <Field label="First timeline">
          <Select value={d.settings.autoplay} onChange={(autoplay) => set((x) => void (x.settings.autoplay = autoplay), 'autoplay')} options={[['', 'None'], ...d.timelines.map((t) => [t.id, t.name] as [string, string])]} />
        </Field>
      </div>
      <Check value={d.settings.hideCursor} onChange={(hideCursor) => set((x) => void (x.settings.hideCursor = hideCursor), 'cursor')} label="Hide the mouse pointer on exhibit displays" />
      <p class="hint">Exhibit id <code>{d.id}</code> · saved in <code>{project.value?.dir ?? '—'}</code></p>
    </div>
  );
}

function Plugins() {
  const d = doc.value!;
  const set = (i: number, patch: Partial<Plugin>) => update((x) => Object.assign(x.plugins[i], patch), `plugin-${i}-${Object.keys(patch).join()}`);
  const add = (kind: Plugin['kind']) => update((x) => void x.plugins.push({ id: newId('P'), name: kind === 'app' ? 'External app' : kind === 'web' ? 'Web interactive' : 'Plug-in layer', kind, asset: '', command: '', args: [], config: {} }));
  return (
    <div class="card">
      <h3 style={{ marginTop: 0 }}>Plug-ins and external apps</h3>
      <p class="hint" style={{ marginTop: 0 }}>Extend exhibits with your own code: plug-in layers (JavaScript modules that draw into a canvas, mapped and blended like any layer), local web interactives (PhET and other HTML5 simulations) and external applications (Godot, Unity or any program) started by actions and placed on a display.</p>
      {d.plugins.some((p) => p.kind === 'package') && (
        <p class="hint">Plug-in packages in this exhibit: {d.plugins.filter((p) => p.kind === 'package').map((p) => `${p.name} ${p.manifest?.version ?? ''}`.trim()).join(', ')} — managed in <a href="#" onClick={(e) => { e.preventDefault(); workspace.value = 'plugins'; }}>Plug-ins</a>.</p>
      )}
      {d.plugins.map((p, i) => p.kind === 'package' ? null : (
        <div key={p.id} class="card" style={{ marginBottom: '8px', background: 'var(--bg)' }}>
          <div class="row">
            <span class="pill">{p.kind === 'layer' ? 'layer' : p.kind === 'web' ? 'web' : 'app'}</span>
            <div class="grow"><Text value={p.name} onChange={(name) => set(i, { name })} /></div>
            <button class="icon ghost danger" onClick={async () => (await confirmBox(`Remove ${p.name}?`, '', 'Remove', true)) && update((x) => void x.plugins.splice(i, 1))}>✕</button>
          </div>
          {p.kind === 'layer' && <Field label="JavaScript module (.js)"><AssetPicker value={p.asset ?? ''} kind="code" onChange={(asset) => set(i, { asset })} /></Field>}
          {p.kind === 'web' && <Field label="HTML file or folder"><AssetPicker value={p.asset ?? ''} kind="web" onChange={(asset) => set(i, { asset })} /></Field>}
          {p.kind === 'app' && (
            <>
              <Field label="Program">
                <div class="row"><div class="grow"><Text value={p.command ?? ''} onChange={(command) => set(i, { command })} mono placeholder="/opt/exhibits/game.x86_64 or C:\\Exhibits\\game.exe" /></div>
                  <button onClick={async () => { const [f] = await dialog({ kind: 'open', title: 'Choose the program' }); if (f) set(i, { command: f }); }}>…</button></div>
              </Field>
              <Field label="Arguments (one per line)"><Text value={(p.args ?? []).join('\n')} onChange={(v) => set(i, { args: v.split('\n').map((x) => x.trim()).filter(Boolean) })} multiline mono /></Field>
              <p class="hint">Install the program at the same place on every computer that starts it (a path inside the exhibit folder also works). Start it with the action “Start an app” (on the main computer), or let an output show it (Installation → output → Shows: External app) so the computer of that output starts it on that display. <code>{'{port}'}</code> in the arguments becomes the OpenExhibit port; the app also gets OPENEXHIBIT_URL and OPENEXHIBIT_TOKEN for the HTTP API.</p>
            </>
          )}
          <details><summary class="small muted">Settings (JSON)</summary>
            <textarea rows={3} style={{ fontFamily: 'var(--mono)' }} value={JSON.stringify(p.config ?? {}, null, 1)} onChange={(e) => { try { set(i, { config: JSON.parse(e.currentTarget.value) }); } catch { toast('Not valid JSON', 'warn'); } }} />
          </details>
        </div>
      ))}
      <div class="row"><button class="small" onClick={() => add('layer')}>＋ Plug-in layer</button><button class="small" onClick={() => add('web')}>＋ Web interactive</button><button class="small" onClick={() => add('app')}>＋ External app</button></div>
    </div>
  );
}

function Problems() {
  const d = doc.value!;
  const list = checkExhibit(d);
  const order = { error: 0, warn: 1, info: 2 };
  list.sort((a, b) => order[a.level] - order[b.level]);
  const go = (p: Problem) => {
    if (p.scene) sceneId.value = p.scene;
    if (p.layer) selection.value = [p.layer];
    if (p.go === 'installation') instSel.value = null;
    if (p.go) workspace.value = p.go as any;
  };
  const errors = list.filter((p) => p.level === 'error').length;
  return (
    <div class="card" style={{ marginBottom: '16px' }}>
      <div class="row"><h3 class="grow" style={{ margin: 0 }}>Check</h3>
        <span class={`pill ${errors ? 'red' : list.length ? 'yellow' : 'green'}`}>{errors ? `${errors} to fix` : list.length ? `${list.length} notes` : 'All good'}</span></div>
      {!list.length && <p class="hint">No problems found.</p>}
      <div style={{ maxHeight: '260px', overflow: 'auto', marginTop: '6px' }}>
        {list.map((p, i) => (
          <div key={i} class="row small" style={{ padding: '3px 0', borderBottom: '1px solid var(--bg3)', cursor: p.go ? 'pointer' : 'default' }} onClick={() => go(p)}>
            <span style={{ color: p.level === 'error' ? 'var(--red)' : p.level === 'warn' ? 'var(--yellow)' : 'var(--muted)' }}>{p.level === 'error' ? '✗' : p.level === 'warn' ? '!' : 'i'}</span>
            <span class="grow">{p.text}</span><span class="muted">{p.where}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function Package() {
  const [last, setLast] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const exportIt = async () => {
    if (dirty.value && !(await save())) return;
    const d = doc.value!;
    const [out] = await dialog({ kind: 'save', title: 'Save the exhibit package', name: `${d.title.replace(/[^\w\- ]+/g, '').trim() || 'exhibit'}.oex`, filters: [{ name: 'OpenExhibit package', ext: ['oex'] }] });
    if (!out) return;
    setBusy(true);
    try {
      setLast(await api('/api/project/export', { doc: d, out }));
      toast('Package saved', 'ok');
    } catch (e) {
      errorToast(e);
    }
    setBusy(false);
  };
  return (
    <div class="card" style={{ marginBottom: '16px' }}>
      <h3 style={{ marginTop: 0 }}>Package</h3>
      <p class="hint" style={{ marginTop: 0 }}>One <code>.oex</code> file with everything the exhibit needs (checked with SHA-256). Copy it to a USB stick and open it with the Runner, or send it over the network below. On-site calibration on each Runner is kept when you send a new version.</p>
      <div class="row">
        <button class="primary" disabled={busy} onClick={exportIt}>{busy ? 'Packing…' : 'Save package…'}</button>
        {project.value?.readOnly && <button onClick={() => saveAs()}>Save as…</button>}
      </div>
      {last && <p class="hint">✓ {last.path} · {fmtBytes(last.bytes ?? 0)} · {last.files ?? '?'} files</p>}
    </div>
  );
}

function RunHere() {
  const displays = helloInfo.value.displays;
  const launch = async (kiosk: boolean) => {
    if (dirty.value && !(await save())) return;
    try {
      await api('/api/runner/launch', { kiosk });
      toast(kiosk ? 'The Runner opens full screen. Press F10 there for the operator panel.' : 'The Runner opens.', 'ok', 6000);
    } catch (e) {
      errorToast(e);
    }
  };
  return (
    <div class="card" style={{ marginBottom: '16px' }}>
      <h3 style={{ marginTop: 0 }}>Run on this computer</h3>
      <div class="row" style={{ flexWrap: 'wrap' }}>
        {helloInfo.value.desktop && <button class={displays ? 'primary' : ''} onClick={() => api('/api/windows/show', { on: !displays }).catch(errorToast)}>{displays ? '■ Close the displays' : '🖵 Show on this computer’s displays'}</button>}
        {helloInfo.value.desktop && <button onClick={() => launch(false)}>Start the Runner</button>}
        {helloInfo.value.desktop && <button onClick={() => launch(true)}>Start the Runner (kiosk)</button>}
      </div>
      <p class="hint">“Show on displays” opens this computer’s outputs full screen from Studio and follows your edits live (with Try it). The Runner plays the saved exhibit as visitors will see it.</p>
    </div>
  );
}

function Runners() {
  const cluster = coreState.value.cluster ?? {};
  const [status, setStatus] = useState<any>(cluster);
  const [code, setCode] = useState('');
  const [addr, setAddr] = useState('');
  const [sending, setSending] = useState('');
  const refresh = () => api('/api/cluster').then(setStatus).catch(() => {});
  useEffect(() => { refresh(); const t = setInterval(refresh, 3000); return () => clearInterval(t); }, []);
  const peers: any[] = (status.peers ?? []).filter((p: any) => p.mode !== 'studio');
  const pair = async (url: string) => {
    if (!/^\d{6}$/.test(code.trim())) return toast('Type the 6-digit code shown on the Runner (Home → Network → Pair)', 'warn');
    try {
      await api('/api/cluster/join', { url, code: code.trim() });
      toast('Paired: Studio can now send exhibits to the installation', 'ok');
      setCode('');
      refresh();
    } catch (e) {
      errorToast(e);
    }
  };
  const send = async (url: string) => {
    if (dirty.value && !(await save())) return;
    setSending(url);
    try {
      const r = await api('/api/cluster/send', { url, doc: doc.value });
      toast(`Sent: ${r.title ?? 'exhibit'} is playing on the Runner`, 'ok');
    } catch (e) {
      errorToast(e);
    }
    setSending('');
  };
  return (
    <div class="card">
      <h3 style={{ marginTop: 0 }}>Send to Runners on the network</h3>
      <p class="hint" style={{ marginTop: 0 }}>Send to the main computer of an installation: it shares the exhibit with the others. First pair Studio once with the code the Runner shows (Runner home → Network → “Pair a computer or Studio”).</p>
      <span class={`pill ${status.paired ? 'green' : ''}`}>{status.paired ? 'Paired with an installation' : 'Not paired yet'}</span>
      <div class="list" style={{ marginTop: '8px' }}>
        {peers.map((p) => (
          <div key={p.machine} class="item" style={{ alignItems: 'start' }}>
            <div class="grow">
              <div><b>{p.name || p.machine}</b> <span class="muted small">{p.node} · {p.url}</span> {p.leader && <span class="pill blue">main</span>}</div>
              <div class="small muted">{p.title ? `Playing “${p.title}”` : 'Nothing playing'}{p.exhibit === doc.value?.id ? ' · this exhibit' : ''}</div>
            </div>
            {!status.paired && <button class="small" onClick={() => pair(p.url)}>Pair</button>}
            {status.paired && <button class="small primary" disabled={!!sending} onClick={() => send(p.url)}>{sending === p.url ? 'Sending…' : 'Send'}</button>}
          </div>
        ))}
      </div>
      {!peers.length && <Empty>No Runner found yet. Runners on the same network appear here by themselves; or type an address below.</Empty>}
      <div class="grid2" style={{ marginTop: '8px' }}>
        <Field label="Pairing code"><Text value={code} onChange={setCode} live placeholder="123456" mono /></Field>
        <Field label="Address (if not listed)"><Text value={addr} onChange={setAddr} live placeholder="192.168.1.20:8790" mono /></Field>
      </div>
      {addr && <div class="row"><button class="small" onClick={() => pair(addr.startsWith('http') ? addr : `http://${addr}`)}>Pair with {addr}</button>{status.paired && <button class="small primary" onClick={() => send(addr.startsWith('http') ? addr : `http://${addr}`)}>Send to {addr}</button>}</div>}
    </div>
  );
}
