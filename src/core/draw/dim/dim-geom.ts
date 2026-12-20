/**
 * Pure geometry helpers for placing and solving linear and angular dimensions.
 * @packageDocumentation
 */

import type { Vec2 } from "../../types";
import { DrawOpError } from "../errors";
import { normAngle } from "../geom/angle";
import { EPS, nearPt } from "../geom/eps";
import type { Seg } from "../geom/segments";
import type { DimensionDef } from "../types";

/** A line segment. */
export type LineSeg = Extract<Seg, { kind: "line" }>;

/**
 * Gives the counter-clockwise direction from one point to another.
 * @param from - The origin point.
 * @param to - The target point.
 * @returns The angle in `[0, 2π)`.
 */
export function angleTo(from: Vec2, to: Vec2): number {
  return normAngle(Math.atan2(to[1] - from[1], to[0] - from[0]));
}

/**
 * Chooses a linear dimension's direction from where its dimension line goes (AutoCAD's rule):
 * beside the points' box it is vertical, above or below it horizontal; otherwise along the
 * larger extent.
 * @param p1 - The first point.
 * @param p2 - The second point.
 * @param at - The dimension line location.
 * @returns `0` (horizontal) or `π/2` (vertical).
 */
export function autoRotation(p1: Vec2, p2: Vec2, at: Vec2): number {
  const outside = (v: number, a: number, b: number): number =>
    Math.max(0, Math.min(a, b) - v, v - Math.max(a, b));
  const besideBy = outside(at[0], p1[0], p2[0]);
  const aboveBy = outside(at[1], p1[1], p2[1]);
  if (besideBy !== aboveBy) return besideBy > aboveBy ? Math.PI / 2 : 0;
  return Math.abs(p2[0] - p1[0]) >= Math.abs(p2[1] - p1[1]) ? 0 : Math.PI / 2;
}

/**
 * Finds where two lines, extended, cross.
 * @param a - The first line.
 * @param b - The second line.
 * @returns The intersection point.
 * @throws DrawOpError When the lines are parallel.
 */
export function crossing(a: LineSeg, b: LineSeg): Vec2 {
  const d1: Vec2 = [a.b[0] - a.a[0], a.b[1] - a.a[1]];
  const d2: Vec2 = [b.b[0] - b.a[0], b.b[1] - b.a[1]];
  const cross = d1[0] * d2[1] - d1[1] * d2[0];
  if (Math.abs(cross) <= EPS * Math.hypot(d1[0], d1[1]) * Math.hypot(d2[0], d2[1])) {
    throw new DrawOpError("The lines are parallel.");
  }
  const t = ((b.a[0] - a.a[0]) * d2[1] - (b.a[1] - a.a[1]) * d2[0]) / cross;
  if (t === 0) return a.a;
  if (t === 1) return a.b;
  return [a.a[0] + t * d1[0], a.a[1] + t * d1[1]];
}

/**
 * Gives a point on a ray from the vertex along a line: the line's end point farthest along it,
 * or, when the line does not reach out that way, the point at a given fallback distance.
 * @param vertex - The vertex.
 * @param dir - The ray's unit direction.
 * @param line - The line on the ray.
 * @param fallback - Distance used when the line does not extend along the ray.
 * @returns The point on the ray.
 */
export function rayPoint(vertex: Vec2, dir: Vec2, line: LineSeg, fallback: number): Vec2 {
  let best: Vec2 | null = null;
  let bestT = EPS;
  for (const e of [line.a, line.b]) {
    const t = (e[0] - vertex[0]) * dir[0] + (e[1] - vertex[1]) * dir[1];
    if (t > bestT) {
      best = e;
      bestT = t;
    }
  }
  return best ?? [vertex[0] + dir[0] * fallback, vertex[1] + dir[1] * fallback];
}

/**
 * Builds the angular dimension between two lines in the sector that holds the arc location;
 * the sweep runs counter-clockwise from the sector's first ray to its second.
 * @param l1 - The first line.
 * @param l2 - The second line.
 * @param at - The arc location.
 * @returns The angular dimension definition.
 * @throws DrawOpError When the lines are parallel or the location is on the vertex.
 */
export function linesAngle(l1: LineSeg, l2: LineSeg, at: Vec2): DimensionDef {
  const vertex = crossing(l1, l2);
  const reach = Math.hypot(at[0] - vertex[0], at[1] - vertex[1]);
  if (reach === 0) throw new DrawOpError("The arc location is on the vertex.");
  const rays: { angle: number; dir: Vec2; line: LineSeg }[] = [];
  for (const line of [l1, l2]) {
    const dx = line.b[0] - line.a[0];
    const dy = line.b[1] - line.a[1];
    const length = Math.hypot(dx, dy);
    for (const sign of [1, -1]) {
      const dir: Vec2 = [(sign * dx) / length, (sign * dy) / length];
      rays.push({ angle: normAngle(Math.atan2(dir[1], dir[0])), dir, line });
    }
  }
  rays.sort((a, b) => a.angle - b.angle);
  const offset = angleTo(vertex, at);
  let from = rays[rays.length - 1];
  let to = rays[0];
  for (let i = 0; i + 1 < rays.length; i++) {
    const a = rays[i];
    const b = rays[i + 1];
    if (a && b && offset >= a.angle && offset < b.angle) {
      from = a;
      to = b;
    }
  }
  if (!from || !to) throw new DrawOpError("Invalid input.");
  return {
    kind: "angular",
    vertex,
    p1: rayPoint(vertex, from.dir, from.line, reach),
    p2: rayPoint(vertex, to.dir, to.line, reach),
    at,
    text: null,
  };
}

/**
 * Tells whether two points lie on the same ray from a vertex.
 * @param vertex - The vertex.
 * @param a - The first point, distinct from the vertex.
 * @param b - The second point, distinct from the vertex.
 * @returns `true` when the directions differ by at most `EPS` at the nearer point.
 */
export function sameRay(vertex: Vec2, a: Vec2, b: Vec2): boolean {
  const ax = a[0] - vertex[0];
  const ay = a[1] - vertex[1];
  const bx = b[0] - vertex[0];
  const by = b[1] - vertex[1];
  const la = Math.hypot(ax, ay);
  const lb = Math.hypot(bx, by);
  const sine = (ax * by - ay * bx) / (la * lb);
  return ax * bx + ay * by > 0 && Math.abs(sine) * Math.min(la, lb) <= EPS;
}

/**
 * Builds the angular dimension from a vertex and two points, on the side of the arc location.
 * @param vertex - The vertex.
 * @param e1 - A point on the first ray.
 * @param e2 - A point on the second ray.
 * @param at - The arc location.
 * @returns The angular dimension definition.
 * @throws DrawOpError When `at` coincides with `vertex`.
 */
export function pointsAngle(vertex: Vec2, e1: Vec2, e2: Vec2, at: Vec2): DimensionDef {
  if (nearPt(at, vertex)) throw new DrawOpError("Pick a point away from the vertex.");
  const a1 = angleTo(vertex, e1);
  const inside = normAngle(angleTo(vertex, at) - a1) <= normAngle(angleTo(vertex, e2) - a1);
  const [p1, p2] = inside ? [e1, e2] : [e2, e1];
  return { kind: "angular", vertex, p1, p2, at, text: null };
}
