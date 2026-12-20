/**
 * Exact clipping of line and arc segment chains to the export area: segments are split where
 * they cross the boundary and arcs stay arcs.
 * @packageDocumentation
 */

import { EPS, nearPt } from "../draw/geom/eps";
import { intersectSegs } from "../draw/geom/intersect";
import { segBounds } from "../draw/geom/measure";
import { paramOf, pointAt, subSeg, type Seg } from "../draw/geom/segments";
import type { ClipMode, LocalMultiPolygon, Vec2 } from "../types";
import { BoundaryIndex } from "./boundary-index";

/** A piece of a source segment between two cuts, and whether it lies inside the area. */
interface Piece {
  seg: Seg;
  inside: boolean;
}

/**
 * Finds where a segment crosses or touches the boundary, away from its own end points.
 * @param s - The segment.
 * @param index - The boundary index.
 * @returns The cut points in the segment's direction, without duplicates.
 */
function cutPoints(s: Seg, index: BoundaryIndex): Vec2[] {
  const b = segBounds(s);
  const box = { minX: b.minX - EPS, minY: b.minY - EPS, maxX: b.maxX + EPS, maxY: b.maxY + EPS };
  const found: { p: Vec2; t: number }[] = [];
  index.edgesNear(box, (e) => {
    for (const p of intersectSegs(s, e.seg)) {
      if (nearPt(p, s.a) || nearPt(p, s.b)) continue;
      if (found.some((f) => nearPt(f.p, p))) continue;
      found.push({ p, t: paramOf(s, p) });
    }
    return false;
  });
  found.sort((x, y) => x.t - y.t);
  return found.map((f) => f.p);
}

/**
 * Splits every segment at its cuts and classifies the pieces.
 * @param segs - The source chain.
 * @param index - The boundary index.
 * @returns The pieces in chain order; an uncut segment is its own (identical) piece.
 */
function splitPieces(segs: readonly Seg[], index: BoundaryIndex): Piece[] {
  const pieces: Piece[] = [];
  for (const s of segs) {
    const cuts = cutPoints(s, index);
    const parts: Seg[] = [];
    if (cuts.length === 0) parts.push(s);
    else {
      const pts = [s.a, ...cuts, s.b];
      for (let i = 0; i + 1 < pts.length; i++) {
        const p = pts[i];
        const q = pts[i + 1];
        if (p && q) parts.push(subSeg(s, p, q));
      }
    }
    for (const seg of parts) pieces.push({ seg, inside: index.contains(pointAt(seg, 0.5)) });
  }
  return pieces;
}

/**
 * Joins neighbouring cut pieces of one circle into a single arc (the pieces either side of a
 * closed chain's start, for example). Two uncut source arcs are never merged.
 * @param chain - A contiguous chain.
 * @param sources - The source segments.
 * @returns The chain with co-circular neighbours merged.
 */
function mergeArcs(chain: readonly Seg[], sources: ReadonlySet<Seg>): Seg[] {
  const out: Seg[] = [];
  for (const s of chain) {
    const prev = out[out.length - 1];
    if (
      prev?.kind === "arc" &&
      !(sources.has(prev) && sources.has(s)) &&
      s.kind === "arc" &&
      prev.ccw === s.ccw &&
      nearPt(prev.c, s.c) &&
      Math.abs(prev.r - s.r) <= EPS &&
      nearPt(prev.b, s.a)
    ) {
      out[out.length - 1] = { ...prev, end: s.end, b: s.b };
    } else out.push(s);
  }
  return out;
}

/**
 * Clips a chain of segments to the export area. In `exact` mode segments are split where they
 * cross the boundary and the pieces inside are kept, joined into contiguous chains; arcs stay
 * arcs. A closed chain (its end meets its start) becomes open pieces, the pieces either side of
 * its start joined into one. A chain with no part outside (it may touch the boundary) is kept
 * whole. In `intersecting` mode the whole chain is kept when any part lies inside. The area's
 * edge index is built once per area object and reused.
 *
 * @param segs - The chain, each segment starting where the previous one ends.
 * @param boundary - The clip area in the same coordinates.
 * @param mode - `exact` to cut, `intersecting` to keep whole chains.
 * @returns The chains inside; a chain left whole holds the source segments themselves.
 */
export function clipSegsToBoundary(
  segs: readonly Seg[],
  boundary: LocalMultiPolygon,
  mode: ClipMode,
): Seg[][] {
  const first = segs[0];
  const last = segs[segs.length - 1];
  if (!first || !last) return [];
  const pieces = splitPieces(segs, BoundaryIndex.of(boundary));
  // Nothing outside (touches and tangents only): the chain stays whole, closed chains closed.
  if (pieces.every((p) => p.inside)) return [[...segs]];
  if (mode === "intersecting") return pieces.some((p) => p.inside) ? [[...segs]] : [];

  const chains: Seg[][] = [];
  let current: Seg[] | null = null;
  for (const piece of pieces) {
    if (!piece.inside) {
      current = null;
      continue;
    }
    const tail: Seg | undefined = current?.[current.length - 1];
    if (current && tail && nearPt(tail.b, piece.seg.a)) current.push(piece.seg);
    else {
      current = [piece.seg];
      chains.push(current);
    }
  }
  const closed = nearPt(last.b, first.a);
  const head = chains[0];
  const tail = chains[chains.length - 1];
  if (closed && chains.length > 1 && head && tail && pieces[0]?.inside && current === tail) {
    chains[0] = [...tail, ...head];
    chains.pop();
  }
  const sources = new Set(segs);
  return chains.map((chain) => (chain.length > 1 ? mergeArcs(chain, sources) : chain));
}

/**
 * Tells whether a point lies in a clip area, using the area's cached edge index (even-odd over
 * all rings; boundary points count as inside).
 *
 * @param p - The point.
 * @param boundary - The clip area.
 * @returns `true` when the point is inside or on the boundary.
 */
export function insideBoundary(p: Vec2, boundary: LocalMultiPolygon): boolean {
  return BoundaryIndex.of(boundary).contains(p);
}
