// Green-screen booth: settings, a ready-made booth scene, camera keying help (pick or detect the
// backdrop colour, presence meter), test shots and the captures visitors can download by QR.

import { useEffect, useRef, useState } from 'preact/hooks';
import type { Layer } from '../shared/model';
import { makeLayer, makeScene, scenesOf } from '../shared/defs';
import { doc, update, sceneId, workspace, selection, trying, setTrying, coreState } from './state';
import { openCamera, closeCamera, listCameras, detectKey, pickColor, hexRgb } from '../engine/layers/media';
import { api, openWindow } from '../shared/api';
import { I18nInput } from './actions';
import { Field, Num, Select, Check, Range, Section, Empty, confirmBox, toast, errorToast } from '../ui/kit';

function boothLayers() {
  const d = doc.value!;
  const screen = d.screens.find((s) => s.id === d.booth.screen) ?? d.screens[0];
  const scenes = screen ? scenesOf(d, screen.id) : [];
  const layers = scenes.flatMap((s) => s.layers.map((l) => ({ scene: s, layer: l })));
  return { screen, scenes, layers, camera: layers.find((x) => x.layer.type === 'camera') };
}

export function BoothWorkspace() {
  const d = doc.value!;
  const b = d.booth;
  const set = (patch: Partial<typeof b>) => update((x) => Object.assign(x.booth, patch), `booth-${Object.keys(patch).join()}`);
  const { screen, layers, camera } = boothLayers();
  const candidates = layers.filter((x) => ['image', 'video', 'shape', 'model', 'globe', 'particles', 'fractal'].includes(x.layer.type));
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'minmax(340px, 420px) 1fr', height: '100%' }}>
      <div class="scroll" style={{ borderRight: '1px solid var(--border)', background: 'var(--bg2)', padding: '12px', minHeight: 0 }}>
        <h2 style={{ marginTop: 0 }}>Green-screen booth</h2>
        <Check value={b.enabled} onChange={(enabled) => set({ enabled })} label="This exhibit has a photo booth" />
        <Field label="Screen of the booth"><Select value={b.screen} onChange={(v) => set({ screen: v })} options={d.screens.map((s) => [s.id, `${s.name} (${s.width}×${s.height})`] as [string, string])} /></Field>
        <Field label="Title"><I18nInput value={b.title} onChange={(title) => set({ title })} /></Field>
        <div class="grid2">
          <Check value={b.photo} onChange={(photo) => set({ photo })} label="Photos" />
          <Check value={b.video} onChange={(video) => set({ video })} label="Short videos" />
          <Field label="Countdown (s)"><Num value={b.countdown} min={0} max={10} step={1} onChange={(countdown) => set({ countdown })} /></Field>
          <Field label="Video length (s)"><Num value={b.videoSeconds} min={2} max={30} step={1} onChange={(videoSeconds) => set({ videoSeconds })} /></Field>
          <Field label="Keep files (minutes)" hint="Visitors' files are deleted after this; nothing is kept longer"><Num value={b.keepMinutes} min={1} max={1440} step={5} onChange={(keepMinutes) => set({ keepMinutes })} /></Field>
          <Field label="Change background when empty (s)"><Num value={b.idleCycle} min={0} max={600} step={1} onChange={(idleCycle) => set({ idleCycle })} /></Field>
        </div>
        <Section title={`Backgrounds (${b.backgrounds.length})`}>
          <p class="hint" style={{ marginTop: 0 }}>Layers that take turns behind the visitor. Actions “Next background” and “Previous background” switch them; the variable <code>booth_background</code> holds the number.</p>
          {!candidates.length && <Empty>No layers on the booth screen yet. Use “Make a booth scene”.</Empty>}
          <div class="list">
            {candidates.map(({ scene, layer }) => {
              const i = b.backgrounds.indexOf(layer.id);
              return (
                <label key={layer.id} class="item" style={{ cursor: 'pointer' }}>
                  <input type="checkbox" checked={i >= 0} onChange={(e) => set({ backgrounds: e.currentTarget.checked ? [...b.backgrounds, layer.id] : b.backgrounds.filter((x) => x !== layer.id) })} />
                  <span class="grow">{layer.name} <span class="muted small">· {scene.name}</span></span>
                  {i >= 0 && <span class="pill">{i + 1}</span>}
                </label>
              );
            })}
          </div>
        </Section>
        <div class="row" style={{ flexWrap: 'wrap' }}>
          <button class="primary" onClick={makeBoothScene}>Make a booth scene</button>
          {camera && <button onClick={() => { sceneId.value = camera.scene.id; selection.value = [camera.layer.id]; workspace.value = 'screens'; }}>Open the booth scene</button>}
        </div>
        {!screen && <p class="hint">Add a screen first.</p>}
        <Section title="Try it">
          {!trying.value ? <button onClick={() => setTrying(true)}>▶ Start Try it</button> : (
            <div class="row" style={{ flexWrap: 'wrap' }}>
              {b.photo && <button onClick={() => run({ type: 'booth', command: 'photo' })}>📷 Photo</button>}
              {b.video && <button onClick={() => run({ type: 'booth', command: 'video' })}>🎥 Video</button>}
              <button onClick={() => run({ type: 'booth', command: 'previous-background' })}>◀ Background</button>
              <button onClick={() => run({ type: 'booth', command: 'next-background' })}>Background ▶</button>
            </div>
          )}
          <p class="hint">Photos are taken by the computer that shows the booth screen: in Studio, open Installation → Displays (or show it on this computer’s displays) while Try it runs.</p>
        </Section>
        <Captures />
      </div>
      <div class="scroll" style={{ padding: '12px', minHeight: 0 }}>
        {camera ? <CameraTuner layer={camera.layer} /> : <Empty>The booth scene needs a Camera layer. “Make a booth scene” adds one with a keyed camera, backgrounds, buttons and the booth panel (countdown, flash and QR code).</Empty>}
      </div>
    </div>
  );
}

function run(action: any) {
  api('/api/session/actions', { actions: [action] }).catch(errorToast);
}

function makeBoothScene() {
  const d = doc.value!;
  const screen = d.screens.find((s) => s.id === d.booth.screen) ?? d.screens[0];
  if (!screen) return;
  const W = screen.width, H = screen.height;
  const scene = makeScene('Photo booth', W, H, '#000000');
  const images = Object.values(d.assets).filter((a) => a.kind === 'image').slice(0, 3);
  const backgrounds: Layer[] = (images.length ? images : [null, null, null]).map((a, i) => {
    if (a) {
      const l = makeLayer('image', 0, 0);
      Object.assign(l, { name: `Background ${i + 1}`, w: W, h: H, visible: i === 0 });
      l.props.asset = a.id;
      l.props.fit = 'cover';
      return l;
    }
    const l = makeLayer('shape', 0, 0);
    Object.assign(l, { name: `Background ${i + 1}`, w: W, h: H, visible: i === 0 });
    l.props.fill = ['#1f6feb', '#8957e5', '#238636'][i];
    return l;
  });
  const cam = makeLayer('camera', 0, 0);
  Object.assign(cam, { w: W, h: H, name: 'Camera' });
  const panel = makeLayer('booth', 0, 0);
  Object.assign(panel, { w: W, h: H, name: 'Booth panel' });
  const bw = Math.round(W * 0.14), bh = Math.round(H * 0.09), y = H - bh - Math.round(H * 0.04);
  const button = (label: string, x: number, actions: any[], color: string) => {
    const l = makeLayer('button', x, y);
    Object.assign(l, { w: bw, h: bh, name: label });
    l.props.label = label;
    l.props.background = color;
    l.props.size = Math.round(bh * 0.36);
    l.actions = actions;
    return l;
  };
  const gap = Math.round(W * 0.02);
  const total = bw * 4 + gap * 3;
  const x0 = Math.round((W - total) / 2);
  const buttons = [
    button('◀', x0, [{ type: 'booth', command: 'previous-background' }], '#30363d'),
    button('📷 Photo', x0 + bw + gap, [{ type: 'booth', command: 'photo' }], '#238636'),
    button('🎥 Video', x0 + (bw + gap) * 2, [{ type: 'booth', command: 'video' }], '#8957e5'),
    button('▶', x0 + (bw + gap) * 3, [{ type: 'booth', command: 'next-background' }], '#30363d'),
  ];
  scene.layers = [...backgrounds, cam, panel, ...buttons];
  update((x) => {
    x.scenes.push(scene);
    x.booth.enabled = true;
    x.booth.screen = screen.id;
    x.booth.backgrounds = backgrounds.map((l) => l.id);
    const sc = x.screens.find((s) => s.id === screen.id)!;
    if (!x.scenes.some((s) => s.id === sc.start && s.layers.length)) sc.start = scene.id;
  });
  sceneId.value = scene.id;
  toast(images.length ? 'Booth scene made with your pictures as backgrounds.' : 'Booth scene made: replace the three coloured backgrounds with pictures.', 'ok', 6000);
}

function CameraTuner(p: { layer: Layer }) {
  const l = p.layer;
  const props = l.props;
  const setProp = (k: string, v: unknown) => update((d) => { for (const s of d.scenes) for (const x of s.layers) if (x.id === l.id) x.props[k] = v; }, `cam-${l.id}-${k}`);
  const video = useRef<HTMLDivElement>(null);
  const [cams, setCams] = useState<{ id: string; label: string }[]>([]);
  const [fg, setFg] = useState(0);
  const [err, setErr] = useState('');
  const device = props.camera || '';
  const stream = useRef<ReturnType<typeof openCamera> | null>(null);
  useEffect(() => { listCameras().then(setCams); }, []);
  useEffect(() => {
    const s = openCamera(device);
    stream.current = s;
    const v = s.video;
    v.style.cssText = `width:100%;border-radius:8px;cursor:crosshair;display:block;${props.mirror !== false ? 'transform:scaleX(-1);' : ''}`;
    video.current?.replaceChildren(v);
    const t = setInterval(() => {
      setErr(s.error);
      if (v.readyState >= 2) setFg(foreground(v, props));
    }, 500);
    return () => { clearInterval(t); closeCamera(device); };
  }, [device, props.mirror, props.key, props.tolerance, props.softness]);
  const onPick = (e: MouseEvent) => {
    const v = stream.current?.video;
    if (!v) return;
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    let u = (e.clientX - r.left) / r.width;
    if (props.mirror !== false) u = 1 - u;
    setProp('key', pickColor(v, u, (e.clientY - r.top) / r.height));
  };
  return (
    <div style={{ maxWidth: '900px' }}>
      <h3 style={{ marginTop: 0 }}>Camera and keying</h3>
      <div class="grid2">
        <Field label="Camera"><Select value={device} onChange={(v) => setProp('camera', v)} options={[['', 'Default camera'], ...cams.map((c) => [c.label, c.label] as [string, string])]} /></Field>
        <Field label="Background removal"><Select value={props.mode} onChange={(v) => setProp('mode', v)} options={[['chroma', 'Green or blue screen'], ['ai', 'AI cut-out (no screen needed)'], ['none', 'Keep the camera picture']]} /></Field>
      </div>
      {err && <p class="hint" style={{ color: 'var(--red)' }}>Camera: {err}</p>}
      <div ref={video} onClick={onPick as any} title="Click the backdrop to use its colour" style={{ background: '#010409', borderRadius: '8px', minHeight: '200px' }} />
      <div class="row" style={{ marginTop: '6px', flexWrap: 'wrap' }}>
        {props.mode === 'chroma' && <>
          <span class="small">Key colour</span>
          <span style={{ width: '22px', height: '22px', borderRadius: '4px', background: props.key, border: '1px solid var(--border)' }} />
          <code class="small">{props.key}</code>
          <button class="small" onClick={() => stream.current?.video.readyState! >= 2 && setProp('key', detectKey(stream.current!.video))}>Detect from the edges</button>
          <span class="small muted">or click the backdrop in the picture</span>
        </>}
        <span class="spacer" />
        <span class={`pill ${fg > 0.05 ? 'green' : ''}`} title="Part of the picture that is not backdrop">{fg > 0.05 ? 'Someone is there' : 'Empty'} · {Math.round(fg * 100)}%</span>
      </div>
      {props.mode === 'chroma' && (
        <div class="grid3" style={{ marginTop: '8px' }}>
          <Field label="Tolerance"><Range value={props.tolerance} min={0} max={0.6} step={0.005} onChange={(v) => setProp('tolerance', v)} /></Field>
          <Field label="Edge softness"><Range value={props.softness} min={0} max={0.4} step={0.005} onChange={(v) => setProp('softness', v)} /></Field>
          <Field label="Spill removal"><Range value={props.spill} min={0} max={1} step={0.05} onChange={(v) => setProp('spill', v)} /></Field>
        </div>
      )}
      {props.mode === 'ai' && <Field label="Edge softness"><Range value={props.softness} min={0} max={0.4} step={0.005} onChange={(v) => setProp('softness', v)} /></Field>}
      <div class="grid3">
        <Field label="Person size"><Range value={props.scale ?? 1} min={0.3} max={2.5} step={0.01} onChange={(v) => setProp('scale', v)} /></Field>
        <Field label="Move sideways"><Range value={props.offsetX ?? 0} min={-0.5} max={0.5} step={0.005} onChange={(v) => setProp('offsetX', v)} /></Field>
        <Field label="Move up/down"><Range value={props.offsetY ?? 0} min={-0.5} max={0.5} step={0.005} onChange={(v) => setProp('offsetY', v)} /></Field>
      </div>
      <Check value={props.mirror !== false} onChange={(v) => setProp('mirror', v)} label="Mirror (visitors see themselves as in a mirror)" />
      <p class="hint">Tips: light the backdrop evenly and separately from the visitor; keep 1–2 m between visitor and backdrop; avoid clothes in the key colour. Each Runner can use a different camera for this layer in its Setup.</p>
    </div>
  );
}

/** Same measure as the camera layer: share of pixels not close to the key colour. */
function foreground(v: HTMLVideoElement, props: any): number {
  if (props.mode !== 'chroma') return 0;
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 36;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(v, 0, 0, 64, 36);
  const d = ctx.getImageData(0, 0, 64, 36).data;
  const [kr, kg, kb] = hexRgb(props.key || '#00b140');
  const cbcr = (r: number, g: number, b: number) => { const y = 0.2126 * r + 0.7152 * g + 0.0722 * b; return [(b - y) / 1.8556, (r - y) / 1.5748]; };
  const k = cbcr(kr, kg, kb);
  const tol = (props.tolerance ?? 0.16) + (props.softness ?? 0.08) * 0.5;
  let fg = 0;
  for (let i = 0; i < d.length; i += 4) {
    const q = cbcr(d[i] / 255, d[i + 1] / 255, d[i + 2] / 255);
    if (Math.hypot(q[0] - k[0], q[1] - k[1]) > tol) fg++;
  }
  return fg / (d.length / 4);
}

function Captures() {
  const [items, setItems] = useState<any[]>([]);
  const aud = coreState.value.state?.rev;
  const load = () => api('/api/booth/list').then((r) => setItems(r.items ?? [])).catch(() => {});
  useEffect(() => { load(); const t = setInterval(load, 5000); return () => clearInterval(t); }, [aud]);
  return (
    <Section title={`Captures (${items.length})`}>
      {!items.length && <p class="hint" style={{ marginTop: 0 }}>Photos and videos taken by visitors appear here until they expire.</p>}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '6px' }}>
        {items.slice(0, 30).map((x) => (
          <button key={x.code} class="ghost" style={{ padding: 0 }} title={`Open · visitor link: ${x.url}`} onClick={() => openWindow(x.file, { title: `Capture ${x.code}`, width: 1000, height: 700 }).catch(() => {})}>
            {x.kind === 'video' ? <video src={x.file} muted style={{ width: '100%', borderRadius: '4px', display: 'block' }} /> : <img src={x.file} style={{ width: '100%', borderRadius: '4px', display: 'block' }} />}
          </button>
        ))}
      </div>
      {items.length > 0 && <button class="small danger" style={{ marginTop: '6px' }} onClick={async () => { if (await confirmBox('Delete every capture now?', 'Download links stop working.', 'Delete', true)) { await api('/api/booth/clear', {}); load(); } }}>Delete all now</button>}
    </Section>
  );
}
