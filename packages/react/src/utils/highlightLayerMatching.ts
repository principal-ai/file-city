/**
 * Which highlight-layer items cover a path.
 *
 * A city asks this for every building, and a caller may name every file as an item of its own, so
 * a scan of all items for each path costs files × items. The layers are indexed once instead, by
 * the array they come in, and each path is then looked up: file items by the path itself,
 * directory items by each directory above it.
 *
 * The index is kept for as long as the array is. A new set of layers must be a new array, as it
 * already must be for the city to redraw.
 */
import type { HighlightLayer, LayerItem, LayerRenderStrategy } from '@principal-ai/file-city-builder';

export interface LayerMatch {
  layer: HighlightLayer;
  item: LayerItem;
  color: string;
  opacity: number;
  borderWidth?: number;
  renderStrategy: LayerRenderStrategy;
}

interface IndexedMatch {
  match: LayerMatch;
  /** Where the item comes among all items of all layers, to keep that order between equals. */
  order: number;
}

interface LayerIndex {
  files: Map<string, IndexedMatch[]>;
  directories: Map<string, IndexedMatch[]>;
}

/**
 * Whether an item only asks for a line round its directory. Such an item marks the directory and
 * not the files under it, so it covers no path and does not make a layer count as highlighting.
 */
export function isDirectoryOutlineItem(item: LayerItem): boolean {
  return item.type === 'directory' && item.renderStrategy === 'outline';
}

/** Whether any enabled layer highlights files: one with an item that is more than an outline. */
export function layersHighlightFiles(layers: readonly HighlightLayer[]): boolean {
  return layers.some(layer => layer.enabled && layer.items.some(item => !isDirectoryOutlineItem(item)));
}

const NO_MATCHES: LayerMatch[] = [];
const indexes = new WeakMap<readonly HighlightLayer[], LayerIndex>();

function indexLayers(layers: readonly HighlightLayer[]): LayerIndex {
  const files = new Map<string, IndexedMatch[]>();
  const directories = new Map<string, IndexedMatch[]>();
  let order = 0;
  for (const layer of layers) {
    if (!layer.enabled) continue;
    for (const item of layer.items) {
      const into = item.type === 'file' ? files : item.type === 'directory' ? directories : null;
      if (!into || isDirectoryOutlineItem(item)) continue;
      const entry: IndexedMatch = {
        match: {
          layer,
          item,
          color: layer.color,
          opacity: layer.opacity ?? 1,
          borderWidth: layer.borderWidth,
          renderStrategy: item.renderStrategy || 'border',
        },
        order: order++,
      };
      const at = into.get(item.path);
      if (at) at.push(entry);
      else into.set(item.path, [entry]);
    }
  }
  return { files, directories };
}

/**
 * Every item that covers `path`: file items naming it, and directory items naming it or a
 * directory above it, but not those that only outline a directory. Highest layer priority first; among equals, in the order the layers give.
 */
export function getLayerMatchesForPath(path: string, layers: readonly HighlightLayer[]): LayerMatch[] {
  let index = indexes.get(layers);
  if (!index) {
    index = indexLayers(layers);
    indexes.set(layers, index);
  }

  let found: IndexedMatch[] | null = null;
  const take = (entries: IndexedMatch[] | undefined) => {
    if (entries) found = found ? found.concat(entries) : entries;
  };
  take(index.files.get(path));
  if (index.directories.size > 0) {
    take(index.directories.get(path));
    for (let slash = path.indexOf('/'); slash !== -1; slash = path.indexOf('/', slash + 1)) {
      take(index.directories.get(path.slice(0, slash)));
    }
  }
  if (!found) return NO_MATCHES.slice();

  const entries: IndexedMatch[] = found;
  if (entries.length === 1) return [entries[0].match];
  return [...entries]
    .sort((a, b) => (b.match.layer.priority ?? 0) - (a.match.layer.priority ?? 0) || a.order - b.order)
    .map(entry => entry.match);
}
