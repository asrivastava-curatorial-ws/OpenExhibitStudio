// Cue lists without the Studio: the kinds of cue, walking lists, numbering, new cues and copies. Shared by the
// Studio's Cues workspace and the tests.

import type { ShowCue, ShowCueList, ShowCueType } from './model';
import { newId } from './model';

export interface CueKind {
  type: ShowCueType;
  icon: string;
  label: string;
  /** Ctrl + this key makes one. */
  key?: string;
  help: string;
  /** It acts on another cue. */
  target?: boolean;
}

export const KINDS: CueKind[] = [
  { type: 'group', icon: '▣', label: 'Group', key: 'g', help: 'Cues inside play together, one after another, or one of them each time' },
  { type: 'audio', icon: '♪', label: 'Audio', key: '1', help: 'Plays a sound file' },
  { type: 'video', icon: '▶', label: 'Video', key: '2', help: 'Plays a video or shows a picture on a screen' },
  { type: 'text', icon: 'T', label: 'Text', key: '3', help: 'Shows text on a screen' },
  { type: 'light', icon: '☀', label: 'Light', key: '4', help: 'Sets DMX light levels (Art-Net, sACN)' },
  { type: 'fade', icon: '◢', label: 'Fade', key: '5', help: 'Fades another cue: level, pan, opacity, position, size', target: true },
  { type: 'network', icon: '⇄', label: 'Network', key: '6', help: 'Sends an OSC, UDP, TCP or HTTP message' },
  { type: 'midi', icon: '♫', label: 'MIDI', key: '7', help: 'Sends MIDI, MIDI Show Control or SysEx' },
  { type: 'theatre', icon: '🎢', label: '4D theatre', help: 'Plays, pauses or stops a programme of a 5Dx 4D theatre: motion seats, VR headsets and effects together' },
  { type: 'timecode', icon: '⏲', label: 'Timecode', help: 'Starts, stops or locates the show timecode' },
  { type: 'script', icon: '{}', label: 'Script', key: '8', help: 'Runs JavaScript in the exhibit' },
  { type: 'exhibit', icon: '⚡', label: 'Exhibit', key: '9', help: 'Does exhibit actions: go to a scene, set variables, outputs …' },
  { type: 'wait', icon: '⧗', label: 'Wait', help: 'Waits: put between cues that follow on' },
  { type: 'memo', icon: '✎', label: 'Memo', key: '0', help: 'A note for the operator; does nothing' },
  { type: 'start', icon: '▷', label: 'Start', help: 'Starts its target', target: true },
  { type: 'stop', icon: '■', label: 'Stop', help: 'Stops its target', target: true },
  { type: 'pause', icon: '‖', label: 'Pause', help: 'Pauses its target', target: true },
  { type: 'load', icon: '⇥', label: 'Load', help: 'Loads its target to a time, ready to GO', target: true },
  { type: 'reset', icon: '↺', label: 'Reset', help: 'Stops its target and puts back what control cues changed', target: true },
  { type: 'goto', icon: '⤳', label: 'GoTo', help: 'Moves the playhead to its target', target: true },
  { type: 'target', icon: '◎', label: 'Target', help: 'Gives its target a new target', target: true },
  { type: 'arm', icon: '✓', label: 'Arm', help: 'Arms its target', target: true },
  { type: 'disarm', icon: '⊘', label: 'Disarm', help: 'Disarms its target (it keeps its timing but does nothing)', target: true },
  { type: 'devamp', icon: '⤼', label: 'Devamp', help: 'Lets a looping cue finish this loop and stop (or its group go on)', target: true },
];

export const kindOf = (t: ShowCueType) => KINDS.find((k) => k.type === t) ?? KINDS[0];

/** Every cue of a list (groups' children after their group). */
export function flat(cues: ShowCue[], out: ShowCue[] = []): ShowCue[] {
  for (const c of cues) {
    out.push(c);
    if (c.children) flat(c.children, out);
  }
  return out;
}

/**
 * The number a new cue gets after `before`: at the end of the list one more than the highest number (whole
 * numbers); between numbered cues the next whole number if it fits, else 2.5, 2.1 … ('' when none fits).
 */
export function nextNumber(list: ShowCueList, before: ShowCue | null): string {
  const all = flat(list.cues);
  const used = new Set(all.map((c) => c.number).filter(Boolean));
  const num = (c: ShowCue) => (c.number && Number.isFinite(Number(c.number)) ? Number(c.number) : null);
  const i = before ? all.indexOf(before) : all.length - 1;
  let prev = 0;
  for (let k = i; k >= 0; k--) {
    const n = num(all[k]);
    if (n !== null) {
      prev = n;
      break;
    }
  }
  let next = Infinity;
  for (let k = i + 1; k < all.length; k++) {
    const n = num(all[k]);
    if (n !== null) {
      next = n;
      break;
    }
  }
  if (next === Infinity) {
    const max = Math.max(0, ...all.map(num).filter((n): n is number => n !== null));
    return String(Math.floor(max) + 1);
  }
  const whole = Math.floor(prev) + 1;
  if (whole < next && !used.has(String(whole))) return String(whole);
  for (const step of [0.5, 0.1, 0.01]) {
    const n = Math.round((prev + step) * 100) / 100;
    if (n < next && !used.has(String(n))) return String(n);
  }
  return '';
}

export function newCue(type: ShowCueType, number: string): ShowCue {
  const c: ShowCue = { id: newId('Q'), type, number, name: '', preWait: 0, postWait: 0, continue: 'none', armed: true };
  switch (type) {
    case 'group':
      c.mode = 'timeline';
      c.children = [];
      break;
    case 'audio':
      Object.assign(c, { level: 0, pan: 0, rate: 1, loops: 1 });
      break;
    case 'video':
      Object.assign(c, { level: 0, pan: 0, rate: 1, loops: 1, fill: 'fit', x: 0, y: 0, scale: 1, rotation: 0, opacity: 1, z: 0 });
      break;
    case 'text':
      Object.assign(c, { text: 'Text', font: 'Noto Sans', size: 96, textColor: '#ffffff', x: 0, y: 0, scale: 1, rotation: 0, opacity: 1, z: 1 });
      break;
    case 'fade':
      c.duration = 5;
      c.fade = { curve: 's-curve' };
      break;
    case 'light':
      c.duration = 3;
      c.levels = [];
      break;
    case 'network':
      c.net = { kind: 'osc', host: '127.0.0.1', port: 53000, address: '/cue', args: [] };
      break;
    case 'midi':
      c.midi = { kind: 'note-on', channel: 1, number: 60, value: 100 };
      break;
    case 'theatre':
      c.theatre = { device: '', command: 'play', code: 1 };
      break;
    case 'timecode':
      c.tc = { op: 'start' };
      break;
    case 'script':
      c.code = '// exhibit.get(name) · exhibit.set(name, value) · exhibit.emit(event, value) · exhibit.act(actions)\n';
      break;
    case 'exhibit':
      c.actions = [];
      break;
    case 'wait':
      c.duration = 5;
      break;
    case 'load':
      c.loadAt = 0;
      break;
  }
  return c;
}

/** A copy with new ids (and children), targets inside the copy pointing at the copies. */
export function cloneCues(cues: ShowCue[]): ShowCue[] {
  const ids = new Map<string, string>();
  const copy = (c: ShowCue): ShowCue => {
    const n = JSON.parse(JSON.stringify(c)) as ShowCue;
    const walk = (x: ShowCue) => {
      const id = newId('Q');
      ids.set(x.id, id);
      x.id = id;
      x.children?.forEach(walk);
    };
    walk(n);
    return n;
  };
  const out = cues.map(copy);
  const fix = (x: ShowCue) => {
    if (x.target && ids.has(x.target)) x.target = ids.get(x.target);
    if (x.newTarget && ids.has(x.newTarget)) x.newTarget = ids.get(x.newTarget);
    x.children?.forEach(fix);
  };
  out.forEach(fix);
  return out;
}
