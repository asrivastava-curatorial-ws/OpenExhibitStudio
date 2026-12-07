// Live audience: decks of quiz, poll and content slides that visitors answer on their phones over
// the museum network (AhaSlides-style), and the presenter console when a session runs.

import { useEffect, useRef, useState } from 'preact/hooks';
import type { Deck, Slide, SlideType } from '../shared/model';
import { clone, newId } from '../shared/model';
import { makeDeck, makeSlide } from '../shared/defs';
import { doc, update, coreState } from './state';
import { SLIDE_TYPES, SLIDE_TYPE, previewState, scored } from '../audience/common';
import { Presenter } from '../audience/presenter';
import { paintBoard } from '../engine/board';
import { AssetPicker } from './inspector';
import { importAiken, importCsv, importPptx, importPdf } from './deck-import';
import { importFiles } from './media-import';
import { api, assetUrl, dialog } from '../shared/api';
import { Field, Num, Select, Check, Text, Section, Empty, Modal, Tabs, confirmBox, promptBox, toast, errorToast } from '../ui/kit';

const url = (id: string) => assetUrl(doc.value?.assets[id]);

export function AudienceWorkspace() {
  const d = doc.value!;
  const aud = coreState.value.aud;
  const [deckId, setDeckId] = useState(d.audience.decks[0]?.id ?? '');
  const [mode, setMode] = useState<'edit' | 'run'>(aud?.active ? 'run' : 'edit');
  useEffect(() => { if (aud?.active) setMode('run'); }, [aud?.active]);
  const deck = d.audience.decks.find((x) => x.id === deckId);
  return (
    <div class="col" style={{ height: '100%', gap: 0 }}>
      <div class="row" style={{ padding: '6px 10px', borderBottom: '1px solid var(--border)', background: 'var(--bg2)' }}>
        <Tabs value={mode} onChange={setMode} tabs={[['edit', 'Slides'], ['run', aud?.active ? '● Live session' : 'Run a session']]} />
        <span class="spacer" />
        {aud?.active && <span class="pill green">Live · code {aud.code} · {aud.count} 👤</span>}
      </div>
      <div style={{ flex: 1, minHeight: 0 }}>
        {mode === 'edit' ? (
          <div style={{ display: 'grid', gridTemplateColumns: '230px 270px 1fr', height: '100%' }}>
            <Decks deckId={deckId} setDeckId={setDeckId} />
            {deck ? <DeckEditor key={deck.id} deck={deck} /> : <div style={{ gridColumn: 'span 2', display: 'grid', placeItems: 'center' }}><Empty>Make a deck: quizzes with leaderboards, polls, word clouds, scales, brainstorms and Q&A. Visitors join by scanning a QR code on the museum Wi-Fi — no app, no internet.</Empty></div>}
          </div>
        ) : <RunPanel deck={deck} />}
      </div>
    </div>
  );
}

function Decks(p: { deckId: string; setDeckId: (id: string) => void }) {
  const d = doc.value!;
  return (
    <div class="scroll" style={{ borderRight: '1px solid var(--border)', background: 'var(--bg2)', padding: '10px', minHeight: 0 }}>
      <div class="row"><h3 class="grow" style={{ margin: 0 }}>Decks</h3><button class="small primary" onClick={() => { const k = makeDeck(`Deck ${d.audience.decks.length + 1}`); update((x) => void x.audience.decks.push(k)); p.setDeckId(k.id); }}>＋ Deck</button></div>
      <div class="list" style={{ marginTop: '8px' }}>
        {d.audience.decks.map((k) => (
          <div key={k.id} class={`item${k.id === p.deckId ? ' selected' : ''}`} onClick={() => p.setDeckId(k.id)}>
            <span class="grow">{k.title}</span><span class="small muted">{k.slides.length}</span>
            <span class="actions">
              <button class="icon ghost" title="Duplicate" onClick={(e) => { e.stopPropagation(); const c = clone(k); c.id = newId('K'); c.title = `${k.title} copy`; c.slides = c.slides.map((s) => ({ ...s, id: newId('Q') })); update((x) => void x.audience.decks.push(c)); }}>⧉</button>
              <button class="icon ghost danger" title="Delete" onClick={async (e) => { e.stopPropagation(); if (await confirmBox(`Delete ${k.title}?`, '', 'Delete', true)) update((x) => void (x.audience.decks = x.audience.decks.filter((y) => y.id !== k.id))); }}>✕</button>
            </span>
          </div>
        ))}
      </div>
      <p class="hint" style={{ marginTop: '12px' }}>A board layer (Live audience board) shows the running session inside any scene — on a monitor, a projector or a blended wall.</p>
    </div>
  );
}

function DeckEditor(p: { deck: Deck }) {
  const k = p.deck;
  const [sel, setSel] = useState(k.slides[0]?.id ?? '');
  const [adding, setAdding] = useState(false);
  const [importing, setImporting] = useState(false);
  const [settings, setSettings] = useState(false);
  const setDeck = (fn: (x: Deck) => void, key = '') => update((x) => fn(x.audience.decks.find((y) => y.id === k.id)!), key || `deck-${k.id}`);
  const slide = k.slides.find((s) => s.id === sel);
  const index = k.slides.findIndex((s) => s.id === sel);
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
    <>
      <div class="col" style={{ borderRight: '1px solid var(--border)', minHeight: 0, gap: 0 }}>
        <div style={{ padding: '10px', borderBottom: '1px solid var(--border)' }}>
          <Text value={k.title} onChange={(title) => setDeck((x) => void (x.title = title))} />
          <div class="row" style={{ marginTop: '6px' }}>
            <button class="small primary" onClick={() => setAdding(true)}>＋ Slide</button>
            <button class="small" onClick={() => setImporting(true)}>Import…</button>
            <button class="small" onClick={() => setSettings(true)}>Settings</button>
          </div>
        </div>
        <div class="scroll" style={{ flex: 1, padding: '6px' }}>
          {k.slides.map((s, i) => (
            <div key={s.id} class={`item${s.id === sel ? ' selected' : ''}`} draggable onDragStart={() => (dragFrom.current = i)} onDragOver={(e) => e.preventDefault()} onDrop={() => { if (dragFrom.current >= 0 && dragFrom.current !== i) move(dragFrom.current, i - dragFrom.current); dragFrom.current = -1; }}
              onClick={() => setSel(s.id)} style={{ alignItems: 'start', padding: '6px' }}>
              <span class="small muted" style={{ width: '22px' }}>{i + 1}</span>
              <span style={{ width: '20px' }} title={SLIDE_TYPE[s.type]?.label}>{SLIDE_TYPE[s.type]?.icon}</span>
              <span class="grow small" style={{ overflow: 'hidden', textOverflow: 'ellipsis', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical' } as any}>{s.title || <i class="muted">{SLIDE_TYPE[s.type]?.label}</i>}</span>
              <span class="actions">
                <button class="icon ghost" title="Duplicate" onClick={(e) => { e.stopPropagation(); const c = { ...clone(s), id: newId('Q') }; setDeck((x) => void x.slides.splice(i + 1, 0, c)); }}>⧉</button>
                <button class="icon ghost danger" title="Delete" onClick={(e) => { e.stopPropagation(); setDeck((x) => void x.slides.splice(i, 1)); }}>✕</button>
              </span>
            </div>
          ))}
          {!k.slides.length && <Empty>No slides yet.</Empty>}
        </div>
      </div>
      <div class="scroll" style={{ minHeight: 0, padding: '12px' }}>
        {slide ? <SlideEditor key={slide.id} deck={k} slide={slide} index={index} /> : <Empty>Select a slide.</Empty>}
      </div>
      {adding && (
        <Modal title="Add a slide" onClose={() => setAdding(false)} wide>
          {(['Quiz', 'Opinion', 'Present'] as const).map((g) => (
            <div key={g} style={{ marginBottom: '10px' }}>
              <h3>{g === 'Quiz' ? 'Quiz (scored)' : g === 'Opinion' ? 'Opinion & discussion' : 'Present'}</h3>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(190px, 1fr))', gap: '6px' }}>
                {SLIDE_TYPES.filter((t) => t.group === g).map((t) => (
                  <button key={t.type} class="card" style={{ textAlign: 'left', whiteSpace: 'normal', cursor: 'pointer' }} onClick={() => add(t.type)}>
                    <div><span style={{ fontSize: '18px', marginRight: '6px' }}>{t.icon}</span><b>{t.label}</b></div>
                    <div class="small muted">{t.help}</div>
                  </button>
                ))}
              </div>
            </div>
          ))}
        </Modal>
      )}
      {importing && <ImportModal onClose={() => setImporting(false)} onSlides={(slides) => { setDeck((x) => void x.slides.push(...slides)); setImporting(false); if (slides[0]) setSel(slides[0].id); toast(`${slides.length} slides added`, 'ok'); }} />}
      {settings && <DeckSettings deck={k} onClose={() => setSettings(false)} />}
    </>
  );
}

function SlidePreview(p: { deck: Deck; index: number }) {
  const c = useRef<HTMLCanvasElement>(null);
  const [phase, setPhase] = useState<'lobby' | 'open' | 'reveal'>('open');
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
      paintBoard(el.getContext('2d')!, el.width, el.height, state, { now: performance.now() });
    };
    paint();
    return () => cancelAnimationFrame(raf);
  }, [p.deck, p.index, phase]);
  return (
    <div>
      <canvas ref={c} style={{ width: '100%', aspectRatio: '16 / 9', borderRadius: '8px', border: '1px solid var(--border)' }} />
      <div class="row small" style={{ marginTop: '4px' }}>
        <span class="muted">Board preview</span><span class="spacer" />
        <Tabs value={phase} onChange={setPhase} tabs={[['lobby', 'Join screen'], ['open', 'Question'], ['reveal', 'Results']]} />
      </div>
    </div>
  );
}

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
    <div style={{ display: 'grid', gridTemplateColumns: 'minmax(320px, 1fr) minmax(320px, 1fr)', gap: '16px' }}>
      <div>
        <div class="row" style={{ marginBottom: '8px' }}>
          <span class="pill blue">{t?.icon} {t?.label}</span>
          <Select value={s.type} onChange={(type) => set({ ...makeSlide(type), id: s.id, title: s.title, image: s.image })} options={SLIDE_TYPES.map((x) => [x.type, `Change to: ${x.label}`] as [SlideType, string])} />
        </div>
        <Field label={s.type === 'content' ? 'Title' : 'Question'}><Text value={s.title} onChange={(title) => set({ title })} multiline /></Field>
        {(s.type === 'content' || s.body) && <Field label="Text"><Text value={s.body ?? ''} onChange={(body) => set({ body })} multiline /></Field>}
        <Field label={s.type === 'pin' ? 'Picture to pin on (required)' : 'Picture'}><AssetPicker value={s.image ?? ''} kind="image" onChange={(image) => set({ image })} /></Field>
        {s.type === 'content' && <Field label="Layout"><Select value={s.layout ?? 'title'} onChange={(layout) => set({ layout })} options={[['title', 'Title'], ['statement', 'Statement'], ['text-image', 'Text and picture'], ['image', 'Full picture']]} /></Field>}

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
        <Section title="Timing and points">
          <div class="grid3">
            {s.type !== 'content' && s.type !== 'qa' && s.type !== 'spinner' && <Field label="Time limit (s, 0 = none)"><Num value={s.seconds} min={0} max={600} step={5} onChange={(seconds) => set({ seconds })} /></Field>}
            {scored(s) && <Field label="Points"><Num value={s.points} min={0} max={10000} step={100} onChange={(points) => set({ points })} /></Field>}
          </div>
          {!scored(s) && ['poll', 'wordcloud', 'scale', 'ranking'].includes(s.type) && <Check value={s.live !== false} onChange={(live) => set({ live })} label="Show results while answers come in" />}
        </Section>
        {scored(s) && <Field label="Explanation (shown with the answer)"><Text value={s.explanation ?? ''} onChange={(explanation) => set({ explanation })} multiline /></Field>}
        <Field label="Presenter notes (only on the console)"><Text value={s.notes ?? ''} onChange={(notes) => set({ notes })} multiline /></Field>
      </div>
      <div>
        <SlidePreview deck={p.deck} index={p.index} />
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
      <Check value={st.speedBonus} onChange={(speedBonus) => set({ speedBonus })} label="Faster answers score more (down to half points)" />
      <Check value={st.selfPaced} onChange={(selfPaced) => set({ selfPaced })} label="Self-paced: everyone moves through the slides on their own (exhibit kiosks, homework)" />
      <Check value={st.anonymous} onChange={(anonymous) => set({ anonymous })} label="Anonymous (no names asked)" />
      <Check value={st.reactions} onChange={(reactions) => set({ reactions })} label="Emoji reactions" />
      <Check value={st.qa} onChange={(qa) => set({ qa })} label="Visitors can ask questions at any time (moderated)" />
      <Field label="Teams (comma-separated; empty = no teams)"><Text value={st.teams.join(', ')} onChange={(v) => set({ teams: v.split(',').map((x) => x.trim()).filter(Boolean) })} placeholder="Red, Blue, Green" /></Field>
      <Field label="Board theme"><Select value={st.theme} onChange={(theme) => set({ theme })} options={[['dark', 'Dark'], ['light', 'Light']]} /></Field>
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
