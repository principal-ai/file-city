import { useMemo } from 'react';
import type { Meta, StoryObj } from '@storybook/react';
import { FileCity3D } from '../components/FileCity3D';
import {
  CodeCityBuilderWithGrid,
  buildFileSystemTreeFromFileInfoList,
  type CityData,
} from '@principal-ai/file-city-builder';

/** A made-up repository with a real skyline: mostly mid-rise, a few towers. */
const FOLDERS: Array<{ dir: string; ext: string; count: number }> = [
  { dir: 'src/server/api', ext: 'ts', count: 12 },
  { dir: 'src/server/store', ext: 'ts', count: 9 },
  { dir: 'src/components', ext: 'tsx', count: 22 },
  { dir: 'src/hooks', ext: 'ts', count: 8 },
  { dir: 'src/utils', ext: 'ts', count: 10 },
  { dir: 'src/styles', ext: 'css', count: 5 },
  { dir: 'tests/unit', ext: 'test.ts', count: 9 },
  { dir: 'docs', ext: 'md', count: 6 },
  { dir: 'scripts', ext: 'js', count: 5 },
  { dir: 'packages/core/src', ext: 'ts', count: 11 },
  { dir: 'packages/cli/src', ext: 'py', count: 7 },
];

function buildCity(): CityData {
  let seed = 11;
  const random = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
  const files = FOLDERS.flatMap(({ dir, ext, count }) =>
    Array.from({ length: count }, (_, i) => {
      const name = `file${i}.${ext}`;
      const lineCount = Math.floor(120 + Math.pow(random(), 2.2) * 2400);
      return {
        name,
        path: `${dir}/${name}`,
        relativePath: `${dir}/${name}`,
        size: lineCount * 38,
        lineCount,
        extension: `.${ext.split('.').pop()}`,
        lastModified: new Date(0),
        isDirectory: false,
      };
    }),
  );
  const tree = buildFileSystemTreeFromFileInfoList(files as never, 'cinematic-city');
  return new CodeCityBuilderWithGrid().buildCityFromFileSystem(tree, '', {
    paddingTop: 2,
    paddingBottom: 2,
    paddingLeft: 2,
    paddingRight: 2,
    paddingInner: 1,
    paddingOuter: 3,
  });
}

/**
 * The cinematic look: lit buildings, soft shadows, darkened gaps and a
 * film-style tone curve, next to the city as it is normally drawn.
 */
const meta: Meta = {
  title: 'Components/FileCity3D/CinematicLook',
  parameters: { layout: 'fullscreen' },
};

export default meta;

const BACKDROP = '#14161c';

function Pane({ look, label, depthOfField }: { look: 'flat' | 'cinematic'; label: string; depthOfField?: boolean }) {
  const cityData = useMemo(() => buildCity(), []);
  return (
    <div style={{ position: 'relative', flex: 1, minWidth: 0, height: '100%', background: BACKDROP }}>
      <FileCity3D cityData={cityData} look={look} depthOfField={depthOfField} width="100%" height="100%" showControls={false} heightScaling="linear" linearScale={1} />
      <div
        style={{
          position: 'absolute',
          left: 16,
          top: 16,
          padding: '6px 10px',
          borderRadius: 6,
          background: 'rgba(0, 0, 0, 0.55)',
          color: '#ffffff',
          font: '600 14px system-ui, sans-serif',
        }}
      >
        {label}
      </div>
    </div>
  );
}

export const SideBySide: StoryObj = {
  render: () => (
    <div style={{ display: 'flex', gap: 2, width: '100vw', height: '100vh', background: '#000000' }}>
      <Pane look="flat" label="Flat" />
      <Pane look="cinematic" label="Cinematic" />
    </div>
  ),
};

export const DepthOfField: StoryObj = {
  render: () => (
    <div style={{ display: 'flex', gap: 2, width: '100vw', height: '100vh', background: '#000000' }}>
      <Pane look="cinematic" label="Cinematic" />
      <Pane look="cinematic" depthOfField label="Cinematic with depth of field" />
    </div>
  ),
};

export const Cinematic: StoryObj = {
  render: () => (
    <div style={{ display: 'flex', width: '100vw', height: '100vh' }}>
      <Pane look="cinematic" label="Cinematic" />
    </div>
  ),
};
