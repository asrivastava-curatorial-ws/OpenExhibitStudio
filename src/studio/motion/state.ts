// The Motion workspace's state: the open rig and animation, the playhead, selection, the pose (channels moved by
// hand, not yet keyed), recording, and live driving of the hardware.

import { signal } from '@preact/signals';
import type { MotionChannel, MotionClip, MotionKey, MotionRig, MotionTrack } from '../../shared/model';
import { newId } from '../../shared/model';
import { doc, update } from '../state';
import { api } from '../../shared/api';
import { clipValues, evalKeys, tidy } from '../../engine/motion/curve';
import { builtinChannels } from '../../engine/motion/figure';

export const rigId = signal('');
export const clipId = signal('');
export const playhead = signal(0);
export const playing = signal(false);
export const recording = signal(false);
export const live = signal(false);
/** Channels chosen in the list (the curve editor shows them). */
export const selChannels = signal<string[]>([]);
/** Keys chosen: “channel id:key index”. */
export const selKeys = signal<Set<string>>(new Set());
/** Channels moved by hand, not yet keyed. */
export const pose = signal<Record<string, number>>({});
/** What is being edited in the side panel. */
export const inspect = signal<{ kind: 'channel' | 'controller' | 'clip' | 'rig'; id: string } | null>(null);

export function rigs(): MotionRig[] {
  return doc.value?.motions ?? [];
}

export function currentRig(): MotionRig | null {
  const l = rigs();
  return l.find((r) => r.id === rigId.value) ?? l[0] ?? null;
}

export function currentClip(r = currentRig()): MotionClip | null {
  if (!r) return null;
  return r.clips.find((c) => c.id === clipId.value) ?? r.clips[0] ?? null;
}

export function changeRig(fn: (r: MotionRig) => void, key = '') {
  const id = currentRig()?.id;
  if (!id) return;
  update((d) => {
    const r = d.motions?.find((x) => x.id === id);
    if (r) fn(r);
  }, key);
}

export function changeClip(fn: (c: MotionClip, r: MotionRig) => void, key = '') {
  const cid = currentClip()?.id;
  changeRig((r) => {
    const c = r.clips.find((x) => x.id === cid);
    if (c) fn(c, r);
  }, key);
}

export function track(c: MotionClip, ch: string): MotionTrack {
  let t = c.tracks.find((x) => x.channel === ch);
  if (!t) {
    t = { channel: ch, keys: [] };
    c.tracks.push(t);
  }
  return t;
}

/** Values now: the animation at the playhead, with channels moved by hand on top. */
export function valuesNow(): Record<string, number> {
  const r = currentRig();
  if (!r) return {};
  const v = clipValues(currentClip(r), r.channels, playhead.value);
  return { ...v, ...pose.value };
}

/** The value of one channel in the animation at a time (its home without keys). */
export function valueAt(ch: MotionChannel, t: number): number {
  const tr = currentClip()?.tracks.find((x) => x.channel === ch.id);
  if (!tr?.keys.length) return ch.home;
  return Math.max(0, Math.min(1, evalKeys(tr.keys, t)));
}

/** Keys the channels at the playhead: those moved by hand (or the chosen ones) take their values now. */
export function keyNow(only?: string[]) {
  const r = currentRig();
  const c = currentClip(r);
  if (!r || !c) return;
  const t = Math.round(playhead.value * 1000) / 1000;
  const vals = valuesNow();
  const ids = only ?? (Object.keys(pose.value).length ? Object.keys(pose.value) : selChannels.value.length ? selChannels.value : r.channels.map((x) => x.id));
  changeClip((cl) => {
    for (const id of ids) {
      const tr = track(cl, id);
      tr.keys = tidy([...tr.keys.filter((k) => Math.abs(k.t - t) > 1e-4), { t, v: Math.round((vals[id] ?? 0) * 10000) / 10000 }]);
    }
    if (t > cl.duration) cl.duration = Math.ceil(t * 10) / 10;
  });
  const p = { ...pose.value };
  for (const id of ids) delete p[id];
  pose.value = p;
}

let pushed = '';

/** Gives the core the rig as it is being edited (channels, controllers, ports), when it changed. */
export async function syncRig() {
  const r = currentRig();
  if (!r) return;
  const sig = JSON.stringify(r);
  if (sig === pushed) return;
  pushed = sig;
  await api('/api/motion', { cmd: 'rig', rig: r }).catch(() => (pushed = ''));
}

/** Sends values to the hardware while Live is on (also Home and Relax). */
export function sendLive(values: Record<string, number>) {
  const r = currentRig();
  if (!r || !live.value) return;
  void syncRig().then(() => api('/api/motion', { cmd: 'live', rig: r.id, values })).catch(() => {});
}

export async function motionCommand(cmd: string, extra: Record<string, unknown> = {}) {
  const r = currentRig();
  if (!r) return null;
  await syncRig();
  return api('/api/motion', { cmd, rig: r.id, ...extra }).catch(() => null);
}

/** A new rig: empty, or a talking head or robot arm with its channels and a first animation. */
export function newRig(kind: 'empty' | 'head' | 'arm') {
  const names = new Set(rigs().map((r) => r.name));
  const base = kind === 'arm' ? 'Robot arm' : kind === 'head' ? 'Talking head' : 'Figure';
  let name = base;
  for (let i = 2; names.has(name); i++) name = `${base} ${i}`;
  const ctl = { id: newId('MC'), name: 'Board', kind: 'board' as const, port: '', baud: 115200, fqbn: 'arduino:avr:uno' };
  const channels = kind === 'empty' ? [] : builtinChannels(kind, ctl.id, () => newId('CH'));
  const clip: MotionClip = { id: newId('AN'), name: 'Animation 1', duration: 5, loop: false, tracks: [] };
  const rig: MotionRig = { id: newId('RG'), name, model: kind === 'empty' ? undefined : { builtin: kind }, controllers: [ctl], channels, clips: [clip] };
  update((d) => void (d.motions ??= []).push(rig));
  rigId.value = rig.id;
  clipId.value = clip.id;
  selKeys.value = new Set();
  selChannels.value = [];
  pose.value = {};
}

export function newClip(name?: string): MotionClip | null {
  const r = currentRig();
  if (!r) return null;
  const names = new Set(r.clips.map((c) => c.name));
  let n = name ?? 'Animation 1';
  for (let i = 2; names.has(n); i++) n = `Animation ${i}`;
  const clip: MotionClip = { id: newId('AN'), name: n, duration: 5, loop: false, tracks: [] };
  changeRig((x) => void x.clips.push(clip));
  clipId.value = clip.id;
  selKeys.value = new Set();
  return clip;
}

export function deleteSelectedKeys() {
  const sel = selKeys.value;
  if (!sel.size) return;
  changeClip((c) => {
    for (const tr of c.tracks) tr.keys = tr.keys.filter((_, i) => !sel.has(`${tr.channel}:${i}`));
  });
  selKeys.value = new Set();
}

/** Keys copied (times relative to the first). */
let clipboard: { channel: string; keys: MotionKey[] }[] = [];

export function copyKeys() {
  const c = currentClip();
  if (!c) return;
  const sel = selKeys.value;
  const out: { channel: string; keys: MotionKey[] }[] = [];
  let t0 = Infinity;
  for (const tr of c.tracks) {
    const ks = tr.keys.filter((_, i) => sel.has(`${tr.channel}:${i}`));
    if (ks.length) {
      out.push({ channel: tr.channel, keys: ks.map((k) => ({ ...k })) });
      t0 = Math.min(t0, ...ks.map((k) => k.t));
    }
  }
  clipboard = out.map((x) => ({ channel: x.channel, keys: x.keys.map((k) => ({ ...k, t: k.t - t0 })) }));
}

export function pasteKeys() {
  if (!clipboard.length) return;
  const at = playhead.value;
  changeClip((c) => {
    for (const x of clipboard) {
      const tr = track(c, x.channel);
      const added = x.keys.map((k) => ({ ...k, t: Math.round((k.t + at) * 1000) / 1000 }));
      const span = [added[0].t, added[added.length - 1].t];
      tr.keys = tidy([...tr.keys.filter((k) => k.t < span[0] - 1e-4 || k.t > span[1] + 1e-4), ...added]);
      c.duration = Math.max(c.duration, Math.ceil(span[1] * 10) / 10);
    }
  });
}
