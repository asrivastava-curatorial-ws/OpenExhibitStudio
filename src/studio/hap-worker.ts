// Encodes video frames for HAP in a worker: RGBA pixels → DXT1/DXT5 blocks → a Snappy-compressed
// HAP frame (see engine/live/hap).

import { encodeBlocks, encodeHapFrame } from '../engine/live/hap';

self.onmessage = (e: MessageEvent<{ id: number; rgba: Uint8Array; w: number; h: number; format: 'dxt1' | 'dxt5' }>) => {
  const { id, rgba, w, h, format } = e.data;
  const frame = encodeHapFrame(encodeBlocks(rgba, w, h, format), format);
  (self as unknown as Worker).postMessage({ id, frame }, [frame.buffer]);
};
