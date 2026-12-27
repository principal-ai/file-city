/**
 * CityContent - Per-city rendering content for FileCity3D
 *
 * Renders all the 3D content for a single CityData: buildings, districts,
 * icons, scope panels, indicators, etc. This is the "per-city" part of
 * the 3D scene — no camera, no lights, no canvas. Multiple instances can
 * be rendered side-by-side in a single canvas for multi-city views.
 */

import React, { useMemo, useRef, useState, useEffect, useLayoutEffect, useCallback } from 'react';
import { useFrame, ThreeEvent, useThree } from '@react-three/fiber';
import { Text } from '@react-three/drei';
import { getFileConfig } from '@principal-ai/file-city-builder';
import type {
  CityData,
  CityBuilding,
  CityDistrict,
  FileConfigResult,
  HighlightLayer,
  LayerItem,
  LayerRenderStrategy,
} from '@principal-ai/file-city-builder';
import * as THREE from 'three';
import { BatchedText, Text as TroikaText } from 'troika-three-text';
import type { ThreeElements } from '@react-three/fiber';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import { useCityLook } from './CityLook';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import {
  getLayerMatchesForPath,
  isDirectoryOutlineItem,
  layersHighlightFiles,
} from '../../utils/highlightLayerMatching';
import { computeSpringDuration, resolveStaggerDelay } from '../../utils/growTiming';

declare module 'react' {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace JSX {
    // eslint-disable-next-line @typescript-eslint/no-empty-interface
    interface IntrinsicElements extends ThreeElements {}
  }
}

// ============================================================================
// Local type definitions (shared with parent via imports)
// ============================================================================

export type { CityData, CityBuilding, CityDistrict, LayerItem, LayerRenderStrategy };

export type IsolationMode =
  | 'none'
  | 'transparent'
  | 'collapse'
  | 'hide'
  /** Ease the buildings outside the highlight to `isolationOpacity`, where they stand. */
  | 'fade';

export interface AnimationConfig {
  startFlat?: boolean;
  autoStartDelay?: number | null;
  growDuration?: number;
  maxGrowDuration?: number | null;
  staggerDelay?: number;
  tension?: number;
  friction?: number;
}

export type HeightScaling = 'logarithmic' | 'linear';

export interface FlatPattern {
  pattern: string | RegExp;
  height?: number;
}

export interface SelectionStyle {
  color?: string;
  borderWidth?: number;
}

export interface ElevatedScopePanel {
  id: string;
  color: string;
  opacity?: number;
  height?: number;
  thickness?: number;
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number };
  label?: string;
  labelColor?: string;
  labelSize?: number;
  displayLabel?: string;
  displayLabelColor?: string;
  onClick?: (event: MouseEvent) => void;
  onDoubleClick?: (event: MouseEvent) => void;
}

// ============================================================================
// Helper Utilities
// ============================================================================

function matchFlatPattern(path: string, patterns: FlatPattern[]): number | undefined {
  for (const { pattern, height } of patterns) {
    const regex = typeof pattern === 'string' ? new RegExp(pattern) : pattern;
    if (regex.test(path)) {
      return height ?? 0.5;
    }
  }
  return undefined;
}

export function calculateBuildingHeight(
  building: CityBuilding,
  scaling: HeightScaling = 'logarithmic',
  linearScale: number = 1,
  flatPatterns: FlatPattern[] = [],
): number {
  // A building entering or leaving the city stands at a share of its height, so it rises or sinks.
  return fullBuildingHeight(building, scaling, linearScale, flatPatterns) * Math.max(0, building.heightScale ?? 1);
}

function fullBuildingHeight(
  building: CityBuilding,
  scaling: HeightScaling,
  linearScale: number,
  flatPatterns: FlatPattern[],
): number {
  const flatHeight = matchFlatPattern(building.path, flatPatterns);
  if (flatHeight !== undefined) {
    return flatHeight;
  }

  const minHeight = 2;

  if (building.lineCount !== undefined) {
    const lines = Math.max(building.lineCount, 1);
    if (scaling === 'linear') {
      return minHeight + lines * linearScale;
    }
    return minHeight + Math.log10(lines) * 12;
  } else if (building.size !== undefined) {
    const bytes = Math.max(building.size, 1);
    if (scaling === 'linear') {
      return minHeight + (bytes / 1024) * linearScale;
    }
    return minHeight + (Math.log10(bytes) - 2) * 12;
  }

  return building.dimensions[1];
}

// ============================================================================
// Icon Texture Generation
// ============================================================================

const LUCIDE_ICONS: Record<string, string> = {
  Atom: '<circle cx="12" cy="12" r="1"/><path d="M20.2 20.2c2.04-2.03.02-7.36-4.5-11.9-4.54-4.52-9.87-6.54-11.9-4.5-2.04 2.03-.02 7.36 4.5 11.9 4.54 4.52 9.87 6.54 11.9 4.5Z"/><path d="M15.7 15.7c4.52-4.54 6.54-9.87 4.5-11.9-2.03-2.04-7.36-.02-11.9 4.5-4.52 4.54-6.54 9.87-4.5 11.9 2.03 2.04 7.36.02 11.9-4.5Z"/>',
  Lock: '<rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
  EyeOff:
    '<path d="M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49"/><path d="M14.084 14.158a3 3 0 0 1-4.242-4.242"/><path d="M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143"/><path d="m2 2 20 20"/>',
  Key: '<path d="M2.586 17.414A2 2 0 0 0 2 18.828V21a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h1a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h.172a2 2 0 0 0 1.414-.586l.814-.814a6.5 6.5 0 1 0-4-4z"/><circle cx="16.5" cy="7.5" r=".5" fill="currentColor"/>',
  GitBranch:
    '<line x1="6" x2="6" y1="3" y2="15"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/>',
  TestTube:
    '<path d="M14.5 2v17.5c0 1.4-1.1 2.5-2.5 2.5c-1.4 0-2.5-1.1-2.5-2.5V2"/><path d="M8.5 2h7"/><path d="M14.5 16h-5"/>',
  FlaskConical:
    '<path d="M10 2v7.527a2 2 0 0 1-.211.896L4.72 20.55a1 1 0 0 0 .9 1.45h12.76a1 1 0 0 0 .9-1.45l-5.069-10.127A2 2 0 0 1 14 9.527V2"/><path d="M8.5 2h7"/><path d="M7 16h10"/>',
  BookText:
    '<path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H19a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H6.5a1 1 0 0 1 0-5H20"/><path d="M8 11h8"/><path d="M8 7h6"/>',
  BookOpen:
    '<path d="M12 7v14"/><path d="M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z"/>',
  ScrollText:
    '<path d="M15 12h-5"/><path d="M15 8h-5"/><path d="M19 17V5a2 2 0 0 0-2-2H4"/><path d="M8 21h12a2 2 0 0 0 2-2v-1a1 1 0 0 0-1-1H11a1 1 0 0 0-1 1v1a2 2 0 1 1-4 0V5a2 2 0 1 0-4 0v2a1 1 0 0 0 1 1h3"/>',
  Settings:
    '<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>',
  Home: '<path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8"/><path d="M3 10a2 2 0 0 1 .709-1.528l7-5.999a2 2 0 0 1 2.582 0l7 5.999A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
};

const iconTextureCache = new Map<string, THREE.Texture>();

function getIconTexture(iconName: string, color: string = '#ffffff'): THREE.Texture | null {
  const cacheKey = `${iconName}-${color}`;
  if (iconTextureCache.has(cacheKey)) {
    return iconTextureCache.get(cacheKey)!;
  }

  const iconPath = LUCIDE_ICONS[iconName];
  if (!iconPath) return null;

  const svgString = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">${iconPath}</svg>`;

  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const img = new Image();
  const svgBlob = new Blob([svgString], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(svgBlob);

  const texture = new THREE.Texture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;

  img.onload = () => {
    ctx.clearRect(0, 0, 128, 128);
    ctx.drawImage(img, 32, 32, 64, 64);
    texture.needsUpdate = true;
    URL.revokeObjectURL(url);
  };

  img.src = url;
  iconTextureCache.set(cacheKey, texture);
  return texture;
}

function getConfigForFile(building: CityBuilding): FileConfigResult {
  if (building.color) {
    return {
      color: building.color,
      renderStrategy: 'fill',
      opacity: 1,
      matchedPattern: 'preset',
      matchType: 'filename',
    };
  }
  return getFileConfig(building.path);
}

function getColorForFile(building: CityBuilding): string {
  return getConfigForFile(building).color;
}

function getHighlightForPath(
  path: string,
  layers: HighlightLayer[],
): { color: string; opacity: number } | null {
  const matches = getLayerMatchesForPath(path, layers);
  const fillMatch = matches.find(m => m.renderStrategy === 'fill');
  if (fillMatch) {
    return { color: fillMatch.color, opacity: fillMatch.opacity };
  }
  return null;
}

function hasActiveHighlights(layers: HighlightLayer[]): boolean {
  return layersHighlightFiles(layers);
}

function isPathInDirectory(path: string, directory: string | null): boolean {
  if (!directory) return true;
  return path === directory || path.startsWith(directory + '/');
}

// ============================================================================
// Easing Utilities
// ============================================================================

function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

// ============================================================================
// Resting Instances
// ============================================================================

/**
 * Lets a per-frame writer of instance matrices stand down while nothing it reads has changed.
 *
 * A frame is drawn for many reasons that move no building: the camera panning, a label appearing,
 * the host re-rendering. Rewriting every instance on each of those frames, and uploading them all
 * again, is most of the cost of a large city in motion.
 *
 * What a writer reads reaches it in three ways, and each one ends the rest:
 * - props and the refs its own effects fill in, which change only when it renders;
 * - an animation of its own still in flight, which it reports to `settle`;
 * - values another writer leaves in a shared ref, which that writer counts in `versionRef`.
 */
function useInstanceRest(versionRef?: React.MutableRefObject<number>) {
  const state = useRef({ rendered: true, animating: true, seenVersion: -1 });
  // No dependencies: any render may have changed a prop that the writer reads.
  useLayoutEffect(() => {
    state.current.rendered = true;
  });
  return useMemo(
    () => ({
      isResting: () => {
        const s = state.current;
        return !s.rendered && !s.animating && (!versionRef || s.seenVersion === versionRef.current);
      },
      settle: (stillAnimating: boolean) => {
        const s = state.current;
        s.rendered = false;
        s.animating = stillAnimating;
        if (versionRef) s.seenVersion = versionRef.current;
      },
    }),
    [versionRef],
  );
}

// ============================================================================
// Building Edges
// ============================================================================

interface BuildingEdgeData {
  width: number;
  depth: number;
  fullHeight: number;
  x: number;
  z: number;
  staggerDelayMs: number;
  buildingIndex: number;
}

interface BuildingEdgesProps {
  buildings: BuildingEdgeData[];
  growProgress: number;
  minHeight: number;
  baseOffset: number;
  springDuration: number;
  heightMultipliersRef: React.MutableRefObject<Float32Array | null>;
  hiddenRef?: React.MutableRefObject<Uint8Array | null>;
  /** Each building's own opacity ('fade' isolation): its edges go once it is mostly gone. */
  alphaRef?: React.MutableRefObject<Float32Array | null>;
  /** Counts the frames on which the buildings moved: the heights this reads have changed when it has. */
  instanceVersionRef: React.MutableRefObject<number>;
}

function BuildingEdges({
  buildings,
  growProgress,
  minHeight,
  baseOffset,
  springDuration,
  heightMultipliersRef,
  hiddenRef,
  alphaRef,
  instanceVersionRef,
}: BuildingEdgesProps) {
  const meshRef = useRef<THREE.InstancedMesh>(null);
  const startTimeRef = useRef<number | null>(null);
  const rest = useInstanceRest(instanceVersionRef);
  const tempObject = useMemo(() => new THREE.Object3D(), []);
  const invalidate = useThree((s) => s.invalidate);

  const numEdges = buildings.length * 4;

  const edgeData = useMemo(() => {
    return buildings.flatMap(data => {
      const { width, depth, x, z, fullHeight, staggerDelayMs, buildingIndex } = data;
      const halfW = width / 2;
      const halfD = depth / 2;
      return [
        { x: x - halfW, z: z - halfD, fullHeight, staggerDelayMs, buildingIndex },
        { x: x + halfW, z: z - halfD, fullHeight, staggerDelayMs, buildingIndex },
        { x: x - halfW, z: z + halfD, fullHeight, staggerDelayMs, buildingIndex },
        { x: x + halfW, z: z + halfD, fullHeight, staggerDelayMs, buildingIndex },
      ];
    });
  }, [buildings]);

  useFrame(({ clock }) => {
    if (!meshRef.current || edgeData.length === 0) return;
    if (rest.isResting()) return;
    if (startTimeRef.current === null && growProgress > 0) {
      startTimeRef.current = clock.elapsedTime * 1000;
    }
    const currentTime = clock.elapsedTime * 1000;
    const animStartTime = startTimeRef.current ?? currentTime;
    let stillAnimating = false;

    edgeData.forEach((edge, idx) => {
      const { x, z, fullHeight, staggerDelayMs, buildingIndex } = edge;
      const isHidden = hiddenRef?.current?.[buildingIndex] === 1 || (alphaRef?.current?.[buildingIndex] ?? 1) < 0.35;

      if (isHidden) {
        tempObject.position.set(x, baseOffset, z);
        tempObject.scale.set(0, 0, 0);
        tempObject.updateMatrix();
        meshRef.current!.setMatrixAt(idx, tempObject.matrix);
        return;
      }

      const heightMultiplier = heightMultipliersRef.current?.[buildingIndex] ?? 1;
      const elapsed = currentTime - animStartTime - staggerDelayMs;
      let animProgress = growProgress;

      if (growProgress > 0 && elapsed >= 0) {
        const t = Math.min(elapsed / springDuration, 1);
        const eased = 1 - Math.pow(1 - t, 3);
        animProgress = eased * growProgress;
        if (t < 1) stillAnimating = true;
      } else if (growProgress > 0 && elapsed < 0) {
        animProgress = 0;
        stillAnimating = true;
      }

      const height = animProgress * fullHeight * heightMultiplier + minHeight;
      const yPosition = height / 2 + baseOffset;

      tempObject.position.set(x, yPosition, z);
      tempObject.scale.set(0.3, height, 0.3);
      tempObject.updateMatrix();
      meshRef.current!.setMatrixAt(idx, tempObject.matrix);
    });

    meshRef.current.instanceMatrix.needsUpdate = true;
    rest.settle(stillAnimating);
    if (stillAnimating) invalidate();
  });

  if (numEdges === 0) return null;

  return (
    <instancedMesh ref={meshRef} args={[undefined, undefined, numEdges]} frustumCulled={false}>
      <boxGeometry args={[1, 1, 1]} />
      <meshBasicMaterial color="#1a1a2e" transparent opacity={0.7} />
    </instancedMesh>
  );
}

// ============================================================================
// Border Highlights
// ============================================================================

interface BorderEdgeData {
  x: number;
  z: number;
  fullHeight: number;
  buildingIndex: number;
  staggerDelayMs: number;
  color: string;
  opacity: number;
  borderWidth: number;
  edgeType: 'vertical' | 'horizontal-x' | 'horizontal-z';
  width?: number;
  depth?: number;
}

interface BorderHighlightsProps {
  buildings: CityBuilding[];
  centerOffset: { x: number; z: number };
  highlightLayers: HighlightLayer[];
  growProgress: number;
  minHeight: number;
  baseOffset: number;
  springDuration: number;
  heightMultipliersRef: React.MutableRefObject<Float32Array | null>;
  /** Counts the frames on which the buildings moved: the heights this reads have changed when it has. */
  instanceVersionRef: React.MutableRefObject<number>;
  heightScaling: HeightScaling;
  linearScale: number;
  flatPatterns: FlatPattern[];
  staggerIndices: number[];
  animationConfig: AnimationConfig;
}

function BorderHighlights({
  buildings,
  centerOffset,
  highlightLayers,
  growProgress,
  minHeight,
  baseOffset,
  springDuration,
  heightMultipliersRef,
  instanceVersionRef,
  heightScaling,
  linearScale,
  flatPatterns,
  staggerIndices,
  animationConfig,
}: BorderHighlightsProps) {
  const meshRef = useRef<THREE.InstancedMesh>(null);
  const startTimeRef = useRef<number | null>(null);
  const rest = useInstanceRest(instanceVersionRef);
  const tempObject = useMemo(() => new THREE.Object3D(), []);
  const tempColor = useMemo(() => new THREE.Color(), []);
  const invalidate = useThree((s) => s.invalidate);

  const borderEdgeData = useMemo(() => {
    const edges: BorderEdgeData[] = [];
    const staggerStep = resolveStaggerDelay(animationConfig, staggerIndices.length);

    buildings.forEach((building, buildingIndex) => {
      const matches = getLayerMatchesForPath(building.path, highlightLayers);
      const borderMatches = matches.filter(m => m.renderStrategy === 'border');
      if (borderMatches.length === 0) return;

      const borderMatch = borderMatches[0];
      const [width, , depth] = building.dimensions;
      const fullHeight = calculateBuildingHeight(building, heightScaling, linearScale, flatPatterns);
      const x = building.position.x - centerOffset.x;
      const z = building.position.z - centerOffset.z;
      const staggerIndex = staggerIndices[buildingIndex] ?? buildingIndex;
      const staggerDelayMs = staggerStep * staggerIndex;
      const halfW = width / 2;
      const halfD = depth / 2;

      const corners = [
        { x: x - halfW, z: z - halfD },
        { x: x + halfW, z: z - halfD },
        { x: x - halfW, z: z + halfD },
        { x: x + halfW, z: z + halfD },
      ];

      corners.forEach(corner => {
        edges.push({
          x: corner.x, z: corner.z,
          fullHeight, buildingIndex, staggerDelayMs,
          color: borderMatch.color, opacity: borderMatch.opacity,
          borderWidth: borderMatch.borderWidth ?? 2, edgeType: 'vertical',
        });
      });

      edges.push({
        x, z: z - halfD, fullHeight, buildingIndex, staggerDelayMs,
        color: borderMatch.color, opacity: borderMatch.opacity,
        borderWidth: borderMatch.borderWidth ?? 2, edgeType: 'horizontal-x', width,
      });
      edges.push({
        x, z: z + halfD, fullHeight, buildingIndex, staggerDelayMs,
        color: borderMatch.color, opacity: borderMatch.opacity,
        borderWidth: borderMatch.borderWidth ?? 2, edgeType: 'horizontal-x', width,
      });
      edges.push({
        x: x - halfW, z, fullHeight, buildingIndex, staggerDelayMs,
        color: borderMatch.color, opacity: borderMatch.opacity,
        borderWidth: borderMatch.borderWidth ?? 2, edgeType: 'horizontal-z', depth,
      });
      edges.push({
        x: x + halfW, z, fullHeight, buildingIndex, staggerDelayMs,
        color: borderMatch.color, opacity: borderMatch.opacity,
        borderWidth: borderMatch.borderWidth ?? 2, edgeType: 'horizontal-z', depth,
      });
    });

    return edges;
  }, [
    buildings, centerOffset, highlightLayers, heightScaling, linearScale,
    flatPatterns, staggerIndices, animationConfig,
  ]);

  useFrame(({ clock }) => {
    if (!meshRef.current || borderEdgeData.length === 0) return;
    if (rest.isResting()) return;
    if (startTimeRef.current === null && growProgress > 0) {
      startTimeRef.current = clock.elapsedTime * 1000;
    }
    const currentTime = clock.elapsedTime * 1000;
    const animStartTime = startTimeRef.current ?? currentTime;
    let stillAnimating = false;

    borderEdgeData.forEach((edge, idx) => {
      const { x, z, fullHeight, staggerDelayMs, buildingIndex, color, borderWidth, edgeType, width, depth } = edge;
      const heightMultiplier = heightMultipliersRef.current?.[buildingIndex] ?? 1;
      const elapsed = currentTime - animStartTime - staggerDelayMs;
      let animProgress = growProgress;

      if (growProgress > 0 && elapsed >= 0) {
        const t = Math.min(elapsed / springDuration, 1);
        const eased = 1 - Math.pow(1 - t, 3);
        animProgress = eased * growProgress;
        if (t < 1) stillAnimating = true;
      } else if (growProgress > 0 && elapsed < 0) {
        animProgress = 0;
        stillAnimating = true;
      }

      const height = animProgress * fullHeight * heightMultiplier + minHeight;
      const thickness = Math.max(0.2, borderWidth * 0.1);

      if (edgeType === 'vertical') {
        const yPosition = height / 2 + baseOffset;
        tempObject.position.set(x, yPosition, z);
        tempObject.rotation.set(0, 0, 0);
        tempObject.scale.set(thickness, height, thickness);
      } else if (edgeType === 'horizontal-x') {
        const yPosition = height + baseOffset;
        tempObject.position.set(x, yPosition, z);
        tempObject.rotation.set(0, 0, Math.PI / 2);
        tempObject.scale.set(thickness, width!, thickness);
      } else if (edgeType === 'horizontal-z') {
        const yPosition = height + baseOffset;
        tempObject.position.set(x, yPosition, z);
        tempObject.rotation.set(Math.PI / 2, 0, 0);
        tempObject.scale.set(thickness, depth!, thickness);
      }

      tempObject.updateMatrix();
      meshRef.current!.setMatrixAt(idx, tempObject.matrix);
      tempColor.set(color);
      meshRef.current!.setColorAt(idx, tempColor);
    });

    meshRef.current.instanceMatrix.needsUpdate = true;
    if (meshRef.current.instanceColor) {
      meshRef.current.instanceColor.needsUpdate = true;
    }
    rest.settle(stillAnimating);
    if (stillAnimating) invalidate();
  });

  if (borderEdgeData.length === 0) return null;

  return (
    <instancedMesh ref={meshRef} args={[undefined, undefined, borderEdgeData.length]} frustumCulled={false}>
      <boxGeometry args={[1, 1, 1]} />
      <meshBasicMaterial transparent opacity={0.9} />
    </instancedMesh>
  );
}

// ============================================================================
// Directory Fills
// ============================================================================

interface DirectoryFillsProps {
  districts: CityDistrict[];
  centerOffset: { x: number; z: number };
  highlightLayers: HighlightLayer[];
  growProgress: number;
  onHighlightClick?: (path: string, layer: HighlightLayer, event: MouseEvent) => void;
  onHighlightHover?: (path: string | null, layer: HighlightLayer | null) => void;
}

function DirectoryFills({
  districts,
  centerOffset,
  highlightLayers,
  growProgress,
  onHighlightClick,
  onHighlightHover,
}: DirectoryFillsProps) {
  const invalidate = useThree((s) => s.invalidate);
  const hoveredRef = useRef<string | null>(null);
  const materialRefs = useRef<Map<string, THREE.MeshBasicMaterial>>(new Map());
  const originalsRef = useRef<Map<string, { color: THREE.Color; opacity: number }>>(new Map());
  const cursorCleanupRef = useRef<(() => void) | null>(null);

  const fillItems = useMemo(() => {
    const items: Array<{ layer: HighlightLayer; item: LayerItem }> = [];
    for (const layer of highlightLayers) {
      if (!layer.enabled) continue;
      for (const item of layer.items) {
        if (item.type === 'directory' && (item.renderStrategy ?? 'border') === 'fill') {
          items.push({ layer, item });
        }
      }
    }
    return items.sort((a, b) => b.layer.priority - a.layer.priority);
  }, [highlightLayers]);

  const fillPlanes = useMemo(() => {
    const planes: Array<{
      district: CityDistrict;
      color: string;
      opacity: number;
      priority: number;
      interactive: boolean;
      layer: HighlightLayer;
    }> = [];

    for (const { layer, item } of fillItems) {
      const dir = item.path.replace(/^\/+|\/+$/g, '');
      const district = districts.find((d) => d.path === dir || d.path === item.path);
      if (!district) continue;

      const existing = planes.find((p) => p.district.path === district.path);
      if (existing && existing.priority >= (layer.priority ?? 0)) continue;

      if (existing) {
        const idx = planes.indexOf(existing);
        planes[idx] = {
          district, color: layer.color, opacity: layer.opacity ?? 0.3,
          priority: layer.priority ?? 0, interactive: item.interactive ?? false, layer,
        };
      } else {
        planes.push({
          district, color: layer.color, opacity: layer.opacity ?? 0.3,
          priority: layer.priority ?? 0, interactive: item.interactive ?? false, layer,
        });
      }
    }
    return planes;
  }, [fillItems, districts]);

  useEffect(() => { invalidate(); }, [fillPlanes, invalidate]);

  if (fillPlanes.length === 0) {
    if (fillItems.length > 0) {
      console.warn('[DirectoryFills] fillItems found but no districts matched:', fillItems.map(i => i.item.path), 'district paths:', districts.map(d => d.path));
    }
    return null;
  }

  const applyHover = (path: string, hovered: boolean) => {
    const mat = materialRefs.current.get(path);
    const orig = originalsRef.current.get(path);
    if (!mat || !orig) return;
    if (hovered) {
      mat.opacity = Math.max(orig.opacity - 0.15, 0);
      document.body.style.cursor = 'pointer';
      cursorCleanupRef.current = () => { document.body.style.cursor = ''; };
    } else {
      mat.opacity = orig.opacity;
      cursorCleanupRef.current?.();
      cursorCleanupRef.current = null;
    }
    requestAnimationFrame(() => invalidate());
  };

  const FILL_HEIGHT = 12;

  return (
    <group>
      {fillPlanes.map(({ district, color, opacity, interactive, layer }) => {
        const { worldBounds } = district;
        const width = worldBounds.maxX - worldBounds.minX;
        const depth = worldBounds.maxZ - worldBounds.minZ;
        const centerX = (worldBounds.minX + worldBounds.maxX) / 2 - centerOffset.x;
        const centerZ = (worldBounds.minZ + worldBounds.maxZ) / 2 - centerOffset.z;

        const handlePointerMove = interactive
          ? (e: ThreeEvent<PointerEvent>) => {
              e.stopPropagation();
              if (hoveredRef.current !== district.path) {
                if (hoveredRef.current) applyHover(hoveredRef.current, false);
                hoveredRef.current = district.path;
                applyHover(district.path, true);
                onHighlightHover?.(district.path, layer);
              }
            }
          : undefined;
        const handlePointerOut = interactive
          ? (e: ThreeEvent<PointerEvent>) => {
              e.stopPropagation();
              if (hoveredRef.current === district.path) {
                hoveredRef.current = null;
                applyHover(district.path, false);
                onHighlightHover?.(null, null);
              }
            }
          : undefined;
        const handleClick = interactive
          ? (e: ThreeEvent<MouseEvent>) => {
              e.stopPropagation();
              onHighlightClick?.(district.path, layer, e.nativeEvent);
            }
          : undefined;

        return (
          <mesh
            key={`fill-${district.path}`}
            position={[centerX, FILL_HEIGHT * growProgress, centerZ]}
            rotation={[-Math.PI / 2, 0, 0]}
            renderOrder={1}
            onPointerMove={handlePointerMove}
            onPointerOut={handlePointerOut}
            onClick={handleClick}
          >
            <planeGeometry args={[width, depth]} />
            <meshBasicMaterial
              ref={(mat) => {
                if (mat) {
                  materialRefs.current.set(district.path, mat);
                  originalsRef.current.set(district.path, {
                    color: new THREE.Color(color), opacity,
                  });
                }
              }}
              color={color}
              transparent
              opacity={opacity}
              depthWrite={false}
              depthTest={false}
            />
          </mesh>
        );
      })}
    </group>
  );
}

// ============================================================================
// Instanced Buildings
// ============================================================================

interface InstancedBuildingsProps {
  buildings: CityBuilding[];
  centerOffset: { x: number; z: number };
  onHover?: (building: CityBuilding | null) => void;
  onClick?: (building: CityBuilding, event: MouseEvent) => void;
  hoveredIndex: number | null;
  selectedIndex: number | null;
  growProgress: number;
  animationConfig: AnimationConfig;
  heightScaling: HeightScaling;
  linearScale: number;
  flatPatterns: FlatPattern[];
  staggerIndices: number[];
  focusDirectory: string | null;
  highlightLayers: HighlightLayer[];
  visibilityLayers: HighlightLayer[];
  isolationMode: IsolationMode;
  defaultBuildingColor?: string;
  modifiedFiles?: Record<string, { lineDelta: number }>;
  /** Whole-city alpha multiplier (0–1), eased per-frame toward full opacity. */
  cityDim?: number;
  /** Opacity of the buildings outside the highlight in 'fade' isolation. */
  isolationOpacity?: number;
}

function InstancedBuildings({
  buildings,
  centerOffset,
  onHover,
  onClick,
  hoveredIndex,
  selectedIndex,
  growProgress,
  animationConfig,
  heightScaling,
  linearScale,
  flatPatterns,
  staggerIndices,
  focusDirectory,
  highlightLayers,
  visibilityLayers,
  isolationMode,
  defaultBuildingColor,
  modifiedFiles,
  cityDim = 1,
  isolationOpacity = 0,
}: InstancedBuildingsProps) {
  const meshRef = useRef<THREE.InstancedMesh>(null);
  const startTimeRef = useRef<number | null>(null);
  const tempObject = useMemo(() => new THREE.Object3D(), []);
  const tempColor = useMemo(() => new THREE.Color(), []);
  const invalidate = useThree((s) => s.invalidate);
  const buildingMaterialRef = useRef<THREE.MeshBasicMaterial | THREE.MeshStandardMaterial>(null);
  const look = useCityLook();
  const cityDimRef = useRef(1);
  const cityDimTargetRef = useRef(1);
  const dimEaseRef = useRef<{ start: number; from: number; to: number } | null>(null);

  useEffect(() => {
    cityDimTargetRef.current = cityDim;
  }, [cityDim]);

  const heightMultipliersRef = useRef<Float32Array | null>(null);
  const targetMultipliersRef = useRef<Float32Array | null>(null);
  const dimMultipliersRef = useRef<Float32Array | null>(null);
  const targetDimRef = useRef<Float32Array | null>(null);
  const hiddenRef = useRef<Uint8Array | null>(null);
  // 'fade' isolation: each building's own opacity, where it is and where it is going, and the
  // buffer the shader reads it from.
  const alphaRef = useRef<Float32Array | null>(null);
  const targetAlphaRef = useRef<Float32Array | null>(null);
  const alphaAttributeRef = useRef<THREE.InstancedBufferAttribute | null>(null);
  const anyFadedRef = useRef(false);
  // Counted up on each frame that moves the buildings, for the edges and borders that follow them.
  const instanceVersionRef = useRef(0);
  const rest = useInstanceRest();

  const hasActiveHighlightLayers = useMemo(() => {
    return layersHighlightFiles(visibilityLayers);
  }, [visibilityLayers]);

  const hasModifiedFilesIsolation = !!modifiedFiles;

  const interactiveFillDirs = useMemo(() => {
    const dirs: string[] = [];
    for (const layer of highlightLayers) {
      if (!layer.enabled) continue;
      for (const item of layer.items) {
        if (item.type === 'directory' && (item.renderStrategy ?? 'border') === 'fill' && item.interactive) {
          dirs.push(item.path);
        }
      }
    }
    return dirs;
  }, [highlightLayers]);

  const narrowedDirectories = useMemo(() => {
    const dirs: string[] = [];
    const files: string[] = [];
    for (const layer of visibilityLayers) {
      if (!layer.enabled) continue;
      for (const item of layer.items) {
        if (item.type === 'directory') dirs.push(item.path);
        else if (item.type === 'file') files.push(item.path);
      }
    }
    const narrowed = new Set<string>();
    for (const dir of dirs) {
      for (const f of files) {
        if (f === dir || f.startsWith(dir + '/')) {
          narrowed.add(dir);
          break;
        }
      }
    }
    return narrowed;
  }, [visibilityLayers]);

  // What each building's flatten and dim state is filed under. The arrays are
  // indexed by position in `buildings`, so when the list changes (a file added,
  // removed or reordered) each building's state is carried over by path. A city
  // that lies flat stays flat when one building joins it.
  const multiplierPathsRef = useRef<string[] | null>(null);
  const freshRef = useRef<Uint8Array | null>(null);
  // These three run before the next frame is drawn, not after it: a frame drawn between a change
  // of the building list and its state being carried over would show each building in its
  // neighbour's state, which reads as a flash.
  useLayoutEffect(() => {
    if (buildings.length === 0) return;
    const prevPaths = multiplierPathsRef.current;
    const prevHeight = heightMultipliersRef.current;
    if (
      prevPaths && prevHeight && prevPaths.length === buildings.length &&
      buildings.every((b, i) => prevPaths[i] === b.path)
    ) {
      return;
    }
    const count = buildings.length;
    const initialDim = hasModifiedFilesIsolation ? 0 : 1;
    const height = new Float32Array(count).fill(1);
    const targetHeight = new Float32Array(count).fill(1);
    const dim = new Float32Array(count).fill(initialDim);
    const targetDim = new Float32Array(count).fill(initialDim);
    const hidden = new Uint8Array(count);
    const alpha = new Float32Array(count).fill(1);
    const targetAlpha = new Float32Array(count).fill(1);
    const fresh = new Uint8Array(count);
    if (prevPaths && prevHeight) {
      const prevIndex = new Map(prevPaths.map((path, i) => [path, i]));
      buildings.forEach((b, i) => {
        const j = prevIndex.get(b.path);
        if (j === undefined) {
          // New to a city already on screen: it starts at whatever state it is given, not by easing into it.
          fresh[i] = 1;
          return;
        }
        height[i] = prevHeight[j];
        targetHeight[i] = targetMultipliersRef.current![j];
        dim[i] = dimMultipliersRef.current![j];
        targetDim[i] = targetDimRef.current![j];
        hidden[i] = hiddenRef.current![j];
        alpha[i] = alphaRef.current?.[j] ?? 1;
        targetAlpha[i] = targetAlphaRef.current?.[j] ?? 1;
      });
    }
    heightMultipliersRef.current = height;
    targetMultipliersRef.current = targetHeight;
    dimMultipliersRef.current = dim;
    targetDimRef.current = targetDim;
    hiddenRef.current = hidden;
    alphaRef.current = alpha;
    targetAlphaRef.current = targetAlpha;
    freshRef.current = fresh;
    multiplierPathsRef.current = buildings.map(b => b.path);
  }, [buildings, hasModifiedFilesIsolation]);

  const prevHasIsolationRef = useRef(hasModifiedFilesIsolation);
  useLayoutEffect(() => {
    if (hasModifiedFilesIsolation && !prevHasIsolationRef.current && dimMultipliersRef.current) {
      dimMultipliersRef.current.fill(0);
      if (meshRef.current && buildingData.length > 0) {
        buildingData.forEach((data, i) => {
          tempColor.set(data.color);
          const gray = 0.3;
          tempColor.r = gray;
          tempColor.g = gray;
          tempColor.b = gray;
          meshRef.current!.setColorAt(i, tempColor);
        });
        if (meshRef.current.instanceColor) {
          meshRef.current.instanceColor.needsUpdate = true;
        }
        invalidate();
      }
    }
    prevHasIsolationRef.current = hasModifiedFilesIsolation;
  }, [hasModifiedFilesIsolation]);

  useLayoutEffect(() => {
    if (!targetMultipliersRef.current || !targetDimRef.current || !hiddenRef.current) return;

    buildings.forEach((building, index) => {
      let shouldCollapse = false;
      let shouldDim = false;
      let shouldHide = false;
      let shouldFade = false;

      const isInFocusDirectory = focusDirectory
        ? isPathInDirectory(building.path, focusDirectory)
        : true;

      const layerMatches = hasActiveHighlightLayers
        ? getLayerMatchesForPath(building.path, visibilityLayers)
        : [];
      const isSpecificallyHighlighted = hasActiveHighlightLayers
        ? layerMatches.some(m =>
            m.item.type === 'file' || !narrowedDirectories.has(m.item.path),
          )
        : hasModifiedFilesIsolation
          ? modifiedFiles![building.path] !== undefined
          : true;

      if (focusDirectory && (hasActiveHighlightLayers || hasModifiedFilesIsolation) && isolationMode === 'collapse') {
        shouldCollapse = !isInFocusDirectory;
        shouldDim = isInFocusDirectory && !isSpecificallyHighlighted;
      } else if (focusDirectory && (hasActiveHighlightLayers || hasModifiedFilesIsolation) && isolationMode === 'hide') {
        shouldCollapse = !isInFocusDirectory;
        shouldHide = isInFocusDirectory && !isSpecificallyHighlighted;
      } else if (focusDirectory) {
        shouldCollapse = !isInFocusDirectory;
      } else if ((hasActiveHighlightLayers || hasModifiedFilesIsolation) && isolationMode === 'collapse') {
        shouldCollapse = !isSpecificallyHighlighted;
      } else if ((hasActiveHighlightLayers || hasModifiedFilesIsolation) && isolationMode === 'hide') {
        shouldHide = !isSpecificallyHighlighted;
      } else if ((hasActiveHighlightLayers || hasModifiedFilesIsolation) && isolationMode === 'fade') {
        shouldFade = !isSpecificallyHighlighted;
      }
      if (focusDirectory && isolationMode === 'fade') {
        // With a focused directory, 'fade' fades what is outside it and leaves it standing.
        shouldCollapse = false;
        shouldFade = !isInFocusDirectory || shouldFade;
      }

      if (shouldCollapse || shouldDim) {
        targetMultipliersRef.current![index] = 0.05;
      } else {
        targetMultipliersRef.current![index] = 1;
      }
      targetDimRef.current![index] = shouldCollapse ? 0 : 1;
      hiddenRef.current![index] = shouldHide ? 1 : 0;
      if (targetAlphaRef.current) targetAlphaRef.current[index] = shouldFade ? isolationOpacity : 1;
      if (freshRef.current?.[index]) {
        if (alphaRef.current && targetAlphaRef.current) alphaRef.current[index] = targetAlphaRef.current[index];
        heightMultipliersRef.current![index] = targetMultipliersRef.current![index];
        dimMultipliersRef.current![index] = targetDimRef.current![index];
        freshRef.current[index] = 0;
      }
    });
    // Something may now be on its way to another opacity: the frame loop has to run to take it there.
    invalidate();
  }, [focusDirectory, buildings, visibilityLayers, isolationMode, isolationOpacity, hasActiveHighlightLayers, narrowedDirectories, hasModifiedFilesIsolation, modifiedFiles]);

  // The shader takes each building's opacity from a buffer of its own. The material is patched
  // once; the buffer is made again whenever the number of buildings changes.
  const patchMaterial = useCallback((shader: { vertexShader: string; fragmentShader: string }) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float instanceAlpha;\nvarying float vInstanceAlpha;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvInstanceAlpha = instanceAlpha;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vInstanceAlpha;')
      .replace(
        '#include <color_fragment>',
        '#include <color_fragment>\ndiffuseColor.a *= vInstanceAlpha;\nif (diffuseColor.a < 0.004) discard;',
      );
  }, []);

  // A building that has faded out should not leave a shadow behind. The shadow pass draws with
  // a material of its own, so it needs the same per-building opacity to know which ones to skip.
  const shadowMaterial = useMemo(() => {
    const made = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
    made.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nattribute float instanceAlpha;\nvarying float vInstanceAlpha;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvInstanceAlpha = instanceAlpha;');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying float vInstanceAlpha;')
        .replace('#include <clipping_planes_fragment>', '#include <clipping_planes_fragment>\nif (vInstanceAlpha < 0.5) discard;');
    };
    return made;
  }, []);
  useEffect(() => () => shadowMaterial.dispose(), [shadowMaterial]);

  const buildingData = useMemo(() => {
    const staggerStep = resolveStaggerDelay(animationConfig, staggerIndices.length);
    return buildings.map((building, index) => {
      const [width, , depth] = building.dimensions;
      const fullHeight = calculateBuildingHeight(building, heightScaling, linearScale, flatPatterns);
      const hasAnyLayerMatch = highlightLayers && getLayerMatchesForPath(building.path, highlightLayers).length > 0;
      const layerFill = hasAnyLayerMatch ? getHighlightForPath(building.path, highlightLayers!) : null;
      const color = layerFill?.color
        ?? (hasAnyLayerMatch ? getColorForFile(building) : defaultBuildingColor)
        ?? getColorForFile(building);

      const x = building.position.x - centerOffset.x;
      const z = building.position.z - centerOffset.z;
      const staggerIndex = staggerIndices[index] ?? index;
      const staggerDelayMs = staggerStep * staggerIndex;

      return {
        building, index, width, depth, fullHeight, color, x, z, staggerDelayMs,
      };
    });
  }, [
    buildings, centerOffset, heightScaling, linearScale, flatPatterns,
    staggerIndices, animationConfig, defaultBuildingColor, highlightLayers,
  ]);

  const minHeight = 0.3;
  const baseOffset = 0.2;
  const springDuration = computeSpringDuration(animationConfig);

  const initializedRef = useRef(false);

  useLayoutEffect(() => {
    if (!meshRef.current || buildingData.length === 0) return;

    if (hasModifiedFilesIsolation && dimMultipliersRef.current && targetDimRef.current) {
      for (let i = 0; i < dimMultipliersRef.current.length; i++) {
        dimMultipliersRef.current[i] = targetDimRef.current[i];
      }
    }

    const geometry = meshRef.current.geometry;
    const existing = geometry.getAttribute('instanceAlpha') as THREE.InstancedBufferAttribute | undefined;
    if (!existing || existing.count !== buildingData.length) {
      const attribute = new THREE.InstancedBufferAttribute(new Float32Array(buildingData.length).fill(1), 1);
      attribute.setUsage(THREE.DynamicDrawUsage);
      geometry.setAttribute('instanceAlpha', attribute);
      alphaAttributeRef.current = attribute;
    } else {
      alphaAttributeRef.current = existing;
    }
    if (alphaRef.current && alphaAttributeRef.current) {
      (alphaAttributeRef.current.array as Float32Array).set(alphaRef.current.subarray(0, buildingData.length));
      alphaAttributeRef.current.needsUpdate = true;
    }

    buildingData.forEach((data, instanceIndex) => {
      const { width, depth, x, z, color, fullHeight } = data;
      const multiplier = heightMultipliersRef.current?.[instanceIndex] ?? 1;
      const height = growProgress * fullHeight * multiplier + minHeight;
      const yPosition = height / 2 + baseOffset;

      tempObject.position.set(x, yPosition, z);
      tempObject.scale.set(width, height, depth);
      tempObject.updateMatrix();
      meshRef.current!.setMatrixAt(instanceIndex, tempObject.matrix);

      const dim = targetDimRef.current?.[instanceIndex] ?? 1;
      tempColor.set(color);
      if (dim < 0.5) {
        const grayAmount = 1 - dim * 2;
        const gray = 0.3;
        tempColor.r = tempColor.r * (1 - grayAmount) + gray * grayAmount;
        tempColor.g = tempColor.g * (1 - grayAmount) + gray * grayAmount;
        tempColor.b = tempColor.b * (1 - grayAmount) + gray * grayAmount;
      }
      meshRef.current!.setColorAt(instanceIndex, tempColor);
    });

    meshRef.current.instanceMatrix.needsUpdate = true;
    if (meshRef.current.instanceColor) {
      meshRef.current.instanceColor.needsUpdate = true;
    }
    meshRef.current.computeBoundingSphere();
    invalidate();

    initializedRef.current = true;
  }, [buildingData, growProgress, tempObject, tempColor, minHeight, baseOffset, invalidate]);

  useFrame(({ clock }) => {
    if (!meshRef.current || buildingData.length === 0) return;
    if (!heightMultipliersRef.current || !targetMultipliersRef.current) return;

    let stillAnimating = false;

    // Whole-city alpha: ease toward the target `cityDim` in lockstep with the
    // camera focus move (same 0.7s smoothstep duration as FLAT_EASE_DURATION_S),
    // so the dim never front-loads ahead of the zoom. Then apply as real
    // per-city material opacity.
    const dimTarget = cityDimTargetRef.current;
    let dimEased = cityDimRef.current;
    if (Math.abs(dimTarget - dimEased) > 0.001) {
      const ease = dimEaseRef.current;
      if (!ease || ease.to !== dimTarget) {
        dimEaseRef.current = { start: clock.elapsedTime, from: dimEased, to: dimTarget };
      }
      const e = dimEaseRef.current!;
      const t = Math.min(1, Math.max(0, (clock.elapsedTime - e.start) / 0.7));
      const p = t >= 1 ? 1 : t * t * (3 - 2 * t);
      dimEased = e.from + (e.to - e.from) * p;
      if (t < 1) stillAnimating = true;
    } else {
      dimEaseRef.current = null;
    }
    cityDimRef.current = dimEased;
    if (buildingMaterialRef.current) {
      const mat = buildingMaterialRef.current;
      mat.opacity = cityDimRef.current;
      const wantTransparent = cityDimRef.current < 0.999 || anyFadedRef.current;
      if (mat.transparent !== wantTransparent) {
        mat.transparent = wantTransparent;
        mat.needsUpdate = true;
      }
    }

    // The whole-city dim above is a material value; the instances below only need rewriting
    // when a building is moving or something they are built from has changed.
    if (rest.isResting()) {
      if (stillAnimating) invalidate();
      return;
    }
    stillAnimating = false;

    if (startTimeRef.current === null && growProgress > 0) {
      startTimeRef.current = clock.elapsedTime * 1000;
    }

    const currentTime = clock.elapsedTime * 1000;
    const animStartTime = startTimeRef.current ?? currentTime;
    const collapseSpeed = 0.08;
    const SETTLE_EPS = 0.001;
    const alphas = alphaRef.current;
    const targetAlphas = targetAlphaRef.current;
    const alphaBuffer = alphaAttributeRef.current?.array as Float32Array | undefined;
    let anyFaded = false;

    buildingData.forEach((data, instanceIndex) => {
      if (alphas && targetAlphas) {
        let a = alphas[instanceIndex] + (targetAlphas[instanceIndex] - alphas[instanceIndex]) * collapseSpeed;
        if (Math.abs(targetAlphas[instanceIndex] - a) < SETTLE_EPS) a = targetAlphas[instanceIndex];
        else stillAnimating = true;
        alphas[instanceIndex] = a;
        if (a < 0.999) anyFaded = true;
        if (alphaBuffer && instanceIndex < alphaBuffer.length) alphaBuffer[instanceIndex] = a;
      }

      const { width, depth, fullHeight, x, z, staggerDelayMs } = data;
      const isHidden = hiddenRef.current?.[instanceIndex] === 1;

      if (isHidden) {
        tempObject.position.set(x, baseOffset, z);
        tempObject.scale.set(0, 0, 0);
        tempObject.updateMatrix();
        meshRef.current!.setMatrixAt(instanceIndex, tempObject.matrix);
        return;
      }

      const currentMultiplier = heightMultipliersRef.current![instanceIndex];
      const targetMultiplier = targetMultipliersRef.current![instanceIndex];
      let newMultiplier = currentMultiplier + (targetMultiplier - currentMultiplier) * collapseSpeed;
      if (Math.abs(targetMultiplier - newMultiplier) < SETTLE_EPS) newMultiplier = targetMultiplier;
      else stillAnimating = true;
      heightMultipliersRef.current![instanceIndex] = newMultiplier;

      const currentDim = dimMultipliersRef.current![instanceIndex];
      const targetDim = targetDimRef.current![instanceIndex];
      let newDim = currentDim + (targetDim - currentDim) * collapseSpeed;
      if (Math.abs(targetDim - newDim) < SETTLE_EPS) newDim = targetDim;
      else stillAnimating = true;
      dimMultipliersRef.current![instanceIndex] = newDim;

      const elapsed = currentTime - animStartTime - staggerDelayMs;
      let animProgress = growProgress;

      if (growProgress > 0 && elapsed >= 0) {
        const t = Math.min(elapsed / springDuration, 1);
        const eased = 1 - Math.pow(1 - t, 3);
        animProgress = eased * growProgress;
        if (t < 1) stillAnimating = true;
      } else if (growProgress > 0 && elapsed < 0) {
        animProgress = 0;
        stillAnimating = true;
      }

      const height = animProgress * fullHeight * newMultiplier + minHeight;
      const yPosition = height / 2 + baseOffset;

      const isHovered = hoveredIndex === data.index;
      const isSelected = selectedIndex === data.index;
      const scale = isSelected ? 1.08 : isHovered ? 1.05 : 1;

      tempObject.position.set(x, yPosition, z);
      tempObject.scale.set(width * scale, height, depth * scale);
      tempObject.updateMatrix();
      meshRef.current!.setMatrixAt(instanceIndex, tempObject.matrix);

      tempColor.set(data.color);
      if (newDim < 0.5) {
        const grayAmount = 1 - newDim * 2;
        const gray = 0.3;
        tempColor.r = tempColor.r * (1 - grayAmount) + gray * grayAmount;
        tempColor.g = tempColor.g * (1 - grayAmount) + gray * grayAmount;
        tempColor.b = tempColor.b * (1 - grayAmount) + gray * grayAmount;
      }
      if (isSelected) {
        tempColor.multiplyScalar(1.4);
      } else if (isHovered) {
        tempColor.multiplyScalar(1.2);
      }
      meshRef.current!.setColorAt(instanceIndex, tempColor);
    });

    meshRef.current.instanceMatrix.needsUpdate = true;
    if (meshRef.current.instanceColor) {
      meshRef.current.instanceColor.needsUpdate = true;
    }
    if (alphaAttributeRef.current) alphaAttributeRef.current.needsUpdate = true;
    anyFadedRef.current = anyFaded;
    meshRef.current.computeBoundingSphere();
    rest.settle(stillAnimating);
    instanceVersionRef.current += 1;
    // Always one frame more, whether or not anything is still moving: the edges and borders read
    // these heights a frame behind, so the buildings' last move needs a frame for them to catch up.
    invalidate();
  });

  // Kept between renders, so the edges are not rebuilt from a new list on each one.
  const edgeBuildings = useMemo(
    () => buildingData.map(d => ({
      width: d.width, depth: d.depth, fullHeight: d.fullHeight,
      x: d.x, z: d.z, staggerDelayMs: d.staggerDelayMs, buildingIndex: d.index,
    })),
    [buildingData],
  );

  const isPathUnderInteractiveFill = useCallback(
    (path: string) => interactiveFillDirs.some(dir => path === dir || path.startsWith(dir + '/')),
    [interactiveFillDirs],
  );

  const handlePointerMove = useCallback(
    (e: ThreeEvent<PointerEvent>) => {
      if (e.instanceId !== undefined && e.instanceId < buildingData.length) {
        const data = buildingData[e.instanceId];
        if (!isPathUnderInteractiveFill(data.building.path)) {
          e.stopPropagation();
          onHover?.(data.building);
        }
      }
    },
    [buildingData, onHover, isPathUnderInteractiveFill],
  );

  const handlePointerOut = useCallback(
    (e: ThreeEvent<PointerEvent>) => {
      if (e.instanceId != null && e.instanceId < buildingData.length && isPathUnderInteractiveFill(buildingData[e.instanceId].building.path)) {
        return;
      }
      onHover?.(null);
    },
    [buildingData, onHover, isPathUnderInteractiveFill],
  );

  const handleClick = useCallback(
    (e: ThreeEvent<MouseEvent>) => {
      if (e.instanceId !== undefined && e.instanceId < buildingData.length) {
        const data = buildingData[e.instanceId];
        if (!isPathUnderInteractiveFill(data.building.path)) {
          e.stopPropagation();
          onClick?.(data.building, e.nativeEvent);
        }
      }
    },
    [buildingData, onClick, isPathUnderInteractiveFill],
  );

  if (buildingData.length === 0) return null;

  return (
    <group>
      <instancedMesh
        ref={meshRef}
        args={[undefined, undefined, buildingData.length]}
        onPointerMove={handlePointerMove}
        onPointerOut={handlePointerOut}
        onClick={handleClick}
        frustumCulled={false}
        castShadow={look === 'cinematic'}
        receiveShadow={look === 'cinematic'}
        customDepthMaterial={shadowMaterial}
      >
        <boxGeometry args={[1, 1, 1]} />
        {look === 'cinematic' ? (
          <meshStandardMaterial
            key="lit"
            ref={buildingMaterialRef as React.Ref<THREE.MeshStandardMaterial>}
            roughness={0.5}
            metalness={0}
            onBeforeCompile={patchMaterial}
          />
        ) : (
          <meshBasicMaterial
            key="flat"
            ref={buildingMaterialRef as React.Ref<THREE.MeshBasicMaterial>}
            onBeforeCompile={patchMaterial}
          />
        )}
      </instancedMesh>

      <BuildingEdges
        buildings={edgeBuildings}
        growProgress={growProgress}
        minHeight={minHeight}
        baseOffset={baseOffset}
        springDuration={springDuration}
        heightMultipliersRef={heightMultipliersRef}
        hiddenRef={hiddenRef}
        alphaRef={alphaRef}
        instanceVersionRef={instanceVersionRef}
      />

      <BorderHighlights
        buildings={buildings}
        centerOffset={centerOffset}
        highlightLayers={highlightLayers}
        growProgress={growProgress}
        minHeight={minHeight}
        baseOffset={baseOffset}
        springDuration={springDuration}
        heightMultipliersRef={heightMultipliersRef}
        instanceVersionRef={instanceVersionRef}
        heightScaling={heightScaling}
        linearScale={linearScale}
        flatPatterns={flatPatterns}
        staggerIndices={staggerIndices}
        animationConfig={animationConfig}
      />
    </group>
  );
}

// ============================================================================
// Building Icons
// ============================================================================

interface BuildingIconsProps {
  buildings: CityBuilding[];
  centerOffset: { x: number; z: number };
  growProgress: number;
  heightScaling: HeightScaling;
  linearScale: number;
  flatPatterns: FlatPattern[];
  highlightLayers: HighlightLayer[];
  visibilityLayers: HighlightLayer[];
  isolationMode: IsolationMode;
  hasActiveHighlights: boolean;
  modifiedFiles?: Record<string, { lineDelta: number }>;
  /** Whole-city alpha multiplier (0–1) applied to every icon. */
  cityDim?: number;
  /** Opacity of the icons outside the highlight in 'fade' isolation. */
  isolationOpacity?: number;
}

/** One icon in a batch: where it sits, how tall its building grows, and how big it is drawn. */
interface IconInstance {
  x: number;
  z: number;
  targetHeight: number;
  iconSize: number;
}

interface IconBatchProps {
  texture: THREE.Texture;
  opacity: number;
  instances: IconInstance[];
  growProgress: number;
  /** Whole-city alpha multiplier (0–1), eased per-frame toward full opacity. */
  cityDim: number;
}

const noRaycast = () => null;

const iconRotation = new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.PI / 2, 0, 0));
const iconPosition = new THREE.Vector3();
const iconScale = new THREE.Vector3();
const iconMatrix = new THREE.Matrix4();

/**
 * Every icon that shares a texture and an opacity, as one instanced mesh: one draw for the batch,
 * where a mesh for each file is one draw for each, on every frame.
 */
function IconBatch({ texture, opacity, instances, growProgress, cityDim }: IconBatchProps) {
  const meshRef = useRef<THREE.InstancedMesh>(null);
  const materialRef = useRef<THREE.MeshBasicMaterial>(null);
  const cityDimRef = useRef(1);
  const dimEaseRef = useRef<{ start: number; from: number; to: number } | null>(null);
  const invalidate = useThree((s) => s.invalidate);

  useLayoutEffect(() => {
    const mesh = meshRef.current;
    if (!mesh) return;
    const minHeight = 0.3;
    const baseOffset = 0.2;
    const flatY = minHeight + baseOffset + 0.5;
    instances.forEach((instance, index) => {
      const height = growProgress * instance.targetHeight + minHeight;
      const grownY = height + baseOffset + 0.5;
      iconPosition.set(instance.x, flatY + (grownY - flatY) * growProgress, instance.z);
      iconScale.set(instance.iconSize, instance.iconSize, 1);
      mesh.setMatrixAt(index, iconMatrix.compose(iconPosition, iconRotation, iconScale));
    });
    mesh.instanceMatrix.needsUpdate = true;
    invalidate();
  }, [instances, growProgress, invalidate]);

  useFrame(({ clock }) => {
    // Icon fade tracks the whole-city camera-focus dim (0.7s smoothstep), so
    // icons and buildings dim in lockstep instead of icons front-loading.
    let dimEased = cityDimRef.current;
    if (Math.abs(cityDim - dimEased) > 0.001) {
      const ease = dimEaseRef.current;
      if (!ease || ease.to !== cityDim) {
        dimEaseRef.current = { start: clock.elapsedTime, from: dimEased, to: cityDim };
      }
      const e = dimEaseRef.current!;
      const t = Math.min(1, Math.max(0, (clock.elapsedTime - e.start) / 0.7));
      const p = t >= 1 ? 1 : t * t * (3 - 2 * t);
      dimEased = e.from + (e.to - e.from) * p;
      if (t < 1) invalidate();
    } else {
      dimEaseRef.current = null;
    }
    cityDimRef.current = dimEased;
    if (materialRef.current) {
      materialRef.current.opacity = opacity * cityDimRef.current;
    }
  });

  return (
    <instancedMesh
      ref={meshRef}
      // An instanced mesh cannot grow, so a batch of a new size is a new mesh.
      key={instances.length}
      args={[undefined, undefined, instances.length]}
      raycast={noRaycast}
      frustumCulled={false}
    >
      <planeGeometry args={[1, 1]} />
      <meshBasicMaterial
        ref={materialRef}
        map={texture}
        transparent
        opacity={0.8}
        depthTest={true}
        depthWrite={false}
        side={THREE.DoubleSide}
      />
    </instancedMesh>
  );
}

function BuildingIcons({
  buildings,
  centerOffset,
  growProgress,
  heightScaling,
  linearScale,
  flatPatterns,
  visibilityLayers,
  isolationMode,
  hasActiveHighlights,
  modifiedFiles,
  cityDim = 1,
  isolationOpacity = 0,
}: BuildingIconsProps) {
  const narrowedDirectories = useMemo(() => {
    const dirs: string[] = [];
    const files: string[] = [];
    for (const layer of visibilityLayers) {
      if (!layer.enabled) continue;
      for (const item of layer.items) {
        if (item.type === 'directory') dirs.push(item.path);
        else if (item.type === 'file') files.push(item.path);
      }
    }
    const narrowed = new Set<string>();
    for (const dir of dirs) {
      for (const f of files) {
        if (f === dir || f.startsWith(dir + '/')) {
          narrowed.add(dir);
          break;
        }
      }
    }
    return narrowed;
  }, [visibilityLayers]);

  const hasModifiedFilesIsolation = !!modifiedFiles;

  const buildingsWithIcons = useMemo(() => {
    return buildings
      .map((building) => {
        const config = getConfigForFile(building);
        if (!config.icon) return null;

        const matches = getLayerMatchesForPath(building.path, visibilityLayers);
        const isSpecificallyHighlighted = matches.some(
          m => m.item.type === 'file' || !narrowedDirectories.has(m.item.path),
        );
        const shouldDim = (hasActiveHighlights || hasModifiedFilesIsolation) && !isSpecificallyHighlighted && !(hasModifiedFilesIsolation && modifiedFiles?.[building.path] !== undefined);
        const shouldHide =
          (hasActiveHighlights || hasModifiedFilesIsolation) && (isolationMode === 'hide' || (hasModifiedFilesIsolation && modifiedFiles?.[building.path] === undefined)) && !isSpecificallyHighlighted;
        const shouldCollapse = shouldDim && isolationMode === 'collapse';

        if (shouldHide || shouldCollapse) return null;

        const fullHeight = calculateBuildingHeight(building, heightScaling, linearScale, flatPatterns);
        const targetHeight = fullHeight;
        const x = building.position.x - centerOffset.x;
        const z = building.position.z - centerOffset.z;

        return { building, config, x, z, targetHeight, shouldDim };
      })
      .filter(Boolean) as Array<{
        building: CityBuilding;
        config: FileConfigResult;
        x: number;
        z: number;
        targetHeight: number;
        shouldDim: boolean;
      }>;
  }, [
    buildings, centerOffset, visibilityLayers, isolationMode,
    hasActiveHighlights, heightScaling, linearScale, flatPatterns,
    narrowedDirectories, hasModifiedFilesIsolation, modifiedFiles,
  ]);

  // Icons that share a texture and an opacity draw together.
  const batches = useMemo(() => {
    const byKey = new Map<string, { texture: THREE.Texture; opacity: number; instances: IconInstance[] }>();
    for (const { building, config, x, z, targetHeight, shouldDim } of buildingsWithIcons) {
      const icon = config.icon!;
      const texture = getIconTexture(icon.name, icon.color || '#ffffff');
      if (!texture) continue;

      const [width, , depth] = building.dimensions;
      const minDimension = Math.min(width, depth);
      const iconSize = minDimension * (icon.size || 0.6) * 1.7;
      const opacity = !shouldDim ? 1 : isolationMode === 'transparent' ? 0.3 : isolationMode === 'fade' ? isolationOpacity : 1;

      const key = `${texture.uuid}:${opacity}`;
      let batch = byKey.get(key);
      if (!batch) {
        batch = { texture, opacity, instances: [] };
        byKey.set(key, batch);
      }
      batch.instances.push({ x, z, targetHeight, iconSize });
    }
    return Array.from(byKey, ([key, batch]) => ({ key, ...batch }));
  }, [buildingsWithIcons, isolationMode, isolationOpacity]);

  return (
    <>
      {batches.map(batch => (
        <IconBatch
          key={batch.key}
          texture={batch.texture}
          opacity={batch.opacity}
          instances={batch.instances}
          growProgress={growProgress}
          cityDim={cityDim}
        />
      ))}
    </>
  );
}

// ============================================================================
// Modified Indicator
// ============================================================================

interface ModifiedIndicatorProps {
  building: CityBuilding;
  centerOffset: { x: number; z: number };
  lineDelta: number;
}

function ModifiedIndicator({ building, centerOffset, lineDelta }: ModifiedIndicatorProps) {
  const sign = lineDelta > 0 ? '+' : '';
  const text = `${sign}${lineDelta}`;
  const color = lineDelta > 0 ? '#22c55e' : '#ef4444';

  const x = building.position.x - centerOffset.x;
  const z = building.position.z - centerOffset.z;
  const y = 10;

  const fontSize = Math.max(15, Math.min(30, building.dimensions[0] / 8));

  return (
    <Text
      position={[x, y, z]}
      rotation={[-Math.PI / 2, 0, 0]}
      fontSize={fontSize}
      color={color}
      anchorX="center"
      anchorY="middle"
      outlineWidth={fontSize * 0.06}
      outlineColor="#000000"
      renderOrder={999}
      frustumCulled={false}
    >
      {text}
      <meshBasicMaterial depthTest={false} />
    </Text>
  );
}

// ============================================================================
// District Labels
// ============================================================================

interface DistrictLabelsProps {
  districts: CityDistrict[];
  centerOffset: { x: number; z: number };
  /** The highlight colour of each directory that has one, by path. */
  highlightColors: Map<string, string>;
  growProgress: number;
  appearingProgress?: Record<string, number>;
}

/**
 * A colour as batched text needs it. A batch keeps each label's colour as a hex number and its
 * shader reads that number as linear light, where a label of its own would have it converted
 * from sRGB first. Converting here, once more than usual, makes the two come out the same.
 */
function batchedTextColor(color: string): THREE.Color {
  return new THREE.Color(color).convertSRGBToLinear();
}

const LABEL_OUTLINE_COLOR = batchedTextColor('#0f172a');

/** A batch indexes its labels with 16 bits, so a larger city is split across several. */
const LABEL_BATCH_SIZE = 8192;

/**
 * The name of every directory, as batched text: two draws for a batch (fill and outline), where a
 * text object for each directory is two draws for each, on every frame. The outlines of the
 * directories are drawn by DistrictOutlines.
 */
function DistrictLabels({ districts, centerOffset, highlightColors, growProgress, appearingProgress }: DistrictLabelsProps) {
  const invalidate = useThree((s) => s.invalidate);

  const batches = useMemo(() => {
    const made: Array<{ batch: BatchedText; labels: TroikaText[]; districts: CityDistrict[] }> = [];
    for (let start = 0; start < districts.length; start += LABEL_BATCH_SIZE) {
      const members = districts.slice(start, start + LABEL_BATCH_SIZE);
      const batch = new BatchedText();
      batch.frustumCulled = false;
      const labels = members.map(district => {
        const width = district.worldBounds.maxX - district.worldBounds.minX;
        const label = new TroikaText();
        label.text = district.path.split('/').pop() || district.path;
        label.fontSize = Math.max(6, Math.min(12, width / 3));
        label.anchorX = 'center';
        label.anchorY = 'middle';
        label.outlineWidth = 0.15;
        label.outlineColor = LABEL_OUTLINE_COLOR;
        batch.addText(label);
        return label;
      });
      made.push({ batch, labels, districts: members });
    }
    return made;
  }, [districts]);

  useEffect(
    () => () => {
      for (const { batch, labels } of batches) {
        for (const label of labels) {
          batch.removeText(label);
          label.dispose();
        }
        batch.dispose();
      }
    },
    [batches],
  );

  useLayoutEffect(() => {
    const flatRotationX = -Math.PI / 2;
    const grownRotationX = -Math.PI / 6;
    const rotationX = flatRotationX + (grownRotationX - flatRotationX) * growProgress;
    const flatY = 0.5;
    const grownY = 1.5;
    const y = flatY + (grownY - flatY) * growProgress;

    for (const { batch, labels, districts: members } of batches) {
      members.forEach((district, index) => {
        const label = labels[index];
        const { worldBounds } = district;
        const depth = worldBounds.maxZ - worldBounds.minZ;
        const centerX = (worldBounds.minX + worldBounds.maxX) / 2 - centerOffset.x;
        const centerZ = (worldBounds.minZ + worldBounds.maxZ) / 2 - centerOffset.z;

        const highlightColor = highlightColors.get(district.path);
        const appearing = appearingProgress?.[district.path] ?? 0;
        label.color = batchedTextColor(
          appearing > 0 ? highlightColor || DISTRICT_ACCENT_COLOR : highlightColor || '#cbd5e1',
        );

        const flatZ = depth / 2 - 6;
        const grownZ = depth / 2 + 2;
        // A directory that is appearing slides its label out from the middle and shrinks it to size.
        const settle = appearing > 0 ? easeOutCubic(Math.max(0, (appearing - 0.5) / 0.5)) : 0;
        const z = appearing > 0 ? lerp(0, flatZ, settle) : flatZ + (grownZ - flatZ) * growProgress;
        const scale = appearing > 0 ? lerp(10, 1, settle) : 1;

        label.position.set(centerX, y, centerZ + z);
        label.rotation.set(rotationX, 0, 0);
        label.scale.setScalar(scale);
      });
      // Laying the text out is asynchronous, so the frame that shows it has to be asked for.
      batch.sync(invalidate);
    }
    invalidate();
  }, [batches, centerOffset, highlightColors, growProgress, appearingProgress, invalidate]);

  return (
    <>
      {batches.map(({ batch }, index) => (
        <primitive key={index} object={batch} />
      ))}
    </>
  );
}

const DISTRICT_ACCENT_COLOR = '#22d3ee';
const DISTRICT_BORDER_COLOR = '#475569';

interface DistrictOutlinesProps {
  districts: CityDistrict[];
  centerOffset: { x: number; z: number };
  /** The highlight colour of each directory that has one, by path. */
  highlightColors: Map<string, string>;
  appearingProgress?: Record<string, number>;
  /** Whole-city alpha (0–1): the outlines ease to it with the buildings, so a hidden city leaves no frame behind. */
  cityDim?: number;
}

/**
 * The outline of every directory, as one set of line segments: one draw for the city, where a
 * line object for each directory is one draw for each, on every frame.
 */
function DistrictOutlines({ districts, centerOffset, highlightColors, appearingProgress, cityDim = 1 }: DistrictOutlinesProps) {
  const invalidate = useThree((s) => s.invalidate);
  const outlineMaterialRef = useRef<THREE.LineBasicMaterial>(null);
  const outlineDimRef = useRef(cityDim);
  const outlineEaseRef = useRef<{ start: number; from: number; to: number } | null>(null);
  useEffect(() => {
    invalidate();
  }, [cityDim, invalidate]);
  // The same 0.7 s smoothstep the buildings take to a new `cityDim`.
  useFrame(({ clock }) => {
    const material = outlineMaterialRef.current;
    if (!material) return;
    let dim = outlineDimRef.current;
    if (Math.abs(cityDim - dim) > 0.001) {
      let ease = outlineEaseRef.current;
      if (!ease || ease.to !== cityDim) {
        ease = { start: clock.elapsedTime, from: dim, to: cityDim };
        outlineEaseRef.current = ease;
      }
      const t = Math.min(1, (clock.elapsedTime - ease.start) / 0.7);
      dim = ease.from + (ease.to - ease.from) * (t * t * (3 - 2 * t));
      if (t >= 1) outlineEaseRef.current = null;
      outlineDimRef.current = dim;
      invalidate();
    }
    if (material.opacity !== dim) {
      material.opacity = dim;
      material.transparent = dim < 0.999;
      material.needsUpdate = true;
    }
  });

  const geometry = useMemo(() => {
    // Four sides to a directory, two ends to a side, three numbers to an end.
    const positions = new Float32Array(districts.length * 24);
    districts.forEach((district, index) => {
      const { minX, maxX, minZ, maxZ } = district.worldBounds;
      const x0 = minX - centerOffset.x;
      const x1 = maxX - centerOffset.x;
      const z0 = minZ - centerOffset.z;
      const z1 = maxZ - centerOffset.z;
      const y = -5 - district.path.split('/').length * 0.1;
      positions.set(
        [x0, y, z0, x1, y, z0, x1, y, z0, x1, y, z1, x1, y, z1, x0, y, z1, x0, y, z1, x0, y, z0],
        index * 24,
      );
    });
    const made = new THREE.BufferGeometry();
    made.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    made.setAttribute('color', new THREE.BufferAttribute(new Float32Array(districts.length * 24), 3));
    return made;
  }, [districts, centerOffset]);

  useEffect(() => () => geometry.dispose(), [geometry]);

  useLayoutEffect(() => {
    const colors = geometry.getAttribute('color') as THREE.BufferAttribute;
    const color = new THREE.Color();
    districts.forEach((district, index) => {
      const highlight = highlightColors.get(district.path);
      const appearing = (appearingProgress?.[district.path] ?? 0) > 0;
      color.set(highlight || (appearing ? DISTRICT_ACCENT_COLOR : DISTRICT_BORDER_COLOR));
      for (let vertex = 0; vertex < 8; vertex++) colors.setXYZ(index * 8 + vertex, color.r, color.g, color.b);
    });
    colors.needsUpdate = true;
    invalidate();
  }, [geometry, districts, highlightColors, appearingProgress, invalidate]);

  if (districts.length === 0) return null;

  return (
    <lineSegments geometry={geometry} renderOrder={-1} frustumCulled={false}>
      <lineBasicMaterial ref={outlineMaterialRef} vertexColors depthWrite={false} />
    </lineSegments>
  );
}

// ============================================================================
// Directory Outlines (the 'outline' render strategy)
// ============================================================================

/** How far over the ground the lines are: over a flat building, which is under one unit tall. */
const DIRECTORY_OUTLINE_Y = 1;
/** How wide a line is on the page when its layer gives no `borderWidth`. */
const DIRECTORY_OUTLINE_WIDTH = 2;
/** How long a change of `lift` takes when the host gives no duration, in ms. */
const DIRECTORY_OUTLINE_LIFT_DURATION = 900;
/**
 * How solid the walls under a lifted line are where they meet it, as a share of the line's own
 * opacity. They thin out to nothing at the ground, so the buildings inside stay plain.
 */
const DIRECTORY_OUTLINE_WALL_OPACITY = 0.09;
/** How solid the line left on the ground is while its copy is lifted, as a share of the line's. */
const DIRECTORY_OUTLINE_GROUND_OPACITY = 0.45;

/**
 * Where the lifted line of an outlined directory ends up, by directory path: its four corners in
 * the scene's own coordinates (as `projectToCanvas` takes them), in the order of the directory's
 * own corners seen from above with north up: far left, far right, near right, near left.
 */
export type DirectoryOutlineLiftTargets = Record<string, Array<[number, number, number]>>;

interface DirectoryOutlinesProps {
  districts: CityDistrict[];
  centerOffset: { x: number; z: number };
  highlightLayers: HighlightLayer[];
  cityDim: number;
  /** How far the lines are lifted off the ground, in world units. */
  lift?: number;
  /** How long a change of `lift` takes, in ms. */
  liftDuration?: number;
  /** Where the lifted line of a directory ends up, in place of straight above it. */
  liftTo?: DirectoryOutlineLiftTargets;
  /** Let the buildings hide the parts of a line that are behind them. */
  occluded?: boolean;
}

/**
 * A line round each directory that a layer item asks to outline (`renderStrategy: 'outline'`), in
 * the layer's colour and opacity and `borderWidth` pixels wide on the page, however far the
 * camera is. It is drawn over the buildings, so it shows from any angle (unless `occluded`, when a
 * building hides the part of a line behind it, as it would a real one), and it says nothing about
 * the files under the directory, which are drawn as they would be without it.
 *
 * With `lift`, each line rises that far off the ground and stays level: a line is left on the
 * ground where it was, and translucent walls in the layer's colour join the two. The walls are in
 * the scene with the buildings, which hide the parts behind them. A change of `lift` is eased over
 * `liftDuration`. A directory with corners in `liftTo` does not stop straight above: its line
 * rises level first, then swings to those corners, turning and resizing on the way, and arrives
 * when the lift is complete. The
 * walls stretch with it, so the line stays joined to the directory it came from.
 *
 * All lines of one width and opacity are one draw. Where two layers outline the same directory,
 * the one of higher priority does; a directory inside another is drawn after it.
 */
function DirectoryOutlines({
  districts,
  centerOffset,
  highlightLayers,
  cityDim,
  lift = 0,
  liftDuration = DIRECTORY_OUTLINE_LIFT_DURATION,
  liftTo,
  occluded = false,
}: DirectoryOutlinesProps) {
  const invalidate = useThree((s) => s.invalidate);
  /** The lift as drawn, on its way from one asked-for height to the next. */
  const liftRef = useRef({ from: lift, to: lift, now: lift, start: -1 });
  /** The last lift asked for that was off the ground: what a line on its way to `liftTo` is a share of. */
  const fullLiftRef = useRef(lift);
  const liftToRef = useRef(liftTo);
  liftToRef.current = liftTo;

  const groups = useMemo(() => {
    const chosen = new Map<string, HighlightLayer>();
    for (const layer of highlightLayers) {
      if (!layer.enabled) continue;
      for (const item of layer.items) {
        if (!isDirectoryOutlineItem(item)) continue;
        const path = item.path.replace(/^\/+|\/+$/g, '');
        const had = chosen.get(path);
        if (!had || (layer.priority ?? 0) > (had.priority ?? 0)) chosen.set(path, layer);
      }
    }
    if (chosen.size === 0) return [];

    const outlined: Array<{ district: CityDistrict; layer: HighlightLayer; depth: number }> = [];
    for (const district of districts) {
      const layer = chosen.get(district.path);
      if (layer) outlined.push({ district, layer, depth: district.path.split('/').length });
    }
    // Outer directories first, so that where lines meet the inner one is on top.
    outlined.sort((a, b) => a.depth - b.depth);

    const byStyle = new Map<string, { width: number; opacity: number; members: typeof outlined }>();
    for (const entry of outlined) {
      const width = entry.layer.borderWidth ?? DIRECTORY_OUTLINE_WIDTH;
      const opacity = entry.layer.opacity ?? 1;
      const key = `${width}|${opacity}`;
      const group = byStyle.get(key);
      if (group) group.members.push(entry);
      else byStyle.set(key, { width, opacity, members: [entry] });
    }

    const color = new THREE.Color();
    return [...byStyle.values()].map(({ width, opacity, members }) => {
      // Four sides to a directory, two ends to a side, three numbers to an end.
      const positions = new Float32Array(members.length * 24);
      const colors = new Float32Array(members.length * 24);
      // A wall to a side: two triangles from the ground to the lifted line, put in place when drawn.
      const wallPositions = new Float32Array(members.length * 72);
      // Red, green, blue and how solid: solid at the lifted line, clear at the ground.
      const wallColors = new Float32Array(members.length * 96);
      let deepest = 0;
      const corners: Array<{ path: string; ground: Array<[number, number, number]> }> = [];
      members.forEach(({ district, layer, depth }, index) => {
        const { minX, maxX, minZ, maxZ } = district.worldBounds;
        const x0 = minX - centerOffset.x;
        const x1 = maxX - centerOffset.x;
        const z0 = minZ - centerOffset.z;
        const z1 = maxZ - centerOffset.z;
        const y = DIRECTORY_OUTLINE_Y;
        positions.set(
          [x0, y, z0, x1, y, z0, x1, y, z0, x1, y, z1, x1, y, z1, x0, y, z1, x0, y, z1, x0, y, z0],
          index * 24,
        );
        color.set(layer.color);
        for (let vertex = 0; vertex < 8; vertex++) color.toArray(colors, index * 24 + vertex * 3);
        corners.push({
          path: district.path,
          ground: [[x0, y, z0], [x1, y, z0], [x1, y, z1], [x0, y, z1]],
        });
        // The six corners of a wall's two triangles, in the order above: only the lifted ones show.
        const solid = [0, 0, 1, 0, 1, 1];
        for (let vertex = 0; vertex < 24; vertex++) {
          color.toArray(wallColors, index * 96 + vertex * 4);
          wallColors[index * 96 + vertex * 4 + 3] = solid[vertex % 6];
        }
        deepest = Math.max(deepest, depth);
      });
      const geometry = new LineSegmentsGeometry();
      geometry.setPositions(positions);
      geometry.setColors(colors);
      const material = new LineMaterial({
        vertexColors: true,
        linewidth: width,
        transparent: true,
        opacity,
        depthTest: occluded,
        depthWrite: false,
      });
      const line = new LineSegments2(geometry, material);
      line.frustumCulled = false;
      // Over the buildings and their borders; a group that holds deeper directories over the others.
      line.renderOrder = 10 + Math.min(deepest, 99) * 0.01;

      // The line left on the ground under a lifted one: the same segments, fainter.
      const groundMaterial = new LineMaterial({
        vertexColors: true,
        linewidth: width,
        transparent: true,
        opacity,
        depthTest: occluded,
        depthWrite: false,
      });
      // The lifted line moves, so the line left on the ground has segments of its own.
      const groundGeometry = new LineSegmentsGeometry();
      groundGeometry.setPositions(positions.slice());
      groundGeometry.setColors(colors);
      const ground = new LineSegments2(groundGeometry, groundMaterial);
      ground.frustumCulled = false;
      ground.renderOrder = line.renderOrder - 0.005;

      const wallGeometry = new THREE.BufferGeometry();
      wallGeometry.setAttribute('position', new THREE.BufferAttribute(wallPositions, 3));
      wallGeometry.setAttribute('color', new THREE.BufferAttribute(wallColors, 4));
      const walls = new THREE.Mesh(
        wallGeometry,
        new THREE.MeshBasicMaterial({
          vertexColors: true,
          transparent: true,
          opacity,
          side: THREE.DoubleSide,
          depthWrite: false,
        }),
      );
      walls.frustumCulled = false;
      walls.renderOrder = 9;
      return { line, ground, walls, opacity, corners, positions, wallPositions };
    });
  }, [districts, centerOffset, highlightLayers, occluded]);

  useEffect(
    () => () => {
      for (const { line, ground, walls } of groups) {
        line.geometry.dispose();
        line.material.dispose();
        ground.geometry.dispose();
        ground.material.dispose();
        walls.geometry.dispose();
        walls.material.dispose();
      }
    },
    [groups],
  );

  /** Put the lines and walls where a lift of `now` world units has them. */
  const place = useCallback(
    (now: number) => {
      const lifted = now > 0.01;
      const share = fullLiftRef.current > 0 ? Math.min(1, now / fullLiftRef.current) : 0;
      const targets = liftToRef.current;
      for (const { line, ground, walls, corners, positions, wallPositions } of groups) {
        corners.forEach(({ path, ground: at }, index) => {
          const to = targets?.[path];
          // Straight up, or part of the way to where the host wants this line.
          // A line on its way to the host's corners leaves the ground straight up and level, as
          // far as the highest of them, and only then swings across: a curve from each corner,
          // by way of the point above it, to where it is wanted. So it clears the roofs before it
          // comes forward, and does not cut through the buildings it stands round.
          const peak = to ? Math.max(...to.map((corner) => corner[1])) : 0;
          const up = at.map(([x, y, z], corner): [number, number, number] => {
            const target = to?.[corner];
            if (!target) return [x, y + now, z];
            const stay = (1 - share) * (1 - share);
            const over = 2 * (1 - share) * share;
            const go = share * share;
            return [
              x * (stay + over) + target[0] * go,
              y * stay + peak * over + target[1] * go,
              z * (stay + over) + target[2] * go,
            ];
          });
          for (let side = 0; side < 4; side++) {
            const next = (side + 1) % 4;
            positions.set([...up[side], ...up[next]], index * 24 + side * 6);
            wallPositions.set(
              [...at[side], ...at[next], ...up[next], ...at[side], ...up[next], ...up[side]],
              index * 72 + side * 18,
            );
          }
        });
        // The line's segments live in one buffer, a start and an end to a segment.
        const segments = (line.geometry.attributes.instanceStart as THREE.InterleavedBufferAttribute).data;
        (segments.array as Float32Array).set(positions);
        segments.needsUpdate = true;
        walls.geometry.attributes.position.needsUpdate = true;
        ground.visible = lifted;
        walls.visible = lifted;
      }
    },
    [groups],
  );

  useLayoutEffect(() => {
    for (const { line, ground, walls, opacity } of groups) {
      line.material.opacity = opacity * cityDim;
      ground.material.opacity = opacity * cityDim * DIRECTORY_OUTLINE_GROUND_OPACITY;
      walls.material.opacity = opacity * cityDim * DIRECTORY_OUTLINE_WALL_OPACITY;
    }
    place(liftRef.current.now);
    invalidate();
  }, [groups, cityDim, place, invalidate]);

  useEffect(() => {
    const state = liftRef.current;
    if (lift > 0) fullLiftRef.current = lift;
    if (state.to === lift) return;
    state.from = state.now;
    state.to = lift;
    state.start = -1;
    invalidate();
  }, [lift, invalidate]);

  useFrame(({ clock }) => {
    const state = liftRef.current;
    if (state.now === state.to) return;
    if (state.start < 0) state.start = clock.elapsedTime;
    const k = liftDuration <= 0 ? 1 : Math.min(1, ((clock.elapsedTime - state.start) * 1000) / liftDuration);
    // Sine ease-in-out: it leaves the ground gently and settles gently.
    state.now = k >= 1 ? state.to : state.from + (state.to - state.from) * (0.5 - 0.5 * Math.cos(Math.PI * k));
    place(state.now);
    invalidate();
  });

  if (groups.length === 0) return null;

  return (
    <>
      {groups.map(({ line, ground, walls }, index) => (
        <group key={index}>
          <primitive object={walls} />
          <primitive object={ground} />
          <primitive object={line} />
        </group>
      ))}
    </>
  );
}

// ============================================================================
// Elevated Scope Panel Mesh
// ============================================================================

const PANEL_DISMISS_LIFT = 60;
const PANEL_DISMISS_DURATION = 0.7;

interface ElevatedScopePanelMeshProps {
  panel: ElevatedScopePanel;
  centerOffset: { x: number; z: number };
  dismissing: boolean;
  onDismissed?: (id: string) => void;
}

function ElevatedScopePanelMesh({
  panel,
  centerOffset,
  dismissing,
  onDismissed,
}: ElevatedScopePanelMeshProps) {
  const cx = (panel.bounds.minX + panel.bounds.maxX) / 2 - centerOffset.x;
  const cz = (panel.bounds.minZ + panel.bounds.maxZ) / 2 - centerOffset.z;
  const w = Math.max(1, panel.bounds.maxX - panel.bounds.minX);
  const d = Math.max(1, panel.bounds.maxZ - panel.bounds.minZ);
  const t = panel.thickness ?? 2;
  const y = (panel.height ?? 4) + t / 2;
  const baseOpacity = panel.opacity ?? 1;
  const isOpaqueStatic = baseOpacity >= 1;
  const topY = y + t / 2;
  const tileMax = Math.min(w, d) / 2;
  const requested = panel.labelSize ?? Math.min(w, d) / 6;
  const labelSize = Math.max(4, Math.min(tileMax, requested));

  const groupRef = useRef<THREE.Group>(null);
  const slabMaterialRef = useRef<THREE.MeshBasicMaterial>(null);
  const labelMaterialRefs = useRef<THREE.MeshBasicMaterial[]>([]);
  const startTimeRef = useRef<number | null>(null);
  const finishedRef = useRef(false);
  const [fullyDismissed, setFullyDismissed] = useState(false);
  const invalidate = useThree((s) => s.invalidate);

  useEffect(() => {
    if (dismissing) invalidate();
  }, [dismissing, invalidate]);

  useFrame(({ clock }) => {
    if (!dismissing || finishedRef.current) return;
    if (startTimeRef.current === null) {
      startTimeRef.current = clock.elapsedTime;
    }
    const elapsed = clock.elapsedTime - startTimeRef.current;
    const t = Math.min(elapsed / PANEL_DISMISS_DURATION, 1);
    const eased = 1 - Math.pow(1 - t, 3);

    if (groupRef.current) {
      groupRef.current.position.y = eased * PANEL_DISMISS_LIFT;
    }
    const opacityNow = baseOpacity * (1 - eased);
    if (slabMaterialRef.current) {
      slabMaterialRef.current.opacity = opacityNow;
    }
    for (const mat of labelMaterialRefs.current) {
      if (mat) mat.opacity = opacityNow;
    }

    if (t >= 1) {
      finishedRef.current = true;
      setFullyDismissed(true);
      onDismissed?.(panel.id);
    } else {
      invalidate();
    }
  });

  if (fullyDismissed) return null;

  const slabDepthWrite = isOpaqueStatic && !dismissing;

  const interactive = Boolean(panel.onClick || panel.onDoubleClick);
  const handleClick = panel.onClick
    ? (e: ThreeEvent<MouseEvent>) => { e.stopPropagation(); panel.onClick!(e.nativeEvent); }
    : undefined;
  const handleDoubleClick = panel.onDoubleClick
    ? (e: ThreeEvent<MouseEvent>) => { e.stopPropagation(); panel.onDoubleClick!(e.nativeEvent); }
    : undefined;
  const handlePointerOver = interactive
    ? (e: ThreeEvent<PointerEvent>) => { e.stopPropagation(); document.body.style.cursor = 'pointer'; }
    : undefined;
  const handlePointerOut = interactive
    ? () => { document.body.style.cursor = ''; }
    : undefined;

  const labelColor = panel.labelColor ?? '#ffffff';
  const displayLabelColor = panel.displayLabelColor ?? panel.labelColor ?? '#ffffff';

  labelMaterialRefs.current = [];
  const captureLabelMat = (mat: THREE.MeshBasicMaterial | null) => {
    if (mat) labelMaterialRefs.current.push(mat);
  };

  return (
    <group ref={groupRef}>
      <mesh
        position={[cx, y, cz]}
        renderOrder={10}
        onClick={dismissing ? undefined : handleClick}
        onDoubleClick={dismissing ? undefined : handleDoubleClick}
        onPointerOver={dismissing ? undefined : handlePointerOver}
        onPointerOut={dismissing ? undefined : handlePointerOut}
      >
        <boxGeometry args={[w, t, d]} />
        <meshBasicMaterial
          ref={slabMaterialRef}
          color={panel.color}
          transparent
          opacity={baseOpacity}
          depthWrite={slabDepthWrite}
        />
      </mesh>
      {panel.displayLabel && (
        <>
          <Text
            position={[cx, topY + 0.05, cz - labelSize * 0.6]}
            rotation={[-Math.PI / 2, 0, 0]}
            fontSize={labelSize}
            color={displayLabelColor}
            anchorX="center"
            anchorY="middle"
            maxWidth={w * 0.9}
            textAlign="center"
            renderOrder={11}
            frustumCulled={false}
          >
            {panel.displayLabel}
            <meshBasicMaterial
              ref={captureLabelMat}
              attach="material"
              color={displayLabelColor}
              depthWrite={false}
              depthTest={false}
              transparent
              opacity={baseOpacity}
            />
          </Text>
          <mesh
            position={[cx, topY + 0.06, cz - labelSize * 0.05]}
            rotation={[-Math.PI / 2, 0, 0]}
            renderOrder={11}
          >
            <planeGeometry
              args={[
                Math.min(w * 0.9, panel.displayLabel.length * labelSize * 0.55),
                labelSize * 0.06,
              ]}
            />
            <meshBasicMaterial
              ref={captureLabelMat}
              color={displayLabelColor}
              depthWrite={false}
              depthTest={false}
              transparent
              opacity={baseOpacity}
            />
          </mesh>
        </>
      )}
      {panel.label && (
        <Text
          position={[cx, topY + 0.05, cz + (panel.displayLabel ? labelSize * 0.6 : 0)]}
          rotation={[-Math.PI / 2, 0, 0]}
          fontSize={labelSize}
          color={labelColor}
          anchorX="center"
          anchorY="middle"
          maxWidth={w * 0.9}
          textAlign="center"
          renderOrder={11}
          frustumCulled={false}
        >
          {panel.label}
          <meshBasicMaterial
            ref={captureLabelMat}
            attach="material"
            color={labelColor}
            depthWrite={false}
            depthTest={false}
            transparent
            opacity={baseOpacity}
          />
        </Text>
      )}
    </group>
  );
}

// ============================================================================
// Selection Ring
// ============================================================================

interface SelectionRingProps {
  district: CityDistrict;
  centerOffset: { x: number; z: number };
  color: string;
  borderWidth: number;
  growProgress: number;
}

const SELECTION_RING_FLAT_Y = 7;

function SelectionRing({
  district,
  centerOffset,
  color,
  borderWidth,
  growProgress,
}: SelectionRingProps) {
  const { worldBounds } = district;
  const inflate = 1;
  const minX = worldBounds.minX - inflate;
  const maxX = worldBounds.maxX + inflate;
  const minZ = worldBounds.minZ - inflate;
  const maxZ = worldBounds.maxZ + inflate;
  const cx = (minX + maxX) / 2 - centerOffset.x;
  const cz = (minZ + maxZ) / 2 - centerOffset.z;
  const w = maxX - minX;
  const d = maxZ - minZ;

  const pathDepth = district.path.split('/').length;
  const groundY = -5 - pathDepth * 0.1 + 0.2;
  const y = SELECTION_RING_FLAT_Y + (groundY - SELECTION_RING_FLAT_Y) * growProgress;

  const t = Math.max(0.5, borderWidth);
  const barH = 0.5;

  return (
    <group position={[cx, y, cz]}>
      <mesh position={[0, 0, -d / 2]} renderOrder={20}>
        <boxGeometry args={[w + t, barH, t]} />
        <meshBasicMaterial color={color} transparent opacity={0.95} />
      </mesh>
      <mesh position={[0, 0, d / 2]} renderOrder={20}>
        <boxGeometry args={[w + t, barH, t]} />
        <meshBasicMaterial color={color} transparent opacity={0.95} />
      </mesh>
      <mesh position={[-w / 2, 0, 0]} renderOrder={20}>
        <boxGeometry args={[t, barH, d + t]} />
        <meshBasicMaterial color={color} transparent opacity={0.95} />
      </mesh>
      <mesh position={[w / 2, 0, 0]} renderOrder={20}>
        <boxGeometry args={[t, barH, d + t]} />
        <meshBasicMaterial color={color} transparent opacity={0.95} />
      </mesh>
    </group>
  );
}

// ============================================================================
// CityContent Props & Component
// ============================================================================

export interface CityContentProps {
  /** City data to render */
  cityData: CityData;
  /** Growth animation progress (0 = flat, 1 = fully grown) */
  growProgress: number;
  /** Animation configuration */
  animationConfig: AnimationConfig;
  /** Combined highlight layers (user highlights + file-color layers) */
  highlightLayers: HighlightLayer[];
  /** User-supplied highlight layers only (for visibility decisions) */
  visibilityLayers: HighlightLayer[];
  /** How to handle non-highlighted buildings */
  isolationMode: IsolationMode;
  /** Opacity (0–1) of the buildings outside the highlight in 'fade' isolation. Default 0. */
  isolationOpacity?: number;
  /**
   * How long, in ms, this city takes to travel when `positionOffset` changes. Default 0: it is
   * placed at once. The move is eased inside the component, with no render per frame.
   */
  offsetEaseMs?: number;
  /** Height scaling mode */
  heightScaling: HeightScaling;
  /** Scale factor for linear height mode */
  linearScale: number;
  /** Patterns for files that should render flat */
  flatPatterns: FlatPattern[];
  /** Base building color fallback */
  defaultBuildingColor?: string;
  /**
   * Lift the lines of outlined directories (`renderStrategy: 'outline'`) this far off the ground,
   * in world units: each line rises level, a fainter line stays on the ground, and translucent
   * walls join the two. A change is eased. Default 0: the lines lie on the ground.
   */
  directoryOutlineLift?: number;
  /** How long a change of `directoryOutlineLift` takes, in ms. Default 900. */
  directoryOutlineLiftDuration?: number;
  /**
   * Where the lifted line of an outlined directory ends up, by directory path, in place of
   * straight above it: see {@link DirectoryOutlineLiftTargets}. The line travels there as the lift
   * completes, and its walls stretch with it. `directoryOutlineLift` must still be above 0 for the
   * line to leave the ground; its size then only says when the line has arrived.
   */
  directoryOutlineLiftTo?: DirectoryOutlineLiftTargets;
  /**
   * Let the buildings hide the parts of an outline that are behind them, as they would a real
   * line. Default false: outlines are drawn over the buildings and show from any angle.
   */
  directoryOutlineOccluded?: boolean;
  /** Callback when a building is clicked */
  onBuildingClick?: (building: CityBuilding, event: MouseEvent) => void;
  /** Callback when a building is hovered */
  onBuildingHover?: (building: CityBuilding | null) => void;
  /** Callback when a highlight fill is clicked */
  onHighlightClick?: (path: string, layer: HighlightLayer, event: MouseEvent) => void;
  /** Callback when a highlight fill is hovered */
  onHighlightHover?: (path: string | null, layer: HighlightLayer | null) => void;
  /** Current hovered building */
  hoveredBuilding: CityBuilding | null;
  /** Currently selected building */
  selectedBuilding: CityBuilding | null;
  /** Currently selected district */
  selectedDistrict: CityDistrict | null;
  /** Visual style for the selection ring */
  selectionStyle?: SelectionStyle;
  /** Directory to focus on (collapses non-matching buildings) */
  focusDirectory: string | null;
  /** Color for the focused directory */
  focusColor?: string | null;
  /** Elevated scope panels rendered in flat mode */
  elevatedScopePanels?: ElevatedScopePanel[];
  /** Set of panel ids to dismiss */
  dismissingPanelIds?: ReadonlySet<string>;
  /** Callback when a panel dismiss animation settles */
  onPanelDismissed?: (id: string) => void;
  /** Per-district appearing progress (0-1) */
  districtAppearingProgress?: Record<string, number>;
  /** Files modified in the current transition */
  modifiedFiles?: Record<string, { lineDelta: number }>;
  /** Current transition progress (0-1) */
  transitionProgress?: number;
  /**
   * World-space offset for positioning this city in a multi-city layout.
   * Defaults to `{ x: 0, z: 0 }` (no offset).
   */
  positionOffset?: { x: number; z: number };
  /**
   * Per-city alpha multiplier applied to this city's buildings + icons.
   * `1` = full opacity (default), `<1` = transparent. Eased per-frame in
   * lockstep with the camera move so a focused repo brightens as the camera
   * settles on it.
   */
  cityDim?: number;
}

export function CityContent({
  cityData,
  onBuildingHover,
  onBuildingClick,
  onHighlightClick,
  onHighlightHover,
  hoveredBuilding,
  selectedBuilding,
  selectedDistrict,
  selectionStyle,
  growProgress,
  animationConfig,
  highlightLayers,
  visibilityLayers,
  isolationMode,
  heightScaling,
  linearScale,
  flatPatterns,
  focusDirectory,
  focusColor,
  elevatedScopePanels,
  dismissingPanelIds,
  onPanelDismissed,
  defaultBuildingColor,
  directoryOutlineLift,
  directoryOutlineLiftDuration,
  directoryOutlineLiftTo,
  directoryOutlineOccluded,
  districtAppearingProgress,
  modifiedFiles,
  transitionProgress = 0,
  positionOffset = { x: 0, z: 0 },
  cityDim = 1,
  isolationOpacity = 0,
  offsetEaseMs = 0,
}: CityContentProps) {
  const invalidate = useThree((s) => s.invalidate);
  // Where the city is drawn. With `offsetEaseMs` it travels to a new `positionOffset`; without,
  // it is placed there in the same commit, as it always was.
  const placeRef = useRef<THREE.Group>(null);
  const travelRef = useRef<{ start: number | null; from: { x: number; z: number }; to: { x: number; z: number } } | null>(null);
  const placedRef = useRef(false);
  useLayoutEffect(() => {
    const group = placeRef.current;
    if (!group) return;
    if (!placedRef.current || offsetEaseMs <= 0) {
      group.position.set(positionOffset.x, 0, positionOffset.z);
      travelRef.current = null;
      placedRef.current = true;
    } else if (group.position.x !== positionOffset.x || group.position.z !== positionOffset.z) {
      travelRef.current = {
        start: null,
        from: { x: group.position.x, z: group.position.z },
        to: { x: positionOffset.x, z: positionOffset.z },
      };
    }
    invalidate();
  }, [positionOffset.x, positionOffset.z, offsetEaseMs, invalidate]);
  useFrame(({ clock }) => {
    const travel = travelRef.current;
    const group = placeRef.current;
    if (!travel || !group) return;
    if (travel.start === null) travel.start = clock.elapsedTime;
    const t = Math.min(1, ((clock.elapsedTime - travel.start) * 1000) / offsetEaseMs);
    const p = t * t * (3 - 2 * t);
    group.position.set(travel.from.x + (travel.to.x - travel.from.x) * p, 0, travel.from.z + (travel.to.z - travel.from.z) * p);
    if (t >= 1) travelRef.current = null;
    invalidate();
  });
  useEffect(() => { invalidate(); });

  const centerOffset = useMemo(
    () => ({
      x: (cityData.bounds.minX + cityData.bounds.maxX) / 2,
      z: (cityData.bounds.minZ + cityData.bounds.maxZ) / 2,
    }),
    [cityData.bounds],
  );

  const activeHighlights = useMemo(() => hasActiveHighlights(visibilityLayers), [visibilityLayers]);

  // Focus directory phase-animation
  const [buildingFocusDirectory, setBuildingFocusDirectory] = useState<string | null>(null);
  const [buildingFocusColor, setBuildingFocusColor] = useState<string | null>(null);
  const prevFocusDirectoryRef = useRef<string | null>(null);
  const animationTimersRef = useRef<NodeJS.Timeout[]>([]);

  useEffect(() => {
    animationTimersRef.current.forEach(clearTimeout);
    animationTimersRef.current = [];

    const prevFocus = prevFocusDirectoryRef.current;
    prevFocusDirectoryRef.current = focusDirectory;

    if (focusDirectory === prevFocus) return;

    // Going from overview to a directory (null -> dir)
    if (prevFocus === null && focusDirectory !== null) {
      setBuildingFocusDirectory(focusDirectory);
      setBuildingFocusColor(focusColor ?? null);
      return;
    }

    // Going from a directory to overview (dir -> null)
    if (prevFocus !== null && focusDirectory === null) {
      setBuildingFocusDirectory(null);
      setBuildingFocusColor(null);
      return;
    }

    // Switching between directories (dirA -> dirB)
    if (prevFocus !== null && focusDirectory !== null) {
      const isDescendant = focusDirectory.startsWith(prevFocus + '/');
      const isAncestor = prevFocus.startsWith(focusDirectory + '/');
      const parentOf = (p: string) => { const i = p.lastIndexOf('/'); return i >= 0 ? p.slice(0, i) : ''; };
      const isSibling = parentOf(prevFocus) === parentOf(focusDirectory);

      if (isDescendant || isAncestor || isSibling) {
        setBuildingFocusDirectory(focusDirectory);
        setBuildingFocusColor(focusColor ?? null);
        return;
      }

      // Unrelated branches — use the 3-phase transition
      setBuildingFocusDirectory(null);
      const timer1 = setTimeout(() => {
        setBuildingFocusDirectory(focusDirectory);
        setBuildingFocusColor(focusColor ?? null);
      }, 500);
      animationTimersRef.current.push(timer1);
    }
  }, [focusDirectory]);

  // Cleanup timers on unmount
  useEffect(() => {
    return () => { animationTimersRef.current.forEach(clearTimeout); };
  }, []);

  const staggerIndices = useMemo(() => {
    const centerX = (cityData.bounds.minX + cityData.bounds.maxX) / 2;
    const centerZ = (cityData.bounds.minZ + cityData.bounds.maxZ) / 2;

    const withDistance = cityData.buildings.map((b, originalIndex) => ({
      originalIndex,
      distance: Math.sqrt(
        Math.pow(b.position.x - centerX, 2) + Math.pow(b.position.z - centerZ, 2),
      ),
    }));

    withDistance.sort((a, b) => a.distance - b.distance);

    const indices: number[] = new Array(cityData.buildings.length);
    withDistance.forEach((item, staggerOrder) => {
      indices[item.originalIndex] = staggerOrder;
    });

    return indices;
  }, [cityData.buildings, cityData.bounds]);

  const hoveredIndex = useMemo(() => {
    if (!hoveredBuilding) return null;
    return cityData.buildings.findIndex(b => b.path === hoveredBuilding.path);
  }, [hoveredBuilding, cityData.buildings]);

  const selectedIndex = useMemo(() => {
    if (!selectedBuilding) return null;
    return cityData.buildings.findIndex(b => b.path === selectedBuilding.path);
  }, [selectedBuilding, cityData.buildings]);

  const displayBuildings = useMemo(() => cityData.buildings, [cityData.buildings]);

  // The colour a layer gives each directory it names: the first enabled layer to name it wins.
  const layerDistrictColors = useMemo(() => {
    const colors = new Map<string, string>();
    for (const layer of highlightLayers) {
      if (!layer.enabled) continue;
      for (const item of layer.items) {
        if (item.type === 'directory' && !colors.has(item.path)) colors.set(item.path, layer.color);
      }
    }
    return colors;
  }, [highlightLayers]);

  // The same, with the focused directory in its focus colour.
  const districtColors = useMemo(() => {
    if (!buildingFocusDirectory || !buildingFocusColor) return layerDistrictColors;
    return new Map(layerDistrictColors).set(buildingFocusDirectory, buildingFocusColor);
  }, [layerDistrictColors, buildingFocusDirectory, buildingFocusColor]);

  return (
    <group ref={placeRef}>
      <DistrictOutlines
        districts={cityData.districts}
        centerOffset={centerOffset}
        highlightColors={districtColors}
        appearingProgress={districtAppearingProgress}
        cityDim={cityDim}
      />

      <DistrictLabels
        districts={cityData.districts}
        centerOffset={centerOffset}
        highlightColors={districtColors}
        growProgress={growProgress}
        appearingProgress={districtAppearingProgress}
      />

      <InstancedBuildings
        buildings={displayBuildings}
        centerOffset={centerOffset}
        onHover={onBuildingHover}
        onClick={onBuildingClick}
        hoveredIndex={hoveredIndex}
        selectedIndex={selectedIndex}
        growProgress={growProgress}
        animationConfig={animationConfig}
        heightScaling={heightScaling}
        linearScale={linearScale}
        flatPatterns={flatPatterns}
        staggerIndices={staggerIndices}
        focusDirectory={buildingFocusDirectory}
        highlightLayers={highlightLayers}
        visibilityLayers={visibilityLayers}
        isolationMode={isolationMode}
        isolationOpacity={isolationOpacity}
        defaultBuildingColor={defaultBuildingColor}
        modifiedFiles={modifiedFiles}
        cityDim={cityDim}
      />

      <DirectoryFills
        districts={cityData.districts}
        centerOffset={centerOffset}
        highlightLayers={highlightLayers}
        growProgress={growProgress}
        onHighlightClick={onHighlightClick}
        onHighlightHover={onHighlightHover}
      />

      <DirectoryOutlines
        districts={cityData.districts}
        centerOffset={centerOffset}
        highlightLayers={highlightLayers}
        cityDim={cityDim}
        lift={directoryOutlineLift}
        liftDuration={directoryOutlineLiftDuration}
        liftTo={directoryOutlineLiftTo}
        occluded={directoryOutlineOccluded}
      />

      <BuildingIcons
        buildings={displayBuildings}
        centerOffset={centerOffset}
        growProgress={growProgress}
        heightScaling={heightScaling}
        linearScale={linearScale}
        flatPatterns={flatPatterns}
        highlightLayers={highlightLayers}
        visibilityLayers={visibilityLayers}
        isolationMode={isolationMode}
        isolationOpacity={isolationOpacity}
        hasActiveHighlights={activeHighlights}
        modifiedFiles={modifiedFiles}
        cityDim={cityDim}
      />

      {modifiedFiles && transitionProgress > 0 && transitionProgress < 1 && cityData.buildings
        .filter(b => modifiedFiles[b.path] && modifiedFiles[b.path].lineDelta !== 0)
        .map(building => (
          <ModifiedIndicator
            key={`modified-${building.path}`}
            building={building}
            centerOffset={centerOffset}
            lineDelta={modifiedFiles[building.path].lineDelta}
          />
        ))}

      {growProgress === 0 &&
        elevatedScopePanels?.map(panel => (
          <ElevatedScopePanelMesh
            key={panel.id}
            panel={panel}
            centerOffset={centerOffset}
            dismissing={dismissingPanelIds?.has(panel.id) ?? false}
            onDismissed={onPanelDismissed}
          />
        ))}

      {selectedDistrict && (
        <SelectionRing
          district={selectedDistrict}
          centerOffset={centerOffset}
          color={selectionStyle?.color ?? '#facc15'}
          borderWidth={selectionStyle?.borderWidth ?? 2}
          growProgress={growProgress}
        />
      )}
    </group>
  );
}
