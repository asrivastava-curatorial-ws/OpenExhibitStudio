// Diorama kits, part two: roofs, stairwells, railings and parapets; the Dungeon, City and Railway collections;
// balconies; dog-bone clips and magnets; parts made from models; kit files.
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { COLLECTIONS, SCALES, allParts, dims, keyOutline, partDef, partGeometry, pocket } from '../../src/studio/diorama/catalog';
import { closedness, volume } from '../../src/studio/diorama/geo';
import { TEMPLATES, bill, fromTemplate, hardware, kitDims, layout, problems, tileTurn } from '../../src/studio/diorama/kit';
import { customSolid, defineCustoms, setCustomModel } from '../../src/studio/diorama/custom';
import { adoptKit, modelsUsed, readKit, writeKit } from '../../src/studio/diorama/kitfile';
import type { Asset, Diorama } from '../../src/shared/model';

let n = 0;
const id = () => `P${++n}`;

function kit(template: string, collection = 'town', scale = 18, extra: Partial<Diorama> = {}): Diorama {
  const s = SCALES.find((x) => x.n === scale)!;
  const d: Diorama = { id: 'D', name: 'Test', kind: 'kit', scale, grid: [3, 3, 1], cell: s.cell, storey: s.storey, collection, pieces: [], base: 'frame', fit: 0.15, bed: [256, 256], ...extra };
  Object.assign(d, fromTemplate(TEMPLATES.find((t) => t.id === template)!, collection, d, id));
  return d;
}

const bbox = (g: THREE.BufferGeometry) => (g.computeBoundingBox(), g.boundingBox!.clone());

describe('more diorama parts', () => {
  it('has the new collections, each with roofs and a roof for its templates', () => {
    for (const c of ['dungeon', 'city', 'railway']) expect(COLLECTIONS.some((x) => x.id === c)).toBe(true);
    for (const c of COLLECTIONS) {
      for (const p of [...c.roofs, ...c.walls, ...c.floors, ...c.props]) expect({ c: c.id, p, ok: !!partDef(p) }).toEqual({ c: c.id, p, ok: true });
      expect(partDef(c.roles.roof!)?.kind).toBe('floor');
      expect(c.props).toContain('prop.chhatri');
    }
  });

  it('every part is a closed solid with clips and with magnets too', () => {
    for (const joint of ['clips', 'magnets'] as const) {
      for (const s of [SCALES[1], SCALES[4]]) {
        const k = dims({ cell: s.cell, storey: s.storey, scale: s.n, joint });
        for (const p of allParts().filter((x) => x.kind === 'floor' || x.kind === 'frame' || x.kind === 'key')) {
          const g = partGeometry(p.id, k, true);
          const c = closedness(g);
          expect({ part: p.id, joint, scale: s.n, open: c.open, flipped: c.flipped }).toEqual({ part: p.id, joint, scale: s.n, open: 0, flipped: 0 });
        }
      }
    }
  });

  it('clips fit their pockets with the fit clearance all round', () => {
    const k = dims({ cell: 50, scale: 18, joint: 'clips', fit: 0.2 });
    const clip = keyOutline(k);
    const pk = pocket(k);
    // The clip's half reaches as deep as the pocket less the fit, and is as wide as the pocket less twice the fit.
    const halfDepth = Math.max(...clip.map((q) => q[0]));
    expect(Math.max(...pk.map((q) => q[1])) - halfDepth).toBeCloseTo(0.2, 3);
    const clipW = Math.max(...clip.map((q) => q[1])) - Math.min(...clip.map((q) => q[1]));
    const pocketW = Math.max(...pk.map((q) => q[0])) - Math.min(...pk.map((q) => q[0]));
    expect(pocketW - clipW).toBeCloseTo(0.4, 1);
    // A dog-bone: the neck is narrower than the round ends, and the pocket starts with the neck at the edge.
    expect(Math.abs(pk[0][0])).toBeLessThan(pocketW / 2 - 0.5);
    expect(pk.every((q) => q[1] >= 0)).toBe(true);
    expect(kitDims(kit('room', 'town', 18, { joints: 'clips' })).joint).toBe('clips');
    expect(bill(kit('room', 'town', 18, { joints: 'clips' })).find((l) => l.part === 'kit.key')?.name).toBe('Clip');
  });

  it('magnets: pockets under the tiles, a thicker slab when needed, no keys, and magnets to buy', () => {
    const keys = dims({ cell: 25, scale: 56 });
    const mag = dims({ cell: 25, scale: 56, joint: 'magnets', magnet: [6, 3] });
    expect(keys.slab).toBe(3);
    expect(mag.slab).toBeCloseTo(4.1, 5);
    const k = dims({ cell: 50, scale: 18, joint: 'magnets', magnet: [6, 2] });
    const tiny = dims({ cell: 50, scale: 18, joint: 'magnets', magnet: [0.1, 0.1] });
    const g = partGeometry('town.floor-planks', k, true), g0 = partGeometry('town.floor-planks', tiny, true);
    // Four pockets of r = 3.15 mm, 2.3 mm deep.
    const pockets = 4 * Math.PI * (3.15 ** 2 * 2.3 - 0.2 ** 2 * 0.4);
    expect(Math.abs(volume(g0) - volume(g) - pockets) / pockets).toBeLessThan(0.03);
    const d = kit('room', 'town', 18, { joints: 'magnets', magnet: [6, 2] });
    const placed = layout(d);
    expect(placed.filter((p) => p.kind === 'key')).toHaveLength(0);
    const hw = hardware(d, placed);
    expect(hw[0]).toEqual({ name: 'Round magnets 6 × 2 mm', count: 9 * 4 + 12 });
    expect(hardware(kit('room'))).toEqual([]);
  });

  it('roofs, roads and tracks keep the way they were turned; plain tiles turn at random', () => {
    const d = kit('empty');
    d.pieces = [
      { id: 'a', part: 'roof.slope-tiles', x: 0, y: 0, z: 0, rotation: 90 },
      { id: 'b', part: 'railway.floor-track', x: 1, y: 0, z: 0, rotation: 0 },
      { id: 'c', part: 'town.floor-cobble', x: 2, y: 0, z: 0, rotation: 0 },
    ];
    const placed = layout(d);
    const turn = (key: string) => {
      const m = placed.find((p) => p.key === key)!.m;
      const e = new THREE.Euler().setFromRotationMatrix(m);
      return Math.round(((THREE.MathUtils.radToDeg(e.y) % 360) + 360) % 360);
    };
    expect(turn('a')).toBe(90);
    expect(turn('b')).toBe(0);
    expect(tileTurn(2, 0, 0)).toBeGreaterThanOrEqual(0);
    expect(partDef('roof.slope-tiles')?.directional).toBe(true);
    expect(partDef('town.floor-cobble')?.directional).toBeFalsy();
  });

  it('builds a house with a roof for every collection without problems; slopes make a ridge in the middle', () => {
    for (const c of COLLECTIONS) {
      const d = kit('house', c.id);
      expect({ c: c.id, problems: problems(d) }).toEqual({ c: c.id, problems: [] });
      const roofs = d.pieces.filter((p) => p.y === 1 && partDef(p.part)?.kind === 'floor');
      expect(roofs.length).toBe(6);
    }
    const d = kit('house', 'town');
    const roofs = d.pieces.filter((p) => p.y === 1);
    expect(roofs.filter((p) => p.z === 0).every((p) => p.rotation === 180)).toBe(true);
    expect(roofs.filter((p) => p.z === 1).every((p) => p.rotation === 0)).toBe(true);
    // A slope rises from its eave (+z) to its high side (−z).
    const k = kitDims(d);
    const g = partGeometry('roof.slope-tiles', k, true);
    const pos = g.attributes.position as THREE.BufferAttribute;
    let backTop = 0, frontTop = 0;
    for (let i = 0; i < pos.count; i++) {
      const z = pos.getZ(i), y = pos.getY(i);
      if (z < -k.cell * 0.4) backTop = Math.max(backTop, y);
      if (z > k.cell * 0.4) frontTop = Math.max(frontTop, y);
    }
    expect(backTop - frontTop).toBeGreaterThan(k.cell * 0.5);
  });

  it('stairs stop under the stairwell tile, which has an opening over them', () => {
    const d = kit('two-storeys');
    expect(problems(d)).toEqual([]);
    const k = kitDims(d);
    const stairs = bbox(partGeometry('prop.stairs', k, true));
    expect(stairs.max.y).toBeLessThanOrEqual(k.pitch - k.slab);
    expect(d.pieces.some((p) => p.part === 'kit.stairwell' && p.y === 1)).toBe(true);
    // The opening: less material than a plain tile by about (0.6 cell)².
    const plain = volume(partGeometry('town.floor-planks', k, true));
    const well = partGeometry('kit.stairwell', k, true);
    expect(closedness(well).open).toBe(0);
    const rail = bbox(well);
    expect(rail.max.y).toBeGreaterThan(k.slab + 10);
    expect(volume(well)).toBeLessThan(plain);
  });

  it('balconies, bays and awnings stand out in front of their walls', () => {
    const k = dims({ cell: 50, scale: 18 });
    for (const [part, out] of [['city.wall-balcony', 0.25], ['heritage.wall-jharokha', 0.12], ['city.wall-shop', 0.25], ['town.wall-balcony', 0.25]] as [string, number][]) {
      const b = bbox(partGeometry(part, k, true));
      expect({ part, deep: b.max.z > k.wall / 2 + k.cell * out }).toEqual({ part, deep: true });
    }
  });
});

describe('parts made from models', () => {
  const box = (w: number, h: number, d: number) => new THREE.BoxGeometry(w, h, d).toNonIndexed();
  it('fits a model onto a floor tile, the front of a wall panel or a prop at scale', () => {
    const k = dims({ cell: 50, scale: 18 });
    const tile = customSolid(k, 'floor', box(4, 2, 1)).geometry();
    const tb = bbox(tile);
    expect(tb.max.x).toBeLessThanOrEqual(k.cell / 2);
    expect(tb.max.y).toBeCloseTo(k.slab - 0.01 + ((2 * (25 - 2.5 - 0.25)) / 4) * 2, 3);
    const wall = bbox(customSolid(k, 'wall', box(1, 1, 1)).geometry());
    expect(wall.max.z).toBeGreaterThan(k.wall / 2 + 5);
    expect(wall.max.y).toBeCloseTo(k.storey, 3);
    const prop = bbox(customSolid(k, 'prop', box(1, 2, 1)).geometry());
    expect(prop.max.y).toBeCloseTo(2 * k.u, 3);
    // Waiting for the model: a marker on the plain tile.
    expect(bbox(customSolid(k, 'floor', null).geometry()).max.y).toBeGreaterThan(k.slab);
  });

  it('registers a kit’s own parts so layouts, bills and prints use them', () => {
    const d = kit('empty');
    d.custom = [{ id: 'C1', name: 'Fountain', kind: 'floor', asset: 'A1' }];
    d.pieces.push({ id: 'p1', part: 'custom:C1', x: 1, y: 0, z: 1, rotation: 0 });
    d.pieces = d.pieces.filter((p) => !(p.x === 1 && p.z === 1 && p.part !== 'custom:C1'));
    defineCustoms(d);
    expect(partDef('custom:C1')?.kind).toBe('floor');
    expect(allParts().some((p) => p.id === 'custom:C1')).toBe(false);
    const before = bill(d).find((l) => l.part === 'custom:C1')!;
    expect(before.name).toBe('Fountain');
    // The model arrives: the part is rebuilt with it.
    expect(setCustomModel(d.custom[0], 'A1|x|0,0,0', box(2, 3, 2))).toBe(true);
    defineCustoms(d);
    const after = bill(d).find((l) => l.part === 'custom:C1')!;
    expect(after.size[2]).toBeGreaterThan(before.size[2]);
    expect(layout(d).find((p) => p.key === 'p1')?.kind).toBe('floor');
  });
});

describe('kit files', () => {
  it('writes a design with its models and opens it with new ids, dropping what could not be added', async () => {
    const d = kit('room');
    d.custom = [{ id: 'C1', name: 'Statue', kind: 'prop', asset: 'A1' }, { id: 'C2', name: 'Gone', kind: 'wall', asset: 'A9' }];
    d.pieces.push({ id: 'x1', part: 'custom:C1', x: 1, y: 0, z: 1, rotation: 0 }, { id: 'x2', part: 'asset:A2', x: 0, y: 0, z: 1, rotation: 0 }, { id: 'x3', part: 'custom:C2', x: 0, y: 0, z: 0, rotation: 0 });
    expect(modelsUsed(d).sort()).toEqual(['A1', 'A2', 'A9']);
    const assets = {
      A1: { id: 'A1', name: 'statue.glb', path: 'media/statue.glb' },
      A2: { id: 'A2', name: 'tree.stl', path: 'media/tree.stl' },
    } as unknown as Record<string, Asset>;
    const blob = await writeKit(d, assets, async (a) => new TextEncoder().encode(`model ${a.id}`));
    const kitFile = await readKit(blob);
    expect(kitFile.diorama.pieces).toHaveLength(d.pieces.length);
    expect(kitFile.models.map((m) => [m.id, m.file, new TextDecoder().decode(m.data)])).toEqual([
      ['A1', 'models/A1.glb', 'model A1'],
      ['A2', 'models/A2.stl', 'model A2'],
    ]);
    let k = 0;
    const adopted = adoptKit(kitFile.diorama, { A1: 'N1', A2: 'N2' }, (prefix) => `${prefix}-${++k}`);
    expect(adopted.id).not.toBe(d.id);
    expect(adopted.custom).toEqual([{ id: 'C1', name: 'Statue', kind: 'prop', asset: 'N1' }]);
    expect(adopted.pieces.find((p) => p.part === 'asset:N2')).toBeTruthy();
    expect(adopted.pieces.some((p) => p.part === 'custom:C2')).toBe(false);
    expect(adopted.pieces).toHaveLength(d.pieces.length - 1);
    await expect(readKit(new TextEncoder().encode('{"format":"other"}'))).rejects.toThrow('not a diorama kit file');
  });
});
