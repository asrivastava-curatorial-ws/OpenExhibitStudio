// Augmented reality in an exhibit: the 'ar' scene layer shows a camera (a kiosk's webcam looking at a table of cards
// or at a panel) with the experience's content on every picture it recognises — a "magic window" with no phone.

import * as THREE from 'three';
import type { ArExperience } from '../../shared/model';
import { CanvasLayer, type Frame, type PointerEv } from '../layers/base';
import { drawText } from '../text';
import { holoRenderer } from '../holo/holo';
import { ArClient } from './client';
import { ArView } from './view';

export class ArLayer extends CanvasLayer {
  protected animated = true;
  private client: ArClient | null = null;
  private view: ArView | null = null;
  private expSig = '';
  private cam: { device: string; video: HTMLVideoElement; tex: THREE.VideoTexture } | null = null;
  private status = 'Preparing…';
  private media: typeof import('../layers/media') | null = null;

  constructor(...a: ConstructorParameters<typeof CanvasLayer>) {
    super(...a);
    this.interactive = true;
    void import('../layers/media').then((m) => (this.media = m));
  }

  private exp(): ArExperience | undefined {
    return this.host.exhibit()?.arExperiences?.find((x) => x.id === this.layer.props.ar);
  }

  private setup(exp: ArExperience) {
    const sig = JSON.stringify(exp);
    if (sig === this.expSig) return;
    this.expSig = sig;
    this.view?.dispose();
    this.client ??= new ArClient();
    this.client.options({ maxTrack: exp.maxTrack, fov: exp.fov, smoothing: exp.smoothing });
    const url = (id: string) => (this.host.assets.asset(id) ? this.host.assets.url(id) : null);
    const view = new ArView({ url, kind: (id) => this.host.assets.asset(id)?.kind, name: (id) => this.host.assets.asset(id)?.name ?? id });
    view.soundOk = true;
    this.view = view;
    this.status = 'Preparing…';
    void this.client.setTargets(exp.targets.map((t) => ({ id: t.id, url: url(t.image) ?? '' }))).then((infos) => {
      if (this.view !== view) return;
      view.setExperience(exp, Object.fromEntries(infos.map((t) => [t.id, t.h / t.w])));
      this.status = '';
    });
  }

  private camera(device: string): HTMLVideoElement | null {
    if (!this.media) return null;
    if (this.cam?.device !== device) {
      if (this.cam) {
        this.cam.tex.dispose();
        this.media.closeCamera(this.cam.device);
      }
      const s = this.media.openCamera(device);
      const tex = new THREE.VideoTexture(s.video);
      tex.colorSpace = THREE.NoColorSpace;
      this.cam = { device, video: s.video, tex };
      this.view?.setBackground(tex);
    }
    return this.cam.video;
  }

  draw(ctx: CanvasRenderingContext2D, w: number, h: number, f: Frame) {
    const exp = this.exp();
    ctx.fillStyle = '#0d1117';
    ctx.fillRect(0, 0, w, h);
    if (!exp) {
      drawText(ctx, 'Augmented reality\n(choose an experience in the layer settings)', 0, 0, w, h, { font: 'JetBrains Mono', size: Math.min(32, h / 8), weight: '600', color: '#8b949e', align: 'center', valign: 'middle', lineHeight: 1.4 });
      return;
    }
    this.setup(exp);
    const video = f.editing ? null : this.camera(this.layer.props.camera ?? '');
    const view = this.view!;
    if (this.cam) view.setBackground(this.cam.tex);
    if (video?.videoWidth && this.client) this.client.frame(video, video.videoWidth, video.videoHeight);
    const r = holoRenderer();
    const rw = Math.max(1, Math.round(w)), rh = Math.max(1, Math.round(h));
    const size = r.getSize(new THREE.Vector2());
    if (size.x !== rw || size.y !== rh) r.setSize(rw, rh, false);
    r.setRenderTarget(null);
    view.update(this.client?.found ?? [], this.client?.frameW ?? 480, this.client?.frameH ?? 360, rw, rh, exp.fov, !!this.layer.props.mirror, f.dt);
    view.render(r, !!video);
    ctx.drawImage(r.domElement, 0, 0, w, h);
    const msg = this.status || (f.editing ? 'Camera picture when the exhibit runs' : !video?.videoWidth ? 'Waiting for the camera…' : this.client?.found.length ? '' : this.layer.props.hint ? (this.layer.props.hintText || 'Show a picture to the camera') : '');
    if (msg) drawText(ctx, msg, 0, h * 0.82, w, h * 0.12, { font: 'Noto Sans', size: Math.min(40, h / 14), weight: '600', color: '#f0f6fc', align: 'center', valign: 'middle', lineHeight: 1.2, background: '#0d1117aa', padding: 12 });
  }

  pointer(e: PointerEv) {
    if (e.type === 'up') this.view?.tap(e.x, e.y, this.w, this.h);
  }

  dispose() {
    this.client?.dispose();
    this.view?.dispose();
    if (this.cam && this.media) {
      this.cam.tex.dispose();
      this.media.closeCamera(this.cam.device);
    }
    super.dispose();
  }
}
