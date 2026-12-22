// The visitors' passport page: a phone's own passport (kept in this browser), check-in at a station whose QR code the
// phone scanned (?s=station&k=key), or the take-home page of a card (?p=code): stamps, badges, points, what exhibits
// kept, photos. No names: a code and a friendly nickname.

import qrcode from '../engine/qr';

interface View {
  code: string;
  nick: string;
  points: number;
  title: string;
  stations: { id: string; name: string; icon: string; stamped: boolean; at: number | null }[];
  badges: { id: string; name: string; icon: string; about: string; earned: boolean }[];
  fields: { name: string; label: string; kind: string; value: unknown }[];
  photos: string[];
  takeHome: { title?: string; intro?: string; accent?: string; photos?: boolean };
}

const app = document.getElementById('app')!;
const KEY = 'oex-passport';
const q = new URLSearchParams(location.search);

function esc(t: unknown): string {
  return String(t ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

function drawQr(canvas: HTMLCanvasElement, text: string) {
  const m = qrcode(text);
  const n = m.length + 4, px = 6;
  canvas.width = canvas.height = n * px;
  const g = canvas.getContext('2d')!;
  g.fillStyle = '#fff';
  g.fillRect(0, 0, canvas.width, canvas.height);
  g.fillStyle = '#000';
  m.forEach((row, y) => row.forEach((on, x) => on && g.fillRect((x + 2) * px, (y + 2) * px, px, px)));
}

function render(v: View, mine: boolean) {
  if (v.takeHome?.accent) document.documentElement.style.setProperty('--accent', v.takeHome.accent);
  document.title = v.takeHome?.title || v.title || 'Passport';
  const stamped = v.stations.filter((s) => s.stamped).length;
  const fields = v.fields.filter((f) => f.value !== null && f.value !== undefined && f.value !== '');
  app.innerHTML = `
    <h1>${esc(v.takeHome?.title || v.title || 'Passport')}</h1>
    <p class="muted">${esc(v.takeHome?.intro || (mine ? 'Show this at each station, or scan a station’s QR code with your camera.' : 'Your visit'))}</p>
    <div class="card who"><canvas id="qr"></canvas><div><div class="nick">${esc(v.nick)}</div><div class="code">${esc(v.code)}</div>
      <div style="margin-top:8px"><span class="big">${esc(v.points)}</span> <span class="muted">points</span></div>
      <div class="muted">${stamped} of ${v.stations.length} stamps</div></div></div>
    <div class="card"><b>Stamps</b><div class="stamps" style="margin-top:10px">${v.stations.map((s) => `<div class="stamp${s.stamped ? ' on' : ''}"><div class="i">${esc(s.icon || '★')}</div><div class="n">${esc(s.name)}</div>${s.at ? `<div class="n muted">${new Date(s.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</div>` : ''}</div>`).join('')}</div></div>
    ${v.badges.length ? `<div class="card"><b>Badges</b><div class="badges" style="margin-top:10px">${v.badges.map((b) => `<span class="badge${b.earned ? ' on' : ''}" title="${esc(b.about)}">${esc(b.icon)} ${esc(b.name)}</span>`).join('')}</div></div>` : ''}
    ${fields.length ? `<div class="card fields"><b>At the exhibits</b>${fields.map((f) => `<div><span>${esc(f.label || f.name)}</span><b>${esc(Array.isArray(f.value) ? f.value.join(', ') : f.value)}</b></div>`).join('')}</div>` : ''}
    ${v.takeHome?.photos !== false && v.photos.length ? `<div class="card"><b>Photos</b><div class="photos" style="margin-top:10px">${v.photos.map((u) => `<a href="${esc(u)}" download><img src="${esc(u)}" loading="lazy" /></a>`).join('')}</div></div>` : ''}
    <p id="err"></p>`;
  drawQr(document.getElementById('qr') as HTMLCanvasElement, `${location.origin}/p/${v.code}`);
}

async function json(url: string, body?: unknown) {
  const r = await fetch(url, body === undefined ? undefined : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error((await r.text()) || r.statusText);
  return r.json();
}

function flash(icon: string, text: string) {
  const f = document.getElementById('flash')!;
  document.getElementById('ringIcon')!.textContent = icon;
  document.getElementById('flashText')!.textContent = text;
  f.style.display = 'flex';
  setTimeout(() => (f.style.display = 'none'), 2200);
}

async function mine(): Promise<string> {
  let code = '';
  try {
    code = localStorage.getItem(KEY) ?? '';
  } catch {
    /* private mode: a passport for this visit only */
  }
  if (code) return code;
  const v = (await json('/api/passport/new', {})) as View;
  try {
    localStorage.setItem(KEY, v.code);
  } catch {
    /* no storage */
  }
  return v.code;
}

async function main() {
  const card = q.get('p');
  if (card) {
    render((await json(`/api/passport/view/${encodeURIComponent(card)}`)) as View, false);
    return;
  }
  const station = q.get('s'), key = q.get('k');
  if (station && key) {
    const code = await mine();
    const v = (await json('/api/passport/station', { code, station, key })) as View;
    render(v, true);
    const st = v.stations.find((s) => s.id === station);
    flash(st?.icon || '★', st ? `Stamped: ${st.name}` : 'Stamped');
    // A tidy address to come back to.
    history.replaceState(null, '', '/passport.html');
    return;
  }
  let code = '';
  try {
    code = localStorage.getItem(KEY) ?? '';
  } catch {
    /* no storage */
  }
  if (!code) {
    app.innerHTML = `<h1>Your passport</h1><p class="muted">Collect a stamp at each station: scan its QR code with your phone’s camera. No names, nothing to sign up for.</p><p><button id="get">Get my passport</button></p><p id="err"></p>`;
    document.getElementById('get')!.addEventListener('click', async () => {
      try {
        code = await mine();
        render((await json(`/api/passport/view/${code}`)) as View, true);
      } catch (e) {
        document.getElementById('err')!.textContent = String((e as Error).message || e);
      }
    });
    return;
  }
  render((await json(`/api/passport/view/${encodeURIComponent(code)}`)) as View, true);
}

main().catch((e) => {
  app.innerHTML = `<p id="err">${esc((e as Error).message || e)}</p>`;
});
