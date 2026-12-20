/**
 * Segments: the common currency of the geometry kernel. Every curve entity breaks down into
 * line and arc segments; arc segments carry their direction because polyline arcs can run
 * clockwise.
 * @packageDocumentation
 */

import type { Vec2 } from "../../types";
import { DrawOpError } from "../errors";
import type { DrawEntity, PolyVertex } from "../types";
import { normAngle } from "./angle";
import { arcToBulge, bulgeToArc, isFullTurn, sweep } from "./arc";
import { nearPt } from "./eps";

const TWO_PI = Math.PI * 2;

/**
 * A line segment from `a` to `b`, or an arc around `c` from angle `start` to angle `end`,
 * counter-clockwise when `ccw` is true and clockwise otherwise. An arc's `a` and `b` are its
 * exact start and end points (recomputing them from the angles drifts at UTM coordinates).
 */
export type Seg =
  | { kind: "line"; a: Vec2; b: Vec2 }
  | {
      kind: "arc";
      c: Vec2;
      r: number;
      start: number;
      end: number;
      ccw: boolean;
      a: Vec2;
      b: Vec2;
    };

/** An arc segment. */
type ArcSeg = Extract<Seg, { kind: "arc" }>;

/**
 * Measures an arc segment's sweep in its own direction.
 * @param s - The arc segment.
 * @returns The unsigned sweep in `(0, 2π]`.
 */
export function arcSweep(s: ArcSeg): number {
  return s.ccw ? sweep(s.start, s.end) : sweep(s.end, s.start);
}

/**
 * Converts a closed polyline or hatch loop into its segments.
 * @param vertices - The loop vertices (`bulge` on each applies to the edge leaving it).
 * @returns The segments in loop order.
 */
export function loopSegments(vertices: readonly PolyVertex[]): Seg[] {
  const segs: Seg[] = [];
  for (let i = 0; i < vertices.length; i++) {
    const from = vertices[i];
    const to = vertices[(i + 1) % vertices.length];
    if (from && to) segs.push(bulgeToArc(from.p, to.p, from.bulge));
  }
  return segs;
}

/**
 * Gives the point on a circle at an angle.
 * @param c - The centre.
 * @param r - The radius.
 * @param a - The angle in radians.
 * @returns The point.
 */
function onCircle(c: Vec2, r: number, a: number): Vec2 {
  return [c[0] + r * Math.cos(a), c[1] + r * Math.sin(a)];
}

/**
 * Builds an arc segment, computing its end points from the angles; a full turn ends exactly at
 * its start point.
 * @param c - The centre.
 * @param r - The radius.
 * @param start - The start angle in radians.
 * @param end - The end angle in radians.
 * @param ccw - Whether the arc runs counter-clockwise from `start` to `end`.
 * @returns The arc segment.
 */
export function arcSeg(c: Vec2, r: number, start: number, end: number, ccw: boolean): ArcSeg {
  const a = onCircle(c, r, start);
  const b = isFullTurn(start, end) ? a : onCircle(c, r, end);
  return { kind: "arc", c, r, start, end, ccw, a, b };
}

/**
 * Breaks an entity down into segments.
 * @param e - The entity.
 * @returns The segments in drawing order: a circle gives one CCW arc from 0 to 2π, a closed
 *   polyline includes its closing segment, text and dimensions give none.
 */
export function entitySegments(e: DrawEntity): Seg[] {
  switch (e.type) {
    case "line":
      return [{ kind: "line", a: e.a, b: e.b }];
    case "arc":
      return [arcSeg(e.c, e.r, e.start, e.end, true)];
    case "circle": {
      const a = onCircle(e.c, e.r, 0);
      return [{ kind: "arc", c: e.c, r: e.r, start: 0, end: TWO_PI, ccw: true, a, b: a }];
    }
    case "polyline": {
      if (e.closed) return loopSegments(e.vertices);
      const v = e.vertices;
      const segs: Seg[] = [];
      for (let i = 0; i < v.length - 1; i++) {
        const from = v[i];
        const to = v[i + 1];
        if (from && to) segs.push(bulgeToArc(from.p, to.p, from.bulge));
      }
      return segs;
    }
    case "hatch":
      return e.loops.flatMap((loop) => loopSegments(loop));
    case "text":
    case "dimension":
      return [];
  }
}

/**
 * Gives a segment's start point.
 * @param s - The segment.
 * @returns The start point.
 */
export function segStart(s: Seg): Vec2 {
  return s.a;
}

/**
 * Gives a segment's end point.
 * @param s - The segment.
 * @returns The end point.
 */
export function segEnd(s: Seg): Vec2 {
  return s.b;
}

/**
 * Reverses a segment's direction, keeping its exact end points.
 * @param s - The segment.
 * @returns The reversed segment.
 */
export function reverseSeg(s: Seg): Seg {
  if (s.kind === "line") return { kind: "line", a: s.b, b: s.a };
  return { ...s, start: s.end, end: s.start, ccw: !s.ccw, a: s.b, b: s.a };
}

/**
 * Gives a segment's midpoint by length.
 * @param s - The segment.
 * @returns The midpoint.
 */
export function segMid(s: Seg): Vec2 {
  return pointAt(s, 0.5);
}

/**
 * Gives a segment's unit tangent at one of its points, in the segment's direction.
 * @param s - The segment.
 * @param p - A point on the segment (ignored for a line).
 * @returns The unit tangent; `[0, 0]` for a zero-length line or an arc's centre.
 */
export function segTangent(s: Seg, p: Vec2): Vec2 {
  const [x, y] =
    s.kind === "line" ? [s.b[0] - s.a[0], s.b[1] - s.a[1]] : [p[0] - s.c[0], p[1] - s.c[1]];
  const len = Math.hypot(x, y);
  if (len === 0) return [0, 0];
  if (s.kind === "line") return [x / len, y / len];
  return s.ccw ? [-y / len, x / len] : [y / len, -x / len];
}

/**
 * Gives the point at a fraction of a segment's length.
 * @param s - The segment.
 * @param t - The fraction of the length from the start, in `[0, 1]`.
 * @returns The point.
 */
export function pointAt(s: Seg, t: number): Vec2 {
  if (t === 0) return s.a;
  if (t === 1) return s.b;
  if (s.kind === "line") {
    return [s.a[0] + (s.b[0] - s.a[0]) * t, s.a[1] + (s.b[1] - s.a[1]) * t];
  }
  const d = arcSweep(s) * t;
  return onCircle(s.c, s.r, s.ccw ? s.start + d : s.start - d);
}

/**
 * Gives the length fraction of a point on a segment (the inverse of {@link pointAt}).
 * @param s - The segment.
 * @param p - A point on the segment.
 * @returns The fraction in `[0, 1]`; off-segment points give the nearest end's value.
 */
export function paramOf(s: Seg, p: Vec2): number {
  if (s.kind === "line") {
    const dx = s.b[0] - s.a[0];
    const dy = s.b[1] - s.a[1];
    const len2 = dx * dx + dy * dy;
    if (len2 === 0) return 0;
    const t = ((p[0] - s.a[0]) * dx + (p[1] - s.a[1]) * dy) / len2;
    return Math.min(1, Math.max(0, t));
  }
  const total = arcSweep(s);
  const a = Math.atan2(p[1] - s.c[1], p[0] - s.c[0]);
  const off = normAngle(s.ccw ? a - s.start : s.start - a);
  if (off <= total) return off / total;
  // Beyond the end: snap to whichever end is angularly closer.
  return off - total < TWO_PI - off ? 1 : 0;
}

/**
 * Cuts the part of a segment between two of its points, in the segment's direction.
 * @param s - The segment.
 * @param p - The new start point, on the segment (the segment's own `a` keeps its angle).
 * @param q - The new end point, on the segment and after `p` (the segment's own `b` keeps its
 *   angle).
 * @returns The sub-segment, with exact end points `p` and `q`.
 */
export function subSeg(s: Seg, p: Vec2, q: Vec2): Seg {
  if (s.kind === "line") return { kind: "line", a: p, b: q };
  const angleOf = (x: Vec2): number => normAngle(Math.atan2(x[1] - s.c[1], x[0] - s.c[0]));
  const start = p === s.a ? s.start : angleOf(p);
  const end = q === s.b ? s.end : angleOf(q);
  return { ...s, start, end, a: p, b: q };
}

/**
 * Splits a full-circle arc into two half arcs, since one bulge cannot describe a full turn.
 * @param s - The segment.
 * @returns The segment, or its two halves.
 */
function splitFullCircle(s: Seg): Seg[] {
  if (s.kind === "line" || !isFullTurn(s.start, s.end)) return [s];
  const mid = normAngle(s.ccw ? s.start + Math.PI : s.start - Math.PI);
  const p = onCircle(s.c, s.r, mid);
  return [
    { ...s, end: mid, b: p },
    { ...s, start: mid, a: p },
  ];
}

/**
 * Turns a contiguous chain of segments back into polyline vertices.
 * @param segs - The segments, each starting where the previous one ends (within EPS).
 * @param closed - Whether the chain is closed (the last segment ends at the first's start).
 * @returns The vertices; an open chain gets a final vertex with bulge 0. A full-circle arc
 *   becomes two half arcs.
 * @throws {@link DrawOpError} When the segments are not contiguous within EPS.
 */
export function segmentsToPolyline(segs: readonly Seg[], closed: boolean): PolyVertex[] {
  const out: PolyVertex[] = [];
  let prevEnd: Vec2 | null = null;
  for (const seg of segs) {
    if (prevEnd && !nearPt(prevEnd, segStart(seg))) {
      throw new DrawOpError("The segments are not connected.");
    }
    for (const part of splitFullCircle(seg)) {
      out.push({ p: segStart(part), bulge: part.kind === "line" ? 0 : arcToBulge(part) });
    }
    prevEnd = segEnd(seg);
  }
  const first = segs[0];
  if (!first || !prevEnd) return out;
  if (closed) {
    if (!nearPt(prevEnd, segStart(first))) {
      throw new DrawOpError("The segments are not connected.");
    }
  } else {
    out.push({ p: prevEnd, bulge: 0 });
  }
  return out;
}
