// Converts an OpenExhibit 0.2/0.3 project (project.oes.json, "format 1") into this format.
// Media keep their paths (assets/…) and are copied by the core from the old folder.

import type { Action, Asset, AssetKind, Condition, Deck, Exhibit, Layer, Operand, Output, Rule, Scene, Slide, Surface, Timeline, Track, Trigger } from './model';
import { newId } from './model';
import { makeExhibit, makeLayer, makeScene, makeScreen, makeOutput, defaultBlend, defaultWarp, makeDeck, makeSlide } from './defs';

const EXT: Record<string, AssetKind> = {
  png: 'image', jpg: 'image', jpeg: 'image', webp: 'image', gif: 'image', svg: 'image',
  mp4: 'video', webm: 'video', mov: 'video', m4v: 'video', mp3: 'audio', wav: 'audio', ogg: 'audio', m4a: 'audio',
  glb: 'model', gltf: 'model', obj: 'model', ttf: 'font', otf: 'font', woff: 'font', woff2: 'font', pdf: 'pdf', html: 'web', js: 'code', json: 'data', csv: 'data',
};

export interface ImportReport {
  doc: Exhibit;
  notes: string[];
}

export function import03(old: any): ImportReport {
  const notes: string[] = [];
  const [W, H] = Array.isArray(old.canvas) ? old.canvas.map(Number) : [1920, 1080];
  const ex = makeExhibit(String(old.title || 'Imported exhibit'), W, H);
  ex.scenes = [];
  ex.screens = [];
  ex.installation.outputs = [];

  // Assets keep their ids and paths.
  for (const [id, a] of Object.entries<any>(old.assets ?? {})) {
    const path = String(a.path ?? '');
    const name = path.split('/').pop() ?? id;
    const kind = EXT[name.split('.').pop()?.toLowerCase() ?? ''] ?? 'other';
    ex.assets[id] = { id, name, path: path.startsWith('assets/') ? path : `assets/${name}`, kind, sha256: String(a.sha256 ?? ''), size: 0, ...({ source: path } as any) } as Asset;
  }

  // Scenes. Object ids are unique per scene in 0.3, so layers get new ids (remembered per scene).
  const ids = new Map<string, string>(); // `${scene}/${object}` → layer id
  const firstByObject = new Map<string, string>();
  const buttons = new Map<string, string>(); // tap event → layer id
  for (const sc of old.scenes ?? []) {
    const s = makeScene(String(sc.name || sc.id), W, H, String(sc.background || '#0d1117'));
    s.id = String(sc.id);
    s.transition = sc.transition === 'slide' ? { type: 'slide-left', duration: 0.5 } : sc.transition === 'fade' ? { type: 'fade', duration: 0.4 } : { type: 'cut', duration: 0 };
    for (const o of sc.objects ?? []) {
      const l = convertObject(o, ex, notes);
      if (!l) continue;
      ids.set(`${sc.id}/${o.id}`, l.id);
      if (!firstByObject.has(o.id)) firstByObject.set(o.id, l.id);
      if (o.kind === 'button' && o.event) buttons.set(String(o.event), l.id);
      s.layers.push(l);
    }
    ex.scenes.push(s);
  }
  if (!ex.scenes.length) ex.scenes.push(makeScene('Home', W, H));
  const start = ex.scenes.some((s) => s.id === old.start) ? String(old.start) : ex.scenes[0].id;

  // Screens: the live canvas, plus one per fixed scene shown by an output.
  const main = makeScreen('Main screen', W, H, start);
  main.idleSeconds = 0;
  ex.screens.push(main);
  const fixed = new Map<string, string>();
  for (const o of old.installation?.outputs ?? []) {
    const scene = String(o.scene ?? '@live');
    if (scene !== '@live' && ex.scenes.some((s) => s.id === scene) && !fixed.has(scene)) {
      const sc = makeScreen(`Screen “${ex.scenes.find((s) => s.id === scene)!.name}”`, W, H, scene);
      ex.screens.push(sc);
      fixed.set(scene, sc.id);
    }
  }

  // Variables
  ex.variables = Object.entries<any>(old.variables ?? {}).map(([name, value]) => ({ name, value }));

  // Rules
  const operand = (v: any): Operand => {
    if (typeof v === 'string' && v === '$value') return { event: true };
    if (typeof v === 'string' && v.startsWith('$')) return { var: v.slice(1) };
    return { value: v ?? null };
  };
  const action = (a: any): Action | null => {
    const t = String(a.target ?? '');
    const value = a.value === undefined ? { event: true as const } : operand(a.value);
    switch (a.op) {
      case 'set': return { type: 'set', var: t, value };
      case 'add': return { type: 'add', var: t, value };
      case 'toggle': return { type: 'toggle', var: t };
      case 'random': return { type: 'random', var: t, min: Number(a.min ?? 0), max: Number(a.max ?? 1), integer: true };
      case 'append': return { type: 'push', var: t, value };
      case 'clear': return { type: 'set', var: t, value: { value: [] } };
      case 'goto': return ex.scenes.some((s) => s.id === t) ? { type: 'goto', scene: t } : null;
      case 'emit': return { type: 'emit', event: t, value };
      case 'play': case 'pause': return { type: a.op, timeline: t };
      case 'output': return { type: 'output', channel: t, value };
      case 'reset': return { type: 'reset' };
      case 'mul':
        notes.push(`“multiply ${t}” has no direct equivalent; it was left out (use a rule with Set).`);
        return null;
      default:
        notes.push(`Unknown 0.3 action “${a.op}” left out.`);
        return null;
    }
  };
  const trigger = (event: string): Trigger => {
    const [kind, ...rest] = event.split('.');
    const src = rest.join('.');
    if (kind === 'input') return { type: 'input', channel: src };
    if (kind === 'enter') return { type: 'enter', scene: src };
    if (kind === 'change' && firstByObject.has(src)) return { type: 'change', layer: firstByObject.get(src)! };
    if (kind === 'key') return { type: 'key', key: src };
    if (kind === 'timeline' && rest[1] === 'end') return { type: 'end', timeline: rest[0] };
    if (event === 'visit' || event === 'reset') return { type: 'visit' };
    // tap.*, book.*, custom: the buttons send these as events.
    return { type: 'event', name: event };
  };
  for (const r of old.rules ?? []) {
    const rule: Rule = { id: String(r.id || newId('R')), name: '', enabled: true, when: trigger(String(r.event ?? '')), if: [], do: [] };
    if (r.if && typeof r.if === 'object') {
      const c: Condition = { left: r.if.left === undefined ? { event: true } : operand(r.if.left), op: (['==', '!=', '<', '<=', '>', '>='].includes(r.if.op) ? r.if.op : '==') as Condition['op'], right: operand(r.if.right) };
      rule.if.push(c);
    }
    for (const a of r.actions ?? []) {
      const x = action(a);
      if (x) rule.do.push(x);
    }
    ex.rules.push(rule);
  }

  // Timelines: cues keep their action; numeric keys become tracks.
  for (const t of old.timelines ?? []) {
    const tl: Timeline = { id: String(t.id), name: String(t.name || t.id), duration: Number(t.duration || 10), loop: !!t.loop, cues: [], tracks: [], markers: [] };
    for (const c of t.cues ?? []) {
      const x = action(c.action ?? {});
      if (x) tl.cues.push({ id: newId('C'), at: Number(c.at || 0), actions: [x] });
    }
    const tracks = new Map<string, Track>();
    for (const k of t.keys ?? []) {
      const layer = ids.get(`${k.scene}/${k.object}`);
      const prop = ({ x: 'x', y: 'y', width: 'w', height: 'h', w: 'w', h: 'h', rotation: 'rotation', opacity: 'opacity', alpha: 'opacity', scale: 'scale' } as Record<string, Track['property']>)[String(k.property)];
      if (!layer || !prop) continue;
      const key = `${layer}/${prop}`;
      if (!tracks.has(key)) tracks.set(key, { id: newId('K'), layer, property: prop, keys: [] });
      tracks.get(key)!.keys.push({ at: Number(k.at || 0), value: Number(k.value || 0), ease: k.curve === 'linear' ? 'linear' : k.curve === 'step' ? 'step' : 'smooth' });
    }
    tl.tracks = [...tracks.values()].map((x) => ({ ...x, keys: x.keys.sort((a, b) => a.at - b.at) }));
    ex.timelines.push(tl);
  }

  // Buttons send their 0.3 event when pressed.
  for (const s of ex.scenes) for (const l of s.layers) {
    const ev = [...buttons.entries()].find(([, id]) => id === l.id)?.[0];
    if (ev) l.actions = [{ type: 'emit', event: ev }];
  }

  // Devices
  ex.devices = (old.devices ?? []).map((d: any) => ({
    id: String(d.id), name: String(d.name || d.id), transport: 'serial', protocol: 'oes1', node: 'pc1', settings: { baud: 115200 },
    channels: (d.channels ?? []).map((c: any) => ({ name: String(c.id), direction: c.direction === 'output' ? 'out' : 'in', min: 0, max: c.direction === 'output' ? 1 : 1023, address: '' })),
  }));

  // Installation
  const inst = old.installation ?? {};
  ex.installation.template = String(inst.preset || 'Imported');
  const surfaces = new Map<string, any>((inst.surfaces ?? []).map((s: any) => [s.id, s]));
  const curved = [...surfaces.values()].some((s) => s.kind && s.kind !== 'plane');
  const madeSurface = new Map<string, Surface>();
  (inst.outputs ?? []).forEach((o: any, i: number) => {
    const scene = String(o.scene ?? '@live');
    const screenId = fixed.get(scene) ?? main.id;
    const res: [number, number] = Array.isArray(o.size) ? [Number(o.size[0]), Number(o.size[1])] : [1920, 1080];
    const out: Output = makeOutput(`Output ${i + 1}`, 'pc1', screenId, res, 'projector', Number(o.screen ?? i));
    out.id = String(o.id || out.id);
    const blend = Array.isArray(o.blend) ? o.blend.map(Number) : [0, 0, 0, 0];
    out.blend = { ...defaultBlend(), mode: blend.some((b: number) => b > 0) ? 'manual' : 'off', edges: [blend[0] || 0, blend[1] || 0, blend[2] || 0, blend[3] || 0], curve: Math.max(1, Number(o.blend_power || 1) * 2), gamma: Number(o.gamma) > 1 ? Number(o.gamma) : 2.2 };
    out.warp = defaultWarp();
    if (Array.isArray(o.warp) && o.warp.length === 4) out.warp.corners = o.warp.map((p: any) => [Number(p[0]), Number(p[1])]) as any;
    if (Array.isArray(o.mesh) && o.mesh.length === 9) {
      // Nine destination points (3 × 3) in the corner-corrected raster → grid offsets.
      out.warp.grid = { cols: 3, rows: 3, offsets: o.mesh.map((p: any, k: number) => [Number(p[0]) - (k % 3) / 2, Number(p[1]) - Math.floor(k / 3) / 2]) };
    }
    out.color = { brightness: 0, contrast: 1, saturation: 1, gamma: 1, gain: Array.isArray(o.gain) ? (o.gain.map(Number) as any) : [1, 1, 1], blackLift: Number(o.black || 0) };
    const surf = surfaces.get(o.surface);
    if (curved && surf && surf.kind !== 'plane') {
      let s = madeSurface.get(surf.id);
      if (!s) {
        s = {
          id: String(surf.id), name: String(surf.name || surf.id), shape: surf.kind === 'cylinder' ? 'cylinder' : surf.kind === 'sphere' ? 'sphere' : surf.kind === 'dome' ? 'dome' : 'plane',
          width: Number(surf.width || 4), height: Number(surf.height || 2.25), depth: 4, radius: Number(surf.radius || 2), arc: Number(surf.arc || 180), tilt: 0,
          faces: [true, true, false, true, false, false], position: (surf.position ?? [0, 0, 0]).map(Number), rotation: (surf.rotation ?? [0, 0, 0]).map(Number),
          side: surf.kind === 'sphere' ? 'outside' : 'inside', content: { screen: screenId, mapping: surf.source_layout === 'equirectangular' ? 'equirect' : 'uv' },
        };
        madeSurface.set(surf.id, s);
        ex.installation.surfaces.push(s);
      }
      out.source = { type: 'surface', surface: s.id, projector: { position: (o.position ?? [0, 0, 4]).map(Number), target: (o.aim ?? [0, 0, 0]).map(Number), up: (o.up ?? [0, 1, 0]).map(Number), throw: Number(o.throw || 1.2), shift: (o.shift ?? [0, 0]).map(Number) } as any };
      out.blend.mode = 'auto';
    } else {
      out.source = { type: 'screen', screen: screenId, view: Array.isArray(o.view) ? (o.view.map(Number) as any) : [0, 0, 1, 1] };
    }
    if ((inst.outputs ?? []).length === 1) {
      out.kind = 'touch';
      out.touch = true;
      out.blend.mode = 'off';
    }
    ex.installation.outputs.push(out);
  });
  if (!ex.installation.outputs.length) ex.installation.outputs.push(makeOutput('Monitor 1', 'pc1', main.id, [W, H], 'touch'));
  // Every output shows a fixed scene: the live screen is not needed.
  const usesMain = ex.installation.outputs.some((o) => (o.source.type === 'screen' && o.source.screen === main.id) || (o.source.type === 'surface' && ex.installation.surfaces.find((s) => s.id === (o.source as any).surface)?.content.screen === main.id));
  if (!usesMain && ex.screens.length > 1) ex.screens = ex.screens.filter((s) => s !== main);
  // 0.3 wrapped a 360° canvas when outputs ran past the right edge.
  if (ex.installation.outputs.some((o) => o.source.type === 'screen' && o.source.view[0] + o.source.view[2] > 1.001)) main.wrap = true;

  // Settings
  ex.settings.idleSeconds = Number(old.settings?.idle_seconds || 0);
  ex.settings.autoplay = String(old.settings?.autoplay || '');

  // Green-screen booth
  const gs = old.extensions?.greenscreen;
  if (gs) {
    const scene = makeScene('Photo booth', W, H, '#000000');
    const bgs: Layer[] = (gs.backgrounds ?? []).filter((b: any) => ex.assets[b.asset]).map((b: any, i: number) => {
      const kind = ex.assets[b.asset].kind;
      const l = makeLayer(kind === 'video' ? 'video' : 'image', 0, 0);
      Object.assign(l, { name: String(b.name || `Background ${i + 1}`), w: W, h: H, visible: i === 0 });
      l.props.asset = b.asset;
      l.props.fit = b.fit === 'contain' ? 'contain' : 'cover';
      return l;
    });
    const cam = makeLayer('camera', 0, 0);
    Object.assign(cam, { w: W, h: H, name: 'Camera' });
    cam.props.mirror = gs.mirror !== false;
    if (gs.camera) cam.props.camera = String(gs.camera);
    if (gs.key) Object.assign(cam.props, { key: gs.key.color ?? cam.props.key, tolerance: gs.key.tolerance ?? cam.props.tolerance, softness: gs.key.softness ?? cam.props.softness, spill: gs.key.spill ?? cam.props.spill });
    if (gs.person) Object.assign(cam.props, { scale: gs.person.scale ?? 1, offsetX: gs.person.x ?? 0, offsetY: gs.person.y ?? 0, crop: gs.person.crop ?? [0, 0, 0, 0] });
    const layers: Layer[] = [...bgs, cam];
    if (gs.overlay && ex.assets[gs.overlay]) {
      const ov = makeLayer('image', 0, 0);
      Object.assign(ov, { w: W, h: H, name: 'Overlay' });
      ov.props.asset = gs.overlay;
      ov.props.fit = 'fill';
      layers.push(ov);
    }
    const panel = makeLayer('booth', 0, 0);
    Object.assign(panel, { w: W, h: H, name: 'Booth panel' });
    layers.push(panel);
    const bw = Math.round(W * 0.16), bh = Math.round(H * 0.09);
    const mk = (label: string, x: number, act: Action[]) => {
      const b = makeLayer('button', x, H - bh - Math.round(H * 0.04));
      Object.assign(b, { w: bw, h: bh, name: label });
      b.props.label = label;
      b.actions = act;
      return b;
    };
    layers.push(mk('◀', Math.round(W * 0.1), [{ type: 'booth', command: 'previous-background' }]));
    if (gs.photo !== false) layers.push(mk('📷 Photo', Math.round(W * 0.3), [{ type: 'booth', command: 'photo' }]));
    if (gs.clip) layers.push(mk('🎥 Video', Math.round(W * 0.5), [{ type: 'booth', command: 'video' }]));
    layers.push(mk('▶', Math.round(W * 0.74), [{ type: 'booth', command: 'next-background' }]));
    scene.layers = layers;
    ex.scenes.push(scene);
    if (!(old.scenes ?? []).some((s: any) => (s.objects ?? []).length > 2)) main.start = scene.id;
    ex.booth = {
      enabled: true, screen: ex.screens.includes(main) ? main.id : ex.screens[0].id, photo: gs.photo !== false, video: !!gs.clip, countdown: Number(gs.countdown ?? 3), videoSeconds: Number(gs.clip_seconds ?? 6),
      keepMinutes: Number(gs.keep_minutes ?? 30), backgrounds: bgs.map((l) => l.id), idleCycle: Number(gs.cycle_seconds ?? 0), title: String(gs.title ?? 'Green-screen booth'),
    };
    notes.push('The green-screen booth became a “Photo booth” scene with its backgrounds, camera, buttons and panel.');
  }

  // Live quiz
  const contest = old.extensions?.contest;
  if (contest) {
    const deck: Deck = makeDeck(String(contest.title || 'Live quiz'));
    deck.slides = [];
    deck.settings.teams = (contest.teams ?? []).map(String);
    deck.settings.speedBonus = contest.speed_bonus !== false;
    if (['each', 'end', 'never'].includes(contest.leaderboard)) deck.settings.leaderboard = contest.leaderboard;
    if (contest.theme === 'light') deck.settings.theme = 'light';
    deck.settings.anonymous = !!contest.anonymous;
    deck.settings.reactions = contest.reactions !== false;
    deck.settings.qa = contest.qa !== false;
    for (const q of contest.questions ?? []) {
      const s = convertQuestion(q);
      if (s) deck.slides.push(s);
    }
    ex.audience.decks.push(deck);
    notes.push(`The live quiz became the deck “${deck.title}” (${deck.slides.length} slides).`);
  }

  ex.extensions = { ...(old.extensions ?? {}), 'openexhibit-0.3': { importedFrom: old.version ?? 1 } };
  delete (ex.extensions as any).greenscreen;
  delete (ex.extensions as any).contest;
  return { doc: ex, notes };
}

function convertObject(o: any, ex: Exhibit, notes: string[]): Layer | null {
  const [x, y, w, h] = Array.isArray(o.rect) ? o.rect.map(Number) : [0, 0, 200, 100];
  const set = (l: Layer) => Object.assign(l, { name: String(o.name || o.id), x, y, w, h });
  switch (o.kind) {
    case 'text': {
      const l = set(makeLayer('text'));
      Object.assign(l.props, { text: String(o.text ?? ''), size: Number(o.font || 32), color: String(o.color || '#e6edf3'), align: o.align === 1 ? 'center' : o.align === 2 ? 'right' : 'left' });
      return l;
    }
    case 'image': {
      const l = set(makeLayer('image'));
      Object.assign(l.props, { asset: ex.assets[o.asset] ? o.asset : '', fit: o.stretch ? 'fill' : 'contain' });
      return l;
    }
    case 'video': {
      const l = set(makeLayer('video'));
      Object.assign(l.props, { asset: ex.assets[o.asset] ? o.asset : '', loop: true, autoplay: true });
      return l;
    }
    case 'button': {
      const l = set(makeLayer('button'));
      Object.assign(l.props, { label: String(o.text ?? 'Button'), size: Number(o.font || 24), background: String(o.color || '#238636'), color: '#0d1117' });
      return l;
    }
    case 'panel': {
      const l = set(makeLayer('shape'));
      Object.assign(l.props, { shape: 'rect', fill: String(o.color || '#161b22'), radius: Number(o.radius || 0), stroke: o.border ? String(o.border) : '' });
      return l;
    }
    case 'slider': {
      const l = set(makeLayer('slider'));
      Object.assign(l.props, { var: String(o.bind || o.channel || 'level'), min: Number(o.min ?? 0), max: Number(o.max ?? 100), step: Number(o.step ?? 1) });
      return l;
    }
    case 'gauge': {
      const l = set(makeLayer('gauge'));
      Object.assign(l.props, { source: 'var', var: String(o.bind || ''), min: Number(o.min ?? 0), max: Number(o.max ?? 100), color: String(o.color || '#58a6ff') });
      return l;
    }
    case 'plot': {
      const l = set(makeLayer('chart'));
      Object.assign(l.props, { source: 'channel', channel: String(o.channel || ''), max: Number(o.max ?? 100), color: String(o.color || '#3fb950') });
      return l;
    }
    case 'particles': {
      const l = set(makeLayer('particles'));
      l.props.color = String(o.color || '#58a6ff');
      return l;
    }
    case 'orbit': return set(makeLayer('solar'));
    case 'contest': return set(makeLayer('audience'));
    case 'drawing': {
      if (o.readonly) {
        const l = set(makeLayer('gallery'));
        Object.assign(l.props, { var: String(o.bind || 'drawings'), layout: 'grid' });
        return l;
      }
      const l = set(makeLayer('drawing'));
      l.props.var = String(o.bind || 'drawings');
      return l;
    }
    case 'entry': {
      const l = set(makeLayer('input'));
      Object.assign(l.props, { var: String(o.bind || 'answer'), placeholder: String(o.text ?? '') });
      return l;
    }
    default:
      notes.push(`Object “${o.name || o.id}” of kind “${o.kind}” has no equivalent and was left out.`);
      return null;
  }
}

function convertQuestion(q: any): Slide | null {
  const opts: string[] = (q.options ?? []).map(String);
  const ans = Array.isArray(q.answer) ? q.answer.map(String) : q.answer != null ? [String(q.answer)] : [];
  const base = (type: Slide['type']) => {
    const s = makeSlide(type);
    s.title = String(q.prompt ?? '');
    s.seconds = Number(q.seconds ?? s.seconds);
    s.points = Number(q.points ?? s.points);
    if (q.explanation) s.explanation = String(q.explanation);
    return s;
  };
  switch (q.type) {
    case 'choice': { const s = base('choice'); s.options = opts.map((t) => ({ text: t, correct: ans.includes(t) })); return s; }
    case 'multiple': { const s = base('multi'); s.options = opts.map((t) => ({ text: t, correct: ans.includes(t) })); return s; }
    case 'order': { const s = base('order'); s.options = (ans.length ? ans : opts).map((t: string) => ({ text: t })); return s; }
    case 'text': { const s = base('type'); s.accepted = ans; return s; }
    case 'number': { const s = base('number'); s.answer = Number(q.answer ?? 0); s.tolerance = Number(q.tolerance ?? 0); return s; }
    case 'match': { const s = base('match'); s.pairs = (q.labels ?? []).map((l: string, i: number) => [String(l), ans[i] ?? '']); return s; }
    case 'category': {
      const s = base('categorise');
      s.groups = opts.map((g) => ({ name: g, items: (q.labels ?? []).filter((_: string, i: number) => ans[i] === g).map(String) }));
      return s;
    }
    case 'poll': { const s = base('poll'); s.options = opts.map((t) => ({ text: t })); s.points = 0; s.live = q.live_results !== false; return s; }
    case 'cloud': { const s = base('wordcloud'); s.points = 0; s.live = q.live_results !== false; return s; }
    case 'scale': {
      const s = base('scale');
      s.statements = [s.title];
      s.max = Number(q.scale_max ?? 5);
      s.labels = [String(q.low_label ?? ''), String(q.high_label ?? '')];
      s.points = 0;
      s.live = q.live_results !== false;
      return s;
    }
    case 'rank': { const s = base('ranking'); s.options = opts.map((t) => ({ text: t })); s.points = 0; s.live = q.live_results !== false; return s; }
    case 'open': { const s = base('ideas'); s.limit = Number(q.max_entries ?? 3); s.voting = true; s.points = 0; return s; }
    case 'qa': { const s = base('qa'); s.points = 0; if (q.notes) s.notes = String(q.notes); return s; }
    case 'spinner': { const s = base('spinner'); s.entries = (q.entries ?? []).map(String); s.removeWinner = !!q.remove_winner; s.points = 0; return s; }
    case 'slide': {
      const s = base('content');
      s.body = String(q.body ?? '');
      s.layout = q.layout === 'big' || q.layout === 'statement' ? 'statement' : 'title';
      if (q.notes) s.notes = String(q.notes);
      s.points = 0;
      return s;
    }
    default: { const s = base('content'); s.body = opts.join(' · '); return s; }
  }
}
