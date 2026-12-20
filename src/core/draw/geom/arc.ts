/**
 * Arc helpers: bulge conversion, three-point arcs and angular ranges.
 * @packageDocumentation
 */

import type { Vec2 } from "../../types";
import { DrawOpError } from "../errors";
import { normAngle } from "./angle";
import { EPS } from "./eps";
import type { Seg } from "./segments";

const TWO_PI = Math.PI * 2;

/** An arc segment. */
type ArcSeg = Extract<Seg, { kind: "arc" }>;

/**
 * Measures the counter-clockwise sweep from one angle to another.
 * @param start - The start angle in radians.
 * @param end - The end angle in radians.
 * @returns The sweep in `(0, 2π]`; equal angles give a full turn.
 */
export function sweep(start: number, end: number): number {
  const d = normAngle(end - start);
  return d === 0 ? TWO_PI : d;
}

/**
 * Tells whether an angle lies on a counter-clockwise arc, allowing {@link EPS} metres along the
 * arc past either end (an angular slack of `min(EPS / r, π)`).
 * @param a - The angle to test, in radians.
 * @param start - The arc's start angle.
 * @param end - The arc's end angle.
 * @param r - The arc's radius in metres, which turns the length tolerance into an angle.
 * @returns `true` when `a` lies between `start` and `end` going counter-clockwise.
 */
export function angleOnArc(a: number, start: number, end: number, r: number): boolean {
  const tol = r > 0 ? Math.min(EPS / r, Math.PI) : Math.PI;
  const off = normAngle(a - start);
  return off <= sweep(start, end) + tol || off >= TWO_PI - tol;
}

/**
 * Tells whether a sweep from one angle to another is a full turn.
 * @param start - The start angle in radians.
 * @param end - The end angle in radians.
 * @returns `true` when the angles coincide modulo 2π (as for a circle's 0 to 2π).
 */
export function isFullTurn(start: number, end: number): boolean {
  return sweep(start, end) === TWO_PI;
}

/**
 * Tells whether an angle lies within an arc segment's sweep, in the arc's own direction.
 * @param s - The arc segment.
 * @param angle - The angle in radians, measured at the arc's centre.
 * @returns `true` when the angle is on the arc, allowing {@link EPS} metres past either end.
 */
export function angleOnSeg(s: ArcSeg, angle: number): boolean {
  return s.ccw ? angleOnArc(angle, s.start, s.end, s.r) : angleOnArc(angle, s.end, s.start, s.r);
}

/**
 * Gives an arc's quadrant points (at 0, π/2, π and 3π/2) that lie on its sweep.
 * @param s - The arc segment.
 * @returns The quadrant points in that angular order, computed without trigonometry.
 */
export function arcQuadrants(s: ArcSeg): Vec2[] {
  const [cx, cy] = s.c;
  const all: [number, Vec2][] = [
    [0, [cx + s.r, cy]],
    [Math.PI / 2, [cx, cy + s.r]],
    [Math.PI, [cx - s.r, cy]],
    [(3 * Math.PI) / 2, [cx, cy - s.r]],
  ];
  const out: Vec2[] = [];
  for (const [angle, p] of all) if (angleOnSeg(s, angle)) out.push(p);
  return out;
}

/**
 * Converts a polyline bulge segment to a segment.
 * @param p1 - The segment's start point.
 * @param p2 - The segment's end point.
 * @param bulge - `tan(θ/4)` of the included angle θ; positive runs counter-clockwise.
 * @returns A line when the sagitta `|bulge|·chord/2` is within {@link EPS}, otherwise an arc
 *   whose exact end points are `p1` and `p2`.
 */
export function bulgeToArc(p1: Vec2, p2: Vec2, bulge: number): Seg {
  const dx = p2[0] - p1[0];
  const dy = p2[1] - p1[1];
  const d = Math.hypot(dx, dy);
  // |bulge|·d/2 is the arc's sagitta for small bulges: within EPS it is a line.
  if ((Math.abs(bulge) * d) / 2 <= EPS) return { kind: "line", a: p1, b: p2 };
  // Signed distance from the chord midpoint to the centre, along the chord's left normal.
  const b2 = bulge * bulge;
  if (!Number.isFinite(b2)) return { kind: "line", a: p1, b: p2 };
  const off = (1 - b2) / (4 * bulge);
  const c: Vec2 = [(p1[0] + p2[0]) / 2 - dy * off, (p1[1] + p2[1]) / 2 + dx * off];
  const r = (d * (1 + b2)) / (4 * Math.abs(bulge));
  if (!Number.isFinite(c[0]) || !Number.isFinite(c[1]) || !Number.isFinite(r) || r <= 0) {
    return { kind: "line", a: p1, b: p2 };
  }
  return {
    kind: "arc",
    c,
    r,
    start: normAngle(Math.atan2(p1[1] - c[1], p1[0] - c[0])),
    end: normAngle(Math.atan2(p2[1] - c[1], p2[0] - c[0])),
    ccw: bulge > 0,
    a: p1,
    b: p2,
  };
}

/**
 * Converts an arc segment to its polyline bulge.
 * @param s - The arc segment.
 * @returns `tan(θ/4)` of the arc's sweep θ, negative for a clockwise arc.
 */
export function arcToBulge(s: ArcSeg): number {
  const theta = s.ccw ? sweep(s.start, s.end) : sweep(s.end, s.start);
  const b = Math.tan(theta / 4);
  return s.ccw ? b : -b;
}

/**
 * Builds the arc that starts at one point, passes through a second and ends at a third.
 * @param p1 - The start point.
 * @param p2 - A point on the arc between the ends.
 * @param p3 - The end point.
 * @returns The arc, counter-clockwise when the points turn left, with exact ends `p1` and `p3`.
 * @throws {@link DrawOpError} When the points are (within {@link EPS}) in a line.
 */
export function arcFrom3Points(p1: Vec2, p2: Vec2, p3: Vec2): ArcSeg {
  const bx = p2[0] - p1[0];
  const by = p2[1] - p1[1];
  const cx = p3[0] - p1[0];
  const cy = p3[1] - p1[1];
  const cross = bx * cy - by * cx;
  const base = Math.hypot(cx, cy);
  if (base <= EPS || Math.abs(cross) / base <= EPS) {
    throw new DrawOpError("The three points are in a line.");
  }
  const b2 = bx * bx + by * by;
  const c2 = cx * cx + cy * cy;
  const ux = (cy * b2 - by * c2) / (2 * cross);
  const uy = (bx * c2 - cx * b2) / (2 * cross);
  const c: Vec2 = [p1[0] + ux, p1[1] + uy];
  return {
    kind: "arc",
    c,
    r: Math.hypot(ux, uy),
    start: normAngle(Math.atan2(-uy, -ux)),
    end: normAngle(Math.atan2(p3[1] - c[1], p3[0] - c[0])),
    ccw: cross > 0,
    a: p1,
    b: p3,
  };
}
