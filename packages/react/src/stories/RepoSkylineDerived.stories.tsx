import React, { useMemo } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as Lucide from 'lucide-react';
import type { Meta, StoryObj } from '@storybook/react';
import { useTheme } from '@principal-ade/industry-theme';
import * as THREE from 'three';
import {
  CodeCityBuilderWithGrid,
  buildFileSystemTreeFromFileInfoList,
  deriveSkylineRepo,
  findPackageRoots,
  guessPackageIcon,
} from '@principal-ai/file-city-builder';
import type { CityData } from '@principal-ai/file-city-builder';
import type { FileInfo } from '@principal-ai/repository-abstraction';

import { FileCity3D } from '../components/FileCity3D';
import { RepoSkyline } from '../components/RepoSkyline';
import opencodeFiles from './fixtures/opencode-file-tree.json';
import { createStressTestCityData } from './stress-test-data';

// Real opencode monorepo (anomalyco/opencode @ 4f62295e44): real paths and byte sizes.
let opencodeCity: CityData | null = null;
function createOpencodeCity(): CityData {
  if (opencodeCity) return opencodeCity;
  const tree = buildFileSystemTreeFromFileInfoList(opencodeFiles as unknown as FileInfo[], 'opencode');
  opencodeCity = new CodeCityBuilderWithGrid().buildCityFromFileSystem(tree, '', {
    paddingTop: 2,
    paddingBottom: 2,
    paddingLeft: 2,
    paddingRight: 2,
    paddingInner: 1,
    paddingOuter: 3,
  });
  return opencodeCity;
}

interface SideBySideProps {
  repo: 'opencode' | 'generated';
  /** About how many blocks the skyline may spend on the repository. */
  maxBlocks: number;
  /** Which of a directory's buildings its block is as tall as: 0 the shortest, 1 the tallest. */
  heightQuantile: number;
  /** How tall the tallest block stands, as a part of the repository's shorter side. 0 keeps the city's own heights. */
  relief: number;
  contrast: number;
  /** One block for each package, with a guessed icon on its roof. */
  packages: boolean;
}

/** A Lucide icon's SVG, in a colour, for the skyline to draw on a roof. */
function iconMarkup(name: string, color: string): string {
  const all = Lucide as unknown as Record<string, React.ComponentType<{ color?: string; size?: number; strokeWidth?: number }>>;
  const Icon = all[name] ?? all.Package;
  return renderToStaticMarkup(<Icon color={color} size={96} strokeWidth={2} />);
}

function SideBySide({ repo, maxBlocks, heightQuantile, relief, contrast, packages }: SideBySideProps) {
  const { theme } = useTheme();
  const city = useMemo(() => (repo === 'opencode' ? createOpencodeCity() : createStressTestCityData(4000)), [repo]);
  const derived = useMemo(
    () =>
      deriveSkylineRepo(city, repo, {
        maxBlocks,
        heightQuantile,
        relief,
        contrast,
        packages: packages ? findPackageRoots(city).map(path => ({ path, icon: guessPackageIcon(path) })) : undefined,
      }),
    [city, repo, maxBlocks, heightQuantile, relief, contrast, packages],
  );
  const packageCount = derived.blocks.filter(block => block.icon).length;
  const icons = useMemo(() => {
    const names = new Set(derived.blocks.map(block => block.icon).filter((name): name is string => !!name));
    return Object.fromEntries([...names].map(name => [name, iconMarkup(name, theme.colors.text)]));
  }, [derived, theme]);
  const repos = useMemo(() => [derived], [derived]);
  const blockColor = useMemo(
    () => `#${new THREE.Color(theme.colors.background).lerp(new THREE.Color(theme.colors.text), 0.32).getHexString()}`,
    [theme],
  );

  const caption: React.CSSProperties = {
    position: 'absolute',
    left: theme.space[3],
    top: theme.space[3],
    padding: `${theme.space[2]}px ${theme.space[3]}px`,
    fontSize: theme.fontSizes[1],
    fontFamily: theme.fonts.monospace,
    color: theme.colors.textMuted,
    background: theme.colors.background,
    border: `1px solid ${theme.colors.border}`,
    borderRadius: theme.radii[2],
    zIndex: 1,
  };

  return (
    <div style={{ display: 'flex', width: '100vw', height: '100vh', background: theme.colors.background }}>
      <div style={{ flex: 1, position: 'relative', minWidth: 0, borderRight: `1px solid ${theme.colors.border}` }}>
        <div style={caption}>The city: {city.buildings.length.toLocaleString()} buildings</div>
        <FileCity3D cityData={city} width="100%" height="100%" />
      </div>
      <div style={{ flex: 1, position: 'relative', minWidth: 0 }}>
        <div style={caption}>
          Its skyline: {derived.blocks.length.toLocaleString()} blocks (
          {Math.round(city.buildings.length / Math.max(1, derived.blocks.length))} buildings to a block)
          {packageCount > 0 && `, ${packageCount} of them packages`}
        </div>
        <RepoSkyline
          repos={repos}
          backgroundColor={theme.colors.background}
          blockColor={blockColor}
          highlightColor={theme.colors.primary}
          icons={icons}
          cameraPose={{ height: 1.0, distance: 1.9 }}
          fog={false}
        />
      </div>
    </div>
  );
}

const meta = {
  title: 'Prototypes/RepoSkyline/Derived',
  component: SideBySide,
  parameters: { layout: 'fullscreen' },
  argTypes: {
    repo: { control: { type: 'radio' }, options: ['opencode', 'generated'] },
    maxBlocks: { control: { type: 'range', min: 10, max: 1500, step: 10 } },
    heightQuantile: { control: { type: 'range', min: 0, max: 1, step: 0.05 } },
    relief: { control: { type: 'range', min: 0, max: 1, step: 0.05 } },
    contrast: { control: { type: 'range', min: 0.5, max: 4, step: 0.1 } },
  },
  args: { repo: 'opencode', maxBlocks: 200, heightQuantile: 0.85, relief: 0.35, contrast: 3, packages: false },
} satisfies Meta<typeof SideBySide>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A real repository's city beside the skyline made from it. */
export const SideBySideOpencode: Story = {};

/** The same repository on a tighter budget. */
export const FiftyBlocks: Story = { args: { maxBlocks: 50 } };

/** And a generous one. */
export const SixHundredBlocks: Story = { args: { maxBlocks: 600 } };

/** The city's own heights, not stood up: how flat a real city is against its width. */
export const CityHeights: Story = { args: { relief: 0 } };

/**
 * A monorepo as its packages: one block each, as tall as the package is big, with a guess at
 * an icon from its name. What is in no package keeps the usual blocks, lower.
 */
export const PackageBlocks: Story = { args: { packages: true, maxBlocks: 60 } };
