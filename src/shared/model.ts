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
  // ---- 2.0 (optional in files; normalize() fills them)
  /** VJ mixer compositions (decks of clips on layers, effects, crossfader, tempo). */
  compositions?: Composition[];
  /** MIDI, OSC, keyboard and channel mappings to live parameters and actions. */
  controls?: ControlMapping[];
  /** Node networks (texture, channel, geometry, data, material and component operators). */
  networks?: Network[];
  /** Electronics-only exhibits: a board, its parts and wires, and the program it runs. */
  circuits?: Circuit[];
  /** Vector animations made in the animation editor (or imported from SWF). */
  animations?: Animation[];
  /** Diorama designs: printable modular kits and museum scene dioramas. */
  dioramas?: Diorama[];
  /** Outside data read by the exhibit (web APIs, feeds, files, MQTT, incoming webhooks). */
  data?: { sources: DataSource[] };
  /** Imported ISF and Shadertoy shaders: mixer effects and sources, node operators. */
  shaders?: LiveShader[];
  /** Live video sent to other programs and computers (OMT, NDI, Spout, Syphon, virtual camera, WebRTC). */
  streams?: VideoStream[];
  /** DMX lighting: LED strips, matrices and lights that take their colours from a picture (Art-Net, sACN). */
  lighting?: Lighting;
  /** Creative-coding sketches (p5.js): scene layers and mixer clips. */
  sketches?: Sketch[];
  /** Hologram content: Pepper's ghost, pyramids, LED fans, light-field quilts, holographic gauze. */
  holograms?: Hologram[];
  /** Show control: cue lists with GO (sound, video, text, fades, lights, network, MIDI, exhibit actions). */
  cueLists?: ShowCueList[];
  /** 2D physics sandboxes: scenes visitors build and run (shapes, hinges, springs, water, lasers, graphs). */
  sandboxes?: Sandbox[];
  /** Virtual tours: 360° panoramas linked by hotspots, with floor plans, sounds and a skin. */
  tours?: Tour[];
  /** Planetarium skies: stars, constellations, planets, Milky Way for a time and place; shows; dome masters. */
  skies?: Sky[];
  /** Fulldome masters of skies, 360° pictures and videos, and 3D scenes. */
  domes?: Dome[];
  /** Animatronics: figures moved by servos, steppers and DMX, animated on curves (with sound and lip-sync). */
  motions?: MotionRig[];
  /** 2.0: augmented reality — pictures (panels, artworks) that phones and cameras recognise, with content on them. */
  arExperiences?: ArExperience[];
  /** 2.0: visitor passports — cards, NFC tags or phones stamped at stations, with points, badges and a take-home page. */
  passport?: PassportConfig;
  /** 2.0: stories — the people, places, objects and events of an exhibition, with a wiki, maps, timelines, family
   *  trees and relationship graphs that kiosks can explore. */
  stories?: Story[];
  /** Design documents: vector drawings and page layouts for print and screens (Design workspace). */
  designs?: import('./design').DesignDoc[];
  /** Mechanics: parts (sketches and features), assemblies (parts joined by joints) and 2D drawings. */
  mechanics?: import('./mech').MechDoc[];
  /** Floor plans, diagrams and schedules (Planner workspace). */
  planner?: import('./planner').PlannerDoc[];
  /** Films: media pools, timelines, grades, mixes and renders (Film workspace). */
  films?: import('./film').Film[];
}

// ---------------------------------------------------------------- 2.0: show control (cue lists)

export type ShowCueType =
  | 'group' | 'audio' | 'video' | 'text' | 'fade' | 'light' | 'network' | 'midi' | 'timecode' | 'script' | 'exhibit' | 'wait' | 'memo' | 'theatre'
  | 'start' | 'stop' | 'pause' | 'load' | 'reset' | 'goto' | 'target' | 'arm' | 'disarm' | 'devamp';

export type CueContinue = 'none' | 'auto-continue' | 'auto-follow';

/** What a 4D theatre (5Dx Control Server) is told: play a programme (by its code), pause … black screens on or off. */
export type TheatreCommand = 'play' | 'pause' | 'resume' | 'stop' | 'restart' | 'sync' | 'black';

export interface CueTriggers {
  /** A key on the operator's keyboard ("F1", "a", "Space" …) that starts this cue. */
  hotkey?: string;
  /** MIDI: note on, control change or program change (channel 1–16, number 0–127, value: any when absent). */
  midi?: { kind: 'note' | 'cc' | 'pc'; channel: number; number: number; value?: number };
  /** An OSC address that starts it. */
  osc?: string;
  /** Show timecode position (seconds) at which it starts. */
  timecode?: number;
  /** Time of day (HH:MM or HH:MM:SS) at which it starts, every day. */
  wallclock?: string;
  /** An exhibit event (rules' "send event") that starts it. */
  event?: string;
}

export interface CueLightLevel {
  universe: number;
  /** 1–512. */
  channel: number;
  /** 0–100 (%). */
  value: number;
  /** What it is (a fixture's channel), for people reading the cue. */
  label?: string;
}

export interface ShowCue {
  id: Id;
  type: ShowCueType;
  /** Cue number as people say it ("1", "12.5", "A"); may be empty. */
  number: string;
  name: string;
  color?: string;
  notes?: string;
  /** Disarmed cues keep their waits and continue modes but do nothing. */
  armed?: boolean;
  flagged?: boolean;
  /** Seconds before the action starts, the action's length (waits, fades, lights, stills, text) and after it starts. */
  preWait: number;
  duration?: number;
  postWait: number;
  continue: CueContinue;
  /** The cue a fade or control cue acts on. */
  target?: Id;
  triggers?: CueTriggers;
  // group
  mode?: 'timeline' | 'first-enter' | 'first-go' | 'random' | 'playlist';
  children?: ShowCue[];
  loop?: boolean;
  // audio, video (and pictures), text
  asset?: Id;
  /** dB (0 = as recorded, −60 = silent). */
  level?: number;
  /** −1 (left) … 1 (right). */
  pan?: number;
  rate?: number;
  /** Times it plays (0 = forever, until devamped or stopped). */
  loops?: number;
  /** In and out points (s; end 0 = the end). */
  start?: number;
  end?: number;
  fadeIn?: number;
  fadeOut?: number;
  /** Audio output device of the computer playing it ('' = the default). */
  device?: string;
  // video and text: where they show
  screen?: Id;
  fill?: 'fit' | 'fill' | 'stretch';
  /** Centre offset in screen pixels, size (1 = as filled), turn, opacity. */
  x?: number;
  y?: number;
  scale?: number;
  rotation?: number;
  opacity?: number;
  /** Stacking among cue pictures on a screen (higher on top). */
  z?: number;
  text?: string;
  font?: string;
  size?: number;
  textColor?: string;
  // fade: where the target's values go
  fade?: { level?: number; pan?: number; opacity?: number; x?: number; y?: number; scale?: number; stopWhenDone?: boolean; curve?: 'linear' | 's-curve' | 'exponential' };
  // light
  levels?: CueLightLevel[];
  // network
  net?: { kind: 'osc' | 'udp' | 'tcp' | 'http'; host?: string; port?: number; address?: string; args?: (number | string | boolean)[]; data?: string; url?: string; method?: string; body?: string };
  // 4D theatre (a 5Dx Control Server device in Hardware)
  theatre?: { device: Id; command: TheatreCommand; code?: number; on?: boolean };
  // MIDI
  midi?: { port?: string; kind: 'note-on' | 'note-off' | 'cc' | 'pc' | 'msc' | 'sysex'; channel?: number; number?: number; value?: number; msc?: { device: number; command: 'go' | 'stop' | 'resume' | 'load' | 'all-off' | 'reset'; cue?: string; list?: string }; sysex?: string };
  // timecode
  tc?: { op: 'start' | 'stop' | 'locate'; at?: number };
  // script (runs in the exhibit's main page)
  code?: string;
  // exhibit actions
  actions?: Action[];
  // target cue: the new target given to `target`
  newTarget?: Id;
  // load: where to load to (s)
  loadAt?: number;
}

export interface ShowCueList {
  id: Id;
  name: string;
  cues: ShowCue[];
  /** Seconds panic takes to fade everything out. */
  panic?: number;
  /** GO presses closer together than this (s) count once. */
  doubleGo?: number;
}

// ---------------------------------------------------------------- 2.0: virtual tours

/** A view direction in degrees: pan (0 the picture's middle, + to the right), tilt (+ up), field of view. */
export interface TourView {
  pan: number;
  tilt: number;
  fov: number;
}

export type TourAction =
  | { type: 'node'; node: Id; /** Where to look on arrival ('keep': the same way, turned by the nodes' north). */ view?: TourView | 'keep' }
  | { type: 'info'; image?: Id; video?: Id }
  | { type: 'url'; url: string }
  | { type: 'sound'; asset: Id }
  | { type: 'exhibit'; actions: Action[] }
  | { type: 'none' };

/** A place in a panorama visitors can tap: a point (with an icon) or an area (a polygon on the sphere). */
export interface TourHotspot {
  id: Id;
  kind: 'point' | 'polygon';
  title: string;
  text?: string;
  pan: number;
  tilt: number;
  /** polygon: corners (pan, tilt). */
  points?: [number, number][];
  action: TourAction;
  style?: { icon?: 'arrow' | 'info' | 'dot' | 'image' | 'none'; color?: string; size?: number; image?: Id; label?: 'always' | 'hover' | 'never' };
}

/** A sound coming from a direction (louder when looking at it). */
export interface TourSound {
  id: Id;
  asset: Id;
  pan: number;
  tilt: number;
  volume: number;
  /** 0: heard the same all round … 1: only when looking straight at it. */
  focus: number;
  loop: boolean;
}

export interface TourNode {
  id: Id;
  title: string;
  description?: string;
  /** An equirectangular (2:1) picture or 360° video. */
  asset: Id;
  view: TourView;
  limits?: { fovMin?: number; fovMax?: number; tiltMin?: number; tiltMax?: number; panMin?: number; panMax?: number };
  /** Which way north is in the panorama (pan, degrees), for the floor plan's radar and 'keep' links. */
  north?: number;
  /** Where it is on a floor plan (0–1 of the plan picture). */
  plan?: { id: Id; x: number; y: number };
  hotspots: TourHotspot[];
  sounds?: TourSound[];
  ambient?: { asset: Id; volume: number };
}

export interface TourPlan {
  id: Id;
  name: string;
  asset: Id;
}

export type TourSkinAction = 'prev' | 'next' | 'autorotate' | 'fullscreen' | 'zoom-in' | 'zoom-out' | 'map' | 'info' | 'sound' | 'home' | 'vr' | 'gyro' | 'projection';

/** How the panorama is drawn on the screen: normal, little planet (stereographic) or fisheye. */
export type TourProjection = 'rectilinear' | 'stereographic' | 'fisheye';

/** A part of the tour's skin (its controls over the panorama). */
export interface TourSkinElement {
  id: Id;
  kind: 'button' | 'title' | 'thumbs' | 'map' | 'compass' | 'text';
  /** Corner or edge it keeps to, and its offset and size there (pixels at 1080 high). */
  anchor: 'tl' | 'tc' | 'tr' | 'ml' | 'mc' | 'mr' | 'bl' | 'bc' | 'br';
  x: number;
  y: number;
  w: number;
  h: number;
  action?: TourSkinAction;
  label?: string;
  icon?: string;
  text?: string;
}

export interface Tour {
  id: Id;
  name: string;
  nodes: TourNode[];
  start: Id;
  plans: TourPlan[];
  transition: { kind: 'cut' | 'cross' | 'zoom' | 'fade'; duration: number; color?: string };
  /** Turning by itself after `delay` seconds without visitors (degrees a second; 0: never); with `tour` it moves on
   * to the next place after `dwell` seconds. */
  autorotate: { speed: number; delay: number; tour: boolean; dwell: number };
  skin: { elements: TourSkinElement[]; color: string; accent: string };
  controls: { gyro: boolean; vr: boolean; inertia: boolean; invert?: boolean };
  /** Back to the start after this long without visitors (s; 0 never). */
  resetAfter?: number;
  /** How the panoramas are drawn (normal when not set); the skin's projection button switches. */
  projection?: TourProjection;
  /** A little planet at the start that unrolls into the start view. */
  intro?: 'none' | 'little-planet';
}

// ---------------------------------------------------------------- 2.0: sky (planetarium) and fulldome

export type SkyProjectionName = 'perspective' | 'stereographic' | 'fisheye' | 'equal-area' | 'orthographic' | 'cylinder' | 'mercator';

/** What a sky shows. */
export interface SkyLook {
  stars: boolean;
  /** Star sizes and brightness (1 normal); the faintest stars shown (magnitude; 0: as the sky allows). */
  starScale: number;
  starBright: number;
  magLimit: number;
  twinkle: number;
  starNames: boolean;
  constellationLines: boolean;
  constellationNames: boolean;
  constellationBounds: boolean;
  planets: boolean;
  planetNames: boolean;
  dsos: boolean;
  dsoNames: boolean;
  /** Milky Way brightness (0 none, 1 normal). */
  milkyWay: number;
  atmosphere: boolean;
  ground: boolean;
  cardinal: boolean;
  gridAzimuthal: boolean;
  gridEquatorial: boolean;
  ecliptic: boolean;
  equator: boolean;
  meridian: boolean;
  horizonLine: boolean;
  /** Bortle scale 1 (dark site) – 9 (city centre). */
  lightPollution: number;
  refraction: boolean;
  /** Everything in red, for dark-adapted eyes. */
  nightMode: boolean;
  /** Text size (1 normal). */
  labelScale: number;
  lineWidth: number;
}

export interface SkyPlace {
  name: string;
  lat: number;
  lon: number;
  /** Metres. */
  elevation: number;
  /** Hours ahead of UTC, for dates and times shown (5.5 in India). */
  utcOffset: number;
}

/** Where the view looks: azimuth (from north towards east), altitude and field of view (degrees). */
export interface SkyView {
  az: number;
  alt: number;
  fov: number;
}

/** A step of a planetarium show. */
export interface SkyStep {
  id: Id;
  title: string;
  /** Seconds before the next step (0: waits for a tap, GO or the next-step action). */
  duration: number;
  /** Seconds the move to this step's view (and a time jump) takes. */
  move: number;
  /** Set the clock to this date and time (ISO, UTC)… */
  date?: string;
  /** …or move it on by this many hours. */
  advance?: number;
  /** Time speed from this step (1 real time, 0 stopped, 3600 an hour a second). */
  rate?: number;
  view?: SkyView;
  /** Look at (and follow) this: a planet, star, constellation or deep-sky object, by name. */
  target?: string;
  place?: SkyPlace;
  look?: Partial<SkyLook>;
  caption?: string;
  /** A sound played when the step starts. */
  sound?: Id;
}

export interface Sky {
  id: Id;
  name: string;
  place: SkyPlace;
  /** The clock: now (the computer's) or from a date; `rate` how fast it runs (1 real time). */
  time: { mode: 'now' | 'set'; date: string; rate: number };
  view: SkyView;
  projection: SkyProjectionName;
  /** A dome master: fisheye looking up, the front at the bottom. */
  dome: { on: boolean; fov: number; tilt: number; front: number };
  look: SkyLook;
  /** A panorama of the surroundings with a transparent sky; north: the azimuth of the picture's middle. */
  landscape?: { asset: Id; north: number };
  steps: SkyStep[];
  show: { autoplay: boolean; loop: boolean };
  /** Visitors' controls: drag and zoom, tap for information, buttons; back to the start after a while. */
  kiosk: { interactive: boolean; info: boolean; buttons: boolean; resetAfter: number };
}

/** A fulldome master (fisheye) of a sky, a 360° picture or video, or a 3D model scene seen from inside. */
export interface Dome {
  id: Id;
  name: string;
  source: { kind: 'sky'; sky: Id } | { kind: 'panorama'; asset: Id } | { kind: 'model'; asset: Id; camera?: string; animation?: string };
  /** Dome field of view (degrees, 180 a hemisphere), tilt of the dome (degrees) and turn (degrees). */
  fov: number;
  tilt: number;
  turn: number;
  /** Turning by itself (degrees a second). */
  spin: number;
  /** Black outside the circle. */
  mask: boolean;
  /** Where a model scene is seen from (when it has no camera) and its height (metres). */
  eye?: [number, number, number];
}

// ---------------------------------------------------------------- 2.0: motion (animatronics)

/** What drives motors: a board with the ExhibitMotion firmware (servos on pins, PCA9685 boards, steppers, PWM and
 *  digital outputs), a Pololu Maestro servo controller, channels of a DMX universe, or nothing (on screen only). */
export interface MotionController {
  id: Id;
  name: string;
  kind: 'board' | 'maestro' | 'dmx' | 'virtual';
  /** Serial port and speed (board, maestro). */
  port: string;
  baud: number;
  /** DMX: universe, Art-Net or sACN, and where packets go ('' broadcast / multicast). */
  universe?: number;
  protocol?: 'artnet' | 'sacn';
  host?: string;
  /** Standalone export: the board (FQBN) the sketch is built for. */
  fqbn?: string;
}

export type MotionChannelKind = 'servo' | 'stepper' | 'pwm' | 'digital' | 'dmx' | 'dmx16';

/** A motor or an output, moved from 0 to 1 by the animation. */
export interface MotionChannel {
  id: Id;
  name: string;
  color: string;
  controller: Id;
  kind: MotionChannelKind;
  /** board: a pin (0–63) or a PCA9685 channel (64 + 16 × board + output); maestro: its channel; dmx: the address. */
  channel: number;
  /** Stepper: its direction pin (and enable pin, −1 none). */
  dirPin?: number;
  enablePin?: number;
  /** The output at 0 and at 1: servo pulse (µs), stepper position (steps), 0–255 (PWM, DMX), 0–65535 (16-bit DMX). */
  min: number;
  max: number;
  /** Where it rests (0–1): at the start, when homed and when nothing plays. */
  home: number;
  invert: boolean;
  /** At most this many units a second (0: no limit) — protects mechanisms. */
  speed: number;
  /** On the figure: a part (a node of the model) turning about or sliding along an axis, from (at 0) to (at 1), in
   *  degrees or millimetres. */
  part?: { node: string; motion: 'rotate' | 'slide'; axis: 'x' | 'y' | 'z'; from: number; to: number };
  /** Recording from a game controller's axis (−1…1 to 0…1). */
  input?: { gamepad: number; invert?: boolean };
}

/** A key of a curve: a time (s) and value (0–1); its handles (relative time and value) unless they are automatic. */
export interface MotionKey {
  t: number;
  v: number;
  /** auto: smooth, flat at peaks; free: the handles as set; linear: straight to the next key; step: holds until it. */
  mode?: 'auto' | 'free' | 'linear' | 'step';
  inT?: number;
  inV?: number;
  outT?: number;
  outV?: number;
}

export interface MotionTrack {
  channel: Id;
  keys: MotionKey[];
  mute?: boolean;
}

/** An animation of a rig: curves for its channels over time, with a sound to go with it. */
export interface MotionClip {
  id: Id;
  name: string;
  /** Seconds. */
  duration: number;
  loop: boolean;
  audio?: { asset: Id; offset: number; volume: number };
  tracks: MotionTrack[];
  markers?: { t: number; name: string }[];
}

export interface MotionRig {
  id: Id;
  name: string;
  /** The figure seen in Studio: a 3D model (its nodes are the parts channels move) or a built-in one. */
  model?: { asset?: Id; builtin?: 'head' | 'arm' };
  controllers: MotionController[];
  channels: MotionChannel[];
  clips: MotionClip[];
  /** Plays (looping) when nothing else does. */
  idle?: Id;
  /** Standalone export: buttons (pins to ground) that start clips. */
  triggers?: { pin: number; clip: Id }[];
  /** Standalone export: a DFPlayer Mini on these pins plays track n of a clip's sound (clip order, 1-based). */
  player?: { rx: number; tx: number };
}

// ---------------------------------------------------------------- 2.0: stories (worldbuilding for exhibitions)

/** A date that may be rough: a year (negative before the common era), maybe a month and a day. */
export interface StoryDate {
  y: number;
  m?: number;
  d?: number;
  /** "about" (c.). */
  approx?: boolean;
}

export interface StoryKindDef {
  id: string;
  name: string;
  icon: string;
  color: string;
  /** Extra facts every entry of this kind has (shown in its infobox). */
  fields: { key: string; label: string }[];
}

export interface StoryEntry {
  id: Id;
  kind: string;
  name: string;
  aliases?: string[];
  /** One line. */
  summary: string;
  /** Wiki text: paragraphs; [[Name]] or [[Name|shown text]] link to entries; # heading; - list item. */
  body: string;
  image?: Id;
  /** Narration or sound visitors can play on its page. */
  audio?: Id;
  tags: string[];
  fields: Record<string, string>;
  /** Born, founded, began, made … and died, ended … */
  start?: StoryDate;
  end?: StoryDate;
  /** Family: parents and partners (entry ids). */
  parents?: Id[];
  partners?: Id[];
}

export interface StoryRelation {
  id: Id;
  from: Id;
  to: Id;
  /** Read as "from <label> to": ally of, teacher of, built, part of … */
  label: string;
  /** The same relation read from the other side (protégé of …); empty: “← label”. */
  back?: string;
}

export interface StoryMapItem {
  id: Id;
  layer: Id;
  kind: 'marker' | 'zone' | 'path' | 'label';
  /** Map picture pixels: one for markers and labels, a ring for zones, a line for paths. */
  points: [number, number][];
  name: string;
  entry?: Id;
  color: string;
  icon?: string;
  size?: number;
}

export interface StoryMap {
  id: Id;
  name: string;
  /** The map picture. */
  image: Id;
  layers: { id: Id; name: string; visible: boolean }[];
  items: StoryMapItem[];
}

export interface StoryTimelineItem {
  id: Id;
  lane: Id;
  entry?: Id;
  title: string;
  start: StoryDate;
  end?: StoryDate;
  color?: string;
}

export interface StoryTimeline {
  id: Id;
  name: string;
  lanes: { id: Id; name: string; color: string }[];
  items: StoryTimelineItem[];
}

/** A family tree: a person and their descendants (with partners), from the entries' parents. */
export interface StoryTree {
  id: Id;
  name: string;
  root: Id;
  /** Generations shown (0: all). */
  depth: number;
}

export interface StoryGraph {
  id: Id;
  name: string;
  /** Entries shown ([] = every entry in a relation). */
  entries: Id[];
  /** Kinds shown ([] = all). */
  kinds: string[];
  /** Places set by hand (graph units). */
  positions: Record<Id, [number, number]>;
}

export interface StoryCard {
  id: Id;
  x: number;
  y: number;
  w: number;
  h: number;
  entry?: Id;
  text?: string;
  color: string;
}

/** A free board: cards for entries and notes, joined by lines. */
export interface StoryCanvas {
  id: Id;
  name: string;
  cards: StoryCard[];
  links: { from: Id; to: Id; label?: string }[];
}

export interface Story {
  id: Id;
  name: string;
  kinds: StoryKindDef[];
  entries: StoryEntry[];
  relations: StoryRelation[];
  maps: StoryMap[];
  timelines: StoryTimeline[];
  trees: StoryTree[];
  graphs: StoryGraph[];
  canvases: StoryCanvas[];
}

// ---------------------------------------------------------------- 2.0: visitor passports

export interface PassportStation {
  id: Id;
  name: string;
  /** A symbol for its stamp (emoji or a letter), or a picture. */
  icon: string;
  image?: Id;
  /** Points for the first stamp here. */
  points: number;
}

export type PassportBadgeRule =
  | { kind: 'stamps'; count: number }
  | { kind: 'stations'; stations: Id[] }
  | { kind: 'points'; points: number }
  | { kind: 'field'; field: string; atLeast: number };

export interface PassportBadge {
  id: Id;
  name: string;
  icon: string;
  about: string;
  rule: PassportBadgeRule;
}

/** What exhibits keep on a passport (a quiz score, a photo, a choice); shown on the take-home page. */
export interface PassportField {
  name: string;
  label: string;
  kind: 'number' | 'text' | 'list';
}

export interface PassportConfig {
  enabled: boolean;
  name: string;
  /** How visitors carry it. */
  carriers: { card: boolean; nfc: boolean; phone: boolean };
  /** Unknown NFC cards become passports when first scanned. */
  anyCard: boolean;
  stations: PassportStation[];
  badges: PassportBadge[];
  fields: PassportField[];
  takeHome: { title: string; intro: string; accent: string; photos: boolean };
  leaderboard: { enabled: boolean; size: number };
  /** Where visitors' phones reach this exhibit (for QR codes), e.g. http://passport.museum.lan:7420 ('' = this computer). */
  address?: string;
}

// ---------------------------------------------------------------- 2.0: augmented reality

export type ArItemKind = 'image' | 'video' | 'model' | 'text' | 'button' | 'audio';

/** Content on an AR target, placed in target widths from its centre (x right, y up, z out of the picture). */
export interface ArItem {
  id: Id;
  name: string;
  kind: ArItemKind;
  /** image, video, model, audio. */
  asset?: Id;
  x: number;
  y: number;
  z: number;
  /** Size in target widths (a model fits its larger side to w). */
  w: number;
  h: number;
  /** Turn about the picture's normal and tilt up out of it (degrees). */
  rotation: number;
  tilt: number;
  opacity: number;
  /** video: transparency by a key colour, or packed (left half picture, right half alpha). */
  key?: { mode: 'none' | 'chroma' | 'packed'; color: string; tolerance: number; softness: number };
  loop?: boolean;
  volume?: number;
  /** text and button. */
  text?: string;
  color?: string;
  background?: string;
  /** button: opens a link, or plays / pauses the target's videos and sounds. */
  link?: string;
  does?: 'link' | 'play';
  /** model: its animation (name; '' the first). */
  animation?: string;
  /** How it comes in when the target is found. */
  appear?: 'none' | 'fade' | 'grow' | 'rise';
}

export interface ArTarget {
  id: Id;
  name: string;
  /** The picture visitors point at. */
  image: Id;
  /** Printed width (cm), for reference. */
  widthCm?: number;
  items: ArItem[];
}

export interface ArExperience {
  id: Id;
  name: string;
  targets: ArTarget[];
  /** The visitors' page. */
  title: string;
  intro: string;
  accent?: string;
  /** Targets followed at once. */
  maxTrack: number;
  /** Jitter calming 0–1. */
  smoothing: number;
  /** Horizontal field of view of the cameras (degrees; phones about 65). */
  fov: number;
}

// ---------------------------------------------------------------- 2.0: physics sandbox

export type SbKind = 'circle' | 'box' | 'polygon' | 'plane' | 'gear' | 'water' | 'chain';

/** Scripts of a sandbox object (JavaScript; `self`, `world`, `e` and `exhibit` are there). */
export interface SbScripts {
  onSpawn?: string;
  onCollide?: string;
  onClick?: string;
  onKey?: string;
  postStep?: string;
  onLaserHit?: string;
}

/** A thing in a sandbox. Lengths in metres, angles in radians (anticlockwise), y up. */
export interface SbObject {
  id: Id;
  kind: SbKind;
  name?: string;
  x: number;
  y: number;
  angle: number;
  /** Speeds (m/s, rad/s). */
  vx?: number;
  vy?: number;
  spin?: number;
  /** circle, gear */
  radius?: number;
  /** box */
  w?: number;
  h?: number;
  /** polygon: outline around (x, y), turned by `angle` (may be concave); chain: the points it runs along (world). */
  points?: [number, number][];
  /** gear */
  teeth?: number;
  /** water: particles x, y, vx, vy … (world). */
  particles?: number[];
  /** chain: link length and thickness; what its ends are tied to (object id, 'bg' the background, '' free). */
  link?: number;
  thickness?: number;
  ends?: [string, string];
  /** Glued to the background; does not turn. */
  fixed?: boolean;
  noRotate?: boolean;
  /** kg per m² (2D); water is 1, wood about 0.6, steel 7.8. */
  density: number;
  friction: number;
  /** Bounciness 0–1. */
  restitution: number;
  /** Refractive index for laser light (0: not transparent). */
  refraction?: number;
  /** Laser light bounces off it. */
  reflective?: boolean;
  color: string;
  outline?: string;
  opacity?: number;
  /** A picture on it (asset). */
  texture?: Id;
  /** Collision layers 'A'…'J': objects that share one collide ('' collides with nothing). */
  layers?: string;
  /** Things with attraction pull each other (like gravity between planets). */
  attraction?: number;
  /** Touches but does not push (onCollide still runs). */
  sensor?: boolean;
  /** Removes what it touches (unless that is immortal). */
  killer?: boolean;
  immortal?: boolean;
  text?: string;
  textSize?: number;
  /** A sound when it is hit hard (asset). */
  sound?: Id;
  scripts?: SbScripts;
  /**
   * Moves by itself (not pushed by anything): spin (rev/min), shake (amplitude m, frequency Hz, along `axis`
   * degrees), slide (m/s along `axis`), or a conveyor surface (m/s; things on it are carried).
   */
  drive?: { kind: 'spin' | 'shake' | 'slide' | 'conveyor'; speed?: number; amplitude?: number; frequency?: number; axis?: number };
  /** Seen from above (top-down scenes): a surface things ride on (a turntable, a moving floor); it does not collide. */
  platform?: boolean;
  /** Wing lift (flyers): 0 none, about 1 a flat wing. */
  aero?: number;
}

/** Joins two objects ('' as `b`: the background). Anchors in each object's own coordinates (m). */
export interface SbJoint {
  id: Id;
  kind: 'hinge' | 'fixate' | 'spring' | 'belt';
  a: Id;
  b: Id;
  pa: [number, number];
  pb: [number, number];
  /** hinge: motor (rev/min, N·m), limits (degrees) and keys that drive it. */
  motor?: boolean;
  speed?: number;
  torque?: number;
  reverse?: boolean;
  keys?: { cw?: string; ccw?: string; brake?: string };
  limits?: [number, number];
  /** spring: stiffness (N/m), damping (0–1), rest length (m; 0: as drawn). */
  k?: number;
  damping?: number;
  length?: number;
  color?: string;
  /** A hinge a peg made (it comes off when the thing is pulled away). */
  peg?: boolean;
  /** belt: the two axles (hinges on the background) it joins, and whether it is crossed (turns the other way). */
  ja?: Id;
  jb?: Id;
  crossed?: boolean;
}

/**
 * Things on an object ('' as `on`: the background): thrusters, laser pens, tracers, fans (blow what is in front of
 * them), emitters (pour water or drop copies of a thing) and pegs (round things dropped near them hang on an axle).
 */
export interface SbAttachment {
  id: Id;
  kind: 'thruster' | 'laser' | 'tracer' | 'fan' | 'emitter' | 'peg';
  on: Id;
  /** Where on it and which way (its own coordinates; radians). */
  at: [number, number];
  angle: number;
  /** thruster: force (N); fan: air speed (m/s); keys that work it (none: always). */
  force?: number;
  keys?: string;
  /** laser: colour, beam width (px), reach (m); tracer: colour, dot size (px), how long marks stay (s). */
  color?: string;
  width?: number;
  reach?: number;
  size?: number;
  fade?: number;
  /** fan: how wide its stream is (m; reach is how far). */
  spread?: number;
  /** emitter: things a second, their speed (m/s), the thing it drops (none: water), at most this many, removed after (s). */
  rate?: number;
  speed?: number;
  template?: SbObject;
  max?: number;
  life?: number;
  /** peg: how near (m) a round thing must be dropped to hang on it. */
  snap?: number;
}

/** An on-screen control for visitors: a button (while pressed), a switch, or a slider setting a value. */
export interface SbControl {
  id: Id;
  kind: 'button' | 'switch' | 'slider';
  label: string;
  /** What it works: a joint (motor), an attachment (thruster, fan, emitter), an object (its drive) or 'world'. */
  target: Id;
  /** slider: which value — motor speed (rev/min), force, drive speed/amplitude/frequency, emitter rate, gravity, wind. */
  what?: 'speed' | 'force' | 'amplitude' | 'frequency' | 'rate' | 'gravity' | 'wind';
  min?: number;
  max?: number;
  value?: number;
  /** button/switch: turn the motor the other way. */
  reverse?: boolean;
  color?: string;
}

/** A graph of something about an object over time. */
export interface SbPlot {
  id: Id;
  obj: Id;
  what: 'x' | 'y' | 'vx' | 'vy' | 'speed' | 'angle' | 'spin' | 'energy' | 'kinetic' | 'potential';
  color: string;
}

export interface SbLessonStep {
  title: string;
  text: string;
  /** A JavaScript condition (with `world`) that shows the step is done. */
  check?: string;
}

export interface Sandbox {
  id: Id;
  name: string;
  world: {
    /** m/s² and its direction (degrees; −90 is down). */
    gravity: number;
    gravityAngle?: number;
    /** Air friction (0 none) and density (kg/m²; things lighter than air rise). */
    air: number;
    airDensity?: number;
    /** Wind (m/s, + to the right). */
    wind?: number;
    /** Strength of attraction between attracting things. */
    attraction?: number;
    /** Simulation steps a second and how fast time runs (1 real time). */
    hz?: number;
    timeScale?: number;
    grid?: boolean;
    sky?: 'day' | 'dusk' | 'night' | 'plain' | 'blueprint';
    background?: string;
    /** Water particle size (m) and stickiness 0–1. */
    waterSize?: number;
    viscosity?: number;
    /** Seen from above: no gravity; things slide on the floor with this friction, and ride platforms. */
    topDown?: boolean;
    floorFriction?: number;
  };
  objects: SbObject[];
  joints: SbJoint[];
  attachments: SbAttachment[];
  plots?: SbPlot[];
  /** Where the view is (m) and how big (pixels per metre). */
  view: { x: number; y: number; zoom: number };
  /** A scene script: onStart(world), postStep(world, dt), onKey(world, e). */
  script?: string;
  lesson?: { title: string; steps: SbLessonStep[] };
  /**
   * For visitors (scene layers): the tools they get, whether it runs at once, when it starts over (idle seconds),
   * the lesson, panning, on-screen controls and a tray of ready-made parts to drag in.
   */
  kiosk?: { tools: string[]; autoplay: boolean; resetAfter: number; lesson: boolean; pan: boolean; controls?: SbControl[]; parts?: SbObject[] };
}

// ---------------------------------------------------------------- 2.0: holograms

export type HoloOutputKind = 'pyramid' | 'pepper' | 'fan' | 'fanwall' | 'quilt' | 'gauze';

export interface Hologram {
  id: Id;
  name: string;
  source: {
    kind: 'model' | 'video' | 'image' | 'camera' | 'text';
    /** Model, video or picture. */
    asset?: Id;
    /** Camera device id or label ('' = default). */
    camera?: string;
    text?: string;
    font?: string;
    color?: string;
    /** Video, picture and camera: the background taken away. */
    key?: 'none' | 'ai' | 'green' | 'blue' | 'black';
    /** Model: the animation clip to play ('' = none, '*' = the first). */
    clip?: string;
    sound?: boolean;
  };
  /** Size (1 = fits the view), place and turn; spin in degrees per second (a turntable). */
  transform: { scale: number; x: number; y: number; rotX: number; rotY: number; spin: number; elevation: number };
  light: { ambient: number; key: number; rim: number; color: string };
  output: {
    kind: HoloOutputKind;
    width: number;
    height: number;
    /** Pyramid: 4 or 3 faces; the empty square in the middle (fraction of the screen); tops inward (a screen above). */
    faces?: 3 | 4;
    gap?: number;
    inward?: boolean;
    mirror?: boolean;
    /** Pepper's ghost: the picture turned and flipped to suit the glass and the screen. */
    rotate?: 0 | 90 | 180 | 270;
    flipH?: boolean;
    flipV?: boolean;
    /** Fan wall: fans in rows and columns, gap between fans (fraction of a fan). */
    rows?: number;
    cols?: number;
    spacing?: number;
    /** Light-field quilt: views in columns and rows, the display's aspect, the view cone in degrees. */
    quiltCols?: number;
    quiltRows?: number;
    aspect?: number;
    cone?: number;
  };
  /** Black stays black (no glow of the screen); contrast and brightness; glow; tint; scan lines. */
  look: { crush: number; contrast: number; brightness: number; glow: number; tint: string; tintAmount: number; scanlines: number; sparkles: number };
}

// ---------------------------------------------------------------- 2.0: sketches (p5.js)

/** A file of a sketch: JavaScript run in order (sketch.js last), or data the sketch loads by name (JSON, CSV, text, shaders). */
export interface SketchFile {
  name: string;
  text: string;
}

export interface Sketch {
  id: Id;
  name: string;
  files: SketchFile[];
  /** Run the sketch again a moment after the code changes (the editor's Auto-refresh). */
  autoRefresh?: boolean;
}

// ---------------------------------------------------------------- 2.0: DMX lighting

/** DMX lighting: fixture types and the outputs that send fixtures' colours over Art-Net or sACN. */
export interface Lighting {
  fixtures: FixtureType[];
  outputs: DmxOutput[];
}

/** A kind of light: how many pixels it has, the channels of each and how they are wired. */
export interface FixtureType {
  id: Id;
  name: string;
  /** Pixels across and down (a strip is n × 1, a single light 1 × 1). */
  cols: number;
  rows: number;
  /**
   * Channels of one pixel in wire order: r g b (red, green, blue), w (white), a (amber), i
   * (intensity of a single-colour light), c m y (cyan, magenta, yellow), x (unused, 0).
   */
  color: string;
  /** Two channels per colour (coarse, then fine): 16-bit lights. */
  fine?: boolean;
  /** Wiring: row after row, rows back and forth (snake), or the same by columns. */
  order: 'rows' | 'snake' | 'cols' | 'snake-cols';
  /** The corner where the first pixel is. */
  start: 'tl' | 'tr' | 'bl' | 'br';
  /** Channels before the pixels (a dimmer, a strobe, a mode …) and after them. */
  head?: FixtureChannel[];
  tail?: FixtureChannel[];
}

/** A channel of a light that is not a pixel colour. */
export interface FixtureChannel {
  name: string;
  /** fixed: always `value`; dimmer: the light's brightness (its pixels are then sent at full level). */
  role: 'fixed' | 'dimmer';
  /** 0–255. */
  value: number;
}

/** Lights placed on one picture and sent the same way (a media server's DMX output). */
export interface DmxOutput {
  id: Id;
  name: string;
  on: boolean;
  protocol: 'artnet' | 'sacn';
  /** Address of the LED controller or DMX node; empty: broadcast (Art-Net) or multicast (sACN). */
  host: string;
  /** The picture the lights take their colours from. */
  source: { type: 'composition'; comp: Id } | { type: 'screen'; screen: Id } | { type: 'output'; output: Id } | { type: 'network'; network: Id };
  /** Frames a second (DMX carries at most 44). */
  fps: number;
  /** Brightness of every light, 0–1. */
  master: number;
  /** Colour response: 1 sends the picture's values; about 2.2 suits most LED strips. */
  gamma: number;
  /** sACN priority (0–200, default 100). */
  priority?: number;
  fixtures: DmxFixture[];
}

/** One light on the picture. */
export interface DmxFixture {
  id: Id;
  name: string;
  /** Its FixtureType. */
  type: Id;
  /** Universe (Art-Net from 0, sACN from 1) and first channel (1–512). Pixels that do not fit in
   * what is left of a universe continue at channel 1 of the next one. */
  universe: number;
  address: number;
  /** Where on the picture it takes its colours: x, y, width, height (0–1 of the picture), turned
   * by `rotation` degrees about its centre. */
  rect: Rect;
  rotation: number;
  /** Brightness, 0–1 (default 1). */
  dimmer?: number;
  /** Sent (default true). */
  on?: boolean;
}

/** A picture of the exhibit sent out live, as other programs see it. */
/** The streams of Stream Out TOPs in node networks (id `nodes-<operator id>`), sent like the exhibit's own. */
export function nodeStreams(d: Exhibit | null | undefined): VideoStream[] {
  const out: VideoStream[] = [];
  const walk = (net: Network, ops: Op[]) => {
    for (const o of ops) {
      if (o.type === 'streamout' && o.params?.active !== false) {
        const p = o.params ?? {};
        out.push({
          id: `nodes-${o.id}`, name: String(p.name || `${net.name} ${o.name}`), on: true, source: { type: 'network', network: net.id, op: o.id },
          width: Number(p.resw) || net.resolution[0], height: Number(p.resh) || net.resolution[1], fps: Number(p.fps) || 30,
          send: ['omt', 'ndi', 'spout', 'syphon', 'v4l2'].filter((k) => p[`send_${k}`]),
        });
      }
      if (o.children) walk(net, o.children);
    }
  };
  for (const n of d?.networks ?? []) walk(n, n.ops);
  return out;
}

export interface VideoStream {
  id: Id;
  /** The name other programs list (OMT/NDI show "COMPUTER (name)"). */
  name: string;
  on: boolean;
  /** What it shows; a node network shows its output, or one of its TOPs (`op`). */
  source: { type: 'composition'; comp: Id } | { type: 'screen'; screen: Id } | { type: 'output'; output: Id } | { type: 'network'; network: Id; op?: Id };
  width: number;
  height: number;
  fps: number;
  /** Protocols it is sent with: omt, ndi, spout, syphon, v4l2 (and WebRTC players can pull it by WHEP). */
  send: string[];
  /** Sent upside down, for older programs that show the picture flipped (some OpenGL Syphon apps). */
  flip?: boolean;
}

/**
 * A shader imported from ISF (Interactive Shader Format) or Shadertoy. Effects work on a picture
 * (ISF: an `inputImage` input; Shadertoy: iChannel0 = 'input'); sources make their own.
 */
export interface LiveShader {
  id: Id;
  name: string;
  format: 'isf' | 'shadertoy';
  role: 'effect' | 'source';
  /** ISF: the whole .fs file (JSON header and GLSL). Shadertoy: the Image pass. */
  code: string;
  /** ISF: the .vs file, when the shader has one. */
  vertex?: string;
  /** Shadertoy: Common code, Buffers A–D and what each pass's iChannel0…3 show ('input', 'self', 'A'…'D', 'noise', 'audio', 'asset:<id>', ''). */
  common?: string;
  buffers?: { name: 'A' | 'B' | 'C' | 'D'; code: string; channels: string[] }[];
  channels?: string[];
  /** Where it came from (file name, URL, author). */
  source?: string;
}

export interface ExhibitSettings {
  /** Reset the whole visit after this many idle seconds (0 = never). */
  idleSeconds: number;
  /** Timeline started when the exhibit starts and after each visit reset. */
  autoplay: Id;
  /** Hide the mouse pointer on exhibit outputs. */
  hideCursor: boolean;
  /** UDP port for OSC control (0 = off; default 7000). */
  oscPort?: number;
  /** Listen to MIDI controllers (default on). */
  midiControl?: boolean;
  /** DMX from a lighting desk as control inputs (`dmx:<universe>:<channel>`): off by default. */
  dmxInput?: '' | 'artnet' | 'sacn';
  /** Universes to listen to ("1-4, 7"; sACN joins them; Art-Net takes all when empty). */
  dmxInputUniverses?: string;
  /** Show timecode: where it comes from, its frame rate, and (LTC) the sound input that carries it. */
  timecode?: TimecodeSettings;
}

export interface TimecodeSettings {
  /** internal: the built-in generator; mtc: MIDI timecode; ltc: an audio signal. */
  source: '' | 'internal' | 'mtc' | 'ltc';
  fps: 24 | 25 | 29.97 | 30;
  /** LTC: the sound input's name ('' = the default input). */
  ltcInput?: string;
}

// ---------------------------------------------------------------- assets

export type AssetKind = 'image' | 'video' | 'audio' | 'model' | 'splat' | 'font' | 'pdf' | 'web' | 'code' | 'data' | 'flash' | 'shockwave' | 'simpack' | 'other';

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
  /** Video codec when the browser cannot play it itself: 'hap' (HAP, HAP Alpha, HAP Q, HAP R). */
  codec?: string;
  /** 3D scans and models: which way is up in the file ('+y', '-y', '+z', '-z'), as the tool that made it says. */
  up?: string;
  /** Stereo 3D pictures and videos: 'sbs' (side by side, full or half), 'ou' (over-under), 'vr180', 'anaglyph'. */
  stereo?: string;
  /** Splat sequences (4D): frames and their rate. */
  frames?: number;
  fps?: number;
  /** Where it came from (OpenLift Studio's job, an open media library …). */
  source?: string;
  /** Open media: its licence ("CC BY-SA 4.0", "CC0 1.0", "Public domain"), the licence's page, its maker, the credit
   *  line to show with it, and its page at the library. */
  licence?: string;
  licenceUrl?: string;
  creator?: string;
  credit?: string;
  sourceUrl?: string;
  /** Simulation packs (.simpack): what the pack's simulation.json says it is. */
  sim?: SimPackInfo;
  /** Optimised media made for a file the viewer cannot play (assets/proxies/…): played in its place. */
  proxy?: string;
  /** What FFmpeg found in the file (codec, rate, depth, colour, sound, timecode …). */
  media?: MediaInfo;
}

/** A media file as FFmpeg describes it. */
export interface MediaInfo {
  container?: string;
  duration?: number;
  bitrate?: number;
  video?: { codec: string; profile?: string; width: number; height: number; fps: number; frames?: number; pixfmt?: string; depth?: number; alpha?: boolean; primaries?: string; transfer?: string; space?: string; range?: string; rotation?: number; still?: boolean };
  audio?: { codec: string; channels: number; layout?: string; rate: number; bits?: number; streams?: number };
  timecode?: string;
  created?: string;
}

/** A simulation pack, from its simulation.json (the Simulatorium pack format, version 1). */
export interface SimPackInfo {
  id: string;
  name: string;
  version?: string;
  blurb?: string;
  category?: string;
  entry: string;
  plate?: string;
  science?: string;
  help?: string;
  author?: string;
  license?: string;
  uses?: string[];
  vr?: boolean;
  minutes?: number;
  tags?: string[];
  sceneLabel?: string;
  scenes?: { id: string; name: string; blurb?: string; plate?: string }[];
  /** The folder inside the zip that holds simulation.json ('' when at the top). */
  root?: string;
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
  | 'particles' | 'fractal' | 'camera' | 'audience' | 'booth' | 'web' | 'plugin'
  // 2.0
  | 'mixer' | 'nodes' | 'animation' | 'swf' | 'shockwave' | 'playlist' | 'browser' | 'timelapse'
  | 'timeline-explorer' | 'compare' | 'cloud' | 'voting' | 'info' | 'feed' | 'scope' | 'stream'
  | 'sketch' | 'hologram' | 'sandbox' | 'tour' | 'sky' | 'dome' | 'motion' | 'ar' | 'passport' | 'story' | 'splat' | 'sim' | 'design' | 'floorplan'
  | 'film';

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
  | { type: 'event'; name: string } // custom event (emitted by rules, plug-ins, apps, OSC)
  | { type: 'data'; source: Id } // an outside data source brought new values
  | { type: 'hook'; name: string } // another system called this exhibit's webhook
  | { type: 'circuit'; circuit: Id; event: string } // a circuit program sent an event
  | { type: 'timecode'; at: number } // the running timecode passes `at` (seconds)
  | { type: 'passport'; what: 'checkin' | 'badge'; station?: Id; badge?: Id }; // a visitor passport checks in / earns a badge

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
  | { type: 'media'; layer: Id; command: 'play' | 'pause' | 'restart' | 'gotoPlay' | 'gotoStop'; frame?: string } // goto: animations (frame number or label)
  | { type: 'sound'; asset: Id; screen?: Id; volume?: number }
  | { type: 'emit'; event: string; value?: Operand }
  | { type: 'output'; channel: string; value: Operand }
  | { type: 'theatre'; device: Id; command: TheatreCommand; code?: Operand; on?: boolean } // a 5Dx 4D theatre: play a programme by its code …
  | { type: 'language'; lang: string }
  | { type: 'wait'; seconds: number }
  | { type: 'booth'; command: 'photo' | 'video' | 'next-background' | 'previous-background' | 'background'; value?: Operand }
  | { type: 'audience'; command: 'next' | 'previous' | 'reveal' | 'leaderboard' | 'start' | 'stop' }
  | { type: 'launch'; app: Id } // start an external application declared in plugins
  | { type: 'mixer'; comp: Id; op: MixerOp; layer?: Id; clip?: Id; column?: number | Id; deck?: Id; cue?: number; value?: Operand }
  | { type: 'param'; param: string; value: Operand } // set a live parameter (`<id>.<property>`)
  | { type: 'webhook'; url: string; method?: 'GET' | 'POST' | 'PUT'; body?: string; headers?: [string, string][] }
  | { type: 'mqtt'; topic: string; payload: string; retain?: boolean }
  | { type: 'sql'; db?: string; asset?: Id; sql: string; params?: string[] } // write to a database
  | { type: 'ws'; source: Id; message: string } // send on a WebSocket source's connection
  | { type: 'email'; to: string; subject: string; body: string }
  | { type: 'circuit'; circuit: Id; command: 'start' | 'stop' | 'event'; event?: string; value?: Operand }
  | { type: 'timecode'; op: 'play' | 'pause' | 'toggle' | 'stop' | 'locate'; at?: number } // the internal timecode
  | { type: 'passport'; op: 'points' | 'set' | 'add' | 'best' | 'photo' | 'award'; field?: string; badge?: Id; value?: Operand } // on the passport scanned last
  | { type: 'plugin'; plugin: string; params?: Record<string, unknown> } // an action a plug-in package adds (`<plugin id>/<action type>`)
  | { type: 'motion'; rig: Id; command: 'play' | 'loop' | 'stop' | 'home' | 'relax'; clip?: Id } // animatronics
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
  /** 2.0 shows: the stage (a screen; '' = the first) its media cues show on, over the screen's scene. */
  stage?: Id;
  /** Layers of media cues, the first in front. */
  layers?: TimelineLayer[];
  /** An auxiliary timeline: started by a trigger or by another timeline's cue (listed apart). */
  aux?: boolean;
  /** Starts by itself when this happens. */
  start?: Trigger | null;
}

/** A layer of a show timeline: media cues one after another. */
export interface TimelineLayer {
  id: Id;
  name: string;
  muted?: boolean;
  locked?: boolean;
  cues: MediaCue[];
}

export type CueTweenProp = 'x' | 'y' | 'scale' | 'rotation' | 'opacity' | 'volume' | 'cropL' | 'cropT' | 'cropR' | 'cropB';

/** A property of a media cue changing over the cue (key times from the cue's start). */
export interface CueTween {
  prop: CueTweenProp;
  keys: Keyframe[];
}

export type CueBlend = 'normal' | 'add' | 'screen' | 'multiply';

/** Media on a show timeline: a file (video, picture, sound) or any layer (text, colour, camera, stream, composition,
 *  node network, sketch, 3D model …) placed on the stage for a while, with fades and tweens. */
export interface MediaCue {
  id: Id;
  name: string;
  /** Seconds on the timeline. */
  start: number;
  duration: number;
  source: { kind: 'asset'; asset: Id } | { kind: 'layer'; type: LayerType; props: Record<string, any> };
  /** Centre on the stage (pixels) and size at scale 1. */
  x: number;
  y: number;
  w: number;
  h: number;
  rotation: number;
  scale: number;
  opacity: number;
  volume: number;
  /** Seconds. */
  fadeIn: number;
  fadeOut: number;
  /** Seconds into the media at the cue's start, and its speed. */
  inPoint: number;
  rate: number;
  /** The media starts again when it ends (else it holds its last frame). */
  loop: boolean;
  blend: CueBlend;
  tweens: CueTween[];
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
  /** Invert: keep only the inside (with several inverted masks, what is inside any of them). */
  invert: boolean;
}

/** A mask that follows what a camera sees in front of a projector (kept with the site: it belongs to
 * this camera and where the projector stands). */
export interface LiveMask {
  on: boolean;
  /** Camera id on the output's computer, and its name to find it again; 'sim' = simulated visitor. */
  camera: string;
  cameraLabel: string;
  /** people (person model), new (compared with the empty scene), bright or dark (infrared lamp). */
  detect: 'people' | 'new' | 'bright' | 'dark';
  /** Light what was found, or everything else. */
  light: 'found' | 'rest';
  /** 0..1: how sure, how different, or how bright. */
  threshold: number;
  /** Grow (or shrink) and soften the mask, as fractions of the camera picture's width. */
  grow: number;
  feather: number;
  /** Smallest thing that counts, as a fraction of the camera picture. */
  smallest: number;
  /** Milliseconds the mask fades after something has gone. */
  hold: number;
  /** Seconds over which slow changes of the empty scene are learned (0 = never). */
  learn: number;
  /** Moves the mask on the projector's picture (fractions), for people nearer than what was measured. */
  shift: Vec2;
  /** Light left where the mask is dark (0 = black). */
  floor: number;
  /** Without a camera picture: show everything, or nothing. */
  lost: 'all' | 'none';
  /** The empty scene (small JPEG data address). */
  ref?: string;
  /** Where projector points land in the camera picture (engine/maskshape.ts). */
  map?: { cols: number; rows: number; uv: string };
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
  /** Advanced output: areas of screen content placed and warped one by one (projection mapping
   * on several objects with one projector, LED layouts). When present, `source.view` is unused. */
  slices?: Slice[];
  /** This output plays the screen's sound. */
  audio: boolean;
  /** On site only: a mask that follows what a camera sees. */
  liveMask?: LiveMask;
  /** On site only: a camera calibration map (warp, blend, brightness) kept on this computer. */
  calib?: { v: string; at?: string };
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

/** One area of screen content placed on an output (Advanced Output). */
export interface Slice {
  id: Id;
  name: string;
  enabled: boolean;
  /** Screen the content comes from ('' = the output's own screen). */
  screen?: Id;
  /** Area of the screen content, in screen UV (x, y, w, h). */
  input: Rect;
  /** Turns the input area (degrees) before it is placed. */
  inputRotation?: 0 | 90 | 180 | 270;
  /** How the area is placed: corner pin, smooth cubic patch, or point grid. */
  warp: 'quad' | 'bezier' | 'grid';
  /** Corner pin in output raster 0..1: top-left, top-right, bottom-right, bottom-left. */
  corners: [Vec2, Vec2, Vec2, Vec2];
  /** bezier: 16 control points (4×4, row by row); grid: cols × rows points. Raster 0..1. */
  points?: Vec2[];
  cols?: number;
  rows?: number;
  /** Feathered edges (left, right, top, bottom) as fractions of the slice. */
  softEdge: [number, number, number, number];
  softCurve?: number;
  /** Polygon in slice coordinates (0..1) that keeps (or with maskInvert removes) content. */
  mask?: Vec2[];
  maskInvert?: boolean;
  maskFeather?: number;
  opacity: number;
  brightness: number;
  contrast: number;
  saturation?: number;
  hue?: number;
  flipX?: boolean;
  flipY?: boolean;
}

// ---------------------------------------------------------------- hardware

export type Transport = 'serial' | 'mqtt' | 'osc' | 'artnet' | 'sacn' | 'modbus' | 'midi' | 'hid' | 'firmata' | 'tcp' | 'udp' | 'vision' | 'expeyes' | '5dx' | 'virtual';
export type Protocol = 'oes1' | 'lines' | 'csv' | 'jsonl' | 'firmata' | 'binary' | 'rest';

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
  /** Points for a right answer (the most, for the fastest when `fast` is on). */
  points: number;
  /** Faster answers get more points, down to `minPoints` at the time limit (default: the deck's setting). */
  fast?: boolean;
  minPoints?: number;
  /** How the slide looks on the big screen (and phones); empty = the deck's theme. */
  design?: SlideDesign;
  /** Show results while answers come in (opinion slides). */
  live?: boolean;
  explanation?: string;
  notes?: string;
  /** Content slides: title (and text), statement, text and picture, full picture, bullet points, a quote (title; body:
   *  who said it), a big number (title; body: what it means), two columns (body split at a line of ---), a video. */
  layout?: 'title' | 'statement' | 'text-image' | 'image' | 'bullets' | 'quote' | 'number' | 'columns' | 'video';
  /** Content slides with the video layout: a video from the exhibit's media. */
  video?: Id;
  /** How results of choice and poll slides are drawn: columns (default), bars, pie or donut. */
  chart?: 'columns' | 'bars' | 'pie' | 'donut';
}

export interface SlideDesign {
  /** Background colour. */
  background?: string;
  /** Background picture and how much it is darkened (0..0.9) so text stays readable. */
  image?: Id;
  dim?: number;
  /** Text colour. */
  text?: string;
}

/** Looks for the big screen and phones. */
export type DeckTheme = 'dark' | 'light' | 'aurora' | 'ocean' | 'sunset' | 'forest' | 'paper';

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
    theme: DeckTheme;
    /** Asked when people join (name and team aside): school, class, age group, email… */
    joinForm?: JoinField[];
    /** Background music on the big screen: in the lobby, while questions are open and on the leaderboard. */
    music?: { lobby?: Id; questions?: Id; leaderboard?: Id; volume?: number };
    /** Offensive words in names, word clouds, ideas and questions: masked (default), refused, or let through. */
    profanity?: 'mask' | 'hide' | 'off';
    /** More words to treat as offensive. */
    blocked?: string[];
    /** Partly right answers (multiple choice, order, match, sort) earn a share of the points. */
    partial?: boolean;
    /** Right answers in a row earn a bonus (streakBonus × the streak less one, up to five times). */
    streak?: boolean;
    streakBonus?: number;
  };
}

export interface JoinField {
  id: string;
  label: string;
  kind: 'text' | 'email' | 'number' | 'choice';
  options?: string[];
  required?: boolean;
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
  /** layer: a JS module drawing a canvas; web: an HTML interactive; app: an external program; package: a plug-in package (plugins/<id>/). */
  kind: 'layer' | 'web' | 'app' | 'package';
  /** layer: JS module asset; web: HTML asset (index.html inside a folder asset); app: command line. */
  asset?: Id;
  command?: string;
  args?: string[];
  config?: Record<string, unknown>;
  /** package: its plugin.json as carried in the exhibit (the entry's id is `pkg:<manifest id>`). */
  manifest?: PluginManifest;
}

/** plugin.json: what a plug-in package is and which of its files to load. */
export interface PluginManifest {
  /** 2–48 lower-case letters, digits and hyphens; prefixes everything the plug-in adds. */
  id: string;
  name: string;
  version?: string;
  description?: string;
  author?: string;
  license?: string;
  homepage?: string;
  /** Plug-in API version it was written for (1). */
  api?: number;
  /** ES module loaded wherever the exhibit plays (Studio and Runners): exports activate(oex). */
  main?: string;
  /** ES module loaded only in Studio (workspaces, commands): exports activate(oex). */
  studio?: string;
  /** ISF shader files that become mixer effects or sources. */
  shaders?: string[];
  /**
   * What it asks for (the parts of `oex` it gets): variables (change them), actions (run them), network
   * (web requests through this computer), storage (its own data on this computer), exhibit (change the
   * exhibit in Studio). A plug-in that lists none may use everything.
   */
  permissions?: PluginPermission[];
  /** Settings kept on each computer and set in Studio (Plug-ins ▸ Settings); `oex.settings` has them. */
  settings?: PluginSetting[];
}

export type PluginPermission = 'variables' | 'actions' | 'network' | 'storage' | 'exhibit';

export interface PluginSetting {
  key: string;
  label: string;
  type: 'text' | 'longtext' | 'number' | 'bool' | 'select' | 'color' | 'secret';
  default?: unknown;
  help?: string;
  min?: number;
  max?: number;
  step?: number;
  /** select: [value, label] pairs (or plain values). */
  options?: ([string | number, string] | string | number)[];
}

// ---------------------------------------------------------------- 2.0: mixer

export type BlendMode =
  | 'normal' | 'add' | 'screen' | 'multiply' | 'overlay' | 'lighten' | 'darken' | 'difference' | 'subtract'
  | 'exclusion' | 'dodge' | 'burn' | 'hard-light' | 'soft-light' | 'alpha' | 'luma-key' | 'mask';

export type MixTransition = 'cut' | 'fade' | 'wipe-left' | 'wipe-right' | 'wipe-up' | 'wipe-down' | 'dissolve' | 'zoom' | 'push-left' | 'push-right' | 'iris' | 'blur';

export type MixerOp =
  | 'launch' | 'release' | 'clear' | 'clear-all' | 'column' | 'deck' | 'next' | 'previous' | 'random' | 'first'
  | 'speed' | 'dir' | 'seek' | 'tap' | 'resync' | 'bpm' | 'bpm-double' | 'bpm-half' | 'bpm-nudge'
  | 'xfade' | 'opacity' | 'bypass' | 'solo' | 'cue';

/** An LFO or audio follower that moves a parameter between min and max. */
export interface Modulator {
  type: 'lfo' | 'audio' | 'random';
  shape?: 'sine' | 'triangle' | 'saw' | 'ramp-down' | 'square' | 'random';
  /** Cycles per second (`sync` hz) or beats per cycle (`sync` beats). */
  rate: number;
  sync: 'hz' | 'beats';
  phase?: number;
  /** audio: level, bass, mid, high. */
  band?: 'level' | 'bass' | 'mid' | 'high';
  gain?: number;
  min: number;
  max: number;
}

/** An effect in a stack: a built-in effect id (`blur`) or a plug-in effect (`plugin-id/effect`). */
export interface FxInstance {
  id: Id;
  fx: string;
  on: boolean;
  /** Mix with the input (0 = dry, 1 = fully applied). */
  mix: number;
  params: Record<string, number | string | boolean | number[]>;
  mods?: Record<string, Modulator>;
}

export type ClipSource =
  | { type: 'media'; asset: Id }
  | { type: 'generator'; gen: string; params: Record<string, number | string | boolean | number[]> }
  | { type: 'scene'; scene: Id }
  | { type: 'nodes'; network: Id; op?: Id }
  | { type: 'camera'; device: string; key?: 'none' | 'green' | 'blue' | 'ai' }
  | { type: 'animation'; animation: Id }
  | { type: 'sketch'; sketch: Id }
  | { type: 'hologram'; hologram: Id }
  | { type: 'sandbox'; sandbox: Id }
  | { type: 'tour'; tour: Id }
  | { type: 'sky'; sky: Id }
  | { type: 'dome'; dome: Id }
  | { type: 'swf'; asset: Id }
  | { type: 'shockwave'; asset: Id }
  /** Live video from another program or computer: omt:…, ndi:…, spout:…, syphon:…, webrtc:…, out:… */
  | { type: 'stream'; stream: string }
  /** Layer router: what another layer or layer group of the composition shows (its clip and effects). */
  | { type: 'layer'; layer: Id }
  | { type: 'composition'; comp: Id }
  /** A film timeline (Film workspace), with its sound. */
  | { type: 'film'; film: Id; timeline?: Id }
  | { type: 'plugin'; plugin: string; params: Record<string, unknown> };

export interface ClipTransport {
  /** time: media speed; bpm: stretched to `beats` beats of the composition's tempo; timecode:
   * locked to the show's timecode, its in point at `tcOffset`. */
  mode: 'time' | 'bpm' | 'timecode';
  loop: 'loop' | 'bounce' | 'once' | 'hold';
  speed: number;
  dir: 1 | -1;
  /** In and out points in media seconds (out 0 = end). */
  in: number;
  out: number;
  beats: number;
  /** Length of stills, generators, scenes and live sources, in seconds (autopilot, BPM sync). */
  duration: number;
  /** Timecode (seconds) where the clip's in point plays (timecode mode). */
  tcOffset?: number;
  /** Starts when the timecode reaches it and stops when it leaves it (timecode mode). */
  tcFollow?: boolean;
}

export interface Clip {
  id: Id;
  name: string;
  source: ClipSource;
  /** normal: plays on press; piano: plays while held; toggle: second press stops. */
  trigger: 'normal' | 'piano' | 'toggle';
  /** Quantise the start to the next beat or bar ('layer' = the layer's setting). */
  snap: 'layer' | 'off' | 'beat' | 'bar';
  transport: ClipTransport;
  opacity: number;
  fit: 'fit' | 'fill' | 'stretch' | 'native';
  /** Position (composition pixels from the centre), scale (1 = fitted), rotation (degrees). */
  transform: { x: number; y: number; scale: number; scaleX: number; scaleY: number; rotation: number };
  volume: number;
  effects: FxInstance[];
  /** Label colour in the clip grid. */
  color?: string;
  /** Cue points: media seconds to jump to (up to eight). */
  cues?: (number | null)[];
}

export interface MixLayer {
  id: Id;
  name: string;
  opacity: number;
  blend: BlendMode;
  /** Crossfader side ('' = not on the crossfader). */
  side: '' | 'A' | 'B';
  bypass: boolean;
  solo: boolean;
  volume: number;
  effects: FxInstance[];
  transition: { type: MixTransition; duration: number };
  snap: 'off' | 'beat' | 'bar';
  autopilot: 'off' | 'next' | 'previous' | 'random' | 'first';
  autopilotLoops: number;
  /** Layer mask: picture whose brightness keeps the layer (empty = none). */
  mask?: Id;
  /** The layer group it belongs to (a group's layers sit next to each other). */
  group?: Id;
}

/** Layers mixed together first, then into the composition with the group's own opacity, blend and effects. */
export interface MixGroup {
  id: Id;
  name: string;
  opacity: number;
  blend: BlendMode;
  side: '' | 'A' | 'B';
  bypass: boolean;
  solo: boolean;
  effects: FxInstance[];
}

export interface MixColumn {
  id: Id;
  name: string;
  /** Clips by layer id. */
  clips: Record<Id, Clip>;
}

export interface MixDeck {
  id: Id;
  name: string;
  columns: MixColumn[];
}

export interface DashKnob {
  name: string;
  value: number;
  /** Parameters this knob drives (`<id>.<property>`), each between its own min and max. */
  links: { param: string; min: number; max: number }[];
}

export interface Composition {
  id: Id;
  name: string;
  width: number;
  height: number;
  background: string;
  bpm: number;
  beatsPerBar: number;
  /** Bottom layer first (Layer 1). */
  layers: MixLayer[];
  /** Layer groups (their layers say which group they are in). */
  groups?: MixGroup[];
  decks: MixDeck[];
  effects: FxInstance[];
  opacity: number;
  /** Crossfader position: 0 = side A, 1 = side B. */
  xfade: number;
  xfadeCurve: 'linear' | 'power';
  /** Launching a column stops layers that have no clip in it. */
  columnClears: boolean;
  dashboard: DashKnob[];
  volume: number;
  /** Where the tempo comes from, and MIDI clock out. */
  sync?: TempoSync;
}

export interface TempoSync {
  /** internal: tap, typed or mapped; midi: MIDI clock in; link: Ableton Link; audio: beats found in sound. */
  source: 'internal' | 'midi' | 'link' | 'audio';
  /** MIDI clock only from an input port whose name contains this ('' = any port). */
  midiPort?: string;
  /** Send MIDI clock to the output port whose name contains this ('' = none). */
  clockOut?: string;
  /** Link: beats in a phase (default: the beats in a bar). */
  quantum?: number;
  /** Milliseconds added to the beat that comes in (latency of the sound card or the other system). */
  offsetMs?: number;
}

export interface ControlMapping {
  id: Id;
  name?: string;
  enabled?: boolean;
  /** midi:cc:<ch>:<n>, midi:note:<ch>:<n>, midi:pb:<ch>, osc:<address>, key:<key>, ch:<channel>, dmx:<universe>:<channel>. */
  input: string;
  target: 'param' | 'actions';
  param?: string;
  min?: number;
  max?: number;
  mode?: 'value' | 'toggle' | 'press';
  integer?: boolean;
  actions?: Action[];
  /** Also run the actions with value 0 when the button is released (piano clips). */
  release?: boolean;
  inMin?: number;
  inMax?: number;
  invert?: boolean;
}

// ---------------------------------------------------------------- 2.0: nodes

export type OpFamily = 'TOP' | 'CHOP' | 'SOP' | 'POP' | 'DAT' | 'MAT' | 'COMP';

/** How a keyframe goes on to the next one. */
export type AnimEase = 'smooth' | 'linear' | 'easein' | 'easeout' | 'easeinout' | 'step' | 'bounce' | 'elastic';
export interface AnimKey { t: number; v: number; ease?: AnimEase }
export interface AnimChannel { name: string; keys: AnimKey[]; color?: string }
export interface AnimData { channels: AnimChannel[] }
export type ParamValue = number | string | boolean | number[] | null;

export interface Op {
  /** Unique in the exhibit (live parameters are `<id>.<param>`). */
  id: Id;
  /** Unique among its siblings; paths use names (`geo1/torus1`). */
  name: string;
  type: string;
  family: OpFamily;
  x: number;
  y: number;
  /** Wired inputs (operator ids in the same network). */
  inputs: (Id | null)[];
  params: Record<string, ParamValue>;
  /** JavaScript expressions per parameter (evaluated every frame). */
  exprs?: Record<string, string>;
  /** Parameters driven by a channel: `{ op: id, chan: name }`. */
  binds?: Record<string, { op: Id; chan: string }>;
  flags?: { display?: boolean; render?: boolean; bypass?: boolean; lock?: boolean; viewer?: boolean };
  /** Components hold their own network. */
  children?: Op[];
  /** Parameters of your own (COMPs): shown on a Custom page, read inside with parent().par.<key>. */
  custom?: CustomParam[];
  /** DATs: text (scripts, notes) or a table. */
  text?: string;
  table?: string[][];
  /** Animation COMPs: keyframed channels. */
  anim?: AnimData;
  comment?: string;
  color?: string;
  w?: number;
  h?: number;
}

export interface CustomParam {
  key: string;
  label: string;
  kind: 'float' | 'int' | 'bool' | 'color' | 'menu' | 'text' | 'xy' | 'xyz' | 'pulse';
  default: ParamValue;
  min?: number;
  max?: number;
  /** Menu choices, by commas. */
  options?: string;
}

export interface Network {
  id: Id;
  name: string;
  ops: Op[];
  /** Default texture size for generators. */
  resolution: Vec2;
  /** Operator shown in perform mode and used when the network is a layer or a clip ('' = the display-flagged TOP). */
  output?: Id;
}

// ---------------------------------------------------------------- 2.0: electronics

export type BoardId = 'uno' | 'nano' | 'mega' | 'esp32' | 'esp8266' | 'pico' | 'rpi' | 'expeyes';

export interface CircuitPart {
  id: Id;
  type: string;
  /** Name used in programs and generated code (LED1, BUTTON1…). */
  name: string;
  /** Position of the part's first pin, in designer pixels (10 px = 0.1 inch, one breadboard hole). */
  x: number;
  y: number;
  rotation: 0 | 90 | 180 | 270;
  props: Record<string, any>;
}

export interface Wire {
  id: Id;
  /** [part id, pin name]: the board is part 'board', breadboard holes are part 'bb' with pins such as 'a12' or 'tp3'. */
  a: [Id, string];
  b: [Id, string];
  color: string;
  /** Bend points in designer pixels. */
  points?: XY[];
}

export interface XY {
  x: number;
  y: number;
}

/** One element of a program (shared by blocks, flows and sequences): see src/circuits/README.md. */
export type CStmt = { op: string; [k: string]: any };
export type CExpr = { op: string; [k: string]: any } | number | string | boolean;
export type CTrigger = { on: string; [k: string]: any };

export interface CircuitProgram {
  /** How the program is written: blocks, node flow, code, or a light/motion sequence. */
  mode: 'blocks' | 'flow' | 'code' | 'sequence';
  /** Blockly workspace (JSON). */
  blocks?: unknown;
  flow?: CircuitFlow;
  code?: { lang: 'cpp' | 'micropython'; text: string };
  sequence?: CircuitSequence;
  /** Program compiled from blocks, flow or sequence: what the simulator, the live test and the code generators run. */
  ast?: { vars: { name: string; value: number | string }[]; scripts: { on: CTrigger; body: CStmt[] }[] };
  /** The same program lowered to board pins for the core's program runner (written by Studio). */
  compiled?: unknown;
}

export interface FlowNode {
  id: Id;
  type: string;
  x: number;
  y: number;
  props: Record<string, any>;
}

export interface CircuitFlow {
  nodes: FlowNode[];
  /** From a node's output ('out', 'yes', 'no') to a node. */
  links: { id: Id; from: Id; port: string; to: Id }[];
}

export interface CircuitSequence {
  /** Seconds. */
  duration: number;
  loop: boolean;
  /** Start: at power on, or when a button part is pressed. */
  start: 'power' | 'button';
  startPart?: Id;
  tracks: { id: Id; part: Id; property: string; keys: { at: number; value: number | string; ease: 'step' | 'linear' | 'smooth' }[] }[];
}

export interface Circuit {
  id: Id;
  name: string;
  board: BoardId;
  /** Top-left corner of the board drawing in designer pixels. */
  boardAt?: XY;
  breadboard: 'none' | 'half' | 'full';
  breadboardAt?: XY;
  parts: CircuitPart[];
  wires: Wire[];
  program: CircuitProgram;
  /** Where the finished exhibit runs: uploaded onto the board, or driven by a Runner (Raspberry Pi GPIO, or a board over USB with the live firmware). */
  run: 'board' | 'runner';
  /** Serial port of the board (the site's Hardware settings can override it per computer). */
  port?: string;
  /** Uploaded boards connected to a Runner over USB: relay their events to the exhibit. */
  link?: boolean;
  notes?: string;
}

// ---------------------------------------------------------------- 2.0: animation

/**
 * A fill or stroke: a CSS colour (#rrggbb or #rrggbbaa), a gradient or a picture.
 * Gradients without `matrix` run from (x1, y1) to (x2, y2) (radial: centre x1, y1, radius r).
 * With `matrix`, they are drawn in gradient space (−819.2…819.2 along x, the SWF gradient square)
 * and placed by the matrix; `focal` (−1…1) moves a radial gradient's focal point along x.
 * Picture fills place the picture's pixels with `matrix`.
 */
export type Paint =
  | string
  | {
      type: 'linear' | 'radial'; stops: [number, string][]; x1: number; y1: number; x2: number; y2: number; r?: number; focal?: number; matrix?: Matrix2D;
      /** Past the ends: the end colours (pad, the default), the colours mirrored, or repeated. */
      spread?: 'pad' | 'reflect' | 'repeat';
      /** Blend between stops in linear light (brighter in-between colours, as some Flash movies do). */
      linearRgb?: boolean;
    }
  | { type: 'bitmap'; asset: Id; matrix: Matrix2D; repeat?: boolean; smooth?: boolean };

export interface VPath {
  /** SVG path data in the element's coordinates. */
  d: string;
  fill?: Paint;
  stroke?: Paint;
  width?: number;
  cap?: 'butt' | 'round' | 'square';
  join?: 'miter' | 'round' | 'bevel';
  /** Fill rule (imported SWF shapes use even-odd). */
  rule?: 'nonzero' | 'evenodd';
  /** The stroke keeps its width however the shape is scaled. */
  fixedWidth?: boolean;
}

/** a, b, c, d, tx, ty: x' = a·x + c·y + tx, y' = b·x + d·y + ty. */
export type Matrix2D = [number, number, number, number, number, number];

/** Filters on symbol instances. */
export type AnimFilter =
  | { type: 'shadow'; color: string; blur: number; distance: number; angle: number }
  | { type: 'glow'; color: string; blur: number }
  | { type: 'blur'; blur: number };

export type AnimBlend = 'normal' | 'multiply' | 'screen' | 'overlay' | 'darken' | 'lighten' | 'difference' | 'add' | 'hard-light';

/**
 * Colour transform: r·rm + ra, g·gm + ga, b·gm + ba with multipliers 0…1 and additions 0…255
 * (tint, brightness and imported SWF colour effects all become one of these).
 */
export type ColorTransform = [number, number, number, number, number, number];

export type AnimElement =
  | { id: Id; kind: 'shape'; paths: VPath[]; matrix?: Matrix2D }
  | {
      id: Id; kind: 'instance'; symbol: Id; matrix: Matrix2D; alpha: number;
      /** Tint: colour and amount 0…1. */
      tint?: [string, number];
      /** −1 (black) … 1 (white). */
      brightness?: number;
      /** Advanced colour effect (imports); used instead of tint and brightness. */
      cx?: ColorTransform;
      name?: string;
      /** Graphic symbols: frame to start from, and how they play inside the parent timeline. */
      firstFrame?: number;
      loop?: 'loop' | 'once' | 'single';
      blend?: AnimBlend;
      filters?: AnimFilter[];
      /** Buttons: JavaScript run when the button is clicked (released over it); `this` is the timeline that holds the button. */
      onRelease?: string;
    }
  | {
      id: Id; kind: 'text'; text: string; font: string; size: number; color: string; bold?: boolean; italic?: boolean; align: 'left' | 'center' | 'right';
      matrix: Matrix2D; w: number; h: number;
      /** Dynamic text: shows this exhibit variable (text placeholders such as {score} also work in `text`). */
      variable?: string;
      name?: string;
      lineHeight?: number;
    }
  | { id: Id; kind: 'bitmap'; asset: Id; matrix: Matrix2D; w: number; h: number; name?: string }
  | { id: Id; kind: 'group'; children: AnimElement[]; matrix: Matrix2D };

/** Named eases of the ease editor (the same curves as ActionScript's easing classes). */
export type AnimEasePreset =
  | 'quad-in' | 'quad-out' | 'quad-in-out' | 'cubic-in' | 'cubic-out' | 'cubic-in-out' | 'sine-in' | 'sine-out' | 'sine-in-out'
  | 'quart-in' | 'quart-out' | 'quart-in-out' | 'quint-in' | 'quint-out' | 'quint-in-out' | 'circ-in' | 'circ-out' | 'circ-in-out'
  | 'back-in' | 'back-out' | 'back-in-out' | 'bounce-in' | 'bounce-out' | 'bounce-in-out' | 'elastic-in' | 'elastic-out' | 'elastic-in-out'
  | 'expo-in' | 'expo-out' | 'expo-in-out' | 'step';

/** A bone: `el` hangs from `parent` and turns about its joint. */
export interface AnimBoneLink {
  el: Id;
  parent: Id;
  /** The joint does not turn (the element stays at its angle to the parent). */
  fixed?: boolean;
  /** Limits in degrees either side of `rest` (the angle to the parent when the bone was made). */
  min?: number;
  max?: number;
  rest?: number;
}

export interface AnimArmature {
  /** Each element's joint, in its own coordinates (where it turns; where bones from its parent end). */
  joints: Record<Id, [number, number]>;
  bones: AnimBoneLink[];
}

export interface AnimTween {
  type: 'classic' | 'shape';
  /** −100 (ease in) … 100 (ease out). */
  ease: number;
  /** A custom ease used instead of `ease`: Bézier pieces from (0,0) to (1,1): `x1 y1 x2 y2` (as in CSS), then
   * `ax ay x1 y1 x2 y2` for each anchor added in between. */
  curve?: number[];
  /** A named ease used instead of `ease` (and `curve`). */
  preset?: AnimEasePreset;
  /** 0 = the shorter way; n > 0 = clockwise with n extra turns; n < 0 = anticlockwise. */
  rotate?: number;
  /** Along a motion guide: turn with the path. */
  orient?: boolean;
}

export interface AnimKeyframe {
  /** First frame (0-based) and how many frames it lasts. */
  at: number;
  duration: number;
  elements: AnimElement[];
  tween?: AnimTween;
  /** JavaScript run when the frame is entered (this.stop(), this.gotoAndPlay('intro'), exhibit.emit('done')). */
  script?: string;
  label?: string;
  /** Sound started when the frame is entered. */
  sound?: Id;
  /** Shape tweens: shape hints (a, b, c …) in the layer's coordinates; hint i here matches hint i of the next keyframe. */
  hints?: [number, number][];
  /** Camera layers: where the camera looks. */
  camera?: AnimCamera;
}

/** A camera: the stage point at the middle of the view, zoom (1 = 100 %), and turn in degrees. */
export interface AnimCamera {
  x: number;
  y: number;
  zoom: number;
  rotation: number;
}

export interface AnimLayer {
  id: Id;
  name: string;
  /**
   * guide: not shown when playing (motion paths, notes); mask: shows the 'masked' layers right below it only where it
   * has content; camera: its keyframes say where the camera looks (pan, zoom, turn), tweened like other keyframes.
   */
  kind: 'normal' | 'guide' | 'mask' | 'masked' | 'camera';
  visible: boolean;
  locked: boolean;
  outline?: boolean;
  color?: string;
  /** Classic tweens on this layer follow the first path of this guide layer. */
  guide?: Id;
  keyframes: AnimKeyframe[];
  /** Stays fixed in view when a camera layer pans, zooms or turns (titles, HUDs). */
  attached?: boolean;
  /** Bones linking this layer's elements (the Bone tool); keyframes are poses. */
  armature?: AnimArmature;
}

export interface AnimTimeline {
  /** Top layer first, as the timeline panel shows them. */
  layers: AnimLayer[];
}

export interface AnimSymbol {
  id: Id;
  name: string;
  /** graphic: plays in step with its parent; movieclip: has its own playhead and name for scripts; button: frames Up, Over, Down, Hit. */
  kind: 'graphic' | 'button' | 'movieclip';
  timeline: AnimTimeline;
  /** Library folder ('' = top). */
  folder?: string;
  /** ActionScript 3: the class its instances are (Export for ActionScript), e.g. Enemy or game.Enemy. */
  linkage?: string;
  /** ActionScript 3: the base class of a linkage class with no .as file (flash.display.MovieClip when empty). */
  base?: string;
}

/** An ActionScript 3 class file of an animation. */
export interface AnimClassFile {
  /** Path with folders as package names: game/Enemy.as */
  path: string;
  source: string;
}

export interface Animation {
  id: Id;
  name: string;
  width: number;
  height: number;
  fps: number;
  background: string;
  timeline: AnimTimeline;
  library: AnimSymbol[];
  /** The SWF it was imported from (kept so the original can still be played). */
  source?: Id;
  /** Language of its frame scripts: JavaScript (the default) or ActionScript 3. */
  script?: 'js' | 'as3';
  /** ActionScript 3: the document class (the main timeline is an instance of it). */
  docClass?: string;
  /** ActionScript 3 class files. */
  classes?: AnimClassFile[];
}

// ---------------------------------------------------------------- 2.0: dioramas

export interface DioramaPiece {
  id: Id;
  /** Catalogue part (town.floor-cobble, town.wall-brick-window, prop.crate …) or a model asset (`asset:<id>`). */
  part: string;
  /**
   * Kits: grid cell (x column, y level, z row); walls sit on a cell edge: rotation 0/180 the edge
   * at the cell's back (−z) side, 90/270 the edge at its left (−x) side; the rotation is where the
   * wall's decorated front faces. Scenes: millimetres from the case centre (y above the ground).
   */
  x: number;
  y: number;
  z: number;
  /** Degrees about the vertical axis. */
  rotation: number;
  scale?: number;
  /** Replaces the part's main colour. */
  color?: string;
}

export interface DioramaCustomPart {
  id: Id;
  name: string;
  /** floor: the model stands on a floor tile; wall: on the front of a wall panel; prop: on its own. */
  kind: 'floor' | 'wall' | 'prop';
  /** A model asset. */
  asset: Id;
  /** Degrees about x, y and z that stand the model the right way up. */
  turn?: Vec3;
}

export interface Diorama {
  id: Id;
  name: string;
  kind: 'kit' | 'scene';
  /** Model scale as 1:n (12, 18, 24, 35, 72, 87, 144 …). */
  scale: number;
  /** Kits: grid cells (columns, rows, levels) and cell size in millimetres. */
  grid: Vec3;
  cell: number;
  /** Kits: wall height of each level in millimetres (from the scale when absent). */
  storey?: number;
  /** Kits: a display frame around the floor (border pieces keyed to the tiles). */
  base?: 'none' | 'frame';
  /** Kits: clearance of slots and keys in millimetres (printer fit). */
  fit?: number;
  /** Kits: how floor tiles join (bow-tie keys by default; dog-bone clips; magnets in pockets under each edge). */
  joints?: 'keys' | 'clips' | 'magnets';
  /** Kits: magnet diameter and height in millimetres (joints: magnets). */
  magnet?: Vec2;
  /** Kits: parts made from the exhibit's models, fitted onto the kit's own floor tiles or wall panels. */
  custom?: DioramaCustomPart[];
  collection: string;
  pieces: DioramaPiece[];
  /** Scenes: case inside size in millimetres (width, depth, height). */
  case?: Vec3;
  backdrop?: { shape: 'flat' | 'curved' | 'none'; image?: Id; color: string };
  /** Scenes: ground heights in millimetres at cols × rows points over the case floor (row by row, back to front), with a colour per point. */
  terrain?: { cols: number; rows: number; heights: number[]; paint: string[] };
  /** Scenes: a water surface at this height (millimetres). */
  water?: { level: number; color: string };
  /** Scenes: a glass front and top drawn in the editor. */
  glass?: boolean;
  lights?: { id: Id; kind: 'spot' | 'area' | 'point'; position: Vec3; target: Vec3; color: string; intensity: number }[];
  viewpoints?: { id: Id; name: string; position: Vec3; target: Vec3 }[];
  /** Printer bed for kits (millimetres). */
  bed?: Vec2;
}

// ---------------------------------------------------------------- 2.0: outside data

export interface DataSource {
  id: Id;
  name: string;
  /**
   * http: polled web address; graphql: a GraphQL API (query read every so often); sql: a database
   * query; file: a data file in the exhibit; mqtt: messages on a topic; ws: a WebSocket feed; hook:
   * pushed to this exhibit's webhook.
   */
  kind: 'http' | 'graphql' | 'sql' | 'file' | 'mqtt' | 'ws' | 'hook';
  url?: string;
  method?: 'GET' | 'POST';
  /** Headers; values may name a site secret as {secret:name} or an OAuth 2 account's token as {oauth:name}. */
  headers?: [string, string][];
  body?: string;
  /** graphql: the query and its variables (JSON). */
  query?: string;
  variables?: string;
  /** sql: a database from Connections (or `asset`, a SQLite file of the exhibit), the query and its values
   * (`?` / `$1` in the SQL; each value a text with {placeholders}, `{name}` alone keeping its kind). */
  db?: string;
  sql?: string;
  params?: string[];
  /** ws: a message sent when the connection opens (to subscribe). */
  hello?: string;
  format: 'json' | 'csv' | 'xml' | 'rss' | 'sparql' | 'text';
  /** Seconds between reads (http, file). */
  interval: number;
  asset?: Id;
  topic?: string;
  /** hook: the name in the webhook address (/hook/<name>). */
  hook?: string;
  /** Values copied into variables: a path like `main.temp`, `items[0].title`, `rows[2].price`. */
  maps: { var: string; path: string }[];
  /** A list copied into a list variable (each item a value or an object with the named fields). */
  list?: { var: string; path: string; fields?: string[]; max?: number };
}

// ---------------------------------------------------------------- helpers

/** Fills the parts a document may not have (1.0 files lack the 2.0 parts; hand-written files may
 * leave out lists and settings). */
export function normalize(doc: Exhibit): Exhibit {
  doc.languages ??= ['en'];
  doc.assets ??= {};
  doc.variables ??= [];
  doc.rules ??= [];
  doc.timelines ??= [];
  doc.devices ??= [];
  doc.audience ??= { decks: [] };
  doc.audience.decks ??= [];
  doc.booth ??= { enabled: false, screen: doc.screens?.[0]?.id ?? '', photo: true, video: true, countdown: 3, videoSeconds: 6, keepMinutes: 30, backgrounds: [], idleCycle: 8, title: 'Green-screen booth' };
  doc.booth.backgrounds ??= [];
  doc.settings ??= { idleSeconds: 0, autoplay: '', hideCursor: true };
  doc.compositions ??= [];
  doc.controls ??= [];
  doc.networks ??= [];
  doc.circuits ??= [];
  doc.animations ??= [];
  doc.dioramas ??= [];
  doc.data ??= { sources: [] };
  doc.data.sources ??= [];
  doc.extensions ??= {};
  doc.plugins ??= [];
  doc.shaders ??= [];
  doc.streams ??= [];
  doc.lighting ??= { fixtures: [], outputs: [] };
  doc.lighting.fixtures ??= [];
  doc.lighting.outputs ??= [];
  return doc;
}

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
