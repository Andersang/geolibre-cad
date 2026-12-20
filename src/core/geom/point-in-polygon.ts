/**
 * Even-odd point-in-polygon containment and scanline interval helpers.
 * @packageDocumentation
 */

import type { Vec2 } from "../types";

/** A 2D coordinate tuple (may carry a third Z component, ignored here). */
export type XyPoint = readonly [number, number] | readonly [number, number, number];

/** Relative tolerance for edge checks. */
const DEFAULT_ON_EDGE_TOL = 1e-9;

/**
 * Tells whether a point lies on the line segment from `a` to `b` within a tolerance.
 * @param p - The point to test.
 * @param a - Segment start.
 * @param b - Segment end.
 * @param tol - Perpendicular and box tolerance (default `1e-9`).
 * @returns `true` when `p` lies on the segment.
 */
export function pointOnSegment(
  p: Vec2,
  a: XyPoint,
  b: XyPoint,
  tol = DEFAULT_ON_EDGE_TOL,
): boolean {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy) || 1;
  const cross = dx * (p[1] - a[1]) - dy * (p[0] - a[0]);
  if (Math.abs(cross) > tol * len) return false;
  return (
    p[0] >= Math.min(a[0], b[0]) - tol &&
    p[0] <= Math.max(a[0], b[0]) + tol &&
    p[1] >= Math.min(a[1], b[1]) - tol &&
    p[1] <= Math.max(a[1], b[1]) + tol
  );
}

/**
 * Tests whether a horizontal ray from `(x, y)` to `+∞` crosses segment `(a, b)` using the strict
 * upward/downward straddle rule `(ay > y) !== (by > y)`.
 * @param x - Ray origin X.
 * @param y - Ray origin Y.
 * @param a - Segment start.
 * @param b - Segment end.
 * @returns `true` when the ray strictly crosses the segment to the right of `x`.
 */
export function rayCrossesSegment(x: number, y: number, a: XyPoint, b: XyPoint): boolean {
  return a[1] > y !== b[1] > y && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0];
}

/**
 * Tests whether a point lies inside a single closed ring using the even-odd rule. Works whether
 * or not the closing vertex is repeated.
 * @param p - The point.
 * @param ring - Ring vertices.
 * @param includeBoundary - When `true`, points on the boundary count as inside.
 * @returns `true` when `p` is inside the ring.
 */
export function pointInRing(p: Vec2, ring: readonly XyPoint[], includeBoundary = false): boolean {
  let inside = false;
  const n = ring.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const a = ring[i];
    const b = ring[j];
    if (!a || !b) continue;
    if (includeBoundary && pointOnSegment(p, a, b)) return true;
    if (rayCrossesSegment(p[0], p[1], a, b)) inside = !inside;
  }
  return inside;
}

/**
 * Tests whether a point lies inside a polygon (outer ring plus optional holes) using the
 * even-odd rule over all rings.
 * @param p - The point.
 * @param rings - Polygon rings.
 * @param includeBoundary - When `true`, points on any ring edge count as inside.
 * @returns `true` when `p` is inside the polygon.
 */
export function pointInRings(
  p: Vec2,
  rings: readonly (readonly XyPoint[])[],
  includeBoundary = false,
): boolean {
  let inside = false;
  for (const ring of rings) {
    const n = ring.length;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const a = ring[i];
      const b = ring[j];
      if (!a || !b) continue;
      if (includeBoundary && pointOnSegment(p, a, b)) return true;
      if (rayCrossesSegment(p[0], p[1], a, b)) inside = !inside;
    }
  }
  return inside;
}

/**
 * Tests whether a point lies inside any polygon of a multi-polygon using the even-odd rule.
 * @param p - The point.
 * @param area - Multi-polygon rings.
 * @param includeBoundary - When `true`, points on any boundary edge count as inside.
 * @returns `true` when `p` lies inside at least one polygon.
 */
export function pointInMultiPolygon(
  p: Vec2,
  area: readonly (readonly (readonly XyPoint[])[])[],
  includeBoundary = false,
): boolean {
  return area.some((rings) => pointInRings(p, rings, includeBoundary));
}

/**
 * Sorts scanline X crossings ascending and pairs them into even-odd `[xEnter, xExit]` intervals.
 * Any trailing odd crossing is ignored.
 * @param xs - Unsorted X coordinates where a horizontal line crosses boundary edges.
 * @returns Sorted intervals `[x0, x1]`.
 */
export function scanlineIntervals(xs: number[]): [number, number][] {
  xs.sort((a, b) => a - b);
  const intervals: [number, number][] = [];
  for (let i = 0; i + 1 < xs.length; i += 2) {
    intervals.push([xs[i] ?? 0, xs[i + 1] ?? 0]);
  }
  return intervals;
}
