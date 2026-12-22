// ActionScript 3 in the animation editor: a code editor with line numbers and error marks, the
// class files of an animation (new class, rename, delete), compiler errors that take you to the
// frame or file and line, and snippets.

import { signal } from '@preact/signals';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { Animation } from '../../shared/model';
import { compileAnimation, describeError } from '../../engine/as3/project';
import type { CompileError } from '../../engine/as3/compiler';
import { Field, Modal, Text, confirmBox } from '../../ui/kit';
import { change, currentAnim, enterSymbol, exitLevel, frame, layerId, levels, panel, sel } from './model';

/** The class file shown in the Classes panel, and a line to go to. */
export const openClass = signal<{ path: string; line?: number } | null>(null);
/** A line to go to in the Actions panel's code (target: frame:<layer>:<frame> or button:<id>). */
export const jumpLine = signal<{ target: string; line: number } | null>(null);

export const AS3_SNIPPETS: [string, string][] = [
  ['Stop here', 'stop();'],
  ['Go to a label and play', 'gotoAndPlay("intro");'],
  ['Go to a frame and stop', 'gotoAndStop(1);'],
  ['Click a button', 'myButton.addEventListener(MouseEvent.CLICK, onClick);\nfunction onClick(e:MouseEvent):void {\n  gotoAndStop("next");\n}'],
  ['Every frame', 'addEventListener(Event.ENTER_FRAME, onFrame);\nfunction onFrame(e:Event):void {\n  ball.x += 4;\n  if (ball.x > stage.stageWidth) ball.x = 0;\n}'],
  ['Keys', 'stage.addEventListener(KeyboardEvent.KEY_DOWN, onKey);\nfunction onKey(e:KeyboardEvent):void {\n  if (e.keyCode == Keyboard.LEFT) player.x -= 10;\n  if (e.keyCode == Keyboard.RIGHT) player.x += 10;\n}'],
  ['Drag and drop', 'piece.addEventListener(MouseEvent.MOUSE_DOWN, function(e:MouseEvent):void { piece.startDrag(); });\nstage.addEventListener(MouseEvent.MOUSE_UP, function(e:MouseEvent):void {\n  piece.stopDrag();\n  if (piece.hitTestObject(target)) trace("dropped on the target");\n});'],
  ['Timer', 'var timer:Timer = new Timer(1000, 10);\ntimer.addEventListener(TimerEvent.TIMER, function(e:TimerEvent):void {\n  trace("second", timer.currentCount);\n});\ntimer.start();'],
  ['Tween', 'import fl.transitions.Tween;\nimport fl.transitions.easing.*;\nvar slide:Tween = new Tween(panel, "x", Strong.easeOut, -300, 0, 1, true);'],
  ['Draw with code', 'var s:Shape = new Shape();\ns.graphics.lineStyle(2, 0x4493F8);\ns.graphics.beginFill(0xFFD23F);\ns.graphics.drawCircle(100, 100, 50);\ns.graphics.endFill();\naddChild(s);'],
  ['Make a library symbol', 'var e:Enemy = new Enemy(); // a symbol exported for ActionScript as Enemy\ne.x = 200;\naddChild(e);'],
  ['Text', 'var label:TextField = new TextField();\nlabel.defaultTextFormat = new TextFormat("_sans", 24, 0xFFFFFF, true);\nlabel.autoSize = TextFieldAutoSize.LEFT;\nlabel.text = "Hello";\naddChild(label);'],
  ['Sound', 'var click:Sound = new Sound(new URLRequest("click.mp3")); // an exhibit sound by name\nclick.play();'],
  ['Load data', 'var loader:URLLoader = new URLLoader(new URLRequest("data.json"));\nloader.addEventListener(Event.COMPLETE, function(e:Event):void {\n  var data:Object = JSON.parse(loader.data);\n  trace(data);\n});'],
  ['Remember (SharedObject)', 'var save:SharedObject = SharedObject.getLocal("game");\nsave.data.best = Math.max(save.data.best || 0, score);\nsave.flush();'],
  ['Tell the exhibit', 'exhibit.emit("animation-done");\nexhibit.set("score", score);'],
  ['Log for testing', 'trace("frame", currentFrame);'],
];

export function classTemplate(full: string, base = 'flash.display.MovieClip', doc = false): string {
  const short = full.slice(full.lastIndexOf('.') + 1), pkg = full.includes('.') ? full.slice(0, full.lastIndexOf('.')) : '';
  const baseShort = base.slice(base.lastIndexOf('.') + 1);
  const display = /^flash\.display\./.test(base);
  return `package${pkg ? ` ${pkg}` : ''} {
  import ${base};
  import flash.events.Event;

  public class ${short} extends ${baseShort} {
    public function ${short}() {
${doc ? '      // The stage and the named instances of frame 1 are ready here.\n' : ''}${display ? '      addEventListener(Event.ENTER_FRAME, update);\n' : ''}    }
${display ? `
    private function update(e:Event):void {
    }
` : ''}  }
}
`;
}

export function classPath(full: string): string {
  return `${full.replace(/\./g, '/')}.as`;
}

/** Adds a class file (when there is none for that class) and shows it. */
export function addClass(full: string, base?: string, doc = false) {
  const path = classPath(full);
  const a = currentAnim();
  if (!a) return;
  if (!(a.classes ?? []).some((c) => c.path === path)) {
    change((an) => {
      an.classes = [...(an.classes ?? []), { path, source: classTemplate(full, base, doc) }];
    });
  }
  openClass.value = { path };
  panel.value = 'classes';
}

/** The animation's compile errors (cached per document version). */
export function useErrors(a: Animation | null): CompileError[] {
  return useMemo(() => (a && a.script === 'as3' ? compileAnimation(a).errors : []), [a]);
}

/** Goes to where an error is (a frame's script, a button's script, or a class file). */
export function goToError(e: CompileError) {
  const a = currentAnim();
  if (!a) return;
  if (e.file && !e.file.startsWith('(')) {
    openClass.value = { path: e.file, line: e.line };
    panel.value = 'classes';
    return;
  }
  if (!e.timelineId) return;
  exitLevel(true);
  levels.value = [];
  if (e.timelineId !== 'main') enterSymbol(e.timelineId, null);
  if (e.layerId?.startsWith('button:')) {
    const id = e.layerId.slice(7);
    const tl = e.timelineId === 'main' ? a.timeline : a.library.find((s) => s.id === e.timelineId)?.timeline;
    for (const l of tl?.layers ?? []) {
      const k = l.keyframes.find((kf) => kf.elements.some((x) => x.id === id));
      if (k) {
        layerId.value = l.id;
        frame.value = k.at;
        sel.value = [{ layer: l.id, id }];
        break;
      }
    }
    jumpLine.value = { target: e.layerId, line: e.line };
  } else {
    if (e.layerId) layerId.value = e.layerId;
    frame.value = e.frame ?? 0;
    sel.value = [];
    jumpLine.value = { target: `frame:${e.layerId}:${e.frame ?? 0}`, line: e.line };
  }
  panel.value = 'actions';
}

// ---------------------------------------------------------------- code editor

/** A code box with line numbers; error lines are marked; `jump` selects a line. */
export function CodeEditor(p: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  errors?: { line: number; message: string; warning?: boolean }[];
  jump?: number | null;
  onJumped?: () => void;
  areaRef?: { current: HTMLTextAreaElement | null };
  minHeight?: number;
}) {
  const [v, setV] = useState(p.value);
  const ta = useRef<HTMLTextAreaElement | null>(null);
  const gutter = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (document.activeElement !== ta.current) setV(p.value);
  }, [p.value]);
  useEffect(() => {
    const line = p.jump;
    const t = ta.current;
    if (!line || !t) return;
    const lines = t.value.split('\n');
    let at = 0;
    for (let i = 0; i < Math.min(line - 1, lines.length); i++) at += lines[i].length + 1;
    const end = at + (lines[line - 1]?.length ?? 0);
    t.focus();
    t.setSelectionRange(at, end);
    const lh = parseFloat(getComputedStyle(t).lineHeight) || 18;
    t.scrollTop = Math.max(0, (line - 1) * lh - t.clientHeight / 2);
    p.onJumped?.();
  }, [p.jump]);
  const push = (s: string) => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => p.onChange(s), 400);
  };
  const count = Math.max(1, v.split('\n').length);
  const bad = new Map<number, { message: string; warning?: boolean }>();
  for (const e of p.errors ?? []) if (!bad.has(e.line) || !e.warning) bad.set(e.line, e);
  return (
    <div class="an-codeed" style={{ minHeight: `${p.minHeight ?? 260}px` }}>
      <div ref={gutter} class="an-gutter" aria-hidden="true">
        {Array.from({ length: count }, (_, i) => {
          const e = bad.get(i + 1);
          return <div key={i} class={e ? (e.warning ? 'warn' : 'bad') : ''} title={e?.message}>{i + 1}</div>;
        })}
      </div>
      <textarea
        ref={(el) => {
          ta.current = el;
          if (p.areaRef) p.areaRef.current = el;
        }}
        class="an-code"
        spellcheck={false}
        value={v}
        placeholder={p.placeholder}
        onScroll={(e) => {
          if (gutter.current) gutter.current.scrollTop = e.currentTarget.scrollTop;
        }}
        onInput={(e) => {
          setV(e.currentTarget.value);
          push(e.currentTarget.value);
        }}
        onBlur={(e) => {
          if (timer.current) clearTimeout(timer.current);
          if (e.currentTarget.value !== p.value) p.onChange(e.currentTarget.value);
        }}
        onKeyDown={(e) => {
          e.stopPropagation();
          const t = e.currentTarget;
          if (e.key === 'Tab') {
            e.preventDefault();
            t.setRangeText('  ', t.selectionStart, t.selectionEnd, 'end');
            setV(t.value);
            push(t.value);
          } else if (e.key === 'Enter' && !e.shiftKey) {
            // Keep the line's indent (and indent after an opening brace).
            const before = t.value.slice(0, t.selectionStart);
            const lineStart = before.lastIndexOf('\n') + 1;
            const indent = /^\s*/.exec(before.slice(lineStart))![0] + (before.trimEnd().endsWith('{') ? '  ' : '');
            e.preventDefault();
            t.setRangeText(`\n${indent}`, t.selectionStart, t.selectionEnd, 'end');
            setV(t.value);
            push(t.value);
          }
        }}
      />
    </div>
  );
}

// ---------------------------------------------------------------- class files

export function ClassesPanel() {
  const a = currentAnim();
  const errors = useErrors(a);
  const [naming, setNaming] = useState<{ mode: 'new' | 'rename'; path?: string } | null>(null);
  if (!a) return null;
  const files = a.classes ?? [];
  const cur = files.find((f) => f.path === openClass.value?.path) ?? files[0] ?? null;
  const save = (src: string) => cur && change((an) => {
    const f = an.classes?.find((x) => x.path === cur.path);
    if (f) f.source = src;
  }, `class-${cur.path}`);
  const remove = async () => {
    if (!cur || !(await confirmBox(`Delete ${cur.path}?`, 'Its code goes (undo brings it back).'))) return;
    change((an) => void (an.classes = (an.classes ?? []).filter((x) => x.path !== cur.path)));
    openClass.value = null;
  };
  const fileErrors = (path: string) => errors.filter((e) => e.file === path);
  return (
    <div class="an-classes">
      <p class="small muted" style={{ marginTop: 0 }}>ActionScript 3 classes of this animation. A class <code>game.Enemy</code> lives in <code>game/Enemy.as</code>; give a symbol that class (Export for ActionScript) and its instances are Enemies.</p>
      <div class="row" style={{ gap: '6px', marginBottom: '6px', flexWrap: 'wrap' }}>
        <button class="small" onClick={() => setNaming({ mode: 'new' })}>＋ New class…</button>
        {cur && <button class="small ghost" onClick={() => setNaming({ mode: 'rename', path: cur.path })}>Rename…</button>}
        {cur && <button class="small ghost" onClick={remove}>Delete</button>}
      </div>
      {files.length > 0 && (
        <div class="an-classlist">
          {files.map((f) => {
            const n = fileErrors(f.path).filter((e) => !e.warning).length;
            return (
              <button key={f.path} class={`small${cur?.path === f.path ? ' active' : ''}`} onClick={() => (openClass.value = { path: f.path })} title={f.path}>
                {f.path}{n ? <span class="an-errcount">{n}</span> : null}
              </button>
            );
          })}
        </div>
      )}
      {!files.length && <p class="small muted">No classes yet. Frame scripts are enough for many movies; classes help for bigger ones.</p>}
      {cur && (
        <CodeEditor
          key={cur.path}
          value={cur.source}
          onChange={save}
          minHeight={360}
          errors={fileErrors(cur.path).map((e) => ({ line: e.line, message: `${e.code}: ${e.message}`, warning: e.warning }))}
          jump={openClass.value?.path === cur.path ? openClass.value.line ?? null : null}
          onJumped={() => (openClass.value = { path: cur.path })}
        />
      )}
      {cur && fileErrors(cur.path).length > 0 && (
        <div class="an-errors small">
          {fileErrors(cur.path).map((e, i) => <div key={i} class={e.warning ? 'warn' : 'bad'} onClick={() => (openClass.value = { path: cur.path, line: e.line })}>Line {e.line}: {e.code} {e.message}</div>)}
        </div>
      )}
      {naming && <ClassNameDialog a={a} mode={naming.mode} path={naming.path} onClose={() => setNaming(null)} />}
    </div>
  );
}

function ClassNameDialog(p: { a: Animation; mode: 'new' | 'rename'; path?: string; onClose: () => void }) {
  const old = p.path ? p.path.replace(/\.as$/, '').replace(/\//g, '.') : '';
  const [name, setName] = useState(old || 'game.Thing');
  const [base, setBase] = useState('flash.display.MovieClip');
  const valid = /^([a-z_$][\w$]*\.)*[A-Za-z_$][\w$]*$/.test(name.trim());
  const ok = () => {
    const full = name.trim();
    if (!valid) return;
    if (p.mode === 'new') addClass(full, base.trim() || 'flash.display.MovieClip');
    else if (p.path) {
      const path = classPath(full);
      const short = full.slice(full.lastIndexOf('.') + 1), pkg = full.includes('.') ? full.slice(0, full.lastIndexOf('.')) : '';
      const oldShort = old.slice(old.lastIndexOf('.') + 1);
      change((an) => {
        const f = an.classes?.find((x) => x.path === p.path);
        if (!f) return;
        f.path = path;
        // The package line and the class (and constructor) name follow.
        f.source = f.source.replace(/package\s*[\w.]*\s*\{/, `package${pkg ? ` ${pkg}` : ''} {`).replace(new RegExp(`\\b${oldShort}\\b`, 'g'), short);
        if (an.docClass === old) an.docClass = full;
        for (const s of an.library) if (s.linkage === old) s.linkage = full;
      });
      openClass.value = { path };
    }
    p.onClose();
  };
  return (
    <Modal title={p.mode === 'new' ? 'New ActionScript class' : 'Rename class'} onClose={p.onClose} actions={<><button onClick={p.onClose}>Cancel</button><button class="primary" disabled={!valid} onClick={ok}>{p.mode === 'new' ? 'Add' : 'Rename'}</button></>}>
      <Field label="Class" hint="With its package: game.Enemy (or just Enemy)"><Text value={name} onChange={setName} live /></Field>
      {p.mode === 'new' && <Field label="Base class" hint="flash.display.MovieClip, flash.display.Sprite, flash.events.EventDispatcher, Object …"><Text value={base} onChange={setBase} live /></Field>}
      {!valid && <p class="small" style={{ color: 'var(--red)' }}>Letters, digits and _ ; packages in lower case, separated by dots.</p>}
    </Modal>
  );
}

// ---------------------------------------------------------------- compiler errors

export function ErrorsPanel() {
  const a = currentAnim();
  const errors = useErrors(a);
  if (!a) return null;
  if (a.script !== 'as3') return <p class="small muted">The compiler checks ActionScript 3 movies (choose ActionScript 3.0 in the document's properties).</p>;
  const bad = errors.filter((e) => !e.warning).length;
  return (
    <div>
      <p class="small" style={{ marginTop: 0, color: bad ? 'var(--red)' : 'var(--green)' }}>{bad ? `${bad} error${bad > 1 ? 's' : ''}: the movie plays without its scripts until they are fixed.` : '✓ The ActionScript compiles.'}</p>
      <div class="an-errors">
        {errors.map((e, i) => (
          <div key={i} class={e.warning ? 'warn' : 'bad'} onClick={() => goToError(e)} title="Go there">
            {describeError(e)}
          </div>
        ))}
      </div>
    </div>
  );
}

/** Errors of one frame script (or button script) for the Actions panel. */
export function errorsAt(errors: CompileError[], target: string, timelineId: string): CompileError[] {
  return errors.filter((e) => !e.file && e.timelineId === timelineId && (target.startsWith('button:') ? e.layerId === target : `frame:${e.layerId}:${e.frame}` === target));
}
