/**
 * SkylineWalker - something that walks the streets of a {@link RepoSkyline}.
 *
 * It keeps to the streets between repositories and faces the way it is going. Given
 * repositories to visit it goes to the nearest and stands looking at it; given none
 * it wanders from crossing to crossing, among those in view. What it looks like is its children, drawn
 * facing +Z: this only moves and turns them.
 */

import React, { useEffect, useMemo, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';

import { findStreetPath, useSkylineLayout } from './RepoSkyline';
import type { SkylinePoint } from './RepoSkyline';

/** `walking` between places, `looking` at a repository it was sent to, `resting` between wanders. */
export type SkylineWalkerStatus = 'walking' | 'looking' | 'resting';

export interface SkylineWalkerProps {
  /** Repositories to go to. It picks the nearest. Empty or null lets it wander. */
  destinationIds?: ReadonlySet<string> | null;
  /** How far above the street its children's origin floats. */
  height?: number;
  /** Units a second. Defaults to crossing the skyline in about 40 seconds. */
  speed?: number;
  /** Seconds it rests at a crossing before wandering on. */
  restSeconds?: number;
  /** Whether it wanders when it has nowhere to go. Off, it stands where it is and nothing is redrawn. */
  wander?: boolean;
  /**
   * Which way it is being driven, as the viewer sees it: `x` to the right, `z` toward them.
   * While this is set it goes that way along the streets, turning at a crossing only where a
   * street leads that way. Once driven it stays where it is left, until it is sent somewhere.
   */
  steer?: { x: number; z: number } | null;
  onStatus?: (status: SkylineWalkerStatus) => void;
  children?: React.ReactNode;
}

const TURN_RATE = 5;

export function SkylineWalker({
  destinationIds = null,
  height = 0,
  speed,
  restSeconds = 1.5,
  wander = true,
  steer = null,
  onStatus,
  children,
}: SkylineWalkerProps) {
  const layout = useSkylineLayout();
  const invalidate = useThree(state => state.invalidate);
  const camera = useThree(state => state.camera);
  const groupRef = useRef<THREE.Group>(null);
  const pace = speed ?? layout.size / 40;

  const reducedMotion = useMemo(
    () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches,
    [],
  );

  const walk = useRef({
    x: 0,
    z: 0,
    yaw: 0,
    /** The crossing it is at, or is on its way to, or left the street from. */
    anchor: 0,
    /** The crossing it last passed: with the one ahead, the stretch of street it is on. */
    last: 0,
    /** Places still to pass, in order. `node` is the crossing a place is, if it is one. */
    ahead: [] as Array<SkylinePoint & { node?: number }>,
    /** It has been driven, and waits where it was left. */
    driven: false,
    /** What it turns to look at once it has arrived. */
    facing: null as SkylinePoint | null,
    /** The repository it was sent to, to tell a new errand from the one it is on. */
    errand: null as string | null,
    rest: 0,
    status: 'resting' as SkylineWalkerStatus,
    steps: 0,
  });

  const steerRef = useRef(steer);
  steerRef.current = steer;
  const wasDriving = useRef(false);
  useEffect(() => {
    if (steer) invalidate();
  }, [steer, invalidate]);

  const tell = (status: SkylineWalkerStatus) => {
    if (walk.current.status === status) return;
    walk.current.status = status;
    onStatus?.(status);
  };

  /**
   * Where a crossing is on the screen, from -1 to 1 each way, or null when it is behind the
   * camera. The skyline may be turning, so it is asked of the scene as it stands.
   */
  const seen = useMemo(() => new THREE.Vector3(), []);
  const onScreen = (point: SkylinePoint): { x: number; y: number } | null => {
    const parent = groupRef.current?.parent;
    seen.set(point.x, height, point.z);
    if (parent) seen.applyMatrix4(parent.matrixWorld);
    seen.project(camera);
    return seen.z > 1 ? null : { x: seen.x, y: seen.y };
  };

  // It starts in the lower middle of the view, in front of the far streets and clear of the edges.
  useEffect(() => {
    const { nodes } = layout.streets;
    camera.updateMatrixWorld();
    let start = 0;
    let best = Infinity;
    nodes.forEach((node, index) => {
      const at = onScreen(node);
      const far = at ? Math.hypot(at.x, at.y + 0.35) : Infinity;
      if (far < best) {
        best = far;
        start = index;
      }
    });
    Object.assign(walk.current, {
      x: nodes[start]?.x ?? 0,
      z: nodes[start]?.z ?? 0,
      anchor: start,
      last: start,
      driven: false,
      ahead: [],
      facing: null,
      errand: null,
      rest: 0,
    });
    invalidate();
    // `onScreen` reads the camera and the layout it is called with.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layout, camera, invalidate]);

  /** Sets it on its way to a crossing, and past it to `last` if that is given. */
  const route = (to: number, last?: SkylinePoint) => {
    const { nodes } = layout.streets;
    const state = walk.current;
    // Partway along a street it is between two crossings: the one ahead of it and the one behind.
    // The way starts through whichever of them makes the shorter walk, so it never leaves the street.
    const next = state.ahead[0];
    if (next) {
      if (next.node === undefined) state.last = state.anchor;
      else state.anchor = next.node;
    }
    const walked = (start: number) => {
      const way = findStreetPath(layout.streets, start, to);
      let far = Math.hypot(nodes[start].x - state.x, nodes[start].z - state.z);
      for (let i = 1; i < way.length; i++) {
        far += Math.hypot(nodes[way[i]].x - nodes[way[i - 1]].x, nodes[way[i]].z - nodes[way[i - 1]].z);
      }
      return { way, far };
    };
    const ahead = walked(state.anchor);
    const behind = walked(state.last);
    const { way } = behind.far < ahead.far ? behind : ahead;
    state.ahead = way.map(index => ({ ...nodes[index], node: index }));
    if (last) state.ahead.push(last);
    state.anchor = to;
  };

  useEffect(() => {
    const state = walk.current;
    if (state.driven) {
      state.driven = false;
      state.errand = null;
    }
    if (!destinationIds || destinationIds.size === 0) {
      state.errand = null;
      state.facing = null;
      state.rest = 0;
    } else {
      let nearest: (typeof layout.placed)[number] | null = null;
      let best = Infinity;
      for (const placed of layout.placed) {
        if (!destinationIds.has(placed.repo.id)) continue;
        const far = Math.hypot(placed.front.x - state.x, placed.front.z - state.z);
        if (far < best) {
          best = far;
          nearest = placed;
        }
      }
      if (nearest && nearest.repo.id !== state.errand) {
        state.errand = nearest.repo.id;
        state.facing = { x: nearest.x + nearest.repo.width / 2, z: nearest.z + nearest.repo.depth / 2 };
        route(nearest.front.node, nearest.front);
      }
    }
    invalidate();
    // `route` reads the layout it is called with.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layout, destinationIds, invalidate]);

  useFrame(({ clock }, delta) => {
    const group = groupRef.current;
    if (!group) return;
    const state = walk.current;
    const step = Math.min(delta, 0.1);
    let turnTo: SkylinePoint | null = null;
    let busy = false;

    const drive = steerRef.current;
    if (drive && (drive.x || drive.z)) {
      const { nodes, links } = layout.streets;
      // The viewer's right and near, in the skyline's own measure: it may have turned.
      const turned = group.parent?.rotation.y ?? 0;
      const length = Math.hypot(drive.x, drive.z);
      const wayX = (drive.x * Math.cos(turned) - drive.z * Math.sin(turned)) / length;
      const wayZ = (drive.x * Math.sin(turned) + drive.z * Math.cos(turned)) / length;

      const far = state.ahead[0]?.node ?? state.anchor;
      const there = nodes[far];
      const atCrossing = Math.hypot(there.x - state.x, there.z - state.z) < 1e-6;
      if (atCrossing) state.last = far;
      // At a crossing, any street from it. Along a street, on to its end or back to its start.
      let pick = -1;
      let best = 0.3;
      for (const node of atCrossing ? links[far] : [far, state.last]) {
        const reach = Math.hypot(nodes[node].x - state.x, nodes[node].z - state.z);
        if (reach < 1e-6) continue;
        const along = ((nodes[node].x - state.x) * wayX + (nodes[node].z - state.z) * wayZ) / reach;
        if (along > best) {
          best = along;
          pick = node;
        }
      }
      // Driven across the street it is on, it carries on to the next crossing, where it can turn.
      if (pick < 0 && !atCrossing) pick = far;
      if (pick >= 0) {
        if (pick !== far) state.last = far;
        state.anchor = pick;
        state.ahead = [{ ...nodes[pick], node: pick }];
      } else {
        state.ahead = [];
      }
      state.driven = true;
      state.facing = null;
      wasDriving.current = true;
    } else if (wasDriving.current) {
      // Let go, it stops where it is.
      wasDriving.current = false;
      state.ahead = [];
    }

    if (state.ahead.length) {
      // Reduced motion: it is where it was going, with no walk between.
      let left = reducedMotion ? Infinity : pace * step;
      while (left > 0 && state.ahead.length) {
        const next = state.ahead[0];
        const far = Math.hypot(next.x - state.x, next.z - state.z);
        if (far <= left) {
          state.x = next.x;
          state.z = next.z;
          // A place off the crossings is reached from `anchor`, and left the same way.
          state.last = next.node ?? state.anchor;
          state.ahead.shift();
          left -= far;
        } else {
          state.x += ((next.x - state.x) / far) * left;
          state.z += ((next.z - state.z) / far) * left;
          left = 0;
        }
      }
      turnTo = state.ahead[0] ?? null;
      busy = state.ahead.length > 0;
      if (busy) tell('walking');
    }

    if (!state.ahead.length) {
      if (state.driven) {
        tell('resting');
      } else if (state.errand) {
        turnTo = state.facing;
        tell('looking');
      } else if (wander && !reducedMotion && layout.streets.nodes.length > 1) {
        tell('resting');
        state.rest += step;
        busy = true;
        if (state.rest >= restSeconds) {
          state.rest = 0;
          // The same walk on every load: the next crossing comes from how many it has made.
          state.steps++;
          // It wanders where it can be seen: the first crossing from there on that is in view.
          const count = layout.streets.nodes.length;
          let pick = ((state.steps * 2654435761) >>> 0) % count;
          for (let tried = 0; tried < count; tried++, pick = (pick + 1) % count) {
            const at = pick === state.anchor ? null : onScreen(layout.streets.nodes[pick]);
            if (at && Math.abs(at.x) < 0.85 && at.y > -0.8 && at.y < 0.25) break;
          }
          if (pick !== state.anchor) route(pick);
        }
      } else {
        tell('resting');
      }
    }

    if (turnTo && (turnTo.x !== state.x || turnTo.z !== state.z)) {
      const want = Math.atan2(turnTo.x - state.x, turnTo.z - state.z);
      const off = Math.atan2(Math.sin(want - state.yaw), Math.cos(want - state.yaw));
      if (reducedMotion || Math.abs(off) < 0.01) state.yaw = want;
      else {
        state.yaw += Math.sign(off) * Math.min(Math.abs(off), TURN_RATE * step);
        busy = true;
      }
    }

    // It bobs as it goes, and settles when it stops.
    const bob = state.status === 'walking' ? Math.sin(clock.elapsedTime * 5) * height * 0.04 : 0;
    group.position.set(state.x, height + bob, state.z);
    group.rotation.y = state.yaw;
    if (busy) invalidate();
  });

  return <group ref={groupRef}>{children}</group>;
}
