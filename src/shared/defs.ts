// Declarative definitions: every layer type lists its default size, default properties and the
// fields Studio's inspector shows. Adding a layer type = one entry here + one view in engine/layers.

import {
  type Exhibit, type Layer, type LayerType, type Scene, type Screen, type Output, type Warp, type Blend,
  type ColorCorrection, type Deck, type Slide, type SlideType, type Timeline, type Rule, type Device,
  FORMAT, VERSION, newId,
} from './model';

export type FieldKind =
  | 'text' | 'longtext' | 'i18n' | 'number' | 'range' | 'color' | 'bool' | 'select' | 'asset' | 'var'
  | 'channel' | 'font' | 'deck' | 'timeline' | 'json' | 'list' | 'camera';

export interface FieldDef {
  key: string;
  label: string;
  kind: FieldKind;
  min?: number;
  max?: number;
  step?: number;
  options?: [string, string][];
  assetKind?: string;
  help?: string;
  /** Show only when another property has one of these values. */
  when?: [string, unknown[]];
}

export interface LayerDef {
  type: LayerType;
  label: string;
  group: 'Basic' | 'Media' | 'Controls' | 'Data' | 'Science' | 'Live' | 'Extend';
  icon: string;
  size: [number, number];
  /** Pressable by visitors (gets a "When pressed" action list). */
  pressable: boolean;
  defaults: Record<string, unknown>;
  fields: FieldDef[];
  help: string;
}

const FONTS: [string, string][] = [
  ['Noto Sans', 'Noto Sans (all scripts)'],
  ['JetBrains Mono', 'JetBrains Mono'],
  ['serif', 'Serif'],
];

const textStyle: FieldDef[] = [
  { key: 'font', label: 'Font', kind: 'font', options: FONTS },
  { key: 'size', label: 'Size', kind: 'number', min: 6, max: 600 },
  { key: 'weight', label: 'Weight', kind: 'select', options: [['400', 'Regular'], ['600', 'Semibold'], ['700', 'Bold']] },
  { key: 'color', label: 'Colour', kind: 'color' },
  { key: 'align', label: 'Align', kind: 'select', options: [['left', 'Left'], ['center', 'Centre'], ['right', 'Right']] },
  { key: 'valign', label: 'Vertical', kind: 'select', options: [['top', 'Top'], ['middle', 'Middle'], ['bottom', 'Bottom']] },
  { key: 'lineHeight', label: 'Line height', kind: 'range', min: 0.8, max: 2.5, step: 0.05 },
];

const fit: FieldDef = { key: 'fit', label: 'Fit', kind: 'select', options: [['contain', 'Show all'], ['cover', 'Fill (crop)'], ['fill', 'Stretch']] };

const source: FieldDef[] = [
  { key: 'source', label: 'Shows', kind: 'select', options: [['var', 'A variable'], ['channel', 'A sensor channel']] },
  { key: 'var', label: 'Variable', kind: 'var', when: ['source', ['var']] },
  { key: 'channel', label: 'Channel', kind: 'channel', when: ['source', ['channel']] },
  { key: 'min', label: 'Minimum', kind: 'number' },
  { key: 'max', label: 'Maximum', kind: 'number' },
];

export const LAYERS: LayerDef[] = [
  {
    type: 'text', label: 'Text', group: 'Basic', icon: 'T', size: [480, 120], pressable: true,
    help: 'Write {name} to show a variable, e.g. "Score: {score}".',
    defaults: { text: 'New text', font: 'Noto Sans', size: 48, weight: '400', color: '#e6edf3', align: 'left', valign: 'top', lineHeight: 1.25, background: '', padding: 0 },
    fields: [{ key: 'text', label: 'Text', kind: 'i18n' }, ...textStyle, { key: 'background', label: 'Background', kind: 'color' }, { key: 'padding', label: 'Padding', kind: 'number', min: 0, max: 400 }],
  },
  {
    type: 'button', label: 'Button', group: 'Controls', icon: '▣', size: [320, 96], pressable: true,
    help: 'Choose what happens under "When pressed".',
    defaults: { label: 'Button', font: 'Noto Sans', size: 36, weight: '600', color: '#ffffff', background: '#238636', pressed: '#2ea043', radius: 16, image: '', border: '' },
    fields: [
      { key: 'label', label: 'Label', kind: 'i18n' }, { key: 'font', label: 'Font', kind: 'font', options: FONTS },
      { key: 'size', label: 'Size', kind: 'number', min: 6, max: 300 }, { key: 'weight', label: 'Weight', kind: 'select', options: [['400', 'Regular'], ['600', 'Semibold'], ['700', 'Bold']] },
      { key: 'color', label: 'Text colour', kind: 'color' }, { key: 'background', label: 'Background', kind: 'color' },
      { key: 'pressed', label: 'Pressed', kind: 'color' }, { key: 'border', label: 'Border', kind: 'color' },
      { key: 'radius', label: 'Corner radius', kind: 'number', min: 0, max: 500 }, { key: 'image', label: 'Picture', kind: 'asset', assetKind: 'image' },
    ],
  },
  {
    type: 'image', label: 'Picture', group: 'Media', icon: '◩', size: [640, 360], pressable: true,
    help: 'PNG, JPEG, WebP, SVG or GIF.',
    defaults: { asset: '', fit: 'contain', radius: 0 },
    fields: [{ key: 'asset', label: 'Picture', kind: 'asset', assetKind: 'image' }, fit, { key: 'radius', label: 'Corner radius', kind: 'number', min: 0, max: 2000 }],
  },
  {
    type: 'video', label: 'Video', group: 'Media', icon: '▶', size: [960, 540], pressable: true,
    help: 'MP4 (H.264), WebM (VP8/VP9/AV1). Synced videos follow a timeline on every computer.',
    defaults: { asset: '', fit: 'contain', loop: true, autoplay: true, volume: 1, timeline: '', offset: 0 },
    fields: [
      { key: 'asset', label: 'Video', kind: 'asset', assetKind: 'video' }, fit,
      { key: 'autoplay', label: 'Play when shown', kind: 'bool' }, { key: 'loop', label: 'Loop', kind: 'bool' },
      { key: 'volume', label: 'Volume', kind: 'range', min: 0, max: 1, step: 0.05 },
      { key: 'timeline', label: 'Follow timeline', kind: 'timeline', help: 'Keeps the video frame-locked to a timeline across outputs and computers.' },
      { key: 'offset', label: 'Starts at timeline second', kind: 'number', step: 0.1 },
    ],
  },
  {
    type: 'audio', label: 'Sound', group: 'Media', icon: '♪', size: [160, 160], pressable: false,
    help: 'Plays while the scene is shown, on outputs that play sound.',
    defaults: { asset: '', loop: true, autoplay: true, volume: 1, timeline: '' },
    fields: [
      { key: 'asset', label: 'Sound', kind: 'asset', assetKind: 'audio' }, { key: 'autoplay', label: 'Play when shown', kind: 'bool' },
      { key: 'loop', label: 'Loop', kind: 'bool' }, { key: 'volume', label: 'Volume', kind: 'range', min: 0, max: 1, step: 0.05 },
      { key: 'timeline', label: 'Follow timeline', kind: 'timeline' },
    ],
  },
  {
    type: 'shape', label: 'Shape', group: 'Basic', icon: '■', size: [320, 320], pressable: true,
    help: 'Rectangles, ellipses, lines and triangles; also invisible hotspots (no fill).',
    defaults: { shape: 'rect', fill: '#30363d', stroke: '', strokeWidth: 4, radius: 0 },
    fields: [
      { key: 'shape', label: 'Shape', kind: 'select', options: [['rect', 'Rectangle'], ['ellipse', 'Ellipse'], ['triangle', 'Triangle'], ['line', 'Line']] },
      { key: 'fill', label: 'Fill', kind: 'color' }, { key: 'stroke', label: 'Outline', kind: 'color' },
      { key: 'strokeWidth', label: 'Outline width', kind: 'number', min: 0, max: 200 },
      { key: 'radius', label: 'Corner radius', kind: 'number', min: 0, max: 2000, when: ['shape', ['rect']] },
    ],
  },
  {
    type: 'slider', label: 'Slider', group: 'Controls', icon: '⊶', size: [560, 80], pressable: false,
    help: 'Sets a variable as visitors drag it.',
    defaults: { var: 'level', min: 0, max: 100, step: 1, color: '#58a6ff', track: '#30363d', vertical: false },
    fields: [
      { key: 'var', label: 'Variable', kind: 'var' }, { key: 'min', label: 'Minimum', kind: 'number' }, { key: 'max', label: 'Maximum', kind: 'number' },
      { key: 'step', label: 'Step', kind: 'number', min: 0 }, { key: 'color', label: 'Colour', kind: 'color' }, { key: 'track', label: 'Track', kind: 'color' },
      { key: 'vertical', label: 'Vertical', kind: 'bool' },
    ],
  },
  {
    type: 'toggle', label: 'Switch', group: 'Controls', icon: '◐', size: [200, 96], pressable: false,
    help: 'Turns a variable on and off.',
    defaults: { var: 'on', color: '#3fb950', off: '#30363d' },
    fields: [{ key: 'var', label: 'Variable', kind: 'var' }, { key: 'color', label: 'On colour', kind: 'color' }, { key: 'off', label: 'Off colour', kind: 'color' }],
  },
  {
    type: 'input', label: 'Text box', group: 'Controls', icon: '⌨', size: [640, 96], pressable: false,
    help: 'Visitors type an answer; the variable is set when they press Enter or Done.',
    defaults: { var: 'answer', placeholder: 'Type here…', size: 36, color: '#e6edf3', background: '#0d1117', maxLength: 80 },
    fields: [
      { key: 'var', label: 'Variable', kind: 'var' }, { key: 'placeholder', label: 'Hint', kind: 'i18n' },
      { key: 'size', label: 'Text size', kind: 'number', min: 8, max: 200 }, { key: 'color', label: 'Colour', kind: 'color' },
      { key: 'background', label: 'Background', kind: 'color' }, { key: 'maxLength', label: 'Max letters', kind: 'number', min: 1, max: 2000 },
    ],
  },
  {
    type: 'drawing', label: 'Drawing pad', group: 'Controls', icon: '✎', size: [800, 600], pressable: false,
    help: 'Visitors draw; "Send" adds the drawing to a list variable that a gallery can show anywhere.',
    defaults: { var: 'drawings', background: '#ffffff', colors: '#111111,#e5534b,#3fb950,#58a6ff,#d29922', brush: 8, keep: 24 },
    fields: [
      { key: 'var', label: 'Send to list', kind: 'var' }, { key: 'background', label: 'Paper', kind: 'color' },
      { key: 'colors', label: 'Pens (comma list)', kind: 'text' }, { key: 'brush', label: 'Pen width', kind: 'number', min: 1, max: 100 },
      { key: 'keep', label: 'Keep newest', kind: 'number', min: 1, max: 500 },
    ],
  },
  {
    type: 'gallery', label: 'Gallery', group: 'Data', icon: '▦', size: [960, 540], pressable: false,
    help: 'Shows pictures from a list variable (drawings, booth photos) as a grid or slideshow.',
    defaults: { var: 'drawings', layout: 'grid', columns: 4, seconds: 5, background: '' },
    fields: [
      { key: 'var', label: 'List variable', kind: 'var' },
      { key: 'layout', label: 'Layout', kind: 'select', options: [['grid', 'Grid'], ['slideshow', 'Slideshow'], ['drift', 'Floating']] },
      { key: 'columns', label: 'Columns', kind: 'number', min: 1, max: 12 }, { key: 'seconds', label: 'Seconds per picture', kind: 'number', min: 1 },
      { key: 'background', label: 'Background', kind: 'color' },
    ],
  },
  {
    type: 'gauge', label: 'Gauge', group: 'Data', icon: '◔', size: [360, 360], pressable: false,
    help: 'A dial or bar showing a variable or a live sensor value.',
    defaults: { source: 'var', var: 'level', channel: '', min: 0, max: 100, units: '', style: 'dial', color: '#58a6ff', label: '' },
    fields: [...source, { key: 'units', label: 'Units', kind: 'text' }, { key: 'label', label: 'Label', kind: 'i18n' }, { key: 'style', label: 'Style', kind: 'select', options: [['dial', 'Dial'], ['bar', 'Bar'], ['number', 'Number']] }, { key: 'color', label: 'Colour', kind: 'color' }],
  },
  {
    type: 'chart', label: 'Live chart', group: 'Data', icon: '⌇', size: [800, 360], pressable: false,
    help: 'Plots a value over the last seconds.',
    defaults: { source: 'channel', var: '', channel: 'dial', min: 0, max: 100, seconds: 20, color: '#3fb950', fill: true, label: '' },
    fields: [...source, { key: 'seconds', label: 'Time window (s)', kind: 'number', min: 1, max: 3600 }, { key: 'label', label: 'Label', kind: 'i18n' }, { key: 'color', label: 'Colour', kind: 'color' }, { key: 'fill', label: 'Fill area', kind: 'bool' }],
  },
  {
    type: 'qr', label: 'QR code', group: 'Data', icon: '▩', size: [320, 320], pressable: false,
    help: 'Any text or link; {audience.url} is the live audience join link.',
    defaults: { text: '{audience.url}', color: '#000000', background: '#ffffff' },
    fields: [{ key: 'text', label: 'Text or link', kind: 'text' }, { key: 'color', label: 'Colour', kind: 'color' }, { key: 'background', label: 'Background', kind: 'color' }],
  },
  {
    type: 'clock', label: 'Clock / timer', group: 'Data', icon: '◷', size: [360, 120], pressable: false,
    help: 'Time of day, date, a countdown to a variable or a timeline position.',
    defaults: { mode: 'time', var: '', timeline: '', font: 'JetBrains Mono', size: 64, weight: '600', color: '#e6edf3', align: 'center', valign: 'middle', lineHeight: 1.2 },
    fields: [
      { key: 'mode', label: 'Shows', kind: 'select', options: [['time', 'Time of day'], ['date', 'Date'], ['countdown', 'Countdown (seconds in a variable)'], ['timeline', 'Timeline position']] },
      { key: 'var', label: 'Variable', kind: 'var', when: ['mode', ['countdown']] }, { key: 'timeline', label: 'Timeline', kind: 'timeline', when: ['mode', ['timeline']] },
      ...textStyle,
    ],
  },
  {
    type: 'model', label: '3D model', group: 'Media', icon: '⬢', size: [720, 720], pressable: true,
    help: 'GLB, glTF (embedded) or OBJ. Visitors can turn it by dragging.',
    defaults: { asset: '', interactive: true, autoRotate: 12, background: '', exposure: 1, animation: '' },
    fields: [
      { key: 'asset', label: 'Model', kind: 'asset', assetKind: 'model' }, { key: 'interactive', label: 'Visitors can turn it', kind: 'bool' },
      { key: 'autoRotate', label: 'Auto-rotate (°/s)', kind: 'number', min: -360, max: 360 }, { key: 'exposure', label: 'Exposure', kind: 'range', min: 0.2, max: 3, step: 0.05 },
      { key: 'background', label: 'Background', kind: 'color' }, { key: 'animation', label: 'Animation name', kind: 'text' },
    ],
  },
  {
    type: 'globe', label: 'Globe', group: 'Science', icon: '◍', size: [720, 720], pressable: false,
    help: 'A rotating planet from an equirectangular map (2:1). Spin follows a variable or a dial.',
    defaults: { asset: '', spin: 6, var: '', tilt: 23.4, interactive: true, atmosphere: '#58a6ff', night: false },
    fields: [
      { key: 'asset', label: 'Map (2:1)', kind: 'asset', assetKind: 'image' }, { key: 'spin', label: 'Spin (°/s)', kind: 'number', min: -360, max: 360 },
      { key: 'var', label: 'Longitude from variable', kind: 'var' }, { key: 'tilt', label: 'Tilt (°)', kind: 'number', min: -90, max: 90 },
      { key: 'interactive', label: 'Visitors can turn it', kind: 'bool' }, { key: 'atmosphere', label: 'Atmosphere', kind: 'color' },
    ],
  },
  {
    type: 'solar', label: 'Solar system', group: 'Science', icon: '☉', size: [960, 720], pressable: false,
    help: 'Planets orbit at their real relative periods; speed and highlighted planet can follow variables.',
    defaults: { daysPerSecond: 20, speedVar: '', highlightVar: 'planet', labels: true, outer: true },
    fields: [
      { key: 'daysPerSecond', label: 'Days per second', kind: 'number', min: 0, max: 100000 }, { key: 'speedVar', label: 'Speed from variable', kind: 'var' },
      { key: 'highlightVar', label: 'Highlight planet named in', kind: 'var' }, { key: 'labels', label: 'Names', kind: 'bool' }, { key: 'outer', label: 'Outer planets', kind: 'bool' },
    ],
  },
  {
    type: 'particles', label: 'Particles', group: 'Science', icon: '⁂', size: [1280, 720], pressable: false,
    help: 'A particle field that flows, follows a point (motion sensor, touch) or bursts on events.',
    defaults: { count: 4000, color: '#58a6ff', color2: '#d2a8ff', size: 3, mode: 'flow', xVar: '', yVar: '', touch: true, burstVar: '' },
    fields: [
      { key: 'mode', label: 'Behaviour', kind: 'select', options: [['flow', 'Flow field'], ['attract', 'Follow a point'], ['orbit', 'Orbit']] },
      { key: 'count', label: 'Particles', kind: 'number', min: 100, max: 100000 }, { key: 'size', label: 'Size', kind: 'number', min: 1, max: 30 },
      { key: 'color', label: 'Colour', kind: 'color' }, { key: 'color2', label: 'Second colour', kind: 'color' },
      { key: 'xVar', label: 'Point x from variable (0–1)', kind: 'var' }, { key: 'yVar', label: 'Point y from variable (0–1)', kind: 'var' },
      { key: 'touch', label: 'Follow touches', kind: 'bool' }, { key: 'burstVar', label: 'Burst when this variable changes', kind: 'var' },
    ],
  },
  {
    type: 'fractal', label: 'Fractal', group: 'Science', icon: '❋', size: [960, 720], pressable: false,
    help: 'Mandelbrot or Julia set drawn on the graphics card; zoom can follow a variable.',
    defaults: { kind: 'mandelbrot', zoomVar: '', zoom: 1, cx: -0.6, cy: 0, juliaX: -0.8, juliaY: 0.156, animate: true, palette: 'ocean' },
    fields: [
      { key: 'kind', label: 'Set', kind: 'select', options: [['mandelbrot', 'Mandelbrot'], ['julia', 'Julia']] },
      { key: 'zoom', label: 'Zoom', kind: 'number', min: 0.1 }, { key: 'zoomVar', label: 'Zoom from variable', kind: 'var' },
      { key: 'cx', label: 'Centre x', kind: 'number', step: 0.001 }, { key: 'cy', label: 'Centre y', kind: 'number', step: 0.001 },
      { key: 'animate', label: 'Animate colours', kind: 'bool' },
      { key: 'palette', label: 'Palette', kind: 'select', options: [['ocean', 'Ocean'], ['fire', 'Fire'], ['mono', 'Mono']] },
    ],
  },
  {
    type: 'camera', label: 'Camera', group: 'Live', icon: '◉', size: [1920, 1080], pressable: false,
    help: 'A live camera. Green screen removes the backdrop; AI cut-out works without one.',
    defaults: { camera: '', mode: 'chroma', key: '#00b140', tolerance: 0.16, softness: 0.08, spill: 0.6, crop: [0, 0, 0, 0], mirror: true, fit: 'cover', scale: 1, offsetX: 0, offsetY: 0 },
    fields: [
      { key: 'camera', label: 'Camera', kind: 'camera' },
      { key: 'mode', label: 'Background', kind: 'select', options: [['chroma', 'Remove green/blue screen'], ['ai', 'AI cut-out (no screen needed)'], ['none', 'Keep camera picture']] },
      { key: 'key', label: 'Key colour', kind: 'color', when: ['mode', ['chroma']] },
      { key: 'tolerance', label: 'Tolerance', kind: 'range', min: 0, max: 0.6, step: 0.005, when: ['mode', ['chroma']] },
      { key: 'softness', label: 'Edge softness', kind: 'range', min: 0, max: 0.4, step: 0.005, when: ['mode', ['chroma', 'ai']] },
      { key: 'spill', label: 'Spill removal', kind: 'range', min: 0, max: 1, step: 0.05, when: ['mode', ['chroma']] },
      { key: 'mirror', label: 'Mirror', kind: 'bool' }, fit,
      { key: 'scale', label: 'Person size', kind: 'range', min: 0.3, max: 2.5, step: 0.01 },
      { key: 'offsetX', label: 'Move sideways', kind: 'range', min: -0.5, max: 0.5, step: 0.005 },
      { key: 'offsetY', label: 'Move up/down', kind: 'range', min: -0.5, max: 0.5, step: 0.005 },
      { key: 'crop', label: 'Trim edges (L,R,T,B)', kind: 'json' },
    ],
  },
  {
    type: 'audience', label: 'Live audience board', group: 'Live', icon: '☰', size: [1920, 1080], pressable: false,
    help: 'Shows the running live audience session (join code, questions, results, leaderboard) — also through projection mapping.',
    defaults: { view: 'auto', theme: 'dark' },
    fields: [
      { key: 'view', label: 'Shows', kind: 'select', options: [['auto', 'Follow the presenter'], ['join', 'Join code'], ['leaderboard', 'Leaderboard'], ['qa', 'Audience questions']] },
      { key: 'theme', label: 'Theme', kind: 'select', options: [['dark', 'Dark'], ['light', 'Light']] },
    ],
  },
  {
    type: 'booth', label: 'Booth panel', group: 'Live', icon: '⧉', size: [1920, 1080], pressable: false,
    help: 'Countdown, flash, the download QR code and "step in" messages for the green-screen booth.',
    defaults: { prompt: 'Step in front of the green screen', scan: 'Scan to take it home', size: 56, color: '#ffffff' },
    fields: [{ key: 'prompt', label: 'Waiting message', kind: 'i18n' }, { key: 'scan', label: 'QR message', kind: 'i18n' }, { key: 'size', label: 'Text size', kind: 'number', min: 10 }, { key: 'color', label: 'Colour', kind: 'color' }],
  },
  {
    type: 'web', label: 'Web interactive', group: 'Extend', icon: '⌘', size: [1280, 720], pressable: false,
    help: 'A local HTML5 interactive (e.g. a PhET simulation) from the exhibit folder. Kiosk outputs only: it cannot be warped.',
    defaults: { asset: '', page: 'index.html', zoom: 1 },
    fields: [{ key: 'asset', label: 'HTML file or folder', kind: 'asset', assetKind: 'web' }, { key: 'page', label: 'Start page', kind: 'text' }, { key: 'zoom', label: 'Zoom', kind: 'range', min: 0.25, max: 3, step: 0.05 }],
  },
  {
    type: 'plugin', label: 'Plug-in', group: 'Extend', icon: '⧈', size: [960, 540], pressable: true,
    help: 'Your own JavaScript module drawing into a canvas; it is mapped and blended like any layer. See docs/PLUGINS.md.',
    defaults: { plugin: '', config: {} },
    fields: [{ key: 'plugin', label: 'Plug-in', kind: 'select', options: [] }, { key: 'config', label: 'Settings (JSON)', kind: 'json' }],
  },
];

export const LAYER: Record<string, LayerDef> = Object.fromEntries(LAYERS.map((d) => [d.type, d]));

export function makeLayer(type: LayerType, x = 80, y = 80): Layer {
  const def = LAYER[type];
  return {
    id: newId('L'), type, name: def.label, x, y, w: def.size[0], h: def.size[1],
    rotation: 0, opacity: 1, visible: true, locked: false,
    props: structuredClone(def.defaults), actions: def.pressable ? [] : undefined,
  };
}

// ---------------------------------------------------------------- factories

export function makeScene(name: string, w: number, h: number, background = '#0d1117'): Scene {
  return { id: newId('S'), name, width: w, height: h, background, layers: [], transition: { type: 'fade', duration: 0.4 } };
}

export function makeScreen(name: string, w: number, h: number, start: string): Screen {
  return { id: newId('D'), name, width: w, height: h, start, idleSeconds: 0 };
}

export function defaultWarp(): Warp {
  return { corners: [[0, 0], [1, 0], [1, 1], [0, 1]], grid: { cols: 2, rows: 2, offsets: [[0, 0], [0, 0], [0, 0], [0, 0]] } };
}

export function defaultBlend(): Blend {
  return { mode: 'auto', group: '', stack: '', edges: [0, 0, 0, 0], feather: 1, curve: 2, gamma: 2.2 };
}

export function defaultColor(): ColorCorrection {
  return { brightness: 0, contrast: 1, saturation: 1, gamma: 1, gain: [1, 1, 1], blackLift: 0 };
}

export function makeOutput(name: string, node: string, screen: string, resolution: [number, number], kind: Output['kind'] = 'monitor', index = 0): Output {
  return {
    id: newId('O'), name, node, kind, display: { monitor: '', index, region: [] }, resolution, rotation: 0, flipX: false, flipY: false,
    source: { type: 'screen', screen, view: [0, 0, 1, 1] }, warp: defaultWarp(), blend: defaultBlend(), masks: [], color: defaultColor(),
    touch: kind === 'touch', audio: true,
  };
}

export function makeSlide(type: SlideType): Slide {
  const base: Slide = { id: newId('Q'), type, title: '', seconds: 0, points: 0 };
  switch (type) {
    case 'content': return { ...base, title: 'Welcome!', body: 'Scan the code to join.', layout: 'title' };
    case 'choice': return { ...base, title: 'Which planet is the largest?', options: [{ text: 'Earth' }, { text: 'Jupiter', correct: true }, { text: 'Mars' }, { text: 'Venus' }], seconds: 20, points: 1000 };
    case 'multi': return { ...base, title: 'Which of these are noble gases?', options: [{ text: 'Neon', correct: true }, { text: 'Oxygen' }, { text: 'Argon', correct: true }, { text: 'Nitrogen' }], seconds: 30, points: 1000 };
    case 'image-choice': return { ...base, title: 'Which picture shows a honeybee?', options: [{ text: 'A' }, { text: 'B', correct: true }, { text: 'C' }], seconds: 20, points: 1000 };
    case 'type': return { ...base, title: 'What gas do plants take in?', accepted: ['carbon dioxide', 'co2'], seconds: 30, points: 1000 };
    case 'number': return { ...base, title: 'In what year did Chandrayaan-3 land on the Moon?', answer: 2023, tolerance: 0, seconds: 30, points: 1000 };
    case 'order': return { ...base, title: 'Put the planets in order from the Sun', options: [{ text: 'Mercury' }, { text: 'Venus' }, { text: 'Earth' }, { text: 'Mars' }], seconds: 40, points: 1000 };
    case 'match': return { ...base, title: 'Match the scientist to the discovery', pairs: [['C. V. Raman', 'Scattering of light'], ['J. C. Bose', 'Plant responses'], ['S. N. Bose', 'Boson statistics']], seconds: 45, points: 1000 };
    case 'categorise': return { ...base, title: 'Living or non-living?', groups: [{ name: 'Living', items: ['Fungus', 'Coral'] }, { name: 'Non-living', items: ['Crystal', 'Cloud'] }], seconds: 45, points: 1000 };
    case 'pin': return { ...base, title: 'Tap where Bengaluru is', target: [0.42, 0.78, 0.06], seconds: 30, points: 1000 };
    case 'poll': return { ...base, title: 'Which gallery should open next?', options: [{ text: 'Robots' }, { text: 'Oceans' }, { text: 'Space' }], live: true };
    case 'wordcloud': return { ...base, title: 'One word for science?', limit: 3, live: true };
    case 'scale': return { ...base, title: 'How did you find the show?', statements: ['Fun', 'Easy to follow'], max: 5, labels: ['Not at all', 'Very'], live: true };
    case 'ranking': return { ...base, title: 'Rank these inventions', options: [{ text: 'Wheel' }, { text: 'Printing press' }, { text: 'Internet' }], live: true };
    case 'ideas': return { ...base, title: 'What should we build next?', limit: 3, voting: true, live: true };
    case 'qa': return { ...base, title: 'Ask the scientist' };
    case 'spinner': return { ...base, title: 'Who wins the prize?', entries: [], removeWinner: true };
  }
}

export function makeDeck(title = 'Live session'): Deck {
  return {
    id: newId('K'), title,
    slides: [makeSlide('content'), makeSlide('choice'), makeSlide('poll'), makeSlide('wordcloud')],
    settings: { teams: [], leaderboard: 'each', speedBonus: true, anonymous: false, reactions: true, qa: true, selfPaced: false, theme: 'dark' },
  };
}

export function makeTimeline(name: string): Timeline {
  return { id: newId('T'), name, duration: 30, loop: false, cues: [], tracks: [], markers: [] };
}

export function makeRule(): Rule {
  return { id: newId('R'), name: '', enabled: true, when: { type: 'event', name: '' }, if: [], do: [] };
}

export function makeDevice(name: string, node: string): Device {
  return {
    id: newId('V'), name, transport: 'serial', protocol: 'oes1', node,
    channels: [{ name: 'dial', direction: 'in', min: 0, max: 1023 }, { name: 'button', direction: 'in', min: 0, max: 1 }, { name: 'lamp', direction: 'out', min: 0, max: 1 }],
    settings: { port: '', baud: 115200 },
  };
}

export function makeExhibit(title = 'Untitled exhibit', w = 1920, h = 1080): Exhibit {
  const scene = makeScene('Home', w, h);
  const screen = makeScreen('Main screen', w, h, scene.id);
  const node = { id: 'pc1', name: 'Computer 1' };
  const out = makeOutput('Monitor 1', node.id, screen.id, [w, h], 'touch');
  return {
    format: FORMAT, version: VERSION, id: newId('X'), title, languages: ['en'], assets: {},
    screens: [screen], scenes: [scene], variables: [], rules: [], timelines: [],
    installation: { template: 'Kiosk', nodes: [node], surfaces: [], outputs: [out], viewer: [0, 1.6, 0] },
    devices: [], audience: { decks: [] },
    booth: { enabled: false, screen: screen.id, photo: true, video: true, countdown: 3, videoSeconds: 6, keepMinutes: 30, backgrounds: [], idleCycle: 8, title: 'Green-screen booth' },
    settings: { idleSeconds: 0, autoplay: '', hideCursor: true },
    plugins: [], extensions: {},
  };
}

/** Every scene that shows on a screen: its start scene first, then scenes of the same size in order. */
export function scenesOf(ex: Exhibit, screenId: string): Scene[] {
  const screen = ex.screens.find((s) => s.id === screenId);
  if (!screen) return [];
  const own = ex.scenes.filter((s) => s.width === screen.width && s.height === screen.height);
  return own.length ? own : ex.scenes;
}

export function findLayer(ex: Exhibit, id: string): { scene: Scene; layer: Layer } | null {
  for (const scene of ex.scenes) for (const layer of scene.layers) if (layer.id === id) return { scene, layer };
  return null;
}
