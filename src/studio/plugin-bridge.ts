// Plug-ins in Studio: what Studio offers them (the exhibit, its data, toasts, workspaces), the
// list of plug-ins on this computer and in the exhibit, and copying a computer's plug-in into
// the exhibit as soon as the exhibit uses something it adds (so the exhibit works everywhere).
import { effect, signal } from '@preact/signals';
import type { PluginManifest } from '../shared/model';
import { api } from '../shared/api';
import { pluginHost } from '../engine/plugins';
import { coreState, doc, live, project, selection, trying, update, workspace, type Workspace } from './state';
import { toast } from '../ui/kit';
import { usedPlugins } from './plugin-use';

export { usedPlugins };

export interface Listed extends PluginManifest {
  where: 'computer' | 'exhibit';
  dir: string;
  error?: string;
}

export const pluginList = signal<{ folder: string; computer: Listed[]; exhibit: Listed[]; api: number }>({ folder: '', computer: [], exhibit: [], api: 1 });

pluginHost.configure({
  studio: true,
  // Actions and services run while the exhibit is tried here.
  primary: () => trying.value,
  vars: () => coreState.value.state?.vars ?? {},
  set: (name, value) => live.act([{ type: 'set', var: name, value: { value } }]),
  emit: (name, value) => live.event('event', name, '', value),
  act: (actions) => live.act(actions),
  onEvent: (fn) => live.on('trace', (m) => m.kind === 'event' && fn(m.source, m.value)),
  report: (text) => toast(text, 'warn', 8000),
  studioApi: (id) => ({
    doc: () => doc.value,
    update: (fn) => update((d) => void fn(d)),
    data: <T,>() => doc.value?.extensions?.[id] as T | undefined,
    setData: (v) => update((d) => void ((d.extensions ??= {})[id] = v), `plugin-data-${id}`),
    toast: (text, kind = 'info') => toast(text, kind),
    open: (w) => void (workspace.value = w as Workspace),
    selection: () => selection.value,
  }),
});

effect(() => pluginHost.setExhibit(doc.value));

// For tests and the console.
(globalThis as any).__plugins = pluginHost;

/** Reads the plug-ins on this computer and in the exhibit again. */
export async function refreshPlugins(): Promise<void> {
  try {
    const r = await api('/api/plugins');
    pluginList.value = r;
    pluginHost.setComputer((r.computer as Listed[]).filter((m) => !m.error));
  } catch {
    // The core is not reachable yet; the list stays as it was.
  }
}

void refreshPlugins();
effect(() => {
  // Another exhibit: its own plug-ins.
  void project.value?.dir;
  void refreshPlugins();
});

/** The manifest an exhibit entry keeps (no local paths). */
export function manifestOf(m: PluginManifest): PluginManifest {
  const { id, name, version, description, author, license, homepage, api: v, main, studio, shaders, permissions, settings } = m;
  return JSON.parse(JSON.stringify({ id, name, version, description, author, license, homepage, api: v, main, studio, shaders, permissions, settings }));
}

/** Copies a computer's plug-in into the exhibit and lists it there. */
export async function embedPlugin(id: string): Promise<void> {
  const r = await api('/api/plugins/embed', { id });
  const m = manifestOf(r.plugin);
  update((d) => {
    d.plugins = d.plugins.filter((p) => !(p.kind === 'package' && p.manifest?.id === id));
    d.plugins.push({ id: `pkg:${id}`, name: m.name, kind: 'package', manifest: m });
  });
  await refreshPlugins();
}

export async function unembedPlugin(id: string): Promise<void> {
  await api('/api/plugins/unembed', { id }).catch(() => {});
  update((d) => void (d.plugins = d.plugins.filter((p) => !(p.kind === 'package' && p.manifest?.id === id))));
  await refreshPlugins();
}

let embedding = false;
/** Copies into the exhibit any plug-in it uses that so far only this computer has. */
async function autoEmbed() {
  const d = doc.value;
  if (!d || embedding || project.value?.readOnly) return;
  const computer = new Map(pluginList.value.computer.filter((m) => !m.error).map((m) => [m.id, m]));
  const inside = new Set(d.plugins.filter((p) => p.kind === 'package').map((p) => p.manifest?.id));
  const missing = [...usedPlugins(d, computer.keys())].filter((id) => computer.has(id) && !inside.has(id));
  if (!missing.length) return;
  embedding = true;
  try {
    for (const id of missing) {
      await embedPlugin(id);
      toast(`The plug-in ${computer.get(id)!.name} was copied into this exhibit, so it plays on every computer.`, 'ok', 6000);
    }
  } catch (e) {
    toast(`Could not copy a plug-in into the exhibit: ${(e as Error).message}`, 'warn');
  } finally {
    embedding = false;
  }
}

let timer: ReturnType<typeof setTimeout> | null = null;
effect(() => {
  void doc.value;
  void pluginList.value;
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => void autoEmbed(), 600);
});
