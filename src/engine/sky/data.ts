// The planetarium's catalogue (public/sky, built by scripts/make-sky-data.ts): stars to magnitude 8 brightest first,
// their names, the constellations and deep-sky objects. Loaded once.

export interface SkyStars {
  count: number;
  /** J2000 unit vectors (x to the March equinox, z to the north celestial pole). */
  xyz: Float32Array;
  ra: Float32Array;
  dec: Float32Array;
  mag: Float32Array;
  bv: Float32Array;
}

export interface Constellation {
  id: string;
  name: string;
  genitive: string;
  en: string;
  rank: number;
  label: [number, number];
  lines: [number, number][][];
  bounds: [number, number][];
}

export interface Dso {
  id: string;
  name: string;
  desig: string;
  type: string;
  mag: number | null;
  dim: number[];
  ra: number;
  dec: number;
}

export interface SkyData {
  stars: SkyStars;
  /** Star index → [proper name, designation]. */
  names: Map<number, [string, string]>;
  constellations: Constellation[];
  dsos: Dso[];
}

const DEG = Math.PI / 180;

/** J2000 unit vector of a right ascension and declination (degrees). */
export function eqVec(ra: number, dec: number): [number, number, number] {
  const c = Math.cos(dec * DEG);
  return [c * Math.cos(ra * DEG), c * Math.sin(ra * DEG), Math.sin(dec * DEG)];
}

/** Reads stars.bin. */
export function parseStars(buf: ArrayBuffer): SkyStars {
  const b = new Uint8Array(buf);
  if (String.fromCharCode(b[0], b[1], b[2], b[3]) !== 'OXS1') throw new Error('Not a star file');
  const count = new DataView(buf).getUint32(4, true);
  const xyz = new Float32Array(count * 3), ra = new Float32Array(count), dec = new Float32Array(count), mag = new Float32Array(count), bv = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const o = 8 + i * 8;
    const a = b[o] | (b[o + 1] << 8) | (b[o + 2] << 16), d = b[o + 3] | (b[o + 4] << 8) | (b[o + 5] << 16);
    ra[i] = (a / 0xffffff) * 360;
    dec[i] = (d / 0xffffff) * 180 - 90;
    mag[i] = b[o + 6] / 20 - 2;
    bv[i] = b[o + 7] / 100 - 0.5;
    const v = eqVec(ra[i], dec[i]);
    xyz.set(v, i * 3);
  }
  return { count, xyz, ra, dec, mag, bv };
}

let loading: Promise<SkyData> | null = null;

/** The catalogue (fetched once from `base`). */
export function loadSkyData(base = '/sky/'): Promise<SkyData> {
  loading ??= (async () => {
    const [j, s] = await Promise.all([fetch(`${base}sky.json`).then((r) => r.json()), fetch(`${base}stars.bin`).then((r) => r.arrayBuffer())]);
    const stars = parseStars(s);
    const names = new Map<number, [string, string]>();
    for (const [i, proper, desig] of j.starNames as [number, string, string][]) names.set(i, [proper, desig]);
    return { stars, names, constellations: j.constellations, dsos: j.dsos };
  })().catch((e) => {
    loading = null;
    throw e;
  });
  return loading;
}

/** For tests: the catalogue from what was read already. */
export function skyDataFrom(json: { starNames: [number, string, string][]; constellations: Constellation[]; dsos: Dso[] }, stars: ArrayBuffer): SkyData {
  const names = new Map<number, [string, string]>();
  for (const [i, proper, desig] of json.starNames) names.set(i, [proper, desig]);
  return { stars: parseStars(stars), names, constellations: json.constellations, dsos: json.dsos };
}
