/**
 * Angle helpers. Angles are in radians.
 * @packageDocumentation
 */

const TWO_PI = Math.PI * 2;

/**
 * Normalises an angle into `[0, 2π)`.
 * @param a - The angle in radians.
 * @returns The equivalent angle, never exactly 2π (a rounding-up result becomes 0).
 */
export function normAngle(a: number): number {
  const m = a % TWO_PI;
  const r = m < 0 ? m + TWO_PI : m;
  return r >= TWO_PI ? 0 : r;
}
