// Green-screen booth: the page a visitor's phone opens from the QR code to keep their photo or video.

import '../styles/phone.css';
import { render } from 'preact';
import { useEffect, useState } from 'preact/hooks';

const code = (location.pathname.match(/\/d\/([\w-]+)/) ?? [])[1] ?? '';

function App() {
  const [item, setItem] = useState<any>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    fetch(`/api/booth/item/${encodeURIComponent(code)}`).then(async (r) => {
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || 'Not found');
      setItem(j);
    }).catch((e) => setError(String(e.message || e)));
  }, []);
  if (error) return <div class="phone center"><h1>Sorry</h1><p class="muted">{error}</p></div>;
  if (!item) return <div class="phone center"><h1>Loading…</h1></div>;
  const left = Math.max(0, Math.round((item.expires - Date.now()) / 60000));
  const name = `exhibit-${item.kind}.${item.mime.includes('mp4') ? 'mp4' : item.mime.includes('webm') ? 'webm' : item.mime.includes('png') ? 'png' : 'jpg'}`;
  return (
    <div class="phone center">
      <h1>{item.kind === 'video' ? 'Your video' : 'Your photo'}</h1>
      {item.kind === 'video'
        ? <video src={item.file} controls playsInline style={{ width: '100%', borderRadius: '12px' }} />
        : <img src={item.file} style={{ width: '100%', borderRadius: '12px' }} />}
      <a class="button big primary" href={item.file} download={name} style={{ display: 'block', marginTop: '14px', background: 'var(--green-bg)', color: '#fff', textAlign: 'center' }}>Save to my phone</a>
      <p class="hint" style={{ marginTop: '10px' }}>On iPhone, press and hold the {item.kind} and choose “Save”. This link works for about {left} more minute{left === 1 ? '' : 's'}, then the file is deleted from the museum computer.</p>
    </div>
  );
}

render(<App />, document.getElementById('app')!);
