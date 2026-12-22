// The phone remote's QR code and link (remote.rs), shown by the mixer and the Cues workspace.

import { useEffect, useState } from 'preact/hooks';
import { api } from '../shared/api';
import { Modal, errorToast } from '../ui/kit';

/** A QR code and link for the phone remote (remote.rs); a new link stops the old ones. */
export function RemoteDialog(p: { onClose: () => void; text?: string }) {
  const [info, setInfo] = useState<{ key: string; url: string } | null>(null);
  const load = (fresh = false) => api(`/api/remote${fresh ? '?new=1' : ''}`).then(setInfo).catch(errorToast);
  useEffect(() => void load(), []);
  return (
    <Modal title="Phone remote" onClose={p.onClose} actions={<><button onClick={() => load(true)} title="Phones with the old link stop working">New link</button><button class="primary" onClick={p.onClose}>Done</button></>}>
      <p class="small">{p.text ?? 'Scan with a phone or tablet on the same network to launch clips and columns, move layer faders and the crossfader, tap the tempo and turn the dashboard knobs, and to GO through cue lists. Nothing else can be changed from it.'}</p>
      {info && (
        <div class="row" style={{ gap: '16px', alignItems: 'center' }}>
          <img src={`/api/qr?text=${encodeURIComponent(info.url)}&dark=%23e6edf3&light=%230d1117`} style={{ width: '200px', height: '200px' }} alt="QR code of the remote link" />
          <div class="grow"><div class="small muted">Link</div><div class="mono small" style={{ wordBreak: 'break-all' }}>{info.url}</div></div>
        </div>
      )}
    </Modal>
  );
}
