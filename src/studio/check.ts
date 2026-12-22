// Checks an exhibit for problems before it is published: missing files, broken references,
// outputs without computers, unanswered quiz questions and the like.

import type { Action, Exhibit } from '../shared/model';
import { LAYER } from '../shared/defs';
import { screenOf } from '../shared/installation';
import { pluginHost } from '../engine/plugins';

export interface Problem {
  level: 'error' | 'warn' | 'info';
  text: string;
  where: string;
  /** Workspace to open to fix it. */
  go?: string;
  scene?: string;
  layer?: string;
}

export function checkExhibit(d: Exhibit): Problem[] {
  const out: Problem[] = [];
  const layers = new Map<string, { scene: string; name: string }>();
  for (const s of d.scenes) for (const l of s.layers) layers.set(l.id, { scene: s.id, name: `${l.name} (${s.name})` });
  const scenes = new Set(d.scenes.map((s) => s.id));
  const timelines = new Set(d.timelines.map((t) => t.id));
  const channels = new Set(d.devices.flatMap((x) => x.channels.map((c) => c.name)));
  const outChannels = new Set(d.devices.flatMap((x) => x.channels.filter((c) => c.direction === 'out').map((c) => c.name)));

  // Layers
  for (const s of d.scenes) {
    for (const l of s.layers) {
      const def = LAYER[l.type];
      if (!def) {
        out.push({ level: 'error', text: `Unknown layer type “${l.type}”`, where: `${l.name} · ${s.name}`, go: 'screens', scene: s.id, layer: l.id });
        continue;
      }
      for (const f of def.fields) {
        const v = l.props[f.key];
        if (f.kind === 'asset' && v && !d.assets[v]) out.push({ level: 'error', text: `${f.label}: the file is missing`, where: `${l.name} · ${s.name}`, go: 'screens', scene: s.id, layer: l.id });
        if (f.kind === 'timeline' && v && !timelines.has(v)) out.push({ level: 'warn', text: `${f.label}: timeline no longer exists`, where: `${l.name} · ${s.name}`, go: 'screens', scene: s.id, layer: l.id });
        if (f.kind === 'channel' && v && !channels.has(v)) out.push({ level: 'warn', text: `Channel “${v}” is not on any device`, where: `${l.name} · ${s.name}`, go: 'hardware', scene: s.id, layer: l.id });
      }
      if (['image', 'video', 'audio', 'model'].includes(l.type) && !l.props.asset) out.push({ level: 'warn', text: `${def.label} has no file`, where: `${l.name} · ${s.name}`, go: 'screens', scene: s.id, layer: l.id });
      if (l.x > s.width || l.y > s.height || l.x + l.w < 0 || l.y + l.h < 0) out.push({ level: 'info', text: 'Layer is outside the scene', where: `${l.name} · ${s.name}`, go: 'screens', scene: s.id, layer: l.id });
      for (const a of l.actions ?? []) actionProblems(a, `${l.name} · ${s.name} (when pressed)`, { scene: s.id, layer: l.id });
    }
  }

  // Rules and timelines
  for (const r of d.rules) {
    if (!r.enabled) continue;
    const where = r.name || 'Interaction';
    const w = r.when as any;
    if ((w.type === 'press' || w.type === 'change') && !layers.has(w.layer)) out.push({ level: 'error', text: 'Reacts to a layer that no longer exists', where, go: 'interactions' });
    if (w.type === 'enter' && !scenes.has(w.scene)) out.push({ level: 'error', text: 'Reacts to a scene that no longer exists', where, go: 'interactions' });
    if ((w.type === 'cue' || w.type === 'end') && !timelines.has(w.timeline)) out.push({ level: 'error', text: 'Reacts to a timeline that no longer exists', where, go: 'interactions' });
    if (w.type === 'input' && !channels.has(w.channel)) out.push({ level: 'warn', text: `Hardware channel “${w.channel}” is not on any device`, where, go: 'hardware' });
    if (w.type === 'event' && !w.name) out.push({ level: 'warn', text: 'Event name is empty', where, go: 'interactions' });
    if (!r.do.length) out.push({ level: 'info', text: 'Does nothing yet', where, go: 'interactions' });
    for (const a of r.do) actionProblems(a, where);
  }
  for (const t of d.timelines) for (const c of t.cues) for (const a of c.actions) actionProblems(a, `${t.name} at ${c.at}s`);
  for (const t of d.timelines) for (const tr of t.tracks) if (!layers.has(tr.layer)) out.push({ level: 'warn', text: 'A track animates a layer that no longer exists', where: t.name, go: 'timeline' });

  function actionProblems(a: Action, where: string, at: { scene?: string; layer?: string } = {}) {
    const x = a as any;
    if (x.type === 'goto' && !scenes.has(x.scene)) out.push({ level: 'error', text: 'Goes to a scene that no longer exists', where, go: at.scene ? 'screens' : 'interactions', ...at });
    if ((x.type === 'show' || x.type === 'hide' || x.type === 'media') && !layers.has(x.layer)) out.push({ level: 'error', text: `${x.type === 'media' ? 'Controls' : x.type === 'show' ? 'Shows' : 'Hides'} a layer that no longer exists`, where, ...at });
    if (['play', 'pause', 'stop', 'seek'].includes(x.type) && !timelines.has(x.timeline)) out.push({ level: 'error', text: 'Controls a timeline that no longer exists', where, ...at });
    if (x.type === 'sound' && !d.assets[x.asset]) out.push({ level: 'error', text: 'Plays a sound file that is missing', where, ...at });
    if (x.type === 'output' && !outChannels.has(x.channel)) out.push({ level: 'warn', text: `Output channel “${x.channel}” is not on any device`, where, go: 'hardware' });
    if (x.type === 'launch' && !d.plugins.some((p) => p.id === x.app)) out.push({ level: 'error', text: 'Starts an app that is not declared', where, go: 'publish' });
  }

  // Installation
  const inst = d.installation;
  const nodes = new Set(inst.nodes.map((n) => n.id));
  for (const o of inst.outputs) {
    if (!nodes.has(o.node)) out.push({ level: 'error', text: 'Output is not on any computer', where: o.name, go: 'installation' });
    if (o.source.type === 'screen' && !d.screens.some((s) => s.id === (o.source as any).screen)) out.push({ level: 'error', text: 'Output shows a screen that no longer exists', where: o.name, go: 'installation' });
    if (o.source.type === 'surface' && !inst.surfaces.some((s) => s.id === (o.source as any).surface)) out.push({ level: 'error', text: 'Projector lights a surface that no longer exists', where: o.name, go: 'installation' });
    if (o.source.type === 'app' && !d.plugins.some((x) => x.kind === 'app' && x.id === (o.source as any).app)) out.push({ level: 'error', text: 'Output shows an app that is not in Publish → Plug-ins and apps', where: o.name, go: 'installation' });
    if (o.display.index < 0 && !o.display.monitor) out.push({ level: 'info', text: 'Not assigned to a display: opens in a window', where: o.name, go: 'installation' });
  }
  for (const s of d.screens) {
    if (!inst.outputs.some((o) => screenOf(inst, o) === s.id)) out.push({ level: 'warn', text: 'No output shows this screen', where: s.name, go: 'installation' });
    if (!scenes.has(s.start)) out.push({ level: 'error', text: 'First scene is missing', where: s.name, go: 'installation' });
  }
  const seen = new Map<string, string>();
  for (const o of inst.outputs) {
    if (o.display.index < 0 && !o.display.monitor) continue;
    const key = `${o.node}:${o.display.monitor || o.display.index}:${JSON.stringify(o.display.region ?? [])}`;
    if (seen.has(key)) out.push({ level: 'warn', text: `Same display as ${seen.get(key)} (use regions to share a display)`, where: o.name, go: 'installation' });
    seen.set(key, o.name);
  }
  for (const s of inst.surfaces) if (s.shape === 'mesh' && (!s.mesh || !d.assets[s.mesh])) out.push({ level: 'error', text: 'Surface needs a 3D model file', where: s.name, go: 'installation' });

  // Devices
  const names = new Map<string, string>();
  for (const dev of d.devices) {
    if (!nodes.has(dev.node)) out.push({ level: 'warn', text: 'Device is not on any computer', where: dev.name, go: 'hardware' });
    for (const c of dev.channels) {
      if (names.has(c.name)) out.push({ level: 'error', text: `Channel “${c.name}” is also on ${names.get(c.name)}`, where: dev.name, go: 'hardware' });
      names.set(c.name, dev.name);
    }
  }

  // Live audience and booth
  for (const k of d.audience.decks) {
    k.slides.forEach((s, i) => {
      const where = `${k.title} · slide ${i + 1}`;
      if (['choice', 'multi', 'image-choice'].includes(s.type) && !(s.options ?? []).some((o) => o.correct)) out.push({ level: 'error', text: 'No right answer marked', where, go: 'audience' });
      if (s.type === 'type' && !(s.accepted ?? []).some((x) => x.trim())) out.push({ level: 'error', text: 'No accepted answers', where, go: 'audience' });
      if (s.type === 'pin' && !s.image) out.push({ level: 'error', text: 'Pin question needs a picture', where, go: 'audience' });
      if (!s.title.trim() && s.type !== 'content') out.push({ level: 'warn', text: 'Question text is empty', where, go: 'audience' });
      if (s.image && !d.assets[s.image]) out.push({ level: 'error', text: 'Picture is missing', where, go: 'audience' });
    });
  }
  if (d.booth.enabled) {
    if (!d.screens.some((s) => s.id === d.booth.screen)) out.push({ level: 'error', text: 'Booth screen is missing', where: 'Booth', go: 'booth' });
    for (const id of d.booth.backgrounds) if (!layers.has(id)) out.push({ level: 'warn', text: 'A booth background layer no longer exists', where: 'Booth', go: 'booth' });
    if (!d.scenes.some((s) => s.layers.some((l) => l.type === 'camera'))) out.push({ level: 'warn', text: 'No camera layer for the booth', where: 'Booth', go: 'booth' });
  }

  // Plug-ins
  for (const p of d.plugins) {
    if (p.kind === 'package') {
      const st = pluginHost.status().find((s) => s.id === p.manifest?.id);
      if (st?.status === 'error') out.push({ level: 'error', text: `Plug-in does not load: ${st.error}`, where: p.name, go: 'plugins' });
      continue;
    }
    if ((p.kind === 'layer' || p.kind === 'web') && (!p.asset || !d.assets[p.asset])) out.push({ level: 'error', text: 'Plug-in file is missing', where: p.name, go: 'publish' });
    if (p.kind === 'app' && !p.command) out.push({ level: 'error', text: 'App has no command', where: p.name, go: 'publish' });
  }
  return out;
}
