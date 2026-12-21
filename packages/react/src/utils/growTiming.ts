/**
 * How long the grow animation takes: one building's rise, and the gap between one building
 * starting and the next.
 */

/** The part of the animation options that sets the pace of the grow ripple. */
export interface GrowTimingConfig {
  growDuration?: number;
  maxGrowDuration?: number | null;
  staggerDelay?: number;
  tension?: number;
  friction?: number;
}

/** The gap between buildings when none is given, in ms. */
export const DEFAULT_STAGGER_DELAY_MS = 15;

/**
 * The longest the whole ripple runs when it is paced by `staggerDelay`, in ms.
 *
 * A fixed gap between buildings makes the ripple as long as the city is large: at 15 ms a
 * building, 8,000 files take two minutes, and every building is repositioned on every frame of
 * it. Past this length the gap shrinks instead, so a large city ripples faster, not longer.
 */
export const DEFAULT_MAX_GROW_DURATION_MS = 3000;

/** How long one building takes to rise, in ms. */
export function computeSpringDuration(config: GrowTimingConfig): number {
  const tension = config.tension || 120;
  const friction = config.friction || 14;
  return Math.sqrt(1 / (tension * 0.001)) * friction * 20;
}

/**
 * The gap between one building starting to rise and the next, in ms.
 *
 * `growDuration` sets the length of the whole ripple and the gap follows from it. Without it the
 * gap is `staggerDelay`, made smaller where the ripple would otherwise outlast `maxGrowDuration`
 * (`null` or `0` for no limit).
 */
export function resolveStaggerDelay(config: GrowTimingConfig, buildingCount: number): number {
  const gaps = Math.max(1, buildingCount - 1);
  const spring = computeSpringDuration(config);

  if (config.growDuration && config.growDuration > 0) {
    return Math.max(0, (config.growDuration - spring) / gaps);
  }

  const step = config.staggerDelay ?? DEFAULT_STAGGER_DELAY_MS;
  const limit = config.maxGrowDuration === undefined ? DEFAULT_MAX_GROW_DURATION_MS : config.maxGrowDuration;
  if (!limit || limit <= 0) return step;
  return Math.min(step, Math.max(0, (limit - spring) / gaps));
}
