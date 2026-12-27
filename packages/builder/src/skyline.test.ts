import { describe, expect, test } from 'bun:test';

import { CodeCityBuilderWithGrid } from './CodeCityBuilderWithGrid.js';
import { buildFileSystemTreeFromFileInfoList } from './FileTreeBuilder.js';
import { getFileColor } from './config/getFileConfig.js';
import { deriveSkylineRepo, findPackageRoots, guessPackageIcon } from './skyline.js';

function cityOf(paths: string[]) {
  const files = paths.map(path => ({
    name: path.split('/').pop()!,
    path,
    relativePath: path,
    size: 400 + path.length * 90,
    extension: path.includes('.') ? `.${path.split('.').pop()}` : '',
    lastModified: new Date(0),
    isDirectory: false,
  }));
  const tree = buildFileSystemTreeFromFileInfoList(files as never, 'repo');
  return new CodeCityBuilderWithGrid().buildCityFromFileSystem(tree, '');
}

const MONOREPO = [
  'README.md',
  'package.json',
  ...['cli', 'server', 'docs'].flatMap(name => [
    `packages/${name}/package.json`,
    ...Array.from({ length: name === 'server' ? 30 : 8 }, (_, i) => `packages/${name}/src/file${i}.ts`),
  ]),
  ...Array.from({ length: 12 }, (_, i) => `scripts/task${i}.sh`),
];

describe('deriveSkylineRepo', () => {
  test('keeps every block on the repository footprint and within the number asked for', () => {
    const city = cityOf(Array.from({ length: 300 }, (_, i) => `src/area${i % 7}/part${i % 3}/file${i}.ts`));
    const repo = deriveSkylineRepo(city, 'one', { maxBlocks: 40 });
    expect(repo.blocks.length).toBeGreaterThan(10);
    expect(repo.blocks.length).toBeLessThanOrEqual(41);
    for (const block of repo.blocks) {
      expect(block.x).toBeGreaterThanOrEqual(0);
      expect(block.z).toBeGreaterThanOrEqual(0);
      expect(block.x + block.width).toBeLessThanOrEqual(repo.width + 1e-6);
      expect(block.z + block.depth).toBeLessThanOrEqual(repo.depth + 1e-6);
      expect(block.height).toBeGreaterThan(0);
    }
  });

  test('gives a monorepo one block for each package, the biggest the tallest', () => {
    const city = cityOf(MONOREPO);
    const roots = findPackageRoots(city);
    expect(roots).toEqual(['packages/cli', 'packages/docs', 'packages/server']);
    const repo = deriveSkylineRepo(city, 'mono', { maxBlocks: 6, packages: roots.map(path => ({ path })) });
    const packages = repo.blocks.filter(block => block.icon);
    expect(packages.map(block => block.icon).sort()).toEqual(['BookOpen', 'Server', 'Terminal']);
    const server = packages.find(block => block.icon === 'Server')!;
    expect(Math.max(...repo.blocks.map(block => block.height))).toBe(server.height);
  });

  test('colours a block by the kind of file there are most of in it, when asked', () => {
    const paths = [
      ...Array.from({ length: 9 }, (_, i) => `app/src/view${i}.ts`),
      'app/src/notes.md',
      'app/src/logo.png',
      ...Array.from({ length: 6 }, (_, i) => `docs/page${i}.md`),
      'docs/build.ts',
    ];
    const city = cityOf(paths);
    const plain = deriveSkylineRepo(city, 'one', { maxBlocks: 2 });
    expect(plain.blocks.every(block => block.color === undefined)).toBe(true);
    const coloured = deriveSkylineRepo(city, 'one', { maxBlocks: 2, colorByKind: true });
    const colours = new Set(coloured.blocks.map(block => block.color));
    expect(colours.has(getFileColor('a.ts'))).toBe(true);
    expect(colours.has(getFileColor('a.md'))).toBe(true);
    expect(colours.has(undefined)).toBe(false);
  });

  test('finds no packages in a repository that has only one', () => {
    expect(findPackageRoots(cityOf(['package.json', 'app/package.json', 'app/index.ts']))).toEqual([]);
  });

  test('guesses an icon from the name of the package itself before the ones above it', () => {
    expect(guessPackageIcon('packages/console/mail')).toBe('Mail');
    expect(guessPackageIcon('packages/zzz')).toBe('Package');
  });
});
