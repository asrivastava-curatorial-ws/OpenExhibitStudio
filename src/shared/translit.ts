// Transliteration for Indian scripts, all offline: type in Roman letters and get Devanagari (Hindi, Marathi,
// Sanskrit, Nepali), Bengali, Gurmukhi, Gujarati, Odia, Tamil, Telugu, Kannada or Malayalam; move text from one of
// these scripts to another; and write any of them in Roman letters (IAST, ISO 15919 or plain). Rule-based (casual
// spellings like "namaste", "hindi", "bengaLuru", "tamizh" work; exact ITRANS/IAST spellings are exact); used by
// Studio's text fields and by kiosk text boxes.
//
// The Indian scripts of Unicode share one layout (from ISCII): a letter sits at the same offset in each block, so
// phonemes are kept as Devanagari offsets and each script fills in what it has, with stand-ins for what it lacks.

export type Script = 'deva' | 'beng' | 'guru' | 'gujr' | 'orya' | 'taml' | 'telu' | 'knda' | 'mlym';

export const SCRIPTS: Record<Script, { name: string; base: number; south: boolean; schwa: boolean; sample: string }> = {
  deva: { name: 'Devanagari', base: 0x0900, south: false, schwa: true, sample: 'नमस्ते' },
  beng: { name: 'Bengali', base: 0x0980, south: false, schwa: true, sample: 'নমস্তে' },
  guru: { name: 'Gurmukhi', base: 0x0a00, south: false, schwa: true, sample: 'ਨਮਸਤੇ' },
  gujr: { name: 'Gujarati', base: 0x0a80, south: false, schwa: true, sample: 'નમસ્તે' },
  orya: { name: 'Odia', base: 0x0b00, south: false, schwa: true, sample: 'ନମସ୍ତେ' },
  taml: { name: 'Tamil', base: 0x0b80, south: true, schwa: false, sample: 'வணக்கம்' },
  telu: { name: 'Telugu', base: 0x0c00, south: true, schwa: false, sample: 'నమస్తే' },
  knda: { name: 'Kannada', base: 0x0c80, south: true, schwa: false, sample: 'ನಮಸ್ಕಾರ' },
  mlym: { name: 'Malayalam', base: 0x0d00, south: true, schwa: false, sample: 'നമസ്കാരം' },
};

/** The script a language is written in (ISO 639 codes), or null. */
export function scriptOf(lang: string): Script | null {
  const l = lang.toLowerCase().split(/[-_]/)[0];
  const map: Record<string, Script> = {
    hi: 'deva', mr: 'deva', sa: 'deva', ne: 'deva', kok: 'deva', mai: 'deva', doi: 'deva', bho: 'deva', brx: 'deva', sd: 'deva',
    bn: 'beng', as: 'beng', mni: 'beng', pa: 'guru', gu: 'gujr', or: 'orya', ta: 'taml', te: 'telu', kn: 'knda', tcy: 'knda', ml: 'mlym',
  };
  return map[l] ?? null;
}

const VIRAMA = 0x4d, NUKTA = 0x3c, ANUSVARA = 0x02, VISARGA = 0x03, CANDRABINDU = 0x01, AVAGRAHA = 0x3d;
/** Independent vowel → its sign after a consonant (offsets). */
const SIGN: Record<number, number> = { 0x06: 0x3e, 0x07: 0x3f, 0x08: 0x40, 0x09: 0x41, 0x0a: 0x42, 0x0b: 0x43, 0x60: 0x44, 0x0c: 0x62, 0x0d: 0x45, 0x0e: 0x46, 0x0f: 0x47, 0x10: 0x48, 0x11: 0x49, 0x12: 0x4a, 0x13: 0x4b, 0x14: 0x4c };
const VOWEL_OF_SIGN: Record<number, number> = Object.fromEntries(Object.entries(SIGN).map(([v, s]) => [s, Number(v)]));

const assigned = (cp: number) => !/\p{Cn}/u.test(String.fromCodePoint(cp));

/** Stand-ins for letters a script does not have (offsets, tried in order). */
const STAND_IN: Record<number, number[]> = {
  0x0d: [0x0f], 0x11: [0x13], 0x0e: [0x0f], 0x12: [0x13], 0x45: [0x47], 0x49: [0x4b], 0x46: [0x47], 0x4a: [0x4b],
  0x0f: [0x0e], 0x13: [0x12], 0x47: [0x46], 0x4b: [0x4a],
  0x29: [0x28], 0x31: [0x30], 0x33: [0x32], 0x34: [0x33, 0x32], 0x35: [0x2c], 0x37: [0x36, 0x38], 0x36: [0x38],
  0x19: [0x28], 0x1e: [0x28], 0x23: [0x28],
  // Tamil has no aspirated or voiced stops of their own.
  0x16: [0x15], 0x17: [0x15], 0x18: [0x15], 0x1b: [0x1a], 0x1d: [0x1c, 0x1a], 0x1c: [0x1a], 0x20: [0x1f], 0x21: [0x1f], 0x22: [0x1f],
  0x25: [0x24], 0x26: [0x24], 0x27: [0x24], 0x2b: [0x2a], 0x2c: [0x2a], 0x2d: [0x2a],
  0x60: [0x0b], 0x44: [0x43], 0x0c: [], 0x62: [],
};

/** A letter (offset) in a script, a stand-in when it has not got it, or '' when it has nothing like it. */
function letter(s: Script, off: number): string {
  const base = SCRIPTS[s].base;
  if (assigned(base + off)) return String.fromCodePoint(base + off);
  for (const alt of STAND_IN[off] ?? []) if (assigned(base + alt)) return String.fromCodePoint(base + alt);
  return '';
}

// ---------------------------------------------------------------- Roman letters → a script

type Tok = { k: 'C'; o: number; nukta?: boolean } | { k: 'V'; o: number } | { k: 'M'; o: number } | { k: 'X'; t: string } | { k: 'H' } | { k: 'OM' } | { k: 'CC'; seq: number[] };

/** Roman spellings, longest first (ITRANS, Harvard-Kyoto, IAST and casual ones). */
const ROMAN: [string, Tok][] = ([
  ['OM', { k: 'OM' }], ['AUM', { k: 'OM' }],
  ['.h', { k: 'H' }], ['.n', { k: 'M', o: ANUSVARA }], ['.N', { k: 'M', o: CANDRABINDU }], ['.a', { k: 'M', o: AVAGRAHA }],
  ['GY', { k: 'CC', seq: [0x1c, 0x1e] }], ['j~n', { k: 'CC', seq: [0x1c, 0x1e] }], ['jñ', { k: 'CC', seq: [0x1c, 0x1e] }], ['ksh', { k: 'CC', seq: [0x15, 0x37] }], ['kṣ', { k: 'CC', seq: [0x15, 0x37] }], ['x', { k: 'CC', seq: [0x15, 0x37] }],
  ['RRi', { k: 'V', o: 0x0b }], ['R^i', { k: 'V', o: 0x0b }], ['Ri', { k: 'V', o: 0x0b }], ['RRI', { k: 'V', o: 0x60 }], ['ṛ', { k: 'V', o: 0x0b }], ['ṝ', { k: 'V', o: 0x60 }], ['r̥', { k: 'V', o: 0x0b }], ['LLi', { k: 'V', o: 0x0c }], ['ḷ̥', { k: 'V', o: 0x0c }],
  ['aa', { k: 'V', o: 0x06 }], ['A', { k: 'V', o: 0x06 }], ['ā', { k: 'V', o: 0x06 }],
  ['ai', { k: 'V', o: 0x10 }], ['au', { k: 'V', o: 0x14 }], ['ou', { k: 'V', o: 0x14 }],
  ['ii', { k: 'V', o: 0x08 }], ['ee', { k: 'V', o: 0x08 }], ['I', { k: 'V', o: 0x08 }], ['ī', { k: 'V', o: 0x08 }],
  ['uu', { k: 'V', o: 0x0a }], ['oo', { k: 'V', o: 0x0a }], ['U', { k: 'V', o: 0x0a }], ['ū', { k: 'V', o: 0x0a }],
  ['E', { k: 'V', o: 0x0f }], ['ē', { k: 'V', o: 0x0f }], ['O', { k: 'V', o: 0x13 }], ['ō', { k: 'V', o: 0x13 }],
  ['a', { k: 'V', o: 0x05 }], ['i', { k: 'V', o: 0x07 }], ['u', { k: 'V', o: 0x09 }], ['e', { k: 'V', o: -1 }], ['o', { k: 'V', o: -2 }],
  ['kh', { k: 'C', o: 0x16 }], ['gh', { k: 'C', o: 0x18 }], ['~N', { k: 'C', o: 0x19 }], ['ṅ', { k: 'C', o: 0x19 }],
  ['chh', { k: 'C', o: 0x1b }], ['Ch', { k: 'C', o: 0x1b }], ['ch', { k: 'C', o: 0x1a }], ['c', { k: 'C', o: 0x1a }], ['jh', { k: 'C', o: 0x1d }], ['~n', { k: 'C', o: 0x1e }], ['ñ', { k: 'C', o: 0x1e }],
  ['Th', { k: 'C', o: 0x20 }], ['ṭh', { k: 'C', o: 0x20 }], ['Dh', { k: 'C', o: 0x22 }], ['ḍh', { k: 'C', o: 0x22 }], ['T', { k: 'C', o: 0x1f }], ['ṭ', { k: 'C', o: 0x1f }], ['D', { k: 'C', o: 0x21 }], ['ḍ', { k: 'C', o: 0x21 }], ['N', { k: 'C', o: 0x23 }], ['ṇ', { k: 'C', o: 0x23 }],
  ['th', { k: 'C', o: 0x25 }], ['dh', { k: 'C', o: 0x27 }], ['ph', { k: 'C', o: 0x2b }], ['bh', { k: 'C', o: 0x2d }],
  ['shh', { k: 'C', o: 0x37 }], ['Sh', { k: 'C', o: 0x37 }], ['ṣ', { k: 'C', o: 0x37 }], ['sh', { k: 'C', o: 0x36 }], ['ś', { k: 'C', o: 0x36 }],
  ['zh', { k: 'C', o: 0x34 }], ['ḻ', { k: 'C', o: 0x34 }], ['rr', { k: 'C', o: 0x31 }], ['ṟ', { k: 'C', o: 0x31 }], ['ṉ', { k: 'C', o: 0x29 }], ['L', { k: 'C', o: 0x33 }], ['ḷ', { k: 'C', o: 0x33 }],
  ['k', { k: 'C', o: 0x15 }], ['g', { k: 'C', o: 0x17 }], ['j', { k: 'C', o: 0x1c }], ['t', { k: 'C', o: 0x24 }], ['d', { k: 'C', o: 0x26 }], ['n', { k: 'C', o: 0x28 }],
  ['p', { k: 'C', o: 0x2a }], ['b', { k: 'C', o: 0x2c }], ['m', { k: 'C', o: 0x2e }], ['y', { k: 'C', o: 0x2f }], ['r', { k: 'C', o: 0x30 }], ['l', { k: 'C', o: 0x32 }],
  ['v', { k: 'C', o: 0x35 }], ['w', { k: 'C', o: 0x35 }], ['s', { k: 'C', o: 0x38 }], ['h', { k: 'C', o: 0x39 }],
  ['q', { k: 'C', o: 0x15, nukta: true }], ['z', { k: 'C', o: 0x1c, nukta: true }], ['f', { k: 'C', o: 0x2b, nukta: true }],
  ['M', { k: 'M', o: ANUSVARA }], ['ṃ', { k: 'M', o: ANUSVARA }], ['ṁ', { k: 'M', o: ANUSVARA }], ['H', { k: 'M', o: VISARGA }], ['ḥ', { k: 'M', o: VISARGA }], ['m̐', { k: 'M', o: CANDRABINDU }],
] as [string, Tok][]).sort((a, b) => b[0].length - a[0].length);

function tokenize(text: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < text.length) {
    // {English} stays as it is.
    if (text[i] === '{') {
      const j = text.indexOf('}', i);
      if (j > i) {
        out.push({ k: 'X', t: text.slice(i + 1, j) });
        i = j + 1;
        continue;
      }
    }
    if (text[i] === '|') {
      const two = text[i + 1] === '|';
      out.push({ k: 'X', t: two ? '॥' : '।' });
      i += two ? 2 : 1;
      continue;
    }
    let hit: [string, Tok] | undefined;
    for (const r of ROMAN) if (text.startsWith(r[0], i)) { hit = r; break; }
    // Capitals not in the table read as small letters ("Bharat", "Kerala").
    if (!hit) {
      const low = text.slice(i, i + 3).toLowerCase();
      for (const r of ROMAN) if (low.startsWith(r[0]) && r[0] === r[0].toLowerCase()) { hit = [text.slice(i, i + r[0].length), r[1]]; break; }
    }
    if (hit) {
      out.push(hit[1]);
      i += hit[0].length;
    } else {
      out.push({ k: 'X', t: text[i] });
      i++;
    }
  }
  return out;
}

/** Roman letters → the script: "namaste" → नमस्ते, "bengaLuru" (Kannada) → ಬೆಂಗಳೂರು, "tamizh" (Tamil) → தமிழ். */
export function fromRoman(text: string, s: Script): string {
  const info = SCRIPTS[s];
  const toks = tokenize(text);
  let out = '';
  let open = false; // a consonant waits for its vowel
  const vowelOff = (o: number) => (o === -1 ? (info.south ? 0x0e : 0x0f) : o === -2 ? (info.south ? 0x12 : 0x13) : o);
  const isCons = (t: Tok | undefined) => !!t && (t.k === 'C' || t.k === 'CC');
  const wordEnd = (k: number) => !toks[k] || toks[k].k === 'X' || toks[k].k === 'OM';
  const startOfWord = (k: number) => k === 0 || toks[k - 1].k === 'X';
  for (let k = 0; k < toks.length; k++) {
    const t = toks[k];
    if (t.k === 'C' || t.k === 'CC') {
      const seq = t.k === 'CC' ? t.seq : [t.o];
      for (const [n, o0] of seq.entries()) {
        let o = o0;
        if (open) out += letter(s, VIRAMA);
        const next = n === seq.length - 1 ? toks[k + 1] : undefined;
        // A nasal before another consonant: the anusvara (Hindi हिंदी, Kannada ಬೆಂಗಳೂರು); Tamil writes the nasal
        // of the consonant's own group.
        if ((o === 0x28 || o === 0x2e) && next && isCons(next) && t.k === 'C' && open === false) {
          const no = next.k === 'C' ? next.o : (next as any).seq[0];
          const same = no === o || [0x2f, 0x30, 0x32, 0x35, 0x39].includes(no);
          // The anusvara where the script's spelling uses it (Hindi, Gujarati, Kannada, Telugu, Malayalam); Bengali,
          // Gurmukhi and Odia write the nasal as part of a conjunct.
          if (!same && ['deva', 'gujr', 'knda', 'telu', 'mlym'].includes(s)) {
            out += letter(s, ANUSVARA);
            open = false;
            continue;
          }
          if (s === 'taml' && o === 0x28) o = [0x15, 0x17].includes(no) ? 0x19 : [0x1a, 0x1c].includes(no) ? 0x1e : [0x1f, 0x21].includes(no) ? 0x23 : [0x24, 0x26].includes(no) ? 0x28 : 0x29;
        } else if (s === 'taml' && o === 0x28 && !startOfWord(k) && !(next?.k === 'C' && next.o === 0x24)) {
          o = 0x29; // ன inside and at the end of words, ந at the start
        }
        out += letter(s, o);
        if (t.k === 'C' && t.nukta && s !== 'taml' && assigned(info.base + NUKTA)) out += letter(s, NUKTA);
        open = true;
      }
      // Word-final consonants: northern scripts keep the inherent a (राम), southern ones end with a virama (தமிழ்),
      // Malayalam with a chillu letter (അവൻ) or the anusvara for m (കേരളം).
      if (wordEnd(k + 1) && !info.schwa) {
        const last = t.k === 'CC' ? t.seq[t.seq.length - 1] : t.o;
        if (s === 'mlym' && last === 0x2e) {
          out = out.slice(0, -1) + letter(s, ANUSVARA);
        } else if (s === 'mlym' && ({ 0x28: 0x7b, 0x23: 0x7a, 0x30: 0x7c, 0x32: 0x7d, 0x33: 0x7e, 0x15: 0x7f } as Record<number, number>)[last] !== undefined) {
          out = out.slice(0, -1) + String.fromCodePoint(info.base + ({ 0x28: 0x7b, 0x23: 0x7a, 0x30: 0x7c, 0x32: 0x7d, 0x33: 0x7e, 0x15: 0x7f } as Record<number, number>)[last]);
        } else out += letter(s, VIRAMA);
        open = false;
      }
    } else if (t.k === 'V') {
      const o = vowelOff(t.o);
      if (open) {
        if (o !== 0x05) {
          if (s === 'taml' && (o === 0x0b || o === 0x60)) out += letter(s, VIRAMA) + letter(s, 0x30) + letter(s, 0x41);
          else out += letter(s, SIGN[o]);
        }
        open = false;
      } else if (s === 'taml' && (o === 0x0b || o === 0x60)) out += letter(s, 0x30) + letter(s, 0x41);
      else out += letter(s, o);
    } else if (t.k === 'M') {
      open = false;
      out += letter(s, t.o) || (t.o === AVAGRAHA ? "'" : '');
    } else if (t.k === 'H') {
      if (open) out += letter(s, VIRAMA);
      open = false;
    } else if (t.k === 'OM') {
      out += assigned(info.base + 0x50) ? String.fromCodePoint(info.base + 0x50) : letter(s, 0x13) + letter(s, 0x2e) + letter(s, VIRAMA);
      open = false;
    } else {
      open = false;
      out += t.t;
    }
  }
  return out.normalize('NFC');
}

// ---------------------------------------------------------------- one script → another

/** Which script a character belongs to (of these nine), and its offset. */
function place(cp: number): [Script, number] | null {
  for (const [k, v] of Object.entries(SCRIPTS) as [Script, (typeof SCRIPTS)[Script]][]) if (cp >= v.base && cp < v.base + 0x80) return [k, cp - v.base];
  return null;
}

/** Text in any of the nine scripts → `to` (other characters stay). Malayalam chillus become consonant + virama. */
export function convert(text: string, to: Script): string {
  let out = '';
  const chars = [...text];
  for (let i = 0; i < chars.length; i++) {
    const cp = chars[i].codePointAt(0)!;
    const at = place(cp);
    if (!at) {
      out += chars[i];
      continue;
    }
    const [from, off0] = at;
    let off = off0;
    if (from === to) {
      out += chars[i];
      continue;
    }
    if (from === 'mlym' && off >= 0x7a && off <= 0x7f) {
      const cons = ({ 0x7a: 0x23, 0x7b: 0x28, 0x7c: 0x30, 0x7d: 0x32, 0x7e: 0x33, 0x7f: 0x15 } as Record<number, number>)[off];
      out += letter(to, cons) + letter(to, VIRAMA);
      continue;
    }
    // Bengali/Odia ya with a dot, khanda ta.
    if ((from === 'beng' || from === 'orya') && off === 0x5f) off = 0x2f;
    if (from === 'beng' && off === 0x4e) {
      out += letter(to, 0x24) + letter(to, VIRAMA);
      continue;
    }
    if (from === 'beng' && (off === 0x5c || off === 0x5d)) {
      out += letter(to, off === 0x5c ? 0x21 : 0x22) + (assigned(SCRIPTS[to].base + NUKTA) && to !== 'taml' ? letter(to, NUKTA) : '');
      continue;
    }
    // Devanagari's precomposed nukta letters.
    if (from === 'deva' && off >= 0x58 && off <= 0x5f) {
      const plain = [0x15, 0x16, 0x17, 0x1c, 0x21, 0x22, 0x2b, 0x2f][off - 0x58];
      out += letter(to, plain) + (assigned(SCRIPTS[to].base + NUKTA) && to !== 'taml' ? letter(to, NUKTA) : '');
      continue;
    }
    if (off === NUKTA && (to === 'taml' || !assigned(SCRIPTS[to].base + NUKTA))) continue;
    // Northern scripts write the south's short e and o as their e and o.
    if (!SCRIPTS[to].south && SCRIPTS[from].south && [0x0e, 0x12, 0x46, 0x4a].includes(off)) off += 1;
    if (to === 'taml' && (off === 0x0b || off === 0x43)) {
      out += off === 0x43 ? letter(to, VIRAMA) + letter(to, 0x30) + letter(to, 0x41) : letter(to, 0x30) + letter(to, 0x41);
      continue;
    }
    if (off === 0x50 && !assigned(SCRIPTS[to].base + 0x50)) {
      out += letter(to, 0x13) + letter(to, 0x2e) + letter(to, VIRAMA);
      continue;
    }
    if (off === AVAGRAHA && !assigned(SCRIPTS[to].base + AVAGRAHA)) {
      out += "'";
      continue;
    }
    if (off === 0x64 || off === 0x65) {
      out += String.fromCodePoint(0x0900 + off); // dandas are shared
      continue;
    }
    const got = letter(to, off);
    out += got || chars[i];
  }
  return out.normalize('NFC');
}

// ---------------------------------------------------------------- a script → Roman letters

const IAST_V: Record<number, string> = { 0x05: 'a', 0x06: 'ā', 0x07: 'i', 0x08: 'ī', 0x09: 'u', 0x0a: 'ū', 0x0b: 'ṛ', 0x60: 'ṝ', 0x0c: 'ḷ', 0x0d: 'ê', 0x0e: 'e', 0x0f: 'e', 0x10: 'ai', 0x11: 'ô', 0x12: 'o', 0x13: 'o', 0x14: 'au' };
const IAST_C: Record<number, string> = {
  0x15: 'k', 0x16: 'kh', 0x17: 'g', 0x18: 'gh', 0x19: 'ṅ', 0x1a: 'c', 0x1b: 'ch', 0x1c: 'j', 0x1d: 'jh', 0x1e: 'ñ', 0x1f: 'ṭ', 0x20: 'ṭh', 0x21: 'ḍ', 0x22: 'ḍh', 0x23: 'ṇ',
  0x24: 't', 0x25: 'th', 0x26: 'd', 0x27: 'dh', 0x28: 'n', 0x29: 'ṉ', 0x2a: 'p', 0x2b: 'ph', 0x2c: 'b', 0x2d: 'bh', 0x2e: 'm', 0x2f: 'y', 0x30: 'r', 0x31: 'ṟ', 0x32: 'l', 0x33: 'ḷ', 0x34: 'ḻ',
  0x35: 'v', 0x36: 'ś', 0x37: 'ṣ', 0x38: 's', 0x39: 'h',
};
const PLAIN: [RegExp, string][] = [[/ā/g, 'aa'], [/[īĪ]/g, 'ee'], [/ū/g, 'oo'], [/ṛ/g, 'ri'], [/ṝ/g, 'rii'], [/[ṭ]/g, 't'], [/ḍ/g, 'd'], [/[ṇṅñṉ]/g, 'n'], [/[śṣ]/g, 'sh'], [/ṟ/g, 'r'], [/ḷ/g, 'l'], [/ḻ/g, 'zh'], [/[ṃṁ]/g, 'm'], [/ḥ/g, 'h'], [/ē/g, 'e'], [/ō/g, 'o'], [/m̐/g, 'n'], [/[êô]/g, (m: string) => (m === 'ê' ? 'e' : 'o')] as any];

/**
 * The nine scripts in Roman letters: 'iast' (scholars' standard), 'iso' (ISO 15919: long ē/ō of the south kept
 * apart from short e/o, ṁ) or 'plain' (no marks: "namaste", "bengaluru").
 */
export function toRoman(text: string, style: 'iast' | 'iso' | 'plain' = 'iast'): string {
  let out = '';
  const chars = [...text.normalize('NFC')];
  for (let i = 0; i < chars.length; i++) {
    const at = place(chars[i].codePointAt(0)!);
    if (!at) {
      out += chars[i];
      continue;
    }
    const [s, off] = at;
    const south = SCRIPTS[s].south;
    const nextAt = (k: number) => (chars[k] ? place(chars[k].codePointAt(0)!) : null);
    if (s === 'mlym' && off >= 0x7a && off <= 0x7f) {
      out += IAST_C[({ 0x7a: 0x23, 0x7b: 0x28, 0x7c: 0x30, 0x7d: 0x32, 0x7e: 0x33, 0x7f: 0x15 } as Record<number, number>)[off]];
      continue;
    }
    if (IAST_C[off] !== undefined) {
      out += IAST_C[off];
      let j = i + 1;
      let n = nextAt(j);
      if (n && n[1] === NUKTA) {
        j++;
        n = nextAt(j);
        out = out.slice(0, -IAST_C[off].length) + (({ 0x15: 'q', 0x16: 'ḵh', 0x17: 'ġ', 0x1c: 'z', 0x21: 'ṛ', 0x22: 'ṛh', 0x2b: 'f', 0x2f: 'ẏ' } as Record<number, string>)[off] ?? IAST_C[off]);
        i++;
      }
      if (n && n[1] === VIRAMA) {
        i = j;
        continue;
      }
      if (n && VOWEL_OF_SIGN[n[1]] !== undefined) {
        const v = VOWEL_OF_SIGN[n[1]];
        out += style === 'iso' && south && (v === 0x0f || v === 0x13) ? (v === 0x0f ? 'ē' : 'ō') : IAST_V[v];
        i = j;
        continue;
      }
      // Plain Roman drops the silent a at the end of northern words (भारत → bharat), not after a conjunct
      // (केंद्र → kendra) nor in one-letter words.
      const wordEnds = !n;
      const alone = i === 0 || !place(chars[i - 1].codePointAt(0)!);
      const conjunct = i >= 2 && place(chars[i - 1].codePointAt(0)!)?.[1] === VIRAMA;
      if (!(style === 'plain' && SCRIPTS[s].schwa && wordEnds && !alone && !conjunct)) out += 'a';
      continue;
    }
    if (IAST_V[off] !== undefined) {
      out += style === 'iso' && south && (off === 0x0f || off === 0x13) ? (off === 0x0f ? 'ē' : 'ō') : IAST_V[off];
      continue;
    }
    if (off === ANUSVARA && style === 'plain') {
      // The nasal of what follows: m before p b m and at the end of southern words, n otherwise.
      const n = chars[i + 1] ? place(chars[i + 1].codePointAt(0)!) : null;
      out += n ? (n[1] >= 0x2a && n[1] <= 0x2e ? 'm' : 'n') : south ? 'm' : 'n';
    } else if (off === ANUSVARA) out += style === 'iso' ? 'ṁ' : 'ṃ';
    else if (off === VISARGA) out += 'ḥ';
    else if (off === CANDRABINDU) out += 'm̐';
    else if (off === AVAGRAHA) out += "'";
    else if (off === 0x50) out += 'oṃ';
    else if (off >= 0x66 && off <= 0x6f) out += String(off - 0x66);
    else if (off === 0x64) out += '.';
    else if (off === 0x65) out += '.';
  }
  if (style === 'plain') {
    // ज्ञ sounds gy in the north (vigyaan), and is written jn in the south (vijnana).
    const d = detect(text);
    if (d && !SCRIPTS[d].south) out = out.replace(/jñ/g, 'gy');
    for (const [re, to] of PLAIN) out = out.replace(re, to as any);
  }
  return out;
}

/** Which of the nine scripts most of a text is in (null: none). */
export function detect(text: string): Script | null {
  const n: Partial<Record<Script, number>> = {};
  for (const ch of text) {
    const at = place(ch.codePointAt(0)!);
    if (at) n[at[0]] = (n[at[0]] ?? 0) + 1;
  }
  const best = (Object.entries(n) as [Script, number][]).sort((a, b) => b[1] - a[1])[0];
  return best ? best[0] : null;
}
