// The presenter console: the board as the audience sees it, one big "Next" that does the next
// sensible step, timers, answers, participants, Q&A and idea moderation, the spinner and exports.

import { useEffect, useRef, useState } from 'preact/hooks';
import { AudSocket, secondsLeft } from './socket';
import { SLIDE_TYPE, scored } from './common';
import { paintBoard } from '../engine/board';
import { Tabs, confirmBox, errorToast, toast } from '../ui/kit';
import { api, dialog, inApp, openWindow, printHtml } from '../shared/api';
import { reportHtml } from './report';

export function Presenter(p: { onStopped?: () => void; compact?: boolean }) {
  const [view, setView] = useState<any>(null);
  const [connected, setConnected] = useState(false);
  const [tab, setTab] = useState<'people' | 'qa' | 'ideas' | 'scores'>('people');
  const sock = useRef<AudSocket | null>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const viewRef = useRef<any>(null);
  viewRef.current = view;
  const [, tick] = useState(0);

  useEffect(() => {
    const s = new AudSocket('/ws/aud/host', (m) => {
      if (m.t === 'host') setView(m.view);
      else if (m.t === 'error') toast(m.error, 'error');
      else if (m.t === 'result' && m.result?.winner) toast(`🎉 ${m.result.winner}`, 'ok', 6000);
    }, undefined, setConnected);
    sock.current = s;
    let raf = 0;
    const paint = () => {
      raf = requestAnimationFrame(paint);
      const c = canvas.current;
      if (!c) return;
      const w = c.clientWidth, h = c.clientHeight;
      if (!w || !h) return;
      const dpr = Math.min(2, devicePixelRatio || 1);
      if (c.width !== Math.round(w * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); }
      const ctx = c.getContext('2d')!;
      paintBoard(ctx, c.width, c.height, viewRef.current, { now: s.clock.now(), music: false });
    };
    paint();
    const t = setInterval(() => tick((x) => x + 1), 250);
    return () => { cancelAnimationFrame(raf); clearInterval(t); s.close(); };
  }, []);

  const cmd = (c: string, extra: any = {}) => sock.current?.send({ cmd: c, ...extra });

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest?.('input,textarea,select')) return;
      if (e.key === ' ' || e.key === 'ArrowRight' || e.key === 'PageDown') { e.preventDefault(); cmd('next'); }
      else if (e.key === 'ArrowLeft' || e.key === 'PageUp') cmd('previous');
      else if (e.key === 'r') cmd('reveal');
      else if (e.key === 'l') cmd('leaderboard');
      else if (e.key === 'p') cmd('pause');
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, []);

  if (!view) return <div class="empty">{connected ? 'Loading…' : 'Connecting to the live session…'}</div>;
  if (!view.active) return <div class="empty">No live session is running.</div>;

  const slide = view.slide;
  const deckSlide = view.deck?.slides?.[view.index];
  const now = sock.current?.clock.now() ?? 0;
  const left = secondsLeft(view, now);
  const nextLabel = view.phase === 'lobby' ? 'Start' : view.phase === 'end' ? 'Finished' :
    (view.phase === 'open' || view.phase === 'closed') && slide && !['content', 'spinner', 'qa'].includes(slide.type) ? 'Show results' :
    view.phase === 'reveal' && slide && scored(slide) && view.deck?.settings?.leaderboard === 'each' ? 'Leaderboard' :
    view.index + 1 < view.total ? 'Next slide' : 'Finish';
  const res = view.results ?? {};
  return (
    <div class="col" style={{ height: '100%', gap: 0 }}>
      <div class="row" style={{ padding: '8px 10px', borderBottom: '1px solid var(--border)', background: 'var(--bg2)', flexWrap: 'wrap' }}>
        <b>{view.title}</b>
        <span class="pill blue" style={{ fontFamily: 'var(--mono)', fontSize: '14px' }}>{String(view.code).replace(/(\d{3})(\d{3})/, '$1 $2')}</span>
        <code class="small">{view.join}</code>
        <span class="pill">{view.count} 👤</span>
        {!connected && <span class="pill red">reconnecting…</span>}
        <span class="spacer" />
        <button class="small" onClick={() => openWindow('/board', { title: 'Live audience board', width: 1280, height: 720, label: 'oex-board' }).catch(errorToast)}>Open board window</button>
        <ExportButton kind="answers" code={view.code} label="Answers CSV" />
        <ExportButton kind="summary" code={view.code} label="Summary CSV" />
        <button class="small" title="A printable report of the session (print it to PDF)" onClick={async () => { try { printHtml(reportHtml(await api('/api/aud/report')), `${view.title} — report`); } catch (e) { errorToast(e); } }}>Report…</button>
        <button class="small" onClick={() => cmd('lock')}>{view.locked ? 'Open joining' : 'Close joining'}</button>
        <button class="small danger" onClick={async () => { if (await confirmBox('Stop the live session?', 'Phones see “session ended”. Results stay in the session file and can be resumed or exported later.', 'Stop', true)) { cmd('stop'); p.onStopped?.(); } }}>Stop session</button>
      </div>
      <div style={{ flex: 1, minHeight: 0, display: 'grid', gridTemplateColumns: p.compact ? '1fr' : '1fr 340px' }}>
        <div class="col" style={{ minWidth: 0, minHeight: 0, gap: 0 }}>
          <div style={{ flex: 1, minHeight: 0, padding: '10px', display: 'grid', placeItems: 'center' }}>
            <canvas ref={canvas} style={{ width: '100%', maxHeight: '100%', aspectRatio: '16 / 9', borderRadius: '8px', border: '1px solid var(--border)' }} />
          </div>
          <div class="row" style={{ padding: '8px 10px', borderTop: '1px solid var(--border)', flexWrap: 'wrap' }}>
            <button onClick={() => cmd('previous')} title="← / PageUp">◀ Back</button>
            <button class="primary" style={{ fontSize: '16px', padding: '8px 22px' }} disabled={view.phase === 'end'} onClick={() => cmd('next')} title="Space / → / PageDown">{nextLabel} ▶</button>
            {view.phase === 'open' && slide && !['content', 'spinner', 'qa'].includes(slide.type) && <button onClick={() => cmd('close')}>Stop answers</button>}
            {left != null && view.phase === 'open' && (
              <>
                <span class={`pill ${left < 5 ? 'red' : 'yellow'}`} style={{ fontFamily: 'var(--mono)' }}>{view.paused != null ? '❚❚ ' : ''}{Math.ceil(left)} s</span>
                <button class="small" onClick={() => cmd('pause')}>{view.paused != null ? 'Resume' : 'Pause'}</button>
                <button class="small" onClick={() => cmd('extend', { seconds: 10 })}>+10 s</button>
              </>
            )}
            {slide?.type === 'spinner' && <button class="primary" onClick={() => cmd('spin')}>Spin ◎</button>}
            <button class="small" onClick={() => cmd('leaderboard')}>Leaderboard</button>
            {view.phase !== 'end' && <button class="small" onClick={() => cmd('end')}>End</button>}
            <span class="spacer" />
            <span class="small muted">{view.phase === 'lobby' ? 'Waiting room' : `Slide ${view.index + 1} of ${view.total} · ${view.phase}`}{res.answered != null && slide && slide.type !== 'content' ? ` · ${res.answered}/${view.count} answered` : ''}</span>
          </div>
          <div class="row" style={{ padding: '6px 10px', gap: '4px', overflowX: 'auto', borderTop: '1px solid var(--border)' }}>
            {(view.deck?.slides ?? []).map((s: any, i: number) => (
              <button key={s.id} class={`small${i === view.index && view.phase !== 'lobby' ? ' primary' : ''}`} title={s.title} onClick={() => cmd('goto', { index: i })} style={{ flex: '0 0 auto', maxWidth: '150px', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {i + 1}. {SLIDE_TYPE[s.type]?.icon} {s.title || SLIDE_TYPE[s.type]?.label}
              </button>
            ))}
          </div>
        </div>
        {!p.compact && (
          <div class="col" style={{ borderLeft: '1px solid var(--border)', minHeight: 0, gap: 0 }}>
            <div class="scroll" style={{ padding: '10px', maxHeight: '40%', borderBottom: '1px solid var(--border)' }}>
              <h3 style={{ marginTop: 0 }}>{deckSlide?.title || '—'}</h3>
              {view.answer != null && <div class="small"><b>Answer:</b> {describeAnswer(deckSlide, view.answer)}</div>}
              {deckSlide?.explanation && <div class="small muted">{deckSlide.explanation}</div>}
              {deckSlide?.notes && <div class="card small" style={{ marginTop: '6px', whiteSpace: 'pre-wrap' }}>📝 {deckSlide.notes}</div>}
              {res.correctCount != null && <div class="small">✓ {res.correctCount} correct</div>}
            </div>
            <div style={{ padding: '6px 10px' }}>
              <Tabs value={tab} onChange={setTab} tabs={[['people', `People ${view.count}`], ['qa', `Q&A ${(view.qa ?? []).length}`], ['ideas', 'Ideas'], ['scores', 'Scores']]} />
            </div>
            <div class="scroll" style={{ flex: 1, padding: '0 10px 10px' }}>
              {tab === 'people' && (view.participants ?? []).map((x: any) => (
                <div key={x.id} class="row small" style={{ padding: '3px 0', borderBottom: '1px solid var(--bg3)' }}>
                  <span style={{ opacity: x.online ? 1 : 0.4 }}>{x.avatar}</span>
                  <span class="grow">{x.name}{x.team ? <span class="muted"> · {x.team}</span> : null}</span>
                  {x.answered && <span class="pill green">✓</span>}
                  <span class="muted" style={{ fontFamily: 'var(--mono)' }}>{Math.round(x.score)}</span>
                  <button class="icon ghost danger" title="Remove" onClick={async () => (await confirmBox(`Remove ${x.name}?`, 'Their answers are removed too.', 'Remove', true)) && cmd('kick', { id: x.id })}>✕</button>
                </div>
              ))}
              {tab === 'qa' && (view.qa ?? []).map((q: any) => (
                <div key={q.id} class="card small" style={{ marginBottom: '6px', opacity: q.hidden ? 0.5 : 1 }}>
                  <div>{q.text}</div>
                  <div class="row muted" style={{ marginTop: '4px' }}>
                    <span class="grow">{q.name} · ▲ {q.votes}{q.answered ? ' · answered' : ''}</span>
                    {!q.approved && <button class="small primary" onClick={() => cmd('qa', { id: q.id, action: 'approve' })}>Show</button>}
                    <button class="small" onClick={() => cmd('qa', { id: q.id, action: 'answered' })}>{q.answered ? 'Unmark' : 'Answered'}</button>
                    <button class="small" onClick={() => cmd('qa', { id: q.id, action: q.hidden ? 'show' : 'hide' })}>{q.hidden ? 'Unhide' : 'Hide'}</button>
                  </div>
                </div>
              ))}
              {tab === 'ideas' && (view.ideas ?? []).filter((i: any) => i.slide === deckSlide?.id).sort((a: any, b: any) => b.votes - a.votes).map((i: any) => (
                <div key={i.id} class="row small" style={{ padding: '3px 0', borderBottom: '1px solid var(--bg3)', opacity: i.hidden ? 0.5 : 1 }}>
                  <span class="grow">{i.text}</span><span class="muted">▲ {i.votes}</span>
                  <button class="small" onClick={() => cmd('idea', { id: i.id, action: i.hidden ? 'show' : 'hide' })}>{i.hidden ? 'Show' : 'Hide'}</button>
                </div>
              ))}
              {tab === 'scores' && (
                <>
                  {(view.leaderboard?.teams ?? []).length > 0 && (view.leaderboard.teams as any[]).map((t) => <div key={t.team} class="row small"><b class="grow">{t.team}</b><span>{t.members} 👤</span><span style={{ fontFamily: 'var(--mono)' }}>{Math.round(t.score)}</span></div>)}
                  {(view.leaderboard?.people ?? []).map((x: any) => <div key={x.name} class="row small"><span style={{ width: '28px' }}>{x.rank}.</span><span class="grow">{x.avatar} {x.name}</span><span style={{ fontFamily: 'var(--mono)' }}>{Math.round(x.score)}</span></div>)}
                  {view.phase !== 'end' && <button class="small" style={{ marginTop: '6px' }} onClick={async () => (await confirmBox('Ask this question again?', 'Answers and points for this slide are removed and it opens again.', 'Reset slide')) && cmd('reset-slide')}>Reset this slide</button>}
                </>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function describeAnswer(slide: any, a: any): string {
  if (!slide) return '';
  if (Array.isArray(a) && ['choice', 'multi', 'image-choice'].includes(slide.type)) return a.map((i: number) => slide.options?.[i]?.text ?? `#${i + 1}`).join(', ');
  if (slide.type === 'number') return `${a.answer}${a.tolerance ? ` ± ${a.tolerance}` : ''}`;
  if (slide.type === 'order') return (a as string[]).join(' → ');
  if (slide.type === 'match') return (a as [string, string][]).map(([l, r]) => `${l} = ${r}`).join('; ');
  if (slide.type === 'categorise') return (a as any[]).map((g) => `${g.name}: ${g.items.join(', ')}`).join(' · ');
  if (slide.type === 'pin') return 'the marked spot';
  return String(a);
}

/** CSV export: a download in a browser; inside the app a save dialog (downloads do nothing there). */
function ExportButton(p: { kind: 'answers' | 'summary'; code: string; label: string }) {
  if (!inApp()) return <a class="button small" href={`/api/aud/export/${p.kind}`} download>{p.label}</a>;
  const save = async () => {
    const [path] = await dialog({ kind: 'save', title: `Save the ${p.kind}`, name: `live-session-${p.code}-${p.kind}.csv`, filters: [{ name: 'CSV', ext: ['csv'] }] });
    if (!path) return;
    await api('/api/aud/export-file', { kind: p.kind, path });
    toast(`Saved ${path}`, 'ok');
  };
  return <button class="small" onClick={() => save().catch(errorToast)}>{p.label}</button>;
}
