// Books: digital flipbooks, projected books and printed books whose pages are recognised.
// Pages are the scenes of the book's screen, in order.

import { useState } from 'preact/hooks';
import type { Action, Device, Rule, Scene } from '../shared/model';
import { clone, newId } from '../shared/model';
import { makeLayer, makeScene, scenesOf, makeRule } from '../shared/defs';
import { doc, update, sceneId, workspace, coreState } from './state';
import { pdfPages, importDialog } from './media-import';
import { markerSvg } from '../engine/vision';
import { AssetPicker } from './inspector';
import { assetUrl, printHtml } from '../shared/api';
import { Field, Num, Select, Check, Section, Empty, confirmBox, toast, errorToast } from '../ui/kit';

const TURN_TAG = 'page-turn';

export function BookWorkspace() {
  const d = doc.value!;
  const guess = d.screens.find((s) => /book/i.test(s.name)) ?? d.screens[0];
  const [screenId, setScreenId] = useState(guess?.id ?? '');
  const screen = d.screens.find((s) => s.id === screenId) ?? guess;
  if (!screen) return <Empty>Add a screen first.</Empty>;
  const pages = scenesOf(d, screen.id);
  return (
    <div style={{ display: 'grid', gridTemplateColumns: '1fr 380px', height: '100%' }}>
      <div class="scroll" style={{ padding: '14px', minHeight: 0 }}>
        <div class="row" style={{ marginBottom: '10px' }}>
          <h2 class="grow" style={{ margin: 0 }}>Book</h2>
          <Field label="Book screen" inline><Select value={screen.id} onChange={setScreenId} options={d.screens.map((s) => [s.id, `${s.name} (${s.width}×${s.height})`] as [string, string])} /></Field>
        </div>
        <p class="hint" style={{ marginTop: 0 }}>Every scene of this screen is a page, in this order. Visitors turn pages with buttons or swipes; printed books can turn them by themselves (markers, sensors or RFID).</p>
        <Pages pages={pages} screenW={screen.width} screenH={screen.height} />
      </div>
      <div class="scroll" style={{ borderLeft: '1px solid var(--border)', background: 'var(--bg2)', padding: '12px', minHeight: 0 }}>
        <MakePages screenId={screen.id} w={screen.width} h={screen.height} />
        <Turning screenId={screen.id} pages={pages} />
        <Physical screenId={screen.id} pages={pages.length} />
      </div>
    </div>
  );
}

function Pages(p: { pages: Scene[]; screenW: number; screenH: number }) {
  const move = (id: string, delta: number) => update((d) => {
    // Swap with the neighbouring page of the same screen (pages are scenes of the same size).
    const same = d.scenes.map((s, i) => [s, i] as const).filter(([s]) => s.width === p.screenW && s.height === p.screenH);
    const k = same.findIndex(([s]) => s.id === id);
    const j = k + delta;
    if (k < 0 || j < 0 || j >= same.length) return;
    const a = same[k][1], b = same[j][1];
    [d.scenes[a], d.scenes[b]] = [d.scenes[b], d.scenes[a]];
  });
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))', gap: '10px' }}>
      {p.pages.map((s, i) => {
        const img = s.layers.find((l) => l.type === 'image' && l.props.asset);
        const a = img ? doc.value!.assets[img.props.asset] : null;
        return (
          <div key={s.id} class="card" style={{ padding: '6px' }}>
            <div style={{ aspectRatio: `${p.screenW} / ${p.screenH}`, background: s.background, borderRadius: '4px', overflow: 'hidden', display: 'grid', placeItems: 'center', cursor: 'pointer' }}
              onClick={() => { sceneId.value = s.id; workspace.value = 'screens'; }} title="Edit this page">
              {a ? <img src={assetUrl(a)} style={{ maxWidth: '100%', maxHeight: '100%' }} onError={(e) => ((e.currentTarget as HTMLImageElement).style.display = 'none')} /> : <span class="muted small">{s.layers.length} layers</span>}
            </div>
            <div class="row small" style={{ marginTop: '4px' }}>
              <b>{i + 1}</b><span class="grow" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.name}</span>
              <button class="icon ghost" disabled={i === 0} onClick={() => move(s.id, -1)}>◀</button>
              <button class="icon ghost" disabled={i === p.pages.length - 1} onClick={() => move(s.id, 1)}>▶</button>
            </div>
          </div>
        );
      })}
      <button class="card" style={{ cursor: 'pointer', minHeight: '120px' }} onClick={() => {
        const s = makeScene(`Page ${p.pages.length + 1}`, p.screenW, p.screenH, p.pages[0]?.background ?? '#0d1117');
        s.transition = p.pages[0]?.transition ?? { type: 'page-turn', duration: 0.7 };
        update((d) => void d.scenes.push(s));
      }}>＋ Page</button>
    </div>
  );
}

function MakePages(p: { screenId: string; w: number; h: number }) {
  const d = doc.value!;
  const [pdf, setPdf] = useState('');
  const [spread, setSpread] = useState(false);
  const [busy, setBusy] = useState('');
  const make = async () => {
    const a = d.assets[pdf];
    if (!a) return;
    setBusy('Rendering pages…');
    try {
      const imgs = await pdfPages(a, spread ? Math.round(p.w / 2) : p.w, (i, n) => setBusy(`Page ${i} of ${n}…`));
      const scenes: Scene[] = [];
      const step = spread ? 2 : 1;
      for (let i = 0; i < imgs.length; i += step) {
        const s = makeScene(spread ? `Pages ${i + 1}–${i + 2}` : `Page ${i + 1}`, p.w, p.h, '#000000');
        s.transition = { type: 'page-turn', duration: 0.7 };
        const parts = spread ? [imgs[i], imgs[i + 1]] : [imgs[i]];
        parts.forEach((img, k) => {
          if (!img) return;
          const l = makeLayer('image', spread ? (k * p.w) / 2 : 0, 0);
          Object.assign(l, { name: img.name, w: spread ? p.w / 2 : p.w, h: p.h });
          l.props.asset = img.id;
          l.props.fit = 'contain';
          s.layers.push(l);
        });
        scenes.push(s);
      }
      update((x) => void x.scenes.push(...scenes));
      toast(`${scenes.length} pages added`, 'ok');
    } catch (e) {
      errorToast(e);
    }
    setBusy('');
  };
  return (
    <Section title="Pages from a PDF">
      <Field label="PDF"><AssetPicker value={pdf} kind="pdf" onChange={setPdf} /></Field>
      <Check value={spread} onChange={setSpread} label="Two pages side by side (open book, projected spreads)" />
      <div class="row"><button class="primary" disabled={!pdf || !!busy} onClick={make}>Make pages</button>{busy && <span class="pill yellow">{busy}</span>}</div>
      <p class="hint">Or add pictures in Media and drop them onto pages in Screens.</p>
      <button class="small" onClick={() => importDialog(false)}>Add files…</button>
    </Section>
  );
}

function Turning(p: { screenId: string; pages: Scene[] }) {
  const d = doc.value!;
  const [sound, setSound] = useState('');
  const [visible, setVisible] = useState(true);
  const withButtons = p.pages.filter((s) => s.layers.some((l) => l.props?.tag === TURN_TAG)).length;
  const addButtons = () => {
    const turn = (delta: number): Action[] => [{ type: 'page', delta, screen: p.screenId }, ...(sound ? [{ type: 'sound', asset: sound, screen: p.screenId } as Action] : [])];
    update((x) => {
      for (const s of x.scenes) {
        if (!p.pages.some((pg) => pg.id === s.id)) continue;
        s.layers = s.layers.filter((l) => l.props?.tag !== TURN_TAG);
        const i = p.pages.findIndex((pg) => pg.id === s.id);
        const w = Math.round(s.width * 0.12), h = s.height;
        for (const [delta, x0] of [[-1, 0], [1, s.width - w]] as const) {
          if ((delta < 0 && i === 0) || (delta > 0 && i === p.pages.length - 1)) continue;
          const l = visible ? makeLayer('button', x0, Math.round(h / 2 - 60)) : makeLayer('shape', x0, 0);
          if (visible) {
            Object.assign(l, { w: Math.round(w * 0.6), h: 120, x: delta < 0 ? 24 : s.width - Math.round(w * 0.6) - 24 });
            l.props.label = delta < 0 ? '◀' : '▶';
            l.props.background = '#30363dcc';
            l.props.size = 56;
          } else {
            Object.assign(l, { w, h });
            l.props.fill = '';
          }
          l.name = delta < 0 ? 'Previous page' : 'Next page';
          l.props.tag = TURN_TAG;
          l.actions = turn(delta);
          s.layers.push(l);
        }
      }
    });
    toast('Page-turn buttons added to every page', 'ok');
  };
  return (
    <Section title="Turning pages">
      <div class="grid2">
        <Field label="Turn effect"><Select value={p.pages[0]?.transition?.type ?? 'page-turn'} onChange={(type) => update((x) => { for (const s of x.scenes) if (p.pages.some((pg) => pg.id === s.id)) s.transition = { type, duration: s.transition?.duration ?? 0.7 }; })}
          options={[['page-turn', 'Page turn'], ['slide-left', 'Slide'], ['fade', 'Fade'], ['cut', 'Cut']]} /></Field>
        <Field label="Seconds"><Num value={p.pages[0]?.transition?.duration ?? 0.7} min={0} max={3} step={0.1} onChange={(duration) => update((x) => { for (const s of x.scenes) if (p.pages.some((pg) => pg.id === s.id)) s.transition = { ...s.transition, duration }; })} /></Field>
      </div>
      <Field label="Sound when turning (optional)"><AssetPicker value={sound} kind="audio" onChange={setSound} /></Field>
      <Check value={visible} onChange={setVisible} label="Visible arrows (off: invisible edges you tap)" />
      <button class="primary" onClick={addButtons}>{withButtons ? 'Replace' : 'Add'} page-turn buttons on every page</button>
      {withButtons > 0 && <p class="hint">{withButtons} pages have turn buttons.</p>}
      <p class="hint">Keyboards and clickers: add an interaction “When key → Next page” in Interactions.</p>
      {d.screens.length > 1 && <p class="hint">Page actions turn this screen only.</p>}
    </Section>
  );
}

function Physical(p: { screenId: string; pages: number }) {
  const d = doc.value!;
  const value = coreState.value.hw?.values?.page;
  const rule = d.rules.find((r) => r.when.type === 'page' && r.do.some((a) => a.type === 'page' && a.delta === 0));
  const camera = d.devices.find((x) => x.transport === 'vision' && x.channels.some((c) => c.name === 'page'));
  const ensureRule = (x: typeof d) => {
    if (x.rules.some((r) => r.when.type === 'page' && r.do.some((a) => a.type === 'page' && a.delta === 0))) return;
    const r: Rule = { ...makeRule(), name: 'Book pages', when: { type: 'page' }, do: [{ type: 'page', delta: 0, screen: p.screenId }] };
    x.rules.push(r);
  };
  const useMarkers = () => update((x) => {
    ensureRule(x);
    if (!x.devices.some((v) => v.transport === 'vision' && v.channels.some((c) => c.name === 'page'))) {
      const dev: Device = { id: newId('V'), name: 'Book camera', transport: 'vision', protocol: 'binary', node: x.installation.nodes[0]?.id ?? 'pc1', settings: { mode: 'markers', pageOffset: 0 }, channels: [{ name: 'page', direction: 'in', min: 1, max: 999, address: 'page' }, { name: 'marker', direction: 'in', min: -1, max: 1000, address: 'marker' }] };
      x.devices.push(dev);
    }
  });
  const useSensor = () => update((x) => {
    ensureRule(x);
    if (!x.devices.some((v) => v.channels.some((c) => c.name === 'page'))) toast('Name the sensor channel “page” in Hardware (it sends the page number).', 'info', 7000);
  });
  const printMarkers = async () => {
    const n = Math.max(1, p.pages);
    const items: string[] = [];
    for (let i = 1; i <= Math.min(n, 250); i++) items.push(`<figure><div class="m">${await markerSvg(i - Number(camera?.settings.pageOffset ?? 0))}</div><figcaption>Page ${i}</figcaption></figure>`);
    const html = `<!doctype html><meta charset="utf-8"><title>Page markers</title><style>body{font:14px sans-serif;margin:12mm}figure{display:inline-block;width:45mm;margin:4mm;text-align:center;break-inside:avoid}.m svg{width:40mm;height:40mm}</style><p>Print at 100%. Stick each marker in the same corner of its page, flat and unobstructed. Keep at least 4 mm of white around it.</p>${items.join('')}<script>setTimeout(()=>print(),300)</script>`;
    await printHtml(html, 'Page markers').catch(errorToast);
  };
  return (
    <Section title="Printed book (pages recognised)">
      <p class="hint" style={{ marginTop: 0 }}>Turn the projection or screen to the page the visitor opens. Any input channel called <code>page</code> that sends the page number works: printed markers seen by a camera, hall-effect or light sensors, or an RFID reader.</p>
      <div class="col" style={{ gap: '6px' }}>
        <button onClick={useMarkers}>{camera ? '✓ Camera markers set up' : 'Use printed markers and a camera'}</button>
        {camera && <button onClick={printMarkers}>Print markers for {p.pages} pages</button>}
        <button onClick={useSensor}>Use a sensor or RFID reader</button>
      </div>
      {rule ? <p class="hint">✓ “When a book page is detected → turn to the page that arrived” is in Interactions.</p> : null}
      {camera && <p class="hint">The camera runs on the Runner of {d.installation.nodes.find((n) => n.id === camera.node)?.name ?? camera.node}; choose which camera there or in Hardware.</p>}
      <div class="row small"><span class="muted">Page now:</span><span class="pill">{value ?? '—'}</span></div>
      <p class="hint">Projected book: use the “Projected book” layout in Installation, then warp and mask the picture onto the pages.</p>
      {rule && <button class="small danger" onClick={async () => { if (await confirmBox('Stop turning pages from sensors?', 'The interaction is removed; devices stay.', 'Remove', true)) update((x) => void (x.rules = x.rules.filter((r) => r.id !== rule.id))); }}>Remove page detection</button>}
    </Section>
  );
}

export { clone };
