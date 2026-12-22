// A screen renders its current scene (with transitions) into a texture that outputs sample.

import * as THREE from 'three';
import type { Exhibit, Scene, Screen } from '../shared/model';
import { SceneView } from './scene';
import { applyBlend } from './show/show';
import type { Frame, Host } from './layers';

const QUAD_VERT = 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';

const TRANSITION = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform sampler2D a;
uniform sampler2D b;
uniform float p;
uniform int kind;
vec4 A(vec2 uv) { return texture2D(a, uv); }
vec4 B(vec2 uv) { return texture2D(b, uv); }
void main() {
  vec2 uv = vUv;
  float q = p * p * (3.0 - 2.0 * p);
  if (kind == 1) { gl_FragColor = mix(A(uv), B(uv), q); return; }
  if (kind == 2) { gl_FragColor = uv.x < 1.0 - q ? A(uv + vec2(q, 0.0)) : B(uv - vec2(1.0 - q, 0.0)); return; }
  if (kind == 3) { gl_FragColor = uv.x > q ? A(uv - vec2(q, 0.0)) : B(uv + vec2(1.0 - q, 0.0)); return; }
  if (kind == 4) { gl_FragColor = uv.y > q ? A(uv - vec2(0.0, q)) : B(uv + vec2(0.0, 1.0 - q)); return; }
  if (kind == 5) { gl_FragColor = uv.y < 1.0 - q ? A(uv + vec2(0.0, q)) : B(uv - vec2(0.0, 1.0 - q)); return; }
  if (kind == 6) { vec2 c = (uv - 0.5) / mix(0.85, 1.0, q) + 0.5; vec4 nb = (c.x < 0.0 || c.x > 1.0 || c.y < 0.0 || c.y > 1.0) ? vec4(0.0) : B(c); gl_FragColor = mix(A(uv), nb, q); return; }
  if (kind == 7) {
    // Page turn: the fold moves right to left; the turning page's back is a shaded mirror.
    float fold = 1.0 - q * 1.15;
    float w = 0.12 * sin(3.14159 * q);
    if (uv.x > fold + w) { gl_FragColor = B(uv); return; }
    if (uv.x > fold) {
      float t = (uv.x - fold) / max(w, 1e-4);
      vec2 back = vec2(fold - (uv.x - fold), uv.y);
      gl_FragColor = vec4(A(clamp(back, 0.0, 1.0)).rgb * (0.55 + 0.35 * t), 1.0);
      return;
    }
    float shadow = smoothstep(0.0, 0.08, fold - uv.x);
    gl_FragColor = vec4(A(uv).rgb * mix(0.6, 1.0, shadow), 1.0);
    return;
  }
  gl_FragColor = B(uv);
}`;

const KINDS: Record<string, number> = { cut: 0, fade: 1, 'slide-left': 2, 'slide-right': 3, 'slide-up': 4, 'slide-down': 5, zoom: 6, 'page-turn': 7 };

export class ScreenView {
  rt: THREE.WebGLRenderTarget;
  private cur: SceneView | null = null;
  private prev: SceneView | null = null;
  /** Show-control cue pictures and text, over the scene. */
  private cues: SceneView | null = null;
  /** Media cues of show timelines (this screen is their stage), over the scene. */
  private show: SceneView | null = null;
  private trans: { kind: number; start: number; dur: number } | null = null;
  private rtA: THREE.WebGLRenderTarget | null = null;
  private rtB: THREE.WebGLRenderTarget | null = null;
  private quad: THREE.Mesh;
  private quadScene = new THREE.Scene();
  private quadCam = new THREE.Camera();
  private copyMat = new THREE.MeshBasicMaterial({ toneMapped: false });
  private transMat: THREE.ShaderMaterial;
  pattern: THREE.Texture | null = null;

  constructor(public def: Screen, private host: Host) {
    this.rt = this.makeTarget();
    this.transMat = new THREE.ShaderMaterial({ vertexShader: QUAD_VERT, fragmentShader: TRANSITION, uniforms: { a: { value: null }, b: { value: null }, p: { value: 0 }, kind: { value: 1 } }, depthTest: false, depthWrite: false });
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.transMat);
    this.quad.frustumCulled = false;
    this.quadScene.add(this.quad);
  }

  private makeTarget(): THREE.WebGLRenderTarget {
    const t = new THREE.WebGLRenderTarget(this.def.width, this.def.height, { type: THREE.HalfFloatType, samples: 4, depthBuffer: false });
    t.texture.wrapS = this.def.wrap ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
    return t;
  }

  setDef(def: Screen) {
    const resized = def.width !== this.def.width || def.height !== this.def.height || !!def.wrap !== !!this.def.wrap;
    this.def = def;
    if (resized) {
      this.rt.dispose();
      this.rt = this.makeTarget();
      this.rtA?.dispose();
      this.rtB?.dispose();
      this.rtA = this.rtB = null;
    }
  }

  get scene(): SceneView | null {
    return this.cur;
  }

  /** Renders the screen for show time f.t; `sceneDef` is the scene the session shows here. */
  render(renderer: THREE.WebGLRenderer, sceneDef: Scene | undefined, since: number, f: Omit<Frame, 'scene' | 'since' | 'screen'>, doc: Exhibit | null) {
    if (sceneDef && sceneDef.id !== this.cur?.def.id) {
      this.prev?.dispose();
      this.prev = this.cur;
      this.cur = new SceneView(sceneDef, this.host);
      const tr = sceneDef.transition;
      const kind = KINDS[tr?.type ?? 'cut'] ?? 0;
      this.trans = this.prev && kind > 0 && (tr?.duration ?? 0) > 0 ? { kind, start: Math.max(since, f.t - 50), dur: tr.duration * 1000 } : null;
      if (!this.trans) {
        this.prev?.dispose();
        this.prev = null;
      }
    } else if (sceneDef && this.cur && sceneDef !== this.cur.def) this.cur.sync(sceneDef);
    const prevTarget = renderer.getRenderTarget();
    if (this.pattern) {
      this.copyMat.map = this.pattern;
      this.quad.material = this.copyMat;
      renderer.setRenderTarget(this.rt);
      renderer.render(this.quadScene, this.quadCam);
      renderer.setRenderTarget(prevTarget);
      return;
    }
    if (!this.cur) {
      renderer.setRenderTarget(this.rt);
      renderer.setClearColor(0x000000, 1);
      renderer.clear();
      this.drawShow(renderer, f, doc);
      this.drawCues(renderer, f, doc);
      renderer.setRenderTarget(prevTarget);
      return;
    }
    const frame = (view: SceneView, s: number): Frame => ({ ...f, scene: view.def, since: s, screen: this.def.id });
    this.cur.update(frame(this.cur, since), doc);
    const p = this.trans ? (f.t - this.trans.start) / this.trans.dur : 1;
    if (this.trans && this.prev && p < 1) {
      this.prev.update(frame(this.prev, since), doc);
      this.rtA ??= this.makeTarget();
      this.rtB ??= this.makeTarget();
      this.draw(renderer, this.prev, this.rtA);
      this.draw(renderer, this.cur, this.rtB);
      this.transMat.uniforms.a.value = this.rtA.texture;
      this.transMat.uniforms.b.value = this.rtB.texture;
      this.transMat.uniforms.p.value = Math.max(0, p);
      this.transMat.uniforms.kind.value = this.trans.kind;
      this.quad.material = this.transMat;
      renderer.setRenderTarget(this.rt);
      renderer.render(this.quadScene, this.quadCam);
    } else {
      if (this.prev) {
        this.prev.dispose();
        this.prev = null;
        this.trans = null;
      }
      this.draw(renderer, this.cur, this.rt);
    }
    this.drawShow(renderer, f, doc);
    this.drawCues(renderer, f, doc);
    renderer.setRenderTarget(prevTarget);
  }

  /** Media cues of the show timelines on this stage. */
  private drawShow(renderer: THREE.WebGLRenderer, f: Omit<Frame, 'scene' | 'since' | 'screen'>, doc: Exhibit | null) {
    const layers = this.host.stageLayers?.(this.def.id, f.t) ?? [];
    if (!layers.length) {
      if (this.show) {
        this.show.dispose();
        this.show = null;
      }
      return;
    }
    const def = { id: `show:${this.def.id}`, name: 'Show', width: this.def.width, height: this.def.height, background: '#000000', transition: { type: 'cut', duration: 0 }, layers } as unknown as Scene;
    if (!this.show) this.show = new SceneView(def, this.host);
    else this.show.sync(def);
    this.show.update({ ...f, scene: def, since: 0, screen: this.def.id }, doc);
    for (const v of this.show.views.values()) applyBlend(v.material, v.layer.props.blend);
    renderer.setRenderTarget(this.rt);
    this.show.renderOver(renderer);
  }

  /** Running video, picture and text cues of this screen, over everything. */
  private drawCues(renderer: THREE.WebGLRenderer, f: Omit<Frame, 'scene' | 'since' | 'screen'>, doc: Exhibit | null) {
    const layers = f.editing ? [] : this.host.cueOverlays?.(this.def.id, f.t) ?? [];
    if (!layers.length) {
      if (this.cues) {
        this.cues.dispose();
        this.cues = null;
      }
      return;
    }
    const def = { id: `cues:${this.def.id}`, name: 'Cues', width: this.def.width, height: this.def.height, background: '#000000', transition: { type: 'cut', duration: 0 }, layers } as unknown as Scene;
    if (!this.cues) this.cues = new SceneView(def, this.host);
    else this.cues.sync(def);
    this.cues.update({ ...f, scene: def, since: 0, screen: this.def.id }, doc);
    renderer.setRenderTarget(this.rt);
    this.cues.renderOver(renderer);
  }

  /** Draws a scene into a target, letterboxed when its size differs from the screen. */
  private draw(renderer: THREE.WebGLRenderer, view: SceneView, target: THREE.WebGLRenderTarget) {
    renderer.setRenderTarget(target);
    const sw = this.def.width, sh = this.def.height;
    const s = Math.min(sw / view.def.width, sh / view.def.height);
    const w = Math.round(view.def.width * s), h = Math.round(view.def.height * s);
    if (w !== sw || h !== sh) {
      renderer.setClearColor(0x000000, 1);
      renderer.clear();
    }
    target.viewport.set((sw - w) / 2, (sh - h) / 2, w, h);
    target.scissor.set((sw - w) / 2, (sh - h) / 2, w, h);
    target.scissorTest = w !== sw || h !== sh;
    view.render(renderer);
    target.viewport.set(0, 0, sw, sh);
    target.scissor.set(0, 0, sw, sh);
    target.scissorTest = false;
  }

  dispose() {
    this.cur?.dispose();
    this.prev?.dispose();
    this.cues?.dispose();
    this.show?.dispose();
    this.rt.dispose();
    this.rtA?.dispose();
    this.rtB?.dispose();
  }
}
