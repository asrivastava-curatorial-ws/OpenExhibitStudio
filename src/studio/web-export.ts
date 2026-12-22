// Exported web pages (tours, AR): a built page with the scripts, styles and fonts it loads, as a folder for any web
// server, its addresses made relative.

import type JSZip from 'jszip';

/** A zip holding `page` (e.g. /tour.html) as index.html with everything it loads. */
export async function pageZip(page: string): Promise<JSZip> {
  const { default: Zip } = await import('jszip');
  const zip = new Zip();
  const res = await fetch(page);
  if (!res.ok) throw new Error(`The page ${page} is missing from this build`);
  let html = await res.text();
  const files = new Set<string>();
  for (const m of html.matchAll(/(?:src|href)="(\/[^"#?]+)"/g)) files.add(m[1]);
  const fetched = new Set<string>();
  const grab = async (path: string) => {
    if (fetched.has(path)) return;
    fetched.add(path);
    const r = await fetch(path);
    if (!r.ok) return;
    if (/\.css$/.test(path)) {
      let css = await r.text();
      const depth = path.split('/').length - 2;
      const up = depth > 0 ? '../'.repeat(depth) : './';
      for (const m of css.matchAll(/url\(['"]?(\/[^'")]+)['"]?\)/g)) await grab(m[1]);
      css = css.replace(/url\((['"]?)\//g, `url($1${up}`);
      zip.file(path.slice(1), css);
    } else if (/\.m?js$/.test(path)) {
      const js = await r.text();
      // Chunks the page loads import each other by relative paths.
      for (const m of js.matchAll(/from\s*["']\.\/([^"']+)["']|import\(["']\.\/([^"']+)["']\)/g)) {
        const dir = path.slice(0, path.lastIndexOf('/') + 1);
        await grab(dir + (m[1] ?? m[2]));
      }
      zip.file(path.slice(1), js);
    } else zip.file(path.slice(1), await r.arrayBuffer());
  };
  for (const f of files) await grab(f);
  html = html.replace(/(src|href)="\//g, '$1="./');
  zip.file('index.html', html);
  return zip;
}
