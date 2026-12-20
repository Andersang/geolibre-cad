import type { MultiPolygon, Polygon, Pair } from "polygon-clipping";
import type { Vec2, Vec3 } from "../types";

/** A coordinate whose first two components are X and Y; any Z is ignored. */
export type XyPosition = Vec2 | Vec3;

/**
 * Converts one coordinate to a mutable polygon-clipping pair, dropping any Z.
 *
 * @param p - The coordinate in local coordinates.
 * @returns A new `[x, y]` pair.
 */
function toClippingPair(p: XyPosition): Pair {
  return [p[0], p[1]];
}

/**
 * Converts one polygon (outer ring followed by holes) to polygon-clipping input.
 *
 * @param rings - The rings of the polygon.
 * @returns A new polygon with mutable XY pairs.
 */
function toClippingPolygon(rings: readonly (readonly XyPosition[])[]): Polygon {
  return rings.map((ring) => ring.map(toClippingPair));
}

/**
 * Converts several polygons to polygon-clipping input, copying every coordinate.
 *
 * @param polygons - The polygons, each a list of rings.
 * @returns A new multipolygon with mutable XY pairs.
 */
export function toClippingMulti(
  polygons: readonly (readonly (readonly XyPosition[])[])[],
): MultiPolygon {
  return polygons.map(toClippingPolygon);
}
