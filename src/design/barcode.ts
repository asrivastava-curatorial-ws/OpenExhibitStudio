// Barcodes for labels and tickets, as path data filling w × h: QR codes (any error correction), Code 128 (set B,
// with set C for runs of digits) and EAN-13 (with its check digit).

import qrgen from 'qrcode-generator';

const f = (n: number) => +n.toFixed(3);

export function qrModules(text: string, ecc: 'L' | 'M' | 'Q' | 'H' = 'M'): boolean[][] {
  const utf8 = Array.from(new TextEncoder().encode(text), (b) => String.fromCharCode(b)).join('');
  const qr = qrgen(0, ecc);
  qr.addData(utf8, 'Byte');
  qr.make();
  const n = qr.getModuleCount();
  return Array.from({ length: n }, (_, r) => Array.from({ length: n }, (_, c) => qr.isDark(r, c)));
}

/** QR modules as squares (runs along each row merged), with a quiet zone of 4 modules inside w × h. */
export function qrD(text: string, w: number, h: number, ecc: 'L' | 'M' | 'Q' | 'H' = 'M'): string {
  const m = qrModules(text || ' ', ecc);
  const n = m.length + 8;
  const s = Math.min(w, h) / n;
  const ox = (w - s * n) / 2 + 4 * s, oy = (h - s * n) / 2 + 4 * s;
  let d = '';
  m.forEach((row, r) => {
    for (let c = 0; c < row.length; c++) {
      if (!row[c]) continue;
      let e = c;
      while (e + 1 < row.length && row[e + 1]) e++;
      d += `M${f(ox + c * s)} ${f(oy + r * s)}h${f((e - c + 1) * s)}v${f(s)}h${f(-(e - c + 1) * s)}Z`;
      c = e;
    }
  });
  return d;
}

// Code 128: the 107 bar patterns (widths of bar, space, bar, space, bar, space).
const C128 = [
  '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213', '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132',
  '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211', '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
  '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331', '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111',
  '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214', '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
  '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141', '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141',
  '114131', '311141', '411131', '211412', '211214', '211232', '2331112',
];

/** Code 128 symbol values for a text: set B, switching to set C for four or more digits in a row. */
export function code128Values(text: string): number[] {
  const vals: number[] = [];
  let set: 'B' | 'C' | null = null;
  let i = 0;
  const digitsAt = (k: number) => {
    let n = 0;
    while (k + n < text.length && /\d/.test(text[k + n])) n++;
    return n;
  };
  while (i < text.length) {
    const run = digitsAt(i);
    if (run >= 4 || (set === 'C' && run >= 2)) {
      if (set !== 'C') vals.push(set === null ? 105 : 99);
      set = 'C';
      const pairs = Math.floor(run / 2);
      for (let k = 0; k < pairs; k++) vals.push(Number(text.slice(i + 2 * k, i + 2 * k + 2)));
      i += pairs * 2;
      continue;
    }
    if (set !== 'B') vals.push(set === null ? 104 : 100);
    set = 'B';
    const code = text.charCodeAt(i);
    vals.push(code >= 32 && code <= 127 ? code - 32 : 0);
    i++;
  }
  if (!vals.length) vals.push(104);
  const check = vals.reduce((sum, v, k) => sum + v * (k === 0 ? 1 : k), 0) % 103;
  return [...vals, check, 106];
}

/** Bars from widths (bar first) as rectangles across w (modules) and h. */
function barsD(widths: number[], w: number, h: number, quiet: number, heights?: (i: number) => number): string {
  const total = widths.reduce((a, b) => a + b, 0) + 2 * quiet;
  const m = w / total;
  let x = quiet * m, d = '';
  widths.forEach((wd, i) => {
    if (i % 2 === 0) {
      const hh = heights ? heights(i) : h;
      d += `M${f(x)} 0h${f(wd * m)}v${f(hh)}h${f(-wd * m)}Z`;
    }
    x += wd * m;
  });
  return d;
}

export function code128D(text: string, w: number, h: number): string {
  const widths: number[] = [];
  for (const v of code128Values(text)) for (const ch of C128[v]) widths.push(Number(ch));
  return barsD(widths, w, h, 10);
}

// EAN-13: left-hand odd (L) and even (G) codes, right-hand codes (R), and the parity of the first digit.
const L = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'];
const R = L.map((c) => [...c].map((b) => (b === '1' ? '0' : '1')).join(''));
const G = R.map((c) => [...c].reverse().join(''));
const PARITY = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'];

export function eanCheck(d12: string): number {
  const s = [...d12].reduce((sum, ch, i) => sum + Number(ch) * (i % 2 ? 3 : 1), 0);
  return (10 - (s % 10)) % 10;
}

/** EAN-13 from 12 or 13 digits (the check digit is worked out); guard bars run longer. */
export function ean13D(value: string, w: number, h: number): { d: string; digits: string } {
  const digits12 = value.replace(/\D/g, '').padStart(12, '0').slice(0, 12);
  const digits = digits12 + eanCheck(digits12);
  let bits = '101';
  const par = PARITY[Number(digits[0])];
  for (let i = 1; i <= 6; i++) bits += (par[i - 1] === 'L' ? L : G)[Number(digits[i])];
  bits += '01010';
  for (let i = 7; i <= 12; i++) bits += R[Number(digits[i])];
  bits += '101';
  const m = w / (bits.length + 18);
  let d = '';
  const guard = (i: number) => i < 3 || (i >= 45 && i < 50) || i >= 92;
  for (let i = 0; i < bits.length; i++) {
    if (bits[i] !== '1') continue;
    let e = i;
    while (e + 1 < bits.length && bits[e + 1] === '1' && guard(e + 1) === guard(i)) e++;
    d += `M${f((11 + i) * m)} 0h${f((e - i + 1) * m)}v${f(guard(i) ? h : h * 0.88)}h${f(-(e - i + 1) * m)}Z`;
    i = e;
  }
  return { d, digits };
}

/** The bars of a barcode object, and the digits to print under it (EAN). */
export function barcodeD(format: 'qr' | 'code128' | 'ean13', value: string, w: number, h: number, ecc?: 'L' | 'M' | 'Q' | 'H'): { d: string; caption?: string } {
  if (format === 'qr') return { d: qrD(value, w, h, ecc) };
  if (format === 'code128') return { d: code128D(value, w, h), caption: value };
  const e = ean13D(value, w, h);
  return { d: e.d, caption: e.digits };
}
