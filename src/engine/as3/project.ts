// An animation's ActionScript as one project for the compiler: its class files, a class for each
// symbol exported for ActionScript that has no file, and every timeline's frame scripts, button
// scripts and instance names.

import type { AnimElement, AnimTimeline, Animation } from '../../shared/model';
import { compile, type CompileInput, type Compiled, type TimelineSource } from './compiler';
import { CATALOG } from './runtime/index';

function instancesOf(anim: Animation, tl: AnimTimeline): { name: string; type: string }[] {
  const out = new Map<string, string>();
  const walk = (list: AnimElement[]) => {
    for (const el of list) {
      if (el.kind === 'group') walk(el.children);
      const name = (el as any).name as string | undefined;
      if (!name || out.has(name)) continue;
      if (el.kind === 'instance') {
        const sym = anim.library.find((s) => s.id === el.symbol);
        if (!sym || sym.kind === 'graphic') continue;
        out.set(name, sym.linkage || (sym.kind === 'button' ? 'flash.display.SimpleButton' : 'flash.display.MovieClip'));
      } else if (el.kind === 'text') out.set(name, 'flash.text.TextField');
      else if (el.kind === 'bitmap') out.set(name, 'flash.display.Bitmap');
    }
  };
  for (const l of tl.layers) for (const k of l.keyframes) walk(k.elements);
  return [...out].map(([name, type]) => ({ name, type }));
}

function timelineSource(anim: Animation, id: string, name: string, tl: AnimTimeline, cls: string | undefined): TimelineSource {
  const frames: TimelineSource['frames'] = [];
  const buttons: TimelineSource['buttons'] = [];
  for (const l of tl.layers) {
    for (const k of l.keyframes) {
      if (k.script?.trim()) frames.push({ layer: l.id, layerName: l.name, frame: k.at, source: k.script });
      for (const el of k.elements) {
        if (el.kind === 'instance' && el.onRelease?.trim() && !buttons.some((b) => b.id === el.id)) {
          buttons.push({ id: el.id, source: el.onRelease, label: `Button ${el.name || ''} (layer ${l.name})`.replace('  ', ' ') });
        }
      }
    }
  }
  return { id, name, cls: cls || undefined, frames, buttons, instances: instancesOf(anim, tl) };
}

/** The compiler's input for an animation. */
export function projectOf(anim: Animation): CompileInput {
  const files = (anim.classes ?? []).map((f) => ({ file: f.path, source: f.source }));
  // Symbols exported for ActionScript with no class file get a plain class (as Flash makes them).
  for (const s of anim.library) {
    if (!s.linkage?.trim()) continue;
    const full = s.linkage.trim();
    const short = full.slice(full.lastIndexOf('.') + 1), pkg = full.includes('.') ? full.slice(0, full.lastIndexOf('.')) : '';
    const path = `${full.replace(/\./g, '/')}.as`;
    const defined = files.some((f) => f.file === path || new RegExp(`\\bclass\\s+${short}\\b`).test(f.source) && (pkg ? new RegExp(`package\\s+${pkg.replace(/\./g, '\\.')}\\b`).test(f.source) : /package\s*\{/.test(f.source)));
    if (defined) continue;
    const base = s.base?.trim() || (s.kind === 'button' ? 'flash.display.SimpleButton' : 'flash.display.MovieClip');
    files.push({ file: `(linkage) ${full}`, source: `package ${pkg} { public dynamic class ${short} extends ${base} { public function ${short}() { super(); } } }` });
  }
  const timelines: TimelineSource[] = [timelineSource(anim, 'main', 'Main timeline', anim.timeline, anim.docClass)];
  for (const s of anim.library) if (s.kind !== 'graphic') timelines.push(timelineSource(anim, s.id, s.name, s.timeline, s.linkage));
  return { files, timelines };
}

const cache = new WeakMap<Animation, Compiled>();

/** Compiles an animation's ActionScript (cached per animation document). */
export function compileAnimation(anim: Animation): Compiled {
  let c = cache.get(anim);
  if (!c) {
    c = compile(projectOf(anim), CATALOG);
    if (anim.docClass?.trim() && !c.classes.includes(anim.docClass.trim()) && !c.errors.some((e) => !e.warning)) {
      c = { ...c, code: '', errors: [...c.errors, { file: '', line: 1, col: 1, code: 5001, message: `The document class ${anim.docClass} was not found: add an ActionScript file for it, or clear the document class.` }] };
    }
    cache.set(anim, c);
  }
  return c;
}

/** One line for an error: where it is and what is wrong. */
export function describeError(e: { file: string; line: number; col?: number; code: number; message: string; timeline?: string; layer?: string; frame?: number; warning?: boolean }): string {
  const where = e.file ? `${e.file}, line ${e.line}` : `${e.timeline ?? 'Timeline'}, layer ${e.layer ?? '?'}, frame ${(e.frame ?? 0) + 1}, line ${e.line}`;
  return `${where}: ${e.warning ? 'Warning' : 'Error'} ${e.code}: ${e.message}`;
}
