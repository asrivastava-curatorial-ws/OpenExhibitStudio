// Inputs of the Design workspace: numbers in the document's unit, colours (RGB, CMYK, spot inks and the
// document's colour styles), fills (uniform, fountain with its stops, pattern, texture, mesh), outline pens,
// transparency and shadows.

import { useState } from 'preact/hooks';
import type { DColor, DFill, DOutline, DShadow, DTransparency, Stop, Unit } from '../../shared/design';
import { cmykToRgb, rgbToCmyk, fromPt, toPt, tinted, DEFAULT_PALETTE, BLACK, rgb } from '../../shared/design';
import { ARROWS } from '../../design/shapes';
import { PATTERN_NAMES, TEXTURE_NAMES } from '../../design/render';
import { Num, Select, Text } from '../../ui/kit';
import { design } from './state';

/** A number shown and typed in the document's unit, kept in points. */
export function UnitNum(p: { pt: number; onChange: (pt: number) => void; unit?: Unit; min?: number; max?: number; width?: number; title?: string }) {
  const u = p.unit ?? design.value?.unit ?? 'mm';
  const digits = u === 'in' ? 3 : u === 'pt' || u === 'px' ? 1 : 2;
  const v = Math.round(fromPt(p.pt, u) * 10 ** digits) / 10 ** digits;
  return (
    <span class="dz-unitnum" title={p.title}>
      <Num value={v} width={p.width ?? 76} min={p.min !== undefined ? fromPt(p.min, u) : undefined} max={p.max !== undefined ? fromPt(p.max, u) : undefined} onChange={(x) => p.onChange(toPt(x, u))} />
      <span class="dz-unit">{u}</span>
    </span>
  );
}

export function swatchCss(c: DColor | null | undefined): string {
  if (!c) return 'transparent';
  return tinted(c);
}

export function colorName(c: DColor | null | undefined): string {
  if (!c) return 'None';
  if (c.spot) return `${c.spot}${c.tint !== undefined && c.tint < 100 ? ` ${c.tint}%` : ''}`;
  if (c.cmyk) return `C${c.cmyk[0]} M${c.cmyk[1]} Y${c.cmyk[2]} K${c.cmyk[3]}`;
  return c.rgb.toUpperCase();
}

/** A swatch that opens a colour picker. */
export function ColorButton(p: { value: DColor | null | undefined; onChange: (c: DColor) => void; allowNone?: boolean; onNone?: () => void; title?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <span class="dz-colorbtn-wrap">
      <button class="dz-colorbtn" title={p.title ?? colorName(p.value)} onClick={() => setOpen(!open)}>
        <span class={`dz-sw${p.value ? '' : ' none'}`} style={{ background: swatchCss(p.value) }} />
        <span class="small">{colorName(p.value)}</span>
      </button>
      {open && (
        <div class="dz-pop" onPointerDown={(e) => e.stopPropagation()}>
          <ColorPicker value={p.value ?? BLACK} onChange={p.onChange} />
          <div class="row" style={{ justifyContent: 'flex-end', gap: '6px', marginTop: '6px' }}>
            {p.allowNone && <button class="small" onClick={() => { p.onNone?.(); setOpen(false); }}>None</button>}
            <button class="small primary" onClick={() => setOpen(false)}>Done</button>
          </div>
        </div>
      )}
    </span>
  );
}

/** Colour models: RGB, CMYK, a spot ink with a tint, and the document's palette. */
export function ColorPicker(p: { value: DColor; onChange: (c: DColor) => void }) {
  const c = p.value;
  const [model, setModel] = useState<'cmyk' | 'rgb' | 'spot' | 'palette'>(c.spot ? 'spot' : c.cmyk ? 'cmyk' : 'rgb');
  const d = design.value;
  const cm = c.cmyk ?? rgbToCmyk(c.rgb);
  const setCmyk = (i: number, v: number) => {
    const next = [...cm] as [number, number, number, number];
    next[i] = Math.max(0, Math.min(100, Math.round(v)));
    p.onChange({ rgb: cmykToRgb(...next), cmyk: next });
  };
  const [r, g, b] = [1, 3, 5].map((i) => parseInt((c.rgb + '000000').slice(i, i + 2), 16) || 0);
  const setRgb = (i: number, v: number) => {
    const arr = [r, g, b];
    arr[i] = Math.max(0, Math.min(255, Math.round(v)));
    p.onChange({ rgb: '#' + arr.map((x) => x.toString(16).padStart(2, '0')).join('') });
  };
  return (
    <div class="dz-picker">
      <div class="dz-seg">
        {(['cmyk', 'rgb', 'spot', 'palette'] as const).map((m) => <button key={m} class={`small ${model === m ? 'on' : ''}`} onClick={() => setModel(m)}>{m === 'cmyk' ? 'CMYK' : m === 'rgb' ? 'RGB' : m === 'spot' ? 'Spot' : 'Palette'}</button>)}
      </div>
      <div class="dz-preview" style={{ background: swatchCss(c) }} />
      {model === 'cmyk' && (['C', 'M', 'Y', 'K'] as const).map((k, i) => (
        <label key={k} class="dz-slider"><span>{k}</span><input type="range" min={0} max={100} value={cm[i]} onInput={(e) => setCmyk(i, +e.currentTarget.value)} /><Num value={cm[i]} min={0} max={100} width={48} onChange={(v) => setCmyk(i, v)} /></label>
      ))}
      {model === 'rgb' && (
        <>
          {(['R', 'G', 'B'] as const).map((k, i) => (
            <label key={k} class="dz-slider"><span>{k}</span><input type="range" min={0} max={255} value={[r, g, b][i]} onInput={(e) => setRgb(i, +e.currentTarget.value)} /><Num value={[r, g, b][i]} min={0} max={255} width={48} onChange={(v) => setRgb(i, v)} /></label>
          ))}
          <div class="row" style={{ gap: '6px' }}>
            <input type="color" value={/^#[0-9a-f]{6}$/i.test(c.rgb) ? c.rgb : '#000000'} onInput={(e) => p.onChange({ rgb: e.currentTarget.value })} />
            <Text value={c.rgb} mono onChange={(v) => /^#[0-9a-f]{6}$/i.test(v) && p.onChange({ rgb: v.toLowerCase() })} />
          </div>
        </>
      )}
      {model === 'spot' && (
        <>
          <label class="dz-field"><span>Ink name</span><Text value={c.spot ?? ''} placeholder="e.g. Gallery Blue" onChange={(v) => p.onChange({ ...c, spot: v || undefined, tint: c.tint ?? 100, cmyk: c.cmyk ?? rgbToCmyk(c.rgb) })} /></label>
          <label class="dz-slider"><span>Tint</span><input type="range" min={0} max={100} value={c.tint ?? 100} onInput={(e) => p.onChange({ ...c, tint: +e.currentTarget.value })} /><Num value={c.tint ?? 100} min={0} max={100} width={48} onChange={(v) => p.onChange({ ...c, tint: v })} /></label>
          {d && d.swatches.filter((s) => s.color.spot).length > 0 && (
            <div class="dz-swgrid">
              {d.swatches.filter((s) => s.color.spot).map((s) => <button key={s.id} class="dz-sw" title={s.name} style={{ background: swatchCss(s.color) }} onClick={() => p.onChange({ ...s.color, swatch: s.id, tint: c.tint ?? 100 })} />)}
            </div>
          )}
          <p class="small muted">A spot ink prints as its own plate; its CMYK values are only for the screen and for proofs.</p>
        </>
      )}
      {model === 'palette' && (
        <div class="dz-swgrid">
          {(d?.swatches ?? []).map((s) => <button key={s.id} class="dz-sw" title={`${s.name} (colour style: changes follow)`} style={{ background: swatchCss(s.color), outline: '1px solid #8b949e' }} onClick={() => p.onChange({ ...s.color, swatch: s.id })} />)}
          {DEFAULT_PALETTE.map((s, i) => <button key={i} class="dz-sw" title={colorName(s)} style={{ background: swatchCss(s) }} onClick={() => p.onChange(s)} />)}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- fills

const FILL_KINDS: [DFill['kind'], string][] = [['none', 'No fill'], ['solid', 'Uniform'], ['fountain', 'Fountain'], ['pattern', 'Pattern'], ['texture', 'Texture'], ['mesh', 'Mesh']];

export function defaultFill(kind: DFill['kind'], from?: DFill): DFill {
  const base = from?.kind === 'solid' ? from.color : from?.kind === 'fountain' ? from.stops[0]?.color ?? BLACK : rgb('#58a6ff');
  switch (kind) {
    case 'none': return { kind };
    case 'solid': return { kind, color: base };
    case 'fountain': return { kind, type: 'linear', stops: [{ at: 0, color: base }, { at: 1, color: rgb('#ffffff') }], x1: 0, y1: 0.5, x2: 1, y2: 0.5, repeat: 'pad' };
    case 'pattern': return { kind, preset: 'dots', fg: base, bg: rgb('#ffffff'), scale: 12, angle: 0 };
    case 'texture': return { kind, preset: 'clouds', colors: [rgb('#1f6feb'), rgb('#ffffff')], scale: 120, seed: 1 };
    case 'mesh': return { kind, rows: 2, cols: 2, colors: [base, rgb('#ffffff'), rgb('#ffffff'), base] };
  }
}

export function FillEditor(p: { value: DFill | undefined; onChange: (f: DFill) => void; compact?: boolean }) {
  const f = p.value ?? { kind: 'none' };
  return (
    <div class="dz-fill">
      <div class="dz-seg">
        {FILL_KINDS.map(([k, l]) => <button key={k} class={`small ${f.kind === k ? 'on' : ''}`} title={l} onClick={() => p.onChange(defaultFill(k, f))}>{l}</button>)}
      </div>
      {f.kind === 'solid' && <ColorPicker value={f.color} onChange={(c) => p.onChange({ kind: 'solid', color: c })} />}
      {f.kind === 'fountain' && <FountainEditor value={f} onChange={p.onChange} />}
      {f.kind === 'pattern' && (
        <>
          <label class="dz-field"><span>Pattern</span><Select value={f.preset} options={PATTERN_NAMES.map((n) => [n, n[0].toUpperCase() + n.slice(1)] as [string, string])} onChange={(v) => p.onChange({ ...f, preset: v })} /></label>
          <div class="dz-row2"><span>Front</span><ColorButton value={f.fg} onChange={(c) => p.onChange({ ...f, fg: c })} /></div>
          <div class="dz-row2"><span>Back</span><ColorButton value={f.bg} onChange={(c) => p.onChange({ ...f, bg: c })} /></div>
          <label class="dz-field"><span>Tile size</span><UnitNum pt={f.scale} onChange={(v) => p.onChange({ ...f, scale: Math.max(1, v) })} /></label>
          <label class="dz-field"><span>Angle °</span><Num value={f.angle} onChange={(v) => p.onChange({ ...f, angle: v })} /></label>
        </>
      )}
      {f.kind === 'texture' && (
        <>
          <label class="dz-field"><span>Texture</span><Select value={f.preset} options={TEXTURE_NAMES.map((n) => [n, n[0].toUpperCase() + n.slice(1)] as [string, string])} onChange={(v) => p.onChange({ ...f, preset: v })} /></label>
          <div class="dz-row2"><span>Colours</span>{f.colors.map((c, i) => <ColorButton key={i} value={c} onChange={(x) => p.onChange({ ...f, colors: f.colors.map((y, j) => (j === i ? x : y)) })} />)}</div>
          <div class="row" style={{ gap: '4px' }}>
            <button class="small" onClick={() => p.onChange({ ...f, colors: [...f.colors, rgb('#888888')] })}>＋ Colour</button>
            {f.colors.length > 2 && <button class="small" onClick={() => p.onChange({ ...f, colors: f.colors.slice(0, -1) })}>− Colour</button>}
          </div>
          <label class="dz-field"><span>Size</span><UnitNum pt={f.scale} onChange={(v) => p.onChange({ ...f, scale: Math.max(4, v) })} /></label>
          <label class="dz-field"><span>Variation</span><Num value={f.seed} step={1} onChange={(v) => p.onChange({ ...f, seed: Math.round(v) })} /></label>
        </>
      )}
      {f.kind === 'mesh' && (
        <>
          <div class="dz-row2">
            <span>Grid</span>
            <Num value={f.rows} min={2} max={6} step={1} width={44} onChange={(v) => p.onChange(resizeMesh(f, Math.round(v), f.cols))} />×
            <Num value={f.cols} min={2} max={6} step={1} width={44} onChange={(v) => p.onChange(resizeMesh(f, f.rows, Math.round(v)))} />
          </div>
          <div class="dz-mesh" style={{ gridTemplateColumns: `repeat(${f.cols}, auto)` }}>
            {f.colors.map((c, i) => <ColorButton key={i} value={c} onChange={(x) => p.onChange({ ...f, colors: f.colors.map((y, j) => (j === i ? x : y)) })} />)}
          </div>
        </>
      )}
    </div>
  );
}

function resizeMesh(f: Extract<DFill, { kind: 'mesh' }>, rows: number, cols: number): DFill {
  const colors: DColor[] = [];
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) colors.push(f.colors[Math.min(r, f.rows - 1) * f.cols + Math.min(c, f.cols - 1)] ?? rgb('#ffffff'));
  return { ...f, rows, cols, colors };
}

function stopsCss(stops: Stop[]): string {
  const s = [...stops].sort((a, b) => a.at - b.at);
  return `linear-gradient(90deg, ${s.map((x) => `${swatchCss(x.color)} ${(x.at * 100).toFixed(1)}%`).join(', ')})`;
}

export function FountainEditor(p: { value: Extract<DFill, { kind: 'fountain' }>; onChange: (f: DFill) => void }) {
  const f = p.value;
  const [cur, setCur] = useState(0);
  const stop = f.stops[Math.min(cur, f.stops.length - 1)];
  const angle = Math.round((Math.atan2(f.y2 - f.y1, f.x2 - f.x1) * 180) / Math.PI);
  const setAngle = (deg: number) => {
    const a = (deg * Math.PI) / 180, cx = 0.5, cy = 0.5;
    p.onChange({ ...f, x1: cx - Math.cos(a) / 2, y1: cy - Math.sin(a) / 2, x2: cx + Math.cos(a) / 2, y2: cy + Math.sin(a) / 2 });
  };
  const setStop = (patch: Partial<Stop>) => p.onChange({ ...f, stops: f.stops.map((s, i) => (i === cur ? { ...s, ...patch } : s)) });
  return (
    <div class="dz-fountain">
      <div class="dz-row2">
        <span>Type</span>
        <Select value={f.type} options={[['linear', 'Linear'], ['radial', 'Radial'], ['conical', 'Conical'], ['square', 'Square']]} onChange={(v) => p.onChange({ ...f, type: v, ...(v === 'radial' || v === 'square' || v === 'conical' ? { x1: 0.5, y1: 0.5, x2: 1, y2: 0.5 } : {}) })} />
        <Select value={f.repeat ?? 'pad'} options={[['pad', 'Once'], ['repeat', 'Repeat'], ['reflect', 'Mirror']]} onChange={(v) => p.onChange({ ...f, repeat: v })} />
      </div>
      <div
        class="dz-gradbar"
        style={{ background: stopsCss(f.stops) }}
        title="Double-click to add a colour"
        onDblClick={(e) => {
          const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
          const at = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
          p.onChange({ ...f, stops: [...f.stops, { at, color: stop?.color ?? BLACK }] });
          setCur(f.stops.length);
        }}
      >
        {f.stops.map((s, i) => (
          <span
            key={i}
            class={`dz-stop ${i === cur ? 'on' : ''}`}
            style={{ left: `${s.at * 100}%`, background: swatchCss(s.color) }}
            onPointerDown={(e) => {
              e.stopPropagation();
              setCur(i);
              const bar = (e.currentTarget as HTMLElement).parentElement!;
              const r = bar.getBoundingClientRect();
              const move = (ev: PointerEvent) => {
                const at = Math.max(0, Math.min(1, (ev.clientX - r.left) / r.width));
                p.onChange({ ...f, stops: f.stops.map((x, j) => (j === i ? { ...x, at } : x)) });
              };
              const up = () => {
                window.removeEventListener('pointermove', move);
                window.removeEventListener('pointerup', up);
              };
              window.addEventListener('pointermove', move);
              window.addEventListener('pointerup', up);
            }}
          />
        ))}
      </div>
      {stop && (
        <>
          <div class="dz-row2">
            <span>Position %</span><Num value={Math.round(stop.at * 1000) / 10} min={0} max={100} width={56} onChange={(v) => setStop({ at: v / 100 })} />
            <span>Opacity %</span><Num value={Math.round((stop.opacity ?? 1) * 100)} min={0} max={100} width={56} onChange={(v) => setStop({ opacity: v / 100 })} />
            {f.stops.length > 2 && <button class="small" title="Remove this colour" onClick={() => { p.onChange({ ...f, stops: f.stops.filter((_, i) => i !== cur) }); setCur(0); }}>✕</button>}
          </div>
          <ColorPicker value={stop.color} onChange={(c) => setStop({ color: c })} />
        </>
      )}
      <div class="dz-row2">
        {f.type === 'linear' ? <><span>Angle °</span><Num value={angle} width={56} onChange={setAngle} /></> : <><span>Centre %</span><Num value={Math.round(f.x1 * 100)} width={48} onChange={(v) => p.onChange({ ...f, x1: v / 100 })} /><Num value={Math.round(f.y1 * 100)} width={48} onChange={(v) => p.onChange({ ...f, y1: v / 100 })} /><span>Size %</span><Num value={Math.round(Math.hypot(f.x2 - f.x1, f.y2 - f.y1) * 100)} width={48} onChange={(v) => p.onChange({ ...f, x2: f.x1 + v / 100, y2: f.y1 })} /></>}
        <button class="small" title="Reverse the colours" onClick={() => p.onChange({ ...f, stops: f.stops.map((s) => ({ ...s, at: 1 - s.at })) })}>⇄</button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- outline pens

export const DASHES: [string, number[] | undefined][] = [['Solid', undefined], ['Dashed', [4, 2]], ['Long dash', [8, 3]], ['Dotted', [0.1, 2]], ['Dash dot', [6, 2, 0.1, 2]], ['Fine dash', [2, 2]]];

export function OutlineEditor(p: { value: DOutline | null | undefined; onChange: (o: DOutline | null) => void }) {
  const o = p.value;
  if (!o) return (
    <div class="dz-row2"><span class="muted">No outline</span><button class="small" onClick={() => p.onChange({ width: 0.5, color: BLACK, cap: 'butt', join: 'miter', miter: 4 })}>Add outline</button></div>
  );
  const set = (patch: Partial<DOutline>) => p.onChange({ ...o, ...patch });
  const dashKey = DASHES.find(([, v]) => JSON.stringify(v) === JSON.stringify(o.dash))?.[0] ?? 'Solid';
  const arrowOpts: [string, string][] = [['', 'None'], ...Object.keys(ARROWS).map((k) => [k, k[0].toUpperCase() + k.slice(1)] as [string, string])];
  return (
    <div class="dz-outline">
      <div class="dz-row2">
        <span>Width</span><UnitNum pt={o.width} min={0} onChange={(v) => set({ width: Math.max(0, v) })} title="0 draws a hairline" />
        <ColorButton value={o.color} onChange={(c) => set({ color: c })} />
        <button class="small" title="No outline" onClick={() => p.onChange(null)}>✕</button>
      </div>
      <div class="dz-row2">
        <span>Style</span><Select value={dashKey} options={DASHES.map(([k]) => [k, k] as [string, string])} onChange={(k) => set({ dash: DASHES.find(([n]) => n === k)?.[1] })} />
      </div>
      <div class="dz-row2">
        <span>Corners</span><Select value={o.join} options={[['miter', 'Mitred'], ['round', 'Round'], ['bevel', 'Bevelled']]} onChange={(v) => set({ join: v })} />
        <span>Ends</span><Select value={o.cap} options={[['butt', 'Flat'], ['round', 'Round'], ['square', 'Square']]} onChange={(v) => set({ cap: v })} />
      </div>
      <div class="dz-row2">
        <span>Arrows</span>
        <Select value={o.start ?? ''} options={arrowOpts} onChange={(v) => set({ start: v || undefined })} />
        <Select value={o.end ?? ''} options={arrowOpts} onChange={(v) => set({ end: v || undefined })} />
      </div>
      <div class="dz-row2">
        <label class="small"><input type="checkbox" checked={!!o.behind} onChange={(e) => set({ behind: e.currentTarget.checked })} /> Behind fill</label>
        <label class="small"><input type="checkbox" checked={!!o.scale} onChange={(e) => set({ scale: e.currentTarget.checked })} /> Scale with object</label>
      </div>
      <div class="dz-row2">
        <span>Nib</span>
        <span class="small muted">stretch %</span><Num value={Math.round((o.nib?.stretch ?? 1) * 100)} min={5} max={100} width={48} onChange={(v) => set({ nib: v >= 100 ? undefined : { stretch: v / 100, angle: o.nib?.angle ?? 45 } })} />
        <span class="small muted">angle °</span><Num value={o.nib?.angle ?? 45} width={48} onChange={(v) => set({ nib: { stretch: o.nib?.stretch ?? 0.3, angle: v } })} />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- transparency and shadow

export function TransparencyEditor(p: { value: DTransparency | null | undefined; onChange: (t: DTransparency | null) => void }) {
  const t = p.value;
  return (
    <div>
      <div class="dz-seg">
        <button class={`small ${!t ? 'on' : ''}`} onClick={() => p.onChange(null)}>None</button>
        <button class={`small ${t?.kind === 'uniform' ? 'on' : ''}`} onClick={() => p.onChange({ kind: 'uniform', opacity: 0.5 })}>Even</button>
        <button class={`small ${t?.kind === 'fountain' ? 'on' : ''}`} onClick={() => p.onChange({ kind: 'fountain', type: 'linear', from: 1, to: 0, x1: 0, y1: 0.5, x2: 1, y2: 0.5 })}>Fountain</button>
      </div>
      {t?.kind === 'uniform' && <label class="dz-slider"><span>Clear %</span><input type="range" min={0} max={100} value={Math.round((1 - t.opacity) * 100)} onInput={(e) => p.onChange({ ...t, opacity: 1 - +e.currentTarget.value / 100 })} /><Num value={Math.round((1 - t.opacity) * 100)} min={0} max={100} width={48} onChange={(v) => p.onChange({ ...t, opacity: 1 - v / 100 })} /></label>}
      {t?.kind === 'fountain' && (
        <>
          <div class="dz-row2"><span>Type</span><Select value={t.type} options={[['linear', 'Linear'], ['radial', 'Radial']]} onChange={(v) => p.onChange({ ...t, type: v })} /></div>
          <div class="dz-row2"><span>From % shown</span><Num value={Math.round(t.from * 100)} min={0} max={100} width={48} onChange={(v) => p.onChange({ ...t, from: v / 100 })} /><span>to</span><Num value={Math.round(t.to * 100)} min={0} max={100} width={48} onChange={(v) => p.onChange({ ...t, to: v / 100 })} /></div>
          <div class="dz-row2"><span>Angle °</span><Num value={Math.round((Math.atan2(t.y2 - t.y1, t.x2 - t.x1) * 180) / Math.PI)} width={56} onChange={(deg) => {
            const a = (deg * Math.PI) / 180;
            p.onChange({ ...t, x1: 0.5 - Math.cos(a) / 2, y1: 0.5 - Math.sin(a) / 2, x2: 0.5 + Math.cos(a) / 2, y2: 0.5 + Math.sin(a) / 2 });
          }} /></div>
        </>
      )}
    </div>
  );
}

export function ShadowEditor(p: { value: DShadow | null | undefined; onChange: (s: DShadow | null) => void }) {
  const s = p.value;
  const set = (patch: Partial<DShadow>) => s && p.onChange({ ...s, ...patch });
  return (
    <div>
      <div class="dz-seg">
        <button class={`small ${!s ? 'on' : ''}`} onClick={() => p.onChange(null)}>None</button>
        {(['drop', 'inner', 'block'] as const).map((k) => <button key={k} class={`small ${s && (s.kind ?? 'drop') === k ? 'on' : ''}`} onClick={() => p.onChange({ dx: 4, dy: 4, blur: k === 'block' ? 0 : 8, color: BLACK, opacity: k === 'block' ? 1 : 0.5, ...(s ?? {}), kind: k })}>{k === 'drop' ? 'Drop' : k === 'inner' ? 'Inner' : 'Block'}</button>)}
      </div>
      {s && (
        <>
          <div class="dz-row2"><span>Offset</span><UnitNum pt={s.dx} width={52} onChange={(v) => set({ dx: v })} /><UnitNum pt={s.dy} width={52} onChange={(v) => set({ dy: v })} /></div>
          <div class="dz-row2"><span>Feather</span><UnitNum pt={s.blur} width={52} min={0} onChange={(v) => set({ blur: Math.max(0, v) })} /><span>Opacity %</span><Num value={Math.round(s.opacity * 100)} min={0} max={100} width={48} onChange={(v) => set({ opacity: v / 100 })} /></div>
          <div class="dz-row2"><span>Colour</span><ColorButton value={s.color} onChange={(c) => set({ color: c })} /></div>
        </>
      )}
    </div>
  );
}

export const BLEND_MODES: [string, string][] = [['', 'Normal'], ['multiply', 'Multiply'], ['screen', 'Screen'], ['overlay', 'Overlay'], ['darken', 'Darken'], ['lighten', 'Lighten'], ['color-dodge', 'Colour dodge'], ['color-burn', 'Colour burn'], ['hard-light', 'Hard light'], ['soft-light', 'Soft light'], ['difference', 'Difference'], ['exclusion', 'Exclusion'], ['hue', 'Hue'], ['saturation', 'Saturation'], ['color', 'Colour'], ['luminosity', 'Luminosity']];
