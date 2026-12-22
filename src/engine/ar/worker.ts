// The tracker in its own thread: pictures of targets in, camera frames in, what was found out.

import { Tracker, prepareTarget, rateTarget } from './tracker';
import { toGray } from './vision';

const tracker = new Tracker();

self.onmessage = (e: MessageEvent) => {
  const m = e.data;
  if (m.t === 'targets') {
    const prepared = (m.targets as { id: string; w: number; h: number; gray: ArrayBuffer }[]).map((t) => prepareTarget({ id: t.id, image: { w: t.w, h: t.h, d: new Uint8Array(t.gray) } }));
    tracker.setTargets(prepared);
    (self as unknown as Worker).postMessage({ t: 'ready', targets: prepared.map((p) => ({ id: p.id, w: p.w, h: p.h, rating: rateTarget(p), points: Array.from(p.feats.x).map((x, i) => [x / p.w, p.feats.y[i] / p.h]) })) });
  } else if (m.t === 'options') {
    Object.assign(tracker.o, m.o);
  } else if (m.t === 'frame') {
    const g = toGray(new Uint8ClampedArray(m.rgba), m.w, m.h);
    const found = tracker.process(g, m.dt);
    (self as unknown as Worker).postMessage({ t: 'found', n: m.n, found, w: m.w, h: m.h, timing: tracker.timing });
  } else if (m.t === 'reset') tracker.reset();
};
