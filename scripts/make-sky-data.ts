// Builds the planetarium's sky data in public/sky/ from the d3-celestial data folder (BSD-3-Clause; see
// public/sky/ATTRIBUTION.md), and draws the Milky Way:
//
//   npx rolldown scripts/make-sky-data.ts -p node -f esm -o /tmp/make-sky-data.mjs
//   node /tmp/make-sky-data.mjs <d3-celestial>/data public/sky
//
// stars.bin — stars to magnitude 8, brightest first, 8 bytes each: right ascension and declination (J2000) as
//   24-bit fractions of 360° and of 180° (from −90°), magnitude as (mag + 2) × 20 and colour index as (B−V + 0.5) × 100.
// sky.json — star names (proper and Bayer/Flamsteed by star number), the 88 constellations (name, genitive, label
//   place, lines, boundaries), Messier objects and some bright clusters and nebulae.
// milkyway.jpg — the Milky Way's glow (2048 × 1024, right ascension 0–360° left to right, declination +90° at the top):
//   a model of the galaxy's disc, bulge, star clouds and dust lanes, and the Magellanic Clouds.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import jpeg from 'jpeg-js';
import { fbm } from './panoramas';

const [, , src, out = 'public/sky'] = process.argv;
if (!src) throw new Error('usage: node make-sky-data.mjs <d3-celestial data folder> [out]');
mkdirSync(out, { recursive: true });
const read = (f: string) => JSON.parse(readFileSync(join(src, f), 'utf8'));
const ra = (lon: number) => Math.round(((lon + 360) % 360) * 10000) / 10000;
const r4 = (x: number) => Math.round(x * 10000) / 10000;

// ---------------------------------------------------------------- stars
interface Star { hip: number; ra: number; dec: number; mag: number; bv: number }
const stars: Star[] = read('stars.8.json').features
  .map((f: any) => ({ hip: Number(f.id), ra: ra(f.geometry.coordinates[0]), dec: f.geometry.coordinates[1], mag: Number(f.properties.mag), bv: Number(f.properties.bv) || 0.6 }))
  .filter((s: Star) => Number.isFinite(s.mag) && s.mag <= 8)
  .sort((a: Star, b: Star) => a.mag - b.mag);
const bin = Buffer.alloc(8 + stars.length * 8);
bin.write('OXS1', 0, 'latin1');
bin.writeUInt32LE(stars.length, 4);
stars.forEach((s, i) => {
  const o = 8 + i * 8;
  const a = Math.round((s.ra / 360) * 0xffffff) & 0xffffff, d = Math.max(0, Math.min(0xffffff, Math.round(((s.dec + 90) / 180) * 0xffffff)));
  bin.writeUIntLE(a, o, 3);
  bin.writeUIntLE(d, o + 3, 3);
  bin[o + 6] = Math.max(0, Math.min(255, Math.round((s.mag + 2) * 20)));
  bin[o + 7] = Math.max(0, Math.min(255, Math.round((s.bv + 0.5) * 100)));
});
writeFileSync(join(out, 'stars.bin'), bin);
const index = new Map(stars.map((s, i) => [s.hip, i]));

// ---------------------------------------------------------------- names
const names = read('starnames.json');
const starNames: [number, string, string][] = [];
for (const [hip, n] of Object.entries<any>(names)) {
  const i = index.get(Number(hip));
  if (i === undefined) continue;
  const proper = (n.name || '').trim();
  const desig = n.c ? (n.bayer ? `${n.bayer} ${n.c}` : n.flam ? `${n.flam} ${n.c}` : '') : '';
  if (proper || (desig && stars[i].mag <= 5.5)) starNames.push([i, proper, desig]);
}
starNames.sort((a, b) => a[0] - b[0]);

// ---------------------------------------------------------------- constellations
const lines = new Map<string, number[][][]>(read('constellations.lines.json').features.map((f: any) => [f.id, f.geometry.coordinates.map((l: number[][]) => l.map(([lon, lat]) => [ra(lon), r4(lat)]))]));
const bounds = new Map<string, number[][]>(read('constellations.bounds.json').features.map((f: any) => [f.id, f.geometry.coordinates[0].map(([lon, lat]: number[]) => [ra(lon), r4(lat)])]));
const constellations = read('constellations.json').features.map((f: any) => ({
  id: f.id, name: f.properties.name, genitive: f.properties.gen, en: f.properties.en, rank: Number(f.properties.rank) || 3,
  label: [ra(f.geometry.coordinates[0]), r4(f.geometry.coordinates[1])], lines: lines.get(f.id) ?? [], bounds: bounds.get(f.id) ?? [],
}));

// ---------------------------------------------------------------- deep-sky objects
const dsoNames = read('dsonames.json');
const dim = (s: string) => String(s || '').split('x').map(Number).filter((x) => x > 0);
const dsos = [
  ...read('messier.json').features.map((f: any) => ({
    id: f.id, name: f.properties.alt || '', desig: f.properties.desig || '', type: f.properties.type, mag: Number(f.properties.mag) < 90 ? Number(f.properties.mag) : null,
    dim: dim(f.properties.dim), ra: ra(f.geometry.coordinates[0]), dec: r4(f.geometry.coordinates[1]),
  })),
  ...read('dsos.bright.json').features.filter((f: any) => !/^M\s?\d/.test(f.id)).map((f: any) => ({
    id: f.id, name: dsoNames[f.id]?.name || '', desig: f.properties.desig || '', type: f.properties.type, mag: Number(f.properties.mag) < 90 ? Number(f.properties.mag) : null,
    dim: dim(f.properties.dim), ra: ra(f.geometry.coordinates[0]), dec: r4(f.geometry.coordinates[1]),
  })),
];

writeFileSync(join(out, 'sky.json'), JSON.stringify({ version: 1, stars: { file: 'stars.bin', count: stars.length }, starNames, constellations, dsos }));

// ---------------------------------------------------------------- the Milky Way
// Equatorial (J2000) → galactic.
const T = [[-0.0548755604, -0.8734370902, -0.4838350155], [0.4941094279, -0.4448296300, 0.7469822445], [-0.8676661490, -0.1980763734, 0.4559837762]];
const deg = Math.PI / 180;
const W = 2048, H = 1024;
const px = new Uint8Array(W * H * 4);
const g2 = (x: number, s: number) => Math.exp(-(x * x) / (2 * s * s));
const angDist = (ra1: number, de1: number, ra2: number, de2: number) => Math.acos(Math.min(1, Math.sin(de1 * deg) * Math.sin(de2 * deg) + Math.cos(de1 * deg) * Math.cos(de2 * deg) * Math.cos((ra1 - ra2) * deg))) / deg;
let peak = 0;
const lum = new Float32Array(W * H), warm = new Float32Array(W * H);
for (let j = 0; j < H; j++) {
  const dec = 90 - ((j + 0.5) / H) * 180;
  for (let i = 0; i < W; i++) {
    const a = ((i + 0.5) / W) * 360;
    const e = [Math.cos(dec * deg) * Math.cos(a * deg), Math.cos(dec * deg) * Math.sin(a * deg), Math.sin(dec * deg)];
    const g = T.map((r) => r[0] * e[0] + r[1] * e[1] + r[2] * e[2]);
    const l = Math.atan2(g[1], g[0]) / deg, b = Math.asin(Math.max(-1, Math.min(1, g[2]))) / deg;
    // Disc: brightest towards the centre (Sagittarius, Scutum), bright in Cygnus–Aquila and Carina–Centaurus,
    // faint towards the anticentre (Auriga).
    const along = 0.1 + 0.85 * g2(l, 32) + 0.45 * g2(l - 27, 6) + 0.18 * g2(l - 50, 12) + 0.42 * g2(l - 76, 11) + 0.45 * g2(l + 70, 15)
      + 0.25 * g2(l + 35, 10) + 0.1 * g2(l - 130, 25);
    const core = 2.4 + 3 * g2(l, 20);
    let I = along * (0.72 * g2(b + 0.4, core) + 0.28 * g2(b, 9));
    // The bulge, partly hidden north of the plane.
    const bulge = 1.3 * Math.exp(-((l / 9) ** 2) - (((b + 3) / 7) ** 2));
    I += bulge;
    // Star clouds: large patches and grain.
    const big = fbm(g[0] * 9 + 3, g[1] * 9, g[2] * 9), n = fbm(g[0] * 32, g[1] * 32 + 5, g[2] * 32);
    I *= (0.2 + 1.6 * big) * (0.7 + 0.6 * n);
    // Dust: the Great Rift from Cygnus to Sagittarius (ragged, north of the plane), the Coalsack, the Pipe and the
    // Ophiuchus clouds, and patches all along the plane.
    const riftOn = l > -16 && l < 88 ? Math.min(1, (l + 16) / 10, (88 - l) / 8) : 0;
    const b0 = 1.8 + 1.2 * Math.sin(l * 0.09) + 3 * (fbm(l * 0.06, 5, 1) - 0.5);
    const rift = riftOn * 0.95 * g2(b - b0, 2.4 + 2.2 * fbm(l * 0.12, 2, 7)) * (0.45 + 1.1 * fbm(g[0] * 20, g[1] * 20, g[2] * 20 + 9));
    const coal = 0.85 * g2(Math.hypot(l + 58.5, b + 0.6), 2.6);
    const pipe = 0.7 * g2(Math.hypot(l - 0.5, b - 5.5), 3.4) * fbm(l * 0.3, b * 0.3, 4) * 1.7;
    const oph = 0.6 * g2(Math.hypot(l + 6, b - 15), 5.5) * fbm(l * 0.2, b * 0.2, 9) * 1.7;
    const patches = Math.abs(b) < 7 ? 0.7 * Math.max(0, fbm(g[0] * 26, g[1] * 26 + 11, g[2] * 26) - 0.48) * 2.2 * g2(b, 4) : 0;
    const dust = Math.min(0.95, rift + coal + pipe + oph + patches);
    I *= 1 - dust;
    // The Magellanic Clouds.
    I += 0.5 * g2(angDist(a, dec, 80.89, -69.76), 2.4) * (0.6 + 0.8 * n) + 0.32 * g2(angDist(a, dec, 13.19, -72.83), 1.3) * (0.6 + 0.8 * n);
    lum[j * W + i] = I;
    warm[j * W + i] = Math.min(1, bulge * 0.8 + 0.25 * g2(l, 30));
    if (I > peak) peak = I;
  }
}
// Scaled so the brightest clouds (not the very middle of the bulge) are white.
const sorted = Float32Array.from(lum).sort();
const top = sorted[Math.floor(sorted.length * 0.9995)] || peak;
for (let k = 0; k < W * H; k++) {
  const v = Math.pow(Math.min(1, lum[k] / top), 0.85) * 255;
  const w = warm[k];
  px[k * 4] = v * (0.8 + 0.2 * w);
  px[k * 4 + 1] = v * (0.84 + 0.08 * w);
  px[k * 4 + 2] = v * (1 - 0.22 * w);
  px[k * 4 + 3] = 255;
}
writeFileSync(join(out, 'milkyway.jpg'), Buffer.from(jpeg.encode({ data: px, width: W, height: H }, 88).data));

writeFileSync(join(out, 'ATTRIBUTION.md'), `# Sky data

Built by scripts/make-sky-data.ts from the data of d3-celestial 0.7.35 (Copyright (c) 2015, Olaf Frohn; BSD-3-Clause:
redistribution with this notice, the conditions and the disclaimer of its LICENSE, which is in
licenses/d3-celestial-data-BSD-3-Clause.txt).
Its sources:

- Stars to magnitude 8 (positions J2000, magnitudes, colour indexes): XHIP, an extended Hipparcos compilation (Anderson
  & Francis 2012, VizieR V/137D).
- Star names and designations: HD-DM-GC-HR-HIP-Bayer-Flamsteed cross index (Kostjuk 2002, VizieR IV/27A), FK5-SAO-HD-common
  name cross index (Smith 1996, VizieR IV/22), IAU star names.
- Constellation lines and label places: the IAU constellation pages, with changes by Olaf Frohn.
- Constellation boundaries: Davenhall & Leggett 1989, VizieR VI/49.
- Messier objects: H. Frommert, SEDS Messier database. Other bright clusters and nebulae: chosen by Olaf Frohn.

stars.bin holds ${stars.length} stars. The Milky Way picture (milkyway.jpg) is drawn by the script from a simple model of the
galaxy (not from photographs). Positions of the Sun, Moon and planets are computed with astronomy-engine (MIT).
`);
console.log(`${stars.length} stars, ${starNames.length} named, ${constellations.length} constellations, ${dsos.length} deep-sky objects; Milky Way peak ${peak.toFixed(2)}`);
