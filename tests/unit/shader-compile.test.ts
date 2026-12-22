// Every built-in effect, shader generator and node TOP shader compiles as GLSL ES 1.0. Needs glslangValidator
// (Debian/Ubuntu: glslang-tools); skipped where it is not installed.

import { describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EFFECTS, fxSource } from '../../src/engine/live/effects';
import { GENERATORS, genSource } from '../../src/engine/live/generators';
import { SHADER_TOP_SOURCES } from '../../src/engine/nodes/tops';

const have = spawnSync('glslangValidator', ['--version']).status === 0;

function check(name: string, source: string, version = '100'): string {
  const dir = mkdtempSync(join(tmpdir(), 'oex-glsl-'));
  try {
    const f = join(dir, `${name}.frag`);
    writeFileSync(f, `#version ${version}\n${source}`);
    execFileSync('glslangValidator', ['-S', 'frag', f], { stdio: 'pipe' });
    return '';
  } catch (e: any) {
    return `${name}: ${String(e.stdout ?? e.message).split('\n').filter((l) => /ERROR/.test(l)).slice(0, 3).join(' | ')}`;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe.skipIf(!have)('shaders compile', () => {
  it('effects', () => {
    const errors = EFFECTS.filter((d) => !d.program && !d.custom).map((d) => check(`fx-${d.id}`, fxSource(d))).filter(Boolean);
    expect(errors).toEqual([]);
  });
  it('generators', () => {
    const errors = GENERATORS.filter((d) => d.glsl && !d.program).map((d) => check(`gen-${d.id}`, genSource(d))).filter(Boolean);
    expect(errors).toEqual([]);
  });
  it('node TOPs', async () => {
    // The layers first, as in the app; then every operator module (they add their shaders when they load).
    await import('../../src/engine/layers/index');
    await import('../../src/engine/nodes/index');
    expect(SHADER_TOP_SOURCES.length).toBeGreaterThan(40);
    const errors = SHADER_TOP_SOURCES.map((s) => check(`top-${s.type.replace(/[^\w]/g, '_')}`, s.source)).filter(Boolean);
    expect(errors).toEqual([]);
  });
  it('POPs and GLSL 3 TOPs', async () => {
    const { POP_SOURCES } = await import('../../src/engine/nodes/pops');
    const { GLSL3_TOP_SOURCES } = await import('../../src/engine/nodes/tops3');
    expect(POP_SOURCES.length).toBeGreaterThan(10);
    const errors = [...POP_SOURCES, ...GLSL3_TOP_SOURCES].map((s) => check(`pop-${s.type}`, s.source, '300 es')).filter(Boolean);
    expect(errors).toEqual([]);
  });
});
