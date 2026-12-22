// 'simulatorium/yaml.js' for simulation packs: the documents of a YAML text, in the subset that Kubernetes
// manifests and Compose files use (block maps and lists, flow [ ] and { }, quoted and block scalars, comments,
// several documents separated by ---). Anchors, tags and complex keys are not read.

interface Line { indent: number; text: string; raw: string; n: number }

export function parseYaml(source: string): any[] {
  const docs: string[][] = [[]];
  for (const raw of String(source ?? '').replace(/\r\n?/g, '\n').split('\n')) {
    if (/^---(\s|$)/.test(raw)) {
      docs.push([]);
      const rest = raw.slice(3).trim();
      if (rest && !rest.startsWith('#')) docs[docs.length - 1].push(rest);
      continue;
    }
    if (/^\.\.\.(\s|$)/.test(raw)) {
      docs.push([]);
      continue;
    }
    if (/^%/.test(raw) && docs[docs.length - 1].length === 0) continue; // directives
    docs[docs.length - 1].push(raw);
  }
  const out: any[] = [];
  for (const d of docs) {
    if (!d.some((l) => stripComment(l).trim())) continue;
    out.push(new Reader(d).document());
  }
  return out;
}

/** The text of a line without its comment (a # at the start or after a space, outside quotes). */
function stripComment(line: string): string {
  let q = '';
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (q === '"' && c === '\\') i++;
      else if (c === q) q = '';
    } else if (c === '"' || c === "'") {
      if (i === 0 || /[\s:[{,-]/.test(line[i - 1])) q = c;
    } else if (c === '#' && (i === 0 || /\s/.test(line[i - 1]))) return line.slice(0, i).replace(/\s+$/, '');
  }
  return line.replace(/\s+$/, '');
}

const KEY = /^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^\s"'#\-?:[\]{},][^#]*?|-[^\s#][^#]*?|\?)\s*:(?:[ \t]+(.*))?$/;

class Reader {
  lines: Line[];
  i = 0;
  constructor(raw: string[]) {
    this.lines = raw.map((r, n) => {
      const text = stripComment(r);
      return { indent: text.trim() ? /^ */.exec(text)![0].length : -1, text: text.trim(), raw: r, n };
    });
  }
  document(): any {
    const first = this.next();
    if (!first) return null;
    const v = this.block(first.indent);
    if (this.next()) throw new Error(`YAML: unexpected text at line ${this.next()!.n + 1}: ${this.next()!.text}`);
    return v;
  }
  /** The next line with content (blank and comment lines skipped). */
  next(): Line | null {
    while (this.i < this.lines.length && this.lines[this.i].indent < 0) this.i++;
    return this.i < this.lines.length ? this.lines[this.i] : null;
  }
  block(indent: number): any {
    const l = this.next();
    if (!l || l.indent < indent) return null;
    if (l.text === '-' || l.text.startsWith('- ')) return this.seq(l.indent);
    if (KEY.test(l.text) && !/^[[{]/.test(l.text)) return this.map(l.indent);
    // A lone scalar or flow collection, possibly over several lines.
    this.i++;
    return this.inline(l.text, l.indent);
  }
  seq(indent: number): any[] {
    const out: any[] = [];
    for (let l = this.next(); l && l.indent === indent && (l.text === '-' || l.text.startsWith('- ')); l = this.next()) {
      const rest = l.text === '-' ? '' : l.text.slice(2).trimStart();
      if (!rest) {
        this.i++;
        const nx = this.next();
        out.push(nx && nx.indent > indent ? this.block(nx.indent) : null);
      } else if ((KEY.test(rest) && !/^[[{"']/.test(rest)) || /^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*')\s*:(\s|$)/.test(rest) || rest.startsWith('- ') || rest === '-') {
        // "- key: value" opens a map (or "- - x" a list) whose column is that of the text after the dash.
        const col = indent + (l.text.length - rest.length);
        this.lines[this.i] = { ...l, indent: col, text: rest };
        out.push(this.block(col));
      } else {
        this.i++;
        out.push(this.value(rest, indent));
      }
    }
    return out;
  }
  map(indent: number): Record<string, any> {
    const out: Record<string, any> = {};
    for (let l = this.next(); l && l.indent === indent; l = this.next()) {
      const m = KEY.exec(l.text);
      if (!m || /^[[{]/.test(l.text)) throw new Error(`YAML: expected "key: value" at line ${l.n + 1}: ${l.text}`);
      const key = String(scalar(m[1]));
      const rest = (m[2] ?? '').trim();
      this.i++;
      if (!rest) {
        const nx = this.next();
        if (nx && nx.indent > indent) out[key] = this.block(nx.indent);
        else if (nx && nx.indent === indent && (nx.text === '-' || nx.text.startsWith('- '))) out[key] = this.seq(indent);
        else out[key] = null;
      } else out[key] = this.value(rest, indent);
    }
    return out;
  }
  /** A value after "key:" or "- ": a block scalar, a flow collection or a scalar (plain ones may go on). */
  value(rest: string, indent: number): any {
    const bs = /^([|>])([+-]?)(\d?)([+-]?)$/.exec(rest);
    if (bs) return this.blockScalar(bs[1] as '|' | '>', bs[2] || bs[4], bs[3] ? Number(bs[3]) : 0, indent);
    return this.inline(rest, indent);
  }
  inline(text: string, indent: number): any {
    let t = text;
    if (/^[[{]/.test(t)) {
      while (!balanced(t) && this.i < this.lines.length) {
        const l = this.lines[this.i++];
        if (l.indent >= 0) t += ' ' + l.text;
      }
      return new Flow(t).read();
    }
    if (/^"/.test(t) && !/^"(?:[^"\\]|\\.)*"$/.test(t)) {
      // A double-quoted string over several lines.
      while (this.i < this.lines.length && !/^"(?:[^"\\]|\\.)*"$/.test(t)) {
        const raw = this.lines[this.i++].raw.trim();
        t += raw ? ' ' + raw : '\\n';
      }
    }
    if (!/^["']/.test(t)) {
      // A plain scalar continues on more-indented lines that are not keys or list items.
      for (let l = this.next(); l && l.indent > indent && !KEY.test(l.text) && !l.text.startsWith('- '); l = this.next()) {
        t += ' ' + l.text;
        this.i++;
      }
    }
    return scalar(t);
  }
  blockScalar(style: '|' | '>', chomp: string, explicit: number, indent: number): string {
    const body: string[] = [];
    let col = explicit ? indent + explicit : -1;
    while (this.i < this.lines.length) {
      const raw = this.lines[this.i].raw;
      if (!raw.trim()) {
        body.push('');
        this.i++;
        continue;
      }
      const ind = /^ */.exec(raw)![0].length;
      if (col < 0) col = ind;
      if (ind < col || ind <= indent) break;
      body.push(raw.slice(col));
      this.i++;
    }
    let trailing = 0;
    while (body.length && body[body.length - 1] === '') {
      body.pop();
      trailing++;
    }
    let text: string;
    if (style === '|') text = body.join('\n');
    else {
      text = '';
      for (let k = 0; k < body.length; k++) {
        const line = body[k];
        if (k === 0) text = line;
        else if (line === '') text += '\n';
        else if (body[k - 1] === '' || /^\s/.test(line) || /^\s/.test(body[k - 1])) text += (body[k - 1] === '' ? '' : '\n') + line;
        else text += ' ' + line;
      }
    }
    if (chomp === '-') return text;
    if (chomp === '+') return text + '\n'.repeat(trailing + 1);
    return body.length ? text + '\n' : '';
  }
}

function balanced(t: string): boolean {
  let depth = 0, q = '';
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (q) {
      if (q === '"' && c === '\\') i++;
      else if (c === q) q = '';
    } else if (c === '"' || c === "'") q = c;
    else if (c === '[' || c === '{') depth++;
    else if (c === ']' || c === '}') depth--;
  }
  return depth <= 0;
}

class Flow {
  p = 0;
  constructor(public s: string) {}
  ws() {
    while (this.p < this.s.length && /\s/.test(this.s[this.p])) this.p++;
  }
  read(): any {
    this.ws();
    const c = this.s[this.p];
    if (c === '[') {
      this.p++;
      const out: any[] = [];
      for (;;) {
        this.ws();
        if (this.s[this.p] === ']') {
          this.p++;
          return out;
        }
        out.push(this.item(','));
        this.ws();
        if (this.s[this.p] === ',') this.p++;
        else if (this.s[this.p] === ']') {
          this.p++;
          return out;
        } else throw new Error(`YAML: expected , or ] in ${this.s}`);
      }
    }
    if (c === '{') {
      this.p++;
      const out: Record<string, any> = {};
      for (;;) {
        this.ws();
        if (this.s[this.p] === '}') {
          this.p++;
          return out;
        }
        const key = String(this.atom(':,}'));
        this.ws();
        let v: any = null;
        if (this.s[this.p] === ':') {
          this.p++;
          v = this.item(',');
        }
        out[key] = v;
        this.ws();
        if (this.s[this.p] === ',') this.p++;
        else if (this.s[this.p] === '}') {
          this.p++;
          return out;
        } else throw new Error(`YAML: expected , or } in ${this.s}`);
      }
    }
    return this.atom(',]}');
  }
  item(_sep: string): any {
    this.ws();
    const c = this.s[this.p];
    if (c === '[' || c === '{') return this.read();
    return this.atom(',]}');
  }
  atom(stops: string): any {
    this.ws();
    const c = this.s[this.p];
    if (c === '"' || c === "'") {
      const start = this.p++;
      while (this.p < this.s.length) {
        if (c === '"' && this.s[this.p] === '\\') this.p += 2;
        else if (this.s[this.p] === c && c === "'" && this.s[this.p + 1] === "'") this.p += 2;
        else if (this.s[this.p] === c) break;
        else this.p++;
      }
      this.p++;
      return scalar(this.s.slice(start, this.p));
    }
    const start = this.p;
    while (this.p < this.s.length && !stops.includes(this.s[this.p]) && !(this.s[this.p] === ':' && stops.includes(':') && /\s|$/.test(this.s[this.p + 1] ?? ''))) {
      if (this.s[this.p] === ':' && /[\s,\]}]/.test(this.s[this.p + 1] ?? ' ')) break;
      this.p++;
    }
    return scalar(this.s.slice(start, this.p).trim());
  }
}

/** A scalar's value: null, booleans, numbers, quoted strings, else the text. */
function scalar(t: string): any {
  const s = t.trim();
  if (s === '' || s === '~' || /^(null|Null|NULL)$/.test(s)) return null;
  if (/^(true|True|TRUE)$/.test(s)) return true;
  if (/^(false|False|FALSE)$/.test(s)) return false;
  if (/^[-+]?\d+$/.test(s)) return Number(s);
  if (/^0x[0-9a-fA-F]+$/.test(s)) return parseInt(s.slice(2), 16);
  if (/^0o[0-7]+$/.test(s)) return parseInt(s.slice(2), 8);
  if (/^[-+]?(\d+\.\d*|\.\d+|\d+)([eE][-+]?\d+)?$/.test(s)) return Number(s);
  if (/^[-+]?\.(inf|Inf|INF)$/.test(s)) return s.startsWith('-') ? -Infinity : Infinity;
  if (/^\.(nan|NaN|NAN)$/.test(s)) return NaN;
  if (s.startsWith('"') && s.endsWith('"') && s.length >= 2) {
    return s.slice(1, -1).replace(/\\(u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|.)/g, (_, e: string) => {
      if (e[0] === 'u' || e[0] === 'x') return String.fromCharCode(parseInt(e.slice(1), 16));
      return ({ n: '\n', t: '\t', r: '\r', '0': '\0', b: '\b', '"': '"', '\\': '\\', '/': '/', ' ': ' ', e: '\x1b' } as Record<string, string>)[e] ?? e;
    });
  }
  if (s.startsWith("'") && s.endsWith("'") && s.length >= 2) return s.slice(1, -1).replace(/''/g, "'");
  return s;
}
