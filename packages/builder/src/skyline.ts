/**
 * Turns a repository's city into the few blocks a skyline draws it with.
 *
 * A city has a building for every file. A skyline block stands for many: a directory, or a
 * part of one. It starts as one block for the whole repository, and the block covering the
 * most ground is divided, again and again, until there are as many as were asked for. A
 * block that is a directory with directories in it is divided into those, each on its own
 * ground in the city; one with only files is cut in two across its longer side. So the
 * streets between the big directories are the city's own, the blocks come out near one size,
 * and a part of the city with tall buildings is tall here too.
 *
 * Nothing here draws anything: it can run wherever the city data is, a server included.
 */

import { getFileColor } from './config/getFileConfig.js';
import type { CityBuilding, CityData, CityDistrict } from './types/cityData.js';

/** One box of a repository in a skyline: a directory, a part of one, or a package. Placed inside the repository's footprint. */
export interface SkylineBlock {
  /** Left edge, from the footprint's left. */
  x: number;
  /** Near edge, from the footprint's near side. */
  z: number;
  width: number;
  depth: number;
  height: number;
  /** The name of a picture drawn flat on its roof, from the icons given to the skyline. */
  icon?: string;
  /** Colour of this block alone. Falls back to its repository's, then the skyline's own. */
  color?: string;
}

/** A repository as a skyline draws it: a footprint and the blocks standing on it. */
export interface SkylineRepo {
  id: string;
  /** Footprint width the blocks sit inside. */
  width: number;
  /** Footprint depth the blocks sit inside. */
  depth: number;
  blocks: SkylineBlock[];
  /** Colour of this repository's blocks. Falls back to the skyline's own. */
  color?: string;
}

export interface DeriveSkylineOptions {
  /** How many blocks to make. A small repository makes fewer. Default 200. */
  maxBlocks?: number;
  /**
   * Which of a block's buildings it is as tall as, from 0 (the shortest) to 1 (the tallest).
   * Default 0.85: near its tall ones, without one outlier setting it.
   */
  heightQuantile?: number;
  /**
   * How tall the tallest block stands, as a part of the repository's shorter side. A city is
   * far wider than it is tall, and drawn so its skyline is nearly flat: this stands it up.
   * 0 keeps the city's own heights. Default 0.35.
   */
  relief?: number;
  /** How much the tall blocks are set apart from the short: 1 leaves them as they are. Default 3. */
  contrast?: number;
  /** How much of a block's ground is left as street round it, as a part of its shorter side. Default 0.08. */
  inset?: number;
  /**
   * The repository's packages, by the directory each is in. Each becomes one block, whatever
   * its size, with `icon` on its roof: a monorepo then reads as its packages, not its
   * directories. A package with packages inside it is left to them. The blocks asked for
   * with `maxBlocks` are spent on whatever is in no package. See {@link findPackageRoots}.
   */
  packages?: Array<{ path: string; icon?: string }>;
  /**
   * Gives each block the colour of the kind of file there are most of in it, as a city colours
   * that kind: the blocks then say what each is made of, and are near the colours of the city
   * they stand for. Kinds that share a colour are counted together. Lists of what was installed,
   * pictures, fonts and the like are not counted. Default false: a block has no colour of its own.
   */
  colorByKind?: boolean;
}

/** Files that say nothing of what a block is made of. */
const NOT_A_KIND =
  /(^|\/)(package-lock\.json|bun\.lockb?|yarn\.lock|pnpm-lock\.yaml|Cargo\.lock|go\.sum)$|\.(png|jpe?g|gif|webp|avif|ico|icns|svg|woff2?|ttf|otf|eot|mp4|mov|webm|mp3|wav|pdf|zip|gz|wasm|snap|map)$/i;

/** The colour of the kind of file there are most of among these, or none if none of them counts. */
function mainKindColor(buildings: CityBuilding[]): string | undefined {
  const counts = new Map<string, number>();
  let most: string | undefined;
  let mostCount = 0;
  for (const building of buildings) {
    if (NOT_A_KIND.test(building.path)) continue;
    const color = getFileColor(building.path);
    const count = (counts.get(color) ?? 0) + 1;
    counts.set(color, count);
    if (count > mostCount) {
      most = color;
      mostCount = count;
    }
  }
  return most;
}

/** The files that mark the directory they are in as a package. */
const MANIFESTS = new Set(['package.json', 'Cargo.toml', 'go.mod', 'pyproject.toml', 'pubspec.yaml', 'Gemfile']);

/**
 * The directories of a city that are packages: those with a manifest in them. The repository's
 * own root is not one, and a repository with a single package below its root has none worth
 * telling apart, so both give nothing.
 */
export function findPackageRoots(city: CityData): string[] {
  const roots = new Set<string>();
  for (const building of city.buildings) {
    const cut = building.path.lastIndexOf('/');
    if (cut > 0 && MANIFESTS.has(building.path.slice(cut + 1))) roots.add(building.path.slice(0, cut));
  }
  return roots.size > 1 ? [...roots].sort() : [];
}

/** What a package is likely for, from a word in its name. The first that is found in it is taken. */
const ICON_WORDS: Array<[RegExp, string]> = [
  [/doc|guide|book/, 'BookOpen'],
  [/test|spec|e2e|fixture/, 'FlaskConical'],
  [/cli|terminal|tui|shell/, 'Terminal'],
  [/desktop|electron|tauri/, 'Monitor'],
  [/mail|email/, 'Mail'],
  [/slack|discord|chat|message/, 'MessageSquare'],
  [/sql|db|database|drizzle|storage|store/, 'Database'],
  [/llm|ai|model|agent/, 'Sparkles'],
  [/stat|metric|analytic|telemetry/, 'ChartColumn'],
  [/plugin|extension|addon/, 'Puzzle'],
  [/schema|protocol|contract|types|codegen/, 'Braces'],
  [/sdk|client|connector/, 'Plug'],
  [/server|api|function|worker|backend|http/, 'Server'],
  [/infra|deploy|cloud|sst/, 'Cloud'],
  [/auth|security|enterprise/, 'Shield'],
  [/script|tool|util|shared|common/, 'Wrench'],
  [/web|site|www|console|dashboard/, 'Globe'],
  [/app|ui|component|view/, 'AppWindow'],
  [/core|kernel|engine|runtime/, 'Atom'],
];

/**
 * A guess at an icon for a package, from the name of its directory: the name of a Lucide icon.
 * `Package` when nothing in the name says what it is for.
 */
export function guessPackageIcon(path: string): string {
  const name = path.toLowerCase();
  // The package's own directory says most. Only then the ones above it.
  for (const part of [name.slice(name.lastIndexOf('/') + 1), name]) {
    for (const [word, icon] of ICON_WORDS) if (word.test(part)) return icon;
  }
  return 'Package';
}

/** A building's height as the 3D city draws it by default: by the logarithm of its lines, or of its bytes. */
function buildingHeight(building: CityBuilding): number {
  if (building.lineCount !== undefined) return 2 + Math.log10(Math.max(building.lineCount, 1)) * 12;
  if (building.size !== undefined) return 2 + Math.max(0, Math.log10(Math.max(building.size, 1)) - 2) * 12;
  return building.dimensions[1];
}

const parentOf = (path: string): string => {
  const cut = path.lastIndexOf('/');
  return cut < 0 ? '' : path.slice(0, cut);
};

interface Piece {
  /** The directory it stands for, while it is still a whole one that can be opened. */
  directory?: string;
  /** The icon of the package it is. A package is one block and is never divided. */
  icon?: string;
  buildings: CityBuilding[];
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

/** The ground a set of buildings stands on. */
function groundOf(buildings: CityBuilding[]): Pick<Piece, 'minX' | 'maxX' | 'minZ' | 'maxZ'> {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const building of buildings) {
    const [width, , depth] = building.dimensions;
    minX = Math.min(minX, building.position.x - width / 2);
    maxX = Math.max(maxX, building.position.x + width / 2);
    minZ = Math.min(minZ, building.position.z - depth / 2);
    maxZ = Math.max(maxZ, building.position.z + depth / 2);
  }
  return { minX, maxX, minZ, maxZ };
}

export function deriveSkylineRepo(city: CityData, id: string, options: DeriveSkylineOptions = {}): SkylineRepo {
  const { maxBlocks = 200, heightQuantile = 0.85, relief = 0.35, contrast = 3, inset = 0.08 } = options;

  // A package holding packages is left to them, and the directories above a package are always opened to reach it.
  const given = new Map((options.packages ?? []).filter(pack => pack.path).map(pack => [pack.path, pack]));
  const above = new Set<string>();
  for (const path of given.keys()) {
    for (let up = parentOf(path); ; up = parentOf(up)) {
      above.add(up);
      if (!up) break;
    }
  }
  const packages = new Map([...given].filter(([path]) => !above.has(path)));

  // Every directory once, whether the city lists them flat or nested.
  const districts = new Map<string, CityDistrict>();
  const gather = (list: CityDistrict[]) => {
    for (const district of list) {
      if (district.path && !districts.has(district.path)) districts.set(district.path, district);
      if (district.children) gather(district.children);
    }
  };
  gather(city.districts);

  const childrenOf = new Map<string, string[]>();
  for (const path of districts.keys()) {
    // A directory whose parent the city does not list hangs from the nearest one it does.
    let parent = parentOf(path);
    while (parent && !districts.has(parent)) parent = parentOf(parent);
    const list = childrenOf.get(parent);
    if (list) list.push(path);
    else childrenOf.set(parent, [path]);
  }

  /** A directory's directories, each on its own ground, and the files lying loose in it as one more. */
  const open = (piece: Piece): Piece[] => {
    const inside = new Map<string, Piece>();
    for (const path of childrenOf.get(piece.directory!) ?? []) {
      const pack = packages.get(path);
      inside.set(path, {
        directory: path,
        icon: pack ? pack.icon ?? guessPackageIcon(path) : undefined,
        buildings: [],
        ...districts.get(path)!.worldBounds,
      });
    }
    const loose: CityBuilding[] = [];
    for (const building of piece.buildings) {
      let directory = parentOf(building.path);
      while (directory && directory !== piece.directory && !inside.has(directory)) directory = parentOf(directory);
      const into = inside.get(directory);
      if (into) into.buildings.push(building);
      else loose.push(building);
    }
    const made = [...inside.values()].filter(part => part.buildings.length > 0);
    if (loose.length) made.push({ buildings: loose, ...groundOf(loose) });
    return made;
  };

  /** A block of files cut in two across its longer side. Each half keeps only the ground its files stand on. */
  const cut = (piece: Piece): Piece[] => {
    const wide = piece.maxX - piece.minX >= piece.maxZ - piece.minZ;
    const middle = wide ? (piece.minX + piece.maxX) / 2 : (piece.minZ + piece.maxZ) / 2;
    const near: CityBuilding[] = [];
    const far: CityBuilding[] = [];
    for (const building of piece.buildings) {
      ((wide ? building.position.x : building.position.z) < middle ? near : far).push(building);
    }
    return [near, far].filter(half => half.length > 0).map(half => ({ buildings: half, ...groundOf(half) }));
  };

  const area = (piece: Piece) => (piece.maxX - piece.minX) * (piece.maxZ - piece.minZ);
  const divides = (piece: Piece) =>
    piece.icon !== undefined ? false : piece.directory !== undefined ? true : piece.buildings.length > 1;

  let pieces: Piece[] = [{ directory: '', buildings: city.buildings, ...city.bounds }];
  // First down to every package, however many blocks that makes.
  for (;;) {
    const at = pieces.findIndex(piece => piece.icon === undefined && piece.directory !== undefined && above.has(piece.directory));
    if (at < 0) break;
    pieces.splice(at, 1, ...open(pieces[at]));
  }
  const packaged = pieces.filter(piece => piece.icon !== undefined).length;
  // A cut that leaves everything on one side makes no new block: the count of turns is bounded so that cannot go on.
  for (let turn = 0; pieces.length - packaged < maxBlocks && turn < maxBlocks * 8; turn++) {
    let largest = -1;
    for (let i = 0; i < pieces.length; i++) {
      if (divides(pieces[i]) && (largest < 0 || area(pieces[i]) > area(pieces[largest]))) largest = i;
    }
    if (largest < 0) break;
    const piece = pieces[largest];
    let parts = piece.directory !== undefined ? open(piece) : cut(piece);
    // A directory holding only files, or only one directory, is its files from here on.
    if (piece.directory !== undefined && parts.length === 1 && parts[0].directory === undefined) {
      parts = [{ buildings: parts[0].buildings, ...groundOf(parts[0].buildings) }];
    }
    pieces.splice(largest, 1, ...parts);
  }
  pieces = pieces.filter(piece => piece.buildings.length > 0);

  // A package is as tall as it is big: by how many files it holds, against the biggest. The rest,
  // which is in no package, is by its buildings and stands no more than half as tall.
  const mostFiles = Math.max(1, ...pieces.filter(piece => piece.icon !== undefined).map(piece => piece.buildings.length));
  const heights = pieces.map(piece => {
    const each = piece.buildings.map(buildingHeight).sort((a, b) => a - b);
    return each[Math.min(each.length - 1, Math.floor(heightQuantile * each.length))];
  });
  const width = city.bounds.maxX - city.bounds.minX;
  const depth = city.bounds.maxZ - city.bounds.minZ;
  const tallest = Math.max(1e-6, ...heights);
  const stand = (height: number, piece: Piece) => {
    if (relief <= 0) return height;
    const top = relief * Math.min(width, depth);
    if (piece.icon !== undefined) return top * (0.12 + 0.88 * Math.sqrt(piece.buildings.length / mostFiles));
    return Math.pow(height / tallest, contrast) * top * (packaged ? 0.5 : 1);
  };

  const blocks: SkylineBlock[] = [];
  pieces.forEach((piece, index) => {
    const across = piece.maxX - piece.minX;
    const along = piece.maxZ - piece.minZ;
    const street = Math.min(across, along) * inset;
    if (across - street * 2 <= 0 || along - street * 2 <= 0) return;
    blocks.push({
      x: piece.minX - city.bounds.minX + street,
      z: piece.minZ - city.bounds.minZ + street,
      width: across - street * 2,
      depth: along - street * 2,
      height: stand(heights[index], piece),
      icon: piece.icon,
      ...(options.colorByKind ? { color: mainKindColor(piece.buildings) } : {}),
    });
  });

  return { id, width, depth, blocks };
}
