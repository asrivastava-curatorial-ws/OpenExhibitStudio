import { describe, expect, it } from 'vitest';
import { dayKey, days, exhibitUse, issueStats, lastDays, summaryCsv, total, trackerSummary, uptime, visitorsByDay, visitorsByHour, visitorsByWeekday } from '../../src/hub/analytics';
import type { HubData, Tracker } from '../../src/hub/types';

const at = (d: string, h = 10, m = 0) => new Date(`${d}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00`).getTime();

describe('hub analytics', () => {
  const r = { from: at('2026-03-02', 0), to: at('2026-03-08', 23, 59) }; // Monday to Sunday
  const counts = [
    { counter: 'door', at: at('2026-03-02', 10), n: 5 },
    { counter: 'door', at: at('2026-03-02', 14), n: 3 },
    { counter: 'school', at: at('2026-03-04', 10), n: 40 },
    { counter: 'door', at: at('2026-03-08', 11), n: 12 },
    { counter: 'door', at: at('2026-03-08', 11), n: -2 },
    { counter: 'door', at: at('2026-03-09', 11), n: 99 }, // after the range
  ];

  it('lists the days of a range', () => {
    expect(days(r)).toEqual(['2026-03-02', '2026-03-03', '2026-03-04', '2026-03-05', '2026-03-06', '2026-03-07', '2026-03-08']);
    const l = lastDays(7, at('2026-03-08', 15));
    expect(dayKey(l.from)).toBe('2026-03-02');
    expect(days(l)).toHaveLength(7);
  });

  it('sums visitors by day, hour and weekday', () => {
    const byDay = visitorsByDay(counts, r);
    expect(byDay).toHaveLength(7);
    expect(byDay[0]).toEqual(['2026-03-02', 8]);
    expect(byDay[2]).toEqual(['2026-03-04', 40]);
    expect(byDay[6]).toEqual(['2026-03-08', 10]);
    expect(visitorsByDay(counts, r, 'door')[2]).toEqual(['2026-03-04', 0]);
    const hours = visitorsByHour(counts, r);
    expect(hours[10]).toBe(45);
    expect(hours[11]).toBe(10);
    expect(hours[14]).toBe(3);
    const wd = visitorsByWeekday(counts, r);
    expect(wd[1]).toBe(8); // one Monday
    expect(wd[0]).toBe(10); // one Sunday
    expect(total(counts, r)).toBe(58);
    expect(total(counts, r, 'school')).toBe(40);
  });

  it('works out uptime from status changes', () => {
    const day = { from: at('2026-03-02', 0), to: at('2026-03-03', 0) };
    // On from before the day, off at 06:00, on at 12:00: 18 of 24 hours.
    expect(uptime([[at('2026-03-01', 9), true], [at('2026-03-02', 6), false], [at('2026-03-02', 12), true]], day)).toBeCloseTo(0.75, 5);
    // First seen at noon (online): only the known half counts, all of it up.
    expect(uptime([[at('2026-03-02', 12), true]], day)).toBeCloseTo(1, 5);
    expect(uptime([], day)).toBeNull();
    expect(uptime(undefined, day)).toBeNull();
  });

  it('adds up exhibit use and issues', () => {
    const u = exhibitUse({ '2026-03-02': { visits: 10, presses: 70 }, '2026-03-05': { visits: 4, presses: 9 }, '2026-04-01': { visits: 100, presses: 1 } }, r);
    expect(u.visits).toBe(14);
    expect(u.presses).toBe(79);
    expect(u.byDay[3]).toEqual(['2026-03-05', 4]);
    const s = issueStats([
      { id: 'a', title: 'Lamp', details: '', priority: 'high', status: 'done', components: [], created: at('2026-03-02', 9), closedAt: at('2026-03-02', 15) },
      { id: 'b', title: 'Button', details: '', priority: 'normal', status: 'open', components: [], created: at('2026-03-03', 9) },
      { id: 'c', title: 'Old', details: '', priority: 'low', status: 'done', components: [], created: at('2026-02-01', 9), closedAt: at('2026-03-04', 9) },
    ], r);
    expect(s.opened).toBe(2);
    expect(s.fixed).toBe(2);
    expect(s.open).toBe(1);
    expect(s.avgFixHours).toBeCloseTo((6 + 31 * 24) / 2, 5);
  });

  it('summarises visitor forms', () => {
    const t: Tracker = { id: 't', name: 'Exit survey', fields: [
      { id: 'g', label: 'Group', type: 'choice', options: ['Family', 'School', 'Solo'] },
      { id: 'like', label: 'Liked', type: 'multi', options: ['Lights', 'Sound'] },
      { id: 'stay', label: 'Time', type: 'timer' },
      { id: 'back', label: 'Back?', type: 'yesno' },
      { id: 'say', label: 'Comment', type: 'text' },
    ] };
    const entries = [
      { id: '1', tracker: 't', at: at('2026-03-02'), values: { g: 'Family', like: ['Lights', 'Sound'], stay: 120, back: true, say: 'lovely' } },
      { id: '2', tracker: 't', at: at('2026-03-03'), values: { g: 'Family', like: ['Sound'], stay: 60, back: false } },
      { id: '3', tracker: 't', at: at('2026-03-04'), values: { g: 'Solo' } },
      { id: '4', tracker: 'other', at: at('2026-03-04'), values: { g: 'Solo' } },
    ];
    const s = trackerSummary(t, entries, r);
    expect(s.count).toBe(3);
    expect(s.fields[0]).toMatchObject({ kind: 'choices', counts: [['Family', 2], ['School', 0], ['Solo', 1]], answered: 3 });
    expect(s.fields[1]).toMatchObject({ kind: 'choices', counts: [['Lights', 1], ['Sound', 2]] });
    expect(s.fields[2]).toMatchObject({ kind: 'number', avg: 90, min: 60, max: 120, timer: true, answered: 2 });
    expect(s.fields[3]).toMatchObject({ kind: 'yesno', yes: 1, no: 1 });
    expect(s.fields[4]).toMatchObject({ kind: 'text', samples: ['lovely'], answered: 1 });
  });

  it('writes one summary spreadsheet', () => {
    const d = {
      counters: [{ id: 'door', name: 'Main door' }, { id: 'school', name: 'Schools' }], counts,
      components: [{ id: 'r1', name: 'Wind tunnel', group: 'Hall 1', kind: 'runner', host: 'x' }, { id: 'p1', name: 'Dome, "big"', group: 'Hall 1', kind: 'projector', host: 'y' }],
      history: { r1: [[at('2026-03-01'), true]] }, usage: { r1: { '2026-03-02': { visits: 3, presses: 8 } } }, issues: [],
    } as unknown as HubData;
    const csv = summaryCsv(d, r).split('\n');
    expect(csv[1]).toBe('date,Main door,Schools,all');
    expect(csv[2]).toBe('2026-03-02,8,0,8');
    expect(csv).toContain('Wind tunnel,Hall 1,runner,100.0,3,8');
    expect(csv).toContain('"Dome, ""big""",Hall 1,projector,,,');
  });
});
