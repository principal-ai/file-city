import { useEffect, useLayoutEffect, useMemo, useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react';

import { ArchitectureMapHighlightLayers } from '../components/ArchitectureMapHighlightLayers';
import { createStressTestCityData } from './stress-test-data';

/**
 * How many times does one map draw when it mounts with its data in hand?
 *
 * A draw starts by assigning `canvas.width` (which also clears the bitmap), so
 * counting those assignments counts draws from outside the component. The time
 * of the last `fillRect` before the next assignment closes each draw, which
 * gives the main-thread time one draw costs.
 *
 * The answer should be 1. Before the fix it was 3.
 */

interface DrawRecord {
  start: number;
  end: number;
  fillRects: number;
}

interface DrawProbe {
  draws: DrawRecord[];
}

declare global {
  interface Window {
    __mapDrawProbe?: DrawProbe;
  }
}

function installProbe(): DrawProbe {
  if (window.__mapDrawProbe) return window.__mapDrawProbe;
  const probe: DrawProbe = { draws: [] };
  window.__mapDrawProbe = probe;

  const widthDescriptor = Object.getOwnPropertyDescriptor(
    HTMLCanvasElement.prototype,
    'width',
  );
  if (widthDescriptor?.set && widthDescriptor.get) {
    const setWidth = widthDescriptor.set;
    Object.defineProperty(HTMLCanvasElement.prototype, 'width', {
      ...widthDescriptor,
      set(value: number) {
        const now = performance.now();
        probe.draws.push({ start: now, end: now, fillRects: 0 });
        setWidth.call(this, value);
      },
    });
  }

  const fillRect = CanvasRenderingContext2D.prototype.fillRect;
  CanvasRenderingContext2D.prototype.fillRect = function (...args) {
    fillRect.apply(this, args);
    const current = probe.draws[probe.draws.length - 1];
    if (current) {
      current.fillRects += 1;
      current.end = performance.now();
    }
  };

  return probe;
}

function DrawCountProbe({ fileCount }: { fileCount: number }) {
  const probe = useMemo(() => installProbe(), []);
  // Built before the map mounts, so the mount is "with data in hand".
  const cityData = useMemo(() => createStressTestCityData(fileCount, true), [fileCount]);
  const [mountKey, setMountKey] = useState(0);
  const [draws, setDraws] = useState<DrawRecord[] | null>(null);

  // Layout effects run before the map's draw (a passive effect), so each mount
  // starts from an empty record.
  useLayoutEffect(() => {
    probe.draws.length = 0;
  }, [probe, mountKey, cityData]);

  useEffect(() => {
    setDraws(null);
    // Long enough for the resize observer and the 100 ms zoom debounce to land.
    const timer = setTimeout(() => setDraws(probe.draws.map(d => ({ ...d }))), 1500);
    return () => clearTimeout(timer);
  }, [probe, mountKey, cityData]);

  const total = draws?.reduce((sum, d) => sum + (d.end - d.start), 0) ?? 0;

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        height: '100vh',
        backgroundColor: '#1a1a1a',
        color: '#e5e7eb',
        fontFamily: 'system-ui, sans-serif',
        fontSize: 14,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 16, padding: 12 }}>
        <button onClick={() => setMountKey(k => k + 1)} style={{ fontSize: 14 }}>
          Mount again
        </button>
        <span>{cityData.buildings.length.toLocaleString()} buildings</span>
        <span data-testid="draw-count">
          {draws === null
            ? 'Counting…'
            : `${draws.length} ${draws.length === 1 ? 'draw' : 'draws'} on mount, ${total.toFixed(0)} ms in all`}
        </span>
        {draws?.map((d, i) => (
          <span key={i} style={{ color: '#9ca3af' }}>
            #{i + 1}: {(d.end - d.start).toFixed(0)} ms, {d.fillRects.toLocaleString()} fillRect
          </span>
        ))}
      </div>
      <div style={{ flex: 1, minHeight: 0 }}>
        <ArchitectureMapHighlightLayers
          key={mountKey}
          cityData={cityData}
          fullSize
          enableHover={false}
          showFileNames={false}
          showFileTypeIcons={false}
          isolationMode="collapse"
          maxCanvasSize={1024}
          canvasBackgroundColor="#0f1419"
        />
      </div>
    </div>
  );
}

const meta = {
  title: 'Components/ArchitectureMapHighlightLayers/Draw Count',
  component: DrawCountProbe,
  parameters: { layout: 'fullscreen' },
  argTypes: {
    fileCount: { control: { type: 'select' }, options: [1000, 8000, 20000, 40000] },
  },
} satisfies Meta<typeof DrawCountProbe>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A small city: the count is what matters here. */
export const SmallCity: Story = {
  args: { fileCount: 1000 },
};

/** About the size of the largest repository on the Knowledge Map page. */
export const LargeCity: Story = {
  args: { fileCount: 40000 },
};
