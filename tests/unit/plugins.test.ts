import { describe, expect, it } from 'vitest';
import { slugOf, templateFiles } from '../../src/studio/plugin-template';
import { usedPlugins } from '../../src/studio/plugin-use';

describe('plug-in packages', () => {
  it('makes ids from names', () => {
    expect(slugOf('Museum tools')).toBe('museum-tools');
    expect(slugOf('  Lamp & Clock 2! ')).toBe('lamp-clock-2');
    const odd = slugOf('ॐ');
    expect(odd).toMatch(/^plugin-[a-z0-9]+$/);
  });

  it('writes a template whose manifest names files it contains', () => {
    const files = templateFiles('demo-pack', 'Demo pack');
    const m = JSON.parse(files['plugin.json']);
    expect(m.id).toBe('demo-pack');
    expect(m.name).toBe('Demo pack');
    expect(m.api).toBe(1);
    for (const f of [m.main, m.studio, ...m.shaders]) expect(files[f], f).toBeTruthy();
    expect(files['main.js']).toContain('export function activate(oex)');
    expect(files['shaders/scanlines.fs']).toContain('"NAME": "inputImage"');
    expect(files['README.md']).toContain('demo-pack');
  });

  it('finds the plug-ins an exhibit uses', () => {
    const d: any = {
      scenes: [{ layers: [{ type: 'plugin', props: { plugin: 'pkg:clock-pack/clock', config: {} } }] }],
      compositions: [{ layers: [{ effects: [{ id: 'plugin:fx-pack:glow' }] }] }],
      rules: [{ do: [{ type: 'plugin', plugin: 'beeps/beep', params: {} }] }],
      networks: [{ ops: [{ id: 'a', type: 'nodes-pack.wave' }, { id: 'b', type: 'noise' }] }],
      plugins: [{ id: 'pkg:unused', kind: 'package', manifest: { id: 'unused', name: 'U' } }],
    };
    expect([...usedPlugins(d, ['nodes-pack', 'unused'])].sort()).toEqual(['beeps', 'clock-pack', 'fx-pack', 'nodes-pack']);
  });
});
