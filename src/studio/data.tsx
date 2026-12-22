// Data: outside values for exhibits. Sources read web APIs, GraphQL APIs, databases, feeds, data
// files in the exhibit, MQTT topics and WebSocket feeds, or take webhooks that other systems call;
// the values chosen go into variables that layers show as {name} and rules use. This computer's
// connections (mail server, MQTT broker, databases, OAuth 2 accounts, secrets and the webhook key)
// stay on the computer, not in the exhibit.

import { useEffect, useMemo, useState } from 'preact/hooks';
import type { DataSource, Value } from '../shared/model';
import { newId } from '../shared/model';
import { doc, live, update } from './state';
import { Field, Num, Select, Text, Section, Empty, confirmBox, promptBox, errorToast, toast } from '../ui/kit';
import { api, openExternal } from '../shared/api';
import { importDialog } from './media-import';
import { valueAt } from '../shared/datapath';
import '../styles/data.css';

type Kind = DataSource['kind'];
type Format = DataSource['format'];

const KINDS: [Kind, string][] = [['http', 'Web address (API, feed, sheet)'], ['graphql', 'GraphQL API'], ['sql', 'Database (SQL)'], ['file', 'Data file in the exhibit'], ['mqtt', 'MQTT topic'], ['ws', 'WebSocket (live feed)'], ['hook', 'Webhook (another system pushes)']];
const FORMATS: [Format, string][] = [['json', 'JSON'], ['csv', 'CSV (first row: column names)'], ['xml', 'XML'], ['rss', 'RSS or Atom feed'], ['sparql', 'SPARQL results (JSON)'], ['text', 'Plain text']];
const KIND_ICON: Record<Kind, string> = { http: '🌐', graphql: '◈', sql: '🗄', file: '📄', mqtt: '📡', ws: '⚡', hook: '🪝' };
/** Sources that always answer JSON. */
const JSON_ONLY: Kind[] = ['graphql', 'sql'];
/** Sources that run on a timer. */
const POLLED: Kind[] = ['http', 'graphql', 'sql', 'file'];
/** Sources that other systems push to. */
const PUSHED: Kind[] = ['mqtt', 'ws', 'hook'];

/** Museums in a country with their towns (Wikidata). */
const OPEN_KNOWLEDGE = `SELECT ?museum ?museumLabel ?cityLabel WHERE {
  ?museum wdt:P31/wdt:P279* wd:Q33506 ;
          wdt:P17 wd:Q668 ;
          wdt:P131 ?city .
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}
LIMIT 25`;

interface Preset { name: string; hint: string; make: () => Partial<DataSource> }
const PRESETS: Preset[] = [
  {
    name: 'Weather now', hint: 'Open-Meteo, no key needed',
    make: () => ({ kind: 'http', url: 'https://api.open-meteo.com/v1/forecast?latitude=12.97&longitude=77.59&current=temperature_2m,relative_humidity_2m,wind_speed_10m', format: 'json', interval: 600, maps: [{ var: 'temperature', path: 'current.temperature_2m' }, { var: 'humidity', path: 'current.relative_humidity_2m' }, { var: 'wind', path: 'current.wind_speed_10m' }] }),
  },
  {
    name: 'Air quality now', hint: 'Open-Meteo, no key needed',
    make: () => ({ kind: 'http', url: 'https://air-quality-api.open-meteo.com/v1/air-quality?latitude=12.97&longitude=77.59&current=us_aqi,pm2_5,pm10', format: 'json', interval: 900, maps: [{ var: 'aqi', path: 'current.us_aqi' }, { var: 'pm25', path: 'current.pm2_5' }, { var: 'pm10', path: 'current.pm10' }] }),
  },
  { name: 'News feed', hint: 'any RSS or Atom address', make: () => ({ kind: 'http', url: 'https://', format: 'rss', interval: 900, maps: [], list: { var: 'headlines', path: 'rss.channel.item', fields: ['title'], max: 10 } }) },
  { name: 'Published spreadsheet', hint: 'a sheet published as CSV', make: () => ({ kind: 'http', url: 'https://', format: 'csv', interval: 300, maps: [], list: { var: 'rows', path: 'rows', max: 100 } }) },
  { name: 'Data file', hint: 'JSON, CSV or XML in the exhibit', make: () => ({ kind: 'file', format: 'json', interval: 30, maps: [] }) },
  { name: 'Sensor over MQTT', hint: 'readings another system publishes', make: () => ({ kind: 'mqtt', topic: 'museum/hall1/sensor', format: 'json', interval: 0, maps: [{ var: 'reading', path: 'value' }] }) },
  { name: 'Alert from another system', hint: 'it calls this computer', make: () => ({ kind: 'hook', hook: 'alert', format: 'json', interval: 0, maps: [{ var: 'alert', path: 'message' }] }) },
  { name: 'Museum object', hint: 'The Met open-access collection, no key', make: () => ({ kind: 'http', url: 'https://collectionapi.metmuseum.org/public/collection/v1/objects/45734', format: 'json', interval: 3600, maps: [{ var: 'title', path: 'title' }, { var: 'artist', path: 'artistDisplayName' }, { var: 'date', path: 'objectDate' }, { var: 'image', path: 'primaryImageSmall' }] }) },
  { name: 'Collection search', hint: 'The Met: object numbers for a word, no key', make: () => ({ kind: 'http', url: 'https://collectionapi.metmuseum.org/public/collection/v1/search?hasImages=true&q=telescope', format: 'json', interval: 3600, maps: [{ var: 'found', path: 'total' }], list: { var: 'objectIds', path: 'objectIDs', max: 20 } }) },
  { name: 'Open-access search', hint: 'Smithsonian, free key as secret smithsonian-key', make: () => ({ kind: 'http', url: 'https://api.si.edu/openaccess/api/v1.0/search?q=telescope&rows=10&api_key={secret:smithsonian-key}', format: 'json', interval: 3600, maps: [{ var: 'found', path: 'response.rowCount' }], list: { var: 'objects', path: 'response.rows', fields: ['title', 'unitCode'], max: 10 } }) },
  { name: 'Heritage search', hint: 'Europeana, free key as secret europeana-key', make: () => ({ kind: 'http', url: 'https://api.europeana.eu/record/v2/search.json?query=telescope&rows=12&media=true&wskey={secret:europeana-key}', format: 'json', interval: 3600, maps: [{ var: 'found', path: 'totalResults' }], list: { var: 'items', path: 'items', fields: ['title', 'edmPreview', 'dataProvider'], max: 12 } }) },
  { name: 'Open knowledge query', hint: 'Wikidata SPARQL, no key', make: () => ({ kind: 'http', url: `https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(OPEN_KNOWLEDGE)}`, format: 'sparql', interval: 86400, maps: [], list: { var: 'museums', path: 'rows', fields: ['museumLabel', 'cityLabel'], max: 25 } }) },
  { name: 'GraphQL API', hint: 'a query and its variables', make: () => ({ kind: 'graphql', url: 'https://', query: 'query {\n  \n}', variables: '{}', format: 'json', interval: 300, maps: [] }) },
  { name: 'Database', hint: 'SQLite, PostgreSQL or MySQL', make: () => ({ kind: 'sql', db: '', sql: 'SELECT COUNT(*) AS visitors FROM visits', params: [], format: 'json', interval: 60, maps: [{ var: 'visitors', path: 'rows[0].visitors' }] }) },
  { name: 'Live feed', hint: 'a WebSocket another system keeps sending on', make: () => ({ kind: 'ws', url: 'wss://', hello: '', format: 'json', interval: 0, maps: [] }) },
];

// ---------------------------------------------------------------- paths (same rules as the core)

const childPath = (path: string, key: string | number) => typeof key === 'number' ? `${path}[${key}]` : path ? `${path}.${key}` : key;
const varName = (s: string) => s.replace(/\[\d+\]/g, '').split('.').pop()!.replace(/[^A-Za-z0-9_]/g, '_').replace(/^(\d)/, '_$1') || 'value';
const show = (v: unknown) => v === undefined ? '—' : typeof v === 'string' ? v : JSON.stringify(v);
const ago = (ms: number) => { const s = Math.max(0, Math.round((Date.now() - ms) / 1000)); return s < 60 ? `${s} s ago` : s < 3600 ? `${Math.round(s / 60)} min ago` : `${Math.round(s / 3600)} h ago`; };

// ---------------------------------------------------------------- workspace

export function DataWorkspace() {
  const d = doc.value!;
  const sources = d.data?.sources ?? [];
  const [sel, setSel] = useState(sources[0]?.id ?? '');
  const [values, setValues] = useState<Record<string, any>>({});
  useEffect(() => {
    let alive = true;
    const poll = () => api('/api/data/values').then((v) => alive && setValues(v ?? {})).catch(() => {});
    poll();
    const t = setInterval(poll, 2500);
    return () => { alive = false; clearInterval(t); };
  }, []);
  const src = sources.find((s) => s.id === sel);
  const add = (p?: Preset) => {
    const id = newId('D');
    const base: DataSource = { id, name: p?.name ?? 'New source', kind: 'http', url: 'https://', method: 'GET', format: 'json', interval: 60, maps: [], ...(p?.make() ?? {}) };
    update((x) => {
      x.data ??= { sources: [] };
      let name = base.name, n = 2;
      while (x.data.sources.some((s) => s.name === name)) name = `${base.name} ${n++}`;
      x.data.sources.push({ ...base, name });
      for (const m of base.maps) ensureVar(x, m.var, null);
      if (base.list) ensureVar(x, base.list.var, []);
    });
    setSel(id);
  };
  return (
    <div class="data-ws">
      <div class="scroll data-side">
        <div class="row"><h3 class="grow" style={{ margin: 0 }}>Sources</h3><button class="primary small" onClick={() => add()}>＋ Source</button></div>
        <div class="list" style={{ marginTop: '8px' }}>
          {sources.map((s) => {
            const st = values[s.id];
            return (
              <div key={s.id} class={`item${s.id === sel ? ' selected' : ''}`} onClick={() => setSel(s.id)} style={{ alignItems: 'start' }}>
                <span>{KIND_ICON[s.kind]}</span>
                <div class="grow">
                  <div>{s.name}</div>
                  <div class="small muted">{s.maps.length + (s.list ? 1 : 0)} variable{s.maps.length + (s.list ? 1 : 0) === 1 ? '' : 's'}{st?.at ? ` · ${ago(st.at)}` : ''}</div>
                </div>
                {st?.error ? <span class="pill bad" title={st.error}>error</span> : st?.at ? <span class="pill ok">live</span> : st?.connected ? <span class="pill ok" title="Connected; nothing has arrived yet">connected</span> : null}
              </div>
            );
          })}
        </div>
        {!sources.length && <Empty>Bring outside values into the exhibit: weather, air quality, news, a spreadsheet, sensor readings, or alerts from other systems. Each value goes into a variable that layers show as <code>{'{name}'}</code>.</Empty>}
        <h4 style={{ margin: '16px 0 6px' }}>Start from</h4>
        <div class="data-presets">
          {PRESETS.map((p) => (
            <button key={p.name} class="data-preset" onClick={() => add(p)}>
              <b>{p.name}</b><span class="small muted">{p.hint}</span>
            </button>
          ))}
        </div>
      </div>
      <div class="scroll" style={{ padding: '12px', minHeight: 0 }}>
        {src ? <SourceEditor key={src.id} source={src} status={values[src.id]} onDeleted={() => setSel('')} /> : <Empty>Select or add a source.</Empty>}
      </div>
      <div class="scroll data-side right">
        <Connections />
      </div>
    </div>
  );
}

/** Adds the variable when the exhibit has none of that name. */
function ensureVar(x: { variables: { name: string; value: Value }[] }, name: string, value: Value) {
  if (name && !x.variables.some((v) => v.name === name)) x.variables.push({ name, value });
}

function setSource(id: string, fn: (s: DataSource) => void, coalesce = '') {
  update((x) => {
    const s = x.data?.sources.find((y) => y.id === id);
    if (s) fn(s);
  }, coalesce);
}

// ---------------------------------------------------------------- one source

function SourceEditor(p: { source: DataSource; status?: any; onDeleted: () => void }) {
  const s = p.source;
  const d = doc.value!;
  const [result, setResult] = useState<{ data: unknown; values: Record<string, unknown> } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const set = (fn: (s: DataSource) => void, c = '') => setSource(s.id, fn, c);
  const pushed = PUSHED.includes(s.kind);
  // Pushed sources show what last arrived; read sources what the last read (or "Read now") gave.
  const data = result?.data ?? p.status?.data;

  const read = async () => {
    setBusy(true); setErr('');
    try {
      const r = await api('/api/data/test', { source: s });
      if (r.error) throw new Error(r.error);
      setResult(r);
    } catch (e: any) {
      setResult(null); setErr(String(e?.message ?? e));
    } finally { setBusy(false); }
  };
  useEffect(() => {
    const web = /^https?:\/\/[^/]+\.[^/]+/.test(s.url ?? '');
    const ready = s.kind === 'file' ? !!s.asset : s.kind === 'http' ? web : s.kind === 'graphql' ? web && !!s.query?.trim() : s.kind === 'sql' ? (!!s.db || !!s.asset) && !!s.sql?.trim() : false;
    if (ready) read();
  }, []);

  const remove = async () => {
    if (!(await confirmBox(`Delete “${s.name}”?`, 'Its variables stay in the exhibit.', 'Delete', true))) return;
    update((x) => { x.data!.sources = x.data!.sources.filter((y) => y.id !== s.id); });
    p.onDeleted();
  };

  const pick = (path: string, value: unknown) => {
    if (s.maps.some((m) => m.path === path)) return toast('That value already goes into a variable.');
    let name = varName(path);
    const taken = new Set([...s.maps.map((m) => m.var), s.list?.var]);
    for (let n = 2; taken.has(name); n++) name = `${varName(path)}${n}`;
    update((x) => {
      const y = x.data?.sources.find((z) => z.id === s.id);
      if (!y) return;
      y.maps.push({ var: name, path });
      ensureVar(x, name, (value ?? null) as Value);
    });
  };
  const useList = (path: string, items: unknown[]) => {
    const first = items.find((i) => i && typeof i === 'object' && !Array.isArray(i)) as Record<string, unknown> | undefined;
    const name = s.list?.var || (varName(path) === 'item' ? 'items' : varName(path));
    update((x) => {
      const y = x.data?.sources.find((z) => z.id === s.id);
      if (!y) return;
      y.list = { var: name, path, fields: first ? Object.keys(first).filter((k) => typeof first[k] !== 'object').slice(0, 3) : [], max: y.list?.max ?? 20 };
      ensureVar(x, name, []);
    });
  };

  const mapped = useMemo(() => new Set(s.maps.map((m) => m.path)), [s.maps]);
  const dataFiles = Object.values(d.assets).filter((a) => a.kind === 'data' || /\.(json|csv|xml|rss|txt|tsv)$/i.test(a.path));
  const listItems = s.list && data !== undefined ? valueAt(data, s.list.path) : undefined;
  const firstItem = Array.isArray(listItems) ? listItems.find((i) => i && typeof i === 'object' && !Array.isArray(i)) as Record<string, unknown> | undefined : undefined;

  return (
    <div class="data-editor">
      <div class="row">
        <span style={{ fontSize: '20px' }}>{KIND_ICON[s.kind]}</span>
        <input type="text" class="grow title-input" value={s.name} onChange={(e) => set((y) => (y.name = e.currentTarget.value || 'Source'))} />
        <button class="small danger" onClick={remove}>Delete</button>
      </div>
      <div class="data-grid">
        <Field label="Comes from"><Select value={s.kind} onChange={(kind) => set((y) => { y.kind = kind; if (kind === 'hook' && !y.hook) y.hook = varName(y.name).toLowerCase(); if (JSON_ONLY.includes(kind)) y.format = 'json'; })} options={KINDS} /></Field>
        {s.kind !== 'hook' && !JSON_ONLY.includes(s.kind) && <Field label="Format"><Select value={s.format} onChange={(format) => set((y) => (y.format = format))} options={FORMATS} /></Field>}
        {POLLED.includes(s.kind) && <Field label="Read every" hint="seconds"><Num value={s.interval} min={1} max={86400} onChange={(interval) => set((y) => (y.interval = interval))} /></Field>}
      </div>

      {s.kind === 'http' && <HttpFields s={s} set={set} />}
      {s.kind === 'graphql' && <GraphqlFields s={s} set={set} />}
      {s.kind === 'sql' && <SqlFields s={s} set={set} />}
      {s.kind === 'ws' && <WsFields s={s} set={set} />}
      {s.kind === 'file' && (
        <Field label="Data file" hint="It is read again every few seconds, so editing the file updates the exhibit.">
          <div class="row">
            <Select value={s.asset ?? ''} onChange={(asset) => set((y) => (y.asset = asset))} options={[['', 'Choose…'], ...dataFiles.map((a) => [a.id, a.name] as [string, string])]} />
            <button class="small" onClick={async () => { try { const [a] = await importDialog(); if (a) set((y) => (y.asset = a.id)); } catch (e) { errorToast(e); } }}>Add file…</button>
          </div>
        </Field>
      )}
      {s.kind === 'mqtt' && (
        <Field label="Topic" hint="+ matches one level, # everything below. The broker is set in Connections (right). Values arrive as { topic, value }.">
          <Text value={s.topic ?? ''} onChange={(topic) => set((y) => (y.topic = topic.trim()))} mono />
        </Field>
      )}
      {s.kind === 'hook' && <HookFields s={s} set={set} />}

      <div class="row" style={{ margin: '12px 0 6px' }}>
        <h4 class="grow" style={{ margin: 0 }}>{pushed ? 'Last received' : 'Data'}</h4>
        {!pushed && <button class="small primary" disabled={busy} onClick={read}>{busy ? 'Reading…' : '↻ Read now'}</button>}
      </div>
      {err && <div class="data-error">{err}</div>}
      {!err && p.status?.error && <div class="data-error">Last read failed: {p.status.error}</div>}
      {data !== undefined
        ? <div class="data-tree mono"><Tree value={data} path="" depth={0} mapped={mapped} listPath={s.list?.path} onPick={pick} onList={useList} /></div>
        : <Empty>{pushed ? 'Nothing has arrived yet.' : 'Read the source to see its data.'}</Empty>}
      <p class="small muted">Click a value to put it into a variable, or “use as list” on a list of items (news headlines, spreadsheet rows).</p>

      <h4 style={{ margin: '14px 0 6px' }}>Variables</h4>
      {s.maps.length === 0 && !s.list && <div class="small muted">None yet.</div>}
      {s.maps.length > 0 && (
        <table class="data-maps">
          <thead><tr><th>Variable</th><th>Path in the data</th><th>Value</th><th /></tr></thead>
          <tbody>
            {s.maps.map((m, i) => (
              <tr key={i}>
                <td><input type="text" class="mono" value={m.var} onChange={(e) => { const v = varName(e.currentTarget.value); update((x) => { const y = x.data?.sources.find((z) => z.id === s.id); if (y) y.maps[i].var = v; ensureVar(x, v, null); }); }} /></td>
                <td><input type="text" class="mono" value={m.path} onChange={(e) => set((y) => (y.maps[i].path = e.currentTarget.value.trim()))} /></td>
                <td class="mono small">{show(data !== undefined ? valueAt(data, m.path) : p.status?.values?.[m.var])}</td>
                <td><button class="small ghost" title="Stop filling this variable" onClick={() => set((y) => y.maps.splice(i, 1))}>✕</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {s.list && (
        <div class="data-list">
          <div class="row">
            <b>List</b>
            <input type="text" class="mono" style={{ width: '140px' }} value={s.list.var} onChange={(e) => { const v = varName(e.currentTarget.value); update((x) => { const y = x.data?.sources.find((z) => z.id === s.id); if (y?.list) y.list.var = v; ensureVar(x, v, []); }); }} />
            <span class="small muted">from</span>
            <input type="text" class="mono grow" value={s.list.path} onChange={(e) => set((y) => (y.list!.path = e.currentTarget.value.trim()))} />
            <span class="small muted">at most</span>
            <Num value={s.list.max ?? 50} min={1} max={1000} width={70} onChange={(max) => set((y) => (y.list!.max = max))} />
            <button class="small ghost" title="Stop filling the list" onClick={() => set((y) => delete y.list)}>✕</button>
          </div>
          {firstItem && (
            <div class="row wrap" style={{ marginTop: '6px', gap: '4px' }}>
              <span class="small muted">Keep from each item:</span>
              {Object.keys(firstItem).map((k) => {
                const on = (s.list!.fields ?? []).includes(k);
                return <button key={k} class={`chip${on ? ' on' : ''}`} onClick={() => set((y) => { const f = new Set(y.list!.fields ?? []); on ? f.delete(k) : f.add(k); y.list!.fields = [...f]; })}>{k}</button>;
              })}
              <span class="small muted">{(s.list.fields ?? []).length ? '' : '(everything)'}</span>
            </div>
          )}
          {Array.isArray(listItems) && <div class="small muted" style={{ marginTop: '4px' }}>{listItems.length} item{listItems.length === 1 ? '' : 's'} now. In text: <code>{`{${s.list.var}[0]${s.list.fields?.[0] ? `.${s.list.fields[0]}` : ''}}`}</code> for the first, <code>{`{${s.list.var}[]${s.list.fields?.[0] ? `.${s.list.fields[0]}` : ''}}`}</code> for all (one per line), <code>{`{${s.list.var}}`}</code> for how many.</div>}
        </div>
      )}
      <div class="data-use small muted">
        <b>Use it:</b> show a value on screen with <code>{`{${s.maps[0]?.var ?? 'temperature'}}`}</code> in any text · react in Interactions with “Outside data arrives” · compare it in conditions (“temperature above 30”).
      </div>
    </div>
  );
}

type SetSource = (fn: (s: DataSource) => void, c?: string) => void;

function HttpFields(p: { s: DataSource; set: SetSource }) {
  const { s, set } = p;
  return (
    <>
      <Field label="Web address" hint="Values from Connections → Secrets can go in as {secret:name}, so keys stay out of the exhibit file.">
        <div class="row">
          <Select value={s.method ?? 'GET'} onChange={(method) => set((y) => (y.method = method))} options={[['GET', 'GET'], ['POST', 'POST']]} />
          <div class="grow"><Text value={s.url ?? ''} onChange={(url) => set((y) => (y.url = url.trim()))} mono placeholder="https://…" /></div>
        </div>
      </Field>
      <Headers s={s} set={set} />
      {s.method === 'POST' && <Field label="Body"><Text value={s.body ?? ''} onChange={(body) => set((y) => (y.body = body))} multiline mono /></Field>}
    </>
  );
}

function GraphqlFields(p: { s: DataSource; set: SetSource }) {
  const { s, set } = p;
  return (
    <>
      <Field label="GraphQL address" hint="The query is sent to it (POST); what comes back under “data” is the source's data.">
        <Text value={s.url ?? ''} onChange={(url) => set((y) => (y.url = url.trim()))} mono placeholder="https://…/graphql" />
      </Field>
      <Headers s={s} set={set} />
      <Field label="Query"><Text value={s.query ?? ''} onChange={(query) => set((y) => (y.query = query))} multiline mono /></Field>
      <Field label="Variables (JSON)" hint="{secret:name} works here too."><Text value={s.variables ?? ''} onChange={(variables) => set((y) => (y.variables = variables))} multiline mono placeholder="{}" /></Field>
    </>
  );
}

/** The databases set up on this computer (Connections). */
function useDatabases() {
  const [dbs, setDbs] = useState<Record<string, { engine: string }>>({});
  useEffect(() => { api('/api/data/connections').then((c) => setDbs(c.databases ?? {})).catch(() => {}); }, []);
  return dbs;
}

/** Choosing a database: one from Connections, or a SQLite file of the exhibit. */
export function DatabasePick(p: { db?: string; asset?: string; onChange: (db: string, asset?: string) => void }) {
  const d = doc.value!;
  const dbs = useDatabases();
  const files = Object.values(d.assets).filter((a) => /\.(db|sqlite3?|gpkg)$/i.test(a.path));
  const engine: Record<string, string> = { sqlite: 'SQLite', postgres: 'PostgreSQL', mysql: 'MySQL' };
  return (
    <div class="row">
      <Select value={p.db ?? ''} onChange={(db) => p.onChange(db, db ? undefined : p.asset)} options={[['', 'A SQLite file of the exhibit'], ...Object.entries(dbs).map(([k, v]) => [k, `${k} (${engine[v.engine] ?? v.engine})`] as [string, string])]} />
      {!p.db && (
        <>
          <Select value={p.asset ?? ''} onChange={(asset) => p.onChange('', asset)} options={[['', 'Choose…'], ...files.map((a) => [a.id, a.name] as [string, string])]} />
          <button class="small" onClick={async () => { try { const [a] = await importDialog(); if (a) p.onChange('', a.id); } catch (e) { errorToast(e); } }}>Add file…</button>
        </>
      )}
    </div>
  );
}

/** Values for `?` / `$1` in SQL. */
export function SqlValues(p: { value: string[]; onChange: (v: string[]) => void }) {
  return (
    <div>
      {p.value.map((v, i) => (
        <div class="row" key={i} style={{ marginBottom: '4px' }}>
          <span class="small muted mono" style={{ width: '28px' }}>{i + 1}</span>
          <input type="text" class="mono grow" value={v} placeholder="{name} or text" onChange={(e) => { const n = [...p.value]; n[i] = e.currentTarget.value; p.onChange(n); }} />
          <button class="small ghost" onClick={() => p.onChange(p.value.filter((_, j) => j !== i))}>✕</button>
        </div>
      ))}
      <button class="small" onClick={() => p.onChange([...p.value, ''])}>＋ Value</button>
    </div>
  );
}

function SqlFields(p: { s: DataSource; set: SetSource }) {
  const { s, set } = p;
  return (
    <>
      <Field label="Database" hint="Databases on other computers are set up in Connections (right). An exhibit's SQLite file goes with the exhibit.">
        <DatabasePick db={s.db} asset={s.asset} onChange={(db, asset) => set((y) => { y.db = db; y.asset = asset; })} />
      </Field>
      <Field label="Query" hint="Its rows come back as rows[0].name, rows[1].name …; use the list of rows for many.">
        <Text value={s.sql ?? ''} onChange={(sql) => set((y) => (y.sql = sql))} multiline mono />
      </Field>
      <Field label="Values for ? ($1 in PostgreSQL)" hint="Values go in as values, never as SQL. {name} alone keeps a variable's kind (a number stays a number).">
        <SqlValues value={s.params ?? []} onChange={(params) => set((y) => (y.params = params))} />
      </Field>
    </>
  );
}

function WsFields(p: { s: DataSource; set: SetSource }) {
  const { s, set } = p;
  return (
    <>
      <Field label="WebSocket address" hint="ws:// or wss://. Each message that arrives is the source's data; it reconnects by itself after a break.">
        <Text value={s.url ?? ''} onChange={(url) => set((y) => (y.url = url.trim()))} mono placeholder="wss://…" />
      </Field>
      <Headers s={s} set={set} />
      <Field label="Send when connected" hint="For feeds that need a subscription message. {name} and {secret:name} work.">
        <Text value={s.hello ?? ''} onChange={(hello) => set((y) => (y.hello = hello))} multiline mono />
      </Field>
    </>
  );
}

function Headers(p: { s: DataSource; set: SetSource }) {
  const { s, set } = p;
  const headers = s.headers ?? [];
  return (
      <Section title={`Headers${headers.length ? ` (${headers.length})` : ''}`} open={headers.length > 0}>
        {headers.map(([k, v], i) => (
          <div class="row" key={i} style={{ marginBottom: '4px' }}>
            <input type="text" class="mono" style={{ width: '160px' }} value={k} placeholder="Name" onChange={(e) => set((y) => (y.headers![i][0] = e.currentTarget.value))} />
            <input type="text" class="mono grow" value={v} placeholder="Value or {secret:name}" onChange={(e) => set((y) => (y.headers![i][1] = e.currentTarget.value))} />
            <button class="small ghost" onClick={() => set((y) => y.headers!.splice(i, 1))}>✕</button>
          </div>
        ))}
        <div class="row">
          <button class="small" onClick={() => set((y) => (y.headers = [...(y.headers ?? []), ['', '']]))}>＋ Header</button>
          <button class="small" onClick={() => set((y) => (y.headers = [...(y.headers ?? []), ['Authorization', 'Bearer {secret:api-key}']]))}>＋ Key from secrets</button>
          <button class="small" onClick={() => set((y) => (y.headers = [...(y.headers ?? []), ['Authorization', 'Bearer {oauth:account}']]))}>＋ OAuth 2 token</button>
        </div>
      </Section>
  );
}

function useConnInfo() {
  const [info, setInfo] = useState<{ addresses: string[]; port: number; key: string } | null>(null);
  useEffect(() => {
    Promise.all([api('/api/info'), api('/api/data/connections')]).then(([i, c]) => setInfo({ addresses: i.addresses ?? [], port: i.port ?? 0, key: c.hookKey ?? '' })).catch(() => {});
  }, []);
  return info;
}

function HookFields(p: { s: DataSource; set: (fn: (s: DataSource) => void, c?: string) => void }) {
  const { s, set } = p;
  const info = useConnInfo();
  const name = s.hook || 'name';
  const host = info?.addresses[0] ?? location.hostname;
  const url = `http://${host}:${info?.port || location.port}/hook/${name}?key=${info?.key ?? '…'}`;
  const sample = JSON.stringify(s.maps.length ? Object.fromEntries(s.maps.map((m) => [m.path.split('.')[0] || 'value', 'Hello'])) : { message: 'Hello' });
  const curl = `curl -X POST -H "content-type: application/json" -d '${sample}' "${url}"`;
  const copy = (text: string) => navigator.clipboard?.writeText(text).then(() => toast('Copied.'), () => {});
  const test = async () => {
    try {
      const r = await fetch(`/hook/${encodeURIComponent(name)}?key=${encodeURIComponent(info?.key ?? '')}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: sample });
      if (!r.ok) throw new Error(await r.text());
      toast('Sent. The data shows below in a moment.');
    } catch (e) { errorToast(e); }
  };
  return (
    <>
      <Field label="Webhook name" hint="Letters, digits, - and _. Rules can also react to “Another system calls the webhook”.">
        <Text value={s.hook ?? ''} onChange={(v) => set((y) => (y.hook = v.trim().replace(/[^a-z0-9_-]/gi, '-')))} mono />
      </Field>
      <Field label="Other systems call" hint="POST with a JSON body (or GET with ?name=value). The key is this computer's, under Connections.">
        <div class="data-code mono">{url}<button class="small ghost" onClick={() => copy(url)}>Copy</button></div>
      </Field>
      <Field label="Try it from a terminal">
        <div class="data-code mono">{curl}<button class="small ghost" onClick={() => copy(curl)}>Copy</button></div>
      </Field>
      <div class="row"><button class="small" onClick={test} disabled={!info}>Send a test call</button><span class="small muted">sends {sample}</span></div>
    </>
  );
}

// ---------------------------------------------------------------- data tree (click to map)

function Tree(p: { value: unknown; path: string; depth: number; label?: string | number; mapped: Set<string>; listPath?: string; onPick: (path: string, v: unknown) => void; onList: (path: string, v: unknown[]) => void }) {
  const { value, path, depth } = p;
  const [open, setOpen] = useState(depth < 3);
  const [all, setAll] = useState(false);
  const label = p.label !== undefined ? <span class="k">{typeof p.label === 'number' ? `[${p.label}]` : p.label}</span> : null;
  if (value === null || typeof value !== 'object') {
    const pickable = !/[.[\]]/.test(String(p.label ?? ''));
    const cls = value === null ? 'null' : typeof value === 'number' ? 'num' : typeof value === 'boolean' ? 'bool' : 'str';
    return (
      <div class={`leaf${p.mapped.has(path) ? ' mapped' : ''}${pickable ? ' pick' : ''}`} title={pickable ? `${path} — click to put it into a variable` : path} onClick={() => pickable && p.onPick(path, value)}>
        {label}{label && ': '}<span class={cls}>{typeof value === 'string' ? `“${value.length > 160 ? `${value.slice(0, 160)}…` : value}”` : String(value)}</span>
        {p.mapped.has(path) && <span class="tag">→ variable</span>}
      </div>
    );
  }
  const isArr = Array.isArray(value);
  const entries: [string | number, unknown][] = isArr ? (value as unknown[]).map((v, i) => [i, v]) : Object.entries(value as object);
  const shown = all ? entries : entries.slice(0, 25);
  return (
    <div class="branch">
      <div class="head" onClick={() => setOpen(!open)}>
        <span class="caret">{open ? '▾' : '▸'}</span>{label}<span class="muted">{isArr ? ` [${entries.length}]` : ` {${entries.length}}`}</span>
        {isArr && (
          <button class={`chip small${p.listPath === path ? ' on' : ''}`} onClick={(e) => { e.stopPropagation(); p.onList(path, value as unknown[]); }}>{p.listPath === path ? 'list ✓' : 'use as list'}</button>
        )}
      </div>
      {open && (
        <div class="kids">
          {shown.map(([k, v]) => <Tree key={k} value={v} path={childPath(path, k)} depth={depth + 1} label={k} mapped={p.mapped} listPath={p.listPath} onPick={p.onPick} onList={p.onList} />)}
          {shown.length < entries.length && <div class="leaf more" onClick={() => setAll(true)}>… {entries.length - shown.length} more</div>}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- this computer's connections

interface Db { engine: 'sqlite' | 'postgres' | 'mysql'; path?: string; host?: string; port?: number; database?: string; user?: string; password?: string; tls?: boolean }
interface OAuthAccount {
  flow: 'client' | 'code'; tokenUrl: string; authUrl?: string; clientId: string; clientSecret?: string; scope?: string; auth?: '' | 'body'; extra?: string;
  status?: { token: boolean; expires: number | null; refresh: boolean; at: number | null };
}
interface Conns {
  smtp: { host?: string; port?: number; security?: '' | 'starttls' | 'tls' | 'none'; user?: string; password?: string; from?: string };
  mqtt: { host?: string; port?: number; user?: string; password?: string };
  secrets: Record<string, string>;
  databases: Record<string, Db>;
  oauth: Record<string, OAuthAccount>;
  hookKey?: string;
  redirect?: string;
}

function Connections() {
  const [c, setC] = useState<Conns | null>(null);
  const [changed, setChanged] = useState(false);
  const [secrets, setSecrets] = useState<[string, string][]>([]);
  const load = (v: any) => { setC({ smtp: v.smtp ?? {}, mqtt: v.mqtt ?? {}, secrets: v.secrets ?? {}, databases: v.databases ?? {}, oauth: v.oauth ?? {}, hookKey: v.hookKey, redirect: v.redirect }); setSecrets(Object.entries(v.secrets ?? {})); setChanged(false); };
  useEffect(() => {
    api('/api/data/connections').then(load).catch(errorToast);
    // A sign-in in the browser finishes here.
    return live.on('oauth', () => api('/api/data/connections').then(load).catch(() => {}));
  }, []);
  if (!c) return <div class="small muted">Loading…</div>;
  const edit = (fn: (x: Conns) => void) => { const x = structuredClone(c); fn(x); setC(x); setChanged(true); };
  const save = async (extra: Record<string, unknown> = {}) => {
    try {
      load(await api('/api/data/connections', { ...c, secrets: Object.fromEntries(secrets.filter(([k]) => k.trim())), ...extra }));
      toast('Connections saved on this computer.');
    } catch (e) { errorToast(e); }
  };
  const testMail = async () => {
    const to = await promptBox('Send a test e-mail to', c.smtp.from || c.smtp.user || '');
    if (!to) return;
    if (changed) await save();
    try { await api('/api/data/send-test', { kind: 'email', to }); toast('Test e-mail sent.'); } catch (e) { errorToast(e); }
  };
  const testMqtt = async () => {
    if (changed) await save();
    try { await api('/api/data/send-test', { kind: 'mqtt', topic: 'openexhibit/test' }); toast('Published “hello from OpenExhibit” on openexhibit/test.'); } catch (e) { errorToast(e); }
  };
  return (
    <div>
      <div class="row"><h3 class="grow" style={{ margin: 0 }}>Connections</h3>{changed && <button class="primary small" onClick={() => save()}>Save</button>}</div>
      <p class="small muted">Kept on this computer only (not in the exhibit file), for “Send an e-mail”, “Publish an MQTT message”, MQTT sources and keys in web addresses.</p>
      <Section title="E-mail (mail server)" open={!!c.smtp.host}>
        <Field label="Server"><Text value={c.smtp.host ?? ''} onChange={(v) => edit((x) => (x.smtp.host = v.trim()))} placeholder="smtp.example.org" mono /></Field>
        <div class="row">
          <Field label="Port"><Num value={c.smtp.port ?? 587} min={1} max={65535} width={80} onChange={(v) => edit((x) => (x.smtp.port = v))} /></Field>
          <Field label="Security"><Select value={c.smtp.security ?? ''} onChange={(v) => edit((x) => (x.smtp.security = v))} options={[['', 'Automatic'], ['starttls', 'STARTTLS'], ['tls', 'TLS (port 465)'], ['none', 'None (local relay)']]} /></Field>
        </div>
        <Field label="User"><Text value={c.smtp.user ?? ''} onChange={(v) => edit((x) => (x.smtp.user = v.trim()))} /></Field>
        <Field label="Password"><input type="password" value={c.smtp.password ?? ''} onChange={(e) => edit((x) => (x.smtp.password = e.currentTarget.value))} /></Field>
        <Field label="From" hint="Leave empty to use the user."><Text value={c.smtp.from ?? ''} onChange={(v) => edit((x) => (x.smtp.from = v.trim()))} /></Field>
        <button class="small" onClick={testMail} disabled={!c.smtp.host}>Send a test e-mail…</button>
      </Section>
      <Section title="MQTT broker" open={!!c.mqtt.host}>
        <div class="row">
          <div class="grow"><Field label="Broker"><Text value={c.mqtt.host ?? ''} onChange={(v) => edit((x) => (x.mqtt.host = v.trim()))} placeholder="192.168.1.10" mono /></Field></div>
          <Field label="Port"><Num value={c.mqtt.port ?? 1883} min={1} max={65535} width={80} onChange={(v) => edit((x) => (x.mqtt.port = v))} /></Field>
        </div>
        <Field label="User"><Text value={c.mqtt.user ?? ''} onChange={(v) => edit((x) => (x.mqtt.user = v.trim()))} /></Field>
        <Field label="Password"><input type="password" value={c.mqtt.password ?? ''} onChange={(e) => edit((x) => (x.mqtt.password = e.currentTarget.value))} /></Field>
        <button class="small" onClick={testMqtt} disabled={!c.mqtt.host}>Publish a test message</button>
      </Section>
      <Section title={`Secrets${secrets.length ? ` (${secrets.length})` : ''}`} open={secrets.length > 0}>
        <p class="small muted">API keys and tokens. Use them in web addresses, headers and webhook actions as <code>{'{secret:name}'}</code>.</p>
        {secrets.map(([k, v], i) => (
          <div class="row" key={i} style={{ marginBottom: '4px' }}>
            <input type="text" class="mono" style={{ width: '110px' }} value={k} placeholder="name" onChange={(e) => { const s = [...secrets]; s[i] = [e.currentTarget.value.trim().replace(/[^A-Za-z0-9_-]/g, '-'), v]; setSecrets(s); setChanged(true); }} />
            <input type="password" class="grow" value={v} placeholder="value" onChange={(e) => { const s = [...secrets]; s[i] = [k, e.currentTarget.value]; setSecrets(s); setChanged(true); }} />
            <button class="small ghost" onClick={() => { setSecrets(secrets.filter((_, j) => j !== i)); setChanged(true); }}>✕</button>
          </div>
        ))}
        <button class="small" onClick={() => { setSecrets([...secrets, ['api-key', '']]); setChanged(true); }}>＋ Secret</button>
      </Section>
      <Databases c={c} edit={edit} save={save} changed={changed} />
      <OAuthAccounts c={c} edit={edit} save={save} changed={changed} reload={() => api('/api/data/connections').then(load).catch(errorToast)} />
      <Section title="Webhook key" open>
        <p class="small muted">Other systems add <code>?key=…</code> (or an <code>X-Hook-Key</code> header) when they call this computer's webhooks.</p>
        <div class="data-code mono">{c.hookKey}</div>
        <button class="small" onClick={async () => { if (await confirmBox('Make a new webhook key?', 'Systems that use the old key stop working until you give them the new one.', 'New key', true)) save({ newHookKey: true }); }}>New key…</button>
      </Section>
    </div>
  );
}

type ConnEdit = { c: Conns; edit: (fn: (x: Conns) => void) => void; save: () => Promise<void>; changed: boolean };

/** Free name for a new entry. */
const freeName = (base: string, taken: Record<string, unknown>) => { let n = base, k = 2; while (n in taken) n = `${base}-${k++}`; return n; };

function rename<T>(o: Record<string, T>, from: string, to: string): Record<string, T> {
  return Object.fromEntries(Object.entries(o).map(([k, v]) => [k === from ? to : k, v]));
}

function Databases(p: ConnEdit) {
  const { c, edit } = p;
  const names = Object.keys(c.databases);
  const test = async (name: string) => {
    if (p.changed) await p.save();
    try {
      const r = await api('/api/data/test', { source: { id: 'test', name, kind: 'sql', db: name, sql: 'SELECT 1 AS ok', format: 'json', interval: 0, maps: [] } });
      if (r.error) throw new Error(r.error);
      toast(`${name}: connected.`);
    } catch (e) { errorToast(e); }
  };
  return (
    <Section title={`Databases${names.length ? ` (${names.length})` : ''}`} open={names.length > 0}>
      <p class="small muted">For Database sources and “Write to a database”. Passwords stay on this computer.</p>
      {names.map((name) => {
        const db = c.databases[name];
        const set = (fn: (d: Db) => void) => edit((x) => fn(x.databases[name]));
        return (
          <div key={name} class="data-conn" data-name={name}>
            <div class="row">
              <input type="text" class="mono grow" value={name} onChange={(e) => { const n = e.currentTarget.value.trim().replace(/[^A-Za-z0-9_-]/g, '-'); if (n && !(n in c.databases)) edit((x) => (x.databases = rename(x.databases, name, n))); }} />
              <Select value={db.engine} onChange={(engine) => set((d) => (d.engine = engine))} options={[['sqlite', 'SQLite file'], ['postgres', 'PostgreSQL'], ['mysql', 'MySQL / MariaDB']]} />
              <button class="small ghost" title="Remove" onClick={() => edit((x) => { delete x.databases[name]; })}>✕</button>
            </div>
            {db.engine === 'sqlite' ? (
              <Field label="File on this computer"><Text value={db.path ?? ''} onChange={(v) => set((d) => (d.path = v.trim()))} mono placeholder="/home/museum/visits.db" /></Field>
            ) : (
              <>
                <div class="row">
                  <div class="grow"><Field label="Server"><Text value={db.host ?? ''} onChange={(v) => set((d) => (d.host = v.trim()))} mono placeholder="192.168.1.20" /></Field></div>
                  <Field label="Port"><Num value={db.port ?? (db.engine === 'postgres' ? 5432 : 3306)} min={1} max={65535} width={80} onChange={(v) => set((d) => (d.port = v))} /></Field>
                </div>
                <Field label="Database"><Text value={db.database ?? ''} onChange={(v) => set((d) => (d.database = v.trim()))} mono /></Field>
                <div class="row">
                  <div class="grow"><Field label="User"><Text value={db.user ?? ''} onChange={(v) => set((d) => (d.user = v.trim()))} /></Field></div>
                  <div class="grow"><Field label="Password"><input type="password" value={db.password ?? ''} onChange={(e) => set((d) => (d.password = e.currentTarget.value))} /></Field></div>
                </div>
                <label class="row small"><input type="checkbox" checked={!!db.tls} onChange={(e) => set((d) => (d.tls = e.currentTarget.checked))} /> Encrypted (TLS)</label>
              </>
            )}
            <button class="small" onClick={() => test(name)}>Test</button>
          </div>
        );
      })}
      <button class="small" onClick={() => edit((x) => { x.databases[freeName('museum-db', x.databases)] = { engine: 'postgres', host: '', port: 5432, database: '', user: '', password: '' }; })}>＋ Database</button>
    </Section>
  );
}

function OAuthAccounts(p: ConnEdit & { reload: () => void }) {
  const { c, edit } = p;
  const names = Object.keys(c.oauth);
  const until = (ms: number | null) => { if (!ms) return ''; const m = Math.round((ms - Date.now()) / 60000); return m <= 0 ? 'ran out' : m < 120 ? `${m} min left` : `${Math.round(m / 60)} h left`; };
  const signIn = async (name: string) => {
    if (p.changed) await p.save();
    try {
      const r = await api('/api/data/oauth/start', { name });
      await openExternal(r.url);
      toast('Sign in in the browser; this panel shows it when you come back.');
    } catch (e) { errorToast(e); }
  };
  const getToken = async (name: string) => {
    if (p.changed) await p.save();
    try { await api('/api/data/oauth/token', { name }); toast(`${name}: token received.`); p.reload(); } catch (e) { errorToast(e); }
  };
  const forget = async (name: string) => { try { await api('/api/data/oauth/forget', { name }); p.reload(); } catch (e) { errorToast(e); } };
  return (
    <Section title={`OAuth 2 accounts${names.length ? ` (${names.length})` : ''}`} open={names.length > 0}>
      <p class="small muted">For APIs that need one. Use the token in a header as <code>Authorization: Bearer {'{oauth:name}'}</code>; it is fetched and refreshed by itself.</p>
      {names.map((name) => {
        const a = c.oauth[name];
        const set = (fn: (x: OAuthAccount) => void) => edit((x) => fn(x.oauth[name]));
        const st = a.status;
        return (
          <div key={name} class="data-conn" data-name={name}>
            <div class="row">
              <input type="text" class="mono grow" value={name} onChange={(e) => { const n = e.currentTarget.value.trim().replace(/[^A-Za-z0-9_-]/g, '-'); if (n && !(n in c.oauth)) edit((x) => (x.oauth = rename(x.oauth, name, n))); }} />
              <button class="small ghost" title="Remove" onClick={() => edit((x) => { delete x.oauth[name]; })}>✕</button>
            </div>
            <Field label="Kind"><Select value={a.flow} onChange={(flow) => set((x) => (x.flow = flow))} options={[['client', 'Client credentials'], ['code', 'Sign-in (browser, PKCE)']]} /></Field>
            {a.flow === 'code' && <Field label="Sign-in address"><Text value={a.authUrl ?? ''} onChange={(v) => set((x) => (x.authUrl = v.trim()))} mono placeholder="https://…/authorize" /></Field>}
            <Field label="Token address"><Text value={a.tokenUrl ?? ''} onChange={(v) => set((x) => (x.tokenUrl = v.trim()))} mono placeholder="https://…/token" /></Field>
            <div class="row">
              <div class="grow"><Field label="Client ID"><Text value={a.clientId ?? ''} onChange={(v) => set((x) => (x.clientId = v.trim()))} mono /></Field></div>
              <div class="grow"><Field label={a.flow === 'code' ? 'Client secret (if any)' : 'Client secret'}><input type="password" value={a.clientSecret ?? ''} onChange={(e) => set((x) => (x.clientSecret = e.currentTarget.value))} /></Field></div>
            </div>
            <div class="row">
              <div class="grow"><Field label="Scope"><Text value={a.scope ?? ''} onChange={(v) => set((x) => (x.scope = v))} mono /></Field></div>
              <Field label="Client sends its secret"><Select value={a.auth ?? ''} onChange={(auth) => set((x) => (x.auth = auth))} options={[['', 'As a password (Basic)'], ['body', 'In the request']]} /></Field>
            </div>
            <Field label="More parameters" hint="name=value&name=value, sent with the token request (and the sign-in)."><Text value={a.extra ?? ''} onChange={(v) => set((x) => (x.extra = v.trim()))} mono placeholder="audience=…" /></Field>
            {a.flow === 'code' && c.redirect && <Field label="Address to register with the provider (redirect)"><div class="data-code mono">{c.redirect}</div></Field>}
            <div class="row">
              {a.flow === 'code' ? <button class="small primary" onClick={() => signIn(name)} disabled={!a.authUrl || !a.tokenUrl || !a.clientId}>Sign in…</button> : <button class="small primary" onClick={() => getToken(name)} disabled={!a.tokenUrl || !a.clientId}>Get a token</button>}
              {st?.token && <button class="small" onClick={() => forget(name)}>Sign out</button>}
              <span class="small muted">{st?.token ? `Signed in · ${until(st.expires)}${st.refresh ? ' · refreshes itself' : ''}` : 'Not signed in'}</span>
            </div>
          </div>
        );
      })}
      <button class="small" onClick={() => edit((x) => { x.oauth[freeName('account', x.oauth)] = { flow: 'client', tokenUrl: '', clientId: '', clientSecret: '', scope: '' }; })}>＋ Account</button>
    </Section>
  );
}
