// ArUco markers (offline, js-aruco2): drawn on projector rasters for camera alignment and printed
// for physical books; detected in camera pictures.

import * as arucoModule from 'js-aruco2';

const AR: any = (arucoModule as any).AR ?? (arucoModule as any).default?.AR ?? (globalThis as any).AR;
export const DICTIONARY = 'ARUCO_MIP_36h12';

let dict: any = null;
let detector: any = null;

/** Bit rows of a marker (6 × 6 for ARUCO_MIP_36h12), true = white. */
export function markerBits(id: number): boolean[][] {
  dict ??= new AR.Dictionary(DICTIONARY);
  const code: string = dict.codeList[id];
  if (!code) throw new Error(`no marker ${id}`);
  const n = dict.markSize - 2;
  return Array.from({ length: n }, (_, y) => Array.from({ length: n }, (_, x) => code[y * n + x] === '1'));
}

/** Draws marker `id` with its black border, centred at (cx, cy), `size` pixels wide, on a white quiet zone. */
export function drawMarker(g: CanvasRenderingContext2D, id: number, cx: number, cy: number, size: number) {
  const bits = markerBits(id);
  const n = bits.length + 2;
  const cell = size / n;
  const x0 = cx - size / 2, y0 = cy - size / 2;
  g.fillStyle = '#ffffff';
  g.fillRect(x0 - cell * 1.5, y0 - cell * 1.5, size + cell * 3, size + cell * 3);
  g.fillStyle = '#000000';
  g.fillRect(x0, y0, size, size);
  g.fillStyle = '#ffffff';
  bits.forEach((row, y) => row.forEach((on, x) => on && g.fillRect(x0 + (x + 1) * cell, y0 + (y + 1) * cell, cell + 0.5, cell + 0.5)));
}

export interface Detected { id: number; center: [number, number]; corners: [number, number][] }

/** Finds markers in an RGBA picture. */
export function detectMarkers(img: ImageData): Detected[] {
  // Codes of this dictionary differ in 12 or more bits: accepting up to 3 wrong bits rules out false finds.
  detector ??= new AR.Detector({ dictionaryName: DICTIONARY, maxHammingDistance: 3 });
  const found: any[] = detector.detect(img) ?? [];
  return found.map((m) => {
    const corners = m.corners.map((c: any) => [c.x, c.y] as [number, number]);
    const center: [number, number] = [corners.reduce((s: number, c: number[]) => s + c[0], 0) / 4, corners.reduce((s: number, c: number[]) => s + c[1], 0) / 4];
    return { id: m.id, center, corners };
  });
}

/** Where the alignment pattern puts each marker on an output's raster (normalised centres). */
export function alignmentLayout(): { id: number; x: number; y: number }[] {
  const out: { id: number; x: number; y: number }[] = [];
  const cols = 5, rows = 4;
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) out.push({ id: j * cols + i, x: 0.1 + (i * 0.8) / (cols - 1), y: 0.13 + (j * 0.74) / (rows - 1) });
  return out;
}

/** Marker size on the raster, as a fraction of the raster height. */
export const ALIGN_MARKER = 0.15;

export function printableSvg(id: number): string {
  dict ??= new AR.Dictionary(DICTIONARY);
  return dict.generateSVG(id);
}
