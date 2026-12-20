/**
 * Length and angle display formatters shared across the drawing engine, commands and UI.
 * @packageDocumentation
 */

/**
 * Removes the sign from a fixed-point string that rounded to zero.
 * @param fixed - The string produced by `toFixed`.
 * @returns The string, never `-0.000`.
 */
function dropNegativeZero(fixed: string): string {
  return /^-0(?:\.0*)?$/.test(fixed) ? fixed.slice(1) : fixed;
}

/**
 * Formats a length for display.
 * @param m - The length in metres.
 * @param decimals - The number of decimals.
 * @returns The fixed-point text, for example `12.500`.
 * @throws RangeError when `decimals` is outside 0 to 100 (from `Number.prototype.toFixed`).
 */
export function formatLength(m: number, decimals: number): string {
  return dropNegativeZero(m.toFixed(decimals));
}

/**
 * Formats an angle for display in degrees.
 * @param rad - The angle in radians.
 * @param decimals - The number of decimals.
 * @returns The fixed-point degrees with a degree sign, for example `30.0000°`.
 * @throws RangeError when `decimals` is outside 0 to 100 (from `Number.prototype.toFixed`).
 */
export function formatAngle(rad: number, decimals: number): string {
  return `${dropNegativeZero(((rad * 180) / Math.PI).toFixed(decimals))}°`;
}
