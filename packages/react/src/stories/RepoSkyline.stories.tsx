import React, { useEffect, useMemo, useState } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { useThree } from '@react-three/fiber';
import { FileCityBotAvatar, computeBotAvatarLayout } from '@principal-ai/logo-component';
import type { BotExpression, BotLook } from '@principal-ai/logo-component';
import type { Meta, StoryObj } from '@storybook/react';
import { useTheme } from '@principal-ade/industry-theme';
import * as THREE from 'three';

import { RepoSkyline, SkylineWalker } from '../components/RepoSkyline';
import type { SkylineBlock, SkylineRepo, SkylineStats, SkylineWalkerStatus } from '../components/RepoSkyline';

// ---------------------------------------------------------------------------
// Fake repositories. Seeded, so the skyline is the same on every load.
// ---------------------------------------------------------------------------

function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const FIRST = [
  'atlas', 'beacon', 'cinder', 'delta', 'ember', 'fathom', 'granite', 'harbor', 'iris', 'juniper',
  'kestrel', 'lumen', 'meridian', 'nimbus', 'orchard', 'pylon', 'quartz', 'rivet', 'sable', 'tundra',
];
const SECOND = ['api', 'web', 'core', 'cli', 'sdk', 'worker', 'docs', 'infra', 'ui', 'gateway'];

interface Rect {
  x: number;
  z: number;
  width: number;
  depth: number;
}

/** Cuts a footprint into `count` plots, the way a treemap of directories would, leaving streets between. */
function subdivide(rect: Rect, count: number, random: () => number, out: Rect[]): void {
  if (count <= 1) {
    const street = Math.min(rect.width, rect.depth) * 0.12;
    out.push({
      x: rect.x + street,
      z: rect.z + street,
      width: rect.width - street * 2,
      depth: rect.depth - street * 2,
    });
    return;
  }
  const share = 0.35 + random() * 0.3;
  const first = Math.min(count - 1, Math.max(1, Math.round(count * share)));
  const ratio = first / count;
  if (rect.width >= rect.depth) {
    const cut = rect.width * ratio;
    subdivide({ ...rect, width: cut }, first, random, out);
    subdivide({ ...rect, x: rect.x + cut, width: rect.width - cut }, count - first, random, out);
  } else {
    const cut = rect.depth * ratio;
    subdivide({ ...rect, depth: cut }, first, random, out);
    subdivide({ ...rect, z: rect.z + cut, depth: rect.depth - cut }, count - first, random, out);
  }
}

function createFakeRepos(repoCount: number, blocksPerRepo: number): SkylineRepo[] {
  const random = seeded(51993);
  const repos: SkylineRepo[] = [];
  for (let i = 0; i < repoCount; i++) {
    // A few large repositories and many small ones.
    const scale = 0.25 + Math.pow(random(), 2.2) * 1.75;
    const blockCount = Math.max(12, Math.round(blocksPerRepo * scale));
    const side = Math.sqrt(blockCount) * 9;
    const width = side * (0.8 + random() * 0.4);
    const depth = (side * side) / width;

    const plots: Rect[] = [];
    subdivide({ x: 0, z: 0, width, depth }, blockCount, random, plots);

    // Taller toward one spot, so each repository has a centre.
    const centreX = width * (0.3 + random() * 0.4);
    const centreZ = depth * (0.3 + random() * 0.4);
    const reach = Math.max(width, depth) * 0.6;
    const blocks: SkylineBlock[] = plots.map(plot => {
      const dx = plot.x + plot.width / 2 - centreX;
      const dz = plot.z + plot.depth / 2 - centreZ;
      const near = Math.max(0, 1 - Math.hypot(dx, dz) / reach);
      const height = 6 + Math.pow(random(), 3) * 260 * (0.25 + near * near) * (0.6 + scale * 0.4);
      return { ...plot, height };
    });

    const name = `${FIRST[i % FIRST.length]}-${SECOND[Math.floor(i / FIRST.length) % SECOND.length]}`;
    repos.push({ id: name, width, depth, blocks });
  }
  return repos;
}

// ---------------------------------------------------------------------------
// The Bot's head as a block in the scene: his own avatar drawn onto its front,
// his back plate onto its back. It is a mesh like the buildings, so they pass in
// front of him and the fog takes him with distance.
// ---------------------------------------------------------------------------

/** The three colours the Bot is drawn in. They come in as props: the theme does not reach inside the canvas. */
interface BotColors {
  primary: string;
  color: string;
  background: string;
}

const FACE_PIXELS = 256;

/** One of the Bot's faces as a texture, drawn from the same SVG the page draws him with. */
function useAvatarTexture(
  colors: BotColors,
  body: string,
  face: { expression?: BotExpression; look?: BotLook; away?: boolean },
): THREE.Texture | null {
  const invalidate = useThree(state => state.invalidate);
  const [texture, setTexture] = useState<THREE.Texture | null>(null);
  const { expression, look, away } = face;

  useEffect(() => {
    let live = true;
    let made: THREE.Texture | null = null;
    const svg = renderToStaticMarkup(
      <FileCityBotAvatar {...colors} size={FACE_PIXELS} expression={expression} look={look} away={away} />,
    );
    const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
    const image = new Image();
    image.onload = () => {
      URL.revokeObjectURL(url);
      if (!live) return;
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = FACE_PIXELS;
      const context = canvas.getContext('2d')!;
      // The avatar's corners are rounded and the block's are not: the body's colour fills them.
      context.fillStyle = body;
      context.fillRect(0, 0, FACE_PIXELS, FACE_PIXELS);
      context.drawImage(image, 0, 0, FACE_PIXELS, FACE_PIXELS);
      made = new THREE.CanvasTexture(canvas);
      made.colorSpace = THREE.SRGBColorSpace;
      made.anisotropy = 4;
      setTexture(made);
      invalidate();
    };
    image.src = url;
    return () => {
      live = false;
      made?.dispose();
    };
  }, [colors, body, expression, look, away, invalidate]);

  return texture;
}

interface BotHeadProps {
  colors: BotColors;
  size: number;
  expression: BotExpression;
  look?: BotLook;
}

/**
 * The head's two shapes: the body, which is the avatar's own rounded square pulled back into a
 * solid, and the flat rounded square a face is drawn on. The body is shaded as `FileCityBotHead`
 * shades its own, lit from above: lightest on top, darkest underneath, and the turn of each corner between.
 */
function createHeadGeometry(size: number, depth: number, corner: number, body: THREE.Color, primary: THREE.Color) {
  const half = size / 2;
  const outline = new THREE.Shape();
  outline.moveTo(-half + corner, -half);
  outline.lineTo(half - corner, -half);
  outline.absarc(half - corner, -half + corner, corner, -Math.PI / 2, 0, false);
  outline.lineTo(half, half - corner);
  outline.absarc(half - corner, half - corner, corner, 0, Math.PI / 2, false);
  outline.lineTo(-half + corner, half);
  outline.absarc(-half + corner, half - corner, corner, Math.PI / 2, Math.PI, false);
  outline.lineTo(-half, -half + corner);
  outline.absarc(-half + corner, -half + corner, corner, Math.PI, Math.PI * 1.5, false);

  const solid = new THREE.ExtrudeGeometry(outline, { depth, bevelEnabled: false, curveSegments: 10 });
  solid.translate(0, 0, -depth / 2);
  const normal = solid.getAttribute('normal');
  const shade = new Float32Array(normal.count * 3);
  const tone = new THREE.Color();
  for (let i = 0; i < normal.count; i++) {
    tone.copy(body).lerp(primary, 0.26 + 0.14 * normal.getY(i));
    shade.set([tone.r, tone.g, tone.b], i * 3);
  }
  solid.setAttribute('color', new THREE.BufferAttribute(shade, 3));

  // A shape's own texture coordinates are its points: these are the face's, corner to corner.
  const plate = new THREE.ShapeGeometry(outline, 10);
  const position = plate.getAttribute('position');
  const uv = plate.getAttribute('uv');
  for (let i = 0; i < position.count; i++) {
    uv.setXY(i, position.getX(i) / size + 0.5, position.getY(i) / size + 0.5);
  }
  return { solid, plate };
}

/** Faces +Z, which is the way a walker's children are taken to face. */
function BotHead({ colors, size, expression, look }: BotHeadProps) {
  const depth = size * 0.45;
  const { solid, plate, side } = useMemo(() => {
    const layout = computeBotAvatarLayout(colors);
    const body = new THREE.Color(layout.bgColor);
    const primary = new THREE.Color(layout.primaryColor);
    return {
      // The avatar's corner is given on the 100-wide square it is drawn in.
      ...createHeadGeometry(size, depth, (layout.radius / 100) * size, body, primary),
      side: `#${body.clone().lerp(primary, 0.26).getHexString()}`,
    };
  }, [colors, size, depth]);
  useEffect(
    () => () => {
      solid.dispose();
      plate.dispose();
    },
    [solid, plate],
  );
  const front = useAvatarTexture(colors, side, { expression, look });
  const back = useAvatarTexture(colors, side, { away: true });

  if (!front || !back) return null;
  // The faces sit a hair proud of the body, so the two never fight over the same depth.
  const proud = depth / 2 + size * 0.004;
  return (
    <group>
      <mesh geometry={solid}>
        <meshBasicMaterial vertexColors />
      </mesh>
      <mesh geometry={plate} position={[0, 0, proud]}>
        <meshBasicMaterial map={front} />
      </mesh>
      <mesh geometry={plate} position={[0, 0, -proud]} rotation={[0, Math.PI, 0]}>
        <meshBasicMaterial map={back} />
      </mesh>
    </group>
  );
}

/** What his face says about what he is doing. */
const FACE_FOR: Record<SkylineWalkerStatus, { expression: BotExpression; look?: BotLook }> = {
  walking: { expression: 'neutral' },
  looking: { expression: 'happy' },
  resting: { expression: 'thinking', look: 'up-left' },
};

// ---------------------------------------------------------------------------
// The search page the skyline sits behind.
// ---------------------------------------------------------------------------

interface SkylineSearchProps {
  repoCount: number;
  blocksPerRepo: number;
  drift: boolean;
  showStats: boolean;
  /** Whether the Bot is in the scene. */
  bot: boolean;
  /** Whether he wanders while there is no search. Off, he waits and nothing is redrawn. */
  botWanders: boolean;
  /** The side of his head, in the skyline's measure. */
  botSize: number;
  /** The width of the streets between repositories. */
  gap: number;
}

function SkylineSearch({ repoCount, blocksPerRepo, drift, showStats, bot, botWanders, botSize, gap }: SkylineSearchProps) {
  const { theme } = useTheme();
  const [query, setQuery] = useState('');
  const [stats, setStats] = useState<SkylineStats | null>(null);
  const [botStatus, setBotStatus] = useState<SkylineWalkerStatus>('resting');
  // The arrow keys drive him. Held together they add up, and he takes whichever street is nearest that way.
  const [steer, setSteer] = useState<{ x: number; z: number } | null>(null);
  useEffect(() => {
    if (!bot) return;
    const WAYS: Record<string, { x: number; z: number }> = {
      ArrowLeft: { x: -1, z: 0 },
      ArrowRight: { x: 1, z: 0 },
      ArrowUp: { x: 0, z: -1 },
      ArrowDown: { x: 0, z: 1 },
    };
    const held = new Set<string>();
    const tell = () => {
      let x = 0;
      let z = 0;
      for (const key of held) {
        x += WAYS[key].x;
        z += WAYS[key].z;
      }
      setSteer(x || z ? { x, z } : null);
    };
    const down = (event: KeyboardEvent) => {
      if (!WAYS[event.key] || event.metaKey || event.ctrlKey || event.altKey) return;
      // The search box keeps the keyboard for typing: the arrows are his.
      event.preventDefault();
      if (held.has(event.key)) return;
      held.add(event.key);
      tell();
    };
    const up = (event: KeyboardEvent) => {
      if (held.delete(event.key)) tell();
    };
    const letGo = () => {
      held.clear();
      tell();
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', letGo);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', letGo);
    };
  }, [bot]);

  const botColors = useMemo<BotColors>(
    () => ({ primary: theme.colors.primary, color: theme.colors.textMuted, background: theme.colors.surface }),
    [theme],
  );

  const repos = useMemo(() => createFakeRepos(repoCount, blocksPerRepo), [repoCount, blocksPerRepo]);
  const matches = useMemo(() => {
    const text = query.trim().toLowerCase();
    return text ? repos.filter(repo => repo.id.includes(text)) : [];
  }, [repos, query]);
  const highlightedIds = useMemo(() => new Set(matches.map(repo => repo.id)), [matches]);
  // Partway from the page to its text, so the blocks show without competing with the search box.
  const blockColor = useMemo(
    () => `#${new THREE.Color(theme.colors.background).lerp(new THREE.Color(theme.colors.text), 0.32).getHexString()}`,
    [theme],
  );

  return (
    <div
      style={{
        position: 'relative',
        width: '100vw',
        height: '100vh',
        fontFamily: theme.fonts.body,
        color: theme.colors.text,
      }}
    >
      <RepoSkyline
        repos={repos}
        highlightedIds={highlightedIds}
        drift={drift}
        backgroundColor={theme.colors.background}
        blockColor={blockColor}
        highlightColor={theme.colors.primary}
        gap={gap}
        onStats={showStats ? setStats : undefined}
      >
        {bot && (
          <SkylineWalker
            destinationIds={highlightedIds}
            height={botSize * 0.9}
            wander={botWanders}
            steer={steer}
            onStatus={setBotStatus}
          >
            <BotHead colors={botColors} size={botSize} {...FACE_FOR[botStatus]} />
          </SkylineWalker>
        )}
      </RepoSkyline>

      <div
        style={{
          position: 'absolute',
          top: '22%',
          left: '50%',
          transform: 'translateX(-50%)',
          width: 'min(560px, 80vw)',
          display: 'flex',
          flexDirection: 'column',
          gap: theme.space[2],
        }}
      >
        <input
          autoFocus
          value={query}
          onChange={event => setQuery(event.target.value)}
          placeholder={bot ? 'Search, or drive him with the arrow keys' : 'Search repositories (try “atlas” or “api”)'}
          aria-label="Search repositories"
          style={{
            width: '100%',
            boxSizing: 'border-box',
            padding: `${theme.space[3]}px ${theme.space[4]}px`,
            fontSize: theme.fontSizes[3],
            fontFamily: 'inherit',
            color: theme.colors.text,
            background: theme.colors.background,
            border: `1px solid ${theme.colors.border}`,
            borderRadius: theme.radii[3],
            outline: 'none',
          }}
        />
        {query.trim() && (
          <div
            style={{
              padding: `${theme.space[2]}px ${theme.space[3]}px`,
              fontSize: theme.fontSizes[1],
              color: theme.colors.textMuted,
              background: theme.colors.background,
              border: `1px solid ${theme.colors.border}`,
              borderRadius: theme.radii[3],
            }}
          >
            {matches.length
              ? `${matches.length} of ${repos.length} repositories: ${matches
                  .slice(0, 6)
                  .map(repo => repo.id)
                  .join(', ')}${matches.length > 6 ? '…' : ''}`
              : 'No repositories match.'}
          </div>
        )}
      </div>

      {showStats && stats && (
        <div
          style={{
            position: 'absolute',
            left: theme.space[3],
            bottom: theme.space[3],
            padding: `${theme.space[2]}px ${theme.space[3]}px`,
            fontSize: theme.fontSizes[1],
            fontFamily: theme.fonts.monospace,
            color: theme.colors.textMuted,
            background: theme.colors.background,
            border: `1px solid ${theme.colors.border}`,
            borderRadius: theme.radii[2],
            whiteSpace: 'pre',
          }}
        >
          {`${stats.repos} repositories · ${stats.instances.toLocaleString()} blocks\n` +
            `${stats.drawCalls} draw call${stats.drawCalls === 1 ? '' : 's'} · ` +
            `${stats.triangles.toLocaleString()} triangles\n` +
            `${stats.framesPerSecond} frames drawn in the last second` +
            (bot ? `\nBot: ${botStatus}` : '')}
        </div>
      )}
    </div>
  );
}

const meta = {
  title: 'Prototypes/RepoSkyline',
  component: SkylineSearch,
  parameters: { layout: 'fullscreen' },
  argTypes: {
    repoCount: { control: { type: 'range', min: 10, max: 1000, step: 10 } },
    blocksPerRepo: { control: { type: 'range', min: 50, max: 1500, step: 50 } },
    botSize: { control: { type: 'range', min: 10, max: 200, step: 5 } },
    gap: { control: { type: 'range', min: 6, max: 120, step: 2 } },
  },
  args: {
    repoCount: 200,
    blocksPerRepo: 400,
    drift: false,
    showStats: true,
    bot: false,
    botWanders: true,
    botSize: 70,
    gap: 14,
  },
} satisfies Meta<typeof SkylineSearch>;

export default meta;
type Story = StoryObj<typeof meta>;

/** 200 repositories behind a search box. Nothing is redrawn until the search changes. */
export const SearchBackdrop: Story = {};

/** The same skyline turning slowly, which redraws every frame. */
export const Drifting: Story = { args: { drift: true } };

/** Five times the repositories, to see where it starts to cost. */
export const ThousandRepos: Story = { args: { repoCount: 1000, drift: true } };

/**
 * The Bot in the scene: a block with his face on it, walking the streets between repositories.
 * Search and he goes to the nearest match and looks at it. The streets are wider here so he fits.
 */
export const RoamingBot: Story = { args: { bot: true, gap: 60 } };

/** He waits where he is until a search sends him somewhere, so nothing is redrawn until then. */
export const BotWaitsForSearch: Story = { args: { bot: true, gap: 60, botWanders: false } };
