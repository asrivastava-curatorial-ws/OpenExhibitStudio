// docs/NODE-OPERATORS.md lists every node operator from the code, so it cannot fall behind.
// UPDATE_DOCS=1 npx vitest run tests/unit/node-reference.test.ts rewrites it.

import { expect, it } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FAMILIES: [string, string][] = [
  ['TOP', 'TOPs — pictures'], ['CHOP', 'CHOPs — channels (numbers over time)'], ['SOP', 'SOPs — geometry'],
  ['POP', 'POPs — points on the graphics card'], ['DAT', 'DATs — text, tables and scripts'], ['MAT', 'MATs — materials'], ['COMP', 'COMPs — 3D objects, panels and sub-networks'],
];

it('the operator reference matches the code', async () => {
  await import('../../src/engine/layers/index');
  const { OPS } = await import('../../src/engine/nodes/index');
  const lines = [
    '# Node operators',
    '',
    'Every operator of the node workspace, by family and group (generated from the code by',
    '`tests/unit/node-reference.test.ts`; see [NODES.md](NODES.md) for how networks work).',
    'Inputs are how many wires an operator takes (at least–at most).',
  ];
  let total = 0;
  for (const [fam, title] of FAMILIES) {
    const defs = Object.values(OPS).filter((d: any) => d.family === fam) as any[];
    total += defs.length;
    lines.push('', `## ${title} (${defs.length})`);
    const groups = [...new Set(defs.map((d) => d.group))].sort();
    for (const g of groups) {
      lines.push('', `### ${g}`, '', '| Operator | Inputs | What it does |', '| --- | --- | --- |');
      for (const d of defs.filter((x) => x.group === g).sort((a, b) => a.label.localeCompare(b.label))) {
        const ins = d.inputs[1] === 0 ? '–' : d.inputs[0] === d.inputs[1] ? `${d.inputs[0]}` : `${d.inputs[0]}–${d.inputs[1]}`;
        lines.push(`| **${d.label}** \`${d.type}\` | ${ins} | ${String(d.help).replace(/\|/g, '\\|').replace(/\n/g, ' ')} |`);
      }
    }
  }
  lines.splice(5, 0, '', `${total} operators.`);
  const text = `${lines.join('\n')}\n`;
  const file = join(__dirname, '../../docs/NODE-OPERATORS.md');
  if (process.env.UPDATE_DOCS) writeFileSync(file, text);
  expect(readFileSync(file, 'utf8')).toBe(text);
});
