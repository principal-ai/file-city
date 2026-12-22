import { describe, expect, test } from 'bun:test';
import type { HighlightLayer, LayerItem } from '@principal-ai/file-city-builder';
import { getLayerMatchesForPath, isDirectoryOutlineItem, layersHighlightFiles } from './highlightLayerMatching';

/** The scan the index replaces: every item of every layer, for each path. */
function scan(path: string, layers: HighlightLayer[]) {
  const matches: { layer: HighlightLayer; item: LayerItem }[] = [];
  for (const layer of layers) {
    if (!layer.enabled) continue;
    for (const item of layer.items) {
      const isMatch =
        (item.type === 'file' && item.path === path) ||
        (item.type === 'directory' && (path === item.path || path.startsWith(item.path + '/')));
      if (isMatch) matches.push({ layer, item });
    }
  }
  return matches.sort((a, b) => (b.layer.priority ?? 0) - (a.layer.priority ?? 0));
}

function random(seed: number) {
  return () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
}

const layer = (id: string, items: LayerItem[], more: Partial<HighlightLayer> = {}): HighlightLayer => ({
  id,
  name: id,
  enabled: true,
  color: '#fff',
  items,
  ...more,
});

describe('getLayerMatchesForPath', () => {
  test('matches a file item, and a directory item for itself and what is under it', () => {
    const layers = [
      layer('files', [{ path: 'src/a.ts', type: 'file', renderStrategy: 'fill' }], { color: '#f00', opacity: 0.5, borderWidth: 3 }),
      layer('dirs', [{ path: 'src', type: 'directory' }]),
    ];
    const matches = getLayerMatchesForPath('src/a.ts', layers);
    expect(matches.map(match => match.layer.id)).toEqual(['files', 'dirs']);
    expect(matches[0]).toMatchObject({ color: '#f00', opacity: 0.5, borderWidth: 3, renderStrategy: 'fill' });
    expect(matches[1]).toMatchObject({ opacity: 1, renderStrategy: 'border' });
    expect(getLayerMatchesForPath('src', layers).map(match => match.layer.id)).toEqual(['dirs']);
    expect(getLayerMatchesForPath('srcs/a.ts', layers)).toEqual([]);
    expect(getLayerMatchesForPath('lib/src/a.ts', layers)).toEqual([]);
  });

  test('leaves out disabled layers and puts the highest priority first', () => {
    const layers = [
      layer('low', [{ path: 'a/b.ts', type: 'file' }], { priority: 1 }),
      layer('off', [{ path: 'a', type: 'directory' }], { priority: 9, enabled: false }),
      layer('high', [{ path: 'a', type: 'directory' }], { priority: 5 }),
      layer('none', [{ path: 'a/b.ts', type: 'file' }]),
    ];
    expect(getLayerMatchesForPath('a/b.ts', layers).map(match => match.layer.id)).toEqual(['high', 'low', 'none']);
  });

  test('gives what the scan of every item gives, on layers made at random', () => {
    const next = random(7);
    const pick = <T,>(from: T[]) => from[Math.floor(next() * from.length)] as T;
    const names = ['a', 'b', 'c', 'src', ''];
    const somePath = () => Array.from({ length: 1 + Math.floor(next() * 4) }, () => pick(names)).join('/');
    for (let round = 0; round < 40; round++) {
      const layers = Array.from({ length: 1 + Math.floor(next() * 5) }, (_, index) =>
        layer(
          `layer-${index}`,
          Array.from({ length: Math.floor(next() * 12) }, () => ({
            path: somePath(),
            type: pick(['file', 'directory'] as const),
            renderStrategy: pick(['fill', 'border', undefined] as const),
          })),
          { enabled: next() > 0.2, priority: pick([undefined, 0, 1, 2]) },
        ),
      );
      for (let ask = 0; ask < 60; ask++) {
        const path = somePath();
        const got = getLayerMatchesForPath(path, layers).map(match => [match.layer.id, match.item]);
        const want = scan(path, layers).map(match => [match.layer.id, match.item]);
        expect(got).toEqual(want);
      }
    }
  });

  test('a city where every file is an item of its own is matched in time that grows with its files, not their square', () => {
    const paths = Array.from({ length: 40000 }, (_, index) => `src/area${index % 40}/feature${index % 300}/file${index}.ts`);
    const layers = Array.from({ length: 8 }, (_, which) =>
      layer(
        `area-${which}`,
        paths.filter((_, index) => index % 8 === which).map(path => ({ path, type: 'file' as const, renderStrategy: 'fill' as const })),
        { priority: 8 - which },
      ),
    );
    const began = performance.now();
    let matched = 0;
    for (const path of paths) matched += getLayerMatchesForPath(path, layers).length;
    const took = performance.now() - began;
    expect(matched).toBe(paths.length);
    // The scan takes several seconds here: 1.6 billion comparisons.
    expect(took).toBeLessThan(1000);
  });
});

describe('directory outline items', () => {
  test('cover no path: not the directory, not what is under it', () => {
    const layers = [
      layer('outline', [{ path: 'src', type: 'directory', renderStrategy: 'outline' }]),
      layer('border', [{ path: 'src/ui', type: 'directory' }]),
    ];
    expect(getLayerMatchesForPath('src/a.ts', layers)).toEqual([]);
    expect(getLayerMatchesForPath('src', layers)).toEqual([]);
    expect(getLayerMatchesForPath('src/ui/b.ts', layers).map(match => match.layer.id)).toEqual(['border']);
  });

  test('are directory items only: a file item of that strategy still matches its file', () => {
    const item: LayerItem = { path: 'src/a.ts', type: 'file', renderStrategy: 'outline' };
    expect(isDirectoryOutlineItem(item)).toBe(false);
    expect(getLayerMatchesForPath('src/a.ts', [layer('file', [item])])).toHaveLength(1);
  });

  test('do not make a layer one that highlights files', () => {
    const outline: LayerItem = { path: 'src', type: 'directory', renderStrategy: 'outline' };
    expect(layersHighlightFiles([layer('outline', [outline])])).toBe(false);
    expect(layersHighlightFiles([layer('empty', [])])).toBe(false);
    expect(layersHighlightFiles([layer('mixed', [outline, { path: 'lib', type: 'directory' }])])).toBe(true);
    expect(layersHighlightFiles([layer('off', [{ path: 'lib', type: 'directory' }], { enabled: false })])).toBe(false);
  });
});
