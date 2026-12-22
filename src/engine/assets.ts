// Loading and sharing media between layers: textures, video elements, 3D models, plug-in modules.

import * as THREE from 'three';
import type { Asset, Exhibit } from '../shared/model';
import { assetUrl } from '../shared/api';

export class Assets {
  private textures = new Map<string, Promise<THREE.Texture>>();
  private images = new Map<string, Promise<HTMLImageElement>>();
  constructor(public doc: () => Exhibit | null) {}

  asset(id: string | undefined): Asset | undefined {
    if (!id) return undefined;
    return this.doc()?.assets?.[id];
  }

  url(id: string | undefined): string {
    if (!id) return '';
    if (id.startsWith('/') || id.startsWith('blob:') || id.startsWith('data:') || id.startsWith('http')) return id;
    const a = this.asset(id);
    // Files the viewer cannot play are played from their optimised media.
    if (a?.proxy) return assetUrl({ ...a, path: a.proxy });
    return assetUrl(a);
  }

  /** The original file (not its optimised media). */
  originalUrl(id: string | undefined): string {
    return assetUrl(this.asset(id));
  }

  image(id: string): Promise<HTMLImageElement> {
    const url = this.url(id);
    if (!url) return Promise.reject(new Error('no picture'));
    if (!this.images.has(url)) {
      this.images.set(url, new Promise((resolve, reject) => {
        const img = new Image();
        img.decoding = 'async';
        img.crossOrigin = 'anonymous';
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error(`cannot load ${url}`));
        img.src = url;
      }));
    }
    return this.images.get(url)!;
  }

  texture(id: string): Promise<THREE.Texture> {
    const url = this.url(id);
    if (!this.textures.has(url)) {
      this.textures.set(url, this.image(id).then((img) => {
        const t = new THREE.Texture(img);
        t.flipY = false;
        t.colorSpace = THREE.SRGBColorSpace;
        t.generateMipmaps = true;
        t.minFilter = THREE.LinearMipmapLinearFilter;
        t.anisotropy = 4;
        t.needsUpdate = true;
        return t;
      }));
    }
    return this.textures.get(url)!;
  }

  /** A new video element for a layer (each layer controls its own playback). */
  video(id: string, loop: boolean): HTMLVideoElement {
    const v = document.createElement('video');
    v.src = this.url(id);
    v.crossOrigin = 'anonymous';
    v.loop = loop;
    v.muted = true;
    v.playsInline = true;
    v.preload = 'auto';
    v.setAttribute('playsinline', '');
    return v;
  }

  audio(id: string): HTMLAudioElement {
    const a = new Audio(this.url(id));
    a.preload = 'auto';
    return a;
  }

  private fonts = new Set<string>();
  /** Registers the exhibit's font files (TTF, OTF, WOFF, WOFF2) as families named after the file. */
  registerFonts() {
    for (const a of Object.values(this.doc()?.assets ?? {})) {
      if (a.kind !== 'font' || this.fonts.has(a.id) || typeof FontFace === 'undefined') continue;
      this.fonts.add(a.id);
      const face = new FontFace(fontFamily(a), `url(${assetUrl(a)})`);
      face.load().then((f) => (document.fonts as any).add(f)).catch((e) => console.warn('font', a.name, e));
    }
  }

  clear() {
    for (const p of this.textures.values()) p.then((t) => t.dispose()).catch(() => {});
    this.textures.clear();
    this.images.clear();
  }
}

/** Fits a source of size (sw, sh) into a box (bw, bh): returns the drawn rectangle. */
export function fitRect(fit: string, sw: number, sh: number, bw: number, bh: number): [number, number, number, number] {
  if (!sw || !sh || fit === 'fill') return [0, 0, bw, bh];
  const s = fit === 'cover' ? Math.max(bw / sw, bh / sh) : Math.min(bw / sw, bh / sh);
  const w = sw * s, h = sh * s;
  return [(bw - w) / 2, (bh - h) / 2, w, h];
}

/** UV offset/repeat so a texture of size (sw, sh) is shown with `fit` in a (bw, bh) box. */
export function fitUv(fit: string, sw: number, sh: number, bw: number, bh: number): { repeat: [number, number]; offset: [number, number]; scale: [number, number] } {
  // cover: crop the texture; contain: shrink the quad.
  if (fit === 'cover' && sw && sh) {
    const s = Math.max(bw / sw, bh / sh);
    const rx = bw / (sw * s), ry = bh / (sh * s);
    return { repeat: [rx, ry], offset: [(1 - rx) / 2, (1 - ry) / 2], scale: [1, 1] };
  }
  if (fit === 'contain' && sw && sh) {
    const s = Math.min(bw / sw, bh / sh);
    return { repeat: [1, 1], offset: [0, 0], scale: [(sw * s) / bw, (sh * s) / bh] };
  }
  return { repeat: [1, 1], offset: [0, 0], scale: [1, 1] };
}

/** Family name of a font asset: its file name without the extension. */
export function fontFamily(a: Asset): string {
  return a.name.replace(/\.(ttf|otf|woff2?|ttc)$/i, '').replace(/'/g, '');
}
