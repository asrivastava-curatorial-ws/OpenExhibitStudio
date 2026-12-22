// The Composite page: a clip's picture goes through a node network (Effect In → … → output), made
// with the same operators as the Nodes workspace — keys, masks, blurs, glows, particles, 3D,
// text, other media — and the result takes the clip's place on the timeline. The viewer shows
// the timeline; the node tiles show each operator working on the clip.

import { useEffect, useState } from 'preact/hooks';
import type { FilmClip } from '../../shared/film';
import { trackOf } from '../../shared/film';
import { newId } from '../../shared/model';
import { runtimeFor, OPS } from '../../engine/nodes';
import { Select, confirmBox, toast } from '../../ui/kit';
import { doc, update } from '../state';
import { NetworkEditor } from '../nodes/editor';
import { ParamPanel } from '../nodes/params';
import { CreateDialog } from '../nodes/workspace';
import { buildOps, levelOps, makeOp, netPath, netSel, updateNet } from '../nodes/model';
import { changeTl, engine, film, frameHooks, playhead, rendererFor, timeline } from './state';
import { gradeClip } from './colour';
import { Viewer } from './viewer';

/** A new composite for a clip: Effect In straight to the output, ready for operators between them. */
function makeComposite(c: FilmClip, w: number, h: number) {
  const ops = buildOps([
    ['fxin', 'clip', 0, 0, []],
    ['out', 'out1', 400, 0, ['clip']],
  ] as any);
  const out = ops.find((o) => o.name === 'out1');
  if (out) out.flags = { display: true };
  const net = { id: newId('NW'), name: `${c.name ?? 'Clip'} composite`, ops, resolution: [w, h] as [number, number] };
  update((d) => {
    (d.networks ??= []).push(net);
  });
  changeTl((t) => { const x = t.clips.find((y) => y.id === c.id); if (x) x.comp = net.id; }, 'composite');
  return net;
}

export function CompositePage() {
  const tl = timeline();
  const c = tl ? gradeClip(tl) : undefined;
  const net = c?.comp ? doc.value?.networks?.find((n) => n.id === c.comp) : undefined;
  const [create, setCreate] = useState<null | { at: [number, number]; from?: string }>(null);

  // Effect In of the editor's own runtime gets the clip's picture, so the tiles show it.
  useEffect(() => {
    const hook = () => {
      const t = timeline();
      const f = film();
      const clip = t ? gradeClip(t) : undefined;
      const r = rendererFor('composite-input');
      if (!t || !f || !clip?.comp || !r || !engine) return;
      const input = r.clipInput(f, t, clip, playhead.value, { scale: Math.min(1, 960 / t.width) });
      const rt = runtimeFor(engine.liveRenderer, clip.comp);
      if (rt && input) rt.external.set('in', input);
    };
    frameHooks.add(hook);
    return () => void frameHooks.delete(hook);
  }, []);
  useEffect(() => {
    netPath.value = [];
    netSel.value = [];
  }, [net?.id]);

  if (!tl) return <div class="empty">No timeline</div>;
  if (!c || trackOf(tl, c.track)?.kind !== 'video') {
    return (
      <div class="fm-comp-page">
        <Viewer which="timeline" />
        <div class="empty"><p class="small muted">Put the playhead on a video clip (or select one) to composite it with nodes.</p></div>
      </div>
    );
  }
  if (!net) {
    const nets = doc.value?.networks ?? [];
    return (
      <div class="fm-comp-page">
        <Viewer which="timeline" />
        <div class="fm-comp-start">
          <h3>{c.name ?? 'Clip'}</h3>
          <p>Composite this clip with nodes: its picture comes into the network through <b>Effect In</b>; the network's output takes its place on the timeline. Keys, masks, trackers, particles, text, 3D and the other operators of the Nodes workspace all work here.</p>
          <button class="primary" onClick={() => makeComposite(c, tl.width, tl.height)}>Composite this clip</button>
          {nets.length > 0 && (
            <div class="row" style={{ marginTop: '12px' }}>
              <span class="small">or use a network:</span>
              <Select value="" onChange={(id) => id && changeTl((t) => { const x = t.clips.find((y) => y.id === c.id); if (x) x.comp = id; }, 'composite')} options={[['', 'Choose…'], ...nets.map((n) => [n.id, n.name] as [string, string])]} />
            </div>
          )}
        </div>
      </div>
    );
  }
  const sel = netSel.value;
  const rt = () => (engine ? runtimeFor(engine.liveRenderer, net.id) : null);
  const addOp = (type: string) => {
    if (!create) return;
    const [x, y] = create.at;
    const from = create.from;
    updateNet(net.id, (n) => {
      const list = levelOps(n, netPath.value);
      const op = makeOp(type, list, Math.round(x / 4) * 4, Math.round(y / 4) * 4);
      const src = from ? list.find((o) => o.id === from) : undefined;
      if (src && (OPS[type]?.inputs[1] ?? 0) > 0) op.inputs = [src.id];
      list.push(op);
      netSel.value = [op.id];
    });
    setCreate(null);
  };
  return (
    <div class="fm-comp-page with-net">
      <div class="fm-comp-left">
        <Viewer which="timeline" />
        <div class="fm-comp-bar">
          <b class="small">{net.name}</b>
          <span class="grow" />
          <button class="small" title="Show this network in the Nodes workspace" onClick={() => { import('../nodes/model').then((m) => (m.netId.value = net.id)); import('../state').then((m) => (m.workspace.value = 'nodes')); }}>Open in Nodes</button>
          <button class="small danger" title="The clip goes back to its plain picture (the network stays)" onClick={async () => {
            if (await confirmBox('Stop compositing this clip?', 'The network stays in the exhibit.', 'Stop')) changeTl((t) => { const x = t.clips.find((y) => y.id === c.id); if (x) x.comp = undefined; }, 'composite');
          }}>Remove</button>
        </div>
      </div>
      <div class="fm-comp-net">
        <NetworkEditor net={net} engine={() => engine} rt={rt} onCreate={(at, from) => setCreate({ at, from })} background={false} />
      </div>
      <aside class="fm-comp-params">
        {sel.length === 1 ? <ParamPanel net={net} opId={sel[0]} rt={rt} /> : <p class="small muted" style={{ padding: '8px' }}>Tab or double-click adds an operator; select one to set it. Effect In is the clip.</p>}
      </aside>
      {create && <CreateDialog onPick={addOp} onClose={() => setCreate(null)} from={create.from ? levelOps(net, netPath.value).find((o) => o.id === create.from) : undefined} />}
    </div>
  );
}

export { toast };
