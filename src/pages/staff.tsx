// The staff page: museum staff sign in on a phone or tablet with their name and PIN and see what is on
// and off, switch things on and off, report issues with photos, count visitors, fill in visitor forms
// and run the lights — as far as their account allows (hub/staff.rs). A tablet on a wall signed in as a
// lighting panel shows only the lights.

import { render } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import '../styles/staff.css';
import { FormFill } from '../hub/form';
import type { Issue, IssueFile, Role, Tracker } from '../hub/types';

interface Me { id: string; name: string; role: Role; groups: string[] }
interface Comp {
  id: string; name: string; group: string; kind: string; online: boolean | null; power?: string; exhibit?: string; error?: string;
  problems: any[]; lampHours?: number; displays?: boolean; at?: number; maintenance: string; log?: { at: number; text: string; by?: string }[];
}
interface State {
  me: Me; may: { see: boolean; act: boolean; count: boolean; lights: boolean; maintain: boolean; report: boolean };
  components: Comp[]; issues: Issue[]; counters: { id: string; name: string; today: number }[]; trackers: Tracker[];
  lighting: { presets: { id: string; name: string; color: string }[]; faders: { id: string; name: string; value: number; mode: string }[]; active: string } | null;
}

const KEY = 'oex-staff-token';
const MAINT: [string, string][] = [['working', 'Working'], ['attention', 'Needs attention'], ['broken', 'Not working'], ['off', 'Off for maintenance']];
const ICON: Record<string, string> = { runner: '🖥', projector: '📽', serial: '📽', pc: '💻', device: '🔌' };

let token = (() => { try { return localStorage.getItem(KEY) ?? ''; } catch { return ''; } })();
const keep = (t: string) => { token = t; try { if (t) localStorage.setItem(KEY, t); else localStorage.removeItem(KEY); } catch { /* private browsing: kept for this visit only */ } };

class SignedOut extends Error {}

async function call<T = any>(path: string, body?: unknown, init: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = { 'x-oex-staff': token, ...(init.headers as any) };
  if (body !== undefined && !(body instanceof Blob)) headers['content-type'] = 'application/json';
  const r = await fetch(path, { method: body === undefined ? 'GET' : 'POST', ...init, headers, body: body === undefined ? undefined : body instanceof Blob ? body : JSON.stringify(body) });
  if (r.status === 401) throw new SignedOut((await r.json().catch(() => ({}))).error || 'sign in again');
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || r.statusText);
  return data as T;
}

const ago = (ms?: number) => { if (!ms) return ''; const s = Math.round((Date.now() - ms) / 1000); return s < 60 ? 'just now' : s < 3600 ? `${Math.round(s / 60)} min ago` : s < 86400 ? `${Math.round(s / 3600)} h ago` : new Date(ms).toLocaleDateString(); };

function line(c: Comp): string {
  if (c.online === null || c.online === undefined) return 'checking…';
  if (!c.online) return c.error ? `offline · ${c.error}` : 'offline';
  if (c.kind === 'runner') return c.error || `${c.exhibit || 'no exhibit'}${c.displays === false ? ' · displays closed' : ''}`;
  if (c.kind === 'projector') return `${c.power ?? '?'}${c.lampHours != null ? ` · lamp ${c.lampHours} h` : ''}${c.problems?.length ? ` · ${c.problems.join(', ')}` : ''}`;
  if (c.kind === 'serial') return 'cabled (does not report back)';
  return 'reachable';
}

function state(c: Comp): string {
  if (c.online === null || c.online === undefined) return 'wait';
  if (!c.online) return 'off';
  const bad = (c.problems ?? []).some((x: any) => c.kind !== 'runner' || x.level === 'error') || !!c.error;
  if (bad) return 'warn';
  return c.kind === 'projector' && c.power !== 'on' ? 'idle' : 'ok';
}

// ---------------------------------------------------------------- the page

function App() {
  const [s, setS] = useState<State | null>(null);
  const [out, setOut] = useState(!token);
  const [msg, setMsg] = useState('');
  const [tab, setTab] = useState<'status' | 'issues' | 'visitors' | 'lights'>('status');
  const [toast, setToast] = useState<{ text: string; bad?: boolean } | null>(null);
  const [ask, setAsk] = useState<{ text: string; yes: () => void } | null>(null);
  const [reportFor, setReportFor] = useState<string | null>(null);
  const timer = useRef<any>(null);
  const say = (text: string, bad = false) => { setToast({ text, bad }); clearTimeout(timer.current); timer.current = setTimeout(() => setToast(null), bad ? 5000 : 2200); };
  const load = async () => {
    try {
      const n = await call<State>('/api/staff/state');
      setS(n);
      setOut(false);
      if (!n.may.see && n.may.lights) setTab('lights');
    } catch (e) {
      if (e instanceof SignedOut) { keep(''); setOut(true); setS(null); setMsg(e.message === 'sign in again' ? '' : e.message); }
    }
  };
  useEffect(() => {
    if (out) return;
    load();
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, [out]);
  /** Runs a call, says how it went and loads again. */
  const run = async (f: () => Promise<any>, done?: string) => {
    try {
      const r = await f();
      if (r?.errors?.length) say(r.errors.join(' · '), true);
      else if (done) say(done);
      load();
      return r;
    } catch (e: any) {
      if (e instanceof SignedOut) { keep(''); setOut(true); } else say(e.message ?? String(e), true);
    }
  };
  const sure = (text: string, yes: () => void) => setAsk({ text, yes });

  if (out) return <SignIn msg={msg} onIn={() => { setMsg(''); setOut(false); }} />;
  if (!s) return <div class="msg">Loading…</div>;
  const tabs = ([['status', 'Status', s.may.see], ['issues', 'Issues', s.may.see], ['visitors', 'Visitors', s.may.count], ['lights', 'Lights', s.may.lights]] as [typeof tab, string, boolean][]).filter((t) => t[2]);
  const openIssues = s.issues.filter((i) => i.status !== 'done').length;
  const panel = s.me.role === 'lights';
  return (
    <div class={`staff${panel ? ' panel' : ''}`}>
      <header>
        <b class="grow">{panel ? 'Lights' : 'Museum'}</b>
        <span class="muted small">{s.me.name}</span>
        <button class="ghost small" onClick={() => sure('Sign out?', async () => { await call('/api/staff/logout', {}).catch(() => {}); keep(''); setOut(true); setS(null); })}>Sign out</button>
      </header>
      <main>
        {tab === 'status' && s.may.see && <Status s={s} run={run} sure={sure} report={(id) => { setReportFor(id); setTab('issues'); }} />}
        {tab === 'issues' && s.may.see && <Issues s={s} run={run} start={reportFor} started={() => setReportFor(null)} />}
        {tab === 'visitors' && s.may.count && <Visitors s={s} run={run} />}
        {tab === 'lights' && s.may.lights && <Lights s={s} run={run} sure={sure} />}
      </main>
      {tabs.length > 1 && (
        <nav>{tabs.map(([k, label]) => <button key={k} class={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{label}{k === 'issues' && openIssues ? <span class="badge">{openIssues}</span> : null}</button>)}</nav>
      )}
      {toast && <div class={`toast${toast.bad ? ' bad' : ''}`} role="status">{toast.text}</div>}
      {ask && (
        <div class="sheet-bg" onClick={() => setAsk(null)}>
          <div class="sheet" onClick={(e) => e.stopPropagation()}>
            <p>{ask.text}</p>
            <div class="row"><button class="grow" onClick={() => setAsk(null)}>Cancel</button><button class="grow primary" onClick={() => { const y = ask.yes; setAsk(null); y(); }}>Yes</button></div>
          </div>
        </div>
      )}
    </div>
  );
}

function SignIn(p: { msg: string; onIn: () => void }) {
  const [name, setName] = useState(() => { try { return localStorage.getItem('oex-staff-name') ?? ''; } catch { return ''; } });
  const [pin, setPin] = useState('');
  const [err, setErr] = useState(p.msg);
  const [busy, setBusy] = useState(false);
  const go = async (e: Event) => {
    e.preventDefault();
    setBusy(true);
    setErr('');
    try {
      const r = await fetch('/api/staff/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, pin }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || r.statusText);
      keep(d.token);
      try { localStorage.setItem('oex-staff-name', name); } catch { /* not kept */ }
      p.onIn();
    } catch (e: any) {
      setErr(e.message);
      setPin('');
    } finally {
      setBusy(false);
    }
  };
  return (
    <form class="signin" onSubmit={go}>
      <h1>Museum staff</h1>
      <label>Name<input value={name} onInput={(e) => setName(e.currentTarget.value)} autocomplete="username" autoCapitalize="words" /></label>
      <label>PIN<input type="password" value={pin} onInput={(e) => setPin(e.currentTarget.value)} autocomplete="current-password" /></label>
      {err && <div class="err">{err}</div>}
      <button class="primary" disabled={busy || !name.trim() || pin.length < 4}>{busy ? 'Signing in…' : 'Sign in'}</button>
      <p class="muted small">Ask whoever runs the museum hub for an account.</p>
    </form>
  );
}

// ---------------------------------------------------------------- status

type Run = (f: () => Promise<any>, done?: string) => Promise<any>;

function Status(p: { s: State; run: Run; sure: (t: string, y: () => void) => void; report: (id: string) => void }) {
  const { s } = p;
  const [open, setOpen] = useState('');
  const groups = new Map<string, Comp[]>();
  for (const c of s.components) groups.set(c.group, [...(groups.get(c.group) ?? []), c]);
  const act = (target: string, action: string, label: string) => p.run(() => call('/api/staff/act', { target, action }), `${label}: done`);
  if (!s.components.length) return <div class="msg">Nothing to show yet.</div>;
  return (
    <div class="list">
      {[...groups.entries()].map(([g, list]) => (
        <section key={g}>
          <div class="ghead">
            <h2 class="grow">{g}</h2>
            <span class="muted small">{list.filter((c) => c.online).length}/{list.length} on</span>
            {s.may.act && <>
              <button class="small" onClick={() => p.sure(`Switch on everything in ${g}?`, () => act(`group:${g}`, 'on', `${g} on`))}>On</button>
              <button class="small" onClick={() => p.sure(`Switch off ${g}? (Projectors off; computers stay on.)`, () => act(`group:${g}`, 'off', `${g} off`))}>Off</button>
            </>}
          </div>
          {list.map((c) => (
            <div key={c.id} class={`card ${state(c)}${open === c.id ? ' open' : ''}`}>
              <button class="card-head" onClick={() => setOpen(open === c.id ? '' : c.id)}>
                <span class={`dot ${state(c)}`} /><span class="ic">{ICON[c.kind] ?? '•'}</span>
                <span class="grow"><b>{c.name}</b><span class="muted small block">{line(c)}</span></span>
                {c.maintenance !== 'working' && <span class="pill warn">{MAINT.find((m) => m[0] === c.maintenance)?.[1]}</span>}
              </button>
              {open === c.id && <Detail c={c} s={s} act={act} run={p.run} sure={p.sure} report={() => p.report(c.id)} />}
            </div>
          ))}
        </section>
      ))}
    </div>
  );
}

function Detail(p: { c: Comp; s: State; act: (t: string, a: string, l: string) => void; run: Run; sure: (t: string, y: () => void) => void; report: () => void }) {
  const { c, s } = p;
  const [note, setNote] = useState('');
  const b = (action: string, label: string, ask = '') => <button key={action} onClick={() => (ask ? p.sure(ask, () => p.act(c.id, action, label)) : p.act(c.id, action, label))}>{label}</button>;
  return (
    <div class="detail">
      {c.kind === 'runner' && c.problems?.length > 0 && <div class="small muted">{c.problems.slice(0, 3).map((x: any, k: number) => <div key={k}>⚠ {x.text ?? String(x)}</div>)}</div>}
      {s.may.act && (
        <div class="btns">
          {(c.kind === 'projector' || c.kind === 'serial') && <>{b('on', 'Switch on')}{b('off', 'Switch off', `Switch ${c.name} off?`)}{b('mute', 'Blank')}{b('unmute', 'Show')}</>}
          {c.kind === 'runner' && <>{b('restart', 'Restart exhibit', `Restart the exhibit on ${c.name}?`)}{b('displays-on', 'Open displays')}{b('displays-off', 'Close displays')}{b('on', 'Wake')}</>}
          {(c.kind === 'pc' || c.kind === 'device') && b('wake', 'Wake')}
        </div>
      )}
      {s.may.report && <button class="wide" onClick={p.report}>Report an issue with {c.name}</button>}
      {s.may.maintain && (
        <div class="maint">
          <div class="chips">{MAINT.map(([k, label]) => <button key={k} class={`chip${c.maintenance === k ? ' on' : ''}`} onClick={() => p.run(() => call('/api/staff/maintenance', { component: c.id, status: k }), `${c.name}: ${label.toLowerCase()}`)}>{label}</button>)}</div>
          <div class="row"><input class="grow" value={note} placeholder="Add a maintenance note" onInput={(e) => setNote(e.currentTarget.value)} /><button disabled={!note.trim()} onClick={() => { p.run(() => call('/api/staff/maintenance', { component: c.id, note }), 'Note added'); setNote(''); }}>Add</button></div>
          <div class="log">{[...(c.log ?? [])].reverse().map((e, k) => <div key={k} class="small"><span class="muted">{ago(e.at)}{e.by ? ` · ${e.by}` : ''}</span> {e.text}</div>)}</div>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- issues

/** A photo of an issue, fetched with the sign-in (pictures cannot carry it in their address). */
function Photo(p: { issue: string; f: IssueFile }) {
  const [src, setSrc] = useState('');
  useEffect(() => {
    let url = '';
    let gone = false;
    fetch(`/api/staff/issues/${p.issue}/files/${encodeURIComponent(p.f.name)}`, { headers: { 'x-oex-staff': token } })
      .then((r) => (r.ok ? r.blob() : null))
      .then((b) => { if (b && !gone) { url = URL.createObjectURL(b); setSrc(url); } })
      .catch(() => {});
    return () => { gone = true; if (url) URL.revokeObjectURL(url); };
  }, [p.issue, p.f.name]);
  if (!/\.(png|jpe?g|gif|webp|avif|bmp)$/i.test(p.f.name)) return <span class="file">📄 {p.f.name}</span>;
  return src ? <a href={src} target="_blank" rel="noreferrer"><img class="photo" src={src} alt={p.f.name} /></a> : <span class="photo wait" />;
}

async function sendPhotos(issue: string, files: File[]) {
  for (const f of files) await call(`/api/staff/issues/${issue}/files`, f, { headers: { 'x-file-name': encodeURIComponent(f.name), 'content-type': 'application/octet-stream' } });
}

/** Issues; `start`: a component to report an issue about straight away (from its card). */
function Issues(p: { s: State; run: Run; start: string | null; started: () => void }) {
  const { s } = p;
  const [form, setForm] = useState<{ title: string; details: string; priority: string; components: string[]; photos: File[] } | null>(
    () => (p.start ? { title: '', details: '', priority: 'normal', components: [p.start], photos: [] } : null),
  );
  const [open, setOpen] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (p.start) p.started(); }, []);
  const name = (id: string) => s.components.find((c) => c.id === id)?.name ?? '';
  const submit = async () => {
    if (!form) return;
    setBusy(true);
    const r = await p.run(async () => {
      const r = await call('/api/staff/issues', { title: form.title, details: form.details, priority: form.priority, components: form.components });
      if (form.photos.length) await sendPhotos(r.id, form.photos);
      return r;
    }, 'Issue reported: thank you');
    setBusy(false);
    if (r) setForm(null);
  };
  if (form) return (
    <div class="list form">
      <h2>Report an issue</h2>
      <label>What is wrong<input value={form.title} onInput={(e) => setForm({ ...form, title: e.currentTarget.value })} placeholder="Projector flickers, button stuck…" /></label>
      <label>Details<textarea rows={3} value={form.details} onInput={(e) => setForm({ ...form, details: e.currentTarget.value })} /></label>
      <div class="lbl">How urgent</div>
      <div class="chips">{([['low', 'Can wait'], ['normal', 'Soon'], ['high', 'Now']] as [string, string][]).map(([k, l]) => <button key={k} class={`chip${form.priority === k ? ' on' : ''}`} onClick={() => setForm({ ...form, priority: k })}>{l}</button>)}</div>
      <div class="lbl">Where</div>
      <div class="chips">{s.components.map((c) => <button key={c.id} class={`chip${form.components.includes(c.id) ? ' on' : ''}`} onClick={() => setForm({ ...form, components: form.components.includes(c.id) ? form.components.filter((x) => x !== c.id) : [...form.components, c.id] })}>{c.name}</button>)}</div>
      <div class="lbl">Photos</div>
      <div class="row wrap">
        {form.photos.map((f, k) => <span key={k} class="chip on" onClick={() => setForm({ ...form, photos: form.photos.filter((_, i) => i !== k) })}>📷 {f.name} ✕</span>)}
        <label class="button">＋ Photo<input type="file" accept="image/*" capture="environment" multiple hidden onChange={(e) => { const fl = e.currentTarget.files; if (fl) setForm({ ...form, photos: [...form.photos, ...Array.from(fl)] }); e.currentTarget.value = ''; }} /></label>
      </div>
      <div class="row"><button class="grow" onClick={() => setForm(null)}>Cancel</button><button class="grow primary" disabled={busy || !form.title.trim()} onClick={submit}>{busy ? 'Sending…' : 'Send'}</button></div>
    </div>
  );
  const list = [...s.issues].sort((a, b) => (a.status === 'done' ? 1 : 0) - (b.status === 'done' ? 1 : 0) || (b.updated ?? 0) - (a.updated ?? 0));
  return (
    <div class="list">
      {s.may.report && <button class="wide primary" onClick={() => setForm({ title: '', details: '', priority: 'normal', components: [], photos: [] })}>＋ Report an issue</button>}
      {!list.length && <div class="msg">No open issues.</div>}
      {list.map((i) => (
        <div key={i.id} class={`card issue ${i.priority} ${i.status}${open === i.id ? ' open' : ''}`}>
          <button class="card-head" onClick={() => { setOpen(open === i.id ? '' : i.id); setNote(''); }}>
            <span class="grow"><b>{i.title}</b><span class="muted small block">{i.components.map(name).filter(Boolean).join(', ') || 'Museum'} · {ago(i.updated)}{i.files?.length ? ` · 📷 ${i.files.length}` : ''}</span></span>
            <span class={`pill ${i.status}`}>{i.status === 'working' ? 'being fixed' : i.status === 'done' ? 'fixed' : 'open'}</span>
          </button>
          {open === i.id && (
            <div class="detail">
              {i.details && <p>{i.details}</p>}
              <div class="muted small">{i.priority} priority{i.by ? ` · reported by ${i.by}` : ''}</div>
              {(i.files?.length ?? 0) > 0 && <div class="photos">{i.files!.map((f) => <Photo key={f.name} issue={i.id} f={f} />)}</div>}
              {s.may.maintain && <div class="chips">{([['open', 'Open'], ['working', 'Being fixed'], ['done', 'Fixed']] as [string, string][]).map(([k, l]) => <button key={k} class={`chip${i.status === k ? ' on' : ''}`} onClick={() => p.run(() => call('/api/staff/issues', { ...i, status: k }), `Marked ${l.toLowerCase()}`)}>{l}</button>)}</div>}
              <div class="log">{(i.notes ?? []).map((n, k) => <div key={k} class="small"><span class="muted">{ago(n.at)}{n.by ? ` · ${n.by}` : ''}</span> {n.text}</div>)}</div>
              <div class="row">
                <input class="grow" value={note} placeholder="Add a note" onInput={(e) => setNote(e.currentTarget.value)} />
                <button disabled={!note.trim()} onClick={() => { p.run(() => call('/api/staff/issues', { id: i.id, note }), 'Note added'); setNote(''); }}>Add</button>
              </div>
              <label class="button">＋ Photo<input type="file" accept="image/*" capture="environment" multiple hidden onChange={(e) => { const fl = e.currentTarget.files; if (fl?.length) p.run(() => sendPhotos(i.id, Array.from(fl)), 'Photo added'); e.currentTarget.value = ''; }} /></label>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- visitors

function Visitors(p: { s: State; run: Run }) {
  const { s } = p;
  const [form, setForm] = useState('');
  const t = s.trackers.find((x) => x.id === form);
  if (t) return (
    <div class="list form">
      <div class="row"><button class="ghost" onClick={() => setForm('')}>‹ Back</button><h2 class="grow">{t.name}</h2></div>
      <FormFill key={t.id} tracker={t} onSave={(values) => call('/api/staff/entries', { tracker: t.id, values }).then(() => p.run(async () => null, 'Saved: thank you'))} />
    </div>
  );
  return (
    <div class="list">
      {s.counters.map((c) => (
        <div key={c.id} class="counter">
          <div class="row"><b class="grow">{c.name}</b><span class="n">{c.today}</span></div>
          <div class="row">
            <button class="grow big primary" onClick={() => p.run(() => call('/api/staff/count', { counter: c.id, n: 1 }))}>＋1</button>
            <button class="big" onClick={() => p.run(() => call('/api/staff/count', { counter: c.id, n: 5 }))}>＋5</button>
            <button class="ghost" onClick={() => p.run(() => call('/api/staff/count', { counter: c.id, n: -1 }), 'One taken off')}>−1</button>
          </div>
        </div>
      ))}
      {s.trackers.length > 0 && <h2>Forms</h2>}
      {s.trackers.map((x) => <button key={x.id} class="wide" onClick={() => setForm(x.id)}>{x.name} ›</button>)}
      {!s.counters.length && !s.trackers.length && <div class="msg">No counters or forms yet.</div>}
    </div>
  );
}

// ---------------------------------------------------------------- lights

function Lights(p: { s: State; run: Run; sure: (t: string, y: () => void) => void }) {
  const l = p.s.lighting;
  const [vals, setVals] = useState<Record<string, number>>({});
  const pending = useRef<Record<string, any>>({});
  if (!l) return null;
  const move = (id: string, v: number) => {
    setVals({ ...vals, [id]: v });
    clearTimeout(pending.current[id]);
    pending.current[id] = setTimeout(() => { call('/api/staff/light', { fader: id, value: v }).catch(() => {}); }, 80);
  };
  return (
    <div class="list lights">
      <div class="looks">
        {l.presets.map((x) => (
          <button key={x.id} class={`look${l.active === x.id ? ' on' : ''}`} style={{ '--look': x.color || '#1f6feb' } as any} onClick={() => p.run(() => call('/api/staff/light', { preset: x.id }), x.name)}>{x.name}</button>
        ))}
      </div>
      {!l.presets.length && <div class="msg">No looks yet.</div>}
      {l.faders.map((f) => {
        const v = vals[f.id] ?? f.value;
        return (
          <label key={f.id} class="fader">
            <span class="row"><b class="grow">{f.name}</b><span class="mono">{Math.round(v * 100)} %</span></span>
            <input type="range" min={0} max={100} value={Math.round(v * 100)} onInput={(e) => move(f.id, Number(e.currentTarget.value) / 100)} />
          </label>
        );
      })}
      <button class="wide danger" onClick={() => p.sure('Switch all the lights off?', () => p.run(() => call('/api/staff/light', { off: true }), 'All off'))}>All off</button>
    </div>
  );
}

render(<App />, document.getElementById('app')!);
