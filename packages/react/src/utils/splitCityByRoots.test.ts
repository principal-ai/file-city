import { describe, expect, test } from 'bun:test';
import type { CityData } from '@principal-ai/file-city-builder';
import { REST_PIECE, splitCityByRoots } from './splitCityByRoots';

const building = (path: string, x: number, z: number) => ({
  path,
  position: { x, y: 0, z },
  dimensions: [2, 1, 2] as [number, number, number],
  type: 'file' as const,
});
const district = (path: string, minX: number, maxX: number, minZ: number, maxZ: number) => ({
  path,
  worldBounds: { minX, maxX, minZ, maxZ },
  fileCount: 1,
  type: 'directory' as const,
});

const city: CityData = {
  buildings: [
    building('packages/a/one.ts', 5, 5),
    building('packages/a/deep/two.ts', 8, 8),
    building('packages/b/three.ts', 25, 5),
    building('README.md', 35, 35),
  ],
  districts: [
    district('packages', 0, 30, 0, 10),
    district('packages/a', 0, 10, 0, 10),
    district('packages/a/deep', 6, 10, 6, 10),
    district('packages/b', 20, 30, 0, 10),
  ],
  bounds: { minX: 0, maxX: 40, minZ: 0, maxZ: 40 },
  metadata: { totalFiles: 4, totalDirectories: 4, analyzedAt: new Date(0), rootPath: '' },
};

describe('splitCityByRoots', () => {
  test('every building lands in exactly one piece, unmoved', () => {
    const pieces = splitCityByRoots(city, ['packages/a', 'packages/b']);
    expect(pieces.map(p => p.id)).toEqual(['packages/a', 'packages/b', REST_PIECE]);
    const all = pieces.flatMap(p => p.cityData.buildings);
    expect(all.length).toBe(city.buildings.length);
    for (const b of city.buildings) expect(all).toContain(b);
  });

  test('a piece at its home offset stands where it stood in the whole city', () => {
    const [a, b] = splitCityByRoots(city, ['packages/a', 'packages/b']);
    // The whole city is centred on (20, 20); a piece is drawn centred on its own bounds.
    expect(a.cityData.bounds).toEqual({ minX: 0, maxX: 10, minZ: 0, maxZ: 10 });
    expect(a.home).toEqual({ x: 5 - 20, z: 5 - 20 });
    expect(b.home).toEqual({ x: 25 - 20, z: 5 - 20 });
  });

  test('the rest keeps the whole ground and the directories above the roots', () => {
    const rest = splitCityByRoots(city, ['packages/a', 'packages/b']).at(-1)!;
    expect(rest.home).toEqual({ x: 0, z: 0 });
    expect(rest.cityData.bounds).toEqual(city.bounds);
    expect(rest.cityData.buildings.map(b => b.path)).toEqual(['README.md']);
    expect(rest.cityData.districts.map(d => d.path)).toEqual(['packages']);
  });

  test('a root inside another root is cut out of it', () => {
    const pieces = splitCityByRoots(city, ['packages/a', 'packages/a/deep']);
    const outer = pieces.find(p => p.id === 'packages/a')!;
    const inner = pieces.find(p => p.id === 'packages/a/deep')!;
    expect(outer.cityData.buildings.map(b => b.path)).toEqual(['packages/a/one.ts']);
    expect(inner.cityData.buildings.map(b => b.path)).toEqual(['packages/a/deep/two.ts']);
  });

  test('a root that matches nothing gives no piece, and no rest when nothing is left', () => {
    expect(splitCityByRoots(city, ['nowhere']).map(p => p.id)).toEqual([REST_PIECE]);
    const only: CityData = { ...city, buildings: [city.buildings[0]], districts: [city.districts[1]] };
    expect(splitCityByRoots(only, ['packages/a']).map(p => p.id)).toEqual(['packages/a']);
  });

  test('without a district of its own, a piece takes its ground from its buildings', () => {
    const bare: CityData = { ...city, districts: [] };
    const [a] = splitCityByRoots(bare, ['packages/a']);
    expect(a.cityData.bounds).toEqual({ minX: 4, maxX: 9, minZ: 4, maxZ: 9 });
  });
});
