// The exhibit document: the single source of truth for what an exhibit contains.
// Studio edits it, the Rust core runs its behaviour, and the renderer draws it.
// Format "openexhibit" version 2 (0.3 projects are converted by shared/import03.ts).

export const FORMAT = 'openexhibit';
export const VERSION = 2;

export type Id = string;
export type Vec2 = [number, number];
export type Vec3 = [number, number, number];
/** x, y, width, height */
export type Rect = [number, number, number, number];
/** Text that may be translated: a plain string, or one string per language code. */
export type I18n = string | Record<string, string>;

export interface Exhibit {
  format: typeof FORMAT;
  version: number;
  id: string;
  title: string;
  /** Content languages; the first is the default. */
  languages: string[];
  assets: Record<Id, Asset>;
  screens: Screen[];
  scenes: Scene[];
  variables: Variable[];
  rules: Rule[];
  timelines: Timeline[];
  installation: Installation;
  devices: Device[];
  audience: { decks: Deck[] };
  booth: BoothSettings;
  settings: ExhibitSettings;
  plugins: Plugin[];
  /** Namespaced data kept for other tools. */
  extensions: Record<string, unknown>;
}

export interface ExhibitSettings {
  /** Reset the whole visit after this many idle seconds (0 = never). */
  idleSeconds: number;
  /** Timeline started when the exhibit starts and after each visit reset. */
  autoplay: Id;
  /** Hide the mouse pointer on exhibit outputs. */
  hideCursor: boolean;
}

// ---------------------------------------------------------------- assets

export type AssetKind = 'image' | 'video' | 'audio' | 'model' | 'font' | 'pdf' | 'web' | 'code' | 'data' | 'other';

export interface Asset {
  id: Id;
  name: string;
  /** Path relative to the exhibit folder, always under assets/. */
  path: string;
  kind: AssetKind;
  sha256: string;
  size: number;
  width?: number;
  height?: number;
  duration?: number;
}

// ---------------------------------------------------------------- screens and scenes

/**
 * A screen is a logical display with its own navigation: a kiosk, a projection wall, a globe.
 * Which physical monitors or projectors show it is decided by the installation's outputs.
 */
export interface Screen {
  id: Id;
  name: string;
  width: number;
  height: number;
  /** Scene shown when the exhibit starts and after a reset. */
  start: Id;
  /** Return to `idleScene` (or `start`) after this many seconds without input on this screen. */
  idleSeconds: number;
  idleScene?: Id;
  /** Content repeats horizontally (360° rings): blending and transitions wrap around. */
  wrap?: boolean;
}

export type TransitionType = 'cut' | 'fade' | 'slide-left' | 'slide-right' | 'slide-up' | 'slide-down' | 'zoom' | 'page-turn';
export interface Transition { type: TransitionType; duration: number }

export interface Scene {
  id: Id;
  name: string;
  width: number;
  height: number;
  background: string;
  layers: Layer[];
  /** Transition used when this scene opens. */
  transition: Transition;
  notes?: string;
}

export type LayerType =
  | 'text' | 'image' | 'video' | 'audio' | 'shape' | 'button' | 'slider' | 'toggle' | 'input'
  | 'drawing' | 'gallery' | 'gauge' | 'chart' | 'qr' | 'clock' | 'model' | 'globe' | 'solar'
  | 'particles' | 'fractal' | 'camera' | 'audience' | 'booth' | 'web' | 'plugin';

export interface Layer {
  /** Unique in the whole exhibit, so rules can name layers without their scene. */
  id: Id;
  type: LayerType;
  name: string;
  x: number;
  y: number;
  w: number;
  h: number;
  rotation: number;
  opacity: number;
  visible: boolean;
  locked: boolean;
  props: Record<string, any>;
  /** Actions run when a visitor presses this layer (buttons, images, shapes, text). */
  actions?: Action[];
}

// ---------------------------------------------------------------- behaviour

export interface Variable {
  name: string;
  value: Value;
  /** Keep the value across visit resets (counters, totals). */
  keep?: boolean;
}

export type Value = number | string | boolean | null | Value[];

/** Something that happens. Every trigger becomes an event `{ kind, source, value }`. */
export type Trigger =
  | { type: 'press'; layer: Id } // button or any pressable layer
  | { type: 'change'; layer: Id } // slider, toggle, text box, drawing submitted
  | { type: 'input'; channel: string } // hardware or sensor channel
  | { type: 'key'; key: string } // keyboard key (USB encoders, clickers)
  | { type: 'enter'; scene: Id } // a scene opens on any screen
  | { type: 'variable'; name: string } // a variable changes
  | { type: 'timer'; seconds: number; repeat: boolean } // after the exhibit starts
  | { type: 'cue'; timeline: Id; marker: string } // timeline marker reached
  | { type: 'end'; timeline: Id } // timeline finished
  | { type: 'idle'; screen: Id } // a screen went idle ('' = any)
  | { type: 'visit' } // a new visit starts (after reset)
  | { type: 'page'; } // a book page number arrives (sensor, markers, RFID)
  | { type: 'audience'; what: 'join' | 'answer' | 'slide' | 'end' }
  | { type: 'booth'; what: 'photo' | 'video' | 'person' | 'empty' }
  | { type: 'event'; name: string }; // custom event (emitted by rules, plug-ins, apps, OSC)

export type CompareOp = '==' | '!=' | '<' | '<=' | '>' | '>=' | 'contains' | 'between';

/** An operand: a literal, a variable `{ var }`, or the event's value `{ event: true }`. */
export type Operand = { value: Value } | { var: string } | { event: true };

export interface Condition {
  left: Operand;
  op: CompareOp;
  right: Operand;
  /** Upper bound for `between`. */
  right2?: Operand;
}

export type Action =
  | { type: 'goto'; scene: Id; screen?: Id } // screen omitted: where the event happened, else the scene's screen
  | { type: 'back'; screen?: Id }
  | { type: 'page'; delta: number; screen?: Id } // next/previous scene in the screen's scene order
  | { type: 'set'; var: string; value: Operand }
  | { type: 'add'; var: string; value: Operand }
  | { type: 'toggle'; var: string }
  | { type: 'random'; var: string; min: number; max: number; integer: boolean }
  | { type: 'push'; var: string; value: Operand; max?: number } // append to a list variable
  | { type: 'show' | 'hide'; layer: Id }
  | { type: 'play' | 'pause' | 'stop'; timeline: Id }
  | { type: 'seek'; timeline: Id; at: number }
  | { type: 'media'; layer: Id; command: 'play' | 'pause' | 'restart' }
  | { type: 'sound'; asset: Id; screen?: Id; volume?: number }
  | { type: 'emit'; event: string; value?: Operand }
  | { type: 'output'; channel: string; value: Operand }
  | { type: 'language'; lang: string }
  | { type: 'wait'; seconds: number }
  | { type: 'booth'; command: 'photo' | 'video' | 'next-background' | 'previous-background' | 'background'; value?: Operand }
  | { type: 'audience'; command: 'next' | 'previous' | 'reveal' | 'leaderboard' | 'start' | 'stop' }
  | { type: 'launch'; app: Id } // start an external application declared in plugins
  | { type: 'reset' }; // reset the visit

export interface Rule {
  id: Id;
  name: string;
  enabled: boolean;
  when: Trigger;
  if: Condition[];
  do: Action[];
}

export type Ease = 'linear' | 'smooth' | 'step' | 'in' | 'out';

export interface Keyframe { at: number; value: number; ease: Ease }
export interface Track {
  id: Id;
  layer: Id;
  property: 'x' | 'y' | 'w' | 'h' | 'rotation' | 'opacity' | 'scale';
  keys: Keyframe[];
}
export interface Cue { id: Id; at: number; actions: Action[]; label?: string }
export interface Marker { at: number; name: string }

export interface Timeline {
  id: Id;
  name: string;
  duration: number;
  loop: boolean;
  cues: Cue[];
  tracks: Track[];
  markers: Marker[];
}

// ---------------------------------------------------------------- installation

/** A computer in the installation. Each Runner plays the outputs of one node. */
export interface Node { id: Id; name: string }

export type SurfaceShape = 'plane' | 'cylinder' | 'sphere' | 'dome' | 'box' | 'mesh';

/**
 * A physical surface that projectors light. Its content comes from a screen, mapped by the
 * surface's own coordinates (`uv`) or by direction from the viewer (`equirect`, `fisheye`).
 */
export interface Surface {
  id: Id;
  name: string;
  shape: SurfaceShape;
  /** Metres. plane: width × height; box: width × height × depth. */
  width: number;
  height: number;
  depth: number;
  /** cylinder, sphere, dome radius in metres. */
  radius: number;
  /** cylinder angular coverage in degrees (360 = full ring); dome coverage (180 = hemisphere). */
  arc: number;
  /** dome tilt in degrees. */
  tilt: number;
  /** box faces present (room walls), in order front, right, back, left, floor, ceiling. */
  faces: boolean[];
  /** mesh asset (OBJ, GLB or glTF with UVs) for shape 'mesh'. */
  mesh?: Id;
  position: Vec3;
  /** Euler angles in degrees, applied Y, X, Z. */
  rotation: Vec3;
  /** Which way content faces: outside (globes, objects) or inside (domes, rooms, cycloramas). */
  side: 'outside' | 'inside';
  content: { screen: Id; mapping: 'uv' | 'equirect' | 'fisheye' };
}

/** A virtual projector used for 3D mapping. Throw ratio = distance ÷ image width. */
export interface Projector {
  position: Vec3;
  target: Vec3;
  up: Vec3;
  throw: number;
  /** Lens shift as a fraction of image width and height. */
  shift: Vec2;
}

export interface Warp {
  /** Corner pin in output pixels normalised to 0..1: top-left, top-right, bottom-right, bottom-left. */
  corners: [Vec2, Vec2, Vec2, Vec2];
  /** Smooth grid of offsets on top of the corner pin (cols × rows points, row by row). */
  grid: { cols: number; rows: number; offsets: Vec2[] };
}

export interface Blend {
  /** auto: weights from overlaps with every other output; manual: edge feathers; off. */
  mode: 'auto' | 'manual' | 'off';
  /** Outputs blend only with outputs in the same group ('' = all outputs of the same content). */
  group: string;
  /** Outputs in the same stack light the same area at full power (brightness stacking). */
  stack: string;
  /** Manual feather widths (left, right, top, bottom) as fractions of the output's view. */
  edges: [number, number, number, number];
  /** Feather width for auto mode, as a fraction of the overlap (1 = whole overlap). */
  feather: number;
  /** Shape of the blend curve: 1 linear, 2 smooth S-curve (Bourke), higher = steeper middle. */
  curve: number;
  /** Projector gamma used to turn light weights into pixel values. */
  gamma: number;
}

export interface Mask {
  id: Id;
  /** Polygon in output pixels normalised to 0..1. */
  points: Vec2[];
  feather: number;
  /** Invert: keep only the inside. */
  invert: boolean;
}

export interface ColorCorrection {
  brightness: number; // -1..1
  contrast: number; // 0..2
  saturation: number; // 0..2
  gamma: number; // 0.2..5
  gain: Vec3; // per-channel multiplier
  /** Black level lift added where fewer projectors overlap (0..0.2), set per installation. */
  blackLift: number;
}

export type OutputSource =
  | { type: 'screen'; screen: Id; view: Rect } // view rectangle in screen UV (0..1), may extend past 1 on wrapping screens
  | { type: 'surface'; surface: Id; projector: Projector }
  | { type: 'app'; app: Id } // an external application placed on this display
  | { type: 'pattern'; pattern: Pattern };

export type Pattern = 'grid' | 'bars' | 'white' | 'black' | 'gradient' | 'checker' | 'id' | 'markers';

export interface DisplayBinding {
  /** Monitor name reported by the operating system (e.g. "HDMI-1", "\\\\.\\DISPLAY2"). */
  monitor: string;
  /** Fallback: monitor index on that computer. -1 = not bound (opens in a window). */
  index: number;
  /** Part of the monitor in pixels (x, y, w, h); empty = the whole monitor. */
  region: number[];
}

export interface Output {
  id: Id;
  name: string;
  node: Id;
  kind: 'monitor' | 'touch' | 'projector' | 'led';
  display: DisplayBinding;
  /** Raster size in pixels (the projector's native resolution). */
  resolution: Vec2;
  rotation: 0 | 90 | 180 | 270;
  flipX: boolean;
  flipY: boolean;
  source: OutputSource;
  warp: Warp;
  blend: Blend;
  masks: Mask[];
  color: ColorCorrection;
  /** Visitors can touch or click this output. */
  touch: boolean;
  /** This output plays the screen's sound. */
  audio: boolean;
}

export interface Installation {
  /** Template it started from (informational). */
  template: string;
  nodes: Node[];
  surfaces: Surface[];
  outputs: Output[];
  /** Viewer position (metres) for direction-mapped content in domes, rooms and rings. */
  viewer: Vec3;
}

// ---------------------------------------------------------------- hardware

export type Transport = 'serial' | 'mqtt' | 'osc' | 'artnet' | 'sacn' | 'modbus' | 'midi' | 'hid' | 'firmata' | 'tcp' | 'udp' | 'vision' | 'virtual';
export type Protocol = 'oes1' | 'lines' | 'csv' | 'jsonl' | 'firmata' | 'binary';

export interface Channel {
  name: string;
  direction: 'in' | 'out';
  /** Optional per-transport address: pin, register, DMX slot, OSC path, MIDI cc, HID offset… */
  address?: string;
  min: number;
  max: number;
  /** Input conditioning. */
  scale?: number;
  offset?: number;
  smooth?: number;
  debounceMs?: number;
}

/** A logical device in the exhibit. Ports, hosts and passwords belong to the site, not the exhibit. */
export interface Device {
  id: Id;
  name: string;
  transport: Transport;
  protocol: Protocol;
  node: Id;
  channels: Channel[];
  /** Default connection settings (the Runner's site settings override them). */
  settings: Record<string, string | number | boolean>;
}

// ---------------------------------------------------------------- live audience

export type SlideType =
  | 'content' | 'choice' | 'multi' | 'image-choice' | 'type' | 'number' | 'order' | 'match' | 'categorise'
  | 'pin' | 'poll' | 'wordcloud' | 'scale' | 'ranking' | 'ideas' | 'qa' | 'spinner';

export interface Slide {
  id: Id;
  type: SlideType;
  title: string;
  body?: string;
  image?: Id;
  /** Options, with `correct` marking right answers on scored types; images for image-choice. */
  options?: { text: string; correct?: boolean; image?: Id }[];
  /** type: accepted answers; number: [answer, tolerance]; order: correct order; match: pairs; categorise: groups. */
  accepted?: string[];
  answer?: number;
  tolerance?: number;
  pairs?: [string, string][];
  groups?: { name: string; items: string[] }[];
  /** pin: target region on the image (normalised x, y, radius). */
  target?: [number, number, number];
  /** scale: statements rated from 1 to `max`. */
  statements?: string[];
  max?: number;
  labels?: [string, string];
  /** spinner entries (empty = participant names). */
  entries?: string[];
  removeWinner?: boolean;
  /** ideas: how many ideas per person; voting on. */
  limit?: number;
  voting?: boolean;
  seconds: number; // 0 = untimed
  points: number;
  /** Show results while answers come in (opinion slides). */
  live?: boolean;
  explanation?: string;
  notes?: string;
  layout?: 'title' | 'statement' | 'text-image' | 'image';
}

export interface Deck {
  id: Id;
  title: string;
  slides: Slide[];
  settings: {
    teams: string[];
    leaderboard: 'each' | 'end' | 'never';
    speedBonus: boolean;
    anonymous: boolean;
    reactions: boolean;
    qa: boolean;
    selfPaced: boolean;
    theme: 'dark' | 'light';
  };
}

// ---------------------------------------------------------------- green screen booth

export interface BoothSettings {
  enabled: boolean;
  /** Screen that shows the booth scene and gets the countdown, flash and QR panel. */
  screen: Id;
  photo: boolean;
  video: boolean;
  countdown: number;
  videoSeconds: number;
  /** Minutes before visitor files are deleted. */
  keepMinutes: number;
  /** Image layers used as switchable backgrounds, in order. */
  backgrounds: Id[];
  /** Change background when nobody is in front of the camera (seconds, 0 = never). */
  idleCycle: number;
  title: I18n;
}

// ---------------------------------------------------------------- extension points

/** Plug-in layers (ES modules drawing into a canvas), web interactives and external apps. */
export interface Plugin {
  id: Id;
  name: string;
  kind: 'layer' | 'web' | 'app';
  /** layer: JS module asset; web: HTML asset (index.html inside a folder asset); app: command line. */
  asset?: Id;
  command?: string;
  args?: string[];
  config?: Record<string, unknown>;
}

// ---------------------------------------------------------------- helpers

export function text(value: I18n | undefined, lang: string, fallback = ''): string {
  if (value == null) return fallback;
  if (typeof value === 'string') return value;
  return value[lang] ?? Object.values(value)[0] ?? fallback;
}

let counter = 0;
/** Short unique id with a readable prefix (L for layers, S for scenes …). */
export function newId(prefix: string): Id {
  counter = (counter + 1) % 1296;
  return prefix + Date.now().toString(36).slice(-6) + counter.toString(36).padStart(2, '0') + Math.floor(Math.random() * 1296).toString(36);
}

export function clone<T>(v: T): T {
  return structuredClone(v);
}
