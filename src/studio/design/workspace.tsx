// Design: vector drawing and page layout for print and screens — exhibit panels, labels, posters, signs and
// maps. The window follows the layout illustrators know: menu bar, standard toolbar, a property bar that
// changes with the tool and the selection, the toolbox with flyouts on the left, dockers and the colour palette
// on the right, pages and the status bar at the bottom, and the same keys.

import { useEffect, useRef, useState } from 'preact/hooks';
import { computed } from '@preact/signals';
import type { DObj, DesignDoc } from '../../shared/design';
import { PAGE_SIZES, fromPt, toPt, findObj, rgb } from '../../shared/design';
import { BASIC_SHAPES, decompose } from '../../design/shapes';
import { Empty, Num, Select, toast, errorToast, confirmBox, promptBox } from '../../ui/kit';
import { doc, update, undo, redo, canUndo, canRedo } from '../state';
import {
  design, designId, page, pageId, onMaster, sel, tool, toolOpts, view, viewMode, snap, showRulers, showGuides, docker, status,
  nodeSel, prepareFonts, fontsReady, change, changeSelected, selected, cursorPos, defaults, layer, type Tool,
  clipEdit,
} from './state';
import { DesignCanvas } from './canvas';
import { Dockers, typeName, palette, PALETTES } from './dockers';
import { TOOL_INFO, TOOL_GROUPS, ToolIcon } from './icons';
import { toolImpl, cancelTool, editNodes, rotateMode, overlayRev } from './tools';
import { zoomBy, zoomFit, zoomActual, zoomTo, allObjectsBox, nudgeOf, vt } from './view';
import * as C from './commands';
import { textEdit, stopEditing } from './textedit';
import { UnitNum, swatchCss, colorName } from './widgets';
import { dialog, DialogHost, openDialog } from './dialogs';
import { addNode, deleteNode, breakAt, join, toLine, toCurve, setType, reverse, segment } from '../../design/nodes';
import * as ops from '../../design/paperops';
import { fromSubs, toSubs } from '../../design/nodes';
import { newDesignFromTemplate, TEMPLATES } from './templates';
import { importIntoDesign, putOnScreen } from './io';
import '../../styles/design.css';

// ---------------------------------------------------------------- menus

interface MI { label?: string; key?: string; run?: () => void; on?: boolean; disabled?: boolean; sub?: MI[]; sep?: true }
const SEP: MI = { sep: true };

const hasSel = computed(() => sel.value.length > 0);

function menus(): [string, () => MI[]][] {
  const n = sel.value.length;
  const one = selected.value[0];
  const isText = one?.type === 'text';
  return [
    ['File', () => [
      { label: 'New design…', run: () => openDialog({ kind: 'new' }) },
      { label: 'Duplicate this design', run: duplicateDesign },
      { label: 'Rename this design…', run: renameDesign },
      { label: 'Delete this design…', run: deleteDesign },
      SEP,
      { label: 'Import…', key: 'Ctrl+I', run: () => importIntoDesign().catch(errorToast) },
      { label: 'Export…', key: 'Ctrl+E', run: () => openDialog({ kind: 'export' }) },
      { label: 'Print…', key: 'Ctrl+P', run: () => openDialog({ kind: 'print' }) },
      { label: 'Print merge…', run: () => openDialog({ kind: 'merge' }) },
      SEP,
      { label: 'Put a page on a screen…', run: () => putOnScreen().catch(errorToast) },
      { label: 'Document properties…', run: () => openDialog({ kind: 'pagesetup' }) },
    ]],
    ['Edit', () => [
      { label: 'Undo', key: 'Ctrl+Z', run: undo, disabled: !canUndo.value },
      { label: 'Redo', key: 'Ctrl+Y', run: redo, disabled: !canRedo.value },
      SEP,
      { label: 'Cut', key: 'Ctrl+X', run: C.cut, disabled: !n },
      { label: 'Copy', key: 'Ctrl+C', run: C.copy, disabled: !n },
      { label: 'Paste', key: 'Ctrl+V', run: C.paste },
      { label: 'Delete', key: 'Delete', run: C.remove, disabled: !n },
      SEP,
      { label: 'Duplicate', key: 'Ctrl+D', run: () => C.duplicate(), disabled: !n },
      { label: 'Copy in place', key: '+', run: () => C.duplicate(0, 0), disabled: !n },
      { label: 'Step and repeat…', key: 'Ctrl+Shift+D', run: () => openDialog({ kind: 'steprepeat' }), disabled: !n },
      { label: 'Copy properties from…', run: () => (tool.value = 'attributes') },
      SEP,
      { label: 'Select all', sub: [
        { label: 'Objects', key: 'Ctrl+A', run: selectAll },
        { label: 'Text', run: () => selectWhere((o) => o.type === 'text') },
        { label: 'Guidelines (delete)', run: () => change((d, p) => { p.guides = []; d.guides = []; }) },
        { label: 'Nodes', run: () => { tool.value = 'shape'; if (one?.type === 'path') nodeSel.value = toSubs(one.d).flatMap((s, si) => s.nodes.map((_, ni) => `${si}:${ni}`)); } },
      ] },
      { label: 'Find and replace text…', run: () => openDialog({ kind: 'find' }) },
      SEP,
      { label: 'Insert barcode or QR code…', run: () => openDialog({ kind: 'barcode' }) },
      { label: 'Object properties', key: 'Alt+Enter', run: () => (docker.value = 'props') },
    ]],
    ['View', () => [
      { label: 'Normal', on: viewMode.value === 'normal', run: () => (viewMode.value = 'normal') },
      { label: 'Wireframe', on: viewMode.value === 'wireframe', run: () => (viewMode.value = 'wireframe') },
      { label: 'Draft (no effects)', on: viewMode.value === 'draft', run: () => (viewMode.value = 'draft') },
      { label: 'Full-screen preview', key: 'F9', run: () => openDialog({ kind: 'preview' }) },
      SEP,
      { label: 'Rulers', key: 'Alt+Shift+R', on: showRulers.value, run: () => (showRulers.value = !showRulers.value) },
      { label: 'Document grid', on: design.value?.grid.show, run: () => change((d) => void (d.grid.show = !d.grid.show)) },
      { label: 'Baseline grid', on: design.value?.grid.showBaseline, run: () => change((d) => void (d.grid.showBaseline = !d.grid.showBaseline)) },
      { label: 'Guidelines', on: showGuides.value, run: () => (showGuides.value = !showGuides.value) },
      SEP,
      { label: 'Snap to', sub: [
        { label: 'Grid', on: snap.value.grid, run: () => (snap.value = { ...snap.value, grid: !snap.value.grid }) },
        { label: 'Guidelines', on: snap.value.guides, run: () => (snap.value = { ...snap.value, guides: !snap.value.guides }) },
        { label: 'Objects', on: snap.value.objects, run: () => (snap.value = { ...snap.value, objects: !snap.value.objects }) },
        { label: 'Nodes', on: snap.value.nodes, run: () => (snap.value = { ...snap.value, nodes: !snap.value.nodes }) },
        { label: 'Page', on: snap.value.page, run: () => (snap.value = { ...snap.value, page: !snap.value.page }) },
      ] },
      SEP,
      { label: 'Zoom in', key: 'F2', run: () => zoomBy(2) },
      { label: 'Zoom out', key: 'F3', run: () => zoomBy(0.5) },
      { label: 'Zoom to the page', key: 'Shift+F4', run: zoomFit },
      { label: 'Zoom to the selection', key: 'Shift+F2', run: () => zoomTo(C.selectionBox()), disabled: !n },
      { label: 'Zoom to all objects', key: 'F4', run: () => zoomTo(allObjectsBox()) },
      { label: 'Actual size (100%)', run: zoomActual },
    ]],
    ['Layout', () => [
      { label: 'Insert page after', run: () => C.addPage(true) },
      { label: 'Insert page before', run: () => C.addPage(false) },
      { label: 'Duplicate page', run: C.duplicatePage },
      { label: 'Rename page…', run: renamePage },
      { label: 'Delete page', run: C.deletePage, disabled: (design.value?.pages.length ?? 0) < 2 },
      { label: 'Go to page…', run: () => openDialog({ kind: 'goto' }) },
      SEP,
      { label: 'Switch orientation', run: () => change((_d, p) => void ([p.w, p.h] = [p.h, p.w])) },
      { label: 'Page setup…', run: () => openDialog({ kind: 'pagesetup' }) },
      { label: onMaster.value ? 'Back to the page' : 'Edit the master page', run: () => { onMaster.value = !onMaster.value; sel.value = []; } },
      SEP,
      { label: 'Guidelines setup…', run: () => openDialog({ kind: 'options', tab: 'guides' }) },
      { label: 'Grid and baseline grid…', run: () => openDialog({ kind: 'options', tab: 'grid' }) },
    ]],
    ['Object', () => [
      { label: 'Insert', sub: [
        { label: 'Barcode or QR code…', run: () => openDialog({ kind: 'barcode' }) },
        { label: 'Table…', run: () => openDialog({ kind: 'table' }) },
        { label: 'Picture…', run: () => importIntoDesign('image').catch(errorToast) },
      ] },
      { label: 'Transform', sub: [
        { label: 'Position', key: 'Alt+F7', run: () => transformTab('pos') },
        { label: 'Rotate', key: 'Alt+F8', run: () => transformTab('rot') },
        { label: 'Scale and mirror', key: 'Alt+F9', run: () => transformTab('scale') },
        { label: 'Size', key: 'Alt+F10', run: () => transformTab('size') },
        { label: 'Skew', run: () => transformTab('skew') },
        SEP,
        { label: 'Clear transformations', run: C.clearTransforms, disabled: !n },
        { label: 'Mirror across', run: () => C.mirror(true), disabled: !n },
        { label: 'Mirror down', run: () => C.mirror(false), disabled: !n },
      ] },
      { label: 'Align and distribute', sub: [
        { label: 'Align left', key: 'L', run: () => C.align('left'), disabled: !n },
        { label: 'Align right', key: 'R', run: () => C.align('right'), disabled: !n },
        { label: 'Align top', key: 'T', run: () => C.align('top'), disabled: !n },
        { label: 'Align bottom', key: 'B', run: () => C.align('bottom'), disabled: !n },
        { label: 'Align centres across', key: 'E', run: () => C.align('hcenter'), disabled: !n },
        { label: 'Align centres down', key: 'C', run: () => C.align('vcenter'), disabled: !n },
        { label: 'Centre on the page', key: 'P', run: C.centreOnPage, disabled: !n },
        SEP,
        { label: 'Align and distribute…', run: () => (docker.value = 'align') },
      ] },
      { label: 'Order', sub: [
        { label: 'To front', key: 'Shift+PgUp', run: () => C.order('front'), disabled: !n },
        { label: 'To back', key: 'Shift+PgDn', run: () => C.order('back'), disabled: !n },
        { label: 'Forward one', key: 'Ctrl+PgUp', run: () => C.order('forward'), disabled: !n },
        { label: 'Back one', key: 'Ctrl+PgDn', run: () => C.order('backward'), disabled: !n },
      ] },
      { label: 'Group', key: 'Ctrl+G', run: C.group, disabled: n < 2 },
      { label: 'Ungroup', key: 'Ctrl+U', run: () => C.ungroup(), disabled: !n },
      { label: 'Ungroup all', run: () => C.ungroup(true), disabled: !n },
      { label: 'Combine', key: 'Ctrl+L', run: C.combine, disabled: n < 2 },
      { label: 'Break apart', key: 'Ctrl+K', run: C.breakApart, disabled: !n },
      { label: 'Lock', run: () => C.lock(true), disabled: !n },
      { label: 'Unlock all', run: () => change((_d, p) => { for (const l of p.layers) for (const o of l.objects) delete o.locked; }) },
      SEP,
      { label: 'Shaping', sub: [
        { label: 'Weld', run: () => C.shaping('weld'), disabled: n < 2 },
        { label: 'Trim', run: () => C.shaping('trim'), disabled: n < 2 },
        { label: 'Intersect', run: () => C.shaping('intersect'), disabled: n < 2 },
        { label: 'Simplify', run: () => C.shaping('simplify'), disabled: n < 2 },
        { label: 'Front minus back', run: () => C.shaping('frontMinusBack'), disabled: n < 2 },
        { label: 'Back minus front', run: () => C.shaping('backMinusFront'), disabled: n < 2 },
        { label: 'Boundary', run: () => C.shaping('boundary'), disabled: n < 2 },
        SEP,
        { label: 'Shaping docker', run: () => (docker.value = 'shaping') },
      ] },
      { label: 'Convert to curves', key: 'Ctrl+Q', run: C.toCurves, disabled: !n },
      { label: 'Convert outline to object', key: 'Ctrl+Shift+Q', run: C.outlineToObject, disabled: !n },
      SEP,
      { label: 'PowerClip', sub: [
        { label: 'Place inside the last selected', run: C.powerClip, disabled: n < 2 },
        { label: 'Edit the contents', run: () => C.editPowerClip(), disabled: one?.type !== 'clip' },
        { label: 'Finish editing', run: C.finishPowerClip, disabled: !clipEdit.value },
        { label: 'Extract the contents', run: C.extractContents, disabled: one?.type !== 'clip' },
      ] },
      { label: 'Symbols', sub: [
        { label: 'New symbol from the selection…', run: async () => { const name = await promptBox('Name of the new symbol', 'Symbol'); if (name !== null) C.makeSymbol(name.trim()); }, disabled: !n },
        { label: 'Update the symbol from this instance', run: () => C.updateSymbolFrom(), disabled: !(one?.type === 'group' && one.symbol) },
        { label: 'Break the link', run: () => C.breakSymbolLink(), disabled: !(one?.type === 'group' && one.symbol) },
        { label: 'Symbols docker', run: () => (docker.value = 'symbols') },
      ] },
      { label: 'Object styles', run: () => (docker.value = 'styles') },
    ]],
    ['Effects', () => [
      { label: 'Blend', run: () => C.makeEffect({ kind: 'blend', steps: 20, rotate: 0, accelerate: 0, colorPath: 'direct' }), disabled: n < 2 },
      { label: 'Contour', run: () => C.makeEffect({ kind: 'contour', direction: 'outside', steps: 4, offset: 4 }), disabled: !n },
      { label: 'Distort', run: () => C.makeEffect({ kind: 'distort', mode: 'zipper', amount: 20, frequency: 8, smooth: true }), disabled: !n },
      { label: 'Drop shadow', run: () => changeSelected((o) => void (o.shadow = { dx: 4, dy: 4, blur: 8, color: { rgb: '#000000' }, opacity: 0.5, kind: 'drop' })), disabled: !n },
      { label: 'Envelope', run: () => C.makeEffect({ kind: 'envelope', mode: 'single-arc', top: 20, bottom: -20, left: 0, right: 0 }), disabled: !n },
      { label: 'Extrude', run: () => C.makeEffect({ kind: 'extrude', depth: 30, angle: 45, shade: rgb('#555555') }), disabled: !n },
      { label: 'Add perspective', run: () => C.makeEffect({ kind: 'perspective', corners: [[0, 0], [1, 0.1], [1, 0.9], [0, 1]] }), disabled: !n },
      { label: 'Lens…', run: () => C.makeEffect({ kind: 'lens', lens: 'magnify', amount: 2 }), disabled: !n },
      { label: 'Transparency', run: () => changeSelected((o) => void (o.transparency = { kind: 'uniform', opacity: 0.5 })), disabled: !n },
      SEP,
      { label: 'Clear effect', run: C.clearEffect, disabled: one?.type !== 'effect' },
      { label: 'Separate', run: () => C.ungroup(), disabled: one?.type !== 'effect' },
      { label: 'Effects docker', run: () => (docker.value = 'effects') },
    ]],
    ['Bitmaps', () => [
      { label: 'Convert to bitmap…', run: () => openDialog({ kind: 'tobitmap' }), disabled: !n },
      { label: 'Trace bitmap…', run: () => openDialog({ kind: 'trace' }), disabled: one?.type !== 'image' },
      { label: 'Adjust (brightness, contrast, colour)…', run: () => (docker.value = 'props'), disabled: one?.type !== 'image' },
      { label: 'Crop', run: () => (tool.value = 'crop') },
      { label: 'Uncrop', run: () => changeSelected((o) => o.type === 'image' && void delete o.crop), disabled: one?.type !== 'image' },
    ]],
    ['Text', () => [
      { label: 'Text properties', key: 'Ctrl+T', run: () => (docker.value = 'props') },
      { label: 'Edit text…', key: 'Ctrl+Shift+T', run: () => openDialog({ kind: 'edittext' }), disabled: !isText },
      { label: 'Insert character…', key: 'Ctrl+F11', run: () => openDialog({ kind: 'glyphs' }) },
      { label: 'Insert page number', sub: [
        { label: 'Page number', run: () => C.insertField('page') },
        { label: 'Number of pages', run: () => C.insertField('pages') },
        { label: 'Page n of m', run: () => C.insertField('page', 'Page {{page}} of {{pages}}') },
      ] },
      SEP,
      { label: 'Fit text to path', run: C.fitToPath, disabled: n < 2 },
      { label: 'Straighten text', run: C.straightenText, disabled: !isText },
      { label: 'Convert artistic ↔ paragraph', key: 'Ctrl+F8', run: C.convertText, disabled: !isText },
      { label: 'Fit text to frame', run: C.fitTextToFrame, disabled: !isText },
      { label: 'Link frames (in selection order)', run: C.linkFrames, disabled: n < 2 },
      { label: 'Unlink frames', run: C.unlinkFrames, disabled: !isText },
      SEP,
      { label: 'Change case', sub: (['sentence', 'lower', 'upper', 'title', 'toggle'] as const).map((h) => ({ label: { sentence: 'Sentence case.', lower: 'lower case', upper: 'UPPER CASE', title: 'Title Case', toggle: 'tOGGLE cASE' }[h], run: () => changeCase(h), disabled: !isText && !textEdit.value })) },
      { label: 'Indian-language typing helper…', run: () => openDialog({ kind: 'translit' }) },
      { label: 'Find and replace…', run: () => openDialog({ kind: 'find' }) },
      { label: 'Paragraph and character styles', run: () => (docker.value = 'styles') },
    ]],
    ['Table', () => [
      { label: 'New table…', run: () => openDialog({ kind: 'table' }) },
      { label: 'Add a row', run: () => changeSelected((o) => o.type === 'table' && C.tableResize(o, o.rows.length + 1, o.cols.length)), disabled: one?.type !== 'table' },
      { label: 'Add a column', run: () => changeSelected((o) => o.type === 'table' && C.tableResize(o, o.rows.length, o.cols.length + 1)), disabled: one?.type !== 'table' },
      { label: 'Remove the last row', run: () => changeSelected((o) => o.type === 'table' && C.tableResize(o, o.rows.length - 1, o.cols.length)), disabled: one?.type !== 'table' },
      { label: 'Remove the last column', run: () => changeSelected((o) => o.type === 'table' && C.tableResize(o, o.rows.length, o.cols.length - 1)), disabled: one?.type !== 'table' },
      { label: 'Even rows and columns', run: () => changeSelected((o) => o.type === 'table' && C.tableEven(o)), disabled: one?.type !== 'table' },
    ]],
    ['Tools', () => [
      { label: 'Options…', key: 'Ctrl+J', run: () => openDialog({ kind: 'options' }) },
      { label: 'Colour styles', run: () => (docker.value = 'styles') },
      { label: 'Objects (layers)', run: () => (docker.value = 'objects') },
      { label: 'Print merge…', run: () => openDialog({ kind: 'merge' }) },
    ]],
    ['Window', () => [
      ...([['props', 'Properties'], ['objects', 'Objects'], ['transform', 'Transform'], ['align', 'Align and distribute'], ['shaping', 'Shaping'], ['effects', 'Effects'], ['styles', 'Styles'], ['symbols', 'Symbols'], ['palettes', 'Palettes']] as const).map(([k, l]) => ({ label: l, on: docker.value === k, run: () => (docker.value = k) })),
      SEP,
      { label: 'Palette strip', on: showPalette.value, run: () => (showPalette.value = !showPalette.value) },
      { label: 'Dockers', on: showDockers.value, run: () => (showDockers.value = !showDockers.value) },
    ]],
    ['Help', () => [
      { label: 'Keyboard shortcuts', run: () => openDialog({ kind: 'keys' }) },
      { label: 'About Design', run: () => toast('Design: drawing and page layout for exhibit graphics. See docs/DESIGN.md.', 'info', 6000) },
    ]],
  ];
}

import { signal } from '@preact/signals';
const showPalette = signal(true);
const showDockers = signal(true);

function transformTab(t: 'pos' | 'rot' | 'scale' | 'size' | 'skew') {
  C.transformTab.value = t;
  docker.value = 'transform';
}

function selectAll() {
  const p = page.value;
  if (!p) return;
  sel.value = p.layers.filter((l) => l.visible && !l.locked).flatMap((l) => l.objects.filter((o) => !o.locked && !o.hidden).map((o) => o.id));
}
function selectWhere(f: (o: DObj) => boolean) {
  const p = page.value;
  if (!p) return;
  sel.value = p.layers.filter((l) => l.visible && !l.locked).flatMap((l) => l.objects.filter((o) => !o.locked && f(o)).map((o) => o.id));
}

function changeCase(how: 'sentence' | 'lower' | 'upper' | 'title' | 'toggle') {
  const st = textEdit.value;
  if (st) {
    change((_d, p) => {
      const f = findObj(p, st.id);
      if (f?.obj.type === 'text') T.changeCase(f.obj.paras, st.caret, st.anchor, how);
    });
    return;
  }
  changeSelected((o) => o.type === 'text' && T.changeCase(o.paras, [0, 0], T.endPos(o.paras), how));
}
import * as T from '../../design/textops';

function MenuList(p: { items: MI[]; onDone: () => void }) {
  const [sub, setSub] = useState(-1);
  return (
    <div class="dz-menu" onPointerDown={(e) => e.stopPropagation()}>
      {p.items.map((it, i) =>
        it.sep ? <hr key={i} /> : (
          <div key={i} class="dz-mi-wrap" onPointerEnter={() => setSub(it.sub ? i : -1)}>
            <button class={`dz-mi ${it.on ? 'on' : ''}`} disabled={it.disabled} onClick={() => { if (it.sub) return setSub(i); it.run?.(); p.onDone(); }}>
              <span class="dz-check">{it.on ? '✓' : ''}</span>
              <span class="grow">{it.label}</span>
              {it.key && <span class="dz-key">{it.key}</span>}
              {it.sub && <span>▸</span>}
            </button>
            {it.sub && sub === i && <div class="dz-submenu"><MenuList items={it.sub} onDone={p.onDone} /></div>}
          </div>
        ),
      )}
    </div>
  );
}

function MenuBar() {
  const [open, setOpen] = useState(-1);
  const list = menus();
  useEffect(() => {
    if (open < 0) return;
    const close = () => setOpen(-1);
    window.addEventListener('pointerdown', close);
    return () => window.removeEventListener('pointerdown', close);
  }, [open]);
  return (
    <div class="dz-menubar">
      {list.map(([name, items], i) => (
        <div key={name} class="dz-menu-root">
          <button class={`dz-menu-title ${open === i ? 'on' : ''}`} onPointerDown={(e) => { e.stopPropagation(); setOpen(open === i ? -1 : i); }} onPointerEnter={() => open >= 0 && setOpen(i)}>{name}</button>
          {open === i && <MenuList items={items()} onDone={() => setOpen(-1)} />}
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- standard toolbar

function StandardBar() {
  const d = doc.value!;
  const list = d.designs ?? [];
  const z = vt.value.s;
  return (
    <div class="dz-stdbar">
      <select value={design.value?.id} title="Design" onChange={(e) => { designId.value = e.currentTarget.value; pageId.value = ''; sel.value = []; }}>
        {list.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
      </select>
      <button class="icon ghost" title="New design" onClick={() => openDialog({ kind: 'new' })}>＋</button>
      <span class="sep" />
      <button class="icon ghost" title="Import (Ctrl+I)" onClick={() => importIntoDesign().catch(errorToast)}>⤓</button>
      <button class="icon ghost" title="Export (Ctrl+E)" onClick={() => openDialog({ kind: 'export' })}>⤒</button>
      <button class="icon ghost" title="Print (Ctrl+P)" onClick={() => openDialog({ kind: 'print' })}>🖶</button>
      <span class="sep" />
      <button class="icon ghost" title="Undo (Ctrl+Z)" disabled={!canUndo.value} onClick={undo}>↶</button>
      <button class="icon ghost" title="Redo (Ctrl+Y)" disabled={!canRedo.value} onClick={redo}>↷</button>
      <span class="sep" />
      <select value={view.value.zoom ? String(Math.round(z * 72 / 96 * 100)) : 'fit'} title="Zoom" onChange={(e) => {
        const v = e.currentTarget.value;
        if (v === 'fit') zoomFit();
        else if (v === 'sel') zoomTo(C.selectionBox());
        else if (v === 'all') zoomTo(allObjectsBox());
        else {
          const k = (Number(v) / 100) * (96 / 72);
          const t = vt.value;
          zoomBy(k / t.s);
        }
      }}>
        <option value="fit">To page</option>
        <option value="sel">To selection</option>
        <option value="all">All objects</option>
        {[10, 25, 50, 75, 100, 200, 400, 800].map((p) => <option key={p} value={String(p)}>{p}%</option>)}
        {view.value.zoom && ![10, 25, 50, 75, 100, 200, 400, 800].includes(Math.round(z * 72 / 96 * 100)) ? <option value={String(Math.round(z * 72 / 96 * 100))}>{Math.round(z * 72 / 96 * 100)}%</option> : null}
      </select>
      <button class={`small ${snap.value.grid || design.value?.grid.snap ? 'on' : ''}`} title="Snap to the grid" onClick={() => (snap.value = { ...snap.value, grid: !snap.value.grid })}>Grid</button>
      <button class={`small ${snap.value.guides ? 'on' : ''}`} title="Snap to guidelines" onClick={() => (snap.value = { ...snap.value, guides: !snap.value.guides })}>Guides</button>
      <button class={`small ${snap.value.objects ? 'on' : ''}`} title="Snap to objects" onClick={() => (snap.value = { ...snap.value, objects: !snap.value.objects })}>Objects</button>
      <span class="sep" />
      <select value={viewMode.value} title="View" onChange={(e) => (viewMode.value = e.currentTarget.value as 'normal')}>
        <option value="normal">Normal</option>
        <option value="wireframe">Wireframe</option>
        <option value="draft">Draft</option>
      </select>
      <span class="grow" />
      <button class="small" title="Show a page of this design on a screen of the exhibit" onClick={() => putOnScreen().catch(errorToast)}>▣ Put on a screen</button>
    </div>
  );
}

// ---------------------------------------------------------------- property bar

function PropertyBar() {
  const t = tool.value;
  const objs = selected.value;
  const o = objs[0];
  const d = design.value!, p = page.value!;
  const opts = toolOpts.value;
  const setOpt = (k: string, v: any) => (toolOpts.value = { ...toolOpts.value, [k]: v });
  const [lock, setLock] = useState(true);

  if (t === 'shape' && o?.type === 'path') return <NodeBar />;
  if (t === 'pick' || t === 'shape') {
    if (!objs.length) {
      const preset = PAGE_SIZES.find((s) => Math.abs(toPt(s.w, s.unit) - Math.min(p.w, p.h)) < 0.5 && Math.abs(toPt(s.h, s.unit) - Math.max(p.w, p.h)) < 0.5)?.name ?? '';
      return (
        <div class="dz-propbar">
          <Select value={preset} options={[['', 'Custom size'], ...PAGE_SIZES.map((s) => [s.name, s.name] as [string, string])]} onChange={(v) => {
            const s = PAGE_SIZES.find((x) => x.name === v);
            if (!s) return;
            const land = p.w > p.h;
            const w = toPt(s.w, s.unit), h = toPt(s.h, s.unit);
            change((_d, pp) => { pp.w = land ? h : w; pp.h = land ? w : h; });
          }} />
          <UnitNum pt={p.w} min={10} onChange={(v) => change((_d, pp) => void (pp.w = Math.max(10, v)))} title="Page width" />
          <UnitNum pt={p.h} min={10} onChange={(v) => change((_d, pp) => void (pp.h = Math.max(10, v)))} title="Page height" />
          <button class={`small ${p.h >= p.w ? 'on' : ''}`} title="Portrait" onClick={() => p.w > p.h && change((_d, pp) => void ([pp.w, pp.h] = [pp.h, pp.w]))}>▯</button>
          <button class={`small ${p.w > p.h ? 'on' : ''}`} title="Landscape" onClick={() => p.h > p.w && change((_d, pp) => void ([pp.w, pp.h] = [pp.h, pp.w]))}>▭</button>
          <span class="sep" />
          <span class="small muted">Units</span>
          <Select value={d.unit} options={[['mm', 'mm'], ['cm', 'cm'], ['in', 'in'], ['pt', 'pt'], ['pc', 'pc'], ['px', 'px']]} onChange={(v) => change((dd) => void (dd.unit = v))} />
          <span class="sep" />
          <span class="small muted">New objects</span>
          <span class="dz-sw" title={`Fill: ${defaults.value.fill.kind === 'solid' ? colorName(defaults.value.fill.color) : 'none'}`} style={{ background: defaults.value.fill.kind === 'solid' ? swatchCss(defaults.value.fill.color) : 'transparent' }} />
          <span class="dz-sw outline" title={`Outline: ${defaults.value.outline ? colorName(defaults.value.outline.color) : 'none'}`} style={{ borderColor: defaults.value.outline ? swatchCss(defaults.value.outline.color) : 'transparent' }} />
        </div>
      );
    }
    const b = C.selectionBox()!;
    const dec = objs.length === 1 ? decompose(o.tf) : null;
    return (
      <div class="dz-propbar">
        <span class="dz-lbl">x</span><UnitNum pt={b.x} onChange={(v) => C.positionTo(v, null)} />
        <span class="dz-lbl">y</span><UnitNum pt={b.y} onChange={(v) => C.positionTo(null, v)} />
        <span class="dz-lbl">w</span><UnitNum pt={b.w} min={0.01} onChange={(v) => C.sizeTo(v, null, 'tl', lock)} />
        <span class="dz-lbl">h</span><UnitNum pt={b.h} min={0.01} onChange={(v) => C.sizeTo(null, v, 'tl', lock)} />
        <button class={`small ${lock ? 'on' : ''}`} title="Keep the proportions" onClick={() => setLock(!lock)}>{lock ? '🔗' : '⛓'}</button>
        <span class="dz-lbl">↻</span><Num value={Math.round((dec?.rotate ?? 0) * 10) / 10} width={52} onChange={(v) => C.rotateBy(v - (dec?.rotate ?? 0))} />
        <button class="small" title="Mirror across" onClick={() => C.mirror(true)}>⇋</button>
        <button class="small" title="Mirror down" onClick={() => C.mirror(false)}>⇵</button>
        <span class="sep" />
        {objs.length === 1 && <ShapeProps o={o} />}
        {objs.length > 1 && (
          <>
            <button class="small" title="Group (Ctrl+G)" onClick={C.group}>Group</button>
            <button class="small" title="Combine (Ctrl+L)" onClick={C.combine}>Combine</button>
            <button class="small" title="Weld" onClick={() => C.shaping('weld')}>Weld</button>
            <button class="small" title="Trim" onClick={() => C.shaping('trim')}>Trim</button>
            <button class="small" title="Intersect" onClick={() => C.shaping('intersect')}>Intersect</button>
            <button class="small" title="Align and distribute" onClick={() => (docker.value = 'align')}>Align…</button>
          </>
        )}
        {(o.type === 'group' || o.type === 'clip' || o.type === 'effect') && <button class="small" title="Ungroup (Ctrl+U)" onClick={() => C.ungroup()}>Ungroup</button>}
        {o.type !== 'path' && o.type !== 'group' && o.type !== 'image' && <button class="small" title="Convert to curves (Ctrl+Q)" onClick={C.toCurves}>To curves</button>}
        <span class="sep" />
        <span class="dz-lbl">Outline</span>
        <Select value={o.outline ? String(o.outline.width) : 'none'} options={[['none', 'None'], ['0', 'Hairline'], ['0.25', '0.25 pt'], ['0.5', '0.5 pt'], ['1', '1 pt'], ['2', '2 pt'], ['4', '4 pt'], ['8', '8 pt'], ['16', '16 pt'], ...(o.outline && ![0, 0.25, 0.5, 1, 2, 4, 8, 16].includes(o.outline.width) ? [[String(o.outline.width), `${o.outline.width} pt`] as [string, string]] : [])]} onChange={(v) => C.setOutline(v === 'none' ? null : { width: Number(v) })} />
      </div>
    );
  }
  // Drawing tools: their options.
  const basicOpts: [string, string][] = Object.entries(BASIC_SHAPES).flatMap(([g, list]) => Object.keys(list).map((n) => [`${g}/${n}`, `${g} · ${n}`] as [string, string]));
  return (
    <div class="dz-propbar">
      <span class="dz-toolname"><ToolIcon tool={t} size={16} /> {TOOL_INFO[t].label}</span>
      <span class="sep" />
      {t === 'rect' && <><span class="dz-lbl">Corners</span><UnitNum pt={opts.cornerRadius ?? 0} min={0} onChange={(v) => setOpt('cornerRadius', Math.max(0, v))} /></>}
      {(t === 'polygon' || t === 'star' || t === 'cstar') && <><span class="dz-lbl">Points</span><Num value={opts.points ?? 5} min={3} max={500} step={1} width={52} onChange={(v) => setOpt('points', Math.round(v))} /></>}
      {(t === 'star' || t === 'cstar') && <><span class="dz-lbl">Sharpness %</span><Num value={Math.round((opts.sharpness ?? 0.5) * 100)} min={1} max={99} width={52} onChange={(v) => setOpt('sharpness', v / 100)} /></>}
      {t === 'graph' && <><span class="dz-lbl">Columns</span><Num value={opts.cols ?? 4} min={1} max={99} step={1} width={48} onChange={(v) => setOpt('cols', Math.round(v))} /><span class="dz-lbl">Rows</span><Num value={opts.rows ?? 3} min={1} max={99} step={1} width={48} onChange={(v) => setOpt('rows', Math.round(v))} /></>}
      {t === 'spiral' && <><span class="dz-lbl">Turns</span><Num value={opts.turns ?? 4} min={0.5} max={100} width={52} onChange={(v) => setOpt('turns', v)} /><span class="dz-lbl">Expansion</span><Num value={opts.expansion ?? 1} min={1} max={10} step={0.1} width={52} onChange={(v) => setOpt('expansion', v)} /><span class="small muted">1 = even</span></>}
      {t === 'basic' && <Select value={opts.basic ?? 'Arrows/Arrow right'} options={basicOpts} onChange={(v) => setOpt('basic', v)} />}
      {(t === 'freehand' || t === 'polyline') && <><span class="dz-lbl">Smoothing</span><input type="range" min={0} max={100} value={opts.smooth ?? 50} onInput={(e) => setOpt('smooth', +e.currentTarget.value)} /></>}
      {t === 'media' && (
        <>
          <Select value={opts.brush ?? 'brush'} options={[['brush', 'Brush'], ['calligraphic', 'Calligraphic'], ['pressure', 'Pressure']]} onChange={(v) => setOpt('brush', v)} />
          <span class="dz-lbl">Width</span><UnitNum pt={opts.mediaWidth ?? 8} min={0.5} onChange={(v) => setOpt('mediaWidth', Math.max(0.5, v))} />
          {(opts.brush ?? 'brush') === 'calligraphic' && <><span class="dz-lbl">Nib °</span><Num value={opts.nibAngle ?? 45} width={48} onChange={(v) => setOpt('nibAngle', v)} /></>}
        </>
      )}
      {t === 'text' && (
        <>
          <span class="dz-lbl">Font</span>
          <Select value={opts.textFont ?? 'Noto Sans'} options={(fontsReady.value ? (window as any).__dzFamilies?.() ?? ['Noto Sans', 'JetBrains Mono'] : ['Noto Sans']).map((f: string) => [f, f] as [string, string])} onChange={(v) => setOpt('textFont', v)} />
          <Num value={opts.textSize ?? 24} min={1} max={2000} width={52} onChange={(v) => setOpt('textSize', v)} /><span class="small muted">pt</span>
          {textEdit.value && <button class="small" onClick={() => { stopEditing(); tool.value = 'pick'; }}>Done (Esc)</button>}
        </>
      )}
      {t === 'table' && <><span class="dz-lbl">Rows</span><Num value={opts.tableRows ?? 3} min={1} max={60} step={1} width={48} onChange={(v) => setOpt('tableRows', Math.round(v))} /><span class="dz-lbl">Columns</span><Num value={opts.tableCols ?? 3} min={1} max={30} step={1} width={48} onChange={(v) => setOpt('tableCols', Math.round(v))} /></>}
      {t === 'callout' && <><span class="dz-lbl">Label</span><input value={opts.calloutText ?? 'Label'} onInput={(e) => setOpt('calloutText', e.currentTarget.value)} /></>}
      {(t === 'conn' || t === 'conn-elbow' || t === 'conn-curve') && <label class="small"><input type="checkbox" checked={opts.connectorArrow !== false} onChange={(e) => setOpt('connectorArrow', e.currentTarget.checked)} /> Arrowhead</label>}
      {t === 'blend' && <><span class="dz-lbl">Steps</span><Num value={opts.blendSteps ?? 20} min={1} max={999} step={1} width={52} onChange={(v) => setOpt('blendSteps', Math.round(v))} /></>}
      {t === 'contour' && <><span class="dz-lbl">Steps</span><Num value={opts.contourSteps ?? 4} min={1} max={200} step={1} width={52} onChange={(v) => setOpt('contourSteps', Math.round(v))} /></>}
      {t === 'distort' && <Select value={opts.distortMode ?? 'push-pull'} options={[['push-pull', 'Push and pull'], ['zipper', 'Zipper'], ['twister', 'Twister']]} onChange={(v) => setOpt('distortMode', v)} />}
      {t === 'shadow' && <><Select value={opts.shadowKind ?? 'drop'} options={[['drop', 'Drop'], ['inner', 'Inner'], ['block', 'Block']]} onChange={(v) => setOpt('shadowKind', v)} /><span class="dz-lbl">Feather</span><Num value={opts.shadowBlur ?? 8} min={0} width={48} onChange={(v) => setOpt('shadowBlur', v)} /><span class="dz-lbl">Opacity %</span><Num value={opts.shadowOpacity ?? 50} min={0} max={100} width={48} onChange={(v) => setOpt('shadowOpacity', v)} /></>}
      {t === 'envelope' && <Select value={opts.envelopeMode ?? 'single-arc'} options={[['straight', 'Straight lines'], ['single-arc', 'Single arc'], ['double-arc', 'Double arc']]} onChange={(v) => setOpt('envelopeMode', v)} />}
      {t === 'transparency' && <><span class="dz-lbl">Clear %</span><Num value={opts.transparency ?? 50} min={0} max={100} width={48} onChange={(v) => setOpt('transparency', v)} /></>}
      {t === 'fill' && <Select value={opts.fountainType ?? 'linear'} options={[['linear', 'Linear'], ['radial', 'Radial'], ['conical', 'Conical'], ['square', 'Square']]} onChange={(v) => setOpt('fountainType', v)} />}
      {t === 'mesh' && <><span class="dz-lbl">Rows</span><Num value={opts.meshRows ?? 3} min={2} max={6} step={1} width={44} onChange={(v) => setOpt('meshRows', Math.round(v))} /><span class="dz-lbl">Columns</span><Num value={opts.meshCols ?? 3} min={2} max={6} step={1} width={44} onChange={(v) => setOpt('meshCols', Math.round(v))} /></>}
      {t === 'eraser' && <><span class="dz-lbl">Width</span><UnitNum pt={opts.eraserWidth ?? 12} min={0.5} onChange={(v) => setOpt('eraserWidth', Math.max(0.5, v))} /></>}
      {t === 'zoom' && (
        <>
          <button class="small" onClick={() => zoomBy(2)}>Zoom in</button>
          <button class="small" onClick={() => zoomBy(0.5)}>Zoom out</button>
          <button class="small" onClick={zoomFit}>Page</button>
          <button class="small" onClick={() => zoomTo(C.selectionBox())}>Selection</button>
          <button class="small" onClick={() => zoomTo(allObjectsBox())}>All objects</button>
          <button class="small" onClick={zoomActual}>100%</button>
        </>
      )}
      <span class="grow" />
      <span class="small muted dz-hint">{toolImpl(t).hint}</span>
    </div>
  );
}

/** What the property bar shows for one selected object with the pick tool. */
function ShapeProps(p: { o: DObj }) {
  const o = p.o;
  const set = (fn: (x: any) => void) => changeSelected((x) => x.type === o.type && void fn(x));
  if (o.type === 'rect') {
    const r = o.corners ?? [0, 0, 0, 0];
    return (
      <>
        <span class="dz-lbl">Corners</span>
        {r.map((v, i) => <UnitNum key={i} pt={v} width={46} min={0} onChange={(nv) => set((x) => { const c = [...(x.corners ?? [0, 0, 0, 0])]; if (i === 0 && r.every((q) => q === r[0])) c.fill(Math.max(0, nv)); else c[i] = Math.max(0, nv); x.corners = c; })} />)}
        <Select value={o.cornerKind ?? 'round'} options={[['round', 'Round'], ['scallop', 'Scalloped'], ['chamfer', 'Chamfered']]} onChange={(v) => set((x) => void (x.cornerKind = v))} />
      </>
    );
  }
  if (o.type === 'ellipse') {
    return (
      <>
        <Select value={o.mode ?? 'ellipse'} options={[['ellipse', 'Ellipse'], ['pie', 'Pie'], ['arc', 'Arc']]} onChange={(v) => set((x) => void (x.mode = v))} />
        {(o.mode ?? 'ellipse') !== 'ellipse' && <><span class="dz-lbl">From °</span><Num value={o.start ?? 0} width={50} onChange={(v) => set((x) => void (x.start = v))} /><span class="dz-lbl">to °</span><Num value={o.end ?? 270} width={50} onChange={(v) => set((x) => void (x.end = v))} /></>}
      </>
    );
  }
  if (o.type === 'polygon') {
    return (
      <>
        <span class="dz-lbl">Points</span><Num value={o.points} min={3} max={500} step={1} width={50} onChange={(v) => set((x) => void (x.points = Math.round(v)))} />
        <span class="dz-lbl">Sharpness %</span><Num value={Math.round((o.sharpness ?? 0) * 100)} min={0} max={99} width={50} onChange={(v) => set((x) => void (x.sharpness = v / 100))} />
        <label class="small"><input type="checkbox" checked={!!o.complex} onChange={(e) => set((x) => void (x.complex = e.currentTarget.checked))} /> Complex</label>
      </>
    );
  }
  if (o.type === 'spiral') return <><span class="dz-lbl">Turns</span><Num value={o.turns} min={0.5} width={50} onChange={(v) => set((x) => void (x.turns = v))} /><span class="dz-lbl">Expansion</span><Num value={o.expansion} min={1} step={0.1} width={50} onChange={(v) => set((x) => void (x.expansion = v))} /></>;
  if (o.type === 'graph') return <><span class="dz-lbl">Columns</span><Num value={o.cols} min={1} step={1} width={48} onChange={(v) => set((x) => void (x.cols = Math.round(v)))} /><span class="dz-lbl">Rows</span><Num value={o.rows} min={1} step={1} width={48} onChange={(v) => set((x) => void (x.rows = Math.round(v)))} /></>;
  if (o.type === 'text') {
    const c = T.formatOf(o.paras, [0, 0], T.endPos(o.paras));
    const fmt = (patch: object) => changeSelected((x) => x.type === 'text' && T.format(x.paras, [0, 0], T.endPos(x.paras), patch));
    const families: string[] = (window as any).__dzFamilies?.() ?? ['Noto Sans', 'JetBrains Mono'];
    return (
      <>
        <Select value={c.font ?? 'Noto Sans'} options={families.map((f) => [f, f] as [string, string])} onChange={(v) => fmt({ font: v })} />
        <Num value={c.size ?? 24} min={1} max={2000} width={52} onChange={(v) => fmt({ size: v })} />
        <button class={`small ${(c.weight ?? 400) >= 600 ? 'on' : ''}`} title="Bold" onClick={() => fmt({ weight: (c.weight ?? 400) >= 600 ? 400 : 700 })}><b>B</b></button>
        <button class={`small ${c.italic ? 'on' : ''}`} title="Italic" onClick={() => fmt({ italic: !c.italic })}><i>I</i></button>
        <button class={`small ${c.underline ? 'on' : ''}`} title="Underline" onClick={() => fmt({ underline: !c.underline })}><u>U</u></button>
        {(['left', 'center', 'right', 'justify'] as const).map((a) => <button key={a} class={`small ${(o.paras[0]?.props?.align ?? 'left') === a ? 'on' : ''}`} title={a} onClick={() => changeSelected((x) => { if (x.type === 'text') for (const q of x.paras) q.props = { ...q.props, align: a }; })}>{{ left: '⇤', center: '↔', right: '⇥', justify: '☰' }[a]}</button>)}
        <button class="small" title="Edit text (Ctrl+Shift+T)" onClick={() => openDialog({ kind: 'edittext' })}>Edit…</button>
      </>
    );
  }
  if (o.type === 'image') return <><button class="small" onClick={() => (tool.value = 'crop')}>Crop</button><button class="small" onClick={() => openDialog({ kind: 'trace' })}>Trace…</button></>;
  if (o.type === 'barcode') return <><span class="dz-lbl">Value</span><input value={o.value} onChange={(e) => set((x) => void (x.value = e.currentTarget.value))} /></>;
  return null;
}

function NodeBar() {
  const n = nodeSel.value.length;
  const picked = () => nodeSel.value.map((k) => k.split(':').map(Number) as [number, number]);
  const run = (fn: (subs: ReturnType<typeof toSubs>, list: [number, number][]) => void) => editNodes(fn);
  const [tol, setTol] = useState(2);
  return (
    <div class="dz-propbar">
      <span class="dz-toolname"><ToolIcon tool="shape" size={16} /> Nodes {n ? `(${n} selected)` : ''}</span>
      <span class="sep" />
      <button class="small" title="Add a node after each selected one (+)" disabled={!n} onClick={() => run((subs, list) => { for (const [si, ni] of [...list].sort((a, b) => b[1] - a[1])) if (segment(subs[si], ni)) addNode(subs[si], ni, 0.5); })}>＋ Node</button>
      <button class="small" title="Delete the selected nodes (Delete)" disabled={!n} onClick={() => { run((subs, list) => { for (const [si, ni] of [...list].sort((a, b) => b[0] - a[0] || b[1] - a[1])) deleteNode(subs, si, ni); }); nodeSel.value = []; }}>− Node</button>
      <button class="small" title="Join two end nodes" disabled={n !== 2} onClick={() => { const l = picked(); run((subs) => join(subs, l[0], l[1])); nodeSel.value = []; }}>Join</button>
      <button class="small" title="Break the curve at the selected node" disabled={n !== 1} onClick={() => { const [[si, ni]] = picked(); run((subs) => breakAt(subs, si, ni)); nodeSel.value = []; }}>Break</button>
      <span class="sep" />
      <button class="small" title="Make the segment after the node straight" disabled={!n} onClick={() => run((subs, list) => list.forEach(([si, ni]) => toLine(subs[si], ni)))}>To line</button>
      <button class="small" title="Make the segment after the node a curve" disabled={!n} onClick={() => run((subs, list) => list.forEach(([si, ni]) => toCurve(subs[si], ni)))}>To curve</button>
      <span class="sep" />
      <button class="small" title="Cusp: the handles move on their own" disabled={!n} onClick={() => run((subs, list) => list.forEach(([si, ni]) => setType(subs[si], ni, 'cusp')))}>Cusp</button>
      <button class="small" title="Smooth: the handles stay in line" disabled={!n} onClick={() => run((subs, list) => list.forEach(([si, ni]) => setType(subs[si], ni, 'smooth')))}>Smooth</button>
      <button class="small" title="Symmetric: the handles stay in line and of equal length" disabled={!n} onClick={() => run((subs, list) => list.forEach(([si, ni]) => setType(subs[si], ni, 'symmetric')))}>Symmetric</button>
      <span class="sep" />
      <button class="small" title="Reverse the direction" onClick={() => run((subs, list) => { const done = new Set<number>(); for (const [si] of list.length ? list : subs.map((_, i) => [i, 0] as [number, number])) if (!done.has(si)) { reverse(subs[si]); done.add(si); } })}>Reverse</button>
      <button class="small" title="Close the open curves" onClick={() => run((subs) => subs.forEach((s) => (s.closed = true)))}>Close</button>
      <button class="small" title="Open the selected curves at their first node" onClick={() => run((subs, list) => { for (const [si] of list) if (subs[si]) subs[si].closed = false; })} disabled={!n}>Open</button>
      <span class="sep" />
      <button class="small" title="Fewer nodes, same shape" onClick={() => { const t = selected.value[0]; if (t?.type === 'path') change((_d, pp) => { const f = findObj(pp, t.id); if (f?.obj.type === 'path') f.obj.d = ops.reduceNodes(f.obj.d, tol) || f.obj.d; }); nodeSel.value = []; }}>Reduce</button>
      <Num value={tol} min={0.1} max={50} step={0.1} width={44} onChange={setTol} />
      <button class="small" title="Every node" onClick={() => { const t = selected.value[0]; if (t?.type === 'path') nodeSel.value = toSubs(t.d).flatMap((s, si) => s.nodes.map((_, ni) => `${si}:${ni}`)); overlayRev.value++; }}>All</button>
      <button class="small" title="The sub-path of the selected node as its own object" disabled={n !== 1} onClick={extractSubpath}>Extract</button>
    </div>
  );
}

function extractSubpath() {
  const t = selected.value[0];
  if (t?.type !== 'path') return;
  const [si] = nodeSel.value[0].split(':').map(Number);
  const subs = toSubs(t.d);
  if (subs.length < 2) return;
  const piece = subs.splice(si, 1);
  const id = newIdLocal();
  change((_d, p) => {
    const f = findObj(p, t.id);
    if (f?.obj.type !== 'path') return;
    f.obj.d = fromSubs(subs);
    const own = C_ownerOf(p, t.id);
    own?.list.splice(own.index + 1, 0, { ...structuredClone(f.obj), id, d: fromSubs(piece) });
  });
  sel.value = [id];
  nodeSel.value = [];
}
import { newId } from '../../shared/model';
import { ownerOf as C_ownerOf } from '../../shared/design';
const newIdLocal = () => newId('DO');

// ---------------------------------------------------------------- toolbox

const groupChoice = signal<Record<number, Tool>>({});

function Toolbox() {
  const [fly, setFly] = useState(-1);
  const timer = useRef(0);
  useEffect(() => {
    if (fly < 0) return;
    const close = () => setFly(-1);
    window.addEventListener('pointerdown', close);
    return () => window.removeEventListener('pointerdown', close);
  }, [fly]);
  return (
    <div class="dz-toolbox">
      {TOOL_GROUPS.map((g, gi) => {
        const cur = g.includes(tool.value) ? tool.value : groupChoice.value[gi] ?? g[0];
        const info = TOOL_INFO[cur];
        return (
          <div key={gi} class="dz-toolgroup">
            <button
              class={`dz-tool ${g.includes(tool.value) ? 'on' : ''}`}
              title={`${info.label}${info.key ? ` (${info.key})` : ''}${g.length > 1 ? ' — hold for more' : ''}`}
              data-tool={cur}
              onPointerDown={(e) => {
                e.stopPropagation();
                if (g.length > 1) timer.current = window.setTimeout(() => setFly(gi), 350);
              }}
              onPointerUp={() => {
                clearTimeout(timer.current);
                if (fly !== gi) selectTool(cur);
              }}
            >
              <ToolIcon tool={cur} />
              {g.length > 1 && <span class="dz-fly-mark" onPointerDown={(e) => { e.stopPropagation(); setFly(fly === gi ? -1 : gi); }} />}
            </button>
            {fly === gi && (
              <div class="dz-flyout" onPointerDown={(e) => e.stopPropagation()}>
                {g.map((t) => (
                  <button key={t} class={`dz-mi ${tool.value === t ? 'on' : ''}`} data-tool={t} onClick={() => { groupChoice.value = { ...groupChoice.value, [gi]: t }; selectTool(t); setFly(-1); }}>
                    <ToolIcon tool={t} size={16} /><span class="grow">{TOOL_INFO[t].label}</span>{TOOL_INFO[t].key && <span class="dz-key">{TOOL_INFO[t].key}</span>}
                  </button>
                ))}
              </div>
            )}
          </div>
        );
      })}
      <div class="dz-fillswatches" title="Fill and outline of the selection (double-click to edit)">
        <FillOutlineSwatch />
      </div>
    </div>
  );
}

function FillOutlineSwatch() {
  const o = selected.value[0];
  const f = o?.fill, ol = o?.outline;
  return (
    <div class="dz-fo">
      <button class="dz-fo-fill" title="Fill (F11 / Shift+F11)" style={{ background: f?.kind === 'solid' ? swatchCss(f.color) : f?.kind === 'fountain' ? `linear-gradient(90deg, ${f.stops.map((s) => swatchCss(s.color)).join(',')})` : 'transparent' }} onDblClick={() => openDialog({ kind: 'fill' })} onClick={() => o && openDialog({ kind: 'fill' })} />
      <button class="dz-fo-outline" title="Outline (F12)" style={{ borderColor: ol ? swatchCss(ol.color) : 'transparent' }} onClick={() => o && openDialog({ kind: 'outline' })} />
    </div>
  );
}

export function selectTool(t: Tool) {
  if (tool.value === t) return;
  cancelTool();
  if (t !== 'text' && textEdit.value) stopEditing();
  tool.value = t;
  nodeSel.value = [];
  rotateMode.value = false;
}

// ---------------------------------------------------------------- palette strip

function PaletteStrip() {
  const list = PALETTES[palette.name] ?? [];
  void C.paletteRev.value;
  const docCols = C.documentColours();
  return (
    <div class="dz-palette" title="Click: fill · Right-click: outline">
      <button class="dz-pal none" title="No fill (right-click: no outline)" onClick={() => C.paletteColor(null, false)} onContextMenu={(e) => { e.preventDefault(); C.paletteColor(null, true); }}>⌧</button>
      {(design.value?.swatches ?? []).map((s) => <button key={s.id} class="dz-pal style" title={`${s.name} (colour style)`} style={{ background: swatchCss(s.color) }} onClick={() => C.paletteColor({ ...s.color, swatch: s.id }, false)} onContextMenu={(e) => { e.preventDefault(); C.paletteColor({ ...s.color, swatch: s.id }, true); }} />)}
      {list.map((c, i) => <button key={i} class="dz-pal" title={colorName(c)} style={{ background: swatchCss(c) }} onClick={() => C.paletteColor(c, false)} onContextMenu={(e) => { e.preventDefault(); C.paletteColor(c, true); }} />)}
      {docCols.length > 0 && <div class="dz-pal-sep" />}
      {docCols.slice(0, 12).map((c, i) => <button key={`d${i}`} class="dz-pal" title={`${colorName(c)} (in this document)`} style={{ background: swatchCss(c) }} onClick={() => C.paletteColor(c, false)} onContextMenu={(e) => { e.preventDefault(); C.paletteColor(c, true); }} />)}
    </div>
  );
}

// ---------------------------------------------------------------- pages and status

function PageTabs() {
  const d = design.value!;
  const i = Math.max(0, d.pages.findIndex((x) => x.id === page.value?.id));
  const go = (k: number) => {
    const pg = d.pages[Math.max(0, Math.min(d.pages.length - 1, k))];
    if (pg) {
      pageId.value = pg.id;
      onMaster.value = false;
      sel.value = [];
    }
  };
  return (
    <div class="dz-pagetabs">
      <button class="icon ghost small" title="First page" onClick={() => go(0)}>⏮</button>
      <button class="icon ghost small" title="Previous page (PgUp)" onClick={() => go(i - 1)}>◀</button>
      <span class="small">{onMaster.value ? 'Master' : `${i + 1} of ${d.pages.length}`}</span>
      <button class="icon ghost small" title="Next page (PgDn)" onClick={() => go(i + 1)}>▶</button>
      <button class="icon ghost small" title="Last page" onClick={() => go(d.pages.length - 1)}>⏭</button>
      <button class="icon ghost small" title="Add a page" onClick={() => C.addPage(true)}>＋</button>
      {d.pages.map((pg, k) => (
        <button key={pg.id} class={`dz-pagetab ${k === i && !onMaster.value ? 'on' : ''}`} onClick={() => go(k)} onDblClick={renamePage}>{pg.name}</button>
      ))}
    </div>
  );
}

function StatusBar() {
  const objs = selected.value;
  const d = design.value!;
  const pos = cursorPos.value;
  let info = '';
  if (textEdit.value) info = 'Editing text — Esc when done';
  else if (objs.length === 1) {
    const b = C.selectionBox();
    info = `${objs[0].name ? `${objs[0].name} · ` : ''}${typeName(objs[0])} on ${layer.value?.name ?? ''}${b ? ` · ${fromPt(b.w, d.unit).toFixed(2)} × ${fromPt(b.h, d.unit).toFixed(2)} ${d.unit}` : ''}`;
  } else if (objs.length > 1) info = `${objs.length} objects selected`;
  const o = objs[0];
  return (
    <div class="dz-status">
      <span class="dz-pos">{pos ? `${fromPt(pos[0], d.unit).toFixed(2)}, ${fromPt(pos[1], d.unit).toFixed(2)} ${d.unit}` : ''}</span>
      <span class="grow">{status.value || info}</span>
      {o && (
        <>
          <span class="small muted">Fill</span><span class="dz-sw" style={{ background: o.fill?.kind === 'solid' ? swatchCss(o.fill.color) : 'transparent' }} />
          <span class="small">{o.fill?.kind === 'solid' ? colorName(o.fill.color) : o.fill?.kind ?? 'none'}</span>
          <span class="small muted">Outline</span><span class="dz-sw outline" style={{ borderColor: o.outline ? swatchCss(o.outline.color) : 'transparent' }} />
          <span class="small">{o.outline ? `${o.outline.width ? `${o.outline.width} pt` : 'hairline'} ${colorName(o.outline.color)}` : 'none'}</span>
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- documents

function duplicateDesign() {
  const d = design.value;
  if (!d) return;
  const c = structuredClone(d);
  c.id = newId('DD');
  c.name = `${d.name} copy`;
  update((x) => void (x.designs ??= []).push(c));
  designId.value = c.id;
  pageId.value = '';
}
async function renameDesign() {
  const d = design.value;
  if (!d) return;
  const n = await promptBox('Rename the design', d.name);
  if (n) change((dd) => void (dd.name = n));
}
async function deleteDesign() {
  const d = design.value;
  if (!d || !(await confirmBox(`Delete the design “${d.name}”?`, 'Screens that show it will show nothing.', 'Delete', true))) return;
  update((x) => void (x.designs = (x.designs ?? []).filter((y) => y.id !== d.id)));
  designId.value = doc.value?.designs?.[0]?.id ?? '';
  pageId.value = '';
}
async function renamePage() {
  const p = page.value;
  if (!p) return;
  const n = await promptBox('Rename the page', p.name);
  if (n) change((_d, pp) => void (pp.name = n));
}

export function addDesign(d: DesignDoc) {
  update((x) => void (x.designs ??= []).push(d));
  designId.value = d.id;
  pageId.value = d.pages[0].id;
  sel.value = [];
  view.value = { zoom: 0, x: 0, y: 0 };
}

// ---------------------------------------------------------------- keys

const prevTool = { t: null as Tool | null };

function useKeys() {
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (dialog.value) return;
      const el = e.target as HTMLElement;
      if (el?.closest?.('input,select,textarea:not(.dz-input),[contenteditable]')) return;
      if (textEdit.value) {
        if (e.key === 'F5') e.preventDefault();
        return;
      }
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key;
      const lower = key.length === 1 ? key.toLowerCase() : key;
      const stop = () => {
        e.preventDefault();
        e.stopImmediatePropagation();
      };
      // The tool's own keys first (Bézier Enter, node Delete …).
      if (toolImpl(tool.value).key?.(e)) return stop();
      const toolKeys: Record<string, Tool> = { F10: 'shape', F5: 'freehand', F6: 'rect', F7: 'ellipse', F8: 'text' };
      if (!mod && !e.altKey && !e.shiftKey && toolKeys[key]) return stop(), selectTool(toolKeys[key]);
      if (!mod && !e.altKey && !e.shiftKey && key.length === 1) {
        const letters: Record<string, Tool> = { y: 'polygon', a: 'spiral', d: 'graph', x: 'eraser', g: 'fill', m: 'mesh', i: 'media', h: 'pan', z: 'zoom' };
        const aligns: Record<string, () => void> = { l: () => C.align('left'), r: () => C.align('right'), t: () => C.align('top'), b: () => C.align('bottom'), e: () => C.align('hcenter'), c: () => C.align('vcenter'), p: C.centreOnPage };
        if (sel.value.length && aligns[lower] && tool.value === 'pick') return stop(), aligns[lower]();
        if (letters[lower]) return stop(), selectTool(letters[lower]);
        if (key === '+' && sel.value.length) return stop(), C.duplicate(0, 0);
      }
      if (key === ' ' && !mod) {
        stop();
        if (tool.value !== 'pick') {
          prevTool.t = tool.value;
          selectTool('pick');
        } else if (prevTool.t) {
          selectTool(prevTool.t);
          prevTool.t = null;
        }
        return;
      }
      if (key === 'Escape') {
        stop();
        cancelTool();
        if (clipEdit.value && !sel.value.length) return C.finishPowerClip();
        sel.value = [];
        nodeSel.value = [];
        return;
      }
      if ((key === 'Delete' || key === 'Backspace') && sel.value.length) return stop(), C.remove();
      if (key.startsWith('Arrow') && sel.value.length && !e.altKey) {
        stop();
        const n = nudgeOf(design.value!.unit) * (e.shiftKey ? 10 : mod ? 0.1 : 1);
        const [dx, dy] = key === 'ArrowLeft' ? [-n, 0] : key === 'ArrowRight' ? [n, 0] : key === 'ArrowUp' ? [0, -n] : [0, n];
        return C.moveBy(dx, dy);
      }
      if (key === 'Tab') {
        stop();
        const p = page.value!;
        const all = p.layers.filter((l) => l.visible && !l.locked).flatMap((l) => l.objects.filter((o) => !o.locked).map((o) => o.id));
        if (!all.length) return;
        const i = all.indexOf(sel.value[0] ?? '');
        sel.value = [all[(i + (e.shiftKey ? -1 : 1) + all.length) % all.length]];
        return;
      }
      if (key === 'PageUp' || key === 'PageDown') {
        stop();
        const up = key === 'PageUp';
        if (e.shiftKey) return C.order(up ? 'front' : 'back');
        if (mod) return C.order(up ? 'forward' : 'backward');
        const d = design.value!;
        const i = d.pages.findIndex((x) => x.id === page.value?.id);
        const pg = d.pages[i + (up ? -1 : 1)];
        if (pg) {
          pageId.value = pg.id;
          sel.value = [];
        }
        return;
      }
      if (key === 'F2' && !e.shiftKey) return stop(), zoomBy(2);
      if (key === 'F2' && e.shiftKey) return stop(), zoomTo(C.selectionBox());
      if (key === 'F3') return stop(), zoomBy(0.5);
      if (key === 'F4' && !e.shiftKey) return stop(), zoomTo(allObjectsBox());
      if (key === 'F4' && e.shiftKey) return stop(), zoomFit();
      if (key === 'F9') return stop(), openDialog({ kind: 'preview' });
      if (key === 'F11' && mod) return stop(), openDialog({ kind: 'glyphs' });
      if (key === 'F11') return stop(), openDialog({ kind: 'fill', fountain: !e.shiftKey });
      if (key === 'F12') return stop(), openDialog({ kind: 'outline' });
      if (key === 'F8' && mod) return stop(), C.convertText();
      if (e.altKey && ['F7', 'F8', 'F9', 'F10'].includes(key)) return stop(), transformTab(({ F7: 'pos', F8: 'rot', F9: 'scale', F10: 'size' } as const)[key as 'F7']);
      if (e.altKey && key === 'Enter') return stop(), (docker.value = 'props');
      if (e.altKey && e.shiftKey && lower === 'r') return stop(), (showRulers.value = !showRulers.value);
      if (!mod) return;
      const ctrl: Record<string, () => void> = {
        g: C.group, u: () => C.ungroup(), l: C.combine, q: e.shiftKey ? C.outlineToObject : C.toCurves,
        d: e.shiftKey ? () => openDialog({ kind: 'steprepeat' }) : () => C.duplicate(), a: selectAll, c: C.copy, x: C.cut, v: C.paste,
        e: () => openDialog({ kind: 'export' }), i: () => importIntoDesign().catch(errorToast), p: () => openDialog({ kind: 'print' }), j: () => openDialog({ kind: 'options' }),
        t: e.shiftKey ? () => openDialog({ kind: 'edittext' }) : () => (docker.value = 'props'),
      };
      if (lower === 'k' && sel.value.length) return stop(), C.breakApart();
      if (ctrl[lower]) return stop(), ctrl[lower]();
    };
    window.addEventListener('keydown', k, true);
    return () => window.removeEventListener('keydown', k, true);
  }, []);
}

// ---------------------------------------------------------------- the workspace

export function DesignWorkspace() {
  const d = doc.value!;
  useKeys();
  useEffect(() => {
    void prepareFonts().catch(errorToast);
    (window as any).__dzFamilies = () => [...new Set(['Noto Sans', 'JetBrains Mono', ...(fontsReady.value ? familyNamesSafe() : [])])];
  }, []);
  const list = d.designs ?? [];
  if (!list.length || !design.value) {
    return (
      <div class="dz-empty">
        <Empty>
          <p><b>Design</b>: draw and lay out exhibit panels, object labels, posters, signs, maps and tickets — with real CMYK and spot colours, styles, tables, barcodes and print merge — for print and for the exhibit's screens.</p>
          <div class="dz-templates">
            {TEMPLATES.map((t) => (
              <button key={t.id} class="dz-template" onClick={() => addDesign(newDesignFromTemplate(t.id))}>
                <b>{t.name}</b>
                <span class="small muted">{t.about}</span>
              </button>
            ))}
          </div>
          <button class="primary" onClick={() => openDialog({ kind: 'new' })}>New design…</button>{' '}
          <button onClick={() => importIntoDesign().catch(errorToast)}>Open an SVG or PDF…</button>
        </Empty>
        <DialogHost />
      </div>
    );
  }
  return (
    <div class="dz-ws">
      <MenuBar />
      <StandardBar />
      <PropertyBar />
      <div class="dz-main">
        <Toolbox />
        <div class="dz-center">
          <DesignCanvas />
          <div class="dz-bottom">
            <PageTabs />
          </div>
        </div>
        {showDockers.value && <Dockers />}
        {showPalette.value && <PaletteStrip />}
      </div>
      <StatusBar />
      <DialogHost />
    </div>
  );
}

import { familyNames } from './state';
function familyNamesSafe(): string[] {
  try {
    return familyNames();
  } catch {
    return [];
  }
}

export { hasSel };
