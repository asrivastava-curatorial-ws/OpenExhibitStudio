// The page that sends the exhibit's video streams and answers WebRTC on this computer. One page
// does it (the core picks the highest priority: the Runner's main window, else Studio, else a
// /streams.html page): it renders each output stream at its size and rate and pushes the frames
// to the core (which sends them by OMT, NDI, Spout, Syphon or a virtual camera); it receives
// WHIP publishers (OBS …) with the browser's WebRTC and passes their pictures to the core; and it
// serves output streams to WHEP players. It also works out the DMX lights' channels from their
// pictures and sends the universes to the core (which sends them over Art-Net or sACN), and reads
// LTC timecode from a sound input when the exhibit's timecode comes from LTC.

import { nodeStreams, type DmxOutput, type Exhibit, type VideoStream } from '../../shared/model';
import type { Engine } from '../engine';
import { StreamOut } from './streams';
import { encodeDmx, liveSourceOf, readbackSize, renderOutput, sourceAspect } from './dmx';
import { LtcReader } from './ltc';

interface Output {
  def: VideoStream;
  out: StreamOut;
  next: number;
  sig: string;
  /** WHEP players watch this canvas (frames drawn into it as they are sent). */
  canvas: HTMLCanvasElement | null;
  image: ImageData | null;
}

interface DmxRun {
  def: DmxOutput;
  next: number;
  /** Settings the core needs (name, protocol, address, priority). */
  sig: string;
  universes: Map<number, Uint8Array>;
}

const dmxSig = (o: DmxOutput) => JSON.stringify([o.name, o.protocol, o.host, o.priority ?? 100]);

interface Peer {
  pc: RTCPeerConnection;
  kind: 'whip' | 'whep';
  stop?: () => void;
}

function wsUrl(path: string): string {
  const u = new URL(path, location.href);
  u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:';
  return u.toString();
}

/** Waits until the browser has gathered its ICE candidates (WHIP/WHEP do not trickle). */
function gathered(pc: RTCPeerConnection, ms = 3000): Promise<void> {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      pc.removeEventListener('icegatheringstatechange', check);
      resolve();
    };
    const check = () => pc.iceGatheringState === 'complete' && done();
    pc.addEventListener('icegatheringstatechange', check);
    setTimeout(done, ms);
  });
}

export class StreamHost {
  active = false;
  private ws: WebSocket | null = null;
  private closed = false;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private outputs = new Map<string, Output>();
  private peers = new Map<string, Peer>();
  private engine: Engine | null = null;
  private hook = () => this.tick();
  private dmx = new Map<string, DmxRun>();
  private dmxWs: WebSocket | null = null;
  private dmxRetry: ReturnType<typeof setTimeout> | null = null;
  private ltc: LtcReader | null = null;
  private ltcInput: string | null = null;

  /**
   * `engine` renders the outputs (created on first need when given as a function);
   * `priority`: 3 Runner main window, 2 Studio, 1 streams page.
   */
  constructor(private getEngine: () => Engine | null, private doc: () => Exhibit | null, private priority: number, private clock?: { now(): number }) {
    this.connect();
  }

  private connect() {
    if (this.closed) return;
    const ws = new WebSocket(wsUrl(`/ws/video/gateway?priority=${this.priority}`));
    ws.onmessage = (e) => {
      let m: any;
      try {
        m = JSON.parse(String(e.data));
      } catch {
        return;
      }
      if (m.t === 'active') this.setActive(true);
      else if (m.t === 'standby') {
        this.setActive(false);
        ws.close();
      } else if (m.t === 'whip') this.whip(m.id, m.name, m.sdp);
      else if (m.t === 'whep') this.whep(m.id, m.name, m.sdp);
      else if (m.t === 'close') this.closePeer(m.id);
    };
    ws.onclose = () => {
      this.ws = null;
      this.setActive(false);
      if (!this.closed) this.retry = setTimeout(() => this.connect(), 4000);
    };
    this.ws = ws;
  }

  private send(m: unknown) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(m));
  }

  private setActive(on: boolean) {
    if (on === this.active) return;
    this.active = on;
    if (!on) {
      for (const o of this.outputs.values()) o.out.close();
      this.outputs.clear();
      for (const id of [...this.peers.keys()]) this.closePeer(id);
      this.engine?.frameHooks.delete(this.hook);
      // The page that takes over sends the lights (the core repeats the last frame meanwhile).
      this.dmx.clear();
      this.dmxClose();
      this.ltc?.stop();
      this.ltc = null;
      this.ltcInput = null;
    } else this.sync();
  }

  /** Streams changed (or the document did): start, change or stop outputs. */
  sync() {
    if (!this.active) return;
    const want = [...(this.doc()?.streams ?? []), ...nodeStreams(this.doc())].filter((s) => s.on && s.width > 0 && s.height > 0);
    const lights = (this.doc()?.lighting?.outputs ?? []).filter((o) => o.on && o.fixtures.length > 0);
    if ((want.length || lights.length) && !this.engine) this.engine = this.getEngine();
    if (this.engine && !this.engine.frameHooks.has(this.hook)) this.engine.frameHooks.add(this.hook);
    for (const [id, o] of this.outputs) {
      const def = want.find((s) => s.id === id);
      const sig = def ? JSON.stringify([def.name, def.send]) : '';
      if (!def || sig !== o.sig) {
        o.out.close();
        this.outputs.delete(id);
      } else o.def = def;
    }
    for (const def of want) {
      if (this.outputs.has(def.id)) continue;
      this.outputs.set(def.id, { def, out: new StreamOut(`out:${def.id}`, def.name, def.send), next: 0, sig: JSON.stringify([def.name, def.send]), canvas: null, image: null });
    }
    // DMX lights: outputs switched off or removed get a dark frame.
    for (const [id, r] of this.dmx) {
      const def = lights.find((o) => o.id === id);
      if (!def) {
        this.dmxSend({ t: 'drop', id });
        this.dmx.delete(id);
        continue;
      }
      if (def !== r.def) r.universes = new Map();
      r.def = def;
      if (dmxSig(def) !== r.sig) {
        r.sig = dmxSig(def);
        this.dmxConfig(def);
      }
    }
    for (const def of lights) {
      if (this.dmx.has(def.id)) continue;
      this.dmx.set(def.id, { def, next: 0, sig: dmxSig(def), universes: new Map() });
      this.dmxConfig(def);
    }
    if (this.dmx.size) this.dmxConnect();
    this.syncLtc();
  }

  /** LTC: listens to the sound input the exhibit's timecode settings name, while they say LTC. */
  private syncLtc() {
    const tc = this.doc()?.settings?.timecode;
    const want = tc?.source === 'ltc' ? tc.ltcInput ?? '' : null;
    if (want === this.ltcInput && (want === null || this.ltc)) return;
    this.ltc?.stop();
    this.ltc = null;
    this.ltcInput = want;
    if (want === null) return;
    this.ltc = new LtcReader(want, (tc, atPerf, fps, df) => {
      const clock = this.clock ?? this.engine?.clock;
      const at = atPerf + (clock ? clock.now() - performance.now() : 0);
      fetch('/api/timecode/ltc', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tc, at, fps, df }) }).catch(() => {});
    });
  }

  private dmxConfig(o: DmxOutput) {
    this.dmxSend({ t: 'out', id: o.id, name: o.name, protocol: o.protocol, host: o.host, priority: o.priority ?? 100 });
  }

  private dmxSend(m: unknown) {
    if (this.dmxWs?.readyState === WebSocket.OPEN) this.dmxWs.send(JSON.stringify(m));
  }

  private dmxConnect() {
    if (this.dmxWs || this.closed || !this.active) return;
    const ws = new WebSocket(wsUrl('/ws/dmx/push'));
    ws.binaryType = 'arraybuffer';
    ws.onopen = () => {
      for (const r of this.dmx.values()) this.dmxConfig(r.def);
    };
    ws.onclose = () => {
      if (this.dmxWs !== ws) return;
      this.dmxWs = null;
      if (!this.closed && this.active && this.dmx.size) this.dmxRetry = setTimeout(() => { this.dmxRetry = null; this.dmxConnect(); }, 3000);
    };
    this.dmxWs = ws;
  }

  private dmxClose() {
    if (this.dmxRetry) clearTimeout(this.dmxRetry);
    this.dmxRetry = null;
    const ws = this.dmxWs;
    this.dmxWs = null;
    ws?.close();
  }

  /** Works out the due DMX outputs' channels from their pictures and sends them to the core. */
  private tickDmx(now: number) {
    const d = this.doc();
    const ws = this.dmxWs;
    if (!d?.lighting || !this.engine || ws?.readyState !== WebSocket.OPEN) return;
    for (const r of this.dmx.values()) {
      if (now < r.next) continue;
      r.next = Math.max(now, r.next + 1000 / Math.min(44, Math.max(1, r.def.fps || 40)));
      if (ws.bufferedAmount > 4 << 20) continue;
      const aspect = sourceAspect(d, r.def.source);
      const [w, h] = readbackSize(r.def, d.lighting, aspect);
      const px = this.engine.livePixels(liveSourceOf(r.def.source), w, h);
      renderOutput(r.def, d.lighting, px ? { w, h, data: px } : null, r.universes, aspect);
      ws.send(encodeDmx(r.def.id, r.universes));
    }
  }

  /** After each frame of the engine: the outputs that are due. */
  private tick() {
    if (!this.active || !this.engine) return;
    const now = performance.now();
    if (this.dmx.size) this.tickDmx(now);
    for (const o of this.outputs.values()) {
      if (now < o.next) continue;
      o.next = Math.max(now, o.next + 1000 / Math.max(1, o.def.fps || 30));
      const s = o.def.source;
      const src = s.type === 'composition' ? { comp: s.comp } : s.type === 'screen' ? { screen: s.screen } : s.type === 'network' ? { network: s.network, op: s.op } : { output: s.output };
      const w = Math.round(o.def.width), h = Math.round(o.def.height);
      const px = this.engine.livePixels(src as any, w, h, !!o.def.flip);
      if (!px) continue;
      o.out.push(w, h, px);
      if (o.canvas) {
        if (o.canvas.width !== w || o.canvas.height !== h) {
          o.canvas.width = w;
          o.canvas.height = h;
          o.image = null;
        }
        o.image ??= new ImageData(w, h);
        o.image.data.set(px);
        o.canvas.getContext('2d')!.putImageData(o.image, 0, 0);
      }
    }
  }

  // ------------------------------------------------------------ WebRTC

  /** A WHIP publisher (OBS …): its picture becomes the stream webrtc:<name>. */
  private async whip(id: string, name: string, sdp: string) {
    try {
      const pc = new RTCPeerConnection({ iceServers: [] });
      const peer: Peer = { pc, kind: 'whip' };
      this.peers.set(id, peer);
      pc.ontrack = (e) => {
        if (e.track.kind !== 'video') return;
        const video = document.createElement('video');
        video.muted = true;
        video.playsInline = true;
        video.autoplay = true;
        video.srcObject = new MediaStream([e.track]);
        video.play().catch(() => {});
        const out = new StreamOut(`webrtc:${name}`, name, []);
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
        let stopped = false;
        const grab = () => {
          if (stopped) return;
          const w = video.videoWidth, h = video.videoHeight;
          if (w && h) {
            if (canvas.width !== w || canvas.height !== h) {
              canvas.width = w;
              canvas.height = h;
            }
            ctx.drawImage(video, 0, 0);
            out.push(w, h, ctx.getImageData(0, 0, w, h).data);
          }
          if ('requestVideoFrameCallback' in video) (video as any).requestVideoFrameCallback(grab);
          else setTimeout(grab, 33);
        };
        if ('requestVideoFrameCallback' in video) (video as any).requestVideoFrameCallback(grab);
        else setTimeout(grab, 33);
        peer.stop = () => {
          stopped = true;
          out.close();
          video.srcObject = null;
        };
      };
      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'failed' || pc.connectionState === 'closed') this.closePeer(id);
      };
      await pc.setRemoteDescription({ type: 'offer', sdp });
      await pc.setLocalDescription(await pc.createAnswer());
      await gathered(pc);
      this.send({ t: 'answer', id, sdp: pc.localDescription!.sdp });
    } catch (e: any) {
      this.send({ t: 'answer', id, error: String(e?.message ?? e) });
      this.closePeer(id);
    }
  }

  /** A WHEP player: it receives one of the output streams. */
  private async whep(id: string, name: string, sdp: string) {
    try {
      const o = [...this.outputs.values()].find((x) => x.def.name === name || x.def.id === name);
      if (!o) throw new Error(`No output stream called ${name} is on`);
      o.canvas ??= document.createElement('canvas');
      o.canvas.width = o.def.width;
      o.canvas.height = o.def.height;
      const stream = (o.canvas as any).captureStream(Math.max(1, o.def.fps)) as MediaStream;
      const pc = new RTCPeerConnection({ iceServers: [] });
      for (const track of stream.getVideoTracks()) pc.addTrack(track, stream);
      this.peers.set(id, { pc, kind: 'whep', stop: () => stream.getTracks().forEach((t) => t.stop()) });
      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'failed' || pc.connectionState === 'closed') this.closePeer(id);
      };
      await pc.setRemoteDescription({ type: 'offer', sdp });
      await pc.setLocalDescription(await pc.createAnswer());
      await gathered(pc);
      this.send({ t: 'answer', id, sdp: pc.localDescription!.sdp });
    } catch (e: any) {
      this.send({ t: 'answer', id, error: String(e?.message ?? e) });
      this.closePeer(id);
    }
  }

  private closePeer(id: string) {
    const p = this.peers.get(id);
    if (!p) return;
    this.peers.delete(id);
    p.stop?.();
    try {
      p.pc.close();
    } catch {
      /* already closed */
    }
    this.send({ t: 'closed', id });
  }

  close() {
    this.closed = true;
    if (this.retry) clearTimeout(this.retry);
    this.setActive(false);
    this.ws?.close();
  }
}
