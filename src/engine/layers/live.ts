// Live layers (audience board, booth panel) and extension layers (web interactives, plug-ins).

import { CanvasLayer, type Frame, type PointerEv } from './base';
import { paintBoard } from '../board';
import { drawText, interpolate, localText, roundRect } from '../text';
import qrcode from '../qr';

export class AudienceLayer extends CanvasLayer {
  protected animated = true;
  draw(ctx: CanvasRenderingContext2D, w: number, h: number, f: Frame) {
    const p = this.layer.props;
    paintBoard(ctx, w, h, this.host.audience(), { view: p.view, theme: p.theme, now: f.t });
  }
}

/** Countdown, flash, recording light and download QR code for the green-screen booth. */
export class BoothLayer extends CanvasLayer {
  protected animated = true;
  draw(ctx: CanvasRenderingContext2D, w: number, h: number, f: Frame) {
    const p = this.layer.props;
    const b = this.host.booth() ?? { state: 'idle' };
    const u = Math.min(w / 1920, h / 1080);
    const size = (p.size || 56) * u;
    const color = p.color || '#ffffff';
    switch (b.state) {
      case 'countdown': {
        const left = Math.ceil((b.until - f.t) / 1000);
        if (left > 0) {
          ctx.beginPath();
          ctx.arc(w / 2, h / 2, 170 * u, 0, Math.PI * 2);
          ctx.fillStyle = '#00000088';
          ctx.fill();
          drawText(ctx, String(left), w / 2 - 200 * u, h / 2 - 200 * u, 400 * u, 400 * u, { font: 'Noto Sans', size: 240 * u, weight: '800', color, align: 'center', valign: 'middle', lineHeight: 1 });
        }
        break;
      }
      case 'flash': {
        const a = Math.max(0, 1 - (f.t - b.at) / 600);
        ctx.fillStyle = `rgba(255,255,255,${a})`;
        ctx.fillRect(0, 0, w, h);
        break;
      }
      case 'recording': {
        const left = Math.max(0, Math.ceil((b.until - f.t) / 1000));
        ctx.beginPath();
        ctx.arc(70 * u, 70 * u, 22 * u, 0, Math.PI * 2);
        ctx.fillStyle = Math.floor(f.t / 500) % 2 ? '#f85149' : '#f8514955';
        ctx.fill();
        drawText(ctx, `Recording ${left}`, 110 * u, 40 * u, 600 * u, 60 * u, { font: 'Noto Sans', size: 44 * u, weight: '700', color, align: 'left', valign: 'middle', lineHeight: 1 });
        break;
      }
      case 'busy':
        drawText(ctx, 'Saving…', 0, h - 140 * u, w, 100 * u, { font: 'Noto Sans', size, weight: '700', color, align: 'center', valign: 'middle', lineHeight: 1 });
        break;
      case 'qr': {
        if (f.t > b.until) break;
        const qs = Math.min(h * 0.42, w * 0.25);
        const x = w - qs - 80 * u, y = h - qs - 170 * u;
        roundRect(ctx, x - 30 * u, y - 30 * u, qs + 60 * u, qs + 150 * u, 24 * u);
        ctx.fillStyle = '#000000b8';
        ctx.fill();
        const m = qrcode(b.url || '');
        const n = m.length, s = qs / (n + 4);
        ctx.fillStyle = '#fff';
        ctx.fillRect(x, y, qs, qs);
        ctx.fillStyle = '#000';
        for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (m[r][c]) ctx.fillRect(x + (c + 2) * s, y + (r + 2) * s, s + 0.5, s + 0.5);
        drawText(ctx, interpolate(localText(p.scan, f.lang), f.vars, f.extra), x - 20 * u, y + qs + 10 * u, qs + 40 * u, 100 * u, { font: 'Noto Sans', size: 34 * u, weight: '700', color: '#fff', align: 'center', valign: 'middle', lineHeight: 1.1 });
        break;
      }
      default: {
        const msg = interpolate(localText(p.prompt, f.lang), f.vars, f.extra);
        if (msg) {
          const pulse = 0.75 + 0.25 * Math.sin(f.t / 500);
          ctx.globalAlpha = pulse;
          drawText(ctx, msg, 0, h - 150 * u, w, 110 * u, { font: 'Noto Sans', size, weight: '700', color, align: 'center', valign: 'middle', lineHeight: 1 });
          ctx.globalAlpha = 1;
        }
      }
    }
    if (b.error && f.t - (b.errorAt ?? 0) < 4000) drawText(ctx, b.error, 0, 20 * u, w, 60 * u, { font: 'Noto Sans', size: 30 * u, weight: '600', color: '#f85149', align: 'center', valign: 'top', lineHeight: 1 });
  }
}

/** Local HTML5 interactive in an iframe over the output (kiosk outputs only: cannot be warped). */
export class WebLayer extends CanvasLayer {
  interactive = false;
  private frame: HTMLIFrameElement | null = null;
  private src = '';
  draw(ctx: CanvasRenderingContext2D, w: number, h: number, f: Frame) {
    const p = this.layer.props;
    ctx.fillStyle = '#161b22';
    ctx.fillRect(0, 0, w, h);
    const name = this.host.assets.asset(p.asset)?.name ?? 'no page chosen';
    drawText(ctx, `Web interactive\n${name}`, 0, 0, w, h, { font: 'JetBrains Mono', size: Math.min(36, h / 8), weight: '600', color: '#8b949e', align: 'center', valign: 'middle', lineHeight: 1.4 });
    if (f.editing) return;
    const url = this.url();
    if (url && url !== this.src) {
      this.src = url;
      this.frame ??= document.createElement('iframe');
      this.frame.src = url;
      this.frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-pointer-lock');
      this.frame.style.border = '0';
      this.frame.style.background = '#000';
      this.frame.style.transformOrigin = '0 0';
      this.host.overlay(this.layer, this.frame);
    }
  }
  private url(): string {
    const p = this.layer.props;
    const base = this.host.assets.url(p.asset);
    if (!base) return '';
    return p.page && !base.endsWith(p.page) ? base.replace(/[^/]+$/, p.page) : base;
  }
  update(f: Frame) {
    super.update(f);
    if (this.frame) this.frame.style.zoom = String(this.layer.props.zoom || 1);
  }
  dispose() {
    this.host.overlay(this.layer, null);
    this.frame = null;
    super.dispose();
  }
}

/**
 * Plug-in layer: an ES module from the exhibit exporting `create(api)` that draws into a canvas.
 * api = { canvas, width, height, config, vars(), emit(name, value), assetUrl(id) }
 * returns { update(frame), pointer?(e), dispose?() }
 */
export class PluginLayer extends CanvasLayer {
  interactive = true;
  protected animated = true;
  private instance: any = null;
  private loading = '';
  private failed = '';
  private surface = document.createElement('canvas');
  private vars: Record<string, any> = {};
  /** The settings the plug-in sees (kept as one object, changed in place when edited). */
  private config: Record<string, any> = {};
  private configKey = '';
  private defaults: Record<string, any> = {};
  draw(ctx: CanvasRenderingContext2D, w: number, h: number, f: Frame) {
    this.vars = f.vars;
    const p = this.layer.props;
    const key = JSON.stringify(p.config ?? {});
    if (key !== this.configKey) {
      this.configKey = key;
      for (const k of Object.keys(this.config)) delete this.config[k];
      Object.assign(this.config, this.defaults, p.config ?? {});
    }
    if (p.plugin !== this.loading) {
      this.loading = p.plugin;
      this.instance?.dispose?.();
      this.instance = null;
      this.failed = '';
      const want = p.plugin;
      if (p.plugin) this.host.plugin(p.plugin).then((mod) => {
        if (want !== this.loading) return;
        this.surface.width = Math.round(w);
        this.surface.height = Math.round(h);
        this.defaults = mod.defaults ?? {};
        for (const k of Object.keys(this.config)) delete this.config[k];
        Object.assign(this.config, this.defaults, this.layer.props.config ?? {});
        const base: string = mod.base ?? '';
        this.instance = mod.create({
          canvas: this.surface, width: w, height: h, config: this.config,
          vars: () => this.vars, emit: (name: string, value?: unknown) => this.host.emit('event', name, value ?? null),
          assetUrl: (id: string) => this.host.assets.url(id),
          url: (path: string) => (base ? new URL(base + path.replace(/^\.?\//, ''), location.href).href : path),
        });
      }).catch((e) => (this.failed = String(e?.message ?? e)));
    }
    if (this.instance) {
      if (this.surface.width !== Math.round(w) || this.surface.height !== Math.round(h)) {
        this.surface.width = Math.round(w);
        this.surface.height = Math.round(h);
      }
      try {
        this.instance.update?.({ t: f.t, dt: f.dt, vars: f.vars, channels: f.channels, lang: f.lang, editing: f.editing, config: this.config, width: this.surface.width, height: this.surface.height });
      } catch (e) {
        this.failed = String((e as Error).message);
        this.instance = null;
      }
      ctx.drawImage(this.surface, 0, 0, w, h);
      return;
    }
    ctx.fillStyle = '#161b22';
    ctx.fillRect(0, 0, w, h);
    drawText(ctx, this.failed ? `Plug-in error:\n${this.failed}` : 'Plug-in', 10, 0, w - 20, h, { font: 'JetBrains Mono', size: Math.min(28, h / 8), weight: '600', color: this.failed ? '#f85149' : '#8b949e', align: 'center', valign: 'middle', lineHeight: 1.4 });
  }
  pointer(e: PointerEv) {
    this.instance?.pointer?.(e);
    if (e.type === 'up' && this.layer.actions?.length) this.host.emit('press', this.layer.id);
  }
  dispose() {
    this.instance?.dispose?.();
    super.dispose();
  }
}
