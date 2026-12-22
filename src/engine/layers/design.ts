// Design layer: a page of a design (panel, label, poster, map) drawn on a screen, sharp at any size. Texts
// with {{name}} show the exhibit's variables live, or a row of the design's merge data.

import type { Layer } from '../../shared/model';
import type { DesignDoc } from '../../shared/design';
import { CanvasLayer, type Frame, type Host } from './base';
import { Fonts, ready } from '../../design/text';
import { drawPage, setAssetNames } from '../../design/render';
import { fitRect, fontFamily } from '../assets';

let fonts: Fonts | null = null;
const fontAssets = new Map<string, Promise<void>>();
const fetchFont = async (f: string) => (await fetch(`/fonts/${f}`)).arrayBuffer();

/** The fonts a design needs before it is first drawn: the bundled faces for the scripts in its texts and the
 *  exhibit's font files. The other bundled faces follow (for variables and merge rows); every font added redraws
 *  the design layers, as the fonts' version is part of their signature. */
async function fontsFor(host: Host, d: DesignDoc): Promise<void> {
  if (!fonts) fonts = new Fonts();
  await ready();
  const jobs: Promise<void>[] = [fonts.builtins(fetchFont, JSON.stringify(d)).catch(() => {})];
  for (const a of Object.values(host.exhibit()?.assets ?? {})) {
    if (a.kind !== 'font') continue;
    let p = fontAssets.get(a.id);
    if (!p) {
      const f = fonts;
      p = (async () => {
        try {
          await f.addBytes(fontFamily(a), await (await fetch(host.assets.url(a.id))).arrayBuffer(), { italic: /italic|oblique/i.test(a.name), weight: /bold/i.test(a.name) ? 700 : /light/i.test(a.name) ? 300 : 400 });
        } catch {
          /* a broken font file: the text falls back */
        }
      })();
      fontAssets.set(a.id, p);
    }
    jobs.push(p);
  }
  await Promise.all(jobs);
  void fonts.builtins(fetchFont).catch(() => {});
}

/** Rows of a merge data file (CSV with a header). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',' || c === ';' || c === '\t') {
      row.push(cell);
      cell = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      cell = '';
      if (row.some((x) => x !== '')) rows.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell);
  if (row.some((x) => x !== '')) rows.push(row);
  return rows;
}

const csvCache = new Map<string, Promise<Record<string, string>[]>>();
function mergeRows(host: Host, assetId: string): Promise<Record<string, string>[]> {
  let p = csvCache.get(assetId);
  if (!p) {
    p = fetch(host.assets.url(assetId)).then((r) => r.text()).then((t) => {
      const rows = parseCsv(t);
      const head = rows[0] ?? [];
      return rows.slice(1).map((r) => Object.fromEntries(head.map((h, i) => [h.trim(), r[i] ?? ''])));
    });
    csvCache.set(assetId, p);
  }
  return p;
}

export class DesignLayer extends CanvasLayer {
  private images = new Map<string, HTMLImageElement>();
  private epoch = 0;
  private rows: Record<string, string>[] | null = null;
  private rowsFor = '';
  /** The design whose fonts are in (it is drawn only then, so its texts never show in a stand-in face). */
  private fontsOf = '';
  private fontsWanted = '';

  constructor(layer: Layer, host: Host) {
    super(layer, host);
    this.quality = Math.min(2, Math.max(1, Number(layer.props.quality ?? 1.5)));
    setAssetNames((name) => Object.values(host.exhibit()?.assets ?? {}).find((a) => a.name === name || a.path.endsWith('/' + name))?.id ?? null);
  }

  private design(): DesignDoc | null {
    const list = this.host.exhibit()?.designs ?? [];
    return list.find((d) => d.id === this.layer.props.design) ?? list[0] ?? null;
  }

  protected signature(f: Frame): string {
    const d = this.design();
    // Variables matter only when the design uses {{…}}.
    const usesVars = d ? JSON.stringify(d).includes('{{') : false;
    return JSON.stringify([this.layer.props, d, fonts?.version ?? 0, this.epoch, usesVars ? f.vars : 0, f.lang]);
  }

  private image(id: string): HTMLImageElement | null {
    let img = this.images.get(id);
    if (!img) {
      img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => this.epoch++;
      img.src = this.host.assets.url(id);
      this.images.set(id, img);
    }
    return img.complete && img.naturalWidth ? img : null;
  }

  draw(ctx: CanvasRenderingContext2D, w: number, h: number, f: Frame) {
    const d = this.design();
    const p = this.layer.props;
    if (p.background) {
      ctx.fillStyle = p.background;
      ctx.fillRect(0, 0, w, h);
    }
    if (!d) return;
    if (this.fontsOf !== d.id) {
      if (this.fontsWanted !== d.id) {
        this.fontsWanted = d.id;
        void fontsFor(this.host, d).then(() => {
          if (this.fontsWanted !== d.id) return;
          this.fontsOf = d.id;
          this.epoch++;
        });
      }
      return;
    }
    if (!fonts) return;
    const n = Math.max(1, Math.round(Number(p.page ?? 1)));
    const page = d.pages[Math.min(d.pages.length, n) - 1];
    if (!page) return;
    // The merge row (when the design has data and a row is chosen) and the exhibit's variables.
    let record: Record<string, string> | null = Object.fromEntries(Object.entries(f.vars ?? {}).map(([k, v]) => [k, typeof v === 'object' ? JSON.stringify(v) : String(v)]));
    if (d.merge?.asset && Number(p.row ?? 0) > 0) {
      if (this.rowsFor !== d.merge.asset) {
        this.rowsFor = d.merge.asset;
        this.rows = null;
        void mergeRows(this.host, d.merge.asset).then((r) => {
          this.rows = r;
          this.epoch++;
        });
      }
      const row = this.rows?.[(Number(p.row) - 1) % Math.max(1, this.rows.length)];
      if (row) record = { ...record, ...row };
    }
    const [x, y, rw, rh] = fitRect(p.fit ?? 'contain', page.w, page.h, w, h);
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, rw, rh);
    ctx.clip();
    ctx.translate(x, y);
    ctx.scale(rw / page.w, rh / page.h);
    try {
      drawPage(ctx, { doc: d, page, fonts, image: (id) => this.image(id), view: 'normal', print: true, record }, { background: true });
    } catch (e) {
      console.warn('design layer', e);
    }
    ctx.restore();
  }
}
