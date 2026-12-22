// Packs the example plug-ins (plugin-catalogue/<id>/) into the catalogue that comes with OpenExhibit:
// public/plugin-catalogue/<id>-<version>.oexplugin and catalogue.json with each package's SHA-256.
// The same files always make the same packages (sorted, fixed dates).
//
//   node scripts/make-plugin-catalogue.mjs

import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import JSZip from 'jszip';

const SRC = 'plugin-catalogue';
const OUT = 'public/plugin-catalogue';
const WHEN = new Date('2026-01-01T00:00:00Z');

const files = (dir) => readdirSync(dir).sort().flatMap((n) => {
  const p = join(dir, n);
  return statSync(p).isDirectory() ? files(p) : [p];
});

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
const plugins = [];
for (const id of readdirSync(SRC).sort()) {
  const dir = join(SRC, id);
  if (!statSync(dir).isDirectory()) continue;
  const m = JSON.parse(readFileSync(join(dir, 'plugin.json'), 'utf8'));
  if (m.id !== id) throw new Error(`${dir}: plugin.json says ${m.id}`);
  if (!Array.isArray(m.permissions)) throw new Error(`${id}: list its permissions`);
  const zip = new JSZip();
  for (const f of files(dir)) zip.file(`${id}/${relative(dir, f).split('\\').join('/')}`, readFileSync(f), { date: WHEN, createFolders: false });
  const bytes = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 9 }, platform: 'UNIX' });
  const name = `${id}-${m.version}.oexplugin`;
  writeFileSync(join(OUT, name), bytes);
  plugins.push({
    id, name: m.name, version: m.version, description: m.description ?? '', author: m.author ?? '', license: m.license ?? '',
    api: m.api ?? 1, permissions: m.permissions, url: name, sha256: createHash('sha256').update(bytes).digest('hex'),
  });
  console.log(`${name}  ${plugins.at(-1).sha256.slice(0, 16)}…`);
}
writeFileSync(join(OUT, 'catalogue.json'), `${JSON.stringify({ name: 'OpenExhibit examples', plugins }, null, 2)}\n`);
