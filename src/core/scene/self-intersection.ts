/**
 * Self-intersection test for polygon rings, used to decide whether a polygon can be hatched.
 * @packageDocumentation
 */

import type { Vec2, Vec3 } from "../types";

/** Polygons with more vertices than this are not checked (O(n²)) and treated as valid. */
export const SELF_INTERSECTION_MAX_VERTICES = 5000;

/** One edge, with its ring and position in the ring for adjacency checks. */
interface Edge {
  ring: number;
  index: number;
  ringEdges: number;
  a: Vec2 | Vec3;
  b: Vec2 | Vec3;
}

function orient(p: Vec2 | Vec3, q: Vec2 | Vec3, r: Vec2 | Vec3): number {
  return Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
}

function adjacent(e: Edge, f: Edge): boolean {
  if (e.ring !== f.ring) return false;
  const d = Math.abs(e.index - f.index);
  return d === 1 || d === e.ringEdges - 1;
}

/** True when `p` lies on segment `a`–`b` but is neither of its endpoints. */
function strictlyOn(p: Vec2 | Vec3, a: Vec2 | Vec3, b: Vec2 | Vec3): boolean {
  if (orient(a, b, p) !== 0) return false;
  if ((p[0] === a[0] && p[1] === a[1]) || (p[0] === b[0] && p[1] === b[1])) return false;
  return (
    p[0] >= Math.min(a[0], b[0]) &&
    p[0] <= Math.max(a[0], b[0]) &&
    p[1] >= Math.min(a[1], b[1]) &&
    p[1] <= Math.max(a[1], b[1])
  );
}

/**
 * True when the edges cross at a point interior to both, or a vertex of one lies strictly inside
 * the other (a crossing or touch through a vertex).
 */
function crosses(e: Edge, f: Edge): boolean {
  if (
    Math.max(e.a[0], e.b[0]) < Math.min(f.a[0], f.b[0]) ||
    Math.max(f.a[0], f.b[0]) < Math.min(e.a[0], e.b[0]) ||
    Math.max(e.a[1], e.b[1]) < Math.min(f.a[1], f.b[1]) ||
    Math.max(f.a[1], f.b[1]) < Math.min(e.a[1], e.b[1])
  ) {
    return false;
  }
  if (
    orient(e.a, e.b, f.a) * orient(e.a, e.b, f.b) < 0 &&
    orient(f.a, f.b, e.a) * orient(f.a, f.b, e.b) < 0
  ) {
    return true;
  }
  return (
    strictlyOn(f.a, e.a, e.b) ||
    strictlyOn(f.b, e.a, e.b) ||
    strictlyOn(e.a, f.a, f.b) ||
    strictlyOn(e.b, f.a, f.b)
  );
}

/**
 * Tests whether a polygon's rings cross themselves or each other.
 *
 * Checks every pair of non-adjacent edges of one ring, and every pair of edges of two rings:
 * they intersect when they cut through each other or a vertex of one lies strictly inside the
 * other (this also flags a hole touching the outer ring mid-edge, which then stays unfilled).
 * Edges that only share an endpoint are not reported. Polygons with more than
 * {@link SELF_INTERSECTION_MAX_VERTICES} vertices are not checked and reported as valid.
 *
 * @param rings - Closed rings: the outer ring followed by holes.
 * @returns `true` when any two edges cross.
 */
export function polygonSelfIntersects(rings: readonly (readonly (Vec2 | Vec3)[])[]): boolean {
  const total = rings.reduce((n, r) => n + r.length, 0);
  if (total > SELF_INTERSECTION_MAX_VERTICES) return false;
  const edges: Edge[] = [];
  rings.forEach((ring, r) => {
    const ringEdges = ring.length - 1;
    for (let i = 0; i < ringEdges; i++) {
      const a = ring[i];
      const b = ring[i + 1];
      if (a && b) edges.push({ ring: r, index: i, ringEdges, a, b });
    }
  });
  for (let i = 0; i < edges.length; i++) {
    for (let j = i + 1; j < edges.length; j++) {
      const e = edges[i];
      const f = edges[j];
      if (e && f && !adjacent(e, f) && crosses(e, f)) return true;
    }
  }
  return false;
}
