// 'simulatorium/shell.js' for simulation packs driven by typed commands (practice Git, Docker, Kubernetes …).

/** words('git commit -m "a b"') → ['git', 'commit', '-m', 'a b']: quotes and backslashes as a shell reads them. */
export function words(line: string): string[] {
  const out: string[] = [];
  let cur = '', inWord = false, quote: '' | '"' | "'" = '';
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote === "'") {
      if (c === "'") quote = '';
      else cur += c;
      continue;
    }
    if (quote === '"') {
      if (c === '"') quote = '';
      else if (c === '\\' && i + 1 < line.length && '"\\$`'.includes(line[i + 1])) cur += line[++i];
      else cur += c;
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      inWord = true;
    } else if (c === '\\' && i + 1 < line.length) {
      cur += line[++i];
      inWord = true;
    } else if (/\s/.test(c)) {
      if (inWord) out.push(cur);
      cur = '';
      inWord = false;
    } else {
      cur += c;
      inWord = true;
    }
  }
  if (quote) throw new Error(`unclosed ${quote === '"' ? 'double' : 'single'} quote`);
  if (inWord) out.push(cur);
  return out;
}

/**
 * Sorts words into options and positional arguments; names are given without dashes:
 * options(['-d', '-p', '8080:80', '--name=web', 'nginx'], { flags: ['d', 'rm'], values: ['p', 'name'], many: ['p'] })
 * → { d: true, p: ['8080:80'], name: 'web', _: ['nginx'] }. Throws on an unknown option.
 */
export function options(args: string[], spec: { flags?: string[]; values?: string[]; many?: string[] }, opts: { stopAtPositional?: boolean } = {}): Record<string, any> & { _: string[] } {
  const flags = new Set(spec.flags ?? []), values = new Set(spec.values ?? []), many = new Set(spec.many ?? []);
  const out: Record<string, any> & { _: string[] } = { _: [] };
  const put = (name: string, v: string) => {
    if (many.has(name)) (out[name] ??= []).push(v);
    else out[name] = v;
  };
  let rest = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (rest || a === '-' || !a.startsWith('-')) {
      out._.push(a);
      if (opts.stopAtPositional) rest = true;
      continue;
    }
    if (a === '--') {
      rest = true;
      continue;
    }
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      const name = eq > 0 ? a.slice(2, eq) : a.slice(2);
      if (flags.has(name)) {
        if (eq > 0) throw new Error(`option --${name} takes no value`);
        out[name] = true;
      } else if (values.has(name)) {
        if (eq > 0) put(name, a.slice(eq + 1));
        else if (i + 1 < args.length) put(name, args[++i]);
        else throw new Error(`option --${name} needs a value`);
      } else throw new Error(`unknown option: --${name}`);
      continue;
    }
    // Short options, possibly grouped (-it) or with the value attached (-p8080, -n=3).
    const body = a.slice(1);
    for (let k = 0; k < body.length; k++) {
      const name = body[k];
      if (flags.has(name)) out[name] = true;
      else if (values.has(name)) {
        const attached = body.slice(k + 1).replace(/^=/, '');
        if (attached) put(name, attached);
        else if (i + 1 < args.length) put(name, args[++i]);
        else throw new Error(`option -${name} needs a value`);
        break;
      } else if (k === 0 && (flags.has(body) || values.has(body))) {
        // a long name written with one dash (-name web)
        if (flags.has(body)) out[body] = true;
        else if (i + 1 < args.length) put(body, args[++i]);
        else throw new Error(`option -${body} needs a value`);
        break;
      } else throw new Error(`unknown option: -${name}`);
    }
  }
  return out;
}

/** Rows of cells as aligned lines of text. */
export function table(rows: unknown[][], gap = 3): string[] {
  const cells = rows.map((r) => r.map((c) => (c === null || c === undefined ? '' : String(c))));
  const widths: number[] = [];
  for (const r of cells) r.forEach((c, i) => (widths[i] = Math.max(widths[i] ?? 0, [...c].length)));
  return cells.map((r) => r.map((c, i) => (i === r.length - 1 ? c : c + ' '.repeat(widths[i] - [...c].length + gap))).join('').replace(/\s+$/, ''));
}

/** sed('s/old/new/g', text): any delimiter, flags g and i, & and \1 … \9 in the replacement; line by line. */
export function sed(expr: string, text: string): string {
  if (expr[0] !== 's' || expr.length < 4) throw new Error(`sed: only s/…/…/ is supported`);
  const d = expr[1];
  const parts: string[] = [];
  let cur = '';
  for (let i = 2; i < expr.length; i++) {
    if (expr[i] === '\\' && expr[i + 1] === d) {
      cur += d;
      i++;
    } else if (expr[i] === d) {
      parts.push(cur);
      cur = '';
    } else cur += expr[i];
  }
  parts.push(cur);
  if (parts.length < 3) throw new Error(`sed: unterminated s command`);
  const [pattern, replacement, flags] = parts;
  const re = new RegExp(pattern.replace(/\\([(){}+?|])/g, '$1'), (flags.includes('g') ? 'g' : '') + (flags.includes('i') ? 'i' : ''));
  const rep = replacement.replace(/\$/g, '$$$$').replace(/\\(\d)/g, '$$$1').replace(/(^|[^\\])&/g, '$1$$&').replace(/\\&/g, '&').replace(/\\n/g, '\n');
  return text.split('\n').map((line) => line.replace(re, rep)).join('\n');
}

/** A short repeatable hexadecimal name for a text, as Git and Docker show them. */
export function hash7(text: string, length = 7): string {
  let out = '';
  for (let round = 0; out.length < length; round++) {
    let h = (0x811c9dc5 ^ Math.imul(round + 1, 0x9e3779b1)) >>> 0;
    for (let i = 0; i < text.length; i++) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    h = (h ^ (h >>> 15)) >>> 0;
    h = Math.imul(h, 0x2c1b3c6d) >>> 0;
    h = (h ^ (h >>> 12)) >>> 0;
    out += h.toString(16).padStart(8, '0');
  }
  return out.slice(0, length);
}

/** How long ago, in the words Docker uses: ago(90) → 'About a minute ago'. */
export function ago(seconds: number): string {
  const s = Math.max(0, seconds);
  const said = (() => {
    if (s < 1) return 'Less than a second';
    if (s < 60) return Math.floor(s) === 1 ? '1 second' : `${Math.floor(s)} seconds`;
    const m = Math.floor(s / 60);
    if (m === 1) return 'About a minute';
    if (m < 60) return `${m} minutes`;
    const h = Math.floor(s / 3600 + 0.5);
    if (h === 1) return 'About an hour';
    if (h < 48) return `${h} hours`;
    if (h < 24 * 14) return `${Math.floor(h / 24)} days`;
    if (h < 24 * 60) return `${Math.floor(h / 24 / 7)} weeks`;
    if (h < 24 * 730) return `${Math.floor(h / 24 / 30)} months`;
    return `${Math.floor(h / 24 / 365)} years`;
  })();
  return `${said} ago`;
}
