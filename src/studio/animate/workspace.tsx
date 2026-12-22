// Animate: a vector animation editor in the spirit of the classic Flash authoring tool — tools on
// the left, the stage, the timeline below, Properties / Library / Actions on the right, symbols
// (graphics, movie clips, buttons) edited in place, classic and shape tweens, motion guides,
// masks, onion skins, frame scripts in JavaScript, Test, SWF import and HTML export. Animations
// play in scenes (the Animation layer) and in the mixer.
import '../../styles/animate.css';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { AnimSymbol, Animation } from '../../shared/model';
import { makeLayer } from '../../shared/defs';
import { assetUrl } from '../../shared/api';
import { frameCount } from '../../engine/anim/timeline';
import { newAnimation, uniqueName } from '../../engine/anim/edit';
import { createPlayer, isAS3, assetFor, type AnyPlayer } from '../../engine/anim/players';
import { typing } from '../../engine/as3/player';
import { Field, Modal, Num, Select, Text, Color, confirmBox, errorToast, toast } from '../../ui/kit';
import { assetsOf, doc, scene, update, workspace } from '../state';
import {
  animId, animations, copySelection, currentAnim, currentTimeline, deleteSelection, enterSymbol, exitLevel, fillColor, frame, frameSel, groups, hasClipboard, levels,
  openAnimation, panel, pasteElements, sel, selectedItems, stopPlaying, strokeColor, symbolLevel, testing, togglePlay, tool, view, type Tool,
  camView, showHints, onion, loopPlay, playing as playingNow,
} from './model';
import { Stage } from './stage';
import { MenuView, TimelinePanel, type Menu } from './timeline';
import { ExportMovieDialog } from './movie';
import { SidePanel, SymbolThumb, showActions } from './panels';
import {
  arrangeCmd, breakApartCmd, clearKeyframeCmd, convertToSymbolCmd, copyFramesCmd, distributeCmd, groupCmd, insertFramesCmd, keyframeCmd, moveElements, newSymbolCmd, pasteFramesCmd,
  removeFramesCmd, selectAllFrames, ungroupCmd, addCameraCmd, addLayerCmd, addMotionGuide, addShapeHintCmd, clearFramesCmd, removeShapeHintsCmd, reverseCmd, tweenCmd,
} from './commands';
import { redo, undo } from '../state';
import { importReport, importSwfAsset, importSwfDialog, importing } from './swf-import';
import { exportHtml } from './export';
import { openInAnimate } from '../open-in';

const TOOLS: [Tool, string, string, string][] = [
  ['select', '➤', 'Selection', 'V'],
  ['subselect', '▷', 'Subselection: points and handles of paths', 'A'],
  ['transform', '⤡', 'Free transform: scale, rotate, skew', 'Q'],
  ['pen', '✒', 'Pen: click for corners, drag for curves; click the first point to close', 'P'],
  ['text', 'T', 'Text', 'T'],
  ['line', '╱', 'Line', 'N'],
  ['rect', '▭', 'Rectangle (Shift: square, Alt: from the centre)', 'R'],
  ['oval', '◯', 'Oval (Shift: circle, Alt: from the centre)', 'O'],
  ['star', '★', 'PolyStar', ''],
  ['pencil', '✎', 'Pencil', 'Y'],
  ['brush', '🖌', 'Brush', 'B'],
  ['bucket', '◪', 'Paint bucket: fill colour', 'K'],
  ['ink', '◌', 'Ink bottle: stroke colour and width', 'S'],
  ['dropper', '⌖', 'Eyedropper: pick a colour', 'I'],
  ['eraser', '⌫', 'Eraser', 'E'],
  ['bone', '🦴', 'Bone: drag from one element to another to link them; then drag with Selection to pose (Alt: move freely)', 'M'],
  ['camera', '🎥', 'Camera: adds the camera layer; drag the stage to move the camera', 'C'],
  ['hand', '✋', 'Hand (or hold Space)', 'H'],
  ['zoom', '⌕', 'Zoom (Alt: out)', 'Z'],
];
const KEY_TOOL: Record<string, Tool> = Object.fromEntries(TOOLS.filter((t) => t[3]).map((t) => [t[3].toLowerCase(), t[0]]));

export function AnimateWorkspace() {
  const list = animations();
  const a = currentAnim();
  useEffect(() => {
    if (!a && list.length && !animId.value) openAnimation(list[0].id);
  }, [list.length]);
  // Media's "Edit in Animate".
  useEffect(() => {
    const id = openInAnimate.value;
    if (!id) return;
    openInAnimate.value = '';
    const as = doc.value?.assets[id];
    if (as) importSwfAsset(as).catch(errorToast);
  }, [openInAnimate.value]);
  return (
    <>
      {a ? <Editor key={a.id} /> : <NoAnimation />}
      {importing.value && <div class="an-busy">{importing.value}</div>}
      {importReport.value && <ImportReportDialog />}
    </>
  );
}

function ImportReportDialog() {
  const r = importReport.value!;
  return (
    <Modal title={`Imported “${r.name}”`} onClose={() => (importReport.value = null)} actions={<button class="primary" onClick={() => (importReport.value = null)}>OK</button>}>
      <p>{r.frames} frames, {r.symbols} symbols, {r.media} pictures and sounds (now in Media). The original movie is kept too: the SWF layer plays it exactly as it was.</p>
      {r.notes.length > 0 ? (
        <>
          <p class="muted">Not carried over:</p>
          <ul class="small">{r.notes.map((n) => <li key={n}>{n}</li>)}</ul>
        </>
      ) : <p class="muted">Everything in the movie was carried over.</p>}
    </Modal>
  );
}

function NoAnimation() {
  const [open, setOpen] = useState(false);
  const list = animations();
  const swfs = assetsOf('flash');
  return (
    <div class="empty" style={{ maxWidth: '820px', margin: '40px auto', textAlign: 'left' }}>
      <h2>Animations</h2>
      <p>Draw and animate with symbols, tweens, motion guides and masks; make buttons and interactive movies with frame scripts. Animations play in scenes (the Animation layer) and in the mixer, and export as a web page. Flash movies (.swf) can be imported to edit, or played as they are with the SWF layer.</p>
      <div class="row" style={{ gap: '8px', margin: '12px 0' }}>
        <button class="primary" onClick={() => setOpen(true)}>New animation…</button>
        <button onClick={() => importSwfDialog().catch(errorToast)}>Import a SWF…</button>
      </div>
      {list.length > 0 && (
        <div class="an-cards">
          {list.map((x) => (
            <button key={x.id} class="card" onClick={() => openAnimation(x.id)}>
              <SymbolThumb a={x} sym={null} w={180} h={100} />
              <b>{x.name}</b>
              <span class="small muted">{x.width} × {x.height} · {frameCount(x.timeline)} frames · {x.fps} fps</span>
            </button>
          ))}
        </div>
      )}
      {swfs.length > 0 && (
        <>
          <h3>Flash movies in this exhibit</h3>
          {swfs.map((s) => (
            <div class="row" key={s.id} style={{ gap: '8px', marginBottom: '4px' }}>
              <span class="grow">{s.name}</span>
              <button class="small" onClick={() => importSwfAsset(s).catch(errorToast)}>Make an editable copy</button>
            </div>
          ))}
        </>
      )}
      {open && <NewAnimation onClose={() => setOpen(false)} />}
    </div>
  );
}

function NewAnimation(p: { onClose: () => void }) {
  const s = scene.value;
  const [name, setName] = useState(uniqueName(animations().map((a) => a.name), 'Animation', true));
  const [size, setSize] = useState(s ? `${s.width}x${s.height}` : '1280x720');
  const [w, setW] = useState(s?.width ?? 1280);
  const [h, setH] = useState(s?.height ?? 720);
  const [fps, setFps] = useState(24);
  const [bg, setBg] = useState('#ffffff');
  const presets: [string, string][] = [
    ...(s ? [[`${s.width}x${s.height}`, `Like the scene “${s.name}” (${s.width} × ${s.height})`] as [string, string]] : []),
    ['1280x720', 'HD 1280 × 720'], ['1920x1080', 'Full HD 1920 × 1080'], ['1080x1920', 'Portrait 1080 × 1920'], ['800x600', '800 × 600'], ['550x400', '550 × 400 (classic)'], ['custom', 'Custom'],
  ];
  const make = () => {
    const [pw, ph] = size === 'custom' ? [w, h] : size.split('x').map(Number);
    const a = newAnimation(name.trim() || 'Animation', pw, ph, fps);
    a.background = bg;
    update((d) => void (d.animations ??= []).push(a));
    openAnimation(a.id);
    p.onClose();
  };
  return (
    <Modal title="New animation" onClose={p.onClose} actions={<><button onClick={p.onClose}>Cancel</button><button class="primary" onClick={make}>Create</button></>}>
      <Field label="Name"><Text value={name} onChange={setName} live /></Field>
      <Field label="Size"><Select value={size} onChange={setSize} options={presets} /></Field>
      {size === 'custom' && (
        <div class="grid2">
          <Field label="Width"><Num value={w} min={16} max={8192} step={1} onChange={setW} /></Field>
          <Field label="Height"><Num value={h} min={16} max={8192} step={1} onChange={setH} /></Field>
        </div>
      )}
      <div class="grid2">
        <Field label="Frame rate (fps)"><Num value={fps} min={1} max={120} step={1} onChange={setFps} /></Field>
        <Field label="Stage colour"><Color value={bg} onChange={setBg} /></Field>
      </div>
    </Modal>
  );
}

function Editor() {
  const a = currentAnim()!;
  const [convert, setConvert] = useState(false);
  const [newSym, setNewSym] = useState(false);
  const [exporting, setExporting] = useState<'movie' | 'image' | null>(null);
  const [menu, setMenu] = useState<Menu | null>(null);
  useShortcuts(setConvert, setNewSym);
  // The Camera tool works on the camera layer (made when there is none).
  useEffect(() => {
    if (tool.value === 'camera') addCameraCmd();
  }, [tool.value]);
  useEffect(() => () => stopPlaying(), []);
  const lv = symbolLevel();
  const list = animations();
  const zoom = view.value.zoom;
  const addToScene = () => {
    const s = scene.value;
    if (!s) return toast('Open a scene first (Screens)', 'error');
    const l = makeLayer('animation', 0, 0);
    const fit = Math.min(s.width / a.width, s.height / a.height, 1);
    Object.assign(l, { name: a.name, w: Math.round(a.width * fit), h: Math.round(a.height * fit), x: Math.round((s.width - a.width * fit) / 2), y: Math.round((s.height - a.height * fit) / 2) });
    l.props.animation = a.id;
    update((d) => void d.scenes.find((x) => x.id === s.id)?.layers.push(l));
    toast(`Added to the scene “${s.name}”`, 'ok');
  };
  const remove = async () => {
    if (!(await confirmBox(`Delete the animation “${a.name}”?`, 'Scenes and mixer clips that play it will show nothing.', 'Delete', true))) return;
    const id = a.id;
    update((d) => void (d.animations = (d.animations ?? []).filter((x) => x.id !== id)));
    const next = animations()[0];
    if (next) openAnimation(next.id);
    else animId.value = '';
  };
  const openMenu = (e: MouseEvent, name: string) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    setMenu({ x: r.left, y: r.bottom + 2, items: menuItems(name, a, { convert: () => setConvert(true), newSym: () => setNewSym(true), exportMovie: () => setExporting('movie'), exportImage: () => setExporting('image'), addToScene }) });
  };
  return (
    <div class="an-ws">
      <div class="an-top">
        <span class="an-menubar">
          {['File', 'Edit', 'View', 'Insert', 'Modify', 'Control'].map((m) => <button key={m} class="small ghost" onClick={(e) => openMenu(e as unknown as MouseEvent, m)}>{m}</button>)}
        </span>
        <span class="sep" />
        <select value={a.id} onChange={(e) => openAnimation(e.currentTarget.value)} title="Animation">
          {list.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
        </select>
        <button class="small" onClick={() => { animId.value = ''; }} title="All animations">All…</button>
        <span class="sep" />
        <button class="small" onClick={() => importSwfDialog().catch(errorToast)} title="Make an editable animation from a Flash movie">Import SWF…</button>
        <button class="small" onClick={() => exportHtml(a).catch(errorToast)} title="A web page that plays this animation on its own">Export HTML…</button>
        <button class="small" onClick={addToScene} title="Add an Animation layer that plays it to the current scene">Add to scene</button>
        <button class="small danger" onClick={remove} title="Delete this animation">Delete</button>
        <span class="grow" />
        <select value={String(zoom)} onChange={(e) => { const z = Number(e.currentTarget.value); view.value = z ? { zoom: z, x: a.width / 2, y: a.height / 2 } : { zoom: 0, x: 0, y: 0 }; }} title="Zoom (Ctrl+= / Ctrl+-, Ctrl+0 fits)">
          <option value="0">Fit</option>
          {[0.25, 0.5, 1, 2, 4, 8].map((z) => <option key={z} value={String(z)}>{z * 100}%</option>)}
          {zoom && ![0.25, 0.5, 1, 2, 4, 8].includes(zoom) ? <option value={String(zoom)}>{Math.round(zoom * 100)}%</option> : null}
        </select>
        <button class="primary small" onClick={() => (testing.value = true)} title="Test the movie: scripts and buttons work (Ctrl+Enter)">▶ Test</button>
      </div>
      <div class="an-editbar">
        <button class={`crumb ${!lv && !groups.value ? 'active' : ''}`} onClick={() => exitLevel(true)}>▤ {a.name}</button>
        {levels.value.map((l, i) => {
          const s = a.library.find((x) => x.id === l.symbol);
          return (
            <span key={i}>
              <span class="muted"> › </span>
              <button class={`crumb ${i === levels.value.length - 1 && !groups.value ? 'active' : ''}`} onClick={() => { while (levels.value.length > i + 1 || groups.value) exitLevel(); }}>
                {s?.kind === 'movieclip' ? '▣' : s?.kind === 'button' ? '◉' : '◆'} {s?.name ?? '?'}
              </button>
            </span>
          );
        })}
        {groups.value && <span><span class="muted"> › </span><button class="crumb active">▦ Group</button></span>}
        <span class="grow" />
        {lv && <span class="small muted">{lv.path ? 'Editing in place' : 'Editing the symbol'} · Esc goes back</span>}
      </div>
      <div class="an-main">
        <ToolColumn />
        <div class="an-center">
          <Stage />
          <TimelinePanel onActions={showActions} />
        </div>
        <SidePanel />
      </div>
      {convert && <ConvertDialog onClose={() => setConvert(false)} />}
      {newSym && <NewSymbolDialog onClose={() => setNewSym(false)} />}
      {testing.value && <TestMovie a={a} onClose={() => (testing.value = false)} />}
      {exporting && <ExportMovieDialog a={a} image={exporting === 'image'} onClose={() => setExporting(null)} />}
      {menu && <MenuView menu={menu} onClose={() => setMenu(null)} />}
    </div>
  );
}

/** The menus along the top (the same commands as the shortcuts, panels and context menus). */
function menuItems(name: string, a: Animation, o: { convert: () => void; newSym: () => void; exportMovie: () => void; exportImage: () => void; addToScene: () => void }): Menu['items'] {
  const on = (v: boolean, label: string) => `${v ? '✓' : '\u2003'} ${label}`;
  const tlEnd = () => {
    const tl = currentTimeline();
    return tl ? frameCount(tl) - 1 : 0;
  };
  switch (name) {
    case 'File':
      return [
        ['All animations…', () => void (animId.value = '')],
        ['Import SWF…', () => importSwfDialog().catch(errorToast)],
        null,
        ['Export Movie…', o.exportMovie, 'GIF, video, PNG, sprite sheet'],
        ['Export Image…', o.exportImage, 'PNG, JPEG'],
        ['Export HTML page…', () => exportHtml(a).catch(errorToast)],
        null,
        ['Add to scene', o.addToScene],
        ['Test Movie', () => void (testing.value = true), 'Ctrl+Enter'],
      ];
    case 'Edit':
      return [
        ['Undo', undo, 'Ctrl+Z'],
        ['Redo', redo, 'Ctrl+Shift+Z'],
        null,
        ['Cut', () => copySelection(true), 'Ctrl+X'],
        ['Copy', () => copySelection(false), 'Ctrl+C'],
        ['Paste in Center', () => hasClipboard() && pasteElements([10, 10]), 'Ctrl+V'],
        ['Paste in Place', () => hasClipboard() && pasteElements(null), 'Ctrl+Shift+V'],
        ['Duplicate', () => { copySelection(false); pasteElements([10, 10]); }, 'Ctrl+D'],
        ['Clear', deleteSelection, 'Delete'],
        null,
        ['Select All', selectAll, 'Ctrl+A'],
        ['Deselect All', () => void (sel.value = []), 'Ctrl+Shift+A'],
        null,
        ['Cut Frames', () => copyFramesCmd(true), 'Ctrl+Alt+X'],
        ['Copy Frames', () => copyFramesCmd(false), 'Ctrl+Alt+C'],
        ['Paste Frames', () => pasteFramesCmd(false), 'Ctrl+Alt+V'],
        ['Clear Frames', clearFramesCmd],
        ['Remove Frames', removeFramesCmd, 'Shift+F5'],
        ['Select All Frames', selectAllFrames, 'Ctrl+Alt+A'],
        null,
        ['Edit Symbols', () => {
          if (levels.value.length) return exitLevel(true);
          const tl = currentTimeline();
          const it = tl ? selectedItems(a, tl)[0] : null;
          if (it?.el.kind === 'instance') enterSymbol(it.el.symbol, null);
        }, 'Ctrl+E'],
      ];
    case 'View':
      return [
        ['Zoom In', () => zoomBy(2), 'Ctrl+='],
        ['Zoom Out', () => zoomBy(0.5), 'Ctrl+-'],
        ['Fit in Window', () => void (view.value = { zoom: 0, x: 0, y: 0 }), 'Ctrl+0'],
        ['100%', () => void (view.value = { zoom: 1, x: a.width / 2, y: a.height / 2 })],
        null,
        [on(camView.value, 'Through the Camera'), () => void (camView.value = !camView.value)],
        [on(showHints.value, 'Show Shape Hints'), () => void (showHints.value = !showHints.value), 'Ctrl+Alt+H'],
        [on(onion.value, 'Onion Skin'), () => void (onion.value = !onion.value)],
      ];
    case 'Insert':
      return [
        ['New Symbol…', o.newSym, 'Ctrl+F8'],
        null,
        ['Create Classic Tween', () => tweenCmd('classic')],
        ['Create Shape Tween', () => tweenCmd('shape')],
        ['Remove Tween', () => tweenCmd(null)],
        null,
        ['Layer', () => addLayerCmd('normal')],
        ['Mask Layer', () => addLayerCmd('mask')],
        ['Classic Motion Guide', addMotionGuide],
        ['Camera', addCameraCmd],
        null,
        ['Frame', insertFramesCmd, 'F5'],
        ['Keyframe', () => keyframeCmd(false), 'F6'],
        ['Blank Keyframe', () => keyframeCmd(true), 'F7'],
        ['Clear Keyframe', clearKeyframeCmd, 'Shift+F6'],
      ];
    case 'Modify':
      return [
        ['Convert to Symbol…', () => sel.value.length ? o.convert() : toast('Select something first', 'error'), 'F8'],
        ['Break Apart', breakApartCmd, 'Ctrl+B'],
        ['Group', groupCmd, 'Ctrl+G'],
        ['Ungroup', ungroupCmd, 'Ctrl+Shift+G'],
        null,
        ['Bring to Front', () => arrangeCmd('front'), 'Ctrl+Shift+↑'],
        ['Bring Forward', () => arrangeCmd('forward'), 'Ctrl+↑'],
        ['Send Backward', () => arrangeCmd('backward'), 'Ctrl+↓'],
        ['Send to Back', () => arrangeCmd('back'), 'Ctrl+Shift+↓'],
        ['Distribute', distributeCmd, 'Ctrl+Shift+D'],
        null,
        ['Add Shape Hint', () => void (addShapeHintCmd() || toast('Shape hints go on the first or last keyframe of a shape tween', 'error')), 'Ctrl+Shift+H'],
        ['Remove All Hints', removeShapeHintsCmd],
        null,
        ['Reverse Frames', reverseCmd],
      ];
    case 'Control':
      return [
        [playingNow.value ? 'Stop' : 'Play', togglePlay, 'Enter'],
        ['Rewind', () => { stopPlaying(); frame.value = 0; }, 'Home'],
        ['Go to End', () => { stopPlaying(); frame.value = tlEnd(); }, 'End'],
        ['Step Forward One Frame', () => { stopPlaying(); frame.value = frame.value + 1; }, '.'],
        ['Step Backward One Frame', () => { stopPlaying(); frame.value = Math.max(0, frame.value - 1); }, ','],
        [on(loopPlay.value, 'Loop Playback'), () => void (loopPlay.value = !loopPlay.value)],
        null,
        ['Test Movie', () => void (testing.value = true), 'Ctrl+Enter'],
      ];
  }
  return [];
}

function ToolColumn() {
  return (
    <div class="an-tools">
      {TOOLS.map(([id, icon, title, key]) => (
        <button key={id} class={`an-tool ${tool.value === id ? 'active' : ''}`} title={`${title}${key ? ` (${key})` : ''}`} onClick={() => (tool.value = id)}>{icon}</button>
      ))}
      <div class="an-wells" title="Stroke and fill colours (X swaps)">
        <label class="an-well stroke" style={{ borderColor: strokeColor.value || 'transparent' }}>
          <input type="color" value={/^#[0-9a-f]{6}$/i.test(strokeColor.value) ? strokeColor.value : '#000000'} onInput={(e) => (strokeColor.value = e.currentTarget.value)} />
        </label>
        <label class="an-well fill" style={{ background: fillColor.value || 'transparent' }}>
          <input type="color" value={/^#[0-9a-f]{6}$/i.test(fillColor.value) ? fillColor.value : '#000000'} onInput={(e) => (fillColor.value = e.currentTarget.value)} />
        </label>
      </div>
    </div>
  );
}

function ConvertDialog(p: { onClose: () => void }) {
  const a = currentAnim()!;
  const [name, setName] = useState(uniqueName(a.library.map((s) => s.name), 'Symbol', true));
  const [kind, setKind] = useState<AnimSymbol['kind']>('movieclip');
  const [reg, setReg] = useState<[number, number]>([0.5, 0.5]);
  const ok = () => {
    convertToSymbolCmd(name.trim() || 'Symbol', kind, reg);
    p.onClose();
  };
  return (
    <Modal title="Convert to symbol" onClose={p.onClose} actions={<><button onClick={p.onClose}>Cancel</button><button class="primary" onClick={ok}>OK</button></>}>
      <Field label="Name"><Text value={name} onChange={setName} live /></Field>
      <Field label="Type"><Select value={kind} onChange={setKind} options={[['movieclip', 'Movie clip'], ['graphic', 'Graphic'], ['button', 'Button']]} /></Field>
      <Field label="Registration point" hint="The symbol's 0, 0: what it turns and scales around">
        <div class="an-reg">
          {[0, 0.5, 1].map((y) => [0, 0.5, 1].map((x) => (
            <button key={`${x}${y}`} class={reg[0] === x && reg[1] === y ? 'active' : ''} onClick={() => setReg([x, y])} />
          )))}
        </div>
      </Field>
    </Modal>
  );
}

function NewSymbolDialog(p: { onClose: () => void }) {
  const a = currentAnim()!;
  const [name, setName] = useState(uniqueName(a.library.map((s) => s.name), 'Symbol', true));
  const [kind, setKind] = useState<AnimSymbol['kind']>('movieclip');
  const ok = () => {
    const id = newSymbolCmd(name.trim() || 'Symbol', kind);
    p.onClose();
    if (id) enterSymbol(id, null);
  };
  return (
    <Modal title="New symbol" onClose={p.onClose} actions={<><button onClick={p.onClose}>Cancel</button><button class="primary" onClick={ok}>OK</button></>}>
      <Field label="Name"><Text value={name} onChange={setName} live /></Field>
      <Field label="Type"><Select value={kind} onChange={setKind} options={[['movieclip', 'Movie clip'], ['graphic', 'Graphic'], ['button', 'Button']]} /></Field>
    </Modal>
  );
}

// ---------------------------------------------------------------- keyboard

function useShortcuts(convert: (v: boolean) => void, newSym: (v: boolean) => void) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (workspace.value !== 'animate' || testing.value) return;
      const target = e.target as HTMLElement;
      if (target?.closest?.('input,textarea,select,[contenteditable]') || document.querySelector('.modal-back')) return;
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key;
      const lower = key.toLowerCase();
      const done = () => {
        e.preventDefault();
        e.stopPropagation();
      };
      // Function keys: the timeline and symbols.
      if (key === 'F5') return done(), e.shiftKey ? removeFramesCmd() : insertFramesCmd();
      if (key === 'F6') return done(), e.shiftKey ? clearKeyframeCmd() : keyframeCmd(false);
      if (key === 'F7') return done(), keyframeCmd(true);
      if (key === 'F8') return done(), mod ? newSym(true) : sel.value.length && convert(true);
      if (key === 'F9') return done(), showActions();
      if (mod && key === 'F3') return done(), (panel.value = 'props');
      if (mod && lower === 'l') return done(), (panel.value = 'library');
      if (key === 'Enter' && mod) return done(), (testing.value = true);
      if (key === 'Enter') return done(), togglePlay();
      if (key === ',' || key === '<') return done(), stopPlaying(), (frame.value = Math.max(0, frame.value - 1));
      if (key === '.' || key === '>') return done(), stopPlaying(), (frame.value = frame.value + 1);
      if (key === 'Home') return done(), stopPlaying(), (frame.value = 0);
      if (key === 'End') {
        const tl = currentTimeline();
        return done(), stopPlaying(), (frame.value = tl ? frameCount(tl) - 1 : 0);
      }
      if (key === 'Escape') {
        if (sel.value.length) return done(), (sel.value = []);
        if (groups.value || levels.value.length) return done(), exitLevel();
        frameSel.value = null;
        return;
      }
      if (key === 'Delete' || key === 'Backspace') return done(), deleteSelection();
      // Frames with Ctrl+Alt (copy, cut, paste, select all).
      if (mod && e.altKey) {
        if (lower === 'h') return done(), (showHints.value = !showHints.value);
        if (lower === 'c') return done(), copyFramesCmd(false);
        if (lower === 'x') return done(), copyFramesCmd(true);
        if (lower === 'v') return done(), pasteFramesCmd(false);
        if (lower === 'a') return done(), selectAllFrames();
      }
      if (mod) {
        if (lower === 'h' && e.shiftKey) return done(), void (addShapeHintCmd() || toast('Shape hints go on the first or last keyframe of a shape tween', 'error'));
        if (lower === 'g') return done(), e.shiftKey ? ungroupCmd() : groupCmd();
        if (lower === 'b') return done(), breakApartCmd();
        if (lower === 'c') return done(), copySelection(false);
        if (lower === 'x') return done(), copySelection(true);
        if (lower === 'v') {
          if (!hasClipboard()) return;
          // Ctrl+V pastes a little to the side (so the copy is seen), Ctrl+Shift+V in place.
          return done(), pasteElements(e.shiftKey ? null : [10, 10]);
        }
        if (lower === 'd' && e.shiftKey) return done(), distributeCmd();
        if (lower === 'd') {
          done();
          copySelection(false);
          return pasteElements([10, 10]);
        }
        if (lower === 'a') {
          done();
          if (e.shiftKey) return (sel.value = []);
          return selectAll();
        }
        if (lower === 'e') {
          done();
          if (levels.value.length) return exitLevel(true);
          const a = currentAnim();
          const tl = currentTimeline();
          const it = a && tl ? selectedItems(a, tl)[0] : null;
          if (it?.el.kind === 'instance') enterSymbol(it.el.symbol, null);
          return;
        }
        if (key === 'ArrowUp') return done(), arrangeCmd(e.shiftKey ? 'front' : 'forward');
        if (key === 'ArrowDown') return done(), arrangeCmd(e.shiftKey ? 'back' : 'backward');
        if (key === '=' || key === '+') return done(), zoomBy(2);
        if (key === '-') return done(), zoomBy(0.5);
        if (key === '0') return done(), (view.value = { zoom: 0, x: 0, y: 0 });
        return;
      }
      if (key.startsWith('Arrow') && sel.value.length) {
        done();
        const n = e.shiftKey ? 10 : 1;
        const d: [number, number] = key === 'ArrowLeft' ? [-n, 0] : key === 'ArrowRight' ? [n, 0] : key === 'ArrowUp' ? [0, -n] : [0, n];
        const a = currentAnim();
        const tl = currentTimeline();
        if (!a || !tl) return;
        return moveElements(new Map(selectedItems(a, tl).map((it) => [`${it.layer.id}/${it.el.id}`, d])), 'nudge');
      }
      if (lower === 'x' && !e.altKey) {
        const s = strokeColor.value;
        strokeColor.value = fillColor.value;
        fillColor.value = s;
        return done();
      }
      const t = KEY_TOOL[lower];
      if (t && !e.altKey) return done(), (tool.value = t);
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, []);
}

function zoomBy(f: number) {
  const a = currentAnim();
  if (!a) return;
  const v = view.value;
  const z = v.zoom > 0 ? v.zoom : 1;
  view.value = { zoom: Math.max(0.05, Math.min(32, z * f)), x: v.zoom > 0 ? v.x : a.width / 2, y: v.zoom > 0 ? v.y : a.height / 2 };
}

function selectAll() {
  const tl = currentTimeline();
  const a = currentAnim();
  if (!tl || !a) return;
  const out: { layer: string; id: string }[] = [];
  for (const l of tl.layers) {
    if (!l.visible || l.locked) continue;
    const g = groups.value;
    if (g && g.layer !== l.id) continue;
    const k = l.keyframes.find((x) => x.at <= frame.value && frame.value < x.at + x.duration);
    if (!k) continue;
    for (const el of k.elements) out.push({ layer: l.id, id: el.id });
  }
  sel.value = out;
}

// ---------------------------------------------------------------- Test

function TestMovie(p: { a: Animation; onClose: () => void }) {
  const [out, setOut] = useState<string[]>([]);
  const [paused, setPaused] = useState(false);
  const [info, setInfo] = useState('');
  const canvas = useRef<HTMLCanvasElement>(null);
  const holder = useRef<AnyPlayer | null>(null);
  const log = (s: string) => setOut((o) => [...o.slice(-199), s]);
  useEffect(() => {
    const c = canvas.current;
    if (!c) return;
    const a = p.a;
    const pics = new Map<string, HTMLImageElement | null>();
    const sounds = new Map<string, HTMLAudioElement>();
    const player = createPlayer(a, {
      image: (asset) => {
        if (!pics.has(asset)) {
          pics.set(asset, null);
          const as = doc.value?.assets[asset];
          if (as) {
            const img = new Image();
            img.onload = () => pics.set(asset, img);
            img.src = assetUrl(as);
          }
        }
        return pics.get(asset) ?? null;
      },
      vars: () => ({}),
      sound: (asset) => {
        const as = doc.value?.assets[asset];
        if (!as) return;
        let el = sounds.get(asset);
        if (!el) {
          el = new Audio(assetUrl(as));
          sounds.set(asset, el);
        }
        el.currentTime = 0;
        el.play().catch(() => {});
      },
      emit: (n, v) => log(`exhibit.emit(${JSON.stringify(n)}${v === null || v === undefined ? '' : `, ${JSON.stringify(v)}`})`),
      set: (n, v) => log(`exhibit.set(${JSON.stringify(n)}, ${JSON.stringify(v)})`),
      act: (actions) => log(`exhibit.act(${JSON.stringify(actions)})`),
      talks: () => true,
      trace: (t) => log(t),
      error: (t) => log(`✗ ${t}`),
      resolve: (url) => {
        const as = assetFor(doc.value?.assets, url);
        return as ? assetUrl(as) : null;
      },
      open: (url) => log(`navigateToURL(${url})`),
    }, { loop: true, autoplay: true, scripts: true });
    if (isAS3(player)) for (const m of player.messages) if (m.includes('Warning')) log(m);
    holder.current = player;
    // Tests drive the player from outside.
    (window as any).__animTest = player;
    let last = performance.now();
    let raf = 0;
    const ctx = c.getContext('2d')!;
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      const dt = (now - last) / 1000;
      last = now;
      player.update(dt);
      const dpr = window.devicePixelRatio || 1;
      const box = c.getBoundingClientRect();
      const W = Math.round(box.width * dpr), H = Math.round(box.height * dpr);
      if (c.width !== W || c.height !== H) {
        c.width = W;
        c.height = H;
      }
      const s = Math.min(W / a.width, H / a.height);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, W, H);
      ctx.setTransform(s, 0, 0, s, (W - a.width * s) / 2, (H - a.height * s) / 2);
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, a.width, a.height);
      ctx.clip();
      player.draw(ctx);
      ctx.restore();
      setInfo(`frame ${player.frame + 1} / ${frameCount(a.timeline)}${player.playing ? '' : ' (stopped)'}`);
    };
    raf = requestAnimationFrame(loop);
    const toAnim = (e: PointerEvent): [number, number] => {
      const r = c.getBoundingClientRect();
      const W = r.width, H = r.height;
      const s = Math.min(W / a.width, H / a.height);
      return [(e.clientX - r.left - (W - a.width * s) / 2) / s, (e.clientY - r.top - (H - a.height * s) / 2) / s];
    };
    const ev = (type: 'down' | 'move' | 'up' | 'cancel') => (e: PointerEvent) => {
      const [x, y] = toAnim(e);
      if (isAS3(player)) {
        if (type === 'down') c.focus();
        player.pointer(type, x, y, { id: e.pointerId, touch: e.pointerType === 'touch', shift: e.shiftKey, ctrl: e.ctrlKey, alt: e.altKey });
        c.style.cursor = player.cursor || 'default';
        return;
      }
      const took = player.pointer(type, x, y);
      c.style.cursor = type === 'move' && took ? 'pointer' : 'default';
    };
    const key = (e: KeyboardEvent) => {
      // Escape still closes Test.
      if (!isAS3(player) || e.key === 'Escape') return;
      e.stopPropagation();
      const used = player.key(e.type === 'keydown' ? 'down' : 'up', { key: e.key, code: e.code, shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey, alt: e.altKey, location: e.location });
      if (used || typing(player) || ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', ' '].includes(e.key)) e.preventDefault();
    };
    const wheel = (e: WheelEvent) => {
      if (!isAS3(player)) return;
      e.preventDefault();
      player.wheel(e.deltaY);
    };
    const handlers: [string, (e: any) => void][] = [['pointerdown', ev('down')], ['pointermove', ev('move')], ['pointerup', ev('up')], ['pointercancel', ev('cancel')], ['keydown', key], ['keyup', key], ['wheel', wheel]];
    for (const [n, h] of handlers) c.addEventListener(n, h as any);
    c.tabIndex = 0;
    setTimeout(() => c.focus(), 50);
    return () => {
      cancelAnimationFrame(raf);
      for (const [n, h] of handlers) c.removeEventListener(n, h as any);
      for (const s of sounds.values()) s.pause();
      if (isAS3(player)) player.dispose();
      delete (window as any).__animTest;
    };
  }, []);
  return (
    <Modal title={`Test: ${p.a.name}`} onClose={p.onClose} wide actions={
      <>
        <span class="small muted grow">{info}</span>
        <button onClick={() => { holder.current?.reset(); setOut([]); }}>Restart</button>
        <button onClick={() => { const pl = holder.current; if (!pl) return; if (paused) pl.play(); else pl.pause(); setPaused(!paused); }}>{paused ? 'Play' : 'Pause'}</button>
        <button class="primary" onClick={p.onClose}>Close</button>
      </>
    }>
      <div class="an-test">
        <canvas ref={canvas} style={{ aspectRatio: `${p.a.width} / ${p.a.height}` }} />
        <div class="an-output">
          <div class="small muted">Output (trace, exhibit calls, errors) — nothing is sent to the exhibit while testing.</div>
          {out.map((l, i) => <div key={i} class={l.startsWith('✗') ? 'err' : ''}>{l}</div>)}
        </div>
      </div>
    </Modal>
  );
}

