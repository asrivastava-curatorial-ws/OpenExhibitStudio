// Stories to and from files: a .story.zip (story.json with the pictures and sounds it uses) to move a story between
// exhibits or keep it, and a web page of the story (its encyclopedia with maps, timelines and families) for a
// museum's web site.

import type JSZip from 'jszip';
import type { Asset, Story, StoryEntry } from '../../shared/model';
import { newId } from '../../shared/model';
import { assetUrl, saveFile } from '../../shared/api';
import { dateValue, span, wiki, backlinks, familyLayout } from '../../shared/story';
import { toast, errorToast } from '../../ui/kit';
import { doc, update } from '../state';
import { importFiles } from '../media-import';
import { storyId } from './state';

const FORMAT = 'openexhibit-story';

/** The assets a story uses (pictures, sounds, map pictures). */
export function storyAssets(s: Story): string[] {
  const ids = new Set<string>();
  for (const e of s.entries) {
    if (e.image) ids.add(e.image);
    if (e.audio) ids.add(e.audio);
  }
  for (const m of s.maps) if (m.image) ids.add(m.image);
  return [...ids];
}

const fileName = (s: string) => s.replace(/[^\p{L}\p{N} ._-]+/gu, '').trim() || 'story';

/** Puts the story's media in `zip` under media/, named uniquely; returns asset id → file name. */
async function addMedia(zip: JSZip, s: Story): Promise<Record<string, string>> {
  const d = doc.value!;
  const out: Record<string, string> = {};
  const used = new Set<string>();
  for (const id of storyAssets(s)) {
    const a = d.assets[id];
    if (!a) continue;
    const res = await fetch(assetUrl(a));
    if (!res.ok) continue;
    let name = fileName(a.name);
    for (let i = 2; used.has(name); i++) name = fileName(a.name).replace(/(\.[^.]*)?$/, (ext) => `-${i}${ext}`);
    used.add(name);
    zip.file(`media/${name}`, await res.arrayBuffer());
    out[id] = name;
  }
  return out;
}

export async function exportStory(s: Story) {
  try {
    const { default: Zip } = await import('jszip');
    const zip = new Zip();
    const media = await addMedia(zip, s);
    zip.file('story.json', JSON.stringify({ format: FORMAT, version: 1, story: s, media }, null, 1));
    const blob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
    if (await saveFile(`${fileName(s.name)}.story.zip`, blob, [{ name: 'Story', ext: ['zip'] }], 'Export the story')) toast('Story exported', 'ok');
  } catch (e) {
    errorToast(e);
  }
}

/** Adds a story from a .story.zip (or its story.json) to the exhibit, its media as new assets. */
export async function importStory(file: File): Promise<Story | null> {
  try {
    let meta: any;
    let zip: JSZip | null = null;
    if (/\.json$/i.test(file.name)) meta = JSON.parse(await file.text());
    else {
      const { default: Zip } = await import('jszip');
      zip = await Zip.loadAsync(file);
      const json = zip.file('story.json');
      if (!json) throw new Error('This file has no story in it');
      meta = JSON.parse(await json.async('string'));
    }
    const s: Story = meta?.format === FORMAT ? meta.story : meta;
    if (!s || !Array.isArray(s.entries) || !Array.isArray(s.kinds)) throw new Error('This is not a story file');
    s.relations ??= [];
    s.maps ??= [];
    s.timelines ??= [];
    s.trees ??= [];
    s.graphs ??= [];
    s.canvases ??= [];
    // Its media become assets of this exhibit.
    const ids = new Map<string, string>();
    if (zip) {
      for (const [id, name] of Object.entries((meta.media ?? {}) as Record<string, string>)) {
        const f = zip.file(`media/${name}`);
        if (!f) continue;
        const [a] = await importFiles([new File([await f.async('blob')], name)]);
        if (a) ids.set(id, a.id);
      }
    }
    const remap = (id?: string) => (id ? ids.get(id) ?? (doc.value?.assets[id] ? id : undefined) : undefined);
    for (const e of s.entries) {
      e.image = remap(e.image);
      e.audio = remap(e.audio);
      if (!e.image) delete e.image;
      if (!e.audio) delete e.audio;
    }
    for (const m of s.maps) m.image = remap(m.image) ?? '';
    s.id = newId('ST');
    if ((doc.value?.stories ?? []).some((x) => x.name === s.name)) s.name = `${s.name} (imported)`;
    update((d) => void (d.stories ??= []).push(s));
    storyId.value = s.id;
    toast(`Added “${s.name}”: ${s.entries.length} entries`, 'ok');
    return s;
  } catch (e) {
    errorToast(e);
    return null;
  }
}

// ---------------------------------------------------------------- web page

const esc = (t: string) => t.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const anchor = (id: string) => `e-${id.replace(/[^\w-]/g, '_')}`;

function imageSize(a: Asset): Promise<[number, number]> {
  if (a.width && a.height) return Promise.resolve([a.width, a.height]);
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve([img.naturalWidth, img.naturalHeight]);
    img.onerror = () => resolve([1600, 1000]);
    img.src = assetUrl(a);
  });
}

/** The story as a web page: index.html with its media, for any web server (or opened from the folder). */
export async function storyPage(s: Story): Promise<Blob> {
  const { default: Zip } = await import('jszip');
  const zip = new Zip();
  const media = await addMedia(zip, s);
  const d = doc.value!;
  const kind = (k: string) => s.kinds.find((x) => x.id === k) ?? { id: k, name: k, icon: '•', color: '#8b949e', fields: [] };
  const byId = new Map(s.entries.map((e) => [e.id, e]));
  const link = (e: StoryEntry, text = e.name) => `<a href="#${anchor(e.id)}">${esc(text)}</a>`;
  const text = (e: StoryEntry) =>
    wiki(s, e.body).map((b) => {
      const inner = b.pieces.map((p) => ('text' in p ? esc(p.text) : p.entry ? link(p.entry, p.label) : esc(p.label))).join('');
      return b.kind === 'h' ? `<h4>${inner}</h4>` : b.kind === 'li' ? `<li>${inner}</li>` : `<p>${inner}</p>`;
    }).join('\n');
  const sorted = [...s.entries].sort((a, b) => a.name.localeCompare(b.name));
  const parts: string[] = [];
  // Maps: the picture with its places, each a link to its entry.
  for (const m of s.maps) {
    const a = d.assets[m.image];
    if (!a || !media[m.image]) continue;
    const [w, h] = await imageSize(a);
    const shown = m.items.filter((it) => m.layers.find((l) => l.id === it.layer)?.visible !== false);
    const svg = shown.map((it) => {
      const e = it.entry ? byId.get(it.entry) : undefined;
      const name = esc(it.name || e?.name || '');
      const pts = it.points.map((p) => p.join(',')).join(' ');
      let shape = '';
      if (it.kind === 'zone') shape = `<polygon points="${pts}" fill="${it.color}44" stroke="${it.color}" stroke-width="${w / 600}"><title>${name}</title></polygon>`;
      else if (it.kind === 'path') shape = `<polyline points="${pts}" fill="none" stroke="${it.color}" stroke-width="${w / 400}" stroke-dasharray="${w / 120} ${w / 200}"><title>${name}</title></polyline>`;
      else if (it.kind === 'label') shape = `<text x="${it.points[0][0]}" y="${it.points[0][1]}" font-size="${it.size ?? 28}" fill="${it.color}" class="lbl">${name.toUpperCase()}</text>`;
      else shape = `<circle cx="${it.points[0][0]}" cy="${it.points[0][1]}" r="${w / 90}" fill="${it.color}" stroke="#fff" stroke-width="${w / 600}"><title>${name}</title></circle><text x="${it.points[0][0]}" y="${it.points[0][1] - w / 60}" font-size="${w / 70}" class="pin">${name}</text>`;
      return e ? `<a href="#${anchor(e.id)}">${shape}</a>` : shape;
    }).join('');
    parts.push(`<section class="map"><h2>${esc(m.name)}</h2><div class="mapbox"><img src="media/${esc(media[m.image])}" alt="${esc(m.name)}"><svg viewBox="0 0 ${w} ${h}">${svg}</svg></div></section>`);
  }
  // Timelines: what happened when, in order.
  for (const t of s.timelines) {
    const rows = [...t.items].sort((a, b) => dateValue(a.start) - dateValue(b.start)).map((it) => {
      const e = it.entry ? byId.get(it.entry) : undefined;
      const lane = t.lanes.find((l) => l.id === it.lane);
      return `<tr><td class="when">${esc(span({ start: it.start, end: it.end }))}</td><td>${e ? link(e, it.title || e.name) : esc(it.title)}</td><td class="lane" style="color:${lane?.color ?? '#8b949e'}">${esc(lane?.name ?? '')}</td></tr>`;
    }).join('');
    parts.push(`<section><h2>${esc(t.name)}</h2><table class="tl">${rows}</table></section>`);
  }
  // Family trees: generations, partners together.
  for (const tr of s.trees) {
    const lay = familyLayout(s, tr.root, tr.depth);
    const gens: string[] = [];
    for (let g = 0; g < lay.height; g++) {
      const people = lay.nodes.filter((n) => n.y === g).sort((a, b) => a.x - b.x).map((n) => byId.get(n.id)).filter(Boolean) as StoryEntry[];
      gens.push(`<li><b>Generation ${g + 1}</b>: ${people.map((e) => `${link(e)}${span(e) ? ` <small>(${esc(span(e))})</small>` : ''}`).join(', ')}</li>`);
    }
    parts.push(`<section><h2>${esc(tr.name)}</h2><ol class="gens">${gens.join('')}</ol></section>`);
  }
  // The entries.
  const entries = sorted.map((e) => {
    const k = kind(e.kind);
    const img = e.image && media[e.image] ? `<img src="media/${esc(media[e.image])}" alt="${esc(e.name)}">` : '';
    const facts = [
      ...(span(e) ? [['When', esc(span(e))]] : []),
      ...k.fields.filter((f) => e.fields[f.key]).map((f) => [esc(f.label), esc(e.fields[f.key])]),
      ...(e.parents?.length ? [['Parents', e.parents.map((p) => byId.get(p)).filter(Boolean).map((x) => link(x!)).join(', ')]] : []),
      ...(e.partners?.length ? [['Partners', e.partners.map((p) => byId.get(p)).filter(Boolean).map((x) => link(x!)).join(', ')]] : []),
    ].map(([a, b]) => `<tr><th>${a}</th><td>${b}</td></tr>`).join('');
    const rel = s.relations.filter((r) => r.from === e.id || r.to === e.id).map((r) => {
      const other = byId.get(r.from === e.id ? r.to : r.from);
      return other ? `<li>${r.from === e.id ? `${esc(r.label)} ${link(other)}` : `${esc(r.back || `← ${r.label}`)} ${link(other)}`}</li>` : '';
    }).join('');
    const back = backlinks(s, e.id).map((x) => link(x)).join(', ');
    const audio = e.audio && media[e.audio] ? `<audio controls src="media/${esc(media[e.audio])}"></audio>` : '';
    return `<article id="${anchor(e.id)}"><aside style="border-color:${k.color}">${img}<div class="kind" style="color:${k.color}">${esc(k.icon)} ${esc(k.name)}</div><table>${facts}</table></aside>
<h3>${esc(e.name)}</h3>${e.summary ? `<p class="lede">${esc(e.summary)}</p>` : ''}${audio}
${text(e)}
${rel ? `<ul class="rel">${rel}</ul>` : ''}${back ? `<p class="back">Mentioned in: ${back}</p>` : ''}</article>`;
  }).join('\n');
  const index = sorted.map((e) => `<li>${esc(kind(e.kind).icon)} ${link(e)}</li>`).join('');
  const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(s.name)}</title>
<style>
body{margin:0;background:#0d1117;color:#e6edf3;font:16px/1.6 "Noto Sans",system-ui,sans-serif}
main{max-width:1100px;margin:0 auto;padding:24px}
h1,h2,h3{font-family:"JetBrains Mono",ui-monospace,monospace}
a{color:#58a6ff}h2{border-bottom:1px solid #30363d;padding-bottom:6px;margin-top:48px}
.index{columns:3 220px;padding-left:18px}
.mapbox{position:relative}.mapbox img{width:100%;display:block;border-radius:8px}.mapbox svg{position:absolute;inset:0;width:100%;height:100%}
.mapbox .pin{fill:#fff;text-anchor:middle;font-weight:700;paint-order:stroke;stroke:#000a;stroke-width:4px}
.mapbox .lbl{text-anchor:middle;font-weight:700;letter-spacing:.08em;paint-order:stroke;stroke:#0008;stroke-width:3px}
.tl{border-collapse:collapse;width:100%}.tl td{padding:6px 10px;border-bottom:1px solid #21262d}.when{white-space:nowrap;color:#d29922;font-family:"JetBrains Mono",monospace}.lane{font-size:13px}
article{border-top:1px solid #21262d;padding:24px 0;overflow:hidden}
aside{float:right;width:260px;margin:0 0 12px 24px;border:1px solid #30363d;border-left-width:4px;border-radius:10px;padding:10px;background:#161b22;font-size:14px}
aside img{width:100%;border-radius:6px}aside th{text-align:left;color:#8b949e;font-weight:500;padding-right:8px;vertical-align:top}
.kind{font-weight:700;margin:6px 0}.lede{color:#c9d1d9;font-size:18px}.back{color:#8b949e;font-size:14px}.rel{color:#c9d1d9}
@media(max-width:700px){aside{float:none;width:auto;margin:0 0 12px}}
</style></head><body><main>
<h1>${esc(s.name)}</h1>
<h2>Entries</h2><ul class="index">${index}</ul>
${parts.join('\n')}
<h2>Encyclopedia</h2>
${entries}
</main></body></html>`;
  zip.file('index.html', html);
  return zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
}

export async function exportStoryPage(s: Story) {
  try {
    const blob = await storyPage(s);
    if (await saveFile(`${fileName(s.name)} (web page).zip`, blob, [{ name: 'Web page', ext: ['zip'] }], 'Save the story as a web page')) toast('Web page saved: unzip it onto any web server', 'ok');
  } catch (e) {
    errorToast(e);
  }
}
