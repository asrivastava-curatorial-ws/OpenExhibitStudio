// The streams page: sends the exhibit's video streams and answers WebRTC on computers without a
// Runner window or Studio (servers, headless players). The Runner's main window and Studio do the
// same; whichever has the highest priority does it, the others wait.

import '../styles/theme.css';
import { render } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { Live } from '../shared/api';
import { Engine } from '../engine/engine';
import { StreamHost } from '../engine/live/streamhost';

const live = new Live();

function Streams() {
  const [state, setState] = useState({ active: false, outputs: 0 });
  useEffect(() => {
    const canvas = document.getElementById('gl') as HTMLCanvasElement;
    const e = new Engine(canvas, live);
    e.start();
    const host = new StreamHost(() => e, () => e.exhibit(), 1);
    const offs = [live.on('exhibit', () => host.sync()), live.on('hello', () => host.sync())];
    const t = setInterval(() => setState({ active: host.active, outputs: (e.exhibit()?.streams ?? []).filter((s) => s.on).length }), 1000);
    return () => {
      clearInterval(t);
      offs.forEach((o) => o());
      host.close();
      e.dispose();
    };
  }, []);
  return (
    <div style={{ padding: '24px', fontFamily: 'var(--mono)' }}>
      <h2 style={{ marginTop: 0 }}>OpenExhibit streams</h2>
      <p class="muted">{state.active ? `Sending ${state.outputs} output stream${state.outputs === 1 ? '' : 's'} and answering WebRTC on this computer.` : 'Waiting: another window of this computer does this now.'}</p>
      <canvas id="gl" style={{ width: '2px', height: '2px', opacity: 0, position: 'fixed', left: 0, top: 0 }} />
    </div>
  );
}

render(<Streams />, document.getElementById('app')!);
