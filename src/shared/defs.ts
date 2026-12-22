// Declarative definitions: every layer type lists its default size, default properties and the
// fields Studio's inspector shows. Adding a layer type = one entry here + one view in engine/layers.

import {
  type Exhibit, type Layer, type LayerType, type Scene, type Screen, type Output, type Warp, type Blend,
  type ColorCorrection, type Deck, type Slide, type SlideType, type Timeline, type Rule, type Device,
  FORMAT, VERSION, newId,
} from './model';

/** How visitors type in a text box: the letters as typed, or spelled in Roman letters into an Indian script. */
const TYPING: [string, string][] = [
  ['', 'Letters as typed'], ['auto', 'Spell into the visitor’s language'], ['deva', 'Spell into Devanagari (Hindi, Marathi…)'], ['beng', 'Spell into Bengali / Assamese'],
  ['guru', 'Spell into Gurmukhi'], ['gujr', 'Spell into Gujarati'], ['orya', 'Spell into Odia'], ['taml', 'Spell into Tamil'], ['telu', 'Spell into Telugu'],
  ['knda', 'Spell into Kannada'], ['mlym', 'Spell into Malayalam'],
];

export type FieldKind =
  | 'text' | 'longtext' | 'i18n' | 'number' | 'range' | 'color' | 'bool' | 'select' | 'asset' | 'var'
  | 'channel' | 'font' | 'deck' | 'timeline' | 'json' | 'list' | 'camera'
  | 'composition' | 'network' | 'animation' | 'source' | 'device' | 'items' | 'stream' | 'sketch' | 'hologram' | 'sandbox' | 'tour' | 'sky' | 'dome' | 'motion' | 'ar' | 'station' | 'story' | 'storyview' | 'simsource' | 'simscene' | 'design' | 'floorplan' | 'film' | 'filmtimeline';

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
  /** items: the fields of each item of the list (pictures with captions, events, options…). */
  itemFields?: FieldDef[];
}

export interface LayerDef {
  type: LayerType;
  label: string;
  group: 'Basic' | 'Media' | 'Controls' | 'Data' | 'Science' | 'Live' | 'Extend' | 'Museum apps';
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
    defaults: { asset: '', fit: 'contain', loop: true, autoplay: true, volume: 1, timeline: '', offset: 0, stereo: 'auto' },
    fields: [
      { key: 'asset', label: 'Video', kind: 'asset', assetKind: 'video' }, fit,
      { key: 'stereo', label: '3D (stereo) video', kind: 'select', options: [['auto', 'As the file says'], ['none', 'Not 3D: show all of it'], ['sbs', 'Side by side: one eye'], ['sbs-half', 'Half side by side: one eye'], ['ou', 'Over-under: one eye'], ['ou-half', 'Half over-under: one eye']] },
      { key: 'autoplay', label: 'Play when shown', kind: 'bool' }, { key: 'loop', label: 'Loop', kind: 'bool' },
      { key: 'volume', label: 'Volume', kind: 'range', min: 0, max: 1, step: 0.05 },
      { key: 'timeline', label: 'Follow timeline', kind: 'timeline', help: 'Keeps the video frame-locked to a timeline across outputs and computers.' },
      { key: 'offset', label: 'Starts at timeline second', kind: 'number', step: 0.1 },
    ],
  },
  {
    type: 'film', label: 'Film', group: 'Media', icon: '🎞', size: [1920, 1080], pressable: false,
    help: 'A timeline edited in the Film workspace, played as it is — cuts, grades, titles and its sound mix — with no render needed. Media actions: play, pause, restart, go to a frame (seconds, a timecode such as 01:00:12:00, or a marker’s name). Sends "ended" when it finishes without looping.',
    defaults: { film: '', timeline: '', fit: 'contain', autoplay: true, loop: true, sound: true, volume: 1, subtitles: 'none', poster: 0 },
    fields: [
      { key: 'film', label: 'Film', kind: 'film' },
      { key: 'timeline', label: 'Timeline', kind: 'filmtimeline', help: 'Empty: the timeline open in Film.' }, fit,
      { key: 'autoplay', label: 'Play when shown', kind: 'bool' }, { key: 'loop', label: 'Loop', kind: 'bool' },
      { key: 'sound', label: 'Sound', kind: 'bool' },
      { key: 'volume', label: 'Volume', kind: 'range', min: 0, max: 1, step: 0.05 },
      { key: 'subtitles', label: 'Subtitles', kind: 'select', options: [['none', 'Not shown'], ['show', 'Shown, in the visitor’s language']] },
      { key: 'poster', label: 'Studio shows second', kind: 'number', min: 0, step: 0.1 },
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
      { key: 'script', label: 'Typing', kind: 'select', options: TYPING },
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
  // ---- museum apps
  {
    type: 'playlist', label: 'Media playlist', group: 'Museum apps', icon: '⏯', size: [1920, 1080], pressable: false,
    help: 'Pictures and videos one after another, with captions, in step on every screen and computer.',
    defaults: { items: [], seconds: 8, fit: 'contain', transition: 'fade', fade: 1, loop: true, captions: true, background: '#000000' },
    fields: [
      { key: 'items', label: 'Pictures and videos', kind: 'items', itemFields: [{ key: 'asset', label: 'Picture or video', kind: 'asset' }, { key: 'seconds', label: 'Seconds (0 = usual; videos play to the end)', kind: 'number', min: 0 }, { key: 'caption', label: 'Caption', kind: 'i18n' }] },
      { key: 'seconds', label: 'Seconds per picture', kind: 'number', min: 1, max: 3600 },
      { key: 'fit', label: 'Fit', kind: 'select', options: [['contain', 'Whole picture'], ['cover', 'Fill the layer']] },
      { key: 'transition', label: 'Change', kind: 'select', options: [['cut', 'Cut'], ['fade', 'Fade']] },
      { key: 'fade', label: 'Fade (seconds)', kind: 'number', min: 0, max: 10, step: 0.1, when: ['transition', ['fade']] },
      { key: 'loop', label: 'Loop', kind: 'bool' }, { key: 'captions', label: 'Show captions', kind: 'bool' }, { key: 'background', label: 'Background', kind: 'color' },
    ],
  },
  {
    type: 'browser', label: 'Media browser', group: 'Museum apps', icon: '▦', size: [1920, 1080], pressable: false,
    help: 'A touch gallery: pictures and videos in a grid, filtered by category; a tap opens one with its title and caption.',
    defaults: { items: [], title: 'Explore the collection', columns: 4, accent: '#58a6ff', idle: 60, background: '#0d1117' },
    fields: [
      { key: 'items', label: 'Pictures and videos', kind: 'items', itemFields: [{ key: 'asset', label: 'Picture or video', kind: 'asset' }, { key: 'title', label: 'Title', kind: 'i18n' }, { key: 'caption', label: 'Caption', kind: 'i18n' }, { key: 'category', label: 'Category', kind: 'text' }, { key: 'thumb', label: 'Thumbnail (optional)', kind: 'asset', assetKind: 'image' }] },
      { key: 'title', label: 'Heading', kind: 'i18n' }, { key: 'columns', label: 'Columns', kind: 'number', min: 1, max: 8 },
      { key: 'accent', label: 'Accent colour', kind: 'color' }, { key: 'idle', label: 'Back to the start after (s)', kind: 'number', min: 5 }, { key: 'background', label: 'Background', kind: 'color' },
    ],
  },
  {
    type: 'timelapse', label: 'Timelapse viewer', group: 'Museum apps', icon: '⏳', size: [1920, 1080], pressable: false,
    help: 'A sequence of pictures (a building going up, a seed growing): visitors drag to move through time; it plays on its own when nobody does.',
    defaults: { items: [], fps: 6, fit: 'cover', accent: '#58a6ff', hint: 'Drag to move through time', idle: 20, background: '#000000' },
    fields: [
      { key: 'items', label: 'Pictures, in order', kind: 'items', itemFields: [{ key: 'asset', label: 'Picture', kind: 'asset', assetKind: 'image' }, { key: 'label', label: 'Label (date)', kind: 'i18n' }] },
      { key: 'fps', label: 'Pictures per second when playing', kind: 'number', min: 1, max: 60 },
      { key: 'fit', label: 'Fit', kind: 'select', options: [['cover', 'Fill'], ['contain', 'Whole picture']] },
      { key: 'hint', label: 'Hint', kind: 'i18n' }, { key: 'accent', label: 'Accent colour', kind: 'color' }, { key: 'idle', label: 'Play again after (s)', kind: 'number', min: 2 },
    ],
  },
  {
    type: 'timeline-explorer', label: 'Timeline explorer', group: 'Museum apps', icon: '⏤', size: [1920, 1080], pressable: false,
    help: 'Events along a timeline that visitors drag; a tap opens an event with its picture and story.',
    defaults: { items: [], title: '', accent: '#d29922', idle: 60, background: '#0d1117' },
    fields: [
      { key: 'items', label: 'Events', kind: 'items', itemFields: [{ key: 'date', label: 'Date', kind: 'i18n' }, { key: 'title', label: 'Title', kind: 'i18n' }, { key: 'text', label: 'Story', kind: 'i18n' }, { key: 'asset', label: 'Picture', kind: 'asset' }] },
      { key: 'title', label: 'Heading', kind: 'i18n' }, { key: 'accent', label: 'Accent colour', kind: 'color' }, { key: 'idle', label: 'Back to the start after (s)', kind: 'number', min: 5 }, { key: 'background', label: 'Background', kind: 'color' },
    ],
  },
  {
    type: 'compare', label: 'Before / after', group: 'Museum apps', icon: '◧', size: [1920, 1080], pressable: false,
    help: 'Two pictures of the same place or thing; visitors drag the line between them (then and now, X-ray and photo).',
    defaults: { before: '', after: '', beforeLabel: 'Then', afterLabel: 'Now', fit: 'cover', idle: 15, background: '#000000' },
    fields: [
      { key: 'before', label: 'Left picture', kind: 'asset', assetKind: 'image' }, { key: 'after', label: 'Right picture', kind: 'asset', assetKind: 'image' },
      { key: 'beforeLabel', label: 'Left label', kind: 'i18n' }, { key: 'afterLabel', label: 'Right label', kind: 'i18n' },
      { key: 'fit', label: 'Fit', kind: 'select', options: [['cover', 'Fill'], ['contain', 'Whole picture']] }, { key: 'idle', label: 'Move on its own after (s)', kind: 'number', min: 2 },
    ],
  },
  {
    type: 'cloud', label: 'Word cloud', group: 'Museum apps', icon: '☁', size: [1920, 1080], pressable: false,
    help: 'Visitors add a word on the on-screen keyboard; the words of everyone grow with how often they are given. The words collect in a list variable (other screens can show it too).',
    defaults: { var: 'words', input: true, prompt: '＋ Add your word', empty: 'What does science mean to you?', max: 60, maxLength: 24, blocked: '', accent: '#238636', background: '#0d1117' },
    fields: [
      { key: 'var', label: 'List variable', kind: 'var' }, { key: 'input', label: 'Visitors can add words here', kind: 'bool' },
      { key: 'prompt', label: 'Button', kind: 'i18n', when: ['input', [true]] }, { key: 'empty', label: 'Question (shown before the first word)', kind: 'i18n' },
      { key: 'max', label: 'Most words shown', kind: 'number', min: 5, max: 200 }, { key: 'maxLength', label: 'Longest word', kind: 'number', min: 3, max: 60 },
      { key: 'blocked', label: 'Words to refuse (comma-separated)', kind: 'longtext' }, { key: 'script', label: 'Typing', kind: 'select', options: TYPING },
      { key: 'accent', label: 'Button colour', kind: 'color' }, { key: 'background', label: 'Background', kind: 'color' },
    ],
  },
  {
    type: 'voting', label: 'Voting kiosk', group: 'Museum apps', icon: '🗳', size: [1920, 1080], pressable: false,
    help: 'Big buttons to vote with; the counts are kept in a list variable (kept across visits if you tick “keep” on the variable) and shown as bars.',
    defaults: { question: 'Which invention changed the world most?', items: [{ label: 'The wheel' }, { label: 'Printing' }, { label: 'The internet' }], var: 'votes', results: 'after', seconds: 6, thanks: 'Thank you for voting!', background: '#0d1117' },
    fields: [
      { key: 'question', label: 'Question', kind: 'i18n' },
      { key: 'items', label: 'Choices', kind: 'items', itemFields: [{ key: 'label', label: 'Label', kind: 'i18n' }, { key: 'asset', label: 'Picture', kind: 'asset', assetKind: 'image' }, { key: 'color', label: 'Colour', kind: 'color' }] },
      { key: 'var', label: 'Counts variable (list)', kind: 'var' },
      { key: 'results', label: 'Show results', kind: 'select', options: [['after', 'After voting'], ['always', 'Always'], ['never', 'Never']] },
      { key: 'seconds', label: 'Results shown for (s)', kind: 'number', min: 1, max: 60 }, { key: 'thanks', label: 'Thank-you message', kind: 'i18n' }, { key: 'background', label: 'Background', kind: 'color' },
    ],
  },
  {
    type: 'info', label: 'Information station', group: 'Museum apps', icon: 'ℹ', size: [1920, 1080], pressable: false,
    help: 'Sections with a title, text and a picture or video, chosen with tabs.',
    defaults: { items: [{ title: 'About', text: 'Write about the exhibit here.\n- Points start with a dash' }], tabs: 'side', accent: '#1f6feb', idle: 90, background: '#0d1117' },
    fields: [
      { key: 'items', label: 'Sections', kind: 'items', itemFields: [{ key: 'title', label: 'Title', kind: 'i18n' }, { key: 'text', label: 'Text', kind: 'i18n' }, { key: 'asset', label: 'Picture or video', kind: 'asset' }] },
      { key: 'tabs', label: 'Tabs', kind: 'select', options: [['side', 'Down the side'], ['top', 'Across the top']] },
      { key: 'accent', label: 'Accent colour', kind: 'color' }, { key: 'idle', label: 'Back to the first after (s)', kind: 'number', min: 5 }, { key: 'background', label: 'Background', kind: 'color' },
    ],
  },
  {
    type: 'feed', label: 'Data feed', group: 'Museum apps', icon: '📰', size: [1920, 90], pressable: false,
    help: 'Shows a list variable (news headlines, readings, today’s shows from Data) as a ticker, rotating cards or a list.',
    defaults: { var: 'headlines', field: 'title', mode: 'ticker', speed: 120, seconds: 6, rows: 6, color: '#e6edf3', empty: '', background: '#0d1117' },
    fields: [
      { key: 'var', label: 'List variable', kind: 'var' }, { key: 'field', label: 'Field of each item (for lists of records)', kind: 'text' },
      { key: 'mode', label: 'Show as', kind: 'select', options: [['ticker', 'Ticker'], ['cards', 'One at a time'], ['list', 'List']] },
      { key: 'speed', label: 'Ticker speed', kind: 'number', min: 10, max: 1000, when: ['mode', ['ticker']] },
      { key: 'seconds', label: 'Seconds per item', kind: 'number', min: 1, when: ['mode', ['cards']] }, { key: 'rows', label: 'Rows', kind: 'number', min: 1, max: 30, when: ['mode', ['list']] },
      { key: 'color', label: 'Text colour', kind: 'color' }, { key: 'empty', label: 'While empty', kind: 'i18n' }, { key: 'background', label: 'Background', kind: 'color' },
    ],
  },
  {
    type: 'scope', label: 'Oscilloscope (ExpEYES)', group: 'Data', icon: '∿', size: [960, 540], pressable: false,
    help: 'Live traces from an ExpEYES-17 / SEELab3 in Hardware: voices on MIC, waves on A1–A3, Lissajous figures in XY mode. Meters and loggers: use Gauge and Live chart with the device’s channels.',
    defaults: { device: '', first: 'A1', channels: '1', mode: 'yt', window: 10, samples: 500, range: 16, trigger: 'auto', level: 0, fps: 8, style: 'classic', grid: true, legend: true, color: '', background: '', label: '' },
    fields: [
      { key: 'device', label: 'ExpEYES', kind: 'device' },
      { key: 'mode', label: 'View', kind: 'select', options: [['yt', 'Voltage over time'], ['xy', 'XY (A1 across, A2 up)']] },
      { key: 'first', label: 'First channel', kind: 'select', options: [['A1', 'A1'], ['A2', 'A2'], ['A3', 'A3'], ['MIC', 'MIC'], ['IN1', 'IN1'], ['SEN', 'SEN']], when: ['mode', ['yt']] },
      { key: 'channels', label: 'Channels', kind: 'select', options: [['1', 'just the first'], ['2', 'first + A2'], ['4', 'first + A2, A3, MIC']], when: ['mode', ['yt']] },
      { key: 'window', label: 'Time across the screen (ms)', kind: 'number', min: 0.5, max: 10000 },
      { key: 'range', label: 'Range (± volts)', kind: 'select', options: [['16', '±16 V'], ['8', '±8 V'], ['4', '±4 V'], ['2.5', '±2.5 V'], ['1.5', '±1.5 V'], ['1', '±1 V'], ['0.5', '±0.5 V'], ['0.25', '±0.25 V']] },
      { key: 'trigger', label: 'Trigger', kind: 'select', options: [['auto', 'automatic'], ['level', 'at a level'], ['free', 'free running']] },
      { key: 'level', label: 'Trigger level (V)', kind: 'number', when: ['trigger', ['level']] },
      { key: 'samples', label: 'Points per trace', kind: 'number', min: 50, max: 2500 },
      { key: 'fps', label: 'Traces per second', kind: 'number', min: 1, max: 30 },
      { key: 'style', label: 'Look', kind: 'select', options: [['classic', 'Classic green screen'], ['modern', 'Modern colours']] },
      { key: 'grid', label: 'Grid', kind: 'bool' }, { key: 'legend', label: 'Scale legend', kind: 'bool' },
      { key: 'label', label: 'Title', kind: 'i18n' }, { key: 'color', label: 'Trace colour', kind: 'color' }, { key: 'background', label: 'Background', kind: 'color' },
    ],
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
    help: 'A 3D model (glTF/GLB, OBJ, STL, PLY, FBX, 3MF, Collada; change it in the Model workspace). Visitors can turn it by dragging.',
    defaults: { asset: '', interactive: true, autoRotate: 12, background: '', exposure: 1, animation: '', pitch: 9, zoom: 1 },
    fields: [
      { key: 'asset', label: 'Model', kind: 'asset', assetKind: 'model' }, { key: 'interactive', label: 'Visitors can turn it', kind: 'bool' },
      { key: 'autoRotate', label: 'Auto-rotate (°/s)', kind: 'number', min: -360, max: 360 }, { key: 'exposure', label: 'Exposure', kind: 'range', min: 0.2, max: 3, step: 0.05 },
      { key: 'pitch', label: 'Seen from above (°)', kind: 'number', min: -80, max: 80 }, { key: 'zoom', label: 'Zoom', kind: 'range', min: 0.3, max: 4, step: 0.05 },
      { key: 'background', label: 'Background', kind: 'color' }, { key: 'animation', label: 'Animation name', kind: 'text' },
    ],
  },
  {
    type: 'splat', label: 'Gaussian splat (3D capture)', group: 'Media', icon: '❋', size: [1280, 720], pressable: true,
    help: 'A real place or object captured from photos or video as Gaussian splats (PLY, SPZ, SPLAT, KSPLAT; from OpenLift Studio and other capture apps), or a 4D splat sequence that moves. Visitors turn it with a finger; it turns by itself when nobody does.',
    defaults: { asset: '', interactive: true, autoRotate: 8, up: 'auto', zoom: 1, pitch: 12, fov: 50, background: '', play: true },
    fields: [
      { key: 'asset', label: 'Splat (or 4D sequence)', kind: 'asset', assetKind: 'splat' },
      { key: 'up', label: 'Which way is up in the file', kind: 'select', options: [['auto', 'As its maker says (3DGS PLY: −Y)'], ['-y', '−Y (3DGS, COLMAP)'], ['+y', '+Y'], ['+z', '+Z (scanners, CAD)'], ['-z', '−Z']] },
      { key: 'interactive', label: 'Visitors turn it', kind: 'bool' },
      { key: 'autoRotate', label: 'Turns by itself (°/s)', kind: 'number', min: -90, max: 90 },
      { key: 'zoom', label: 'Zoom', kind: 'range', min: 0.3, max: 4, step: 0.05 },
      { key: 'pitch', label: 'Seen from above (°)', kind: 'number', min: -80, max: 80 },
      { key: 'fov', label: 'Lens (field of view, °)', kind: 'number', min: 10, max: 110 },
      { key: 'play', label: '4D sequences play', kind: 'bool' },
      { key: 'background', label: 'Background', kind: 'color' },
    ],
  },
  {
    type: 'animation', label: 'Animation', group: 'Media', icon: '✎', size: [1280, 720], pressable: false,
    help: 'A vector animation made in Animate: buttons work, and frame scripts can set variables, send events and change scenes.',
    defaults: { animation: '', fit: 'contain', background: true, autoplay: true, loop: true },
    fields: [
      { key: 'animation', label: 'Animation', kind: 'animation' },
      { key: 'fit', label: 'Fit', kind: 'select', options: [['contain', 'Show all'], ['cover', 'Fill (crop)'], ['fill', 'Stretch']] },
      { key: 'background', label: 'Show its background colour', kind: 'bool' }, { key: 'autoplay', label: 'Plays on its own', kind: 'bool' },
      { key: 'loop', label: 'Starts over at the end', kind: 'bool' },
    ],
  },
  {
    type: 'sketch', label: 'Sketch', group: 'Media', icon: '✺', size: [1280, 720], pressable: false,
    help: 'A creative-coding sketch (p5.js) made in the Sketch workspace: it draws every frame, reacts to touch, mouse and keys, and can read and set exhibit variables.',
    defaults: { sketch: '', fit: 'contain', background: true, interactive: true },
    fields: [
      { key: 'sketch', label: 'Sketch', kind: 'sketch' },
      { key: 'fit', label: 'Fit', kind: 'select', options: [['contain', 'Show all'], ['cover', 'Fill (crop)'], ['fill', 'Stretch']] },
      { key: 'background', label: 'Black behind the sketch', kind: 'bool' },
      { key: 'interactive', label: 'Visitors can touch it (and use keys)', kind: 'bool' },
    ],
  },
  {
    type: 'hologram', label: 'Hologram', group: 'Media', icon: '◬', size: [1920, 1080], pressable: false,
    help: 'Hologram content made in the Hologram workspace, laid out for its display (a pyramid, Pepper’s ghost, an LED fan or fan wall, a light-field display or gauze). Give the layer the whole screen of that display.',
    defaults: { hologram: '' },
    fields: [{ key: 'hologram', label: 'Hologram', kind: 'hologram' }],
  },
  {
    type: 'sandbox', label: 'Physics sandbox', group: 'Controls', icon: '⚙', size: [1920, 1080], pressable: false,
    help: 'A physics sandbox made in the Sandbox workspace. Visitors draw and build, run it and use its on-screen controls; it starts over after a while without visitors. Give it the whole screen of a touch kiosk or table.',
    defaults: { sandbox: '', interactive: true, ui: true, autoplay: true },
    fields: [
      { key: 'sandbox', label: 'Sandbox', kind: 'sandbox' },
      { key: 'interactive', label: 'Visitors use it', kind: 'bool' },
      { key: 'ui', label: 'Tools and controls on screen', kind: 'bool' },
      { key: 'autoplay', label: 'Runs at once', kind: 'bool' },
    ],
  },
  {
    type: 'tour', label: 'Virtual tour', group: 'Media', icon: '⌖', size: [1920, 1080], pressable: false,
    help: 'A 360° tour made in the Tours workspace: visitors drag to look round, pinch to zoom and tap hotspots and the skin’s buttons; it goes back to the start after a while without visitors.',
    defaults: { tour: '', interactive: true, skin: true },
    fields: [
      { key: 'tour', label: 'Tour', kind: 'tour' },
      { key: 'interactive', label: 'Visitors use it', kind: 'bool' },
      { key: 'skin', label: 'Buttons and map (skin)', kind: 'bool' },
    ],
  },
  {
    type: 'sky', label: 'Sky (planetarium)', group: 'Science', icon: '✦', size: [1920, 1080], pressable: false,
    help: 'A sky made in the Sky workspace: stars, constellations, planets and the Milky Way for a time and place, or a dome master; its show runs by itself or step by step (media actions: play, pause, restart, go to a step number or to an object by name). Visitors drag, zoom and tap things when the sky allows it.',
    defaults: { sky: '', interactive: true },
    fields: [
      { key: 'sky', label: 'Sky', kind: 'sky' },
      { key: 'interactive', label: 'Visitors use it', kind: 'bool' },
    ],
  },
  {
    type: 'dome', label: 'Fulldome master', group: 'Science', icon: '◓', size: [2048, 2048], pressable: false,
    help: 'A dome master (fisheye) made in the Sky workspace’s Fulldome tab: a sky, a 360° picture or video, or a 3D model scene seen from inside. Give it a square screen; projectors of a dome take their parts of it through Mapping.',
    defaults: { dome: '' },
    fields: [{ key: 'dome', label: 'Dome', kind: 'dome' }],
  },
  {
    type: 'passport', label: 'Passport station', group: 'Museum apps', icon: '⎘', size: [1920, 1080], pressable: false,
    help: 'A check-in point for visitor passports: a card’s QR code shown to the camera, an NFC or QR reader that types the code, or a phone scanning the station’s own QR code stamps the passport. Or a leaderboard. Set up stations and badges in the Passport workspace.',
    defaults: { station: '', mode: 'checkin', useCamera: true, camera: '', keys: true, showQr: true, prompt: '', showFor: 6, background: '#0d1117' },
    fields: [
      { key: 'mode', label: 'Shows', kind: 'select', options: [['checkin', 'A check-in station'], ['leaders', 'The leaderboard']] },
      { key: 'station', label: 'Station', kind: 'station', when: ['mode', ['checkin']] },
      { key: 'useCamera', label: 'Read card QR codes with a camera', kind: 'bool', when: ['mode', ['checkin']] },
      { key: 'camera', label: 'Camera', kind: 'camera', when: ['mode', ['checkin']] },
      { key: 'keys', label: 'Read an NFC or QR reader (it types the code)', kind: 'bool', when: ['mode', ['checkin']] },
      { key: 'showQr', label: 'Show the station’s QR code for phones', kind: 'bool', when: ['mode', ['checkin']] },
      { key: 'prompt', label: 'Words', kind: 'text' },
      { key: 'showFor', label: 'Shows the stamp for (s)', kind: 'number', min: 1, max: 60, when: ['mode', ['checkin']] },
      { key: 'background', label: 'Background', kind: 'color' },
    ],
  },
  {
    type: 'story', label: 'Story explorer', group: 'Museum apps', icon: '📚', size: [1920, 1080], pressable: false,
    help: 'A touch explorer of a story made in the Story workspace: its entries as an encyclopedia, or a map, a timeline, a family tree or the relations, where every place, moment, person and link opens its entry, with its picture, facts, text and related entries. Goes back to the start when nobody touches it.',
    defaults: { story: '', mode: 'wiki', view: '', start: '', idle: 90, background: '#0d1117', accent: '#58a6ff' },
    fields: [
      { key: 'story', label: 'Story', kind: 'story' },
      { key: 'mode', label: 'Shows', kind: 'select', options: [['wiki', 'The entries (encyclopedia)'], ['map', 'A map'], ['timeline', 'A timeline'], ['tree', 'A family tree'], ['graph', 'The relations']] },
      { key: 'view', label: 'Which', kind: 'storyview', when: ['mode', ['map', 'timeline', 'tree', 'graph']] },
      { key: 'start', label: 'Opens on the entry (name, optional)', kind: 'text' },
      { key: 'idle', label: 'Back to the start after (s, 0: never)', kind: 'number', min: 0, max: 3600 },
      { key: 'background', label: 'Background', kind: 'color' },
      { key: 'accent', label: 'Accent', kind: 'color' },
    ],
  },
  {
    type: 'ar', label: 'Augmented reality', group: 'Live', icon: '◈', size: [1920, 1080], pressable: false,
    help: 'A camera (say a webcam over a table of cards, or facing a panel) with an AR experience’s content on every picture it recognises: a magic window, no phone needed. Visitors tap its buttons.',
    defaults: { ar: '', camera: '', mirror: false, hint: true, hintText: 'Show a picture to the camera' },
    fields: [
      { key: 'ar', label: 'AR experience', kind: 'ar' },
      { key: 'camera', label: 'Camera', kind: 'camera' },
      { key: 'mirror', label: 'Mirror (a camera facing the visitor)', kind: 'bool' },
      { key: 'hint', label: 'Hint while nothing is found', kind: 'bool' },
      { key: 'hintText', label: 'Hint', kind: 'text', when: ['hint', [true]] },
    ],
  },
  {
    type: 'motion', label: 'Animatronic figure', group: 'Science', icon: '☺', size: [800, 800], pressable: false,
    help: 'The figure of an animatronic made in the Motion workspace, moving as the exhibit plays its animations (the same moves the real figure makes): a stand-in while the figure is being built, or the figure on a screen beside it.',
    defaults: { rig: '', angle: 20, spin: 0, background: '#0d1117' },
    fields: [
      { key: 'rig', label: 'Animatronic', kind: 'motion' },
      { key: 'angle', label: 'Seen from (°)', kind: 'number', min: -180, max: 180, step: 5 },
      { key: 'spin', label: 'Turns (° a second)', kind: 'number', min: -90, max: 90, step: 1 },
      { key: 'background', label: 'Background', kind: 'color' },
    ],
  },
  {
    type: 'swf', label: 'SWF movie', group: 'Media', icon: 'ƒ', size: [1280, 720], pressable: false,
    help: 'Plays a Flash .swf file (interactives, games, animations) with the built-in player. Interactive: visitors use the movie directly. Picture: mapped and blended like any picture, without touch.',
    defaults: { asset: '', mode: 'interactive', scale: 'showAll', quality: 'high', background: '' },
    fields: [
      { key: 'asset', label: 'SWF file', kind: 'asset', assetKind: 'flash' },
      { key: 'mode', label: 'Shown as', kind: 'select', options: [['interactive', 'Interactive (on top, touch works)'], ['picture', 'Picture (mapped and blended, no touch)']] },
      { key: 'scale', label: 'Scale', kind: 'select', options: [['showAll', 'Show all'], ['noBorder', 'Fill (crop)'], ['exactFit', 'Stretch'], ['noScale', 'Original size']] },
      { key: 'quality', label: 'Quality', kind: 'select', options: [['low', 'Low'], ['medium', 'Medium'], ['high', 'High'], ['best', 'Best']] },
      { key: 'background', label: "Background (empty = the movie's own)", kind: 'color' },
    ],
  },
  {
    type: 'shockwave', label: 'Shockwave movie', group: 'Media', icon: '◆', size: [1280, 960], pressable: false,
    help: 'Plays a Director/Shockwave movie (.dcr, .dir, .dxr) with the built-in player (dirplayer-rs). Many older science-centre interactives were made this way.',
    defaults: { asset: '', mode: 'interactive', stageWidth: 640, stageHeight: 480, background: '#000000' },
    fields: [
      { key: 'asset', label: 'Shockwave file', kind: 'asset', assetKind: 'shockwave' },
      { key: 'mode', label: 'Shown as', kind: 'select', options: [['interactive', 'Interactive (on top, touch works)'], ['picture', 'Picture (mapped and blended, no touch)']] },
      { key: 'stageWidth', label: 'Movie width', kind: 'number', min: 16, max: 4096 }, { key: 'stageHeight', label: 'Movie height', kind: 'number', min: 16, max: 4096 },
      { key: 'background', label: 'Background', kind: 'color' },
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
    type: 'sim', label: 'Simulation', group: 'Museum apps', icon: '⚗', size: [1920, 1080], pressable: true,
    help: 'A science or engineering simulation in the Simulatorium pack format: its picture, controls, plots and guided experiments. A pack (.simpack) travels with the exhibit; a simulation of Simulatorium on this computer can be shown with its own Player. Kiosk outputs only: it cannot be warped.',
    defaults: { source: '', scene: '', back: '', chrome: true, panel: 'auto', dock: 'auto', theme: 'dark', textScale: 1, sound: true, volume: 0.8, idle: 180, attract: true, experiment: '', bridge: true },
    fields: [
      { key: 'source', label: 'Simulation', kind: 'simsource' },
      { key: 'scene', label: 'Scene', kind: 'simscene' },
      { key: 'back', label: 'Back button in its title bar (its actions run when pressed; empty: none)', kind: 'i18n' },
      { key: 'chrome', label: 'Title bar', kind: 'bool' },
      { key: 'panel', label: 'Controls', kind: 'select', options: [['auto', 'Beside the picture'], ['hide', 'Hidden (the picture only)']] },
      { key: 'dock', label: 'Plots under the picture', kind: 'select', options: [['auto', 'Shown'], ['hide', 'Hidden']] },
      { key: 'theme', label: 'Colours', kind: 'select', options: [['dark', 'Dark'], ['light', 'Light']] },
      { key: 'textScale', label: 'Text size', kind: 'range', min: 0.8, max: 1.8, step: 0.05 },
      { key: 'sound', label: 'Sound', kind: 'bool' },
      { key: 'volume', label: 'Volume', kind: 'range', min: 0, max: 1, step: 0.05, when: ['sound', [true]] },
      { key: 'idle', label: 'Start afresh after (s without a touch; 0: never)', kind: 'number', min: 0, max: 3600 },
      { key: 'attract', label: 'Title screen between visitors', kind: 'bool' },
      { key: 'experiment', label: 'Open with the guided experiment (its id)', kind: 'text' },
      { key: 'bridge', label: 'The simulation sees and sets exhibit variables', kind: 'bool' },
    ],
  },
  {
    type: 'floorplan', label: 'Floor plan finder', group: 'Museum apps', icon: '▦', size: [1920, 1080], pressable: false,
    help: 'A floor plan from the Planner on a touch screen: “you are here”, a list of exhibitors and exhibits to search, and the way from here to the one chosen. Tapping a booth or an exhibit shows what it is; choosing one is a change (its booth number or name) for rules.',
    defaults: { plan: '', here: '', list: true, route: true, idle: 90, background: '#0d1117', accent: '#58a6ff', title: '' },
    fields: [
      { key: 'plan', label: 'Floor plan', kind: 'floorplan' },
      { key: 'title', label: 'Title', kind: 'text' },
      { key: 'here', label: 'You are here (x, y in m; empty: the first entrance)', kind: 'text' },
      { key: 'list', label: 'A list to search', kind: 'bool' },
      { key: 'route', label: 'Show the way there', kind: 'bool' },
      { key: 'idle', label: 'Back to the start after (s, 0: never)', kind: 'number', min: 0, max: 3600 },
      { key: 'background', label: 'Background', kind: 'color' },
      { key: 'accent', label: 'Accent', kind: 'color' },
    ],
  },
  {
    type: 'design', label: 'Design page', group: 'Museum apps', icon: '✒', size: [1920, 1080], pressable: true,
    help: 'A page of a design from the Design workspace (a panel, label, poster, map) drawn sharp at any size. Texts with {{name}} show exhibit variables live; with print-merge data, a row fills the {{fields}}.',
    defaults: { design: '', page: 1, fit: 'contain', row: 0, background: '', quality: 1.5 },
    fields: [
      { key: 'design', label: 'Design', kind: 'design' },
      { key: 'page', label: 'Page', kind: 'number', min: 1, max: 999 },
      { key: 'fit', label: 'Fit', kind: 'select', options: [['contain', 'Whole page'], ['cover', 'Fill the layer'], ['stretch', 'Stretch']] },
      { key: 'row', label: 'Merge row (0: none)', kind: 'number', min: 0, max: 100000 },
      { key: 'background', label: 'Around the page', kind: 'color' },
      { key: 'quality', label: 'Sharpness', kind: 'select', options: [['1', 'Normal'], ['1.5', 'Fine'], ['2', 'Finest']] },
    ],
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

LAYERS.push(
  {
    type: 'mixer', label: 'Mixer composition', group: 'Live', icon: '🎛', size: [1920, 1080], pressable: false,
    help: 'Shows a composition from the Mixer: whatever plays there plays here, on every output and computer.',
    defaults: { comp: '', fit: 'contain' },
    fields: [{ key: 'comp', label: 'Composition', kind: 'composition' }, { key: 'fit', label: 'Fit', kind: 'select', options: [['contain', 'Show all'], ['cover', 'Fill (crop)'], ['fill', 'Stretch']] }],
  },
  {
    type: 'stream', label: 'Live stream', group: 'Live', icon: '📡', size: [1920, 1080], pressable: false,
    help: "Live video from another program or computer: OMT, NDI, Spout, Syphon, a WebRTC publisher such as OBS, or another computer's output stream.",
    defaults: { stream: '', fit: 'contain' },
    fields: [{ key: 'stream', label: 'Stream', kind: 'stream' }, { key: 'fit', label: 'Fit', kind: 'select', options: [['contain', 'Show all'], ['cover', 'Fill (crop)'], ['fill', 'Stretch']] }],
  },
  {
    type: 'nodes', label: 'Node network', group: 'Live', icon: '⧉', size: [1920, 1080], pressable: false,
    help: 'Shows the output of a node network (the operator with the display flag, or the one chosen here).',
    defaults: { network: '', op: '', fit: 'contain' },
    fields: [{ key: 'network', label: 'Network', kind: 'network' }, { key: 'op', label: 'Operator (empty = its output)', kind: 'text' }, { key: 'fit', label: 'Fit', kind: 'select', options: [['contain', 'Show all'], ['cover', 'Fill (crop)'], ['fill', 'Stretch']] }],
  },
);

export const LAYER: Record<string, LayerDef> = Object.fromEntries(LAYERS.map((d) => [d.type, d]));

/** Other modules add layer types (animation players, museum apps, plug-ins). */
export function registerLayerDef(def: LayerDef) {
  const i = LAYERS.findIndex((d) => d.type === def.type);
  if (i >= 0) LAYERS.splice(i, 1, def);
  else LAYERS.push(def);
  LAYER[def.type] = def;
}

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
