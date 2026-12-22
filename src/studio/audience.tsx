// Live audience: decks of quiz, poll and content slides that visitors answer on their phones over
// the museum network (AhaSlides-style), and the presenter console when a session runs.

import { useEffect, useRef, useState } from 'preact/hooks';
import type { Deck, DeckTheme, JoinField, Slide, SlideDesign, SlideType } from '../shared/model';
import { clone, newId } from '../shared/model';
import { makeDeck, makeSlide } from '../shared/defs';
import { doc, update, coreState } from './state';
import { SLIDE_TYPES, SLIDE_TYPE, previewState, scored } from '../audience/common';
import { Presenter } from '../audience/presenter';
import { paintBoard, TILE } from '../engine/board';
import { AssetPicker } from './inspector';
import { importAiken, importCsv, importPptx, importPdf } from './deck-import';
import { importFiles } from './media-import';
import { api, assetUrl, dialog, saveFile } from '../shared/api';
import { DECK_TEMPLATES } from '../audience/templates';
import { deckToPptx } from '../audience/pptx';
import { Field, Num, Select, Check, Text, Section, Empty, Modal, Tabs, Color, Range, confirmBox, promptBox, toast, errorToast } from '../ui/kit';
import '../styles/audience.css';

const url = (id: string) => assetUrl(doc.value?.assets[id]);

export function AudienceWorkspace() {
  const d = doc.value!;
  const aud = coreState.value.aud;
  const [deckId, setDeckId] = useState(d.audience.decks[0]?.id ?? '');
  const [mode, setMode] = useState<'edit' | 'run'>(aud?.active ? 'run' : 'edit');
  useEffect(() => { if (aud?.active) setMode('run'); }, [aud?.active]);
  const deck = d.audience.decks.find((x) => x.id === deckId) ?? d.audience.decks[0];
  const [picking, setPicking] = useState(false);
  const addDeck = (k: Deck) => { update((x) => void x.audience.decks.push(k)); setDeckId(k.id); setMode('edit'); setPicking(false); };
  const newDeck = () => setPicking(true);
  return (
    <div class="col" style={{ height: '100%', gap: 0 }}>
      <TopBar deck={deck} mode={mode} setMode={setMode} setDeckId={setDeckId} newDeck={newDeck} />
      {picking && (
        <Modal title="New deck" onClose={() => setPicking(false)} wide>
          <div class="aud-types">
            <button class="aud-type" onClick={() => addDeck(makeDeck(`Deck ${d.audience.decks.length + 1}`))}><span class="ic">＋</span><b>Blank</b><span class="small muted">A welcome slide, a quiz question, a poll and a word cloud to change.</span></button>
            {DECK_TEMPLATES.map((t) => (
              <button key={t.id} class="aud-type" onClick={() => addDeck(t.make())}><span class="ic">▤</span><b>{t.name}</b><span class="small muted">{t.blurb}</span></button>
            ))}
          </div>
        </Modal>
      )}
      <div style={{ flex: 1, minHeight: 0 }}>
        {mode === 'run' ? <RunPanel deck={deck} />
          : deck ? <DeckEditor key={deck.id} deck={deck} />
          : <div style={{ display: 'grid', placeItems: 'center', height: '100%' }}><Empty>Make a deck: quizzes with leaderboards, polls, word clouds, scales, brainstorms and Q&A. Visitors join by scanning a QR code on the museum Wi-Fi — no app, no internet. <button class="primary" onClick={newDeck}>＋ New deck</button></Empty></div>}
      </div>
    </div>
  );
}

/** Deck, title, edit / live, import, settings and Present — one bar like a slide editor's. */
function TopBar(p: { deck?: Deck; mode: 'edit' | 'run'; setMode: (m: 'edit' | 'run') => void; setDeckId: (id: string) => void; newDeck: () => void }) {
  const d = doc.value!;
  const aud = coreState.value.aud;
  const k = p.deck;
  const [importing, setImporting] = useState(false);
  const [settings, setSettings] = useState(false);
  const [writing, setWriting] = useState(false);
  const setDeck = (fn: (x: Deck) => void) => k && update((x) => fn(x.audience.decks.find((y) => y.id === k.id)!), `deck-${k.id}`);
  const present = async () => {
    if (!k) return;
    if (!aud?.active) {
      try {
        const info = await api('/api/info');
        await api('/api/aud/start', { deck: k, address: (info.addresses ?? [])[0] ?? '' });
      } catch (e) { return errorToast(e); }
    }
    p.setMode('run');
  };
  return (
    <div class="aud-top">
      <Select value={k?.id ?? ''} onChange={(id) => (id === '+' ? p.newDeck() : p.setDeckId(id))} options={[...d.audience.decks.map((x) => [x.id, x.title] as [string, string]), ['+', '＋ New deck…']]} />
      {k && <div class="aud-title"><Text value={k.title} onChange={(title) => setDeck((x) => void (x.title = title))} /></div>}
      {k && <button class="icon ghost" title="Duplicate this deck" onClick={() => { const c = clone(k); c.id = newId('K'); c.title = `${k.title} copy`; c.slides = c.slides.map((s) => ({ ...s, id: newId('Q') })); update((x) => void x.audience.decks.push(c)); p.setDeckId(c.id); }}>⧉</button>}
      {k && <button class="icon ghost danger" title="Delete this deck" onClick={async () => { if (await confirmBox(`Delete ${k.title}?`, '', 'Delete', true)) update((x) => void (x.audience.decks = x.audience.decks.filter((y) => y.id !== k.id))); }}>✕</button>}
      <span class="sep" />
      <Tabs value={p.mode} onChange={p.setMode} tabs={[['edit', 'Edit'], ['run', aud?.active ? '● Live session' : 'Live session']]} />
      <span class="spacer" />
      {aud?.active && <span class="pill green">Live · code {String(aud.code).replace(/(\d{3})(\d{3})/, '$1 $2')} · {aud.count} 👤</span>}
      {k && p.mode === 'edit' && <button onClick={() => setImporting(true)}>Import…</button>}
      {k && p.mode === 'edit' && <button title="Questions written by a language model running on this computer (Ollama)" onClick={() => setWriting(true)}>✦ Write questions…</button>}
      {k && <button title="The deck as a PowerPoint file, with an answer slide after each quiz question" onClick={() => exportPptx(k)}>PowerPoint…</button>}
      {k && <button onClick={() => setSettings(true)}>⚙ Settings</button>}
      {k && <button class="primary" disabled={!k.slides.length} onClick={present}>▶ Present</button>}
      {importing && k && <ImportModal onClose={() => setImporting(false)} onSlides={(slides) => { setDeck((x) => void x.slides.push(...slides)); setImporting(false); toast(`${slides.length} slides added`, 'ok'); }} />}
      {settings && k && <DeckSettings deck={k} onClose={() => setSettings(false)} />}
      {writing && k && <AiModal onClose={() => setWriting(false)} onSlides={(slides) => { setDeck((x) => void x.slides.push(...slides)); setWriting(false); toast(`${slides.length} questions added`, 'ok'); }} />}
    </div>
  );
}

function DeckEditor(p: { deck: Deck }) {
  const k = p.deck;
  const [sel, setSel] = useState(k.slides[0]?.id ?? '');
  const [adding, setAdding] = useState(false);
  const [tab, setTab] = useState<'content' | 'design'>('content');
  const [phone, setPhone] = useState(true);
  const setDeck = (fn: (x: Deck) => void, key = '') => update((x) => fn(x.audience.decks.find((y) => y.id === k.id)!), key || `deck-${k.id}`);
  const slide = k.slides.find((s) => s.id === sel) ?? k.slides[0];
  const index = slide ? k.slides.indexOf(slide) : -1;
  const add = (type: SlideType) => {
    const s = makeSlide(type);
    setDeck((x) => void x.slides.splice(index + 1, 0, s));
    setSel(s.id);
    setAdding(false);
  };
  const move = (i: number, delta: number) => setDeck((x) => {
    const [s] = x.slides.splice(i, 1);
    x.slides.splice(Math.max(0, Math.min(x.slides.length, i + delta)), 0, s);
  });
  const dragFrom = useRef(-1);
  return (
    <div class="aud-edit">
      <aside class="aud-rail scroll">
        <button class="primary aud-new" onClick={() => setAdding(true)}>＋ New slide</button>
        {k.slides.map((s, i) => (
          <div key={s.id} class={`aud-thumb${s.id === slide?.id ? ' on' : ''}`} draggable onDragStart={() => (dragFrom.current = i)} onDragOver={(e) => e.preventDefault()}
            onDrop={() => { if (dragFrom.current >= 0 && dragFrom.current !== i) move(dragFrom.current, i - dragFrom.current); dragFrom.current = -1; }} onClick={() => setSel(s.id)}>
            <span class="n">{i + 1}</span>
            <div class="grow">
              <Thumb deck={k} index={i} />
              <div class="small label" title={SLIDE_TYPE[s.type]?.label}>{SLIDE_TYPE[s.type]?.icon} {SLIDE_TYPE[s.type]?.label}</div>
            </div>
            <span class="actions">
              <button class="icon ghost" title="Duplicate" onClick={(e) => { e.stopPropagation(); const c = { ...clone(s), id: newId('Q') }; setDeck((x) => void x.slides.splice(i + 1, 0, c)); }}>⧉</button>
              <button class="icon ghost danger" title="Delete" onClick={(e) => { e.stopPropagation(); setDeck((x) => void x.slides.splice(i, 1)); }}>✕</button>
            </span>
          </div>
        ))}
        {!k.slides.length && <Empty>No slides yet.</Empty>}
      </aside>
      <main class="aud-stage">
        {slide ? (
          <div class="aud-stage-inner">
            <div class="grow" style={{ minWidth: 0 }}><SlidePreview deck={k} index={index} /></div>
            {phone && <PhoneMock deck={k} slide={slide} index={index} />}
          </div>
        ) : <Empty>Add a slide.</Empty>}
        <div class="row small" style={{ justifyContent: 'center' }}><Check value={phone} onChange={setPhone} label="Show the audience's phone" /></div>
      </main>
      <aside class="aud-props scroll">
        {slide ? (
          <>
            <Tabs value={tab} onChange={setTab} tabs={[['content', 'Content'], ['design', 'Design']]} />
            <div style={{ marginTop: '10px' }}>
              {tab === 'content' ? <SlideEditor key={slide.id} deck={k} slide={slide} index={index} /> : <DesignPanel key={slide.id} deck={k} slide={slide} />}
            </div>
          </>
        ) : <Empty>Select a slide.</Empty>}
      </aside>
      {adding && (
        <Modal title="New slide" onClose={() => setAdding(false)} wide>
          {(['Quiz', 'Opinion', 'Present'] as const).map((g) => (
            <div key={g} style={{ marginBottom: '12px' }}>
              <h3>{g === 'Quiz' ? 'Quiz — scored, with a leaderboard' : g === 'Opinion' ? 'Poll and opinion' : 'Content'}</h3>
              <div class="aud-types">
                {SLIDE_TYPES.filter((t) => t.group === g).map((t) => (
                  <button key={t.type} class="aud-type" onClick={() => add(t.type)}>
                    <span class="ic">{t.icon}</span><b>{t.label}</b><span class="small muted">{t.help}</span>
                  </button>
                ))}
              </div>
            </div>
          ))}
        </Modal>
      )}
    </div>
  );
}

/** A small, static picture of a slide for the slide list. */
function Thumb(p: { deck: Deck; index: number }) {
  const c = useRef<HTMLCanvasElement>(null);
  const key = JSON.stringify([p.deck.slides[p.index], p.deck.settings.theme, p.deck.title]);
  useEffect(() => {
    const paint = () => {
      const el = c.current;
      if (!el) return;
      paintBoard(el.getContext('2d')!, el.width, el.height, previewState(p.deck, p.index, url, 'open'), { now: 0, theme: p.deck.settings.theme, music: false });
    };
    paint();
    const t = setTimeout(paint, 600); // pictures load
    return () => clearTimeout(t);
  }, [key]);
  return <canvas ref={c} width={320} height={180} class="aud-thumb-canvas" />;
}

/** What visitors see on their phones for the slide (a sketch, not the live page). */
function PhoneMock(p: { deck: Deck; slide: Slide; index: number }) {
  const s = p.slide;
  const d = s.design ?? {};
  const style = d.image ? { backgroundImage: `linear-gradient(rgba(0,0,0,${d.dim ?? 0.45}), rgba(0,0,0,${d.dim ?? 0.45})), url(${url(d.image)})`, backgroundSize: 'cover', color: d.text || '#fff' } : d.background ? { background: d.background, color: d.text || undefined } : {};
  const letters = 'ABCDEFGH';
  return (
    <div class={`aud-phone theme-${p.deck.settings.theme}`} style={style}>
      <div class="small muted">{p.index + 1} / {p.deck.slides.length}</div>
      <div class="q">{s.title || SLIDE_TYPE[s.type]?.label}</div>
      {['choice', 'multi', 'poll'].includes(s.type) && (s.options ?? []).map((o, i) => (
        <div key={i} class="opt"><span class="l" style={{ background: TILE[i % TILE.length] }}>{letters[i]}</span>{o.text}</div>
      ))}
      {s.type === 'image-choice' && <div class="small muted">Pictures to tap</div>}
      {['type', 'number', 'wordcloud', 'ideas', 'qa'].includes(s.type) && <div class="field">{s.type === 'number' ? '123' : 'Type here…'}</div>}
      {['order', 'ranking', 'match', 'categorise'].includes(s.type) && <div class="small muted">Drag the items into place</div>}
      {s.type === 'scale' && <div class="small muted">Sliders from 1 to {s.max ?? 5}</div>}
      {s.type === 'content' && <div class="small muted">{s.body}</div>}
    </div>
  );
}

function SlidePreview(p: { deck: Deck; index: number }) {
  const c = useRef<HTMLCanvasElement>(null);
  const [phase, setPhase] = useState<'lobby' | 'open' | 'reveal' | 'leaderboard'>('open');
  useEffect(() => {
    let raf = 0;
    const paint = () => {
      raf = requestAnimationFrame(paint);
      const el = c.current;
      if (!el) return;
      const w = el.clientWidth, h = el.clientHeight;
      if (!w) return;
      if (el.width !== w * 2) { el.width = w * 2; el.height = h * 2; }
      const state = previewState(p.deck, p.index, url, phase);
      paintBoard(el.getContext('2d')!, el.width, el.height, state, { now: performance.now(), theme: p.deck.settings.theme, music: false });
    };
    paint();
    return () => cancelAnimationFrame(raf);
  }, [p.deck, p.index, phase]);
  return (
    <div>
      <canvas ref={c} class="aud-board" />
      <div class="row small" style={{ marginTop: '6px', justifyContent: 'center' }}>
        <Tabs value={phase} onChange={setPhase} tabs={[['lobby', 'Join screen'], ['open', 'Question'], ['reveal', 'Results'], ['leaderboard', 'Leaderboard']]} />
      </div>
    </div>
  );
}

const THEME_LIST: [DeckTheme, string, string][] = [
  ['dark', 'Dark', '#0d1117'], ['light', 'Light', '#ffffff'], ['aurora', 'Aurora', 'linear-gradient(135deg,#1b1446,#0b4f6c)'], ['ocean', 'Ocean', 'linear-gradient(135deg,#03396c,#0e7490)'],
  ['sunset', 'Sunset', 'linear-gradient(135deg,#5f0f40,#fb8b24)'], ['forest', 'Forest', 'linear-gradient(135deg,#0b3d2e,#2d6a4f)'], ['paper', 'Paper', '#f8f4ec'],
];

/** How the slide looks: the deck's theme, and this slide's own background and text colours. */
function DesignPanel(p: { deck: Deck; slide: Slide }) {
  const s = p.slide;
  const dz = s.design ?? {};
  const setDesign = (patch: Partial<SlideDesign>) => update((x) => {
    const t = x.audience.decks.find((y) => y.id === p.deck.id)!.slides.find((y) => y.id === s.id)!;
    t.design = { ...(t.design ?? {}), ...patch };
    for (const k of Object.keys(t.design) as (keyof SlideDesign)[]) if (t.design[k] === '' || t.design[k] == null) delete t.design[k];
    if (!Object.keys(t.design).length) delete t.design;
  }, `design-${s.id}`);
  return (
    <div>
      <h3 style={{ marginTop: 0 }}>Theme (all slides)</h3>
      <div class="aud-themes">
        {THEME_LIST.map(([id, name, swatch]) => (
          <button key={id} class={`aud-theme${p.deck.settings.theme === id ? ' on' : ''}`} onClick={() => update((x) => void (x.audience.decks.find((y) => y.id === p.deck.id)!.settings.theme = id))}>
            <span class="sw" style={{ background: swatch }} />{name}
          </button>
        ))}
      </div>
      <h3>This slide</h3>
      <Field label="Background colour"><Color value={dz.background ?? ''} allowNone onChange={(background) => setDesign({ background })} /></Field>
      <Field label="Background picture"><AssetPicker value={dz.image ?? ''} kind="image" onChange={(image) => setDesign({ image })} /></Field>
      {dz.image && <Field label="Darken the picture"><Range value={dz.dim ?? 0.45} min={0} max={0.9} step={0.05} onChange={(dim) => setDesign({ dim })} /></Field>}
      <Field label="Text colour"><Color value={dz.text ?? ''} allowNone onChange={(text) => setDesign({ text })} /></Field>
      <div class="row wrap">
        <button class="small" onClick={() => update((x) => { for (const t of x.audience.decks.find((y) => y.id === p.deck.id)!.slides) if (t.id !== s.id) t.design = s.design ? clone(s.design) : undefined; })}>Use this look on every slide</button>
        {s.design && <button class="small ghost" onClick={() => update((x) => void delete x.audience.decks.find((y) => y.id === p.deck.id)!.slides.find((y) => y.id === s.id)!.design)}>Back to the theme</button>}
      </div>
    </div>
  );
}

const LAYOUT_HELP: Record<string, string> = {
  title: 'A big title with the text under it.',
  statement: 'One sentence, as large as it fits.',
  bullets: 'The title, then one bullet point per line of text.',
  columns: 'The title, then two boxes: write the text of the first, a line of ---, then the second.',
  quote: 'The title is the quote; the text says who said it.',
  number: 'The title is a big number or fact (“93 %”); the text says what it means.',
  'text-image': 'The title and text on the left, the picture on the right.',
  image: 'The picture as large as it fits, with the title above.',
  video: 'A video from the media, playing on the big screen (with its sound).',
};

function SlideEditor(p: { deck: Deck; slide: Slide; index: number }) {
  const s = p.slide;
  const set = (patch: Partial<Slide>, key = '') => update((x) => Object.assign(x.audience.decks.find((y) => y.id === p.deck.id)!.slides.find((y) => y.id === s.id)!, patch), key || `slide-${s.id}-${Object.keys(patch).join()}`);
  const t = SLIDE_TYPE[s.type];
  const opts = s.options ?? [];
  const setOpt = (i: number, patch: any) => set({ options: opts.map((o, k) => (k === i ? { ...o, ...patch } : o)) }, `opt-${s.id}-${i}`);
  const single = s.type === 'choice' || s.type === 'image-choice';
  const list = (items: string[], onChange: (v: string[]) => void, placeholder: string) => (
    <div class="col" style={{ gap: '4px' }}>
      {items.map((it, i) => (
        <div key={i} class="row"><div class="grow"><Text value={it} onChange={(v) => onChange(items.map((x, k) => (k === i ? v : x)))} placeholder={placeholder} /></div><button class="icon ghost danger" onClick={() => onChange(items.filter((_, k) => k !== i))}>✕</button></div>
      ))}
      <button class="small" onClick={() => onChange([...items, ''])}>＋ Add</button>
    </div>
  );
  return (
    <div>
      <div>
        <Field label="Slide type">
          <Select value={s.type} onChange={(type) => set({ ...makeSlide(type), id: s.id, title: s.title, image: s.image, design: s.design })} options={SLIDE_TYPES.map((x) => [x.type, `${x.icon}  ${x.label}`] as [SlideType, string])} />
        </Field>
        <div class="small muted" style={{ marginTop: '-4px', marginBottom: '8px' }}>{t?.help}</div>
        <Field label={s.type === 'content' ? 'Title' : 'Question'}><Text value={s.title} onChange={(title) => set({ title })} multiline /></Field>
        {(s.type === 'content' || s.body) && <Field label="Text"><Text value={s.body ?? ''} onChange={(body) => set({ body })} multiline /></Field>}
        <Field label={s.type === 'pin' ? 'Picture to pin on (required)' : 'Picture'}><AssetPicker value={s.image ?? ''} kind="image" onChange={(image) => set({ image })} /></Field>
        {s.type === 'content' && (
          <Field label="Layout" hint={LAYOUT_HELP[s.layout ?? 'title']}>
            <Select value={s.layout ?? 'title'} onChange={(layout) => set({ layout })} options={[['title', 'Title'], ['statement', 'Statement'], ['bullets', 'Bullet points'], ['columns', 'Two columns'], ['quote', 'Quote'], ['number', 'Big number'], ['text-image', 'Text and picture'], ['image', 'Full picture'], ['video', 'Video']]} />
          </Field>
        )}
        {s.type === 'content' && <div class="small muted" style={{ marginTop: '-4px', marginBottom: '8px' }}>{LAYOUT_HELP[s.layout ?? 'title']}</div>}
        {s.type === 'content' && s.layout === 'video' && <Field label="Video"><AssetPicker value={s.video ?? ''} kind="video" onChange={(video) => set({ video })} /></Field>}
        {['choice', 'multi', 'poll'].includes(s.type) && (
          <Field label="Results chart">
            <Select value={s.chart ?? 'columns'} onChange={(chart) => set({ chart: chart === 'columns' ? undefined : chart })} options={[['columns', 'Columns'], ['bars', 'Bars'], ['pie', 'Pie'], ['donut', 'Donut']]} />
          </Field>
        )}

        {['choice', 'multi', 'image-choice', 'poll', 'ranking', 'order'].includes(s.type) && (
          <Section title={s.type === 'order' ? 'Items in the right order' : s.type === 'ranking' ? 'Items to rank' : 'Options'}>
            <div class="col" style={{ gap: '4px' }}>
              {opts.map((o, i) => (
                <div key={i} class="row">
                  {scored(s) && s.type !== 'order' && (
                    <input type={single ? 'radio' : 'checkbox'} name={`c-${s.id}`} checked={!!o.correct} title="Right answer"
                      onChange={(e) => set({ options: opts.map((x, k) => ({ ...x, correct: single ? k === i : k === i ? e.currentTarget.checked : x.correct })) })} />
                  )}
                  {s.type === 'order' && <span class="small muted" style={{ width: '18px' }}>{i + 1}.</span>}
                  <div class="grow"><Text value={o.text} onChange={(text) => setOpt(i, { text })} placeholder={`Option ${i + 1}`} /></div>
                  {s.type === 'image-choice' && <div style={{ width: '150px' }}><AssetPicker value={o.image ?? ''} kind="image" onChange={(image) => setOpt(i, { image })} /></div>}
                  <button class="icon ghost" disabled={i === 0} onClick={() => { const n = [...opts]; [n[i - 1], n[i]] = [n[i], n[i - 1]]; set({ options: n }); }}>↑</button>
                  <button class="icon ghost danger" onClick={() => set({ options: opts.filter((_, k) => k !== i) })}>✕</button>
                </div>
              ))}
              {opts.length < 8 && <button class="small" onClick={() => set({ options: [...opts, { text: '' }] })}>＋ Option</button>}
            </div>
            {scored(s) && s.type !== 'order' && !opts.some((o) => o.correct) && <p class="hint" style={{ color: 'var(--orange)' }}>Mark the right answer.</p>}
          </Section>
        )}
        {s.type === 'type' && <Section title="Accepted answers (small typos allowed)">{list(s.accepted ?? [], (accepted) => set({ accepted }), 'answer')}</Section>}
        {s.type === 'number' && (
          <div class="grid2">
            <Field label="Answer"><Num value={s.answer ?? 0} onChange={(answer) => set({ answer })} /></Field>
            <Field label="Accept ±"><Num value={s.tolerance ?? 0} min={0} onChange={(tolerance) => set({ tolerance })} /></Field>
          </div>
        )}
        {s.type === 'match' && (
          <Section title="Pairs">
            {(s.pairs ?? []).map(([a, b], i) => (
              <div key={i} class="row" style={{ marginBottom: '4px' }}>
                <div class="grow"><Text value={a} onChange={(v) => set({ pairs: (s.pairs ?? []).map((x, k) => (k === i ? [v, x[1]] : x)) as any })} /></div>
                <span>⇄</span>
                <div class="grow"><Text value={b} onChange={(v) => set({ pairs: (s.pairs ?? []).map((x, k) => (k === i ? [x[0], v] : x)) as any })} /></div>
                <button class="icon ghost danger" onClick={() => set({ pairs: (s.pairs ?? []).filter((_, k) => k !== i) })}>✕</button>
              </div>
            ))}
            <button class="small" onClick={() => set({ pairs: [...(s.pairs ?? []), ['', '']] })}>＋ Pair</button>
          </Section>
        )}
        {s.type === 'categorise' && (
          <Section title="Groups and their items">
            {(s.groups ?? []).map((g, i) => (
              <div key={i} class="card" style={{ marginBottom: '6px' }}>
                <div class="row"><div class="grow"><Text value={g.name} onChange={(name) => set({ groups: (s.groups ?? []).map((x, k) => (k === i ? { ...x, name } : x)) })} placeholder="Group name" /></div><button class="icon ghost danger" onClick={() => set({ groups: (s.groups ?? []).filter((_, k) => k !== i) })}>✕</button></div>
                <div style={{ marginTop: '4px' }}>{list(g.items, (items) => set({ groups: (s.groups ?? []).map((x, k) => (k === i ? { ...x, items } : x)) }), 'item')}</div>
              </div>
            ))}
            <button class="small" onClick={() => set({ groups: [...(s.groups ?? []), { name: '', items: [] }] })}>＋ Group</button>
          </Section>
        )}
        {s.type === 'pin' && <PinTarget slide={s} onChange={(target) => set({ target })} />}
        {s.type === 'scale' && (
          <>
            <Section title="Statements">{list(s.statements ?? [], (statements) => set({ statements }), 'statement')}</Section>
            <div class="grid3">
              <Field label="Scale up to"><Num value={s.max ?? 5} min={2} max={10} step={1} onChange={(max) => set({ max })} /></Field>
              <Field label="Low label"><Text value={s.labels?.[0] ?? ''} onChange={(v) => set({ labels: [v, s.labels?.[1] ?? ''] })} /></Field>
              <Field label="High label"><Text value={s.labels?.[1] ?? ''} onChange={(v) => set({ labels: [s.labels?.[0] ?? '', v] })} /></Field>
            </div>
          </>
        )}
        {(s.type === 'wordcloud' || s.type === 'ideas') && <Field label={s.type === 'ideas' ? 'Ideas per person' : 'Words per person'}><Num value={s.limit ?? 3} min={1} max={20} step={1} onChange={(limit) => set({ limit })} /></Field>}
        {s.type === 'ideas' && <Check value={!!s.voting} onChange={(voting) => set({ voting })} label="Visitors can vote for ideas" />}
        {s.type === 'spinner' && (
          <>
            <Section title="Entries (empty = everyone who joined)">{list(s.entries ?? [], (entries) => set({ entries }), 'entry')}</Section>
            <Check value={!!s.removeWinner} onChange={(removeWinner) => set({ removeWinner })} label="Remove each winner from the wheel" />
          </>
        )}
        <Section title="Time limit and points">
          {s.type !== 'content' && s.type !== 'qa' && s.type !== 'spinner' && <Field label="Time limit (seconds, 0 = none)"><Num value={s.seconds} min={0} max={600} step={5} onChange={(seconds) => set({ seconds })} /></Field>}
          {scored(s) && (
            <>
              <Check value={s.fast ?? p.deck.settings.speedBonus} onChange={(fast) => set({ fast })} label="Faster answers get more points" />
              <div class="grid2">
                <Field label={(s.fast ?? p.deck.settings.speedBonus) ? 'Max points' : 'Points'}><Num value={s.points} min={0} max={10000} step={100} onChange={(points) => set({ points })} /></Field>
                {(s.fast ?? p.deck.settings.speedBonus) && <Field label="Min points"><Num value={s.minPoints ?? Math.round(s.points / 2)} min={0} max={s.points} step={50} onChange={(minPoints) => set({ minPoints })} /></Field>}
              </div>
            </>
          )}
          {!scored(s) && ['poll', 'wordcloud', 'scale', 'ranking'].includes(s.type) && <Check value={s.live !== false} onChange={(live) => set({ live })} label="Show results while answers come in" />}
        </Section>
        {scored(s) && <Field label="Explanation (shown with the answer)"><Text value={s.explanation ?? ''} onChange={(explanation) => set({ explanation })} multiline /></Field>}
        <Field label="Presenter notes (only on the console)"><Text value={s.notes ?? ''} onChange={(notes) => set({ notes })} multiline /></Field>
      </div>
    </div>
  );
}

function PinTarget(p: { slide: Slide; onChange: (t: [number, number, number]) => void }) {
  const t = p.slide.target ?? [0.5, 0.5, 0.06];
  const src = p.slide.image ? url(p.slide.image) : '';
  if (!src) return <p class="hint" style={{ color: 'var(--orange)' }}>Choose a picture, then click the right spot on it.</p>;
  return (
    <Section title="Right spot (click on the picture)">
      <div style={{ position: 'relative', display: 'inline-block', maxWidth: '100%' }} onClick={(e) => {
        const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
        p.onChange([Math.round(((e.clientX - r.left) / r.width) * 1000) / 1000, Math.round(((e.clientY - r.top) / r.height) * 1000) / 1000, t[2]]);
      }}>
        <img src={src} style={{ maxWidth: '100%', display: 'block', borderRadius: '6px', cursor: 'crosshair' }} />
        <div style={{ position: 'absolute', left: `${t[0] * 100}%`, top: `${t[1] * 100}%`, width: `${t[2] * 200}%`, aspectRatio: '1', transform: 'translate(-50%, -50%)', border: '2px solid var(--green)', borderRadius: '50%', background: '#3fb95033', pointerEvents: 'none' }} />
      </div>
      <Field label="Tolerance (radius, part of the picture width)"><Num value={t[2]} min={0.005} max={0.5} step={0.005} onChange={(r) => p.onChange([t[0], t[1], r])} /></Field>
    </Section>
  );
}

function DeckSettings(p: { deck: Deck; onClose: () => void }) {
  const k = p.deck;
  const set = (patch: Partial<Deck['settings']>) => update((x) => Object.assign(x.audience.decks.find((y) => y.id === k.id)!.settings, patch), `decks-${k.id}-${Object.keys(patch).join()}`);
  const st = k.settings;
  return (
    <Modal title="Deck settings" onClose={p.onClose}>
      <Field label="Leaderboard"><Select value={st.leaderboard} onChange={(leaderboard) => set({ leaderboard })} options={[['each', 'After each quiz question'], ['end', 'Only at the end'], ['never', 'Never']]} /></Field>
      <Check value={st.speedBonus} onChange={(speedBonus) => set({ speedBonus })} label="Faster answers get more points (new quiz slides; each slide can change it)" />
      <Check value={st.selfPaced} onChange={(selfPaced) => set({ selfPaced })} label="Self-paced: everyone moves through the slides on their own (exhibit kiosks, homework)" />
      <Check value={st.anonymous} onChange={(anonymous) => set({ anonymous })} label="Anonymous (no names asked)" />
      <Check value={st.reactions} onChange={(reactions) => set({ reactions })} label="Emoji reactions" />
      <Check value={st.qa} onChange={(qa) => set({ qa })} label="Visitors can ask questions at any time (moderated)" />
      <Field label="Teams (comma-separated; empty = no teams)"><Text value={st.teams.join(', ')} onChange={(v) => set({ teams: v.split(',').map((x) => x.trim()).filter(Boolean) })} placeholder="Red, Blue, Green" /></Field>
      <Field label="Theme"><Select value={st.theme} onChange={(theme) => set({ theme })} options={THEME_LIST.map(([id, name]) => [id, name] as [DeckTheme, string])} /></Field>
      <Section title="Scoring">
        <Check value={!!st.partial} onChange={(partial) => set({ partial })} label="Partly right answers earn part of the points (multiple choice, order, match, sort)" />
        <Check value={!!st.streak} onChange={(streak) => set({ streak })} label="Streaks: right answers in a row earn a bonus" />
        {st.streak && <Field label="Bonus per answer in a row"><Num value={st.streakBonus ?? 100} min={10} max={1000} step={10} onChange={(streakBonus) => set({ streakBonus })} /></Field>}
      </Section>
      <Section title="Joining">
        <JoinFormEditor fields={st.joinForm ?? []} onChange={(joinForm) => set({ joinForm })} />
      </Section>
      <Section title="Friendly words">
        <Field label="Offensive words in names, word clouds, ideas and questions">
          <Select value={st.profanity ?? 'mask'} onChange={(profanity) => set({ profanity })} options={[['mask', 'Mask them (f***)'], ['hide', 'Refuse them'], ['off', 'Let them through']]} />
        </Field>
        <Field label="More words to block (comma-separated)"><Text value={(st.blocked ?? []).join(', ')} onChange={(v) => set({ blocked: v.split(',').map((x) => x.trim()).filter(Boolean) })} placeholder="nicknames, rival team…" /></Field>
      </Section>
      <Section title="Music on the big screen">
        <Field label="While people join"><AssetPicker value={st.music?.lobby ?? ''} kind="audio" onChange={(lobby) => set({ music: { ...st.music, lobby } })} /></Field>
        <Field label="While a question is open"><AssetPicker value={st.music?.questions ?? ''} kind="audio" onChange={(questions) => set({ music: { ...st.music, questions } })} /></Field>
        <Field label="On the leaderboard"><AssetPicker value={st.music?.leaderboard ?? ''} kind="audio" onChange={(leaderboard) => set({ music: { ...st.music, leaderboard } })} /></Field>
        <Field label={`Volume: ${Math.round((st.music?.volume ?? 0.5) * 100)} %`}><Range value={st.music?.volume ?? 0.5} min={0} max={1} step={0.05} onChange={(volume) => set({ music: { ...st.music, volume } })} /></Field>
      </Section>
    </Modal>
  );
}

/** The questions asked when people join (besides name, team and avatar). */
function JoinFormEditor(p: { fields: JoinField[]; onChange: (f: JoinField[]) => void }) {
  const f = p.fields;
  const put = (i: number, patch: Partial<JoinField>) => p.onChange(f.map((x, k) => (k === i ? { ...x, ...patch } : x)));
  return (
    <div class="col" style={{ gap: '6px' }}>
      {!f.length && <div class="small muted">Only a name (and a team, with teams). Add questions such as school, class or age group.</div>}
      {f.map((x, i) => (
        <div key={x.id} class="aud-join-field">
          <div class="row">
            <div class="grow"><Text value={x.label} onChange={(label) => put(i, { label })} placeholder="School" /></div>
            <Select value={x.kind} onChange={(kind) => put(i, { kind, options: kind === 'choice' ? x.options ?? ['', ''] : undefined })} options={[['text', 'Text'], ['choice', 'Choice'], ['number', 'Number'], ['email', 'Email']]} />
            <Check value={!!x.required} onChange={(required) => put(i, { required })} label="Required" />
            <button class="icon ghost danger" title="Remove" onClick={() => p.onChange(f.filter((_, k) => k !== i))}>✕</button>
          </div>
          {x.kind === 'choice' && <Text value={(x.options ?? []).join(', ')} onChange={(v) => put(i, { options: v.split(',').map((o) => o.trim()).filter(Boolean) })} placeholder="Under 12, 12–18, Adult" />}
        </div>
      ))}
      <button class="small" onClick={() => p.onChange([...f, { id: newId('jf'), label: '', kind: 'text' }])}>＋ Add a question</button>
    </div>
  );
}

/** Saves a deck as a PowerPoint file. */
async function exportPptx(k: Deck) {
  try {
    const assets = doc.value?.assets ?? {};
    const blob = await deckToPptx(k, async (id) => {
      const a = assets[id];
      const ext = /\.(png)$/i.test(a?.path ?? '') ? 'png' : /\.(jpe?g)$/i.test(a?.path ?? '') ? 'jpeg' : /\.(gif)$/i.test(a?.path ?? '') ? 'gif' : '';
      if (!a || !ext) return null;
      const r = await fetch(assetUrl(a));
      return r.ok ? { data: new Uint8Array(await r.arrayBuffer()), ext: ext as 'png' | 'jpeg' | 'gif' } : null;
    });
    const path = await saveFile(`${k.title.replace(/[^\p{L}\p{N} ._-]+/gu, '').trim() || 'deck'}.pptx`, blob, [{ name: 'PowerPoint', ext: ['pptx'] }], 'Save as PowerPoint');
    if (path) toast(`Saved ${path}`, 'ok');
  } catch (e) {
    errorToast(e);
  }
}

/** Questions on a topic from a language model running on this computer (Ollama). */
function AiModal(p: { onClose: () => void; onSlides: (s: Slide[]) => void }) {
  const [models, setModels] = useState<string[] | null>(null);
  const [problem, setProblem] = useState('');
  const [model, setModel] = useState('');
  const [topic, setTopic] = useState('');
  const [count, setCount] = useState(5);
  const [kinds, setKinds] = useState<string[]>(['choice', 'truefalse']);
  const [level, setLevel] = useState('visitors aged 12 and up');
  const [language, setLanguage] = useState('English');
  const [seconds, setSeconds] = useState(20);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api('/api/aud/ai/models').then((r) => { setModels(r.models ?? []); setModel(r.models?.[0] ?? ''); setProblem(r.error ?? ''); }).catch((e) => { setModels([]); setProblem(String(e?.message ?? e)); });
  }, []);
  const go = async () => {
    setBusy(true);
    try {
      const r = await api('/api/aud/ai/generate', { topic, count, kinds, level, language, model, seconds });
      p.onSlides((r.slides ?? []).map((x: Slide) => ({ ...x, id: newId('Q') })));
    } catch (e) {
      errorToast(e);
    } finally {
      setBusy(false);
    }
  };
  const KINDS: [string, string][] = [['choice', 'Multiple choice'], ['truefalse', 'True or false'], ['multi', 'Several right answers'], ['type', 'Type the answer'], ['number', 'A number']];
  return (
    <Modal title="Write questions with a local language model" onClose={p.onClose} actions={<><button onClick={p.onClose}>Cancel</button><button class="primary" disabled={busy || !models?.length || topic.trim().length < 3} onClick={go}>{busy ? 'Writing…' : 'Write them'}</button></>}>
      <p class="small muted">Uses Ollama on this computer: nothing is sent anywhere. Check every question before a session: language models make mistakes.</p>
      {models === null && <p class="muted">Looking for Ollama…</p>}
      {problem && <div class="card" style={{ borderColor: 'var(--yellow)' }}>{problem}</div>}
      {models && models.length > 0 && (
        <>
          <Field label="Model"><Select value={model} onChange={setModel} options={models.map((m) => [m, m] as [string, string])} /></Field>
          <Field label="About"><Text value={topic} onChange={setTopic} placeholder="the water cycle, for a monsoon gallery" multiline live /></Field>
          <div class="row">
            <Field label="How many"><Num value={count} min={1} max={20} step={1} onChange={setCount} /></Field>
            <Field label="Seconds each"><Num value={seconds} min={0} max={120} step={5} onChange={setSeconds} /></Field>
          </div>
          <Field label="Kinds of question">
            <div class="row" style={{ flexWrap: 'wrap', gap: '8px' }}>{KINDS.map(([id, label]) => <Check key={id} value={kinds.includes(id)} onChange={(on) => setKinds(on ? [...kinds, id] : kinds.filter((x) => x !== id))} label={label} />)}</div>
          </Field>
          <div class="row">
            <Field label="For"><Text value={level} onChange={setLevel} live /></Field>
            <Field label="Language"><Text value={language} onChange={setLanguage} live /></Field>
          </div>
        </>
      )}
    </Modal>
  );
}

function ImportModal(p: { onClose: () => void; onSlides: (s: Slide[]) => void }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState('');
  const fileInput = useRef<HTMLInputElement>(null);
  const fromFile = async (f: File) => {
    try {
      if (/\.pptx$/i.test(f.name)) {
        setBusy('Reading the presentation…');
        p.onSlides(await importPptx(f, (i, n) => setBusy(`Slide ${i} of ${n}…`)));
      } else if (/\.pdf$/i.test(f.name)) {
        setBusy('Uploading the PDF…');
        const [pdf] = await importFiles([f]);
        if (pdf) p.onSlides(await importPdf(pdf, (i, n) => setBusy(`Page ${i} of ${n}…`)));
      } else {
        const t = await f.text();
        const slides = /\.csv$/i.test(f.name) ? importCsv(t) : importAiken(t);
        if (!slides.length) throw new Error('No questions found in that file');
        p.onSlides(slides);
      }
    } catch (e) {
      errorToast(e);
    }
    setBusy('');
  };
  return (
    <Modal title="Import slides" onClose={p.onClose} wide actions={<>
      <button onClick={p.onClose}>Cancel</button>
      <button class="primary" disabled={!text.trim()} onClick={() => { const s = importAiken(text); if (s.length) p.onSlides(s); else toast('No questions found: use the format shown', 'warn'); }}>Add questions</button>
    </>}>
      <div class="row" style={{ marginBottom: '8px' }}>
        <button onClick={() => fileInput.current?.click()}>Choose a file…</button>
        <span class="small muted">PowerPoint (.pptx), PDF, Aiken quiz (.txt) or CSV</span>
        <input ref={fileInput} type="file" accept=".pptx,.pdf,.txt,.csv,.aiken" style={{ display: 'none' }} onChange={(e) => e.currentTarget.files?.[0] && fromFile(e.currentTarget.files[0])} />
      </div>
      {busy && <div class="pill yellow">{busy}</div>}
      <Field label="Or paste questions (Aiken format)">
        <textarea rows={12} style={{ fontFamily: 'var(--mono)' }} value={text} onInput={(e) => setText(e.currentTarget.value)}
          placeholder={'Which planet is the largest?\nA. Earth\nB. Jupiter\nC. Mars\nANSWER: B\n\nWhich are noble gases?\nA. Neon\nB. Oxygen\nC. Argon\nANSWER: A, C'} />
      </Field>
      <p class="hint">CSV columns: <code>type, title, options, correct, seconds, points</code> — options separated by <code>|</code>.</p>
    </Modal>
  );
}

// ---------------------------------------------------------------- running a session

function RunPanel(p: { deck?: Deck }) {
  const d = doc.value!;
  const aud = coreState.value.aud;
  const [addresses, setAddresses] = useState<string[]>([]);
  const [address, setAddress] = useState('');
  const [sessions, setSessions] = useState<any[]>([]);
  const [deckId, setDeckId] = useState(p.deck?.id ?? d.audience.decks[0]?.id ?? '');
  useEffect(() => {
    api('/api/info').then((r) => { setAddresses(r.addresses ?? []); setAddress((r.addresses ?? [])[0] ?? ''); }).catch(() => {});
    api('/api/aud/sessions').then((r) => setSessions(r.sessions ?? [])).catch(() => {});
  }, [aud?.active]);
  if (aud?.active) return <Presenter />;
  const deck = d.audience.decks.find((x) => x.id === deckId);
  const start = async (resume = '') => {
    try {
      await api('/api/aud/start', resume ? { resume, address } : { deck, address });
    } catch (e) {
      errorToast(e);
    }
  };
  return (
    <div class="scroll" style={{ height: '100%', padding: '20px' }}>
      <div style={{ maxWidth: '720px', margin: '0 auto' }}>
        <h2>Start a live session</h2>
        {!d.audience.decks.length ? <Empty>Make a deck first (Slides).</Empty> : (
          <div class="card">
            <Field label="Deck"><Select value={deckId} onChange={setDeckId} options={d.audience.decks.map((x) => [x.id, `${x.title} (${x.slides.length} slides)`] as [string, string])} /></Field>
            <Field label="Phones join through this address" hint="Choose the address of this computer on the museum Wi-Fi">
              <Select value={address} onChange={setAddress} options={addresses.length ? addresses.map((a) => [a, a] as [string, string]) : [['', 'No network found — phones cannot join']]} />
            </Field>
            <p class="hint">Phones and this computer must be on the same Wi-Fi or network. Nothing goes to the internet. Answers are saved continuously, so a session survives a restart.</p>
            <button class="primary" disabled={!deck?.slides.length} onClick={() => start()}>▶ Start session</button>
          </div>
        )}
        {sessions.length > 0 && (
          <Section title="Earlier sessions">
            <div class="list">
              {sessions.slice(0, 20).map((x) => (
                <div key={x.file} class="item">
                  <span class="grow small">{x.file.replace(/\.sqlite$/, '')}</span>
                  <button class="small" onClick={async () => { if (await confirmBox('Resume this session?', 'Its code and results come back; phones can rejoin.', 'Resume')) start(x.file); }}>Resume</button>
                </div>
              ))}
            </div>
          </Section>
        )}
        <Section title="Show the board elsewhere" open={false}>
          <p class="hint">The board window (<code>/board</code>) can go on any screen. Inside exhibits, the “Live audience board” layer shows the session on monitors and projectors, even blended or mapped.</p>
          <button class="small" onClick={async () => { const n = await promptBox('Open the board in a browser', `${location.origin}/board`, 'Any browser on this network can open this address (add ?view=join, ?view=leaderboard or ?view=qa).'); void n; }}>Board address…</button>
        </Section>
      </div>
    </div>
  );
}

export { dialog };
