/**
 * Area visit: the city driven the way an onboarding screen drives it, with its cost measured.
 *
 * Every file is an item of a highlight layer (one layer per area). Visiting an area lays every
 * other file flat through `flatPatterns`; leaving it stands them back up over a moment, in steps.
 * A marker is projected onto the page from the city's own frames, so a slow frame shows as a
 * stutter, as it would for anything drawn over the city.
 *
 * The run is timed with the page's own animation frames: a blocked main thread shows as one long
 * gap, a slow frame loop as a high typical gap. The result is on `window.__fileCityAreaVisit`
 * for a browser runner. Keep the tab in front while it runs: a hidden tab is given no frames.
 */
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react';
import { useFrame, useThree } from '@react-three/fiber';

import { FileCity3D, calculateBuildingHeight } from '../components/FileCity3D';
import type { FlatPattern, HighlightLayer } from '../components/FileCity3D';
import { createStressTestCityData } from './stress-test-data';

const GROW = { startFlat: true, autoStartDelay: null, growDuration: 2400 };
const SCALE = 9;
const LIFT_MS = 1100;
const LIFT_STEPS = 9;
const AREA_COLORS = ['#3b82f6', '#22c55e', '#f59e0b', '#ef4444', '#a855f7', '#14b8a6', '#ec4899', '#84cc16', '#f97316', '#06b6d4', '#eab308', '#6366f1'];

/** How long each part of the run is watched, in milliseconds. */
const SETTLE_MS = GROW.growDuration + 1500;
const IDLE_MS = 1500;
const WATCH_MS = 3500;

/** What a run must stay under to pass, in milliseconds. */
const BUDGET = { longest: 50, typical: 20 };

type PhaseName = 'idle' | 'flatten' | 'standUp';
interface PhaseResult {
  /** The longest gap between two frames: a block of the main thread. */
  longest: number;
  /** The middle gap between frames, and the gap 95 in 100 frames come within. */
  typical: number;
  p95: number;
  /** Gaps over the budget for a block. */
  blocks: number;
  frames: number;
  /** The longest single task the browser reported, where it reports them: 0 if none over 50 ms. */
  longestTask: number;
}
export interface AreaVisitResult {
  fileCount: number;
  layerItems: number;
  done: boolean;
  /** The page was given too few frames while idle to be timed: the tab was not in front. */
  throttled: boolean;
  phases: Partial<Record<PhaseName, PhaseResult>>;
}

declare global {
  interface Window {
    __fileCityAreaVisit?: AreaVisitResult;
  }
}

function summarize(gaps: number[], tasks: number[]): PhaseResult {
  const sorted = [...gaps].sort((a, b) => a - b);
  const at = (share: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))] ?? 0;
  return {
    longest: sorted[sorted.length - 1] ?? 0,
    typical: at(0.5),
    p95: at(0.95),
    blocks: sorted.filter(gap => gap > BUDGET.longest).length,
    frames: sorted.length,
    longestTask: Math.max(0, ...tasks),
  };
}

/** Tells the page where a place in the city is on the canvas, whenever the city draws. */
function Follow({ to, onMove }: { to: { x: number; z: number }; onMove: (x: number, y: number) => void }) {
  const camera = useThree(state => state.camera);
  const size = useThree(state => state.size);
  const invalidate = useThree(state => state.invalidate);
  const place = useRef<{ position: typeof camera.position; getWorldPosition: (into: typeof camera.position) => typeof camera.position }>(null);
  const seen = useRef<typeof camera.position | null>(null);
  useEffect(() => {
    place.current?.position.set(to.x, 90, to.z);
    invalidate();
  }, [to, invalidate]);
  useFrame(() => {
    const at = place.current;
    if (!at) return;
    if (seen.current === null) seen.current = camera.position.clone();
    at.getWorldPosition(seen.current).project(camera);
    onMove(((seen.current.x + 1) / 2) * size.width, ((1 - seen.current.y) / 2) * size.height);
  });
  return <group ref={place as never} />;
}

/** A set standing in for a pattern: the city asks a pattern only whether it matches a path. */
const among = (set: Set<string>) => ({ test: (path: string) => set.has(path) }) as RegExp;

function AreaVisit({ fileCount, layerCount }: { fileCount: number; layerCount: number }) {
  const city = useMemo(() => createStressTestCityData(fileCount, true), [fileCount]);

  /* Areas: the files under each second-level directory, dealt out among the layers. */
  const areas = useMemo(() => {
    const byDir = new Map<string, string[]>();
    for (const building of city.buildings) {
      const dir = building.path.split('/').slice(0, 2).join('/');
      byDir.set(dir, [...(byDir.get(dir) ?? []), building.path]);
    }
    const groups = [...byDir.values()].sort((a, b) => b.length - a.length);
    const dealt: string[][] = Array.from({ length: layerCount }, () => []);
    groups.forEach((group, index) => dealt[index % layerCount]?.push(...group));
    return { layers: dealt, visited: groups[0] ?? [] };
  }, [city, layerCount]);

  const highlightLayers = useMemo<HighlightLayer[]>(
    () =>
      areas.layers
        .filter(files => files.length > 0)
        .map((files, index) => ({
          id: `area-${index}`,
          name: `Area ${index + 1}`,
          enabled: true,
          color: AREA_COLORS[index % AREA_COLORS.length] ?? '#3b82f6',
          opacity: 1,
          priority: layerCount - index,
          items: files.map(path => ({ path, type: 'file' as const, renderStrategy: 'fill' as const })),
        })),
    [areas, layerCount],
  );
  const layerItems = useMemo(() => highlightLayers.reduce((sum, layer) => sum + layer.items.length, 0), [highlightLayers]);

  const [grown, setGrown] = useState(false);
  const [sunkFiles, setSunkFiles] = useState<string[]>([]);

  /* A file that leaves the sunk set rises over a moment, in bands of similar height, in steps. */
  const sunk = useMemo(() => new Set(sunkFiles), [sunkFiles]);
  const wasSunk = useRef(sunk);
  const [lift, setLift] = useState<{ bands: { height: number; paths: Set<string> }[]; at: number } | null>(null);
  useLayoutEffect(() => {
    const rising = [...wasSunk.current].filter(path => !sunk.has(path));
    wasSunk.current = sunk;
    if (rising.length === 0) return;
    const full = new Map(city.buildings.map(building => [building.path, calculateBuildingHeight(building, 'linear', SCALE)]));
    const byBand = new Map<number, Set<string>>();
    for (const path of rising) {
      const band = Math.round(Math.log(full.get(path) ?? 2) * 5);
      byBand.set(band, (byBand.get(band) ?? new Set()).add(path));
    }
    const bands = [...byBand.entries()].map(([band, paths]) => ({ height: Math.exp(band / 5), paths }));
    setLift({ bands, at: 0 });
    const began = performance.now();
    let frame = requestAnimationFrame(function tick(now) {
      const at = Math.min((now - began) / LIFT_MS, 1);
      if (at >= 1) return setLift(null);
      setLift({ bands, at: Math.round(at * LIFT_STEPS) / LIFT_STEPS });
      frame = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(frame);
  }, [sunk, city]);
  const liftAt = lift?.at ?? 1;
  const liftBands = lift?.bands;
  const flatPatterns = useMemo<FlatPattern[]>(() => {
    const eased = 1 - (1 - liftAt) ** 3;
    return [
      { pattern: among(sunk), height: 1 },
      ...(liftBands ?? []).map(band => ({ pattern: among(band.paths), height: 1 + (band.height - 1) * eased })),
    ];
  }, [sunk, liftBands, liftAt]);

  /* The marker: over the middle of the visited area, drawn by the page where the city says it is. */
  const middle = useMemo(() => {
    const standing = new Set(areas.visited);
    let x = 0;
    let z = 0;
    let count = 0;
    for (const building of city.buildings) {
      if (!standing.has(building.path)) continue;
      x += building.position.x;
      z += building.position.z;
      count++;
    }
    return count === 0 ? { x: 0, z: 0 } : { x: x / count, z: z / count };
  }, [city, areas]);
  const marker = useRef<HTMLDivElement>(null);
  const onMove = useCallback((x: number, y: number) => {
    if (marker.current) marker.current.style.transform = `translate(${x - 7}px, ${y - 7}px)`;
  }, []);

  /* The run: grow, wait, visit the largest area, leave it. Frame gaps are kept for each part. */
  const [ready, setReady] = useState(false);
  const [run, setRun] = useState(0);
  const [status, setStatus] = useState('Waiting for the city');
  const [result, setResult] = useState<AreaVisitResult | null>(null);
  const phase = useRef<PhaseName | null>(null);
  const gaps = useRef<Record<PhaseName, number[]>>({ idle: [], flatten: [], standUp: [] });
  const tasks = useRef<Record<PhaseName, number[]>>({ idle: [], flatten: [], standUp: [] });

  useEffect(() => {
    if (typeof PerformanceObserver === 'undefined' || !PerformanceObserver.supportedEntryTypes?.includes('longtask')) return;
    const observer = new PerformanceObserver(list => {
      if (!phase.current) return;
      for (const entry of list.getEntries()) tasks.current[phase.current].push(entry.duration);
    });
    observer.observe({ entryTypes: ['longtask'] });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    let last = performance.now();
    let frame = requestAnimationFrame(function tick(now) {
      if (phase.current) gaps.current[phase.current].push(now - last);
      last = now;
      frame = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(frame);
  }, []);

  useEffect(() => {
    if (!ready) return;
    const timers: ReturnType<typeof setTimeout>[] = [];
    let when = 0;
    const after = (ms: number, step: () => void) => timers.push(setTimeout(step, (when += ms)));
    gaps.current = { idle: [], flatten: [], standUp: [] };
    tasks.current = { idle: [], flatten: [], standUp: [] };
    phase.current = null;
    const report = (done: boolean): AreaVisitResult => {
      const phases: AreaVisitResult['phases'] = {};
      for (const name of ['idle', 'flatten', 'standUp'] as const) {
        if (gaps.current[name].length > 0) phases[name] = summarize(gaps.current[name], tasks.current[name]);
      }
      const throttled = (phases.idle?.typical ?? 0) > 100;
      const next = { fileCount: city.buildings.length, layerItems, done, throttled, phases };
      window.__fileCityAreaVisit = next;
      setResult(next);
      return next;
    };
    report(false);
    setSunkFiles([]);
    setGrown(true);
    setStatus('Growing');
    after(SETTLE_MS, () => {
      phase.current = 'idle';
      setStatus('Idle');
    });
    after(IDLE_MS, () => {
      const standing = new Set(areas.visited);
      phase.current = 'flatten';
      setStatus('Visiting an area: the rest lies down');
      setSunkFiles(city.buildings.map(building => building.path).filter(path => !standing.has(path)));
    });
    after(WATCH_MS, () => {
      report(false);
      phase.current = 'standUp';
      setStatus('Leaving: the map stands back up');
      setSunkFiles([]);
    });
    after(WATCH_MS, () => {
      phase.current = null;
      setStatus('Done');
      report(true);
    });
    return () => timers.forEach(clearTimeout);
  }, [ready, run, city, areas, layerItems]);

  const cell: React.CSSProperties = { padding: '2px 10px 2px 0', textAlign: 'right' };
  const over = (value: number, budget: number): React.CSSProperties => ({ ...cell, color: value > budget ? '#f87171' : '#4ade80' });

  return (
    <div style={{ position: 'relative', width: '100%', height: '100%' }}>
      <FileCity3D
        animation={GROW}
        backgroundColor="#0f172a"
        cityData={city}
        defaultBuildingColor="#475569"
        flatPatterns={flatPatterns}
        height="100%"
        heightScaling="linear"
        highlightLayers={highlightLayers}
        isGrown={grown}
        isolationMode="none"
        linearScale={SCALE}
        onCameraReady={() => setReady(true)}
        showControls={false}
        showInfoPanel={false}
        width="100%"
      >
        <Follow onMove={onMove} to={middle} />
      </FileCity3D>
      <div
        ref={marker}
        style={{ position: 'absolute', top: 0, left: 0, width: 14, height: 14, borderRadius: 4, background: '#fff', border: '2px solid #0f172a', pointerEvents: 'none' }}
      />
      <div
        data-testid="area-visit-result"
        data-done={result?.done ? 'true' : 'false'}
        style={{ position: 'absolute', top: 12, left: 12, padding: 12, borderRadius: 6, background: 'rgba(15, 23, 42, 0.92)', color: '#e2e8f0', font: '14px/1.4 ui-monospace, monospace' }}
      >
        <div>
          {city.buildings.length.toLocaleString()} files, {layerItems.toLocaleString()} layer items in {highlightLayers.length} layers
        </div>
        <div style={{ margin: '4px 0 8px' }}>{status}</div>
        {result?.throttled ? <div style={{ margin: '0 0 8px', color: '#f87171' }}>Not timed: the tab was not in front, so it was given too few frames.</div> : null}
        <table style={{ borderCollapse: 'collapse' }}>
          <thead>
            <tr>
              <th style={{ ...cell, textAlign: 'left' }}>ms between frames</th>
              <th style={cell}>longest</th>
              <th style={cell}>typical</th>
              <th style={cell}>95 in 100</th>
              <th style={cell}>blocks</th>
              <th style={cell}>longest task</th>
            </tr>
          </thead>
          <tbody>
            {(['idle', 'flatten', 'standUp'] as const).map(name => {
              const row = result?.phases[name];
              return (
                <tr key={name}>
                  <td style={{ ...cell, textAlign: 'left' }}>{name}</td>
                  {row ? (
                    <>
                      <td style={over(row.longest, BUDGET.longest)}>{row.longest.toFixed(0)}</td>
                      <td style={over(row.typical, BUDGET.typical)}>{row.typical.toFixed(0)}</td>
                      <td style={over(row.p95, BUDGET.typical)}>{row.p95.toFixed(0)}</td>
                      <td style={over(row.blocks, 0)}>{row.blocks}</td>
                      <td style={over(row.longestTask, BUDGET.longest)}>{row.longestTask.toFixed(0)}</td>
                    </>
                  ) : (
                    <td colSpan={5} style={cell}>…</td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
        <div style={{ marginTop: 8 }}>
          Budget: longest {BUDGET.longest}, typical {BUDGET.typical}.{' '}
          <button disabled={!result?.done} onClick={() => setRun(count => count + 1)} style={{ font: 'inherit', borderRadius: 4, padding: '2px 8px' }}>
            Run again
          </button>
        </div>
      </div>
    </div>
  );
}

const meta = {
  title: 'Performance/Area Visit',
  component: AreaVisit,
  parameters: { layout: 'fullscreen' },
  decorators: [
    (Story: React.ComponentType) => (
      <div style={{ width: '100vw', height: '100vh' }}>
        <Story />
      </div>
    ),
  ],
  argTypes: {
    fileCount: { control: { type: 'number', min: 100, max: 20000, step: 100 } },
    layerCount: { control: { type: 'number', min: 1, max: 12, step: 1 } },
  },
} satisfies Meta<typeof AreaVisit>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Files2000: Story = { args: { fileCount: 2000, layerCount: 8 } };
export const Files5000: Story = { args: { fileCount: 5000, layerCount: 8 } };
export const Files10000: Story = { args: { fileCount: 10000, layerCount: 8 } };
