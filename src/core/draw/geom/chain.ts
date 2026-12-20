/**
 * Closed chains: lines, arcs and open polylines that meet end to end and enclose an area.
 * @packageDocumentation
 */

import type { Vec2 } from "../../types";
import type { DrawEntity, Drawing, EntityId } from "../types";
import { near, nearPt } from "./eps";
import { entitySegments, reverseSeg, segEnd, segStart, type Seg } from "./segments";

/** An entity that can be part of a chain, as its open run of segments. */
interface Piece {
  /** The segments in drawing order. */
  segs: readonly Seg[];
  /** The start point. */
  head: Vec2;
  /** The end point. */
  tail: Vec2;
}

/**
 * Gives an entity's open run of segments when it can be part of a chain.
 * @param e - The entity.
 * @returns The piece, or `null` for anything but a line, an arc or an open polyline with
 *   segments.
 */
function pieceOf(e: DrawEntity): Piece | null {
  const chainable = e.type === "line" || e.type === "arc" || (e.type === "polyline" && !e.closed);
  const segs = chainable ? entitySegments(e) : [];
  const first = segs[0];
  const last = segs[segs.length - 1];
  if (!first || !last) return null;
  const head = segStart(first);
  const tail = segEnd(last);
  if (segs.length === 1 && first.kind === "line" && nearPt(head, tail)) return null;
  return { segs, head, tail };
}

/**
 * Tells whether two segments are the same geometry run in the same direction, within EPS.
 * @param s - The first segment.
 * @param t - The second segment.
 * @returns `true` for lines with the same ends, or arcs with the same ends, centre, radius and
 *   direction.
 */
function sameSeg(s: Seg, t: Seg): boolean {
  if (!nearPt(s.a, t.a) || !nearPt(s.b, t.b)) return false;
  if (s.kind === "line" || t.kind === "line") return s.kind === t.kind;
  return s.ccw === t.ccw && nearPt(s.c, t.c) && near(s.r, t.r);
}

/**
 * Tells whether two pieces are the same geometry, drawn in either direction.
 * @param p - The first piece.
 * @param q - The second piece.
 * @returns `true` when every segment matches, forwards or backwards.
 */
function samePiece(p: Piece, q: Piece): boolean {
  if (p.segs.length !== q.segs.length) return false;
  const back = q.segs.map(reverseSeg).reverse();
  const matches = (segs: readonly Seg[]): boolean =>
    p.segs.every((s, i) => {
      const t = segs[i];
      return t !== undefined && sameSeg(s, t);
    });
  return matches(q.segs) || matches(back);
}

/** The outcome of following a chain. */
export type ChainResult =
  /** The chain closes; its segments run end to end. */
  | { status: "closed"; segs: Seg[] }
  /** The chain stops at an end nothing continues from, or the object cannot be in a chain. */
  | { status: "open" }
  /** A joint offers more than one way on, so the shape is ambiguous. */
  | { status: "branched" };

/**
 * Finds the closed chain an entity is part of: starting from the entity, it follows the lines,
 * arcs and open polylines on layers that are on (locked or not, since measuring only reads)
 * whose ends meet within EPS, until the chain returns to its start. The entity itself counts
 * whatever its layer. A piece that repeats the geometry of a piece already in the chain, or of
 * another piece at the same joint, is ignored, so an object drawn twice does not branch.
 * @param d - The drawing.
 * @param id - The line, arc or open polyline to start from.
 * @returns The closed chain's segments; `open` when the entity cannot be part of a chain or the
 *   chain stops; `branched` when a joint offers more than one way on (no guessing).
 */
export function closedChainOf(d: Drawing, id: EntityId): ChainResult {
  const picked = d.entities.find((e) => e.id === id);
  const start = picked ? pieceOf(picked) : null;
  if (!start) return { status: "open" };
  const usable = new Set(d.layers.filter((l) => l.on).map((l) => l.name));
  const pool: Piece[] = [];
  for (const e of d.entities) {
    if (e.id === id || !usable.has(e.layer)) continue;
    const piece = pieceOf(e);
    if (piece) pool.push(piece);
  }
  const used: Piece[] = [start];
  const segs = [...start.segs];
  let end = start.tail;
  for (;;) {
    const next: Piece[] = [];
    for (const p of pool) {
      if (!nearPt(p.head, end) && !nearPt(p.tail, end)) continue;
      if ([...used, ...next].some((q) => samePiece(p, q))) continue;
      next.push(p);
    }
    if (nearPt(end, start.head)) {
      return next.length === 0 ? { status: "closed", segs } : { status: "branched" };
    }
    const piece = next[0];
    if (!piece) return { status: "open" };
    if (next.length > 1) return { status: "branched" };
    pool.splice(pool.indexOf(piece), 1);
    used.push(piece);
    if (nearPt(piece.head, end)) {
      segs.push(...piece.segs);
      end = piece.tail;
    } else {
      segs.push(...piece.segs.map(reverseSeg).reverse());
      end = piece.head;
    }
  }
}
