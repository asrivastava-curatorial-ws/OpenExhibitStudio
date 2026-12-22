#!/usr/bin/env node
// Puts FFmpeg and ffprobe beside the app for the installers (Tauri sidecars):
// src-tauri/binaries/ffmpeg-<target triple>[.exe] and ffprobe-<target triple>[.exe].
//
//   node scripts/fetch-ffmpeg.mjs [target-triple]
//
// The builds are static GPL builds of FFmpeg (OpenExhibit is GPL-3.0 too); licences/FFmpeg.md
// says where their sources are. Another build can be used with FFMPEG_URL (an archive holding
// ffmpeg and ffprobe) and checked with FFMPEG_SHA256. Without network the script says so and
// stops; the app then looks for FFmpeg on the computer (Film → Settings can point at one).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = resolve(new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const host = execFileSync('rustc', ['-vV']).toString().match(/host: (\S+)/)?.[1] ?? '';
const triple = process.argv[2] || host;
const win = triple.includes('windows');

// Static GPL builds by platform (override with FFMPEG_URL).
const SOURCES = {
  'x86_64-pc-windows-msvc': ['https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip'],
  'aarch64-pc-windows-msvc': ['https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-winarm64-gpl.zip'],
  'x86_64-unknown-linux-gnu': ['https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-linux64-gpl.tar.xz'],
  'aarch64-unknown-linux-gnu': ['https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-linuxarm64-gpl.tar.xz'],
  // Intel builds (Apple silicon Macs run them through Rosetta 2); one archive per program.
  'universal-apple-darwin': ['https://evermeet.cx/ffmpeg/getrelease/zip', 'https://evermeet.cx/ffmpeg/getrelease/ffprobe/zip'],
  'x86_64-apple-darwin': ['https://evermeet.cx/ffmpeg/getrelease/zip', 'https://evermeet.cx/ffmpeg/getrelease/ffprobe/zip'],
  'aarch64-apple-darwin': ['https://evermeet.cx/ffmpeg/getrelease/zip', 'https://evermeet.cx/ffmpeg/getrelease/ffprobe/zip'],
};

const urls = process.env.FFMPEG_URL ? process.env.FFMPEG_URL.split(/\s+/).filter(Boolean) : SOURCES[triple];
if (!urls) {
  console.error(`fetch-ffmpeg: no FFmpeg build is known for ${triple}; set FFMPEG_URL`);
  process.exit(1);
}

const work = mkdtempSync(join(tmpdir(), 'oex-ffmpeg-'));
const out = join(root, 'src-tauri', 'binaries');
mkdirSync(out, { recursive: true });

function find(dir, name) {
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) {
      const f = find(p, name);
      if (f) return f;
    } else if (e === name) return p;
  }
  return null;
}

try {
  for (const [i, url] of urls.entries()) {
    console.log(`fetch-ffmpeg: ${url}`);
    const res = await fetch(url, { redirect: 'follow' });
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
    const data = Buffer.from(await res.arrayBuffer());
    const sums = process.env.FFMPEG_SHA256?.split(/\s+/).filter(Boolean);
    if (sums?.[i]) {
      const got = createHash('sha256').update(data).digest('hex');
      if (got !== sums[i].toLowerCase()) throw new Error(`${url}: checksum ${got} is not the expected ${sums[i]}`);
    }
    const ext = url.endsWith('.tar.xz') ? '.tar.xz' : '.zip';
    const file = join(work, `ffmpeg-${i}${ext}`);
    writeFileSync(file, data);
    const dir = join(work, `x${i}`);
    mkdirSync(dir);
    // tar reads zip archives on Windows 10+, macOS and Linux (bsdtar), and .tar.xz everywhere.
    try {
      execFileSync('tar', ['-xf', file, '-C', dir], { stdio: 'inherit' });
    } catch {
      execFileSync('unzip', ['-q', file, '-d', dir], { stdio: 'inherit' });
    }
  }
  for (const prog of ['ffmpeg', 'ffprobe']) {
    const name = win ? `${prog}.exe` : prog;
    const found = find(work, name);
    if (!found) throw new Error(`${name} was not in the archive`);
    const dest = join(out, `${prog}-${triple}${win ? '.exe' : ''}`);
    copyFileSync(found, dest);
    if (!win) chmodSync(dest, 0o755);
    // It runs (on the build machine's own platform).
    if (triple === host || triple === 'universal-apple-darwin') {
      const v = execFileSync(dest, ['-hide_banner', '-version']).toString().split('\n')[0];
      console.log(`fetch-ffmpeg: ${dest}: ${v}`);
    }
  }
  // The licence that comes with the build, beside the programs.
  const lic = find(work, 'LICENSE.txt') ?? find(work, 'LICENSE') ?? find(work, 'COPYING.GPLv3');
  writeFileSync(join(out, 'FFmpeg-LICENSE.txt'), lic ? readFileSync(lic) : [
    'FFmpeg and ffprobe here are static builds of FFmpeg (https://ffmpeg.org) under the GNU General Public',
    'License, version 3 or later (they include GPL libraries such as x264 and x265).',
    `They were fetched from: ${urls.join(' ')}`,
    'The source code of FFmpeg is at https://ffmpeg.org/download.html#get-sources and https://git.ffmpeg.org/ffmpeg.git;',
    'the licence text is in OpenExhibit Studio\'s own LICENSE file (GPL-3.0).',
    '',
  ].join('\n'));
  console.log('fetch-ffmpeg: done');
} catch (e) {
  console.error(`fetch-ffmpeg: ${e.message}`);
  process.exitCode = 1;
} finally {
  rmSync(work, { recursive: true, force: true });
}

