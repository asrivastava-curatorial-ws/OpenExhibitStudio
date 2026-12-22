// Opening hours: a background service that keeps variables up to date from this computer's opening
// hours (Plug-ins ▸ Settings): <prefix>open (true or false), <prefix>opens and <prefix>closes (today's
// first opening and last closing, "" when closed all day), <prefix>minutes_left (until the next closing
// while open, else until the next opening today, or -1) and <prefix>today ("09:30-17:30" or "closed").

const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const minutes = (hm) => { const [h, m] = hm.split(':').map(Number); return h * 60 + m; };
const pad = (n) => String(n).padStart(2, '0');

/** Spans of a day ("09:30-13:00, 14:00-17:30") as [from, to] minutes; [] when closed. */
export function spans(text) {
  const t = String(text || '').trim().toLowerCase();
  if (!t || t === 'closed') return [];
  return t.split(',').map((x) => x.trim().match(/^(\d{1,2}:\d{2})\s*-\s*(\d{1,2}:\d{2})$/)).filter(Boolean).map((m) => [minutes(m[1]), minutes(m[2])]).filter(([a, b]) => b > a);
}

/** The variables for a moment, from the settings. */
export function status(settings, now = new Date()) {
  const key = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const closedToday = String(settings.closedDays || '').split(/\s+/).includes(key);
  const today = closedToday ? [] : spans(settings[DAYS[now.getDay()]]);
  const m = now.getHours() * 60 + now.getMinutes();
  const open = today.find(([a, b]) => m >= a && m < b);
  const next = today.find(([a]) => a > m);
  const hm = (x) => `${pad(Math.floor(x / 60))}:${pad(x % 60)}`;
  return {
    open: !!open,
    opens: today.length ? hm(today[0][0]) : '',
    closes: today.length ? hm(today[today.length - 1][1]) : '',
    minutes_left: open ? open[1] - m : next ? next[0] - m : -1,
    today: today.length ? today.map(([a, b]) => `${hm(a)}-${hm(b)}`).join(', ') : 'closed',
  };
}

export function activate(oex) {
  oex.services.register({
    id: 'hours',
    label: 'Opening hours',
    start(ctx) {
      const prefix = oex.settings.prefix ?? 'museum_';
      const tick = () => {
        for (const [k, v] of Object.entries(status(oex.settings))) ctx.set(prefix + k, v);
      };
      tick();
      const t = setInterval(tick, 20000);
      return () => clearInterval(t);
    },
  });
}
