// Layers that show live pictures inside scenes: a mixer composition or a node network's output.
// Being scene layers, they are mapped, warped and blended like everything else.

import * as THREE from 'three';
import { LayerView, type Frame } from './base';
import { fitUv } from '../assets';
import { streamIn, releaseStream, type StreamIn } from '../live/streams';

export abstract class LiveLayer extends LayerView {
  protected abstract source(f: Frame): unknown;
  update(f: Frame) {
    const frame = this.host.liveSource?.(this.source(f)) ?? null;
    const m = this.material as THREE.MeshBasicMaterial;
    if (!frame) {
      m.visible = false;
      return;
    }
    m.visible = true;
    if (m.map !== frame.tex) {
      m.map = frame.tex;
      m.needsUpdate = true;
    }
    // Render-target pictures are bottom-up; canvases and videos are top-down.
    this.flipY = !frame.flip;
    const fit = fitUv(this.layer.props.fit ?? 'contain', frame.w, frame.h, this.w, this.h);
    frame.tex.repeat.set(...fit.repeat);
    frame.tex.offset.set(...fit.offset);
    this.scaleFit = fit.scale;
  }
  dispose() {
    // The texture belongs to the live renderer.
    (this.material as THREE.MeshBasicMaterial).map = null;
    super.dispose();
  }
}

export class MixerLayer extends LiveLayer {
  protected source(f: Frame) {
    const id = this.layer.props.comp as string;
    const view = this.host.liveComposition?.(id);
    if (view) view.audible = !f.editing && this.host.audible(f.screen);
    return { comp: id };
  }
}

export class NodesLayer extends LiveLayer {
  protected source() {
    return { network: this.layer.props.network as string, op: (this.layer.props.op as string) || '' };
  }
}

/** Live video from another program or computer (OMT, NDI, Spout, Syphon, WebRTC, other outputs). */
export class StreamLayer extends LiveLayer {
  private s: StreamIn | null = null;
  private id = '';
  protected source() {
    const id = String(this.layer.props.stream || '');
    if (id !== this.id) {
      if (this.s) releaseStream(this.s);
      this.s = id ? streamIn(id) : null;
      this.id = id;
    }
    const s = this.s;
    return { frame: () => (s && s.frames ? { tex: s.tex, flip: true, w: s.w, h: s.h } : null) };
  }
  dispose() {
    if (this.s) releaseStream(this.s);
    this.s = null;
    super.dispose();
  }
}
