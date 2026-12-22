// Layer views: one per layer of a scene. Each owns a three.js object positioned in scene pixels
// (origin top-left, y down) and updates itself every frame from the session state.

import * as THREE from 'three';
import type { Exhibit, Layer, Scene } from '../../shared/model';
import type { SessionState } from '../../shared/api';
import type { Assets } from '../assets';

export interface Frame {
  /** Show clock (ms), shared by every output and computer. */
  t: number;
  /** Seconds since the previous frame. */
  dt: number;
  state: SessionState;
  vars: Record<string, any>;
  lang: string;
  channels: Record<string, number>;
  screen: string;
  scene: Scene;
  /** Show clock when the scene opened on this screen. */
  since: number;
  /** Built-in placeholders such as {audience.url}. */
  extra: Record<string, string>;
  /** Studio's canvas: draw statically, no visitor interaction. */
  editing: boolean;
}

export interface PointerEv {
  type: 'down' | 'move' | 'up' | 'cancel';
  /** Layer-local pixels. */
  x: number;
  y: number;
  id: number;
}

/** What layers may ask of the engine. */
export interface Host {
  assets: Assets;
  exhibit(): Exhibit | null;
  renderer: THREE.WebGLRenderer;
  emit(kind: string, source: string, value?: unknown): void;
  /** Whether this window plays the sound of `screen`. */
  audible(screen: string): boolean;
  audience(): any;
  booth(): any;
  timelinePos(id: string, t: number): { pos: number; playing: boolean } | null;
  upload(blob: Blob, type: string): Promise<string>;
  keyboard(open: boolean, layer?: TextTarget): void;
  overlay(layer: Layer, el: HTMLElement | null): void;
  cameraFor(layerId: string, wanted: string): string;
  plugin(id: string): Promise<any>;
  /** Live pictures: mixer compositions, node networks, scenes, clip previews (engine/live). */
  liveSource?(src: unknown): { tex: THREE.Texture; flip: boolean; w: number; h: number } | null;
  /** A composition's view (to say whether this window plays its sound). */
  liveComposition?(id: string): { audible: boolean } | null;
  /** Runs exhibit actions (scripts in animations set variables, change scenes …). */
  act?(actions: unknown[]): void;
  /** Whether scripts on this page talk to the exhibit: one page does, so nothing happens twice. */
  primary?(): boolean;
  /** Pictures and text of running show-control cues on a screen (drawn over its scene). */
  cueOverlays?(screen: string, t: number): Layer[];
  /** Media cues of show timelines on a screen (its stage), drawn over its scene. */
  stageLayers?(screen: string, t: number): Layer[];
}

export interface TextTarget {
  value: string;
  maxLength: number;
  /** Visitors spell in Roman letters and get this script ('deva', 'knda'…; see shared/translit). */
  script?: string;
  submit(value: string): void;
  cancel(): void;
}

/** Bumped whenever web fonts finish loading, so text drawn with a fallback font is redrawn. */
export let fontEpoch = 0;
if (typeof document !== 'undefined' && document.fonts) {
  document.fonts.addEventListener('loadingdone', () => fontEpoch++);
  const preload: [string, string][] = [
    ['400 32px "Noto Sans"', 'Aa'], ['700 32px "Noto Sans"', 'Aa'], ['400 32px "JetBrains Mono"', 'Aa'], ['400 32px "Noto Sans"', 'ಕನ್ನಡ'],
    ['400 32px "Noto Sans"', 'हिन्दी'], ['400 32px "Noto Sans"', 'বাংলা'], ['400 32px "Noto Sans"', 'தமிழ்'], ['400 32px "Noto Sans"', 'తెలుగు'],
  ];
  for (const [spec, sample] of preload) document.fonts.load(spec, sample).then(() => fontEpoch++).catch(() => {});
}

let sharedPlane: THREE.PlaneGeometry | null = null;
export function plane(): THREE.PlaneGeometry {
  return (sharedPlane ??= new THREE.PlaneGeometry(1, 1));
}

export abstract class LayerView {
  object: THREE.Object3D;
  mesh: THREE.Mesh;
  material: THREE.MeshBasicMaterial | THREE.ShaderMaterial;
  /** Flip vertically (render-target textures are bottom-up). */
  protected flipY = false;
  protected scaleFit: [number, number] = [1, 1];
  interactive = false;
  /** Current size in scene pixels (after animation). */
  w = 1;
  h = 1;

  constructor(public layer: Layer, public host: Host, material?: THREE.MeshBasicMaterial | THREE.ShaderMaterial) {
    this.material = material ?? new THREE.MeshBasicMaterial({ transparent: true, side: THREE.DoubleSide, depthTest: false, depthWrite: false, toneMapped: false });
    this.mesh = new THREE.Mesh(plane(), this.material);
    this.object = this.mesh;
    this.w = layer.w;
    this.h = layer.h;
  }

  /** Called when the layer's settings change in Studio. */
  setLayer(layer: Layer) {
    this.layer = layer;
  }

  place(x: number, y: number, w: number, h: number, rotation: number, opacity: number, visible: boolean, order: number) {
    this.w = Math.max(1, w);
    this.h = Math.max(1, h);
    this.object.position.set(x + w / 2, y + h / 2, 0);
    this.object.rotation.z = (rotation * Math.PI) / 180;
    this.mesh.scale.set(w * this.scaleFit[0], h * this.scaleFit[1] * (this.flipY ? -1 : 1), 1);
    this.object.visible = visible && opacity > 0.001;
    this.object.renderOrder = order;
    this.mesh.renderOrder = order;
    this.setOpacity(opacity);
  }

  protected setOpacity(o: number) {
    const m = this.material as any;
    if (m.uniforms?.opacity) m.uniforms.opacity.value = o;
    else m.opacity = o;
  }

  abstract update(f: Frame): void;
  pointer?(e: PointerEv, f: Frame): void;
  /** True when a press at (x, y) layer-local should be handled (transparent areas pass through). */
  hit(_x: number, _y: number): boolean {
    return true;
  }

  dispose() {
    this.material.dispose();
    const m = this.material as any;
    m.map?.dispose?.();
  }
}

/** A layer drawn with the 2D canvas API (text, buttons, gauges …), redrawn only when it changes. */
export abstract class CanvasLayer extends LayerView {
  canvas = document.createElement('canvas');
  ctx = this.canvas.getContext('2d')!;
  texture = new THREE.CanvasTexture(this.canvas);
  private sig = '';
  /** Redraw every frame (animations). */
  protected animated = false;
  /** Canvas pixels per scene pixel. */
  protected quality = 1;

  constructor(layer: Layer, host: Host) {
    super(layer, host);
    this.texture.flipY = false;
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.minFilter = THREE.LinearFilter;
    this.texture.generateMipmaps = false;
    (this.material as THREE.MeshBasicMaterial).map = this.texture;
  }

  /** Text that identifies what is drawn; a different signature triggers a redraw. */
  protected signature(f: Frame): string {
    return JSON.stringify(this.layer.props) + f.lang;
  }

  abstract draw(ctx: CanvasRenderingContext2D, w: number, h: number, f: Frame): void;

  update(f: Frame) {
    const cw = Math.min(4096, Math.max(1, Math.round(this.w * this.quality)));
    const ch = Math.min(4096, Math.max(1, Math.round(this.h * this.quality)));
    const sig = `${cw}x${ch}|${fontEpoch}|${this.signature(f)}`;
    if (!this.animated && sig === this.sig) return;
    this.sig = sig;
    if (this.canvas.width !== cw || this.canvas.height !== ch) {
      this.canvas.width = cw;
      this.canvas.height = ch;
      this.texture.dispose();
      this.texture = new THREE.CanvasTexture(this.canvas);
      this.texture.flipY = false;
      this.texture.colorSpace = THREE.SRGBColorSpace;
      this.texture.minFilter = THREE.LinearFilter;
      this.texture.generateMipmaps = false;
      (this.material as THREE.MeshBasicMaterial).map = this.texture;
      (this.material as THREE.MeshBasicMaterial).needsUpdate = true;
    }
    const ctx = this.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, cw, ch);
    ctx.setTransform(cw / this.w, 0, 0, ch / this.h, 0, 0);
    this.draw(ctx, this.w, this.h, f);
    this.texture.needsUpdate = true;
  }

  dispose() {
    this.texture.dispose();
    super.dispose();
  }
}

/** Reads a number from a variable or a sensor channel, as gauges and charts need. */
export function sourceValue(props: any, f: Frame): number {
  const v = props.source === 'channel' ? f.channels[props.channel] : Number(f.vars[props.var]);
  return Number.isFinite(v) ? v : 0;
}

export function clamp(x: number, a: number, b: number): number {
  return Math.min(Math.max(x, a), b);
}
