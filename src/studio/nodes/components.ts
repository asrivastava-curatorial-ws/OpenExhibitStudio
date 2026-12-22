// Built-in components of the node palette: Base COMPs with their own (custom) parameters, ready to
// drop into a network and change from outside (Speed, Colour …), or to open (I) and learn from.

import type { CustomParam, Op } from '../../shared/model';
import { buildOps, makeOp, type Spec } from './model';

export interface PaletteItem {
  id: string;
  name: string;
  category: string;
  help: string;
  make: () => Op;
}

/** A Base COMP holding operators (wired by name), with custom parameters and expressions. */
function component(name: string, custom: CustomParam[], specs: Spec[], exprs: Record<string, Record<string, string>>, display?: string): Op {
  const base = makeOp('base', [], 0, 0);
  base.name = name;
  base.custom = custom;
  for (const c of custom) base.params[c.key] = c.default;
  base.children = buildOps(specs);
  for (const o of base.children) {
    if (exprs[o.name]) o.exprs = { ...exprs[o.name] };
    if (o.name === display) o.flags = { display: true };
  }
  return base;
}

const f = (key: string, label: string, def: number, min: number, max: number): CustomParam => ({ key, label, kind: 'float', default: def, min, max });
const i = (key: string, label: string, def: number, min: number, max: number): CustomParam => ({ key, label, kind: 'int', default: def, min, max });
const t = (key: string, label: string, def: string): CustomParam => ({ key, label, kind: 'text', default: def });
const c = (key: string, label: string, def: string): CustomParam => ({ key, label, kind: 'color', default: def });
const b = (key: string, label: string, def: boolean): CustomParam => ({ key, label, kind: 'bool', default: def });

export const BUILTIN_COMPONENTS: PaletteItem[] = [
  {
    id: 'kaleidoscope', name: 'Kaleidoscope', category: 'Pictures', help: 'Coloured noise turned into a kaleidoscope that slowly changes colour.',
    make: () => component('kaleidoscope', [f('Speed', 'Speed', 0.5, 0, 3), i('Segments', 'Segments', 8, 2, 24), f('Hue', 'Colour change (degrees a second)', 15, 0, 180)], [
      ['noise', 'noise1', 0, 0, [], { period: 0.5, harmonics: 3, mono: false, amp: 1.3 }],
      ['mirror', 'mirror1', 180, 0, ['noise1']],
      ['hsvadjust', 'hsv1', 360, 0, ['mirror1'], { sat: 1.4 }],
      ['out', 'out1', 540, 0, ['hsv1']],
    ], {
      noise1: { speed: 'parent().par.Speed' },
      mirror1: { segments: 'parent().par.Segments', rotate: 'absTime.seconds * 10 * parent().par.Speed' },
      hsv1: { hue: '((absTime.seconds * parent().par.Hue) % 360) - 180' },
    }, 'out1'),
  },
  {
    id: 'ticker', name: 'Text ticker', category: 'Pictures', help: 'A line of text running across, like a news ticker.',
    make: () => component('ticker', [t('Message', 'Text', 'Welcome to the museum'), f('Speed', 'Speed', 0.5, 0, 5), c('Color', 'Colour', '#ffffff')], [
      ['text', 'text1', 0, 0, [], { size: 90, align: 'left' }],
      ['out', 'out1', 180, 0, ['text1']],
    ], {
      text1: { text: 'parent().par.Message', color: 'parent().par.Color', position: '[2 - ((absTime.seconds * parent().par.Speed) % 4), 0]' },
    }, 'out1'),
  },
  {
    id: 'video-wall', name: 'Video wall', category: 'Pictures', help: 'Every video of the exhibit in a grid: a Replicator makes one Movie File In per video.',
    make: () => component('video_wall', [f('Gap', 'Gap (pixels)', 4, 0, 40)], [
      ['assetsdat', 'videos', 0, 0, [], { kinds: 'video' }],
      ['moviefilein', 'clip', 0, 150, []],
      ['replicator', 'wall', 180, 0, ['videos'], { template: 'clip', combine: 'grid' }],
      ['out', 'out1', 360, 0, ['wall']],
    ], {
      clip: { file: 'replica.row.id' },
      wall: { gap: 'parent().par.Gap' },
    }, 'out1'),
  },
  {
    id: 'audio-bars', name: 'Audio bars', category: '3D', help: 'Bars that follow the sound spectrum, drawn in 3D by instancing.',
    make: () => component('audio_bars', [i('Bars', 'Bars', 32, 4, 128), f('Height', 'Height', 6, 0, 30), c('Color', 'Colour', '#58a6ff')], [
      ['audioin', 'audio1', 0, 0, [], { gain: 2 }],
      ['selectchop', 'spectrum', 180, 0, ['audio1'], { names: 'spectrum' }],
      ['resample', 'resample1', 360, 0, ['spectrum']],
      ['rename', 'heights', 540, 0, ['resample1'], { from: 'spectrum', to: 'sy' }],
      ['math', 'scaled', 720, 0, ['heights'], { postadd: 0.02 }],
      ['pattern', 'places', 540, 150, [], { shape: 'line', amp: 4, offset: -2, name: 'tx' }],
      ['merge', 'bars', 900, 60, ['places', 'scaled']],
      ['box', 'box1', 900, 220, []],
      ['transformsop', 'lift', 1080, 220, ['box1'], { t: [0, 0.5, 0] }],
      ['pbrmat', 'pbr1', 1080, 370, [], { roughness: 0.35, metalness: 0.1, glow: 0.4 }],
      ['geo', 'geo1', 1260, 220, ['lift'], { material: 'pbr1', instance: 'bars', isy: 'sy' }],
      ['cam', 'cam1', 1260, 370, [], { t: [0, 1.2, 4.5], look: [0, 0.6, 0] }],
      ['render', 'render1', 1440, 220, [], { camera: 'cam1', bg: '#05070a' }],
    ], {
      resample1: { samples: 'parent().par.Bars' },
      scaled: { gain: 'parent().par.Height' },
      places: { length: 'parent().par.Bars' },
      box1: { size: '[3.4 / parent().par.Bars, 1, 0.2]' },
      pbr1: { color: 'parent().par.Color', emissive: 'parent().par.Color' },
    }, 'render1'),
  },
  {
    id: 'fountain', name: 'Particle fountain', category: '3D', help: 'Particles thrown up and falling back, as glowing points.',
    make: () => component('fountain', [f('Rate', 'Particles a second', 300, 0, 3000), f('Gravity', 'Gravity', 2, 0, 20), c('Color', 'Colour', '#f0883e')], [
      ['particlesop', 'particles1', 0, 0, [], { vel: [0, 2.6, 0], random: 0.6, life: 3, turbulence: 0.3, max: 6000 }],
      ['pointmat', 'dots', 0, 150, [], { size: 0.04, add: true }],
      ['geo', 'geo1', 180, 0, ['particles1'], { material: 'dots', draw: 'points' }],
      ['cam', 'cam1', 180, 150, [], { t: [0, 1.4, 5], look: [0, 1, 0] }],
      ['render', 'render1', 360, 0, [], { camera: 'cam1', bg: '#05070a' }],
    ], {
      particles1: { rate: 'parent().par.Rate', gravity: '[0, -parent().par.Gravity, 0]' },
      dots: { color: 'parent().par.Color' },
    }, 'render1'),
  },
  {
    id: 'osc-faders', name: 'OSC faders', category: 'Sound and light', help: 'Faders of an OSC app (TouchOSC, Open Stage Control …) as smoothed channels: op(\'osc_faders/faders\').',
    make: () => component('osc_faders', [t('Prefix', 'Addresses starting with', '/1/fader'), f('Smooth', 'Smoothing (s)', 0.1, 0, 2)], [
      ['oscinchop', 'osc1', 0, 0, []],
      ['filter', 'smooth1', 180, 0, ['osc1']],
      ['nullchop', 'faders', 360, 0, ['smooth1']],
    ], {
      osc1: { prefix: 'parent().par.Prefix' },
      smooth1: { up: 'parent().par.Smooth', down: 'parent().par.Smooth' },
    }),
  },
  {
    id: 'dmx-chase', name: 'DMX chase', category: 'Sound and light', help: 'A wave of brightness running along a row of lamps over Art-Net (switch it on with On).',
    make: () => component('dmx_chase', [i('Lights', 'Lamps', 12, 1, 512), f('Speed', 'Speed', 1, 0, 10), i('Universe', 'Universe', 0, 0, 32767), t('Host', 'To (empty = broadcast)', ''), b('On', 'On', false)], [
      ['pattern', 'wave', 0, 0, [], { shape: 'sine', cycles: 1, amp: 0.5, offset: 0.5 }],
      ['dmxoutchop', 'dmx1', 180, 0, ['wave'], { layout: 'samples' }],
    ], {
      wave: { length: 'parent().par.Lights', speed: 'parent().par.Speed' },
      dmx1: { universe: 'parent().par.Universe', host: 'parent().par.Host', active: 'parent().par.On' },
    }),
  },
  {
    id: 'scene-button', name: 'Button to a scene', category: 'Exhibit', help: 'A button in perform mode (and on the operator panel) that goes to a scene of the exhibit.',
    make: () => component('scene_button', [t('Label', 'Label', 'Next'), t('Scene', 'Scene (name)', '')], [
      ['button', 'button1', 0, 0, []],
      ['actionchop', 'goto1', 180, 0, ['button1'], { action: 'goto' }],
    ], {
      button1: { label: 'parent().par.Label' },
      goto1: { target: 'parent().par.Scene' },
    }),
  },
];
