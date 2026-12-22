// Hardware: devices (Arduino, ESP32, Firmata, MQTT, OSC, DMX, Modbus, MIDI, HID, TCP/UDP), their
// channels, connection on this computer, live values, test controls and firmware tools.

import { useState } from 'preact/hooks';
import type { Channel, Device, Transport } from '../shared/model';
import { clone, newId } from '../shared/model';
import { doc, update, coreState, siteProfile } from './state';
import { TRANSPORTS, DEVICE_PRESETS, ConnectionForm, ChannelMonitor, StatusPill } from '../ui/devices';
import { Field, Num, Select, Text, Section, Empty, Modal, confirmBox, errorToast, toast } from '../ui/kit';
import { api, dialog, openExternal, openWindow } from '../shared/api';

export function HardwareWorkspace() {
  const d = doc.value!;
  const [sel, setSel] = useState(d.devices[0]?.id ?? '');
  const [adding, setAdding] = useState(false);
  const hw = coreState.value.hw ?? {};
  const dev = d.devices.find((x) => x.id === sel);
  const statusOf = (id: string) => (hw.devices ?? []).find((x: any) => x.id === id)?.status;
  return (
    <div style={{ display: 'grid', gridTemplateColumns: '260px 1fr 330px', height: '100%' }}>
      <div class="scroll" style={{ borderRight: '1px solid var(--border)', background: 'var(--bg2)', padding: '10px', minHeight: 0 }}>
        <div class="row"><h3 class="grow" style={{ margin: 0 }}>Devices</h3><button class="primary small" onClick={() => setAdding(true)}>＋ Device</button></div>
        <div class="list" style={{ marginTop: '8px' }}>
          {d.devices.map((x) => (
            <div key={x.id} class={`item${x.id === sel ? ' selected' : ''}`} onClick={() => setSel(x.id)} style={{ alignItems: 'start' }}>
              <div class="grow">
                <div>{x.name}</div>
                <div class="small muted">{TRANSPORTS[x.transport]?.label.split(' (')[0]} · {d.installation.nodes.find((n) => n.id === x.node)?.name ?? x.node}</div>
              </div>
              <StatusPill status={statusOf(x.id)} compact />
            </div>
          ))}
        </div>
        {!d.devices.length && <Empty>Connect sensors, buttons, lights, motors and other systems. Their channels become inputs for interactions and outputs for actions.</Empty>}
      </div>
      <div class="scroll" style={{ padding: '12px', minHeight: 0 }}>
        {dev ? <DeviceEditor key={dev.id} device={dev} onDeleted={() => setSel('')} /> : <Empty>Select or add a device.</Empty>}
      </div>
      <div class="scroll" style={{ borderLeft: '1px solid var(--border)', background: 'var(--bg2)', padding: '10px', minHeight: 0 }}>
        <Safety />
        <Firmware />
      </div>
      {adding && <AddDevice onClose={() => setAdding(false)} onAdded={(id) => { setSel(id); setAdding(false); }} />}
    </div>
  );
}

function AddDevice(p: { onClose: () => void; onAdded: (id: string) => void }) {
  const d = doc.value!;
  const add = (preset: (typeof DEVICE_PRESETS)[number]) => {
    const dev: Device = {
      id: newId('V'), name: preset.name.replace(/ \(.*\)$/, ''), transport: preset.transport, protocol: preset.protocol as Device['protocol'],
      node: d.installation.nodes[0]?.id ?? 'pc1', channels: clone(preset.channels), settings: { ...(preset.settings ?? {}) },
    };
    // Channel names are global: keep them unique across devices.
    const taken = new Set(d.devices.flatMap((x) => x.channels.map((c) => c.name)));
    for (const c of dev.channels) {
      let name = c.name, n = 2;
      while (taken.has(name)) name = `${c.name}${n++}`;
      c.name = name;
      taken.add(name);
    }
    update((x) => void x.devices.push(dev));
    p.onAdded(dev.id);
  };
  return (
    <Modal title="Add a device" onClose={p.onClose} wide>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(230px, 1fr))', gap: '8px' }}>
        {DEVICE_PRESETS.map((x) => (
          <button key={x.name} class="card" style={{ textAlign: 'left', whiteSpace: 'normal', cursor: 'pointer' }} onClick={() => add(x)}>
            <div style={{ fontWeight: 600 }}>{x.name}</div>
            <div class="small muted">{x.channels.map((c) => `${c.direction === 'in' ? '→' : '←'} ${c.name}`).join(' · ')}</div>
          </button>
        ))}
      </div>
      <p class="hint">Every preset can be changed afterwards: transport, protocol and channels.</p>
    </Modal>
  );
}

function DeviceEditor(p: { device: Device; onDeleted: () => void }) {
  const d = doc.value!;
  const dev = p.device;
  const set = (fn: (x: Device) => void, key = '') => update((x) => fn(x.devices.find((y) => y.id === dev.id)!), key || `dev-${dev.id}`);
  const info = TRANSPORTS[dev.transport] ?? TRANSPORTS.virtual;
  const hw = coreState.value.hw ?? {};
  const status = (hw.devices ?? []).find((x: any) => x.id === dev.id);
  const setChannel = (i: number, patch: Partial<Channel>) => set((x) => Object.assign(x.channels[i], patch), `ch-${dev.id}-${i}-${Object.keys(patch).join()}`);
  return (
    <div>
      <div class="row" style={{ marginBottom: '8px' }}>
        <h2 class="grow" style={{ margin: 0 }}>{dev.name}</h2>
        <StatusPill status={status?.status} />
        {status && !status.local && <span class="pill" title="Connected to another computer of the installation">on {dev.node}</span>}
        <button class="danger small" onClick={async () => { if (await confirmBox(`Remove ${dev.name}?`, 'Interactions that use its channels stop receiving values.', 'Remove', true)) { update((x) => void (x.devices = x.devices.filter((y) => y.id !== dev.id))); p.onDeleted(); } }}>Remove</button>
      </div>
      <div class="grid3">
        <Field label="Name"><Text value={dev.name} onChange={(name) => set((x) => void (x.name = name))} /></Field>
        <Field label="Connected to computer"><Select value={dev.node} onChange={(node) => set((x) => void (x.node = node))} options={d.installation.nodes.map((n) => [n.id, n.name] as [string, string])} /></Field>
        <Field label="Connection">
          <Select value={dev.transport} onChange={(transport: Transport) => set((x) => { x.transport = transport; x.protocol = TRANSPORTS[transport].protocols[0][0] as Device['protocol']; })} options={Object.entries(TRANSPORTS).map(([k, v]) => [k as Transport, v.label])} />
        </Field>
      </div>
      {info.protocols.length > 1 && (
        <Field label="Protocol"><Select value={dev.protocol} onChange={(protocol) => set((x) => void (x.protocol = protocol as Device['protocol']))} options={info.protocols as [string, string][]} /></Field>
      )}
      <Section title="Connection on this computer">
        <ConnectionForm device={dev} site={(siteProfile.value.devices ?? {})[dev.id] as any} />
        <details style={{ marginTop: '8px' }}>
          <summary class="small muted">Defaults stored in the exhibit</summary>
          <div class="grid2" style={{ marginTop: '6px' }}>
            {info.settings.filter((f) => !f.site).map((f) => (
              <Field key={f.key} label={f.label}><Text value={String(dev.settings[f.key] ?? '')} placeholder={f.placeholder} onChange={(v) => set((x) => void (x.settings[f.key] = /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : v))} /></Field>
            ))}
          </div>
          <p class="hint">Ports, addresses and passwords are never stored in the exhibit: each computer keeps its own.</p>
        </details>
      </Section>
      {dev.transport === '5dx' && <TheatrePanel device={dev} armed={!!hw.armed} />}
      <Section title="Channels" actions={<button class="small" onClick={() => set((x) => void x.channels.push({ name: `channel${x.channels.length + 1}`, direction: 'in', min: 0, max: 1, address: '' }))}>＋ Channel</button>}>
        <p class="hint" style={{ marginTop: 0 }}>Address: {info.address}</p>
        <table class="small" style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead><tr class="muted" style={{ textAlign: 'left' }}><th>Name</th><th>Direction</th><th>Address</th><th>Min</th><th>Max</th><th title="Input conditioning">Smooth</th><th title="Ignore changes shorter than (ms)">Debounce</th><th /></tr></thead>
          <tbody>
            {dev.channels.map((c, i) => (
              <tr key={i}>
                <td><Text value={c.name} onChange={(name) => setChannel(i, { name: name.trim().replace(/\s+/g, '-') })} mono /></td>
                <td><Select value={c.direction} onChange={(direction) => setChannel(i, { direction })} options={[['in', 'Input'], ['out', 'Output']]} /></td>
                <td><Text value={c.address ?? ''} onChange={(address) => setChannel(i, { address })} mono placeholder="—" /></td>
                <td><Num value={c.min} onChange={(min) => setChannel(i, { min })} width={70} /></td>
                <td><Num value={c.max} onChange={(max) => setChannel(i, { max })} width={70} /></td>
                <td>{c.direction === 'in' ? <Num value={c.smooth ?? 0} min={0} max={0.99} step={0.05} onChange={(smooth) => setChannel(i, { smooth })} width={60} /> : null}</td>
                <td>{c.direction === 'in' ? <Num value={c.debounceMs ?? 0} min={0} step={5} onChange={(debounceMs) => setChannel(i, { debounceMs })} width={60} /> : null}</td>
                <td><button class="icon ghost danger" onClick={() => set((x) => void x.channels.splice(i, 1))}>✕</button></td>
              </tr>
            ))}
          </tbody>
        </table>
        <details style={{ marginTop: '6px' }}>
          <summary class="small muted">Scale and offset (value × scale + offset)</summary>
          {dev.channels.filter((c) => c.direction === 'in').map((c) => {
            const i = dev.channels.indexOf(c);
            return (
              <div key={c.name} class="row small" style={{ marginTop: '4px' }}>
                <span style={{ width: '120px' }}>{c.name}</span>
                <span>×</span><Num value={c.scale ?? 1} step={0.01} onChange={(scale) => setChannel(i, { scale })} width={80} />
                <span>+</span><Num value={c.offset ?? 0} step={0.01} onChange={(offset) => setChannel(i, { offset })} width={80} />
              </div>
            );
          })}
        </details>
      </Section>
      <Section title="Live values">
        <ChannelMonitor device={dev} values={hw.values ?? {}} outputs={hw.outputs ?? {}} armed={!!hw.armed}
          onTestOutput={(channel, value) => api('/api/session/actions', { actions: [{ type: 'output', channel, value: { value } }] }).catch(errorToast)} />
        <p class="hint">Use channels in Interactions (When: hardware input) and in actions (Send to hardware output). Gauges and charts can show them live.</p>
      </Section>
    </div>
  );
}

function Safety() {
  const hw = coreState.value.hw ?? {};
  return (
    <Section title="Outputs safety">
      <p class="hint" style={{ marginTop: 0 }}>Hardware outputs (motors, relays, lights) only move when armed. They switch off when disarmed, when a device disconnects and when the exhibit closes. In the Runner, F12 disarms at once.</p>
      <div class="row">
        <span class={`pill ${hw.armed ? 'red' : ''}`}>{hw.armed ? 'ARMED' : 'safe (disarmed)'}</span>
        <span class="spacer" />
        <button class={hw.armed ? 'danger' : 'primary'} onClick={() => api(hw.armed ? '/api/hw/disarm' : '/api/hw/arm', {}).catch(errorToast)}>{hw.armed ? 'Disarm' : 'Arm outputs'}</button>
      </div>
    </Section>
  );
}

const CLI_SETUP = `# Arduino CLI: https://arduino.github.io/arduino-cli/latest/installation/
curl -fsSL https://raw.githubusercontent.com/arduino/arduino-cli/master/install.sh | BINDIR=$HOME/.local/bin sh
arduino-cli core update-index
arduino-cli core install arduino:avr
# ESP32 boards and the libraries the ESP32 firmware uses
arduino-cli core install esp32:esp32 --additional-urls https://espressif.github.io/arduino-esp32/package_esp32_index.json
arduino-cli lib install PubSubClient ESP32Servo`;

/** The OpenExhibit firmware (included) or any sketch: compile and upload with Arduino CLI. */
function Firmware() {
  const [board, setBoard] = useState('uno');
  const [own, setOwn] = useState(false);
  const [port, setPort] = useState('');
  const [sketch, setSketch] = useState('');
  const [out, setOut] = useState('');
  const [where, setWhere] = useState<{ sketch: string; settings: string; dir: string } | null>(null);
  const run = async (action: string) => {
    setOut(`${action}…`);
    try {
      const r = await api('/api/hw/firmware', { action, board, port, sketch: own ? sketch : '' });
      if (action === 'prepare') { setWhere(r); setOut(''); return; }
      setOut(`${r.ok ? '✓' : '✗'} ${r.command ?? ''}\n${r.stdout}\n${r.stderr}`.trim());
      if (r.ok && action === 'upload') toast('Firmware uploaded', 'ok');
    } catch (e) {
      setOut(String((e as Error).message));
    }
  };
  const esp = board === 'esp32';
  return (
    <Section title="Firmware (Arduino CLI)" open={false}>
      <p class="hint" style={{ marginTop: 0 }}>The OpenExhibit firmware turns an Arduino Uno, Nano, Mega or an ESP32 into a device with ready channels (see Add device → Arduino with OpenExhibit firmware / ESP32). Compiling and uploading needs <a href="#" onClick={(e) => { e.preventDefault(); openExternal('https://arduino.github.io/arduino-cli/').catch(errorToast); }}>Arduino CLI</a>.</p>
      <Field label="Board"><Select value={board} onChange={setBoard} options={[['uno', 'Arduino Uno'], ['nano', 'Arduino Nano'], ['mega', 'Arduino Mega 2560'], ['esp32', 'ESP32 (Wi-Fi, MQTT)']]} /></Field>
      <Field label="Sketch"><Select value={own ? 'own' : 'oex'} onChange={(v) => setOwn(v === 'own')} options={[['oex', esp ? 'OpenExhibit firmware for ESP32 (included)' : 'OpenExhibit firmware for Arduino (included)'], ['own', 'Another sketch folder…']]} /></Field>
      {own && (
        <Field label="Sketch folder">
          <div class="row"><div class="grow"><Text value={sketch} onChange={setSketch} mono /></div><button onClick={async () => { const [f] = await dialog({ kind: 'folder', title: 'Sketch folder (with the .ino file)' }); if (f) setSketch(f); }}>…</button></div>
        </Field>
      )}
      {!own && esp && (
        <p class="hint">Before compiling, put the museum network name, its password and the MQTT broker (this computer's address) in <code>settings.h</code>{where ? <> : <code style={{ userSelect: 'all' }}>{where.settings}</code></> : <> (<a href="#" onClick={(e) => { e.preventDefault(); run('prepare'); }}>show where</a>)</>}. Updates of OpenExhibit keep that file.</p>
      )}
      <Field label="Port"><Text value={port} onChange={setPort} placeholder="/dev/ttyACM0 or COM3 (Find boards)" mono /></Field>
      <div class="row" style={{ flexWrap: 'wrap' }}>
        <button onClick={() => run('list')}>Find boards</button>
        <button onClick={() => run('compile')} disabled={own && !sketch}>Compile</button>
        <button class="primary" onClick={() => run('upload')} disabled={(own && !sketch) || !port}>Compile and upload</button>
        <button onClick={() => openWindow('/firmware/blockly/index.html', { title: 'OpenExhibit · Firmware blocks', width: 1360, height: 860, label: 'firmware-blocks' }).catch(errorToast)} title="Make your own Arduino sketch from blocks (offline)">Block editor…</button>
      </div>
      {out && <pre class="small" style={{ whiteSpace: 'pre-wrap', maxHeight: '220px', overflow: 'auto', background: 'var(--bg)', padding: '6px', borderRadius: '6px' }}>{out}</pre>}
      <details class="small" style={{ marginTop: '6px' }}>
        <summary class="muted">Install Arduino CLI, boards and libraries (commands)</summary>
        <pre class="small" style={{ whiteSpace: 'pre-wrap', userSelect: 'all', background: 'var(--bg)', padding: '6px', borderRadius: '6px' }}>{CLI_SETUP}</pre>
      </details>
    </Section>
  );
}

/** A 5Dx 4D theatre: what its Control Server says (version, programmes, the show now, devices) and a remote to try it
 *  (through the exhibit's actions, so outputs must be armed). */
function TheatrePanel(p: { device: Device; armed: boolean }) {
  const [info, setInfo] = useState<any>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [code, setCode] = useState(1);
  const look = async () => {
    setBusy(true);
    setError('');
    try {
      const r = await api<any>('/api/hw/theatre', { device: p.device.id });
      setInfo(r);
      const list = programmesOf(r);
      if (list.length && !list.some((x) => x.programme_id === code)) setCode(list[0].programme_id);
    } catch (e) {
      setInfo(null);
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const send = (command: string, extra: Record<string, unknown> = {}) =>
    api('/api/session/actions', { actions: [{ type: 'theatre', device: p.device.id, command, ...extra }] }).then(() => setTimeout(look, 800)).catch(errorToast);
  const list = info ? programmesOf(info) : [];
  const show = info?.state;
  const t = show?.timeline ?? {};
  return (
    <Section title="4D theatre">
      <div class="row" style={{ gap: '6px', flexWrap: 'wrap' }}>
        <button class="small" disabled={busy} onClick={look}>{busy ? 'Asking…' : info ? 'Ask again' : 'Ask the Control Server'}</button>
        {info && <span class="small muted">{info.health?.product ?? '5Dx Control Server'} {info.health?.version ?? ''} · protocol {info.health?.protocol ?? '?'} · {info.url}</span>}
      </div>
      {error && <p class="small" style={{ color: 'var(--red)' }}>{error}</p>}
      {info && (
        <>
          <p class="small" style={{ margin: '8px 0' }}>
            Now: <b>{t.state ?? 'IDLE'}</b>{show?.programme_name ? <> · {t.programme_id} {show.programme_name} · {Math.round(show.position_s ?? 0)} / {Math.round(t.duration_s ?? 0)} s</> : null}
            {show?.black_screen ? ' · screens black' : ''} · {info.health?.devices_connected ?? 0} devices connected
          </p>
          <table class="small" style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead><tr class="muted" style={{ textAlign: 'left' }}><th>Code</th><th>Programme</th><th>Length</th><th>Picture</th><th /></tr></thead>
            <tbody>
              {list.map((q) => (
                <tr key={q.programme_id}>
                  <td class="mono">{q.programme_id}</td><td>{q.name}</td><td>{q.duration_s ? `${Math.round(q.duration_s)} s` : ''}</td><td>{[q.projection, q.stereo].filter(Boolean).join(' ')}</td>
                  <td><button class="small" disabled={!p.armed} title={p.armed ? 'Play it now' : 'Arm the outputs first'} onClick={() => send('play', { code: { value: q.programme_id } })}>▶ Play</button></td>
                </tr>
              ))}
              {!list.length && <tr><td colSpan={5} class="muted">No published programmes on the server yet (add videos with their .motion files in 5Dx Editor).</td></tr>}
            </tbody>
          </table>
          <div class="row" style={{ gap: '6px', marginTop: '8px', flexWrap: 'wrap' }}>
            {(['pause', 'resume', 'stop', 'restart', 'sync'] as const).map((c) => <button key={c} class="small" disabled={!p.armed} onClick={() => send(c)}>{c[0].toUpperCase() + c.slice(1)}</button>)}
            <button class="small" disabled={!p.armed} onClick={() => send('black', { on: !show?.black_screen })}>{show?.black_screen ? 'Screens on' : 'Black screens'}</button>
            {!p.armed && <span class="small muted">Arm the outputs (above) to control the theatre from here.</span>}
          </div>
        </>
      )}
      <p class="hint">In Interactions use “4D theatre” actions, and in Cues the 4D theatre cue; the show’s state comes in on this device’s input channels (state, programme, position …).</p>
    </Section>
  );
}

function programmesOf(r: any): { programme_id: number; name: string; duration_s?: number; projection?: string; stereo?: string }[] {
  const raw = Array.isArray(r?.programmes) ? r.programmes : r?.programmes?.programmes ?? r?.programmes?.items ?? [];
  return raw.filter((x: any) => typeof x?.programme_id === 'number');
}
