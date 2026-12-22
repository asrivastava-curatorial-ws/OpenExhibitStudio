// Museum figures from the hub's records: visitors by day, hour and weekday; how long each component was
// online; how much each exhibit was used; issues opened, fixed and how fast; and visitor-form answers.
// Days are local calendar days.

import type { Count, HubData, Issue, Tracker, TrackerEntry } from './types';

export interface Range { from: number; to: number }

const pad = (n: number) => String(n).padStart(2, '0');
/** Local day as YYYY-MM-DD. */
export const dayKey = (ms: number) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };

/** The last `n` days up to `now` (from the start of the first day). */
export function lastDays(n: number, now = Date.now()): Range {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - (n - 1));
  return { from: d.getTime(), to: now };
}

/** Every local day of a range. */
export function days(r: Range): string[] {
  const out: string[] = [];
  const d = new Date(r.from);
  d.setHours(0, 0, 0, 0);
  while (d.getTime() <= r.to && out.length < 4000) {
    out.push(dayKey(d.getTime()));
    d.setDate(d.getDate() + 1);
  }
  return out;
}

const inRange = (at: number, r: Range) => at >= r.from && at <= r.to;

/** Visitors per day (every day of the range, 0 when none). */
export function visitorsByDay(counts: Count[], r: Range, counter = ''): [string, number][] {
  const m = new Map(days(r).map((d) => [d, 0]));
  for (const c of counts) if (inRange(c.at, r) && (!counter || c.counter === counter)) { const k = dayKey(c.at); if (m.has(k)) m.set(k, m.get(k)! + c.n); }
  return [...m.entries()];
}

/** Visitors by hour of the day (0–23), summed over the range. */
export function visitorsByHour(counts: Count[], r: Range, counter = ''): number[] {
  const out = new Array(24).fill(0);
  for (const c of counts) if (inRange(c.at, r) && (!counter || c.counter === counter)) out[new Date(c.at).getHours()] += c.n;
  return out;
}

/** Average visitors on each weekday (Sunday first), over the days of that weekday in the range. */
export function visitorsByWeekday(counts: Count[], r: Range, counter = ''): number[] {
  const sum = new Array(7).fill(0), n = new Array(7).fill(0);
  for (const d of days(r)) n[new Date(`${d}T12:00:00`).getDay()]++;
  for (const c of counts) if (inRange(c.at, r) && (!counter || c.counter === counter)) sum[new Date(c.at).getDay()] += c.n;
  return sum.map((s, k) => (n[k] ? s / n[k] : 0));
}

export const total = (counts: Count[], r: Range, counter = '') => counts.reduce((s, c) => s + (inRange(c.at, r) && (!counter || c.counter === counter) ? c.n : 0), 0);

/**
 * Share of the range a component was online (0–1), from its status changes; `null` when nothing is known.
 * Time before its first change counts only when that change came before the range.
 */
export function uptime(history: [number, boolean][] | undefined, r: Range): number | null {
  if (!history?.length) return null;
  const list = [...history].sort((a, b) => a[0] - b[0]);
  let state: boolean | null = null;
  let last = r.from, up = 0, known = 0;
  for (const [at, online] of list) {
    const t = Math.min(Math.max(at, r.from), r.to);
    if (state !== null) { known += t - last; if (state) up += t - last; }
    last = Math.max(last, t);
    state = online;
  }
  if (state !== null) { known += r.to - last; if (state) up += r.to - last; }
  return known > 0 ? up / known : null;
}

/** An exhibit computer's use over the range: visits (a visitor waking it) and presses, and by day. */
export function exhibitUse(use: Record<string, { visits: number; presses: number }> | undefined, r: Range) {
  let visits = 0, presses = 0;
  const byDay: [string, number][] = [];
  for (const d of days(r)) {
    const u = use?.[d];
    byDay.push([d, u?.visits ?? 0]);
    visits += u?.visits ?? 0;
    presses += u?.presses ?? 0;
  }
  return { visits, presses, byDay };
}

/** Issues over the range: opened, fixed (closed), open now, and the average hours from report to fix. */
export function issueStats(issues: Issue[], r: Range) {
  const opened = issues.filter((i) => i.created && inRange(i.created, r)).length;
  const fixed = issues.filter((i) => i.status === 'done' && i.closedAt && inRange(i.closedAt, r));
  const hours = fixed.filter((i) => i.created).map((i) => (i.closedAt! - i.created!) / 3600e3);
  return {
    opened, fixed: fixed.length, open: issues.filter((i) => i.status !== 'done').length,
    avgFixHours: hours.length ? hours.reduce((a, b) => a + b, 0) / hours.length : null,
  };
}

export type FieldSummary =
  | { kind: 'choices'; label: string; counts: [string, number][]; answered: number }
  | { kind: 'number'; label: string; avg: number; min: number; max: number; sum: number; answered: number; timer: boolean }
  | { kind: 'yesno'; label: string; yes: number; no: number }
  | { kind: 'text'; label: string; samples: string[]; answered: number };

/** A visitor form's answers over the range, field by field. */
export function trackerSummary(t: Tracker, entries: TrackerEntry[], r: Range): { count: number; fields: FieldSummary[] } {
  const list = entries.filter((e) => e.tracker === t.id && inRange(e.at, r));
  const fields: FieldSummary[] = t.fields.map((f) => {
    const vals = list.map((e) => e.values[f.id]).filter((v) => v !== undefined && v !== null);
    if (f.type === 'choice' || f.type === 'multi') {
      const m = new Map((f.options ?? []).map((o) => [o, 0]));
      for (const v of vals) for (const o of Array.isArray(v) ? v : [v]) if (m.has(o)) m.set(o, m.get(o)! + 1);
      return { kind: 'choices', label: f.label, counts: [...m.entries()], answered: vals.length };
    }
    if (f.type === 'yesno') return { kind: 'yesno', label: f.label, yes: vals.filter((v) => v === true).length, no: vals.filter((v) => v === false).length };
    if (f.type === 'text') return { kind: 'text', label: f.label, samples: vals.slice(-5).reverse().map(String), answered: vals.length };
    const nums = vals.map(Number).filter((x) => Number.isFinite(x));
    const sum = nums.reduce((a, b) => a + b, 0);
    return { kind: 'number', label: f.label, avg: nums.length ? sum / nums.length : 0, min: nums.length ? Math.min(...nums) : 0, max: nums.length ? Math.max(...nums) : 0, sum, answered: nums.length, timer: f.type === 'timer' };
  });
  return { count: list.length, fields };
}

/** One spreadsheet of the figures: visitors by day and counter, then each component's uptime and use. */
export function summaryCsv(d: HubData, r: Range): string {
  const cell = (t: string | number) => { const s = String(t); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const rows: (string | number)[][] = [['Visitors by day'], ['date', ...d.counters.map((c) => c.name), 'all']];
  const per = d.counters.map((c) => new Map(visitorsByDay(d.counts, r, c.id)));
  for (const day of days(r)) {
    const vals = per.map((m) => m.get(day) ?? 0);
    rows.push([day, ...vals, vals.reduce((a, b) => a + b, 0)]);
  }
  rows.push([], ['Components'], ['name', 'group', 'kind', 'online %', 'visits', 'presses']);
  for (const c of d.components) {
    const up = uptime(d.history[c.id], r);
    const u = c.kind === 'runner' ? exhibitUse(d.usage[c.id], r) : null;
    rows.push([c.name, c.group, c.kind, up === null ? '' : (up * 100).toFixed(1), u ? u.visits : '', u ? u.presses : '']);
  }
  const s = issueStats(d.issues, r);
  rows.push([], ['Issues'], ['opened', 'fixed', 'open now', 'average hours to fix'], [s.opened, s.fixed, s.open, s.avgFixHours === null ? '' : s.avgFixHours.toFixed(1)]);
  return '\ufeff' + rows.map((r) => r.map(cell).join(',')).join('\n') + '\n';
}
