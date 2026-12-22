// Mechanics: parts modelled from constrained sketches and a timeline of features, assemblies of parts joined by
// joints (that move), and 2D drawings (drafting, views of parts). Lengths are millimetres, angles degrees; values
// typed by people are expressions ("2*wall + 3", "45 deg", "1 in") that may name the document's parameters.

import { newId, type Id } from './model';

export type MechUnit = 'mm' | 'cm' | 'm' | 'in';
export const MM_PER: Record<MechUnit, number> = { mm: 1, cm: 10, m: 1000, in: 25.4 };

/** A named value: other values can use its name. `expr` is the formula; the value is worked out when needed. */
export interface MechParam { name: string; expr: string; comment?: string }

/** Physical material: density in kg/m³, and the colour it is shown in. */
export interface MechMaterial { name: string; density: number; color: string; metal?: boolean }

export const MATERIALS: MechMaterial[] = [
  { name: 'Steel', density: 7850, color: '#a8adb4', metal: true },
  { name: 'Stainless steel', density: 8000, color: '#c9ced4', metal: true },
  { name: 'Aluminium', density: 2700, color: '#d0d4d9', metal: true },
  { name: 'Brass', density: 8500, color: '#c9a54a', metal: true },
  { name: 'Copper', density: 8960, color: '#c97a4a', metal: true },
  { name: 'Cast iron', density: 7200, color: '#6b6f75', metal: true },
  { name: 'ABS', density: 1050, color: '#e8e4d8' },
  { name: 'PLA', density: 1240, color: '#f2f0e6' },
  { name: 'PETG', density: 1270, color: '#9fd0e8' },
  { name: 'Nylon', density: 1150, color: '#f4f1e1' },
  { name: 'Acrylic', density: 1180, color: '#bfe3f2' },
  { name: 'Polycarbonate', density: 1200, color: '#d5eef7' },
  { name: 'Rubber', density: 1100, color: '#2b2b2b' },
  { name: 'Plywood', density: 600, color: '#c8a06a' },
  { name: 'MDF', density: 750, color: '#a98b62' },
  { name: 'Oak', density: 750, color: '#b5874d' },
  { name: 'Glass', density: 2500, color: '#cfe9ee' },
];

// ---------------------------------------------------------------- sketches

/** Sketch geometry, in the sketch plane's own coordinates (mm). Curves name their points by id. */
export type SkGeom =
  | { id: Id; type: 'point'; x: number; y: number; construction?: boolean }
  | { id: Id; type: 'line'; a: Id; b: Id; construction?: boolean }
  | { id: Id; type: 'circle'; c: Id; r: number; construction?: boolean }
  /** Counter-clockwise from a to b around c. */
  | { id: Id; type: 'arc'; c: Id; a: Id; b: Id; r: number; construction?: boolean }
  /** A cubic B-spline with these control points (open). */
  | { id: Id; type: 'spline'; poles: Id[]; construction?: boolean };

export type SkConsType =
  | 'coincident' | 'horizontal' | 'vertical' | 'parallel' | 'perpendicular' | 'tangent' | 'equal' | 'pointOn'
  | 'midpoint' | 'symmetric' | 'concentric' | 'fix' | 'distance' | 'hdistance' | 'vdistance' | 'radius'
  | 'diameter' | 'angle';

/** A constraint between sketch entities. Dimensions carry an expression and where their label sits. */
export interface SkCons {
  id: Id;
  type: SkConsType;
  /** The entities it ties, in the order the type needs (see docs/MECHANICS.md). */
  refs: Id[];
  value?: string;
  /** A dimension that only measures (driven), not drives. */
  driven?: boolean;
  /** Label offset from the dimensioned geometry (sketch units). */
  at?: [number, number];
}

export type PlaneName = 'XY' | 'XZ' | 'YZ';

/** Where a sketch or a construction plane lies: a main plane (with an offset), a flat face of the part, or a
 *  construction plane. */
export type PlaneRef =
  | { kind: 'std'; name: PlaneName; offset?: string }
  | { kind: 'face'; face: TopoRef; offset?: string }
  | { kind: 'plane'; feature: Id };

/** A face or an edge of the part, found again after the part is rebuilt: by where it was (its middle point, also
 *  as a fraction of the part's size, so that it is found when the part grows), its kind of curve or surface, and
 *  its direction (edges) or normal (faces). */
export interface TopoRef { at: [number, number, number]; rel?: [number, number, number]; dir?: [number, number, number]; kind?: string }

// ---------------------------------------------------------------- features

export type BodyOp = 'new' | 'join' | 'cut' | 'intersect';

export type Extent =
  | { kind: 'distance'; value: string }
  | { kind: 'symmetric'; value: string }
  | { kind: 'two'; value: string; value2: string }
  | { kind: 'through' };

interface FeatBase { id: Id; name: string; suppressed?: boolean }

export type Feature =
  | (FeatBase & { type: 'sketch'; plane: PlaneRef; geom: SkGeom[]; cons: SkCons[] })
  | (FeatBase & { type: 'extrude'; sketch: Id; profiles?: number[]; extent: Extent; op: BodyOp; taper?: string; flip?: boolean })
  | (FeatBase & { type: 'revolve'; sketch: Id; profiles?: number[]; axis: Id | 'X' | 'Y'; angle: string; op: BodyOp })
  | (FeatBase & { type: 'sweep'; sketch: Id; profiles?: number[]; path: Id; op: BodyOp })
  | (FeatBase & { type: 'loft'; sketches: Id[]; op: BodyOp; ruled?: boolean })
  | (FeatBase & { type: 'fillet'; edges: TopoRef[]; radius: string })
  | (FeatBase & { type: 'chamfer'; edges: TopoRef[]; distance: string })
  | (FeatBase & { type: 'shell'; faces: TopoRef[]; thickness: string })
  /** Holes at the points of a sketch, into the part. */
  | (FeatBase & { type: 'hole'; sketch: Id; diameter: string; depth: string | 'through'; kind: 'simple' | 'counterbore' | 'countersink'; cbDiameter?: string; cbDepth?: string; csAngle?: string })
  | (FeatBase & { type: 'pattern'; kind: 'linear' | 'circular'; features: Id[]; count: string; spacing?: string; direction?: 'X' | 'Y' | 'Z'; count2?: string; spacing2?: string; direction2?: 'X' | 'Y' | 'Z'; axis?: 'X' | 'Y' | 'Z'; angle?: string })
  | (FeatBase & { type: 'mirror'; features: Id[]; plane: PlaneRef })
  | (FeatBase & { type: 'plane'; base: PlaneRef; offset: string })
  /** A ready-made solid: box, cylinder, sphere, torus, cone (sizes as expressions, placed on a plane). */
  | (FeatBase & { type: 'primitive'; shape: 'box' | 'cylinder' | 'sphere' | 'torus' | 'cone'; plane: PlaneRef; at: [string, string]; size: Record<string, string>; op: BodyOp })
  /** A standard part made from a few numbers (gear, bolt, nut, washer, bearing, pulley, shaft). */
  | (FeatBase & { type: 'standard'; part: string; params: Record<string, string>; plane: PlaneRef; at: [string, string]; op: BodyOp })
  /** Solids read from a STEP, IGES or STL file (an asset of the exhibit). */
  | (FeatBase & { type: 'import'; asset: Id; op: BodyOp });

export type FeatureType = Feature['type'];

export interface MechPart {
  id: Id;
  kind: 'part';
  name: string;
  unit: MechUnit;
  params: MechParam[];
  material: MechMaterial;
  features: Feature[];
  /** The timeline's marker: features after this index are not built (editing history). */
  rollback?: number | null;
  /** Shown colour, when not the material's. */
  color?: string;
  /** For a bill of materials. */
  partNo?: string;
  description?: string;
}

// ---------------------------------------------------------------- assemblies

export type JointKind = 'rigid' | 'revolute' | 'slider' | 'cylindrical' | 'ball' | 'planar';

/** A place on a component where joints attach: a point and its axes (component coordinates). */
export interface JointOrigin { at: [number, number, number]; z: [number, number, number]; x: [number, number, number] }

export interface Component {
  id: Id;
  name: string;
  /** The part it is an instance of. */
  part: Id;
  /** Placement of a grounded component, or before joints move it: [x, y, z, rx, ry, rz] (mm, degrees). */
  place: [number, number, number, number, number, number];
  grounded?: boolean;
  hidden?: boolean;
}

/** Joins a child component to a parent: the child's origin goes onto the parent's, then moves by the joint's value. */
export interface Joint {
  id: Id;
  name: string;
  kind: JointKind;
  parent: Id;
  child: Id;
  a: JointOrigin;
  b: JointOrigin;
  /** Current value (degrees for turning, mm for sliding); limits; the drive for motion studies. */
  value: number;
  value2?: number;
  min?: number;
  max?: number;
  /** Joint motion linked to another joint: gears (ratio), rack and pinion (mm per degree); offset added (meshing
   *  gears: half a tooth so the teeth fall into the gaps). */
  link?: { joint: Id; ratio: number; offset?: number };
  /** Its value is found by the mechanism: joints that close a loop (a four-bar linkage, a crank and slider) hold
   *  the assembly together, and solved joints move so that they can. */
  solved?: boolean;
  /** The two origins' Z axes point the same way (by default they face each other, as faces that meet). */
  flip?: boolean;
}

export interface MechAssembly {
  id: Id;
  kind: 'assembly';
  name: string;
  unit: MechUnit;
  params: MechParam[];
  components: Component[];
  joints: Joint[];
  /** Motion study: joint values over time (seconds). */
  motion?: { duration: number; tracks: { joint: Id; keys: [number, number][] }[] };
}

// ---------------------------------------------------------------- drawings (2D drafting)

export type DraftEntity =
  | { id: Id; layer: Id; type: 'line'; a: [number, number]; b: [number, number] }
  | { id: Id; layer: Id; type: 'polyline'; pts: [number, number][]; closed?: boolean; bulges?: number[] }
  | { id: Id; layer: Id; type: 'circle'; c: [number, number]; r: number }
  | { id: Id; layer: Id; type: 'arc'; c: [number, number]; r: number; a0: number; a1: number }
  | { id: Id; layer: Id; type: 'ellipse'; c: [number, number]; rx: number; ry: number; rot: number }
  | { id: Id; layer: Id; type: 'spline'; pts: [number, number][]; closed?: boolean }
  | { id: Id; layer: Id; type: 'text'; at: [number, number]; text: string; height: number; rot: number; align?: 'left' | 'center' | 'right' }
  | { id: Id; layer: Id; type: 'dim'; kind: 'linear' | 'aligned' | 'radius' | 'diameter' | 'angle'; pts: [number, number][]; text?: string; horizontal?: boolean }
  | { id: Id; layer: Id; type: 'hatch'; loops: [number, number][][]; pattern: 'solid' | 'lines' | 'cross' | 'brick' | 'dots'; scale: number; angle: number }
  | { id: Id; layer: Id; type: 'insert'; block: Id; at: [number, number]; scale: number; rot: number }
  /** A view of a part or an assembly: its edges as seen from a direction, at a scale (projected when built). */
  | { id: Id; layer: Id; type: 'view'; source: Id; dir: 'front' | 'top' | 'right' | 'left' | 'back' | 'bottom' | 'iso'; at: [number, number]; scale: number; hidden?: boolean }
  /** A bill of materials table for an assembly. */
  | { id: Id; layer: Id; type: 'bom'; source: Id; at: [number, number]; height: number };

export interface DraftLayer { id: Id; name: string; color: string; visible: boolean; locked: boolean; lineweight: number; linetype: 'continuous' | 'dashed' | 'center' | 'hidden' }

export interface DraftBlock { id: Id; name: string; base: [number, number]; entities: DraftEntity[] }

export interface MechDrawing {
  id: Id;
  kind: 'drawing';
  name: string;
  unit: MechUnit;
  layers: DraftLayer[];
  entities: DraftEntity[];
  blocks: DraftBlock[];
  /** The sheet the drawing prints on (mm) and its title block fields. */
  sheet?: { w: number; h: number; title: string; drawnBy: string; scale: string; number: string; date?: string };
  dimStyle?: { textHeight: number; arrow: number; decimals: number };
}

export type MechDoc = MechPart | MechAssembly | MechDrawing;

// ---------------------------------------------------------------- helpers

export const featureLabel: Record<FeatureType, string> = {
  sketch: 'Sketch', extrude: 'Extrude', revolve: 'Revolve', sweep: 'Sweep', loft: 'Loft', fillet: 'Fillet',
  chamfer: 'Chamfer', shell: 'Shell', hole: 'Hole', pattern: 'Pattern', mirror: 'Mirror', plane: 'Plane',
  primitive: 'Primitive', standard: 'Standard part', import: 'Import',
};

export function newPart(name = 'Part'): MechPart {
  return { id: newId('MP'), kind: 'part', name, unit: 'mm', params: [], material: MATERIALS[2], features: [] };
}

export function newAssembly(name = 'Assembly'): MechAssembly {
  return { id: newId('MA'), kind: 'assembly', name, unit: 'mm', params: [], components: [], joints: [] };
}

export const DEFAULT_LAYERS = (): DraftLayer[] => [
  { id: '0', name: '0', color: '#e6edf3', visible: true, locked: false, lineweight: 0.25, linetype: 'continuous' },
  { id: 'L-outline', name: 'Outline', color: '#e6edf3', visible: true, locked: false, lineweight: 0.5, linetype: 'continuous' },
  { id: 'L-hidden', name: 'Hidden', color: '#8b949e', visible: true, locked: false, lineweight: 0.25, linetype: 'hidden' },
  { id: 'L-centre', name: 'Centre lines', color: '#3fb950', visible: true, locked: false, lineweight: 0.18, linetype: 'center' },
  { id: 'L-dims', name: 'Dimensions', color: '#58a6ff', visible: true, locked: false, lineweight: 0.18, linetype: 'continuous' },
  { id: 'L-text', name: 'Text', color: '#d29922', visible: true, locked: false, lineweight: 0.18, linetype: 'continuous' },
  { id: 'L-hatch', name: 'Hatching', color: '#bc8cff', visible: true, locked: false, lineweight: 0.13, linetype: 'continuous' },
];

export function newDrawing(name = 'Drawing'): MechDrawing {
  return {
    id: newId('MD'), kind: 'drawing', name, unit: 'mm', layers: DEFAULT_LAYERS(), entities: [], blocks: [],
    sheet: { w: 420, h: 297, title: name, drawnBy: '', scale: '1:1', number: '' }, dimStyle: { textHeight: 3.5, arrow: 3, decimals: 1 },
  };
}

export function partFeature<T extends FeatureType>(p: MechPart, id: Id): Extract<Feature, { type: T }> | null {
  return (p.features.find((f) => f.id === id) as Extract<Feature, { type: T }>) ?? null;
}
