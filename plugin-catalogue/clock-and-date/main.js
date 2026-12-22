// Clock and date: a layer showing the time of day, digital or on a clock face, with the date in the
// exhibit's current language (the visitor's choice).

export function activate(oex) {
  oex.layers.register({
    type: 'clock',
    label: 'Clock and date',
    icon: '🕰',
    size: [520, 220],
    help: 'The time of day and the date, in the language the visitor chose.',
    fields: [
      { key: 'style', label: 'Style', kind: 'select', options: [['digital', 'Digital'], ['analogue', 'Clock face']] },
      { key: 'seconds', label: 'Seconds', kind: 'bool' },
      { key: 'hours24', label: '24-hour time', kind: 'bool', when: ['style', ['digital']] },
      { key: 'date', label: 'Date', kind: 'select', options: [['none', 'None'], ['short', 'Short (20 Dec)'], ['long', 'Long (Saturday, 20 December 2026)']] },
      { key: 'offset', label: 'Hours ahead of this computer', kind: 'number', min: -12, max: 14, step: 0.5 },
      { key: 'color', label: 'Text and hands', kind: 'color' },
      { key: 'face', label: 'Clock face', kind: 'color', when: ['style', ['analogue']] },
    ],
    defaults: { style: 'digital', seconds: false, hours24: true, date: 'long', offset: 0, color: '#e6edf3', face: '#161b22' },
    create(api) {
      const g = api.canvas.getContext('2d');
      const font = (px, weight = 600) => `${weight} ${Math.round(px)}px "JetBrains Mono", ui-monospace, monospace`;
      return {
        update({ config, lang }) {
          const c = config;
          const w = api.canvas.width, h = api.canvas.height;
          const now = new Date(Date.now() + (Number(c.offset) || 0) * 3600e3);
          g.clearRect(0, 0, w, h);
          g.fillStyle = c.color;
          g.textAlign = 'center';
          g.textBaseline = 'middle';
          const dateText = c.date === 'none' ? '' : new Intl.DateTimeFormat(lang || undefined, c.date === 'long' ? { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' } : { day: 'numeric', month: 'short' }).format(now);
          if (c.style === 'analogue') {
            const r = Math.min(w, h - (dateText ? h * 0.18 : 0)) / 2 - 4;
            const cy = r + 4;
            g.save();
            g.translate(w / 2, cy);
            g.fillStyle = c.face;
            g.beginPath();
            g.arc(0, 0, r, 0, Math.PI * 2);
            g.fill();
            g.strokeStyle = c.color;
            for (let i = 0; i < 12; i++) {
              const a = (i / 12) * Math.PI * 2;
              g.lineWidth = r * 0.035;
              g.beginPath();
              g.moveTo(Math.sin(a) * r * 0.8, -Math.cos(a) * r * 0.8);
              g.lineTo(Math.sin(a) * r * 0.93, -Math.cos(a) * r * 0.93);
              g.stroke();
            }
            const s = now.getSeconds() + now.getMilliseconds() / 1000, m = now.getMinutes() + s / 60, hr = (now.getHours() % 12) + m / 60;
            const hand = (a, len, width) => {
              g.lineWidth = width;
              g.lineCap = 'round';
              g.beginPath();
              g.moveTo(0, 0);
              g.lineTo(Math.sin(a) * len, -Math.cos(a) * len);
              g.stroke();
            };
            hand((hr / 12) * Math.PI * 2, r * 0.5, r * 0.07);
            hand((m / 60) * Math.PI * 2, r * 0.74, r * 0.045);
            if (c.seconds) {
              g.strokeStyle = '#f85149';
              hand((s / 60) * Math.PI * 2, r * 0.84, r * 0.015);
            }
            g.restore();
            if (dateText) {
              g.fillStyle = c.color;
              g.font = font(Math.min(h * 0.11, w / Math.max(8, dateText.length * 0.62)), 500);
              g.fillText(dateText, w / 2, h - h * 0.08);
            }
            return;
          }
          const time = new Intl.DateTimeFormat(lang || undefined, { hour: '2-digit', minute: '2-digit', second: c.seconds ? '2-digit' : undefined, hour12: !c.hours24 }).format(now);
          const timeH = dateText ? h * 0.62 : h * 0.9;
          g.font = font(Math.min(timeH * 0.85, w / Math.max(4, time.length * 0.62)), 700);
          g.fillText(time, w / 2, dateText ? timeH * 0.55 : h / 2);
          if (dateText) {
            g.font = font(Math.min(h * 0.2, w / Math.max(8, dateText.length * 0.62)), 500);
            g.globalAlpha = 0.8;
            g.fillText(dateText, w / 2, timeH + (h - timeH) * 0.45);
            g.globalAlpha = 1;
          }
        },
      };
    },
  });
}
