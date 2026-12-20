/**
 * Dimension measurement, text and display geometry.
 *
 * Arrows are always drawn inside the dimension line, even when they do not fit between the
 * extension lines (they are never flipped outside).
 * @packageDocumentation
 */

import type { Vec2 } from "../../types";
import { normAngle } from "../geom/angle";
import { EPS } from "../geom/eps";
import { formatAngle, formatLength } from "../format";
import type { DimensionDef, DimStyle } from "../types";

/** Display geometry of a dimension, in drawing metres. */
export interface DimDisplay {
  /** Extension, dimension and arc lines as polylines. */
  lines: Vec2[][];
  /** Filled arrow heads as triangles `[tip, base-left, base-right]`. */
  arrows: Vec2[][];
  /** The text anchor, rotation (radians), height (metres) and value. */
  text: { at: Vec2; rotation: number; height: number; value: string };
}

/** Largest angular step, in radians, of a tessellated angular dimension arc (5 degrees). */
const ARC_STEP = Math.PI / 36;

/**
 * Gives the counter-clockwise sweep of an angular dimension.
 * @param d - The angular dimension.
 * @returns The sweep from the vertex-to-p1 ray to the vertex-to-p2 ray, in radians.
 */
function angularSweep(d: Extract<DimensionDef, { kind: "angular" }>): number {
  const a1 = Math.atan2(d.p1[1] - d.vertex[1], d.p1[0] - d.vertex[0]);
  const a2 = Math.atan2(d.p2[1] - d.vertex[1], d.p2[0] - d.vertex[0]);
  return normAngle(a2 - a1);
}

/**
 * Measures a dimension.
 * @param dim - The dimension.
 * @returns The value in metres, or radians for an angular dimension.
 */
export function measureDimension(dim: DimensionDef): number {
  switch (dim.kind) {
    case "linear": {
      const dx = dim.p2[0] - dim.p1[0];
      const dy = dim.p2[1] - dim.p1[1];
      return Math.abs(dx * Math.cos(dim.rotation) + dy * Math.sin(dim.rotation));
    }
    case "aligned":
      return Math.hypot(dim.p2[0] - dim.p1[0], dim.p2[1] - dim.p1[1]);
    case "angular":
      return angularSweep(dim);
    case "radius":
      return dim.r;
    case "diameter":
      return 2 * dim.r;
  }
}

/**
 * Gives the text a dimension shows.
 * @param dim - The dimension.
 * @param style - The dimension style (its `decimals` apply).
 * @returns The override when set, else the formatted value: `12.345`, `30.0000°`, `R7.500`,
 *   `Ø15.000`.
 */
export function dimensionText(dim: DimensionDef, style: DimStyle): string {
  if (dim.text !== null) return dim.text;
  const v = measureDimension(dim);
  switch (dim.kind) {
    case "angular":
      return formatAngle(v, style.decimals);
    case "radius":
      return `R${formatLength(v, style.decimals)}`;
    case "diameter":
      return `Ø${formatLength(v, style.decimals)}`;
    default:
      return formatLength(v, style.decimals);
  }
}

/**
 * Turns a direction angle into a text rotation that never reads upside down.
 * @param a - The direction in radians.
 * @returns The equivalent rotation in `(-π/2, π/2]`.
 */
function readable(a: number): number {
  const n = normAngle(a);
  let r = n > Math.PI ? n - 2 * Math.PI : n;
  if (r > Math.PI / 2) r -= Math.PI;
  else if (r <= -Math.PI / 2) r += Math.PI;
  return r;
}

/**
 * Builds a filled arrow head.
 * @param tip - The point of the arrow.
 * @param inward - The unit direction from the tip along the arrow's body.
 * @param length - The arrow length in metres.
 * @returns The triangle `[tip, base-left, base-right]`.
 */
function arrow(tip: Vec2, inward: Vec2, length: number): Vec2[] {
  const w = length / 6;
  const bx = tip[0] + inward[0] * length;
  const by = tip[1] + inward[1] * length;
  return [tip, [bx - inward[1] * w, by + inward[0] * w], [bx + inward[1] * w, by - inward[0] * w]];
}

/**
 * Lays out a linear or aligned dimension.
 * @param p1 - The first measured point.
 * @param p2 - The second measured point.
 * @param at - A point on the dimension line.
 * @param dir - The unit measuring direction.
 * @param style - The style scaled to metres.
 * @param value - The text value.
 * @returns The display geometry.
 */
function layoutLinear(
  p1: Vec2,
  p2: Vec2,
  at: Vec2,
  dir: Vec2,
  style: DimStyle,
  value: string,
): DimDisplay {
  const nrm: Vec2 = [-dir[1], dir[0]];
  // Work relative to `at` so large projected coordinates keep their precision.
  const along = (p: Vec2): number => (p[0] - at[0]) * dir[0] + (p[1] - at[1]) * dir[1];
  const across = (p: Vec2): number => (at[0] - p[0]) * nrm[0] + (at[1] - p[1]) * nrm[1];
  const s1 = along(p1);
  const s2 = along(p2);
  const f1: Vec2 = [at[0] + s1 * dir[0], at[1] + s1 * dir[1]];
  const f2: Vec2 = [at[0] + s2 * dir[0], at[1] + s2 * dir[1]];
  const lines: Vec2[][] = [];
  let side = 0;
  for (const [p, f] of [
    [p1, f1],
    [p2, f2],
  ] as const) {
    const h = across(p);
    const sgn = h < 0 ? -1 : 1;
    if (side === 0 && h !== 0) side = sgn;
    if (Math.abs(h) - style.extOffset + style.extBeyond > 0) {
      lines.push([
        [p[0] + sgn * style.extOffset * nrm[0], p[1] + sgn * style.extOffset * nrm[1]],
        [f[0] + sgn * style.extBeyond * nrm[0], f[1] + sgn * style.extBeyond * nrm[1]],
      ]);
    }
  }
  if (side === 0) side = 1;
  const flat = Math.abs(s2 - s1) <= EPS;
  if (!flat) lines.push([f1, f2]);
  const fwd = s2 >= s1 ? 1 : -1;
  const inward: Vec2 = [dir[0] * fwd, dir[1] * fwd];
  const arrows = flat
    ? []
    : [arrow(f1, inward, style.arrowSize), arrow(f2, [-inward[0], -inward[1]], style.arrowSize)];
  const off = style.textHeight / 2;
  const mid: Vec2 = [(f1[0] + f2[0]) / 2, (f1[1] + f2[1]) / 2];
  return {
    lines,
    arrows,
    text: {
      at: [mid[0] + side * off * nrm[0], mid[1] + side * off * nrm[1]],
      rotation: readable(Math.atan2(dir[1], dir[0])),
      height: style.textHeight,
      value,
    },
  };
}

/**
 * Lays out an angular dimension: an arc about the vertex with extension lines along the rays.
 * @param d - The angular dimension.
 * @param style - The style scaled to metres.
 * @param value - The text value.
 * @returns The display geometry.
 */
function layoutAngular(
  d: Extract<DimensionDef, { kind: "angular" }>,
  style: DimStyle,
  value: string,
): DimDisplay {
  const [vx, vy] = d.vertex;
  const radius = Math.hypot(d.at[0] - vx, d.at[1] - vy);
  const sweepAngle = angularSweep(d);
  const a1 = Math.atan2(d.p1[1] - vy, d.p1[0] - vx);
  const at = (a: number, r: number): Vec2 => [vx + r * Math.cos(a), vy + r * Math.sin(a)];
  const mid = a1 + sweepAngle / 2;
  if (!(radius > 0) || !(sweepAngle > 0)) {
    return {
      lines: [],
      arrows: [],
      text: {
        at: at(mid, radius + style.textHeight / 2),
        rotation: readable(mid + Math.PI / 2),
        height: style.textHeight,
        value,
      },
    };
  }
  const steps = Math.max(2, Math.ceil(sweepAngle / ARC_STEP));
  const arc: Vec2[] = [];
  for (let i = 0; i <= steps; i++) arc.push(at(a1 + (sweepAngle * i) / steps, radius));
  const lines: Vec2[][] = [];
  for (const [p, a] of [
    [d.p1, a1],
    [d.p2, a1 + sweepAngle],
  ] as const) {
    const dp = Math.hypot(p[0] - vx, p[1] - vy);
    const sgn = radius >= dp ? 1 : -1;
    const from = dp + sgn * style.extOffset;
    const to = radius + sgn * style.extBeyond;
    if ((to - from) * sgn > 0) lines.push([at(a, from), at(a, to)]);
  }
  lines.push(arc);
  const tangent = (a: number): Vec2 => [-Math.sin(a), Math.cos(a)];
  const t1 = tangent(a1);
  const t2 = tangent(a1 + sweepAngle);
  return {
    lines,
    arrows: [
      arrow(arc[0] ?? d.p1, t1, style.arrowSize),
      arrow(arc[arc.length - 1] ?? d.p2, [-t2[0], -t2[1]], style.arrowSize),
    ],
    text: {
      at: at(mid, radius + style.textHeight / 2),
      rotation: readable(mid + Math.PI / 2),
      height: style.textHeight,
      value,
    },
  };
}

/**
 * Lays out a radius or diameter dimension.
 * @param d - The radius or diameter dimension.
 * @param style - The style scaled to metres.
 * @param value - The text value.
 * @returns The display geometry.
 */
function layoutRound(
  d: Extract<DimensionDef, { kind: "radius" | "diameter" }>,
  style: DimStyle,
  value: string,
): DimDisplay {
  const u: Vec2 = [Math.cos(d.angle), Math.sin(d.angle)];
  const rim: Vec2 = [d.c[0] + u[0] * d.r, d.c[1] + u[1] * d.r];
  const rotation = readable(d.angle);
  if (d.kind === "radius") {
    const beyond = d.r + style.textHeight;
    const off = style.textHeight / 2;
    return {
      lines: [[d.c, rim]],
      arrows: [arrow(rim, [-u[0], -u[1]], style.arrowSize)],
      text: {
        at: [
          d.c[0] + u[0] * beyond - Math.sin(rotation) * off,
          d.c[1] + u[1] * beyond + Math.cos(rotation) * off,
        ],
        rotation,
        height: style.textHeight,
        value,
      },
    };
  }
  const opp: Vec2 = [d.c[0] - u[0] * d.r, d.c[1] - u[1] * d.r];
  const off = style.textHeight / 2;
  return {
    lines: [[opp, rim]],
    arrows: [arrow(opp, u, style.arrowSize), arrow(rim, [-u[0], -u[1]], style.arrowSize)],
    text: {
      at: [d.c[0] - Math.sin(rotation) * off, d.c[1] + Math.cos(rotation) * off],
      rotation,
      height: style.textHeight,
      value,
    },
  };
}

/**
 * Builds a dimension's display geometry. Arrows always sit inside the dimension line (they
 * are never flipped outside when the extension lines are close together).
 * @param dim - The dimension.
 * @param style - The dimension style, in paper millimetres.
 * @param drawingScale - The scale denominator; paper mm × scale / 1000 gives metres.
 * @returns Lines, filled arrow triangles and the text placement, in drawing metres.
 */
export function dimensionDisplay(
  dim: DimensionDef,
  style: DimStyle,
  drawingScale: number,
): DimDisplay {
  const safeScale = Number.isFinite(drawingScale) && drawingScale > 0 ? drawingScale : 1;
  const k = safeScale / 1000;
  const scaled: DimStyle = {
    textHeight: style.textHeight * k,
    arrowSize: style.arrowSize * k,
    extOffset: style.extOffset * k,
    extBeyond: style.extBeyond * k,
    decimals: style.decimals,
  };
  const value = dimensionText(dim, style);
  switch (dim.kind) {
    case "linear":
      return layoutLinear(
        dim.p1,
        dim.p2,
        dim.at,
        [Math.cos(dim.rotation), Math.sin(dim.rotation)],
        scaled,
        value,
      );
    case "aligned": {
      const len = Math.hypot(dim.p2[0] - dim.p1[0], dim.p2[1] - dim.p1[1]);
      const dir: Vec2 =
        len === 0 ? [1, 0] : [(dim.p2[0] - dim.p1[0]) / len, (dim.p2[1] - dim.p1[1]) / len];
      return layoutLinear(dim.p1, dim.p2, dim.at, dir, scaled, value);
    }
    case "angular":
      return layoutAngular(dim, scaled, value);
    case "radius":
    case "diameter":
      return layoutRound(dim, scaled, value);
  }
}
