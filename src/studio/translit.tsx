// Typing Indian languages in Studio: spell a word in Roman letters and get it in the language's script, bring
// a text over from another language's field (Hindi → Marathi, Kannada → Telugu script…), or write one out in
// Roman letters. Everything is worked out on this computer (shared/translit).

import { useState } from 'preact/hooks';
import { SCRIPTS, fromRoman, convert, toRoman, scriptOf, detect, type Script } from '../shared/translit';
import { Select } from '../ui/kit';
import '../styles/translit.css';

/** Whether a language field gets the helper: it is in an Indian script, or others are and it is in Roman letters. */
export function hasTranslit(lang: string, langs: string[]): boolean {
  return !!scriptOf(lang) || langs.some((l) => l !== lang && scriptOf(l));
}

/** The 'अ' button beside a language field. */
export function TranslitButton(p: { open: boolean; lang: string; onToggle: () => void }) {
  const s = scriptOf(p.lang);
  return (
    <button class={`icon tl-btn${p.open ? ' on' : ''}`} title={s ? `Type ${SCRIPTS[s].name} with Roman letters` : 'Write another language in Roman letters'} onClick={p.onToggle}>
      {s ? SCRIPTS[s].sample.slice(0, 1) : 'Aa'}
    </button>
  );
}

/** The helper itself, under the field of `lang`; `fields` are the other languages' texts. */
export function TranslitPanel(p: { lang: string; value: string; fields: Record<string, string>; onUse: (text: string) => void; onClose: () => void }) {
  const target = scriptOf(p.lang);
  const [typed, setTyped] = useState('');
  const sources = Object.entries(p.fields).filter(([l, t]) => l !== p.lang && t && detect(t));
  const [from, setFrom] = useState(sources[0]?.[0] ?? '');
  const [style, setStyle] = useState<'plain' | 'iast' | 'iso'>('plain');
  const preview = target ? fromRoman(typed, target) : '';
  const bring = (): string => {
    const t = p.fields[from] ?? '';
    return target ? convert(t, target) : toRoman(t, style);
  };
  const brought = from ? bring() : '';
  return (
    <div class="tl-panel col">
      {target && (
        <>
          <label class="col" style={{ gap: '2px' }}>
            <span class="small muted">Spell it in Roman letters</span>
            <input type="text" class="tl-typed" value={typed} placeholder="namaste, bengaLUru, vaNakkam…" onInput={(e) => setTyped(e.currentTarget.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && preview) { p.onUse(preview); setTyped(''); } }} />
          </label>
          <div class="tl-preview" lang={p.lang}>{preview || <span class="muted small">The {SCRIPTS[target].name} appears here</span>}</div>
          <div class="row" style={{ gap: '4px' }}>
            <button class="primary" disabled={!preview} onClick={() => { p.onUse(preview); setTyped(''); }}>Use</button>
            <button disabled={!preview} onClick={() => { p.onUse((p.value ? p.value + ' ' : '') + preview); setTyped(''); }}>Add to the end</button>
            <span class="grow" />
            <button class="icon" title="Close" onClick={p.onClose}>✕</button>
          </div>
          <details class="small muted">
            <summary>How to spell</summary>
            aa or A for ā · ee/ii or I for ī · oo/uu or U for ū · e/o (E/O long in the south) · ai · au · Ri for ṛ<br />
            T D N L for ṭ ḍ ṇ ḷ · th dh for soft t d · sh, Sh for ṣ · ch, Ch for chh · x or ksh for kṣ · GY for jñ · zh for ḻ<br />
            M for the anusvara, H for the visarga, .N for the candrabindu, .h to end a word with a halant · q z f with a nukta<br />
            {'{English}'} stays as typed · | and || for the dandas · ITRANS and IAST spellings work too
          </details>
        </>
      )}
      {sources.length > 0 && (
        <div class="col" style={{ gap: '4px' }}>
          <div class="row" style={{ gap: '4px' }}>
            <span class="small muted">{target ? `Bring over into ${SCRIPTS[target].name} from` : 'Write in Roman letters from'}</span>
            <Select value={from} onChange={setFrom} options={sources.map(([l]) => [l, l] as [string, string])} />
            {!target && <Select value={style} onChange={(v) => setStyle(v as any)} options={[['plain', 'plain (namaste)'], ['iast', 'IAST (namaste, ā ī ū)'], ['iso', 'ISO 15919 (ē ō ṁ)']]} />}
          </div>
          {brought && <div class="tl-preview small" lang={p.lang}>{brought}</div>}
          <div class="row" style={{ gap: '4px' }}>
            <button disabled={!brought} onClick={() => p.onUse(brought)}>Use this</button>
            {!target && <><span class="grow" /><button class="icon" title="Close" onClick={p.onClose}>✕</button></>}
          </div>
        </div>
      )}
      {!target && !sources.length && <span class="small muted">Write a text in an Indian language first; it can then be written out here in Roman letters.</span>}
    </div>
  );
}

export type { Script };
