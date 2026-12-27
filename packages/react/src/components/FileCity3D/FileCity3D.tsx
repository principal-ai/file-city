/**
 * FileCity3D - 3D visualization of a codebase using React Three Fiber
 *
 * Renders CityData from file-city-builder as actual 3D buildings with
 * camera controls, lighting, and interactivity.
 *
 * Supports animated transition from 2D (flat) to 3D (grown buildings).
 */

import React, { useMemo, useRef, useState, useEffect, useCallback } from 'react';
import { useTheme } from '@principal-ade/industry-theme';
import { Canvas, useFrame, useThree } from '@react-three/fiber';

import { useSpring } from '@react-spring/three';
import { Html, MapControls, PerspectiveCamera } from '@react-three/drei';
import type {
  CityData,
  CityBuilding,
  CityDistrict,
  HighlightLayer as BuilderHighlightLayer,
  LayerItem,
  LayerRenderStrategy,
} from '@principal-ai/file-city-builder';
import * as THREE from 'three';
import type { ThreeElements } from '@react-three/fiber';
import { resolveVisualizationIntent } from '../../utils/visualizationResolution';
import { computeCityLabelAnchor, padBoundsForLabel } from '../../utils/cityLabelPlacement';
import { resolveSourceOffsets, computeGlobalBounds } from '../../utils/citySourceLayout';
import { DEFAULT_MAX_GROW_DURATION_MS, DEFAULT_STAGGER_DELAY_MS } from '../../utils/growTiming';
import { CityContent } from './CityContent';
import type { DirectoryOutlineLiftTargets } from './CityContent';
export type { DirectoryOutlineLiftTargets };
import { CityLights } from './CityLights';
import { CityDepthOfFieldContext, CityLookContext, type CityLook } from './CityLook';

// Extend JSX with Three.js elements
/* eslint-disable react/no-unknown-property */
declare module 'react' {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace JSX {
    // eslint-disable-next-line @typescript-eslint/no-empty-interface
    interface IntrinsicElements extends ThreeElements {}
  }
}

// Re-export types for convenience
export type { CityData, CityBuilding, CityDistrict, LayerItem, LayerRenderStrategy };
export type HighlightLayer = BuilderHighlightLayer;

/** Visual style for the `selectedPath` ring on a directory. */
export interface SelectionStyle {
  /** Ring color. Defaults to the theme accent. */
  color?: string;
  /** Ring border width in world units. Default: 2. */
  borderWidth?: number;
}

/**
 * Per-frame camera callback signature. Fires once per R3F render frame from
 * inside the Canvas, so projection done in the callback is in lockstep with
 * the city render — useful for HTML/SVG overlays that need to track world
 * positions (e.g. leader lines anchored to buildings).
 *
 * The callback receives the live `THREE.Camera` and the current canvas
 * size in CSS pixels. To project a world point to canvas-local pixels:
 *
 *   const v = new THREE.Vector3(x, y, z).project(camera);
 *   const px = (v.x *  0.5 + 0.5) * size.width;
 *   const py = (v.y * -0.5 + 0.5) * size.height;
 */
export type OnCameraFrame = (
  camera: THREE.Camera,
  size: { width: number; height: number },
) => void;

/** Result of `projectToCanvas`: canvas-local CSS pixels plus a visibility hint. */
export interface CanvasPoint {
  x: number;
  y: number;
  /**
   * False when the point is behind the camera. The homogeneous divide flips
   * x/y for such points, so callers should hide whatever they anchor to it.
   */
  visible: boolean;
}

const PROJECT_SCRATCH = new THREE.Vector3();

/**
 * Projects a world point (city coordinates, as passed to `onCameraFrame`) to
 * canvas-local CSS pixels. Pairs with `OnCameraFrame` so an HTML/SVG overlay
 * laid over the canvas can anchor to buildings.
 *
 * Reuses one scratch vector: call it synchronously and copy the result if you
 * need to keep it.
 */
export function projectToCanvas(
  camera: THREE.Camera,
  size: { width: number; height: number },
  world: { x: number; y: number; z: number },
): CanvasPoint {
  const v = PROJECT_SCRATCH.set(world.x, world.y, world.z).project(camera);
  return {
    x: (v.x * 0.5 + 0.5) * size.width,
    y: (v.y * -0.5 + 0.5) * size.height,
    visible: v.z <= 1,
  };
}

/** What to do with non-highlighted buildings */
export type IsolationMode =
  | 'none' // Show all buildings normally
  | 'transparent' // Make non-highlighted buildings transparent
  | 'collapse' // Flatten non-highlighted buildings to ground level
  | 'hide' // Hide non-highlighted buildings entirely
  | 'fade'; // Ease non-highlighted buildings to `isolationOpacity`, where they stand

// Animation configuration
export interface AnimationConfig {
  /** Start with buildings flat (2D view) */
  startFlat?: boolean;
  /** Auto-start the grow animation after this delay (ms). Set to null to disable. */
  autoStartDelay?: number | null;
  /**
   * Target time (ms) for the ENTIRE grow ripple to finish, from the first
   * building starting to the last building topping out. When set, the
   * per-building stagger is derived from it (and the building count) so the
   * whole city finishes in roughly this time regardless of how many buildings
   * there are. Overrides `staggerDelay` when present. Leave unset to control
   * the ripple manually via `staggerDelay`.
   */
  growDuration?: number;
  /**
   * Longest time (ms) the grow ripple may take when it is paced by
   * `staggerDelay`. A fixed gap between buildings makes the ripple as long as
   * the city is large (two minutes for 8,000 files at 15 ms), so past this
   * length the gap shrinks instead and a large city ripples faster, not longer.
   * Small cities are unaffected. Defaults to 3000; `null` or `0` removes the
   * limit. Ignored when `growDuration` is set.
   */
  maxGrowDuration?: number | null;
  /** Stagger delay between buildings in ms (see `maxGrowDuration`) */
  staggerDelay?: number;
  /** Spring tension (higher = faster/snappier) */
  tension?: number;
  /** Spring friction (higher = less bouncy) */
  friction?: number;
}

/** Height scaling mode for buildings */
export type HeightScaling = 'logarithmic' | 'linear';

/**
 * An opaque slab rendered above the flat city to visualize scope coverage.
 * Only renders when the city is in 2D (flat) mode — in 3D the buildings show
 * through normally. When opaque, the slab's depth value occludes buildings and
 * icons beneath its `bounds`, so the scope reads as a single colored tile.
 */
export interface ElevatedScopePanel {
  /** Unique identifier (used as React key) */
  id: string;
  /** Hex color */
  color: string;
  /** 0–1 opacity. Default 1 (fully opaque). */
  opacity?: number;
  /** Y position (world units) above the ground when flat. Default 4. */
  height?: number;
  /** Slab thickness in world units (default 2) */
  thickness?: number;
  /** World-space bounds the slab covers */
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number };
  /** Optional label rendered flat on top of the slab. */
  label?: string;
  /** Hex color for the label (default white). */
  labelColor?: string;
  /**
   * Absolute label font size in world units. When omitted, falls back to a
   * size derived from the panel's footprint. Always clamped to fit the tile.
   */
  labelSize?: number;
  /** Optional secondary label rendered above the main label in a smaller font. */
  displayLabel?: string;
  /** Hex color for the display label (default `labelColor` or white). */
  displayLabelColor?: string;
  /** Click handler. When set, the slab becomes interactive and shows a pointer cursor. */
  onClick?: (event: MouseEvent) => void;
  /** Double-click handler. The slab becomes interactive (pointer cursor) when either onClick or onDoubleClick is set. */
  onDoubleClick?: (event: MouseEvent) => void;
}

/** Pattern for files that should render flat (e.g., lock files, generated files) */
export interface FlatPattern {
  /** Glob-like pattern or regex to match file paths */
  pattern: string | RegExp;
  /** Height to use for matched files (default: 0.5) */
  height?: number;
}

/** Default patterns for files that should render flat */
export const DEFAULT_FLAT_PATTERNS: FlatPattern[] = [
  { pattern: /package-lock\.json$/ },
  { pattern: /yarn\.lock$/ },
  { pattern: /pnpm-lock\.yaml$/ },
  { pattern: /composer\.lock$/ },
  { pattern: /Gemfile\.lock$/ },
  { pattern: /Cargo\.lock$/ },
  { pattern: /poetry\.lock$/ },
  { pattern: /\.lock$/ }, // Generic lock files
];

/**
 * Check if a file path matches any flat pattern.
 * Returns the matched pattern's height or undefined if no match.
 */
const DEFAULT_ANIMATION: AnimationConfig = {
  startFlat: false,
  autoStartDelay: 500,
  // growDuration is intentionally unset: by default the ripple is paced by
  // staggerDelay, up to maxGrowDuration in all. Set growDuration on the
  // `animation` prop to instead target a fixed total time for the whole city
  // to finish growing.
  staggerDelay: DEFAULT_STAGGER_DELAY_MS,
  maxGrowDuration: DEFAULT_MAX_GROW_DURATION_MS,
  tension: 120,
  friction: 14,
};












// District floor component

// Camera controller
interface FocusTarget {
  x: number;
  z: number;
  size: number; // Approximate size of the focused area (max of width/depth)
  width: number; // Footprint extent along X
  depth: number; // Footprint extent along Z
}

/**
 * Fractional insets describing the sub-rect of the canvas the flat city should
 * frame itself into — each value a fraction of the canvas dimension in [0, 1).
 * `{ left: 0.28, right: 0.3, bottom: 0.22 }` frames the city into the band that
 * excludes the left 28%, right 30%, and bottom 22% (e.g. under a panel's
 * overlays). The canvas is unchanged; only the framing math treats the inner
 * rect as the boundary. Omitted / all-zero = full canvas.
 */
export interface SafeArea {
  top?: number;
  bottom?: number;
  left?: number;
  right?: number;
}

interface AnimatedCameraProps {
  citySize: number;
  /** City footprint extent along X (for viewport-aware rect framing). */
  cityWidth: number;
  /** City footprint extent along Z (for viewport-aware rect framing). */
  cityDepth: number;
  /** World-space center of the framed footprint. Defaults to the origin.
   *  Multi-city layouts whose combined bounds aren't centered at the origin
   *  pass the global center here so the overview frames the actual city. */
  cityCenter?: { x: number; z: number };
  /** Inset rect the flat overview frames into. See {@link SafeArea}. */
  safeArea?: SafeArea;
  isFlat: boolean;
  /** Whether the city has content to frame. The one-shot initial framing waits
   * for this so it never locks onto a degenerate (empty) citySize. */
  cityReady?: boolean;
  focusTarget?: FocusTarget | null;
  maxBuildingHeight?: number;
  cameraControls?: CameraControlsConfig;
  /**
   * When `cityWidth`/`cityDepth` change, re-fire the one-shot initial framing so
   * the camera snaps instantly (the single-city "switching repos" behavior).
   * Multi-city hosts drive these props from the focus frame, so a footprint
   * change there must NOT snap — the flat owner eases instead. Default true.
   */
  resnapOnFootprintChange?: boolean;
}

// Camera rotation options
export interface RotateOptions {
  /** Animation duration in milliseconds. Default uses spring physics (~800ms feel). */
  duration?: number;
}

export type MouseDragAction = 'pan' | 'rotate' | 'zoom' | 'none';
export type TouchOneAction = 'pan' | 'rotate' | 'none';
export type TouchTwoAction = 'pan' | 'rotate' | 'dolly-pan' | 'dolly-rotate' | 'none';
export type WheelAction = 'zoom' | 'pan';

export interface CameraControlsConfig {
  /** Left mouse button drag. Default: 'pan' */
  leftDrag?: MouseDragAction;
  /** Right mouse button drag. Default: 'rotate' */
  rightDrag?: MouseDragAction;
  /** Middle mouse button drag. Default: 'zoom' */
  middleDrag?: MouseDragAction;
  /** Mouse wheel / two-finger trackpad scroll. Default: 'zoom'.
   *  When 'pan', ctrl/⌘+wheel still zooms (matches trackpad pinch). */
  wheel?: WheelAction;
  /** One-finger touch. Default: 'pan' */
  oneFingerTouch?: TouchOneAction;
  /** Two-finger touch. Default: 'dolly-pan' */
  twoFingerTouch?: TouchTwoAction;
  /** Pan speed multiplier. Default: 1 */
  panSpeed?: number;
  /** Rotate speed multiplier. Default: 1 */
  rotateSpeed?: number;
  /** Zoom speed multiplier. Default: 1 */
  zoomSpeed?: number;
  /** Closest the camera can get to its target (world units). Default: 10. */
  minDistance?: number;
  /** Farthest the camera can get from its target (world units). Default:
   *  `citySize * 3`. Override with a larger value when consumers need to
   *  zoom out beyond that — e.g. fitting the city into a small canvas
   *  sub-rect via `setCameraFlatView`. */
  maxDistance?: number;
  /** How quickly the camera eases into a pose in the grown (3D) view: leaving
   *  the flat map, re-framing to a new `safeArea`, or a `rotateCameraTo` /
   *  `tiltCameraTo` move. An exponential rate per second, so higher is
   *  faster. Default: 7, which settles in about half a second; 2.5 takes
   *  about a second and a half. */
  transitionRate?: number;
  /** Length, in ms, of the move from the flat map into the grown (3D) view.
   *  When set, that move is a timed swing along an arc on a sine ease-in-out:
   *  it starts and ends gently, pans steadily between, and takes exactly this
   *  long. When unset (the default) it
   *  uses the `transitionRate` ease, which covers most of the distance at
   *  once and then settles. */
  flatExitDuration?: number;
}

/** Default {@link CameraControlsConfig.transitionRate}. */
const DEFAULT_TRANSITION_RATE = 7;

export const DEFAULT_CAMERA_CONTROLS: Required<Omit<CameraControlsConfig, 'panSpeed' | 'rotateSpeed' | 'zoomSpeed' | 'minDistance' | 'maxDistance' | 'transitionRate' | 'flatExitDuration'>> & Pick<CameraControlsConfig, 'panSpeed' | 'rotateSpeed' | 'zoomSpeed' | 'minDistance' | 'maxDistance' | 'transitionRate' | 'flatExitDuration'> = {
  leftDrag: 'pan',
  rightDrag: 'rotate',
  middleDrag: 'zoom',
  wheel: 'pan',
  oneFingerTouch: 'pan',
  twoFingerTouch: 'dolly-pan',
};

/** Duration of the flat-owner focus/reframe ease (seconds). */
const FLAT_EASE_DURATION_S = 0.7;

function mouseAction(action: MouseDragAction): number | undefined {
  switch (action) {
    case 'pan': return THREE.MOUSE.PAN;
    case 'rotate': return THREE.MOUSE.ROTATE;
    case 'zoom': return THREE.MOUSE.DOLLY;
    case 'none': return undefined;
  }
}

function touchOneAction(action: TouchOneAction): number | undefined {
  switch (action) {
    case 'pan': return THREE.TOUCH.PAN;
    case 'rotate': return THREE.TOUCH.ROTATE;
    case 'none': return undefined;
  }
}

function touchTwoAction(action: TouchTwoAction): number | undefined {
  switch (action) {
    case 'pan': return THREE.TOUCH.PAN;
    case 'rotate': return THREE.TOUCH.ROTATE;
    case 'dolly-pan': return THREE.TOUCH.DOLLY_PAN;
    case 'dolly-rotate': return THREE.TOUCH.DOLLY_ROTATE;
    case 'none': return undefined;
  }
}

// Camera control API - populated by AnimatedCamera
interface CameraApi {
  reset: () => void;
  moveTo: (x: number, z: number, size?: number) => void;
  setFlatView: (x: number, z: number, height: number, options?: RotateOptions) => void;
  setTarget: (x: number, y: number, z: number, options?: RotateOptions) => void;
  rotateTo: (angleOrDirection: number | 'north' | 'south' | 'east' | 'west', options?: RotateOptions) => void;
  rotateBy: (degrees: number, options?: RotateOptions) => void;
  tiltTo: (angle: number | 'top' | 'level' | 'high' | 'low', options?: RotateOptions) => void;
  tiltBy: (degrees: number, options?: RotateOptions) => void;
  getCurrentPosition: () => { x: number; y: number; z: number } | null;
  getCurrentTarget: () => { x: number; y: number; z: number } | null;
  getCurrentAngle: () => number | null;
  getCurrentTilt: () => number | null;
}

let cameraApi: CameraApi | null = null;

export function resetCamera() {
  cameraApi?.reset();
}

export function moveCameraTo(x: number, z: number, size?: number) {
  cameraApi?.moveTo(x, z, size);
}

/**
 * Position the camera straight overhead a target at a specific height (flat
 * top-down view). Use to fit the city inside a sub-rect of the canvas — e.g.
 * when overlays cover part of the viewport. Larger `height` = city appears
 * smaller; smaller `height` = zoomed in.
 */
export function setCameraFlatView(
  x: number,
  z: number,
  height: number,
  options?: RotateOptions,
) {
  cameraApi?.setFlatView(x, z, height, options);
}

/**
 * Set the camera's look-at target (center point for orbiting).
 * Camera maintains its current distance and angles relative to the new target.
 * @param x - Target X coordinate
 * @param y - Target Y coordinate (usually 0 for ground level)
 * @param z - Target Z coordinate
 * @param options - Optional settings including duration in ms
 */
export function setCameraTarget(x: number, y: number, z: number, options?: RotateOptions) {
  cameraApi?.setTarget(x, y, z, options);
}

/**
 * Get the current camera target (look-at point).
 */
export function getCameraTarget() {
  return cameraApi?.getCurrentTarget() ?? null;
}

/**
 * Rotate the camera to view the city from a specific angle or cardinal direction.
 * Uses the shortest path (e.g., 350° to 10° goes through 0°, not 180°).
 * @param angleOrDirection - Angle in degrees (0 = south, 90 = west, 180 = north, 270 = east)
 *                           or a cardinal direction string ('north', 'south', 'east', 'west')
 * @param options - Optional settings including duration in ms
 */
export function rotateCameraTo(
  angleOrDirection: number | 'north' | 'south' | 'east' | 'west',
  options?: RotateOptions
) {
  cameraApi?.rotateTo(angleOrDirection, options);
}

/**
 * Rotate the camera by a relative amount.
 * @param degrees - Degrees to rotate. Positive = clockwise, negative = counter-clockwise.
 * @param options - Optional settings including duration in ms
 */
export function rotateCameraBy(degrees: number, options?: RotateOptions) {
  cameraApi?.rotateBy(degrees, options);
}

/**
 * Tilt the camera to a specific vertical angle or preset.
 * @param angle - Angle in degrees (0 = top-down, 90 = level/horizontal)
 *                or a preset: 'top' (15°), 'high' (35°), 'low' (60°), 'level' (80°)
 * @param options - Optional settings including duration in ms
 */
export function tiltCameraTo(
  angle: number | 'top' | 'level' | 'high' | 'low',
  options?: RotateOptions
) {
  cameraApi?.tiltTo(angle, options);
}

/**
 * Tilt the camera by a relative amount.
 * @param degrees - Degrees to tilt. Positive = tilt down (towards top-down), negative = tilt up (towards level).
 * @param options - Optional settings including duration in ms
 */
export function tiltCameraBy(degrees: number, options?: RotateOptions) {
  cameraApi?.tiltBy(degrees, options);
}

export function getCameraPosition() {
  return cameraApi?.getCurrentPosition() ?? null;
}

/**
 * Get the current camera angle in degrees (0-360).
 * 0 = south, 90 = west, 180 = north, 270 = east
 */
export function getCameraAngle() {
  return cameraApi?.getCurrentAngle() ?? null;
}

/**
 * Get the current camera tilt in degrees (0-90).
 * 0 = top-down view, 90 = level/horizontal view
 */
export function getCameraTilt() {
  return cameraApi?.getCurrentTilt() ?? null;
}


/**
 * Bridge for piping the live camera + canvas size out of the R3F Canvas on
 * every frame. Mounted as a child of `<Canvas>` so it has access to the R3F
 * render loop; runs zero work if no callback is provided.
 */
function CameraFrameBridge({ onCameraFrame }: { onCameraFrame?: OnCameraFrame }) {
  const { camera, size } = useThree();
  useFrame(() => {
    onCameraFrame?.(camera, { width: size.width, height: size.height });
  });
  return null;
}

const AnimatedCamera = React.memo(function AnimatedCamera({
  citySize,
  cityWidth,
  cityDepth,
  cityCenter,
  safeArea,
  isFlat,
  cityReady = true,
  focusTarget,
  maxBuildingHeight = 0,
  cameraControls,
  onCameraReady,
  resnapOnFootprintChange = true,
}: AnimatedCameraProps & { onCameraReady?: () => void }) {
  // Use selector to only subscribe to camera, not the entire R3F state
  // This prevents re-renders on pointer movement
  const camera = useThree((state) => state.camera);
  const gl = useThree((state) => state.gl);
  const invalidate = useThree((state) => state.invalidate);
  // On-demand kick: AnimatedCamera re-renders on exactly the reframe triggers
  // (isFlat, focusTarget, viewport/aspect, cameraControls, citySize). Requesting
  // one frame per commit lets the per-frame owner run and START easing to the new
  // pose; the owner then self-sustains via invalidate() below until it settles.
  useEffect(() => {
    invalidate();
  });
  // Subscribe to the measured canvas size so the flat overview re-frames when the
  // viewport aspect changes (resize, or the first real measurement landing after
  // the one-shot). Only changes on resize, so it doesn't cause pointer-move churn.
  const viewportSize = useThree((state) => state.size);
  const controlsConfig = useMemo(
    () => ({ ...DEFAULT_CAMERA_CONTROLS, ...cameraControls }),
    [cameraControls],
  );
  // The timed flat -> 3D swing, when `flatExitDuration` asks for one. Captured
  // as the city leaves the flat view; the grown owner plays it out and then
  // returns to its usual ease.
  const flatExitDurationRef = useRef<number | undefined>(undefined);
  flatExitDurationRef.current = cameraControls?.flatExitDuration;
  const flatExitRef = useRef<{
    startTime: number;
    duration: number;
    look: { x: number; y: number; z: number };
    distance: number;
    polar: number;
  } | null>(null);
  // Read through a ref so the frame loop always sees the latest rate.
  const transitionRateRef = useRef(DEFAULT_TRANSITION_RATE);
  transitionRateRef.current = Math.max(
    0.1,
    cameraControls?.transitionRate ?? DEFAULT_TRANSITION_RATE,
  );
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const controlsRef = useRef<any>(null);
  // Frame-loop drive gate. True only while a deliberate camera move (focus,
  // 2D<->3D, exported moves) is in flight; set/cleared by `driveCameraTo`. While
  // false the per-frame handler leaves the camera to MapControls. react-spring's
  // deferred mount animation toward the seed never flips this, so it can't drag
  // the camera to the stale seed height.
  const isAnimatingRef = useRef(false);
  // True only while the user is mid-gesture on MapControls (between onStart and
  // onEnd). The grown-3D hold owner stands down during the gesture so MapControls
  // can move freely, then re-asserts the captured pose once the gesture ends.
  const draggingRef = useRef(false);
  // Last user-posed grown-3D camera pose, captured on every MapControls change.
  // The hold owner re-applies this each frame so the re-applied camera seed (and
  // MapControls residual) can't snap a rotated/zoomed 3D view back to the seed.
  const held3DPoseRef = useRef<{
    camX: number;
    camY: number;
    camZ: number;
    lookX: number;
    lookY: number;
    lookZ: number;
  } | null>(null);
  const isOrbitingRef = useRef(false);
  const hasAppliedInitial = useRef(false);
  const frameCount = useRef(0);
  const hasNotifiedReady = useRef(false);
  const prevIsFlatRef = useRef(isFlat); // Track previous isFlat to detect actual state changes
  // Always-latest mirrors of isFlat/focusTarget. The resize re-frame effect reads
  // these but must NOT fire when they change — focus and 2D<->3D have their own
  // easing effects, and re-triggering the snap-based resize effect on those
  // changes would override the ease with an instant jump (the "camera snaps
  // instead of moving" bug). Refs let resize read the current values without
  // listing them as dependencies.
  const isFlatRef = useRef(isFlat);
  isFlatRef.current = isFlat;
  const focusTargetRef = useRef(focusTarget);
  focusTargetRef.current = focusTarget;
  // Always-latest safe-area insets, read by the per-frame flat owner.
  const safeAreaRef = useRef(safeArea);
  safeAreaRef.current = safeArea;
  // True while the user is actively dragging/zooming via MapControls. The
  // per-frame flat owner stands down so the user can move freely; it re-engages
  // on the next reframe trigger (safeArea / viewport / footprint change), which
  // resets this below.
  const userInteractingRef = useRef(false);
  // Imperative flat-pose override. `setFlatView` / `setTarget` set this so the
  // single owner eases to a host-supplied pose instead of `computeFlatPose`'s
  // safeArea framing — that's how the imperative API stays effective without a
  // second writer competing with the owner. Cleared on an explicit safeArea
  // change (declarative path takes back over) and by `resetToInitial`.
  const flatOverrideRef = useRef<{
    camX: number;
    camY: number;
    camZ: number;
    lookX: number;
    lookY: number;
    lookZ: number;
  } | null>(null);
  // Duration-based ease state for the flat owner. Unlike exponential smoothing
  // (front-loaded burst + infinite asymptotic tail), a fixed ease-in-out keeps
  // pan and zoom visibly concurrent for the whole transition and ends cleanly.
  // Restarts whenever the target pose meaningfully changes.
  const flatEaseRef = useRef<{
    startTime: number;
    duration: number;
    from: { x: number; y: number; z: number; height: number };
    to: { x: number; y: number; z: number; height: number };
  } | null>(null);

// MapControls clamps the camera distance to maxDistance on every render when
  // the prop changes. A focus change feeds a smaller footprint (cityWidth/
  // cityDepth) into the render, so computeFlatPose / compute3DPose produce a
  // lower required height, and if effectiveMaxDistance drops with it MapControls
  // snaps the camera before the per-frame owner can ease. A ceiling ref keeps
  // maxDistance from ever shrinking; the per-frame owner bumps controls.maxDistance
  // per-frame as a defense-in-depth, but the prop-level clamp runs at commit and
  // wins the race.
  const maxDistanceCeilingRef = useRef(0);

  // Viewport-settling tracking. On mount R3F can report a pre-layout/default
  // viewport size for the first beat, and the container itself can dwell on
  // intermediate sizes; if the camera ever EASES across that churn it visibly
  // "drives on load" with no click. So the flat owner only eases while the
  // viewport size has held steady for a real window (~100ms); while it's still
  // settling, the owner SNAPS to its pose instead. After settling, real pose
  // changes (focus, resize, safeArea) ease normally — focus leaves the viewport
  // untouched, so it eases as before.
  const lastViewportRef = useRef({ w: -1, h: -1 });
  const stableViewportSinceRef = useRef(-Infinity);

  // The authoritative viewport aspect. Prefer R3F's measured canvas size
  // (`viewportSize`) — it's the source of truth that `perspCam.aspect` is derived
  // from, and it updates reactively (so the resize effect below re-frames when it
  // lands). Reading `perspCam.aspect` directly was the root of the "overview
  // sometimes fits width, sometimes height on reload" bug: R3F sets it in an
  // effect a beat after measurement, so the one-shot often captured the default 1.
  const getViewportAspect = useCallback(() => {
    if (viewportSize.width > 0 && viewportSize.height > 0) {
      return viewportSize.width / viewportSize.height;
    }
    const el = gl.domElement;
    if (el && el.clientWidth > 0 && el.clientHeight > 0) {
      return el.clientWidth / el.clientHeight;
    }
    const perspCam = camera as THREE.PerspectiveCamera;
    return perspCam.aspect || 1;
  }, [viewportSize, gl, camera]);

  // World-space center of the framed footprint (origin for single cities).
  const cityCenterRef = useRef(cityCenter ?? { x: 0, z: 0 });
  cityCenterRef.current = cityCenter ?? { x: 0, z: 0 };

  // Flat (top-down) camera height that fits a footprint rectangle (width x depth)
  // into the viewport rectangle for the given aspect. Depth fills the vertical
  // FOV; width fills the horizontal FOV; whichever needs more height wins, so the
  // whole footprint is always visible. This replaces the old
  // `max(width,depth) / (2*tan * min(1,aspect))` form, which framed against a
  // single dimension and flipped fit-to-width vs fit-to-height at aspect === 1.
  const fitFlatHeight = useCallback((width: number, depth: number, aspect: number) => {
    const fovRad = (50 * Math.PI) / 180;
    const tanHalfFov = Math.tan(fovRad / 2);
    const safeAspect = aspect > 0 ? aspect : 1;
    const heightForDepth = depth / (2 * tanHalfFov);
    const heightForWidth = width / (2 * tanHalfFov * safeAspect);
    const paddingFactor = 1.08; // ~8% breathing room, matches 2D component
    return Math.max(heightForDepth, heightForWidth) * paddingFactor;
  }, []);

  // Calculate flat camera height for the whole-city overview at a given aspect.
  const calculateFlatCameraHeight = useCallback(
    (aspect: number) => fitFlatHeight(cityWidth, cityDepth, aspect),
    [fitFlatHeight, cityWidth, cityDepth],
  );

  // ===========================================================================
  // SINGLE SOURCE OF TRUTH for flat (2D) framing.
  //
  // Pure function of (footprint, viewport, safeArea): the camera pose that fits
  // the city into the safe-area inner rect and pans the city center to that
  // rect's center. Everything flat derives from this — the one-shot, the seed,
  // and the per-frame flat owner — so there is exactly one framing authority and
  // nothing competes. With no safeArea it is the full-canvas overview.
  // ===========================================================================
  const computeFlatPose = useCallback(
    (sa?: SafeArea, footprint?: { width: number; depth: number; centerX: number; centerZ: number }) => {
      const aspect = getViewportAspect();
      // Default to the whole-city footprint centered at the origin; a focused
      // directory passes its own footprint + center so the same safe-area math
      // frames the directory into the inner rect instead of the full city.
      const fpWidth = footprint?.width ?? cityWidth;
      const fpDepth = footprint?.depth ?? cityDepth;
      const cx = footprint?.centerX ?? cityCenterRef.current.x;
      const cz = footprint?.centerZ ?? cityCenterRef.current.z;
      const clamp01 = (n: number | undefined) => Math.min(0.9, Math.max(0, n ?? 0));
      const l = clamp01(sa?.left);
      const r = clamp01(sa?.right);
      const t = clamp01(sa?.top);
      const b = clamp01(sa?.bottom);
      const fracW = Math.max(0.05, 1 - l - r);
      const fracH = Math.max(0.05, 1 - t - b);
      // Inflate the footprint by the inset fractions so fitFlatHeight frames it
      // into the inner rect rather than the full canvas.
      const height = fitFlatHeight(fpWidth / fracW, fpDepth / fracH, aspect);
      const w = viewportSize.width;
      const h = viewportSize.height;
      let targetX = cx;
      let targetZ = cz;
      if (w && h && (l || r || t || b)) {
        // Pan so the footprint center lands at the inner-rect center. The camera
        // target projects to canvas center; world-per-px is uniform top-down.
        const tanHalfFov = Math.tan((50 * Math.PI) / 180 / 2);
        const worldPerPx = (2 * height * tanHalfFov) / h;
        const visibleCenterX = (l * w + (w - r * w)) / 2;
        const visibleCenterY = (t * h + (h - b * h)) / 2;
        targetX = cx + (w / 2 - visibleCenterX) * worldPerPx;
        targetZ = cz + (h / 2 - visibleCenterY) * worldPerPx;
      }
      return {
        camX: targetX,
        camY: height,
        camZ: targetZ + 0.001, // tiny offset to avoid gimbal lock looking straight down
        lookX: targetX,
        lookY: 0,
        lookZ: targetZ,
      };
    },
    [getViewportAspect, fitFlatHeight, cityWidth, cityDepth, viewportSize.width, viewportSize.height],
  );

  // ===========================================================================
  // safeArea-aware 3D (grown) overview framing — the angled analog of
  // computeFlatPose. Two moves, mirroring the flat authority:
  //
  //   1. FIT — pull the rig back so the grown city SHRINKS to fit the safe-area
  //      inner rect, not just nudge. The camera height that fits a footprint
  //      scales linearly with the footprint, so the ratio of inset-fit to base-fit
  //      (the same fracW/fracH inflation computeFlatPose uses) is the distance
  //      multiplier. camY and camZ scale together, so the tilt/angle is preserved.
  //   2. PAN — slide the whole rig (camera AND look-at by the same world offset)
  //      so the city center lands at the inner-rect center instead of canvas center.
  //
  // With no insets fitScale is 1 and the pan is 0, so it returns the original
  // origin-centered overview and unframed consumers see no change.
  //
  // Horizontal (X) centering is exact: world X is parallel to the screen at this
  // azimuth. Vertical centering is first-order: a screen-vertical shift maps to a
  // world-Z move foreshortened by the camera tilt, so the Z pan is divided by
  // sin(tilt). Enough to seat the city in the inner rect; not the pixel-exact fit
  // the top-down path gets.
  // ===========================================================================
  const compute3DPose = useCallback(
    (sa?: SafeArea, footprint?: { centerX: number; centerZ: number }) => {
      const cx = footprint?.centerX ?? cityCenterRef.current.x;
      const cz = footprint?.centerZ ?? cityCenterRef.current.z;
      const baseCamY =
        maxBuildingHeight > 0 ? Math.max(citySize * 1.1, maxBuildingHeight * 2.5) : citySize * 1.1;
      const baseCamZ = citySize * 1.3; // camera sits this far behind the look-at on +Z
      const w = viewportSize.width;
      const h = viewportSize.height;
      const clamp01 = (n: number | undefined) => Math.min(0.9, Math.max(0, n ?? 0));
      const l = clamp01(sa?.left);
      const r = clamp01(sa?.right);
      const t = clamp01(sa?.top);
      const b = clamp01(sa?.bottom);
      const hasInset = !!(w && h && (l || r || t || b));
      const aspect = getViewportAspect();

      // FIT: distance multiplier = inset-fit height / base-fit height. The padding
      // factor in fitFlatHeight cancels in the ratio.
      const fracW = Math.max(0.05, 1 - l - r);
      const fracH = Math.max(0.05, 1 - t - b);
      const fitScale = hasInset
        ? fitFlatHeight(cityWidth / fracW, cityDepth / fracH, aspect) /
          Math.max(1e-6, fitFlatHeight(cityWidth, cityDepth, aspect))
        : 1;
      const camY = baseCamY * fitScale;
      const camZ = baseCamZ * fitScale;

      // PAN: convert the inner-rect-center pixel offset to a world shift at the
      // (scaled) look-at distance.
      let targetX = cx;
      let targetZ = cz;
      if (hasInset) {
        const tanHalfFov = Math.tan((50 * Math.PI) / 180 / 2);
        const dist = Math.hypot(camY, camZ);
        const sinTilt = dist > 0 ? camY / dist : 1;
        const worldPerPxX = (2 * dist * tanHalfFov * aspect) / w;
        const worldPerPxY = (2 * dist * tanHalfFov) / h;
        const visibleCenterX = (l * w + (w - r * w)) / 2;
        const visibleCenterY = (t * h + (h - b * h)) / 2;
        // X is parallel to the screen; Z is foreshortened by the tilt, so divide
        // it back out.
        targetX = cx + (w / 2 - visibleCenterX) * worldPerPxX;
        targetZ = cz + ((h / 2 - visibleCenterY) * worldPerPxY) / Math.max(0.2, sinTilt);
      }
      return {
        camX: targetX,
        camY,
        camZ: targetZ + camZ,
        lookX: targetX,
        lookY: 0,
        lookZ: targetZ,
      };
    },
    [getViewportAspect, fitFlatHeight, cityWidth, cityDepth, citySize, maxBuildingHeight, viewportSize.width, viewportSize.height],
  );

  // Calculate initial 2D position (component always starts in 2D mode). Derives
  // from the single flat-framing authority above (reads latest safeArea via ref).
  const getInitial2DPosition = useCallback(() => {
    const p = computeFlatPose(safeAreaRef.current);
    return {
      x: p.camX,
      y: p.camY,
      z: p.camZ,
      targetX: p.lookX,
      targetY: p.lookY,
      targetZ: p.lookZ,
    };
  }, [computeFlatPose]);

  // Spring animation for camera movement
  // Initialize with correct 2D position from the start
  const [{ camX, camY, camZ, lookX, lookY, lookZ }, api] = useSpring(() => {
    // Seed from the REAL measured aspect, not a hardcoded 1. react-spring runs a
    // deferred mount animation toward whatever this seed is, and that mount
    // animation always processes after the one-shot — so a hardcoded-aspect seed
    // (329) becomes the spring's standing goal and pulls the camera back down on
    // every remount/resize. Seeding from `getViewportAspect()` (which reads the
    // canvas size that exists from the first frame) makes the standing goal the
    // correct height, so the mount animation is a no-op instead of a regression.
    const initialHeight = calculateFlatCameraHeight(getViewportAspect());

    return {
      camX: 0,
      camY: initialHeight,
      camZ: 0.001,
      lookX: 0,
      lookY: 0,
      lookZ: 0,
      config: { tension: 60, friction: 20 },
      // No onStart/onRest here on purpose. The frame-loop drive gate
      // (`isAnimatingRef`) is owned by `driveCameraTo` below — set synchronously
      // when we issue a move, cleared when that move's promise resolves. Driving
      // the gate from react-spring's async onStart was racy: an `api.set`
      // (resync/snap) settling the spring fired onRest and cleared the gate
      // *after* the effect opened it, so the next onStart saw it closed and the
      // camera never moved (the "focus change freezes" bug).
    };
  });

  // Issue a deliberate camera move and own the frame-loop drive gate directly.
  // Setting `isAnimatingRef` synchronously here (rather than from the spring's
  // async onStart) removes the api.set/onStart race entirely. A monotonic token
  // ensures only the most recent move clears the gate — so rapid step changes
  // that interrupt each other (their promises resolving `finished:false`) can't
  // switch driving off while a newer move is still running.
  const cameraMoveToken = useRef(0);
  const driveCameraTo = useCallback(
    (to: Record<string, unknown>) => {
      if (!hasAppliedInitial.current) return; // one-shot owns the first framing
      // Resync the spring's stored value to the live camera first. MapControls
      // (drag/wheel) and the api.set snap paths move the camera without touching
      // the spring, so its stored value can drift; without this, a target equal
      // to the stale stored value would be a no-op and leave the visible camera
      // stranded. Safe now that onRest no longer owns the drive gate.
      if (controlsRef.current) {
        api.set({
          camX: camera.position.x,
          camY: camera.position.y,
          camZ: camera.position.z,
          lookX: controlsRef.current.target.x,
          lookY: controlsRef.current.target.y,
          lookZ: controlsRef.current.target.z,
        });
      }
      isAnimatingRef.current = true;
      invalidate(); // on-demand kick: start rendering the spring move
      const token = ++cameraMoveToken.current;
      const results = api.start(to as Parameters<typeof api.start>[0]);
      const promises = (Array.isArray(results) ? results : [results]) as Promise<
        { finished?: boolean } | undefined
      >[];
      Promise.all(promises).then((settled) => {
        // Only release the gate when the move actually RAN TO COMPLETION. An
        // `api.set` from the overview-correction effects (citySize / resize)
        // interrupts the spring and resolves these promises with
        // `finished:false`; clearing on that would freeze the camera partway
        // ("moves a little then stops"). A genuinely superseding move bumps the
        // token, so the stale `.then` is filtered out by the token check below.
        const finished = settled.every((r) => r?.finished !== false);
        if (cameraMoveToken.current === token && finished)
          isAnimatingRef.current = false;
      });
    },
    [api, camera, invalidate],
  );

  // Separate spring for orbit angle animation (animates along horizontal arc)
  const [{ orbitAngle }] = useSpring(() => ({
    orbitAngle: 0,
    config: { tension: 80, friction: 18 },
    onStart: () => {
      isOrbitingRef.current = true;
      invalidate(); // on-demand kick: start rendering the orbit
      // Claim the camera like a manual drag: a programmatic orbit chooses a
      // heading the grown-3D owner doesn't (the owner pins the framed azimuth),
      // so without this the owner eases the rotation straight back when the orbit
      // settles. Holds until the next reframe trigger re-engages the owner.
      userInteractingRef.current = true;
    },
    onRest: () => {
      isOrbitingRef.current = false;
    },
  }));

  // Separate spring for tilt angle animation (animates along vertical arc)
  const isTiltingRef = useRef(false);
  const [{ tiltAngle }] = useSpring(() => ({
    tiltAngle: 0,
    config: { tension: 80, friction: 18 },
    onStart: () => {
      isTiltingRef.current = true;
      invalidate(); // on-demand kick: start rendering the tilt
      // Same as orbit: a chosen tilt is the user's, so stand the owner down.
      userInteractingRef.current = true;
    },
    onRest: () => {
      isTiltingRef.current = false;
    },
  }));

  // Track orbit parameters during horizontal rotation
  const orbitParamsRef = useRef<{
    centerX: number;
    centerZ: number;
    distance: number;
    height: number;
  } | null>(null);

  // Track tilt parameters during vertical rotation
  const tiltParamsRef = useRef<{
    centerX: number;
    centerY: number;
    centerZ: number;
    distance: number;
    azimuthAngle: number; // horizontal angle to maintain
  } | null>(null);

  // When isFlat changes from true to false, animate to 3D view
  // Component always starts in 2D, so we only animate the 2D→3D transition
  useEffect(() => {
    if (!hasAppliedInitial.current) return;

    const isFlatChanged = prevIsFlatRef.current !== isFlat;
    if (!isFlatChanged) return;

    prevIsFlatRef.current = isFlat;

    // Leaving the flat view with a timed exit: remember where the camera is, as
    // a look-at point plus a distance and tilt, for the grown owner to swing from.
    const exitDuration = flatExitDurationRef.current;
    if (!isFlat && !focusTarget && exitDuration && exitDuration > 0 && controlsRef.current) {
      const t = controlsRef.current.target;
      const ox = camera.position.x - t.x;
      const oy = camera.position.y - t.y;
      const oz = camera.position.z - t.z;
      const distance = Math.hypot(ox, oy, oz);
      flatExitRef.current = {
        startTime: performance.now(),
        duration: exitDuration,
        look: { x: t.x, y: t.y, z: t.z },
        distance,
        polar: distance > 0 ? Math.acos(Math.min(1, Math.max(-1, oy / distance))) : 0,
      };
    } else {
      flatExitRef.current = null;
    }

    // Calculate target position for 3D view. The grown overview frames through
    // compute3DPose so it lands in the safe-area inner rect, not the full canvas.
    const overview3D = compute3DPose(safeAreaRef.current);
    const newPos = isFlat
      ? getInitial2DPosition() // Going back to 2D
      : focusTarget
      ? {
          x: focusTarget.x,
          y: Math.max(focusTarget.size * 1.5, 40),
          z: focusTarget.z + Math.max(focusTarget.size * 2, 50),
          targetX: focusTarget.x,
          targetY: 0,
          targetZ: focusTarget.z,
        }
      : {
          x: overview3D.camX,
          y: overview3D.camY,
          z: overview3D.camZ,
          targetX: overview3D.lookX,
          targetY: overview3D.lookY,
          targetZ: overview3D.lookZ,
        };

    driveCameraTo({
      camX: newPos.x,
      camY: newPos.y,
      camZ: newPos.z,
      lookX: newPos.targetX,
      lookY: newPos.targetY,
      lookZ: newPos.targetZ,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isFlat]); // Only animate when isFlat changes, not when focusTarget/citySize/etc change

  // Animate the camera when focusTarget changes (works in both 2D and 3D).
  // - 3D + target:  frame the directory using the same math as the 2D→3D path
  // - 3D + null:    ease back to the overview position
  // - 2D + target:  pan top-down camera over the directory and zoom to fit it
  // - 2D + null:    return to the centered top-down overview
  useEffect(() => {
    if (!hasAppliedInitial.current) return;

    let newPos: {
      x: number;
      y: number;
      z: number;
      targetX: number;
      targetY: number;
      targetZ: number;
    };

    // FLAT mode: the per-frame owner is the single writer. Feed it an imperative
    // pose via flatOverrideRef (the focused footprint, or null to fall back to the
    // safeArea overview) and let it ease there and HOLD it. Routing flat focus
    // through the spring (driveCameraTo) let the useSpring seed's standing OVERVIEW
    // goal re-assert and drag the camera back out ("eases in, then fills the whole
    // view"). The owner runs every frame and overrides the spring, so the seed
    // can't win. This mirrors how setCameraFlatView frames a sub-rect.
    if (isFlat) {
      if (focusTarget) {
        // Same rect-fit as the overview, framing the focused directory's
        // footprint through the safe-area authority, so the directory lands in the
        // inner rect (clear of overlay insets) rather than dead center.
        flatOverrideRef.current = computeFlatPose(safeAreaRef.current, {
          width: focusTarget.width,
          depth: focusTarget.depth,
          centerX: focusTarget.x,
          centerZ: focusTarget.z,
        });
      } else {
        // Unfocus: drop the override so the owner returns to the safeArea overview.
        flatOverrideRef.current = null;
      }
      userInteractingRef.current = false;
      return;
    }

    // 3D mode: animate via the spring (the owner only runs while flat). The
    // unfocused overview frames through compute3DPose so it lands in the
    // safe-area inner rect rather than the full canvas.
    if (focusTarget) {
      newPos = {
        x: focusTarget.x,
        y: Math.max(focusTarget.size * 1.5, 40),
        z: focusTarget.z + Math.max(focusTarget.size * 2, 50),
        targetX: focusTarget.x,
        targetY: 0,
        targetZ: focusTarget.z,
      };
    } else {
      const p = compute3DPose(safeAreaRef.current);
      newPos = {
        x: p.camX,
        y: p.camY,
        z: p.camZ,
        targetX: p.lookX,
        targetY: p.lookY,
        targetZ: p.lookZ,
      };
    }

    driveCameraTo({
      camX: newPos.x,
      camY: newPos.y,
      camZ: newPos.z,
      lookX: newPos.targetX,
      lookY: newPos.targetY,
      lookZ: newPos.targetZ,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusTarget, isFlat]);

  // Re-engage the per-frame flat owner on any reframe trigger. While the user is
  // dragging (userInteractingRef, set by MapControls `onStart`) the owner stands
  // down so they can move freely; a change to the safe area, viewport, or city
  // footprint means "reframe", so clearing the flag lets the owner ease to the
  // new pose. The snap-based citySize/resize correctors are GONE — the single
  // owner in the frame loop below reads these inputs live and maintains the
  // framing, so there is no second writer to fight (the whole "eases to the right
  // place then fills the view" / "reverts to full on hover" class of bugs).
  useEffect(() => {
    userInteractingRef.current = false;
  }, [viewportSize.width, viewportSize.height, cityWidth, cityDepth]);

  // An explicit safeArea change is the declarative path asserting itself: drop
  // any imperative setFlatView/setTarget override so the owner frames from
  // safeArea, and re-engage after interaction. EXCEPT when a focusDirectory is
  // active — that's a declarative focus that must survive the reframe, so
  // re-derive its pose into the NEW safeArea (the same rect-fit the focus
  // effect uses) rather than reverting to the full-city overview. Without this,
  // anything that shrinks the map viewport (e.g. opening the file-tree side
  // panel) changes safeArea, drops the override, and the city rezooms back out
  // to the whole skyline.
  useEffect(() => {
    const focus = focusTargetRef.current;
    if (isFlatRef.current && focus) {
      flatOverrideRef.current = computeFlatPose(safeAreaRef.current, {
        width: focus.width,
        depth: focus.depth,
        centerX: focus.x,
        centerZ: focus.z,
      });
    } else {
      flatOverrideRef.current = null;
    }
    userInteractingRef.current = false;
  }, [safeArea?.top, safeArea?.bottom, safeArea?.left, safeArea?.right]);

  // When cityData changes (new cityWidth/cityDepth), reset the one-shot guard so
  // the useFrame block re-fires the initial framing. Without this, switching repos
  // while FileCity3D stays mounted would lerp from the old camera position to the
  // new one via the flat owner (~660ms visible animation) instead of snapping
  // instantly. Resetting hasNotifiedReady lets onCameraReady fire again so the
  // host can re-hide visibility until the new frame lands. Multi-city hosts feed
  // the *focus frame* through cityWidth/cityDepth, so they opt out — a focus
  // transition must ease via the flat owner, not snap.
  useEffect(() => {
    if (!resnapOnFootprintChange) return;
    hasAppliedInitial.current = false;
    hasNotifiedReady.current = false;
  }, [cityWidth, cityDepth, resnapOnFootprintChange]);

  // No 3D-specific reframe effect: the grown overview owner in the frame loop
  // reads safeArea/viewport/footprint LIVE every frame, and the resize/safeArea
  // effects above already drop userInteractingRef so the owner re-engages after
  // interaction. Adding a driveCameraTo here would be a second writer competing
  // with the owner — the exact bug class the single-owner design removes.

  // Update camera each frame
  useFrame((state, delta) => {
    frameCount.current++;

    // Track when the R3F viewport size last changed. Boot churn (default size ->
    // measured size, or a container settling through intermediate sizes) must not
    // be eased across; this timestamp gates both the one-shot framing and the
    // flat owner's snap-vs-ease decision.
    if (
      viewportSize.width !== lastViewportRef.current.w ||
      viewportSize.height !== lastViewportRef.current.h
    ) {
      lastViewportRef.current = { w: viewportSize.width, h: viewportSize.height };
      stableViewportSinceRef.current = performance.now();
    }

    // One-shot initial 2D framing. Component always starts in 2D mode, so we
    // set the correct top-down position once — but on the first frame where the
    // city is actually framable (has content) AND the controls ref is attached,
    // not literally frame 1. Firing only on frame 1 meant that if the city
    // bounds weren't populated yet (or MapControls hadn't mounted), the camera
    // locked onto a degenerate `citySize` — a tiny height that reads as "zoomed
    // in at the origin" — and never recovered. Retrying until ready frames the
    // overview correctly on the first paintable frame, with no wrong-camera flash.
    if (!hasAppliedInitial.current) {
      if (!cityReady || !controlsRef.current) {
        invalidate(); // keep polling frames until the city is framable
        return;
      }
      // Also wait until the canvas has a real measured size. Framing before the
      // measurement lands would compute the flat height from the default aspect
      // (1) and freeze it — the "fits height instead of width in a portrait
      // viewport" bug. The resize effect above is a safety net, but gating here
      // frames correctly on the first visible frame with no snap.
      const measured = viewportSize.width > 0 && viewportSize.height > 0;
      const domMeasured =
        gl.domElement && gl.domElement.clientWidth > 0 && gl.domElement.clientHeight > 0;
      if (!measured && !domMeasured) {
        invalidate(); // keep polling frames until the canvas is measured
        return;
      }
      // R3F's viewport aspect must match the actual DOM canvas aspect before we
      // frame. R3F can hold a stale/default size (e.g. 300x150) for the first
      // beat after mount; framing against it bakes in the wrong aspect, and the
      // flat owner then eases to the true-measure pose — the "camera drives on
      // load" glitch. Aspect (not size) is compared because R3F reports device
      // pixels on HiDPI screens while the DOM rect is CSS px.
      const domAspect =
        domMeasured ? gl.domElement!.clientWidth / gl.domElement!.clientHeight : 0;
      const viewAspect =
        measured ? viewportSize.width / viewportSize.height : 0;
      if (domAspect > 0 && Math.abs(domAspect - viewAspect) > 0.05) {
        invalidate(); // keep polling until R3F's measurement lands
        return;
      }
      // Frame only against a viewport that has held steady — a pose computed from
      // a mid-churn size bakes in the wrong framing, and the flat owner would then
      // ease (or snap) to the settled pose on the first visible frame.
      if (performance.now() - stableViewportSinceRef.current < 60) {
        invalidate(); // keep polling until the viewport stops changing
        return;
      }

      // Ensure camera FOV is correct (defaults to 75 before prop applies)
      const perspCam = camera as THREE.PerspectiveCamera;
      if (perspCam.fov !== 50) {
        perspCam.fov = 50;
        perspCam.updateProjectionMatrix();
      }

      // Calculate initial 2D position with correct aspect ratio
      const initialPos = getInitial2DPosition();

      camera.position.set(initialPos.x, initialPos.y, initialPos.z);
      controlsRef.current.target.set(initialPos.targetX, initialPos.targetY, initialPos.targetZ);
      controlsRef.current.update();

      // Pin the spring to the framed position. Use `api.set` (not
      // `api.start({ immediate: true })`): set updates the spring's GOAL and
      // cancels any pending animation, whereas the immediate-start only jumped
      // the displayed value — leaving the goal at the `useSpring` seed (the
      // aspect=1 height) so react-spring's deferred initial animation eased the
      // camera right back down to it.
      api.set({
        camX: initialPos.x,
        camY: initialPos.y,
        camZ: initialPos.z,
        lookX: initialPos.targetX,
        lookY: initialPos.targetY,
        lookZ: initialPos.targetZ,
      });

      hasAppliedInitial.current = true;

      invalidate(); // let the per-frame owner engage on the next frame
      return;
    }

    // Deferred camera-ready: the canvas stays opacity 0 until the viewport has
    // held its size steady, so the initial framing that fades in is the final
    // one. Firing this early (right after the one-shot) lets the user catch the
    // flat owner easing across a container that is still settling (0x0 ->
    // 300x150 -> 1280x800) as the visible "drive on load". Wait out the settle
    // window instead; the camera tracks it via snap-while-unsettled (below).
    if (!hasNotifiedReady.current && onCameraReady) {
      if (performance.now() - stableViewportSinceRef.current >= 400) {
        hasNotifiedReady.current = true;
        onCameraReady();
        invalidate();
      } else {
        invalidate(); // keep polling until the viewport has settled
      }
    }

    // Wait for controls before driving the camera.
    if (!controlsRef.current) return;

    // On-demand drive gate: this frame requests another only while the camera is
    // actually moving (orbit/tilt/spring active, or an owner still easing to its
    // pose). Once every lerp snaps to target, needsFrame stays false and demand
    // mode goes quiet — no per-frame writer churning while the view is at rest.
    let needsFrame = false;


    // Handle orbit animation (horizontal rotation along arc)
    if (isOrbitingRef.current && orbitParamsRef.current) {
      needsFrame = true; // spring-driven; runs until orbitApi's onRest clears the ref
      const { centerX, centerZ, distance, height } = orbitParamsRef.current;
      const currentAngle = orbitAngle.get();
      const radians = (currentAngle * Math.PI) / 180;

      const newX = centerX + Math.sin(radians) * distance;
      const newZ = centerZ + Math.cos(radians) * distance;

      camera.position.set(newX, height, newZ);
      controlsRef.current.target.set(centerX, 0, centerZ);
      controlsRef.current.update();

      // Sync position spring + the held pose to the current orbit position, so the
      // 3D hold owner re-asserts the rotated pose once the orbit settles.
      const orbitPose = { camX: newX, camY: height, camZ: newZ, lookX: centerX, lookY: 0, lookZ: centerZ };
      api.set(orbitPose);
      held3DPoseRef.current = orbitPose;
    }
    // Handle tilt animation (vertical rotation along arc)
    else if (isTiltingRef.current && tiltParamsRef.current) {
      needsFrame = true; // spring-driven; runs until tiltApi's onRest clears the ref
      const { centerX, centerY, centerZ, distance, azimuthAngle } = tiltParamsRef.current;
      const currentTilt = tiltAngle.get();

      // Convert tilt angle to polar angle (0° tilt = looking down, 90° tilt = level)
      // Clamp to avoid extreme angles
      const clampedTilt = Math.max(0, Math.min(85, currentTilt));
      const polarRadians = (clampedTilt * Math.PI) / 180;
      const azimuthRadians = (azimuthAngle * Math.PI) / 180;

      // Spherical to Cartesian conversion
      // polarRadians: 0 = top, PI/2 = level
      const newX = centerX + distance * Math.sin(polarRadians) * Math.sin(azimuthRadians);
      const newY = centerY + distance * Math.cos(polarRadians);
      const newZ = centerZ + distance * Math.sin(polarRadians) * Math.cos(azimuthRadians);

      camera.position.set(newX, newY, newZ);
      controlsRef.current.target.set(centerX, centerY, centerZ);
      controlsRef.current.update();

      // Sync position spring + held pose to the current tilt position, so the 3D
      // hold owner re-asserts the tilted pose once the tilt settles.
      const tiltPose = { camX: newX, camY: newY, camZ: newZ, lookX: centerX, lookY: centerY, lookZ: centerZ };
      api.set(tiltPose);
      held3DPoseRef.current = tiltPose;
    }
    // Handle position animation (spring-driven 2D<->3D / focus / imperative moves)
    // THE flat-framing owner. In flat mode this is the SINGLE writer of the
    // camera, and it takes PRIORITY over the spring branch below — so a stale
    // `isAnimatingRef` (a deliberate move whose promise never resolved) can't
    // starve it and leave an imperative `setFlatView` override unapplied (the
    // "panel stays full" bug). The spring branch only drives NON-flat moves
    // (2D<->3D / focus transitions), where `isFlat` is false. The owner eases
    // toward the one pose `computeFlatPose` defines; runs after React commit (so
    // it overrides drei re-applying the seed); reads inputs live (absorbing
    // resize / citySize / safeArea with no separate corrector); and stands down
    // while the user is interacting so MapControls owns the camera.
    else if (isFlat && !userInteractingRef.current) {
      // Source of the target pose: an imperative override (setFlatView / setTarget,
      // OR a flat focus on a directory) wins; otherwise the declarative safeArea
      // framing.
      const pose = flatOverrideRef.current ?? computeFlatPose(safeAreaRef.current);
      // Make sure the controls/projection can actually REACH this pose. A deep
      // inset (small visible band) demands a tall camera; an imperative override
      // isn't reactive in the maxDistance/far props, so without this the camera
      // clamps short — "stops shrinking before it fits." Bump per-frame; drei
      // resets the props on render and we re-bump after commit.
      const reach = pose.camY * 1.25;
      if (controlsRef.current.maxDistance < reach) controlsRef.current.maxDistance = reach;
      const perspCam = camera as THREE.PerspectiveCamera;
      if (perspCam.far < reach * 1.5) {
        perspCam.far = reach * 1.5;
        perspCam.updateProjectionMatrix();
      }
      // Only ease once the viewport has held steady for a real window. During
      // boot (or a resize in progress) the size is still settling, so easing
      // would visibly "drive" the camera; snap instead, and the moment it stops
      // changing the pose is already correct (from == to), so the first eased
      // frame is a no-op. Real moves that leave the viewport alone — focus,
      // safeArea, footprint — ease as before.
      const viewportSettled =
        performance.now() - stableViewportSinceRef.current >= 100;
      if (viewportSettled) {
        // Duration-based ease-in-out. Exponential smoothing is front-loaded (a
        // violent burst in the first ~150ms) with an infinite asymptotic tail, so
        // a combined focus move reads as "zoom in first, then move over" and never
        // has a definite endpoint. A fixed ease-in-out starts slow, accelerates
        // through the middle (pan and zoom visible together), and stops cleanly.
        // The look-target is derived from the eased height so its screen-pixel
        // offset tracks the remaining zoom exactly: offset_px ∝ (H - H1).
      const eased = flatEaseRef.current;
      const targetChanged =
        !eased ||
        Math.abs(pose.camY - eased.to.height) > 0.25 ||
        Math.abs(pose.lookX - eased.to.x) > 0.25 ||
        Math.abs(pose.lookZ - eased.to.z) > 0.25;
      if (targetChanged) {
        flatEaseRef.current = {
          startTime: state.clock.elapsedTime,
          duration: FLAT_EASE_DURATION_S,
          from: {
            x: controlsRef.current.target.x,
            y: controlsRef.current.target.y,
            z: controlsRef.current.target.z,
            height: camera.position.y,
          },
          to: { x: pose.lookX, y: pose.lookY, z: pose.lookZ, height: pose.camY },
        };
      }
      const e = flatEaseRef.current!;
      const t = Math.min(1, Math.max(0, (state.clock.elapsedTime - e.startTime) / e.duration));
      if (t < 1) needsFrame = true; // still easing — request another frame
      const p = t < 1 ? t * t * (3 - 2 * t) : 1; // smoothstep ease-in-out
      const camHeight = e.from.height + (e.to.height - e.from.height) * p;
      const heightRange = e.to.height - e.from.height;
      let tx: number;
      let tz: number;
      if (Math.abs(heightRange) > 0.01) {
        // Keep the target's screen offset proportional to the remaining zoom so
        // pan and zoom finish together (the pan doesn't collapse into the first
        // frames while the descent dominates).
        const ratio =
          (camHeight * (camHeight - e.to.height)) /
          (e.from.height * (e.from.height - e.to.height));
        tx = e.to.x - (e.to.x - e.from.x) * ratio;
        tz = e.to.z - (e.to.z - e.from.z) * ratio;
      } else {
        // Pure-pan moves (no height change) lerp the target directly.
        tx = e.from.x + (e.to.x - e.from.x) * p;
        tz = e.from.z + (e.to.z - e.from.z) * p;
      }
      const ty = e.from.y + (e.to.y - e.from.y) * p;
      controlsRef.current.target.set(tx, ty, tz);
      camera.position.set(tx, camHeight, tz + 0.001);
      controlsRef.current.update();
      api.set({
        camX: camera.position.x,
        camY: camera.position.y,
        camZ: camera.position.z,
        lookX: controlsRef.current.target.x,
        lookY: controlsRef.current.target.y,
        lookZ: controlsRef.current.target.z,
      });
      } else {
        // Viewport still settling (boot churn / resize in progress): snap to the
        // pose and seed the ease from it so nothing animates across the churn.
        flatEaseRef.current = {
          startTime: state.clock.elapsedTime,
          duration: FLAT_EASE_DURATION_S,
          from: {
            x: pose.lookX,
            y: pose.lookY,
            z: pose.lookZ,
            height: pose.camY,
          },
          to: { x: pose.lookX, y: pose.lookY, z: pose.lookZ, height: pose.camY },
        };
        controlsRef.current.target.set(pose.lookX, pose.lookY, pose.lookZ);
        camera.position.set(pose.camX, pose.camY, pose.camZ);
        controlsRef.current.update();
        api.set({
          camX: camera.position.x,
          camY: camera.position.y,
          camZ: camera.position.z,
          lookX: controlsRef.current.target.x,
          lookY: controlsRef.current.target.y,
          lookZ: controlsRef.current.target.z,
        });
      }
    }
    // THE grown (3D) owner — the angled analog of the flat owner above. It NEVER
    // fully stands down in 3D (except during an active MapControls gesture), so
    // there is always a per-frame writer defeating drei re-applying the camera
    // seed and any MapControls residual — the second-writers that yank a 3D view
    // back to the seed ("starts to move, then snaps back"). Two modes:
    //   HOLD  (user has posed it): re-assert their captured pose every frame, so a
    //         rotate/tilt/zoom/pan sticks instead of being clobbered to the seed.
    //   FRAME (declarative): ease toward compute3DPose(safeArea) and keep it.
    // Stands down only mid-gesture (draggingRef) so MapControls can move freely,
    // and during a focus (the close-up is spring-driven below).
    else if (!isFlat && !draggingRef.current && !focusTargetRef.current) {
      if (userInteractingRef.current) {
        flatExitRef.current = null; // a takeover ends the timed exit
        const h = held3DPoseRef.current;
        if (h) {
          // Ease toward the held pose (so a rotate/tilt animates smoothly) and
          // hold it. Ease the look-at AND the rig offset so the camera is always
          // derived from target + offset — no independent drift, no yaw wobble.
          // When already at held, lerp snaps to it, so this still defeats the seed
          // every frame like a hard re-assert.
          const a = 1 - Math.exp(-transitionRateRef.current * delta);
          const lerp = (cur: number, to: number) => {
            if (Math.abs(to - cur) < 0.01) return to;
            needsFrame = true; // still easing toward the held pose
            return cur + (to - cur) * a;
          };
          const tx = lerp(controlsRef.current.target.x, h.lookX);
          const ty = lerp(controlsRef.current.target.y, h.lookY);
          const tz = lerp(controlsRef.current.target.z, h.lookZ);
          const ox = lerp(camera.position.x - controlsRef.current.target.x, h.camX - h.lookX);
          const oy = lerp(camera.position.y - controlsRef.current.target.y, h.camY - h.lookY);
          const oz = lerp(camera.position.z - controlsRef.current.target.z, h.camZ - h.lookZ);
          controlsRef.current.target.set(tx, ty, tz);
          camera.position.set(tx + ox, ty + oy, tz + oz);
          controlsRef.current.update();
        }
      } else {
        const pose = compute3DPose(safeAreaRef.current);
        // Reach: the inset fit pulls the rig back, so make sure the controls/
        // projection can get there (drei resets these on render; re-bump after).
        const reach =
          Math.hypot(pose.camX - pose.lookX, pose.camY - pose.lookY, pose.camZ - pose.lookZ) * 1.25;
        if (controlsRef.current.maxDistance < reach) controlsRef.current.maxDistance = reach;
        const perspCam = camera as THREE.PerspectiveCamera;
        if (perspCam.far < reach * 1.5) {
          perspCam.far = reach * 1.5;
          perspCam.updateProjectionMatrix();
        }
        const exit = flatExitRef.current;
        if (exit) {
          // Timed flat -> 3D exit. Swing the camera along an arc: the look-at
          // point, the distance and the tilt each run from where the flat view
          // left them to the framed pose, on one ease-in-out clock. Interpolating
          // tilt and distance (rather than the camera's x/y/z) is what keeps the
          // start gentle: a straight line out from directly overhead turns the
          // view fastest in its first moments.
          const p = Math.min(1, (performance.now() - exit.startTime) / exit.duration);
          // Sine ease-in-out: the gentlest of the standard curves through its
          // middle (peak speed about 1.6x the average, against 3x for a cubic),
          // so the swing reads as a steady pan rather than a pause and a flip.
          const e = (1 - Math.cos(Math.PI * p)) / 2;
          const toX = pose.camX - pose.lookX;
          const toY = pose.camY - pose.lookY;
          const toZ = pose.camZ - pose.lookZ;
          const toDistance = Math.hypot(toX, toY, toZ);
          const toPolar =
            toDistance > 0 ? Math.acos(Math.min(1, Math.max(-1, toY / toDistance))) : 0;
          // The flat view looks straight down, where azimuth is undefined, so the
          // arc takes the framed pose's azimuth throughout.
          const azimuth = Math.atan2(toX, toZ);
          const distance = exit.distance + (toDistance - exit.distance) * e;
          const polar = exit.polar + (toPolar - exit.polar) * e;
          const tx = exit.look.x + (pose.lookX - exit.look.x) * e;
          const ty = exit.look.y + (pose.lookY - exit.look.y) * e;
          const tz = exit.look.z + (pose.lookZ - exit.look.z) * e;
          const horizontal = distance * Math.sin(polar);
          controlsRef.current.target.set(tx, ty, tz);
          camera.position.set(
            tx + horizontal * Math.sin(azimuth),
            ty + distance * Math.cos(polar),
            tz + horizontal * Math.cos(azimuth),
          );
          controlsRef.current.update();
          if (p < 1) needsFrame = true;
          else flatExitRef.current = null;
        } else {
          const a = 1 - Math.exp(-transitionRateRef.current * delta);
          const lerp = (cur: number, to: number) => {
            if (Math.abs(to - cur) < 0.01) return to;
            needsFrame = true; // still easing toward the framed 3D pose
            return cur + (to - cur) * a;
          };
          // Ease the look-at AND the rig offset (camera relative to target). Deriving
          // the camera from target + offset — rather than lerping its absolute
          // position independently — pins the azimuth, so the tilt eases in without a
          // yaw wobble (the same reasoning as the flat owner's strictly-above trick).
          const tx = lerp(controlsRef.current.target.x, pose.lookX);
          const ty = lerp(controlsRef.current.target.y, pose.lookY);
          const tz = lerp(controlsRef.current.target.z, pose.lookZ);
          const ox = lerp(camera.position.x - controlsRef.current.target.x, pose.camX - pose.lookX);
          const oy = lerp(camera.position.y - controlsRef.current.target.y, pose.camY - pose.lookY);
          const oz = lerp(camera.position.z - controlsRef.current.target.z, pose.camZ - pose.lookZ);
          controlsRef.current.target.set(tx, ty, tz);
          camera.position.set(tx + ox, ty + oy, tz + oz);
          controlsRef.current.update();
        }
        // Seed the held pose from the framed pose, so a later takeover holds from
        // here, and keep the spring's stored value in step for a focus / 3D->2D move.
        held3DPoseRef.current = {
          camX: camera.position.x,
          camY: camera.position.y,
          camZ: camera.position.z,
          lookX: controlsRef.current.target.x,
          lookY: controlsRef.current.target.y,
          lookZ: controlsRef.current.target.z,
        };
        api.set({
          camX: camera.position.x,
          camY: camera.position.y,
          camZ: camera.position.z,
          lookX: controlsRef.current.target.x,
          lookY: controlsRef.current.target.y,
          lookZ: controlsRef.current.target.z,
        });
      }
    }
    // Spring-driven non-flat moves: 3D focus close-up transitions. Gated on
    // !userInteractingRef so it NEVER fights the user: the grown owner interrupts
    // the toggle/overview spring (api.set each frame), which resolves its promise
    // `finished:false` and leaves `isAnimatingRef` stuck true — without this gate
    // the branch would re-assert the stored spring pose the instant the user grabs
    // the camera ("touch it and it snaps back"). MapControls owns the camera while
    // the user interacts, just like the flat path.
    else if (isAnimatingRef.current && !userInteractingRef.current) {
      needsFrame = true; // spring move in flight; driveCameraTo clears the gate on rest
      camera.position.set(camX.get(), camY.get(), camZ.get());
      controlsRef.current.target.set(lookX.get(), lookY.get(), lookZ.get());
      controlsRef.current.update();
    }

    if (needsFrame) invalidate();
  });

  const resetToInitial = useCallback(() => {
    // Drop any imperative flat override so the owner returns to the default
    // overview (safeArea or full-canvas) in flat mode.
    flatOverrideRef.current = null;
    userInteractingRef.current = false;
    const targetHeight = citySize * 1.1;
    const targetZ = citySize * 1.3;
    const { x: cx, z: cz } = cityCenterRef.current;

    driveCameraTo({
      camX: cx,
      camY: targetHeight,
      camZ: cz + targetZ,
      lookX: cx,
      lookY: 0,
      lookZ: cz,
    });
  }, [citySize, driveCameraTo]);

  const moveTo = useCallback((x: number, z: number, size?: number) => {
    const effectiveSize = size ?? citySize * 0.3;
    // In flat (top-down) mode the spring-driven move is defeated every frame by
    // the flat owner, which eases toward `flatOverrideRef ?? computeFlatPose`.
    // Drive the same override instead so the zoom actually sticks.
    if (isFlatRef.current) {
      const aspect = getViewportAspect();
      // The label badge hangs off the footprint's back edge (world -Z) and its
      // world extent is fixed in px, so a footprint-only frame cuts it off. Its
      // world height grows with camera height (px * worldPerPx), giving
      //   H = (size + chipPx * (2H·tan)/vh) * p / (2·tan)
      //   => H = fitFlatHeight(size,size,aspect) / (1 - chipPx·p / vh)
      const vh = Math.max(viewportSize.height || 1, 1);
      const badgeScreenPx = 40; // 30px chip + ~10px gap/breathing room
      const denom = Math.max(1 - (badgeScreenPx * 1.08) / vh, 0.15);
      const height = fitFlatHeight(effectiveSize, effectiveSize, aspect) / denom;
      flatOverrideRef.current = {
        camX: x,
        camY: height,
        camZ: z + 0.001, // tiny offset to avoid gimbal lock looking straight down
        lookX: x,
        lookY: 0,
        lookZ: z,
      };
      userInteractingRef.current = false;
      invalidate(); // on-demand kick: ref-only change, so the owner won't run without it
      return;
    }
    const distance = Math.max(effectiveSize * 2, 50);
    const height = Math.max(effectiveSize * 1.5, 40);

    driveCameraTo({
      camX: x,
      camY: height,
      camZ: z + distance,
      lookX: x,
      lookY: 0,
      lookZ: z,
    });
  }, [citySize, driveCameraTo, fitFlatHeight, getViewportAspect, invalidate, viewportSize.height]);

  // Position the camera directly above a target at a given height (flat /
  // top-down view). Useful for fitting the city into a visible sub-rect of
  // the canvas — raise `height` to make the city appear smaller, lower it to
  // zoom in. Pairs with `setTarget` for pan-only changes.
  const setFlatView = useCallback(
    (x: number, z: number, height: number) => {
      // Feed the single flat owner an imperative pose. The owner eases to it and
      // holds it (no correctors/seed to revert it). Clearing userInteracting lets
      // the imperative call take control even if the user had grabbed the camera.
      flatOverrideRef.current = {
        camX: x,
        camY: height,
        camZ: z + 0.001, // tiny offset to avoid gimbal lock looking straight down
        lookX: x,
        lookY: 0,
        lookZ: z,
      };
      userInteractingRef.current = false;
      invalidate(); // on-demand kick: ref-only change, so the owner won't run without it
    },
    [invalidate],
  );

  // Set camera target (look-at point). In flat mode this is a top-down pan fed
  // to the owner (keeping the current height); in 3D it maintains the current
  // offset and animates via the spring.
  const setTarget = useCallback((x: number, y: number, z: number, options?: RotateOptions) => {
    if (isFlatRef.current) {
      flatOverrideRef.current = {
        camX: x,
        camY: camera.position.y,
        camZ: z + 0.001,
        lookX: x,
        lookY: y,
        lookZ: z,
      };
      userInteractingRef.current = false;
      invalidate(); // on-demand kick: ref-only change in flat mode
      return;
    }
    // 3D: maintain current offset from target, animate via the spring.
    const currentTargetX = controlsRef.current?.target.x ?? 0;
    const currentTargetY = controlsRef.current?.target.y ?? 0;
    const currentTargetZ = controlsRef.current?.target.z ?? 0;
    const newCamX = x + (camera.position.x - currentTargetX);
    const newCamY = y + (camera.position.y - currentTargetY);
    const newCamZ = z + (camera.position.z - currentTargetZ);
    const animConfig = options?.duration
      ? { duration: options.duration, easing: (t: number) => t }
      : { tension: 60, friction: 20 };
    driveCameraTo({
      camX: newCamX,
      camY: newCamY,
      camZ: newCamZ,
      lookX: x,
      lookY: y,
      lookZ: z,
      config: animConfig,
    });
  }, [camera, driveCameraTo, invalidate]);

  // Convert cardinal direction to angle in degrees
  const directionToAngle = (dir: 'north' | 'south' | 'east' | 'west'): number => {
    switch (dir) {
      case 'north': return 180;
      case 'south': return 0;
      case 'east': return 270;
      case 'west': return 90;
    }
  };

  // Current azimuth (degrees, measured from +Z toward +X).
  const computeCurrentAngle = useCallback(() => {
    const targetX = controlsRef.current?.target.x ?? 0;
    const targetZ = controlsRef.current?.target.z ?? 0;
    const dx = camera.position.x - targetX;
    const dz = camera.position.z - targetZ;
    let angle = Math.atan2(dx, dz) * (180 / Math.PI);
    if (angle < 0) angle += 360;
    return angle;
  }, [camera]);

  // Current polar angle (degrees from straight-up: 0 = top-down, 90 = level).
  const computeCurrentTilt = useCallback(() => {
    const targetX = controlsRef.current?.target.x ?? 0;
    const targetY = controlsRef.current?.target.y ?? 0;
    const targetZ = controlsRef.current?.target.z ?? 0;
    const dx = camera.position.x - targetX;
    const dy = camera.position.y - targetY;
    const dz = camera.position.z - targetZ;
    const distance = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (distance === 0) return 45;
    return (Math.acos(dy / distance) * 180) / Math.PI;
  }, [camera]);

  const tiltPresetToAngle = (preset: 'top' | 'level' | 'high' | 'low'): number => {
    switch (preset) {
      case 'top': return 15; // Near top-down
      case 'high': return 35; // High angle
      case 'low': return 60; // Low angle
      case 'level': return 80; // Near horizontal
    }
  };

  // 3D distance from the camera to its look-at target.
  const cameraTargetDistance = useCallback(() => {
    const tx = controlsRef.current?.target.x ?? 0;
    const ty = controlsRef.current?.target.y ?? 0;
    const tz = controlsRef.current?.target.z ?? 0;
    return Math.hypot(camera.position.x - tx, camera.position.y - ty, camera.position.z - tz);
  }, [camera]);

  // The rotation/tilt path. Place the held grown-3D pose from spherical coords
  // around the look-at target and claim the camera, so the per-frame hold owner
  // eases the camera there and HOLDS it. This bypasses the orbit/tilt springs
  // entirely (they did not animate to their goal reliably — a single start landed
  // at 0->18->0) and reuses the one writer we know holds: the 3D hold owner.
  const setHeldFromSpherical = useCallback(
    (azimuthDeg: number, polarDeg: number, dist: number, tx: number, ty: number, tz: number) => {
      const az = (azimuthDeg * Math.PI) / 180;
      // Clamp polar away from straight-down / under-ground to avoid gimbal flips.
      const po = (Math.max(5, Math.min(88, polarDeg)) * Math.PI) / 180;
      const horiz = dist * Math.sin(po);
      held3DPoseRef.current = {
        camX: tx + horiz * Math.sin(az),
        camY: ty + dist * Math.cos(po),
        camZ: tz + horiz * Math.cos(az),
        lookX: tx,
        lookY: ty,
        lookZ: tz,
      };
      userInteractingRef.current = true;
      isAnimatingRef.current = false;
    },
    [],
  );

  // Rotate to an absolute azimuth (degrees or compass direction), keeping tilt.
  const rotateTo = useCallback(
    (angleOrDirection: number | 'north' | 'south' | 'east' | 'west', _options?: RotateOptions) => {
      if (!controlsRef.current) return;
      const targetAngle =
        typeof angleOrDirection === 'number' ? angleOrDirection : directionToAngle(angleOrDirection);
      setHeldFromSpherical(
        targetAngle,
        computeCurrentTilt(),
        cameraTargetDistance(),
        controlsRef.current.target.x,
        controlsRef.current.target.y,
        controlsRef.current.target.z,
      );
    },
    [computeCurrentTilt, cameraTargetDistance, setHeldFromSpherical],
  );

  // Rotate by a relative azimuth delta (positive = clockwise), keeping tilt.
  const rotateBy = useCallback(
    (degrees: number, _options?: RotateOptions) => {
      if (!controlsRef.current) return;
      setHeldFromSpherical(
        computeCurrentAngle() + degrees,
        computeCurrentTilt(),
        cameraTargetDistance(),
        controlsRef.current.target.x,
        controlsRef.current.target.y,
        controlsRef.current.target.z,
      );
    },
    [computeCurrentAngle, computeCurrentTilt, cameraTargetDistance, setHeldFromSpherical],
  );

  // Tilt to an absolute polar angle or preset, keeping azimuth.
  const tiltTo = useCallback(
    (angleOrPreset: number | 'top' | 'level' | 'high' | 'low', _options?: RotateOptions) => {
      if (!controlsRef.current) return;
      const targetTilt =
        typeof angleOrPreset === 'number' ? angleOrPreset : tiltPresetToAngle(angleOrPreset);
      setHeldFromSpherical(
        computeCurrentAngle(),
        targetTilt,
        cameraTargetDistance(),
        controlsRef.current.target.x,
        controlsRef.current.target.y,
        controlsRef.current.target.z,
      );
    },
    [computeCurrentAngle, cameraTargetDistance, setHeldFromSpherical],
  );

  // Tilt by a relative polar delta, keeping azimuth.
  const tiltBy = useCallback(
    (degrees: number, _options?: RotateOptions) => {
      if (!controlsRef.current) return;
      setHeldFromSpherical(
        computeCurrentAngle(),
        computeCurrentTilt() + degrees,
        cameraTargetDistance(),
        controlsRef.current.target.x,
        controlsRef.current.target.y,
        controlsRef.current.target.z,
      );
    },
    [computeCurrentAngle, computeCurrentTilt, cameraTargetDistance, setHeldFromSpherical],
  );

  const getCurrentPosition = useCallback(() => {
    return {
      x: camera.position.x,
      y: camera.position.y,
      z: camera.position.z,
    };
  }, [camera]);

  const getCurrentTarget = useCallback(() => {
    return {
      x: controlsRef.current?.target.x ?? 0,
      y: controlsRef.current?.target.y ?? 0,
      z: controlsRef.current?.target.z ?? 0,
    };
  }, []);

  const getCurrentAngle = useCallback(() => {
    return computeCurrentAngle();
  }, [computeCurrentAngle]);

  const getCurrentTilt = useCallback(() => {
    return computeCurrentTilt();
  }, [computeCurrentTilt]);

  useEffect(() => {
    cameraApi = {
      reset: resetToInitial,
      moveTo,
      setFlatView,
      setTarget,
      rotateTo,
      rotateBy,
      tiltTo,
      tiltBy,
      getCurrentPosition,
      getCurrentTarget,
      getCurrentAngle,
      getCurrentTilt,
    };
    return () => {
      cameraApi = null;
    };
  }, [resetToInitial, moveTo, setFlatView, setTarget, rotateTo, rotateBy, tiltTo, tiltBy, getCurrentPosition, getCurrentTarget, getCurrentAngle, getCurrentTilt]);

  // Custom wheel handler for wheel === 'pan'. We disable MapControls' built-in
  // zoom (otherwise it competes with our handler) and handle both axes here:
  // ctrl/⌘+wheel = zoom (matches trackpad pinch), plain wheel = pan along the
  // camera-relative ground plane.
  useEffect(() => {
    if (controlsConfig.wheel !== 'pan') return;
    const canvas = gl.domElement;
    const right = new THREE.Vector3();
    const forward = new THREE.Vector3();
    const offset = new THREE.Vector3();
    const direction = new THREE.Vector3();
    const panSpeed = controlsConfig.panSpeed ?? 1;
    const zoomSpeed = controlsConfig.zoomSpeed ?? 1;

    const onWheel = (e: WheelEvent) => {
      const controls = controlsRef.current;
      if (!controls) return;
      e.preventDefault();
      const target = controls.target as THREE.Vector3;

      if (e.ctrlKey || e.metaKey) {
        direction.subVectors(camera.position, target);
        const distance = direction.length();
        const scale = Math.exp(e.deltaY * 0.01 * zoomSpeed);
        const minD = controls.minDistance ?? 0;
        const maxD = controls.maxDistance ?? Infinity;
        const newDistance = Math.min(Math.max(distance * scale, minD), maxD);
        direction.normalize().multiplyScalar(newDistance);
        camera.position.copy(target).add(direction);
        controls.update();
        return;
      }

      const distance = camera.position.distanceTo(target);
      const factor = distance * 0.0015 * panSpeed;

      camera.getWorldDirection(forward);
      forward.y = 0;
      if (forward.lengthSq() < 1e-6) forward.set(0, 0, -1);
      forward.normalize();
      right.crossVectors(forward, camera.up).normalize();

      offset.set(0, 0, 0);
      offset.addScaledVector(right, e.deltaX * factor);
      offset.addScaledVector(forward, -e.deltaY * factor);

      camera.position.add(offset);
      target.add(offset);
      controls.update();
    };

    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', onWheel);
  }, [camera, gl, controlsConfig.wheel, controlsConfig.panSpeed, controlsConfig.zoomSpeed]);

  const mouseButtons = useMemo(() => ({
    LEFT: mouseAction(controlsConfig.leftDrag),
    MIDDLE: mouseAction(controlsConfig.middleDrag),
    RIGHT: mouseAction(controlsConfig.rightDrag),
  }), [controlsConfig.leftDrag, controlsConfig.middleDrag, controlsConfig.rightDrag]);

  const touches = useMemo(() => ({
    ONE: touchOneAction(controlsConfig.oneFingerTouch),
    TWO: touchTwoAction(controlsConfig.twoFingerTouch),
  }), [controlsConfig.oneFingerTouch, controlsConfig.twoFingerTouch]);

  // Stable seed position for the PerspectiveCamera. drei applies the `position`
  // prop whenever its reference changes, so a fresh `[0, h, 0.001]` array built
  // inline on every render re-applied the top-down OVERVIEW on every re-render —
  // including hover/highlight re-renders while the camera was focused on a
  // directory and the spring was at rest. With nothing driving the camera back,
  // that yanked it to the city center ("zoom out all the way on hover"). Memoize
  // on the only inputs the height actually depends on — the viewport aspect and
  // the city footprint — so the seed still updates when the canvas measures or
  // the city resizes (the init-race fix this prop exists for), but stays
  // referentially stable across unrelated re-renders so drei stops re-applying it.
  //
  // Seed the SAFE-AREA-INDEPENDENT overview pose, NOT computeFlatPose(safeArea).
  // drei re-applies this `position` prop whenever the memo's value changes, so
  // keying it on the insets made every safeArea set/clear snap camera.position
  // (the height) at commit — before the per-frame owner could ease it. The pan
  // (controls target) isn't seeded, so it eased while the zoom jumped; on Clear,
  // where the visible motion IS the zoom, the transition looked like it didn't
  // animate.
  //
  // The seed only needs to give MapControls a sane connect-radius at mount; the
  // inset framing is owned downstream (the one-shot init snaps to it via
  // getInitial2DPosition, then the per-frame owner eases to it), and both read
  // the live safeArea. Because the value is ALWAYS the overview height, drei can
  // never re-apply an inset height — so the height never snaps, on toggle OR on
  // resize. The owner owns both axes of the transition; height eases like the pan.
  const seedRef = useRef<[number, number, number] | null>(null);
  const seedCameraPosition = useMemo<[number, number, number]>(() => {
    // Once the first framing has been applied the seed has done its work, and is held as it is.
    // A new value here is a commit-time write of the FLAT pose to camera.position, whatever the
    // view: a host that scales the canvas (a CSS transform that changes its measured size by a
    // fraction of a pixel on every frame) had its grown camera thrown to the overview height on
    // each of those frames, with the owner easing it back and never arriving. After the first
    // framing the per-frame owner alone answers a resize, in both views.
    if (hasAppliedInitial.current && seedRef.current) return seedRef.current;
    const p = computeFlatPose();
    seedRef.current = [p.camX, p.camY, p.camZ];
    return seedRef.current;
    // Key ONLY on the viewport, NOT the footprint or focus frame. drei re-applies
    // this `position` prop at commit whenever the memo's value changes, so any
    // dependency that moves during a transition snaps camera.position before the
    // per-frame owner can ease it — the exact "zoom in immediately" bug. The
    // safe-area/focus overrides already taught us this (they were removed for the
    // same reason); the multi-city host feeds the *focused* footprint through
    // cityWidth/cityDepth/cityCenter, so keying on them made every focus change a
    // commit-time snap to the focused pose. The seed only exists to give MapControls
    // a sane connect-radius at mount and to re-frame once the canvas measures, both
    // of which depend on the viewport alone. Real footprint changes are re-framed
    // downstream: single-city hosts re-fire the one-shot (resnapOnFootprintChange),
    // and multi-city hosts ease through the flat owner. computeFlatPose() reads the
    // live cityWidth/cityDepth/cityCenter, so the mount/measure-time seed still uses
    // the current footprint without tracking it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewportSize.width, viewportSize.height]);

  // Keep a persistent ceiling ref so maxDistance never shrinks on a focus
  // change. MapControls clamps the camera distance every render when the prop
  // changes, and the focused footprint demands a lower height than the overview
  // — so a shrinking effectiveMaxDistance snaps the camera before the per-frame
  // owner can ease it.
  if (maxDistanceCeilingRef.current === 0) {
    maxDistanceCeilingRef.current = citySize * 3;
  }
  const curMaxDistance =
    controlsConfig.maxDistance ?? maxDistanceCeilingRef.current;
  if (curMaxDistance > maxDistanceCeilingRef.current) {
    maxDistanceCeilingRef.current = curMaxDistance;
  }

  const pose3D = compute3DPose(safeArea);
  const capNeeded = Math.max(
    computeFlatPose(safeArea).camY * 1.25,
    Math.hypot(pose3D.camX - pose3D.lookX, pose3D.camY - pose3D.lookY, pose3D.camZ - pose3D.lookZ) *
      1.25,
    calculateFlatCameraHeight(getViewportAspect()) * 3,
  );
  if (capNeeded > maxDistanceCeilingRef.current) {
    maxDistanceCeilingRef.current = capNeeded;
  }
  const effectiveMaxDistance = maxDistanceCeilingRef.current;

  return (
    <>
      <PerspectiveCamera
        makeDefault
        fov={50}
        near={1}
        // Seed the camera at the top-down overview height from the start.
        // Without an explicit position the camera mounts at R3F's default
        // (~distance 5), and MapControls — which connects asynchronously and
        // clamps to `minDistance` (10) — seeds its orbit radius from that
        // default. When MapControls finishes connecting AFTER the frame-1
        // init, it re-applies that radius-10 state and pins the camera at
        // y≈10 ("zoomed in at the origin"), overriding the init's correct
        // height. Starting at the overview height makes MapControls connect to
        // the right radius regardless of ordering, killing that race.
        //
        // Use the real viewport aspect, not a hardcoded 1. drei re-applies this
        // `position` prop on every re-render, so a hardcoded-aspect seed would
        // clobber the one-shot/resize framing back to the aspect=1 height on the
        // next render — the "fits height instead of width in portrait" bug. Tied
        // to `getViewportAspect()` (which depends on the measured `viewportSize`),
        // the seed re-applies at the correct height once the canvas is measured.
        position={seedCameraPosition}
        // far must comfortably exceed the camera's maxDistance, otherwise
        // the city clips out of view when consumers raise maxDistance.
        far={Math.max(citySize * 10, effectiveMaxDistance * 1.5)}
      />
      <MapControls
        ref={controlsRef}
        enableDamping
        dampingFactor={0.05}
        minDistance={controlsConfig.minDistance ?? 10}
        maxDistance={effectiveMaxDistance}
        maxPolarAngle={Math.PI / 2.1}
        mouseButtons={mouseButtons}
        touches={touches}
        enableZoom={controlsConfig.wheel !== 'pan'}
        panSpeed={controlsConfig.panSpeed ?? 1}
        rotateSpeed={controlsConfig.rotateSpeed ?? 1}
        zoomSpeed={controlsConfig.zoomSpeed ?? 1}
        // User grabbed the camera — the per-frame owner (flat or grown-3D) stands
        // down so they can move freely; a reframe trigger (safeArea / viewport /
        // footprint) re-engages it.
        onStart={() => {
          userInteractingRef.current = true;
          // Cancel any in-flight spring move so it can't fight the drag / re-assert
          // its goal when the grab ends (the stuck-isAnimatingRef snap-back).
          isAnimatingRef.current = false;
          // Mid-gesture: the grown-3D hold owner stands down so MapControls moves
          // freely; onChange below captures the evolving pose.
          draggingRef.current = true;
        }}
        onEnd={() => {
          draggingRef.current = false;
        }}
        onChange={() => {
          // Capture the live grown-3D pose so the hold owner can re-assert it every
          // frame (defeating the re-applied seed). ONLY while the user is actively
          // dragging — otherwise the hold owner's own update() (which fires this
          // change event) feeds its slightly-nudged pose back into held, and held
          // creeps back to the framed azimuth every frame (the "rotate, then drifts
          // back" bug). Orbit/tilt write held directly, so they don't need this.
          if (!isFlatRef.current && draggingRef.current && controlsRef.current) {
            held3DPoseRef.current = {
              camX: camera.position.x,
              camY: camera.position.y,
              camZ: camera.position.z,
              lookX: controlsRef.current.target.x,
              lookY: controlsRef.current.target.y,
              lookZ: controlsRef.current.target.z,
            };
          }
        }}
      />
    </>
  );
}, (prevProps, nextProps) => {
  // Custom comparison: re-render when isFlat, citySize, cityWidth/cityDepth,
  // maxBuildingHeight, cameraControls, or focusTarget change. focusTarget is
  // included so the useEffect that animates the camera on focus changes actually
  // fires. cityWidth/cityDepth are included because the rect-fit framing depends
  // on them and they can change while citySize (their max) stays equal.
  return (
    prevProps.isFlat === nextProps.isFlat &&
    prevProps.citySize === nextProps.citySize &&
    prevProps.cityWidth === nextProps.cityWidth &&
    prevProps.cityDepth === nextProps.cityDepth &&
    prevProps.cityCenter?.x === nextProps.cityCenter?.x &&
    prevProps.cityCenter?.z === nextProps.cityCenter?.z &&
    prevProps.maxBuildingHeight === nextProps.maxBuildingHeight &&
    prevProps.cameraControls === nextProps.cameraControls &&
    prevProps.focusTarget === nextProps.focusTarget &&
    // By value, so a fresh `{…}` literal each render doesn't re-render, but an
    // actual inset change does — which re-engages the flat owner via the effect.
    prevProps.safeArea?.top === nextProps.safeArea?.top &&
    prevProps.safeArea?.bottom === nextProps.safeArea?.bottom &&
    prevProps.safeArea?.left === nextProps.safeArea?.left &&
    prevProps.safeArea?.right === nextProps.safeArea?.right
  );
});

// Info panel overlay
interface InfoPanelProps {
  building: CityBuilding | null;
}

function InfoPanel({ building }: InfoPanelProps) {
  const { theme } = useTheme();
  if (!building) return null;

  const fileName = building.path.split('/').pop();
  const dirPath = building.path.split('/').slice(0, -1).join('/');

  return (
    <div
      style={{
        position: 'absolute',
        bottom: 16,
        left: 60,
        background: `color-mix(in oklab, ${theme.colors.background} 90%, transparent)`,
        border: `1px solid ${theme.colors.border}`,
        borderRadius: theme.radii[4],
        padding: '12px 16px',
        color: theme.colors.text,
        fontSize: theme.fontSizes[1],
        fontFamily: theme.fonts.monospace,
        maxWidth: 400,
        pointerEvents: 'none',
      }}
    >
      <div style={{ fontWeight: theme.fontWeights.semibold, marginBottom: 4 }}>{fileName}</div>
      <div style={{ color: theme.colors.textMuted, fontSize: theme.fontSizes[0] }}>{dirPath}</div>
      <div
        style={{
          color: theme.colors.textTertiary,
          fontSize: 11,
          marginTop: 4,
          display: 'flex',
          gap: theme.space[3],
        }}
      >
        {building.lineCount !== undefined && (
          <span>{building.lineCount.toLocaleString()} lines</span>
        )}
        {building.size !== undefined && <span>{(building.size / 1024).toFixed(1)} KB</span>}
      </div>
    </div>
  );
}

// Control buttons overlay
interface ControlsOverlayProps {
  isFlat: boolean;
  onToggle: () => void;
  onResetCamera: () => void;
  onLookDown: () => void;
}

function ControlsOverlay({ isFlat, onToggle, onResetCamera, onLookDown }: ControlsOverlayProps) {
  const { theme } = useTheme();
  const buttonStyle = {
    background: `color-mix(in oklab, ${theme.colors.background} 90%, transparent)`,
    border: `1px solid ${theme.colors.border}`,
    borderRadius: theme.radii[4],
    padding: '10px',
    color: theme.colors.text,
    fontSize: theme.fontSizes[1],
    cursor: 'pointer',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: 40,
    height: 40,
    fontWeight: theme.fontWeights.medium,
  };

  return (
    <>
      {/* 2D/3D Toggle - Bottom Right (moved from top-left to leave room
         for story-level overlays like the focus-directory readout). */}
      <button
        onClick={onToggle}
        style={{
          ...buttonStyle,
          position: 'absolute',
          bottom: 8,
          right: 8,
        }}
      >
        {isFlat ? '3D' : '2D'}
      </button>

      {/* Look Down - Bottom Left */}
      <button
        onClick={onLookDown}
        style={{
          ...buttonStyle,
          position: 'absolute',
          bottom: 8,
          left: 8,
        }}
        title="Look down"
      >
        ⬇
      </button>

      {/* Reset Camera - Bottom Left (right of Look Down) */}
      <button
        onClick={onResetCamera}
        style={{
          ...buttonStyle,
          position: 'absolute',
          bottom: 8,
          left: 56,
        }}
        title="Reset View"
      >
        ↻
      </button>
    </>
  );
}

// Distance (world units) the panel lifts upward when dismissed. Reads as
// "toward the camera" because the camera looks down in flat mode.


// Main scene component
interface CitySceneProps {
  cityData: CityData;
  /** Inset rect the flat overview frames itself into. See {@link SafeArea}. */
  safeArea?: SafeArea;
  onBuildingHover?: (building: CityBuilding | null) => void;
  onBuildingClick?: (building: CityBuilding, event: MouseEvent) => void;
  onHighlightClick?: (path: string, layer: HighlightLayer, event: MouseEvent) => void;
  onHighlightHover?: (path: string | null, layer: HighlightLayer | null) => void;
  hoveredBuilding: CityBuilding | null;
  selectedBuilding: CityBuilding | null;
  selectedDistrict: CityDistrict | null;
  selectionStyle?: SelectionStyle;
  growProgress: number;
  animationConfig: AnimationConfig;
  highlightLayers: HighlightLayer[];
  /** User-supplied highlight layers (no file-color layers) for visibility logic. */
  visibilityLayers: HighlightLayer[];
  isolationMode: IsolationMode;
  isolationOpacity?: number;
  heightScaling: HeightScaling;
  linearScale: number;
  flatPatterns: FlatPattern[];
  focusDirectory: string | null;
  focusColor?: string | null;
  adaptCameraToBuildings?: boolean;
  elevatedScopePanels?: ElevatedScopePanel[];
  dismissingPanelIds?: ReadonlySet<string>;
  onPanelDismissed?: (id: string) => void;
  cameraControls?: CameraControlsConfig;
  defaultBuildingColor?: string;
  directoryOutlineLift?: number;
  directoryOutlineLiftDuration?: number;
  directoryOutlineLiftTo?: DirectoryOutlineLiftTargets;
  /**
   * Let the buildings hide the parts of an outline that are behind them, as they would a real
   * line. Default false: outlines are drawn over the buildings and show from any angle.
   */
  directoryOutlineOccluded?: boolean;
  districtAppearingProgress?: Record<string, number>;
  modifiedFiles?: Record<string, { lineDelta: number }>;
  transitionProgress?: number;
}

function CityScene({
  cityData,
  safeArea,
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
  isolationOpacity,
  heightScaling,
  linearScale,
  flatPatterns,
  focusDirectory,
  focusColor,
  adaptCameraToBuildings = false,
  elevatedScopePanels,
  dismissingPanelIds,
  onPanelDismissed,
  cameraControls,
  defaultBuildingColor,
  directoryOutlineLift,
  directoryOutlineLiftDuration,
  directoryOutlineLiftTo,
  directoryOutlineOccluded,
  onCameraReady,
  districtAppearingProgress,
  modifiedFiles,
  transitionProgress = 0,
}: CitySceneProps & { onCameraReady?: () => void }) {
  // CityScene composes the 3D scene: camera + lights + city content.
  // Camera focus animation and city-dimension math live here so they
  // can feed <AnimatedCamera> before passing the rest to <CityContent>.
  // On-demand safety net. Most in-scene visuals are driven imperatively inside
  // useFrame (instanced-mesh hover/selection scale, colors) rather than through
  // React three props, so R3F's built-in "render on prop change" won't schedule
  // a frame for them. Requesting one render per CityScene commit means any state
  // change that reaches this subtree — hover, selection, grow toggle, data /
  // safeArea props — paints exactly one frame, then goes quiet again. It costs a
  // single frame per React commit (bounded, event-driven), NOT a continuous loop.
  const invalidate = useThree((s) => s.invalidate);
  useEffect(() => {
    invalidate();
  });

  const centerOffset = useMemo(
    () => ({
      x: (cityData.bounds.minX + cityData.bounds.maxX) / 2,
      z: (cityData.bounds.minZ + cityData.bounds.maxZ) / 2,
    }),
    [cityData.bounds],
  );

  const cityWidth = cityData.bounds.maxX - cityData.bounds.minX;
  const cityDepth = cityData.bounds.maxZ - cityData.bounds.minZ;
  const citySize = Math.max(cityWidth, cityDepth);

  // Calculate max building height for camera positioning (when adaptCameraToBuildings is true)
  const maxBuildingHeight = useMemo(() => {
    if (!adaptCameraToBuildings) return 0;
    return Math.max(...cityData.buildings.map(b => b.dimensions[1]), 0);
  }, [adaptCameraToBuildings, cityData.buildings]);


  // Helper to check if a path is inside a directory
  const isPathInDirectory = useCallback((path: string, directory: string) => {
    if (!directory) return true;
    return path === directory || path.startsWith(directory + '/');
  }, []);

  // Camera focus state — manages camera zooming when focusDirectory changes.
  // CityContent handles building collapse/expand timing internally.
  const [cameraFocusDirectory, setCameraFocusDirectory] = useState<string | null>(null);
  const prevFocusRef = useRef<string | null>(null);
  const focusTimersRef = useRef<NodeJS.Timeout[]>([]);

  useEffect(() => {
    focusTimersRef.current.forEach(clearTimeout);
    focusTimersRef.current = [];
    const prev = prevFocusRef.current;
    prevFocusRef.current = focusDirectory;
    if (focusDirectory === prev) return;

    if (prev === null && focusDirectory !== null) {
      const t = setTimeout(() => setCameraFocusDirectory(focusDirectory), 600);
      focusTimersRef.current.push(t);
      return;
    }
    if (prev !== null && focusDirectory === null) {
      setCameraFocusDirectory(null);
      return;
    }
    if (prev !== null && focusDirectory !== null) {
      const isDescendant = focusDirectory.startsWith(prev + '/');
      const isAncestor = prev.startsWith(focusDirectory + '/');
      const parentOf = (p: string) => { const i = p.lastIndexOf('/'); return i >= 0 ? p.slice(0, i) : ''; };
      const isSibling = parentOf(prev) === parentOf(focusDirectory);
      if (isDescendant || isAncestor || isSibling) {
        setCameraFocusDirectory(focusDirectory);
      } else {
        setCameraFocusDirectory(null);
        const t = setTimeout(() => setCameraFocusDirectory(focusDirectory), 1100);
        focusTimersRef.current.push(t);
      }
    }
  }, [focusDirectory]);

  useEffect(() => {
    return () => { focusTimersRef.current.forEach(clearTimeout); };
  }, []);

  // Calculate focus target from cameraFocusDirectory (for camera)
  const focusTarget = useMemo((): FocusTarget | null => {
    // Use camera focus directory for camera movement
    if (cameraFocusDirectory) {
      const focusedBuildings = cityData.buildings.filter(building =>
        isPathInDirectory(building.path, cameraFocusDirectory),
      );

      if (focusedBuildings.length === 0) return null;

      let minX = Infinity,
        maxX = -Infinity;
      let minZ = Infinity,
        maxZ = -Infinity;

      for (const building of focusedBuildings) {
        const x = building.position.x - centerOffset.x;
        const z = building.position.z - centerOffset.z;
        const [width, , depth] = building.dimensions;

        minX = Math.min(minX, x - width / 2);
        maxX = Math.max(maxX, x + width / 2);
        minZ = Math.min(minZ, z - depth / 2);
        maxZ = Math.max(maxZ, z + depth / 2);
      }

      const centerX = (minX + maxX) / 2;
      const centerZ = (minZ + maxZ) / 2;
      const width = maxX - minX;
      const depth = maxZ - minZ;
      const size = Math.max(width, depth);

      return { x: centerX, z: centerZ, size, width, depth };
    }

    // No auto-focus on highlights - camera only moves with explicit focusDirectory
    return null;
  }, [
    cameraFocusDirectory,
    cityData.buildings,
    centerOffset,
    isPathInDirectory,
  ]);




  // Use original building colors (line delta indicators are shown separately via ModifiedIndicator)

  return (
    <>
      <AnimatedCamera
        citySize={citySize}
        cityWidth={cityWidth}
        cityDepth={cityDepth}
        safeArea={safeArea}
        isFlat={growProgress === 0}
        cityReady={cityData.buildings.length > 0}
        focusTarget={focusTarget}
        maxBuildingHeight={maxBuildingHeight}
        cameraControls={cameraControls}
        onCameraReady={onCameraReady}
      />

      <CityLights citySize={citySize} />

      <CityContent
        cityData={cityData}
        onBuildingHover={onBuildingHover}
        onBuildingClick={onBuildingClick}
        onHighlightClick={onHighlightClick}
        onHighlightHover={onHighlightHover}
        hoveredBuilding={hoveredBuilding}
        selectedBuilding={selectedBuilding}
        selectedDistrict={selectedDistrict}
        selectionStyle={selectionStyle}
        growProgress={growProgress}
        animationConfig={animationConfig}
        highlightLayers={highlightLayers}
        visibilityLayers={visibilityLayers}
        isolationMode={isolationMode}
        isolationOpacity={isolationOpacity}
        heightScaling={heightScaling}
        linearScale={linearScale}
        flatPatterns={flatPatterns}
        focusDirectory={focusDirectory}
        focusColor={focusColor}
        elevatedScopePanels={elevatedScopePanels}
        dismissingPanelIds={dismissingPanelIds}
        onPanelDismissed={onPanelDismissed}
        defaultBuildingColor={defaultBuildingColor}
        directoryOutlineLift={directoryOutlineLift}
        directoryOutlineLiftDuration={directoryOutlineLiftDuration}
        directoryOutlineLiftTo={directoryOutlineLiftTo}
        directoryOutlineOccluded={directoryOutlineOccluded}
        districtAppearingProgress={districtAppearingProgress}
        modifiedFiles={modifiedFiles}
        transitionProgress={transitionProgress}
      />
    </>
  );
}

// ============================================================================
// Multi-City Scene
// ============================================================================

// `resolveSourceOffsets` and `computeGlobalBounds` live in
// `../../utils/citySourceLayout` — shared with the 2D renderer so both
// place CitySources in the same X/Z arrangement.

/**
 * Repo label for a city source — owner avatar + repo name, sitting on the
 * floor in the empty grid space just behind the city's footprint, at the
 * city's center column. Rendered as a screen-space HTML overlay via drei so
 * the avatar image stays crisp.
 */
export function CitySourceLabel({
  source,
  onClick,
  focused = false,
  positionOffset,
  cameraReady,
}: {
  source: CitySource;
  onClick?: (source: CitySource) => void;
  focused?: boolean;
  /**
   * World-space offset for the label anchor. Defaults to `source.positionOffset`.
   * Grid-layout hosts pass the library-resolved offset here (their sources carry
   * `gridCell`, not world offsets).
   */
  positionOffset?: { x: number; z: number };
  /**
   * When true, the screen-space overlay re-mounts against the settled camera so
   * its projection is correct on first paint (see MultiCitySceneProps.cameraReady).
   */
  cameraReady?: boolean;
}) {
  const [badgeFailed, setBadgeFailed] = useState(false);
  const [avatarFailed, setAvatarFailed] = useState(false);
  if (!source.label) return null;
  // Fade the badge in with the final transition stage (default fully visible
  // for static scenes that don't drive a transition). While hidden, the chip
  // must not intercept clicks.
  const labelProgress = Math.max(0, Math.min(1, source.labelProgress ?? 1));
  const { cityData } = source;
  const { bounds } = cityData;
  const resolvedOffset = positionOffset ?? source.positionOffset;
  // The chip's bottom (near) edge anchors just behind the city's back edge and
  // the chip extends away from the city (world -Z, the side opposite the default
  // camera), so the whole chip lands in the empty grid space behind the
  // footprint instead of overlaying its buildings.
  const anchor = computeCityLabelAnchor({ positionOffset: resolvedOffset, bounds });
  const position: [number, number, number] = [
    anchor.position.x,
    anchor.position.y,
    anchor.position.z,
  ];
  const owner =
    source.ownerAvatarUrl
      ?.replace(/\?.*$/, '')
      .split('/')
      .filter(Boolean)
      .pop()
      ?.replace(/\.(png|jpg|jpeg|webp)$/i, '') ?? null;
  return (
    <Html
      // Re-mount when the camera settles: the initial projection in demand
      // mode can otherwise freeze against the pre-measurement camera pose.
      key={cameraReady ? 'ready' : 'booting'}
      position={position}
      zIndexRange={[1, 0]}
      // No `center`: the chip is anchored at its bottom edge via the transform
      // (translateX centers it on the cell column, translateY(-100%) puts its
      // bottom edge on the anchor point so it rises away from the city).
      style={{ transform: 'translate3d(-50%, -100%, 0)', pointerEvents: 'none' }}
    >
      <div
        onClick={(e) => {
          e.stopPropagation();
          onClick?.(source);
        }}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          padding: '4px 8px',
          boxSizing: 'border-box',
          maxWidth: 400,
          borderRadius: 6,
          opacity: labelProgress,
          transition:
            'opacity 120ms linear, border-color 700ms ease-out, box-shadow 700ms ease-out',
          background: 'rgba(10, 14, 22, 0.72)',
          backdropFilter: 'blur(2px)',
          border: focused ? '1px solid rgba(251, 191, 36, 0.55)' : '1px solid rgba(255,255,255,0.14)',
          fontFamily: '-apple-system, "SF Pro", "Segoe UI", Roboto, sans-serif',
          fontSize: 13,
          fontWeight: 600,
          color: '#fff',
          letterSpacing: 0.2,
          whiteSpace: 'nowrap',
          boxShadow: focused ? '0 0 0 2px rgba(251,191,36,0.25), 0 2px 8px rgba(0,0,0,0.35)' : '0 2px 8px rgba(0,0,0,0.35)',
          pointerEvents: labelProgress > 0 ? 'auto' : 'none',
          cursor: onClick ? 'pointer' : 'default',
        }}
      >
        {source.badgeLogoUrl && !badgeFailed ? (
          <img
            src={source.badgeLogoUrl}
            onError={() => setBadgeFailed(true)}
            alt=""
            width={20}
            height={20}
            style={{
              borderRadius: 6,
              display: 'block',
              flexShrink: 0,
              background: '#0f172a',
              objectFit: 'cover',
              padding: 2,
            }}
          />
        ) : source.ownerAvatarUrl && !avatarFailed ? (
          <img
            src={source.ownerAvatarUrl}
            onError={() => setAvatarFailed(true)}
            alt=""
            width={20}
            height={20}
            style={{ borderRadius: 6, display: 'block', flexShrink: 0 }}
          />
        ) : (
          <span
            style={{
              width: 20,
              height: 20,
              borderRadius: 6,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              background: '#3b82f6',
              color: '#fff',
              fontSize: 11,
              fontWeight: 700,
              flexShrink: 0,
            }}
          >
            {(owner ?? '?').charAt(0).toUpperCase()}
          </span>
        )}
        <span
          style={{
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
            minWidth: 0,
            flexShrink: 1,
          }}
        >
          {source.label}
        </span>
      </div>
    </Html>
  );
}

interface MultiCitySceneProps {
  sources: CitySource[];
  safeArea?: SafeArea;
  growProgress: number;
  animationConfig: AnimationConfig;
  heightScaling: HeightScaling;
  linearScale: number;
  flatPatterns: FlatPattern[];
  onBuildingHover?: (building: CityBuilding | null) => void;
  onBuildingClick?: (building: CityBuilding, event: MouseEvent) => void;
  onHighlightClick?: (path: string, layer: HighlightLayer, event: MouseEvent) => void;
  onHighlightHover?: (path: string | null, layer: HighlightLayer | null) => void;
  hoveredBuilding: CityBuilding | null;
  selectedBuilding: CityBuilding | null;
  selectedDistrict: CityDistrict | null;
  selectionStyle?: SelectionStyle;
  cameraControls?: CameraControlsConfig;
  adaptCameraToBuildings?: boolean;
  onCameraFrame?: OnCameraFrame;
  onCameraReady?: () => void;
  /** Gap (world units) between cells when sources use `gridCell`. Defaults to a
   *  sensible fraction of the largest footprint. */
  gridGap?: number;
  /** Sources to focus: the camera frames their combined bounds and every other
   *  source is dimmed to `dimOpacity`. Omitted/empty = overview, no dim. */
  focusedSources?: CitySource[];
  /** Default alpha for sources outside `focusedSources` (0–1). Default 0.2. */
  dimOpacity?: number;
  /** See {@link FileCity3DProps.sourceMoveDuration}. */
  sourceMoveDuration?: number;
  /** Fired when the user clicks a repo's label (or the focused one again to
   *  reset). The host feeds it back via `focusedSources` — single source of
   *  truth for focus. */
  onSourceFocusChange?: (source: CitySource | null) => void;
  /**
   * True once the camera has settled into its initial framing. With
   * `frameloop="demand"` the screen-space `Html` label overlays only re-project
   * while frames render, so they'd otherwise freeze at their mount-time
   * projection (pre-measurement camera). When this flips, each label re-mounts
   * and projects against the settled camera.
   */
  cameraReady?: boolean;
}

function MultiCityScene({
  sources,
  safeArea,
  growProgress,
  animationConfig,
  heightScaling,
  linearScale,
  flatPatterns,
  onBuildingHover,
  onBuildingClick,
  onHighlightClick,
  onHighlightHover,
  hoveredBuilding,
  selectedBuilding,
  selectedDistrict,
  selectionStyle,
  cameraControls,
  adaptCameraToBuildings = false,
  onCameraFrame,
  onCameraReady,
  gridGap,
  focusedSources,
  dimOpacity = 0.2,
  sourceMoveDuration,
  onSourceFocusChange,
  cameraReady,
}: MultiCitySceneProps) {
  const invalidate = useThree((s) => s.invalidate);
  useEffect(() => { invalidate(); });

  // Resolve each source's effective world-space offset (grid sources get a
  // centered cell; others keep their `positionOffset`). Re-computed only when
  // the source identity or grid shape changes — the *focus* subset doesn't
  // move cities, only the camera target and dim, so this stays stable across a
  // focus change.
  const offsets = useMemo(
    () => resolveSourceOffsets(sources, gridGap),
    // Identity of sources + their grid cells. A new `sources` array reference
    // (common during transitions) is fine as long as cells don't change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sources, gridGap, sources.map(s => s.gridCell).join('|')],
  );

  // Focused subset — a source is "focused" if it's the same object reference as
  // one in `focusedSources`. Compared by reference (not offset) because the
  // host identifies the focused repos by the same objects it passed in, and a
  // transition rebuilding the array would break offset-keyed comparisons.
  const focusedOffsets = useMemo(() => {
    const focused = focusedSources ?? [];
    if (focused.length === 0) return null;
    const out: { x: number; z: number }[] = [];
    for (let i = 0; i < sources.length; i++) {
      if (focused.includes(sources[i])) out.push(offsets[i]);
    }
    return out.length > 0 ? out : null;
  }, [sources, focusedSources, offsets]);
  const focusedOffsetSet = useMemo(() => {
    if (!focusedOffsets) return null;
    return new Set(focusedOffsets.map(o => `${o.x},${o.z}`));
  }, [focusedOffsets]);

  // Clicking a city's repo label frames the camera on that city's footprint and
  // highlights its chip. When `onSourceFocusChange` is wired, the click delegates
  // to the host (which feeds it back via `focusedSources`) — keeping a single
  // source of truth. The internal `focusedCell` only drives the legacy
  // self-contained behavior when no host callback is provided.
  const [focusedCell, setFocusedCell] = useState<{ x: number; z: number } | null>(null);
  const handleCityLabelClick = useCallback(
    (s: CitySource) => {
      const off = offsets[sources.indexOf(s)];
      if (onSourceFocusChange) {
        const sameCity =
          focusedOffsetSet !== null && off && focusedOffsetSet.has(`${off.x},${off.z}`);
        onSourceFocusChange(sameCity ? null : s);
        return;
      }
      if (!off) return;
      const b = s.cityData.bounds;
      const size = Math.max(b.maxX - b.minX, b.maxZ - b.minZ);
      const sameCity =
        focusedCell !== null && focusedCell.x === off.x && focusedCell.z === off.z;
      if (sameCity) {
        setFocusedCell(null);
        resetCamera();
      } else {
        setFocusedCell(off);
        moveCameraTo(off.x, off.z, size);
      }
    },
    [sources, offsets, onSourceFocusChange, focusedOffsetSet, focusedCell],
  );

  // Camera framing: frame the focused subset when set, otherwise the whole
  // arrangement. `AnimatedCamera` already eases `cityCenter`/`citySize`
  // changes, so this animates from the overview to the focused bounds without a
  // second imperative writer. (The legacy label-click `moveCameraTo` path is a
  // fallback when no host focus prop is supplied.)
  const global = useMemo(
    () => computeGlobalBounds(sources, offsets),
    [sources, offsets],
  );
  const focusBounds = useMemo(() => {
    if (!focusedOffsets) return null;
    const focusedSourcesList = sources
      .map((s, i) => ({ s, off: offsets[i] }))
      .filter(({ off }) => focusedOffsetSet?.has(`${off.x},${off.z}`))
      .map(({ s }) => s);
    if (focusedSourcesList.length === 0) return null;
    const focusOffsets = sources
      .map((s, i) => ({ s, off: offsets[i] }))
      .filter(({ off }) => focusedOffsetSet?.has(`${off.x},${off.z}`))
      .map(({ off }) => off);
    return computeGlobalBounds(focusedSourcesList, focusOffsets);
  }, [sources, offsets, focusedOffsets, focusedOffsetSet]);

  // Resolve effective cityDim per source: explicit `cityDim` wins; else
  // `dimOpacity` when outside the focused set; else 1.
  const cityDims = useMemo<number[]>(() => {
    return sources.map((s) => {
      if (typeof s.cityDim === 'number') return s.cityDim;
      if (!focusedOffsetSet) return 1;
      const off = offsets[sources.indexOf(s)];
      return focusedOffsetSet.has(`${off.x},${off.z}`) ? 1 : dimOpacity;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sources, offsets, focusedOffsetSet, dimOpacity]);

  const maxBuildingHeight = useMemo(() => {
    if (!adaptCameraToBuildings) return 0;
    let maxH = 0;
    for (const s of sources) {
      for (const b of s.cityData.buildings) {
        maxH = Math.max(maxH, b.dimensions[1]);
      }
    }
    return maxH;
  }, [adaptCameraToBuildings, sources]);

  // Camera framing targets the focused subset when present. Both rects are padded
  // on the back edge so the label chip stays in frame at any zoom (the chip hangs
  // `gap + chipWorldHeight` behind the footprint, so a footprint-only frame cuts
  // it off when zoomed in).
  const globalFrame = padBoundsForLabel(global);
  const focusFrame = focusBounds ? padBoundsForLabel(focusBounds) : null;
  const frameCenter = focusFrame ? { x: focusFrame.centerX, z: focusFrame.centerZ } : { x: globalFrame.centerX, z: globalFrame.centerZ };
  const frameWidth = focusFrame ? focusFrame.width : globalFrame.width;
  const frameDepth = focusFrame ? focusFrame.depth : globalFrame.depth;
  const frameSize = focusFrame ? focusFrame.size : globalFrame.size;

  return (
    <>
      <AnimatedCamera
        citySize={frameSize}
        cityWidth={frameWidth}
        cityDepth={frameDepth}
        cityCenter={frameCenter}
        safeArea={safeArea}
        isFlat={growProgress === 0}
        cityReady={sources.some(s => s.cityData.buildings.length > 0)}
        focusTarget={null}
        maxBuildingHeight={maxBuildingHeight}
        cameraControls={cameraControls}
        onCameraReady={onCameraReady}
        resnapOnFootprintChange={false}
      />

      <CityLights citySize={global.size} />

      {onCameraFrame && <CameraFrameBridge onCameraFrame={onCameraFrame} />}

      {sources.map((s, i) => {
        const off = offsets[i];
        const dim = cityDims[i];
        const isFocused = focusedOffsetSet?.has(`${off.x},${off.z}`) ?? false;
        // A source outside the focused set is dimmed — hide its label badge
        // entirely rather than leave a floating chip over a dimmed city.
        const dimmed = focusedOffsetSet !== null && !isFocused;
        return (
          <React.Fragment key={s.id ?? s.label ?? i}>
            <CityContent
              cityData={s.cityData}
              onBuildingHover={onBuildingHover}
              onBuildingClick={onBuildingClick}
              onHighlightClick={onHighlightClick}
              onHighlightHover={onHighlightHover}
              hoveredBuilding={hoveredBuilding}
              selectedBuilding={selectedBuilding}
              selectedDistrict={selectedDistrict}
              selectionStyle={selectionStyle}
              growProgress={growProgress}
              animationConfig={animationConfig}
              highlightLayers={s.highlightLayers ?? []}
              visibilityLayers={s.visibilityLayers ?? []}
              isolationMode={s.isolationMode ?? 'none'}
              isolationOpacity={s.isolationOpacity}
              offsetEaseMs={sourceMoveDuration}
              heightScaling={heightScaling}
              linearScale={linearScale}
              flatPatterns={flatPatterns}
              focusDirectory={s.focusDirectory ?? null}
              focusColor={s.focusColor ?? null}
              defaultBuildingColor={s.defaultBuildingColor}
              cityDim={dim}
              elevatedScopePanels={s.elevatedScopePanels}
              modifiedFiles={s.modifiedFiles}
              districtAppearingProgress={s.districtAppearingProgress}
              transitionProgress={s.transitionProgress}
              positionOffset={off}
            />
            {!s.isRemovalLayer && !dimmed && (
              <CitySourceLabel
                source={s}
                positionOffset={off}
                cameraReady={cameraReady}
                onClick={handleCityLabelClick}
                focused={
                  isFocused ||
                  (focusedOffsetSet === null &&
                    focusedCell !== null &&
                    focusedCell.x === off.x &&
                    focusedCell.z === off.z)
                }
              />
            )}
          </React.Fragment>
        );
      })}
    </>
  );
}

// ============================================================================
// Main Component Props and Export
// ============================================================================

export interface FileCity3DProps {
  /**
   * City data from file-city-builder. Mutually exclusive with `citySources`:
   * when `citySources` is provided, this prop is ignored.
   */
  cityData?: CityData;
  /**
   * Multi-city layout. When set, renders one `CityContent` per source at its
   * `positionOffset` (or its `gridCell` position when set — see {@link
   * CitySource.gridCell} and {@link FileCity3DProps.gridGap}), sharing a
   * single camera and lighting rig. Ignored when empty/undefined.
   */
  citySources?: CitySource[];
  /**
   * Gap (world units) between grid cells when sources use `gridCell`. Default:
   * a sensible fraction of the largest source footprint (~25% of the max
   * footprint, floored at 40). Passed straight to {@link MultiCityScene}.
   */
  gridGap?: number;
  /**
   * Sources to focus: the camera eases to frame their combined bounds and
   * every source not in this set is dimmed (see `dimOpacity`). Omitted/empty =
   * overview framing, no dim. The host feeds label-clicks back into this via
   * {@link onSourceFocusChange}. Compared by object reference, so pass the same
   * source objects you put in `citySources`.
   */
  focusedSources?: CitySource[];
  /**
   * Fired when the user clicks a repo's label (a {@link CitySourceLabel}). The
   * host decides what to focus and feeds it back through {@link focusedSources}
   * — single source of truth for focus. Receives `null` when the user clicks the
   * already-focused repo's label (intent: clear focus). Omit to keep the
   * legacy self-contained label-click framing behavior.
   */
  onSourceFocusChange?: (source: CitySource | null) => void;
  /**
   * Inset rect the flat overview frames itself into (fractions of the canvas).
   * The canvas stays full-size; the component frames as if its boundary were the
   * inner rect — so a host keeps the city out from under floating overlays
   * declaratively, and the framing holds across re-render / resize / hover with
   * no imperative camera push. See {@link SafeArea}.
   */
  safeArea?: SafeArea;
  /** Width of the container */
  width?: number | string;
  /** Height of the container */
  height?: number | string;
  /** Callback when a building is clicked */
  onBuildingClick?: (building: CityBuilding, event: MouseEvent) => void;
  /** Callback when the hovered building changes (fires with null on hover-out) */
  onBuildingHover?: (building: CityBuilding | null) => void;
  /** CSS class name */
  className?: string;
  /** Inline styles */
  style?: React.CSSProperties;
  /** Animation configuration */
  animation?: AnimationConfig;
  /** External control: set to true to grow buildings, false to flatten */
  isGrown?: boolean;
  /** Callback when grow state changes */
  onGrowChange?: (isGrown: boolean) => void;
  /** Show control buttons (default: false). Use isGrown prop and resetCamera() for programmatic control. */
  showControls?: boolean;
  /**
   * Render the built-in selection info panel (filename / dir / size)
   * for the selected building. Default `true`. Set `false` when the
   * host already surfaces the same info elsewhere (e.g. a side panel
   * or brief card) so the corner panel doesn't duplicate it.
   */
  showInfoPanel?: boolean;
  /** Highlight layers for focusing on specific files/directories */
  highlightLayers?: HighlightLayer[];
  /** How to handle non-highlighted buildings when highlights are active */
  isolationMode?: IsolationMode;
  /**
   * Opacity (0–1) the non-highlighted buildings ease to in 'fade' isolation. Default 0: they
   * fade out where they stand, keeping their place and their district outlines.
   */
  isolationOpacity?: number;
  /**
   * How long, in ms, a city takes to travel when its `positionOffset` changes. Default 0 (placed
   * at once). Set it and a host can pull cities apart by changing their offsets once: the move
   * is eased inside the component, with no render and no rebuild per frame.
   */
  sourceMoveDuration?: number;
  /**
   * Opacity for dimmed buildings in transparent isolation mode (0–1). Also
   * doubles as the default alpha applied to sources outside
   * {@link focusedSources} when a focus is set (0–1, default 0.2). The dim eases
   * per-frame in lockstep with the focus camera move.
   */
  dimOpacity?: number;
  /** Whether data is currently loading */
  isLoading?: boolean;
  /** Message to display while loading */
  loadingMessage?: string;
  /** Message to display when there's no data */
  emptyMessage?: string;
  /** Height scaling mode: 'logarithmic' (default) or 'linear' */
  heightScaling?: HeightScaling;
  /** Scale factor for linear mode (height per line, default 0.05) */
  linearScale?: number;
  /** Patterns for files that should render flat (e.g., lock files). Set to DEFAULT_FLAT_PATTERNS for common lock files, or [] to disable. */
  flatPatterns?: FlatPattern[];
  /** Directory path to focus on - buildings outside will collapse */
  focusDirectory?: string | null;
  /** Color to highlight the focused directory (hex color, e.g. "#3b82f6") */
  focusColor?: string | null;
  /** Callback when user clicks on a district to navigate */
  onDirectorySelect?: (directory: string | null) => void;
  /** Callback when user hovers over a directory fill layer */
  onDirectoryHover?: (directory: string | null) => void;
  /** Background color for the canvas container */
  backgroundColor?: string;
  /** Text color for secondary/placeholder text */
  textColor?: string;
  /**
   * @deprecated Use `selectedPath` instead. When both are set, `selectedPath`
   * wins. This prop will be removed in a future release.
   */
  selectedBuilding?: CityBuilding | null;

  /**
   * Path of the selected building or directory. The component resolves the
   * path against `cityData.buildings` (file selection — emphasizes the
   * building and shows the InfoPanel) and `cityData.districts` (directory
   * selection — draws a ring around the district). When both `selectedPath`
   * and `selectedBuilding` are set, `selectedPath` wins.
   */
  selectedPath?: string | null;

  /** Visual style for the directory selection ring drawn for `selectedPath`. */
  selectionStyle?: SelectionStyle;
  /** When true, camera height adjusts based on tallest building when grown */
  adaptCameraToBuildings?: boolean;

  /** Base file type color layers (resolved with highlightLayers) */
  fileColorLayers?: HighlightLayer[];

  /**
   * Override the per-building color fallback. When unset (default), buildings
   * not matched by a fill highlight layer are colored by file extension via
   * the built-in file-type palette. Set to a CSS color (e.g. `'#475569'`) to
   * render unmatched buildings in a neutral tone — useful for debug stories
   * that want to isolate highlight-layer rendering.
   */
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
   * straight above it: its four corners in the scene's own coordinates (as `projectToCanvas`
   * takes them), far left, far right, near right, near left. The line travels there as the lift
   * completes, and its walls stretch with it. `directoryOutlineLift` must still be above 0 for
   * the line to leave the ground; its size then only says when the line has arrived.
   */
  directoryOutlineLiftTo?: DirectoryOutlineLiftTargets;
  /**
   * Let the buildings hide the parts of an outline that are behind them, as they would a real
   * line. Default false: outlines are drawn over the buildings and show from any angle.
   */
  directoryOutlineOccluded?: boolean;

  /**
   * Translucent slabs rendered above the city showing scope coverage as
   * elevated planes over the directories they own.
   */
  elevatedScopePanels?: ElevatedScopePanel[];

  /**
   * Set of panel ids that should play the "lift up and fade out" dismiss
   * animation. Add an id here to start the animation; once it settles,
   * `onPanelDismissed` fires so the host can drop the panel from
   * `elevatedScopePanels`.
   */
  dismissingPanelIds?: ReadonlySet<string>;

  /**
   * Fires once a panel's dismiss animation has settled. The host should
   * remove the id from both `dismissingPanelIds` and `elevatedScopePanels`.
   */
  onPanelDismissed?: (id: string) => void;

  /**
   * Configure how mouse / trackpad / touch input drives the camera.
   * Defaults match Google Maps style: left-drag pans, right-drag rotates,
   * wheel zooms. Set `wheel: 'pan'` to make trackpad two-finger scroll pan
   * (ctrl/⌘+wheel still zooms so pinch-zoom keeps working).
   *
   * Memoize this object to avoid unnecessary camera re-mounts.
   */
  cameraControls?: CameraControlsConfig;

  /**
   * Fires once per R3F render frame with the live camera and canvas size.
   * Use to project world points to canvas pixels for HTML/SVG overlays that
   * need to track buildings as the camera pans / zooms / rotates.
   *
   * Memoize the callback to avoid re-mounting the bridge.
   */
  onCameraFrame?: OnCameraFrame;

  /**
   * Fires once when the camera has been positioned in the safe area and the
   * initial frame has rendered. The host can use this to reveal the canvas
   * (e.g. `visibility: hidden` until ready) so the city never appears mid-layout
   * or mid-animation.
   */
  onCameraReady?: () => void;

  /**
   * Per-district appearing progress (0-1) keyed by district path.
   * Used to animate new directory borders expanding from center with a
   * bright accent color, and labels popping in.
   */
  districtAppearingProgress?: Record<string, number>;

  /**
   * Files modified in the current commit, keyed by path.
   * Each entry includes a lineDelta (lines added minus lines removed).
   * During a transition (transitionProgress between 0 and 1), these
   * buildings flash yellow and show a floating +/- indicator.
   */
  modifiedFiles?: Record<string, { lineDelta: number }>;

  /**
   * Current transition progress (0-1). When combined with modifiedFiles,
   * buildings flash yellow and show +/- indicators during the transition.
   */
  transitionProgress?: number;

  /**
   * Extra R3F scene content rendered inside the canvas, in **city world
   * coordinates** (the same space as `cityData.buildings[].position`, so a
   * mesh at a building's x/z sits on that building). Single-city mode only;
   * ignored when `citySources` is set.
   */
  children?: React.ReactNode;
  /**
   * How the city is lit and finished. `cinematic` (the default) lights the
   * buildings, casts soft shadows, darkens the gaps between buildings and
   * applies a tone curve that keeps hues. `flat` draws unlit colours exactly
   * as given, with no shadows, and costs less to draw.
   */
  look?: CityLook;
  /**
   * With the cinematic look, blur what is nearer or farther than the middle
   * of the city, like a photograph of a model. It blurs labels too, so it is
   * for stills and video. Ignored with the flat look.
   */
  depthOfField?: boolean;
}

/**
 * One city in a multi-city layout. Each source renders a `CityContent`
 * instance at its `positionOffset`; highlight layers, focus, and any other
 * per-city visual state live here rather than on the shared `FileCity3D`
 * props. The camera frames the bounding box of ALL sources together.
 */
export interface CitySource {
  /** City data to render for this source. */
  cityData: CityData;
  /**
   * World-space offset placing this city in the shared scene. **Ignored when
   * `gridCell` is set** — the library computes the offset from the relative
   * grid position + `gridGap` (see {@link FileCity3DProps.gridGap}) so the host
   * never has to do centering math. Set `gridCell` for the common case; reserve
   * `positionOffset` for the power-user escape hatch (e.g. an absolute layout).
   */
  positionOffset: { x: number; z: number };
  /**
   * Relative grid cell for this source: `{ col, row }` with `row` growing
   * **downward** (row 0 at the top, like a CSS grid / table). When set, the
   * library positions this source on a centered grid (uniform cell sized to
   * the largest source footprint + {@link FileCity3DProps.gridGap}, tiled
   * across `max(col)+1` columns and `max(row)+1` rows, centered on the world
   * origin so the camera frames the arrangement symmetrically) and ignores
   * `positionOffset`. Sources may mix `gridCell` and `positionOffset` freely;
   * a source without either defaults to `{ x: 0, z: 0 }`.
   */
  gridCell?: { col: number; row: number };
  /** Optional label for this city (display only). */
  label?: string;
  /**
   * Optional owner avatar URL (e.g. a GitHub avatar) shown next to the city
   * label. Rendered as an HTML overlay anchored in the grid space just in
   * front of the city's footprint.
   */
  ownerAvatarUrl?: string;
  /**
   * Optional logo URL (e.g. a package-manager logo) shown in the label badge.
   * Takes precedence over `ownerAvatarUrl`; falls back to the letter badge.
   */
  badgeLogoUrl?: string;
  /** Per-city highlight layers (paths relative to this city's data). */
  highlightLayers?: HighlightLayer[];
  /** Per-city user-supplied highlight layers only (visibility decisions). */
  visibilityLayers?: HighlightLayer[];
  /** Per-city isolation mode for non-highlighted buildings. Default: 'none'. */
  isolationMode?: IsolationMode;
  /** Per-city opacity for the non-highlighted buildings in 'fade' isolation. Default 0. */
  isolationOpacity?: number;
  /**
   * A name for this city that is not shown. Cities are told apart by it across renders, so one
   * added or removed elsewhere in the list does not rebuild this one. Falls back to `label`,
   * then to the place in the list.
   */
  id?: string;
  /** Per-city directory focus (collapses non-matching buildings). */
  focusDirectory?: string | null;
  /** Per-city color for the focused directory. */
  focusColor?: string | null;
  /** Per-city building color fallback. */
  defaultBuildingColor?: string;
  directoryOutlineLift?: number;
  directoryOutlineLiftDuration?: number;
  directoryOutlineLiftTo?: DirectoryOutlineLiftTargets;
  /**
   * Let the buildings hide the parts of an outline that are behind them, as they would a real
   * line. Default false: outlines are drawn over the buildings and show from any angle.
   */
  directoryOutlineOccluded?: boolean;
  /**
   * Per-city alpha multiplier applied to this whole city's buildings + icons.
   * `1` = full opacity (default), `<1` = transparent. Eased per-frame in
   * lockstep with the camera move so a focused repo brightens as the camera
   * settles on it. When {@link FileCity3DProps.focusedSources} is set, sources
   * outside that set automatically get `cityDim = dimOpacity`; an explicit
   * `cityDim` on a source always wins (so a focused source can override, and
   * an unfocused source can stay full if the host wants).
   */
  cityDim?: number;
  /** Per-city elevated scope panels (flat mode only). */
  elevatedScopePanels?: ElevatedScopePanel[];
  /** Per-city files modified in the current transition. */
  modifiedFiles?: Record<string, { lineDelta: number }>;
  /** Per-city district appearing progress. */
  districtAppearingProgress?: Record<string, number>;
  /** Per-city transition progress (0-1). */
  transitionProgress?: number;
  /**
   * Label badge fade-in progress (0-1). Fade the label with the final
   * transition stage so badges only appear once the city has landed.
   */
  labelProgress?: number;
  /**
   * True for the synthetic removal layer in a source transition — render the
   * shrinking buildings but skip the label badge.
   */
  isRemovalLayer?: boolean;
}

/**
 * FileCity3D - 3D visualization of codebase structure
 *
 * Renders CityData as an interactive 3D city where buildings represent files
 * and their height corresponds to line count or file size.
 */
export function FileCity3D({
  cityData,
  citySources,
  gridGap,
  focusedSources,
  onSourceFocusChange,
  safeArea,
  width = '100%',
  height = 600,
  onBuildingClick,
  onBuildingHover,
  className,
  style,
  animation,
  isGrown: externalIsGrown,
  onGrowChange,
  showControls = false,
  showInfoPanel = true,
  elevatedScopePanels,
  dismissingPanelIds,
  onPanelDismissed,
  highlightLayers: externalHighlightLayers,
  isolationMode: externalIsolationMode,
  isolationOpacity,
  sourceMoveDuration,
  dimOpacity = 0.2,
  isLoading = false,
  loadingMessage = 'Loading file city...',
  emptyMessage = 'No file tree data available',
  heightScaling = 'linear',
  linearScale = 1,
  flatPatterns = DEFAULT_FLAT_PATTERNS,
  focusDirectory: externalFocusDirectory,
  focusColor: externalFocusColor,
  onDirectorySelect,
  onDirectoryHover,
  backgroundColor = '#0f172a',
  textColor = '#94a3b8',
  selectedBuilding = null,
  selectedPath = null,
  selectionStyle,
  adaptCameraToBuildings = false,
  fileColorLayers,
  defaultBuildingColor,
  directoryOutlineLift,
  directoryOutlineLiftDuration,
  directoryOutlineLiftTo,
  directoryOutlineOccluded,
  cameraControls,
  onCameraFrame,
  onCameraReady: onCameraReadyProp,
  districtAppearingProgress,
  modifiedFiles,
  transitionProgress,
  children,
  look = 'cinematic',
  depthOfField = false,
}: FileCity3DProps) {
  const [hoveredBuilding, setHoveredBuilding] = useState<CityBuilding | null>(null);
  const [internalIsGrown, setInternalIsGrown] = useState(false);
  const [cameraReady, setCameraReady] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const [mountCanvas, setMountCanvas] = useState(false);

  // Gate the R3F canvas mount on a stable, nonzero container size. The camera
  // re-frames (with a ~700ms ease) whenever the viewport size changes, so if
  // the canvas mounted while the container was still settling through
  // intermediate sizes (0x0 -> 300x150 -> full), the camera would visibly drift
  // on load with no click. Numeric width+height are known synchronously and
  // mount immediately; percentage/default sizes wait until the container has
  // held the same nonzero size for a stable window (~100ms of consecutive rAFs),
  // so a size that dwells briefly mid-settle can't trigger a premature mount.
  useEffect(() => {
    if (typeof width === 'number' && typeof height === 'number') {
      setMountCanvas(true);
      return;
    }
    const el = containerRef.current;
    if (!el) return;

    let lastW = -1;
    let lastH = -1;
    let stableSince = performance.now();
    let rafId = 0;
    let disposed = false;

    const tick = () => {
      if (disposed) return;
      const now = performance.now();
      const w = el.clientWidth;
      const h = el.clientHeight;
      if (w > 0 && h > 0 && w === lastW && h === lastH) {
        if (now - stableSince >= 100) {
          setMountCanvas(true);
          return;
        }
      } else {
        stableSince = now;
        lastW = w;
        lastH = h;
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);

    // Absolute safety valve: even if rAF is throttled (background tab), mount
    // once the container actually has a nonzero size.
    const fallback = setTimeout(() => {
      if (el.clientWidth > 0 && el.clientHeight > 0) setMountCanvas(true);
    }, 600);

    return () => {
      disposed = true;
      cancelAnimationFrame(rafId);
      clearTimeout(fallback);
    };
  }, [width, height]);

  const handleBuildingHover = useCallback(
    (building: CityBuilding | null) => {
      setHoveredBuilding(building);
      onBuildingHover?.(building);
    },
    [onBuildingHover],
  );

  const handleHighlightClick = useCallback(
    (path: string, _layer: HighlightLayer, _event: MouseEvent) => {
      onDirectorySelect?.(path);
    },
    [onDirectorySelect],
  );

  const handleHighlightHover = useCallback(
    (path: string | null, _layer: HighlightLayer | null) => {
      onDirectoryHover?.(path);
    },
    [onDirectoryHover],
  );

  const animationConfig = useMemo(() => ({ ...DEFAULT_ANIMATION, ...animation }), [animation]);

  // ============================================================================
  // Visualization Resolution
  // Always resolve: combines highlightLayers with fileColorLayers,
  // filtering fileColorLayers based on focus/highlight scope.
  // ============================================================================
  const resolved = useMemo(() => {
    // Cast to InputHighlightLayer[] for resolution - types are compatible at runtime
    const resolution = resolveVisualizationIntent({
      focusPath: externalFocusDirectory,
      focusColor: externalFocusColor,
      highlightLayers: (externalHighlightLayers ?? []) as Parameters<typeof resolveVisualizationIntent>[0]['highlightLayers'],
      fileColorLayers: (fileColorLayers ?? []) as Parameters<typeof resolveVisualizationIntent>[0]['fileColorLayers'],
    });

    return {
      highlightLayers: resolution.highlightLayers as HighlightLayer[],
      focusDirectory: resolution.cameraFocusPath,
      focusColor: resolution.focusColor,
      // Use explicit isolation mode if provided, otherwise auto-determine
      isolationMode: externalIsolationMode ?? (resolution.shouldIsolate ? 'collapse' : 'none'),
    };
  }, [
    fileColorLayers,
    externalHighlightLayers,
    externalFocusDirectory,
    externalFocusColor,
    externalIsolationMode,
  ]);

  // Use resolved values
  const highlightLayers = resolved.highlightLayers;
  const focusDirectory = resolved.focusDirectory;
  const focusColor = resolved.focusColor;
  const isolationMode = resolved.isolationMode as IsolationMode;

  // User-supplied highlight layers only — used for visibility decisions so
  // file-color layers don't keep every building visible in 'hide' mode.
  const visibilityLayers = useMemo(
    () => (externalHighlightLayers ?? []) as HighlightLayer[],
    [externalHighlightLayers],
  );

  const hasSources = (citySources?.length ?? 0) > 0;

  // `selectedPath` wins over the deprecated `selectedBuilding` when both are
  // set. A path resolves to either a building (file selection) or a district
  // (directory selection) — never both. In multi-city mode the path resolves
  // across ALL sources.
  const resolvedSelection = useMemo<{
    building: CityBuilding | null;
    district: CityDistrict | null;
  }>(() => {
    if (selectedPath != null) {
      if (hasSources) {
        for (const s of citySources!) {
          const building = s.cityData.buildings.find(b => b.path === selectedPath);
          if (building) return { building, district: null };
          const district = s.cityData.districts.find(d => d.path === selectedPath);
          if (district) return { building: null, district };
        }
        return { building: null, district: null };
      }
      if (cityData) {
        const building = cityData.buildings.find(b => b.path === selectedPath) ?? null;
        if (building) return { building, district: null };
        const district = cityData.districts.find(d => d.path === selectedPath) ?? null;
        return { building: null, district };
      }
      return { building: null, district: null };
    }
    return { building: selectedBuilding ?? null, district: null };
  }, [selectedPath, selectedBuilding, cityData, hasSources, citySources]);

  const isGrown = externalIsGrown !== undefined ? externalIsGrown : internalIsGrown;
  const setIsGrown = (value: boolean) => {
    setInternalIsGrown(value);
    onGrowChange?.(value);
  };

  useEffect(() => {
    if (animationConfig.startFlat && animationConfig.autoStartDelay !== null) {
      const timer = setTimeout(() => {
        setIsGrown(true);
      }, animationConfig.autoStartDelay);
      return () => clearTimeout(timer);
    } else if (!animationConfig.startFlat) {
      setIsGrown(true);
    }
    return undefined;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [animationConfig.startFlat, animationConfig.autoStartDelay]);

  const growProgress = isGrown ? 1 : 0;

  const handleToggle = () => {
    setIsGrown(!isGrown);
  };

  if (isLoading) {
    return (
      <div
        className={className}
        style={{
          width,
          height,
          position: 'relative',
          background: backgroundColor,
          overflow: 'hidden',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          color: textColor,
          fontFamily: 'system-ui, sans-serif',
          fontSize: 14,
          ...style,
        }}
      >
        {loadingMessage}
      </div>
    );
  }

  const isEmpty = hasSources
    ? citySources!.every(s => !s.cityData || s.cityData.buildings.length === 0)
    : !cityData || cityData.buildings.length === 0;

  if (isEmpty) {
    return (
      <div
        className={className}
        style={{
          width,
          height,
          position: 'relative',
          background: backgroundColor,
          overflow: 'hidden',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          color: textColor,
          fontFamily: 'system-ui, sans-serif',
          fontSize: 14,
          ...style,
        }}
      >
        {emptyMessage}
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      className={className}
      style={{
        width,
        height,
        position: 'relative',
        background: backgroundColor,
        overflow: 'hidden',
        // Ensure the WebGL layer can receive hits when stacked under chrome
        // that uses pointer-events: none (GuideStage overlay pattern).
        pointerEvents: 'auto',
        ...style,
      }}
    >
      {mountCanvas && (
        <Canvas
        shadows
        flat // Disables tone mapping for true colors
        // On-demand rendering: render only when something actually changes
        // (invalidate() calls in the animation drivers + a per-render net in
        // CityScene/AnimatedCamera). Without this, R3F defaults to
        // frameloop="always" — a permanent rAF loop + ~8 useFrame callbacks
        // firing 60x/sec even while idle, which saturates the main thread and
        // starves hover repaints (the "repo page hover lag" bug).
        frameloop="demand"
        style={{
          position: 'absolute',
          top: 0,
          left: 0,
          width: '100%',
          height: '100%',
          opacity: cameraReady ? 1 : 0,
          transition: onCameraReadyProp ? 'none' : 'opacity 0.1s ease-in',
        }}
      >
        <CityLookContext.Provider value={look}>
        <CityDepthOfFieldContext.Provider value={depthOfField}>
        {hasSources ? (
          <MultiCityScene
            sources={citySources!}
            gridGap={gridGap}
            focusedSources={focusedSources}
            dimOpacity={dimOpacity}
            sourceMoveDuration={sourceMoveDuration}
            onSourceFocusChange={onSourceFocusChange}
            safeArea={safeArea}
            growProgress={growProgress}
            animationConfig={animationConfig}
            heightScaling={heightScaling}
            linearScale={linearScale}
            flatPatterns={flatPatterns}
            onBuildingHover={handleBuildingHover}
            onBuildingClick={onBuildingClick}
            onHighlightClick={handleHighlightClick}
            onHighlightHover={handleHighlightHover}
            hoveredBuilding={hoveredBuilding}
            selectedBuilding={resolvedSelection.building}
            selectedDistrict={resolvedSelection.district}
            selectionStyle={selectionStyle}
            cameraControls={cameraControls}
            adaptCameraToBuildings={adaptCameraToBuildings}
            onCameraFrame={onCameraFrame}
            cameraReady={cameraReady}
            onCameraReady={() => {
              setCameraReady(true);
              onCameraReadyProp?.();
            }}
          />
        ) : (
          <>
            {/* Non-source path is guarded by `isEmpty` above (early return), so
                cityData is defined here. */}
            <CityScene
              cityData={cityData!}
              safeArea={safeArea}
              onBuildingHover={handleBuildingHover}
              onBuildingClick={onBuildingClick}
              onHighlightClick={handleHighlightClick}
              onHighlightHover={handleHighlightHover}
              hoveredBuilding={hoveredBuilding}
              selectedBuilding={resolvedSelection.building}
              selectedDistrict={resolvedSelection.district}
              selectionStyle={selectionStyle}
              growProgress={growProgress}
              animationConfig={animationConfig}
              highlightLayers={highlightLayers}
              visibilityLayers={visibilityLayers}
              isolationMode={isolationMode}
              isolationOpacity={isolationOpacity}
              heightScaling={heightScaling}
              linearScale={linearScale}
              flatPatterns={flatPatterns}
              focusDirectory={focusDirectory}
              focusColor={focusColor}
              adaptCameraToBuildings={adaptCameraToBuildings}
              elevatedScopePanels={elevatedScopePanels}
              dismissingPanelIds={dismissingPanelIds}
              onPanelDismissed={onPanelDismissed}
              cameraControls={cameraControls}
              defaultBuildingColor={defaultBuildingColor}
              directoryOutlineLift={directoryOutlineLift}
              directoryOutlineLiftDuration={directoryOutlineLiftDuration}
              directoryOutlineLiftTo={directoryOutlineLiftTo}
              directoryOutlineOccluded={directoryOutlineOccluded}
              onCameraReady={() => {
                setCameraReady(true);
                onCameraReadyProp?.();
              }}
              districtAppearingProgress={districtAppearingProgress}
              modifiedFiles={modifiedFiles}
              transitionProgress={transitionProgress}
            />
            {onCameraFrame && <CameraFrameBridge onCameraFrame={onCameraFrame} />}
            {children && (
              <group
                position={[
                  -(cityData!.bounds.minX + cityData!.bounds.maxX) / 2,
                  0,
                  -(cityData!.bounds.minZ + cityData!.bounds.maxZ) / 2,
                ]}
              >
                {children}
              </group>
            )}
          </>
        )}
        </CityDepthOfFieldContext.Provider>
        </CityLookContext.Provider>
      </Canvas>
      )}
      {showInfoPanel && <InfoPanel building={resolvedSelection.building} />}
      {showControls && (
        <ControlsOverlay
          isFlat={!isGrown}
          onToggle={handleToggle}
          onResetCamera={resetCamera}
          onLookDown={() => tiltCameraTo(0)}
        />
      )}
    </div>
  );
}

export default FileCity3D;
