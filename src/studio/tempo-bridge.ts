// Tempo from sound in Studio: Studio's own core has no Runner main window, so Studio listens while
// a composition takes its tempo from sound (see engine/live/beatsync).

import { effect } from '@preact/signals';
import { BeatSync } from '../engine/live/beatsync';
import { tempoOf } from '../engine/live/timing';
import { doc, live } from './state';

const sync = new BeatSync({
  now: () => live.clock.now(),
  tempo: (c) => tempoOf(c, live.params),
  send: (comp, bpm, at) => live.act([{ type: 'mixer', comp, op: 'bpm-sync' }], { bpm, at }),
  heard: (comp, v) => live.setParams({ [`${comp}.heard`]: v }),
});

effect(() => {
  sync.update(doc.value?.compositions, live.hello?.mode === 'studio' || !live.hello);
});
