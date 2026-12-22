// Museum hub: every exhibit computer, projector and other device of the museum at a glance —
// online or not, what it shows, lamp hours and faults — with power and restarts, a weekly
// schedule and closed days, maintenance notes, issues with photos, visitor counts and forms, the
// museum's lights, figures (Analytics) and staff accounts for the staff page on phones and
// tablets. It runs on this computer for the whole museum and needs no open exhibit.

import '../styles/hub.css';
import { useEffect, useMemo, useState } from 'preact/hooks';
import { api } from '../shared/api';
import { live } from './state';
import { Field, Num, Select, Text, Empty, Modal, Tabs, confirmBox, errorToast, toast } from '../ui/kit';
import type { Comp, Entry, HubData, Kind } from '../hub/types';
import { Issues } from './hub-issues';
import { Visitors } from './hub-visitors';
import { LightingTab } from './hub-lighting';
import { Analytics } from './hub-analytics';
import { Staff } from './hub-staff';

export const KINDS: [Kind, string][] = [['runner', 'Exhibit computer (OpenExhibit Runner)'], ['projector', 'Projector (PJLink, network)'], ['serial', 'Projector (serial cable)'], ['pc', 'Other computer'], ['device', 'Other device']];
export const ICON: Record<Kind, string> = { runner: '🖥', projector: '📽', serial: '📽', pc: '💻', device: '🔌' };
const MAINT: [string, string][] = [['working', 'Working'], ['attention', 'Needs attention'], ['broken', 'Not working'], ['off', 'Off for maintenance']];
const ACTIONS: [string, string][] = [['on', 'Switch on (wake, projectors on)'], ['off', 'Switch off (projectors off)'], ['wake', 'Wake (network)'], ['restart', 'Restart the exhibit'], ['displays-on', 'Open the displays'], ['displays-off', 'Close the displays'], ['shutdown', 'Shut the computer down'], ['reboot', 'Restart the computer']];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export const ago = (ms?: number) => { if (!ms) return ''; const s = Math.round((Date.now() - ms) / 1000); return s < 60 ? `${s} s ago` : s < 3600 ? `${Math.round(s / 60)} min ago` : s < 86400 ? `${Math.round(s / 3600)} h ago` : new Date(ms).toLocaleDateString(); };

export function HubWorkspace() {
  const [d, setD] = useState<HubData | null>(null);
  const [tab, setTab] = useState<'overview' | 'schedule' | 'issues' | 'visitors' | 'lighting' | 'analytics' | 'staff' | 'components'>('overview');
  const reload = () => api('/api/hub').then(setD).catch(errorToast);
  useEffect(() => {
    reload();
    // Staff change things from their phones too: look again now and then.
    const t = setInterval(reload, 10000);
    const off = live.on('hub', (m) => setD((x) => (x ? { ...x, status: m.status } : x)));
    return () => { clearInterval(t); off(); };
  }, []);
  useEffect(() => { reload(); }, [tab]);
  if (!d) return <div class="empty">Loading…</div>;
  const online = d.components.filter((c) => d.status[c.id]?.online).length;
  const open = d.issues.filter((i) => i.status !== 'done').length;
  return (
    <div class="hub">
      <div class="hub-top">
        <Tabs value={tab} onChange={setTab} tabs={[['overview', 'Overview'], ['schedule', 'Schedule'], ['issues', `Issues${open ? ` (${open})` : ''}`], ['visitors', 'Visitors'], ['lighting', 'Lighting'], ['analytics', 'Analytics'], ['staff', 'Staff'], ['components', 'Components']]} />
        <span class="spacer" />
        <span class="small muted">{online} of {d.components.length} online</span>
      </div>
      <div class="hub-body">
        {tab === 'overview' && <Overview d={d} reload={reload} />}
        {tab === 'schedule' && <Schedule d={d} reload={reload} />}
        {tab === 'issues' && <Issues d={d} reload={reload} />}
        {tab === 'visitors' && <Visitors d={d} reload={reload} />}
        {tab === 'lighting' && <LightingTab d={d} reload={reload} />}
        {tab === 'analytics' && <Analytics d={d} />}
        {tab === 'staff' && <Staff d={d} reload={reload} />}
        {tab === 'components' && <Components d={d} reload={reload} />}
      </div>
    </div>
  );
}

export async function act(target: string, action: string, label = '') {
  try {
    const r = await api('/api/hub/act', { target, action });
    if (r.errors.length) r.errors.forEach((e: string) => toast(e, 'warn', 6000));
    else toast(`${label || action}: done`, 'ok');
  } catch (e) { errorToast(e); }
}

// ---------------------------------------------------------------- overview

function Overview(p: { d: HubData; reload: () => void }) {
  const { d } = p;
  const [sel, setSel] = useState('');
  const groups = useMemo(() => {
    const m = new Map<string, Comp[]>();
    for (const c of d.components) m.set(c.group || 'Museum', [...(m.get(c.group || 'Museum') ?? []), c]);
    return [...m.entries()];
  }, [d.components]);
  const c = d.components.find((x) => x.id === sel);
  if (!d.components.length) return (
    <div class="hub-empty"><Empty>Add the museum's exhibit computers, projectors and other devices (Components) to see and run them from here. {!d.key && 'Exhibit computers answer once this computer is paired with them (same installation key).'}</Empty></div>
  );
  return (
    <div class="hub-split">
      <div class="scroll" style={{ padding: '12px', minHeight: 0 }}>
        <div class="row" style={{ marginBottom: '10px' }}>
          <button class="primary" onClick={async () => { if (await confirmBox('Switch everything on?', 'Wakes computers and switches projectors on.', 'Switch on')) act('all', 'on', 'Everything on'); }}>⏻ All on</button>
          <button onClick={async () => { if (await confirmBox('Switch everything off?', 'Projectors off; exhibit computers stay on (shut them down one by one or by schedule).', 'Switch off', true)) act('all', 'off', 'Everything off'); }}>All off</button>
        </div>
        {groups.map(([g, list]) => (
          <section key={g} class="hub-group">
            <div class="row"><h3 class="grow">{g}</h3>
              <button class="small ghost" onClick={() => act(`group:${g}`, 'on', `${g} on`)}>on</button>
              <button class="small ghost" onClick={() => act(`group:${g}`, 'off', `${g} off`)}>off</button>
            </div>
            <div class="hub-cards">
              {list.map((x) => <Card key={x.id} c={x} st={d.status[x.id]} m={d.maintenance[x.id]?.status} issues={d.issues.filter((i) => i.status !== 'done' && i.components.includes(x.id)).length} on={x.id === sel} onClick={() => setSel(x.id)} />)}
            </div>
          </section>
        ))}
      </div>
      <aside class="hub-side scroll">{c ? <Detail key={c.id} c={c} d={d} reload={p.reload} /> : <Empty>Select something to see its details, notes and controls.</Empty>}</aside>
    </div>
  );
}

function statusLine(c: Comp, st: any): string {
  if (!st) return 'checking…';
  if (!st.online) return st.error ? `offline · ${st.error}` : 'offline';
  if (c.kind === 'runner') return st.error ? st.error : `${st.exhibit || 'no exhibit'} · up ${Math.round((st.uptime ?? 0) / 3600)} h${st.displays === false ? ' · displays closed' : ''}`;
  if (c.kind === 'projector') return `${st.power ?? '?'}${st.lampHours != null ? ` · lamp ${st.lampHours} h` : ''}${st.problems?.length ? ` · ${st.problems.join(', ')}` : ''}`;
  if (c.kind === 'serial') return c.via ? 'its computer answers (serial projectors do not report back)' : 'serial port present (serial projectors do not report back)';
  return 'reachable';
}

function Card(p: { c: Comp; st: any; m?: string; issues: number; on: boolean; onClick: () => void }) {
  const { c, st } = p;
  // A Runner's recent warnings (no MIDI here, say) are details; its errors and a projector's faults show on the card.
  const problems = (st?.problems ?? []).filter((x: any) => c.kind !== 'runner' || x.level === 'error');
  const bad = st && (!st.online || problems.length > 0 || !!st.error);
  const state = !st ? 'wait' : !st.online ? 'off' : bad ? 'warn' : c.kind === 'projector' && st.power !== 'on' ? 'idle' : 'ok';
  return (
    <button class={`hub-card ${state}${p.on ? ' on' : ''}`} onClick={p.onClick}>
      <div class="row"><span class="ic">{ICON[c.kind]}</span><b class="grow">{c.name}</b><span class={`dot ${state}`} /></div>
      <div class="small muted line">{statusLine(c, st)}</div>
      <div class="row small">
        {p.m && p.m !== 'working' && <span class="pill warn">{MAINT.find((x) => x[0] === p.m)?.[1]}</span>}
        {p.issues > 0 && <span class="pill bad">{p.issues} issue{p.issues === 1 ? '' : 's'}</span>}
      </div>
    </button>
  );
}

function Detail(p: { c: Comp; d: HubData; reload: () => void }) {
  const { c, d } = p;
  const st = d.status[c.id];
  const m = d.maintenance[c.id] ?? { status: 'working', log: [] };
  const [note, setNote] = useState('');
  const save = (body: any) => api('/api/hub/maintenance', { component: c.id, ...body }).then(p.reload).catch(errorToast);
  const btn = (action: string, label: string, danger = false) => (
    <button class={`small${danger ? ' danger' : ''}`} onClick={async () => { if (!danger || (await confirmBox(`${label}: ${c.name}?`, '', label, true))) act(c.id, action, label); }}>{label}</button>
  );
  return (
    <div>
      <h3 style={{ marginTop: 0 }}>{ICON[c.kind]} {c.name}</h3>
      <div class="small muted">{KINDS.find((k) => k[0] === c.kind)?.[1]} · {c.kind === 'serial' ? `${c.serialPort} on ${d.components.find((x) => x.id === c.via)?.name ?? 'this computer'}` : `${c.host}${c.port ? `:${c.port}` : ''}`}{c.group ? ` · ${c.group}` : ''}</div>
      <p class="small">{statusLine(c, st)}{st?.at ? <span class="muted"> · checked {ago(st.at)}</span> : null}</p>
      {c.kind === 'runner' && st?.problems?.length > 0 && <div class="hub-log small">{st.problems.map((x: any, i: number) => <div key={i} class="muted">⚠ {x.text}</div>)}</div>}
      <div class="row wrap">
        {(c.kind === 'projector' || c.kind === 'serial') && <>{btn('on', 'Switch on')}{btn('off', 'Switch off')}{btn('mute', 'Blank')}{btn('unmute', 'Show')}</>}
        {c.kind === 'runner' && <>{btn('restart', 'Restart exhibit')}{btn('displays-on', 'Open displays')}{btn('displays-off', 'Close displays')}{btn('reboot', 'Restart computer', true)}{btn('shutdown', 'Shut down', true)}</>}
        {c.mac && btn('wake', 'Wake')}
      </div>
      <h3>Maintenance</h3>
      <Select value={m.status} onChange={(status) => save({ status })} options={MAINT} />
      <div class="row" style={{ marginTop: '6px' }}>
        <div class="grow"><Text value={note} onChange={setNote} live placeholder="Add a note (repairs, parts, who to call)" /></div>
        <button class="small primary" disabled={!note.trim()} onClick={() => { save({ note }); setNote(''); }}>Add</button>
      </div>
      <div class="hub-log">
        {[...m.log].reverse().slice(0, 30).map((e, i) => <div key={i} class="small"><span class="muted">{new Date(e.at).toLocaleString()}{e.by ? ` · ${e.by}` : ''}</span> {e.text}</div>)}
        {!m.log.length && <div class="small muted">No notes yet.</div>}
      </div>
      {c.notes && <p class="hint">{c.notes}</p>}
    </div>
  );
}

// ---------------------------------------------------------------- schedule

function Schedule(p: { d: HubData; reload: () => void }) {
  const [list, setList] = useState<Entry[]>(p.d.schedule);
  const [closed, setClosed] = useState<string[]>(p.d.closed);
  const [day, setDay] = useState('');
  const groups = [...new Set(p.d.components.map((c) => c.group).filter(Boolean))];
  const targets: [string, string][] = [['all', 'Everything'], ['kind:projector', 'All projectors'], ['kind:runner', 'All exhibit computers'], ...groups.map((g) => [`group:${g}`, `Group: ${g}`] as [string, string]), ...p.d.components.map((c) => [c.id, c.name] as [string, string])];
  const save = (l = list, c = closed) => api('/api/hub/schedule', { schedule: l, closed: c }).then(() => { toast('Schedule saved', 'ok'); p.reload(); }).catch(errorToast);
  const set = (i: number, patch: Partial<Entry>) => setList(list.map((e, k) => (k === i ? { ...e, ...patch } : e)));
  return (
    <div class="scroll" style={{ padding: '14px', height: '100%' }}>
      <div class="hub-narrow">
        <p class="hint">Each line runs at its time on the chosen days (on this computer, which must be on). Nothing runs on closed days.</p>
        <table class="hub-table">
          <thead><tr><th>On</th><th>Days</th><th>Time</th><th>What</th><th>Do</th><th /></tr></thead>
          <tbody>
            {list.map((e, i) => (
              <tr key={e.id || i}>
                <td><input type="checkbox" checked={e.enabled} onChange={(ev) => set(i, { enabled: ev.currentTarget.checked })} /></td>
                <td class="days">{DAYS.map((n, k) => <button key={k} class={`chip${e.days.includes(k) ? ' on' : ''}`} onClick={() => set(i, { days: e.days.includes(k) ? e.days.filter((x) => x !== k) : [...e.days, k].sort() })}>{n}</button>)}</td>
                <td><input type="time" value={e.time} onChange={(ev) => set(i, { time: ev.currentTarget.value })} /></td>
                <td><Select value={e.target} onChange={(target) => set(i, { target })} options={targets} /></td>
                <td><Select value={e.action} onChange={(action) => set(i, { action })} options={ACTIONS} /></td>
                <td><button class="icon ghost danger" onClick={() => setList(list.filter((_, k) => k !== i))}>✕</button></td>
              </tr>
            ))}
          </tbody>
        </table>
        <div class="row">
          <button onClick={() => setList([...list, { id: '', enabled: true, days: [1, 2, 3, 4, 5, 6], time: '09:30', target: 'all', action: 'on' }])}>＋ Opening</button>
          <button onClick={() => setList([...list, { id: '', enabled: true, days: [1, 2, 3, 4, 5, 6], time: '18:00', target: 'all', action: 'off' }])}>＋ Closing</button>
          <span class="spacer" />
          <button class="primary" onClick={() => save()}>Save schedule</button>
        </div>
        <h3>Closed days</h3>
        <div class="row wrap">
          {closed.map((c) => <span key={c} class="pill">{c} <button class="icon ghost" onClick={() => { const n = closed.filter((x) => x !== c); setClosed(n); save(list, n); }}>✕</button></span>)}
          <input type="date" value={day} onChange={(e) => setDay(e.currentTarget.value)} />
          <button class="small" disabled={!day} onClick={() => { const n = [...new Set([...closed, day])].sort(); setClosed(n); setDay(''); save(list, n); }}>Add</button>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- components

function Components(p: { d: HubData; reload: () => void }) {
  const [edit, setEdit] = useState<Comp | null>(null);
  const save = (c: Comp) => api('/api/hub/components', c).then(() => { setEdit(null); p.reload(); }).catch(errorToast);
  return (
    <div class="scroll" style={{ padding: '14px', height: '100%' }}>
      <div class="hub-narrow">
        <div class="row">
          <p class="hint grow" style={{ margin: 0 }}>Exhibit computers answer when paired with this computer (same installation key). Network projectors need PJLink switched on in their settings; serial projectors are cabled (RS-232) to this computer or to an exhibit computer. Wake needs the computer's network (MAC) address and Wake-on-LAN on.</p>
          <button class="primary" onClick={() => setEdit({ id: '', name: '', group: '', kind: 'runner', host: '', port: 8790 })}>＋ Component</button>
        </div>
        <table class="hub-table">
          <thead><tr><th>Name</th><th>Group</th><th>Kind</th><th>Address</th><th>MAC</th><th /></tr></thead>
          <tbody>
            {p.d.components.map((c) => (
              <tr key={c.id} onClick={() => setEdit(c)} style={{ cursor: 'pointer' }}>
                <td>{ICON[c.kind]} {c.name}</td><td>{c.group}</td><td>{KINDS.find((k) => k[0] === c.kind)?.[1]}</td><td class="mono">{c.kind === 'serial' ? `${c.serialPort} @ ${p.d.components.find((x) => x.id === c.via)?.name ?? 'this computer'}` : `${c.host}${c.port ? `:${c.port}` : ''}`}</td><td class="mono">{c.mac}</td>
                <td><button class="icon ghost danger" onClick={async (e) => { e.stopPropagation(); if (await confirmBox(`Remove ${c.name}?`, 'Its maintenance notes go too.', 'Remove', true)) api(`/api/hub/components/${c.id}`, undefined, 'DELETE').then(p.reload).catch(errorToast); }}>✕</button></td>
              </tr>
            ))}
          </tbody>
        </table>
        {!p.d.components.length && <Empty>Nothing yet.</Empty>}
      </div>
      {edit && (
        <Modal title={edit.id ? edit.name : 'New component'} onClose={() => setEdit(null)} actions={<><button onClick={() => setEdit(null)}>Cancel</button><button class="primary" disabled={!edit.name.trim() || (edit.kind === 'serial' ? !edit.serialPort?.trim() : !edit.host.trim())} onClick={() => save(edit)}>Save</button></>}>
          <div class="grid2">
            <Field label="Name"><Text value={edit.name} onChange={(name) => setEdit({ ...edit, name })} live /></Field>
            <Field label="Group (gallery, floor)"><Text value={edit.group} onChange={(group) => setEdit({ ...edit, group })} live /></Field>
          </div>
          <Field label="Kind"><Select value={edit.kind} onChange={(kind) => setEdit({ ...edit, kind, port: kind === 'runner' ? 8790 : kind === 'projector' ? 4352 : 0, ...(kind === 'serial' ? { baud: edit.baud ?? 9600, protocol: edit.protocol ?? 'epson', via: edit.via ?? '' } : {}) })} options={KINDS} /></Field>
          {edit.kind === 'serial' ? <SerialFields c={edit} d={p.d} set={setEdit} /> : (
            <div class="grid2">
              <Field label="Address (IP or name)"><Text value={edit.host} onChange={(host) => setEdit({ ...edit, host: host.trim() })} live mono /></Field>
              <Field label={edit.kind === 'runner' ? 'Port' : edit.kind === 'projector' ? 'PJLink port' : 'Port to check (0 = usual ones)'}><Num value={edit.port ?? 0} min={0} max={65535} onChange={(port) => setEdit({ ...edit, port })} /></Field>
            </div>
          )}
          {edit.kind === 'projector' && <Field label="PJLink password (if set on the projector)"><input type="password" value={edit.password ?? ''} onInput={(e) => setEdit({ ...edit, password: e.currentTarget.value })} /></Field>}
          {edit.kind !== 'projector' && edit.kind !== 'serial' && <Field label="MAC address (for Wake)"><Text value={edit.mac ?? ''} onChange={(mac) => setEdit({ ...edit, mac: mac.trim() })} live mono placeholder="00:11:22:33:44:55" /></Field>}
          <Field label="Notes"><Text value={edit.notes ?? ''} onChange={(notes) => setEdit({ ...edit, notes })} multiline live /></Field>
        </Modal>
      )}
    </div>
  );
}

/** A serial projector: where it is cabled, the port and its commands. */
function SerialFields(p: { c: Comp; d: HubData; set: (c: Comp) => void }) {
  const { c } = p;
  const [ports, setPorts] = useState<string[]>([]);
  useEffect(() => {
    if (!c.via) api('/api/hub/serial-ports').then((r: { ports: string[] }) => setPorts(r.ports)).catch(() => setPorts([]));
  }, [c.via]);
  const runners: [string, string][] = [['', 'This computer'], ...p.d.components.filter((x) => x.kind === 'runner').map((x) => [x.id, x.name] as [string, string])];
  const custom = c.protocol === 'custom';
  return (
    <>
      <div class="grid2">
        <Field label="Cabled to"><Select value={c.via ?? ''} onChange={(via) => p.set({ ...c, via })} options={runners} /></Field>
        <Field label="Serial port" hint={c.via ? 'As that computer names it: COM3 on Windows, /dev/ttyUSB0 on Linux.' : ports.length ? `On this computer: ${ports.join(', ')}` : 'COM3 on Windows, /dev/ttyUSB0 on Linux.'}>
          <Text value={c.serialPort ?? ''} onChange={(serialPort) => p.set({ ...c, serialPort: serialPort.trim() })} live mono placeholder="COM3" />
        </Field>
      </div>
      <div class="grid2">
        <Field label="Commands"><Select value={c.protocol ?? 'epson'} onChange={(protocol) => p.set({ ...c, protocol })} options={p.d.serialProtocols} /></Field>
        <Field label="Speed (baud)"><Select value={String(c.baud ?? 9600)} onChange={(b) => p.set({ ...c, baud: Number(b) })} options={['2400', '4800', '9600', '19200', '38400', '57600', '115200'].map((b) => [b, b] as [string, string])} /></Field>
      </div>
      {custom && (
        <>
          <p class="hint">Write the projector's commands from its manual. Escapes: \r (return), \n (new line), \t, \xHH (a byte in hex), \\ (a backslash).</p>
          <div class="grid2">
            <Field label="Switch on"><Text value={c.cmdOn ?? ''} onChange={(cmdOn) => p.set({ ...c, cmdOn })} live mono placeholder="PWR ON\r" /></Field>
            <Field label="Switch off"><Text value={c.cmdOff ?? ''} onChange={(cmdOff) => p.set({ ...c, cmdOff })} live mono placeholder="PWR OFF\r" /></Field>
            <Field label="Blank"><Text value={c.cmdMute ?? ''} onChange={(cmdMute) => p.set({ ...c, cmdMute })} live mono /></Field>
            <Field label="Show"><Text value={c.cmdUnmute ?? ''} onChange={(cmdUnmute) => p.set({ ...c, cmdUnmute })} live mono /></Field>
          </div>
        </>
      )}
    </>
  );
}
