// Sketch workspace: creative coding with p5.js, laid out like the p5.js web editor — files, the code, a live
// preview that takes the mouse and keys, and a console. Play (Ctrl+Enter) runs the sketch, Stop ends it,
// Auto-refresh runs it again when the code changes. Sketches play in scenes (the Sketch layer) and the mixer.

import '../../styles/animate.css';
import '../../styles/sketch.css';
import { useEffect, useRef, useState } from 'preact/hooks';
import { signal } from '@preact/signals';
import type { Sketch, SketchFile } from '../../shared/model';
import { newId } from '../../shared/model';
import { makeLayer } from '../../shared/defs';
import { assetUrl, saveFile } from '../../shared/api';
import { Check, Modal, confirmBox, errorToast, promptBox, toast } from '../../ui/kit';
import { doc, scene, update } from '../state';
import { CodeEditor } from '../animate/actionscript';
import { importFiles } from '../media-import';
import { assetFor } from '../../engine/anim/players';
import { startSketch, syntaxError, type SketchLog, type SketchRun } from '../../engine/sketch/runtime';
import { BLANK, EXAMPLES } from './examples';
import p5MinUrl from 'p5/lib/p5.min.js?url';

const sketchId = signal('');
const fileName = signal('sketch.js');
const logs = signal<SketchLog[]>([]);
const running = signal(false);

function sketches(): Sketch[] {
  return doc.value?.sketches ?? [];
}

function current(): Sketch | null {
  const list = sketches();
  return list.find((s) => s.id === sketchId.value) ?? list[0] ?? null;
}

function changeSketch(id: string, fn: (s: Sketch) => void, key = '') {
  update((d) => {
    const s = d.sketches?.find((x) => x.id === id);
    if (s) fn(s);
  }, key);
}

function addLog(e: SketchLog) {
  const list = logs.value.length > 500 ? logs.value.slice(-400) : logs.value;
  logs.value = [...list, e];
}

export function newSketch(name: string, files: SketchFile[] = [BLANK]): Sketch {
  const s: Sketch = { id: newId('SK'), name, files: files.map((f) => ({ ...f })), autoRefresh: false };
  update((d) => void (d.sketches ??= []).push(s));
  sketchId.value = s.id;
  fileName.value = 'sketch.js';
  logs.value = [];
  return s;
}

const uniqueName = (base: string) => {
  const names = new Set(sketches().map((s) => s.name));
  if (!names.has(base)) return base;
  for (let i = 2; ; i++) if (!names.has(`${base} ${i}`)) return `${base} ${i}`;
};

export function SketchWorkspace() {
  const s = current();
  if (!s) return <NoSketch />;
  return <Editor key={s.id} s={s} />;
}

function NoSketch() {
  return (
    <div class="empty" style={{ maxWidth: '860px', margin: '40px auto', textAlign: 'left' }}>
      <h2>Sketches</h2>
      <p>Creative coding with p5.js: draw with code, animate, react to touch, the mouse and keys, read data and talk to the exhibit. Sketches play in scenes (the Sketch layer) and as mixer clips. Code written for the p5.js editor runs here as it is.</p>
      <div class="row" style={{ gap: '8px', margin: '12px 0' }}>
        <button class="primary" onClick={() => newSketch(uniqueName('Sketch'))}>New sketch</button>
      </div>
      <h3>Start from an example</h3>
      <ExampleCards onPick={(ex) => newSketch(uniqueName(ex.name), ex.files)} />
    </div>
  );
}

function ExampleCards(p: { onPick: (ex: (typeof EXAMPLES)[number]) => void }) {
  const groups = [...new Set(EXAMPLES.map((e) => e.group))];
  return (
    <div>
      {groups.map((g) => (
        <div key={g}>
          <div class="sk-group">{g}</div>
          <div class="sk-cards">
            {EXAMPLES.filter((e) => e.group === g).map((ex) => (
              <button key={ex.name} class="card" onClick={() => p.onPick(ex)}>
                <b>{ex.name}</b>
                <span class="small muted">{ex.about}</span>
              </button>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

function Editor(p: { s: Sketch }) {
  const s = p.s;
  const preview = useRef<HTMLDivElement>(null);
  const run = useRef<SketchRun | null>(null);
  const [jump, setJump] = useState<number | null>(null);
  const [examples, setExamples] = useState(false);
  const [syntax, setSyntax] = useState<SketchLog | null>(null);
  /** The code that last ran: its errors are marked in the gutter only while the code is unchanged. */
  const ran = useRef('');
  const file = s.files.find((f) => f.name === fileName.value) ?? s.files.find((f) => f.name === 'sketch.js') ?? s.files[0];

  const stop = () => {
    run.current?.stop();
    run.current = null;
    running.value = false;
    if (preview.current) preview.current.replaceChildren();
  };
  const play = async () => {
    stop();
    const box = preview.current;
    if (!box) return;
    const latest = current();
    if (!latest) return;
    logs.value = [];
    running.value = true;
    ran.current = JSON.stringify(latest.files);
    try {
      run.current = await startSketch(latest, {
        asset: (name) => {
          const a = assetFor(doc.value?.assets, name);
          return a ? assetUrl(a) : null;
        },
        vars: () => Object.fromEntries((doc.value?.variables ?? []).map((v) => [v.name, v.value])),
        set: (name, value) => addLog({ kind: 'info', text: `exhibit.set('${name}', ${JSON.stringify(value)}) (in the exhibit this sets the variable)`, at: Date.now() }),
        emit: (name, value) => addLog({ kind: 'info', text: `exhibit.emit('${name}'${value === undefined ? '' : `, ${JSON.stringify(value)}`}) (in the exhibit this sends the event)`, at: Date.now() }),
        log: addLog,
      }, { container: box });
      if (!run.current.p) running.value = false;
    } catch (e) {
      running.value = false;
      errorToast(e);
    }
  };

  useEffect(() => () => stop(), []);
  // Auto-refresh: run again a moment after the code changes.
  const sig = JSON.stringify(s.files);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (!s.autoRefresh || !running.value) return;
    const t = setTimeout(() => void play(), 700);
    return () => clearTimeout(t);
  }, [sig]);
  // Syntax of the file being edited, checked as it is typed.
  useEffect(() => {
    if (!file || !/\.m?js$/i.test(file.name)) return setSyntax(null);
    let gone = false;
    const t = setTimeout(() => syntaxError(file.name, file.text).then((e) => !gone && setSyntax(e)), 250);
    return () => {
      gone = true;
      clearTimeout(t);
    };
  }, [file?.name, file?.text]);
  // Ctrl+Enter plays, Ctrl+Shift+Enter stops (as in the p5.js editor).
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.key !== 'Enter') return;
      e.preventDefault();
      if (e.shiftKey) stop();
      else void play();
    };
    window.addEventListener('keydown', k, true);
    return () => window.removeEventListener('keydown', k, true);
  }, []);

  const stale = ran.current !== JSON.stringify(s.files);
  const fileErrors = [...(syntax && syntax.file === file?.name ? [syntax] : []), ...(stale ? [] : logs.value.filter((l) => l.kind === 'error' && l.file === file?.name))]
    .map((l) => ({ line: l.line ?? 1, message: l.text }));

  const setText = (text: string) => file && changeSketch(s.id, (x) => {
    const f = x.files.find((y) => y.name === file.name);
    if (f) f.text = text;
  }, `sketch-${s.id}-${file.name}`);

  const addFile = async () => {
    const name = (await promptBox('New file', 'A name such as helpers.js, data.json, words.txt or shader.frag', 'helpers.js'))?.trim();
    if (!name) return;
    if (s.files.some((f) => f.name === name)) return toast('There is already a file with that name', 'error');
    changeSketch(s.id, (x) => void x.files.push({ name, text: '' }));
    fileName.value = name;
  };
  const renameFile = async () => {
    if (!file || file.name === 'sketch.js') return;
    const name = (await promptBox('Rename file', '', file.name))?.trim();
    if (!name || name === file.name) return;
    if (s.files.some((f) => f.name === name)) return toast('There is already a file with that name', 'error');
    changeSketch(s.id, (x) => {
      const f = x.files.find((y) => y.name === file.name);
      if (f) f.name = name;
    });
    fileName.value = name;
  };
  const deleteFile = async () => {
    if (!file || file.name === 'sketch.js' || !(await confirmBox(`Delete ${file.name}?`, 'Undo brings it back.'))) return;
    changeSketch(s.id, (x) => void (x.files = x.files.filter((f) => f.name !== file.name)));
    fileName.value = 'sketch.js';
  };
  const rename = async () => {
    const name = (await promptBox('Sketch name', '', s.name))?.trim();
    if (name) changeSketch(s.id, (x) => void (x.name = name));
  };
  const remove = async () => {
    if (!(await confirmBox(`Delete the sketch “${s.name}”?`, 'Scenes and mixer clips that play it will show nothing.', 'Delete', true))) return;
    stop();
    update((d) => void (d.sketches = (d.sketches ?? []).filter((x) => x.id !== s.id)));
    sketchId.value = sketches()[0]?.id ?? '';
  };
  const addToScene = () => {
    const sc = scene.value;
    if (!sc) return toast('Open a scene first (Screens)', 'error');
    const [w, h] = run.current ? run.current.size : [800, 600];
    const l = makeLayer('sketch', 0, 0);
    const fit = Math.min(sc.width / w, sc.height / h, 1);
    Object.assign(l, { name: s.name, w: Math.round(w * fit), h: Math.round(h * fit), x: Math.round((sc.width - w * fit) / 2), y: Math.round((sc.height - h * fit) / 2) });
    l.props.sketch = s.id;
    update((d) => void d.scenes.find((x) => x.id === sc.id)?.layers.push(l));
    toast(`Added to the scene “${sc.name}”`, 'ok');
  };
  const goTo = (l: SketchLog) => {
    if (!l.file) return;
    fileName.value = l.file;
    setJump(l.line ?? 1);
  };

  // Pointer and keys in the preview reach the sketch.
  const sketchPoint = (e: PointerEvent | MouseEvent): [number, number] | null => {
    const r = run.current;
    const c = r?.canvas;
    if (!r || !c) return null;
    const b = c.getBoundingClientRect();
    const [w, h] = r.size;
    return [((e.clientX - b.left) * w) / (b.width || 1), ((e.clientY - b.top) * h) / (b.height || 1)];
  };
  const onPointer = (type: 'down' | 'move' | 'up') => (e: PointerEvent) => {
    const pt = sketchPoint(e);
    if (!pt) return;
    if (type === 'down') {
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      (e.currentTarget as HTMLElement).focus();
    }
    run.current?.pointer(type, pt[0], pt[1], e.button, e.pointerId);
  };

  return (
    <div class="sk-ws">
      <div class="sk-top">
        <select value={s.id} onChange={(e) => { stop(); sketchId.value = e.currentTarget.value; fileName.value = 'sketch.js'; logs.value = []; }} title="Sketch">
          {sketches().map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
        </select>
        <button class={`sk-play ${running.value ? 'on' : ''}`} title="Play (Ctrl+Enter)" onClick={() => void play()}>▶</button>
        <button class="sk-stop" title="Stop (Ctrl+Shift+Enter)" onClick={stop}>■</button>
        <Check value={!!s.autoRefresh} onChange={(v) => changeSketch(s.id, (x) => void (x.autoRefresh = v))} label="Auto-refresh" />
        <button class="small ghost" onClick={rename} title="Rename the sketch">{s.name} ✎</button>
        <span class="grow" />
        <button class="small" onClick={() => setExamples(true)}>Examples…</button>
        <button class="small" onClick={() => newSketch(uniqueName('Sketch'))}>New</button>
        <button class="small" onClick={() => importSketch().catch(errorToast)} title="Files from the p5.js editor (a downloaded .zip, or .js and data files)">Import…</button>
        <button class="small" onClick={() => downloadSketch(s).catch(errorToast)} title="A .zip with index.html, p5.min.js and the files: opens in any browser">Download…</button>
        <button class="small" onClick={addToScene} title="Add a Sketch layer that plays it to the current scene">Add to scene</button>
        <button class="small danger" onClick={remove}>Delete</button>
      </div>
      <div class="sk-main">
        <div class="sk-files">
          <div class="sk-files-head">
            <span>Files</span>
            <button class="icon ghost small" title="New file" onClick={addFile}>＋</button>
          </div>
          {s.files.map((f) => (
            <button key={f.name} class={`sk-file ${f.name === file?.name ? 'active' : ''}`} onClick={() => (fileName.value = f.name)} onDblClick={renameFile}>
              {/\.m?js$/i.test(f.name) ? '𝙅' : /\.(frag|vert|glsl)$/i.test(f.name) ? '◈' : '▤'} {f.name}
            </button>
          ))}
          {file && file.name !== 'sketch.js' && (
            <div class="row" style={{ gap: '4px', padding: '6px' }}>
              <button class="small ghost" onClick={renameFile}>Rename</button>
              <button class="small ghost" onClick={deleteFile}>Delete</button>
            </div>
          )}
          <p class="small muted sk-hint">Other .js files run before sketch.js. Load data files by name (loadJSON('data.json')) and exhibit media by name (loadImage('logo.png')).</p>
        </div>
        <div class="sk-code">
          {file && <CodeEditor key={`${s.id}/${file.name}`} value={file.text} onChange={setText} errors={fileErrors} jump={jump} onJumped={() => setJump(null)} minHeight={200} />}
        </div>
        <div class="sk-right">
          <div class="sk-preview-head">
            <span>Preview</span>
            <span class="small muted">{running.value ? 'running: the mouse and keys reach the sketch' : 'stopped'}</span>
          </div>
          <div
            class="sk-preview"
            ref={preview}
            tabIndex={0}
            onPointerDown={onPointer('down') as any}
            onPointerMove={onPointer('move') as any}
            onPointerUp={onPointer('up') as any}
            onDblClick={(e) => {
              const pt = sketchPoint(e as unknown as MouseEvent);
              if (pt) run.current?.pointer('dblclick', pt[0], pt[1]);
            }}
            onWheel={(e) => {
              if (!run.current) return;
              e.preventDefault();
              run.current.wheel(e.deltaY);
            }}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') return;
              e.stopPropagation();
              if (run.current) {
                if (!e.key.startsWith('F')) e.preventDefault();
                run.current.key('down', e as unknown as KeyboardEvent);
              }
            }}
            onKeyUp={(e) => {
              e.stopPropagation();
              run.current?.key('up', e as unknown as KeyboardEvent);
            }}
          />
          <Console onPick={goTo} />
        </div>
      </div>
      {examples && <ExamplesDialog onClose={() => setExamples(false)} onPick={(ex) => { stop(); newSketch(uniqueName(ex.name), ex.files); setExamples(false); }} />}
    </div>
  );
}

function Console(p: { onPick: (l: SketchLog) => void }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [logs.value.length]);
  return (
    <div class="sk-console">
      <div class="sk-preview-head">
        <span>Console</span>
        <button class="small ghost" onClick={() => (logs.value = [])}>Clear</button>
      </div>
      <div class="sk-log" ref={box}>
        {logs.value.map((l, i) => (
          <div key={i} class={`sk-line ${l.kind}`} onClick={() => p.onPick(l)} title={l.file ? `${l.file}, line ${l.line}` : undefined}>
            {l.file ? <span class="sk-where">{l.file}:{l.line}</span> : null}
            {l.text}
          </div>
        ))}
      </div>
    </div>
  );
}

function ExamplesDialog(p: { onClose: () => void; onPick: (ex: (typeof EXAMPLES)[number]) => void }) {
  return (
    <Modal title="Examples" wide onClose={p.onClose}>
      <p class="small muted" style={{ marginTop: 0 }}>Opens as a new sketch.</p>
      <ExampleCards onPick={p.onPick} />
    </Modal>
  );
}

// ---------------------------------------------------------------- import and download

const TEXT_FILE = /\.(m?js|json|csv|tsv|txt|frag|vert|glsl|xml|svg|md|css)$/i;

/** Files from the p5.js editor: a downloaded .zip (index.html says the order of the scripts) or loose files. */
async function importSketch() {
  const input = document.createElement('input');
  input.type = 'file';
  input.multiple = true;
  input.accept = '.zip,.js,.json,.csv,.tsv,.txt,.frag,.vert,.glsl,.xml,.png,.jpg,.jpeg,.gif,.webp,.svg,.mp3,.wav,.ogg,.ttf,.otf,.mp4,.webm';
  const files: File[] = await new Promise((res) => {
    input.onchange = () => res([...(input.files ?? [])]);
    input.click();
  });
  if (!files.length) return;
  const texts: SketchFile[] = [];
  const media: File[] = [];
  let order: string[] = [];
  let name = files[0].name.replace(/\.[^.]+$/, '');
  for (const f of files) {
    if (/\.zip$/i.test(f.name)) {
      const { default: JSZip } = await import('jszip');
      const zip = await JSZip.loadAsync(f);
      name = f.name.replace(/\.zip$/i, '');
      for (const entry of Object.values(zip.files)) {
        if (entry.dir) continue;
        const base = entry.name.split('/').pop()!;
        if (/^p5(\.min)?\.js$|^p5\.sound(\.min)?\.js$/i.test(base) || base.startsWith('.')) continue;
        if (base === 'index.html') {
          const html = await entry.async('string');
          order = [...html.matchAll(/<script[^>]*src=["']([^"']+)["']/gi)].map((m) => m[1].split('/').pop()!).filter((n) => !/^p5/i.test(n));
          continue;
        }
        if (TEXT_FILE.test(base)) texts.push({ name: base, text: await entry.async('string') });
        else media.push(new File([await entry.async('blob')], base));
      }
    } else if (TEXT_FILE.test(f.name)) texts.push({ name: f.name, text: await f.text() });
    else media.push(f);
  }
  if (!texts.some((t) => /\.m?js$/i.test(t.name))) return toast('No JavaScript in those files', 'error');
  // The last script of index.html is the main sketch.
  const main = order.length ? order[order.length - 1] : texts.find((t) => t.name === 'sketch.js')?.name ?? texts.find((t) => /\.m?js$/i.test(t.name))!.name;
  for (const t of texts) if (t.name === main && main !== 'sketch.js') t.name = 'sketch.js';
  const rank = (n: string) => (n === 'sketch.js' ? 1e9 : order.indexOf(n) >= 0 ? order.indexOf(n) : 1e6);
  texts.sort((a, b) => rank(a.name) - rank(b.name));
  if (media.length) await importFiles(media);
  newSketch(uniqueName(name || 'Sketch'), texts);
  toast(`Imported ${texts.length} file${texts.length === 1 ? '' : 's'}${media.length ? ` and ${media.length} picture${media.length === 1 ? '' : 's'}, sound${media.length === 1 ? '' : 's'} or font${media.length === 1 ? '' : 's'} (now in Media)` : ''}`, 'ok');
}

/** A .zip like the p5.js editor's download: index.html, style.css, p5.min.js, the files and the media they name. */
async function downloadSketch(s: Sketch) {
  const { default: JSZip } = await import('jszip');
  const zip = new JSZip();
  const scripts = [...s.files.filter((f) => /\.m?js$/i.test(f.name) && f.name !== 'sketch.js').map((f) => f.name), 'sketch.js'];
  zip.file('index.html', `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>${s.name.replace(/[<&]/g, '')}</title>
    <link rel="stylesheet" type="text/css" href="style.css" />
    <script src="p5.min.js"></script>
    <script>
      // The exhibit's variables and events, for sketches that use them outside an exhibit.
      window.exhibit = { vars: {}, get(n) { return this.vars[n]; }, set(n, v) { this.vars[n] = v; }, emit() {}, on() {}, asset(n) { return n; } };
    </script>
  </head>
  <body>
    <main></main>
${scripts.map((n) => `    <script src="${n}"></script>`).join('\n')}
  </body>
</html>
`);
  zip.file('style.css', 'html, body { margin: 0; padding: 0; background: #000; }\ncanvas { display: block; }\n');
  const p5res = await fetch(p5MinUrl);
  if (!p5res.ok) throw new Error('p5.js is missing from this build');
  zip.file('p5.min.js', await p5res.arrayBuffer());
  for (const f of s.files) zip.file(f.name, f.text);
  // Media the code names (loadImage('logo.png') …).
  const code = s.files.map((f) => f.text).join('\n');
  for (const m of code.matchAll(/['"`]([^'"`\n]+\.(png|jpe?g|gif|webp|svg|mp3|wav|ogg|ttf|otf|mp4|webm|obj|stl))['"`]/gi)) {
    const a = assetFor(doc.value?.assets, m[1]);
    if (!a || s.files.some((f) => f.name === m[1])) continue;
    const res = await fetch(assetUrl(a));
    if (res.ok) zip.file(m[1].replace(/^\.?\//, ''), await res.arrayBuffer());
  }
  const blob = await zip.generateAsync({ type: 'blob' });
  const path = await saveFile(`${s.name.replace(/[^\p{L}\p{N} ._-]+/gu, '').trim() || 'sketch'}.zip`, blob, [{ name: 'ZIP', ext: ['zip'] }], 'Download sketch');
  if (path) toast('Downloaded: open index.html in a browser', 'ok');
}

