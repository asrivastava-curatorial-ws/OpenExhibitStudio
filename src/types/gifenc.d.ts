// Types for gifenc (MIT, no bundled types).
declare module 'gifenc' {
  export type GifFormat = 'rgb565' | 'rgb444' | 'rgba4444';
  export interface GifFrameOpts {
    transparent?: boolean;
    transparentIndex?: number;
    delay?: number;
    palette?: number[][];
    repeat?: number;
    colorDepth?: number;
    dispose?: number;
    first?: boolean;
  }
  export function GIFEncoder(opt?: { initialCapacity?: number; auto?: boolean }): {
    writeFrame(index: Uint8Array, width: number, height: number, opts?: GifFrameOpts): void;
    finish(): void;
    bytes(): Uint8Array<ArrayBuffer>;
    bytesView(): Uint8Array;
    reset(): void;
  };
  export function quantize(rgba: Uint8Array | Uint8ClampedArray, maxColors: number, opts?: { format?: GifFormat; oneBitAlpha?: boolean | number; clearAlpha?: boolean; clearAlphaThreshold?: number; clearAlphaColor?: number }): number[][];
  export function applyPalette(rgba: Uint8Array | Uint8ClampedArray, palette: number[][], format?: GifFormat): Uint8Array;
  export function nearestColorIndex(palette: number[][], pixel: number[]): number;
}

// p5.js 1.x has no bundled types; sketches use it untyped.
declare module 'p5' {
  const p5: any;
  export default p5;
}

declare module 'poly-decomp' {
  type P = [number, number];
  const decomp: {
    decomp(poly: P[]): P[][] | false;
    quickDecomp(poly: P[]): P[][];
    isSimple(poly: P[]): boolean;
    removeCollinearPoints(poly: P[], thresholdAngle?: number): number;
    removeDuplicatePoints(poly: P[], precision?: number): void;
    makeCCW(poly: P[]): boolean;
  };
  export default decomp;
}
