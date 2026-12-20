/**
 * Offset of drawing entities: parallel copies of lines, arcs, circles and polylines at a
 * distance towards a picked side, or through a point. Polylines get square (mitred) corners;
 * the chain work is in `geom/offset-chain`.
 * @packageDocumentation
 */

import type { Vec2 } from "../../types";
import { DrawOpError } from "../errors";
import { EPS, nearPt } from "../geom/eps";
import { closestOnSeg } from "../geom/intersect";
import { segLength } from "../geom/measure";
import { offsetSegments } from "../geom/offset-chain";
import { sideAt } from "../geom/offset-cleanup";
import type { Seg } from "../geom/segments";
import { entitySegments, segmentsToPolyline } from "../geom/segments";
import { replaceEntities } from "../model";
import type { DrawEntity, Drawing, EntityId, NewEntity } from "../types";
import { baseOf, selectUnlocked } from "./basic";

const MSG_DISTANCE = "The offset distance must be greater than zero.";
const MSG_RADIUS = "The offset is larger than the radius.";
const MSG_SHAPE = "The offset is larger than the shape.";
const MSG_SIDE = "Pick a point to one side of the object.";
const MSG_TYPE = "Only lines, arcs, circles and polylines can be offset.";

/**
 * Finds the segment nearest a point.
 * @param segs - The segments.
 * @param p - The point.
 * @returns The segment's index and the nearest point on it.
 */
function nearestOn(segs: readonly Seg[], p: Vec2): { k: number; q: Vec2; dist: number } {
  let best = { k: -1, q: p, dist: Infinity };
  segs.forEach((s, k) => {
    const q = closestOnSeg(s, p);
    const dist = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (dist < best.dist) best = { k, q, dist };
  });
  return best;
}

/**
 * Tells which side of a chain a point lies on, judged at the nearest point of the chain (at a
 * vertex, against the mean of the two tangents).
 * @param segs - The chain.
 * @param closed - Whether the chain is closed.
 * @param p - The point.
 * @returns `1` for left, `-1` for right.
 * @throws {@link DrawOpError} When the point lies on the chain.
 */
function sideOf(segs: readonly Seg[], closed: boolean, p: Vec2): number {
  const { k, q, dist } = nearestOn(segs, p);
  const cross = dist <= EPS ? 0 : sideAt(segs, closed, k, q, p);
  if (cross === 0) throw new DrawOpError(MSG_SIDE);
  return cross > 0 ? 1 : -1;
}

/**
 * Gives the segments of an entity that can be offset, without zero-length ones.
 * @param e - The entity.
 * @returns The segments.
 */
function offsetable(e: DrawEntity): Seg[] {
  return entitySegments(e).filter((s) => segLength(s) > EPS);
}

/**
 * Measures a point's distance from a segment's carrier: its line, extended, or its circle.
 * @param s - The segment.
 * @param p - The point.
 * @returns The distance.
 */
function carrierDistance(s: Seg, p: Vec2): number {
  if (s.kind === "arc") return Math.abs(Math.hypot(p[0] - s.c[0], p[1] - s.c[1]) - s.r);
  const len = segLength(s);
  const cross = (s.b[0] - s.a[0]) * (p[1] - s.a[1]) - (s.b[1] - s.a[1]) * (p[0] - s.a[0]);
  return len > 0 ? Math.abs(cross) / len : 0;
}

/** The result of an offset: the new drawing, the offset entities and any rounded corners. */
export interface OffsetOutcome {
  /** The new drawing. */
  drawing: Drawing;
  /** The ids of the offset entities. */
  ids: EntityId[];
  /**
   * How many polyline corners were rounded because their extended offsets cannot meet (0
   * normally); the command reports them as "Some corners were rounded (<n>).".
   */
  roundedCorners: number;
}

/**
 * Offsets an entity by a distance towards the side of a picked point. A line gives a parallel
 * line, an arc or circle a concentric one, and a polyline one or more polylines (arcs stay arcs,
 * corners that open are mitred; one whose extended offsets cannot meet is rounded and counted).
 * The results take the source's layer and style.
 * @param d - The drawing.
 * @param id - The entity to offset.
 * @param distance - The offset distance in metres, positive.
 * @param sidePoint - A point on the side to offset towards.
 * @returns The new drawing, the ids of the offset entities and the rounded corners.
 * @throws {@link DrawOpError} When the distance is not positive, the point lies on the object,
 *   the entity is not a line, arc, circle or polyline or is on a locked layer, an arc or circle
 *   would shrink to nothing ("The offset is larger than the radius.") or a polyline offset
 *   leaves nothing.
 */
export function offsetEntity(
  d: Drawing,
  id: EntityId,
  distance: number,
  sidePoint: Vec2,
): OffsetOutcome {
  if (!(distance > 0) || !Number.isFinite(distance)) throw new DrawOpError(MSG_DISTANCE);
  const e = selectUnlocked(d, [id])[0];
  if (!e) throw new DrawOpError(MSG_TYPE);
  const added: NewEntity[] = [];
  let roundedCorners = 0;
  switch (e.type) {
    case "line": {
      const s: Seg = { kind: "line", a: e.a, b: e.b };
      const len = segLength(s);
      if (len <= EPS) throw new DrawOpError(MSG_TYPE);
      const k = (sideOf([s], false, sidePoint) * distance) / len;
      // The left normal, scaled to the signed distance.
      const nx = -(e.b[1] - e.a[1]) * k;
      const ny = (e.b[0] - e.a[0]) * k;
      added.push({
        ...baseOf(e),
        type: "line",
        a: [e.a[0] + nx, e.a[1] + ny],
        b: [e.b[0] + nx, e.b[1] + ny],
      });
      break;
    }
    case "arc":
    case "circle": {
      const dc = Math.hypot(sidePoint[0] - e.c[0], sidePoint[1] - e.c[1]);
      if (Math.abs(dc - e.r) <= EPS) throw new DrawOpError(MSG_SIDE);
      const r = dc > e.r ? e.r + distance : e.r - distance;
      if (r <= EPS) throw new DrawOpError(MSG_RADIUS);
      added.push(
        e.type === "arc"
          ? { ...baseOf(e), type: "arc", c: e.c, r, start: e.start, end: e.end }
          : { ...baseOf(e), type: "circle", c: e.c, r },
      );
      break;
    }
    case "polyline": {
      const segs = offsetable(e);
      if (segs.length === 0) throw new DrawOpError(MSG_TYPE);
      const side = sideOf(segs, e.closed, sidePoint);
      const result = offsetSegments(segs, e.closed, side * distance, "miter");
      roundedCorners = result.roundedCorners;
      for (const c of result.chains) {
        added.push({
          ...baseOf(e),
          type: "polyline",
          vertices: segmentsToPolyline(c.segs, c.closed),
          closed: c.closed,
        });
      }
      if (added.length === 0) throw new DrawOpError(MSG_SHAPE);
      break;
    }
    case "text":
    case "dimension":
    case "hatch":
      throw new DrawOpError(MSG_TYPE);
  }
  return { ...replaceEntities(d, [], added), roundedCorners };
}

/**
 * Offsets an entity by the distance of a point from it, towards that point. The distance is
 * measured from the carrier of the nearest segment (its line, extended, or its circle), so the
 * offset of that segment passes through the point; a mitred polyline corner may miss a point
 * that lies in the corner's own region.
 * @param d - The drawing.
 * @param id - The entity to offset.
 * @param through - The point the offset of the nearest segment passes through.
 * @returns As {@link offsetEntity}.
 * @throws {@link DrawOpError} As {@link offsetEntity}, and when the point lies on the object.
 */
export function offsetThrough(d: Drawing, id: EntityId, through: Vec2): OffsetOutcome {
  const e = selectUnlocked(d, [id])[0];
  if (!e) throw new DrawOpError(MSG_TYPE);
  let dist: number;
  switch (e.type) {
    case "line":
      if (nearPt(e.a, e.b)) throw new DrawOpError(MSG_TYPE);
      dist = carrierDistance({ kind: "line", a: e.a, b: e.b }, through);
      break;
    case "arc":
    case "circle":
      dist = Math.abs(Math.hypot(through[0] - e.c[0], through[1] - e.c[1]) - e.r);
      break;
    case "polyline": {
      const segs = offsetable(e);
      if (segs.length === 0) throw new DrawOpError(MSG_TYPE);
      const s = segs[nearestOn(segs, through).k];
      dist = s ? carrierDistance(s, through) : 0;
      break;
    }
    case "text":
    case "dimension":
    case "hatch":
      throw new DrawOpError(MSG_TYPE);
  }
  if (!(dist > EPS)) throw new DrawOpError(MSG_SIDE);
  return offsetEntity(d, id, dist, through);
}
