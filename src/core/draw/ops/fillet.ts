/**
 * Fillet and chamfer: round or bevel the corner between two lines or arcs, or between two
 * neighbouring segments of one polyline. The pick points choose which part of each object is
 * kept, as in AutoCAD; tangent and cut points are exact.
 * @packageDocumentation
 */

import type { Vec2 } from "../../types";
import { DrawOpError } from "../errors";
import { normAngle } from "../geom/angle";
import { sweep } from "../geom/arc";
import { EPS, nearPt, PARALLEL_SIN } from "../geom/eps";
import { closestOnSeg, intersectSegs } from "../geom/intersect";
import { segLength } from "../geom/measure";
import type { Seg } from "../geom/segments";
import { arcSeg, entitySegments, segmentsToPolyline, segTangent, subSeg } from "../geom/segments";
import { replaceEntities } from "../model";
import type { DrawEntity, Drawing, EntityId } from "../types";
import { segToEntity, selectUnlocked } from "./basic";

const MSG_PAIR = "Pick two objects or two neighbouring segments of one polyline.";
const MSG_FILLET_TYPE = "Only lines, arcs and polylines can be filleted.";
const MSG_CHAMFER_TYPE = "Only lines and straight polyline segments can be chamfered.";
const MSG_PARALLEL_FILLET = "Parallel lines cannot be filleted.";
const MSG_PARALLEL_CHAMFER = "Parallel lines cannot be chamfered.";
const MSG_RADIUS_LARGE = "The radius is too large for these objects.";
const MSG_DISTANCES_LARGE = "The distances are too large for these objects.";
const MSG_RADIUS_NEGATIVE = "The radius cannot be negative.";
const MSG_DISTANCES_NEGATIVE = "The distances cannot be negative.";
const MSG_FILLET_VERTEX = "The fillet does not fit at the vertex these segments share.";
const MSG_CHAMFER_VERTEX = "The chamfer does not fit at the vertex these segments share.";
const MSG_NO_FIT = "No fillet of this radius fits these objects.";
const MSG_NO_MEET = "These objects do not meet, even when extended.";

const TWO_PI = Math.PI * 2;

/** An object picked for a fillet or chamfer: its id and a point on the part to keep. */
export interface CornerPick {
  id: EntityId;
  pick: Vec2;
}

/** One side of the corner: the picked segment and the pick point. */
interface Side {
  s: Seg;
  pick: Vec2;
}

/** How one side is cut: at point `t`, keeping the part from `t` to the end or to the start. */
interface Cut {
  t: Vec2;
  keepEnd: boolean;
}

/** A corner's two cuts and the segment joining them (none for a sharp corner). */
interface Corner {
  a: Cut;
  b: Cut;
  joint: Seg | null;
}

/** The two picked segments, resolved against the drawing. */
type Resolved =
  | { kind: "objects"; ea: DrawEntity; eb: DrawEntity; a: Side; b: Side }
  | {
      kind: "polyline";
      e: Polyline;
      segs: Seg[];
      i: number;
      j: number;
      a: Side;
      b: Side;
      swapped: boolean;
    };

/** A polyline entity. */
type Polyline = Extract<DrawEntity, { type: "polyline" }>;

/**
 * Finds the segment of an entity nearest a point.
 * @param segs - The entity's segments.
 * @param p - The point.
 * @returns The index of the nearest segment.
 */
function nearestSeg(segs: readonly Seg[], p: Vec2): number {
  let best = 0;
  let bestDist = Infinity;
  segs.forEach((s, k) => {
    const q = closestOnSeg(s, p);
    const dist = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (dist < bestDist) {
      best = k;
      bestDist = dist;
    }
  });
  return best;
}

/**
 * Gives the segments of a picked entity.
 * @param e - The entity.
 * @param typeMessage - The message when the entity cannot be filleted or chamfered.
 * @returns Its segments.
 * @throws {@link DrawOpError} When the entity is not a line, arc or polyline.
 */
function cornerSegs(e: DrawEntity, typeMessage: string): Seg[] {
  const ok = e.type === "line" || e.type === "arc" || e.type === "polyline";
  const segs = ok ? entitySegments(e) : [];
  if (segs.length === 0) throw new DrawOpError(typeMessage);
  return segs;
}

/**
 * Resolves the two picks: two lines or arcs, or two neighbouring segments of one polyline, put
 * in polyline order (the first ends where the second starts).
 * @param d - The drawing.
 * @param pa - The first pick.
 * @param pb - The second pick.
 * @param typeMessage - The message for an entity that is not a line, arc or polyline.
 * @returns The resolved picks.
 * @throws {@link DrawOpError} When an object is missing, unsuitable or on a locked layer, or the
 *   picks are not two objects or two neighbouring segments of one polyline.
 */
function resolve(d: Drawing, pa: CornerPick, pb: CornerPick, typeMessage: string): Resolved {
  const picked = selectUnlocked(d, [pa.id, pb.id]);
  const ea = picked.find((e) => e.id === pa.id);
  const eb = picked.find((e) => e.id === pb.id);
  if (!ea || !eb) throw new DrawOpError(MSG_PAIR);
  const segsA = cornerSegs(ea, typeMessage);
  const segsB = cornerSegs(eb, typeMessage);
  const ka = nearestSeg(segsA, pa.pick);
  const kb = nearestSeg(segsB, pb.pick);
  const sa = segsA[ka];
  const sb = segsB[kb];
  if (!sa || !sb) throw new DrawOpError(MSG_PAIR);
  const a: Side = { s: sa, pick: pa.pick };
  const b: Side = { s: sb, pick: pb.pick };
  if (ea.id !== eb.id) {
    if (ea.type === "polyline" || eb.type === "polyline") throw new DrawOpError(MSG_PAIR);
    return { kind: "objects", ea, eb, a, b };
  }
  if (ea.type !== "polyline") throw new DrawOpError(MSG_PAIR);
  const n = segsA.length;
  const wraps = ea.closed && n > 2;
  if (kb === ka + 1 || (wraps && ka === n - 1 && kb === 0)) {
    return { kind: "polyline", e: ea, segs: segsA, i: ka, j: kb, a, b, swapped: false };
  }
  if (ka === kb + 1 || (wraps && kb === n - 1 && ka === 0)) {
    return { kind: "polyline", e: ea, segs: segsA, i: kb, j: ka, a: b, b: a, swapped: true };
  }
  throw new DrawOpError(MSG_PAIR);
}

/**
 * Measures the signed distance along a segment (extended) from its start to a point.
 * @param s - The segment.
 * @param p - A point on the segment, its line or its circle.
 * @returns The distance; negative before the start, beyond the length after the end. On an
 *   arc's circle, the gap counts as before the start or after the end, whichever is closer.
 */
function along(s: Seg, p: Vec2): number {
  if (s.kind === "line") {
    const len = segLength(s);
    if (len === 0) return 0;
    return ((p[0] - s.a[0]) * (s.b[0] - s.a[0]) + (p[1] - s.a[1]) * (s.b[1] - s.a[1])) / len;
  }
  const total = s.ccw ? sweep(s.start, s.end) : sweep(s.end, s.start);
  const angle = Math.atan2(p[1] - s.c[1], p[0] - s.c[0]);
  const off = normAngle(s.ccw ? angle - s.start : s.start - angle);
  if (off <= total || off - total < TWO_PI - off) return off * s.r;
  return (off - TWO_PI) * s.r;
}

/**
 * Cuts (or extends) a segment at a point.
 * @param s - The segment.
 * @param cut - The cut point and which part to keep.
 * @param message - The message when nothing would be kept.
 * @returns The kept part, from the cut point to the end or from the start to the cut point.
 * @throws {@link DrawOpError} When the kept part would be empty or reversed.
 */
function cutSeg(s: Seg, cut: Cut, message: string): Seg {
  const at = along(s, cut.t);
  if (cut.keepEnd ? at >= segLength(s) - EPS : at <= EPS) throw new DrawOpError(message);
  return cut.keepEnd ? subSeg(s, cut.t, s.b) : subSeg(s, s.a, cut.t);
}

/**
 * Tells whether two segments are parallel lines.
 * @param a - The first segment.
 * @param b - The second segment.
 * @returns `true` for two lines whose directions are parallel.
 */
function parallelLines(a: Seg, b: Seg): boolean {
  if (a.kind !== "line" || b.kind !== "line") return false;
  const ax = a.b[0] - a.a[0];
  const ay = a.b[1] - a.a[1];
  const bx = b.b[0] - b.a[0];
  const by = b.b[1] - b.a[1];
  return Math.abs(ax * by - ay * bx) <= PARALLEL_SIN * Math.hypot(ax, ay) * Math.hypot(bx, by);
}

/**
 * Finds the corner point: where the two segments, extended, meet nearest the picks.
 * @param a - The first side.
 * @param b - The second side.
 * @param parallelMessage - The message for parallel lines.
 * @returns The corner point.
 * @throws {@link DrawOpError} When the segments never meet.
 */
function cornerPoint(a: Side, b: Side, parallelMessage: string): Vec2 {
  if (parallelLines(a.s, b.s)) throw new DrawOpError(parallelMessage);
  let best: Vec2 | null = null;
  let bestScore = Infinity;
  for (const x of intersectSegs(a.s, b.s, { a: true, b: true })) {
    const score =
      Math.hypot(x[0] - a.pick[0], x[1] - a.pick[1]) +
      Math.hypot(x[0] - b.pick[0], x[1] - b.pick[1]);
    if (score < bestScore) {
      best = x;
      bestScore = score;
    }
  }
  if (!best) throw new DrawOpError(MSG_NO_MEET);
  return best;
}

/**
 * Tells which part of a segment to keep at a corner: the side of the corner the pick lies on.
 * @param side - The side.
 * @param x - The corner point.
 * @returns `true` to keep the part from the corner to the segment's end.
 */
function keepsEnd(side: Side, x: Vec2): boolean {
  return along(side.s, side.pick) > along(side.s, x);
}

/**
 * Offsets a segment by a distance towards a point, as an infinite line or full circle.
 * @param s - The segment.
 * @param toward - A point on the side to offset to.
 * @param r - The distance.
 * @returns The offset segment, or `null` when an arc's circle shrinks to its centre.
 */
function offsetToward(s: Seg, toward: Vec2, r: number): Seg | null {
  if (s.kind === "line") {
    const dx = s.b[0] - s.a[0];
    const dy = s.b[1] - s.a[1];
    const len = Math.hypot(dx, dy);
    if (len <= EPS) return null;
    const cross = dx * (toward[1] - s.a[1]) - dy * (toward[0] - s.a[0]);
    const k = ((cross >= 0 ? 1 : -1) * r) / len;
    return {
      kind: "line",
      a: [s.a[0] - dy * k, s.a[1] + dx * k],
      b: [s.b[0] - dy * k, s.b[1] + dx * k],
    };
  }
  const outside = Math.hypot(toward[0] - s.c[0], toward[1] - s.c[1]) >= s.r;
  const radius = Math.abs(outside ? s.r + r : s.r - r);
  return radius <= EPS ? null : arcSeg(s.c, radius, 0, 0, true);
}

/**
 * Finds where a circle of radius `r` around `c` touches a segment's line or circle.
 * @param s - The segment.
 * @param c - The fillet centre, at distance `r` from the line or circle.
 * @param r - The fillet radius.
 * @returns The tangent point.
 */
function touchPoint(s: Seg, c: Vec2, r: number): Vec2 {
  if (s.kind === "line") {
    const dx = s.b[0] - s.a[0];
    const dy = s.b[1] - s.a[1];
    const t = ((c[0] - s.a[0]) * dx + (c[1] - s.a[1]) * dy) / (dx * dx + dy * dy);
    return [s.a[0] + t * dx, s.a[1] + t * dy];
  }
  const vx = c[0] - s.c[0];
  const vy = c[1] - s.c[1];
  const k = s.r / Math.hypot(vx, vy);
  const near: Vec2 = [s.c[0] + vx * k, s.c[1] + vy * k];
  const far: Vec2 = [s.c[0] - vx * k, s.c[1] - vy * k];
  const dNear = Math.abs(Math.hypot(near[0] - c[0], near[1] - c[1]) - r);
  const dFar = Math.abs(Math.hypot(far[0] - c[0], far[1] - c[1]) - r);
  return dNear <= dFar ? near : far;
}

/**
 * Gives the unit tangent of a circle at a point, in a direction of travel.
 * @param c - The centre.
 * @param p - The point on the circle.
 * @param ccw - Whether travel is counter-clockwise.
 * @returns The tangent (not normalised; its length is the radius).
 */
function circleTangent(c: Vec2, p: Vec2, ccw: boolean): Vec2 {
  const vx = p[0] - c[0];
  const vy = p[1] - c[1];
  return ccw ? [-vy, vx] : [vy, -vx];
}

/**
 * Builds the fillet corner: the arc of radius `r` tangent to both segments, on the side of
 * each segment where the other object was picked, nearest the picks.
 * @param a - The first side.
 * @param b - The second side.
 * @param r - The radius, above 0.
 * @returns The corner, whose joint runs along the minor arc from the first cut to the second.
 * @throws {@link DrawOpError} For parallel lines, or when no arc of this radius fits.
 */
function filletCorner(a: Side, b: Side, r: number): Corner {
  if (parallelLines(a.s, b.s)) throw new DrawOpError(MSG_PARALLEL_FILLET);
  const offA = offsetToward(a.s, b.pick, r);
  const offB = offsetToward(b.s, a.pick, r);
  let best: { c: Vec2; ta: Vec2; tb: Vec2 } | null = null;
  let bestScore = Infinity;
  const centres = offA && offB ? intersectSegs(offA, offB, { a: true, b: true }) : [];
  for (const c of centres) {
    const ta = touchPoint(a.s, c, r);
    const tb = touchPoint(b.s, c, r);
    const score =
      Math.hypot(ta[0] - a.pick[0], ta[1] - a.pick[1]) +
      Math.hypot(tb[0] - b.pick[0], tb[1] - b.pick[1]);
    if (score < bestScore) {
      best = { c, ta, tb };
      bestScore = score;
    }
  }
  if (!best) throw new DrawOpError(MSG_NO_FIT);
  const { c, ta, tb } = best;
  if (nearPt(ta, tb)) throw new DrawOpError(MSG_NO_FIT);
  const ccw = (ta[0] - c[0]) * (tb[1] - c[1]) - (ta[1] - c[1]) * (tb[0] - c[0]) > 0;
  const angleOf = (p: Vec2): number => normAngle(Math.atan2(p[1] - c[1], p[0] - c[0]));
  const joint: Seg = { kind: "arc", c, r, start: angleOf(ta), end: angleOf(tb), ccw, a: ta, b: tb };
  // Each object leaves its tangent point smoothly away from the arc.
  const inA = circleTangent(c, ta, ccw);
  const outB = circleTangent(c, tb, ccw);
  const dirA = segTangent(a.s, ta);
  const dirB = segTangent(b.s, tb);
  return {
    a: { t: ta, keepEnd: dirA[0] * inA[0] + dirA[1] * inA[1] < 0 },
    b: { t: tb, keepEnd: dirB[0] * outB[0] + dirB[1] * outB[1] > 0 },
    joint,
  };
}

/**
 * Builds a sharp corner: both segments trimmed or extended to where they meet.
 * @param a - The first side.
 * @param b - The second side.
 * @returns The corner, without a joint.
 * @throws {@link DrawOpError} For parallel lines, or segments that never meet.
 */
function sharpCorner(a: Side, b: Side): Corner {
  const x = cornerPoint(a, b, MSG_PARALLEL_FILLET);
  return {
    a: { t: x, keepEnd: keepsEnd(a, x) },
    b: { t: x, keepEnd: keepsEnd(b, x) },
    joint: null,
  };
}

/**
 * Gives the point at a distance from the corner along the kept part of a line.
 * @param s - The line segment.
 * @param x - The corner point.
 * @param keepEnd - Whether the kept part runs towards the segment's end.
 * @param dist - The distance.
 * @returns The point.
 */
function stepFrom(s: Seg, x: Vec2, keepEnd: boolean, dist: number): Vec2 {
  const len = segLength(s);
  if (len <= EPS) throw new DrawOpError(MSG_CHAMFER_TYPE);
  const k = ((keepEnd ? 1 : -1) * dist) / len;
  return [x[0] + (s.b[0] - s.a[0]) * k, x[1] + (s.b[1] - s.a[1]) * k];
}

/**
 * Builds a chamfer corner: the lines cut at the given distances from where they meet.
 * @param a - The first side.
 * @param b - The second side.
 * @param d1 - The distance on the first line.
 * @param d2 - The distance on the second line.
 * @returns The corner, joined by a line unless both distances are 0.
 * @throws {@link DrawOpError} For an arc or parallel lines.
 */
function chamferCorner(a: Side, b: Side, d1: number, d2: number): Corner {
  if (a.s.kind !== "line" || b.s.kind !== "line") throw new DrawOpError(MSG_CHAMFER_TYPE);
  const x = cornerPoint(a, b, MSG_PARALLEL_CHAMFER);
  const keepA = keepsEnd(a, x);
  const keepB = keepsEnd(b, x);
  const ta = stepFrom(a.s, x, keepA, d1);
  const tb = stepFrom(b.s, x, keepB, d2);
  const joint: Seg | null = d1 === 0 && d2 === 0 ? null : { kind: "line", a: ta, b: tb };
  return { a: { t: ta, keepEnd: keepA }, b: { t: tb, keepEnd: keepB }, joint };
}

/**
 * Applies a corner to the drawing: the objects are cut in place (keeping their ids) and the
 * joint is added on the first object's layer, or the polyline is rebuilt with the joint as a
 * segment between its two neighbouring segments.
 * @param d - The drawing.
 * @param picks - The resolved picks.
 * @param build - Builds the corner from the two sides.
 * @param messages - The messages when an object would be cut away entirely (`tooLarge`) and
 *   when the corner would not join two polyline segments at their shared vertex (`vertex`).
 * @returns The new drawing.
 * @throws {@link DrawOpError} When an object would be cut away entirely, or the corner would
 *   keep a polyline segment's far side of the shared vertex.
 */
function applyCorner(
  d: Drawing,
  picks: Resolved,
  build: (a: Side, b: Side) => Corner,
  messages: { tooLarge: string; vertex: string },
): Drawing {
  const corner = build(picks.a, picks.b);
  // In a polyline the first segment must keep its start and the second its end.
  if (picks.kind === "polyline" && (corner.a.keepEnd || !corner.b.keepEnd)) {
    throw new DrawOpError(messages.vertex);
  }
  const cutA = cutSeg(picks.a.s, corner.a, messages.tooLarge);
  const cutB = cutSeg(picks.b.s, corner.b, messages.tooLarge);
  if (picks.kind === "polyline") {
    const { e, i, j } = picks;
    const segs = picks.segs.slice();
    segs[i] = cutA;
    segs[j] = cutB;
    if (corner.joint) segs.splice(i + 1, 0, corner.joint);
    const next: DrawEntity = { ...e, vertices: segmentsToPolyline(segs, e.closed) };
    return { ...d, entities: d.entities.map((x) => (x.id === e.id ? next : x)) };
  }
  const { ea, eb } = picks;
  const nextA: DrawEntity = { ...segToEntity(cutA, ea), id: ea.id };
  const nextB: DrawEntity = { ...segToEntity(cutB, eb), id: eb.id };
  const cut: Drawing = {
    ...d,
    entities: d.entities.map((x) => (x.id === ea.id ? nextA : x.id === eb.id ? nextB : x)),
  };
  if (!corner.joint) return cut;
  return replaceEntities(cut, [], [segToEntity(corner.joint, ea)]).drawing;
}

/**
 * Rounds the corner between two lines or arcs, or two neighbouring segments of one polyline,
 * with an arc tangent to both. Each pick chooses the part of its object that is kept (the side
 * of the corner it lies on); the objects are trimmed or extended to the tangent points and keep
 * their ids. A polyline gets the arc as a bulged segment in place; otherwise a new arc is added
 * on the first object's layer and style.
 * @param d - The drawing.
 * @param a - The first object and a point on the part to keep.
 * @param b - The second object and a point on the part to keep.
 * @param radius - The fillet radius in metres; 0 makes a sharp corner (trim or extend to meet).
 * @returns The new drawing.
 * @throws {@link DrawOpError} "Parallel lines cannot be filleted." for parallel lines; "The
 *   radius is too large for these objects." when an object would be cut away entirely; "Pick
 *   two objects or two neighbouring segments of one polyline." for other pairs; when the radius
 *   is negative, no arc of this radius fits, an object is not a line, arc or polyline, or is on
 *   a locked layer.
 */
export function fillet(d: Drawing, a: CornerPick, b: CornerPick, radius: number): Drawing {
  if (!(Number.isFinite(radius) && radius >= 0)) throw new DrawOpError(MSG_RADIUS_NEGATIVE);
  const picks = resolve(d, a, b, MSG_FILLET_TYPE);
  const build = (sa: Side, sb: Side): Corner =>
    radius === 0 ? sharpCorner(sa, sb) : filletCorner(sa, sb, radius);
  return applyCorner(d, picks, build, { tooLarge: MSG_RADIUS_LARGE, vertex: MSG_FILLET_VERTEX });
}

/**
 * Bevels the corner between two lines, or two neighbouring straight segments of one polyline,
 * with a line cutting the first at distance `d1` and the second at `d2` from where they meet.
 * Each pick chooses the part of its line that is kept; the lines keep their ids. A polyline
 * gets the chamfer as a segment in place; otherwise a new line is added on the first object's
 * layer and style. Distances of 0 and 0 make a sharp corner.
 * @param d - The drawing.
 * @param a - The first line and a point on the part to keep.
 * @param b - The second line and a point on the part to keep.
 * @param d1 - The distance from the corner along the first line, in metres.
 * @param d2 - The distance from the corner along the second line, in metres.
 * @returns The new drawing.
 * @throws {@link DrawOpError} "Parallel lines cannot be chamfered." for parallel lines; "The
 *   distances are too large for these objects." when a line would be cut away entirely; when a
 *   distance is negative, an object is an arc or not a line or polyline, the pair is not two
 *   objects or two neighbouring polyline segments, or an object is on a locked layer.
 */
export function chamfer(d: Drawing, a: CornerPick, b: CornerPick, d1: number, d2: number): Drawing {
  if (!(Number.isFinite(d1) && Number.isFinite(d2) && d1 >= 0 && d2 >= 0)) {
    throw new DrawOpError(MSG_DISTANCES_NEGATIVE);
  }
  const picks = resolve(d, a, b, MSG_CHAMFER_TYPE);
  // Picks put in polyline order swap sides: keep each distance with its own pick.
  const [da, db] = picks.kind === "polyline" && picks.swapped ? [d2, d1] : [d1, d2];
  const build = (sa: Side, sb: Side): Corner => chamferCorner(sa, sb, da, db);
  return applyCorner(d, picks, build, {
    tooLarge: MSG_DISTANCES_LARGE,
    vertex: MSG_CHAMFER_VERTEX,
  });
}
