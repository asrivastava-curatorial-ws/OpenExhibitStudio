// DMX lighting: where each light's channels go (patching across universes), where its pixels take
// their colours from on a picture, and the channel values for one frame. The page that renders the
// exhibit sends the universes to the core, which sends them over Art-Net or sACN; the Studio uses
// the same code to show the lights' colours and the channels while you place them.

import type { DmxFixture, DmxOutput, Exhibit, FixtureType, FixtureChannel, Lighting } from '../../shared/model';
import type { LiveSource } from '../engine';

/** Pixel colour letters: red, green, blue, white, amber, intensity, cyan, magenta, yellow, unused. */
export const COLOR_LETTERS = 'rgbwaicmyx';

/** Common pixel layouts, for the fixture editor. */
export const COLOR_PRESETS: [string, string][] = [
  ['rgb', 'RGB'], ['grb', 'GRB (WS2812 strips)'], ['brg', 'BRG'], ['rbg', 'RBG'], ['bgr', 'BGR'], ['gbr', 'GBR'],
  ['rgbw', 'RGBW'], ['grbw', 'GRBW (SK6812 strips)'], ['rgba', 'RGB + amber'], ['rgbwa', 'RGBW + amber'],
  ['w', 'White'], ['i', 'Single colour (intensity)'], ['cmy', 'CMY'],
];

/** Lights to start from; a copy goes into the exhibit when one is used. */
export const FIXTURE_LIBRARY: Omit<FixtureType, 'id'>[] = [
  { name: 'RGB light (3 channels)', cols: 1, rows: 1, color: 'rgb', order: 'rows', start: 'tl' },
  { name: 'Par: dimmer + RGB + strobe', cols: 1, rows: 1, color: 'rgb', order: 'rows', start: 'tl', head: [{ name: 'Dimmer', role: 'dimmer', value: 255 }], tail: [{ name: 'Strobe', role: 'fixed', value: 0 }] },
  { name: 'Par: dimmer + RGBW', cols: 1, rows: 1, color: 'rgbw', order: 'rows', start: 'tl', head: [{ name: 'Dimmer', role: 'dimmer', value: 255 }] },
  { name: 'Dimmer (1 channel)', cols: 1, rows: 1, color: 'i', order: 'rows', start: 'tl' },
  { name: 'LED strip, 60 RGB pixels', cols: 60, rows: 1, color: 'rgb', order: 'rows', start: 'tl' },
  { name: 'LED strip, 144 GRB pixels (WS2812)', cols: 144, rows: 1, color: 'grb', order: 'rows', start: 'tl' },
  { name: 'LED strip, 60 RGBW pixels', cols: 60, rows: 1, color: 'rgbw', order: 'rows', start: 'tl' },
  { name: 'LED bar, 12 RGB cells', cols: 12, rows: 1, color: 'rgb', order: 'rows', start: 'tl' },
  { name: 'LED matrix 16 × 16, snake', cols: 16, rows: 16, color: 'rgb', order: 'snake', start: 'tl' },
  { name: 'LED matrix 32 × 8, snake by columns', cols: 32, rows: 8, color: 'grb', order: 'snake-cols', start: 'tl' },
  { name: 'LED panel 8 × 8 RGB', cols: 8, rows: 8, color: 'rgb', order: 'rows', start: 'tl' },
];

export function pixelChannels(t: FixtureType): number {
  return Math.max(1, t.color.length) * (t.fine ? 2 : 1);
}

export function pixelCount(t: FixtureType): number {
  return Math.max(1, Math.round(t.cols)) * Math.max(1, Math.round(t.rows));
}

/** Channels of one light of this type (head, pixels, tail). */
export function fixtureChannels(t: FixtureType): number {
  return (t.head?.length ?? 0) + pixelCount(t) * pixelChannels(t) + (t.tail?.length ?? 0);
}

/** Pixels (column, row) in the order they are wired. */
export function wireOrder(t: FixtureType): [number, number][] {
  const cols = Math.max(1, Math.round(t.cols)), rows = Math.max(1, Math.round(t.rows));
  const right = t.start === 'tl' || t.start === 'bl';
  const down = t.start === 'tl' || t.start === 'tr';
  const out: [number, number][] = [];
  const byCols = t.order === 'cols' || t.order === 'snake-cols';
  const snake = t.order === 'snake' || t.order === 'snake-cols';
  const outer = byCols ? cols : rows, inner = byCols ? rows : cols;
  for (let a = 0; a < outer; a++) {
    for (let b = 0; b < inner; b++) {
      const back = snake && a % 2 === 1;
      const bb = back ? inner - 1 - b : b;
      let c: number, r: number;
      if (byCols) {
        c = right ? a : cols - 1 - a;
        r = down ? bb : rows - 1 - bb;
      } else {
        r = down ? a : rows - 1 - a;
        c = right ? bb : cols - 1 - bb;
      }
      out.push([c, r]);
    }
  }
  return out;
}

/** A channel: universe and 1-based address. */
export interface Slot {
  u: number;
  a: number;
}

/** Where a light's channels go. A pixel never straddles two universes. */
export interface Patch {
  head: Slot[];
  /** First channel of each pixel, in wire order. */
  pixels: Slot[];
  tail: Slot[];
  /** The next free channel after this light. */
  end: Slot;
}

function advance(at: Slot, n: number): [Slot, Slot] {
  let { u, a } = at;
  if (a < 1) a = 1;
  if (a + n - 1 > 512) {
    u += 1;
    a = 1;
  }
  return [{ u, a }, { u, a: a + n }];
}

export function patchOf(f: Pick<DmxFixture, 'universe' | 'address'>, t: FixtureType): Patch {
  let at: Slot = { u: Math.round(f.universe), a: Math.max(1, Math.round(f.address)) };
  const take = (n: number) => {
    const [slot, next] = advance(at, n);
    at = next;
    return slot;
  };
  const head = (t.head ?? []).map(() => take(1));
  const per = pixelChannels(t);
  const pixels: Slot[] = [];
  for (let i = 0, n = pixelCount(t); i < n; i++) pixels.push(take(per));
  const tail = (t.tail ?? []).map(() => take(1));
  if (at.a > 512) at = { u: at.u + 1, a: 1 };
  return { head, pixels, tail, end: at };
}

/** "1.1–1.510, 2.1–2.90": the channels a light uses, universe by universe. */
export function patchLabel(p: Patch, t: FixtureType): string {
  const per = pixelChannels(t);
  const spans = new Map<number, [number, number]>();
  const add = (s: Slot, n: number) => {
    const r = spans.get(s.u);
    spans.set(s.u, r ? [Math.min(r[0], s.a), Math.max(r[1], s.a + n - 1)] : [s.a, s.a + n - 1]);
  };
  p.head.forEach((s) => add(s, 1));
  p.pixels.forEach((s) => add(s, per));
  p.tail.forEach((s) => add(s, 1));
  return [...spans.entries()].sort((a, b) => a[0] - b[0]).map(([u, [a, b]]) => (a === b ? `${u}.${a}` : `${u}.${a}–${u}.${b}`)).join(', ');
}

export function typeOf(l: Lighting | undefined, id: string): FixtureType | undefined {
  return l?.fixtures.find((t) => t.id === id);
}

/** The first channel after every light of the output (where the next light goes). */
export function nextFree(o: DmxOutput, l: Lighting): Slot {
  let best: Slot = { u: o.protocol === 'sacn' ? 1 : 0, a: 1 };
  for (const f of o.fixtures) {
    const t = typeOf(l, f.type);
    if (!t) continue;
    const e = patchOf(f, t).end;
    if (e.u > best.u || (e.u === best.u && e.a > best.a)) best = e;
  }
  return best;
}

/** Gives every light of the output the channels right after the one before it, in list order. */
export function patchInOrder(o: DmxOutput, l: Lighting, start?: Slot): DmxFixture[] {
  let at: Slot = start ?? { u: o.protocol === 'sacn' ? 1 : 0, a: 1 };
  return o.fixtures.map((f) => {
    const t = typeOf(l, f.type);
    if (!t) return f;
    const nf = { ...f, universe: at.u, address: at.a };
    at = patchOf(nf, t).end;
    return nf;
  });
}

/** Lights that share channels: "Strip 2 and Par 1 share 1.4". */
export function overlaps(o: DmxOutput, l: Lighting): string[] {
  const owner = new Map<string, string>();
  const found: string[] = [];
  const seen = new Set<string>();
  for (const f of o.fixtures) {
    const t = typeOf(l, f.type);
    if (!t || f.on === false) continue;
    const p = patchOf(f, t);
    const per = pixelChannels(t);
    const mark = (s: Slot, n: number) => {
      for (let k = 0; k < n; k++) {
        const key = `${s.u}.${s.a + k}`;
        const other = owner.get(key);
        if (other && other !== f.name) {
          const pair = `${other} and ${f.name}`;
          if (!seen.has(pair)) {
            seen.add(pair);
            found.push(`${pair} share ${key}`);
          }
        } else owner.set(key, f.name);
      }
    };
    p.head.forEach((s) => mark(s, 1));
    p.pixels.forEach((s) => mark(s, per));
    p.tail.forEach((s) => mark(s, 1));
  }
  return found;
}

/** Universes an output uses, in order. */
export function universesOf(o: DmxOutput, l: Lighting): number[] {
  const set = new Set<number>();
  for (const f of o.fixtures) {
    const t = typeOf(l, f.type);
    if (!t || f.on === false) continue;
    const p = patchOf(f, t);
    for (const s of [...p.head, ...p.pixels, ...p.tail]) set.add(s.u);
  }
  return [...set].sort((a, b) => a - b);
}

// ---------------------------------------------------------------- sampling

/**
 * Where each pixel of a light takes its colour: the centre of its cell on the picture (0–1), in
 * wire order, and the size of the area around it that is averaged. `aspect` (picture width ÷
 * height) keeps turned lights their shape.
 */
export function samplePoints(f: DmxFixture, t: FixtureType, aspect = 1): { points: [number, number][]; cell: [number, number] } {
  const cols = Math.max(1, Math.round(t.cols)), rows = Math.max(1, Math.round(t.rows));
  const [x, y, w, h] = f.rect;
  const cx = x + w / 2, cy = y + h / 2;
  const rad = ((f.rotation || 0) * Math.PI) / 180;
  const cos = Math.cos(rad), sin = Math.sin(rad);
  const k = aspect > 0 ? aspect : 1;
  // Turned in picture-pixel proportions (x times the aspect), then back to 0–1.
  const points = wireOrder(t).map(([c, r]): [number, number] => {
    const lx = ((c + 0.5) / cols - 0.5) * w * k, ly = ((r + 0.5) / rows - 0.5) * h;
    return [cx + (lx * cos - ly * sin) / k, cy + lx * sin + ly * cos];
  });
  const cw = (w / cols) * k, ch = h / rows;
  return { points, cell: [(Math.abs(cw * cos) + Math.abs(ch * sin)) / k, Math.abs(cw * sin) + Math.abs(ch * cos)] };
}

/** A picture read back: RGBA bytes, top row first. */
export interface Picture {
  w: number;
  h: number;
  data: Uint8Array | Uint8ClampedArray;
}

/** Average colour (0–1) of the area around (x, y) of size (cw, ch), all in picture units 0–1. */
export function sampleArea(pic: Picture, x: number, y: number, cw: number, ch: number, out: [number, number, number]): void {
  const pw = Math.max(1, Math.abs(cw) * pic.w), ph = Math.max(1, Math.abs(ch) * pic.h);
  const nx = Math.min(4, Math.max(1, Math.round(pw / 2))), ny = Math.min(4, Math.max(1, Math.round(ph / 2)));
  let r = 0, g = 0, b = 0, n = 0;
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const sx = x * pic.w + ((i + 0.5) / nx - 0.5) * pw, sy = y * pic.h + ((j + 0.5) / ny - 0.5) * ph;
      const px = Math.floor(sx), py = Math.floor(sy);
      if (px < 0 || py < 0 || px >= pic.w || py >= pic.h) {
        n++;
        continue; // outside the picture: black
      }
      const k = (py * pic.w + px) * 4;
      r += pic.data[k];
      g += pic.data[k + 1];
      b += pic.data[k + 2];
      n++;
    }
  }
  out[0] = r / (n * 255);
  out[1] = g / (n * 255);
  out[2] = b / (n * 255);
}

/** Channel levels (0–1) of a pixel of colour (r, g, b), in the order of `color`. */
export function colorLevels(r: number, g: number, b: number, color: string, out: number[]): number[] {
  out.length = 0;
  const hasW = color.includes('w') && /[rgb]/.test(color);
  const hasA = color.includes('a') && /[rgb]/.test(color);
  let w = 0, a = 0;
  if (hasW) {
    w = Math.min(r, g, b);
    r -= w;
    g -= w;
    b -= w;
  }
  if (hasA) {
    // Amber is red and some green: take it where both are present.
    a = Math.min(r, g * 2);
    r -= a;
    g -= a / 2;
  }
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b + w + a * 0.75;
  for (const ch of color) {
    switch (ch) {
      case 'r': out.push(r); break;
      case 'g': out.push(g); break;
      case 'b': out.push(b); break;
      case 'w': out.push(hasW ? w : Math.min(1, lum)); break;
      case 'a': out.push(hasA ? a : 0); break;
      case 'i': out.push(Math.min(1, lum)); break;
      case 'c': out.push(1 - r - w); break;
      case 'm': out.push(1 - g - w); break;
      case 'y': out.push(1 - b - w); break;
      default: out.push(0);
    }
  }
  for (let i = 0; i < out.length; i++) out[i] = Math.min(1, Math.max(0, out[i]));
  return out;
}

/** The channel bytes of every universe for one frame of a picture. */
export function renderOutput(o: DmxOutput, l: Lighting, pic: Picture | null, universes: Map<number, Uint8Array>, aspect = 1): void {
  for (const buf of universes.values()) buf.fill(0);
  const uni = (u: number) => {
    let b = universes.get(u);
    if (!b) universes.set(u, (b = new Uint8Array(512)));
    return b;
  };
  const rgb: [number, number, number] = [0, 0, 0];
  const levels: number[] = [];
  const gamma = o.gamma > 0 ? o.gamma : 1;
  const level = (v: number) => (gamma === 1 ? v : Math.pow(v, gamma));
  for (const f of o.fixtures) {
    if (f.on === false) continue;
    const t = typeOf(l, f.type);
    if (!t) continue;
    const p = patchOf(f, t);
    const bright = Math.min(1, Math.max(0, (f.dimmer ?? 1) * (o.master ?? 1)));
    const hasDimmer = [...(t.head ?? []), ...(t.tail ?? [])].some((c) => c.role === 'dimmer');
    const scale = hasDimmer ? 1 : bright;
    const extra = (c: FixtureChannel, s: Slot) => {
      if (s.a > 512) return;
      uni(s.u)[s.a - 1] = c.role === 'dimmer' ? Math.round(255 * bright) : Math.max(0, Math.min(255, Math.round(c.value)));
    };
    (t.head ?? []).forEach((c, i) => extra(c, p.head[i]));
    (t.tail ?? []).forEach((c, i) => extra(c, p.tail[i]));
    const { points, cell } = samplePoints(f, t, aspect);
    for (let i = 0; i < points.length; i++) {
      if (pic) sampleArea(pic, points[i][0], points[i][1], cell[0], cell[1], rgb);
      else rgb[0] = rgb[1] = rgb[2] = 0;
      colorLevels(rgb[0] * scale, rgb[1] * scale, rgb[2] * scale, t.color, levels);
      const s = p.pixels[i];
      const buf = uni(s.u);
      let a = s.a - 1;
      for (const v of levels) {
        if (t.fine) {
          const x = Math.round(level(v) * 65535);
          if (a < 512) buf[a] = x >> 8;
          if (a + 1 < 512) buf[a + 1] = x & 255;
          a += 2;
        } else {
          if (a < 512) buf[a] = Math.round(level(v) * 255);
          a += 1;
        }
      }
    }
  }
}

/** Colour of each pixel of a light (for drawing it in the Studio), as CSS colours in wire order. */
export function pixelColors(f: DmxFixture, t: FixtureType, pic: Picture | null, aspect = 1): string[] {
  const { points, cell } = samplePoints(f, t, aspect);
  const rgb: [number, number, number] = [0, 0, 0];
  return points.map(([x, y]) => {
    if (!pic) return '#000';
    sampleArea(pic, x, y, cell[0], cell[1], rgb);
    return `rgb(${Math.round(rgb[0] * 255)},${Math.round(rgb[1] * 255)},${Math.round(rgb[2] * 255)})`;
  });
}

/** How big a picture to read back for an output's lights: about two samples per pixel. */
export function readbackSize(o: DmxOutput, l: Lighting, aspect: number): [number, number] {
  let need = 64;
  for (const f of o.fixtures) {
    const t = typeOf(l, f.type);
    if (!t || f.on === false) continue;
    const w = Math.max(0.001, Math.abs(f.rect[2])), h = Math.max(0.001, Math.abs(f.rect[3]));
    need = Math.max(need, (t.cols / w) * 2, ((t.rows / h) * 2) * (aspect || 1));
  }
  const w = Math.min(1024, Math.ceil(need));
  return [w, Math.max(1, Math.min(1024, Math.round(w / (aspect || 1))))];
}

// ---------------------------------------------------------------- frames to the core

/** "OXDM", output id, then each universe: number (u16) and its 512 channels. */
export function encodeDmx(id: string, universes: Map<number, Uint8Array>): ArrayBuffer {
  const idBytes = new TextEncoder().encode(id).slice(0, 255);
  const n = universes.size;
  const buf = new ArrayBuffer(4 + 1 + idBytes.length + 2 + n * 514);
  const v = new DataView(buf);
  const b = new Uint8Array(buf);
  b.set([0x4f, 0x58, 0x44, 0x4d], 0); // OXDM
  b[4] = idBytes.length;
  b.set(idBytes, 5);
  let at = 5 + idBytes.length;
  v.setUint16(at, n, true);
  at += 2;
  for (const [u, data] of [...universes.entries()].sort((a, c) => a[0] - c[0])) {
    v.setUint16(at, u, true);
    b.set(data.subarray(0, 512), at + 2);
    at += 514;
  }
  return buf;
}

/** The engine source of an output's picture. */
export function liveSourceOf(src: DmxOutput['source']): LiveSource {
  switch (src.type) {
    case 'composition': return { comp: src.comp };
    case 'screen': return { screen: src.screen };
    case 'output': return { output: src.output };
    default: return { network: src.network };
  }
}

/** Width ÷ height of an output's picture. */
export function sourceAspect(d: Exhibit, src: DmxOutput['source']): number {
  let wh: [number, number] | undefined;
  if (src.type === 'composition') {
    const c = d.compositions?.find((x) => x.id === src.comp);
    if (c) wh = [c.width, c.height];
  } else if (src.type === 'screen') {
    const sc = d.screens.find((x) => x.id === src.screen);
    if (sc) wh = [sc.width, sc.height];
  } else if (src.type === 'output') {
    const o = d.installation.outputs.find((x) => x.id === src.output);
    if (o) wh = [o.resolution[0], o.resolution[1]];
  } else {
    const n = d.networks?.find((x) => x.id === src.network);
    if (n) wh = [n.resolution[0], n.resolution[1]];
  }
  return wh && wh[0] > 0 && wh[1] > 0 ? wh[0] / wh[1] : 16 / 9;
}

export function newFixtureType(base: Omit<FixtureType, 'id'>, id: string): FixtureType {
  return { ...structuredClone(base), id };
}
