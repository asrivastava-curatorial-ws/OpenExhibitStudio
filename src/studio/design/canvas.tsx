// The drawing window: the desktop with the page, rulers along the top and left (drag guides out of them),
// grid, baseline grid, guides and bleed, the document drawn by the renderer, and on top the tools' handles,
// previews, snap marks and the text caret.

import { useEffect, useRef } from 'preact/hooks';
import { effect } from '@preact/signals';
import { drawPage, path2d } from '../../design/render';
import { fmtUnit, PT_PER, findObj } from '../../shared/design';
import { ap, mul, shapeD } from '../../design/shapes';
import { undo, redo } from '../state';
import { design, page, tool, viewMode, rev, fontsReady, env, sel, cursorPos, view, snap, showRulers, showGuides, change, nodeSel, importing, clipEdit, pageMatrix } from './state';
import { finishPowerClip } from './commands';
import { vt, computeView, toPage, zoomBy, panBy, snapMarks, niceStep, snapPoint } from './view';
import { toolImpl, overlayRev, type Ptr, rotateMode } from './tools';
import { textEdit, textKey, typeText, selectionRects, caretPlace, editingObject, selectedText, stopEditing } from './textedit';
import { textLayout } from '../../design/render';
import { walk } from '../../shared/design';

const RULER = 20;
const DESK = '#1c2128';

let lastPtr: Ptr | null = null;
let pressed = false;
let midPan: { sx: number; sy: number } | null = null;

export function DesignCanvas() {
  const host = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<HTMLCanvasElement>(null);
  const overRef = useRef<HTMLCanvasElement>(null);
  const topRef = useRef<HTMLCanvasElement>(null);
  const leftRef = useRef<HTMLCanvasElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const guideDrag = useRef<{ axis: 'x' | 'y'; at: number } | null>(null);

  // Size: the drawing area follows its box.
  useEffect(() => {
    const el = host.current!;
    const ro = new ResizeObserver(() => resize());
    const resize = () => {
      const r = el.getBoundingClientRect();
      const rul = showRulers.value ? RULER : 0;
      const w = Math.max(50, Math.floor(r.width - rul)), h = Math.max(50, Math.floor(r.height - rul));
      const dpr = window.devicePixelRatio || 1;
      for (const c of [sceneRef.current!, overRef.current!]) {
        c.width = Math.round(w * dpr);
        c.height = Math.round(h * dpr);
        c.style.width = `${w}px`;
        c.style.height = `${h}px`;
        c.style.left = `${rul}px`;
        c.style.top = `${rul}px`;
      }
      const top = topRef.current!, left = leftRef.current!;
      top.width = Math.round(w * dpr);
      top.height = Math.round(RULER * dpr);
      top.style.width = `${w}px`;
      top.style.left = `${RULER}px`;
      left.width = Math.round(RULER * dpr);
      left.height = Math.round(h * dpr);
      left.style.height = `${h}px`;
      left.style.top = `${RULER}px`;
      vt.value = computeView(w, h);
    };
    ro.observe(el);
    resize();
    const stopRulers = effect(() => {
      void showRulers.value;
      resize();
    });
    return () => {
      ro.disconnect();
      stopRulers();
    };
  }, []);

  // The view follows zoom changes and page changes.
  useEffect(() => effect(() => {
    void view.value;
    void page.value?.w;
    void page.value?.h;
    const t = vt.peek();
    vt.value = computeView(t.w, t.h);
  }), []);

  // The document.
  useEffect(() => {
    let raf = 0;
    const draw = () => {
      raf = 0;
      const c = sceneRef.current, p = page.value, d = design.value;
      if (!c || !p || !d || importing.value) return;
      const g = c.getContext('2d')!;
      const dpr = window.devicePixelRatio || 1;
      const t = vt.value;
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.fillStyle = DESK;
      g.fillRect(0, 0, c.width, c.height);
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      // Page shadow.
      g.fillStyle = 'rgba(0,0,0,0.45)';
      g.fillRect(t.ox + 4, t.oy + 4, p.w * t.s, p.h * t.s);
      g.save();
      g.setTransform(dpr * t.s, 0, 0, dpr * t.s, dpr * t.ox, dpr * t.oy);
      if (fontsReady.value) {
        try {
          drawPage(g, env(p));
        } catch (e) {
          console.warn('design draw', e);
        }
      } else {
        g.fillStyle = '#ffffff';
        g.fillRect(0, 0, p.w, p.h);
      }
      g.restore();
      // Page edge, bleed, grids, guides, paragraph frames.
      g.save();
      g.strokeStyle = '#6e7681';
      g.lineWidth = 1;
      g.strokeRect(Math.round(t.ox) + 0.5, Math.round(t.oy) + 0.5, Math.round(p.w * t.s), Math.round(p.h * t.s));
      if (d.bleed > 0) {
        g.setLineDash([4, 3]);
        g.strokeStyle = 'rgba(248,81,73,0.7)';
        const b = d.bleed * t.s;
        g.strokeRect(Math.round(t.ox - b) + 0.5, Math.round(t.oy - b) + 0.5, Math.round(p.w * t.s + 2 * b), Math.round(p.h * t.s + 2 * b));
      }
      g.setLineDash([]);
      if (d.grid.show) {
        const gx = d.grid.x * t.s, gy = d.grid.y * t.s;
        if (gx >= 4 && gy >= 4) {
          g.fillStyle = 'rgba(88,166,255,0.55)';
          for (let x = 0; x <= p.w + 0.01; x += d.grid.x) for (let y = 0; y <= p.h + 0.01; y += d.grid.y) g.fillRect(Math.round(t.ox + x * t.s), Math.round(t.oy + y * t.s), 1, 1);
        }
      }
      if (d.grid.showBaseline && d.grid.baseline * t.s >= 3) {
        g.strokeStyle = 'rgba(63,185,80,0.35)';
        g.beginPath();
        for (let y = d.grid.baselineStart; y <= p.h; y += d.grid.baseline) {
          const sy = Math.round(t.oy + y * t.s) + 0.5;
          g.moveTo(t.ox, sy);
          g.lineTo(t.ox + p.w * t.s, sy);
        }
        g.stroke();
      }
      if (showGuides.value) {
        g.setLineDash([5, 4]);
        for (const gd of [...(p.guides ?? []), ...d.guides]) {
          g.strokeStyle = gd.color ?? 'rgba(88,166,255,0.8)';
          g.beginPath();
          if (gd.axis === 'x') {
            const x = Math.round(t.ox + gd.at * t.s) + 0.5;
            g.moveTo(x, 0);
            g.lineTo(x, t.h);
          } else {
            const y = Math.round(t.oy + gd.at * t.s) + 0.5;
            g.moveTo(0, y);
            g.lineTo(t.w, y);
          }
          g.stroke();
        }
      }
      // Paragraph text frames: dotted boxes that do not print.
      g.setLineDash([2, 3]);
      g.strokeStyle = 'rgba(139,148,158,0.7)';
      for (const l of p.layers) {
        if (!l.visible) continue;
        for (const w of walk(l.objects)) {
          const o = w.obj;
          if (o.type !== 'text' || o.mode !== 'paragraph' || o.onPath) continue;
          const m = [w.parents, o].flat().reduce((acc: number[], x) => {
            const tf = x.tf;
            return [acc[0] * tf[0] + acc[2] * tf[1], acc[1] * tf[0] + acc[3] * tf[1], acc[0] * tf[2] + acc[2] * tf[3], acc[1] * tf[2] + acc[3] * tf[3], acc[0] * tf[4] + acc[2] * tf[5] + acc[4], acc[1] * tf[4] + acc[3] * tf[5] + acc[5]];
          }, [1, 0, 0, 1, 0, 0]) as [number, number, number, number, number, number];
          const pts = [ap(m, 0, 0), ap(m, o.w ?? 0, 0), ap(m, o.w ?? 0, o.h ?? 0), ap(m, 0, o.h ?? 0)].map(([x, y]) => [t.ox + x * t.s, t.oy + y * t.s]);
          g.beginPath();
          pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
          g.closePath();
          g.stroke();
          // A full frame shows a red tab: text left over.
          if (fontsReady.value) try {
            const lay = textLayout(o, env(p));
            if (lay.overflow && !o.next) {
              const [x, y] = pts[2];
              g.save();
              g.setLineDash([]);
              g.fillStyle = '#f85149';
              g.fillRect(x - 5, y - 5, 10, 10);
              g.fillStyle = '#ffffff';
              g.fillRect(x - 3, y - 0.5, 6, 1);
              g.fillRect(x - 0.5, y - 3, 1, 6);
              g.restore();
            }
          } catch {
            /* fonts still loading */
          }
        }
      }
      g.restore();
    };
    const stop = effect(() => {
      void design.value;
      void page.value;
      void viewMode.value;
      void rev.value;
      void fontsReady.value;
      void vt.value;
      void showGuides.value;
      void importing.value;
      void clipEdit.value;
      if (!raf) raf = requestAnimationFrame(draw);
    });
    return () => {
      stop();
      if (raf) cancelAnimationFrame(raf);
    };
  }, []);

  // Overlays: tool handles, snap marks, the caret.
  useEffect(() => {
    let raf = 0;
    const draw = () => {
      raf = 0;
      const c = overRef.current;
      if (!c) return;
      const g = c.getContext('2d')!;
      const dpr = window.devicePixelRatio || 1;
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.clearRect(0, 0, c.width, c.height);
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (!page.value || !design.value || importing.value) return;
      const t = vt.value;
      // An edited PowerClip: its container's outline.
      const editing = clipEdit.value ? findObj(page.value, clipEdit.value) : null;
      if (editing && editing.obj.type === 'clip') {
        const d = shapeD(editing.obj.container);
        if (d) {
          g.save();
          g.setTransform(dpr * t.s, 0, 0, dpr * t.s, dpr * t.ox, dpr * t.oy);
          const m = mul(pageMatrix(page.value, editing.obj.id), editing.obj.container.tf);
          g.transform(...(m as [number, number, number, number, number, number]));
          const k = t.s * Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2])) || 1;
          g.lineWidth = 1.5 / k;
          g.strokeStyle = '#d29922';
          g.setLineDash([6 / k, 4 / k]);
          g.stroke(path2d(d));
          g.restore();
        }
      }
      try {
        toolImpl(tool.value).overlay?.(g);
      } catch (e) {
        console.warn('overlay', e);
      }
      // Text: selection and caret.
      if (textEdit.value && fontsReady.value) {
        g.save();
        for (const r of selectionRects()) {
          g.setTransform(dpr * t.s, 0, 0, dpr * t.s, dpr * t.ox, dpr * t.oy);
          g.transform(...r.m);
          g.fillStyle = 'rgba(88,166,255,0.35)';
          g.fillRect(r.x, r.y, r.w, r.h);
        }
        g.restore();
        const st = textEdit.value;
        const at = caretPlace(st.caret);
        const ed = editingObject();
        if (at && ed) {
          const fr = ed.frames[at.frame];
          const l = at.line;
          const a = ap(fr.m, at.x, l.y - l.ascent), b = ap(fr.m, at.x, l.y + l.descent);
          g.save();
          g.strokeStyle = '#f0f6fc';
          g.lineWidth = 1.5;
          g.beginPath();
          g.moveTo(t.ox + a[0] * t.s, t.oy + a[1] * t.s);
          g.lineTo(t.ox + b[0] * t.s, t.oy + b[1] * t.s);
          g.stroke();
          g.strokeStyle = '#0d1117';
          g.lineWidth = 0.5;
          g.stroke();
          g.restore();
          // Keep the hidden text box at the caret (input methods show their windows there).
          const inp = inputRef.current;
          if (inp) {
            inp.style.left = `${RULER + t.ox + b[0] * t.s}px`;
            inp.style.top = `${RULER + t.oy + b[1] * t.s}px`;
          }
        }
      }
      // Snap marks.
      for (const m of snapMarks.value) {
        g.save();
        g.strokeStyle = '#d29922';
        g.fillStyle = '#d29922';
        g.setLineDash([2, 2]);
        if (m.x !== undefined && m.y !== undefined) {
          const sx = t.ox + m.x * t.s, sy = t.oy + m.y * t.s;
          g.setLineDash([]);
          g.strokeRect(sx - 5, sy - 5, 10, 10);
        } else if (m.x !== undefined) {
          const sx = Math.round(t.ox + m.x * t.s) + 0.5;
          g.beginPath();
          g.moveTo(sx, 0);
          g.lineTo(sx, t.h);
          g.stroke();
        } else if (m.y !== undefined) {
          const sy = Math.round(t.oy + m.y * t.s) + 0.5;
          g.beginPath();
          g.moveTo(0, sy);
          g.lineTo(t.w, sy);
          g.stroke();
        }
        g.font = '10px "JetBrains Mono", monospace';
        g.setLineDash([]);
        const lx = m.x !== undefined ? t.ox + m.x * t.s + 4 : 4, ly = m.y !== undefined ? t.oy + m.y * t.s - 4 : 12;
        g.fillText(m.kind, lx, ly);
        g.restore();
      }
      // A guide being pulled out of a ruler.
      const gd = guideDrag.current;
      if (gd) {
        g.save();
        g.strokeStyle = '#58a6ff';
        g.setLineDash([5, 3]);
        g.beginPath();
        if (gd.axis === 'x') {
          const x = Math.round(t.ox + gd.at * t.s) + 0.5;
          g.moveTo(x, 0);
          g.lineTo(x, t.h);
        } else {
          const y = Math.round(t.oy + gd.at * t.s) + 0.5;
          g.moveTo(0, y);
          g.lineTo(t.w, y);
        }
        g.stroke();
        g.restore();
      }
    };
    const stop = effect(() => {
      void overlayRev.value;
      void snapMarks.value;
      void sel.value;
      void textEdit.value;
      void nodeSel.value;
      void rotateMode.value;
      void vt.value;
      void tool.value;
      void design.value;
      void page.value;
      void fontsReady.value;
      void clipEdit.value;
      if (!raf) raf = requestAnimationFrame(draw);
    });
    return () => {
      stop();
      if (raf) cancelAnimationFrame(raf);
    };
  }, []);

  // Rulers.
  useEffect(() => {
    const stop = effect(() => {
      const t = vt.value, d = design.value;
      const pos = cursorPos.value;
      if (!d || !showRulers.value) return;
      const unit = d.unit, k = PT_PER[unit];
      const dpr = window.devicePixelRatio || 1;
      const step = niceStep(1 / (t.s / k), 60);
      const ticks = (g: CanvasRenderingContext2D, len: number, origin: number, horizontal: boolean) => {
        g.setTransform(1, 0, 0, 1, 0, 0);
        g.fillStyle = '#161b22';
        g.fillRect(0, 0, g.canvas.width, g.canvas.height);
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
        g.strokeStyle = '#6e7681';
        g.fillStyle = '#8b949e';
        g.font = '9px "JetBrains Mono", monospace';
        g.lineWidth = 1;
        const first = Math.floor(-origin / (step * k * t.s)) * step;
        g.beginPath();
        for (let v = first; ; v += step / 10) {
          const s = origin + v * k * t.s;
          if (s > len) break;
          const major = Math.abs(v / step - Math.round(v / step)) < 1e-6, half = Math.abs((v * 2) / step - Math.round((v * 2) / step)) < 1e-6;
          const L = major ? RULER : half ? 8 : 4;
          const q = Math.round(s) + 0.5;
          if (horizontal) {
            g.moveTo(q, RULER);
            g.lineTo(q, RULER - L);
          } else {
            g.moveTo(RULER, q);
            g.lineTo(RULER - L, q);
          }
          if (major) {
            const label = String(+v.toFixed(4));
            if (horizontal) g.fillText(label, q + 2, 9);
            else {
              g.save();
              g.translate(9, q + 2);
              g.rotate(-Math.PI / 2);
              g.fillText(label, -g.measureText(label).width - 2, 0);
              g.restore();
            }
          }
        }
        g.stroke();
        g.strokeStyle = '#30363d';
        g.beginPath();
        if (horizontal) {
          g.moveTo(0, RULER - 0.5);
          g.lineTo(len, RULER - 0.5);
        } else {
          g.moveTo(RULER - 0.5, 0);
          g.lineTo(RULER - 0.5, len);
        }
        g.stroke();
        if (pos) {
          g.strokeStyle = '#58a6ff';
          g.beginPath();
          const s = Math.round((horizontal ? t.ox + pos[0] * t.s : t.oy + pos[1] * t.s)) + 0.5;
          if (horizontal) {
            g.moveTo(s, 0);
            g.lineTo(s, RULER);
          } else {
            g.moveTo(0, s);
            g.lineTo(RULER, s);
          }
          g.stroke();
        }
      };
      const top = topRef.current?.getContext('2d'), left = leftRef.current?.getContext('2d');
      if (top) ticks(top, t.w, t.ox, true);
      if (left) ticks(left, t.h, t.oy, false);
    });
    return stop;
  }, []);

  // Keep the hidden input focused while editing text, and let go of it afterwards (keys go to the tools again).
  useEffect(() => effect(() => {
    if (textEdit.value) requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
    else if (inputRef.current && document.activeElement === inputRef.current) inputRef.current.blur();
  }), []);

  const ptrOf = (e: PointerEvent | MouseEvent): Ptr => {
    const r = overRef.current!.getBoundingClientRect();
    const sx = e.clientX - r.left, sy = e.clientY - r.top;
    const [x, y] = toPage(sx, sy);
    return { x, y, sx, sy, shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey, alt: e.altKey, button: (e as PointerEvent).buttons & 2 ? 2 : e.button, detail: e.detail };
  };

  const onDown = (e: PointerEvent) => {
    if (e.button === 1) {
      midPan = { sx: e.clientX, sy: e.clientY };
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      e.preventDefault();
      return;
    }
    if (e.button === 2 && pressed) {
      // Right-click while dragging: leave a copy.
      lastPtr = { ...ptrOf(e), button: 2 };
      toolImpl(tool.value).move?.(lastPtr, true);
      return;
    }
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    pressed = true;
    const p = ptrOf(e);
    lastPtr = p;
    toolImpl(tool.value).down?.(p);
    if (!textEdit.value) (document.activeElement as HTMLElement | null)?.blur?.();
  };
  const onMove = (e: PointerEvent) => {
    if (midPan) {
      panBy(e.clientX - midPan.sx, e.clientY - midPan.sy);
      midPan = { sx: e.clientX, sy: e.clientY };
      return;
    }
    const p = ptrOf(e);
    if (pressed && lastPtr?.button === 2) p.button = 2;
    lastPtr = p;
    cursorPos.value = [p.x, p.y];
    toolImpl(tool.value).move?.(p, pressed);
    const c = toolImpl(tool.value).cursor?.(p) ?? 'default';
    if (overRef.current && overRef.current.style.cursor !== c) overRef.current.style.cursor = c;
  };
  const onUp = (e: PointerEvent) => {
    if (midPan) {
      midPan = null;
      return;
    }
    if (!pressed) return;
    pressed = false;
    const p = ptrOf(e);
    if (lastPtr?.button === 2) p.button = 2;
    lastPtr = null;
    toolImpl(tool.value).up?.(p);
  };
  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    const r = overRef.current!.getBoundingClientRect();
    if (e.ctrlKey || e.metaKey) panBy(0, -e.deltaY);
    else if (e.shiftKey) panBy(-e.deltaY, 0);
    else zoomBy(Math.pow(1.0015, -e.deltaY), e.clientX - r.left, e.clientY - r.top);
  };

  // Guides pulled out of the rulers.
  const rulerDown = (axis: 'x' | 'y') => (e: PointerEvent) => {
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    guideDrag.current = { axis, at: 0 };
  };
  const rulerMove = (e: PointerEvent) => {
    const gd = guideDrag.current;
    if (!gd) return;
    const r = overRef.current!.getBoundingClientRect();
    const [x, y] = snapPoint(...toPage(e.clientX - r.left, e.clientY - r.top), new Set(), !snap.value.guides && !snap.value.objects);
    gd.at = gd.axis === 'x' ? x : y;
    overlayRev.value++;
  };
  const rulerUp = (e: PointerEvent) => {
    const gd = guideDrag.current;
    guideDrag.current = null;
    snapMarks.value = [];
    if (!gd) return;
    const r = overRef.current!.getBoundingClientRect();
    const inside = e.clientX > r.left && e.clientY > r.top;
    if (inside) change((_d, p) => void (p.guides ??= []).push({ axis: gd.axis, at: gd.at }));
    overlayRev.value++;
  };

  // The hidden text box: typing, input methods, clipboard.
  const onInput = (e: Event) => {
    const el = e.currentTarget as HTMLTextAreaElement;
    if ((e as InputEvent).isComposing) return;
    if (el.value) typeText(el.value);
    el.value = '';
  };
  const onComposeEnd = (e: CompositionEvent) => {
    const el = e.currentTarget as HTMLTextAreaElement;
    if (el.value) typeText(el.value);
    el.value = '';
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.isComposing) return;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      e.shiftKey ? redo() : undo();
      return;
    }
    if (mod && e.key.toLowerCase() === 'y') {
      e.preventDefault();
      redo();
      return;
    }
    if (textKey(e)) {
      e.preventDefault();
      e.stopPropagation();
    }
  };
  const onCopy = (e: ClipboardEvent) => {
    const s = selectedText();
    if (!s) return;
    e.clipboardData?.setData('text/plain', s);
    e.preventDefault();
    if (e.type === 'cut') typeText('');
  };
  const onPaste = (e: ClipboardEvent) => {
    const s = e.clipboardData?.getData('text/plain');
    if (s) {
      e.preventDefault();
      typeText(s);
    }
  };

  return (
    <div class="dz-canvas" ref={host}>
      <div class="dz-corner" title="Rulers start at the page's top-left corner" style={{ display: showRulers.value ? '' : 'none' }} />
      <canvas ref={topRef} class="dz-ruler top" style={{ display: showRulers.value ? '' : 'none' }} onPointerDown={rulerDown('y')} onPointerMove={rulerMove} onPointerUp={rulerUp} />
      <canvas ref={leftRef} class="dz-ruler left" style={{ display: showRulers.value ? '' : 'none' }} onPointerDown={rulerDown('x')} onPointerMove={rulerMove} onPointerUp={rulerUp} />
      <canvas ref={sceneRef} class="dz-scene" />
      {clipEdit.value && page.value && findObj(page.value, clipEdit.value) && (
        <div class="dz-clipbar">
          <span>Editing the PowerClip contents</span>
          <button class="small" onClick={() => finishPowerClip()}>Finish</button>
        </div>
      )}
      <canvas
        ref={overRef}
        class="dz-over"
        tabIndex={-1}
        onPointerDown={onDown as any}
        onPointerMove={onMove as any}
        onPointerUp={onUp as any}
        onPointerCancel={onUp as any}
        onPointerLeave={() => (cursorPos.value = null)}
        onDblClick={(e) => toolImpl(tool.value).dbl?.(ptrOf(e as unknown as MouseEvent))}
        onWheel={onWheel as any}
        onContextMenu={(e) => e.preventDefault()}
      />
      <textarea
        ref={inputRef}
        class="dz-input"
        autoComplete="off"
        spellcheck={false}
        onInput={onInput}
        onCompositionEnd={onComposeEnd as any}
        onKeyDown={onKey as any}
        onCopy={onCopy as any}
        onCut={onCopy as any}
        onPaste={onPaste as any}
        onBlur={() => {
          // Clicking the property bar keeps editing; clicking the drawing decides for itself.
          void 0;
        }}
      />
    </div>
  );
}

export function cursorText(): string {
  const p = cursorPos.value, d = design.value;
  if (!p || !d) return '';
  return `${fmtUnit(p[0], d.unit)}, ${fmtUnit(p[1], d.unit)} ${d.unit}`;
}

export { stopEditing, path2d };
