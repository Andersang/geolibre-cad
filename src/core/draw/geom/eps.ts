/**
 * Geometric tolerance and near-equality helpers.
 * @packageDocumentation
 */

import type { Vec2 } from "../../types";

/**
 * Geometric tolerance in metres. 1e-9 would be about one ulp at UTM northings, so the kernel
 * works to a micrometre. Angular checks convert it to an angle through the radius.
 */
export const EPS = 1e-6;

/** Below this `|sin θ|` between two lines or tangents they count as parallel. */
export const PARALLEL_SIN = 1e-12;

/**
 * Tells whether two numbers are equal within a tolerance.
 * @param a - The first number.
 * @param b - The second number.
 * @param eps - The tolerance; defaults to {@link EPS}.
 * @returns `true` when `|a − b| ≤ eps`.
 */
export function near(a: number, b: number, eps: number = EPS): boolean {
  return Math.abs(a - b) <= eps;
}

/**
 * Tells whether two points coincide within a tolerance.
 * @param a - The first point.
 * @param b - The second point.
 * @param eps - The distance tolerance; defaults to {@link EPS}.
 * @returns `true` when the distance between the points is at most `eps`.
 */
export function nearPt(a: Vec2, b: Vec2, eps: number = EPS): boolean {
  return Math.hypot(a[0] - b[0], a[1] - b[1]) <= eps;
}
