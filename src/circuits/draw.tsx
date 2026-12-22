// Drawing helpers shared by the parts: legs, pin headers, glows, resistor colour bands.
import type { JSX } from 'preact';

// ---------------------------------------------------------------- drawing helpers

export const LEG = '#a7b0b8';
export const PCB_BLUE = '#1f5fa8';
export const PCB_RED = '#b3261e';

export const LED_COLORS: Record<string, string> = { red: '#ff3b30', green: '#34c759', blue: '#2f81f7', yellow: '#ffd60a', white: '#f2f2f2', orange: '#ff9f0a' };

export function leg(x: number, y0: number, y1: number, w = 1.6): JSX.Element {
  return <line x1={x} y1={y0} x2={x} y2={y1} stroke={LEG} stroke-width={w} stroke-linecap="round" />;
}

export function header(n: number, labels: string[], y = 0): JSX.Element {
  return (
    <g>
      <rect x={-5} y={y - 5} width={n * 10} height={10} rx={1.5} fill="#16181c" />
      {Array.from({ length: n }, (_, i) => (
        <rect key={i} x={i * 10 - 2} y={y - 2} width={4} height={4} fill="#d4af37" />
      ))}
      {labels.map((l, i) => (
        <text key={i} x={i * 10} y={y - 8} class="pin-label" text-anchor="middle">
          {l}
        </text>
      ))}
    </g>
  );
}

export function glow(cx: number, cy: number, r: number, color: string, amount: number): JSX.Element | null {
  if (amount <= 0.02) return null;
  return <circle cx={cx} cy={cy} r={r} fill={color} opacity={Math.min(0.85, amount * 0.85)} filter="url(#circ-glow)" pointer-events="none" />;
}

export function ohmsText(r: number): string {
  if (r >= 1e6) return `${+(r / 1e6).toFixed(2)} MΩ`;
  if (r >= 1e3) return `${+(r / 1e3).toFixed(2)} kΩ`;
  return `${r} Ω`;
}

export const BAND = ['#111', '#8b4513', '#e0301e', '#ff8c00', '#ffd700', '#2e8b57', '#1e5bd8', '#8a2be2', '#808080', '#f5f5f5'];

export function bands(ohms: number): string[] {
  const s = String(Math.round(Math.max(1, ohms)));
  const d1 = Number(s[0]);
  const d2 = Number(s[1] ?? 0);
  const mult = Math.max(0, s.length - 2);
  return [BAND[d1], BAND[d2], BAND[Math.min(9, mult)], '#c9a227'];
}

export function rgbCss(c: [number, number, number]): string {
  return `rgb(${c[0]},${c[1]},${c[2]})`;
}

