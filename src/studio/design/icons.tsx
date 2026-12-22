// Toolbox icons (our own drawings) and the tools' names and keys.

import type { Tool } from './state';

export const TOOL_INFO: Record<Tool, { label: string; key?: string; d: string; fill?: boolean }> = {
  pick: { label: 'Pick', key: 'Space', d: 'M5 3l13 8-6 1.5L15 19l-2.5 1.2-3-6.5L5 17z', fill: true },
  shape: { label: 'Shape (nodes)', key: 'F10', d: 'M4 3l11 7-5 1 3 6-2 1-3-6-4 3zM16 15h5v5h-5z' },
  crop: { label: 'Crop', d: 'M7 2v15h15M2 7h15v15' },
  knife: { label: 'Knife', d: 'M3 21L17 7l3 3L6 21zM15 5l4-2 2 2-2 4' },
  eraser: { label: 'Eraser', key: 'X', d: 'M14 4l6 6-9 9H6l-3-3zM9 9l6 6M6 19h14' },
  zoom: { label: 'Zoom', key: 'Z', d: 'M10 3a7 7 0 110 14 7 7 0 010-14zM15 15l6 6M7 10h6M10 7v6' },
  pan: { label: 'Pan', key: 'H', d: 'M8 12V5a1.5 1.5 0 013 0v6V4a1.5 1.5 0 013 0v7V6a1.5 1.5 0 013 0v9c0 4-3 7-7 7-3 0-5-2-6-4l-3-5a1.5 1.5 0 012.5-1.5L8 14' },
  freehand: { label: 'Freehand', key: 'F5', d: 'M3 17c3-8 5-9 7-5s4 4 6-1 3-5 5-2' },
  line: { label: '2-point line', d: 'M4 20L20 4M3 19h3v3H3zM18 2h3v3h-3z' },
  bezier: { label: 'Bézier', d: 'M3 19C6 7 18 17 21 5M3 19l6-12M21 5l-6 12' },
  pen: { label: 'Pen', d: 'M12 3l6 9-6 9-6-9zM12 3v9M12 12a1.5 1.5 0 100 .1' },
  bspline: { label: 'B-spline', d: 'M3 19L8 5l8 14 5-14M3 19c2-6 4-10 6-10s5 7 7 7 3-5 5-11' },
  polyline: { label: 'Polyline', d: 'M3 19l5-12 5 8 4-10 4 6' },
  curve3: { label: '3-point curve', d: 'M3 19C6 5 18 5 21 19M11 7h2v2h-2z' },
  media: { label: 'Artistic media', key: 'I', d: 'M3 21c2-1 3-3 3-5a3 3 0 016 0c0 3-4 5-9 5zM10 14L20 4l1 1-10 10' },
  rect: { label: 'Rectangle', key: 'F6', d: 'M4 6h16v12H4z' },
  rect3: { label: '3-point rectangle', d: 'M4 17l10-10 5 5-10 10zM4 17l2-2' },
  ellipse: { label: 'Ellipse', key: 'F7', d: 'M12 5c5 0 9 3 9 7s-4 7-9 7-9-3-9-7 4-7 9-7z' },
  ellipse3: { label: '3-point ellipse', d: 'M5 18c-3-3 0-9 6-12s11-2 11 2-3 8-9 11-7 2-8-1z' },
  polygon: { label: 'Polygon', key: 'Y', d: 'M12 3l9 6.5-3.5 10.5h-11L3 9.5z' },
  star: { label: 'Star', d: 'M12 2l2.8 6.5 7 .6-5.3 4.6 1.6 6.9L12 17l-6.1 3.6 1.6-6.9L2.2 9.1l7-.6z' },
  cstar: { label: 'Complex star', d: 'M12 2l6 18L3 9h18L6 20z' },
  graph: { label: 'Graph paper', key: 'D', d: 'M3 4h18v16H3zM9 4v16M15 4v16M3 9h18M3 15h18' },
  spiral: { label: 'Spiral', key: 'A', d: 'M12 12c0-1 1-1.5 2-1s1 2.5-1 3-4-1-3.5-3.5S13 6 16 7s4 5 2 8-7 4-10 2-4-7-1-10 9-4 12 0' },
  basic: { label: 'Basic shapes', d: 'M12 20s-8-5-8-11a4.5 4.5 0 018-2.5A4.5 4.5 0 0120 9c0 6-8 11-8 11z' },
  text: { label: 'Text', key: 'F8', d: 'M5 5h14M12 5v15M9 20h6' },
  table: { label: 'Table', d: 'M3 5h18v14H3zM3 10h18M3 15h18M9 5v14M15 5v14' },
  'dim-h': { label: 'Horizontal dimension', d: 'M3 6v12M21 6v12M3 12h18M6 9l-3 3 3 3M18 9l3 3-3 3' },
  'dim-v': { label: 'Vertical dimension', d: 'M6 3h12M6 21h12M12 3v18M9 6l3-3 3 3M9 18l3 3 3-3' },
  'dim-p': { label: 'Parallel dimension', d: 'M4 15L15 4M9 20L20 9M6 17L17 6' },
  'dim-a': { label: 'Angular dimension', d: 'M4 20h16M4 20L16 6M12 20a8 8 0 00-2.5-6' },
  callout: { label: '2-segment callout', d: 'M3 21l7-8h10M14 9h6' },
  conn: { label: 'Straight connector', d: 'M5 19L19 5M3 17h4v4H3zM17 3h4v4h-4z' },
  'conn-elbow': { label: 'Right-angle connector', d: 'M5 19h7V5h7M3 17h4v4H3zM17 3h4v4h-4z' },
  'conn-curve': { label: 'Curved connector', d: 'M5 19c8 0 6-14 14-14M3 17h4v4H3zM17 3h4v4h-4z' },
  blend: { label: 'Blend', d: 'M3 12a3 3 0 106 0 3 3 0 00-6 0zM9 12a2.5 2.5 0 105 0M14 12a2 2 0 104 0M18 12a1.5 1.5 0 103 0' },
  contour: { label: 'Contour', d: 'M12 7a5 5 0 110 10 5 5 0 010-10zM12 3a9 9 0 110 18 9 9 0 010-18z' },
  distort: { label: 'Distort', d: 'M3 12c2-6 4 6 6 0s4 6 6 0 4 6 6 0' },
  shadow: { label: 'Drop shadow', d: 'M4 4h11v11H4zM8 15v5h12V8h-5' },
  envelope: { label: 'Envelope', d: 'M3 7c6-4 12 4 18 0v10c-6 4-12-4-18 0z' },
  extrude: { label: 'Extrude', d: 'M3 9h10v10H3zM3 9l5-5h10v10l-5 5M13 9l5-5' },
  transparency: { label: 'Transparency', d: 'M4 4h16v16H4zM4 12h8v8M12 4h8v8' },
  eyedropper: { label: 'Colour eyedropper', d: 'M17 3l4 4-3 3-4-4zM14 6l-9 9-1 5 5-1 9-9' },
  attributes: { label: 'Attributes eyedropper', d: 'M17 3l4 4-3 3-4-4zM14 6l-9 9-1 5 5-1 9-9M3 3h4v4H3z' },
  fill: { label: 'Interactive fill', key: 'G', d: 'M4 13l7-7 7 7-7 7zM18 13c1 2 2 3 2 4a2 2 0 01-4 0c0-1 1-2 2-4z' },
  mesh: { label: 'Mesh fill', key: 'M', d: 'M3 3h18v18H3zM3 9c6-2 12 2 18 0M3 15c6-2 12 2 18 0M9 3c-2 6 2 12 0 18M15 3c-2 6 2 12 0 18' },
  smartfill: { label: 'Smart fill', d: 'M4 13l7-7 7 7-7 7zM19 3l1 2 2 1-2 1-1 2-1-2-2-1 2-1z' },
};

export function ToolIcon(p: { tool: Tool; size?: number }) {
  const info = TOOL_INFO[p.tool];
  const s = p.size ?? 18;
  return (
    <svg width={s} height={s} viewBox="0 0 24 24" aria-hidden="true">
      <path d={info.d} fill={info.fill ? 'currentColor' : 'none'} stroke="currentColor" stroke-width={info.fill ? 0.8 : 1.6} stroke-linejoin="round" stroke-linecap="round" />
    </svg>
  );
}

/** Toolbox groups (flyouts), top to bottom. */
export const TOOL_GROUPS: Tool[][] = [
  ['pick'], ['shape'], ['crop', 'knife', 'eraser'], ['zoom', 'pan'],
  ['freehand', 'line', 'bezier', 'pen', 'bspline', 'polyline', 'curve3'], ['media'],
  ['rect', 'rect3'], ['ellipse', 'ellipse3'], ['polygon', 'star', 'cstar', 'graph', 'spiral'], ['basic'],
  ['text'], ['table'], ['dim-p', 'dim-h', 'dim-v', 'dim-a', 'callout'], ['conn', 'conn-elbow', 'conn-curve'],
  ['shadow', 'contour', 'blend', 'distort', 'envelope', 'extrude'], ['transparency'],
  ['eyedropper', 'attributes'], ['fill', 'mesh'], ['smartfill'],
];
