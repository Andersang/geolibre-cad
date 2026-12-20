/**
 * Dense sampling of drawing entities and distances to sampled paths, for comparing imported
 * geometry with ezdxf's flattening.
 * @packageDocumentation
 */

import type { DrawEntity } from "../../src/core/draw/types";
import type { Vec2 } from "../../src/core/types";

/** Points sampled per arc or bulged segment. */
const STEPS = 720;

/**
 * Samples a counter-clockwise arc.
 * @param c - The centre.
 * @param r - The radius.
 * @param start - The start angle in radians.
 * @param sweep - The counter-clockwise (positive) or clockwise (negative) sweep.
 * @param out - Receives the points.
 */
function arcPoints(c: Vec2, r: number, start: number, sweep: number, out: Vec2[]): void {
  for (let i = 0; i <= STEPS; i++) {
    const a = start + (sweep * i) / STEPS;
    out.push([c[0] + r * Math.cos(a), c[1] + r * Math.sin(a)]);
  }
}

/**
 * Samples a polyline segment with a bulge.
 * @param p - The start.
 * @param q - The end.
 * @param bulge - The bulge.
 * @param out - Receives the points.
 */
function bulgePoints(p: Vec2, q: Vec2, bulge: number, out: Vec2[]): void {
  if (bulge === 0) {
    out.push(p, q);
    return;
  }
  const dx = q[0] - p[0];
  const dy = q[1] - p[1];
  const off = (1 - bulge * bulge) / (4 * bulge);
  const c: Vec2 = [(p[0] + q[0]) / 2 - dy * off, (p[1] + q[1]) / 2 + dx * off];
  const r = Math.hypot(p[0] - c[0], p[1] - c[1]);
  arcPoints(c, r, Math.atan2(p[1] - c[1], p[0] - c[0]), 4 * Math.atan(bulge), out);
}

/**
 * Samples an entity's geometry densely.
 * @param e - The entity.
 * @returns The points (none for text and dimensions).
 */
export function sampleEntity(e: DrawEntity): Vec2[] {
  const out: Vec2[] = [];
  switch (e.type) {
    case "line":
      out.push(e.a, e.b);
      break;
    case "arc": {
      let sweep = e.end - e.start;
      while (sweep <= 0) sweep += 2 * Math.PI;
      arcPoints(e.c, e.r, e.start, sweep, out);
      break;
    }
    case "circle":
      arcPoints(e.c, e.r, 0, 2 * Math.PI, out);
      break;
    case "polyline": {
      const v = e.vertices;
      const n = e.closed ? v.length : v.length - 1;
      for (let i = 0; i < n; i++) {
        const a = v[i];
        const b = v[(i + 1) % v.length];
        if (a && b) bulgePoints(a.p, b.p, a.bulge, out);
      }
      break;
    }
    default:
      break;
  }
  return out;
}

/**
 * Gives the distance from a point to the nearest of several paths.
 * @param p - The point.
 * @param paths - The paths; a one-point path is a point.
 * @returns The distance.
 */
export function distanceToPaths(p: Vec2, paths: readonly (readonly Vec2[])[]): number {
  let best = Infinity;
  for (const path of paths) {
    const first = path[0];
    if (path.length === 1 && first)
      best = Math.min(best, Math.hypot(p[0] - first[0], p[1] - first[1]));
    for (let i = 0; i + 1 < path.length; i++) {
      const a = path[i];
      const b = path[i + 1];
      if (!a || !b) continue;
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const len2 = dx * dx + dy * dy;
      const t =
        len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2));
      best = Math.min(best, Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy));
    }
  }
  return best;
}
