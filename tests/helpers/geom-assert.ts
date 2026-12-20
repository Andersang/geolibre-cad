import { nearPt } from "../../src/core/draw/geom/eps";
import type { Vec2 } from "../../src/core/types";

/**
 * Tells whether two points coincide within 1e-9 m, the tolerance for small-coordinate tests.
 * @param a - The first point.
 * @param b - The second point.
 * @returns `true` when the points are at most 1e-9 m apart.
 */
export function near9(a: Vec2, b: Vec2): boolean {
  return nearPt(a, b, 1e-9);
}
