// A deck as a PowerPoint file (.pptx, Office Open XML) to show or hand out without the live session: one slide per
// slide in the deck's colours, with its picture; quiz questions are followed by an answer slide. Written from the
// format's own parts (presentation, a master, a blank layout, a theme, slides) with JSZip; no template file.
import JSZip from 'jszip';
import type { Deck, Slide } from '../shared/model';

const W = 12192000, H = 6858000; // 16:9, 13.333 × 7.5 in

/** Colours for the deck themes: background, text, muted text, panel, accent, good. */
const THEME_COLORS: Record<string, [string, string, string, string, string, string]> = {
  dark: ['0D1117', 'E6EDF3', '8B949E', '161B22', '58A6FF', '3FB950'],
  light: ['FFFFFF', '1F2328', '59636E', 'F6F8FA', '0969DA', '1A7F37'],
  aurora: ['1B1446', 'FFFFFF', 'C9C3FF', '2E2766', '7EE8FA', '5EF38C'],
  ocean: ['03396C', 'F0FBFF', 'A5D8FF', '0B4A80', 'FFD166', '6EE7B7'],
  sunset: ['5F0F40', 'FFFAF3', 'FFD6C0', '7A1E50', 'FFE066', 'B9FBC0'],
  forest: ['0B3D2E', 'F1FAEE', 'B7E4C7', '17503D', 'FFD166', '95D5B2'],
  paper: ['F8F4EC', '2B2118', '7A6A58', 'FFFFFF', 'C2410C', '2F855A'],
};
const TILES = ['E5534B', '3B82F6', 'D29922', '3FB950', 'A371F7', 'EC6CB9', '39C5CF', 'F0883E'];

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const NS = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

export interface Picture { data: Uint8Array; ext: 'png' | 'jpeg' | 'gif' }

/** A shape: a filled rounded box (or none) with paragraphs of text. */
function box(id: number, x: number, y: number, w: number, h: number, paras: { text: string; size: number; color: string; bold?: boolean; align?: 'l' | 'ctr' | 'r' }[], fill?: string, anchor: 't' | 'ctr' | 'b' = 't'): string {
  const ps = paras.map((p) => `<a:p><a:pPr algn="${p.align ?? 'l'}"/><a:r><a:rPr lang="en-GB" sz="${Math.round(p.size * 100)}" b="${p.bold ? 1 : 0}" dirty="0"><a:solidFill><a:srgbClr val="${p.color}"/></a:solidFill><a:latin typeface="Noto Sans"/></a:rPr><a:t>${esc(p.text)}</a:t></a:r></a:p>`).join('');
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="Box ${id}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${Math.round(x)}" y="${Math.round(y)}"/><a:ext cx="${Math.round(w)}" cy="${Math.round(h)}"/></a:xfrm><a:prstGeom prst="${fill ? 'roundRect' : 'rect'}"><a:avLst/></a:prstGeom>${fill ? `<a:solidFill><a:srgbClr val="${fill}"/></a:solidFill>` : '<a:noFill/>'}</p:spPr><p:txBody><a:bodyPr wrap="square" lIns="182880" tIns="91440" rIns="182880" bIns="91440" anchor="${anchor}"><a:normAutofit/></a:bodyPr><a:lstStyle/>${ps || '<a:p><a:endParaRPr lang="en-GB"/></a:p>'}</p:txBody></p:sp>`;
}

function picture(id: number, rid: string, x: number, y: number, w: number, h: number): string {
  return `<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="Picture ${id}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="${rid}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x="${Math.round(x)}" y="${Math.round(y)}"/><a:ext cx="${Math.round(w)}" cy="${Math.round(h)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`;
}

function slideXml(bg: string, shapes: string): string {
  return `${XML}<p:sld ${NS}><p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="${bg}"/></a:solidFill><a:effectLst/></p:bgPr></p:bg><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>${shapes}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`;
}

/** Picture size fitted into a box, keeping its shape (pixel size read from PNG, JPEG or GIF headers). */
export function pictureSize(p: Picture): [number, number] {
  const d = p.data;
  const u16 = (i: number, le = false) => (le ? d[i] | (d[i + 1] << 8) : (d[i] << 8) | d[i + 1]);
  if (p.ext === 'png' && d.length > 24) return [(d[16] << 24) | (d[17] << 16) | u16(18), (d[20] << 24) | (d[21] << 16) | u16(22)];
  if (p.ext === 'gif' && d.length > 10) return [u16(6, true), u16(8, true)];
  for (let i = 2; i + 9 < d.length; ) {
    if (d[i] !== 0xff) break;
    const m = d[i + 1], len = u16(i + 2);
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return [u16(i + 7), u16(i + 5)];
    i += 2 + len;
  }
  return [4, 3];
}

function fit(p: Picture, x: number, y: number, w: number, h: number): [number, number, number, number] {
  const [pw, ph] = pictureSize(p);
  const s = Math.min(w / Math.max(1, pw), h / Math.max(1, ph));
  return [x + (w - pw * s) / 2, y + (h - ph * s) / 2, pw * s, ph * s];
}

const answerOf = (s: Slide): string => {
  const opts = s.options ?? [];
  switch (s.type) {
    case 'choice': case 'multi': case 'image-choice': return opts.filter((o) => o.correct).map((o) => o.text).join(', ');
    case 'type': return s.accepted?.[0] ?? '';
    case 'number': return `${s.answer ?? 0}${s.tolerance ? ` ± ${s.tolerance}` : ''}`;
    case 'order': return opts.map((o) => o.text).join(' → ');
    case 'match': return (s.pairs ?? []).map(([a, b]) => `${a} = ${b}`).join(' · ');
    case 'categorise': return (s.groups ?? []).map((g) => `${g.name}: ${g.items.join(', ')}`).join(' · ');
    default: return '';
  }
};

const SCORED = new Set(['choice', 'multi', 'image-choice', 'type', 'number', 'order', 'match', 'categorise', 'pin']);
const ACTIVITY: Record<string, string> = {
  poll: 'Poll', wordcloud: 'Word cloud — send your words', scale: 'Rate each statement', ranking: 'Rank these', ideas: 'Share your ideas',
  qa: 'Questions and answers', spinner: 'Spin the wheel', type: 'Type your answer', number: 'Guess the number', pin: 'Find it on the picture',
  categorise: 'Sort these', match: 'Match the pairs', order: 'Put these in order',
};

/** The slides of a PowerPoint file for a deck (with the deck's pictures, as `pictures` gives them). */
export async function deckToPptx(deck: Deck, pictures: (id: string) => Promise<Picture | null>, o: { answers?: boolean } = {}): Promise<Blob> {
  const [bg, fg, muted, panel, accent, good] = THEME_COLORS[deck.settings.theme] ?? THEME_COLORS.dark;
  const zip = new JSZip();
  const slides: { xml: string; rels: string[] }[] = [];
  const media: { name: string; data: Uint8Array }[] = [];
  const M = 457200; // half an inch
  for (const s of deck.slides) {
    let id = 2;
    const rels: string[] = [];
    const shapes: string[] = [];
    const pic = s.image ? await pictures(s.image) : null;
    const embed = (p: Picture) => {
      const name = `image${media.length + 1}.${p.ext}`;
      media.push({ name, data: p.data });
      rels.push(`<Relationship Id="rId${rels.length + 2}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/${name}"/>`);
      return `rId${rels.length + 1}`;
    };
    const kind = s.type;
    if (kind === 'content') {
      const layout = s.layout ?? 'title';
      if (layout === 'quote') {
        shapes.push(box(id++, M * 2, M * 2, W - M * 4, H * 0.5, [{ text: `“${s.title}”`, size: 40, color: fg }], undefined, 'ctr'));
        if (s.body) shapes.push(box(id++, M * 2, H * 0.68, W - M * 4, M * 2, [{ text: `— ${s.body}`, size: 24, color: muted, align: 'r' }]));
      } else if (layout === 'number') {
        shapes.push(box(id++, M, M * 2, W - 2 * M, H * 0.42, [{ text: s.title, size: 120, color: accent, bold: true, align: 'ctr' }], undefined, 'ctr'));
        if (s.body) shapes.push(box(id++, M * 2, H * 0.62, W - M * 4, M * 3, [{ text: s.body, size: 28, color: fg, align: 'ctr' }]));
      } else if (layout === 'columns') {
        const [left, right] = (s.body ?? '').split(/\n\s*-{3,}\s*\n/);
        shapes.push(box(id++, M, M, W - 2 * M, M * 2, [{ text: s.title, size: 40, color: fg, bold: true }]));
        const cw = (W - 3 * M) / 2;
        [left ?? '', right ?? ''].forEach((part, i) => shapes.push(box(id++, M + i * (cw + M), M * 3.5, cw, H - M * 4.5, part.split('\n').filter((l) => l.trim()).map((l) => ({ text: `• ${l.replace(/^[-•*]\s*/, '')}`, size: 24, color: fg })), panel)));
      } else {
        const lines = (s.body ?? '').split('\n').filter((l) => l.trim());
        const bulletsOn = layout === 'bullets';
        const pw = pic && layout !== 'image' ? W * 0.42 : 0;
        if (layout === 'statement') shapes.push(box(id++, M, M, W - 2 * M, H - 2 * M, [{ text: s.title, size: 54, color: fg, bold: true, align: 'ctr' }], undefined, 'ctr'));
        else if (layout === 'image' && pic) {
          shapes.push(box(id++, M, M * 0.5, W - 2 * M, M * 1.5, [{ text: s.title, size: 32, color: fg, bold: true, align: 'ctr' }]));
          const r = embed(pic);
          shapes.push(picture(id++, r, ...fit(pic, M, M * 2.2, W - 2 * M, H - M * 2.7)));
        } else {
          shapes.push(box(id++, M, M, W - 2 * M - pw, M * 2.6, [{ text: s.title, size: pw ? 36 : 48, color: fg, bold: true, align: pw || bulletsOn ? 'l' : 'ctr' }], undefined, 'b'));
          if (lines.length) shapes.push(box(id++, M, M * 4, W - 2 * M - pw, H - M * 5, lines.map((l) => ({ text: bulletsOn ? `• ${l.replace(/^[-•*]\s*/, '')}` : l, size: 26, color: fg, align: pw || bulletsOn ? 'l' : 'ctr' }))));
          if (pic && pw) {
            const r = embed(pic);
            shapes.push(picture(id++, r, ...fit(pic, W - pw - M * 0.5, M, pw - M * 0.5, H - 2 * M)));
          }
        }
      }
    } else {
      // A question or an activity: the question, the options as coloured tiles (or what to do), the picture.
      const pw = pic ? W * 0.34 : 0;
      shapes.push(box(id++, M, M * 0.6, W - 2 * M - pw, M * 2.4, [{ text: s.title, size: 36, color: fg, bold: true }], undefined, 'ctr'));
      if (ACTIVITY[kind] && !(s.options ?? []).length) shapes.push(box(id++, M, M * 3.3, W - 2 * M - pw, M, [{ text: ACTIVITY[kind], size: 22, color: muted }]));
      // Items in an order that does not give the answer away (order and sort items turned round, match answers moved on).
      const turn = <T,>(a: T[], k = 1) => (a.length > 1 ? [...a.slice(k % a.length), ...a.slice(0, k % a.length)] : a);
      const rights = turn((s.pairs ?? []).map((p) => p[1]));
      const items = kind === 'match' ? (s.pairs ?? []).map((p, i) => `${p[0]}   ·   ${rights[i]}`)
        : kind === 'categorise' ? turn((s.groups ?? []).flatMap((g) => g.items), 1)
        : kind === 'order' ? turn((s.options ?? []).map((o) => o.text), 2).reverse()
        : kind === 'scale' ? s.statements ?? [] : (s.options ?? []).map((o) => o.text);
      if (kind === 'categorise') shapes.push(box(id++, M, H - M * 1.4, W - 2 * M - pw, M, [{ text: `Groups: ${(s.groups ?? []).map((g) => g.name).join(' · ')}`, size: 20, color: muted }]));
      const n = items.length;
      if (n) {
        const cols = n > 4 ? 2 : n <= 2 ? n : 2, rows = Math.ceil(n / cols), gap = M * 0.4;
        const tw = (W - 2 * M - pw - gap * (cols - 1)) / cols, th = Math.min(M * 2.2, (H - M * 4.6 - gap * (rows - 1)) / rows);
        items.forEach((t, i) => {
          const x = M + (i % cols) * (tw + gap), y = M * 3.6 + Math.floor(i / cols) * (th + gap);
          shapes.push(box(id++, x, y, tw, th, [{ text: `${'ABCDEFGH'[i] ?? ''}   ${t}`, size: 24, color: 'FFFFFF', bold: true }], TILES[i % TILES.length], 'ctr'));
        });
      }
      if (pic) {
        const r = embed(pic);
        shapes.push(picture(id++, r, ...fit(pic, W - pw - M * 0.5, M * 0.6, pw - M * 0.5, H - M * 1.2)));
      }
      if (s.seconds) shapes.push(box(id++, W - M * 3.2, H - M * 1.3, M * 2.8, M, [{ text: `⏱ ${s.seconds} s`, size: 18, color: muted, align: 'r' }]));
    }
    slides.push({ xml: slideXml(bg, shapes.join('')), rels });
    // The answer, on its own slide after a quiz question.
    if (o.answers !== false && SCORED.has(kind) && answerOf(s)) {
      const sh = [
        box(2, M, M, W - 2 * M, M * 1.6, [{ text: s.title, size: 24, color: muted }]),
        box(3, M, M * 3, W - 2 * M, M * 3.4, [{ text: 'Answer', size: 22, color: good, bold: true }, { text: answerOf(s), size: 40, color: fg, bold: true }], panel, 'ctr'),
      ];
      if (s.explanation) sh.push(box(4, M, M * 7, W - 2 * M, M * 1.8, [{ text: s.explanation, size: 22, color: fg }]));
      slides.push({ xml: slideXml(bg, sh.join('')), rels: [] });
    }
  }

  const ct = [
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
    '<Default Extension="xml" ContentType="application/xml"/>',
    '<Default Extension="png" ContentType="image/png"/>',
    '<Default Extension="jpeg" ContentType="image/jpeg"/>',
    '<Default Extension="gif" ContentType="image/gif"/>',
    '<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>',
    '<Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>',
    '<Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>',
    '<Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>',
    '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>',
    '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>',
    ...slides.map((_, i) => `<Override PartName="/ppt/slides/slide${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`),
  ];
  zip.file('[Content_Types].xml', `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">${ct.join('')}</Types>`);
  zip.file('_rels/.rels', `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/></Relationships>`);
  zip.file('docProps/core.xml', `${XML}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${esc(deck.title)}</dc:title><dc:creator>OpenExhibit Studio</dc:creator></cp:coreProperties>`);
  zip.file('docProps/app.xml', `${XML}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>OpenExhibit Studio</Application><Slides>${slides.length}</Slides></Properties>`);
  zip.file('ppt/presentation.xml', `${XML}<p:presentation ${NS} saveSubsetFonts="1"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst>${slides.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 3}"/>`).join('')}</p:sldIdLst><p:sldSz cx="${W}" cy="${H}"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`);
  zip.file('ppt/_rels/presentation.xml.rels', `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/>${slides.map((_, i) => `<Relationship Id="rId${i + 3}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${i + 1}.xml"/>`).join('')}</Relationships>`);
  const emptyTree = '<p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr></p:spTree>';
  zip.file('ppt/slideMasters/slideMaster1.xml', `${XML}<p:sldMaster ${NS}><p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg>${emptyTree}</p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst></p:sldMaster>`);
  zip.file('ppt/slideMasters/_rels/slideMaster1.xml.rels', `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/></Relationships>`);
  zip.file('ppt/slideLayouts/slideLayout1.xml', `${XML}<p:sldLayout ${NS} type="blank" preserve="1"><p:cSld name="Blank">${emptyTree}</p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`);
  zip.file('ppt/slideLayouts/_rels/slideLayout1.xml.rels', `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/></Relationships>`);
  zip.file('ppt/theme/theme1.xml', themeXml(bg, fg, accent));
  slides.forEach((s, i) => {
    zip.file(`ppt/slides/slide${i + 1}.xml`, s.xml);
    zip.file(`ppt/slides/_rels/slide${i + 1}.xml.rels`, `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>${s.rels.join('')}</Relationships>`);
  });
  for (const m of media) zip.file(`ppt/media/${m.name}`, m.data);
  return zip.generateAsync({ type: 'blob', compression: 'DEFLATE', mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' });
}

function themeXml(bg: string, fg: string, accent: string): string {
  const fill = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>';
  const line = (w: number) => `<a:ln w="${w}"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln>`;
  return `${XML}<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="OpenExhibit"><a:themeElements><a:clrScheme name="OpenExhibit"><a:dk1><a:srgbClr val="${fg}"/></a:dk1><a:lt1><a:srgbClr val="${bg}"/></a:lt1><a:dk2><a:srgbClr val="1F2328"/></a:dk2><a:lt2><a:srgbClr val="F6F8FA"/></a:lt2><a:accent1><a:srgbClr val="${accent}"/></a:accent1><a:accent2><a:srgbClr val="E5534B"/></a:accent2><a:accent3><a:srgbClr val="3FB950"/></a:accent3><a:accent4><a:srgbClr val="D29922"/></a:accent4><a:accent5><a:srgbClr val="A371F7"/></a:accent5><a:accent6><a:srgbClr val="39C5CF"/></a:accent6><a:hlink><a:srgbClr val="58A6FF"/></a:hlink><a:folHlink><a:srgbClr val="A371F7"/></a:folHlink></a:clrScheme><a:fontScheme name="OpenExhibit"><a:majorFont><a:latin typeface="Noto Sans"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont><a:minorFont><a:latin typeface="Noto Sans"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont></a:fontScheme><a:fmtScheme name="OpenExhibit"><a:fillStyleLst>${fill}${fill}${fill}</a:fillStyleLst><a:lnStyleLst>${line(6350)}${line(12700)}${line(19050)}</a:lnStyleLst><a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst><a:bgFillStyleLst>${fill}${fill}${fill}</a:bgFillStyleLst></a:fmtScheme></a:themeElements><a:objectDefaults/><a:extraClrSchemeLst/></a:theme>`;
}

