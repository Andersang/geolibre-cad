/**
 * Sampling of the curves the drawing model cannot hold (ellipses and NURBS splines) into points
 * within a chord tolerance.
 * @packageDocumentation
 */

import type { Vec2 } from "../types";

const TWO_PI = 2 * Math.PI;

/** Most points of one sampled curve. */
const MAX_CURVE_POINTS = 4096;

/** An elliptical arc as DXF stores it. */
export interface EllipseDef {
  /** The centre. */
  center: Vec2;
  /** The major axis end point, relative to the centre. */
  major: Vec2;
  /** Minor to major axis ratio; negative when the minor axis turns clockwise (extrusion −Z). */
  ratio: number;
  /** Start parameter in radians. */
  start: number;
  /** End parameter in radians. */
  end: number;
}

/** A NURBS curve in the plane. */
export interface NurbsDef {
  degree: number;
  knots: readonly number[];
  ctrl: readonly Vec2[];
  /** One weight per control point, or empty for a non-rational curve. */
  weights: readonly number[];
}

/**
 * Samples an ellipse within the chord tolerance.
 * @param el - The ellipse.
 * @param tol - The chord tolerance.
 * @returns The points (the exact start and end points for an arc, no repeated point for a full
 *   ellipse) and whether the ellipse is closed.
 */
export function ellipsePoints(el: EllipseDef, tol: number): { pts: Vec2[]; closed: boolean } {
  const [cx, cy] = el.center;
  const [mx, my] = el.major;
  let span = el.end - el.start;
  while (span <= 0) span += TWO_PI;
  if (span > TWO_PI) span = TWO_PI;
  const closed = Math.abs(span - TWO_PI) < 1e-12;
  const radius = Math.hypot(mx, my);
  const safeTol = tol > 0 ? tol : 1e-6;
  const step = 4 * Math.asin(Math.min(1, Math.sqrt(safeTol / (2 * Math.max(radius, safeTol)))));
  const n = Math.min(MAX_CURVE_POINTS - 1, Math.max(8, Math.ceil(span / step)));
  const pts: Vec2[] = [];
  const last = closed ? n - 1 : n;
  for (let i = 0; i <= last; i++) {
    const t = i === n ? el.end : el.start + (span * i) / n;
    const cos = Math.cos(t);
    const sin = Math.sin(t);
    pts.push([cx + cos * mx - sin * el.ratio * my, cy + cos * my + sin * el.ratio * mx]);
  }
  return { pts, closed };
}

/**
 * Evaluates a NURBS curve by de Boor's algorithm.
 * @param s - The curve.
 * @param u - The parameter, within the curve's domain.
 * @returns The point.
 */
function nurbsAt(s: NurbsDef, u: number): Vec2 {
  const p = s.degree;
  const n = s.ctrl.length;
  let k = p;
  while (k < n - 1 && u >= (s.knots[k + 1] ?? Infinity)) k++;
  const dx: number[] = [];
  const dy: number[] = [];
  const dw: number[] = [];
  for (let j = 0; j <= p; j++) {
    const c = s.ctrl[j + k - p] ?? [0, 0];
    const w = s.weights[j + k - p] ?? 1;
    dx.push(c[0] * w);
    dy.push(c[1] * w);
    dw.push(w);
  }
  for (let r = 1; r <= p; r++) {
    for (let j = p; j >= r; j--) {
      const lo = s.knots[j + k - p] ?? 0;
      const hi = s.knots[j + 1 + k - r] ?? 0;
      const alpha = hi === lo ? 0 : (u - lo) / (hi - lo);
      dx[j] = (1 - alpha) * (dx[j - 1] ?? 0) + alpha * (dx[j] ?? 0);
      dy[j] = (1 - alpha) * (dy[j - 1] ?? 0) + alpha * (dy[j] ?? 0);
      dw[j] = (1 - alpha) * (dw[j - 1] ?? 0) + alpha * (dw[j] ?? 0);
    }
  }
  const w = dw[p] ?? 1;
  return [(dx[p] ?? 0) / w, (dy[p] ?? 0) / w];
}

/**
 * Samples a curve between two parameters, halving until the midpoint lies within the tolerance
 * of the chord; the start point is assumed already in `out`.
 * @param f - The curve.
 * @param u0 - The start parameter.
 * @param p0 - The start point.
 * @param u1 - The end parameter.
 * @param p1 - The end point.
 * @param tol - The chord tolerance.
 * @param depth - The remaining halvings.
 * @param out - Receives the points after `p0`, ending with `p1`.
 */
function sampleCurve(
  f: (u: number) => Vec2,
  u0: number,
  p0: Vec2,
  u1: number,
  p1: Vec2,
  tol: number,
  depth: number,
  out: Vec2[],
): void {
  const um = (u0 + u1) / 2;
  const pm = f(um);
  const dx = p1[0] - p0[0];
  const dy = p1[1] - p0[1];
  const len = Math.hypot(dx, dy);
  const off =
    len === 0
      ? Math.hypot(pm[0] - p0[0], pm[1] - p0[1])
      : Math.abs((pm[0] - p0[0]) * dy - (pm[1] - p0[1]) * dx) / len;
  // At least four halvings per knot span, so a midpoint check cannot miss an inflection.
  if (depth > 0 && (off > tol || depth > 8) && out.length < MAX_CURVE_POINTS) {
    sampleCurve(f, u0, p0, um, pm, tol, depth - 1, out);
    sampleCurve(f, um, pm, u1, p1, tol, depth - 1, out);
  } else {
    out.push(p1);
  }
}

/**
 * Tells whether a NURBS definition is complete: enough control points for its degree, and
 * `controls + degree + 1` knots.
 * @param s - The curve.
 * @returns `true` when the curve can be evaluated.
 */
export function isValidNurbs(s: NurbsDef): boolean {
  const n = s.ctrl.length;
  return s.degree >= 1 && n > s.degree && s.knots.length === n + s.degree + 1;
}

/**
 * Samples a NURBS curve within the chord tolerance, span by span between distinct knots.
 * @param s - The curve; must satisfy {@link isValidNurbs}.
 * @param tol - The chord tolerance.
 * @returns The points from the start to the end of the curve's domain.
 */
export function nurbsPoints(s: NurbsDef, tol: number): Vec2[] {
  const n = s.ctrl.length;
  const curve: NurbsDef =
    s.weights.length === n ? s : { degree: s.degree, knots: s.knots, ctrl: s.ctrl, weights: [] };
  const f = (u: number): Vec2 => nurbsAt(curve, u);
  const lo = s.knots[s.degree] ?? 0;
  const hi = s.knots[n] ?? 1;
  const out: Vec2[] = [f(lo)];
  let u0 = lo;
  for (let i = s.degree + 1; i <= n; i++) {
    const u1 = s.knots[i] ?? hi;
    if (u1 <= u0) continue;
    const p0 = out[out.length - 1] ?? f(u0);
    sampleCurve(f, u0, p0, u1, f(u1), tol, 12, out);
    u0 = u1;
  }
  return out;
}
