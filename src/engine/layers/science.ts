// Science layers: 3D models, globes, a solar system, particle fields and fractals.

import * as THREE from 'three';
import { CanvasLayer, LayerView, clamp, type Frame, type PointerEv, type Host } from './base';
import { drawText } from '../text';
import type { Layer } from '../../shared/model';

/** A layer that renders its own 3D scene into a texture. */
abstract class RenderedLayer extends LayerView {
  rt = new THREE.WebGLRenderTarget(2, 2, { type: THREE.HalfFloatType, samples: 4 });
  scene3 = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(35, 1, 0.01, 1000);
  protected yaw = 0;
  protected pitch = 0.15;
  private drag: [number, number] | null = null;
  protected lastInteract = -1e9;

  constructor(layer: Layer, host: Host) {
    super(layer, host);
    this.flipY = true;
    (this.material as THREE.MeshBasicMaterial).map = this.rt.texture;
  }

  protected renderScene(f: Frame) {
    const w = Math.min(2048, Math.max(2, Math.round(this.w))), h = Math.min(2048, Math.max(2, Math.round(this.h)));
    if (this.rt.width !== w || this.rt.height !== h) this.rt.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    const r = this.host.renderer;
    const prev = r.getRenderTarget();
    const bg = this.layer.props.background;
    this.scene3.background = bg ? new THREE.Color(bg) : null;
    r.setRenderTarget(this.rt);
    r.setClearColor(0x000000, 0);
    r.clear();
    r.render(this.scene3, this.camera);
    r.setRenderTarget(prev);
    void f;
  }

  pointer(e: PointerEv, f: Frame) {
    if (!this.layer.props.interactive) return;
    if (e.type === 'down') this.drag = [e.x, e.y];
    if (e.type === 'move' && this.drag) {
      this.yaw += ((e.x - this.drag[0]) / this.w) * Math.PI * 2;
      this.pitch = clamp(this.pitch + ((e.y - this.drag[1]) / this.h) * Math.PI, -1.3, 1.3);
      this.drag = [e.x, e.y];
      this.lastInteract = f.t;
    }
    if (e.type === 'up' || e.type === 'cancel') this.drag = null;
    if (e.type === 'up' && this.layer.actions?.length) this.host.emit('press', this.layer.id);
  }

  dispose() {
    this.rt.dispose();
    super.dispose();
  }
}

export class ModelLayer extends RenderedLayer {
  interactive = true;
  private assetId = '';
  private root: THREE.Object3D | null = null;
  private mixer: THREE.AnimationMixer | null = null;
  private clips: THREE.AnimationClip[] = [];
  private radius = 1;
  private envReady = false;

  constructor(layer: Layer, host: Host) {
    super(layer, host);
    this.scene3.add(new THREE.HemisphereLight(0xffffff, 0x404050, 1.2));
    const sun = new THREE.DirectionalLight(0xffffff, 2);
    sun.position.set(3, 5, 4);
    this.scene3.add(sun);
  }

  private async load(id: string) {
    const url = this.host.assets.url(id);
    const name = (this.host.assets.asset(id)?.name ?? url).toLowerCase();
    let obj: THREE.Object3D;
    if (name.endsWith('.obj')) {
      const { OBJLoader } = await import('three/examples/jsm/loaders/OBJLoader.js');
      obj = await new OBJLoader().loadAsync(url);
    } else if (name.endsWith('.stl')) {
      const { STLLoader } = await import('three/examples/jsm/loaders/STLLoader.js');
      const g = await new STLLoader().loadAsync(url);
      obj = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: 0xc9d1d9, roughness: 0.6, metalness: 0.1 }));
    } else if (name.endsWith('.ply')) {
      const { PLYLoader } = await import('three/examples/jsm/loaders/PLYLoader.js');
      const g = await new PLYLoader().loadAsync(url);
      g.computeVertexNormals();
      obj = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ vertexColors: g.hasAttribute('color'), color: 0xffffff, roughness: 0.7 }));
    } else {
      const { GLTFLoader } = await import('three/examples/jsm/loaders/GLTFLoader.js');
      const gltf = await new GLTFLoader().loadAsync(url);
      obj = gltf.scene;
      this.clips = gltf.animations;
    }
    if (this.assetId !== id) return;
    const box = new THREE.Box3().setFromObject(obj);
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    obj.position.sub(sphere.center);
    const holder = new THREE.Group();
    holder.add(obj);
    this.radius = sphere.radius || 1;
    if (this.root) this.scene3.remove(this.root);
    this.root = holder;
    this.scene3.add(holder);
    this.mixer = this.clips.length ? new THREE.AnimationMixer(obj) : null;
    this.playAnimation();
  }

  private playAnimation() {
    if (!this.mixer) return;
    this.mixer.stopAllAction();
    const want = this.layer.props.animation;
    const clip = this.clips.find((c) => c.name === want) ?? this.clips[0];
    if (clip) this.mixer.clipAction(clip).play();
  }

  update(f: Frame) {
    const p = this.layer.props;
    if (!this.envReady) {
      this.envReady = true;
      import('three/examples/jsm/environments/RoomEnvironment.js').then(({ RoomEnvironment }) => {
        const pm = new THREE.PMREMGenerator(this.host.renderer);
        this.scene3.environment = pm.fromScene(new RoomEnvironment(), 0.04).texture;
        pm.dispose();
      });
    }
    if (p.asset !== this.assetId) {
      this.assetId = p.asset;
      if (p.asset) this.load(p.asset).catch((e) => console.warn('model', e));
    }
    if (!f.editing && f.t - this.lastInteract > 4000) this.yaw += ((p.autoRotate || 0) * Math.PI / 180) * f.dt;
    if (this.root) this.root.rotation.set(this.pitch, this.yaw, 0, 'YXZ');
    this.mixer?.update(f.editing ? 0 : f.dt);
    const d = this.radius / Math.sin((this.camera.fov * Math.PI) / 360) * 1.05;
    this.camera.position.set(0, 0, d);
    this.camera.near = d / 100;
    this.camera.far = d * 10;
    this.camera.lookAt(0, 0, 0);
    this.host.renderer.toneMappingExposure = p.exposure ?? 1;
    this.renderScene(f);
  }
}

export class GlobeLayer extends RenderedLayer {
  interactive = true;
  private sphere: THREE.Mesh;
  private glow: THREE.Mesh;
  private assetId = '\u0000';
  private material3 = new THREE.MeshStandardMaterial({ roughness: 0.9, metalness: 0 });

  constructor(layer: Layer, host: Host) {
    super(layer, host);
    this.sphere = new THREE.Mesh(new THREE.SphereGeometry(1, 128, 64), this.material3);
    this.scene3.add(this.sphere);
    this.glow = new THREE.Mesh(new THREE.SphereGeometry(1.06, 64, 32), new THREE.ShaderMaterial({
      transparent: true, side: THREE.BackSide, depthWrite: false, blending: THREE.AdditiveBlending,
      uniforms: { glowColor: { value: new THREE.Color('#58a6ff') } },
      vertexShader: 'varying vec3 vN; varying vec3 vV; void main(){ vN = normalize(normalMatrix * normal); vec4 mv = modelViewMatrix * vec4(position,1.0); vV = normalize(-mv.xyz); gl_Position = projectionMatrix * mv; }',
      fragmentShader: 'uniform vec3 glowColor; varying vec3 vN; varying vec3 vV; void main(){ float i = pow(0.75 - dot(vN, vV), 3.0); gl_FragColor = vec4(glowColor, clamp(i, 0.0, 1.0)); }',
    }));
    this.scene3.add(this.glow);
    this.scene3.add(new THREE.AmbientLight(0xffffff, 0.35));
    const sun = new THREE.DirectionalLight(0xffffff, 2.4);
    sun.position.set(-4, 2, 5);
    this.scene3.add(sun);
    this.camera.position.set(0, 0, 4.2);
    this.camera.lookAt(0, 0, 0);
  }

  private gridTexture(): THREE.Texture {
    const c = document.createElement('canvas');
    c.width = 2048;
    c.height = 1024;
    const g = c.getContext('2d')!;
    const grad = g.createLinearGradient(0, 0, 0, 1024);
    grad.addColorStop(0, '#0b3d63');
    grad.addColorStop(0.5, '#1b6fa8');
    grad.addColorStop(1, '#0b3d63');
    g.fillStyle = grad;
    g.fillRect(0, 0, 2048, 1024);
    g.strokeStyle = '#9fd3ff66';
    g.lineWidth = 2;
    for (let lon = 0; lon <= 360; lon += 15) { g.beginPath(); g.moveTo((lon / 360) * 2048, 0); g.lineTo((lon / 360) * 2048, 1024); g.stroke(); }
    for (let lat = -75; lat <= 75; lat += 15) { const y = ((90 - lat) / 180) * 1024; g.beginPath(); g.moveTo(0, y); g.lineTo(2048, y); g.stroke(); }
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  }

  update(f: Frame) {
    const p = this.layer.props;
    if (p.asset !== this.assetId) {
      this.assetId = p.asset;
      if (p.asset) this.host.assets.texture(p.asset).then((tex) => {
        const t = tex.clone();
        t.flipY = true;
        t.needsUpdate = true;
        this.material3.map = t;
        this.material3.needsUpdate = true;
      }).catch(() => {});
      else {
        this.material3.map = this.gridTexture();
        this.material3.needsUpdate = true;
      }
    }
    (this.glow.material as THREE.ShaderMaterial).uniforms.glowColor.value.set(p.atmosphere || '#58a6ff');
    this.glow.visible = !!p.atmosphere;
    const fromVar = p.var ? Number(f.vars[p.var]) : NaN;
    if (Number.isFinite(fromVar)) this.yaw = (-fromVar * Math.PI) / 180;
    else if (!f.editing && f.t - this.lastInteract > 3000) this.yaw += ((p.spin || 0) * Math.PI / 180) * f.dt;
    this.sphere.rotation.set(0, this.yaw, 0);
    const tilt = ((p.tilt || 0) * Math.PI) / 180;
    this.scene3.rotation.set(this.pitch * 0.5, 0, -tilt);
    this.renderScene(f);
  }
}

const PLANETS: [string, number, number, string, number][] = [
  // name, orbital period (days), orbit (AU), colour, size
  ['Mercury', 87.97, 0.39, '#b5a7a7', 3],
  ['Venus', 224.7, 0.72, '#e8c27a', 5],
  ['Earth', 365.26, 1.0, '#4f9de8', 5.2],
  ['Mars', 686.98, 1.52, '#d1603d', 4],
  ['Jupiter', 4332.6, 5.2, '#d9b38c', 11],
  ['Saturn', 10759, 9.58, '#e3cf9a', 9.5],
  ['Uranus', 30687, 19.2, '#9fe3e8', 7],
  ['Neptune', 60190, 30.05, '#4b70dd', 7],
];

export class SolarLayer extends CanvasLayer {
  protected animated = true;
  private days = 0;
  draw(ctx: CanvasRenderingContext2D, w: number, h: number, f: Frame) {
    const p = this.layer.props;
    const speedVar = p.speedVar ? Number(f.vars[p.speedVar]) : NaN;
    const speed = Number.isFinite(speedVar) ? speedVar : p.daysPerSecond ?? 20;
    if (!f.editing) this.days += speed * f.dt;
    const list = p.outer === false ? PLANETS.slice(0, 4) : PLANETS;
    const maxAu = list[list.length - 1][2];
    const R = Math.min(w, h) * 0.46;
    const cx = w / 2, cy = h / 2;
    const highlight = String(f.vars[p.highlightVar] ?? '').toLowerCase();
    const sc = Math.min(w, h) / 700;
    // Sun
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, 26 * sc);
    g.addColorStop(0, '#fff7c2');
    g.addColorStop(1, '#f0883e');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(cx, cy, 22 * sc, 0, Math.PI * 2);
    ctx.fill();
    for (const [name, period, au, color, size] of list) {
      const r = 40 * sc + (R - 40 * sc) * Math.sqrt(au / maxAu);
      ctx.strokeStyle = name.toLowerCase() === highlight ? '#58a6ff' : '#30363d';
      ctx.lineWidth = name.toLowerCase() === highlight ? 2.5 : 1;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.stroke();
      const a = (this.days / period) * Math.PI * 2;
      const x = cx + Math.cos(a) * r, y = cy - Math.sin(a) * r;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(x, y, size * sc * (name.toLowerCase() === highlight ? 1.6 : 1), 0, Math.PI * 2);
      ctx.fill();
      if (name === 'Saturn') {
        ctx.strokeStyle = '#e3cf9a';
        ctx.lineWidth = 1.5 * sc;
        ctx.beginPath();
        ctx.ellipse(x, y, size * 1.8 * sc, size * 0.6 * sc, -0.4, 0, Math.PI * 2);
        ctx.stroke();
      }
      if (p.labels) drawText(ctx, name, x + 8 * sc, y - 22 * sc, 160 * sc, 20 * sc, { font: 'Noto Sans', size: 13 * sc, weight: name.toLowerCase() === highlight ? '700' : '400', color: '#c9d1d9', align: 'left', valign: 'top', lineHeight: 1 });
    }
    const years = this.days / 365.26;
    drawText(ctx, `${years.toFixed(1)} Earth years`, 12, h - 34 * sc, w - 24, 30 * sc, { font: 'JetBrains Mono', size: 14 * sc, weight: '400', color: '#8b949e', align: 'right', valign: 'bottom', lineHeight: 1 });
  }
}

export class ParticlesLayer extends LayerView {
  interactive = true;
  private points: THREE.Points;
  private pos = new Float32Array(0);
  private vel = new Float32Array(0);
  private touch: [number, number] | null = null;
  private lastBurst: unknown = undefined;
  private group = new THREE.Group();

  constructor(layer: Layer, host: Host) {
    super(layer, host, new THREE.ShaderMaterial({
      transparent: true, depthTest: false, depthWrite: false, blending: THREE.AdditiveBlending,
      uniforms: { size: { value: 3 }, c1: { value: new THREE.Color() }, c2: { value: new THREE.Color() }, opacity: { value: 1 } },
      vertexShader: 'attribute float shade; varying float vShade; uniform float size; void main(){ vShade = shade; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); gl_PointSize = size; }',
      fragmentShader: 'uniform vec3 c1; uniform vec3 c2; uniform float opacity; varying float vShade; void main(){ vec2 d = gl_PointCoord - 0.5; float a = smoothstep(0.5, 0.15, length(d)); gl_FragColor = vec4(mix(c1, c2, vShade), a * opacity); }',
    }));
    this.points = new THREE.Points(new THREE.BufferGeometry(), this.material);
    this.group.add(this.points);
    this.object = this.group;
  }

  place(x: number, y: number, w: number, h: number, rotation: number, opacity: number, visible: boolean, order: number) {
    this.w = Math.max(1, w);
    this.h = Math.max(1, h);
    this.group.position.set(x, y, 0);
    this.group.rotation.z = (rotation * Math.PI) / 180;
    this.group.visible = visible && opacity > 0.001;
    this.points.renderOrder = order;
    this.setOpacity(opacity);
  }

  private reset(n: number) {
    this.pos = new Float32Array(n * 3);
    this.vel = new Float32Array(n * 2);
    const shade = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      this.pos[i * 3] = Math.random() * this.w;
      this.pos[i * 3 + 1] = Math.random() * this.h;
      shade[i] = Math.random();
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    g.setAttribute('shade', new THREE.BufferAttribute(shade, 1));
    this.points.geometry.dispose();
    this.points.geometry = g;
  }

  update(f: Frame) {
    const p = this.layer.props;
    const n = clamp(Math.round(p.count || 2000), 10, 100000);
    if (this.pos.length !== n * 3) this.reset(n);
    const u = (this.material as THREE.ShaderMaterial).uniforms;
    u.size.value = p.size || 3;
    u.c1.value.set(p.color || '#58a6ff');
    u.c2.value.set(p.color2 || p.color || '#d2a8ff');
    if (f.editing) return;
    const dt = Math.min(f.dt, 0.05);
    let target: [number, number] | null = null;
    if (p.xVar && Number.isFinite(Number(f.vars[p.xVar]))) target = [Number(f.vars[p.xVar]) * this.w, Number(f.vars[p.yVar] ?? 0.5) * this.h];
    if (p.touch && this.touch) target = this.touch;
    const burst = p.burstVar ? f.vars[p.burstVar] : undefined;
    const boom = burst !== undefined && this.lastBurst !== undefined && burst !== this.lastBurst;
    this.lastBurst = burst;
    const t = f.t / 1000;
    const cx = this.w / 2, cy = this.h / 2;
    for (let i = 0; i < n; i++) {
      const ix = i * 3, iv = i * 2;
      let x = this.pos[ix], y = this.pos[ix + 1];
      let vx = this.vel[iv], vy = this.vel[iv + 1];
      if (p.mode === 'attract' || target) {
        const [tx, ty] = target ?? [cx, cy];
        const dx = tx - x, dy = ty - y;
        const d = Math.hypot(dx, dy) + 30;
        vx += (dx / d) * 600 * dt;
        vy += (dy / d) * 600 * dt;
      } else if (p.mode === 'orbit') {
        const dx = x - cx, dy = y - cy;
        const d = Math.hypot(dx, dy) + 20;
        vx += (-dy / d) * 300 * dt - (dx / d) * 40 * dt;
        vy += (dx / d) * 300 * dt - (dy / d) * 40 * dt;
      } else {
        const a = Math.sin(x * 0.004 + t * 0.4) * 2 + Math.cos(y * 0.005 - t * 0.3) * 2;
        vx += Math.cos(a) * 120 * dt;
        vy += Math.sin(a) * 120 * dt;
      }
      if (boom) {
        const a = Math.random() * Math.PI * 2;
        vx += Math.cos(a) * 900;
        vy += Math.sin(a) * 900;
      }
      vx *= 0.96;
      vy *= 0.96;
      x += vx * dt;
      y += vy * dt;
      if (x < 0) x += this.w; else if (x > this.w) x -= this.w;
      if (y < 0) y += this.h; else if (y > this.h) y -= this.h;
      this.pos[ix] = x;
      this.pos[ix + 1] = y;
      this.vel[iv] = vx;
      this.vel[iv + 1] = vy;
    }
    (this.points.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
  }

  pointer(e: PointerEv) {
    this.touch = e.type === 'up' || e.type === 'cancel' ? null : [e.x, e.y];
  }
}

export class FractalLayer extends LayerView {
  constructor(layer: Layer, host: Host) {
    super(layer, host, new THREE.ShaderMaterial({
      transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide,
      uniforms: { center: { value: new THREE.Vector2(-0.6, 0) }, zoom: { value: 1 }, aspect: { value: 1.33 }, julia: { value: new THREE.Vector2(-0.8, 0.156) }, kind: { value: 0 }, shift: { value: 0 }, palette: { value: 0 }, opacity: { value: 1 } },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
      fragmentShader: `
        precision highp float;
        varying vec2 vUv; uniform vec2 center; uniform float zoom; uniform float aspect; uniform vec2 julia; uniform int kind; uniform float shift; uniform int palette; uniform float opacity;
        vec3 pal(float t){
          if (palette == 1) return vec3(1.0, 0.45, 0.05) * t * 1.6 + vec3(0.25, 0.0, 0.0) * (1.0 - t);
          if (palette == 2) return vec3(t);
          return 0.5 + 0.5 * cos(6.2831 * (vec3(0.0, 0.1, 0.2) + t + vec3(0.55, 0.6, 0.7)));
        }
        void main(){
          vec2 p = (vec2(vUv.x, 1.0 - vUv.y) - 0.5) * vec2(aspect, 1.0) * 3.0 / zoom;
          vec2 z = kind == 0 ? vec2(0.0) : p + center;
          vec2 c = kind == 0 ? p + center : julia;
          float it = 0.0; const float MAX = 300.0;
          for (float i = 0.0; i < MAX; i++) { z = vec2(z.x*z.x - z.y*z.y, 2.0*z.x*z.y) + c; if (dot(z,z) > 64.0) break; it++; }
          if (it >= MAX) { gl_FragColor = vec4(0.0, 0.0, 0.0, opacity); return; }
          float s = it - log2(log2(dot(z,z))) + 4.0;
          gl_FragColor = vec4(pal(fract(s / 40.0 + shift)), opacity);
        }`,
    }));
  }
  update(f: Frame) {
    const p = this.layer.props;
    const u = (this.material as THREE.ShaderMaterial).uniforms;
    const zv = p.zoomVar ? Number(f.vars[p.zoomVar]) : NaN;
    u.zoom.value = Math.max(0.01, Number.isFinite(zv) ? zv : p.zoom || 1);
    u.center.value.set(p.cx ?? -0.6, p.cy ?? 0);
    u.julia.value.set(p.juliaX ?? -0.8, p.juliaY ?? 0.156);
    u.kind.value = p.kind === 'julia' ? 1 : 0;
    u.aspect.value = this.w / this.h;
    u.palette.value = p.palette === 'fire' ? 1 : p.palette === 'mono' ? 2 : 0;
    if (p.animate && !f.editing) u.shift.value = (f.t / 20000) % 1;
  }
}
