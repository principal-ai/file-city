/**
 * Spike: the city rendered with deck.gl instead of three.js.
 *
 * This is an experiment, not a product component. It answers one question:
 * how far does deck.gl get us on instancing, picking and transitions with the
 * same CityData the three.js FileCity3D consumes? Both stories below take the
 * same stress-test data so they can be compared side by side.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react';
import DeckGL from '@deck.gl/react';
import {
  AmbientLight,
  COORDINATE_SYSTEM,
  DirectionalLight,
  LightingEffect,
  OrbitView,
} from '@deck.gl/core';
import { PolygonLayer, TextLayer } from '@deck.gl/layers';
import { SimpleMeshLayer } from '@deck.gl/mesh-layers';
import { CubeGeometry } from '@luma.gl/engine';
import {
  getFileConfig,
  type CityData,
  type CityDistrict,
} from '@principal-ai/file-city-builder';

import { FileCity3D, calculateBuildingHeight, rotateCameraBy } from '../components/FileCity3D';
import { createStressTestCityData } from './stress-test-data';

type RGB = [number, number, number];

const FALLBACK_COLOR: RGB = [136, 136, 136];
const MIN_HEIGHT = 0.3;
const BASE_OFFSET = 0.2;
const GROW_MS = 900;

function hexToRgb(color: string | undefined): RGB {
  if (!color || color[0] !== '#') return FALLBACK_COLOR;
  const hex =
    color.length === 4
      ? color
          .slice(1)
          .split('')
          .map(c => c + c)
          .join('')
      : color.slice(1, 7);
  const n = parseInt(hex, 16);
  if (Number.isNaN(n)) return FALLBACK_COLOR;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

const ORBIT_DEG_PER_FRAME = 0.3;

interface FrameStats {
  fps: number;
  avgMs: number;
  worstMs: number;
}

/**
 * Frame pacing measured from requestAnimationFrame intervals over a rolling
 * one-second window. Both stories use it so the numbers are comparable; it
 * reflects main-thread plus GPU pacing, capped at the display refresh rate.
 */
function useFrameStats(onFrame?: () => void): FrameStats | null {
  const [stats, setStats] = useState<FrameStats | null>(null);
  const onFrameRef = useRef(onFrame);
  onFrameRef.current = onFrame;

  useEffect(() => {
    let raf = 0;
    let last = performance.now();
    let windowStart = last;
    let frames = 0;
    let worst = 0;
    const tick = (now: number) => {
      const dt = now - last;
      last = now;
      frames += 1;
      if (dt > worst) worst = dt;
      if (now - windowStart >= 1000) {
        const elapsed = now - windowStart;
        setStats({ fps: (frames * 1000) / elapsed, avgMs: elapsed / frames, worstMs: worst });
        windowStart = now;
        frames = 0;
        worst = 0;
      }
      onFrameRef.current?.();
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  return stats;
}

function StatsPanel({ title, stats, hint }: { title: string; stats: FrameStats | null; hint?: string }) {
  return (
    <div
      data-testid="spike-stats"
      style={{
        position: 'absolute',
        top: 16,
        left: 16,
        zIndex: 10,
        padding: '10px 12px',
        borderRadius: 6,
        background: 'rgba(0, 0, 0, 0.75)',
        color: '#e2e8f0',
        fontFamily: 'monospace',
        fontSize: 14,
        lineHeight: 1.5,
        pointerEvents: 'none',
      }}
    >
      <div>{title}</div>
      <div>
        {stats
          ? `${stats.fps.toFixed(0)} fps · avg ${stats.avgMs.toFixed(1)} ms · worst ${stats.worstMs.toFixed(1)} ms`
          : 'measuring…'}
      </div>
      {hint && <div style={{ opacity: 0.7 }}>{hint}</div>}
    </div>
  );
}

interface BuildingDatum {
  path: string;
  x: number;
  y: number;
  halfWidth: number;
  halfDepth: number;
  fullHeight: number;
  color: RGB;
}

function flattenDistricts(districts: CityDistrict[], out: CityDistrict[] = []): CityDistrict[] {
  for (const d of districts) {
    out.push(d);
    if (d.children) flattenDistricts(d.children, out);
  }
  return out;
}

function DeckCity({ cityData, grown, orbit }: { cityData: CityData; grown: boolean; orbit: boolean }) {
  const [hovered, setHovered] = useState<{ path: string; x: number; y: number } | null>(null);

  const buildings = useMemo<BuildingDatum[]>(
    () =>
      cityData.buildings.map(b => ({
        path: b.path,
        x: b.position.x,
        // The city's ground plane is x/z; deck's is x/y. Negate so a top-down
        // view matches the 2D map rather than mirroring it.
        y: -b.position.z,
        halfWidth: b.dimensions[0] / 2,
        halfDepth: b.dimensions[2] / 2,
        fullHeight: calculateBuildingHeight(b),
        color: hexToRgb(b.color ?? getFileConfig(b.path).color),
      })),
    [cityData],
  );

  const districts = useMemo(() => flattenDistricts(cityData.districts), [cityData]);
  const topLevel = useMemo(() => districts.filter(d => !d.path.includes('/')), [districts]);

  const mesh = useMemo(() => new CubeGeometry(), []);
  const effects = useMemo(
    () => [
      new LightingEffect({
        ambient: new AmbientLight({ color: [255, 255, 255], intensity: 1.0 }),
        sun: new DirectionalLight({ color: [255, 255, 255], intensity: 1.0, direction: [-1, 1.5, -3] }),
      }),
    ],
    [],
  );

  const { bounds } = cityData;
  const extent = Math.max(bounds.maxX - bounds.minX, bounds.maxZ - bounds.minZ) || 1;
  const initialViewState = useMemo(
    () => ({
      target: [(bounds.minX + bounds.maxX) / 2, -(bounds.minZ + bounds.maxZ) / 2, 0] as [number, number, number],
      rotationX: 50,
      rotationOrbit: 20,
      zoom: Math.log2(500 / extent),
      minZoom: Math.log2(500 / extent) - 2,
      maxZoom: 6,
    }),
    [bounds, extent],
  );

  const [viewState, setViewState] = useState(initialViewState);
  useEffect(() => setViewState(initialViewState), [initialViewState]);
  const stats = useFrameStats(
    orbit
      ? () => setViewState(v => ({ ...v, rotationOrbit: v.rotationOrbit + ORBIT_DEG_PER_FRAME }))
      : undefined,
  );

  const heightOf = (d: BuildingDatum) => (grown ? d.fullHeight : 0) + MIN_HEIGHT;

  const layers = [
    new PolygonLayer<CityDistrict>({
      id: 'districts',
      data: districts,
      coordinateSystem: COORDINATE_SYSTEM.CARTESIAN,
      getPolygon: d => [
        [d.worldBounds.minX, -d.worldBounds.minZ],
        [d.worldBounds.maxX, -d.worldBounds.minZ],
        [d.worldBounds.maxX, -d.worldBounds.maxZ],
        [d.worldBounds.minX, -d.worldBounds.maxZ],
      ],
      filled: false,
      stroked: true,
      getLineColor: [90, 110, 140, 200],
      lineWidthUnits: 'pixels',
      getLineWidth: 1,
    }),
    new SimpleMeshLayer<BuildingDatum>({
      id: 'buildings',
      data: buildings,
      mesh,
      coordinateSystem: COORDINATE_SYSTEM.CARTESIAN,
      // CubeGeometry spans -1..1, so scale by half-extents and lift by half the height.
      getPosition: d => [d.x, d.y, heightOf(d) / 2 + BASE_OFFSET],
      getScale: d => [d.halfWidth, d.halfDepth, heightOf(d) / 2],
      getColor: d => d.color,
      material: { ambient: 0.6, diffuse: 0.5, shininess: 4, specularColor: [20, 20, 20] },
      pickable: true,
      autoHighlight: true,
      highlightColor: [255, 255, 255, 110],
      onHover: info =>
        setHovered(info.object ? { path: info.object.path, x: info.x, y: info.y } : null),
      updateTriggers: { getPosition: grown, getScale: grown },
      transitions: { getPosition: GROW_MS, getScale: GROW_MS },
    }),
    new TextLayer<CityDistrict>({
      id: 'labels',
      data: topLevel,
      coordinateSystem: COORDINATE_SYSTEM.CARTESIAN,
      getPosition: d => [
        (d.worldBounds.minX + d.worldBounds.maxX) / 2,
        -d.worldBounds.maxZ,
        0,
      ],
      getText: d => d.path,
      getSize: 16,
      getColor: [226, 232, 240],
      getPixelOffset: [0, 14],
      fontFamily: 'monospace',
      background: true,
      getBackgroundColor: [15, 23, 42, 220],
      backgroundPadding: [6, 3],
    }),
  ];

  return (
    <div style={{ position: 'relative', width: '100%', height: '100vh', background: '#0f172a' }}>
      <DeckGL
        views={new OrbitView({ orbitAxis: 'Z', fovy: 40 })}
        viewState={viewState}
        onViewStateChange={e => setViewState(e.viewState as typeof initialViewState)}
        controller={{ dragMode: 'pan', inertia: true }}
        layers={layers}
        effects={effects}
        getCursor={({ isDragging, isHovering }) =>
          isDragging ? 'grabbing' : isHovering ? 'pointer' : 'grab'
        }
      />
      <StatsPanel
        title={`deck.gl · ${buildings.length.toLocaleString()} buildings`}
        stats={stats}
        hint="drag to pan · shift-drag to rotate · scroll to zoom"
      />
      {hovered && (
        <div
          style={{
            position: 'absolute',
            left: hovered.x + 12,
            top: hovered.y + 12,
            padding: '4px 8px',
            borderRadius: 4,
            background: 'rgba(0, 0, 0, 0.85)',
            color: '#e2e8f0',
            fontFamily: 'monospace',
            fontSize: 14,
            pointerEvents: 'none',
            whiteSpace: 'nowrap',
          }}
        >
          {hovered.path}
        </div>
      )}
    </div>
  );
}

interface SpikeArgs {
  fileCount: number;
  grown: boolean;
  /** Rotate the camera every frame so frame pacing is measured under load. */
  orbit: boolean;
}

const meta: Meta<SpikeArgs> = {
  title: 'Spikes/DeckGL City',
  parameters: { layout: 'fullscreen' },
  argTypes: {
    fileCount: { control: { type: 'select' }, options: [1000, 8000, 30000, 100000] },
    grown: { control: 'boolean' },
    orbit: { control: 'boolean' },
  },
  args: { fileCount: 8000, grown: true, orbit: false },
};

export default meta;
type Story = StoryObj<SpikeArgs>;

export const DeckGL_City: Story = {
  name: 'deck.gl',
  render: ({ fileCount, grown, orbit }) => {
    const cityData = createStressTestCityData(fileCount, true);
    return <DeckCity cityData={cityData} grown={grown} orbit={orbit} />;
  },
};

type ThreeCityProps = {
  cityData: CityData;
  grown: boolean;
  orbit: boolean;
} & Pick<React.ComponentProps<typeof FileCity3D>, 'highlightLayers' | 'isolationMode'>;

function ThreeCity({ cityData, grown, orbit, highlightLayers, isolationMode }: ThreeCityProps) {
  const stats = useFrameStats(
    orbit ? () => rotateCameraBy(ORBIT_DEG_PER_FRAME, { duration: 0 }) : undefined,
  );
  return (
    <div style={{ position: 'relative', width: '100%', height: '100vh' }}>
      <FileCity3D
        cityData={cityData}
        width="100%"
        height="100%"
        isGrown={grown}
        highlightLayers={highlightLayers}
        isolationMode={isolationMode}
      />
      <StatsPanel
        title={`three.js · ${cityData.buildings.length.toLocaleString()} buildings`}
        stats={stats}
      />
    </div>
  );
}

/** The existing three.js component on the same data, for comparison. */
export const Three_Baseline: Story = {
  name: 'three.js baseline',
  render: ({ fileCount, grown, orbit }) => {
    const cityData = createStressTestCityData(fileCount, true);
    return <ThreeCity cityData={cityData} grown={grown} orbit={orbit} />;
  },
};

const COLLAPSE_LAYERS = [
  {
    id: 'focus',
    name: 'Focus',
    enabled: true,
    priority: 0,
    color: '#3b82f6',
    items: [{ path: 'src/components', type: 'directory' as const, renderStrategy: 'fill' as const }],
  },
];

/** Everything outside one directory collapsed, to check that isolation still settles. */
export const Three_Collapse: Story = {
  name: 'three.js collapse isolation',
  args: { fileCount: 1000 },
  render: ({ fileCount, grown, orbit }) => {
    const cityData = createStressTestCityData(fileCount, true);
    return (
      <ThreeCity
        cityData={cityData}
        grown={grown}
        orbit={orbit}
        highlightLayers={COLLAPSE_LAYERS}
        isolationMode="collapse"
      />
    );
  },
};
