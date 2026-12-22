// Colours and fonts a simulation draws with (sim.theme), in a dark and a light version.

export interface Theme {
  dark: boolean; bg: string; stage: string; panel: string; card: string; line: string; ink: string; muted: string;
  accent: string; good: string; warn: string; bad: string; info: string; series: string[];
  fontBody: string; fontHead: string; fontMono: string;
}

const FONT = '"Noto Sans", system-ui, sans-serif';
const MONO = '"JetBrains Mono", ui-monospace, monospace';

export const THEMES: Record<'dark' | 'light', Theme> = {
  dark: {
    dark: true, bg: '#0d1117', stage: '#010409', panel: '#161b22', card: '#1c2128', line: '#30363d', ink: '#e6edf3', muted: '#8b949e',
    accent: '#58a6ff', good: '#3fb950', warn: '#d29922', bad: '#f85149', info: '#79c0ff',
    series: ['#58a6ff', '#f0883e', '#3fb950', '#bc8cff', '#ff7b72', '#e3b341', '#39c5cf', '#f778ba'],
    fontBody: FONT, fontHead: FONT, fontMono: MONO,
  },
  light: {
    dark: false, bg: '#ffffff', stage: '#f6f8fa', panel: '#f6f8fa', card: '#ffffff', line: '#d0d7de', ink: '#1f2328', muted: '#656d76',
    accent: '#0969da', good: '#1a7f37', warn: '#9a6700', bad: '#cf222e', info: '#0550ae',
    series: ['#0969da', '#bc4c00', '#1a7f37', '#8250df', '#cf222e', '#9a6700', '#1b7c83', '#bf3989'],
    fontBody: FONT, fontHead: FONT, fontMono: MONO,
  },
};

/** A plot colour: an index into series, a theme name ('accent', 'bad' …) or any CSS colour. */
export function colorOf(theme: Theme, c: number | string | undefined, i: number): string {
  if (typeof c === 'number') return theme.series[((c % theme.series.length) + theme.series.length) % theme.series.length];
  if (typeof c === 'string' && c in theme && typeof (theme as any)[c] === 'string' && !c.startsWith('font')) return (theme as any)[c];
  if (typeof c === 'string' && c) return c;
  return theme.series[i % theme.series.length];
}

/** The theme as CSS variables on the frame's root. */
export function applyTheme(t: Theme, textScale = 1) {
  const r = document.documentElement.style;
  for (const k of ['bg', 'stage', 'panel', 'card', 'line', 'ink', 'muted', 'accent', 'good', 'warn', 'bad', 'info'] as const) r.setProperty(`--${k}`, t[k]);
  r.setProperty('--font', t.fontBody);
  r.setProperty('--head', t.fontHead);
  r.setProperty('--mono', t.fontMono);
  r.setProperty('--scale', String(textScale));
  r.colorScheme = t.dark ? 'dark' : 'light';
}
