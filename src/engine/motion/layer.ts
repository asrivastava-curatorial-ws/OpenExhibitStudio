// Animatronics in exhibits: the 'motion' scene layer shows a rig's figure moving as the core plays it (the session
// state says which animation each rig plays and when it started on the show clock) — a figure on screen next to the
// real one, or instead of it.

import * as THREE from 'three';
import type { MotionRig } from '../../shared/model';
import { CanvasLayer, type Frame } from '../layers/base';
import { drawText } from '../text';
import { holoRenderer } from '../holo/holo';
import { clipValues } from './curve';
import { FigurePose, builtinFigure } from './figure';

export class MotionLayer extends CanvasLayer {
  protected animated = true;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(32, 1, 0.01, 50);
  private figure: FigurePose | null = null;
  private key = '';
  /** The pose when the last animation ended (the figure holds it, as the real one does). */
  private held: Record<string, number> | null = null;
  private turn = 0;

  constructor(...a: ConstructorParameters<typeof CanvasLayer>) {
    super(...a);
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x303040, 1.4));
    const sun = new THREE.DirectionalLight(0xffffff, 2.2);
    sun.position.set(1, 2, 2);
    this.scene.add(sun);
  }

  private rig(): MotionRig | undefined {
    return this.host.exhibit()?.motions?.find((r) => r.id === this.layer.props.rig);
  }

  private build(rig: MotionRig) {
    const key = `${rig.model?.builtin ?? ''}|${rig.model?.asset ?? ''}`;
    if (key === this.key) return;
    this.key = key;
    if (this.figure) this.scene.remove(this.figure.root);
    this.figure = null;
    const b = builtinFigure(rig);
    if (b) {
      this.scene.add(b);
      this.figure = new FigurePose(b);
      return;
    }
    const asset = rig.model?.asset;
    if (!asset) return;
    const url = this.host.assets.url(asset);
    const name = this.host.assets.asset(asset)?.name ?? url;
    import('../models').then(({ loadModel }) => loadModel(url, name)).then((obj) => {
      if (this.key !== key) return;
      const box = new THREE.Box3().setFromObject(obj);
      const size = box.getSize(new THREE.Vector3());
      const k = 0.5 / Math.max(1e-6, Math.max(size.x, size.y, size.z));
      obj.position.sub(new THREE.Vector3((box.min.x + box.max.x) / 2, box.min.y, (box.min.z + box.max.z) / 2));
      const holder = new THREE.Group();
      holder.add(obj);
      holder.scale.setScalar(k);
      this.scene.add(holder);
      this.figure = new FigurePose(obj);
    }).catch((e) => console.warn('motion figure', e));
  }

  draw(ctx: CanvasRenderingContext2D, w: number, h: number, f: Frame) {
    const rig = this.rig();
    if (!rig) {
      ctx.fillStyle = '#0d1117';
      ctx.fillRect(0, 0, w, h);
      drawText(ctx, 'Animatronic figure\n(choose one in the layer settings)', 0, 0, w, h, { font: 'JetBrains Mono', size: Math.min(32, h / 8), weight: '600', color: '#8b949e', align: 'center', valign: 'middle', lineHeight: 1.4 });
      return;
    }
    this.build(rig);
    const p = this.layer.props;
    const play = f.editing ? undefined : f.state.motion?.[rig.id];
    const clip = rig.clips.find((c) => c.id === play?.clip) ?? null;
    let values: Record<string, number>;
    if (clip && play) {
      const t = Math.max(0, (f.t - play.start) / 1000);
      values = clipValues(clip, rig.channels, clip.loop ? t % clip.duration : Math.min(t, clip.duration));
      this.held = values;
    } else {
      values = this.held ?? clipValues(null, rig.channels, 0);
    }
    this.figure?.apply(rig.channels, values);
    this.scene.background = new THREE.Color(p.background || '#0d1117');
    this.turn += ((p.spin || 0) * Math.PI / 180) * (f.editing ? 0 : f.dt);
    const a = ((p.angle || 0) * Math.PI) / 180 + this.turn, d = 1.15;
    this.camera.position.set(Math.sin(a) * d, 0.42, Math.cos(a) * d);
    this.camera.aspect = w / Math.max(1, h);
    this.camera.updateProjectionMatrix();
    this.camera.lookAt(0, 0.24, 0);
    const r = holoRenderer();
    const rw = Math.max(1, Math.round(w)), rh = Math.max(1, Math.round(h));
    const size = r.getSize(new THREE.Vector2());
    if (size.x !== rw || size.y !== rh) r.setSize(rw, rh, false);
    r.setRenderTarget(null);
    r.render(this.scene, this.camera);
    ctx.drawImage(r.domElement, 0, 0, w, h);
  }

  dispose() {
    this.scene.traverse((o) => {
      const m = o as THREE.Mesh;
      m.geometry?.dispose();
      const mats = Array.isArray(m.material) ? m.material : m.material ? [m.material] : [];
      for (const x of mats) x.dispose();
    });
    super.dispose();
  }
}
