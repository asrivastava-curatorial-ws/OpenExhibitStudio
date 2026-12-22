// File → Export Movie / Export Image: animated GIF, WebM or MP4 video (with the timeline's sounds), a PNG
// sequence, a sprite sheet with its data file, or a picture of the frame at the playhead.

import { useEffect, useRef, useState } from 'preact/hooks';
import type { Animation } from '../../shared/model';
import { assetUrl, inApp, saveFile, upload } from '../../shared/api';
import { Check, Field, Modal, Num, Select, errorToast, toast } from '../../ui/kit';
import { doc } from '../state';
import { frameCount } from '../../engine/anim/timeline';
import {
  FrameRenderer, canvasPng, encodeGif, encodeVideo, mixSounds, pngSequence, recordVideo, spriteSheet, videoSupport, type SheetFormat,
} from '../../engine/anim/movie';
import { usedAssets } from './export';
import { frame } from './model';

type Kind = 'gif' | 'webm' | 'mp4' | 'png-seq' | 'sheet' | 'png' | 'jpg';

const KINDS: [Kind, string][] = [
  ['gif', 'Animated GIF (.gif)'],
  ['webm', 'Video (.webm)'],
  ['mp4', 'Video (.mp4)'],
  ['png-seq', 'PNG sequence (.zip)'],
  ['sheet', 'Sprite sheet (.png and data)'],
  ['png', 'PNG image (this frame)'],
  ['jpg', 'JPEG image (this frame)'],
];

/** Pictures the animation uses, loaded before the first frame is drawn. */
async function loadPictures(a: Animation): Promise<Map<string, HTMLImageElement>> {
  const out = new Map<string, HTMLImageElement>();
  const assets = doc.value?.assets ?? {};
  await Promise.all(usedAssets(a).map((id) => new Promise<void>((res) => {
    const as = assets[id];
    if (!as || as.kind !== 'image') return res();
    const img = new Image();
    img.onload = () => {
      out.set(id, img);
      res();
    };
    img.onerror = () => res();
    img.src = assetUrl(as);
  })));
  return out;
}

const safeName = (s: string) => s.replace(/[^\p{L}\p{N} ._-]+/gu, '').trim() || 'animation';

export function ExportMovieDialog(p: { a: Animation; image?: boolean; onClose: () => void }) {
  const a = p.a;
  const total = Math.max(1, frameCount(a.timeline));
  const [kind, setKind] = useState<Kind>(p.image ? 'png' : 'gif');
  const [all, setAll] = useState(true);
  const [from, setFrom] = useState(1);
  const [to, setTo] = useState(total);
  const [scale, setScale] = useState(100);
  const [scripts, setScripts] = useState(false);
  const [transparent, setTransparent] = useState(false);
  const [colors, setColors] = useState(256);
  const [dither, setDither] = useState(true);
  const [loop, setLoop] = useState(true);
  const [gifFps, setGifFps] = useState(Math.min(a.fps || 24, 25));
  const [mbps, setMbps] = useState(8);
  const [sound, setSound] = useState(true);
  const [sheet, setSheet] = useState<{ format: SheetFormat; padding: number; trim: boolean; stack: boolean; maxWidth: number }>({ format: 'json-hash', padding: 2, trim: true, stack: true, maxWidth: 4096 });
  const [support, setSupport] = useState<{ webm: string | null; mp4: string | null; recorder: boolean } | null>(null);
  const [busy, setBusy] = useState<number | null>(null);
  const cancelled = useRef(false);

  const w = Math.max(1, Math.round((a.width * scale) / 100)), h = Math.max(1, Math.round((a.height * scale) / 100));
  useEffect(() => {
    videoSupport(w, h).then(setSupport).catch(() => setSupport({ webm: null, mp4: null, recorder: typeof MediaRecorder !== 'undefined' }));
  }, [w, h]);
  const hasSounds = a.timeline.layers.some((l) => l.keyframes.some((k) => !!k.sound));
  const single = kind === 'png' || kind === 'jpg';
  const range = single ? { from: frame.value, to: frame.value + 1 } : all ? { from: 0, to: total } : { from: Math.max(0, Math.min(from, to) - 1), to: Math.min(total, Math.max(from, to)) };
  const videoNote = kind === 'webm' && support && !support.webm ? (support.recorder ? 'Recorded in real time (this computer has no frame-by-frame video encoder); the sound track is left out.' : 'This computer cannot make videos here.') : kind === 'mp4' && support && !support.mp4 ? 'This computer has no MP4 (H.264) encoder here: choose WebM.' : '';
  const canGo = !(kind === 'mp4' && support && !support.mp4) && !(kind === 'webm' && support && !support.webm && !support.recorder);

  const go = async () => {
    setBusy(0);
    cancelled.current = false;
    const pics = await loadPictures(a);
    const r = new FrameRenderer(a, { from: range.from, to: range.to, scale: scale / 100, transparent: transparent && (kind === 'gif' || kind === 'png' || kind === 'png-seq' || kind === 'sheet'), scripts, image: (id) => pics.get(id) ?? null });
    const progress = (f: number) => {
      if (cancelled.current) throw new Error('cancelled');
      setBusy(f);
    };
    const name = safeName(a.name);
    try {
      let saved: string | null = null;
      switch (kind) {
        case 'gif':
          saved = await saveFile(`${name}.gif`, await encodeGif(r, { colors, dither, loop, fps: gifFps }, progress), [{ name: 'GIF', ext: ['gif'] }], 'Export animated GIF');
          break;
        case 'webm':
        case 'mp4': {
          const codec = kind === 'webm' ? support?.webm : support?.mp4;
          let blob: Blob;
          if (codec) {
            const fetchSound = async (id: string) => {
              const as = doc.value?.assets[id];
              if (!as) return null;
              const res = await fetch(assetUrl(as));
              return res.ok ? res.arrayBuffer() : null;
            };
            const mix = sound && hasSounds ? await mixSounds(a, range.from, range.to, fetchSound) : null;
            blob = await encodeVideo(r, kind, codec, mbps, mix, progress);
          } else blob = await recordVideo(r, mbps, progress);
          const ext = blob.type.includes('mp4') ? 'mp4' : 'webm';
          saved = await saveFile(`${name}.${ext}`, blob, [{ name: 'Video', ext: [ext] }], 'Export video');
          break;
        }
        case 'png-seq':
          saved = await saveFile(`${name}-frames.zip`, await pngSequence(r, name, progress), [{ name: 'ZIP', ext: ['zip'] }], 'Export PNG sequence');
          break;
        case 'sheet': {
          const s = await spriteSheet(r, name, sheet, progress);
          saved = await saveFile(`${name}.png`, s.png, [{ name: 'PNG', ext: ['png'] }], 'Export sprite sheet');
          if (saved) {
            const data = new Blob([s.data], { type: s.ext === 'xml' ? 'application/xml' : 'application/json' });
            if (inApp()) await upload(`/api/save-file?path=${encodeURIComponent(saved.replace(/\.png$/i, '') + '.' + s.ext)}`, data, data.type);
            else await saveFile(`${name}.${s.ext}`, data);
            toast(`Sprite sheet ${s.width} × ${s.height} with ${s.frames} frames, and its ${s.ext.toUpperCase()} data next to it`, 'ok');
          }
          break;
        }
        case 'png':
        case 'jpg': {
          const c = r.next();
          let blob: Blob;
          if (kind === 'png') blob = await canvasPng(c);
          else {
            // JPEG has no transparency: on the stage colour.
            const flat = document.createElement('canvas');
            flat.width = c.width;
            flat.height = c.height;
            const g = flat.getContext('2d')!;
            g.fillStyle = a.background || '#ffffff';
            g.fillRect(0, 0, c.width, c.height);
            g.drawImage(c, 0, 0);
            blob = await new Promise<Blob>((res, rej) => flat.toBlob((b) => (b ? res(b) : rej(new Error('Could not make the picture'))), 'image/jpeg', 0.92));
          }
          saved = await saveFile(`${name}-frame${frame.value + 1}.${kind}`, blob, [{ name: kind.toUpperCase(), ext: [kind] }], 'Export image');
          break;
        }
      }
      if (saved && kind !== 'sheet') toast(`Exported ${saved.split(/[\\/]/).pop()}`, 'ok');
      if (saved) p.onClose();
    } catch (e) {
      if ((e as Error)?.message !== 'cancelled') errorToast(e);
    } finally {
      r.dispose();
      setBusy(null);
    }
  };

  return (
    <Modal title={p.image ? 'Export image' : 'Export movie'} onClose={() => (busy === null ? p.onClose() : (cancelled.current = true))} actions={
      <>
        {busy !== null && <progress class="grow" value={busy} max={1} />}
        <button onClick={() => (busy === null ? p.onClose() : (cancelled.current = true))}>Cancel</button>
        <button class="primary" disabled={busy !== null || !canGo} onClick={() => void go()}>Export…</button>
      </>
    }>
      <Field label="Format"><Select value={kind} onChange={setKind} options={p.image ? KINDS.filter(([k]) => k === 'png' || k === 'jpg') : KINDS} /></Field>
      {!single && (
        <div class="grid2">
          <Check value={all} onChange={setAll} label={`All frames (1–${total})`} />
          {!all && (
            <div class="row" style={{ gap: '6px' }}>
              <span class="small muted">From</span><Num value={from} min={1} max={total} step={1} onChange={(v) => setFrom(Math.round(v))} width={70} />
              <span class="small muted">to</span><Num value={to} min={1} max={total} step={1} onChange={(v) => setTo(Math.round(v))} width={70} />
            </div>
          )}
        </div>
      )}
      <div class="grid2">
        <Field label={`Size ${scale}%`} hint={`${w} × ${h} pixels`}><input type="range" min={10} max={400} step={5} value={scale} onInput={(e) => setScale(Number(e.currentTarget.value))} /></Field>
        <Field label="Pixels"><span class="small">{w} × {h}{single ? ` · frame ${frame.value + 1}` : ` · ${range.to - range.from} frames at ${a.fps} fps`}</span></Field>
      </div>
      {!single && <Check value={scripts} onChange={setScripts} label="Run scripts (the movie as it plays: stop() and gotoAndPlay() count)" />}
      {(kind === 'gif' || kind === 'png' || kind === 'png-seq' || kind === 'sheet') && <Check value={transparent} onChange={setTransparent} label="Transparent background (no stage colour)" />}
      {kind === 'gif' && (
        <div class="grid2">
          <Field label="Colours"><Num value={colors} min={2} max={256} step={1} onChange={(v) => setColors(Math.round(v))} /></Field>
          <Field label="Frames per second" hint="Lower makes a smaller file (frames are dropped evenly)"><Num value={gifFps} min={1} max={a.fps || 24} step={1} onChange={(v) => setGifFps(Math.round(v))} /></Field>
          <Check value={dither} onChange={setDither} label="Dither (smoother gradients)" />
          <Check value={loop} onChange={setLoop} label="Loop forever" />
        </div>
      )}
      {(kind === 'webm' || kind === 'mp4') && (
        <div class="grid2">
          <Field label="Quality (Mbit/s)"><Num value={mbps} min={1} max={80} step={1} onChange={setMbps} /></Field>
          {hasSounds && <Check value={sound} onChange={setSound} label="With the timeline's sounds" />}
        </div>
      )}
      {kind === 'sheet' && (
        <div class="grid2">
          <Field label="Data format">
            <Select value={sheet.format} onChange={(v) => setSheet({ ...sheet, format: v })} options={[['json-hash', 'JSON (hash)'], ['json-array', 'JSON (array)'], ['starling', 'Starling / Sparrow XML'], ['easeljs', 'EaselJS / CreateJS']]} />
          </Field>
          <Field label="Padding (px)"><Num value={sheet.padding} min={0} max={32} step={1} onChange={(v) => setSheet({ ...sheet, padding: Math.round(v) })} /></Field>
          <Field label="Widest sheet (px)"><Num value={sheet.maxWidth} min={64} max={16384} step={64} onChange={(v) => setSheet({ ...sheet, maxWidth: Math.round(v) })} /></Field>
          <div>
            <Check value={sheet.trim} onChange={(v) => setSheet({ ...sheet, trim: v })} label="Trim empty edges" />
            <Check value={sheet.stack} onChange={(v) => setSheet({ ...sheet, stack: v })} label="Stack identical frames" />
          </div>
        </div>
      )}
      {videoNote && <p class="small muted">{videoNote}</p>}
    </Modal>
  );
}
