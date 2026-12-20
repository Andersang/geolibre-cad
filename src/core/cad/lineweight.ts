/**
 * Pen width conversion to DXF standard lineweights.
 * @packageDocumentation
 */

import { MM_PER_PX } from "./constants";

/** DXF standard lineweights in 1/100 mm. */
const STANDARD_LINEWEIGHTS: readonly number[] = [
  0, 5, 9, 13, 15, 18, 20, 25, 30, 35, 40, 50, 53, 60, 70, 80, 90, 100, 106, 120, 140, 158, 200,
  211,
];

/**
 * Converts a stroke width in pixels to the nearest DXF standard lineweight.
 *
 * @param px - Stroke width in pixels.
 * @returns The lineweight in 1/100 mm (`px` x 0.25 mm, snapped to the standard set).
 */
export function lineweightFor(px: number): number {
  const target = px * MM_PER_PX * 100;
  let best = 0;
  for (const w of STANDARD_LINEWEIGHTS) {
    if (Math.abs(w - target) < Math.abs(best - target)) best = w;
  }
  return best;
}
