// News ticker: text that runs across the screen. It shows its own text, or the items of a list
// variable (a Data source's headlines: {news} with fields), joined with a separator, and keeps
// running smoothly when the list changes.

/** The ticker's text from its settings and the variables. */
export function tickerText(c, vars) {
  let items = [];
  const v = c.list ? vars[c.list] : undefined;
  if (Array.isArray(v)) items = v.map((x) => (x && typeof x === 'object' ? String(x[c.field] ?? Object.values(x)[0] ?? '') : String(x))).filter((x) => x.trim());
  else if (typeof v === 'string' && v.trim()) items = v.split('\n').filter((x) => x.trim());
  if (!items.length && c.text) items = String(c.text).split('\n').filter((x) => x.trim());
  return items.join(`   ${c.separator || '•'}   `);
}

export function activate(oex) {
  oex.layers.register({
    type: 'ticker',
    label: 'News ticker',
    icon: '📰',
    size: [1600, 90],
    help: 'A running line of text: its own, or the items of a list variable from outside data.',
    fields: [
      { key: 'text', label: 'Text (a line each)', kind: 'longtext' },
      { key: 'list', label: 'Or a list variable', kind: 'var' },
      { key: 'field', label: 'Field of each item', kind: 'text' },
      { key: 'separator', label: 'Between items', kind: 'text' },
      { key: 'speed', label: 'Speed (pixels a second)', kind: 'range', min: 20, max: 600, step: 10 },
      { key: 'color', label: 'Text', kind: 'color' },
      { key: 'background', label: 'Band', kind: 'color' },
    ],
    defaults: { text: 'Welcome to the museum\nThe planetarium show starts every hour', list: '', field: 'title', separator: '•', speed: 140, color: '#e6edf3', background: '#161b22' },
    create(api) {
      const g = api.canvas.getContext('2d');
      let x = 0;
      let last = '';
      let width = 0;
      return {
        update({ config: c, vars, dt, editing }) {
          const w = api.canvas.width, h = api.canvas.height;
          const text = tickerText(c, vars) || ' ';
          g.font = `600 ${Math.round(h * 0.5)}px "JetBrains Mono", ui-monospace, monospace`;
          if (text !== last) {
            last = text;
            width = g.measureText(text).width + w * 0.25;
          }
          if (!editing) x -= (Number(c.speed) || 100) * (dt || 0);
          if (x < -width) x += width;
          g.fillStyle = c.background;
          g.fillRect(0, 0, w, h);
          g.fillStyle = c.color;
          g.textBaseline = 'middle';
          for (let px = x; px < w; px += width) g.fillText(text, px, h / 2);
        },
      };
    },
  });
}
