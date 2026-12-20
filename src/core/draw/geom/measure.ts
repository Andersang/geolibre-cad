/**
 * Measurement: lengths, enclosed areas and bounding boxes, exact for arcs.
 * @packageDocumentation
 */

import type { Vec2 } from "../../types";
import { DrawOpError } from "../errors";
import type { DrawEntity } from "../types";
import { arcQuadrants, sweep } from "./arc";
import { entitySegments, segEnd, segStart, type Seg } from "./segments";

/**
 * Gives an arc segment's sweep, signed positive for counter-clockwise.
 * @param s - The arc segment.
 * @returns The signed sweep in radians.
 */
function signedSweep(s: Extract<Seg, { kind: "arc" }>): number {
  return s.ccw ? sweep(s.start, s.end) : -sweep(s.end, s.start);
}

/**
 * Measures a segment's length.
 * @param s - The segment.
 * @returns The length in metres.
 */
export function segLength(s: Seg): number {
  if (s.kind === "line") return Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1]);
  return s.r * Math.abs(signedSweep(s));
}

/**
 * Measures an entity's length (a circle's circumference, a polyline's total length).
 * @param e - The entity.
 * @returns The length in metres; 0 for text and dimensions.
 */
export function entityLength(e: DrawEntity): number {
  let total = 0;
  for (const s of entitySegments(e)) total += segLength(s);
  return total;
}

/**
 * Computes the area enclosed by a closed chain of segments, exactly for arcs: the shoelace
 * term of each chord plus the circular segment between chord and arc.
 * @param segs - A closed, contiguous chain of segments.
 * @returns The signed area in m², positive when the chain runs counter-clockwise; 0 when empty.
 */
export function closedArea(segs: readonly Seg[]): number {
  const first = segs[0];
  if (!first) return 0;
  // Work relative to the first point so large projected coordinates do not cancel.
  const [ox, oy] = segStart(first);
  let twice = 0;
  for (const s of segs) {
    const p = segStart(s);
    const q = segEnd(s);
    twice += (p[0] - ox) * (q[1] - oy) - (q[0] - ox) * (p[1] - oy);
    if (s.kind === "arc") {
      const phi = signedSweep(s);
      twice += s.r * s.r * (phi - Math.sin(phi));
    }
  }
  return twice / 2;
}

/**
 * Computes a segment's bounding box.
 * @param s - The segment.
 * @returns The bounds; an arc's include the quadrant points on its sweep.
 */
export function segBounds(s: Seg): { minX: number; minY: number; maxX: number; maxY: number } {
  const box = {
    minX: Math.min(s.a[0], s.b[0]),
    minY: Math.min(s.a[1], s.b[1]),
    maxX: Math.max(s.a[0], s.b[0]),
    maxY: Math.max(s.a[1], s.b[1]),
  };
  if (s.kind === "line") return box;
  for (const [x, y] of arcQuadrants(s)) {
    box.minX = Math.min(box.minX, x);
    box.minY = Math.min(box.minY, y);
    box.maxX = Math.max(box.maxX, x);
    box.maxY = Math.max(box.maxY, y);
  }
  return box;
}

/** A growing axis-aligned box. */
class Box {
  public minX = Infinity;
  public minY = Infinity;
  public maxX = -Infinity;
  public maxY = -Infinity;

  /**
   * Extends the box to include a point.
   * @param p - The point.
   */
  public add(p: Vec2): void {
    this.minX = Math.min(this.minX, p[0]);
    this.minY = Math.min(this.minY, p[1]);
    this.maxX = Math.max(this.maxX, p[0]);
    this.maxY = Math.max(this.maxY, p[1]);
  }

  /**
   * Extends the box to include a segment, using the quadrant points an arc passes.
   * @param s - The segment.
   */
  public addSeg(s: Seg): void {
    this.add(segStart(s));
    this.add(segEnd(s));
    if (s.kind === "line") return;
    for (const q of arcQuadrants(s)) this.add(q);
  }
}

/**
 * Computes an entity's axis-aligned bounding box, exactly for arcs. Text is bounded by its
 * insertion point and dimensions by their definition points.
 * @param e - The entity.
 * @returns The minimum and maximum corners.
 * @throws {@link DrawOpError} When the entity has no geometry (a polyline without vertices).
 */
export function entityBounds(e: DrawEntity): { min: Vec2; max: Vec2 } {
  const box = new Box();
  if (e.type === "text") {
    box.add(e.at);
  } else if (e.type === "dimension") {
    const d = e.dim;
    switch (d.kind) {
      case "radius":
      case "diameter": {
        const u: Vec2 = [Math.cos(d.angle) * d.r, Math.sin(d.angle) * d.r];
        box.add(d.c);
        box.add([d.c[0] + u[0], d.c[1] + u[1]]);
        if (d.kind === "diameter") box.add([d.c[0] - u[0], d.c[1] - u[1]]);
        break;
      }
      case "angular":
        box.add(d.vertex);
        box.add(d.p1);
        box.add(d.p2);
        box.add(d.at);
        break;
      case "linear":
      case "aligned":
        box.add(d.p1);
        box.add(d.p2);
        box.add(d.at);
        break;
    }
  } else {
    for (const s of entitySegments(e)) box.addSeg(s);
  }
  if (box.minX > box.maxX) throw new DrawOpError("The entity has no geometry.");
  return { min: [box.minX, box.minY], max: [box.maxX, box.maxY] };
}
