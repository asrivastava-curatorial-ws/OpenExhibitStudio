import { rk4, fmt, clamp } from 'simulatorium/index.js';
import { use, text, arrow, glow, roundRect } from 'simulatorium/schematic.js';
import { GRAVITY, springRates, pendulumRates, springPeriod, pendulumPeriod, springEnergy, pendulumEnergy, PeriodMeter } from './model.js';

export default async function main(sim) {
  const th = sim.theme, ui = sim.ui;
  const presets = await sim.json('presets.json');
  let scene = sim.scene === 'pendulum' ? 'pendulum' : 'spring';
  const S = { ...presets.spring };      // m, k, c, F0, f, x0
  const P = { ...presets.pendulum };    // L, g, b, a0 (degrees)
  let y = [0, 0], t = 0, peak = 0, trail = [];
  const meter = new PeriodMeter();
  const release = () => {
    y = scene === 'spring' ? [S.x0, 0] : [(P.a0 * Math.PI) / 180, 0];
    t = 0; peak = 0; trail = []; meter.reset();
    plot.clear(); phase.clear();
  };

  // ---------------------------------------------------------------- controls
  const top = ui.panel('Oscillator', { collapsible: false });
  top.segmented({ value: scene, options: [{ value: 'spring', label: 'Spring' }, { value: 'pendulum', label: 'Pendulum' }], onChange: (v) => { scene = v; sim.setScene(v); show(); release(); } });
  const springBox = ui.panel('Mass on a spring');
  const mass = springBox.slider({ label: 'Mass', min: 0.2, max: 5, step: 0.1, value: S.m, unit: 'kg', nudge: true, onInput: (v) => (S.m = v) });
  const stiff = springBox.slider({ label: 'Stiffness', min: 2, max: 100, step: 1, value: S.k, unit: 'N/m', onInput: (v) => (S.k = v) });
  springBox.slider({ label: 'Friction', min: 0, max: 2, step: 0.05, value: S.c, unit: 'N·s/m', onInput: (v) => (S.c = v) });
  const push = springBox.slider({ label: 'Push', min: 0, max: 5, step: 0.1, value: S.F0, unit: 'N', onInput: (v) => (S.F0 = v) });
  const rhythm = springBox.slider({ label: 'Push rhythm', min: 0.1, max: 2, step: 0.01, value: S.f, unit: 'Hz', digits: 2, onInput: (v) => (S.f = v) });
  const pendBox = ui.panel('Pendulum');
  const length = pendBox.slider({ label: 'Length', min: 0.2, max: 3, step: 0.05, value: P.L, unit: 'm', digits: 2, onInput: (v) => (P.L = v) });
  pendBox.slider({ label: 'Start angle', min: 5, max: 170, step: 1, value: P.a0, unit: '°', onChange: (v) => { P.a0 = v; release(); } });
  pendBox.slider({ label: 'Friction', min: 0, max: 0.5, step: 0.01, value: P.b, unit: '1/s', digits: 2, onInput: (v) => (P.b = v) });
  const world = pendBox.select({ label: 'Gravity of', value: 'earth', options: [{ value: 'earth', label: 'Earth (9.81 m/s²)' }, { value: 'moon', label: 'the Moon (1.62 m/s²)' }, { value: 'mars', label: 'Mars (3.71 m/s²)' }, { value: 'jupiter', label: 'Jupiter (24.8 m/s²)' }], onChange: (v) => (P.g = GRAVITY[v]) });
  const run = ui.panel('Run');
  run.buttons([
    { label: 'Let go', kind: 'primary', title: 'Pull it to the start and let go', onClick: () => { release(); sim.beep('click'); } },
    { label: 'Stop', onClick: () => { y = [0, 0]; meter.reset(); } },
  ]);
  const bars = run.toggle({ label: 'Show the energy', value: true });
  const r = run.readouts({
    period: { label: 'Timed period', unit: 's', digits: 3 },
    natural: { label: 'Formula', unit: 's', digits: 3, title: 'T = 2π√(m/k) or 2π√(L/g)' },
    swings: { label: 'Swings', digits: 0 },
    energy: { label: 'Energy', unit: 'J', digits: 2 },
  });
  const level = run.bar({ label: 'Energy left', min: 0, max: 100, unit: '%', digits: 0, zones: [{ from: 0, to: 10, state: 'warn' }] });
  const ann = run.annunciator([{ id: 'res', label: 'RESONANCE' }, { id: 'still', label: 'AT REST' }, { id: 'big', label: 'BIG SWING' }], { cols: 3 });
  const table = run.table({ columns: [{ label: 'Swing', key: 'n', num: true }, { label: 'Period (s)', key: 'p', num: true }] });
  const card = ui.card('tr', 'Now');
  const now = card.readouts({ t: { label: 'Time', unit: 's', digits: 1 }, pos: { label: 'Position', digits: 2 } }, { cols: 2 });
  card.note('Formula: *T* = 2π√(*m*/*k*)');

  const plot = ui.plot({ title: 'Position and speed', height: 140, x: { window: 15, label: 's' }, y: { label: 'm or rad' }, y2: { label: 'm/s or rad/s' },
    series: [{ id: 'pos', label: 'position', color: 0 }, { id: 'vel', label: 'speed', color: 1, axis: 'y2', dash: [5, 4] }] });
  const phase = ui.plot({ title: 'Phase portrait', mode: 'xy', height: 140, x: { label: 'position' }, y: { label: 'speed' }, series: [{ id: 'path', label: 'path', color: 2 }] });

  const show = () => {
    springBox.show(scene === 'spring');
    pendBox.show(scene === 'pendulum');
    sim.title(scene === 'spring' ? 'Mass on a spring' : 'Pendulum');
  };
  show();

  // ---------------------------------------------------------------- guided experiments
  const guide = sim.guide({
    intro: 'Everything that swings keeps its own rhythm. Find out what sets it.',
    experiments: [
      {
        id: 'mass', title: 'Does a heavier mass swing faster or slower?', minutes: 3, level: 'starter',
        setup: () => { scene = 'spring'; sim.setScene('spring'); show(); S.k = 20; stiff.value = 20; S.F0 = 0; push.value = 0; release(); },
        steps: [
          { text: 'Set the **mass** to **0.5 kg** and count three swings.', hint: 'Use the Mass slider, then Let go.', done: () => Math.abs(S.m - 0.5) < 0.051 && meter.count >= 3 },
          { text: () => `Now **4 kg**. The period was ${fmt(meter.period, 2)} s: is it longer now?`, done: () => Math.abs(S.m - 4) < 0.051 && meter.count >= 3 },
        ],
        outro: 'Eight times the mass makes each swing about **2.8 times** as long: the period grows with the **square root** of the mass, *T* = 2π√(*m*/*k*).',
      },
      {
        id: 'length', title: 'A longer pendulum', minutes: 3,
        setup: () => { scene = 'pendulum'; sim.setScene('pendulum'); show(); P.b = 0; release(); },
        steps: [
          { text: 'Make the pendulum **0.5 m** long and watch three swings.', done: () => Math.abs(P.L - 0.5) < 0.026 && meter.count >= 3 },
          { text: 'Now **2 m**: four times as long.', done: () => Math.abs(P.L - 2) < 0.026 && meter.count >= 3 },
          { text: 'Take it to **the Moon**. What happens to the rhythm?', done: () => P.g === GRAVITY.moon && meter.count >= 2 },
        ],
        outro: 'Four times the length doubles the period; weaker gravity makes it slower: *T* = 2π√(*L*/*g*). The mass of the bob does not matter.',
      },
      {
        id: 'resonance', title: 'Push at the right rhythm', minutes: 4,
        setup: () => { scene = 'spring'; sim.setScene('spring'); show(); S.m = 1; mass.value = 1; S.k = 20; stiff.value = 20; S.F0 = 0; push.value = 0; S.f = 0.3; rhythm.value = 0.3; y = [0, 0]; meter.reset(); },
        steps: [
          { text: 'Give it a gentle **push** of **1 N**.', done: () => S.F0 >= 0.95 },
          { text: 'Change the **push rhythm** until the swings grow big.', hint: 'Watch the RESONANCE light and the Formula read-out: rhythm = 1 / period.', done: () => peak > 0.5 },
        ],
        outro: 'At its own rhythm, about **0.71 Hz** here, every push adds to the swing: this is **resonance**. Bridges, swings and radios all have it.',
      },
    ],
  });
  void guide;

  // ---------------------------------------------------------------- the picture
  const view = sim.canvas();
  let resonant = false, lastShare = 0;
  const runs = sim.store.get('runs', 0) + 1;
  sim.store.set('runs', runs);
  sim.toast(`Run ${runs} on this screen`, 'good', 2);

  sim.loop((dt) => {
    const p = scene === 'spring' ? S : P;
    const f = scene === 'spring' ? springRates(S) : pendulumRates(P);
    const n = Math.max(1, Math.ceil(dt / 0.002));
    meter.dt = dt / n;
    for (let i = 0; i < n; i++) {
      y = rk4(f, t, y, dt / n);
      t += dt / n;
      meter.sample(t, y[0]);
    }
    if (meter.count && table.lastCount !== meter.count) {
      table.lastCount = meter.count;
      table.rows = [{ n: meter.count, p: meter.period.toFixed(3) }, ...(table.rows ?? [])].slice(0, 5);
      table.set(table.rows);
    }
    peak = Math.max(peak * Math.exp(-dt / 6), Math.abs(y[0]));
    const E = scene === 'spring' ? springEnergy(S, y) : pendulumEnergy(P, y);
    const E0 = scene === 'spring' ? springEnergy(S, [S.x0, 0]) : pendulumEnergy(P, [(P.a0 * Math.PI) / 180, 0]);
    const T0 = scene === 'spring' ? springPeriod(S) : pendulumPeriod(P);
    r.set({ period: meter.count ? meter.period : '—', natural: T0, swings: meter.count, energy: E });
    level.set(clamp((100 * E) / (E0 || 1), 0, 100));
    now.set({ t, pos: y[0] });
    const nearRes = scene === 'spring' && S.F0 > 0 && Math.abs(S.f - 1 / T0) < 0.05 / T0;
    ann.set('res', nearRes ? (peak > 0.5 ? 'alarm' : 'warn') : 'off');
    ann.set('still', Math.abs(y[0]) < 1e-3 && Math.abs(y[1]) < 1e-3 ? 'ok' : 'off');
    ann.set('big', peak > 0.5 ? 'warn' : 'off');
    if (nearRes && peak > 0.5 && !resonant) {
      resonant = true;
      sim.exhibit?.emit('resonance', +S.f.toFixed(2));
      sim.beep('alarm');
    } else if (!nearRes) resonant = false;
    // The exhibit's variables: the period, once a second.
    if (sim.exhibit && t - lastShare > 1 && meter.count) {
      lastShare = t;
      sim.exhibit.set('period', +meter.period.toFixed(3));
    }
    plot.push(t, { pos: y[0], vel: y[1] });
    trail.push([y[0], y[1]]);
    if (trail.length > 600) trail.shift();
    if (Math.floor(t * 10) !== Math.floor((t - dt) * 10)) phase.set('path', trail);
    phase.point('path', y[0], y[1]);
    draw(E, E0);
  });

  function draw(E, E0) {
    const { ctx, width, height } = view;
    ctx.fillStyle = th.stage;
    ctx.fillRect(0, 0, width, height);
    use(view, 1000, 640, () => {
      ctx.strokeStyle = th.line;
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(250, 60); ctx.lineTo(750, 60); ctx.stroke();
      for (let i = 0; i < 20; i++) { ctx.beginPath(); ctx.moveTo(260 + i * 25, 60); ctx.lineTo(245 + i * 25, 45); ctx.stroke(); }
      if (scene === 'spring') drawSpring(); else drawPendulum();
      if (bars.value) {
        const k = clamp(E / (E0 || 1), 0, 1.6);
        ctx.fillStyle = th.card; roundRect(ctx, 880, 120, 50, 400, 8); ctx.fill();
        ctx.fillStyle = th.warn; roundRect(ctx, 880, 520 - 400 * (k / 1.6), 50, 400 * (k / 1.6), 8); ctx.fill();
        text(ctx, 'energy', 905, 545, { align: 'center', color: th.muted, size: 16 });
      }
      text(ctx, `t = ${fmt(t, 1)} s`, 40, 610, { color: th.muted, size: 18, font: th.fontMono });
    }, 8);
  }

  function drawSpring() {
    const x = y[0], top = 60, rest = 330, py = rest + x * 300, mx = 500;
    const coils = 14, w = 40;
    ctx().beginPath();
    ctx().moveTo(mx, top);
    for (let i = 1; i <= coils; i++) ctx().lineTo(mx + (i % 2 ? w : -w), top + ((py - 50 - top) * i) / (coils + 1));
    ctx().lineTo(mx, py - 50);
    ctx().strokeStyle = th.ink; ctx().lineWidth = 4; ctx().stroke();
    ctx().setLineDash([8, 8]); ctx().strokeStyle = th.muted; ctx().lineWidth = 1.5;
    ctx().beginPath(); ctx().moveTo(380, rest); ctx().lineTo(620, rest); ctx().stroke(); ctx().setLineDash([]);
    text(ctx(), 'rest', 630, rest, { color: th.muted, size: 16 });
    const size = 50 + 18 * Math.sqrt(S.m);
    glow(ctx(), mx, py, size, th.accent, 0.25);
    ctx().fillStyle = th.accent; roundRect(ctx(), mx - size / 2, py - 50, size, size * 0.9, 10); ctx().fill();
    text(ctx(), `${fmt(S.m, 1)} kg`, mx, py - 50 + size * 0.45, { align: 'center', color: th.bg, weight: 700, size: 20 });
    if (Math.abs(x) > 0.02) arrow(ctx(), mx + 120, rest, mx + 120, py, { color: th.warn, width: 3 });
    if (S.F0 > 0) text(ctx(), `pushed ${fmt(S.f, 2)} times a second`, 500, 600, { align: 'center', color: th.info, size: 18 });
  }

  function drawPendulum() {
    const px = 500, py = 60, len = 120 + 140 * P.L, a = y[0];
    const bx = px + len * Math.sin(a), by = py + len * Math.cos(a);
    ctx().strokeStyle = th.muted; ctx().lineWidth = 1.5; ctx().setLineDash([6, 6]);
    ctx().beginPath(); ctx().arc(px, py, len, Math.PI / 2 - 1.2, Math.PI / 2 + 1.2); ctx().stroke(); ctx().setLineDash([]);
    ctx().strokeStyle = th.ink; ctx().lineWidth = 3;
    ctx().beginPath(); ctx().moveTo(px, py); ctx().lineTo(bx, by); ctx().stroke();
    glow(ctx(), bx, by, 60, th.accent, 0.3);
    ctx().fillStyle = th.accent; ctx().beginPath(); ctx().arc(bx, by, 26, 0, Math.PI * 2); ctx().fill();
    ctx().fillStyle = th.ink; ctx().beginPath(); ctx().arc(px, py, 6, 0, Math.PI * 2); ctx().fill();
    text(ctx(), `${fmt((a * 180) / Math.PI, 0)}°`, px + 30, py + 40, { color: th.warn, size: 20, weight: 700 });
    text(ctx(), `${fmt(P.L, 2)} m · g = ${fmt(P.g, 2)} m/s²`, 500, 600, { align: 'center', color: th.muted, size: 18 });
  }
  const ctx = () => view.ctx;

  release();
  void world; void length;
}
