/**
 * RepoSkyline - many repositories drawn as one cheap backdrop.
 *
 * Every block of every repository is one instance of a single mesh, so the whole
 * skyline is one draw call however many repositories it holds. There are no lights,
 * shadows, edges, labels or picking. A repository's state (lit, dimmed, neither) is
 * one number in a small texture the shader reads, so lighting a search's matches
 * writes one value per repository and never touches the blocks.
 */

import React, { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import type { SkylineBlock, SkylineRepo } from '@principal-ai/file-city-builder';

export type { SkylineBlock, SkylineRepo };

export interface SkylineStats {
  repos: number;
  instances: number;
  drawCalls: number;
  triangles: number;
  /** Frames drawn in the last second. Zero while nothing moves. */
  framesPerSecond: number;
}

export interface RepoSkylineProps {
  repos: SkylineRepo[];
  /** Repositories to light. The others dim. Empty or null leaves every one as it is. */
  highlightedIds?: ReadonlySet<string> | null;
  /**
   * Repositories laid flat: lit, and their blocks sunk to plates on the ground, each still where
   * it stood. For when something finer is drawn over a repository, standing on its blocks' ground.
   */
  flatIds?: ReadonlySet<string> | null;
  /**
   * Repositories drawn in their blocks' own colours, where the blocks have them. The others are
   * in their repository's colour or the skyline's. Left out, every block with a colour has it:
   * give a set to keep a skyline of many in one colour and show only the one looked at in its own.
   */
  ownColorIds?: ReadonlySet<string> | null;
  /** Space between repositories, in the same units as their footprints. */
  gap?: number;
  backgroundColor?: string;
  blockColor?: string;
  highlightColor?: string;
  /** How bright a dimmed repository stays, 0 to 1. */
  dimBrightness?: number;
  /**
   * A lit repository keeps its blocks' own colours and is not turned the highlight's. For when
   * what is lit is one repository shown in the colours of what it is made of, with the rest
   * dimmed round it. Changed, it is eased. Default false.
   */
  keepColorWhenLit?: boolean;
  /** How much taller a lit repository stands: 0.5 is half as tall again. */
  highlightLift?: number;
  /** How far a dimmed repository sinks: 0.5 is to half its height. */
  dimSink?: number;
  /** Turns the skyline slowly. Each frame is redrawn while it does. */
  drift?: boolean;
  /** Radians a second. */
  driftSpeed?: number;
  /** Seconds a repository takes to change state. */
  transitionSeconds?: number;
  /**
   * Where the camera stands, in multiples of the skyline's longest side: how high and how far
   * back. Default is low and close, looking across the roofs: `{ height: 0.09, distance: 0.5 }`.
   */
  cameraPose?: { height: number; distance: number };
  /**
   * The repository the camera flies to and stands over, by id. Null, or an id that is not here,
   * is the whole skyline again. The first pose is taken at once; every change after is flown.
   */
  focusId?: string | null;
  /**
   * Where the camera stands over the repository it is on, in multiples of that repository's
   * longer side. Default `{ height: 1.0, distance: 1.1 }`: above and in front, looking down at it.
   * `fov` is the lens it has there, in degrees, changed on the way: give the pose and lens of
   * another view of the same repository and the flight ends on exactly that view.
   *
   * Two more for a view that is not this canvas's own. `shift` moves the camera and what it looks
   * at together, toward the viewer, in the same multiples: a view that looks past the middle of the
   * repository. `frame` is for a view in a smaller frame than this canvas, one that starts `top`
   * pixels down it and ends `bottom` pixels from its foot: the pose is drawn as that frame has it,
   * with this canvas showing what is around the frame.
   */
  focusPose?: { height: number; distance: number; fov?: number; shift?: number; frame?: { top?: number; bottom?: number } };
  /** Seconds a flight takes. Default 1.4. */
  flightSeconds?: number;
  /** Told when a flight lands, with the repository landed on, or null for the whole skyline. */
  onFlightEnd?: (focusId: string | null) => void;
  /** Fades the far repositories into the background. Default true. */
  fog?: boolean;
  /**
   * The pictures blocks name with `icon`, each as an SVG's markup, drawn in the colour it is to
   * show in. They are packed into one texture and every roof's picture is one more draw call
   * between them. A block naming a picture that is not here has a bare roof.
   */
  icons?: Record<string, string>;
  onStats?: (stats: SkylineStats) => void;
  /**
   * Drawn in the scene with the blocks, in the skyline's own measure: something that
   * walks its streets, say. They read the layout with {@link useSkylineLayout}.
   */
  children?: React.ReactNode;
  width?: number | string;
  height?: number | string;
  className?: string;
  style?: React.CSSProperties;
}

export interface SkylinePoint {
  x: number;
  z: number;
}

export interface PlacedRepo {
  repo: SkylineRepo;
  x: number;
  z: number;
  /** Where to stand on the street in front of it, and the crossing that street is reached from. */
  front: SkylinePoint & { node: number };
}

/** The gaps between repositories, as crossings and the stretches of street that join them. */
export interface SkylineStreets {
  nodes: SkylinePoint[];
  /** For each crossing, the crossings a street leads to from it. */
  links: number[][];
}

export interface SkylineLayout {
  placed: PlacedRepo[];
  streets: SkylineStreets;
  /** Longest side of the ground the repositories cover. */
  size: number;
  instances: number;
  tallest: number;
}

/** The lens the whole skyline is seen through, in degrees. */
const SKYLINE_FOV = 38;

const SkylineLayoutContext = createContext<SkylineLayout | null>(null);

/** The layout of the skyline this is drawn in. For the children of {@link RepoSkyline}. */
export function useSkylineLayout(): SkylineLayout {
  const layout = useContext(SkylineLayoutContext);
  if (!layout) throw new Error('useSkylineLayout is for the children of RepoSkyline');
  return layout;
}

/** The shortest way along the streets from one crossing to another, both ends included. */
export function findStreetPath(streets: SkylineStreets, from: number, to: number): number[] {
  const { nodes, links } = streets;
  const cost = new Float64Array(nodes.length).fill(Infinity);
  const before = new Int32Array(nodes.length).fill(-1);
  const done = new Uint8Array(nodes.length);
  cost[from] = 0;
  for (;;) {
    let at = -1;
    for (let i = 0; i < nodes.length; i++) if (!done[i] && (at < 0 || cost[i] < cost[at])) at = i;
    if (at < 0 || cost[at] === Infinity || at === to) break;
    done[at] = 1;
    for (const next of links[at]) {
      const through = cost[at] + Math.hypot(nodes[next].x - nodes[at].x, nodes[next].z - nodes[at].z);
      if (through < cost[next]) {
        cost[next] = through;
        before[next] = at;
      }
    }
  }
  if (cost[to] === Infinity) return [from];
  const path = [to];
  while (path[0] !== from) path.unshift(before[path[0]]);
  return path;
}

/** Lays the repositories out in rows, the whole centred on the origin. */
export function layoutSkyline(repos: SkylineRepo[], gap: number): SkylineLayout {
  const area = repos.reduce((sum, repo) => sum + (repo.width + gap) * (repo.depth + gap), 0);
  const rowWidth = Math.max(Math.sqrt(area) * 1.15, ...repos.map(repo => repo.width));

  const rows: Array<{ members: SkylineRepo[]; width: number; depth: number }> = [];
  let row = { members: [] as SkylineRepo[], width: 0, depth: 0 };
  for (const repo of repos) {
    const widthWith = row.width + (row.members.length ? gap : 0) + repo.width;
    if (row.members.length && widthWith > rowWidth) {
      rows.push(row);
      row = { members: [], width: 0, depth: 0 };
    }
    row.width += (row.members.length ? gap : 0) + repo.width;
    row.depth = Math.max(row.depth, repo.depth);
    row.members.push(repo);
  }
  if (row.members.length) rows.push(row);

  const totalDepth = rows.reduce((sum, r) => sum + r.depth, 0) + gap * Math.max(0, rows.length - 1);
  const totalWidth = Math.max(0, ...rows.map(r => r.width));

  // A street runs along the front and the back of every row, and an alley between each two
  // repositories of a row joins the street behind it to the one in front.
  const nodes: SkylinePoint[] = [];
  const links: number[][] = [];
  const onStreet: number[][] = rows.map(() => []);
  onStreet.push([]);
  const crossing = (street: number, x: number, streetZ: number): number => {
    nodes.push({ x, z: streetZ });
    links.push([]);
    onStreet[street].push(nodes.length - 1);
    return nodes.length - 1;
  };
  const join = (a: number, b: number) => {
    if (a === b || links[a].includes(b)) return;
    links[a].push(b);
    links[b].push(a);
  };

  const placed: PlacedRepo[] = [];
  let instances = 0;
  let tallest = 0;
  let z = -totalDepth / 2;
  rows.forEach((r, rowAt) => {
    const behind = z - gap / 2;
    const inFront = z + r.depth + gap / 2;
    let x = -r.width / 2;
    let alley = crossing(rowAt + 1, x - gap / 2, inFront);
    join(crossing(rowAt, x - gap / 2, behind), alley);
    for (const repo of r.members) {
      placed.push({
        repo,
        x,
        z: z + (r.depth - repo.depth) / 2,
        front: { x: x + repo.width / 2, z: inFront, node: alley },
      });
      x += repo.width + gap;
      alley = crossing(rowAt + 1, x - gap / 2, inFront);
      join(crossing(rowAt, x - gap / 2, behind), alley);
      instances += repo.blocks.length;
      for (const block of repo.blocks) tallest = Math.max(tallest, block.height);
    }
    z += r.depth + gap;
  });
  for (const street of onStreet) {
    street.sort((a, b) => nodes[a].x - nodes[b].x);
    for (let i = 1; i < street.length; i++) join(street[i - 1], street[i]);
  }

  return {
    placed,
    streets: { nodes, links },
    size: Math.max(totalWidth, totalDepth, 1),
    instances,
    tallest,
  };
}

/**
 * A unit box standing on the ground, with its shading painted on: the roof brightest,
 * each wall a little darker and darker again toward its foot. That stands in for lights.
 */
function createBlockGeometry(): THREE.BufferGeometry {
  const geometry = new THREE.BoxGeometry(1, 1, 1);
  geometry.translate(0, 0.5, 0);
  const position = geometry.getAttribute('position');
  const normal = geometry.getAttribute('normal');
  const shade = new Float32Array(position.count * 3);
  for (let i = 0; i < position.count; i++) {
    const ny = normal.getY(i);
    const nx = Math.abs(normal.getX(i));
    let value: number;
    if (ny > 0.5) value = 1;
    else if (ny < -0.5) value = 0.3;
    else value = (nx > 0.5 ? 0.74 : 0.58) * (position.getY(i) > 0.5 ? 1 : 0.62);
    shade[i * 3] = shade[i * 3 + 1] = shade[i * 3 + 2] = value;
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(shade, 3));
  return geometry;
}

interface SkylineUniforms {
  uRepoState: { value: THREE.DataTexture | null };
  uHighlight: { value: THREE.Color };
  uBackground: { value: THREE.Color };
  uDim: { value: number };
  uKeep: { value: number };
  uLift: { value: number };
  uSink: { value: number };
}

function createBlockMaterial(uniforms: SkylineUniforms): THREE.MeshBasicMaterial {
  const material = new THREE.MeshBasicMaterial({ vertexColors: true });
  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute float aRepo;
        uniform sampler2D uRepoState;
        uniform vec3 uHighlight;
        uniform vec3 uBackground;
        uniform float uDim;
        uniform float uKeep;
        uniform float uLift;
        uniform float uSink;`,
      )
      .replace(
        '#include <color_vertex>',
        `#include <color_vertex>
        // -1 dimmed, 0 as it is, 1 lit, 2 lit and laid flat.
        float repoState = texelFetch(uRepoState, ivec2(int(aRepo + 0.5), 0), 0).r;
        float repoLit = clamp(repoState, 0.0, 1.0);
        float repoFlat = clamp(repoState - 1.0, 0.0, 1.0);
        float repoDimmed = max(-repoState, 0.0);
        // Laid flat it is ground for something else to stand on, so it gives up half its colour.
        // Dimmed, it goes toward what is behind it, so at nothing it is gone and not a black shape.
        // Lit, it is the highlight's colour, or its own left as it is when that is what is kept.
        vColor.rgb = mix(mix(uBackground, vColor.rgb, mix(1.0, uDim, repoDimmed)), mix(uHighlight * color.rgb, vColor.rgb, uKeep), repoLit * (1.0 - 0.5 * repoFlat));`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        transformed.y *= (1.0 + uLift * repoLit - uSink * repoDimmed) * mix(1.0, 0.012, repoFlat);`,
      );
  };
  return material;
}

const ICON_PIXELS = 96;

/** The pictures packed into one square texture, and which cell each is in. Null until they have all loaded. */
function useIconAtlas(icons: Record<string, string>) {
  const invalidate = useThree(state => state.invalidate);
  const [atlas, setAtlas] = React.useState<{ texture: THREE.Texture; cells: Map<string, number>; grid: number } | null>(null);
  // The same pictures by another object are the same atlas.
  const key = useMemo(() => JSON.stringify(Object.entries(icons).sort()), [icons]);

  useEffect(() => {
    const entries: Array<[string, string]> = JSON.parse(key);
    if (entries.length === 0) {
      setAtlas(null);
      return;
    }
    let live = true;
    let made: THREE.Texture | null = null;
    const grid = Math.ceil(Math.sqrt(entries.length));
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = grid * ICON_PIXELS;
    const context = canvas.getContext('2d')!;
    const cells = new Map<string, number>();
    let waiting = entries.length;
    const done = () => {
      if (--waiting > 0 || !live) return;
      made = new THREE.CanvasTexture(canvas);
      made.colorSpace = THREE.SRGBColorSpace;
      made.anisotropy = 4;
      setAtlas({ texture: made, cells, grid });
      invalidate();
    };
    entries.forEach(([name, svg], index) => {
      const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
      const image = new Image();
      image.onload = () => {
        // A margin round each, so a roof never shows the edge of its neighbour in the texture.
        const margin = ICON_PIXELS * 0.08;
        context.drawImage(
          image,
          (index % grid) * ICON_PIXELS + margin,
          Math.floor(index / grid) * ICON_PIXELS + margin,
          ICON_PIXELS - margin * 2,
          ICON_PIXELS - margin * 2,
        );
        cells.set(name, index);
        URL.revokeObjectURL(url);
        done();
      };
      image.onerror = () => {
        URL.revokeObjectURL(url);
        done();
      };
      image.src = url;
    });
    return () => {
      live = false;
      made?.dispose();
    };
  }, [key, invalidate]);

  return atlas;
}

/**
 * Every roof's picture as one instanced mesh. Each is a flat square at the top of a unit of
 * height, scaled to its block as the block is, so it rises and sinks with its repository by
 * the same line of the shader that moves the block.
 */
function RoofIcons({
  layout,
  icons,
  uniforms,
}: {
  layout: SkylineLayout;
  icons: Record<string, string>;
  uniforms: SkylineUniforms;
}) {
  const atlas = useIconAtlas(icons);
  const invalidate = useThree(state => state.invalidate);

  const mesh = useMemo(() => {
    if (!atlas) return null;
    const roofs: Array<{ x: number; z: number; side: number; height: number; repo: number; cell: number }> = [];
    layout.placed.forEach(({ repo, x, z }, repoAt) => {
      for (const block of repo.blocks) {
        const cell = block.icon === undefined ? undefined : atlas.cells.get(block.icon);
        if (cell === undefined) continue;
        roofs.push({
          x: x + block.x + block.width / 2,
          z: z + block.z + block.depth / 2,
          side: Math.min(block.width, block.depth) * 0.72,
          height: Math.max(block.height, 0.01),
          repo: repoAt,
          cell,
        });
      }
    });
    if (roofs.length === 0) return null;

    const square = new THREE.PlaneGeometry(1, 1);
    square.rotateX(-Math.PI / 2);
    // A hair above the roof, so the two do not fight over the same depth.
    square.translate(0, 1.004, 0);
    square.setAttribute('aRepo', new THREE.InstancedBufferAttribute(Float32Array.from(roofs, roof => roof.repo), 1));
    square.setAttribute('aCell', new THREE.InstancedBufferAttribute(Float32Array.from(roofs, roof => roof.cell), 1));

    const material = new THREE.MeshBasicMaterial({ map: atlas.texture, transparent: true, depthWrite: false });
    const grid = { value: atlas.grid };
    material.onBeforeCompile = shader => {
      Object.assign(shader.uniforms, uniforms, { uGrid: grid });
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
          attribute float aRepo;
          attribute float aCell;
          uniform sampler2D uRepoState;
          uniform float uDim;
          uniform float uLift;
          uniform float uSink;
          uniform float uGrid;
          varying float vRoofDim;`,
        )
        .replace(
          '#include <uv_vertex>',
          `#include <uv_vertex>
          // The picture's own cell of the texture. Rows are counted from the top of it.
          vMapUv = (uv + vec2(mod(aCell, uGrid), uGrid - 1.0 - floor(aCell / uGrid))) / uGrid;
          float repoState = texelFetch(uRepoState, ivec2(int(aRepo + 0.5), 0), 0).r;
          float repoLit = clamp(repoState, 0.0, 1.0);
          float repoFlat = clamp(repoState - 1.0, 0.0, 1.0);
          float repoDimmed = max(-repoState, 0.0);
          vRoofDim = mix(1.0, uDim, repoDimmed);`,
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
          transformed.y *= (1.0 + uLift * repoLit - uSink * repoDimmed) * mix(1.0, 0.012, repoFlat);`,
        );
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying float vRoofDim;')
        .replace('#include <map_fragment>', '#include <map_fragment>\ndiffuseColor.a *= vRoofDim;');
    };

    const made = new THREE.InstancedMesh(square, material, roofs.length);
    made.frustumCulled = false;
    made.matrixAutoUpdate = false;
    const matrix = new THREE.Matrix4();
    roofs.forEach((roof, index) => {
      matrix.makeScale(roof.side, roof.height, roof.side);
      matrix.setPosition(roof.x, 0, roof.z);
      made.setMatrixAt(index, matrix);
    });
    made.instanceMatrix.needsUpdate = true;
    return made;
  }, [atlas, layout, uniforms]);

  useEffect(() => {
    invalidate();
    return () => {
      if (!mesh) return;
      mesh.geometry.dispose();
      (mesh.material as THREE.Material).dispose();
      mesh.dispose();
    };
  }, [mesh, invalidate]);

  return mesh ? <primitive object={mesh} /> : null;
}

interface SkylineSceneProps {
  layout: SkylineLayout;
  highlightedIds: ReadonlySet<string> | null;
  flatIds: ReadonlySet<string> | null;
  ownColorIds: ReadonlySet<string> | null | undefined;
  backgroundColor: string;
  blockColor: string;
  highlightColor: string;
  dimBrightness: number;
  keepColorWhenLit: boolean;
  highlightLift: number;
  dimSink: number;
  drift: boolean;
  driftSpeed: number;
  transitionSeconds: number;
  cameraHeight: number;
  cameraDistance: number;
  focusId: string | null;
  focusHeight: number;
  focusDistance: number;
  focusFov: number;
  focusShift: number;
  focusTop: number;
  focusBottom: number;
  flightSeconds: number;
  onFlightEnd?: (focusId: string | null) => void;
  icons?: Record<string, string>;
  onStats?: (stats: SkylineStats) => void;
  children?: React.ReactNode;
}

function SkylineScene({
  layout,
  highlightedIds,
  flatIds,
  ownColorIds,
  backgroundColor,
  blockColor,
  highlightColor,
  dimBrightness,
  keepColorWhenLit,
  highlightLift,
  dimSink,
  drift,
  driftSpeed,
  transitionSeconds,
  cameraHeight,
  cameraDistance,
  focusId,
  focusHeight,
  focusDistance,
  focusFov,
  focusShift,
  focusTop,
  focusBottom,
  flightSeconds,
  onFlightEnd,
  icons,
  onStats,
  children,
}: SkylineSceneProps) {
  const invalidate = useThree(state => state.invalidate);
  const camera = useThree(state => state.camera);
  const groupRef = useRef<THREE.Group>(null);

  const geometry = useMemo(createBlockGeometry, []);
  const uniforms = useMemo<SkylineUniforms>(
    () => ({
      uRepoState: { value: null },
      uHighlight: { value: new THREE.Color() },
      uBackground: { value: new THREE.Color() },
      uDim: { value: 1 },
      uKeep: { value: 0 },
      uLift: { value: 0 },
      uSink: { value: 0 },
    }),
    [],
  );
  const material = useMemo(() => createBlockMaterial(uniforms), [uniforms]);
  useEffect(
    () => () => {
      geometry.dispose();
      material.dispose();
    },
    [geometry, material],
  );

  // One texel a repository: where its state is now. `target` is where it is going.
  const repoCount = layout.placed.length;
  const state = useMemo(() => {
    const current = new Float32Array(Math.max(1, repoCount));
    const texture = new THREE.DataTexture(current, Math.max(1, repoCount), 1, THREE.RedFormat, THREE.FloatType);
    texture.minFilter = THREE.NearestFilter;
    texture.magFilter = THREE.NearestFilter;
    texture.needsUpdate = true;
    return { current, target: new Float32Array(Math.max(1, repoCount)), texture, moving: false };
  }, [repoCount]);
  useLayoutEffect(() => {
    uniforms.uRepoState.value = state.texture;
    return () => state.texture.dispose();
  }, [state, uniforms]);

  const mesh = useMemo(() => {
    const made = new THREE.InstancedMesh(geometry, material, Math.max(1, layout.instances));
    made.count = layout.instances;
    made.frustumCulled = false;
    made.matrixAutoUpdate = false;
    return made;
  }, [geometry, material, layout.instances]);
  useEffect(() => () => void mesh.dispose(), [mesh]);

  // The blocks are written once. Nothing after this moves them: state changes go through the texture.
  useLayoutEffect(() => {
    const matrix = new THREE.Matrix4();
    const repoIndex = new Float32Array(Math.max(1, layout.instances));
    let index = 0;
    layout.placed.forEach(({ repo, x, z }, repoAt) => {
      for (const block of repo.blocks) {
        matrix.makeScale(block.width, Math.max(block.height, 0.01), block.depth);
        matrix.setPosition(x + block.x + block.width / 2, 0, z + block.z + block.depth / 2);
        mesh.setMatrixAt(index, matrix);
        repoIndex[index] = repoAt;
        index++;
      }
    });
    mesh.geometry = geometry.clone();
    mesh.geometry.setAttribute('aRepo', new THREE.InstancedBufferAttribute(repoIndex, 1));
    mesh.instanceMatrix.needsUpdate = true;
    invalidate();
    const owned = mesh.geometry;
    return () => owned.dispose();
  }, [layout, mesh, geometry, invalidate]);

  // The colours are filled apart from the places, so which repositories wear their own can change without the blocks being laid again.
  useLayoutEffect(() => {
    const color = new THREE.Color();
    const base = new THREE.Color();
    let index = 0;
    for (const { repo } of layout.placed) {
      const own = ownColorIds === undefined || !!ownColorIds?.has(repo.id);
      for (const block of repo.blocks) {
        base.set((own ? block.color : undefined) ?? repo.color ?? blockColor);
        // Blocks of one repository differ a little, so they read as separate buildings.
        const tone = 0.82 + 0.36 * (((index * 2654435761) >>> 0) / 4294967296);
        mesh.setColorAt(index, color.copy(base).multiplyScalar(tone));
        index++;
      }
    }
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    invalidate();
  }, [layout, mesh, blockColor, ownColorIds, invalidate]);

  const dimTo = useMemo(() => ({ current: 1, started: false }), []);
  const keepTo = useMemo(() => ({ current: 0 }), []);
  useLayoutEffect(() => {
    uniforms.uHighlight.value.set(highlightColor);
    uniforms.uBackground.value.set(backgroundColor);
    // How bright the dimmed are is moved to, not set, so they can be faded out and back.
    dimTo.current = dimBrightness;
    keepTo.current = keepColorWhenLit ? 1 : 0;
    if (dimTo.started === false) {
      dimTo.started = true;
      uniforms.uDim.value = dimBrightness;
    }
    uniforms.uLift.value = highlightLift;
    uniforms.uSink.value = dimSink;
    invalidate();
  }, [uniforms, highlightColor, backgroundColor, dimBrightness, keepColorWhenLit, highlightLift, dimSink, dimTo, keepTo, invalidate]);

  useLayoutEffect(() => {
    const any = !!highlightedIds && highlightedIds.size > 0;
    layout.placed.forEach(({ repo }, index) => {
      state.target[index] = flatIds?.has(repo.id) ? 2 : any ? (highlightedIds!.has(repo.id) ? 1 : -1) : 0;
    });
    state.moving = true;
    invalidate();
  }, [layout, highlightedIds, flatIds, state, invalidate]);

  const reducedMotion = useMemo(
    () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches,
    [],
  );

  // Over the whole skyline the camera is low and back, looking across the roofs, so the far
  // repositories fade into the fog. Over one repository it is above and in front of it, looking
  // down. Going from one to the other is a flight: where it stands and where it looks are both
  // carried along, so what it is flying to stays in view the whole way.
  const flight = useRef({
    laidOut: null as SkylineLayout | null,
    at: new THREE.Vector3(),
    looking: new THREE.Vector3(),
    from: new THREE.Vector3(),
    fromLooking: new THREE.Vector3(),
    to: new THREE.Vector3(),
    toLooking: new THREE.Vector3(),
    lens: SKYLINE_FOV,
    fromLens: SKYLINE_FOV,
    toLens: SKYLINE_FOV,
    progress: 1,
    landing: null as string | null,
    // The frame the pose is drawn for, as pixels in from the canvas's top and foot.
    top: 0,
    bottom: 0,
    fromTop: 0,
    fromBottom: 0,
    toTop: 0,
    toBottom: 0,
  });
  const size = useThree(state => state.size);
  // The lens is set for the frame, and the canvas is given the wider view that has the frame's in
  // it where the frame is. With no frame it is the canvas's own view.
  const drawFrame = useCallback(() => {
    const f = flight.current;
    const lens = camera as THREE.PerspectiveCamera;
    const inside = size.height - f.top - f.bottom;
    if ((f.top === 0 && f.bottom === 0) || inside <= 1 || size.height <= 0) {
      if (lens.view?.enabled) lens.clearViewOffset();
      return;
    }
    const part = inside / size.height;
    lens.setViewOffset(size.width * part, inside, (size.width / 2) * (part - 1), -f.top, size.width, size.height);
  }, [camera, size]);
  useLayoutEffect(() => {
    drawFrame();
    invalidate();
  }, [drawFrame, invalidate]);
  const landed = useRef(onFlightEnd);
  landed.current = onFlightEnd;
  const drawFrameNow = useRef(drawFrame);
  drawFrameNow.current = drawFrame;
  useLayoutEffect(() => {
    const { size, tallest } = layout;
    const f = flight.current;
    const on = focusId == null ? undefined : layout.placed.find(({ repo }) => repo.id === focusId);
    if (on) {
      const side = Math.max(on.repo.width, on.repo.depth);
      const x = on.x + on.repo.width / 2;
      const z = on.z + on.repo.depth / 2;
      f.to.set(x, side * focusHeight, z + side * (focusDistance + focusShift));
      f.toLooking.set(x, 0, z + side * focusShift);
      f.toLens = focusFov;
      f.toTop = focusTop;
      f.toBottom = focusBottom;
    } else {
      f.toLens = SKYLINE_FOV;
      f.toTop = 0;
      f.toBottom = 0;
      f.to.set(0, size * cameraHeight + tallest, size * cameraDistance);
      f.toLooking.set(0, tallest * 0.5, size * 0.05);
    }
    f.landing = on ? on.repo.id : null;
    camera.near = size / 500;
    camera.far = size * 4;
    // A skyline laid out anew is stood over at once: there is nowhere to have flown from.
    if (f.laidOut !== layout || reducedMotion || flightSeconds <= 0) {
      const first = f.laidOut === null;
      f.laidOut = layout;
      f.at.copy(f.to);
      f.looking.copy(f.toLooking);
      f.lens = f.toLens;
      f.top = f.toTop;
      f.bottom = f.toBottom;
      f.progress = 1;
      camera.position.copy(f.at);
      camera.lookAt(f.looking);
      if (!first) landed.current?.(f.landing);
    } else {
      f.from.copy(f.at);
      f.fromLooking.copy(f.looking);
      f.fromLens = f.lens;
      f.fromTop = f.top;
      f.fromBottom = f.bottom;
      f.progress = 0;
    }
    (camera as THREE.PerspectiveCamera).fov = f.lens;
    camera.updateProjectionMatrix();
    drawFrameNow.current();
    invalidate();
  }, [camera, layout, cameraHeight, cameraDistance, focusId, focusHeight, focusDistance, focusFov, focusShift, focusTop, focusBottom, flightSeconds, reducedMotion, invalidate]);
  const drifting = drift && !reducedMotion;

  const frames = useRef({ count: 0, since: 0 });
  const gl = useThree(s => s.gl);
  useFrame((_, delta) => {
    frames.current.count++;
    if (state.moving) {
      const step = transitionSeconds > 0 ? Math.min(1, (delta * 4) / transitionSeconds) : 1;
      let moving = false;
      for (let i = 0; i < repoCount; i++) {
        const left = state.target[i] - state.current[i];
        if (left === 0) continue;
        if (reducedMotion || Math.abs(left) < 0.004) state.current[i] = state.target[i];
        else {
          state.current[i] += left * step;
          moving = true;
        }
      }
      state.texture.needsUpdate = true;
      state.moving = moving;
    }
    const dimLeft = dimTo.current - uniforms.uDim.value;
    const dimming = dimLeft !== 0;
    if (dimming) {
      const step = transitionSeconds > 0 ? Math.min(1, (delta * 4) / transitionSeconds) : 1;
      uniforms.uDim.value = reducedMotion || Math.abs(dimLeft) < 0.004 ? dimTo.current : uniforms.uDim.value + dimLeft * step;
    }
    const keepLeft = keepTo.current - uniforms.uKeep.value;
    const keeping = keepLeft !== 0;
    if (keeping) {
      const step = transitionSeconds > 0 ? Math.min(1, (delta * 4) / transitionSeconds) : 1;
      uniforms.uKeep.value = reducedMotion || Math.abs(keepLeft) < 0.004 ? keepTo.current : uniforms.uKeep.value + keepLeft * step;
    }
    const f = flight.current;
    const flying = f.progress < 1;
    if (flying) {
      f.progress = Math.min(1, f.progress + delta / flightSeconds);
      // Slow away, slow in.
      const t = f.progress < 0.5 ? 4 * f.progress ** 3 : 1 - (-2 * f.progress + 2) ** 3 / 2;
      f.at.lerpVectors(f.from, f.to, t);
      f.looking.lerpVectors(f.fromLooking, f.toLooking, t);
      camera.position.copy(f.at);
      camera.lookAt(f.looking);
      if (f.toLens !== f.fromLens) {
        f.lens = f.fromLens + (f.toLens - f.fromLens) * t;
        (camera as THREE.PerspectiveCamera).fov = f.lens;
        camera.updateProjectionMatrix();
      }
      if (f.toTop !== f.fromTop || f.toBottom !== f.fromBottom) {
        f.top = f.fromTop + (f.toTop - f.fromTop) * t;
        f.bottom = f.fromBottom + (f.toBottom - f.fromBottom) * t;
        drawFrame();
      }
      if (f.progress >= 1) landed.current?.(f.landing);
    }
    if (drifting && groupRef.current) groupRef.current.rotation.y += delta * driftSpeed;
    if (state.moving || drifting || flying || dimming || keeping) invalidate();
  });
  useEffect(() => {
    if (drifting) invalidate();
  }, [drifting, invalidate]);

  useEffect(() => {
    if (!onStats) return;
    const timer = setInterval(() => {
      const now = performance.now();
      const seconds = (now - frames.current.since) / 1000;
      onStats({
        repos: repoCount,
        instances: layout.instances,
        drawCalls: gl.info.render.calls,
        triangles: gl.info.render.triangles,
        framesPerSecond: seconds > 0 ? Math.round(frames.current.count / seconds) : 0,
      });
      frames.current = { count: 0, since: now };
    }, 1000);
    frames.current = { count: 0, since: performance.now() };
    return () => clearInterval(timer);
  }, [onStats, gl, repoCount, layout.instances]);

  return (
    <group ref={groupRef}>
      <primitive object={mesh} />
      {icons && <RoofIcons layout={layout} icons={icons} uniforms={uniforms} />}
      <SkylineLayoutContext.Provider value={layout}>{children}</SkylineLayoutContext.Provider>
    </group>
  );
}

export function RepoSkyline({
  repos,
  highlightedIds = null,
  flatIds = null,
  ownColorIds,
  gap = 14,
  backgroundColor = '#0b0f14',
  blockColor = '#3a4756',
  highlightColor = '#7cc4ff',
  dimBrightness = 0.35,
  keepColorWhenLit = false,
  highlightLift = 0.5,
  dimSink = 0.55,
  drift = false,
  driftSpeed = 0.02,
  transitionSeconds = 0.5,
  cameraPose,
  focusId = null,
  focusPose,
  flightSeconds = 1.4,
  onFlightEnd,
  fog = true,
  icons,
  onStats,
  children,
  width = '100%',
  height = '100%',
  className,
  style,
}: RepoSkylineProps) {
  const layout = useMemo(() => layoutSkyline(repos, gap), [repos, gap]);

  return (
    <div
      className={className}
      style={{ width, height, position: 'relative', overflow: 'hidden', background: backgroundColor, ...style }}
    >
      <Canvas
        flat
        frameloop="demand"
        dpr={[1, 1.5]}
        camera={{ fov: SKYLINE_FOV }}
        style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}
      >
        <color attach="background" args={[backgroundColor]} />
        {fog && <fog attach="fog" args={[backgroundColor, layout.size * 0.2, layout.size * 1.05]} />}
        <SkylineScene
          layout={layout}
          highlightedIds={highlightedIds}
          flatIds={flatIds}
          ownColorIds={ownColorIds}
          backgroundColor={backgroundColor}
          blockColor={blockColor}
          highlightColor={highlightColor}
          dimBrightness={dimBrightness}
          keepColorWhenLit={keepColorWhenLit}
          highlightLift={highlightLift}
          dimSink={dimSink}
          drift={drift}
          driftSpeed={driftSpeed}
          transitionSeconds={transitionSeconds}
          cameraHeight={cameraPose?.height ?? 0.09}
          cameraDistance={cameraPose?.distance ?? 0.5}
          focusId={focusId}
          focusHeight={focusPose?.height ?? 1.0}
          focusDistance={focusPose?.distance ?? 1.1}
          focusFov={focusPose?.fov ?? SKYLINE_FOV}
          focusShift={focusPose?.shift ?? 0}
          focusTop={focusPose?.frame?.top ?? 0}
          focusBottom={focusPose?.frame?.bottom ?? 0}
          flightSeconds={flightSeconds}
          onFlightEnd={onFlightEnd}
          icons={icons}
          onStats={onStats}
        >
          {children}
        </SkylineScene>
      </Canvas>
    </div>
  );
}
