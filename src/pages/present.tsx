// The presenter console in its own window (opened from Studio or the Runner; needs this computer's
// admin cookie). Space / → next, ← back, R reveal, L leaderboard, P pause.

import '../styles/theme.css';
import { render } from 'preact';
import { Presenter } from '../audience/presenter';
import { Toasts, Dialogs } from '../ui/kit';

render(
  <div style={{ height: '100%' }}>
    <Presenter onStopped={() => setTimeout(() => window.close(), 400)} />
    <Toasts />
    <Dialogs />
  </div>,
  document.getElementById('app')!,
);
