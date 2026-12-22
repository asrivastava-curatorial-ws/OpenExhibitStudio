// Hardware devices: what each transport needs to connect, how channels are addressed, the
// per-computer connection form and a live channel monitor. Shared by Studio and the Runner.

import { useEffect, useState } from 'preact/hooks';
import type { Channel, Device, Transport } from '../shared/model';
import { api } from '../shared/api';
import { Field, Text, errorToast, toast } from './kit';
import { listCameras } from '../engine/layers/media';

export interface TransportInfo {
  label: string;
  protocols: [string, string][];
  /** Connection settings; `site` ones (ports, hosts, passwords) belong to each computer. */
  settings: { key: string; label: string; placeholder?: string; site?: boolean; secret?: boolean }[];
  address: string;
}

export const TRANSPORTS: Record<Transport, TransportInfo> = {
  serial: {
    label: 'USB serial (Arduino, ESP32, Pico…)',
    protocols: [['oes1', 'OpenExhibit firmware (OES1)'], ['lines', 'Text lines “name value”'], ['csv', 'Comma-separated values'], ['jsonl', 'JSON lines'], ['firmata', 'Firmata']],
    settings: [{ key: 'port', label: 'Port', placeholder: '/dev/ttyACM0 or COM3', site: true }, { key: 'baud', label: 'Speed (baud)', placeholder: '115200' }],
    address: 'The name the board sends (empty = channel name). CSV: column number from 0.',
  },
  firmata: {
    label: 'Arduino with StandardFirmata',
    protocols: [['firmata', 'Firmata']],
    settings: [{ key: 'port', label: 'Port', placeholder: '/dev/ttyACM0 or COM3', site: true }, { key: 'baud', label: 'Speed (baud)', placeholder: '57600' }],
    address: 'A0…A5 analog in · D2 digital in/out · PWM9 · SERVO10',
  },
  mqtt: {
    label: 'MQTT (Wi-Fi boards, sensors, other systems)',
    protocols: [['jsonl', 'Values as text or JSON'], ['oes1', 'OES1 frames']],
    settings: [{ key: 'host', label: 'Broker', placeholder: '192.168.1.10', site: true }, { key: 'port', label: 'Port', placeholder: '1883', site: true }, { key: 'user', label: 'User', site: true }, { key: 'password', label: 'Password', site: true, secret: true }, { key: 'device', label: 'Client id', placeholder: 'openexhibit' }, { key: 'prefix', label: 'Topic prefix', placeholder: 'exhibit' }],
    address: 'Topic (empty = prefix/channel name)',
  },
  osc: {
    label: 'OSC (TouchOSC, Max, Pure Data, QLab)',
    protocols: [['binary', 'OSC']],
    settings: [{ key: 'listen', label: 'Listen on port', placeholder: '9000', site: true }, { key: 'host', label: 'Send to host', placeholder: '127.0.0.1', site: true }, { key: 'port', label: 'Send to port', placeholder: '9001', site: true }],
    address: 'OSC address (empty = /channel name)',
  },
  artnet: {
    label: 'DMX lights over Art-Net',
    protocols: [['binary', 'Art-Net']],
    settings: [{ key: 'host', label: 'Node address', placeholder: '255.255.255.255 (broadcast)', site: true }, { key: 'universe', label: 'Universe', placeholder: '0' }, { key: 'port', label: 'Port', placeholder: '6454', site: true }],
    address: 'DMX slot 1…512',
  },
  sacn: {
    label: 'DMX lights over sACN (E1.31)',
    protocols: [['binary', 'sACN']],
    settings: [{ key: 'universe', label: 'Universe', placeholder: '1' }, { key: 'host', label: 'Unicast address (empty = multicast)', site: true }, { key: 'port', label: 'Port', placeholder: '5568', site: true }],
    address: 'DMX slot 1…512',
  },
  modbus: {
    label: 'Modbus TCP or RTU (PLCs, industrial I/O)',
    protocols: [['binary', 'Modbus']],
    settings: [{ key: 'host', label: 'Host (TCP)', placeholder: '192.168.1.50', site: true }, { key: 'port', label: 'TCP port or serial port', placeholder: '502 or /dev/ttyUSB0', site: true }, { key: 'baud', label: 'Serial speed', placeholder: '9600' }, { key: 'unit', label: 'Unit id', placeholder: '1' }, { key: 'interval', label: 'Poll every (ms)', placeholder: '200' }],
    address: 'hr:N holding register · ir:N input register · coil:N · di:N',
  },
  midi: {
    label: 'MIDI controller',
    protocols: [['binary', 'MIDI']],
    settings: [{ key: 'port', label: 'Device name contains', placeholder: 'nanoKONTROL', site: true }],
    address: 'cc:NUMBER@CHANNEL or note:NUMBER@CHANNEL (channel 1–16, empty = any)',
  },
  hid: {
    label: 'USB game controller / HID',
    protocols: [['binary', 'HID reports']],
    settings: [{ key: 'vid', label: 'Vendor id (hex)', placeholder: '046d', site: true }, { key: 'pid', label: 'Product id (hex)', placeholder: 'c216', site: true }],
    address: 'u8:OFFSET · s16le:OFFSET · f32le:OFFSET · bit:BIT',
  },
  tcp: {
    label: 'TCP text (other software, show control)',
    protocols: [['lines', 'Text lines “name value”'], ['jsonl', 'JSON lines']],
    settings: [{ key: 'host', label: 'Host', placeholder: '127.0.0.1', site: true }, { key: 'port', label: 'Port', placeholder: '7000', site: true }],
    address: 'Name in “name value” lines (empty = channel name)',
  },
  udp: {
    label: 'UDP text',
    protocols: [['lines', 'Text lines “name value”']],
    settings: [{ key: 'listen', label: 'Listen on port', placeholder: '7001', site: true }, { key: 'host', label: 'Send to host', placeholder: '127.0.0.1', site: true }, { key: 'port', label: 'Send to port', placeholder: '7002', site: true }],
    address: 'Name in “name value” lines (empty = channel name)',
  },
  vision: {
    label: 'Camera vision (markers, motion)',
    protocols: [['binary', '—']],
    settings: [{ key: 'camera', label: 'Camera (name contains, empty = default)', site: true }, { key: 'mode', label: 'Measure: markers or motion', placeholder: 'markers' }, { key: 'pageOffset', label: 'Page = marker id +', placeholder: '0' }, { key: 'threshold', label: 'Motion sensitivity (lower = more)', placeholder: '22' }, { key: 'mirror', label: 'Mirror x (true/false)', placeholder: 'true' }],
    address: 'Markers: marker · page · count · x · y — Motion: motion · x · y · present. Runs in the Runner window of this computer.',
  },
  expeyes: {
    label: 'ExpEYES-17 / SEELab3 science lab',
    protocols: [['binary', 'ExpEYES']],
    settings: [{ key: 'port', label: 'Port (“sim” = simulated ExpEYES)', placeholder: '/dev/ttyACM0, COM3 or sim', site: true }, { key: 'interval', label: 'Read every (ms)', placeholder: '200' }],
    address: 'In: A1 A2 A3 MIC IN1 SEN (volts) · IN2 (frequency, Hz) · IN2_STATE · RES (SEN resistance, Ω). Out: PV1 PV2 (volts) · WG SQ1 (Hz) · WG_AMP (0–2) · OD1 CCS (0/1)',
  },
  '5dx': {
    label: '5Dx 4D theatre (Control Server)',
    protocols: [['rest', '5Dx Control Server (5dx/1)']],
    settings: [{ key: 'url', label: 'Control Server', placeholder: 'http://192.168.10.2:8080', site: true }, { key: 'user', label: 'User (operator)', placeholder: 'operator', site: true }, { key: 'password', label: 'Password', site: true, secret: true }, { key: 'poll', label: 'Read the show every (ms)', placeholder: '500' }, { key: 'stopOnDisarm', label: 'Stop the show when outputs are disarmed (true/false)', placeholder: 'true' }],
    address: 'Out: play (value = the programme’s code) · pause · resume · stop · restart · sync · black (1 on, 0 off). In: state · programme · title · position · duration · black · transition · loops · devices',
  },
  virtual: {
    label: 'Virtual (test without hardware)',
    protocols: [['lines', '—']],
    settings: [],
    address: 'Not used: move the test sliders.',
  },
};

/** Ready-made devices: transport, protocol and typical channels. */
export const DEVICE_PRESETS: { name: string; transport: Transport; protocol: string; channels: Channel[]; settings?: Record<string, string | number> }[] = [
  { name: '5Dx 4D theatre (Control Server)', transport: '5dx', protocol: 'rest', settings: { user: 'operator', poll: 500 }, channels: [
    { name: '4d-play', direction: 'out', min: 1, max: 9999, address: 'play' }, { name: '4d-pause', direction: 'out', min: 0, max: 1, address: 'pause' }, { name: '4d-resume', direction: 'out', min: 0, max: 1, address: 'resume' },
    { name: '4d-stop', direction: 'out', min: 0, max: 1, address: 'stop' }, { name: '4d-restart', direction: 'out', min: 0, max: 1, address: 'restart' }, { name: '4d-sync', direction: 'out', min: 0, max: 1, address: 'sync' },
    { name: '4d-black', direction: 'out', min: 0, max: 1, address: 'black' },
    { name: '4d-state', direction: 'in', min: 0, max: 1, address: 'state' }, { name: '4d-programme', direction: 'in', min: 0, max: 9999, address: 'programme' }, { name: '4d-title', direction: 'in', min: 0, max: 1, address: 'title' },
    { name: '4d-position', direction: 'in', min: 0, max: 36000, address: 'position' }, { name: '4d-duration', direction: 'in', min: 0, max: 36000, address: 'duration' }, { name: '4d-blackout', direction: 'in', min: 0, max: 1, address: 'black' },
    { name: '4d-devices', direction: 'in', min: 0, max: 40, address: 'devices' },
  ] },
  { name: 'Arduino (OpenExhibit firmware)', transport: 'serial', protocol: 'oes1', settings: { baud: 115200 }, channels: [{ name: 'dial', direction: 'in', min: 0, max: 100, address: '' }, { name: 'button', direction: 'in', min: 0, max: 1, address: '' }, { name: 'encoder', direction: 'in', min: -1000, max: 1000, address: '' }, { name: 'lamp', direction: 'out', min: 0, max: 1, address: '' }] },
  { name: 'ESP32 over Wi-Fi (OpenExhibit firmware, MQTT)', transport: 'mqtt', protocol: 'oes1', settings: { device: 'esp32', port: 1883 }, channels: [{ name: 'button', direction: 'in', min: 0, max: 1 }, { name: 'light', direction: 'out', min: 0, max: 1 }, { name: 'servo', direction: 'out', min: 30, max: 150 }] },
  { name: 'Wi-Fi sensor (MQTT values)', transport: 'mqtt', protocol: 'jsonl', settings: { prefix: 'exhibit', port: 1883 }, channels: [{ name: 'distance', direction: 'in', min: 0, max: 400, smooth: 0.3 }, { name: 'relay', direction: 'out', min: 0, max: 1 }] },
  { name: 'Arduino sketch printing “name value” lines (USB)', transport: 'serial', protocol: 'lines', settings: { baud: 115200 }, channels: [{ name: 'dial', direction: 'in', min: 0, max: 1023 }] },
  { name: 'Arduino with StandardFirmata', transport: 'firmata', protocol: 'firmata', settings: { baud: 57600 }, channels: [{ name: 'knob', direction: 'in', min: 0, max: 1023, address: 'A0' }, { name: 'button', direction: 'in', min: 0, max: 1, address: 'D2', debounceMs: 30 }, { name: 'led', direction: 'out', min: 0, max: 1, address: 'D13' }, { name: 'motor', direction: 'out', min: 0, max: 180, address: 'SERVO9' }] },
  { name: 'OSC controller', transport: 'osc', protocol: 'binary', settings: { listen: 9000, port: 9001 }, channels: [{ name: 'fader1', direction: 'in', min: 0, max: 1, address: '/1/fader1' }, { name: 'push1', direction: 'in', min: 0, max: 1, address: '/1/push1' }] },
  { name: 'DMX lights (Art-Net)', transport: 'artnet', protocol: 'binary', settings: { universe: 0 }, channels: [{ name: 'spot', direction: 'out', min: 0, max: 255, address: '1' }, { name: 'wash-red', direction: 'out', min: 0, max: 255, address: '2' }, { name: 'wash-green', direction: 'out', min: 0, max: 255, address: '3' }, { name: 'wash-blue', direction: 'out', min: 0, max: 255, address: '4' }] },
  { name: 'DMX lights (sACN)', transport: 'sacn', protocol: 'binary', settings: { universe: 1 }, channels: [{ name: 'dimmer', direction: 'out', min: 0, max: 255, address: '1' }] },
  { name: 'Modbus PLC', transport: 'modbus', protocol: 'binary', settings: { unit: 1, interval: 200 }, channels: [{ name: 'pressure', direction: 'in', min: 0, max: 65535, address: 'ir:0' }, { name: 'valve', direction: 'out', min: 0, max: 1, address: 'coil:0' }] },
  { name: 'MIDI controller', transport: 'midi', protocol: 'binary', channels: [{ name: 'slider1', direction: 'in', min: 0, max: 127, address: 'cc:0' }, { name: 'pad1', direction: 'in', min: 0, max: 127, address: 'note:36' }] },
  { name: 'Game controller (HID)', transport: 'hid', protocol: 'binary', channels: [{ name: 'stick-x', direction: 'in', min: 0, max: 255, address: 'u8:1' }, { name: 'button-a', direction: 'in', min: 0, max: 1, address: 'bit:40' }] },
  { name: 'Show control (TCP text)', transport: 'tcp', protocol: 'lines', settings: { port: 7000 }, channels: [{ name: 'cue', direction: 'in', min: 0, max: 999 }, { name: 'go', direction: 'out', min: 0, max: 1 }] },
  { name: 'Book camera (printed markers)', transport: 'vision', protocol: 'binary', settings: { mode: 'markers', pageOffset: 0 }, channels: [{ name: 'page', direction: 'in', min: 1, max: 200, address: 'page' }, { name: 'marker', direction: 'in', min: -1, max: 1000, address: 'marker' }] },
  { name: 'Motion camera (floors, walls)', transport: 'vision', protocol: 'binary', settings: { mode: 'motion', threshold: 22 }, channels: [{ name: 'motion', direction: 'in', min: 0, max: 1, address: 'motion', smooth: 0.5 }, { name: 'motion-x', direction: 'in', min: 0, max: 1, address: 'x', smooth: 0.5 }, { name: 'motion-y', direction: 'in', min: 0, max: 1, address: 'y', smooth: 0.5 }, { name: 'present', direction: 'in', min: 0, max: 1, address: 'present' }] },
  { name: 'ExpEYES-17 science lab', transport: 'expeyes', protocol: 'binary', settings: { interval: 200 }, channels: [{ name: 'A1', direction: 'in', min: -16, max: 16, address: 'A1' }, { name: 'A2', direction: 'in', min: -16, max: 16, address: 'A2' }, { name: 'A3', direction: 'in', min: -3.3, max: 3.3, address: 'A3' }, { name: 'resistance', direction: 'in', min: 0, max: 100000, address: 'RES' }, { name: 'frequency', direction: 'in', min: 0, max: 10000, address: 'IN2' }, { name: 'PV1', direction: 'out', min: -5, max: 5, address: 'PV1' }, { name: 'WG', direction: 'out', min: 0, max: 5000, address: 'WG' }, { name: 'OD1', direction: 'out', min: 0, max: 1, address: 'OD1' }] },
  { name: 'Virtual device (testing)', transport: 'virtual', protocol: 'lines', channels: [{ name: 'dial', direction: 'in', min: 0, max: 100 }, { name: 'button', direction: 'in', min: 0, max: 1 }, { name: 'lamp', direction: 'out', min: 0, max: 1 }] },
];

/** This computer's connection for a device (port, host, credentials), stored in the site profile. */
export function ConnectionForm(p: { device: Device; site: Record<string, unknown> | undefined; onSaved?: () => void }) {
  const info = TRANSPORTS[p.device.transport] ?? TRANSPORTS.virtual;
  const merged = { ...p.device.settings, ...(p.site ?? {}) } as Record<string, any>;
  const [v, setV] = useState<Record<string, any>>(merged);
  const [ports, setPorts] = useState<any>(null);
  useEffect(() => setV({ ...p.device.settings, ...(p.site ?? {}) }), [p.device.id, JSON.stringify(p.site), JSON.stringify(p.device.settings)]);
  const listPorts = () => api('/api/hw/ports').then(setPorts).catch(errorToast);
  useEffect(() => {
    if (['serial', 'firmata', 'midi', 'hid', 'modbus'].includes(p.device.transport)) listPorts();
    if (p.device.transport === 'vision') listCameras().then((c) => setPorts({ cameras: c.map((x) => x.label) }));
  }, [p.device.transport]);
  if (!info.settings.length) return <p class="hint">Nothing to connect: use the test controls.</p>;
  const save = async () => {
    const site: Record<string, any> = {};
    for (const f of info.settings) if (v[f.key] !== undefined && v[f.key] !== '') site[f.key] = v[f.key];
    try {
      await api('/api/hw/settings', { device: p.device.id, settings: site });
      toast('Saved for this computer; the device reconnects.', 'ok');
      p.onSaved?.();
    } catch (e) {
      errorToast(e);
    }
  };
  const suggestions: string[] = !ports ? [] :
    p.device.transport === 'vision' ? ports.cameras ?? [] :
    p.device.transport === 'midi' ? ports.midiIn ?? [] :
    p.device.transport === 'hid' ? (ports.hid ?? []).map((h: any) => `${h.vid.toString(16).padStart(4, '0')}:${h.pid.toString(16).padStart(4, '0')} ${h.product ?? ''}`) :
    p.device.transport === 'expeyes' ? [...(ports.serial ?? []).map((s: any) => s.port), 'sim'] :
    (ports.serial ?? []).map((s: any) => s.port);
  return (
    <div>
      <div class="grid2">
        {info.settings.map((f) => (
          <Field key={f.key} label={`${f.label}${f.site ? '' : ' ·'}`} hint={f.site ? 'Stored on this computer only' : 'Also the default in the exhibit'}>
            {((f.key === 'port' && ['serial', 'firmata', 'midi', 'modbus', 'expeyes'].includes(p.device.transport)) || (f.key === 'camera' && p.device.transport === 'vision')) && suggestions.length ? (
              <>
                <input list={`ports-${p.device.id}`} type="text" value={v[f.key] ?? ''} placeholder={f.placeholder} onInput={(e) => setV({ ...v, [f.key]: e.currentTarget.value })} />
                <datalist id={`ports-${p.device.id}`}>{suggestions.map((s) => <option key={s} value={s} />)}</datalist>
              </>
            ) : (
              f.secret
                ? <input type="password" value={v[f.key] ?? ''} placeholder={f.placeholder} onInput={(e) => setV({ ...v, [f.key]: e.currentTarget.value })} />
                : <input type="text" value={v[f.key] ?? ''} placeholder={f.placeholder} onInput={(e) => setV({ ...v, [f.key]: e.currentTarget.value })} />
            )}
          </Field>
        ))}
      </div>
      {p.device.transport === 'hid' && suggestions.length > 0 && (
        <div class="small muted" style={{ marginBottom: '6px' }}>Connected: {suggestions.map((s) => <button key={s} class="small ghost" onClick={() => { const [ids] = s.split(' '); const [vid, pid] = ids.split(':'); setV({ ...v, vid, pid }); }}>{s}</button>)}</div>
      )}
      <div class="row">
        <button class="primary" onClick={save}>Connect on this computer</button>
        {ports && <button onClick={listPorts}>Refresh ports</button>}
      </div>
    </div>
  );
}

/** Live values of a device's channels with test controls. */
export function ChannelMonitor(p: { device: Device; values: Record<string, any>; outputs?: Record<string, any>; armed: boolean; onTestOutput?: (channel: string, value: number) => void }) {
  return (
    <table class="small" style={{ width: '100%', borderCollapse: 'collapse' }}>
      <tbody>
        {p.device.channels.map((c) => {
          const raw = c.direction === 'in' ? p.values[c.name] : p.outputs?.[c.name];
          const v = typeof raw === 'number' ? raw : raw == null ? null : Number(raw);
          const frac = v == null || !Number.isFinite(v) ? 0 : Math.max(0, Math.min(1, (v - c.min) / Math.max(1e-9, c.max - c.min)));
          return (
            <tr key={c.name} style={{ borderBottom: '1px solid var(--bg3)' }}>
              <td style={{ padding: '4px', width: '30%' }}><span class={`pill ${c.direction === 'in' ? 'blue' : 'purple'}`}>{c.direction === 'in' ? 'in' : 'out'}</span> {c.name}</td>
              <td style={{ width: '40%' }}>
                <div style={{ height: '8px', background: 'var(--bg3)', borderRadius: '4px', overflow: 'hidden' }}><div style={{ width: `${frac * 100}%`, height: '100%', background: c.direction === 'in' ? 'var(--accent)' : 'var(--purple)' }} /></div>
              </td>
              <td style={{ textAlign: 'right', fontFamily: 'var(--mono)', width: '12%' }}>{v == null ? '—' : Math.round(v * 100) / 100}</td>
              <td style={{ width: '18%' }}>
                {c.direction === 'in' ? (
                  <input type="range" title="Pretend input (test)" min={c.min} max={c.max} step={(c.max - c.min) / 100 || 1} value={v ?? c.min} onInput={(e) => api('/api/hw/virtual', { channel: c.name, value: parseFloat(e.currentTarget.value) }).catch(() => {})} />
                ) : (
                  <input type="range" title={p.armed ? 'Send a test value' : 'Arm outputs first'} disabled={!p.armed} min={c.min} max={c.max} step={(c.max - c.min) / 100 || 1} value={v ?? c.min} onInput={(e) => p.onTestOutput?.(c.name, parseFloat(e.currentTarget.value))} />
                )}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/** A device's state; `compact` (lists): the state only, the message in its tooltip. */
export function StatusPill(p: { status: any; compact?: boolean }) {
  const st = p.status?.state ?? 'idle';
  const cls = st === 'connected' ? 'green' : st === 'error' || st === 'fault' || st === 'lost' ? 'red' : st === 'connecting' ? 'yellow' : '';
  return <span class={`pill ${cls}`} title={p.status?.message ?? ''} style={{ flex: 'none' }}>{st}{!p.compact && p.status?.message ? ` · ${String(p.status.message).slice(0, 40)}` : ''}</span>;
}

export { Text };
