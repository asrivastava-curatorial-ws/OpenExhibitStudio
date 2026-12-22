// The player for an animation: ActionScript 3 movies get the AS3 player (when scripts run),
// everything else the JavaScript one. Both have the same outside.

import type { Asset, Animation } from '../../shared/model';
import { AnimPlayer, type PlayerHost, type PlayerOptions } from './player';
import { AS3Player } from '../as3/player';

export type AnyPlayer = AnimPlayer | AS3Player;

export function createPlayer(anim: Animation, host: PlayerHost, opts: PlayerOptions = {}): AnyPlayer {
  return anim.script === 'as3' && opts.scripts !== false ? new AS3Player(anim, host, opts) : new AnimPlayer(anim, host, opts);
}

/** Whether a player is the right kind for an animation and whether scripts run. */
export function playerFits(p: AnyPlayer, anim: Animation, scripts: boolean): boolean {
  return (p instanceof AS3Player) === (anim.script === 'as3' && scripts);
}

export function isAS3(p: AnyPlayer | null | undefined): p is AS3Player {
  return p instanceof AS3Player;
}

/**
 * An ActionScript URL as an exhibit asset: by id, by name, or by file name (sounds/click.mp3 finds
 * the asset named click.mp3 or click). Web addresses are left to the player.
 */
export function assetFor(assets: Record<string, Asset> | undefined, url: string): Asset | null {
  if (!assets) return null;
  if (assets[url]) return assets[url];
  const file = url.split(/[\\/]/).pop()!.split('?')[0];
  const bare = file.replace(/\.[^.]+$/, '');
  const list = Object.values(assets);
  return (
    list.find((a) => a.name === url) ??
    list.find((a) => a.name === file || a.path.endsWith(`/${file}`)) ??
    list.find((a) => a.name.replace(/\.[^.]+$/, '') === bare) ??
    null
  );
}
