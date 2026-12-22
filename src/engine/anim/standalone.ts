// The player inside exported animation pages: the page carries the animation and its pictures
// and sounds; this fits the animation in the window, plays it, and lets visitors use its buttons.
// Scripts that talk to an exhibit keep their variables on the page (dynamic text shows them).
import type { Animation } from '../../shared/model';
import { createPlayer, isAS3 } from './players';
import { typing } from '../as3/player';

interface Page {
  anim: Animation;
  assets: Record<string, string>;
  /** Asset names (ActionScript loads sounds and pictures by name). */
  names?: Record<string, string>;
}

const data = (globalThis as any).__OEX_ANIM__ as Page | undefined;
const canvas = document.getElementById('stage') as HTMLCanvasElement | null;

if (data && canvas) start(data, canvas);

function start(page: Page, c: HTMLCanvasElement) {
  const a = page.anim;
  const vars: Record<string, unknown> = {};
  const pics = new Map<string, HTMLImageElement | null>();
  const sounds = new Map<string, HTMLAudioElement>();
  const player = createPlayer(a, {
    image: (asset) => {
      if (!pics.has(asset)) {
        pics.set(asset, null);
        const src = page.assets[asset];
        if (src) {
          const img = new Image();
          img.onload = () => pics.set(asset, img);
          img.src = src;
        }
      }
      return pics.get(asset) ?? null;
    },
    vars: () => vars,
    sound: (asset) => {
      const src = page.assets[asset];
      if (!src) return;
      let el = sounds.get(asset);
      if (!el) {
        el = new Audio(src);
        sounds.set(asset, el);
      }
      el.currentTime = 0;
      el.play().catch(() => {});
    },
    emit: (name, value) => {
      console.info('event', name, value);
      window.dispatchEvent(new CustomEvent('animation-event', { detail: { name, value } }));
    },
    set: (name, value) => {
      vars[name] = value;
    },
    act: (actions) => {
      for (const x of actions as any[]) if (x?.type === 'set' && x.var) vars[x.var] = x.value?.value ?? x.value;
    },
    talks: () => true,
    trace: (t) => console.info(t),
    error: (t) => console.warn(t),
    resolve: (url) => {
      if (page.assets[url]) return page.assets[url];
      const file = url.split(/[\\/]/).pop()!.split('?')[0];
      const bare = file.replace(/\.[^.]+$/, '');
      for (const [id, name] of Object.entries(page.names ?? {})) if (name === url || name === file || name.replace(/\.[^.]+$/, '') === bare) return page.assets[id] ?? null;
      return /^(https?:|data:)/i.test(url) ? url : null;
    },
    open: (url, target) => window.open(url, target || '_blank', 'noopener'),
  }, { loop: true, autoplay: true, scripts: true });
  const ctx = c.getContext('2d')!;
  let last = performance.now();
  const fit = () => {
    const dpr = window.devicePixelRatio || 1;
    const W = Math.round(c.clientWidth * dpr), H = Math.round(c.clientHeight * dpr);
    if (c.width !== W || c.height !== H) {
      c.width = W;
      c.height = H;
    }
    const s = Math.min(W / a.width, H / a.height);
    return { s, ox: (W - a.width * s) / 2, oy: (H - a.height * s) / 2, dpr };
  };
  const frame = (now: number) => {
    requestAnimationFrame(frame);
    player.update((now - last) / 1000);
    last = now;
    const g = fit();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.setTransform(g.s, 0, 0, g.s, g.ox, g.oy);
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, a.width, a.height);
    ctx.clip();
    player.draw(ctx);
    ctx.restore();
  };
  requestAnimationFrame(frame);
  const at = (e: PointerEvent): [number, number] => {
    const g = fit();
    const r = c.getBoundingClientRect();
    return [((e.clientX - r.left) * g.dpr - g.ox) / g.s, ((e.clientY - r.top) * g.dpr - g.oy) / g.s];
  };
  const on = (type: 'down' | 'move' | 'up' | 'cancel') => (e: PointerEvent) => {
    const [x, y] = at(e);
    if (isAS3(player)) {
      player.pointer(type, x, y, { id: e.pointerId, touch: e.pointerType === 'touch', shift: e.shiftKey, ctrl: e.ctrlKey, alt: e.altKey });
      c.style.cursor = player.cursor || 'default';
      return;
    }
    const took = player.pointer(type, x, y);
    if (type === 'move') c.style.cursor = took ? 'pointer' : 'default';
  };
  if (isAS3(player)) {
    const key = (e: KeyboardEvent) => {
      const used = player.key(e.type === 'keydown' ? 'down' : 'up', { key: e.key, code: e.code, shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey, alt: e.altKey, location: e.location });
      if (used || typing(player) || ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', ' '].includes(e.key)) e.preventDefault();
    };
    window.addEventListener('keydown', key);
    window.addEventListener('keyup', key);
    c.addEventListener('wheel', (e) => {
      e.preventDefault();
      player.wheel(e.deltaY);
    }, { passive: false });
  }
  c.addEventListener('pointerdown', on('down'));
  c.addEventListener('pointermove', on('move'));
  c.addEventListener('pointerup', on('up'));
  c.addEventListener('pointercancel', on('cancel'));
  (globalThis as any).animation = player;
}
