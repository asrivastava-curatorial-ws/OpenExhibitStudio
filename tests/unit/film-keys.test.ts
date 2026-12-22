import { describe, expect, it } from 'vitest';
import { KEY_ACTIONS, actionsOn, clashes, comboOf, keyOverrides, keysFor } from '../../src/studio/film/keys';

const ev = (code: string, key: string, mods: Partial<Record<'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey', boolean>> = {}) =>
  ({ code, key, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...mods }) as KeyboardEvent;

describe('film keyboard', () => {
  it('names key combinations by their place on the keyboard', () => {
    expect(comboOf(ev('KeyT', 't', { ctrlKey: true }))).toBe('Ctrl+T');
    expect(comboOf(ev('KeyT', '†', { metaKey: true, altKey: true }))).toBe('Ctrl+Alt+T');
    expect(comboOf(ev('Digit3', '#', { shiftKey: true }))).toBe('Shift+3');
    expect(comboOf(ev('Comma', '<', { shiftKey: true }))).toBe('Shift+,');
    expect(comboOf(ev('ArrowLeft', 'ArrowLeft'))).toBe('Left');
    expect(comboOf(ev('Space', ' '))).toBe('Space');
    expect(comboOf(ev('F12', 'F12', { shiftKey: true }))).toBe('Shift+F12');
    expect(comboOf(ev('ShiftLeft', 'Shift', { shiftKey: true }))).toBeNull();
  });

  it('has unique action ids and no clashes among the defaults', () => {
    const ids = KEY_ACTIONS.map((a) => a.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const a of KEY_ACTIONS) for (const k of a.keys) expect(clashes(a.id, k).map((x) => x.id)).toEqual([]);
  });

  it('puts the page’s own actions first and follows changed keys', () => {
    expect(actionsOn('Right', 'photo').map((a) => a.id)).toEqual(['photo-next', 'frame-forward']);
    expect(actionsOn('Right', 'edit').map((a) => a.id)).toEqual(['frame-forward']);
    expect(actionsOn('2', 'edit').map((a) => a.id)).toEqual(['angle-2']);
    expect(actionsOn('2', 'colour')).toEqual([]);
    keyOverrides.value = { 'add-marker': ['M', 'Ctrl+Shift+M'] };
    expect(keysFor('add-marker')).toEqual(['M', 'Ctrl+Shift+M']);
    expect(actionsOn('Ctrl+Shift+M', 'edit').map((a) => a.id)).toEqual(['add-marker']);
    expect(clashes('play', 'Ctrl+Shift+M').map((a) => a.id)).toEqual(['add-marker']);
    keyOverrides.value = {};
  });
});
