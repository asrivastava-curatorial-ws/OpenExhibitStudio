// A sky that runs: the clock (now, set, faster, backwards), where the view looks (drag, zoom, move to and follow
// an object), picking and searching for stars, planets, constellations and deep-sky objects, what is known about
// the one chosen, a show's steps one after another (time, place, view, what is shown, captions, sounds), a dome
// master view, labels, and visitors' buttons.

import type * as THREE from 'three';
import type { Id, Sky, SkyLook, SkyPlace, SkyStep, SkyView } from '../../shared/model';
import { loadSkyData, eqVec, type SkyData } from './data';
import { BODIES, bodyByName, constellationAt, moonPhase, ofDate, riseSet, rotate, skyNow, type BodyId, type BodyState, type SkyNow } from './astro';
import { MAX_FOV, azAlt, project, refract, unproject, viewFrame, type SkyProjection, type V3, type ViewFrame } from './proj';
import { SkyRenderer, pxPerRadian, type SkyFrame, type SkySel } from './render';

const DEG = Math.PI / 180;

export function defaultLook(): SkyLook {
  return {
    stars: true, starScale: 1, starBright: 1, magLimit: 0, twinkle: 0.3, starNames: true, constellationLines: true, constellationNames: true,
    constellationBounds: false, planets: true, planetNames: true, dsos: true, dsoNames: false, milkyWay: 1, atmosphere: true, ground: true,
    cardinal: true, gridAzimuthal: false, gridEquatorial: false, ecliptic: false, equator: false, meridian: false, horizonLine: false,
    lightPollution: 3, refraction: true, nightMode: false, labelScale: 1, lineWidth: 1,
  };
}

/** Places to choose from (the first is the default). */
export const PLACES: SkyPlace[] = [
  { name: 'Bengaluru, India', lat: 12.9716, lon: 77.5946, elevation: 920, utcOffset: 5.5 },
  { name: 'New Delhi, India', lat: 28.6139, lon: 77.209, elevation: 216, utcOffset: 5.5 },
  { name: 'Mumbai, India', lat: 19.076, lon: 72.8777, elevation: 14, utcOffset: 5.5 },
  { name: 'Kolkata, India', lat: 22.5726, lon: 88.3639, elevation: 9, utcOffset: 5.5 },
  { name: 'Chennai, India', lat: 13.0827, lon: 80.2707, elevation: 6, utcOffset: 5.5 },
  { name: 'Guwahati, India', lat: 26.1445, lon: 91.7362, elevation: 55, utcOffset: 5.5 },
  { name: 'Hanle, Ladakh, India', lat: 32.7794, lon: 78.9642, elevation: 4500, utcOffset: 5.5 },
  { name: 'London, UK', lat: 51.5074, lon: -0.1278, elevation: 11, utcOffset: 0 },
  { name: 'Paris, France', lat: 48.8566, lon: 2.3522, elevation: 35, utcOffset: 1 },
  { name: 'Cairo, Egypt', lat: 30.0444, lon: 31.2357, elevation: 23, utcOffset: 2 },
  { name: 'Nairobi, Kenya', lat: -1.2921, lon: 36.8219, elevation: 1795, utcOffset: 3 },
  { name: 'Singapore', lat: 1.3521, lon: 103.8198, elevation: 15, utcOffset: 8 },
  { name: 'Tokyo, Japan', lat: 35.6762, lon: 139.6503, elevation: 40, utcOffset: 9 },
  { name: 'Sydney, Australia', lat: -33.8688, lon: 151.2093, elevation: 58, utcOffset: 10 },
  { name: 'Cape Town, South Africa', lat: -33.9249, lon: 18.4241, elevation: 25, utcOffset: 2 },
  { name: 'New York, USA', lat: 40.7128, lon: -74.006, elevation: 10, utcOffset: -5 },
  { name: 'Mauna Kea, Hawaii', lat: 19.8207, lon: -155.4681, elevation: 4205, utcOffset: -10 },
  { name: 'Atacama, Chile', lat: -24.6272, lon: -70.4044, elevation: 2635, utcOffset: -4 },
  { name: 'Quito, Ecuador (equator)', lat: -0.1807, lon: -78.4678, elevation: 2850, utcOffset: -5 },
  { name: 'Reykjavík, Iceland', lat: 64.1466, lon: -21.9426, elevation: 0, utcOffset: 0 },
  { name: 'North Pole', lat: 89.999, lon: 0, elevation: 0, utcOffset: 0 },
  { name: 'South Pole', lat: -89.999, lon: 0, elevation: 2835, utcOffset: 12 },
];

export function defaultSky(name: string, id: Id): Sky {
  return {
    id, name, place: { ...PLACES[0] }, time: { mode: 'now', date: new Date().toISOString(), rate: 1 }, view: { az: 180, alt: 35, fov: 90 },
    projection: 'stereographic', dome: { on: false, fov: 180, tilt: 0, front: 180 }, look: defaultLook(), steps: [], show: { autoplay: false, loop: true },
    kiosk: { interactive: true, info: true, buttons: false, resetAfter: 180 },
  };
}

export interface SkyHost {
  /** A picture (landscape) by asset id, when loaded. */
  image?(asset: Id): HTMLImageElement | null;
  /** Plays a sound asset (show steps). */
  play?(asset: Id): void;
}

export interface SkyPlayerOptions {
  /** Drag, zoom and tap (exhibits: from the sky's kiosk settings). */
  interactive?: boolean;
  /** Information about what is tapped. */
  info?: boolean;
  /** Visitors' buttons. */
  buttons?: boolean;
  /** Run the show at the start (when the sky says so). */
  autoplay?: boolean;
}

/** Something to look at, found by name. */
export interface SkyTarget {
  sel: SkySel;
  name: string;
}

type Region = { x: number; y: number; w: number; h: number; act: string };

export class SkyPlayer {
  sky: Sky;
  data: SkyData | null = null;
  private rend: SkyRenderer | null = null;
  private failed = false;
  /** Simulated time (ms since 1970) and how fast it runs (1 real time). */
  dateMs = Date.now();
  rate = 1;
  view: SkyView;
  look: SkyLook;
  place: SkyPlace;
  sel: SkySel | null = null;
  follow = false;
  caption = '';
  now: SkyNow | null = null;
  /** The show: which step, when it started (real ms) and whether it runs on by itself. */
  show: { index: number; t0: number; playing: boolean } | null = null;
  private anim: { from: SkyView; to: SkyView; t0: number; dur: number } | null = null;
  private timeAnim: { from: number; to: number; t0: number; dur: number } | null = null;
  private lastReal = -1;
  private lastInput = this.ms();
  private drag: { x: number; y: number; moved: boolean; t: number } | null = null;
  private pinch: { d0: number; fov0: number } | null = null;
  private pointers = new Map<number, [number, number]>();
  private regions: Region[] = [];
  private size = { w: 1, h: 1 };
  private frameCache: ViewFrame | null = null;
  private landImg: HTMLImageElement | null = null;
  /** A clock of its own (milliseconds; exports step it), instead of the real one. */
  clockMs: number | null = null;

  private ms(): number {
    return this.clockMs ?? performance.now();
  }

  constructor(sky: Sky, readonly host: SkyHost = {}, readonly opts: SkyPlayerOptions = {}) {
    this.sky = sky;
    this.view = { ...sky.view };
    this.look = { ...defaultLook(), ...sky.look };
    this.place = { ...sky.place };
    this.resetClock();
    loadSkyData().then((d) => {
      this.data = d;
    }).catch(() => (this.failed = true));
    if (opts.autoplay && sky.show.autoplay && sky.steps.length) this.play(0);
  }

  private resetClock() {
    this.dateMs = this.sky.time.mode === 'set' && Date.parse(this.sky.time.date) ? Date.parse(this.sky.time.date) : Date.now();
    this.rate = this.sky.time.rate ?? 1;
  }

  /** The sky changed (edited): its settings take over, the clock and view stay. */
  setSky(sky: Sky, clock = false) {
    const prev = this.sky;
    this.sky = sky;
    if (!this.show) {
      this.look = { ...defaultLook(), ...sky.look };
      this.place = { ...sky.place };
    }
    if (clock || sky.time.mode !== prev.time.mode || sky.time.date !== prev.time.date) this.resetClock();
    else if (sky.time.rate !== prev.time.rate) this.rate = sky.time.rate;
    if (JSON.stringify(sky.view) !== JSON.stringify(prev.view)) this.view = { ...sky.view };
  }

  get date(): Date {
    return new Date(this.dateMs);
  }

  get projection(): SkyProjection {
    return this.sky.dome.on ? 'fisheye' : (this.sky.projection as SkyProjection);
  }

  /** The view frame for a w × h picture. */
  frame(w: number, h: number): ViewFrame {
    const d = this.sky.dome;
    if (d.on) return viewFrame(d.front + this.view.az - this.sky.view.az, 90 - d.tilt, d.fov, w / h, 'fisheye');
    return viewFrame(this.view.az, this.view.alt, this.view.fov, w / h, this.projection);
  }

  // ---------------------------------------------------------------- time and motion

  update(real = this.ms()) {
    const dt = this.lastReal < 0 ? 0 : Math.min(1, (real - this.lastReal) / 1000);
    this.lastReal = real;
    if (this.timeAnim) {
      const p = Math.min(1, (real - this.timeAnim.t0) / this.timeAnim.dur);
      const e = p * p * (3 - 2 * p);
      this.dateMs = this.timeAnim.from + (this.timeAnim.to - this.timeAnim.from) * e;
      if (p >= 1) this.timeAnim = null;
    } else this.dateMs += dt * 1000 * this.rate;
    this.now = skyNow(this.date, this.place);
    if (this.anim) {
      const p = Math.min(1, (real - this.anim.t0) / this.anim.dur);
      const e = p * p * (3 - 2 * p);
      const f = this.anim.from;
      let to = this.anim.to;
      // Following something that moves: aim at where it is now.
      if (this.follow && this.sel) {
        const d = this.dirOf(this.sel);
        if (d) {
          const [az, alt] = azAlt(this.look.refraction ? refract(d) : d);
          to = { az, alt, fov: to.fov };
        }
      }
      const daz = ((((to.az - f.az) % 360) + 540) % 360) - 180;
      this.view = { az: (f.az + daz * e + 360) % 360, alt: f.alt + (to.alt - f.alt) * e, fov: f.fov * Math.pow(to.fov / f.fov, e) };
      if (p >= 1) this.anim = null;
    } else if (this.follow && this.sel && !this.drag) {
      const d = this.dirOf(this.sel);
      if (d) {
        const [az, alt] = azAlt(this.look.refraction ? refract(d) : d);
        this.view = { ...this.view, az, alt };
      }
    }
    // The show.
    const s = this.show;
    if (s?.playing) {
      const step = this.sky.steps[s.index];
      if (step && step.duration > 0 && (real - s.t0) / 1000 >= step.duration) this.next();
    }
  }

  /** Moves the view to look at a direction (or a view) over `secs`. */
  lookAt(to: SkyView, secs = 1.2) {
    this.anim = { from: { ...this.view }, to: { ...to, fov: Math.max(0.5, Math.min(MAX_FOV[this.projection], to.fov)) }, t0: this.ms(), dur: Math.max(1, secs * 1000) };
  }

  /** Centres on the chosen object and follows it. */
  centre(fov?: number) {
    if (!this.sel) return;
    const d = this.dirOf(this.sel);
    if (!d) return;
    const [az, alt] = azAlt(this.look.refraction ? refract(d) : d);
    this.follow = true;
    this.lookAt({ az, alt, fov: fov ?? this.view.fov });
  }

  /** Where a chosen thing is (horizontal frame, true). */
  dirOf(sel: SkySel): V3 | null {
    if (!this.now) this.now = skyNow(this.date, this.place);
    const now = this.now;
    switch (sel.kind) {
      case 'body':
        return now.bodies.find((b) => b.id === sel.id)?.hor ?? null;
      case 'star': {
        if (!this.data) return null;
        const s = this.data.stars;
        return rotate(now.rot, [s.xyz[sel.index * 3], s.xyz[sel.index * 3 + 1], s.xyz[sel.index * 3 + 2]]);
      }
      case 'dso': {
        const o = this.data?.dsos.find((x) => x.id === sel.id);
        return o ? rotate(now.rot, eqVec(o.ra, o.dec)) : null;
      }
      case 'constellation': {
        const c = this.data?.constellations.find((x) => x.id === sel.id);
        return c ? rotate(now.rot, eqVec(c.label[0], c.label[1])) : null;
      }
    }
  }

  // ---------------------------------------------------------------- finding things

  /** Something by its name: a planet, the Sun or Moon, a star (proper name, Bayer or Flamsteed, HIP-less), a
   *  constellation (name or three-letter id), a Messier number or deep-sky name. */
  find(q: string): SkyTarget | null {
    const n = q.trim().toLowerCase().replace(/\s+/g, ' ');
    if (!n) return null;
    const body = bodyByName(n);
    if (body) return { sel: { kind: 'body', id: body }, name: body };
    const d = this.data;
    if (!d) return null;
    for (const [i, [proper, desig]] of d.names) {
      if (proper.toLowerCase() === n || desig.toLowerCase() === n || greekName(desig).toLowerCase() === n) return { sel: { kind: 'star', index: i }, name: proper || desig };
    }
    const c = d.constellations.find((x) => x.name.toLowerCase() === n || x.id.toLowerCase() === n || x.en.toLowerCase() === n);
    if (c) return { sel: { kind: 'constellation', id: c.id }, name: c.name };
    const m = n.replace(/^messier\s*/, 'm').replace(/^m\s+/, 'm');
    const o = d.dsos.find((x) => x.id.toLowerCase().replace(/\s+/g, '') === m.replace(/\s+/g, '') || x.name.toLowerCase() === n || x.desig.toLowerCase().replace(/\s+/g, '') === n.replace(/\s+/g, ''));
    if (o) return { sel: { kind: 'dso', id: o.id }, name: o.name ? `${o.id} ${o.name}` : o.id };
    // A beginning of a name.
    for (const [i, [proper]] of d.names) if (proper && proper.toLowerCase().startsWith(n)) return { sel: { kind: 'star', index: i }, name: proper };
    const o2 = d.dsos.find((x) => x.name.toLowerCase().startsWith(n));
    if (o2) return { sel: { kind: 'dso', id: o2.id }, name: `${o2.id} ${o2.name}` };
    return null;
  }

  /** Names to suggest while typing. */
  suggest(q: string, max = 8): string[] {
    const n = q.trim().toLowerCase();
    if (!n || !this.data) return [];
    const out: string[] = [];
    for (const b of BODIES) if (b.toLowerCase().startsWith(n)) out.push(b);
    for (const c of this.data.constellations) if (c.name.toLowerCase().startsWith(n)) out.push(c.name);
    for (const [, [proper]] of this.data.names) if (proper && proper.toLowerCase().startsWith(n)) out.push(proper);
    for (const o of this.data.dsos) {
      if (o.id.toLowerCase().startsWith(n)) out.push(o.name ? `${o.id} ${o.name}` : o.id);
      else if (o.name.toLowerCase().startsWith(n)) out.push(o.name);
    }
    return [...new Set(out)].slice(0, max);
  }

  /** Goes to something by name (selects it, moves there, follows it). */
  goto(q: string, fov?: number, secs = 1.5): boolean {
    const t = this.find(q);
    if (!t) return false;
    this.sel = t.sel;
    const d = this.dirOf(t.sel);
    if (!d) return false;
    const [az, alt] = azAlt(this.look.refraction ? refract(d) : d);
    this.follow = t.sel.kind !== 'constellation';
    let f = fov ?? this.view.fov;
    if (fov === undefined && t.sel.kind === 'constellation') f = Math.max(this.view.fov, 50);
    this.lookAt({ az, alt, fov: f }, secs);
    return true;
  }

  /** What is under a point of the last picture (pixels), the closest bright thing. */
  pick(x: number, y: number): SkySel | null {
    const { w, h } = this.size;
    const v = this.frameCache;
    if (!v || !this.now) return null;
    const u = h / 1080;
    const R = 16 * u;
    const at = (d: V3): [number, number] | null => {
      const p = project(v, this.look.refraction ? refract(d) : d);
      return p ? [(p[0] + 1) * 0.5 * w, (1 - p[1]) * 0.5 * h] : null;
    };
    let best: { sel: SkySel; score: number } | null = null;
    const pxr = pxPerRadian(v, h);
    for (const b of this.now.bodies) {
      if (b.id !== 'Sun' && b.id !== 'Moon' && !this.look.planets) continue;
      const p = at(b.hor);
      if (!p) continue;
      const dist = Math.hypot(p[0] - x, p[1] - y);
      const r = Math.max(R, (b.size * DEG * pxr) / 2);
      if (dist < r && (!best || dist - 100 < best.score)) best = { sel: { kind: 'body', id: b.id }, score: dist - 100 };
    }
    if (best) return best.sel;
    if (this.look.dsos && this.data) {
      for (const o of this.data.dsos) {
        const p = at(rotate(this.now.rot, eqVec(o.ra, o.dec)));
        if (!p) continue;
        const dist = Math.hypot(p[0] - x, p[1] - y);
        if (dist < R && (!best || dist < best.score)) best = { sel: { kind: 'dso', id: o.id }, score: dist };
      }
    }
    if (this.look.stars && this.data) {
      const lim = SkyRenderer.magLimit(this.frameIn(0));
      const s = this.data.stars;
      for (let i = 0; i < s.count; i++) {
        if (s.mag[i] > lim) break;
        const p = at(rotate(this.now.rot, [s.xyz[i * 3], s.xyz[i * 3 + 1], s.xyz[i * 3 + 2]]));
        if (!p) continue;
        const dist = Math.hypot(p[0] - x, p[1] - y);
        // Brighter stars win ties.
        const score = dist + s.mag[i] * 2;
        if (dist < R && (!best || score < best.score)) best = { sel: { kind: 'star', index: i }, score };
      }
    }
    return best?.sel ?? null;
  }

  /** What is known about the chosen thing, a line each (the first is its name). */
  info(sel = this.sel): string[] {
    if (!sel || !this.now) return [];
    const d = this.dirOf(sel);
    const lines: string[] = [];
    const pos = (ra: number, dec: number) => {
      const [rd, dd] = ofDate(ra, dec, this.date);
      lines.push(`RA/Dec (J2000): ${hms(ra)} / ${dms(dec)}`, `RA/Dec (of date): ${hms(rd)} / ${dms(dd)}`);
      lines.push(`In ${constellationAt(ra, dec).name}`);
    };
    const horiz = () => {
      if (!d) return;
      const [az, alt] = azAlt(this.look.refraction ? refract(d) : d);
      lines.push(`Az/Alt: ${dms(az, false)} / ${dms(alt)}`);
    };
    const rs = (t: BodyId | { ra: number; dec: number }) => {
      try {
        const r = riseSet(t, this.place, new Date(this.dateMs - 12 * 3600e3));
        if (r.always) lines.push(r.always === 'up' ? 'Never sets today' : 'Does not rise today');
        else lines.push(`Rises ${this.clock(r.rise)}, highest ${this.clock(r.transit)}, sets ${this.clock(r.set)}`);
      } catch {
        // (near the poles there may be none)
      }
    };
    switch (sel.kind) {
      case 'body': {
        const b = this.now.bodies.find((x) => x.id === sel.id) as BodyState;
        lines.push(b.id, b.id === 'Sun' ? 'Star' : b.id === 'Moon' ? `Moon: ${moonPhase(this.date).name}` : b.id === 'Pluto' ? 'Dwarf planet' : 'Planet');
        lines.push(`Magnitude ${b.mag.toFixed(2)}`);
        if (b.id === 'Moon') lines.push(`Distance ${Math.round(b.dist * 149597870.7).toLocaleString('en')} km`);
        else lines.push(`Distance ${b.dist.toFixed(b.dist < 2 ? 4 : 3)} AU (light takes ${lightTime(b.dist)})`);
        lines.push(`Size ${b.size >= 1 / 60 ? `${(b.size * 60).toFixed(1)}′` : `${(b.size * 3600).toFixed(1)}″`}`);
        if (b.id !== 'Sun') lines.push(`Lit ${Math.round(b.lit * 100)} %, phase angle ${b.phase.toFixed(1)}°`);
        pos(b.ra, b.dec);
        horiz();
        rs(b.id);
        break;
      }
      case 'star': {
        const s = this.data!.stars;
        const nm = this.data!.names.get(sel.index);
        lines.push(nm?.[0] || (nm?.[1] ? greekName(nm[1]) : 'Star'), nm?.[0] && nm[1] ? `Star, ${greekName(nm[1])}` : 'Star');
        lines.push(`Magnitude ${s.mag[sel.index].toFixed(2)}, colour (B−V) ${s.bv[sel.index].toFixed(2)}`);
        pos(s.ra[sel.index], s.dec[sel.index]);
        horiz();
        rs({ ra: s.ra[sel.index], dec: s.dec[sel.index] });
        break;
      }
      case 'dso': {
        const o = this.data!.dsos.find((x) => x.id === sel.id)!;
        lines.push(o.name ? `${o.id} — ${o.name}` : o.id, `${DSO_TYPES[o.type] ?? 'Deep-sky object'}${o.desig && o.desig !== o.id ? `, ${o.desig}` : ''}`);
        if (o.mag !== null) lines.push(`Magnitude ${o.mag.toFixed(1)}`);
        if (o.dim.length) lines.push(`Size ${o.dim.map((x) => `${x}′`).join(' × ')}`);
        pos(o.ra, o.dec);
        horiz();
        rs({ ra: o.ra, dec: o.dec });
        break;
      }
      case 'constellation': {
        const c = this.data!.constellations.find((x) => x.id === sel.id)!;
        lines.push(c.name, `Constellation (${c.en}); stars are named “… ${c.genitive}”`);
        horiz();
        break;
      }
    }
    return lines;
  }

  /** A time at the place, as HH:MM. */
  clock(d: Date | null): string {
    if (!d) return '—';
    const t = new Date(d.getTime() + this.place.utcOffset * 3600e3);
    return `${String(t.getUTCHours()).padStart(2, '0')}:${String(t.getUTCMinutes()).padStart(2, '0')}`;
  }

  /** The date and time at the place. */
  localText(): string {
    const t = new Date(this.dateMs + this.place.utcOffset * 3600e3);
    const off = this.place.utcOffset;
    const oh = Math.trunc(Math.abs(off)), om = Math.round((Math.abs(off) - oh) * 60);
    return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}-${String(t.getUTCDate()).padStart(2, '0')} ${String(t.getUTCHours()).padStart(2, '0')}:${String(t.getUTCMinutes()).padStart(2, '0')}:${String(t.getUTCSeconds()).padStart(2, '0')} UTC${off < 0 ? '−' : '+'}${oh}${om ? `:${String(om).padStart(2, '0')}` : ''}`;
  }

  // ---------------------------------------------------------------- the show

  play(index = 0) {
    if (!this.sky.steps.length) return;
    this.show = { index: -1, t0: 0, playing: true };
    // Settings build up from the first step.
    this.look = { ...defaultLook(), ...this.sky.look };
    this.place = { ...this.sky.place };
    for (let i = 0; i < index; i++) this.applyStep(this.sky.steps[i], true);
    this.goStep(index);
  }

  stop() {
    this.show = null;
    this.caption = '';
    this.look = { ...defaultLook(), ...this.sky.look };
    this.place = { ...this.sky.place };
  }

  /** The next step (a tap, GO or the step's time running out). */
  next() {
    const s = this.show;
    if (!s) return this.play(0);
    if (s.index + 1 >= this.sky.steps.length) {
      if (this.sky.show.loop) this.play(0);
      else s.playing = false;
      return;
    }
    this.goStep(s.index + 1);
  }

  prev() {
    const s = this.show;
    if (!s || s.index <= 0) return this.play(0);
    this.play(s.index - 1);
  }

  private goStep(i: number) {
    const step = this.sky.steps[i];
    if (!step || !this.show) return;
    this.show.index = i;
    this.show.t0 = this.ms();
    this.applyStep(step, false);
  }

  private applyStep(step: SkyStep, quiet: boolean) {
    if (step.place) this.place = { ...step.place };
    if (step.look) this.look = { ...this.look, ...step.look };
    if (step.rate !== undefined) this.rate = step.rate;
    const secs = quiet ? 0 : Math.max(0, step.move);
    const to = step.date && Date.parse(step.date) ? Date.parse(step.date) : step.advance ? this.dateMs + step.advance * 3600e3 : null;
    if (to !== null) {
      if (secs > 0 && Math.abs(to - this.dateMs) < 3 * 86400e3) this.timeAnim = { from: this.dateMs, to, t0: this.ms(), dur: secs * 1000 };
      else this.dateMs = to;
    }
    if (quiet) return;
    this.caption = step.caption ?? '';
    if (step.target) {
      this.now = skyNow(this.date, this.place);
      if (!this.goto(step.target, step.view?.fov, secs || 0.01)) this.follow = false;
    } else if (step.view) {
      this.follow = false;
      this.sel = null;
      this.lookAt(step.view, secs || 0.01);
    }
    if (step.sound) this.host.play?.(step.sound);
  }

  // ---------------------------------------------------------------- input

  pointer(type: 'down' | 'move' | 'up' | 'cancel', x: number, y: number, id = 0) {
    this.lastInput = this.ms();
    const interactive = this.opts.interactive !== false;
    if (type === 'down') {
      this.pointers.set(id, [x, y]);
      if (this.pointers.size === 2 && interactive) {
        const [a, b] = [...this.pointers.values()];
        this.pinch = { d0: Math.hypot(a[0] - b[0], a[1] - b[1]) || 1, fov0: this.view.fov };
        this.drag = null;
        return;
      }
      this.drag = { x, y, moved: false, t: this.ms() };
      return;
    }
    if (type === 'move') {
      if (this.pointers.has(id)) this.pointers.set(id, [x, y]);
      if (this.pinch && this.pointers.size >= 2) {
        const [a, b] = [...this.pointers.values()];
        this.zoomTo(this.pinch.fov0 * (this.pinch.d0 / (Math.hypot(a[0] - b[0], a[1] - b[1]) || 1)));
        return;
      }
      const d = this.drag;
      if (d && interactive) {
        const dx = x - d.x, dy = y - d.y;
        if (Math.abs(dx) + Math.abs(dy) > 4) d.moved = true;
        if (d.moved) {
          const k = this.view.fov / this.size.h;
          this.anim = null;
          this.follow = false;
          this.view = { ...this.view, az: (this.view.az - dx * k + 360) % 360, alt: Math.max(-90, Math.min(90, this.view.alt + dy * k)) };
          d.x = x;
          d.y = y;
        }
      }
      return;
    }
    this.pointers.delete(id);
    if (this.pinch) {
      if (this.pointers.size < 2) this.pinch = null;
      return;
    }
    const d = this.drag;
    this.drag = null;
    if (!d || d.moved || type === 'cancel') return;
    const r = this.regions.find((g) => x >= g.x && x <= g.x + g.w && y >= g.y && y <= g.y + g.h);
    if (r) return void this.button(r.act);
    if (this.show && this.sky.steps[this.show.index]?.duration === 0 && !interactive) return this.next();
    if (!interactive && this.opts.info === false) return;
    this.sel = this.pick(x, y);
    this.follow = false;
  }

  wheel(dy: number) {
    this.lastInput = this.ms();
    if (this.opts.interactive === false) return;
    this.zoomTo(this.view.fov * Math.pow(1.0012, dy));
  }

  zoomTo(fov: number) {
    this.anim = null;
    this.view = { ...this.view, fov: Math.max(0.5, Math.min(MAX_FOV[this.projection], fov)) };
  }

  idle(): number {
    return (this.ms() - this.lastInput) / 1000;
  }

  /** Back to the start (no one is there). */
  reset() {
    this.view = { ...this.sky.view };
    this.look = { ...defaultLook(), ...this.sky.look };
    this.place = { ...this.sky.place };
    this.sel = null;
    this.follow = false;
    this.anim = null;
    this.caption = '';
    this.show = null;
    this.resetClock();
    this.lastInput = this.ms();
    if (this.sky.show.autoplay && this.sky.steps.length) this.play(0);
  }

  /** What a visitors' button does. */
  button(act: string) {
    const l = this.look;
    switch (act) {
      case 'lines': l.constellationLines = !l.constellationLines; break;
      case 'names': l.constellationNames = !l.constellationNames; l.starNames = l.constellationNames; break;
      case 'planets': l.planetNames = !l.planetNames; break;
      case 'ground': l.ground = !l.ground; break;
      case 'atmosphere': l.atmosphere = !l.atmosphere; break;
      case 'slower': this.rate = this.rate > 1 ? this.rate / 10 : this.rate === 1 ? 0 : this.rate === 0 ? -1 : this.rate * 10; break;
      case 'faster': this.rate = this.rate < -1 ? this.rate / 10 : this.rate === -1 ? 0 : this.rate === 0 ? 1 : this.rate * 10; break;
      case 'now': this.dateMs = Date.now(); this.rate = 1; break;
      case 'next': this.next(); break;
    }
  }

  // ---------------------------------------------------------------- drawing

  private frameIn(t: number): SkyFrame {
    const v = this.frameCache ?? this.frame(16, 9);
    return { now: this.now ?? skyNow(this.date, this.place), view: v, look: this.look, t, mask: this.sky.dome.on, landscape: this.landscape() };
  }

  private landscape(): SkyFrame['landscape'] {
    const l = this.sky.landscape;
    if (!l?.asset) return null;
    const img = this.host.image?.(l.asset) ?? null;
    if (img && img !== this.landImg) this.landImg = img;
    return img && img.complete && img.naturalWidth ? { image: img, north: l.north } : null;
  }

  /** Draws the sky and everything over it on a 2D canvas. */
  draw(ctx: CanvasRenderingContext2D, w: number, h: number, renderer: THREE.WebGLRenderer) {
    this.size = { w, h };
    if (!this.now) this.now = skyNow(this.date, this.place);
    const v = this.frame(w, h);
    this.frameCache = v;
    const u = h / 1080;
    this.regions = [];
    if (!this.data) {
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = '#8b949e';
      ctx.font = `${Math.round(22 * u)}px 'Noto Sans', sans-serif`;
      ctx.textAlign = 'center';
      ctx.fillText(this.failed ? 'The star catalogue is missing' : 'Loading the stars…', w / 2, h / 2);
      return;
    }
    this.rend ??= new SkyRenderer(this.data);
    const f = this.frameIn(this.ms() / 1000);
    f.view = v;
    this.rend.render(renderer, Math.max(1, Math.round(w)), Math.max(1, Math.round(h)), f);
    ctx.save();
    ctx.drawImage(renderer.domElement, 0, 0, w, h);
    this.overlay(ctx, w, h, f, u);
    if (this.sky.dome.on && (this.sky.dome.fov ?? 180) <= 360) {
      // Black outside the dome's circle.
      ctx.globalCompositeOperation = 'destination-in';
      ctx.beginPath();
      ctx.arc(w / 2, h / 2, h / 2, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalCompositeOperation = 'destination-over';
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, w, h);
      ctx.globalCompositeOperation = 'source-over';
    }
    if (this.look.nightMode) {
      // Everything in red: brightness into the red channel only.
      ctx.globalCompositeOperation = 'saturation';
      ctx.fillStyle = '#808080';
      ctx.fillRect(0, 0, w, h);
      ctx.globalCompositeOperation = 'multiply';
      ctx.fillStyle = '#ff2000';
      ctx.fillRect(0, 0, w, h);
      ctx.globalCompositeOperation = 'source-over';
    }
    ctx.restore();
    if (this.opts.buttons) this.drawButtons(ctx, w, h, u);
  }

  private overlay(ctx: CanvasRenderingContext2D, w: number, h: number, f: SkyFrame, u: number) {
    const v = f.view, look = f.look, now = f.now, data = this.data!;
    const k = u * (look.labelScale || 1);
    const ground = look.ground;
    const at = (d: V3, refr = look.refraction): [number, number] | null => {
      if (ground && d[2] < -0.004) return null;
      const p = project(v, refr ? refract(d) : d);
      if (!p) return null;
      const x = (p[0] + 1) * 0.5 * w, y = (1 - p[1]) * 0.5 * h;
      return x > -200 && x < w + 200 && y > -200 && y < h + 200 ? [x, y] : null;
    };
    const day = look.atmosphere ? Math.min(1, Math.max(0, (now.sun.alt + 8) / 10)) : 0;
    const fade = 1 - 0.7 * day;
    ctx.textBaseline = 'middle';
    // Constellation names.
    if (look.constellationNames) {
      ctx.font = `${Math.round(15 * k)}px 'Noto Sans', sans-serif`;
      ctx.textAlign = 'center';
      ctx.fillStyle = `rgba(120,150,215,${0.85 * fade})`;
      for (const c of data.constellations) {
        if (v.halfV / DEG > 70 && c.rank > 2) continue;
        const p = at(rotate(now.rot, eqVec(c.label[0], c.label[1])));
        if (p) ctx.fillText(c.name.toUpperCase(), p[0], p[1]);
      }
    }
    const lim = SkyRenderer.magLimit(f);
    // Deep-sky objects.
    if (look.dsos) {
      for (const o of data.dsos) {
        if (o.mag !== null && o.mag > lim + 3) continue;
        const p = at(rotate(now.rot, eqVec(o.ra, o.dec)));
        if (!p) continue;
        const r = Math.max(4 * k, Math.min(60 * k, ((o.dim[0] || 4) / 120) * DEG * pxPerRadian(v, h)));
        ctx.strokeStyle = `rgba(110,190,130,${0.8 * fade})`;
        ctx.lineWidth = 1.2 * k;
        dsoMark(ctx, o.type, p[0], p[1], r);
        if (look.dsoNames || v.halfV / DEG < 15) {
          ctx.fillStyle = `rgba(130,200,145,${0.9 * fade})`;
          ctx.font = `${Math.round(12 * k)}px 'Noto Sans', sans-serif`;
          ctx.textAlign = 'left';
          ctx.fillText(o.name && v.halfV / DEG < 30 ? `${o.id} ${o.name}` : o.id, p[0] + r + 4 * k, p[1]);
        }
      }
    }
    // Star names.
    if (look.starNames && look.stars) {
      ctx.font = `${Math.round(13 * k)}px 'Noto Sans', sans-serif`;
      ctx.textAlign = 'left';
      ctx.fillStyle = `rgba(200,210,230,${0.85 * fade})`;
      const s = data.stars, hor = this.rend!.starHor;
      const nameLim = Math.min(lim - 1.2, 1.6 + Math.max(0, 3.2 * Math.log10(90 / Math.max(1, v.halfV * 2 / DEG))));
      for (const [i, [proper, desig]] of data.names) {
        if (s.mag[i] > nameLim) continue;
        const label = proper || (v.halfV / DEG < 20 ? greekName(desig) : '');
        if (!label) continue;
        const p = at([hor[i * 3], hor[i * 3 + 1], hor[i * 3 + 2]]);
        if (p) ctx.fillText(label, p[0] + 7 * k, p[1] - 6 * k);
      }
    }
    // Planet names.
    if (look.planetNames) {
      ctx.font = `${Math.round(15 * k)}px 'Noto Sans', sans-serif`;
      ctx.textAlign = 'left';
      for (const b of now.bodies) {
        if (b.id !== 'Sun' && b.id !== 'Moon' && !look.planets) continue;
        if (b.mag > lim + 1 && b.id !== 'Moon') continue;
        const p = at(b.hor);
        if (!p) continue;
        const r = Math.max(6 * k, (b.size * DEG * pxPerRadian(v, h)) / 2);
        ctx.fillStyle = `rgba(240,210,140,${0.95})`;
        ctx.fillText(b.id, p[0] + r * 0.75 + 6 * k, p[1] - r * 0.75 - 4 * k);
      }
    }
    // Compass points.
    if (look.cardinal) {
      ctx.font = `700 ${Math.round(24 * k)}px 'Noto Sans', sans-serif`;
      ctx.textAlign = 'center';
      ctx.fillStyle = 'rgba(230,110,80,0.95)';
      for (const [name, az] of [['N', 0], ['E', 90], ['S', 180], ['W', 270]] as [string, number][]) {
        const p = at([Math.cos(az * DEG), -Math.sin(az * DEG), 0.035], false);
        if (p) ctx.fillText(name, p[0], p[1]);
      }
      ctx.font = `600 ${Math.round(15 * k)}px 'Noto Sans', sans-serif`;
      for (const [name, az] of [['NE', 45], ['SE', 135], ['SW', 225], ['NW', 315]] as [string, number][]) {
        const p = at([Math.cos(az * DEG), -Math.sin(az * DEG), 0.03], false);
        if (p) ctx.fillText(name, p[0], p[1]);
      }
    }
    // The chosen object.
    if (this.sel) {
      const d = this.dirOf(this.sel);
      const p = d && project(v, look.refraction ? refract(d) : d);
      if (p) {
        const x = (p[0] + 1) * 0.5 * w, y = (1 - p[1]) * 0.5 * h;
        const body = this.sel.kind === 'body' ? now.bodies.find((b) => b.id === (this.sel as { id: string }).id) : null;
        const r = Math.max(14 * k, body ? (body.size * DEG * pxPerRadian(v, h)) / 2 + 6 * k : 0);
        const spin = (this.ms() / 1000) * 0.6;
        ctx.strokeStyle = 'rgba(255,190,90,0.95)';
        ctx.lineWidth = 2 * k;
        for (let i = 0; i < 4; i++) {
          ctx.beginPath();
          ctx.arc(x, y, r, spin + (i * Math.PI) / 2 + 0.25, spin + (i * Math.PI) / 2 + Math.PI / 2 - 0.25);
          ctx.stroke();
        }
      }
      if (this.opts.info !== false) this.drawInfo(ctx, k);
    }
    // The caption.
    if (this.caption) {
      ctx.font = `600 ${Math.round(30 * k)}px 'Noto Sans', sans-serif`;
      ctx.textAlign = 'center';
      const lines = this.caption.split('\n');
      const lh = 40 * k;
      const y0 = h - (this.opts.buttons ? 150 : 70) * k - (lines.length - 1) * lh;
      for (let i = 0; i < lines.length; i++) {
        ctx.lineWidth = 6 * k;
        ctx.strokeStyle = 'rgba(0,0,0,0.75)';
        ctx.strokeText(lines[i], w / 2, y0 + i * lh);
        ctx.fillStyle = '#f0f6fc';
        ctx.fillText(lines[i], w / 2, y0 + i * lh);
      }
    }
  }

  private drawInfo(ctx: CanvasRenderingContext2D, k: number) {
    const lines = this.info();
    if (!lines.length) return;
    const x = 18 * k, y = 18 * k;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.font = `700 ${Math.round(24 * k)}px 'Noto Sans', sans-serif`;
    const widths = lines.map((l, i) => {
      ctx.font = i === 0 ? `700 ${Math.round(24 * k)}px 'Noto Sans', sans-serif` : `${Math.round(15 * k)}px 'Noto Sans', sans-serif`;
      return ctx.measureText(l).width;
    });
    const bw = Math.max(...widths) + 28 * k, bh = 38 * k + (lines.length - 1) * 21 * k + 14 * k;
    ctx.fillStyle = 'rgba(13,17,23,0.72)';
    ctx.beginPath();
    ctx.roundRect(x - 10 * k, y - 10 * k, bw, bh, 10 * k);
    ctx.fill();
    lines.forEach((l, i) => {
      ctx.font = i === 0 ? `700 ${Math.round(24 * k)}px 'Noto Sans', sans-serif` : `${Math.round(15 * k)}px 'Noto Sans', sans-serif`;
      ctx.fillStyle = i === 0 ? '#ffd28a' : i === 1 ? '#a5c8ff' : '#e6edf3';
      ctx.fillText(l, x, i === 0 ? y : y + 38 * k + (i - 1) * 21 * k - 6 * k);
    });
    ctx.textBaseline = 'middle';
  }

  private drawButtons(ctx: CanvasRenderingContext2D, w: number, h: number, u: number) {
    const l = this.look;
    const items: [string, string, boolean][] = [
      ['lines', 'Lines', l.constellationLines], ['names', 'Names', l.constellationNames], ['planets', 'Planets', l.planetNames],
      ['ground', 'Ground', l.ground], ['atmosphere', 'Daylight', l.atmosphere], ['slower', '◀◀', this.rate < 0], ['now', 'Now', false], ['faster', '▶▶', this.rate > 1],
    ];
    if (this.show) items.push(['next', 'Next ▶', false]);
    const bw = 124 * u, bh = 64 * u, gap = 10 * u;
    const total = items.length * bw + (items.length - 1) * gap;
    let x = (w - total) / 2;
    const y = h - bh - 24 * u;
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `600 ${Math.round(21 * u)}px 'Noto Sans', sans-serif`;
    for (const [act, label, on] of items) {
      ctx.fillStyle = on ? 'rgba(31,111,235,0.85)' : 'rgba(13,17,23,0.72)';
      ctx.strokeStyle = 'rgba(88,166,255,0.9)';
      ctx.lineWidth = 2 * u;
      ctx.beginPath();
      ctx.roundRect(x, y, bw, bh, 12 * u);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#f0f6fc';
      ctx.fillText(label, x + bw / 2, y + bh / 2);
      this.regions.push({ x, y, w: bw, h: bh, act });
      x += bw + gap;
    }
    ctx.font = `${Math.round(17 * u)}px 'Noto Sans', sans-serif`;
    ctx.fillStyle = 'rgba(230,237,243,0.85)';
    ctx.fillText(`${this.place.name.split(',')[0]} · ${this.localText().slice(0, 16)}${this.rate !== 1 ? ` · ×${this.rate}` : ''}`, w / 2, y - 22 * u);
    ctx.restore();
  }

  dispose() {
    this.rend?.dispose();
    this.rend = null;
  }
}

export const DSO_TYPES: Record<string, string> = {
  gg: 'Galaxy cluster', g: 'Galaxy', s: 'Spiral galaxy', s0: 'Lenticular galaxy', sd: 'Dwarf galaxy', i: 'Irregular galaxy', e: 'Elliptical galaxy',
  oc: 'Open star cluster', gc: 'Globular star cluster', dn: 'Dark nebula', bn: 'Bright nebula', sfr: 'Star-forming region', rn: 'Reflection nebula',
  en: 'Emission nebula', pn: 'Planetary nebula', snr: 'Supernova remnant', ds: 'Double star', as: 'Asterism',
};

function dsoMark(ctx: CanvasRenderingContext2D, type: string, x: number, y: number, r: number) {
  ctx.beginPath();
  if (['g', 's', 's0', 'sd', 'i', 'e', 'gg'].includes(type)) ctx.ellipse(x, y, r, r * 0.5, -0.5, 0, Math.PI * 2);
  else if (type === 'gc') {
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.moveTo(x - r, y);
    ctx.lineTo(x + r, y);
    ctx.moveTo(x, y - r);
    ctx.lineTo(x, y + r);
  } else if (type === 'oc') {
    ctx.setLineDash([2, 3]);
    ctx.arc(x, y, r, 0, Math.PI * 2);
  } else if (type === 'pn') {
    ctx.arc(x, y, r * 0.6, 0, Math.PI * 2);
    for (let i = 0; i < 4; i++) {
      const a = (i * Math.PI) / 2;
      ctx.moveTo(x + Math.cos(a) * r * 0.6, y + Math.sin(a) * r * 0.6);
      ctx.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r);
    }
  } else ctx.rect(x - r, y - r, r * 2, r * 2);
  ctx.stroke();
  ctx.setLineDash([]);
}

const GREEK: Record<string, string> = { α: 'Alpha', β: 'Beta', γ: 'Gamma', δ: 'Delta', ε: 'Epsilon', ζ: 'Zeta', η: 'Eta', θ: 'Theta', ι: 'Iota', κ: 'Kappa', λ: 'Lambda', μ: 'Mu', ν: 'Nu', ξ: 'Xi', ο: 'Omicron', π: 'Pi', ρ: 'Rho', σ: 'Sigma', τ: 'Tau', υ: 'Upsilon', φ: 'Phi', χ: 'Chi', ψ: 'Psi', ω: 'Omega' };

/** “α1 Cen” → “Alpha1 Cen” (searchable); names without Greek letters stay. */
export function greekName(desig: string): string {
  return desig.replace(/^([α-ω])/, (m) => GREEK[m] ?? m);
}

/** Right ascension as hours, minutes and seconds. */
export function hms(deg: number): string {
  const t = ((((deg / 15) % 24) + 24) % 24) * 3600;
  const hh = Math.floor(t / 3600), mm = Math.floor((t % 3600) / 60), ss = t % 60;
  return `${hh}h${String(mm).padStart(2, '0')}m${ss.toFixed(1).padStart(4, '0')}s`;
}

/** An angle as degrees, minutes and seconds (with a sign). */
export function dms(deg: number, sign = true): string {
  const s = deg < 0 ? '−' : sign ? '+' : '';
  const a = Math.abs(deg) * 3600;
  const d = Math.floor(a / 3600), m = Math.floor((a % 3600) / 60), sec = Math.round(a % 60);
  return `${s}${d}°${String(m).padStart(2, '0')}′${String(sec).padStart(2, '0')}″`;
}

function lightTime(au: number): string {
  const s = (au * 149597870.7) / 299792.458;
  if (s < 3600) return `${Math.round(s / 60)} min ${Math.round(s % 60)} s`;
  return `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min`;
}
