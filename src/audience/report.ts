// The report of a live session, as a printable page (print it to PDF): who took part (with their join answers),
// the team and personal scores, every slide with its results as a small chart, the right-answer rate of each quiz
// question, and the questions people asked.

const esc = (s: unknown) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const COLORS = ['#e5534b', '#3b82f6', '#d29922', '#3fb950', '#a371f7', '#ec6cb9', '#39c5cf', '#f0883e'];

/** Horizontal bars as an SVG (labels on the left, counts on the right). */
function bars(labels: string[], values: number[], good: number[] = []): string {
  const max = Math.max(1, ...values), total = Math.max(1, values.reduce((a, b) => a + b, 0)), rowH = 22, w = 560;
  const rows = labels.map((l, i) => {
    const bw = ((w - 240) * values[i]) / max;
    return `<text x="150" y="${i * rowH + 15}" text-anchor="end" font-size="12">${good.includes(i) ? '✓ ' : ''}${esc(l.length > 26 ? `${l.slice(0, 25)}…` : l)}</text><rect x="158" y="${i * rowH + 4}" width="${Math.max(2, bw)}" height="14" rx="3" fill="${good.includes(i) ? '#2da44e' : COLORS[i % COLORS.length]}"/><text x="${164 + Math.max(2, bw)}" y="${i * rowH + 15}" font-size="12">${values[i]} (${Math.round((100 * values[i]) / total)} %)</text>`;
  });
  return `<svg width="${w}" height="${labels.length * rowH + 4}" viewBox="0 0 ${w} ${labels.length * rowH + 4}" xmlns="http://www.w3.org/2000/svg">${rows.join('')}</svg>`;
}

export function reportHtml(r: any): string {
  const form: { id: string; label: string }[] = r.settings?.joinForm ?? [];
  const started = r.started ? new Date(r.started).toLocaleString() : '';
  const people: any[] = r.people ?? [];
  const slides: any[] = r.slides ?? [];
  const quiz = slides.filter((x) => x.correctCount !== undefined && x.answered);
  const section = (x: any) => {
    const s = x.slide ?? {};
    const opts: string[] = (s.options ?? []).map((o: any) => o.text);
    const right: number[] = Array.isArray(x.correct) ? x.correct : [];
    let body = '';
    if (x.counts && opts.length) body = bars(opts, x.counts, right);
    else if (x.words?.length) body = bars(x.words.slice(0, 12).map((w: any) => w[0]), x.words.slice(0, 12).map((w: any) => w[1]));
    else if (x.averages?.length) body = `<table>${(s.statements ?? []).map((st: string, i: number) => `<tr><td>${esc(st)}</td><td class="num">${Number(x.averages[i] ?? 0).toFixed(1)} / ${s.max ?? 5}</td></tr>`).join('')}</table>`;
    else if (x.ideas?.length) body = `<ol>${x.ideas.slice(0, 15).map((i: any) => `<li>${esc(i.text)}${i.votes ? ` <span class="muted">(${i.votes} votes)</span>` : ''}</li>`).join('')}</ol>`;
    else if (x.values?.length) body = `<p>Average ${Number(x.average ?? 0).toFixed(2)} from ${x.values.length} answers${x.correct?.answer !== undefined ? `; the answer was ${esc(x.correct.answer)}` : ''}.</p>`;
    const rate = x.correctCount !== undefined && x.answered ? `<p class="muted">${x.correctCount} of ${x.answered} right (${Math.round((100 * x.correctCount) / x.answered)} %)</p>` : x.answered ? `<p class="muted">${x.answered} answered</p>` : '';
    return `<section><h3>${x.index}. ${esc(s.title || '(content)')}</h3><p class="muted">${esc(s.type)}</p>${rate}${body}</section>`;
  };
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(r.title)} — report</title><style>
body { font: 13px/1.45 'Noto Sans', system-ui, sans-serif; color: #1f2328; margin: 28px; }
h1 { font-size: 24px; margin: 0 0 4px; } h2 { font-size: 17px; margin: 22px 0 8px; border-bottom: 1px solid #d0d7de; padding-bottom: 4px; } h3 { font-size: 14px; margin: 14px 0 2px; }
.muted { color: #59636e; } table { border-collapse: collapse; } td, th { padding: 3px 10px 3px 0; text-align: left; border-bottom: 1px solid #eaeef2; } .num { text-align: right; font-variant-numeric: tabular-nums; }
section { break-inside: avoid; } .facts td:first-child { color: #59636e; }
@media print { body { margin: 12mm; } }
</style></head><body>
<h1>${esc(r.title)}</h1>
<table class="facts"><tr><td>Session</td><td>${esc(String(r.code ?? '').replace(/(\d{3})(\d{3})/, '$1 $2'))}${started ? ` · started ${esc(started)}` : ''}</td></tr>
<tr><td>Took part</td><td>${people.length}</td></tr>
${quiz.length ? `<tr><td>Quiz questions</td><td>${quiz.length} · ${Math.round((100 * quiz.reduce((n, x) => n + x.correctCount, 0)) / Math.max(1, quiz.reduce((n, x) => n + x.answered, 0)))} % of answers right</td></tr>` : ''}</table>
${(r.teams ?? []).length ? `<h2>Teams</h2><table><tr><th>Team</th><th class="num">Score</th><th class="num">People</th></tr>${r.teams.map((t: any) => `<tr><td>${esc(t.team)}</td><td class="num">${Math.round(t.score)}</td><td class="num">${t.members}</td></tr>`).join('')}</table>` : ''}
<h2>People</h2>
<table><tr><th class="num">#</th><th>Name</th>${people.some((p) => p.team) ? '<th>Team</th>' : ''}${form.map((f) => `<th>${esc(f.label)}</th>`).join('')}<th class="num">Right</th><th class="num">Score</th></tr>
${people.map((p) => `<tr><td class="num">${p.rank}</td><td>${esc(p.name)}</td>${people.some((q) => q.team) ? `<td>${esc(p.team)}</td>` : ''}${form.map((f) => `<td>${esc(p.fields?.[f.id] ?? '')}</td>`).join('')}<td class="num">${p.right}/${p.answered}</td><td class="num">${Math.round(p.score)}</td></tr>`).join('')}</table>
<h2>Slides</h2>
${slides.map(section).join('\n')}
${(r.qa ?? []).length ? `<h2>Questions asked</h2><ol>${r.qa.map((q: any) => `<li>${esc(q.text)} <span class="muted">— ${esc(q.name || 'anonymous')}${q.votes ? `, ${q.votes} votes` : ''}${q.answered ? ', answered' : ''}</span></li>`).join('')}</ol>` : ''}
</body></html>`;
}
