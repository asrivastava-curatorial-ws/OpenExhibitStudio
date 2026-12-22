// Countdown: time left until a time of day (the next show, closing time) or for a number of minutes
// from when the scene opens. At zero it shows its "done" text and sends an event (once) that
// interactions can react to.

const pad = (n) => String(n).padStart(2, '0');

/** Seconds as m:ss, or h:mm:ss from an hour up. */
export function clock(sec) {
  const s = Math.max(0, Math.ceil(sec));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  return h ? `${h}:${pad(m)}:${pad(r)}` : `${m}:${pad(r)}`;
}

/** Seconds from `now` to the next `HH:MM` (today, or tomorrow when it has passed). */
export function untilTime(hm, now = new Date()) {
  const [h, m] = String(hm || '00:00').split(':').map((x) => Number(x) || 0);
  const t = new Date(now);
  t.setHours(h, m, 0, 0);
  if (t.getTime() <= now.getTime()) t.setDate(t.getDate() + 1);
  return (t.getTime() - now.getTime()) / 1000;
}

export function activate(oex) {
  oex.layers.register({
    type: 'countdown',
    label: 'Countdown',
    icon: '⏳',
    size: [560, 240],
    help: 'Time left to a time of day or for some minutes from when the scene opens. Sends its event at zero.',
    fields: [
      { key: 'mode', label: 'Count down', kind: 'select', options: [['time', 'To a time of day'], ['minutes', 'For some minutes']] },
      { key: 'at', label: 'Time of day (HH:MM)', kind: 'text', when: ['mode', ['time']] },
      { key: 'minutes', label: 'Minutes', kind: 'number', min: 0.1, max: 600, step: 0.5, when: ['mode', ['minutes']] },
      { key: 'title', label: 'Text above', kind: 'text' },
      { key: 'done', label: 'Text at zero', kind: 'text' },
      { key: 'event', label: 'Event at zero', kind: 'text' },
      { key: 'color', label: 'Colour', kind: 'color' },
      { key: 'warn', label: 'Colour in the last minute', kind: 'color' },
    ],
    defaults: { mode: 'minutes', at: '16:00', minutes: 5, title: 'Next show in', done: 'Starting now', event: 'countdown-done', color: '#e6edf3', warn: '#f0883e' },
    create(api) {
      const g = api.canvas.getContext('2d');
      const started = performance.now();
      let fired = false;
      let lastLeft = Infinity;
      return {
        update({ config: c, editing }) {
          const w = api.canvas.width, h = api.canvas.height;
          const left = c.mode === 'time' ? untilTime(c.at) : (Number(c.minutes) || 0) * 60 - (editing ? 0 : (performance.now() - started) / 1000);
          // Counting to a time of day starts again after it passes: fire once per pass.
          if (c.mode === 'time' && left > lastLeft + 1) fired = false;
          lastLeft = left;
          const zero = c.mode === 'minutes' ? left <= 0 : left < 1;
          if (zero && !fired && !editing) {
            fired = true;
            if (c.event) api.emit(c.event, c.mode === 'time' ? c.at : c.minutes);
          }
          g.clearRect(0, 0, w, h);
          g.textAlign = 'center';
          g.textBaseline = 'middle';
          g.fillStyle = left <= 60 && !zero ? c.warn : c.color;
          const big = zero && c.mode === 'minutes' ? c.done : clock(left);
          const top = c.title && !(zero && c.mode === 'minutes') ? h * 0.24 : 0;
          if (top) {
            g.font = `500 ${Math.round(Math.min(h * 0.16, w / Math.max(8, c.title.length * 0.62)))}px "JetBrains Mono", ui-monospace, monospace`;
            g.globalAlpha = 0.8;
            g.fillText(c.title, w / 2, top * 0.6);
            g.globalAlpha = 1;
          }
          g.font = `700 ${Math.round(Math.min((h - top) * 0.7, w / Math.max(4, big.length * 0.62)))}px "JetBrains Mono", ui-monospace, monospace`;
          g.fillText(big, w / 2, top + (h - top) / 2);
        },
      };
    },
  });
}
