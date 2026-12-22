// Exporting an animation as one web page: the player, the animation and its pictures and sounds
// all inside a single .html file that plays anywhere (a browser, a kiosk, a museum website).
import type { AnimElement, Animation, Paint } from '../../shared/model';
import { assetUrl, saveFile } from '../../shared/api';
import { toast } from '../../ui/kit';
import { doc } from '../state';
// Built on its own (no imports left), so its code can go inside the page.
import playerUrl from '../../engine/anim/standalone?worker&url';

/** Pictures and sounds an animation uses. */
export function usedAssets(a: Animation): string[] {
  const out = new Set<string>();
  const paint = (p: Paint | undefined) => {
    if (p && typeof p === 'object' && p.type === 'bitmap') out.add(p.asset);
  };
  const walk = (list: AnimElement[]) => {
    for (const el of list) {
      if (el.kind === 'bitmap') out.add(el.asset);
      if (el.kind === 'shape') for (const p of el.paths) {
        paint(p.fill);
        paint(p.stroke);
      }
      if (el.kind === 'group') walk(el.children);
    }
  };
  for (const tl of [a.timeline, ...a.library.map((s) => s.timeline)]) {
    for (const l of tl.layers) for (const k of l.keyframes) {
      if (k.sound) out.add(k.sound);
      walk(k.elements);
    }
  }
  // Sounds and pictures named in scripts (exhibit.sound('id'), new URLRequest("click.mp3")).
  const scripts = JSON.stringify(a);
  for (const [id, as] of Object.entries(doc.value?.assets ?? {})) {
    if (scripts.includes(`'${id}'`) || scripts.includes(`\\"${id}\\"`)) out.add(id);
    const file = as.path.split('/').pop() ?? '';
    if (as.name && (scripts.includes(`\\"${as.name}\\"`) || scripts.includes(`'${as.name}'`) || (file && (scripts.includes(`\\"${file}\\"`) || scripts.includes(`'${file}'`))))) out.add(id);
  }
  return [...out];
}

function dataUrl(b: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(b);
  });
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/** The whole page as text. */
export async function animationPage(a: Animation): Promise<string> {
  const res = await fetch(playerUrl);
  if (!res.ok) throw new Error('The player for exported pages is missing from this build.');
  const code = await res.text();
  if (/^\s*import\s/m.test(code)) throw new Error('Exporting needs the built app (this development page loads the player in pieces).');
  const assets: Record<string, string> = {};
  for (const id of usedAssets(a)) {
    const as = doc.value?.assets[id];
    if (!as) continue;
    const r = await fetch(assetUrl(as));
    if (r.ok) assets[id] = await dataUrl(await r.blob());
  }
  // ActionScript finds sounds and pictures by name (new Sound(new URLRequest("click.mp3"))).
  const names = Object.fromEntries(Object.keys(assets).map((id) => [id, doc.value?.assets[id]?.name ?? id]));
  const json = JSON.stringify({ anim: a, assets, names }).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  const bg = a.background || '#000000';
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="generator" content="OpenExhibit Studio">
<title>${esc(a.name)}</title>
<style>html,body{margin:0;height:100%;background:${esc(bg)};overflow:hidden}canvas{display:block;width:100vw;height:100vh;touch-action:none}</style>
</head>
<body>
<canvas id="stage" aria-label="${esc(a.name)}"></canvas>
<script>window.__OEX_ANIM__=${json};</script>
<script>${code.replace(/<\/script/gi, '<\\/script')}</script>
</body>
</html>
`;
}

export async function exportHtml(a: Animation) {
  const html = await animationPage(a);
  const name = `${a.name.replace(/[^\w .-]+/g, '').trim() || 'animation'}.html`;
  const path = await saveFile(name, new Blob([html], { type: 'text/html' }), [{ name: 'Web page', ext: ['html'] }], 'Export the animation as a web page');
  if (path) toast(`Exported ${path}`, 'ok');
}
