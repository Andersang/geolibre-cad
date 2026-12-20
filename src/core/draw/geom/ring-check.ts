/**
 * Self-crossing test for closed rings of segments, indexed so long rings stay fast.
 * @packageDocumentation
 */

import RBush, { type BBox } from "rbush";
import type { Vec2 } from "../../types";
import { EPS, nearPt } from "./eps";
import { closestOnSeg, intersectSegs } from "./intersect";
import { segBounds } from "./measure";
import type { Seg } from "./segments";
import { paramOf, pointAt } from "./segments";

/** Points sampled between a shared vertex and a meeting point to tell a hug from a crossing. */
const HUG_SAMPLES = [0.25, 0.5, 0.75];

/** A segment's bounding box, tagged with its index in the ring. */
interface Item extends BBox {
  i: number;
}

/**
 * Gives the vertices two segments of a ring share as neighbours.
 * @param ring - The closed ring.
 * @param i - The first segment's index.
 * @param j - The second segment's index, above `i`.
 * @returns The shared vertices: none for segments that are not neighbours, two for the two
 *   segments of a two-segment ring.
 */
function sharedVertices(ring: readonly Seg[], i: number, j: number): Vec2[] {
  const n = ring.length;
  const si = ring[i];
  const sj = ring[j];
  if (!si || !sj) return [];
  const out: Vec2[] = [];
  if (j === i + 1) out.push(si.b);
  if (i === 0 && j === n - 1) out.push(si.a);
  return out;
}

/**
 * Tells whether a segment stays within {@link EPS} of another between two of its points, as
 * neighbouring segments meeting almost tangentially do near their shared vertex.
 * @param s - The segment sampled.
 * @param other - The other segment.
 * @param from - The shared vertex.
 * @param to - The meeting point away from it.
 * @returns `true` when every sample between the two points lies within EPS of `other`.
 */
function hugs(s: Seg, other: Seg, from: Vec2, to: Vec2): boolean {
  const t0 = paramOf(s, from);
  const t1 = paramOf(s, to);
  return HUG_SAMPLES.every((f) => {
    const q = pointAt(s, t0 + (t1 - t0) * f);
    return nearPt(closestOnSeg(other, q), q);
  });
}

/**
 * Tells whether a closed ring's edges cross or touch themselves anywhere other than where
 * neighbouring segments meet. Neighbours that hug each other within {@link EPS} from their
 * shared vertex to the meeting point (a near-tangent join) do not count. Collinear overlaps of two segments are not detected on their own,
 * but a ring that doubles back puts a vertex on a segment that is not its neighbour, which is.
 * @param ring - The closed ring of segments.
 * @returns `true` when two segments meet away from their shared vertex.
 */
export function ringCrossesItself(ring: readonly Seg[]): boolean {
  const tree = new RBush<Item>();
  tree.load(
    ring.map((s, i) => {
      const b = segBounds(s);
      return { minX: b.minX - EPS, minY: b.minY - EPS, maxX: b.maxX + EPS, maxY: b.maxY + EPS, i };
    }),
  );
  for (const item of tree.all()) {
    const si = ring[item.i];
    if (!si) continue;
    for (const { i: j } of tree.search(item)) {
      const sj = ring[j];
      if (j <= item.i || !sj) continue;
      const shared = sharedVertices(ring, item.i, j);
      for (const p of intersectSegs(si, sj)) {
        if (shared.some((v) => nearPt(v, p) || hugs(si, sj, v, p))) continue;
        return true;
      }
    }
  }
  return false;
}
