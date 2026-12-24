import { useMemo, useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react';
import { buildFileSystemTreeFromFileInfoList, CodeCityBuilderWithGrid } from '@principal-ai/file-city-builder';
import type { FileInfo } from '@principal-ai/repository-abstraction';
import { FileCity3D, type CitySource, type FileCity3DHighlightLayer } from '../components/FileCity3D';
import { REST_PIECE, splitCityByRoots } from '../utils/splitCityByRoots';

const meta: Meta = {
  title: 'Components/FileCity3D/FadeAndPieces',
  parameters: { layout: 'fullscreen' },
};
export default meta;

// --- A made-up monorepo: six packages of different sizes, and a few files that belong to none.

const PACKAGES = [
  { name: 'core', files: 140 },
  { name: 'ui', files: 90 },
  { name: 'cli', files: 60 },
  { name: 'server', files: 45 },
  { name: 'schema', files: 30 },
  { name: 'util', files: 18 },
];
const FOLDERS = ['src', 'src/model', 'src/io', 'test'];
const KINDS = ['ts', 'ts', 'ts', 'tsx', 'json', 'md'];

function fileInfo(path: string, lineCount: number): FileInfo {
  return {
    name: path.split('/').pop() || path,
    path,
    relativePath: path,
    size: lineCount * 40,
    lineCount,
    extension: `.${path.split('.').pop()}`,
    lastModified: new Date(0),
    isDirectory: false,
  } as FileInfo;
}

function monorepoFiles(): FileInfo[] {
  // Deterministic, so the city is the same on every load.
  let seed = 7;
  const random = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  const files: FileInfo[] = [];
  for (const { name, files: count } of PACKAGES) {
    for (let i = 0; i < count; i += 1) {
      const folder = FOLDERS[Math.floor(random() * FOLDERS.length)];
      const kind = KINDS[Math.floor(random() * KINDS.length)];
      files.push(fileInfo(`packages/${name}/${folder}/file${i}.${kind}`, 20 + Math.floor(random() * random() * 900)));
    }
  }
  for (const path of ['package.json', 'tsconfig.json', 'README.md', 'scripts/release.ts', 'scripts/check.ts']) {
    files.push(fileInfo(path, 40 + Math.floor(random() * 200)));
  }
  return files;
}

const ROOTS = PACKAGES.map(pkg => `packages/${pkg.name}`);

function useMonorepoCity() {
  return useMemo(() => {
    const tree = buildFileSystemTreeFromFileInfoList(monorepoFiles(), 'main');
    // One layout of the whole repository, never laid out again.
    return new CodeCityBuilderWithGrid().buildCityFromFileSystem(tree, '', {
      paddingTop: 2, paddingBottom: 2, paddingLeft: 2, paddingRight: 2, paddingInner: 1, paddingOuter: 3,
    });
  }, []);
}

const panel: React.CSSProperties = {
  position: 'absolute',
  left: 16,
  top: 16,
  display: 'flex',
  flexWrap: 'wrap',
  gap: 8,
  alignItems: 'center',
  padding: 12,
  maxWidth: 720,
  background: '#111827e6',
  border: '1px solid #334155',
  borderRadius: 8,
  color: '#e2e8f0',
  font: '14px ui-monospace, monospace',
};
const button = (on: boolean): React.CSSProperties => ({
  padding: '6px 12px',
  borderRadius: 6,
  border: `1px solid ${on ? '#38bdf8' : '#475569'}`,
  background: on ? '#0c4a6e' : '#1e293b',
  color: '#e2e8f0',
  font: 'inherit',
  cursor: 'pointer',
});

// --- 1. Fade: what is outside the highlight eases out where it stands.

function FadeScene() {
  const city = useMonorepoCity();
  const [kept, setKept] = useState<string | null>(null);
  const [opacity, setOpacity] = useState(0);
  const [mode, setMode] = useState<'fade' | 'collapse' | 'hide'>('fade');

  const layers = useMemo<FileCity3DHighlightLayer[]>(
    () =>
      kept
        ? [{ id: 'kept', name: 'kept', enabled: true, color: '#38bdf8', priority: 1, items: [{ path: kept, type: 'directory' }] }]
        : [],
    [kept],
  );

  return (
    <div style={{ height: '100vh', position: 'relative', background: '#0f172a' }}>
      <FileCity3D
        cityData={city}
        width="100%"
        height="100%"
        isGrown
        showControls={false}
        highlightLayers={layers}
        isolationMode={kept ? mode : 'none'}
        isolationOpacity={opacity}
        backgroundColor="#0f172a"
      />
      <div style={panel}>
        <span>keep</span>
        <button style={button(kept === null)} onClick={() => setKept(null)}>everything</button>
        {ROOTS.map(root => (
          <button key={root} style={button(kept === root)} onClick={() => setKept(root)}>
            {root.split('/')[1]}
          </button>
        ))}
        <span style={{ marginLeft: 8 }}>the rest</span>
        {(['fade', 'collapse', 'hide'] as const).map(m => (
          <button key={m} style={button(mode === m)} onClick={() => setMode(m)}>{m}</button>
        ))}
        <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          fades to {opacity.toFixed(2)}
          <input type="range" min={0} max={0.6} step={0.02} value={opacity} onChange={e => setOpacity(Number(e.target.value))} />
        </label>
      </div>
    </div>
  );
}

/**
 * `isolationMode="fade"`: the buildings outside the highlight ease to `isolationOpacity` where
 * they stand. Nothing is laid out again and nothing is rebuilt; switch between packages and the
 * city cross-fades. `collapse` and `hide` are here to compare against.
 */
export const Fade: StoryObj = { render: () => <FadeScene /> };

// --- 2. Pieces: one city cut along its packages, pulled apart by changing offsets once.

function PiecesScene() {
  const city = useMonorepoCity();
  const pieces = useMemo(() => splitCityByRoots(city, ROOTS), [city]);
  const [apart, setApart] = useState(false);
  const [only, setOnly] = useState<string | null>(null);
  const [duration, setDuration] = useState(1400);

  const sources = useMemo<CitySource[]>(
    () =>
      pieces.map(piece => ({
        id: piece.id,
        cityData: piece.cityData,
        // Apart, every piece is pushed out from the middle; the pieces themselves never change.
        positionOffset: apart ? { x: piece.home.x * 1.7, z: piece.home.z * 1.7 } : piece.home,
        // What no package claims goes when they part; with one package chosen, so do the others.
        cityDim: (apart && piece.id === REST_PIECE) || (only !== null && piece.id !== only) ? 0 : 1,
      })),
    [pieces, apart, only],
  );
  const focused = useMemo(() => (only ? sources.filter(s => s.id === only) : undefined), [sources, only]);

  return (
    <div style={{ height: '100vh', position: 'relative', background: '#0f172a' }}>
      <FileCity3D
        citySources={sources}
        focusedSources={focused}
        dimOpacity={0}
        sourceMoveDuration={duration}
        width="100%"
        height="100%"
        isGrown
        showControls={false}
        backgroundColor="#0f172a"
      />
      <div style={panel}>
        <button style={button(apart)} onClick={() => setApart(a => !a)}>{apart ? 'put it back' : 'take it apart'}</button>
        <span style={{ marginLeft: 8 }}>closer on</span>
        <button style={button(only === null)} onClick={() => setOnly(null)}>all</button>
        {ROOTS.map(root => (
          <button key={root} style={button(only === root)} onClick={() => setOnly(root)}>
            {root.split('/')[1]}
          </button>
        ))}
        <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          move takes {duration} ms
          <input type="range" min={0} max={3000} step={100} value={duration} onChange={e => setDuration(Number(e.target.value))} />
        </label>
      </div>
    </div>
  );
}

/**
 * `splitCityByRoots` cuts one city into rigid pieces; with `sourceMoveDuration` set, changing a
 * piece's `positionOffset` once makes the component ease it there. Taking the city apart is one
 * render, not one per frame, and "closer on" a package is a focus and a dim, with no rebuild.
 */
export const Pieces: StoryObj = { render: () => <PiecesScene /> };
