// Tours workspace: virtual tours from 360° panoramas. Import panoramas (one place each), link places with hotspots
// (double-click in the view, or the Point and Area tools), add information, links, sounds from directions and
// exhibit actions; set each place's start view, north and spot on a floor plan; choose the transition, turning by
// itself, touring on its own and the skin (buttons, title, thumbnails, map, compass); preview it as visitors get
// it; export it as a web page (HTML5) or put it in an exhibit scene.

import '../../styles/tour.css';
import { pageZip } from '../web-export';
import { useEffect, useRef, useState } from 'preact/hooks';
import { signal } from '@preact/signals';
import type { Tour, TourHotspot, TourNode, TourSkinElement, TourSound } from '../../shared/model';
import { newId } from '../../shared/model';
import { makeLayer } from '../../shared/defs';
import { assetUrl, saveFile } from '../../shared/api';
import { Check, Color, Field, Num, Range, Select, Tabs, Text, confirmBox, errorToast, promptBox, toast } from '../../ui/kit';
import { assetsOf, doc, scene, update } from '../state';
import { importFiles } from '../media-import';
import { ActionList } from '../actions';
import { TourPlayer, defaultTour, skinPreset } from '../../engine/tour/player';
import { holoRenderer } from '../../engine/holo/holo';
import { wrap180 } from '../../engine/tour/scene';
import { FACES, cubeToEquirect, faceOf, type Face, type FacePixels } from '../../engine/tour/cube';

const tourId = signal('');
const nodeId = signal('');
const hotId = signal('');
const soundId = signal('');
const preview = signal(false);
type EditTool = 'look' | 'point' | 'area' | 'sound';
const editTool = signal<EditTool>('look');

function tours(): Tour[] {
  return doc.value?.tours ?? [];
}

function current(): Tour | null {
  const list = tours();
  return list.find((t) => t.id === tourId.value) ?? list[0] ?? null;
}

function currentNode(t: Tour | null): TourNode | null {
  if (!t) return null;
  return t.nodes.find((n) => n.id === nodeId.value) ?? t.nodes.find((n) => n.id === t.start) ?? t.nodes[0] ?? null;
}

function change(fn: (t: Tour) => void, key = '') {
  const id = current()?.id;
  if (!id) return;
  update((d) => {
    const t = d.tours?.find((x) => x.id === id);
    if (t) fn(t);
  }, key);
}

function changeNode(id: string, fn: (n: TourNode) => void, key = '') {
  change((t) => {
    const n = t.nodes.find((x) => x.id === id);
    if (n) fn(n);
  }, key);
}

function changeHot(nid: string, hid: string, fn: (h: TourHotspot) => void, key = '') {
  changeNode(nid, (n) => {
    const h = n.hotspots.find((x) => x.id === hid);
    if (h) fn(h);
  }, key);
}

function newTour() {
  const t = defaultTour(uniqueName('Tour'), newId('TR'));
  update((d) => void (d.tours ??= []).push(t));
  tourId.value = t.id;
  nodeId.value = '';
}

const uniqueName = (base: string) => {
  const names = new Set(tours().map((s) => s.name));
  if (!names.has(base)) return base;
  for (let i = 2; ; i++) if (!names.has(`${base} ${i}`)) return `${base} ${i}`;
};

/** Panoramas from files: a place for each. */
async function importPanoramas() {
  const input = document.createElement('input');
  input.type = 'file';
  input.multiple = true;
  input.accept = 'image/*,video/*';
  input.onchange = async () => {
    const files = [...(input.files ?? [])];
    if (!files.length) return;
    try {
      const added = await importFiles(files);
      addPlaces(added.map((a) => a.id));
    } catch (e) {
      errorToast(e);
    }
  };
  input.click();
}

/** Six cube faces → one panorama (a place). Faces by their names (front/right/back/left/up/down, f/r/b/l/u/d…),
 *  otherwise in the order chosen. */
async function importCube() {
  const input = document.createElement('input');
  input.type = 'file';
  input.multiple = true;
  input.accept = 'image/*';
  input.onchange = async () => {
    const files = [...(input.files ?? [])];
    if (files.length !== 6) return void toast('Choose the six cube faces (front, right, back, left, up, down)', 'warn');
    try {
      const named = files.map((f) => faceOf(f.name));
      const byName = new Set(named).size === 6 && !named.includes(null);
      const faces = {} as Record<Face, FacePixels>;
      let size = 0;
      for (let i = 0; i < 6; i++) {
        const bmp = await createImageBitmap(files[i]);
        if (bmp.width !== bmp.height) throw new Error(`${files[i].name} is not square`);
        size ||= bmp.width;
        const c = document.createElement('canvas');
        c.width = c.height = size;
        const g = c.getContext('2d', { willReadFrequently: true })!;
        g.drawImage(bmp, 0, 0, size, size);
        faces[byName ? named[i]! : FACES[i]] = { data: g.getImageData(0, 0, size, size).data, size };
      }
      const w = Math.min(8192, size * 4);
      const px = cubeToEquirect(faces, w);
      const c = document.createElement('canvas');
      c.width = w;
      c.height = w / 2;
      c.getContext('2d')!.putImageData(new ImageData(px as unknown as Uint8ClampedArray<ArrayBuffer>, w, w / 2), 0, 0);
      const blob = await new Promise<Blob>((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error('Could not make the panorama'))), 'image/jpeg', 0.92));
      const base = files[0].name.replace(/[_ -]*(front|f|0)?\.[a-z0-9]+$/i, '') || 'cube';
      const added = await importFiles([new File([blob], `${base}-360.jpg`, { type: 'image/jpeg' })]);
      addPlaces(added.map((a) => a.id));
    } catch (e) {
      errorToast(e);
    }
  };
  input.click();
}

function addPlaces(assets: string[]) {
  if (!current()) newTour();
  const made: TourNode[] = assets.map((a) => ({
    id: newId('TN'), title: (doc.value?.assets[a]?.name ?? 'Place').replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' '), asset: a, view: { pan: 0, tilt: 0, fov: 70 }, north: 0, hotspots: [],
  }));
  change((t) => {
    t.nodes.push(...made);
    if (!t.start) t.start = made[0]?.id ?? '';
  });
  if (made[0]) nodeId.value = made[0].id;
}

export function TourWorkspace() {
  const t = current();
  if (!t) return <NoTour />;
  return <Editor key={t.id} />;
}

function NoTour() {
  const panos = assetsOf('image').filter((a) => a.width && a.height && Math.abs(a.width / a.height - 2) < 0.05);
  return (
    <div class="empty" style={{ maxWidth: '860px', margin: '40px auto', textAlign: 'left' }}>
      <h2>Virtual tours</h2>
      <p>360° panoramas (equirectangular pictures or videos, twice as wide as high), one for each place, linked by hotspots visitors tap. Add information, sounds that come from a direction, a floor plan with a radar, and buttons; play it in a scene or export it as a web page.</p>
      <div class="row" style={{ gap: '8px' }}>
        <button class="primary" onClick={() => void importPanoramas()}>Import panoramas…</button>
        <button onClick={() => newTour()}>Empty tour</button>
        {panos.length > 0 && <button onClick={() => addPlaces(panos.map((a) => a.id))}>Use the {panos.length} panorama{panos.length === 1 ? '' : 's'} in Media</button>}
      </div>
    </div>
  );
}

function Editor() {
  const t = current()!;
  const node = currentNode(t);
  const canvas = useRef<HTMLCanvasElement>(null);
  const player = useRef<TourPlayer | null>(null);
  const area = useRef<[number, number][]>([]);
  const dragHot = useRef<string | null>(null);
  const [, setTick] = useState(0);

  // One player for editing, another (with the skin) for the preview.
  const make = (skin: boolean) => {
    player.current?.dispose();
    const ex = () => doc.value;
    player.current = new TourPlayer(current()!, {
      source: (a) => {
        const asset = ex()?.assets[a];
        return asset ? { url: assetUrl(asset), video: asset.kind === 'video' } : null;
      },
      url: (a) => (ex()?.assets[a] ? assetUrl(ex()!.assets[a]) : null),
      asset: (a) => ex()?.assets[a],
      open: (url) => void window.open(url, '_blank', 'noopener'),
      act: (actions) => toast(`Exhibit actions: ${actions.map((x) => x.type).join(', ') || 'none'}`),
    }, { skin, showAll: !skin, selected: () => hotId.value, intro: skin });
    if (nodeId.value) player.current.go(nodeId.value, undefined, true);
  };
  if (!player.current) make(preview.value);

  useEffect(() => {
    make(preview.value);
  }, [preview.value]);

  // Edits show at once; the place shown follows the list.
  const p = player.current!;
  if (p.tour !== t) p.setTour(t);
  if (!preview.value && node && p.node.id !== node.id) p.go(node.id, undefined, true);

  useEffect(() => {
    let raf = 0;
    let n = 0;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const c = canvas.current;
      const pl = player.current;
      if (!c || !pl) return;
      const r = c.getBoundingClientRect();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = Math.max(1, Math.round(r.width * dpr)), h = Math.max(1, Math.round(r.height * dpr));
      if (c.width !== w || c.height !== h) {
        c.width = w;
        c.height = h;
      }
      if (preview.value) pl.update();
      const g = c.getContext('2d')!;
      pl.draw(g, w, h, holoRenderer());
      if (!preview.value) drawEditing(g, pl, w, h, dpr);
      // In the preview the place changes by itself: follow it in the list.
      if (preview.value && pl.node.id !== nodeId.value && ++n % 10 === 0) nodeId.value = pl.node.id;
      if (++n % 15 === 0) setTick((x) => x + 1);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      player.current?.dispose();
      player.current = null;
    };
  }, []);

  /** Sounds and the area being drawn. */
  const drawEditing = (g: CanvasRenderingContext2D, pl: TourPlayer, w: number, h: number, dpr: number) => {
    const nd = pl.node;
    for (const s of nd.sounds ?? []) {
      const q = pl.scene.project(s.pan, s.tilt, w, h);
      if (!q) continue;
      g.save();
      g.fillStyle = soundId.value === s.id ? '#d29922' : 'rgba(210,153,34,0.75)';
      g.beginPath();
      g.arc(q[0], q[1], 16 * dpr, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = '#0d1117';
      g.font = `${16 * dpr}px sans-serif`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText('♪', q[0], q[1]);
      g.restore();
    }
    const pts = area.current;
    if (pts.length) {
      g.save();
      g.strokeStyle = '#58a6ff';
      g.fillStyle = 'rgba(88,166,255,0.2)';
      g.lineWidth = 2 * dpr;
      g.beginPath();
      let any = false;
      for (const [pan, tilt] of pts) {
        const q = pl.scene.project(pan, tilt, w, h);
        if (!q) continue;
        if (any) g.lineTo(q[0], q[1]);
        else g.moveTo(q[0], q[1]);
        any = true;
      }
      g.stroke();
      for (const [pan, tilt] of pts) {
        const q = pl.scene.project(pan, tilt, w, h);
        if (q) g.fillRect(q[0] - 4 * dpr, q[1] - 4 * dpr, 8 * dpr, 8 * dpr);
      }
      g.restore();
    }
    // The middle of the view (for “Set start view” and “North here”).
    g.strokeStyle = 'rgba(255,255,255,0.5)';
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(w / 2 - 10 * dpr, h / 2);
    g.lineTo(w / 2 + 10 * dpr, h / 2);
    g.moveTo(w / 2, h / 2 - 10 * dpr);
    g.lineTo(w / 2, h / 2 + 10 * dpr);
    g.stroke();
  };

  const at = (e: PointerEvent | MouseEvent): [number, number] => {
    const c = canvas.current!;
    const r = c.getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * c.width, ((e.clientY - r.top) / r.height) * c.height];
  };

  const finishArea = () => {
    const pts = area.current;
    area.current = [];
    if (pts.length < 3 || !node) return;
    const h: TourHotspot = { id: newId('TH'), kind: 'polygon', title: 'Area', pan: pts[0][0], tilt: pts[0][1], points: pts, action: { type: 'info' } };
    changeNode(node.id, (n) => void n.hotspots.push(h));
    hotId.value = h.id;
    soundId.value = '';
  };

  const onDown = (e: PointerEvent) => {
    const pl = player.current!;
    const c = canvas.current!;
    c.setPointerCapture(e.pointerId);
    const [x, y] = at(e);
    if (!preview.value && node) {
      const tool = editTool.value;
      if (tool === 'point' || tool === 'sound') {
        const [pan, tilt] = pl.scene.unproject(x, y, c.width, c.height);
        if (tool === 'point') addPoint(node, pan, tilt);
        else {
          const s: TourSound = { id: newId('TS'), asset: assetsOf('audio')[0]?.id ?? '', pan, tilt, volume: 1, focus: 0.6, loop: true };
          changeNode(node.id, (n) => void (n.sounds ??= []).push(s));
          soundId.value = s.id;
          hotId.value = '';
        }
        editTool.value = 'look';
        return;
      }
      if (tool === 'area') {
        const pt = pl.scene.unproject(x, y, c.width, c.height);
        // A double-click adds the same corner twice.
        const last = area.current[area.current.length - 1];
        if (!last || Math.hypot(wrap180(pt[0] - last[0]), pt[1] - last[1]) > 0.3) area.current = [...area.current, pt];
        return;
      }
      const hs = pl.hotspotAt(x, y);
      if (hs) {
        hotId.value = hs.id;
        soundId.value = '';
        if (hs.kind === 'point') dragHot.current = hs.id;
        return;
      }
      const snd = (node.sounds ?? []).find((s) => {
        const q = pl.scene.project(s.pan, s.tilt, c.width, c.height);
        return q && Math.hypot(q[0] - x, q[1] - y) < 18;
      });
      if (snd) {
        soundId.value = snd.id;
        hotId.value = '';
        return;
      }
    }
    pl.pointer('down', x, y, e.pointerId);
  };
  const onMove = (e: PointerEvent) => {
    const pl = player.current!;
    const c = canvas.current!;
    const [x, y] = at(e);
    if (dragHot.current && node) {
      const [pan, tilt] = pl.scene.unproject(x, y, c.width, c.height);
      changeHot(node.id, dragHot.current, (h) => {
        h.pan = Math.round(pan * 10) / 10;
        h.tilt = Math.round(tilt * 10) / 10;
      }, `move:${dragHot.current}`);
      return;
    }
    pl.pointer('move', x, y, e.pointerId);
  };
  const onUp = (e: PointerEvent) => {
    const [x, y] = at(e);
    if (dragHot.current) {
      dragHot.current = null;
      return;
    }
    player.current?.pointer('up', x, y, e.pointerId);
  };

  const addPoint = (n: TourNode, pan: number, tilt: number) => {
    const next = t.nodes[(t.nodes.indexOf(n) + 1) % t.nodes.length];
    const h: TourHotspot = {
      id: newId('TH'), kind: 'point', title: next && next.id !== n.id ? next.title : 'Information', pan: Math.round(pan * 10) / 10, tilt: Math.round(tilt * 10) / 10,
      action: next && next.id !== n.id ? { type: 'node', node: next.id } : { type: 'info' },
    };
    changeNode(n.id, (x) => void x.hotspots.push(h));
    hotId.value = h.id;
    soundId.value = '';
  };

  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const tg = e.target as HTMLElement | null;
      if (tg?.closest?.('input,textarea,select,[contenteditable]') || document.querySelector('.modal-back')) return;
      if (editTool.value === 'area' && e.key === 'Enter') {
        finishArea();
        return;
      }
      if (e.key === 'Escape') {
        area.current = [];
        editTool.value = 'look';
        hotId.value = soundId.value = '';
        return;
      }
      if ((e.key === 'Delete' || e.key === 'Backspace') && node) {
        if (hotId.value) {
          const id = hotId.value;
          changeNode(node.id, (n) => void (n.hotspots = n.hotspots.filter((h) => h.id !== id)));
          hotId.value = '';
        } else if (soundId.value) {
          const id = soundId.value;
          changeNode(node.id, (n) => void (n.sounds = n.sounds?.filter((s) => s.id !== id)));
          soundId.value = '';
        }
        return;
      }
      if (player.current?.key(e.key)) e.preventDefault();
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, [node?.id]);

  const addToScene = () => {
    const sc = scene.value;
    if (!sc) return toast('Open a scene in Screens first', 'warn');
    const l = makeLayer('tour', 0, 0);
    Object.assign(l, { x: 0, y: 0, w: sc.width, h: sc.height, name: t.name });
    l.props.tour = t.id;
    update((d) => void d.scenes.find((x) => x.id === sc.id)?.layers.push(l));
    toast(`Added to the scene “${sc.name}”`);
  };

  const pl = player.current;
  return (
    <div class="tr-ws">
      <div class="tr-top">
        <select value={t.id} onChange={(e) => {
          tourId.value = e.currentTarget.value;
          nodeId.value = hotId.value = soundId.value = '';
        }}>
          {tours().map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
        </select>
        <button onClick={() => newTour()}>+ New</button>
        <button onClick={async () => {
          const n = await promptBox('Rename tour', t.name);
          if (n?.trim()) change((x) => void (x.name = n.trim()));
        }}>Rename</button>
        <button class="danger" onClick={async () => {
          if (!(await confirmBox('Delete tour', `Delete “${t.name}”? Its panoramas stay in Media.`, 'Delete', true))) return;
          update((d) => void (d.tours = d.tours?.filter((x) => x.id !== t.id)));
          tourId.value = '';
        }}>Delete</button>
        <span class="grow" />
        <button onClick={() => void importPanoramas()}>Import panoramas…</button>
        <button title="Six square pictures: front, right, back, left, up, down" onClick={() => void importCube()}>Cube faces…</button>
        <button class={preview.value ? 'blue' : ''} title="As visitors get it (with the skin)" onClick={() => (preview.value = !preview.value)}>{preview.value ? 'Editing ✕' : 'Preview'}</button>
        <button title="A web page: put the folder on any web server" onClick={() => void exportTour(t).catch(errorToast)}>Export web page…</button>
        <button class="primary" onClick={addToScene}>Add to scene</button>
      </div>
      <div class="tr-main">
        <div class="tr-nodes">
          {t.nodes.map((n) => (
            <div key={n.id} class={`tr-node${node?.id === n.id ? ' on' : ''}`} draggable onClick={() => {
              nodeId.value = n.id;
              hotId.value = soundId.value = '';
              player.current?.go(n.id, undefined, true);
            }}
              onDragStart={(e) => e.dataTransfer?.setData('application/x-oex-node', n.id)}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                const from = e.dataTransfer?.getData('application/x-oex-node');
                if (!from || from === n.id) return;
                change((x) => {
                  const i = x.nodes.findIndex((y) => y.id === from);
                  const moved = x.nodes.splice(i, 1)[0];
                  x.nodes.splice(x.nodes.findIndex((y) => y.id === n.id), 0, moved);
                });
              }}>
              <Thumb player={pl} node={n} />
              <div class="tr-node-title">{t.start === n.id && <span title="Start">★ </span>}{n.title}</div>
              <div class="muted small">{n.hotspots.length} hotspot{n.hotspots.length === 1 ? '' : 's'}</div>
            </div>
          ))}
          {!t.nodes.length && <p class="hint">Import panoramas to add places.</p>}
        </div>
        <div class="tr-stage">
          <canvas ref={canvas} class={`tr-canvas tool-${editTool.value}`} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}
            onWheel={(e) => {
              e.preventDefault();
              player.current?.wheel(e.deltaY);
            }}
            onDblClick={(e) => {
              if (!preview.value && editTool.value === 'area') {
                finishArea();
                return;
              }
              if (preview.value || !node || editTool.value !== 'look') return;
              const c = canvas.current!;
              const [x, y] = at(e);
              if (player.current?.hotspotAt(x, y)) return;
              const [pan, tilt] = player.current!.scene.unproject(x, y, c.width, c.height);
              addPoint(node, pan, tilt);
            }} />
          {!preview.value && node && (
            <div class="tr-tools">
              {([['look', '✥ Look'], ['point', '◉ Point'], ['area', '⬠ Area'], ['sound', '♪ Sound']] as [EditTool, string][]).map(([k, l]) => (
                <button key={k} class={`small${editTool.value === k ? ' blue' : ''}`} title={k === 'area' ? 'Click corners; double-click or Enter to finish' : k === 'point' ? 'Click to add a hotspot (or double-click in Look)' : k === 'sound' ? 'Click where a sound comes from' : 'Drag to look round'} onClick={() => {
                  area.current = [];
                  editTool.value = k;
                }}>{l}</button>
              ))}
              <span class="tr-sep" />
              <button class="small" title="Visitors start here looking this way" onClick={() => pl && changeNode(node.id, (n) => void (n.view = { pan: Math.round(pl.view.pan * 10) / 10, tilt: Math.round(pl.view.tilt * 10) / 10, fov: Math.round(pl.view.fov) }))}>Set start view</button>
              <button class="small" title="North is where the middle of the view points" onClick={() => pl && changeNode(node.id, (n) => void (n.north = Math.round(pl.view.pan)))}>North here</button>
              {pl && <span class="small muted mono">{Math.round(wrap180(pl.view.pan))}°, {Math.round(pl.view.tilt)}°, {Math.round(pl.view.fov)}°</span>}
            </div>
          )}
        </div>
        <div class="tr-side"><Side t={t} node={node} /></div>
      </div>
    </div>
  );
}

function Thumb(p: { player: TourPlayer | null; node: TourNode }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [n, setN] = useState(0);
  useEffect(() => {
    const th = p.player?.thumb(p.node);
    if (th && ref.current) {
      ref.current.getContext('2d')!.drawImage(th, 0, 0, ref.current.width, ref.current.height);
      return;
    }
    const tm = setTimeout(() => setN((x) => x + 1), 400);
    return () => clearTimeout(tm);
  }, [n, p.node.asset, p.node.view.pan, p.player]);
  return <canvas ref={ref} width={192} height={108} class="tr-thumb" />;
}

function Side(p: { t: Tour; node: TourNode | null }) {
  const [tab, setTab] = useState<'place' | 'tour' | 'skin' | 'plans'>('place');
  const node = p.node;
  const hot = node?.hotspots.find((h) => h.id === hotId.value) ?? null;
  const snd = node?.sounds?.find((s) => s.id === soundId.value) ?? null;
  if (hot && node) return <HotspotPanel t={p.t} node={node} h={hot} />;
  if (snd && node) return <SoundPanel node={node} s={snd} />;
  return (
    <div>
      <Tabs value={tab} onChange={setTab} tabs={[['place', 'Place'], ['tour', 'Tour'], ['skin', 'Skin'], ['plans', 'Floor plans']]} />
      <div class="tr-panel">
        {tab === 'place' && (node ? <NodePanel t={p.t} node={node} /> : <p class="hint">No place yet.</p>)}
        {tab === 'tour' && <TourPanel t={p.t} />}
        {tab === 'skin' && <SkinPanel t={p.t} />}
        {tab === 'plans' && <PlansPanel t={p.t} />}
      </div>
    </div>
  );
}

function NodePanel(p: { t: Tour; node: TourNode }) {
  const n = p.node;
  const set = (fn: (x: TourNode) => void, key = '') => changeNode(n.id, fn, key ? `${n.id}:${key}` : '');
  const media = [...assetsOf('image'), ...assetsOf('video')];
  const sounds = assetsOf('audio');
  return (
    <div>
      <Field label="Title"><Text value={n.title} onChange={(v) => set((x) => void (x.title = v))} /></Field>
      <Field label="About this place"><textarea class="tr-text" value={n.description ?? ''} onInput={(e) => set((x) => void (x.description = e.currentTarget.value || undefined), 'desc')} onKeyDown={(e) => e.stopPropagation()} /></Field>
      <Field label="Panorama (2:1 picture or 360° video)"><Select value={n.asset} onChange={(v) => set((x) => void (x.asset = v))} options={media.map((a) => [a.id, a.name] as [string, string])} /></Field>
      <div class="row" style={{ gap: '6px' }}>
        <button class="small" disabled={p.t.start === n.id} onClick={() => change((t) => void (t.start = n.id))}>{p.t.start === n.id ? '★ The start' : 'Make it the start'}</button>
        <button class="small danger" onClick={async () => {
          if (!(await confirmBox('Remove place', `Remove “${n.title}” and its hotspots?`, 'Remove', true))) return;
          change((t) => {
            t.nodes = t.nodes.filter((x) => x.id !== n.id);
            if (t.start === n.id) t.start = t.nodes[0]?.id ?? '';
            for (const o of t.nodes) o.hotspots = o.hotspots.filter((h) => !(h.action.type === 'node' && h.action.node === n.id));
          });
          nodeId.value = '';
        }}>Remove</button>
      </div>
      <h4>Start view (degrees)</h4>
      <div class="grid3">
        <Field label="Pan"><Num value={n.view.pan} min={-180} max={180} step={1} onChange={(v) => set((x) => void (x.view = { ...x.view, pan: v }))} /></Field>
        <Field label="Tilt"><Num value={n.view.tilt} min={-90} max={90} step={1} onChange={(v) => set((x) => void (x.view = { ...x.view, tilt: v }))} /></Field>
        <Field label="Field of view"><Num value={n.view.fov} min={10} max={140} step={1} onChange={(v) => set((x) => void (x.view = { ...x.view, fov: v }))} /></Field>
      </div>
      <Field label="North (pan)"><Num value={n.north ?? 0} min={-180} max={180} step={1} onChange={(v) => set((x) => void (x.north = v))} /></Field>
      <h4>Limits</h4>
      <div class="grid2">
        <Field label="Zoom in to (°)"><Num value={n.limits?.fovMin ?? 15} min={5} max={140} onChange={(v) => set((x) => void (x.limits = { ...x.limits, fovMin: v }))} /></Field>
        <Field label="Zoom out to (°)"><Num value={n.limits?.fovMax ?? 120} min={10} max={170} onChange={(v) => set((x) => void (x.limits = { ...x.limits, fovMax: v }))} /></Field>
        <Field label="Lowest tilt"><Num value={n.limits?.tiltMin ?? -90} min={-90} max={90} onChange={(v) => set((x) => void (x.limits = { ...x.limits, tiltMin: v }))} /></Field>
        <Field label="Highest tilt"><Num value={n.limits?.tiltMax ?? 90} min={-90} max={90} onChange={(v) => set((x) => void (x.limits = { ...x.limits, tiltMax: v }))} /></Field>
      </div>
      <Check value={n.limits?.panMin !== undefined} onChange={(v) => set((x) => void (x.limits = { ...x.limits, panMin: v ? -90 : undefined, panMax: v ? 90 : undefined }))} label="Partial panorama (limit pan)" />
      {n.limits?.panMin !== undefined && (
        <div class="grid2">
          <Field label="Pan from"><Num value={n.limits.panMin} min={-180} max={180} onChange={(v) => set((x) => void (x.limits = { ...x.limits, panMin: v }))} /></Field>
          <Field label="Pan to"><Num value={n.limits.panMax ?? 90} min={-180} max={180} onChange={(v) => set((x) => void (x.limits = { ...x.limits, panMax: v }))} /></Field>
        </div>
      )}
      <h4>Background sound</h4>
      <div class="grid2">
        <Field label="Sound"><Select value={n.ambient?.asset ?? ''} onChange={(v) => set((x) => void (x.ambient = v ? { asset: v, volume: x.ambient?.volume ?? 0.6 } : undefined))} options={[['', '(none)'], ...sounds.map((a) => [a.id, a.name] as [string, string])]} /></Field>
        {n.ambient && <Field label={`Volume ${Math.round(n.ambient.volume * 100)} %`}><Range value={n.ambient.volume} min={0} max={1} step={0.01} onChange={(v) => set((x) => void (x.ambient = { ...x.ambient!, volume: v }), 'amb')} /></Field>}
      </div>
      <p class="hint">Double-click in the view to add a hotspot; Area draws a region; Sound places a sound that comes from a direction. Drag hotspots to move them; Delete removes the selected one.</p>
    </div>
  );
}

function HotspotPanel(p: { t: Tour; node: TourNode; h: TourHotspot }) {
  const h = p.h;
  const set = (fn: (x: TourHotspot) => void, key = '') => changeHot(p.node.id, h.id, fn, key ? `${h.id}:${key}` : '');
  const a = h.action;
  const images = assetsOf('image'), videos = assetsOf('video'), sounds = assetsOf('audio');
  return (
    <div class="tr-panel">
      <div class="row"><b class="grow">{h.kind === 'polygon' ? 'Area hotspot' : 'Hotspot'}</b><button class="ghost small" onClick={() => (hotId.value = '')}>✕</button></div>
      <Field label="Title"><Text value={h.title} onChange={(v) => set((x) => void (x.title = v))} /></Field>
      <Field label="What it does">
        <Select value={a.type} onChange={(v) => set((x) => {
          x.action = v === 'node' ? { type: 'node', node: p.t.nodes.find((n) => n.id !== p.node.id)?.id ?? '' } : v === 'url' ? { type: 'url', url: 'https://' } : v === 'sound' ? { type: 'sound', asset: sounds[0]?.id ?? '' } : v === 'exhibit' ? { type: 'exhibit', actions: [] } : v === 'none' ? { type: 'none' } : { type: 'info' };
        })} options={[['node', 'Go to another place'], ['info', 'Show information'], ['url', 'Open a web link'], ['sound', 'Play a sound'], ['exhibit', 'Exhibit actions'], ['none', 'Nothing (a label)']]} />
      </Field>
      {a.type === 'node' && (
        <>
          <Field label="Place"><Select value={a.node} onChange={(v) => set((x) => void (x.action = { ...a, node: v }))} options={p.t.nodes.filter((n) => n.id !== p.node.id).map((n) => [n.id, n.title] as [string, string])} /></Field>
          <Field label="Arrive looking">
            <Select value={a.view === 'keep' ? 'keep' : a.view ? 'set' : 'start'} onChange={(v) => set((x) => void (x.action = { ...a, view: v === 'keep' ? 'keep' : v === 'set' ? { pan: 0, tilt: 0, fov: 70 } : undefined }))} options={[['start', 'At its start view'], ['keep', 'The same way (by north)'], ['set', 'This way…']]} />
          </Field>
          {a.view && a.view !== 'keep' && (
            <div class="grid3">
              <Field label="Pan"><Num value={a.view.pan} min={-180} max={180} onChange={(v) => set((x) => void (x.action = { ...a, view: { ...(a.view as any), pan: v } }))} /></Field>
              <Field label="Tilt"><Num value={a.view.tilt} min={-90} max={90} onChange={(v) => set((x) => void (x.action = { ...a, view: { ...(a.view as any), tilt: v } }))} /></Field>
              <Field label="Fov"><Num value={a.view.fov} min={10} max={140} onChange={(v) => set((x) => void (x.action = { ...a, view: { ...(a.view as any), fov: v } }))} /></Field>
            </div>
          )}
        </>
      )}
      {a.type === 'info' && (
        <>
          <Field label="Text"><textarea class="tr-text" value={h.text ?? ''} onInput={(e) => set((x) => void (x.text = e.currentTarget.value || undefined), 'text')} onKeyDown={(e) => e.stopPropagation()} /></Field>
          <Field label="Picture"><Select value={a.image ?? ''} onChange={(v) => set((x) => void (x.action = { ...a, image: v || undefined }))} options={[['', '(none)'], ...images.map((x) => [x.id, x.name] as [string, string])]} /></Field>
          <Field label="Video"><Select value={a.video ?? ''} onChange={(v) => set((x) => void (x.action = { ...a, video: v || undefined }))} options={[['', '(none)'], ...videos.map((x) => [x.id, x.name] as [string, string])]} /></Field>
        </>
      )}
      {a.type === 'url' && <Field label="Address"><Text mono value={a.url} onChange={(v) => set((x) => void (x.action = { type: 'url', url: v.trim() }))} /></Field>}
      {a.type === 'sound' && <Field label="Sound"><Select value={a.asset} onChange={(v) => set((x) => void (x.action = { type: 'sound', asset: v }))} options={sounds.map((x) => [x.id, x.name] as [string, string])} /></Field>}
      {a.type === 'exhibit' && <ActionList actions={a.actions} onChange={(acts) => set((x) => void (x.action = { type: 'exhibit', actions: acts }))} empty="Go to a scene, set a variable, switch an output …" />}
      <h4>Look</h4>
      {h.kind === 'point' && (
        <div class="grid2">
          <Field label="Icon"><Select value={h.style?.icon ?? (a.type === 'node' ? 'arrow' : a.type === 'info' ? 'info' : 'dot')} onChange={(v) => set((x) => void (x.style = { ...x.style, icon: v }))} options={[['arrow', 'Arrow'], ['info', 'Information'], ['dot', 'Dot'], ['image', 'Picture'], ['none', 'None (invisible)']]} /></Field>
          <Field label="Size (px)"><Num value={h.style?.size ?? 56} min={16} max={300} onChange={(v) => set((x) => void (x.style = { ...x.style, size: v }))} /></Field>
          {h.style?.icon === 'image' && <Field label="Picture"><Select value={h.style.image ?? ''} onChange={(v) => set((x) => void (x.style = { ...x.style, image: v || undefined }))} options={[['', '(choose)'], ...images.map((x) => [x.id, x.name] as [string, string])]} /></Field>}
        </div>
      )}
      <div class="grid2">
        <Field label="Colour"><Color value={h.style?.color ?? p.t.skin.accent} onChange={(v) => set((x) => void (x.style = { ...x.style, color: v }))} /></Field>
        <Field label="Title shows"><Select value={h.style?.label ?? 'hover'} onChange={(v) => set((x) => void (x.style = { ...x.style, label: v }))} options={[['hover', 'On hover'], ['always', 'Always'], ['never', 'Never']]} /></Field>
      </div>
      {h.kind === 'point' && (
        <div class="grid2">
          <Field label="Pan"><Num value={h.pan} min={-180} max={180} step={0.5} onChange={(v) => set((x) => void (x.pan = v))} /></Field>
          <Field label="Tilt"><Num value={h.tilt} min={-90} max={90} step={0.5} onChange={(v) => set((x) => void (x.tilt = v))} /></Field>
        </div>
      )}
      <button class="danger" onClick={() => {
        changeNode(p.node.id, (n) => void (n.hotspots = n.hotspots.filter((x) => x.id !== h.id)));
        hotId.value = '';
      }}>Delete hotspot</button>
    </div>
  );
}

function SoundPanel(p: { node: TourNode; s: TourSound }) {
  const s = p.s;
  const set = (fn: (x: TourSound) => void, key = '') => changeNode(p.node.id, (n) => {
    const x = n.sounds?.find((y) => y.id === s.id);
    if (x) fn(x);
  }, key ? `${s.id}:${key}` : '');
  return (
    <div class="tr-panel">
      <div class="row"><b class="grow">Sound from a direction</b><button class="ghost small" onClick={() => (soundId.value = '')}>✕</button></div>
      <Field label="Sound"><Select value={s.asset} onChange={(v) => set((x) => void (x.asset = v))} options={[['', '(choose)'], ...assetsOf('audio').map((a) => [a.id, a.name] as [string, string])]} /></Field>
      <Field label={`Volume ${Math.round(s.volume * 100)} %`}><Range value={s.volume} min={0} max={1} step={0.01} onChange={(v) => set((x) => void (x.volume = v), 'vol')} /></Field>
      <Field label={`Heard mostly towards it ${Math.round(s.focus * 100)} %`}><Range value={s.focus} min={0} max={1} step={0.01} onChange={(v) => set((x) => void (x.focus = v), 'focus')} /></Field>
      <Check value={s.loop} onChange={(v) => set((x) => void (x.loop = v))} label="Loop" />
      <div class="grid2">
        <Field label="Pan"><Num value={s.pan} min={-180} max={180} onChange={(v) => set((x) => void (x.pan = v))} /></Field>
        <Field label="Tilt"><Num value={s.tilt} min={-90} max={90} onChange={(v) => set((x) => void (x.tilt = v))} /></Field>
      </div>
      <button class="danger" onClick={() => {
        changeNode(p.node.id, (n) => void (n.sounds = n.sounds?.filter((x) => x.id !== s.id)));
        soundId.value = '';
      }}>Delete sound</button>
    </div>
  );
}

function TourPanel(p: { t: Tour }) {
  const t = p.t;
  return (
    <div>
      <Field label="Start"><Select value={t.start} onChange={(v) => change((x) => void (x.start = v))} options={t.nodes.map((n) => [n.id, n.title] as [string, string])} /></Field>
      <div class="grid2">
        <Field label="Projection"><Select value={t.projection ?? 'rectilinear'} onChange={(v) => change((x) => void (x.projection = v === 'rectilinear' ? undefined : v))} options={[['rectilinear', 'Normal'], ['stereographic', 'Little planet (stereographic)'], ['fisheye', 'Fisheye']]} /></Field>
        <Field label="Intro"><Select value={t.intro ?? 'none'} onChange={(v) => change((x) => void (x.intro = v === 'none' ? undefined : v))} options={[['none', 'None'], ['little-planet', 'Little planet unrolls']]} /></Field>
      </div>
      <h4>Going between places</h4>
      <div class="grid2">
        <Field label="Transition"><Select value={t.transition.kind} onChange={(v) => change((x) => void (x.transition.kind = v))} options={[['cross', 'Cross-fade'], ['zoom', 'Zoom in, then cross-fade'], ['fade', 'Fade through a colour'], ['cut', 'Cut']]} /></Field>
        <Field label="Takes (s)"><Num value={t.transition.duration} min={0.05} max={10} step={0.1} onChange={(v) => change((x) => void (x.transition.duration = v))} /></Field>
      </div>
      {t.transition.kind === 'fade' && <Field label="Colour"><Color value={t.transition.color ?? '#000000'} onChange={(v) => change((x) => void (x.transition.color = v))} /></Field>}
      <h4>When nobody is there</h4>
      <div class="grid2">
        <Field label="Turns (°/s; 0 no)"><Num value={t.autorotate.speed} min={-90} max={90} step={0.5} onChange={(v) => change((x) => void (x.autorotate.speed = v))} /></Field>
        <Field label="After (s)"><Num value={t.autorotate.delay} min={0} max={3600} onChange={(v) => change((x) => void (x.autorotate.delay = v))} /></Field>
      </div>
      <Check value={t.autorotate.tour} onChange={(v) => change((x) => void (x.autorotate.tour = v))} label="Tours on its own (next place in turn)" />
      {t.autorotate.tour && <Field label="Stays at each place (s)"><Num value={t.autorotate.dwell} min={2} max={3600} onChange={(v) => change((x) => void (x.autorotate.dwell = v))} /></Field>}
      <Field label="Back to the start after (s; 0 never)"><Num value={t.resetAfter ?? 0} min={0} max={36000} onChange={(v) => change((x) => void (x.resetAfter = v))} /></Field>
      <h4>Controls</h4>
      <Check value={t.controls.inertia} onChange={(v) => change((x) => void (x.controls.inertia = v))} label="Keeps turning a little after a drag" />
      <Check value={!!t.controls.invert} onChange={(v) => change((x) => void (x.controls.invert = v || undefined))} label="Drag moves the view, not the picture" />
      <Check value={t.controls.gyro} onChange={(v) => change((x) => void (x.controls.gyro = v))} label="Phones and tablets: look by turning (web page)" />
      <Check value={t.controls.vr} onChange={(v) => change((x) => void (x.controls.vr = v))} label="VR headsets (web page)" />
    </div>
  );
}

const ANCHORS: [TourSkinElement['anchor'], string][] = [['tl', 'Top left'], ['tc', 'Top'], ['tr', 'Top right'], ['ml', 'Left'], ['mc', 'Middle'], ['mr', 'Right'], ['bl', 'Bottom left'], ['bc', 'Bottom'], ['br', 'Bottom right']];
const ACTIONS: [NonNullable<TourSkinElement['action']>, string][] = [['prev', 'Previous place'], ['next', 'Next place'], ['home', 'The start'], ['autorotate', 'Turn by itself'], ['zoom-in', 'Zoom in'], ['zoom-out', 'Zoom out'], ['map', 'Show/hide map'], ['info', 'About this place'], ['sound', 'Sound on/off'], ['projection', 'Little planet'], ['fullscreen', 'Full screen'], ['gyro', 'Look by turning'], ['vr', 'VR']];

function SkinPanel(p: { t: Tour }) {
  const t = p.t;
  const els = t.skin.elements;
  const setEl = (i: number, fn: (e: TourSkinElement) => void) => change((x) => {
    const e = x.skin.elements[i];
    if (e) fn(e);
  });
  return (
    <div>
      <div class="row" style={{ gap: '4px', flexWrap: 'wrap' }}>
        {(['simple', 'thumbs', 'kiosk', 'none'] as const).map((k) => <button key={k} class="small" onClick={() => change((x) => void (x.skin.elements = skinPreset(k)))}>{k === 'simple' ? 'Simple' : k === 'thumbs' ? 'Thumbnails + map' : k === 'kiosk' ? 'Kiosk' : 'None'}</button>)}
      </div>
      <div class="grid2">
        <Field label="Panels"><Color value={t.skin.color} onChange={(v) => change((x) => void (x.skin.color = v))} /></Field>
        <Field label="Accent"><Color value={t.skin.accent} onChange={(v) => change((x) => void (x.skin.accent = v))} /></Field>
      </div>
      {els.map((e, i) => (
        <div key={e.id} class="tr-skin-el">
          <div class="row" style={{ gap: '4px' }}>
            <Select value={e.kind} onChange={(v) => setEl(i, (x) => void (x.kind = v))} options={[['button', 'Button'], ['title', 'Place title'], ['text', 'Text'], ['thumbs', 'Thumbnails'], ['map', 'Floor plan'], ['compass', 'Compass']]} />
            {e.kind === 'button' && <Select value={e.action ?? 'next'} onChange={(v) => setEl(i, (x) => void (x.action = v))} options={ACTIONS} />}
            <button class="ghost small" onClick={() => change((x) => void x.skin.elements.splice(i, 1))}>✕</button>
          </div>
          {e.kind === 'text' && <Text value={e.text ?? ''} onChange={(v) => setEl(i, (x) => void (x.text = v))} />}
          {e.kind === 'button' && <Text value={e.label ?? ''} placeholder="Label (optional)" onChange={(v) => setEl(i, (x) => void (x.label = v || undefined))} />}
          <div class="row" style={{ gap: '4px', flexWrap: 'wrap' }}>
            <Select value={e.anchor} onChange={(v) => setEl(i, (x) => void (x.anchor = v))} options={ANCHORS} />
            <label class="small">x <Num value={e.x} width={56} onChange={(v) => setEl(i, (x) => void (x.x = v))} /></label>
            <label class="small">y <Num value={e.y} width={56} onChange={(v) => setEl(i, (x) => void (x.y = v))} /></label>
            <label class="small">w <Num value={e.w} width={56} onChange={(v) => setEl(i, (x) => void (x.w = v))} /></label>
            <label class="small">h <Num value={e.h} width={56} onChange={(v) => setEl(i, (x) => void (x.h = v))} /></label>
          </div>
        </div>
      ))}
      <button onClick={() => change((x) => void x.skin.elements.push({ id: newId('SK'), kind: 'button', anchor: 'br', x: 24, y: 24, w: 64, h: 64, action: 'next' }))}>+ Element</button>
      <p class="hint">Sizes and places are in pixels of a screen 1080 high; they scale with the screen.</p>
    </div>
  );
}

function PlansPanel(p: { t: Tour }) {
  const t = p.t;
  const [planId, setPlanId] = useState(t.plans[0]?.id ?? '');
  const plan = t.plans.find((x) => x.id === planId) ?? t.plans[0];
  const images = assetsOf('image');
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<string | null>(null);
  const place = (e: PointerEvent, id: string) => {
    const r = ref.current!.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)), y = Math.max(0, Math.min(1, (e.clientY - r.top) / r.height));
    changeNode(id, (n) => void (n.plan = { id: plan!.id, x: Math.round(x * 1000) / 1000, y: Math.round(y * 1000) / 1000 }), `plan:${id}`);
  };
  const cur = currentNode(t);
  return (
    <div>
      <div class="row" style={{ gap: '6px' }}>
        <Select value={plan?.id ?? ''} onChange={setPlanId} options={t.plans.map((x) => [x.id, x.name] as [string, string])} />
        <select value="" onChange={(e) => {
          const a = e.currentTarget.value;
          if (!a) return;
          const pl = { id: newId('TP'), name: doc.value?.assets[a]?.name.replace(/\.[^.]+$/, '') ?? 'Plan', asset: a };
          change((x) => void x.plans.push(pl));
          setPlanId(pl.id);
        }}>
          <option value="">+ Plan from a picture…</option>
          {images.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
      </div>
      {plan && (
        <>
          <p class="hint">Drag the places onto the plan (click one in the list, then click on the plan to put it there).</p>
          <div ref={ref} class="tr-plan" onPointerDown={(e) => {
            if (cur && !drag.current) place(e, cur.id);
          }} onPointerMove={(e) => drag.current && place(e, drag.current)} onPointerUp={() => (drag.current = null)}>
            {doc.value?.assets[plan.asset] && <img src={assetUrl(doc.value.assets[plan.asset])} draggable={false} />}
            {t.nodes.filter((n) => n.plan?.id === plan.id).map((n) => (
              <div key={n.id} class={`tr-marker${cur?.id === n.id ? ' on' : ''}`} style={{ left: `${n.plan!.x * 100}%`, top: `${n.plan!.y * 100}%` }} title={n.title}
                onPointerDown={(e) => {
                  e.stopPropagation();
                  nodeId.value = n.id;
                  drag.current = n.id;
                  (e.currentTarget as HTMLElement).parentElement!.setPointerCapture(e.pointerId);
                }} />
            ))}
          </div>
          <button class="small danger" onClick={() => change((x) => {
            x.plans = x.plans.filter((y) => y.id !== plan.id);
            for (const n of x.nodes) if (n.plan?.id === plan.id) delete n.plan;
          })}>Remove plan</button>
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- export as a web page

/** Assets a tour uses. */
function tourAssets(t: Tour): string[] {
  const ids = new Set<string>();
  for (const n of t.nodes) {
    ids.add(n.asset);
    if (n.ambient?.asset) ids.add(n.ambient.asset);
    for (const s of n.sounds ?? []) ids.add(s.asset);
    for (const h of n.hotspots) {
      if (h.style?.image) ids.add(h.style.image);
      const a = h.action;
      if (a.type === 'info') {
        if (a.image) ids.add(a.image);
        if (a.video) ids.add(a.video);
      }
      if (a.type === 'sound') ids.add(a.asset);
    }
  }
  for (const p of t.plans) ids.add(p.asset);
  ids.delete('');
  return [...ids];
}

/** The tour as a web page: the player page and its files, tour.json and the media, in a .zip. */
async function exportTour(t: Tour) {
  const zip = await pageZip('/tour.html');
  const assets: Record<string, { path: string; kind: string }> = {};
  for (const id of tourAssets(t)) {
    const a = doc.value?.assets[id];
    if (!a) continue;
    const r = await fetch(assetUrl(a));
    if (!r.ok) continue;
    const name = `${id}-${a.name}`.replace(/[^\w.-]+/g, '_');
    zip.file(`media/${name}`, await r.arrayBuffer());
    assets[id] = { path: `media/${name}`, kind: a.kind };
  }
  zip.file('tour.json', JSON.stringify({ tour: t, assets }, null, 1));
  zip.file('README.txt', `${t.name}\n\nA virtual tour made with OpenExhibit Studio.\nPut this folder on any web server (or run “python3 -m http.server” in it) and open index.html.\nBrowsers do not show 360° pictures from files opened directly from disk.\n`);
  const blob = await zip.generateAsync({ type: 'blob' });
  const saved = await saveFile(`${t.name.replace(/[^\w -]+/g, '')}.zip`, blob, [{ name: 'Zip', ext: ['zip'] }], 'Export the tour');
  if (saved !== null) toast('Tour exported');
}
