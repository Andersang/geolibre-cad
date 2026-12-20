/**
 * Booleans on closed shapes (union, subtract, intersect), arc-aware through `@flatten-js/core`:
 * lines and arcs go in and come out as exact segments, never tessellated.
 * @packageDocumentation
 */

import Flatten from "@flatten-js/core";
import type { Vec2 } from "../../types";
import { DrawOpError } from "../errors";
import { normAngle } from "../geom/angle";
import { bulgeToArc } from "../geom/arc";
import { EPS, near, nearPt } from "../geom/eps";
import { closedArea, segLength } from "../geom/measure";
import { ringCrossesItself } from "../geom/ring-check";
import type { Seg } from "../geom/segments";
import { arcSeg, arcSweep, entitySegments, reverseSeg, segmentsToPolyline } from "../geom/segments";
import { replaceEntities } from "../model";
import type { DrawEntity, Drawing, EntityId, NewEntity, PolyVertex } from "../types";
import { baseOf, selectUnlocked } from "./basic";

const MSG_CLOSED = "Booleans need closed shapes.";
const MSG_EMPTY = "The result is empty.";
const MSG_COMBINE = "The shapes could not be combined. Try simplifying them.";
const MSG_CROSSING = "Booleans need shapes whose edges do not cross themselves.";
const MSG_NO_AREA = "A shape has no area.";

/**
 * The grids, in metres, that input vertices are snapped to (and merged within) on successive
 * retries after flatten-js fails on the exact input.
 */
const RETRY_GRIDS = [1e-6, 1e-5];

const TWO_PI = Math.PI * 2;

/** A boolean operation: the union of both sets, the first minus the second, or their overlap. */
export type BooleanOp = "union" | "subtract" | "intersect";

/**
 * Tells whether a point's coordinates are finite numbers.
 * @param p - The point.
 * @returns `true` when both coordinates are finite.
 */
function finitePt(p: Vec2): boolean {
  return Number.isFinite(p[0]) && Number.isFinite(p[1]);
}

/**
 * Orients a ring counter-clockwise.
 * @param ring - The closed ring.
 * @returns The ring, reversed when it ran clockwise.
 */
function ccwRing(ring: readonly Seg[]): Seg[] {
  return closedArea(ring) < 0 ? ring.map(reverseSeg).reverse() : ring.slice();
}

/**
 * Gives a closed shape's boundary as a counter-clockwise ring, refusing shapes flatten-js
 * cannot combine correctly.
 * @param e - A circle or closed polyline.
 * @returns The ring; a circle gives two half arcs.
 * @throws {@link DrawOpError} When the entity is not a closed shape, has coordinates that are
 *   not finite numbers, crosses itself, or encloses no area (a circle of radius {@link EPS} or
 *   less, a polyline enclosing less than a strip {@link EPS} wide along its length).
 */
function ringOf(e: DrawEntity): Seg[] {
  if (e.type === "circle") {
    if (!finitePt(e.c) || !Number.isFinite(e.r)) throw new DrawOpError(MSG_COMBINE);
    if (e.r <= EPS) throw new DrawOpError(MSG_NO_AREA);
    const top = arcSeg(e.c, e.r, 0, Math.PI, true);
    return [top, { ...top, start: Math.PI, end: 0, a: top.b, b: top.a }];
  }
  if (e.type !== "polyline" || !e.closed || e.vertices.length < 2) {
    throw new DrawOpError(MSG_CLOSED);
  }
  if (!e.vertices.every((v) => finitePt(v.p) && Number.isFinite(v.bulge))) {
    throw new DrawOpError(MSG_COMBINE);
  }
  const segs = entitySegments(e);
  checkRing(segs);
  return ccwRing(segs);
}

/**
 * Refuses a ring flatten-js cannot combine correctly.
 * @param segs - The closed ring.
 * @throws {@link DrawOpError} When the ring crosses or touches itself, or encloses less than a
 *   strip {@link EPS} wide along its length.
 */
function checkRing(segs: readonly Seg[]): void {
  if (ringCrossesItself(segs)) throw new DrawOpError(MSG_CROSSING);
  let length = 0;
  for (const s of segs) length += segLength(s);
  if (Math.abs(closedArea(segs)) <= EPS * length) throw new DrawOpError(MSG_NO_AREA);
}

/**
 * Shifts a ring by minus an origin.
 * @param ring - The ring.
 * @param o - The origin.
 * @returns The ring in coordinates relative to `o`.
 */
function toLocal(ring: readonly Seg[], o: Vec2): Seg[] {
  const at = (p: Vec2): Vec2 => [p[0] - o[0], p[1] - o[1]];
  return ring.map((s) =>
    s.kind === "line"
      ? { kind: "line", a: at(s.a), b: at(s.b) }
      : { ...s, c: at(s.c), a: at(s.a), b: at(s.b) },
  );
}

/**
 * Snaps local rings for a retry: vertices go to a grid, vertices of any ring within one grid
 * step of an earlier one are merged into it, and segments left without length are dropped (the
 * bulges of the others are kept).
 * @param rings - The rings, in local coordinates.
 * @param grid - The grid step and merge distance, in metres.
 * @returns The snapped counter-clockwise rings, `null` where a ring collapsed.
 */
function snapRings(rings: readonly (readonly Seg[])[], grid: number): (Seg[] | null)[] {
  const cells = new Map<string, Vec2[]>();
  const snap = (p: Vec2): Vec2 => {
    const cx = Math.round(p[0] / grid);
    const cy = Math.round(p[1] / grid);
    const q: Vec2 = [cx * grid, cy * grid];
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (const r of cells.get(`${String(cx + dx)},${String(cy + dy)}`) ?? []) {
          if (nearPt(r, q, grid)) return r;
        }
      }
    }
    const key = `${String(cx)},${String(cy)}`;
    cells.set(key, [...(cells.get(key) ?? []), q]);
    return q;
  };
  return rings.map((ring) => {
    const out: PolyVertex[] = [];
    for (const v of segmentsToPolyline(ring, true)) {
      const p = snap(v.p);
      const last = out[out.length - 1];
      // A repeated vertex ends a zero-length segment: the vertex before takes the next bulge.
      if (last && nearPt(last.p, p, grid)) out[out.length - 1] = { p: last.p, bulge: v.bulge };
      else out.push({ p, bulge: v.bulge });
    }
    while (
      out.length > 1 &&
      nearPt(out[out.length - 1]?.p ?? [NaN, NaN], out[0]?.p ?? [0, 0], grid)
    ) {
      out.pop();
    }
    if (out.length < 2) return null;
    const segs: Seg[] = [];
    out.forEach((v, k) => {
      const next = out[(k + 1) % out.length];
      if (next) segs.push(bulgeToArc(v.p, next.p, v.bulge));
    });
    return ccwRing(segs);
  });
}

/**
 * Builds a flatten polygon from a ring in local coordinates.
 * @param ring - The counter-clockwise ring.
 * @returns The polygon.
 */
function toPolygon(ring: readonly Seg[]): Flatten.Polygon {
  const pt = (p: Vec2): Flatten.Point => Flatten.point(p[0], p[1]);
  const shapes: (Flatten.Segment | Flatten.Arc)[] = ring.map((s) =>
    s.kind === "line"
      ? Flatten.segment(pt(s.a), pt(s.b))
      : Flatten.arc(pt(s.c), s.r, s.start, s.end, s.ccw),
  );
  return new Flatten.Polygon(shapes);
}

/**
 * Unites several polygons.
 * @param polys - The polygons (at least one).
 * @returns Their union.
 */
function uniteAll(polys: readonly Flatten.Polygon[]): Flatten.Polygon {
  let out = polys[0] ?? new Flatten.Polygon();
  for (let k = 1; k < polys.length; k++) {
    const p = polys[k];
    if (p) out = Flatten.BooleanOperations.unify(out, p);
  }
  return out;
}

/**
 * Lists a polygon's faces (flatten-js types its face set loosely).
 * @param p - The polygon.
 * @returns The faces.
 */
function facesOf(p: Flatten.Polygon): Flatten.Face[] {
  const out: Flatten.Face[] = [];
  for (const f of p.faces as Iterable<unknown>) if (f instanceof Flatten.Face) out.push(f);
  return out;
}

/**
 * Converts a flatten face back to drawing segments: shifted back from the local origin, each
 * starting exactly where the previous one ends, with slivers of {@link EPS} or less dropped.
 * @param face - The face.
 * @param o - The local origin.
 * @returns The closed ring of segments.
 */
function faceSegs(face: Flatten.Face, o: Vec2): Seg[] {
  const out: Seg[] = [];
  const back = (p: Flatten.Point): Vec2 => [p.x + o[0], p.y + o[1]];
  for (const shape of face.shapes) {
    const prev = out[out.length - 1];
    const a = prev ? prev.b : back(shape.start);
    const b = back(shape.end);
    if (!finitePt(a) || !finitePt(b)) throw new Error("flatten-js returned a point at infinity");
    const seg: Seg =
      shape instanceof Flatten.Segment
        ? { kind: "line", a, b }
        : {
            kind: "arc",
            c: back(shape.pc),
            r: shape.r,
            start: normAngle(shape.startAngle),
            end: normAngle(shape.endAngle),
            ccw: shape.counterClockwise,
            a,
            b,
          };
    if (segLength(seg) > EPS) out.push(seg);
  }
  const first = out[0];
  const last = out[out.length - 1];
  if (first && last) out[out.length - 1] = { ...last, b: first.a };
  return out;
}

/**
 * Tells whether a segment continues another as one line or one arc of the same circle.
 * @param p - The earlier segment.
 * @param q - The later segment, starting where `p` ends.
 * @returns `true` for collinear lines running the same way, or arcs of one circle running the
 *   same way whose combined sweep is below a full turn.
 */
function continues(p: Seg, q: Seg): boolean {
  if (p.kind === "line" && q.kind === "line") {
    const dx = q.b[0] - p.a[0];
    const dy = q.b[1] - p.a[1];
    const len = Math.hypot(dx, dy);
    if (len <= EPS) return false;
    const off = Math.abs(dx * (p.b[1] - p.a[1]) - dy * (p.b[0] - p.a[0])) / len;
    const same = (p.b[0] - p.a[0]) * (q.b[0] - q.a[0]) + (p.b[1] - p.a[1]) * (q.b[1] - q.a[1]);
    return off <= EPS && same > 0;
  }
  if (p.kind === "arc" && q.kind === "arc") {
    return (
      p.ccw === q.ccw &&
      nearPt(p.c, q.c) &&
      near(p.r, q.r) &&
      arcSweep(p) + arcSweep(q) < TWO_PI - EPS / p.r
    );
  }
  return false;
}

/**
 * Joins a segment and the one continuing it (see {@link continues}).
 * @param p - The earlier segment.
 * @param q - The later segment.
 * @returns One segment from `p`'s start to `q`'s end.
 */
function joinSegs(p: Seg, q: Seg): Seg {
  if (p.kind === "line") return { kind: "line", a: p.a, b: q.b };
  return { ...p, end: q.kind === "arc" ? q.end : p.end, b: q.b };
}

/**
 * Merges collinear consecutive lines and contiguous arcs of one circle in a closed ring,
 * including across the ring's start.
 * @param ring - The closed ring.
 * @returns The merged ring.
 */
function mergeRing(ring: readonly Seg[]): Seg[] {
  const out: Seg[] = [];
  for (const s of ring) {
    const last = out[out.length - 1];
    if (last && continues(last, s)) out[out.length - 1] = joinSegs(last, s);
    else out.push(s);
  }
  while (out.length > 2) {
    const first = out[0];
    const last = out[out.length - 1];
    if (!first || !last || !continues(last, first)) break;
    out[0] = joinSegs(last, first);
    out.pop();
  }
  return out;
}

/**
 * Runs the operation through flatten-js and converts the result back.
 * @param op - The operation.
 * @param ringsA - The first set's counter-clockwise rings, in local coordinates.
 * @param ringsB - The second set's counter-clockwise rings, in local coordinates.
 * @param o - The local origin, added back to the result.
 * @returns The result's rings in drawing coordinates, merged; empty when nothing remains.
 * @throws Error When flatten-js fails, or either set is empty.
 */
function combine(
  op: BooleanOp,
  ringsA: readonly Seg[][],
  ringsB: readonly Seg[][],
  o: Vec2,
): Seg[][] {
  if (ringsA.length === 0 || ringsB.length === 0) throw new Error("A set of shapes collapsed.");
  const polyA = uniteAll(ringsA.map((r) => toPolygon(r)));
  const polyB = uniteAll(ringsB.map((r) => toPolygon(r)));
  const ops = Flatten.BooleanOperations;
  const result =
    op === "union"
      ? ops.unify(polyA, polyB)
      : op === "subtract"
        ? ops.subtract(polyA, polyB)
        : ops.intersect(polyA, polyB);
  const out: Seg[][] = [];
  for (const face of facesOf(result)) {
    const ring = mergeRing(faceSegs(face, o));
    if (ring.length < 2 || Math.abs(closedArea(ring)) <= EPS * EPS) continue;
    // Check the chain now, so a broken result is retried rather than refused.
    segmentsToPolyline(ring, true);
    out.push(ring);
  }
  return out;
}

/**
 * Runs the operation on the exact rings, then on rings snapped to each of {@link RETRY_GRIDS}
 * in turn, until one attempt succeeds.
 * @param op - The operation.
 * @param localA - The first set's rings, in local coordinates.
 * @param localB - The second set's rings, in local coordinates.
 * @param o - The local origin.
 * @returns The result's rings in drawing coordinates.
 * @throws {@link DrawOpError} "The shapes could not be combined. Try simplifying them." when
 *   every attempt fails; the crossing or no-area message when snapping spoils a ring.
 */
function combineWithRetries(
  op: BooleanOp,
  localA: readonly Seg[][],
  localB: readonly Seg[][],
  o: Vec2,
): Seg[][] {
  try {
    return combine(op, localA, localB, o);
  } catch {
    // Fall through to the snapped retries.
  }
  for (const grid of RETRY_GRIDS) {
    // Snapping can make a valid ring touch itself or lose its area: refused, not combined.
    const snapped = snapRingsForRetry([...localA, ...localB], grid);
    try {
      return combine(op, snapped.slice(0, localA.length), snapped.slice(localA.length), o);
    } catch {
      // Try the next, coarser grid.
    }
  }
  throw new DrawOpError(MSG_COMBINE);
}

/**
 * Combines closed shapes with a boolean operation, exactly for arcs. The shapes of each set
 * are first united; then union combines both sets, subtract takes the second set from the
 * first, and intersect keeps their overlap. Each ring of the result (every separate piece and
 * every hole) becomes its own closed polyline with bulges, on the layer and style of the first
 * shape; collinear lines and contiguous arcs of one circle are merged, and a whole circle comes
 * out as a polyline of two half arcs. The original shapes are removed.
 *
 * flatten-js runs relative to a local origin (the first shape's first vertex). It can fail on
 * near-coincident input, typical of imported drawings; the operation is then retried with the
 * vertices snapped to a 1 µm grid (merging vertices within 1 µm), and if that fails too, to a
 * 10 µm grid (merging within 10 µm). A retried result may therefore move vertices by up to
 * 10 µm; the exact input is always tried first.
 * @param d - The drawing.
 * @param op - The operation.
 * @param first - The first set of shapes (closed polylines and circles).
 * @param second - The second set of shapes (closed polylines and circles).
 * @returns The new drawing and the ids of the result polylines.
 * @throws {@link DrawOpError} "Booleans need closed shapes." when a set is empty or holds
 *   anything but closed polylines and circles; "Booleans need shapes whose edges do not cross
 *   themselves." for a self-crossing polyline; "A shape has no area." for a shape enclosing no
 *   area; "The shapes could not be combined. Try simplifying them." for coordinates that are not
 *   finite numbers or when flatten-js fails twice; "The result is empty." when nothing remains;
 *   when a shape is on a locked layer. The model is unchanged whenever it throws.
 */
export function booleanOp(
  d: Drawing,
  op: BooleanOp,
  first: readonly EntityId[],
  second: readonly EntityId[],
): { drawing: Drawing; ids: EntityId[] } {
  const shapesA = selectUnlocked(d, first);
  const shapesB = selectUnlocked(d, second);
  const lead = shapesA[0];
  if (!lead || shapesB.length === 0) throw new DrawOpError(MSG_CLOSED);
  const ringsA = shapesA.map(ringOf);
  const ringsB = shapesB.map(ringOf);
  // flatten-js loses precision at projected coordinates: work relative to a local origin.
  const o = ringsA[0]?.[0]?.a ?? [0, 0];
  const localA = ringsA.map((r) => toLocal(r, o));
  const localB = ringsB.map((r) => toLocal(r, o));
  const rings = combineWithRetries(op, localA, localB, o);
  if (rings.length === 0) throw new DrawOpError(MSG_EMPTY);
  const added: NewEntity[] = rings.map((ring) => ({
    ...baseOf(lead),
    type: "polyline",
    vertices: segmentsToPolyline(ring, true),
    closed: true,
  }));
  const removed = [...shapesA, ...shapesB].map((e) => e.id);
  return replaceEntities(d, removed, added);
}

/**
 * Snaps local rings for a retry (vertices to a grid, merged within one step, see the boolean
 * operation's retries) and checks each snapped ring again as the input was checked.
 * @param rings - The rings, in local coordinates.
 * @param grid - The grid step and merge distance, in metres.
 * @returns The snapped counter-clockwise rings, one per input ring.
 * @throws {@link DrawOpError} "Booleans need shapes whose edges do not cross themselves." when
 *   snapping makes a ring cross or touch itself; "A shape has no area." when a ring collapses or
 *   is left without area.
 */
export function snapRingsForRetry(rings: readonly (readonly Seg[])[], grid: number): Seg[][] {
  const out: Seg[][] = [];
  for (const ring of snapRings(rings, grid)) {
    if (ring === null) throw new DrawOpError(MSG_NO_AREA);
    checkRing(ring);
    out.push(ring);
  }
  return out;
}
