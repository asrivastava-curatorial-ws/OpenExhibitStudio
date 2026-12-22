// Dockers: Properties (fill, outline, transparency, shadow, text, frames, pictures), Objects (pages, layers,
// objects), Transform, Align & Distribute, Shaping, Styles (object, paragraph, character and colour styles),
// Palettes and Effects.

import { useState, useEffect, useRef } from 'preact/hooks';
import { newId } from '../../shared/model';
import type { CharProps, DObj, DText, DLayer, DEffect, ParaProps, DColor, DFill, DSymbol } from '../../shared/design';
import { findObj, ownerOf, newLayer, fromPt, rgb, DEFAULT_PALETTE, walk, BLACK } from '../../shared/design';
import { Num, Select, Text, Check, toast, promptBox, confirmBox } from '../../ui/kit';
import { decompose } from '../../design/shapes';
import { lookOf, drawObjects, pageBox, unionBoxes } from '../../design/render';
import { doc } from '../state';
import { design, page, sel, docker, change, changeSelected, selected, env, activeLayer, onMaster, familyNames, fontsReady, pageId } from './state';
import * as C from './commands';
import { FillEditor, OutlineEditor, TransparencyEditor, ShadowEditor, ColorButton, ColorPicker, UnitNum, BLEND_MODES, swatchCss, colorName } from './widgets';
import { textEdit, formatSelection, formatParagraphs, selectionFormat } from './textedit';
import * as T from '../../design/textops';

const DOCKERS: [typeof docker.value, string, string][] = [
  ['props', 'Properties', '☰'], ['objects', 'Objects', '▤'], ['transform', 'Transform', '⤧'], ['align', 'Align', '⫴'],
  ['shaping', 'Shaping', '◩'], ['effects', 'Effects', '✧'], ['styles', 'Styles', '¶'], ['symbols', 'Symbols', '❖'], ['palettes', 'Palettes', '▦'],
];

export function Dockers() {
  const which = docker.value;
  return (
    <div class="dz-dockers">
      <div class="dz-docker-body">
        <div class="dz-docker-title">{DOCKERS.find(([k]) => k === which)?.[1]}</div>
        <div class="dz-docker-scroll">
          {which === 'props' && <PropertiesDocker />}
          {which === 'objects' && <ObjectsDocker />}
          {which === 'transform' && <TransformDocker />}
          {which === 'align' && <AlignDocker />}
          {which === 'shaping' && <ShapingDocker />}
          {which === 'effects' && <EffectsDocker />}
          {which === 'styles' && <StylesDocker />}
          {which === 'symbols' && <SymbolsDocker />}
          {which === 'palettes' && <PalettesDocker />}
        </div>
      </div>
      <div class="dz-docker-tabs">
        {DOCKERS.map(([k, label, icon]) => (
          <button key={k} class={which === k ? 'on' : ''} title={label} onClick={() => (docker.value = k)}>
            <span class="dz-tab-icon">{icon}</span>
            <span class="dz-tab-label">{label}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

function Sec(p: { title: string; children: any; open?: boolean }) {
  const [open, setOpen] = useState(p.open ?? true);
  return (
    <div class="dz-sec">
      <button class="dz-sec-head" onClick={() => setOpen(!open)}>{open ? '▾' : '▸'} {p.title}</button>
      {open && <div class="dz-sec-body">{p.children}</div>}
    </div>
  );
}

// ---------------------------------------------------------------- properties

const TYPE_NAMES: Record<string, string> = { rect: 'Rectangle', ellipse: 'Ellipse', polygon: 'Polygon', spiral: 'Spiral', graph: 'Graph paper', path: 'Curve', text: 'Text', image: 'Picture', group: 'Group', clip: 'PowerClip', table: 'Table', dimension: 'Dimension', connector: 'Connector', barcode: 'Barcode', effect: 'Effect' };
export const typeName = (o: DObj) => (o.type === 'group' && o.symbol ? `Symbol: ${design.value?.symbols?.find((x) => x.id === o.symbol)?.name ?? '?'}` : o.type === 'effect' ? `${o.effect.kind[0].toUpperCase()}${o.effect.kind.slice(1)} group` : o.type === 'text' ? (o.mode === 'paragraph' ? 'Paragraph text' : 'Artistic text') : TYPE_NAMES[o.type] ?? o.type);

export function PropertiesDocker() {
  const objs = selected.value;
  const d = design.value, p = page.value;
  if (!d || !p) return null;
  if (textEdit.value) return <TextProps />;
  if (!objs.length) return <PageProps />;
  const o = objs[0];
  const look = lookOf(o, env(p));
  const many = objs.length > 1;
  return (
    <div>
      <div class="dz-row2">
        <b>{many ? `${objs.length} objects` : typeName(o)}</b>
        {!many && <Text value={o.name ?? ''} placeholder="Name" onChange={(v) => changeSelected((x) => void (x.name = v || undefined))} />}
      </div>
      {o.type !== 'image' && o.type !== 'group' && o.type !== 'clip' && (
        <Sec title="Fill">
          <FillEditor value={look.fill} onChange={(f) => changeSelected((x) => void (x.fill = structuredClone(f)), 'fill')} />
        </Sec>
      )}
      {o.type !== 'image' && o.type !== 'group' && (
        <Sec title="Outline">
          <OutlineEditor value={look.outline} onChange={(ol) => changeSelected((x) => void (x.outline = structuredClone(ol)), 'outline')} />
        </Sec>
      )}
      <Sec title="Transparency" open={!!o.transparency || !!o.blend}>
        <TransparencyEditor value={o.transparency} onChange={(t) => changeSelected((x) => void (x.transparency = t), 'transp')} />
        <div class="dz-row2"><span>Merge mode</span><Select value={o.blend ?? ''} options={BLEND_MODES} onChange={(v) => changeSelected((x) => void (x.blend = v || undefined))} /></div>
      </Sec>
      <Sec title="Shadow" open={!!o.shadow}>
        <ShadowEditor value={o.shadow} onChange={(s) => changeSelected((x) => void (x.shadow = s), 'shadow')} />
      </Sec>
      {!many && o.type === 'text' && <TextObjectProps t={o} />}
      {!many && o.type === 'image' && <ImageProps o={o} />}
      {!many && o.type === 'barcode' && <BarcodeProps o={o} />}
      {!many && o.type === 'dimension' && <DimensionProps o={o} />}
      {!many && o.type === 'table' && <TableProps o={o} />}
      {!many && o.type === 'connector' && (
        <Sec title="Connector">
          <div class="dz-row2"><span>Route</span><Select value={o.route} options={[['straight', 'Straight'], ['elbow', 'Right angles'], ['curved', 'Curved']]} onChange={(v) => changeSelected((x) => x.type === 'connector' && void (x.route = v))} /></div>
        </Sec>
      )}
      <Sec title="Text wrap and data" open={false}>
        <div class="dz-row2"><span>Text flows</span><Select value={o.wrap?.mode ?? 'none'} options={[['none', 'Over it'], ['square', 'Around its box'], ['contour', 'Around its shape']]} onChange={(v) => changeSelected((x) => void (x.wrap = { mode: v, gap: x.wrap?.gap ?? 6 }))} />{o.wrap && o.wrap.mode !== 'none' && <UnitNum pt={o.wrap.gap} width={48} onChange={(g) => changeSelected((x) => void (x.wrap = { mode: x.wrap?.mode ?? 'square', gap: g }))} />}</div>
        <div class="dz-row2"><span>Merge field</span><Text value={o.field ?? ''} placeholder="e.g. photo" onChange={(v) => changeSelected((x) => void (x.field = v || undefined))} /></div>
        <p class="small muted">With print merge, a field gives this object's text or picture from the data's column of that name; {'{{name}}'} inside text works too.</p>
      </Sec>
    </div>
  );
}

function PageProps() {
  const d = design.value!, p = page.value!;
  return (
    <div>
      <p class="small muted">Nothing selected: settings of the page and of new objects.</p>
      <Sec title="Page">
        <div class="dz-row2"><span>Name</span><Text value={p.name} onChange={(v) => change((_d, pp) => void (pp.name = v || pp.name))} /></div>
        <div class="dz-row2"><span>Size</span><UnitNum pt={p.w} width={60} min={10} onChange={(v) => change((_d, pp) => void (pp.w = Math.max(10, v)))} /> × <UnitNum pt={p.h} width={60} min={10} onChange={(v) => change((_d, pp) => void (pp.h = Math.max(10, v)))} /></div>
        <div class="dz-row2"><span>Background</span><ColorButton value={p.background ?? null} allowNone onNone={() => change((_d, pp) => void (pp.background = null))} onChange={(c) => change((_d, pp) => void (pp.background = c))} /></div>
        <div class="dz-row2"><span>Master</span><Select value={p.master ?? ''} options={[['', 'None'], ...d.masters.map((m) => [m.id, m.name] as [string, string])]} onChange={(v) => change((_d, pp) => void (pp.master = v || null))} /></div>
        <div class="dz-row2"><span>Bleed</span><UnitNum pt={d.bleed} width={60} min={0} onChange={(v) => change((dd) => void (dd.bleed = Math.max(0, v)))} /></div>
      </Sec>
      <Sec title="Document">
        <div class="dz-row2"><span>Name</span><Text value={d.name} onChange={(v) => change((dd) => void (dd.name = v || dd.name))} /></div>
        <div class="dz-row2"><span>Units</span><Select value={d.unit} options={[['mm', 'Millimetres'], ['cm', 'Centimetres'], ['in', 'Inches'], ['pt', 'Points'], ['pc', 'Picas'], ['px', 'Pixels']]} onChange={(v) => change((dd) => void (dd.unit = v))} /></div>
        <div class="dz-row2"><span>Grid</span><UnitNum pt={d.grid.x} width={52} min={0.5} onChange={(v) => change((dd) => void (dd.grid.x = Math.max(0.5, v)))} /><UnitNum pt={d.grid.y} width={52} min={0.5} onChange={(v) => change((dd) => void (dd.grid.y = Math.max(0.5, v)))} /></div>
        <div class="dz-row2"><span>Baseline grid</span><Num value={Math.round(d.grid.baseline * 100) / 100} width={52} onChange={(v) => change((dd) => void (dd.grid.baseline = Math.max(1, v)))} /><span class="small muted">pt, from</span><UnitNum pt={d.grid.baselineStart} width={52} onChange={(v) => change((dd) => void (dd.grid.baselineStart = Math.max(0, v)))} /></div>
      </Sec>
    </div>
  );
}

// ---------------------------------------------------------------- text

function fontOptions(): [string, string][] {
  return (fontsReady.value ? familyNames() : ['Noto Sans']).map((f) => [f, f]);
}

export function CharControls(p: { value: CharProps; onChange: (patch: CharProps) => void }) {
  const c = p.value;
  return (
    <div class="dz-text">
      <div class="dz-row2"><Select value={c.font ?? 'Noto Sans'} options={fontOptions()} onChange={(v) => p.onChange({ font: v })} /><Num value={c.size ?? 24} min={1} max={2000} width={54} onChange={(v) => p.onChange({ size: v })} /><span class="small muted">pt</span></div>
      <div class="dz-row2">
        <Select value={String(c.weight ?? 400)} options={[100, 200, 300, 400, 500, 600, 700, 800, 900].map((w) => [String(w), ({ 100: 'Thin', 200: 'Extra light', 300: 'Light', 400: 'Regular', 500: 'Medium', 600: 'Semibold', 700: 'Bold', 800: 'Extra bold', 900: 'Black' } as Record<number, string>)[w]] as [string, string])} onChange={(v) => p.onChange({ weight: Number(v) })} />
        <button class={`small ${c.italic ? 'on' : ''}`} title="Italic (Ctrl+I)" onClick={() => p.onChange({ italic: !c.italic })}><i>I</i></button>
        <button class={`small ${c.underline ? 'on' : ''}`} title="Underline (Ctrl+U)" onClick={() => p.onChange({ underline: !c.underline })}><u>U</u></button>
        <button class={`small ${c.strike ? 'on' : ''}`} title="Strikethrough" onClick={() => p.onChange({ strike: !c.strike })}><s>S</s></button>
      </div>
      <div class="dz-row2"><span>Colour</span><ColorButton value={c.color ?? null} onChange={(col) => p.onChange({ color: col })} /></div>
      <div class="dz-row2"><span>Tracking ‰</span><Num value={c.tracking ?? 0} width={54} onChange={(v) => p.onChange({ tracking: v })} /><span>Shift pt</span><Num value={c.baselineShift ?? 0} width={48} onChange={(v) => p.onChange({ baselineShift: v })} /></div>
      <div class="dz-row2"><span>Capitals</span><Select value={c.caps ?? 'none'} options={[['none', 'As typed'], ['all', 'All capitals'], ['small', 'Small capitals']]} onChange={(v) => p.onChange({ caps: v })} /></div>
      <div class="dz-row2">
        <span>Features</span>
        {([['liga', 'Ligatures'], ['onum', 'Old-style figures'], ['tnum', 'Table figures'], ['frac', 'Fractions']] as const).map(([k, label]) => (
          <button key={k} class={`small ${c.features?.[k] ? 'on' : ''}`} title={label} onClick={() => p.onChange({ features: { ...c.features, [k]: c.features?.[k] ? 0 : 1 } })}>{k}</button>
        ))}
      </div>
      <div class="dz-row2"><span>Language</span><Select value={c.lang ?? ''} options={[['', 'Automatic'], ['en', 'English'], ['hi', 'Hindi'], ['kn', 'Kannada'], ['ta', 'Tamil'], ['te', 'Telugu'], ['bn', 'Bengali'], ['mr', 'Marathi'], ['ml', 'Malayalam'], ['gu', 'Gujarati'], ['pa', 'Punjabi'], ['or', 'Odia']]} onChange={(v) => p.onChange({ lang: v || undefined })} /></div>
    </div>
  );
}

export function ParaControls(p: { value: ParaProps; onChange: (patch: ParaProps) => void }) {
  const q = p.value;
  return (
    <div class="dz-text">
      <div class="dz-row2">
        {(['left', 'center', 'right', 'justify', 'justify-all'] as const).map((a) => (
          <button key={a} class={`small ${(q.align ?? 'left') === a ? 'on' : ''}`} title={{ left: 'Left', center: 'Centre', right: 'Right', justify: 'Full justify', 'justify-all': 'Force justify' }[a]} onClick={() => p.onChange({ align: a })}>{{ left: '⇤', center: '↔', right: '⇥', justify: '☰', 'justify-all': '▤' }[a]}</button>
        ))}
      </div>
      <div class="dz-row2"><span>Line spacing</span><Num value={q.leading ?? 1.2} step={0.05} width={54} onChange={(v) => p.onChange({ leading: v })} /><label class="small"><input type="checkbox" checked={!!q.leadingPt} onChange={(e) => p.onChange({ leadingPt: e.currentTarget.checked, leading: e.currentTarget.checked ? 14 : 1.2 })} /> in points</label></div>
      <div class="dz-row2"><span>Space before</span><Num value={q.spaceBefore ?? 0} width={48} onChange={(v) => p.onChange({ spaceBefore: v })} /><span>after</span><Num value={q.spaceAfter ?? 0} width={48} onChange={(v) => p.onChange({ spaceAfter: v })} /><span class="small muted">pt</span></div>
      <div class="dz-row2"><span>Indent first</span><Num value={q.indentFirst ?? 0} width={44} onChange={(v) => p.onChange({ indentFirst: v })} /><span>left</span><Num value={q.indentLeft ?? 0} width={44} onChange={(v) => p.onChange({ indentLeft: v })} /><span>right</span><Num value={q.indentRight ?? 0} width={44} onChange={(v) => p.onChange({ indentRight: v })} /></div>
      <div class="dz-row2"><span>Drop cap lines</span><Num value={q.dropCap ?? 0} min={0} max={6} step={1} width={44} onChange={(v) => p.onChange({ dropCap: v || undefined })} /><span>Bullet</span><Text value={q.bullet ?? ''} placeholder="•" onChange={(v) => p.onChange({ bullet: v || undefined })} /></div>
      <div class="dz-row2"><label class="small"><input type="checkbox" checked={!!q.grid} onChange={(e) => p.onChange({ grid: e.currentTarget.checked })} /> Lines on the baseline grid</label><label class="small"><input type="checkbox" checked={!!q.hyphenate} onChange={(e) => p.onChange({ hyphenate: e.currentTarget.checked })} /> Hyphenate</label></div>
    </div>
  );
}

/** Character settings of a whole text object (every run). */
function charOfText(t: DText): CharProps {
  return T.formatOf(t.paras, [0, 0], T.endPos(t.paras));
}

function TextObjectProps(p: { t: DText }) {
  const t = p.t, d = design.value!;
  const setChars = (patch: CharProps) => changeSelected((x) => {
    if (x.type === 'text') T.format(x.paras, [0, 0], T.endPos(x.paras), patch);
  }, 'charfmt');
  const setParas = (patch: ParaProps) => changeSelected((x) => {
    if (x.type === 'text') for (const q of x.paras) q.props = { ...q.props, ...patch };
  }, 'parafmt');
  const frames = page.value!.layers.flatMap((l) => l.objects).filter((o): o is DText => o.type === 'text' && o.mode === 'paragraph' && o.id !== t.id);
  return (
    <>
      <Sec title="Character">
        <CharControls value={charOfText(t)} onChange={setChars} />
      </Sec>
      <Sec title="Paragraph">
        <div class="dz-row2"><span>Style</span><Select value={t.paras[0]?.style ?? d.paraStyles[0]?.id ?? ''} options={d.paraStyles.map((s) => [s.id, s.name] as [string, string])} onChange={(v) => changeSelected((x) => { if (x.type === 'text') for (const q of x.paras) q.style = v; })} /></div>
        <ParaControls value={{ ...t.paras[0]?.props }} onChange={setParas} />
      </Sec>
      {t.mode === 'paragraph' && !t.onPath && (
        <Sec title="Frame">
          <div class="dz-row2"><span>Columns</span><Num value={t.columns ?? 1} min={1} max={12} step={1} width={44} onChange={(v) => changeSelected((x) => x.type === 'text' && void (x.columns = Math.round(v)))} /><span>gutter</span><UnitNum pt={t.gutter ?? 12} width={52} onChange={(v) => changeSelected((x) => x.type === 'text' && void (x.gutter = v))} /></div>
          <div class="dz-row2"><span>Vertical</span><Select value={t.valign ?? 'top'} options={[['top', 'Top'], ['middle', 'Middle'], ['bottom', 'Bottom']]} onChange={(v) => changeSelected((x) => x.type === 'text' && void (x.valign = v))} /></div>
          <div class="dz-row2"><span>Flows on to</span><Select value={t.next ?? ''} options={[['', 'No other frame'], ...frames.map((f) => [f.id, f.name ?? `Frame ${f.id.slice(-4)}`] as [string, string])]} onChange={(v) => changeSelected((x) => x.type === 'text' && void (x.next = v || undefined))} /></div>
        </Sec>
      )}
      {t.onPath && (
        <Sec title="On a path">
          <div class="dz-row2"><span>Start %</span><Num value={Math.round(t.onPath.offset * 100)} min={0} max={100} width={48} onChange={(v) => changeSelected((x) => x.type === 'text' && x.onPath && void (x.onPath.offset = v / 100))} /><span>Distance</span><UnitNum pt={t.onPath.distance ?? 0} width={48} onChange={(v) => changeSelected((x) => x.type === 'text' && x.onPath && void (x.onPath.distance = v))} /></div>
          <div class="dz-row2"><span>Side</span><Select value={t.onPath.side ?? 'left'} options={[['left', 'Above'], ['right', 'Below']]} onChange={(v) => changeSelected((x) => x.type === 'text' && x.onPath && void (x.onPath.side = v))} /><button class="small" onClick={() => C.straightenText()}>Straighten</button></div>
        </Sec>
      )}
    </>
  );
}

/** While editing: formatting of the selected characters and their paragraphs. */
function TextProps() {
  const f = selectionFormat() ?? {};
  const st = textEdit.value!;
  const o = findObj(page.value!, st.id)?.obj as DText | undefined;
  const para = o?.paras[st.caret[0]];
  return (
    <div>
      <p class="small muted">Editing text: settings apply to the selected characters (or to what you type next).</p>
      <Sec title="Character">
        <CharControls value={f} onChange={(patch) => formatSelection(patch)} />
      </Sec>
      <Sec title="Paragraph">
        <div class="dz-row2"><span>Style</span><Select value={para?.style ?? design.value!.paraStyles[0]?.id ?? ''} options={design.value!.paraStyles.map((s) => [s.id, s.name] as [string, string])} onChange={(v) => formatParagraphs((q) => void (q.style = v))} /></div>
        <ParaControls value={{ ...para?.props }} onChange={(patch) => formatParagraphs((q) => void (q.props = { ...q.props, ...patch }))} />
      </Sec>
    </div>
  );
}

function ImageProps(p: { o: Extract<DObj, { type: 'image' }> }) {
  const a = p.o.adjust ?? {};
  const set = (patch: NonNullable<typeof a>) => changeSelected((x) => x.type === 'image' && void (x.adjust = { ...x.adjust, ...patch }), 'adjust');
  return (
    <Sec title="Picture">
      {([['brightness', 'Brightness'], ['contrast', 'Contrast'], ['saturation', 'Saturation']] as const).map(([k, label]) => (
        <label key={k} class="dz-slider"><span>{label}</span><input type="range" min={-100} max={100} value={a[k] ?? 0} onInput={(e) => set({ [k]: +e.currentTarget.value })} /><Num value={a[k] ?? 0} min={-100} max={300} width={48} onChange={(v) => set({ [k]: v })} /></label>
      ))}
      <label class="dz-slider"><span>Hue °</span><input type="range" min={-180} max={180} value={a.hue ?? 0} onInput={(e) => set({ hue: +e.currentTarget.value })} /><Num value={a.hue ?? 0} width={48} onChange={(v) => set({ hue: v })} /></label>
      <label class="dz-slider"><span>Blur pt</span><input type="range" min={0} max={20} step={0.5} value={a.blur ?? 0} onInput={(e) => set({ blur: +e.currentTarget.value })} /><Num value={a.blur ?? 0} width={48} onChange={(v) => set({ blur: v })} /></label>
      <div class="dz-row2"><Check label="Greyscale" value={!!a.gray} onChange={(v) => set({ gray: v })} /><Check label="Negative" value={!!a.invert} onChange={(v) => set({ invert: v })} /></div>
      <div class="dz-row2"><button class="small" onClick={() => changeSelected((x) => x.type === 'image' && void delete x.adjust)}>Reset</button><button class="small" onClick={() => changeSelected((x) => x.type === 'image' && void delete x.crop)}>Uncrop</button></div>
    </Sec>
  );
}

function BarcodeProps(p: { o: Extract<DObj, { type: 'barcode' }> }) {
  const o = p.o;
  return (
    <Sec title="Barcode">
      <div class="dz-row2"><span>Kind</span><Select value={o.format} options={[['qr', 'QR code'], ['code128', 'Code 128'], ['ean13', 'EAN-13']]} onChange={(v) => changeSelected((x) => x.type === 'barcode' && void (x.format = v))} /></div>
      <div class="dz-row2"><span>Value</span><Text value={o.value} onChange={(v) => changeSelected((x) => x.type === 'barcode' && void (x.value = v))} /></div>
      {o.format === 'qr' && <div class="dz-row2"><span>Error correction</span><Select value={o.ecc ?? 'M'} options={[['L', 'Low (7%)'], ['M', 'Medium (15%)'], ['Q', 'Quartile (25%)'], ['H', 'High (30%)']]} onChange={(v) => changeSelected((x) => x.type === 'barcode' && void (x.ecc = v))} /></div>}
      {o.format !== 'qr' && <Check label="Show the digits" value={!!o.text} onChange={(v) => changeSelected((x) => x.type === 'barcode' && void (x.text = v))} />}
    </Sec>
  );
}

function DimensionProps(p: { o: Extract<DObj, { type: 'dimension' }> }) {
  const o = p.o, d = design.value!;
  return (
    <Sec title="Dimension">
      <div class="dz-row2"><span>Unit</span><Select value={o.unit ?? d.unit} options={[['mm', 'mm'], ['cm', 'cm'], ['in', 'in'], ['pt', 'pt'], ['px', 'px']]} onChange={(v) => changeSelected((x) => x.type === 'dimension' && void (x.unit = v))} /><span>Decimals</span><Num value={o.digits ?? 1} min={0} max={4} step={1} width={40} onChange={(v) => changeSelected((x) => x.type === 'dimension' && void (x.digits = v))} /></div>
      <div class="dz-row2"><Check label="Show the unit" value={o.showUnit !== false} onChange={(v) => changeSelected((x) => x.type === 'dimension' && void (x.showUnit = v))} /></div>
      <div class="dz-row2"><span>{o.kind === 'callout' ? 'Label' : 'Before'}</span><Text value={o.prefix ?? ''} onChange={(v) => changeSelected((x) => x.type === 'dimension' && void (x.prefix = v || undefined))} />{o.kind !== 'callout' && <><span>After</span><Text value={o.suffix ?? ''} onChange={(v) => changeSelected((x) => x.type === 'dimension' && void (x.suffix = v || undefined))} /></>}</div>
      <div class="dz-row2"><span>Text size pt</span><Num value={o.size ?? 9} min={2} width={48} onChange={(v) => changeSelected((x) => x.type === 'dimension' && void (x.size = v))} /></div>
    </Sec>
  );
}

function TableProps(p: { o: Extract<DObj, { type: 'table' }> }) {
  const o = p.o;
  const [cell, setCell] = useState<[number, number]>([0, 0]);
  const c = o.cells[cell[0]]?.[cell[1]];
  const setTable = (fn: (t: Extract<DObj, { type: 'table' }>) => void) => changeSelected((x) => x.type === 'table' && void fn(x));
  return (
    <Sec title="Table">
      <div class="dz-row2"><span>Rows</span><Num value={o.rows.length} min={1} max={60} step={1} width={44} onChange={(v) => setTable((t) => C.tableResize(t, Math.round(v), t.cols.length))} /><span>Columns</span><Num value={o.cols.length} min={1} max={30} step={1} width={44} onChange={(v) => setTable((t) => C.tableResize(t, t.rows.length, Math.round(v)))} /></div>
      <div class="dz-row2"><span>Cell padding</span><UnitNum pt={o.padding} width={48} onChange={(v) => setTable((t) => void (t.padding = Math.max(0, v)))} /></div>
      <div class="dz-row2"><span>Borders</span><OutlineEditor value={o.border} onChange={(b) => setTable((t) => void (t.border = b ?? { ...t.border, width: 0 }))} /></div>
      <div class="dz-row2"><button class="small" onClick={() => setTable((t) => C.tableEven(t))}>Even rows and columns</button></div>
      <div class="dz-cellpick" style={{ gridTemplateColumns: `repeat(${o.cols.length}, 1fr)` }}>
        {o.cells.flatMap((row, r) => row.map((_, k) => <button key={`${r}:${k}`} class={cell[0] === r && cell[1] === k ? 'on' : ''} onClick={() => setCell([r, k])} />))}
      </div>
      {c && (
        <>
          <Text value={T.paraText(c.paras[0] ?? { runs: [] }) + (c.paras.length > 1 ? '\n' + c.paras.slice(1).map(T.paraText).join('\n') : '')} multiline placeholder="Cell text" onChange={(v) => setTable((t) => {
            const old = t.cells[cell[0]][cell[1]];
            const props = old.paras[0]?.runs[0]?.props ?? { size: 10 };
            old.paras = v.split('\n').map((line) => ({ runs: [{ text: line, props }], props: old.paras[0]?.props }));
          })} />
          <div class="dz-row2"><span>Cell fill</span><ColorButton value={c.fill?.kind === 'solid' ? c.fill.color : null} allowNone onNone={() => setTable((t) => void delete t.cells[cell[0]][cell[1]].fill)} onChange={(col) => setTable((t) => void (t.cells[cell[0]][cell[1]].fill = { kind: 'solid', color: col }))} /></div>
          <div class="dz-row2"><span>Align</span><Select value={c.valign ?? 'top'} options={[['top', 'Top'], ['middle', 'Middle'], ['bottom', 'Bottom']]} onChange={(v) => setTable((t) => void (t.cells[cell[0]][cell[1]].valign = v))} />
            <span>Span</span><Num value={c.span?.[0] ?? 1} min={1} max={o.rows.length - cell[0]} step={1} width={36} onChange={(v) => setTable((t) => void (t.cells[cell[0]][cell[1]].span = [Math.round(v), t.cells[cell[0]][cell[1]].span?.[1] ?? 1]))} />×<Num value={c.span?.[1] ?? 1} min={1} max={o.cols.length - cell[1]} step={1} width={36} onChange={(v) => setTable((t) => void (t.cells[cell[0]][cell[1]].span = [t.cells[cell[0]][cell[1]].span?.[0] ?? 1, Math.round(v)]))} />
          </div>
          <CharControls value={c.paras[0]?.runs[0]?.props ?? {}} onChange={(patch) => setTable((t) => { for (const q of t.cells[cell[0]][cell[1]].paras) for (const r of q.runs) r.props = { ...r.props, ...patch }; })} />
        </>
      )}
    </Sec>
  );
}

// ---------------------------------------------------------------- objects

export function ObjectsDocker() {
  const d = design.value!, p = page.value!;
  const [renaming, setRenaming] = useState('');
  const setLayer = (id: string, patch: Partial<DLayer>) => change((_d, pp) => {
    const l = pp.layers.find((x) => x.id === id);
    if (l) Object.assign(l, patch);
  });
  const master = !onMaster.value && p.master ? d.masters.find((m) => m.id === p.master) : null;
  // Drag and drop: rows go in front of or behind another row, or on top of a layer.
  const [drop, setDrop] = useState<{ id: string; where: 'above' | 'below' | 'layer' } | null>(null);
  const dragProps = (id: string, kind: 'obj' | 'layer') => ({
    onDragOver: (e: DragEvent) => {
      if (!dragging.id || dragging.page) return;
      e.preventDefault();
      const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
      const where = kind === 'layer' ? 'layer' : e.clientY < r.top + r.height / 2 ? 'above' : 'below';
      if (drop?.id !== id || drop.where !== where) setDrop({ id, where });
    },
    onDragLeave: () => setDrop(null),
    onDrop: (e: DragEvent) => {
      e.preventDefault();
      const id0 = dragging.id;
      dragging.id = '';
      setDrop(null);
      if (!id0) return;
      if (kind === 'layer') C.moveInTree(id0, null, 'above', id);
      else C.moveInTree(id0, id, e.clientY < (e.currentTarget as HTMLElement).getBoundingClientRect().top + (e.currentTarget as HTMLElement).getBoundingClientRect().height / 2 ? 'above' : 'below');
    },
  });
  const row = (o: DObj, depth: number, layerId: string, container = false): any => {
    const on = sel.value.includes(o.id);
    const kids = o.type === 'group' ? o.children : o.type === 'clip' ? [o.container, ...o.contents] : o.type === 'effect' ? o.sources : [];
    const mark = drop?.id === o.id ? ` drop-${drop.where}` : '';
    return (
      <>
        <div key={o.id} class={`dz-obj ${on ? 'on' : ''}${mark}`} style={{ paddingLeft: `${8 + depth * 14}px` }} draggable={!container}
          onDragStart={(e) => { dragging.id = o.id; dragging.page = ''; e.dataTransfer?.setData('text/plain', o.id); }} onDragEnd={() => { dragging.id = ''; setDrop(null); }}
          {...(container ? {} : dragProps(o.id, 'obj'))} onClick={(e) => {
          activeLayer.value = layerId;
          sel.value = e.shiftKey ? (on ? sel.value.filter((x) => x !== o.id) : [...sel.value, o.id]) : [o.id];
        }} onDblClick={() => setRenaming(o.id)}>
          <span class="dz-sw small" style={{ background: o.fill?.kind === 'solid' ? swatchCss(o.fill.color) : 'transparent', borderColor: o.outline ? swatchCss(o.outline.color) : '#30363d' }} />
          {renaming === o.id ? <Text value={o.name ?? ''} onChange={(v) => { change((_d, pp) => { const f = findObj(pp, o.id); if (f) f.obj.name = v || undefined; }); setRenaming(''); }} /> : <span class="grow">{o.name ?? typeName(o)}</span>}
          <button class="icon ghost tiny" title={o.hidden ? 'Show' : 'Hide'} onClick={(e) => { e.stopPropagation(); change((_d, pp) => { const f = findObj(pp, o.id); if (f) f.obj.hidden = !f.obj.hidden || undefined; }); }}>{o.hidden ? '◌' : '●'}</button>
          <button class="icon ghost tiny" title={o.locked ? 'Unlock' : 'Lock'} onClick={(e) => { e.stopPropagation(); change((_d, pp) => { const f = findObj(pp, o.id); if (f) f.obj.locked = !f.obj.locked || undefined; }); }}>{o.locked ? '🔒' : '🔓'}</button>
        </div>
        {depth < 6 && kids.map((k) => row(k, depth + 1, layerId, o.type === 'clip' && k === o.container))}
      </>
    );
  };
  return (
    <div>
      <div class="dz-row2">
        <button class="small" onClick={() => change((_d, pp) => void pp.layers.push(newLayer(`Layer ${pp.layers.length + 1}`, ['#58a6ff', '#3fb950', '#d29922', '#f85149', '#bc8cff'][pp.layers.length % 5])))}>＋ Layer</button>
        <button class="small" title="Move the selected objects to the active layer" disabled={!sel.value.length} onClick={() => C.moveToLayer(activeLayer.value)}>Move here</button>
        <button class={`small ${onMaster.value ? 'on' : ''}`} title="Edit the master page: what is on it shows on every page that uses it" onClick={() => { onMaster.value = !onMaster.value; sel.value = []; }}>{onMaster.value ? 'Back to the page' : 'Master page'}</button>
      </div>
      {[...p.layers].reverse().map((l) => (
        <div key={l.id} class={`dz-layer ${activeLayer.value === l.id ? 'on' : ''}`}>
          <div class={`dz-layer-head${drop?.id === l.id ? ' drop' : ''}`} onClick={() => (activeLayer.value = l.id)} {...dragProps(l.id, 'layer')}>
            <span class="dz-layer-color" style={{ background: l.color }} />
            {renaming === l.id ? <Text value={l.name} onChange={(v) => { setLayer(l.id, { name: v || l.name }); setRenaming(''); }} /> : <b class="grow" onDblClick={() => setRenaming(l.id)}>{l.name}</b>}
            <button class="icon ghost tiny" title={l.visible ? 'Hide' : 'Show'} onClick={(e) => { e.stopPropagation(); setLayer(l.id, { visible: !l.visible }); }}>{l.visible ? '👁' : '◌'}</button>
            <button class="icon ghost tiny" title={l.printable ? 'Prints (click: does not print)' : 'Does not print'} onClick={(e) => { e.stopPropagation(); setLayer(l.id, { printable: !l.printable }); }}>{l.printable ? '🖶' : '⊘'}</button>
            <button class="icon ghost tiny" title={l.locked ? 'Unlock' : 'Lock'} onClick={(e) => { e.stopPropagation(); setLayer(l.id, { locked: !l.locked }); }}>{l.locked ? '🔒' : '🔓'}</button>
            <button class="icon ghost tiny" title="Up" onClick={(e) => { e.stopPropagation(); change((_d, pp) => { const i = pp.layers.findIndex((x) => x.id === l.id); if (i < pp.layers.length - 1) [pp.layers[i], pp.layers[i + 1]] = [pp.layers[i + 1], pp.layers[i]]; }); }}>↑</button>
            <button class="icon ghost tiny" title="Down" onClick={(e) => { e.stopPropagation(); change((_d, pp) => { const i = pp.layers.findIndex((x) => x.id === l.id); if (i > 0) [pp.layers[i], pp.layers[i - 1]] = [pp.layers[i - 1], pp.layers[i]]; }); }}>↓</button>
            {p.layers.length > 1 && <button class="icon ghost tiny" title="Delete the layer" onClick={async (e) => { e.stopPropagation(); if (l.objects.length && !(await confirmBox(`Delete ${l.name} and its ${l.objects.length} objects?`, '', 'Delete', true))) return; change((_d, pp) => void (pp.layers = pp.layers.filter((x) => x.id !== l.id))); }}>✕</button>}
          </div>
          {[...l.objects].reverse().map((o) => row(o, 0, l.id))}
        </div>
      ))}
      {master && (
        <div class="dz-layer master">
          <div class="dz-layer-head"><b class="grow">From the master: {master.name}</b></div>
          {master.layers.flatMap((l) => l.objects).map((o) => <div key={o.id} class="dz-obj muted" style={{ paddingLeft: '8px' }}>{o.name ?? typeName(o)}</div>)}
        </div>
      )}
      <PagesList />
    </div>
  );
}

/** What the Objects docker is dragging: an object or a page. */
const dragging = { id: '', page: '' };

function PagesList() {
  const d = design.value!;
  const [drop, setDrop] = useState<{ id: string; where: 'above' | 'below' } | null>(null);
  const half = (e: DragEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    return e.clientY < r.top + r.height / 2 ? 'above' : 'below';
  };
  return (
    <div class="dz-pages">
      <div class="dz-row2"><b class="grow">Pages</b><button class="small" onClick={() => C.addPage()}>＋ Page</button></div>
      {d.pages.map((pg, i) => (
        <div key={pg.id} class={`dz-obj ${page.value?.id === pg.id && !onMaster.value ? 'on' : ''}${drop?.id === pg.id ? ` drop-${drop.where}` : ''}`} draggable
          title="Drag to change the order of the pages"
          onDragStart={(e) => { dragging.page = pg.id; dragging.id = ''; e.dataTransfer?.setData('text/plain', pg.id); }} onDragEnd={() => { dragging.page = ''; setDrop(null); }}
          onDragOver={(e) => { if (!dragging.page) return; e.preventDefault(); const w = half(e); if (drop?.id !== pg.id || drop.where !== w) setDrop({ id: pg.id, where: w }); }}
          onDragLeave={() => setDrop(null)}
          onDrop={(e) => {
            e.preventDefault();
            const id0 = dragging.page;
            dragging.page = '';
            setDrop(null);
            if (!id0 || id0 === pg.id) return;
            const from = d.pages.findIndex((x) => x.id === id0);
            let to = i + (half(e) === 'below' ? 1 : 0);
            if (from < to) to--;
            C.movePage(id0, to);
          }}
          onClick={() => { pageId.value = pg.id; onMaster.value = false; sel.value = []; }}>
          <span class="grow">{i + 1}. {pg.name}</span>
          <span class="small muted">{fromPt(pg.w, d.unit).toFixed(0)}×{fromPt(pg.h, d.unit).toFixed(0)}</span>
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- transform

export function TransformDocker() {
  const [tab, setTab] = useState<'pos' | 'rot' | 'scale' | 'size' | 'skew'>(C.transformTab.value);
  const [anchor, setAnchor] = useState('c');
  const [copies, setCopies] = useState(0);
  const [rel, setRel] = useState(true);
  const b = C.selectionBox();
  const o = selected.value[0];
  const dec = o ? decompose(o.tf) : null;
  const [vals, setVals] = useState<Record<string, number>>({ x: 0, y: 0, rot: 0, sx: 100, sy: 100, w: 0, h: 0, kx: 0, ky: 0 });
  const set = (k: string, v: number) => setVals({ ...vals, [k]: v });
  if (C.transformTab.value !== tab) C.transformTab.value = tab;
  const apply = () => {
    if (!sel.value.length) return toast('Select objects first', 'warn');
    if (tab === 'pos') {
      if (rel) C.moveBy(vals.x, vals.y, copies);
      else {
        C.positionTo(vals.x, vals.y, anchor);
        if (copies) C.moveBy(0, 0, copies);
      }
    } else if (tab === 'rot') C.rotateBy(vals.rot, anchor, copies);
    else if (tab === 'scale') C.scaleBy(vals.sx / 100, vals.sy / 100, anchor, copies);
    else if (tab === 'size') C.sizeTo(vals.w || null, vals.h || null, anchor);
    else C.skewBy(vals.kx, vals.ky, anchor, copies);
  };
  return (
    <div>
      <div class="dz-seg">
        {([['pos', 'Position'], ['rot', 'Rotate'], ['scale', 'Scale'], ['size', 'Size'], ['skew', 'Skew']] as const).map(([k, l]) => <button key={k} class={`small ${tab === k ? 'on' : ''}`} onClick={() => setTab(k)}>{l}</button>)}
      </div>
      {tab === 'pos' && (
        <>
          <div class="dz-row2"><span>X</span><UnitNum pt={vals.x} onChange={(v) => set('x', v)} /><span>Y</span><UnitNum pt={vals.y} onChange={(v) => set('y', v)} /></div>
          <Check label="Relative position (move by)" value={rel} onChange={setRel} />
          {!rel && b && <button class="small" onClick={() => setVals({ ...vals, x: b.x, y: b.y })}>Use the current position</button>}
        </>
      )}
      {tab === 'rot' && <div class="dz-row2"><span>Angle °</span><Num value={vals.rot} onChange={(v) => set('rot', v)} /><span class="small muted">now {dec ? dec.rotate.toFixed(1) : 0}°</span></div>}
      {tab === 'scale' && (
        <>
          <div class="dz-row2"><span>Across %</span><Num value={vals.sx} onChange={(v) => set('sx', v)} /><span>Down %</span><Num value={vals.sy} onChange={(v) => set('sy', v)} /></div>
          <div class="dz-row2"><button class="small" onClick={() => C.mirror(true)}>⇋ Mirror across</button><button class="small" onClick={() => C.mirror(false)}>⇵ Mirror down</button></div>
        </>
      )}
      {tab === 'size' && (
        <>
          <div class="dz-row2"><span>Width</span><UnitNum pt={vals.w || b?.w || 0} onChange={(v) => set('w', v)} /><span>Height</span><UnitNum pt={vals.h || b?.h || 0} onChange={(v) => set('h', v)} /></div>
        </>
      )}
      {tab === 'skew' && <div class="dz-row2"><span>Across °</span><Num value={vals.kx} onChange={(v) => set('kx', v)} /><span>Down °</span><Num value={vals.ky} onChange={(v) => set('ky', v)} /></div>}
      <div class="dz-row2">
        <span>From</span>
        <div class="dz-anchor">
          {['tl', 't', 'tr', 'l', 'c', 'r', 'bl', 'b', 'br'].map((a) => <button key={a} class={anchor === a ? 'on' : ''} title={a} onClick={() => setAnchor(a)} />)}
        </div>
        {tab !== 'size' && <><span>Copies</span><Num value={copies} min={0} max={500} step={1} width={48} onChange={(v) => setCopies(Math.round(v))} /></>}
      </div>
      <button class="primary" onClick={apply}>Apply</button>
      {o && <button class="small" style={{ marginLeft: '6px' }} onClick={() => C.clearTransforms()}>Clear transformations</button>}
    </div>
  );
}

// ---------------------------------------------------------------- align and distribute

export function AlignDocker() {
  const [to, setTo] = useState<C.AlignTo>('target');
  const [within, setWithin] = useState<'selection' | 'page'>('selection');
  const n = sel.value.length;
  return (
    <div>
      <div class="dz-row2"><span>Align to</span><Select value={to} options={[['target', 'The last selected'], ['selection', 'The selection'], ['page', 'The page']]} onChange={setTo} /></div>
      <div class="dz-grid3">
        <button disabled={!n} title="Left (L)" onClick={() => C.align('left', to)}>⇤ Left</button>
        <button disabled={!n} title="Centres across (E)" onClick={() => C.align('hcenter', to)}>↔ Centre</button>
        <button disabled={!n} title="Right (R)" onClick={() => C.align('right', to)}>⇥ Right</button>
        <button disabled={!n} title="Top (T)" onClick={() => C.align('top', to)}>⤒ Top</button>
        <button disabled={!n} title="Centres down (C)" onClick={() => C.align('vcenter', to)}>↕ Middle</button>
        <button disabled={!n} title="Bottom (B)" onClick={() => C.align('bottom', to)}>⤓ Bottom</button>
      </div>
      <button class="small" disabled={!n} title="Centre to page (P)" onClick={() => C.centreOnPage()}>Centre on the page (P)</button>
      <div class="dz-row2" style={{ marginTop: '10px' }}><span>Distribute over</span><Select value={within} options={[['selection', 'The selection'], ['page', 'The page']]} onChange={setWithin} /></div>
      <div class="dz-grid3">
        {([['left', 'Lefts'], ['hcenter', 'Centres ↔'], ['right', 'Rights'], ['hspace', 'Spacing ↔'], ['top', 'Tops'], ['vcenter', 'Centres ↕'], ['bottom', 'Bottoms'], ['vspace', 'Spacing ↕']] as const).map(([k, l]) => (
          <button key={k} disabled={n < 2} onClick={() => C.distribute(k, within)}>{l}</button>
        ))}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- shaping

export function ShapingDocker() {
  const [op, setOp] = useState<C.ShapeOp>('weld');
  const [keepSrc, setKeepSrc] = useState(false);
  const [keepTgt, setKeepTgt] = useState(false);
  const info: Record<C.ShapeOp, string> = {
    weld: 'Joins the objects into one shape with the look of the last one selected.',
    trim: 'Cuts the other objects out of the last one selected.',
    intersect: 'Makes a new shape where the objects overlap.',
    simplify: 'Cuts away the hidden parts of objects behind others.',
    frontMinusBack: 'Takes the objects behind away from the front one.',
    backMinusFront: 'Takes the objects in front away from the back one.',
    boundary: 'Draws one outline around the selected objects.',
  };
  return (
    <div>
      <Select value={op} options={[['weld', 'Weld'], ['trim', 'Trim'], ['intersect', 'Intersect'], ['simplify', 'Simplify'], ['frontMinusBack', 'Front minus back'], ['backMinusFront', 'Back minus front'], ['boundary', 'Boundary']]} onChange={setOp} />
      <p class="small muted">{info[op]}</p>
      {(op === 'weld' || op === 'trim' || op === 'intersect') && (
        <>
          <Check label="Leave the source objects" value={keepSrc} onChange={setKeepSrc} />
          <Check label="Leave the target object" value={keepTgt} onChange={setKeepTgt} />
        </>
      )}
      <button class="primary" disabled={sel.value.length < 2} onClick={() => C.shaping(op, { source: keepSrc, target: keepTgt })}>{{ weld: 'Weld to', trim: 'Trim', intersect: 'Intersect with', simplify: 'Apply', frontMinusBack: 'Apply', backMinusFront: 'Apply', boundary: 'Apply' }[op]}</button>
      <div class="dz-row2" style={{ marginTop: '10px' }}>
        <button class="small" disabled={sel.value.length < 2} title="Ctrl+L" onClick={C.combine}>Combine</button>
        <button class="small" disabled={!sel.value.length} title="Ctrl+K" onClick={C.breakApart}>Break apart</button>
        <button class="small" disabled={!sel.value.length} title="Ctrl+Shift+Q" onClick={C.outlineToObject}>Outline to object</button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- effects

export function EffectsDocker() {
  const o = selected.value[0];
  if (!o || o.type !== 'effect') {
    return (
      <div>
        <p class="small muted">Select objects and add an effect, or use the interactive tools in the toolbox.</p>
        <div class="dz-grid3">
          <button disabled={sel.value.length < 2} onClick={() => C.makeEffect({ kind: 'blend', steps: 20, rotate: 0, accelerate: 0, colorPath: 'direct' })}>Blend</button>
          <button disabled={!sel.value.length} onClick={() => C.makeEffect({ kind: 'contour', direction: 'outside', steps: 4, offset: 4 })}>Contour</button>
          <button disabled={!sel.value.length} onClick={() => C.makeEffect({ kind: 'extrude', depth: 30, angle: 45, shade: rgb('#555555') })}>Extrude</button>
          <button disabled={!sel.value.length} onClick={() => C.makeEffect({ kind: 'envelope', mode: 'single-arc', top: 20, bottom: -20, left: 0, right: 0 })}>Envelope</button>
          <button disabled={!sel.value.length} onClick={() => C.makeEffect({ kind: 'distort', mode: 'zipper', amount: 20, frequency: 8, smooth: true })}>Distort</button>
          <button disabled={!sel.value.length} onClick={() => C.makeEffect({ kind: 'perspective', corners: [[0, 0], [1, 0.1], [1, 0.9], [0, 1]] })}>Perspective</button>
          <button disabled={!sel.value.length} onClick={() => C.makeEffect({ kind: 'lens', lens: 'magnify', amount: 2 })}>Lens</button>
        </div>
      </div>
    );
  }
  const fx = o.effect;
  const setFx = (patch: Partial<DEffect['effect']>) => changeSelected((x) => x.type === 'effect' && void (x.effect = { ...x.effect, ...patch } as DEffect['effect']), 'fx');
  return (
    <div>
      <b>{typeName(o)}</b>
      {fx.kind === 'blend' && (
        <>
          <div class="dz-row2"><span>Steps</span><Num value={fx.steps} min={1} max={999} step={1} width={56} onChange={(v) => setFx({ steps: Math.round(v) })} /><span>Turn °</span><Num value={fx.rotate ?? 0} width={48} onChange={(v) => setFx({ rotate: v })} /></div>
          <div class="dz-row2"><span>Speed up</span><input type="range" min={-100} max={100} value={fx.accelerate ?? 0} onInput={(e) => setFx({ accelerate: +e.currentTarget.value })} /></div>
          <div class="dz-row2"><span>Colours</span><Select value={fx.colorPath ?? 'direct'} options={[['direct', 'Straight'], ['clockwise', 'Round the wheel →'], ['counter', 'Round the wheel ←']]} onChange={(v) => setFx({ colorPath: v })} /></div>
        </>
      )}
      {fx.kind === 'contour' && (
        <>
          <div class="dz-row2"><span>Direction</span><Select value={fx.direction} options={[['outside', 'Outside'], ['inside', 'Inside'], ['center', 'To the centre']]} onChange={(v) => setFx({ direction: v })} /></div>
          <div class="dz-row2"><span>Steps</span><Num value={fx.steps} min={1} max={200} step={1} width={48} onChange={(v) => setFx({ steps: Math.round(v) })} /><span>Offset</span><UnitNum pt={fx.offset} width={52} onChange={(v) => setFx({ offset: Math.max(0.1, v) })} /></div>
          <div class="dz-row2"><span>Outline to</span><ColorButton value={fx.color ?? null} onChange={(c) => setFx({ color: c })} /><span>Fill to</span><ColorButton value={fx.fillTo ?? null} onChange={(c) => setFx({ fillTo: c })} /></div>
        </>
      )}
      {fx.kind === 'extrude' && (
        <>
          <div class="dz-row2"><span>Depth</span><UnitNum pt={fx.depth} onChange={(v) => setFx({ depth: Math.max(0.5, v) })} /><span>Angle °</span><Num value={fx.angle} width={48} onChange={(v) => setFx({ angle: v })} /></div>
          <div class="dz-row2"><span>Side colour</span><ColorButton value={fx.color ?? null} onChange={(c) => setFx({ color: c })} /><span>Shade</span><ColorButton value={fx.shade ?? null} onChange={(c) => setFx({ shade: c })} /></div>
          <Check label="Vanishing point (perspective)" value={!!fx.perspective} onChange={(v) => setFx({ perspective: v })} />
        </>
      )}
      {fx.kind === 'envelope' && (
        <>
          <div class="dz-row2"><span>Mode</span><Select value={fx.mode} options={[['straight', 'Straight lines'], ['single-arc', 'Single arc'], ['double-arc', 'Double arc'], ['free', 'Free']]} onChange={(v) => setFx({ mode: v })} /></div>
          {(['top', 'bottom', 'left', 'right'] as const).map((k) => <label key={k} class="dz-slider"><span>{k[0].toUpperCase() + k.slice(1)}</span><input type="range" min={-100} max={100} value={fx[k]} onInput={(e) => setFx({ [k]: +e.currentTarget.value })} /><Num value={fx[k]} width={44} onChange={(v) => setFx({ [k]: v })} /></label>)}
        </>
      )}
      {fx.kind === 'distort' && (
        <>
          <div class="dz-row2"><span>Kind</span><Select value={fx.mode} options={[['push-pull', 'Push and pull'], ['zipper', 'Zipper'], ['twister', 'Twister']]} onChange={(v) => setFx({ mode: v })} /></div>
          <div class="dz-row2"><span>Amount</span><Num value={fx.amount} width={56} onChange={(v) => setFx({ amount: v })} /><span>Frequency</span><Num value={fx.frequency ?? 6} min={1} max={100} step={1} width={44} onChange={(v) => setFx({ frequency: v })} /></div>
          <Check label="Smooth" value={!!fx.smooth} onChange={(v) => setFx({ smooth: v })} />
        </>
      )}
      {fx.kind === 'perspective' && (
        <>
          <p class="small muted">Corners as parts of the box (0–1): top-left, top-right, bottom-right, bottom-left.</p>
          {fx.corners.map((c, i) => <div key={i} class="dz-row2"><span>{['↖', '↗', '↘', '↙'][i]}</span><Num value={c[0]} step={0.01} width={56} onChange={(v) => setFx({ corners: fx.corners.map((q, j) => (j === i ? [v, q[1]] : q)) as [number, number][] })} /><Num value={c[1]} step={0.01} width={56} onChange={(v) => setFx({ corners: fx.corners.map((q, j) => (j === i ? [q[0], v] : q)) as [number, number][] })} /></div>)}
        </>
      )}
      {fx.kind === 'lens' && (
        <>
          <div class="dz-row2"><span>Lens</span><Select value={fx.lens} options={[['magnify', 'Magnify'], ['brighten', 'Brighten'], ['invert', 'Invert'], ['tint', 'Tinted filter'], ['gray', 'Greyscale'], ['wireframe', 'Wireframe']]} onChange={(v) => setFx({ lens: v })} /></div>
          <div class="dz-row2"><span>Amount</span><Num value={fx.amount} step={0.1} width={56} onChange={(v) => setFx({ amount: v })} />{fx.lens === 'tint' && <ColorButton value={fx.color ?? null} onChange={(c) => setFx({ color: c })} />}</div>
        </>
      )}
      <div class="dz-row2" style={{ marginTop: '10px' }}>
        <button class="small" title="Keep the result as plain objects" onClick={() => C.ungroup()}>Separate</button>
        <button class="small" title="Remove the effect, keep the originals" onClick={() => C.clearEffect()}>Clear effect</button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- styles

export function StylesDocker() {
  const d = design.value!;
  const [tab, setTab] = useState<'obj' | 'para' | 'char' | 'color'>('obj');
  const [edit, setEdit] = useState('');
  return (
    <div>
      <div class="dz-seg">
        {([['obj', 'Object'], ['para', 'Paragraph'], ['char', 'Character'], ['color', 'Colour']] as const).map(([k, l]) => <button key={k} class={`small ${tab === k ? 'on' : ''}`} onClick={() => setTab(k)}>{l}</button>)}
      </div>
      {tab === 'obj' && (
        <>
          <button class="small" disabled={!sel.value.length} onClick={async () => { const n = await promptBox('New object style', `Style ${d.objStyles.length + 1}`, 'From the selected object’s fill, outline, shadow and transparency.'); if (n) C.newObjectStyle(n); }}>＋ From the selection</button>
          {d.objStyles.map((s) => (
            <div key={s.id} class="dz-obj">
              <span class="dz-sw small" style={{ background: s.fill?.kind === 'solid' ? swatchCss(s.fill.color) : 'transparent', borderColor: s.outline ? swatchCss(s.outline.color) : '#30363d' }} />
              <span class="grow">{s.name}</span>
              <button class="small" disabled={!sel.value.length} onClick={() => C.applyObjectStyle(s.id)}>Apply</button>
              <button class="icon ghost tiny" title="Edit" onClick={() => setEdit(edit === s.id ? '' : s.id)}>✎</button>
              <button class="icon ghost tiny" title="Delete" onClick={() => change((dd) => void (dd.objStyles = dd.objStyles.filter((x) => x.id !== s.id)))}>✕</button>
            </div>
          ))}
          {edit && d.objStyles.find((s) => s.id === edit) && (() => {
            const s = d.objStyles.find((x) => x.id === edit)!;
            const setS = (patch: object) => change((dd) => { const t = dd.objStyles.find((x) => x.id === edit); if (t) Object.assign(t, patch); }, 'objstyle');
            return (
              <div class="dz-sec-body">
                <Text value={s.name} onChange={(v) => setS({ name: v })} />
                <FillEditor value={s.fill} onChange={(f) => setS({ fill: f })} />
                <OutlineEditor value={s.outline} onChange={(o) => setS({ outline: o })} />
              </div>
            );
          })()}
        </>
      )}
      {tab === 'para' && (
        <>
          <button class="small" onClick={() => change((dd) => void dd.paraStyles.push({ id: newId('PS'), name: `Paragraph ${dd.paraStyles.length + 1}`, props: { align: 'left', leading: 1.25 }, char: { font: 'Noto Sans', size: 11 } }))}>＋ Paragraph style</button>
          {d.paraStyles.map((s) => (
            <div key={s.id}>
              <div class="dz-obj">
                <span class="grow">{s.name}</span>
                <button class="small" disabled={!sel.value.length && !textEdit.value} onClick={() => textEdit.value ? formatParagraphs((q) => void (q.style = s.id)) : changeSelected((x) => { if (x.type === 'text') for (const q of x.paras) q.style = s.id; })}>Apply</button>
                <button class="icon ghost tiny" title="Edit" onClick={() => setEdit(edit === s.id ? '' : s.id)}>✎</button>
                {s.id !== 'PS-body' && <button class="icon ghost tiny" title="Delete" onClick={() => change((dd) => void (dd.paraStyles = dd.paraStyles.filter((x) => x.id !== s.id)))}>✕</button>}
              </div>
              {edit === s.id && (
                <div class="dz-sec-body">
                  <Text value={s.name} onChange={(v) => change((dd) => { const t = dd.paraStyles.find((x) => x.id === s.id); if (t) t.name = v || t.name; })} />
                  <CharControls value={s.char} onChange={(patch) => change((dd) => { const t = dd.paraStyles.find((x) => x.id === s.id); if (t) t.char = { ...t.char, ...patch }; }, 'pstyle')} />
                  <ParaControls value={s.props} onChange={(patch) => change((dd) => { const t = dd.paraStyles.find((x) => x.id === s.id); if (t) t.props = { ...t.props, ...patch }; }, 'pstyle')} />
                </div>
              )}
            </div>
          ))}
        </>
      )}
      {tab === 'char' && (
        <>
          <button class="small" onClick={() => change((dd) => void dd.charStyles.push({ id: newId('CS'), name: `Character ${dd.charStyles.length + 1}`, props: { weight: 700 } }))}>＋ Character style</button>
          {d.charStyles.map((s) => (
            <div key={s.id}>
              <div class="dz-obj">
                <span class="grow">{s.name}</span>
                <button class="small" disabled={!textEdit.value} title="Apply to the selected characters" onClick={() => C.applyCharStyle(s.id)}>Apply</button>
                <button class="icon ghost tiny" title="Edit" onClick={() => setEdit(edit === s.id ? '' : s.id)}>✎</button>
                <button class="icon ghost tiny" title="Delete" onClick={() => change((dd) => void (dd.charStyles = dd.charStyles.filter((x) => x.id !== s.id)))}>✕</button>
              </div>
              {edit === s.id && (
                <div class="dz-sec-body">
                  <Text value={s.name} onChange={(v) => change((dd) => { const t = dd.charStyles.find((x) => x.id === s.id); if (t) t.name = v || t.name; })} />
                  <CharControls value={s.props} onChange={(patch) => change((dd) => { const t = dd.charStyles.find((x) => x.id === s.id); if (t) t.props = { ...t.props, ...patch }; }, 'cstyle')} />
                </div>
              )}
            </div>
          ))}
        </>
      )}
      {tab === 'color' && <ColourStyles />}
    </div>
  );
}

function ColourStyles() {
  const d = design.value!;
  const [edit, setEdit] = useState('');
  const fromSel = () => {
    const o = selected.value[0];
    const c = o?.fill?.kind === 'solid' ? o.fill.color : o?.outline?.color;
    if (!c) return toast('Select an object with a uniform fill', 'warn');
    const id = newId('SW');
    change((dd, p) => {
      dd.swatches.push({ id, name: c.spot ?? `Colour ${dd.swatches.length + 1}`, color: { ...c, swatch: undefined } });
      // The selection's colour now follows the style.
      for (const sid of sel.value) {
        const f = findObj(p, sid);
        if (f?.obj.fill?.kind === 'solid') f.obj.fill.color = { ...f.obj.fill.color, swatch: id };
      }
    });
  };
  return (
    <div>
      <p class="small muted">Colour styles: objects that use one change when the style changes. Spot inks print on their own plates.</p>
      <div class="dz-row2">
        <button class="small" onClick={fromSel}>＋ From the selection</button>
        <button class="small" onClick={() => change((dd) => void dd.swatches.push({ id: newId('SW'), name: `Spot ${dd.swatches.length + 1}`, color: { rgb: '#1f6feb', cmyk: [88, 55, 0, 0], spot: `Spot ${dd.swatches.length + 1}`, tint: 100 } }))}>＋ Spot ink</button>
      </div>
      {d.swatches.map((s) => (
        <div key={s.id}>
          <div class="dz-obj">
            <span class="dz-sw small" style={{ background: swatchCss(s.color) }} />
            <span class="grow">{s.name}</span>
            <span class="small muted">{colorName(s.color)}</span>
            <button class="icon ghost tiny" title="Edit" onClick={() => setEdit(edit === s.id ? '' : s.id)}>✎</button>
            <button class="icon ghost tiny" title="Delete" onClick={() => change((dd) => void (dd.swatches = dd.swatches.filter((x) => x.id !== s.id)))}>✕</button>
          </div>
          {edit === s.id && (
            <div class="dz-sec-body">
              <Text value={s.name} onChange={(v) => change((dd) => { const t = dd.swatches.find((x) => x.id === s.id); if (t) t.name = v || t.name; })} />
              <ColorPicker value={s.color} onChange={(c) => change((dd) => { const t = dd.swatches.find((x) => x.id === s.id); if (t) t.color = { ...c, swatch: undefined }; }, 'swatch')} />
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- palettes

export const PALETTES: Record<string, DColor[]> = {
  'Print (CMYK)': DEFAULT_PALETTE,
  Greys: Array.from({ length: 11 }, (_, i) => ({ rgb: '#' + Math.round(255 - i * 25.5).toString(16).padStart(2, '0').repeat(3), cmyk: [0, 0, 0, i * 10] as [number, number, number, number] })),
  'Screen (RGB)': ['#000000', '#ffffff', '#f85149', '#d29922', '#3fb950', '#58a6ff', '#bc8cff', '#ff7b72', '#ffa657', '#7ee787', '#79c0ff', '#d2a8ff', '#0d1117', '#161b22', '#30363d', '#8b949e', '#c9d1d9', '#f0f6fc'].map((h) => ({ rgb: h })),
  'Museum earth': ['#5b3a29', '#8c5a3c', '#b98b5e', '#d9c3a5', '#efe6d8', '#3d4a3a', '#6b7b5b', '#a3a77f', '#2f3e46', '#52796f', '#84a98c', '#cad2c5', '#9a031e', '#e36414', '#fb8b24', '#0f4c5c'].map((h) => ({ rgb: h })),
};
export const palette = { name: 'Print (CMYK)' };

export function PalettesDocker() {
  const [name, setName] = useState(palette.name);
  const list = PALETTES[name] ?? DEFAULT_PALETTE;
  return (
    <div>
      <div class="dz-row2"><span>Palette</span><Select value={name} options={Object.keys(PALETTES).map((k) => [k, k] as [string, string])} onChange={(v) => { setName(v); palette.name = v; C.paletteChanged(); }} /></div>
      <p class="small muted">Click: fill. Right-click: outline. With nothing selected, a colour becomes the look of new objects.</p>
      <div class="dz-swgrid">
        {list.map((c, i) => <button key={i} class="dz-sw" title={colorName(c)} style={{ background: swatchCss(c) }} onClick={() => C.paletteColor(c, false)} onContextMenu={(e) => { e.preventDefault(); C.paletteColor(c, true); }} />)}
      </div>
      <p class="small muted" style={{ marginTop: '10px' }}>Document colours</p>
      <div class="dz-swgrid">
        {C.documentColours().map((c, i) => <button key={i} class="dz-sw" title={colorName(c)} style={{ background: swatchCss(c) }} onClick={() => C.paletteColor(c, false)} onContextMenu={(e) => { e.preventDefault(); C.paletteColor(c, true); }} />)}
      </div>
    </div>
  );
}

export { BLACK, walk, ownerOf };
export type { DFill };

// ---------------------------------------------------------------- symbols

function SymbolThumb({ sym }: { sym: DSymbol }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current, p = page.value;
    if (!c || !p) return;
    const g = c.getContext('2d')!;
    const dpr = window.devicePixelRatio || 1;
    c.width = 44 * dpr;
    c.height = 44 * dpr;
    g.clearRect(0, 0, c.width, c.height);
    const e = env(p);
    const b = unionBoxes(sym.objects.map((o) => pageBox(o, e)));
    if (!(b.w > 0 && b.h > 0)) return;
    const k = (40 * dpr) / Math.max(b.w, b.h);
    g.setTransform(k, 0, 0, k, (c.width - b.w * k) / 2 - b.x * k, (c.height - b.h * k) / 2 - b.y * k);
    drawObjects(g, sym.objects, e);
  }, [sym, fontsReady.value]);
  return <canvas ref={ref} class="dz-symbol-thumb" style={{ width: '44px', height: '44px' }} />;
}

export function SymbolsDocker() {
  const d = design.value!;
  const syms = d.symbols ?? [];
  const one = selected.value.length === 1 ? selected.value[0] : null;
  const inst = one && one.type === 'group' && one.symbol ? one : null;
  const others = (doc.value?.designs ?? []).filter((x) => x.id !== d.id && x.symbols?.length);
  return (
    <div class="dz-symbols">
      <div class="dz-row2">
        <button class="small" disabled={!sel.value.length} title="The selected objects become a symbol; copies of it (instances) change when it does" onClick={async () => {
          const name = await promptBox('Name of the new symbol', `Symbol ${syms.length + 1}`);
          if (name !== null) C.makeSymbol(name.trim());
        }}>＋ Symbol from the selection</button>
      </div>
      {inst && (
        <div class="dz-row2">
          <span class="grow small">Instance of <b>{syms.find((x) => x.id === inst.symbol)?.name ?? '?'}</b></span>
          <button class="small" title="This instance, as it is now, becomes the symbol: every other instance follows" onClick={() => C.updateSymbolFrom()}>Update the symbol</button>
          <button class="small" title="An ordinary group from now on" onClick={() => C.breakSymbolLink()}>Break the link</button>
        </div>
      )}
      {!syms.length && <p class="small muted">No symbols yet. Make a logo or the icons of a floor map into symbols: every copy changes when the symbol does. To change one, edit any copy (Ctrl+click reaches inside), then Update the symbol.</p>}
      {syms.map((sym) => (
        <div key={sym.id} class="dz-symbol">
          <SymbolThumb sym={sym} />
          <span class="grow">{sym.name}<br /><span class="small muted">{C.symbolUses(d, sym.id)} in the design</span></span>
          <button class="small" onClick={() => C.insertSymbol(sym.id)}>Insert</button>
          <button class="icon ghost tiny" title="Rename" onClick={async () => {
            const name = await promptBox('Rename the symbol', sym.name);
            if (name) C.renameSymbol(sym.id, name.trim());
          }}>✎</button>
          <button class="icon ghost tiny" title="Delete from the library (its copies stay as groups)" onClick={async () => {
            if (await confirmBox(`Delete the symbol ${sym.name}?`, 'Its copies on the pages stay, as ordinary groups.', 'Delete', true)) C.deleteSymbol(sym.id);
          }}>✕</button>
        </div>
      ))}
      {others.length > 0 && (
        <div class="dz-row2">
          <span>Copy from</span>
          <Select value="" options={[['', 'another design…'], ...others.map((x) => [x.id, `${x.name} (${x.symbols!.length})`] as [string, string])]} onChange={(v) => {
            const o = others.find((x) => x.id === v);
            if (o) C.copySymbolsFrom(o);
          }} />
        </div>
      )}
    </div>
  );
}
