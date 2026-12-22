import { describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { clipValues, evalKeys, lipSync, resolveHandles, simplify, toUnits } from '../../src/engine/motion/curve';
import { motionSketch } from '../../src/engine/motion/firmware';
import type { MotionChannel, MotionClip, MotionRig } from '../../src/shared/model';

const servo = (over: Partial<MotionChannel> = {}): MotionChannel => ({ id: 'jaw', name: 'Jaw', color: '#f00', controller: 'c1', kind: 'servo', channel: 9, min: 1000, max: 2000, home: 0, invert: false, speed: 0, ...over });

describe('motion curves', () => {
  it('goes through its keys, smoothly and without overshoot', () => {
    const keys = [{ t: 0, v: 0 }, { t: 1, v: 1 }, { t: 2, v: 0.2 }, { t: 3, v: 0.9 }];
    for (const k of keys) expect(evalKeys(keys, k.t)).toBeCloseTo(k.v, 9);
    let lo = 1, hi = 0;
    for (let t = 0; t <= 3; t += 0.01) {
      const v = evalKeys(keys, t);
      lo = Math.min(lo, v);
      hi = Math.max(hi, v);
    }
    expect(lo).toBeGreaterThanOrEqual(-1e-9);
    expect(hi).toBeLessThanOrEqual(1 + 1e-9);
    // Peaks are flat.
    expect(resolveHandles(keys)[1].outV).toBeCloseTo(0, 9);
    // Linear and step segments.
    expect(evalKeys([{ t: 0, v: 0, mode: 'linear' }, { t: 2, v: 1 }], 0.5)).toBeCloseTo(0.25, 9);
    expect(evalKeys([{ t: 0, v: 0.3, mode: 'step' }, { t: 2, v: 1 }], 1.99)).toBe(0.3);
    // Free handles: a slow start (ease in).
    const ease = [{ t: 0, v: 0, mode: 'free' as const, inT: 0, inV: 0, outT: 0.9, outV: 0 }, { t: 1, v: 1, mode: 'free' as const, inT: -0.1, inV: 0, outT: 0, outV: 0 }];
    expect(evalKeys(ease, 0.3)).toBeLessThan(0.15);
  });

  it('gives each channel its value and units', () => {
    const clip: MotionClip = { id: 'c', name: 'C', duration: 2, loop: false, tracks: [{ channel: 'jaw', keys: [{ t: 0, v: 0, mode: 'linear' }, { t: 2, v: 1 }] }] };
    const chans = [servo(), servo({ id: 'eye', home: 0.5 })];
    const v = clipValues(clip, chans, 1);
    expect(v.jaw).toBeCloseTo(0.5, 9);
    expect(v.eye).toBe(0.5);
    expect(toUnits(chans[0], 0.5)).toBe(1500);
    expect(toUnits(servo({ invert: true }), 0.25)).toBe(1750);
    expect(toUnits(servo({ kind: 'dmx', min: 0, max: 255 }), 0.5)).toBe(128);
  });

  it('thins recordings and follows a sound for lip-sync', () => {
    const pts: [number, number][] = [];
    for (let i = 0; i <= 100; i++) pts.push([i / 50, i < 50 ? i / 50 : 1]);
    const keys = simplify(pts, 0.01);
    expect(keys.length).toBeLessThanOrEqual(4);
    for (const [t, v] of pts) expect(Math.abs(evalKeys(keys.map((k) => ({ ...k, mode: 'linear' as const })), t) - v)).toBeLessThan(0.02);
    // A second of silence, half a second of sound, silence again.
    const rate = 8000;
    const s = new Float32Array(rate * 2);
    for (let i = rate; i < rate * 1.5; i++) s[i] = 0.5 * Math.sin((2 * Math.PI * 220 * i) / rate);
    const lk = lipSync(s, rate);
    expect(evalKeys(lk, 0.5)).toBeLessThan(0.05);
    expect(evalKeys(lk, 1.25)).toBeGreaterThan(0.8);
    expect(evalKeys(lk, 1.9)).toBeLessThan(0.1);
  });
});

const hasGpp = spawnSync('g++', ['--version']).status === 0;

function runFirmware(code: string, input: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'oex-fw-'));
  const fx = join(__dirname, 'fixtures/arduino');
  for (const f of ['Arduino.h', 'Wire.h', 'Servo.h', 'SoftwareSerial.h', 'harness.cpp']) copyFileSync(join(fx, f), join(dir, f));
  writeFileSync(join(dir, 'sketch.cpp'), `#include "Arduino.h"\n${code}\n`);
  execFileSync('g++', ['-std=c++17', '-O1', '-w', '-I', dir, join(dir, 'harness.cpp'), join(dir, 'sketch.cpp'), '-o', join(dir, 'fw')]);
  return execFileSync(join(dir, 'fw'), { input }).toString();
}

// Compiling with g++ takes long on Windows runners.
describe.skipIf(!hasGpp)('motion firmware (built and run on this computer)', { timeout: 120000 }, () => {
  it('drives servos on pins and PCA9685 boards from live commands', () => {
    const out = runFirmware(motionSketch(), ['send 132 9 112 46', 'send 132 67 112 46', 'send 170', 'send 132 9 0 0', 'loop 2'].join('\n'));
    expect(out).toContain('servo 9 1500');
    // PCA9685 board 0 (0x40), output 3: registers from 0x12, off at 307 counts of 4096.
    expect(out).toContain('i2c 40: 18 0 0 51 1');
    expect(out).toContain('serial:ExhibitMotion 1');
  });

  it('plays a baked animation on its own', () => {
    const rig: MotionRig = {
      id: 'r', name: 'Head', controllers: [{ id: 'c1', name: 'Board', kind: 'board', port: '', baud: 115200 }],
      channels: [servo()],
      clips: [{ id: 'k', name: 'Nod', duration: 1, loop: true, tracks: [{ channel: 'jaw', keys: [{ t: 0, v: 0, mode: 'linear' }, { t: 1, v: 1 }] }] }],
      idle: 'k',
    };
    const out = runFirmware(motionSketch(rig), ['t 30', 'loop 1', 't 530', 'loop 1'].join('\n'));
    const writes = out.split(/\r?\n/).filter((l) => l.startsWith('servo 9 ')).map((l) => Number(l.split(' ')[2]));
    expect(writes[0]).toBe(1000);
    // 0.53 s into a straight second from 1000 to 2000 µs.
    expect(writes[writes.length - 1]).toBeGreaterThan(1525);
    expect(writes[writes.length - 1]).toBeLessThan(1535);
  });

  it('starts a clip’s sound on the MP3 player when the clip says, and again when it loops', () => {
    const rig: MotionRig = {
      id: 'r', name: 'Head', controllers: [{ id: 'c1', name: 'Board', kind: 'board', port: '', baud: 115200 }],
      channels: [servo()],
      clips: [{ id: 'k', name: 'Talk', duration: 2, loop: true, audio: { asset: 'A', offset: 0.5, volume: 1 }, tracks: [{ channel: 'jaw', keys: [{ t: 0, v: 0 }, { t: 2, v: 1 }] }] }],
      idle: 'k',
      player: { rx: 10, tx: 11 },
    };
    const out = runFirmware(motionSketch(rig), ['t 100', 'loop 1', 't 400', 'loop 1', 't 520', 'loop 1', 't 2100', 'loop 1', 't 2700', 'loop 1'].join('\n'));
    // DFPlayer "play /mp3/0001": 7E FF 06 12 00 00 01 checksum EF; volume (06) first.
    const plays = out.split(/\r?\n/).filter((l) => / 7E FF 06 12 00 00 01 /.test(l)).map((l) => Number(l.split(' ')[0].slice(1)));
    expect(out).toMatch(/uart 10: 7E FF 06 06 00 00 19/);
    expect(plays).toEqual([520, 2700]);
  });
});
