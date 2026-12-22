// Operator definitions for node networks. Seven families, as in other node-based visual tools:
// TOP (textures), CHOP (channels), SOP (geometry), POP (points on the GPU), DAT (text and tables),
// MAT (materials) and COMP (components: 3D objects, cameras, lights, panels, sub-networks).

import type * as THREE from 'three';
import type { Op, OpFamily, ParamValue } from '../../shared/model';
import type { NetworkRuntime, OpState } from './runtime';

export type NParamKind = 'float' | 'int' | 'bool' | 'color' | 'menu' | 'text' | 'code' | 'xy' | 'xyz' | 'op' | 'asset' | 'pulse' | 'chan';

export interface NParam {
  key: string;
  label: string;
  kind: NParamKind;
  page?: string;
  default: ParamValue;
  min?: number;
  max?: number;
  /** Menu choices: [value, label]. */
  options?: [string, string][];
  /** For 'op' params: which family the referenced operator must be. */
  family?: OpFamily;
  /** For 'asset' params: which asset kind. */
  assetKind?: string;
  help?: string;
}

/** Channels: names and samples (one sample per channel for most CHOPs; arrays for patterns). */
export interface Channels {
  names: string[];
  values: Float32Array[];
  /** Samples per second for arrays (informational). */
  rate?: number;
}

export interface Table {
  rows: string[][];
}

export interface CookResult {
  tex?: THREE.Texture | null;
  /** Texture rows are top-down (canvas, video): flip when sampling. */
  flip?: boolean;
  w?: number;
  h?: number;
  chans?: Channels;
  geo?: THREE.BufferGeometry | null;
  table?: Table;
  text?: string;
  mat?: THREE.Material | null;
  /** COMPs: a 3D object (geometry, camera, light). */
  obj?: THREE.Object3D | null;
  /** Audio CHOPs: the sound they pass on (a Web Audio node). */
  audio?: AudioNode | null;
  /** POPs: points on the GPU. */
  pts?: import('./pops').Points | null;
}

export interface CookCtx {
  rt: NetworkRuntime;
  op: Op;
  state: OpState;
  /** Evaluated parameter values. */
  p: Record<string, any>;
  /** Cooked inputs (null where not wired). */
  inputs: (CookResult | null)[];
  /** Show-clock seconds and frame. */
  time: number;
  dt: number;
  frame: number;
  w: number;
  h: number;
}

export interface OpDef {
  type: string;
  family: OpFamily;
  label: string;
  group: string;
  /** Wired inputs: how many at least and at most. */
  inputs: [number, number];
  params: NParam[];
  help: string;
  /** Cooks every frame even when nothing asks for it (side effects: execute, exhibit out). */
  always?: boolean;
  cook(ctx: CookCtx): CookResult;
  dispose?(state: OpState): void;
  /** Functions scripts can call on the operator: op('serial1').send('hello'). */
  methods?: Record<string, (rt: NetworkRuntime, op: Op, state: OpState, ...args: any[]) => unknown>;
}

export const OPS: Record<string, OpDef> = {};

export function defineOp(def: OpDef) {
  if (OPS[def.type] && OPS[def.type].family !== def.family) throw new Error(`operator type ${def.type} is defined twice`);
  OPS[def.type] = def;
}

export const FAMILY_COLOR: Record<OpFamily, string> = {
  TOP: '#bc8cff',
  CHOP: '#3fb950',
  SOP: '#58a6ff',
  POP: '#39c5cf',
  DAT: '#db61a2',
  MAT: '#d29922',
  COMP: '#8b949e',
};

// Parameter helpers
export const P = {
  f: (key: string, label: string, def: number, min = 0, max = 1, page?: string, help?: string): NParam => ({ key, label, kind: 'float', default: def, min, max, page, help }),
  i: (key: string, label: string, def: number, min = 0, max = 100, page?: string): NParam => ({ key, label, kind: 'int', default: def, min, max, page }),
  b: (key: string, label: string, def: boolean, page?: string): NParam => ({ key, label, kind: 'bool', default: def, page }),
  c: (key: string, label: string, def: string, page?: string): NParam => ({ key, label, kind: 'color', default: def, page }),
  m: (key: string, label: string, options: [string, string][], def?: string, page?: string): NParam => ({ key, label, kind: 'menu', default: def ?? options[0][0], options, page }),
  t: (key: string, label: string, def: string, page?: string): NParam => ({ key, label, kind: 'text', default: def, page }),
  code: (key: string, label: string, def: string, page?: string): NParam => ({ key, label, kind: 'code', default: def, page }),
  xy: (key: string, label: string, def: [number, number], page?: string): NParam => ({ key, label, kind: 'xy', default: def, page }),
  xyz: (key: string, label: string, def: [number, number, number], page?: string): NParam => ({ key, label, kind: 'xyz', default: def, page }),
  op: (key: string, label: string, family: OpFamily, page?: string): NParam => ({ key, label, kind: 'op', default: '', family, page }),
  asset: (key: string, label: string, assetKind: string, page?: string): NParam => ({ key, label, kind: 'asset', default: '', assetKind, page }),
  pulse: (key: string, label: string, page?: string): NParam => ({ key, label, kind: 'pulse', default: 0, page }),
};

/** Common resolution parameters of TOPs (0 = the network's resolution or the first input's). */
export const RES_PARAMS: NParam[] = [P.i('resw', 'Width', 0, 0, 8192, 'Common'), P.i('resh', 'Height', 0, 0, 8192, 'Common')];

export function chans(names: string[], vals: number[]): Channels {
  return { names, values: vals.map((v) => Float32Array.of(v)) };
}
