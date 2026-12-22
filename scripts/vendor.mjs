// Puts the movie players into public/vendor before a build:
//  - Ruffle (SWF player, MIT OR Apache-2.0) from node_modules/@ruffle-rs/ruffle;
//  - dirplayer-rs (Shockwave player, GPL-3.0) from its GitHub release, checked against a pinned
//    SHA-256. Set DIRPLAYER_ZIP to a downloaded copy of the zip to work offline.
// Both folders are generated (see .gitignore).

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VENDOR = path.join(ROOT, 'public', 'vendor');

const DIRPLAYER = {
  version: '0.8.1',
  url: 'https://github.com/igorlira/dirplayer-rs/releases/download/v0.8.1/dirplayer-polyfill-0.8.1.zip',
  sha256: '6f5000412c50833345a630ade25fb70359dc4e1aae66352c80de7da77542162c',
  source: 'https://github.com/igorlira/dirplayer-rs',
};

function ruffle() {
  const src = path.join(ROOT, 'node_modules', '@ruffle-rs', 'ruffle');
  const dst = path.join(VENDOR, 'ruffle');
  const pkg = JSON.parse(fs.readFileSync(path.join(src, 'package.json'), 'utf8'));
  const stamp = path.join(dst, 'VERSION');
  if (fs.existsSync(stamp) && fs.readFileSync(stamp, 'utf8').trim() === pkg.version) return;
  fs.rmSync(dst, { recursive: true, force: true });
  fs.mkdirSync(dst, { recursive: true });
  for (const f of fs.readdirSync(src)) {
    if (f.endsWith('.map') || f === 'package.json') continue;
    fs.copyFileSync(path.join(src, f), path.join(dst, f));
  }
  fs.writeFileSync(stamp, pkg.version + '\n');
  console.log(`vendor: Ruffle ${pkg.version}`);
}

async function dirplayer() {
  const dst = path.join(VENDOR, 'dirplayer');
  const stamp = path.join(dst, 'VERSION');
  if (fs.existsSync(stamp) && fs.readFileSync(stamp, 'utf8').trim() === DIRPLAYER.sha256) return;
  let bytes;
  if (process.env.DIRPLAYER_ZIP) bytes = fs.readFileSync(process.env.DIRPLAYER_ZIP);
  else {
    const r = await fetch(DIRPLAYER.url);
    if (!r.ok) throw new Error(`dirplayer download failed: HTTP ${r.status} (set DIRPLAYER_ZIP to a downloaded copy of ${DIRPLAYER.url})`);
    bytes = Buffer.from(await r.arrayBuffer());
  }
  const sum = createHash('sha256').update(bytes).digest('hex');
  if (sum !== DIRPLAYER.sha256) throw new Error(`dirplayer zip has SHA-256 ${sum}, expected ${DIRPLAYER.sha256}`);
  const zip = await JSZip.loadAsync(bytes);
  fs.rmSync(dst, { recursive: true, force: true });
  fs.mkdirSync(dst, { recursive: true });
  for (const [name, entry] of Object.entries(zip.files)) {
    if (entry.dir || name.endsWith('.map')) continue;
    const out = path.join(dst, ...name.split('/'));
    if (!out.startsWith(dst + path.sep)) throw new Error(`unexpected path in zip: ${name}`);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, await entry.async('nodebuffer'));
  }
  fs.writeFileSync(
    path.join(dst, 'README.txt'),
    `dirplayer-rs ${DIRPLAYER.version} — Shockwave player (GPL-3.0-or-later).\n` +
      `Source: ${DIRPLAYER.source} (release ${DIRPLAYER.url}).\n` +
      'The licence text is the GPL-3.0 in the LICENSE file at the top of OpenExhibit Studio.\n' +
      'The ruffle/ folder is Ruffle (MIT OR Apache-2.0) as built by the dirplayer project; its licences are in that folder.\n',
  );
  fs.writeFileSync(stamp, DIRPLAYER.sha256 + '\n');
  console.log(`vendor: dirplayer ${DIRPLAYER.version}`);
}

ruffle();
await dirplayer();
