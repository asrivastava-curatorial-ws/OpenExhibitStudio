import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { PROJECTIONS, azAlt, horVec, project, refraction, unproject, viewFrame } from '../../src/engine/sky/proj';
import { moonPhase, nextMoonPhase, rotate, skyNow, riseSet, constellationAt } from '../../src/engine/sky/astro';
import { eqVec, skyDataFrom } from '../../src/engine/sky/data';
import { SkyPlayer, defaultSky, dms, hms } from '../../src/engine/sky/player';

const bengaluru = { lat: 12.9716, lon: 77.5946, elevation: 920 };
const data = () => {
  const json = JSON.parse(readFileSync('public/sky/sky.json', 'utf8'));
  const bin = readFileSync('public/sky/stars.bin');
  return skyDataFrom(json, bin.buffer.slice(bin.byteOffset, bin.byteOffset + bin.byteLength));
};

describe('sky projections', () => {
  it('maps directions to the screen and back in every projection', () => {
    for (const [proj] of PROJECTIONS) {
      const fov = proj === 'perspective' ? 90 : proj === 'orthographic' ? 150 : 180;
      const v = viewFrame(140, 25, fov, 16 / 9, proj);
      const mid = project(v, horVec(140, 25))!;
      expect(Math.abs(mid[0]) + Math.abs(mid[1])).toBeLessThan(1e-9);
      for (const [nx, ny] of [[0.3, 0.2], [-0.5, -0.4], [0.1, -0.7]]) {
        const d = unproject(v, nx, ny);
        expect(d).not.toBeNull();
        const q = project(v, d!)!;
        expect(q[0]).toBeCloseTo(nx, 6);
        expect(q[1]).toBeCloseTo(ny, 6);
      }
      // East is to the right when looking south.
      const s = viewFrame(180, 10, fov, 1, proj);
      expect(project(s, horVec(170, 10))![0]).toBeLessThan(0);
    }
    expect(azAlt(horVec(123.4, -12.5))[0]).toBeCloseTo(123.4, 9);
    expect(refraction(0)).toBeCloseTo(0.48, 1);
    expect(refraction(45)).toBeLessThan(0.02);
  });
});

describe('sky positions', () => {
  it('puts the pole star at the latitude and the Sun where it should be', () => {
    const now = skyNow(new Date('2026-12-19T15:00:00Z'), bengaluru);
    const polaris = azAlt(rotate(now.rot, eqVec(37.95, 89.264)));
    expect(polaris[1]).toBeGreaterThan(12);
    expect(polaris[1]).toBeLessThan(14);
    // Local noon in December at 13° N: the Sun stands about 53.6° high in the south.
    const noon = skyNow(new Date('2026-12-19T06:46:00Z'), bengaluru);
    expect(noon.sun.alt).toBeGreaterThan(52.5);
    expect(noon.sun.alt).toBeLessThan(54.5);
    expect(Math.abs(noon.sun.az - 180)).toBeLessThan(3);
    // At the June solstice the Sun is at declination +23.4°.
    expect(skyNow(new Date('2026-06-21T08:00:00Z'), bengaluru).sun.dec).toBeCloseTo(23.4, 0);
    const rs = riseSet('Sun', bengaluru, new Date('2026-12-19T00:00:00Z'));
    expect(rs.rise && rs.set && rs.set.getTime() - rs.rise.getTime()).toBeGreaterThan(10.8 * 3600e3);
    expect(constellationAt(83.82, -5.39).id).toBe('Ori');
    const full = nextMoonPhase(180, new Date('2026-12-01T00:00:00Z'))!;
    expect(moonPhase(full).name).toBe('Full Moon');
  });
});

describe('sky catalogue and player', () => {
  it('reads the stars and finds things by name', () => {
    const d = data();
    expect(d.stars.count).toBeGreaterThan(40000);
    expect(d.stars.mag[0]).toBeLessThan(-1.3);
    expect(d.constellations.length).toBeGreaterThanOrEqual(88);
    const p = new SkyPlayer(defaultSky('Test', 'S1'));
    p.data = d;
    expect(p.find('Sirius')?.sel).toEqual({ kind: 'star', index: 0 });
    expect(p.find('alpha cma')?.sel).toEqual({ kind: 'star', index: 0 });
    expect(p.find('M42')?.sel.kind).toBe('dso');
    expect(p.find('messier 31')?.sel).toEqual({ kind: 'dso', id: 'M31' });
    expect(p.find('orion')?.sel).toEqual({ kind: 'constellation', id: 'Ori' });
    expect(p.find('jupiter')?.sel).toEqual({ kind: 'body', id: 'Jupiter' });
    expect(p.suggest('Bet')).toContain('Betelgeuse');
    p.now = skyNow(new Date('2026-12-19T16:00:00Z'), bengaluru);
    expect(p.info({ kind: 'star', index: 0 })[0]).toBe('Sirius');
    expect(p.info({ kind: 'body', id: 'Moon' }).join('\n')).toMatch(/Moon: (Waxing|Waning|Full|New|First|Last)/);
    expect(hms(83.82)).toBe('5h35m16.8s');
    expect(dms(-5.39)).toBe('−5°23′24″');
    p.dispose();
  });

  it('runs a show step by step on its own clock', () => {
    const sky = defaultSky('Show', 'S2');
    sky.time = { mode: 'set', date: '2026-12-19T16:00:00Z', rate: 0 };
    sky.steps = [
      { id: 'a', title: 'Orion', duration: 5, move: 1, target: 'Orion', caption: 'The hunter', look: { constellationLines: true } },
      { id: 'b', title: 'Sunrise', duration: 0, move: 2, advance: 9, view: { az: 115, alt: 10, fov: 80 }, look: { atmosphere: true, constellationLines: false } },
    ];
    const p = new SkyPlayer(sky);
    p.data = data();
    p.clockMs = 1000;
    p.update(1000);
    p.play(0);
    expect(p.show?.index).toBe(0);
    expect(p.caption).toBe('The hunter');
    expect(p.sel).toEqual({ kind: 'constellation', id: 'Ori' });
    p.clockMs = 7000;
    p.update(7000);
    expect(p.show?.index).toBe(1);
    expect(p.look.constellationLines).toBe(false);
    // The clock moves on 9 hours over the step's 2 seconds.
    p.clockMs = 10000;
    p.update(10000);
    expect(p.dateMs).toBe(Date.parse('2026-12-19T16:00:00Z') + 9 * 3600e3);
    expect(p.view.az).toBeCloseTo(115, 6);
    // A step of 0 seconds waits.
    p.clockMs = 60000;
    p.update(60000);
    expect(p.show?.index).toBe(1);
    p.next();
    expect(p.show?.index).toBe(0);
    p.dispose();
  });
});
