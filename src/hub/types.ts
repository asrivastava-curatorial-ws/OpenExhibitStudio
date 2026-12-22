// The museum hub's records, as Studio's Hub workspace and the staff page see them (hub.json in the core).

export type Kind = 'runner' | 'projector' | 'serial' | 'pc' | 'device';
export type Role = 'viewer' | 'operator' | 'technician' | 'lights';

export interface Comp {
  id: string; name: string; group: string; kind: Kind; host: string; port?: number; mac?: string; password?: string; notes?: string;
  /** Serial projectors: the port (COM3, /dev/ttyUSB0), its speed, the protocol or own commands, and the exhibit
   * computer it is cabled to (empty: this computer). */
  serialPort?: string; baud?: number; protocol?: string; via?: string;
  cmdOn?: string; cmdOff?: string; cmdMute?: string; cmdUnmute?: string;
}

export interface IssueFile { name: string; size: number; at: number; by?: string }
export interface IssueNote { at: number; by?: string; text: string }
export interface Issue {
  id: string; title: string; details: string; priority: 'low' | 'normal' | 'high'; status: 'open' | 'working' | 'done';
  components: string[]; created?: number; updated?: number; closedAt?: number; by?: string; files?: IssueFile[]; notes?: IssueNote[];
}

export interface Entry { id: string; enabled: boolean; days: number[]; time: string; target: string; action: string; last?: string }
export interface Count { counter: string; at: number; n: number; by?: string }

export type FieldType = 'count' | 'choice' | 'multi' | 'number' | 'scale' | 'yesno' | 'text' | 'timer';
export interface TrackerField { id: string; label: string; type: FieldType; options?: string[]; min?: number; max?: number; step?: number; required?: boolean }
export interface Tracker { id: string; name: string; fields: TrackerField[] }
export interface TrackerEntry { id: string; tracker: string; at: number; by?: string; values: Record<string, any> }

export interface User { id: string; name: string; role: Role; groups: string[]; pin: boolean }

export interface Light { id: string; name: string; channels: string; universe: number; address: number }
export interface Preset { id: string; name: string; color: string; fade: number; values: Record<string, number[]> }
export interface Fader { id: string; name: string; mode: 'master' | 'level'; lights: string[]; value: number }
export interface Lighting { protocol: 'artnet' | 'sacn'; host: string; lights: Light[]; presets: Preset[]; faders: Fader[]; active: string }

export interface HubData {
  components: Comp[]; issues: Issue[]; schedule: Entry[]; closed: string[]; counters: { id: string; name: string }[]; counts: Count[];
  maintenance: Record<string, { status: string; log: { at: number; text: string; by?: string }[] }>; status: Record<string, any>; key: boolean;
  trackers: Tracker[]; entries: TrackerEntry[]; users: User[];
  /** Status changes of each component: [time, online]. */
  history: Record<string, [number, boolean][]>;
  /** Exhibit computers' use: component → day (YYYY-MM-DD) → visits and presses. */
  usage: Record<string, Record<string, { visits: number; presses: number }>>;
  lighting: Lighting; live: Record<string, number[]> | null;
  serialProtocols: [string, string][];
}

export const ROLES: [Role, string][] = [
  ['viewer', 'Viewer: status, issues, visitor counts'],
  ['operator', 'Operator: also power and lights'],
  ['technician', 'Technician: also maintenance and issue status'],
  ['lights', 'Lighting panel only (a wall tablet)'],
];

export const FIELD_TYPES: [FieldType, string][] = [
  ['count', 'Count (＋ and −)'], ['choice', 'One choice'], ['multi', 'Several choices'], ['number', 'Number'],
  ['scale', 'Scale (1 to 5, …)'], ['yesno', 'Yes or no'], ['text', 'Text'], ['timer', 'Stopwatch (time spent)'],
];

/** Channel letters of a light, as the lighting patch writes them. */
export const CHANNELS: Record<string, string> = {
  d: 'Dimmer', i: 'Intensity', r: 'Red', g: 'Green', b: 'Blue', w: 'White', a: 'Amber', u: 'UV', c: 'Cyan', m: 'Magenta', y: 'Yellow', f: 'Always full', x: 'Unused (0)',
};

export const LIGHT_TYPES: [string, string][] = [
  ['i', 'Dimmer (1 channel)'], ['rgb', 'RGB (3)'], ['drgb', 'Dimmer + RGB (4)'], ['rgbw', 'RGBW (4)'], ['drgbw', 'Dimmer + RGBW (5)'],
  ['rgbwau', 'RGBWA+UV (6)'], ['ww', 'Warm + cool white (2)'],
];

/** Seconds as m:ss or h:mm:ss. */
export function clock(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`;
}
