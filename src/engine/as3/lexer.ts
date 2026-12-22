// ActionScript 3 tokens: identifiers and keywords, numbers, strings, regular expressions (where an
// expression can start), punctuation, and where each token is (line and column) for error messages.

export type TokKind = 'name' | 'num' | 'str' | 'regex' | 'punct' | 'eof';

export interface Token {
  kind: TokKind;
  /** Identifier or punctuation text; for strings the decoded value; for numbers the source text. */
  value: string;
  num?: number;
  /** Regular expressions: pattern and flags. */
  flags?: string;
  line: number;
  col: number;
  pos: number;
  end: number;
  /** A line break comes before this token (semicolons may be left out there). */
  nl: boolean;
}

export class SyntaxErr extends Error {
  constructor(message: string, public line: number, public col: number, public code = 1084) {
    super(message);
  }
}

/** Words that are always keywords (never identifiers). */
export const RESERVED = new Set([
  'as', 'break', 'case', 'catch', 'class', 'const', 'continue', 'default', 'delete', 'do', 'else', 'extends', 'false', 'finally', 'for',
  'function', 'if', 'implements', 'import', 'in', 'instanceof', 'interface', 'internal', 'is', 'new', 'null', 'package', 'private',
  'protected', 'public', 'return', 'super', 'switch', 'this', 'throw', 'true', 'try', 'typeof', 'use', 'var', 'void', 'while', 'with',
]);

const PUNCT = [
  '>>>=', '...', '===', '!==', '>>>', '<<=', '>>=', '&&=', '||=', '::', '.<', '..', '&&', '||', '==', '!=', '<=', '>=', '++', '--', '+=', '-=', '*=', '/=',
  '%=', '&=', '|=', '^=', '<<', '>>', '{', '}', '(', ')', '[', ']', ';', ',', '<', '>', '+', '-', '*', '/', '%', '&', '|', '^', '!', '~', '?', ':', '=', '.', '@',
];

const isIdStart = (c: string) => /[A-Za-z_$]/.test(c) || (c > '\x7f' && /\p{L}/u.test(c));
const isIdPart = (c: string) => /[A-Za-z0-9_$]/.test(c) || (c > '\x7f' && /[\p{L}\p{N}\p{Mn}\p{Mc}\p{Pc}]/u.test(c));

export class Lexer {
  private pos = 0;
  private line = 1;
  private col = 1;
  private nl = false;
  /** The token before (decides whether a slash starts a regular expression). */
  private prev: Token | null = null;

  constructor(private src: string) {}

  private peekc(o = 0): string {
    return this.src[this.pos + o] ?? '';
  }

  private adv(n = 1) {
    for (let i = 0; i < n; i++) {
      const c = this.src[this.pos++];
      if (c === '\n') {
        this.line++;
        this.col = 1;
        this.nl = true;
      } else if (c === '\r') {
        if (this.src[this.pos] !== '\n') {
          this.line++;
          this.col = 1;
        }
        this.nl = true;
      } else if (c === '\u2028' || c === '\u2029') {
        this.line++;
        this.col = 1;
        this.nl = true;
      } else this.col++;
    }
  }

  private err(msg: string, code = 1084): never {
    throw new SyntaxErr(msg, this.line, this.col, code);
  }

  private skipSpace() {
    for (;;) {
      const c = this.peekc();
      if (c === '') return;
      if (c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\v' || c === '\f' || c === '\u00a0' || c === '\ufeff' || c === '\u2028' || c === '\u2029') {
        this.adv();
        continue;
      }
      if (c === '/' && this.peekc(1) === '/') {
        while (this.pos < this.src.length && this.peekc() !== '\n' && this.peekc() !== '\r') this.adv();
        continue;
      }
      if (c === '/' && this.peekc(1) === '*') {
        const line = this.line, col = this.col;
        this.adv(2);
        while (this.pos < this.src.length && !(this.peekc() === '*' && this.peekc(1) === '/')) this.adv();
        if (this.pos >= this.src.length) throw new SyntaxErr('A comment (/* … */) is not closed.', line, col);
        this.adv(2);
        continue;
      }
      return;
    }
  }

  /** A slash here would start a regular expression (not a division). */
  private regexAllowed(): boolean {
    const p = this.prev;
    if (!p) return true;
    if (p.kind === 'num' || p.kind === 'str' || p.kind === 'regex') return false;
    if (p.kind === 'name') return RESERVED.has(p.value) && !['this', 'super', 'true', 'false', 'null'].includes(p.value);
    return !(p.value === ')' || p.value === ']' || p.value === '}' || p.value === '++' || p.value === '--');
  }

  next(): Token {
    this.nl = false;
    this.skipSpace();
    const nl = this.nl;
    const line = this.line, col = this.col, pos = this.pos;
    const tok = (kind: TokKind, value: string, extra: Partial<Token> = {}): Token => {
      const t: Token = { kind, value, line, col, pos, end: this.pos, nl, ...extra };
      this.prev = t;
      return t;
    };
    if (this.pos >= this.src.length) return tok('eof', '');
    const c = this.peekc();
    if (isIdStart(c) || (c === '\\' && this.peekc(1) === 'u')) {
      let s = '';
      while (this.pos < this.src.length) {
        const d = this.peekc();
        if (isIdPart(d)) {
          s += d;
          this.adv();
        } else if (d === '\\' && this.peekc(1) === 'u') {
          const hex = this.src.slice(this.pos + 2, this.pos + 6);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) this.err('Bad \\u escape in a name.');
          s += String.fromCharCode(parseInt(hex, 16));
          this.adv(6);
        } else break;
      }
      return tok('name', s);
    }
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(this.peekc(1)))) return this.number(tok);
    if (c === '"' || c === "'") return this.string(tok);
    if (c === '/' && this.regexAllowed()) return this.regex(tok);
    for (const p of PUNCT) {
      if (this.src.startsWith(p, this.pos)) {
        // ".<" only before a type (Vector.<int>); "a.<b" never happens otherwise.
        this.adv(p.length);
        return tok('punct', p);
      }
    }
    if (c === '#') this.err('“#” is not ActionScript (did you mean an include or a comment?).');
    this.err(`Unexpected character “${c}”.`);
  }

  private number(tok: (k: TokKind, v: string, e?: Partial<Token>) => Token): Token {
    const start = this.pos;
    let value: number;
    if (this.peekc() === '0' && (this.peekc(1) === 'x' || this.peekc(1) === 'X')) {
      this.adv(2);
      while (/[0-9a-fA-F]/.test(this.peekc())) this.adv();
      const t = this.src.slice(start + 2, this.pos);
      if (!t) this.err('A hexadecimal number needs digits after 0x.');
      value = parseInt(t, 16);
    } else {
      while (/[0-9]/.test(this.peekc())) this.adv();
      if (this.peekc() === '.' && this.peekc(1) !== '.') {
        this.adv();
        while (/[0-9]/.test(this.peekc())) this.adv();
      }
      if (this.peekc() === 'e' || this.peekc() === 'E') {
        const save = { pos: this.pos, col: this.col };
        this.adv();
        if (this.peekc() === '+' || this.peekc() === '-') this.adv();
        if (!/[0-9]/.test(this.peekc())) {
          this.pos = save.pos;
          this.col = save.col;
        } else while (/[0-9]/.test(this.peekc())) this.adv();
      }
      value = Number(this.src.slice(start, this.pos));
    }
    if (isIdStart(this.peekc())) this.err('A number runs straight into a name.');
    return tok('num', this.src.slice(start, this.pos), { num: value });
  }

  private string(tok: (k: TokKind, v: string, e?: Partial<Token>) => Token): Token {
    const q = this.peekc();
    const line = this.line, col = this.col;
    this.adv();
    let s = '';
    for (;;) {
      if (this.pos >= this.src.length) throw new SyntaxErr('A string is not closed (a quote is missing).', line, col, 1095);
      const c = this.peekc();
      if (c === q) {
        this.adv();
        break;
      }
      if (c === '\n' || c === '\r') throw new SyntaxErr('A string is not closed before the end of the line.', line, col, 1095);
      if (c === '\\') {
        this.adv();
        const e = this.peekc();
        this.adv();
        switch (e) {
          case 'n': s += '\n'; break;
          case 't': s += '\t'; break;
          case 'r': s += '\r'; break;
          case 'b': s += '\b'; break;
          case 'f': s += '\f'; break;
          case 'v': s += '\v'; break;
          case '0': s += '\0'; break;
          case 'u': {
            const hex = this.src.slice(this.pos, this.pos + 4);
            if (!/^[0-9a-fA-F]{4}$/.test(hex)) this.err('Bad \\u escape: it needs four hexadecimal digits.');
            s += String.fromCharCode(parseInt(hex, 16));
            this.adv(4);
            break;
          }
          case 'x': {
            const hex = this.src.slice(this.pos, this.pos + 2);
            if (!/^[0-9a-fA-F]{2}$/.test(hex)) this.err('Bad \\x escape: it needs two hexadecimal digits.');
            s += String.fromCharCode(parseInt(hex, 16));
            this.adv(2);
            break;
          }
          case '\r':
            if (this.peekc() === '\n') this.adv();
            break;
          case '\n':
            break;
          default:
            s += e;
        }
        continue;
      }
      s += c;
      this.adv();
    }
    return tok('str', s);
  }

  private regex(tok: (k: TokKind, v: string, e?: Partial<Token>) => Token): Token {
    const line = this.line, col = this.col;
    this.adv();
    let body = '';
    let cls = false;
    // Only patterns with the x flag may go over several lines (checked once the flags are read).
    let multiline = false;
    for (;;) {
      if (this.pos >= this.src.length) throw new SyntaxErr('A regular expression is not closed.', line, col);
      const c = this.peekc();
      if (c === '\n' || c === '\r') multiline = true;
      if (c === '\\') {
        body += c + this.peekc(1);
        this.adv(2);
        continue;
      }
      if (c === '[') cls = true;
      else if (c === ']') cls = false;
      else if (c === '/' && !cls) {
        this.adv();
        break;
      }
      body += c;
      this.adv();
    }
    let flags = '';
    while (/[a-zA-Z]/.test(this.peekc())) {
      flags += this.peekc();
      this.adv();
    }
    for (const f of flags) if (!'gimsx'.includes(f)) throw new SyntaxErr(`Unknown regular expression flag “${f}”.`, line, col);
    if (multiline && !flags.includes('x')) throw new SyntaxErr('A regular expression is not closed before the end of the line.', line, col);
    return tok('regex', body, { flags });
  }

  /** Every token up to the end (for tests and quick checks). */
  all(): Token[] {
    const out: Token[] = [];
    for (;;) {
      const t = this.next();
      out.push(t);
      if (t.kind === 'eof') return out;
    }
  }
}
