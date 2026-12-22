// Code view and editor, uploading to a board, live testing, exhibit settings, the parts list and
// the wiring guide.
import { useEffect, useLayoutEffect, useState } from 'preact/hooks';
import type { Circuit } from '../../shared/model';
import { api, dialog } from '../../shared/api';
import { BOARDS, BOARD_INDEXES } from '../../circuits/boards';
import { billOfMaterials, wiringGuide } from '../../circuits/checks';
import { generate } from '../../circuits/codegen';
import { Check, Field, Modal, Select, toast, errorToast } from '../../ui/kit';
import { compiled, startRun, updateCircuit } from './model';

// ---------------------------------------------------------------- code

export function codeFor(c: Circuit, lang: 'cpp' | 'micropython'): string {
  if (c.program.mode === 'code') return c.program.code?.text ?? '';
  const prog = compiled.value?.program;
  return prog ? generate(prog, c.name, lang).code : '';
}

export function defaultLang(c: Circuit): 'cpp' | 'micropython' {
  if (c.program.mode === 'code') return c.program.code?.lang ?? 'cpp';
  return BOARDS[c.board].fqbn ? 'cpp' : 'micropython';
}

export function CodePane(p: { c: Circuit }) {
  const c = p.c;
  const board = BOARDS[c.board];
  const editing = c.program.mode === 'code';
  const [lang, setLang] = useState<'cpp' | 'micropython'>(defaultLang(c));
  const language = editing ? c.program.code?.lang ?? 'cpp' : lang;
  const text = editing ? c.program.code?.text ?? '' : codeFor(c, language);
  const lines = text.split('\n').length;
  const langs: ['cpp' | 'micropython', string][] = [...(board.fqbn ? [['cpp', 'Arduino C++'] as ['cpp', string]] : []), ...(board.micropython ? [['micropython', 'MicroPython'] as ['micropython', string]] : [])];
  return (
    <div class="circ-code">
      <div class="row code-bar">
        {langs.length > 1 && (
          <Select value={language} onChange={(l) => (editing ? updateCircuit((cc) => void (cc.program.code = { lang: l, text: cc.program.code?.text ?? '' })) : setLang(l))} options={langs} />
        )}
        <span class="muted small grow">{editing ? '▶ Simulate runs it here (Arduino sketches and MicroPython); Upload puts it on the board.' : 'Made from your program, read-only. Use “Edit as code” to change it by hand.'}</span>
        <button onClick={() => navigator.clipboard.writeText(text).then(() => toast('Code copied', 'ok', 1500))}>Copy</button>
        {!editing && !!text && (
          <button onClick={() => updateCircuit((cc) => Object.assign(cc.program, { mode: 'code', code: { lang: language, text } }))} title="Your blocks, flow or sequence stay saved; switch back any time">
            Edit as code
          </button>
        )}
      </div>
      <div class="code-box">
        <pre class="gutter">{Array.from({ length: lines }, (_, i) => i + 1).join('\n')}</pre>
        {editing ? (
          <textarea
            class="code-text"
            spellcheck={false}
            value={text}
            onInput={(e) => {
              const v = e.currentTarget.value;
              updateCircuit((cc) => void (cc.program.code = { lang: language, text: v }), 'circuit-code');
            }}
            onKeyDown={(e) => {
              if (e.key !== 'Tab') return;
              e.preventDefault();
              const t = e.currentTarget;
              const s = t.selectionStart;
              t.setRangeText('  ', s, t.selectionEnd, 'end');
              t.dispatchEvent(new Event('input', { bubbles: true }));
            }}
          />
        ) : (
          <pre class="code-text">{text || '// Nothing to show yet: add a “when …” block with something inside it.'}</pre>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- ports

export function usePorts(): [{ port: string; label: string }[], () => void] {
  const [ports, setPorts] = useState<{ port: string; label: string }[]>([]);
  const load = () =>
    api('/api/hw/ports')
      .then((r) => setPorts((r.serial ?? []).map((s: any) => ({ port: s.port, label: `${s.port}${s.detail?.product ? ` — ${s.detail.product}` : s.detail?.usb ? ' — USB' : ''}` }))))
      .catch(() => setPorts([]));
  useEffect(() => void load(), []);
  return [ports, load];
}

function useEyesPorts(): [{ port: string; label: string }[], () => void] {
  const [ports, setPorts] = useState<{ port: string; label: string }[]>([]);
  const load = () =>
    api('/api/expeyes/ports')
      .then((r) => setPorts((r.ports ?? []).sort((a: any, b: any) => Number(b.likely) - Number(a.likely)).map((s: any) => ({ port: s.port, label: s.label ?? `${s.port}${s.likely ? ' — looks like an ExpEYES' : ''}` }))))
      .catch(() => setPorts([{ port: 'sim', label: 'Simulated ExpEYES' }]));
  useEffect(() => void load(), []);
  return [ports, load];
}

function PortPicker(p: { value: string; onChange: (v: string) => void; expeyes?: boolean }) {
  const [serial, reloadSerial] = usePorts();
  const [eyes, reloadEyes] = useEyesPorts();
  const ports = p.expeyes ? eyes : serial;
  const reload = p.expeyes ? reloadEyes : reloadSerial;
  // Before the list is shown: a choice made at once is never replaced by the default.
  useLayoutEffect(() => {
    if (!p.value && ports.length) p.onChange(ports.find((q) => /usb|acm|com/i.test(q.port))?.port ?? ports[0].port);
  }, [ports]);
  return (
    <div class="row">
      <Select value={p.value} onChange={p.onChange} options={ports.length ? ports.map((q) => [q.port, q.label] as [string, string]) : [['', 'no USB boards found']]} />
      <button onClick={reload} title="Look again">↻</button>
    </div>
  );
}

function Output(p: { text: string }) {
  if (!p.text) return null;
  return <pre class="circ-output">{p.text}</pre>;
}

function outText(r: any): string {
  return [r.command ? `$ ${r.command}` : '', r.stdout ?? '', r.stderr ?? ''].filter(Boolean).join('\n').trim();
}

// ---------------------------------------------------------------- upload

export function UploadDialog(p: { c: Circuit; onClose: () => void }) {
  const c = p.c;
  const board = BOARDS[c.board];
  const [lang, setLang] = useState<'cpp' | 'micropython'>(defaultLang(c));
  const [port, setPort] = useState(c.port ?? '');
  const [busy, setBusy] = useState('');
  const [out, setOut] = useState('');
  if (c.board === 'expeyes') {
    return (
      <Modal title="Run an ExpEYES" onClose={p.onClose}>
        <p>An ExpEYES has no program of its own: Studio (with “Test on board”) or the OpenExhibit Runner drives it over USB.</p>
        <Check value={c.run === 'runner'} onChange={(on) => updateCircuit((cc) => void (cc.run = on ? 'runner' : 'board'))} label="Start this circuit when the exhibit starts on the Runner" />
        <p class="muted small">Choose the ExpEYES port on each computer in “In the exhibit…”. Its oscilloscope can also show on screens: add an ExpEYES in Hardware and an Oscilloscope layer.</p>
      </Modal>
    );
  }
  if (c.board === 'rpi') {
    return (
      <Modal title="Run on a Raspberry Pi" onClose={p.onClose}>
        <p>A Raspberry Pi runs the program from the OpenExhibit Runner on the Pi itself: there is nothing to upload.</p>
        <Check value={c.run === 'runner'} onChange={(on) => updateCircuit((cc) => void (cc.run = on ? 'runner' : 'board'))} label="Start this circuit when the exhibit starts on the Runner" />
        <p class="muted small">Test it now from Studio on the Pi with “Test on board”. Turn on SPI (for NeoPixels on GPIO10) and I2C (for the 16×2 display) in raspi-config.</p>
      </Modal>
    );
  }
  const issues = compiled.value?.issues.filter((i) => i.level === 'error') ?? [];
  const code = codeFor(c, lang);
  const libs = c.program.mode !== 'code' && compiled.value?.program ? generate(compiled.value.program, c.name, 'cpp').libs : [];
  const run = async (what: 'compile' | 'upload') => {
    setBusy(what);
    setOut(what === 'upload' ? 'Uploading… (Arduino boards restart; this can take a minute)' : 'Checking…');
    try {
      const r = await api('/api/circuits/flash', { action: what, lang, code, port, fqbn: board.fqbn, name: c.name });
      setOut(outText(r) || (r.ok ? 'Done.' : 'Failed.'));
      if (r.ok) toast(what === 'upload' ? 'Uploaded to the board' : 'The code compiles', 'ok');
      else toast('It did not work: see the messages', 'error');
      if (r.ok && what === 'upload' && port) updateCircuit((cc) => void (cc.port = port));
    } catch (e) {
      setOut(String((e as Error).message ?? e));
      errorToast(e);
    }
    setBusy('');
  };
  const tools = async () => {
    setBusy('tools');
    setOut(`Installing ${board.core} and libraries with Arduino CLI… (downloads, can take a few minutes)`);
    try {
      const r = await api('/api/circuits/tools', { core: board.core, index: board.index ?? '' });
      setOut(r.stdout);
      toast('Board support installed', 'ok');
    } catch (e) {
      setOut(String((e as Error).message ?? e));
    }
    setBusy('');
  };
  const save = async () => {
    const [folder] = await dialog({ kind: 'folder', title: 'Choose a folder for the sketch' });
    if (!folder) return;
    const r = await api('/api/hw/sketch', { name: c.name.replace(/[^A-Za-z0-9_]/g, '_') || 'Circuit', folder, code }).catch(errorToast);
    if (r?.path) toast(`Saved ${r.path}`, 'ok');
  };
  return (
    <Modal title={`Upload to the ${board.name}`} onClose={p.onClose} wide actions={<button onClick={p.onClose}>Close</button>}>
      {issues.length > 0 && <div class="circ-error">Fix {issues.length === 1 ? 'this problem' : `these ${issues.length} problems`} first: {issues.slice(0, 3).map((i) => i.text).join(' · ')}</div>}
      <div class="grid2">
        <Field label="Program as">
          <Select value={lang} onChange={setLang} options={[...(board.fqbn ? [['cpp', 'Arduino C++ (Arduino CLI)'] as ['cpp', string]] : []), ...(board.micropython ? [['micropython', 'MicroPython (the board must have MicroPython)'] as ['micropython', string]] : [])]} />
        </Field>
        <Field label="Board on USB port"><PortPicker value={port} onChange={setPort} /></Field>
      </div>
      {lang === 'cpp' && libs.length > 0 && <p class="muted small">Uses the libraries {libs.join(', ')}. “Install board support” adds them.</p>}
      {lang === 'micropython' && <p class="muted small">Writes main.py onto the board and restarts it. Install MicroPython on the board first (micropython.org/download).</p>}
      <div class="row wrap">
        {lang === 'cpp' && <button disabled={!!busy} onClick={() => run('compile')}>{busy === 'compile' ? 'Checking…' : 'Check'}</button>}
        <button class="primary" disabled={!!busy || !port || !code} onClick={() => run('upload')}>{busy === 'upload' ? 'Uploading…' : 'Upload'}</button>
        <span class="grow" />
        {lang === 'cpp' && <button disabled={!!busy} onClick={save}>Save sketch…</button>}
        {lang === 'cpp' && board.core && <button disabled={!!busy} onClick={tools} title={`arduino-cli core install ${board.core}${board.index ? ' (with its board index)' : ''}, plus libraries`}>Install board support</button>}
      </div>
      <Output text={out} />
      <p class="muted small">Arduino C++ needs Arduino CLI on this computer (arduino.github.io/arduino-cli). Other boards’ indexes: {BOARD_INDEXES.length} added automatically.</p>
    </Modal>
  );
}

// ---------------------------------------------------------------- live test

export function LiveDialog(p: { c: Circuit; gpio: boolean; onClose: () => void }) {
  const c = p.c;
  const board = BOARDS[c.board];
  const [port, setPort] = useState(c.port ?? '');
  const [lang, setLang] = useState<'cpp' | 'micropython'>(board.fqbn ? 'cpp' : 'micropython');
  const [busy, setBusy] = useState('');
  const [out, setOut] = useState('');
  if (c.board === 'expeyes') {
    return (
      <Modal title="Run on the ExpEYES" onClose={p.onClose} actions={<><button onClick={p.onClose}>Close</button><button class="primary" disabled={!port} onClick={() => { updateCircuit((cc) => void (cc.port = port)); startRun('expeyes', port).then(p.onClose).catch(errorToast); }}>Start</button></>}>
        <p>Your program runs here and drives the ExpEYES over USB. Choose “Simulated ExpEYES” to try it without the hardware (WG feeds A1, SQ1 feeds A2 and IN2, PV1 feeds A3).</p>
        <Field label="ExpEYES on"><PortPicker value={port} onChange={setPort} expeyes /></Field>
      </Modal>
    );
  }
  if (c.board === 'rpi') {
    return (
      <Modal title="Test on this Raspberry Pi" onClose={p.onClose} actions={<><button onClick={p.onClose}>Close</button><button class="primary" disabled={!p.gpio} onClick={() => startRun('gpio').then(p.onClose).catch(errorToast)}>Run on the GPIO pins</button></>}>
        <p>Runs your program on this computer’s GPIO header, so the real parts react. {p.gpio ? '' : 'This computer has no GPIO header: open Studio on the Raspberry Pi to test.'}</p>
      </Modal>
    );
  }
  const prepare = async () => {
    setBusy('prepare');
    setOut('Uploading the live-test firmware…');
    try {
      const r = await api('/api/circuits/prepare', { port, lang, fqbn: board.fqbn });
      setOut(outText(r) || 'Done.');
      if (r.ok !== false) toast('The board is ready for live tests', 'ok');
    } catch (e) {
      setOut(String((e as Error).message ?? e));
    }
    setBusy('');
  };
  return (
    <Modal title="Test on the real board" onClose={p.onClose} wide actions={<><button onClick={p.onClose}>Close</button><button class="primary" disabled={!port || !!busy} onClick={() => { updateCircuit((cc) => void (cc.port = port)); startRun('serial', port).then(p.onClose).catch(errorToast); }}>Start the live test</button></>}>
      <p>Your program runs here in Studio and drives the board over USB: change blocks and run again without uploading each time. When it works, use Upload to put the program onto the board.</p>
      <Field label="Board on USB port"><PortPicker value={port} onChange={setPort} /></Field>
      <Field label="Once per board: put the live-test firmware on it" hint="It stays there until you upload something else.">
        <div class="row">
          <Select value={lang} onChange={setLang} options={[...(board.fqbn ? [['cpp', 'Arduino firmware (Arduino CLI)'] as ['cpp', string]] : []), ...(board.micropython ? [['micropython', 'MicroPython script (board has MicroPython)'] as ['micropython', string]] : [])]} />
          <button disabled={!port || !!busy} onClick={prepare}>{busy ? 'Working…' : 'Prepare board'}</button>
        </div>
      </Field>
      <Output text={out} />
    </Modal>
  );
}

// ---------------------------------------------------------------- the exhibit

export function ExhibitDialog(p: { c: Circuit; onClose: () => void }) {
  const c = p.c;
  const [port, setPort] = useState(c.port ?? '');
  const savePort = (v: string) => {
    setPort(v);
    updateCircuit((cc) => void (cc.port = v));
    api('/api/hw/settings', { device: `circuit:${c.id}`, settings: { port: v } }).catch(() => {});
  };
  return (
    <Modal title="In the exhibit" onClose={p.onClose} wide actions={<button class="primary" onClick={p.onClose}>Done</button>}>
      <Field label="When the exhibit runs, this circuit…">
        <Select value={c.run} onChange={(run) => updateCircuit((cc) => void (cc.run = run))} options={c.board === 'expeyes' ? [['runner', 'is driven by the Runner over USB'], ['board', 'does not start by itself']] : [['board', 'runs on the board by itself (after Upload)'], ['runner', c.board === 'rpi' ? 'runs from the Runner on the Raspberry Pi’s pins' : 'is driven by the Runner over USB (live-test firmware on the board)']]} />
      </Field>
      {c.run === 'board' && c.board !== 'expeyes' && <Check value={!!c.link} onChange={(link) => updateCircuit((cc) => void (cc.link = link))} label="It stays plugged into the Runner: pass its events to the exhibit and let the exhibit send it events" />}
      {(c.run === 'runner' ? c.board !== 'rpi' : !!c.link) && (
        <Field label="USB port on this computer" hint="Saved with this computer’s settings (other computers keep their own).">
          <PortPicker value={port} onChange={savePort} expeyes={c.board === 'expeyes'} />
        </Field>
      )}
      <h3>Talking to the exhibit</h3>
      <p class="small">“Tell the exhibit” blocks (and Tell nodes) start rules with the trigger <b>A circuit sends an event</b>. Rules can use the action <b>Electronics: start, stop or signal a circuit</b>, which reaches “when the exhibit sends …” blocks.</p>
    </Modal>
  );
}

// ---------------------------------------------------------------- parts list and wiring guide

export function BomDialog(p: { c: Circuit; onClose: () => void }) {
  const bom = billOfMaterials(p.c);
  const text = bom.map((b) => `${b.qty} × ${b.item}`).join('\n');
  return (
    <Modal title={`Parts list — ${p.c.name}`} onClose={p.onClose} actions={<><button onClick={() => navigator.clipboard.writeText(text).then(() => toast('Copied', 'ok', 1500))}>Copy</button><button class="primary" onClick={p.onClose}>Close</button></>}>
      <table class="circ-table">
        <tbody>
          {bom.map((b) => (
            <tr key={b.item}>
              <td class="num">{b.qty}</td>
              <td>{b.item}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Modal>
  );
}

export function GuideDialog(p: { c: Circuit; onClose: () => void }) {
  const steps = wiringGuide(p.c);
  const print = () => {
    const svg = document.querySelector('.circ-canvas')?.outerHTML ?? '';
    const css = [...document.styleSheets].map((s) => {
      try {
        return [...s.cssRules].map((r) => r.cssText).join('\n');
      } catch {
        return '';
      }
    }).join('\n');
    const frame = document.createElement('iframe');
    frame.style.position = 'fixed';
    frame.style.width = '0';
    frame.style.height = '0';
    document.body.appendChild(frame);
    const d = frame.contentDocument!;
    d.open();
    d.write(`<!doctype html><html><head><title>${p.c.name}</title><style>${css}
      body{background:#fff;color:#111;font-family:'JetBrains Mono',monospace;padding:16px} .circ-canvas{width:100%;height:480px;background:#f6f8fa;border:1px solid #ccc} li{margin:4px 0}</style></head>
      <body><h2>${p.c.name} — wiring guide</h2>${svg}<ol>${steps.map((s) => `<li>${s.replace(/</g, '&lt;')}</li>`).join('')}</ol>
      <h3>Parts</h3><ul>${billOfMaterials(p.c).map((b) => `<li>${b.qty} × ${b.item.replace(/</g, '&lt;')}</li>`).join('')}</ul></body></html>`);
    d.close();
    setTimeout(() => {
      frame.contentWindow?.print();
      setTimeout(() => frame.remove(), 1000);
    }, 300);
  };
  return (
    <Modal title={`Wiring guide — ${p.c.name}`} onClose={p.onClose} wide actions={<><button onClick={print}>Print…</button><button class="primary" onClick={p.onClose}>Close</button></>}>
      <ol class="circ-steps">{steps.map((s, i) => <li key={i}>{s}</li>)}</ol>
    </Modal>
  );
}
