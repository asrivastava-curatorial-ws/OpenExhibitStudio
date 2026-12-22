// Passport: visitor passports (printed QR cards, NFC cards, phone pages) stamped at check-in stations, with points,
// badges by rules, data exhibits keep (quiz scores, photos), a take-home page and a leaderboard — and no personal data.
// Here: stations, badges, data fields, the take-home page, printing cards and station posters, and the visitors' book.

import { useEffect, useState } from 'preact/hooks';
import type { PassportBadge, PassportConfig, PassportField, PassportStation } from '../../shared/model';
import { newId } from '../../shared/model';
import { makeLayer } from '../../shared/defs';
import { api, saveFile } from '../../shared/api';
import { Field, Num, Select, Check, Text, Color, Section, Empty, Tabs, Modal, toast, errorToast, confirmBox, promptBox } from '../../ui/kit';
import { doc, update, sceneId, workspace } from '../state';
import qrcode from '../../engine/qr';
import '../../styles/passport.css';

export function defaultPassport(): PassportConfig {
  return {
    enabled: true, name: 'Science passport', carriers: { card: true, nfc: true, phone: true }, anyCard: true,
    stations: [], badges: [{ id: newId('PB'), name: 'Explorer', icon: '🧭', about: 'Stamps at three stations', rule: { kind: 'stamps', count: 3 } }],
    fields: [], takeHome: { title: 'My visit', intro: 'Stamps, badges and scores from your visit.', accent: '#1f6feb', photos: true }, leaderboard: { enabled: true, size: 10 },
  };
}

function change(fn: (p: PassportConfig) => void, key = '') {
  update((d) => {
    d.passport ??= defaultPassport();
    fn(d.passport);
  }, key);
}

type Tab = 'stations' | 'badges' | 'data' | 'home' | 'visitors';

export function PassportWorkspace() {
  const d = doc.value!;
  const pc = d.passport;
  const [tab, setTab] = useState<Tab>('stations');
  if (!pc) {
    return (
      <div class="pp-empty">
        <Empty>
          <p><b>Visitor passports</b>: visitors carry a printed card with a QR code, an NFC card, or a page on their phone. Stations stamp it; exhibits add points, scores and photos; badges come by rules; a take-home page shows the visit. No names, no sign-up.</p>
          <button class="primary" onClick={() => change(() => {})}>Turn on visitor passports</button>
        </Empty>
      </div>
    );
  }
  return (
    <div class="pp-ws">
      <div class="pp-top">
        <Check value={pc.enabled} onChange={(v) => change((p) => void (p.enabled = v))} label="Passports on" />
        <Text value={pc.name} onChange={(v) => change((p) => void (p.name = v), 'pp-name')} />
        <Tabs value={tab} onChange={setTab} tabs={[['stations', `Stations (${pc.stations.length})`], ['badges', `Badges (${pc.badges.length})`], ['data', 'Data'], ['home', 'Take-home page'], ['visitors', 'Visitors']]} />
      </div>
      <div class="pp-body">
        {tab === 'stations' && <Stations pc={pc} />}
        {tab === 'badges' && <Badges pc={pc} />}
        {tab === 'data' && <Data pc={pc} />}
        {tab === 'home' && <Home pc={pc} />}
        {tab === 'visitors' && <Visitors pc={pc} />}
      </div>
    </div>
  );
}

const ICONS = ['🔭', '⚙️', '🧪', '🦖', '🌍', '🚀', '💡', '🧲', '🌋', '🐝', '🎵', '🧬', '⚡', '🌀', '🛰️', '🔬'];

function Stations(p: { pc: PassportConfig }) {
  const d = doc.value!;
  const set = (id: string, fn: (s: PassportStation) => void) => change((c) => { const s = c.stations.find((x) => x.id === id); if (s) fn(s); }, `pp-st-${id}`);
  const addToScene = (st: PassportStation) => {
    const sc = d.scenes.find((x) => x.id === sceneId.value) ?? d.scenes[0];
    if (!sc) return;
    const l = makeLayer('passport', 0, 0);
    Object.assign(l, { x: 0, y: 0, w: sc.width, h: sc.height, name: `Passport: ${st.name}` });
    l.props.station = st.id;
    update((x) => void x.scenes.find((y) => y.id === sc.id)!.layers.push(l));
    toast(`Added a check-in station to “${sc.name}”`, 'ok');
    sceneId.value = sc.id;
    workspace.value = 'screens';
  };
  return (
    <div class="pp-pane">
      <p class="muted small">Each station stamps passports once (repeat visits are kept too). Put a check-in layer on a kiosk at the exhibit, and print its poster for phones.</p>
      <div class="pp-list">
        {p.pc.stations.map((s, i) => (
          <div key={s.id} class="pp-row">
            <input class="pp-icon" value={s.icon} onInput={(e) => set(s.id, (x) => void (x.icon = e.currentTarget.value.slice(0, 4)))} title="Its stamp: an emoji or a letter" />
            <Text value={s.name} onChange={(v) => set(s.id, (x) => void (x.name = v))} />
            <span class="small muted">points</span>
            <Num value={s.points} min={0} step={5} width={70} onChange={(v) => set(s.id, (x) => void (x.points = v))} />
            <button class="small" title="Put a check-in station layer on the current scene" onClick={() => addToScene(s)}>＋ On a screen</button>
            <button class="icon ghost danger" title="Remove" onClick={async () => { if (await confirmBox(`Remove the station ${s.name}?`, 'Stamps already given stay on passports.', 'Remove', true)) change((c) => void c.stations.splice(i, 1)); }}>✕</button>
          </div>
        ))}
      </div>
      <div class="row">
        <button onClick={() => change((c) => void c.stations.push({ id: newId('PS'), name: `Station ${c.stations.length + 1}`, icon: ICONS[c.stations.length % ICONS.length], points: 10 }))}>＋ Station</button>
        <button disabled={!p.pc.stations.length} onClick={() => void printPosters(p.pc).catch(errorToast)}>Print station posters (phones)…</button>
      </div>
      <Section title="How visitors carry passports" open>
        <Check value={p.pc.carriers.card} onChange={(v) => change((c) => void (c.carriers.card = v))} label="Printed cards with a QR code (issue and print them under Visitors)" />
        <Check value={p.pc.carriers.nfc} onChange={(v) => change((c) => void (c.carriers.nfc = v))} label="NFC / RFID cards or wristbands (a reader at the station types the card’s number)" />
        {p.pc.carriers.nfc && <Check value={p.pc.anyCard} onChange={(v) => change((c) => void (c.anyCard = v))} label="Any card works (new numbers become passports)" />}
        <Check value={p.pc.carriers.phone} onChange={(v) => change((c) => void (c.carriers.phone = v))} label="Phones: the page keeps the passport; stations’ QR codes stamp it" />
        <Field label="Where phones reach this exhibit (for QR codes)" hint="Empty: this computer on the visitors’ Wi-Fi."><Text value={p.pc.address ?? ''} onChange={(v) => change((c) => void (c.address = v.trim()))} placeholder="http://192.168.1.20:7420" /></Field>
      </Section>
    </div>
  );
}

function Badges(p: { pc: PassportConfig }) {
  const set = (id: string, fn: (b: PassportBadge) => void) => change((c) => { const b = c.badges.find((x) => x.id === id); if (b) fn(b); }, `pp-b-${id}`);
  return (
    <div class="pp-pane">
      <p class="muted small">Badges come by themselves when a passport meets their rule; exhibits can also award them (action: Passport → award a badge).</p>
      {p.pc.badges.map((b, i) => (
        <div key={b.id} class="pp-badge">
          <div class="pp-row">
            <input class="pp-icon" value={b.icon} onInput={(e) => set(b.id, (x) => void (x.icon = e.currentTarget.value.slice(0, 4)))} />
            <Text value={b.name} onChange={(v) => set(b.id, (x) => void (x.name = v))} />
            <button class="icon ghost danger" onClick={() => change((c) => void c.badges.splice(i, 1))}>✕</button>
          </div>
          <Text value={b.about} onChange={(v) => set(b.id, (x) => void (x.about = v))} placeholder="what it is for" />
          <div class="pp-row">
            <span class="small muted">Earned with</span>
            <Select value={b.rule.kind} onChange={(k) => set(b.id, (x) => void (x.rule = k === 'stamps' ? { kind: 'stamps', count: 3 } : k === 'stations' ? { kind: 'stations', stations: [] } : k === 'points' ? { kind: 'points', points: 50 } : { kind: 'field', field: p.pc.fields[0]?.name ?? '', atLeast: 1 }))}
              options={[['stamps', 'a number of stamps'], ['stations', 'stamps at these stations'], ['points', 'points'], ['field', 'a value exhibits keep']]} />
            {b.rule.kind === 'stamps' && <Num value={b.rule.count} min={1} step={1} width={70} onChange={(v) => set(b.id, (x) => void ((x.rule as any).count = v))} />}
            {b.rule.kind === 'points' && <Num value={b.rule.points} min={1} step={5} width={80} onChange={(v) => set(b.id, (x) => void ((x.rule as any).points = v))} />}
            {b.rule.kind === 'field' && (
              <>
                <Select value={b.rule.field} onChange={(v) => set(b.id, (x) => void ((x.rule as any).field = v))} options={p.pc.fields.length ? p.pc.fields.map((f) => [f.name, f.label || f.name] as [string, string]) : [['', 'add data fields first']]} />
                <span class="small muted">at least</span>
                <Num value={b.rule.atLeast} step={1} width={70} onChange={(v) => set(b.id, (x) => void ((x.rule as any).atLeast = v))} />
              </>
            )}
          </div>
          {b.rule.kind === 'stations' && (
            <div class="pp-chips">
              {p.pc.stations.map((s) => {
                const on = (b.rule as any).stations.includes(s.id);
                return <button key={s.id} class={`small${on ? ' on' : ''}`} onClick={() => set(b.id, (x) => { const r = x.rule as any; r.stations = on ? r.stations.filter((y: string) => y !== s.id) : [...r.stations, s.id]; })}>{s.icon} {s.name}</button>;
              })}
            </div>
          )}
        </div>
      ))}
      <button onClick={() => change((c) => void c.badges.push({ id: newId('PB'), name: 'New badge', icon: '🏅', about: '', rule: { kind: 'stamps', count: Math.max(1, c.stations.length) } }))}>＋ Badge</button>
    </div>
  );
}

function Data(p: { pc: PassportConfig }) {
  const set = (i: number, fn: (f: PassportField) => void) => change((c) => void fn(c.fields[i]), `pp-f-${i}`);
  return (
    <div class="pp-pane">
      <p class="muted small">What exhibits keep on passports (with the Passport action: keep a value, keep the best, add): a quiz score, the answer chosen, a time. The take-home page shows them.</p>
      {p.pc.fields.map((f, i) => (
        <div key={i} class="pp-row">
          <Text value={f.name} onChange={(v) => set(i, (x) => void (x.name = v.replace(/[^\w-]+/g, '')))} placeholder="name (e.g. quiz)" />
          <Text value={f.label} onChange={(v) => set(i, (x) => void (x.label = v))} placeholder="shown as" />
          <Select value={f.kind} onChange={(v) => set(i, (x) => void (x.kind = v))} options={[['number', 'Number'], ['text', 'Text'], ['list', 'List']]} />
          <button class="icon ghost danger" onClick={() => change((c) => void c.fields.splice(i, 1))}>✕</button>
        </div>
      ))}
      <button onClick={() => change((c) => void c.fields.push({ name: `field${c.fields.length + 1}`, label: '', kind: 'number' }))}>＋ Field</button>
    </div>
  );
}

function Home(p: { pc: PassportConfig }) {
  const th = p.pc.takeHome;
  const set = (fn: (t: PassportConfig['takeHome']) => void) => change((c) => void fn(c.takeHome), 'pp-home');
  return (
    <div class="pp-pane">
      <p class="muted small">Cards’ QR codes open this page (on the visitors’ Wi-Fi); phone passports show it all along.</p>
      <Field label="Title"><Text value={th.title} onChange={(v) => set((t) => void (t.title = v))} /></Field>
      <Field label="Introduction"><Text value={th.intro} multiline onChange={(v) => set((t) => void (t.intro = v))} /></Field>
      <Field label="Colour"><Color value={th.accent} onChange={(v) => set((t) => void (t.accent = v))} /></Field>
      <Check value={th.photos} onChange={(v) => set((t) => void (t.photos = v))} label="Show photos exhibits kept (booth photos)" />
      <Section title="Leaderboard" open>
        <Check value={p.pc.leaderboard.enabled} onChange={(v) => change((c) => void (c.leaderboard.enabled = v))} label="A leaderboard (nicknames only), for a passport layer showing it" />
        <Field label="Places"><Num value={p.pc.leaderboard.size} min={3} max={50} step={1} onChange={(v) => change((c) => void (c.leaderboard.size = v))} /></Field>
      </Section>
      <p class="small">Try it: <a href="/passport.html" target="_blank" rel="noopener">the phone passport page</a></p>
    </div>
  );
}

interface Book {
  passports: { code: string; nick: string; kind: string; created: number; stamps: { s: string; at: number }[]; points: number; badges: string[]; data: Record<string, unknown> }[];
  stationKeys: Record<string, string>;
  checkins: Record<string, number>;
}

function Visitors(p: { pc: PassportConfig }) {
  const [book, setBook] = useState<Book | null>(null);
  const [cards, setCards] = useState<{ code: string; nick: string }[] | null>(null);
  const load = () => void api('/api/passport/admin').then(setBook).catch(errorToast);
  useEffect(() => {
    load();
    const t = setInterval(load, 4000);
    return () => clearInterval(t);
  }, []);
  const name = (id: string) => p.pc.stations.find((s) => s.id === id)?.name ?? id;
  const issue = async () => {
    const n = await promptBox('How many cards?', '24', 'New passports to print as cards (each card has its own QR code).');
    const count = Math.max(1, Math.min(1000, Number(n) || 0));
    if (!n || !count) return;
    const r = await api('/api/passport/admin', { op: 'issue', count });
    setCards(r.issued);
    load();
  };
  return (
    <div class="pp-pane wide">
      <div class="row wrap">
        <button class="primary" onClick={() => void issue().catch(errorToast)}>Issue cards…</button>
        <button onClick={async () => {
          const r = await fetch('/api/passport/admin.csv', { credentials: 'same-origin' });
          await saveFile('passports.csv', await r.blob(), [{ name: 'CSV', ext: ['csv'] }], 'Export passports');
        }}>Export CSV</button>
        <button onClick={async () => { if (await confirmBox('Clear every passport’s visit?', 'Stamps, points, badges and data go; the cards stay valid.', 'Clear', true)) { await api('/api/passport/admin', { op: 'clear-visits' }); load(); } }}>Clear visits</button>
        <button class="danger" onClick={async () => { if (await confirmBox('Delete every passport?', 'Printed cards stop working.', 'Delete all', true)) { await api('/api/passport/admin', { op: 'reset' }); load(); } }}>Delete all</button>
        <span class="grow" />
        <span class="small muted">{book ? `${book.passports.length} passports` : '…'}</span>
      </div>
      {book && p.pc.stations.length > 0 && (
        <div class="pp-stats">{p.pc.stations.map((s) => <div key={s.id}><span class="pp-big">{book.checkins[s.id] ?? 0}</span><span class="small">{s.icon} {s.name}</span></div>)}</div>
      )}
      {book && !book.passports.length && <p class="muted">No passports yet: issue cards, or open the phone page.</p>}
      {book && book.passports.length > 0 && (
        <table class="pp-table">
          <thead><tr><th>Code</th><th>Nickname</th><th>Kind</th><th>Made</th><th>Stamps</th><th>Points</th><th>Badges</th><th /></tr></thead>
          <tbody>
            {book.passports.slice(0, 300).map((x) => (
              <tr key={x.code}>
                <td class="mono">{x.code}</td><td>{x.nick}</td><td>{x.kind}</td><td>{new Date(x.created).toLocaleString()}</td>
                <td title={x.stamps.map((s) => name(s.s)).join(', ')}>{new Set(x.stamps.map((s) => s.s)).size}</td><td>{x.points}</td>
                <td>{x.badges.map((b) => p.pc.badges.find((y) => y.id === b)?.icon ?? '🏅').join(' ')}</td>
                <td>
                  <a class="small" href={`/passport.html?p=${x.code}`} target="_blank" rel="noopener">page</a>{' '}
                  <button class="icon ghost danger small" title="Delete" onClick={async () => { await api('/api/passport/admin', { op: 'delete', code: x.code }); load(); }}>✕</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {cards && <CardsDialog pc={p.pc} cards={cards} onClose={() => setCards(null)} />}
    </div>
  );
}

function CardsDialog(p: { pc: PassportConfig; cards: { code: string; nick: string }[]; onClose: () => void }) {
  return (
    <Modal title={`${p.cards.length} new passports`} onClose={p.onClose} actions={<button class="primary" onClick={() => void printCards(p.pc, p.cards).catch(errorToast)}>Save the cards to print…</button>}>
      <p>Cards are 85 × 55 mm, ten to an A4 page, each with its own QR code (stations read it; it opens the take-home page).</p>
      <p class="mono small">{p.cards.slice(0, 12).map((c) => c.code).join(' · ')}{p.cards.length > 12 ? ' …' : ''}</p>
    </Modal>
  );
}

/** Address visitors' phones use (the exhibit's own on the network, or the one set). */
async function baseAddress(pc: PassportConfig): Promise<string> {
  if (pc.address) return pc.address.replace(/\/+$/, '');
  try {
    const i = await api('/api/info');
    if (i.addresses?.[0]) return `http://${i.addresses[0]}:${i.port}`;
  } catch {
    /* fall back to this page's address */
  }
  return location.origin;
}

function qrSvg(text: string, size: number): string {
  const m = qrcode(text);
  const n = m.length + 4;
  let path = '';
  m.forEach((row, y) => row.forEach((on, x) => { if (on) path += `M${x + 2} ${y + 2}h1v1h-1z`; }));
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n} ${n}" width="${size}" height="${size}" shape-rendering="crispEdges"><rect width="${n}" height="${n}" fill="#fff"/><path d="${path}" fill="#000"/></svg>`;
}

const esc = (t: string) => t.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

async function printCards(pc: PassportConfig, cards: { code: string; nick: string }[]) {
  const base = await baseAddress(pc);
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${esc(pc.name)} cards</title><style>
@page { size: A4; margin: 10mm; } body { margin: 0; font-family: 'Noto Sans', sans-serif; }
.sheet { display: grid; grid-template-columns: repeat(2, 85mm); grid-auto-rows: 55mm; gap: 2mm 6mm; justify-content: center; }
.card { border: 0.2mm dashed #999; border-radius: 3mm; padding: 4mm; display: flex; gap: 4mm; align-items: center; box-sizing: border-box; break-inside: avoid; }
.card svg { width: 36mm; height: 36mm; flex: none; } h2 { margin: 0 0 1.5mm; font-size: 12pt; color: ${pc.takeHome.accent}; }
.nick { font-weight: 700; font-size: 11pt; } .code { font-family: 'JetBrains Mono', monospace; letter-spacing: 1px; font-size: 10pt; color: #444; } p { margin: 1.5mm 0 0; font-size: 7.5pt; color: #333; }
</style></head><body><div class="sheet">${cards.map((c) => `<div class="card">${qrSvg(`${base}/p/${c.code}`, 136)}<div><h2>${esc(pc.name)}</h2><div class="nick">${esc(c.nick)}</div><div class="code">${c.code}</div><p>Show this card at each station to collect stamps. Scan it with your phone to see your visit.</p></div></div>`).join('')}</div></body></html>`;
  const saved = await saveFile(`${pc.name.replace(/[^\w -]+/g, '')} cards.html`, new Blob([html], { type: 'text/html' }), [{ name: 'Web page (print it)', ext: ['html'] }], 'Save the cards');
  if (saved !== null) toast('Saved: open it in a browser and print (A4, no margins scaling)', 'ok');
}

async function printPosters(pc: PassportConfig) {
  const base = await baseAddress(pc);
  const book: Book = await api('/api/passport/admin');
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${esc(pc.name)} stations</title><style>
@page { size: A4; margin: 15mm; } body { margin: 0; font-family: 'Noto Sans', sans-serif; text-align: center; }
.poster { height: 265mm; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8mm; break-after: page; }
.icon { font-size: 60pt; } h1 { margin: 0; font-size: 30pt; } h2 { margin: 0; color: ${pc.takeHome.accent}; font-size: 16pt; } svg { width: 120mm; height: 120mm; } p { font-size: 14pt; max-width: 150mm; }
</style></head><body>${pc.stations.map((s) => `<div class="poster"><h2>${esc(pc.name)}</h2><div class="icon">${esc(s.icon)}</div><h1>${esc(s.name)}</h1>${qrSvg(`${base}/passport?s=${encodeURIComponent(s.id)}&k=${book.stationKeys[s.id] ?? ''}`, 450)}<p>Scan with your phone’s camera to collect this stamp (on the museum Wi-Fi).</p></div>`).join('')}</body></html>`;
  const saved = await saveFile(`${pc.name.replace(/[^\w -]+/g, '')} station posters.html`, new Blob([html], { type: 'text/html' }), [{ name: 'Web page (print it)', ext: ['html'] }], 'Save the posters');
  if (saved !== null) toast('Saved: open it in a browser and print', 'ok');
}
