// The sandboxed frame a simulation pack runs in. It locks itself down first (no network: only this runtime's
// own scripts and fonts, and blob: and data: URLs it makes), then waits for the exhibit page to hand it the
// pack's files over a message port, builds the pack's modules and calls its main(sim).

import './frame.css';
import { Modules, normPath } from './modules';
import { SimApp, type Manifest, type Settings, type Options } from './sim';

const origin = location.origin;
const dev = import.meta.env.DEV ? ` ${origin}/src/ ${origin}/@vite/ ${origin}/@fs/ ${origin}/node_modules/ ${origin}/@id/` : '';
const csp = document.createElement('meta');
csp.httpEquiv = 'Content-Security-Policy';
csp.content = [
  "default-src 'none'",
  `script-src ${origin}/app/ blob:${dev}`,
  `style-src ${origin}/app/ 'unsafe-inline'${dev}`,
  'img-src blob: data:',
  'media-src blob: data:',
  `font-src ${origin}/fonts/ ${origin}/app/ data:`,
  `connect-src blob: data:${import.meta.env.DEV ? ' ws: ' + origin : ''}`,
  'worker-src blob:',
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');
document.head.prepend(csp);

let port: MessagePort | null = null;
let app: SimApp | null = null;
let lastTouch = 0;
const post = (m: any) => port?.postMessage(m);

addEventListener('message', (e) => {
  if (e.source !== parent || e.data?.simrt !== 1 || e.data.type !== 'port' || port || !e.ports[0]) return;
  port = e.ports[0];
  port.onmessage = (m) => void onHost(m.data);
  post({ type: 'ready' });
});

// Visitors at work here keep the exhibit's screen from going idle.
const touched = () => {
  const now = performance.now();
  if (now - lastTouch > 1000) {
    lastTouch = now;
    post({ type: 'touch' });
  }
};
addEventListener('pointerdown', touched, true);
addEventListener('keydown', touched, true);
addEventListener('wheel', touched, { capture: true, passive: true });
addEventListener('error', (e) => app?.fail(e.error ?? e.message));
addEventListener('unhandledrejection', (e) => app?.fail(e.reason));

/** The runtime's own modules a pack may import. */
async function builtin(spec: string): Promise<Record<string, unknown> | null> {
  const s = spec.replace(/^three\/examples\/jsm\//, 'three/addons/');
  switch (s) {
    case 'simulatorium/index.js': return import('./lib/index');
    case 'simulatorium/schematic.js': return import('./lib/schematic');
    case 'simulatorium/steam.js': return import('./lib/steam');
    case 'simulatorium/atmosphere.js': return import('./lib/atmosphere');
    case 'simulatorium/shell.js': return import('./lib/shell');
    case 'simulatorium/yaml.js': return import('./lib/yaml');
    case 'three': return import('three');
    case 'three/addons/controls/OrbitControls.js': return import('three/addons/controls/OrbitControls.js');
    case 'three/addons/loaders/GLTFLoader.js': return import('three/addons/loaders/GLTFLoader.js');
    case 'three/addons/utils/BufferGeometryUtils.js': return import('three/addons/utils/BufferGeometryUtils.js');
    case 'three/addons/utils/SkeletonUtils.js': return import('three/addons/utils/SkeletonUtils.js');
    case 'three/addons/libs/meshopt_decoder.module.js': return import('three/addons/libs/meshopt_decoder.module.js');
    case 'astronomy-engine': return import('astronomy-engine');
  }
  return null;
}

interface Load {
  type: 'load';
  manifest: Manifest;
  files: Record<string, ArrayBuffer>;
  scene: string | null;
  settings: Settings;
  options: Options;
  store: Record<string, unknown>;
  vars: Record<string, unknown>;
  attract: boolean;
}

async function onHost(m: any) {
  switch (m?.type) {
    case 'load':
      await load(m as Load);
      break;
    case 'pause':
      app?.setPaused(true);
      break;
    case 'resume':
      app?.setPaused(false);
      break;
    case 'vars':
      app?.setVars(m.vars ?? {});
      break;
    case 'attract':
      app?.attract(!!m.on);
      break;
    case 'command':
      if (m.cmd === 'experiment') app?.guideRef?.start(String(m.arg ?? ''));
      else if (m.cmd === 'stop-experiment') app?.guideRef?.stop();
      else if (m.cmd === 'panel') app?.kit.showPanel(m.arg !== 'hide');
      break;
  }
}

async function load(m: Load) {
  const files = new Map<string, Uint8Array>();
  for (const [p, buf] of Object.entries(m.files ?? {})) files.set(normPath(p), new Uint8Array(buf));
  const manifest = m.manifest;
  const modules = new Modules({ files, uses: manifest.uses ?? [], builtin });
  const root = document.getElementById('app')!;
  app = new SimApp(root, manifest, files, modules, m.scene ?? null, m.settings, m.options, m.store ?? {}, { post });
  app.setVars(m.vars ?? {});
  if (m.attract) app.attract(true);
  try {
    const entry = normPath(manifest.entry || 'main.js');
    const url = await modules.module(entry);
    // The pack's other scripts are made ready too, so that sim.asset('worker.js') can be a module.
    for (const p of files.keys()) if (/\.m?js$/i.test(p) && p !== entry) await modules.module(p).catch(() => undefined);
    const mod = await import(/* @vite-ignore */ url);
    if (typeof mod.default !== 'function') throw new Error(`${entry} has no default export: write "export default function main(sim) { … }"`);
    await mod.default(app.api(builtin));
    post({ type: 'started' });
  } catch (e) {
    app.fail(e);
  }
}
