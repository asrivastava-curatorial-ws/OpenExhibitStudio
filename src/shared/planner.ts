// Planner documents: floor plans of halls with booths, exhibits, services and visitor paths (with checks for
// aisles, exits, turning space and capacity); diagrams (flowcharts, org charts, mind maps); and schedules (the
// Gantt chart of an installation). Floor plans are in millimetres, y down; dates are YYYY-MM-DD.

import { newId, type Id } from './model';

export type XY = [number, number];

// ---------------------------------------------------------------- floor plans

export type ServiceKind = 'power' | 'data' | 'air' | 'water' | 'drain' | 'light';
export const SERVICES: { kind: ServiceKind; label: string; color: string; mark: string }[] = [
  { kind: 'power', label: 'Power', color: '#d29922', mark: '⚡' },
  { kind: 'data', label: 'Data', color: '#58a6ff', mark: '⇄' },
  { kind: 'air', label: 'Compressed air', color: '#a5d6ff', mark: '≋' },
  { kind: 'water', label: 'Water', color: '#39c5cf', mark: '💧' },
  { kind: 'drain', label: 'Drain', color: '#768390', mark: '⊙' },
  { kind: 'light', label: 'Lighting', color: '#f0e68c', mark: '☀' },
];

/** Booths are free, held (for someone, not yet confirmed), reserved (confirmed) or allotted (with the exhibitor's
 *  details complete). */
export type BoothStatus = 'free' | 'held' | 'reserved' | 'allotted';
export const BOOTH_STATUS: { status: BoothStatus; label: string; color: string }[] = [
  { status: 'free', label: 'Free', color: '#3fb950' },
  { status: 'held', label: 'Held', color: '#d29922' },
  { status: 'reserved', label: 'Reserved', color: '#58a6ff' },
  { status: 'allotted', label: 'Allotted', color: '#a371f7' },
];

export type PlanSymbol = 'entrance' | 'stairs' | 'lift' | 'toilet' | 'accessible-toilet' | 'first-aid' | 'info' | 'extinguisher' | 'cafe' | 'shop' | 'cloakroom' | 'baby' | 'quiet' | 'assembly';
export const SYMBOLS: { symbol: PlanSymbol; label: string; mark: string }[] = [
  { symbol: 'entrance', label: 'Entrance', mark: '⇥' }, { symbol: 'stairs', label: 'Stairs', mark: '▤' }, { symbol: 'lift', label: 'Lift', mark: '⇅' },
  { symbol: 'toilet', label: 'Toilets', mark: 'WC' }, { symbol: 'accessible-toilet', label: 'Accessible toilet', mark: '♿' }, { symbol: 'first-aid', label: 'First aid', mark: '✚' },
  { symbol: 'info', label: 'Information', mark: 'i' }, { symbol: 'extinguisher', label: 'Fire extinguisher', mark: '🧯' }, { symbol: 'cafe', label: 'Café', mark: '☕' },
  { symbol: 'shop', label: 'Shop', mark: '🛍' }, { symbol: 'cloakroom', label: 'Cloakroom', mark: '🧥' }, { symbol: 'baby', label: 'Baby change', mark: '👶' },
  { symbol: 'quiet', label: 'Quiet room', mark: '☾' }, { symbol: 'assembly', label: 'Assembly point', mark: '⚑' },
];

export type ZoneKind = 'exhibition' | 'stage' | 'cafe' | 'store' | 'restricted' | 'queue' | 'workshop';

export type PlanItem =
  /** Walls along points (thickness and height in mm); closed walls go back to the first point. */
  | { id: Id; type: 'wall'; pts: XY[]; closed?: boolean; thick: number; height?: number }
  /** A door in a wall: `at` its middle, `rot` along the wall (degrees); fire exits count for the checks. */
  | { id: Id; type: 'door'; at: XY; width: number; rot: number; swing?: 'left' | 'right' | 'double' | 'none'; exit?: boolean; name?: string }
  | { id: Id; type: 'column'; at: XY; w: number; d: number; round?: boolean }
  | { id: Id; type: 'zone'; pts: XY[]; name: string; color: string; kind?: ZoneKind }
  /** A booth (stand): `at` its corner, then w along and d across (before rotation about the corner). */
  | { id: Id; type: 'booth'; at: XY; w: number; d: number; rot: number; number: string; status: BoothStatus; exhibitor?: Id; price?: number; note?: string }
  /** An exhibit's footprint (`at` its middle), the space visitors need around it (clearance; more in front), how
   *  many use it at once, for how long, and what it needs from the building. */
  | { id: Id; type: 'exhibit'; at: XY; w: number; d: number; rot: number; name: string; round?: boolean; height?: number; clearance: number; front?: number; visitors: number; minutes?: number; services: ServiceKind[]; notes?: string; catalogue?: string; link?: { kind: 'mechanics' | 'diorama' | 'screen' | 'hub'; id: string; name?: string }; color?: string }
  | { id: Id; type: 'service'; at: XY; kind: ServiceKind; label?: string }
  /** A visitor path; with `route` its points are stops, and the path goes round obstacles between them. */
  | { id: Id; type: 'path'; pts: XY[]; name: string; color: string; route?: boolean; oneWay?: boolean }
  | { id: Id; type: 'text'; at: XY; text: string; size: number; rot: number }
  | { id: Id; type: 'dim'; a: XY; b: XY; offset: number }
  | { id: Id; type: 'symbol'; at: XY; symbol: PlanSymbol; size: number };

export type PlanItemType = PlanItem['type'];

export interface Exhibitor { id: Id; name: string; category?: string; contact?: string; email?: string; phone?: string; wants?: number; notes?: string }

export interface PlanChecks {
  /** Narrowest aisle (mm) between booths, exhibits and walls. */
  aisle: number;
  /** A wheelchair turning circle (mm) must fit near every exhibit. */
  turning: number;
  /** Longest walk to a fire exit (mm). */
  exitTravel: number;
  /** Floor area per visitor (m²) for the capacity. */
  areaPerPerson: number;
  /** Exit width per person (mm) for the capacity of the exits. */
  exitWidthPerPerson: number;
  /** How far an exhibit can be from the service point it needs (mm). */
  serviceReach: number;
}

export const DEFAULT_CHECKS: PlanChecks = { aisle: 1800, turning: 1500, exitTravel: 45000, areaPerPerson: 1.5, exitWidthPerPerson: 5, serviceReach: 5000 };

export interface FloorPlan {
  id: Id;
  kind: 'plan';
  name: string;
  /** How lengths are shown (stored in mm). */
  unit: 'm' | 'ft';
  /** The hall's extent (mm), for the sheet and the 3D floor. */
  hall: { w: number; d: number };
  grid: number;
  snap: boolean;
  /** A drawing under the plan: a picture or a DXF file of the exhibit, placed and scaled. */
  underlay?: { asset: Id; kind: 'image' | 'dxf'; x: number; y: number; scale: number; rot: number; opacity: number };
  items: PlanItem[];
  exhibitors: Exhibitor[];
  checks: PlanChecks;
  /** Booth prices: per m², plus a premium (%) for each open side after the first. */
  pricing?: { currency: string; perM2: number; premium: number };
  sheet?: { title: string; venue: string; date: string; drawnBy: string };
}

// ---------------------------------------------------------------- diagrams

export type DShape =
  | 'process' | 'decision' | 'terminator' | 'data' | 'document' | 'database' | 'manual' | 'predefined' | 'delay' | 'display'
  | 'circle' | 'ellipse' | 'hexagon' | 'triangle' | 'cloud' | 'note' | 'text' | 'card' | 'person' | 'lane' | 'container';
export type DSide = 'top' | 'right' | 'bottom' | 'left';

export interface DNode {
  id: Id;
  shape: DShape;
  x: number;
  y: number;
  w: number;
  h: number;
  text: string;
  /** Second line (org chart cards: the role). */
  sub?: string;
  fill?: string;
  stroke?: string;
  color?: string;
  picture?: Id;
  /** A lane or container the node sits in (moves with it). */
  parent?: Id;
}

export interface DEdge {
  id: Id;
  from: Id;
  to: Id;
  fromSide?: DSide;
  toSide?: DSide;
  style: 'orthogonal' | 'straight' | 'curved';
  label?: string;
  arrow: 'end' | 'both' | 'none';
  dashed?: boolean;
  color?: string;
}

export interface Diagram {
  id: Id;
  kind: 'diagram';
  name: string;
  /** What it is for: arranging (Arrange) and new shapes follow it. */
  type: 'flowchart' | 'org' | 'mind' | 'free';
  direction: 'down' | 'right';
  theme: string;
  nodes: DNode[];
  edges: DEdge[];
}

export const THEMES: Record<string, { fill: string; stroke: string; text: string; line: string; accent: string[] }> = {
  Night: { fill: '#161b22', stroke: '#58a6ff', text: '#e6edf3', line: '#8b949e', accent: ['#1f6feb', '#8957e5', '#bf4b8a', '#238636', '#9e6a03'] },
  Paper: { fill: '#ffffff', stroke: '#24292f', text: '#24292f', line: '#57606a', accent: ['#ddf4ff', '#fbefff', '#ffeff7', '#dafbe1', '#fff8c5'] },
  Mint: { fill: '#e6fffa', stroke: '#0f766e', text: '#134e4a', line: '#0f766e', accent: ['#ccfbf1', '#d1fae5', '#ecfccb', '#cffafe', '#e0f2fe'] },
  Sunset: { fill: '#fff7ed', stroke: '#c2410c', text: '#431407', line: '#9a3412', accent: ['#ffedd5', '#fee2e2', '#fef9c3', '#fce7f3', '#ede9fe'] },
};

// ---------------------------------------------------------------- schedules

export interface Task {
  id: Id;
  name: string;
  /** Planned start (the schedule moves it later when what it waits for is not done by then). */
  start: string;
  /** Working days (0: a milestone). */
  days: number;
  /** Per cent done. */
  done: number;
  /** Tasks that must finish first. */
  after: Id[];
  who?: string;
  /** A group of tasks (its bar spans its children). */
  group?: boolean;
  parent?: Id;
  color?: string;
  notes?: string;
}

export interface Schedule {
  id: Id;
  kind: 'schedule';
  name: string;
  /** Saturdays and Sundays are not worked (and holidays). */
  workdays: boolean;
  holidays: string[];
  tasks: Task[];
}

export type PlannerDoc = FloorPlan | Diagram | Schedule;

// ---------------------------------------------------------------- new documents

export function newPlan(name = 'Floor plan'): FloorPlan {
  return {
    id: newId('PL'), kind: 'plan', name, unit: 'm', hall: { w: 40000, d: 25000 }, grid: 500, snap: true, items: [], exhibitors: [],
    checks: { ...DEFAULT_CHECKS }, sheet: { title: name, venue: '', date: '', drawnBy: '' },
  };
}

export function newDiagram(name = 'Diagram', type: Diagram['type'] = 'flowchart'): Diagram {
  return { id: newId('DG'), kind: 'diagram', name, type, direction: type === 'org' || type === 'flowchart' ? 'down' : 'right', theme: 'Night', nodes: [], edges: [] };
}

export function newSchedule(name = 'Schedule', start = new Date().toISOString().slice(0, 10)): Schedule {
  return { id: newId('SC'), kind: 'schedule', name, workdays: true, holidays: [], tasks: [{ id: newId('T'), name: 'Start', start, days: 0, done: 0, after: [] }] };
}

/** A catalogue of exhibit types (own, generic) with what each needs on the floor. Sizes in mm. */
export interface CatalogueItem { id: string; name: string; w: number; d: number; round?: boolean; height: number; clearance: number; front: number; visitors: number; minutes: number; services: ServiceKind[]; notes?: string }

export const CATALOGUE: CatalogueItem[] = [
  { id: 'kiosk', name: 'Touch kiosk', w: 800, d: 600, height: 1500, clearance: 600, front: 1500, visitors: 3, minutes: 4, services: ['power', 'data'] },
  { id: 'table-kiosk', name: 'Touch table', w: 1600, d: 1000, height: 900, clearance: 1200, front: 1200, visitors: 6, minutes: 6, services: ['power', 'data'] },
  { id: 'projection', name: 'Projection wall', w: 4000, d: 600, height: 3000, clearance: 600, front: 4000, visitors: 20, minutes: 5, services: ['power', 'data'], notes: 'Keep the area in front dim' },
  { id: 'gear-wall', name: 'Gear wall', w: 3000, d: 300, height: 2200, clearance: 500, front: 2000, visitors: 8, minutes: 6, services: [], notes: 'Wall-mounted; parts tray at the front' },
  { id: 'ball-wall', name: 'Ball track wall', w: 4000, d: 400, height: 2400, clearance: 500, front: 2500, visitors: 10, minutes: 8, services: [], notes: 'Balls can roll: no step at the front' },
  { id: 'wind-tube', name: 'Wind tube', w: 1200, d: 1200, round: true, height: 2800, clearance: 1000, front: 1500, visitors: 6, minutes: 5, services: ['power'], notes: 'Fan noise; keep away from quiet areas' },
  { id: 'air-rockets', name: 'Air rocket launcher', w: 2000, d: 1000, height: 1200, clearance: 1500, front: 2000, visitors: 6, minutes: 5, services: ['power', 'air'], notes: 'Rockets fly up: nothing hanging above (6 m clear)' },
  { id: 'shake-table', name: 'Shake table', w: 1500, d: 1500, height: 1000, clearance: 1000, front: 1500, visitors: 6, minutes: 6, services: ['power'] },
  { id: 'water-table', name: 'Water table', w: 2400, d: 1200, height: 800, clearance: 1200, front: 1200, visitors: 10, minutes: 8, services: ['power', 'water', 'drain'], notes: 'Wet floor: non-slip mat around it' },
  { id: 'magnet-wall', name: 'Magnet wall', w: 2400, d: 300, height: 2000, clearance: 500, front: 1500, visitors: 6, minutes: 4, services: [], notes: 'Strong magnets: warning sign for pacemakers' },
  { id: 'lasers', name: 'Light and lenses table', w: 2000, d: 1000, height: 900, clearance: 1000, front: 1200, visitors: 6, minutes: 6, services: ['power'], notes: 'Class 1 or 2 lasers only; low light' },
  { id: 'turntable', name: 'Spinning turntable', w: 2000, d: 2000, round: true, height: 300, clearance: 1200, front: 1200, visitors: 4, minutes: 4, services: ['power'], notes: 'Moving floor: rail and attendant' },
  { id: 'hologram', name: 'Hologram showcase', w: 1200, d: 1200, height: 1800, clearance: 800, front: 1500, visitors: 6, minutes: 3, services: ['power'], notes: 'Dim light around it' },
  { id: 'dome', name: 'Inflatable dome', w: 7000, d: 7000, round: true, height: 4500, clearance: 1500, front: 2000, visitors: 30, minutes: 20, services: ['power'], notes: 'Blower runs all the time; queue space at the door' },
  { id: 'theatre', name: '4D theatre', w: 8000, d: 6000, height: 3500, clearance: 1500, front: 3000, visitors: 24, minutes: 12, services: ['power', 'data', 'air'], notes: 'Motion seats; queue space' },
  { id: 'vr-station', name: 'VR station', w: 2500, d: 2500, height: 2400, clearance: 800, front: 1500, visitors: 1, minutes: 6, services: ['power', 'data'], notes: 'Play area must stay clear; an attendant' },
  { id: 'showcase', name: 'Object showcase', w: 1500, d: 800, height: 2000, clearance: 600, front: 1200, visitors: 4, minutes: 3, services: ['light'] },
  { id: 'panel', name: 'Graphic panel', w: 1000, d: 100, height: 2200, clearance: 300, front: 1200, visitors: 3, minutes: 2, services: [] },
  { id: 'workshop', name: 'Workshop tables', w: 4000, d: 3000, height: 750, clearance: 1200, front: 1200, visitors: 16, minutes: 30, services: ['power'] },
  { id: 'stage', name: 'Demo stage', w: 6000, d: 3000, height: 600, clearance: 1000, front: 6000, visitors: 60, minutes: 20, services: ['power', 'data', 'light'] },
];
