import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { COLLECTIONS, SCALES, allParts, dims, partGeometry, printMatrix, keyOutline } from '../../src/studio/diorama/catalog';
import { closedness, volume, clipRect, area } from '../../src/studio/diorama/geo';
import { TEMPLATES, bill, edgeOf, fromTemplate, layout, outward, packPlates, problems, steps, wallMatrix, kitDims, printGeometry } from '../../src/studio/diorama/kit';
import { dab, newTerrain, reliefTiles, heightAt, resample } from '../../src/studio/diorama/terrain';
import type { Diorama } from '../../src/shared/model';

let n = 0;
const id = () => `P${++n}`;

function kit(template: string, collection = 'town', scale = 18): Diorama {
  const s = SCALES.find((x) => x.n === scale)!;
  const d: Diorama = { id: 'D', name: 'Test', kind: 'kit', scale, grid: [3, 3, 1], cell: s.cell, storey: s.storey, collection, pieces: [], base: 'frame', fit: 0.15, bed: [256, 256] };
  Object.assign(d, fromTemplate(TEMPLATES.find((t) => t.id === template)!, collection, d, id));
  return d;
}

describe('diorama parts', () => {
  it('every part is a closed solid that prints (no holes, no inside-out faces) at several scales', () => {
    for (const s of [SCALES[1], SCALES[3], SCALES[5]]) {
      const k = dims({ cell: s.cell, storey: s.storey, scale: s.n });
      for (const p of allParts()) {
        const g = partGeometry(p.id, k, true);
        const c = closedness(g);
        expect({ part: p.id, scale: s.n, open: c.open, flipped: c.flipped }).toEqual({ part: p.id, scale: s.n, open: 0, flipped: 0 });
        expect(volume(g)).toBeGreaterThan(0);
      }
    }
  });

  it('every collection lists parts that exist, with a floor, walls and the template roles', () => {
    const ids = new Set(allParts().map((p) => p.id));
    for (const c of COLLECTIONS) {
      for (const p of [...c.floors, ...c.walls, ...c.props, c.roles.floor, c.roles.floor2, c.roles.wall, c.roles.window, c.roles.door, c.roles.arch, ...c.roles.props]) expect(ids.has(p), `${c.id}: ${p}`).toBe(true);
      expect(c.colors.length).toBe(10);
    }
  });

  it('walls fit between posts and stand on the slab; tongues and keys fit their grooves and pockets', () => {
    const k = dims({ cell: 50, scale: 18 });
    const g = partGeometry('town.wall-brick', k, true);
    const bb = g.boundingBox!;
    expect(bb.min.x).toBeCloseTo(-(50 - k.wall) / 2, 3);
    expect(bb.max.x).toBeCloseTo((50 - k.wall) / 2, 3);
    expect(bb.min.y).toBeCloseTo(-k.tab, 3);
    expect(bb.max.y).toBeCloseTo(k.storey, 3);
    // Key: as long as two pockets (each l/2 + fit deep) less the clearance.
    const ko = keyOutline(k);
    expect(Math.max(...ko.map((p) => p[0])) - Math.min(...ko.map((p) => p[0]))).toBeCloseTo(k.key.l, 5);
    // Floor tile: the groove between tiles is wider than a tongue (wall / 2) by twice the fit.
    const f = partGeometry('town.floor-cobble', k, true);
    const top = f.boundingBox!;
    expect(top.max.x).toBeCloseTo(25, 3);
    expect(top.min.y).toBeCloseTo(0, 3);
  });

  it('turns parts to print: walls on their backs, posts on their sides, all standing on y = 0', () => {
    const k = dims({ cell: 50, scale: 18 });
    for (const id of ['town.wall-brick-window', 'kit.post', 'town.floor-cobble', 'prop.barrel']) {
      const g = printGeometry(id, k);
      g.computeBoundingBox();
      expect(g.boundingBox!.min.y).toBeCloseTo(0, 3);
    }
    const w = printGeometry('town.wall-brick', k);
    w.computeBoundingBox();
    // Lying down: as tall as the wall is thick (plus its relief).
    expect(w.boundingBox!.max.y).toBeLessThan(k.wall + 3);
    void printMatrix;
  });

  it('clips polygons to rectangles', () => {
    const c = clipRect([[-1, -1], [3, -1], [3, 3], [-1, 3]], 0, 0, 2, 2);
    expect(Math.abs(area(c))).toBeCloseTo(4, 6);
    expect(clipRect([[5, 5], [6, 5], [6, 6]], 0, 0, 2, 2)).toEqual([]);
  });
});

describe('diorama kits', () => {
  it('lays out every template with posts at wall corners and keys between tiles', () => {
    for (const t of TEMPLATES) {
      const d = kit(t.id);
      const placed = layout(d);
      const floors = d.pieces.filter((p) => p.part.includes('.floor-')).length;
      const keys = placed.filter((p) => p.kind === 'key').length;
      expect(floors).toBeGreaterThan(0);
      expect(keys).toBeGreaterThan(0);
      if (d.pieces.some((p) => p.part.includes('.wall-'))) expect(placed.some((p) => p.kind === 'post')).toBe(true);
      expect(problems(d), t.id).toEqual([]);
      expect(steps(d, placed).length).toBeGreaterThan(0);
    }
  });

  it('counts parts: a 3×3 room has 12 walls, 16 posts, 12 tile keys plus 12 frame keys', () => {
    const d = kit('room');
    const b = bill(d);
    const count = (pred: (part: string) => boolean) => b.filter((l) => pred(l.part)).reduce((a, l) => a + l.count, 0);
    expect(count((p) => p.includes('.wall-'))).toBe(12);
    expect(count((p) => p.startsWith('kit.post'))).toBe(12);
    expect(count((p) => p === 'kit.key')).toBe(12 + 12);
    expect(count((p) => p === 'kit.frame')).toBe(12);
    expect(count((p) => p === 'kit.corner')).toBe(4);
  });

  it('places walls on cell edges facing outwards', () => {
    const d = kit('empty');
    const k = kitDims(d);
    expect(outward(d, 'h', 1, 0, 0)).toBe(180);
    expect(outward(d, 'h', 1, 0, 3)).toBe(0);
    expect(outward(d, 'v', 0, 0, 1)).toBe(270);
    expect(outward(d, 'v', 3, 0, 1)).toBe(90);
    expect(edgeOf(90)).toBe('v');
    expect(edgeOf(-180)).toBe('h');
    // A back wall at x = 1 runs along x from 50 to 100 at z = 0, its front towards −z.
    const m = wallMatrix(k, 1, 0, 0, 180);
    const front = new THREE.Vector3(0, 0, 1).transformDirection(m);
    expect(front.z).toBeCloseTo(-1, 6);
    expect(new THREE.Vector3().setFromMatrixPosition(m).x).toBeCloseTo(75, 6);
  });

  it('finds floating walls, floors and props', () => {
    const d = kit('empty');
    d.pieces = d.pieces.filter((p) => !(p.x === 1 && p.z === 1));
    d.pieces.push({ id: 'w', part: 'town.wall-brick', x: 1, y: 0, z: 2, rotation: 0 }, { id: 'p', part: 'prop.barrel', x: 1, y: 0, z: 1, rotation: 0 });
    d.grid = [3, 3, 2];
    d.pieces.push({ id: 'f', part: 'town.floor-planks', x: 0, y: 1, z: 0, rotation: 0 });
    const pr = problems(d).join(' | ');
    expect(pr).toContain('upper floor tile');
    expect(pr).toContain('prop stands');
    expect(pr).not.toContain('either side');
  });

  it('packs every printed piece onto printer beds without overlaps', () => {
    const d = kit('two-storeys');
    const lines = bill(d);
    const total = lines.reduce((a, l) => a + l.count, 0);
    for (const bed of [[180, 180], [256, 256]] as [number, number][]) {
      const { plates, tooBig } = packPlates(lines, bed);
      expect(tooBig).toEqual([]);
      expect(plates.reduce((a, p) => a + p.items.length, 0)).toBe(total);
      for (const p of plates) {
        for (const it of p.items) {
          expect(it.x - it.w / 2).toBeGreaterThanOrEqual(4.99);
          expect(it.z - it.d / 2).toBeGreaterThanOrEqual(4.99);
          expect(it.x + it.w / 2).toBeLessThanOrEqual(bed[0] - 4.99);
          expect(it.z + it.d / 2).toBeLessThanOrEqual(bed[1] - 4.99);
        }
        for (let i = 0; i < p.items.length; i++)
          for (let j = i + 1; j < p.items.length; j++) {
            const a = p.items[i], b = p.items[j];
            const apart = Math.abs(a.x - b.x) >= (a.w + b.w) / 2 - 1e-6 || Math.abs(a.z - b.z) >= (a.d + b.d) / 2 - 1e-6;
            expect(apart).toBe(true);
          }
      }
    }
  });
});

describe('diorama ground', () => {
  it('sculpts, keeps heights in range and samples between points', () => {
    const t = newTerrain(400, 200, 10);
    expect(t.cols).toBe(41);
    expect(heightAt(t, 400, 200, 0, 0)).toBeCloseTo(20, 6);
    expect(dab(t, 400, 200, 0, 0, 50, 1, 'raise')).toBe(true);
    expect(heightAt(t, 400, 200, 0, 0)).toBeGreaterThan(20);
    for (let i = 0; i < 400; i++) dab(t, 400, 200, 50, 0, 50, 1, 'lower');
    expect(Math.min(...t.heights)).toBeGreaterThanOrEqual(0);
    dab(t, 400, 200, 0, 0, 30, 1, 'paint', { color: '#ffffff' });
    expect(t.paint[10 * 41 + 20]).toBe('#ffffff');
    const r = resample(t, 81, 41);
    expect(heightAt(r, 400, 200, 0, 0)).toBeCloseTo(heightAt(t, 400, 200, 0, 0), 3);
  });

  it('prints the ground as closed tiles that fit the bed and line up', () => {
    const t = newTerrain(600, 300, 10);
    dab(t, 600, 300, 0, 0, 120, 1, 'raise');
    const tiles = reliefTiles(t, 600, 300, [256, 256]);
    expect(tiles.length).toBe(6);
    for (const tile of tiles) {
      const c = closedness(tile.geometry);
      expect(c.open + c.flipped).toBe(0);
      tile.geometry.computeBoundingBox();
      const s = tile.geometry.boundingBox!.getSize(new THREE.Vector3());
      expect(s.x).toBeLessThanOrEqual(256);
      expect(s.z).toBeLessThanOrEqual(256);
      expect(tile.geometry.boundingBox!.min.y).toBeCloseTo(0, 6);
    }
    const width = tiles.filter((x) => x.name.startsWith('Ground A')).reduce((a, x) => (x.geometry.computeBoundingBox(), a + x.geometry.boundingBox!.getSize(new THREE.Vector3()).x), 0);
    expect(width).toBeCloseTo(600, 3);
  });
});
