import { describe, expect, it } from 'vitest';
import { interpolate } from '../../src/engine/text';
import { valueAt } from '../../src/shared/datapath';

describe('outside data paths', () => {
  const vars = { weather: { main: { temp: 24.456 } }, news: [{ title: 'A' }, { title: 'B' }], n: 3 };
  it('reads paths like the core', () => {
    expect(valueAt({ rows: [{ a: 1 }, { a: 2 }] }, 'rows[-1].a')).toBe(2);
    expect(valueAt({ rss: { channel: [{ title: 'x' }] } }, 'rss.channel.title')).toBe('x');
    expect(valueAt({ a: 1 }, 'b.c')).toBeUndefined();
    expect(valueAt([5, 6], '[1]')).toBe(6);
  });
  it('fills placeholders with paths and leaves other braces alone', () => {
    expect(interpolate('{weather.main.temp} °C', vars)).toBe('24.456 °C');
    expect(interpolate('{news[0].title}|{news[].title}|{news}', vars)).toBe('A|A\nB|2');
    expect(interpolate('{"a": {n}}', vars)).toBe('{"a": 3}');
  });
});
