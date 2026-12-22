// Expressions for dimensions and parameters: numbers with units (mm, cm, m, in, ft, deg, rad), + − × ÷ ^, brackets,
// functions and parameter names. Values keep their kind (length to a power, angle) so that "wall + 2" adds 2 of the
// document's unit to a length, and "2 * wall" stays a length.

import { MM_PER, type MechParam, type MechUnit } from '../shared/mech';

export interface Qty { v: number; len: number; ang: boolean }

const LEN_UNITS: Record<string, number> = { mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8, '"': 25.4 };
const ANG_UNITS: Record<string, number> = { deg: 1, '°': 1, rad: 180 / Math.PI };

export class ExprError extends Error {}

type Tok = { t: 'num'; v: number } | { t: 'id'; v: string } | { t: 'op'; v: string };

function lex(s: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (/\s/.test(c)) { i++; continue; }
    const num = /^(\d+\.?\d*|\.\d+)(e[+-]?\d+)?/i.exec(s.slice(i));
    if (num) { out.push({ t: 'num', v: parseFloat(num[0]) }); i += num[0].length; continue; }
    const id = /^[A-Za-z_\u00C0-\uFFFF][A-Za-z0-9_\u00C0-\uFFFF]*/.exec(s.slice(i));
    if (id && id[0] !== '°') { out.push({ t: 'id', v: id[0] }); i += id[0].length; continue; }
    if ('+-*/^(),°"×÷'.includes(c)) { out.push({ t: 'op', v: c === '×' ? '*' : c === '÷' ? '/' : c }); i++; continue; }
    throw new ExprError(`Unexpected “${c}”`);
  }
  return out;
}

const plain = (v: number): Qty => ({ v, len: 0, ang: false });

/** Evaluates one expression. `vars` holds the parameters' values; `unit` is what bare numbers added to lengths are. */
export function evaluate(src: string, vars: Record<string, Qty>, unit: MechUnit): Qty {
  const toks = lex(String(src));
  let i = 0;
  const peek = () => toks[i];
  const isOp = (v: string) => peek()?.t === 'op' && peek()!.v === v;
  const promote = (a: Qty, b: Qty): [Qty, Qty] => {
    // A bare number next to a length or an angle takes its kind.
    if (a.len === b.len && a.ang === b.ang) return [a, b];
    const bare = (q: Qty) => q.len === 0 && !q.ang;
    if (bare(a)) return [b.ang ? { v: a.v, len: 0, ang: true } : { v: a.v * MM_PER[unit] ** b.len, len: b.len, ang: false }, b];
    if (bare(b)) return [a, a.ang ? { v: b.v, len: 0, ang: true } : { v: b.v * MM_PER[unit] ** a.len, len: a.len, ang: false }];
    throw new ExprError('A length and an angle (or other kinds) cannot be added');
  };
  const unitAfter = (q: Qty): Qty => {
    const t = peek();
    if (t?.t === 'id' && t.v in LEN_UNITS) { i++; return { v: q.v * LEN_UNITS[t.v], len: q.len + 1, ang: q.ang }; }
    if (t?.t === 'id' && t.v in ANG_UNITS) { i++; return { v: q.v * ANG_UNITS[t.v], len: q.len, ang: true }; }
    if (t?.t === 'op' && (t.v === '°' || t.v === '"')) { i++; return t.v === '°' ? { v: q.v, len: q.len, ang: true } : { v: q.v * 25.4, len: q.len + 1, ang: q.ang }; }
    return q;
  };
  const fn = (name: string, args: Qty[]): Qty => {
    const a = args[0] ?? plain(NaN);
    const deg = (q: Qty) => (q.v * Math.PI) / 180;
    switch (name) {
      case 'sin': return plain(Math.sin(deg(a)));
      case 'cos': return plain(Math.cos(deg(a)));
      case 'tan': return plain(Math.tan(deg(a)));
      case 'asin': return { v: (Math.asin(a.v) * 180) / Math.PI, len: 0, ang: true };
      case 'acos': return { v: (Math.acos(a.v) * 180) / Math.PI, len: 0, ang: true };
      case 'atan': return { v: (Math.atan(a.v) * 180) / Math.PI, len: 0, ang: true };
      case 'atan2': return { v: (Math.atan2(a.v, (args[1] ?? plain(1)).v) * 180) / Math.PI, len: 0, ang: true };
      case 'sqrt': return { v: Math.sqrt(a.v), len: a.len / 2, ang: a.ang };
      case 'abs': return { ...a, v: Math.abs(a.v) };
      case 'round': return { ...a, v: Math.round(a.v) };
      case 'floor': return { ...a, v: Math.floor(a.v) };
      case 'ceil': return { ...a, v: Math.ceil(a.v) };
      case 'min': case 'max': {
        let r = a;
        for (const b of args.slice(1)) {
          const [x, y] = promote(r, b);
          r = (name === 'min' ? x.v <= y.v : x.v >= y.v) ? x : y;
        }
        return r;
      }
    }
    throw new ExprError(`Unknown function ${name}`);
  };
  const primary = (): Qty => {
    const t = toks[i++];
    if (!t) throw new ExprError('The expression ends too soon');
    if (t.t === 'num') return unitAfter(plain(t.v));
    if (t.t === 'op' && t.v === '(') {
      const q = expr();
      if (!isOp(')')) throw new ExprError('A “)” is missing');
      i++;
      return unitAfter(q);
    }
    if (t.t === 'id') {
      if (isOp('(')) {
        i++;
        const args: Qty[] = [];
        if (!isOp(')')) {
          args.push(expr());
          while (isOp(',')) { i++; args.push(expr()); }
        }
        if (!isOp(')')) throw new ExprError('A “)” is missing');
        i++;
        return fn(t.v, args);
      }
      if (t.v === 'pi' || t.v === 'PI') return plain(Math.PI);
      if (t.v in vars) return { ...vars[t.v] };
      throw new ExprError(`No parameter called ${t.v}`);
    }
    throw new ExprError(`Unexpected “${t.v}”`);
  };
  const unary = (): Qty => {
    if (isOp('-')) { i++; const q = unary(); return { ...q, v: -q.v }; }
    if (isOp('+')) { i++; return unary(); }
    return primary();
  };
  const power = (): Qty => {
    const b = unary();
    if (isOp('^')) {
      i++;
      const e = power();
      if (e.len !== 0 || e.ang) throw new ExprError('A power must be a plain number');
      return { v: b.v ** e.v, len: b.len * e.v, ang: b.ang };
    }
    return b;
  };
  const term = (): Qty => {
    let a = power();
    while (isOp('*') || isOp('/')) {
      const op = toks[i++].v;
      const b = power();
      a = op === '*' ? { v: a.v * b.v, len: a.len + b.len, ang: a.ang || b.ang } : { v: a.v / b.v, len: a.len - b.len, ang: a.ang && !b.ang };
    }
    return a;
  };
  const expr = (): Qty => {
    let a = term();
    while (isOp('+') || isOp('-')) {
      const op = toks[i++].v;
      const [x, y] = promote(a, term());
      a = { v: op === '+' ? x.v + y.v : x.v - y.v, len: x.len, ang: x.ang };
    }
    return a;
  };
  const q = expr();
  if (i < toks.length) throw new ExprError(`Unexpected “${(toks[i] as Tok).v}”`);
  if (!Number.isFinite(q.v)) throw new ExprError('Not a number');
  return q;
}

/** A length in mm (bare numbers are in the document's unit). */
export function length(src: string | number, vars: Record<string, Qty>, unit: MechUnit): number {
  if (typeof src === 'number') return src;
  const q = evaluate(src, vars, unit);
  if (q.ang) throw new ExprError('A length was expected, not an angle');
  return q.len === 0 ? q.v * MM_PER[unit] : q.v;
}

/** An angle in degrees (bare numbers are degrees). */
export function angle(src: string | number, vars: Record<string, Qty>, unit: MechUnit): number {
  if (typeof src === 'number') return src;
  const q = evaluate(src, vars, unit);
  if (q.len !== 0) throw new ExprError('An angle was expected, not a length');
  return q.v;
}

/** A whole number (counts). */
export function count(src: string | number, vars: Record<string, Qty>, unit: MechUnit): number {
  const v = typeof src === 'number' ? src : evaluate(src, vars, unit).v;
  return Math.max(1, Math.round(v));
}

/** The parameters' values, each worked out after the ones it uses; errors by name (unknown names, loops). */
export function paramValues(params: MechParam[], unit: MechUnit): { vars: Record<string, Qty>; errors: Record<string, string> } {
  const vars: Record<string, Qty> = {};
  const errors: Record<string, string> = {};
  const byName = new Map(params.map((p) => [p.name, p]));
  const state = new Map<string, 'busy' | 'done'>();
  const visit = (name: string) => {
    if (state.get(name) === 'done') return;
    if (state.get(name) === 'busy') throw new ExprError(`${name} depends on itself`);
    const p = byName.get(name)!;
    state.set(name, 'busy');
    for (const t of lex(p.expr)) if (t.t === 'id' && byName.has(t.v) && t.v !== name) {
      try { visit(t.v); } catch (e) { state.set(name, 'done'); throw e; }
    }
    try {
      // A bare number stays bare: where it is used decides (a length in the document's unit, a count, degrees).
      vars[name] = evaluate(p.expr, vars, unit);
    } catch (e) {
      errors[name] = (e as Error).message;
    }
    state.set(name, 'done');
  };
  for (const p of params) {
    try { visit(p.name); } catch (e) { errors[p.name] = (e as Error).message; }
  }
  return { vars, errors };
}

/** A value for display in the document's unit. */
export function fmtLength(mm: number, unit: MechUnit, digits = 2): string {
  const v = mm / MM_PER[unit];
  return `${+v.toFixed(digits)} ${unit}`;
}
