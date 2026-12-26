import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as Lucide from 'lucide-react';
import type { Meta, StoryObj } from '@storybook/react';
import { useThree } from '@react-three/fiber';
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
import { RepoSkyline, useSkylineLayout } from '../components/RepoSkyline';
import type { SkylineBlock, SkylineRepo } from '../components/RepoSkyline';
import opencodeFiles from './fixtures/opencode-file-tree.json';

/**
 * Search and a repository's own page as one place. The search page is the skyline of every
 * repository; picking one does not load another page: the camera flies down to that repository,
 * the others sink away, its full city comes up where its blocks were, and the page's own furniture
 * moves rather than being replaced. The name shrinks into the corner as the start of a breadcrumb,
 * and the search box slides to the foot of the page and becomes the box the Guide is asked in.
 *
 * Only one real repository is here, so whichever is picked opens the same city.
 */

const REAL = 'anomalyco/opencode';

// The view FileCity3D opens a grown city with: this far above and in front of its middle, in
// multiples of its longer side, looking at the middle of its ground through this lens. The
// skyline's flight ends on the same, so the city comes up exactly over the blocks it replaces.
const CITY_HEIGHT = 1.1;
const CITY_DISTANCE = 1.3;
const CITY_FOV = 50;

/** Narrower than this the page is a phone's: its furniture is laid out again, in less width. */
const NARROW = 640;

function useViewport() {
  const [viewport, setViewport] = useState(() => ({ width: window.innerWidth, height: window.innerHeight }));
  useEffect(() => {
    const measure = () => setViewport({ width: window.innerWidth, height: window.innerHeight });
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, []);
  return viewport;
}

/**
 * How much further back than the city's own opening view the camera must stand for a footprint
 * to fit the width of the page. That view fits a city to the page's height, which on a tall
 * narrow page leaves its sides off the page. 1 when it fits as it is.
 *
 * The nearest edge is the widest on the page, so that is the one fitted: `pose` times `back`
 * puts the camera so the near edge, and a little room each side, is as wide as the page.
 */
function standBack(width: number, depth: number, aspect: number, pose: { height: number; distance: number }): number {
  const side = Math.max(width, depth) || 1;
  const reach = Math.hypot(pose.height, pose.distance);
  // How far along the camera's line of sight the near edge is, as: along * back - near, in sides.
  const along = (pose.height ** 2 + pose.distance ** 2) / reach;
  const near = (pose.distance * 0.5 * (depth / side)) / reach;
  const halfAcross = Math.tan((CITY_FOV * Math.PI) / 360) * aspect;
  const room = 1.06;
  return Math.max(1, ((room * 0.5 * (width / side)) / halfAcross + near) / along);
}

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

function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0xffffffff;
  };
}

const OWNERS = ['anomalyco', 'vercel', 'rails', 'django', 'getsentry', 'CopilotKit', 'earendil-works', 'excalidraw'];
const NAMES = ['atlas', 'harbor', 'lantern', 'quill', 'ember', 'cobalt', 'drift', 'meridian', 'thistle', 'onyx', 'pylon', 'saffron'];
const KINDS = ['api', 'web', 'cli', 'core', 'docs', 'sdk', 'ui'];

/** Repositories that are not real, sized against the real one so it is one among many. */
function fakeRepos(count: number, side: number): SkylineRepo[] {
  const next = random(51993);
  const repos: SkylineRepo[] = [];
  for (let i = 0; i < count; i++) {
    const width = side * (0.35 + next() * 0.9);
    const depth = side * (0.35 + next() * 0.9);
    const cells = 3 + Math.floor(next() * 6);
    const blocks: SkylineBlock[] = [];
    const cellWidth = width / cells;
    const cellDepth = depth / cells;
    for (let cx = 0; cx < cells; cx++) {
      for (let cz = 0; cz < cells; cz++) {
        if (next() < 0.18) continue;
        blocks.push({
          x: cx * cellWidth + cellWidth * 0.06,
          z: cz * cellDepth + cellDepth * 0.06,
          width: cellWidth * 0.88,
          depth: cellDepth * 0.88,
          height: Math.min(width, depth) * (0.04 + next() ** 3 * 0.4),
        });
      }
    }
    const id = `${OWNERS[i % OWNERS.length]}/${NAMES[Math.floor(next() * NAMES.length)]}-${KINDS[Math.floor(next() * KINDS.length)]}-${i}`;
    repos.push({ id, width, depth, blocks });
  }
  return repos;
}

function iconMarkup(name: string, color: string): string {
  const all = Lucide as unknown as Record<string, React.ComponentType<{ color?: string; size?: number; strokeWidth?: number }>>;
  const Icon = all[name] ?? all.Package;
  return renderToStaticMarkup(<Icon color={color} size={96} strokeWidth={2} />);
}

interface SearchToCityProps {
  repoCount: number;
  /** What is in the search box to begin with. */
  query: string;
  /** Seconds the camera takes to fly between the skyline and a repository. */
  flightSeconds: number;
  /** How high the camera stands over the repository it lands on, in multiples of its longer side. The default is the city's own. */
  focusHeight: number;
  /** And how far in front. */
  focusDistance: number;
}

type Phase = 'search' | 'flying' | 'city' | 'leaving';
/** How much of the repository landed on is drawn: its packages as blocks, or every file as a building. */
type Detail = 'packages' | 'files';

interface Pointed {
  id: string;
  /** Where the middle of its roofs is, in pixels from the skyline's top left. */
  left: number;
  top: number;
}

/**
 * Where on the page a repository of the skyline is, for a nameplate to be hung over it. It goes
 * inside the skyline, which is the only place the camera can be asked.
 */
function RoofOf({ id, onPlace }: { id: string | null; onPlace: (pointed: Pointed | null) => void }) {
  const layout = useSkylineLayout();
  const camera = useThree(state => state.camera);
  const size = useThree(state => state.size);
  useEffect(() => {
    const on = id == null ? undefined : layout.placed.find(({ repo }) => repo.id === id);
    if (!on) return onPlace(null);
    // The height most of its roofs are at, not the top of one tower.
    let ground = 0;
    let raised = 0;
    for (const block of on.repo.blocks) {
      ground += block.width * block.depth;
      raised += block.width * block.depth * block.height;
    }
    const roof = new THREE.Vector3(on.x + on.repo.width / 2, ground ? raised / ground : 0, on.z + on.repo.depth / 2);
    camera.updateMatrixWorld();
    roof.project(camera);
    onPlace({ id: on.repo.id, left: ((roof.x + 1) / 2) * size.width, top: ((1 - roof.y) / 2) * size.height });
  }, [id, layout, camera, size, onPlace]);
  return null;
}

/** How long the page's own furniture takes to move. */
const MOVE = '700ms cubic-bezier(0.4, 0, 0.2, 1)';
const LISTED = 6;

function SearchToCity({ repoCount, query: firstQuery, flightSeconds, focusHeight, focusDistance }: SearchToCityProps) {
  const { theme } = useTheme();
  const city = useMemo(() => createOpencodeCity(), []);

  const repos = useMemo(() => {
    const real = deriveSkylineRepo(city, REAL, {
      maxBlocks: 80,
      packages: findPackageRoots(city).map(path => ({ path, icon: guessPackageIcon(path) })),
    });
    const others = fakeRepos(repoCount - 1, Math.max(real.width, real.depth));
    // The real one goes among the others, not at an edge, so the flight to it crosses the skyline.
    const at = Math.floor(others.length * 0.55);
    return [...others.slice(0, at), real, ...others.slice(at)];
  }, [city, repoCount]);

  const icons = useMemo(() => {
    const names = new Set<string>();
    for (const repo of repos) for (const block of repo.blocks) if (block.icon) names.add(block.icon);
    return Object.fromEntries([...names].map(name => [name, iconMarkup(name, theme.colors.text)]));
  }, [repos, theme]);
  const blockColor = useMemo(
    () => `#${new THREE.Color(theme.colors.background).lerp(new THREE.Color(theme.colors.text), 0.3).getHexString()}`,
    [theme],
  );
  const span = useMemo(() => Math.sqrt(repos.reduce((sum, repo) => sum + repo.width * repo.depth, 0)) || 1, [repos]);

  const [query, setQuery] = useState(firstQuery);
  useEffect(() => setQuery(firstQuery), [firstQuery]);
  const [selected, setSelected] = useState<string | null>(null);
  const [phase, setPhase] = useState<Phase>('search');
  const input = useRef<HTMLInputElement>(null);
  // A repository is landed on as its blocks, which are already there. Its files are made behind
  // them once the camera has landed, unseen: the city takes a moment to settle its own camera when
  // it is first drawn, and made ahead it has settled by the time it is asked for.
  const [detail, setDetail] = useState<Detail>('packages');
  const [cityMade, setCityMade] = useState(false);
  const files = phase === 'city' && detail === 'files';
  const flatIds = useMemo(() => (files && selected ? new Set([selected]) : null), [files, selected]);
  useEffect(() => {
    if (phase === 'city') setCityMade(true);
  }, [phase]);
  const show = setDetail;

  const matches = useMemo(() => {
    const text = query.trim().toLowerCase();
    if (!text || phase !== 'search') return [];
    return repos
      .filter(repo => repo.id.toLowerCase().includes(text))
      .sort((a, b) => Number(b.id === REAL) - Number(a.id === REAL));
  }, [repos, query, phase]);

  // The result the pointer is on, or the arrow keys have reached. It points at its city: that
  // one alone stays lit, and wears its name, so the row and the place are seen to be one thing.
  const [active, setActive] = useState<string | null>(null);
  const listed = useMemo(() => matches.slice(0, LISTED), [matches]);
  const activeId = active && listed.some(repo => repo.id === active) ? active : null;
  const [pointed, setPointed] = useState<Pointed | null>(null);

  // While searching, what matches is lit, or the one result pointed at. Once one is picked it alone is, and the rest sink.
  const highlightedIds = useMemo(() => {
    if (selected && phase !== 'leaving') return new Set([selected]);
    if (activeId) return new Set([activeId]);
    return new Set(matches.map(repo => repo.id));
  }, [selected, phase, matches, activeId]);

  const open = useCallback((id: string) => {
    setActive(null);
    setSelected(id);
    setPhase('flying');
    setQuery('');
  }, []);
  const leave = useCallback(() => {
    setDetail('packages');
    setPhase(now => (now === 'search' ? now : 'leaving'));
  }, []);
  const onFlightEnd = useCallback((landedOn: string | null) => {
    if (landedOn) setPhase(now => (now === 'flying' ? 'city' : now));
    else {
      setPhase('search');
      setSelected(null);
      setCityMade(false);
      input.current?.focus();
    }
  }, []);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') leave();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [leave]);

  const inCity = phase === 'flying' || phase === 'city';

  // On a narrow page the camera stands further back, by the same amount in both views. The
  // skyline is told the pose outright. The city is not: it is given margins at its sides, which
  // it answers by standing back by one over the width left between them.
  const viewport = useViewport();
  const narrow = viewport.width < NARROW;
  const aspect = viewport.width / Math.max(1, viewport.height);
  const cityWidth = city.bounds.maxX - city.bounds.minX;
  const cityDepth = city.bounds.maxZ - city.bounds.minZ;
  const back = standBack(cityWidth, cityDepth, aspect, { height: focusHeight, distance: focusDistance });
  const citySafeArea = useMemo(() => {
    // What the city fits before any margin: its depth to the page's height, or its width to the page's.
    const fitted = Math.max(cityDepth, cityWidth / aspect);
    const between = Math.min(1, cityWidth / (aspect * back * fitted));
    const margin = (1 - between) / 2;
    return margin > 0.001 ? { left: margin, right: margin } : undefined;
  }, [cityWidth, cityDepth, aspect, back]);
  const [owner = '', name = ''] = (selected ?? '').split('/');

  const panel: React.CSSProperties = {
    background: theme.colors.background,
    border: `1px solid ${theme.colors.border}`,
    borderRadius: theme.radii[3],
  };
  const chip: React.CSSProperties = {
    ...panel,
    borderRadius: theme.radii[2],
    padding: `${theme.space[1]}px ${theme.space[2]}px`,
    fontSize: theme.fontSizes[1],
    color: theme.colors.text,
    whiteSpace: 'nowrap',
  };
  const shown = (on: boolean, delay = 0): React.CSSProperties => ({
    opacity: on ? 1 : 0,
    pointerEvents: on ? 'auto' : 'none',
    transition: `opacity 400ms ease ${on ? delay : 0}ms`,
  });

  return (
    <div
      style={{
        position: 'relative',
        width: '100vw',
        height: '100vh',
        overflow: 'hidden',
        background: theme.colors.background,
        color: theme.colors.text,
        fontFamily: theme.fonts.body,
      }}
    >
      {/* Every repository. The camera is over all of them, or over the one picked. */}
      <RepoSkyline
        repos={repos}
        highlightedIds={highlightedIds}
        flatIds={flatIds}
        gap={span / 40}
        backgroundColor={theme.colors.background}
        blockColor={blockColor}
        highlightColor={theme.colors.primary}
        highlightLift={selected ? 0 : 0.5}
        // Once landed on one the others are clutter: they fade into the background, and come back for the flight out.
        dimBrightness={phase === 'city' ? 0 : 0.35}
        transitionSeconds={0.9}
        icons={icons}
        focusId={phase === 'leaving' ? null : selected}
        focusPose={{ height: focusHeight * back, distance: focusDistance * back, fov: CITY_FOV }}
        flightSeconds={flightSeconds}
        onFlightEnd={onFlightEnd}
      >
        <RoofOf id={phase === 'search' ? activeId : null} onPlace={setPointed} />
      </RepoSkyline>

      {/* The name of the city the result pointed at is, sprung up over it. */}
      {pointed && phase === 'search' && (
        <div
          aria-hidden
          style={{
            position: 'absolute',
            left: pointed.left,
            top: pointed.top,
            transform: 'translate(-50%, -100%)',
            pointerEvents: 'none',
            zIndex: 1,
          }}
        >
          <div key={pointed.id} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
            <div
              className="plate-card"
              style={{
                ...panel,
                borderColor: theme.colors.primary,
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: theme.space[2],
                padding: theme.space[2],
                whiteSpace: 'nowrap',
              }}
            >
              <img
                src={`https://github.com/${encodeURIComponent(pointed.id.split('/')[0])}.png?size=128`}
                alt=""
                width={56}
                height={56}
                style={{ display: 'block', borderRadius: theme.radii[3], background: theme.colors.backgroundSecondary }}
              />
              <span style={{ fontSize: theme.fontSizes[2], fontWeight: 600 }}>
                <span style={{ color: theme.colors.textMuted, fontWeight: 400 }}>{pointed.id.split('/')[0]}/</span>
                {pointed.id.split('/')[1]}
              </span>
            </div>
            <div className="plate-stem" style={{ width: 2, height: 56, background: theme.colors.primary }} />
          </div>
        </div>
      )}
      <style>{`
@keyframes plate-stem { from { transform: scaleY(0); } to { transform: scaleY(1); } }
@keyframes plate-card { 0% { opacity: 0; transform: translateY(18px) scale(0.6); } 60% { opacity: 1; transform: translateY(-4px) scale(1.06); } 100% { opacity: 1; transform: translateY(0) scale(1); } }
.plate-stem { transform-origin: bottom; animation: plate-stem 280ms ease-out both; }
.plate-card { transform-origin: bottom center; animation: plate-card 480ms cubic-bezier(0.2, 0.9, 0.3, 1.2) 160ms both; }
@media (prefers-reduced-motion: reduce) { .plate-stem, .plate-card { animation: none; } }
`}</style>

      {/*
        Every file of the repository, over its blocks. It has no ground of its own colour, so the
        blocks, laid flat, show under it as the ground its buildings stand on, and the rest of the
        skyline stays around it. The same camera is on both, so nothing moves but the buildings.
      */}
      {selected && cityMade && (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            opacity: files ? 1 : 0,
            pointerEvents: files ? 'auto' : 'none',
            transition: files ? 'opacity 700ms ease 250ms' : 'opacity 300ms ease',
          }}
        >
          <FileCity3D cityData={city} width="100%" height="100%" backgroundColor="transparent" safeArea={citySafeArea} />
        </div>
      )}

      {/* The name. Over the search box it is the page's title; in a repository it is where the breadcrumb starts, and the way back. */}
      <div
        style={{
          position: 'absolute',
          left: inCity ? theme.space[3] : '50%',
          top: inCity ? theme.space[3] : '14%',
          // It is scaled from its top left corner, so it is moved back by half of the width it has once scaled, not of its own.
          transform: inCity ? 'translateX(0) scale(0.375)' : `translateX(-${narrow ? 40 : 50}%) scale(${narrow ? 0.8 : 1})`,
          transformOrigin: 'top left',
          transition: `left ${MOVE}, top ${MOVE}, transform ${MOVE}`,
          display: 'flex',
          alignItems: 'baseline',
          whiteSpace: 'nowrap',
          width: 'max-content',
          zIndex: 2,
        }}
      >
        <button
          type="button"
          onClick={leave}
          title={inCity ? 'Back to every repository' : undefined}
          style={{
            all: 'unset',
            cursor: inCity ? 'pointer' : 'default',
            fontFamily: theme.fonts.heading,
            fontSize: theme.fontSizes[7],
            fontWeight: 700,
            lineHeight: 1,
            letterSpacing: '-0.02em',
          }}
        >
          Principal <span style={{ color: theme.colors.primary }}>AI</span>
        </button>
        <span
          style={{
            ...shown(inCity, 350),
            // Beside the name, not part of its width: the name is centred by its own.
            position: 'absolute',
            left: '100%',
            bottom: 0,
            fontSize: theme.fontSizes[7],
            lineHeight: 1,
            marginLeft: theme.space[3],
            color: theme.colors.textMuted,
          }}
        >
          / <span style={{ color: theme.colors.text, fontWeight: 600 }}>{name}</span>
          {!narrow && ' / Knowledge Map'}
        </span>
      </div>

      {/* What a repository's page has in its corner. */}
      {/* On a narrow page there is no room beside the breadcrumb, so it is a row of its own under it, pushed sideways if it is too long. */}
      <div
        style={{
          ...shown(phase === 'city', 200),
          position: 'absolute',
          right: narrow ? 0 : theme.space[3],
          left: narrow ? 0 : undefined,
          top: narrow ? theme.space[3] + 36 : theme.space[3],
          padding: narrow ? `0 ${theme.space[3]}px` : undefined,
          overflowX: narrow ? 'auto' : undefined,
          display: 'flex',
          gap: theme.space[2],
          zIndex: 2,
        }}
      >
        {/* How much of it is drawn. Two squares side by side, the one in use filled. */}
        <div role="group" aria-label="Detail" style={{ ...panel, borderRadius: theme.radii[2], display: 'flex', padding: 2, gap: 2 }}>
          {(['packages', 'files'] as const).map(option => (
            <button
              key={option}
              type="button"
              aria-pressed={detail === option}
              onClick={() => show(option)}
              style={{
                all: 'unset',
                cursor: 'pointer',
                padding: `${theme.space[1]}px ${theme.space[2]}px`,
                borderRadius: theme.radii[1],
                fontSize: theme.fontSizes[1],
                color: detail === option ? theme.colors.textOnPrimary : theme.colors.text,
                background: detail === option ? theme.colors.primary : 'transparent',
                transition: 'background 200ms ease, color 200ms ease',
              }}
            >
              {option === 'packages' ? 'Packages' : 'Files'}
            </button>
          ))}
        </div>
        {/* A narrow page keeps only the switch. */}
        {!narrow && <span style={chip}>Pull requests</span>}
        {!narrow && <span style={chip}>Legend</span>}
      </div>

      {/* One box. It searches the repositories from the top of the page, and asks the Guide about one from the foot of it. */}
      <form
        role="search"
        onSubmit={event => {
          event.preventDefault();
          if (phase === 'search' && matches[0]) open(activeId ?? matches[0].id);
        }}
        style={{
          position: 'absolute',
          left: '50%',
          top: inCity ? 'calc(100% - 88px)' : 'calc(14% + 84px)',
          transform: 'translateX(-50%)',
          transition: `top ${MOVE}`,
          width: 'min(560px, calc(100vw - 32px))',
          zIndex: 2,
        }}
      >
          <div
          style={{
            ...shown(phase === 'city', 300),
            position: 'absolute',
            left: 0,
            right: 0,
            bottom: '100%',
            marginBottom: theme.space[2],
            display: 'flex',
            // Too many to sit side by side on a narrow page: they stack, the first nearest the box.
            flexDirection: narrow ? 'column-reverse' : 'row',
            alignItems: narrow ? 'flex-start' : undefined,
            justifyContent: narrow ? undefined : 'center',
            gap: theme.space[2],
          }}
        >
          <span style={chip}>What are people working on?</span>
          <span style={chip}>What is {name} for?</span>
        </div>
        <input
          ref={input}
          autoFocus
          value={query}
          onChange={event => setQuery(event.target.value)}
          onKeyDown={event => {
            // The arrow keys walk the results, and each one reached points at its city as the pointer would.
            if (phase !== 'search' || listed.length === 0 || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return;
            event.preventDefault();
            const at = listed.findIndex(repo => repo.id === activeId);
            const next = event.key === 'ArrowDown' ? (at + 1) % listed.length : (at <= 0 ? listed.length : at) - 1;
            setActive(listed[next].id);
          }}
          placeholder={inCity ? `Ask the Guide about ${name}` : 'Search repositories'}
          aria-label={inCity ? `Ask the Guide about ${name}` : 'Search repositories'}
          autoComplete="off"
          spellCheck={false}
          style={{
            ...panel,
            width: '100%',
            boxSizing: 'border-box',
            padding: theme.space[3],
            fontSize: theme.fontSizes[3],
            fontFamily: 'inherit',
            color: theme.colors.text,
            outline: 'none',
          }}
        />
        {matches.length > 0 && (
          <ul
            onMouseLeave={() => setActive(null)}
            style={{ ...panel, listStyle: 'none', margin: `${theme.space[2]}px 0 0`, padding: theme.space[1] }}
          >
            {listed.map(repo => {
              const [repoOwner, repoName] = repo.id.split('/');
              return (
                <li key={repo.id}>
                  <button
                    type="button"
                    onClick={() => open(repo.id)}
                    onMouseEnter={() => setActive(repo.id)}
                    style={{
                      background: repo.id === activeId ? theme.colors.backgroundHover : undefined,
                      all: 'unset',
                      display: 'block',
                      width: '100%',
                      boxSizing: 'border-box',
                      cursor: 'pointer',
                      padding: theme.space[2],
                      borderRadius: theme.radii[2],
                      fontSize: theme.fontSizes[2],
                    }}
                  >
                    <span style={{ color: theme.colors.textMuted }}>{repoOwner}/</span>
                    {repoName}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </form>

      {/* Not part of the page: what the prototype is doing, for whoever is reading it. A narrow page has no room for it. */}
      <div
        style={{
          display: narrow ? 'none' : undefined,
          position: 'absolute',
          left: theme.space[3],
          bottom: theme.space[3],
          fontSize: theme.fontSizes[1],
          fontFamily: theme.fonts.monospace,
          color: theme.colors.textMuted,
          zIndex: 2,
        }}
      >
        {phase}
        {selected ? ` · ${owner}/${name}` : ''}
        {phase === 'city' ? ` · ${detail}` : ''}
        {inCity ? ' · Esc or the name goes back' : ' · Enter opens the first match'}
      </div>
    </div>
  );
}

const meta = {
  title: 'Prototypes/RepoSkyline/SearchToCity',
  component: SearchToCity,
  parameters: { layout: 'fullscreen' },
  argTypes: {
    repoCount: { control: { type: 'range', min: 10, max: 300, step: 10 } },
    flightSeconds: { control: { type: 'range', min: 0.4, max: 4, step: 0.1 } },
    focusHeight: { control: { type: 'range', min: 0.3, max: 2.5, step: 0.05 } },
    focusDistance: { control: { type: 'range', min: 0.3, max: 2.5, step: 0.05 } },
  },
  args: { repoCount: 80, query: 'open', flightSeconds: 1.4, focusHeight: CITY_HEIGHT, focusDistance: CITY_DISTANCE },
} satisfies Meta<typeof SearchToCity>;

export default meta;
type Story = StoryObj<typeof meta>;

/**
 * Search, then into a repository, as one page. Press Enter on the match, or click it, and the
 * camera flies to it; Escape, or the name in the corner, flies back out.
 */
export const SearchThenCity: Story = {};

/** A slower flight, to see what each part of the page does on the way. */
export const SlowFlight: Story = { args: { flightSeconds: 3.2 } };
