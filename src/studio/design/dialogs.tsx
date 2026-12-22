// The Design workspace's dialogs: new document, page setup, fill and outline pen, export, print, print merge,
// step and repeat, find and replace, barcodes, tables, insert character, edit text, convert to bitmap, trace,
// options, go to page, full-screen preview, the Indian-language typing helper, and the keyboard shortcuts.

import { useEffect, useRef, useState } from 'preact/hooks';
import { signal } from '@preact/signals';
import type { DFill, DOutline, DText, DObj, Unit } from '../../shared/design';
import { PAGE_SIZES, toPt, newDesign, findObj, makeObj, parasOf, plainText, fromPt } from '../../shared/design';
import { Modal, Field, Num, Select, Text, Check, toast, errorToast } from '../../ui/kit';
import { doc, assetsOf } from '../state';
import { design, page, pageId, sel, change, changeSelected, selected, fonts, fontsReady, familyNames, env } from './state';
import { FillEditor, OutlineEditor, UnitNum } from './widgets';
import * as C from './commands';
import * as T from '../../design/textops';
import { exportDesign, printDesign, convertToBitmap, traceSelected, mergeData, rasterPage, type ExportOpts } from './io';
import { addObject } from './tools';
import { textEdit, typeText } from './textedit';
import { addDesign } from './workspace';
import { fromRoman, scriptOf, SCRIPTS, type Script } from '../../shared/translit';
import { importFiles } from '../media-import';
import { TOOL_INFO } from './icons';

export type DialogSpec = { kind: string; [k: string]: any };
export const dialog = signal<DialogSpec | null>(null);
export const openDialog = (d: DialogSpec) => (dialog.value = d);
const close = () => (dialog.value = null);

export function DialogHost() {
  const d = dialog.value;
  if (!d) return null;
  switch (d.kind) {
    case 'new': return <NewDialog />;
    case 'pagesetup': return <PageSetupDialog />;
    case 'fill': return <FillDialog />;
    case 'outline': return <OutlineDialog />;
    case 'export': return <ExportDialog />;
    case 'print': return <PrintDialog />;
    case 'merge': return <MergeDialog />;
    case 'steprepeat': return <StepRepeatDialog />;
    case 'find': return <FindDialog />;
    case 'barcode': return <BarcodeDialog />;
    case 'table': return <TableDialog />;
    case 'glyphs': return <GlyphsDialog />;
    case 'edittext': return <EditTextDialog />;
    case 'tobitmap': return <BitmapDialog />;
    case 'trace': return <TraceDialog />;
    case 'options': return <OptionsDialog tab={d.tab} />;
    case 'goto': return <GotoDialog />;
    case 'preview': return <PreviewDialog />;
    case 'translit': return <TranslitDialog />;
    case 'keys': return <KeysDialog />;
  }
  return null;
}

// ---------------------------------------------------------------- documents and pages

function NewDialog() {
  const [name, setName] = useState('Design');
  const [size, setSize] = useState('A4');
  const [land, setLand] = useState(false);
  const [unit, setUnit] = useState<Unit>('mm');
  const [w, setW] = useState(210), [h, setH] = useState(297);
  const [pages, setPages] = useState(1);
  const [bleed, setBleed] = useState(3);
  const preset = PAGE_SIZES.find((s) => s.name === size);
  const make = () => {
    const s = preset ?? { name: 'Custom', w, h, unit };
    const d = newDesign(name || 'Design', s, land);
    d.unit = preset ? (preset.unit === 'px' ? 'px' : unit) : unit;
    d.bleed = toPt(bleed, 'mm');
    for (let i = 1; i < pages; i++) d.pages.push({ ...structuredClone(d.pages[0]), id: `${d.pages[0].id}-${i}`, name: `Page ${i + 1}`, layers: d.pages[0].layers.map((l) => ({ ...l, id: `${l.id}-${i}`, objects: [] })) });
    addDesign(d);
    close();
  };
  return (
    <Modal title="New design" onClose={close} actions={<><button onClick={close}>Cancel</button><button class="primary" onClick={make}>Create</button></>}>
      <Field label="Name"><Text value={name} onChange={setName} live /></Field>
      <Field label="Page size"><Select value={size} options={[...PAGE_SIZES.map((s) => [s.name, s.name] as [string, string]), ['custom', 'Custom size']]} onChange={setSize} /></Field>
      {size === 'custom' && (
        <div class="grid2">
          <Field label={`Width (${unit})`}><Num value={w} min={1} onChange={setW} /></Field>
          <Field label={`Height (${unit})`}><Num value={h} min={1} onChange={setH} /></Field>
        </div>
      )}
      <div class="grid2">
        <Field label="Orientation"><Select value={land ? 'l' : 'p'} options={[['p', 'Portrait'], ['l', 'Landscape']]} onChange={(v) => setLand(v === 'l')} /></Field>
        <Field label="Units"><Select value={unit} options={[['mm', 'Millimetres'], ['cm', 'Centimetres'], ['in', 'Inches'], ['pt', 'Points'], ['px', 'Pixels']]} onChange={setUnit} /></Field>
      </div>
      <div class="grid2">
        <Field label="Pages"><Num value={pages} min={1} max={500} step={1} onChange={(v) => setPages(Math.round(v))} /></Field>
        <Field label="Bleed (mm)" hint="Colour and pictures that run off the edge go this far past it, to be trimmed away"><Num value={bleed} min={0} max={50} onChange={setBleed} /></Field>
      </div>
    </Modal>
  );
}

function PageSetupDialog() {
  const d = design.value!, p = page.value!;
  const [all, setAll] = useState(false);
  const setSize = (w: number, h: number) => change((dd, pp) => {
    for (const x of all ? dd.pages : [pp]) {
      x.w = w;
      x.h = h;
    }
  });
  return (
    <Modal title="Page setup" onClose={close} actions={<button class="primary" onClick={close}>Done</button>}>
      <Field label="Size"><Select value="" options={[['', 'Choose a size…'], ...PAGE_SIZES.map((s) => [s.name, s.name] as [string, string])]} onChange={(v) => { const s = PAGE_SIZES.find((x) => x.name === v); if (s) { const a = toPt(s.w, s.unit), b = toPt(s.h, s.unit); setSize(p.w > p.h ? Math.max(a, b) : a, p.w > p.h ? Math.min(a, b) : b); } }} /></Field>
      <div class="row" style={{ gap: '8px' }}>
        <UnitNum pt={p.w} min={10} onChange={(v) => setSize(v, p.h)} /> × <UnitNum pt={p.h} min={10} onChange={(v) => setSize(p.w, v)} />
        <button class="small" onClick={() => setSize(p.h, p.w)}>Turn</button>
      </div>
      <Check label="All pages" value={all} onChange={setAll} />
      <Field label="Bleed"><UnitNum pt={d.bleed} min={0} onChange={(v) => change((dd) => void (dd.bleed = Math.max(0, v)))} /></Field>
      <Field label="Units"><Select value={d.unit} options={[['mm', 'Millimetres'], ['cm', 'Centimetres'], ['in', 'Inches'], ['pt', 'Points'], ['pc', 'Picas'], ['px', 'Pixels']]} onChange={(v) => change((dd) => void (dd.unit = v))} /></Field>
      <Field label="Printer's marks"><Check label="Crop and registration marks, colour bar and page information" value={d.print?.marks !== false} onChange={(v) => change((dd) => void (dd.print = { ...(dd.print ?? { registration: true, colorBars: false, pageInfo: true }), marks: v }))} /></Field>
    </Modal>
  );
}

function GotoDialog() {
  const d = design.value!;
  const [n, setN] = useState(1);
  return (
    <Modal title="Go to page" onClose={close} actions={<><button onClick={close}>Cancel</button><button class="primary" onClick={() => { const p = d.pages[n - 1]; if (p) { pageId.value = p.id; sel.value = []; } close(); }}>Go</button></>}>
      <Field label={`Page (1–${d.pages.length})`}><Num value={n} min={1} max={d.pages.length} step={1} onChange={(v) => setN(Math.round(v))} /></Field>
    </Modal>
  );
}

// ---------------------------------------------------------------- fill and outline

function FillDialog() {
  const o = selected.value[0];
  const [f, setF] = useState<DFill>(structuredClone(o?.fill ?? { kind: dialog.value?.fountain ? 'fountain' : 'solid', color: { rgb: '#000000' } } as DFill));
  if (!o) return <Modal title="Fill" onClose={close}><p>Select an object first.</p></Modal>;
  return (
    <Modal title="Fill" wide onClose={close} actions={<><button onClick={close}>Cancel</button><button class="primary" onClick={() => { C.setFill(f); close(); }}>OK</button></>}>
      <FillEditor value={f} onChange={setF} />
    </Modal>
  );
}

function OutlineDialog() {
  const o = selected.value[0];
  const [ol, setOl] = useState<DOutline | null>(structuredClone(o?.outline ?? null));
  if (!o) return <Modal title="Outline pen" onClose={close}><p>Select an object first.</p></Modal>;
  return (
    <Modal title="Outline pen" onClose={close} actions={<><button onClick={close}>Cancel</button><button class="primary" onClick={() => { C.setOutline(ol); close(); }}>OK</button></>}>
      <OutlineEditor value={ol} onChange={setOl} />
    </Modal>
  );
}

// ---------------------------------------------------------------- export and print

const SAVED: { exp?: ExportOpts } = {};

function ExportDialog() {
  const d = design.value!;
  const [o, setO] = useState<ExportOpts>(SAVED.exp ?? { format: 'pdf', pages: 'all', dpi: 300, bleed: true, marks: d.print?.marks !== false, cmyk: true, transparent: false, quality: 0.92, merge: false, nup: null, booklet: false, sheet: 'A4' });
  const [busy, setBusy] = useState('');
  const set = (patch: Partial<ExportOpts>) => setO({ ...o, ...patch });
  const go = async () => {
    SAVED.exp = o;
    setBusy('Starting…');
    try {
      await exportDesign(o, setBusy);
      close();
    } catch (e) {
      errorToast(e);
    } finally {
      setBusy('');
    }
  };
  return (
    <Modal title="Export" onClose={close} actions={<><button onClick={close}>Cancel</button><button class="primary" disabled={!!busy} onClick={go}>{busy || 'Export'}</button></>}>
      <Field label="Format"><Select value={o.format} options={[['pdf', 'PDF (print, vector)'], ['svg', 'SVG (vector)'], ['png', 'PNG picture'], ['jpeg', 'JPEG picture'], ['design', 'Design file (to open in Studio)']]} onChange={(v) => set({ format: v })} /></Field>
      {o.format !== 'design' && (
        <>
          <Field label="Pages"><Select value={['all', 'current'].includes(o.pages) ? o.pages : 'range'} options={[['all', `All (${d.pages.length})`], ['current', 'This page'], ['range', 'Pages…']]} onChange={(v) => set({ pages: v === 'range' ? '1' : v })} /></Field>
          {!['all', 'current'].includes(o.pages) && <Field label="Which (e.g. 1-3, 5)"><Text value={o.pages} onChange={(v) => set({ pages: v || '1' })} /></Field>}
          <Field label={o.format === 'pdf' || o.format === 'svg' ? 'Resolution of picture parts (dpi)' : 'Resolution (dpi)'}><Select value={String(o.dpi)} options={[['72', '72'], ['96', '96 (screens)'], ['150', '150'], ['200', '200'], ['300', '300 (print)'], ['600', '600']]} onChange={(v) => set({ dpi: Number(v) })} /></Field>
          {d.merge?.asset && <Check label="Print merge: one copy for each row of the data" value={o.merge} onChange={(v) => set({ merge: v })} />}
        </>
      )}
      {o.format === 'pdf' && (
        <>
          <Check label="Colours as CMYK and spot inks (for print)" value={o.cmyk} onChange={(v) => set({ cmyk: v })} />
          <Check label="Bleed" value={o.bleed} onChange={(v) => set({ bleed: v })} />
          <Check label="Printer's marks (crop, registration, colour bar, page information)" value={o.marks} onChange={(v) => set({ marks: v })} />
          <Field label="Imposition"><Select value={o.booklet ? 'booklet' : o.nup ? `${o.nup[0]}x${o.nup[1]}` : 'none'} options={[['none', 'One page per sheet'], ['2x1', '2 up'], ['2x2', '4 up'], ['2x4', '8 up'], ['3x3', '9 up'], ['booklet', 'Booklet (saddle stitch)']]} onChange={(v) => set(v === 'booklet' ? { booklet: true, nup: null } : v === 'none' ? { booklet: false, nup: null } : { booklet: false, nup: v.split('x').map(Number) as [number, number] })} /></Field>
          {(o.booklet || o.nup) && <Field label="Sheet"><Select value={o.sheet ?? 'A4'} options={[['', 'Fit the pages'], ...PAGE_SIZES.map((s) => [s.name, s.name] as [string, string])]} onChange={(v) => set({ sheet: v })} /></Field>}
        </>
      )}
      {o.format === 'png' && <Check label="Transparent background" value={o.transparent} onChange={(v) => set({ transparent: v })} />}
      {o.format === 'svg' && <Check label="No page background" value={o.transparent} onChange={(v) => set({ transparent: v })} />}
      {(o.format === 'png' || o.format === 'jpeg') && <Check label="Bleed" value={o.bleed} onChange={(v) => set({ bleed: v })} />}
      {o.format === 'jpeg' && <Field label="Quality %"><Num value={Math.round(o.quality * 100)} min={10} max={100} onChange={(v) => set({ quality: v / 100 })} /></Field>}
      <p class="small muted">Text is turned into outlines, so the file looks the same everywhere without the fonts.</p>
    </Modal>
  );
}

function PrintDialog() {
  const d = design.value!;
  const [o, setO] = useState({ pages: 'all', dpi: 200, copies: 1, merge: false, nup: [1, 1] as [number, number], sheet: 'A4', marks: false, fit: true });
  const [busy, setBusy] = useState(false);
  return (
    <Modal title="Print" onClose={close} actions={<><button onClick={close}>Cancel</button><button class="primary" disabled={busy} onClick={async () => { setBusy(true); try { await printDesign(o); close(); } catch (e) { errorToast(e); } finally { setBusy(false); } }}>{busy ? 'Preparing…' : 'Print…'}</button></>}>
      <Field label="Pages"><Select value={o.pages} options={[['all', `All (${d.pages.length})`], ['current', 'This page']]} onChange={(v) => setO({ ...o, pages: v })} /></Field>
      <div class="grid2">
        <Field label="Copies"><Num value={o.copies} min={1} max={500} step={1} onChange={(v) => setO({ ...o, copies: Math.round(v) })} /></Field>
        <Field label="Quality (dpi)"><Select value={String(o.dpi)} options={[['150', '150 (draft)'], ['200', '200'], ['300', '300 (best)']]} onChange={(v) => setO({ ...o, dpi: Number(v) })} /></Field>
      </div>
      <div class="grid2">
        <Field label="Pages per sheet"><Select value={`${o.nup[0]}x${o.nup[1]}`} options={[['1x1', '1'], ['2x1', '2'], ['2x2', '4'], ['2x4', '8'], ['3x3', '9']]} onChange={(v) => setO({ ...o, nup: v.split('x').map(Number) as [number, number] })} /></Field>
        <Field label="Sheet"><Select value={o.sheet} options={PAGE_SIZES.map((s) => [s.name, s.name] as [string, string])} onChange={(v) => setO({ ...o, sheet: v })} /></Field>
      </div>
      <Check label="Shrink to fit the sheet" value={o.fit} onChange={(v) => setO({ ...o, fit: v })} />
      {d.merge?.asset && <Check label="Print merge: one copy for each row of the data" value={o.merge} onChange={(v) => setO({ ...o, merge: v })} />}
      <p class="small muted">For a print shop, export a PDF with bleed and marks instead.</p>
    </Modal>
  );
}

function MergeDialog() {
  const d = design.value!;
  const [rows, setRows] = useState<Record<string, string>[] | null>(null);
  const [i, setI] = useState(0);
  const csvs = assetsOf().filter((a) => /\.(csv|tsv|txt)$/i.test(a.name) || a.kind === 'data');
  useEffect(() => {
    if (d.merge?.asset) void mergeData(d).then(setRows).catch(errorToast);
    else setRows(null);
  }, [d.merge?.asset, d.merge?.header]);
  const fields = rows?.[0] ? Object.keys(rows[0]) : [];
  const insert = (f: string) => {
    if (textEdit.value) typeText(`{{${f}}}`);
    else toast('Click into a text with the Text tool, then press a field to put it there', 'info');
  };
  const addCsv = () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.csv,.tsv,.txt';
    input.onchange = async () => {
      const f = input.files?.[0];
      if (!f) return;
      const [a] = await importFiles([f]);
      if (a) change((dd) => void (dd.merge = { asset: a.id, header: true }));
    };
    input.click();
  };
  return (
    <Modal title="Print merge" wide onClose={close} actions={<button class="primary" onClick={close}>Done</button>}>
      <p class="small muted">Each row of a spreadsheet (saved as CSV) makes one copy of the design: texts with {'{{column}}'} take that row's value, objects named by a field take its text or picture (a file name).</p>
      <div class="row" style={{ gap: '8px' }}>
        <Select value={d.merge?.asset ?? ''} options={[['', '— no data —'], ...csvs.map((a) => [a.id, a.name] as [string, string])]} onChange={(v) => change((dd) => void (dd.merge = v ? { asset: v, header: dd.merge?.header ?? true } : null))} />
        <button onClick={addCsv}>Add a CSV file…</button>
        <Check label="First row names the columns" value={d.merge?.header !== false} onChange={(v) => change((dd) => dd.merge && void (dd.merge.header = v))} />
      </div>
      {rows && (
        <>
          <p><b>{rows.length}</b> rows. Fields (click to insert at the text cursor):</p>
          <div class="row" style={{ gap: '4px', flexWrap: 'wrap' }}>{fields.map((f) => <button key={f} class="small" onClick={() => insert(f)}>{`{{${f}}}`}</button>)}</div>
          <div class="row" style={{ gap: '6px', marginTop: '8px' }}>
            <span>Preview row</span><Num value={i + 1} min={1} max={rows.length} step={1} onChange={(v) => setI(Math.max(0, Math.min(rows.length - 1, Math.round(v) - 1)))} />
          </div>
          <MergePreview record={rows[i] ?? null} />
        </>
      )}
    </Modal>
  );
}

function MergePreview(p: { record: Record<string, string> | null }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const d = design.value, pg = page.value;
    if (!d || !pg || !ref.current || !fontsReady.value) return;
    const c = rasterPage(d, pg, Math.min(96, (480 / Math.max(pg.w, pg.h)) * 72), false, p.record);
    c.style.maxWidth = '100%';
    ref.current.replaceChildren(c);
  }, [p.record, design.value, page.value]);
  return <div ref={ref} class="dz-mergeprev" />;
}

// ---------------------------------------------------------------- object helpers

function StepRepeatDialog() {
  const [n, setN] = useState(4);
  const [dx, setDx] = useState(toPt(20, 'mm')), [dy, setDy] = useState(0);
  return (
    <Modal title="Step and repeat" onClose={close} actions={<><button onClick={close}>Cancel</button><button class="primary" onClick={() => { C.stepRepeat(n, dx, dy); close(); }}>Apply</button></>}>
      <Field label="Copies"><Num value={n} min={1} max={500} step={1} onChange={(v) => setN(Math.round(v))} /></Field>
      <div class="grid2">
        <Field label="Across, each step"><UnitNum pt={dx} onChange={setDx} /></Field>
        <Field label="Down, each step"><UnitNum pt={dy} onChange={setDy} /></Field>
      </div>
    </Modal>
  );
}

function FindDialog() {
  const [q, setQ] = useState('');
  const [by, setBy] = useState('');
  const [cs, setCs] = useState(false);
  const p = page.value!;
  const texts = p.layers.flatMap((l) => l.objects).filter((o): o is DText => o.type === 'text');
  const hits = q ? texts.filter((t) => T.find(t.paras, q, cs).length) : [];
  return (
    <Modal title="Find and replace" onClose={close} actions={<button class="primary" onClick={close}>Done</button>}>
      <Field label="Find"><Text value={q} onChange={setQ} live /></Field>
      <Field label="Replace with"><Text value={by} onChange={setBy} live /></Field>
      <Check label="Match capitals" value={cs} onChange={setCs} />
      <p class="small muted">{q ? `${hits.length} text object(s) on this page contain it.` : ''}</p>
      <div class="row" style={{ gap: '6px' }}>
        <button disabled={!hits.length} onClick={() => (sel.value = hits.map((h) => h.id))}>Select them</button>
        <button disabled={!q} onClick={() => {
          let n = 0;
          change((d) => {
            for (const pg of d.pages) for (const l of pg.layers) for (const o of l.objects) if (o.type === 'text') n += T.replaceAll(o.paras, q, by, cs);
          });
          toast(`Replaced ${n}`, 'ok');
        }}>Replace all (every page)</button>
      </div>
    </Modal>
  );
}

function BarcodeDialog() {
  const [format, setFormat] = useState<'qr' | 'code128' | 'ean13'>('qr');
  const [value, setValue] = useState('https://example.org');
  const [ecc, setEcc] = useState<'L' | 'M' | 'Q' | 'H'>('M');
  const [text, setTextOn] = useState(true);
  const make = () => {
    const p = page.value!;
    const s = format === 'qr' ? toPt(30, 'mm') : toPt(50, 'mm');
    const o = makeObj('barcode', (p.w - s) / 2, (p.h - s) / 2, s, format === 'qr' ? s : s * 0.5) as Extract<DObj, { type: 'barcode' }>;
    Object.assign(o, { format, value, ecc, text: format !== 'qr' && text });
    addObject(o);
    close();
  };
  const err = format === 'ean13' && !/^\d{12,13}$/.test(value) ? 'EAN-13 takes 12 digits (the 13th is worked out)' : format === 'code128' && /[^\x00-\x7f]/.test(value) ? 'Code 128 takes plain ASCII characters' : '';
  return (
    <Modal title="Insert barcode" onClose={close} actions={<><button onClick={close}>Cancel</button><button class="primary" disabled={!value || !!err} onClick={make}>Insert</button></>}>
      <Field label="Kind"><Select value={format} options={[['qr', 'QR code'], ['code128', 'Code 128'], ['ean13', 'EAN-13 (retail)']]} onChange={setFormat} /></Field>
      <Field label="Value" hint={err}><Text value={value} onChange={setValue} live /></Field>
      {format === 'qr' && <Field label="Error correction"><Select value={ecc} options={[['L', 'Low (7%)'], ['M', 'Medium (15%)'], ['Q', 'Quartile (25%)'], ['H', 'High (30%) — survives a logo in the middle']]} onChange={setEcc} /></Field>}
      {format !== 'qr' && <Check label="Show the digits under the bars" value={text} onChange={setTextOn} />}
    </Modal>
  );
}

function TableDialog() {
  const [rows, setRows] = useState(4), [cols, setCols] = useState(3);
  const [w, setW] = useState(toPt(120, 'mm')), [h, setH] = useState(toPt(60, 'mm'));
  const make = () => {
    const p = page.value!;
    const t = makeObj('table', (p.w - w) / 2, (p.h - h) / 2, w, h) as Extract<DObj, { type: 'table' }>;
    C.tableResize(t, rows, cols);
    C.tableEven(t);
    t.cols = t.cols.map(() => w / cols);
    t.rows = t.rows.map(() => h / rows);
    t.cells = Array.from({ length: rows }, (_, r) => Array.from({ length: cols }, (_, c) => ({ paras: parasOf(r === 0 ? `Heading ${c + 1}` : '', { size: 10, weight: r === 0 ? 700 : 400 }) })));
    addObject(t);
    close();
  };
  return (
    <Modal title="New table" onClose={close} actions={<><button onClick={close}>Cancel</button><button class="primary" onClick={make}>Create</button></>}>
      <div class="grid2">
        <Field label="Rows"><Num value={rows} min={1} max={60} step={1} onChange={(v) => setRows(Math.round(v))} /></Field>
        <Field label="Columns"><Num value={cols} min={1} max={30} step={1} onChange={(v) => setCols(Math.round(v))} /></Field>
        <Field label="Width"><UnitNum pt={w} min={10} onChange={setW} /></Field>
        <Field label="Height"><UnitNum pt={h} min={10} onChange={setH} /></Field>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- text

function GlyphsDialog() {
  const families = fontsReady.value ? familyNames() : ['Noto Sans'];
  const [fam, setFam] = useState(families[0] ?? 'Noto Sans');
  const [block, setBlock] = useState('latin');
  const BLOCKS: Record<string, [number, number, string]> = {
    latin: [0x20, 0x24f, 'Latin'], punct: [0x2000, 0x206f, 'Punctuation'], symbols: [0x2100, 0x21ff, 'Letter-like and arrows'], math: [0x2200, 0x22ff, 'Mathematics'], shapes: [0x25a0, 0x25ff, 'Shapes'], greek: [0x370, 0x3ff, 'Greek'],
    deva: [0x900, 0x97f, 'Devanagari'], beng: [0x980, 0x9ff, 'Bengali'], taml: [0xb80, 0xbff, 'Tamil'], telu: [0xc00, 0xc7f, 'Telugu'], knda: [0xc80, 0xcff, 'Kannada'], currency: [0x20a0, 0x20cf, 'Currency'],
  };
  const files = fonts.families.get(fam) ?? [];
  const [a, b] = BLOCKS[block];
  const chars: number[] = [];
  // Only the characters the family has (any of its files).
  for (let cp = a; cp <= b; cp++) if (!files.length || files.some((f) => f.coverage.has(cp))) chars.push(cp);
  const put = (ch: string) => {
    if (textEdit.value) typeText(ch);
    else {
      const p = page.value!;
      const t = makeObj('text', p.w / 2, p.h / 2) as DText;
      t.paras = parasOf(ch, { size: 48, font: fam });
      addObject(t);
    }
  };
  return (
    <Modal title="Insert character" wide onClose={close} actions={<button class="primary" onClick={close}>Done</button>}>
      <div class="row" style={{ gap: '8px' }}>
        <Select value={fam} options={families.map((f) => [f, f] as [string, string])} onChange={setFam} />
        <Select value={block} options={Object.entries(BLOCKS).map(([k, v]) => [k, v[2]] as [string, string])} onChange={setBlock} />
      </div>
      <div class="dz-glyphs">
        {chars.map((cp) => <button key={cp} title={`U+${cp.toString(16).toUpperCase().padStart(4, '0')}`} style={{ fontFamily: fam === 'JetBrains Mono' ? 'JetBrains Mono' : 'Noto Sans' }} onClick={() => put(String.fromCodePoint(cp))}>{String.fromCodePoint(cp)}</button>)}
      </div>
      <p class="small muted">{textEdit.value ? 'Characters go in at the text cursor.' : 'With no text being edited, a character becomes a new text.'}</p>
    </Modal>
  );
}

function EditTextDialog() {
  const o = selected.value.find((x) => x.type === 'text') as DText | undefined;
  const [s, setS] = useState(o ? plainText(o.paras) : '');
  if (!o) return <Modal title="Edit text" onClose={close}><p>Select a text first.</p></Modal>;
  const apply = () => {
    change((_d, p) => {
      const f = findObj(p, o.id);
      if (f?.obj.type !== 'text') return;
      const t = f.obj;
      const look = t.paras[0]?.runs[0];
      const para = t.paras[0];
      t.paras = s.split('\n').map((line, i) => ({ ...(t.paras[i] ?? { style: para?.style, props: para?.props }), runs: [{ text: line, ...(look?.char ? { char: look.char } : {}), ...(look?.props ? { props: structuredClone(look.props) } : {}) }] }));
    });
    close();
  };
  return (
    <Modal title="Edit text" wide onClose={close} actions={<><button onClick={close}>Cancel</button><button class="primary" onClick={apply}>OK</button></>}>
      <textarea class="dz-edittext" value={s} onInput={(e) => setS(e.currentTarget.value)} rows={12} />
      <p class="small muted">Edits here keep the look of the first word; format parts of the text on the drawing with the Text tool.</p>
    </Modal>
  );
}

function TranslitDialog() {
  const [script, setScript] = useState<Script>((scriptOf(doc.value?.languages?.[1] ?? 'hi') ?? 'deva') as Script);
  const [src, setSrc] = useState('namaste');
  const out = fromRoman(src, script);
  return (
    <Modal title="Indian-language typing helper" onClose={close} actions={<><button onClick={close}>Close</button><button class="primary" onClick={() => { if (textEdit.value) typeText(out); else { const p = page.value!; const t = makeObj('text', p.w / 2, p.h / 2) as DText; t.paras = parasOf(out, { size: 36 }); addObject(t); } close(); }}>{textEdit.value ? 'Type it in' : 'Add as text'}</button></>}>
      <Field label="Script"><Select value={script} options={Object.entries(SCRIPTS).map(([k, v]) => [k, v.name] as [string, string])} onChange={(v) => setScript(v as Script)} /></Field>
      <Field label="Spell it in Roman letters (ITRANS, IAST or casual)"><Text value={src} onChange={setSrc} live /></Field>
      <div class="dz-translit-out">{out}</div>
    </Modal>
  );
}

// ---------------------------------------------------------------- bitmaps

function BitmapDialog() {
  const [dpi, setDpi] = useState(300);
  const [tr, setTr] = useState(true);
  return (
    <Modal title="Convert to bitmap" onClose={close} actions={<><button onClick={close}>Cancel</button><button class="primary" onClick={() => void convertToBitmap(dpi, tr).then(close).catch(errorToast)}>Convert</button></>}>
      <Field label="Resolution (dpi)"><Select value={String(dpi)} options={[['72', '72'], ['150', '150'], ['300', '300'], ['600', '600']]} onChange={(v) => setDpi(Number(v))} /></Field>
      <Check label="Transparent background" value={tr} onChange={setTr} />
    </Modal>
  );
}

function TraceDialog() {
  const [preset, setPreset] = useState('logo');
  const P: Record<string, { colors: number; detail: number; smooth: number; label: string }> = {
    lineart: { colors: 2, detail: 1.2, smooth: 0.7, label: 'Line art (black on white)' },
    logo: { colors: 6, detail: 1.5, smooth: 0.8, label: 'Logo (few flat colours)' },
    clipart: { colors: 10, detail: 1.2, smooth: 0.7, label: 'Clip art' },
    detailed: { colors: 24, detail: 0.9, smooth: 0.5, label: 'Detailed picture' },
  };
  const [o, setO] = useState({ ...P.logo, dropBackground: true, keepImage: false, threshold: 128 });
  const [busy, setBusy] = useState(false);
  return (
    <Modal title="Trace bitmap" onClose={close} actions={<><button onClick={close}>Cancel</button><button class="primary" disabled={busy} onClick={async () => {
      setBusy(true);
      try {
        const n = await traceSelected({ colors: o.colors, detail: o.detail, smooth: o.smooth, dropBackground: o.dropBackground, keepImage: o.keepImage, ...(o.colors <= 2 ? { threshold: o.threshold } : {}) });
        toast(`Traced into ${n} shapes`, 'ok');
        close();
      } catch (e) {
        errorToast(e);
      } finally {
        setBusy(false);
      }
    }}>{busy ? 'Tracing…' : 'Trace'}</button></>}>
      <Field label="Kind of picture"><Select value={preset} options={Object.entries(P).map(([k, v]) => [k, v.label] as [string, string])} onChange={(v) => { setPreset(v); setO({ ...o, ...P[v] }); }} /></Field>
      <div class="grid2">
        <Field label="Colours"><Num value={o.colors} min={2} max={64} step={1} onChange={(v) => setO({ ...o, colors: Math.round(v) })} /></Field>
        {o.colors <= 2 ? <Field label="Threshold"><Num value={o.threshold} min={1} max={254} step={1} onChange={(v) => setO({ ...o, threshold: Math.round(v) })} /></Field> : <span />}
        <Field label="Detail (lower: more nodes)"><Num value={o.detail} min={0.3} max={8} step={0.1} onChange={(v) => setO({ ...o, detail: v })} /></Field>
        <Field label="Smoothing (0–1)"><Num value={o.smooth} min={0} max={1} step={0.05} onChange={(v) => setO({ ...o, smooth: v })} /></Field>
      </div>
      <Check label="Leave out the background" value={o.dropBackground} onChange={(v) => setO({ ...o, dropBackground: v })} />
      <Check label="Keep the picture under the tracing" value={o.keepImage} onChange={(v) => setO({ ...o, keepImage: v })} />
    </Modal>
  );
}

// ---------------------------------------------------------------- options and help

function OptionsDialog(p: { tab?: string }) {
  const d = design.value!;
  const [tab, setTab] = useState(p.tab ?? 'grid');
  return (
    <Modal title="Options" onClose={close} actions={<button class="primary" onClick={close}>Done</button>}>
      <div class="dz-seg">{([['grid', 'Grid'], ['guides', 'Guidelines'], ['doc', 'Document']] as const).map(([k, l]) => <button key={k} class={`small ${tab === k ? 'on' : ''}`} onClick={() => setTab(k)}>{l}</button>)}</div>
      {tab === 'grid' && (
        <>
          <div class="grid2">
            <Field label="Grid across"><UnitNum pt={d.grid.x} min={0.5} onChange={(v) => change((dd) => void (dd.grid.x = Math.max(0.5, v)))} /></Field>
            <Field label="Grid down"><UnitNum pt={d.grid.y} min={0.5} onChange={(v) => change((dd) => void (dd.grid.y = Math.max(0.5, v)))} /></Field>
          </div>
          <Check label="Show the grid" value={d.grid.show} onChange={(v) => change((dd) => void (dd.grid.show = v))} />
          <Check label="Snap to the grid" value={d.grid.snap} onChange={(v) => change((dd) => void (dd.grid.snap = v))} />
          <div class="grid2">
            <Field label="Baseline grid step (pt)"><Num value={d.grid.baseline} min={1} onChange={(v) => change((dd) => void (dd.grid.baseline = v))} /></Field>
            <Field label="Starts at"><UnitNum pt={d.grid.baselineStart} min={0} onChange={(v) => change((dd) => void (dd.grid.baselineStart = v))} /></Field>
          </div>
          <Check label="Show the baseline grid" value={d.grid.showBaseline} onChange={(v) => change((dd) => void (dd.grid.showBaseline = v))} />
        </>
      )}
      {tab === 'guides' && <GuidesEditor />}
      {tab === 'doc' && (
        <>
          <Field label="Name"><Text value={d.name} onChange={(v) => change((dd) => void (dd.name = v || dd.name))} /></Field>
          <Field label="Units"><Select value={d.unit} options={[['mm', 'Millimetres'], ['cm', 'Centimetres'], ['in', 'Inches'], ['pt', 'Points'], ['pc', 'Picas'], ['px', 'Pixels']]} onChange={(v) => change((dd) => void (dd.unit = v))} /></Field>
          <Field label="Bleed"><UnitNum pt={d.bleed} min={0} onChange={(v) => change((dd) => void (dd.bleed = Math.max(0, v)))} /></Field>
        </>
      )}
    </Modal>
  );
}

function GuidesEditor() {
  const p = page.value!;
  const list = p.guides ?? [];
  const [axis, setAxis] = useState<'x' | 'y'>('x');
  const [at, setAt] = useState(toPt(20, 'mm'));
  return (
    <div>
      {list.map((g, i) => (
        <div key={i} class="row" style={{ gap: '6px' }}>
          <span>{g.axis === 'x' ? 'Vertical at' : 'Horizontal at'}</span>
          <UnitNum pt={g.at} onChange={(v) => change((_d, pp) => void ((pp.guides ??= [])[i] = { ...g, at: v }))} />
          <label class="small"><input type="checkbox" checked={!!g.locked} onChange={(e) => change((_d, pp) => void ((pp.guides ??= [])[i] = { ...g, locked: e.currentTarget.checked }))} /> locked</label>
          <button class="icon ghost" onClick={() => change((_d, pp) => void (pp.guides = (pp.guides ?? []).filter((_, j) => j !== i)))}>✕</button>
        </div>
      ))}
      <div class="row" style={{ gap: '6px', marginTop: '8px' }}>
        <Select value={axis} options={[['x', 'Vertical'], ['y', 'Horizontal']]} onChange={setAxis} />
        <UnitNum pt={at} onChange={setAt} />
        <button class="small" onClick={() => change((_d, pp) => void (pp.guides ??= []).push({ axis, at }))}>Add</button>
        <button class="small" title="Margins of 15 mm on every side" onClick={() => change((_d, pp) => void (pp.guides = [...(pp.guides ?? []), { axis: 'x', at: toPt(15, 'mm') }, { axis: 'x', at: pp.w - toPt(15, 'mm') }, { axis: 'y', at: toPt(15, 'mm') }, { axis: 'y', at: pp.h - toPt(15, 'mm') }]))}>Margin guides</button>
      </div>
      <p class="small muted">Drag guides out of the rulers; drag one back onto a ruler to remove it.</p>
    </div>
  );
}

function PreviewDialog() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const d = design.value, p = page.value;
    if (!d || !p || !ref.current) return;
    const s = Math.min(window.innerWidth / p.w, window.innerHeight / p.h) * 0.95;
    const c = rasterPage(d, p, s * 72 * (window.devicePixelRatio || 1), false, null);
    c.style.width = `${p.w * s}px`;
    c.style.height = `${p.h * s}px`;
    ref.current.replaceChildren(c);
    const k = (e: KeyboardEvent) => {
      e.stopPropagation();
      close();
    };
    window.addEventListener('keydown', k, true);
    return () => window.removeEventListener('keydown', k, true);
  }, []);
  return <div class="dz-preview-full" ref={ref} onClick={close} title="Click or press a key to go back" />;
}

function KeysDialog() {
  const rows: [string, string][] = [
    ...Object.values(TOOL_INFO).filter((t) => t.key).map((t) => [t.key!, t.label] as [string, string]),
    ['Space', 'Pick tool and back'], ['Ctrl+G / Ctrl+U', 'Group / ungroup'], ['Ctrl+L / Ctrl+K', 'Combine / break apart'], ['Ctrl+Q', 'Convert to curves'], ['Ctrl+Shift+Q', 'Outline to object'],
    ['Ctrl+D', 'Duplicate'], ['+', 'Copy in place'], ['Ctrl+Shift+D', 'Step and repeat'], ['L R T B E C', 'Align left, right, top, bottom, centres across, down'], ['P', 'Centre on the page'],
    ['Shift+PgUp / PgDn', 'To front / to back'], ['Ctrl+PgUp / PgDn', 'Forward / back one'], ['PgUp / PgDn', 'Previous / next page'], ['Arrows', 'Nudge (Shift: ×10, Ctrl: ÷10)'],
    ['F2 / F3', 'Zoom in / out'], ['F4 / Shift+F4', 'Zoom to all objects / the page'], ['Shift+F2', 'Zoom to the selection'], ['F9', 'Full-screen preview'], ['F11 / Shift+F11', 'Fountain / uniform fill'], ['F12', 'Outline pen'],
    ['Ctrl+T', 'Text properties'], ['Ctrl+Shift+T', 'Edit text'], ['Ctrl+F8', 'Artistic ↔ paragraph text'], ['Ctrl+F11', 'Insert character'], ['Alt+F7 … F10', 'Transform: position, rotate, scale, size'],
    ['Ctrl+E / Ctrl+I / Ctrl+P', 'Export / import / print'], ['Ctrl+J', 'Options'], ['Tab', 'Next object'], ['Esc', 'Deselect'],
  ];
  return (
    <Modal title="Keyboard shortcuts" wide onClose={close} actions={<button class="primary" onClick={close}>Close</button>}>
      <table class="dz-keys"><tbody>{rows.map(([k, l]) => <tr key={k + l}><td><kbd>{k}</kbd></td><td>{l}</td></tr>)}</tbody></table>
    </Modal>
  );
}

export { env, changeSelected, fromPt };
