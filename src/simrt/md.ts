// A small Markdown reader for simulation packs (notes, guided steps, "Science and sources" pages): headings,
// paragraphs, lists, quotes, code, tables, rules, images from the pack, links shown as text in kiosks.

export interface MdOptions {
  /** A URL for a file of the pack named in an image (null: not found). */
  asset?: (path: string) => string | null;
  /** Links can be opened (false on kiosks: the words only, the address as a tooltip). */
  links?: boolean;
}

let defaults: MdOptions = {};
/** What the runtime's pages use when nothing is given (the pack's files, kiosk or not). */
export function setMarkdownDefaults(o: MdOptions) {
  defaults = o;
}

const el = (tag: string, cls?: string) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  return e;
};

/** Inline Markdown: **bold**, *italic*, `code`, [links](url), ![pictures](file), \escapes, two-space line ends. */
export function markdownLine(source: string, o: MdOptions = defaults): DocumentFragment {
  const out = document.createDocumentFragment();
  inline(String(source ?? ''), out, o);
  return out;
}

function inline(s: string, parent: Node, o: MdOptions) {
  let text = '';
  const flush = () => {
    if (text) parent.appendChild(document.createTextNode(text));
    text = '';
  };
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === '\\' && i + 1 < s.length && /[\\`*_{}[\]()#+\-.!|<>~$]/.test(s[i + 1])) {
      text += s[i + 1];
      i += 2;
      continue;
    }
    if (c === '`') {
      const j = s.indexOf('`', i + 1);
      if (j > i) {
        flush();
        const code = el('code');
        code.textContent = s.slice(i + 1, j);
        parent.appendChild(code);
        i = j + 1;
        continue;
      }
    }
    if ((c === '*' || c === '_') && s[i + 1] === c) {
      const j = s.indexOf(c + c, i + 2);
      if (j > i + 2) {
        flush();
        const b = el('strong');
        inline(s.slice(i + 2, j), b, o);
        parent.appendChild(b);
        i = j + 2;
        continue;
      }
    }
    if ((c === '*' || c === '_') && s[i + 1] !== ' ' && s[i + 1] !== undefined && !(c === '_' && /\w/.test(s[i - 1] ?? ''))) {
      let j = i + 1;
      while (j < s.length && !(s[j] === c && s[j + 1] !== c && s[j - 1] !== ' ')) j++;
      if (j < s.length && j > i + 1) {
        flush();
        const em = el('em');
        inline(s.slice(i + 1, j), em, o);
        parent.appendChild(em);
        i = j + 1;
        continue;
      }
    }
    if (c === '!' && s[i + 1] === '[') {
      const m = /^!\[([^\]]*)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)/.exec(s.slice(i));
      if (m) {
        flush();
        const url = o.asset?.(m[2]) ?? (/^(data:|blob:)/.test(m[2]) ? m[2] : null);
        if (url) {
          const img = el('img') as HTMLImageElement;
          img.src = url;
          img.alt = m[1];
          if (m[3]) img.title = m[3];
          parent.appendChild(img);
        } else parent.appendChild(document.createTextNode(m[1]));
        i += m[0].length;
        continue;
      }
    }
    if (c === '[') {
      const m = /^\[([^\]]+)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)/.exec(s.slice(i));
      if (m) {
        flush();
        if (o.links && /^https?:|^mailto:/.test(m[2])) {
          const a = el('a') as HTMLAnchorElement;
          a.href = m[2];
          a.target = '_blank';
          a.rel = 'noopener noreferrer';
          inline(m[1], a, o);
          parent.appendChild(a);
        } else {
          const span = el('span', 'md-link');
          span.title = m[2];
          inline(m[1], span, o);
          parent.appendChild(span);
        }
        i += m[0].length;
        continue;
      }
    }
    if (c === '<' && /^<br\s*\/?>/i.test(s.slice(i))) {
      flush();
      parent.appendChild(el('br'));
      i += /^<br\s*\/?>/i.exec(s.slice(i))![0].length;
      continue;
    }
    if (c === '\n') {
      if (text.endsWith('  ')) {
        text = text.replace(/ +$/, '');
        flush();
        parent.appendChild(el('br'));
      } else text += ' ';
      i++;
      continue;
    }
    text += c;
    i++;
  }
  flush();
}

/** Block Markdown. */
export function markdownBlock(source: string, o: MdOptions = defaults): DocumentFragment {
  const out = document.createDocumentFragment();
  const lines = String(source ?? '').replace(/\r\n?/g, '\n').split('\n');
  let i = 0;
  const para: string[] = [];
  const endPara = () => {
    if (!para.length) return;
    const p = el('p');
    inline(para.join('\n'), p, o);
    out.appendChild(p);
    para.length = 0;
  };
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      endPara();
      i++;
      continue;
    }
    const fence = /^\s*(```|~~~)\s*([\w-]*)\s*$/.exec(line);
    if (fence) {
      endPara();
      const body: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith(fence[1])) body.push(lines[i++]);
      i++;
      const pre = el('pre');
      const code = el('code');
      if (fence[2]) code.className = `lang-${fence[2]}`;
      code.textContent = body.join('\n');
      pre.appendChild(code);
      out.appendChild(pre);
      continue;
    }
    const hd = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (hd) {
      endPara();
      const hx = el(`h${hd[1].length}`);
      inline(hd[2], hx, o);
      out.appendChild(hx);
      i++;
      continue;
    }
    if (/^\s*([-*_])\s*\1\s*\1[\s\-*_]*$/.test(line)) {
      endPara();
      out.appendChild(el('hr'));
      i++;
      continue;
    }
    if (/^\s*>/.test(line)) {
      endPara();
      const body: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) body.push(lines[i++].replace(/^\s*>\s?/, ''));
      const q = el('blockquote');
      q.appendChild(markdownBlock(body.join('\n'), o));
      out.appendChild(q);
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line) && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(lines[i + 1])) {
      endPara();
      const cells = (l: string) => l.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((c) => c.trim());
      const align = cells(lines[i + 1]).map((c) => (c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : ''));
      const table = el('table');
      const thead = el('thead');
      const tr = el('tr');
      cells(line).forEach((c, k) => {
        const th = el('th');
        if (align[k]) th.style.textAlign = align[k];
        inline(c, th, o);
        tr.appendChild(th);
      });
      thead.appendChild(tr);
      table.appendChild(thead);
      const tbody = el('tbody');
      i += 2;
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) {
        const row = el('tr');
        cells(lines[i]).forEach((c, k) => {
          const td = el('td');
          if (align[k]) td.style.textAlign = align[k];
          inline(c, td, o);
          row.appendChild(td);
        });
        tbody.appendChild(row);
        i++;
      }
      table.appendChild(tbody);
      out.appendChild(table);
      continue;
    }
    const li = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (li) {
      endPara();
      const ordered = /\d/.test(li[2]);
      const list = el(ordered ? 'ol' : 'ul');
      if (ordered && parseInt(li[2], 10) !== 1) (list as HTMLOListElement).start = parseInt(li[2], 10);
      const indent = li[1].length;
      while (i < lines.length) {
        const m = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(lines[i]);
        if (!m || m[1].length < indent || /\d/.test(m[2]) !== ordered) break;
        if (m[1].length > indent) {
          // A nested list: everything indented further belongs to the last item.
          const sub: string[] = [];
          while (i < lines.length && (/^\s*$/.test(lines[i]) ? false : (/^(\s*)/.exec(lines[i])![1].length > indent))) sub.push(lines[i++].slice(indent + 2));
          (list.lastElementChild ?? list).appendChild(markdownBlock(sub.join('\n'), o));
          continue;
        }
        const item = el('li');
        const text = [m[3]];
        i++;
        while (i < lines.length && lines[i].trim() && !/^(\s*)([-*+]|\d+[.)])\s+/.test(lines[i]) && /^\s{2,}/.test(lines[i])) text.push(lines[i++].trim());
        inline(text.join('\n'), item, o);
        list.appendChild(item);
      }
      out.appendChild(list);
      continue;
    }
    para.push(line.trim() === line ? line : line.replace(/^\s+/, ''));
    i++;
  }
  endPara();
  return out;
}
