// The animation editor's side panels: Properties (tool options, the selection, the frame, the
// document or symbol), Library (symbols with previews, pictures and sounds, drag onto the stage)
// and Actions (frame scripts and button scripts in JavaScript, with code snippets).
import { useEffect, useRef, useState } from 'preact/hooks';
import type { AnimBlend, AnimBoneLink, AnimCamera, AnimElement, AnimFilter, AnimKeyframe, AnimLayer, AnimSymbol, Animation, Paint, VPath } from '../../shared/model';
import { compose, decompose, parsePath, segBounds, translation, mul, IDENTITY, type M } from '../../engine/anim/geom';
import { assetUrl } from '../../shared/api';
import { drawTimeline, timelineBounds } from '../../engine/anim/render';
import { frameCount, keyCamera, symbolOf } from '../../engine/anim/timeline';
import { EaseEditor, easeLabel } from './ease';
import { duplicateSymbol, deleteSymbols, keyAtFrame, symbolUses, uniqueName, wouldNest } from '../../engine/anim/edit';
import { Check, Color, Field, Modal, Num, Section, Select, Text, confirmBox, promptBox } from '../../ui/kit';
import { allVariables, assetsOf, doc } from '../state';
import {
  change, changeSelected, currentAnim, currentLayer, currentSymbol, currentTimeline, editorEnv, enterSymbol, fillColor, frame, groups, paintColor, panel, picRev, sel,
  selectedItems, selectionBounds, strokeColor, strokeWidth, symbolLevel, tool, toolOpts,
} from './model';
import { alignCmd, changeKeyframe, moveElements, newSymbolCmd, swapSymbolCmd, transformSelection } from './commands';
import { AS3_SNIPPETS, ClassesPanel, CodeEditor, ErrorsPanel, addClass, errorsAt, jumpLine, useErrors } from './actionscript';
import { syntaxCheck } from '../../engine/as3/compiler';

const FONTS = ['JetBrains Mono', 'sans-serif', 'serif', 'monospace', 'Arial', 'Georgia', 'Verdana', 'Courier New', 'Times New Roman'];
const BLENDS: [AnimBlend, string][] = [['normal', 'Normal'], ['multiply', 'Multiply'], ['screen', 'Screen'], ['overlay', 'Overlay'], ['darken', 'Darken'], ['lighten', 'Lighten'], ['difference', 'Difference'], ['add', 'Add'], ['hard-light', 'Hard light']];

export function SidePanel() {
  const a = currentAnim();
  const as3 = a?.script === 'as3';
  const errors = useErrors(a);
  const bad = errors.filter((e) => !e.warning).length;
  if (!as3 && (panel.value === 'classes' || panel.value === 'errors')) panel.value = 'actions';
  return (
    <div class="an-side">
      <div class="tabs">
        <button class={panel.value === 'props' ? 'active' : ''} onClick={() => (panel.value = 'props')} title="Properties (Ctrl+F3)">Properties</button>
        <button class={panel.value === 'library' ? 'active' : ''} onClick={() => (panel.value = 'library')} title="Library (Ctrl+L)">Library</button>
        <button class={panel.value === 'actions' ? 'active' : ''} onClick={() => (panel.value = 'actions')} title="Actions (F9)">Actions</button>
        {as3 && <button class={panel.value === 'classes' ? 'active' : ''} onClick={() => (panel.value = 'classes')} title="ActionScript class files">Classes</button>}
        {as3 && <button class={panel.value === 'errors' ? 'active' : ''} onClick={() => (panel.value = 'errors')} title="Compiler errors (Alt+F2)">Errors{bad ? <span class="an-errcount">{bad}</span> : null}</button>}
      </div>
      <div class="an-side-body">
        {panel.value === 'props' && <PropertiesPanel />}
        {panel.value === 'library' && <LibraryPanel />}
        {panel.value === 'actions' && <ActionsPanel />}
        {panel.value === 'classes' && as3 && <ClassesPanel />}
        {panel.value === 'errors' && as3 && <ErrorsPanel />}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Properties

function PropertiesPanel() {
  const a = currentAnim();
  const tl = currentTimeline();
  if (!a || !tl) return null;
  const items = selectedItems(a, tl);
  const t = tool.value;
  const drawing = !['select', 'subselect', 'transform', 'hand', 'zoom', 'bone', 'camera'].includes(t);
  return (
    <div>
      {(drawing || !items.length) && <ToolOptions />}
      {items.length > 0 && <SelectionProps a={a} />}
      {!items.length && <FrameProps />}
      {!items.length && <DocumentProps a={a} />}
    </div>
  );
}

function ToolOptions() {
  const t = tool.value;
  const o = toolOpts.value;
  const set = (patch: Partial<typeof o>) => (toolOpts.value = { ...o, ...patch });
  return (
    <Section title="Colours and tool">
      <div class="grid2">
        <Field label="Stroke"><Color value={strokeColor.value} onChange={(v) => (strokeColor.value = v)} allowNone /></Field>
        <Field label="Fill"><Color value={fillColor.value} onChange={(v) => (fillColor.value = v)} allowNone /></Field>
      </div>
      <div class="row" style={{ gap: '6px', marginBottom: '6px' }}>
        <button class="small" title="Swap stroke and fill (X)" onClick={() => { const s = strokeColor.value; strokeColor.value = fillColor.value; fillColor.value = s; }}>⇄ Swap</button>
        <button class="small" title="Black stroke, white fill" onClick={() => { strokeColor.value = '#000000'; fillColor.value = '#ffffff'; }}>Black and white</button>
      </div>
      <Field label="Stroke width"><Num value={strokeWidth.value} min={0} max={200} step={0.5} onChange={(v) => (strokeWidth.value = v)} /></Field>
      {t === 'rect' && <Field label="Corner radius"><Num value={o.radius} min={0} max={500} onChange={(v) => set({ radius: v })} /></Field>}
      {t === 'star' && (
        <div class="grid2">
          <Field label="Sides"><Num value={o.sides} min={3} max={32} step={1} onChange={(v) => set({ sides: Math.round(v) })} /></Field>
          <Field label="Star point size" hint="0…1: how deep the points are"><Num value={o.star} min={0.05} max={1} step={0.05} onChange={(v) => set({ star: v })} /></Field>
          <Check value={o.starOn} onChange={(v) => set({ starOn: v })} label="Star (not polygon)" />
        </div>
      )}
      {(t === 'brush' || t === 'eraser') && <Field label={t === 'brush' ? 'Brush size' : 'Eraser size'}><Num value={o.brush} min={1} max={200} onChange={(v) => set({ brush: v })} /></Field>}
      {t === 'eraser' && <Check value={o.faucet} onChange={(v) => set({ faucet: v })} label="Faucet: a click removes a whole fill or outline" />}
      {(t === 'pencil' || t === 'brush') && <Field label="Smoothing" hint="Higher: smoother, fewer points"><Num value={o.smooth} min={0.5} max={20} step={0.5} onChange={(v) => set({ smooth: v })} /></Field>}
      {t === 'brush' && (
        <div>
          <Check value={o.pressure} onChange={(v) => set({ pressure: v })} label="Pressure: thinner with a lighter touch (pens and tablets)" />
          <Check value={o.speed} onChange={(v) => set({ speed: v })} label="Speed: thinner when drawn fast" />
          <Field label={`Taper ${Math.round(o.taper * 100)}%`} hint="How much of each end thins to a point">
            <input type="range" min={0} max={50} value={Math.round(o.taper * 100)} onInput={(e) => set({ taper: Number(e.currentTarget.value) / 100 })} />
          </Field>
        </div>
      )}
      {t === 'text' && (
        <div class="grid2">
          <Field label="Font"><FontPick value={o.font} onChange={(v) => set({ font: v })} /></Field>
          <Field label="Size"><Num value={o.size} min={4} max={400} onChange={(v) => set({ size: v })} /></Field>
        </div>
      )}
    </Section>
  );
}

function FontPick(p: { value: string; onChange: (v: string) => void }) {
  const list = FONTS.includes(p.value) ? FONTS : [p.value, ...FONTS];
  return <Select value={p.value} onChange={p.onChange} options={list.map((f) => [f, f] as [string, string])} />;
}

function SelectionProps(p: { a: Animation }) {
  const a = p.a;
  const tl = currentTimeline()!;
  const items = selectedItems(a, tl);
  const b = selectionBounds(a, tl, editorEnv());
  const one = items.length === 1 ? items[0].el : null;
  const setBounds = (patch: Partial<{ x: number; y: number; w: number; h: number }>) => {
    if (!b) return;
    if (patch.x !== undefined || patch.y !== undefined) {
      const dx = (patch.x ?? b.x) - b.x, dy = (patch.y ?? b.y) - b.y;
      moveElements(new Map(items.map((it) => [`${it.layer.id}/${it.el.id}`, [dx, dy] as [number, number]])));
      return;
    }
    const sx = patch.w !== undefined && b.w > 0 ? patch.w / b.w : 1, sy = patch.h !== undefined && b.h > 0 ? patch.h / b.h : 1;
    transformSelection(mul(translation(b.x, b.y), mul([sx, 0, 0, sy, 0, 0], translation(-b.x, -b.y))));
  };
  return (
    <div>
      <Section title={one ? kindName(a, one) : `${items.length} elements`}>
        {b && (
          <div class="grid4">
            <Field label="X"><Num value={round(b.x)} onChange={(v) => setBounds({ x: v })} /></Field>
            <Field label="Y"><Num value={round(b.y)} onChange={(v) => setBounds({ y: v })} /></Field>
            <Field label="W"><Num value={round(b.w)} min={0.1} onChange={(v) => setBounds({ w: v })} /></Field>
            <Field label="H"><Num value={round(b.h)} min={0.1} onChange={(v) => setBounds({ h: v })} /></Field>
          </div>
        )}
        {one && 'matrix' in one && one.matrix && <TransformFields m={one.matrix} />}
      </Section>
      {one && items[0].layer.armature?.bones.length ? <BoneProps a={a} layerId={items[0].layer.id} el={one} /> : null}
      {one?.kind === 'instance' && <InstanceProps a={a} el={one} />}
      {one?.kind === 'shape' && <ShapeProps el={one} />}
      {items.length > 1 && items.every((it) => it.el.kind === 'shape') && <ShapeProps el={items[0].el as Extract<AnimElement, { kind: 'shape' }>} />}
      {one?.kind === 'text' && <TextProps el={one} />}
      {one?.kind === 'bitmap' && <BitmapProps el={one} />}
      {one?.kind === 'group' && (
        <Section title="Group">
          <p class="small muted">{one.children.length} elements. Double-click it on the stage to edit inside; Ctrl+Shift+G ungroups.</p>
          <button class="small" onClick={() => { groups.value = { layer: items[0].layer.id, ids: [...(groups.value?.ids ?? []), one.id] }; sel.value = []; }}>Edit group</button>
        </Section>
      )}
      <AlignSection count={items.length} />
    </div>
  );
}

/** The bone an element hangs from (Bone tool armatures): joint turning and limits. */
function BoneProps(p: { a: Animation; layerId: string; el: AnimElement }) {
  const tl = currentTimeline()!;
  const layer = tl.layers.find((l) => l.id === p.layerId);
  const arm = layer?.armature;
  if (!layer || !arm) return null;
  const bone = arm.bones.find((b) => b.el === p.el.id);
  const kids = arm.bones.filter((b) => b.parent === p.el.id).length;
  if (!bone && !kids) return null;
  const k = keyAtFrame(layer, frame.value);
  const parentEl = bone ? k?.elements.find((e) => e.id === bone.parent) : null;
  const setBone = (fn: (b: AnimBoneLink) => void) => change((_a, t) => {
    const b = t.layers.find((l) => l.id === p.layerId)?.armature?.bones.find((x) => x.el === p.el.id);
    if (b) fn(b);
  });
  const limited = !!bone && (bone.min !== undefined || bone.max !== undefined);
  return (
    <Section title="Bone">
      {bone ? (
        <div>
          <p class="small muted" style={{ marginTop: 0 }}>Hangs from {parentEl ? kindName(p.a, parentEl) : 'an element'}{kids ? `; ${kids} bone${kids === 1 ? '' : 's'} hang from it` : ''}. Drag it with the Selection tool to pose the chain (Alt+drag moves it freely).</p>
          <Check value={!bone.fixed} onChange={(v) => setBone((b) => { if (v) delete b.fixed; else b.fixed = true; })} label="Joint turns" />
          {!bone.fixed && <Check value={limited} onChange={(v) => setBone((b) => { if (v) { b.min = -45; b.max = 45; } else { delete b.min; delete b.max; } })} label="Limit turning" />}
          {!bone.fixed && limited && (
            <div class="grid2">
              <Field label="Least (°)"><Num value={bone.min ?? -180} min={-180} max={0} step={1} onChange={(v) => setBone((b) => void (b.min = v))} /></Field>
              <Field label="Most (°)"><Num value={bone.max ?? 180} min={0} max={180} step={1} onChange={(v) => setBone((b) => void (b.max = v))} /></Field>
            </div>
          )}
        </div>
      ) : <p class="small muted" style={{ marginTop: 0 }}>The root of an armature: {kids} bone{kids === 1 ? '' : 's'} hang from it. Dragging it moves the whole armature.</p>}
      <div class="row" style={{ gap: '6px' }}>
        {bone && <button class="small" onClick={() => change((_a, t) => {
          const l = t.layers.find((x) => x.id === p.layerId);
          if (!l?.armature) return;
          l.armature.bones = l.armature.bones.filter((b) => b.el !== p.el.id);
          if (!l.armature.bones.length) delete l.armature;
        })}>Remove bone</button>}
        <button class="small" onClick={() => change((_a, t) => {
          const l = t.layers.find((x) => x.id === p.layerId);
          if (l) delete l.armature;
        })}>Remove all bones</button>
      </div>
    </Section>
  );
}

function kindName(a: Animation, el: AnimElement): string {
  switch (el.kind) {
    case 'instance': {
      const s = symbolOf(a, el.symbol);
      return `${s?.kind === 'movieclip' ? 'Movie clip' : s?.kind === 'button' ? 'Button' : 'Graphic'}: ${s?.name ?? '?'}`;
    }
    case 'shape': return 'Shape';
    case 'text': return el.variable ? 'Dynamic text' : 'Text';
    case 'bitmap': return 'Picture';
    case 'group': return 'Group';
  }
}

function round(v: number) {
  return Math.round(v * 100) / 100;
}

function TransformFields(p: { m: M }) {
  const d = decompose(p.m);
  const rot = (d.ky * 180) / Math.PI;
  const skew = ((d.kx - d.ky) * 180) / Math.PI;
  const set = (patch: Partial<{ rot: number; sx: number; sy: number }>) =>
    changeSelected((el) => {
      const m = (el as any).matrix as M | undefined;
      if (!m) return;
      const cur = decompose(m);
      const ky = patch.rot !== undefined ? (patch.rot * Math.PI) / 180 : cur.ky;
      const kx = ky + (cur.kx - cur.ky);
      (el as any).matrix = compose({ ...cur, ky, kx, sx: patch.sx !== undefined ? patch.sx / 100 : cur.sx, sy: patch.sy !== undefined ? patch.sy / 100 : cur.sy });
    });
  return (
    <div class="grid4">
      <Field label="Rotate °"><Num value={round(rot)} onChange={(v) => set({ rot: v })} /></Field>
      <Field label="Scale X %"><Num value={round(d.sx * 100)} onChange={(v) => set({ sx: v })} /></Field>
      <Field label="Scale Y %"><Num value={round(d.sy * 100)} onChange={(v) => set({ sy: v })} /></Field>
      <Field label="Skew °"><span class="small muted">{round(skew)}</span></Field>
    </div>
  );
}

type Inst = Extract<AnimElement, { kind: 'instance' }>;

function InstanceProps(p: { a: Animation; el: Inst }) {
  const el = p.el;
  const sym = symbolOf(p.a, el.symbol);
  const setEl = (fn: (x: Inst) => void, key = '') => changeSelected((x) => void (x.kind === 'instance' && fn(x)), key);
  const effect = el.cx ? 'advanced' : el.tint ? 'tint' : el.brightness !== undefined ? 'brightness' : 'none';
  const total = sym ? frameCount(sym.timeline) : 1;
  const others = p.a.library.filter((s) => !wouldNest(p.a, symbolLevel()?.symbol ?? null, s.id));
  return (
    <div>
      <Section title="Instance">
        <Field label="Symbol">
          <div class="row">
            <Select value={el.symbol} onChange={(v) => swapSymbolCmd(v)} options={others.map((s) => [s.id, s.name] as [string, string])} />
            <button class="small" title="Edit the symbol" onClick={() => sym && enterSymbol(sym.id, null)}>Edit</button>
          </div>
        </Field>
        <Field label="Instance name" hint="Scripts reach it as this.name (letters, digits and _)">
          <Text value={el.name ?? ''} onChange={(v) => setEl((x) => { const n = v.trim().replace(/[^\w$]/g, '_'); if (n) x.name = n; else delete x.name; })} placeholder="(none)" mono />
        </Field>
        {sym?.kind === 'graphic' && (
          <div class="grid2">
            <Field label="Looping">
              <Select value={el.loop ?? 'loop'} onChange={(v) => setEl((x) => void (x.loop = v as Inst['loop']))} options={[['loop', 'Loop'], ['once', 'Play once'], ['single', 'Single frame']]} />
            </Field>
            <Field label={`First frame (1–${total})`}><Num value={(el.firstFrame ?? 0) + 1} min={1} max={total} step={1} onChange={(v) => setEl((x) => void (x.firstFrame = Math.max(0, Math.round(v) - 1)))} /></Field>
          </div>
        )}
        {sym?.kind === 'button' && (
          <p class="small muted">
            Buttons show their Up, Over and Down frames as visitors touch them (the Hit frame is where they react).{' '}
            <a href="#" onClick={(e) => { e.preventDefault(); panel.value = 'actions'; }}>{el.onRelease?.trim() ? 'Edit its script' : 'Add a script'}</a> for when it is released.
          </p>
        )}
      </Section>
      <Section title="Colour effect">
        <Field label={`Alpha ${Math.round((el.alpha ?? 1) * 100)} %`}>
          <input type="range" min={0} max={100} value={Math.round((el.alpha ?? 1) * 100)} onInput={(e) => setEl((x) => void (x.alpha = Number(e.currentTarget.value) / 100), 'alpha')} />
        </Field>
        <Field label="Style">
          <Select value={effect} onChange={(v) => setEl((x) => {
            delete x.cx;
            delete x.tint;
            delete x.brightness;
            if (v === 'brightness') x.brightness = 0;
            if (v === 'tint') x.tint = ['#ff0000', 0.5];
            if (v === 'advanced') x.cx = [1, 1, 1, 0, 0, 0];
          })} options={[['none', 'None'], ['brightness', 'Brightness'], ['tint', 'Tint'], ['advanced', 'Advanced']]} />
        </Field>
        {effect === 'brightness' && (
          <Field label={`Brightness ${Math.round((el.brightness ?? 0) * 100)} %`}>
            <input type="range" min={-100} max={100} value={Math.round((el.brightness ?? 0) * 100)} onInput={(e) => setEl((x) => void (x.brightness = Number(e.currentTarget.value) / 100), 'bright')} />
          </Field>
        )}
        {effect === 'tint' && el.tint && (
          <div class="grid2">
            <Field label="Tint colour"><Color value={el.tint[0]} onChange={(v) => setEl((x) => void (x.tint = [v, x.tint?.[1] ?? 0.5]))} /></Field>
            <Field label={`Amount ${Math.round(el.tint[1] * 100)} %`}>
              <input type="range" min={0} max={100} value={Math.round(el.tint[1] * 100)} onInput={(e) => setEl((x) => void (x.tint = [x.tint?.[0] ?? '#ff0000', Number(e.currentTarget.value) / 100]), 'tint')} />
            </Field>
          </div>
        )}
        {effect === 'advanced' && el.cx && (
          <div class="grid3">
            {['Red ×', 'Green ×', 'Blue ×', 'Red +', 'Green +', 'Blue +'].map((label, i) => (
              <Field key={label} label={label}>
                <Num value={el.cx![i]} min={i < 3 ? -2 : -255} max={i < 3 ? 2 : 255} step={i < 3 ? 0.05 : 1} onChange={(v) => setEl((x) => { if (x.cx) x.cx[i] = v; })} />
              </Field>
            ))}
          </div>
        )}
        <Field label="Blending">
          <Select value={el.blend ?? 'normal'} onChange={(v) => setEl((x) => { if (v === 'normal') delete x.blend; else x.blend = v; })} options={BLENDS} />
        </Field>
      </Section>
      <FiltersSection el={el} setEl={setEl} />
    </div>
  );
}

function FiltersSection(p: { el: Inst; setEl: (fn: (x: Inst) => void, key?: string) => void }) {
  const list = p.el.filters ?? [];
  const add = (f: AnimFilter) => p.setEl((x) => void (x.filters = [...(x.filters ?? []), f]));
  const set = (i: number, patch: Record<string, unknown>) => p.setEl((x) => {
    const f = x.filters?.[i];
    if (f) Object.assign(f, patch);
  }, `filter-${i}`);
  return (
    <Section title="Filters" actions={
      <span class="row" style={{ gap: '4px' }}>
        <button class="small" onClick={() => add({ type: 'shadow', color: '#00000099', blur: 8, distance: 6, angle: 45 })}>+ Shadow</button>
        <button class="small" onClick={() => add({ type: 'glow', color: '#ffd33d', blur: 12 })}>+ Glow</button>
        <button class="small" onClick={() => add({ type: 'blur', blur: 6 })}>+ Blur</button>
      </span>
    }>
      {!list.length && <p class="small muted">No filters.</p>}
      {list.map((f, i) => (
        <div class="an-filter" key={i}>
          <div class="row">
            <b class="grow small">{f.type === 'shadow' ? 'Drop shadow' : f.type === 'glow' ? 'Glow' : 'Blur'}</b>
            <button class="icon ghost" title="Remove" onClick={() => p.setEl((x) => void (x.filters = (x.filters ?? []).filter((_, j) => j !== i)))}>✕</button>
          </div>
          <div class="grid3">
            <Field label="Blur"><Num value={f.blur} min={0} max={100} onChange={(v) => set(i, { blur: v })} /></Field>
            {f.type !== 'blur' && <Field label="Colour"><Color value={f.color} onChange={(v) => set(i, { color: v })} /></Field>}
            {f.type === 'shadow' && <Field label="Distance"><Num value={f.distance} min={0} max={200} onChange={(v) => set(i, { distance: v })} /></Field>}
            {f.type === 'shadow' && <Field label="Angle °"><Num value={f.angle} min={-360} max={360} onChange={(v) => set(i, { angle: v })} /></Field>}
          </div>
        </div>
      ))}
    </Section>
  );
}

type ShapeEl = Extract<AnimElement, { kind: 'shape' }>;

function ShapeProps(p: { el: ShapeEl }) {
  const first = p.el.paths[0];
  if (!first) return null;
  const setPaths = (fn: (path: VPath, el: ShapeEl) => void, key = '') => changeSelected((x) => {
    if (x.kind !== 'shape') return;
    for (const path of x.paths) fn(path, x);
  }, key);
  const fill = first.fill;
  const fillKind = !fill ? 'none' : typeof fill === 'string' ? 'solid' : fill.type;
  const gradientFor = (type: 'linear' | 'radial', path: VPath): Paint => {
    const b = segBounds(parsePath(path.d)).box() ?? { x: 0, y: 0, w: 100, h: 100 };
    const c = paintColor(path.fill) || '#4493f8';
    const stops: [number, string][] = [[0, '#ffffff'], [1, c]];
    return type === 'linear'
      ? { type, stops, x1: b.x, y1: b.y + b.h / 2, x2: b.x + b.w, y2: b.y + b.h / 2 }
      : { type, stops, x1: b.x + b.w / 2, y1: b.y + b.h / 2, x2: b.x + b.w / 2, y2: b.y + b.h / 2, r: Math.max(b.w, b.h) / 2 };
  };
  return (
    <Section title="Fill and stroke">
      <Field label="Fill">
        <Select value={fillKind as string} onChange={(v) => setPaths((path) => {
          if (v === 'none') delete path.fill;
          else if (v === 'solid') path.fill = paintColor(path.fill) || fillColor.value || '#4493f8';
          else if (v === 'linear' || v === 'radial') path.fill = gradientFor(v, path);
        })} options={[['none', 'None'], ['solid', 'Solid colour'], ['linear', 'Linear gradient'], ['radial', 'Radial gradient'], ...(fillKind === 'bitmap' ? [['bitmap', 'Picture'] as [string, string]] : [])]} />
      </Field>
      {fillKind === 'solid' && <Field label="Fill colour"><Color value={fill as string} onChange={(v) => setPaths((path) => void (path.fill = v))} /></Field>}
      {(fillKind === 'linear' || fillKind === 'radial') && typeof fill === 'object' && fill.type !== 'bitmap' && (
        <div>
          {fill.stops.map(([at, color], i) => (
            <div class="row" key={i} style={{ gap: '6px' }}>
              <Color value={color} onChange={(v) => setPaths((path) => { if (typeof path.fill === 'object' && path.fill.type !== 'bitmap') path.fill.stops[i] = [path.fill.stops[i][0], v]; })} />
              <Num value={Math.round(at * 100)} min={0} max={100} width={56} onChange={(v) => setPaths((path) => { if (typeof path.fill === 'object' && path.fill.type !== 'bitmap') path.fill.stops[i] = [v / 100, path.fill.stops[i][1]]; })} />
              <span class="small muted">%</span>
              {fill.stops.length > 2 && <button class="icon ghost" onClick={() => setPaths((path) => { if (typeof path.fill === 'object' && path.fill.type !== 'bitmap') path.fill.stops.splice(i, 1); })}>✕</button>}
            </div>
          ))}
          <button class="small" onClick={() => setPaths((path) => { if (typeof path.fill === 'object' && path.fill.type !== 'bitmap') path.fill.stops.push([1, '#000000']); path.fill && typeof path.fill === 'object' && path.fill.type !== 'bitmap' && path.fill.stops.sort((x, y) => x[0] - y[0]); })}>+ Colour stop</button>
        </div>
      )}
      <div class="grid2">
        <Field label="Stroke"><Color value={typeof first.stroke === 'string' ? first.stroke : ''} allowNone onChange={(v) => setPaths((path) => { if (v) { path.stroke = v; path.width ??= strokeWidth.value || 1; } else delete path.stroke; })} /></Field>
        <Field label="Width"><Num value={first.width ?? 1} min={0} max={200} step={0.5} onChange={(v) => setPaths((path) => void (path.width = v))} /></Field>
        <Field label="Cap"><Select value={first.cap ?? 'butt'} onChange={(v) => setPaths((path) => void (path.cap = v))} options={[['butt', 'None'], ['round', 'Round'], ['square', 'Square']]} /></Field>
        <Field label="Join"><Select value={first.join ?? 'miter'} onChange={(v) => setPaths((path) => void (path.join = v))} options={[['miter', 'Miter'], ['round', 'Round'], ['bevel', 'Bevel']]} /></Field>
      </div>
      {p.el.paths.length > 1 && <p class="small muted">{p.el.paths.length} paths: changes apply to all of them (use the paint bucket and ink bottle for one).</p>}
    </Section>
  );
}

type TextEl = Extract<AnimElement, { kind: 'text' }>;

function TextProps(p: { el: TextEl }) {
  const el = p.el;
  const setEl = (fn: (x: TextEl) => void, key = '') => changeSelected((x) => void (x.kind === 'text' && fn(x)), key);
  const vars = allVariables();
  return (
    <Section title="Text">
      <Field label="Text"><Text value={el.text} multiline onChange={(v) => setEl((x) => void (x.text = v))} /></Field>
      <div class="grid2">
        <Field label="Font"><FontPick value={el.font} onChange={(v) => setEl((x) => void (x.font = v))} /></Field>
        <Field label="Size"><Num value={el.size} min={4} max={400} onChange={(v) => setEl((x) => void (x.size = v))} /></Field>
        <Field label="Colour"><Color value={el.color} onChange={(v) => setEl((x) => void (x.color = v))} /></Field>
        <Field label="Align"><Select value={el.align} onChange={(v) => setEl((x) => void (x.align = v as TextEl['align']))} options={[['left', 'Left'], ['center', 'Centre'], ['right', 'Right']]} /></Field>
        <Field label="Line height"><Num value={el.lineHeight ?? 1.2} min={0.5} max={4} step={0.05} onChange={(v) => setEl((x) => void (x.lineHeight = v))} /></Field>
        <Field label="Box width" hint="0: one line per line of text; otherwise lines wrap"><Num value={el.w} min={0} max={5000} onChange={(v) => setEl((x) => void (x.w = v))} /></Field>
      </div>
      <div class="row" style={{ gap: '12px' }}>
        <Check value={!!el.bold} onChange={(v) => setEl((x) => void (x.bold = v || undefined))} label="Bold" />
        <Check value={!!el.italic} onChange={(v) => setEl((x) => void (x.italic = v || undefined))} label="Italic" />
      </div>
      <Field label="Dynamic: shows the variable" hint="The text shows this exhibit variable while the exhibit runs ({name} placeholders in the text also work)">
        <Select value={el.variable ?? ''} onChange={(v) => setEl((x) => { if (v) x.variable = v; else delete x.variable; })} options={[['', '(static text)'], ...vars.map((v) => [v, v] as [string, string])]} />
      </Field>
      <Field label="Instance name"><Text value={el.name ?? ''} mono placeholder="(none)" onChange={(v) => setEl((x) => { const n = v.trim().replace(/[^\w$]/g, '_'); if (n) x.name = n; else delete x.name; })} /></Field>
    </Section>
  );
}

type BitmapEl = Extract<AnimElement, { kind: 'bitmap' }>;

function BitmapProps(p: { el: BitmapEl }) {
  const el = p.el;
  const pics = assetsOf('image');
  const as = doc.value?.assets[el.asset];
  const setEl = (fn: (x: BitmapEl) => void) => changeSelected((x) => void (x.kind === 'bitmap' && fn(x)));
  return (
    <Section title="Picture">
      <Field label="Picture"><Select value={el.asset} onChange={(v) => setEl((x) => void (x.asset = v))} options={pics.map((a) => [a.id, a.name] as [string, string])} /></Field>
      <div class="grid2">
        <Field label="Width"><Num value={el.w} min={1} onChange={(v) => setEl((x) => void (x.w = v))} /></Field>
        <Field label="Height"><Num value={el.h} min={1} onChange={(v) => setEl((x) => void (x.h = v))} /></Field>
      </div>
      {as?.width && as?.height && <button class="small" onClick={() => setEl((x) => { x.w = as.width!; x.h = as.height!; })}>Original size ({as.width} × {as.height})</button>}
      <Field label="Instance name"><Text value={el.name ?? ''} mono placeholder="(none)" onChange={(v) => setEl((x) => { const n = v.trim().replace(/[^\w$]/g, '_'); if (n) x.name = n; else delete x.name; })} /></Field>
    </Section>
  );
}

function AlignSection(p: { count: number }) {
  const [stage, setStage] = useState(p.count < 2);
  useEffect(() => setStage(p.count < 2), [p.count]);
  const b = (how: Parameters<typeof alignCmd>[0], label: string, title: string) => <button class="small" title={title} onClick={() => alignCmd(how, stage)}>{label}</button>;
  return (
    <Section title="Align" open={p.count > 1}>
      <div class="row an-align">
        {b('left', '⇤', 'Align left edges')}
        {b('hcenter', '↔', 'Align horizontal centres')}
        {b('right', '⇥', 'Align right edges')}
        {b('top', '⤒', 'Align top edges')}
        {b('vcenter', '↕', 'Align vertical centres')}
        {b('bottom', '⤓', 'Align bottom edges')}
        {b('hspace', '⋯', 'Space evenly across')}
        {b('vspace', '⋮', 'Space evenly down')}
      </div>
      <Check value={stage} onChange={setStage} label="To the stage" />
    </Section>
  );
}

function FrameProps() {
  const l = currentLayer();
  const [easing, setEasing] = useState(false);
  if (!l) return null;
  const k = keyAtFrame(l, frame.value);
  const sounds = assetsOf('audio');
  if (!k) return (
    <Section title="Frame">
      <p class="small muted">Frame {frame.value + 1} is past the end of layer “{l.name}”. Press F6 or F7 to add a keyframe here, F5 to stretch the layer.</p>
    </Section>
  );
  const hasGuide = !!l.guide;
  return (
    <Section title={`Frame ${frame.value + 1} · ${l.name}`}>
      <p class="small muted" style={{ marginTop: 0 }}>
        {k.at === frame.value ? 'Keyframe' : `In the keyframe of frame ${k.at + 1}`}, {k.duration} frame{k.duration === 1 ? '' : 's'}{k.elements.length ? '' : ', blank'}.
      </p>
      {l.kind === 'camera' && <CameraFields l={l} k={k} />}
      <Field label="Label" hint="Scripts and exhibit actions can go to a frame by its label">
        <Text value={k.label ?? ''} placeholder="(none)" onChange={(v) => changeKeyframe((kk) => { const s = v.trim(); if (s) kk.label = s; else delete kk.label; })} />
      </Field>
      <Field label="Sound" hint="Starts when this keyframe is entered">
        <Select value={k.sound ?? ''} onChange={(v) => changeKeyframe((kk) => { if (v) kk.sound = v; else delete kk.sound; })} options={[['', '(none)'], ...sounds.map((s) => [s.id, s.name] as [string, string])]} />
      </Field>
      <Field label="Script">
        <div class="row">
          <span class="small muted grow">{k.script?.trim() ? `${k.script.trim().split('\n').length} line(s)` : 'none'}</span>
          <button class="small" onClick={() => (panel.value = 'actions')}>Actions… (F9)</button>
        </div>
      </Field>
      <Field label="Tween">
        <Select value={k.tween?.type ?? ''} onChange={(v) => changeKeyframe((kk) => {
          if (!v) delete kk.tween;
          else kk.tween = { ...(kk.tween ?? { ease: 0 }), type: v as 'classic' | 'shape' };
        })} options={[['', 'None'], ['classic', 'Classic tween'], ['shape', 'Shape tween']]} />
      </Field>
      {k.tween && (
        <div>
          {k.tween.curve || k.tween.preset ? (
            <Field label="Ease">
              <div class="row">
                <span class="small grow">{easeLabel(k.tween)}</span>
                <button class="small" title="Back to the simple ease slider" onClick={() => changeKeyframe((kk) => { if (kk.tween) { delete kk.tween.curve; delete kk.tween.preset; } })}>Simple</button>
              </div>
            </Field>
          ) : (
            <Field label={`Ease ${k.tween.ease > 0 ? 'out' : k.tween.ease < 0 ? 'in' : ''} ${k.tween.ease}`}>
              <input type="range" min={-100} max={100} value={k.tween.ease} onInput={(e) => changeKeyframe((kk) => { if (kk.tween) kk.tween.ease = Number(e.currentTarget.value); }, 'ease')} />
            </Field>
          )}
          <button class="small" style={{ marginBottom: '6px' }} title="Edit the ease as a curve, or pick a named ease" onClick={() => setEasing(true)}>✎ Custom ease…</button>
          {easing && <EaseEditor tween={k.tween} onClose={() => setEasing(false)} onApply={(patch) => changeKeyframe((kk) => {
            if (!kk.tween) return;
            kk.tween.ease = patch.ease;
            if (patch.curve) kk.tween.curve = patch.curve;
            else delete kk.tween.curve;
            if (patch.preset) kk.tween.preset = patch.preset;
            else delete kk.tween.preset;
          })} />}
          {k.tween.type === 'classic' && (
            <div class="grid2">
              <Field label="Rotate">
                <Select value={String(Math.sign(k.tween.rotate ?? 0))} onChange={(v) => changeKeyframe((kk) => {
                  if (!kk.tween) return;
                  const turns = Math.max(1, Math.abs(kk.tween.rotate ?? 0));
                  if (v === '0') delete kk.tween.rotate;
                  else kk.tween.rotate = Number(v) * turns;
                })} options={[['0', 'Auto (the shorter way)'], ['1', 'Clockwise'], ['-1', 'Anticlockwise']]} />
              </Field>
              {(k.tween.rotate ?? 0) !== 0 && <Field label="Turns"><Num value={Math.abs(k.tween.rotate ?? 0)} min={1} max={50} step={1} onChange={(v) => changeKeyframe((kk) => { if (kk.tween) kk.tween.rotate = Math.sign(kk.tween.rotate ?? 1) * Math.max(1, Math.round(v)); })} /></Field>}
              {hasGuide && <Check value={!!k.tween.orient} onChange={(v) => changeKeyframe((kk) => { if (kk.tween) kk.tween.orient = v || undefined; })} label="Orient to path" />}
            </div>
          )}
          {!hasGuide && k.tween.type === 'classic' && <p class="small muted">To move along a path, add a classic motion guide (⤳ under the layers) and draw the path on it.</p>}
        </div>
      )}
    </Section>
  );
}

/** The camera at a camera keyframe: where it looks, how far it zooms, how it is turned. */
function CameraFields(p: { l: AnimLayer; k: AnimKeyframe }) {
  const a = currentAnim();
  if (!a) return null;
  const c = keyCamera(p.l, p.l.keyframes.indexOf(p.k), a.width, a.height);
  const set = (patch: Partial<AnimCamera>) => changeKeyframe((kk) => void (kk.camera = { ...c, ...patch }));
  return (
    <div>
      <div class="grid2">
        <Field label="Looks at X"><Num value={Math.round(c.x * 100) / 100} step={1} onChange={(v) => set({ x: v })} /></Field>
        <Field label="Looks at Y"><Num value={Math.round(c.y * 100) / 100} step={1} onChange={(v) => set({ y: v })} /></Field>
        <Field label="Zoom %"><Num value={Math.round(c.zoom * 1000) / 10} min={1} max={5000} step={5} onChange={(v) => set({ zoom: Math.max(0.01, v / 100) })} /></Field>
        <Field label="Rotation °"><Num value={Math.round(c.rotation * 10) / 10} min={-3600} max={3600} step={1} onChange={(v) => set({ rotation: v })} /></Field>
      </div>
      <div class="row" style={{ gap: '6px', marginBottom: '6px' }}>
        <button class="small" onClick={() => set({ x: a.width / 2, y: a.height / 2, zoom: 1, rotation: 0 })}>Reset camera</button>
        <span class="small muted">{p.k.camera ? '' : 'Same as the keyframe before'}</span>
      </div>
    </div>
  );
}

function DocumentProps(p: { a: Animation }) {
  const a = p.a;
  const sym = currentSymbol(a);
  if (sym) return (
    <Section title={`Symbol: ${sym.name}`}>
      <Field label="Name"><Text value={sym.name} onChange={(v) => v.trim() && change((an) => { const s = an.library.find((x) => x.id === sym.id); if (s) s.name = v.trim(); })} /></Field>
      <Field label="Behaviour">
        <Select value={sym.kind} onChange={(v) => change((an) => { const s = an.library.find((x) => x.id === sym.id); if (s) s.kind = v; })} options={[['graphic', 'Graphic (plays with its parent)'], ['movieclip', 'Movie clip (own playhead, scripts)'], ['button', 'Button (Up, Over, Down, Hit)']]} />
      </Field>
      {sym.kind === 'button' && <p class="small muted">Frame 1 is Up, 2 Over, 3 Down, 4 Hit (where it reacts; Up when empty).</p>}
      {a.script === 'as3' && sym.kind !== 'graphic' && <LinkageFields a={a} sym={sym} />}
      <p class="small muted">Esc or a double-click on an empty part of the stage goes back.</p>
    </Section>
  );
  return (
    <Section title="Document">
      <Field label="Name"><Text value={a.name} onChange={(v) => v.trim() && change((an) => void (an.name = v.trim()))} /></Field>
      <div class="grid2">
        <Field label="Width"><Num value={a.width} min={16} max={8192} step={1} onChange={(v) => change((an) => void (an.width = Math.round(v)))} /></Field>
        <Field label="Height"><Num value={a.height} min={16} max={8192} step={1} onChange={(v) => change((an) => void (an.height = Math.round(v)))} /></Field>
        <Field label="Frame rate (fps)"><Num value={a.fps} min={1} max={120} step={1} onChange={(v) => change((an) => void (an.fps = Math.round(v)))} /></Field>
        <Field label="Stage colour"><Color value={a.background} allowNone onChange={(v) => change((an) => void (an.background = v))} /></Field>
      </div>
      <Field label="Scripts" hint="The language of frame scripts and button scripts">
        <Select value={a.script ?? 'js'} onChange={async (v) => {
          const has = [a.timeline, ...a.library.map((x) => x.timeline)].some((tl) => tl.layers.some((l) => l.keyframes.some((k) => k.script?.trim())));
          if (has && !(await confirmBox(v === 'as3' ? 'Switch the scripts to ActionScript 3.0?' : 'Switch the scripts to JavaScript?', 'The scripts there are kept as they are: they will need rewriting in the new language.'))) return;
          change((an) => void (an.script = v as 'js' | 'as3'));
        }} options={[['js', 'JavaScript'], ['as3', 'ActionScript 3.0']]} />
      </Field>
      {a.script === 'as3' && (
        <Field label="Document class" hint="The main timeline is an instance of it (empty: a plain MovieClip)">
          <div class="row" style={{ gap: '6px' }}>
            <div class="grow"><Text value={a.docClass ?? ''} placeholder="Main" onChange={(v) => change((an) => { if (v.trim()) an.docClass = v.trim(); else delete an.docClass; })} /></div>
            {a.docClass?.trim() && <button class="small" title="Edit its ActionScript file (made if missing)" onClick={() => addClass(a.docClass!.trim(), 'flash.display.MovieClip', true)}>✎</button>}
          </div>
        </Field>
      )}
    </Section>
  );
}

/** Export for ActionScript: a symbol's class and base class. */
function LinkageFields(p: { a: Animation; sym: AnimSymbol }) {
  const { sym } = p;
  const base = sym.base?.trim() || (sym.kind === 'button' ? 'flash.display.SimpleButton' : 'flash.display.MovieClip');
  const set = (patch: (s: AnimSymbol) => void) => change((an) => { const s = an.library.find((x) => x.id === sym.id); if (s) patch(s); });
  return (
    <div>
      <Check value={!!sym.linkage} onChange={(v) => set((s) => { if (v) s.linkage = (sym.name.replace(/[^\w]/g, '') || 'Symbol').replace(/^\d/, '_$&'); else { delete s.linkage; delete s.base; } })} label="Export for ActionScript" />
      {sym.linkage !== undefined && (
        <>
          <Field label="Class" hint="new Enemy() makes one; its timeline plays inside">
            <div class="row" style={{ gap: '6px' }}>
              <div class="grow"><Text value={sym.linkage} onChange={(v) => set((s) => void (s.linkage = v.trim()))} /></div>
              <button class="small" title="Write this class (an ActionScript file)" onClick={() => addClass(sym.linkage!, base)}>✎</button>
            </div>
          </Field>
          <Field label="Base class"><Text value={sym.base ?? ''} placeholder={base} onChange={(v) => set((s) => { if (v.trim()) s.base = v.trim(); else delete s.base; })} /></Field>
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Library

/** A symbol's first frame, fitted in a small canvas. */
export function SymbolThumb(p: { a: Animation; sym: AnimSymbol | null; w: number; h: number; frame?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const rev = picRev.value;
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const dpr = window.devicePixelRatio || 1;
    c.width = p.w * dpr;
    c.height = p.h * dpr;
    const ctx = c.getContext('2d')!;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, c.width, c.height);
    const tl = p.sym ? p.sym.timeline : p.a.timeline;
    const f = Math.min(p.frame ?? 0, frameCount(tl) - 1);
    const env = editorEnv({ hidden: () => false, outline: () => null, showGuides: false });
    const b = p.sym ? timelineBounds(p.a, tl, f, IDENTITY, env) : { x: 0, y: 0, w: p.a.width, h: p.a.height };
    if (!b || b.w <= 0 || b.h <= 0) return;
    const s = Math.min((p.w * dpr - 8) / b.w, (p.h * dpr - 8) / b.h, 4 * dpr);
    ctx.setTransform(s, 0, 0, s, (p.w * dpr - b.w * s) / 2 - b.x * s, (p.h * dpr - b.h * s) / 2 - b.y * s);
    if (!p.sym && p.a.background) {
      ctx.fillStyle = p.a.background;
      ctx.fillRect(0, 0, p.a.width, p.a.height);
    }
    drawTimeline(ctx, p.a, tl, f, env);
  });
  void rev;
  return <canvas ref={ref} style={{ width: `${p.w}px`, height: `${p.h}px` }} />;
}

function LibraryPanel() {
  const a = currentAnim();
  const [pick, setPick] = useState('');
  const [filter, setFilter] = useState('');
  const [editing, setEditing] = useState<AnimSymbol | null>(null);
  if (!a) return null;
  const syms = a.library.filter((s) => !filter || s.name.toLowerCase().includes(filter.toLowerCase())).sort((x, y) => (x.folder ?? '').localeCompare(y.folder ?? '') || x.name.localeCompare(y.name));
  const chosen = a.library.find((s) => s.id === pick) ?? null;
  const pics = assetsOf('image');
  const sounds = assetsOf('audio');
  const folders = [...new Set(syms.map((s) => s.folder ?? ''))];
  const make = async (kind: AnimSymbol['kind']) => {
    const name = await promptBox(`New ${kind === 'movieclip' ? 'movie clip' : kind} symbol`, uniqueName(a.library.map((s) => s.name), 'Symbol', true));
    if (!name?.trim()) return;
    const id = newSymbolCmd(name.trim(), kind);
    if (id) enterSymbol(id, null);
  };
  const remove = async (s: AnimSymbol) => {
    const n = symbolUses(a, s.id);
    if (n && !(await confirmBox(`Delete “${s.name}”?`, `It is used ${n} time${n === 1 ? '' : 's'}; those instances go too.`, 'Delete', true))) return;
    change((an) => deleteSymbols(an, [s.id]));
    setPick('');
  };
  return (
    <div class="an-library">
      <div class="an-lib-preview">
        {chosen ? <SymbolThumb a={a} sym={chosen} w={260} h={120} /> : <span class="small muted">{a.library.length ? 'Choose a symbol to see it' : 'No symbols yet: select something on the stage and press F8.'}</span>}
      </div>
      <div class="row" style={{ gap: '4px', margin: '6px 0' }}>
        <input type="search" placeholder="Search" value={filter} onInput={(e) => setFilter(e.currentTarget.value)} class="grow" />
        <button class="small" title="New graphic symbol (Ctrl+F8)" onClick={() => make('graphic')}>+ Graphic</button>
        <button class="small" title="New movie clip" onClick={() => make('movieclip')}>+ Clip</button>
        <button class="small" title="New button" onClick={() => make('button')}>+ Button</button>
      </div>
      {folders.map((folder) => (
        <div key={folder}>
          {folder && <div class="an-lib-folder">📁 {folder}</div>}
          {syms.filter((s) => (s.folder ?? '') === folder).map((s) => (
            <div
              key={s.id}
              class={`an-lib-item ${pick === s.id ? 'active' : ''}`}
              draggable
              onDragStart={(e) => e.dataTransfer?.setData('application/x-oex-symbol', s.id)}
              onClick={() => setPick(s.id)}
              onDblClick={() => enterSymbol(s.id, null)}
              title="Drag onto the stage; double-click to edit"
            >
              <span class="an-lib-icon">{s.kind === 'movieclip' ? '▣' : s.kind === 'button' ? '◉' : '◆'}</span>
              <span class="grow">{s.name}</span>
              <span class="small muted" title="Instances">{symbolUses(a, s.id)}</span>
            </div>
          ))}
        </div>
      ))}
      {chosen && (
        <div class="row" style={{ gap: '4px', margin: '6px 0', flexWrap: 'wrap' }}>
          <button class="small" onClick={() => enterSymbol(chosen.id, null)}>Edit</button>
          <button class="small" onClick={() => setEditing(chosen)}>Properties…</button>
          <button class="small" onClick={() => { let id = ''; change((an) => { id = duplicateSymbol(an, chosen.id)?.id ?? ''; }); setPick(id); }}>Duplicate</button>
          <button class="small danger" onClick={() => remove(chosen)}>Delete</button>
        </div>
      )}
      {editing && <SymbolDialog sym={editing} onClose={() => setEditing(null)} />}
      <h3 style={{ marginTop: '14px' }}>Pictures</h3>
      {!pics.length && <p class="small muted">Add pictures in Media; drag them from here onto the stage.</p>}
      <div class="an-lib-pics">
        {pics.map((p) => (
          <div key={p.id} class="an-lib-pic" draggable onDragStart={(e) => e.dataTransfer?.setData('application/x-oex-asset', p.id)} title={`${p.name} — drag onto the stage`}>
            <img src={assetUrlOf(p.id)} alt="" />
            <span class="small">{p.name}</span>
          </div>
        ))}
      </div>
      <h3 style={{ marginTop: '14px' }}>Sounds</h3>
      {!sounds.length && <p class="small muted">Add sounds in Media; a keyframe can start one (Properties ▸ Sound).</p>}
      {sounds.map((s) => <div key={s.id} class="small">♪ {s.name}</div>)}
    </div>
  );
}

function assetUrlOf(id: string): string {
  return assetUrl(doc.value?.assets[id]);
}

function SymbolDialog(p: { sym: AnimSymbol; onClose: () => void }) {
  const [name, setName] = useState(p.sym.name);
  const [kind, setKind] = useState(p.sym.kind);
  const [folder, setFolder] = useState(p.sym.folder ?? '');
  const save = () => {
    change((an) => {
      const s = an.library.find((x) => x.id === p.sym.id);
      if (!s) return;
      if (name.trim()) s.name = name.trim();
      s.kind = kind;
      if (folder.trim()) s.folder = folder.trim();
      else delete s.folder;
    });
    p.onClose();
  };
  return (
    <Modal title="Symbol properties" onClose={p.onClose} actions={<><button onClick={p.onClose}>Cancel</button><button class="primary" onClick={save}>Save</button></>}>
      <Field label="Name"><Text value={name} onChange={setName} live /></Field>
      <Field label="Type"><Select value={kind} onChange={setKind} options={[['graphic', 'Graphic'], ['movieclip', 'Movie clip'], ['button', 'Button']]} /></Field>
      <Field label="Folder" hint="Library folder (empty: top)"><Text value={folder} onChange={setFolder} live /></Field>
    </Modal>
  );
}

// ---------------------------------------------------------------- Actions

const SNIPPETS: [string, string][] = [
  ['Stop here', 'this.stop();'],
  ['Play', 'this.play();'],
  ['Go to a label and play', "this.gotoAndPlay('intro');"],
  ['Go to a frame and stop', 'this.gotoAndStop(1);'],
  ['Next frame', 'this.nextFrame();'],
  ['Random frame', 'this.gotoAndStop(1 + Math.floor(Math.random() * this.totalFrames));'],
  ['Loop a part 3 times', 'this.loops = (this.loops || 0) + 1;\nif (this.loops < 3) this.gotoAndPlay(\'loop\');'],
  ['Tell the exhibit: event', "exhibit.emit('animation-done');"],
  ['Set an exhibit variable', "exhibit.set('score', (exhibit.get('score') || 0) + 1);"],
  ['Go to another scene', "exhibit.goto('Scene 2');"],
  ['Play a sound', "exhibit.sound('sound-asset-id');"],
  ['Move a named clip', 'this.ball.x += 20;\nthis.ball.alpha = 0.5;'],
  ['Change a named text', "this.caption.text = 'Hello!';"],
  ['Control a movie clip', 'this.wheel.gotoAndPlay(1);'],
  ['Log for testing', "trace('frame', this.currentFrame);"],
];

function ActionsPanel() {
  const a = currentAnim();
  const tl = currentTimeline();
  const l = currentLayer();
  const area = useRef<HTMLTextAreaElement>(null);
  const errors = useErrors(a);
  if (!a || !tl) return null;
  const as3 = a.script === 'as3';
  const items = selectedItems(a, tl);
  const button = items.length === 1 && items[0].el.kind === 'instance' && symbolOf(a, (items[0].el as Inst).symbol)?.kind === 'button' ? (items[0].el as Inst) : null;
  const k = l ? keyAtFrame(l, frame.value) : null;
  const target = button ? `button:${button.id}` : k && l ? `frame:${l.id}:${k.at}` : '';
  const code = button ? button.onRelease ?? '' : k?.script ?? '';
  const save = (v: string) => {
    if (button) changeSelected((x) => { if (x.kind === 'instance') { if (v.trim()) x.onRelease = v; else delete x.onRelease; } }, `script-${target}`);
    else changeKeyframe((kk) => { if (v.trim()) kk.script = v; else delete kk.script; }, `script-${target}`);
  };
  const snippets = as3 ? AS3_SNIPPETS : SNIPPETS;
  const timelineId = currentSymbol(a)?.id ?? 'main';
  const here = as3 && target ? errorsAt(errors, target, timelineId) : [];
  const jump = jumpLine.value;
  return (
    <div class="an-actions">
      <p class="small muted" style={{ marginTop: 0 }}>
        {button ? <>Button <b>{button.name || symbolOf(a, button.symbol)?.name}</b>: {as3 ? <>runs when it is clicked, on the timeline that holds it (<code>event</code> is the click).</> : <>runs when it is released. <code>this</code> is the timeline that holds it.</>}</>
          : k && l ? <>Layer <b>{l.name}</b>, keyframe at frame <b>{k.at + 1}</b>: runs when the playhead enters it.{as3 ? ' (ActionScript 3.0)' : ''}</>
          : <>Choose a keyframe in the timeline, or a button on the stage.</>}
      </p>
      {target && (
        <div>
          <div class="row" style={{ gap: '6px', marginBottom: '6px' }}>
            <select value="" onChange={(e) => {
              const v = e.currentTarget.value;
              e.currentTarget.value = '';
              const ta = area.current;
              const add = snippets.find((x) => x[0] === v)?.[1];
              if (!add) return;
              const cur = ta ? ta.value : code;
              const at = ta ? ta.selectionStart : cur.length;
              const next = cur.slice(0, at) + (at > 0 && !cur.slice(0, at).endsWith('\n') ? '\n' : '') + add + '\n' + cur.slice(at);
              save(next);
            }}>
              <option value="">Code snippets…</option>
              {snippets.map(([n]) => <option key={n} value={n}>{n}</option>)}
            </select>
          </div>
          <CodeEditor key={target} value={code} onChange={save} areaRef={area} placeholder={as3 ? '// ActionScript 3.0, e.g. stop();' : '// JavaScript, e.g. this.stop();'}
            errors={here.map((e) => ({ line: e.line, message: `${e.code}: ${e.message}`, warning: e.warning }))}
            jump={jump && jump.target === target ? jump.line : null} onJumped={() => (jumpLine.value = null)} />
          {as3 ? <AS3Check code={code} errors={here} target={target} /> : <ScriptCheck code={code} />}
        </div>
      )}
      {as3 ? (
        <details class="small" style={{ marginTop: '10px' }}>
          <summary>What ActionScript 3 can do here</summary>
          <p>Frame scripts run on their timeline (a MovieClip): <code>stop()</code>, <code>gotoAndPlay("label")</code>, <code>currentFrame</code>, named instances (<code>ball.x += 5</code>), <code>addEventListener(Event.ENTER_FRAME, f)</code>, <code>stage</code>, <code>var</code> and <code>function</code> (kept for later frames).</p>
          <p>Classes (the Classes tab) with packages, interfaces, getters and setters; symbols exported for ActionScript (<code>new Enemy()</code>); a document class.</p>
          <p>flash.display (Sprite, MovieClip, Shape, Graphics, Bitmap, BitmapData, SimpleButton, Loader), flash.events (mouse, keyboard, touch, timers), flash.text (TextField, TextFormat, input text), flash.geom, flash.filters, flash.media (Sound), flash.net (URLLoader, SharedObject), flash.utils (Timer, getTimer, Dictionary, ByteArray), fl.transitions (Tween and easing), XML, JSON.</p>
          <p>The exhibit: <code>exhibit.emit(name, value)</code>, <code>exhibit.set(variable, value)</code>, <code>exhibit.get(variable)</code>, <code>exhibit.goto(scene)</code>; also <code>ExternalInterface.call("emit", …)</code> and <code>fscommand</code>. Sounds and pictures load by asset name: <code>new URLRequest("click.mp3")</code>. <code>trace()</code> writes to Test's output.</p>
        </details>
      ) : (
        <details class="small" style={{ marginTop: '10px' }}>
          <summary>What scripts can do</summary>
          <p><code>this.stop()</code>, <code>this.play()</code>, <code>this.gotoAndPlay(frame or 'label')</code>, <code>this.gotoAndStop(…)</code>, <code>this.nextFrame()</code>, <code>this.prevFrame()</code>, <code>this.currentFrame</code>, <code>this.totalFrames</code>, <code>this.currentLabel</code>.</p>
          <p>Named instances: <code>this.ball.x</code>, <code>.y</code>, <code>.alpha</code>, <code>.rotation</code>, <code>.scaleX</code>, <code>.visible</code>, <code>.text</code>; movie clips have their own <code>gotoAndPlay</code> …; <code>this.parent</code>, <code>this.root</code>. Values kept on a timeline: <code>this.score = 3</code>.</p>
          <p>The exhibit: <code>exhibit.emit(name, value)</code> (an event rules can react to), <code>exhibit.set(variable, value)</code>, <code>exhibit.get(variable)</code>, <code>exhibit.goto(scene)</code>, <code>exhibit.act([...actions])</code>, <code>exhibit.sound(asset)</code>. <code>trace(...)</code> writes to Test's output.</p>
        </details>
      )}
    </div>
  );
}

/** ActionScript: a syntax check while typing, then the compiler's errors for this script. */
function AS3Check(p: { code: string; target: string; errors: { line: number; code: number; message: string; warning?: boolean }[] }) {
  if (!p.code.trim()) return null;
  const syntax = syntaxCheck(p.code);
  const list = syntax ? [{ line: syntax.line, code: syntax.code, message: syntax.message, warning: false }] : p.errors;
  if (!list.length) return <p class="small" style={{ color: 'var(--green)' }}>✓ No errors</p>;
  return (
    <div class="an-errors small">
      {list.map((e, i) => <div key={i} class={e.warning ? 'warn' : 'bad'} onClick={() => (jumpLine.value = { target: p.target, line: e.line })}>Line {e.line}: {e.warning ? 'Warning' : 'Error'} {e.code}: {e.message}</div>)}
    </div>
  );
}

function ScriptCheck(p: { code: string }) {
  if (!p.code.trim()) return null;
  try {
    new Function('exhibit', 'trace', `"use strict";\n${p.code}`);
    return <p class="small" style={{ color: 'var(--green)' }}>✓ No syntax errors</p>;
  } catch (e: any) {
    return <p class="small" style={{ color: 'var(--red)' }}>✗ {e?.message ?? String(e)}</p>;
  }
}

/** F9: the Actions panel. */
export function showActions() {
  panel.value = 'actions';
}
