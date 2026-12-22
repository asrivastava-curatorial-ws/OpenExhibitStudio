// Visitor passports in exhibits: the 'passport' scene layer is a check-in station (a card's QR code shown to its
// camera, an NFC or QR reader that types the code, or a phone scanning the station's own QR code), a progress
// display, or a leaderboard.

import type { PassportConfig } from '../../shared/model';
import { CanvasLayer, type Frame } from '../layers/base';
import { drawText, roundRect } from '../text';
import qrcode from '../qr';

interface Leader {
  nick: string;
  points: number;
  stamps: number;
}

export class PassportLayer extends CanvasLayer {
  protected animated = true;
  private media: typeof import('../layers/media') | null = null;
  private camDevice: string | null = null;
  private video: HTMLVideoElement | null = null;
  private grab = document.createElement('canvas');
  private lastScan = { code: '', at: 0 };
  private decoding = false;
  private nextDecode = 0;
  private typed = '';
  private typedAt = 0;
  private keyHandler: ((e: KeyboardEvent) => void) | null = null;
  private stationUrl = '';
  private leaders: Leader[] = [];
  private leadersAt = -1e9;
  private jsqr: ((d: Uint8ClampedArray, w: number, h: number, o?: any) => { data: string } | null) | null = null;
  /** When this layer was last drawn (its screen is shown in this window). */
  private drawnAt = -1e9;

  constructor(...a: ConstructorParameters<typeof CanvasLayer>) {
    super(...a);
    void import('../layers/media').then((m) => (this.media = m));
    // NFC and QR readers type the code and Enter (so can a keyboard). Event times, not handling times: a busy page
    // handles keys late but their times stay close.
    this.keyHandler = (e: KeyboardEvent) => {
      // Only a station this window shows (other screens' scenes may still be loaded here).
      if (!this.object.visible || performance.now() - this.drawnAt > 1000 || this.layer.props.mode === 'leaders' || this.layer.props.keys === false) return;
      const now = e.timeStamp || performance.now();
      if (now - this.typedAt > 1500) this.typed = '';
      this.typedAt = now;
      if (e.key === 'Enter') {
        if (this.typed.length >= 4) this.scanned(this.typed);
        this.typed = '';
      } else if (e.key.length === 1) this.typed += e.key;
    };
    if (typeof window !== 'undefined') window.addEventListener('keydown', this.keyHandler);
  }

  private cfg(): PassportConfig | undefined {
    return this.host.exhibit()?.passport;
  }

  private scanned(raw: string) {
    const now = performance.now();
    if (raw === this.lastScan.code && now - this.lastScan.at < 6000) return;
    this.lastScan = { code: raw, at: now };
    this.host.emit('passport-scan', this.layer.props.station ?? '', raw);
  }

  /** The station's address for phones (signed by the core). */
  private async loadStationUrl(station: string) {
    try {
      const [info, admin] = await Promise.all([fetch('/api/info').then((r) => r.json()), fetch('/api/passport/admin').then((r) => r.json())]);
      const host = info.addresses?.[0] ? `http://${info.addresses[0]}:${info.port}` : location.origin;
      const key = admin.stationKeys?.[station];
      if (key) this.stationUrl = `${host}/passport?s=${encodeURIComponent(station)}&k=${key}`;
    } catch {
      /* stations without the address still scan cards */
    }
  }

  private camera(f: Frame) {
    const want = this.layer.props.camera !== undefined && this.layer.props.useCamera ? String(this.layer.props.camera) : null;
    if (!this.media || f.editing) return;
    if (want !== this.camDevice) {
      if (this.camDevice !== null) this.media.closeCamera(this.camDevice);
      this.camDevice = want;
      this.video = want !== null ? this.media.openCamera(want).video : null;
    }
    // A few decodes a second (the QR reader takes time).
    const v = this.video;
    if (!v?.videoWidth || this.decoding || performance.now() < this.nextDecode) return;
    this.nextDecode = performance.now() + 220;
    this.decoding = true;
    const go = async () => {
      this.jsqr ??= ((await import('jsqr')).default as any);
      const w = 640, h = Math.round((640 * v.videoHeight) / v.videoWidth);
      this.grab.width = w;
      this.grab.height = h;
      const g = this.grab.getContext('2d', { willReadFrequently: true })!;
      g.drawImage(v, 0, 0, w, h);
      const r = this.jsqr!(g.getImageData(0, 0, w, h).data, w, h, { inversionAttempts: 'dontInvert' });
      if (r?.data) this.scanned(r.data);
    };
    void go().catch(() => {}).finally(() => (this.decoding = false));
  }

  draw(ctx: CanvasRenderingContext2D, w: number, h: number, f: Frame) {
    if (!f.editing) this.drawnAt = performance.now();
    const p = this.layer.props;
    const cfg = this.cfg();
    const accent = cfg?.takeHome?.accent || '#1f6feb';
    ctx.fillStyle = p.background || '#0d1117';
    ctx.fillRect(0, 0, w, h);
    const font = 'Noto Sans';
    if (!cfg?.enabled) {
      drawText(ctx, 'Visitor passport\n(turn passports on in the Passport workspace)', 0, 0, w, h, { font: 'JetBrains Mono', size: Math.min(32, h / 10), weight: '600', color: '#8b949e', align: 'center', valign: 'middle', lineHeight: 1.4 });
      return;
    }
    if (p.mode === 'leaders') return this.drawLeaders(ctx, w, h, cfg, accent);
    const station = cfg.stations.find((s) => s.id === p.station);
    if (!station) {
      drawText(ctx, 'Passport station\n(choose a station in the layer settings)', 0, 0, w, h, { font: 'JetBrains Mono', size: Math.min(32, h / 10), weight: '600', color: '#8b949e', align: 'center', valign: 'middle', lineHeight: 1.4 });
      return;
    }
    this.camera(f);
    if (p.showQr && !this.stationUrl && !f.editing) {
      this.stationUrl = ' ';
      void this.loadStationUrl(station.id);
    }
    const vars = f.vars;
    const recent = !f.editing && vars['passport.station'] === station.id && f.t - Number(vars['passport.time'] ?? -1e9) < (p.showFor ?? 6) * 1000;
    const s = Math.min(w, h * 1.6);
    if (recent) {
      // The stamp: big, landing with a little bounce.
      const age = (f.t - Number(vars['passport.time'])) / 1000;
      const k = Math.min(1, age / 0.35);
      const scale = 1.6 - 0.6 * (1 - (1 - k) ** 3) + (k >= 1 ? 0 : 0);
      const r = s * 0.16 * scale;
      const cx = w / 2, cy = h * 0.36;
      ctx.save();
      ctx.globalAlpha = Math.min(1, age / 0.15);
      ctx.translate(cx, cy);
      ctx.rotate((-8 * Math.PI) / 180);
      ctx.strokeStyle = accent;
      ctx.lineWidth = r * 0.09;
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.82, 0, Math.PI * 2);
      ctx.stroke();
      drawText(ctx, station.icon || '★', -r, -r, r * 2, r * 2, { font, size: r * 0.9, weight: '700', color: accent, align: 'center', valign: 'middle', lineHeight: 1 });
      ctx.restore();
      const first = !!vars['passport.first'];
      const line1 = first ? `Welcome, ${vars['passport.nick'] ?? ''}!` : `Welcome back, ${vars['passport.nick'] ?? ''}`;
      const line2 = `${vars['passport.stamps'] ?? 0} of ${cfg.stations.length} stamps · ${vars['passport.points'] ?? 0} points`;
      drawText(ctx, line1, 0, h * 0.58, w, h * 0.1, { font, size: s * 0.055, weight: '700', color: '#f0f6fc', align: 'center', valign: 'middle', lineHeight: 1.1 });
      drawText(ctx, line2, 0, h * 0.68, w, h * 0.08, { font, size: s * 0.04, weight: '400', color: '#c9d1d9', align: 'center', valign: 'middle', lineHeight: 1.1 });
      const badge = String(vars['passport.newBadge'] ?? '');
      if (badge && first) {
        const bw = Math.min(w * 0.8, s * 0.7), bh = h * 0.1;
        ctx.fillStyle = '#e3b341';
        roundRect(ctx, (w - bw) / 2, h * 0.8, bw, bh, bh / 2);
        ctx.fill();
        drawText(ctx, `New badge: ${badge}`, (w - bw) / 2, h * 0.8, bw, bh, { font, size: bh * 0.42, weight: '700', color: '#1d1d1d', align: 'center', valign: 'middle', lineHeight: 1 });
      }
      return;
    }
    // Waiting: the station, what to do, and the phones' QR code.
    drawText(ctx, station.icon || '★', 0, h * 0.08, w, h * 0.22, { font, size: Math.min(h * 0.18, s * 0.14), weight: '700', color: accent, align: 'center', valign: 'middle', lineHeight: 1 });
    drawText(ctx, station.name, 0, h * 0.3, w, h * 0.1, { font, size: s * 0.06, weight: '700', color: '#f0f6fc', align: 'center', valign: 'middle', lineHeight: 1.1 });
    drawText(ctx, p.prompt || 'Show your passport to collect a stamp', 0, h * 0.41, w, h * 0.08, { font, size: s * 0.035, weight: '400', color: '#c9d1d9', align: 'center', valign: 'middle', lineHeight: 1.2 });
    if (this.video?.videoWidth && p.useCamera) {
      const vh = h * 0.36, vw = (vh * this.video.videoWidth) / this.video.videoHeight;
      const x = p.showQr ? w / 2 - vw - s * 0.03 : (w - vw) / 2, y = h * 0.52;
      ctx.save();
      roundRect(ctx, x, y, vw, vh, 16);
      ctx.clip();
      ctx.drawImage(this.video, x, y, vw, vh);
      ctx.restore();
      ctx.strokeStyle = accent;
      ctx.lineWidth = 4;
      roundRect(ctx, x, y, vw, vh, 16);
      ctx.stroke();
    }
    if (p.showQr && this.stationUrl.trim()) {
      const m = qrcode(this.stationUrl);
      const size = h * 0.36, cell = size / (m.length + 4);
      const x = p.useCamera && this.video?.videoWidth ? w / 2 + s * 0.03 : (w - size) / 2, y = h * 0.52;
      ctx.fillStyle = '#ffffff';
      roundRect(ctx, x, y, size, size, 12);
      ctx.fill();
      ctx.fillStyle = '#000000';
      m.forEach((row, ry) => row.forEach((on, rx) => on && ctx.fillRect(x + (rx + 2) * cell, y + (ry + 2) * cell, cell + 0.5, cell + 0.5)));
      drawText(ctx, 'Phone passports: scan me', x - size * 0.2, y + size + h * 0.01, size * 1.4, h * 0.06, { font, size: s * 0.022, weight: '400', color: '#8b949e', align: 'center', valign: 'top', lineHeight: 1.2 });
    }
  }

  private drawLeaders(ctx: CanvasRenderingContext2D, w: number, h: number, cfg: PassportConfig, accent: string) {
    const now = performance.now();
    if (now - this.leadersAt > 10_000) {
      this.leadersAt = now;
      void fetch('/api/passport/leaders').then((r) => r.json()).then((j) => (this.leaders = j.leaders ?? [])).catch(() => {});
    }
    const font = 'Noto Sans';
    drawText(ctx, this.layer.props.prompt || `${cfg.name}: top explorers`, 0, h * 0.04, w, h * 0.12, { font, size: Math.min(h * 0.07, w * 0.05), weight: '700', color: '#f0f6fc', align: 'center', valign: 'middle', lineHeight: 1.1 });
    const rows = this.leaders.slice(0, Math.max(1, cfg.leaderboard?.size ?? 10));
    const rh = Math.min(h * 0.08, (h * 0.78) / Math.max(1, rows.length));
    rows.forEach((r, i) => {
      const y = h * 0.18 + i * rh;
      ctx.fillStyle = i % 2 ? '#161b22' : '#0d1117';
      ctx.fillRect(w * 0.1, y, w * 0.8, rh);
      drawText(ctx, `${i + 1}`, w * 0.1, y, w * 0.08, rh, { font, size: rh * 0.5, weight: '700', color: i < 3 ? '#e3b341' : accent, align: 'center', valign: 'middle', lineHeight: 1 });
      drawText(ctx, r.nick, w * 0.2, y, w * 0.45, rh, { font, size: rh * 0.45, weight: '600', color: '#f0f6fc', align: 'left', valign: 'middle', lineHeight: 1 });
      drawText(ctx, `${r.points} pts · ${r.stamps} stamps`, w * 0.6, y, w * 0.28, rh, { font, size: rh * 0.38, weight: '400', color: '#c9d1d9', align: 'right', valign: 'middle', lineHeight: 1 });
    });
    if (!rows.length) drawText(ctx, 'No stamps yet', 0, h * 0.4, w, h * 0.2, { font, size: h * 0.05, weight: '400', color: '#8b949e', align: 'center', valign: 'middle', lineHeight: 1 });
  }

  dispose() {
    if (this.keyHandler) window.removeEventListener('keydown', this.keyHandler);
    if (this.media && this.camDevice !== null) this.media.closeCamera(this.camDevice);
    super.dispose();
  }
}
