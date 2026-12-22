// Node networks inside the live renderer: one runtime per network per page, cooked when a layer,
// a mixer clip or an editor asks for it. Pages that run the exhibit also run every network's
// always-cooking operators (scripts, Exhibit Out) each frame.

import './tops';
import './tops2';
import './chops';
import './chops2';
import './three';
import './three2';
import './dats';
import './dats2';
import './io';
import './tops3';
import './chops3';
import './audio';
import './tracking';
import './sops3';
import './dats3';
import './pops';
import './anim';
import './replicator';
import type { Exhibit } from '../../shared/model';
import { registerLiveExtension, type LiveRenderer } from '../live/registry';
import { NetworkRuntime, type NodesBridge } from './runtime';

export { NetworkRuntime } from './runtime';
export type { NodesBridge } from './runtime';
export { OPS, FAMILY_COLOR } from './types';
export { noteControl } from './io';
export { STREAM_PROTOCOLS } from './tops2';

/** COMPs shown as controls in perform mode and on the Runner's operator panel. */
export const PANEL_TYPES = ['slider', 'button', 'knob', 'xypad', 'field', 'radio'];

type Bridge = NodesBridge & { always?: boolean };

const bridges = new WeakMap<LiveRenderer, Bridge>();

/** Pages say how networks reach the exhibit, whether this page is the main renderer, and whether it runs networks all the time. */
export function setNodesBridge(live: LiveRenderer, b: Bridge) {
  bridges.set(live, b);
  for (const rt of runtimes(live).values()) rt.bridge = b;
}

function defaultBridge(live: LiveRenderer): Bridge {
  return {
    primary: false,
    always: false,
    vars: () => live.host.frameBase(live.t, 0).vars ?? {},
    channels: () => live.host.frameBase(live.t, 0).channels ?? {},
    setVar: () => {},
    emit: () => {},
    output: () => {},
    setParam: () => {},
  };
}

function runtimes(live: LiveRenderer): Map<string, NetworkRuntime & { seen?: number }> {
  let m = live.state.get('nodes');
  if (!m) live.state.set('nodes', (m = new Map()));
  return m;
}

/** The runtime of a network on this page (created on first use, advanced once per frame). */
export function runtimeFor(live: LiveRenderer, netId: string): NetworkRuntime | null {
  const doc: Exhibit | null = live.doc();
  const net = doc?.networks?.find((n) => n.id === netId);
  if (!net) return null;
  const map = runtimes(live);
  let rt = map.get(netId);
  if (!rt) {
    rt = new NetworkRuntime(net, live, bridges.get(live) ?? defaultBridge(live));
    map.set(netId, rt);
  } else if (rt.net !== net) rt.setNetwork(net);
  if (rt.seen !== live.frame) {
    rt.end();
    rt.begin(live.t, live.dt);
    rt.seen = live.frame;
  }
  return rt;
}

/** One runtime per network used as an effect (each effect instance cooks its own input). */
function fxRuntimeFor(live: LiveRenderer, key: string, netId: string): NetworkRuntime | null {
  const doc: Exhibit | null = live.doc();
  const net = doc?.networks?.find((n) => n.id === netId);
  if (!net) return null;
  const map = runtimes(live);
  const k = `fx:${key}`;
  let rt = map.get(k);
  if (!rt || rt.net.id !== netId) {
    rt?.dispose();
    rt = new NetworkRuntime(net, live, bridges.get(live) ?? defaultBridge(live));
    map.set(k, rt);
  } else if (rt.net !== net) rt.setNetwork(net);
  if (rt.seen !== live.frame) {
    rt.end();
    rt.begin(live.t, live.dt);
    rt.seen = live.frame;
  }
  return rt;
}

registerLiveExtension({
  networkEffect(live, key, network, op, input, params) {
    const rt = fxRuntimeFor(live, key, network);
    if (!rt) return null;
    rt.external.set('in', input);
    rt.externalParams = params;
    const o = op ? rt.byId.get(op) ?? rt.resolve(op) : rt.outputOp();
    if (!o) return null;
    const res = rt.cook(o.id);
    if (!res?.tex) return null;
    return { tex: res.tex, flip: !!res.flip, w: res.w ?? input.w, h: res.h ?? input.h };
  },
  networkTexture(live, network, op) {
    const rt = runtimeFor(live, network);
    if (!rt) return null;
    const o = op ? rt.byId.get(op) ?? rt.resolve(op) : rt.outputOp();
    if (!o) return null;
    const res = rt.cook(o.id);
    if (!res?.tex) return null;
    return { tex: res.tex, flip: !!res.flip, w: res.w ?? 1, h: res.h ?? 1 };
  },
  begin(live) {
    if (!bridges.get(live)?.always) return;
    for (const n of live.doc()?.networks ?? []) runtimeFor(live, n.id);
  },
  sweep(live) {
    const ids = new Set((live.doc()?.networks ?? []).map((n) => n.id));
    const map = runtimes(live);
    for (const [id, rt] of map) {
      // Effect runtimes go when their effect has not run for a while.
      if (id.startsWith('fx:') ? live.frame - (rt.seen ?? 0) > 300 || !ids.has(rt.net.id) : !ids.has(id)) {
        rt.dispose();
        map.delete(id);
      }
    }
  },
  dispose(live) {
    for (const rt of runtimes(live).values()) rt.dispose();
    runtimes(live).clear();
  },
});
