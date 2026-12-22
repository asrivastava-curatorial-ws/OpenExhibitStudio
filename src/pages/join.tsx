// Visitors' phones: join a live session by QR code over the museum network and answer quizzes,
// polls, word clouds, scales, rankings, brainstorms and Q&A. No app, no account, no internet.

import '../styles/phone.css';
import { render } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { AudSocket, secondsLeft } from '../audience/socket';
import { AVATARS, REACTIONS } from '../audience/common';
import { TILE } from '../engine/board';

const SHAPES = ['▲', '◆', '●', '■', '★', '⬟', '⬢', '✚'];
const codeFromUrl = (location.pathname.match(/\/j\/(\d{6})/) ?? [])[1] ?? new URLSearchParams(location.search).get('code') ?? '';
const store = {
  get: (code: string) => { try { return JSON.parse(localStorage.getItem(`oex-aud-${code}`) ?? 'null'); } catch { return null; } },
  set: (code: string, v: any) => { try { localStorage.setItem(`oex-aud-${code}`, JSON.stringify(v)); } catch { /* private mode */ } },
  clear: (code: string) => { try { localStorage.removeItem(`oex-aud-${code}`); } catch { /* */ } },
};

function App() {
  const [code, setCode] = useState(codeFromUrl);
  const [info, setInfo] = useState<any>(null);
  const [joined, setJoined] = useState<boolean>(false);
  const [view, setView] = useState<any>(null);
  const [gone, setGone] = useState('');
  const [error, setError] = useState('');
  const [connected, setConnected] = useState(true);
  const sock = useRef<AudSocket | null>(null);
  const [, tick] = useState(0);

  useEffect(() => {
    fetch('/api/aud/info').then((r) => r.json()).then((i) => {
      setInfo(i);
      if (!code && i.active) setCode(i.code);
    }).catch(() => setInfo({ active: false }));
    const t = setInterval(() => tick((n) => n + 1), 250);
    return () => clearInterval(t);
  }, []);

  const connect = (c: string, join?: any) => {
    sock.current?.close();
    sock.current = new AudSocket(`/ws/aud?code=${c}`, (m) => {
      if (m.t === 'joined') { store.set(c, { ...(store.get(c) ?? {}), pid: m.pid, key: m.key }); setJoined(true); }
      else if (m.t === 'rejoin') { store.clear(c); setJoined(false); }
      else if (m.t === 'view') { setView(m.view); setJoined(true); }
      else if (m.t === 'gone') { setGone(m.error); sock.current?.close(); }
      else if (m.t === 'error') { setError(m.error); setTimeout(() => setError(''), 3500); if (!store.get(c)?.pid) sock.current?.close(); }
      else if (m.t === 'asked') { setError('Question sent ✓'); setTimeout(() => setError(''), 2500); }
    }, (s) => {
      const saved = store.get(c);
      if (saved?.pid) s.send({ t: 'resume', pid: saved.pid, key: saved.key });
      else if (join) s.send({ t: 'join', ...join });
    }, setConnected);
  };

  useEffect(() => {
    if (code.length === 6 && store.get(code)?.pid) connect(code);
  }, [code]);

  useEffect(() => {
    const theme = view?.theme || info?.theme || 'dark';
    document.body.classList.toggle('light', theme === 'light' || theme === 'paper');
    document.body.dataset.theme = theme;
  }, [view, info]);

  const send = (m: any) => sock.current?.send(m);
  const now = sock.current?.clock.now() ?? Date.now();

  if (gone) return <div class="phone center"><h1>Thank you!</h1><p class="muted">{gone}</p><button class="big" onClick={() => location.reload()}>Join another session</button></div>;
  if (!joined && error) return <div class="phone"><div class="card" style={{ borderColor: 'var(--yellow)', margin: '8px 0' }}>{error}</div><JoinForm code={code} setCode={setCode} info={info} onJoin={(j) => { setError(''); store.set(code, { name: j.name, team: j.team, avatar: j.avatar, fields: j.fields }); connect(code, j); }} /></div>;
  if (!joined) return <JoinForm code={code} setCode={setCode} info={info} onJoin={(j) => { store.set(code, { name: j.name, team: j.team, avatar: j.avatar, fields: j.fields }); connect(code, j); }} />;
  if (!view) return <div class="phone center"><h1>Joining…</h1></div>;
  // The slide's own background, as on the big screen.
  const design = view.slide?.design ?? {};
  const look = design.image ? { backgroundImage: `linear-gradient(rgba(0,0,0,${design.dim ?? 0.45}), rgba(0,0,0,${design.dim ?? 0.45})), url(${design.image})`, backgroundSize: 'cover', backgroundPosition: 'center', color: design.text || '#fff' }
    : design.background ? { background: design.background, color: design.text || undefined } : design.text ? { color: design.text } : {};
  return (
    <div class="phone" style={look}>
      {!connected && <div class="pill red" style={{ marginBottom: '8px' }}>Reconnecting…</div>}
      <div class="row" style={{ marginBottom: '6px' }}>
        <span style={{ fontSize: '26px' }}>{view.me?.avatar}</span>
        <div class="grow"><b>{view.me?.name}</b>{view.me?.team && <span class="muted"> · {view.me.team}</span>}</div>
        <span class="pill">{Math.round(view.me?.score ?? 0)} pts</span>
      </div>
      {error && <div class="card" style={{ borderColor: 'var(--yellow)', margin: '8px 0' }}>{error}</div>}
      <Stage view={view} send={send} now={now} />
      <Bottom view={view} send={send} />
    </div>
  );
}

function JoinForm(p: { code: string; setCode: (c: string) => void; info: any; onJoin: (j: { name: string; team: string; avatar: string; fields: Record<string, string> }) => void }) {
  const saved = store.get(p.code) ?? {};
  const [name, setName] = useState(saved.name ?? '');
  const [team, setTeam] = useState(saved.team ?? '');
  const [avatar, setAvatar] = useState(saved.avatar ?? AVATARS[Math.floor(Math.random() * AVATARS.length)]);
  const [fields, setFields] = useState<Record<string, string>>(saved.fields ?? {});
  const info = p.info;
  const form: { id: string; label: string; kind: string; options?: string[]; required?: boolean }[] = info?.active ? info.form ?? [] : [];
  const missing = form.some((f) => f.required && !(fields[f.id] ?? '').trim());
  const ok = p.code.length === 6 && !missing;
  const wrong = info?.active && p.code.length === 6 && info.code !== p.code;
  return (
    <div class="phone">
      <h1>{info?.active ? info.title : 'Live session'}</h1>
      {!info?.active && info && <p class="muted">No session is running right now. Ask the presenter, then try again.</p>}
      <label class="field"><span>Code</span>
        <input type="text" inputMode="numeric" maxLength={6} value={p.code} onInput={(e) => p.setCode(e.currentTarget.value.replace(/\D/g, '').slice(0, 6))} placeholder="123456" style={{ letterSpacing: '0.3em', fontFamily: 'var(--mono)' }} />
      </label>
      {wrong && <p style={{ color: 'var(--red)' }}>That code does not match the running session.</p>}
      {info?.locked && <p style={{ color: 'var(--yellow)' }}>Joining is closed.</p>}
      {!info?.anonymous && (
        <label class="field"><span>Your name</span><input type="text" maxLength={24} value={name} onInput={(e) => setName(e.currentTarget.value)} placeholder="Name or nickname" /></label>
      )}
      {(info?.teams ?? []).length > 0 && (
        <div class="field"><span>Team</span>
          <div class="row" style={{ flexWrap: 'wrap' }}>
            {(info.teams as string[]).map((t) => <button key={t} class={team === t ? 'blue' : ''} onClick={() => setTeam(t)}>{t}</button>)}
          </div>
        </div>
      )}
      {form.map((f) => (
        <label key={f.id} class="field"><span>{f.label}{f.required ? ' *' : ''}</span>
          {f.kind === 'choice' ? (
            <select value={fields[f.id] ?? ''} onChange={(e) => setFields({ ...fields, [f.id]: e.currentTarget.value })}>
              <option value="">Choose…</option>
              {(f.options ?? []).map((o) => <option key={o} value={o}>{o}</option>)}
            </select>
          ) : (
            <input {...({ type: f.kind === 'email' ? 'email' : f.kind === 'number' ? 'number' : 'text', inputMode: f.kind === 'number' ? 'decimal' : 'text' } as any)} maxLength={80} value={fields[f.id] ?? ''} onInput={(e) => setFields({ ...fields, [f.id]: e.currentTarget.value })} />
          )}
        </label>
      ))}
      <div class="field"><span>Pick an avatar</span>
        <div class="avatars">{AVATARS.map((a) => <button key={a} class={a === avatar ? 'on' : ''} onClick={() => setAvatar(a)}>{a}</button>)}</div>
      </div>
      <button class="big primary" style={{ marginTop: '12px' }} disabled={!ok || wrong || info?.locked} onClick={() => p.onJoin({ name: name.trim(), team, avatar, fields })}>Join</button>
      <p class="hint center" style={{ marginTop: '14px' }}>Your answers stay on this museum computer and are deleted after the session.</p>
    </div>
  );
}

function Timer(p: { view: any; now: number }) {
  const left = secondsLeft(p.view, p.now);
  const total = p.view.slide?.seconds ?? 0;
  if (left == null || !total) return null;
  return (
    <div>
      <div class="timer"><div style={{ width: `${Math.max(0, Math.min(1, left / total)) * 100}%`, background: left < 5 ? 'var(--red)' : undefined }} /></div>
      <div class="small muted center" style={{ marginTop: '-10px', marginBottom: '8px' }}>{Math.ceil(left)} s{p.view.paused != null ? ' (paused)' : ''}</div>
    </div>
  );
}

function Stage(p: { view: any; send: (m: any) => void; now: number }) {
  const v = p.view;
  const s = v.slide;
  if (v.phase === 'lobby') return <div class="center" style={{ marginTop: '18vh' }}><div style={{ fontSize: '64px' }}>{v.me?.avatar}</div><h1>You're in!</h1><p class="muted">Watch the big screen — the first question is coming.</p></div>;
  if (v.phase === 'end' && !s) return <Final view={v} />;
  if (v.phase === 'leaderboard' || (v.phase === 'end')) return <Final view={v} />;
  if (!s) return <p class="muted center">Waiting…</p>;
  const answered = (v.mine ?? []).length > 0;
  const reveal = v.phase === 'reveal';
  const open = v.phase === 'open';
  return (
    <div>
      <div class="small muted">{v.index + 1} / {v.total}</div>
      <h1>{s.title}</h1>
      {s.body && <p style={{ whiteSpace: 'pre-wrap' }}>{s.body}</p>}
      {s.image && s.type !== 'pin' && <img src={s.image} style={{ maxWidth: '100%', maxHeight: '32vh', borderRadius: '10px', display: 'block', margin: '0 auto 10px' }} />}
      {open && !v.selfPaced && <Timer view={v} now={p.now} />}
      {reveal && v.result && (
        <div class={`verdict ${v.result.correct ? 'good' : v.result.partial ? 'part' : 'bad'}`}>
          <div class="big-mark">{v.result.correct ? '✓' : v.result.partial ? '½' : '✗'}</div>
          <div>
            <b>{v.result.correct ? 'Correct!' : v.result.partial ? `Partly right: ${Math.round(v.result.partial * 100)} %` : 'Incorrect'}</b>
            {(v.result.correct || v.result.partial) && <div>+{Math.round(v.result.points)} points{v.result.bonus ? ` (with a streak bonus of ${Math.round(v.result.bonus)})` : ''}</div>}
            {v.result.correct && (v.me?.streak ?? 0) >= 2 && <div>🔥 {v.me.streak} in a row</div>}
            {!v.result.correct && answerText(s, v.answer) && <div>The answer: {answerText(s, v.answer)}</div>}
          </div>
        </div>
      )}
      {reveal && !v.result && ['choice', 'multi', 'image-choice', 'type', 'number', 'order', 'match', 'categorise', 'pin'].includes(s.type) && <div class="verdict none"><div class="big-mark">⏱</div><div><b>No answer this time</b>{answerText(s, v.answer) && <div>The answer: {answerText(s, v.answer)}</div>}</div></div>}
      <Answer view={v} send={p.send} answered={answered} open={open} reveal={reveal} />
      {v.explanation && (reveal || answered) && <div class="card" style={{ marginTop: '10px' }}>{v.explanation}</div>}
      {v.phase === 'closed' && <p class="muted center">Answers are closed.</p>}
      {v.selfPaced && answered && <button class="big blue" style={{ marginTop: '14px' }} onClick={() => p.send({ t: 'next' })}>Next ›</button>}
      {v.selfPaced && ['content', 'spinner', 'qa'].includes(s.type) && <button class="big blue" style={{ marginTop: '14px' }} onClick={() => p.send({ t: 'next' })}>Next ›</button>}
    </div>
  );
}

function Answer(p: { view: any; send: (m: any) => void; answered: boolean; open: boolean; reveal: boolean }) {
  const v = p.view;
  const s = v.slide;
  const answer = (payload: any) => p.send({ t: 'answer', payload });
  const mine = v.mine?.[0];
  const disabled = !p.open || (p.answered && !['wordcloud', 'ideas'].includes(s.type));
  const correct: any = v.answer;
  switch (s.type) {
    case 'choice': case 'poll':
      return (
        <>
          <div class="choices">
            {s.options.map((o: any, i: number) => {
              const chosen = mine?.option === i;
              const right = p.reveal && Array.isArray(correct) && correct.includes(i);
              const wrong = p.reveal && chosen && !right;
              return (
                <button key={i} class={`choice${chosen ? ' chosen' : ''}${right ? ' right' : ''}${wrong ? ' wrong' : ''}${(p.answered || p.reveal) && !chosen && !right ? ' dim' : ''}`} disabled={disabled} onClick={() => answer({ option: i })}>
                  <span class="letter" style={{ background: TILE[i % TILE.length] }}>{'ABCDEFGH'[i]}</span>
                  <span class="grow">{o.text}</span>
                  {right && <span class="mark">✓</span>}
                </button>
              );
            })}
          </div>
          {s.type === 'poll' && v.results?.counts && <Bars labels={s.options.map((o: any) => o.text)} values={v.results.counts} />}
          {p.answered && p.open && <div class="sent">✓ Your answer is in. Waiting for the others…</div>}
        </>
      );
    case 'image-choice':
      return (
        <>
          <div class="tiles">
            {s.options.map((o: any, i: number) => {
              const chosen = mine?.option === i;
              const right = p.reveal && Array.isArray(correct) && correct.includes(i);
              return (
                <button key={i} class={`tile${chosen ? ' chosen' : ''}${(p.answered || p.reveal) && !chosen && !right ? ' dim' : ''}`} style={{ background: right ? 'var(--green-bg)' : TILE[i % TILE.length] }} disabled={disabled} onClick={() => answer({ option: i })}>
                  {o.image ? <div style={{ width: '100%' }}><img src={o.image} /><div>{o.text}</div></div> : <><span class="shape">{SHAPES[i % SHAPES.length]}</span><span>{o.text}</span></>}
                </button>
              );
            })}
          </div>
          {p.answered && p.open && <div class="sent">✓ Your answer is in. Waiting for the others…</div>}
        </>
      );
    case 'multi': return <Multi s={s} mine={mine} disabled={disabled} correct={p.reveal ? correct : null} onSend={answer} />;
    case 'type': return <TextAnswer disabled={disabled} mine={mine?.text} onSend={(text) => answer({ text })} reveal={p.reveal ? String(correct ?? '') : ''} />;
    case 'number': return <NumberAnswer disabled={disabled} mine={mine?.value} onSend={(value) => answer({ value })} reveal={p.reveal ? correct : null} />;
    case 'order': case 'ranking': return <Order s={s} mine={mine} disabled={disabled} onSend={(order) => answer({ order })} correct={p.reveal && s.type === 'order' ? correct : null} results={s.type === 'ranking' ? v.results : null} />;
    case 'match': return <Match s={s} mine={mine} disabled={disabled} onSend={(pairs) => answer({ pairs })} correct={p.reveal ? correct : null} />;
    case 'categorise': return <Categorise s={s} mine={mine} disabled={disabled} onSend={(groups) => answer({ groups })} />;
    case 'pin': return <Pin s={s} mine={mine} disabled={disabled} onSend={(x, y) => answer({ x, y })} target={p.reveal ? correct : null} />;
    case 'scale': return <Scale s={s} mine={mine} disabled={disabled} onSend={(ratings) => answer({ ratings })} results={v.results} />;
    case 'wordcloud': return <Words s={s} v={v} disabled={!p.open} onSend={(text) => answer({ text })} />;
    case 'ideas': return <Ideas s={s} v={v} open={p.open} onSend={(text) => answer({ text })} onVote={(idea) => p.send({ t: 'vote', idea })} />;
    case 'qa': return <QA v={v} send={p.send} />;
    case 'spinner': return <div class="card center"><div class="small muted">{(s.entries ?? []).length} on the wheel</div>{(s.winners ?? []).length > 0 && <div style={{ fontSize: '22px', marginTop: '6px' }}>🎉 {s.winners[s.winners.length - 1]}</div>}</div>;
    default: return null;
  }
}

/** The right answer in words, for the verdict. */
function answerText(s: any, correct: any): string {
  if (correct == null) return '';
  if (['choice', 'multi', 'image-choice'].includes(s.type) && Array.isArray(correct)) return correct.map((i: number) => s.options?.[i]?.text ?? '').filter(Boolean).join(', ');
  if (s.type === 'type') return String(correct);
  if (s.type === 'number' && typeof correct === 'object') return `${correct.answer}${correct.tolerance ? ` ± ${correct.tolerance}` : ''}`;
  return '';
}

function Bars(p: { labels: string[]; values: number[]; good?: number[] }) {
  const max = Math.max(1, ...p.values);
  return (
    <div style={{ marginTop: '10px' }}>
      {p.labels.map((l, i) => (
        <div key={i} class={`bar${p.good?.includes(i) ? ' good' : ''}`}><div style={{ width: `${(p.values[i] / max) * 100}%` }} /><span>{l} · {p.values[i] ?? 0}</span></div>
      ))}
    </div>
  );
}

function Multi(p: { s: any; mine: any; disabled: boolean; correct: number[] | null; onSend: (x: any) => void }) {
  const [sel, setSel] = useState<number[]>(p.mine?.options ?? []);
  return (
    <div>
      {p.s.options.map((o: any, i: number) => (
        <div key={i} class={`opt${sel.includes(i) ? ' on' : ''}`} style={p.correct?.includes(i) ? { borderColor: 'var(--green)' } : {}} onClick={() => !p.disabled && setSel(sel.includes(i) ? sel.filter((x) => x !== i) : [...sel, i])}>
          <input type="checkbox" checked={sel.includes(i)} disabled={p.disabled} /> <span class="grow">{o.text}</span>{p.correct?.includes(i) && '✓'}
        </div>
      ))}
      {!p.mine && <button class="big primary" disabled={p.disabled || !sel.length} onClick={() => p.onSend({ options: sel })}>Send</button>}
    </div>
  );
}

function TextAnswer(p: { disabled: boolean; mine?: string; onSend: (t: string) => void; reveal: string }) {
  const [t, setT] = useState(p.mine ?? '');
  return (
    <div>
      <input type="text" value={t} maxLength={80} disabled={p.disabled} onInput={(e) => setT(e.currentTarget.value)} onKeyDown={(e) => e.key === 'Enter' && t.trim() && !p.disabled && p.onSend(t.trim())} placeholder="Your answer" />
      {!p.mine && <button class="big primary" style={{ marginTop: '8px' }} disabled={p.disabled || !t.trim()} onClick={() => p.onSend(t.trim())}>Send</button>}
      {p.reveal && <p class="center" style={{ marginTop: '10px' }}>Answer: <b>{p.reveal}</b></p>}
    </div>
  );
}

function NumberAnswer(p: { disabled: boolean; mine?: number; onSend: (n: number) => void; reveal: any }) {
  const [t, setT] = useState(p.mine != null ? String(p.mine) : '');
  const n = parseFloat(t.replace(',', '.'));
  return (
    <div>
      <input type="number" inputMode="decimal" value={t} disabled={p.disabled} onInput={(e) => setT(e.currentTarget.value)} placeholder="Number" />
      {p.mine == null && <button class="big primary" style={{ marginTop: '8px' }} disabled={p.disabled || !Number.isFinite(n)} onClick={() => p.onSend(n)}>Send</button>}
      {p.reveal && <p class="center" style={{ marginTop: '10px' }}>Answer: <b>{p.reveal.answer}</b>{p.reveal.tolerance ? ` ± ${p.reveal.tolerance}` : ''}</p>}
    </div>
  );
}

function Order(p: { s: any; mine: any; disabled: boolean; onSend: (order: number[]) => void; correct: string[] | null; results: any }) {
  const start: number[] = p.mine?.order ?? p.s.shuffle ?? p.s.options.map((_: any, i: number) => i);
  const [order, setOrder] = useState<number[]>(start);
  const move = (k: number, d: number) => {
    const n = [...order];
    const j = k + d;
    if (j < 0 || j >= n.length) return;
    [n[k], n[j]] = [n[j], n[k]];
    setOrder(n);
  };
  return (
    <div>
      {order.map((i, k) => (
        <div key={i} class="opt">
          <b style={{ width: '22px' }}>{k + 1}</b><span class="grow">{p.s.options[i]?.text}</span>
          {!p.disabled && <><button onClick={() => move(k, -1)} disabled={k === 0}>▲</button><button onClick={() => move(k, 1)} disabled={k === order.length - 1}>▼</button></>}
        </div>
      ))}
      {!p.mine && <button class="big primary" disabled={p.disabled} onClick={() => p.onSend(order)}>Send</button>}
      {p.correct && <p class="small muted" style={{ marginTop: '8px' }}>Right order: {p.correct.join(' → ')}</p>}
      {p.results?.scores && <Bars labels={p.s.options.map((o: any) => o.text)} values={p.results.scores} />}
    </div>
  );
}

function Match(p: { s: any; mine: any; disabled: boolean; onSend: (pairs: number[]) => void; correct: [string, string][] | null }) {
  const n = (p.s.left ?? []).length;
  const shuffle: number[] = p.s.shuffle ?? Array.from({ length: n }, (_, i) => i);
  const [pairs, setPairs] = useState<number[]>(p.mine?.pairs ?? Array(n).fill(-1));
  return (
    <div>
      {(p.s.left as string[]).map((l, i) => (
        <div key={i} class="opt" style={{ flexDirection: 'column', alignItems: 'stretch' }}>
          <b>{l}</b>
          <select value={String(pairs[i])} disabled={p.disabled} onChange={(e) => setPairs(pairs.map((x, k) => (k === i ? Number(e.currentTarget.value) : x)))}>
            <option value="-1">choose…</option>
            {shuffle.map((r) => <option key={r} value={String(r)}>{p.s.right[r]}</option>)}
          </select>
          {p.correct && <span class="small muted">→ {p.correct[i]?.[1]}</span>}
        </div>
      ))}
      {!p.mine && <button class="big primary" disabled={p.disabled || pairs.some((x) => x < 0)} onClick={() => p.onSend(pairs)}>Send</button>}
    </div>
  );
}

function Categorise(p: { s: any; mine: any; disabled: boolean; onSend: (groups: number[]) => void }) {
  const items: string[] = p.s.items ?? [];
  const shuffle: number[] = p.s.shuffle ?? items.map((_, i) => i);
  const [groups, setGroups] = useState<number[]>(p.mine?.groups ?? Array(items.length).fill(-1));
  return (
    <div>
      {shuffle.map((i) => (
        <div key={i} class="opt" style={{ flexDirection: 'column', alignItems: 'stretch' }}>
          <b>{items[i]}</b>
          <div class="row" style={{ flexWrap: 'wrap' }}>
            {(p.s.groups as string[]).map((g, k) => <button key={k} class={groups[i] === k ? 'blue' : ''} disabled={p.disabled} onClick={() => setGroups(groups.map((x, j) => (j === i ? k : x)))}>{g}</button>)}
          </div>
        </div>
      ))}
      {!p.mine && <button class="big primary" disabled={p.disabled || groups.some((x) => x < 0)} onClick={() => p.onSend(groups)}>Send</button>}
    </div>
  );
}

function Pin(p: { s: any; mine: any; disabled: boolean; onSend: (x: number, y: number) => void; target: number[] | null }) {
  const [pt, setPt] = useState<[number, number] | null>(p.mine ? [p.mine.x, p.mine.y] : null);
  return (
    <div>
      <div style={{ position: 'relative' }} onClick={(e) => {
        if (p.disabled) return;
        const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
        setPt([(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height]);
      }}>
        <img src={p.s.image} style={{ width: '100%', display: 'block', borderRadius: '10px' }} />
        {p.target && <div style={{ position: 'absolute', left: `${p.target[0] * 100}%`, top: `${p.target[1] * 100}%`, width: `${p.target[2] * 200}%`, aspectRatio: '1', transform: 'translate(-50%,-50%)', border: '3px solid var(--green)', borderRadius: '50%' }} />}
        {pt && <div style={{ position: 'absolute', left: `${pt[0] * 100}%`, top: `${pt[1] * 100}%`, transform: 'translate(-50%,-100%)', fontSize: '30px' }}>📍</div>}
      </div>
      {!p.mine && <button class="big primary" style={{ marginTop: '8px' }} disabled={p.disabled || !pt} onClick={() => pt && p.onSend(pt[0], pt[1])}>Send</button>}
    </div>
  );
}

function Scale(p: { s: any; mine: any; disabled: boolean; onSend: (r: number[]) => void; results: any }) {
  const st: string[] = p.s.statements ?? [];
  const max = p.s.max ?? 5;
  const [r, setR] = useState<number[]>(p.mine?.ratings ?? Array(st.length).fill(0));
  return (
    <div>
      {st.map((x, i) => (
        <div key={i} style={{ marginBottom: '12px' }}>
          <b>{x}</b>
          <div class="row" style={{ marginTop: '6px' }}>
            {Array.from({ length: max }, (_, k) => k + 1).map((n) => <button key={n} class={r[i] === n ? 'blue' : ''} style={{ flex: 1, padding: '10px 0' }} disabled={p.disabled} onClick={() => setR(r.map((y, j) => (j === i ? n : y)))}>{n}</button>)}
          </div>
          {p.s.labels && <div class="row small muted"><span class="grow">{p.s.labels[0]}</span><span>{p.s.labels[1]}</span></div>}
          {p.results?.averages && <div class="small muted">Average {p.results.averages[i]}</div>}
        </div>
      ))}
      {!p.mine && <button class="big primary" disabled={p.disabled || r.some((x) => !x)} onClick={() => p.onSend(r)}>Send</button>}
    </div>
  );
}

function Words(p: { s: any; v: any; disabled: boolean; onSend: (t: string) => void }) {
  const [t, setT] = useState('');
  const left = (p.s.limit ?? 3) - (p.v.mine ?? []).length;
  const go = () => { if (t.trim()) { p.onSend(t.trim()); setT(''); } };
  return (
    <div>
      {left > 0 ? (
        <>
          <input type="text" maxLength={40} value={t} disabled={p.disabled} onInput={(e) => setT(e.currentTarget.value)} onKeyDown={(e) => e.key === 'Enter' && go()} placeholder="A word or two" />
          <button class="big primary" style={{ marginTop: '8px' }} disabled={p.disabled || !t.trim()} onClick={go}>Send ({left} left)</button>
        </>
      ) : <p class="muted center">Thanks! Look at the big screen.</p>}
      <div class="row" style={{ flexWrap: 'wrap', marginTop: '10px' }}>{(p.v.mine ?? []).map((m: any, i: number) => <span key={i} class="pill">{m.text}</span>)}</div>
    </div>
  );
}

function Ideas(p: { s: any; v: any; open: boolean; onSend: (t: string) => void; onVote: (id: string) => void }) {
  const [t, setT] = useState('');
  const left = (p.s.limit ?? 3) - (p.v.myIdeas ?? 0);
  const ideas: any[] = p.v.results?.ideas ?? [];
  const voted: string[] = p.v.voted ?? [];
  return (
    <div>
      {p.open && left > 0 && (
        <>
          <textarea rows={3} maxLength={280} value={t} onInput={(e) => setT(e.currentTarget.value)} placeholder="Your idea" />
          <button class="big primary" style={{ marginTop: '8px' }} disabled={!t.trim()} onClick={() => { p.onSend(t.trim()); setT(''); }}>Share ({left} left)</button>
        </>
      )}
      <div style={{ marginTop: '12px' }}>
        {ideas.map((i) => (
          <div key={i.id} class="opt">
            <span class="grow">{i.text}</span>
            {p.s.voting && <button class={voted.includes(i.id) ? 'blue' : ''} onClick={() => p.onVote(i.id)}>▲ {i.votes}</button>}
          </div>
        ))}
      </div>
    </div>
  );
}

function QA(p: { v: any; send: (m: any) => void }) {
  const [t, setT] = useState('');
  const mineVotes: string[] = p.v.myVotes ?? [];
  return (
    <div>
      <textarea rows={3} maxLength={300} value={t} onInput={(e) => setT(e.currentTarget.value)} placeholder="Ask a question" />
      <button class="big primary" style={{ marginTop: '8px' }} disabled={!t.trim()} onClick={() => { p.send({ t: 'ask', text: t.trim() }); setT(''); }}>Ask</button>
      <p class="hint">Questions appear after the presenter approves them.</p>
      {(p.v.qa ?? []).map((q: any) => (
        <div key={q.id} class="opt" style={{ opacity: q.answered ? 0.6 : 1 }}>
          <span class="grow">{q.text}<div class="small muted">{q.name}{q.answered ? ' · answered' : ''}</div></span>
          <button class={mineVotes.includes(q.id) ? 'blue' : ''} onClick={() => p.send({ t: 'upvote', id: q.id })}>▲ {q.votes}</button>
        </div>
      ))}
    </div>
  );
}

function Final(p: { view: any }) {
  const v = p.view;
  const people: any[] = v.leaderboard?.people ?? [];
  return (
    <div class="center">
      <h1>{v.phase === 'end' ? 'Finished!' : 'Leaderboard'}</h1>
      {v.rank && <div class="result">#{v.rank}</div>}
      <div style={{ textAlign: 'left', marginTop: '10px' }}>
        {people.map((x) => <div key={x.name} class="opt"><b style={{ width: '28px' }}>{x.rank}</b><span>{x.avatar}</span><span class="grow">{x.name}</span><span>{Math.round(x.score)}</span></div>)}
      </div>
      {(v.leaderboard?.teams ?? []).length > 0 && (
        <div style={{ textAlign: 'left', marginTop: '10px' }}>
          <h2>Teams</h2>
          {(v.leaderboard.teams as any[]).map((t) => <div key={t.team} class="opt"><span class="grow">{t.team}</span><span>{Math.round(t.score)}</span></div>)}
        </div>
      )}
      {v.phase === 'end' && <p class="muted" style={{ marginTop: '14px' }}>Thank you for taking part!</p>}
    </div>
  );
}

function Bottom(p: { view: any; send: (m: any) => void }) {
  const [asking, setAsking] = useState(false);
  const [t, setT] = useState('');
  const v = p.view;
  if (!v.reactions && !v.qaOn) return null;
  return (
    <>
      {asking && (
        <div class="card" style={{ position: 'fixed', left: '10px', right: '10px', bottom: '64px', zIndex: 11 }}>
          <textarea rows={3} maxLength={300} value={t} onInput={(e) => setT(e.currentTarget.value)} placeholder="Ask the presenter a question" />
          <div class="row" style={{ marginTop: '6px' }}><button class="grow" onClick={() => setAsking(false)}>Close</button><button class="primary grow" disabled={!t.trim()} onClick={() => { p.send({ t: 'ask', text: t.trim() }); setT(''); setAsking(false); }}>Ask</button></div>
        </div>
      )}
      <div class="reactbar">
        {v.reactions && REACTIONS.map((e) => <button key={e} onClick={() => p.send({ t: 'react', emoji: e })}>{e}</button>)}
        {v.qaOn && v.slide?.type !== 'qa' && <button class="qa" onClick={() => setAsking(!asking)}>Ask ?</button>}
      </div>
    </>
  );
}

render(<App />, document.getElementById('app')!);
