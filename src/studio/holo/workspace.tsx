// Hologram workspace: content for hologram displays. Choose what shows (a 3D model on a turntable, a video, a
// picture, a camera, text; backgrounds keyed out), how it is lit and how it looks, and the display it is made for:
// a pyramid (3 or 4 faces), Pepper's ghost, an LED fan or a wall of fans, a light-field display (quilt) or
// holographic gauze. The preview shows the screen as the display needs it; exports make videos and pictures,
// one video per fan for fan walls, quilts named for light-field players.

import '../../styles/hologram.css';
import { useEffect, useRef, useState } from 'preact/hooks';
import { signal } from '@preact/signals';
import type { Asset, HoloOutputKind, Hologram } from '../../shared/model';
import { newId } from '../../shared/model';
import { makeLayer } from '../../shared/defs';
import { assetUrl, saveFile } from '../../shared/api';
import { Check, Color, Field, Modal, Num, Section, Select, Text, confirmBox, errorToast, promptBox, toast } from '../../ui/kit';
import { assetsOf, doc, scene, update } from '../state';
import { importFiles } from '../media-import';
import { HoloScene, defaultHologram, holoRenderer, outputSize, quiltTag } from '../../engine/holo/holo';
import { holoEnv } from '../../engine/holo/layer';
import { HoloFrames, defaultSeconds, fanVideos } from '../../engine/holo/frames';
import { canvasPng, encodeVideo, recordVideo, videoSupport } from '../../engine/anim/movie';

const holoId = signal('');
const guides = signal(true);

function holograms(): Hologram[] {
  return doc.value?.holograms ?? [];
}

function current(): Hologram | null {
  const list = holograms();
  return list.find((h) => h.id === holoId.value) ?? list[0] ?? null;
}

function change(id: string, fn: (h: Hologram) => void, key = '') {
  update((d) => {
    const h = d.holograms?.find((x) => x.id === id);
    if (h) fn(h);
  }, key);
}

const uniqueName = (base: string) => {
  const names = new Set(holograms().map((s) => s.name));
  if (!names.has(base)) return base;
  for (let i = 2; ; i++) if (!names.has(`${base} ${i}`)) return `${base} ${i}`;
};

function newHologram(kind: HoloOutputKind = 'pyramid') {
  const h = defaultHologram(uniqueName('Hologram'), newId('HG'));
  h.output.kind = kind;
  Object.assign(h.output, PRESETS[kind][0][1]);
  update((d) => void (d.holograms ??= []).push(h));
  holoId.value = h.id;
}

const KINDS: [HoloOutputKind, string, string][] = [
  ['pyramid', 'Pyramid', 'A screen under (or over) a glass pyramid: one view per face, seen from all round.'],
  ['pepper', 'Pepper’s ghost', 'One sheet of glass at 45° in front of a screen: the picture floats behind the glass.'],
  ['fan', 'LED fan', 'A spinning LED fan: a round picture on black.'],
  ['fanwall', 'Fan wall', 'Several fans side by side showing one big picture (one video per fan).'],
  ['quilt', 'Light-field display', 'A quilt of views from left to right, for light-field (glasses-free 3D) displays.'],
  ['gauze', 'Holographic gauze', 'A see-through gauze in front of the stage, lit by a projector: bright content on black.'],
];

/** Screen sizes and layouts for each kind of display. */
const PRESETS: Record<HoloOutputKind, [string, Partial<Hologram['output']>][]> = {
  pyramid: [['Full HD screen, 4 faces', { width: 1920, height: 1080, faces: 4 }], ['Square screen, 4 faces', { width: 1080, height: 1080, faces: 4 }], ['4K screen, 4 faces', { width: 3840, height: 2160, faces: 4 }], ['Full HD screen, 3 faces', { width: 1920, height: 1080, faces: 3 }]],
  pepper: [['Full HD', { width: 1920, height: 1080 }], ['4K', { width: 3840, height: 2160 }], ['Portrait Full HD', { width: 1080, height: 1920 }]],
  fan: [['1024 × 1024', { width: 1024, height: 1024 }], ['720 × 720', { width: 720, height: 720 }], ['2048 × 2048', { width: 2048, height: 2048 }]],
  fanwall: [['3 × 2 fans', { width: 3072, height: 2048, cols: 3, rows: 2 }], ['2 × 2 fans', { width: 2048, height: 2048, cols: 2, rows: 2 }], ['4 × 1 fans', { width: 4096, height: 1024, cols: 4, rows: 1 }]],
  quilt: [['Portrait display: 8 × 6 views', { width: 3360, height: 3360, quiltCols: 8, quiltRows: 6, aspect: 0.75 }], ['Landscape display: 5 × 9 views', { width: 4096, height: 4096, quiltCols: 5, quiltRows: 9, aspect: 1.7778 }], ['Square display: 7 × 7 views', { width: 4096, height: 4096, quiltCols: 7, quiltRows: 7, aspect: 1 }]],
  gauze: [['Full HD', { width: 1920, height: 1080 }], ['4K', { width: 3840, height: 2160 }]],
};

export function HologramWorkspace() {
  const h = current();
  if (!h) return <NoHologram />;
  return <Editor key={h.id} h={h} />;
}

function NoHologram() {
  return (
    <div class="empty" style={{ maxWidth: '860px', margin: '40px auto', textAlign: 'left' }}>
      <h2>Holograms</h2>
      <p>Content for hologram displays: a 3D model turning on a turntable, a video, a picture, a live camera or text, floating on black. Choose the display and the screen is laid out for it.</p>
      <div class="hg-cards">
        {KINDS.map(([k, name, about]) => (
          <button key={k} class="card" onClick={() => newHologram(k)}>
            <b>{name}</b>
            <span class="small muted">{about}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

function Editor(p: { h: Hologram }) {
  const h = p.h;
  const view = useRef<HTMLCanvasElement>(null);
  const holo = useRef<HoloScene | null>(null);
  const [exporting, setExporting] = useState(false);
  const [clips, setClips] = useState<string[]>([]);
  const [status, setStatus] = useState('');
  const set = (fn: (x: Hologram) => void, key = '') => change(h.id, fn, key);

  useEffect(() => {
    const d = () => doc.value;
    holo.current = new HoloScene(h, holoEnv((a) => (d()?.assets[a] ? assetUrl(d()!.assets[a]) : null), (a) => d()?.assets[a]?.name ?? 'model.glb'));
    let raf = 0;
    const t0 = performance.now();
    let n = 0;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const hs = holo.current;
      const c = view.current;
      if (!hs || !c) return;
      const r = holoRenderer();
      hs.render(r, (performance.now() - t0) / 1000);
      const box = c.parentElement!.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      const [W, H] = outputSize(hs.h);
      const s = Math.min((box.width - 24) / W, (box.height - 24) / H);
      const cw = Math.max(1, Math.round(W * s)), ch = Math.max(1, Math.round(H * s));
      if (c.width !== Math.round(cw * dpr) || c.height !== Math.round(ch * dpr)) {
        c.width = Math.round(cw * dpr);
        c.height = Math.round(ch * dpr);
        c.style.width = `${cw}px`;
        c.style.height = `${ch}px`;
      }
      const g = c.getContext('2d')!;
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.drawImage(r.domElement, 0, 0, c.width, c.height);
      if (guides.value) drawGuides(g, hs, c.width / W);
      if (++n % 15 === 0) {
        setStatus(hs.status);
        const names = hs.clips();
        setClips((old) => (old.join('|') === names.join('|') ? old : names));
      }
    };
    tick();
    return () => {
      cancelAnimationFrame(raf);
      holo.current?.dispose();
      holo.current = null;
    };
  }, []);
  useEffect(() => {
    holo.current?.setHologram(h);
  }, [JSON.stringify(h)]);

  const s = h.source, T = h.transform, L = h.light, o = h.output, look = h.look;
  const assets = (kind: Asset['kind']) => [['', '— choose —'] as [string, string], ...assetsOf(kind).map((a) => [a.id, a.name] as [string, string])];
  const importFor = async (kind: Asset['kind']) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = kind === 'model' ? '.glb,.gltf,.obj,.stl,.ply,.fbx,.3mf,.dae' : kind === 'video' ? 'video/*' : 'image/*';
    const files: File[] = await new Promise((res) => {
      input.onchange = () => res([...(input.files ?? [])]);
      input.click();
    });
    if (!files.length) return;
    const added = await importFiles(files);
    const a = added.find((x) => x.kind === kind) ?? added[0];
    if (a) set((x) => void (x.source.asset = a.id));
  };
  const rename = async () => {
    const name = (await promptBox('Hologram name', '', h.name))?.trim();
    if (name) set((x) => void (x.name = name));
  };
  const remove = async () => {
    if (!(await confirmBox(`Delete the hologram “${h.name}”?`, 'Scenes and mixer clips that show it will show nothing.', 'Delete', true))) return;
    update((d) => void (d.holograms = (d.holograms ?? []).filter((x) => x.id !== h.id)));
    holoId.value = holograms()[0]?.id ?? '';
  };
  const addToScene = () => {
    const sc = scene.value;
    if (!sc) return toast('Open a scene first (Screens)', 'error');
    const l = makeLayer('hologram', 0, 0);
    Object.assign(l, { name: h.name, x: 0, y: 0, w: sc.width, h: sc.height });
    l.props.hologram = h.id;
    update((d) => void d.scenes.find((x) => x.id === sc.id)?.layers.push(l));
    toast(`Added to the scene “${sc.name}” (it fills the screen)`, 'ok');
  };
  const presets = PRESETS[o.kind];

  return (
    <div class="hg-ws">
      <div class="hg-top">
        <select value={h.id} onChange={(e) => (holoId.value = e.currentTarget.value)} title="Hologram">
          {holograms().map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
        </select>
        <button class="small ghost" onClick={rename}>{h.name} ✎</button>
        <span class="grow" />
        <Check value={guides.value} onChange={(v) => (guides.value = v)} label="Guides" />
        <button class="small" onClick={() => newHologram(o.kind)}>New</button>
        <button class="small" onClick={addToScene} title="A Hologram layer showing it, filling the current scene">Add to scene</button>
        <button class="small primary" onClick={() => setExporting(true)}>Export…</button>
        <button class="small danger" onClick={remove}>Delete</button>
      </div>
      <div class="hg-main">
        <div class="hg-side">
          <Section title="Content">
            <Field label="Shows">
              <Select value={s.kind} onChange={(v) => set((x) => void (x.source = { ...x.source, kind: v, asset: '' }))} options={[['model', '3D model'], ['video', 'Video'], ['image', 'Picture'], ['camera', 'Live camera'], ['text', 'Text']]} />
            </Field>
            {(s.kind === 'model' || s.kind === 'video' || s.kind === 'image') && (
              <Field label={s.kind === 'model' ? 'Model' : s.kind === 'video' ? 'Video' : 'Picture'}>
                <div class="row" style={{ gap: '4px' }}>
                  <Select value={s.asset ?? ''} onChange={(v) => set((x) => void (x.source.asset = v))} options={assets(s.kind === 'model' ? 'model' : s.kind)} />
                  <button class="small" onClick={() => importFor(s.kind === 'model' ? 'model' : s.kind as 'video' | 'image').catch(errorToast)}>Import…</button>
                </div>
              </Field>
            )}
            {s.kind === 'model' && clips.length > 0 && (
              <Field label="Animation">
                <Select value={s.clip ?? '*'} onChange={(v) => set((x) => void (x.source.clip = v))} options={[['', 'None (still)'], ['*', 'The first'], ...clips.map((c) => [c, c] as [string, string])]} />
              </Field>
            )}
            {s.kind === 'camera' && <CameraPick value={s.camera ?? ''} onChange={(v) => set((x) => void (x.source.camera = v))} />}
            {s.kind === 'text' && (
              <div>
                <Field label="Text"><textarea class="hg-text" value={s.text ?? ''} onInput={(e) => set((x) => void (x.source.text = e.currentTarget.value), 'text')} /></Field>
                <div class="grid2">
                  <Field label="Font"><Text value={s.font ?? 'JetBrains Mono'} onChange={(v) => set((x) => void (x.source.font = v))} /></Field>
                  <Field label="Colour"><Color value={s.color ?? '#58a6ff'} onChange={(v) => set((x) => void (x.source.color = v))} /></Field>
                </div>
              </div>
            )}
            {(s.kind === 'video' || s.kind === 'image' || s.kind === 'camera') && (
              <Field label="Background" hint="Taken away so only the subject floats">
                <Select<NonNullable<Hologram['source']['key']>> value={s.key ?? 'none'} onChange={(v) => set((x) => void (x.source.key = v))} options={[['none', 'Keep it'], ['black', 'Black (already on black)'], ['green', 'Green screen'], ['blue', 'Blue screen'], ...(s.kind !== 'image' ? [['ai', 'Person cut-out (automatic)'] as ['ai', string]] : [])]} />
              </Field>
            )}
            {s.kind === 'video' && <Check value={!!s.sound} onChange={(v) => set((x) => void (x.source.sound = v))} label="With sound" />}
          </Section>
          <Section title="Place and motion">
            <div class="grid2">
              <Field label={`Size ${Math.round(T.scale * 100)}%`}><input type="range" min={10} max={300} value={Math.round(T.scale * 100)} onInput={(e) => set((x) => void (x.transform.scale = Number(e.currentTarget.value) / 100), 'scale')} /></Field>
              <Field label="Turntable (°/s)"><Num value={T.spin} min={-360} max={360} step={5} onChange={(v) => set((x) => void (x.transform.spin = v))} /></Field>
              <Field label="Left/right"><Num value={T.x} min={-3} max={3} step={0.05} onChange={(v) => set((x) => void (x.transform.x = v))} /></Field>
              <Field label="Up/down"><Num value={T.y} min={-3} max={3} step={0.05} onChange={(v) => set((x) => void (x.transform.y = v))} /></Field>
              <Field label="Turn (°)"><Num value={T.rotY} min={-360} max={360} step={5} onChange={(v) => set((x) => void (x.transform.rotY = v))} /></Field>
              <Field label="Tilt (°)"><Num value={T.rotX} min={-90} max={90} step={5} onChange={(v) => set((x) => void (x.transform.rotX = v))} /></Field>
              <Field label="Viewed from above (°)" hint="0: at eye level"><Num value={T.elevation} min={-60} max={80} step={5} onChange={(v) => set((x) => void (x.transform.elevation = v))} /></Field>
            </div>
          </Section>
          <Section title="Light">
            <div class="grid2">
              <Field label={`All round ${L.ambient.toFixed(2)}`}><input type="range" min={0} max={200} value={Math.round(L.ambient * 100)} onInput={(e) => set((x) => void (x.light.ambient = Number(e.currentTarget.value) / 100), 'amb')} /></Field>
              <Field label={`Key light ${L.key.toFixed(1)}`}><input type="range" min={0} max={50} value={Math.round(L.key * 10)} onInput={(e) => set((x) => void (x.light.key = Number(e.currentTarget.value) / 10), 'key')} /></Field>
              <Field label={`Rim light ${L.rim.toFixed(1)}`}><input type="range" min={0} max={50} value={Math.round(L.rim * 10)} onInput={(e) => set((x) => void (x.light.rim = Number(e.currentTarget.value) / 10), 'rim')} /></Field>
              <Field label="Key colour"><Color value={L.color} onChange={(v) => set((x) => void (x.light.color = v))} /></Field>
            </div>
          </Section>
        </div>
        <div class="hg-view">
          <canvas ref={view} />
          {status && <div class="hg-status">{status}</div>}
        </div>
        <div class="hg-side">
          <Section title="Display">
            <Field label="Kind">
              <Select value={o.kind} onChange={(v) => set((x) => {
                x.output.kind = v;
                Object.assign(x.output, PRESETS[v][0][1]);
              })} options={KINDS.map(([k, name]) => [k, name] as [HoloOutputKind, string])} />
            </Field>
            <p class="small muted" style={{ marginTop: 0 }}>{KINDS.find((k) => k[0] === o.kind)?.[2]}</p>
            <Field label="Screen">
              <Select value="" onChange={(v) => v && set((x) => void Object.assign(x.output, presets[Number(v)][1]))} options={[['', `${o.width} × ${o.height}`], ...presets.map(([name], i) => [String(i), name] as [string, string])]} />
            </Field>
            <div class="grid2">
              <Field label="Width (px)"><Num value={o.width} min={64} max={8192} step={1} onChange={(v) => set((x) => void (x.output.width = Math.round(v)))} /></Field>
              <Field label="Height (px)"><Num value={o.height} min={64} max={8192} step={1} onChange={(v) => set((x) => void (x.output.height = Math.round(v)))} /></Field>
            </div>
            {o.kind === 'pyramid' && (
              <div>
                <div class="grid2">
                  <Field label="Faces"><Select value={String(o.faces ?? 4)} onChange={(v) => set((x) => void (x.output.faces = Number(v) as 3 | 4))} options={[['4', '4 (square pyramid)'], ['3', '3 (triangular)']]} /></Field>
                  <Field label={`Middle gap ${Math.round((o.gap ?? 0.12) * 100)}%`}><input type="range" min={0} max={50} value={Math.round((o.gap ?? 0.12) * 100)} onInput={(e) => set((x) => void (x.output.gap = Number(e.currentTarget.value) / 100), 'gap')} /></Field>
                </div>
                <Check value={!!o.inward} onChange={(v) => set((x) => void (x.output.inward = v))} label="Screen above the pyramid (tops point in)" />
                <Check value={!!o.mirror} onChange={(v) => set((x) => void (x.output.mirror = v))} label="Mirror each view (if text reads backwards)" />
              </div>
            )}
            {o.kind === 'pepper' && (
              <div>
                <Field label="Turn"><Select value={String(o.rotate ?? 0)} onChange={(v) => set((x) => void (x.output.rotate = Number(v) as 0 | 90 | 180 | 270))} options={[['0', 'None'], ['90', '90°'], ['180', '180°'], ['270', '270°']]} /></Field>
                <Check value={!!o.flipH} onChange={(v) => set((x) => void (x.output.flipH = v))} label="Flip left–right" />
                <Check value={!!o.flipV} onChange={(v) => set((x) => void (x.output.flipV = v))} label="Flip upside down (a screen lying under the glass)" />
              </div>
            )}
            {o.kind === 'fanwall' && (
              <div class="grid2">
                <Field label="Columns"><Num value={o.cols ?? 3} min={1} max={12} step={1} onChange={(v) => set((x) => void (x.output.cols = Math.round(v)))} /></Field>
                <Field label="Rows"><Num value={o.rows ?? 2} min={1} max={12} step={1} onChange={(v) => set((x) => void (x.output.rows = Math.round(v)))} /></Field>
                <Field label={`Gap between fans ${Math.round((o.spacing ?? 0.05) * 100)}%`}><input type="range" min={0} max={50} value={Math.round((o.spacing ?? 0.05) * 100)} onInput={(e) => set((x) => void (x.output.spacing = Number(e.currentTarget.value) / 100), 'sp')} /></Field>
              </div>
            )}
            {o.kind === 'quilt' && (
              <div class="grid2">
                <Field label="View columns"><Num value={o.quiltCols ?? 8} min={1} max={16} step={1} onChange={(v) => set((x) => void (x.output.quiltCols = Math.round(v)))} /></Field>
                <Field label="View rows"><Num value={o.quiltRows ?? 6} min={1} max={16} step={1} onChange={(v) => set((x) => void (x.output.quiltRows = Math.round(v)))} /></Field>
                <Field label="Display aspect"><Num value={o.aspect ?? 0.75} min={0.2} max={4} step={0.05} onChange={(v) => set((x) => void (x.output.aspect = v))} /></Field>
                <Field label="View cone (°)"><Num value={o.cone ?? 40} min={5} max={90} step={1} onChange={(v) => set((x) => void (x.output.cone = v))} /></Field>
              </div>
            )}
          </Section>
          <Section title="Look">
            <div class="grid2">
              <Field label={`Black stays black ${Math.round(look.crush * 100)}`} hint="Pixels darker than this go fully black (no grey glow on the glass)"><input type="range" min={0} max={30} value={Math.round(look.crush * 100)} onInput={(e) => set((x) => void (x.look.crush = Number(e.currentTarget.value) / 100), 'crush')} /></Field>
              <Field label={`Contrast ${look.contrast.toFixed(2)}`}><input type="range" min={50} max={200} value={Math.round(look.contrast * 100)} onInput={(e) => set((x) => void (x.look.contrast = Number(e.currentTarget.value) / 100), 'contrast')} /></Field>
              <Field label={`Brightness ${look.brightness.toFixed(2)}`}><input type="range" min={-50} max={50} value={Math.round(look.brightness * 100)} onInput={(e) => set((x) => void (x.look.brightness = Number(e.currentTarget.value) / 100), 'bright')} /></Field>
              <Field label={`Glow ${look.glow.toFixed(2)}`}><input type="range" min={0} max={100} value={Math.round(look.glow * 100)} onInput={(e) => set((x) => void (x.look.glow = Number(e.currentTarget.value) / 100), 'glow')} /></Field>
              <Field label={`Tint ${Math.round(look.tintAmount * 100)}%`}><input type="range" min={0} max={100} value={Math.round(look.tintAmount * 100)} onInput={(e) => set((x) => void (x.look.tintAmount = Number(e.currentTarget.value) / 100), 'tint')} /></Field>
              <Field label="Tint colour"><Color value={look.tint} onChange={(v) => set((x) => void (x.look.tint = v))} /></Field>
              <Field label={`Scan lines ${Math.round(look.scanlines * 100)}%`}><input type="range" min={0} max={100} value={Math.round(look.scanlines * 100)} onInput={(e) => set((x) => void (x.look.scanlines = Number(e.currentTarget.value) / 100), 'scan')} /></Field>
              <Field label={`Sparkles ${Math.round(look.sparkles * 100)}%`}><input type="range" min={0} max={100} value={Math.round(look.sparkles * 100)} onInput={(e) => set((x) => void (x.look.sparkles = Number(e.currentTarget.value) / 100), 'sparkles')} /></Field>
            </div>
          </Section>
        </div>
      </div>
      {exporting && holo.current && <ExportDialog h={h} holo={holo.current} onClose={() => setExporting(false)} />}
    </div>
  );
}

function CameraPick(p: { value: string; onChange: (v: string) => void }) {
  const [list, setList] = useState<{ id: string; label: string }[]>([]);
  useEffect(() => {
    void import('../../engine/layers/media').then((m) => m.listCameras()).then(setList);
  }, []);
  return (
    <Field label="Camera">
      <Select value={p.value} onChange={p.onChange} options={[['', 'The default camera'], ...list.map((c) => [c.id, c.label] as [string, string])]} />
    </Field>
  );
}

/** Guides on the preview: the pyramid's faces and middle, the fans, the quilt's views. */
function drawGuides(g: CanvasRenderingContext2D, hs: HoloScene, s: number) {
  const o = hs.h.output;
  const [W, H] = outputSize(hs.h);
  g.save();
  g.scale(s, s);
  g.strokeStyle = 'rgba(240,136,62,0.7)';
  g.lineWidth = 1.5 / s;
  g.setLineDash([6 / s, 5 / s]);
  if (o.kind === 'pyramid') {
    const cx = W / 2, cy = H / 2, n = o.faces === 3 ? 3 : 4;
    const R = Math.hypot(W, H);
    for (let k = 0; k < n; k++) {
      // Boundaries between faces, half-way between their directions.
      const th = Math.PI / 2 + (k + 0.5) * ((2 * Math.PI) / n);
      g.beginPath();
      g.moveTo(cx, cy);
      g.lineTo(cx + Math.cos(th) * R, cy + Math.sin(th) * R);
      g.stroke();
    }
    const gap = (o.gap ?? 0.12) * Math.min(W, H);
    g.strokeRect(cx - gap / 2, cy - gap / 2, gap, gap);
  } else if (o.kind === 'fan') {
    g.beginPath();
    g.arc(W / 2, H / 2, Math.min(W, H) / 2, 0, Math.PI * 2);
    g.stroke();
  } else if (o.kind === 'fanwall') {
    for (const f of hs.fanSquares()) {
      g.beginPath();
      g.arc(f.x + f.d / 2, f.y + f.d / 2, f.d / 2, 0, Math.PI * 2);
      g.stroke();
    }
  } else if (o.kind === 'quilt') {
    const cols = o.quiltCols ?? 8, rows = o.quiltRows ?? 6;
    for (let i = 1; i < cols; i++) {
      g.beginPath();
      g.moveTo((W * i) / cols, 0);
      g.lineTo((W * i) / cols, H);
      g.stroke();
    }
    for (let j = 1; j < rows; j++) {
      g.beginPath();
      g.moveTo(0, (H * j) / rows);
      g.lineTo(W, (H * j) / rows);
      g.stroke();
    }
  }
  g.restore();
}

function ExportDialog(p: { h: Hologram; holo: HoloScene; onClose: () => void }) {
  const h = p.h;
  const fanwall = h.output.kind === 'fanwall';
  const [kind, setKind] = useState<'webm' | 'mp4' | 'png' | 'fans'>(fanwall ? 'fans' : 'webm');
  const [seconds, setSeconds] = useState(Math.round(defaultSeconds(p.holo) * 10) / 10);
  const [fps, setFps] = useState(30);
  const [mbps, setMbps] = useState(16);
  const [busy, setBusy] = useState<number | null>(null);
  const [support, setSupport] = useState<{ webm: string | null; mp4: string | null; recorder: boolean } | null>(null);
  const [W, H] = outputSize(h);
  useEffect(() => {
    const [w, hh] = fanwall ? [Math.round(p.holo.fanSquares()[0]?.d ?? 1024), Math.round(p.holo.fanSquares()[0]?.d ?? 1024)] : [W, H];
    videoSupport(w, hh).then(setSupport).catch(() => setSupport({ webm: null, mp4: null, recorder: true }));
  }, []);
  const base = `${h.name.replace(/[^\p{L}\p{N} ._-]+/gu, '').trim() || 'hologram'}${h.output.kind === 'quilt' ? quiltTag(h) : ''}`;
  const video = async (frames: HoloFrames, ext: 'webm' | 'mp4', progress: (f: number) => void): Promise<Blob> => {
    const codec = ext === 'webm' ? support?.webm : support?.mp4;
    return codec ? encodeVideo(frames, ext, codec, mbps, null, progress) : recordVideo(frames, mbps, progress);
  };
  const go = async () => {
    setBusy(0);
    try {
      if (kind === 'png') {
        const f = new HoloFrames(p.holo, fps, 1 / fps);
        const c = await f.next();
        f.dispose();
        const path = await saveFile(`${base}.png`, await canvasPng(c), [{ name: 'PNG', ext: ['png'] }], 'Export picture');
        if (path) toast('Exported the picture', 'ok');
      } else if (kind === 'fans') {
        const { default: JSZip } = await import('jszip');
        const zip = new JSZip();
        const fans = p.holo.fanSquares();
        const ext: 'webm' | 'mp4' = support?.webm ? 'webm' : 'mp4';
        const codec = ext === 'webm' ? support?.webm : support?.mp4;
        let blobs: Blob[];
        if (codec) blobs = await fanVideos(p.holo, fps, seconds, ext, codec, mbps, (x) => setBusy(x));
        else {
          // No frame-by-frame encoder: each fan recorded in turn.
          blobs = [];
          for (let i = 0; i < fans.length; i++) {
            const f = new HoloFrames(p.holo, fps, seconds, fans[i]);
            blobs.push(await video(f, ext, (x) => setBusy((i + x) / fans.length)));
            f.dispose();
          }
        }
        blobs.forEach((blob, i) => {
          const row = Math.floor(i / (h.output.cols ?? 3)) + 1, col = (i % (h.output.cols ?? 3)) + 1;
          zip.file(`${base}-fan-r${row}c${col}.${blob.type.includes('mp4') ? 'mp4' : 'webm'}`, blob);
        });
        const path = await saveFile(`${base}-fans.zip`, await zip.generateAsync({ type: 'blob' }), [{ name: 'ZIP', ext: ['zip'] }], 'Export fan videos');
        if (path) toast(`Exported ${fans.length} fan videos`, 'ok');
      } else {
        const f = new HoloFrames(p.holo, fps, seconds);
        const blob = await video(f, kind, (x) => setBusy(x));
        f.dispose();
        const ext = blob.type.includes('mp4') ? 'mp4' : 'webm';
        const path = await saveFile(`${base}.${ext}`, blob, [{ name: 'Video', ext: [ext] }], 'Export video');
        if (path) toast('Exported the video', 'ok');
      }
      p.onClose();
    } catch (e) {
      errorToast(e);
    } finally {
      setBusy(null);
    }
  };
  const noMp4 = kind === 'mp4' && support && !support.mp4;
  return (
    <Modal title="Export hologram" onClose={() => busy === null && p.onClose()} actions={
      <>
        {busy !== null && <progress class="grow" value={busy} max={1} />}
        <button onClick={p.onClose} disabled={busy !== null}>Cancel</button>
        <button class="primary" disabled={busy !== null || !!noMp4} onClick={() => void go()}>Export…</button>
      </>
    }>
      <Field label="What">
        <Select value={kind} onChange={setKind} options={[
          ...(fanwall ? [['fans', 'One video per fan (.zip)'] as ['fans', string]] : []),
          ['webm', 'Video (.webm)'], ['mp4', 'Video (.mp4)'], ['png', 'Picture of this moment (.png)'],
        ]} />
      </Field>
      {kind !== 'png' && (
        <div class="grid2">
          <Field label="Length (s)"><Num value={seconds} min={0.5} max={600} step={0.5} onChange={setSeconds} /></Field>
          <Field label="Frames per second"><Num value={fps} min={10} max={60} step={1} onChange={(v) => setFps(Math.round(v))} /></Field>
          <Field label="Quality (Mbit/s)"><Num value={mbps} min={2} max={80} step={1} onChange={setMbps} /></Field>
        </div>
      )}
      <p class="small muted">{W} × {H} pixels{h.output.kind === 'quilt' ? `; the file name ends in ${quiltTag(h)} so light-field players know the layout` : ''}{noMp4 ? '. This computer has no MP4 encoder here: choose WebM.' : ''}</p>
    </Modal>
  );
}
