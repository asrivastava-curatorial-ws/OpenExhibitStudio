// The files of a new plug-in: a working example of everything a plug-in can add, to change.

export function slugOf(name: string): string {
  const s = name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  return s.length >= 2 ? s : `plugin-${Math.random().toString(36).slice(2, 6)}`;
}

export function templateFiles(id: string, name: string): Record<string, string> {
  const manifest = {
    id,
    name,
    version: '1.0.0',
    description: 'A starting point: a clock layer, a star-field source, a scan-line effect, a time-of-day operator, an action, a background service, a Studio workspace and a command.',
    author: '',
    license: 'GPL-3.0-or-later',
    api: 1,
    main: 'main.js',
    studio: 'studio.js',
    shaders: ['shaders/scanlines.fs'],
    // What it uses: variables (the action and the service set them) and the exhibit (the Notes workspace keeps its notes there).
    permissions: ['variables', 'exhibit'],
    // Set on each computer in Plug-ins ▸ Settings; oex.settings has the values.
    settings: [{ key: 'hourVariable', label: 'Variable the service keeps the hour in', type: 'text', default: 'hour' }],
  };
  return {
    'plugin.json': `${JSON.stringify(manifest, null, 2)}\n`,
    'main.js': MAIN,
    'studio.js': STUDIO,
    'shaders/scanlines.fs': SCANLINES,
    'README.md': README.replace(/\{name\}/g, name).replace(/\{id\}/g, id),
  };
}

const MAIN = `// Runs wherever the exhibit plays (Studio and every Runner). Change anything, save, and
// press Reload in Plug-ins. The reference is docs/PLUGINS.md.

export function activate(oex) {
  // ---------------------------------------------------------------- a layer
  // Screens ▸ Add layer ▸ Plug-ins ▸ Analogue clock. Its fields appear in the inspector.
  oex.layers.register({
    type: 'clock',
    label: 'Analogue clock',
    icon: '🕐',
    size: [400, 400],
    help: 'The time of day on a clock face. Pressing it sends the event "clock-pressed".',
    fields: [
      { key: 'face', label: 'Face colour', kind: 'color' },
      { key: 'hands', label: 'Hands colour', kind: 'color' },
      { key: 'seconds', label: 'Second hand', kind: 'bool' },
      { key: 'offset', label: 'Hours ahead of this computer', kind: 'number', min: -12, max: 14, step: 0.5 },
    ],
    defaults: { face: '#f6f8fa', hands: '#1f2328', seconds: true, offset: 0 },
    create(api) {
      const g = api.canvas.getContext('2d');
      const hand = (angle, length, width, color) => {
        g.strokeStyle = color;
        g.lineWidth = width;
        g.lineCap = 'round';
        g.beginPath();
        g.moveTo(0, 0);
        g.lineTo(Math.sin(angle) * length, -Math.cos(angle) * length);
        g.stroke();
      };
      return {
        update({ config }) {
          const w = api.canvas.width, h = api.canvas.height;
          const r = Math.min(w, h) / 2 - 6;
          const now = new Date(Date.now() + (config.offset || 0) * 3600e3);
          const s = now.getSeconds() + now.getMilliseconds() / 1000;
          const m = now.getMinutes() + s / 60;
          const hr = (now.getHours() % 12) + m / 60;
          g.clearRect(0, 0, w, h);
          g.save();
          g.translate(w / 2, h / 2);
          g.fillStyle = config.face;
          g.beginPath();
          g.arc(0, 0, r, 0, Math.PI * 2);
          g.fill();
          for (let i = 0; i < 60; i++) {
            const a = (i / 60) * Math.PI * 2, long = i % 5 === 0;
            g.strokeStyle = config.hands;
            g.lineWidth = long ? r * 0.03 : r * 0.012;
            g.beginPath();
            g.moveTo(Math.sin(a) * r * (long ? 0.82 : 0.9), -Math.cos(a) * r * (long ? 0.82 : 0.9));
            g.lineTo(Math.sin(a) * r * 0.96, -Math.cos(a) * r * 0.96);
            g.stroke();
          }
          hand((hr / 12) * Math.PI * 2, r * 0.5, r * 0.06, config.hands);
          hand((m / 60) * Math.PI * 2, r * 0.75, r * 0.04, config.hands);
          if (config.seconds) hand((s / 60) * Math.PI * 2, r * 0.85, r * 0.015, '#cf222e');
          g.restore();
        },
        pointer(e) {
          if (e.type === 'down') api.emit('clock-pressed', new Date().toLocaleTimeString());
        },
      };
    },
  });

  // ---------------------------------------------------------------- a mixer source
  // Mixer ▸ Sources ▸ From plug-ins ▸ Star drift (parameters show on the clip).
  const stars = Array.from({ length: 400 }, () => [Math.random(), Math.random(), Math.random()]);
  oex.sources.register({
    id: 'stars',
    name: 'Star drift',
    params: [
      { key: 'speed', label: 'Speed', kind: 'float', min: 0, max: 4, default: 1 },
      { key: 'count', label: 'Stars', kind: 'int', min: 10, max: 400, default: 200 },
    ],
    canvas(ctx, w, h, p, time) {
      ctx.fillStyle = '#05070d';
      ctx.fillRect(0, 0, w, h);
      for (let i = 0; i < p.count; i++) {
        const [x, y, z] = stars[i];
        const sx = ((x + time * p.speed * 0.02 * (0.3 + z)) % 1) * w;
        ctx.fillStyle = \`rgba(230, 237, 243, \${0.3 + z * 0.7})\`;
        ctx.fillRect(sx, y * h, 1 + z * 2, 1 + z * 2);
      }
    },
  });
  // The scan-line effect is the ISF file in shaders/ (plugin.json lists it).

  // ---------------------------------------------------------------- a node operator
  // Nodes ▸ CHOP ▸ Plug-ins ▸ Time of Day: hour, minute, second and how much of the day has gone.
  oex.nodes.define({
    type: 'daytime',
    family: 'CHOP',
    label: 'Time of Day',
    inputs: [0, 0],
    params: [],
    help: 'The time on this computer: hour, minute, second and day (0 at midnight to 1).',
    cook() {
      const d = new Date();
      const day = (d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds()) / 86400;
      return { chans: { names: ['hour', 'minute', 'second', 'day'], values: [d.getHours(), d.getMinutes(), d.getSeconds(), day].map((v) => Float32Array.of(v)) } };
    },
  });

  // ---------------------------------------------------------------- an action
  // Interactions ▸ Do ▸ Plug-in action ▸ Stamp the time.
  oex.actions.register({
    type: 'stamp',
    label: 'Stamp the time into a variable',
    fields: [{ key: 'var', label: 'Variable', kind: 'var' }],
    defaults: { var: 'last_time' },
    describe: (p) => \`put the time into \${p.var}\`,
    run(p, ctx) {
      ctx.set(p.var, new Date().toLocaleTimeString());
    },
  });

  // ---------------------------------------------------------------- a background service
  // Keeps the variable "hour" up to date while the exhibit plays (on its main computer).
  oex.services.register({
    id: 'hour',
    label: 'Hour of day',
    start(ctx) {
      const tick = () => ctx.set(oex.settings.hourVariable || 'hour', new Date().getHours());
      tick();
      const timer = setInterval(tick, 60000);
      return () => clearInterval(timer);
    },
  });
}
`;

const STUDIO = `// Runs only in Studio: workspaces and commands for the people who make exhibits.

export function activate(oex) {
  // A workspace in the rail (Plug-in tools ▸ Notes): notes kept in the exhibit file.
  oex.studio.addWorkspace({
    id: 'notes',
    label: 'Notes',
    icon: '📝',
    mount(el) {
      el.innerHTML = '<div style="padding:16px 20px;max-width:820px"><h2>Exhibit notes</h2>' +
        '<p class="muted">Kept in the exhibit file (this plug-in\\'s own data).</p>' +
        '<textarea style="width:100%;height:60vh;font-family:var(--mono)"></textarea></div>';
      const box = el.querySelector('textarea');
      box.value = oex.studio.data()?.text ?? '';
      const keep = () => oex.studio.setData({ text: box.value });
      box.addEventListener('change', keep);
      return () => box.removeEventListener('change', keep);
    },
  });

  // A command in Find (Ctrl+K).
  oex.studio.addCommand({
    id: 'count-layers',
    label: 'Count the layers in every scene',
    run() {
      const d = oex.studio.doc();
      const n = d.scenes.reduce((a, s) => a + s.layers.length, 0);
      oex.studio.toast(\`\${n} layers in \${d.scenes.length} scenes\`, 'info');
    },
  });
}
`;

const SCANLINES = `/*{
  "DESCRIPTION": "Horizontal scan lines, like an old monitor",
  "CREDIT": "OpenExhibit plug-in template",
  "ISFVSN": "2",
  "CATEGORIES": ["Stylize"],
  "INPUTS": [
    { "NAME": "inputImage", "TYPE": "image" },
    { "NAME": "lines", "LABEL": "Lines", "TYPE": "float", "DEFAULT": 240.0, "MIN": 20.0, "MAX": 1080.0 },
    { "NAME": "strength", "LABEL": "Strength", "TYPE": "float", "DEFAULT": 0.35, "MIN": 0.0, "MAX": 1.0 }
  ]
}*/

void main() {
  vec4 c = IMG_THIS_PIXEL(inputImage);
  float s = 0.5 + 0.5 * sin(isf_FragNormCoord.y * lines * 3.14159265);
  gl_FragColor = vec4(c.rgb * (1.0 - strength * s), c.a);
}
`;

const README = `# {name}

An OpenExhibit plug-in (id \`{id}\`).

* \`plugin.json\` — what it is and which files to load.
* \`main.js\` — loaded wherever the exhibit plays: layers, mixer sources, node operators,
  actions and background services.
* \`studio.js\` — loaded only in Studio: workspaces and commands.
* \`shaders/\` — ISF shaders listed in plugin.json become mixer effects (with an \`inputImage\`)
  or sources.

\`permissions\` in plugin.json say what it uses (here: variables, and the exhibit for the notes);
\`settings\` are set on each computer in Plug-ins ▸ Settings and arrive as \`oex.settings\`.

Edit the files (in Studio's Plug-ins workspace, or any editor) and press **Reload**. When an
exhibit uses something this plug-in adds, Studio copies the plug-in into the exhibit so it plays
on every computer; after changing it, press **Update the exhibit's copy**.

Share it with **Export** (a \`.oexplugin\` file) — others install it with **Install…**.
`;
