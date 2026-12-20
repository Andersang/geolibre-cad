/**
 * Trim and extend: cut a picked piece out of an entity between its nearest cutting edges, or
 * lengthen an entity's end to the first boundary it meets. Cut and hit points are the exact
 * intersection points.
 * @packageDocumentation
 */

import type { Vec2 } from "../../types";
import { DrawOpError } from "../errors";
import { normAngle } from "../geom/angle";
import { arcToBulge, sweep } from "../geom/arc";
import { EPS, nearPt } from "../geom/eps";
import { closestOnSeg, intersectSegs } from "../geom/intersect";
import { segLength } from "../geom/measure";
import type { Seg } from "../geom/segments";
import { entitySegments, paramOf, segmentsToPolyline, subSeg } from "../geom/segments";
import { replaceEntities } from "../model";
import type { DrawEntity, Drawing, EntityId, NewEntity, PolyVertex } from "../types";
import { baseOf, segToEntity, selectUnlocked } from "./basic";

const MSG_TRIM = "Nothing to trim there.";
const MSG_ON_CUT = "Pick a point away from the cutting edge.";
const MSG_EXTEND = "Nothing to extend to.";
const MSG_EXTEND_TYPE = "Only lines, arcs and open polylines can be extended.";

const TWO_PI = Math.PI * 2;

/** An arc segment. */
type ArcSeg = Extract<Seg, { kind: "arc" }>;

/** A point on a chain: segment index, the point, and its position `index + fraction`. */
interface ChainPos {
  k: number;
  p: Vec2;
  pos: number;
}

/**
 * Finds the entity to trim or extend, refusing one on a locked layer.
 * @param d - The drawing.
 * @param id - The entity id.
 * @param message - The message when there is no such entity.
 * @returns The entity.
 * @throws {@link DrawOpError} When the entity is missing or on a locked layer.
 */
function targetOf(d: Drawing, id: EntityId, message: string): DrawEntity {
  const e = selectUnlocked(d, [id])[0];
  if (!e) throw new DrawOpError(message);
  return e;
}

/**
 * Collects the segments of the cutting edges or boundaries.
 * @param d - The drawing.
 * @param edges - The entity ids, or every entity on a layer that is on (locked layers included).
 * @param target - The entity being trimmed or extended, which never cuts itself.
 * @returns The segments.
 */
function edgeSegs(d: Drawing, edges: readonly EntityId[] | "all-visible", target: EntityId): Seg[] {
  const off = new Set(d.layers.filter((l) => !l.on).map((l) => l.name));
  const wanted = edges === "all-visible" ? null : new Set(edges);
  const out: Seg[] = [];
  for (const e of d.entities) {
    if (e.id === target) continue;
    if (wanted ? !wanted.has(e.id) : off.has(e.layer)) continue;
    for (const s of entitySegments(e)) out.push(s);
  }
  return out;
}

/**
 * Locates the point of a chain nearest a given point.
 * @param segs - The chain.
 * @param p - The point.
 * @returns The nearest chain position.
 */
function locate(segs: readonly Seg[], p: Vec2): ChainPos {
  let best: ChainPos = { k: 0, p, pos: 0 };
  let bestDist = Infinity;
  segs.forEach((s, k) => {
    const q = closestOnSeg(s, p);
    const dist = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (dist < bestDist) {
      bestDist = dist;
      best = { k, p: q, pos: k + paramOf(s, q) };
    }
  });
  return best;
}

/**
 * Extracts the part of a chain between two positions, going forward (round the end of a closed
 * chain when `to` is not after `from`).
 * @param segs - The chain.
 * @param from - The start position.
 * @param to - The end position.
 * @returns The segments, without slivers of {@link EPS} or less.
 */
function extract(segs: readonly Seg[], from: ChainPos, to: ChainPos): Seg[] {
  const n = segs.length;
  const raw: Seg[] = [];
  const first = segs[from.k];
  const last = segs[to.k];
  if (!first || !last) return [];
  if (from.k === to.k && to.pos > from.pos) {
    raw.push(subSeg(first, from.p, to.p));
  } else {
    raw.push(subSeg(first, from.p, first.b));
    for (let k = (from.k + 1) % n; k !== to.k; k = (k + 1) % n) {
      const s = segs[k];
      if (s) raw.push(s);
    }
    raw.push(subSeg(last, last.a, to.p));
  }
  return raw.filter((s) => segLength(s) > EPS);
}

/**
 * Turns a trimmed piece back into an entity like its source.
 * @param piece - The piece's segments.
 * @param like - The source entity.
 * @returns The entity: a line or arc for a line, arc or circle, an open polyline otherwise.
 */
function pieceEntity(piece: readonly Seg[], like: DrawEntity): NewEntity | null {
  const only = piece[0];
  if (!only) return null;
  if (like.type !== "polyline") return segToEntity(only, like);
  return {
    ...baseOf(like),
    type: "polyline",
    vertices: segmentsToPolyline(piece, false),
    closed: false,
  };
}

/**
 * Puts the result of a trim or extend in place of the target: one entity keeps the target's id
 * and place, several replace it.
 * @param d - The drawing.
 * @param target - The target entity.
 * @param items - The replacement entities.
 * @returns The new drawing.
 */
function replaceTarget(d: Drawing, target: DrawEntity, items: readonly NewEntity[]): Drawing {
  const [one] = items;
  if (items.length === 1 && one) {
    const next: DrawEntity = { ...one, id: target.id };
    return { ...d, entities: d.entities.map((e) => (e.id === target.id ? next : e)) };
  }
  return replaceEntities(d, [target.id], items).drawing;
}

/**
 * Trims an entity: removes the piece containing the picked point between the nearest cutting
 * edges on either side (or the entity's end, when there is no cut on that side). A circle or
 * closed polyline needs two cuts and becomes an arc or open polyline. Cuts at an open entity's
 * own ends do not count.
 * @param d - The drawing.
 * @param cutters - The cutting edges, or every entity on a layer that is on.
 * @param target - The entity to trim (line, arc, circle or polyline).
 * @param pick - A point on the piece to remove.
 * @returns The new drawing: one remaining piece keeps the target's id, two replace it.
 * @throws {@link DrawOpError} "Nothing to trim there." when the piece has no cut to end at;
 *   "Pick a point away from the cutting edge." when the pick is on a cut; when the target is on
 *   a locked layer.
 */
export function trimAt(
  d: Drawing,
  cutters: readonly EntityId[] | "all-visible",
  target: EntityId,
  pick: Vec2,
): Drawing {
  const e = targetOf(d, target, MSG_TRIM);
  const segs =
    e.type === "text" || e.type === "dimension" || e.type === "hatch" ? [] : entitySegments(e);
  const n = segs.length;
  const head = segs[0];
  const tail = segs[n - 1];
  if (!head || !tail) throw new DrawOpError(MSG_TRIM);
  const closed = e.type === "circle" || (e.type === "polyline" && e.closed);
  const edges = edgeSegs(d, cutters, target);
  const cuts: ChainPos[] = [];
  segs.forEach((s, k) => {
    for (const c of edges) {
      for (const p of intersectSegs(s, c)) {
        if (!closed && (nearPt(p, head.a) || nearPt(p, tail.b))) continue;
        cuts.push({ k, p, pos: k + paramOf(s, p) });
      }
    }
  });
  cuts.sort((a, b) => a.pos - b.pos);
  const distinct = cuts.filter((c, i) => i === 0 || !nearPt(c.p, cuts[i - 1]?.p ?? c.p));
  const firstCut = distinct[0];
  const lastCut = distinct[distinct.length - 1];
  if (closed && distinct.length > 1 && firstCut && lastCut && nearPt(firstCut.p, lastCut.p)) {
    distinct.pop();
  }
  const at = locate(segs, pick);
  if (distinct.some((c) => nearPt(c.p, at.p))) throw new DrawOpError(MSG_ON_CUT);
  const before = distinct.filter((c) => c.pos < at.pos);
  const after = distinct.filter((c) => c.pos > at.pos);
  const lo = before[before.length - 1];
  const hi = after[0];
  const pieces: Seg[][] = [];
  if (closed) {
    const from = hi ?? firstCut;
    const to = lo ?? lastCut;
    if (distinct.length < 2 || !from || !to) throw new DrawOpError(MSG_TRIM);
    if (e.type === "circle") {
      // The piece kept runs counter-clockwise from the cut after the pick to the one before.
      const start = normAngle(Math.atan2(from.p[1] - e.c[1], from.p[0] - e.c[0]));
      const end = normAngle(Math.atan2(to.p[1] - e.c[1], to.p[0] - e.c[0]));
      return replaceTarget(d, e, [{ ...baseOf(e), type: "arc", c: e.c, r: e.r, start, end }]);
    }
    pieces.push(extract(segs, from, to));
  } else {
    if (!lo && !hi) throw new DrawOpError(MSG_TRIM);
    if (lo) pieces.push(extract(segs, { k: 0, p: head.a, pos: 0 }, lo));
    if (hi) pieces.push(extract(segs, hi, { k: n - 1, p: tail.b, pos: n }));
  }
  const items: NewEntity[] = [];
  for (const piece of pieces) {
    const item = pieceEntity(piece, e);
    if (item) items.push(item);
  }
  if (!closed && items.length === 0) throw new DrawOpError(MSG_TRIM);
  return replaceTarget(d, e, items);
}

/**
 * Measures how far along an arc's circle, beyond one of its ends, a point lies.
 * @param s - The arc segment.
 * @param p - A point on the arc's circle.
 * @param atEnd - Whether to measure beyond the end (else before the start).
 * @returns The arc length beyond that end, or `null` when the point is on the arc itself.
 */
function beyondArc(s: ArcSeg, p: Vec2, atEnd: boolean): number | null {
  const angle = Math.atan2(p[1] - s.c[1], p[0] - s.c[0]);
  const forward = s.ccw === atEnd;
  const from = atEnd ? s.end : s.start;
  const off = normAngle(forward ? angle - from : from - angle);
  const gap = TWO_PI - (s.ccw ? sweep(s.start, s.end) : sweep(s.end, s.start));
  if (off * s.r <= EPS || off * s.r >= gap * s.r - EPS) return null;
  return off * s.r;
}

/**
 * Measures how far along a line, beyond one of its ends, a point lies.
 * @param s - The line segment.
 * @param p - A point on the line (extended).
 * @param atEnd - Whether to measure beyond the end (else before the start).
 * @returns The distance beyond that end, or `null` when the point is not beyond it.
 */
function beyondLine(s: Extract<Seg, { kind: "line" }>, p: Vec2, atEnd: boolean): number | null {
  const len = segLength(s);
  if (len <= EPS) return null;
  const ux = (s.b[0] - s.a[0]) / len;
  const uy = (s.b[1] - s.a[1]) / len;
  const from = atEnd ? s.b : s.a;
  const along = ((p[0] - from[0]) * ux + (p[1] - from[1]) * uy) * (atEnd ? 1 : -1);
  return along > EPS ? along : null;
}

/**
 * Extends the end of a line, arc or open polyline nearer the picked point (judged by length
 * along the entity) to the first boundary it meets, following the line or the arc's circle.
 * @param d - The drawing.
 * @param boundaries - The boundary edges, or every entity on a layer that is on.
 * @param target - The entity to extend.
 * @param pick - A point on the entity near the end to extend.
 * @returns The new drawing; the entity keeps its id.
 * @throws {@link DrawOpError} "Nothing to extend to." when no boundary is met; when the target is
 *   not a line, arc or open polyline, or is on a locked layer.
 */
export function extendTo(
  d: Drawing,
  boundaries: readonly EntityId[] | "all-visible",
  target: EntityId,
  pick: Vec2,
): Drawing {
  const e = targetOf(d, target, MSG_EXTEND_TYPE);
  const ok = e.type === "line" || e.type === "arc" || (e.type === "polyline" && !e.closed);
  const segs = ok ? entitySegments(e) : [];
  const n = segs.length;
  if (n === 0) throw new DrawOpError(MSG_EXTEND_TYPE);
  const at = locate(segs, pick);
  let done = 0;
  let total = 0;
  segs.forEach((s, k) => {
    const len = segLength(s);
    total += len;
    if (k < at.k) done += len;
    else if (k === at.k) done += len * (at.pos - k);
  });
  const atEnd = done >= total / 2;
  const s = atEnd ? segs[n - 1] : segs[0];
  if (!s) throw new DrawOpError(MSG_EXTEND_TYPE);
  let hit: Vec2 | null = null;
  let hitDist = Infinity;
  for (const b of edgeSegs(d, boundaries, target)) {
    for (const p of intersectSegs(s, b, { a: true, b: false })) {
      const dist = s.kind === "line" ? beyondLine(s, p, atEnd) : beyondArc(s, p, atEnd);
      if (dist !== null && dist < hitDist) {
        hit = p;
        hitDist = dist;
      }
    }
  }
  if (!hit) throw new DrawOpError(MSG_EXTEND);
  const grown = atEnd ? subSeg(s, s.a, hit) : subSeg(s, hit, s.b);
  let next: NewEntity;
  if (e.type === "polyline") {
    const vertices: PolyVertex[] = e.vertices.slice();
    const k = atEnd ? n - 1 : 0;
    vertices[k] = { p: grown.a, bulge: grown.kind === "arc" ? arcToBulge(grown) : 0 };
    vertices[k + 1] = { p: grown.b, bulge: vertices[k + 1]?.bulge ?? 0 };
    next = { ...baseOf(e), type: "polyline", vertices, closed: false };
  } else {
    next = segToEntity(grown, e);
  }
  return replaceTarget(d, e, [next]);
}
