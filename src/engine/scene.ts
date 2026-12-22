// A scene: its layers as three.js objects in scene pixels, timeline animation, visibility
// overrides from rules, and hit-testing for touches.

import * as THREE from 'three';
import type { Ease, Exhibit, Layer, Scene, Timeline } from '../shared/model';
import { createLayerView, type Frame, type Host, type LayerView, type PointerEv } from './layers';

export function ease(e: Ease, t: number): number {
  switch (e) {
    case 'step': return t < 1 ? 0 : 1;
    case 'smooth': return t * t * (3 - 2 * t);
    case 'in': return t * t;
    case 'out': return 1 - (1 - t) * (1 - t);
    default: return t;
  }
}

/** Value of a keyframe track at time t (seconds). */
export function trackValue(keys: { at: number; value: number; ease: Ease }[], t: number): number | null {
  if (!keys.length) return null;
  const k = [...keys].sort((a, b) => a.at - b.at);
  if (t <= k[0].at) return k[0].value;
  for (let i = 0; i < k.length - 1; i++) {
    const a = k[i], b = k[i + 1];
    if (t <= b.at) {
      const span = b.at - a.at;
      const f = span > 0 ? (t - a.at) / span : 1;
      return a.value + (b.value - a.value) * ease(b.ease ?? 'linear', f);
    }
  }
  return k[k.length - 1].value;
}

export class SceneView {
  scene = new THREE.Scene();
  camera: THREE.OrthographicCamera;
  views = new Map<string, LayerView>();
  private order: string[] = [];
  private captured = new Map<number, LayerView>();
  private bg = new THREE.Color();

  constructor(public def: Scene, public host: Host) {
    this.camera = new THREE.OrthographicCamera(0, def.width, 0, def.height, -1000, 1000);
    this.camera.position.z = 10;
    this.sync(def);
  }

  /** Brings layer views in line with the scene definition (Studio edits arrive here). */
  sync(def: Scene) {
    this.def = def;
    this.camera.right = def.width;
    this.camera.bottom = def.height;
    this.camera.updateProjectionMatrix();
    const ids = new Set(def.layers.map((l) => l.id));
    for (const [id, v] of this.views) {
      if (!ids.has(id) || v.layer.type !== def.layers.find((l) => l.id === id)!.type) {
        this.scene.remove(v.object);
        v.dispose();
        this.views.delete(id);
      }
    }
    def.layers.forEach((l, i) => {
      let v = this.views.get(l.id);
      if (!v) {
        v = createLayerView(l, this.host);
        this.views.set(l.id, v);
        this.scene.add(v.object);
      } else v.setLayer(l);
      v.object.renderOrder = i;
    });
    this.order = def.layers.map((l) => l.id);
    this.bg.set(def.background || '#000000');
  }

  /** Effective rectangle of a layer at time t (timeline tracks animate it). */
  private animated(l: Layer, f: Frame, timelines: Timeline[]): { x: number; y: number; w: number; h: number; rotation: number; opacity: number } {
    const r = { x: l.x, y: l.y, w: l.w, h: l.h, rotation: l.rotation, opacity: l.opacity };
    for (const tl of timelines) {
      for (const tr of tl.tracks) {
        if (tr.layer !== l.id) continue;
        const pos = this.host.timelinePos(tl.id, f.t);
        if (!pos) continue;
        const v = trackValue(tr.keys, pos.pos);
        if (v === null) continue;
        if (tr.property === 'scale') {
          const cx = r.x + r.w / 2, cy = r.y + r.h / 2;
          r.w = l.w * v;
          r.h = l.h * v;
          r.x = cx - r.w / 2;
          r.y = cy - r.h / 2;
        } else (r as any)[tr.property] = v;
      }
    }
    return r;
  }

  update(f: Frame, doc: Exhibit | null) {
    const timelines = doc?.timelines ?? [];
    this.order.forEach((id, i) => {
      const v = this.views.get(id);
      if (!v) return;
      const l = v.layer;
      const r = this.animated(l, f, timelines);
      const override = f.state?.layers?.[id];
      const visible = override?.visible ?? l.visible;
      // In Studio, hidden layers stay faintly visible so they can still be selected.
      v.place(r.x, r.y, r.w, r.h, r.rotation, !visible && f.editing ? r.opacity * 0.25 : r.opacity, visible || f.editing, i);
      if (visible || f.editing || l.type === 'video' || l.type === 'audio') {
        try {
          v.update(f);
        } catch (e) {
          console.warn('layer', l.name, e);
        }
      }
    });
  }

  render(renderer: THREE.WebGLRenderer) {
    renderer.setClearColor(this.bg, 1);
    renderer.clear(true, true, false);
    renderer.render(this.scene, this.camera);
  }

  /** Draws over what the target already holds (show-control cue pictures over a screen). */
  renderOver(renderer: THREE.WebGLRenderer) {
    const ac = renderer.autoClear;
    renderer.autoClear = false;
    renderer.clearDepth();
    renderer.render(this.scene, this.camera);
    renderer.autoClear = ac;
  }

  /** Topmost interactive layer under scene point (x, y). */
  layerAt(x: number, y: number, f: Frame): LayerView | null {
    for (let i = this.order.length - 1; i >= 0; i--) {
      const v = this.views.get(this.order[i]);
      if (!v || !v.interactive || !v.object.visible) continue;
      const p = this.local(v, x, y);
      if (p[0] >= 0 && p[1] >= 0 && p[0] <= v.w && p[1] <= v.h && v.hit(p[0], p[1])) return v;
      void f;
    }
    return null;
  }

  /** Scene point → layer-local pixels (undoing rotation). */
  local(v: LayerView, x: number, y: number): [number, number] {
    const o = v.object.position;
    const a = -v.object.rotation.z;
    const dx = x - o.x, dy = y - o.y;
    const lx = dx * Math.cos(a) - dy * Math.sin(a), ly = dx * Math.sin(a) + dy * Math.cos(a);
    return [lx + v.w / 2, ly + v.h / 2];
  }

  /** Routes a pointer event: the layer pressed keeps receiving the same pointer until release. */
  pointer(type: PointerEv['type'], x: number, y: number, id: number, f: Frame): boolean {
    let v = this.captured.get(id) ?? null;
    if (type === 'down') {
      v = this.layerAt(x, y, f);
      if (v) this.captured.set(id, v);
    }
    if (!v) return false;
    const [lx, ly] = this.local(v, x, y);
    v.pointer?.({ type, x: lx, y: ly, id }, f);
    if (type === 'up' || type === 'cancel') this.captured.delete(id);
    return true;
  }

  dispose() {
    for (const v of this.views.values()) v.dispose();
    this.views.clear();
  }
}

