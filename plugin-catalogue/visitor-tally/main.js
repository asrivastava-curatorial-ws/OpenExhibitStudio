// Visitor tally: "Add to the tally" and "Start the tally again" actions. The total and today's count
// are kept on this computer (the plug-in's own storage), so they survive a restart; the variables
// <name>_total and <name>_today show them (<name> is set in Plug-ins ▸ Settings, "tally" at first).

const today = () => new Date().toISOString().slice(0, 10);

export function activate(oex) {
  const name = oex.settings.variable || 'tally';
  const read = () => {
    const s = oex.storage.all();
    return { total: s.total ?? 0, day: s.day ?? today(), today: s.day === today() ? (s.today ?? 0) : 0 };
  };
  const show = (ctx, t) => {
    ctx.set(`${name}_total`, t.total);
    ctx.set(`${name}_today`, t.today);
  };
  const keep = async (t) => {
    await oex.storage.set('total', t.total);
    await oex.storage.set('today', t.today);
    await oex.storage.set('day', today());
  };

  oex.actions.register({
    type: 'add',
    label: 'Add to the tally',
    fields: [{ key: 'amount', label: 'How many', kind: 'number', min: 1, max: 1000 }],
    defaults: { amount: 1 },
    describe: (p) => `add ${p.amount} to the tally`,
    async run(p, ctx) {
      const t = read();
      const n = Math.max(1, Math.round(Number(p.amount) || 1));
      const next = { total: t.total + n, today: t.today + n };
      await keep(next);
      show(ctx, next);
    },
  });

  oex.actions.register({
    type: 'reset',
    label: 'Start the tally again',
    describe: () => 'start the tally again',
    async run(_p, ctx) {
      const next = { total: 0, today: 0 };
      await keep(next);
      show(ctx, next);
    },
  });

  // Shows the kept counts when the exhibit starts.
  oex.services.register({
    id: 'show',
    label: 'Tally variables',
    start(ctx) {
      show(ctx, read());
    },
  });
}
