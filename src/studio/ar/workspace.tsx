// AR: pictures (panels, artworks, cards) that visitors' phones — or a kiosk's camera — recognise, with content on them:
// pictures, videos (keyed or with packed transparency), 3D models, text, buttons and sounds. Studio rates each picture
// as a target, places content on it in 3D, tests it with this computer's camera, and shares it (a page on this
// exhibit's network, a QR code, or a web site to put on any https server).

import { signal } from '@preact/signals';
import { useEffect, useRef, useState } from 'preact/hooks';
import * as THREE from 'three';
import type { ArExperience, ArItem, ArItemKind, ArTarget } from '../../shared/model';
import { newId } from '../../shared/model';
import { assetUrl, api, saveFile } from '../../shared/api';
import { Field, Num, Select, Check, Text, Range, Color, Section, Empty, Modal, toast, errorToast, confirmBox } from '../../ui/kit';
import { AssetPicker } from '../inspector';
import { doc, update, assetsOf } from '../state';
import { importDialog } from '../media-import';
import { ArView } from '../../engine/ar/view';
import { ArClient, loadImage, type TargetInfo } from '../../engine/ar/client';
import type { Found } from '../../engine/ar/tracker';
import { pageZip } from '../web-export';
import '../../styles/ar.css';

const expId = signal('');
const targetId = signal('');
const itemId = signal('');
const inspect = signal<'experience' | 'target' | 'item'>('experience');
const mode = signal<'edit' | 'camera'>('edit');
const showFeatures = signal(false);
/** Ratings and feature points of the targets (by target id). */
const infos = signal<Record<string, TargetInfo>>({});

const KINDS: [ArItemKind, string, string][] = [['image', 'Picture', '▣'], ['video', 'Video', '▶'], ['model', '3D model', '⬢'], ['text', 'Text', 'T'], ['button', 'Button', '◉'], ['audio', 'Sound', '♪']];

export function newExperience(name: string): ArExperience {
  return { id: newId('AR'), name, targets: [], title: name, intro: 'Point your camera at a picture with the AR sign.', maxTrack: 1, smoothing: 0.5, fov: 65 };
}

function current(): { exp: ArExperience | null; target: ArTarget | null; item: ArItem | null } {
  const list = doc.value?.arExperiences ?? [];
  const exp = list.find((e) => e.id === expId.value) ?? list[0] ?? null;
  const target = exp?.targets.find((t) => t.id === targetId.value) ?? exp?.targets[0] ?? null;
  const item = target?.items.find((i) => i.id === itemId.value) ?? null;
  return { exp, target, item };
}

function changeExp(fn: (e: ArExperience) => void, key = '') {
  const id = current().exp?.id;
  if (!id) return;
  update((d) => {
    const e = d.arExperiences?.find((x) => x.id === id);
    if (e) fn(e);
  }, key);
}

function changeTarget(fn: (t: ArTarget) => void, key = '') {
  const tid = current().target?.id;
  changeExp((e) => {
    const t = e.targets.find((x) => x.id === tid);
    if (t) fn(t);
  }, key);
}

function changeItem(fn: (i: ArItem) => void, key = '') {
  const iid = current().item?.id;
  changeTarget((t) => {
    const i = t.items.find((x) => x.id === iid);
    if (i) fn(i);
  }, key);
}

function addTarget(image: string) {
  const a = doc.value?.assets[image];
  const t: ArTarget = { id: newId('ART'), name: a?.name.replace(/\.[a-z0-9]+$/i, '') ?? 'Picture', image, items: [] };
  changeExp((e) => void e.targets.push(t));
  targetId.value = t.id;
  itemId.value = '';
  inspect.value = 'target';
}

function addItem(kind: ArItemKind) {
  const { target } = current();
  if (!target) return;
  const it: ArItem = {
    id: newId('ARI'), name: KINDS.find((k) => k[0] === kind)![1], kind, x: 0, y: 0, z: kind === 'model' ? 0 : 0.002 * (target.items.length + 1), w: kind === 'button' ? 0.4 : kind === 'text' ? 0.8 : 0.6,
    h: kind === 'button' ? 0.12 : kind === 'text' ? 0.16 : 0.34, rotation: 0, tilt: 0, opacity: 1, appear: 'fade',
    ...(kind === 'video' ? { loop: true, volume: 1, key: { mode: 'none', color: '#00ff00', tolerance: 0.12, softness: 0.08 } } : {}),
    ...(kind === 'text' ? { text: 'Text', color: '#ffffff', background: '#0d1117cc' } : {}),
    ...(kind === 'button' ? { text: 'More', color: '#ffffff', background: '#238636', does: 'link', link: 'https://' } : {}),
    ...(kind === 'audio' ? { loop: false, volume: 1 } : {}),
  } as ArItem;
  if (kind === 'button') it.y = -0.3;
  changeTarget((t) => void t.items.push(it));
  itemId.value = it.id;
  inspect.value = 'item';
}

/** What makes an item need building again (not where it is). */
function structure(exp: ArExperience): string {
  return JSON.stringify(exp.targets.map((t) => [t.id, t.image, t.items.map((i) => [i.id, i.kind, i.asset, i.text, i.color, i.background, i.key, i.loop, i.animation, i.kind === 'text' || i.kind === 'button' ? Math.round((i.w / Math.max(0.001, i.h)) * 10) : 0])]));
}

const identity: Found['pose'] = { r: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, 0] };

export function ArWorkspace() {
  const d = doc.value!;
  const { exp, target } = current();
  const [share, setShare] = useState(false);
  if (!exp) {
    return (
      <div class="ar-empty">
        <Empty>
          <p><b>Augmented reality</b>: visitors point a phone (or a kiosk’s camera) at a panel or an artwork and see videos, 3D models, text and buttons on it.</p>
          <button class="primary" onClick={() => {
            const e = newExperience('AR panels');
            update((x) => void (x.arExperiences ??= []).push(e));
            expId.value = e.id;
          }}>New AR experience</button>
        </Empty>
      </div>
    );
  }
  const list = d.arExperiences ?? [];
  return (
    <div class="ar-ws">
      <div class="ar-top">
        <Select value={exp.id} onChange={(v) => { expId.value = v; targetId.value = ''; itemId.value = ''; }} options={list.map((e) => [e.id, e.name] as [string, string])} />
        <button onClick={() => { const e = newExperience(`AR ${list.length + 1}`); update((x) => void x.arExperiences!.push(e)); expId.value = e.id; targetId.value = ''; }}>＋ Experience</button>
        <button onClick={() => (inspect.value = 'experience')}>Experience…</button>
        <span class="ar-sep" />
        <button class={mode.value === 'edit' ? 'on' : ''} onClick={() => (mode.value = 'edit')}>✎ Place content</button>
        <button class={mode.value === 'camera' ? 'on' : ''} title="Test with this computer's camera" onClick={() => (mode.value = 'camera')}>◉ Test with camera</button>
        <button class={showFeatures.value ? 'on' : ''} title="Where the picture is easy to recognise" onClick={() => (showFeatures.value = !showFeatures.value)}>⁘ Features</button>
        <span class="grow" />
        <button onClick={() => setShare(true)}>Share…</button>
        <button onClick={() => void exportSite(exp).catch(errorToast)}>Export web site…</button>
      </div>
      <div class="ar-main">
        <Targets exp={exp} />
        {mode.value === 'edit' ? <Editor exp={exp} target={target} /> : <CameraTest exp={exp} />}
        <Inspector />
      </div>
      {share && <ShareDialog exp={exp} onClose={() => setShare(false)} />}
    </div>
  );
}

function Stars(p: { n: number }) {
  return <span class="ar-stars" title={`${p.n} of 5: how well it can be recognised`}>{'★'.repeat(p.n)}<span>{'★'.repeat(5 - p.n)}</span></span>;
}

function Targets(p: { exp: ArExperience }) {
  const d = doc.value!;
  const { target, item } = current();
  const images = assetsOf('image');
  const [adding, setAdding] = useState(false);
  // Ratings and features of the pictures (in the tracker's thread).
  const sig = JSON.stringify(p.exp.targets.map((t) => [t.id, t.image]));
  useEffect(() => {
    const c = new ArClient();
    let alive = true;
    void c.setTargets(p.exp.targets.map((t) => ({ id: t.id, url: assetUrl(d.assets[t.image]) }))).then((list) => {
      if (alive) infos.value = Object.fromEntries(list.map((x) => [x.id, x]));
      c.dispose();
    });
    return () => {
      alive = false;
    };
  }, [sig]);
  return (
    <div class="ar-left">
      <div class="ar-head"><b>Pictures</b><button class="small" onClick={() => setAdding(!adding)}>＋ Picture</button></div>
      {adding && (
        <div class="ar-pick">
          <Select value={'' as any} onChange={(v) => { if (v) { addTarget(v); setAdding(false); } }} options={[['', images.length ? 'One from Media…' : 'No pictures yet'], ...images.map((a) => [a.id, a.name] as [string, string])] as any} />
          <button class="small" onClick={async () => { const added = await importDialog(false); const img = added.find((a) => a.kind === 'image'); if (img) addTarget(img.id); setAdding(false); }}>Add a file…</button>
        </div>
      )}
      {!p.exp.targets.length && <p class="small muted" style={{ padding: '8px' }}>Add the pictures visitors will point at: photos of the panels or artworks, as printed (flat, well lit, with detail all over).</p>}
      {p.exp.targets.map((t) => {
        const a = d.assets[t.image];
        const info = infos.value[t.id];
        return (
          <div key={t.id} class={`ar-target${t.id === target?.id ? ' on' : ''}`} onClick={() => { targetId.value = t.id; itemId.value = ''; inspect.value = 'target'; }}>
            {a && <img src={assetUrl(a)} loading="lazy" />}
            <div class="grow">
              <div class="ar-name">{t.name}</div>
              <div class="small muted">{info ? <Stars n={info.rating.stars} /> : '…'} · {t.items.length} items</div>
            </div>
          </div>
        );
      })}
      {target && (
        <>
          <div class="ar-head"><b>On “{target.name}”</b></div>
          <div class="ar-kinds">{KINDS.map(([k, label, icon]) => <button key={k} class="small" title={`Add ${label.toLowerCase()}`} onClick={() => addItem(k)}>{icon} {label}</button>)}</div>
          {target.items.map((i) => (
            <div key={i.id} class={`ar-item${i.id === item?.id ? ' on' : ''}`} onClick={() => { itemId.value = i.id; inspect.value = 'item'; }}>
              <span class="ar-icon">{KINDS.find((k) => k[0] === i.kind)?.[2]}</span><span class="grow">{i.name}</span>
            </div>
          ))}
        </>
      )}
    </div>
  );
}

/** The picture in 3D with its content: click to choose, drag to move on it (Shift: towards you), orbit around. */
function Editor(p: { exp: ArExperience; target: ArTarget | null }) {
  const host = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const state = useRef<{ renderer: THREE.WebGLRenderer; view: ArView; camera: THREE.PerspectiveCamera; controls: any; plane: THREE.Mesh; dots: THREE.Points | null; box: THREE.BoxHelper; sig: string; target: string } | null>(null);
  const d = doc.value!;
  useEffect(() => {
    const renderer = new THREE.WebGLRenderer({ canvas: canvas.current!, antialias: true, preserveDrawingBuffer: true });
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.setClearColor(0x10151c, 1);
    const camera = new THREE.PerspectiveCamera(38, 1, 0.01, 100);
    camera.position.set(0.35, 0.25, 1.7);
    const view = new ArView({ url: (id) => (doc.value?.assets[id] ? assetUrl(doc.value.assets[id]) : null), kind: (id) => doc.value?.assets[id]?.kind, name: (id) => doc.value?.assets[id]?.name ?? id });
    view.soundOk = false;
    const plane = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide }));
    plane.position.z = -0.0005;
    view.scene.add(plane);
    const grid = new THREE.GridHelper(4, 40, 0x30363d, 0x21262d);
    grid.rotation.x = Math.PI / 2;
    grid.position.z = -0.002;
    view.scene.add(grid);
    const box = new THREE.BoxHelper(new THREE.Object3D(), 0xf0883e);
    box.visible = false;
    view.scene.add(box);
    state.current = { renderer, view, camera, controls: null, plane, dots: null, box, sig: '', target: '' };
    (window as any).__arEditor = state.current;
    void import('three/examples/jsm/controls/OrbitControls.js').then(({ OrbitControls }) => {
      if (!state.current) return;
      const c = new OrbitControls(camera, renderer.domElement);
      c.target.set(0, 0, 0);
      c.enableDamping = true;
      state.current.controls = c;
    });
    let raf = 0, last = performance.now();
    const loop = () => {
      raf = requestAnimationFrame(loop);
      const s = state.current;
      if (!s || !host.current) return;
      const w = host.current.clientWidth, h = host.current.clientHeight;
      if (canvas.current!.width !== w || canvas.current!.height !== h) {
        renderer.setSize(w, h, false);
        camera.aspect = w / Math.max(1, h);
        camera.updateProjectionMatrix();
      }
      const now = performance.now();
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      s.controls?.update();
      const tid = s.target;
      s.view.update(tid ? [{ id: tid, H: [1, 0, 0, 0, 1, 0, 0, 0, 1], w: 1, h: 1, pose: identity, points: 0 }] : [], 480, 360, w, h, 60, false, dt);
      const sel = itemId.value && tid ? s.view.itemObject(tid, itemId.value) : null;
      s.box.visible = !!sel;
      if (sel) s.box.setFromObject(sel);
      s.view.renderWith(renderer, camera);
    };
    raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf);
      state.current?.controls?.dispose();
      view.dispose();
      renderer.dispose();
      state.current = null;
    };
  }, []);

  // The target picture, its aspect and content.
  const t = p.target;
  const info = t ? infos.value[t.id] : undefined;
  useEffect(() => {
    const s = state.current;
    if (!s) return;
    const only: ArExperience = { ...p.exp, targets: t ? [t] : [] };
    const sig = structure(only) + (info ? `${info.w}x${info.h}` : '');
    if (sig !== s.sig || s.target !== (t?.id ?? '')) {
      s.sig = sig;
      s.target = t?.id ?? '';
      const aspect = info ? info.h / info.w : 0.75;
      s.view.setExperience(only, t ? { [t.id]: aspect } : {});
      s.plane.scale.set(1, aspect, 1);
      const a = t ? d.assets[t.image] : undefined;
      const mat = s.plane.material as THREE.MeshBasicMaterial;
      if (a) void loadImage(assetUrl(a)).then((img) => {
        const tex = new THREE.Texture(img);
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.needsUpdate = true;
        mat.map?.dispose();
        mat.map = tex;
        mat.needsUpdate = true;
      }).catch(() => {});
    } else s.view.syncPlacement(only);
    // Feature dots.
    if (s.dots) {
      s.view.scene.remove(s.dots);
      s.dots.geometry.dispose();
      s.dots = null;
    }
    if (showFeatures.value && info) {
      const aspect = info.h / info.w;
      const pos = new Float32Array(info.points.length * 3);
      info.points.forEach(([x, y], i) => pos.set([x - 0.5, (0.5 - y) * aspect, 0.001], i * 3));
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      s.dots = new THREE.Points(g, new THREE.PointsMaterial({ color: 0x3fb950, size: 4, sizeAttenuation: false }));
      s.view.scene.add(s.dots);
    }
  });

  // Choosing and dragging.
  const drag = useRef<{ id: string; mode: 'plane' | 'z'; start: THREE.Vector3; y0: number; orig: { x: number; y: number; z: number } } | null>(null);
  const ray = (e: PointerEvent) => {
    const r = canvas.current!.getBoundingClientRect();
    const rc = new THREE.Raycaster();
    rc.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, 1 - ((e.clientY - r.top) / r.height) * 2), state.current!.camera);
    return rc;
  };
  const down = (e: PointerEvent) => {
    const s = state.current;
    if (!s || !t) return;
    const rc = ray(e);
    let hit: { id: string; d: number } | null = null;
    for (const it of t.items) {
      const obj = s.view.itemObject(t.id, it.id);
      if (!obj) continue;
      const h = rc.intersectObject(obj, true)[0];
      if (h && (!hit || h.distance < hit.d)) hit = { id: it.id, d: h.distance };
    }
    if (!hit) return;
    e.stopPropagation();
    itemId.value = hit.id;
    inspect.value = 'item';
    const it = t.items.find((x) => x.id === hit!.id)!;
    const pl = new THREE.Plane(new THREE.Vector3(0, 0, 1), -it.z);
    const start = rc.ray.intersectPlane(pl, new THREE.Vector3()) ?? new THREE.Vector3();
    drag.current = { id: it.id, mode: e.shiftKey ? 'z' : 'plane', start, y0: e.clientY, orig: { x: it.x, y: it.y, z: it.z } };
    if (s.controls) s.controls.enabled = false;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };
  const move = (e: PointerEvent) => {
    const g = drag.current;
    const s = state.current;
    if (!g || !s) return;
    const r3 = (n: number) => Math.round(n * 1000) / 1000;
    if (g.mode === 'z') {
      const z = g.orig.z - (e.clientY - g.y0) / 300;
      changeItem((i) => void (i.z = r3(z)), `ar-move-${g.id}`);
      return;
    }
    const pl = new THREE.Plane(new THREE.Vector3(0, 0, 1), -g.orig.z);
    const p2 = ray(e).ray.intersectPlane(pl, new THREE.Vector3());
    if (!p2) return;
    let x = g.orig.x + p2.x - g.start.x, y = g.orig.y + p2.y - g.start.y;
    // Snap to the picture's centre lines.
    if (!e.altKey) {
      if (Math.abs(x) < 0.015) x = 0;
      if (Math.abs(y) < 0.015) y = 0;
    }
    changeItem((i) => { i.x = r3(x); i.y = r3(y); }, `ar-move-${g.id}`);
  };
  const up = () => {
    drag.current = null;
    if (state.current?.controls) state.current.controls.enabled = true;
  };

  return (
    <div class="ar-centre" ref={host} onPointerDownCapture={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
      <canvas ref={canvas} />
      {!t && <div class="ar-hint">Add a picture to place content on it.</div>}
      {t && info && info.rating.stars < 3 && <div class="ar-warn">This picture is hard to recognise ({info.rating.features} features). Pictures with sharp detail all over, not repeating, work best.</div>}
      <div class="ar-tip small muted">drag content on the picture · Shift+drag: towards you · Alt: no snapping · drag elsewhere to look around</div>
    </div>
  );
}

/** This computer's camera: the experience as visitors see it. */
function CameraTest(p: { exp: ArExperience }) {
  const host = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [msg, setMsg] = useState('Starting the camera…');
  const [stats, setStats] = useState('');
  const d = doc.value!;
  const sig = JSON.stringify(p.exp);
  useEffect(() => {
    let raf = 0, alive = true;
    let stream: MediaStream | null = null;
    const renderer = new THREE.WebGLRenderer({ canvas: canvas.current!, antialias: true, preserveDrawingBuffer: true });
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    const view = new ArView({ url: (id) => (d.assets[id] ? assetUrl(d.assets[id]) : null), kind: (id) => d.assets[id]?.kind, name: (id) => d.assets[id]?.name ?? id });
    const client = new ArClient();
    client.options({ maxTrack: p.exp.maxTrack, fov: p.exp.fov, smoothing: p.exp.smoothing });
    (window as any).__arTest = { client, view };
    void (async () => {
      const list = await client.setTargets(p.exp.targets.map((t) => ({ id: t.id, url: assetUrl(d.assets[t.image]) })));
      if (!alive) return;
      view.setExperience(p.exp, Object.fromEntries(list.map((x) => [x.id, x.h / x.w])));
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
      } catch (e) {
        setMsg(`No camera: ${(e as Error).message || e}`);
        return;
      }
      if (!alive) return;
      const video = document.createElement('video');
      video.muted = true;
      video.playsInline = true;
      video.srcObject = stream;
      await video.play().catch(() => {});
      const tex = new THREE.VideoTexture(video);
      tex.colorSpace = THREE.NoColorSpace;
      view.setBackground(tex);
      setMsg('');
      let last = performance.now(), n = 0;
      const loop = () => {
        raf = requestAnimationFrame(loop);
        if (!host.current) return;
        const w = host.current.clientWidth, h = host.current.clientHeight;
        if (canvas.current!.width !== w || canvas.current!.height !== h) renderer.setSize(w, h, false);
        const now = performance.now();
        const dt = Math.min(0.1, (now - last) / 1000);
        last = now;
        if (video.videoWidth) client.frame(video, video.videoWidth, video.videoHeight);
        view.update(client.found, client.frameW, client.frameH, w, h, p.exp.fov, false, dt);
        view.render(renderer, true);
        if (++n % 15 === 0) setStats(`${client.found.length ? `found: ${client.found.map((f) => p.exp.targets.find((t) => t.id === f.id)?.name).join(', ')}` : 'looking…'} · ${Math.round(client.fps)} frames/s · finding ${Math.round(client.timing.detect)} ms · following ${Math.round(client.timing.track)} ms`);
      };
      loop();
    })();
    const tap = (e: PointerEvent) => view.tap(e.offsetX, e.offsetY, canvas.current!.clientWidth, canvas.current!.clientHeight);
    canvas.current!.addEventListener('pointerup', tap);
    return () => {
      alive = false;
      cancelAnimationFrame(raf);
      stream?.getTracks().forEach((x) => x.stop());
      client.dispose();
      view.dispose();
      renderer.dispose();
    };
  }, [sig]);
  return (
    <div class="ar-centre" ref={host}>
      <canvas ref={canvas} />
      {msg && <div class="ar-hint">{msg}</div>}
      <div class="ar-tip small mono">{stats}</div>
    </div>
  );
}

function Inspector() {
  const { exp, target, item } = current();
  void doc.value;
  if (!exp) return <div class="ar-side" />;
  if (inspect.value === 'item' && item) return <div class="ar-side"><ItemPanel item={item} /></div>;
  if (inspect.value === 'target' && target) return <div class="ar-side"><TargetPanel target={target} /></div>;
  return <div class="ar-side"><ExperiencePanel exp={exp} /></div>;
}

function ExperiencePanel(p: { exp: ArExperience }) {
  const e = p.exp;
  const set = (fn: (x: ArExperience) => void) => changeExp(fn, `ar-exp-${e.id}`);
  return (
    <>
      <div class="ar-phead"><b>AR experience</b><span class="grow" />
        <button class="small danger" onClick={async () => {
          if (!(await confirmBox(`Delete ${e.name}?`, '', 'Delete', true))) return;
          update((d) => void (d.arExperiences = d.arExperiences!.filter((x) => x.id !== e.id)));
          expId.value = '';
        }}>Delete</button>
      </div>
      <Field label="Name"><Text value={e.name} onChange={(v) => set((x) => void (x.name = v))} /></Field>
      <Section title="Visitors’ page" open>
        <Field label="Title"><Text value={e.title} onChange={(v) => set((x) => void (x.title = v))} /></Field>
        <Field label="Introduction"><Text value={e.intro} multiline onChange={(v) => set((x) => void (x.intro = v))} /></Field>
        <Field label="Colour (button)"><Color value={e.accent ?? '#238636'} onChange={(v) => set((x) => void (x.accent = v))} /></Field>
      </Section>
      <Section title="Recognising" open>
        <Field label="Pictures followed at once"><Num value={e.maxTrack} min={1} max={4} step={1} onChange={(v) => set((x) => void (x.maxTrack = Math.max(1, Math.min(4, Math.round(v)))))} /></Field>
        <Field label="Calming jitter"><Range value={e.smoothing} min={0} max={1} step={0.05} showValue onChange={(v) => set((x) => void (x.smoothing = v))} /></Field>
        <Field label="Camera field of view (°)" hint="Phones about 65, webcams 60–78: content stands right off the picture when this is right."><Num value={e.fov} min={30} max={120} step={1} onChange={(v) => set((x) => void (x.fov = v))} /></Field>
      </Section>
      <p class="small muted">Phones open the page from a secure (https://) address: export the web site and put it on the museum’s website, or share it on this exhibit’s network for testing. In the exhibit, the AR layer turns any camera into a magic window.</p>
    </>
  );
}

function TargetPanel(p: { target: ArTarget }) {
  const t = p.target;
  const info = infos.value[t.id];
  const set = (fn: (x: ArTarget) => void) => changeTarget(fn, `ar-tg-${t.id}`);
  return (
    <>
      <div class="ar-phead"><b>Picture</b><span class="grow" />
        <button class="small danger" onClick={() => { changeExp((e) => void (e.targets = e.targets.filter((x) => x.id !== t.id))); targetId.value = ''; inspect.value = 'experience'; }}>Remove</button>
      </div>
      <Field label="Name"><Text value={t.name} onChange={(v) => set((x) => void (x.name = v))} /></Field>
      <Field label="Picture"><AssetPicker value={t.image} kind="image" onChange={(v) => set((x) => void (x.image = v))} /></Field>
      <Field label="Printed width (cm)"><Num value={t.widthCm ?? 0} min={0} step={1} onChange={(v) => set((x) => void (x.widthCm = v || undefined))} /></Field>
      {info && (
        <div class="ar-rating">
          <Stars n={info.rating.stars} />
          <div class="small muted">{info.rating.features} features over {Math.round(info.rating.spread * 100)} % of the picture</div>
          {info.rating.stars < 3 && <div class="small">Tips: more detail and contrast; less plain background; no repeating patterns.</div>}
        </div>
      )}
      <p class="small muted">Sizes and places on the picture are in picture widths from its centre (y up).</p>
    </>
  );
}

function ItemPanel(p: { item: ArItem }) {
  const i = p.item;
  const set = (fn: (x: ArItem) => void, key = '') => changeItem(fn, key || `ar-it-${i.id}`);
  const assetKind = i.kind === 'model' ? 'model' : i.kind === 'audio' ? 'audio' : i.kind === 'video' ? 'video' : 'image';
  return (
    <>
      <div class="ar-phead"><b>{KINDS.find((k) => k[0] === i.kind)?.[1]}</b><span class="grow" />
        <button class="small danger" onClick={() => { changeTarget((t) => void (t.items = t.items.filter((x) => x.id !== i.id))); itemId.value = ''; inspect.value = 'target'; }}>Remove</button>
      </div>
      <Field label="Name"><Text value={i.name} onChange={(v) => set((x) => void (x.name = v))} /></Field>
      {(i.kind === 'image' || i.kind === 'video' || i.kind === 'model' || i.kind === 'audio') && (
        <Field label="File"><AssetPicker value={i.asset ?? ''} kind={assetKind} onChange={(v) => set((x) => {
          x.asset = v;
          // Pictures and videos keep their own shape.
          const a = doc.value?.assets[v];
          if (a?.width && a?.height && (x.kind === 'image' || x.kind === 'video')) x.h = Math.round(((x.w * a.height) / a.width / (x.key?.mode === 'packed' ? 0.5 : 1)) * 1000) / 1000;
        })} /></Field>
      )}
      {(i.kind === 'text' || i.kind === 'button') && (
        <>
          <Field label="Text"><Text value={i.text ?? ''} multiline={i.kind === 'text'} onChange={(v) => set((x) => void (x.text = v))} /></Field>
          <div class="ar-2">
            <Field label="Text colour"><Color value={i.color ?? '#ffffff'} onChange={(v) => set((x) => void (x.color = v))} /></Field>
            <Field label="Background"><Color value={i.background ?? ''} allowNone onChange={(v) => set((x) => void (x.background = v))} /></Field>
          </div>
        </>
      )}
      {i.kind === 'button' && (
        <>
          <Field label="Does"><Select value={i.does ?? 'link'} onChange={(v) => set((x) => void (x.does = v))} options={[['link', 'Opens a link'], ['play', 'Pauses / plays the videos and sounds']]} /></Field>
          {(i.does ?? 'link') === 'link' && <Field label="Link"><Text value={i.link ?? ''} onChange={(v) => set((x) => void (x.link = v))} placeholder="https://…" /></Field>}
        </>
      )}
      {i.kind !== 'audio' && (
        <Section title="Place" open>
          <div class="ar-2">
            <Field label="Across (x)"><Num value={i.x} step={0.01} onChange={(v) => set((x) => void (x.x = v))} /></Field>
            <Field label="Up (y)"><Num value={i.y} step={0.01} onChange={(v) => set((x) => void (x.y = v))} /></Field>
            <Field label="Out (z)"><Num value={i.z} step={0.01} onChange={(v) => set((x) => void (x.z = v))} /></Field>
            <Field label="Turn (°)"><Num value={i.rotation} step={1} onChange={(v) => set((x) => void (x.rotation = v))} /></Field>
            <Field label={i.kind === 'model' ? 'Size' : 'Width'}><Num value={i.w} min={0.01} step={0.01} onChange={(v) => set((x) => void (x.w = Math.max(0.01, v)))} /></Field>
            {i.kind !== 'model' && <Field label="Height"><Num value={i.h} min={0.01} step={0.01} onChange={(v) => set((x) => void (x.h = Math.max(0.01, v)))} /></Field>}
            <Field label="Stands up (°)"><Num value={i.tilt} min={-90} max={90} step={5} onChange={(v) => set((x) => void (x.tilt = v))} /></Field>
          </div>
          <div class="row wrap">
            <button class="small" onClick={() => set((x) => { x.x = 0; x.y = 0; x.rotation = 0; x.tilt = 0; })}>Centre</button>
            <button class="small" onClick={() => { const aspect = infos.value[current().target?.id ?? '']?.h / infos.value[current().target?.id ?? '']?.w || 0.75; set((x) => { x.x = 0; x.y = 0; x.w = 1; x.h = Math.round(aspect * 1000) / 1000; x.rotation = 0; x.tilt = 0; }); }}>Cover the picture</button>
            <button class="small" onClick={() => set((x) => void (x.tilt = x.tilt ? 0 : 90))}>Stand up / lay flat</button>
          </div>
          <Field label="Opacity"><Range value={i.opacity} min={0} max={1} step={0.01} showValue onChange={(v) => set((x) => void (x.opacity = v))} /></Field>
          <Field label="Comes in"><Select value={i.appear ?? 'fade'} onChange={(v) => set((x) => void (x.appear = v))} options={[['fade', 'Fades in'], ['grow', 'Grows'], ['rise', 'Rises out of the picture'], ['none', 'At once']]} /></Field>
        </Section>
      )}
      {(i.kind === 'video' || i.kind === 'audio') && (
        <Section title="Playing" open>
          <Check value={i.loop ?? i.kind === 'video'} onChange={(v) => set((x) => void (x.loop = v))} label="Loops" />
          <Field label="Volume"><Range value={i.volume ?? 1} min={0} max={1} step={0.05} showValue onChange={(v) => set((x) => void (x.volume = v))} /></Field>
          <p class="small muted">Plays while the picture is in view; pauses when it is not.</p>
        </Section>
      )}
      {i.kind === 'video' && (
        <Section title="Transparency" open>
          <Field label="See-through"><Select value={i.key?.mode ?? 'none'} onChange={(v) => set((x) => void (x.key = { ...(x.key ?? { color: '#00ff00', tolerance: 0.12, softness: 0.08 }), mode: v } as ArItem['key']))} options={[['none', 'None'], ['chroma', 'A key colour (green or blue screen)'], ['packed', 'Packed: picture left, transparency right']]} /></Field>
          {i.key?.mode === 'chroma' && (
            <>
              <Field label="Key colour"><Color value={i.key.color} onChange={(v) => set((x) => void (x.key = { ...x.key!, color: v }))} /></Field>
              <Field label="Tolerance"><Range value={i.key.tolerance} min={0} max={0.5} step={0.005} showValue onChange={(v) => set((x) => void (x.key = { ...x.key!, tolerance: v }))} /></Field>
              <Field label="Softness"><Range value={i.key.softness} min={0} max={0.3} step={0.005} showValue onChange={(v) => set((x) => void (x.key = { ...x.key!, softness: v }))} /></Field>
            </>
          )}
        </Section>
      )}
      {i.kind === 'model' && <Field label="Animation (name; empty: the first)"><Text value={i.animation ?? ''} onChange={(v) => set((x) => void (x.animation = v))} /></Field>}
      {i.kind === 'audio' && <p class="small muted">Plays when the picture comes into view.</p>}
    </>
  );
}

function ShareDialog(p: { exp: ArExperience; onClose: () => void }) {
  const [addr, setAddr] = useState<string[]>([]);
  const [port, setPort] = useState(0);
  const [site, setSite] = useState('');
  useEffect(() => {
    void api('/api/info').then((i: any) => { setAddr(i.addresses ?? []); setPort(i.port ?? 0); }).catch(() => {});
  }, []);
  const lan = addr[0] && port ? `http://${addr[0]}:${port}/ar?ar=${p.exp.id}` : '';
  const local = `${location.origin}/ar?ar=${p.exp.id}`;
  const qrFor = site || lan;
  return (
    <Modal title="Share the AR experience" onClose={p.onClose} wide>
      <p>On this computer: <a href={local} target="_blank" rel="noopener">{local}</a> (uses its camera).</p>
      {lan && <p>On this exhibit’s network: <code>{lan}</code><br /><span class="small muted">Phones allow the camera only on secure (https://) pages: this address is for testing (or for browsers set to trust it).</span></p>}
      <Field label="Address where you published the exported web site (https://…)"><Text value={site} onChange={setSite} placeholder="https://museum.example/ar/" /></Field>
      {qrFor && (
        <div class="ar-qr">
          <img src={`/api/qr?text=${encodeURIComponent(qrFor)}`} />
          <div>
            <div class="mono small">{qrFor}</div>
            <button class="small" onClick={async () => {
              const svg = await (await fetch(`/api/qr?text=${encodeURIComponent(qrFor)}`)).blob();
              await saveFile(`${p.exp.name.replace(/[^\w -]+/g, '')} QR.svg`, svg, [{ name: 'SVG', ext: ['svg'] }], 'Save the QR code');
            }}>Save the QR code (SVG, for print)</button>
          </div>
        </div>
      )}
    </Modal>
  );
}

/** A folder for any https web server: the page, ar.json and the media it uses. */
async function exportSite(exp: ArExperience) {
  const zip = await pageZip('/ar.html');
  const d = doc.value!;
  const used = new Set<string>();
  for (const t of exp.targets) {
    used.add(t.image);
    for (const i of t.items) if (i.asset) used.add(i.asset);
  }
  const assets: Record<string, { path: string; kind: string; name: string }> = {};
  for (const id of used) {
    const a = d.assets[id];
    if (!a) continue;
    const r = await fetch(assetUrl(a));
    if (!r.ok) continue;
    const name = `${id}-${a.name}`.replace(/[^\w.-]+/g, '_');
    zip.file(`media/${name}`, await r.arrayBuffer());
    assets[id] = { path: `media/${name}`, kind: a.kind, name: a.name };
  }
  zip.file('ar.json', JSON.stringify({ experience: exp, assets }, null, 1));
  zip.file('README.txt', `${exp.title || exp.name}\n\nAugmented reality made with OpenExhibit Studio.\nPut this folder on a web server with a secure (https://) address — phones give the camera only to secure pages —\nand share that address (or its QR code) with visitors. Open index.html from it.\n`);
  const blob = await zip.generateAsync({ type: 'blob' });
  const saved = await saveFile(`${exp.name.replace(/[^\w -]+/g, '')} AR site.zip`, blob, [{ name: 'Zip', ext: ['zip'] }], 'Export the AR web site');
  if (saved !== null) toast('Web site exported');
}
