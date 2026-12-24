import type { CityData } from '@principal-ai/file-city-builder';

/** One piece of a city cut along its directories. */
export interface CityPiece {
  /** The root this piece holds, or `'(rest)'` for what no root claimed. Stable: use it as a `CitySource.id`. */
  id: string;
  /** The directory the piece was cut on; null for the rest. */
  root: string | null;
  /** The piece's buildings and districts, exactly where they stand in the whole city. */
  cityData: CityData;
  /**
   * The `positionOffset` at which this piece sits where it was in the whole city, when the whole
   * city would be drawn at the origin. Add your own offset to move the city as a whole.
   */
  home: { x: number; z: number };
}

/** The name of the piece holding everything no root claimed. */
export const REST_PIECE = '(rest)';

const under = (path: string, root: string) => path === root || path.startsWith(`${root}/`);

/**
 * Cuts one city into pieces along directory roots, without laying anything out again: every
 * building keeps the place and size it has in the whole city, so the pieces drawn at their
 * `home` offsets are the whole city, and moving a piece's offset moves it rigidly.
 *
 * That is what makes a split cheap to animate. The pieces' `cityData` never change, so a host
 * pulls a city apart by changing `positionOffset`s once (with `sourceMoveDuration` set, the
 * component eases the move itself), and hides a piece with `cityDim`. Compare
 * `buildPackageSources` + `interpolateMultiSourceCity`, which lay each package out afresh and
 * so must rebuild every city on every frame of the move.
 *
 * A root nested inside another root is cut out of the outer one. What no root claims comes back
 * as a last piece with id {@link REST_PIECE}, unless nothing is left.
 */
export function splitCityByRoots(city: CityData, roots: string[]): CityPiece[] {
  // Deepest first, so a building under two roots goes to the inner one.
  const ordered = [...new Set(roots)].sort((a, b) => b.length - a.length);
  const owner = (path: string) => ordered.find(root => under(path, root)) ?? null;
  const whole = {
    x: (city.bounds.minX + city.bounds.maxX) / 2,
    z: (city.bounds.minZ + city.bounds.maxZ) / 2,
  };

  const pieces: CityPiece[] = [];
  for (const root of roots) {
    const buildings = city.buildings.filter(b => owner(b.path) === root);
    const districts = city.districts.filter(d => owner(d.path) === root);
    if (buildings.length === 0 && districts.length === 0) continue;
    // The root's own district is its ground; without one, the ground is whatever it holds.
    const ground = districts.find(d => d.path === root)?.worldBounds;
    const bounds = ground ?? {
      minX: Math.min(...buildings.map(b => b.position.x - b.dimensions[0] / 2)),
      maxX: Math.max(...buildings.map(b => b.position.x + b.dimensions[0] / 2)),
      minZ: Math.min(...buildings.map(b => b.position.z - b.dimensions[2] / 2)),
      maxZ: Math.max(...buildings.map(b => b.position.z + b.dimensions[2] / 2)),
    };
    pieces.push({
      id: root,
      root,
      cityData: {
        ...city,
        buildings,
        districts,
        bounds,
        metadata: { ...city.metadata, totalFiles: buildings.length, totalDirectories: districts.length },
      },
      home: { x: (bounds.minX + bounds.maxX) / 2 - whole.x, z: (bounds.minZ + bounds.maxZ) / 2 - whole.z },
    });
  }

  const restBuildings = city.buildings.filter(b => owner(b.path) === null);
  const restDistricts = city.districts.filter(d => owner(d.path) === null);
  if (restBuildings.length > 0 || restDistricts.length > 0) {
    pieces.push({
      id: REST_PIECE,
      root: null,
      // The rest keeps the whole city's ground, so it stays put whatever is taken out of it.
      cityData: {
        ...city,
        buildings: restBuildings,
        districts: restDistricts,
        metadata: { ...city.metadata, totalFiles: restBuildings.length, totalDirectories: restDistricts.length },
      },
      home: { x: 0, z: 0 },
    });
  }
  return pieces;
}
