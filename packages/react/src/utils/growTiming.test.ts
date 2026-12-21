import { describe, expect, test } from 'bun:test';
import {
  DEFAULT_MAX_GROW_DURATION_MS,
  computeSpringDuration,
  resolveStaggerDelay,
} from './growTiming';

/** The length of the whole ripple: the last building's start, plus its rise. */
function rippleLength(config: Parameters<typeof resolveStaggerDelay>[0], count: number): number {
  return resolveStaggerDelay(config, count) * (count - 1) + computeSpringDuration(config);
}

describe('resolveStaggerDelay', () => {
  test('a small city keeps the gap it was given', () => {
    expect(resolveStaggerDelay({ staggerDelay: 15 }, 50)).toBe(15);
    expect(resolveStaggerDelay({}, 50)).toBe(15);
  });

  test('a large city ripples no longer than the default limit', () => {
    for (const count of [1000, 8000, 100000]) {
      expect(rippleLength({ staggerDelay: 15 }, count)).toBeCloseTo(DEFAULT_MAX_GROW_DURATION_MS, 5);
    }
  });

  test('the limit never lengthens a ripple that is already shorter', () => {
    expect(resolveStaggerDelay({ staggerDelay: 0 }, 8000)).toBe(0);
    expect(resolveStaggerDelay({ staggerDelay: 0.1 }, 8000)).toBe(0.1);
  });

  test('a limit of its own replaces the default', () => {
    expect(rippleLength({ staggerDelay: 15, maxGrowDuration: 10000 }, 8000)).toBeCloseTo(10000, 5);
  });

  test('null or zero lifts the limit', () => {
    expect(resolveStaggerDelay({ staggerDelay: 15, maxGrowDuration: null }, 8000)).toBe(15);
    expect(resolveStaggerDelay({ staggerDelay: 15, maxGrowDuration: 0 }, 8000)).toBe(15);
  });

  test('a limit shorter than one rise starts every building together', () => {
    expect(resolveStaggerDelay({ staggerDelay: 15, maxGrowDuration: 100 }, 8000)).toBe(0);
  });

  test('growDuration sets the length exactly, whatever the limit', () => {
    expect(rippleLength({ growDuration: 6000 }, 8000)).toBeCloseTo(6000, 5);
    expect(rippleLength({ growDuration: 6000, maxGrowDuration: 1000 }, 8000)).toBeCloseTo(6000, 5);
  });

  test('a single building has no gap to divide by', () => {
    expect(Number.isFinite(resolveStaggerDelay({}, 1))).toBe(true);
    expect(Number.isFinite(resolveStaggerDelay({}, 0))).toBe(true);
  });
});
