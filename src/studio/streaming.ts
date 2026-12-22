// Studio sends the exhibit's video streams and answers WebRTC when no Runner window of this
// computer does (the core picks one page). Its own renderer starts only when a stream is on.

import { effect } from '@preact/signals';
import { Engine } from '../engine/engine';
import { StreamHost } from '../engine/live/streamhost';
import { doc, live, siteProfile } from './state';

let engine: Engine | null = null;
let host: StreamHost | null = null;

function makeEngine(): Engine {
  if (engine) return engine;
  const c = document.createElement('canvas');
  c.style.cssText = 'position:fixed;left:0;top:0;width:2px;height:2px;opacity:0;pointer-events:none;z-index:-1';
  document.body.appendChild(c);
  engine = new Engine(c, null, { editing: false, params: () => live.params });
  engine.setExhibit(doc.value, siteProfile.value);
  engine.start();
  return engine;
}

export function startStudioStreams() {
  if (host) return;
  host = new StreamHost(makeEngine, () => doc.value, 2, live.clock);
  effect(() => {
    const d = doc.value;
    engine?.setExhibit(d, siteProfile.value);
    host?.sync();
  });
}
