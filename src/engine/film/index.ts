// Films in exhibits: the 'film' scene layer (a timeline played as it is edited, with its sound,
// looping or once; exhibit actions play, pause, restart and go to a frame, a timecode or a marker)
// and film clips in the Mixer. Both draw through the live renderer with their own player.

import type { Film, FilmTimeline } from '../../shared/film';
import { exactFps, parseTcFrame, timelineEnd } from '../../shared/film';
import { registerLiveExtension, type FilmTextureArgs, type LiveRenderer } from '../live/registry';
import { LiveLayer } from '../layers/livelayers';
import type { Frame } from '../layers/base';
import type { SourceFrame } from '../live/sources';
import { FilmAudio, MediaSound } from './audio';
import { FilmRenderer } from './render';

export { FilmRenderer } from './render';
export { FilmAudio, MediaSound } from './audio';

/** The timeline a layer or clip names ('' = the one open in Film, or the first). */
export function timelineOf(film: Film | undefined, id?: string): FilmTimeline | undefined {
  if (!film) return undefined;
  return film.timelines.find((t) => t.id === id) ?? film.timelines.find((t) => t.id === film.current) ?? film.timelines[0];
}

/** One player: its own renderer, and sound that follows the picture. */
class FilmPlayer {
  readonly renderer: FilmRenderer;
  private audio: FilmAudio | null = null;
  private starting = false;
  used = 0;

  constructor(private live: LiveRenderer, private sound: MediaSound) {
    this.renderer = new FilmRenderer(live);
  }

  frame(film: Film, tl: FilmTimeline, a: FilmTextureArgs): SourceFrame | null {
    const fps = exactFps(tl.fps);
    const f = Math.max(0, a.time * fps);
    this.follow(film, tl, f, a);
    return this.renderer.render(film, tl, Math.floor(f), { playing: a.rate !== 0, rate: a.rate, subtitles: a.subtitles ?? 'none', lang: a.lang });
  }

  private follow(film: Film, tl: FilmTimeline, f: number, a: FilmTextureArgs) {
    if (!a.audible || !a.rate) {
      if (this.audio?.isPlaying) this.audio.stop();
      return;
    }
    this.audio ??= new FilmAudio(this.live.host.assets, this.sound);
    const audio = this.audio;
    audio.volume = a.volume;
    if (this.starting) return;
    const heard = audio.frame();
    const fps = exactFps(tl.fps);
    // Start, or catch up when the picture jumped (a seek, a loop) or the speed changed.
    if (!audio.isPlaying || heard === null || Math.abs(heard - f) > fps * 0.2 || audio.rate !== a.rate) {
      this.starting = true;
      void audio.play(film, tl, f, a.rate).finally(() => (this.starting = false));
    }
  }

  dispose() {
    this.renderer.dispose();
    this.audio?.dispose();
    this.audio = null;
  }
}

interface FilmState {
  players: Map<string, FilmPlayer>;
  sound: MediaSound;
  frame: number;
}

function state(live: LiveRenderer): FilmState {
  let s = live.state.get('films') as FilmState | undefined;
  if (!s) live.state.set('films', (s = { players: new Map(), sound: new MediaSound(live.host.assets), frame: 0 }));
  return s;
}

registerLiveExtension({
  filmTexture(live, a) {
    const film = live.doc()?.films?.find((x) => x.id === a.film);
    const tl = timelineOf(film, a.timeline);
    if (!film || !tl) return null;
    const s = state(live);
    let p = s.players.get(a.key);
    if (!p) s.players.set(a.key, (p = new FilmPlayer(live, s.sound)));
    p.used = live.frame;
    return p.frame(film, tl, a);
  },
  sweep(live) {
    const s = live.state.get('films') as FilmState | undefined;
    if (!s) return;
    for (const [k, p] of s.players) {
      if (live.frame - p.used > 120) {
        p.dispose();
        s.players.delete(k);
      } else p.renderer.sweep();
    }
  },
  dispose(live) {
    const s = live.state.get('films') as FilmState | undefined;
    if (!s) return;
    for (const p of s.players.values()) p.dispose();
    s.players.clear();
    live.state.delete('films');
  },
});

/** A film timeline in a scene. */
export class FilmLayer extends LiveLayer {
  private t = 0;
  private playing = true;
  private started = false;
  private lastCmd = -1;
  private key = `layer:${this.layer.id}`;

  protected source(f: Frame) {
    const p = this.layer.props;
    const film = this.host.exhibit()?.films?.find((x) => x.id === p.film);
    const tl = timelineOf(film, p.timeline as string | undefined);
    if (!film || !tl) return { frame: () => null };
    const fps = exactFps(tl.fps);
    const end = Math.max(1, timelineEnd(tl)) / fps;
    if (f.editing) {
      this.t = Math.min(end, Math.max(0, Number(p.poster ?? 0)));
    } else {
      if (!this.started) {
        this.started = true;
        this.playing = p.autoplay !== false;
        this.t = 0;
      }
      const cmd = f.state?.media?.[this.layer.id];
      if (cmd && cmd.at !== this.lastCmd) {
        this.lastCmd = cmd.at;
        if (cmd.cmd === 'play') this.playing = true;
        else if (cmd.cmd === 'pause') this.playing = false;
        else if (cmd.cmd === 'restart') {
          this.t = 0;
          this.playing = true;
        } else if (cmd.cmd === 'gotoPlay' || cmd.cmd === 'gotoStop') {
          const arg = String(cmd.frame ?? '');
          // A marker's name, a timecode, or seconds.
          const mark = tl.markers.find((m) => m.name.toLowerCase() === arg.toLowerCase());
          const tc = mark ? mark.f : /[:;]/.test(arg) ? parseTcFrame(tl, arg) : null;
          if (tc !== null && tc !== undefined) this.t = tc / fps;
          else if (Number.isFinite(Number(arg))) this.t = Number(arg);
          this.playing = cmd.cmd === 'gotoPlay';
        }
      }
      if (this.playing) this.t += f.dt;
      if (this.t >= end) {
        if (p.loop !== false) this.t %= end;
        else {
          this.t = Math.max(0, end - 1 / fps);
          if (this.playing) this.host.emit('ended', this.layer.id);
          this.playing = false;
        }
      }
    }
    const args: FilmTextureArgs = {
      film: film.id, timeline: tl.id, time: this.t, rate: this.playing && !f.editing ? 1 : 0,
      audible: !f.editing && p.sound !== false && this.host.audible(f.screen), volume: Number(p.volume ?? 1), key: this.key,
      subtitles: p.subtitles === 'show' ? 'show' : 'none', lang: f.lang,
    };
    return { film: args };
  }
}
