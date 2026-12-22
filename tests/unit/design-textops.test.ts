import { describe, test, expect } from 'vitest';
import { insert, remove, split, format, formatOf, textOf, step, find, replaceAll, changeCase, paraText } from '../../src/design/textops';
import { parasOf } from '../../src/shared/design';

describe('editing text', () => {
  test('insert, split and remove across paragraphs', () => {
    const ps = parasOf('Hello world');
    let at = insert(ps, [0, 5], ',');
    expect(paraText(ps[0])).toBe('Hello, world');
    expect(at).toEqual([0, 6]);
    split(ps, [0, 6]);
    expect(ps.map(paraText)).toEqual(['Hello,', ' world']);
    at = insert(ps, [1, 6], '!\nBye');
    expect(ps.map(paraText)).toEqual(['Hello,', ' world!', 'Bye']);
    expect(at).toEqual([2, 3]);
    const c = remove(ps, [0, 5], [2, 0]);
    expect(c).toEqual([0, 5]);
    expect(ps.map(paraText)).toEqual(['HelloBye']);
  });
  test('formatting a range splits and merges runs', () => {
    const ps = parasOf('abcdef', { size: 10 });
    format(ps, [0, 2], [0, 4], { weight: 700 });
    expect(ps[0].runs.map((r) => r.text)).toEqual(['ab', 'cd', 'ef']);
    expect(ps[0].runs[1].props).toEqual({ size: 10, weight: 700 });
    expect(formatOf(ps, [0, 2], [0, 4]).weight).toBe(700);
    expect(formatOf(ps, [0, 0], [0, 4]).weight).toBeUndefined();
    format(ps, [0, 0], [0, 6], { weight: 700 });
    expect(ps[0].runs.length).toBe(1);
    // Typing after bold text is bold.
    insert(ps, [0, 6], 'g');
    expect(ps[0].runs.length).toBe(1);
    expect(textOf(ps, [0, 1], [0, 3])).toBe('bc');
  });
  test('steps, words, find, replace and case', () => {
    const ps = parasOf('one two\nthree');
    expect(step(ps, [0, 7], 1)).toEqual([1, 0]);
    expect(step(ps, [1, 0], -1)).toEqual([0, 7]);
    expect(step(ps, [0, 0], 1, true)).toEqual([0, 4]);
    expect(step(ps, [0, 7], -1, true)).toEqual([0, 4]);
    expect(find(ps, 'T')).toEqual([[0, 4], [1, 0]]);
    expect(replaceAll(ps, 'two', '2')).toBe(1);
    expect(paraText(ps[0])).toBe('one 2');
    changeCase(ps, [0, 0], [1, 5], 'title');
    expect(ps.map(paraText)).toEqual(['One 2', 'Three']);
    changeCase(ps, [0, 0], [1, 5], 'upper');
    expect(ps.map(paraText)).toEqual(['ONE 2', 'THREE']);
  });
  test('surrogate pairs step as one character', () => {
    const ps = parasOf('a😀b');
    expect(step(ps, [0, 1], 1)).toEqual([0, 3]);
    expect(step(ps, [0, 3], -1)).toEqual([0, 1]);
  });
});
