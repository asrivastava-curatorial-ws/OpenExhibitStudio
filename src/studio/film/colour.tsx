// The Colour page: a gallery of stills, the viewer (with power windows to draw and a picker for
// the qualifier), the node editor (serial, parallel, layer and outside nodes), the timeline's clips,
// and the palettes: primaries wheels, curves, qualifier, windows with tracking, blur and sharpen,
// key, sizing and LUTs, beside the scopes (waveform, parade, vectorscope, histogram).

import { signal } from '@preact/signals';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { CurvePoint, Curves, FilmClip, FilmTimeline, Grade, GradeNode, PowerWindow, Primaries, Qualifier, Wheel } from '../../shared/film';
import {
  addMixedNode, addOutsideNode, addSerialNode, clipEnd, cloneGrade, defaultCurves, defaultPrimaries, defaultQualifier, deleteGradeNode,
  exactFps, gradeIsNeutral, gradeOrder, gradeOut, newGrade, tcOf, trackOf,
} from '../../shared/film';
import { newId } from '../../shared/model';
import { BUILTIN_LUTS, sampleCurve } from '../../engine/film/grade';
import { Check, Field, Num, Select, confirmBox, promptBox, toast } from '../../ui/kit';
import { ContextMenu, type Menu } from '../mixer/grid';
import { importDialog } from '../media-import';
import { doc } from '../state';
import { drawScope, type ScopeKind } from './scopes';
import { changeFilm, changeTl, film, playhead, playing, rendererFor, sel, setPlayhead, timeline, engine } from './state';
import { onActions } from './keys';
import { videoClips } from './edits';
import { Viewer, type PictureRect } from './viewer';

const nodeSel = signal('');
const palette = signal<'primaries' | 'curves' | 'qualifier' | 'windows' | 'blur' | 'key' | 'sizing' | 'lut'>('primaries');
const highlight = signal<'' | 'matte' | 'highlight'>('');
const picking = signal(false);
const scopeKinds = signal<ScopeKind[]>(['waveform', 'vectorscope']);

/** The clip being graded: the selected video clip, or the top clip under the playhead. */
export function gradeClip(tl: FilmTimeline): FilmClip | undefined {
  const s = tl.clips.find((c) => c.id === sel.value[0] && trackOf(tl, c.track)?.kind === 'video' && c.src.kind !== 'subtitle');
  if (s) return s;
  const f = playhead.value;
  const order = tl.tracks.filter((t) => t.kind === 'video').map((t) => t.id).reverse();
  // The top picture under the playhead (titles and adjustment clips are graded when chosen).
  for (const t of order) {
    const c = tl.clips.find((x) => x.track === t && x.start <= f && clipEnd(x) > f && x.on !== false && x.src.kind !== 'title' && x.src.kind !== 'adjustment');
    if (c) return c;
  }
  return undefined;
}

/** A clip's grade, or the one it starts with (one corrector, its id made from the clip's, so edits find it). */
export function gradeOf(c: FilmClip): Grade {
  if (c.grade) return c.grade;
  const g = newGrade();
  g.nodes[0].id = `N${c.id}`;
  g.out = g.nodes[0].id;
  return g;
}

function editGrade(c: FilmClip, fn: (g: Grade, c: FilmClip) => void, key: string) {
  changeTl((t) => {
    const x = t.clips.find((y) => y.id === c.id);
    if (!x) return;
    x.grade ??= gradeOf(x);
    fn(x.grade, x);
  }, `grade-${key}-${c.id}`);
}

function editNode(c: FilmClip, id: string, fn: (n: GradeNode) => void, key: string) {
  editGrade(c, (g) => {
    const n = g.nodes.find((x) => x.id === id);
    if (n) fn(n);
  }, key);
}

export function ColourPage() {
  const tl = timeline();
  const c = tl ? gradeClip(tl) : undefined;
  const g = c ? gradeOf(c) : undefined;
  const node = g?.nodes.find((n) => n.id === nodeSel.value) ?? (g ? gradeOut(g) : undefined);
  return (
    <div class="fm-colour-page">
      <div class="fm-col-top">
        <Gallery c={c} />
        <Viewer which="timeline" options={() => (c && node && highlight.value ? { highlight: { clip: c.id, node: node.id, mode: highlight.value as 'matte' | 'highlight' } } : {})}
          tools={
            <>
              <button class={`ghost small${highlight.value ? ' on' : ''}`} title="Highlight what the node's key selects (Shift+H)" onClick={() => (highlight.value = highlight.value === 'highlight' ? 'matte' : highlight.value === 'matte' ? '' : 'highlight')}>{highlight.value === 'matte' ? '◑ Matte' : '◐ Highlight'}</button>
              <button class={`ghost small${picking.value ? ' on' : ''}`} title="Pick a colour for the qualifier: click the picture (Shift: add to it)" onClick={() => { picking.value = !picking.value; palette.value = 'qualifier'; }}>⊹ Pick</button>
            </>
          }
          overlay={(r, t) => (c && node ? <ViewerTools r={r} tl={t} c={c} node={node} /> : null)} />
        {c ? <NodeEditor c={c} /> : <div class="fm-nodes empty"><p class="small muted">Put the playhead on a clip (or select one) to grade it.</p></div>}
      </div>
      {tl && <ClipStrip tl={tl} current={c?.id} />}
      <div class="fm-col-bottom">
        <div class="fm-palette">
          <div class="fm-palette-tabs">
            {([['primaries', 'Primaries'], ['curves', 'Curves'], ['qualifier', 'Qualifier'], ['windows', 'Windows'], ['blur', 'Blur'], ['key', 'Key'], ['sizing', 'Sizing'], ['lut', 'LUTs']] as const).map(([k, n]) => (
              <button key={k} class={palette.value === k ? 'on' : ''} onClick={() => (palette.value = k)}>{n}</button>
            ))}
            <span class="grow" />
            {c && <GradeActions c={c} tl={tl!} />}
          </div>
          <div class="fm-palette-body">
            {!c || !node ? <p class="small muted">No clip under the playhead.</p> : node.kind !== 'corrector' ? (
              <p class="small muted">A {node.kind} mixer joins the nodes that go into it{node.kind === 'parallel' ? ' (their changes are added)' : ' (each lies over the ones before)'}. Select a corrector node to grade.</p>
            ) : (
              <>
                {palette.value === 'primaries' && <PrimariesPanel c={c} n={node} />}
                {palette.value === 'curves' && <CurvesPanel c={c} n={node} />}
                {palette.value === 'qualifier' && <QualifierPanel c={c} n={node} />}
                {palette.value === 'windows' && <WindowsPanel c={c} n={node} />}
                {palette.value === 'blur' && <BlurPanel c={c} n={node} />}
                {palette.value === 'key' && <KeyPanel c={c} n={node} g={g!} />}
                {palette.value === 'sizing' && <SizingPanel c={c} n={node} />}
                {palette.value === 'lut' && <LutPanel c={c} n={node} />}
              </>
            )}
          </div>
        </div>
        <Scopes />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- actions on grades

let gradeClipboard: Grade | null = null;

function GradeActions(p: { c: FilmClip; tl: FilmTimeline }) {
  const c = p.c;
  const [menu, setMenu] = useState<Menu | null>(null);
  const prev = () => {
    const list = videoClips(p.tl);
    const i = list.findIndex((x) => x.id === c.id);
    return i > 0 ? list[i - 1] : undefined;
  };
  return (
    <>
      <button class="ghost small" title="Use the previous clip's grade (=)" onClick={() => { const x = prev(); if (x?.grade) editGrade(c, (_, y) => void (y.grade = cloneGrade(x.grade!)), 'prev'); else toast('The clip before has no grade', 'warn'); }}>⇐ Previous</button>
      <button class="ghost small" title="Copy the grade" onClick={() => { gradeClipboard = c.grade ? cloneGrade(c.grade) : null; toast('Grade copied', 'ok', 1200); }}>Copy</button>
      <button class="ghost small" title="Paste the grade onto the selected clips (or this one)" disabled={!gradeClipboard} onClick={() => {
        const ids = sel.value.length ? sel.value : [c.id];
        changeTl((t) => { for (const x of t.clips) if (ids.includes(x.id) && trackOf(t, x.track)?.kind === 'video') x.grade = cloneGrade(gradeClipboard!); }, 'paste-grade');
      }}>Paste</button>
      <button class="ghost small" title="Versions of this clip's grade" onClick={(e) => setMenu({
        x: e.clientX, y: e.clientY, items: [
          { label: 'Keep this grade as a version…', run: async () => { const n = await promptBox('Version name', `Version ${(c.versions?.length ?? 0) + 1}`); if (n) editGrade(c, (g, x) => void (x.versions ??= []).push({ name: n, grade: cloneGrade(g) }), 'version'); } },
          ...(c.versions ?? []).map((v, i) => ({ label: `Use “${v.name}”`, run: () => editGrade(c, (g, x) => { const keep = cloneGrade(g); x.grade = cloneGrade(v.grade); x.versions![i] = { name: v.name, grade: keep }; }, 'version') })),
          ...(c.versions?.length ? ['sep' as const, ...c.versions.map((v, i) => ({ label: `Delete “${v.name}”`, run: () => editGrade(c, (_, x) => void x.versions!.splice(i, 1), 'version') }))] : []),
        ],
      })}>Versions{c.versions?.length ? ` (${c.versions.length})` : ''}</button>
      <button class="ghost small" title="Reset the clip's grade" onClick={async () => { if (await confirmBox('Reset the grade?', 'Every node of this clip goes.', 'Reset', true)) editGrade(c, (_, x) => void (x.grade = newGrade()), 'reset'); }}>↺ Reset</button>
      <ContextMenu menu={menu} onClose={() => setMenu(null)} />
    </>
  );
}

// ---------------------------------------------------------------- the gallery

function Gallery(p: { c?: FilmClip }) {
  const f = film()!;
  const [menu, setMenu] = useState<Menu | null>(null);
  const grab = () => {
    const tl = timeline();
    const r = rendererFor('viewer:timeline');
    if (!tl || !p.c || !r) return;
    const frame = r.render(f, tl, playhead.value, { scale: 0.25 });
    if (!frame) return;
    const w = 160, h = Math.round((160 * tl.height) / tl.width);
    const px = r.sample(frame, w, h);
    const cv = document.createElement('canvas');
    cv.width = w;
    cv.height = h;
    const ctx = cv.getContext('2d')!;
    const img = ctx.createImageData(w, h);
    img.data.set(px);
    ctx.putImageData(img, 0, 0);
    const thumb = cv.toDataURL('image/jpeg', 0.8);
    const grade = p.c.grade ? cloneGrade(p.c.grade) : newGrade();
    changeFilm((x) => void x.gallery.push({ id: newId('S'), name: `${f.gallery.length + 1}`, thumb, grade, from: { timeline: tl.id, clip: p.c!.id, f: playhead.value } }), 'still');
  };
  return (
    <div class="fm-gallery">
      <div class="fm-gallery-bar"><b class="small">Gallery</b><span class="grow" /><button class="small" title="Grab a still with its grade" disabled={!p.c} onClick={grab}>⧉ Grab still</button></div>
      <div class="fm-stills">
        {!f.gallery.length && <p class="small muted">Stills keep a frame with its grade, to compare and to use on other clips.</p>}
        {f.gallery.map((s) => (
          <div key={s.id} class="fm-still" title={`Still ${s.name}\nDouble-click: use its grade on this clip`}
            onDblClick={() => p.c && editGrade(p.c, (_, x) => void (x.grade = cloneGrade(s.grade)), 'still')}
            onContextMenu={(e) => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY, items: [
              { label: 'Use its grade on this clip', run: () => p.c && editGrade(p.c, (_, x) => void (x.grade = cloneGrade(s.grade)), 'still') },
              { label: 'Add its nodes after this clip’s', run: () => p.c && editGrade(p.c, (g) => {
                const add = cloneGrade(s.grade);
                const last = gradeOut(g)?.id ?? 'src';
                const ids = new Map(add.nodes.map((n) => [n.id, newId('N')]));
                for (const n of add.nodes) {
                  n.id = ids.get(n.id)!;
                  n.inputs = n.inputs.map((i) => (i === 'src' ? last : ids.get(i) ?? i));
                  n.x += 220;
                  g.nodes.push(n);
                }
                g.out = ids.get(add.out ?? add.nodes[add.nodes.length - 1]?.id ?? '') ?? g.out;
              }, 'still-append') },
              { label: 'Go to its frame', run: () => { if (s.from) { import('./state').then((m) => m.openTimeline(s.from!.timeline)); setPlayhead(s.from.f); } } },
              { label: 'Rename…', run: async () => { const n = await promptBox('Still name', s.name); if (n) changeFilm((x) => void (x.gallery.find((y) => y.id === s.id)!.name = n)); } },
              'sep', { label: 'Delete', run: () => changeFilm((x) => void (x.gallery = x.gallery.filter((y) => y.id !== s.id))) },
            ] }); }}>
            <img src={s.thumb} />
            <span>{s.name}</span>
          </div>
        ))}
      </div>
      <ContextMenu menu={menu} onClose={() => setMenu(null)} />
    </div>
  );
}

// ---------------------------------------------------------------- clips of the timeline

function ClipStrip(p: { tl: FilmTimeline; current?: string }) {
  const list = videoClips(p.tl);
  return (
    <div class="fm-clipstrip">
      {list.map((c, i) => {
        const a = c.src.kind === 'media' ? doc.value?.assets[c.src.asset] : undefined;
        const url = a && (a.kind === 'video' || a.kind === 'image') ? `/api/film/thumb?path=${encodeURIComponent(a.path)}&t=${c.in.toFixed(2)}&w=120` : '';
        return (
          <div key={c.id} class={`fm-cs${c.id === p.current ? ' on' : ''}`} onClick={() => { sel.value = [c.id]; setPlayhead(c.start); }} title={`${c.name ?? ''}\n${tcOf(p.tl, c.start)}`}>
            <div class="fm-cs-pic">{url ? <img src={url} loading="lazy" /> : <span>{c.src.kind}</span>}</div>
            <div class="fm-cs-info"><span>{String(i + 1).padStart(2, '0')}</span><span class="mono">{tcOf(p.tl, c.start)}</span>{c.grade && !gradeIsNeutral(c.grade) && <span title="Graded">◐</span>}</div>
          </div>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------- node editor

const NW = 86, NH = 54;

function NodeEditor(p: { c: FilmClip }) {
  const c = p.c;
  const g = gradeOf(c);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [wire, setWire] = useState<null | { from: string; x: number; y: number }>(null);
  const svg = useRef<SVGSVGElement>(null);
  const out = gradeOut(g);
  const order = gradeOrder(g);
  const pos = (id: string): [number, number] => (id === 'src' ? [12, 80] : (() => { const n = g.nodes.find((x) => x.id === id); return n ? [n.x, n.y] : [0, 0]; })());
  const outX = Math.max(...g.nodes.map((n) => n.x)) + NW + 60;
  const outY = out ? out.y : 80;
  const sel1 = nodeSel.value || out?.id;
  const local = (e: PointerEvent | MouseEvent): [number, number] => {
    const r = svg.current!.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };
  const dragNode = (e: PointerEvent, n: GradeNode) => {
    e.stopPropagation();
    nodeSel.value = n.id;
    const [x0, y0] = local(e);
    const ox = n.x, oy = n.y;
    const mv = (ev: PointerEvent) => {
      const [x, y] = local(ev);
      editNode(c, n.id, (m) => { m.x = Math.round(ox + x - x0); m.y = Math.round(oy + y - y0); }, `move-${n.id}`);
    };
    const up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', mv);
    window.addEventListener('pointerup', up);
  };
  const add = (kind: 'serial' | 'parallel' | 'layer' | 'outside') => {
    const at = sel1 ?? out?.id ?? '';
    editGrade(c, (gg) => {
      if (!gg.nodes.length) {
        const n = newGrade().nodes[0];
        gg.nodes.push(n);
        gg.out = n.id;
        nodeSel.value = n.id;
        return;
      }
      const n = kind === 'serial' ? addSerialNode(gg, at) : kind === 'outside' ? addOutsideNode(gg, at) : addMixedNode(gg, at, kind);
      nodeSel.value = n.id;
    }, `node-${kind}`);
  };
  useEffect(() => onActions({
    'node-serial': () => add('serial'),
    'node-parallel': () => add('parallel'),
    'node-layer': () => add('layer'),
    'node-outside': () => add('outside'),
    'node-toggle': () => (sel1 ? editNode(c, sel1, (n) => void (n.on = !n.on), 'toggle') : false),
    highlight: () => void (highlight.value = highlight.value ? '' : 'highlight'),
  }));
  const edge = (from: string, to: GradeNode, i: number, key = false) => {
    const [x1, y1] = pos(from);
    const sx = from === 'src' ? x1 + 40 : x1 + NW, sy = y1 + NH / 2;
    const tx = to.x, ty = to.y + (key ? NH - 8 : 12 + (i * (NH - 24)) / Math.max(1, to.inputs.length - 1 || 1));
    return <path key={`${from}-${to.id}-${i}${key ? 'k' : ''}`} class={`fm-wire${key ? ' key' : ''}`} d={`M${sx},${sy} C${sx + 40},${sy} ${tx - 40},${ty} ${tx},${ty}`} />;
  };
  return (
    <div class="fm-nodes">
      <div class="fm-nodes-bar">
        <b class="small">Nodes</b><span class="grow" />
        <button class="ghost small" title="Serial node after the selected one (Alt+S)" onClick={() => add('serial')}>＋ Serial</button>
        <button class="ghost small" title="Parallel node (Alt+P)" onClick={() => add('parallel')}>＋ Parallel</button>
        <button class="ghost small" title="Layer node (Alt+L)" onClick={() => add('layer')}>＋ Layer</button>
        <button class="ghost small" title="Outside node: the rest of the picture (Alt+O)" onClick={() => add('outside')}>＋ Outside</button>
      </div>
      <svg ref={svg} class="fm-nodes-svg" onPointerDown={() => (nodeSel.value = '')}
        onPointerMove={(e) => wire && setWire({ ...wire, x: local(e)[0], y: local(e)[1] })}
        onPointerUp={() => setWire(null)}>
        {g.nodes.flatMap((n) => n.inputs.map((i, k) => edge(i, n, k)))}
        {g.nodes.filter((n) => n.keyFrom).map((n) => edge(n.keyFrom!, n, 0, true))}
        {out && <path class="fm-wire" d={`M${out.x + NW},${out.y + NH / 2} C${out.x + NW + 30},${out.y + NH / 2} ${outX - 30},${outY + NH / 2} ${outX},${outY + NH / 2}`} />}
        {wire && <path class="fm-wire live" d={`M${pos(wire.from)[0] + (wire.from === 'src' ? 40 : NW)},${pos(wire.from)[1] + NH / 2} L${wire.x},${wire.y}`} />}
        <g class="fm-node src" transform={`translate(12,80)`}>
          <rect width={40} height={NH} rx={8} />
          <text x={20} y={NH / 2 + 4}>▶</text>
          <circle class="fm-port out" cx={40} cy={NH / 2} r={5} onPointerDown={(e) => { e.stopPropagation(); const [x, y] = local(e); setWire({ from: 'src', x, y }); }} />
        </g>
        {g.nodes.map((n) => {
          const idx = order.indexOf(n) + 1;
          return (
            <g key={n.id} class={`fm-node ${n.kind}${n.id === sel1 ? ' on' : ''}${n.on ? '' : ' off'}`} transform={`translate(${n.x},${n.y})`}
              onPointerDown={(e) => dragNode(e, n)}
              onPointerUp={(e) => {
                if (!wire || wire.from === n.id) return;
                e.stopPropagation();
                editNode(c, n.id, (m) => { if (m.kind === 'corrector') m.inputs = [wire.from]; else if (!m.inputs.includes(wire.from)) m.inputs.push(wire.from); }, 'wire');
                setWire(null);
              }}
              onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); nodeSel.value = n.id; setMenu({ x: e.clientX, y: e.clientY, items: [
                { label: 'Add a serial node after', run: () => add('serial') },
                { label: 'Add a parallel node', run: () => add('parallel') },
                { label: 'Add a layer node', run: () => add('layer') },
                { label: 'Add an outside node', run: () => add('outside') },
                'sep',
                { label: n.on ? 'Disable (Ctrl+D)' : 'Enable (Ctrl+D)', run: () => editNode(c, n.id, (m) => void (m.on = !m.on), 'toggle') },
                { label: 'Label…', run: async () => { const v = await promptBox('Node label', n.label ?? ''); if (v !== null) editNode(c, n.id, (m) => void (m.label = v || undefined), 'label'); } },
                { label: 'Reset the node', run: () => editNode(c, n.id, (m) => { m.prim = undefined; m.curves = undefined; m.qual = undefined; m.windows = undefined; m.blur = undefined; m.lut = undefined; m.key = undefined; m.sizing = undefined; }, 'reset-node') },
                { label: 'Make it the output', run: () => editGrade(c, (gg) => void (gg.out = n.id), 'out') },
                ...g.nodes.filter((o) => o.id !== n.id && o.kind === 'corrector').map((o) => ({ label: `Key from node ${order.indexOf(o) + 1}${o.label ? ` (${o.label})` : ''}`, run: () => editNode(c, n.id, (m) => void (m.keyFrom = o.id), 'keyfrom') })),
                ...(n.keyFrom ? [{ label: 'No key input', run: () => editNode(c, n.id, (m) => void (m.keyFrom = undefined), 'keyfrom') }] : []),
                'sep',
                { label: 'Delete node', disabled: g.nodes.length <= 1, run: () => editGrade(c, (gg) => deleteGradeNode(gg, n.id), 'delete-node') },
              ] }); }}>
              <rect width={NW} height={NH} rx={8} />
              <text x={8} y={16} class="fm-node-n">{n.kind === 'corrector' ? String(idx).padStart(2, '0') : n.kind === 'parallel' ? '∥' : '≡'}</text>
              <text x={8} y={NH - 10} class="fm-node-l">{n.label ?? (n.kind === 'corrector' ? nodeSummary(n) : n.kind)}</text>
              {n.keyFrom && <text x={NW - 16} y={16} class="fm-node-n">{n.keyInvert ? '⊘' : '⚿'}</text>}
              <circle class="fm-port out" cx={NW} cy={NH / 2} r={5} onPointerDown={(e) => { e.stopPropagation(); const [x, y] = local(e); setWire({ from: n.id, x, y }); }} />
            </g>
          );
        })}
        <g class="fm-node src" transform={`translate(${outX},${outY})`}>
          <rect width={40} height={NH} rx={8} />
          <text x={20} y={NH / 2 + 4}>⏏</text>
        </g>
      </svg>
      <ContextMenu menu={menu} onClose={() => setMenu(null)} />
    </div>
  );
}

function nodeSummary(n: GradeNode): string {
  const parts: string[] = [];
  if (n.prim) parts.push('prim');
  if (n.curves) parts.push('curves');
  if (n.qual?.on) parts.push('qual');
  if (n.windows?.length) parts.push('win');
  if (n.lut) parts.push('LUT');
  if (n.blur?.radius) parts.push(n.blur.radius < 0 ? 'sharp' : 'blur');
  return parts.join(' ') || '';
}

// ---------------------------------------------------------------- primaries

const WHEEL_RANGE: Record<'lift' | 'gamma' | 'gain' | 'offset', number> = { lift: 0.25, gamma: 0.25, gain: 0.5, offset: 0.25 };

/** A wheel's RGB balance as a point on the wheel (−1 … 1). */
function wheelPoint(w: Wheel, base: number, range: number): [number, number] {
  const dr = w[0] - base, dg = w[1] - base, db = w[2] - base;
  const y = 0.2126 * dr + 0.7152 * dg + 0.0722 * db;
  return [((db - y) / 1.8556) / range, ((dr - y) / 1.5748) / range];
}

function pointWheel(x: number, y: number, base: number, range: number, master: number): Wheel {
  const cb = x * range, cr = y * range;
  const dr = 1.5748 * cr, db = 1.8556 * cb, dg = -(0.2126 * dr + 0.0722 * db) / 0.7152;
  return [base + dr, base + dg, base + db, master];
}

function ColourWheel(p: { name: string; which: 'lift' | 'gamma' | 'gain' | 'offset'; w: Wheel; onChange: (w: Wheel) => void; onReset: () => void }) {
  const base = p.which === 'gain' ? 1 : 0;
  const range = WHEEL_RANGE[p.which];
  const [px, py] = wheelPoint(p.w, base, range);
  const R = 52;
  const ref = useRef<HTMLDivElement>(null);
  const drag = (e: PointerEvent) => {
    const r = ref.current!.getBoundingClientRect();
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const fine = e.shiftKey ? 0.2 : 1;
    const x0 = px, y0 = py, mx = e.clientX, my = e.clientY;
    const set = (ev: PointerEvent) => {
      let x = ev.shiftKey ? x0 + ((ev.clientX - mx) / R) * 0.2 : (ev.clientX - cx) / R;
      let y = ev.shiftKey ? y0 - ((ev.clientY - my) / R) * 0.2 : -(ev.clientY - cy) / R;
      const d = Math.hypot(x, y);
      if (d > 1) { x /= d; y /= d; }
      p.onChange(pointWheel(x, y, base, range, p.w[3]));
    };
    void fine;
    set(e);
    const up = () => { window.removeEventListener('pointermove', set); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', set);
    window.addEventListener('pointerup', up);
  };
  const masterDrag = (e: PointerEvent) => {
    const x0 = e.clientX, v0 = p.w[3];
    const set = (ev: PointerEvent) => {
      const d = ((ev.clientX - x0) / 200) * (ev.shiftKey ? 0.2 : 1) * (p.which === 'gain' ? 2 : 0.5);
      p.onChange([p.w[0], p.w[1], p.w[2], Math.round((v0 + d) * 1000) / 1000]);
    };
    const up = () => { window.removeEventListener('pointermove', set); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', set);
    window.addEventListener('pointerup', up);
  };
  return (
    <div class="fm-wheel">
      <div class="fm-wheel-head"><span>{p.name}</span><button class="ghost tiny" title="Reset" onClick={p.onReset}>↺</button></div>
      <div class="fm-wheel-disc" ref={ref} onPointerDown={drag} onDblClick={p.onReset} style={{ width: `${R * 2}px`, height: `${R * 2}px` }}>
        <div class="fm-wheel-puck" style={{ left: `${R + px * R - 5}px`, top: `${R - py * R - 5}px` }} />
      </div>
      <div class="fm-wheel-master" title="Drag: master (Shift: finer)" onPointerDown={masterDrag}>
        <div class="fm-wheel-bar" style={{ left: `${50 + (p.w[3] - (p.which === 'gain' ? 1 : 0)) * (p.which === 'gain' ? 25 : 100)}%` }} />
      </div>
      <div class="fm-wheel-vals mono">
        {(p.w.slice(0, 3) as number[]).map((v, i) => <span key={i} style={{ color: ['#ff7b72', '#7ee787', '#79c0ff'][i] }}>{v.toFixed(2)}</span>)}
        <span>{p.w[3].toFixed(2)}</span>
      </div>
    </div>
  );
}

function PrimariesPanel(p: { c: FilmClip; n: GradeNode }) {
  const pr = p.n.prim ?? defaultPrimaries();
  const set = (fn: (x: Primaries) => void, key: string) => editNode(p.c, p.n.id, (n) => fn((n.prim ??= defaultPrimaries())), `prim-${key}`);
  const def = defaultPrimaries();
  const num = (k: keyof Primaries, label: string, min: number, max: number, step: number) => (
    <Field label={label}><Num value={pr[k] as number} min={min} max={max} step={step} onChange={(v) => set((x) => void ((x as any)[k] = v), k)} /></Field>
  );
  return (
    <div class="fm-prim">
      <div class="fm-wheels">
        {(['lift', 'gamma', 'gain', 'offset'] as const).map((w) => (
          <ColourWheel key={w} name={{ lift: 'Lift', gamma: 'Gamma', gain: 'Gain', offset: 'Offset' }[w]} which={w} w={pr[w]}
            onChange={(v) => set((x) => void (x[w] = v), w)} onReset={() => set((x) => void (x[w] = [...def[w]] as Wheel), w)} />
        ))}
      </div>
      <div class="grid4">
        {num('contrast', 'Contrast', 0, 3, 0.01)}
        {num('pivot', 'Pivot', 0, 1, 0.005)}
        {num('sat', 'Saturation', 0, 4, 0.01)}
        {num('hue', 'Hue °', -180, 180, 0.5)}
        {num('temp', 'Temperature', -2, 2, 0.01)}
        {num('tint', 'Tint', -2, 2, 0.01)}
        {num('shadows', 'Shadows', -1, 1, 0.01)}
        {num('highlights', 'Highlights', -1, 1, 0.01)}
        {num('boost', 'Colour boost', -1, 2, 0.01)}
        {num('midDetail', 'Mid detail', -1, 1, 0.01)}
        {num('lumMix', 'Lum mix', 0, 100, 1)}
      </div>
      <button class="small" onClick={() => editNode(p.c, p.n.id, (n) => void (n.prim = undefined), 'prim-reset')}>↺ Reset primaries</button>
      <button class="small" title="Balance: pick a neutral grey on the picture" onClick={() => { autoBalance(p.c, p.n); }}>Auto balance</button>
    </div>
  );
}

/** Makes the frame's average neutral with the gain wheel (a quick white balance). */
function autoBalance(c: FilmClip, n: GradeNode) {
  const tl = timeline();
  const r = rendererFor('viewer:timeline');
  const f = film();
  if (!tl || !r || !f) return;
  const frame = r.render(f, tl, playhead.value, { scale: 0.2, noGrades: true });
  if (!frame) return;
  const px = r.sample(frame, 96, 54);
  let sr = 0, sg = 0, sb = 0;
  for (let i = 0; i < px.length; i += 4) { sr += px[i]; sg += px[i + 1]; sb += px[i + 2]; }
  const m = (sr + sg + sb) / 3;
  editNode(c, n.id, (x) => {
    const p = (x.prim ??= defaultPrimaries());
    p.gain = [m / Math.max(1, sr), m / Math.max(1, sg), m / Math.max(1, sb), p.gain[3]];
  }, 'balance');
}

// ---------------------------------------------------------------- curves

const CURVE_TABS: [keyof Curves, string, string][] = [
  ['y', 'Y', '#e6edf3'], ['r', 'R', '#ff7b72'], ['g', 'G', '#7ee787'], ['b', 'B', '#79c0ff'],
  ['hueHue', 'Hue v Hue', ''], ['hueSat', 'Hue v Sat', ''], ['hueLum', 'Hue v Lum', ''], ['lumSat', 'Lum v Sat', ''], ['satSat', 'Sat v Sat', ''], ['satLum', 'Sat v Lum', ''],
];

function CurvesPanel(p: { c: FilmClip; n: GradeNode }) {
  const [tab, setTab] = useState<keyof Curves>('y');
  const cv = p.n.curves ?? defaultCurves();
  const pts = (cv[tab] as CurvePoint[] | undefined) ?? [];
  const hsl = tab !== 'y' && tab !== 'r' && tab !== 'g' && tab !== 'b';
  const colour = CURVE_TABS.find((t) => t[0] === tab)?.[2] || '#d2a8ff';
  const set = (list: CurvePoint[]) => editNode(p.c, p.n.id, (n) => { ((n.curves ??= defaultCurves()) as any)[tab] = list.sort((a, b) => a[0] - b[0]); }, `curve-${tab}`);
  const W = 300, H = 220;
  const ref = useRef<SVGSVGElement>(null);
  const toXY = (pt: CurvePoint) => [pt[0] * W, (1 - pt[1]) * H];
  const fromEv = (e: PointerEvent | MouseEvent): CurvePoint => {
    const r = ref.current!.getBoundingClientRect();
    return [Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)), Math.max(0, Math.min(1, 1 - (e.clientY - r.top) / r.height))];
  };
  const drag = (e: PointerEvent, i: number) => {
    e.stopPropagation();
    const mv = (ev: PointerEvent) => {
      const q = fromEv(ev);
      const list = pts.map((x) => [...x] as CurvePoint);
      const ends = !hsl && (i === 0 || i === list.length - 1);
      list[i] = ends ? [list[i][0], q[1]] : q;
      set(list);
    };
    const up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', mv);
    window.addEventListener('pointerup', up);
  };
  // The same smooth line the grade uses (monotone cubic; hue curves wrap round).
  const path = (() => {
    const ys = sampleCurve(pts, 128, hsl && tab.startsWith('hue'), hsl ? 0.5 : NaN);
    return 'M' + Array.from(ys, (y, i) => `${(i / 127) * W},${(1 - y) * H}`).join(' L');
  })();
  return (
    <div class="fm-curves">
      <div class="fm-curve-tabs">{CURVE_TABS.map(([k, n, col]) => <button key={k} class={tab === k ? 'on' : ''} style={col ? { color: col } : undefined} onClick={() => setTab(k)}>{n}</button>)}</div>
      <div class="row" style={{ alignItems: 'flex-start' }}>
        <svg ref={ref} class={`fm-curve${hsl ? ' hsl ' + tab : ''}`} width={W} height={H} viewBox={`0 0 ${W} ${H}`}
          onDblClick={(e) => set([...pts, fromEv(e)])}>
          {[0.25, 0.5, 0.75].map((v) => <g key={v}><line x1={v * W} y1={0} x2={v * W} y2={H} /><line x1={0} y1={v * H} x2={W} y2={v * H} /></g>)}
          {!hsl && <line class="diag" x1={0} y1={H} x2={W} y2={0} />}
          <path d={path} style={{ stroke: colour }} />
          {pts.map((pt, i) => {
            const [x, y] = toXY(pt);
            return <circle key={i} cx={x} cy={y} r={5} style={{ fill: colour }} onPointerDown={(e) => drag(e, i)} onContextMenu={(e) => { e.preventDefault(); if (hsl || (i > 0 && i < pts.length - 1)) set(pts.filter((_, j) => j !== i)); }} />;
          })}
        </svg>
        <div class="fm-curve-side">
          <p class="small muted">Double-click to add a point; drag it; right-click to remove it.{hsl ? ' The middle line is no change.' : ''}</p>
          {hsl && <p class="small muted">{tab.startsWith('hue') ? 'Across: hue around the colour circle.' : tab.startsWith('lum') ? 'Across: luminance.' : 'Across: saturation.'}</p>}
          <button class="small" onClick={() => set(hsl ? [] : [[0, 0], [1, 1]])}>↺ Reset this curve</button>
          {!hsl && <Field label="Intensity %"><Num value={cv.intensity ?? 100} min={0} max={100} onChange={(v) => editNode(p.c, p.n.id, (n) => void ((n.curves ??= defaultCurves()).intensity = v), 'curve-int')} /></Field>}
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- qualifier

function RangeRow(p: { label: string; v: [number, number, number]; onChange: (v: [number, number, number]) => void; names: [string, string, string]; max?: number }) {
  const mx = p.max ?? 1;
  return (
    <div class="fm-qrow">
      <span class="fm-qlabel">{p.label}</span>
      {p.v.map((x, i) => <label key={i} class="small">{p.names[i]} <Num value={Math.round(x * 1000) / 1000} min={0} max={mx} step={0.005} onChange={(n) => { const v = [...p.v] as [number, number, number]; v[i] = n; p.onChange(v); }} /></label>)}
    </div>
  );
}

function QualifierPanel(p: { c: FilmClip; n: GradeNode }) {
  const q = p.n.qual ?? defaultQualifier();
  const set = (fn: (x: Qualifier) => void, key: string) => editNode(p.c, p.n.id, (n) => fn((n.qual ??= defaultQualifier())), `qual-${key}`);
  return (
    <div class="fm-qual">
      <div class="row">
        <Check value={q.on} onChange={(v) => set((x) => void (x.on = v), 'on')} label="Qualify by colour" />
        <Select value={q.mode} onChange={(v) => set((x) => void (x.mode = v), 'mode')} options={[['hsl', 'Hue, saturation, luminance'], ['rgb', 'Red, green, blue'], ['luma', 'Luminance only']]} />
        <Check value={!!q.invert} onChange={(v) => set((x) => void (x.invert = v), 'inv')} label="Invert" />
        <button class={`small${picking.value ? ' on' : ''}`} onClick={() => (picking.value = !picking.value)}>⊹ Pick on the picture</button>
      </div>
      {q.mode === 'hsl' && (
        <>
          <div class="fm-hue-bar" style={{ '--c': `${q.hue[0] * 360}deg`, '--w': `${q.hue[1] * 360}deg` } as any} />
          <RangeRow label="Hue" v={q.hue} names={['centre', 'width', 'soft']} onChange={(v) => set((x) => void (x.hue = v), 'hue')} />
          <RangeRow label="Saturation" v={q.sat} names={['low', 'high', 'soft']} onChange={(v) => set((x) => void (x.sat = v), 'sat')} />
        </>
      )}
      {q.mode === 'rgb' && (['red', 'green', 'blue'] as const).map((k) => (
        <RangeRow key={k} label={k[0].toUpperCase() + k.slice(1)} v={q[k] ?? [0, 1, 0.05]} names={['low', 'high', 'soft']} onChange={(v) => set((x) => void (x[k] = v), k)} />
      ))}
      {q.mode !== 'rgb' && <RangeRow label="Luminance" v={q.lum} names={['low', 'high', 'soft']} onChange={(v) => set((x) => void (x.lum = v), 'lum')} />}
      <div class="grid3">
        <Field label="Clean black"><Num value={q.cleanBlack ?? 0} min={0} max={1} step={0.01} onChange={(v) => set((x) => void (x.cleanBlack = v || undefined), 'cb')} /></Field>
        <Field label="Clean white"><Num value={q.cleanWhite ?? 0} min={0} max={1} step={0.01} onChange={(v) => set((x) => void (x.cleanWhite = v || undefined), 'cw')} /></Field>
        <Field label="Blur (px)"><Num value={q.blur ?? 0} min={0} max={100} step={0.5} onChange={(v) => set((x) => void (x.blur = v || undefined), 'blur')} /></Field>
      </div>
    </div>
  );
}

/** HSL of a code-value colour (0..1). */
function hsl(r: number, g: number, b: number): [number, number, number] {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
  const l = (mx + mn) / 2;
  const d = mx - mn;
  if (d < 1e-6) return [0, 0, l];
  const s = d / (1 - Math.abs(2 * l - 1));
  let h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h /= 6;
  if (h < 0) h += 1;
  return [h, Math.min(1, s), l];
}

function pickColour(c: FilmClip, n: GradeNode, u: number, v: number, extend: boolean) {
  const tl = timeline();
  const f = film();
  const r = rendererFor('viewer:timeline');
  if (!tl || !f || !r) return;
  const frame = r.render(f, tl, playhead.value, { scale: 0.25, noGrades: true });
  if (!frame) return;
  const W = 160, H = Math.max(1, Math.round((160 * tl.height) / tl.width));
  const px = r.sample(frame, W, H);
  // A 3×3 average under the click.
  let sr = 0, sg = 0, sb = 0, k = 0;
  const cx = Math.round(u * (W - 1)), cy = Math.round(v * (H - 1));
  for (let y = cy - 1; y <= cy + 1; y++) for (let x = cx - 1; x <= cx + 1; x++) {
    if (x < 0 || y < 0 || x >= W || y >= H) continue;
    const o = (y * W + x) * 4;
    sr += px[o]; sg += px[o + 1]; sb += px[o + 2]; k++;
  }
  const [h, s, l] = hsl(sr / k / 255, sg / k / 255, sb / k / 255);
  editNode(c, n.id, (m) => {
    const q = (m.qual ??= defaultQualifier());
    q.on = true;
    if (!extend) {
      q.hue = [h, 0.06, 0.03];
      q.sat = [Math.max(0, s - 0.2), Math.min(1, s + 0.2), 0.08];
      q.lum = [Math.max(0, l - 0.25), Math.min(1, l + 0.25), 0.08];
    } else {
      // Widen to include the new colour.
      let d = h - q.hue[0];
      if (d > 0.5) d -= 1;
      if (d < -0.5) d += 1;
      if (Math.abs(d) > q.hue[1] / 2) {
        const lo = Math.min(-q.hue[1] / 2, d), hi = Math.max(q.hue[1] / 2, d);
        q.hue = [(q.hue[0] + (lo + hi) / 2 + 1) % 1, hi - lo + 0.02, q.hue[2]];
      }
      q.sat = [Math.min(q.sat[0], s - 0.05), Math.max(q.sat[1], s + 0.05), q.sat[2]];
      q.lum = [Math.min(q.lum[0], l - 0.05), Math.max(q.lum[1], l + 0.05), q.lum[2]];
    }
  }, 'pick');
  highlight.value = 'highlight';
}

// ---------------------------------------------------------------- windows

function newWindow(shape: PowerWindow['shape']): PowerWindow {
  return {
    id: newId('W'), shape, on: true, x: 0.5, y: 0.5, w: shape === 'linear' ? 0.5 : 0.35, h: shape === 'linear' ? 0.4 : 0.35, rot: 0, softIn: 0, softOut: 0.05,
    points: shape === 'polygon' ? [[0.35, 0.35], [0.65, 0.35], [0.7, 0.65], [0.3, 0.65]] : undefined,
  };
}

function WindowsPanel(p: { c: FilmClip; n: GradeNode }) {
  const list = p.n.windows ?? [];
  const set = (fn: (w: PowerWindow[]) => void, key: string) => editNode(p.c, p.n.id, (n) => fn((n.windows ??= [])), `win-${key}`);
  const [tracking, setTracking] = useState('');
  return (
    <div class="fm-wins">
      <div class="row">
        {(['circle', 'linear', 'polygon', 'gradient'] as const).map((s) => <button key={s} class="small" onClick={() => set((w) => void w.push(newWindow(s)), 'add')}>＋ {s === 'linear' ? 'Rectangle' : s[0].toUpperCase() + s.slice(1)}</button>)}
      </div>
      {!list.length && <p class="small muted">Windows limit the node to a part of the picture; drag them on the viewer.</p>}
      {list.map((w, i) => (
        <div key={w.id} class="fm-win">
          <div class="row">
            <input type="checkbox" checked={w.on} onChange={(e) => set((l) => void (l[i].on = e.currentTarget.checked), 'on')} />
            <b class="small">{w.shape === 'linear' ? 'Rectangle' : w.shape}</b>
            <Check value={!!w.invert} onChange={(v) => set((l) => void (l[i].invert = v), 'inv')} label="Invert" />
            <span class="grow" />
            <button class="small" disabled={!!tracking} title="Follow what is under the window, frame by frame, to the clip's end" onClick={() => void track(p.c, p.n, w.id, 1, setTracking)}>Track ▶</button>
            <button class="small" disabled={!!tracking} title="Track backwards to the clip's start" onClick={() => void track(p.c, p.n, w.id, -1, setTracking)}>◀ Track</button>
            {tracking === w.id && <button class="small danger" onClick={() => (stopTrack.v = true)}>Stop</button>}
            {w.track?.length ? <button class="ghost tiny" title="Forget the tracking" onClick={() => set((l) => void (l[i].track = undefined), 'track')}>⌫</button> : null}
            <button class="ghost tiny" onClick={() => set((l) => void l.splice(i, 1), 'del')}>✕</button>
          </div>
          <div class="grid4">
            {(['x', 'y', 'w', 'h'] as const).map((k) => <Field key={k} label={k.toUpperCase()}><Num value={Math.round(w[k] * 1000) / 1000} min={-1} max={2} step={0.005} onChange={(v) => set((l) => void (l[i][k] = v), k)} /></Field>)}
            <Field label="Turn °"><Num value={w.rot} min={-360} max={360} step={0.5} onChange={(v) => set((l) => void (l[i].rot = v), 'rot')} /></Field>
            <Field label="Soft in"><Num value={w.softIn} min={0} max={1} step={0.005} onChange={(v) => set((l) => void (l[i].softIn = v), 'si')} /></Field>
            <Field label="Soft out"><Num value={w.softOut} min={0} max={1} step={0.005} onChange={(v) => set((l) => void (l[i].softOut = v), 'so')} /></Field>
          </div>
          {w.track?.length ? <p class="small muted">Tracked over {w.track.length} frames</p> : null}
        </div>
      ))}
    </div>
  );
}

const stopTrack = { v: false };

/** Follows the picture under a window from frame to frame (block matching), keeping offsets on the window. */
async function track(c: FilmClip, n: GradeNode, winId: string, dir: 1 | -1, setBusy: (id: string) => void) {
  const tl = timeline();
  const f = film();
  if (!tl || !f || !engine) return;
  const r = rendererFor('tracker');
  if (!r) return;
  stopTrack.v = false;
  setBusy(winId);
  const W = 320, H = Math.max(2, Math.round((320 * tl.height) / tl.width));
  const grab = async (frame: number) => {
    await r.prepare(f, tl, frame, false, false);
    const fr = r.render(f, tl, frame, { exact: true, noGrades: true, scale: W / tl.width });
    if (!fr) return null;
    const px = r.sample(fr, W, H);
    const lum = new Float32Array(W * H);
    for (let i = 0; i < W * H; i++) lum[i] = px[i * 4] * 0.2126 + px[i * 4 + 1] * 0.7152 + px[i * 4 + 2] * 0.0722;
    return lum;
  };
  try {
    const win = c.grade?.nodes.find((x) => x.id === n.id)?.windows?.find((x) => x.id === winId);
    if (!win) return;
    let frame = playhead.value;
    const rel0 = frame - c.start;
    const keys = new Map<number, { dx: number; dy: number }>((win.track ?? []).map((k) => [k.f, { dx: k.dx, dy: k.dy }]));
    let off = keys.get(rel0) ?? { dx: 0, dy: 0 };
    keys.set(rel0, off);
    let prev = await grab(frame);
    const B = 12, S = 10;
    while (prev && !stopTrack.v) {
      const next = frame + dir;
      if (next < c.start || next >= clipEnd(c)) break;
      const cur = await grab(next);
      if (!cur) break;
      // The window's centre now, in the small picture (y from the top).
      const cx = Math.round((win.x + off.dx) * W), cy = Math.round((1 - (win.y + off.dy)) * H);
      let best = Infinity, bx = 0, by = 0;
      for (let dy = -S; dy <= S; dy++) for (let dx = -S; dx <= S; dx++) {
        let sad = 0;
        for (let y = -B; y <= B; y += 2) for (let x = -B; x <= B; x += 2) {
          const ax = cx + x, ay = cy + y, qx = ax + dx, qy = ay + dy;
          if (ax < 0 || ay < 0 || ax >= W || ay >= H || qx < 0 || qy < 0 || qx >= W || qy >= H) { sad += 255; continue; }
          sad += Math.abs(prev[ay * W + ax] - cur[qy * W + qx]);
        }
        if (sad < best) { best = sad; bx = dx; by = dy; }
      }
      off = { dx: off.dx + bx / W, dy: off.dy - by / H };
      keys.set(next - c.start, off);
      frame = next;
      prev = cur;
      setPlayhead(frame);
      editNode(c, n.id, (m) => {
        const w2 = m.windows?.find((x) => x.id === winId);
        if (w2) w2.track = [...keys.entries()].sort((a, b) => a[0] - b[0]).map(([f2, o]) => ({ f: f2, dx: o.dx, dy: o.dy }));
      }, `track-${winId}`);
      await new Promise((res) => setTimeout(res, 0));
    }
  } finally {
    setBusy('');
  }
}

/** Windows of the selected node drawn over the viewer, to move and size; the qualifier's picker. */
function ViewerTools(p: { r: PictureRect; tl: FilmTimeline; c: FilmClip; node: GradeNode }) {
  const { r, c, node } = p;
  const rel = playhead.value - c.start;
  const offset = (w: PowerWindow) => {
    const t = w.track;
    if (!t?.length) return { dx: 0, dy: 0 };
    let k = t[0];
    for (const x of t) if (x.f <= rel) k = x;
    return { dx: k.dx, dy: k.dy };
  };
  const move = (e: PointerEvent, w: PowerWindow, what: 'move' | 'size' | 'point', pi = 0) => {
    e.stopPropagation();
    e.preventDefault();
    const x0 = e.clientX, y0 = e.clientY, o = structuredClone(w);
    const mv = (ev: PointerEvent) => {
      const dx = (ev.clientX - x0) / r.w, dy = -(ev.clientY - y0) / r.h;
      editNode(c, node.id, (n) => {
        const ww = n.windows?.find((x) => x.id === w.id);
        if (!ww) return;
        if (what === 'move') {
          ww.x = o.x + dx; ww.y = o.y + dy;
          if (ww.points && o.points) ww.points = o.points.map(([a, b]) => [a + dx, b + dy]);
        } else if (what === 'size') {
          ww.w = Math.max(0.01, o.w + dx * 2); ww.h = Math.max(0.01, o.h + dy * 2);
        } else if (ww.points && o.points) ww.points[pi] = [o.points[pi][0] + dx, o.points[pi][1] + dy];
      }, `win-drag-${w.id}`);
    };
    const up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', mv);
    window.addEventListener('pointerup', up);
  };
  return (
    <svg class={`fm-vtools${picking.value ? ' picking' : ''}`} width={r.w} height={r.h}
      onPointerDown={(e) => {
        if (!picking.value) return;
        const b = (e.currentTarget as SVGSVGElement).getBoundingClientRect();
        pickColour(c, node, (e.clientX - b.left) / b.width, (e.clientY - b.top) / b.height, e.shiftKey);
      }}>
      {palette.value === 'windows' && (node.windows ?? []).filter((w) => w.on).map((w) => {
        const o = offset(w);
        const cx = (w.x + o.dx) * r.w, cy = (1 - (w.y + o.dy)) * r.h;
        if (w.shape === 'polygon' && w.points) {
          const pts = w.points.map(([a, b]) => [(a + o.dx) * r.w, (1 - (b + o.dy)) * r.h]);
          return (
            <g key={w.id}>
              <polygon class="fm-win-shape" points={pts.map((q) => q.join(',')).join(' ')} onPointerDown={(e) => move(e, w, 'move')} />
              {pts.map(([x, y], i) => <circle key={i} class="fm-win-h" cx={x} cy={y} r={5} onPointerDown={(e) => move(e, w, 'point', i)} />)}
            </g>
          );
        }
        const ww = w.w * r.w, hh = w.h * r.h;
        return (
          <g key={w.id} transform={`rotate(${-w.rot} ${cx} ${cy})`}>
            {w.shape === 'circle' && <ellipse class="fm-win-shape" cx={cx} cy={cy} rx={ww / 2} ry={hh / 2} onPointerDown={(e) => move(e, w, 'move')} />}
            {w.shape === 'circle' && w.softOut > 0 && <ellipse class="fm-win-soft" cx={cx} cy={cy} rx={ww / 2 + w.softOut * r.w} ry={hh / 2 + w.softOut * r.h} />}
            {w.shape === 'linear' && <rect class="fm-win-shape" x={cx - ww / 2} y={cy - hh / 2} width={ww} height={hh} onPointerDown={(e) => move(e, w, 'move')} />}
            {w.shape === 'gradient' && <><line class="fm-win-shape" x1={cx - ww / 2} y1={cy} x2={cx + ww / 2} y2={cy} /><circle class="fm-win-h" cx={cx} cy={cy} r={7} onPointerDown={(e) => move(e, w, 'move')} /></>}
            <circle class="fm-win-h" cx={cx} cy={cy} r={4} onPointerDown={(e) => move(e, w, 'move')} />
            {w.shape !== 'gradient' && <rect class="fm-win-h" x={cx + ww / 2 - 5} y={cy + hh / 2 - 5} width={10} height={10} onPointerDown={(e) => move(e, w, 'size')} />}
          </g>
        );
      })}
    </svg>
  );
}

// ---------------------------------------------------------------- blur, key, sizing, LUTs

function BlurPanel(p: { c: FilmClip; n: GradeNode }) {
  const b = p.n.blur ?? { radius: 0, ratio: 1 };
  const set = (fn: (x: { radius: number; ratio: number }) => void) => editNode(p.c, p.n.id, (n) => fn((n.blur ??= { radius: 0, ratio: 1 })), 'blur');
  return (
    <div class="grid3">
      <Field label="Radius (negative sharpens)"><Num value={b.radius} min={-10} max={100} step={0.1} onChange={(v) => set((x) => void (x.radius = v))} /></Field>
      <Field label="Across : down"><Num value={b.ratio} min={0} max={4} step={0.05} onChange={(v) => set((x) => void (x.ratio = v))} /></Field>
      <button class="small" onClick={() => editNode(p.c, p.n.id, (n) => void (n.blur = undefined), 'blur')}>↺ Reset</button>
    </div>
  );
}

function KeyPanel(p: { c: FilmClip; n: GradeNode; g: Grade }) {
  const k = p.n.key ?? { gain: 1, offset: 0 };
  const order = gradeOrder(p.g);
  return (
    <>
      <div class="grid3">
        <Field label="Key gain"><Num value={k.gain} min={0} max={4} step={0.01} onChange={(v) => editNode(p.c, p.n.id, (n) => void (n.key = { ...k, gain: v }), 'key')} /></Field>
        <Field label="Key offset"><Num value={k.offset} min={-1} max={1} step={0.01} onChange={(v) => editNode(p.c, p.n.id, (n) => void (n.key = { ...k, offset: v }), 'key')} /></Field>
        <Field label="Key from"><Select value={p.n.keyFrom ?? ''} onChange={(v) => editNode(p.c, p.n.id, (n) => void (n.keyFrom = v || undefined), 'keyfrom')} options={[['', 'None'], ...p.g.nodes.filter((x) => x.id !== p.n.id && x.kind === 'corrector').map((x) => [x.id, `Node ${order.indexOf(x) + 1}${x.label ? ` ${x.label}` : ''}`] as [string, string])]} /></Field>
      </div>
      <Check value={!!p.n.keyInvert} onChange={(v) => editNode(p.c, p.n.id, (n) => void (n.keyInvert = v), 'keyinv')} label="Use the key inverted" />
    </>
  );
}

function SizingPanel(p: { c: FilmClip; n: GradeNode }) {
  const s = p.n.sizing ?? { zoom: 1, x: 0, y: 0, rot: 0 };
  const set = (k: keyof typeof s, v: number) => editNode(p.c, p.n.id, (n) => void (n.sizing = { ...s, [k]: v }), `size-${k}`);
  return (
    <div class="grid4">
      <Field label="Zoom"><Num value={s.zoom} min={0.1} max={10} step={0.01} onChange={(v) => set('zoom', v)} /></Field>
      <Field label="Pan (px)"><Num value={s.x} step={1} onChange={(v) => set('x', v)} /></Field>
      <Field label="Tilt (px)"><Num value={s.y} step={1} onChange={(v) => set('y', v)} /></Field>
      <Field label="Rotate °"><Num value={s.rot} min={-180} max={180} step={0.1} onChange={(v) => set('rot', v)} /></Field>
    </div>
  );
}

function LutPanel(p: { c: FilmClip; n: GradeNode }) {
  const d = doc.value!;
  const cubes = Object.values(d.assets).filter((a) => /\.cube$/i.test(a.path));
  const groups = [...new Set(Object.values(BUILTIN_LUTS).map((l) => l.group))];
  const cur = p.n.lut ?? '';
  return (
    <div class="fm-luts">
      <div class="row">
        <button class={`small${!cur ? ' on' : ''}`} onClick={() => editNode(p.c, p.n.id, (n) => void (n.lut = undefined), 'lut')}>No LUT</button>
        <button class="small" onClick={async () => { const added = await importDialog(false); const cube = added.find((a) => /\.cube$/i.test(a.path)); if (cube) editNode(p.c, p.n.id, (n) => void (n.lut = cube.id), 'lut'); }}>Import a .cube LUT…</button>
      </div>
      {groups.map((gname) => (
        <div key={gname}>
          <div class="fm-lib-sub">{gname}</div>
          <div class="fm-lut-list">
            {Object.entries(BUILTIN_LUTS).filter(([, l]) => l.group === gname).map(([id, l]) => (
              <button key={id} class={`small${cur === `builtin:${id}` ? ' on' : ''}`} onClick={() => editNode(p.c, p.n.id, (n) => void (n.lut = `builtin:${id}`), 'lut')}>{l.name}</button>
            ))}
          </div>
        </div>
      ))}
      {cubes.length > 0 && (
        <>
          <div class="fm-lib-sub">The exhibit's LUTs</div>
          <div class="fm-lut-list">{cubes.map((a) => <button key={a.id} class={`small${cur === a.id ? ' on' : ''}`} onClick={() => editNode(p.c, p.n.id, (n) => void (n.lut = a.id), 'lut')}>{a.name}</button>)}</div>
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- scopes

function Scopes() {
  const refs = [useRef<HTMLCanvasElement>(null), useRef<HTMLCanvasElement>(null)];
  const kinds = scopeKinds.value;
  useEffect(() => {
    let n = 0;
    const hook = () => {
      if (n++ % (playing.value ? 8 : 4)) return;
      const tl = timeline();
      const f = film();
      const r = rendererFor('viewer:timeline');
      if (!tl || !f || !r) return;
      const frame = r.render(f, tl, playhead.value, { scale: Math.min(1, 384 / tl.width), playing: !!playing.value, rate: playing.value?.rate ?? 0 });
      if (!frame) return;
      const w = 256, h = Math.max(2, Math.round((256 * tl.height) / tl.width));
      const px = r.sample(frame, w, h);
      refs.forEach((ref, i) => {
        const cv = ref.current;
        if (!cv) return;
        const b = cv.getBoundingClientRect();
        if (cv.width !== Math.round(b.width) || cv.height !== Math.round(b.height)) {
          cv.width = Math.max(64, Math.round(b.width));
          cv.height = Math.max(64, Math.round(b.height));
        }
        drawScope(cv, scopeKinds.value[i], px, w, h);
      });
    };
    import('./state').then((m) => m.frameHooks.add(hook));
    return () => void import('./state').then((m) => m.frameHooks.delete(hook));
  }, []);
  const opts: [ScopeKind, string][] = [['waveform', 'Waveform'], ['parade', 'Parade'], ['vectorscope', 'Vectorscope'], ['histogram', 'Histogram']];
  return (
    <div class="fm-scopes">
      {[0, 1].map((i) => (
        <div key={i} class="fm-scope">
          <Select value={kinds[i]} onChange={(v) => { const k = [...kinds]; k[i] = v; scopeKinds.value = k; }} options={opts} />
          <canvas ref={refs[i]} />
        </div>
      ))}
    </div>
  );
}

export { exactFps };
