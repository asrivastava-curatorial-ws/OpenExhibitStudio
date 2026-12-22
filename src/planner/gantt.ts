// Schedules: working days, when each task can start and must end (after the tasks it waits for), slack and the
// critical path; groups span their tasks.

import type { Schedule, Task } from '../shared/planner';

const DAY = 86400000;
export const parseDate = (s: string): number => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) : Date.UTC(2026, 0, 1);
};
export const fmtDate = (t: number): string => new Date(t).toISOString().slice(0, 10);

/** Whether a day is worked. */
export function isWorkday(s: Schedule, t: number): boolean {
  if (!s.workdays) return true;
  const wd = new Date(t).getUTCDay();
  return wd !== 0 && wd !== 6 && !s.holidays.includes(fmtDate(t));
}

/** Calendar days from a base, in working-day steps (index ↔ date). */
export class Calendar {
  private days: number[] = [];
  constructor(private s: Schedule, private base: number) {}
  /** The date of working day n (0 = the first working day on or after the base). */
  date(n: number): number {
    let t = this.days.length ? this.days[this.days.length - 1] + DAY : this.base;
    while (this.days.length <= n) {
      while (!isWorkday(this.s, t)) t += DAY;
      this.days.push(t);
      t += DAY;
    }
    return this.days[Math.max(0, n)];
  }
  /** The working-day index of a date (a day off counts as the next working day). */
  index(t: number): number {
    if (t <= this.base) return 0;
    let n = 0;
    while (this.date(n) < t) n++;
    return n;
  }
}

export interface Planned {
  /** Working-day indices: earliest start and finish, latest start and finish. */
  es: number; ef: number; ls: number; lf: number;
  slack: number;
  critical: boolean;
  start: string;
  /** The last working day of the task (a milestone: its day). */
  end: string;
  /** Waits for a task that waits for it (a loop). */
  loop?: boolean;
}

/** When everything happens: each task starts on its planned day or when what it waits for is done, whichever is
 *  later; groups span their tasks; slack is how far a task can slip without moving the end. */
export function plan(s: Schedule): { tasks: Map<string, Planned>; cal: Calendar; start: number; end: number } {
  const real = s.tasks;
  const base = Math.min(...real.map((t) => parseDate(t.start)), parseDate(real[0]?.start ?? '2026-01-01'));
  const cal = new Calendar(s, base);
  const byId = new Map(real.map((t) => [t.id, t]));
  const kids = (id: string) => real.filter((t) => t.parent === id);
  // A group's own waits apply to its tasks.
  const waitsOf = (t: Task): string[] => {
    const out = [...t.after];
    for (let p = t.parent ? byId.get(t.parent) : undefined, guard = 0; p && guard < 20; p = p.parent ? byId.get(p.parent) : undefined, guard++) out.push(...p.after);
    return out.filter((x) => byId.has(x) && x !== t.id);
  };
  const leaf = real.filter((t) => !t.group);
  // Waiting for a group means waiting for all its tasks.
  const expand = (ids: string[]): string[] => ids.flatMap((id) => { const t = byId.get(id)!; return t.group ? expand(kids(id).map((k) => k.id)) : [id]; });
  const es = new Map<string, number>(), ef = new Map<string, number>();
  const state = new Map<string, number>(), loops = new Set<string>();
  const forward = (t: Task): number => {
    if (ef.has(t.id)) return ef.get(t.id)!;
    if (state.get(t.id) === 1) { loops.add(t.id); return cal.index(parseDate(t.start)); }
    state.set(t.id, 1);
    let start = cal.index(parseDate(t.start));
    for (const w of expand(waitsOf(t))) {
      const dep = byId.get(w)!;
      // A milestone is done on its day; the next task starts the day after a task's last day.
      start = Math.max(start, forward(dep));
    }
    const days = Math.max(0, t.days);
    es.set(t.id, start);
    ef.set(t.id, start + days);
    state.set(t.id, 2);
    return start + days;
  };
  for (const t of leaf) forward(t);
  // Groups span their tasks.
  const span = (id: string): [number, number] => {
    const ch = kids(id);
    let a = Infinity, b = -Infinity;
    for (const c of ch) { const [x, y] = c.group ? span(c.id) : [es.get(c.id)!, ef.get(c.id)!]; a = Math.min(a, x); b = Math.max(b, y); }
    return isFinite(a) ? [a, b] : [cal.index(parseDate(byId.get(id)!.start)), cal.index(parseDate(byId.get(id)!.start))];
  };
  for (const t of real) if (t.group) { const [a, b] = span(t.id); es.set(t.id, a); ef.set(t.id, b); }
  const end = Math.max(0, ...leaf.map((t) => ef.get(t.id)!));
  // Backward: the latest each task can finish without moving the end.
  const lf = new Map<string, number>();
  const succ = new Map<string, string[]>();
  for (const t of leaf) for (const w of expand(waitsOf(t))) succ.set(w, [...(succ.get(w) ?? []), t.id]);
  const order = [...leaf].sort((a, b) => ef.get(b.id)! - ef.get(a.id)!);
  for (let pass = 0; pass < 3; pass++) for (const t of order) {
    const ss = succ.get(t.id) ?? [];
    const v = ss.length ? Math.min(...ss.map((x) => (lf.get(x) ?? end) - Math.max(0, byId.get(x)!.days))) : end;
    lf.set(t.id, v);
  }
  const out = new Map<string, Planned>();
  for (const t of real) {
    const a = es.get(t.id)!, b = ef.get(t.id)!;
    const late = t.group ? b : lf.get(t.id) ?? end;
    const slack = t.group ? 0 : Math.max(0, late - b);
    const days = b - a;
    out.set(t.id, {
      es: a, ef: b, ls: late - days, lf: late, slack, critical: !t.group && slack === 0 && end > 0,
      start: fmtDate(cal.date(a)), end: fmtDate(cal.date(Math.max(a, b - 1))), loop: loops.has(t.id) || undefined,
    });
  }
  return { tasks: out, cal, start: base, end: cal.date(Math.max(0, end - 1)) };
}

/** A group's done share, from its tasks weighted by their days. */
export function groupDone(s: Schedule, id: string): number {
  const ch = s.tasks.filter((t) => t.parent === id);
  let w = 0, d = 0;
  for (const c of ch) {
    const days = c.group ? 1 : Math.max(1, c.days);
    w += days;
    d += days * (c.group ? groupDone(s, c.id) : c.done);
  }
  return w ? Math.round(d / w) : 0;
}

/** Tasks in outline order: each group followed by its tasks (indented by depth). */
export function outline(s: Schedule): { t: Task; depth: number }[] {
  const out: { t: Task; depth: number }[] = [];
  const walk = (parent: string | undefined, depth: number, guard: Set<string>) => {
    for (const t of s.tasks.filter((x) => (x.parent ?? undefined) === parent)) {
      if (guard.has(t.id)) continue;
      guard.add(t.id);
      out.push({ t, depth });
      if (t.group) walk(t.id, depth + 1, guard);
    }
  };
  walk(undefined, 0, new Set());
  // Tasks whose parent is missing still show.
  for (const t of s.tasks) if (!out.some((o) => o.t.id === t.id)) out.push({ t, depth: 0 });
  return out;
}

export function scheduleCsv(s: Schedule): string {
  const p = plan(s);
  const esc = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const rows = [['Task', 'Start', 'End', 'Working days', 'Done %', 'Waits for', 'Who', 'Slack (days)', 'Critical']];
  for (const { t, depth } of outline(s)) {
    const q = p.tasks.get(t.id)!;
    rows.push([`${'  '.repeat(depth)}${t.name}`, q.start, q.end, String(t.group ? q.ef - q.es : t.days), String(t.group ? groupDone(s, t.id) : t.done), t.after.map((a) => s.tasks.find((x) => x.id === a)?.name ?? '').filter(Boolean).join('; '), t.who ?? '', String(q.slack), q.critical ? 'yes' : '']);
  }
  return rows.map((r) => r.map(esc).join(',')).join('\n') + '\n';
}
