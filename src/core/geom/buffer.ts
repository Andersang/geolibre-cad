import type { MultiPolygon, Pair } from "polygon-clipping";
import { offsetOutward } from "../draw/geom/offset-chain";
import type { Seg } from "../draw/geom/segments";
import { tessellate } from "../draw/geom/tessellate";
import type { LocalMultiPolygon, Vec2 } from "../types";
import { unionAll } from "./union";

/** Most vertices that can be offset in reasonable time; larger polygons are refused. */
const MAX_BUFFER_VERTICES = 20_000;

/** Thrown when a polygon is too large to offset; the message is meant for the user. */
export class BoundaryTooComplexError extends Error {
  /**
   * Creates the error.
   *
   * @param vertices - The number of vertices of the polygon.
   * @param cause - The underlying failure, if any.
   */
  constructor(vertices: number, cause?: unknown) {
    super(
      `The boundary is too complex to offset (${String(vertices)} vertices). ` +
        "Simplify it or set the offset to 0.",
      { cause },
    );
    this.name = "BoundaryTooComplexError";
  }
}

/**
 * Turns a ring into its line segments, skipping zero-length edges.
 *
 * @param ring - A ring of local coordinates, closed or not.
 * @returns The closed chain of line segments.
 */
function ringSegments(ring: readonly Vec2[]): Seg[] {
  const segs: Seg[] = [];
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    if (a && b && (a[0] !== b[0] || a[1] !== b[1])) segs.push({ kind: "line", a, b });
  }
  return segs;
}

/**
 * Tessellates a closed offset chain into a closed ring for polygon-clipping.
 *
 * @param segs - The chain.
 * @param chordTol - The largest chord-to-arc distance.
 * @returns The ring, its first point repeated at the end.
 */
function chainRing(segs: readonly Seg[], chordTol: number): Pair[] {
  const ring: Pair[] = [];
  for (const s of segs) {
    const pts = tessellate(s, chordTol);
    for (let i = 0; i + 1 < pts.length; i++) {
      const p = pts[i];
      if (p) ring.push([p[0], p[1]]);
    }
  }
  const first = ring[0];
  if (first) ring.push([first[0], first[1]]);
  return ring;
}

/**
 * Buffers a multipolygon outward by a distance: each outer ring is offset as segments with
 * round joins at its convex corners (a true buffer), the arcs are tessellated within
 * `chordTol` and the results are united. Holes are dropped.
 *
 * @param poly - The polygon(s) in local coordinates.
 * @param distance - Buffer distance in local units; zero or less returns `poly` unchanged.
 * @param chordTol - Largest chord-to-arc distance of the tessellated joins, in local units
 *   (1 mm in metres by default).
 * @returns The buffered multipolygon.
 * @throws BoundaryTooComplexError when the polygon has too many vertices or cannot be offset.
 */
export function bufferPolygon(
  poly: LocalMultiPolygon,
  distance: number,
  chordTol = 0.001,
): LocalMultiPolygon {
  if (distance <= 0) return poly;
  let vertices = 0;
  for (const rings of poly) for (const ring of rings) vertices += ring.length;
  if (vertices > MAX_BUFFER_VERTICES) throw new BoundaryTooComplexError(vertices);
  const parts: MultiPolygon = [];
  try {
    for (const rings of poly) {
      const outer = rings[0];
      if (!outer) continue;
      const segs = ringSegments(outer);
      if (segs.length < 2) continue;
      const chains = offsetOutward(segs, distance).filter((c) => c.closed);
      if (chains.length === 0) throw new BoundaryTooComplexError(vertices);
      for (const chain of chains) parts.push([chainRing(chain.segs, chordTol)]);
    }
    return unionAll(parts);
  } catch (error) {
    if (error instanceof BoundaryTooComplexError) throw error;
    throw new BoundaryTooComplexError(vertices, error);
  }
}
