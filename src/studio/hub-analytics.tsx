// The museum's figures over a period: visitors (by day, hour and weekday, by counter), how much each
// exhibit was used, how long each component was online, issues opened and fixed, and the answers to
// visitor forms. Every chart has its numbers as a table too, and the whole summary downloads as a
// spreadsheet.

import { useMemo, useState } from 'preact/hooks';
import { saveFile } from '../shared/api';
import { Empty, Tabs, errorToast } from '../ui/kit';
import { clock, type HubData } from '../hub/types';
import { days, exhibitUse, issueStats, lastDays, summaryCsv, total, trackerSummary, uptime, visitorsByDay, visitorsByHour, visitorsByWeekday, type Range } from '../hub/analytics';
import { ICON } from './hub';

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const n0 = (x: number) => Math.round(x).toLocaleString();
const n1 = (x: number) => (Math.round(x * 10) / 10).toLocaleString();
/** Small averages keep two decimals. */
const avg = (x: number) => (x > 0 && x < 1 ? x.toFixed(2) : n1(x));
/** A time from hours: minutes, hours or days. */
const howLong = (h: number) => (h < 1 ? `${Math.max(1, Math.round(h * 60))} min` : h < 48 ? `${n1(h)} h` : `${n1(h / 24)} days`);
const shortDay = (k: string) => new Date(`${k}T12:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });

/** Columns from one baseline (one series): a tooltip per column, the highest labelled, a few axis labels. */
function Columns(p: { data: [string, number][]; fmt?: (v: number) => string; label?: (k: string) => string; title: string; table: boolean }) {
  const [hover, setHover] = useState(-1);
  const fmt = p.fmt ?? n0;
  const label = p.label ?? ((k: string) => k);
  if (p.table) return <DataTable title={p.title} head={['', 'Value']} rows={p.data.map(([k, v]) => [label(k), fmt(v)])} />;
  const max = Math.max(...p.data.map((d) => d[1]), 0);
  const top = p.data.findIndex((d) => d[1] === max && max > 0);
  const ticks = p.data.length <= 12 ? p.data.map((_, k) => k) : [0, Math.floor((p.data.length - 1) / 2), p.data.length - 1];
  return (
    <figure class="hub-chart" aria-label={p.title}>
      <figcaption>{p.title}</figcaption>
      <div class="hub-cols" onMouseLeave={() => setHover(-1)}>
        {p.data.map(([k, v], i) => (
          <div key={k} class={`hub-col${hover === i ? ' hot' : ''}`} onMouseEnter={() => setHover(i)}>
            {i === top && <span class="hub-col-v">{fmt(v)}</span>}
            <div class="hub-col-bar" style={{ height: `${max ? (v / max) * 100 : 0}%` }} />
            {hover === i && <div class="hub-tip"><b>{label(k)}</b><span>{fmt(v)}</span></div>}
          </div>
        ))}
      </div>
      <div class="hub-cols-axis">{p.data.map(([k], i) => <span key={k}>{ticks.includes(i) ? label(k) : ''}</span>)}</div>
    </figure>
  );
}

/** Horizontal bars, one row each: the name, the bar and its one number at the tip. */
function Bars(p: { rows: { name: string; value: number | null; text: string; tip?: string }[]; max?: number; title: string; table: boolean }) {
  if (p.table) return <DataTable title={p.title} head={['', 'Value']} rows={p.rows.map((r) => [r.name, r.text])} />;
  const max = p.max ?? Math.max(...p.rows.map((r) => r.value ?? 0), 0);
  return (
    <figure class="hub-chart" aria-label={p.title}>
      <figcaption>{p.title}</figcaption>
      <div class="hub-hbars">
        {p.rows.map((r) => (
          <div key={r.name} class="hub-hbar" title={r.tip ?? `${r.name}: ${r.text}`}>
            <span class="hub-hbar-name">{r.name}</span>
            <span class="hub-hbar-track">{r.value !== null && <span class="hub-hbar-fill" style={{ width: `${max ? (r.value / max) * 100 : 0}%` }} />}<span class="hub-hbar-v">{r.text}</span></span>
          </div>
        ))}
      </div>
    </figure>
  );
}

function DataTable(p: { title: string; head: string[]; rows: (string | number)[][] }) {
  return (
    <figure class="hub-chart">
      <figcaption>{p.title}</figcaption>
      <table class="hub-table compact"><thead><tr>{p.head.map((h, k) => <th key={k}>{h}</th>)}</tr></thead><tbody>{p.rows.map((r, k) => <tr key={k}>{r.map((c, j) => <td key={j}>{c}</td>)}</tr>)}</tbody></table>
    </figure>
  );
}

function Tile(p: { label: string; value: string; note?: string }) {
  return <div class="hub-tile"><div class="small muted">{p.label}</div><div class="hub-tile-n">{p.value}</div>{p.note && <div class="small muted">{p.note}</div>}</div>;
}

export function Analytics(p: { d: HubData }) {
  const { d } = p;
  const [span, setSpan] = useState<'7' | '30' | '90' | '365'>('30');
  const [counter, setCounter] = useState('');
  const [table, setTable] = useState(false);
  const r: Range = useMemo(() => lastDays(Number(span)), [span, d]);
  const closed = new Set(d.closed);
  const byDay = visitorsByDay(d.counts, r, counter);
  const open = byDay.filter(([k]) => !closed.has(k));
  const sum = total(d.counts, r, counter);
  const best = byDay.reduce((a, b) => (b[1] > a[1] ? b : a), ['', 0] as [string, number]);
  const issues = issueStats(d.issues, r);
  const runners = d.components.filter((c) => c.kind === 'runner');
  const use = runners.map((c) => ({ c, u: exhibitUse(d.usage[c.id], r) }));
  const visits = use.reduce((s, x) => s + x.u.visits, 0);
  const up = d.components.map((c) => ({ c, up: uptime(d.history[c.id], r) }));
  const save = async () => {
    try { await saveFile(`museum-figures-${days(r)[0]}.csv`, new Blob([summaryCsv(d, r)], { type: 'text/csv' }), [{ name: 'Spreadsheet (CSV)', ext: ['csv'] }]); } catch (e) { errorToast(e); }
  };
  return (
    <div class="scroll" style={{ padding: '14px', height: '100%' }}>
      <div class="hub-narrow">
        <div class="row wrap">
          <Tabs value={span} onChange={setSpan} tabs={[['7', '7 days'], ['30', '30 days'], ['90', '90 days'], ['365', 'A year']]} />
          {d.counters.length > 1 && (
            <select value={counter} onChange={(e) => setCounter(e.currentTarget.value)}>
              <option value="">All counters</option>
              {d.counters.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          )}
          <span class="spacer" />
          <button class={table ? 'on' : ''} onClick={() => setTable(!table)}>{table ? 'Charts' : 'Tables'}</button>
          <button onClick={save}>Download summary (CSV)</button>
        </div>

        <div class="hub-tiles">
          <Tile label="Visitors" value={n0(sum)} note={`${avg(open.length ? sum / open.length : 0)} a day (open days)`} />
          <Tile label="Busiest day" value={best[1] ? n0(best[1]) : '–'} note={best[1] ? shortDay(best[0]) : 'no counts yet'} />
          <Tile label="Exhibit visits" value={n0(visits)} note={`${runners.length} exhibit computer${runners.length === 1 ? '' : 's'}`} />
          <Tile label="Issues fixed" value={`${issues.fixed} of ${issues.opened}`} note={issues.avgFixHours === null ? `${issues.open} open now` : `${howLong(issues.avgFixHours)} to fix · ${issues.open} open`} />
        </div>

        <h3>Visitors</h3>
        {d.counters.length ? (
          <>
            <Columns title="Visitors a day" data={byDay} label={shortDay} table={table} />
            <div class="grid2">
              <Columns title="By hour of the day (all days)" data={visitorsByHour(d.counts, r, counter).map((v, h) => [`${h}:00`, v])} table={table} />
              <Columns title="Average by weekday" data={visitorsByWeekday(d.counts, r, counter).map((v, k) => [WEEKDAYS[k], v])} fmt={avg} table={table} />
            </div>
            {!counter && d.counters.length > 1 && <Bars title="By counter" rows={d.counters.map((c) => { const v = total(d.counts, r, c.id); return { name: c.name, value: v, text: n0(v) }; })} table={table} />}
          </>
        ) : <Empty>Add visitor counters (Visitors) to see visitors here.</Empty>}

        <h3>Exhibits</h3>
        {runners.length ? (
          <div class="grid2">
            <Bars title="Visits (a visitor waking the exhibit)" rows={use.map(({ c, u }) => ({ name: c.name, value: u.visits, text: n0(u.visits), tip: `${c.name}: ${n0(u.visits)} visits, ${n0(u.presses)} presses` }))} table={table} />
            <Bars title="Presses (buttons, hotspots)" rows={use.map(({ c, u }) => ({ name: c.name, value: u.presses, text: n0(u.presses) }))} table={table} />
          </div>
        ) : <Empty>Exhibit computers report their use once they are components of the hub.</Empty>}

        <h3>Online</h3>
        {d.components.length ? (
          <Bars title="Share of the time online" max={1} rows={up.map(({ c, up }) => ({ name: `${ICON[c.kind]} ${c.name}`, value: up, text: up === null ? 'not known yet' : `${n1(up * 100)} %` }))} table={table} />
        ) : <Empty>No components yet.</Empty>}

        {d.trackers.length > 0 && <h3>Visitor forms</h3>}
        {d.trackers.map((t) => {
          const s = trackerSummary(t, d.entries, r);
          return (
            <div key={t.id} class="hub-form-sum">
              <div class="row"><b class="grow">{t.name}</b><span class="small muted">{s.count} answer{s.count === 1 ? '' : 's'}</span></div>
              {s.count === 0 ? <p class="hint">No answers in this period.</p> : (
                <div class="grid2">
                  {s.fields.map((f, k) => {
                    if (f.kind === 'choices') return <Bars key={k} title={f.label} rows={f.counts.map(([o, n]) => ({ name: o, value: n, text: `${n0(n)}${f.answered ? ` · ${Math.round((n / f.answered) * 100)} %` : ''}` }))} table={table} />;
                    if (f.kind === 'yesno') return <Bars key={k} title={f.label} rows={[{ name: 'Yes', value: f.yes, text: n0(f.yes) }, { name: 'No', value: f.no, text: n0(f.no) }]} table={table} />;
                    if (f.kind === 'number') return <Tile key={k} label={f.label} value={f.timer ? clock(f.avg) : n1(f.avg)} note={`average of ${f.answered} · ${f.timer ? `${clock(f.min)}–${clock(f.max)}` : `${n1(f.min)}–${n1(f.max)}, total ${n1(f.sum)}`}`} />;
                    return <div key={k} class="hub-chart"><figcaption>{f.label} ({f.answered})</figcaption>{f.samples.map((x, j) => <div key={j} class="small">“{x}”</div>)}</div>;
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
