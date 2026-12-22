// Arduino C++ for the simulator, step 1: tokens and the preprocessor (#define with and without
// arguments, #if / #ifdef / #elif / #else / #endif with defined() and integer arithmetic, #undef;
// #include and #pragma are noted and skipped). Board macros (ARDUINO, ESP32, __AVR__…) are predefined.

export type TokKind = 'id' | 'num' | 'str' | 'chr' | 'op' | 'eof';

export interface Tok {
  k: TokKind;
  v: string;
  line: number;
  /** Numbers: value and whether it is a floating-point literal; its suffix (u, l, ul, f). */
  n?: number;
  float?: boolean;
  suffix?: string;
}

export class CppError extends Error {
  constructor(msg: string, public line: number) {
    super(`line ${line}: ${msg}`);
  }
}

const OPS = ['>>=', '<<=', '...', '->*', '::', '->', '++', '--', '<<', '>>', '<=', '>=', '==', '!=', '&&', '||', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '##', '#', '+', '-', '*', '/', '%', '<', '>', '=', '!', '~', '&', '|', '^', '?', ':', ';', ',', '.', '(', ')', '[', ']', '{', '}'];

function unescape(s: string, line: number): string {
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c !== '\\') {
      out += c;
      continue;
    }
    const d = s[++i];
    switch (d) {
      case 'n': out += '\n'; break;
      case 'r': out += '\r'; break;
      case 't': out += '\t'; break;
      case '0': {
        let oct = '0';
        while (/[0-7]/.test(s[i + 1] ?? '') && oct.length < 3) oct += s[++i];
        out += String.fromCharCode(parseInt(oct, 8));
        break;
      }
      case 'x': {
        let hex = '';
        while (/[0-9a-fA-F]/.test(s[i + 1] ?? '') && hex.length < 2) hex += s[++i];
        out += String.fromCharCode(parseInt(hex || '0', 16));
        break;
      }
      case 'a': out += '\x07'; break;
      case 'b': out += '\b'; break;
      case 'f': out += '\f'; break;
      case 'v': out += '\v'; break;
      case '\\': case '\'': case '"': case '?': out += d; break;
      default:
        if (d === undefined) throw new CppError('a backslash ends the text', line);
        out += d;
    }
  }
  return out;
}

/** Tokens of one (logical) line. */
function lexLine(src: string, line: number, out: Tok[]): void {
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === ' ' || c === '\t' || c === '\r' || c === '\f' || c === '\v') {
      i++;
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      let j = i + 1;
      while (j < src.length && /[A-Za-z0-9_]/.test(src[j])) j++;
      out.push({ k: 'id', v: src.slice(i, j), line });
      i = j;
      continue;
    }
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(src[i + 1] ?? ''))) {
      let j = i;
      let float = false;
      let n: number;
      if (c === '0' && /[xX]/.test(src[i + 1] ?? '')) {
        j = i + 2;
        while (/[0-9a-fA-F']/.test(src[j] ?? '')) j++;
        n = parseInt(src.slice(i + 2, j).replace(/'/g, ''), 16);
      } else if (c === '0' && /[bB]/.test(src[i + 1] ?? '')) {
        j = i + 2;
        while (/[01']/.test(src[j] ?? '')) j++;
        n = parseInt(src.slice(i + 2, j).replace(/'/g, ''), 2);
      } else {
        while (/[0-9']/.test(src[j] ?? '')) j++;
        if (src[j] === '.') {
          float = true;
          j++;
          while (/[0-9]/.test(src[j] ?? '')) j++;
        }
        if (/[eE]/.test(src[j] ?? '') && /[0-9+-]/.test(src[j + 1] ?? '')) {
          float = true;
          j += 2;
          while (/[0-9]/.test(src[j] ?? '')) j++;
        }
        const text = src.slice(i, j).replace(/'/g, '');
        n = float ? parseFloat(text) : text.length > 1 && text[0] === '0' ? parseInt(text, 8) : parseInt(text, 10);
      }
      let k = j;
      while (/[uUlLfF]/.test(src[k] ?? '')) k++;
      const suffix = src.slice(j, k).toLowerCase();
      if (suffix.includes('f') && !float && !/^0[xX]/.test(src.slice(i, j))) float = true;
      out.push({ k: 'num', v: src.slice(i, k), line, n, float, suffix });
      i = k;
      continue;
    }
    if (c === '"' || c === '\'') {
      let j = i + 1;
      while (j < src.length && src[j] !== c) j += src[j] === '\\' ? 2 : 1;
      if (j >= src.length) throw new CppError(c === '"' ? 'a text in quotes is not closed' : 'a character in quotes is not closed', line);
      const body = unescape(src.slice(i + 1, j), line);
      out.push(c === '"' ? { k: 'str', v: body, line } : { k: 'chr', v: body, line, n: body.charCodeAt(0) || 0 });
      i = j + 1;
      continue;
    }
    const op = OPS.find((o) => src.startsWith(o, i));
    if (!op) throw new CppError(`unexpected character “${c}”`, line);
    out.push({ k: 'op', v: op, line });
    i += op.length;
  }
}

/** Removes comments (keeping line numbers) and joins lines ending with a backslash. */
function stripComments(src: string): string[] {
  let out = '';
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === '"' || c === '\'') {
      let j = i + 1;
      while (j < src.length && src[j] !== c && src[j] !== '\n') j += src[j] === '\\' ? 2 : 1;
      out += src.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    if (c === '/' && src[i + 1] === '/') {
      while (i < src.length && src[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      const body = src.slice(i, end < 0 ? src.length : end + 2);
      out += body.replace(/[^\n]/g, ' ');
      i = end < 0 ? src.length : end + 2;
      continue;
    }
    out += c;
    i++;
  }
  // Line continuations: keep the line count by adding empty lines after the joined one.
  const lines = out.split('\n');
  const res: string[] = [];
  for (let k = 0; k < lines.length; k++) {
    let l = lines[k];
    let extra = 0;
    while (l.endsWith('\\') && k + 1 < lines.length) {
      l = l.slice(0, -1) + ' ' + lines[++k];
      extra++;
    }
    res.push(l);
    for (let e = 0; e < extra; e++) res.push('');
  }
  return res;
}

interface Macro {
  params?: string[];
  variadic?: boolean;
  body: Tok[];
}

export interface Preprocessed {
  tokens: Tok[];
  includes: string[];
}

/** Board macros for #if: the Arduino IDE defines these for each board. */
export function boardDefines(board: string): Record<string, string> {
  const d: Record<string, string> = { ARDUINO: '10819', HIGH: '1', LOW: '0' };
  if (['uno', 'nano', 'mega'].includes(board)) {
    d.__AVR__ = '1';
    d.ARDUINO_ARCH_AVR = '1';
    d[board === 'mega' ? 'ARDUINO_AVR_MEGA2560' : board === 'nano' ? 'ARDUINO_AVR_NANO' : 'ARDUINO_AVR_UNO'] = '1';
    if (board === 'mega') d.__AVR_ATmega2560__ = '1';
    else d.__AVR_ATmega328P__ = '1';
  }
  if (board === 'esp32') Object.assign(d, { ESP32: '1', ARDUINO_ARCH_ESP32: '1', ARDUINO_ESP32_DEV: '1' });
  if (board === 'esp8266') Object.assign(d, { ESP8266: '1', ARDUINO_ARCH_ESP8266: '1', ARDUINO_ESP8266_NODEMCU_ESP12E: '1' });
  if (board === 'pico') Object.assign(d, { ARDUINO_ARCH_RP2040: '1', ARDUINO_RASPBERRY_PI_PICO: '1' });
  return d;
}

export function preprocess(src: string, defines: Record<string, string> = {}): Preprocessed {
  const macros = new Map<string, Macro>();
  for (const [k, v] of Object.entries(defines)) {
    const body: Tok[] = [];
    lexLine(v, 0, body);
    macros.set(k, { body });
  }
  const includes: string[] = [];
  const lines = stripComments(src);
  // Conditional stack: each level is [active now, some branch taken already, parent active].
  const stack: [boolean, boolean, boolean][] = [];
  const active = () => stack.every((s) => s[0]);
  const out: Tok[] = [];
  for (let li = 0; li < lines.length; li++) {
    const line = li + 1;
    const text = lines[li];
    const m = /^\s*#\s*(\w*)\s*(.*)$/.exec(text);
    if (m) {
      const [, dir, rest] = m;
      switch (dir) {
        case 'if':
        case 'ifdef':
        case 'ifndef': {
          const parent = active();
          let cond = false;
          if (parent) {
            if (dir === 'ifdef') cond = macros.has(rest.trim().split(/\s+/)[0]);
            else if (dir === 'ifndef') cond = !macros.has(rest.trim().split(/\s+/)[0]);
            else cond = evalIf(rest, macros, line) !== 0;
          }
          stack.push([parent && cond, parent && cond, parent]);
          break;
        }
        case 'elif': {
          const top = stack[stack.length - 1];
          if (!top) throw new CppError('#elif without #if', line);
          if (top[2] && !top[1]) {
            const cond = evalIf(rest, macros, line) !== 0;
            top[0] = cond;
            top[1] = cond;
          } else top[0] = false;
          break;
        }
        case 'else': {
          const top = stack[stack.length - 1];
          if (!top) throw new CppError('#else without #if', line);
          top[0] = top[2] && !top[1];
          top[1] = true;
          break;
        }
        case 'endif':
          if (!stack.pop()) throw new CppError('#endif without #if', line);
          break;
        default:
          if (!active()) break;
          if (dir === 'define') {
            const dm = /^([A-Za-z_]\w*)(\(([^)]*)\))?\s*(.*)$/.exec(rest);
            if (!dm) throw new CppError('#define needs a name', line);
            const body: Tok[] = [];
            lexLine(dm[4] ?? '', line, body);
            const mac: Macro = { body };
            if (dm[2] !== undefined) {
              const ps = dm[3].split(',').map((x) => x.trim()).filter(Boolean);
              if (ps[ps.length - 1] === '...') {
                mac.variadic = true;
                ps.pop();
              }
              mac.params = ps;
            }
            macros.set(dm[1], mac);
          } else if (dir === 'undef') macros.delete(rest.trim());
          else if (dir === 'include') includes.push(rest.trim().replace(/^[<"]|[>"]$/g, ''));
          else if (dir === 'error') throw new CppError(`#error ${rest}`, line);
          // #pragma, #line, #warning: nothing to do.
      }
      continue;
    }
    if (!active()) continue;
    const toks: Tok[] = [];
    lexLine(text, line, toks);
    out.push(...toks);
  }
  if (stack.length) throw new CppError('an #if has no #endif', lines.length);
  return { tokens: expand(out, macros), includes };
}

/** Expands macros in a token list (function-like macros take their arguments from the list). */
function expand(toks: Tok[], macros: Map<string, Macro>, hide = new Set<string>(), depth = 0): Tok[] {
  if (depth > 40) return toks;
  const out: Tok[] = [];
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t.k === 'id' && t.v === '__LINE__') {
      out.push({ k: 'num', v: String(t.line), line: t.line, n: t.line, float: false, suffix: '' });
      continue;
    }
    const mac = t.k === 'id' && !hide.has(t.v) ? macros.get(t.v) : undefined;
    if (!mac) {
      out.push(t);
      continue;
    }
    if (!mac.params) {
      const body = mac.body.map((b) => ({ ...b, line: t.line }));
      out.push(...expand(body, macros, new Set([...hide, t.v]), depth + 1));
      continue;
    }
    if (toks[i + 1]?.v !== '(') {
      out.push(t);
      continue;
    }
    // Arguments: split on top-level commas up to the matching parenthesis.
    const args: Tok[][] = [[]];
    let level = 0, j = i + 2;
    for (; j < toks.length; j++) {
      const a = toks[j];
      if (a.v === '(' && a.k === 'op') level++;
      if (a.v === ')' && a.k === 'op') {
        if (level === 0) break;
        level--;
      }
      if (a.v === ',' && a.k === 'op' && level === 0 && !(mac.variadic && args.length > mac.params.length)) args.push([]);
      else args[args.length - 1].push(a);
    }
    if (j >= toks.length) throw new CppError(`${t.v}( is not closed`, t.line);
    const expandedArgs = args.map((a) => expand(a, macros, hide, depth + 1));
    const body: Tok[] = [];
    for (let k = 0; k < mac.body.length; k++) {
      const b = mac.body[k];
      if (b.v === '#' && b.k === 'op' && mac.body[k + 1]?.k === 'id') {
        const pi = mac.params.indexOf(mac.body[k + 1].v);
        if (pi >= 0) {
          body.push({ k: 'str', v: args[pi].map((x) => (x.k === 'str' ? JSON.stringify(x.v) : x.v)).join(' '), line: t.line });
          k++;
          continue;
        }
      }
      if (b.v === '##' && b.k === 'op') {
        // Token pasting: join the previous token with the next.
        const prev = body.pop();
        const nxt = mac.body[++k];
        const pi = nxt ? mac.params.indexOf(nxt.v) : -1;
        const right = pi >= 0 ? args[pi] : nxt ? [nxt] : [];
        const joined = (prev?.v ?? '') + (right[0]?.v ?? '');
        const fresh: Tok[] = [];
        lexLine(joined, t.line, fresh);
        body.push(...fresh, ...right.slice(1));
        continue;
      }
      if (b.k === 'id') {
        const pi = mac.params.indexOf(b.v);
        if (pi >= 0) {
          body.push(...expandedArgs[pi]);
          continue;
        }
        if (b.v === '__VA_ARGS__' && mac.variadic) {
          const rest = expandedArgs.slice(mac.params.length);
          rest.forEach((r, ri) => {
            if (ri) body.push({ k: 'op', v: ',', line: t.line });
            body.push(...r);
          });
          continue;
        }
      }
      body.push({ ...b, line: t.line });
    }
    out.push(...expand(body, macros, new Set([...hide, t.v]), depth + 1));
    i = j;
  }
  return out;
}

/** Evaluates an #if expression: integers, defined(X), and the usual operators. */
function evalIf(text: string, macros: Map<string, Macro>, line: number): number {
  const raw: Tok[] = [];
  lexLine(text, line, raw);
  // defined X / defined(X) before expansion.
  const pre: Tok[] = [];
  for (let i = 0; i < raw.length; i++) {
    const t = raw[i];
    if (t.k === 'id' && t.v === 'defined') {
      let name = raw[i + 1];
      let skip = 1;
      if (name?.v === '(') {
        name = raw[i + 2];
        skip = 3;
      }
      pre.push({ k: 'num', v: '', line, n: macros.has(name?.v ?? '') ? 1 : 0 });
      i += skip;
      continue;
    }
    pre.push(t);
  }
  const toks = expand(pre, macros).map((t) => (t.k === 'id' ? { ...t, k: 'num' as TokKind, n: t.v === 'true' ? 1 : 0 } : t));
  let p = 0;
  const peek = () => toks[p];
  const binary: [string[], (a: number, b: number) => number][] = [];
  void binary;
  const prec: Record<string, number> = { '||': 1, '&&': 2, '|': 3, '^': 4, '&': 5, '==': 6, '!=': 6, '<': 7, '>': 7, '<=': 7, '>=': 7, '<<': 8, '>>': 8, '+': 9, '-': 9, '*': 10, '/': 10, '%': 10 };
  const unary = (): number => {
    const t = toks[p++];
    if (!t) throw new CppError('#if is incomplete', line);
    if (t.k === 'num' || t.k === 'chr') return t.n ?? 0;
    if (t.v === '(') {
      const v = expr(0);
      if (toks[p++]?.v !== ')') throw new CppError('#if: missing )', line);
      return v;
    }
    if (t.v === '!') return unary() ? 0 : 1;
    if (t.v === '-') return -unary();
    if (t.v === '+') return unary();
    if (t.v === '~') return ~unary();
    throw new CppError(`#if: unexpected “${t.v}”`, line);
  };
  const expr = (min: number): number => {
    let a = unary();
    for (;;) {
      const t = peek();
      if (t?.v === '?' && min <= 0) {
        p++;
        const x = expr(0);
        if (toks[p++]?.v !== ':') throw new CppError('#if: missing :', line);
        const y = expr(0);
        a = a ? x : y;
        continue;
      }
      const pr = t && t.k === 'op' ? prec[t.v] : undefined;
      if (pr === undefined || pr < min) return a;
      p++;
      const b = expr(pr + 1);
      switch (t!.v) {
        case '||': a = a || b ? 1 : 0; break;
        case '&&': a = a && b ? 1 : 0; break;
        case '|': a |= b; break;
        case '^': a ^= b; break;
        case '&': a &= b; break;
        case '==': a = a === b ? 1 : 0; break;
        case '!=': a = a !== b ? 1 : 0; break;
        case '<': a = a < b ? 1 : 0; break;
        case '>': a = a > b ? 1 : 0; break;
        case '<=': a = a <= b ? 1 : 0; break;
        case '>=': a = a >= b ? 1 : 0; break;
        case '<<': a <<= b; break;
        case '>>': a >>= b; break;
        case '+': a += b; break;
        case '-': a -= b; break;
        case '*': a *= b; break;
        case '/': a = b ? Math.trunc(a / b) : 0; break;
        case '%': a = b ? a % b : 0; break;
      }
    }
  };
  if (!toks.length) return 0;
  return expr(0);
}
