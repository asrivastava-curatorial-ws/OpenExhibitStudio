// QR codes drawn inside exhibits (join links, booth downloads), fully offline.
import qrgen from 'qrcode-generator';

const cache = new Map<string, boolean[][]>();

/** Module matrix for `text` (error correction M, UTF-8). */
export default function qrcode(text: string): boolean[][] {
  const hit = cache.get(text);
  if (hit) return hit;
  const utf8 = Array.from(new TextEncoder().encode(text), (b) => String.fromCharCode(b)).join('');
  const qr = qrgen(0, 'M');
  qr.addData(utf8, 'Byte');
  qr.make();
  const n = qr.getModuleCount();
  const m = Array.from({ length: n }, (_, r) => Array.from({ length: n }, (_, c) => qr.isDark(r, c)));
  if (cache.size > 64) cache.clear();
  cache.set(text, m);
  return m;
}
