import type { Meta, StoryObj } from '@storybook/react';
import { FileCity3D, type HighlightLayer } from '../components/FileCity3D';
import { createSampleCityData } from './sample-data';

/**
 * The `'outline'` render strategy: a line round a directory, of a width on the page that does not
 * thin with distance, which leaves the files under the directory as they were.
 */
const meta: Meta<typeof FileCity3D> = {
  title: 'Components/FileCity3D/DirectoryOutline',
  component: FileCity3D,
  parameters: { layout: 'fullscreen' },
};

export default meta;
type Story = StoryObj<typeof FileCity3D>;

const getCityData = createSampleCityData;

const outline = (path: string, color: string, more: Partial<HighlightLayer> = {}): HighlightLayer => ({
  id: `outline-${path}`,
  name: `Outline ${path}`,
  enabled: true,
  color,
  priority: 1,
  items: [{ path, type: 'directory', renderStrategy: 'outline' }],
  ...more,
});

/** The colour every building has when nothing highlights it: a change of colour is plain against it. */
const PLAIN = '#64748b';

const NESTED: HighlightLayer[] = [
  outline('node_modules', '#f97316', { borderWidth: 4 }),
  outline('node_modules/typescript', '#22d3ee', { borderWidth: 3 }),
  outline('node_modules/typescript/lib', '#e879f9'),
];

/**
 * Three directories, each inside the last, each with its own line: `node_modules` in orange,
 * `node_modules/typescript` in cyan, `node_modules/typescript/lib` in pink. Every building is still the plain grey it is with no layers.
 */
export const NestedDirectories: Story = {
  args: {
    cityData: getCityData(),
    height: '100vh',
    showControls: true,
    defaultBuildingColor: PLAIN,
    highlightLayers: NESTED,
  },
};

/** The same lines on a city that has not grown: they lie over the flat buildings. */
export const NestedDirectoriesFlat: Story = {
  args: {
    ...NestedDirectories.args,
    animation: { startFlat: true, autoStartDelay: null },
  },
};

const BESIDE_BORDER: HighlightLayer[] = [
  outline('src', '#22d3ee', { borderWidth: 3 }),
  {
    id: 'border-tests',
    name: 'Border tests',
    enabled: true,
    color: '#f97316',
    priority: 1,
    borderWidth: 3,
    items: [{ path: 'tests', type: 'directory', renderStrategy: 'border' }],
  },
];

/**
 * `src` with `'outline'` (cyan) beside `tests` with `'border'` (orange), with isolation off so that
 * only the two strategies differ. The outline is one line round `src`, and the files of `src` stay
 * grey like the rest of the city. The border is a thin edge on each file of `tests`, and those
 * files take their file-type colours.
 */
export const OutlineBesideBorder: Story = {
  args: {
    cityData: getCityData(),
    height: '100vh',
    showControls: true,
    defaultBuildingColor: PLAIN,
    isolationMode: 'none',
    highlightLayers: BESIDE_BORDER,
  },
};

/**
 * With `isolationMode: 'collapse'`, a layer of outlines alone isolates nothing: the city stands.
 * (Any other layer item would collapse every building it does not cover.)
 */
export const OutlineDoesNotIsolate: Story = {
  args: {
    ...NestedDirectories.args,
    isolationMode: 'collapse',
  },
};

const LIFTED: HighlightLayer[] = [outline('src', '#22d3ee', { borderWidth: 3 })];

/**
 * `directoryOutlineLift`: the line round `src` lifted off the ground. A fainter line stays where
 * it was and translucent walls join the two, in the scene with the buildings. Change the lift in
 * the controls and the line eases to its new height.
 */
export const LiftedOutline: Story = {
  args: {
    cityData: getCityData(),
    height: '100vh',
    showControls: true,
    defaultBuildingColor: PLAIN,
    highlightLayers: LIFTED,
    directoryOutlineLift: 40,
    directoryOutlineLiftDuration: 900,
  },
  argTypes: {
    directoryOutlineLift: { control: { type: 'range', min: 0, max: 120, step: 5 } },
  },
};
