// Try it: a floating, resizable window that plays the exhibit (every output, live session) while
// you keep editing. Mouse clicks act as touches; keys go to the exhibit when the window has focus.

import { useEffect, useRef, useState } from 'preact/hooks';
import { Engine } from '../engine/engine';
import { VisionInputs, siteDevices } from '../engine/vision';
import { doc, live, trying, setTrying, siteProfile, helloInfo } from './state';
import { api } from '../shared/api';
import { Select, errorToast } from '../ui/kit';

export function TryItWindow() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const engine = useRef<Engine | null>(null);
  const [screen, setScreen] = useState('');
  const [fps, setFps] = useState(0);
  const [big, setBig] = useState(false);
  const d = doc.value!;

  useEffect(() => {
    const e = new Engine(canvas.current!, live, { keysFromCanvas: true });
    engine.current = e;
    e.setExhibit(doc.value, siteProfile.value);
    let n = 0;
    e.onFrame = (f) => { if (++n % 30 === 0) setFps(Math.round(f)); };
    e.start();
    // Camera inputs (markers, motion) run here while the displays are not open.
    let vision: VisionInputs | null = null;
    if (!helloInfo.value.displays) {
      vision = new VisionInputs((device, channel, value) => live.send({ t: 'input', device, channel, value }));
      const nodes = d.installation.nodes.map((x) => x.id);
      // In Studio every computer's cameras run here.
      vision.update(nodes.flatMap((node) => siteDevices(d.devices, siteProfile.value as any, node, nodes[0] ?? '')));
    }
    return () => { e.dispose(); vision?.dispose(); };
  }, []);
  useEffect(() => engine.current?.setExhibit(d, siteProfile.value), [d, siteProfile.value]);
  useEffect(() => {
    const ids = screen ? d.installation.outputs.filter((o) => o.source.type === 'screen' ? o.source.screen === screen : true).map((o) => o.id) : 'all';
    engine.current?.setLayout({ kind: 'grid', outputs: ids as any });
  }, [screen, d]);

  return (
    <div data-ui style={{
      position: 'fixed', right: '14px', bottom: '14px', width: big ? 'calc(100vw - 90px)' : '560px', height: big ? 'calc(100vh - 80px)' : '380px',
      minWidth: '320px', minHeight: '220px', resize: 'both', overflow: 'hidden', zIndex: 40, background: '#010409',
      border: '1px solid var(--border)', borderRadius: '10px', boxShadow: '0 16px 48px #010409cc', display: 'flex', flexDirection: 'column',
    }}>
      <div class="row" style={{ padding: '5px 8px', background: 'var(--bg2)', borderBottom: '1px solid var(--border)' }}>
        <span class="pill green">▶ Try it</span>
        <Select value={screen} onChange={setScreen} options={[['', 'All outputs'], ...d.screens.map((s) => [s.id, s.name] as [string, string])]} />
        <span class="spacer" />
        <span class="small muted">{fps} fps</span>
        <button class="small" title="Start a new visit (reset)" onClick={() => api('/api/session/reset', {}).catch(errorToast)}>↺ New visit</button>
        <button class="icon ghost" title={big ? 'Smaller' : 'Bigger'} onClick={() => setBig(!big)}>{big ? '▭' : '⛶'}</button>
        <button class="icon ghost" title="Stop (F5)" onClick={() => setTrying(false)}>■</button>
      </div>
      <div style={{ position: 'relative', flex: 1 }}>
        <canvas ref={canvas} tabIndex={0} style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', outline: 'none' }} />
      </div>
    </div>
  );
}

export function useTryShortcut() {
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === 'F5') {
        e.preventDefault();
        setTrying(!trying.value);
      }
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, []);
}
