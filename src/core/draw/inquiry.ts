/**
 * Inquiry: distance, area and perimeter.
 * @packageDocumentation
 */

import type { Vec2 } from "../types";
import { DrawOpError } from "./errors";
import { closedArea, segLength } from "./geom/measure";
import { entitySegments, loopSegments, type Seg } from "./geom/segments";
import type { DrawEntity } from "./types";

/**
 * Measures the straight-line distance between two points.
 * @param p - The first point.
 * @param q - The second point.
 * @returns The distance in metres.
 */
export function distance(p: Vec2, q: Vec2): number {
  return Math.hypot(q[0] - p[0], q[1] - p[1]);
}

/**
 * Measures the area and perimeter of a closed chain of segments, arcs exactly.
 * @param segs - The segments, end to end, the last ending where the first starts.
 * @returns The area in m² (absolute value, whatever the winding) and the perimeter in metres.
 */
export function ringAreaPerimeter(segs: readonly Seg[]): { area: number; perimeter: number } {
  let perimeter = 0;
  for (const s of segs) perimeter += segLength(s);
  return { area: Math.abs(closedArea(segs)), perimeter };
}

/**
 * Measures the area and perimeter of a closed polyline (bulges included) or a circle.
 * @param e - The entity.
 * @returns The area in m² (absolute value, whatever the winding) and the perimeter in metres.
 * @throws {@link DrawOpError} When the entity is neither a closed polyline nor a circle.
 */
export function areaPerimeter(e: DrawEntity): { area: number; perimeter: number } {
  if (e.type === "circle") {
    return { area: Math.PI * e.r * e.r, perimeter: 2 * Math.PI * e.r };
  }
  if (e.type === "polyline" && e.closed) return ringAreaPerimeter(entitySegments(e));
  if (e.type === "hatch") {
    const outer = e.loops[0];
    if (!outer) return { area: 0, perimeter: 0 };
    let { area, perimeter } = ringAreaPerimeter(loopSegments(outer));
    for (const hole of e.loops.slice(1)) {
      const m = ringAreaPerimeter(loopSegments(hole));
      area -= m.area;
      perimeter += m.perimeter;
    }
    return { area: Math.max(0, area), perimeter };
  }
  throw new DrawOpError("Area needs a closed polyline, circle or hatch.");
}
