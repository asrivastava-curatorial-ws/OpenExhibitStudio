// A simulation on a kiosk: a pack in the Simulatorium format (.simpack, part of the exhibit) runs in a sandboxed
// frame over the output (src/simrt); or Simulatorium's own Player, when this computer has it, shows one of its
// simulations. Visitors' touches inside keep the screen awake; the exhibit's variables, events and media actions
// (start again, open a guided experiment) reach the simulation, and what it reports reaches the rules.

import JSZip from 'jszip';
import { CanvasLayer, type Frame } from './base';
import { drawText, roundRect, interpolate, localText } from '../text';

interface Pack { manifest: any; files: Record<string, ArrayBuffer>; plate: string | null }

const packs = new Map<string, Promise<Pack>>();

/** A pack's files, read once per page (by its address and checksum). */
export function loadPack(url: string, key: string): Promise<Pack> {
  let p = packs.get(key);
  if (!p) {
    p = (async () => {
      const res = await fetch(url, { credentials: 'same-origin' });
      if (!res.ok) throw new Error(`the pack could not be read (${res.status})`);
      const zip = await JSZip.loadAsync(await res.arrayBuffer());
      const names = Object.keys(zip.files).filter((n) => !zip.files[n].dir);
      const man = names.filter((n) => n === 'simulation.json' || /^[^/]+\/simulation\.json$/.test(n)).sort((a, b) => a.length - b.length)[0];
      if (!man) throw new Error('the pack has no simulation.json');
      const root = man.slice(0, -'simulation.json'.length);
      const files: Record<string, ArrayBuffer> = {};
      for (const n of names) if (n.startsWith(root)) files[n.slice(root.length)] = await zip.files[n].async('arraybuffer');
      const manifest = JSON.parse(new TextDecoder().decode(files['simulation.json']));
      const platePath = String(manifest.plate ?? '').replace(/^\.?\//, '');
      const plate = platePath && files[platePath] ? URL.createObjectURL(new Blob([files[platePath]], { type: platePath.endsWith('.svg') ? 'image/svg+xml' : platePath.endsWith('.png') ? 'image/png' : platePath.endsWith('.webp') ? 'image/webp' : 'image/jpeg' })) : null;
      return { manifest, files, plate };
    })();
    p.catch(() => packs.delete(key));
    packs.set(key, p);
  }
  return p;
}

let link: Promise<{ base: string; ok: boolean }> | null = null;
/** Where Simulatorium's Player is for this computer: its folder served here, or an address it shares. */
function simulatorium(): Promise<{ base: string; ok: boolean }> {
  link ??= fetch('/api/simulatorium', { credentials: 'same-origin' })
    .then((r) => (r.ok ? r.json() : {}))
    .then((j: any) => (j.folderOk ? { base: '/simulatorium/', ok: true } : j.url ? { base: String(j.url).replace(/\/?$/, '/'), ok: true } : { base: '', ok: false }))
    .catch(() => ({ base: '', ok: false }));
  return link;
}

export function parseSource(source: string): { from: 'pack' | 'simulatorium' | ''; id: string } {
  const m = /^(pack|simulatorium):(.+)$/.exec(source ?? '');
  return m ? { from: m[1] as 'pack' | 'simulatorium', id: m[2] } : { from: '', id: '' };
}

export class SimLayer extends CanvasLayer {
  interactive = false;
  private frame: HTMLIFrameElement | null = null;
  private port: MessagePort | null = null;
  private pack: Pack | null = null;
  private packKey = '';
  private error = '';
  private plate: HTMLImageElement | null = null;
  private plateUrl = '';
  private started = false;
  private paused = false;
  private lastTouch = 0;
  private engaged = false;
  private lastCmd = -1;
  private varsSent = '';
  private varsAt = 0;
  private vars: Record<string, unknown> = {};
  private built = '';
  private scene: string | null = null;
  private lastInput = 0;

  protected signature(f: Frame) {
    return JSON.stringify(this.layer.props) + f.lang + this.error + (this.pack ? 'p' : '') + (this.plate?.complete ? 'i' : '') + String(f.editing);
  }

  draw(ctx: CanvasRenderingContext2D, w: number, h: number, f: Frame) {
    const p = this.layer.props;
    const src = parseSource(p.source);
    const u = Math.min(w, h) / 1080;
    ctx.fillStyle = p.theme === 'light' ? '#f6f8fa' : '#0d1117';
    ctx.fillRect(0, 0, w, h);
    if (src.from === 'pack') this.ensurePack(src.id);
    const man = this.pack?.manifest;
    if (this.plate?.complete && this.plate.naturalWidth) {
      const iw = this.plate.naturalWidth, ih = this.plate.naturalHeight;
      const s = Math.min((w * 0.7) / iw, (h * 0.55) / ih);
      const dw = iw * s, dh = ih * s;
      ctx.save();
      roundRect(ctx, (w - dw) / 2, h * 0.12, dw, dh, 18 * u);
      ctx.clip();
      ctx.drawImage(this.plate, (w - dw) / 2, h * 0.12, dw, dh);
      ctx.restore();
    }
    const ink = p.theme === 'light' ? '#1f2328' : '#e6edf3', muted = p.theme === 'light' ? '#656d76' : '#8b949e';
    const title = src.from === 'simulatorium' ? `Simulatorium: ${src.id}` : man?.name ?? (src.from ? 'Simulation' : 'Choose a simulation');
    drawText(ctx, title, 0, h * 0.7, w, 90 * u, { font: 'Noto Sans', size: 64 * u, weight: '700', color: ink, align: 'center', valign: 'middle', lineHeight: 1.1 });
    const sub = this.error ? this.error : src.from === 'simulatorium' ? `Shown by Simulatorium's Player${p.scene ? ` · scene ${p.scene}` : ''}` : man?.blurb ?? '';
    drawText(ctx, sub, w * 0.1, h * 0.7 + 90 * u, w * 0.8, 120 * u, { font: 'Noto Sans', size: 32 * u, weight: '400', color: this.error ? '#f85149' : muted, align: 'center', valign: 'top', lineHeight: 1.3 });
    if (f.editing) return;
    this.ensureFrame(f);
  }

  private ensurePack(assetId: string) {
    const a = this.host.assets.asset(assetId);
    const url = this.host.assets.url(assetId);
    if (!a || !url) {
      this.error = assetId ? 'The pack is missing from the exhibit' : '';
      return;
    }
    const key = `${url}#${a.sha256 ?? ''}`;
    if (key === this.packKey) return;
    this.packKey = key;
    this.pack = null;
    this.error = '';
    loadPack(url, key)
      .then((pk) => {
        if (key !== this.packKey) return;
        this.pack = pk;
        if (pk.plate && pk.plate !== this.plateUrl) {
          this.plateUrl = pk.plate;
          const img = new Image();
          img.onload = () => this.update(this.lastFrame!);
          img.src = pk.plate;
          this.plate = img;
        }
        if (this.lastFrame) this.update(this.lastFrame);
      })
      .catch((e) => {
        this.error = String(e?.message ?? e);
        if (this.lastFrame) this.update(this.lastFrame);
      });
  }

  private lastFrame: Frame | null = null;
  private backText = '';

  update(f: Frame) {
    this.lastFrame = f;
    super.update(f);
    if (f.editing || !this.frame) return;
    const shown = this.frame.style.display !== 'none' && this.object.visible;
    if (shown === this.paused) {
      this.paused = !shown;
      this.port?.postMessage({ type: this.paused ? 'pause' : 'resume' });
    }
    const p = this.layer.props;
    // Media actions: start again, open a guided experiment.
    const cmd = f.state?.media?.[this.layer.id];
    if (cmd && cmd.at !== this.lastCmd) {
      const first = this.lastCmd === -1;
      this.lastCmd = cmd.at;
      if (!first || f.t - cmd.at < 2000) {
        if (cmd.cmd === 'restart') this.restart(false);
        else if ((cmd.cmd === 'gotoStop' || cmd.cmd === 'gotoPlay') && cmd.frame !== undefined) this.port?.postMessage({ type: 'command', cmd: 'experiment', arg: String(cmd.frame) });
      }
    }
    // The exhibit's variables, when they change (at most four times a second).
    this.vars = f.vars;
    if (p.bridge !== false && this.port && this.started && performance.now() - this.varsAt > 250) {
      this.varsAt = performance.now();
      const s = safeJson(f.vars);
      if (s !== this.varsSent) {
        this.varsSent = s;
        this.port.postMessage({ type: 'vars', vars: JSON.parse(s) });
      }
    }
    // Nobody for a while: start afresh for the next visitor.
    if (p.idle > 0 && this.engaged && performance.now() - this.lastTouch > p.idle * 1000) {
      this.engaged = false;
      this.restart(p.attract !== false);
    }
  }

  private ensureFrame(f: Frame) {
    const p = this.layer.props;
    const src = parseSource(p.source);
    this.backText = interpolate(localText(p.back, f.lang), f.vars, f.extra).trim();
    const want = `${this.backText}|${p.source}|${p.scene}|${p.chrome}|${p.panel}|${p.dock}|${p.theme}|${p.textScale}|${p.sound}|${p.volume}|${p.attract}|${p.idle}|${src.from === 'pack' ? (this.pack ? this.packKey : '') : ''}`;
    if (want === this.built) return;
    if (src.from === 'pack' && !this.pack) return;
    if (!src.from) return;
    this.built = want;
    if (src.from === 'pack') this.openPack(p.attract !== false);
    else void this.openPlayer(src.id, f);
  }

  private makeFrame(url: string, sandbox: string) {
    this.port?.close();
    this.port = null;
    this.started = false;
    this.varsSent = '';
    const frame = document.createElement('iframe');
    frame.setAttribute('sandbox', sandbox);
    frame.setAttribute('allow', 'xr-spatial-tracking; fullscreen; autoplay');
    frame.setAttribute('referrerpolicy', 'no-referrer');
    frame.style.border = '0';
    frame.style.background = '#000';
    frame.src = url;
    this.frame = frame;
    this.host.overlay(this.layer, frame);
    return frame;
  }

  /** A pack: the sandboxed frame, given the pack's files once it is ready. */
  private openPack(attract: boolean) {
    const pk = this.pack!;
    const frame = this.makeFrame('/simframe.html', 'allow-scripts allow-pointer-lock');
    frame.addEventListener('load', () => {
      if (this.frame !== frame) return;
      const ch = new MessageChannel();
      this.port = ch.port1;
      ch.port1.onmessage = (m) => this.fromFrame(m.data, attract, pk);
      frame.contentWindow?.postMessage({ simrt: 1, type: 'port' }, '*', [ch.port2]);
    }, { once: true });
  }

  private storeKey(pk: Pack) {
    return `oex.simstore.${this.host.exhibit()?.id ?? ''}.${pk.manifest.id}`;
  }

  private fromFrame(m: any, attract: boolean, pk: Pack) {
    const p = this.layer.props;
    const primary = this.host.primary?.() ?? true;
    switch (m?.type) {
      case 'ready': {
        let store: Record<string, unknown> = {};
        try {
          store = JSON.parse(localStorage.getItem(this.storeKey(pk)) ?? '{}');
        } catch {
          store = {};
        }
        const sceneIds: string[] = (pk.manifest.scenes ?? []).map((s: any) => s.id);
        const scene = this.scene ?? (p.scene && sceneIds.includes(p.scene) ? p.scene : sceneIds[0] ?? null);
        const reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
        this.port?.postMessage({
          type: 'load', manifest: pk.manifest, files: pk.files, scene,
          settings: { theme: p.theme === 'light' ? 'light' : 'dark', textScale: Number(p.textScale) || 1, sound: p.sound !== false, volume: Number(p.volume ?? 0.8), reducedMotion: reduced, idleMinutes: (Number(p.idle) || 0) / 60 },
          options: { chrome: p.chrome !== false, panel: p.panel === 'hide' ? 'hide' : 'auto', dock: p.dock === 'hide' ? 'hide' : 'auto', kiosk: true, back: this.backText },
          store, vars: p.bridge === false ? {} : JSON.parse(safeJson(this.vars)), attract,
        });
        break;
      }
      case 'started':
        this.started = true;
        this.error = '';
        if (p.experiment) this.port?.postMessage({ type: 'command', cmd: 'experiment', arg: String(p.experiment) });
        break;
      case 'touch': {
        this.lastTouch = performance.now();
        this.engaged = true;
        // The screen stays awake while someone uses the simulation (one report every few seconds is enough).
        if (primary && this.lastTouch - this.lastInput > 3000) {
          this.lastInput = this.lastTouch;
          this.host.emit('input', this.layer.id);
        }
        break;
      }
      case 'restart':
        this.restart(false);
        break;
      case 'back':
        // The layer's own actions (going back to a menu, as a rule may also do).
        if (primary) this.host.emit('press', this.layer.id);
        break;
      case 'store':
        try {
          localStorage.setItem(this.storeKey(pk), JSON.stringify(m.store ?? {}));
        } catch {
          /* kept for this visit only */
        }
        break;
      case 'scene':
        this.scene = m.id ?? null;
        if (primary) this.host.emit('change', this.layer.id, m.id ?? '');
        break;
      case 'emit':
        if (primary) this.host.emit('event', String(m.name), m.value ?? null);
        break;
      case 'set':
        if (primary && p.bridge !== false && this.host.act) this.host.act([{ type: 'set', var: String(m.name), value: { value: m.value } }]);
        break;
      case 'guide':
        if (primary) this.host.emit('event', `experiment-${m.what}`, m.id);
        break;
      case 'error':
        console.warn(`simulation ${pk.manifest.id}:`, m.message);
        break;
    }
  }

  /** Starts the simulation again in a new frame (a clean page), with the title screen if asked. */
  private restart(attract: boolean) {
    const src = parseSource(this.layer.props.source);
    if (src.from === 'pack' && this.pack) this.openPack(attract);
    else if (src.from === 'simulatorium' && this.frame) this.frame.src = this.frame.src;
  }

  /** Simulatorium's own Player, from its folder served here or the address it shares. */
  private async openPlayer(id: string, f: Frame) {
    const p = this.layer.props;
    const l = await simulatorium();
    if (!l.ok) {
      this.error = 'Simulatorium is not set up on this computer (Media → Simulations → Simulatorium)';
      this.update(f);
      return;
    }
    const q = new URLSearchParams({ kiosk: '1', idle: String(Math.max(0, Number(p.idle) || 0)), attract: p.attract === false ? '0' : '1', chrome: p.chrome === false ? '0' : '1' });
    if (id.startsWith('file:')) q.set('pack', id.slice(5));
    else q.set('sim', id);
    if (p.scene) q.set('scene', p.scene);
    const frame = this.makeFrame(`${l.base}player.html?${q}`, 'allow-scripts allow-same-origin allow-pointer-lock allow-forms');
    frame.addEventListener('load', () => {
      // Served from here, the Player's page can be watched for touches (to keep the screen awake).
      try {
        frame.contentWindow?.addEventListener('pointerdown', () => {
          const now = performance.now();
          if (now - this.lastInput > 3000) {
            this.lastInput = now;
            this.host.emit('input', this.layer.id);
          }
        }, true);
      } catch {
        /* another computer's address */
      }
    });
  }

  dispose() {
    this.port?.close();
    this.host.overlay(this.layer, null);
    this.frame = null;
    super.dispose();
  }
}

function safeJson(v: unknown): string {
  try {
    return JSON.stringify(v ?? {}) ?? '{}';
  } catch {
    return '{}';
  }
}
