/**
 * Segment intersections and point-to-segment constructions (closest point, perpendicular foot,
 * tangent points). Work is done relative to a local origin so results stay accurate at
 * projected (UTM-scale) coordinates.
 * @packageDocumentation
 */

import type { Vec2 } from "../../types";
import { angleOnSeg } from "./arc";
import { EPS, PARALLEL_SIN } from "./eps";
import type { Seg } from "./segments";

/** An arc segment. */
type ArcSeg = Extract<Seg, { kind: "arc" }>;

/**
 * Tells whether a point on an arc's circle lies within its sweep.
 * @param s - The arc segment.
 * @param p - The point.
 * @returns `true` when the point's angle at the centre is on the arc.
 */
function onSweep(s: ArcSeg, p: Vec2): boolean {
  return angleOnSeg(s, Math.atan2(p[1] - s.c[1], p[0] - s.c[0]));
}

/**
 * Shifts a segment by minus an origin.
 * @param s - The segment.
 * @param o - The origin.
 * @returns The segment in coordinates relative to `o`.
 */
function toLocal(s: Seg, o: Vec2): Seg {
  const a: Vec2 = [s.a[0] - o[0], s.a[1] - o[1]];
  const b: Vec2 = [s.b[0] - o[0], s.b[1] - o[1]];
  if (s.kind === "line") return { kind: "line", a, b };
  return { ...s, c: [s.c[0] - o[0], s.c[1] - o[1]], a, b };
}

/**
 * Measures the distance from a point to a segment.
 * @param s - The segment.
 * @param p - The point.
 * @returns The distance.
 */
function distToSeg(s: Seg, p: Vec2): number {
  const q = closestOnSeg(s, p);
  return Math.hypot(q[0] - p[0], q[1] - p[1]);
}

/**
 * Intersects two lines.
 * @param a - The first line.
 * @param b - The second line.
 * @param extA - Whether the first line is infinite.
 * @param extB - Whether the second line is infinite.
 * @returns The crossing point, or none for parallel, degenerate or missing lines.
 */
function lineLine(
  a: Extract<Seg, { kind: "line" }>,
  b: Extract<Seg, { kind: "line" }>,
  extA: boolean,
  extB: boolean,
): Vec2[] {
  const d1x = a.b[0] - a.a[0];
  const d1y = a.b[1] - a.a[1];
  const d2x = b.b[0] - b.a[0];
  const d2y = b.b[1] - b.a[1];
  const l1 = Math.hypot(d1x, d1y);
  const l2 = Math.hypot(d2x, d2y);
  if (l1 <= EPS || l2 <= EPS) return [];
  const denom = d1x * d2y - d1y * d2x;
  if (Math.abs(denom) <= PARALLEL_SIN * l1 * l2) return [];
  const wx = b.a[0] - a.a[0];
  const wy = b.a[1] - a.a[1];
  const t = (wx * d2y - wy * d2x) / denom;
  const u = (wx * d1y - wy * d1x) / denom;
  if (!extA && (t * l1 < -EPS || t * l1 > l1 + EPS)) return [];
  if (!extB && (u * l2 < -EPS || u * l2 > l2 + EPS)) return [];
  return [[a.a[0] + t * d1x, a.a[1] + t * d1y]];
}

/**
 * Intersects a line with an arc. When the line's distance from the centre is within {@link EPS}
 * of the radius it is a tangency: one point, the foot of the perpendicular from the centre
 * projected onto the circle.
 * @param l - The line.
 * @param s - The arc.
 * @param extL - Whether the line is infinite.
 * @param extS - Whether the arc is its full circle.
 * @returns Zero, one or two points.
 */
function lineArc(
  l: Extract<Seg, { kind: "line" }>,
  s: ArcSeg,
  extL: boolean,
  extS: boolean,
): Vec2[] {
  const dx = l.b[0] - l.a[0];
  const dy = l.b[1] - l.a[1];
  const len = Math.hypot(dx, dy);
  if (len <= EPS || s.r <= EPS) return [];
  const ux = dx / len;
  const uy = dy / len;
  const wx = l.a[0] - s.c[0];
  const wy = l.a[1] - s.c[1];
  const s0 = -(wx * ux + wy * uy);
  const h = Math.abs(ux * wy - uy * wx);
  if (h > s.r + EPS) return [];
  const cands: { p: Vec2; along: number }[] = [];
  if (h >= s.r - EPS) {
    // Tangent: the foot of the perpendicular from the centre, projected onto the circle. The
    // sliver between crossings this close strays from the line by at most EPS.
    const fx = wx + s0 * ux;
    const fy = wy + s0 * uy;
    cands.push({ p: [s.c[0] + (fx * s.r) / h, s.c[1] + (fy * s.r) / h], along: s0 });
  } else {
    const k = Math.sqrt((s.r - h) * (s.r + h));
    for (const along of [s0 - k, s0 + k]) {
      cands.push({ p: [l.a[0] + along * ux, l.a[1] + along * uy], along });
    }
  }
  const out: Vec2[] = [];
  for (const { p, along } of cands) {
    if (!extL && (along < -EPS || along > len + EPS)) continue;
    if (!extS && !onSweep(s, p)) continue;
    out.push(p);
  }
  return out;
}

/**
 * Intersects two arcs. When the centre distance is within {@link EPS} of `r1 + r2` or
 * `|r1 − r2|` it is a tangency: one point on the centre line, midway between the two circles'
 * touching points.
 * @param a - The first arc.
 * @param b - The second arc.
 * @param extA - Whether the first arc is its full circle.
 * @param extB - Whether the second arc is its full circle.
 * @returns Zero, one or two points; concentric arcs give none.
 */
function arcArc(a: ArcSeg, b: ArcSeg, extA: boolean, extB: boolean): Vec2[] {
  const dx = b.c[0] - a.c[0];
  const dy = b.c[1] - a.c[1];
  const d = Math.hypot(dx, dy);
  if (d <= EPS || a.r <= EPS || b.r <= EPS) return [];
  const outer = a.r + b.r;
  const inner = Math.abs(a.r - b.r);
  if (d > outer + EPS || d < inner - EPS) return [];
  const ux = dx / d;
  const uy = dy / d;
  const cands: Vec2[] = [];
  const external = Math.abs(d - outer) <= EPS;
  if (external || Math.abs(d - inner) <= EPS) {
    // Tangent: each circle's point on the centre line facing the contact, and their midpoint.
    const sa = external || a.r >= b.r ? 1 : -1;
    const sb = external ? -1 : sa;
    const pa: Vec2 = [a.c[0] + sa * a.r * ux, a.c[1] + sa * a.r * uy];
    const pb: Vec2 = [b.c[0] + sb * b.r * ux, b.c[1] + sb * b.r * uy];
    cands.push([(pa[0] + pb[0]) / 2, (pa[1] + pb[1]) / 2]);
  } else {
    const along = (d * d + (a.r - b.r) * (a.r + b.r)) / (2 * d);
    const h = Math.sqrt(Math.max(0, (a.r - along) * (a.r + along)));
    const bx = a.c[0] + along * ux;
    const by = a.c[1] + along * uy;
    cands.push([bx - h * uy, by + h * ux], [bx + h * uy, by - h * ux]);
  }
  return cands.filter((p) => (extA || onSweep(a, p)) && (extB || onSweep(b, p)));
}

/**
 * Intersects two segments.
 * @param a - The first segment.
 * @param b - The second segment.
 * @param extend - Which segments to extend: an extended line is infinite and an extended arc is
 *   its full circle (for trim and extend). Defaults to neither.
 * @returns The intersection points, each within {@link EPS} of every segment not extended.
 *   Parallel, collinear, concentric and zero-length cases give none; a tangency gives one point.
 */
export function intersectSegs(a: Seg, b: Seg, extend?: { a: boolean; b: boolean }): Vec2[] {
  const extA = extend?.a ?? false;
  const extB = extend?.b ?? false;
  const o = a.a;
  const la = toLocal(a, o);
  const lb = toLocal(b, o);
  let local: Vec2[];
  if (la.kind === "line") {
    local = lb.kind === "line" ? lineLine(la, lb, extA, extB) : lineArc(la, lb, extA, extB);
  } else {
    local = lb.kind === "line" ? lineArc(lb, la, extB, extA) : arcArc(la, lb, extA, extB);
  }
  const out: Vec2[] = [];
  for (const p of local) {
    // Ill-conditioned (near-parallel) cases can land off a segment: drop those points.
    if (!extA && distToSeg(la, p) > EPS) continue;
    if (!extB && distToSeg(lb, p) > EPS) continue;
    out.push([p[0] + o[0], p[1] + o[1]]);
  }
  return out;
}

/**
 * Finds the point on a segment closest to a given point.
 * @param s - The segment.
 * @param p - The point.
 * @returns The closest point; an arc's centre gives the arc's start point.
 */
export function closestOnSeg(s: Seg, p: Vec2): Vec2 {
  if (s.kind === "line") {
    const dx = s.b[0] - s.a[0];
    const dy = s.b[1] - s.a[1];
    const len2 = dx * dx + dy * dy;
    if (len2 === 0) return s.a;
    const t = ((p[0] - s.a[0]) * dx + (p[1] - s.a[1]) * dy) / len2;
    if (t <= 0) return s.a;
    if (t >= 1) return s.b;
    return [s.a[0] + t * dx, s.a[1] + t * dy];
  }
  const vx = p[0] - s.c[0];
  const vy = p[1] - s.c[1];
  const d = Math.hypot(vx, vy);
  if (d === 0) return s.a;
  if (angleOnSeg(s, Math.atan2(vy, vx))) return [s.c[0] + (vx * s.r) / d, s.c[1] + (vy * s.r) / d];
  const da = Math.hypot(p[0] - s.a[0], p[1] - s.a[1]);
  const db = Math.hypot(p[0] - s.b[0], p[1] - s.b[1]);
  return da <= db ? s.a : s.b;
}

/**
 * Finds the foot of the perpendicular dropped from a point onto a segment.
 * @param s - The segment.
 * @param from - The point.
 * @returns The foot: on a line its orthogonal projection, on an arc the nearer of the two
 *   radial points that lies on the sweep; `null` when the foot is off the segment (beyond
 *   {@link EPS}), the line has zero length or `from` is the arc's centre.
 */
export function perpendicularFoot(s: Seg, from: Vec2): Vec2 | null {
  if (s.kind === "line") {
    const dx = s.b[0] - s.a[0];
    const dy = s.b[1] - s.a[1];
    const len = Math.hypot(dx, dy);
    if (len <= EPS) return null;
    const along = ((from[0] - s.a[0]) * dx + (from[1] - s.a[1]) * dy) / len;
    if (along < -EPS || along > len + EPS) return null;
    const t = along / len;
    return [s.a[0] + t * dx, s.a[1] + t * dy];
  }
  const vx = from[0] - s.c[0];
  const vy = from[1] - s.c[1];
  const d = Math.hypot(vx, vy);
  if (d <= EPS) return null;
  const k = s.r / d;
  for (const sign of [1, -1]) {
    const p: Vec2 = [s.c[0] + sign * vx * k, s.c[1] + sign * vy * k];
    if (onSweep(s, p)) return p;
  }
  return null;
}

/**
 * Finds the points where lines from a point touch an arc tangentially.
 * @param s - The arc segment.
 * @param from - The point the tangent lines pass through.
 * @returns The tangent points on the arc's sweep: two from outside the circle (fewer when the
 *   sweep excludes some), one when `from` is on the circle (within {@link EPS}), none inside.
 */
export function tangentPoints(s: ArcSeg, from: Vec2): Vec2[] {
  const vx = from[0] - s.c[0];
  const vy = from[1] - s.c[1];
  const d = Math.hypot(vx, vy);
  if (d <= EPS || d < s.r - EPS) return [];
  const ux = vx / d;
  const uy = vy / d;
  const cands: Vec2[] = [];
  if (d <= s.r + EPS) {
    cands.push([s.c[0] + ux * s.r, s.c[1] + uy * s.r]);
  } else {
    const along = (s.r * s.r) / d;
    const h = (s.r * Math.sqrt((d - s.r) * (d + s.r))) / d;
    const bx = s.c[0] + along * ux;
    const by = s.c[1] + along * uy;
    cands.push([bx - h * uy, by + h * ux], [bx + h * uy, by - h * ux]);
  }
  return cands.filter((p) => onSweep(s, p));
}
