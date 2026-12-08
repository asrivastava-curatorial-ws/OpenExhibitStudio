// Installation templates: starting points only. Every template is built from the same pieces
// (screens, surfaces, outputs, nodes) that you can edit, add and remove freely afterwards.

import type { Exhibit, Installation, Output, Projector, Surface, Vec3, Scene, Screen } from './model';
import { makeOutput, makeScene, makeScreen, defaultBlend } from './defs';
import { newId } from './model';

export interface Template {
  name: string;
  group: 'Screens' | 'Projection' | 'Immersive' | 'Objects' | 'Books' | 'Special';
  summary: string;
  build: (b: Builder) => void;
}

/** Collects screens, scenes and outputs while a template is applied. */
export class Builder {
  screens: Screen[] = [];
  scenes: Scene[] = [];
  inst: Installation;
  constructor(public ex: Exhibit) {
    this.inst = { template: '', nodes: [{ id: 'pc1', name: 'Computer 1' }], surfaces: [], outputs: [], viewer: [0, 1.6, 0] };
  }
  node(id: string, name: string) {
    if (!this.inst.nodes.find((n) => n.id === id)) this.inst.nodes.push({ id, name });
    return id;
  }
  /** Reuses an existing screen of the same name and size, so content survives a template change. */
  screen(name: string, w: number, h: number, background = '#0d1117', wrap = false): Screen {
    const old = this.ex.screens.find((s) => s.name === name && s.width === w && s.height === h);
    if (old) { this.screens.push({ ...old, wrap }); return old; }
    const scene = makeScene(name, w, h, background);
    const screen = { ...makeScreen(name, w, h, scene.id), wrap };
    this.scenes.push(scene);
    this.screens.push(screen);
    return screen;
  }
  out(name: string, screen: Screen, res: [number, number], kind: Output['kind'], index: number, view: [number, number, number, number] = [0, 0, 1, 1], node = 'pc1'): Output {
    const o = makeOutput(name, node, screen.id, res, kind, index);
    o.source = { type: 'screen', screen: screen.id, view };
    if (kind !== 'projector') o.blend = { ...defaultBlend(), mode: 'off' };
    this.inst.outputs.push(o);
    return o;
  }
  surface(s: Partial<Surface> & Pick<Surface, 'name' | 'shape' | 'content'>): Surface {
    const full: Surface = {
      id: newId('F'), width: 4, height: 2.25, depth: 4, radius: 2, arc: 180, tilt: 0, faces: [true, true, false, true, false, false],
      position: [0, 0, 0], rotation: [0, 0, 0], side: 'outside', ...s,
    };
    this.inst.surfaces.push(full);
    return full;
  }
  projectorOut(name: string, surface: Surface, p: Projector, res: [number, number], index: number, node = 'pc1'): Output {
    const o = makeOutput(name, node, surface.content.screen, res, 'projector', index);
    o.source = { type: 'surface', surface: surface.id, projector: p };
    this.inst.outputs.push(o);
    return o;
  }
}

const HD: [number, number] = [1920, 1080];
const WUXGA: [number, number] = [1920, 1200];

/** Views of N side-by-side projectors overlapping by `o` of their width. */
function rowViews(n: number, o: number): [number, number, number, number][] {
  const total = n - (n - 1) * o;
  return Array.from({ length: n }, (_, i) => [(i * (1 - o)) / total, 0, 1 / total, 1] as [number, number, number, number]);
}

/** Aim a projector at `target` from `position`. */
function aim(position: Vec3, target: Vec3, throwRatio: number, shift: [number, number] = [0, 0]): Projector {
  return { position, target, up: [0, 1, 0], throw: throwRatio, shift };
}

const deg = Math.PI / 180;

export const TEMPLATES: Template[] = [
  {
    name: 'Custom', group: 'Special', summary: 'One screen and one window to start from; add any screens, surfaces, outputs and computers.',
    build: (b) => { const s = b.screen('Main screen', 1920, 1080); b.out('Output 1', s, HD, 'monitor', 0); },
  },
  {
    name: 'Kiosk', group: 'Screens', summary: 'One touchscreen.',
    build: (b) => { const s = b.screen('Kiosk', 1920, 1080); b.out('Touchscreen', s, HD, 'touch', 0); },
  },
  {
    name: 'Portrait kiosk', group: 'Screens', summary: 'One touchscreen turned on its side.',
    build: (b) => { const s = b.screen('Kiosk', 1080, 1920); const o = b.out('Touchscreen', s, HD, 'touch', 0); o.rotation = 90; },
  },
  {
    name: 'Multiple kiosks', group: 'Screens', summary: 'Three touchscreens, each with its own visitors and navigation; one computer drives all three (move any to another computer).',
    build: (b) => { for (let i = 1; i <= 3; i++) b.out(`Kiosk ${i}`, b.screen(`Kiosk ${i}`, 1920, 1080), HD, 'touch', i - 1); },
  },
  {
    name: 'Kiosks on separate computers', group: 'Screens', summary: 'Three kiosks on three computers that share one visitor session over the network.',
    build: (b) => { for (let i = 1; i <= 3; i++) { const n = b.node(`pc${i}`, `Computer ${i}`); b.out(`Kiosk ${i}`, b.screen(`Kiosk ${i}`, 1920, 1080), HD, 'touch', 0, [0, 0, 1, 1], n); } },
  },
  {
    name: 'Touchscreen + wall', group: 'Screens', summary: 'A touchscreen controls what a large wall display or projector shows.',
    build: (b) => { b.out('Touchscreen', b.screen('Controls', 1920, 1080), HD, 'touch', 0); const w = b.screen('Wall', 1920, 1080, '#000000'); b.out('Wall projector', w, HD, 'projector', 1); },
  },
  {
    name: 'Video wall', group: 'Screens', summary: '2 × 2 monitors showing one picture, with bezel compensation.',
    build: (b) => {
      const bezel = 40; const W = 1920 * 2 + bezel; const H = 1080 * 2 + bezel;
      const s = b.screen('Video wall', W, H, '#000000');
      let i = 0;
      for (const r of [0, 1]) for (const c of [0, 1]) b.out(`Monitor ${r + 1}-${c + 1}`, s, HD, 'monitor', i++, [(c * (1920 + bezel)) / W, (r * (1080 + bezel)) / H, 1920 / W, 1080 / H]);
    },
  },
  {
    name: 'Single projector', group: 'Projection', summary: 'One projector; correct keystone and curvature with the corner pin and grid.',
    build: (b) => { b.out('Projector', b.screen('Projection', 1920, 1080, '#000000'), HD, 'projector', 0); },
  },
  {
    name: 'Linear panorama', group: 'Projection', summary: 'Three projectors side by side, edge-blended where they overlap (15%).',
    build: (b) => {
      const views = rowViews(3, 0.15); const s = b.screen('Panorama', Math.round(1920 / views[0][2]), 1080, '#000000');
      views.forEach((v, i) => b.out(`Projector ${i + 1}`, s, HD, 'projector', i, v));
    },
  },
  {
    name: 'Vertical panorama', group: 'Projection', summary: 'Two projectors stacked, blended top to bottom (tall walls, towers).',
    build: (b) => {
      const o = 0.15; const total = 2 - o; const s = b.screen('Tall wall', 1920, Math.round(1080 * total), '#000000');
      [0, 1].forEach((i) => b.out(`Projector ${i + 1}`, s, HD, 'projector', i, [0, (i * (1 - o)) / total, 1, 1 / total]));
    },
  },
  {
    name: 'Projector grid', group: 'Projection', summary: '2 × 2 projectors overlapping both ways — corners where four projectors blend.',
    build: (b) => {
      const o = 0.15; const t = 2 - o; const s = b.screen('Large wall', Math.round(1920 * t), Math.round(1080 * t), '#000000');
      let i = 0;
      for (const r of [0, 1]) for (const c of [0, 1]) b.out(`Projector ${r + 1}-${c + 1}`, s, HD, 'projector', i++, [(c * (1 - o)) / t, (r * (1 - o)) / t, 1 / t, 1 / t]);
    },
  },
  {
    name: 'Stacked projectors', group: 'Projection', summary: 'Two projectors lighting the same picture for double brightness.',
    build: (b) => {
      const s = b.screen('Projection', 1920, 1080, '#000000');
      for (const i of [0, 1]) { const o = b.out(`Projector ${i + 1}`, s, HD, 'projector', i); o.blend.stack = 'main'; }
    },
  },
  {
    name: 'Cyclorama', group: 'Immersive', summary: 'Curved 180° screen lit by three projectors from the centre.',
    build: (b) => {
      const s = b.screen('Cyclorama', 5760, 1080, '#000000');
      const f = b.surface({ name: 'Curved screen', shape: 'cylinder', radius: 5, height: 3, arc: 180, position: [0, 1.5, 0], side: 'inside', content: { screen: s.id, mapping: 'uv' } });
      [-60, 0, 60].forEach((a, i) => b.projectorOut(`Projector ${i + 1}`, f, aim([0, 1.5, 0], [Math.sin(a * deg) * 5, 1.5, -Math.cos(a * deg) * 5], 0.62), HD, i));
    },
  },
  {
    name: '360° ring', group: 'Immersive', summary: 'Full-circle screen around visitors; content wraps around and blends across the seam.',
    build: (b) => {
      const s = b.screen('360 ring', 7680, 1080, '#000000', true);
      const f = b.surface({ name: 'Ring', shape: 'cylinder', radius: 4, height: 2.5, arc: 360, position: [0, 1.5, 0], side: 'inside', content: { screen: s.id, mapping: 'uv' } });
      for (let i = 0; i < 4; i++) { const a = i * 90; b.projectorOut(`Projector ${i + 1}`, f, aim([0, 2.4, 0], [Math.sin(a * deg) * 4, 1.5, -Math.cos(a * deg) * 4], 0.45), HD, i); }
    },
  },
  {
    name: 'Earth sphere', group: 'Objects', summary: 'A globe lit by four projectors; content is an equirectangular (2:1) map.',
    build: (b) => {
      const s = b.screen('Globe', 4096, 2048, '#000000');
      const f = b.surface({ name: 'Sphere', shape: 'sphere', radius: 1, position: [0, 1.5, 0], side: 'outside', content: { screen: s.id, mapping: 'uv' } });
      for (let i = 0; i < 4; i++) { const a = 45 + i * 90; b.projectorOut(`Projector ${i + 1}`, f, aim([Math.sin(a * deg) * 4, 2.2, Math.cos(a * deg) * 4], [0, 1.5, 0], 1.6), WUXGA, i); }
    },
  },
  {
    name: 'Fulldome, one fisheye projector', group: 'Immersive', summary: 'A dome master (circular fisheye) shown through a fisheye lens, masked to the circle.',
    build: (b) => {
      const s = b.screen('Dome master', 2048, 2048, '#000000');
      const o = b.out('Fisheye projector', s, [1920, 1200], 'projector', 0, [0, 0, 1, 1]);
      o.warp.corners = [[0.1875, 0], [0.8125, 0], [0.8125, 1], [0.1875, 1]];
      o.masks = [{ id: newId('M'), points: Array.from({ length: 48 }, (_, k) => [0.5 + 0.3125 * Math.cos((k / 48) * 2 * Math.PI), 0.5 + 0.5 * Math.sin((k / 48) * 2 * Math.PI)] as [number, number]), feather: 0.01, invert: true }];
    },
  },
  {
    name: 'Fulldome, four projectors', group: 'Immersive', summary: 'Hemispherical dome lit by four projectors at the spring line; content is a dome master.',
    build: (b) => {
      const s = b.screen('Dome master', 4096, 4096, '#000000');
      const f = b.surface({ name: 'Dome', shape: 'dome', radius: 5, arc: 180, position: [0, 0, 0], side: 'inside', content: { screen: s.id, mapping: 'fisheye' } });
      for (let i = 0; i < 4; i++) { const a = i * 90; b.projectorOut(`Projector ${i + 1}`, f, aim([Math.sin(a * deg) * 4.2, 0.3, Math.cos(a * deg) * 4.2], [-Math.sin(a * deg) * 2, 3.5, -Math.cos(a * deg) * 2], 0.55), WUXGA, i); }
    },
  },
  {
    name: 'Immersive room', group: 'Immersive', summary: 'Front, side walls and floor, each with its own screen of content.',
    build: (b) => {
      const walls: [string, number][] = [['Front wall', 0], ['Left wall', 1], ['Right wall', 2]];
      walls.forEach(([n, i]) => b.out(n, b.screen(n, 1920, 1080, '#000000'), HD, 'projector', i));
      b.out('Floor', b.screen('Floor', 1920, 1080, '#000000'), HD, 'projector', 3);
    },
  },
  {
    name: 'L-shaped room', group: 'Immersive', summary: 'Two walls meeting at a corner, one continuous picture blended at the corner.',
    build: (b) => {
      const views = rowViews(2, 0.1); const s = b.screen('Corner', Math.round(1920 / views[0][2]), 1080, '#000000');
      views.forEach((v, i) => b.out(`Wall ${i + 1}`, s, HD, 'projector', i, v));
    },
  },
  {
    name: 'U-shaped room', group: 'Immersive', summary: 'Three walls with one continuous picture.',
    build: (b) => {
      const views = rowViews(3, 0.1); const s = b.screen('Walls', Math.round(1920 / views[0][2]), 1080, '#000000');
      views.forEach((v, i) => b.out(`Wall ${i + 1}`, s, HD, 'projector', i, v));
    },
  },
  {
    name: 'CAVE', group: 'Immersive', summary: 'Room lit from all sides showing one 360° picture as seen from the centre (equirectangular content).',
    build: (b) => {
      const s = b.screen('360 picture', 4096, 2048, '#000000');
      const f = b.surface({ name: 'Room', shape: 'box', width: 4, height: 3, depth: 4, position: [0, 1.5, 0], faces: [true, true, false, true, true, false], side: 'inside', content: { screen: s.id, mapping: 'equirect' } });
      b.inst.viewer = [0, 1.6, 0];
      const walls: [string, Vec3, Vec3][] = [
        ['Front', [0, 2.9, 1.9], [0, 1.5, -2]], ['Left', [1.9, 2.9, 0], [-2, 1.5, 0]], ['Right', [-1.9, 2.9, 0], [2, 1.5, 0]], ['Floor', [0, 2.95, 0.01], [0, 0, 0]],
      ];
      walls.forEach(([n, p, t], i) => b.projectorOut(n, f, aim(p, t, n === 'Floor' ? 0.7 : 0.9), HD, i));
    },
  },
  {
    name: 'Projection on an object', group: 'Objects', summary: 'Light a sculpture or model: import its 3D mesh (with UVs) and place the projector.',
    build: (b) => {
      const s = b.screen('Object texture', 2048, 2048, '#000000');
      const f = b.surface({ name: 'Object', shape: 'mesh', width: 1, height: 1, position: [0, 1, 0], side: 'outside', content: { screen: s.id, mapping: 'uv' } });
      b.projectorOut('Projector', f, aim([0, 2, 3], [0, 1, 0], 1.4), HD, 0);
    },
  },
  {
    name: 'Relief map', group: 'Objects', summary: 'A projector above a 3D terrain table; import the terrain mesh.',
    build: (b) => {
      const s = b.screen('Map', 2048, 2048, '#000000');
      const f = b.surface({ name: 'Terrain', shape: 'mesh', width: 2, height: 2, position: [0, 0.9, 0], rotation: [-90, 0, 0], side: 'outside', content: { screen: s.id, mapping: 'uv' } });
      b.projectorOut('Projector', f, { position: [0, 3.2, 0.01], target: [0, 0.9, 0], up: [0, 0, -1], throw: 1.2, shift: [0, 0] }, HD, 0);
    },
  },
  {
    name: 'Interactive table', group: 'Objects', summary: 'Projector above a table with a touch frame; content can be turned to face any side.',
    build: (b) => { const o = b.out('Table projector', b.screen('Table', 1920, 1080, '#000000'), HD, 'projector', 0); o.touch = true; },
  },
  {
    name: 'Interactive floor', group: 'Objects', summary: 'Projector pointing at the floor; a camera turns visitors’ movement into input.',
    build: (b) => { b.out('Floor projector', b.screen('Floor', 1920, 1080, '#000000'), HD, 'projector', 0); },
  },
  {
    name: 'Digital flipbook', group: 'Books', summary: 'A touchscreen book with page-turn animation; swipe or tap to turn.',
    build: (b) => { b.out('Touchscreen', b.screen('Book', 1920, 1080, '#2b2118'), HD, 'touch', 0); },
  },
  {
    name: 'Projected book', group: 'Books', summary: 'A projector lights both pages of an open blank book.',
    build: (b) => { b.out('Book projector', b.screen('Book spread', 2400, 1600, '#000000'), HD, 'projector', 0); },
  },
  {
    name: 'Physical book', group: 'Books', summary: 'A printed book whose pages are recognised by markers, sensors or RFID; the projector adds media.',
    build: (b) => { b.out('Projector', b.screen('Book spread', 2400, 1600, '#000000'), HD, 'projector', 0); },
  },
  {
    name: 'Pepper’s ghost', group: 'Special', summary: 'A screen reflected in glass: the picture is mirrored, on black.',
    build: (b) => { const o = b.out('Reflected screen', b.screen('Ghost', 1920, 1080, '#000000'), HD, 'monitor', 0); o.flipY = true; },
  },
  {
    name: 'Mixed installation', group: 'Special', summary: 'A kiosk, a blended two-projector wall and hardware, ready to wire together.',
    build: (b) => {
      b.out('Kiosk', b.screen('Kiosk', 1920, 1080), HD, 'touch', 0);
      const views = rowViews(2, 0.15); const s = b.screen('Wall', Math.round(1920 / views[0][2]), 1080, '#000000');
      views.forEach((v, i) => b.out(`Projector ${i + 1}`, s, HD, 'projector', i + 1, v));
    },
  },
];

/**
 * Applies a template: replaces the installation, reuses screens with the same name and size,
 * keeps every screen that already has content (map it to an output yourself) and every scene.
 */
export function applyTemplate(ex: Exhibit, name: string): Exhibit {
  const t = TEMPLATES.find((x) => x.name === name) ?? TEMPLATES[0];
  const b = new Builder(ex);
  t.build(b);
  b.inst.template = t.name;
  const used = new Set(b.screens.map((s) => s.id));
  const leftover = ex.screens.filter((s) => !used.has(s.id));
  const kept = leftover.filter((s) => hasContent(ex, s));
  const dropped = new Set(leftover.filter((s) => !hasContent(ex, s)).map((s) => s.start));
  return {
    ...ex,
    screens: [...b.screens, ...kept],
    scenes: [...ex.scenes.filter((s) => !dropped.has(s.id)), ...b.scenes],
    installation: b.inst,
    booth: { ...ex.booth, screen: b.screens[0]?.id ?? ex.booth.screen },
  };
}

function hasContent(ex: Exhibit, screen: Screen): boolean {
  return ex.scenes.some((s) => s.width === screen.width && s.height === screen.height && s.layers.length > 0);
}
