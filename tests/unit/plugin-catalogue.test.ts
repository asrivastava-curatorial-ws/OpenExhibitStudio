import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { clock, untilTime } from '../../plugin-catalogue/countdown/main.js';
import { tickerText } from '../../plugin-catalogue/news-ticker/main.js';
import { spans, status } from '../../plugin-catalogue/opening-hours/main.js';

describe('the example plug-in catalogue', () => {
  it('counts down', () => {
    expect(clock(0)).toBe('0:00');
    expect(clock(59.2)).toBe('1:00');
    expect(clock(3725)).toBe('1:02:05');
    const now = new Date(2026, 11, 20, 15, 30, 0);
    expect(untilTime('16:00', now)).toBe(1800);
    expect(untilTime('15:00', now)).toBe(23.5 * 3600);
  });

  it('runs a list of headlines', () => {
    const c = { list: 'news', field: 'title', separator: '|', text: 'Fallback' };
    expect(tickerText(c, { news: [{ title: 'Comet tonight' }, { title: '' }, { title: 'Hall 2 opens' }] })).toBe('Comet tonight   |   Hall 2 opens');
    expect(tickerText(c, { news: [] })).toBe('Fallback');
    expect(tickerText({ ...c, list: 'lines' }, { lines: 'One\nTwo' })).toBe('One   |   Two');
  });

  it('knows the opening hours', () => {
    expect(spans('10:00-13:00, 14:00-18:00')).toEqual([[600, 780], [840, 1080]]);
    expect(spans('closed')).toEqual([]);
    const s = { monday: '10:00-13:00, 14:00-18:00', closedDays: '2026-12-25' };
    const mon = new Date(2026, 11, 21, 12, 30);
    expect(status(s, mon)).toEqual({ open: true, opens: '10:00', closes: '18:00', minutes_left: 30, today: '10:00-13:00, 14:00-18:00' });
    expect(status(s, new Date(2026, 11, 21, 13, 30))).toMatchObject({ open: false, minutes_left: 30 });
    expect(status(s, new Date(2026, 11, 21, 19, 0))).toMatchObject({ open: false, minutes_left: -1 });
    expect(status({ ...s, friday: '09:00-17:00' }, new Date(2026, 11, 25, 11, 0))).toMatchObject({ open: false, today: 'closed' });
  });

  it('lists every package with its true SHA-256 and permissions', () => {
    const cat = JSON.parse(readFileSync('public/plugin-catalogue/catalogue.json', 'utf8'));
    const ids = readdirSync('plugin-catalogue').filter((d) => existsSync(`plugin-catalogue/${d}/plugin.json`)).sort();
    expect(cat.plugins.map((p: any) => p.id)).toEqual(ids);
    for (const p of cat.plugins) {
      const bytes = readFileSync(`public/plugin-catalogue/${p.url}`);
      expect(createHash('sha256').update(bytes).digest('hex'), p.id).toBe(p.sha256);
      const m = JSON.parse(readFileSync(`plugin-catalogue/${p.id}/plugin.json`, 'utf8'));
      expect(p.permissions, p.id).toEqual(m.permissions);
      expect(p.version, p.id).toBe(m.version);
    }
  });
});
