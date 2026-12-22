// The exhibit's imported shaders: ISF files (.fs with their .vs) and Shadertoy shaders (pasted
// code or the JSON of shadertoy.com's API with all passes). Each becomes a mixer effect or source
// and a node operator. The editor shows a live preview and the compiler's messages.

import { useEffect, useRef, useState } from 'preact/hooks';
import * as THREE from 'three';
import { newId, type LiveShader } from '../../shared/model';
import { Modal, Select, Text, confirmBox, errorToast, toast } from '../../ui/kit';
import { compileShader, fromShadertoyJson, shaderProblems, shaderRuntimeErrors, ShaderRunner, shaderPicture, type ShaderProgram } from '../../engine/live/shaders';
import { GENERATOR, GeneratorView } from '../../engine/live/generators';
import { makeTarget, show } from '../../engine/live/gl';
import { assetUrl } from '../../shared/api';
import { doc, update, assetsOf } from '../state';

// ---------------------------------------------------------------- templates

const ISF_EFFECT = `/*{
  "DESCRIPTION": "Shifts colours in waves",
  "CREDIT": "",
  "CATEGORIES": ["Colour"],
  "INPUTS": [
    { "NAME": "inputImage", "TYPE": "image" },
    { "NAME": "amount", "TYPE": "float", "DEFAULT": 0.5, "MIN": 0.0, "MAX": 1.0 },
    { "NAME": "speed", "TYPE": "float", "DEFAULT": 1.0, "MIN": 0.0, "MAX": 5.0 }
  ]
}*/

void main() {
  vec2 uv = isf_FragNormCoord;
  vec4 c = IMG_NORM_PIXEL(inputImage, uv);
  float w = sin(uv.y * 12.0 + TIME * speed) * 0.5 + 0.5;
  gl_FragColor = vec4(mix(c.rgb, c.gbr, amount * w), c.a);
}
`;

const ISF_SOURCE = `/*{
  "DESCRIPTION": "Moving rings",
  "INPUTS": [
    { "NAME": "rings", "TYPE": "float", "DEFAULT": 12.0, "MIN": 1.0, "MAX": 60.0 },
    { "NAME": "tint", "TYPE": "color", "DEFAULT": [0.35, 0.65, 1.0, 1.0] },
    { "NAME": "center", "TYPE": "point2D", "DEFAULT": [0.5, 0.5] }
  ]
}*/

void main() {
  vec2 p = (isf_FragNormCoord - center) * vec2(RENDERSIZE.x / RENDERSIZE.y, 1.0);
  float v = 0.5 + 0.5 * sin(length(p) * rings * 6.2832 - TIME * 2.0);
  gl_FragColor = vec4(tint.rgb * v, 1.0);
}
`;

const TOY = `// Shadertoy: mainImage, iTime, iResolution, iMouse, iChannel0…3.
// Uniforms you declare become parameters:  uniform float speed; // Speed [0, 4, 1]
uniform float speed; // Speed [0, 4, 1]

void mainImage(out vec4 fragColor, in vec2 fragCoord) {
  vec2 uv = fragCoord / iResolution.xy;
  vec3 col = 0.5 + 0.5 * cos(iTime * speed + uv.xyx + vec3(0, 2, 4));
  fragColor = vec4(col, 1.0);
}
`;

// ---------------------------------------------------------------- importing

/** Shader files (ISF .fs with an optional .vs, Shadertoy code, Shadertoy JSON) → shaders. */
export async function shadersFromFiles(files: File[]): Promise<{ added: LiveShader[]; skipped: string[] }> {
  const texts = new Map<string, string>();
  for (const f of files) texts.set(f.name, await f.text());
  const added: LiveShader[] = [];
  const skipped: string[] = [];
  for (const [name, text] of texts) {
    const base = name.replace(/\.[^.]+$/, '');
    const ext = (/\.([^.]+)$/.exec(name)?.[1] ?? '').toLowerCase();
    try {
      if (ext === 'vs' || ext === 'vert') {
        if (![...texts.keys()].some((n) => n !== name && n.startsWith(base + '.'))) skipped.push(`${name}: a vertex shader without its .fs`);
        continue;
      }
      if (ext === 'json') {
        added.push(...fromShadertoyJson(text));
        continue;
      }
      if (/^\s*\/\*\s*\{/.test(text)) {
        const vs = texts.get(`${base}.vs`) ?? texts.get(`${base}.vert`) ?? '';
        const s: LiveShader = { id: newId('SH'), name: base, format: 'isf', role: 'effect', code: text, vertex: vs || undefined, source: name };
        s.role = compileShader(s).role;
        added.push(s);
      } else if (/\bmainImage\s*\(/.test(text)) {
        added.push({ id: newId('SH'), name: base, format: 'shadertoy', role: /iChannel0/.test(text) ? 'effect' : 'source', code: text, channels: /iChannel0/.test(text) ? ['input'] : [], source: name });
      } else skipped.push(`${name}: neither an ISF file nor Shadertoy code`);
    } catch (e: any) {
      skipped.push(`${name}: ${e?.message ?? e}`);
    }
  }
  return { added, skipped };
}

function pickFiles(accept: string): Promise<File[]> {
  return new Promise((resolve) => {
    const i = document.createElement('input');
    i.type = 'file';
    i.multiple = true;
    i.accept = accept;
    i.onchange = () => resolve([...(i.files ?? [])]);
    i.click();
  });
}

export async function importShaderFiles() {
  const files = await pickFiles('.fs,.vs,.frag,.vert,.glsl,.txt,.json');
  if (!files.length) return;
  const { added, skipped } = await shadersFromFiles(files);
  if (added.length) update((d) => void (d.shaders = [...(d.shaders ?? []), ...added]));
  if (added.length) toast(`Added ${added.length} shader${added.length > 1 ? 's' : ''}: ${added.map((s) => s.name).join(', ')}`, 'ok');
  if (skipped.length) toast(`Not added — ${skipped.join('; ')}`, 'warn', 8000);
}

// ---------------------------------------------------------------- library

export function ShaderLibrary(p: { onClose: () => void }) {
  const [editing, setEditing] = useState<LiveShader | null>(null);
  const [pasting, setPasting] = useState(false);
  const list = doc.value?.shaders ?? [];
  const add = (s: LiveShader) => {
    update((d) => void (d.shaders = [...(d.shaders ?? []), s]));
    setEditing(s);
  };
  return (
    <Modal title="Shaders" wide onClose={p.onClose} actions={<button onClick={p.onClose}>Close</button>}>
      <p class="small muted" style={{ marginTop: 0 }}>
        ISF files and Shadertoy shaders become mixer effects (they work on a picture) or sources (they make one), and node operators (Effect and Mixer source TOPs).
      </p>
      <div class="row" style={{ gap: '6px', flexWrap: 'wrap', marginBottom: '10px' }}>
        <button class="primary" onClick={() => importShaderFiles().catch(errorToast)}>Import files…</button>
        <button onClick={() => setPasting(true)}>Paste Shadertoy…</button>
        <button onClick={() => add({ id: newId('SH'), name: 'New effect', format: 'isf', role: 'effect', code: ISF_EFFECT })}>New ISF effect</button>
        <button onClick={() => add({ id: newId('SH'), name: 'New source', format: 'isf', role: 'source', code: ISF_SOURCE })}>New ISF source</button>
        <button onClick={() => add({ id: newId('SH'), name: 'New Shadertoy', format: 'shadertoy', role: 'source', code: TOY, channels: [] })}>New Shadertoy</button>
      </div>
      <div class="shader-list">
        {list.map((s) => (
          <div key={s.id} class="shader-row">
            <span class="ico">{s.role === 'effect' ? '✦' : '✺'}</span>
            <span class="grow"><b>{s.name}</b> <span class="small muted">{s.format === 'isf' ? 'ISF' : 'Shadertoy'} · {s.role === 'effect' ? 'effect' : 'source'}{s.source ? ` · ${s.source}` : ''}</span>
              {(shaderProblems.get(s.id) || shaderRuntimeErrors.get(s.id)) && <div class="small shader-row-error">{shaderProblems.get(s.id) || shaderRuntimeErrors.get(s.id)}</div>}
            </span>
            <button class="small" onClick={() => setEditing(s)}>Edit</button>
            <button class="small" title="Duplicate" onClick={() => update((d) => void d.shaders!.push({ ...structuredClone(s), id: newId('SH'), name: `${s.name} copy` }))}>⧉</button>
            <button class="small danger" title="Delete" onClick={async () => {
              if (await confirmBox(`Delete ${s.name}?`, 'Clips and effects that use it stop showing it.', 'Delete', true)) update((d) => void (d.shaders = d.shaders!.filter((x) => x.id !== s.id)));
            }}>✕</button>
          </div>
        ))}
        {!list.length && <div class="small muted">No shaders yet. Import .fs files from an ISF collection, or paste a Shadertoy shader.</div>}
      </div>
      {editing && <ShaderEditor shader={(doc.value?.shaders ?? []).find((x) => x.id === editing.id) ?? editing} onClose={() => setEditing(null)} />}
      {pasting && <PasteToy onClose={() => setPasting(false)} onAdd={(l) => { update((d) => void (d.shaders = [...(d.shaders ?? []), ...l])); setPasting(false); if (l.length === 1) setEditing(l[0]); }} />}
    </Modal>
  );
}

function PasteToy(p: { onClose: () => void; onAdd: (l: LiveShader[]) => void }) {
  const [text, setText] = useState('');
  const [name, setName] = useState('Shadertoy shader');
  const go = () => {
    try {
      const t = text.trim();
      if (t.startsWith('{') || t.startsWith('[')) {
        const l = fromShadertoyJson(t);
        if (!l.length) throw new Error('No shader with an Image pass in this JSON.');
        p.onAdd(l);
      } else {
        if (!/\bmainImage\s*\(/.test(t)) throw new Error('Shadertoy code has a mainImage(out vec4, in vec2) function.');
        p.onAdd([{ id: newId('SH'), name, format: 'shadertoy', role: /iChannel0/.test(t) ? 'effect' : 'source', code: t, channels: /iChannel0/.test(t) ? ['input'] : [] }]);
      }
    } catch (e) {
      errorToast(e);
    }
  };
  return (
    <Modal title="Paste a Shadertoy shader" onClose={p.onClose} actions={<><button onClick={p.onClose}>Cancel</button><button class="primary" onClick={go}>Add</button></>}>
      <label class="field"><span>Name</span><Text value={name} onChange={setName} /></label>
      <label class="field"><span>Image pass code, or the shader's JSON from the Shadertoy API (all passes)</span>
        <textarea class="code" rows={14} value={text} onInput={(e) => setText(e.currentTarget.value)} spellcheck={false} />
      </label>
    </Modal>
  );
}

// ---------------------------------------------------------------- editor

const CHANNELS: [string, string][] = [['', 'Nothing'], ['input', 'The picture (effects)'], ['self', 'This pass, last frame'], ['A', 'Buffer A'], ['B', 'Buffer B'], ['C', 'Buffer C'], ['D', 'Buffer D'], ['noise', 'Noise texture'], ['audio', 'Sound (spectrum and wave)']];

export function ShaderEditor(p: { shader: LiveShader; onClose: () => void }) {
  const [s, setS] = useState<LiveShader>(structuredClone(p.shader));
  const [tab, setTab] = useState<string>('image');
  const [error, setError] = useState('');
  const set = (patch: Partial<LiveShader>) => setS((x) => ({ ...x, ...patch }));
  const save = () => {
    update((d) => {
      const i = d.shaders!.findIndex((x) => x.id === s.id);
      if (i >= 0) d.shaders![i] = s;
      else d.shaders!.push(s);
    });
    p.onClose();
  };
  const pictures = assetsOf('image');
  const channelOptions: [string, string][] = [...CHANNELS, ...pictures.map((a) => [`asset:${a.id}`, `Picture: ${a.name}`] as [string, string])];
  const tabs: [string, string][] = s.format === 'isf' ? [['image', 'Fragment (.fs)'], ['vertex', 'Vertex (.vs)']] : [['image', 'Image'], ['common', 'Common'], ...(s.buffers ?? []).map((b) => [`buf${b.name}`, `Buffer ${b.name}`] as [string, string])];
  const buf = (s.buffers ?? []).find((b) => `buf${b.name}` === tab);
  const code = tab === 'image' ? s.code : tab === 'vertex' ? s.vertex ?? '' : tab === 'common' ? s.common ?? '' : buf?.code ?? '';
  const setCode = (v: string) => {
    if (tab === 'image') set({ code: v });
    else if (tab === 'vertex') set({ vertex: v || undefined });
    else if (tab === 'common') set({ common: v });
    else if (buf) set({ buffers: s.buffers!.map((b) => (b === buf ? { ...b, code: v } : b)) });
  };
  const channels = tab === 'image' ? s.channels ?? [] : buf?.channels ?? [];
  const setChannel = (i: number, v: string) => {
    const next = [0, 1, 2, 3].map((k) => (k === i ? v : channels[k] ?? ''));
    if (tab === 'image') set({ channels: next });
    else if (buf) set({ buffers: s.buffers!.map((b) => (b === buf ? { ...b, channels: next } : b)) });
  };
  const free = (['A', 'B', 'C', 'D'] as const).filter((n) => !(s.buffers ?? []).some((b) => b.name === n));
  return (
    <Modal title={`Shader: ${s.name}`} wide onClose={p.onClose} actions={<><button onClick={p.onClose}>Cancel</button><button class="primary" onClick={save}>Save</button></>}>
      <div class="shader-editor">
        <div class="shader-code">
          <div class="grid2">
            <label class="field"><span>Name</span><Text value={s.name} onChange={(name) => set({ name })} /></label>
            <label class="field"><span>Kind</span><Select value={s.role} onChange={(role) => set({ role })} options={[['effect', 'Effect (works on a picture)'], ['source', 'Source (makes a picture)']]} /></label>
          </div>
          <div class="row" style={{ gap: '4px', flexWrap: 'wrap', margin: '4px 0' }}>
            {tabs.map(([k, l]) => <button key={k} class={`small${tab === k ? ' active blue' : ''}`} onClick={() => setTab(k)}>{l}</button>)}
            {s.format === 'shadertoy' && free.length > 0 && (
              <button class="small" title="Add a buffer pass" onClick={() => { const n = free[0]; set({ buffers: [...(s.buffers ?? []), { name: n, code: TOY.replace('uniform float speed; // Speed [0, 4, 1]\n', '').replace('iTime * speed', 'iTime'), channels: ['self'] }] }); setTab(`buf${n}`); }}>+ Buffer</button>
            )}
            {buf && <button class="small danger" onClick={() => { set({ buffers: s.buffers!.filter((b) => b !== buf) }); setTab('image'); }}>Remove buffer</button>}
          </div>
          <textarea class="code" spellcheck={false} value={code} onInput={(e) => setCode(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === 'Tab') {
                e.preventDefault();
                const t = e.currentTarget;
                const a = t.selectionStart, b = t.selectionEnd;
                t.setRangeText('  ', a, b, 'end');
                setCode(t.value);
              }
            }} />
          {s.format === 'shadertoy' && tab !== 'common' && (
            <div class="grid2" style={{ marginTop: '6px' }}>
              {[0, 1, 2, 3].map((i) => (
                <label key={i} class="field"><span>iChannel{i}</span><Select value={channels[i] ?? ''} onChange={(v) => setChannel(i, v)} options={channelOptions} /></label>
              ))}
            </div>
          )}
          {s.source && <div class="small muted">From {s.source}</div>}
        </div>
        <div class="shader-side">
          <ShaderPreview shader={s} onError={setError} />
          {error ? <pre class="shader-error">{error}</pre> : <div class="small" style={{ color: 'var(--green)' }}>Compiles and runs.</div>}
          <ShaderHelp format={s.format} />
        </div>
      </div>
    </Modal>
  );
}

function ShaderHelp(p: { format: LiveShader['format'] }) {
  return p.format === 'isf' ? (
    <div class="small muted shader-help">
      ISF: inputs in the JSON header become parameters (float, long, bool, event, color, point2D, image, audio, audioFFT). Use IMG_NORM_PIXEL, IMG_PIXEL, IMG_THIS_PIXEL, IMG_SIZE,
      isf_FragNormCoord, RENDERSIZE, TIME, TIMEDELTA, FRAMEINDEX, DATE, PASSINDEX. PASSES with TARGET, PERSISTENT, WIDTH and HEIGHT run in order. Effects read an image input called inputImage.
    </div>
  ) : (
    <div class="small muted shader-help">
      Shadertoy: mainImage(out vec4 fragColor, in vec2 fragCoord) with iTime, iTimeDelta, iFrame, iResolution, iMouse, iDate, iChannel0…3 and iChannelResolution. Buffers A–D keep their picture between frames.
      Declared uniforms become parameters: <code>uniform float speed; // Speed [0, 4, 1]</code> (min, max, default).
    </div>
  );
}

/** Live preview of a shader being edited (its own small renderer; effects get a test picture). */
function ShaderPreview(p: { shader: LiveShader; onError: (e: string) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const shaderRef = useRef(p.shader);
  shaderRef.current = p.shader;
  useEffect(() => {
    const c = canvas.current!;
    const r = new THREE.WebGLRenderer({ canvas: c, antialias: false, alpha: false, preserveDrawingBuffer: true });
    r.autoClear = false;
    r.outputColorSpace = THREE.SRGBColorSpace;
    const card = GENERATOR.testcard ?? GENERATOR.gradient;
    const cardView = card ? new GeneratorView(card) : null;
    const input = makeTarget(640, 360);
    let runner: ShaderRunner | null = null;
    let sig = '';
    let prog: ShaderProgram | null = null;
    let raf = 0;
    let lastErr = '';
    const t0 = performance.now();
    const report = (e: string) => {
      if (e !== lastErr) {
        lastErr = e;
        p.onError(e);
      }
    };
    const frame = () => {
      raf = requestAnimationFrame(frame);
      const s = shaderRef.current;
      const nextSig = JSON.stringify([s.format, s.role, s.code, s.vertex, s.common, s.buffers, s.channels]);
      if (nextSig !== sig) {
        sig = nextSig;
        runner?.dispose();
        runner = null;
        try {
          prog = compileShader(s);
          prog.role = s.role;
          runner = new ShaderRunner(prog);
          report('');
        } catch (e: any) {
          report(String(e?.message ?? e));
          return;
        }
      }
      if (!runner || !prog) return;
      const time = (performance.now() - t0) / 1000;
      const w = 640, h = 360;
      if (prog.role === 'effect' && cardView) cardView.render(r, input, {}, time, 0, null);
      const params: Record<string, any> = {};
      for (const x of prog.params) params[x.key] = x.default;
      const tex = runner.render({ r, input: prog.role === 'effect' ? input.texture : null, w, h, params, time, image: (a) => shaderPicture(assetUrl(doc.value?.assets[a])) });
      r.setRenderTarget(null);
      r.setViewport(0, 0, c.width, c.height);
      r.setClearColor(0x0d1117, 1);
      r.clear();
      show(r, tex, 0, 0, c.width, c.height, c.height, { aspect: w / h });
      report(runner.error);
    };
    frame();
    return () => {
      cancelAnimationFrame(raf);
      runner?.dispose();
      cardView?.dispose();
      input.dispose();
      r.dispose();
    };
  }, []);
  return <canvas ref={canvas} width={480} height={270} class="shader-preview" />;
}
