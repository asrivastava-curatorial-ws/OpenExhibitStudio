// State of the Circuits workspace: the circuit being edited, selection, the compiled program and
// the running simulation (or live test) reported by the core.
import { computed, signal } from '@preact/signals';
import type { BoardId, Circuit, CircuitPart, Exhibit } from '../../shared/model';
import { api } from '../../shared/api';
import { BOARDS } from '../../circuits/boards';
import { designChecks } from '../../circuits/checks';
import { compileProgram, type CompileNote } from '../../circuits/compile';
import { lower, type Issue, type LProgram } from '../../circuits/lower';
import { defaultInput, emptySim, netlist, readInputs, solve, type Netlist, type SimState } from '../../circuits/netlist';
import { PARTS } from '../../circuits/parts';
import { electricsFor, resetElectrics } from '../../circuits/electrics';
import { makeCircuit, newId } from '../../circuits/make';
export { makeCircuit, newId };
import { startCode, type CodeRun } from './coderun';
import { beforeSave, doc, live, update } from '../state';

export const circId = signal('');
export const sel = signal<{ kind: 'part' | 'wire' | 'board' | 'bb'; id: string } | null>(null);
export const consoleTab = signal<'serial' | 'checks' | 'inputs' | 'vars' | 'scope'>('checks');

export function currentCircuit(): Circuit | null {
  const list = doc.value?.circuits ?? [];
  return list.find((c) => c.id === circId.value) ?? list[0] ?? null;
}

export function updateCircuit(fn: (c: Circuit) => void, coalesce = ''): void {
  const id = currentCircuit()?.id;
  update((d) => {
    const c = d.circuits?.find((x) => x.id === id);
    if (c) fn(c);
  }, coalesce);
}

export function nextName(c: Circuit, type: string): string {
  const prefix = PARTS[type]?.prefix ?? 'PART';
  let i = 1;
  while (c.parts.some((p) => p.name === `${prefix}${i}`)) i++;
  return `${prefix}${i}`;
}

export function addPart(type: string, x: number, y: number): CircuitPart | null {
  const c = currentCircuit();
  const def = PARTS[type];
  if (!c || !def) return null;
  const p: CircuitPart = { id: newId('p'), type, name: nextName(c, type), x: Math.round(x / 10) * 10, y: Math.round(y / 10) * 10, rotation: 0, props: structuredClone(def.props) };
  updateCircuit((cc) => void cc.parts.push(p));
  sel.value = { kind: 'part', id: p.id };
  return p;
}

// ---------------------------------------------------------------- compiling

export interface Compiled {
  program: LProgram | null;
  issues: Issue[];
  notes: CompileNote[];
  used: string[];
  netlist: Netlist;
}

let cacheKey = '';
let cacheVal: Compiled | null = null;

/** The current circuit's program, compiled and mapped onto pins (cached by content). */
export const compiled = computed<Compiled | null>(() => {
  const c = currentCircuit();
  if (!c) return null;
  const key = JSON.stringify([c.board, c.boardAt, c.breadboard, c.breadboardAt, c.parts, c.wires, c.program.mode, c.program.blocks, c.program.flow, c.program.sequence]);
  if (key === cacheKey && cacheVal) return cacheVal;
  cacheKey = key;
  cacheVal = compileCircuit(c);
  return cacheVal;
});

export function compileCircuit(c: Circuit): Compiled {
  const notes: CompileNote[] = [];
  const nl = netlist(c);
  const ast = compileProgram(c, notes);
  if (!ast) return { program: null, issues: designChecks(c, nl), notes, used: [], netlist: nl };
  const lowered = lower({ ...c, program: { ...c.program, ast } });
  return { program: lowered.program, issues: [...designChecks(c, nl), ...lowered.issues], notes, used: lowered.used, netlist: nl };
}

/** Saved documents carry each circuit's compiled program, so Runners can run it without Studio. */
beforeSave.push((d: Exhibit) => {
  for (const c of d.circuits ?? []) {
    const ast = compileProgram(c);
    if (!ast) {
      delete c.program.ast;
      delete c.program.compiled;
      continue;
    }
    c.program.ast = ast;
    c.program.compiled = lower({ ...c, program: { ...c.program, ast } }).program;
  }
});

// ---------------------------------------------------------------- running

export interface RunState {
  /** sim, serial or gpio while running. */
  kind: '' | 'sim' | 'serial' | 'gpio' | 'expeyes';
  circuit: string;
  state: SimState;
  vars: Record<string, any>;
  running: string[];
  log: { at: number; kind: string; text: string }[];
}

export const run = signal<RunState>({ kind: '', circuit: '', state: emptySim(), vars: {}, running: [], log: [] });
/** What the visitor set on each part (pressed, dial positions, sensor values). */
export const simInputs = signal<Record<string, Record<string, number>>>({});

export function inputFor(p: CircuitPart): Record<string, number> {
  return simInputs.value[p.id] ?? defaultInput(p);
}

export function setInput(p: CircuitPart, key: string, value: number): void {
  simInputs.value = { ...simInputs.value, [p.id]: { ...inputFor(p), [key]: value } };
  sendInputs();
}

function logLine(kind: string, text: string) {
  const r = run.value;
  const log = [...r.log, { at: Date.now(), kind, text }];
  if (log.length > 500) log.splice(0, log.length - 400);
  run.value = { ...r, log };
}

live.on('circ', (m) => {
  const r = run.value;
  if (m.id !== r.circuit || !r.kind) return;
  const s = m.s ?? {};
  const state: SimState = { pins: s.pins ?? {}, neo: s.neo ?? {}, lcd: s.lcd ?? {}, seg: s.seg ?? {}, inputs: simInputs.value };
  run.value = { ...r, state, vars: s.vars ?? {}, running: s.running ?? [] };
  // Live tests read inputs from the real board.
  if (r.kind !== 'sim') {
    const din = s.din ?? {};
    const ain = s.ain ?? {};
    liveInputs.value = { din, ain, dev: s.dev ?? {} };
  } else sendInputs();
});

live.on('circ-log', (m) => {
  if (m.id === run.value.circuit) logLine(m.kind, m.text);
});

live.on('circ-run', (m) => {
  if (m.id !== run.value.circuit) return;
  if (m.running === false && run.value.kind) {
    run.value = { ...run.value, kind: '', running: [] };
    stopAudio();
    stopFrames();
  }
});

// ---------------------------------------------------------------- the electrics in real time

/** Counts simulation frames: views, readings and the scope follow it. */
export const simTick = signal(0);
let raf = 0;
let lastFrame = 0;

function frame(now: number) {
  raf = 0;
  const r = run.value;
  if (r.kind !== 'sim') return;
  const c = currentCircuit();
  const comp = compiled.value;
  if (c && comp && c.id === r.circuit) {
    const el = electricsFor(comp.netlist);
    el.live = true;
    const ms = lastFrame ? Math.min(50, Math.max(1, now - lastFrame)) : 16;
    el.advance({ ...r.state, inputs: simInputs.value }, ms);
    for (const w of el.warnings.splice(0)) logLine('warn', w);
    sendInputs();
    simTick.value++;
  }
  lastFrame = now;
  raf = requestAnimationFrame(frame);
}

function startFrames() {
  if (raf) return;
  lastFrame = 0;
  const comp = compiled.value;
  if (comp) resetElectrics(comp.netlist);
  raf = requestAnimationFrame(frame);
}

function stopFrames() {
  if (raf) cancelAnimationFrame(raf);
  raf = 0;
  const comp = compiled.value;
  if (comp) resetElectrics(comp.netlist);
}

/** Inputs reported by a real board during a live test. */
export const liveInputs = signal<{ din: Record<string, number>; ain: Record<string, number>; dev: Record<string, number> }>({ din: {}, ain: {}, dev: {} });

let lastSent = '';
/** Works out what every input pin reads and sends changes to the core's runner. */
export function sendInputs(): void {
  const r = run.value;
  const c = currentCircuit();
  if (r.kind !== 'sim' || !c || c.id !== r.circuit) return;
  const nl = compiled.value?.netlist ?? netlist(c);
  const st = { ...r.state, inputs: simInputs.value };
  const inputs = readInputs(nl, st, solve(nl, st));
  const key = JSON.stringify(inputs);
  if (key === lastSent) return;
  lastSent = key;
  live.send({ t: 'circ-in', id: c.id, ...inputs });
}

let codeRun: CodeRun | null = null;

export async function startRun(kind: 'sim' | 'serial' | 'gpio' | 'expeyes', port = ''): Promise<void> {
  const c = currentCircuit();
  const comp = compiled.value;
  const code = c?.program.mode === 'code';
  if (!c || !comp || (!code && !comp.program)) return;
  await stopRun();
  lastSent = '';
  run.value = { kind, circuit: c.id, state: { ...emptySim(), inputs: simInputs.value }, vars: {}, running: [], log: [{ at: Date.now(), kind: 'info', text: kind === 'sim' ? 'Simulation started' : kind === 'gpio' ? 'Running on this computer’s GPIO pins' : kind === 'expeyes' ? `Running on the ExpEYES on ${port}` : `Live test on ${port}` }] };
  await api('/api/circuits/run', { id: c.id, program: code ? { ext: true } : comp.program, backend: kind, port });
  if (code) {
    // The program runs here (a sketch in slices, MicroPython in a worker) and drives the core's board.
    codeRun = startCode(c, comp.netlist, { log: logLine, ended: () => void stopRun() });
    if (!codeRun) {
      consoleTab.value = 'serial';
      await stopRun();
      return;
    }
  }
  if (kind === 'sim') {
    startFrames();
    setTimeout(sendInputs, 50);
  }
}

export async function stopRun(): Promise<void> {
  const r = run.value;
  if (!r.kind) return;
  run.value = { ...r, kind: '', running: [] };
  codeRun?.stop();
  codeRun = null;
  stopAudio();
  stopFrames();
  await api('/api/circuits/stop', { id: r.circuit }).catch(() => {});
}

export function sendMessage(name: string, value: string): void {
  const r = run.value;
  if (!r.kind) return;
  const v = value.trim() === '' ? 1 : isNaN(Number(value)) ? value : Number(value);
  api('/api/circuits/message', { id: r.circuit, name, value: v }).catch(() => {});
  logLine('info', `→ ${name} ${value}`);
}

// ---------------------------------------------------------------- buzzer sound

let audio: AudioContext | null = null;
const voices = new Map<string, { osc: OscillatorNode; gain: GainNode }>();

/** Plays (or silences) each buzzer at the tone the program set. */
export function syncAudio(tones: Map<string, number>): void {
  for (const [id, v] of voices) {
    if (!tones.get(id)) {
      v.gain.gain.setTargetAtTime(0, v.osc.context.currentTime, 0.01);
      v.osc.stop(v.osc.context.currentTime + 0.05);
      voices.delete(id);
    }
  }
  for (const [id, f] of tones) {
    if (!f) continue;
    try {
      audio ??= new AudioContext();
      let v = voices.get(id);
      if (!v) {
        const osc = audio.createOscillator();
        const gain = audio.createGain();
        osc.type = 'square';
        gain.gain.value = 0.04;
        osc.connect(gain).connect(audio.destination);
        osc.start();
        v = { osc, gain };
        voices.set(id, v);
      }
      v.osc.frequency.setValueAtTime(f, audio.currentTime);
    } catch {
      /* no audio device */
    }
  }
}

export function stopAudio(): void {
  syncAudio(new Map());
}

export function boardOf(c: Circuit) {
  return BOARDS[c.board];
}
