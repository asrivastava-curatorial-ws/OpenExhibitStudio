// Camera alignment for flat screens: a camera sees the screen, each projector shows markers at known
// places of its raster, and every projector's warp and part of the picture follow — overlaps then
// blend automatically. Works for any number of projectors on any computers of the installation.

import { useEffect, useRef, useState } from 'preact/hooks';
import type { Installation, Output, Screen, Vec2 } from '../shared/model';
import { alignOutput, applyH, fitHomography, invert3, squareToQuad, type AlignResult, type Mat3 } from '../engine/math';
import { alignmentLayout, detectMarkers } from '../engine/markers';
import { openCamera, closeCamera, listCameras } from '../engine/layers/media';
import { TILE } from '../engine/board';
import { Field, Select, Modal, toast } from './kit';

interface Measured { output: Output; found: number; rms: number; result: AlignResult | null; error?: string; quad?: Vec2[] }

export function CameraAlign(p: {
  inst: Installation;
  screens: Screen[];
  command: (msg: any) => Promise<unknown>;
  onApply: (patches: { id: string; patch: Partial<Output> }[]) => void;
  onClose: () => void;
}) {
  const flatScreens = p.screens.filter((s) => p.inst.outputs.some((o) => o.source.type === 'screen' && o.source.screen === s.id) && !s.wrap);
  const [screenId, setScreenId] = useState(flatScreens[0]?.id ?? '');
  const [cams, setCams] = useState<{ id: string; label: string }[]>([]);
  const [camera, setCamera] = useState('');
  const [corners, setCorners] = useState<Vec2[]>([]);
  const [drag, setDrag] = useState(-1);
  const [step, setStep] = useState<'setup' | 'measuring' | 'results'>('setup');
  const [status, setStatus] = useState('');
  const [measured, setMeasured] = useState<Measured[]>([]);
  const [snapshot, setSnapshot] = useState('');
  const box = useRef<HTMLDivElement>(null);
  const stream = useRef<ReturnType<typeof openCamera> | null>(null);
  const [size, setSize] = useState<[number, number]>([1280, 720]);
  const outputs = p.inst.outputs.filter((o) => o.source.type === 'screen' && o.source.screen === screenId).sort((a, b) => a.id.localeCompare(b.id));

  useEffect(() => { listCameras().then(setCams); }, []);
  useEffect(() => {
    const s = openCamera(camera);
    stream.current = s;
    const v = s.video;
    v.style.cssText = 'width:100%;display:block;border-radius:8px';
    v.play().catch(() => {});
    box.current?.querySelector('.video')?.replaceChildren(v);
    const t = setInterval(() => v.videoWidth && setSize([v.videoWidth, v.videoHeight]), 500);
    return () => { clearInterval(t); closeCamera(camera); };
  }, [camera]);

  const toVideo = (e: { clientX: number; clientY: number }): Vec2 => {
    const r = box.current!.querySelector('.video')!.getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * size[0], ((e.clientY - r.top) / r.height) * size[1]];
  };

  const grab = (): ImageData | null => {
    const v = stream.current?.video;
    if (!v || v.readyState < 2 || !v.videoWidth) return null;
    const c = document.createElement('canvas');
    c.width = v.videoWidth;
    c.height = v.videoHeight;
    const g = c.getContext('2d', { willReadFrequently: true })!;
    g.drawImage(v, 0, 0);
    return g.getImageData(0, 0, c.width, c.height);
  };

  const measure = async () => {
    if (corners.length !== 4) return;
    setStep('measuring');
    const results: Measured[] = [];
    const layout = alignmentLayout();
    try {
      await p.command({ cmd: 'pattern', scope: 'raster', pattern: 'black', target: '*' });
      for (const [k, o] of outputs.entries()) {
        setStatus(`${o.name} (${k + 1} of ${outputs.length})…`);
        await p.command({ cmd: 'pattern', scope: 'raster', pattern: 'markers', target: o.id });
        await new Promise((r) => setTimeout(r, 1600));
        const img = grab();
        await p.command({ cmd: 'pattern', scope: 'raster', pattern: 'black', target: o.id });
        if (!img) { results.push({ output: o, found: 0, rms: 0, result: null, error: 'no camera picture' }); continue; }
        const found = detectMarkers(img).filter((m) => m.id < layout.length);
        let pairs = found.map((m) => ({ r: [layout[m.id].x, layout[m.id].y] as Vec2, c: m.center as Vec2 }));
        if (pairs.length < 6) { results.push({ output: o, found: pairs.length, rms: 0, result: null, error: 'too few markers seen (6 needed)' }); continue; }
        // Fit, then drop the worst pair while it is clearly off (reflections, partial markers).
        let H: Mat3 | null = null, rms = 0;
        for (let iter = 0; iter < 6; iter++) {
          H = fitHomography(pairs.map((x) => x.r), pairs.map((x) => x.c));
          if (!H) break;
          const Hi = invert3(H);
          const errs = pairs.map((x) => { const q = applyH(Hi, x.c[0], x.c[1]); return Math.hypot((q[0] - x.r[0]) * o.resolution[0], (q[1] - x.r[1]) * o.resolution[1]); });
          rms = Math.sqrt(errs.reduce((s, e) => s + e * e, 0) / errs.length);
          const worst = errs.indexOf(Math.max(...errs));
          if (errs[worst] < Math.max(4, rms * 3) || pairs.length <= 6) break;
          pairs = pairs.filter((_, i) => i !== worst);
        }
        if (!H) { results.push({ output: o, found: pairs.length, rms: 0, result: null, error: 'markers do not fit a flat screen' }); continue; }
        const result = alignOutput(o, H, corners as [Vec2, Vec2, Vec2, Vec2], rms);
        const quad = ([[0, 0], [1, 0], [1, 1], [0, 1]] as Vec2[]).map(([x, y]) => applyH(H!, x, y));
        results.push({ output: o, found: pairs.length, rms, result, quad, error: result ? undefined : 'the projector does not reach the screen' });
      }
    } catch (e) {
      toast(`Alignment stopped: ${(e as Error).message}`, 'error');
    }
    await p.command({ cmd: 'pattern', scope: 'raster', pattern: null, target: '*' }).catch(() => {});
    const v = stream.current?.video;
    if (v?.videoWidth) {
      const c = document.createElement('canvas');
      c.width = v.videoWidth;
      c.height = v.videoHeight;
      c.getContext('2d')!.drawImage(v, 0, 0);
      setSnapshot(c.toDataURL('image/jpeg', 0.8));
    }
    setMeasured(results);
    setStep('results');
  };

  const apply = () => {
    const patches = measured.filter((m) => m.result).map((m) => {
      const o = m.output;
      const r = m.result!;
      return {
        id: o.id,
        patch: {
          source: { ...(o.source as any), view: r.view.map((x) => Math.round(x * 1e5) / 1e5) },
          warp: { corners: r.corners.map(([x, y]) => [Math.round(x * 1e5) / 1e5, Math.round(y * 1e5) / 1e5]) as any, grid: { ...o.warp.grid, offsets: o.warp.grid.offsets.map(() => [0, 0] as Vec2) } },
          blend: { ...o.blend, mode: o.blend.mode === 'off' ? 'auto' : o.blend.mode },
        } as Partial<Output>,
      };
    });
    p.onApply(patches);
    toast(`${patches.length} output(s) aligned. Check with the alignment grid; fine-tune with the grid handles if the screen is not perfectly flat.`, 'ok', 7000);
    p.onClose();
  };

  const screenToCam = corners.length === 4 ? squareToQuad(corners as any) : null;
  const svgPts = (pts: Vec2[]) => pts.map(([x, y]) => `${x},${y}`).join(' ');
  const labels = ['top left', 'top right', 'bottom right', 'bottom left'];

  if (step === 'measuring') {
    // Out of the way of the projected markers: a small chip only.
    return <div data-ui class="pill yellow" style={{ position: 'fixed', left: '12px', bottom: '12px', zIndex: 2000, fontSize: '13px', padding: '6px 12px' }}>Camera alignment · {status}</div>;
  }
  return (
    <Modal title="Camera alignment" onClose={p.onClose} wide actions={step === 'setup' ? <>
      <button onClick={p.onClose}>Cancel</button>
      <button class="primary" disabled={corners.length !== 4 || !outputs.length} onClick={measure}>Measure {outputs.length} output(s)</button>
    </> : <>
      <button onClick={() => setStep('setup')}>Measure again</button>
      <button class="primary" disabled={!measured.some((m) => m.result)} onClick={apply}>Apply</button>
    </>}>
      {step === 'setup' && (
        <>
          <p class="muted" style={{ marginTop: 0 }}>For flat screens and walls. Put a camera where it sees the whole screen, lock its focus and exposure, then click the screen’s four corners in the picture — {labels.map((l, i) => <b key={l} style={{ color: corners.length === i ? 'var(--accent)' : undefined }}>{i ? ', ' : ''}{l}</b>)}. Each projector then shows markers for a moment.</p>
          <div class="grid2">
            <Field label="Screen"><Select value={screenId} onChange={setScreenId} options={flatScreens.map((s) => [s.id, `${s.name} (${p.inst.outputs.filter((o) => o.source.type === 'screen' && o.source.screen === s.id).length} outputs)`] as [string, string])} /></Field>
            <Field label="Camera"><Select value={camera} onChange={(v) => { setCamera(v); }} options={[['', 'Default camera'], ...cams.map((c) => [c.label, c.label] as [string, string])]} /></Field>
          </div>
        </>
      )}
      <div ref={box} style={{ position: 'relative', userSelect: 'none' }}>
        <div class="video" ref={(el) => { const v = stream.current?.video; if (el && v && v.parentElement !== el) el.replaceChildren(v); }} style={{ display: step === 'setup' ? 'block' : 'none', minHeight: '200px', background: '#010409', borderRadius: '8px' }} />
        {step === 'results' && snapshot && <img src={snapshot} style={{ width: '100%', display: 'block', borderRadius: '8px' }} />}
        <svg viewBox={`0 0 ${size[0]} ${size[1]}`} preserveAspectRatio="none" style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', cursor: step === 'setup' ? 'crosshair' : 'default' }}
          onPointerDown={(e) => {
            if (step !== 'setup') return;
            const pt = toVideo(e);
            const near = corners.findIndex((c) => Math.hypot(c[0] - pt[0], c[1] - pt[1]) < size[0] * 0.03);
            if (near >= 0) { setDrag(near); (e.currentTarget as Element).setPointerCapture(e.pointerId); }
            else if (corners.length < 4) setCorners([...corners, pt]);
          }}
          onPointerMove={(e) => drag >= 0 && setCorners(corners.map((c, i) => (i === drag ? toVideo(e) : c)))}
          onPointerUp={() => setDrag(-1)}>
          {corners.length > 1 && <polygon points={svgPts(corners)} fill="#58a6ff1a" stroke="#58a6ff" stroke-width={size[0] / 400} />}
          {corners.map(([x, y], i) => (
            <g key={i}>
              <circle cx={x} cy={y} r={size[0] / 90} fill="#0d1117aa" stroke="#58a6ff" stroke-width={size[0] / 500} />
              <text x={x + size[0] / 70} y={y - size[0] / 70} fill="#58a6ff" font-size={size[0] / 45}>{i + 1}</text>
            </g>
          ))}
          {step === 'results' && measured.map((m, i) => m.quad && (
            <polygon key={m.output.id} points={svgPts(m.quad)} fill={`${TILE[i % TILE.length]}22`} stroke={TILE[i % TILE.length]} stroke-width={size[0] / 500} />
          ))}
          {step === 'results' && screenToCam && measured.map((m, i) => m.result && (
            <polygon key={`v${m.output.id}`} points={svgPts(([[0, 0], [1, 0], [1, 1], [0, 1]] as Vec2[]).map(([x, y]) => applyH(screenToCam, m.result!.view[0] + x * m.result!.view[2], m.result!.view[1] + y * m.result!.view[3])))} fill="none" stroke={TILE[i % TILE.length]} stroke-dasharray={`${size[0] / 120} ${size[0] / 200}`} stroke-width={size[0] / 600} />
          ))}
        </svg>
      </div>
      {step === 'setup' && corners.length > 0 && <button class="small" style={{ marginTop: '6px' }} onClick={() => setCorners([])}>Clear corners</button>}
      {step === 'results' && (
        <table class="small" style={{ width: '100%', marginTop: '8px', borderCollapse: 'collapse' }}>
          <thead><tr class="muted" style={{ textAlign: 'left' }}><th>Output</th><th>Markers</th><th>Error</th><th>Part of the screen</th></tr></thead>
          <tbody>
            {measured.map((m, i) => (
              <tr key={m.output.id} style={{ borderTop: '1px solid var(--bg3)' }}>
                <td><span style={{ color: TILE[i % TILE.length] }}>■</span> {m.output.name}</td>
                <td>{m.found}</td>
                <td>{m.result ? `${m.rms.toFixed(1)} px` : '—'}</td>
                <td>{m.result ? `${Math.round(m.result.view[0] * 100)}–${Math.round((m.result.view[0] + m.result.view[2]) * 100)}% × ${Math.round(m.result.view[1] * 100)}–${Math.round((m.result.view[1] + m.result.view[3]) * 100)}%` : <span style={{ color: 'var(--red)' }}>{m.error}</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {step === 'results' && <p class="hint">Solid outlines: where each projector lands. Dashed: the part of the picture it will show (overlaps blend). Errors above a few pixels mean a curved screen, a moved camera or lens distortion: refine with the grid handles.</p>}
    </Modal>
  );
}
