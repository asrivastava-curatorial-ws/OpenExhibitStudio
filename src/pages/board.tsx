// The live audience board for any screen or browser on the network: /board, /board?view=join,
// ?view=leaderboard, ?view=qa, ?theme=light. Click or press F to go full screen.

import '../styles/theme.css';
import { AudSocket } from '../audience/socket';
import { paintBoard } from '../engine/board';

const q = new URLSearchParams(location.search);
const canvas = document.createElement('canvas');
canvas.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;cursor:none';
document.getElementById('app')!.appendChild(canvas);
document.title = 'Live board — OpenExhibit';
let state: any = { active: false };
const sock = new AudSocket('/ws/aud/board', (m) => {
  if (m.t === 'aud') state = m.aud;
});
const ctx = canvas.getContext('2d')!;
const frame = () => {
  requestAnimationFrame(frame);
  const dpr = Math.min(2, devicePixelRatio || 1);
  const w = Math.round(innerWidth * dpr), h = Math.round(innerHeight * dpr);
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  paintBoard(ctx, w, h, sock.connected || state.active ? state : { active: false }, { view: q.get('view') ?? 'auto', theme: q.get('theme') ?? undefined, now: sock.clock.now() });
};
frame();
const full = () => document.documentElement.requestFullscreen?.().catch(() => {});
canvas.addEventListener('dblclick', full);
window.addEventListener('keydown', (e) => e.key.toLowerCase() === 'f' && full());
