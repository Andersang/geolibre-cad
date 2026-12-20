/**
 * Pure ISO-aligned DXF hatch pattern definitions and MapLibre `fill-pattern` mapping.
 *
 * Emits pattern line group codes directly instead of using `@tarikjabiri/dxf`'s shared mutable
 * `PredefinedHatchPatterns` singletons.
 * @packageDocumentation
 */

import type { Dxfier } from "@tarikjabiri/dxf";

/** Supported CAD hatch pattern names. */
export type HatchPatternName = "SOLID" | "ANSI31" | "ANSI37" | "NET" | "LINE" | "DOTS";

/** All supported hatch pattern names in UI order. */
export const HATCH_PATTERNS: readonly HatchPatternName[] = [
  "SOLID",
  "ANSI31",
  "ANSI37",
  "NET",
  "LINE",
  "DOTS",
];

/** Specification of a DXF hatch fill pattern. */
export interface HatchSpec {
  /** Standard pattern name. */
  readonly pattern: HatchPatternName;
  /** Positive pattern scale factor. */
  readonly scale: number;
  /** Pattern rotation angle in degrees. */
  readonly angleDeg: number;
}

/** One line family in a DXF hatch pattern definition. */
interface PatternLine {
  readonly angle: number;
  readonly ox: number;
  readonly oy: number;
  readonly dashes: readonly number[];
}

/** Pure ISO pattern definitions matching AutoCAD / ezdxf `ISO_PATTERN` values. */
const PATTERN_LINES: Readonly<Record<Exclude<HatchPatternName, "SOLID">, readonly PatternLine[]>> =
  {
    ANSI31: [{ angle: 45, ox: -2.2450640303, oy: 2.2450640303, dashes: [] }],
    ANSI37: [
      { angle: 45, ox: -2.2450640303, oy: 2.2450640303, dashes: [] },
      { angle: 135, ox: -2.2450640303, oy: -2.2450640303, dashes: [] },
    ],
    NET: [
      { angle: 0, ox: 0, oy: 3.175, dashes: [] },
      { angle: 90, ox: -3.175, oy: 0, dashes: [] },
    ],
    LINE: [{ angle: 0, ox: 0, oy: 3.175, dashes: [] }],
    DOTS: [{ angle: 0, ox: 0.79375, oy: 1.5875, dashes: [0, -1.5875] }],
  };

/** Normalises an angle in degrees to `[0, 360)`. */
function normDeg(deg: number): number {
  const r = deg % 360;
  return r < 0 ? r + 360 : r === 0 ? 0 : r;
}

/**
 * Writes DXF pattern angle, scale, double flag and pattern line definition groups for a
 * non-solid hatch without mutating any shared object.
 * @param dx - The DXF writer stream.
 * @param spec - The hatch specification (pattern must not be `"SOLID"`).
 */
export function writeHatchPattern(dx: Dxfier, spec: HatchSpec): void {
  if (spec.pattern === "SOLID") return;
  const lines = PATTERN_LINES[spec.pattern];
  const scale = Number.isFinite(spec.scale) && spec.scale > 0 ? spec.scale : 1;
  const angleDeg = Number.isFinite(spec.angleDeg) ? spec.angleDeg : 0;
  const rad = (angleDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  dx.push(52, normDeg(angleDeg));
  dx.push(41, scale);
  dx.push(77, 0);
  dx.push(78, lines.length);
  for (const line of lines) {
    const rx = (line.ox * cos - line.oy * sin) * scale;
    const ry = (line.ox * sin + line.oy * cos) * scale;
    dx.push(53, normDeg(line.angle + angleDeg));
    dx.push(43, 0);
    dx.push(44, 0);
    dx.push(45, rx);
    dx.push(46, ry);
    dx.push(79, line.dashes.length);
    for (const d of line.dashes) dx.push(49, d * scale);
  }
}

/**
 * Maps a GeoLibre MapLibre `fill-pattern` sprite name to a standard CAD hatch pattern.
 * @param patternId - Sprite name from `fill-pattern`, or `null`.
 * @param scale - Positive pattern scale (default `1`).
 * @returns The matching hatch spec, or `null` when unknown or empty (falls back to `SOLID`).
 */
export function mapFillPatternToCad(patternId: string | null, scale = 1): HatchSpec | null {
  if (!patternId) return null;
  const name = patternId.trim();
  if (name === "") return null;
  const safeScale = Number.isFinite(scale) && scale > 0 ? scale : 1;
  if (/cross/i.test(name)) return { pattern: "ANSI37", scale: safeScale, angleDeg: 0 };
  if (/grid|net|mesh/i.test(name)) return { pattern: "NET", scale: safeScale, angleDeg: 0 };
  if (/vertical/i.test(name)) return { pattern: "LINE", scale: safeScale, angleDeg: 90 };
  if (/horizontal|line/i.test(name)) return { pattern: "LINE", scale: safeScale, angleDeg: 0 };
  if (/dot|stipple|point/i.test(name)) return { pattern: "DOTS", scale: safeScale, angleDeg: 0 };
  if (/diag|stripe|hatch|slash/i.test(name)) {
    return { pattern: "ANSI31", scale: safeScale, angleDeg: 0 };
  }
  return null;
}
