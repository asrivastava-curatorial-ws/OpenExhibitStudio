// Films: editing, colour, compositing and sound (the Film workspace, the Film layer and Deliver).
// A film is a project: a media pool of bins and clips, timelines of tracks and clips, multicam
// clips, stills, and render jobs. Timeline positions are whole frames at the timeline's rate;
// positions in media are seconds. Everything here is plain data and pure functions, shared by the
// Studio, the renderer and the tests. Edits change the timeline they are given (the Studio passes
// the draft copy of `update`).

import type { FxInstance, Id, I18n } from './model';
import { newId } from './model';

// ---------------------------------------------------------------- types

export type TrackKind = 'video' | 'audio' | 'subtitle';
export type Ease = 'linear' | 'smooth' | 'in' | 'out' | 'hold';

/** A key of an animated value: `f` frames from the clip's start (clip properties) or from the timeline's start. */
export interface Key {
  f: number;
  v: number;
  e?: Ease;
}

/** Animated properties by name ("video.opacity", "video.zoom.x", "audio.gain", "fx.<id>.<param>" …). */
export type Keys = Record<string, Key[]>;

export type EqType = 'lowcut' | 'lowshelf' | 'bell' | 'notch' | 'highshelf' | 'highcut';

export interface EqBand {
  type: EqType;
  /** Hz */
  f: number;
  /** dB (bells and shelves) */
  gain: number;
  q: number;
  on: boolean;
}

export interface Dynamics {
  gate?: { on: boolean; threshold: number; range: number; attack: number; hold: number; release: number };
  /** Threshold and makeup in dB, ratio n:1, attack and release in ms, knee in dB. */
  comp?: { on: boolean; threshold: number; ratio: number; attack: number; release: number; knee: number; makeup: number };
  limiter?: { on: boolean; threshold: number; release: number };
}

export type AudioFxKind = 'reverb' | 'delay' | 'deesser' | 'noisegate' | 'chorus' | 'pitch';

export interface AudioFx {
  id: Id;
  kind: AudioFxKind;
  on: boolean;
  params: Record<string, number>;
}

/** A mixer channel: a track's, a bus's or the main output's. */
export interface Strip {
  /** Fader, dB. */
  gain: number;
  /** -1 (left) … 1 (right). */
  pan: number;
  mute?: boolean;
  solo?: boolean;
  /** Ready to record (audio tracks). */
  arm?: boolean;
  eq?: { on: boolean; bands: EqBand[] };
  dyn?: Dynamics;
  fx?: AudioFx[];
  /** Where it goes: a bus id, or '' for the main output. */
  bus?: Id;
  /** Recording input (a device id; '' = the default microphone). */
  input?: string;
}

export interface FilmTrack {
  id: Id;
  kind: TrackKind;
  name: string;
  /** Video shown, sound heard, subtitles shown. */
  on: boolean;
  locked?: boolean;
  /** Track height in the timeline (px). */
  height?: number;
  color?: string;
  /** Audio: 1 mono, 2 stereo, 6 (5.1). */
  channels?: number;
  strip?: Strip;
  /** Subtitles: their language code. */
  lang?: string;
  /** Automation of the track's fader and pan (frames from the timeline's start). */
  auto?: Keys;
}

export interface FilmBus {
  id: Id;
  name: string;
  strip: Strip;
}

export interface TitleProps {
  style: 'text' | 'lower-third' | 'scroll' | 'crawl' | 'typewriter';
  text: I18n;
  /** A second line (lower thirds: the role under the name). */
  sub?: I18n;
  font: string;
  size: number;
  weight: number;
  color: string;
  align: 'left' | 'centre' | 'right';
  /** Centre of the text, 0..1 of the frame. */
  x: number;
  y: number;
  /** Line spacing (× size) and letter spacing (px). */
  leading?: number;
  tracking?: number;
  outline?: { color: string; width: number };
  shadow?: { color: string; x: number; y: number; blur: number };
  /** A box behind the text. */
  box?: { color: string; pad: number; radius: number };
  /** Scroll and crawl: frames for the whole text to pass. */
  speed?: number;
}

export type ExhibitSourceKind = 'sketch' | 'animation' | 'hologram' | 'sandbox' | 'tour' | 'sky' | 'dome' | 'scene' | 'network' | 'composition';

export type FilmSource =
  | { kind: 'media'; asset: Id }
  | { kind: 'compound'; timeline: Id }
  | { kind: 'multicam'; multicam: Id; angle: number; audioAngle?: number }
  | { kind: 'title'; title: TitleProps }
  | { kind: 'generator'; gen: string; params: Record<string, number | string | boolean | number[]> }
  | { kind: 'adjustment' }
  | { kind: 'exhibit'; of: ExhibitSourceKind; id: Id }
  | { kind: 'subtitle'; text: I18n };

export type BlendMode = 'normal' | 'add' | 'screen' | 'multiply' | 'overlay' | 'softlight' | 'hardlight' | 'lighten' | 'darken' | 'difference' | 'subtract' | 'colour' | 'luminosity';

export interface VideoProps {
  /** Scale (1 = the clip fitted into the frame by `fit`). */
  zoom: [number, number];
  /** Offset from the frame's centre, in timeline pixels. */
  pos: [number, number];
  /** Degrees, clockwise. */
  rot: number;
  /** Turning point, offset from the clip's centre in timeline pixels. */
  anchor: [number, number];
  pitch?: number;
  yaw?: number;
  flipH?: boolean;
  flipV?: boolean;
  /** Cropping: left, right, top, bottom as fractions of the source. */
  crop: [number, number, number, number];
  cropSoft?: number;
  opacity: number;
  blend: BlendMode;
  /** How the source fits a frame of another shape. */
  fit: 'fit' | 'fill' | 'stretch' | 'none';
  /** Frames between source frames when the speed is changed: the nearest frame, or two blended. */
  retime: 'nearest' | 'blend';
  /** Pan and zoom over the clip: from and to rectangles (x, y, w, h in 0..1 of the source). */
  dynZoom?: { on: boolean; from: [number, number, number, number]; to: [number, number, number, number]; ease: Ease };
}

export interface AudioProps {
  /** Clip gain, dB. */
  gain: number;
  pan: number;
  /** Which channels of the source: both, left only, right only, or both mixed to mono. */
  channels?: 'stereo' | 'left' | 'right' | 'mono';
  /** Pitch, semitones. */
  pitch?: number;
  /** With speed changes the pitch follows the speed (like tape) rather than being kept. */
  varispeed?: boolean;
}

export interface FilmTransition {
  /** A transition id (dissolve, dip, wipe …). */
  kind: string;
  frames: number;
  /** Where it sits on the cut: centred, starting on the cut, or ending on the cut. */
  align: 'centre' | 'start' | 'end';
  ease?: Ease;
  params?: Record<string, number | string | boolean>;
}

export interface Marker {
  id: Id;
  /** Frame (timeline markers: from the timeline's start; clip markers: seconds of media in `t`). */
  f: number;
  len?: number;
  name: string;
  note?: string;
  color: string;
  keywords?: string[];
}

// ---- colour grading

/** Red, green, blue and master (Y) values of a colour wheel. */
export type Wheel = [number, number, number, number];

export interface Primaries {
  lift: Wheel;
  gamma: Wheel;
  gain: Wheel;
  offset: Wheel;
  contrast: number;
  pivot: number;
  sat: number;
  /** Degrees. */
  hue: number;
  /** 0..100: how much Y changes keep saturation. */
  lumMix: number;
  temp: number;
  tint: number;
  midDetail: number;
  boost: number;
  shadows: number;
  highlights: number;
}

export type CurvePoint = [number, number];

export interface Curves {
  /** Custom curves: points 0..1 → 0..1 (y = luminance, then red, green, blue). */
  y: CurvePoint[];
  r: CurvePoint[];
  g: CurvePoint[];
  b: CurvePoint[];
  /** Hue against hue, saturation, luminance; luminance against saturation; saturation against saturation and luminance.
   *  Points x 0..1 (hue as a fraction of the circle), y: 0.5 = no change. */
  hueHue: CurvePoint[];
  hueSat: CurvePoint[];
  hueLum: CurvePoint[];
  lumSat: CurvePoint[];
  satSat: CurvePoint[];
  satLum: CurvePoint[];
  /** How much the custom curves move Y (0..100: 100 = full). */
  intensity?: number;
}

export interface Qualifier {
  on: boolean;
  mode: 'hsl' | 'rgb' | 'luma';
  /** HSL: hue centre and width (0..1 of the circle) with softness; saturation and luminance low, high, softness. */
  hue: [number, number, number];
  sat: [number, number, number];
  lum: [number, number, number];
  /** RGB: low, high, softness per channel. */
  red?: [number, number, number];
  green?: [number, number, number];
  blue?: [number, number, number];
  invert?: boolean;
  /** Matte finesse: lift and lower the matte's blacks and whites, blur (px). */
  cleanBlack?: number;
  cleanWhite?: number;
  blur?: number;
}

export interface PowerWindow {
  id: Id;
  shape: 'circle' | 'linear' | 'polygon' | 'gradient';
  on: boolean;
  invert?: boolean;
  /** Centre, size (0..1 of the frame), turn (degrees). */
  x: number;
  y: number;
  w: number;
  h: number;
  rot: number;
  /** Softness inside and outside the edge (0..1 of the frame). */
  softIn: number;
  softOut: number;
  /** Polygon points (0..1 of the frame). */
  points?: CurvePoint[];
  /** Tracked or keyframed movement: frames from the clip's start → offsets of x and y. */
  track?: { f: number; dx: number; dy: number }[];
}

export type GradeNodeKind = 'corrector' | 'parallel' | 'layer';

export interface GradeNode {
  id: Id;
  kind: GradeNodeKind;
  label?: string;
  on: boolean;
  /** Place in the node editor (px). */
  x: number;
  y: number;
  /** What comes in: node ids, or 'src' for the clip. Correctors have one, mixers several. */
  inputs: Id[];
  /** Correctors: a key from another node ('' none), used inverted ('outside' nodes). */
  keyFrom?: Id;
  keyInvert?: boolean;
  prim?: Primaries;
  curves?: Curves;
  qual?: Qualifier;
  windows?: PowerWindow[];
  /** Blur (radius px; negative sharpens) and its horizontal/vertical ratio. */
  blur?: { radius: number; ratio: number };
  /** A LUT: an asset id (.cube) or 'builtin:<name>'. */
  lut?: string;
  /** Key output: gain and offset of the node's matte. */
  key?: { gain: number; offset: number };
  /** Node sizing: zoom, pan, tilt (px), rotation. */
  sizing?: { zoom: number; x: number; y: number; rot: number };
}

export interface Grade {
  nodes: GradeNode[];
  /** The node whose result is the clip's (the last one when not set). */
  out?: Id;
  /** Keys of grade values (dynamic grades): "<node>.<path>" → keys (frames from the clip's start). */
  keys?: Keys;
}

// ---- pool, multicam, stills, delivery

export interface FilmBin {
  id: Id;
  name: string;
  parent?: Id;
  color?: string;
}

export type PoolKind = 'media' | 'timeline' | 'multicam' | 'compound';

/** Photo adjustments (the Photo page). */
export interface PhotoAdjust {
  exposure: number;
  contrast: number;
  highlights: number;
  shadows: number;
  whites: number;
  blacks: number;
  temp: number;
  tint: number;
  vibrance: number;
  sat: number;
  clarity: number;
  vignette: number;
  sharpen: number;
  /** Crop (x, y, w, h in 0..1), straighten (degrees), quarter turns. */
  crop?: [number, number, number, number];
  straighten?: number;
  turns?: number;
  /** A full grade (when graded on the Colour page). */
  grade?: Grade;
}

export interface PoolClip {
  id: Id;
  bin: Id;
  kind: PoolKind;
  name: string;
  asset?: Id;
  timeline?: Id;
  multicam?: Id;
  /** Marks, seconds of media. */
  in?: number;
  out?: number;
  /** Clip markers: `f` = seconds of media. */
  markers?: Marker[];
  rating?: number;
  flag?: string;
  color?: string;
  keywords?: string[];
  notes?: string;
  photo?: PhotoAdjust;
}

export interface MulticamAngle {
  name: string;
  asset: Id;
  /** Media seconds at the multicam's time 0. */
  offset: number;
}

export interface Multicam {
  id: Id;
  name: string;
  angles: MulticamAngle[];
  /** Seconds. */
  length: number;
  sync: 'in' | 'timecode' | 'sound' | 'markers';
}

export interface Still {
  id: Id;
  name: string;
  /** Small JPEG (data URL). */
  thumb: string;
  grade: Grade;
  /** Where it was grabbed: timeline, clip, frame. */
  from?: { timeline: Id; clip: Id; f: number };
  album?: string;
}

export type RenderFormat = 'mp4' | 'mov' | 'mkv' | 'webm' | 'mxf' | 'png' | 'tiff' | 'jpeg' | 'dpx' | 'exr' | 'wav' | 'mp3' | 'flac' | 'm4a';

export interface RenderSettings {
  preset: string;
  /** File name, without the extension. */
  name: string;
  /** Into the exhibit's media, or a folder chosen on this computer. */
  where: 'media' | 'folder';
  folder?: string;
  format: RenderFormat;
  /** h264, h265, av1, vp9, prores-proxy … prores-4444, dnxhr-lb … dnxhr-444, ffv1, hap, hap-alpha, hap-q, png, tiff, jpeg, dpx, exr, none. */
  codec: string;
  width: number;
  height: number;
  /** Quality: 'best' | 'high' | 'medium' | 'low', or a bit rate in kbit/s. */
  quality: string | number;
  bitDepth: 8 | 10 | 12 | 16;
  /** Encoder: 'auto' (hardware when there is one), 'software', or a named hardware encoder. */
  encoder: string;
  audio: { on: boolean; codec: 'aac' | 'opus' | 'pcm16' | 'pcm24' | 'mp3' | 'flac'; bitrate: number; channels: number; rate: number };
  range: 'all' | 'inout';
  /** Subtitles: none, burnt into the picture, a side file (srt/vtt), or a stream in the file. */
  subtitles: 'none' | 'burn' | 'srt' | 'vtt' | 'embed';
  subtitleLang?: string;
  /** Decode the original media with FFmpeg (exact frames, any codec) rather than what the viewer plays. */
  originals: boolean;
  /** Audio only, video only. */
  only?: 'audio' | 'video';
}

export interface RenderJob {
  id: Id;
  timeline: Id;
  settings: RenderSettings;
  status: 'queued' | 'rendering' | 'done' | 'failed' | 'cancelled';
  progress?: number;
  /** The rendered file: an asset id (into media) or a path. */
  output?: string;
  error?: string;
  /** When it finished (ms since 1970). */
  at?: number;
}

export interface FilmSettings {
  /** New timelines. */
  width: number;
  height: number;
  fps: number;
  /** Make optimised media for formats the viewer cannot play, automatically. */
  proxies: 'auto' | 'off';
  /** Height of optimised media (0: full size). */
  proxyHeight: number;
  /** Viewer and renders use optimised media rather than originals when both exist. */
  useProxies: boolean;
}

export interface FilmTimeline {
  id: Id;
  name: string;
  width: number;
  height: number;
  /** 23.976, 24, 25, 29.97, 30, 48, 50, 59.94, 60 … */
  fps: number;
  /** Drop-frame timecode (29.97 and 59.94). */
  df?: boolean;
  /** Timecode of frame 0, in frames (01:00:00:00 by default). */
  startTc: number;
  tracks: FilmTrack[];
  clips: FilmClip[];
  markers: Marker[];
  /** Marks, frames. */
  in?: number;
  out?: number;
  playhead?: number;
  master: Strip;
  buses: FilmBus[];
  /** Loudness the Sound page aims at (LUFS). */
  loudness?: number;
  /** Background behind empty video (CSS colour; '' = black). */
  background?: string;
}

export interface FilmClip {
  id: Id;
  track: Id;
  /** First frame on the timeline. */
  start: number;
  /** Frames on the timeline. */
  length: number;
  /** Media seconds at the clip's first frame (titles and generators: seconds since they began). */
  in: number;
  src: FilmSource;
  name?: string;
  /** false: disabled (not seen or heard). */
  on?: boolean;
  /** Clips with the same link move and trim together (a video and its sound). */
  link?: Id;
  color?: string;
  flag?: string;
  /** Speed (1 = 100 %, negative plays backwards, 0 holds a frame). */
  speed?: number;
  /** Speed ramp: keys of speed (1 = 100 %) over the clip's frames. */
  ramp?: Key[];
  video?: VideoProps;
  audio?: AudioProps;
  keys?: Keys;
  /** Fades at the clip's ends, frames (opacity and sound). */
  fadeIn?: number;
  fadeOut?: number;
  fx?: FxInstance[];
  grade?: Grade;
  /** Other grades kept with the clip (versions); `grade` is the one in use. */
  versions?: { name: string; grade: Grade }[];
  /** A composite (a node network with Effect In and Out) the clip goes through. */
  comp?: Id;
  /** The transition into this clip at its start. */
  trans?: FilmTransition;
  /** Clip markers: frames from the clip's start. */
  markers?: Marker[];
}

export interface Film {
  id: Id;
  name: string;
  bins: FilmBin[];
  pool: PoolClip[];
  timelines: FilmTimeline[];
  /** The timeline open in the pages. */
  current?: Id;
  multicams: Multicam[];
  gallery: Still[];
  queue: RenderJob[];
  settings: FilmSettings;
}

// ---------------------------------------------------------------- defaults

export const FRAME_RATES = [23.976, 24, 25, 29.97, 30, 47.952, 48, 50, 59.94, 60, 119.88, 120];

export const MARKER_COLOURS: Record<string, string> = {
  Blue: '#58a6ff', Cyan: '#39c5cf', Green: '#3fb950', Yellow: '#e3b341', Red: '#f85149', Pink: '#f778ba',
  Purple: '#a371f7', Fuchsia: '#db61a2', Rose: '#ff7b72', Lavender: '#d2a8ff', Sky: '#79c0ff', Mint: '#56d364',
  Lemon: '#f2cc60', Sand: '#d29922', Cocoa: '#a5734e', Cream: '#f0e6d2',
};

export function defaultStrip(): Strip {
  return { gain: 0, pan: 0 };
}

export function defaultVideo(): VideoProps {
  return { zoom: [1, 1], pos: [0, 0], rot: 0, anchor: [0, 0], crop: [0, 0, 0, 0], opacity: 1, blend: 'normal', fit: 'fit', retime: 'nearest' };
}

export function defaultAudio(): AudioProps {
  return { gain: 0, pan: 0 };
}

export function defaultPrimaries(): Primaries {
  return {
    lift: [0, 0, 0, 0], gamma: [0, 0, 0, 0], gain: [1, 1, 1, 1], offset: [0, 0, 0, 0],
    contrast: 1, pivot: 0.435, sat: 1, hue: 0, lumMix: 100, temp: 0, tint: 0, midDetail: 0, boost: 0, shadows: 0, highlights: 0,
  };
}

export function flatCurve(): CurvePoint[] {
  return [[0, 0], [1, 1]];
}

export function flatHsl(): CurvePoint[] {
  return [];
}

export function defaultCurves(): Curves {
  return { y: flatCurve(), r: flatCurve(), g: flatCurve(), b: flatCurve(), hueHue: [], hueSat: [], hueLum: [], lumSat: [], satSat: [], satLum: [], intensity: 100 };
}

export function defaultQualifier(): Qualifier {
  return { on: false, mode: 'hsl', hue: [0.08, 0.1, 0.05], sat: [0.2, 1, 0.1], lum: [0.1, 0.9, 0.1] };
}

export function newGradeNode(x = 80, y = 60, inputs: Id[] = ['src'], kind: GradeNodeKind = 'corrector'): GradeNode {
  const n: GradeNode = { id: newId('N'), kind, on: true, x, y, inputs };
  if (kind === 'corrector') n.prim = defaultPrimaries();
  return n;
}

export function newGrade(): Grade {
  const n = newGradeNode();
  return { nodes: [n], out: n.id };
}

export function newTimeline(name: string, width = 1920, height = 1080, fps = 25): FilmTimeline {
  const v1: FilmTrack = { id: newId('T'), kind: 'video', name: 'V1', on: true };
  const a1: FilmTrack = { id: newId('T'), kind: 'audio', name: 'A1', on: true, channels: 2, strip: defaultStrip() };
  return {
    id: newId('TL'), name, width, height, fps, df: false, startTc: 3600 * nominalFps(fps),
    tracks: [v1, a1], clips: [], markers: [], master: { gain: 0, pan: 0 }, buses: [], loudness: -23, playhead: 0,
  };
}

export function defaultRender(tl: FilmTimeline): RenderSettings {
  return {
    preset: 'h264-master', name: tl.name, where: 'media', format: 'mp4', codec: 'h264', width: tl.width, height: tl.height,
    quality: 'high', bitDepth: 8, encoder: 'auto', audio: { on: true, codec: 'aac', bitrate: 320, channels: 2, rate: 48000 },
    range: 'all', subtitles: 'none', originals: true,
  };
}

export function newFilm(name: string, width = 1920, height = 1080, fps = 25): Film {
  const tl = newTimeline('Timeline 1', width, height, fps);
  const master: FilmBin = { id: newId('B'), name: 'Master' };
  return {
    id: newId('F'), name, bins: [master], pool: [{ id: newId('P'), bin: master.id, kind: 'timeline', name: tl.name, timeline: tl.id }],
    timelines: [tl], current: tl.id, multicams: [], gallery: [], queue: [],
    settings: { width, height, fps, proxies: 'auto', proxyHeight: 1080, useProxies: true },
  };
}

// ---------------------------------------------------------------- time

/** The real rate of a timeline rate: 23.976 → 24000/1001, 29.97 → 30000/1001 … */
export function exactFps(fps: number): number {
  const n = Math.round(fps);
  return Math.abs(fps - n) > 0.001 && Math.abs(fps - (n * 1000) / 1001) < 0.01 ? (n * 1000) / 1001 : fps;
}

export function nominalFps(fps: number): number {
  return Math.max(1, Math.round(fps));
}

export function frameSeconds(tl: { fps: number }, f: number): number {
  return f / exactFps(tl.fps);
}

/** The frame showing at `s` seconds (rounded down, robust to float error). */
export function secondsFrame(tl: { fps: number }, s: number): number {
  return Math.floor(s * exactFps(tl.fps) + 1e-6);
}

/** Frames of a length in seconds (rounded to the nearest frame). */
export function framesOf(tl: { fps: number }, s: number): number {
  return Math.round(s * exactFps(tl.fps));
}

const pad2 = (n: number) => String(n).padStart(2, '0');

/** Timecode of frame `f` (with the timeline's start timecode): "01:00:10:05", drop-frame with ";". */
export function tcOf(tl: { fps: number; df?: boolean; startTc: number }, f: number, withStart = true): string {
  const n = nominalFps(tl.fps);
  const df = !!tl.df && (n === 30 || n === 60);
  let frames = Math.max(0, Math.floor(f + (withStart ? tl.startTc : 0)));
  if (df) {
    const drop = n === 60 ? 4 : 2;
    const perTen = n * 600 - drop * 9;
    const perMin = n * 60 - drop;
    const d = Math.floor(frames / perTen), m = frames % perTen;
    frames += drop * 9 * d + (m > drop ? drop * Math.floor((m - drop) / perMin) : 0);
  }
  const s = Math.floor(frames / n);
  return `${pad2(Math.floor(s / 3600) % 24)}:${pad2(Math.floor(s / 60) % 60)}:${pad2(s % 60)}${df ? ';' : ':'}${pad2(frames % n)}`;
}

/**
 * Frame of a typed timecode: "01:00:10:05", "10:05" (seconds:frames), "+1:00" / "-12" (relative to `from`),
 * or a number of frames. Full timecodes include the start timecode. Null if unreadable.
 */
export function parseTcFrame(tl: { fps: number; df?: boolean; startTc: number }, text: string, from = 0): number | null {
  const t = text.trim();
  if (!t) return null;
  const rel = t[0] === '+' || t[0] === '-' ? (t[0] === '+' ? 1 : -1) : 0;
  const body = rel ? t.slice(1).trim() : t;
  const parts = body.split(/[:;.]/);
  if (parts.some((p) => !/^\d+$/.test(p)) || parts.length > 4) return null;
  const n = nominalFps(tl.fps);
  const v = parts.map(Number);
  while (v.length < 4) v.unshift(0);
  const [h, m, s, f] = v;
  let frames = ((h * 60 + m) * 60 + s) * n + f;
  const df = !!tl.df && (n === 30 || n === 60);
  if (df && parts.length >= 3) {
    const drop = n === 60 ? 4 : 2;
    const mins = h * 60 + m;
    frames -= drop * (mins - Math.floor(mins / 10));
  }
  if (rel) return Math.max(0, from + rel * frames);
  // A full timecode is a position with the start timecode; shorter ones are lengths from frame 0.
  return parts.length === 4 ? Math.max(0, frames - tl.startTc) : frames;
}

// ---------------------------------------------------------------- queries

export function clipEnd(c: FilmClip): number {
  return c.start + c.length;
}

export function trackOf(tl: FilmTimeline, id: Id): FilmTrack | undefined {
  return tl.tracks.find((t) => t.id === id);
}

/** Video tracks from the bottom (V1) up; audio tracks from A1 down. */
export function tracksOf(tl: FilmTimeline, kind: TrackKind): FilmTrack[] {
  return tl.tracks.filter((t) => t.kind === kind);
}

export function clipsOn(tl: FilmTimeline, track: Id): FilmClip[] {
  return tl.clips.filter((c) => c.track === track).sort((a, b) => a.start - b.start);
}

export function clipAt(tl: FilmTimeline, track: Id, f: number): FilmClip | undefined {
  return tl.clips.find((c) => c.track === track && f >= c.start && f < clipEnd(c));
}

/** The frame after the last clip. */
export function timelineEnd(tl: FilmTimeline): number {
  return tl.clips.reduce((m, c) => Math.max(m, clipEnd(c)), 0);
}

export function isVisual(src: FilmSource): boolean {
  return src.kind !== 'subtitle';
}

/** Speed at a frame of the clip (ramps interpolate their keys). */
export function speedAt(c: FilmClip, rel: number): number {
  if (c.ramp?.length) return valueAt(c.ramp, rel, c.speed ?? 1);
  return c.speed ?? 1;
}

/** Media seconds shown at timeline frame `f` of a clip (with speed, ramps and reverse). */
export function sourceTime(tl: { fps: number }, c: FilmClip, f: number): number {
  const rel = f - c.start;
  const fps = exactFps(tl.fps);
  if (c.ramp?.length) {
    // Integrate the speed frame by frame (ramps are short; whole frames keep it exact and repeatable).
    let t = c.in;
    const whole = Math.floor(rel);
    for (let i = 0; i < whole; i++) t += speedAt(c, i + 0.5) / fps;
    return t + (speedAt(c, whole + 0.5) * (rel - whole)) / fps;
  }
  return c.in + (rel / fps) * (c.speed ?? 1);
}

/** Media seconds a clip uses: [first, last-frame-end) (in media order). */
export function sourceSpan(tl: { fps: number }, c: FilmClip): [number, number] {
  const a = sourceTime(tl, c, c.start), b = sourceTime(tl, c, c.start + c.length);
  return a <= b ? [a, b] : [b, a];
}

/** How long the media of a source lasts (Infinity for pictures, titles, generators). */
export function sourceLength(src: FilmSource, assets: Record<Id, { kind: string; duration?: number }>, film?: Film): number {
  if (src.kind === 'media') {
    const a = assets[src.asset];
    if (!a) return Infinity;
    return a.kind === 'video' || a.kind === 'audio' ? (a.duration ?? Infinity) : Infinity;
  }
  if (src.kind === 'compound' && film) {
    const t = film.timelines.find((x) => x.id === src.timeline);
    return t ? frameSeconds(t, timelineEnd(t)) : Infinity;
  }
  if (src.kind === 'multicam' && film) return film.multicams.find((m) => m.id === src.multicam)?.length ?? Infinity;
  return Infinity;
}

export function linkedTo(tl: FilmTimeline, c: FilmClip): FilmClip[] {
  return c.link ? tl.clips.filter((x) => x.link === c.link && x.id !== c.id) : [];
}

/** Ids with their linked clips (when `linked`). */
export function withLinked(tl: FilmTimeline, ids: Id[], linked = true): Id[] {
  const out = new Set(ids);
  if (linked) for (const id of ids) {
    const c = tl.clips.find((x) => x.id === id);
    if (c) for (const l of linkedTo(tl, c)) out.add(l.id);
  }
  return [...out];
}

function locked(tl: FilmTimeline, track: Id): boolean {
  return !!trackOf(tl, track)?.locked;
}

function copyClip(c: FilmClip, patch: Partial<FilmClip> = {}): FilmClip {
  return { ...structuredClone(c), id: newId('C'), ...patch };
}

// ---------------------------------------------------------------- keys

function ease(e: Ease | undefined, t: number): number {
  switch (e) {
    case 'smooth': return t * t * (3 - 2 * t);
    case 'in': return t * t;
    case 'out': return 1 - (1 - t) * (1 - t);
    case 'hold': return 0;
    default: return t;
  }
}

/** Value of keys at `f` (before the first key: its value; between keys: eased by the earlier key's ease). */
export function valueAt(keys: Key[] | undefined, f: number, fallback: number): number {
  if (!keys?.length) return fallback;
  if (f <= keys[0].f) return keys[0].v;
  const last = keys[keys.length - 1];
  if (f >= last.f) return last.v;
  let i = 0;
  while (i < keys.length - 1 && keys[i + 1].f <= f) i++;
  const a = keys[i], b = keys[i + 1];
  const t = (f - a.f) / Math.max(1e-9, b.f - a.f);
  return a.v + (b.v - a.v) * ease(a.e, t);
}

/** Sets (or adds) a key at frame `f`, keeping keys in order. */
export function setKey(keys: Keys, prop: string, f: number, v: number, e?: Ease) {
  const list = (keys[prop] ??= []);
  const k = list.find((x) => x.f === f);
  if (k) {
    k.v = v;
    if (e) k.e = e;
  } else {
    list.push(e ? { f, v, e } : { f, v });
    list.sort((a, b) => a.f - b.f);
  }
}

export function removeKey(keys: Keys, prop: string, f: number) {
  const list = keys[prop];
  if (!list) return;
  keys[prop] = list.filter((k) => k.f !== f);
  if (!keys[prop].length) delete keys[prop];
}

/** A clip property at a frame of the clip: its keys, or its set value. */
export function clipValue(c: FilmClip, prop: string, rel: number, fallback: number): number {
  return valueAt(c.keys?.[prop], rel, fallback);
}

/** Clip gain (as a multiplier) at a frame of the clip, with its gain keys and fades. */
export function clipGainAt(c: FilmClip, rel: number): number {
  const db = clipValue(c, 'audio.gain', rel, c.audio?.gain ?? 0);
  let g = Math.pow(10, db / 20);
  if (c.fadeIn && rel < c.fadeIn) g *= Math.max(0, rel / c.fadeIn);
  if (c.fadeOut && rel > c.length - c.fadeOut) g *= Math.max(0, (c.length - rel) / c.fadeOut);
  return g;
}

/** Opacity at a frame of the clip, with its keys and fades. */
export function clipOpacityAt(c: FilmClip, rel: number): number {
  let o = clipValue(c, 'video.opacity', rel, c.video?.opacity ?? 1);
  if (c.fadeIn && rel < c.fadeIn) o *= Math.max(0, (rel + 0.5) / c.fadeIn);
  if (c.fadeOut && rel > c.length - c.fadeOut) o *= Math.max(0, (c.length - rel - 0.5) / c.fadeOut);
  return o;
}

/** Moves clip keys when its start moves inside its media (trims at the start). */
function shiftKeys(c: FilmClip, df: number) {
  if (!df) return;
  const move = (list: Key[]) => list.map((k) => ({ ...k, f: k.f - df }));
  if (c.keys) for (const p of Object.keys(c.keys)) c.keys[p] = move(c.keys[p]);
  if (c.ramp) c.ramp = move(c.ramp);
  if (c.markers) c.markers = c.markers.map((m) => ({ ...m, f: m.f - df })).filter((m) => m.f >= 0 && m.f < c.length);
}

// ---------------------------------------------------------------- transitions

/** The frames a clip's incoming transition covers, and the clip before it on the track (if touching). */
export function transitionSpan(tl: FilmTimeline, c: FilmClip): { from: number; to: number; prev?: FilmClip } | null {
  const t = c.trans;
  if (!t || t.frames <= 0) return null;
  const before = t.align === 'centre' ? Math.floor(t.frames / 2) : t.align === 'end' ? t.frames : 0;
  const prev = tl.clips.find((x) => x.track === c.track && x.id !== c.id && clipEnd(x) === c.start);
  return { from: c.start - (prev ? before : 0), to: c.start - (prev ? before : 0) + t.frames, prev };
}

// ---------------------------------------------------------------- sound transitions

export const AUDIO_TRANSITIONS: { id: string; name: string }[] = [
  { id: 'cross0', name: 'Crossfade (0 dB, linear)' },
  { id: 'cross3', name: 'Crossfade (+3 dB, equal power)' },
  { id: 'cross-3', name: 'Crossfade (-3 dB)' },
];

/** Gains of the outgoing and incoming sound at progress p. */
export function crossfadeGains(kind: string, p: number): [number, number] {
  const t = Math.min(1, Math.max(0, p));
  if (kind === 'cross3') return [Math.cos((t * Math.PI) / 2), Math.sin((t * Math.PI) / 2)];
  if (kind === 'cross-3') return [(1 - t) * (1 - t), t * t];
  return [1 - t, t];
}

// ---------------------------------------------------------------- edits

/** Splits a clip at frame `f` (inside it): the clip keeps the left part, the new right part is returned. */
export function split(tl: FilmTimeline, id: Id, f: number): FilmClip | null {
  const c = tl.clips.find((x) => x.id === id);
  if (!c || f <= c.start || f >= clipEnd(c)) return null;
  const rel = f - c.start;
  const right = copyClip(c, { start: f, length: clipEnd(c) - f, in: sourceTime(tl, c, f), trans: undefined, fadeIn: undefined });
  shiftKeys(right, rel);
  c.length = rel;
  c.fadeOut = undefined;
  if (c.markers) c.markers = c.markers.filter((m) => m.f < rel);
  tl.clips.push(right);
  return right;
}

/** Splits every clip (on unlocked tracks among `tracks`) that crosses frame `f`, keeping links between the pieces. */
export function splitAt(tl: FilmTimeline, f: number, tracks?: Id[]): FilmClip[] {
  const made: FilmClip[] = [];
  const links = new Map<string, string>();
  for (const c of [...tl.clips]) {
    if (tracks && !tracks.includes(c.track)) continue;
    if (locked(tl, c.track)) continue;
    const r = split(tl, c.id, f);
    if (!r) continue;
    if (c.link) {
      if (!links.has(c.link)) links.set(c.link, newId('K'));
      r.link = links.get(c.link);
    }
    made.push(r);
  }
  return made;
}

/** Removes everything between `from` and `to` on the tracks (leaving a gap); returns what was removed. */
export function clearRange(tl: FilmTimeline, tracks: Id[], from: number, to: number): FilmClip[] {
  if (to <= from) return [];
  const removed: FilmClip[] = [];
  for (const t of tracks) {
    if (locked(tl, t)) continue;
    for (const c of clipsOn(tl, t)) {
      if (clipEnd(c) <= from || c.start >= to) continue;
      if (c.start < from) split(tl, c.id, from);
      const cur = tl.clips.find((x) => x.track === t && x.start === Math.max(from, c.start) && clipEnd(x) > from)!;
      if (cur && clipEnd(cur) > to) split(tl, cur.id, to);
    }
    for (const c of clipsOn(tl, t)) {
      if (c.start >= from && clipEnd(c) <= to) {
        removed.push(c);
        tl.clips = tl.clips.filter((x) => x.id !== c.id);
      }
    }
  }
  return removed;
}

/** Moves clips that start at or after `at` on the tracks by `delta` frames (markers of the timeline follow when `markers`). */
export function shiftAfter(tl: FilmTimeline, tracks: Id[], at: number, delta: number) {
  for (const c of tl.clips) if (tracks.includes(c.track) && c.start >= at && !locked(tl, c.track)) c.start += delta;
}

function unlockedTracks(tl: FilmTimeline, kinds?: TrackKind[]): Id[] {
  return tl.tracks.filter((t) => !t.locked && (!kinds || kinds.includes(t.kind))).map((t) => t.id);
}

/**
 * Opens a gap of `frames` at `at` on every unlocked track (clips crossing `at` are split), so later
 * material keeps its sync. Timeline markers after `at` move too.
 */
export function insertGap(tl: FilmTimeline, at: number, frames: number, tracks = unlockedTracks(tl)) {
  if (frames <= 0) return;
  splitAt(tl, at, tracks);
  shiftAfter(tl, tracks, at, frames);
  for (const m of tl.markers) if (m.f >= at) m.f += frames;
  if (tl.out != null && tl.out >= at) tl.out += frames;
}

/** Puts clips on the timeline over whatever is there (their tracks and starts as given). */
export function overwrite(tl: FilmTimeline, clips: FilmClip[]) {
  for (const c of clips) {
    if (locked(tl, c.track)) continue;
    clearRange(tl, [c.track], c.start, clipEnd(c));
    tl.clips.push(c);
  }
}

/** Inserts clips at their starts: everything on unlocked tracks moves on by the longest clip's length. */
export function insert(tl: FilmTimeline, clips: FilmClip[]) {
  if (!clips.length) return;
  const at = Math.min(...clips.map((c) => c.start));
  const len = Math.max(...clips.map((c) => clipEnd(c))) - at;
  insertGap(tl, at, len);
  for (const c of clips) if (!locked(tl, c.track)) tl.clips.push(c);
}

/** Puts a clip after the last clip of its track (or of the timeline when `timelineEnd`). */
export function append(tl: FilmTimeline, clips: FilmClip[], atTimelineEnd = true) {
  if (!clips.length) return;
  const first = Math.min(...clips.map((c) => c.start));
  const end = atTimelineEnd ? timelineEnd(tl) : Math.max(0, ...clips.map((c) => clipsOn(tl, c.track).reduce((m, x) => Math.max(m, clipEnd(x)), 0)));
  for (const c of clips) {
    c.start = end + (c.start - first);
    if (!locked(tl, c.track)) tl.clips.push(c);
  }
}

/**
 * Removes clips and closes the gap they leave: on their tracks later clips move back; other unlocked
 * tracks move back too where that part of them is empty, so they keep in sync.
 */
export function rippleDelete(tl: FilmTimeline, ids: Id[]) {
  const doomed = tl.clips.filter((c) => ids.includes(c.id) && !locked(tl, c.track));
  if (!doomed.length) return;
  const ranges = mergeRanges(doomed.map((c) => [c.start, clipEnd(c)] as [number, number]));
  tl.clips = tl.clips.filter((c) => !doomed.includes(c));
  // Latest range first, so earlier ranges keep their positions.
  for (const [from, to] of ranges.reverse()) closeRange(tl, from, to);
}

/** Removes everything between two frames on the tracks and closes the gap. */
export function rippleRange(tl: FilmTimeline, from: number, to: number, tracks: Id[]) {
  if (to <= from) return;
  clearRange(tl, tracks, from, to);
  closeRange(tl, from, to);
}

/** Closes an empty stretch: on every unlocked track that has nothing between `from` and `to`, later clips move back. */
export function closeRange(tl: FilmTimeline, from: number, to: number) {
  const len = to - from;
  if (len <= 0) return;
  for (const t of unlockedTracks(tl)) {
    if (tl.clips.some((c) => c.track === t && c.start < to && clipEnd(c) > from)) continue;
    for (const c of tl.clips) if (c.track === t && c.start >= to) c.start -= len;
  }
  for (const m of tl.markers) if (m.f >= to) m.f -= len;
}

/**
 * Moves everything at or after `at` by `delta` frames on unlocked tracks (except clip `ignore`); a
 * track is left alone when moving back would run into a clip that crosses `at`.
 */
function rippleShift(tl: FilmTimeline, at: number, delta: number, ignore?: Id) {
  if (!delta) return;
  for (const t of unlockedTracks(tl)) {
    if (delta < 0 && tl.clips.some((c) => c.track === t && c.id !== ignore && c.start < at && clipEnd(c) > at + delta)) continue;
    for (const c of tl.clips) if (c.track === t && c.id !== ignore && c.start >= at) c.start += delta;
  }
  for (const m of tl.markers) if (m.f >= at) m.f += delta;
}

function mergeRanges(r: [number, number][]): [number, number][] {
  const s = [...r].sort((a, b) => a[0] - b[0]);
  const out: [number, number][] = [];
  for (const x of s) {
    const last = out[out.length - 1];
    if (last && x[0] <= last[1]) last[1] = Math.max(last[1], x[1]);
    else out.push([...x]);
  }
  return out;
}

/** Deletes clips and leaves their gaps. */
export function lift(tl: FilmTimeline, ids: Id[]) {
  tl.clips = tl.clips.filter((c) => !ids.includes(c.id) || locked(tl, c.track));
}

/** Closes the gaps on tracks: clips move back to touch the clip before them. */
export function closeGaps(tl: FilmTimeline, tracks = unlockedTracks(tl)) {
  for (const t of tracks) {
    let at = 0;
    for (const c of clipsOn(tl, t)) {
      c.start = at;
      at = clipEnd(c);
    }
  }
}

/** The gap (empty frames between clips) on a track around frame `f`, if any. */
export function gapAt(tl: FilmTimeline, track: Id, f: number): [number, number] | null {
  if (clipAt(tl, track, f)) return null;
  const list = clipsOn(tl, track);
  let from = 0, to = Infinity;
  for (const c of list) {
    if (clipEnd(c) <= f) from = Math.max(from, clipEnd(c));
    else if (c.start > f) to = Math.min(to, c.start);
  }
  return to === Infinity ? null : [from, to];
}

export type TrimMode = 'normal' | 'ripple';

/** How far a clip's edge can move: its media and its neighbours (normal trims) limit it. */
export function trimLimits(tl: FilmTimeline, c: FilmClip, edge: 'start' | 'end', mode: TrimMode, mediaLength: number): [number, number] {
  const fps = exactFps(tl.fps);
  const sp = c.speed ?? 1;
  const list = clipsOn(tl, c.track);
  const prev = list.filter((x) => clipEnd(x) <= c.start).pop();
  const next = list.find((x) => x.start >= clipEnd(c));
  if (edge === 'start') {
    // Moving the start earlier uses media before the in point (pictures, titles and generators have no end).
    const media = mediaLength === Infinity || sp === 0 ? Infinity : sp > 0 ? Math.floor((c.in * fps) / sp + 1e-6) : Math.floor(((mediaLength - c.in) * fps) / -sp + 1e-6);
    // A ripple trim keeps the clip's start where it is; a normal one moves it into the space before.
    const room = mode === 'ripple' ? Infinity : c.start - (prev ? clipEnd(prev) : 0);
    return [-Math.min(media, room), c.length - 1];
  }
  const used = sp > 0 ? ((mediaLength - c.in) * fps) / sp : sp < 0 ? (c.in * fps) / -sp : Infinity;
  const media = Math.floor(used + 1e-6) - c.length;
  const room = mode === 'ripple' || !next ? Infinity : next.start - clipEnd(c);
  return [-(c.length - 1), Math.min(media, room)];
}

/**
 * Moves a clip's start or end by `delta` frames (positive: later). A ripple trim moves the clips after
 * it (on unlocked tracks) to keep the cut closed; a normal trim leaves a gap or uses the empty space.
 */
export function trim(tl: FilmTimeline, id: Id, edge: 'start' | 'end', delta: number, mode: TrimMode = 'normal', mediaLength = Infinity): number {
  const c = tl.clips.find((x) => x.id === id);
  if (!c || locked(tl, c.track) || !delta) return 0;
  const [lo, hi] = trimLimits(tl, c, edge, mode, mediaLength);
  const d = Math.max(lo, Math.min(hi, Math.round(delta)));
  if (!d) return 0;
  const end = clipEnd(c);
  if (edge === 'start') {
    const newIn = sourceTime(tl, c, c.start + d);
    shiftKeys(c, d);
    c.in = newIn;
    c.length -= d;
    // Ripple: the start stays where it is and everything after the clip moves by the change.
    if (mode === 'ripple') rippleShift(tl, end, -d, c.id);
    else c.start += d;
  } else {
    c.length += d;
    if (mode === 'ripple') rippleShift(tl, end, d, c.id);
  }
  return d;
}

/** Rolls the cut between two touching clips by `delta` frames (both change length, nothing else moves). */
export function roll(tl: FilmTimeline, leftId: Id, rightId: Id, delta: number, leftMedia = Infinity, rightMedia = Infinity): number {
  const l = tl.clips.find((x) => x.id === leftId), r = tl.clips.find((x) => x.id === rightId);
  if (!l || !r || clipEnd(l) !== r.start) return 0;
  const [lo1, hi1] = trimLimits(tl, l, 'end', 'ripple', leftMedia);
  const [lo2, hi2] = trimLimits(tl, r, 'start', 'ripple', rightMedia);
  const d = Math.max(Math.max(lo1, lo2), Math.min(Math.min(hi1, hi2), Math.round(delta)));
  if (!d) return 0;
  l.length += d;
  const newIn = sourceTime(tl, r, r.start + d);
  shiftKeys(r, d);
  r.in = newIn;
  r.start += d;
  r.length -= d;
  return d;
}

/** Slips a clip: same place and length, other frames of its media (`delta` frames of the timeline). */
export function slip(tl: FilmTimeline, id: Id, delta: number, mediaLength = Infinity): number {
  const c = tl.clips.find((x) => x.id === id);
  if (!c) return 0;
  const fps = exactFps(tl.fps);
  const sp = c.speed ?? 1;
  const [a, b] = sourceSpan(tl, c);
  let dt = (delta / fps) * sp;
  // Keep the used media inside the file.
  if (a + dt < 0) dt = -a;
  if (b + dt > mediaLength) dt = mediaLength - b;
  c.in += dt;
  return Math.round((dt * fps) / (sp || 1));
}

/** Slides a clip along the track between its neighbours: the clip before gets longer or shorter, the one after too. */
export function slide(tl: FilmTimeline, id: Id, delta: number, prevMedia = Infinity, nextMedia = Infinity): number {
  const c = tl.clips.find((x) => x.id === id);
  if (!c) return 0;
  const list = clipsOn(tl, c.track);
  const prev = list.find((x) => clipEnd(x) === c.start);
  const next = list.find((x) => x.start === clipEnd(c));
  let d = Math.round(delta);
  if (prev) {
    const [lo, hi] = trimLimits(tl, prev, 'end', 'ripple', prevMedia);
    d = Math.max(lo, Math.min(hi, d));
  } else {
    const gapStart = list.filter((x) => clipEnd(x) <= c.start).reduce((m, x) => Math.max(m, clipEnd(x)), 0);
    d = Math.max(gapStart - c.start, d);
  }
  if (next) {
    const [lo, hi] = trimLimits(tl, next, 'start', 'ripple', nextMedia);
    d = Math.max(lo, Math.min(hi, d));
  }
  if (!d) return 0;
  if (prev) prev.length += d;
  if (next) {
    next.in = sourceTime(tl, next, next.start + d);
    shiftKeys(next, d);
    next.start += d;
    next.length -= d;
  }
  c.start += d;
  return d;
}

/**
 * Moves clips by `frames` and `tracks` (track steps within the same kind of track), over whatever is
 * at the new place. Returns false (and moves nothing) when a clip would leave the timeline or its kind of track.
 */
export function moveClips(tl: FilmTimeline, ids: Id[], frames: number, trackSteps = 0): boolean {
  const moving = tl.clips.filter((c) => ids.includes(c.id));
  if (!moving.length) return false;
  const plan: { c: FilmClip; track: Id; start: number }[] = [];
  for (const c of moving) {
    const kind = trackOf(tl, c.track)?.kind;
    const list = tracksOf(tl, kind ?? 'video');
    const i = list.findIndex((t) => t.id === c.track) + trackSteps;
    const start = c.start + frames;
    if (i < 0 || i >= list.length || start < 0 || list[i].locked || locked(tl, c.track)) return false;
    plan.push({ c, track: list[i].id, start });
  }
  tl.clips = tl.clips.filter((c) => !ids.includes(c.id));
  for (const p of plan) {
    clearRange(tl, [p.track], p.start, p.start + p.c.length);
    p.c.track = p.track;
    p.c.start = p.start;
    tl.clips.push(p.c);
  }
  return true;
}

/** Moves clips into a gap by inserting (later material moves on) rather than overwriting. */
export function moveInsert(tl: FilmTimeline, ids: Id[], to: number, trackSteps = 0) {
  const moving = tl.clips.filter((c) => ids.includes(c.id));
  if (!moving.length) return;
  const first = Math.min(...moving.map((c) => c.start));
  rippleDelete(tl, ids);
  const at = to > first ? to - (Math.max(...moving.map(clipEnd)) - first) : to;
  const placed = moving.map((c) => {
    const kind = trackOf(tl, c.track)?.kind ?? 'video';
    const list = tracksOf(tl, kind);
    const i = Math.max(0, Math.min(list.length - 1, list.findIndex((t) => t.id === c.track) + trackSteps));
    return { ...c, track: list[i].id, start: Math.max(0, at) + (c.start - first) };
  });
  insert(tl, placed);
}

/** Swaps a clip with its neighbour on the track (-1: the one before, 1: the one after); both keep the cut closed. */
export function swap(tl: FilmTimeline, id: Id, dir: -1 | 1): boolean {
  const c = tl.clips.find((x) => x.id === id);
  if (!c) return false;
  const list = clipsOn(tl, c.track);
  const other = dir < 0 ? list.find((x) => clipEnd(x) === c.start) : list.find((x) => x.start === clipEnd(c));
  if (!other) return false;
  const [first, second] = dir < 0 ? [c, other] : [other, c];
  const start = Math.min(c.start, other.start);
  first.start = start;
  second.start = start + first.length;
  return true;
}

/** Replaces a clip's source, keeping its place and length (media from `in` seconds). */
export function replaceSource(tl: FilmTimeline, id: Id, src: FilmSource, inSec: number) {
  const c = tl.clips.find((x) => x.id === id);
  if (!c) return;
  c.src = src;
  c.in = inSec;
  c.name = undefined;
}

/** Changes a clip's speed so its media from `fromSec` to `toSec` fills `frames` frames. */
export function fitSpeed(tl: FilmTimeline, fromSec: number, toSec: number, frames: number): number {
  return frames > 0 ? ((toSec - fromSec) * exactFps(tl.fps)) / frames : 1;
}

/** Speed change that keeps the clip's start and its media start: its length follows. */
export function setSpeed(tl: FilmTimeline, id: Id, speed: number, ripple = false) {
  const c = tl.clips.find((x) => x.id === id);
  if (!c) return;
  const old = c.speed ?? 1;
  const span = Math.abs(sourceSpan(tl, c)[1] - sourceSpan(tl, c)[0]);
  if (speed === 0) {
    c.speed = 0;
    return;
  }
  const len = Math.max(1, Math.round((span * exactFps(tl.fps)) / Math.abs(speed)) || c.length);
  // Reversing starts from the other end of the same media.
  if (Math.sign(speed) !== Math.sign(old) && old !== 0) c.in = old > 0 ? c.in + span : c.in - span;
  const end = clipEnd(c);
  c.speed = speed;
  c.ramp = undefined;
  const d = len - c.length;
  c.length = len;
  if (ripple) rippleShift(tl, end, d, c.id);
}

/** The first video track above `track` with nothing between `from` and `to` (a new one when every track is busy). */
export function freeTrackAbove(tl: FilmTimeline, kind: TrackKind, from: number, to: number, above?: Id): FilmTrack {
  const list = tracksOf(tl, kind);
  const startAt = above ? list.findIndex((t) => t.id === above) + 1 : 0;
  for (const t of list.slice(startAt)) {
    if (!t.locked && !tl.clips.some((c) => c.track === t.id && c.start < to && clipEnd(c) > from)) return t;
  }
  return addTrack(tl, kind);
}

export function addTrack(tl: FilmTimeline, kind: TrackKind, name?: string): FilmTrack {
  const n = tracksOf(tl, kind).length + 1;
  const t: FilmTrack = { id: newId('T'), kind, name: name ?? `${kind === 'video' ? 'V' : kind === 'audio' ? 'A' : 'ST'}${n}`, on: true };
  if (kind === 'audio') {
    t.channels = 2;
    t.strip = defaultStrip();
  }
  // Keep tracks grouped by kind: video, audio, subtitles.
  const order: TrackKind[] = ['video', 'audio', 'subtitle'];
  const lastOfKindOrBefore = tl.tracks.reduce((idx, x, i) => (order.indexOf(x.kind) <= order.indexOf(kind) ? i : idx), -1);
  tl.tracks.splice(lastOfKindOrBefore + 1, 0, t);
  return t;
}

export function removeTrack(tl: FilmTimeline, id: Id) {
  const t = trackOf(tl, id);
  if (!t || tracksOf(tl, t.kind).length <= (t.kind === 'subtitle' ? 0 : 1)) return;
  tl.clips = tl.clips.filter((c) => c.track !== id);
  tl.tracks = tl.tracks.filter((x) => x.id !== id);
}

/** Copies clips at a new place: relative positions kept, onto the same tracks (or shifted by track steps). */
export function pasteClips(tl: FilmTimeline, clips: FilmClip[], at: number, mode: 'overwrite' | 'insert' = 'overwrite'): FilmClip[] {
  if (!clips.length) return [];
  const first = Math.min(...clips.map((c) => c.start));
  const links = new Map<string, string>();
  const made = clips.map((c) => {
    const x = copyClip(c, { start: at + (c.start - first) });
    if (c.link) {
      if (!links.has(c.link)) links.set(c.link, newId('K'));
      x.link = links.get(c.link);
    }
    if (!trackOf(tl, x.track)) x.track = tracksOf(tl, trackOf(tl, c.track)?.kind ?? 'video')[0]?.id ?? x.track;
    return x;
  });
  if (mode === 'insert') insert(tl, made);
  else overwrite(tl, made);
  return made;
}

/**
 * Makes clips into one compound clip: a new timeline holds them (from frame 0) and one clip on the
 * lowest of their tracks plays it. Returns the compound clip.
 */
export function makeCompound(film: Film, tl: FilmTimeline, ids: Id[], name = 'Compound clip'): FilmClip | null {
  const chosen = tl.clips.filter((c) => ids.includes(c.id));
  if (!chosen.length) return null;
  const first = Math.min(...chosen.map((c) => c.start));
  const last = Math.max(...chosen.map(clipEnd));
  const inner = newTimeline(name, tl.width, tl.height, tl.fps);
  inner.df = tl.df;
  inner.tracks = [];
  const map = new Map<Id, Id>();
  for (const t of tl.tracks) {
    if (!chosen.some((c) => c.track === t.id)) continue;
    const copy: FilmTrack = { ...structuredClone(t), id: newId('T') };
    map.set(t.id, copy.id);
    inner.tracks.push(copy);
  }
  if (!inner.tracks.some((t) => t.kind === 'video')) inner.tracks.unshift({ id: newId('T'), kind: 'video', name: 'V1', on: true });
  inner.clips = chosen.map((c) => ({ ...structuredClone(c), track: map.get(c.track)!, start: c.start - first }));
  film.timelines.push(inner);
  const bin = film.bins[0]?.id ?? '';
  film.pool.push({ id: newId('P'), bin, kind: 'compound', name, timeline: inner.id });
  tl.clips = tl.clips.filter((c) => !ids.includes(c.id));
  // One clip on the lowest video track used (its picture) and one on the first audio track used (its sound), linked.
  const lowest = (kind: TrackKind) => {
    const order = tracksOf(tl, kind).map((t) => t.id);
    return chosen.map((c) => c.track).filter((t) => order.includes(t)).sort((x, y) => order.indexOf(x) - order.indexOf(y))[0];
  };
  const vt = lowest('video'), at = lowest('audio');
  const link = vt && at ? newId('K') : undefined;
  let made: FilmClip | null = null;
  for (const t of [vt, at]) {
    if (!t) continue;
    const clip: FilmClip = { id: newId('C'), track: t, start: first, length: last - first, in: 0, src: { kind: 'compound', timeline: inner.id }, name, link };
    clearRange(tl, [t], first, last);
    tl.clips.push(clip);
    made ??= clip;
  }
  return made;
}

/** Puts a compound clip's contents back on the timeline in its place (with its linked partner). */
export function decompose(film: Film, tl: FilmTimeline, id: Id): boolean {
  const c = tl.clips.find((x) => x.id === id);
  if (!c || c.src.kind !== 'compound') return false;
  const inner = film.timelines.find((t) => t.id === (c.src as { timeline: Id }).timeline);
  if (!inner) return false;
  const parts = [c, ...linkedTo(tl, c).filter((x) => x.src.kind === 'compound')];
  const fps = exactFps(tl.fps);
  const offset = Math.round(c.in * fps);
  const vBase = Math.max(0, tracksOf(tl, 'video').findIndex((t) => t.id === (parts.find((p) => trackOf(tl, p.track)?.kind === 'video')?.track ?? '')));
  const aBase = Math.max(0, tracksOf(tl, 'audio').findIndex((t) => t.id === (parts.find((p) => trackOf(tl, p.track)?.kind === 'audio')?.track ?? '')));
  tl.clips = tl.clips.filter((x) => !parts.includes(x));
  const count = new Map<TrackKind, number>();
  const links = new Map<string, string>();
  for (const t of inner.tracks) {
    const k = count.get(t.kind) ?? 0;
    count.set(t.kind, k + 1);
    const base = t.kind === 'video' ? vBase : t.kind === 'audio' ? aBase : 0;
    while (tracksOf(tl, t.kind).length <= base + k) addTrack(tl, t.kind);
    const target = tracksOf(tl, t.kind)[base + k].id;
    for (const x of inner.clips.filter((y) => y.track === t.id)) {
      const p: FilmClip = { ...structuredClone(x), id: newId('C'), track: target, start: x.start - offset + c.start };
      if (x.link) {
        if (!links.has(x.link)) links.set(x.link, newId('K'));
        p.link = links.get(x.link);
      }
      // Keep only what the compound clip showed.
      const from = Math.max(p.start, c.start), to = Math.min(clipEnd(p), clipEnd(c));
      if (to <= from) continue;
      if (from > p.start) {
        p.in = sourceTime(tl, p, from);
        shiftKeys(p, from - p.start);
        p.length -= from - p.start;
        p.start = from;
      }
      p.length = to - p.start;
      clearRange(tl, [target], p.start, clipEnd(p));
      tl.clips.push(p);
    }
  }
  return true;
}

// ---------------------------------------------------------------- media pool

export function binChildren(film: Film, bin: Id | undefined): FilmBin[] {
  return film.bins.filter((b) => (b.parent ?? '') === (bin ?? '') && b.id !== bin);
}

export function poolIn(film: Film, bin: Id): PoolClip[] {
  return film.pool.filter((p) => p.bin === bin);
}

/** A pool clip's name for an asset (its file name without the extension). */
export function clipName(name: string): string {
  return name.replace(/\.[a-z0-9]{2,5}$/i, '');
}

/**
 * Clips for placing a pool item at `start`: a video (with its sound, linked) or a picture on the
 * video track, sound on the audio track. `fromSec`/`toSec` choose the part (marks); pictures and
 * titles get `stillFrames`.
 */
export function clipsForMedia(
  tl: FilmTimeline,
  asset: { id: Id; kind: string; name: string; duration?: number; audio?: boolean },
  start: number,
  videoTrack: Id | undefined,
  audioTrack: Id | undefined,
  fromSec = 0,
  toSec?: number,
  stillFrames = 5 * nominalFps(tl.fps),
): FilmClip[] {
  const name = clipName(asset.name);
  const timed = asset.kind === 'video' || asset.kind === 'audio';
  const end = toSec ?? (timed ? asset.duration ?? 10 : fromSec + stillFrames / exactFps(tl.fps));
  const length = Math.max(1, Math.round((end - fromSec) * exactFps(tl.fps)));
  const link = newId('K');
  const out: FilmClip[] = [];
  const hasPicture = asset.kind === 'video' || asset.kind === 'image';
  const hasSound = asset.kind === 'audio' || (asset.kind === 'video' && asset.audio !== false);
  if (hasPicture && videoTrack) out.push({ id: newId('C'), track: videoTrack, start, length, in: fromSec, src: { kind: 'media', asset: asset.id }, name, video: defaultVideo() });
  if (hasSound && audioTrack) out.push({ id: newId('C'), track: audioTrack, start, length, in: fromSec, src: { kind: 'media', asset: asset.id }, name, audio: defaultAudio() });
  if (out.length > 1) for (const c of out) c.link = link;
  return out;
}

/** Clips of a multicam clip (its picture and sound, linked) from `fromSec` to `toSec` of the multicam, showing `angle`. */
export function clipsForMulticam(
  tl: FilmTimeline,
  m: Multicam,
  start: number,
  videoTrack: Id | undefined,
  audioTrack: Id | undefined,
  fromSec = 0,
  toSec?: number,
  angle = 0,
): FilmClip[] {
  const end = Math.min(m.length, toSec ?? m.length);
  const length = Math.max(1, Math.round((end - fromSec) * exactFps(tl.fps)));
  const link = newId('K');
  const out: FilmClip[] = [];
  const a = Math.max(0, Math.min(m.angles.length - 1, angle));
  if (videoTrack) out.push({ id: newId('C'), track: videoTrack, start, length, in: fromSec, src: { kind: 'multicam', multicam: m.id, angle: a }, name: m.name, video: defaultVideo() });
  if (audioTrack) out.push({ id: newId('C'), track: audioTrack, start, length, in: fromSec, src: { kind: 'multicam', multicam: m.id, angle: a, audioAngle: a }, name: m.name, audio: defaultAudio() });
  if (out.length > 1) for (const c of out) c.link = link;
  return out;
}

/**
 * Cuts multicam clips to another angle at frame `f`: the clips under `f` (with the given picture or
 * sound role) are split there and the part after `f` shows `angle` (picture), plays its sound
 * (sound), or both. With `whole`, the clips change angle without a cut. Returns the changed clips.
 */
export function cutToAngle(tl: FilmTimeline, f: number, angle: number, what: 'both' | 'video' | 'audio' = 'both', whole = false): Id[] {
  const changed: Id[] = [];
  const links = new Map<string, string>();
  const under = tl.clips.filter((c) => c.src.kind === 'multicam' && c.on !== false && c.start <= f && clipEnd(c) > f && !locked(tl, c.track));
  for (const c of under) {
    const kind = trackOf(tl, c.track)?.kind;
    if (kind !== 'video' && kind !== 'audio') continue;
    if (what !== 'both' && kind !== what) continue;
    let target: FilmClip | null = c;
    if (!whole && f > c.start) {
      target = split(tl, c.id, f);
      if (!target) continue;
      // The pieces after the cut keep their own link (a picture and its sound).
      if (c.link) {
        if (!links.has(c.link)) links.set(c.link, newId('K'));
        target.link = links.get(c.link);
      }
    }
    if (target.src.kind !== 'multicam') continue;
    if (kind === 'video') target.src = { ...target.src, angle };
    else target.src = { ...target.src, audioAngle: angle };
    changed.push(target.id);
  }
  return changed;
}

/** A copy of a timeline where multicam clips are clips of the media their angle shows (for other editing systems). */
export function flattenMulticam(tl: FilmTimeline, multicams: Multicam[]): FilmTimeline {
  const out = structuredClone(tl);
  for (const c of out.clips) {
    if (c.src.kind !== 'multicam') continue;
    const src = c.src;
    const kind = trackOf(out, c.track)?.kind;
    const angle = multicams.find((m) => m.id === src.multicam)?.angles[kind === 'audio' ? src.audioAngle ?? src.angle : src.angle];
    if (!angle) continue;
    c.src = { kind: 'media', asset: angle.asset };
    c.in += angle.offset;
  }
  return out;
}

// ---------------------------------------------------------------- multicam

/**
 * Aligns angles for a multicam clip: by their in points (all start together), by their timecodes
 * (`tc`: seconds of each file's first frame), or by `offsets` found from their sound.
 */
export function makeMulticam(name: string, angles: { asset: Id; name: string; duration: number; tc?: number; offset?: number }[], sync: Multicam['sync']): Multicam {
  let offs: number[];
  if (sync === 'timecode' && angles.every((a) => a.tc != null)) {
    const earliest = Math.min(...angles.map((a) => a.tc!));
    offs = angles.map((a) => earliest - a.tc!);
  } else if (sync === 'sound' || sync === 'markers') offs = angles.map((a) => a.offset ?? 0);
  else offs = angles.map(() => 0);
  // Each angle's media time at multicam time t is t + offset; the multicam lasts while any angle has media.
  const end = Math.max(...angles.map((a, i) => a.duration - offs[i]));
  const start = Math.min(...offs.map((o) => -o).concat([0]));
  const shift = Math.max(0, -start);
  return {
    id: newId('M'), name, sync, length: end + shift,
    angles: angles.map((a, i) => ({ name: a.name, asset: a.asset, offset: offs[i] - shift })),
  };
}

/** Offset (seconds) that best lines up sound `b` with sound `a` (both sampled at `rate`), within `maxLag` seconds:
 *  b's media time = a's media time + offset. Envelope cross-correlation. */
export function soundOffset(a: Float32Array, b: Float32Array, rate: number, maxLag = 20): number {
  const env = (x: Float32Array) => {
    const step = Math.max(1, Math.round(rate / 200));
    const out = new Float32Array(Math.floor(x.length / step));
    for (let i = 0; i < out.length; i++) {
      let s = 0;
      for (let j = 0; j < step; j++) s += Math.abs(x[i * step + j]);
      out[i] = s / step;
    }
    // Rises only: onsets line up better than levels.
    const d = new Float32Array(out.length);
    for (let i = 1; i < out.length; i++) d[i] = Math.max(0, out[i] - out[i - 1]);
    return { d, step };
  };
  const ea = env(a), eb = env(b);
  const lagMax = Math.min(Math.round((maxLag * rate) / ea.step), Math.max(ea.d.length, eb.d.length));
  let best = 0, bestScore = -Infinity;
  for (let lag = -lagMax; lag <= lagMax; lag++) {
    let s = 0;
    for (let i = 0; i < ea.d.length; i++) {
      const j = i + lag;
      if (j >= 0 && j < eb.d.length) s += ea.d[i] * eb.d[j];
    }
    if (s > bestScore) {
      bestScore = s;
      best = lag;
    }
  }
  return (best * ea.step) / rate;
}

// ---------------------------------------------------------------- grades

/** Inputs feeding node `id` (the nodes it uses). */
export function gradeConsumers(g: Grade, id: Id): GradeNode[] {
  return g.nodes.filter((n) => n.inputs.includes(id));
}

export function gradeOut(g: Grade): GradeNode | undefined {
  return g.nodes.find((n) => n.id === g.out) ?? g.nodes[g.nodes.length - 1];
}

/** Nodes in the order they are worked out (inputs first); nodes that do not reach the output are left out. */
export function gradeOrder(g: Grade): GradeNode[] {
  const out = gradeOut(g);
  if (!out) return [];
  const byId = new Map(g.nodes.map((n) => [n.id, n]));
  const seen = new Set<Id>();
  const order: GradeNode[] = [];
  const visit = (n: GradeNode, depth: number) => {
    if (seen.has(n.id) || depth > 200) return;
    seen.add(n.id);
    for (const i of n.inputs) {
      const m = byId.get(i);
      if (m) visit(m, depth + 1);
    }
    if (n.keyFrom) {
      const k = byId.get(n.keyFrom);
      if (k) visit(k, depth + 1);
    }
    order.push(n);
  };
  visit(out, 0);
  return order;
}

/** Adds a corrector after `after` (serial): what used `after` now uses the new node. */
export function addSerialNode(g: Grade, after: Id): GradeNode {
  const a = g.nodes.find((n) => n.id === after) ?? gradeOut(g)!;
  const n = newGradeNode(a.x + 110, a.y, [a.id]);
  for (const c of gradeConsumers(g, a.id)) c.inputs = c.inputs.map((i) => (i === a.id ? n.id : i));
  if (!g.out || g.out === a.id) g.out = n.id;
  g.nodes.push(n);
  return n;
}

/**
 * Adds a node beside `beside` (parallel or layer): both get the same input, and a mixer joins them
 * where `beside` went. Returns the new corrector.
 */
export function addMixedNode(g: Grade, beside: Id, kind: 'parallel' | 'layer'): GradeNode {
  const b = g.nodes.find((n) => n.id === beside) ?? gradeOut(g)!;
  // Beside a node already going into a mixer of the same kind: just another input.
  const mixer = gradeConsumers(g, b.id).find((m) => m.kind === kind);
  const n = newGradeNode(b.x, b.y + 80, [...b.inputs]);
  if (mixer) {
    mixer.inputs.push(n.id);
    g.nodes.push(n);
    return n;
  }
  const mix = newGradeNode(b.x + 110, b.y + 40, [b.id, n.id], kind);
  for (const c of gradeConsumers(g, b.id)) if (c.id !== mix.id) c.inputs = c.inputs.map((i) => (i === b.id ? mix.id : i));
  if (!g.out || g.out === b.id) g.out = mix.id;
  g.nodes.push(n, mix);
  return n;
}

/** Adds an "outside" node after `of`: it corrects what `of`'s key left out (the key inverted). */
export function addOutsideNode(g: Grade, of: Id): GradeNode {
  const n = addSerialNode(g, of);
  n.keyFrom = of;
  n.keyInvert = true;
  return n;
}

/** Deletes a node: what used it uses its first input instead. */
export function deleteGradeNode(g: Grade, id: Id) {
  const n = g.nodes.find((x) => x.id === id);
  if (!n || g.nodes.length <= 1) return;
  const via = n.inputs[0] ?? 'src';
  for (const c of g.nodes) {
    c.inputs = c.inputs.flatMap((i) => (i === id ? (c.kind === 'corrector' ? [via] : []) : [i]));
    if (c.keyFrom === id) c.keyFrom = undefined;
  }
  // Mixers left with one input become plain links.
  for (const m of g.nodes.filter((x) => x.kind !== 'corrector' && x.inputs.length === 1 && x.id !== id)) {
    for (const c of gradeConsumers(g, m.id)) c.inputs = c.inputs.map((i) => (i === m.id ? m.inputs[0] : i));
    if (g.out === m.id) g.out = m.inputs[0];
    g.nodes = g.nodes.filter((x) => x.id !== m.id);
  }
  if (g.out === id) g.out = via === 'src' ? g.nodes.find((x) => x.id !== id)?.id : via;
  g.nodes = g.nodes.filter((x) => x.id !== id);
}

/** Copy of a grade with new node ids (for applying a still or another clip's grade). */
export function cloneGrade(g: Grade): Grade {
  const map = new Map<Id, Id>(g.nodes.map((n) => [n.id, newId('N')]));
  const id = (x: Id | undefined) => (x && map.get(x)) || x;
  const keys: Keys | undefined = g.keys ? Object.fromEntries(Object.entries(g.keys).map(([k, v]) => {
    const [node, ...rest] = k.split('.');
    return [[id(node), ...rest].join('.'), structuredClone(v)];
  })) : undefined;
  return {
    nodes: g.nodes.map((n) => ({ ...structuredClone(n), id: map.get(n.id)!, inputs: n.inputs.map((i) => id(i)!), keyFrom: id(n.keyFrom) })),
    out: id(g.out),
    keys,
  };
}

/** The neutral grade test: true when the grade changes nothing (every node at its defaults or off). */
export function gradeIsNeutral(g: Grade | undefined): boolean {
  if (!g) return true;
  const p0 = JSON.stringify(defaultPrimaries());
  return g.nodes.every((n) => !n.on || (n.kind === 'corrector'
    && (!n.prim || JSON.stringify(n.prim) === p0)
    && (!n.curves || JSON.stringify(n.curves) === JSON.stringify(defaultCurves()))
    && !n.lut && !(n.blur && n.blur.radius) && !n.sizing));
}

// ---------------------------------------------------------------- subtitles

export interface SubtitleCue {
  from: number;
  to: number;
  text: string;
}

const srtTime = (s: number, sep: string) => {
  const ms = Math.round(s * 1000);
  const h = Math.floor(ms / 3600000), m = Math.floor(ms / 60000) % 60, sec = Math.floor(ms / 1000) % 60;
  return `${pad2(h)}:${pad2(m)}:${pad2(sec)}${sep}${String(ms % 1000).padStart(3, '0')}`;
};

/** Subtitle cues of a subtitle track (seconds), in the language asked for. */
export function subtitleCues(tl: FilmTimeline, track: Id, lang: string): SubtitleCue[] {
  return clipsOn(tl, track)
    .filter((c) => c.src.kind === 'subtitle' && c.on !== false)
    .map((c) => {
      const t = (c.src as { text: I18n }).text;
      const text = typeof t === 'string' ? t : t[lang] ?? Object.values(t)[0] ?? '';
      return { from: frameSeconds(tl, c.start), to: frameSeconds(tl, clipEnd(c)), text };
    });
}

export function toSrt(cues: SubtitleCue[]): string {
  return cues.map((c, i) => `${i + 1}\n${srtTime(c.from, ',')} --> ${srtTime(c.to, ',')}\n${c.text}\n`).join('\n');
}

export function toVtt(cues: SubtitleCue[]): string {
  return 'WEBVTT\n\n' + cues.map((c) => `${srtTime(c.from, '.')} --> ${srtTime(c.to, '.')}\n${c.text}\n`).join('\n');
}

/** Reads SRT or WebVTT text into cues (seconds). */
export function parseSubtitles(text: string): SubtitleCue[] {
  const out: SubtitleCue[] = [];
  const blocks = text.replace(/\r/g, '').replace(/^\uFEFF/, '').split(/\n\s*\n/);
  const time = (s: string) => {
    const m = /(?:(\d+):)?(\d+):(\d+)[.,](\d+)/.exec(s.trim());
    if (!m) return NaN;
    return (Number(m[1] ?? 0) * 60 + Number(m[2])) * 60 + Number(m[3]) + Number(m[4].padEnd(3, '0').slice(0, 3)) / 1000;
  };
  for (const b of blocks) {
    const lines = b.split('\n').filter((l) => l.trim() !== '');
    const i = lines.findIndex((l) => l.includes('-->'));
    if (i < 0) continue;
    const [a, z] = lines[i].split('-->');
    const from = time(a), to = time(z.split(/\s+/).filter(Boolean)[0] ?? '');
    if (!Number.isFinite(from) || !Number.isFinite(to)) continue;
    out.push({ from, to, text: lines.slice(i + 1).join('\n') });
  }
  return out;
}

/** Subtitle clips for cues on a track. */
export function subtitleClips(tl: FilmTimeline, track: Id, cues: SubtitleCue[], lang?: string): FilmClip[] {
  return cues.map((q) => {
    const start = framesOf(tl, q.from);
    return { id: newId('C'), track, start, length: Math.max(1, framesOf(tl, q.to) - start), in: 0, src: { kind: 'subtitle', text: lang ? { [lang]: q.text } : q.text } };
  });
}

// ---------------------------------------------------------------- loudness (ITU-R BS.1770 / EBU R128)

/** The K-weighting filter (a high shelf, then a high pass) for a sample rate: two biquads [b0,b1,b2,a1,a2]. */
export function kWeighting(rate: number): [number[], number[]] {
  // Pre-filter (shelf) and RLB high-pass, from the standard's analogue prototypes, bilinear-transformed at `rate`.
  const f0 = 1681.974450955533, G = 3.999843853973347, Q = 0.7071752369554196;
  let K = Math.tan((Math.PI * f0) / rate);
  const Vh = Math.pow(10, G / 20), Vb = Math.pow(Vh, 0.4996667741545416);
  let a0 = 1 + K / Q + K * K;
  const shelf = [(Vh + (Vb * K) / Q + K * K) / a0, (2 * (K * K - Vh)) / a0, (Vh - (Vb * K) / Q + K * K) / a0, (2 * (K * K - 1)) / a0, (1 - K / Q + K * K) / a0];
  const f1 = 38.13547087602444, Q1 = 0.5003270373238773;
  K = Math.tan((Math.PI * f1) / rate);
  a0 = 1 + K / Q1 + K * K;
  const hp = [1, -2, 1, (2 * (K * K - 1)) / a0, (1 - K / Q1 + K * K) / a0];
  return [shelf, hp];
}

function biquad(x: Float32Array, c: number[]): Float32Array {
  const y = new Float32Array(x.length);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  const [b0, b1, b2, a1, a2] = c;
  for (let i = 0; i < x.length; i++) {
    const v = b0 * x[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1; x1 = x[i]; y2 = y1; y1 = v;
    y[i] = v;
  }
  return y;
}

export interface Loudness {
  /** Integrated (gated) loudness, LUFS. */
  integrated: number;
  /** Highest momentary (400 ms) and short-term (3 s) loudness, LUFS. */
  momentaryMax: number;
  shortTermMax: number;
  /** Loudness range, LU. */
  range: number;
  /** True peak (4× oversampled), dBTP. */
  truePeak: number;
}

/** Loudness of channels (left, right … ; surround channels weighted 1.41) at `rate`. */
export function measureLoudness(channels: Float32Array[], rate: number, surround: boolean[] = []): Loudness {
  const [shelf, hp] = kWeighting(rate);
  const n = channels[0]?.length ?? 0;
  // Weighted power summed over channels, as running sums: any window's mean power in O(1).
  const sum = new Float64Array(n + 1);
  channels.forEach((ch, c) => {
    const w = biquad(biquad(ch, shelf), hp);
    const g = surround[c] ? 1.41 : 1;
    let acc = 0;
    for (let i = 0; i < n; i++) {
      acc += g * w[i] * w[i];
      sum[i + 1] += acc;
    }
  });
  const meanPower = (from: number, len: number) => (sum[from + len] - sum[from]) / len;
  const lufs = (p: number) => -0.691 + 10 * Math.log10(Math.max(p, 1e-12));
  const hop = Math.round(0.1 * rate);
  const windows = (seconds: number) => {
    const len = Math.round(seconds * rate);
    const out: number[] = [];
    for (let s = 0; s + len <= n; s += hop) out.push(meanPower(s, len));
    return out;
  };
  const momentary = windows(0.4);
  const shortTerm = windows(3);
  const momentaryMax = momentary.length ? lufs(Math.max(...momentary)) : -Infinity;
  const shortTermMax = shortTerm.length ? lufs(Math.max(...shortTerm)) : momentaryMax;
  // Integrated: 400 ms blocks (75 % overlap), absolute gate -70 LUFS, relative gate 10 LU below their mean.
  const abs = momentary.filter((p) => lufs(p) > -70);
  const mean = abs.reduce((a, b) => a + b, 0) / Math.max(1, abs.length);
  const rel = abs.filter((p) => lufs(p) > lufs(mean) - 10);
  const integrated = rel.length ? lufs(rel.reduce((a, b) => a + b, 0) / rel.length) : -Infinity;
  // Loudness range: short-term values gated at -70 LUFS and 20 LU below their mean; 95th minus 10th percentile.
  const stAbs = shortTerm.filter((p) => lufs(p) > -70);
  const stMean = stAbs.reduce((a, b) => a + b, 0) / Math.max(1, stAbs.length);
  const stRel = stAbs.filter((p) => lufs(p) > lufs(stMean) - 20).map(lufs).sort((a, b) => a - b);
  const q = (p: number) => stRel[Math.min(stRel.length - 1, Math.max(0, Math.round(p * (stRel.length - 1))))];
  const range = stRel.length > 1 ? q(0.95) - q(0.1) : 0;
  // True peak: 4× oversampled with cubic (Catmull-Rom) interpolation between samples.
  let peak = 0;
  for (const ch of channels) {
    for (let i = 0; i < ch.length; i++) if (Math.abs(ch[i]) > peak) peak = Math.abs(ch[i]);
    for (let i = 1; i + 2 < ch.length; i++) {
      const p0 = ch[i - 1], p1 = ch[i], p2 = ch[i + 1], p3 = ch[i + 2];
      for (let k = 1; k < 4; k++) {
        const t = k / 4;
        const v = p1 + 0.5 * t * (p2 - p0 + t * (2 * p0 - 5 * p1 + 4 * p2 - p3 + t * (3 * (p1 - p2) + p3 - p0)));
        if (Math.abs(v) > peak) peak = Math.abs(v);
      }
    }
  }
  return { integrated, momentaryMax, shortTermMax, range, truePeak: 20 * Math.log10(Math.max(peak, 1e-9)) };
}

/**
 * The same measurement as `measureLoudness`, fed piece by piece (renders of any length): filters
 * keep their state between pieces, and only 100 ms block powers are kept.
 */
export class LoudnessMeter {
  private filters: { shelf: number[]; hp: number[]; s: Float64Array }[] = [];
  private blocks: number[] = [];
  private acc = 0;
  private inBlock = 0;
  private hop: number;
  private peak = 0;
  private last: number[][] = [];

  constructor(private rate: number, private surround: boolean[] = []) {
    this.hop = Math.round(0.1 * rate);
  }

  push(channels: Float32Array[]) {
    const n = channels[0]?.length ?? 0;
    if (!n) return;
    const [shelf, hp] = kWeighting(this.rate);
    const power = new Float64Array(n);
    channels.forEach((ch, c) => {
      const f = (this.filters[c] ??= { shelf, hp, s: new Float64Array(8) });
      const s = f.s;
      const g = this.surround[c] ? 1.41 : 1;
      const [b0, b1, b2, a1, a2] = shelf;
      const [d0, d1, d2, e1, e2] = hp;
      for (let i = 0; i < n; i++) {
        const v = b0 * ch[i] + b1 * s[0] + b2 * s[1] - a1 * s[2] - a2 * s[3];
        s[1] = s[0]; s[0] = ch[i]; s[3] = s[2]; s[2] = v;
        const w = d0 * v + d1 * s[4] + d2 * s[5] - e1 * s[6] - e2 * s[7];
        s[5] = s[4]; s[4] = v; s[7] = s[6]; s[6] = w;
        power[i] += g * w * w;
      }
      // True peak, with the last samples of the piece before (between-sample peaks need two either side).
      const prev = this.last[c] ?? [];
      const x = new Float32Array(prev.length + n);
      x.set(prev);
      x.set(ch, prev.length);
      for (let i = 0; i < n; i++) if (Math.abs(ch[i]) > this.peak) this.peak = Math.abs(ch[i]);
      for (let i = 1; i + 2 < x.length; i++) {
        const p0 = x[i - 1], p1 = x[i], p2 = x[i + 1], p3 = x[i + 2];
        for (let k = 1; k < 4; k++) {
          const t = k / 4;
          const v = p1 + 0.5 * t * (p2 - p0 + t * (2 * p0 - 5 * p1 + 4 * p2 - p3 + t * (3 * (p1 - p2) + p3 - p0)));
          if (Math.abs(v) > this.peak) this.peak = Math.abs(v);
        }
      }
      this.last[c] = Array.from(ch.subarray(Math.max(0, n - 3)));
    });
    for (let i = 0; i < n; i++) {
      this.acc += power[i];
      if (++this.inBlock === this.hop) {
        this.blocks.push(this.acc);
        this.acc = 0;
        this.inBlock = 0;
      }
    }
  }

  /** Loudness of a 400 ms window now (LUFS): the meter's momentary value. */
  momentary(): number {
    const b = this.blocks;
    if (b.length < 4) return -Infinity;
    return -0.691 + 10 * Math.log10(Math.max(1e-12, (b[b.length - 1] + b[b.length - 2] + b[b.length - 3] + b[b.length - 4]) / (4 * this.hop)));
  }

  result(): Loudness {
    const b = this.blocks;
    const lufs = (p: number) => -0.691 + 10 * Math.log10(Math.max(p, 1e-12));
    const windows = (k: number) => {
      const out: number[] = [];
      let s = 0;
      for (let i = 0; i < Math.min(k, b.length); i++) s += b[i];
      for (let i = 0; i + k <= b.length; i++) {
        out.push(s / (k * this.hop));
        s += (b[i + k] ?? 0) - b[i];
      }
      return out;
    };
    const momentary = windows(4);
    const shortTerm = windows(30);
    const momentaryMax = momentary.length ? lufs(Math.max(...momentary)) : -Infinity;
    const shortTermMax = shortTerm.length ? lufs(Math.max(...shortTerm)) : momentaryMax;
    const abs = momentary.filter((p) => lufs(p) > -70);
    const mean = abs.reduce((a, x) => a + x, 0) / Math.max(1, abs.length);
    const rel = abs.filter((p) => lufs(p) > lufs(mean) - 10);
    const integrated = rel.length ? lufs(rel.reduce((a, x) => a + x, 0) / rel.length) : -Infinity;
    const stAbs = shortTerm.filter((p) => lufs(p) > -70);
    const stMean = stAbs.reduce((a, x) => a + x, 0) / Math.max(1, stAbs.length);
    const stRel = stAbs.filter((p) => lufs(p) > lufs(stMean) - 20).map(lufs).sort((x, y) => x - y);
    const q = (p: number) => stRel[Math.min(stRel.length - 1, Math.max(0, Math.round(p * (stRel.length - 1))))];
    const range = stRel.length > 1 ? q(0.95) - q(0.1) : 0;
    return { integrated, momentaryMax, shortTermMax, range, truePeak: 20 * Math.log10(Math.max(this.peak, 1e-9)) };
  }
}
