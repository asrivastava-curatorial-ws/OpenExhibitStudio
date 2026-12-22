// Adds the 2.0 examples to the bundled examples (public/examples/<name>/ + index.json), keeping the others:
//
//   npx rolldown scripts/make-examples-2.ts -p node -f esm -o /tmp/make-examples-2.mjs
//   node /tmp/make-examples-2.mjs public/examples        (from the repository folder; 26 needs gcc and ffmpeg)

import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import JSZip from 'jszip';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { makeExhibit, makeLayer, makeScene, makeScreen } from '../src/shared/defs';
import { newId } from '../src/shared/model';
import { applyTemplate } from '../src/shared/templates';
import type { Asset, Exhibit, Layer } from '../src/shared/model';
import type { Feature, MechAssembly, MechPart } from '../src/shared/mech';
import { SANDBOX_EXAMPLES } from '../src/engine/sandbox/examples';
import { defaultTour, skinPreset } from '../src/engine/tour/player';
import { defaultSky } from '../src/engine/sky/player';
import { builtinChannels } from '../src/engine/motion/figure';
import { lipSync } from '../src/engine/motion/curve';
import type { ArExperience, MediaCue, MotionClip, MotionKey, MotionRig, PassportConfig, Story, StoryDate, StoryEntry, StoryRelation, Timeline } from '../src/shared/model';
import type { TourHotspot, TourNode } from '../src/shared/model';
import { aim, museum, plan, render, fbm } from './panoramas';
import { execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import jpeg from 'jpeg-js';
import { deflateSync } from 'node:zlib';
import { newDesignFromTemplate } from '../src/studio/design/templates';
import { STARTERS } from '../src/studio/circuits/starters';
import { compileProgram } from '../src/circuits/compile';
import { lower } from '../src/circuits/lower';
import { newDesign, parasOf, makeObj, cmyk, defaultOutline, toPt, WHITE, type DColor, type DesignDoc, type DText, type DObj } from '../src/shared/design';
import { addTrack, defaultAudio, defaultPrimaries, defaultVideo, newFilm, newGrade, newGradeNode, type FilmClip } from '../src/shared/film';
import { defaultTitle } from '../src/engine/film/titles';

const [, , out = 'public/examples'] = process.argv;
const indexFile = join(out, 'index.json');
const index: { name: string; title: string; summary: string }[] = existsSync(indexFile) ? JSON.parse(readFileSync(indexFile, 'utf8')) : [];

function write(name: string, doc: Exhibit, summary: string, files: Record<string, Buffer> = {}) {
  const dir = join(out, name);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, 'assets'), { recursive: true });
  for (const [path, data] of Object.entries(files)) writeFileSync(join(dir, path), data);
  writeFileSync(join(dir, 'exhibit.json'), JSON.stringify(doc, null, 1));
  const i = index.findIndex((x) => x.name === name);
  const entry = { name, title: doc.title, summary };
  if (i >= 0) index[i] = entry;
  else index.push(entry);
  console.log(`${name}: ${doc.title}`);
}

/** A short bell-like tone (WAV, 16-bit mono). */
function chime(hz: number, seconds = 0.8, rate = 22050): Buffer {
  const n = Math.round(seconds * rate);
  const data = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) {
    const t = i / rate;
    const v = Math.exp(-t * 5) * (Math.sin(2 * Math.PI * hz * t) * 0.7 + Math.sin(2 * Math.PI * hz * 2.76 * t) * 0.2);
    data.writeInt16LE(Math.round(v * 20000), i * 2);
  }
  const head = Buffer.alloc(44);
  head.write('RIFF', 0);
  head.writeUInt32LE(36 + data.length, 4);
  head.write('WAVEfmt ', 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(rate, 24);
  head.writeUInt32LE(rate * 2, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write('data', 36);
  head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}

function asset(id: string, name: string, kind: Asset['kind'], data: Buffer, extra: Partial<Asset> = {}): Asset {
  return { id, name, path: `assets/${name}`, kind, sha256: createHash('sha256').update(data).digest('hex'), size: data.length, ...extra };
}

/** A touch kiosk with every sandbox example: a menu, one scene each, back to the menu after a while. */
function handsOnPhysics(): { doc: Exhibit; files: Record<string, Buffer> } {
  const ex = applyTemplate(makeExhibit('Hands-on physics'), 'Kiosk');
  ex.settings.idleSeconds = 180;
  const W = ex.screens[0].width, H = ex.screens[0].height;
  const menu = ex.scenes.find((s) => s.id === ex.screens[0].start)!;
  menu.name = 'Menu';
  menu.background = '#0d1117';
  const bell = chime(880);
  ex.assets.chime = asset('chime', 'chime.wav', 'audio', bell, { duration: 0.8 });
  const title = makeLayer('text', 120, 60);
  Object.assign(title, { w: W - 240, h: 120, name: 'Title' });
  Object.assign(title.props, { text: { en: 'Hands-on physics' }, size: 76, weight: '700', color: '#e6edf3', align: 'center', valign: 'middle' });
  const sub = makeLayer('text', 120, 180);
  Object.assign(sub, { w: W - 240, h: 70, name: 'Choose' });
  Object.assign(sub.props, { text: { en: 'Choose something to try' }, size: 34, color: '#8b949e', align: 'center', valign: 'middle' });
  menu.layers = [title, sub];
  ex.sandboxes = [];
  const cols = 4, bw = 400, bh = 130, gx = 30, gy = 26;
  const x0 = (W - (cols * bw + (cols - 1) * gx)) / 2, y0 = 290;
  SANDBOX_EXAMPLES.forEach((e, i) => {
    const sb = e.make(`SB-${e.id}`);
    if (e.id === 'marble') {
      const bob = sb.objects.find((o) => o.name === 'Pendulum');
      if (bob) bob.sound = 'chime';
    }
    ex.sandboxes!.push(sb);
    const sc = makeScene(e.title, W, H, '#000000');
    sc.transition = { type: 'fade', duration: 0.3 };
    const layer = makeLayer('sandbox', 0, 0);
    Object.assign(layer, { x: 0, y: 0, w: W, h: H, name: e.title });
    layer.props.sandbox = sb.id;
    const back = makeLayer('button', W - 250, H - 120);
    Object.assign(back, { w: 220, h: 90, name: 'Menu' });
    Object.assign(back.props, { label: { en: '‹ Menu' }, size: 32, background: '#30363d' });
    back.actions = [{ type: 'goto', scene: menu.id }];
    sc.layers = [layer, back];
    ex.scenes.push(sc);
    const btn = makeLayer('button', x0 + (i % cols) * (bw + gx), y0 + Math.floor(i / cols) * (bh + gy));
    Object.assign(btn, { w: bw, h: bh, name: e.title });
    Object.assign(btn.props, { label: { en: e.title }, size: 34, background: ['#1f6feb', '#238636', '#8957e5', '#bf4b8a', '#9e6a03'][i % 5] });
    btn.actions = [{ type: 'goto', scene: sc.id }];
    menu.layers.push(btn as Layer);
  });
  return { doc: ex, files: { 'assets/chime.wav': bell } };
}

/** A looping tone made of partials (Hz, level); `seconds` holds a whole number of each one's cycles. */
function drone(parts: [number, number][], seconds: number, wobble = 0, rate = 22050): Buffer {
  const n = Math.round(seconds * rate);
  const data = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) {
    const t = i / rate;
    let v = 0;
    for (const [hz, a] of parts) v += Math.sin(2 * Math.PI * hz * t) * a;
    v *= 1 + wobble * Math.sin((2 * Math.PI * t) / seconds * 2);
    data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, v)) * 14000), i * 2);
  }
  const head = chime(440, 0.01).subarray(0, 44);
  head.writeUInt32LE(36 + data.length, 4);
  head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(b: Buffer): number {
  let c = 0xffffffff;
  for (const x of b) c = CRC[(c ^ x) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** RGBA → PNG (RGB). */
function png(rgba: Uint8Array, w: number, h: number, alpha = false): Buffer {
  const n = alpha ? 4 : 3;
  const raw = Buffer.alloc((w * n + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * n + 1)] = 0;
    for (let x = 0; x < w; x++) for (let c = 0; c < n; c++) raw[y * (w * n + 1) + 1 + x * n + c] = rgba[(y * w + x) * 4 + c];
  }
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = alpha ? 6 : 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

/** A virtual tour of a small museum (three rooms, traced): doorways link the rooms, information hotspots on the
 *  exhibits, a floor plan with a radar, a machine hum from one direction and a drone in the space gallery. */
function virtualMuseum(): { doc: Exhibit; files: Record<string, Buffer> } {
  const ex = applyTemplate(makeExhibit('Virtual museum tour'), 'Kiosk');
  ex.settings.idleSeconds = 0;
  const W = ex.screens[0].width, H = ex.screens[0].height;
  const world = museum();
  const files: Record<string, Buffer> = {};
  const spots: Record<string, [number, number]> = { hall: [0.6, 1.2], machines: [-12.4, 0.3], space: [0.3, -9.4] };
  const names: Record<string, string> = { hall: 'Entrance hall', machines: 'Machines gallery', space: 'Space gallery' };
  for (const [key, at] of Object.entries(spots)) {
    const t0 = Date.now();
    const rgba = render(world, at, 2048);
    const jpg = Buffer.from(jpeg.encode({ data: rgba, width: 2048, height: 1024 }, 84).data);
    const name = `${key}-360.jpg`;
    files[`assets/${name}`] = jpg;
    ex.assets[`pano-${key}`] = asset(`pano-${key}`, name, 'image', jpg, { width: 2048, height: 1024 });
    console.log(`  ${name}: ${Math.round(jpg.length / 1024)} KB in ${Date.now() - t0} ms`);
  }
  const pl = plan(world, 900);
  const planPng = png(pl.rgba, pl.w, pl.h);
  files['assets/museum-plan.png'] = planPng;
  ex.assets['museum-plan'] = asset('museum-plan', 'museum-plan.png', 'image', planPng, { width: pl.w, height: pl.h });
  const hum = drone([[55, 0.5], [110, 0.25], [165, 0.12], [220, 0.06]], 2, 0.15);
  const pad = drone([[110, 0.22], [164.75, 0.16], [220.5, 0.12], [329.5, 0.05]], 4, 0.2);
  files['assets/machine-hum.wav'] = hum;
  files['assets/space-drone.wav'] = pad;
  ex.assets['machine-hum'] = asset('machine-hum', 'machine-hum.wav', 'audio', hum, { duration: 2 });
  ex.assets['space-drone'] = asset('space-drone', 'space-drone.wav', 'audio', pad, { duration: 4 });

  const tour = defaultTour('Museum', 'TR-museum');
  tour.skin.elements = skinPreset('kiosk');
  tour.transition = { kind: 'zoom', duration: 1.2, color: '#000000' };
  tour.autorotate = { speed: 4, delay: 25, tour: true, dwell: 30 };
  tour.resetAfter = 180;
  tour.intro = 'little-planet';
  tour.plans = [{ id: 'plan', name: 'Ground floor', asset: 'museum-plan' }];
  let hid = 0;
  const link = (from: string, to: string, p: [number, number, number]): TourHotspot => {
    const [pan, tilt] = aim(spots[from], p);
    return { id: `h${++hid}`, kind: 'point', title: names[to], pan, tilt, action: { type: 'node', node: to }, style: { label: 'always' } };
  };
  const info = (from: string, title: string, text: string, p: [number, number, number]): TourHotspot => {
    const [pan, tilt] = aim(spots[from], p);
    return { id: `h${++hid}`, kind: 'point', title, text, pan, tilt, action: { type: 'info' } };
  };
  const node = (key: string, view: [number, number], description: string, hotspots: TourHotspot[], extra: Partial<TourNode> = {}): TourNode => {
    const [x, y] = pl.at(spots[key][0], spots[key][1]);
    return { id: key, title: names[key], description, asset: `pano-${key}`, view: { pan: view[0], tilt: view[1], fov: 75 }, north: 90, hotspots, plan: { id: 'plan', x, y }, ...extra };
  };
  const [humPan, humTilt] = aim(spots.machines, [-14.8, 1.5, -0.2]);
  tour.nodes = [
    node('hall', aim(spots.hall, [-5, 1.6, 0]), 'The way in. The machines gallery is ahead, the space gallery to the right.', [
      link('hall', 'machines', [-5, 1.3, 0]),
      link('hall', 'space', [0, 1.3, -4]),
      info('hall', 'Steel sphere', 'A polished steel ball shows the whole room in its surface, bent round. Curved mirrors like this are used at road corners and in shops.', [1.8, 1.37, 1.9]),
      info('hall', 'Waves', 'Drop a stone into still water and rings spread out from it. Sound and light travel as waves too, and spread out in the same way.', [5, 1.8, -1.5]),
    ]),
    node('machines', aim(spots.machines, [-19, 1.6, 0]), 'Machines that turn, roll and spin. Listen: the big machine hums.', [
      link('machines', 'hall', [-5, 1.3, 0]),
      info('machines', 'Bearing ball', 'Ball bearings let wheels and shafts turn with very little friction: the balls roll instead of the parts rubbing against each other.', [-14.8, 1.52, -0.2]),
      info('machines', 'Copper', 'Copper carries electricity very well, which is why most wires are made of it.', [-10, 1.3, 2.2]),
    ], { sounds: [{ id: 's1', asset: 'machine-hum', pan: humPan, tilt: humTilt, volume: 0.8, focus: 0.7, loop: true }] }),
    node('space', aim(spots.space, [0, 3.0, -15.5]), 'The Sun and some of its family, not to scale.', [
      link('space', 'hall', [0, 1.3, -4]),
      info('space', 'The Sun', 'The Sun is a star about 109 times as wide as the Earth. Its light takes about 8 minutes and 20 seconds to reach us.', [0, 3.6, -15.5]),
      info('space', 'A gas giant', 'Giant planets like this one are mostly gas. Winds blowing in opposite directions stretch their clouds into bands.', [-3.2, 2.6, -12.5]),
      info('space', 'The Earth', 'About seven tenths of the Earth is covered by oceans. Clouds come and go above them.', [3.0, 2.2, -12.0]),
      info('space', 'A red planet', 'Its red colour comes from dust rich in iron oxide: rust.', [2.6, 3.6, -15.0]),
      info('space', 'The Moon', 'The Moon is about a quarter as wide as the Earth and about 384,000 km away.', [-2.2, 1.9, -8.6]),
    ], { ambient: { asset: 'space-drone', volume: 0.35 } }),
  ];
  tour.start = 'hall';
  ex.tours = [tour];
  const sc = ex.scenes.find((s) => s.id === ex.screens[0].start)!;
  sc.name = 'Tour';
  sc.background = '#000000';
  const layer = makeLayer('tour', 0, 0);
  Object.assign(layer, { x: 0, y: 0, w: W, h: H, name: 'Museum tour' });
  layer.props.tour = tour.id;
  sc.layers = [layer];
  return { doc: ex, files };
}

/** A planetarium: a touch kiosk with tonight's sky (tap stars and planets, buttons, back to the start), and a dome
 *  master of a show (sunset, the stars coming out, Orion and its nebula, the Moon, Sirius, the turning sky). */
function planetarium(): { doc: Exhibit; files: Record<string, Buffer> } {
  const ex = applyTemplate(makeExhibit('Planetarium'), 'Kiosk');
  ex.settings.idleSeconds = 0;
  const W = ex.screens[0].width, H = ex.screens[0].height;
  const kioskSky = defaultSky('Sky tonight', 'SKY-kiosk');
  kioskSky.view = { az: 180, alt: 40, fov: 110 };
  kioskSky.time = { mode: 'now', date: '2026-12-19T14:30:00Z', rate: 1 };
  kioskSky.kiosk = { interactive: true, info: true, buttons: true, resetAfter: 120 };
  const show = defaultSky('Evening show', 'SKY-show');
  show.time = { mode: 'set', date: '2026-12-19T12:05:00Z', rate: 60 };
  show.projection = 'stereographic';
  show.view = { az: 245, alt: 12, fov: 100 };
  show.look = { ...show.look, constellationLines: false, constellationNames: false, starNames: false, dsos: false, labelScale: 1.4, lineWidth: 1.6 };
  show.show = { autoplay: true, loop: true };
  show.kiosk = { interactive: false, info: false, buttons: false, resetAfter: 0 };
  show.steps = [
    { id: 'st1', title: 'Sunset', duration: 14, move: 0, date: '2026-12-19T12:05:00Z', rate: 60, view: { az: 245, alt: 12, fov: 100 }, caption: 'The Sun sets in the south-west' },
    { id: 'st2', title: 'Night falls', duration: 12, move: 8, advance: 1.5, rate: 0, view: { az: 120, alt: 35, fov: 110 }, caption: 'As the sky darkens, the stars come out' },
    { id: 'st3', title: 'Orion', duration: 12, move: 4, target: 'Orion', view: { az: 0, alt: 0, fov: 60 }, look: { constellationLines: true, constellationNames: true }, caption: 'Orion, the hunter, rising in the east' },
    { id: 'st4', title: 'The Orion Nebula', duration: 12, move: 5, target: 'M42', view: { az: 0, alt: 0, fov: 5 }, look: { dsos: true, dsoNames: true, constellationNames: false }, caption: 'The Orion Nebula (M42): a cloud of gas where new stars are born,\nabout 1,300 light-years away' },
    { id: 'st5', title: 'Sirius', duration: 10, move: 5, target: 'Sirius', view: { az: 0, alt: 0, fov: 30 }, look: { dsos: false, starNames: true }, caption: 'Sirius, the brightest star of the night sky, 8.6 light-years away' },
    { id: 'st6', title: 'The Moon', duration: 10, move: 5, target: 'Moon', view: { az: 0, alt: 0, fov: 3 }, caption: 'Tonight’s Moon: more than half of it is lit by the Sun' },
    { id: 'st7', title: 'The sky turns', duration: 16, move: 5, rate: 900, view: { az: 180, alt: 45, fov: 140 }, look: { starNames: false, constellationNames: true }, caption: 'The Earth turns: stars rise in the east and set in the west' },
    { id: 'st8', title: 'All round us', duration: 12, move: 6, rate: 0, view: { az: 180, alt: 0, fov: 200 }, look: { atmosphere: false, ground: false, constellationNames: false }, caption: 'Without the air and the ground, the stars are all round us' },
  ];
  ex.skies = [kioskSky, show];
  ex.domes = [{ id: 'DOME-show', name: 'Evening show dome', source: { kind: 'sky', sky: show.id }, fov: 180, tilt: 0, turn: 0, spin: 0, mask: true }];
  const kiosk = ex.scenes.find((x) => x.id === ex.screens[0].start)!;
  kiosk.name = 'Sky tonight';
  kiosk.background = '#000000';
  const l1 = makeLayer('sky', 0, 0);
  Object.assign(l1, { x: 0, y: 0, w: W, h: H, name: 'Sky tonight' });
  l1.props.sky = kioskSky.id;
  kiosk.layers = [l1];
  const domeScene = makeScene('Dome show', 2048, 2048, '#000000');
  const l2 = makeLayer('dome', 0, 0);
  Object.assign(l2, { x: 0, y: 0, w: 2048, h: 2048, name: 'Dome master' });
  l2.props.dome = 'DOME-show';
  domeScene.layers = [l2];
  ex.scenes.push(domeScene);
  ex.screens.push(makeScreen('Dome', 2048, 2048, domeScene.id));
  return { doc: ex, files: {} };
}

/** 16-bit mono WAV of samples (−1…1). */
function wav(samples: Float32Array, rate: number): Buffer {
  const data = Buffer.alloc(samples.length * 2);
  for (let i = 0; i < samples.length; i++) data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, samples[i])) * 32000), i * 2);
  const head = Buffer.alloc(44);
  head.write('RIFF', 0);
  head.writeUInt32LE(36 + data.length, 4);
  head.write('WAVEfmt ', 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(rate, 24);
  head.writeUInt32LE(rate * 2, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write('data', 36);
  head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}

/** A made-up voice (formant synthesis: a buzzing source through three resonances per vowel, with nasals, hisses,
 *  stops and glides): speech-like sound to lip-sync to until a real voice is recorded. Syllables are
 *  [consonant, vowel, seconds, pitch Hz]; a vowel of '' is a pause. */
function voice(syllables: [string, string, number, number][], rate = 22050): Float32Array {
  const VOWELS: Record<string, [number, number, number]> = { a: [760, 1250, 2550], e: [480, 1900, 2600], i: [320, 2300, 3000], o: [480, 880, 2450], u: [360, 820, 2350] };
  const GLIDES: Record<string, [number, number, number]> = { w: [300, 700, 2300], l: [360, 1100, 2700], r: [420, 1300, 1700], j: [280, 2200, 2900], n: [260, 1500, 2500], m: [250, 1100, 2300] };
  const total = syllables.reduce((a, x) => a + x[2], 0) + 0.2;
  const out = new Float32Array(Math.ceil(total * rate));
  // Three band-pass resonators (state per formant).
  const st = [0, 0, 0].map(() => ({ x1: 0, x2: 0, y1: 0, y2: 0 }));
  const bp = (k: number, x: number, f: number, bw: number) => {
    const w0 = (2 * Math.PI * f) / rate, al = Math.sin(w0) / (2 * (f / bw)), a0 = 1 + al;
    const b0 = al / a0, b2 = -al / a0, a1 = (-2 * Math.cos(w0)) / a0, a2 = (1 - al) / a0;
    const s = st[k];
    const y = b0 * x + b2 * s.x2 - a1 * s.y1 - a2 * s.y2;
    s.x2 = s.x1; s.x1 = x; s.y2 = s.y1; s.y1 = y;
    return y;
  };
  let seed = 12345;
  const noise = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296) * 2 - 1;
  let phase = 0, f0 = syllables[0]?.[3] ?? 200, i = 0;
  let F: [number, number, number] = [500, 1500, 2500];
  let amp = 0;
  const hp = { x: 0, y: 0 };
  for (const [cons, vow, dur, pitch] of syllables) {
    const n = Math.round(dur * rate);
    const target = VOWELS[vow];
    const consN = cons ? Math.round(Math.min(dur * 0.45, ['s', 'sh', 'h'].includes(cons) ? 0.09 : ['t', 'k', 'd', 'p', 'b'].includes(cons) ? 0.05 : 0.06) * rate) : 0;
    const startF: [number, number, number] = GLIDES[cons] ?? target ?? F;
    for (let j = 0; j < n && i < out.length; j++, i++) {
      const inCons = j < consN;
      // Pitch glides to the syllable's, with a little vibrato.
      f0 += (pitch - f0) * 0.0015;
      const f = f0 * (1 + 0.012 * Math.sin((2 * Math.PI * 5.2 * i) / rate));
      phase = (phase + f / rate) % 1;
      // A band-limited buzz (the vocal folds).
      let src = 0;
      const H = Math.min(28, Math.floor(4800 / f));
      for (let h = 1; h <= H; h++) src += Math.sin(2 * Math.PI * h * phase) / h;
      src *= 0.5;
      let x = 0;
      let want = 0;
      if (!target) {
        want = 0;
      } else if (inCons) {
        const u = j / Math.max(1, consN);
        if (cons === 's' || cons === 'sh') {
          // Hiss: high-passed noise, no voice.
          const nz = noise();
          hp.y = 0.6 * (hp.y + nz - hp.x); hp.x = nz;
          x = hp.y * (cons === 's' ? 0.5 : 0.35) * Math.sin(Math.PI * u);
          want = 0;
          amp *= 0.995;
        } else if (cons === 'h') {
          for (let k = 0; k < 3; k++) F[k] += (target[k] - F[k]) * 0.01;
          want = 0;
          x = (bp(0, noise(), F[0], 120) + 0.6 * bp(1, noise(), F[1], 140) + 0.3 * bp(2, noise(), F[2], 180)) * 1.6 * Math.sin(Math.PI * u * 0.5);
        } else if (['t', 'k', 'd', 'p', 'b'].includes(cons)) {
          // A stop: closure, then a burst.
          want = 0;
          amp *= 0.98;
          if (u > 0.7) x = noise() * 0.25 * (1 - (u - 0.7) / 0.3);
        } else {
          // Nasals and glides: quieter voice moving into the vowel.
          for (let k = 0; k < 3; k++) F[k] += ((u < 0.5 ? startF[k] : target[k]) - F[k]) * 0.004;
          want = cons === 'n' || cons === 'm' ? 0.35 : 0.6;
        }
      } else {
        for (let k = 0; k < 3; k++) F[k] += (target[k] - F[k]) * 0.003;
        const tail = n - j < rate * 0.05 ? (n - j) / (rate * 0.05) : 1;
        want = tail;
      }
      amp += (want - amp) * (want > amp ? 0.004 : 0.003);
      const voiced = bp(0, src, F[0], 90) + 0.55 * bp(1, src, F[1], 110) + 0.25 * bp(2, src, F[2], 160);
      out[i] = voiced * amp * 2.2 + x;
    }
    if (!target) F = [500, 1500, 2500];
  }
  let peak = 0;
  for (const v of out) peak = Math.max(peak, Math.abs(v));
  for (let k = 0; k < out.length; k++) out[k] *= 0.8 / (peak || 1);
  return out;
}

/** An animatronic guide: a talking head that looks around when nobody is there, says hello and can be surprised. */
function talkingGuide(): { doc: Exhibit; files: Record<string, Buffer> } {
  const ex = applyTemplate(makeExhibit('Talking guide'), 'Kiosk');
  ex.settings.idleSeconds = 0;
  const W = ex.screens[0].width, H = ex.screens[0].height;
  const rate = 22050;
  const hello = voice([
    ['n', 'a', 0.17, 205], ['m', 'a', 0.2, 228], ['s', 'e', 0.34, 186], ['', '', 0.36, 186],
    ['w', 'e', 0.17, 200], ['k', 'o', 0.19, 214], ['t', 'u', 0.13, 206], ['d', 'a', 0.11, 200], ['m', 'i', 0.17, 222], ['s', 'i', 0.17, 212], ['', 'u', 0.3, 178], ['', '', 0.38, 178],
    ['l', 'e', 0.15, 206], ['m', 'i', 0.13, 210], ['sh', 'o', 0.19, 224], ['j', 'u', 0.13, 205], ['', 'a', 0.11, 198], ['r', 'o', 0.36, 172],
  ], rate);
  const oh = voice([['h', 'o', 0.55, 290], ['', '', 0.1, 220]], rate);
  const helloLen = hello.length / rate, ohLen = oh.length / rate;
  const files: Record<string, Buffer> = { 'assets/guide-hello.wav': wav(hello, rate), 'assets/guide-oh.wav': wav(oh, rate) };
  ex.assets['A-hello'] = asset('A-hello', 'guide-hello.wav', 'audio', files['assets/guide-hello.wav'], { duration: helloLen });
  ex.assets['A-oh'] = asset('A-oh', 'guide-oh.wav', 'audio', files['assets/guide-oh.wav'], { duration: ohLen });

  const ids = ['CH-neck', 'CH-nod', 'CH-jaw', 'CH-eyesx', 'CH-eyesy', 'CH-lids', 'CH-brows'];
  let n = 0;
  const channels = builtinChannels('head', 'C-board', () => ids[n++]);
  // Gentle speeds protect the real mechanism (µs a second).
  for (const c of channels) c.speed = c.id === 'CH-jaw' || c.id === 'CH-lids' ? 0 : 1500;
  const k = (t: number, v: number, mode?: MotionKey['mode']): MotionKey => (mode ? { t, v, mode } : { t, v });
  const blink = (t: number): MotionKey[] => [k(t, 0, 'linear'), k(t + 0.07, 1, 'linear'), k(t + 0.17, 0, 'linear')];
  const clip = (id: string, name: string, duration: number, loop: boolean, tracks: Record<string, MotionKey[]>, audio?: MotionClip['audio']): MotionClip => ({
    id, name, duration, loop, ...(audio ? { audio } : {}), tracks: Object.entries(tracks).map(([channel, keys]) => ({ channel, keys })),
  });
  const look = clip('K-look', 'Look around', 12, true, {
    'CH-neck': [k(0, 0.5), k(2.1, 0.5), k(3.4, 0.25), k(5.5, 0.25), k(7.2, 0.76), k(9.1, 0.76), k(10.6, 0.5), k(12, 0.5)],
    'CH-eyesx': [k(0, 0.5, 'step'), k(2, 0.5, 'linear'), k(2.08, 0.2), k(3.4, 0.5), k(5.4, 0.5, 'linear'), k(5.48, 0.82), k(7.2, 0.5), k(9.9, 0.5, 'linear'), k(9.98, 0.38), k(10.6, 0.5), k(12, 0.5)],
    'CH-eyesy': [k(0, 0.5), k(6.2, 0.5), k(6.6, 0.62), k(8.4, 0.62), k(8.9, 0.5), k(12, 0.5)],
    'CH-nod': [k(0, 0.45), k(3, 0.5), k(6, 0.42), k(9, 0.5), k(12, 0.45)],
    'CH-lids': [k(0, 0, 'step'), ...blink(1.5), ...blink(6.0), ...blink(9.3), k(12, 0)],
    'CH-brows': [k(0, 0.3), k(7.4, 0.3), k(7.8, 0.55), k(8.8, 0.55), k(9.3, 0.3), k(12, 0.3)],
  });
  const start = 0.35;
  const end = start + helloLen + 0.6;
  const hi = clip('K-hello', 'Hello', Math.round(end * 100) / 100, false, {
    'CH-jaw': lipSync(hello, rate, { floor: 28, open: 0.85 }, start),
    'CH-brows': [k(0, 0.3), k(0.25, 0.85), k(1.0, 0.8), k(1.3, 0.45), k(2.0, 0.45), k(2.25, 0.65), k(2.7, 0.42), k(3.6, 0.42), k(3.85, 0.6), k(4.4, 0.35), k(end, 0.3)],
    'CH-nod': [k(0, 0.45), k(0.45, 0.42), k(0.85, 0.78), k(1.3, 0.4), k(2.1, 0.45), k(2.35, 0.58), k(2.6, 0.45), k(3.8, 0.45), k(4.05, 0.6), k(4.4, 0.45), k(end, 0.45)],
    'CH-neck': [k(0, 0.5), k(1.4, 0.5), k(2.0, 0.4), k(2.8, 0.4), k(3.5, 0.6), k(4.3, 0.6), k(end, 0.5)],
    'CH-eyesx': [k(0, 0.5, 'step'), k(1.3, 0.5, 'linear'), k(1.38, 0.34), k(2.0, 0.4), k(2.75, 0.4, 'linear'), k(2.83, 0.68), k(3.5, 0.6), k(4.3, 0.6), k(end, 0.5)],
    'CH-lids': [k(0, 0, 'step'), ...blink(1.15), ...blink(2.9), k(end, 0)],
  }, { asset: 'A-hello', offset: start, volume: 1 });
  const surprise = clip('K-surprise', 'Surprise', 2.8, false, {
    'CH-brows': [k(0, 0.3), k(0.14, 1), k(1.9, 0.9), k(2.8, 0.3)],
    'CH-jaw': [k(0, 0), k(0.12, 0.9), k(0.7, 0.75), k(1.3, 0.15), k(1.7, 0)],
    'CH-nod': [k(0, 0.45), k(0.18, 0.08), k(1.5, 0.15), k(2.8, 0.45)],
    'CH-eyesy': [k(0, 0.5), k(0.15, 0.35), k(1.6, 0.4), k(2.8, 0.5)],
    'CH-lids': [k(0, 0, 'step'), ...blink(2.1), k(2.8, 0)],
  }, { asset: 'A-oh', offset: 0.05, volume: 1 });
  const rig: MotionRig = {
    id: 'RIG-guide', name: 'Guide head', model: { builtin: 'head' },
    controllers: [{ id: 'C-board', name: 'Board', kind: 'board', port: '', baud: 115200, fqbn: 'arduino:avr:uno' }],
    channels, clips: [look, hi, surprise], idle: look.id,
    // Standalone (no computer): a button on the plinth (pin 12 to ground) says hello; an MP3 player plays the voice.
    triggers: [{ pin: 12, clip: hi.id }],
    player: { rx: 10, tx: 11 },
  };
  ex.motions = [rig];

  const sc = ex.scenes.find((x) => x.id === ex.screens[0].start)!;
  sc.name = 'Meet the guide';
  sc.background = '#0d1117';
  const fig = makeLayer('motion', 0, 0);
  Object.assign(fig, { x: 100, y: 80, w: 860, h: 920, name: 'Guide (on screen)' });
  Object.assign(fig.props, { rig: rig.id, angle: 18, background: '#0d1117' });
  const text = (value: string, x: number, y: number, w: number, h: number, size: number, color = '#e6edf3', weight = '600'): Layer => {
    const l = makeLayer('text', x, y);
    Object.assign(l, { w, h, name: value.slice(0, 24) });
    Object.assign(l.props, { text: { en: value }, size, color, weight, align: 'left', valign: 'top' });
    return l;
  };
  const button = (label: string, y: number, clipId: string, bg: string): Layer => {
    const l = makeLayer('button', 1060, y);
    Object.assign(l, { w: 620, h: 130, name: label });
    Object.assign(l.props, { label: { en: label }, size: 44, background: bg });
    l.actions = [{ type: 'motion', rig: rig.id, command: 'play', clip: clipId }];
    return l;
  };
  sc.layers = [
    fig,
    text('Meet the guide', 1060, 150, 760, 110, 76),
    text('An animatronic head: seven hobby servos move its neck, head, jaw, eyes, eyelids and brows. When nobody is there it looks around; press a button and it greets you.', 1060, 290, 740, 260, 32, '#c9d1d9', '400'),
    button('Say hello', 600, hi.id, '#238636'),
    button('Surprise!', 770, surprise.id, '#8957e5'),
    text('On screen: the same moves the real head makes.', 1060, 950, 760, 50, 24, '#8b949e', '400'),
  ];
  return { doc: ex, files };
}

/** A noise generator (deterministic). */
function rng(seed: number) {
  let x = seed >>> 0;
  return () => ((x = (Math.imul(x, 1664525) + 1013904223) >>> 0) / 4294967296);
}

/** Rain: a steady hiss of drops (filtered noise with patters). */
function rainSound(seconds: number, rate = 22050): Float32Array {
  const out = new Float32Array(Math.round(seconds * rate));
  const r = rng(7);
  let lp = 0, lp2 = 0, hp = 0, prev = 0;
  for (let i = 0; i < out.length; i++) {
    const n = r() * 2 - 1;
    lp += (n - lp) * 0.35;
    lp2 += (lp - lp2) * 0.5;
    hp = 0.97 * (hp + lp2 - prev);
    prev = lp2;
    out[i] = hp * 0.5;
  }
  // Drops: short bright ticks.
  for (let k = 0; k < seconds * 60; k++) {
    const at = Math.floor(r() * (out.length - 400)), amp = 0.15 + r() * 0.35, f = 2500 + r() * 3500;
    for (let j = 0; j < 300; j++) out[at + j] += Math.sin((2 * Math.PI * f * j) / rate) * Math.exp(-j / 40) * amp;
  }
  // Seamless loop: the end fades into the start.
  const x = Math.round(rate * 0.5);
  for (let j = 0; j < x; j++) {
    const w = j / x;
    out[j] = out[j] * w + out[out.length - x + j] * (1 - w);
  }
  const looped = out.slice(0, out.length - x);
  let peak = 0;
  for (const v of looped) peak = Math.max(peak, Math.abs(v));
  for (let i = 0; i < looped.length; i++) looped[i] *= 0.6 / peak;
  return looped;
}

/** Thunder: a crack, then rolling rumbles (low noise with swells). */
function thunderSound(seconds: number, rate = 22050): Float32Array {
  const out = new Float32Array(Math.round(seconds * rate));
  const r = rng(11);
  let b = 0, lp = 0;
  const swells = [[0.0, 0.9, 0.08], [0.35, 1.0, 0.6], [1.3, 0.7, 0.9], [2.4, 0.45, 1.2]];
  for (let i = 0; i < out.length; i++) {
    const t = i / rate;
    b = (b + (r() * 2 - 1) * 0.08) * 0.995;
    lp += (b - lp) * 0.08;
    let env = 0;
    for (const [at, amp, len] of swells) if (t >= at) env += amp * Math.exp(-(t - at) / len) * Math.min(1, (t - at) / 0.03);
    const crack = t < 0.25 ? (r() * 2 - 1) * Math.exp(-t / 0.05) * 0.6 : 0;
    out[i] = lp * env * 6 + crack;
  }
  let peak = 0;
  for (const v of out) peak = Math.max(peak, Math.abs(v));
  for (let i = 0; i < out.length; i++) out[i] *= 0.85 / peak;
  return out;
}

/** A bank of clouds with soft edges (RGBA). */
function cloudsPng(w: number, h: number): Buffer {
  const px = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const u = x / w, v = y / h;
      const n = fbm(x / 160, y / 110, 3.7);
      // Thicker in the middle of the bank, flat-ish bottoms.
      const shape = Math.sin(Math.PI * u) ** 0.6 * Math.min(1, (1 - v) * 2.2) * Math.min(1, v * 3.5);
      const a = Math.max(0, Math.min(1, (n * shape - 0.2) * 3.2));
      const shade = 0.72 + 0.28 * Math.min(1, (1 - v) * 1.3) * fbm(x / 60, y / 60, 9.1) * 1.4;
      const i = (y * w + x) * 4;
      px[i] = Math.min(255, 205 * shade + 20);
      px[i + 1] = Math.min(255, 210 * shade + 20);
      px[i + 2] = Math.min(255, 222 * shade + 24);
      px[i + 3] = Math.round(a * 255);
    }
  }
  return png(px, w, h, true);
}

/** The drifting monsoon sky video (scripts/sky-video.c through ffmpeg), or null without gcc and ffmpeg. */
function skyVideo(): Buffer | null {
  const have = (cmd: string, args: string[]) => spawnSync(cmd, args).status === 0;
  if (!have('gcc', ['--version']) || !have('ffmpeg', ['-version'])) return null;
  const dir = join(tmpdir(), 'oex-sky-video');
  mkdirSync(dir, { recursive: true });
  const exe = join(dir, 'sky-video');
  execFileSync('gcc', ['-O3', '-ffast-math', '-o', exe, join(process.cwd(), 'scripts', 'sky-video.c'), '-lm']);
  const out = join(dir, 'monsoon-sky.mp4');
  const frames = execFileSync(exe, ['648', '135', '500'], { maxBuffer: 1 << 30 });
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', '648x135', '-r', '25', '-i', '-', '-vf', 'scale=2592:540:flags=bicubic',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '24', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', out], { input: frames });
  return readFileSync(out);
}

/** A three-projector panorama show (WATCHOUT-style): a drifting sky video across the blended projectors, clouds and
 *  titles moving over it, rain, and an auxiliary lightning timeline started by control cues or the L key. */
function panoramaShow(): { doc: Exhibit; files: Record<string, Buffer> } | null {
  const video = skyVideo();
  if (!video) {
    console.warn('26-monsoon-show: needs gcc and ffmpeg for its video; skipped');
    return null;
  }
  const ex = applyTemplate(makeExhibit('Monsoon panorama show'), 'Linear panorama');
  ex.settings.idleSeconds = 0;
  const stage = ex.screens[0];
  const W = stage.width, H = stage.height;
  const rate = 22050;
  const rain = rainSound(20, rate), thunder = thunderSound(5, rate);
  const files: Record<string, Buffer> = {
    'assets/monsoon-sky.mp4': video,
    'assets/clouds.png': cloudsPng(1600, 500),
    'assets/rain.wav': wav(rain, rate),
    'assets/thunder.wav': wav(thunder, rate),
  };
  ex.assets['A-sky'] = asset('A-sky', 'monsoon-sky.mp4', 'video', files['assets/monsoon-sky.mp4'], { width: 2592, height: 540, duration: 20 });
  ex.assets['A-clouds'] = asset('A-clouds', 'clouds.png', 'image', files['assets/clouds.png'], { width: 1600, height: 500 });
  ex.assets['A-rain'] = asset('A-rain', 'rain.wav', 'audio', files['assets/rain.wav'], { duration: rain.length / rate });
  ex.assets['A-thunder'] = asset('A-thunder', 'thunder.wav', 'audio', files['assets/thunder.wav'], { duration: thunder.length / rate });

  const base = { rotation: 0, scale: 1, opacity: 1, volume: 1, fadeIn: 0, fadeOut: 0, inPoint: 0, rate: 1, loop: false, blend: 'normal' as const, tweens: [] as MediaCue['tweens'] };
  const cue = (id: string, name: string, start: number, duration: number, source: MediaCue['source'], place: Partial<MediaCue>): MediaCue => ({
    id, name, start, duration, source, x: W / 2, y: H / 2, w: W, h: H, ...base, ...place,
  });
  const key = (at: number, value: number, ease: 'linear' | 'smooth' = 'smooth') => ({ at, value, ease });
  const text = (value: string, size: number, weight: string, color: string) => ({ kind: 'layer' as const, type: 'text' as const, props: { text: { en: value }, font: 'Noto Sans', size, weight, color, align: 'center', valign: 'middle', lineHeight: 1.1, background: '', padding: 0 } });

  const main: Timeline = {
    id: 'T-monsoon', name: 'Monsoon', duration: 60, loop: true, stage: stage.id, tracks: [],
    markers: [{ at: 0, name: 'Calm' }, { at: 20, name: 'Storm' }, { at: 50, name: 'Clearing' }],
    cues: [
      { id: 'C-storm1', at: 20, actions: [{ type: 'play', timeline: 'T-lightning' }], label: 'Lightning' },
      { id: 'C-storm2', at: 34, actions: [{ type: 'play', timeline: 'T-lightning' }], label: 'Lightning' },
      { id: 'C-storm3', at: 46.5, actions: [{ type: 'play', timeline: 'T-lightning' }], label: 'Lightning' },
    ],
    layers: [
      { id: 'TL-titles', name: 'Titles', cues: [
        cue('MC-title', 'Monsoon', 2, 12, text('MONSOON', 220, '700', '#f0f6fc'), { y: H * 0.42, w: 2000, h: 280, fadeIn: 1.5, fadeOut: 1.5, tweens: [{ prop: 'scale', keys: [key(0, 0.94, 'linear'), key(12, 1.04, 'linear')] }] }),
      ] },
      { id: 'TL-subtitles', name: 'Subtitles', cues: [
        cue('MC-sub', 'Subtitle', 4, 10, text('How the rains reach Bengaluru', 72, '400', '#c9d1d9'), { y: H * 0.6, w: 2400, h: 110, fadeIn: 1.5, fadeOut: 1.5 }),
      ] },
      { id: 'TL-near', name: 'Clouds near', cues: [
        cue('MC-near', 'Clouds near', 0, 60, { kind: 'asset', asset: 'A-clouds' }, { y: 330, w: 1600, h: 500, scale: 1.5, opacity: 0.85, fadeIn: 3, fadeOut: 3, tweens: [{ prop: 'x', keys: [key(0, -1300, 'linear'), key(60, W + 1300, 'linear')] }] }),
      ] },
      { id: 'TL-far', name: 'Clouds far', cues: [
        cue('MC-far', 'Clouds far', 10, 50, { kind: 'asset', asset: 'A-clouds' }, { y: 190, w: 1600, h: 500, opacity: 0.5, fadeIn: 4, fadeOut: 3, tweens: [{ prop: 'x', keys: [key(0, W + 900, 'linear'), key(50, -900, 'linear')] }] }),
      ] },
      { id: 'TL-sky', name: 'Sky', cues: [
        cue('MC-sky', 'Sky', 0, 60, { kind: 'asset', asset: 'A-sky' }, { loop: true, fadeIn: 3, fadeOut: 3 }),
      ] },
      { id: 'TL-sound', name: 'Sound', cues: [
        cue('MC-rain', 'Rain', 0, 60, { kind: 'asset', asset: 'A-rain' }, { w: W / 4, h: H / 8, loop: true, tweens: [{ prop: 'volume', keys: [key(0, 0), key(8, 0.8), key(52, 0.8), key(60, 0)] }] }),
      ] },
    ],
  };
  const lightning: Timeline = {
    id: 'T-lightning', name: 'Lightning', duration: 5, loop: false, aux: true, stage: stage.id, tracks: [], markers: [], cues: [],
    start: { type: 'key', key: 'l' },
    layers: [
      { id: 'TL-flash', name: 'Flash', cues: [
        cue('MC-flash', 'Flash', 0, 0.7, { kind: 'layer', type: 'shape', props: { shape: 'rect', fill: '#e8f0ff', stroke: '', strokeWidth: 0, radius: 0 } }, {
          blend: 'add', tweens: [{ prop: 'opacity', keys: [key(0, 0, 'linear'), key(0.04, 0.85, 'linear'), key(0.12, 0.15, 'linear'), key(0.2, 0.7, 'linear'), key(0.7, 0, 'linear')] }],
        }),
      ] },
      { id: 'TL-thunder', name: 'Thunder', cues: [
        cue('MC-thunder', 'Thunder', 0.25, 4.75, { kind: 'asset', asset: 'A-thunder' }, { w: W / 4, h: H / 8 }),
      ] },
    ],
  };
  ex.timelines = [main, lightning];
  ex.settings.autoplay = main.id;
  const sc = ex.scenes.find((x) => x.id === stage.start);
  if (sc) {
    sc.name = 'Panorama';
    sc.background = '#000000';
    sc.layers = [];
  }
  return { doc: ex, files };
}

/** A procedural painting (RGBA): a sky, hills and a mosaic of shapes in a palette — lots of detail for AR. */
function painting(w: number, h: number, seed: number, palette: string[]): Uint8Array {
  const r = rng(seed);
  const px = new Uint8Array(w * h * 4);
  const col = palette.map((c) => [parseInt(c.slice(1, 3), 16), parseInt(c.slice(3, 5), 16), parseInt(c.slice(5, 7), 16)]);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const v = y / h, n = fbm(x / 90, y / 70, seed);
      const a = col[0], b = col[1];
      const k = Math.min(1, v * 1.2 + (n - 0.5) * 0.6);
      const i = (y * w + x) * 4;
      for (let c = 0; c < 3; c++) px[i + c] = a[c] + (b[c] - a[c]) * k;
      px[i + 3] = 255;
      // Hills.
      const hill = h * (0.62 + 0.08 * Math.sin(x / 70 + seed) + 0.05 * Math.sin(x / 23));
      if (y > hill) for (let c = 0; c < 3; c++) px[i + c] = col[2][c] * (0.75 + 0.5 * fbm(x / 30, y / 30, seed + 4));
    }
  }
  const shape = (cx: number, cy: number, rr: number, kind: number, c: number[]) => {
    for (let y = Math.max(0, Math.floor(cy - rr)); y < Math.min(h, cy + rr); y++) {
      for (let x = Math.max(0, Math.floor(cx - rr)); x < Math.min(w, cx + rr); x++) {
        const dx = x - cx, dy = y - cy;
        const inside = kind === 0 ? dx * dx + dy * dy < rr * rr : kind === 1 ? Math.abs(dx) + Math.abs(dy) < rr : Math.abs(dy) < rr * 0.35 && Math.abs(dx) < rr;
        if (!inside) continue;
        const i = (y * w + x) * 4;
        const ring = kind === 0 && dx * dx + dy * dy > rr * rr * 0.55;
        for (let k = 0; k < 3; k++) px[i + k] = ring ? 255 - c[k] * 0.6 : c[k];
      }
    }
  };
  for (let k = 0; k < 220; k++) shape(r() * w, r() * h, 6 + r() * 34, Math.floor(r() * 3), col[3 + Math.floor(r() * (col.length - 3))]);
  // A frame.
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (x < 14 || y < 14 || x >= w - 14 || y >= h - 14) {
      const i = (y * w + x) * 4;
      px[i] = 24; px[i + 1] = 28; px[i + 2] = 36;
    }
  }
  return px;
}

/** A small glTF (binary) wind turbine whose rotor turns (an animation named "Spin"). */
function turbineGlb(): Buffer {
  const pos: number[] = [], nor: number[] = [], idx: number[] = [];
  const meshes: { first: number; count: number; material: number }[] = [];
  const box = (cx: number, cy: number, cz: number, sx: number, sy: number, sz: number, material: number) => {
    const first = idx.length;
    const base = pos.length / 3;
    const faces: [number[], number[], number[]][] = [
      [[1, 0, 0], [0, 1, 0], [0, 0, 1]], [[-1, 0, 0], [0, 1, 0], [0, 0, -1]], [[0, 1, 0], [0, 0, 1], [1, 0, 0]],
      [[0, -1, 0], [0, 0, -1], [1, 0, 0]], [[0, 0, 1], [1, 0, 0], [0, 1, 0]], [[0, 0, -1], [-1, 0, 0], [0, 1, 0]],
    ];
    faces.forEach(([n, u, v], f) => {
      for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
        pos.push(cx + (n[0] + u[0] * a + v[0] * b) * sx / 2, cy + (n[1] + u[1] * a + v[1] * b) * sy / 2, cz + (n[2] + u[2] * a + v[2] * b) * sz / 2);
        nor.push(...n);
      }
      const o = base + f * 4;
      idx.push(o, o + 1, o + 2, o, o + 2, o + 3);
    });
    meshes.push({ first, count: idx.length - first, material });
  };
  // Tower (white), nacelle (grey), hub and three blades (white, on the rotor).
  box(0, 0.5, 0, 0.06, 1, 0.06, 0);
  box(0, 1.02, 0.02, 0.1, 0.08, 0.18, 1);
  const rotorFirst = meshes.length;
  box(0, 0, 0, 0.07, 0.07, 0.05, 1);
  for (let k = 0; k < 3; k++) {
    const a = (k * 2 * Math.PI) / 3;
    const b0 = pos.length / 3;
    box(0, 0.25, 0, 0.05, 0.42, 0.012, 0);
    // Turn the blade's vertices about z.
    for (let i = b0; i < pos.length / 3; i++) {
      const x = pos[i * 3], y = pos[i * 3 + 1], nx = nor[i * 3], ny = nor[i * 3 + 1];
      pos[i * 3] = x * Math.cos(a) - y * Math.sin(a);
      pos[i * 3 + 1] = x * Math.sin(a) + y * Math.cos(a);
      nor[i * 3] = nx * Math.cos(a) - ny * Math.sin(a);
      nor[i * 3 + 1] = nx * Math.sin(a) + ny * Math.cos(a);
    }
  }
  const P = Buffer.from(new Float32Array(pos).buffer), N = Buffer.from(new Float32Array(nor).buffer), I = Buffer.from(new Uint16Array(idx).buffer);
  const times = [0, 1, 2, 3], quats: number[] = [];
  for (const t of times) {
    const a = (-t * (2 * Math.PI)) / 3 / 2;
    quats.push(0, 0, Math.sin(a), Math.cos(a));
  }
  const T = Buffer.from(new Float32Array(times).buffer), Q = Buffer.from(new Float32Array(quats).buffer);
  const pad = (b: Buffer) => Buffer.concat([b, Buffer.alloc((4 - (b.length % 4)) % 4)]);
  const parts = [P, N, I, T, Q].map(pad);
  const offsets: number[] = [];
  let at = 0;
  for (const b of parts) { offsets.push(at); at += b.length; }
  const bin = Buffer.concat(parts);
  const mins = [0, 1, 2].map((c) => Math.min(...pos.filter((_, i) => i % 3 === c))), maxs = [0, 1, 2].map((c) => Math.max(...pos.filter((_, i) => i % 3 === c)));
  const prim = (m: { first: number; count: number; material: number }, i: number) => ({ attributes: { POSITION: 0, NORMAL: 1 }, indices: 5 + i, material: m.material });
  const gltf: any = {
    asset: { version: '2.0', generator: 'OpenExhibit examples' },
    scene: 0, scenes: [{ nodes: [0] }],
    nodes: [{ name: 'Turbine', children: [1], mesh: 0 }, { name: 'Rotor', translation: [0, 1.02, 0.13], mesh: 1 }],
    meshes: [{ primitives: meshes.slice(0, rotorFirst).map((m, i) => prim(m, i)) }, { primitives: meshes.slice(rotorFirst).map((m, i) => prim(m, rotorFirst + i)) }],
    materials: [{ name: 'White', pbrMetallicRoughness: { baseColorFactor: [0.92, 0.94, 0.96, 1], metallicFactor: 0.1, roughnessFactor: 0.5 } }, { name: 'Grey', pbrMetallicRoughness: { baseColorFactor: [0.45, 0.5, 0.56, 1], metallicFactor: 0.3, roughnessFactor: 0.4 } }],
    buffers: [{ byteLength: bin.length }],
    bufferViews: [
      { buffer: 0, byteOffset: offsets[0], byteLength: P.length, target: 34962 },
      { buffer: 0, byteOffset: offsets[1], byteLength: N.length, target: 34962 },
      { buffer: 0, byteOffset: offsets[2], byteLength: I.length, target: 34963 },
      { buffer: 0, byteOffset: offsets[3], byteLength: T.length },
      { buffer: 0, byteOffset: offsets[4], byteLength: Q.length },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: pos.length / 3, type: 'VEC3', min: mins, max: maxs },
      { bufferView: 1, componentType: 5126, count: nor.length / 3, type: 'VEC3' },
      { bufferView: 3, componentType: 5126, count: 4, type: 'SCALAR', min: [0], max: [3] },
      { bufferView: 4, componentType: 5126, count: 4, type: 'VEC4' },
    ],
    animations: [{ name: 'Spin', samplers: [{ input: 2, output: 3, interpolation: 'LINEAR' }], channels: [{ sampler: 0, target: { node: 1, path: 'rotation' } }] }],
  };
  // Index accessors, one per primitive (after the four above).
  meshes.forEach((m) => gltf.accessors.push({ bufferView: 2, byteOffset: m.first * 2, componentType: 5123, count: m.count, type: 'SCALAR' }));
  // Primitive indices refer to accessors 4…: shift.
  for (const mesh of gltf.meshes) for (const pr of mesh.primitives) pr.indices -= 1;
  const json = pad(Buffer.from(JSON.stringify(gltf)));
  const jsonPadded = Buffer.concat([json.subarray(0, json.length), Buffer.alloc(0)]);
  for (let i = Buffer.from(JSON.stringify(gltf)).length; i < jsonPadded.length; i++) jsonPadded[i] = 0x20;
  const head = Buffer.alloc(12);
  head.writeUInt32LE(0x46546c67, 0);
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(12 + 8 + jsonPadded.length + 8 + bin.length, 8);
  const ch = (type: number, data: Buffer) => {
    const h2 = Buffer.alloc(8);
    h2.writeUInt32LE(data.length, 0);
    h2.writeUInt32LE(type, 4);
    return Buffer.concat([h2, data]);
  };
  return Buffer.concat([head, ch(0x4e4f534a, jsonPadded), ch(0x004e4942, bin)]);
}

/** Wind: rushing noise, rising and falling. */
function windSound(seconds: number, rate = 22050): Float32Array {
  const out = new Float32Array(Math.round(seconds * rate));
  const r = rng(21);
  let lp = 0, lp2 = 0;
  for (let i = 0; i < out.length; i++) {
    const t = i / rate;
    lp += (r() * 2 - 1 - lp) * 0.05;
    lp2 += (lp - lp2) * 0.2;
    const gust = 0.55 + 0.45 * Math.sin((2 * Math.PI * t) / seconds) * Math.sin((2 * Math.PI * t * 3) / seconds);
    out[i] = lp2 * gust * 6;
  }
  let peak = 0;
  for (const v of out) peak = Math.max(peak, Math.abs(v));
  for (let i = 0; i < out.length; i++) out[i] *= 0.7 / peak;
  return out;
}

/** AR panels: two painted panels that phones (or the kiosk camera) recognise — a cloud video with a caption and a
 *  link on one, a turning wind turbine rising out of the other with the sound of wind. */
function arPanels(): { doc: Exhibit; files: Record<string, Buffer> } {
  const ex = applyTemplate(makeExhibit('AR panels'), 'Kiosk');
  ex.settings.idleSeconds = 0;
  const W = ex.screens[0].width, H = ex.screens[0].height;
  const files: Record<string, Buffer> = {};
  const jpg = (rgba: Uint8Array, w: number, h: number) => Buffer.from(jpeg.encode({ data: rgba, width: w, height: h }, 88).data);
  files['assets/panel-monsoon.jpg'] = jpg(painting(1200, 900, 3, ['#1c2b4a', '#6d7fa3', '#2f4f3a', '#f0c75e', '#e86a5b', '#f4f1ea', '#3a7bd5', '#151a22']), 1200, 900);
  files['assets/panel-wind.jpg'] = jpg(painting(1200, 900, 8, ['#87b5d6', '#e8eef2', '#5b7a3a', '#d1495b', '#00798c', '#edae49', '#30638e', '#1d1d1d']), 1200, 900);
  files['assets/turbine.glb'] = turbineGlb();
  const rate = 22050;
  const wind = windSound(12, rate);
  files['assets/wind.wav'] = wav(wind, rate);
  ex.assets['A-panel1'] = asset('A-panel1', 'panel-monsoon.jpg', 'image', files['assets/panel-monsoon.jpg'], { width: 1200, height: 900 });
  ex.assets['A-panel2'] = asset('A-panel2', 'panel-wind.jpg', 'image', files['assets/panel-wind.jpg'], { width: 1200, height: 900 });
  ex.assets['A-turbine'] = asset('A-turbine', 'turbine.glb', 'model', files['assets/turbine.glb']);
  ex.assets['A-wind'] = asset('A-wind', 'wind.wav', 'audio', files['assets/wind.wav'], { duration: wind.length / rate });
  // A small cloud video (the monsoon sky, smaller), when the tools to make it are here.
  const sky = skyVideo();
  if (sky) {
    const dir = join(tmpdir(), 'oex-sky-video');
    writeFileSync(join(dir, 'sky-in.mp4'), sky);
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', join(dir, 'sky-in.mp4'), '-t', '10', '-vf', 'crop=1200:540:600:0,scale=640:288', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '26', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', join(dir, 'clouds.mp4')]);
    files['assets/clouds.mp4'] = readFileSync(join(dir, 'clouds.mp4'));
    ex.assets['A-clouds'] = asset('A-clouds', 'clouds.mp4', 'video', files['assets/clouds.mp4'], { width: 640, height: 288, duration: 10 });
  }
  const item = (p: Partial<ArExperience['targets'][number]['items'][number]> & { id: string; name: string; kind: any }) => ({ x: 0, y: 0, z: 0.002, w: 0.6, h: 0.3, rotation: 0, tilt: 0, opacity: 1, appear: 'fade' as const, ...p });
  const exp: ArExperience = {
    id: 'AR-panels', name: 'Panels', title: 'Weather panels in AR', intro: 'Point your phone at a panel with the AR sign: the monsoon sky moves, and a wind turbine turns.', accent: '#1f6feb',
    maxTrack: 1, smoothing: 0.5, fov: 65,
    targets: [
      { id: 'ART-monsoon', name: 'Monsoon panel', image: 'A-panel1', widthCm: 60, items: [
        ...(sky ? [item({ id: 'ARI-video', name: 'Moving sky', kind: 'video', asset: 'A-clouds', y: 0.13, w: 0.94, h: 0.42, loop: true, volume: 0, key: { mode: 'none', color: '#00ff00', tolerance: 0.12, softness: 0.08 } })] : []),
        item({ id: 'ARI-caption', name: 'Caption', kind: 'text', y: -0.19, w: 0.86, h: 0.12, text: 'Monsoon winds carry ocean moisture inland', color: '#ffffff', background: '#0d1117cc', appear: 'rise' }),
        item({ id: 'ARI-link', name: 'More', kind: 'button', y: -0.31, w: 0.34, h: 0.08, z: 0.004, text: 'Read more', color: '#ffffff', background: '#1f6feb', does: 'link', link: 'https://en.wikipedia.org/wiki/Monsoon_of_South_Asia', appear: 'grow' }),
      ] },
      { id: 'ART-wind', name: 'Wind panel', image: 'A-panel2', widthCm: 60, items: [
        item({ id: 'ARI-turbine', name: 'Turbine', kind: 'model', asset: 'A-turbine', y: -0.25, z: 0, w: 0.5, h: 0.5, tilt: 0, appear: 'grow', animation: 'Spin' }),
        item({ id: 'ARI-wind', name: 'Wind', kind: 'audio', asset: 'A-wind', loop: true, volume: 0.8 }),
        item({ id: 'ARI-label', name: 'Label', kind: 'text', x: 0.28, y: 0.27, w: 0.36, h: 0.1, z: 0.01, text: 'Wind power', color: '#1d1d1d', background: '#ffffffdd', appear: 'grow' }),
      ] },
    ],
  };
  ex.arExperiences = [exp];
  // The kiosk: a camera over the panels (a magic window) with a title.
  const sc = ex.scenes.find((x) => x.id === ex.screens[0].start)!;
  sc.name = 'Magic window';
  sc.background = '#000000';
  const l = makeLayer('ar', 0, 0);
  Object.assign(l, { x: 0, y: 0, w: W, h: H, name: 'Camera with AR' });
  Object.assign(l.props, { ar: exp.id, hint: true, hintText: 'Hold a panel card up to the camera' });
  sc.layers = [l];
  return { doc: ex, files };
}

/** A science passport over three kiosks: stamps at each, a quiz that adds points and a badge, a leaderboard. */
function sciencePassport(): { doc: Exhibit; files: Record<string, Buffer> } {
  const ex = applyTemplate(makeExhibit('Science passport'), 'Multiple kiosks');
  ex.settings.idleSeconds = 0;
  const pc: PassportConfig = {
    enabled: true, name: 'Science passport', carriers: { card: true, nfc: true, phone: true }, anyCard: true,
    stations: [
      { id: 'PS-space', name: 'Space', icon: '🚀', points: 10 },
      { id: 'PS-energy', name: 'Energy', icon: '⚡', points: 10 },
      { id: 'PS-life', name: 'Life', icon: '🧬', points: 10 },
    ],
    badges: [
      { id: 'PB-explorer', name: 'Explorer', icon: '🧭', about: 'A stamp at every station', rule: { kind: 'stamps', count: 3 } },
      { id: 'PB-curious', name: 'Curious mind', icon: '💡', about: 'A quiz answered right', rule: { kind: 'field', field: 'quiz', atLeast: 1 } },
    ],
    fields: [{ name: 'quiz', label: 'Quiz answers right', kind: 'number' }],
    takeHome: { title: 'My science passport', intro: 'Stamps, badges and scores from your visit to the science centre.', accent: '#1f6feb', photos: true },
    leaderboard: { enabled: true, size: 8 },
  };
  ex.passport = pc;
  const text = (value: string, x: number, y: number, w: number, h: number, size: number, color = '#e6edf3'): Layer => {
    const l = makeLayer('text', x, y);
    Object.assign(l, { w, h, name: value.slice(0, 24) });
    Object.assign(l.props, { text: { en: value }, size, color, weight: '600', align: 'center', valign: 'middle' });
    return l;
  };
  const station = (id: string, x: number, y: number, w: number, h: number, props: Record<string, unknown>): Layer => {
    const l = makeLayer('passport', x, y);
    Object.assign(l, { x, y, w, h, name: `Passport ${id}` });
    Object.assign(l.props, { station: id, ...props });
    return l;
  };
  ex.screens.forEach((scr, i) => {
    const sc = ex.scenes.find((x) => x.id === scr.start)!;
    const W = scr.width, H = scr.height;
    sc.background = '#0d1117';
    if (i === 0) {
      sc.name = 'Space station';
      const yes = makeLayer('button', W / 2 - 340, H - 170);
      Object.assign(yes, { w: 300, h: 110, name: 'Yes' });
      Object.assign(yes.props, { label: { en: 'Yes' }, size: 44, background: '#238636' });
      yes.actions = [{ type: 'passport', op: 'add', field: 'quiz', value: { value: 1 } }, { type: 'passport', op: 'points', value: { value: 5 } }, { type: 'set', var: 'answer', value: { value: 'Right! The Sun is our nearest star.' } }];
      const no = makeLayer('button', W / 2 + 40, H - 170);
      Object.assign(no, { w: 300, h: 110, name: 'No' });
      Object.assign(no.props, { label: { en: 'No' }, size: 44, background: '#30363d' });
      no.actions = [{ type: 'set', var: 'answer', value: { value: 'Not quite: the Sun is a star, the nearest one.' } }];
      const answer = text('{answer}', 0, H - 260, W, 70, 34, '#e3b341');
      sc.layers = [station('PS-space', 0, 0, W, H - 280, { useCamera: false, keys: true, showQr: true }), text('Quiz: is the Sun a star? (scan your passport first)', 0, H - 330, W, 70, 36), answer, yes, no];
    } else if (i === 1) {
      sc.name = 'Energy station';
      sc.layers = [station('PS-energy', 0, 0, W, H, { useCamera: true, keys: true, showQr: true })];
    } else {
      sc.name = 'Life station and leaders';
      sc.layers = [station('PS-life', 0, 0, W / 2, H, { useCamera: false, keys: true, showQr: true }), station('', W / 2, 0, W / 2, H, { mode: 'leaders', prompt: 'Top explorers today' })];
    }
  });
  ex.variables.push({ name: 'answer', value: '' });
  // A new visit clears the quiz answer shown.
  ex.rules.push({ id: newId('R'), name: 'New passport scan clears the answer', enabled: true, when: { type: 'passport', what: 'checkin', station: 'PS-space' }, if: [], do: [{ type: 'set', var: 'answer', value: { value: '' } }] });
  return { doc: ex, files: {} };
}

/** The made-up island of Sereth: its map (generated: coasts, hills, rivers, a compass rose), with the places asked for
 *  snapped onto land, the coast or the sea. Null without gcc. */
function serethMap(wanted: [string, 'land' | 'coast' | 'sea' | 'peak', number, number][]): { jpg: Buffer; at: Record<string, [number, number, number]> } | null {
  if (spawnSync('gcc', ['--version']).status !== 0) return null;
  const dir = join(tmpdir(), 'oex-story-map');
  mkdirSync(dir, { recursive: true });
  const exe = join(dir, 'story-map');
  execFileSync('gcc', ['-O3', '-ffast-math', '-o', exe, join(process.cwd(), 'scripts', 'story-map.c'), '-lm']);
  writeFileSync(join(dir, 'wanted.txt'), wanted.map((w) => w.join(' ')).join('\n') + '\n');
  const W = 1800, H = 1200;
  const raw = execFileSync(exe, [String(W), String(H), join(dir, 'wanted.txt'), join(dir, 'found.txt')], { maxBuffer: 1 << 28 });
  const at: Record<string, [number, number, number]> = {};
  for (const line of readFileSync(join(dir, 'found.txt'), 'utf8').split('\n')) {
    const [name, x, y, d] = line.trim().split(/\s+/);
    if (name) at[name] = [Number(x), Number(y), Number(d)];
  }
  const rgba = new Uint8Array(W * H * 4);
  for (let i = 0; i < W * H; i++) {
    rgba[i * 4] = raw[i * 3];
    rgba[i * 4 + 1] = raw[i * 3 + 1];
    rgba[i * 4 + 2] = raw[i * 3 + 2];
    rgba[i * 4 + 3] = 255;
  }
  return { jpg: Buffer.from(jpeg.encode({ data: rgba, width: W, height: H }, 88).data), at };
}

/** A story world for a touch kiosk, wholly made up (no real history): the island of Sereth, its lens-makers, its
 *  lighthouse, its tide clock and the first airship across the sea — people, places, inventions, events, a guild,
 *  ideas, a family over three generations, a map, a timeline, relations and a curator's board. */
function serethStory(): { doc: Exhibit; files: Record<string, Buffer> } | null {
  const map = serethMap([
    ['port', 'land', 0.645, 0.695], ['lantern', 'coast', 0.705, 0.775], ['peak', 'peak', 0.5, 0.3], ['observatory', 'land', 0.535, 0.335],
    ['glasshollow', 'land', 0.345, 0.515], ['saltwind', 'land', 0.8, 0.47], ['eastreach', 'land', 1.36, 0.42], ['gullrocks', 'sea', 0.86, 0.905],
    ['glassisle', 'land', 0.16, 0.29], ['twins', 'land', 0.33, 0.88], ['expanse', 'sea', 1.08, 0.25], ['fog', 'sea', 1.08, 0.9],
  ]);
  if (!map) {
    console.log('29-island-of-makers: skipped (needs gcc)');
    return null;
  }
  const ex = applyTemplate(makeExhibit('The island of makers'), 'Kiosk');
  ex.settings.idleSeconds = 0;
  ex.assets['sereth-map'] = asset('sereth-map', 'sereth-map.jpg', 'image', map.jpg, { width: 1800, height: 1200 });
  const y = (n: number, approx = false): StoryDate => (approx ? { y: n, approx } : { y: n });
  type E = Omit<StoryEntry, 'tags' | 'fields' | 'summary' | 'body'> & Partial<Pick<StoryEntry, 'tags' | 'fields' | 'summary' | 'body'>>;
  const entries: StoryEntry[] = ([
    // People: the Valen family and the makers around them.
    { id: 'orin', kind: 'person', name: 'Orin Valen', start: y(102), end: y(171), partners: ['mira'], fields: { role: 'Lens-grinder; founded the Valen workshop', home: 'Port Lumen' }, tags: ['optics', 'Valen family'],
      summary: 'The lens-grinder who taught Sereth to see far.',
      body: 'Orin Valen ground his first lens from sea-glass found on the beaches of [[Glass Isle]]. His workshop in [[Port Lumen]] made spectacles and magnifiers, and in 140 the [[Starfinder]], the island’s first good telescope.\n\nHe learned glass from [[Sefa Ironleaf]], helped found the [[Lens Guild]] and married the astronomer [[Mira Valen]]. Their children [[Tamsin Valen]] and [[Edrik Valen]] both became makers.\n\n# A saying of his\n- “A lens is only sand that has learned patience.”' },
    { id: 'mira', kind: 'person', name: 'Mira Valen', start: y(105), end: y(180), fields: { role: 'Astronomer; charted the Ninefold Comet', home: 'Mount Varrow' }, tags: ['astronomy', 'Valen family'],
      summary: 'Astronomer of the Varrow Observatory.',
      body: 'Mira Valen spent forty winters on [[Mount Varrow]], where she ran the [[Varrow Observatory]]. With her husband’s [[Starfinder]] she followed the [[Ninefold Comet]] across the sky in 148, drew its path night by night in the [[Atlas of the Ninefold Sky]] and worked out that it would come back in 223. It did.\n\nShe taught her daughter [[Tamsin Valen]] how glass bends light — the idea behind the [[Ring lens]].' },
    { id: 'tamsin', kind: 'person', name: 'Tamsin Valen', start: y(128), end: y(199), parents: ['orin', 'mira'], partners: ['hal'], fields: { role: 'Engineer; built the Great Lantern', home: 'Port Lumen' }, tags: ['optics', 'Valen family'],
      summary: 'The engineer who lit the Great Lantern.',
      body: 'After the [[Long Fog]], when ships ran aground on the [[Gull Rocks]], Tamsin Valen promised a light that no fog could hide. She designed the [[Ring lens]] and built the [[Great Lantern]] on the eastern headland of [[Lumen Bay]]; she lit it herself in 175.\n\nShe married the shipwright [[Hal Breck]]. Their son [[Lio Valen]] grew up climbing the Lantern’s stairs.' },
    { id: 'edrik', kind: 'person', name: 'Edrik Valen', start: y(131), end: y(190), parents: ['orin', 'mira'], fields: { role: 'Clockmaker; made the Tide Clock', home: 'Port Lumen' }, tags: ['clocks', 'Valen family'],
      summary: 'The clockmaker who put the tides into gears.',
      body: 'The younger child of [[Orin Valen]] and [[Mira Valen]] loved gears more than glass. His [[Tide Clock]] of 170 tells the sailors of [[Port Lumen]] when the tide will turn, worked out from the Moon — see [[Tide-reckoning]].\n\nHis daughter [[Nessa Valen]] built the windmills of [[Saltwind Downs]].' },
    { id: 'hal', kind: 'person', name: 'Hal Breck', start: y(125), end: y(188), fields: { role: 'Shipwright', home: 'Port Lumen' }, tags: ['ships'],
      summary: 'Shipwright of Port Lumen.',
      body: 'Hal Breck built fishing boats in [[Port Lumen]] — and the long spiral stairs of the [[Great Lantern]]. He married [[Tamsin Valen]].' },
    { id: 'lio', kind: 'person', name: 'Lio Valen', start: y(156), end: y(231), parents: ['tamsin', 'hal'], fields: { role: 'Airship pilot', home: 'Saltwind Downs' }, tags: ['flight', 'Valen family'],
      summary: 'The pilot of the first crossing of the Grey Expanse.',
      body: 'The son of [[Tamsin Valen]] and [[Hal Breck]]. With the engineer [[Corvin Thale]] he built the airship [[Kestrel]], and in 207 flew the first [[Crossing of the Grey Expanse]] to [[Eastreach]] — turning once to see the beam of his mother’s [[Great Lantern]] behind him.' },
    { id: 'nessa', kind: 'person', name: 'Nessa Valen', start: y(160), end: y(240), parents: ['edrik'], fields: { role: 'Engineer of the Saltwind Mills', home: 'Saltwind Downs' }, tags: ['wind', 'Valen family'],
      summary: 'The engineer who harnessed the wind.',
      body: 'The daughter of [[Edrik Valen]]. On the windy [[Saltwind Downs]] she raised the [[Saltwind Mills]], which pump fresh water to [[Port Lumen]] and grind the island’s grain. Later she led the [[Lens Guild]].' },
    { id: 'corvin', kind: 'person', name: 'Corvin Thale', start: y(150), end: y(222), fields: { role: 'Engine-builder; built the Kestrel', home: 'Glasshollow' }, tags: ['flight'],
      summary: 'The engine-builder of the Kestrel.',
      body: 'An engine-builder from [[Glasshollow]] who made light, strong frames of bamboo and glassweave. With [[Lio Valen]] he built the [[Kestrel]] and flew with him across the [[Grey Expanse]].' },
    { id: 'sefa', kind: 'person', name: 'Sefa Ironleaf', start: y(88, true), end: y(160), fields: { role: 'Master of the glassworks', home: 'Glasshollow' }, tags: ['glass'],
      summary: 'Master of the glassworks at Glasshollow.',
      body: 'Sefa Ironleaf ran the furnaces of [[Glasshollow]], whose clear glass went into the [[Starfinder]]. She taught [[Orin Valen]] and helped found the [[Lens Guild]].' },
    { id: 'ysolde', kind: 'person', name: 'Ysolde Marr', start: y(170), end: y(245), fields: { role: 'Traveller and writer', home: 'Eastreach' }, tags: ['books'],
      summary: 'The writer who made Sereth famous across the sea.',
      body: 'A writer from [[Eastreach]] who came over on the [[Kestrel]]’s second voyage and stayed a year. Her [[Letters from Sereth]] describe the [[Great Lantern]], the [[Tide Clock]] and the people she met.' },
    // Places.
    { id: 'sereth', kind: 'place', name: 'Sereth', fields: { region: 'The Grey Expanse', known: 'Lenses, lights and clocks' }, summary: 'An island of makers in the Grey Expanse.',
      body: 'Sereth is an island of farms, workshops and windy hills, known for its lenses, lights and clocks. Its chief town is [[Port Lumen]] on [[Lumen Bay]]; its highest point is [[Mount Varrow]].\n\nAcross the [[Grey Expanse]] lies [[Eastreach]], reached at last by air in 207.' },
    { id: 'port', kind: 'place', name: 'Port Lumen', fields: { region: 'Sereth', known: 'Harbour and workshops' }, summary: 'The harbour town at the head of Lumen Bay.',
      body: 'Where the River Lume meets the sea. Here are the workshop of [[Orin Valen]], the hall of the [[Lens Guild]] and the [[Tide Clock]]. Every spring the town floats lanterns on the bay for the [[Festival of Lanterns]].' },
    { id: 'bay', kind: 'place', name: 'Lumen Bay', fields: { region: 'Sereth', known: 'A sheltered harbour' }, summary: 'A wide bay on the south coast.',
      body: 'Sheltered by two headlands; the [[Great Lantern]] stands on the eastern one. Beyond the bay lie the [[Gull Rocks]].' },
    { id: 'varrow', kind: 'place', name: 'Mount Varrow', fields: { region: 'Sereth', known: 'The highest point of the island' }, summary: 'The mountain of clear nights.',
      body: 'Dry air and clear nights made its summit the place for the [[Varrow Observatory]]. Two rivers start on its slopes: the Lume, flowing south to [[Port Lumen]], and the Wend, flowing west past [[Glasshollow]].' },
    { id: 'observatory', kind: 'place', name: 'Varrow Observatory', start: y(132), fields: { region: 'Mount Varrow', known: 'Star-watching' }, summary: 'The observatory on the summit of Mount Varrow.',
      body: 'Run for forty winters by [[Mira Valen]]. The [[Starfinder]] still stands in its dome.' },
    { id: 'glasshollow', kind: 'place', name: 'Glasshollow', fields: { region: 'Sereth', known: 'Glassworks' }, summary: 'The glassmakers’ village in the valley of the Wend.',
      body: 'Fine white sand from the river and beech wood for the furnaces made it the home of glass. [[Sefa Ironleaf]] worked here; [[Corvin Thale]] was born here.' },
    { id: 'glassisle', kind: 'place', name: 'Glass Isle', fields: { region: 'West of Sereth', known: 'Sea-glass beaches' }, summary: 'A small island whose beaches glitter with sea-glass.',
      body: 'West of [[Sereth]]. [[Orin Valen]] ground his first lens from a piece of its sea-glass.' },
    { id: 'saltwind', kind: 'place', name: 'Saltwind Downs', fields: { region: 'Sereth', known: 'Windmills and the airfield' }, summary: 'Grassy hills where the wind never stops.',
      body: 'Home of the [[Saltwind Mills]], and the field from which the [[Kestrel]] took off in 207.' },
    { id: 'gull', kind: 'place', name: 'Gull Rocks', fields: { region: 'Off the south coast', known: 'Hidden reefs' }, summary: 'Low rocks hidden at high tide.',
      body: 'South-east of [[Lumen Bay]]. During the [[Long Fog]] several ships ran aground here; none has since, thanks to the [[Great Lantern]].' },
    { id: 'eastreach', kind: 'place', name: 'Eastreach', fields: { region: 'Across the Grey Expanse', known: 'A long, hilly land' }, summary: 'The land across the Grey Expanse.',
      body: 'For centuries the [[Grey Expanse]] was too stormy for the small boats of [[Sereth]]. The [[Kestrel]] reached Eastreach by air in 207. [[Ysolde Marr]] came from here.' },
    { id: 'expanse', kind: 'place', name: 'Grey Expanse', aliases: ['The Grey Expanse'], fields: { region: 'The sea', known: 'Fogs and strong winds' }, summary: 'The wide, grey sea between Sereth and Eastreach.',
      body: 'Known for sudden fogs — like the [[Long Fog]] — and for winds that turned the sails of the [[Saltwind Mills]] and carried the [[Kestrel]] east.' },
    // Inventions and works.
    { id: 'starfinder', kind: 'object', name: 'Starfinder', aliases: ['The Starfinder'], start: y(140), fields: { made: 'Brass and Glasshollow glass', where: 'Varrow Observatory' }, tags: ['optics'], summary: 'The first good telescope of Sereth.',
      body: 'Made by [[Orin Valen]] in 140 with glass from the furnaces of [[Sefa Ironleaf]]. Its two lenses gather the faint light of stars and magnify it. [[Mira Valen]] followed the [[Ninefold Comet]] with it.' },
    { id: 'lantern', kind: 'object', name: 'Great Lantern', aliases: ['The Great Lantern'], start: y(168), end: y(175), fields: { made: 'Stone, brass and a ring lens', where: 'The eastern headland of Lumen Bay' }, tags: ['optics', 'light'],
      summary: 'The lighthouse of Sereth, lit in 175.',
      body: 'Built by [[Tamsin Valen]] after the [[Long Fog]]. Its [[Ring lens]] gathers the light of one lamp into a beam that sailors see far out on the [[Grey Expanse]]; the lens turns, so the beam sweeps round once a minute. The stairs are by [[Hal Breck]]; the [[Lamplighters]] keep it.\n\nOn the night of the [[Festival of Lanterns]] the whole town answers it with lamps of its own.' },
    { id: 'tideclock', kind: 'object', name: 'Tide Clock', aliases: ['The Tide Clock'], start: y(170), fields: { made: 'Bronze gears and an iron frame', where: 'The harbour square, Port Lumen' }, tags: ['clocks'],
      summary: 'A clock that also tells the tide.',
      body: 'By [[Edrik Valen]]. Beside the hours, a second dial shows high and low tide, turned by gears that follow the Moon — [[Tide-reckoning]] in bronze.' },
    { id: 'atlas', kind: 'object', name: 'Atlas of the Ninefold Sky', start: y(150), fields: { made: 'A printed book', where: 'The Lens Guild library' }, tags: ['astronomy', 'books'],
      summary: 'Mira Valen’s star atlas.',
      body: 'Forty maps of the stars by [[Mira Valen]], with the path of the [[Ninefold Comet]] drawn night by night.' },
    { id: 'kestrel', kind: 'object', name: 'Kestrel', aliases: ['The Kestrel'], start: y(205), fields: { made: 'Bamboo, glassweave and a gas bag', where: 'Saltwind Downs' }, tags: ['flight'],
      summary: 'The airship that first crossed the Grey Expanse.',
      body: 'Built by [[Lio Valen]] and [[Corvin Thale]]. A long bag of gas lighter than air lifts it ([[Lighter-than-air flight]]); a small steam engine turns its propeller. It made the [[Crossing of the Grey Expanse]] in 207.' },
    { id: 'mills', kind: 'object', name: 'Saltwind Mills', aliases: ['The Saltwind Mills'], start: y(210), fields: { made: 'Timber and canvas sails', where: 'Saltwind Downs' }, tags: ['wind'],
      summary: 'Twelve windmills on the downs.',
      body: 'By [[Nessa Valen]]. They pump fresh water to [[Port Lumen]] and grind the island’s grain.' },
    { id: 'letters', kind: 'object', name: 'Letters from Sereth', start: y(212), fields: { made: 'A book of letters', where: 'Libraries on both shores' }, tags: ['books'],
      summary: 'Ysolde Marr’s letters home.',
      body: 'Letters by [[Ysolde Marr]] to her family in [[Eastreach]], about the [[Great Lantern]], the [[Tide Clock]] and the people of [[Sereth]].' },
    // Events.
    { id: 'comet', kind: 'event', name: 'Ninefold Comet', aliases: ['The Ninefold Comet'], start: y(148), fields: { where: 'The night sky', outcome: 'Charted by Mira Valen' }, tags: ['astronomy'],
      summary: 'A bright comet with nine tails, seen for forty nights.',
      body: '[[Mira Valen]] followed it with the [[Starfinder]] and worked out from its path that it would return after 75 years — in 223. It came back as she said.' },
    { id: 'fog', kind: 'event', name: 'Long Fog', aliases: ['The Long Fog'], start: y(164), end: y(166), fields: { where: 'Lumen Bay and the Gull Rocks', outcome: 'The Great Lantern was built' },
      summary: 'Two winters of thick fog on the south coast.',
      body: 'Ships ran aground on the [[Gull Rocks]] and the harbour of [[Port Lumen]] fell quiet. The fog moved [[Tamsin Valen]] to build the [[Great Lantern]].' },
    { id: 'lighting', kind: 'event', name: 'Lighting of the Great Lantern', start: y(175), fields: { where: 'Lumen Bay', outcome: 'A safe harbour, day and night' },
      summary: 'The night the Lantern was first lit.',
      body: 'On the first night of spring 175 [[Tamsin Valen]] lit the lamp of the [[Great Lantern]]. The town answered with paper lamps — the first [[Festival of Lanterns]].' },
    { id: 'crossing', kind: 'event', name: 'Crossing of the Grey Expanse', start: y(207), fields: { where: 'From Saltwind Downs to Eastreach', outcome: 'Sereth and Eastreach meet' }, tags: ['flight'],
      summary: 'The first flight across the sea.',
      body: '[[Lio Valen]] and [[Corvin Thale]] flew the [[Kestrel]] from [[Saltwind Downs]] over the [[Grey Expanse]] to [[Eastreach]] in a day and a night.' },
    { id: 'festival', kind: 'event', name: 'Festival of Lanterns', start: y(175), fields: { where: 'Lumen Bay, every spring', outcome: 'A yearly festival' },
      summary: 'Lanterns on the bay every spring.',
      body: 'Since the [[Lighting of the Great Lantern]], the people of [[Port Lumen]] float paper lanterns on [[Lumen Bay]] each spring.' },
    // Groups and ideas.
    { id: 'guild', kind: 'group', name: 'Lens Guild', aliases: ['The Lens Guild'], start: y(120), fields: { type: 'A guild of makers', seat: 'The Guild Hall, Port Lumen' },
      summary: 'The makers’ guild of Sereth.',
      body: 'Founded in 120 by [[Orin Valen]], [[Sefa Ironleaf]] and other makers to share their skills and train apprentices. Its library keeps the [[Atlas of the Ninefold Sky]]. [[Nessa Valen]] later led it.' },
    { id: 'lamplighters', kind: 'group', name: 'Lamplighters', aliases: ['The Lamplighters'], start: y(175), fields: { type: 'Keepers of the Lantern', seat: 'The Great Lantern' },
      summary: 'The keepers of the Great Lantern.',
      body: 'Every day they trim the lamp, wind the clockwork that turns the lens and polish the [[Ring lens]] of the [[Great Lantern]].' },
    { id: 'ringlens', kind: 'idea', name: 'Ring lens', fields: { field: 'Optics' }, tags: ['optics'],
      summary: 'A lens made of rings of glass.',
      body: 'Instead of one thick lens, rings of glass each bend the light a little. The lens is thinner and lighter, and gathers more of a lamp’s light into one beam. [[Tamsin Valen]] designed it for the [[Great Lantern]], from what [[Mira Valen]] had taught her.' },
    { id: 'tides', kind: 'idea', name: 'Tide-reckoning', fields: { field: 'The Moon and the sea' }, tags: ['clocks'],
      summary: 'Working out the tides from the Moon.',
      body: 'The Moon pulls on the sea, so high tide comes about fifty minutes later each day, as the Moon rises later. [[Edrik Valen]] built this into the gears of the [[Tide Clock]].' },
    { id: 'flight', kind: 'idea', name: 'Lighter-than-air flight', fields: { field: 'Flight' }, tags: ['flight'],
      summary: 'Lifting a craft with a bag of light gas.',
      body: 'A bag of a gas lighter than air is pushed up by the air around it, as a bubble rises in water. The idea behind the [[Kestrel]].' },
  ] as E[]).map((e) => ({ tags: [], fields: {}, summary: '', body: '', ...e, id: `SE-${e.id}`, parents: e.parents?.map((p) => `SE-${p}`), partners: e.partners?.map((p) => `SE-${p}`) }));
  for (const e of entries) {
    if (!e.parents) delete e.parents;
    if (!e.partners) delete e.partners;
  }
  const R = (from: string, label: string, to: string, back: string): StoryRelation => ({ id: `SR-${from}-${to}`, from: `SE-${from}`, to: `SE-${to}`, label, back });
  const relations: StoryRelation[] = [
    R('sefa', 'teacher of', 'orin', 'pupil of'), R('orin', 'made', 'starfinder', 'made by'), R('orin', 'founded', 'guild', 'founded by'), R('sefa', 'founded', 'guild', 'founded by'),
    R('sefa', 'worked at', 'glasshollow', 'workplace of'), R('mira', 'charted', 'comet', 'charted by'), R('mira', 'wrote', 'atlas', 'written by'), R('mira', 'ran', 'observatory', 'run by'),
    R('mira', 'used', 'starfinder', 'used by'), R('mira', 'taught optics to', 'tamsin', 'learned optics from'), R('tamsin', 'designed', 'ringlens', 'designed by'),
    R('tamsin', 'built', 'lantern', 'built by'), R('hal', 'built the stairs of', 'lantern', 'stairs by'), R('fog', 'led to', 'lantern', 'built because of'),
    R('lantern', 'uses', 'ringlens', 'used in'), R('lantern', 'stands on', 'bay', 'watched over by'), R('tamsin', 'lit the lamp at', 'lighting', 'lamp lit by'),
    R('lighting', 'began', 'festival', 'began with'), R('lamplighters', 'keep', 'lantern', 'kept by'), R('edrik', 'made', 'tideclock', 'made by'),
    R('tideclock', 'works by', 'tides', 'used in'), R('nessa', 'built', 'mills', 'built by'), R('nessa', 'led', 'guild', 'led by'),
    R('lio', 'flew', 'kestrel', 'flown by'), R('corvin', 'built', 'kestrel', 'built by'), R('lio', 'flew with', 'corvin', 'flew with'),
    R('crossing', 'flown in', 'kestrel', 'flew the'), R('kestrel', 'flies by', 'flight', 'used in'), R('ysolde', 'wrote', 'letters', 'written by'),
    R('ysolde', 'came from', 'eastreach', 'home of'), R('corvin', 'came from', 'glasshollow', 'home of'), R('starfinder', 'stands in', 'observatory', 'home of'),
    R('observatory', 'stands on', 'varrow', 'site of'), R('port', 'lies on', 'bay', 'harbour town'), R('gull', 'lie off', 'bay', 'rocks off'),
  ];
  const P = (k: string): [number, number] => [map.at[k][0], map.at[k][1]];
  const ring = (k: string, r: number, n = 10, seed = 1): [number, number][] => {
    const [cx, cy] = P(k);
    const rnd = rng(seed);
    return Array.from({ length: n }, (_, i) => {
      const a = (i / n) * Math.PI * 2, rr = r * (0.82 + rnd() * 0.3);
      return [Math.round(cx + Math.cos(a) * rr * 1.25), Math.round(cy + Math.sin(a) * rr)] as [number, number];
    });
  };
  const at = (k: string, dx = 0, dy = 0): [number, number] => [map.at[k][0] + dx, map.at[k][1] + dy];
  const story: Story = {
    id: 'ST-sereth', name: 'The island of makers',
    kinds: [
      { id: 'person', name: 'Person', icon: '👤', color: '#58a6ff', fields: [{ key: 'role', label: 'Known for' }, { key: 'home', label: 'Lived in' }] },
      { id: 'place', name: 'Place', icon: '📍', color: '#3fb950', fields: [{ key: 'region', label: 'Where' }, { key: 'known', label: 'Known for' }] },
      { id: 'object', name: 'Invention or work', icon: '⚙', color: '#d29922', fields: [{ key: 'made', label: 'Made of' }, { key: 'where', label: 'Kept at' }] },
      { id: 'event', name: 'Event', icon: '⚑', color: '#f85149', fields: [{ key: 'where', label: 'Where' }, { key: 'outcome', label: 'What came of it' }] },
      { id: 'group', name: 'Group', icon: '👥', color: '#bc8cff', fields: [{ key: 'type', label: 'Kind of group' }, { key: 'seat', label: 'Meets at' }] },
      { id: 'idea', name: 'Idea', icon: '✦', color: '#39c5cf', fields: [{ key: 'field', label: 'Field' }] },
    ],
    entries, relations,
    maps: [{
      id: 'SM-sereth', name: 'Sereth and the Grey Expanse', image: 'sereth-map',
      layers: [{ id: 'SL-places', name: 'Places', visible: true }, { id: 'SL-story', name: 'Story', visible: true }, { id: 'SL-names', name: 'Names', visible: true }],
      items: [
        { id: 'SMI-saltwind', layer: 'SL-places', kind: 'zone', points: ring('saltwind', Math.min(80, map.at.saltwind[2] * 0.7), 11, 3), name: 'Saltwind Downs', entry: 'SE-saltwind', color: '#3fb950' },
        { id: 'SMI-fog', layer: 'SL-story', kind: 'zone', points: ring('fog', 120, 12, 7), name: 'The Long Fog, 164–166', entry: 'SE-fog', color: '#8b949e' },
        { id: 'SMI-crossing', layer: 'SL-story', kind: 'path', points: [at('saltwind', 40, -10), [1120, Math.round(map.at.saltwind[1] - 70)], [1330, Math.round((map.at.saltwind[1] + map.at.eastreach[1]) / 2 - 90)], at('eastreach', -60, -10)], name: 'Crossing, 207', entry: 'SE-crossing', color: '#58a6ff' },
        { id: 'SMI-port', layer: 'SL-places', kind: 'marker', points: [P('port')], name: '', entry: 'SE-port', color: '#3fb950', icon: '⚓' },
        { id: 'SMI-lantern', layer: 'SL-places', kind: 'marker', points: [P('lantern')], name: '', entry: 'SE-lantern', color: '#d29922', icon: '🗼' },
        { id: 'SMI-varrow', layer: 'SL-places', kind: 'marker', points: [P('peak')], name: '', entry: 'SE-varrow', color: '#3fb950', icon: '⛰' },
        { id: 'SMI-observatory', layer: 'SL-places', kind: 'marker', points: [P('observatory')], name: '', entry: 'SE-observatory', color: '#d29922', icon: '🔭' },
        { id: 'SMI-glasshollow', layer: 'SL-places', kind: 'marker', points: [P('glasshollow')], name: '', entry: 'SE-glasshollow', color: '#3fb950', icon: '🏺' },
        { id: 'SMI-mills', layer: 'SL-places', kind: 'marker', points: [at('saltwind', -10, 10)], name: '', entry: 'SE-mills', color: '#d29922', icon: '🌬' },
        { id: 'SMI-glassisle', layer: 'SL-places', kind: 'marker', points: [P('glassisle')], name: '', entry: 'SE-glassisle', color: '#3fb950', icon: '💎' },
        { id: 'SMI-gull', layer: 'SL-places', kind: 'marker', points: [P('gullrocks')], name: '', entry: 'SE-gull', color: '#f85149', icon: '⚠' },
        { id: 'SMI-eastreach', layer: 'SL-places', kind: 'marker', points: [P('eastreach')], name: '', entry: 'SE-eastreach', color: '#3fb950', icon: '🏞' },
        { id: 'SMI-tideclock', layer: 'SL-places', kind: 'marker', points: [at('port', -70, -30)], name: '', entry: 'SE-tideclock', color: '#d29922', icon: '🕰' },
        { id: 'SMI-l-sereth', layer: 'SL-names', kind: 'label', points: [[470, 790]], name: 'Sereth', color: '#5b4630', size: 46 },
        { id: 'SMI-l-expanse', layer: 'SL-names', kind: 'label', points: [P('expanse')], name: 'The Grey Expanse', color: '#d7e3e6', size: 34 },
        { id: 'SMI-l-eastreach', layer: 'SL-names', kind: 'label', points: [at('eastreach', 30, -200)], name: 'Eastreach', color: '#5b4630', size: 40 },
        { id: 'SMI-l-bay', layer: 'SL-names', kind: 'label', points: [at('port', 10, 80)], name: 'Lumen Bay', color: '#d7e3e6', size: 22 },
        { id: 'SMI-l-twins', layer: 'SL-names', kind: 'label', points: [at('twins', 40, 52)], name: 'The Twins', color: '#d7e3e6', size: 18 },
      ],
    }],
    timelines: [{
      id: 'STL-sereth', name: 'Sereth, years 90–245',
      lanes: [{ id: 'L-lives', name: 'Lives', color: '#58a6ff' }, { id: 'L-makings', name: 'Inventions and works', color: '#d29922' }, { id: 'L-events', name: 'Events', color: '#f85149' }],
      items: [
        ...['sefa', 'orin', 'mira', 'hal', 'tamsin', 'edrik', 'corvin', 'lio', 'nessa', 'ysolde'].map((k) => {
          const e = entries.find((x) => x.id === `SE-${k}`)!;
          return { id: `STI-${k}`, lane: 'L-lives', entry: e.id, title: '', start: e.start!, end: e.end };
        }),
        ...['starfinder', 'atlas', 'lantern', 'tideclock', 'kestrel', 'mills', 'letters'].map((k) => {
          const e = entries.find((x) => x.id === `SE-${k}`)!;
          return { id: `STI-${k}`, lane: 'L-makings', entry: e.id, title: '', start: e.start!, end: e.end };
        }),
        { id: 'STI-guild', lane: 'L-events', entry: 'SE-guild', title: 'The Lens Guild is founded', start: y(120) },
        { id: 'STI-comet', lane: 'L-events', entry: 'SE-comet', title: '', start: y(148) },
        { id: 'STI-fog', lane: 'L-events', entry: 'SE-fog', title: '', start: y(164), end: y(166) },
        { id: 'STI-lighting', lane: 'L-events', entry: 'SE-lighting', title: 'The Lantern is lit', start: y(175) },
        { id: 'STI-crossing', lane: 'L-events', entry: 'SE-crossing', title: '', start: y(207) },
        { id: 'STI-return', lane: 'L-events', entry: 'SE-comet', title: 'The comet returns', start: y(223) },
      ],
    }],
    trees: [{ id: 'STT-valen', name: 'The Valen family', root: 'SE-orin', depth: 0 }],
    graphs: [
      { id: 'STG-makers', name: 'Makers and their works', entries: [], kinds: ['person', 'object', 'idea'], positions: {} },
      { id: 'STG-all', name: 'Everything connected', entries: [], kinds: [], positions: {} },
    ],
    canvases: [{
      id: 'STC-plan', name: 'Gallery plan',
      cards: [
        { id: 'C1', x: 40, y: 40, w: 220, h: 110, text: 'Room 1 — Seeing far: lenses, the Starfinder, the comet', color: '#58a6ff' },
        { id: 'C2', x: 300, y: 40, w: 220, h: 110, text: 'Room 2 — The Lantern: fog, rings of glass, light', color: '#d29922' },
        { id: 'C3', x: 560, y: 40, w: 220, h: 110, text: 'Room 3 — Time and tide: the Tide Clock', color: '#39c5cf' },
        { id: 'C4', x: 820, y: 40, w: 220, h: 110, text: 'Room 4 — Wind and wings: the mills and the Kestrel', color: '#3fb950' },
        { id: 'C5', x: 40, y: 200, w: 200, h: 110, entry: 'SE-starfinder', color: '#d29922' },
        { id: 'C6', x: 300, y: 200, w: 200, h: 110, entry: 'SE-lantern', color: '#d29922' },
        { id: 'C7', x: 300, y: 340, w: 200, h: 110, entry: 'SE-ringlens', color: '#39c5cf' },
        { id: 'C8', x: 560, y: 200, w: 200, h: 110, entry: 'SE-tideclock', color: '#d29922' },
        { id: 'C9', x: 820, y: 200, w: 200, h: 110, entry: 'SE-kestrel', color: '#d29922' },
        { id: 'C10', x: 820, y: 340, w: 200, h: 110, entry: 'SE-mills', color: '#d29922' },
        { id: 'C11', x: 40, y: 480, w: 420, h: 90, text: 'Hands-on: grind a lens, light a model lantern through a ring lens, set the tide dial.', color: '#8b949e' },
      ],
      links: [{ from: 'C1', to: 'C5' }, { from: 'C2', to: 'C6' }, { from: 'C6', to: 'C7' }, { from: 'C3', to: 'C8' }, { from: 'C4', to: 'C9' }, { from: 'C4', to: 'C10' }],
    }],
  };
  ex.stories = [story];
  // The kiosk: one scene per explorer, chosen with buttons along the bottom; back to the map when nobody is there.
  const scr = ex.screens[0];
  const W = scr.width, H = scr.height;
  scr.idleSeconds = 180;
  const views: [string, string, 'map' | 'timeline' | 'tree' | 'graph' | 'wiki', string][] = [
    ['Map', '🗺 Map', 'map', 'SM-sereth'], ['Timeline', '⏤ Timeline', 'timeline', 'STL-sereth'], ['Family', '🌳 Family', 'tree', 'STT-valen'],
    ['Connections', '🕸 Connections', 'graph', 'STG-makers'], ['Encyclopedia', '📚 Encyclopedia', 'wiki', ''],
  ];
  const first = ex.scenes.find((x) => x.id === scr.start)!;
  const scenes = views.map(([name], i) => {
    if (i === 0) {
      first.name = name;
      first.background = '#0d1117';
      return first;
    }
    const sc = makeScene(name, W, H, '#0d1117');
    ex.scenes.push(sc);
    return sc;
  });
  for (const sc of scenes) sc.transition = { type: 'fade', duration: 0.25 };
  scr.idleScene = scenes[0].id;
  const bw = (W - 80 - 4 * 18) / 5;
  views.forEach(([name, , mode, view], i) => {
    const sc = scenes[i];
    const l = makeLayer('story', 0, 0);
    Object.assign(l, { x: 0, y: 0, w: W, h: H - 100, name: `Story: ${name}` });
    Object.assign(l.props, { story: story.id, mode, view, idle: 90, background: '#0d1117', accent: '#58a6ff' });
    sc.layers = [l];
    views.forEach(([, label], j) => {
      const b = makeLayer('button', 40 + j * (bw + 18), H - 90);
      Object.assign(b, { w: bw, h: 76, name: label });
      Object.assign(b.props, { label: { en: label }, size: 30, background: i === j ? '#1f6feb' : '#21262d', pressed: '#388bfd', radius: 38 });
      b.actions = i === j ? [] : [{ type: 'goto', scene: scenes[j].id }];
      sc.layers.push(b as Layer);
    });
  });
  return { doc: ex, files: { 'assets/sereth-map.jpg': map.jpg } };
}

// ONLY=name,name … makes just those examples.
/** A simulation pack (.simpack) made from its folder under scripts/simpacks, and what its simulation.json says. */
async function simpack(id: string): Promise<{ data: Buffer; sim: Asset['sim'] }> {
  const dir = join('scripts/simpacks', id);
  const zip = new JSZip();
  const add = (rel: string) => {
    for (const name of readdirSync(join(dir, rel)).sort()) {
      if (name.startsWith('.')) continue;
      const path = rel ? `${rel}/${name}` : name;
      if (statSync(join(dir, path)).isDirectory()) add(path);
      else zip.file(path, readFileSync(join(dir, path)), { date: new Date('2026-12-19T00:00:00Z') });
    }
  };
  add('');
  const data = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 9 } });
  const m = JSON.parse(readFileSync(join(dir, 'simulation.json'), 'utf8'));
  const keep = ['id', 'name', 'version', 'blurb', 'category', 'entry', 'plate', 'science', 'help', 'author', 'license', 'uses', 'vr', 'minutes', 'tags', 'scenes', 'sceneLabel'];
  return { data, sim: { ...Object.fromEntries(keep.filter((k) => m[k] !== undefined).map((k) => [k, m[k]])), root: '' } as Asset['sim'] };
}

/** A simulation station: a menu and two simulations in the Simulatorium pack format, whose results reach the rules. */
async function simulationStation(): Promise<{ doc: Exhibit; files: Record<string, Buffer> }> {
  const ex = applyTemplate(makeExhibit('Simulation station'), 'Kiosk');
  ex.settings.idleSeconds = 300;
  const files: Record<string, Buffer> = {};
  const packs: Record<string, Asset> = {};
  for (const id of ['oscillation-lab', 'planet-orbits']) {
    const { data, sim } = await simpack(id);
    const name = `${id}-${sim!.version}.simpack`;
    files[`assets/${name}`] = data;
    packs[id] = asset(`A-${id}`, name, 'simpack', data, { sim });
    ex.assets[packs[id].id] = packs[id];
  }
  const scr = ex.screens[0];
  const menu = ex.scenes.find((x) => x.id === scr.start)!;
  const W = scr.width, H = scr.height;
  const text = (value: string, x: number, y: number, w: number, h: number, size: number, color = '#e6edf3', weight = '600'): Layer => {
    const l = makeLayer('text', x, y);
    Object.assign(l, { w, h, name: value.slice(0, 24) });
    Object.assign(l.props, { text: { en: value }, size, color, weight, align: 'center', valign: 'middle' });
    return l;
  };
  const button = (label: string, x: number, y: number, w: number, h: number, actions: Layer['actions'], background = '#238636'): Layer => {
    const l = makeLayer('button', x, y);
    Object.assign(l, { w, h, name: label });
    Object.assign(l.props, { label: { en: label }, size: 44, background });
    l.actions = actions;
    return l;
  };
  const station = (id: string, title: string) => {
    const sc = makeScene(title, W, H);
    sc.background = '#0d1117';
    // The whole screen, with a way back to the menu in the simulation's own title bar.
    const sim = makeLayer('sim', 0, 0);
    Object.assign(sim, { x: 0, y: 0, w: W, h: H, name: title });
    Object.assign(sim.props, { source: `pack:${packs[id].id}`, scene: packs[id].sim?.scenes?.[0]?.id ?? '', back: { en: '‹ Menu' }, idle: 120, attract: true });
    sim.actions = [{ type: 'goto', scene: menu.id }];
    sc.layers = [sim];
    ex.scenes.push(sc);
    return sc;
  };
  const osc = station('oscillation-lab', 'Oscillation lab');
  const orb = station('planet-orbits', 'Planet orbits');
  menu.name = 'Menu';
  menu.background = '#0d1117';
  menu.layers = [
    text('Simulation station', 0, 120, W, 140, 96),
    text('Try the experiments: every result you find is counted below.', 0, 270, W, 70, 38, '#8b949e', '400'),
    button('Oscillation lab', W / 2 - 620, 420, 560, 220, [{ type: 'goto', scene: osc.id }], '#1f6feb'),
    button('Planet orbits', W / 2 + 60, 420, 560, 220, [{ type: 'goto', scene: orb.id }], '#8957e5'),
    text('Experiments finished today: {finished}', 0, 760, W, 70, 40, '#3fb950'),
    text('{note}', 0, 850, W, 70, 34, '#e3b341'),
  ];
  ex.variables.push({ name: 'finished', value: 0 }, { name: 'period', value: 0 }, { name: 'note', value: '' });
  ex.rules.push(
    { id: newId('R'), name: 'Count finished experiments', enabled: true, when: { type: 'event', name: 'experiment-finish' }, if: [], do: [{ type: 'add', var: 'finished', value: { value: 1 } }] },
    { id: newId('R'), name: 'Resonance found', enabled: true, when: { type: 'event', name: 'resonance' }, if: [], do: [{ type: 'set', var: 'note', value: { value: 'Someone just found resonance in the oscillation lab!' } }] },
  );
  return { doc: ex, files };
}

/** The light-and-colour panel's own pictures, drawn with the Design workspace's objects (no picture files): a
 *  prism splitting a beam of white light, a colour wheel and a rainbow, in place of the template's empty frames. */
function lightPanelArt(d: DesignDoc) {
  const mm = (v: number) => toPt(v, 'mm');
  const objs = d.pages[0].layers[0].objects;
  const textOf = (o: DObj) => (o.type === 'text' ? o.paras.map((q) => q.runs.map((r) => r.text).join('')).join('\n') : '');
  // The lead text, in three paragraphs.
  const lead = objs.find((o) => textOf(o).startsWith('Write the lead text')) as DText;
  lead.paras = parasOf('White light is a mix of every colour. A glass prism bends each colour by a slightly different amount, so the mix fans out into a band: red, orange, yellow, green, blue and violet.\nRaindrops do the same to sunlight. Stand with the sun behind you and rain in front, and the drops send the colours back to you as a rainbow.\nThe sky is blue for a related reason: air scatters blue light far more than red, so blue reaches your eyes from every part of the sky.');
  for (const q of lead.paras) q.style = 'PS-lead';
  // Out with the empty frames and their notes.
  const keep = objs.filter((o) => o.name !== 'Picture frame' && !['Main picture', 'Picture'].includes(textOf(o)));
  const night = cmyk(60, 40, 40, 100);
  const spectrum = [cmyk(0, 90, 85, 0), cmyk(0, 55, 95, 0), cmyk(0, 10, 95, 0), cmyk(80, 0, 90, 0), cmyk(95, 45, 0, 0), cmyk(65, 85, 0, 0)];
  const path = (x: number, y: number, dd: string, fill: DColor | null, line?: { width: number; color: DColor }, opacity?: number): DObj => {
    const o = makeObj('path', x, y) as Extract<DObj, { type: 'path' }>;
    o.d = dd;
    o.fill = fill ? { kind: 'solid', color: fill } : { kind: 'none' };
    o.outline = line ? { ...defaultOutline(), width: line.width, color: line.color, join: 'round', cap: 'round' } : null;
    if (opacity !== undefined) o.transparency = { kind: 'uniform', opacity };
    return o;
  };
  const box = (x: number, y: number, w: number, h: number, fill: Extract<DObj, { type: 'rect' }>['fill']): DObj => {
    const o = makeObj('rect', x, y, w, h) as Extract<DObj, { type: 'rect' }>;
    o.fill = fill;
    o.outline = null;
    return o;
  };
  const label = (x: number, y: number, t: string, size: number, color: DColor): DText => {
    const o = makeObj('text', x, y) as DText;
    o.paras = parasOf(t, { size, color });
    o.fill = { kind: 'solid', color };
    return o;
  };
  const f = (n: number) => n.toFixed(1);
  // The prism, in the main picture frame.
  const X = mm(680), Y = mm(220), W = mm(460), H = mm(300);
  const art: DObj[] = [box(X, Y, W, H, { kind: 'solid', color: night })];
  art[0].name = 'Prism picture';
  const apex = [0.45 * W, 0.18 * H], bl = [0.28 * W, 0.8 * H], br = [0.62 * W, 0.8 * H];
  const onLeft = (t: number) => [bl[0] + t * (apex[0] - bl[0]), bl[1] + t * (apex[1] - bl[1])];
  const onRight = (t: number) => [apex[0] + t * (br[0] - apex[0]), apex[1] + t * (br[1] - apex[1])];
  const inA = onLeft(0.42), inB = onLeft(0.46);
  art.push(path(X, Y, `M0 ${f(0.6 * H)} L${f(inB[0])} ${f(inB[1])} L${f(inA[0])} ${f(inA[1])} L0 ${f(0.6 * H - 26)} Z`, WHITE));
  const out0 = onRight(0.5), out1 = onRight(0.62);
  art.push(path(X, Y, `M${f(inA[0])} ${f(inA[1])} L${f(out0[0])} ${f(out0[1])} L${f(out1[0])} ${f(out1[1])} L${f(inB[0])} ${f(inB[1])} Z`, WHITE, undefined, 0.45));
  spectrum.forEach((c, i) => {
    const a = onRight(0.5 + i * 0.02), b = onRight(0.52 + i * 0.02);
    const y0 = 0.5 * H + i * 0.075 * H;
    art.push(path(X, Y, `M${f(a[0])} ${f(a[1])} L${f(W)} ${f(y0)} L${f(W)} ${f(y0 + 0.075 * H)} L${f(b[0])} ${f(b[1])} Z`, c, undefined, 0.9));
  });
  art.push(path(X, Y, `M${f(apex[0])} ${f(apex[1])} L${f(br[0])} ${f(br[1])} L${f(bl[0])} ${f(bl[1])} Z`, cmyk(25, 0, 5, 0), { width: 3, color: WHITE }, 0.35));
  art.push(label(X + mm(16), Y + 0.6 * H - mm(26), 'White light', 30, WHITE), label(X + W - mm(120), Y + 0.43 * H, 'Red bends least', 26, spectrum[0]), label(X + W - mm(120), Y + 0.97 * H - mm(10), 'Violet bends most', 26, cmyk(40, 50, 0, 0)));
  // A colour wheel and a rainbow in the two small frames.
  const sx = mm(112), sy = mm(660), sw = mm(250), sh = mm(170);
  art.push(box(sx, sy, sw, sh, { kind: 'solid', color: cmyk(0, 0, 0, 6) }));
  const r = sh * 0.4, cx = sx + sw / 2, cy = sy + sh / 2;
  spectrum.forEach((c, i) => {
    const o = makeObj('ellipse', cx - r, cy - r, 2 * r, 2 * r) as Extract<DObj, { type: 'ellipse' }>;
    Object.assign(o, { mode: 'pie', start: i * 60 - 90, end: (i + 1) * 60 - 90, fill: { kind: 'solid', color: c }, outline: { ...defaultOutline(), width: 2, color: WHITE } });
    art.push(o);
  });
  const hub = makeObj('ellipse', cx - r * 0.18, cy - r * 0.18, r * 0.36, r * 0.36);
  Object.assign(hub, { fill: { kind: 'solid', color: WHITE }, outline: null });
  art.push(hub);
  const rx = mm(382);
  art.push(box(rx, sy, sw, sh, { kind: 'fountain', type: 'linear', stops: [{ at: 0, color: cmyk(55, 15, 0, 0) }, { at: 1, color: cmyk(15, 3, 0, 0) }], x1: 0.5, y1: 0, x2: 0.5, y2: 1 }));
  const band = sh * 0.055;
  spectrum.forEach((c, i) => {
    const rr = sh * 0.66 - i * band;
    const o = makeObj('ellipse', rx + sw / 2 - rr, sy + sh * 0.95 - rr, 2 * rr, 2 * rr) as Extract<DObj, { type: 'ellipse' }>;
    Object.assign(o, { mode: 'arc', start: 180, end: 360, fill: { kind: 'none' }, outline: { ...defaultOutline(), width: band + 0.5, color: c, cap: 'butt' } });
    art.push(o);
  });
  art.push(box(rx, sy + sh * 0.95, sw, sh * 0.05, { kind: 'solid', color: cmyk(60, 10, 80, 20) }));
  d.pages[0].layers[0].objects = [...keep.slice(0, 2), ...art, ...keep.slice(2)];
}

/** A wall of hands-on mechanisms, designed in Mechanics: a gear pair (20 and 40 teeth) on a plywood frame (its size
 *  as parameters, filleted corners, axle and countersunk mounting holes), a crank and slider (a pump), and a
 *  four-bar linkage (a waving arm). Each assembly moves (linked gears; linkages solved round their loops); the
 *  motions go to a kiosk as 3D models with the animation "Motion"; a drawing of the frame has views, dimensions,
 *  a title block and the parts list. Own designs, made with the kernel here (the same that Studio uses). */
async function exhibitMechanisms(): Promise<{ doc: Exhibit; files: Record<string, Buffer> }> {
  const { initKernel, buildPart } = await import('../src/mech/kernel');
  const { solveAssembly, assemblyMotion } = await import('../src/mech/assembly');
  const { toGlb } = await import('../src/mech/glb');
  const { newPart, newAssembly, newDrawing, MATERIALS } = await import('../src/shared/mech');
  const root = process.cwd(); // the generator runs from the repository
  await initKernel({ occtWasm: join(root, 'node_modules/replicad-opencascadejs/dist/replicad_single.wasm'), gcsWasm: join(root, 'node_modules/@salusoft89/planegcs/dist/planegcs_dist/planegcs.wasm') });
  const ex = applyTemplate(makeExhibit('Mechanism wall'), 'Kiosk');
  const files: Record<string, Buffer> = {};
  type V3 = [number, number, number];
  const P = (id: string, x: number, y: number) => ({ id, type: 'point' as const, x, y });
  const L = (id: string, a: string, b: string) => ({ id, type: 'line' as const, a, b });
  const mat = (name: string, color?: string) => ({ ...MATERIALS.find((m) => m.name === name)!, ...(color ? { color } : {}) });
  const XY = (z = 0) => ({ kind: 'std' as const, name: 'XY' as const, ...(z ? { offset: String(z) } : {}) });
  const box = (id: string, name: string, x: number, y: number, w: number, d: number, h: number, op: 'new' | 'join' | 'cut', z = 0): Feature =>
    ({ id, name, type: 'primitive', shape: 'box', plane: XY(z), at: [String(x), String(y)], size: { width: String(w), depth: String(d), height: String(h) }, op });
  const cyl = (id: string, name: string, x: number, y: number, dia: number, h: number, op: 'new' | 'join' | 'cut', z = 0): Feature =>
    ({ id, name, type: 'primitive', shape: 'cylinder', plane: XY(z), at: [String(x), String(y)], size: { diameter: String(dia), height: String(h) }, op });
  const up = (at: V3) => ({ at, z: [0, 0, 1] as V3, x: [1, 0, 0] as V3 });
  const down = (at: V3) => ({ at, z: [0, 0, -1] as V3, x: [1, 0, 0] as V3 });
  const part = (id: string, name: string, m: MechPart['material'], no: string, description: string, features: Feature[]): MechPart => {
    const q = newPart(name);
    Object.assign(q, { id, material: m, partNo: no, description, features });
    return q;
  };
  /** A flat bar 4 thick and 10 wide with round ends, pin holes along it; extra features before the holes. */
  const bar = (id: string, name: string, length: number, holes: number[], color: string, no: string, extra: Feature[] = []) =>
    part(id, name, mat('Acrylic', color), no, `Link, ${length} mm between pins, 4 mm acrylic`, [box('B', 'Bar', length / 2, 0, length, 10, 4, 'new'), cyl('E1', 'End', 0, 0, 10, 4, 'join'), cyl('E2', 'End', length, 0, 10, 4, 'join'), ...extra, ...holes.map((x, i) => cyl(`H${i}`, 'Pin hole', x, 0, 6.2, 4, 'cut'))]);
  /** A crank: a disc on an axle with a handle pin at radius r. */
  const crankPart = (id: string, r: number, no: string) =>
    part(id, 'Crank', mat('PLA', '#3fb950'), no, `Crank disc, pin at ${r} mm`, [cyl('D', 'Disc', 0, 0, 2 * r + 16, 6, 'new'), cyl('P', 'Handle pin', r, 0, 6, 16, 'join', 6), cyl('A', 'Axle hole', 0, 0, 6.2, 6, 'cut')]);

  // ---- 1. Gears: the frame (its size as parameters, fully constrained), 20 and 40 teeth, a crank.
  const frame = part('MP-frame', 'Frame plate', mat('Plywood'), 'GW-01', 'Back plate, 6 mm birch plywood', []);
  frame.params = [{ name: 'width', expr: '160 mm' }, { name: 'height', expr: '90 mm' }, { name: 'thick', expr: '6 mm' }, { name: 'centres', expr: '60 mm', comment: 'm × (20 + 40) ÷ 2' }];
  frame.features = [
    { id: 'S1', name: 'Plate', type: 'sketch', plane: { kind: 'std', name: 'XY' }, geom: [P('a', 0, 0), P('b', 160, 0), P('c', 160, 90), P('d', 0, 90), L('l1', 'a', 'b'), L('l2', 'b', 'c'), L('l3', 'c', 'd'), L('l4', 'd', 'a')],
      cons: [{ id: 'k1', type: 'horizontal', refs: ['l1'] }, { id: 'k2', type: 'horizontal', refs: ['l3'] }, { id: 'k3', type: 'vertical', refs: ['l2'] }, { id: 'k4', type: 'vertical', refs: ['l4'] }, { id: 'k5', type: 'coincident', refs: ['a', 'O'] }, { id: 'dw', type: 'distance', refs: ['l1'], value: 'width', at: [0, -12] }, { id: 'dh', type: 'distance', refs: ['l2'], value: 'height', at: [12, 0] }] },
    { id: 'E1', name: 'Plate', type: 'extrude', sketch: 'S1', extent: { kind: 'distance', value: 'thick' }, op: 'new' },
    { id: 'F1', name: 'Round corners', type: 'fillet', radius: '8', edges: [[0, 0], [160, 0], [160, 90], [0, 90]].map(([x, y]) => ({ at: [x, y, 3] as V3, rel: [x / 160, y / 90, 0.5] as V3, dir: [0, 0, 1] as V3, kind: 'LINE' })) },
    { id: 'S2', name: 'Axles', type: 'sketch', plane: { kind: 'face', face: { at: [80, 45, 6], dir: [0, 0, 1], kind: 'PLANE' } }, geom: [P('h1', 40, 45), P('h2', 100, 45)], cons: [] },
    { id: 'H1', name: 'Axle holes', type: 'hole', sketch: 'S2', diameter: '6.2', depth: 'through', kind: 'simple' },
    { id: 'S3', name: 'Mounting', type: 'sketch', plane: { kind: 'face', face: { at: [80, 45, 6], dir: [0, 0, 1], kind: 'PLANE' } }, geom: [P('m1', 12, 12), P('m2', 148, 12), P('m3', 148, 78), P('m4', 12, 78)], cons: [] },
    { id: 'H2', name: 'Mounting holes', type: 'hole', sketch: 'S3', diameter: '5', depth: 'through', kind: 'countersink', cbDiameter: '10', csAngle: '90' },
  ];
  const gear = (id: string, name: string, teeth: number, color: string): MechPart => {
    const g = part(id, name, mat('Acrylic', color), `GW-${teeth}`, `Spur gear, module 2, ${teeth} teeth, 8 mm acrylic`, []);
    g.params = [{ name: 'm', expr: '2' }, { name: 'z', expr: String(teeth) }];
    g.features = [{ id: 'G', name: `${teeth} teeth`, type: 'standard', part: 'gear', params: { module: 'm', teeth: 'z', thickness: '8', bore: '6.2', angle: '20' }, plane: XY(), at: ['0', '0'], op: 'new' }];
    return g;
  };
  const g20 = gear('MP-g20', 'Gear 20', 20, '#f0883e'), g40 = gear('MP-g40', 'Gear 40', 40, '#58a6ff');
  const handle = part('MP-handle', 'Crank handle', mat('PLA', '#3fb950'), 'GW-05', 'Handle on the small gear', [
    box('B', 'Arm', 12, 0, 36, 10, 4, 'new'), cyl('K', 'Knob', 26, 0, 9, 18, 'join', 4), cyl('C', 'Hub', 0, 0, 14, 4, 'join'),
  ]);
  const wall = newAssembly('Gear wall');
  wall.id = 'MA-wall';
  // On the wall: the plate stands up (turned 90° about X), its face towards the visitor.
  wall.components = [
    { id: 'C-frame', name: 'Frame plate', part: frame.id, place: [0, 0, 0, 90, 0, 0], grounded: true },
    { id: 'C-g20', name: 'Gear 20', part: g20.id, place: [0, 0, 0, 0, 0, 0] },
    { id: 'C-g40', name: 'Gear 40', part: g40.id, place: [0, 0, 0, 0, 0, 0] },
    { id: 'C-handle', name: 'Crank handle', part: handle.id, place: [0, 0, 0, 0, 0, 0] },
  ];
  wall.joints = [
    { id: 'J-small', name: 'Small axle', kind: 'revolute', parent: 'C-frame', child: 'C-g20', a: up([40, 45, 6.5]), b: down([0, 0, 0]), value: 0 },
    // The big gear's teeth sit in the small gear's gaps: the link's offset is half a 40-tooth pitch (4.5°).
    { id: 'J-big', name: 'Big axle', kind: 'revolute', parent: 'C-frame', child: 'C-g40', a: up([100, 45, 6.5]), b: down([0, 0, 0]), value: 0, link: { joint: 'J-small', ratio: -0.5, offset: 4.5 } },
    { id: 'J-handle', name: 'Handle on gear', kind: 'rigid', parent: 'C-g20', child: 'C-handle', a: up([0, 0, 8]), b: down([0, 0, 0]), value: 0 },
  ];

  // ---- 2. Crank and slider (a pump): crank r 15, rod 60, a piston between two rails.
  const pumpPlate = part('MP-pump-plate', 'Pump plate', mat('Plywood'), 'CS-01', 'Back plate with the crank axle, 6 mm plywood', [box('B', 'Plate', 100, 45, 200, 90, 6, 'new'), cyl('A', 'Crank axle', 40, 45, 6, 16, 'join', 6)]);
  const rails = part('MP-rails', 'Guide rails', mat('Aluminium'), 'CS-02', 'Two rails the piston slides between', [box('R1', 'Upper rail', 125, 58, 90, 6, 12, 'new', 6), box('R2', 'Lower rail', 125, 32, 90, 6, 12, 'join', 6)]);
  const pumpCrank = crankPart('MP-pump-crank', 15, 'CS-03');
  const rod = bar('MP-rod', 'Connecting rod', 60, [0, 60], '#f0883e', 'CS-04');
  const piston = part('MP-piston', 'Piston', mat('Aluminium', '#8b949e'), 'CS-05', 'Piston block with its pin', [box('B', 'Block', 0, 0, 24, 16, 10, 'new'), cyl('P', 'Pin', 0, 0, 6, 9, 'join', 10)]);
  const pump = newAssembly('Crank and slider');
  pump.id = 'MA-pump';
  const stood = [0, 0, 0, 90, 0, 0] as [number, number, number, number, number, number], free = [0, 0, 0, 0, 0, 0] as typeof stood;
  pump.components = [
    { id: 'C-plate', name: 'Pump plate', part: pumpPlate.id, place: stood, grounded: true },
    { id: 'C-rails', name: 'Guide rails', part: rails.id, place: stood, grounded: true },
    { id: 'C-crank', name: 'Crank', part: pumpCrank.id, place: free },
    { id: 'C-rod', name: 'Connecting rod', part: rod.id, place: free },
    { id: 'C-piston', name: 'Piston', part: piston.id, place: free },
  ];
  pump.joints = [
    { id: 'J-crank', name: 'Crank axle', kind: 'revolute', parent: 'C-plate', child: 'C-crank', a: up([40, 45, 6.5]), b: down([0, 0, 0]), value: 0 },
    { id: 'J-pin', name: 'Crank pin', kind: 'revolute', parent: 'C-crank', child: 'C-rod', a: up([15, 0, 10.5]), b: down([0, 0, 0]), value: 0, solved: true },
    { id: 'J-slide', name: 'Piston slide', kind: 'slider', parent: 'C-plate', child: 'C-piston', a: { at: [0, 45, 6.5], z: [1, 0, 0], x: [0, 1, 0] }, b: { at: [0, 0, 0], z: [-1, 0, 0], x: [0, 1, 0] }, value: 115, solved: true },
    // Closes the loop: the rod's far pin on the piston's pin.
    { id: 'J-gudgeon', name: 'Piston pin', kind: 'revolute', parent: 'C-rod', child: 'C-piston', a: up([60, 0, 0]), b: down([0, 0, 10.5]), value: 0 },
  ];

  // ---- 3. A four-bar linkage (a waving arm): pivots 60 apart, crank 20, coupler 60, arm 50 to its pin, 90 to the hand.
  const linkPlate = part('MP-link-plate', 'Linkage plate', mat('Plywood'), 'FB-01', 'Back plate with two axles, 6 mm plywood', [
    box('B', 'Plate', 85, 80, 170, 160, 6, 'new'), cyl('A1', 'Crank axle', 60, 40, 6, 8, 'join', 6), cyl('S', 'Spacer', 120, 40, 12, 6.5, 'join', 6), cyl('A2', 'Arm axle', 120, 40, 6, 16, 'join', 6),
  ]);
  const linkCrank = crankPart('MP-link-crank', 20, 'FB-02');
  const coupler = bar('MP-coupler', 'Coupler', 60, [0, 60], '#f0883e', 'FB-03');
  const arm = bar('MP-arm', 'Waving arm', 90, [0, 50], '#58a6ff', 'FB-04', [cyl('Hd', 'Hand', 90, 0, 26, 4, 'join')]);
  const linkage = newAssembly('Waving arm');
  linkage.id = 'MA-linkage';
  linkage.components = [
    { id: 'C-lplate', name: 'Linkage plate', part: linkPlate.id, place: stood, grounded: true },
    { id: 'C-lcrank', name: 'Crank', part: linkCrank.id, place: free },
    { id: 'C-coupler', name: 'Coupler', part: coupler.id, place: free },
    { id: 'C-arm', name: 'Waving arm', part: arm.id, place: free },
  ];
  linkage.joints = [
    { id: 'J-lcrank', name: 'Crank axle', kind: 'revolute', parent: 'C-lplate', child: 'C-lcrank', a: up([60, 40, 6.5]), b: down([0, 0, 0]), value: 0 },
    { id: 'J-cpin', name: 'Crank pin', kind: 'revolute', parent: 'C-lcrank', child: 'C-coupler', a: up([20, 0, 10.5]), b: down([0, 0, 0]), value: 55.8, solved: true },
    { id: 'J-arm', name: 'Arm axle', kind: 'revolute', parent: 'C-lplate', child: 'C-arm', a: up([120, 40, 12.5]), b: down([0, 0, 0]), value: 97.2, solved: true },
    // Closes the loop: the coupler's far pin in the arm's middle hole.
    { id: 'J-apin', name: 'Arm pin', kind: 'revolute', parent: 'C-coupler', child: 'C-arm', a: up([60, 0, 0]), b: down([50, 0, 4.5]), value: 0 },
  ];

  const parts = [frame, g20, g40, handle, pumpPlate, rails, pumpCrank, rod, piston, linkPlate, linkCrank, coupler, arm];
  const built = new Map<string, Awaited<ReturnType<typeof buildPart>>['result']>();
  for (const q of parts) {
    const { result } = await buildPart(q);
    if (Object.keys(result.errors).length) throw new Error(`${q.name}: ${JSON.stringify(result.errors)}`);
    built.set(q.id, result);
  }
  /** The assembly turning: a GLB with the animation "Motion" (the crank once round in 8 s). */
  const glbOf = (asm: MechAssembly, file: string, id: string): Asset => {
    const open = solveAssembly(asm).open;
    if (open.length) throw new Error(`${asm.name}: loop open at ${open.join(', ')}`);
    const used = parts.filter((q) => asm.components.some((c) => c.part === q.id));
    const index = new Map(used.map((q, i) => [q.id, i]));
    const motion = assemblyMotion(asm, 8, 97);
    const glb = toGlb(used.map((q) => ({ name: q.name, color: q.material.color, metal: q.material.metal, bodies: built.get(q.id)!.bodies })),
      asm.components.map((c) => ({ name: c.name, mesh: index.get(c.part)!, matrix: motion.matrices.get(c.id)![0] })),
      [{ name: 'Motion', times: motion.times, tracks: asm.components.map((c, i) => ({ node: i, matrices: motion.matrices.get(c.id)! })) }], asm.name);
    const buf = Buffer.from(glb);
    const a = asset(id, file, 'model', buf);
    ex.assets[a.id] = a;
    files[`assets/${a.name}`] = buf;
    return a;
  };
  const models = [glbOf(wall, 'gear-wall.glb', 'A-gear-wall'), glbOf(pump, 'crank-and-slider.glb', 'A-pump'), glbOf(linkage, 'waving-arm.glb', 'A-linkage')];

  const dwg = newDrawing('Frame plate drawing');
  dwg.id = 'MD-frame';
  dwg.sheet = { w: 420, h: 297, title: 'Gear wall — frame plate', drawnBy: 'Workshop', scale: '1:1', number: 'GW-01', date: '2026-12-19' };
  dwg.entities = [
    { id: 'V1', layer: 'L-outline', type: 'view', source: frame.id, dir: 'top', at: [60, 130], scale: 1, hidden: true },
    { id: 'V2', layer: 'L-outline', type: 'view', source: frame.id, dir: 'front', at: [60, 80], scale: 1, hidden: true },
    { id: 'D1', layer: 'L-dims', type: 'dim', kind: 'linear', pts: [[60, 130], [220, 130], [140, 115]], horizontal: true },
    { id: 'D2', layer: 'L-dims', type: 'dim', kind: 'linear', pts: [[60, 130], [60, 220], [45, 175]], horizontal: false },
    { id: 'D3', layer: 'L-dims', type: 'dim', kind: 'linear', pts: [[100, 175], [160, 175], [130, 240]], horizontal: true },
    { id: 'C1', layer: 'L-centre', type: 'line', a: [90, 175], b: [110, 175] },
    { id: 'C2', layer: 'L-centre', type: 'line', a: [100, 165], b: [100, 185] },
    { id: 'C3', layer: 'L-centre', type: 'line', a: [150, 175], b: [170, 175] },
    { id: 'C4', layer: 'L-centre', type: 'line', a: [160, 165], b: [160, 185] },
    { id: 'T1', layer: 'L-text', type: 'text', at: [240, 200], text: 'Axle holes Ø6.2 through, 60 apart', height: 3.5, rot: 0 },
    { id: 'T2', layer: 'L-text', type: 'text', at: [240, 192], text: 'Mounting holes Ø5, countersunk Ø10 × 90°', height: 3.5, rot: 0 },
    { id: 'T3', layer: 'L-text', type: 'text', at: [240, 184], text: 'Corners R8; 6 mm birch plywood', height: 3.5, rot: 0 },
    { id: 'B1', layer: 'L-text', type: 'bom', source: wall.id, at: [240, 160], height: 3.5 },
  ];
  ex.mechanics = [...parts, wall, pump, linkage, dwg];

  // ---- The kiosk: a menu, one scene per mechanism (the model moving, what it does), back to the menu.
  const scr = ex.screens[0];
  const W = scr.width, H = scr.height;
  const menu = ex.scenes.find((x) => x.id === scr.start)!;
  const text = (s: string, x: number, y: number, w: number, h: number, size: number, color = '#c9d1d9', weight = 400): Layer => {
    const l = makeLayer('text', x, y);
    Object.assign(l, { w, h, name: s.slice(0, 24) });
    Object.assign(l.props, { text: { en: s }, size, color, weight });
    return l;
  };
  const button = (label: string, x: number, y: number, w: number, h: number, actions: Layer['actions'], background: string): Layer => {
    const l = makeLayer('button', x, y);
    Object.assign(l, { w, h, name: label });
    Object.assign(l.props, { label: { en: label }, size: 40, background });
    l.actions = actions;
    return l;
  };
  const model = (a: Asset): Layer => {
    const l = makeLayer('model', 60, 60);
    Object.assign(l, { w: 1100, h: 900, name: a.name });
    Object.assign(l.props, { asset: a.id, animation: 'Motion', autoRotate: 0, interactive: true, background: '', pitch: 12, zoom: 1.1 });
    return l;
  };
  const station = (title: string, body: string, a: Asset) => {
    const sc = makeScene(title, W, H);
    sc.background = '#0d1117';
    sc.layers = [model(a), text(title, 1200, 100, 660, 200, 72, '#e6edf3', 700), text(body, 1200, 340, 660, 560, 34), button('‹ All mechanisms', 1200, H - 160, 420, 96, [{ type: 'goto', scene: menu.id }], '#30363d')];
    ex.scenes.push(sc);
    return sc;
  };
  const gears = station('Turn the crank', 'The small orange gear has 20 teeth, the big blue one 40. Each turn of the crank moves 20 teeth past the meeting point, so the big gear turns only half a turn, and the other way round.\n\nGears trade speed for force: the big gear turns slower but more strongly.', models[0]);
  const pumpScene = station('Round becomes to and fro', 'The crank goes round; the rod pushes and pulls the piston between its rails. Each turn moves the piston twice the crank’s radius: 30 mm forward and 30 mm back.\n\nPumps work this way. Engines use it the other way round: the piston pushes, the crank turns.', models[1]);
  const armScene = station('A hand that waves', 'Four bars and four pins: the frame, a crank that goes all the way round, a coupler, and the arm, which can only rock.\n\nThe hand stops and turns back twice a turn, where the crank and the coupler line up. Moving the pins changes the wave: designers try many lengths before they cut any wood.', models[2]);
  menu.name = 'Mechanisms';
  menu.background = '#0d1117';
  menu.layers = [
    text('How machines move', 160, 160, 1600, 160, 96, '#e6edf3', 700),
    text('Three mechanisms from our workshop wall. Choose one to see it move.', 160, 340, 1600, 80, 44, '#8b949e'),
    button('Gears', 160, 560, 500, 220, [{ type: 'goto', scene: gears.id }], '#1f6feb'),
    button('Crank and slider', 710, 560, 500, 220, [{ type: 'goto', scene: pumpScene.id }], '#8957e5'),
    button('Linkage', 1260, 560, 500, 220, [{ type: 'goto', scene: armScene.id }], '#bf4b8a'),
    text('On each one, drag the model to look round it.', 160, 860, 1600, 70, 36, '#8b949e'),
  ];
  ex.settings.idleSeconds ||= 90;
  return { doc: ex, files };
}

/** A science fair planned in the Planner: the hall (walls, entrance and fire exits, columns), zones, two pairs of
 *  booth rows with their exhibitors (allotted, reserved, held, free; invented names), a hands-on zone of exhibits
 *  from the catalogue with the services they need, a demo stage, a visitor path; a flowchart of a visit, the fair
 *  team as an org chart and the build-up as a Gantt chart; a kiosk with the stand finder. */
async function scienceFair(): Promise<{ doc: Exhibit; files: Record<string, Buffer> }> {
  const { newPlan, newDiagram, newSchedule, CATALOGUE } = await import('../src/shared/planner');
  const { boothRows } = await import('../src/planner/booths');
  const { arrange } = await import('../src/planner/diagram');
  const { runChecks } = await import('../src/planner/checks');
  type PI = import('../src/shared/planner').PlanItem;
  type DN = import('../src/shared/planner').DNode;
  const ex = applyTemplate(makeExhibit('Science fair'), 'Kiosk');
  const plan = newPlan('Science fair hall');
  plan.id = 'PL-fair';
  plan.hall = { w: 48000, d: 30000 };
  plan.grid = 500;
  plan.pricing = { currency: '₹', perM2: 500, premium: 10 };
  plan.sheet = { title: 'Science fair — hall plan', venue: 'Exhibition hall', date: '2027-01-16', drawnBy: 'Exhibitions team' };
  const cat = (id: string) => CATALOGUE.find((c) => c.id === id)!;
  const exhibit = (id: string, at: [number, number], catId: string, extra: Partial<Extract<PI, { type: 'exhibit' }>> = {}): PI => {
    const c = cat(catId);
    return { id, type: 'exhibit', at, w: c.w, d: c.d, rot: 0, name: c.name, round: c.round, height: c.height, clearance: c.clearance, front: c.front, visitors: c.visitors, minutes: c.minutes, services: [...c.services], notes: c.notes, catalogue: c.id, ...extra };
  };
  const items: PI[] = [
    { id: 'W-hall', type: 'wall', pts: [[0, 0], [48000, 0], [48000, 30000], [0, 30000]], closed: true, thick: 200, height: 6000 },
    { id: 'D-in', type: 'door', at: [6000, 30000], width: 3000, rot: 0, swing: 'double', exit: true, name: 'Entrance' },
    { id: 'D-w', type: 'door', at: [0, 24000], width: 1800, rot: 90, swing: 'left', exit: true, name: 'Exit west' },
    { id: 'D-n', type: 'door', at: [40000, 0], width: 1800, rot: 0, swing: 'left', exit: true, name: 'Exit north' },
    { id: 'D-e', type: 'door', at: [48000, 24000], width: 1800, rot: 90, swing: 'left', exit: true, name: 'Exit east' },
    ...[12000, 24000, 36000].flatMap((x) => [11000, 22000].map((y) => ({ id: `C-${x / 1000}-${y / 1000}`, type: 'column' as const, at: [x, y] as [number, number], w: 400, d: 400 }))),
    { id: 'Z-fair', type: 'zone', pts: [[1500, 1500], [29500, 1500], [29500, 20000], [1500, 20000]], name: 'Science fair', color: '#58a6ff', kind: 'exhibition' },
    { id: 'Z-hands', type: 'zone', pts: [[31000, 1500], [46500, 1500], [46500, 20000], [31000, 20000]], name: 'Hands-on', color: '#a371f7', kind: 'exhibition' },
    { id: 'Z-stage', type: 'zone', pts: [[31000, 21000], [46500, 21000], [46500, 28800], [31000, 28800]], name: 'Demo stage', color: '#f0883e', kind: 'stage' },
    { id: 'Z-cafe', type: 'zone', pts: [[14000, 23500], [28000, 23500], [28000, 28800], [14000, 28800]], name: 'Café', color: '#3fb950', kind: 'cafe' },
    ...boothRows({ at: [3000, 3000], rows: 4, cols: 8, w: 3000, d: 3000, aisle: 4000, backToBack: true, first: 101 }),
    exhibit('X-wind', [34000, 5000], 'wind-tube'),
    exhibit('X-water', [41000, 5500], 'water-table'),
    exhibit('X-rockets', [36000, 15000], 'air-rockets'),
    exhibit('X-shake', [42000, 15500], 'shake-table'),
    exhibit('X-gears', [47650, 10000], 'gear-wall', { rot: 90 }),
    exhibit('X-magnets', [47650, 16500], 'magnet-wall', { rot: 90 }),
    // The stage backs onto the south wall, clear of the columns.
    exhibit('X-stage', [42500, 28300], 'stage', { rot: 180 }),
    { id: 'S-p1', type: 'service', at: [34000, 7500], kind: 'power' },
    { id: 'S-p2', type: 'service', at: [41000, 8000], kind: 'power' },
    { id: 'S-w1', type: 'service', at: [40500, 3500], kind: 'water' },
    { id: 'S-d1', type: 'service', at: [41800, 3500], kind: 'drain' },
    { id: 'S-p3', type: 'service', at: [36000, 17600], kind: 'power' },
    { id: 'S-a1', type: 'service', at: [37500, 17600], kind: 'air' },
    { id: 'S-p4', type: 'service', at: [42000, 18000], kind: 'power' },
    { id: 'S-p5', type: 'service', at: [41000, 29200], kind: 'power' },
    { id: 'S-n1', type: 'service', at: [42500, 29200], kind: 'data' },
    { id: 'S-l1', type: 'service', at: [44000, 29200], kind: 'light' },
    ...[[9000, 8000], [21000, 8000], [9000, 18000], [21000, 18000]].map(([x, y], i) => ({ id: `S-b${i}`, type: 'service' as const, at: [x, y] as [number, number], kind: 'power' as const })),
    { id: 'Y-info', type: 'symbol', at: [9500, 27800], symbol: 'info', size: 900 },
    { id: 'Y-aid', type: 'symbol', at: [2500, 27800], symbol: 'first-aid', size: 900 },
    { id: 'Y-wc', type: 'symbol', at: [12000, 28800], symbol: 'toilet', size: 900 },
    { id: 'Y-cafe', type: 'symbol', at: [15500, 25000], symbol: 'cafe', size: 1000 },
    { id: 'Y-ext', type: 'symbol', at: [30200, 2000], symbol: 'extinguisher', size: 700 },
    { id: 'P-visit', type: 'path', pts: [[6000, 28500], [15000, 11000], [27500, 11000], [33500, 10500], [44000, 11000], [42500, 22500]], name: 'Suggested visit', color: '#f78166', route: true },
    { id: 'M-width', type: 'dim', a: [0, 30000], b: [48000, 30000], offset: 1800 },
    { id: 'M-depth', type: 'dim', a: [48000, 0], b: [48000, 30000], offset: -1800 },
  ];
  plan.items = items;
  const names: [string, string][] = [
    ['Kestrel Hill Makers', 'Club'], ['Lantern Lane Science Club', 'School'], ['Copperleaf Robotics', 'School'], ['Bluefin Junior Engineers', 'Club'],
    ['Saffron Valley Astronomy Circle', 'Society'], ['Riverstone Rocket Club', 'Club'], ['Tinker Owl Workshop', 'Makerspace'], ['Mossgate Botany Group', 'School'],
    ['Quarry Road Coders', 'Club'], ['Starling Bay Weather Watch', 'Society'], ['Ember Street Chemistry Lab', 'School'], ['Pebble Creek Pond Survey', 'School'],
    ['Northwind Kite Builders', 'Club'], ['Granite Fold Geology Club', 'Society'], ['Little Lighthouse Optics', 'Makerspace'], ['Cobalt Crescent Electronics', 'Club'],
  ];
  plan.exhibitors = names.map(([name, category], i) => ({ id: `EX-${i + 1}`, name, category, wants: i % 5 === 0 ? 18 : 9, ...(i === 15 ? { notes: 'On the waiting list for a corner booth' } : {}) }));
  // Booths: the first ten exhibitors allotted, three reserved, two held; one waiting; the rest free.
  const booths = items.filter((x): x is Extract<PI, { type: 'booth' }> => x.type === 'booth');
  const take = [0, 1, 2, 3, 8, 9, 10, 11, 16, 17, 18, 24, 25, 26, 27];
  take.forEach((bi, i) => {
    const b = booths[bi];
    b.exhibitor = `EX-${i + 1}`;
    b.status = i < 10 ? 'allotted' : i < 13 ? 'reserved' : 'held';
  });
  booths[4].note = 'Kept free for a late school';
  const res = runChecks(plan);
  console.log('science fair checks:', res.issues.length, res.issues.map((x) => x.text).slice(0, 8));

  // A visit as a flowchart, the team as an org chart.
  const flow = newDiagram('A visit to the fair', 'flowchart');
  flow.id = 'DG-visit';
  const fn = (id: string, shape: DN['shape'], text: string): DN => ({ id, shape, x: 0, y: 0, w: shape === 'decision' ? 170 : 170, h: shape === 'decision' ? 100 : shape === 'terminator' ? 56 : 64, text });
  flow.nodes = [
    fn('f1', 'terminator', 'Arrive at the entrance'), fn('f2', 'decision', 'Have a fair passport?'), fn('f3', 'process', 'Pick one up at the information desk'),
    fn('f4', 'process', 'Visit the booths, collect stamps'), fn('f5', 'process', 'Try the hands-on exhibits'), fn('f6', 'decision', 'A demo starting soon?'),
    fn('f7', 'process', 'Watch the demo on stage'), fn('f8', 'process', 'Café'), fn('f9', 'terminator', 'Stamp-filled passport out at the exit'),
  ];
  const fe = (from: string, to: string, label?: string) => ({ id: `e-${from}-${to}`, from, to, style: 'orthogonal' as const, arrow: 'end' as const, ...(label ? { label } : {}) });
  flow.edges = [fe('f1', 'f2'), fe('f2', 'f3', 'No'), fe('f2', 'f4', 'Yes'), fe('f3', 'f4'), fe('f4', 'f5'), fe('f5', 'f6'), fe('f6', 'f7', 'Yes'), fe('f6', 'f8', 'No'), fe('f7', 'f9'), fe('f8', 'f9')];
  for (const [id, pos] of arrange(flow)) { const n = flow.nodes.find((x) => x.id === id)!; n.x = pos[0]; n.y = pos[1]; }
  const team = newDiagram('The fair team', 'org');
  team.id = 'DG-team';
  team.theme = 'Paper';
  const card = (id: string, text: string, sub: string): DN => ({ id, shape: 'card', x: 0, y: 0, w: 200, h: 74, text, sub });
  team.nodes = [
    card('t1', 'Fair lead', 'Runs the day, speaks for the fair'), card('t2', 'Floor manager', 'Hall, build-up, break-down'), card('t3', 'Exhibitor desk', 'Booths, badges, questions'),
    card('t4', 'Volunteer lead', 'Rotas and briefings'), card('t5', 'Safety officer', 'Exits, first aid, checks'), card('t6', 'Build-up crew', 'Walls, power, signs'),
    card('t7', 'Sound and light', 'Stage, screens'), card('t8', 'Booth helpers', 'Help exhibitors settle in'), card('t9', 'Guides', 'Tours for school groups'),
  ];
  const te = (from: string, to: string) => ({ id: `e-${from}-${to}`, from, to, style: 'orthogonal' as const, arrow: 'none' as const });
  team.edges = [te('t1', 't2'), te('t1', 't3'), te('t1', 't4'), te('t1', 't5'), te('t2', 't6'), te('t2', 't7'), te('t4', 't8'), te('t4', 't9')];
  team.nodes.forEach((n, i) => (n.x = i * 220));
  for (const [id, pos] of arrange(team)) { const n = team.nodes.find((x) => x.id === id)!; n.x = pos[0]; n.y = pos[1]; }

  // The build-up as a Gantt chart (Monday 11 to Monday 18 January 2027).
  const sched = newSchedule('Build-up and fair days', '2027-01-11');
  sched.id = 'SC-build';
  const T = (id: string, name: string, days: number, after: string[] = [], extra: Record<string, unknown> = {}) => ({ id, name, start: '2027-01-11', days, done: 0, after, ...extra });
  sched.tasks = [
    T('g-hall', 'Hall', 0, [], { group: true }),
    T('t-mark', 'Floor marking', 1, [], { parent: 'g-hall', who: 'Floor manager', done: 100 }),
    T('t-walls', 'Shell walls for the booths', 2, ['t-mark'], { parent: 'g-hall', who: 'Build-up crew', done: 50 }),
    T('t-power', 'Power and data', 2, ['t-mark'], { parent: 'g-hall', who: 'Electrician' }),
    T('t-signs', 'Carpet and signs', 1, ['t-walls'], { parent: 'g-hall', who: 'Build-up crew' }),
    T('g-hands', 'Hands-on zone', 0, [], { group: true }),
    T('t-arrive', 'Exhibits arrive', 1, ['t-mark'], { parent: 'g-hands', who: 'Floor manager' }),
    T('t-setup', 'Set up exhibits', 2, ['t-arrive', 't-power'], { parent: 'g-hands', who: 'Exhibits team' }),
    T('t-test', 'Test everything', 1, ['t-setup'], { parent: 'g-hands', who: 'Exhibits team' }),
    T('t-stage', 'Stage sound and light', 1, ['t-power'], { who: 'Sound and light' }),
    T('t-exh', 'Exhibitors set up their booths', 1, ['t-signs', 't-power'], { who: 'Exhibitor desk' }),
    T('m-open', 'Doors open', 0, ['t-test', 't-exh', 't-stage']),
    T('t-fair', 'Fair days', 2, ['m-open'], { who: 'Everyone' }),
    T('t-down', 'Break-down', 1, ['t-fair'], { who: 'Build-up crew' }),
  ];
  ex.planner = [plan, flow, team, sched];

  // The kiosk: the stand finder.
  const scr = ex.screens[0];
  const menu = ex.scenes.find((x) => x.id === scr.start)!;
  menu.name = 'Find a stand';
  menu.background = '#0d1117';
  const l = makeLayer('floorplan', 0, 0);
  Object.assign(l, { w: scr.width, h: scr.height, name: 'Stand finder' });
  Object.assign(l.props, { plan: plan.id, title: 'Science fair — find a stand', list: true, route: true, idle: 90 });
  menu.layers = [l];
  ex.settings.idleSeconds ||= 120;
  return { doc: ex, files: {} };
}

/** Gallery graphics made in the Design workspace, shown on a kiosk: an exhibit panel, object labels filled from a
 *  spreadsheet (print merge), a floor map, and a welcome sign whose text follows an exhibit variable. */
/** Six hands-on machines from the Circuits starters, linked to a scoreboard kiosk by their events. */
function machineHall(): { doc: Exhibit; files: Record<string, Buffer> } {
  const ex = applyTemplate(makeExhibit('Machine hall'), 'Kiosk');
  ex.settings.idleSeconds = 600;
  const machines: [string, string, string][] = [
    ['motor-dial', 'Spinning table', 'Hold the button; the dial sets the speed'],
    ['beam-fans', 'Wind tunnel', 'Drop a ball through the beam'],
    ['touch-wall', 'Touch wall', 'Touch the pads to light them'],
    ['heart-drum', 'Heartbeat drum', 'Rest a fingertip on the sensor'],
    ['fill-launch', 'Air rocket', 'Press to fill and launch'],
    ['buzz-dial', 'Buzz seat', 'Turn the dial and sit down'],
  ];
  ex.circuits = machines.map(([id, name]) => {
    const c = STARTERS.find((s) => s.id === id)!.make('uno');
    c.name = name;
    // Runs on its own board; the board stays on the Runner's USB so its events reach the exhibit.
    c.link = true;
    c.program.ast = compileProgram(c) ?? undefined;
    if (c.program.ast) c.program.compiled = lower(c).program;
    return c;
  });
  const cid = (id: string) => ex.circuits![machines.findIndex(([m]) => m === id)].id;
  const scr = ex.screens[0];
  const board = ex.scenes.find((x) => x.id === scr.start)!;
  const W = scr.width, H = scr.height;
  board.name = 'Scoreboard';
  board.background = '#0d1117';
  const text = (value: string, x: number, y: number, w: number, h: number, size: number, color = '#e6edf3', weight = '600'): Layer => {
    const l = makeLayer('text', x, y);
    Object.assign(l, { w, h, name: value.slice(0, 24) });
    Object.assign(l.props, { text: { en: value }, size, color, weight, align: 'center', valign: 'middle' });
    return l;
  };
  const tile = (x: number, y: number, w: number, h: number, accent: string): Layer => {
    const l = makeLayer('shape', x, y);
    Object.assign(l, { w, h, name: 'Tile' });
    Object.assign(l.props, { shape: 'rect', fill: '#161b22', stroke: accent, strokeWidth: 3, radius: 18 });
    return l;
  };
  const scores: [string, string][] = [
    ['Top speed today: {topSpeed} %', '#f0883e'],
    ['Fan runs: {fanRuns}', '#58a6ff'],
    ['Last pad touched: {pad}', '#3fb950'],
    ['Heartbeats drummed: {beats}', '#f85149'],
    ['Rockets launched: {launches}', '#a371f7'],
    ['Buzz setting: {buzz} %', '#e3b341'],
  ];
  const cols = 3, tw = (W - 240) / cols, th = (H - 380) / 2;
  board.layers = [
    text('Machine hall', 0, 60, W, 120, 88),
    text('Try every machine: what you do shows up here.', 0, 180, W, 60, 34, '#8b949e', '400'),
  ];
  machines.forEach(([, name, how], i) => {
    const x = 60 + (i % cols) * (tw + 60), y = 280 + Math.floor(i / cols) * (th + 40);
    const [score, accent] = scores[i];
    board.layers.push(tile(x, y, tw, th, accent), text(name, x, y + 30, tw, 80, 52, accent), text(how, x + 30, y + 120, tw - 60, 60, 28, '#8b949e', '400'), text(score, x, y + th - 140, tw, 90, 44));
  });
  ex.variables.push(
    { name: 'topSpeed', value: 0 }, { name: 'fanRuns', value: 0 }, { name: 'pad', value: '–' },
    { name: 'beats', value: 0 }, { name: 'launches', value: 0 }, { name: 'buzz', value: 0 },
  );
  const rule = (name: string, circuit: string, event: string, ifs: Exhibit['rules'][number]['if'], does: Exhibit['rules'][number]['do']) =>
    ex.rules.push({ id: newId('R'), name, enabled: true, when: { type: 'circuit', circuit: cid(circuit), event }, if: ifs, do: does });
  rule('A faster spin', 'motor-dial', 'spin', [{ left: { event: true }, op: '>', right: { var: 'topSpeed' } }], [{ type: 'set', var: 'topSpeed', value: { event: true } }]);
  rule('Count fan runs', 'beam-fans', 'beam', [], [{ type: 'add', var: 'fanRuns', value: { value: 1 } }]);
  rule('Which pad', 'touch-wall', 'touch', [], [{ type: 'set', var: 'pad', value: { event: true } }]);
  rule('Count heartbeats', 'heart-drum', 'beat', [], [{ type: 'add', var: 'beats', value: { value: 1 } }]);
  rule('Count launches', 'fill-launch', 'launch', [], [{ type: 'add', var: 'launches', value: { value: 1 } }]);
  rule('Buzz setting', 'buzz-dial', 'buzz', [], [{ type: 'set', var: 'buzz', value: { event: true } }]);
  return { doc: ex, files: {} };
}

function galleryGraphics(): { doc: Exhibit; files: Record<string, Buffer> } {
  const ex = applyTemplate(makeExhibit('Gallery graphics'), 'Kiosk');
  const files: Record<string, Buffer> = {};
  const csv = Buffer.from([
    'title,maker,year,text,url,number',
    'Prism,Optics workshop,1910,"A glass prism splits white light into the colours of the rainbow.",https://example.org/o/1,LC-001',
    'Colour wheel,Teaching collection,1935,"Spin it fast and the colours mix back into a pale grey.",https://example.org/o/2,LC-002',
    'Magic lantern,Unknown maker,1890,"Painted glass slides were projected with an oil lamp and a lens.",https://example.org/o/3,LC-003',
  ].join('\n') + '\n');
  const data = asset('A-gg-labels', 'object-labels.csv', 'data', csv);
  ex.assets[data.id] = data;
  files[`assets/${data.name}`] = csv;
  const setText = (d: DesignDoc, from: string, to: string) => {
    for (const pg of d.pages) for (const l of pg.layers) for (const o of l.objects) if (o.type === 'text') for (const q of o.paras) for (const r of q.runs) if (r.text === from) r.text = to;
  };
  const panel = newDesignFromTemplate('panel');
  panel.name = 'Light and colour panel';
  setText(panel, 'Panel title', 'Light and colour');
  setText(panel, 'A short line that says what this panel is about', 'Why a prism makes rainbows and the sky is blue');
  setText(panel, 'Did you know?', 'Try it');
  setText(panel, 'One surprising fact in two short sentences. It invites the visitor to look again.', 'Look at the lamp through the prism on the table. Which colour bends the most?');
  setText(panel, 'Caption: what the picture shows, who made it and when.', 'White light goes into the prism and comes out spread into its colours. Violet is bent the most, red the least.');
  lightPanelArt(panel);
  const labels = newDesignFromTemplate('label');
  labels.name = 'Object labels';
  labels.merge = { asset: data.id, header: true };
  const map = newDesignFromTemplate('map');
  map.name = 'Floor map';
  // A sign for the screen: its texts take the exhibit's variables live.
  const sign = newDesign('Welcome sign', { name: 'Screen', w: 1920, h: 1080, unit: 'px' });
  const sp = sign.pages[0];
  sp.background = { rgb: '#0d1117' };
  const t = (x: number, y: number, s: string, size: number, color: string, weight = 400, align: 'left' | 'center' = 'center'): DText => {
    const o = makeObj('text', x, y) as DText;
    o.paras = parasOf(s, { size, weight, color: { rgb: color } }, { align });
    o.fill = { kind: 'solid', color: { rgb: color } };
    return o;
  };
  const band = makeObj('rect', 0, 760, 1440, 80) as Extract<DObj, { type: 'rect' }>;
  Object.assign(band, { fill: { kind: 'fountain', type: 'linear', stops: [{ at: 0, color: cmyk(85, 20, 45, 30) }, { at: 1, color: cmyk(100, 60, 0, 0) }], x1: 0, y1: 0.5, x2: 1, y2: 0.5 }, outline: null });
  sp.layers[0].objects = [band, t(720, 260, 'Welcome to the gallery', 120, '#e6edf3', 700), t(720, 470, 'Visitors today: {{visitors}}', 72, '#3fb950', 600), t(720, 620, 'Tap a card below', 44, '#8b949e')];
  sp.w = 1440;
  sp.h = 840;
  ex.designs = [panel, labels, map, sign];
  const scr = ex.screens[0];
  const menu = ex.scenes.find((x) => x.id === scr.start)!;
  const W = scr.width, H = scr.height;
  const page = (design: string, x: number, y: number, w: number, h: number, extra: Record<string, unknown> = {}): Layer => {
    const l = makeLayer('design', x, y);
    Object.assign(l, { w, h, name: design });
    Object.assign(l.props, { design, page: 1, fit: 'contain', ...extra });
    return l;
  };
  const button = (label: string, x: number, y: number, w: number, h: number, actions: Layer['actions'], background = '#238636'): Layer => {
    const l = makeLayer('button', x, y);
    Object.assign(l, { w, h, name: label });
    Object.assign(l.props, { label: { en: label }, size: 40, background });
    l.actions = actions;
    return l;
  };
  const back = () => button('‹ Back', 40, H - 120, 220, 84, [{ type: 'goto', scene: menu.id }], '#30363d');
  const show = (title: string, layers: Layer[]) => {
    const sc = makeScene(title, W, H);
    sc.background = '#1c2128';
    sc.layers = [...layers];
    ex.scenes.push(sc);
    sc.layers.push(back());
    return sc;
  };
  const panelScene = show('Panel', [page(panel.id, 60, 40, W - 120, H - 180)]);
  const labelScene = show('Labels', [1, 2, 3].map((row, i) => page(labels.id, 60 + i * 610, 300, 580, 387, { row })));
  const mapScene = show('Floor map', [page(map.id, 60, 40, W - 120, H - 180)]);
  menu.name = 'Welcome';
  menu.background = '#0d1117';
  menu.layers = [
    page(sign.id, 240, 30, 1440, 840),
    button('The panel', 240, 900, 440, 130, [{ type: 'goto', scene: panelScene.id }], '#1f6feb'),
    button('Object labels', 740, 900, 440, 130, [{ type: 'goto', scene: labelScene.id }], '#8957e5'),
    button('Floor map', 1240, 900, 440, 130, [{ type: 'goto', scene: mapScene.id }], '#bf4b8a'),
  ];
  // Each new visit (after the kiosk has been idle for a minute) adds one; the count survives the resets.
  ex.variables.push({ name: 'visitors', value: 128, keep: true });
  ex.settings.idleSeconds ||= 60;
  ex.rules.push({ id: newId('R'), name: 'Count a visitor', enabled: true, when: { type: 'visit' }, if: [], do: [{ type: 'add', var: 'visitors', value: { value: 1 } }] });
  return { doc: ex, files };
}

/** A sketch from scripts/sketches as the exhibit's own (one sketch.js). */
function sketchFrom(file: string, name: string) {
  return { id: newId('K'), name, files: [{ name: 'sketch.js', text: readFileSync(join('scripts', 'sketches', file), 'utf8') }] };
}

/** A kiosk menu of full-screen sketches: a button for each, one scene each with a way back. */
function sketchKiosk(title: string, intro: string, items: { file: string; name: string; how: string; color: string }[], back: [number, number, number, number]): Exhibit {
  const ex = applyTemplate(makeExhibit(title), 'Kiosk');
  ex.settings.idleSeconds = 240;
  const W = ex.screens[0].width, H = ex.screens[0].height;
  const menu = ex.scenes.find((s) => s.id === ex.screens[0].start)!;
  menu.name = 'Menu';
  menu.background = '#0d1117';
  const text = (value: string, x: number, y: number, w: number, h: number, size: number, color = '#e6edf3', weight = '600'): Layer => {
    const l = makeLayer('text', x, y);
    Object.assign(l, { w, h, name: value.slice(0, 24) });
    Object.assign(l.props, { text: { en: value }, size, color, weight, align: 'center', valign: 'middle' });
    return l;
  };
  menu.layers = [text(title, 120, 70, W - 240, 120, 80, '#e6edf3', '700'), text(intro, 160, 190, W - 320, 70, 32, '#8b949e', '400')];
  ex.sketches = [];
  const cols = items.length > 3 ? 2 : items.length;
  const gap = 40, bw = (W - 240 - (cols - 1) * gap) / cols, rows = Math.ceil(items.length / cols);
  const bh = Math.min(300, (H - 330 - 60 - (rows - 1) * gap) / rows);
  items.forEach((it, i) => {
    const sk = sketchFrom(it.file, it.name);
    ex.sketches!.push(sk);
    const sc = makeScene(it.name, W, H, '#000000');
    sc.transition = { type: 'fade', duration: 0.3 };
    const layer = makeLayer('sketch', 0, 0);
    Object.assign(layer, { w: W, h: H, name: it.name });
    Object.assign(layer.props, { sketch: sk.id, fit: 'contain', background: true, interactive: true });
    const ret = makeLayer('button', back[0], back[1]);
    Object.assign(ret, { w: back[2], h: back[3], name: 'Back' });
    Object.assign(ret.props, { label: { en: '‹ All of them' }, size: 30, background: '#30363d', pressed: '#484f58' });
    ret.actions = [{ type: 'goto', scene: menu.id }];
    sc.layers = [layer, ret];
    ex.scenes.push(sc);
    const x = 120 + (i % cols) * (bw + gap), y = 330 + Math.floor(i / cols) * (bh + gap);
    const btn = makeLayer('button', x, y);
    Object.assign(btn, { w: bw, h: bh, name: it.name });
    Object.assign(btn.props, { label: { en: '' }, background: '#161b22', pressed: '#21262d', border: it.color, radius: 22 });
    btn.actions = [{ type: 'goto', scene: sc.id }];
    menu.layers.push(btn, text(it.name, x + 30, y + 30, bw - 60, bh * 0.4, 50, it.color, '700'), text(it.how, x + 40, y + bh * 0.45, bw - 80, bh * 0.45, 28, '#8b949e', '400'));
  });
  return ex;
}

/** Three creative-coding sketches for a touch screen: light painting, colour mixing, tone figures. */
function sketchLab(): { doc: Exhibit; files: Record<string, Buffer> } {
  const ex = sketchKiosk('Sketch lab', 'Three things to play with — several fingers at once.', [
    { file: 'kaleidoscope.js', name: 'Kaleidoscope', how: 'Paint with light: every stroke is mirrored round the circle, and fades away.', color: '#a371f7' },
    { file: 'colour-wall.js', name: 'Colour mixing', how: 'Slide red, green and blue light together and see what they make.', color: '#3fb950' },
    { file: 'tone-figures.js', name: 'Tone figures', how: 'Two tones draw one figure: find the ratios that make it stand still.', color: '#58a6ff' },
  ], [40, 30, 300, 80]);
  ex.variables.push({ name: 'slices', value: 6 }, { name: 'ratio', value: '2:3' });
  return { doc: ex, files: {} };
}

/** Four camera stations: stop-motion, jump replay, photo mosaic, stride meter (p5 sketches with the camera). */
function cameraStations(): { doc: Exhibit; files: Record<string, Buffer> } {
  const ex = sketchKiosk('Camera stations', 'A camera and a screen, four ways: choose one.', [
    { file: 'stop-motion.js', name: 'Stop-motion studio', how: 'Make a little film one picture at a time, and play it back.', color: '#f0883e' },
    { file: 'jump-replay.js', name: 'Jump replay', how: 'Jump, then watch it four times slower: how long were you in the air?', color: '#58a6ff' },
    { file: 'photo-mosaic.js', name: 'Photo mosaic', how: 'Add your photo: everyone’s photos make one big picture.', color: '#e3b341' },
    { file: 'stride-meter.js', name: 'Stride meter', how: 'Walk past the camera: your speed, steps and stride.', color: '#3fb950' },
  ], [1400, 970, 460, 80]);
  ex.variables.push(
    { name: 'take', value: 0 }, { name: 'frames', value: 0 }, { name: 'airtime', value: 0 },
    { name: 'photos', value: 0 }, { name: 'walkway_m', value: 3 }, { name: 'walk_speed', value: 0 },
  );
  // A big push button wired to the computer (a keyboard-emulating button box sends Space) can take pictures too.
  return { doc: ex, files: {} };
}

/** A silhouette as a polygon in 0..1 of its box (4:3). */
function silhouettes(): Record<'fish' | 'vase' | 'teapot', [number, number][]> {
  const ring = (cx: number, cy: number, rx: number, ry: number, a0: number, a1: number, n: number) =>
    Array.from({ length: n + 1 }, (_, i) => {
      const a = a0 + ((a1 - a0) * i) / n;
      return [cx + rx * Math.cos(a), cy + ry * Math.sin(a)] as [number, number];
    });
  // Fish (facing right): the back from the tail to the nose with a fin, the belly back, then a forked tail.
  const fish: [number, number][] = [
    ...ring(0.56, 0.5, 0.34, 0.27, Math.PI * 1.12, Math.PI * 1.35, 4),
    [0.43, 0.09],
    ...ring(0.56, 0.5, 0.34, 0.27, Math.PI * 1.55, Math.PI * 2.88, 26),
    [0.05, 0.84], [0.13, 0.5], [0.05, 0.16],
  ];
  // Vase: a turned profile, mirrored.
  const prof: [number, number][] = [[0.07, 0.03], [0.055, 0.08], [0.05, 0.16], [0.08, 0.26], [0.14, 0.38], [0.17, 0.52], [0.16, 0.66], [0.12, 0.8], [0.08, 0.9], [0.09, 0.95], [0.1, 0.97]];
  const vase: [number, number][] = [...prof.map(([dx, y]) => [0.5 + dx, y] as [number, number]), ...prof.reverse().map(([dx, y]) => [0.5 - dx, y] as [number, number])];
  // Teapot: the body's top with a lid and knob, a spout on the right, the bottom, a handle on the left.
  const teapot: [number, number][] = [
    ...ring(0.5, 0.62, 0.28, 0.25, Math.PI * 1.1, Math.PI * 1.38, 5),
    [0.4, 0.36], [0.44, 0.33], [0.47, 0.3], [0.47, 0.25], [0.53, 0.25], [0.53, 0.3], [0.56, 0.33], [0.6, 0.36],
    ...ring(0.5, 0.62, 0.28, 0.25, Math.PI * 1.62, Math.PI * 1.88, 4),
    [0.86, 0.33], [0.92, 0.26], [0.94, 0.3], [0.85, 0.46],
    ...ring(0.5, 0.62, 0.28, 0.25, Math.PI * 2.1, Math.PI * 2.9, 14),
    [0.15, 0.71], [0.09, 0.63], [0.09, 0.52], [0.14, 0.45],
  ];
  return { fish, vase, teapot };
}

/** A picture of a silhouette's outline (dashed) on a pale wash outside it, for the drawing pads. */
function outlinePng(poly: [number, number][], w: number, h: number): Buffer {
  const px = poly.map(([x, y]) => [x * w, y * h]);
  const rgba = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let inside = false, best = Infinity, along = 0, run = 0;
      for (let i = 0, j = px.length - 1; i < px.length; j = i++) {
        const [xi, yi] = px[i], [xj, yj] = px[j];
        if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
        const dx = xi - xj, dy = yi - yj, len2 = dx * dx + dy * dy || 1;
        const t = Math.max(0, Math.min(1, ((x - xj) * dx + (y - yj) * dy) / len2));
        const d = Math.hypot(x - (xj + t * dx), y - (yj + t * dy));
        if (d < best) { best = d; along = run + t * Math.sqrt(len2); }
        run += Math.sqrt(len2);
      }
      const o = (y * w + x) * 4;
      const dash = Math.floor(along / 14) % 2 === 0;
      if (best < 2.5 && dash) {
        rgba.set([88, 96, 105, 255], o);
      } else if (!inside) {
        rgba.set([139, 148, 158, 70], o);
      }
    }
  }
  return png(rgba, w, h, true);
}

/** Visitors draw on a touch screen; a projector paints the drawings onto three white objects. */
function drawOnObjects(): { doc: Exhibit; files: Record<string, Buffer> } {
  const ex = applyTemplate(makeExhibit('Paint the white shapes'), 'Touchscreen + wall');
  ex.settings.idleSeconds = 120;
  const [controls, wall] = ex.screens;
  const W = controls.width, H = controls.height;
  const sil = silhouettes();
  const objects: { key: 'fish' | 'vase' | 'teapot'; name: string; box: [number, number, number, number] }[] = [
    // Where each object stands in the projector's picture (the projector lights the wall screen as a whole).
    { key: 'fish', name: 'Fish', box: [120, 380, 560, 420] },
    { key: 'vase', name: 'Vase', box: [700, 250, 560, 420] },
    { key: 'teapot', name: 'Teapot', box: [1240, 400, 560, 420] },
  ];
  const files: Record<string, Buffer> = {};
  const text = (value: string, x: number, y: number, w: number, h: number, size: number, color = '#e6edf3', weight = '600'): Layer => {
    const l = makeLayer('text', x, y);
    Object.assign(l, { w, h, name: value.slice(0, 24) });
    Object.assign(l.props, { text: { en: value }, size, color, weight, align: 'left', valign: 'top' });
    return l;
  };
  // The wall: black, each object softly lit until someone paints it, then the newest paintings in turn.
  const wallScene = ex.scenes.find((s) => s.id === wall.start)!;
  wallScene.name = 'Objects';
  wallScene.background = '#000000';
  wallScene.layers = [];
  // The touch screen: one scene per object, chosen by the buttons on the left.
  const first = ex.scenes.find((s) => s.id === controls.start)!;
  const scenes = objects.map((o, i) => (i === 0 ? Object.assign(first, { name: o.name, background: '#0d1117' }) : makeScene(o.name, W, H, '#0d1117')));
  for (const sc of scenes.slice(1)) ex.scenes.push(sc);
  const padW = 1200, padH = 1023; // the tool bar takes 12 %: the paper is 1200 × 900, 4:3 like the boxes on the wall
  objects.forEach((o, i) => {
    const varName = `${o.key}_drawings`;
    ex.variables.push({ name: varName, value: [], keep: true });
    const outline = outlinePng(sil[o.key], 600, 450);
    files[`assets/outline-${o.key}.png`] = outline;
    ex.assets[`outline-${o.key}`] = asset(`outline-${o.key}`, `outline-${o.key}.png`, 'image', outline, { width: 600, height: 450 });
    const sc = scenes[i];
    const pad = makeLayer('drawing', 680, 30);
    Object.assign(pad, { w: padW, h: padH, name: `${o.name} pad` });
    Object.assign(pad.props, { var: varName, background: '#ffffff', colors: '#e5534b,#f0883e,#e3b341,#3fb950,#58a6ff,#a371f7,#111111', brush: 14, keep: 12 });
    const guide = makeLayer('image', 680, 30);
    Object.assign(guide, { w: padW, h: 900, name: `${o.name} outline` });
    Object.assign(guide.props, { asset: `outline-${o.key}`, fit: 'fill' });
    sc.layers = [
      text('Paint the white shapes', 60, 50, 580, 150, 52, '#e6edf3', '700'),
      text(`Draw on the ${o.name.toLowerCase()} here and press Send: the projector paints your picture onto the real one. Only what is inside the outline lands on it.`, 60, 210, 560, 260, 28, '#8b949e', '400'),
      pad, guide,
    ];
    objects.forEach((other, k) => {
      const b = makeLayer('button', 60, 540 + k * 150);
      Object.assign(b, { w: 560, h: 120, name: other.name });
      Object.assign(b.props, { label: { en: other.name }, size: 40, background: k === i ? '#1f6feb' : '#21262d', pressed: '#388bfd' });
      b.actions = k === i ? [] : [{ type: 'goto', scene: scenes[k].id }];
      sc.layers.push(b);
    });
    // On the wall.
    const [x, y, w, h] = o.box;
    const glow = makeLayer('shape', x, y);
    Object.assign(glow, { w, h, name: `${o.name} light` });
    Object.assign(glow.props, { shape: 'rect', fill: '#3d444d', stroke: '', strokeWidth: 0, radius: 0 });
    const show = makeLayer('gallery', x, y);
    Object.assign(show, { w, h, name: `${o.name} paintings` });
    Object.assign(show.props, { var: varName, layout: 'slideshow', seconds: 8, background: '' });
    wallScene.layers.push(glow, show);
  });
  // The projector lights only the objects: a "keep inside" mask round each silhouette (in output 0..1).
  const out = ex.installation.outputs.find((o) => o.kind === 'projector')!;
  out.masks = objects.map((o) => {
    const [x, y, w, h] = o.box;
    return { id: newId('M'), points: sil[o.key].map(([u, v]) => [(x + u * w) / wall.width, (y + v * h) / wall.height] as [number, number]), feather: 0.002, invert: true };
  });
  return { doc: ex, files };
}


/** A lobby film made in Film from pictures, titles and a soundtrack (no video files): four painted views of an
 *  invented coast, each slowly panned (dynamic zoom) and graded its own way, joined by dissolves; an opening
 *  title, a lower third, subtitles and rolling credits; a warm look over everything on an adjustment clip; a
 *  soundtrack faded in and out; chapter markers. A scene plays it on a loop with a Film layer. */
function lobbyFilm(): { doc: Exhibit; files: Record<string, Buffer> } {
  const ex = applyTemplate(makeExhibit('Lantern Coast lobby film'), 'Kiosk');
  const files: Record<string, Buffer> = {};
  const W = 1280, H = 720, fps = 25;
  const views: [string, number, string[], string][] = [
    ['dawn-harbour.png', 11, ['#2b3a67', '#f4a259', '#1d3557', '#f1faee', '#e63946', '#a8dadc'], 'Dawn over Gull Harbour'],
    ['lamp-street.png', 23, ['#0b132b', '#5bc0be', '#1c2541', '#ffd166', '#ef476f', '#fcfcfc'], 'The Street of Lamps'],
    ['salt-meadow.png', 37, ['#84a98c', '#cad2c5', '#354f52', '#f2cc8f', '#e07a5f', '#3d405b'], 'The salt meadows'],
    ['night-light.png', 53, ['#03045e', '#0077b6', '#023e8a', '#ffb703', '#fb8500', '#caf0f8'], 'The great lantern at night'],
  ];
  const ids: string[] = [];
  for (const [name, seed, pal] of views) {
    const data = png(painting(W, H, seed, pal), W, H);
    const a = asset(`A-lf-${seed}`, name, 'image', data, { width: W, height: H });
    ex.assets[a.id] = a;
    files[`assets/${name}`] = data;
    ids.push(a.id);
  }
  // A slow, warm pad: two chords in turn over 40 seconds.
  const seconds = 40;
  const music = drone([[110, 0.18], [164.81, 0.12], [220, 0.1], [277.18, 0.06], [329.63, 0.05]], seconds, 0.25);
  const ma = asset('A-lf-music', 'harbour-pad.wav', 'audio', music, { duration: seconds });
  ex.assets[ma.id] = ma;
  files[`assets/${ma.name}`] = music;

  const film = newFilm('Lantern Coast', W, H, fps);
  const tl = film.timelines[0];
  tl.name = 'Lobby film';
  for (const pc of film.pool) if (pc.timeline === tl.id) pc.name = tl.name;
  const v1 = tl.tracks.find((t) => t.kind === 'video')!.id;
  const a1 = tl.tracks.find((t) => t.kind === 'audio')!.id;
  const v2 = addTrack(tl, 'video', 'Titles').id;
  const v3 = addTrack(tl, 'video', 'Look').id;
  const st = addTrack(tl, 'subtitle', 'Subtitles');
  st.lang = 'en';
  const each = 9 * fps, dissolve = fps;
  const zooms: [number, number, number, number][][] = [
    [[0, 0, 1, 1], [0.18, 0.12, 0.7, 0.7]],
    [[0.25, 0.2, 0.7, 0.7], [0, 0.05, 0.85, 0.85]],
    [[0, 0.3, 0.6, 0.6], [0.4, 0.25, 0.6, 0.6]],
    [[0.1, 0.1, 0.8, 0.8], [0.3, 0.05, 0.55, 0.55]],
  ];
  const looks: ((g: ReturnType<typeof newGrade>) => void)[] = [
    (g) => { const p = g.nodes[0].prim!; p.gain = [1.08, 1.0, 0.92, 1.05]; p.lift = [0.02, 0, -0.02, 0]; },
    (g) => { const p = g.nodes[0].prim!; p.sat = 1.25; p.contrast = 1.15; },
    (g) => { const p = g.nodes[0].prim!; p.temp = 0.4; p.highlights = -0.2; },
    (g) => {
      // Darker all round, the lantern kept bright: an outside node with a soft circle.
      const p = g.nodes[0].prim!; p.gain = [0.9, 0.95, 1.1, 0.9];
      const v = newGradeNode(190, 60, [g.nodes[0].id]);
      v.windows = [{ id: 'W-lamp', shape: 'circle', on: true, invert: true, x: 0.5, y: 0.55, w: 0.55, h: 0.6, rot: 0, softIn: 0, softOut: 0.3 }];
      const pv = defaultPrimaries(); pv.gain = [1, 1, 1, 0.6]; v.prim = pv; v.label = 'vignette';
      g.nodes.push(v);
      g.out = v.id;
    },
  ];
  ids.forEach((id, i) => {
    const start = i * (each - dissolve);
    const grade = newGrade();
    looks[i](grade);
    const c: FilmClip = {
      id: `C-lf-${i}`, track: v1, start, length: each, in: 0, src: { kind: 'media', asset: id }, name: views[i][3],
      video: { ...defaultVideo(), dynZoom: { on: true, from: zooms[i][0], to: zooms[i][1], ease: 'smooth' } }, grade,
    };
    if (i > 0) c.trans = { kind: i === 2 ? 'smooth' : 'cross', frames: dissolve, align: 'end', ease: 'smooth' };
    tl.clips.push(c);
    tl.markers.push({ id: `MK-lf-${i}`, f: start, name: views[i][3], color: '#58a6ff' });
  });
  const end = ids.length * (each - dissolve) + dissolve;
  // Titles.
  const opening = defaultTitle('text', 'Lantern Coast');
  opening.size = 110;
  opening.sub = undefined;
  tl.clips.push({ id: 'C-lf-t1', track: v2, start: fps, length: 4 * fps, in: 0, src: { kind: 'title', title: opening }, name: 'Opening title', fadeIn: 12, fadeOut: 12, video: defaultVideo() });
  const lower = defaultTitle('lower-third', 'The Street of Lamps');
  lower.sub = 'An invented coast, painted for this example';
  tl.clips.push({ id: 'C-lf-t2', track: v2, start: each - dissolve + fps, length: 5 * fps, in: 0, src: { kind: 'title', title: lower }, name: 'Lower third', video: defaultVideo() });
  const credits = defaultTitle('scroll', 'Lantern Coast\n\nPictures, titles and music made in OpenExhibit Studio\n\nAll places in this film are invented');
  tl.clips.push({ id: 'C-lf-t3', track: v2, start: end - 7 * fps, length: 7 * fps, in: 0, src: { kind: 'title', title: credits }, name: 'Credits', video: defaultVideo() });
  // A warm look over everything (an adjustment clip with a built-in LUT).
  const look = newGrade();
  look.nodes[0].lut = 'builtin:warm';
  tl.clips.push({ id: 'C-lf-look', track: v3, start: 0, length: end, in: 0, src: { kind: 'adjustment' }, name: 'Warm look', grade: look, video: defaultVideo() });
  // Subtitles.
  const lines: [number, number, string][] = [
    [1.5, 5, 'Every evening the coast lights its lamps.'],
    [9.5, 14, 'One lamp for every boat still out at sea.'],
    [18, 23, 'The meadows keep the salt the tide leaves behind.'],
    [27, 31.5, 'And the great lantern turns until morning.'],
  ];
  lines.forEach(([a, b, text], i) => tl.clips.push({ id: `C-lf-s${i}`, track: st.id, start: Math.round(a * fps), length: Math.round((b - a) * fps), in: 0, src: { kind: 'subtitle', text } }));
  // Music, faded in and out.
  tl.clips.push({ id: 'C-lf-music', track: a1, start: 0, length: Math.min(end, seconds * fps), in: 0, src: { kind: 'media', asset: ma.id }, name: 'Harbour pad', audio: { ...defaultAudio(), gain: -3 }, fadeIn: 2 * fps, fadeOut: 3 * fps });
  tl.loudness = -18;
  film.pool.push(...ids.map((id, i) => ({ id: `P-lf-${i}`, bin: film.bins[0].id, kind: 'media' as const, name: views[i][3], asset: id, rating: 4 })));
  film.pool.push({ id: 'P-lf-music', bin: film.bins[0].id, kind: 'media', name: 'Harbour pad', asset: ma.id });
  ex.films = [film];

  // The lobby screen: the film on a loop, its subtitles shown.
  const scene = ex.scenes[0];
  scene.name = 'Lobby screen';
  scene.background = '#000000';
  scene.layers = [];
  const layer = makeLayer('film', 0, 0);
  layer.name = 'Lobby film';
  Object.assign(layer.props, { film: film.id, timeline: tl.id, loop: true, autoplay: true, sound: true, subtitles: 'show' });
  layer.x = 0;
  layer.y = 0;
  layer.w = scene.width;
  layer.h = scene.height;
  scene.layers.push(layer);
  return { doc: ex, files };
}

const only = process.env.ONLY?.split(',').filter(Boolean);
const want = (name: string) => !only?.length || only.includes(name);

if (want('38-lobby-film')) {
  const lf = lobbyFilm();
  write('38-lobby-film', lf.doc, 'A lobby film made in the Film workspace from four painted views of an invented coast, titles and a soundtrack — no video files: slow pans (dynamic zoom), a grade on each view, dissolves, an opening title, a lower third, subtitles and rolling credits, a warm look on an adjustment clip, music faded in and out, chapter markers. A Film layer plays the timeline on a loop; open Film to edit it, or Deliver to render it as a file.', lf.files);
}
if (want('37-draw-on-objects')) {
  const dob = drawOnObjects();
  write('37-draw-on-objects', dob.doc, 'Paint the white shapes: visitors draw on a touch screen, and a projector paints their drawings onto three plain white objects — a fish, a vase and a teapot. Each drawing pad shows the object’s outline; the projector’s masks keep the light on the objects only (move the masks to fit your own objects in Mapping), and each object shows its newest paintings in turn.', dob.files);
}
if (want('36-camera-stations')) {
  const cs = cameraStations();
  write('36-camera-stations', cs.doc, 'Four camera stations as p5 sketches: a stop-motion studio (onion skin, playback speeds, a hardware button can take pictures), a jump replay (countdown, quarter-speed replay with a clock, mark feet off and down to get the time in the air and the height), a photo mosaic (each visitor’s photo becomes a tile of one big picture) and a stride meter (walking speed, steps and stride from movement between two bands). Pictures stay in memory only.', cs.files);
}
if (want('35-sketch-lab')) {
  const sl = sketchLab();
  write('35-sketch-lab', sl.doc, 'Three creative-coding sketches for a multi-touch screen: kaleidoscope light painting (strokes mirrored in 4 to 12 slices, glowing and fading), a colour-mixing light wall (drag red, green and blue pools together) and tone figures (two tones, left and right, draw a Lissajous figure that stands still at simple ratios). Open Sketch to change the code.', sl.files);
}
if (want('34-machine-hall')) {
  const mh = machineHall();
  write('34-machine-hall', mh.doc, 'Hands-on machines built in Circuits, each on an Arduino Uno: a spinning table (a button and a dial run a motor through a MOSFET), a wind tunnel (breaking a beam starts two fans), a touch wall, a heartbeat drum (a pulse sensor makes a solenoid strike), an air rocket (a pump fills, a valve launches) and a buzz seat (a dial sets a vibration motor, shown on a 4-digit display). Each tells the exhibit what happened, and a scoreboard kiosk counts it all. Open Circuits and press ▶ Simulate to try them without hardware.', mh.files);
}
if (want('33-science-fair')) {
  const sf = await scienceFair();
  write('33-science-fair', sf.doc, 'A science fair planned in the Planner: a 48 × 30 m hall with exits, columns and zones, 32 booths in back-to-back rows (allotted, reserved, held, free) with invented exhibitors, a hands-on zone of catalogue exhibits with their services, a demo stage and a suggested route, all checked (aisles, exits, turning space, services); a flowchart of a visit, the team as an org chart, the build-up as a Gantt chart; a stand finder kiosk.', sf.files);
}

if (want('32-mechanism-wall')) {
  const mw = await exhibitMechanisms();
  write('32-mechanism-wall', mw.doc, 'Hands-on mechanisms designed in Mechanics: a gear pair on a plywood frame (parameters, filleted corners, axle and countersunk holes), a crank and slider (a pump) and a four-bar linkage (a waving arm), each an assembly that moves: linked gears, linkages solved round their loops. The motions play on a kiosk as 3D models; a drawing of the frame has views, dimensions, a title block and the parts list.', mw.files);
}

if (want('31-gallery-graphics')) {
  const gg = galleryGraphics();
  write('31-gallery-graphics', gg.doc, 'Gallery graphics from the Design workspace on a kiosk: an exhibit panel, three object labels filled from a spreadsheet (print merge), a floor map, and a welcome sign whose “Visitors today” follows an exhibit variable (one more with each new visit). Open Design to edit them, print them with bleed and marks, or export PDF and SVG.', gg.files);
}


if (want('30-simulation-station')) {
  const simEx = await simulationStation();
  write('30-simulation-station', simEx.doc, 'A simulation station: an oscillation lab (a mass on a spring and a pendulum, with plots and guided experiments) and planet orbits in 3D (Kepler’s laws, with a console), both simulation packs in the Simulatorium format; finished experiments and discoveries reach the exhibit’s rules.', simEx.files);
}

if (want('26-monsoon-show')) {
  const showEx = panoramaShow();
  if (showEx) write('26-monsoon-show', showEx.doc, 'A multi-projector show: a drifting monsoon sky video across three edge-blended projectors, clouds and titles moving over it on timeline layers, rain, and an auxiliary lightning timeline that control cues (or the L key) start — every computer plays it in step.', showEx.files);
}

if (want('29-island-of-makers')) {
  const storyEx = serethStory();
  if (storyEx) write('29-island-of-makers', storyEx.doc, 'A story world for a touch kiosk, wholly made up: the island of Sereth — its lens-makers, lighthouse, tide clock and the first airship across the sea. People, places, inventions, events and ideas with linked pages, a map, a timeline, a family tree and the connections between them; visitors tap anything to read about it.', storyEx.files);
}

if (want('28-science-passport')) {
  const passportEx = sciencePassport();
  write('28-science-passport', passportEx.doc, 'Visitor passports over three kiosks: printed QR cards, NFC cards or phones collect a stamp at each station (Space, Energy, Life), a quiz adds points, badges come by rules, a leaderboard shows the top explorers and the take-home page shows the visit — no personal data.', passportEx.files);
}

if (want('27-ar-panels')) {
  const arEx = arPanels();
  write('27-ar-panels', arEx.doc, 'Augmented reality: two painted panels that visitors’ phones recognise — a moving monsoon sky with a caption and a link on one, a turning wind turbine with the sound of wind on the other — and a kiosk camera that does the same as a magic window. Export the web site from the AR workspace for phones.', arEx.files);
}

if (want('25-talking-guide')) {
  const guideEx = talkingGuide();
  write('25-talking-guide', guideEx.doc, 'An animatronic talking head (seven servos on an Arduino-type board): it looks around on its own, greets visitors with a lip-synced voice and can be surprised — touch-screen buttons, a figure on screen that moves like the real one, and a standalone export that runs with a button and an MP3 player.', guideEx.files);
}

if (want('24-planetarium')) {
  const planetEx = planetarium();
  write('24-planetarium', planetEx.doc, 'A planetarium: a touch kiosk with tonight’s sky (tap stars and planets for information; buttons for lines, names and time) and a fulldome show — sunset, the stars coming out, Orion and its nebula, Sirius, the Moon and the turning sky — as a dome master.', planetEx.files);
}

if (want('23-virtual-museum')) {
  const tourEx = virtualMuseum();
  write('23-virtual-museum', tourEx.doc, 'A 360° virtual tour of a small museum for a touch screen: three rooms linked by doorways, information on the exhibits, a floor plan with a radar, sounds from a direction, touring on its own when nobody is there.', tourEx.files);
}

if (want('22-hands-on-physics')) {
  const physics = handsOnPhysics();
  write('22-hands-on-physics', physics.doc, 'Thirteen hands-on physics sandboxes for a touch kiosk: marble machine, gear wall, mechanisms, air column, shake table, water table, rockets, flyers, lenses, turntable, magnets, car race, ball-track wall.', physics.files);
}

index.sort((x, y) => x.name.localeCompare(y.name));
writeFileSync(indexFile, JSON.stringify(index, null, 1));
console.log(`${index.length} examples in ${out}`);
